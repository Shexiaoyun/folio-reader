import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Columns2, Copy, Plus, X } from 'lucide-react';
import type {
  Annotation,
  BookIndexEntry,
  BookLocation,
  BookRecord,
  PageTranslation,
  ReaderTheme,
  SelectionPayload,
  TocItem,
} from '../../shared/types';
import { getFormatBadge } from '../utils';
import { PdfViewer, type PdfViewerHandle } from './PdfViewer';
import { EpubViewer, type EpubViewerHandle, type EpubVisiblePageInfo } from './EpubViewer';
import { TextViewer, type TextViewerHandle } from './TextViewer';

export interface ReaderTab {
  tabId: string;
  bookId: string;
  initialPage?: number;
}

export interface EditorGroup {
  id: string;
  tabs: ReaderTab[];
  activeTabId: string;
  flexWeight: number;
}

export interface DragTabInfo {
  fromGroupId: string;
  tabId: string;
  bookId: string;
}

export interface PaneSnapshot {
  groupId: string;
  bookId: string;
  pdfPage: number;
  pdfTotalPages: number;
  pdfZoom: number;
  handTool: boolean;
  toc: TocItem[];
  epubPage?: number;
  epubTotalPages?: number;
  epubChapter?: string;
  epubPageKey?: string;
  epubPageLabel?: string;
}

export interface DocumentPaneHandle {
  goToPage: (page: number) => void;
  scrollEpubPage: (delta: -1 | 1) => void;
  setZoom: (zoom: number) => void;
  toggleHandTool: () => void;
  prevChapter: () => void;
  nextChapter: () => void;
  jumpToAnnotation: (ann: Annotation) => void;
  jumpToLocation: (loc: BookLocation) => void;
  jumpToPageTranslation: (entry: PageTranslation) => void;
  jumpToTocItem: (item: TocItem) => void;
  getCurrentText: (pageNum?: number) => Promise<string>;
  getVisiblePageInfo: (pageNum?: number) => Promise<EpubVisiblePageInfo & { page?: number }>;
  getPageImageDataUrl: (pageNum?: number) => Promise<string>;
  buildBookIndex: () => Promise<BookIndexEntry[]>;
  getSnapshot: () => PaneSnapshot | null;
}

interface DocumentPaneProps {
  group: EditorGroup;
  isActiveGroup: boolean;
  canSplit: boolean;
  booksById: Map<string, BookRecord>;
  annotationsByBook: Map<string, Annotation[]>;
  theme: ReaderTheme;
  fontSize: number;
  defaultPdfZoom: number;
  onFocusGroup: () => void;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onDuplicateSplit: (bookId: string, page?: number) => void;
  onOpenPicker: () => void;
  onFontSizeChange: (nextSize: number) => void;
  onSaveBookProgress: (bookId: string, patch: Partial<BookRecord>) => void;
  onSaveDefaultPdfZoom: (zoom: number) => void;
  onSelection: (bookId: string, payload: SelectionPayload | null) => void;
  onClickAnnotation: (bookId: string, ann: Annotation) => void;
  onSnapshotChange: (snapshot: PaneSnapshot) => void;
  onDragStartTab: (info: DragTabInfo) => void;
  onDragEndTab: () => void;
  onDropTabOnGroup: (zone: 'tabbar' | 'left' | 'right', targetGroupId: string) => void;
}

