import type { AiSettings, RealtimeEventPayload, VoiceSettings } from '../shared/types';

let activeSocket: WebSocket | null = null;
let activeEmitter: ((payload: RealtimeEventPayload) => void) | null = null;

function buildRealtimeWsUrl(rawBase: string, model: string): string {
  const base = rawBase.trim().replace(/\/+$/, '');
  if (!base) {
    throw new Error('请先填写 Realtime 接口地址（例如 wss://api.openai.com/v1/realtime）');
  }
  const wsBase = base
    .replace(/^https:\/\//i, 'wss://')
    .replace(/^http:\/\//i, 'ws://');
  const fullPath = wsBase.includes('/realtime') ? wsBase : `${wsBase}/realtime`;
  const url = new URL(fullPath);
  if (model.trim() && !url.searchParams.has('model')) {
    url.searchParams.set('model', model.trim());
  }
  return url.toString();
}

export function stopRealtimeSession(): void {
  if (activeSocket) {
    try {
      activeSocket.close();
    } catch {
      // ignore
    }
    activeSocket = null;
  }
  if (activeEmitter) {
    activeEmitter({ type: 'closed', message: '实时语音会话已结束' });
    activeEmitter = null;
  }
}

export function sendRealtimeAudioChunk(pcm16Base64: string): void {
  if (!activeSocket || activeSocket.readyState !== WebSocket.OPEN) return;
  activeSocket.send(
    JSON.stringify({
      type: 'input_audio_buffer.append',
      audio: pcm16Base64,
    })
  );
}

export function interruptRealtimeResponse(): void {
  if (!activeSocket || activeSocket.readyState !== WebSocket.OPEN) return;
  activeSocket.send(JSON.stringify({ type: 'response.cancel' }));
}

export function startRealtimeSession(
  voice: VoiceSettings,
  ai: AiSettings,
  context: {
    bookTitle: string;
    locationLabel?: string;
    selectedText?: string;
    pageText?: string;
  },
  emit: (payload: RealtimeEventPayload) => void
): void {
  stopRealtimeSession();
  activeEmitter = emit;

  const rawBase = voice.realtimeReuseAiConfig ? ai.baseUrl : voice.realtimeBaseUrl;
  const apiKey = (voice.realtimeReuseAiConfig ? ai.apiKey : voice.realtimeApiKey).trim();
  const model = voice.realtimeModel.trim() || 'gpt-4o-realtime-preview';

  let wsUrl: string;
  try {
    wsUrl = buildRealtimeWsUrl(rawBase, model);
  } catch (err) {
    emit({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    activeEmitter = null;
    return;
  }

  emit({ type: 'status', message: '正在连接实时语音服务…' });

  const instructionsParts = [
    ai.systemPrompt.trim() || '你是一位耐心的深度阅读伴读助手，请用自然、简洁的口语化中文与用户交流。',
    '请像面对面讨论书籍一样用自然口语回答，每次回复尽量精炼清晰（2-4 句话为主，除非用户要求展开）。',
    `当前阅读书籍：《${context.bookTitle}》`,
  ];
  if (context.locationLabel) {
    instructionsParts.push(`当前位置：${context.locationLabel}`);
  }
  if (context.selectedText?.trim()) {
    instructionsParts.push(`用户当前选中关注的段落：\n"""\n${context.selectedText.trim().slice(0, 1200)}\n"""`);
  }
  if (context.pageText?.trim()) {
    instructionsParts.push(`当前页参考正文：\n"""\n${context.pageText.trim().slice(0, 3500)}\n"""`);
  }

  try {
    // Node 22 / Electron 35 undici WebSocket supports custom headers via options object
    const headers: Record<string, string> = {
      'OpenAI-Beta': 'realtime=v1',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const WebSocketCtor = WebSocket as unknown as new (
      url: string,
      opts?: { headers?: Record<string, string> }
    ) => WebSocket;
    const ws = new WebSocketCtor(wsUrl, { headers });
    activeSocket = ws;

    ws.addEventListener('open', () => {
      if (activeSocket !== ws) return;
      emit({ type: 'status', message: '实时语音已连接，可以直接开口提问' });
      ws.send(
        JSON.stringify({
          type: 'session.update',
          session: {
            modalities: ['text', 'audio'],
            instructions: instructionsParts.join('\n\n'),
            voice: voice.realtimeVoice.trim() || 'alloy',
            input_audio_format: 'pcm16',
            output_audio_format: 'pcm16',
            input_audio_transcription: {
              model: voice.sttModel.trim() || 'whisper-1',
            },
            turn_detection: {
              type: 'server_vad',
              threshold: 0.5,
              prefix_padding_ms: 300,
              silence_duration_ms: 700,
            },
          },
        })
      );
    });

    ws.addEventListener('message', (event) => {
      if (activeSocket !== ws) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      const t = String(msg.type || '');

      if (t === 'input_audio_buffer.speech_started') {
        emit({ type: 'speech_started' });
      } else if (
        t === 'response.audio.delta' ||
        t === 'response.output_audio.delta'
      ) {
        const delta = msg.delta;
        if (typeof delta === 'string' && delta) {
          emit({ type: 'audio_delta', data: delta });
        }
      } else if (
        t === 'response.audio_transcript.delta' ||
        t === 'response.output_audio_transcript.delta'
      ) {
        const delta = msg.delta;
        if (typeof delta === 'string' && delta) {
          emit({ type: 'transcript_delta', data: delta });
        }
      } else if (
        t === 'response.audio_transcript.done' ||
        t === 'response.output_audio_transcript.done'
      ) {
        const transcript = msg.transcript;
        emit({
          type: 'transcript_done',
          data: typeof transcript === 'string' ? transcript : undefined,
        });
      } else if (t === 'conversation.item.input_audio_transcription.completed') {
        const transcript = msg.transcript;
        if (typeof transcript === 'string' && transcript.trim()) {
          emit({ type: 'user_transcript', data: transcript.trim() });
        }
      } else if (t === 'error') {
        const errObj = msg.error as { message?: string } | undefined;
        emit({
          type: 'error',
          message: errObj?.message || '实时语音服务返回错误',
        });
      }
    });

    ws.addEventListener('error', () => {
      if (activeSocket !== ws) return;
      emit({
        type: 'error',
        message: '实时语音 WebSocket 连接失败，请检查地址、网络、模型名称与 API Key。',
      });
    });

    ws.addEventListener('close', (ev) => {
      if (activeSocket !== ws) return;
      activeSocket = null;
      const reason = ev.reason ? ` (${ev.reason})` : '';
      emit({ type: 'closed', message: `实时语音连接已断开${reason}` });
      activeEmitter = null;
    });
  } catch (err) {
    emit({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    activeSocket = null;
    activeEmitter = null;
  }
}
