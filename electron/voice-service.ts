import type { AiSettings, VoiceSettings } from '../shared/types';

const activeTtsControllers = new Map<string, AbortController>();

function normalizeApiEndpoint(baseUrl: string, suffix: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '');
  if (!cleaned) {
    throw new Error('请先在设置中填写语音接口地址（Base URL）');
  }
  if (cleaned.endsWith(suffix)) return cleaned;
  return `${cleaned}${suffix}`;
}

export function abortTtsRequest(requestId: string): void {
  const ctrl = activeTtsControllers.get(requestId);
  if (ctrl) {
    ctrl.abort();
    activeTtsControllers.delete(requestId);
  }
}

export function abortAllTts(): void {
  for (const ctrl of activeTtsControllers.values()) {
    ctrl.abort();
  }
  activeTtsControllers.clear();
}

export async function transcribeAudio(
  voice: VoiceSettings,
  ai: AiSettings,
  payload: {
    audioBytes: Uint8Array;
    mimeType: string;
    fileName?: string;
  }
): Promise<{ text: string }> {
  const baseUrl = voice.sttReuseAiConfig ? ai.baseUrl : voice.sttBaseUrl;
  const apiKey = voice.sttReuseAiConfig ? ai.apiKey : voice.sttApiKey;
  const model = voice.sttModel.trim() || 'whisper-1';

  const endpoint = normalizeApiEndpoint(baseUrl, '/audio/transcriptions');

  const safeBytes = new Uint8Array(payload.audioBytes.byteLength);
  safeBytes.set(payload.audioBytes);
  const mime = payload.mimeType || 'audio/webm';
  const ext = mime.includes('wav')
    ? 'wav'
    : mime.includes('mp4') || mime.includes('m4a')
    ? 'm4a'
    : mime.includes('ogg')
    ? 'ogg'
    : 'webm';

  const form = new FormData();
  form.append(
    'file',
    new Blob([safeBytes], { type: mime }),
    payload.fileName || `recording.${ext}`
  );
  form.append('model', model);
  if (voice.sttLanguage.trim()) {
    form.append('language', voice.sttLanguage.trim());
  }

  const headers: Record<string, string> = {};
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: form,
    });
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    if (/:8000\b/.test(endpoint)) {
      throw new Error(
        `无法连接本地 Faster-Whisper 语音识别服务 (${endpoint})，请前往「设置 → 本地服务」点击启动，或勾选启动 Folio 时自动拉起。`
      );
    }
    throw new Error(`无法连接语音识别接口 (${endpoint})：${raw}`);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 404) {
      throw new Error(
        `语音识别接口返回 404：当前地址「${endpoint}」不支持 /audio/transcriptions。很多对话模型中转/厂商不提供 STT，请在「设置 → 语音交流 → 语音识别」取消勾选复用 AI 配置，改用 OpenAI / 硅基流动 / Groq 或本地 Whisper 服务。`
      );
    }
    throw new Error(
      `语音识别接口错误 (${res.status}): ${errText.slice(0, 320) || res.statusText}`
    );
  }

  const data = (await res.json()) as { text?: string; error?: { message?: string } };
  if (data.error?.message) {
    throw new Error(data.error.message);
  }
  return { text: (data.text ?? '').trim() };
}

export async function synthesizeSpeech(
  voice: VoiceSettings,
  ai: AiSettings,
  payload: {
    requestId: string;
    text: string;
  }
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const baseUrl = voice.ttsReuseAiConfig ? ai.baseUrl : voice.ttsBaseUrl;
  const apiKey = voice.ttsReuseAiConfig ? ai.apiKey : voice.ttsApiKey;
  const endpoint = normalizeApiEndpoint(baseUrl, '/audio/speech');

  const controller = new AbortController();
  activeTtsControllers.set(payload.requestId, controller);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }

    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: voice.ttsModel.trim() || 'tts-1',
          voice: voice.ttsVoice.trim() || 'alloy',
          input: payload.text.slice(0, 4096),
          speed: Math.max(0.5, Math.min(2.0, Number(voice.ttsRate) || 1.0)),
          response_format: 'mp3',
        }),
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') throw err;
      const raw = err instanceof Error ? err.message : String(err);
      if (/:9880\b/.test(endpoint)) {
        throw new Error(
          `无法连接本地 CosyVoice2 服务 (${endpoint})，请前往「设置 → 本地服务」启动。`
        );
      }
      if (/:8880\b/.test(endpoint)) {
        throw new Error(
          `无法连接本地 Kokoro 服务 (${endpoint})，请前往「设置 → 本地服务」启动。`
        );
      }
      throw new Error(`无法连接语音合成接口 (${endpoint})：${raw}`);
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `语音合成接口错误 (${res.status}): ${errText.slice(0, 320) || res.statusText}`
      );
    }

    const arr = await res.arrayBuffer();
    return {
      bytes: new Uint8Array(arr),
      mimeType: res.headers.get('content-type') || 'audio/mpeg',
    };
  } finally {
    activeTtsControllers.delete(payload.requestId);
  }
}
