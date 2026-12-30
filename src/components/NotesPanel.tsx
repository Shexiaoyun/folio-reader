import React, { useState } from 'react';
import {
  CheckCircle2,
  Highlighter,
  Redo2,
  Send,
  Sparkles,
  Trash2,
  Underline,
  Undo2,
  UploadCloud,
} from 'lucide-react';
import type { Annotation, AnnotationStyle, HighlightColor } from '../../shared/types';
import { HIGHLIGHT_COLORS, getHighlightMeta } from '../utils';

interface NotesPanelProps {
  annotations: Annotation[];
  focusedAnnotationId: string | null;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
  onUndo: () => void;
  onRedo: () => void;
  onJump: (ann: Annotation) => void;
  onUpdate: (ann: Annotation) => void;
  onDelete: (annId: string) => void;
  onAskAi: (ann: Annotation) => void;
  onPushSingle: (ann: Annotation) => void;
  onExportAll: () => void;
  syncingId: string | null;
  exportingAll: boolean;
}

export const NotesPanel: React.FC<NotesPanelProps> = ({
  annotations,
  focusedAnnotationId,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  onUndo,
  onRedo,
  onJump,
  onUpdate,
  onDelete,
  onAskAi,
  onPushSingle,
  onExportAll,
  syncingId,
  exportingAll,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState('');

  const startEdit = (ann: Annotation) => {
    setEditingId(ann.id);
    setDraftNote(ann.note);
  };

  const commitEdit = (ann: Annotation) => {
    onUpdate({
      ...ann,
      note: draftNote.trim(),
      updatedAt: new Date().toISOString(),
    });
    setEditingId(null);
  };

  const changeColor = (ann: Annotation, color: HighlightColor) => {
    onUpdate({ ...ann, color, updatedAt: new Date().toISOString() });
  };

  const toggleStyle = (ann: Annotation) => {
    const next: AnnotationStyle = ann.style === 'highlight' ? 'underline' : 'highlight';
    onUpdate({ ...ann, style: next, updatedAt: new Date().toISOString() });
  };

  return (
    <div className="sidebar-content">
      <div className="notes-header-actions">
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          共 {annotations.length} 条
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            disabled={!canUndo}
            title={undoLabel ? `撤销：${undoLabel}（Ctrl+Z）` : '撤销（Ctrl+Z）'}
            onClick={onUndo}
          >
            <Undo2 size={14} />
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            disabled={!canRedo}
            title={redoLabel ? `重做：${redoLabel}（Ctrl+Y）` : '重做（Ctrl+Y）'}
            onClick={onRedo}
          >
            <Redo2 size={14} />
          </button>
          <button
            className="btn btn-sm"
            onClick={onExportAll}
            disabled={annotations.length === 0 || exportingAll}
            title="将当前书籍的全部划线、批注和 AI 解释汇总导出到 Trilium"
          >
            <UploadCloud size={13} />
            {exportingAll ? '导出中…' : '汇总到 Trilium'}
          </button>
        </div>
      </div>

      {annotations.length === 0 ? (
        <div className="empty-hint">
          还没有任何笔记。
          <br />
          在左侧正文中选中文字，即可一键高亮、下划线、写批注或调用 AI 解释。
        </div>
      ) : (
        annotations.map((ann) => {
          const meta = getHighlightMeta(ann.color);
          const isEditing = editingId === ann.id;
          const isFocused = focusedAnnotationId === ann.id;

          return (
            <div
              key={ann.id}
              className="annotation-card"
              style={
                isFocused
                  ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px var(--accent-soft)' }
                  : undefined
              }
            >
              <div className="annotation-meta">
                <span>{ann.location.label || '摘录'}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {ann.triliumNoteId && (
                    <span className="synced-pill" title="已同步到 Trilium">
                      <CheckCircle2 size={12} />
                      已同步
                    </span>
                  )}
                  <span>{new Date(ann.createdAt).toLocaleDateString('zh-CN')}</span>
                </div>
              </div>

              <div
                className="annotation-quote"
                style={{
                  borderLeftColor: ann.style === 'underline' ? meta.underline : meta.swatch,
                  background: ann.style === 'highlight' ? meta.bg : 'var(--bg-surface)',
                }}
                title="点击跳转到原文位置"
                onClick={() => onJump(ann)}
              >
                {ann.text}
              </div>

              {isEditing ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <textarea
                    className="textarea"
                    rows={3}
                    autoFocus
                    placeholder="写下你的想法、总结或疑问…"
                    value={draftNote}
                    onChange={(e) => setDraftNote(e.target.value)}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                    <button className="btn btn-sm" onClick={() => setEditingId(null)}>
                      取消
                    </button>
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => commitEdit(ann)}
                    >
                      保存
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  className="annotation-note-text"
                  style={{
                    color: ann.note ? 'var(--text)' : 'var(--text-subtle)',
                    cursor: 'pointer',
                  }}
                  onClick={() => startEdit(ann)}
                >
                  {ann.note || '点击添加批注…'}
                </div>
              )}

              {ann.aiExplanation && (
                <div className="annotation-ai-box">
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: 'var(--accent)',
                      marginBottom: 4,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <Sparkles size={11} />
                    AI 解释
                  </div>
                  {ann.aiExplanation}
                </div>
              )}

              <div className="annotation-actions">
                {HIGHLIGHT_COLORS.map((c) => (
                  <button
                    key={c.id}
                    className="color-dot-btn"
                    style={{
                      background: c.swatch,
                      width: 14,
                      height: 14,
                      outline:
                        ann.color === c.id ? '2px solid var(--text)' : 'none',
                      outlineOffset: 1,
                    }}
                    title={`改为${c.label}`}
                    onClick={() => changeColor(ann, c.id)}
                  />
                ))}

                <button
                  className="btn btn-ghost btn-icon btn-sm"
                  title={ann.style === 'highlight' ? '切换为下划线' : '切换为高亮'}
                  onClick={() => toggleStyle(ann)}
                >
                  {ann.style === 'highlight' ? (
                    <Highlighter size={13} />
                  ) : (
                    <Underline size={13} />
                  )}
                </button>

                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => onAskAi(ann)}
                >
                  <Sparkles size={12} />
                  AI
                </button>

                <button
                  className="btn btn-ghost btn-sm"
                  disabled={syncingId === ann.id}
                  onClick={() => onPushSingle(ann)}
                >
                  <Send size={12} />
                  {syncingId === ann.id ? '同步中…' : ann.triliumNoteId ? '再同步' : 'Trilium'}
                </button>

                <button
                  className="btn btn-ghost btn-icon btn-sm btn-danger"
                  style={{ marginLeft: 'auto' }}
                  title="删除批注"
                  onClick={() => onDelete(ann.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
};
