import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  GripHorizontal,
  Loader2,
  MapPin,
  MoveHorizontal,
  NotebookPen,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import type { SelectionTranslation } from '../../shared/types';

interface MarginTranslationCardProps {
  item: SelectionTranslation;
  floating?: boolean;
  isTop?: boolean;
  onFocus?: (id: string) => void;
  onJump: (item: SelectionTranslation) => void;
  onMove: (id: string, posX: number, posY: number) => void;
  onDockFlip: (id: string) => void;
  onSaveEdit: (id: string, nextText: string) => void;
  onAddToNotes: (item: SelectionTranslation) => void;
  onCopy: (text: string) => void;
  onDelete: (id: string) => void;
}

export const MarginTranslationCard: React.FC<MarginTranslationCardProps> = ({
  item,
  floating = false,
  isTop = false,
  onFocus,
  onJump,
  onMove,
  onDockFlip,
  onSaveEdit,
  onAddToNotes,
  onCopy,
  onDelete,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(item.translatedText);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(null);
  const dragStartRef = useRef<{
    mouseX: number;
    mouseY: number;
    origLeft: number;
    origTop: number;
    containerRect: DOMRect;
  } | null>(null);

  useEffect(() => {
    setDraftText(item.translatedText);
  }, [item.translatedText]);

  const handleStartDrag = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, textarea, input')) return;
    const card = cardRef.current;
    const container = card?.closest('.editor-groups-container') as HTMLElement | null;
    if (!card || !container) return;

    onFocus?.(item.id);
    e.preventDefault();
    const cardRect = card.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const origLeft = cardRect.left - containerRect.left;
    const origTop = cardRect.top - containerRect.top;

    dragStartRef.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      origLeft,
      origTop,
      containerRect,
    };
    setDragOffset({ x: origLeft, y: origTop });

    const onMoveWin = (ev: MouseEvent) => {
      const s = dragStartRef.current;
      if (!s) return;
      const maxX = Math.max(0, s.containerRect.width - Math.min(card.offsetWidth, s.containerRect.width - 12));
      const maxY = Math.max(40, s.containerRect.height - 64);
      const nx = Math.max(6, Math.min(maxX - 6, s.origLeft + (ev.clientX - s.mouseX)));
      const ny = Math.max(40, Math.min(maxY, s.origTop + (ev.clientY - s.mouseY)));
      setDragOffset({ x: nx, y: ny });
    };

    const onUpWin = (ev: MouseEvent) => {
      window.removeEventListener('mousemove', onMoveWin);
      window.removeEventListener('mouseup', onUpWin);
      const s = dragStartRef.current;
      dragStartRef.current = null;
      if (!s) return;
      const moved = Math.hypot(ev.clientX - s.mouseX, ev.clientY - s.mouseY);
      if (moved >= 3) {
        const maxX = Math.max(0, s.containerRect.width - Math.min(card.offsetWidth, s.containerRect.width - 12));
        const maxY = Math.max(40, s.containerRect.height - 64);
        const nx = Math.max(6, Math.min(maxX - 6, s.origLeft + (ev.clientX - s.mouseX)));
        const ny = Math.max(40, Math.min(maxY, s.origTop + (ev.clientY - s.mouseY)));
        onMove(item.id, Math.round(nx), Math.round(ny));
      }
      setDragOffset(null);
    };

    window.addEventListener('mousemove', onMoveWin);
    window.addEventListener('mouseup', onUpWin);
  };

  const label = item.locationLabel || (item.page ? `第 ${item.page} 页` : '划选译文');
  const style: React.CSSProperties | undefined = dragOffset
    ? {
        position: 'absolute',
        left: dragOffset.x,
        top: dragOffset.y,
        width: 278,
        zIndex: 60,
        cursor: 'grabbing',
        resize: 'horizontal',
      }
    : floating && typeof item.posX === 'number' && typeof item.posY === 'number'
    ? {
        position: 'absolute',
        left: item.posX,
        top: item.posY,
        width: 278,
        zIndex: isTop ? 36 : 22,
        resize: 'horizontal',
      }
    : undefined;

  return (
    <div
      ref={cardRef}
      className="margin-translation-card"
      style={style}
      onMouseDown={() => onFocus?.(item.id)}
    >
      <div
        className="margin-translation-header"
        style={{ cursor: dragOffset ? 'grabbing' : 'grab', userSelect: 'none' }}
        onMouseDown={handleStartDrag}
        title="按住拖动到任意位置"
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
          <GripHorizontal size={13} style={{ opacity: 0.65, flexShrink: 0 }} />
          <button
            type="button"
            className="margin-jump-btn"
            title="点击跳转到原文位置"
            onClick={() => onJump(item)}
          >
            <MapPin size={11} style={{ flexShrink: 0 }} />
            <span>{label}</span>
          </button>
        </div>

        <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            style={{ width: 24, height: 24 }}
            title="快速移到对侧"
            onClick={() => onDockFlip(item.id)}
          >
            <MoveHorizontal size={12} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            style={{ width: 24, height: 24 }}
            title="关闭并删除"
            onClick={() => onDelete(item.id)}
          >
            <X size={12} />
          </button>
        </div>
      </div>

      <button
        type="button"
        className="margin-translation-quote"
        title="点击跳转到原文位置"
        onClick={() => onJump(item)}
      >
        {item.quote}
      </button>

      {item.isLoading ? (
        <div className="margin-translation-body" style={{ color: 'var(--text-subtle)' }}>
          <Loader2 size={12} className="spin" style={{ verticalAlign: 'middle', marginRight: 5 }} />
          翻译中…
        </div>
      ) : item.error ? (
        <div className="margin-translation-body" style={{ color: 'var(--danger)' }}>
          {item.error}
        </div>
      ) : editing ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <textarea
            className="textarea"
            rows={4}
            autoFocus
            style={{ fontSize: 12.5, padding: '6px 8px', lineHeight: 1.55 }}
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                onSaveEdit(item.id, draftText.trim());
                setEditing(false);
              } else if (e.key === 'Escape') {
                setDraftText(item.translatedText);
                setEditing(false);
              }
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
              onClick={() => {
                setDraftText(item.translatedText);
                setEditing(false);
              }}
            >
              <X size={11} />
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
              onClick={() => {
                onSaveEdit(item.id, draftText.trim());
                setEditing(false);
              }}
            >
              <Check size={11} />
              保存
            </button>
          </div>
        </div>
      ) : (
        <div className="margin-translation-body">{item.translatedText}</div>
      )}

      {!item.isLoading && !item.error && !editing && (
        <div className="margin-translation-actions">
          <button
            type="button"
            className="margin-action-btn"
            title="编辑译文"
            onClick={() => {
              setDraftText(item.translatedText);
              setEditing(true);
            }}
          >
            <Pencil size={11} />
            编辑
          </button>
          <button
            type="button"
            className="margin-action-btn"
            title="将原文与译文添加到笔记"
            onClick={() => onAddToNotes(item)}
          >
            <NotebookPen size={11} />
            存笔记
          </button>
          <button
            type="button"
            className="margin-action-btn"
            title="复制译文"
            onClick={() => onCopy(item.translatedText)}
          >
            <Copy size={11} />
            复制
          </button>
          <button
            type="button"
            className="margin-action-btn danger"
            title="删除该译文"
            onClick={() => onDelete(item.id)}
          >
            <Trash2 size={11} />
            删除
          </button>
        </div>
      )}
    </div>
  );
};
