import React, { useEffect, useMemo, useState } from 'react';
import { CloudUpload, FileCode2, FileSpreadsheet, FileText, FolderOpen, X } from 'lucide-react';
import type { NodeType } from '@yunshu/shared';
import { api } from '../lib/api';
import {
  revealLocalMarkdownInExplorer,
  saveLocalMarkdownLink,
  sha256Text,
  writeLocalMarkdownDisk,
} from '../lib/localMdSync';
import { markdownToHtml } from '../lib/markdown';
import { useAppStore } from '../store/useAppStore';
import { MoveNodeDialog, type MoveFolderOption } from './AppDialog';
import { CodeMirrorEditor } from './CodeMirrorEditor';

export interface LocalOnlyFileSession {
  localPath: string;
  fileName: string;
  ext: string;
  kind: 'text' | 'pdf' | 'office';
  content: string;
  fileSize?: number;
  blobUrl?: string;
  rawBytes?: Uint8Array;
  mimeType?: string;
}

interface Props {
  session: LocalOnlyFileSession;
  onClose: () => void;
  onPromotedToCloud: (nodeId: string) => void;
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * 本地电脑文件查看与编辑器（未开启自动上传的文件类型在此直接打开，支持存盘、PDF 本地阅读与一键上传至云端）
 */
export const LocalTextEditor: React.FC<Props> = ({ session, onClose, onPromotedToCloud }) => {
  const [content, setContent] = useState(session.content);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);

  const showTip = useAppStore((s) => s.showTip);
  const isOffline = useAppStore((s) => s.isOffline);
  const workspaceKey = useAppStore((s) => s.workspaceKey);
  const createNodeDurable = useAppStore((s) => s.createNodeDurable);
  const loadTree = useAppStore((s) => s.loadTree);
  const notesTree = useAppStore((s) => s.notesTree);
  const docsTree = useAppStore((s) => s.docsTree);

  const cloudFolderOptions = useMemo<MoveFolderOption[]>(() => {
    const tree = session.kind === 'text' ? notesTree : docsTree;
    const out: MoveFolderOption[] = [
      { id: null, title: session.kind === 'text' ? '笔记根目录' : '文档根目录', depth: 0 },
    ];
    const walk = (items: typeof tree, depth: number) => {
      for (const item of items) {
        if (item.nodeType === 'folder') {
          out.push({ id: item.id, title: item.title, depth });
          if (item.children.length > 0) walk(item.children, depth + 1);
        }
      }
    };
    walk(tree, 1);
    return out;
  }, [session.kind, notesTree, docsTree]);

  useEffect(() => {
    setContent(session.content);
    setDirty(false);
  }, [session.localPath, session.content]);

