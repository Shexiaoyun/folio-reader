import type { HighlightColor } from '../shared/types';

export const HIGHLIGHT_COLORS: Array<{
  id: HighlightColor;
  label: string;
  swatch: string;
  bg: string;
  underline: string;
}> = [
  {
    id: 'yellow',
    label: '暖黄',
    swatch: '#f4c542',
    bg: 'rgba(248, 214, 78, 0.38)',
    underline: '#d99b00',
  },
  {
    id: 'green',
    label: '青绿',
    swatch: '#57b37c',
    bg: 'rgba(87, 179, 124, 0.30)',
    underline: '#2f8f59',
  },
  {
    id: 'blue',
    label: '湖蓝',
    swatch: '#5298db',
    bg: 'rgba(82, 152, 219, 0.28)',
    underline: '#2c6fb3',
  },
  {
    id: 'pink',
    label: '绯红',
    swatch: '#e0748a',
    bg: 'rgba(224, 116, 138, 0.28)',
    underline: '#c24662',
  },
  {
    id: 'purple',
    label: '藤紫',
    swatch: '#9b7ed4',
    bg: 'rgba(155, 126, 212, 0.28)',
    underline: '#7353b5',
  },
];

export function getHighlightMeta(color: HighlightColor) {
  return HIGHLIGHT_COLORS.find((c) => c.id === color) ?? HIGHLIGHT_COLORS[0];
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

export function uid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getFormatBadge(format: string): { label: string; color: string } {
  switch (format) {
    case 'pdf':
      return { label: 'PDF', color: '#b5453c' };
    case 'epub':
      return { label: 'EPUB', color: '#2f6e5e' };
    case 'md':
      return { label: 'MD', color: '#3b629b' };
    default:
      return { label: 'TXT', color: '#6b645c' };
  }
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
