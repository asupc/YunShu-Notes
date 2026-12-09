import { sanitizeHtml } from '../lib/sanitizeHtml';
import React, { useEffect, useState } from 'react';
import { ArrowLeftRight, FileCode2, FileText, X } from 'lucide-react';
import type { NodeMeta } from '@yunshu/shared';
import { api } from '../lib/api';
import { parseCanvasHtml } from '../lib/canvasFormat';
import { markdownToHtml, resolveMarkdownSource } from '../lib/markdown';
import { loadCachedNoteContent } from '../lib/offlineCache';

interface Props {
  node: NodeMeta;
  onClose: () => void;
  onPromoteToMain: (nodeId: string) => void;
}

/**
 * 右侧只读分屏对照阅读面板（用于与主编辑区双文档对照）
 */
export const SplitPreviewPane: React.FC<Props> = ({ node, onClose, onPromoteToMain }) => {
  const [loading, setLoading] = useState(true);
  const [html, setHtml] = useState('');
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setHtml('');
    setPdfUrl(null);

    void (async () => {
      try {
        if (node.nodeType === 'pdf' || node.nodeType === 'docx' || node.nodeType === 'xlsx') {
          if (node.nodeType === 'docx') {
            const inline = await api.getInlinePreview(node.id).catch(() => null);
            if (!cancelled && inline?.kind === 'docx') {
              setHtml(inline.html);
              setLoading(false);
              return;
            }
          }
          const urls = await api.getFileUrls(node.id);
          if (!cancelled) {
            if (urls.previewPdfUrl) {
              setPdfUrl(urls.previewPdfUrl);
            } else {
              setError('当前 Office 文件暂未生成对照预览，点击左上角切换到主区查看');
            }
          }
          return;
        }

        const cached = loadCachedNoteContent(node.id);
        let contentHtml = cached?.contentHtml ?? '';
        let plainText = cached?.plainText ?? '';
        try {
          const detail = await api.getNode(node.id);
          contentHtml = detail.contentHtml;
          plainText = detail.plainText;
        } catch {
          /* 离线时使用本地缓存 */
        }
        if (cancelled) return;

        if (node.nodeType === 'markdown') {
          const md = resolveMarkdownSource(plainText, contentHtml);
          setHtml(markdownToHtml(md));
        } else {
          const blocks = parseCanvasHtml(contentHtml);
          const merged = blocks.map((b) => b.html).filter(Boolean).join('<hr class="my-4 opacity-30" />');
          setHtml(merged || contentHtml || '<p class="text-slate-400">暂无内容</p>');
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载对照文档失败');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [node.id, node.nodeType]);

  return (
    <div className="w-1/2 min-w-[320px] max-w-[55%] h-full flex flex-col border-l border-slate-200 dark:border-neutral-800 bg-white dark:bg-black shrink-0">
      <div className="h-9 px-3 border-b border-slate-200 dark:border-neutral-800 bg-slate-50/90 dark:bg-neutral-950 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          {node.nodeType === 'markdown' ? (
            <FileCode2 className="w-3.5 h-3.5 text-violet-500 shrink-0" />
          ) : (
            <FileText className="w-3.5 h-3.5 text-blue-500 shrink-0" />
          )}
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
            分屏对照：{node.title}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onPromoteToMain(node.id)}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-neutral-800"
            title="在左侧主编辑区打开此文档"
          >
            <ArrowLeftRight className="w-3 h-3" />
            <span>主区编辑</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800"
            title="关闭分屏对照"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto">
        {loading ? (
          <div className="h-full flex items-center justify-center text-xs text-slate-400">正在加载对照内容...</div>
        ) : error ? (
          <div className="h-full flex items-center justify-center p-6 text-xs text-slate-500 text-center">{error}</div>
        ) : pdfUrl ? (
          <iframe src={pdfUrl} title={node.title} className="w-full h-full border-0" />
        ) : (
          <div
            className="md-preview ProseMirror w-full max-w-none px-5 py-4 text-sm text-slate-800 dark:text-slate-200"
            dangerouslySetInnerHTML={{ __html: sanitizeHtml(html) }}
          />
        )}
      </div>
    </div>
  );
};
