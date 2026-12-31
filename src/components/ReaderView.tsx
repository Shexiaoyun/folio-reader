import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookText,
  Camera,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FolderOpen,
  Hand,
  Languages,
  List,
  Minus,
  Moon,
  NotebookPen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Settings,
  Sparkles,
  Square,
  Sun,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
  Loader2,
} from 'lucide-react';
import type {
  AiChatMessage,
  Annotation,
  AnnotationStyle,
  AppSettings,
  BookRecord,
  BookTranslations,
  HighlightColor,
  PageTranslation,
  ReaderTheme,
  SelectionPayload,
  SelectionTranslation,
  TocItem,
} from '../../shared/types';
import { getFormatBadge, uid } from '../utils';
import {
  DocumentPane,
  type DocumentPaneHandle,
  type DragTabInfo,
  type EditorGroup,
  type PaneSnapshot,
} from './DocumentPane';
import { SelectionPopover } from './SelectionPopover';
import { NotesPanel } from './NotesPanel';
import { AiPanel } from './AiPanel';
import { TranslationPanel } from './TranslationPanel';
import { MarginTranslationCard } from './MarginTranslationCard';
import { ScreenshotOverlay } from './ScreenshotOverlay';
import { TtsPlaybackQueue } from '../voice/tts-queue';
import { extractCompleteSentences } from '../voice/speech-text';
import { ContinuousVadSession, VoiceRecorder } from '../voice/audio-recorder';
import { RealtimeAudioBridge } from '../voice/realtime-audio';

type SidebarTab = 'notes' | 'ai' | 'translate' | 'toc';

