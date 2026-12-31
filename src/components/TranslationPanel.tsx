import React from 'react';
import { Copy, Languages, Loader2, RefreshCw, Square, Trash2, Volume2 } from 'lucide-react';
import type { PageTranslation } from '../../shared/types';

interface TranslationPanelProps {
  currentPageKey: string;
  currentLabel: string;
  targetLang: string;
  entry: PageTranslation | null;
  allEntries: PageTranslation[];
  isTranslating: boolean;
  isSpeaking: boolean;
  onTranslatePage: (forceRefresh: boolean) => void;
  onDeletePage: (key: string) => void;
  onJumpToPage: (entry: PageTranslation) => void;
  onSpeakTranslation: (text: string) => void;
  onStopSpeaking: () => void;
  onCopyTranslation: (text: string) => void;
}

export const TranslationPanel: React.FC<TranslationPanelProps> = ({
  currentPageKey,
  currentLabel,
  targetLang,
  entry,
  allEntries,
  isTranslating,
  isSpeaking,
  onTranslatePage,
  onDeletePage,
  onJumpToPage,
  onSpeakTranslation,
  onStopSpeaking,
  onCopyTranslation,
}) => {
  return (
    <div className="translation-panel">
      <div className="translation-panel-header">
        <div className="translation-panel-title">
          <Languages size={15} />
          <span>{currentLabel}</span>
          <span className="sidebar-badge">{targetLang}</span>
        </div>
        <button
          className="btn btn-primary btn-sm"
          disabled={isTranslating}
          onClick={() => onTranslatePage(Boolean(entry))}
        >
          {isTranslating ? (
            <Loader2 size={13} className="spin" />
          ) : entry ? (
            <RefreshCw size={13} />
          ) : (
            <Languages size={13} />
          )}
          {isTranslating ? '翻译中…' : entry ? '重译' : '整页翻译'}
        </button>
      </div>

      {entry ? (
        <div className="translation-card">
          <div className="translation-meta">
            <span>
              {entry.sourceMode === 'image' ? '图片视觉翻译' : '文本翻译'} · 已持久化本地缓存
            </span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title={isSpeaking ? '停止朗读' : '朗读译文'}
                onClick={() =>
                  isSpeaking ? onStopSpeaking() : onSpeakTranslation(entry.translatedText)
                }
              >
                {isSpeaking ? <Square size={12} /> : <Volume2 size={13} />}
              </button>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="复制译文"
                onClick={() => onCopyTranslation(entry.translatedText)}
              >
                <Copy size={13} />
              </button>
              <button
                className="btn btn-ghost btn-icon btn-sm"
                title="删除本页译文缓存"
                style={{ color: 'var(--danger)' }}
                onClick={() => onDeletePage(entry.key)}
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>
          <div className="translation-body">{entry.translatedText}</div>
        </div>
      ) : (
        <div className="empty-state" style={{ padding: '42px 16px' }}>
          <Languages size={28} style={{ opacity: 0.45 }} />
          <div style={{ fontWeight: 500, color: 'var(--text)' }}>
            {isTranslating ? '正在翻译当前页…' : '本页尚未翻译'}
          </div>
          <span style={{ fontSize: 12.5, maxWidth: 260, lineHeight: 1.55 }}>
            点击「整页翻译」后会把结果持久化保存在本地 <code>translations/</code> 目录，下次打开秒开、不重复消耗 Token；扫描版图片 PDF 会自动使用视觉模型识别并整页翻译。
          </span>
        </div>
      )}

      {allEntries.length > 0 && (
        <div className="translation-cache-bar">
          <div className="form-label" style={{ marginBottom: 6 }}>
            已缓存译文（{allEntries.length} 页）
          </div>
          <div className="preset-row">
            {allEntries.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`preset-pill ${item.key === currentPageKey ? 'active' : ''}`}
                onClick={() => onJumpToPage(item)}
              >
                {item.page ? `p.${item.page}` : item.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
