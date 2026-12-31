import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AiChatMessage,
  AiStreamChunkEvent,
  AiStreamRequest,
  Annotation,
  AppSettings,
  BookIndexEntry,
  BookRecord,
  RealtimeEventPayload,
  TriliumPushResult,
  TriliumSettings,
  TriliumTestResult,
} from '../shared/types';

export interface FolioAPI {
  openBookDialog: () => Promise<BookRecord[]>;
  importPaths: (paths: string[]) => Promise<BookRecord[]>;
  getPathForFile: (file: File) => string;
  listBooks: () => Promise<BookRecord[]>;
  updateBook: (
    bookId: string,
    patch: Partial<Omit<BookRecord, 'id' | 'addedAt'>>
  ) => Promise<BookRecord | null>;
  removeBook: (bookId: string) => Promise<void>;
  readBookFile: (filePath: string) => Promise<Uint8Array>;
  readBookText: (filePath: string) => Promise<string>;
  readPdfAsset: (kind: 'cmaps' | 'standard_fonts', name: string) => Promise<Uint8Array>;
  getOpenAtLogin: () => Promise<boolean>;
  setOpenAtLogin: (openAtLogin: boolean) => Promise<boolean>;
  captureRegion: (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => Promise<string>;
  getSettings: () => Promise<AppSettings>;
  saveSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  listAnnotations: (bookId: string) => Promise<Annotation[]>;
  upsertAnnotation: (annotation: Annotation) => Promise<Annotation[]>;
  deleteAnnotation: (bookId: string, annotationId: string) => Promise<Annotation[]>;
  replaceAnnotations: (bookId: string, list: Annotation[]) => Promise<Annotation[]>;
  getStorageInfo: () => Promise<{ dataDir: string; defaultDir: string; isCustom: boolean }>;
  chooseStorageDir: () => Promise<string | null>;
  setStorageDir: (
    nextDir: string | null,
    migrateExisting: boolean
  ) => Promise<{ dataDir: string; isCustom: boolean; migratedFiles: number }>;
  openStorageDir: () => Promise<string>;
  listChats: (bookId: string) => Promise<AiChatMessage[]>;
  saveChats: (bookId: string, messages: AiChatMessage[]) => Promise<void>;
  setBookIndex: (
    bookId: string,
    title: string,
    entries: BookIndexEntry[]
  ) => Promise<number>;
  indexRawBookText: (bookId: string, title: string, rawText: string) => Promise<number>;
  startAiStream: (req: AiStreamRequest) => Promise<void>;
  abortAiStream: (requestId: string) => Promise<void>;
  listAiModels: (payload: {
    baseUrl: string;
    apiKey: string;
  }) => Promise<{ ok: boolean; models: string[]; error?: string }>;
  onAiChunk: (callback: (event: AiStreamChunkEvent) => void) => () => void;
  transcribeAudio: (payload: {
    audioBytes: Uint8Array;
    mimeType: string;
    fileName?: string;
  }) => Promise<{ text: string }>;
  synthesizeSpeech: (payload: {
    requestId: string;
    text: string;
  }) => Promise<{ bytes: Uint8Array; mimeType: string }>;
  stopSpeech: (requestId?: string) => Promise<void>;
  startRealtime: (context: {
    bookTitle: string;
    locationLabel?: string;
    selectedText?: string;
    pageText?: string;
  }) => Promise<void>;
  sendRealtimeAudio: (pcm16Base64: string) => Promise<void>;
  interruptRealtime: () => Promise<void>;
  stopRealtime: () => Promise<void>;
  onRealtimeEvent: (callback: (event: RealtimeEventPayload) => void) => () => void;
  getKokoroStatus: () => Promise<{
    installed: boolean;
    running: boolean;
    managed: boolean;
    serviceDir: string | null;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  }>;
  startKokoro: () => Promise<{
    installed: boolean;
    running: boolean;
    managed: boolean;
    serviceDir: string | null;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  }>;
  stopKokoro: () => Promise<{
    installed: boolean;
    running: boolean;
    managed: boolean;
    serviceDir: string | null;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  }>;
  getKokoroVoices: (baseUrl?: string) => Promise<Array<{ id: string; name: string }>>;
  installKokoro: (mirror: 'hf-mirror' | 'huggingface') => Promise<{
    installed: boolean;
    running: boolean;
    managed: boolean;
    serviceDir: string | null;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  }>;
  cancelKokoroInstall: () => Promise<void>;
  onKokoroInstallProgress: (
    callback: (ev: {
      stage: string;
      percent: number;
      message: string;
      done: boolean;
      error?: string;
    }) => void
  ) => () => void;
  getLocalVoiceStatus: (id: 'stt' | 'cosyvoice') => Promise<{
    id: 'stt' | 'cosyvoice';
    installed: boolean;
    running: boolean;
    managed: boolean;
    serviceDir: string | null;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  }>;
  startLocalVoice: (id: 'stt' | 'cosyvoice') => Promise<{
    id: 'stt' | 'cosyvoice';
    installed: boolean;
    running: boolean;
    managed: boolean;
    serviceDir: string | null;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  }>;
  stopLocalVoice: (id: 'stt' | 'cosyvoice') => Promise<{
    id: 'stt' | 'cosyvoice';
    installed: boolean;
    running: boolean;
    managed: boolean;
    serviceDir: string | null;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  }>;
  installLocalStt: (modelSize: string) => Promise<{
    id: 'stt' | 'cosyvoice';
    installed: boolean;
    running: boolean;
    managed: boolean;
    serviceDir: string | null;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  }>;
  installCosyVoice: () => Promise<{
    id: 'stt' | 'cosyvoice';
    installed: boolean;
    running: boolean;
    managed: boolean;
    serviceDir: string | null;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  }>;
  cancelLocalVoiceInstall: (id: 'stt' | 'cosyvoice') => Promise<void>;
  addCosyVoiceRef: (payload: {
    name: string;
    promptText: string;
  }) => Promise<{ ok: boolean; voiceId?: string; error?: string }>;
  onLocalVoiceInstallProgress: (
    callback: (ev: {
      id: 'stt' | 'cosyvoice';
      stage: string;
      percent: number;
      message: string;
      done: boolean;
      error?: string;
    }) => void
  ) => () => void;
  testTrilium: (override?: TriliumSettings) => Promise<TriliumTestResult>;
  pushAnnotationToTrilium: (bookId: string, annotationId: string) => Promise<TriliumPushResult>;
  pushQuickNoteToTrilium: (
    bookId: string,
    payload: { title: string; quote?: string; body: string; locationLabel?: string }
  ) => Promise<TriliumPushResult>;
  exportBookNotesToTrilium: (bookId: string) => Promise<TriliumPushResult>;
}

const api: FolioAPI = {
  openBookDialog: () => ipcRenderer.invoke('books:open-dialog'),
  importPaths: (paths) => ipcRenderer.invoke('books:import-paths', paths),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  listBooks: () => ipcRenderer.invoke('books:list'),
  updateBook: (bookId, patch) => ipcRenderer.invoke('books:update', bookId, patch),
  removeBook: (bookId) => ipcRenderer.invoke('books:remove', bookId),
  readBookFile: (filePath) => ipcRenderer.invoke('books:read-file', filePath),
  readBookText: (filePath) => ipcRenderer.invoke('books:read-text', filePath),
  readPdfAsset: (kind, name) => ipcRenderer.invoke('pdfjs:read-asset', kind, name),
  getOpenAtLogin: () => ipcRenderer.invoke('app:get-login-item'),
  setOpenAtLogin: (openAtLogin) => ipcRenderer.invoke('app:set-login-item', openAtLogin),
  captureRegion: (rect) => ipcRenderer.invoke('app:capture-region', rect),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (partial) => ipcRenderer.invoke('settings:save', partial),
  listAnnotations: (bookId) => ipcRenderer.invoke('annotations:list', bookId),
  upsertAnnotation: (annotation) => ipcRenderer.invoke('annotations:upsert', annotation),
  deleteAnnotation: (bookId, annotationId) =>
    ipcRenderer.invoke('annotations:delete', bookId, annotationId),
  replaceAnnotations: (bookId, list) =>
    ipcRenderer.invoke('annotations:replace-all', bookId, list),
  getStorageInfo: () => ipcRenderer.invoke('storage:get-info'),
  chooseStorageDir: () => ipcRenderer.invoke('storage:choose-dir'),
  setStorageDir: (nextDir, migrateExisting) =>
    ipcRenderer.invoke('storage:set-dir', nextDir, migrateExisting),
  openStorageDir: () => ipcRenderer.invoke('storage:open-dir'),
  listChats: (bookId) => ipcRenderer.invoke('chats:list', bookId),
  saveChats: (bookId, messages) => ipcRenderer.invoke('chats:save', bookId, messages),
  setBookIndex: (bookId, title, entries) =>
    ipcRenderer.invoke('books:set-index', bookId, title, entries),
  indexRawBookText: (bookId, title, rawText) =>
    ipcRenderer.invoke('books:index-text', bookId, title, rawText),
  startAiStream: (req) => ipcRenderer.invoke('ai:stream', req),
  abortAiStream: (requestId) => ipcRenderer.invoke('ai:abort', requestId),
  listAiModels: (payload) => ipcRenderer.invoke('ai:list-models', payload),
  onAiChunk: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AiStreamChunkEvent) => {
      callback(payload);
    };
    ipcRenderer.on('ai:chunk', handler);
    return () => ipcRenderer.removeListener('ai:chunk', handler);
  },
  transcribeAudio: (payload) => ipcRenderer.invoke('voice:transcribe', payload),
  synthesizeSpeech: (payload) => ipcRenderer.invoke('voice:speak', payload),
  stopSpeech: (requestId) => ipcRenderer.invoke('voice:stop-speak', requestId),
  startRealtime: (context) => ipcRenderer.invoke('realtime:start', context),
  sendRealtimeAudio: (pcm16Base64) => ipcRenderer.invoke('realtime:audio', pcm16Base64),
  interruptRealtime: () => ipcRenderer.invoke('realtime:interrupt'),
  stopRealtime: () => ipcRenderer.invoke('realtime:stop'),
  onRealtimeEvent: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: RealtimeEventPayload) => {
      callback(payload);
    };
    ipcRenderer.on('realtime:event', handler);
    return () => ipcRenderer.removeListener('realtime:event', handler);
  },
  getKokoroStatus: () => ipcRenderer.invoke('kokoro:status'),
  startKokoro: () => ipcRenderer.invoke('kokoro:start'),
  stopKokoro: () => ipcRenderer.invoke('kokoro:stop'),
  getKokoroVoices: (baseUrl) => ipcRenderer.invoke('kokoro:voices', baseUrl),
  installKokoro: (mirror) => ipcRenderer.invoke('kokoro:install', mirror),
  cancelKokoroInstall: () => ipcRenderer.invoke('kokoro:cancel-install'),
  onKokoroInstallProgress: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { stage: string; percent: number; message: string; done: boolean; error?: string }
    ) => {
      callback(payload);
    };
    ipcRenderer.on('kokoro:install-progress', handler);
    return () => ipcRenderer.removeListener('kokoro:install-progress', handler);
  },
  getLocalVoiceStatus: (id) => ipcRenderer.invoke('local-voice:status', id),
  startLocalVoice: (id) => ipcRenderer.invoke('local-voice:start', id),
  stopLocalVoice: (id) => ipcRenderer.invoke('local-voice:stop', id),
  installLocalStt: (modelSize) => ipcRenderer.invoke('local-voice:install-stt', modelSize),
  installCosyVoice: () => ipcRenderer.invoke('local-voice:install-cosyvoice'),
  cancelLocalVoiceInstall: (id) => ipcRenderer.invoke('local-voice:cancel-install', id),
  addCosyVoiceRef: (payload) => ipcRenderer.invoke('local-voice:add-cosy-ref', payload),
  onLocalVoiceInstallProgress: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: {
        id: 'stt' | 'cosyvoice';
        stage: string;
        percent: number;
        message: string;
        done: boolean;
        error?: string;
      }
    ) => {
      callback(payload);
    };
    ipcRenderer.on('local-voice:install-progress', handler);
    return () => ipcRenderer.removeListener('local-voice:install-progress', handler);
  },
  testTrilium: (override) => ipcRenderer.invoke('trilium:test', override),
  pushAnnotationToTrilium: (bookId, annotationId) =>
    ipcRenderer.invoke('trilium:push-annotation', bookId, annotationId),
  pushQuickNoteToTrilium: (bookId, payload) =>
    ipcRenderer.invoke('trilium:push-quick-note', bookId, payload),
  exportBookNotesToTrilium: (bookId) =>
    ipcRenderer.invoke('trilium:export-book', bookId),
};

contextBridge.exposeInMainWorld('folioAPI', api);
