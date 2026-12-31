import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  BookmarkPlus,
  Mic,
  MicOff,
  Radio,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { marked } from 'marked';
import type { AiAgentIntensity, AiChatMessage, SelectionPayload } from '../../shared/types';

interface AiPanelProps {
  messages: AiChatMessage[];
  pendingContext: SelectionPayload | null;
  pendingImage: { dataUrl: string; locationLabel?: string } | null;
  isStreaming: boolean;
  agentStatus: string | null;
  agentIntensity: AiAgentIntensity;
  modelName: string;
  onClearPendingContext: () => void;
  onClearPendingImage: () => void;
  onSend: (prompt: string) => void;
  onAbort: () => void;
  onClearHistory: () => void;
  onSaveToAnnotation: (msg: AiChatMessage) => void;
  onPushToTrilium: (msg: AiChatMessage) => void;
  onOpenSettings: () => void;
  onStartScreenshot: () => void;
  onChangeIntensity: (intensity: AiAgentIntensity) => void;
  // Voice controls
  voiceMode: 'idle' | 'recording' | 'transcribing' | 'continuous' | 'realtime';
  voiceStatusText: string | null;
  micLevel: number;
  speakingMessageId: string | null;
  transcribedDraft: string | null;
  onClearTranscribedDraft: () => void;
  onToggleRecord: () => void;
  onToggleContinuous: () => void;
  onToggleRealtime: () => void;
  onSpeakMessage: (msg: AiChatMessage) => void;
  onStopSpeaking: () => void;
}

const QUICK_PROMPTS = [
  { label: '深度解释', prompt: '请结合上下文，深入浅出地解释这段文字的核心含义与隐含逻辑。' },
  { label: '翻译成中文', prompt: '请将这段文字准确、自然地翻译成中文，并解释其中难词。' },
  { label: '提炼要点', prompt: '请用 3-5 条要点总结这段文字的核心观点。' },
  { label: '举个例子', prompt: '请用通俗易懂的生活或工程例子来说明这段文字表达的概念。' },
  { label: '批判思考', prompt: '这段观点有哪些潜在前提、局限性或值得进一步思考的反例？' },
];

const INTENSITY_LABEL: Record<AiAgentIntensity, string> = {
  low: '低强度',
  medium: '中强度',
  high: '高强度 Agent',
};

const INTENSITY_SHORT: Array<{
  value: AiAgentIntensity;
  label: string;
  title: string;
}> = [
  { value: 'low', label: '低', title: '低强度：仅当前选中文本/截图（省 Token）' },
  { value: 'medium', label: '中', title: '中强度：当前整页/章节正文精读' },
  { value: 'high', label: '高', title: '高强度：Agent 全书检索交叉印证' },
];

