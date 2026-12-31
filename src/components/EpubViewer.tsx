import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import ePub, { type Book, type Rendition } from 'epubjs';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type {
  Annotation,
  BookIndexEntry,
  BookRecord,
  ReaderTheme,
  SelectionPayload,
  TocItem,
} from '../../shared/types';
import { getHighlightMeta } from '../utils';

export interface EpubVisiblePageInfo {
  key: string;
  label: string;
  text: string;
  href?: string;
  cfi?: string;
  scrollRatio?: number;
}

export interface EpubViewportPageMeta {
  key: string;
  label: string;
  page: number;
  totalPages: number;
  chapter: string;
}

export interface EpubViewerHandle {
  prev: () => void;
  next: () => void;
  scrollViewportPage: (delta: -1 | 1) => void;
  goTo: (target: string, scrollRatio?: number) => void;
  getCurrentChapterText: () => string;
  getVisiblePageInfo: () => EpubVisiblePageInfo;
  buildBookIndex: () => Promise<BookIndexEntry[]>;
}

interface EpubViewerProps {
  book: BookRecord;
  annotations: Annotation[];
  theme: ReaderTheme;
  fontSize: number;
  onFontSizeChange: (nextSize: number) => void;
  onDocumentLoaded: (info: { toc: TocItem[]; title?: string; author?: string }) => void;
  onLocationChange: (cfi: string, progress: number, label?: string) => void;
  onViewportPageChange?: (meta: EpubViewportPageMeta) => void;
  onSelection: (payload: SelectionPayload | null) => void;
  onClickAnnotation: (annotation: Annotation) => void;
}

function getThemeStyles(theme: ReaderTheme, fontSize: number) {
  const palette =
    theme === 'dark'
      ? { bg: '#1e2228', fg: '#e6dfd4', link: '#d4945a' }
      : theme === 'light'
      ? { bg: '#ffffff', fg: '#1d232b', link: '#245b8f' }
      : { bg: '#fffdf8', fg: '#2a241d', link: '#9d4b29' };

  return {
    html: {
      background: `${palette.bg} !important`,
      margin: '0 !important',
      padding: '0 !important',
      height: 'auto !important',
      overflow: 'visible !important',
    },
    body: {
      background: `${palette.bg} !important`,
      color: `${palette.fg} !important`,
      'font-size': `${fontSize}px !important`,
      'line-height': '1.85 !important',
      'font-family': "Georgia, 'Songti SC', 'Noto Serif SC', 'Microsoft YaHei', serif !important",
      'max-width': '760px !important',
      margin: '0 auto !important',
      padding: '32px 42px 80px !important',
      'box-sizing': 'border-box !important',
      height: 'auto !important',
      overflow: 'visible !important',
      'column-count': 'auto !important',
      'column-width': 'auto !important',
      'word-break': 'break-word !important',
      'overflow-wrap': 'break-word !important',
    },
    'p, div, span, li': {
      color: `${palette.fg} !important`,
    },
    p: {
      'margin-bottom': '0.9em !important',
    },
    img: {
      'max-width': '100% !important',
      height: 'auto !important',
      display: 'block !important',
      margin: '16px auto !important',
    },
    a: {
      color: `${palette.link} !important`,
    },
    'h1, h2, h3, h4': {
      color: `${palette.fg} !important`,
      'line-height': '1.4 !important',
      'margin-top': '1.4em !important',
    },
  };
}

