import React, { useCallback, useEffect, useState } from 'react';
import { DEFAULT_SETTINGS, type AppSettings, type BookRecord, type ReaderTheme } from '../shared/types';
import { LibraryView } from './components/LibraryView';
import { ReaderView } from './components/ReaderView';
import { SettingsModal } from './components/SettingsModal';

interface ToastState {
  message: string;
  kind: 'info' | 'success' | 'error';
}

export const App: React.FC = () => {
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [activeBook, setActiveBook] = useState<BookRecord | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const showToast = useCallback((message: string, kind: 'info' | 'success' | 'error' = 'info') => {
    setToast({ message, kind });
    window.setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 3200);
  }, []);

  useEffect(() => {
    window.folioAPI.listBooks().then(setBooks).catch(console.error);
    window.folioAPI.getSettings().then(setSettings).catch(console.error);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);

  const refreshBooks = useCallback(async () => {
    const list = await window.folioAPI.listBooks();
    setBooks(list);
  }, []);

  const handleImport = async () => {
    try {
      const added = await window.folioAPI.openBookDialog();
      if (added.length > 0) {
        await refreshBooks();
        if (added.length === 1) {
          setActiveBook(added[0]);
        } else {
          showToast(`已导入 ${added.length} 本书籍`, 'success');
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDropPaths = async (paths: string[]) => {
    try {
      const added = await window.folioAPI.importPaths(paths);
      if (added.length > 0) {
        await refreshBooks();
        showToast(`已导入 ${added.length} 本书籍`, 'success');
      } else {
        showToast('未检测到支持的格式（PDF / EPUB / TXT / MD）', 'error');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleOpenBook = async (book: BookRecord) => {
    const updated = await window.folioAPI.updateBook(book.id, {
      lastOpenedAt: new Date().toISOString(),
    });
    setActiveBook(updated ?? book);
    refreshBooks().catch(() => {});
  };

  const handleRemoveBook = async (bookId: string) => {
    await window.folioAPI.removeBook(bookId);
    await refreshBooks();
    showToast('已从书架移除');
  };

  const handleSaveSettings = async (next: AppSettings) => {
    const saved = await window.folioAPI.saveSettings(next);
    setSettings(saved);
    showToast('设置已保存', 'success');
  };

  const handleUpdateSettings = async (partial: Partial<AppSettings>) => {
    const saved = await window.folioAPI.saveSettings(partial);
    setSettings(saved);
  };

  const handleCycleTheme = (theme: ReaderTheme) => {
    handleUpdateSettings({ theme }).catch(() => {});
  };

  return (
    <div className="app-shell">
      {activeBook ? (
        <ReaderView
          book={activeBook}
          allBooks={books}
          settings={settings}
          onBack={() => {
            setActiveBook(null);
            refreshBooks().catch(() => {});
          }}
          onBookUpdated={(updated) => {
            setActiveBook((prev) => (prev && prev.id === updated.id ? updated : prev));
            setBooks((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
          }}
          onImportBooks={handleImport}
          onUpdateSettings={handleUpdateSettings}
          onOpenSettings={() => setShowSettings(true)}
          onToast={showToast}
        />
      ) : (
        <LibraryView
          books={books}
          settings={settings}
          onImport={handleImport}
          onDropPaths={handleDropPaths}
          onOpenBook={handleOpenBook}
          onRemoveBook={handleRemoveBook}
          onOpenSettings={() => setShowSettings(true)}
          onCycleTheme={handleCycleTheme}
        />
      )}

      {showSettings && (
        <SettingsModal
          settings={settings}
          onSave={handleSaveSettings}
          onDataDirChanged={() => {
            refreshBooks().catch(() => {});
            window.folioAPI.getSettings().then(setSettings).catch(() => {});
          }}
          onClose={() => setShowSettings(false)}
        />
      )}

      {toast && (
        <div className={`toast ${toast.kind !== 'info' ? toast.kind : ''}`}>
          {toast.message}
        </div>
      )}
    </div>
  );
};

export default App;
