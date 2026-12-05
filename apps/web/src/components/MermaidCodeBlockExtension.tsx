import React, { useEffect, useId, useState } from 'react';
import CodeBlock from '@tiptap/extension-code-block';
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { Check, Code2, Copy, Eye, Maximize2, Minimize2, Network, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

// 串行化 Mermaid 渲染队列，避免同页多张图表同时 initialize/render 互相干扰
let mermaidRenderQueue: Promise<void> = Promise.resolve();
let lastMermaidTheme: 'light' | 'dark' | null = null;

async function renderMermaidSvg(code: string, id: string, theme: 'light' | 'dark'): Promise<string> {
  const run = async (): Promise<string> => {
    const mod = await import('mermaid');
    const mermaid = mod.default;
    if (lastMermaidTheme !== theme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: theme === 'dark' ? 'dark' : 'default',
        fontFamily: "'Microsoft YaHei UI', 'PingFang SC', 'Noto Sans SC', -apple-system, sans-serif",
        flowchart: {
          useMaxWidth: true,
          htmlLabels: true,
          curve: 'basis',
        },
        sequence: {
          useMaxWidth: true,
          wrap: true,
        },
      });
      lastMermaidTheme = theme;
    }
    const { svg } = await mermaid.render(id, code);
    return svg;
  };

  const resultPromise = mermaidRenderQueue.then(run, run);
  mermaidRenderQueue = resultPromise.then(
    () => undefined,
    () => undefined
  );
  return resultPromise;
}

