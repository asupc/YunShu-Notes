import React, { useEffect, useRef, useState } from 'react';
import { CloudUpload, FileCode2, FolderOpen, Save, X } from 'lucide-react';
import { api } from '../lib/api';
import {
  revealLocalMarkdownInExplorer,
  saveLocalMarkdownLink,
  sha256Text,
  writeLocalMarkdownDisk,
} from '../lib/localMdSync';
import { markdownToHtml } from '../lib/markdown';
import { useAppStore } from '../store/useAppStore';
import { DocumentFindBar } from './DocumentFindBar';

export interface LocalOnlyFileSession {
  localPath: string;
  fileName: string;
  ext: string;
  content: string;
}

interface Props {
  session: LocalOnlyFileSession;
  onClose: () => void;
  onPromotedToCloud: (nodeId: string) => void;
}

/**
 * 仅本地打开模式的文本/代码编辑器（不上传云端，直接读写本地磁盘；支持随时一键转存并开启云端双向同步）
 */
export const LocalTextEditor: React.FC<Props> = ({ session, onClose, onPromotedToCloud }) => {
  const [content, setContent] = useState(session.content);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [promoting, setPromoting] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dummyContainerRef = useRef<HTMLDivElement>(null);
  const showTip = useAppStore((s) => s.showTip);
  const isOffline = useAppStore((s) => s.isOffline);
  const workspaceKey = useAppStore((s) => s.workspaceKey);
  const createNodeDurable = useAppStore((s) => s.createNodeDurable);
  const loadTree = useAppStore((s) => s.loadTree);

  useEffect(() => {
    setContent(session.content);
    setDirty(false);
  }, [session.localPath, session.content]);

  const handleSaveLocal = async () => {
    setSaving(true);
    try {
      await writeLocalMarkdownDisk(session.localPath, content);
      setDirty(false);
      showTip(`已保存到本地文件「${session.fileName}」`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '保存本地文件失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveLocal();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handlePromoteToCloud = async () => {
    setPromoting(true);
    try {
      if (dirty) {
        await writeLocalMarkdownDisk(session.localPath, content);
        setDirty(false);
      }
      const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const contentHash = await sha256Text(normalized);
      const html =
        session.ext === 'md' || session.ext === 'markdown'
          ? markdownToHtml(normalized)
          : `<pre><code>${normalized.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></pre>`;
      const title =
        session.ext === 'md' || session.ext === 'markdown'
          ? session.fileName.replace(/\.(md|markdown)$/i, '') || '未命名 Markdown'
          : session.fileName;

      if (isOffline) {
        const created = await createNodeDurable({
          parentId: null,
          title,
          nodeType: 'markdown',
          section: 'notes',
          contentHtml: html,
          plainText: normalized,
        });
        if (workspaceKey) {
          saveLocalMarkdownLink(workspaceKey, {
            nodeId: created.id,
            localPath: session.localPath,
            lastSyncedHash: contentHash,
            lastSyncedRevision: 0,
            lastSyncedAt: new Date().toISOString(),
          });
        }
        showTip(`已将「${session.fileName}」转存并开启本地+云端双向同步`);
        onPromotedToCloud(created.id);
      } else {
        const created = await api.createNode({
          parentId: null,
          title,
          nodeType: 'markdown',
          section: 'notes',
          contentHtml: html,
          plainText: normalized,
        });
        if (workspaceKey) {
          saveLocalMarkdownLink(workspaceKey, {
            nodeId: created.node.id,
            localPath: session.localPath,
            lastSyncedHash: contentHash,
            lastSyncedRevision: created.noteRevision ?? created.node.noteRevision ?? 1,
            lastSyncedAt: new Date().toISOString(),
          });
        }
        await loadTree();
        showTip(`已将「${session.fileName}」上传并开启本地+云端双向同步`);
        onPromotedToCloud(created.node.id);
      }
    } catch (err) {
      showTip(err instanceof Error ? err.message : '上传到云端失败', 'error');
    } finally {
      setPromoting(false);
    }
  };

  return (
    <div ref={dummyContainerRef} className="flex-1 min-w-0 h-full flex flex-col bg-white dark:bg-black overflow-hidden">
      <div className="px-3 py-2 border-b border-slate-200 dark:border-neutral-800 bg-amber-50/70 dark:bg-amber-950/30 flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <FileCode2 className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">{session.fileName}</span>
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 shrink-0">
            仅本地模式（未上传云端）
          </span>
          <span className="hidden lg:inline text-[11px] text-slate-400 truncate max-w-[320px]" title={session.localPath}>
            {session.localPath}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          <DocumentFindBar
            containerRef={dummyContainerRef}
            textareaRef={textareaRef}
            textMode
            contentKey={`${session.localPath}:${content.length}`}
            placeholder="搜索/替换 (Ctrl+F)"
            onReplaceCurrent={(find, replaceWith, caseSensitive) => {
              const hay = caseSensitive ? content : content.toLowerCase();
              const needle = caseSensitive ? find : find.toLowerCase();
              const idx = hay.indexOf(needle);
              if (idx < 0) return false;
              setContent(content.slice(0, idx) + replaceWith + content.slice(idx + find.length));
              setDirty(true);
              return true;
            }}
            onReplaceAll={(find, replaceWith, caseSensitive) => {
              const escaped = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const re = new RegExp(escaped, caseSensitive ? 'g' : 'gi');
              const m = content.match(re);
              if (!m || m.length === 0) return 0;
              setContent(content.replace(re, () => replaceWith));
              setDirty(true);
              showTip(`已替换 ${m.length} 处`);
              return m.length;
            }}
          />

          <button
            type="button"
            disabled={saving || !dirty}
            onClick={() => void handleSaveLocal()}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40"
            title="保存到本机磁盘 (Ctrl+S)"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? '保存中...' : dirty ? '保存本地 *' : '已保存'}</span>
          </button>

          <button
            type="button"
            disabled={promoting}
            onClick={() => void handlePromoteToCloud()}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
            title="将该文件上传到云树笔记并开启本地+云双向同步"
          >
            <CloudUpload className="w-3.5 h-3.5" />
            <span>{promoting ? '上传中...' : '上传并云同步'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void revealLocalMarkdownInExplorer(session.localPath).catch((err) =>
                showTip(err instanceof Error ? err.message : '打开目录失败', 'error')
              );
            }}
            className="p-1.5 rounded-md border border-slate-200 dark:border-neutral-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-neutral-900"
            title="打开所在本地目录"
          >
            <FolderOpen className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800"
            title="关闭本地文件视图"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <textarea
        ref={textareaRef}
        value={content}
        onChange={(e) => {
          setContent(e.target.value);
          setDirty(true);
        }}
        spellCheck={false}
        className="flex-1 w-full h-full resize-none outline-none px-5 py-4 bg-slate-50/40 dark:bg-neutral-950 font-mono text-[13.5px] leading-7 text-slate-800 dark:text-slate-200"
      />
    </div>
  );
};
