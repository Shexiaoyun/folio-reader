export function cleanTextForSpeech(raw: string): string {
  if (!raw) return '';
  return raw
    // Replace fenced code blocks with a brief spoken placeholder
    .replace(/```[\s\S]*?```/g, '（此处为代码片段）')
    // Remove inline code backticks but keep readable identifier
    .replace(/`([^`]+)`/g, '$1')
    // Convert markdown links [text](url) -> text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Remove images ![alt](url)
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    // Remove HTML tags
    .replace(/<[^>]+>/g, ' ')
    // Remove markdown headings / blockquote markers / list bullets
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    // Remove bold / italic / strikethrough markers
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    // Remove horizontal rules
    .replace(/^\s*[-*_]{3,}\s*$/gm, ' ')
    // Collapse excess whitespace
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractCompleteSentences(buffer: string): {
  sentences: string[];
  remainder: string;
} {
  const sentences: string[] = [];
  let remaining = buffer;

  // Match sentence boundaries (Chinese & English punctuation or double newlines)
  const regex = /^([\s\S]*?(?:[。！？；!?;]+|\n{2,}))([\s\S]*)$/;
  while (true) {
    const match = regex.exec(remaining);
    if (!match) break;
    const candidate = match[1].trim();
    const rest = match[2];
    // Avoid emitting tiny fragments like "1." unless substantial
    if (candidate.length >= 6) {
      sentences.push(candidate);
      remaining = rest;
    } else {
      break;
    }
  }

  return { sentences, remainder: remaining };
}

/**
 * Splits long text into natural, low-latency chunks for TTS synthesis.
 * Keeps the first chunk short so time-to-first-audio stays fast even on local models like CosyVoice2.
 */
export function splitTextForSpeech(raw: string, maxChunkLen = 65): string[] {
  const cleaned = cleanTextForSpeech(raw);
  if (!cleaned) return [];
  if (cleaned.length <= maxChunkLen) return [cleaned];

  const hardLimit = Math.max(24, maxChunkLen);
  const firstLimit = Math.min(hardLimit, 42);

  // Split by strong sentence punctuation first while keeping punctuation attached
  const sentenceParts = cleaned
    .split(/(?<=[。！？；!?;])/)
    .map((s) => s.trim())
    .filter(Boolean);

  const atomic: string[] = [];
  for (const part of sentenceParts) {
    if (part.length <= hardLimit) {
      atomic.push(part);
      continue;
    }
    // Fall back to clause punctuation for very long sentences
    const clauses = part
      .split(/(?<=[，、：,:])/)
      .map((c) => c.trim())
      .filter(Boolean);
    let buf = '';
    for (const clause of clauses) {
      if (clause.length > hardLimit) {
        if (buf) {
          atomic.push(buf);
          buf = '';
        }
        for (let i = 0; i < clause.length; i += hardLimit) {
          atomic.push(clause.slice(i, i + hardLimit));
        }
        continue;
      }
      if (!buf) {
        buf = clause;
      } else if (buf.length + clause.length <= hardLimit) {
        buf += clause;
      } else {
        atomic.push(buf);
        buf = clause;
      }
    }
    if (buf) atomic.push(buf);
  }

  // Merge tiny neighboring sentences (except keep first chunk short for fast start)
  const chunks: string[] = [];
  let current = '';
  for (const piece of atomic) {
    const targetLimit = chunks.length === 0 ? firstLimit : hardLimit;
    if (!current) {
      current = piece;
    } else if (current.length < 14 || current.length + piece.length <= targetLimit) {
      if (current.length + piece.length <= hardLimit) {
        current += piece;
      } else {
        chunks.push(current);
        current = piece;
      }
    } else {
      chunks.push(current);
      current = piece;
    }
  }
  if (current) chunks.push(current);

  return chunks;
}
