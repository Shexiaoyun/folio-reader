import React, { useState } from 'react';

interface ScreenshotOverlayProps {
  onCapture: (rect: { x: number; y: number; width: number; height: number }) => void;
  onCancel: () => void;
}

export const ScreenshotOverlay: React.FC<ScreenshotOverlayProps> = ({
  onCapture,
  onCancel,
}) => {
  const [start, setStart] = useState<{ x: number; y: number } | null>(null);
  const [current, setCurrent] = useState<{ x: number; y: number } | null>(null);

  const rect =
    start && current
      ? {
          x: Math.min(start.x, current.x),
          y: Math.min(start.y, current.y),
          width: Math.abs(current.x - start.x),
          height: Math.abs(current.y - start.y),
        }
      : null;

  return (
    <div
      className="screenshot-overlay"
      onMouseDown={(e) => {
        if (e.button === 2) {
          onCancel();
          return;
        }
        setStart({ x: e.clientX, y: e.clientY });
        setCurrent({ x: e.clientX, y: e.clientY });
      }}
      onMouseMove={(e) => {
        if (!start) return;
        setCurrent({ x: e.clientX, y: e.clientY });
      }}
      onMouseUp={() => {
        if (rect && rect.width >= 16 && rect.height >= 16) {
          const captured = rect;
          setStart(null);
          setCurrent(null);
          onCapture(captured);
        } else {
          setStart(null);
          setCurrent(null);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      <div className="screenshot-tip">
        拖拽框选要发给 AI 的区域 · Esc 或右键取消
      </div>

      {rect && (
        <div
          className="screenshot-box"
          style={{
            left: rect.x,
            top: rect.y,
            width: rect.width,
            height: rect.height,
          }}
        >
          <span className="screenshot-size">
            {Math.round(rect.width)} × {Math.round(rect.height)}
          </span>
        </div>
      )}
    </div>
  );
};
