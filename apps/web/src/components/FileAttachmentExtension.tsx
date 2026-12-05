import React from 'react';
import { mergeAttributes, Node } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { Download, FileArchive, FileCode2, FileSpreadsheet, FileText, Paperclip, Trash2 } from 'lucide-react';

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function pickFileIcon(fileName: string) {
  const lower = fileName.toLowerCase();
  if (/\.(xlsx|xls|csv)$/.test(lower)) return FileSpreadsheet;
  if (/\.(zip|rar|7z|tar|gz)$/.test(lower)) return FileArchive;
  if (/\.(json|xml|yaml|yml|ts|tsx|js|jsx|py|cs|java|sql|sh|ps1|md)$/.test(lower)) return FileCode2;
  if (/\.(pdf|doc|docx|txt)$/.test(lower)) return FileText;
  return Paperclip;
}

const FileAttachmentView: React.FC<NodeViewProps> = ({ node, selected, deleteNode }) => {
  const href = String(node.attrs.href || '');
  const fileName = String(node.attrs.fileName || '未命名附件');
  const size = Number(node.attrs.size || 0);
  const Icon = pickFileIcon(fileName);

  const handleDownload = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!href) return;
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.click();
  };

  return (
    <NodeViewWrapper as="div" className="my-2 select-none" contentEditable={false}>
      <div
        className={`inline-flex items-center gap-2.5 max-w-full px-3 py-2 rounded-lg border transition-colors ${
          selected
            ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/40 ring-1 ring-blue-500/40'
            : 'border-slate-200 dark:border-neutral-800 bg-slate-50/90 dark:bg-neutral-900/90 hover:border-blue-400/70 dark:hover:border-blue-700'
        }`}
      >
        <div className="w-8 h-8 rounded-md bg-blue-100/80 dark:bg-blue-950/80 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
          <Icon className="w-4 h-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate max-w-[320px] sm:max-w-[440px]" title={fileName}>
            {fileName}
          </div>
          {size > 0 && (
            <div className="text-[11px] text-slate-400 dark:text-neutral-500">{formatFileSize(size)}</div>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0 pl-1">
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-white dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-slate-700 dark:text-slate-200 hover:bg-blue-50 dark:hover:bg-blue-950/60 hover:text-blue-600 dark:hover:text-blue-300"
            title="下载附件"
          >
            <Download className="w-3 h-3" />
            <span>下载</span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              deleteNode();
            }}
            className="p-1 rounded text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/50"
            title="移除附件"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </NodeViewWrapper>
  );
};

export const FileAttachment = Node.create({
  name: 'fileAttachment',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      href: {
        default: '',
        parseHTML: (el) => el.getAttribute('href') || '',
      },
      fileName: {
        default: '未命名附件',
        parseHTML: (el) => el.getAttribute('data-filename') || el.textContent?.replace(/^📎\s*/, '').trim() || '未命名附件',
      },
      size: {
        default: 0,
        parseHTML: (el) => {
          const n = Number(el.getAttribute('data-size') || '0');
          return Number.isFinite(n) ? n : 0;
        },
      },
      mimeType: {
        default: 'application/octet-stream',
        parseHTML: (el) => el.getAttribute('data-mime') || 'application/octet-stream',
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'a[data-yunshu-attachment="1"]',
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const fileName = String(HTMLAttributes.fileName || '未命名附件');
    const size = Number(HTMLAttributes.size || 0);
    const mimeType = String(HTMLAttributes.mimeType || 'application/octet-stream');
    return [
      'a',
      mergeAttributes({
        'data-yunshu-attachment': '1',
        'data-filename': fileName,
        'data-size': String(size),
        'data-mime': mimeType,
        href: String(HTMLAttributes.href || ''),
        target: '_blank',
        rel: 'noopener noreferrer',
      }),
      `📎 ${fileName}`,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(FileAttachmentView);
  },
});
