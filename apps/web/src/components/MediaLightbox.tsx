import React, { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, Minimize2, Network, X, ZoomIn, ZoomOut } from 'lucide-react';

interface MediaLightboxProps {
  open: boolean;
  title?: string;
  kind?: 'image' | 'mermaid';
  imageSrc?: string;
  imageAlt?: string;
  svgHtml?: string;
  onClose: () => void;
}

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;

export const MediaLightbox: React.FC<MediaLightboxProps> = ({
  open,
  title,
  kind = 'image',
  imageSrc,
  imageAlt,
  svgHtml,
  onClose,
}) => {
  const [scale, setScale] = useState<number>(1);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<boolean>(false);
  const dragStartRef = useRef<{ x: number; y: number; origX: number; origY: number } | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, [open, imageSrc, svgHtml]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setScale((s) => Math.min(MAX_SCALE, Number((s + 0.2).toFixed(2))));
      } else if (e.key === '-') {
        e.preventDefault();
        setScale((s) => Math.max(MIN_SCALE, Number((s - 0.2).toFixed(2))));
      } else if (e.key === '0') {
        e.preventDefault();
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  // 绑定非 passive 的原生 wheel 监听，确保滚轮缩放时不会触发底层页面滚动
  useEffect(() => {
    if (!open) return;
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setScale((prev) => {
        const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev * factor));
        return Number(next.toFixed(3));
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [open]);

  if (!open) return null;

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, origX: offset.x, origY: offset.y };
    const onMove = (ev: PointerEvent) => {
      const start = dragStartRef.current;
      if (!start) return;
      setOffset({
        x: start.origX + (ev.clientX - start.x),
        y: start.origY + (ev.clientY - start.y),
      });
    };
    const onUp = () => {
      dragStartRef.current = null;
      setDragging(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div
      contentEditable={false}
      className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm flex flex-col select-none safe-area-shell"
      onClick={onClose}
    >
      {/* 顶部控制栏 */}
      <div
        className="px-4 py-2.5 bg-neutral-900/95 border-b border-neutral-800 flex items-center justify-between gap-2 text-xs text-slate-200 shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 font-medium min-w-0">
          {kind === 'mermaid' ? (
            <Network className="w-4 h-4 text-blue-400 shrink-0" />
          ) : (
            <ImageIcon className="w-4 h-4 text-blue-400 shrink-0" />
          )}
          <span className="truncate">{title || (kind === 'mermaid' ? 'Mermaid 架构图预览' : imageAlt || '图片预览')}</span>
          <span className="text-slate-400 font-mono shrink-0">{Math.round(scale * 100)}%</span>
          <span className="hidden sm:inline text-[11px] text-slate-500">滚轮缩放 · 拖拽平移 · ESC 关闭</span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(MIN_SCALE, Number((s - 0.2).toFixed(2))))}
            className="p-1.5 rounded hover:bg-neutral-800"
            title="缩小 (-)"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setScale(1);
              setOffset({ x: 0, y: 0 });
            }}
            className="p-1.5 rounded hover:bg-neutral-800"
            title="重置 100% (0)"
          >
            <Minimize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(MAX_SCALE, Number((s + 0.2).toFixed(2))))}
            className="p-1.5 rounded hover:bg-neutral-800"
            title="放大 (+)"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded hover:bg-neutral-800 ml-2"
            title="关闭 (ESC)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 滚轮缩放 + 拖拽平移视口 */}
      <div
        ref={viewportRef}
        className={`flex-1 overflow-hidden flex items-center justify-center p-6 ${
          dragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        onPointerDown={handlePointerDown}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
            transformOrigin: 'center center',
            transition: dragging ? 'none' : 'transform 0.08s ease-out',
          }}
        >
          {kind === 'mermaid' && svgHtml ? (
            <div
              className="mermaid-svg-host bg-white dark:bg-neutral-950 rounded-xl p-6 shadow-2xl border border-slate-200 dark:border-neutral-800"
              dangerouslySetInnerHTML={{ __html: svgHtml }}
            />
          ) : imageSrc ? (
            <img
              src={imageSrc}
              alt={imageAlt || '图片预览'}
              draggable={false}
              className="max-w-[90vw] max-h-[82vh] object-contain rounded-lg shadow-2xl bg-black/20"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
};
