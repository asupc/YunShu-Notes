import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ListTree, X } from 'lucide-react';
import { readLocalRelativeImage } from '../lib/localMdSync';
import { markdownToHtml, slugifyHeading, type MarkdownHeadingItem } from '../lib/markdown';
import { renderMermaidSvg } from '../lib/mermaidRender';

export type MarkdownLightboxPayload =
  | { kind: 'mermaid'; svgHtml: string; title?: string }
  | { kind: 'image'; imageSrc: string; imageAlt?: string };

interface MarkdownPreviewPaneProps {
  /** Markdown 原文（组件内部自动通过 markdownToHtml 渲染，确保全局一致） */
  markdown: string;
  theme: 'light' | 'dark';
  /** 可选：已关联或本地打开的 .md 文件路径，用于自动解析相对路径图片 */
  localBasePath?: string | null;
  /** 可选：外部可传入滚动容器与正文容器 ref（供文内搜索、导出 HTML 与分屏同步滚动使用） */
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  bodyRef?: React.RefObject<HTMLDivElement | null>;
  onScroll?: () => void;
  onOpenLightbox?: (payload: MarkdownLightboxPayload) => void;
  /** 可选：自定义链接点击处理（返回 true 表示已拦截，例如云端双链 yunshu://） */
  onCustomClick?: (e: React.MouseEvent<HTMLDivElement>) => boolean | void;
  className?: string;
}

/**
 * 统一的 Markdown 渲染预览组件：
 * 云端笔记 Markdown 与本地模式打开的 Markdown 共用同一渲染器与宽度排版，
 * 内置 GFM 表格包裹、Mermaid 交互图表、代码块语言角标与一键复制、KaTeX 公式及本地相对图片解析。
 */
