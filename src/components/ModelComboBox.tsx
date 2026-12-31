import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

interface ModelComboBoxProps {
  value: string;
  options: Array<string | { value: string; label: string }>;
  placeholder?: string;
  openSignal?: number;
  onChange: (nextValue: string) => void;
}

export const ModelComboBox: React.FC<ModelComboBoxProps> = ({
  value,
  options,
  placeholder,
  openSignal,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const prevSignalRef = useRef(openSignal ?? 0);

  const normalized = useMemo(
    () =>
      options.map((opt) =>
        typeof opt === 'string' ? { value: opt, label: opt } : opt
      ),
    [options]
  );

  // Auto-open dropdown when fetch finishes (openSignal increments)
  useEffect(() => {
    if (openSignal !== undefined && openSignal !== prevSignalRef.current) {
      prevSignalRef.current = openSignal;
      setFilterText('');
      setOpen(true);
    }
  }, [openSignal]);

  // Close when clicking outside
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node | null)) {
        setOpen(false);
        setFilterText('');
      }
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [open]);

  const visible = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return normalized;
    return normalized.filter(
      (o) =>
        o.value.toLowerCase().includes(q) || o.label.toLowerCase().includes(q)
    );
  }, [normalized, filterText]);

  return (
    <div ref={wrapRef} className="combobox-wrap">
      <input
        className="input combobox-input"
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setFilterText(e.target.value);
          setOpen(true);
        }}
        onFocus={() => {
          setFilterText('');
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setOpen(false);
            setFilterText('');
          } else if (e.key === 'ArrowDown') {
            setOpen(true);
          }
        }}
      />
      <button
        type="button"
        className="combobox-toggle"
        title="展开候选列表"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setFilterText('');
          setOpen((o) => !o);
        }}
      >
        <ChevronDown size={14} />
      </button>

      {open && (
        <div className="combobox-menu">
          {visible.length === 0 ? (
            <div className="combobox-empty">无匹配项，可直接使用当前输入值</div>
          ) : (
            visible.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`combobox-option ${opt.value === value ? 'active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(opt.value);
                  setFilterText('');
                  setOpen(false);
                }}
              >
                <span>{opt.label}</span>
                {opt.label !== opt.value && (
                  <span className="combobox-sub">{opt.value}</span>
                )}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};
