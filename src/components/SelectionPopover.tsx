import React from 'react';
import { Languages, MessageSquarePlus, Send, Sparkles, Underline } from 'lucide-react';
import type { AnnotationStyle, HighlightColor, SelectionPayload } from '../../shared/types';
import { HIGHLIGHT_COLORS } from '../utils';

interface SelectionPopoverProps {
  selection: SelectionPayload;
  onHighlight: (style: AnnotationStyle, color: HighlightColor) => void;
  onAddNote: (color: HighlightColor) => void;
  onTranslate: () => void;
  onAskAi: () => void;
  onSendTrilium: () => void;
}

export const SelectionPopover: React.FC<SelectionPopoverProps> = ({
  selection,
  onHighlight,
  onAddNote,
  onTranslate,
  onAskAi,
  onSendTrilium,
}) => {
  const clampedX = Math.max(250, Math.min(window.innerWidth - 250, selection.anchorX));
  const topY = selection.anchorY < 64 ? selection.anchorY + 56 : selection.anchorY - 10;

  return (
    <div
      className="selection-popover"
      style={{
        left: clampedX,
        top: topY,
        transform: selection.anchorY < 64 ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
      }}
      onMouseDown={(e) => {
        // Keep current selection alive when clicking toolbar buttons
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {HIGHLIGHT_COLORS.map((c) => (
        <button
          key={c.id}
          className="color-dot-btn"
          title={`高亮（${c.label}）`}
          style={{ background: c.swatch }}
          onClick={() => onHighlight('highlight', c.id)}
        />
      ))}

      <button
        className="btn btn-ghost btn-icon btn-sm"
        title="下划线"
        onClick={() => onHighlight('underline', 'yellow')}
      >
        <Underline size={14} />
      </button>

      <div className="popover-divider" />

      <button
        className="btn btn-ghost btn-sm"
        title="添加批注笔记"
        onClick={() => onAddNote('yellow')}
      >
        <MessageSquarePlus size={14} />
        批注
      </button>

      <button
        className="btn btn-ghost btn-sm"
        title="仅翻译选中的词句（结果停靠在文档侧边，节省 Token）"
        onClick={onTranslate}
      >
        <Languages size={14} />
        翻译
      </button>

      <button
        className="btn btn-primary btn-sm"
        title="用 AI 解释这段文字"
        onClick={onAskAi}
      >
        <Sparkles size={14} />
        AI 解释
      </button>

      <button
        className="btn btn-ghost btn-sm"
        title="直接发送到 Trilium Notes"
        onClick={onSendTrilium}
      >
        <Send size={13} />
        Trilium
      </button>
    </div>
  );
};
