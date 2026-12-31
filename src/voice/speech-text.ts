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
