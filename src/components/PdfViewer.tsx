import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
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
  BookIndexEntry,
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

export interface PdfViewerHandle {
  scrollToPage: (pageNumber: number, behavior?: ScrollBehavior) => void;
  getPageText: (pageNumber: number) => Promise<string>;
  getPageImageDataUrl: (pageNumber: number) => Promise<string>;
  buildBookIndex: () => Promise<BookIndexEntry[]>;
}

interface PdfViewerProps {
  book: BookRecord;
  annotations: Annotation[];
  initialPage: number;
  zoom: number;
  handTool: boolean;
  onZoomChange: (nextZoom: number) => void;
  onDocumentLoaded: (info: {
    totalPages: number;
    toc: TocItem[];
    title?: string;
    author?: string;
  }) => void;
  onPageChange: (page: number) => void;
  onSelection: (payload: SelectionPayload | null) => void;
  onClickAnnotation: (annotation: Annotation) => void;
}

interface PdfPageItemProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  zoom: number;
  defaultSize: { width: number; height: number };
  annotations: Annotation[];
  scrollRoot: HTMLDivElement | null;
  handActive: boolean;
  registerEl: (pageNumber: number, el: HTMLDivElement | null) => void;
  onSelection: (payload: SelectionPayload | null) => void;
  onClickAnnotation: (annotation: Annotation) => void;
}

