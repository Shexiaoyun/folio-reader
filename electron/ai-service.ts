import type { AiSettings, AiStreamChunkEvent, AiStreamRequest } from '../shared/types';
import {
  getBookOverview,
  hasBookIndex,
  readBookEntry,
  searchBookEntries,
} from './book-index';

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

function normalizeModelsEndpoint(baseUrl: string): string {
  let trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('请先填写接口地址（Base URL）');
  }
  trimmed = trimmed.replace(/\/chat\/completions$/i, '');
  trimmed = trimmed.replace(/\/audio\/(transcriptions|speech)$/i, '');
  if (trimmed.endsWith('/models')) {
    return trimmed;
  }
  return `${trimmed}/models`;
}

export async function fetchAvailableModels(
  baseUrl: string,
  apiKey: string
): Promise<{ ok: boolean; models: string[]; error?: string }> {
  let endpoint: string;
  try {
    endpoint = normalizeModelsEndpoint(baseUrl);
  } catch (err) {
    return { ok: false, models: [], error: err instanceof Error ? err.message : String(err) };
  }

  try {
    const headers: Record<string, string> = {};
    if (apiKey.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const res = await fetch(endpoint, { headers, signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return {
        ok: false,
        models: [],
        error: `接口不支持或返回错误 (${res.status}): ${body.slice(0, 200) || res.statusText}`,
      };
    }

    const json = (await res.json()) as {
      data?: Array<{ id?: string; name?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };
    const rawList = Array.isArray(json.data)
      ? json.data
      : Array.isArray(json.models)
      ? json.models
      : [];
    const ids = Array.from(
      new Set(
        rawList
          .map((item) => (typeof item.id === 'string' ? item.id : item.name || '').trim())
          .filter(Boolean)
      )
    ).sort((a, b) => a.localeCompare(b));

    if (ids.length === 0) {
      return { ok: false, models: [], error: '接口返回成功但未包含模型列表' };
    }
    return { ok: true, models: ids };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function abortAiStream(requestId: string): void {
  const ctrl = activeControllers.get(requestId);
  if (ctrl) {
    ctrl.abort();
    activeControllers.delete(requestId);
  }
}

interface ToolCallItem {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface ChatApiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content:
    | string
    | null
    | Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      >;
  tool_calls?: ToolCallItem[];
  tool_call_id?: string;
  name?: string;
}

const AGENT_TOOLS = [
  {
    type: 'function' as const,
    function: {
      name: 'get_book_overview',
      description: '查看当前书籍的索引概况、总页数/章节数及部分目录标签。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'search_book',
      description:
        '在整本书中检索与给定关键词或术语相关的段落，返回最相关的页面/章节编号与摘录片段。适合查找前文定义、相关例子或概念呼应。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '要搜索的关键词、术语或短语',
          },
          max_results: {
            type: 'number',
            description: '最多返回的结果数量（1-8，默认 5）',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'read_page',
      description:
        '读取书籍中某一页或某一个章节片段的完整正文（传入来自 search_book 或 get_book_overview 的 index 编号）。',
      parameters: {
        type: 'object',
        properties: {
          index: {
            type: 'number',
            description: '要读取的页码或片段编号（从 1 开始）',
          },
        },
        required: ['index'],
      },
    },
  },
];

function buildSystemPrompt(settings: AiSettings, req: AiStreamRequest): string {
  const intensity = settings.agentIntensity ?? 'medium';
  const parts: string[] = [];

  if (settings.systemPrompt.trim()) {
    parts.push(settings.systemPrompt.trim());
  }

  parts.push(`当前正在阅读的书籍：《${req.bookTitle}》`);
  if (req.locationLabel) {
    parts.push(`当前位置：${req.locationLabel}`);
  }

  if (intensity === 'low') {
    parts.push(
      '【模式：低强度 · 省 Token】请仅针对用户提供的选中内容或问题进行精准、简明扼要的解释，避免展开无关扩展。'
    );
  } else if (intensity === 'medium') {
    parts.push(
      '【模式：中强度 · 整页精读】下面提供了当前页/当前章节的完整正文，请充分结合上下文准确解释用户选中的段落、术语或问题。'
    );
    const pageBody = (req.pageText || req.context || '').trim();
    if (pageBody) {
      parts.push(`当前页/章正文：\n"""\n${pageBody.slice(0, 8000)}\n"""`);
    }
  } else {
    parts.push(
      '【模式：高强度 · Agent 深度检索】你可以主动调用工具 `search_book`、`read_page`、`get_book_overview` 在整本书中查找相关定义、前文铺垫、后续用例或交叉引用。请先检索并阅读必要的相关页面，再给出有理有据、注明来源页码/章节的深入解释。'
    );
    const pageBody = (req.pageText || req.context || '').trim();
    if (pageBody) {
      parts.push(`当前页/章正文（供初步参考）：\n"""\n${pageBody.slice(0, 6000)}\n"""`);
    }
  }

  return parts.join('\n\n');
}

function buildUserHistory(req: AiStreamRequest): ChatApiMessage[] {
  return req.messages.map((m) => {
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
  });
}

async function readStreamResponse(
  response: Response,
  requestId: string,
  sources: string[],
  onChunk: (event: AiStreamChunkEvent) => void
): Promise<void> {
  const contentType = response.headers.get('content-type') || '';

  if (!contentType.includes('text/event-stream') && response.body) {
    const text = await response.text();
    try {
      const json = JSON.parse(text) as {
        choices?: Array<{ message?: { content?: string } }>;
        error?: { message?: string };
      };
      if (json.error?.message) throw new Error(json.error.message);
      const content = json.choices?.[0]?.message?.content ?? '';
      if (content) {
        onChunk({ requestId, delta: content, done: false });
      }
      onChunk({
        requestId,
        delta: '',
        done: true,
        sources: sources.length > 0 ? sources : undefined,
      });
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
      if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) {
        continue;
      }
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') {
        onChunk({
          requestId,
          delta: '',
          done: true,
          sources: sources.length > 0 ? sources : undefined,
        });
        return;
      }
      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{
            delta?: { content?: string };
            message?: { content?: string };
          }>;
          error?: { message?: string };
        };
        if (parsed.error?.message) throw new Error(parsed.error.message);
        const delta =
          parsed.choices?.[0]?.delta?.content ??
          parsed.choices?.[0]?.message?.content ??
          '';
        if (delta) {
          onChunk({ requestId, delta, done: false });
        }
      } catch (parseErr) {
        if (parseErr instanceof SyntaxError) continue;
        throw parseErr;
      }
    }
  }

  onChunk({
    requestId,
    delta: '',
    done: true,
    sources: sources.length > 0 ? sources : undefined,
  });
}

async function runHighIntensityAgent(
  endpoint: string,
  headers: Record<string, string>,
  settings: AiSettings,
  req: AiStreamRequest,
  signal: AbortSignal,
  onChunk: (event: AiStreamChunkEvent) => void
): Promise<void> {
  const sourcesSet = new Set<string>();
  const apiMessages: ChatApiMessage[] = [
    { role: 'system', content: buildSystemPrompt(settings, req) },
    ...buildUserHistory(req),
  ];

  const temperature = Number.isFinite(settings.temperature) ? settings.temperature : 0.4;
  const maxSteps = 5;

  if (req.locationLabel) {
    sourcesSet.add(req.locationLabel);
  }

  // Fallback helper if model rejects tool-calling
  const fallbackWithLocalSearch = async () => {
    const querySeed = (
      req.selectedText ||
      req.messages[req.messages.length - 1]?.content ||
      ''
    ).slice(0, 80);
    onChunk({
      requestId: req.requestId,
      delta: '',
      done: false,
      status: '当前模型不支持工具调用，改为本地全文检索相关段落…',
    });
    const hits = searchBookEntries(req.bookId, querySeed, 4, req.currentPageNumber);
    if (hits.length > 0) {
      for (const h of hits) sourcesSet.add(h.label);
      const extra = hits
        .map((h) => `【${h.label}】${h.snippet}`)
        .join('\n\n');
      apiMessages[0] = {
        role: 'system',
        content: `${buildSystemPrompt(settings, req)}\n\n以下是从全书中检索到的相关文段：\n${extra}`,
      };
    }
    const finalRes = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: settings.model.trim(),
        messages: apiMessages,
        temperature,
        stream: true,
      }),
    });
    if (!finalRes.ok) {
      const errorText = await finalRes.text().catch(() => '');
      throw new Error(
        `AI 接口返回错误 (${finalRes.status}): ${errorText.slice(0, 400) || finalRes.statusText}`
      );
    }
    await readStreamResponse(finalRes, req.requestId, Array.from(sourcesSet), onChunk);
  };

  for (let step = 0; step < maxSteps; step++) {
    onChunk({
      requestId: req.requestId,
      delta: '',
      done: false,
      status:
        step === 0
          ? 'Agent 正在分析问题并检索相关文段…'
          : `Agent 第 ${step + 1} 轮推理与查证中…`,
    });

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: settings.model.trim(),
        messages: apiMessages,
        tools: AGENT_TOOLS,
        tool_choice: 'auto',
        temperature,
        stream: false,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      const lower = errorText.toLowerCase();
      if (
        response.status === 400 &&
        (lower.includes('tool') || lower.includes('function'))
      ) {
        await fallbackWithLocalSearch();
        return;
      }
      throw new Error(
        `AI 接口返回错误 (${response.status}): ${errorText.slice(0, 400) || response.statusText}`
      );
    }

    const json = (await response.json()) as {
      choices?: Array<{
        message?: {
          role?: 'assistant';
          content?: string | null;
          tool_calls?: ToolCallItem[];
        };
      }>;
      error?: { message?: string };
    };
    if (json.error?.message) {
      throw new Error(json.error.message);
    }

    const msg = json.choices?.[0]?.message;
    const toolCalls = msg?.tool_calls;

    if (!toolCalls || toolCalls.length === 0) {
      const finalText = msg?.content ?? '';
      onChunk({
        requestId: req.requestId,
        delta: finalText,
        done: true,
        status: undefined,
        sources: Array.from(sourcesSet),
      });
      return;
    }

    apiMessages.push({
      role: 'assistant',
      content: msg.content ?? null,
      tool_calls: toolCalls,
    });

    for (const tc of toolCalls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
      } catch {
        args = {};
      }

      let toolOutput: unknown;
      if (tc.function.name === 'get_book_overview') {
        onChunk({
          requestId: req.requestId,
          delta: '',
          done: false,
          status: 'Agent 正在查看全书目录与索引概况…',
        });
        toolOutput = getBookOverview(req.bookId);
      } else if (tc.function.name === 'search_book') {
        const query = String(args.query || '');
        const maxResults = Number(args.max_results) || 5;
        onChunk({
          requestId: req.requestId,
          delta: '',
          done: false,
          status: `Agent 正在全书搜索「${query.slice(0, 24)}」…`,
        });
        const hits = searchBookEntries(req.bookId, query, maxResults);
        for (const h of hits) sourcesSet.add(h.label);
        toolOutput = { query, hitCount: hits.length, hits };
      } else if (tc.function.name === 'read_page') {
        const idx = Number(args.index);
        onChunk({
          requestId: req.requestId,
          delta: '',
          done: false,
          status: `Agent 正在阅读第 ${idx} 页/片段…`,
        });
        const entry = readBookEntry(req.bookId, idx);
        if (entry.found && entry.label) sourcesSet.add(entry.label);
        toolOutput = entry;
      } else {
        toolOutput = { error: `未知工具: ${tc.function.name}` };
      }

      apiMessages.push({
        role: 'tool',
        tool_call_id: tc.id,
        name: tc.function.name,
        content: JSON.stringify(toolOutput),
      });
    }
  }

  // Max tool steps reached — stream final synthesis
  onChunk({
    requestId: req.requestId,
    delta: '',
    done: false,
    status: 'Agent 正在整理查证结果并生成解释…',
  });
  const finalRes = await fetch(endpoint, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model: settings.model.trim(),
      messages: [
        ...apiMessages,
        {
          role: 'user',
          content: '请基于以上已查阅的书中文段，给出完整、清晰的最终解释，并标注参考来源。',
        },
      ],
      temperature,
      stream: true,
    }),
  });
  if (!finalRes.ok) {
    const errorText = await finalRes.text().catch(() => '');
    throw new Error(
      `AI 接口返回错误 (${finalRes.status}): ${errorText.slice(0, 400) || finalRes.statusText}`
    );
  }
  await readStreamResponse(finalRes, req.requestId, Array.from(sourcesSet), onChunk);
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

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (settings.apiKey.trim()) {
    headers.Authorization = `Bearer ${settings.apiKey.trim()}`;
  }

  const intensity = settings.agentIntensity ?? 'medium';

  try {
    if (intensity === 'high' && hasBookIndex(req.bookId)) {
      await runHighIntensityAgent(
        endpoint,
        headers,
        settings,
        req,
        controller.signal,
        onChunk
      );
      return;
    }

    const sources: string[] = [];
    if (intensity === 'medium' && req.locationLabel) {
      sources.push(req.locationLabel);
    }

    const apiMessages: ChatApiMessage[] = [
      { role: 'system', content: buildSystemPrompt(settings, req) },
      ...buildUserHistory(req),
    ];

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

    await readStreamResponse(response, req.requestId, sources, onChunk);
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

export async function translateContent(
  settings: AiSettings,
  payload: {
    text?: string;
    imageDataUrl?: string;
    targetLang: string;
    mode: 'page' | 'selection';
    bookTitle?: string;
  }
): Promise<{ ok: boolean; text?: string; error?: string }> {
  let endpoint: string;
  try {
    endpoint = normalizeChatEndpoint(settings.baseUrl);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const targetLang = payload.targetLang.trim() || '简体中文';
  const hasImage = Boolean(payload.imageDataUrl);
  const rawText = (payload.text ?? '').trim();
  if (!hasImage && !rawText) {
    return { ok: false, error: '没有可翻译的内容。' };
  }

  const sysPrompt =
    payload.mode === 'page'
      ? `你是专业的书籍翻译助手。请将用户提供的${hasImage ? '页面图片中的全部正文内容' : '文本'}忠实、流畅地翻译成${targetLang}。保持原有段落结构与标题层级，直接输出译文，不要添加解释、寒暄或多余说明。`
      : `你是精准的阅读翻译助手。请将用户选中的词句或段落准确、自然地翻译成${targetLang}。直接输出译文，不要添加多余寒暄。`;

  const userContent: ChatApiMessage['content'] = hasImage
    ? [
        {
          type: 'text',
          text: `请识别并完整翻译这页书籍图片中的所有正文内容为${targetLang}（${payload.bookTitle ? `书名：《${payload.bookTitle}》` : ''}保持分段）。`,
        },
        {
          type: 'image_url',
          image_url: { url: payload.imageDataUrl! },
        },
      ]
    : rawText.slice(0, 12000);

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (settings.apiKey.trim()) {
    headers.Authorization = `Bearer ${settings.apiKey.trim()}`;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: settings.model.trim() || 'gpt-4o-mini',
        messages: [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userContent },
        ],
        temperature: 0.2,
        stream: false,
      }),
    });
    clearTimeout(timer);

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (hasImage && (res.status === 400 || res.status === 422)) {
        return {
          ok: false,
          error: `图片翻译失败 (${res.status})：当前模型「${settings.model}」可能不支持图片输入，请在设置中切换到支持视觉的模型（如 gpt-4o-mini / gemini-2.5-flash / Qwen2.5-VL）。`,
        };
      }
      return {
        ok: false,
        error: `翻译接口错误 (${res.status}): ${errText.slice(0, 320) || res.statusText}`,
      };
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      error?: { message?: string };
    };
    if (json.error?.message) return { ok: false, error: json.error.message };
    const text = (json.choices?.[0]?.message?.content ?? '').trim();
    if (!text) return { ok: false, error: '接口返回了空的译文。' };
    return { ok: true, text };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
