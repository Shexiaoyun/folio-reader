import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  GlobalWorkerOptions,
  TextLayer,
  getDocument,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist';
import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker';
import type {
  Annotation,
  BookRecord,
  HighlightRect,
  SelectionPayload,
  TocItem,
} from '../../shared/types';
import { getHighlightMeta } from '../utils';

GlobalWorkerOptions.workerPort = new PdfWorker();

class IpcCMapReaderFactory {
  async fetch({ name }: { name: string }) {
    const data = await window.folioAPI.readPdfAsset('cmaps', `${name}.bcmap`);
    return {
      cMapData: data,
      isCompressed: true,
    };
  }
}

class IpcStandardFontDataFactory {
  async fetch({ filename }: { filename: string }) {
    return window.folioAPI.readPdfAsset('standard_fonts', filename);
  }
}

interface PdfViewerProps {
  book: BookRecord;
  annotations: Annotation[];
  page: number;
  zoom: number;
  onDocumentLoaded: (info: { totalPages: number; toc: TocItem[]; title?: string; author?: string }) => void;
  onPageChange: (page: number) => void;
  onSelection: (payload: SelectionPayload | null) => void;
  onClickAnnotation: (annotation: Annotation) => void;
}

export const PdfViewer: React.FC<PdfViewerProps> = ({
  book,
  annotations,
  page,
  zoom,
  onDocumentLoaded,
  onPageChange,
  onSelection,
  onClickAnnotation,
}) => {
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 600,
    height: 800,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const pageFrameRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const textLayerInstanceRef = useRef<TextLayer | null>(null);

  const pageAnnotations = useMemo(
    () => annotations.filter((a) => a.location.page === page && a.rects && a.rects.length > 0),
    [annotations, page]
  );

  // Load PDF document from local disk via IPC
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: PDFDocumentProxy | null = null;

    setLoading(true);
    setError(null);
    setPdfDoc(null);

    (async () => {
      try {
        const bytes = await window.folioAPI.readBookFile(book.filePath);
        if (cancelled) return;
        const loadingTask = getDocument({
          data: bytes,
          cMapPacked: true,
          useSystemFonts: true,
          useWorkerFetch: false,
          CMapReaderFactory: IpcCMapReaderFactory,
          StandardFontDataFactory: IpcStandardFontDataFactory,
        } as Parameters<typeof getDocument>[0]);
        loadedDoc = await loadingTask.promise;
        if (cancelled) {
          await loadedDoc.destroy();
          return;
        }

        // Extract outline / TOC
        const toc: TocItem[] = [];
        try {
          const outline = await loadedDoc.getOutline();
          if (outline && outline.length > 0) {
            const resolveOutline = async (
              items: typeof outline,
              prefix = ''
            ): Promise<TocItem[]> => {
              const out: TocItem[] = [];
              for (let i = 0; i < items.length; i++) {
                const item = items[i];
                let pageNum: number | undefined;
                if (item.dest) {
                  try {
                    const dest =
                      typeof item.dest === 'string'
                        ? await loadedDoc!.getDestination(item.dest)
                        : item.dest;
                    if (dest && dest[0]) {
                      const idx = await loadedDoc!.getPageIndex(dest[0] as never);
                      pageNum = idx + 1;
                    }
                  } catch {
                    // ignore unresolvable outline destination
                  }
                }
                const children =
                  item.items && item.items.length > 0
                    ? await resolveOutline(item.items, `${prefix}${i}-`)
                    : undefined;
                out.push({
                  id: `${prefix}${i}`,
                  label: item.title || '未命名章节',
                  page: pageNum,
                  children,
                });
              }
              return out;
            };
            toc.push(...(await resolveOutline(outline)));
          }
        } catch {
          // ignore outline failure
        }

        let metaTitle: string | undefined;
        let metaAuthor: string | undefined;
        try {
          const meta = await loadedDoc.getMetadata();
          const info = meta.info as { Title?: string; Author?: string } | undefined;
          if (info?.Title && info.Title.trim()) metaTitle = info.Title.trim();
          if (info?.Author && info.Author.trim()) metaAuthor = info.Author.trim();
        } catch {
          // ignore metadata failure
        }

        setPdfDoc(loadedDoc);
        onDocumentLoaded({
          totalPages: loadedDoc.numPages,
          toc,
          title: metaTitle,
          author: metaAuthor,
        });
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
      if (loadedDoc) {
        loadedDoc.destroy().catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, book.filePath]);

  // Render current page canvas + text layer
  useEffect(() => {
    if (!pdfDoc || !canvasRef.current || !textLayerRef.current) return;
    let cancelled = false;

    const safePage = Math.max(1, Math.min(pdfDoc.numPages, page));
    if (safePage !== page) {
      onPageChange(safePage);
      return;
    }

    (async () => {
      try {
        renderTaskRef.current?.cancel();
        textLayerInstanceRef.current?.cancel();

        const pdfPage = await pdfDoc.getPage(safePage);
        if (cancelled) return;

        const baseScale = 1.35 * zoom;
        const viewport = pdfPage.getViewport({ scale: baseScale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        const canvas = canvasRef.current;
        const textContainer = textLayerRef.current;
        if (!canvas || !textContainer) return;

        setViewportSize({ width: viewport.width, height: viewport.height });

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const task = pdfPage.render({
          canvasContext: ctx,
          viewport,
        });
        renderTaskRef.current = task;
        await task.promise;
        if (cancelled) return;

        // Render selectable text layer
        textContainer.innerHTML = '';
        textContainer.style.setProperty('--scale-factor', String(viewport.scale));
        textContainer.style.width = `${viewport.width}px`;
        textContainer.style.height = `${viewport.height}px`;

        const textContent = await pdfPage.getTextContent();
        if (cancelled) return;

        const tl = new TextLayer({
          textContentSource: textContent,
          container: textContainer,
          viewport,
        });
        textLayerInstanceRef.current = tl;
        await tl.render();
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (name !== 'RenderingCancelledException' && !cancelled) {
          console.error('PDF render error:', err);
        }
      }
    })();

    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      textLayerInstanceRef.current?.cancel();
    };
  }, [pdfDoc, page, zoom, onPageChange]);

  const handleMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !pageFrameRef.current) {
      return;
    }
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text) return;

    const range = sel.getRangeAt(0);
    if (!pageFrameRef.current.contains(range.commonAncestorContainer)) {
      return;
    }

    const frameRect = pageFrameRef.current.getBoundingClientRect();
    const rawRects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 1 && r.height > 1
    );

    if (rawRects.length === 0) return;

    const rects: HighlightRect[] = rawRects.map((r) => ({
      x: (r.left - frameRect.left) / frameRect.width,
      y: (r.top - frameRect.top) / frameRect.height,
      w: r.width / frameRect.width,
      h: r.height / frameRect.height,
    }));

    // Merge adjacent rects on the same line lightly for cleaner look
    const merged: HighlightRect[] = [];
    for (const r of rects) {
      const prev = merged[merged.length - 1];
      if (
        prev &&
        Math.abs(prev.y - r.y) < 0.008 &&
        Math.abs(prev.h - r.h) < 0.01 &&
        r.x <= prev.x + prev.w + 0.012
      ) {
        const right = Math.max(prev.x + prev.w, r.x + r.w);
        prev.x = Math.min(prev.x, r.x);
        prev.w = right - prev.x;
        prev.h = Math.max(prev.h, r.h);
      } else {
        merged.push({ ...r });
      }
    }

    const bounding = range.getBoundingClientRect();
    const fullPageText = (textLayerRef.current?.innerText || '').replace(/\s+/g, ' ');
    const idx = fullPageText.indexOf(text.slice(0, 40));
    const context =
      idx >= 0
        ? fullPageText.slice(Math.max(0, idx - 260), Math.min(fullPageText.length, idx + text.length + 260))
        : undefined;

    onSelection({
      text,
      context,
      location: {
        page,
        label: `第 ${page} 页`,
      },
      rects: merged,
      anchorX: bounding.left + bounding.width / 2,
      anchorY: bounding.top,
    });
  };

  if (loading) {
    return <div className="loading-overlay">正在加载 PDF 文档…</div>;
  }

  if (error) {
    return (
      <div className="loading-overlay" style={{ color: 'var(--danger)' }}>
        加载 PDF 失败：{error}
      </div>
    );
  }

  return (
    <div
      className="pdf-scroll"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          window.getSelection()?.removeAllRanges();
          onSelection(null);
        }
      }}
      onMouseUp={handleMouseUp}
    >
      <div
        ref={pageFrameRef}
        className="pdf-page-frame"
        style={{ width: viewportSize.width, height: viewportSize.height }}
      >
        <canvas ref={canvasRef} />
        <div className="pdf-highlight-layer">
          {pageAnnotations.map((ann) => {
            const meta = getHighlightMeta(ann.color);
            return ann.rects!.map((rect, i) => (
              <div
                key={`${ann.id}-${i}`}
                className={`pdf-hl-rect style-${ann.style}`}
                title={ann.note || ann.text}
                style={{
                  left: `${rect.x * 100}%`,
                  top: `${rect.y * 100}%`,
                  width: `${rect.w * 100}%`,
                  height: `${rect.h * 100}%`,
                  background: ann.style === 'highlight' ? meta.bg : 'transparent',
                  borderBottomColor: ann.style === 'underline' ? meta.underline : undefined,
                }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onClickAnnotation(ann);
                }}
              />
            ));
          })}
        </div>
        <div ref={textLayerRef} className="textLayer" />
      </div>
    </div>
  );
};