  const handleSaveLocal = async () => {
    if (session.kind !== 'text') return;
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
    if (session.kind !== 'text') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveLocal();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handlePromoteToCloud = async (targetParentId: string | null) => {
    setFolderPickerOpen(false);
    setPromoting(true);
    try {
      if (session.kind === 'text') {
        if (dirty) {
          await writeLocalMarkdownDisk(session.localPath, content);
          setDirty(false);
        }
        const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const contentHash = await sha256Text(normalized);
        const isMd = session.ext === 'md' || session.ext === 'markdown';
        const html = isMd
          ? markdownToHtml(normalized)
          : `<pre><code>${normalized.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></pre>`;
        const title = isMd ? session.fileName.replace(/\.(md|markdown)$/i, '') || '未命名 Markdown' : session.fileName;

        if (isOffline) {
          const created = await createNodeDurable({
            parentId: targetParentId,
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
            parentId: targetParentId,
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
        return;
      }

      // PDF / Word / Excel 上传到云端文档库
      if (isOffline) {
        showTip('当前处于离线模式，暂无法上传文档到云端', 'error');
        return;
      }
      if (!session.rawBytes) {
        showTip('未读取到原始文件字节，请重新从左侧「本地电脑」点击打开后再上传', 'error');
        return;
      }
      const ext = session.ext.toLowerCase();
      const nodeType: NodeType = ext === 'xlsx' || ext === 'xls' ? 'xlsx' : ext === 'pdf' ? 'pdf' : 'docx';
      const bytesCopy = new Uint8Array(session.rawBytes.byteLength);
      bytesCopy.set(session.rawBytes);
      const file = new File([bytesCopy], session.fileName, { type: session.mimeType || 'application/octet-stream' });
      const created = await api.createNode({
        parentId: targetParentId,
        title: session.fileName,
        nodeType,
        section: 'docs',
      });
      const hash = await computeSha256Hex(bytesCopy);
      const presign = await api.presignFile({
        nodeId: created.node.id,
        fileName: file.name,
        fileSize: file.size,
        sha256: hash,
        mimeType: file.type || 'application/octet-stream',
      });
      if (!presign.alreadyExists && presign.uploadUrl) {
        const putRes = await fetch(presign.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file,
        });
        if (!putRes.ok) throw new Error(`上传「${session.fileName}」失败`);
      }
      await api.commitFile({
        nodeId: created.node.id,
        baseVersion: 0,
        storageKey: presign.storageKey,
        fileName: file.name,
        fileSize: file.size,
        sha256: hash,
        mimeType: file.type || 'application/octet-stream',
        deviceName: '本地转存云端',
      });
      await loadTree();
      showTip(`已将「${session.fileName}」上传至云端文档库`);
      onPromotedToCloud(created.node.id);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '上传到云端失败', 'error');
    } finally {
      setPromoting(false);
    }
  };

  const IconComp =
    session.ext === 'xlsx' || session.ext === 'xls'
      ? FileSpreadsheet
      : session.kind === 'text'
      ? FileCode2
      : FileText;

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col bg-white dark:bg-black overflow-hidden">
      <div className="px-3 py-2 border-b border-slate-200 dark:border-neutral-800 bg-amber-50/70 dark:bg-amber-950/30 flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <IconComp className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">{session.fileName}</span>
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 shrink-0">
            本地电脑（未上传云端）
          </span>
          <span className="hidden lg:inline text-[11px] text-slate-400 truncate max-w-[340px]" title={session.localPath}>
            {session.localPath}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          {session.kind === 'text' && (
            <span className="text-[11px] text-slate-500 dark:text-slate-400 px-1.5 select-none">
              {saving ? '正在保存...' : dirty ? '未保存（Ctrl+S 保存）' : '已保存'}
            </span>
          )}

          <button
            type="button"
            disabled={promoting}
            onClick={() => setFolderPickerOpen(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
            title={session.kind === 'text' ? '上传到云树笔记并开启本地+云双向同步' : '上传到云端文档库'}
          >
            <CloudUpload className="w-3.5 h-3.5" />
            <span>{promoting ? '上传中...' : session.kind === 'text' ? '上传并云同步' : '上传到云端'}</span>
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

      {session.kind === 'text' ? (
        <CodeMirrorEditor
          value={content}
          fileName={session.fileName}
          onChange={(next) => {
            setContent(next);
            setDirty(true);
          }}
          onSave={() => void handleSaveLocal()}
        />
      ) : session.kind === 'pdf' && session.blobUrl ? (
        <iframe src={session.blobUrl} title={session.fileName} className="w-full flex-1 border-0 bg-slate-100 dark:bg-black" />
      ) : (
        <div className="flex-1 flex items-center justify-center p-6 bg-slate-50 dark:bg-black">
          <div className="max-w-md w-full rounded-xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-6 text-center space-y-3 shadow-sm">
            <IconComp className="w-10 h-10 text-blue-500 mx-auto" />
            <div className="text-base font-bold text-slate-900 dark:text-slate-100 break-all">{session.fileName}</div>
            <div className="text-xs text-slate-500 font-mono break-all">{session.localPath}</div>
            {typeof session.fileSize === 'number' && (
              <div className="text-xs text-slate-400">大小：{(session.fileSize / 1024).toFixed(1)} KB</div>
            )}
            <p className="text-xs text-slate-500 leading-relaxed">
              当前文件类型在设置中配置为「仅本地打开（不自动上传云端）」。你可以直接打开所在目录，或点击下方按钮将其上传到云端文档库并开启在线预览。
            </p>
            <div className="flex items-center justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => void revealLocalMarkdownInExplorer(session.localPath)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-700 dark:text-slate-200"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                打开所在目录
              </button>
              <button
                type="button"
                disabled={promoting}
                onClick={() => setFolderPickerOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                {promoting ? '上传中...' : '上传到云端预览'}
              </button>
            </div>
          </div>
        </div>
      )}

      <MoveNodeDialog
        open={folderPickerOpen}
        nodeTitle={`选择「${session.fileName}」要保存的云端目录`}
        currentParentId={null}
        options={cloudFolderOptions}
        onCancel={() => setFolderPickerOpen(false)}
        onConfirm={(parentId) => void handlePromoteToCloud(parentId)}
      />
    </div>
  );
};
