export type BookFormat = 'pdf' | 'epub' | 'txt' | 'md';

export type AnnotationStyle = 'highlight' | 'underline';

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple';

export type ReaderTheme = 'paper' | 'light' | 'dark';

export interface HighlightRect {
  x: number; // normalized 0..1 relative to page width
  y: number; // normalized 0..1 relative to page height
  w: number; // normalized 0..1
  h: number; // normalized 0..1
}

export interface BookLocation {
  // PDF: 1-based page number
  page?: number;
  // EPUB: CFI range or start CFI
  cfi?: string;
  // TXT / MD: character offset in raw text or heading/scroll
  offsetStart?: number;
  offsetEnd?: number;
  // Optional human-readable label (e.g., "第 12 页", "第三章")
  label?: string;
}

export interface BookRecord {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  filePath: string;
  fileSize: number;
  addedAt: string;
  lastOpenedAt: string;
  progress: number; // 0..100
  currentPage?: number;
  totalPages?: number;
  pdfZoom?: number;
  currentCfi?: string;
  scrollRatio?: number;
  triliumBookNoteId?: string;
}

export interface Annotation {
  id: string;
  bookId: string;
  text: string;
  note: string;
  aiExplanation?: string;
  style: AnnotationStyle;
  color: HighlightColor;
  location: BookLocation;
  // PDF normalized rects on the page
  rects?: HighlightRect[];
  // Context around selected text (for better AI explanations)
  context?: string;
  createdAt: string;
  updatedAt: string;
  triliumNoteId?: string;
  triliumSyncedAt?: string;
}

export interface TocItem {
  id: string;
  label: string;
  page?: number;
  href?: string;
  children?: TocItem[];
}

export type AiAgentIntensity = 'low' | 'medium' | 'high';

export interface AiSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  temperature: number;
  agentIntensity: AiAgentIntensity;
}

export interface TriliumSettings {
  enabled: boolean;
  serverUrl: string;
  token: string;
  parentNoteId: string;
  groupByBook: boolean;
  autoCreateBookNote: boolean;
  includeAiExplanation: boolean;
}

export type TtsEngine = 'system' | 'api';

export interface VoiceSettings {
  // Stage 1: Speech-to-Text (OpenAI-compatible /audio/transcriptions)
  sttReuseAiConfig: boolean;
  sttBaseUrl: string;
  sttApiKey: string;
  sttModel: string;
  sttLanguage: string;
  autoStartLocalStt: boolean;
  localSttModel: string;
  // Stage 1 & 2: Text-to-Speech
  ttsEngine: TtsEngine;
  ttsSystemVoice?: string;
  ttsReuseAiConfig: boolean;
  ttsBaseUrl: string;
  ttsApiKey: string;
  ttsModel: string;
  ttsVoice: string;
  ttsRate: number;
  autoStartKokoro: boolean;
  autoStartCosyVoice: boolean;
  // UX toggles
  autoSendAfterStt: boolean;
  autoSpeakReply: boolean;
  // Stage 3: Native Realtime Voice (OpenAI Realtime WebSocket API)
  realtimeReuseAiConfig: boolean;
  realtimeBaseUrl: string;
  realtimeApiKey: string;
  realtimeModel: string;
  realtimeVoice: string;
}

export interface AppSettings {
  ai: AiSettings;
  voice: VoiceSettings;
  trilium: TriliumSettings;
  theme: ReaderTheme;
  fontSize: number;
  defaultPdfZoom: number;
  sidebarWidth: number;
  translationTargetLang?: string;
  dataDir?: string;
}

export interface PageTranslation {
  key: string; // PDF: "p:12", EPUB: "e:<href>:p<n>", TXT/MD: "t:p<n>"
  label: string;
  page?: number;
  cfi?: string;
  href?: string;
  scrollRatio?: number;
  sourceMode: 'text' | 'image';
  translatedText: string;
  targetLang: string;
  model: string;
  updatedAt: string;
}

