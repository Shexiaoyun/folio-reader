import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { app } from 'electron';
import {
  AiChatMessage,
  Annotation,
  AppSettings,
  BookFormat,
  BookRecord,
  BookTranslations,
  DEFAULT_SETTINGS,
  PageTranslation,
  SelectionTranslation,
} from '../shared/types';

let cachedDataDir: string | null = null;

export function getDefaultDataDir(): string {
  return path.join(app.getPath('userData'), 'folio-data');
}

function getConfigDir(): string {
  return getDefaultDataDir();
}

function getSettingsPath(): string {
  return path.join(getConfigDir(), 'settings.json');
}

export async function getDataDir(): Promise<string> {
  if (cachedDataDir) return cachedDataDir;
  const saved = await readJson<Partial<AppSettings>>(getSettingsPath(), {});
  const custom = saved.dataDir?.trim();
  cachedDataDir = custom ? path.resolve(custom) : getDefaultDataDir();
  return cachedDataDir;
}

async function getAnnotationsDir(): Promise<string> {
  return path.join(await getDataDir(), 'annotations');
}

async function getChatsDir(): Promise<string> {
  return path.join(await getDataDir(), 'chats');
}

async function getTranslationsDir(): Promise<string> {
  return path.join(await getDataDir(), 'translations');
}

async function getLibraryPath(): Promise<string> {
  return path.join(await getDataDir(), 'library.json');
}

async function ensureDirs(): Promise<void> {
  await fs.mkdir(getConfigDir(), { recursive: true });
  await fs.mkdir(await getDataDir(), { recursive: true });
  await fs.mkdir(await getAnnotationsDir(), { recursive: true });
  await fs.mkdir(await getChatsDir(), { recursive: true });
  await fs.mkdir(await getTranslationsDir(), { recursive: true });
}