export const EpubViewer = React.forwardRef<EpubViewerHandle, EpubViewerProps>(
  (
    {
      book,
      annotations,
      theme,
      fontSize,
      onFontSizeChange,
      onDocumentLoaded,
      onLocationChange,
      onViewportPageChange,
      onSelection,
      onClickAnnotation,
    },
    ref
  ) => {
    const onViewportPageChangeRef = useRef(onViewportPageChange);
    onViewportPageChangeRef.current = onViewportPageChange;
    const lastViewportSigRef = useRef('');
    const containerRef = useRef<HTMLDivElement | null>(null);
    const bookRef = useRef<Book | null>(null);
    const renditionRef = useRef<Rendition | null>(null);
    const renderedCfisRef = useRef<Set<string>>(new Set());
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [ready, setReady] = useState(false);
    const currentChapterRef = useRef<string>('');
    const currentHrefRef = useRef<string>('');
    const currentCfiRef = useRef<string>('');
    const annotationsRef = useRef<Annotation[]>(annotations);
    annotationsRef.current = annotations;
    const fontSizeRef = useRef(fontSize);
    fontSizeRef.current = fontSize;
    const onFontSizeChangeRef = useRef(onFontSizeChange);
    onFontSizeChangeRef.current = onFontSizeChange;

    const resolveAndDisplay = async (rawTarget: string, targetScrollRatio?: number) => {
      const rendition = renditionRef.current;
      const epub = bookRef.current;
      if (!rendition || !epub || !rawTarget) return;

      onSelection(null);

      // CFI target goes directly to epubjs
      if (rawTarget.startsWith('epubcfi(')) {
        try {
          await rendition.display(rawTarget);
          if (typeof targetScrollRatio === 'number') {
            setTimeout(() => {
              const scroller = containerRef.current?.querySelector('.epub-container') as HTMLElement | null;
              if (scroller && scroller.scrollHeight > scroller.clientHeight) {
                scroller.scrollTop = Math.max(
                  0,
                  Math.round(targetScrollRatio * (scroller.scrollHeight - scroller.clientHeight))
                );
              }
            }, 120);
          }
        } catch (err) {
          console.error('EPUB CFI display error:', err);
        }
        return;
      }

      const [rawPath, rawHash] = rawTarget.split('#');
      const safeDecode = (s: string) => {
        try {
          return decodeURIComponent(s);
        } catch {
          return s;
        }
      };
      const normalizePath = (s: string) =>
        safeDecode(s)
          .replace(/\\/g, '/')
          .replace(/^(\.\.?\/)+/, '')
          .replace(/^\/+/, '')
          .toLowerCase();
      const baseName = (s: string) => {
        const n = normalizePath(s);
        const idx = n.lastIndexOf('/');
        return idx >= 0 ? n.slice(idx + 1) : n;
      };

      const targetNorm = normalizePath(rawPath);
      const targetBase = baseName(rawPath);

      // Search spineItems directly to avoid epubjs `spineByHref[x] || ...` bugs (e.g. index 0 or path prefix mismatches)
      const spineItems = (
        (epub.spine as unknown as {
          spineItems?: Array<{ href: string; canonical?: string; index: number }>;
          items?: Array<{ href: string; canonical?: string; index: number }>;
        }).spineItems ??
        (epub.spine as unknown as {
          items?: Array<{ href: string; canonical?: string; index: number }>;
        }).items ??
        []
      );

      let matched =
        spineItems.find((it) => it.href === rawPath) ??
        spineItems.find((it) => normalizePath(it.href) === targetNorm) ??
        spineItems.find((it) => it.canonical && normalizePath(it.canonical) === targetNorm) ??
        spineItems.find((it) => {
          const itemNorm = normalizePath(it.href);
          return (
            Boolean(targetNorm) &&
            (itemNorm.endsWith(`/${targetNorm}`) || targetNorm.endsWith(`/${itemNorm}`))
          );
        }) ??
        spineItems.find((it) => targetBase && baseName(it.href) === targetBase);

      const scrollToHash = () => {
        const scrollContainer = containerRef.current?.querySelector('.epub-container') as HTMLElement | null;
        if (!rawHash) {
          if (scrollContainer) scrollContainer.scrollTop = 0;
          return;
        }
        const decodedHash = safeDecode(rawHash);
        const iframe = containerRef.current?.querySelector('iframe');
        const doc = iframe?.contentDocument;
        if (!doc) return;
        const anchor =
          doc.getElementById(decodedHash) ??
          doc.getElementById(rawHash) ??
          doc.querySelector(`[name="${decodedHash.replace(/"/g, '\\"')}"]`);
        if (anchor) {
          if (scrollContainer && iframe) {
            const rect = anchor.getBoundingClientRect();
            const docScrollY = iframe.contentWindow?.scrollY || doc.documentElement?.scrollTop || 0;
            const targetTop = Math.max(0, iframe.offsetTop + rect.top + docScrollY - 24);
            scrollContainer.scrollTo({ top: targetTop, behavior: 'smooth' });
          } else {
            anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        }
      };

      // Same-chapter fragment link (e.g. "#section-2")
      if (!rawPath && rawHash) {
        scrollToHash();
        return;
      }

      const displayTarget = matched ? matched.index : rawPath;
      try {
        await rendition.display(displayTarget as unknown as string);
      } catch (err) {
        try {
          await rendition.display(rawTarget);
        } catch {
          console.error('EPUB TOC navigation failed:', rawTarget, err);
          return;
        }
      }

      // Manually ensure scroll container jumps to fragment anchor (or scrollRatio / top of chapter) in scrolled-doc mode
      requestAnimationFrame(() => {
        setTimeout(() => {
          if (typeof targetScrollRatio === 'number') {
            const scroller = containerRef.current?.querySelector('.epub-container') as HTMLElement | null;
            if (scroller && scroller.scrollHeight > scroller.clientHeight) {
              scroller.scrollTop = Math.max(
                0,
                Math.round(targetScrollRatio * (scroller.scrollHeight - scroller.clientHeight))
              );
              return;
            }
          }
          scrollToHash();
        }, 120);
      });
    };

    const getVisiblePageInfo = (): EpubVisiblePageInfo => {
      const fallbackText = (() => {
        try {
          const iframe = containerRef.current?.querySelector('iframe');
          return (iframe?.contentDocument?.body?.innerText || '').replace(/\s+/g, ' ').trim();
        } catch {
          return '';
        }
      })();
      const chName = currentChapterRef.current || 'EPUB';
      const hrefPart = (currentHrefRef.current || 'chapter').split('#')[0];
      const safeHref = hrefPart.split('/').pop() || hrefPart;

      try {
        const scroller = containerRef.current?.querySelector('.epub-container') as HTMLElement | null;
        const iframe = containerRef.current?.querySelector('iframe');
        const doc = iframe?.contentDocument;
        if (!scroller || !iframe || !doc?.body) {
          return {
            key: `e:${safeHref}:p1`,
            label: `${chName} · 第 1 页`,
            text: fallbackText.slice(0, 1800),
            href: hrefPart,
            cfi: currentCfiRef.current || undefined,
            scrollRatio: 0,
          };
        }

        const viewTop = scroller.scrollTop;
        const viewH = Math.max(200, scroller.clientHeight);
        const viewBottom = viewTop + viewH;
        const maxScroll = Math.max(1, scroller.scrollHeight - viewH);
        const scrollRatio = Math.max(0, Math.min(1, viewTop / maxScroll));
        const pageIdx = Math.max(1, Math.floor(viewTop / (viewH * 0.88)) + 1);

        const iframeTop =
          iframe.getBoundingClientRect().top - scroller.getBoundingClientRect().top + viewTop;

        const candidates = Array.from(
          doc.body.querySelectorAll('h1, h2, h3, h4, h5, h6, p, li, blockquote, pre')
        ) as HTMLElement[];

        const leafBlocks = candidates.filter(
          (el) => !el.querySelector('p, h1, h2, h3, h4, h5, h6, li, blockquote, pre')
        );

        const visibleTexts: string[] = [];
        for (const el of leafBlocks) {
          const r = el.getBoundingClientRect();
          if (r.height === 0 && r.width === 0) continue;
          const elTop = iframeTop + r.top;
          const elBottom = elTop + r.height;
          if (elBottom > viewTop + 8 && elTop < viewBottom - 8) {
            const t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
            if (t) visibleTexts.push(t);
          }
        }

        const joined = visibleTexts.join('\n\n').trim() || fallbackText.slice(0, 1800);
        return {
          key: `e:${safeHref}:p${pageIdx}`,
          label: `${chName} · 第 ${pageIdx} 页`,
          text: joined,
          href: hrefPart,
          cfi: currentCfiRef.current || undefined,
          scrollRatio,
        };
      } catch {
        return {
          key: `e:${safeHref}:p1`,
          label: `${chName} · 第 1 页`,
          text: fallbackText.slice(0, 1800),
          href: hrefPart,
          cfi: currentCfiRef.current || undefined,
          scrollRatio: 0,
        };
      }
    };

    const emitViewportPage = () => {
      const cb = onViewportPageChangeRef.current;
      if (!cb) return;
      const scroller = containerRef.current?.querySelector('.epub-container') as HTMLElement | null;
      if (!scroller) return;
      const viewTop = scroller.scrollTop;
      const viewH = Math.max(200, scroller.clientHeight);
      const step = Math.max(200, viewH * 0.88);
      const page = Math.max(1, Math.floor(viewTop / step) + 1);
      const totalPages = Math.max(1, Math.ceil(scroller.scrollHeight / step));
      const chName = currentChapterRef.current || 'EPUB';
      const hrefPart = (currentHrefRef.current || 'chapter').split('#')[0];
      const safeHref = hrefPart.split('/').pop() || hrefPart;
      const key = `e:${safeHref}:p${page}`;
      const label = `${chName} · 第 ${page}/${totalPages} 页`;
      const sig = `${key}|${totalPages}|${chName}`;
      if (sig === lastViewportSigRef.current) return;
      lastViewportSigRef.current = sig;
      cb({ key, label, page, totalPages, chapter: chName });
    };

    useImperativeHandle(ref, () => ({
      prev: () => {
        onSelection(null);
        renditionRef.current?.prev();
      },
      next: () => {
        onSelection(null);
        renditionRef.current?.next();
      },
      scrollViewportPage: (delta: -1 | 1) => {
        onSelection(null);
        const scroller = containerRef.current?.querySelector('.epub-container') as HTMLElement | null;
        if (!scroller) {
          if (delta < 0) renditionRef.current?.prev();
          else renditionRef.current?.next();
          return;
        }
        const step = Math.max(200, scroller.clientHeight * 0.88);
        if (delta < 0 && scroller.scrollTop <= 4) {
          renditionRef.current?.prev();
        } else if (delta > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8) {
          renditionRef.current?.next();
        } else {
          scroller.scrollBy({ top: delta * step, behavior: 'smooth' });
        }
      },
      goTo: (target: string, scrollRatio?: number) => {
        resolveAndDisplay(target, scrollRatio).catch(() => {});
      },
      getCurrentChapterText: () => {
        return getVisiblePageInfo().text;
      },
      getVisiblePageInfo,
      buildBookIndex: async (): Promise<BookIndexEntry[]> => {
        const epub = bookRef.current;
        if (!epub) return [];
        const entries: BookIndexEntry[] = [];
        try {
          const spine = epub.spine as unknown as {
            items?: Array<{
              href?: string;
              load?: (req: unknown) => Promise<Document | HTMLElement>;
              unload?: () => void;
            }>;
          };
          const items = spine.items ?? [];
          for (let i = 0; i < Math.min(items.length, 200); i++) {
            const item = items[i];
            if (!item?.load) continue;
            try {
              const doc = await item.load(epub.load.bind(epub));
              const text = (
                (doc as Document)?.body?.innerText ||
                (doc as Document)?.body?.textContent ||
                (doc as HTMLElement)?.textContent ||
                ''
              )
                .replace(/\s+/g, ' ')
                .trim();
              if (text.length > 20) {
                entries.push({
                  index: i + 1,
                  label: `第 ${i + 1} 节`,
                  text,
                });
              }
              item.unload?.();
            } catch {
              // ignore section error
            }
          }
        } catch {
          // ignore spine error
        }
        return entries;
      },
    }));

    // Initialize EPUB book
    useEffect(() => {
      if (!containerRef.current) return;
      let cancelled = false;
      setLoading(true);
      setError(null);
      setReady(false);
      renderedCfisRef.current.clear();

      (async () => {
        try {
          const bytes = await window.folioAPI.readBookFile(book.filePath);
          if (cancelled || !containerRef.current) return;

          const buffer = new ArrayBuffer(bytes.byteLength);
          new Uint8Array(buffer).set(bytes);
          const epub = ePub(buffer);
          bookRef.current = epub;

          containerRef.current.innerHTML = '';
          const rendition = epub.renderTo(containerRef.current, {
            width: '100%',
            height: '100%',
            manager: 'default',
            flow: 'scrolled-doc',
            spread: 'none',
          });
          renditionRef.current = rendition;

          rendition.themes.default(getThemeStyles(theme, fontSize));

          const metadata = await epub.loaded.metadata;
          const nav = await epub.loaded.navigation;
          if (cancelled) return;

          const flattenToc = (
            items: Array<{ id?: string; label: string; href: string; subitems?: never[] }>,
            prefix = ''
          ): TocItem[] =>
            items.map((item, idx) => ({
              id: item.id || `${prefix}${idx}`,
              label: item.label.trim(),
              href: item.href,
              children:
                item.subitems && item.subitems.length > 0
                  ? flattenToc(item.subitems as never, `${prefix}${idx}-`)
                  : undefined,
            }));

          const toc = flattenToc((nav.toc || []) as never);
          onDocumentLoaded({
            toc,
            title: metadata.title || undefined,
            author: metadata.creator || undefined,
          });

          // Track location & reading progress
          rendition.on('relocated', (location: { start?: { cfi?: string; href?: string; percentage?: number } }) => {
            const cfi = location.start?.cfi;
            if (!cfi) return;
            currentCfiRef.current = cfi;
            const href = location.start?.href || '';
            currentHrefRef.current = href;
            const matchedToc = toc.find((t) => t.href && href.includes(t.href.split('#')[0]));
            if (matchedToc) {
              currentChapterRef.current = matchedToc.label;
            }
            let pct = 0;
            if (typeof location.start?.percentage === 'number') {
              pct = Math.round(location.start.percentage * 100);
            } else if (epub.locations.length() > 0) {
              pct = Math.round(epub.locations.percentageFromCfi(cfi) * 100);
            }
            onLocationChange(cfi, pct, currentChapterRef.current || undefined);
            requestAnimationFrame(() => setTimeout(emitViewportPage, 80));
          });

          // Track viewport page number continuously while scrolling in scrolled-doc mode
          rendition.on('rendered', () => {
            const scroller = containerRef.current?.querySelector('.epub-container') as HTMLElement | null;
            if (scroller && !scroller.dataset.folioScrollBound) {
              scroller.dataset.folioScrollBound = '1';
              let rafId = 0;
              scroller.addEventListener(
                'scroll',
                () => {
                  if (rafId) return;
                  rafId = requestAnimationFrame(() => {
                    rafId = 0;
                    emitViewportPage();
                  });
                },
                { passive: true }
              );
            }
            requestAnimationFrame(() => setTimeout(emitViewportPage, 120));
          });

          // Handle selection inside EPUB iframe
          rendition.on('selected', (cfiRange: string, contents: { window: Window; document: Document }) => {
            try {
              const sel = contents.window.getSelection();
              if (!sel || sel.isCollapsed) return;
              const text = sel.toString().replace(/\s+/g, ' ').trim();
              if (!text) return;

              const range = sel.getRangeAt(0);
              const rect = range.getBoundingClientRect();
              const iframe = containerRef.current?.querySelector('iframe');
              const iframeRect = iframe?.getBoundingClientRect();
              const anchorX = iframeRect
                ? iframeRect.left + rect.left + rect.width / 2
                : window.innerWidth / 2;
              const anchorY = iframeRect ? iframeRect.top + rect.top : window.innerHeight / 2;

              const blockText = range.startContainer.parentElement?.textContent || '';
              onSelection({
                text,
                context: blockText.slice(0, 1000) || undefined,
                location: {
                  cfi: cfiRange,
                  label: currentChapterRef.current || 'EPUB 章节',
                },
                anchorX,
                anchorY,
              });
            } catch (e) {
              console.error('EPUB selection error:', e);
            }
          });

          rendition.on('click', () => {
            onSelection(null);
          });

          // Support Ctrl+Wheel and Ctrl+Plus/Minus/0 zooming inside EPUB iframe
          rendition.hooks.content.register((contents: { window: Window }) => {
            const win = contents.window;
            if (!win) return;
            win.addEventListener(
              'wheel',
              (e: WheelEvent) => {
                if (!e.ctrlKey && !e.metaKey) return;
                e.preventDefault();
                e.stopPropagation();
                const delta = e.deltaY < 0 ? 1 : -1;
                const next = Math.max(12, Math.min(32, fontSizeRef.current + delta));
                if (next !== fontSizeRef.current) {
                  onFontSizeChangeRef.current(next);
                }
              },
              { passive: false }
            );
            win.addEventListener('keydown', (e: KeyboardEvent) => {
              if (!e.ctrlKey && !e.metaKey) return;
              if (e.key === '=' || e.key === '+') {
                e.preventDefault();
                onFontSizeChangeRef.current(Math.min(32, fontSizeRef.current + 1));
              } else if (e.key === '-') {
                e.preventDefault();
                onFontSizeChangeRef.current(Math.max(12, fontSizeRef.current - 1));
              } else if (e.key === '0') {
                e.preventDefault();
                onFontSizeChangeRef.current(16);
              }
            });
          });

          await rendition.display(book.currentCfi || undefined);
          setReady(true);
          setLoading(false);

          // Generate locations in background for accurate percentage progress
          epub.ready
            .then(() => epub.locations.generate(1200))
            .catch(() => {});
        } catch (err) {
          if (!cancelled) {
            setError(err instanceof Error ? err.message : String(err));
            setLoading(false);
          }
        }
      })();

      return () => {
        cancelled = true;
        try {
          renditionRef.current?.destroy();
          bookRef.current?.destroy();
        } catch {
          // ignore cleanup errors
        }
        renditionRef.current = null;
        bookRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [book.id, book.filePath]);

    // Support Ctrl+Wheel on the outer EPUB mount area as well
    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        e.stopPropagation();
        const delta = e.deltaY < 0 ? 1 : -1;
        const next = Math.max(12, Math.min(32, fontSizeRef.current + delta));
        if (next !== fontSizeRef.current) {
          onFontSizeChangeRef.current(next);
        }
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, []);

    // Update theme / fontSize dynamically and re-expand scrolled iframe height
    useEffect(() => {
      const rendition = renditionRef.current;
      if (!rendition || !ready) return;
      rendition.themes.default(getThemeStyles(theme, fontSize));
      requestAnimationFrame(() => {
        try {
          const views = (rendition as unknown as { views?: () => { forEach: (fn: (v: { expand?: () => void }) => void) => void } }).views?.();
          views?.forEach((v) => v.expand?.());
        } catch {
          // ignore
        }
      });
    }, [theme, fontSize, ready]);

    // Sync CFI highlights & underlines into EPUB rendition
    useEffect(() => {
      const rendition = renditionRef.current;
      if (!rendition || !ready) return;

      // Remove old annotations
      for (const key of Array.from(renderedCfisRef.current)) {
        const [cfi, type] = key.split('::');
        try {
          rendition.annotations.remove(cfi, type);
        } catch {
          // ignore
        }
      }
      renderedCfisRef.current.clear();

      for (const ann of annotations) {
        const cfi = ann.location.cfi;
        if (!cfi) continue;
        const meta = getHighlightMeta(ann.color);
        const type = ann.style === 'underline' ? 'underline' : 'highlight';
        const styles =
          ann.style === 'underline'
            ? { stroke: meta.underline, 'stroke-width': '2px' }
            : { fill: meta.swatch, 'fill-opacity': '0.32' };
        try {
          if (ann.style === 'underline') {
            rendition.annotations.underline(
              cfi,
              { id: ann.id },
              () => {
                const found = annotationsRef.current.find((a) => a.id === ann.id);
                if (found) onClickAnnotation(found);
              },
              undefined,
              styles
            );
          } else {
            rendition.annotations.highlight(
              cfi,
              { id: ann.id },
              () => {
                const found = annotationsRef.current.find((a) => a.id === ann.id);
                if (found) onClickAnnotation(found);
              },
              undefined,
              styles
            );
          }
          renderedCfisRef.current.add(`${cfi}::${type}`);
        } catch {
          // ignore malformed CFI
        }
      }
    }, [annotations, ready, onClickAnnotation]);

    if (error) {
      return (
        <div className="loading-overlay" style={{ color: 'var(--danger)' }}>
          加载 EPUB 失败：{error}
        </div>
      );
    }

    return (
      <div className="epub-reader-shell">
        <div className="epub-frame">
          {loading && <div className="loading-overlay">正在解析 EPUB 电子书…</div>}
          <div
            ref={containerRef}
            className="epub-mount"
            style={{
              width: '100%',
              height: '100%',
              visibility: loading ? 'hidden' : 'visible',
            }}
          />
        </div>
        <div className="epub-chapter-bar">
          <button
            className="btn btn-sm"
            title="上一章"
            onClick={() => {
              onSelection(null);
              renditionRef.current?.prev();
            }}
          >
            <ChevronLeft size={14} />
            上一章
          </button>
          <button
            className="btn btn-sm"
            title="下一章"
            onClick={() => {
              onSelection(null);
              renditionRef.current?.next();
            }}
          >
            下一章
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
    );
  }
);

EpubViewer.displayName = 'EpubViewer';