export interface SelectionTranslation {
  id: string;
  quote: string;
  translatedText: string;
  location?: BookLocation;
  rects?: HighlightRect[];
  context?: string;
  locationLabel?: string;
  page?: number;
  targetLang: string;
  side: 'left' | 'right';
  posX?: number;
  posY?: number;
  createdAt: string;
  isLoading?: boolean;
  error?: string;
}

export interface BookTranslations {
  pages: Record<string, PageTranslation>;
  selections: SelectionTranslation[];
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  quote?: string;
  imageDataUrl?: string;
  locationLabel?: string;
  annotationId?: string;
  sources?: string[];
  createdAt: string;
  isStreaming?: boolean;
  error?: string;
}

export interface BookIndexEntry {
  index: number; // 1-based page or chapter index
  label: string;
  text: string;
}

export interface AiStreamRequest {
  requestId: string;
  bookId: string;
  bookTitle: string;
  messages: Array<{
    role: 'user' | 'assistant' | 'system';
    content: string;
    imageDataUrl?: string;
  }>;
  selectedText?: string;
  context?: string;
  pageText?: string;
  currentPageNumber?: number;
  locationLabel?: string;
}

export interface AiStreamChunkEvent {
  requestId: string;
  delta: string;
  done: boolean;
  status?: string;
  sources?: string[];
  error?: string;
}

export interface TriliumTestResult {
  ok: boolean;
  message: string;
  appVersion?: string;
  parentNoteTitle?: string;
}

export interface TriliumPushResult {
  ok: boolean;
  noteId?: string;
  bookNoteId?: string;
  title?: string;
  error?: string;
}

export interface SelectionPayload {
  text: string;
  context?: string;
  location: BookLocation;
  rects?: HighlightRect[];
  anchorX: number;
  anchorY: number;
}

export interface RealtimeEventPayload {
  type:
    | 'status'
    | 'audio_delta'
    | 'transcript_delta'
    | 'transcript_done'
    | 'user_transcript'
    | 'speech_started'
    | 'closed'
    | 'error';
  data?: string;
  message?: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  ai: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    systemPrompt:
      '你是一位耐心的深度阅读助手。用户会选中书籍中的某段文字向你提问。请结合上下文和书籍主题，用清晰、准确的中文进行解释，必要时拆解术语、补充背景或给出通俗例子。保持回答结构清晰、重点突出。',
    temperature: 0.4,
    agentIntensity: 'medium',
  },
  voice: {
    sttReuseAiConfig: true,
    sttBaseUrl: 'https://api.openai.com/v1',
    sttApiKey: '',
    sttModel: 'gpt-4o-mini-transcribe',
    sttLanguage: 'zh',
    autoStartLocalStt: false,
    localSttModel: 'small',
    ttsEngine: 'system',
    ttsSystemVoice: '',
    ttsReuseAiConfig: true,
    ttsBaseUrl: 'https://api.openai.com/v1',
    ttsApiKey: '',
    ttsModel: 'tts-1',
    ttsVoice: 'alloy',
    ttsRate: 1.05,
    autoStartKokoro: false,
    autoStartCosyVoice: false,
    autoSendAfterStt: false,
    autoSpeakReply: false,
    realtimeReuseAiConfig: true,
    realtimeBaseUrl: 'wss://api.openai.com/v1/realtime',
    realtimeApiKey: '',
    realtimeModel: 'gpt-4o-realtime-preview',
    realtimeVoice: 'alloy',
  },
  trilium: {
    enabled: false,
    serverUrl: 'http://127.0.0.1:37840',
    token: '',
    parentNoteId: 'root',
    groupByBook: true,
    autoCreateBookNote: true,
    includeAiExplanation: true,
  },
  theme: 'paper',
  fontSize: 16,
  defaultPdfZoom: 1.0,
  sidebarWidth: 400,
  translationTargetLang: '简体中文',
};
