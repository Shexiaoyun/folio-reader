import fs from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import type {
  AiChatMessage,
  AiStreamRequest,
  Annotation,
  AppSettings,
  BookIndexEntry,
  BookRecord,
  PageTranslation,
  RealtimeEventPayload,
  SelectionTranslation,
  TriliumSettings,
} from '../shared/types';
import {
  addOrGetBook,
  deleteAnnotation,
  deletePageTranslation,
  getBookTranslations,
  getDataDir,
  getDefaultDataDir,
  getSettings,
  listAnnotations,
  listBooks,
  listChats,
  removeBook,
  saveAnnotations,
  saveChats,
  savePageTranslation,
  saveSelectionTranslations,
  saveSettings,
  setDataDir,
  updateBook,
  upsertAnnotation,
} from './storage';
import {
  abortAiStream,
  fetchAvailableModels,
  streamAiExplanation,
  translateContent,
} from './ai-service';
import { buildTextEntriesFromRaw, setBookIndex } from './book-index';
import {
  abortAllTts,
  abortTtsRequest,
  synthesizeSpeech,
  transcribeAudio,
} from './voice-service';
import {
  interruptRealtimeResponse,
  sendRealtimeAudioChunk,
  startRealtimeSession,
  stopRealtimeSession,
} from './realtime-service';
import {
  fetchKokoroVoices,
  getKokoroStatus,
  startKokoroIfInstalled,
  stopKokoro,
} from './kokoro-manager';
import {
  addCosyVoiceReference,
  deleteCosyVoiceReference,
  getLocalServiceStatus,
  listCosyVoiceRefs,
  replaceCosyVoiceAudio,
  startLocalServiceIfInstalled,
  stopAllLocalServices,
  stopLocalService,
  updateCosyVoiceReference,
  type LocalServiceId,
} from './local-voice-manager';
import {
  exportBookNotesToTrilium,
  pushAnnotationToTrilium,
  pushQuickNoteToTrilium,
  testTriliumConnection,
} from './trilium-service';

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  const iconCandidate = path.join(app.getAppPath(), 'build', 'icon.ico');
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: 'Folio Reader',
    icon: iconCandidate,
    backgroundColor: '#f6f1e7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl).catch((err) => console.error(err));
  } else {
    mainWindow
      .loadFile(path.join(__dirname, '../../renderer/index.html'))
      .catch((err) => console.error(err));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('books:open-dialog', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: '导入书籍',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '支持的书籍格式', extensions: ['pdf', 'epub', 'txt', 'md', 'markdown'] },
        { name: 'PDF 文档', extensions: ['pdf'] },
        { name: 'EPUB 电子书', extensions: ['epub'] },
        { name: '文本 / Markdown', extensions: ['txt', 'md', 'markdown'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) return [];
    const added: BookRecord[] = [];
    for (const filePath of result.filePaths) {
      added.push(await addOrGetBook(filePath));
    }
    return added;
  });

  ipcMain.handle('books:import-paths', async (_event, paths: string[]) => {
    const added: BookRecord[] = [];
    for (const p of paths) {
      try {
        added.push(await addOrGetBook(p));
      } catch {
        // Ignore unsupported dropped files
      }
    }
    return added;
  });

  ipcMain.handle('books:list', () => listBooks());

  ipcMain.handle(
    'books:update',
    (_event, bookId: string, patch: Partial<Omit<BookRecord, 'id' | 'addedAt'>>) =>
      updateBook(bookId, patch)
  );

  ipcMain.handle('books:remove', (_event, bookId: string) => removeBook(bookId));

  ipcMain.handle('books:read-file', async (_event, filePath: string) => {
    const buf = await fs.readFile(filePath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });

  ipcMain.handle('books:read-text', async (_event, filePath: string) => {
    const buf = await fs.readFile(filePath);
    // Try UTF-8 strictly first, fall back to GBK if replacement chars appear
    try {
      const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(buf);
      return utf8;
    } catch {
      try {
        return new TextDecoder('gb18030').decode(buf);
      } catch {
        return buf.toString('utf-8');
      }
    }
  });

  ipcMain.handle(
    'pdfjs:read-asset',
    async (_event, kind: 'cmaps' | 'standard_fonts', name: string) => {
      if (kind !== 'cmaps' && kind !== 'standard_fonts') {
        throw new Error('Invalid pdfjs asset kind');
      }
      const safeName = path.basename(name);
      if (!safeName || safeName !== name) {
        throw new Error('Invalid pdfjs asset name');
      }
      const candidates = [
        path.join(__dirname, '../../renderer/pdfjs', kind, safeName),
        path.join(app.getAppPath(), 'node_modules/pdfjs-dist', kind, safeName),
        path.join(process.cwd(), 'node_modules/pdfjs-dist', kind, safeName),
      ];
      for (const candidate of candidates) {
        try {
          const buf = await fs.readFile(candidate);
          return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        } catch {
          // try next candidate
        }
      }
      throw new Error(`Missing pdfjs asset: ${kind}/${safeName}`);
    }
  );

  ipcMain.handle('app:get-login-item', () => {
    try {
      return app.getLoginItemSettings().openAtLogin;
    } catch {
      return false;
    }
  });

  ipcMain.handle('app:set-login-item', (_event, openAtLogin: boolean) => {
    try {
      app.setLoginItemSettings({ openAtLogin: Boolean(openAtLogin) });
      return app.getLoginItemSettings().openAtLogin;
    } catch {
      return false;
    }
  });

  ipcMain.handle(
    'app:capture-region',
    async (
      event,
      rect: { x: number; y: number; width: number; height: number }
    ) => {
      const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
      if (!win) {
        throw new Error('找不到主窗口');
      }
      const safeRect = {
        x: Math.max(0, Math.round(rect.x)),
        y: Math.max(0, Math.round(rect.y)),
        width: Math.max(10, Math.round(rect.width)),
        height: Math.max(10, Math.round(rect.height)),
      };
      const image = await win.webContents.capturePage(safeRect);
      const size = image.getSize();
      const maxDim = 1600;
      const resized =
        size.width > maxDim || size.height > maxDim
          ? image.resize(
              size.width >= size.height
                ? { width: maxDim }
                : { height: maxDim }
            )
          : image;
      return resized.toDataURL();
    }
  );

  ipcMain.handle('settings:get', () => getSettings());
  ipcMain.handle('settings:save', (_event, partial: Partial<AppSettings>) =>
    saveSettings(partial)
  );

  ipcMain.handle('storage:get-info', async () => {
    const dataDir = await getDataDir();
    const defaultDir = getDefaultDataDir();
    return {
      dataDir,
      defaultDir,
      isCustom: path.resolve(dataDir).toLowerCase() !== path.resolve(defaultDir).toLowerCase(),
    };
  });

  ipcMain.handle('storage:choose-dir', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const current = await getDataDir();
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: '选择笔记与数据存储目录',
      defaultPath: current,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle(
    'storage:set-dir',
    (_event, nextDir: string | null, migrateExisting: boolean) =>
      setDataDir(nextDir, migrateExisting)
  );

  ipcMain.handle('storage:open-dir', async () => {
    const dir = await getDataDir();
    await fs.mkdir(dir, { recursive: true });
    await shell.openPath(dir);
    return dir;
  });

  ipcMain.handle('annotations:list', (_event, bookId: string) => listAnnotations(bookId));
  ipcMain.handle('annotations:upsert', (_event, annotation: Annotation) =>
    upsertAnnotation(annotation)
  );
  ipcMain.handle('annotations:delete', (_event, bookId: string, annotationId: string) =>
    deleteAnnotation(bookId, annotationId)
  );
  ipcMain.handle(
    'annotations:replace-all',
    async (_event, bookId: string, list: Annotation[]) => {
      await saveAnnotations(bookId, list);
      return listAnnotations(bookId);
    }
  );

  ipcMain.handle('chats:list', (_event, bookId: string) => listChats(bookId));
  ipcMain.handle('chats:save', (_event, bookId: string, messages: AiChatMessage[]) =>
    saveChats(bookId, messages)
  );

  ipcMain.handle('translations:get', (_event, bookId: string) =>
    getBookTranslations(bookId)
  );
  ipcMain.handle(
    'translations:save-page',
    (_event, bookId: string, entry: PageTranslation) =>
      savePageTranslation(bookId, entry)
  );
  ipcMain.handle('translations:delete-page', (_event, bookId: string, key: string) =>
    deletePageTranslation(bookId, key)
  );
  ipcMain.handle(
    'translations:save-selections',
    (_event, bookId: string, list: SelectionTranslation[]) =>
      saveSelectionTranslations(bookId, list)
  );
  ipcMain.handle(
    'ai:translate',
    async (
      _event,
      payload: {
        text?: string;
        imageDataUrl?: string;
        targetLang: string;
        mode: 'page' | 'selection';
        bookTitle?: string;
      }
    ) => {
      const settings = await getSettings();
      return translateContent(settings.ai, payload);
    }
  );

  ipcMain.handle(
    'books:set-index',
    (_event, bookId: string, title: string, entries: BookIndexEntry[]) => {
      setBookIndex(bookId, title, entries);
      return entries.length;
    }
  );

  ipcMain.handle('books:index-text', async (_event, bookId: string, title: string, rawText: string) => {
    const entries = buildTextEntriesFromRaw(rawText);
    setBookIndex(bookId, title, entries);
    return entries.length;
  });

  ipcMain.handle('ai:stream', async (event, req: AiStreamRequest) => {
    const settings = await getSettings();
    streamAiExplanation(settings.ai, req, (chunk) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('ai:chunk', chunk);
      }
    }).catch((err) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('ai:chunk', {
          requestId: req.requestId,
          delta: '',
          done: true,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  });

  ipcMain.handle('ai:abort', (_event, requestId: string) => {
    abortAiStream(requestId);
  });

  ipcMain.handle(
    'ai:list-models',
    async (_event, payload: { baseUrl: string; apiKey: string }) => {
      return fetchAvailableModels(payload.baseUrl, payload.apiKey);
    }
  );

  ipcMain.handle(
    'voice:transcribe',
    async (
      _event,
      payload: { audioBytes: Uint8Array; mimeType: string; fileName?: string }
    ) => {
      const settings = await getSettings();
      return transcribeAudio(settings.voice, settings.ai, payload);
    }
  );

  ipcMain.handle(
    'voice:speak',
    async (_event, payload: { requestId: string; text: string }) => {
      const settings = await getSettings();
      return synthesizeSpeech(settings.voice, settings.ai, payload);
    }
  );

  ipcMain.handle('voice:stop-speak', (_event, requestId?: string) => {
    if (requestId) abortTtsRequest(requestId);
    else abortAllTts();
  });

  ipcMain.handle(
    'realtime:start',
    async (
      event,
      context: {
        bookTitle: string;
        locationLabel?: string;
        selectedText?: string;
        pageText?: string;
      }
    ) => {
      const settings = await getSettings();
      startRealtimeSession(
        settings.voice,
        settings.ai,
        context,
        (payload: RealtimeEventPayload) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('realtime:event', payload);
          }
        }
      );
    }
  );

  ipcMain.handle('realtime:audio', (_event, pcm16Base64: string) => {
    sendRealtimeAudioChunk(pcm16Base64);
  });

  ipcMain.handle('realtime:interrupt', () => {
    interruptRealtimeResponse();
  });

  ipcMain.handle('realtime:stop', () => {
    stopRealtimeSession();
  });

  ipcMain.handle('kokoro:status', () => getKokoroStatus());
  ipcMain.handle('kokoro:start', () => startKokoroIfInstalled());
  ipcMain.handle('kokoro:stop', () => {
    stopKokoro();
    return getKokoroStatus();
  });
  ipcMain.handle('kokoro:voices', (_event, baseUrl?: string) =>
    fetchKokoroVoices(baseUrl)
  );

  ipcMain.handle('local-voice:status', (_event, id: LocalServiceId) =>
    getLocalServiceStatus(id)
  );
  ipcMain.handle('local-voice:start', (_event, id: LocalServiceId) =>
    startLocalServiceIfInstalled(id)
  );
  ipcMain.handle('local-voice:stop', (_event, id: LocalServiceId) => {
    stopLocalService(id);
    return getLocalServiceStatus(id);
  });
  ipcMain.handle(
    'local-voice:add-cosy-ref',
    (_event, payload: { name: string; promptText: string }) =>
      addCosyVoiceReference(payload)
  );
  ipcMain.handle('local-voice:list-cosy-refs', () => listCosyVoiceRefs());
  ipcMain.handle(
    'local-voice:update-cosy-ref',
    (_event, payload: { voiceId: string; newName?: string; promptText: string }) =>
      updateCosyVoiceReference(payload)
  );
  ipcMain.handle('local-voice:replace-cosy-audio', (_event, voiceId: string) =>
    replaceCosyVoiceAudio(voiceId)
  );
  ipcMain.handle('local-voice:delete-cosy-ref', (_event, voiceId: string) =>
    deleteCosyVoiceReference(voiceId)
  );

  ipcMain.handle('trilium:test', async (_event, override?: TriliumSettings) => {
    const settings = override ?? (await getSettings()).trilium;
    return testTriliumConnection(settings);
  });

  ipcMain.handle('trilium:push-annotation', async (_event, bookId: string, annotationId: string) => {
    const settings = await getSettings();
    const books = await listBooks();
    const book = books.find((b) => b.id === bookId);
    if (!book) return { ok: false, error: '找不到对应书籍记录。' };
    const annotations = await listAnnotations(bookId);
    const annotation = annotations.find((a) => a.id === annotationId);
    if (!annotation) return { ok: false, error: '找不到对应批注记录。' };

    const result = await pushAnnotationToTrilium(settings.trilium, book, annotation);
    if (result.ok) {
      if (result.bookNoteId && result.bookNoteId !== book.triliumBookNoteId) {
        await updateBook(bookId, { triliumBookNoteId: result.bookNoteId });
      }
      annotation.triliumNoteId = result.noteId;
      annotation.triliumSyncedAt = new Date().toISOString();
      await upsertAnnotation(annotation);
    }
    return result;
  });

  ipcMain.handle(
    'trilium:push-quick-note',
    async (
      _event,
      bookId: string,
      payload: { title: string; quote?: string; body: string; locationLabel?: string }
    ) => {
      const settings = await getSettings();
      const books = await listBooks();
      const book = books.find((b) => b.id === bookId);
      if (!book) return { ok: false, error: '找不到对应书籍记录。' };
      const result = await pushQuickNoteToTrilium(settings.trilium, book, payload);
      if (result.ok && result.bookNoteId && result.bookNoteId !== book.triliumBookNoteId) {
        await updateBook(bookId, { triliumBookNoteId: result.bookNoteId });
      }
      return result;
    }
  );

  ipcMain.handle('trilium:export-book', async (_event, bookId: string) => {
    const settings = await getSettings();
    const books = await listBooks();
    const book = books.find((b) => b.id === bookId);
    if (!book) return { ok: false, error: '找不到对应书籍记录。' };
    const annotations = await listAnnotations(bookId);
    const result = await exportBookNotesToTrilium(settings.trilium, book, annotations);
    if (result.ok && result.bookNoteId && result.bookNoteId !== book.triliumBookNoteId) {
      await updateBook(bookId, { triliumBookNoteId: result.bookNoteId });
    }
    return result;
  });
}

app.whenReady().then(() => {
  // Allow microphone capture for local renderer voice chat features
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    if (permission === 'media') return true;
    return false;
  });
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === 'media') {
      callback(true);
      return;
    }
    callback(false);
  });

  registerIpcHandlers();
  createWindow();

  // Auto-start optional local voice services ONLY if installed AND explicitly enabled
  getSettings()
    .then((s) => {
      if (s.voice.autoStartKokoro && s.voice.ttsEngine === 'api') {
        startKokoroIfInstalled().catch(() => {});
      }
      if (s.voice.autoStartLocalStt) {
        startLocalServiceIfInstalled('stt', {
          WHISPER_MODEL: s.voice.localSttModel || 'small',
        }).catch(() => {});
      }
      if (s.voice.autoStartCosyVoice && s.voice.ttsEngine === 'api') {
        startLocalServiceIfInstalled('cosyvoice').catch(() => {});
      }
    })
    .catch(() => {});

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  stopRealtimeSession();
  abortAllTts();
  stopKokoro();
  stopAllLocalServices();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  stopKokoro();
  stopAllLocalServices();
});