export const DocumentPane = React.forwardRef<DocumentPaneHandle, DocumentPaneProps>(
  (
    {
      group,
      isActiveGroup,
      canSplit,
      booksById,
      annotationsByBook,
      theme,
      fontSize,
      defaultPdfZoom,
      onFocusGroup,
      onSelectTab,
      onCloseTab,
      onDuplicateSplit,
      onOpenPicker,
      onFontSizeChange,
      onSaveBookProgress,
      onSaveDefaultPdfZoom,
      onSelection,
      onClickAnnotation,
      onSnapshotChange,
      onDragStartTab,
      onDragEndTab,
      onDropTabOnGroup,
    },
    ref
  ) => {
    const activeTab = group.tabs.find((t) => t.tabId === group.activeTabId) ?? group.tabs[0];
    const activeBook = activeTab ? booksById.get(activeTab.bookId) : undefined;
    const annotations = activeBook ? annotationsByBook.get(activeBook.id) ?? [] : [];

    // Independent per-tab UI state so the same book can show different pages side by side!
    const [tabStates, setTabStates] = useState<
      Record<
        string,
        {
          page: number;
          totalPages: number;
          zoom: number;
          handTool: boolean;
          toc: TocItem[];
          epubPage?: number;
          epubTotalPages?: number;
          epubChapter?: string;
          epubPageKey?: string;
          epubPageLabel?: string;
        }
      >
    >({});
    const [jumpTextAnnId, setJumpTextAnnId] = useState<string | null>(null);
    const [dropZone, setDropZone] = useState<'none' | 'left' | 'right' | 'tabbar'>('none');

    const pdfRef = useRef<PdfViewerHandle | null>(null);
    const epubRef = useRef<EpubViewerHandle | null>(null);
    const textRef = useRef<TextViewerHandle | null>(null);

    const getOrInitTabState = useCallback(
      (tab: ReaderTab | undefined, book: BookRecord | undefined) => {
        if (!tab || !book) {
          return { page: 1, totalPages: 0, zoom: defaultPdfZoom, handTool: false, toc: [] };
        }
        return (
          tabStates[tab.tabId] ?? {
            page: tab.initialPage ?? book.currentPage ?? 1,
            totalPages: book.totalPages ?? 0,
            zoom: book.pdfZoom ?? defaultPdfZoom ?? 1.0,
            handTool: false,
            toc: [],
          }
        );
      },
      [tabStates, defaultPdfZoom]
    );

    const currentState = getOrInitTabState(activeTab, activeBook);

    const patchActiveTabState = useCallback(
      (
        patch: Partial<{
          page: number;
          totalPages: number;
          zoom: number;
          handTool: boolean;
          toc: TocItem[];
          epubPage?: number;
          epubTotalPages?: number;
          epubChapter?: string;
          epubPageKey?: string;
          epubPageLabel?: string;
        }>
      ) => {
        if (!activeTab || !activeBook) return;
        setTabStates((prev) => {
          const base = prev[activeTab.tabId] ?? {
            page: activeTab.initialPage ?? activeBook.currentPage ?? 1,
            totalPages: activeBook.totalPages ?? 0,
            zoom: activeBook.pdfZoom ?? defaultPdfZoom ?? 1.0,
            handTool: false,
            toc: [],
          };
          return { ...prev, [activeTab.tabId]: { ...base, ...patch } };
        });
      },
      [activeTab, activeBook, defaultPdfZoom]
    );

    // Emit snapshot whenever active tab's state changes
    useEffect(() => {
      if (!activeBook) return;
      onSnapshotChange({
        groupId: group.id,
        bookId: activeBook.id,
        pdfPage: currentState.page,
        pdfTotalPages: currentState.totalPages,
        pdfZoom: currentState.zoom,
        handTool: currentState.handTool,
        toc: currentState.toc,
        epubPage: currentState.epubPage,
        epubTotalPages: currentState.epubTotalPages,
        epubChapter: currentState.epubChapter,
        epubPageKey: currentState.epubPageKey,
        epubPageLabel: currentState.epubPageLabel,
      });
    }, [
      group.id,
      activeBook?.id,
      currentState.page,
      currentState.totalPages,
      currentState.zoom,
      currentState.handTool,
      currentState.toc,
      currentState.epubPage,
      currentState.epubTotalPages,
      currentState.epubChapter,
      currentState.epubPageKey,
      currentState.epubPageLabel,
      onSnapshotChange,
    ]);

    const goToPage = useCallback(
      (pageNum: number) => {
        if (!activeBook || activeBook.format !== 'pdf') return;
        const clamped = Math.max(
          1,
          currentState.totalPages > 0 ? Math.min(currentState.totalPages, pageNum) : pageNum
        );
        patchActiveTabState({ page: clamped });
        pdfRef.current?.scrollToPage(clamped);
        if (currentState.totalPages > 0) {
          onSaveBookProgress(activeBook.id, {
            currentPage: clamped,
            totalPages: currentState.totalPages,
            progress: Math.round((clamped / currentState.totalPages) * 100),
          });
        }
      },
      [activeBook, currentState.totalPages, patchActiveTabState, onSaveBookProgress]
    );

    const setZoom = useCallback(
      (nextZoom: number) => {
        if (!activeBook || activeBook.format !== 'pdf') return;
        const clamped = Math.max(0.5, Math.min(3.0, +nextZoom.toFixed(2)));
        patchActiveTabState({ zoom: clamped });
        onSaveBookProgress(activeBook.id, { pdfZoom: clamped });
        onSaveDefaultPdfZoom(clamped);
      },
      [activeBook, patchActiveTabState, onSaveBookProgress, onSaveDefaultPdfZoom]
    );

    const toggleHandTool = useCallback(() => {
      patchActiveTabState({ handTool: !currentState.handTool });
    }, [patchActiveTabState, currentState.handTool]);

    const jumpToAnnotation = useCallback(
      (ann: Annotation) => {
        if (!activeBook) return;
        if (activeBook.format === 'pdf' && ann.location.page) {
          goToPage(ann.location.page);
        } else if (activeBook.format === 'epub' && ann.location.cfi) {
          epubRef.current?.goTo(ann.location.cfi);
        } else if (activeBook.format === 'txt' || activeBook.format === 'md') {
          setJumpTextAnnId(ann.id);
          window.setTimeout(() => setJumpTextAnnId(null), 500);
        }
      },
      [activeBook, goToPage]
    );

    const jumpToTocItem = useCallback(
      (item: TocItem) => {
        if (!activeBook) return;
        if (activeBook.format === 'pdf' && item.page) {
          goToPage(item.page);
        } else if (activeBook.format === 'epub' && item.href) {
          epubRef.current?.goTo(item.href);
        } else if ((activeBook.format === 'txt' || activeBook.format === 'md') && item.href) {
          const headings = document.querySelectorAll(
            `.pane-${group.id} .text-paper h1, .pane-${group.id} .text-paper h2, .pane-${group.id} .text-paper h3, .pane-${group.id} .text-paper p`
          );
          for (const el of Array.from(headings)) {
            if (el.textContent && el.textContent.includes(item.href)) {
              el.scrollIntoView({ behavior: 'smooth', block: 'start' });
              break;
            }
          }
        }
      },
      [activeBook, goToPage, group.id]
    );

    useImperativeHandle(
      ref,
      () => ({
        goToPage,
        scrollEpubPage: (delta: -1 | 1) => epubRef.current?.scrollViewportPage(delta),
        setZoom,
        toggleHandTool,
        prevChapter: () => epubRef.current?.prev(),
        nextChapter: () => epubRef.current?.next(),
        jumpToAnnotation,
        jumpToLocation: (loc: BookLocation) => {
          if (!activeBook) return;
          if (activeBook.format === 'pdf' && loc.page) {
            goToPage(loc.page);
          } else if (activeBook.format === 'epub' && loc.cfi) {
            epubRef.current?.goTo(loc.cfi);
          } else if (activeBook.format === 'txt' || activeBook.format === 'md') {
            if (loc.label) {
              const els = document.querySelectorAll(
                `.pane-${group.id} .text-paper h1, .pane-${group.id} .text-paper h2, .pane-${group.id} .text-paper h3, .pane-${group.id} .text-paper p`
              );
              for (const el of Array.from(els)) {
                if (el.textContent && el.textContent.includes(loc.label)) {
                  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  break;
                }
              }
            }
          }
        },
        jumpToPageTranslation: (entry: PageTranslation) => {
          if (!activeBook) return;
          if (activeBook.format === 'pdf' && entry.page) {
            goToPage(entry.page);
          } else if (activeBook.format === 'epub') {
            const target = entry.href || entry.cfi;
            if (target) epubRef.current?.goTo(target, entry.scrollRatio);
          }
        },
        jumpToTocItem,
        getCurrentText: async (pageNum?: number) => {
          if (!activeBook) return '';
          if (activeBook.format === 'pdf' && pdfRef.current) {
            return pdfRef.current.getPageText(pageNum ?? currentState.page);
          }
          if (activeBook.format === 'epub' && epubRef.current) {
            return epubRef.current.getCurrentChapterText();
          }
          if ((activeBook.format === 'txt' || activeBook.format === 'md') && textRef.current) {
            return textRef.current.getCurrentSectionText();
          }
          return '';
        },
        getVisiblePageInfo: async (pageNum?: number) => {
          if (!activeBook) {
            return { key: 'empty', label: '当前页', text: '' };
          }
          if (activeBook.format === 'pdf' && pdfRef.current) {
            const p = pageNum ?? currentState.page;
            const text = await pdfRef.current.getPageText(p);
            return { key: `p:${p}`, label: `第 ${p} 页`, text, page: p };
          }
          if (activeBook.format === 'epub' && epubRef.current) {
            return epubRef.current.getVisiblePageInfo();
          }
          if ((activeBook.format === 'txt' || activeBook.format === 'md') && textRef.current) {
            const text = textRef.current.getCurrentSectionText();
            return { key: `t:${activeBook.id}:cur`, label: '当前视图', text };
          }
          return { key: 'empty', label: '当前页', text: '' };
        },
        getPageImageDataUrl: async (pageNum?: number) => {
          if (!activeBook || activeBook.format !== 'pdf' || !pdfRef.current) return '';
          return pdfRef.current.getPageImageDataUrl(pageNum ?? currentState.page);
        },
        buildBookIndex: async () => {
          if (!activeBook) return [];
          if (activeBook.format === 'pdf' && pdfRef.current) {
            return pdfRef.current.buildBookIndex();
          }
          if (activeBook.format === 'epub' && epubRef.current) {
            return epubRef.current.buildBookIndex();
          }
          return [];
        },
        getSnapshot: () =>
          activeBook
            ? {
                groupId: group.id,
                bookId: activeBook.id,
                pdfPage: currentState.page,
                pdfTotalPages: currentState.totalPages,
                pdfZoom: currentState.zoom,
                handTool: currentState.handTool,
                toc: currentState.toc,
                epubPage: currentState.epubPage,
                epubTotalPages: currentState.epubTotalPages,
                epubChapter: currentState.epubChapter,
                epubPageKey: currentState.epubPageKey,
                epubPageLabel: currentState.epubPageLabel,
              }
            : null,
      }),
      [
        activeBook,
        currentState,
        goToPage,
        setZoom,
        toggleHandTool,
        jumpToAnnotation,
        jumpToTocItem,
        group.id,
      ]
    );

    const handleStageDragOver = (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('application/x-folio-tab')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      if (canSplit && relX < 0.28) {
        setDropZone('left');
      } else if (canSplit && relX > 0.72) {
        setDropZone('right');
      } else {
        setDropZone('tabbar');
      }
    };

    const handleStageDrop = (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('application/x-folio-tab')) return;
      e.preventDefault();
      const zone = dropZone === 'none' ? 'tabbar' : dropZone;
      setDropZone('none');
      onDropTabOnGroup(zone, group.id);
    };

    if (!activeBook || !activeTab) {
      return null;
    }

    return (
      <section
        className={`editor-group pane-${group.id} ${isActiveGroup ? 'active' : ''}`}
        style={{ flex: group.flexWeight || 1 }}
        onMouseDown={onFocusGroup}
      >
        {/* VS Code-style Tab Strip */}
        <div
          className={`tabs-bar ${dropZone === 'tabbar' ? 'drop-highlight' : ''}`}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('application/x-folio-tab')) return;
            e.preventDefault();
            e.stopPropagation();
            setDropZone('tabbar');
          }}
          onDragLeave={() => setDropZone('none')}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes('application/x-folio-tab')) return;
            e.preventDefault();
            e.stopPropagation();
            setDropZone('none');
            onDropTabOnGroup('tabbar', group.id);
          }}
        >
          <div className="tabs-scroll">
            {group.tabs.map((tab) => {
              const book = booksById.get(tab.bookId);
              if (!book) return null;
              const badge = getFormatBadge(book.format);
              const isTabActive = tab.tabId === activeTab.tabId;
              return (
                <div
                  key={tab.tabId}
                  className={`editor-tab ${isTabActive ? 'active' : ''}`}
                  draggable
                  title={`${book.title}（可拖拽至左右边缘分屏对照阅读）`}
                  onClick={() => {
                    onFocusGroup();
                    onSelectTab(tab.tabId);
                  }}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-folio-tab', tab.tabId);
                    e.dataTransfer.effectAllowed = 'move';
                    onDragStartTab({
                      fromGroupId: group.id,
                      tabId: tab.tabId,
                      bookId: tab.bookId,
                    });
                  }}
                  onDragEnd={() => {
                    setDropZone('none');
                    onDragEndTab();
                  }}
                >
                  <span
                    className="tab-format-dot"
                    style={{ background: badge.color }}
                    title={badge.label}
                  />
                  <span className="tab-title">{book.title}</span>
                  <button
                    className="tab-close-btn"
                    title="关闭标签页"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.tabId);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="tabs-actions">
            <button
              className="btn btn-ghost btn-icon btn-sm"
              title="打开另一本书到新标签页"
              onClick={onOpenPicker}
            >
              <Plus size={14} />
            </button>
            {canSplit && (
              <>
                <button
                  className="btn btn-ghost btn-icon btn-sm"
                  title="复制当前文档并在右侧分屏打开（适合对照前文阅读）"
                  onClick={() =>
                    onDuplicateSplit(
                      activeBook.id,
                      activeBook.format === 'pdf' ? currentState.page : undefined
                    )
                  }
                >
                  {group.tabs.length > 1 ? <Copy size={13} /> : <Columns2 size={14} />}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Document Stage */}
        <div
          className="editor-stage"
          onDragOver={handleStageDragOver}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDropZone('none');
            }
          }}
          onDrop={handleStageDrop}
        >
          {activeBook.format === 'pdf' && (
            <PdfViewer
              key={activeTab.tabId}
              ref={pdfRef}
              book={activeBook}
              annotations={annotations}
              initialPage={activeTab.initialPage ?? activeBook.currentPage ?? 1}
              zoom={currentState.zoom}
              handTool={currentState.handTool}
              onZoomChange={setZoom}
              onDocumentLoaded={(info) => {
                patchActiveTabState({ totalPages: info.totalPages, toc: info.toc });
                if (info.author && !activeBook.author) {
                  onSaveBookProgress(activeBook.id, { author: info.author });
                }
              }}
              onPageChange={(page) => {
                patchActiveTabState({ page });
                if (currentState.totalPages > 0) {
                  onSaveBookProgress(activeBook.id, {
                    currentPage: page,
                    totalPages: currentState.totalPages,
                    progress: Math.round((page / currentState.totalPages) * 100),
                  });
                }
              }}
              onSelection={(payload) => onSelection(activeBook.id, payload)}
              onClickAnnotation={(ann) => onClickAnnotation(activeBook.id, ann)}
            />
          )}

          {activeBook.format === 'epub' && (
            <EpubViewer
              key={activeTab.tabId}
              ref={epubRef}
              book={activeBook}
              annotations={annotations}
              theme={theme}
              fontSize={fontSize}
              onFontSizeChange={onFontSizeChange}
              onDocumentLoaded={(info) => {
                patchActiveTabState({ toc: info.toc });
                if (info.author && !activeBook.author) {
                  onSaveBookProgress(activeBook.id, { author: info.author });
                }
              }}
              onLocationChange={(cfi, progress) => {
                onSaveBookProgress(activeBook.id, { currentCfi: cfi, progress });
              }}
              onViewportPageChange={(meta) => {
                patchActiveTabState({
                  epubPage: meta.page,
                  epubTotalPages: meta.totalPages,
                  epubChapter: meta.chapter,
                  epubPageKey: meta.key,
                  epubPageLabel: meta.label,
                });
              }}
              onSelection={(payload) => onSelection(activeBook.id, payload)}
              onClickAnnotation={(ann) => onClickAnnotation(activeBook.id, ann)}
            />
          )}

          {(activeBook.format === 'txt' || activeBook.format === 'md') && (
            <TextViewer
              key={activeTab.tabId}
              ref={textRef}
              book={activeBook}
              annotations={annotations}
              fontSize={fontSize}
              jumpTargetId={jumpTextAnnId}
              onFontSizeChange={onFontSizeChange}
              onDocumentLoaded={(info) => patchActiveTabState({ toc: info.toc })}
              onProgressChange={(ratio) => {
                onSaveBookProgress(activeBook.id, {
                  scrollRatio: ratio,
                  progress: Math.round(ratio * 100),
                });
              }}
              onSelection={(payload) => onSelection(activeBook.id, payload)}
              onClickAnnotation={(ann) => onClickAnnotation(activeBook.id, ann)}
            />
          )}

          {dropZone === 'left' && (
            <div className="split-drop-preview left">松开在左侧分屏打开</div>
          )}
          {dropZone === 'right' && (
            <div className="split-drop-preview right">松开在右侧分屏打开</div>
          )}
        </div>
      </section>
    );
  }
);

DocumentPane.displayName = 'DocumentPane';
