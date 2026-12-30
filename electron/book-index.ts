import type { BookIndexEntry } from '../shared/types';

interface IndexedBook {
  title: string;
  entries: BookIndexEntry[];
  updatedAt: number;
}

const indexStore = new Map<string, IndexedBook>();

export function setBookIndex(
  bookId: string,
  title: string,
  entries: BookIndexEntry[]
): void {
  indexStore.set(bookId, {
    title,
    entries: entries.filter((e) => e.text && e.text.trim().length > 0),
    updatedAt: Date.now(),
  });
}

export function clearBookIndex(bookId: string): void {
  indexStore.delete(bookId);
}

export function hasBookIndex(bookId: string): boolean {
  const b = indexStore.get(bookId);
  return Boolean(b && b.entries.length > 0);
}

export function getBookOverview(bookId: string): {
  indexed: boolean;
  title?: string;
  totalEntries: number;
  sampleLabels: Array<{ index: number; label: string; length: number }>;
} {
  const book = indexStore.get(bookId);
  if (!book || book.entries.length === 0) {
    return { indexed: false, totalEntries: 0, sampleLabels: [] };
  }
  const step = Math.max(1, Math.floor(book.entries.length / 40));
  const sampleLabels: Array<{ index: number; label: string; length: number }> = [];
  for (let i = 0; i < book.entries.length; i += step) {
    const e = book.entries[i];
    sampleLabels.push({ index: e.index, label: e.label, length: e.text.length });
    if (sampleLabels.length >= 40) break;
  }
  return {
    indexed: true,
    title: book.title,
    totalEntries: book.entries.length,
    sampleLabels,
  };
}

export function readBookEntry(
  bookId: string,
  index: number,
  maxChars = 4500
): { found: boolean; index: number; label?: string; text?: string } {
  const book = indexStore.get(bookId);
  if (!book) return { found: false, index };
  const entry = book.entries.find((e) => e.index === index);
  if (!entry) return { found: false, index };
  const clipped =
    entry.text.length > maxChars
      ? `${entry.text.slice(0, maxChars)}\n...(已截断，共 ${entry.text.length} 字)`
      : entry.text;
  return { found: true, index: entry.index, label: entry.label, text: clipped };
}

function tokenizeQuery(query: string): string[] {
  const raw = query
    .toLowerCase()
    .split(/[\s,，。；;、/\\|()（）"“”'‘’]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  const full = query.trim().toLowerCase();
  const terms = new Set<string>(raw);
  if (full.length >= 2 && full.length <= 24) {
    terms.add(full);
  }
  return Array.from(terms).slice(0, 8);
}

export interface SearchHit {
  index: number;
  label: string;
  score: number;
  snippet: string;
}

export function searchBookEntries(
  bookId: string,
  query: string,
  maxResults = 5,
  excludeIndex?: number
): SearchHit[] {
  const book = indexStore.get(bookId);
  if (!book || book.entries.length === 0) return [];
  const terms = tokenizeQuery(query);
  if (terms.length === 0) return [];

  const hits: SearchHit[] = [];

  for (const entry of book.entries) {
    if (excludeIndex !== undefined && entry.index === excludeIndex) continue;
    const lower = entry.text.toLowerCase();
    let score = 0;
    let firstPos = -1;

    for (const term of terms) {
      let pos = 0;
      let count = 0;
      while ((pos = lower.indexOf(term, pos)) !== -1 && count < 8) {
        if (firstPos === -1 || pos < firstPos) firstPos = pos;
        count++;
        pos += term.length;
      }
      if (count > 0) {
        // Exact longer term weighs more
        score += count * Math.min(term.length, 10) + (term.length >= 4 ? 6 : 2);
      }
    }

    if (score > 0 && firstPos >= 0) {
      const start = Math.max(0, firstPos - 140);
      const end = Math.min(entry.text.length, firstPos + 280);
      const snippet = `${start > 0 ? '…' : ''}${entry.text
        .slice(start, end)
        .replace(/\s+/g, ' ')
        .trim()}${end < entry.text.length ? '…' : ''}`;
      hits.push({
        index: entry.index,
        label: entry.label,
        score,
        snippet,
      });
    }
  }

  return hits
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(10, maxResults)));
}

export function buildTextEntriesFromRaw(rawText: string, chunkSize = 1800): BookIndexEntry[] {
  const cleaned = rawText.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];
  const paragraphs = cleaned.split(/\n{2,}/);
  const entries: BookIndexEntry[] = [];
  let buf = '';
  let idx = 1;
  let currentHeading = '';

  const flush = () => {
    const t = buf.trim();
    if (!t) return;
    const label = currentHeading ? `${currentHeading} (片段 ${idx})` : `片段 ${idx}`;
    entries.push({ index: idx, label, text: t });
    idx++;
    buf = '';
  };

  for (const para of paragraphs) {
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(para.trim());
    if (headingMatch) {
      if (buf.length > 300) flush();
      currentHeading = headingMatch[2].trim().slice(0, 32);
    }
    if (buf.length + para.length > chunkSize && buf.length > 200) {
      flush();
    }
    buf += `${para}\n\n`;
  }
  flush();
  return entries;
}
