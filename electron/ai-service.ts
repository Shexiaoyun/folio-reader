import { AiSettings, AiStreamChunkEvent, AiStreamRequest } from '../shared/types';

const activeControllers = new Map<string, AbortController>();

function normalizeChatEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('请先在设置中填写 AI 接口地址（Base URL）');
  }
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

export function abortAiStream(requestId: string): void {
  const ctrl = activeControllers.get(requestId);
  if (ctrl) {
    ctrl.abort();
    activeControllers.delete(requestId);
  }
}

export async function streamAiExplanation(
  settings: AiSettings,
  req: AiStreamRequest,
  onChunk: (event: AiStreamChunkEvent) => void
): Promise<void> {
  if (!settings.model.trim()) {
    onChunk({
      requestId: req.requestId,
      delta: '',
      done: true,
      error: '请先在设置中填写模型名称（例如 gpt-4o-mini / deepseek-chat / qwen2.5）。',
    });
    return;
  }

  let endpoint: string;
  try {
    endpoint = normalizeChatEndpoint(settings.baseUrl);
  } catch (err) {
    onChunk({
      requestId: req.requestId,
      delta: '',
      done: true,
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  const controller = new AbortController();
  activeControllers.set(req.requestId, controller);

  const systemParts = [settings.systemPrompt.trim()].filter(Boolean);
  systemParts.push(`当前正在阅读的书籍：《${req.bookTitle}》`);
  if (req.locationLabel) {
    systemParts.push(`当前位置：${req.locationLabel}`);
  }
  if (req.context && req.context.trim()) {
    systemParts.push(`相关上下文：\n"""\n${req.context.trim().slice(0, 2000)}\n"""`);
  }

  const apiMessages = [
    { role: 'system' as const, content: systemParts.join('\n\n') },
    ...req.messages.map((m) => {
      if (m.imageDataUrl && m.role === 'user') {
        return {
          role: m.role,
          content: [
            { type: 'text' as const, text: m.content },
            { type: 'image_url' as const, image_url: { url: m.imageDataUrl } },
          ],
        };
      }
      return { role: m.role, content: m.content };
    }),
  ];

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (settings.apiKey.trim()) {
    headers.Authorization = `Bearer ${settings.apiKey.trim()}`;
  }

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: settings.model.trim(),
        messages: apiMessages,
        temperature: Number.isFinite(settings.temperature) ? settings.temperature : 0.4,
        stream: true,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(
        `AI 接口返回错误 (${response.status}): ${errorText.slice(0, 400) || response.statusText}`
      );
    }

    const contentType = response.headers.get('content-type') || '';

    // Handle non-streaming JSON fallback gracefully (some local servers ignore stream: true)
    if (!contentType.includes('text/event-stream') && response.body) {
      const text = await response.text();
      try {
        const json = JSON.parse(text) as {
          choices?: Array<{ message?: { content?: string } }>;
          error?: { message?: string };
        };
        if (json.error?.message) {
          throw new Error(json.error.message);
        }
        const content = json.choices?.[0]?.message?.content ?? '';
        if (content) {
          onChunk({ requestId: req.requestId, delta: content, done: false });
        }
        onChunk({ requestId: req.requestId, delta: '', done: true });
        return;
      } catch (e) {
        if (e instanceof Error && e.message && !e.message.includes('JSON')) {
          throw e;
        }
        throw new Error(`无法解析 AI 响应：${text.slice(0, 300)}`);
      }
    }

    if (!response.body) {
      throw new Error('AI 接口未返回数据流');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(':')) continue;
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') {
          onChunk({ requestId: req.requestId, delta: '', done: true });
          return;
        }
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{
              delta?: { content?: string; reasoning_content?: string };
              message?: { content?: string };
            }>;
            error?: { message?: string };
          };
          if (parsed.error?.message) {
            throw new Error(parsed.error.message);
          }
          const delta =
            parsed.choices?.[0]?.delta?.content ??
            parsed.choices?.[0]?.message?.content ??
            '';
          if (delta) {
            onChunk({ requestId: req.requestId, delta, done: false });
          }
        } catch (parseErr) {
          if (parseErr instanceof SyntaxError) {
            continue;
          }
          throw parseErr;
        }
      }
    }

    onChunk({ requestId: req.requestId, delta: '', done: true });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') {
      onChunk({ requestId: req.requestId, delta: '', done: true });
      return;
    }
    onChunk({
      requestId: req.requestId,
      delta: '',
      done: true,
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    activeControllers.delete(req.requestId);
  }
}
