import React, { useEffect, useState } from 'react';
import { CheckCircle2, FolderOpen, Loader2, RotateCcw, Volume2, X, XCircle } from 'lucide-react';
import type { AiAgentIntensity, AppSettings, TriliumTestResult, TtsEngine } from '../../shared/types';
import { TtsPlaybackQueue } from '../voice/tts-queue';
import { ModelComboBox } from './ModelComboBox';

interface SettingsModalProps {
  settings: AppSettings;
  onSave: (next: AppSettings) => Promise<void>;
  onDataDirChanged?: (newDir: string, migratedFiles: number) => void;
  onClose: () => void;
}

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
  { label: '本地 CosyVoice2 (声音克隆)', baseUrl: 'http://127.0.0.1:9880/v1', model: 'cosyvoice2', voice: '' },
  { label: '本地 Kokoro (中文103音色)', baseUrl: 'http://127.0.0.1:8880/v1', model: 'kokoro', voice: 'zf_001' },
  { label: '本地 Edge-TTS 兼容', baseUrl: 'http://127.0.0.1:5050/v1', model: 'tts-1', voice: 'zh-CN-XiaoxiaoNeural' },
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
  const [draft, setDraft] = useState<AppSettings>(() => structuredClone(settings));
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TriliumTestResult | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'saving'>('saved');
  const [openAtLogin, setOpenAtLogin] = useState(false);
  const saveTimerRef = React.useRef<number | null>(null);
  const didMountRef = React.useRef(false);
  const latestDraftRef = React.useRef(draft);
  latestDraftRef.current = draft;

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

  const handleClose = () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      onSave(latestDraftRef.current).catch(() => {});
    }
    onClose();
  };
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
  ]);
  const [fetchingTtsModels, setFetchingTtsModels] = useState(false);
  const [aiOpenSignal, setAiOpenSignal] = useState(0);
  const [sttOpenSignal, setSttOpenSignal] = useState(0);
  const [ttsOpenSignal, setTtsOpenSignal] = useState(0);
  const [ttsVoices, setTtsVoices] = useState<Array<{ value: string; label: string }>>([
    { value: 'zf_001', label: '中文女声 001 (默认推荐)' },
    { value: 'zf_002', label: '中文女声 002' },
    { value: 'zf_003', label: '中文女声 003' },
    { value: 'zm_009', label: '中文男声 009 (推荐)' },
    { value: 'zm_010', label: '中文男声 010' },
    { value: 'af_maple', label: 'Maple (英文女声)' },
    { value: 'af_sol', label: 'Sol (英文女声)' },
    { value: 'alloy', label: 'alloy (OpenAI)' },
  ]);
  const [voiceOpenSignal, setVoiceOpenSignal] = useState(0);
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
  const [kokoroMirror, setKokoroMirror] = useState<'hf-mirror' | 'huggingface'>('hf-mirror');
  const [installProgress, setInstallProgress] = useState<{
    stage: string;
    percent: number;
    message: string;
    done: boolean;
    error?: string;
  } | null>(null);
  const [sttStatus, setSttStatus] = useState<{
    installed: boolean;
    running: boolean;
    url: string;
    error?: string;
  } | null>(null);
  const [sttBusy, setSttBusy] = useState(false);
  const [sttInstallProgress, setSttInstallProgress] = useState<{
    stage: string;
    percent: number;
    message: string;
    done: boolean;
  } | null>(null);
  const [cosyStatus, setCosyStatus] = useState<{
    installed: boolean;
    running: boolean;
    url: string;
    voices: Array<{ id: string; name: string }>;
    error?: string;
  } | null>(null);
  const [cosyBusy, setCosyBusy] = useState(false);
  const [cosyInstallProgress, setCosyInstallProgress] = useState<{
    stage: string;
    percent: number;
    message: string;
    done: boolean;
  } | null>(null);
  const [refVoiceName, setRefVoiceName] = useState('');
  const [refVoicePrompt, setRefVoicePrompt] = useState('');
  const [refVoiceMsg, setRefVoiceMsg] = useState<string | null>(null);
  const [systemVoices, setSystemVoices] = useState<Array<{ name: string; lang: string }>>([]);

  useEffect(() => {
    window.folioAPI.getOpenAtLogin().then(setOpenAtLogin).catch(() => {});
    window.folioAPI.getStorageInfo().then(setStorageInfo).catch(() => {});
    window.folioAPI
      .getKokoroStatus()
      .then((st) => {
        setKokoroStatus(st);
        if (st.voices.length > 0) {
          setTtsVoices(st.voices.map((v) => ({ value: v.id, label: v.name })));
        }
      })
      .catch(() => {});
    window.folioAPI.getLocalVoiceStatus('stt').then(setSttStatus).catch(() => {});
    window.folioAPI.getLocalVoiceStatus('cosyvoice').then(setCosyStatus).catch(() => {});

    const unsubInstall = window.folioAPI.onKokoroInstallProgress((ev) => {
      setInstallProgress(ev);
    });
    const unsubLocalInstall = window.folioAPI.onLocalVoiceInstallProgress((ev) => {
      if (ev.id === 'stt') setSttInstallProgress(ev);
      else setCosyInstallProgress(ev);
    });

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
        unsubInstall();
        unsubLocalInstall();
        window.speechSynthesis.removeEventListener?.('voiceschanged', loadVoices);
      };
    }
    return () => {
      unsubInstall();
      unsubLocalInstall();
    };
  }, []);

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
        setAiModelsMsg({ ok: true, text: `已实时获取 ${res.models.length} 个模型，已为你展开列表` });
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
      if (res.ok && res.models.length > 0) {
        setSttModels(res.models);
      }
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
      if (res.ok && res.models.length > 0) {
        setTtsModels(res.models);
      }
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
      if (next.voices.length > 0) {
        setTtsVoices(next.voices.map((v) => ({ value: v.id, label: v.name })));
      }
    } finally {
      setKokoroBusy(false);
    }
  };

  const handleInstallKokoro = async () => {
    setKokoroBusy(true);
    setInstallProgress({
      stage: 'prepare',
      percent: 2,
      message: '正在初始化安装任务…',
      done: false,
    });
    try {
      const next = await window.folioAPI.installKokoro(kokoroMirror);
      setKokoroStatus(next);
      if (next.running) {
        if (next.voices.length > 0) {
          setTtsVoices(next.voices.map((v) => ({ value: v.id, label: v.name })));
        }
        setDraft((d) => ({
          ...d,
          voice: {
            ...d.voice,
            ttsEngine: 'api',
            ttsReuseAiConfig: false,
            ttsBaseUrl: next.url,
            ttsModel: 'kokoro',
            ttsVoice: next.voices.find((v) => v.id === 'zf_001')?.id ?? next.voices[0]?.id ?? 'zf_001',
            autoStartKokoro: true,
          },
        }));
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

  const handleInstallLocalStt = async () => {
    setSttBusy(true);
    setSttInstallProgress({
      stage: 'prepare',
      percent: 3,
      message: '正在初始化 Faster-Whisper 安装…',
      done: false,
    });
    try {
      const modelSize = draft.voice.localSttModel || 'small';
      const next = await window.folioAPI.installLocalStt(modelSize);
      setSttStatus(next);
      if (next.running) {
        setDraft((d) => ({
          ...d,
          voice: {
            ...d.voice,
            sttReuseAiConfig: false,
            sttBaseUrl: next.url,
            sttModel: modelSize,
            autoStartLocalStt: true,
          },
        }));
      }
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
      if (next.voices.length > 0) {
        setTtsVoices(next.voices.map((v) => ({ value: v.id, label: v.name })));
      }
    } finally {
      setCosyBusy(false);
    }
  };

  const handleInstallCosy = async () => {
    setCosyBusy(true);
    setCosyInstallProgress({
      stage: 'prepare',
      percent: 3,
      message: '正在初始化 CosyVoice2 安装（需较长时间，可随时取消）…',
      done: false,
    });
    try {
      const next = await window.folioAPI.installCosyVoice();
      setCosyStatus(next);
      if (next.running) {
        setDraft((d) => ({
          ...d,
          voice: {
            ...d.voice,
            ttsEngine: 'api',
            ttsReuseAiConfig: false,
            ttsBaseUrl: next.url,
            ttsModel: 'cosyvoice2',
            autoStartCosyVoice: true,
          },
        }));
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
      setRefVoiceMsg(`已添加参考音色：${res.voiceId}`);
      setDraft((d) => ({
        ...d,
        voice: { ...d.voice, ttsVoice: res.voiceId! },
      }));
      const refreshed = await window.folioAPI.getLocalVoiceStatus('cosyvoice').catch(() => null);
      if (refreshed) {
        setCosyStatus(refreshed);
        if (refreshed.voices.length > 0) {
          setTtsVoices(refreshed.voices.map((v) => ({ value: v.id, label: v.name })));
        }
      }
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

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>设置（AI 模型 &amp; Trilium Notes）</h3>
          <button className="btn btn-ghost btn-icon" onClick={handleClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {/* AI Section */}
          <section className="form-section">
            <h4 className="form-section-title">
              <span>AI 阅读解释模型（OpenAI 兼容接口）</span>
            </h4>

            <div className="preset-row">
              {AI_PRESETS.map((p) => (
                <button
                  key={p.label}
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
                <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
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
                API Key 仅保存在本机用户目录的 settings.json 中，请求由 Electron 主进程直连发出。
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
          </section>

          {/* Voice Chat Section (STT / TTS / Realtime) */}
          <section className="form-section">
            <h4 className="form-section-title">
              <span>语音交流（STT / TTS / 实时语音）</span>
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => {
                  const q = new TtsPlaybackQueue(() => draft.voice, () => {});
                  q.speakImmediate('你好，我是 Folio Reader 的语音伴读助手，很高兴和你一起读书。', 'preview');
                }}
              >
                <Volume2 size={13} />
                试听朗读
              </button>
            </h4>

            <div className="form-row">
              <div className="form-field">
                <label className="form-label">朗读引擎（TTS）</label>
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

            {draft.voice.ttsEngine === 'system' && (
              <div className="form-field">
                <label className="form-label">系统已安装音色（Windows 离线语音）</label>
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
                <span className="form-hint">
                  可在 Windows「设置 → 时间和语言 → 语音」中添加更多离线语音包；若想玩自定义克隆音色，切换到上方 API 模式接入本地 Kokoro-FastAPI / GPT-SoVITS / CosyVoice 服务即可。
                </span>
              </div>
            )}

            {draft.voice.ttsEngine === 'api' && (
              <>
                {/* Local Kokoro managed service card */}
                <div className="kokoro-status-box">
                  <div className="kokoro-status-row">
                    <span>
                      <span
                        className={`status-dot ${kokoroStatus?.running ? 'ok' : ''}`}
                      />
                      本地 Kokoro 服务：
                      {!kokoroStatus
                        ? '检测中…'
                        : !kokoroStatus.installed
                        ? '未安装（不会自动拉起）'
                        : kokoroStatus.running
                        ? `运行中（${kokoroStatus.voices.length} 个音色）`
                        : '已安装，未启动'}
                    </span>
                    {kokoroStatus?.installed && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={kokoroBusy}
                        onClick={handleToggleKokoro}
                      >
                        {kokoroBusy && <Loader2 size={12} className="spin" />}
                        {kokoroStatus.running ? '停止服务' : '启动服务'}
                      </button>
                    )}
                  </div>
                  {kokoroStatus?.installed ? (
                    <label className="checkbox-row" style={{ fontSize: 12 }}>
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
                      启动 Folio 时自动拉起本地 Kokoro 服务（退出时自动关闭）
                    </label>
                  ) : (
                    kokoroStatus && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <select
                            className="select"
                            style={{ width: 'auto', flex: 1, minWidth: 150, padding: '5px 8px', fontSize: 12 }}
                            value={kokoroMirror}
                            disabled={kokoroBusy}
                            onChange={(e) =>
                              setKokoroMirror(e.target.value as 'hf-mirror' | 'huggingface')
                            }
                          >
                            <option value="hf-mirror">国内镜像（hf-mirror.com，推荐）</option>
                            <option value="huggingface">官方源（huggingface.co）</option>
                          </select>
                          {kokoroBusy ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              onClick={() => window.folioAPI.cancelKokoroInstall().catch(() => {})}
                            >
                              取消下载
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={handleInstallKokoro}
                            >
                              一键下载并配置 Kokoro（约 160 MB）
                            </button>
                          )}
                        </div>
                        <span className="form-hint">
                          自动创建独立 Python 环境、下载 `kokoro-v1.1-zh-int8.onnx` 与 103 个内置中文音色，完成后自动配置地址与默认音色。需本机已安装 `uv` 或 Python 3.12。
                        </span>
                      </div>
                    )
                  )}
                  {installProgress && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div className="install-progress-track">
                        <div
                          className={`install-progress-fill ${
                            installProgress.stage === 'error' ? 'error' : ''
                          }`}
                          style={{ width: `${Math.max(0, Math.min(100, installProgress.percent))}%` }}
                        />
                      </div>
                      <span
                        className="form-hint"
                        style={{
                          color:
                            installProgress.stage === 'error'
                              ? 'var(--danger)'
                              : installProgress.stage === 'done'
                              ? 'var(--success)'
                              : 'var(--text-muted)',
                        }}
                      >
                        {installProgress.message}
                      </span>
                    </div>
                  )}
                  {kokoroStatus?.error && (
                    <span className="form-hint" style={{ color: 'var(--danger)' }}>
                      {kokoroStatus.error}
                    </span>
                  )}
                </div>

                {/* Optional Local CosyVoice2 zero-shot voice cloning card */}
                <div className="kokoro-status-box">
                  <div className="kokoro-status-row">
                    <span>
                      <span
                        className={`status-dot ${cosyStatus?.running ? 'ok' : ''}`}
                      />
                      本地 CosyVoice2（可选 · 声音克隆）：
                      {!cosyStatus
                        ? '检测中…'
                        : !cosyStatus.installed
                        ? '未安装（可选，不自动拉起）'
                        : cosyStatus.running
                        ? `运行中（${cosyStatus.voices.length} 个克隆音色）`
                        : '已安装，未启动'}
                    </span>
                    {cosyStatus?.installed && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={cosyBusy}
                        onClick={handleToggleCosy}
                      >
                        {cosyBusy && <Loader2 size={12} className="spin" />}
                        {cosyStatus.running ? '停止服务' : '启动服务'}
                      </button>
                    )}
                  </div>

                  {cosyStatus?.installed ? (
                    <label className="checkbox-row" style={{ fontSize: 12 }}>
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
                      启动 Folio 时自动拉起本地 CosyVoice2 服务
                    </label>
                  ) : (
                    cosyStatus && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          {cosyBusy ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              onClick={() => window.folioAPI.cancelLocalVoiceInstall('cosyvoice').catch(() => {})}
                            >
                              取消安装
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={handleInstallCosy}
                            >
                              一键安装 CosyVoice2（可选 · 约 4~5 GB）
                            </button>
                          )}
                        </div>
                        <span className="form-hint">
                          需 Git + Python 3.10 + NVIDIA GPU（自动安装 CUDA 12.8 PyTorch 适配 RTX 50 系列），完成后可上传 5~15 秒参考音频零样本克隆任意音色。
                        </span>
                      </div>
                    )
                  )}

                  {cosyInstallProgress && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div className="install-progress-track">
                        <div
                          className={`install-progress-fill ${
                            cosyInstallProgress.stage === 'error' ? 'error' : ''
                          }`}
                          style={{ width: `${Math.max(0, Math.min(100, cosyInstallProgress.percent))}%` }}
                        />
                      </div>
                      <span
                        className="form-hint"
                        style={{
                          color:
                            cosyInstallProgress.stage === 'error'
                              ? 'var(--danger)'
                              : cosyInstallProgress.stage === 'done'
                              ? 'var(--success)'
                              : 'var(--text-muted)',
                        }}
                      >
                        {cosyInstallProgress.message}
                      </span>
                    </div>
                  )}

                  {/* Reference voice uploader for CosyVoice2 */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4, paddingTop: 6, borderTop: '1px dashed var(--border)' }}>
                    <span className="form-label" style={{ fontSize: 11.5 }}>
                      添加自定义参考音色（供 CosyVoice2 克隆）
                    </span>
                    <div className="form-row">
                      <input
                        className="input"
                        style={{ padding: '5px 8px', fontSize: 12 }}
                        placeholder="音色名称（如：播客男声 / 我的声音）"
                        value={refVoiceName}
                        onChange={(e) => setRefVoiceName(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={handleAddCosyRef}
                      >
                        选择参考音频 (.wav/.mp3)…
                      </button>
                    </div>
                    <input
                      className="input"
                      style={{ padding: '5px 8px', fontSize: 12 }}
                      placeholder="填写这段音频里说的准确文字（可选，填写后克隆效果更好）"
                      value={refVoicePrompt}
                      onChange={(e) => setRefVoicePrompt(e.target.value)}
                    />
                    {refVoiceMsg && (
                      <span className="form-hint" style={{ color: 'var(--success)' }}>
                        {refVoiceMsg}
                      </span>
                    )}
                  </div>
                </div>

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
                  TTS 复用上方 AI 接口地址与 API Key
                </label>
                {!draft.voice.ttsReuseAiConfig && (
                  <div className="form-row">
                    <div className="form-field">
                      <label className="form-label">TTS Base URL</label>
                      <input
                        className="input"
                        placeholder="https://api.openai.com/v1"
                        value={draft.voice.ttsBaseUrl}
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
                        value={draft.voice.ttsApiKey}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            voice: { ...d.voice, ttsApiKey: e.target.value },
                          }))
                        }
                      />
                    </div>
                  </div>
                )}
                <div className="form-row">
                  <div className="form-field">
                    <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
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
                      placeholder="tts-1 / kokoro"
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
                    <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>音色（Voice / 自定义音色名）</span>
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
                      placeholder="zf_001 / zm_009"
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

            <div className="form-field" style={{ marginTop: 4 }}>
              <label className="form-label">语音识别（STT · /audio/transcriptions）</label>

              {/* Optional Local Faster-Whisper card */}
              <div className="kokoro-status-box">
                <div className="kokoro-status-row">
                  <span>
                    <span className={`status-dot ${sttStatus?.running ? 'ok' : ''}`} />
                    本地 Faster-Whisper（可选 · 离线）：
                    {!sttStatus
                      ? '检测中…'
                      : !sttStatus.installed
                      ? '未安装（可选，不自动拉起）'
                      : sttStatus.running
                      ? '运行中（127.0.0.1:8000）'
                      : '已安装，未启动'}
                  </span>
                  {sttStatus?.installed && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={sttBusy}
                      onClick={handleToggleLocalStt}
                    >
                      {sttBusy && <Loader2 size={12} className="spin" />}
                      {sttStatus.running ? '停止服务' : '启动服务'}
                    </button>
                  )}
                </div>

                {sttStatus?.installed ? (
                  <label className="checkbox-row" style={{ fontSize: 12 }}>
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
                    启动 Folio 时自动拉起本地 Faster-Whisper 服务
                  </label>
                ) : (
                  sttStatus && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <select
                          className="select"
                          style={{ width: 'auto', flex: 1, minWidth: 160, padding: '5px 8px', fontSize: 12 }}
                          value={draft.voice.localSttModel || 'small'}
                          disabled={sttBusy}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              voice: { ...d.voice, localSttModel: e.target.value },
                            }))
                          }
                        >
                          <option value="small">small（约 460 MB，均衡推荐）</option>
                          <option value="large-v3-turbo">large-v3-turbo（约 1.6 GB，中英混杂最准）</option>
                        </select>
                        {sttBusy ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => window.folioAPI.cancelLocalVoiceInstall('stt').catch(() => {})}
                          >
                            取消安装
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={handleInstallLocalStt}
                          >
                            一键安装 Faster-Whisper（可选）
                          </button>
                        )}
                      </div>
                      <span className="form-hint">
                        完全离线免费识别，彻底告别 404；若未安装也不会尝试启动，可继续使用云端 API。
                      </span>
                    </div>
                  )
                )}

                {sttInstallProgress && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div className="install-progress-track">
                      <div
                        className={`install-progress-fill ${
                          sttInstallProgress.stage === 'error' ? 'error' : ''
                        }`}
                        style={{ width: `${Math.max(0, Math.min(100, sttInstallProgress.percent))}%` }}
                      />
                    </div>
                    <span
                      className="form-hint"
                      style={{
                        color:
                          sttInstallProgress.stage === 'error'
                            ? 'var(--danger)'
                            : sttInstallProgress.stage === 'done'
                            ? 'var(--success)'
                            : 'var(--text-muted)',
                      }}
                    >
                      {sttInstallProgress.message}
                    </span>
                  </div>
                )}
              </div>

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
                STT 复用上方 AI 接口地址与 API Key
              </label>
            </div>

            {!draft.voice.sttReuseAiConfig && (
              <div className="form-row">
                <div className="form-field">
                  <label className="form-label">STT Base URL</label>
                  <input
                    className="input"
                    placeholder="https://api.openai.com/v1"
                    value={draft.voice.sttBaseUrl}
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
                    value={draft.voice.sttApiKey}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        voice: { ...d.voice, sttApiKey: e.target.value },
                      }))
                    }
                  />
                </div>
              </div>
            )}

            <div className="form-row">
              <div className="form-field">
                <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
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

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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
                语音识别完成后自动发送提问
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
                AI 回复时自动流式分句朗读
              </label>
            </div>

            <div className="form-field" style={{ marginTop: 4 }}>
              <label className="form-label">原生实时语音（OpenAI Realtime WebSocket）</label>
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
                Realtime 复用上方 AI 接口地址与 API Key
              </label>
            </div>

            {!draft.voice.realtimeReuseAiConfig && (
              <div className="form-row">
                <div className="form-field">
                  <label className="form-label">Realtime WS URL</label>
                  <input
                    className="input"
                    placeholder="wss://api.openai.com/v1/realtime"
                    value={draft.voice.realtimeBaseUrl}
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
                    value={draft.voice.realtimeApiKey}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        voice: { ...d.voice, realtimeApiKey: e.target.value },
                      }))
                    }
                  />
                </div>
              </div>
            )}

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
            <span className="form-hint">
              提示：云端 STT / API TTS / Realtime 均会消耗对应服务商的额外费用；使用「系统离线语音」则完全免费。
            </span>
          </section>

          {/* Trilium Section */}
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

          {/* Storage Location Section */}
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
                包含 <code>library.json</code>（书架与进度）、<code>annotations/</code>（划线与批注）、<code>chats/</code>（AI 对话记录）。可指向网盘或 Git 目录方便同步备份；配置文件 <code>settings.json</code> 始终保留在系统默认目录。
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

          {/* General / Startup Section */}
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
              打包为独立 .exe 后生效；开启后 Windows 登录时会自动启动客户端。
            </span>
          </section>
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