const PdfPageItem: React.FC<PdfPageItemProps> = React.memo(
  ({
    pdfDoc,
    pageNumber,
    zoom,
    defaultSize,
    annotations,
    scrollRoot,
    handActive,
    registerEl,
    onSelection,
    onClickAnnotation,
  }) => {
    const frameRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const textLayerRef = useRef<HTMLDivElement | null>(null);
    const renderTaskRef = useRef<RenderTask | null>(null);
    const textLayerTaskRef = useRef<TextLayer | null>(null);
    const [isNear, setIsNear] = useState(pageNumber <= 3);
    const [baseSize, setBaseSize] = useState<{ width: number; height: number }>(defaultSize);

    const width = Math.round(baseSize.width * zoom);
    const height = Math.round(baseSize.height * zoom);

    useEffect(() => {
      registerEl(pageNumber, frameRef.current);
      return () => registerEl(pageNumber, null);
    }, [pageNumber, registerEl]);

    useEffect(() => {
      const el = frameRef.current;
      if (!el || !scrollRoot) return;
      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry) {
            setIsNear(entry.isIntersecting);
          }
        },
        {
          root: scrollRoot,
          rootMargin: '900px 0px',
          threshold: 0,
        }
      );
      observer.observe(el);
      return () => observer.disconnect();
    }, [scrollRoot]);

    useEffect(() => {
      if (!isNear) {
        renderTaskRef.current?.cancel();
        textLayerTaskRef.current?.cancel();
        return;
      }

      let cancelled = false;
      (async () => {
        try {
          renderTaskRef.current?.cancel();
          textLayerTaskRef.current?.cancel();

          const pdfPage = await pdfDoc.getPage(pageNumber);
          if (cancelled) return;

          const baseViewport = pdfPage.getViewport({ scale: 1.35 });
          setBaseSize((prev) =>
            Math.abs(prev.width - baseViewport.width) > 1 ||
            Math.abs(prev.height - baseViewport.height) > 1
              ? { width: baseViewport.width, height: baseViewport.height }
              : prev
          );

          const viewport = pdfPage.getViewport({ scale: 1.35 * zoom });
          const dpr = Math.min(window.devicePixelRatio || 1, 2);

          const canvas = canvasRef.current;
          const textContainer = textLayerRef.current;
          if (!canvas || !textContainer) return;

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
          textLayerTaskRef.current = tl;
          await tl.render();
        } catch (err) {
          const name = (err as { name?: string })?.name;
          if (name !== 'RenderingCancelledException' && !cancelled) {
            console.error(`PDF page ${pageNumber} render error:`, err);
          }
        }
      })();

      return () => {
        cancelled = true;
        renderTaskRef.current?.cancel();
        textLayerTaskRef.current?.cancel();
      };
    }, [isNear, pdfDoc, pageNumber, zoom]);

    const handleMouseUp = () => {
      if (handActive) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !frameRef.current) {
        onSelection(null);
        return;
      }
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (!text) {
        onSelection(null);
        return;
      }

      const range = sel.getRangeAt(0);
      if (!frameRef.current.contains(range.commonAncestorContainer)) return;

      const frameRect = frameRef.current.getBoundingClientRect();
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
          ? fullPageText.slice(
              Math.max(0, idx - 260),
              Math.min(fullPageText.length, idx + text.length + 260)
            )
          : undefined;

      onSelection({
        text,
        context,
        location: {
          page: pageNumber,
          label: `第 ${pageNumber} 页`,
        },
        rects: merged,
        anchorX: bounding.left + bounding.width / 2,
        anchorY: bounding.top,
      });
    };

    return (
      <div
        ref={frameRef}
        data-page={pageNumber}
        className="pdf-page-frame"
        style={{ width, height }}
        onMouseUp={handleMouseUp}
      >
        {isNear ? (
          <>
            <canvas ref={canvasRef} />
            <div className="pdf-highlight-layer">
              {annotations.map((ann) => {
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
                      borderBottomColor:
                        ann.style === 'underline' ? meta.underline : undefined,
                      pointerEvents: handActive ? 'none' : 'auto',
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
            <div
              ref={textLayerRef}
              className="textLayer"
              style={{ pointerEvents: handActive ? 'none' : 'auto' }}
            />
          </>
        ) : (
          <div className="pdf-page-placeholder">第 {pageNumber} 页</div>
        )}
      </div>
    );
  }
);

PdfPageItem.displayName = 'PdfPageItem';

export const PdfViewer = React.forwardRef<PdfViewerHandle, PdfViewerProps>(
  (
    {
      book,
      annotations,
      initialPage,
      zoom,
      handTool,
      onZoomChange,
      onDocumentLoaded,
      onPageChange,
      onSelection,
      onClickAnnotation,
    },
    ref
  ) => {
    const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
    const [totalPages, setTotalPages] = useState(0);
    const [defaultSize, setDefaultSize] = useState({ width: 794, height: 1123 });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [spacePressed, setSpacePressed] = useState(false);
    const [isDragging, setIsDragging] = useState(false);
    const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);

    const scrollRef = useRef<HTMLDivElement | null>(null);
    const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
    const dragStateRef = useRef<{
      startX: number;
      startY: number;
      scrollLeft: number;
      scrollTop: number;
    } | null>(null);
    const restoredInitialPageRef = useRef(false);
    const lastReportedPageRef = useRef(initialPage || 1);
    const zoomRef = useRef(zoom);
    zoomRef.current = zoom;

    const handActive = handTool || spacePressed;

    const setScrollContainerRef = useCallback((el: HTMLDivElement | null) => {
      scrollRef.current = el;
      setScrollEl(el);
    }, []);

    const registerPageEl = useCallback((pageNum: number, el: HTMLDivElement | null) => {
      if (el) {
        pageElsRef.current.set(pageNum, el);
      } else {
        pageElsRef.current.delete(pageNum);
      }
    }, []);

    const scrollToPage = useCallback((pageNum: number, behavior: ScrollBehavior = 'smooth') => {
      const target = pageElsRef.current.get(pageNum);
      const container = scrollRef.current;
      if (!target || !container) return;
      const top = Math.max(0, target.offsetTop - 20);
      container.scrollTo({ top, behavior });
      lastReportedPageRef.current = pageNum;
    }, []);

    const getPageText = useCallback(
      async (pageNum: number): Promise<string> => {
        if (!pdfDoc) return '';
        const safe = Math.max(1, Math.min(pdfDoc.numPages, pageNum));
        try {
          const p = await pdfDoc.getPage(safe);
          const tc = await p.getTextContent();
          return tc.items
            .map((item) => ('str' in item ? item.str : ''))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
        } catch {
          return '';
        }
      },
      [pdfDoc]
    );

    const buildBookIndex = useCallback(async (): Promise<BookIndexEntry[]> => {
      if (!pdfDoc) return [];
      const limit = Math.min(pdfDoc.numPages, 500);
      const entries: BookIndexEntry[] = [];
      for (let i = 1; i <= limit; i++) {
        try {
          const p = await pdfDoc.getPage(i);
          const tc = await p.getTextContent();
          const text = tc.items
            .map((item) => ('str' in item ? item.str : ''))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (text) {
            entries.push({ index: i, label: `第 ${i} 页`, text });
          }
        } catch {
          // skip unreadable page
        }
        if (i % 10 === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      return entries;
    }, [pdfDoc]);

    const getPageImageDataUrl = useCallback(
      async (pageNum: number): Promise<string> => {
        if (!pdfDoc) return '';
        const safe = Math.max(1, Math.min(pdfDoc.numPages, pageNum));
        try {
          const p = await pdfDoc.getPage(safe);
          const rawVp = p.getViewport({ scale: 1 });
          const maxSide = Math.max(rawVp.width, rawVp.height, 1);
          const scale = Math.min(2.0, 1400 / maxSide);
          const viewport = p.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.floor(viewport.width));
          canvas.height = Math.max(1, Math.floor(viewport.height));
          const ctx = canvas.getContext('2d');
          if (!ctx) return '';
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await p.render({ canvasContext: ctx, viewport }).promise;
          return canvas.toDataURL('image/jpeg', 0.85);
        } catch {
          return '';
        }
      },
      [pdfDoc]
    );

    useImperativeHandle(
      ref,
      () => ({ scrollToPage, getPageText, getPageImageDataUrl, buildBookIndex }),
      [scrollToPage, getPageText, getPageImageDataUrl, buildBookIndex]
    );

    const annotationsByPage = useMemo(() => {
      const map = new Map<number, Annotation[]>();
      for (const ann of annotations) {
        if (!ann.location.page || !ann.rects || ann.rects.length === 0) continue;
        const list = map.get(ann.location.page) ?? [];
        list.push(ann);
        map.set(ann.location.page, list);
      }
      return map;
    }, [annotations]);

    // Load PDF document from local disk via IPC
    useEffect(() => {
      let cancelled = false;
      let loadedDoc: PDFDocumentProxy | null = null;
      restoredInitialPageRef.current = false;
      pageElsRef.current.clear();

      setLoading(true);
      setError(null);
      setPdfDoc(null);
      setTotalPages(0);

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

          try {
            const p1 = await loadedDoc.getPage(1);
            const vp = p1.getViewport({ scale: 1.35 });
            if (!cancelled) {
              setDefaultSize({ width: vp.width, height: vp.height });
            }
          } catch {
            // fallback A4 size
          }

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

          if (!cancelled) {
            setPdfDoc(loadedDoc);
            setTotalPages(loadedDoc.numPages);
            onDocumentLoaded({
              totalPages: loadedDoc.numPages,
              toc,
              title: metaTitle,
              author: metaAuthor,
            });
            setLoading(false);
          }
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

    // Jump to saved initial page once page elements mount
    useEffect(() => {
      if (!loading && pdfDoc && totalPages > 0 && !restoredInitialPageRef.current) {
        restoredInitialPageRef.current = true;
        const targetPage = Math.max(1, Math.min(totalPages, initialPage || 1));
        if (targetPage > 1) {
          requestAnimationFrame(() => {
            scrollToPage(targetPage, 'auto');
          });
        }
      }
    }, [loading, pdfDoc, totalPages, initialPage, scrollToPage]);

    // Space key temporary hand tool (like Zotero / Acrobat / Figma)
    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (e.code === 'Space' && !e.repeat) {
          e.preventDefault();
          setSpacePressed(true);
        }
      };
      const onKeyUp = (e: KeyboardEvent) => {
        if (e.code === 'Space') {
          setSpacePressed(false);
          setIsDragging(false);
          dragStateRef.current = null;
        }
      };
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
      };
    }, []);

    // Ctrl + Wheel zoom preserving relative scroll position
    useEffect(() => {
      const el = scrollEl;
      if (!el) return;
      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        e.stopPropagation();

        const oldZoom = zoomRef.current;
        const delta = e.deltaY < 0 ? 0.12 : -0.12;
        const nextZoom = Math.max(0.5, Math.min(3.0, +(oldZoom + delta).toFixed(2)));
        if (nextZoom === oldZoom) return;

        const ratioY = (el.scrollTop + e.clientY * 0.4) / Math.max(1, el.scrollHeight);
        const ratioX = (el.scrollLeft + e.clientX * 0.5) / Math.max(1, el.scrollWidth);
        onZoomChange(nextZoom);

        requestAnimationFrame(() => {
          el.scrollTop = Math.max(0, ratioY * el.scrollHeight - e.clientY * 0.4);
          el.scrollLeft = Math.max(0, ratioX * el.scrollWidth - e.clientX * 0.5);
        });
      };

      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, [scrollEl, onZoomChange]);

    // Track current visible page on scroll
    useEffect(() => {
      const el = scrollEl;
      if (!el || totalPages === 0) return;

      let rafId = 0;
      const updateCurrentPage = () => {
        rafId = 0;
        const viewTop = el.scrollTop;
        const viewCenter = viewTop + el.clientHeight * 0.35;
        let closestPage = lastReportedPageRef.current;
        let bestDist = Infinity;

        pageElsRef.current.forEach((node, pageNum) => {
          const top = node.offsetTop;
          const bottom = top + node.offsetHeight;
          if (viewCenter >= top && viewCenter <= bottom) {
            closestPage = pageNum;
            bestDist = 0;
            return;
          }
          const dist = Math.min(Math.abs(viewCenter - top), Math.abs(viewCenter - bottom));
          if (dist < bestDist) {
            bestDist = dist;
            closestPage = pageNum;
          }
        });

        if (closestPage !== lastReportedPageRef.current) {
          lastReportedPageRef.current = closestPage;
          onPageChange(closestPage);
        }
      };

      const onScroll = () => {
        if (!rafId) {
          rafId = requestAnimationFrame(updateCurrentPage);
        }
      };

      el.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        el.removeEventListener('scroll', onScroll);
        if (rafId) cancelAnimationFrame(rafId);
      };
    }, [scrollEl, totalPages, onPageChange]);

    const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
      if (handActive && e.button === 0 && scrollRef.current) {
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        onSelection(null);
        setIsDragging(true);
        dragStateRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          scrollLeft: scrollRef.current.scrollLeft,
          scrollTop: scrollRef.current.scrollTop,
        };
        return;
      }
      if (e.target === e.currentTarget) {
        window.getSelection()?.removeAllRanges();
        onSelection(null);
      }
    };

    useEffect(() => {
      if (!isDragging) return;
      const onMove = (e: MouseEvent) => {
        const drag = dragStateRef.current;
        const container = scrollRef.current;
        if (!drag || !container) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        container.scrollLeft = drag.scrollLeft - dx;
        container.scrollTop = drag.scrollTop - dy;
      };
      const onUp = () => {
        setIsDragging(false);
        dragStateRef.current = null;
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
    }, [isDragging]);

    const pageNumbers = useMemo(
      () => Array.from({ length: totalPages }, (_, i) => i + 1),
      [totalPages]
    );

    if (loading) {
      return <div className="loading-overlay">正在加载 PDF 文档…</div>;
    }

    if (error || !pdfDoc) {
      return (
        <div className="loading-overlay" style={{ color: 'var(--danger)' }}>
          加载 PDF 失败：{error || '未知错误'}
        </div>
      );
    }

    return (
      <div
        ref={setScrollContainerRef}
        className={`pdf-scroll ${handActive ? 'hand-mode' : ''} ${
          isDragging ? 'is-dragging' : ''
        }`}
        onMouseDown={handleMouseDown}
      >
        <div className="pdf-pages-column">
          {pageNumbers.map((num) => (
            <PdfPageItem
              key={num}
              pdfDoc={pdfDoc}
              pageNumber={num}
              zoom={zoom}
              defaultSize={defaultSize}
              annotations={annotationsByPage.get(num) ?? []}
              scrollRoot={scrollEl}
              handActive={handActive}
              registerEl={registerPageEl}
              onSelection={onSelection}
              onClickAnnotation={onClickAnnotation}
            />
          ))}
        </div>
      </div>
    );
  }
);

PdfViewer.displayName = 'PdfViewer';
