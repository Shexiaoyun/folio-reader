import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  FolderOpen,
  Search,
  Settings,
  Trash2,
  Sun,
  Moon,
  BookText,
} from 'lucide-react';
import type { AppSettings, BookRecord, ReaderTheme } from '../../shared/types';
import { formatFileSize, formatRelativeTime, getFormatBadge } from '../utils';

interface LibraryViewProps {
  books: BookRecord[];
  settings: AppSettings;
  onImport: () => void;
  onDropPaths: (paths: string[]) => void;
  onOpenBook: (book: BookRecord) => void;
  onRemoveBook: (bookId: string) => void;
  onOpenSettings: () => void;
  onCycleTheme: (theme: ReaderTheme) => void;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  books,
  settings,
  onImport,
  onDropPaths,
  onOpenBook,
  onRemoveBook,
  onOpenSettings,
  onCycleTheme,
}) => {
  const [query, setQuery] = useState('');
  const [dragOver, setDragOver] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return books;
    return books.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        b.format.toLowerCase().includes(q)
    );
  }, [books, query]);

  const aiReady = Boolean(settings.ai.baseUrl.trim() && settings.ai.model.trim());
  const triliumReady = Boolean(settings.trilium.serverUrl.trim() && settings.trilium.token.trim());

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    const paths = files
      .map((f) => {
        try {
          return window.folioAPI.getPathForFile(f);
        } catch {
          return (f as File & { path?: string }).path || '';
        }
      })
      .filter((p): p is string => Boolean(p));
    if (paths.length > 0) {
      onDropPaths(paths);
    }
  };

  const nextTheme: ReaderTheme =
    settings.theme === 'paper' ? 'light' : settings.theme === 'light' ? 'dark' : 'paper';

  return (
    <div className="library-root">
      <header className="library-header">
        <div className="brand">
          <div className="brand-mark">F</div>
          <div>
            <h1 className="brand-title">Folio Reader</h1>
            <p className="brand-sub">本地 AI 阅读工作台 · PDF / EPUB / MD / TXT · Trilium Notes</p>
          </div>
        </div>

        <div className="header-actions">
          <button
            className="btn btn-ghost btn-icon"
            title={`切换主题（当前：${
              settings.theme === 'paper' ? '暖纸' : settings.theme === 'light' ? '纯白' : '夜间'
            }）`}
            onClick={() => onCycleTheme(nextTheme)}
          >
            {settings.theme === 'dark' ? (
              <Moon size={16} />
            ) : settings.theme === 'light' ? (
              <Sun size={16} />
            ) : (
              <BookText size={16} />
            )}
          </button>
          <button className="btn" onClick={onOpenSettings}>
            <Settings size={15} />
            设置
          </button>
          <button className="btn btn-primary" onClick={onImport}>
            <FolderOpen size={15} />
            导入书籍
          </button>
        </div>
      </header>

      <main
        className={`library-body ${dragOver ? 'drag-over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        <div className="library-toolbar">
          <div className="search-input-wrap">
            <Search size={14} />
            <input
              className="input"
              placeholder="搜索书名、作者或格式..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="library-stats">
            <span>
              <span className={`status-dot ${aiReady ? 'ok' : ''}`} />
              AI 模型：{aiReady ? settings.ai.model : '未配置'}
            </span>
            <span>
              <span className={`status-dot ${triliumReady ? 'ok' : ''}`} />
              Trilium：{triliumReady ? '已填凭证' : '未配置'}
            </span>
            <span>共 {books.length} 本</span>
          </div>
        </div>

        {books.length === 0 ? (
          <div className="empty-library">
            <BookOpen size={38} style={{ color: 'var(--accent)' }} />
            <h2>书架还是空的</h2>
            <p>
              点击右上角「导入书籍」，或直接把 PDF、EPUB、TXT、Markdown 文件拖入此窗口。
              选中文本即可划线高亮、调用 AI 流式解释，并一键同步到 Trilium Notes。
            </p>
            <button className="btn btn-primary" onClick={onImport}>
              <FolderOpen size={15} />
              选择本地书籍文件
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty-hint">没有找到匹配的书籍</div>
        ) : (
          <div className="books-grid">
            {filtered.map((book) => {
              const badge = getFormatBadge(book.format);
              return (
                <article
                  key={book.id}
                  className="book-card"
                  onClick={() => onOpenBook(book)}
                >
                  <div className="book-cover">
                    <span
                      className="book-cover-badge"
                      style={{ background: badge.color }}
                    >
                      {badge.label}
                    </span>
                    <button
                      className="btn btn-icon btn-danger book-remove-btn"
                      title="从书架移除（不会删除本地原文件）"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveBook(book.id);
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                    <div className="book-cover-title">{book.title}</div>
                  </div>
                  <div className="book-meta">
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{ width: `${Math.max(0, Math.min(100, book.progress))}%` }}
                      />
                    </div>
                    <div className="book-meta-row">
                      <span>进度 {Math.round(book.progress)}%</span>
                      <span>{formatFileSize(book.fileSize)}</span>
                    </div>
                    <div className="book-meta-row">
                      <span>{book.author || '本地书籍'}</span>
                      <span>{formatRelativeTime(book.lastOpenedAt)}</span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
};
