import React, { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import type {
  Annotation,
  BookRecord,
  SelectionPayload,
  TocItem,
} from '../../shared/types';
import { escapeRegExp, getHighlightMeta } from '../utils';

export interface TextViewerHandle {
  getCurrentSectionText: () => string;
}

interface TextViewerProps {
  book: BookRecord;
  annotations: Annotation[];
  fontSize: number;
  jumpTargetId: string | null;
  onFontSizeChange?: (nextSize: number) => void;
  onDocumentLoaded: (info: { toc: TocItem[] }) => void;
  onProgressChange: (ratio: number) => void;
  onSelection: (payload: SelectionPayload | null) => void;
  onClickAnnotation: (annotation: Annotation) => void;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export const TextViewer = React.forwardRef<TextViewerHandle, TextViewerProps>(
  (
    {
      book,
      annotations,
      fontSize,
      jumpTargetId,
      onFontSizeChange,
      onDocumentLoaded,
      onProgressChange,
      onSelection,
      onClickAnnotation,
    },
    ref
  ) => {
    const [content, setContent] = useState<string>('');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const paperRef = useRef<HTMLDivElement | null>(null);
    const restoredScrollRef = useRef(false);
    const fontSizeRef = useRef(fontSize);
    fontSizeRef.current = fontSize;

    // Ctrl + Wheel zoom for TXT / Markdown
    useEffect(() => {
      const el = scrollRef.current;
      if (!el || !onFontSizeChange) return;
      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        e.stopPropagation();
        const delta = e.deltaY < 0 ? 1 : -1;
        const next = Math.max(12, Math.min(32, fontSizeRef.current + delta));
        if (next !== fontSizeRef.current) onFontSizeChange(next);
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, [loading, onFontSizeChange]);

    useImperativeHandle(
      ref,
      () => ({
        getCurrentSectionText: () => {
          if (!content) return '';
          const el = scrollRef.current;
          const ratio = el
            ? el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight)
            : 0;
          const center = Math.floor(ratio * content.length);
          const start = Math.max(0, center - 2500);
          const end = Math.min(content.length, center + 3500);
          return content.slice(start, end);
        },
      }),
      [content]
    );

  useEffect(() => {
    let cancelled = false;
    restoredScrollRef.current = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const text = await window.folioAPI.readBookText(book.filePath);
        if (cancelled) return;
        setContent(text);
        window.folioAPI.indexRawBookText(book.id, book.title, text).catch(() => {});

        // Extract headings for TOC (Markdown or TXT chapter lines)
        const toc: TocItem[] = [];
        const lines = text.split(/\r?\n/);
        lines.forEach((line, idx) => {
          const mdHeading = /^(#{1,3})\s+(.+)$/.exec(line.trim());
          if (mdHeading) {
            toc.push({
              id: `h-${idx}`,
              label: mdHeading[2].trim(),
              href: mdHeading[2].trim(),
            });
          } else if (
            book.format === 'txt' &&
            /^(第[一二三四五六七八九十百千万0-9]+[章节回卷篇]|Chapter\s+\d+)/i.test(line.trim())
          ) {
            toc.push({
              id: `c-${idx}`,
              label: line.trim().slice(0, 60),
              href: line.trim().slice(0, 40),
            });
          }
        });

        onDocumentLoaded({ toc });
        setLoading(false);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, book.filePath]);

  // Restore scroll position once loaded
  useEffect(() => {
    if (!loading && !restoredScrollRef.current && scrollRef.current) {
      restoredScrollRef.current = true;
      const ratio = book.scrollRatio ?? 0;
      if (ratio > 0) {
        requestAnimationFrame(() => {
          const el = scrollRef.current;
          if (!el) return;
          el.scrollTop = ratio * Math.max(0, el.scrollHeight - el.clientHeight);
        });
      }
    }
  }, [loading, book.scrollRatio]);

  // Scroll to clicked annotation
  useEffect(() => {
    if (!jumpTargetId || !paperRef.current) return;
    const mark = paperRef.current.querySelector(`[data-ann-id="${jumpTargetId}"]`);
    if (mark) {
      mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [jumpTargetId]);

  const renderedHtml = useMemo(() => {
    if (!content) return '';
    if (book.format === 'md') {
      return marked.parse(content, { async: false }) as string;
    }
    return content
      .split(/\r?\n\r?\n/)
      .map((para) => `<p>${escapeHtml(para).replace(/\r?\n/g, '<br>')}</p>`)
      .join('\n');
  }, [content, book.format]);

  // Apply inline highlights to DOM cleanly using text matching
  useEffect(() => {
    const container = paperRef.current;
    if (!container || loading) return;
    container.innerHTML = renderedHtml;

    for (const ann of annotations) {
      const needle = ann.text.trim();
      if (!needle || needle.length < 2) continue;
      const meta = getHighlightMeta(ann.color);
      const regex = new RegExp(escapeRegExp(needle.slice(0, 120)));

      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const textNode = node as Text;
        const val = textNode.nodeValue || '';
        const match = regex.exec(val);
        if (match && match.index >= 0) {
          const range = document.createRange();
          range.setStart(textNode, match.index);
          range.setEnd(textNode, match.index + match[0].length);
          const span = document.createElement('mark');
          span.className = `inline-hl style-${ann.style}`;
          span.dataset.annId = ann.id;
          span.title = ann.note || ann.text;
          if (ann.style === 'highlight') {
            span.style.background = meta.bg;
          } else {
            span.style.background = 'transparent';
            span.style.borderBottomColor = meta.underline;
          }
          span.addEventListener('click', (e) => {
            e.stopPropagation();
            onClickAnnotation(ann);
          });
          try {
            range.surroundContents(span);
          } catch {
            // Skip cross-element ranges gracefully
          }
          break;
        }
      }
    }
  }, [renderedHtml, annotations, loading, onClickAnnotation]);

  const handleMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !paperRef.current) {
      onSelection(null);
      return;
    }
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text) {
      onSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!paperRef.current.contains(range.commonAncestorContainer)) return;

    const rect = range.getBoundingClientRect();
    const el = scrollRef.current;
    const pct = el
      ? Math.round((el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight)) * 100)
      : 0;
    const parentText = range.startContainer.parentElement?.textContent || '';

    onSelection({
      text,
      context: parentText.slice(0, 1200) || undefined,
      location: {
        label: `进度 ${pct}%`,
      },
      anchorX: rect.left + rect.width / 2,
      anchorY: rect.top,
    });
  };

  if (loading) return <div className="loading-overlay">正在读取文本文件…</div>;
  if (error) {
    return (
      <div className="loading-overlay" style={{ color: 'var(--danger)' }}>
        读取失败：{error}
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      className="text-scroll"
      onScroll={() => {
        const el = scrollRef.current;
        if (!el) return;
        const max = el.scrollHeight - el.clientHeight;
        onProgressChange(max > 0 ? el.scrollTop / max : 0);
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onSelection(null);
        }
      }}
      onMouseUp={handleMouseUp}
    >
      <article
        ref={paperRef}
        className="text-paper"
        style={{ fontSize: `${fontSize}px` }}
      />
    </div>
  );
  }
);

TextViewer.displayName = 'TextViewer';