const CodeBlockNodeView: React.FC<NodeViewProps> = ({ node, updateAttributes }) => {
  const theme = useAppStore((s) => s.theme);
  const reactId = useId();
  const language = String(node.attrs.language || '').trim().toLowerCase();
  const isMermaid = language === 'mermaid';
  const codeText = node.textContent || '';

  const [mode, setMode] = useState<'preview' | 'code'>('preview');
  const [svgHtml, setSvgHtml] = useState<string>('');
  const [renderError, setRenderError] = useState<string | null>(null);
  const [rendering, setRendering] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [zoomOpen, setZoomOpen] = useState<boolean>(false);
  const [zoomScale, setZoomScale] = useState<number>(1);

  useEffect(() => {
    if (!isMermaid) return;
    const trimmed = codeText.trim();
    if (!trimmed) {
      setSvgHtml('');
      setRenderError(null);
      return;
    }

    let cancelled = false;
    setRendering(true);
    setRenderError(null);
    const safeId = `yunshu-mermaid-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}-${Date.now().toString(36)}`;

    void renderMermaidSvg(trimmed, safeId, theme)
      .then((svg) => {
        if (cancelled) return;
        setSvgHtml(svg);
        setRenderError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setSvgHtml('');
        setRenderError(err instanceof Error ? err.message : 'Mermaid 图表语法解析失败');
      })
      .finally(() => {
        if (!cancelled) setRendering(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isMermaid, codeText, theme, reactId]);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore clipboard error */
    }
  };

  if (isMermaid) {
    return (
      <NodeViewWrapper
        as="div"
        className="my-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-950 overflow-hidden"
      >
        {/* Mermaid 顶栏 */}
        <div
          contentEditable={false}
          className="px-3 py-1.5 border-b border-slate-200/80 dark:border-neutral-800 bg-slate-100/80 dark:bg-neutral-900/90 flex items-center justify-between gap-2 text-xs select-none"
        >
          <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 font-medium">
            <Network className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Mermaid 架构图 / 流程图</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMode(mode === 'preview' ? 'code' : 'preview');
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-white dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-neutral-700"
              title={mode === 'preview' ? '切换到 Mermaid 源码编辑' : '切换回图表预览'}
            >
              {mode === 'preview' ? (
                <>
                  <Code2 className="w-3 h-3" />
                  编辑源码
                </>
              ) : (
                <>
                  <Eye className="w-3 h-3" />
                  预览图表
                </>
              )}
            </button>
            {mode === 'preview' && svgHtml && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setZoomScale(1);
                  setZoomOpen(true);
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-white dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-neutral-700"
                title="全屏放大查看图表"
              >
                <Maximize2 className="w-3 h-3" />
                放大
              </button>
            )}
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-white dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-neutral-700"
              title="复制 Mermaid 源码"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
              {copied ? '已复制' : '复制'}
            </button>
          </div>
        </div>

        {/* 预览态 */}
        {mode === 'preview' && (
          <div contentEditable={false} className="p-3 sm:p-4 overflow-x-auto bg-white dark:bg-neutral-950">
            {rendering && !svgHtml ? (
              <div className="py-8 text-center text-xs text-slate-400">正在渲染 Mermaid 图表...</div>
            ) : renderError ? (
              <div className="p-3 rounded-md bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 space-y-2">
                <div className="font-medium">Mermaid 图表渲染失败：{renderError}</div>
                <button
                  type="button"
                  onClick={() => setMode('code')}
                  className="px-2 py-1 rounded bg-red-600 text-white text-[11px]"
                >
                  查看并编辑源码
                </button>
              </div>
            ) : svgHtml ? (
              <div
                className="mermaid-svg-host flex justify-center cursor-zoom-in"
                onClick={() => {
                  setZoomScale(1);
                  setZoomOpen(true);
                }}
                title="点击放大查看"
                dangerouslySetInnerHTML={{ __html: svgHtml }}
              />
            ) : (
              <div className="py-6 text-center text-xs text-slate-400">
                空 Mermaid 代码块，点击「编辑源码」输入图表定义
              </div>
            )}
          </div>
        )}

        {/* ProseMirror 源码节点（预览态隐藏但保持挂载以保证文档内容完整可序列化） */}
        <pre className={mode === 'code' ? '!m-0 !rounded-none !border-0' : 'hidden'}>
          <NodeViewContent as="code" />
        </pre>

        {/* 全屏放大灯箱 */}
        {zoomOpen && svgHtml && (
          <div
            contentEditable={false}
            className="fixed inset-0 z-[100] bg-black/75 backdrop-blur-sm flex flex-col"
            onClick={() => setZoomOpen(false)}
          >
            <div
              className="px-4 py-2.5 bg-neutral-900/95 border-b border-neutral-800 flex items-center justify-between text-xs text-slate-200 shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2 font-medium">
                <Network className="w-4 h-4 text-blue-400" />
                <span>Mermaid 架构图预览</span>
                <span className="text-slate-400 font-mono">{Math.round(zoomScale * 100)}%</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setZoomScale((s) => Math.max(0.4, Number((s - 0.2).toFixed(2))))}
                  className="p-1.5 rounded hover:bg-neutral-800"
                  title="缩小"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomScale(1)}
                  className="px-2 py-1 rounded hover:bg-neutral-800"
                  title="恢复 100%"
                >
                  <Minimize2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomScale((s) => Math.min(3, Number((s + 0.25).toFixed(2))))}
                  className="p-1.5 rounded hover:bg-neutral-800"
                  title="放大"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomOpen(false)}
                  className="p-1.5 rounded hover:bg-neutral-800 ml-2"
                  title="关闭 (ESC)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div
              className="flex-1 overflow-auto p-6 flex items-center justify-center"
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className="mermaid-svg-host bg-white dark:bg-neutral-950 rounded-xl p-6 shadow-2xl border border-slate-200 dark:border-neutral-800 origin-center transition-transform"
                style={{ transform: `scale(${zoomScale})` }}
                dangerouslySetInnerHTML={{ __html: svgHtml }}
              />
            </div>
          </div>
        )}
      </NodeViewWrapper>
    );
  }

  // 普通代码块：展示语言标签 + 一键复制，保留完整编辑能力
  return (
    <NodeViewWrapper as="div" className="relative my-3 group/code">
      <div
        contentEditable={false}
        className="flex items-center justify-between px-3 py-1 rounded-t-md bg-neutral-800 dark:bg-neutral-900 border-b border-neutral-700/80 text-[11px] text-neutral-400 select-none"
      >
        <input
          type="text"
          value={node.attrs.language || ''}
          onChange={(e) => updateAttributes({ language: e.target.value.trim().toLowerCase() || null })}
          placeholder="text"
          className="bg-transparent outline-none text-[11px] font-mono text-neutral-300 w-24 uppercase placeholder:text-neutral-500"
          title="输入语言名（如 mermaid / powershell / ts）"
        />
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-neutral-700 text-neutral-300"
          title="复制代码"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="!mt-0 !rounded-t-none">
        <NodeViewContent as="code" />
      </pre>
    </NodeViewWrapper>
  );
};

export const MermaidCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockNodeView);
  },
});
