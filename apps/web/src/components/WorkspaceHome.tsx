import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Clock,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  FolderSearch,
  HardDrive,
  Inbox,
  LogIn,
  Pin,
  Sparkles,
} from 'lucide-react';
import type { NodeMeta, NodeType } from '@yunshu/shared';
import { openLocalFileEntryFromDisk } from '../lib/localFileOpen';
import { useAppStore } from '../store/useAppStore';

function SmallNodeIcon({ type }: { type: NodeType }) {
  switch (type) {
    case 'folder':
      return <Folder className="w-4 h-4 text-amber-500 shrink-0" />;
    case 'markdown':
      return <FileCode2 className="w-4 h-4 text-purple-600 shrink-0" />;
    case 'docx':
      return <FileText className="w-4 h-4 text-blue-600 shrink-0" />;
    case 'xlsx':
      return <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />;
    case 'pdf':
      return <FileText className="w-4 h-4 text-red-600 shrink-0" />;
    default:
      return <FileText className="w-4 h-4 text-slate-500 shrink-0" />;
  }
}

function buildBreadcrumb(node: NodeMeta, byId: Map<string, NodeMeta>): string {
  const parts: string[] = [];
  let cur = node.parentId ? byId.get(node.parentId) : undefined;
  let guard = 0;
  while (cur && guard < 12) {
    parts.unshift(cur.title);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    guard += 1;
  }
  const rootLabel = node.section === 'docs' ? '文档' : '笔记';
  return parts.length > 0 ? `${rootLabel} / ${parts.join(' / ')}` : `${rootLabel} / 根目录`;
}

function formatOpenedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

