import React, { useEffect, useState } from 'react';
import { BookTemplate, FileCode2, FileText, Trash2, X } from 'lucide-react';
import type { NoteTemplateItem } from '@yunshu/shared';
import { api } from '../lib/api';
import { markdownToHtml } from '../lib/markdown';
import { useAppStore } from '../store/useAppStore';

interface Props {
  open: boolean;
  onClose: () => void;
  targetParentId?: string | null;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function expandTemplateVars(raw: string, title: string): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  const dateStr = `${yyyy}-${mm}-${dd}`;
  const datetimeStr = `${dateStr} ${hh}:${mi}`;
  const weekday = WEEKDAYS[now.getDay()];

  return raw
    .replace(/\{\{title\}\}/g, title)
    .replace(/\{\{date\}\}/g, dateStr)
    .replace(/\{\{datetime\}\}/g, datetimeStr)
    .replace(/\{\{weekday\}\}/g, weekday);
}

export const TemplateModal: React.FC<Props> = ({ open, onClose, targetParentId = null }) => {
  const createNodeDurable = useAppStore((s) => s.createNodeDurable);
  const selectNode = useAppStore((s) => s.selectNode);
  const flushCurrentEditor = useAppStore((s) => s.flushCurrentEditor);
  const showTip = useAppStore((s) => s.showTip);

  const [templates, setTemplates] = useState<NoteTemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [docTitle, setDocTitle] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    void api
      .listTemplates()
      .then((res) => {
        setTemplates(res.templates);
        if (res.templates.length > 0) {
          setSelectedId(res.templates[0].id);
          setDocTitle(res.templates[0].title);
        }
      })
      .catch((err) => {
        showTip(err instanceof Error ? err.message : '加载模板库失败', 'error');
      })
      .finally(() => setLoading(false));
  }, [open, showTip]);

  if (!open) return null;

  const selected = templates.find((t) => t.id === selectedId) ?? templates[0] ?? null;

  const handleCreateFromTemplate = async () => {
    if (!selected) return;
    setCreating(true);
    try {
      await flushCurrentEditor();
      const finalTitle = docTitle.trim() || selected.title;
      const expandedPlain = expandTemplateVars(selected.plainText, finalTitle);
      const expandedHtml =
        selected.nodeType === 'markdown'
          ? markdownToHtml(expandedPlain)
          : expandTemplateVars(selected.contentHtml || `<p>${expandedPlain}</p>`, finalTitle);

      const created = await createNodeDurable({
        parentId: targetParentId,
        title: finalTitle,
        nodeType: selected.nodeType,
        section: 'notes',
        contentHtml: expandedHtml,
        plainText: expandedPlain,
      });
      selectNode(created.id, { recordRecent: true });
      showTip(`已基于模板「${selected.title}」创建文档`);
      onClose();
    } catch (err) {
      showTip(err instanceof Error ? err.message : '基于模板创建失败', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteTemplate = async (tpl: NoteTemplateItem) => {
    if (tpl.isBuiltin) return;
    try {
      await api.deleteTemplate(tpl.id);
      setTemplates((prev) => prev.filter((x) => x.id !== tpl.id));
      showTip(`已删除模板「${tpl.title}」`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '删除模板失败', 'error');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl bg-white dark:bg-neutral-950 rounded-xl shadow-2xl border border-slate-200 dark:border-neutral-800 overflow-hidden flex flex-col max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BookTemplate className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">文档模板库</h3>
            <span className="text-[11px] text-slate-400">支持自动替换 {'{{date}}'} / {'{{datetime}}'} / {'{{weekday}}'} / {'{{title}}'}</span>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden">
          <div className="w-full sm:w-60 shrink-0 border-b sm:border-b-0 sm:border-r border-slate-200 dark:border-neutral-800 overflow-y-auto p-2 space-y-1">
            {loading ? (
              <div className="py-8 text-center text-xs text-slate-400">加载中...</div>
            ) : (
              templates.map((tpl) => (
                <div
                  key={tpl.id}
                  onClick={() => {
                    setSelectedId(tpl.id);
                    setDocTitle(tpl.title);
                  }}
                  className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg cursor-pointer text-xs ${
                    selected?.id === tpl.id
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-semibold'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-neutral-900'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {tpl.nodeType === 'markdown' ? (
                      <FileCode2 className="w-3.5 h-3.5 text-purple-500 shrink-0" />
                    ) : (
                      <FileText className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                    )}
                    <span className="truncate">{tpl.title}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {tpl.isBuiltin ? (
                      <span className="text-[10px] px-1 py-0.2 rounded bg-slate-100 dark:bg-neutral-800 text-slate-400">
                        内置
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteTemplate(tpl);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-slate-400 hover:text-red-500"
                        title="删除自定义模板"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="flex-1 min-w-0 flex flex-col p-4 overflow-hidden">
            {selected ? (
              <>
                <div className="mb-3">
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">新建文档标题</label>
                  <input
                    type="text"
                    value={docTitle}
                    onChange={(e) => setDocTitle(e.target.value)}
                    placeholder="输入新文档标题..."
                    className="w-full px-3 py-1.5 text-sm rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                  />
                </div>
                <div className="text-[11px] font-medium text-slate-500 mb-1">模板内容预览</div>
                <pre className="flex-1 min-h-[180px] overflow-auto p-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap font-mono">
                  {expandTemplateVars(selected.plainText || selected.contentHtml, docTitle.trim() || selected.title)}
                </pre>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-xs text-slate-400">暂无模板</div>
            )}
          </div>
        </div>

        <div className="px-4 py-3 border-t border-slate-200 dark:border-neutral-800 flex items-center justify-end gap-2 bg-slate-50/70 dark:bg-black/40">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-neutral-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-neutral-900"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!selected || creating}
            onClick={() => void handleCreateFromTemplate()}
            className="px-4 py-1.5 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40"
          >
            {creating ? '创建中...' : '使用此模板创建'}
          </button>
        </div>
      </div>
    </div>
  );
};