async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(filePath: string, data: unknown): Promise<void> {
  await ensureDirs();
  const tmpPath = `${filePath}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  await fs.rename(tmpPath, filePath);
}

export function detectFormat(filePath: string): BookFormat | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.epub') return 'epub';
  if (ext === '.txt') return 'txt';
  if (ext === '.md' || ext === '.markdown') return 'md';
  return null;
}

export async function getSettings(): Promise<AppSettings> {
  const saved = await readJson<Partial<AppSettings>>(getSettingsPath(), {});
  const resolvedDir = saved.dataDir?.trim()
    ? path.resolve(saved.dataDir.trim())
    : getDefaultDataDir();
  cachedDataDir = resolvedDir;
  return {
    ai: { ...DEFAULT_SETTINGS.ai, ...(saved.ai ?? {}) },
    voice: { ...DEFAULT_SETTINGS.voice, ...(saved.voice ?? {}) },
    trilium: { ...DEFAULT_SETTINGS.trilium, ...(saved.trilium ?? {}) },
    theme: saved.theme ?? DEFAULT_SETTINGS.theme,
    fontSize: saved.fontSize ?? DEFAULT_SETTINGS.fontSize,
    defaultPdfZoom: saved.defaultPdfZoom ?? DEFAULT_SETTINGS.defaultPdfZoom,
    sidebarWidth: saved.sidebarWidth ?? DEFAULT_SETTINGS.sidebarWidth,
    translationTargetLang: saved.translationTargetLang ?? DEFAULT_SETTINGS.translationTargetLang,
    dataDir: saved.dataDir?.trim() ? path.resolve(saved.dataDir.trim()) : undefined,
  };
}

export async function saveSettings(partial: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getSettings();
  const nextDataDir =
    'dataDir' in partial
      ? partial.dataDir?.trim()
        ? path.resolve(partial.dataDir.trim())
        : undefined
      : current.dataDir;
  const merged: AppSettings = {
    ai: { ...current.ai, ...(partial.ai ?? {}) },
    voice: { ...current.voice, ...(partial.voice ?? {}) },
    trilium: { ...current.trilium, ...(partial.trilium ?? {}) },
    theme: partial.theme ?? current.theme,
    fontSize: partial.fontSize ?? current.fontSize,
    defaultPdfZoom: partial.defaultPdfZoom ?? current.defaultPdfZoom,
    sidebarWidth: partial.sidebarWidth ?? current.sidebarWidth,
    translationTargetLang:
      partial.translationTargetLang ?? current.translationTargetLang ?? DEFAULT_SETTINGS.translationTargetLang,
    dataDir: nextDataDir,
  };
  await writeJson(getSettingsPath(), merged);
  cachedDataDir = nextDataDir ?? getDefaultDataDir();
  return merged;
}

export async function setDataDir(
  nextDirInput: string | null,
  migrateExisting: boolean
): Promise<{ dataDir: string; isCustom: boolean; migratedFiles: number }> {
  const oldDir = await getDataDir();
  const targetDir = nextDirInput?.trim()
    ? path.resolve(nextDirInput.trim())
    : getDefaultDataDir();

  // Verify target directory is creatable and writable
  await fs.mkdir(targetDir, { recursive: true });
  const probe = path.join(targetDir, `.folio-write-test-${Date.now()}`);
  await fs.writeFile(probe, 'ok', 'utf-8');
  await fs.unlink(probe);

  let migratedFiles = 0;
  if (migrateExisting && path.resolve(oldDir).toLowerCase() !== path.resolve(targetDir).toLowerCase()) {
    const oldLib = path.join(oldDir, 'library.json');
    const newLib = path.join(targetDir, 'library.json');
    try {
      await fs.copyFile(oldLib, newLib);
      migratedFiles++;
    } catch {
      // no library.json yet
    }

    for (const sub of ['annotations', 'chats', 'translations']) {
      const srcSub = path.join(oldDir, sub);
      const dstSub = path.join(targetDir, sub);
      await fs.mkdir(dstSub, { recursive: true });
      try {
        const files = await fs.readdir(srcSub);
        for (const f of files) {
          if (!f.endsWith('.json')) continue;
          await fs.copyFile(path.join(srcSub, f), path.join(dstSub, f));
          migratedFiles++;
        }
      } catch {
        // subfolder may not exist yet
      }
    }
  }

  const isCustom =
    path.resolve(targetDir).toLowerCase() !== path.resolve(getDefaultDataDir()).toLowerCase();
  await saveSettings({ dataDir: isCustom ? targetDir : undefined });
  cachedDataDir = targetDir;

  return { dataDir: targetDir, isCustom, migratedFiles };
}

export async function listBooks(): Promise<BookRecord[]> {
  const books = await readJson<BookRecord[]>(await getLibraryPath(), []);
  return books.sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
}

export async function addOrGetBook(filePath: string): Promise<BookRecord> {
  const format = detectFormat(filePath);
  if (!format) {
    throw new Error(`不支持的文件格式：${path.extname(filePath) || '未知'}`);
  }
  const stat = await fs.stat(filePath);
  const resolved = path.resolve(filePath);
  const books = await readJson<BookRecord[]>(await getLibraryPath(), []);
  const existing = books.find((b) => path.resolve(b.filePath).toLowerCase() === resolved.toLowerCase());
  const now = new Date().toISOString();

  if (existing) {
    existing.lastOpenedAt = now;
    existing.fileSize = stat.size;
    await writeJson(await getLibraryPath(), books);
    return existing;
  }

  const baseName = path.basename(resolved, path.extname(resolved));
  const record: BookRecord = {
    id: crypto.randomUUID(),
    title: baseName,
    author: '',
    format,
    filePath: resolved,
    fileSize: stat.size,
    addedAt: now,
    lastOpenedAt: now,
    progress: 0,
  };
  books.push(record);
  await writeJson(await getLibraryPath(), books);
  return record;
}

export async function updateBook(
  bookId: string,
  patch: Partial<Omit<BookRecord, 'id' | 'addedAt'>>
): Promise<BookRecord | null> {
  const books = await readJson<BookRecord[]>(await getLibraryPath(), []);
  const idx = books.findIndex((b) => b.id === bookId);
  if (idx === -1) return null;
  books[idx] = { ...books[idx], ...patch };
  await writeJson(await getLibraryPath(), books);
  return books[idx];
}

export async function removeBook(bookId: string): Promise<void> {
  const books = await readJson<BookRecord[]>(await getLibraryPath(), []);
  const filtered = books.filter((b) => b.id !== bookId);
  await writeJson(await getLibraryPath(), filtered);
}

export async function listAnnotations(bookId: string): Promise<Annotation[]> {
  const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '');
  const list = await readJson<Annotation[]>(
    path.join(await getAnnotationsDir(), `${safeId}.json`),
    []
  );
  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function saveAnnotations(bookId: string, list: Annotation[]): Promise<void> {
  const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '');
  await writeJson(path.join(await getAnnotationsDir(), `${safeId}.json`), list);
}

export async function upsertAnnotation(annotation: Annotation): Promise<Annotation[]> {
  const list = await listAnnotations(annotation.bookId);
  const idx = list.findIndex((a) => a.id === annotation.id);
  if (idx >= 0) {
    list[idx] = annotation;
  } else {
    list.unshift(annotation);
  }
  await saveAnnotations(annotation.bookId, list);
  return list;
}

export async function deleteAnnotation(bookId: string, annotationId: string): Promise<Annotation[]> {
  const list = await listAnnotations(bookId);
  const next = list.filter((a) => a.id !== annotationId);
  await saveAnnotations(bookId, next);
  return next;
}

export async function listChats(bookId: string): Promise<AiChatMessage[]> {
  const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '');
  return readJson<AiChatMessage[]>(path.join(await getChatsDir(), `${safeId}.json`), []);
}

export async function saveChats(bookId: string, messages: AiChatMessage[]): Promise<void> {
  const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '');
  await writeJson(path.join(await getChatsDir(), `${safeId}.json`), messages);
}

export async function getBookTranslations(bookId: string): Promise<BookTranslations> {
  const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '');
  const data = await readJson<Partial<BookTranslations>>(
    path.join(await getTranslationsDir(), `${safeId}.json`),
    {}
  );
  return {
    pages: data.pages && typeof data.pages === 'object' ? data.pages : {},
    selections: Array.isArray(data.selections) ? data.selections : [],
  };
}

async function writeBookTranslations(bookId: string, data: BookTranslations): Promise<void> {
  const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '');
  await writeJson(path.join(await getTranslationsDir(), `${safeId}.json`), data);
}

export async function savePageTranslation(
  bookId: string,
  entry: PageTranslation
): Promise<BookTranslations> {
  const current = await getBookTranslations(bookId);
  current.pages[entry.key] = entry;
  await writeBookTranslations(bookId, current);
  return current;
}

export async function deletePageTranslation(
  bookId: string,
  key: string
): Promise<BookTranslations> {
  const current = await getBookTranslations(bookId);
  delete current.pages[key];
  await writeBookTranslations(bookId, current);
  return current;
}

export async function saveSelectionTranslations(
  bookId: string,
  selections: SelectionTranslation[]
): Promise<BookTranslations> {
  const current = await getBookTranslations(bookId);
  current.selections = selections.filter((s) => !s.isLoading && !s.error);
  await writeBookTranslations(bookId, current);
  return current;
}