interface ReaderViewProps {
  book: BookRecord;
  allBooks: BookRecord[];
  settings: AppSettings;
  onBack: () => void;
  onBookUpdated: (book: BookRecord) => void;
  onImportBooks: () => Promise<void>;
  onUpdateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  onOpenSettings: () => void;
  onToast: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

const MAX_GROUPS = 3;

export const ReaderView: React.FC<ReaderViewProps> = ({
  book: initialBook,
  allBooks,
  settings,
  onBack,
  onBookUpdated,
  onImportBooks,
  onUpdateSettings,
  onOpenSettings,
  onToast,
}) => {
  // VS Code-style editor groups (1 to 3 side-by-side split panes)
  const [groups, setGroups] = useState<EditorGroup[]>(() => {
    const firstTabId = uid();
    return [
      {
        id: uid(),
        tabs: [{ tabId: firstTabId, bookId: initialBook.id, initialPage: initialBook.currentPage }],
        activeTabId: firstTabId,
        flexWeight: 1,
      },
    ];
  });
  const [activeGroupId, setActiveGroupId] = useState<string>(() => groups[0].id);
  const [paneSnapshots, setPaneSnapshots] = useState<Record<string, PaneSnapshot>>({});
  const [draggingTab, setDraggingTab] = useState<DragTabInfo | null>(null);
  const [resizingGroupIdx, setResizingGroupIdx] = useState<number | null>(null);
  const [pickerTargetGroupId, setPickerTargetGroupId] = useState<string | null>(null);

  // Per-book caches (so split panes viewing the same PDF share live highlights!)
  const [annotationsByBook, setAnnotationsByBook] = useState<Map<string, Annotation[]>>(
    () => new Map()
  );
  const [chatsByBook, setChatsByBook] = useState<Map<string, AiChatMessage[]>>(() => new Map());
  const [translationsByBook, setTranslationsByBook] = useState<Map<string, BookTranslations>>(
    () => new Map()
  );
  const [translatingPageKey, setTranslatingPageKey] = useState<string | null>(null);
  const [topTranslationCardId, setTopTranslationCardId] = useState<string | null>(null);
  const [selectedEpubPage, setSelectedEpubPage] = useState<{
    bookId: string;
    key: string;
    label: string;
  } | null>(null);
  const [undoByBook, setUndoByBook] = useState<
    Record<string, Array<{ label: string; before: Annotation[]; after: Annotation[] }>>
  >({});
  const [redoByBook, setRedoByBook] = useState<
    Record<string, Array<{ label: string; before: Annotation[]; after: Annotation[] }>>
  >({});

  // Right utility sidebar (AI / Notes / TOC)
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState<number>(
    Math.max(300, Math.min(720, settings.sidebarWidth || 400))
  );
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [activeTab, setActiveTab] = useState<SidebarTab>('ai');

  const [selection, setSelection] = useState<{
    bookId: string;
    payload: SelectionPayload;
  } | null>(null);
  const [pendingAiContext, setPendingAiContext] = useState<SelectionPayload | null>(null);
  const [pendingImage, setPendingImage] = useState<{
    dataUrl: string;
    locationLabel?: string;
  } | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [focusedAnnotationId, setFocusedAnnotationId] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [agentStatus, setAgentStatus] = useState<string | null>(null);
  const [voiceMode, setVoiceMode] = useState<
    'idle' | 'recording' | 'transcribing' | 'continuous' | 'realtime'
  >('idle');
  const [voiceStatusText, setVoiceStatusText] = useState<string | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [transcribedDraft, setTranscribedDraft] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [exportingAll, setExportingAll] = useState(false);
  const [pdfPageInput, setPdfPageInput] = useState<string>(String(initialBook.currentPage ?? 1));

  const [noteModal, setNoteModal] = useState<{
    bookId: string;
    selection: SelectionPayload;
    color: HighlightColor;
    note: string;
  } | null>(null);

  const paneRefs = useRef<Map<string, DocumentPaneHandle>>(new Map());
  const groupsAreaRef = useRef<HTMLDivElement | null>(null);
  const activeStreamIdRef = useRef<string | null>(null);
  const streamTargetRef = useRef<{ bookId: string; msgId: string } | null>(null);
  const chatsByBookRef = useRef(chatsByBook);
  chatsByBookRef.current = chatsByBook;
  const indexedBooksRef = useRef<Set<string>>(new Set());
  const progressTimersRef = useRef<Map<string, number>>(new Map());
  const pendingPatchesRef = useRef<Map<string, Partial<BookRecord>>>(new Map());
  const mountedRef = useRef(true);
  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const groupDragRef = useRef<{
    idx: number;
    startX: number;
    leftW: number;
    rightW: number;
    totalPx: number;
  } | null>(null);

  const booksById = useMemo(() => {
    const map = new Map<string, BookRecord>();
    map.set(initialBook.id, initialBook);
    for (const b of allBooks) map.set(b.id, b);
    return map;
  }, [allBooks, initialBook]);

  const activeGroup = groups.find((g) => g.id === activeGroupId) ?? groups[0];
  const activeTabObj =
    activeGroup?.tabs.find((t) => t.tabId === activeGroup.activeTabId) ?? activeGroup?.tabs[0];
  const activeBook =
    (activeTabObj ? booksById.get(activeTabObj.bookId) : undefined) ?? initialBook;
  const activeSnapshot = paneSnapshots[activeGroup?.id ?? ''];
  const activePage = activeSnapshot?.pdfPage ?? activeBook.currentPage ?? 1;
  const activeTotalPages = activeSnapshot?.pdfTotalPages ?? activeBook.totalPages ?? 0;
  const activeZoom = activeSnapshot?.pdfZoom ?? activeBook.pdfZoom ?? settings.defaultPdfZoom ?? 1.0;
  const activeHandTool = activeSnapshot?.handTool ?? false;
  const activeToc: TocItem[] = activeSnapshot?.toc ?? [];

  const activeAnnotations = annotationsByBook.get(activeBook.id) ?? [];
  const activeMessages = chatsByBook.get(activeBook.id) ?? [];
  const activeTranslations: BookTranslations = translationsByBook.get(activeBook.id) ?? {
    pages: {},
    selections: [],
  };
  const currentPageKey =
    activeBook.format === 'pdf'
      ? `p:${activePage}`
      : activeSnapshot?.epubPageKey ||
        (selectedEpubPage?.bookId === activeBook.id ? selectedEpubPage.key : 'e:current');
  const currentPageLabel =
    activeBook.format === 'pdf'
      ? `第 ${activePage} 页`
      : activeSnapshot?.epubPageLabel ||
        (selectedEpubPage?.bookId === activeBook.id ? selectedEpubPage.label : '当前页');
  const activePageTranslation: PageTranslation | null =
    activeTranslations.pages[currentPageKey] ?? null;
  const cachedPageTranslations = useMemo(() => {
    return Object.values(activeTranslations.pages).sort((a, b) => {
      if (a.page && b.page) return a.page - b.page;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [activeTranslations.pages]);
  const floatingSelections = activeTranslations.selections.filter(
    (s) => typeof s.posX === 'number' && typeof s.posY === 'number'
  );
  const leftSelections = activeTranslations.selections.filter(
    (s) => !(typeof s.posX === 'number' && typeof s.posY === 'number') && s.side === 'left'
  );
  const rightSelections = activeTranslations.selections.filter(
    (s) => !(typeof s.posX === 'number' && typeof s.posY === 'number') && s.side !== 'left'
  );
  const targetLang = settings.translationTargetLang?.trim() || '简体中文';
  const activeUndoStack = undoByBook[activeBook.id] ?? [];
  const activeRedoStack = redoByBook[activeBook.id] ?? [];
  const annotationsByBookRef = useRef(annotationsByBook);
  annotationsByBookRef.current = annotationsByBook;
  const undoByBookRef = useRef(undoByBook);
  undoByBookRef.current = undoByBook;
  const redoByBookRef = useRef(redoByBook);
  redoByBookRef.current = redoByBook;
  const activeBookIdRef = useRef(activeBook.id);
  activeBookIdRef.current = activeBook.id;

  // Keep page input in sync with focused pane
  useEffect(() => {
    setPdfPageInput(String(activePage));
  }, [activePage, activeGroup?.id, activeBook.id]);

  // Load annotations & chats for every opened book lazily
  const ensureBookDataLoaded = useCallback((bookId: string) => {
    window.folioAPI
      .listAnnotations(bookId)
      .then((list) => {
        if (!mountedRef.current) return;
        setAnnotationsByBook((prev) => {
          const next = new Map(prev);
          next.set(bookId, list);
          return next;
        });
      })
      .catch(console.error);

    window.folioAPI
      .listChats(bookId)
      .then((list) => {
        if (!mountedRef.current) return;
        setChatsByBook((prev) => {
          const next = new Map(prev);
          next.set(bookId, list);
          return next;
        });
      })
      .catch(console.error);

    window.folioAPI
      .getBookTranslations(bookId)
      .then((data) => {
        if (!mountedRef.current) return;
        setTranslationsByBook((prev) => {
          const next = new Map(prev);
          next.set(bookId, data);
          return next;
        });
      })
      .catch(console.error);
  }, []);

  useEffect(() => {
    ensureBookDataLoaded(initialBook.id);
  }, [initialBook.id, ensureBookDataLoaded]);

  // Cleanup debounced progress timers on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      progressTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
      progressTimersRef.current.clear();
      pendingPatchesRef.current.forEach((patch, bId) => {
        window.folioAPI
          .updateBook(bId, { ...patch, lastOpenedAt: new Date().toISOString() })
          .catch(() => {});
      });
      pendingPatchesRef.current.clear();
    };
  }, []);

  const scheduleBookProgress = useCallback(
    (bookId: string, patch: Partial<BookRecord>) => {
      const merged = { ...(pendingPatchesRef.current.get(bookId) ?? {}), ...patch };
      pendingPatchesRef.current.set(bookId, merged);
      const prevTimer = progressTimersRef.current.get(bookId);
      if (prevTimer) window.clearTimeout(prevTimer);

      const timer = window.setTimeout(() => {
        progressTimersRef.current.delete(bookId);
        const toSave = pendingPatchesRef.current.get(bookId);
        pendingPatchesRef.current.delete(bookId);
        if (!toSave) return;
        window.folioAPI
          .updateBook(bookId, { ...toSave, lastOpenedAt: new Date().toISOString() })
          .then((updated) => {
            if (updated && mountedRef.current) onBookUpdated(updated);
          })
          .catch(() => {});
      }, 300);
      progressTimersRef.current.set(bookId, timer);
    },
    [onBookUpdated]
  );

  const handleBack = useCallback(() => {
    progressTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
    progressTimersRef.current.clear();
    pendingPatchesRef.current.forEach((patch, bId) => {
      window.folioAPI
        .updateBook(bId, { ...patch, lastOpenedAt: new Date().toISOString() })
        .catch(() => {});
    });
    pendingPatchesRef.current.clear();
    onBack();
  }, [onBack]);

  // Sync sidebar width from settings
  useEffect(() => {
    if (typeof settings.sidebarWidth === 'number' && !resizingSidebar) {
      setSidebarWidth(Math.max(300, Math.min(820, settings.sidebarWidth)));
    }
  }, [settings.sidebarWidth, resizingSidebar]);

  // Right utility sidebar drag resize
  useEffect(() => {
    if (!resizingSidebar) return;
    const onMove = (e: MouseEvent) => {
      const maxW = Math.min(900, Math.floor(window.innerWidth * 0.68));
      const nextW = Math.max(300, Math.min(maxW, window.innerWidth - e.clientX));
      setSidebarWidth(nextW);
    };
    const onUp = () => {
      setResizingSidebar(false);
      onUpdateSettings({ sidebarWidth: sidebarWidthRef.current }).catch(() => {});
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizingSidebar, onUpdateSettings]);

  // Split editor groups drag resize
  useEffect(() => {
    if (resizingGroupIdx === null) return;
    const onMove = (e: MouseEvent) => {
      const drag = groupDragRef.current;
      if (!drag) return;
      const dx = e.clientX - drag.startX;
      const sumW = drag.leftW + drag.rightW;
      const deltaW = (dx / Math.max(1, drag.totalPx)) * sumW;
      const minW = sumW * 0.2;
      const nextLeft = Math.max(minW, Math.min(sumW - minW, drag.leftW + deltaW));
      const nextRight = sumW - nextLeft;
      setGroups((prev) =>
        prev.map((g, i) => {
          if (i === drag.idx) return { ...g, flexWeight: nextLeft };
          if (i === drag.idx + 1) return { ...g, flexWeight: nextRight };
          return g;
        })
      );
    };
    const onUp = () => {
      setResizingGroupIdx(null);
      groupDragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizingGroupIdx]);

  // Dismiss selection popover when clicking outside or scrolling
  useEffect(() => {
    if (!selection) return;
    const handleGlobalMouseDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.('.selection-popover')) return;
      setSelection(null);
    };
    const handleScroll = (e: Event) => {
      const target = e.target as Element | null;
      if (target?.closest?.('.sidebar')) return;
      setSelection(null);
    };
    document.addEventListener('mousedown', handleGlobalMouseDown, true);
    document.addEventListener('scroll', handleScroll, true);
    return () => {
      document.removeEventListener('mousedown', handleGlobalMouseDown, true);
      document.removeEventListener('scroll', handleScroll, true);
    };
  }, [selection]);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const voiceModeRef = useRef(voiceMode);
  voiceModeRef.current = voiceMode;
  const ttsQueueRef = useRef<TtsPlaybackQueue | null>(null);
  const ttsStreamBufRef = useRef('');
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const vadRef = useRef<ContinuousVadSession | null>(null);
  const realtimeAudioRef = useRef<RealtimeAudioBridge | null>(null);
  const realtimeMsgIdRef = useRef<string | null>(null);
  const handleSendAiRef = useRef<(prompt: string) => void>(() => {});
  const handleToggleRecordRef = useRef<() => void>(() => {});

  // Initialize streaming TTS playback queue
  useEffect(() => {
    ttsQueueRef.current = new TtsPlaybackQueue(
      () => settingsRef.current.voice,
      (id) => setSpeakingMessageId(id),
      {
        allowSystemFallback: false,
        onError: (err) => onToast(`朗读失败：${err.message}`, 'error'),
      }
    );
    return () => {
      ttsQueueRef.current?.stop();
      recorderRef.current?.cancel();
      vadRef.current?.stop();
      realtimeAudioRef.current?.stop();
      window.folioAPI.stopRealtime().catch(() => {});
    };
  }, [onToast]);

  const handleToggleReadPage = useCallback(async () => {
    if (speakingMessageId === 'current-page') {
      ttsQueueRef.current?.stop();
      return;
    }
    const pane = paneRefs.current.get(activeGroupId);
    if (!pane) return;
    const text = (await pane.getCurrentText(activePage))?.trim() ?? '';
    if (!text) {
      onToast('当前页没有可朗读的文字（可能是扫描版图片）', 'info');
      return;
    }
    const label =
      activeBook.format === 'pdf' ? `第 ${activePage} 页` : '当前章节';
    onToast(`正在朗读${label}（已自动分句并预取下一句）`, 'info');
    ttsQueueRef.current?.speakImmediate(text, 'current-page');
  }, [speakingMessageId, activeGroupId, activePage, activeBook.format, onToast]);

  const handleTranslatePage = useCallback(
    async (forceRefresh = false) => {
      setSidebarOpen(true);
      setActiveTab('translate');

      const pane = paneRefs.current.get(activeGroupId);
      if (!pane) return;

      const pageInfo = await pane.getVisiblePageInfo(activePage);
      const pageKey = pageInfo.key;
      const pageLabel = pageInfo.label;

      if (activeBook.format !== 'pdf') {
        setSelectedEpubPage({ bookId: activeBook.id, key: pageKey, label: pageLabel });
      }

      const existing = activeTranslations.pages[pageKey];
      if (existing && !forceRefresh) {
        return;
      }

      setTranslatingPageKey(pageKey);
      try {
        const text = pageInfo.text.trim();
        let sourceMode: 'text' | 'image' = 'text';
        let imageDataUrl = '';

        if (activeBook.format === 'pdf' && text.length < 15) {
          sourceMode = 'image';
          onToast('检测到图片/扫描页，正在通过视觉模型翻译整页…', 'info');
          imageDataUrl = await pane.getPageImageDataUrl(activePage);
          if (!imageDataUrl) {
            onToast('无法截取当前 PDF 页面图像，请重试', 'error');
            return;
          }
        } else if (!text) {
          onToast('当前页没有可翻译的内容', 'info');
          return;
        }

        const res = await window.folioAPI.translateContent({
          text: sourceMode === 'text' ? text : undefined,
          imageDataUrl: sourceMode === 'image' ? imageDataUrl : undefined,
          targetLang,
          mode: 'page',
          bookTitle: activeBook.title,
        });

        if (!res.ok || !res.text) {
          onToast(res.error || '整页翻译失败', 'error');
          return;
        }

        const entry: PageTranslation = {
          key: pageKey,
          label: pageLabel,
          page: activeBook.format === 'pdf' ? activePage : undefined,
          href: pageInfo.href,
          cfi: pageInfo.cfi,
          scrollRatio: pageInfo.scrollRatio,
          sourceMode,
          translatedText: res.text,
          targetLang,
          model: settings.ai.model,
          updatedAt: new Date().toISOString(),
        };
        const updated = await window.folioAPI.savePageTranslation(activeBook.id, entry);
        setTranslationsByBook((prev) => new Map(prev).set(activeBook.id, updated));
        onToast(`已完成「${pageLabel}」翻译并持久化保存到本地`, 'success');
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err), 'error');
      } finally {
        setTranslatingPageKey(null);
      }
    },
    [
      activeTranslations.pages,
      activeGroupId,
      activePage,
      activeBook.id,
      activeBook.format,
      activeBook.title,
      targetLang,
      settings.ai.model,
      onToast,
    ]
  );

  const handleDeletePageTranslation = useCallback(
    async (key: string) => {
      const updated = await window.folioAPI.deletePageTranslation(activeBook.id, key);
      setTranslationsByBook((prev) => new Map(prev).set(activeBook.id, updated));
      onToast('已删除该页译文缓存', 'info');
    },
    [activeBook.id, onToast]
  );

  const handleTranslateSelection = useCallback(
    async (bookId: string, payload: SelectionPayload) => {
      setSelection(null);
      window.getSelection()?.removeAllRanges();
      const id = uid();
      const areaRect = groupsAreaRef.current?.getBoundingClientRect();
      const areaW = areaRect?.width ?? Math.max(400, window.innerWidth - 420);
      const areaH = areaRect?.height ?? Math.max(400, window.innerHeight - 100);
      const preferredSide: 'left' | 'right' =
        payload.anchorX - (areaRect?.left ?? 0) > areaW * 0.56 ? 'left' : 'right';
      const existingCount = (translationsByBook.get(bookId)?.selections ?? []).length;
      const offsetStep = (existingCount % 5) * 22;
      const initX =
        preferredSide === 'right'
          ? Math.max(12, Math.min(areaW - 292, areaW - 296 - offsetStep * 0.5))
          : Math.max(12, 16 + offsetStep * 0.5);
      const relAnchorY = payload.anchorY - (areaRect?.top ?? 48);
      const initY = Math.max(48, Math.min(areaH - 220, relAnchorY - 24 + offsetStep));
      setTopTranslationCardId(id);

      const placeholder: SelectionTranslation = {
        id,
        quote: payload.text,
        translatedText: '',
        location: payload.location,
        rects: payload.rects,
        context: payload.context,
        locationLabel: payload.location.label,
        page: payload.location.page,
        targetLang,
        side: preferredSide,
        posX: Math.round(initX),
        posY: Math.round(initY),
        createdAt: new Date().toISOString(),
        isLoading: true,
      };

      setTranslationsByBook((prev) => {
        const cur = prev.get(bookId) ?? { pages: {}, selections: [] };
        return new Map(prev).set(bookId, {
          ...cur,
          selections: [placeholder, ...cur.selections],
        });
      });

      const bookTitle = booksById.get(bookId)?.title;
      const res = await window.folioAPI.translateContent({
        text: payload.text,
        targetLang,
        mode: 'selection',
        bookTitle,
      });

      setTranslationsByBook((prev) => {
        const cur = prev.get(bookId) ?? { pages: {}, selections: [] };
        const nextList = cur.selections.map((item) =>
          item.id === id
            ? {
                ...item,
                translatedText: res.ok && res.text ? res.text : '',
                isLoading: false,
                error: res.ok ? undefined : res.error || '翻译失败',
              }
            : item
        );
        if (res.ok) {
          window.folioAPI.saveSelectionTranslations(bookId, nextList).catch(() => {});
        }
        return new Map(prev).set(bookId, { ...cur, selections: nextList });
      });
    },
    [booksById, targetLang]
  );

  const handleFlipSelectionTranslation = useCallback(
    (id: string) => {
      const areaW = groupsAreaRef.current?.clientWidth ?? 800;
      setTopTranslationCardId(id);
      setTranslationsByBook((prev) => {
        const cur = prev.get(activeBook.id);
        if (!cur) return prev;
        const nextList = cur.selections.map((item) => {
          if (item.id !== id) return item;
          const nextSide: 'left' | 'right' = item.side === 'left' ? 'right' : 'left';
          const nextX =
            nextSide === 'right' ? Math.max(12, areaW - 296) : 16;
          return {
            ...item,
            side: nextSide,
            posX: Math.round(nextX),
            posY: typeof item.posY === 'number' ? item.posY : 64,
          };
        });
        window.folioAPI.saveSelectionTranslations(activeBook.id, nextList).catch(() => {});
        return new Map(prev).set(activeBook.id, { ...cur, selections: nextList });
      });
    },
    [activeBook.id]
  );

  const handleMoveSelectionTranslation = useCallback(
    (id: string, posX: number, posY: number) => {
      setTranslationsByBook((prev) => {
        const cur = prev.get(activeBook.id);
        if (!cur) return prev;
        const nextList = cur.selections.map((item) =>
          item.id === id ? { ...item, posX, posY } : item
        );
        window.folioAPI.saveSelectionTranslations(activeBook.id, nextList).catch(() => {});
        return new Map(prev).set(activeBook.id, { ...cur, selections: nextList });
      });
    },
    [activeBook.id]
  );

  const handleEditSelectionTranslation = useCallback(
    (id: string, nextText: string) => {
      setTranslationsByBook((prev) => {
        const cur = prev.get(activeBook.id);
        if (!cur) return prev;
        const nextList = cur.selections.map((item) =>
          item.id === id ? { ...item, translatedText: nextText } : item
        );
        window.folioAPI.saveSelectionTranslations(activeBook.id, nextList).catch(() => {});
        return new Map(prev).set(activeBook.id, { ...cur, selections: nextList });
      });
      onToast('译文修改已保存', 'success');
    },
    [activeBook.id, onToast]
  );

  const handleJumpSelectionTranslation = useCallback(
    (item: SelectionTranslation) => {
      const pane = paneRefs.current.get(activeGroupId);
      if (!pane) return;
      if (item.location) {
        pane.jumpToLocation(item.location);
      } else if (item.page) {
        pane.goToPage(item.page);
      }
    },
    [activeGroupId]
  );

  const handleAddTranslationToNotes = useCallback(
    async (item: SelectionTranslation) => {
      const selPayload: SelectionPayload = {
        text: item.quote,
        context: item.context,
        location: item.location ?? {
          page: item.page,
          label: item.locationLabel || (item.page ? `第 ${item.page} 页` : '划选译文'),
        },
        rects: item.rects,
        anchorX: 0,
        anchorY: 0,
      };
      await createAnnotation(activeBook.id, selPayload, 'highlight', 'blue', item.translatedText);
      setSidebarOpen(true);
      setActiveTab('notes');
      onToast('已将原文与译文添加到笔记', 'success');
    },
    [activeBook.id, onToast]
  );

  const handleDismissSelectionTranslation = useCallback(
    (id: string) => {
      setTranslationsByBook((prev) => {
        const cur = prev.get(activeBook.id);
        if (!cur) return prev;
        const nextList = cur.selections.filter((item) => item.id !== id);
        window.folioAPI.saveSelectionTranslations(activeBook.id, nextList).catch(() => {});
        return new Map(prev).set(activeBook.id, { ...cur, selections: nextList });
      });
    },
    [activeBook.id]
  );

  // Listen for Stage 3 Realtime WebSocket events
  useEffect(() => {
    const unsub = window.folioAPI.onRealtimeEvent((ev) => {
      const bookId = activeBookIdRef.current;
      if (ev.type === 'status') {
        setVoiceStatusText(ev.message ?? null);
      } else if (ev.type === 'speech_started') {
        realtimeAudioRef.current?.interruptPlayback();
        window.folioAPI.interruptRealtime().catch(() => {});
      } else if (ev.type === 'audio_delta' && ev.data) {
        realtimeAudioRef.current?.playPcmDelta(ev.data);
      } else if (ev.type === 'user_transcript' && ev.data) {
        const userMsg: AiChatMessage = {
          id: uid(),
          role: 'user',
          content: ev.data,
          createdAt: new Date().toISOString(),
        };
        setChatsByBook((prev) => {
          const nextList = [...(prev.get(bookId) ?? []), userMsg];
          window.folioAPI.saveChats(bookId, nextList).catch(() => {});
          return new Map(prev).set(bookId, nextList);
        });
      } else if (ev.type === 'transcript_delta' && ev.data) {
        setChatsByBook((prev) => {
          const list = [...(prev.get(bookId) ?? [])];
          let targetId = realtimeMsgIdRef.current;
          if (!targetId) {
            targetId = uid();
            realtimeMsgIdRef.current = targetId;
            list.push({
              id: targetId,
              role: 'assistant',
              content: ev.data!,
              createdAt: new Date().toISOString(),
              isStreaming: true,
            });
          } else {
            const idx = list.findIndex((m) => m.id === targetId);
            if (idx >= 0) {
              list[idx] = { ...list[idx], content: list[idx].content + ev.data! };
            }
          }
          return new Map(prev).set(bookId, list);
        });
      } else if (ev.type === 'transcript_done') {
        const targetId = realtimeMsgIdRef.current;
        realtimeMsgIdRef.current = null;
        if (targetId) {
          setChatsByBook((prev) => {
            const list = (prev.get(bookId) ?? []).map((m) =>
              m.id === targetId
                ? { ...m, content: ev.data ?? m.content, isStreaming: false }
                : m
            );
            window.folioAPI.saveChats(bookId, list).catch(() => {});
            return new Map(prev).set(bookId, list);
          });
        }
      } else if (ev.type === 'error') {
        onToast(ev.message || '实时语音出错', 'error');
        setVoiceStatusText(ev.message ?? null);
      } else if (ev.type === 'closed') {
        realtimeAudioRef.current?.stop();
        realtimeAudioRef.current = null;
        realtimeMsgIdRef.current = null;
        if (voiceModeRef.current === 'realtime') {
          setVoiceMode('idle');
          setVoiceStatusText(null);
          setMicLevel(0);
        }
      }
    });
    return unsub;
  }, [onToast]);

  // Listen for streaming AI chunks (with Stage 2 sentence-level streaming TTS!)
  useEffect(() => {
    const unsubscribe = window.folioAPI.onAiChunk((event) => {
      if (event.requestId !== activeStreamIdRef.current) return;
      const target = streamTargetRef.current;
      if (!target) return;

      if (event.status !== undefined) {
        setAgentStatus(event.status || null);
      }

      setChatsByBook((prev) => {
        const list = prev.get(target.bookId) ?? [];
        const updatedList = list.map((m) =>
          m.id !== target.msgId
            ? m
            : {
                ...m,
                content: event.delta ? m.content + event.delta : m.content,
                sources: event.sources ?? m.sources,
                isStreaming: !event.done,
                error: event.error || m.error,
              }
        );
        if (event.done) {
          window.folioAPI.saveChats(target.bookId, updatedList).catch(() => {});
        }
        const next = new Map(prev);
        next.set(target.bookId, updatedList);
        return next;
      });

      if (event.delta) {
        const shouldSpeak =
          settingsRef.current.voice.autoSpeakReply ||
          voiceModeRef.current === 'continuous';
        if (shouldSpeak && ttsQueueRef.current) {
          ttsStreamBufRef.current += event.delta;
          const { sentences, remainder } = extractCompleteSentences(ttsStreamBufRef.current);
          ttsStreamBufRef.current = remainder;
          for (const s of sentences) {
            ttsQueueRef.current.enqueue(s, target.msgId);
          }
        }
      }

      if (event.done) {
        const shouldSpeak =
          settingsRef.current.voice.autoSpeakReply ||
          voiceModeRef.current === 'continuous';
        if (shouldSpeak && ttsStreamBufRef.current.trim() && ttsQueueRef.current) {
          ttsQueueRef.current.enqueue(ttsStreamBufRef.current, target.msgId);
        }
        ttsStreamBufRef.current = '';
        activeStreamIdRef.current = null;
        streamTargetRef.current = null;
        setAgentStatus(null);
        setIsStreaming(false);
        vadRef.current?.setPaused(false);
      }
    });
    return unsubscribe;
  }, []);

  // Annotations Undo/Redo history (declared before keyboard shortcut listener)
  const recordAnnotationHistory = useCallback(
    (bookId: string, label: string, before: Annotation[], after: Annotation[]) => {
      setUndoByBook((prev) => {
        const list = [...(prev[bookId] ?? []), { label, before, after }];
        if (list.length > 50) list.shift();
        return { ...prev, [bookId]: list };
      });
      setRedoByBook((prev) => ({ ...prev, [bookId]: [] }));
    },
    []
  );

  const handleUndoAnnotation = useCallback(async () => {
    const bookId = activeBookIdRef.current;
    const stack = undoByBookRef.current[bookId] ?? [];
    if (stack.length === 0) return;
    const entry = stack[stack.length - 1];
    setUndoByBook((prev) => ({ ...prev, [bookId]: stack.slice(0, -1) }));
    setRedoByBook((prev) => ({ ...prev, [bookId]: [...(prev[bookId] ?? []), entry] }));
    const restored = await window.folioAPI.replaceAnnotations(bookId, entry.before);
    setAnnotationsByBook((prev) => {
      const m = new Map(prev);
      m.set(bookId, restored);
      return m;
    });
    onToast(`已撤销：${entry.label}（Ctrl+Y 重做）`);
  }, [onToast]);

  const handleRedoAnnotation = useCallback(async () => {
    const bookId = activeBookIdRef.current;
    const stack = redoByBookRef.current[bookId] ?? [];
    if (stack.length === 0) return;
    const entry = stack[stack.length - 1];
    setRedoByBook((prev) => ({ ...prev, [bookId]: stack.slice(0, -1) }));
    setUndoByBook((prev) => ({ ...prev, [bookId]: [...(prev[bookId] ?? []), entry] }));
    const restored = await window.folioAPI.replaceAnnotations(bookId, entry.after);
    setAnnotationsByBook((prev) => {
      const m = new Map(prev);
      m.set(bookId, restored);
      return m;
    });
    onToast(`已重做：${entry.label}`);
  }, [onToast]);

  // Global keyboard shortcuts directed at focused pane
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        setSelection(null);
        setCapturing(true);
        return;
      }
      if (e.altKey && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        setSidebarOpen(true);
        setActiveTab('ai');
        handleToggleRecordRef.current();
        return;
      }
      if (e.key === 'Escape') {
        if (capturing) {
          setCapturing(false);
          return;
        }
        if (pickerTargetGroupId) {
          setPickerTargetGroupId(null);
          return;
        }
        setSelection(null);
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      const pane = paneRefs.current.get(activeGroupId);
      if (!pane) return;

      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
          e.preventDefault();
          handleUndoAnnotation();
          return;
        }
        if (
          e.key.toLowerCase() === 'y' ||
          (e.key.toLowerCase() === 'z' && e.shiftKey)
        ) {
          e.preventDefault();
          handleRedoAnnotation();
          return;
        }
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          if (activeBook.format === 'pdf') {
            pane.setZoom(activeZoom + 0.15);
          } else {
            onUpdateSettings({ fontSize: Math.min(32, settings.fontSize + 1) }).catch(() => {});
          }
          return;
        }
        if (e.key === '-') {
          e.preventDefault();
          if (activeBook.format === 'pdf') {
            pane.setZoom(activeZoom - 0.15);
          } else {
            onUpdateSettings({ fontSize: Math.max(12, settings.fontSize - 1) }).catch(() => {});
          }
          return;
        }
        if (e.key === '0') {
          e.preventDefault();
          if (activeBook.format === 'pdf') {
            pane.setZoom(1.0);
          } else {
            onUpdateSettings({ fontSize: 16 }).catch(() => {});
          }
          return;
        }
      }

      if (
        activeBook.format === 'pdf' &&
        e.key.toLowerCase() === 'h' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        pane.toggleHandTool();
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        if (activeBook.format === 'pdf') {
          e.preventDefault();
          pane.goToPage(activePage - 1);
        } else if (activeBook.format === 'epub' && e.key === 'ArrowLeft') {
          pane.prevChapter();
        }
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        if (activeBook.format === 'pdf') {
          e.preventDefault();
          pane.goToPage(activePage + 1);
        } else if (activeBook.format === 'epub' && e.key === 'ArrowRight') {
          pane.nextChapter();
        }
      } else if (e.key === 'Home' && activeBook.format === 'pdf') {
        e.preventDefault();
        pane.goToPage(1);
      } else if (e.key === 'End' && activeBook.format === 'pdf' && activeTotalPages > 0) {
        e.preventDefault();
        pane.goToPage(activeTotalPages);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    activeGroupId,
    activeBook.format,
    activePage,
    activeTotalPages,
    activeZoom,
    capturing,
    pickerTargetGroupId,
    settings.fontSize,
    onUpdateSettings,
    handleUndoAnnotation,
    handleRedoAnnotation,
  ]);

  const handleSnapshotChange = useCallback((snap: PaneSnapshot) => {
    setPaneSnapshots((prev) => ({ ...prev, [snap.groupId]: snap }));
  }, []);

  // Tab & split-group operations
  const openBookInGroup = (groupId: string, targetBookId: string, page?: number) => {
    ensureBookDataLoaded(targetBookId);
    const newTabId = uid();
    setGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g;
        return {
          ...g,
          tabs: [...g.tabs, { tabId: newTabId, bookId: targetBookId, initialPage: page }],
          activeTabId: newTabId,
        };
      })
    );
    setActiveGroupId(groupId);
  };

  const duplicateToSplit = (bookId: string, page?: number, side: 'left' | 'right' = 'right') => {
    if (groupsRef.current.length >= MAX_GROUPS) {
      onToast(`最多同时开启 ${MAX_GROUPS} 个分屏`, 'info');
      return;
    }
    ensureBookDataLoaded(bookId);
    const newGroupId = uid();
    const newTabId = uid();
    const newGroup: EditorGroup = {
      id: newGroupId,
      tabs: [{ tabId: newTabId, bookId, initialPage: page }],
      activeTabId: newTabId,
      flexWeight: 1,
    };
    setGroups((prev) => {
      const idx = prev.findIndex((g) => g.id === activeGroupId);
      const insertAt = side === 'left' ? Math.max(0, idx) : idx + 1;
      const next = [...prev];
      next.splice(insertAt, 0, newGroup);
      return next;
    });
    setActiveGroupId(newGroupId);
    onToast('已开启对照分屏，可在新窗口独立翻页参考', 'success');
  };

  const handleCloseTab = (groupId: string, tabId: string) => {
    setSelection(null);
    const currentGroups = groupsRef.current;
    const g = currentGroups.find((item) => item.id === groupId);
    if (!g) return;

    const remainingTabs = g.tabs.filter((t) => t.tabId !== tabId);
    if (remainingTabs.length > 0) {
      setGroups((prev) =>
        prev.map((item) =>
          item.id !== groupId
            ? item
            : {
                ...item,
                tabs: remainingTabs,
                activeTabId:
                  item.activeTabId === tabId ? remainingTabs[remainingTabs.length - 1].tabId : item.activeTabId,
              }
        )
      );
      return;
    }

    // Closing the last tab of this group
    const remainingGroups = currentGroups.filter((item) => item.id !== groupId);
    if (remainingGroups.length === 0) {
      handleBack();
      return;
    }
    setGroups(remainingGroups);
    if (activeGroupId === groupId) {
      setActiveGroupId(remainingGroups[0].id);
    }
  };

  const handleDropTabOnGroup = (
    zone: 'tabbar' | 'left' | 'right',
    targetGroupId: string
  ) => {
    if (!draggingTab) return;
    const { fromGroupId, tabId, bookId } = draggingTab;
    setDraggingTab(null);

    if (zone === 'tabbar') {
      if (fromGroupId === targetGroupId) return;
      setGroups((prev) => {
        const next: EditorGroup[] = [];
        let movedTab = null as { tabId: string; bookId: string } | null;
        for (const g of prev) {
          if (g.id === fromGroupId) {
            const found = g.tabs.find((t) => t.tabId === tabId);
            if (found) movedTab = found;
            const rem = g.tabs.filter((t) => t.tabId !== tabId);
            if (rem.length > 0) {
              next.push({
                ...g,
                tabs: rem,
                activeTabId: g.activeTabId === tabId ? rem[0].tabId : g.activeTabId,
              });
            }
          } else {
            next.push(g);
          }
        }
        if (!movedTab) return prev;
        return next.map((g) =>
          g.id === targetGroupId
            ? { ...g, tabs: [...g.tabs, movedTab!], activeTabId: movedTab!.tabId }
            : g
        );
      });
      setActiveGroupId(targetGroupId);
      return;
    }

    // Split left or right!
    if (groupsRef.current.length >= MAX_GROUPS) {
      onToast(`最多同时开启 ${MAX_GROUPS} 个分屏`, 'info');
      return;
    }

    const fromGroup = groupsRef.current.find((g) => g.id === fromGroupId);
    const shouldDuplicate = fromGroup && fromGroup.id === targetGroupId && fromGroup.tabs.length === 1;
    const sourceSnap = paneSnapshots[fromGroupId];
    const newGroupId = uid();

    if (shouldDuplicate) {
      const clonedTabId = uid();
      const newGroup: EditorGroup = {
        id: newGroupId,
        tabs: [
          {
            tabId: clonedTabId,
            bookId,
            initialPage: sourceSnap?.pdfPage,
          },
        ],
        activeTabId: clonedTabId,
        flexWeight: 1,
      };
      setGroups((prev) => {
        const idx = prev.findIndex((g) => g.id === targetGroupId);
        const next = [...prev];
        next.splice(zone === 'left' ? idx : idx + 1, 0, newGroup);
        return next;
      });
      setActiveGroupId(newGroupId);
      onToast('已创建分屏副本，两侧可独立滚动对比', 'success');
      return;
    }

    // Move dragged tab into new split group
    setGroups((prev) => {
      const moved = { tabId, bookId, initialPage: sourceSnap?.pdfPage };
      const cleaned: EditorGroup[] = [];
      for (const g of prev) {
        if (g.id === fromGroupId) {
          const rem = g.tabs.filter((t) => t.tabId !== tabId);
          if (rem.length > 0) {
            cleaned.push({
              ...g,
              tabs: rem,
              activeTabId: g.activeTabId === tabId ? rem[0].tabId : g.activeTabId,
            });
          }
        } else {
          cleaned.push(g);
        }
      }
      const targetIdx = cleaned.findIndex((g) => g.id === targetGroupId);
      const insertAt = targetIdx >= 0 ? (zone === 'left' ? targetIdx : targetIdx + 1) : cleaned.length;
      const newGroup: EditorGroup = {
        id: newGroupId,
        tabs: [moved],
        activeTabId: moved.tabId,
        flexWeight: 1,
      };
      cleaned.splice(insertAt, 0, newGroup);
      return cleaned;
    });
    setActiveGroupId(newGroupId);
  };

  // Annotations CRUD synced across split panes
  const createAnnotation = async (
    targetBookId: string,
    sel: SelectionPayload,
    style: AnnotationStyle,
    color: HighlightColor,
    note = ''
  ): Promise<Annotation> => {
    const before = structuredClone(annotationsByBookRef.current.get(targetBookId) ?? []);
    const now = new Date().toISOString();
    const ann: Annotation = {
      id: uid(),
      bookId: targetBookId,
      text: sel.text,
      note,
      style,
      color,
      location: sel.location,
      rects: sel.rects,
      context: sel.context,
      createdAt: now,
      updatedAt: now,
    };
    const next = await window.folioAPI.upsertAnnotation(ann);
    const label = note ? '添加批注' : style === 'highlight' ? '添加高亮' : '添加下划线';
    recordAnnotationHistory(targetBookId, label, before, structuredClone(next));
    setAnnotationsByBook((prev) => {
      const m = new Map(prev);
      m.set(targetBookId, next);
      return m;
    });
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    onToast(`已${label}（Ctrl+Z 可撤回）`, 'success');
    return ann;
  };

  const handleUpdateAnnotation = async (ann: Annotation) => {
    const before = structuredClone(annotationsByBookRef.current.get(ann.bookId) ?? []);
    const prevAnn = before.find((a) => a.id === ann.id);
    const next = await window.folioAPI.upsertAnnotation(ann);
    const label =
      prevAnn && prevAnn.color !== ann.color
        ? '修改颜色'
        : prevAnn && prevAnn.style !== ann.style
        ? '切换样式'
        : '编辑批注';
    recordAnnotationHistory(ann.bookId, label, before, structuredClone(next));
    setAnnotationsByBook((prev) => {
      const m = new Map(prev);
      m.set(ann.bookId, next);
      return m;
    });
  };

  const handleDeleteAnnotation = async (annId: string) => {
    const before = structuredClone(annotationsByBookRef.current.get(activeBook.id) ?? []);
    const next = await window.folioAPI.deleteAnnotation(activeBook.id, annId);
    recordAnnotationHistory(activeBook.id, '删除批注', before, structuredClone(next));
    setAnnotationsByBook((prev) => {
      const m = new Map(prev);
      m.set(activeBook.id, next);
      return m;
    });
    onToast('已删除批注（Ctrl+Z 可撤回）');
  };

  const handleCaptureRegion = async (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => {
    setCapturing(false);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    try {
      const dataUrl = await window.folioAPI.captureRegion(rect);
      const locationLabel =
        activeBook.format === 'pdf' ? `第 ${activePage} 页` : undefined;
      setPendingImage({ dataUrl, locationLabel });
      setSidebarOpen(true);
      setActiveTab('ai');
      onToast('已截图，可输入问题发送给 AI', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '截图失败', 'error');
    }
  };

  const handleSendAi = async (prompt: string, overrideContext?: SelectionPayload | null) => {
    if (isStreaming) return;
    const targetBookId = activeBook.id;
    const targetBookTitle = activeBook.title;
    const ctx = overrideContext !== undefined ? overrideContext : pendingAiContext;
    const img = overrideContext !== undefined ? null : pendingImage;

    const userMsg: AiChatMessage = {
      id: uid(),
      role: 'user',
      content: prompt,
      quote: ctx?.text,
      imageDataUrl: img?.dataUrl,
      locationLabel: ctx?.location.label ?? img?.locationLabel,
      createdAt: new Date().toISOString(),
    };

    const assistantMsg: AiChatMessage = {
      id: uid(),
      role: 'assistant',
      content: '',
      quote: ctx?.text,
      locationLabel: ctx?.location.label ?? img?.locationLabel,
      createdAt: new Date().toISOString(),
      isStreaming: true,
    };

    const requestId = uid();
    activeStreamIdRef.current = requestId;
    streamTargetRef.current = { bookId: targetBookId, msgId: assistantMsg.id };
    ttsStreamBufRef.current = '';
    setIsStreaming(true);
    vadRef.current?.setPaused(true);
    setAgentStatus(null);
    setPendingAiContext(null);
    if (img) setPendingImage(null);

    const intensity = settings.ai.agentIntensity ?? 'medium';
    const historyLimit = intensity === 'low' ? 4 : 10;
    const existingChats = chatsByBookRef.current.get(targetBookId) ?? [];

    const historyForApi = [
      ...existingChats
        .filter((m) => !m.error && m.content.trim())
        .slice(-historyLimit)
        .map((m) => ({
          role: m.role,
          content: m.quote ? `【引用原文：${m.quote}】\n${m.content}` : m.content,
        })),
      {
        role: 'user' as const,
        content: ctx?.text ? `【引用原文：${ctx.text}】\n${prompt}` : prompt,
        imageDataUrl: img?.dataUrl,
      },
    ];

    setChatsByBook((prev) => {
      const nextList = [...(prev.get(targetBookId) ?? []), userMsg, assistantMsg];
      window.folioAPI.saveChats(targetBookId, nextList).catch(() => {});
      const m = new Map(prev);
      m.set(targetBookId, nextList);
      return m;
    });

    const pane = paneRefs.current.get(activeGroupId);
    let pageText: string | undefined;
    const currentPageNum =
      activeBook.format === 'pdf' ? ctx?.location.page ?? activePage : undefined;

    if ((intensity === 'medium' || intensity === 'high') && pane) {
      if (activeBook.format === 'pdf') setAgentStatus('正在读取当前页正文…');
      pageText = await pane.getCurrentText(currentPageNum);
    }

    if (intensity === 'high' && !indexedBooksRef.current.has(targetBookId) && pane) {
      if (activeBook.format === 'pdf' || activeBook.format === 'epub') {
        setAgentStatus(`首次使用高强度 Agent，正在为整本 ${activeBook.format.toUpperCase()} 建立检索索引…`);
        const entries = await pane.buildBookIndex();
        if (entries.length > 0) {
          await window.folioAPI.setBookIndex(targetBookId, targetBookTitle, entries);
        }
      }
      indexedBooksRef.current.add(targetBookId);
    }

    await window.folioAPI.startAiStream({
      requestId,
      bookId: targetBookId,
      bookTitle: targetBookTitle,
      messages: historyForApi,
      selectedText: ctx?.text,
      context: intensity === 'low' ? undefined : ctx?.context,
      pageText,
      currentPageNumber: currentPageNum,
      locationLabel: ctx?.location.label ?? img?.locationLabel,
    });
  };
  handleSendAiRef.current = (prompt: string) => {
    handleSendAi(prompt).catch(() => {});
  };

  // Stage 1: Push-to-talk / click-to-record STT
  const handleToggleRecord = async () => {
    if (voiceMode === 'recording') {
      setVoiceMode('transcribing');
      setVoiceStatusText('正在识别语音…');
      setMicLevel(0);
      try {
        const audio = await recorderRef.current?.stop();
        recorderRef.current = null;
        if (!audio || audio.bytes.byteLength < 800) {
          setVoiceMode('idle');
          setVoiceStatusText(null);
          onToast('录音时间太短', 'info');
          return;
        }
        const res = await window.folioAPI.transcribeAudio({
          audioBytes: audio.bytes,
          mimeType: audio.mimeType,
        });
        setVoiceMode('idle');
        setVoiceStatusText(null);
        if (!res.text) {
          onToast('未识别到清晰语音', 'info');
          return;
        }
        if (settingsRef.current.voice.autoSendAfterStt) {
          handleSendAiRef.current(res.text);
        } else {
          setTranscribedDraft(res.text);
        }
      } catch (err) {
        setVoiceMode('idle');
        setVoiceStatusText(null);
        onToast(err instanceof Error ? err.message : '语音识别失败', 'error');
      }
      return;
    }

    if (voiceMode !== 'idle') return;
    ttsQueueRef.current?.stop();
    try {
      const rec = new VoiceRecorder();
      recorderRef.current = rec;
      await rec.start();
      setVoiceMode('recording');
      setVoiceStatusText('正在录音… 再次点击麦克风或按 Alt+V 结束');
    } catch (err) {
      recorderRef.current = null;
      setVoiceMode('idle');
      setVoiceStatusText(null);
      onToast(
        err instanceof Error ? `无法打开麦克风：${err.message}` : '无法打开麦克风',
        'error'
      );
    }
  };
  handleToggleRecordRef.current = () => {
    handleToggleRecord().catch(() => {});
  };

  // Stage 2: Continuous hands-free VAD + barge-in + streaming TTS
  const handleToggleContinuous = async () => {
    if (voiceMode === 'continuous') {
      vadRef.current?.stop();
      vadRef.current = null;
      ttsQueueRef.current?.stop();
      setVoiceMode('idle');
      setVoiceStatusText(null);
      setMicLevel(0);
      return;
    }
    if (voiceMode === 'realtime') {
      await window.folioAPI.stopRealtime();
      realtimeAudioRef.current?.stop();
      realtimeAudioRef.current = null;
    }
    recorderRef.current?.cancel();
    recorderRef.current = null;

    const vad = new ContinuousVadSession({
      onLevel: (rms) => setMicLevel(rms),
      onSpeechStart: () => {
        // Barge-in: immediately interrupt current TTS playback when user speaks
        ttsQueueRef.current?.stop();
        setVoiceStatusText('检测到说话，正在聆听…');
      },
      onUtterance: async (audio) => {
        vad.setPaused(true);
        setVoiceStatusText('正在识别并思考…');
        try {
          const res = await window.folioAPI.transcribeAudio({
            audioBytes: audio.bytes,
            mimeType: audio.mimeType,
          });
          if (res.text && voiceModeRef.current === 'continuous') {
            handleSendAiRef.current(res.text);
          } else {
            vad.setPaused(false);
            if (voiceModeRef.current === 'continuous') {
              setVoiceStatusText('连续陪读监听中… 直接开口提问');
            }
          }
        } catch (err) {
          vad.setPaused(false);
          onToast(err instanceof Error ? err.message : '连续语音识别失败', 'error');
        }
      },
      onError: (msg) => onToast(msg, 'error'),
    });

    try {
      await vad.start();
      vadRef.current = vad;
      setVoiceMode('continuous');
      setVoiceStatusText('连续陪读监听中… 直接开口提问（可随时插话打断）');
      onToast('已开启连续语音陪读模式', 'success');
    } catch (err) {
      vad.stop();
      onToast(
        err instanceof Error ? `无法开启麦克风：${err.message}` : '无法开启麦克风',
        'error'
      );
    }
  };

  // Stage 3: Native OpenAI Realtime WebSocket Voice Session
  const handleToggleRealtime = async () => {
    if (voiceMode === 'realtime') {
      await window.folioAPI.stopRealtime();
      realtimeAudioRef.current?.stop();
      realtimeAudioRef.current = null;
      realtimeMsgIdRef.current = null;
      setVoiceMode('idle');
      setVoiceStatusText(null);
      setMicLevel(0);
      return;
    }

    vadRef.current?.stop();
    vadRef.current = null;
    recorderRef.current?.cancel();
    recorderRef.current = null;
    ttsQueueRef.current?.stop();

    const pane = paneRefs.current.get(activeGroupId);
    const pageText = pane ? await pane.getCurrentText(activePage) : undefined;

    try {
      const bridge = new RealtimeAudioBridge();
      realtimeAudioRef.current = bridge;
      setVoiceMode('realtime');
      setVoiceStatusText('正在连接实时语音服务…');

      await window.folioAPI.startRealtime({
        bookTitle: activeBook.title,
        locationLabel: activeBook.format === 'pdf' ? `第 ${activePage} 页` : undefined,
        selectedText: pendingAiContext?.text,
        pageText,
      });

      await bridge.startCapture((pcmBase64) => {
        window.folioAPI.sendRealtimeAudio(pcmBase64).catch(() => {});
      });
    } catch (err) {
      realtimeAudioRef.current?.stop();
      realtimeAudioRef.current = null;
      await window.folioAPI.stopRealtime().catch(() => {});
      setVoiceMode('idle');
      setVoiceStatusText(null);
      onToast(err instanceof Error ? err.message : '启动实时语音失败', 'error');
    }
  };

  const handleAskAiFromSelection = () => {
    if (!selection) return;
    const sel = selection.payload;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    setSidebarOpen(true);
    setActiveTab('ai');
    setPendingAiContext(sel);
    handleSendAi('请结合上下文，深入浅出地解释这段文字的核心含义与重点概念。', sel);
  };

  const handleSaveAiToAnnotation = async (msg: AiChatMessage) => {
    const now = new Date().toISOString();
    const quoteText = msg.quote?.trim();
    const before = structuredClone(annotationsByBookRef.current.get(activeBook.id) ?? []);
    if (quoteText) {
      const existing = activeAnnotations.find((a) => a.text.trim() === quoteText);
      if (existing) {
        const updated: Annotation = { ...existing, aiExplanation: msg.content, updatedAt: now };
        const next = await window.folioAPI.upsertAnnotation(updated);
        recordAnnotationHistory(activeBook.id, '保存 AI 解释', before, structuredClone(next));
        setAnnotationsByBook((prev) => new Map(prev).set(activeBook.id, next));
        setActiveTab('notes');
        setFocusedAnnotationId(existing.id);
        onToast('AI 解释已保存到对应批注', 'success');
        return;
      }
    }
    const ann: Annotation = {
      id: uid(),
      bookId: activeBook.id,
      text: quoteText || 'AI 阅读问答',
      note: '',
      aiExplanation: msg.content,
      style: 'highlight',
      color: 'purple',
      location: { label: msg.locationLabel || 'AI 对话' },
      createdAt: now,
      updatedAt: now,
    };
    const next = await window.folioAPI.upsertAnnotation(ann);
    recordAnnotationHistory(activeBook.id, '保存 AI 解释', before, structuredClone(next));
    setAnnotationsByBook((prev) => new Map(prev).set(activeBook.id, next));
    setActiveTab('notes');
    setFocusedAnnotationId(ann.id);
    onToast('已保存为批注', 'success');
  };

  const handlePushAnnotationToTrilium = async (ann: Annotation) => {
    setSyncingId(ann.id);
    try {
      const res = await window.folioAPI.pushAnnotationToTrilium(ann.bookId, ann.id);
      if (res.ok) {
        const refreshed = await window.folioAPI.listAnnotations(ann.bookId);
        setAnnotationsByBook((prev) => new Map(prev).set(ann.bookId, refreshed));
        onToast(`已同步到 Trilium：${res.title}`, 'success');
      } else {
        onToast(res.error || '同步 Trilium 失败', 'error');
      }
    } finally {
      setSyncingId(null);
    }
  };

  const handlePushAiToTrilium = async (msg: AiChatMessage) => {
    const titleSnippet = (msg.quote || msg.content).replace(/\s+/g, ' ').slice(0, 32);
    const res = await window.folioAPI.pushQuickNoteToTrilium(activeBook.id, {
      title: `AI 解释：${titleSnippet}`,
      quote: msg.quote,
      body: msg.content,
      locationLabel: msg.locationLabel,
    });
    if (res.ok) {
      onToast(`已发送到 Trilium：${res.title}`, 'success');
    } else {
      onToast(res.error || '发送到 Trilium 失败', 'error');
    }
  };

  const handleExportAllToTrilium = async () => {
    setExportingAll(true);
    try {
      const res = await window.folioAPI.exportBookNotesToTrilium(activeBook.id);
      if (res.ok) {
        onToast(`已汇总导出到 Trilium：${res.title}`, 'success');
      } else {
        onToast(res.error || '导出失败', 'error');
      }
    } finally {
      setExportingAll(false);
    }
  };

  const renderTocItems = (items: TocItem[], depth = 0) =>
    items.map((item) => (
      <React.Fragment key={item.id}>
        <button
          className="toc-item"
          style={{ paddingLeft: 10 + depth * 14 }}
          onClick={() => paneRefs.current.get(activeGroupId)?.jumpToTocItem(item)}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {item.label}
          </span>
          {item.page && <span className="toc-page">p.{item.page}</span>}
        </button>
        {item.children && renderTocItems(item.children, depth + 1)}
      </React.Fragment>
    ));

  const badge = getFormatBadge(activeBook.format);
  const nextTheme: ReaderTheme =
    settings.theme === 'paper' ? 'light' : settings.theme === 'light' ? 'dark' : 'paper';

  return (
    <div className="reader-root">
      <header className="reader-topbar">
        <div className="topbar-left">
          <button className="btn btn-ghost btn-sm" onClick={handleBack}>
            <ArrowLeft size={15} />
            书架
          </button>
          <span className="topbar-format-pill" style={{ background: badge.color }}>
            {badge.label}
          </span>
          <span className="topbar-book-title" title={activeBook.title}>
            {activeBook.title}
          </span>
        </div>

        <div className="topbar-center">
          {activeBook.format === 'pdf' && (
            <>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="上一页（PageUp / ←）"
                onClick={() => paneRefs.current.get(activeGroupId)?.goToPage(activePage - 1)}
                disabled={activePage <= 1}
              >
                <ChevronLeft size={15} />
              </button>
              <input
                className="page-input"
                value={pdfPageInput}
                onChange={(e) => setPdfPageInput(e.target.value)}
                onBlur={() => {
                  const n = parseInt(pdfPageInput, 10);
                  if (Number.isFinite(n) && n >= 1) {
                    paneRefs.current.get(activeGroupId)?.goToPage(n);
                  } else {
                    setPdfPageInput(String(activePage));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const n = parseInt(pdfPageInput, 10);
                    if (Number.isFinite(n) && n >= 1) {
                      paneRefs.current.get(activeGroupId)?.goToPage(n);
                    }
                  }
                }}
              />
              <span className="page-total">/ {activeTotalPages || '-'}</span>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="下一页（PageDown / →）"
                onClick={() => paneRefs.current.get(activeGroupId)?.goToPage(activePage + 1)}
                disabled={activeTotalPages > 0 && activePage >= activeTotalPages}
              >
                <ChevronRight size={15} />
              </button>
              <span style={{ width: 4 }} />
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="缩小（Ctrl+- / Ctrl+滚轮）"
                onClick={() => paneRefs.current.get(activeGroupId)?.setZoom(activeZoom - 0.15)}
              >
                <ZoomOut size={15} />
              </button>
              <button
                className="btn btn-ghost btn-sm"
                style={{ minWidth: 46, padding: '0 4px', fontSize: 12 }}
                title="重置缩放（Ctrl+0）"
                onClick={() => paneRefs.current.get(activeGroupId)?.setZoom(1.0)}
              >
                {Math.round(activeZoom * 100)}%
              </button>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="放大（Ctrl++ / Ctrl+滚轮）"
                onClick={() => paneRefs.current.get(activeGroupId)?.setZoom(activeZoom + 0.15)}
              >
                <ZoomIn size={15} />
              </button>
              <button
                className={`btn btn-ghost btn-icon btn-sm ${activeHandTool ? 'active' : ''}`}
                title="抓手工具（H 切换，或按住空格键临时拖动）"
                onClick={() => paneRefs.current.get(activeGroupId)?.toggleHandTool()}
              >
                <Hand size={15} />
              </button>
            </>
          )}

          {(activeBook.format === 'epub' ||
            activeBook.format === 'txt' ||
            activeBook.format === 'md') && (
            <>
              {activeBook.format === 'epub' && (
                <>
                  <button
                    className="btn btn-ghost btn-icon btn-sm"
                    title="上一屏（若在章节顶部则切上一章）"
                    onClick={() => paneRefs.current.get(activeGroupId)?.scrollEpubPage(-1)}
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <span
                    className="epub-page-pill"
                    title={activeSnapshot?.epubChapter || '当前章节分页（随字号和窗口大小动态计算）'}
                  >
                    第 {activeSnapshot?.epubPage ?? 1} / {activeSnapshot?.epubTotalPages ?? 1} 页
                  </span>
                  <button
                    className="btn btn-ghost btn-icon btn-sm"
                    title="下一屏（若在章节底部则切下一章）"
                    onClick={() => paneRefs.current.get(activeGroupId)?.scrollEpubPage(1)}
                  >
                    <ChevronRight size={15} />
                  </button>
                  <span style={{ width: 6 }} />
                </>
              )}
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="减小字号（Ctrl+- / Ctrl+滚轮）"
                onClick={() =>
                  onUpdateSettings({ fontSize: Math.max(12, settings.fontSize - 1) })
                }
              >
                <Minus size={14} />
              </button>
              <button
                className="btn btn-ghost btn-sm"
                style={{ minWidth: 42, padding: '0 4px', fontSize: 12 }}
                title="重置字号（Ctrl+0）"
                onClick={() => onUpdateSettings({ fontSize: 16 })}
              >
                {settings.fontSize}px
              </button>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="增大字号（Ctrl++ / Ctrl+滚轮）"
                onClick={() =>
                  onUpdateSettings({ fontSize: Math.min(32, settings.fontSize + 1) })
                }
              >
                <Plus size={14} />
              </button>
            </>
          )}
        </div>

        <div className="topbar-right">
          {groups.length < MAX_GROUPS && (
            <button
              className="btn btn-ghost btn-sm"
              title="分屏对照阅读（也可以直接把标签页拖到阅读区左右边缘）"
              onClick={() =>
                duplicateToSplit(
                  activeBook.id,
                  activeBook.format === 'pdf' ? activePage : undefined,
                  'right'
                )
              }
            >
              <Columns2 size={14} />
              分屏
            </button>
          )}
          <button
            className={`btn btn-ghost btn-sm ${activePageTranslation ? 'active' : ''}`}
            title="整页翻译并持久化保存到本地（图片/扫描 PDF 自动使用视觉模型）"
            onClick={() => handleTranslatePage(false).catch(() => {})}
          >
            {translatingPageKey === currentPageKey ? (
              <Loader2 size={13} className="spin" />
            ) : (
              <Languages size={14} />
            )}
            {activePageTranslation ? '查看译文' : '整页翻译'}
          </button>
          <button
            className={`btn btn-ghost btn-sm ${speakingMessageId === 'current-page' ? 'active' : ''}`}
            title={
              speakingMessageId === 'current-page'
                ? '停止朗读当前页'
                : '朗读当前页 / 当前章节正文（自动分句 + 预取下一句）'
            }
            onClick={() => handleToggleReadPage().catch(() => {})}
          >
            {speakingMessageId === 'current-page' ? (
              <Square size={13} />
            ) : (
              <Volume2 size={14} />
            )}
            {speakingMessageId === 'current-page' ? '停止朗读' : '朗读本页'}
          </button>
          <button
            className={`btn btn-ghost btn-sm ${capturing ? 'active' : ''}`}
            title="框选截图发给 AI（快捷键 Ctrl+Shift+S）"
            onClick={() => {
              setSelection(null);
              setCapturing((c) => !c);
            }}
          >
            <Camera size={14} />
            截图问 AI
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            title="切换主题（暖纸 / 纯白 / 夜间）"
            onClick={() => onUpdateSettings({ theme: nextTheme })}
          >
            {settings.theme === 'dark' ? (
              <Moon size={15} />
            ) : settings.theme === 'light' ? (
              <Sun size={15} />
            ) : (
              <BookText size={15} />
            )}
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            title="设置（AI 与 Trilium）"
            onClick={onOpenSettings}
          >
            <Settings size={15} />
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            title={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
            onClick={() => setSidebarOpen((s) => !s)}
          >
            {sidebarOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
          </button>
        </div>
      </header>

      <div className="reader-workspace">
        <div ref={groupsAreaRef} className="editor-groups-container">
          {groups.map((group, idx) => (
            <React.Fragment key={group.id}>
              {idx > 0 && (
                <div
                  className={`group-resizer ${resizingGroupIdx === idx - 1 ? 'is-resizing' : ''}`}
                  title="左右拖动调整分屏宽度"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    const totalPx = groupsAreaRef.current?.clientWidth || 800;
                    groupDragRef.current = {
                      idx: idx - 1,
                      startX: e.clientX,
                      leftW: groups[idx - 1].flexWeight,
                      rightW: groups[idx].flexWeight,
                      totalPx,
                    };
                    setResizingGroupIdx(idx - 1);
                  }}
                />
              )}
              <DocumentPane
                ref={(handle) => {
                  if (handle) paneRefs.current.set(group.id, handle);
                  else paneRefs.current.delete(group.id);
                }}
                group={group}
                isActiveGroup={group.id === activeGroupId}
                canSplit={groups.length < MAX_GROUPS}
                booksById={booksById}
                annotationsByBook={annotationsByBook}
                theme={settings.theme}
                fontSize={settings.fontSize}
                defaultPdfZoom={settings.defaultPdfZoom ?? 1.0}
                onFocusGroup={() => setActiveGroupId(group.id)}
                onSelectTab={(tabId) => {
                  setGroups((prev) =>
                    prev.map((g) => (g.id === group.id ? { ...g, activeTabId: tabId } : g))
                  );
                }}
                onCloseTab={(tabId) => handleCloseTab(group.id, tabId)}
                onDuplicateSplit={(bId, p) => duplicateToSplit(bId, p, 'right')}
                onOpenPicker={() => setPickerTargetGroupId(group.id)}
                onFontSizeChange={(next) => {
                  onUpdateSettings({ fontSize: next }).catch(() => {});
                }}
                onSaveBookProgress={scheduleBookProgress}
                onSaveDefaultPdfZoom={(z) => {
                  onUpdateSettings({ defaultPdfZoom: z }).catch(() => {});
                }}
                onSelection={(bId, payload) => {
                  setSelection(payload ? { bookId: bId, payload } : null);
                }}
                onClickAnnotation={(bId, ann) => {
                  const foundGroup = groups.find((g) => g.tabs.some((t) => t.bookId === bId));
                  if (foundGroup) setActiveGroupId(foundGroup.id);
                  setSidebarOpen(true);
                  setActiveTab('notes');
                  setFocusedAnnotationId(ann.id);
                }}
                onSnapshotChange={handleSnapshotChange}
                onDragStartTab={setDraggingTab}
                onDragEndTab={() => setDraggingTab(null)}
                onDropTabOnGroup={handleDropTabOnGroup}
              />
            </React.Fragment>
          ))}

          {/* Side marginalia cards for selection translations (docked left/right or freely dragged) */}
          {leftSelections.length > 0 && (
            <div className="translation-margin left">
              {leftSelections.map((item) => (
                <MarginTranslationCard
                  key={item.id}
                  item={item}
                  isTop={topTranslationCardId === item.id}
                  onFocus={setTopTranslationCardId}
                  onJump={handleJumpSelectionTranslation}
                  onMove={handleMoveSelectionTranslation}
                  onDockFlip={handleFlipSelectionTranslation}
                  onSaveEdit={handleEditSelectionTranslation}
                  onAddToNotes={(it) => {
                    handleAddTranslationToNotes(it).catch((err) =>
                      onToast(err instanceof Error ? err.message : String(err), 'error')
                    );
                  }}
                  onCopy={(text) => {
                    navigator.clipboard?.writeText(text).catch(() => {});
                    onToast('已复制译文', 'success');
                  }}
                  onDelete={handleDismissSelectionTranslation}
                />
              ))}
            </div>
          )}

          {rightSelections.length > 0 && (
            <div className="translation-margin right">
              {rightSelections.map((item) => (
                <MarginTranslationCard
                  key={item.id}
                  item={item}
                  isTop={topTranslationCardId === item.id}
                  onFocus={setTopTranslationCardId}
                  onJump={handleJumpSelectionTranslation}
                  onMove={handleMoveSelectionTranslation}
                  onDockFlip={handleFlipSelectionTranslation}
                  onSaveEdit={handleEditSelectionTranslation}
                  onAddToNotes={(it) => {
                    handleAddTranslationToNotes(it).catch((err) =>
                      onToast(err instanceof Error ? err.message : String(err), 'error')
                    );
                  }}
                  onCopy={(text) => {
                    navigator.clipboard?.writeText(text).catch(() => {});
                    onToast('已复制译文', 'success');
                  }}
                  onDelete={handleDismissSelectionTranslation}
                />
              ))}
            </div>
          )}

          {floatingSelections.map((item) => (
            <MarginTranslationCard
              key={item.id}
              item={item}
              floating
              isTop={topTranslationCardId === item.id}
              onFocus={setTopTranslationCardId}
              onJump={handleJumpSelectionTranslation}
              onMove={handleMoveSelectionTranslation}
              onDockFlip={handleFlipSelectionTranslation}
              onSaveEdit={handleEditSelectionTranslation}
              onAddToNotes={(it) => {
                handleAddTranslationToNotes(it).catch((err) =>
                  onToast(err instanceof Error ? err.message : String(err), 'error')
                );
              }}
              onCopy={(text) => {
                navigator.clipboard?.writeText(text).catch(() => {});
                onToast('已复制译文', 'success');
              }}
              onDelete={handleDismissSelectionTranslation}
            />
          ))}
        </div>

        {sidebarOpen && (
          <>
            <div
              className={`sidebar-resizer ${resizingSidebar ? 'is-resizing' : ''}`}
              title="左右拖动调整侧边栏宽度"
              onMouseDown={(e) => {
                e.preventDefault();
                setResizingSidebar(true);
              }}
            />
            <aside
              className="sidebar"
              style={{ width: sidebarWidth, minWidth: 300, maxWidth: '68vw' }}
            >
              <div className="sidebar-tabs">
                <button
                  className={`sidebar-tab ${activeTab === 'ai' ? 'active' : ''}`}
                  onClick={() => setActiveTab('ai')}
                >
                  <Sparkles size={14} />
                  AI 助手
                </button>
                <button
                  className={`sidebar-tab ${activeTab === 'translate' ? 'active' : ''}`}
                  onClick={() => setActiveTab('translate')}
                >
                  <Languages size={14} />
                  译文
                  {cachedPageTranslations.length > 0 && (
                    <span className="sidebar-badge">{cachedPageTranslations.length}</span>
                  )}
                </button>
                <button
                  className={`sidebar-tab ${activeTab === 'notes' ? 'active' : ''}`}
                  onClick={() => setActiveTab('notes')}
                >
                  <NotebookPen size={14} />
                  笔记
                  {activeAnnotations.length > 0 && (
                    <span className="sidebar-badge">{activeAnnotations.length}</span>
                  )}
                </button>
                <button
                  className={`sidebar-tab ${activeTab === 'toc' ? 'active' : ''}`}
                  onClick={() => setActiveTab('toc')}
                >
                  <List size={14} />
                  目录
                </button>
              </div>

              {activeTab === 'ai' && (
                <AiPanel
                  messages={activeMessages}
                  pendingContext={pendingAiContext}
                  pendingImage={pendingImage}
                  isStreaming={isStreaming}
                  agentStatus={agentStatus}
                  agentIntensity={settings.ai.agentIntensity ?? 'medium'}
                  modelName={settings.ai.model}
                  onClearPendingContext={() => setPendingAiContext(null)}
                  onClearPendingImage={() => setPendingImage(null)}
                  onSend={(prompt) => handleSendAi(prompt)}
                  onAbort={() => {
                    if (activeStreamIdRef.current) {
                      window.folioAPI.abortAiStream(activeStreamIdRef.current);
                    }
                  }}
                  onClearHistory={() => {
                    setChatsByBook((prev) => new Map(prev).set(activeBook.id, []));
                    window.folioAPI.saveChats(activeBook.id, []).catch(() => {});
                  }}
                  onSaveToAnnotation={handleSaveAiToAnnotation}
                  onPushToTrilium={handlePushAiToTrilium}
                  onOpenSettings={onOpenSettings}
                  onStartScreenshot={() => {
                    setSelection(null);
                    setCapturing(true);
                  }}
                  onChangeIntensity={(intensity) => {
                    onUpdateSettings({
                      ai: { ...settings.ai, agentIntensity: intensity },
                    }).catch(() => {});
                  }}
                  voiceMode={voiceMode}
                  voiceStatusText={voiceStatusText}
                  micLevel={micLevel}
                  speakingMessageId={speakingMessageId}
                  transcribedDraft={transcribedDraft}
                  onClearTranscribedDraft={() => setTranscribedDraft(null)}
                  onToggleRecord={handleToggleRecord}
                  onToggleContinuous={handleToggleContinuous}
                  onToggleRealtime={handleToggleRealtime}
                  onSpeakMessage={(msg) => ttsQueueRef.current?.speakImmediate(msg.content, msg.id)}
                  onStopSpeaking={() => ttsQueueRef.current?.stop()}
                />
              )}

              {activeTab === 'translate' && (
                <TranslationPanel
                  currentPageKey={currentPageKey}
                  currentLabel={currentPageLabel}
                  targetLang={targetLang}
                  entry={activePageTranslation}
                  allEntries={cachedPageTranslations}
                  isTranslating={translatingPageKey === currentPageKey}
                  isSpeaking={speakingMessageId === `trans:${currentPageKey}`}
                  onTranslatePage={(force) => handleTranslatePage(force).catch(() => {})}
                  onDeletePage={(key) => handleDeletePageTranslation(key).catch(() => {})}
                  onJumpToPage={(entry) => {
                    if (activeBook.format !== 'pdf') {
                      setSelectedEpubPage({
                        bookId: activeBook.id,
                        key: entry.key,
                        label: entry.label,
                      });
                    }
                    paneRefs.current.get(activeGroupId)?.jumpToPageTranslation(entry);
                  }}
                  onSpeakTranslation={(text) =>
                    ttsQueueRef.current?.speakImmediate(text, `trans:${currentPageKey}`)
                  }
                  onStopSpeaking={() => ttsQueueRef.current?.stop()}
                  onCopyTranslation={(text) => {
                    navigator.clipboard?.writeText(text).catch(() => {});
                    onToast('已复制整页译文', 'success');
                  }}
                />
              )}

              {activeTab === 'notes' && (
                <NotesPanel
                  annotations={activeAnnotations}
                  focusedAnnotationId={focusedAnnotationId}
                  canUndo={activeUndoStack.length > 0}
                  canRedo={activeRedoStack.length > 0}
                  undoLabel={activeUndoStack[activeUndoStack.length - 1]?.label}
                  redoLabel={activeRedoStack[activeRedoStack.length - 1]?.label}
                  onUndo={handleUndoAnnotation}
                  onRedo={handleRedoAnnotation}
                  onJump={(ann) => {
                    setFocusedAnnotationId(ann.id);
                    paneRefs.current.get(activeGroupId)?.jumpToAnnotation(ann);
                  }}
                  onUpdate={handleUpdateAnnotation}
                  onDelete={handleDeleteAnnotation}
                  onAskAi={(ann) => {
                    setSidebarOpen(true);
                    setActiveTab('ai');
                    setPendingAiContext({
                      text: ann.text,
                      context: ann.context,
                      location: ann.location,
                      anchorX: 0,
                      anchorY: 0,
                    });
                  }}
                  onPushSingle={handlePushAnnotationToTrilium}
                  onExportAll={handleExportAllToTrilium}
                  syncingId={syncingId}
                  exportingAll={exportingAll}
                />
              )}

              {activeTab === 'toc' && (
                <div className="sidebar-content">
                  {activeToc.length === 0 ? (
                    <div className="empty-hint">这本书没有检测到目录结构</div>
                  ) : (
                    <div className="toc-list">{renderTocItems(activeToc)}</div>
                  )}
                </div>
              )}
            </aside>
          </>
        )}
      </div>

      {(resizingSidebar || resizingGroupIdx !== null) && (
        <div className="resize-drag-shield" />
      )}

      {capturing && (
        <ScreenshotOverlay
          onCapture={handleCaptureRegion}
          onCancel={() => setCapturing(false)}
        />
      )}

      {selection && (
        <SelectionPopover
          selection={selection.payload}
          onHighlight={(style, color) => {
            createAnnotation(selection.bookId, selection.payload, style, color, '').catch((err) =>
              onToast(err.message, 'error')
            );
          }}
          onAddNote={(color) => {
            setNoteModal({ bookId: selection.bookId, selection: selection.payload, color, note: '' });
            setSelection(null);
          }}
          onTranslate={() => {
            handleTranslateSelection(selection.bookId, selection.payload).catch((err) =>
              onToast(err instanceof Error ? err.message : String(err), 'error')
            );
          }}
          onAskAi={handleAskAiFromSelection}
          onSendTrilium={async () => {
            const { bookId: bId, payload } = selection;
            setSelection(null);
            window.getSelection()?.removeAllRanges();
            const ann = await createAnnotation(bId, payload, 'highlight', 'blue', '');
            await handlePushAnnotationToTrilium(ann);
          }}
        />
      )}

      {pickerTargetGroupId && (
        <div className="modal-backdrop" onClick={() => setPickerTargetGroupId(null)}>
          <div className="modal" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>打开书籍到标签页</h3>
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => setPickerTargetGroupId(null)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="modal-body" style={{ gap: 8 }}>
              {allBooks.map((b) => {
                const f = getFormatBadge(b.format);
                return (
                  <button
                    key={b.id}
                    className="picker-book-row"
                    onClick={() => {
                      const gid = pickerTargetGroupId;
                      setPickerTargetGroupId(null);
                      openBookInGroup(gid, b.id);
                    }}
                  >
                    <span className="topbar-format-pill" style={{ background: f.color }}>
                      {f.label}
                    </span>
                    <span className="picker-book-title">{b.title}</span>
                    <span className="picker-book-meta">{Math.round(b.progress)}%</span>
                  </button>
                );
              })}
            </div>
            <div className="modal-footer">
              <button
                className="btn"
                onClick={async () => {
                  setPickerTargetGroupId(null);
                  await onImportBooks();
                }}
              >
                <FolderOpen size={14} />
                导入新书籍
              </button>
              <button className="btn" onClick={() => setPickerTargetGroupId(null)}>
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {noteModal && (
        <div className="modal-backdrop" onClick={() => setNoteModal(null)}>
          <div className="modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>添加批注</h3>
            </div>
            <div className="modal-body">
              <div className="annotation-quote">{noteModal.selection.text}</div>
              <div className="form-field">
                <label className="form-label">批注内容</label>
                <textarea
                  className="textarea"
                  rows={4}
                  autoFocus
                  placeholder="记录你的理解、疑问或关联知识…"
                  value={noteModal.note}
                  onChange={(e) =>
                    setNoteModal((m) => (m ? { ...m, note: e.target.value } : null))
                  }
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setNoteModal(null)}>
                取消
              </button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  const data = noteModal;
                  setNoteModal(null);
                  await createAnnotation(
                    data.bookId,
                    data.selection,
                    'highlight',
                    data.color,
                    data.note.trim()
                  );
                  setSidebarOpen(true);
                  setActiveTab('notes');
                }}
              >
                保存批注
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
