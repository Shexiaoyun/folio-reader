import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookText,
  Camera,
  ChevronLeft,
  ChevronRight,
  Hand,
  List,
  Minus,
  Moon,
  NotebookPen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Settings,
  Sparkles,
  Sun,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  AiChatMessage,
  Annotation,
  AnnotationStyle,
  AppSettings,
  BookRecord,
  HighlightColor,
  ReaderTheme,
  SelectionPayload,
  TocItem,
} from '../../shared/types';
import { getFormatBadge, uid } from '../utils';
import { PdfViewer, type PdfViewerHandle } from './PdfViewer';
import { EpubViewer, type EpubViewerHandle } from './EpubViewer';
import { TextViewer, type TextViewerHandle } from './TextViewer';
import { SelectionPopover } from './SelectionPopover';
import { NotesPanel } from './NotesPanel';
import { AiPanel } from './AiPanel';
import { ScreenshotOverlay } from './ScreenshotOverlay';

type SidebarTab = 'notes' | 'ai' | 'toc';

interface ReaderViewProps {
  book: BookRecord;
  settings: AppSettings;
  onBack: () => void;
  onBookUpdated: (book: BookRecord) => void;
  onUpdateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  onOpenSettings: () => void;
  onToast: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

export const ReaderView: React.FC<ReaderViewProps> = ({
  book,
  settings,
  onBack,
  onBookUpdated,
  onUpdateSettings,
  onOpenSettings,
  onToast,
}) => {
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState<number>(
    Math.max(300, Math.min(720, settings.sidebarWidth || 400))
  );
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [activeTab, setActiveTab] = useState<SidebarTab>('ai');
  const [selection, setSelection] = useState<SelectionPayload | null>(null);
  const [pendingAiContext, setPendingAiContext] = useState<SelectionPayload | null>(null);
  const [pendingImage, setPendingImage] = useState<{
    dataUrl: string;
    locationLabel?: string;
  } | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [handTool, setHandTool] = useState(false);
  const [focusedAnnotationId, setFocusedAnnotationId] = useState<string | null>(null);
  const [jumpTextAnnId, setJumpTextAnnId] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [agentStatus, setAgentStatus] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [exportingAll, setExportingAll] = useState(false);

  // Note creation modal state
  const [noteModal, setNoteModal] = useState<{
    selection: SelectionPayload;
    color: HighlightColor;
    note: string;
  } | null>(null);

  // PDF state
  const [pdfPage, setPdfPage] = useState<number>(book.currentPage ?? 1);
  const [pdfPageInput, setPdfPageInput] = useState<string>(String(book.currentPage ?? 1));
  const [pdfTotalPages, setPdfTotalPages] = useState<number>(book.totalPages ?? 0);
  const [pdfZoom, setPdfZoom] = useState<number>(1.0);

  const pdfRef = useRef<PdfViewerHandle | null>(null);
  const epubRef = useRef<EpubViewerHandle | null>(null);
  const textRef = useRef<TextViewerHandle | null>(null);
  const indexedBookIdRef = useRef<string | null>(null);
  const activeStreamIdRef = useRef<string | null>(null);
  const streamTargetMsgIdRef = useRef<string | null>(null);
  const messagesRef = useRef<AiChatMessage[]>([]);
  messagesRef.current = messages;
  const saveProgressTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const pendingPatchRef = useRef<Partial<BookRecord> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (saveProgressTimerRef.current) {
        window.clearTimeout(saveProgressTimerRef.current);
        saveProgressTimerRef.current = null;
      }
      if (pendingPatchRef.current) {
        const patch = pendingPatchRef.current;
        pendingPatchRef.current = null;
        window.folioAPI
          .updateBook(book.id, { ...patch, lastOpenedAt: new Date().toISOString() })
          .catch(() => {});
      }
    };
  }, [book.id]);

  // Load persisted annotations and chats for this book
  useEffect(() => {
    setSelection(null);
    setPendingAiContext(null);
    setPendingImage(null);
    setCapturing(false);
    setHandTool(false);
    setAgentStatus(null);
    indexedBookIdRef.current = null;
    setToc([]);
    setPdfPage(book.currentPage ?? 1);
    setPdfPageInput(String(book.currentPage ?? 1));
    setPdfTotalPages(book.totalPages ?? 0);

    window.folioAPI.listAnnotations(book.id).then(setAnnotations).catch(console.error);
    window.folioAPI.listChats(book.id).then(setMessages).catch(console.error);
  }, [book.id]);

  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;

  // Sync sidebar width from settings when changed externally
  useEffect(() => {
    if (typeof settings.sidebarWidth === 'number' && !resizingSidebar) {
      setSidebarWidth(Math.max(300, Math.min(820, settings.sidebarWidth)));
    }
  }, [settings.sidebarWidth, resizingSidebar]);

  // Handle right sidebar resize drag (works smoothly even over EPUB iframe)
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

  // Dismiss selection popover when clicking anywhere outside it or scrolling the reader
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

  // Listen for streaming AI chunks from main process
  useEffect(() => {
    const unsubscribe = window.folioAPI.onAiChunk((event) => {
      if (event.requestId !== activeStreamIdRef.current) return;
      const targetMsgId = streamTargetMsgIdRef.current;
      if (!targetMsgId) return;

      if (event.status !== undefined) {
        setAgentStatus(event.status || null);
      }

      setMessages((prev) => {
        const next = prev.map((m) => {
          if (m.id !== targetMsgId) return m;
          return {
            ...m,
            content: event.delta ? m.content + event.delta : m.content,
            sources: event.sources ?? m.sources,
            isStreaming: !event.done,
            error: event.error || m.error,
          };
        });
        if (event.done) {
          window.folioAPI.saveChats(book.id, next).catch(() => {});
        }
        return next;
      });

      if (event.done) {
        activeStreamIdRef.current = null;
        streamTargetMsgIdRef.current = null;
        setAgentStatus(null);
        setIsStreaming(false);
      }
    });

    return unsubscribe;
  }, [book.id]);

  const goToPdfPage = useCallback(
    (targetPage: number) => {
      const clamped = Math.max(
        1,
        pdfTotalPages > 0 ? Math.min(pdfTotalPages, targetPage) : targetPage
      );
      setPdfPage(clamped);
      pdfRef.current?.scrollToPage(clamped);
    },
    [pdfTotalPages]
  );

  // Keyboard navigation & PDF shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        setSelection(null);
        setCapturing(true);
        return;
      }

      if (e.key === 'Escape') {
        if (capturing) {
          setCapturing(false);
          return;
        }
        setSelection(null);
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (book.format === 'pdf' && (e.ctrlKey || e.metaKey)) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          setPdfZoom((z) => Math.min(3.0, +(z + 0.15).toFixed(2)));
          return;
        }
        if (e.key === '-') {
          e.preventDefault();
          setPdfZoom((z) => Math.max(0.5, +(z - 0.15).toFixed(2)));
          return;
        }
        if (e.key === '0') {
          e.preventDefault();
          setPdfZoom(1.0);
          return;
        }
      }

      if (book.format === 'pdf' && e.key.toLowerCase() === 'h' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setHandTool((h) => !h);
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        if (book.format === 'pdf') {
          if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
            e.preventDefault();
            goToPdfPage(pdfPage - 1);
          }
        } else if (book.format === 'epub' && e.key === 'ArrowLeft') {
          epubRef.current?.prev();
        }
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        if (book.format === 'pdf') {
          e.preventDefault();
          goToPdfPage(pdfPage + 1);
        } else if (book.format === 'epub' && e.key === 'ArrowRight') {
          epubRef.current?.next();
        }
      } else if (e.key === 'Home' && book.format === 'pdf') {
        e.preventDefault();
        goToPdfPage(1);
      } else if (e.key === 'End' && book.format === 'pdf' && pdfTotalPages > 0) {
        e.preventDefault();
        goToPdfPage(pdfTotalPages);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [book.format, pdfPage, pdfTotalPages, capturing, goToPdfPage]);

  const scheduleBookUpdate = useCallback(
    (patch: Partial<BookRecord>) => {
      pendingPatchRef.current = { ...(pendingPatchRef.current ?? {}), ...patch };
      if (saveProgressTimerRef.current) {
        window.clearTimeout(saveProgressTimerRef.current);
      }
      saveProgressTimerRef.current = window.setTimeout(() => {
        saveProgressTimerRef.current = null;
        const toSave = pendingPatchRef.current;
        pendingPatchRef.current = null;
        if (!toSave) return;
        window.folioAPI
          .updateBook(book.id, { ...toSave, lastOpenedAt: new Date().toISOString() })
          .then((updated) => {
            if (updated && mountedRef.current) onBookUpdated(updated);
          })
          .catch(() => {});
      }, 300);
    },
    [book.id, onBookUpdated]
  );

  const handleBack = useCallback(() => {
    if (saveProgressTimerRef.current) {
      window.clearTimeout(saveProgressTimerRef.current);
      saveProgressTimerRef.current = null;
    }
    if (pendingPatchRef.current) {
      const toSave = pendingPatchRef.current;
      pendingPatchRef.current = null;
      window.folioAPI
        .updateBook(book.id, { ...toSave, lastOpenedAt: new Date().toISOString() })
        .catch(() => {});
    }
    onBack();
  }, [book.id, onBack]);

  // Sync PDF page changes
  useEffect(() => {
    setPdfPageInput(String(pdfPage));
    if (book.format === 'pdf' && pdfTotalPages > 0) {
      const progress = Math.round((pdfPage / pdfTotalPages) * 100);
      scheduleBookUpdate({ currentPage: pdfPage, totalPages: pdfTotalPages, progress });
    }
  }, [pdfPage, pdfTotalPages, book.format, scheduleBookUpdate]);

  const createAnnotation = async (
    sel: SelectionPayload,
    style: AnnotationStyle,
    color: HighlightColor,
    note = ''
  ): Promise<Annotation> => {
    const now = new Date().toISOString();
    const ann: Annotation = {
      id: uid(),
      bookId: book.id,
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
    setAnnotations(next);
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    onToast(style === 'highlight' ? '已添加高亮' : '已添加下划线', 'success');
    return ann;
  };

  const handleUpdateAnnotation = async (ann: Annotation) => {
    const next = await window.folioAPI.upsertAnnotation(ann);
    setAnnotations(next);
  };

  const handleDeleteAnnotation = async (annId: string) => {
    const next = await window.folioAPI.deleteAnnotation(book.id, annId);
    setAnnotations(next);
    onToast('已删除批注');
  };

  const handleJumpToAnnotation = (ann: Annotation) => {
    setFocusedAnnotationId(ann.id);
    if (book.format === 'pdf' && ann.location.page) {
      goToPdfPage(ann.location.page);
    } else if (book.format === 'epub' && ann.location.cfi) {
      epubRef.current?.goTo(ann.location.cfi);
    } else if (book.format === 'txt' || book.format === 'md') {
      setJumpTextAnnId(ann.id);
      setTimeout(() => setJumpTextAnnId(null), 500);
    }
  };

  const handleCaptureRegion = async (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => {
    setCapturing(false);
    // Wait one animation frame so overlay mask disappears before capturePage
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    try {
      const dataUrl = await window.folioAPI.captureRegion(rect);
      const locationLabel =
        book.format === 'pdf' ? `第 ${pdfPage} 页` : undefined;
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
    streamTargetMsgIdRef.current = assistantMsg.id;
    setIsStreaming(true);
    setAgentStatus(null);
    setPendingAiContext(null);
    if (img) setPendingImage(null);

    const intensity = settings.ai.agentIntensity ?? 'medium';
    const historyLimit = intensity === 'low' ? 4 : 10;

    const historyForApi = [
      ...messagesRef.current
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

    setMessages((prev) => {
      const next = [...prev, userMsg, assistantMsg];
      window.folioAPI.saveChats(book.id, next).catch(() => {});
      return next;
    });

    let pageText: string | undefined;
    const currentPageNum = book.format === 'pdf' ? ctx?.location.page ?? pdfPage : undefined;
    if (intensity === 'medium' || intensity === 'high') {
      if (book.format === 'pdf' && pdfRef.current) {
        setAgentStatus('正在读取当前页正文…');
        pageText = await pdfRef.current.getPageText(currentPageNum || 1);
      } else if (book.format === 'epub' && epubRef.current) {
        pageText = epubRef.current.getCurrentChapterText();
      } else if ((book.format === 'txt' || book.format === 'md') && textRef.current) {
        pageText = textRef.current.getCurrentSectionText();
      }
    }

    if (intensity === 'high' && indexedBookIdRef.current !== book.id) {
      if (book.format === 'pdf' && pdfRef.current) {
        setAgentStatus('首次使用高强度 Agent，正在为整本 PDF 建立检索索引…');
        const entries = await pdfRef.current.buildBookIndex();
        if (entries.length > 0) {
          await window.folioAPI.setBookIndex(book.id, book.title, entries);
          indexedBookIdRef.current = book.id;
        }
      } else if (book.format === 'epub' && epubRef.current) {
        setAgentStatus('首次使用高强度 Agent，正在为整本 EPUB 建立检索索引…');
        const entries = await epubRef.current.buildBookIndex();
        if (entries.length > 0) {
          await window.folioAPI.setBookIndex(book.id, book.title, entries);
          indexedBookIdRef.current = book.id;
        }
      } else {
        indexedBookIdRef.current = book.id;
      }
    }

    await window.folioAPI.startAiStream({
      requestId,
      bookId: book.id,
      bookTitle: book.title,
      messages: historyForApi,
      selectedText: ctx?.text,
      context: intensity === 'low' ? undefined : ctx?.context,
      pageText,
      currentPageNumber: currentPageNum,
      locationLabel: ctx?.location.label ?? img?.locationLabel,
    });
  };

  const handleAskAiFromSelection = () => {
    if (!selection) return;
    const sel = selection;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    setSidebarOpen(true);
    setActiveTab('ai');
    setPendingAiContext(sel);
    handleSendAi('请结合上下文，深入浅出地解释这段文字的核心含义与重点概念。', sel);
  };

  const handleAskAiFromAnnotation = (ann: Annotation) => {
    const sel: SelectionPayload = {
      text: ann.text,
      context: ann.context,
      location: ann.location,
      anchorX: 0,
      anchorY: 0,
    };
    setSidebarOpen(true);
    setActiveTab('ai');
    setPendingAiContext(sel);
  };

  const handleSaveAiToAnnotation = async (msg: AiChatMessage) => {
    const now = new Date().toISOString();
    const quoteText = msg.quote?.trim();

    // If an annotation with the same quote exists, attach AI explanation to it
    if (quoteText) {
      const existing = annotations.find((a) => a.text.trim() === quoteText);
      if (existing) {
        const updated: Annotation = {
          ...existing,
          aiExplanation: msg.content,
          updatedAt: now,
        };
        const next = await window.folioAPI.upsertAnnotation(updated);
        setAnnotations(next);
        setActiveTab('notes');
        setFocusedAnnotationId(existing.id);
        onToast('AI 解释已保存到对应批注', 'success');
        return;
      }
    }

    const ann: Annotation = {
      id: uid(),
      bookId: book.id,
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
    setAnnotations(next);
    setActiveTab('notes');
    setFocusedAnnotationId(ann.id);
    onToast('已保存为批注', 'success');
  };

  const handlePushAnnotationToTrilium = async (ann: Annotation) => {
    setSyncingId(ann.id);
    try {
      const res = await window.folioAPI.pushAnnotationToTrilium(book.id, ann.id);
      if (res.ok) {
        const refreshed = await window.folioAPI.listAnnotations(book.id);
        setAnnotations(refreshed);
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
    const res = await window.folioAPI.pushQuickNoteToTrilium(book.id, {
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

  const handleSendSelectionToTrilium = async () => {
    if (!selection) return;
    const sel = selection;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    const ann = await createAnnotation(sel, 'highlight', 'blue', '');
    await handlePushAnnotationToTrilium(ann);
  };

  const handleExportAllToTrilium = async () => {
    setExportingAll(true);
    try {
      const res = await window.folioAPI.exportBookNotesToTrilium(book.id);
      if (res.ok) {
        onToast(`已汇总导出到 Trilium：${res.title}`, 'success');
      } else {
        onToast(res.error || '导出失败', 'error');
      }
    } finally {
      setExportingAll(false);
    }
  };

  const badge = getFormatBadge(book.format);
  const nextTheme: ReaderTheme =
    settings.theme === 'paper' ? 'light' : settings.theme === 'light' ? 'dark' : 'paper';

  // Sync TextViewer TOC jumping
  const handleTocJump = (item: TocItem) => {
    if (book.format === 'pdf' && item.page) {
      goToPdfPage(item.page);
    } else if (book.format === 'epub' && item.href) {
      epubRef.current?.goTo(item.href);
    } else if ((book.format === 'txt' || book.format === 'md') && item.href) {
      const headings = document.querySelectorAll('.text-paper h1, .text-paper h2, .text-paper h3, .text-paper p');
      for (const el of Array.from(headings)) {
        if (el.textContent && el.textContent.includes(item.href)) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          break;
        }
      }
    }
  };

  const renderTocItems = (items: TocItem[], depth = 0) =>
    items.map((item) => (
      <React.Fragment key={item.id}>
        <button
          className="toc-item"
          style={{ paddingLeft: 10 + depth * 14 }}
          onClick={() => handleTocJump(item)}
        >
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {item.label}
          </span>
          {item.page && <span className="toc-page">p.{item.page}</span>}
        </button>
        {item.children && renderTocItems(item.children, depth + 1)}
      </React.Fragment>
    ));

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
          <span className="topbar-book-title" title={book.title}>
            {book.title}
          </span>
        </div>

        <div className="topbar-center">
          {book.format === 'pdf' && (
            <>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="上一页（PageUp / ←）"
                onClick={() => goToPdfPage(pdfPage - 1)}
                disabled={pdfPage <= 1}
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
                    goToPdfPage(n);
                  } else {
                    setPdfPageInput(String(pdfPage));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const n = parseInt(pdfPageInput, 10);
                    if (Number.isFinite(n) && n >= 1) {
                      goToPdfPage(n);
                    }
                  }
                }}
              />
              <span className="page-total">/ {pdfTotalPages || '-'}</span>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="下一页（PageDown / →）"
                onClick={() => goToPdfPage(pdfPage + 1)}
                disabled={pdfTotalPages > 0 && pdfPage >= pdfTotalPages}
              >
                <ChevronRight size={15} />
              </button>
              <span style={{ width: 6 }} />
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="缩小（Ctrl+- / Ctrl+滚轮）"
                onClick={() => setPdfZoom((z) => Math.max(0.5, +(z - 0.15).toFixed(2)))}
              >
                <ZoomOut size={15} />
              </button>
              <button
                className="btn btn-ghost btn-sm"
                style={{ minWidth: 46, padding: '0 4px', fontSize: 12 }}
                title="重置缩放（Ctrl+0）"
                onClick={() => setPdfZoom(1.0)}
              >
                {Math.round(pdfZoom * 100)}%
              </button>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="放大（Ctrl++ / Ctrl+滚轮）"
                onClick={() => setPdfZoom((z) => Math.min(3.0, +(z + 0.15).toFixed(2)))}
              >
                <ZoomIn size={15} />
              </button>
              <span style={{ width: 4 }} />
              <button
                className={`btn btn-ghost btn-icon btn-sm ${handTool ? 'active' : ''}`}
                title="抓手工具（H 切换，或按住空格键临时拖动）"
                onClick={() => setHandTool((h) => !h)}
              >
                <Hand size={15} />
              </button>
            </>
          )}

          {(book.format === 'epub' || book.format === 'txt' || book.format === 'md') && (
            <>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="减小字号"
                onClick={() =>
                  onUpdateSettings({ fontSize: Math.max(12, settings.fontSize - 1) })
                }
              >
                <Minus size={14} />
              </button>
              <span className="page-total">{settings.fontSize}px</span>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="增大字号"
                onClick={() =>
                  onUpdateSettings({ fontSize: Math.min(26, settings.fontSize + 1) })
                }
              >
                <Plus size={14} />
              </button>
            </>
          )}
        </div>

        <div className="topbar-right">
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
        <div className="reader-stage">
          {book.format === 'pdf' && (
            <PdfViewer
              ref={pdfRef}
              book={book}
              annotations={annotations}
              initialPage={book.currentPage ?? 1}
              zoom={pdfZoom}
              handTool={handTool}
              onZoomChange={setPdfZoom}
              onDocumentLoaded={(info) => {
                setPdfTotalPages(info.totalPages);
                setToc(info.toc);
                if (info.author && !book.author) {
                  scheduleBookUpdate({ author: info.author });
                }
              }}
              onPageChange={setPdfPage}
              onSelection={setSelection}
              onClickAnnotation={(ann) => {
                setSidebarOpen(true);
                setActiveTab('notes');
                setFocusedAnnotationId(ann.id);
              }}
            />
          )}

          {book.format === 'epub' && (
            <EpubViewer
              ref={epubRef}
              book={book}
              annotations={annotations}
              theme={settings.theme}
              fontSize={settings.fontSize}
              onDocumentLoaded={(info) => {
                setToc(info.toc);
                if (info.author && !book.author) {
                  scheduleBookUpdate({ author: info.author });
                }
              }}
              onLocationChange={(cfi, progress) => {
                scheduleBookUpdate({ currentCfi: cfi, progress });
              }}
              onSelection={setSelection}
              onClickAnnotation={(ann) => {
                setSidebarOpen(true);
                setActiveTab('notes');
                setFocusedAnnotationId(ann.id);
              }}
            />
          )}

          {(book.format === 'txt' || book.format === 'md') && (
            <TextViewer
              ref={textRef}
              book={book}
              annotations={annotations}
              fontSize={settings.fontSize}
              jumpTargetId={jumpTextAnnId}
              onDocumentLoaded={(info) => setToc(info.toc)}
              onProgressChange={(ratio) => {
                scheduleBookUpdate({
                  scrollRatio: ratio,
                  progress: Math.round(ratio * 100),
                });
              }}
              onSelection={setSelection}
              onClickAnnotation={(ann) => {
                setSidebarOpen(true);
                setActiveTab('notes');
                setFocusedAnnotationId(ann.id);
              }}
            />
          )}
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
                className={`sidebar-tab ${activeTab === 'notes' ? 'active' : ''}`}
                onClick={() => setActiveTab('notes')}
              >
                <NotebookPen size={14} />
                笔记
                {annotations.length > 0 && (
                  <span className="sidebar-badge">{annotations.length}</span>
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
                messages={messages}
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
                  setMessages([]);
                  window.folioAPI.saveChats(book.id, []).catch(() => {});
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
              />
            )}

            {activeTab === 'notes' && (
              <NotesPanel
                annotations={annotations}
                focusedAnnotationId={focusedAnnotationId}
                onJump={handleJumpToAnnotation}
                onUpdate={handleUpdateAnnotation}
                onDelete={handleDeleteAnnotation}
                onAskAi={handleAskAiFromAnnotation}
                onPushSingle={handlePushAnnotationToTrilium}
                onExportAll={handleExportAllToTrilium}
                syncingId={syncingId}
                exportingAll={exportingAll}
              />
            )}

            {activeTab === 'toc' && (
              <div className="sidebar-content">
                {toc.length === 0 ? (
                  <div className="empty-hint">这本书没有检测到目录结构</div>
                ) : (
                  <div className="toc-list">{renderTocItems(toc)}</div>
                )}
              </div>
            )}
          </aside>
          </>
        )}
      </div>

      {resizingSidebar && <div className="resize-drag-shield" />}

      {capturing && (
        <ScreenshotOverlay
          onCapture={handleCaptureRegion}
          onCancel={() => setCapturing(false)}
        />
      )}

      {selection && (
        <SelectionPopover
          selection={selection}
          onHighlight={(style, color) => {
            createAnnotation(selection, style, color, '').catch((err) =>
              onToast(err.message, 'error')
            );
          }}
          onAddNote={(color) => {
            setNoteModal({ selection, color, note: '' });
            setSelection(null);
          }}
          onAskAi={handleAskAiFromSelection}
          onSendTrilium={handleSendSelectionToTrilium}
        />
      )}

      {noteModal && (
        <div className="modal-backdrop" onClick={() => setNoteModal(null)}>
          <div
            className="modal"
            style={{ maxWidth: 460 }}
            onClick={(e) => e.stopPropagation()}
          >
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