export const AiPanel: React.FC<AiPanelProps> = ({
  messages,
  pendingContext,
  pendingImage,
  isStreaming,
  agentStatus,
  agentIntensity,
  modelName,
  onClearPendingContext,
  onClearPendingImage,
  onSend,
  onAbort,
  onClearHistory,
  onSaveToAnnotation,
  onPushToTrilium,
  onOpenSettings,
  onStartScreenshot,
  onChangeIntensity,
  voiceMode,
  voiceStatusText,
  micLevel,
  speakingMessageId,
  transcribedDraft,
  onClearTranscribedDraft,
  onToggleRecord,
  onToggleContinuous,
  onToggleRealtime,
  onSpeakMessage,
  onStopSpeaking,
}) => {
  const [input, setInput] = useState('');
  const [composerHeight, setComposerHeight] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('folio-ai-input-height'));
      if (Number.isFinite(saved) && saved >= 48 && saved <= 420) return saved;
    } catch {
      // ignore
    }
    return 72;
  });
  const [resizingInput, setResizingInput] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  const composerHeightRef = useRef(composerHeight);
  composerHeightRef.current = composerHeight;
  const dragOriginRef = useRef<{ startY: number; startH: number } | null>(null);

  useEffect(() => {
    if (!resizingInput) return;

    const onMove = (e: MouseEvent) => {
      const origin = dragOriginRef.current;
      if (!origin) return;
      const maxH = Math.min(460, Math.floor(window.innerHeight * 0.55));
      const nextH = Math.max(48, Math.min(maxH, origin.startH + (origin.startY - e.clientY)));
      setComposerHeight(nextH);
    };
    const onUp = () => {
      setResizingInput(false);
      dragOriginRef.current = null;
      try {
        localStorage.setItem('folio-ai-input-height', String(Math.round(composerHeightRef.current)));
      } catch {
        // ignore
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizingInput]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  useEffect(() => {
    if (transcribedDraft) {
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${transcribedDraft}` : transcribedDraft));
      onClearTranscribedDraft();
    }
  }, [transcribedDraft, onClearTranscribedDraft]);

  const handleSend = () => {
    const text = input.trim();
    if (!text && !pendingContext && !pendingImage) return;
    onSend(
      text ||
        (pendingImage
          ? '请识别并结合上下文，清晰解释这张截图中的文字、公式或图表内容。'
          : '请结合上下文，深入浅出地解释这段文字的核心含义。')
    );
    setInput('');
  };

  const renderMarkdown = useMemo(
    () => (md: string) => marked.parse(md, { async: false }) as string,
    []
  );

  return (
    <div className="ai-panel">
      <div
        style={{
          padding: '8px 14px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: 12,
          color: 'var(--text-muted)',
          flexShrink: 0,
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <Sparkles size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {modelName ? modelName : '未配置模型'}
          </span>
          <button
            type="button"
            className={`intensity-pill intensity-${agentIntensity}`}
            title="点击前往设置切换 AI Agent 强度"
            onClick={onOpenSettings}
          >
            {INTENSITY_LABEL[agentIntensity] ?? '中强度'}
          </button>
        </span>
        <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
          <button
            className={`btn btn-ghost btn-icon btn-sm ${
              voiceMode === 'continuous' ? 'active' : ''
            }`}
            title="连续语音陪读（免按键 VAD + 流式分句朗读 + 随时插话）"
            onClick={onToggleContinuous}
          >
            <AudioLines size={14} />
          </button>
          <button
            className={`btn btn-ghost btn-icon btn-sm ${
              voiceMode === 'realtime' ? 'voice-live-btn' : ''
            }`}
            title="实时语音对话（OpenAI Realtime WebSocket API）"
            onClick={onToggleRealtime}
          >
            <Radio size={14} />
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            title="配置 AI 与语音模型"
            onClick={onOpenSettings}
          >
            <Settings size={13} />
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            title="清空本书对话记录"
            onClick={onClearHistory}
            disabled={messages.length === 0 || isStreaming}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      <div className="ai-messages">
        {messages.length === 0 ? (
          <div className="empty-hint">
            <Sparkles size={26} style={{ color: 'var(--accent)', marginBottom: 8 }} />
            <div>
              在正文中选中任意段落，点击浮窗上的「AI 解释」，
              或直接在这里向 AI 提问关于本书的问题。
            </div>
            {!modelName && (
              <div style={{ marginTop: 12 }}>
                <button className="btn btn-sm btn-primary" onClick={onOpenSettings}>
                  立即配置 AI 模型
                </button>
              </div>
            )}
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`ai-msg ${
                msg.role === 'user' ? 'ai-msg-user' : 'ai-msg-assistant'
              }`}
            >
              {msg.imageDataUrl && (
                <img
                  src={msg.imageDataUrl}
                  alt="截图"
                  className="ai-msg-image"
                />
              )}

              {msg.quote && (
                <div className="ai-msg-quote">
                  {msg.locationLabel ? `[${msg.locationLabel}] ` : ''}
                  {msg.quote}
                </div>
              )}

              {msg.role === 'assistant' ? (
                <>
                  {msg.isStreaming && agentStatus && (
                    <div className="ai-status-bar">{agentStatus}</div>
                  )}

                  {msg.content ? (
                    <div
                      className="ai-msg-markdown"
                      dangerouslySetInnerHTML={{ __html: renderMarkdown(msg.content) }}
                    />
                  ) : msg.isStreaming ? (
                    <span style={{ color: 'var(--text-subtle)' }}>思考中…</span>
                  ) : null}

                  {!msg.isStreaming && msg.sources && msg.sources.length > 0 && (
                    <div className="ai-sources">
                      <span>已参考：</span>
                      {msg.sources.map((src) => (
                        <span key={src} className="ai-source-chip">
                          {src}
                        </span>
                      ))}
                    </div>
                  )}

                  {msg.error && <div className="ai-error">{msg.error}</div>}

                  {!msg.isStreaming && msg.content && !msg.error && (
                    <div className="ai-msg-footer">
                      <button
                        className="btn btn-ghost btn-sm"
                        title={speakingMessageId === msg.id ? '停止朗读' : '朗读这条回复'}
                        onClick={() =>
                          speakingMessageId === msg.id ? onStopSpeaking() : onSpeakMessage(msg)
                        }
                      >
                        {speakingMessageId === msg.id ? (
                          <VolumeX size={13} />
                        ) : (
                          <Volume2 size={13} />
                        )}
                        {speakingMessageId === msg.id ? '停止' : '朗读'}
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        title="保存为本书批注"
                        onClick={() => onSaveToAnnotation(msg)}
                      >
                        <BookmarkPlus size={13} />
                        存为批注
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        title="推送到 Trilium Notes"
                        onClick={() => onPushToTrilium(msg)}
                      >
                        <Send size={12} />
                        发到 Trilium
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</div>
              )}
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>

      <div
        className={`composer-resizer ${resizingInput ? 'is-resizing' : ''}`}
        title="上下拖动调整输入框高度"
        onMouseDown={(e) => {
          e.preventDefault();
          dragOriginRef.current = {
            startY: e.clientY,
            startH: composerHeightRef.current,
          };
          setResizingInput(true);
        }}
      />

      <div className="ai-composer">
        {voiceMode !== 'idle' && (
          <div className={`voice-status-bar mode-${voiceMode}`}>
            <span className="voice-status-dot" />
            <span className="voice-status-text">
              {voiceStatusText ||
                (voiceMode === 'recording'
                  ? '正在录音… 点击麦克风结束'
                  : voiceMode === 'transcribing'
                  ? '正在识别语音…'
                  : voiceMode === 'continuous'
                  ? '连续陪读监听中… 直接开口提问'
                  : '实时语音对话中…')}
            </span>
            {(voiceMode === 'recording' || voiceMode === 'continuous' || voiceMode === 'realtime') && (
              <div className="mic-level-track">
                <div
                  className="mic-level-fill"
                  style={{ width: `${Math.min(100, Math.round(micLevel * 500))}%` }}
                />
              </div>
            )}
          </div>
        )}

        {pendingImage && (
          <div className="ai-image-preview">
            <img src={pendingImage.dataUrl} alt="待发送截图" />
            <div className="ai-image-preview-meta">
              <span>已截取区域{pendingImage.locationLabel ? `（${pendingImage.locationLabel}）` : ''}</span>
              <span style={{ color: 'var(--text-subtle)', fontSize: 11 }}>
                需支持视觉的多模态模型（如 GPT-4o / Gemini / Qwen-VL）
              </span>
            </div>
            <button
              className="btn btn-ghost btn-icon btn-sm"
              style={{ width: 22, height: 22, flexShrink: 0 }}
              onClick={onClearPendingImage}
            >
              <X size={12} />
            </button>
          </div>
        )}

        {pendingContext && (
          <div className="ai-context-chip">
            <span>
              <strong>引用：</strong>
              {pendingContext.text}
            </span>
            <button
              className="btn btn-ghost btn-icon btn-sm"
              style={{ width: 20, height: 20, flexShrink: 0 }}
              onClick={onClearPendingContext}
            >
              <X size={12} />
            </button>
          </div>
        )}

        <div className="ai-presets">
          <button
            className="preset-pill"
            disabled={isStreaming}
            onClick={onStartScreenshot}
            title="快捷键 Ctrl+Shift+S"
          >
            截图提问
          </button>
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q.label}
              className="preset-pill"
              disabled={isStreaming}
              onClick={() => onSend(q.prompt)}
            >
              {q.label}
            </button>
          ))}
        </div>

        <div className="ai-input-row">
          <textarea
            className="textarea"
            style={{ height: composerHeight, minHeight: 48, maxHeight: 460 }}
            placeholder="输入问题，Enter 发送，Shift+Enter 换行…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
          />
          <button
            className={`btn ${
              voiceMode === 'recording' ? 'btn-danger voice-recording-btn' : ''
            }`}
            style={{ height: 54, width: 42, padding: 0, flexShrink: 0 }}
            title="语音提问（Alt+V 开始 / 结束录音）"
            disabled={
              voiceMode === 'transcribing' ||
              voiceMode === 'continuous' ||
              voiceMode === 'realtime'
            }
            onClick={onToggleRecord}
          >
            {voiceMode === 'recording' ? <MicOff size={16} /> : <Mic size={16} />}
          </button>
          {isStreaming ? (
            <button
              className="btn btn-danger"
              style={{ height: 54 }}
              title="停止生成"
              onClick={onAbort}
            >
              <Square size={14} />
            </button>
          ) : (
            <button
              className="btn btn-primary"
              style={{ height: 54 }}
              title="发送"
              onClick={handleSend}
            >
              <Send size={14} />
            </button>
          )}
        </div>

        {resizingInput && <div className="resize-drag-shield vertical" />}

        <div className="ai-composer-footer">
          <span className="ai-composer-footer-label">Agent 强度</span>
          <div className="intensity-segmented" role="group" aria-label="AI Agent 强度">
            {INTENSITY_SHORT.map((item) => (
              <button
                key={item.value}
                type="button"
                className={`intensity-seg-btn ${
                  agentIntensity === item.value ? 'active' : ''
                }`}
                title={item.title}
                disabled={isStreaming}
                onClick={() => onChangeIntensity(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <span className="ai-composer-footer-hint">
            {agentIntensity === 'low'
              ? '仅选中文本 · 省 Token'
              : agentIntensity === 'medium'
              ? '当前整页精读'
              : '全书检索 Agent'}
          </span>
        </div>
      </div>
    </div>
  );
};
