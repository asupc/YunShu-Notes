import React, { useEffect, useId, useRef, useState } from 'react';
import Image from '@tiptap/extension-image';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { Maximize2 } from 'lucide-react';
import { MediaLightbox } from './MediaLightbox';

const IMAGE_SELECT_EVENT = 'yunshu-resizable-image-select';

const ResizableImageView: React.FC<NodeViewProps> = ({
  node,
  updateAttributes,
  selected,
  editor,
  getPos,
}) => {
  const instanceId = useId();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [clickedSelected, setClickedSelected] = useState<boolean>(false);
  const [resizingWidth, setResizingWidth] = useState<number | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState<boolean>(false);

  const isActive = clickedSelected || resizingWidth !== null;

  const prevSelectedRef = useRef<boolean>(selected);
  // 当编辑器内选区从选中图片移开（例如按方向键或点击同文本框内文字）时取消图片选中态
  useEffect(() => {
    if (prevSelectedRef.current && !selected && resizingWidth === null) {
      setClickedSelected(false);
    }
    prevSelectedRef.current = selected;
  }, [selected, resizingWidth]);

  // 点击图片外部任意区域、选中其他图片或按 Esc 时取消选中态
  useEffect(() => {
    if (!clickedSelected) return;

    const onPointerDownOutside = (ev: PointerEvent) => {
      if (lightboxOpen) return;
      const target = ev.target as Node | null;
      if (target && wrapperRef.current?.contains(target)) return;
      setClickedSelected(false);
    };

    const onOtherImageSelected = (ev: Event) => {
      const otherId = (ev as CustomEvent<string>).detail;
      if (otherId !== instanceId) {
        setClickedSelected(false);
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setClickedSelected(false);
      }
    };

    window.addEventListener('pointerdown', onPointerDownOutside, true);
    window.addEventListener(IMAGE_SELECT_EVENT, onOtherImageSelected);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDownOutside, true);
      window.removeEventListener(IMAGE_SELECT_EVENT, onOtherImageSelected);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [clickedSelected, instanceId, lightboxOpen]);

  const rawWidth = node.attrs.width;
  const parsedWidth =
    typeof rawWidth === 'number'
      ? rawWidth
      : typeof rawWidth === 'string' && rawWidth.trim() !== ''
      ? Number.parseInt(rawWidth, 10)
      : null;
  const displayWidth = resizingWidth ?? (parsedWidth && Number.isFinite(parsedWidth) ? parsedWidth : null);

  const selectThisImage = () => {
    setClickedSelected(true);
    window.dispatchEvent(new CustomEvent(IMAGE_SELECT_EVENT, { detail: instanceId }));
    if (typeof getPos === 'function') {
      const pos = getPos();
      if (typeof pos === 'number') {
        editor.commands.setNodeSelection(pos);
      }
    }
  };

  const startResize = (e: React.PointerEvent, direction: 'right' | 'left') => {
    e.preventDefault();
    e.stopPropagation();
    const imgEl = imgRef.current;
    if (!imgEl) return;

    const startX = e.clientX;
    const startW = imgEl.getBoundingClientRect().width;
    let latestW = startW;

    const onMove = (ev: PointerEvent) => {
      if (ev.cancelable) ev.preventDefault();
      const deltaX = direction === 'right' ? ev.clientX - startX : startX - ev.clientX;
      latestW = Math.max(60, Math.min(1600, Math.round(startW + deltaX)));
      setResizingWidth(latestW);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setResizingWidth(null);
      updateAttributes({ width: Math.round(latestW) });
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const applyPresetPercent = (ratio: number | null) => {
    if (ratio === null) {
      updateAttributes({ width: null });
      return;
    }
    const imgEl = imgRef.current;
    const containerW = imgEl?.closest('.ProseMirror')?.getBoundingClientRect().width || 600;
    const targetW = Math.max(60, Math.round(containerW * ratio));
    updateAttributes({ width: targetW });
  };

  return (
    <NodeViewWrapper
      as="div"
      className="relative inline-block max-w-full my-2 align-top select-none"
      data-drag-handle=""
    >
      <div ref={wrapperRef} className="relative inline-block max-w-full">
        <img
          ref={imgRef}
          src={node.attrs.src}
          alt={node.attrs.alt || ''}
          title={node.attrs.title || '点击选中调整大小，双击全屏放大查看'}
          draggable={false}
          onClick={(e) => {
            e.stopPropagation();
            selectThisImage();
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            setLightboxOpen(true);
          }}
          style={{
            width: displayWidth ? `${displayWidth}px` : undefined,
            maxWidth: '100%',
            height: 'auto',
            margin: 0,
          }}
          className={`block rounded-lg cursor-pointer transition-shadow ${
            isActive ? 'ring-2 ring-blue-500 ring-offset-1 dark:ring-offset-black' : ''
          }`}
        />

        {/* 仅在点击选中或拖拽缩放时显示快捷尺寸栏与缩放手柄 */}
        {isActive && (
          <>
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute top-2 right-2 z-20 flex items-center gap-1 px-1.5 py-1 rounded-md bg-black/80 text-white text-[11px] shadow-lg backdrop-blur-sm"
            >
              <span className="font-mono px-1 text-slate-200">
                {displayWidth ? `${displayWidth}px` : '原始'}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  applyPresetPercent(0.25);
                }}
                className="px-1 py-0.5 rounded hover:bg-white/20"
                title="缩放到 25%"
              >
                25%
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  applyPresetPercent(0.5);
                }}
                className="px-1 py-0.5 rounded hover:bg-white/20"
                title="缩放到 50%"
              >
                50%
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  applyPresetPercent(1);
                }}
                className="px-1 py-0.5 rounded hover:bg-white/20"
                title="占满文本框宽度"
              >
                100%
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  applyPresetPercent(null);
                }}
                className="px-1 py-0.5 rounded hover:bg-white/20 text-blue-300"
                title="恢复原始尺寸"
              >
                原图
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightboxOpen(true);
                }}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded hover:bg-white/20 text-emerald-300"
                title="全屏放大查看（支持鼠标滚轮缩放）"
              >
                <Maximize2 className="w-3 h-3" />
                放大
              </button>
            </div>

            {/* 右侧边缘拖拽缩放手柄 */}
            <div
              onPointerDown={(e) => startResize(e, 'right')}
              style={{ touchAction: 'none' }}
              title="拖拽调整图片大小"
              className="absolute top-1/2 -right-1.5 -translate-y-1/2 w-2.5 h-10 rounded-full bg-blue-500 border-2 border-white dark:border-black shadow cursor-ew-resize"
            />

            {/* 右下角拖拽缩放手柄 */}
            <div
              onPointerDown={(e) => startResize(e, 'right')}
              style={{ touchAction: 'none' }}
              title="拖拽调整图片大小"
              className="absolute -right-1.5 -bottom-1.5 w-3.5 h-3.5 rounded-sm bg-blue-600 border-2 border-white dark:border-black shadow cursor-nwse-resize"
            />

            {/* 左下角拖拽缩放手柄 */}
            <div
              onPointerDown={(e) => startResize(e, 'left')}
              style={{ touchAction: 'none' }}
              title="拖拽调整图片大小"
              className="absolute -left-1.5 -bottom-1.5 w-3.5 h-3.5 rounded-sm bg-blue-600 border-2 border-white dark:border-black shadow cursor-nesw-resize"
            />
          </>
        )}
      </div>

      <MediaLightbox
        open={lightboxOpen}
        kind="image"
        imageSrc={node.attrs.src}
        imageAlt={node.attrs.alt || '图片预览'}
        onClose={() => setLightboxOpen(false)}
      />
    </NodeViewWrapper>
  );
};

export const ResizableImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (element) => {
          const attr = element.getAttribute('width');
          if (attr) {
            const n = Number.parseInt(attr, 10);
            if (Number.isFinite(n) && n > 0) return n;
          }
          const styleW = element.style?.width;
          if (styleW && styleW.endsWith('px')) {
            const n = Number.parseInt(styleW, 10);
            if (Number.isFinite(n) && n > 0) return n;
          }
          return null;
        },
        renderHTML: (attributes) => {
          if (!attributes.width) return {};
          return {
            width: String(attributes.width),
            style: `width: ${attributes.width}px; height: auto;`,
          };
        },
      },
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(ResizableImageView);
  },
});
