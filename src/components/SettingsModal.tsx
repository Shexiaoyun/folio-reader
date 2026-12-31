import React, { useEffect, useState } from 'react';
import { CheckCircle2, FolderOpen, Loader2, RotateCcw, Volume2, X, XCircle } from 'lucide-react';
import type { AiAgentIntensity, AppSettings, TriliumTestResult, TtsEngine } from '../../shared/types';
import { TtsPlaybackQueue } from '../voice/tts-queue';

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
  const [saving, setSaving] = useState(false);
  const [openAtLogin, setOpenAtLogin] = useState(false);
  const [storageInfo, setStorageInfo] = useState<{
    dataDir: string;
    defaultDir: string;
    isCustom: boolean;
  } | null>(null);
  const [migrateOnMove, setMigrateOnMove] = useState(true);
  const [storageMsg, setStorageMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    window.folioAPI.getOpenAtLogin().then(setOpenAtLogin).catch(() => {});
    window.folioAPI.getStorageInfo().then(setStorageInfo).catch(() => {});
  }, []);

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

  const handleSubmit = async () => {
    setSaving(true);
    try {
      await window.folioAPI.setOpenAtLogin(openAtLogin).catch(() => false);
      await onSave(draft);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>设置（AI 模型 &amp; Trilium Notes）</h3>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>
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
                <label className="form-label">模型名称（Model）</label>
                <input
                  className="input"
                  placeholder="gpt-4o-mini / deepseek-chat"
                  value={draft.ai.model}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, ai: { ...d.ai, model: e.target.value } }))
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

            {draft.voice.ttsEngine === 'api' && (
              <>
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
                    <label className="form-label">TTS 模型</label>
                    <input
                      className="input"
                      placeholder="tts-1 / gpt-4o-mini-tts"
                      value={draft.voice.ttsModel}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          voice: { ...d.voice, ttsModel: e.target.value },
                        }))
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">音色（Voice）</label>
                    <input
                      className="input"
                      placeholder="alloy / nova / shimmer"
                      value={draft.voice.ttsVoice}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          voice: { ...d.voice, ttsVoice: e.target.value },
                        }))
                      }
                    />
                  </div>
                </div>
              </>
            )}

            <div className="form-field" style={{ marginTop: 4 }}>
              <label className="form-label">语音识别（STT · /audio/transcriptions）</label>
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
                <label className="form-label">STT 模型</label>
                <input
                  className="input"
                  placeholder="gpt-4o-mini-transcribe / whisper-1"
                  value={draft.voice.sttModel}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      voice: { ...d.voice, sttModel: e.target.value },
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
                onChange={(e) => setOpenAtLogin(e.target.checked)}
              />
              开机自动启动 Folio Reader
            </label>
            <span className="form-hint">
              打包为独立 .exe 后生效；开启后 Windows 登录时会自动启动客户端。
            </span>
          </section>
        </div>

        <div className="modal-footer">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={handleSubmit} disabled={saving}>
            {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
      </div>
    </div>
  );
};