export const WorkspaceHome: React.FC = () => {
  const user = useAppStore((s) => s.user);
  const localOnlyMode = useAppStore((s) => s.localOnlyMode);
  const exitLocalOnlyMode = useAppStore((s) => s.exitLocalOnlyMode);
  const localOpenedFiles = useAppStore((s) => s.localOpenedFiles);
  const nodes = useAppStore((s) => s.nodes);
  const recents = useAppStore((s) => s.recents);
  const inboxPendingCount = useAppStore((s) => s.inboxPendingCount);
  const selectNode = useAppStore((s) => s.selectNode);
  const locateNodeInTree = useAppStore((s) => s.locateNodeInTree);
  const setInboxOpen = useAppStore((s) => s.setInboxOpen);
  const isPureLocal = localOnlyMode && !user;

  const [showAllRecents, setShowAllRecents] = useState(false);

  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const resolvedRecents = useMemo(() => {
    return recents
      .map((r) => {
        const node = byId.get(r.nodeId);
        if (!node || node.isDeleted || node.nodeType === 'folder') return null;
        return { node, openedAt: r.openedAt, breadcrumb: buildBreadcrumb(node, byId) };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [recents, byId]);

  const continueItem = resolvedRecents[0] ?? null;
  const visibleRecents = showAllRecents ? resolvedRecents : resolvedRecents.slice(0, 10);

  const { pinnedNotes, pinnedDocs } = useMemo(() => {
    const pinned = nodes.filter((n) => !n.isDeleted && n.isPinned);
    return {
      pinnedNotes: pinned
        .filter((n) => n.section !== 'docs')
        .map((n) => ({ node: n, breadcrumb: buildBreadcrumb(n, byId) })),
      pinnedDocs: pinned
        .filter((n) => n.section === 'docs')
        .map((n) => ({ node: n, breadcrumb: buildBreadcrumb(n, byId) })),
    };
  }, [nodes, byId]);

  if (isPureLocal) {
    return (
      <div className="flex-1 min-w-0 h-full overflow-y-auto bg-white dark:bg-black px-4 sm:px-8 py-6">
        <div className="max-w-3xl mx-auto space-y-6">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <HardDrive className="w-5 h-5 text-amber-500" />
                纯本地工作区
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                免登录离线使用：所有文件均直接读写本机磁盘，不连接、不上传任何云端服务器
              </p>
            </div>
            <button
              type="button"
              onClick={() => exitLocalOnlyMode()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-xs font-medium text-blue-700 dark:text-blue-300 transition-colors"
            >
              <LogIn className="w-4 h-4" />
              <span>登录云端账号</span>
            </button>
          </div>

          <div className="p-4 rounded-xl border border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-950 space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            <div className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <FolderOpen className="w-4 h-4 text-blue-500" />
              开始使用
            </div>
            <p>1. 点击左侧「打开目录」挂载本机文件夹，支持直接编辑 Markdown、代码与文本文件（含 Shiki 高亮与实时分屏预览）。</p>
            <p>2. 也可直接将本机文件或文件夹拖入窗口打开；随时可通过右上角「登录云端」切换到云同步模式。</p>
          </div>

          {localOpenedFiles.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                最近打开的本地文件
              </h2>
              <div className="divide-y divide-slate-100 dark:divide-neutral-900 rounded-xl border border-slate-200 dark:border-neutral-800 overflow-hidden bg-white dark:bg-neutral-950">
                {localOpenedFiles.slice(0, 12).map((lf) => (
                  <button
                    key={lf.id}
                    type="button"
                    onClick={() => void openLocalFileEntryFromDisk(lf.localPath)}
                    className="w-full px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-neutral-900 text-left transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {lf.kind === 'text' ? (
                        <FileCode2 className="w-4 h-4 text-amber-500 shrink-0" />
                      ) : lf.ext === 'xlsx' || lf.ext === 'xls' ? (
                        <FileSpreadsheet className="w-4 h-4 text-emerald-500 shrink-0" />
                      ) : (
                        <FileText className="w-4 h-4 text-red-500 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate">{lf.fileName}</div>
                        <div className="text-[11px] text-slate-400 font-mono truncate">{lf.localPath}</div>
                      </div>
                    </div>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto bg-white dark:bg-black px-4 sm:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* 顶部欢迎与收件箱快捷入口 */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-blue-500" />
              工作区首页
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              继续上次编辑、快速访问置顶内容，或查看跨端分享收件箱
            </p>
          </div>

          <button
            type="button"
            onClick={() => setInboxOpen(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-950 hover:border-blue-400 dark:hover:border-blue-600 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors"
          >
            <Inbox className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <span>收件箱</span>
            {inboxPendingCount > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-blue-600 text-white font-semibold">
                {inboxPendingCount}
              </span>
            )}
          </button>
        </div>

        {/* 继续上次 */}
        {continueItem && (
          <section className="space-y-2">
            <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
              继续上次
            </h2>
            <div className="p-4 rounded-xl border border-blue-200/80 dark:border-blue-900/70 bg-blue-50/40 dark:bg-blue-950/25 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => selectNode(continueItem.node.id, { recordRecent: true })}
                className="flex items-center gap-3 min-w-0 flex-1 text-left group"
              >
                <div className="w-10 h-10 rounded-lg bg-white dark:bg-black border border-blue-200/70 dark:border-blue-900 flex items-center justify-center shrink-0">
                  <SmallNodeIcon type={continueItem.node.nodeType} />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate group-hover:text-blue-600 dark:group-hover:text-blue-400">
                    {continueItem.node.title}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {continueItem.breadcrumb} · {formatOpenedAt(continueItem.openedAt)}
                  </div>
                </div>
              </button>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => locateNodeInTree(continueItem.node.id)}
                  className="p-2 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-500"
                  title="定位到目录"
                >
                  <FolderSearch className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => selectNode(continueItem.node.id, { recordRecent: true })}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                >
                  继续
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </section>
        )}

        {/* 最近打开 */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              最近打开（本机）
            </h2>
            {resolvedRecents.length > 10 && (
              <button
                type="button"
                onClick={() => setShowAllRecents((v) => !v)}
                className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
              >
                {showAllRecents ? '收起' : `展开全部（${resolvedRecents.length}）`}
              </button>
            )}
          </div>

          {visibleRecents.length === 0 ? (
            <div className="p-6 rounded-xl border border-dashed border-slate-200 dark:border-neutral-800 text-center text-xs text-slate-400">
              还没有本机最近打开记录，在左侧目录树中打开任意笔记或文档即可自动记录
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {visibleRecents.map(({ node, openedAt, breadcrumb }) => (
                <div
                  key={node.id}
                  className="group p-3 rounded-lg border border-slate-200/80 dark:border-neutral-800 bg-slate-50/40 dark:bg-neutral-950 hover:border-blue-400 dark:hover:border-blue-600 flex items-center justify-between gap-2 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => selectNode(node.id, { recordRecent: true })}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                  >
                    <SmallNodeIcon type={node.nodeType} />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                        {node.title}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate mt-0.5">
                        {breadcrumb} · {formatOpenedAt(openedAt)}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => locateNodeInTree(node.id)}
                    className="p-1.5 rounded text-slate-400 hover:text-blue-600 hover:bg-slate-200/60 dark:hover:bg-neutral-900 shrink-0 opacity-70 group-hover:opacity-100"
                    title="定位到目录"
                  >
                    <FolderSearch className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 置顶快捷访问（按笔记 / 文档分组） */}
        <section className="space-y-3">
          <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
            <Pin className="w-3.5 h-3.5 text-amber-500" />
            置顶快捷访问
          </h2>

          {pinnedNotes.length === 0 && pinnedDocs.length === 0 ? (
            <div className="p-5 rounded-xl border border-dashed border-slate-200 dark:border-neutral-800 text-center text-xs text-slate-400">
              暂无置顶项，可在左侧目录树右键任意目录、笔记或文档选择「置顶节点」
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {pinnedNotes.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-400">置顶笔记与目录</div>
                  {pinnedNotes.map(({ node, breadcrumb }) => (
                    <div
                      key={node.id}
                      className="p-2.5 rounded-lg border border-slate-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:border-blue-400 dark:hover:border-blue-600 flex items-center justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => selectNode(node.id, { recordRecent: node.nodeType !== 'folder' })}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left"
                      >
                        <SmallNodeIcon type={node.nodeType} />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate">
                            {node.title}
                          </div>
                          <div className="text-[10px] text-slate-400 truncate">{breadcrumb}</div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => locateNodeInTree(node.id)}
                        className="p-1 rounded text-slate-400 hover:text-blue-600"
                        title="定位到目录"
                      >
                        <FolderSearch className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {pinnedDocs.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-400">置顶文档与目录</div>
                  {pinnedDocs.map(({ node, breadcrumb }) => (
                    <div
                      key={node.id}
                      className="p-2.5 rounded-lg border border-slate-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:border-blue-400 dark:hover:border-blue-600 flex items-center justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => selectNode(node.id, { recordRecent: node.nodeType !== 'folder' })}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left"
                      >
                        <SmallNodeIcon type={node.nodeType} />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate">
                            {node.title}
                          </div>
                          <div className="text-[10px] text-slate-400 truncate">{breadcrumb}</div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => locateNodeInTree(node.id)}
                        className="p-1 rounded text-slate-400 hover:text-blue-600"
                        title="定位到目录"
                      >
                        <FolderSearch className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
