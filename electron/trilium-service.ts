import {
  Annotation,
  BookRecord,
  TriliumPushResult,
  TriliumSettings,
  TriliumTestResult,
} from '../shared/types';

function normalizeBaseUrl(serverUrl: string): string {
  const cleaned = serverUrl.trim().replace(/\/+$/, '');
  if (!cleaned) {
    throw new Error('请先填写 Trilium 服务地址（例如 http://127.0.0.1:37840）');
  }
  return cleaned;
}

function buildHeaders(token: string): Record<string, string> {
  if (!token.trim()) {
    throw new Error('请先填写 Trilium ETAPI Token');
  }
  return {
    Authorization: token.trim(),
    'Content-Type': 'application/json',
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function plainTextToHtml(text: string): string {
  return escapeHtml(text)
    .split(/\r?\n\r?\n/)
    .map((p) => `<p>${p.replace(/\r?\n/g, '<br>')}</p>`)
    .join('\n');
}

async function triliumFetch<T>(
  settings: TriliumSettings,
  apiPath: string,
  init?: RequestInit
): Promise<T> {
  const baseUrl = normalizeBaseUrl(settings.serverUrl);
  const headers = {
    ...buildHeaders(settings.token),
    ...(init?.headers as Record<string, string> | undefined),
  };

  const res = await fetch(`${baseUrl}${apiPath}`, {
    ...init,
    headers,
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Trilium ETAPI 错误 (${res.status}): ${body.slice(0, 300) || res.statusText}`);
  }

  return (await res.json()) as T;
}

export async function testTriliumConnection(
  settings: TriliumSettings
): Promise<TriliumTestResult> {
  try {
    const info = await triliumFetch<{ appVersion?: string }>(settings, '/etapi/app-info');
    const parentId = settings.parentNoteId.trim() || 'root';
    let parentNoteTitle: string | undefined;
    try {
      const parent = await triliumFetch<{ title?: string }>(
        settings,
        `/etapi/notes/${encodeURIComponent(parentId)}`
      );
      parentNoteTitle = parent.title;
    } catch {
      return {
        ok: false,
        appVersion: info.appVersion,
        message: `已连接 Trilium ${info.appVersion ?? ''}，但找不到父笔记 ID "${parentId}"`,
      };
    }

    return {
      ok: true,
      appVersion: info.appVersion,
      parentNoteTitle,
      message: `连接成功！Trilium ${info.appVersion ?? ''}，目标父节点：${parentNoteTitle || parentId}`,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

interface CreateNoteResponse {
  note: {
    noteId: string;
    title: string;
  };
}

async function ensureBookParentNote(
  settings: TriliumSettings,
  book: BookRecord
): Promise<string> {
  const fallbackParent = settings.parentNoteId.trim() || 'root';
  if (!settings.groupByBook) {
    return fallbackParent;
  }

  if (book.triliumBookNoteId) {
    try {
      await triliumFetch(settings, `/etapi/notes/${encodeURIComponent(book.triliumBookNoteId)}`);
      return book.triliumBookNoteId;
    } catch {
      // Cached note no longer exists in Trilium; recreate below if enabled.
    }
  }

  if (!settings.autoCreateBookNote) {
    return fallbackParent;
  }

  const metaLines = [
    `<p><strong>书名：</strong>${escapeHtml(book.title)}</p>`,
    book.author ? `<p><strong>作者：</strong>${escapeHtml(book.author)}</p>` : '',
    `<p><strong>格式：</strong>${book.format.toUpperCase()}</p>`,
    `<p><strong>创建来源：</strong>Folio Reader</p>`,
  ]
    .filter(Boolean)
    .join('\n');

  const created = await triliumFetch<CreateNoteResponse>(settings, '/etapi/create-note', {
    method: 'POST',
    body: JSON.stringify({
      parentNoteId: fallbackParent,
      title: `《${book.title}》阅读笔记`,
      type: 'text',
      content: metaLines,
    }),
  });

  return created.note.noteId;
}

function buildAnnotationHtml(
  book: BookRecord,
  annotation: Annotation,
  includeAi: boolean
): string {
  const parts: string[] = [];
  const meta: string[] = [`<strong>来源：</strong>《${escapeHtml(book.title)}》`];
  if (annotation.location.label) {
    meta.push(`<strong>位置：</strong>${escapeHtml(annotation.location.label)}`);
  }
  meta.push(`<strong>时间：</strong>${escapeHtml(new Date(annotation.createdAt).toLocaleString('zh-CN'))}`);
  parts.push(`<p style="color:#666;font-size:0.9em;">${meta.join(' · ')}</p>`);

  if (annotation.text.trim()) {
    parts.push(`<h3>原文摘录</h3>\n<blockquote>${plainTextToHtml(annotation.text)}</blockquote>`);
  }

  if (annotation.note.trim()) {
    parts.push(`<h3>我的批注</h3>\n${plainTextToHtml(annotation.note)}`);
  }

  if (includeAi && annotation.aiExplanation?.trim()) {
    parts.push(`<h3>AI 解释</h3>\n${plainTextToHtml(annotation.aiExplanation)}`);
  }

  return parts.join('\n');
}

function buildNoteTitle(book: BookRecord, annotation: Annotation): string {
  const loc = annotation.location.label ? `[${annotation.location.label}] ` : '';
  const snippetSource = annotation.note.trim() || annotation.text.trim() || `${book.title} 笔记`;
  const singleLine = snippetSource.replace(/\s+/g, ' ').trim();
  const clipped = singleLine.length > 36 ? `${singleLine.slice(0, 36)}…` : singleLine;
  return `${loc}${clipped}`;
}

export async function pushAnnotationToTrilium(
  settings: TriliumSettings,
  book: BookRecord,
  annotation: Annotation
): Promise<TriliumPushResult> {
  try {
    const parentNoteId = await ensureBookParentNote(settings, book);
    const title = buildNoteTitle(book, annotation);
    const content = buildAnnotationHtml(book, annotation, settings.includeAiExplanation);

    const created = await triliumFetch<CreateNoteResponse>(settings, '/etapi/create-note', {
      method: 'POST',
      body: JSON.stringify({
        parentNoteId,
        title,
        type: 'text',
        content,
      }),
    });

    return {
      ok: true,
      noteId: created.note.noteId,
      bookNoteId: settings.groupByBook ? parentNoteId : book.triliumBookNoteId,
      title: created.note.title,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function pushQuickNoteToTrilium(
  settings: TriliumSettings,
  book: BookRecord,
  payload: {
    title: string;
    quote?: string;
    body: string;
    locationLabel?: string;
  }
): Promise<TriliumPushResult> {
  try {
    const parentNoteId = await ensureBookParentNote(settings, book);
    const parts: string[] = [];
    const meta = [`<strong>来源：</strong>《${escapeHtml(book.title)}》`];
    if (payload.locationLabel) {
      meta.push(`<strong>位置：</strong>${escapeHtml(payload.locationLabel)}`);
    }
    parts.push(`<p style="color:#666;font-size:0.9em;">${meta.join(' · ')}</p>`);
    if (payload.quote?.trim()) {
      parts.push(`<h3>原文摘录</h3>\n<blockquote>${plainTextToHtml(payload.quote)}</blockquote>`);
    }
    if (payload.body.trim()) {
      parts.push(`<h3>内容</h3>\n${plainTextToHtml(payload.body)}`);
    }

    const created = await triliumFetch<CreateNoteResponse>(settings, '/etapi/create-note', {
      method: 'POST',
      body: JSON.stringify({
        parentNoteId,
        title: payload.title.trim() || `《${book.title}》摘录`,
        type: 'text',
        content: parts.join('\n'),
      }),
    });

    return {
      ok: true,
      noteId: created.note.noteId,
      bookNoteId: settings.groupByBook ? parentNoteId : book.triliumBookNoteId,
      title: created.note.title,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function exportBookNotesToTrilium(
  settings: TriliumSettings,
  book: BookRecord,
  annotations: Annotation[]
): Promise<TriliumPushResult> {
  try {
    if (annotations.length === 0) {
      return { ok: false, error: '当前书籍还没有任何划线或批注。' };
    }
    const parentNoteId = await ensureBookParentNote(settings, book);
    const ordered = [...annotations].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    const sections = ordered.map((ann, idx) => {
      const heading = `<h2>${idx + 1}. ${escapeHtml(ann.location.label || '摘录')}</h2>`;
      return `${heading}\n${buildAnnotationHtml(book, ann, settings.includeAiExplanation)}`;
    });

    const content = [
      `<p>共导出 <strong>${ordered.length}</strong> 条笔记 · 导出时间：${escapeHtml(
        new Date().toLocaleString('zh-CN')
      )}</p>`,
      '<hr>',
      ...sections.join('\n<hr>\n').split('\n'),
    ].join('\n');

    const created = await triliumFetch<CreateNoteResponse>(settings, '/etapi/create-note', {
      method: 'POST',
      body: JSON.stringify({
        parentNoteId,
        title: `《${book.title}》笔记汇总 (${new Date().toLocaleDateString('zh-CN')})`,
        type: 'text',
        content,
      }),
    });

    return {
      ok: true,
      noteId: created.note.noteId,
      bookNoteId: settings.groupByBook ? parentNoteId : book.triliumBookNoteId,
      title: created.note.title,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
