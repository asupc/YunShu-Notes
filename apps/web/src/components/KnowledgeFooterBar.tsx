import React, { useCallback, useEffect, useState } from 'react';
import { BookmarkPlus, ChevronDown, ChevronUp, Hash, Link2, Plus, X } from 'lucide-react';
import type { BacklinkItem } from '@yunshu/shared';
import { api } from '../lib/api';
import { useAppStore } from '../store/useAppStore';

export const TAGS_CHANGED_EVENT = 'yunshu-tags-changed';

interface Props {
  nodeId: string;
  nodeTitle: string;
  nodeType: 'note' | 'markdown';
  getCurrentContent: () => { contentHtml: string; plainText: string };
  contentVersionKey: string | number;
}

export const KnowledgeFooterBar: React.FC<Props> = ({
  nodeId,
  nodeTitle,
  nodeType,
  getCurrentContent,
  contentVersionKey,
}) => {
  const isOffline = useAppStore((s) => s.isOffline);
  const selectNode = useAppStore((s) => s.selectNode);
  const flushCurrentEditor = useAppStore((s) => s.flushCurrentEditor);
  const showTip = useAppStore((s) => s.showTip);

  const [manualTags, setManualTags] = useState<string[]>([]);
  const [inlineTags, setInlineTags] = useState<string[]>([]);
  const [addingTag, setAddingTag] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [backlinks, setBacklinks] = useState<BacklinkItem[]>([]);
  const [backlinksOpen, setBacklinksOpen] = useState(false);
  const [savingTpl, setSavingTpl] = useState(false);

  const refreshMeta = useCallback(async () => {
    if (isOffline || nodeId.startsWith('tmp_')) return;
    try {
      const [tagRes, blRes] = await Promise.all([
        api.getNodeTags(nodeId).catch(() => null),
        api.getBacklinks(nodeId).catch(() => null),
      ]);
      if (tagRes) {
        setManualTags(tagRes.manualTags);
        setInlineTags(tagRes.inlineTags);
      }
      if (blRes) {
        setBacklinks(blRes.backlinks);
      }
    } catch {
      /* ignore */
    }
  }, [isOffline, nodeId]);

  useEffect(() => {
    void refreshMeta();
  }, [refreshMeta, contentVersionKey]);

  const handleAddTag = async () => {
    const clean = tagInput.trim().replace(/^#+/, '');
    if (!clean) {
      setAddingTag(false);
      return;
    }
    const next = Array.from(new Set([...manualTags, clean]));
    setTagInput('');
    setAddingTag(false);
    setManualTags(next);
    try {
      await api.setNodeTags(nodeId, next);
      window.dispatchEvent(new Event(TAGS_CHANGED_EVENT));
    } catch (err) {
      showTip(err instanceof Error ? err.message : '保存标签失败', 'error');
    }
  };

  const handleRemoveManualTag = async (tag: string) => {
    const next = manualTags.filter((t) => t !== tag);
    setManualTags(next);
    try {
      await api.setNodeTags(nodeId, next);
      window.dispatchEvent(new Event(TAGS_CHANGED_EVENT));
    } catch (err) {
      showTip(err instanceof Error ? err.message : '移除标签失败', 'error');
    }
  };

  const handleSaveAsTemplate = async () => {
    if (isOffline) {
      showTip('离线模式下暂无法保存模板', 'error');
      return;
    }
    setSavingTpl(true);
    try {
      const { contentHtml, plainText } = getCurrentContent();
      await api.createTemplate({
        title: `${nodeTitle || '未命名'} 模板`,
        nodeType,
        contentHtml,
        plainText,
      });
      showTip(`已将「${nodeTitle || '当前文档'}」存为模板`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '保存模板失败', 'error');
    } finally {
      setSavingTpl(false);
    }
  };

  const allTags = Array.from(new Set([...manualTags, ...inlineTags]));

  return (
    <div className="shrink-0 border-t border-slate-200 dark:border-neutral-800 bg-slate-50/75 dark:bg-neutral-950/90 text-xs">
      <div className="px-3 py-1.5 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          <span className="inline-flex items-center gap-0.5 text-[11px] text-slate-400 shrink-0">
            <Hash className="w-3 h-3" />
            标签
          </span>
          {allTags.map((tag) => {
            const isManual = manualTags.includes(tag);
            return (
              <span
                key={tag}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/70 dark:border-blue-900"
              >
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('yunshu-filter-tag', { detail: { tag } }))}
                  className="hover:underline"
                  title={`按 #${tag} 筛选文档`}
                >
                  #{tag}
                </button>
                {isManual && !isOffline && (
                  <button
                    type="button"
                    onClick={() => void handleRemoveManualTag(tag)}
                    className="text-blue-400 hover:text-red-500"
                    title="移除标签"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </span>
            );
          })}
          {!isOffline &&
            (addingTag ? (
              <input
                autoFocus
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onBlur={() => void handleAddTag()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleAddTag();
                  } else if (e.key === 'Escape') {
                    setAddingTag(false);
                    setTagInput('');
                  }
                }}
                placeholder="输入标签回车"
                className="w-24 px-1.5 py-0.5 text-[11px] rounded border border-blue-400 bg-white dark:bg-black text-slate-800 dark:text-slate-100 outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => setAddingTag(true)}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[11px] text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-slate-200/60 dark:hover:bg-neutral-800"
                title="添加文档标签"
              >
                <Plus className="w-3 h-3" />
                <span>添加</span>
              </button>
            ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={savingTpl || isOffline}
            onClick={() => void handleSaveAsTemplate()}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-neutral-800 disabled:opacity-40"
            title="将当前文档保存为可复用模板"
          >
            <BookmarkPlus className="w-3 h-3" />
            <span>存为模板</span>
          </button>

          <button
            type="button"
            onClick={() => setBacklinksOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] transition-colors ${
              backlinks.length > 0
                ? 'bg-violet-50 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 border border-violet-200/70 dark:border-violet-900'
                : 'text-slate-500 hover:bg-slate-200/70 dark:hover:bg-neutral-800'
            }`}
          >
            <Link2 className="w-3 h-3" />
            <span>反向链接（{backlinks.length}）</span>
            {backlinksOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {backlinksOpen && (
        <div className="px-3 pb-2.5 pt-1 border-t border-slate-200/70 dark:border-neutral-800/80 max-h-40 overflow-y-auto space-y-1">
          {backlinks.length === 0 ? (
            <div className="text-[11px] text-slate-400 py-1">
              暂无其他文档引用本文（在其他笔记中输入 <code className="font-mono">[[{nodeTitle}]]</code> 即可建立双向链接）
            </div>
          ) : (
            backlinks.map((bl) => (
              <button
                key={bl.sourceId}
                type="button"
                onClick={() => {
                  void flushCurrentEditor().then((ok) => {
                    if (ok) selectNode(bl.sourceId, { recordRecent: true });
                  });
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-md bg-white dark:bg-neutral-900 border border-slate-200/70 dark:border-neutral-800 hover:border-blue-400 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-800 dark:text-slate-100 truncate">{bl.sourceTitle}</span>
                  <span className="text-[10px] text-slate-400 uppercase shrink-0">{bl.sourceType}</span>
                </div>
                {bl.snippet && (
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">{bl.snippet}</div>
                )}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};
