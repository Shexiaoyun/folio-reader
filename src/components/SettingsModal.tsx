import React, { useEffect, useState } from 'react';
import {
  BookMarked,
  CheckCircle2,
  Cpu,
  FolderOpen,
  HardDrive,
  Loader2,
  Mic,
  RotateCcw,
  Server,
  Square,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import type { AiAgentIntensity, AppSettings, TriliumTestResult, TtsEngine } from '../../shared/types';
import { TtsPlaybackQueue } from '../voice/tts-queue';
import { ModelComboBox } from './ModelComboBox';

interface SettingsModalProps {
  settings: AppSettings;
  onSave: (next: AppSettings) => Promise<void>;
  onDataDirChanged?: (newDir: string, migratedFiles: number) => void;
  onClose: () => void;
}

type SettingsTab = 'ai' | 'voice' | 'local' | 'trilium' | 'general';

const INTENSITY_OPTIONS: Array<{
  value: AiAgentIntensity;
  title: string;
  badge: string;
  desc: string;
}> = [
  {
    value: 'low',
    title: '低强度',
    badge: '省 Token',
    desc: '只将当前选中文本/截图交给 AI 解释，响应最快、Token 消耗最低。',
  },
  {
    value: 'medium',
    title: '中强度',
    badge: '整页精读',
    desc: '将当前整页 / 当前章节正文一并交给 AI，结合上下文做出更准确的解释。',
  },
  {
    value: 'high',
    title: '高强度',
    badge: 'Agent 检索',
    desc: 'AI 以 Agent 方式在全书中主动检索并阅读相关页/段落交叉印证，消耗较高 Token。',
  },
];

const STT_PRESETS = [
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini-transcribe' },
  { label: '硅基流动 (中文极佳)', baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall' },
  { label: 'Groq (超快)', baseUrl: 'https://api.groq.com/openai/v1', model: 'whisper-large-v3-turbo' },
  { label: '本地 Faster-Whisper', baseUrl: 'http://127.0.0.1:8000/v1', model: 'Systran/faster-whisper-small' },
];

const TTS_PRESETS = [
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'tts-1', voice: 'alloy' },
  { label: '硅基流动 CosyVoice', baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/CosyVoice2-0.5B', voice: 'FunAudioLLM/CosyVoice2-0.5B:alex' },
  { label: '本地 CosyVoice2', baseUrl: 'http://127.0.0.1:9880/v1', model: 'cosyvoice2', voice: '' },
  { label: '本地 Kokoro', baseUrl: 'http://127.0.0.1:8880/v1', model: 'kokoro', voice: 'zf_001' },
  { label: '本地 Edge-TTS', baseUrl: 'http://127.0.0.1:5050/v1', model: 'tts-1', voice: 'zh-CN-XiaoxiaoNeural' },
];

const FALLBACK_AI_MODELS = [
  'gpt-4o-mini',
  'gpt-4o',
  'deepseek-chat',
  'deepseek-reasoner',
  'gemini-2.5-flash',
  'qwen2.5:7b',
  'Qwen/Qwen2.5-7B-Instruct',
  'Qwen/Qwen2.5-VL-7B-Instruct',
];

const AI_PRESETS = [
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: 'Ollama 本地', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
  { label: 'LM Studio 本地', baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model' },
  { label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  onSave,
  onDataDirChanged,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>('ai');
  const [draft, setDraft] = useState<AppSettings>(() => structuredClone(settings));
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TriliumTestResult | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'saving'>('saved');
  const [openAtLogin, setOpenAtLogin] = useState(false);
  const saveTimerRef = React.useRef<number | null>(null);
  const didMountRef = React.useRef(false);
  const latestDraftRef = React.useRef(draft);
  latestDraftRef.current = draft;

  const previewQueueRef = React.useRef<TtsPlaybackQueue | null>(null);
  const [previewState, setPreviewState] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [previewMsg, setPreviewMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [storageInfo, setStorageInfo] = useState<{
    dataDir: string;
    defaultDir: string;
    isCustom: boolean;
  } | null>(null);
  const [migrateOnMove, setMigrateOnMove] = useState(true);
  const [storageMsg, setStorageMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [aiModels, setAiModels] = useState<string[]>(FALLBACK_AI_MODELS);
  const [fetchingAiModels, setFetchingAiModels] = useState(false);
  const [aiModelsMsg, setAiModelsMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [sttModels, setSttModels] = useState<string[]>([
    'gpt-4o-mini-transcribe',
    'whisper-1',
    'FunAudioLLM/SenseVoiceSmall',
    'whisper-large-v3-turbo',
  ]);
  const [fetchingSttModels, setFetchingSttModels] = useState(false);

  const [ttsModels, setTtsModels] = useState<string[]>([
    'tts-1',
    'tts-1-hd',
    'gpt-4o-mini-tts',
    'FunAudioLLM/CosyVoice2-0.5B',
    'kokoro',
    'cosyvoice2',
  ]);
  const [fetchingTtsModels, setFetchingTtsModels] = useState(false);

  const [aiOpenSignal, setAiOpenSignal] = useState(0);
  const [sttOpenSignal, setSttOpenSignal] = useState(0);
  const [ttsOpenSignal, setTtsOpenSignal] = useState(0);
  const [voiceOpenSignal, setVoiceOpenSignal] = useState(0);

  const [ttsVoices, setTtsVoices] = useState<Array<{ value: string; label: string }>>([
    { value: 'zf_001', label: '中文女声 001 (默认推荐)' },
    { value: 'zf_002', label: '中文女声 002' },
    { value: 'zm_009', label: '中文男声 009 (推荐)' },
    { value: 'af_maple', label: 'Maple (英文女声)' },
    { value: 'alloy', label: 'alloy (OpenAI)' },
  ]);

  const [kokoroStatus, setKokoroStatus] = useState<{
    installed: boolean;
    running: boolean;
    managed: boolean;
    serviceDir: string | null;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  } | null>(null);
  const [kokoroBusy, setKokoroBusy] = useState(false);

  const [sttStatus, setSttStatus] = useState<{
    installed: boolean;
    running: boolean;
    url: string;
    error?: string;
  } | null>(null);
  const [sttBusy, setSttBusy] = useState(false);

  const [cosyStatus, setCosyStatus] = useState<{
    installed: boolean;
    running: boolean;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  } | null>(null);
  const [cosyBusy, setCosyBusy] = useState(false);

  const [refVoiceName, setRefVoiceName] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('folio.cosyRefDraft') || '{}').name || '';
    } catch {
      return '';
    }
  });
  const [refVoicePrompt, setRefVoicePrompt] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('folio.cosyRefDraft') || '{}').promptText || '';
    } catch {
      return '';
    }
  });
  const [cosyRefs, setCosyRefs] = useState<
    Array<{ id: string; audioFile: string; promptText: string }>
  >([]);
  const [cosyRefEdits, setCosyRefEdits] = useState<
    Record<string, { name: string; promptText: string }>
  >({});
  const [refVoiceMsg, setRefVoiceMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [systemVoices, setSystemVoices] = useState<Array<{ name: string; lang: string }>>([]);

  useEffect(() => {
    try {
      localStorage.setItem(
        'folio.cosyRefDraft',
        JSON.stringify({ name: refVoiceName, promptText: refVoicePrompt })
      );
    } catch {
      // ignore
    }
  }, [refVoiceName, refVoicePrompt]);

  const reloadCosyRefs = React.useCallback(async () => {
    const refs = await window.folioAPI.listCosyVoiceRefs().catch(() => []);
    setCosyRefs(refs);
    const nextEdits: Record<string, { name: string; promptText: string }> = {};
    for (const r of refs) {
      nextEdits[r.id] = { name: r.id, promptText: r.promptText };
    }
    setCosyRefEdits(nextEdits);
    if (refs.length > 0 && latestDraftRef.current.voice.ttsBaseUrl.includes(':9880')) {
      setTtsVoices(
        refs.map((r) => ({
          value: r.id,
          label: `克隆音色：${r.id}${r.promptText ? '' : ' (缺参考文本)'}`,
        }))
      );
    }
  }, []);

  const hasAnyLocalService = Boolean(
    kokoroStatus?.installed || sttStatus?.installed || cosyStatus?.installed
  );
  const anyLocalRunning = Boolean(
    kokoroStatus?.running || sttStatus?.running || cosyStatus?.running
  );

  // Auto-save settings instantly whenever draft changes (debounced lightly for typing)
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    setSaveState('saving');
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      onSave(latestDraftRef.current)
        .then(() => setSaveState('saved'))
        .catch(() => setSaveState('saved'));
    }, 150);
  }, [draft, onSave]);

  const stopPreview = () => {
    previewQueueRef.current?.stop();
    previewQueueRef.current = null;
    setPreviewState('idle');
  };

  useEffect(() => {
    return () => {
      previewQueueRef.current?.stop();
      previewQueueRef.current = null;
    };
  }, []);

  const handleClose = () => {
    stopPreview();
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      onSave(latestDraftRef.current).catch(() => {});
    }
    onClose();
  };

  useEffect(() => {
    window.folioAPI.getOpenAtLogin().then(setOpenAtLogin).catch(() => {});
    window.folioAPI.getStorageInfo().then(setStorageInfo).catch(() => {});
    window.folioAPI
      .getKokoroStatus()
      .then((st) => {
        setKokoroStatus(st);
        if (st.voices.length > 0 && latestDraftRef.current.voice.ttsBaseUrl.includes(':8880')) {
          setTtsVoices(st.voices.map((v) => ({ value: v.id, label: v.name })));
        }
      })
      .catch(() => {});
    window.folioAPI.getLocalVoiceStatus('stt').then(setSttStatus).catch(() => {});
    window.folioAPI
      .getLocalVoiceStatus('cosyvoice')
      .then((st) => {
        setCosyStatus(st);
        if (st.voices.length > 0 && latestDraftRef.current.voice.ttsBaseUrl.includes(':9880')) {
          setTtsVoices(st.voices.map((v) => ({ value: v.id, label: v.name })));
        }
      })
      .catch(() => {});
    reloadCosyRefs().catch(() => {});

    const loadVoices = () => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      const list = window.speechSynthesis
        .getVoices()
        .map((v) => ({ name: v.name, lang: v.lang }))
        .sort((a, b) => {
          const az = a.lang.toLowerCase().startsWith('zh') ? 0 : 1;
          const bz = b.lang.toLowerCase().startsWith('zh') ? 0 : 1;
          return az - bz || a.name.localeCompare(b.name);
        });
      setSystemVoices(list);
    };
    loadVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
      return () => {
        window.speechSynthesis.removeEventListener?.('voiceschanged', loadVoices);
      };
    }
  }, []);

  const formatPreviewError = (err: Error, voice: AppSettings['voice']): string => {
    const raw = err.message || String(err);
    const baseUrl = voice.ttsReuseAiConfig ? latestDraftRef.current.ai.baseUrl : voice.ttsBaseUrl;
    if (raw.includes('fetch failed') || raw.includes('ECONNREFUSED')) {
      if (baseUrl.includes(':9880')) {
        return '无法连接本地 CosyVoice2 (127.0.0.1:9880)，请前往左侧「本地服务」启动。';
      }
      if (baseUrl.includes(':8880')) {
        return '无法连接本地 Kokoro (127.0.0.1:8880)，请前往左侧「本地服务」启动。';
      }
      return `无法连接 TTS 接口（${baseUrl || '未填写'}）：${raw}`;
    }
    if (baseUrl.includes(':8880') && /cosy/i.test(voice.ttsModel)) {
      return `${raw}（检测到地址为 Kokoro 端口 8880，但模型为 CosyVoice2，请点击预设「本地 CosyVoice2」切换）`;
    }
    return raw;
  };

  const handlePreviewVoice = async () => {
    if (previewState !== 'idle') {
      stopPreview();
      setPreviewMsg(null);
      return;
    }

    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const current = latestDraftRef.current;
    try {
      await onSave(current);
      setSaveState('saved');
    } catch {
      // let IPC report any failure
    }

    const voice = current.voice;
    const activeLabel =
      voice.ttsEngine === 'system'
        ? voice.ttsSystemVoice || '系统默认中文音色'
        : voice.ttsVoice || '(未填写音色)';
    const effectiveBaseUrl = voice.ttsReuseAiConfig ? current.ai.baseUrl : voice.ttsBaseUrl;

    setPreviewState('loading');
    setPreviewMsg({
      ok: true,
      text:
        voice.ttsEngine === 'api' && effectiveBaseUrl.includes(':9880')
          ? `正在使用「${activeLabel}」合成（首次加载 CosyVoice2 模型可能需 10~28 秒）…`
          : `正在使用「${activeLabel}」合成语音…`,
    });

    const q = new TtsPlaybackQueue(
      () => latestDraftRef.current.voice,
      (speakingId) => {
        if (speakingId === null) setPreviewState('idle');
      },
      {
        allowSystemFallback: false,
        onPlaying: () => {
          setPreviewState('playing');
          setPreviewMsg({ ok: true, text: `正在试听（音色：${activeLabel}）` });
        },
        onError: (err) => {
          setPreviewState('idle');
          setPreviewMsg({ ok: false, text: formatPreviewError(err, latestDraftRef.current.voice) });
        },
      }
    );
    previewQueueRef.current = q;
    q.speakImmediate('你好，我是 Folio Reader 的语音伴读助手，很高兴和你一起读书。', 'preview');
  };

  const handleFetchAiModels = async () => {
    setFetchingAiModels(true);
    setAiModelsMsg(null);
    try {
      const res = await window.folioAPI.listAiModels({
        baseUrl: draft.ai.baseUrl,
        apiKey: draft.ai.apiKey,
      });
      if (res.ok && res.models.length > 0) {
        setAiModels(res.models);
        setAiOpenSignal((s) => s + 1);
        setAiModelsMsg({ ok: true, text: `已实时获取 ${res.models.length} 个模型` });
      } else {
        setAiModels(FALLBACK_AI_MODELS);
        setAiOpenSignal((s) => s + 1);
        setAiModelsMsg({
          ok: false,
          text: `${res.error || '无法获取'}，已展开常用模型预设`,
        });
      }
    } finally {
      setFetchingAiModels(false);
    }
  };

  const handleFetchSttModels = async () => {
    setFetchingSttModels(true);
    try {
      const baseUrl = draft.voice.sttReuseAiConfig ? draft.ai.baseUrl : draft.voice.sttBaseUrl;
      const apiKey = draft.voice.sttReuseAiConfig ? draft.ai.apiKey : draft.voice.sttApiKey;
      const res = await window.folioAPI.listAiModels({ baseUrl, apiKey });
      if (res.ok && res.models.length > 0) setSttModels(res.models);
      setSttOpenSignal((s) => s + 1);
    } finally {
      setFetchingSttModels(false);
    }
  };

  const handleFetchTtsModels = async () => {
    setFetchingTtsModels(true);
    try {
      const baseUrl = draft.voice.ttsReuseAiConfig ? draft.ai.baseUrl : draft.voice.ttsBaseUrl;
      const apiKey = draft.voice.ttsReuseAiConfig ? draft.ai.apiKey : draft.voice.ttsApiKey;
      const res = await window.folioAPI.listAiModels({ baseUrl, apiKey });
      if (res.ok && res.models.length > 0) setTtsModels(res.models);
      setTtsOpenSignal((s) => s + 1);
    } finally {
      setFetchingTtsModels(false);
    }
  };

  const handleFetchTtsVoices = async () => {
    const baseUrl = draft.voice.ttsReuseAiConfig ? draft.ai.baseUrl : draft.voice.ttsBaseUrl;
    const list = await window.folioAPI.getKokoroVoices(baseUrl).catch(() => []);
    if (list.length > 0) {
      setTtsVoices(list.map((v) => ({ value: v.id, label: v.name })));
    }
    setVoiceOpenSignal((s) => s + 1);
  };

  const handleToggleKokoro = async () => {
    if (!kokoroStatus?.installed) return;
    setKokoroBusy(true);
    try {
      const next = kokoroStatus.running
        ? await window.folioAPI.stopKokoro()
        : await window.folioAPI.startKokoro();
      setKokoroStatus(next);
      if (next.voices.length > 0 && latestDraftRef.current.voice.ttsBaseUrl.includes(':8880')) {
        setTtsVoices(next.voices.map((v) => ({ value: v.id, label: v.name })));
      }
    } finally {
      setKokoroBusy(false);
    }
  };

  const handleToggleLocalStt = async () => {
    if (!sttStatus?.installed) return;
    setSttBusy(true);
    try {
      const next = sttStatus.running
        ? await window.folioAPI.stopLocalVoice('stt')
        : await window.folioAPI.startLocalVoice('stt');
      setSttStatus(next);
    } finally {
      setSttBusy(false);
    }
  };

  const handleToggleCosy = async () => {
    if (!cosyStatus?.installed) return;
    setCosyBusy(true);
    try {
      const next = cosyStatus.running
        ? await window.folioAPI.stopLocalVoice('cosyvoice')
        : await window.folioAPI.startLocalVoice('cosyvoice');
      setCosyStatus(next);
      if (next.voices.length > 0 && latestDraftRef.current.voice.ttsBaseUrl.includes(':9880')) {
        setTtsVoices(next.voices.map((v) => ({ value: v.id, label: v.name })));
      }
    } finally {
      setCosyBusy(false);
    }
  };

  const handleAddCosyRef = async () => {
    setRefVoiceMsg(null);
    const res = await window.folioAPI.addCosyVoiceRef({
      name: refVoiceName,
      promptText: refVoicePrompt,
    });
    if (res.ok && res.voiceId) {
      setRefVoiceName('');
      setRefVoicePrompt('');
      try {
        localStorage.removeItem('folio.cosyRefDraft');
      } catch {
        // ignore
      }
      setRefVoiceMsg({
        ok: true,
        text: `已保存参考音色「${res.voiceId}」，并已将 TTS 切换到本地 CosyVoice2`,
      });
      setDraft((d) => ({
        ...d,
        voice: {
          ...d.voice,
          ttsEngine: 'api',
          ttsReuseAiConfig: false,
          ttsBaseUrl: cosyStatus?.url || 'http://127.0.0.1:9880/v1',
          ttsModel: 'cosyvoice2',
          ttsVoice: res.voiceId!,
        },
      }));
      await reloadCosyRefs();
      const refreshed = await window.folioAPI.getLocalVoiceStatus('cosyvoice').catch(() => null);
      if (refreshed) setCosyStatus(refreshed);
    } else if (res.error) {
      setRefVoiceMsg({ ok: false, text: res.error });
    }
  };

  const handleSaveCosyRef = async (voiceId: string) => {
    const edit = cosyRefEdits[voiceId];
    if (!edit) return;
    setRefVoiceMsg(null);
    const res = await window.folioAPI.updateCosyVoiceRef({
      voiceId,
      newName: edit.name,
      promptText: edit.promptText,
    });
    if (res.ok && res.voiceId) {
      if (latestDraftRef.current.voice.ttsVoice === voiceId && res.voiceId !== voiceId) {
        setDraft((d) => ({ ...d, voice: { ...d.voice, ttsVoice: res.voiceId! } }));
      }
      setRefVoiceMsg({ ok: true, text: `已保存音色「${res.voiceId}」的修改` });
      await reloadCosyRefs();
      const refreshed = await window.folioAPI.getLocalVoiceStatus('cosyvoice').catch(() => null);
      if (refreshed) setCosyStatus(refreshed);
    } else {
      setRefVoiceMsg({ ok: false, text: res.error || '保存失败' });
    }
  };

  const handleReplaceCosyAudio = async (voiceId: string) => {
    setRefVoiceMsg(null);
    const res = await window.folioAPI.replaceCosyVoiceAudio(voiceId);
    if (res.ok && res.audioFile) {
      setRefVoiceMsg({ ok: true, text: `已更换「${voiceId}」的参考音频为 ${res.audioFile}` });
      await reloadCosyRefs();
    } else if (res.error) {
      setRefVoiceMsg({ ok: false, text: res.error });
    }
  };

  const handleDeleteCosyRef = async (voiceId: string) => {
    setRefVoiceMsg(null);
    const res = await window.folioAPI.deleteCosyVoiceRef(voiceId);
    if (res.ok) {
      setRefVoiceMsg({ ok: true, text: `已删除参考音色「${voiceId}」` });
      await reloadCosyRefs();
      const refreshed = await window.folioAPI.getLocalVoiceStatus('cosyvoice').catch(() => null);
      if (refreshed) setCosyStatus(refreshed);
    } else {
      setRefVoiceMsg({ ok: false, text: res.error || '删除失败' });
    }
  };

  const handleChooseDataDir = async () => {
    const picked = await window.folioAPI.chooseStorageDir();
    if (!picked) return;
    setStorageMsg(null);
    try {
      const res = await window.folioAPI.setStorageDir(picked, migrateOnMove);
      setStorageInfo((prev) => ({
        dataDir: res.dataDir,
        defaultDir: prev?.defaultDir ?? res.dataDir,
        isCustom: res.isCustom,
      }));
      setDraft((d) => ({ ...d, dataDir: res.isCustom ? res.dataDir : undefined }));
      setStorageMsg({
        ok: true,
        text: migrateOnMove
          ? `已切换存储目录并迁移 ${res.migratedFiles} 个文件`
          : '已切换存储目录',
      });
      onDataDirChanged?.(res.dataDir, res.migratedFiles);
    } catch (err) {
      setStorageMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleResetDataDir = async () => {
    setStorageMsg(null);
    try {
      const res = await window.folioAPI.setStorageDir(null, migrateOnMove);
      setStorageInfo((prev) => ({
        dataDir: res.dataDir,
        defaultDir: prev?.defaultDir ?? res.dataDir,
        isCustom: false,
      }));
      setDraft((d) => ({ ...d, dataDir: undefined }));
      setStorageMsg({
        ok: true,
        text: migrateOnMove
          ? `已恢复默认目录并迁移 ${res.migratedFiles} 个文件`
          : '已恢复默认目录',
      });
      onDataDirChanged?.(res.dataDir, res.migratedFiles);
    } catch (err) {
      setStorageMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleTestTrilium = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await window.folioAPI.testTrilium(draft.trilium);
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const navItems: Array<{
    id: SettingsTab;
    label: string;
    icon: React.ReactNode;
    badge?: boolean;
  }> = [
    { id: 'ai', label: 'AI 模型', icon: <Cpu size={15} /> },
    { id: 'voice', label: '语音交流', icon: <Mic size={15} /> },
    ...(hasAnyLocalService
      ? [{ id: 'local' as const, label: '本地服务', icon: <Server size={15} />, badge: anyLocalRunning }]
      : []),
    { id: 'trilium', label: 'Trilium', icon: <BookMarked size={15} /> },
    { id: 'general', label: '存储与启动', icon: <HardDrive size={15} /> },
  ];

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div className="modal settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>设置</h3>
          <button className="btn btn-ghost btn-icon" onClick={handleClose}>
            <X size={16} />
          </button>
        </div>

        <div className="settings-layout">
          <nav className="settings-nav" aria-label="设置分类">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-item ${activeTab === item.id ? 'active' : ''}`}
                onClick={() => setActiveTab(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
                {item.badge && <span className="settings-nav-badge" title="有本地服务运行中" />}
              </button>
            ))}
          </nav>

          <div className="settings-content">
            {/* AI Tab */}
            {activeTab === 'ai' && (
              <section className="form-section">
                <h4 className="form-section-title">
                  <span>AI 阅读解释模型（OpenAI 兼容接口）</span>
                </h4>

                <div className="preset-row">
                  {AI_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      className="preset-pill"
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          ai: { ...d.ai, baseUrl: p.baseUrl, model: p.model },
                        }))
                      }
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <div className="form-field">
                  <label className="form-label">接口地址（Base URL）</label>
                  <input
                    className="input"
                    placeholder="https://api.openai.com/v1"
                    value={draft.ai.baseUrl}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, ai: { ...d.ai, baseUrl: e.target.value } }))
                    }
                  />
                </div>

                <div className="form-row">
                  <div className="form-field">
                    <label
                      className="form-label"
                      style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                    >
                      <span>模型名称（Model）</span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                        disabled={fetchingAiModels}
                        onClick={handleFetchAiModels}
                      >
                        {fetchingAiModels && <Loader2 size={11} className="spin" />}
                        拉取模型
                      </button>
                    </label>
                    <ModelComboBox
                      value={draft.ai.model}
                      options={aiModels}
                      placeholder="gpt-4o-mini / deepseek-chat"
                      openSignal={aiOpenSignal}
                      onChange={(nextModel) =>
                        setDraft((d) => ({ ...d, ai: { ...d.ai, model: nextModel } }))
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">温度（Temperature）</label>
                    <input
                      className="input"
                      type="number"
                      step="0.1"
                      min="0"
                      max="2"
                      value={draft.ai.temperature}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          ai: { ...d.ai, temperature: parseFloat(e.target.value) || 0 },
                        }))
                      }
                    />
                  </div>
                </div>
                {aiModelsMsg && (
                  <span
                    className="form-hint"
                    style={{ color: aiModelsMsg.ok ? 'var(--success)' : 'var(--danger)' }}
                  >
                    {aiModelsMsg.text}
                  </span>
                )}

                <div className="form-field">
                  <label className="form-label">API Key（本地 Ollama / LM Studio 可留空）</label>
                  <input
                    className="input"
                    type="password"
                    placeholder="sk-..."
                    value={draft.ai.apiKey}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, ai: { ...d.ai, apiKey: e.target.value } }))
                    }
                  />
                  <span className="form-hint">
                    API Key 仅保存在本机用户目录的 settings.json 中，请求由主进程直连发出。
                  </span>
                </div>

                <div className="form-field">
                  <label className="form-label">AI Agent 强度（上下文与检索深度）</label>
                  <div className="intensity-grid">
                    {INTENSITY_OPTIONS.map((opt) => {
                      const selected = (draft.ai.agentIntensity ?? 'medium') === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          className={`intensity-card ${selected ? 'selected' : ''}`}
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              ai: { ...d.ai, agentIntensity: opt.value },
                            }))
                          }
                        >
                          <div className="intensity-card-top">
                            <span className="intensity-title">{opt.title}</span>
                            <span className="intensity-badge">{opt.badge}</span>
                          </div>
                          <span className="intensity-desc">{opt.desc}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="form-field">
                  <label className="form-label">系统提示词（System Prompt）</label>
                  <textarea
                    className="textarea"
                    rows={3}
                    value={draft.ai.systemPrompt}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, ai: { ...d.ai, systemPrompt: e.target.value } }))
                    }
                  />
                </div>

                <div className="form-field">
                  <label className="form-label">默认翻译目标语言</label>
                  <select
                    className="select"
                    value={draft.translationTargetLang ?? '简体中文'}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, translationTargetLang: e.target.value }))
                    }
                  >
                    <option value="简体中文">简体中文</option>
                    <option value="繁體中文">繁體中文</option>
                    <option value="English">English</option>
                    <option value="日本語">日本語</option>
                    <option value="한국어">한국어</option>
                    <option value="Français">Français</option>
                    <option value="Deutsch">Deutsch</option>
                  </select>
                </div>
              </section>
            )}

            {/* Voice Tab — clean API configuration only (no embedded local service boxes) */}
            {activeTab === 'voice' && (
              <>
                {/* TTS */}
                <section className="form-section">
                  <h4 className="form-section-title">
                    <span>语音朗读（TTS）</span>
                    <button
                      className="btn btn-sm"
                      type="button"
                      onClick={handlePreviewVoice}
                    >
                      {previewState === 'loading' ? (
                        <Loader2 size={13} className="spin" />
                      ) : previewState === 'playing' ? (
                        <Square size={12} />
                      ) : (
                        <Volume2 size={13} />
                      )}
                      {previewState === 'loading'
                        ? '合成中…'
                        : previewState === 'playing'
                        ? '停止试听'
                        : '试听朗读'}
                    </button>
                  </h4>

                  {previewMsg && (
                    <div
                      style={{
                        fontSize: 12,
                        color: previewMsg.ok ? 'var(--text-muted)' : 'var(--danger)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      {!previewMsg.ok && <XCircle size={14} />}
                      <span>{previewMsg.text}</span>
                    </div>
                  )}

                  <div className="form-row">
                    <div className="form-field">
                      <label className="form-label">朗读引擎</label>
                      <select
                        className="select"
                        value={draft.voice.ttsEngine}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, ttsEngine: e.target.value as TtsEngine },
                          }))
                        }
                      >
                        <option value="system">系统离线语音（免费 · 零延迟）</option>
                        <option value="api">OpenAI 兼容 API（/audio/speech）</option>
                      </select>
                    </div>
                    <div className="form-field">
                      <label className="form-label">语速（{draft.voice.ttsRate.toFixed(2)}x）</label>
                      <input
                        type="range"
                        min="0.6"
                        max="1.8"
                        step="0.05"
                        value={draft.voice.ttsRate}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, ttsRate: parseFloat(e.target.value) || 1.0 },
                          }))
                        }
                      />
                    </div>
                  </div>

                  {draft.voice.ttsEngine === 'system' ? (
                    <div className="form-field">
                      <label className="form-label">系统已安装音色</label>
                      <select
                        className="select"
                        value={draft.voice.ttsSystemVoice ?? ''}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, ttsSystemVoice: e.target.value },
                          }))
                        }
                      >
                        <option value="">自动选择中文音色（默认）</option>
                        {systemVoices.map((v) => (
                          <option key={`${v.name}-${v.lang}`} value={v.name}>
                            {v.name} ({v.lang})
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <>
                      <div className="preset-row">
                        {TTS_PRESETS.map((p) => (
                          <button
                            key={p.label}
                            type="button"
                            className="preset-pill"
                            onClick={() =>
                              setDraft((d) => ({
                                ...d,
                                voice: {
                                  ...d.voice,
                                  ttsReuseAiConfig: false,
                                  ttsBaseUrl: p.baseUrl,
                                  ttsModel: p.model,
                                  ttsVoice: p.voice,
                                },
                              }))
                            }
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>

                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={draft.voice.ttsReuseAiConfig}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              voice: { ...d.voice, ttsReuseAiConfig: e.target.checked },
                            }))
                          }
                        />
                        复用「AI 模型」中的接口地址与 API Key
                      </label>

                      <div className="form-row">
                        <div className="form-field">
                          <label className="form-label">TTS Base URL</label>
                          <input
                            className="input"
                            placeholder="https://api.openai.com/v1"
                            disabled={draft.voice.ttsReuseAiConfig}
                            value={draft.voice.ttsReuseAiConfig ? draft.ai.baseUrl : draft.voice.ttsBaseUrl}
                            onChange={(e) =>
                              setDraft((d) => ({
                                ...d,
                                voice: { ...d.voice, ttsBaseUrl: e.target.value },
                              }))
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label className="form-label">TTS API Key</label>
                          <input
                            className="input"
                            type="password"
                            placeholder={draft.voice.ttsReuseAiConfig ? '已复用 AI API Key' : '可选'}
                            disabled={draft.voice.ttsReuseAiConfig}
                            value={draft.voice.ttsReuseAiConfig ? draft.ai.apiKey : draft.voice.ttsApiKey}
                            onChange={(e) =>
                              setDraft((d) => ({
                                ...d,
                                voice: { ...d.voice, ttsApiKey: e.target.value },
                              }))
                            }
                          />
                        </div>
                      </div>

                      <div className="form-row">
                        <div className="form-field">
                          <label
                            className="form-label"
                            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                          >
                            <span>TTS 模型</span>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ height: 20, padding: '0 6px', fontSize: 11 }}
                              disabled={fetchingTtsModels}
                              onClick={handleFetchTtsModels}
                            >
                              拉取
                            </button>
                          </label>
                          <ModelComboBox
                            value={draft.voice.ttsModel}
                            options={ttsModels}
                            placeholder="tts-1 / cosyvoice2 / kokoro"
                            openSignal={ttsOpenSignal}
                            onChange={(nextModel) =>
                              setDraft((d) => ({
                                ...d,
                                voice: { ...d.voice, ttsModel: nextModel },
                              }))
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label
                            className="form-label"
                            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                          >
                            <span>音色（Voice）</span>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ height: 20, padding: '0 6px', fontSize: 11 }}
                              onClick={handleFetchTtsVoices}
                            >
                              拉取音色
                            </button>
                          </label>
                          <ModelComboBox
                            value={draft.voice.ttsVoice}
                            options={ttsVoices}
                            placeholder="zf_001 / 自定义音色名"
                            openSignal={voiceOpenSignal}
                            onChange={(nextVoice) =>
                              setDraft((d) => ({
                                ...d,
                                voice: { ...d.voice, ttsVoice: nextVoice },
                              }))
                            }
                          />
                        </div>
                      </div>
                    </>
                  )}
                </section>

                {/* STT */}
                <section className="form-section">
                  <h4 className="form-section-title">
                    <span>语音识别（STT · /audio/transcriptions）</span>
                  </h4>

                  <div className="preset-row">
                    {STT_PRESETS.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        className="preset-pill"
                        onClick={() =>
                          setDraft((d) => ({
                            ...d,
                            voice: {
                              ...d.voice,
                              sttReuseAiConfig: false,
                              sttBaseUrl: p.baseUrl,
                              sttModel: p.model,
                            },
                          }))
                        }
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={draft.voice.sttReuseAiConfig}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          voice: { ...d.voice, sttReuseAiConfig: e.target.checked },
                        }))
                      }
                    />
                    复用「AI 模型」中的接口地址与 API Key
                  </label>

                  <div className="form-row">
                    <div className="form-field">
                      <label className="form-label">STT Base URL</label>
                      <input
                        className="input"
                        placeholder="https://api.openai.com/v1"
                        disabled={draft.voice.sttReuseAiConfig}
                        value={draft.voice.sttReuseAiConfig ? draft.ai.baseUrl : draft.voice.sttBaseUrl}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, sttBaseUrl: e.target.value },
                          }))
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">STT API Key</label>
                      <input
                        className="input"
                        type="password"
                        placeholder={draft.voice.sttReuseAiConfig ? '已复用 AI API Key' : '可选'}
                        disabled={draft.voice.sttReuseAiConfig}
                        value={draft.voice.sttReuseAiConfig ? draft.ai.apiKey : draft.voice.sttApiKey}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, sttApiKey: e.target.value },
                          }))
                        }
                      />
                    </div>
                  </div>

                  <div className="form-row">
                    <div className="form-field">
                      <label
                        className="form-label"
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                      >
                        <span>STT 模型</span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ height: 20, padding: '0 6px', fontSize: 11 }}
                          disabled={fetchingSttModels}
                          onClick={handleFetchSttModels}
                        >
                          拉取
                        </button>
                      </label>
                      <ModelComboBox
                        value={draft.voice.sttModel}
                        options={sttModels}
                        placeholder="gpt-4o-mini-transcribe / whisper-1"
                        openSignal={sttOpenSignal}
                        onChange={(nextModel) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, sttModel: nextModel },
                          }))
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">识别语言</label>
                      <input
                        className="input"
                        placeholder="zh（留空自动检测）"
                        value={draft.voice.sttLanguage}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, sttLanguage: e.target.value },
                          }))
                        }
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={draft.voice.autoSendAfterStt}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, autoSendAfterStt: e.target.checked },
                          }))
                        }
                      />
                      识别完成后自动发送提问
                    </label>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={draft.voice.autoSpeakReply}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, autoSpeakReply: e.target.checked },
                          }))
                        }
                      />
                      AI 回复时自动分句朗读
                    </label>
                  </div>
                </section>

                {/* Realtime */}
                <section className="form-section">
                  <h4 className="form-section-title">
                    <span>原生实时语音（OpenAI Realtime WebSocket）</span>
                  </h4>

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={draft.voice.realtimeReuseAiConfig}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          voice: { ...d.voice, realtimeReuseAiConfig: e.target.checked },
                        }))
                      }
                    />
                    复用「AI 模型」中的接口地址与 API Key
                  </label>

                  <div className="form-row">
                    <div className="form-field">
                      <label className="form-label">Realtime WS URL</label>
                      <input
                        className="input"
                        placeholder="wss://api.openai.com/v1/realtime"
                        disabled={draft.voice.realtimeReuseAiConfig}
                        value={
                          draft.voice.realtimeReuseAiConfig
                            ? draft.ai.baseUrl
                            : draft.voice.realtimeBaseUrl
                        }
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, realtimeBaseUrl: e.target.value },
                          }))
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">Realtime API Key</label>
                      <input
                        className="input"
                        type="password"
                        placeholder={draft.voice.realtimeReuseAiConfig ? '已复用 AI API Key' : '可选'}
                        disabled={draft.voice.realtimeReuseAiConfig}
                        value={
                          draft.voice.realtimeReuseAiConfig
                            ? draft.ai.apiKey
                            : draft.voice.realtimeApiKey
                        }
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, realtimeApiKey: e.target.value },
                          }))
                        }
                      />
                    </div>
                  </div>

                  <div className="form-row">
                    <div className="form-field">
                      <label className="form-label">Realtime 模型</label>
                      <input
                        className="input"
                        placeholder="gpt-4o-realtime-preview"
                        value={draft.voice.realtimeModel}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, realtimeModel: e.target.value },
                          }))
                        }
                      />
                    </div>
                    <div className="form-field">
                      <label className="form-label">Realtime 音色</label>
                      <input
                        className="input"
                        placeholder="alloy / echo / sage"
                        value={draft.voice.realtimeVoice}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, realtimeVoice: e.target.value },
                          }))
                        }
                      />
                    </div>
                  </div>
                </section>
              </>
            )}

            {/* Local Services Tab — isolated from TTS/STT API forms */}
            {activeTab === 'local' && hasAnyLocalService && (
              <>
                <span className="form-hint">
                  以下为本机检测到的可选语音服务，Folio 仅通过 HTTP 与它们通信，并支持按需自动拉起。
                </span>

                {cosyStatus?.installed && (
                  <section className="form-section">
                    <h4 className="form-section-title">
                      <span>
                        <span className={`status-dot ${cosyStatus.running ? 'ok' : ''}`} />
                        CosyVoice2 声音克隆（127.0.0.1:9880）
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setDraft((d) => ({
                              ...d,
                              voice: {
                                ...d.voice,
                                ttsEngine: 'api',
                                ttsReuseAiConfig: false,
                                ttsBaseUrl: cosyStatus.url,
                                ttsModel: 'cosyvoice2',
                                ttsVoice:
                                  cosyRefs.some((r) => r.id === d.voice.ttsVoice)
                                    ? d.voice.ttsVoice
                                    : cosyRefs[0]?.id || cosyStatus.voices[0]?.id || '',
                              },
                            }));
                            setActiveTab('voice');
                          }}
                        >
                          设为当前 TTS
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={cosyBusy}
                          onClick={handleToggleCosy}
                        >
                          {cosyBusy && <Loader2 size={12} className="spin" />}
                          {cosyStatus.running ? '停止' : '启动'}
                        </button>
                      </div>
                    </h4>
                    <span className="form-hint">
                      {cosyStatus.running
                        ? `运行中，已检测到 ${cosyRefs.length} 个参考音色。`
                        : `已安装，未启动（本地已保存 ${cosyRefs.length} 个参考音色）。`}
                    </span>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={draft.voice.autoStartCosyVoice}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, autoStartCosyVoice: e.target.checked },
                          }))
                        }
                      />
                      启动 Folio 时自动拉起 CosyVoice2
                    </label>

                    {/* Saved reference voices (always persisted on disk in services/cosyvoice/voices/) */}
                    {cosyRefs.length > 0 && (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                          paddingTop: 8,
                          borderTop: '1px dashed var(--border)',
                        }}
                      >
                        <span className="form-label">已保存的参考音色（修改后点「保存」立即写入本地）</span>
                        {cosyRefs.map((item) => {
                          const edit = cosyRefEdits[item.id] ?? {
                            name: item.id,
                            promptText: item.promptText,
                          };
                          const isCurrent =
                            draft.voice.ttsEngine === 'api' &&
                            draft.voice.ttsBaseUrl.includes(':9880') &&
                            draft.voice.ttsVoice === item.id;
                          const isDirty =
                            edit.name.trim() !== item.id ||
                            edit.promptText.trim() !== item.promptText.trim();
                          return (
                            <div key={item.id} className="kokoro-status-box" style={{ gap: 8 }}>
                              <div className="form-row">
                                <input
                                  className="input"
                                  placeholder="音色名称"
                                  value={edit.name}
                                  onChange={(e) =>
                                    setCosyRefEdits((prev) => ({
                                      ...prev,
                                      [item.id]: { ...edit, name: e.target.value },
                                    }))
                                  }
                                />
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                  <span
                                    className="form-hint"
                                    style={{
                                      flex: 1,
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                    }}
                                    title={item.audioFile}
                                  >
                                    {item.audioFile}
                                  </span>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => handleReplaceCosyAudio(item.id)}
                                  >
                                    更换音频
                                  </button>
                                </div>
                              </div>
                              <input
                                className="input"
                                placeholder="参考音频对应的准确文字"
                                value={edit.promptText}
                                onChange={(e) =>
                                  setCosyRefEdits((prev) => ({
                                    ...prev,
                                    [item.id]: { ...edit, promptText: e.target.value },
                                  }))
                                }
                              />
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                                <span className="form-hint">
                                  {isCurrent ? '当前正在使用该音色' : ''}
                                </span>
                                <div style={{ display: 'flex', gap: 6 }}>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    disabled={!isDirty}
                                    onClick={() => handleSaveCosyRef(item.id)}
                                  >
                                    保存
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => {
                                      setDraft((d) => ({
                                        ...d,
                                        voice: {
                                          ...d.voice,
                                          ttsEngine: 'api',
                                          ttsReuseAiConfig: false,
                                          ttsBaseUrl: cosyStatus.url,
                                          ttsModel: 'cosyvoice2',
                                          ttsVoice: item.id,
                                        },
                                      }));
                                      setRefVoiceMsg({ ok: true, text: `已设为当前 TTS 音色：${item.id}` });
                                    }}
                                  >
                                    {isCurrent ? '当前音色' : '使用'}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    style={{ color: 'var(--danger)' }}
                                    onClick={() => handleDeleteCosyRef(item.id)}
                                  >
                                    删除
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        paddingTop: 8,
                        borderTop: '1px dashed var(--border)',
                      }}
                    >
                      <span className="form-label">新增参考音色（草稿自动暂存；选完音频后永久保存到本地）</span>
                      <div className="form-row">
                        <input
                          className="input"
                          placeholder="音色名称"
                          value={refVoiceName}
                          onChange={(e) => setRefVoiceName(e.target.value)}
                        />
                        <button type="button" className="btn btn-sm" onClick={handleAddCosyRef}>
                          选择音频并保存…
                        </button>
                      </div>
                      <input
                        className="input"
                        placeholder="参考音频对应的准确文字（可选，填写后克隆效果更好）"
                        value={refVoicePrompt}
                        onChange={(e) => setRefVoicePrompt(e.target.value)}
                      />
                      {refVoiceMsg && (
                        <span
                          className="form-hint"
                          style={{ color: refVoiceMsg.ok ? 'var(--success)' : 'var(--danger)' }}
                        >
                          {refVoiceMsg.text}
                        </span>
                      )}
                    </div>
                    {cosyStatus.error && (
                      <span className="form-hint" style={{ color: 'var(--danger)' }}>
                        {cosyStatus.error}
                      </span>
                    )}
                  </section>
                )}

                {kokoroStatus?.installed && (
                  <section className="form-section">
                    <h4 className="form-section-title">
                      <span>
                        <span className={`status-dot ${kokoroStatus.running ? 'ok' : ''}`} />
                        Kokoro TTS（127.0.0.1:8880）
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setDraft((d) => ({
                              ...d,
                              voice: {
                                ...d.voice,
                                ttsEngine: 'api',
                                ttsReuseAiConfig: false,
                                ttsBaseUrl: kokoroStatus.url,
                                ttsModel: 'kokoro',
                                ttsVoice: 'zf_001',
                              },
                            }));
                            setActiveTab('voice');
                          }}
                        >
                          设为当前 TTS
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={kokoroBusy}
                          onClick={handleToggleKokoro}
                        >
                          {kokoroBusy && <Loader2 size={12} className="spin" />}
                          {kokoroStatus.running ? '停止' : '启动'}
                        </button>
                      </div>
                    </h4>
                    <span className="form-hint">
                      {kokoroStatus.running
                        ? `运行中（${kokoroStatus.voices.length} 个音色）。`
                        : '已安装，未启动。'}
                    </span>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={draft.voice.autoStartKokoro}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, autoStartKokoro: e.target.checked },
                          }))
                        }
                      />
                      启动 Folio 时自动拉起 Kokoro
                    </label>
                    {kokoroStatus.error && (
                      <span className="form-hint" style={{ color: 'var(--danger)' }}>
                        {kokoroStatus.error}
                      </span>
                    )}
                  </section>
                )}

                {sttStatus?.installed && (
                  <section className="form-section">
                    <h4 className="form-section-title">
                      <span>
                        <span className={`status-dot ${sttStatus.running ? 'ok' : ''}`} />
                        Faster-Whisper STT（127.0.0.1:8000）
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setDraft((d) => ({
                              ...d,
                              voice: {
                                ...d.voice,
                                sttReuseAiConfig: false,
                                sttBaseUrl: sttStatus.url,
                                sttModel: 'Systran/faster-whisper-small',
                              },
                            }));
                            setActiveTab('voice');
                          }}
                        >
                          设为当前 STT
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={sttBusy}
                          onClick={handleToggleLocalStt}
                        >
                          {sttBusy && <Loader2 size={12} className="spin" />}
                          {sttStatus.running ? '停止' : '启动'}
                        </button>
                      </div>
                    </h4>
                    <span className="form-hint">
                      {sttStatus.running ? '运行中。' : '已安装，未启动。'}
                    </span>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={draft.voice.autoStartLocalStt}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, autoStartLocalStt: e.target.checked },
                          }))
                        }
                      />
                      启动 Folio 时自动拉起 Faster-Whisper
                    </label>
                    {sttStatus.error && (
                      <span className="form-hint" style={{ color: 'var(--danger)' }}>
                        {sttStatus.error}
                      </span>
                    )}
                  </section>
                )}
              </>
            )}

            {/* Trilium Tab */}
            {activeTab === 'trilium' && (
              <section className="form-section">
                <h4 className="form-section-title">
                  <span>Trilium Notes / TriliumNext 集成（ETAPI）</span>
                  <button
                    className="btn btn-sm"
                    onClick={handleTestTrilium}
                    disabled={testing}
                  >
                    {testing && <Loader2 size={13} className="spin" />}
                    测试连接
                  </button>
                </h4>

                <div className="form-row">
                  <div className="form-field">
                    <label className="form-label">服务地址（Server URL）</label>
                    <input
                      className="input"
                      placeholder="http://127.0.0.1:37840"
                      value={draft.trilium.serverUrl}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          trilium: { ...d.trilium, serverUrl: e.target.value },
                        }))
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">父笔记 ID（默认 root）</label>
                    <input
                      className="input"
                      placeholder="root"
                      value={draft.trilium.parentNoteId}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          trilium: { ...d.trilium, parentNoteId: e.target.value },
                        }))
                      }
                    />
                  </div>
                </div>

                <div className="form-field">
                  <label className="form-label">ETAPI Token</label>
                  <input
                    className="input"
                    type="password"
                    placeholder="在 Trilium 中打开 选项 → ETAPI 创建令牌"
                    value={draft.trilium.token}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        trilium: { ...d.trilium, token: e.target.value },
                      }))
                    }
                  />
                  <span className="form-hint">
                    桌面版 Trilium 默认端口通常为 37840；Docker/服务端通常为 8080。
                  </span>
                </div>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={draft.trilium.groupByBook}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        trilium: { ...d.trilium, groupByBook: e.target.checked },
                      }))
                    }
                  />
                  按书籍自动归档（为每本书在 Trilium 创建《书名》阅读笔记父节点）
                </label>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={draft.trilium.includeAiExplanation}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        trilium: { ...d.trilium, includeAiExplanation: e.target.checked },
                      }))
                    }
                  />
                  同步批注时自动附带已保存的 AI 解释
                </label>

                {testResult && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 12.5,
                      color: testResult.ok ? 'var(--success)' : 'var(--danger)',
                    }}
                  >
                    {testResult.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                    <span>{testResult.message}</span>
                  </div>
                )}
              </section>
            )}

            {/* General / Storage Tab */}
            {activeTab === 'general' && (
              <>
                <section className="form-section">
                  <h4 className="form-section-title">
                    <span>笔记与数据存储位置</span>
                    <button
                      className="btn btn-sm"
                      type="button"
                      onClick={() => window.folioAPI.openStorageDir().catch(() => {})}
                    >
                      <FolderOpen size={13} />
                      打开目录
                    </button>
                  </h4>

                  <div className="form-field">
                    <label className="form-label">当前存储目录</label>
                    <input
                      className="input"
                      readOnly
                      value={storageInfo?.dataDir ?? '加载中…'}
                    />
                    <span className="form-hint">
                      包含 <code>library.json</code>（书架与进度）、<code>annotations/</code>（划线与批注）、<code>chats/</code>（AI 对话记录）。
                      配置文件 <code>settings.json</code> 始终保留在系统默认目录。
                    </span>
                  </div>

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={migrateOnMove}
                      onChange={(e) => setMigrateOnMove(e.target.checked)}
                    />
                    切换目录时自动复制迁移现有书架、批注与对话文件
                  </label>

                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className="btn btn-sm"
                      type="button"
                      onClick={handleChooseDataDir}
                    >
                      <FolderOpen size={13} />
                      更改目录…
                    </button>
                    {storageInfo?.isCustom && (
                      <button
                        className="btn btn-sm"
                        type="button"
                        onClick={handleResetDataDir}
                      >
                        <RotateCcw size={13} />
                        恢复默认
                      </button>
                    )}
                  </div>

                  {storageMsg && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12.5,
                        color: storageMsg.ok ? 'var(--success)' : 'var(--danger)',
                      }}
                    >
                      {storageMsg.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                      <span>{storageMsg.text}</span>
                    </div>
                  )}
                </section>

                <section className="form-section">
                  <h4 className="form-section-title">
                    <span>客户端启动</span>
                  </h4>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={openAtLogin}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setOpenAtLogin(next);
                        window.folioAPI.setOpenAtLogin(next).catch(() => false);
                      }}
                    />
                    开机自动启动 Folio Reader
                  </label>
                  <span className="form-hint">
                    开启后 Windows 登录时会自动启动客户端。
                  </span>
                </section>
              </>
            )}
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <span style={{ fontSize: 12, color: 'var(--text-subtle)' }}>
            {saveState === 'saving' ? '正在应用更改…' : '所有修改已自动保存并立即生效'}
          </span>
          <button className="btn btn-primary" onClick={handleClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
};