export const MarkdownPreviewPane: React.FC<MarkdownPreviewPaneProps> = ({
  markdown,
  theme,
  localBasePath,
  scrollRef: externalScrollRef,
  bodyRef: externalBodyRef,
  onScroll,
  onOpenLightbox,
  onCustomClick,
  className,
}) => {
  const internalScrollRef = useRef<HTMLDivElement>(null);
  const internalBodyRef = useRef<HTMLDivElement>(null);
  const actualScrollRef = externalScrollRef ?? internalScrollRef;
  const actualBodyRef = externalBodyRef ?? internalBodyRef;

  const renderedHtml = useMemo(() => markdownToHtml(markdown), [markdown]);

  useEffect(() => {
    const container = actualBodyRef.current;
    if (!container) return;

    let cancelled = false;

    // 1. 表格横向滚动包裹
    container.querySelectorAll('table').forEach((tbl) => {
      if (tbl.parentElement?.classList.contains('md-table-wrap')) return;
      const wrap = document.createElement('div');
      wrap.className = 'md-table-wrap';
      tbl.parentNode?.insertBefore(wrap, tbl);
      wrap.appendChild(tbl);
    });

    // 2. 代码块后处理（Mermaid 实时渲染为交互 SVG，普通代码块包装语言角标与复制按钮）
    const preList = Array.from(container.querySelectorAll('pre'));
    preList.forEach((pre, idx) => {
      const codeEl = pre.querySelector('code');
      const cls = codeEl?.className || '';
      const langMatch = cls.match(/language-([a-z0-9_+-]+)/i);
      const lang = langMatch ? langMatch[1].toLowerCase() : '';
      const rawCode = codeEl?.textContent || pre.textContent || '';

      if (lang === 'mermaid') {
        const card = document.createElement('div');
        card.className = 'md-mermaid-card';

        const bar = document.createElement('div');
        bar.className = 'md-mermaid-bar';
        bar.innerHTML = `<span class="md-mermaid-label">Mermaid 架构图 / 流程图</span>`;

        const actions = document.createElement('div');
        actions.className = 'md-mermaid-actions';

        const zoomBtn = document.createElement('button');
        zoomBtn.type = 'button';
        zoomBtn.className = 'md-code-btn';
        zoomBtn.textContent = '放大';
        zoomBtn.disabled = true;

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'md-code-btn';
        copyBtn.textContent = '复制源码';
        copyBtn.onclick = () => {
          void navigator.clipboard?.writeText(rawCode).then(() => {
            copyBtn.textContent = '已复制';
            window.setTimeout(() => {
              copyBtn.textContent = '复制源码';
            }, 1500);
          });
        };

        actions.appendChild(zoomBtn);
        actions.appendChild(copyBtn);
        bar.appendChild(actions);

        const body = document.createElement('div');
        body.className = 'md-mermaid-body';
        body.innerHTML = '<div class="md-mermaid-loading">正在渲染 Mermaid 图表...</div>';

        card.appendChild(bar);
        card.appendChild(body);
        pre.replaceWith(card);

        const diagramId = `yunshu-md-mermaid-${idx}-${Date.now().toString(36)}`;
        void renderMermaidSvg(rawCode.trim(), diagramId, theme)
          .then((svg) => {
            if (cancelled) return;
            body.innerHTML = `<div class="mermaid-svg-host flex justify-center cursor-zoom-in" title="双击放大查看">${svg}</div>`;
            const host = body.querySelector('.mermaid-svg-host') as HTMLElement | null;
            const openZoom = () => {
              onOpenLightbox?.({ kind: 'mermaid', svgHtml: svg, title: 'Mermaid 架构图预览' });
            };
            if (host) host.ondblclick = openZoom;
            zoomBtn.disabled = false;
            zoomBtn.onclick = openZoom;
          })
          .catch((err) => {
            if (cancelled) return;
            const msg = err instanceof Error ? err.message : 'Mermaid 语法解析失败';
            body.textContent = '';
            const errDiv = document.createElement('div');
            errDiv.className = 'md-mermaid-error';
            errDiv.textContent = `Mermaid 渲染失败：${msg}`;
            body.appendChild(errDiv);
          });
        return;
      }

      if (pre.parentElement?.classList.contains('md-code-wrap')) return;
      const wrap = document.createElement('div');
      wrap.className = 'md-code-wrap';

      const bar = document.createElement('div');
      bar.className = 'md-code-bar';
      const langSpan = document.createElement('span');
      langSpan.className = 'md-code-lang';
      langSpan.textContent = lang || 'text';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'md-code-btn';
      copyBtn.textContent = '复制';
      copyBtn.onclick = () => {
        void navigator.clipboard?.writeText(rawCode).then(() => {
          copyBtn.textContent = '已复制';
          window.setTimeout(() => {
            copyBtn.textContent = '复制';
          }, 1500);
        });
      };

      bar.appendChild(langSpan);
      bar.appendChild(copyBtn);
      pre.parentNode?.insertBefore(wrap, pre);
      wrap.appendChild(bar);
      wrap.appendChild(pre);
    });

    // 3. 桌面端自动解析本地相对路径图片
    if (localBasePath) {
      const imgs = Array.from(container.querySelectorAll('img'));
      for (const img of imgs) {
        const rawSrc = img.getAttribute('src') || '';
        if (!rawSrc || /^(https?:|data:|blob:|\/api\/)/i.test(rawSrc)) continue;
        void readLocalRelativeImage(localBasePath, rawSrc).then((asset) => {
          if (cancelled || !asset) return;
          img.setAttribute('data-local-rel-src', rawSrc);
          img.setAttribute('src', asset.dataUrl);
        });
      }
    }

    return () => {
      cancelled = true;
    };
  }, [renderedHtml, theme, localBasePath, actualBodyRef, onOpenLightbox]);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (onCustomClick?.(e) === true) return;

    const target = e.target as HTMLElement | null;
    if (!target) return;

    const img = target.closest('img');
    if (img instanceof HTMLImageElement && img.src) {
      onOpenLightbox?.({ kind: 'image', imageSrc: img.src, imageAlt: img.alt || '图片预览' });
      return;
    }

    const link = target.closest('a');
    if (!link) return;
    const href = link.getAttribute('href') || '';
    if (href.startsWith('#')) {
      e.preventDefault();
      const targetSlug = decodeURIComponent(href.slice(1)).toLowerCase();
      const root = actualBodyRef.current;
      if (!root) return;
      const headings = Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6'));
      const matched = headings.find((h) => slugifyHeading(h.textContent || '') === targetSlug);
      if (matched) {
        matched.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }
    if (/^https?:\/\//i.test(href)) {
      e.preventDefault();
      window.open(href, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div
      ref={actualScrollRef as React.RefObject<HTMLDivElement>}
      onClick={handleClick}
      onScroll={onScroll}
      className={className || 'flex-1 min-w-0 h-full overflow-auto bg-white dark:bg-black'}
    >
      <div
        ref={actualBodyRef as React.RefObject<HTMLDivElement>}
        className="md-preview w-full max-w-none px-5 sm:px-8 lg:px-10 py-5"
        dangerouslySetInnerHTML={{ __html: renderedHtml }}
      />
    </div>
  );
};

interface MarkdownTocSidebarProps {
  outline: MarkdownHeadingItem[];
  activeHeadingIdx: number;
  onSelectHeading: (item: MarkdownHeadingItem) => void;
  onClose: () => void;
  width?: number;
  onWidthChange?: (nextWidth: number) => void;
}

const DEFAULT_TOC_WIDTH = 248;

/**
 * 统一的 Markdown 左侧大纲目录侧栏（支持拖拽调宽与章节高亮，云端与本地模式共用）
 */
export const MarkdownTocSidebar: React.FC<MarkdownTocSidebarProps> = ({
  outline,
  activeHeadingIdx,
  onSelectHeading,
  onClose,
  width: controlledWidth,
  onWidthChange,
}) => {
  const [innerWidth, setInnerWidth] = useState(DEFAULT_TOC_WIDTH);
  const [isResizing, setIsResizing] = useState(false);
  const width = controlledWidth ?? innerWidth;
  const latestWidthRef = useRef(width);
  latestWidthRef.current = width;

  const minHeadingLevel = useMemo(
    () => (outline.length > 0 ? Math.min(...outline.map((h) => h.level)) : 1),
    [outline]
  );

  const handleResizeStart = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = latestWidthRef.current;
    setIsResizing(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: PointerEvent) => {
      if (ev.cancelable) ev.preventDefault();
      const maxAllowed = Math.min(480, Math.max(240, Math.floor(window.innerWidth * 0.45)));
      const next = Math.max(160, Math.min(maxAllowed, Math.round(startW + (ev.clientX - startX))));
      latestWidthRef.current = next;
      if (onWidthChange) onWidthChange(next);
      else setInnerWidth(next);
    };
    const onUp = () => {
      setIsResizing(false);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <>
      <div className="md:hidden fixed inset-0 z-30 bg-black/35" onClick={onClose} />
      <aside
        aria-label="文档目录"
        style={{ width: `${width}px` }}
        className="fixed md:relative inset-y-0 left-0 z-40 md:z-auto max-w-[78vw] h-full shrink-0 border-r border-slate-200 dark:border-neutral-800 bg-slate-50/95 md:bg-slate-50/60 dark:bg-neutral-950 flex flex-col overflow-hidden shadow-xl md:shadow-none"
      >
        <div className="px-3 py-2 border-b border-slate-200/80 dark:border-neutral-800 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <ListTree className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>目录</span>
            <span className="text-[10px] font-normal text-slate-400">({outline.length})</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-neutral-900"
            title="收起目录"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        <nav className="flex-1 overflow-y-auto py-2 px-1.5 space-y-0.5">
          {outline.length > 0 ? (
            outline.map((item) => {
              const indent = Math.max(0, item.level - minHeadingLevel);
              const isActive = activeHeadingIdx === item.index;
              return (
                <button
                  key={`${item.index}-${item.slug}`}
                  type="button"
                  onClick={() => onSelectHeading(item)}
                  style={{ paddingLeft: `${10 + indent * 12}px` }}
                  title={item.text}
                  className={`w-full text-left pr-2.5 py-1.5 rounded-md text-xs leading-snug truncate transition-colors block ${
                    isActive
                      ? 'bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 font-semibold'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-neutral-900'
                  }`}
                >
                  {item.text}
                </button>
              );
            })
          ) : (
            <div className="px-2.5 py-4 text-xs text-slate-400">暂无标题大纲</div>
          )}
        </nav>
        <div
          role="separator"
          aria-orientation="vertical"
          onPointerDown={handleResizeStart}
          title="拖拽调整目录宽度"
          className={`hidden md:block absolute top-0 right-0 w-1.5 h-full cursor-col-resize transition-colors ${
            isResizing ? 'bg-blue-500/60' : 'hover:bg-blue-400/40'
          }`}
        />
      </aside>
    </>
  );
};
