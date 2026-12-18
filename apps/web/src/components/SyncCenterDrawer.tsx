import React, { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  CloudDownload,
  CloudOff,
  CopyPlus,
  Download,
  ExternalLink,
  RefreshCw,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { exportCanvasToMarkdown, parseCanvasHtml } from '../lib/canvasFormat';
import {
  clearLegacyLocalStorageOfflineData,
  loadDraft,
  type DurableOperation,
} from '../lib/syncDb';
import { useAppStore } from '../store/useAppStore';
import { ConfirmDialog } from './AppDialog';

function opTypeLabel(type: DurableOperation['type']): string {
  switch (type) {
    case 'create':
      return '新建';
    case 'update':
      return '保存修改';
    case 'move':
      return '移动目录';
    case 'delete':
      return '移入回收站';
  }
}

function opStatusBadge(status: DurableOperation['status']): { text: string; cls: string } {
  switch (status) {
    case 'sending':
      return { text: '同步中', cls: 'bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300' };
    case 'conflict':
      return { text: '存在冲突', cls: 'bg-red-50 text-red-700 dark:bg-red-950/70 dark:text-red-300' };
    case 'failed':
      return { text: '同步失败', cls: 'bg-red-50 text-red-700 dark:bg-red-950/70 dark:text-red-300' };
    case 'blocked':
      return { text: '等待前置项', cls: 'bg-amber-50 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300' };
    default:
      return { text: '已保存在本机，待同步', cls: 'bg-amber-50 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300' };
  }
}

function downloadTextFile(filename: string, content: string, mime = 'text/markdown;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const SyncCenterDrawer: React.FC = () => {
  const open = useAppStore((s) => s.syncDrawerOpen);
  const setOpen = useAppStore((s) => s.setSyncDrawerOpen);
  const workspaceKey = useAppStore((s) => s.workspaceKey);
  const durableOps = useAppStore((s) => s.durableOps);
  const localMdConflicts = useAppStore((s) => s.localMdConflicts);
  const nodes = useAppStore((s) => s.nodes);
  const setLocalNavActive = useAppStore((s) => s.setLocalNavActive);
  const isOffline = useAppStore((s) => s.isOffline);
  const authExpired = useAppStore((s) => s.authExpired);
  const needsServerUpgrade = useAppStore((s) => s.needsServerUpgrade);
  const syncing = useAppStore((s) => s.syncing);
  const lastWriteConfirmedAt = useAppStore((s) => s.lastWriteConfirmedAt);
  const legacySnapshot = useAppStore((s) => s.legacySnapshot);
  const manualSync = useAppStore((s) => s.manualSync);
  const retryOperation = useAppStore((s) => s.retryOperation);
  const discardOperation = useAppStore((s) => s.discardOperation);
  const resolveConflictUseLocal = useAppStore((s) => s.resolveConflictUseLocal);
  const resolveConflictUseServer = useAppStore((s) => s.resolveConflictUseServer);
  const selectNode = useAppStore((s) => s.selectNode);
  const loadTree = useAppStore((s) => s.loadTree);
  const refreshLegacySnapshot = useAppStore((s) => s.refreshLegacySnapshot);
  const logout = useAppStore((s) => s.logout);
  const showTip = useAppStore((s) => s.showTip);

  const [busyOpId, setBusyOpId] = useState<string | null>(null);
  const [discardTarget, setDiscardTarget] = useState<DurableOperation | null>(null);
  const [resolveTarget, setResolveTarget] = useState<{ op: DurableOperation; mode: 'local' | 'server' } | null>(null);
  const [clearLegacyConfirm, setClearLegacyConfirm] = useState(false);

  if (!open) return null;

  const localMdConflictList = Object.values(localMdConflicts);
  const totalPendingCount = durableOps.length + localMdConflictList.length;

  const handleSaveConflictCopy = async (op: DurableOperation) => {
    if (!workspaceKey) return;
    setBusyOpId(op.opId);
    try {
      const draft = await loadDraft(workspaceKey, op.nodeId);
      const html = draft?.contentHtml ?? op.payload.contentHtml ?? '';
      const plainText = draft?.plainText ?? op.payload.plainText ?? '';
      const baseTitle = (draft?.title || op.payload.title || op.nodeTitle || '未命名笔记').slice(0, 180);
      const copyTitle = `${baseTitle}（本地副本）`;
      // 同一次冲突另存使用稳定 Idempotency-Key，防止丢响应时重复创建
      const stableCopyKey = `conflict-copy-${op.opId}`;
      const res = await api.createNode(
        {
          parentId: null,
          title: copyTitle,
          nodeType: 'note',
          section: 'notes',
          contentHtml: html,
          plainText,
        },
        { idempotencyKey: stableCopyKey }
      );
      await discardOperation(op.opId);
      await loadTree();
      selectNode(res.node.id);
      setOpen(false);
      showTip(`已将本地修改另存为「${copyTitle}」，服务端原件已保留`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '另存本地副本失败', 'error');
    } finally {
      setBusyOpId(null);
    }
  };

  const handleExportOpDraft = async (op: DurableOperation) => {
    if (!workspaceKey) return;
    const draft = await loadDraft(workspaceKey, op.nodeId);
    const title = draft?.title || op.payload.title || op.nodeTitle || '草稿';
    const html = draft?.contentHtml ?? op.payload.contentHtml ?? '';
    const md = exportCanvasToMarkdown(title, parseCanvasHtml(html, 720));
    downloadTextFile(`${title}-本地草稿.md`, md);
    showTip('已导出本地草稿 Markdown');
  };

  const handleExportLegacy = () => {
    downloadTextFile(
      `yunshu-legacy-offline-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(legacySnapshot, null, 2),
      'application/json;charset=utf-8'
    );
    showTip('已导出旧版离线数据快照');
  };

  const handleSaveLegacyNoteCopy = async (note: { nodeId: string; title: string; contentHtml: string; plainText: string }) => {
    try {
      const copyTitle = `${note.title.slice(0, 180)}（旧离线恢复）`;
      const res = await api.createNode(
        {
          parentId: null,
          title: copyTitle,
          nodeType: 'note',
          section: 'notes',
          contentHtml: note.contentHtml,
          plainText: note.plainText,
        },
        { idempotencyKey: `legacy-restore-${note.nodeId}` }
      );
      await loadTree();
      selectNode(res.node.id);
      setOpen(false);
      showTip(`已另存旧离线笔记「${copyTitle}」`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '另存旧离线笔记失败', 'error');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px] flex justify-end"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full sm:w-[460px] lg:w-[520px] sm:max-w-[96vw] h-full bg-white dark:bg-neutral-950 sm:border-l border-slate-200 dark:border-neutral-800 shadow-2xl flex flex-col overflow-hidden safe-area-shell"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-black shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {isOffline ? (
              <CloudOff className="w-4 h-4 text-amber-500 shrink-0" />
            ) : durableOps.some((o) => o.status === 'conflict' || o.status === 'failed') || localMdConflictList.length > 0 ? (
              <AlertTriangle className="w-4 h-4 text-red-500 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
            )}
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">同步中心</h3>
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-neutral-900 text-slate-500 dark:text-slate-400">
              {totalPendingCount} 项待处理
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={syncing}
              onClick={() => void manualSync()}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              立即同步
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-neutral-900"
              title="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 状态概览 */}
        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-neutral-800 text-xs space-y-1 bg-white dark:bg-black shrink-0">
          <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
            <span>连接状态</span>
            <span className={isOffline ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-emerald-600 dark:text-emerald-400 font-medium'}>
              {isOffline ? '离线（每 15 秒自动重连）' : '在线'}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span>最近一次写入确认</span>
            <span>
              {lastWriteConfirmedAt
                ? new Date(lastWriteConfirmedAt).toLocaleString('zh-CN')
                : '本次会话暂无写入确认'}
            </span>
          </div>
          {authExpired && (
            <div className="mt-2 p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 flex items-center justify-between gap-2">
              <span>登录凭证已失效，本地修改已安全保留。</span>
              <button
                type="button"
                onClick={() => logout()}
                className="px-2 py-1 rounded bg-amber-600 text-white text-[11px] font-medium shrink-0"
              >
                去登录
              </button>
            </div>
          )}
          {needsServerUpgrade && (
            <div className="mt-2 p-2.5 rounded-lg bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300">
              当前服务端未声明 durableSyncV1 能力，已暂停自动回放以避免覆盖，本地草稿可继续保存与导出。
            </div>
          )}
        </div>

        {/* 待同步 / 失败 / 冲突列表 */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5 bg-slate-50/40 dark:bg-black">
          {localMdConflictList.length > 0 &&
            localMdConflictList.map((conflict) => {
              const matchedNode = nodes.find((n) => n.id === conflict.nodeId);
              const docTitle = matchedNode?.title || '未命名文档';
              const isMissing = conflict.kind === 'local_missing';
              return (
                <div
                  key={`local-md-${conflict.nodeId}`}
                  className="p-3 rounded-lg border border-red-200 dark:border-red-900/70 bg-white dark:bg-neutral-950 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {docTitle}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-neutral-900 text-slate-500">
                          本地 Markdown
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-red-100 text-red-700 dark:bg-red-950/80 dark:text-red-300">
                          {isMissing ? '本地文件已移动/删除' : '双向修改冲突'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-1 break-all font-mono">
                        {conflict.localPath}
                      </div>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {isMissing
                      ? '原本地关联文件已不存在，请打开文档后选择重新关联本地文件或解除关联。'
                      : '本地文件与云端版本均已修改，请打开文档选择保留云端、采用本地或对比合并。'}
                  </div>
                  <div className="flex items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setLocalNavActive(false);
                        selectNode(conflict.nodeId);
                        setOpen(false);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-red-600 hover:bg-red-700 text-white"
                    >
                      <ExternalLink className="w-3 h-3" />
                      打开文档处理
                    </button>
                  </div>
                </div>
              );
            })}
          {totalPendingCount === 0 ? (
            <div className="py-16 text-center text-xs text-slate-400 leading-relaxed">
              <CheckCircle2 className="w-9 h-9 mx-auto mb-2.5 text-emerald-500/70" />
              所有本地修改均已收到服务端确认
            </div>
          ) : (
            durableOps.map((op) => {
              const badge = opStatusBadge(op.status);
              const busy = busyOpId === op.opId;
              const isConflict = op.status === 'conflict';
              return (
                <div
                  key={op.opId}
                  className="p-3 rounded-lg border border-slate-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-950 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {op.nodeTitle || '未命名节点'}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-neutral-900 text-slate-500">
                          {opTypeLabel(op.type)}
                        </span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${badge.cls}`}>
                          {badge.text}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-1">
                        发生于 {new Date(op.updatedAt).toLocaleString('zh-CN')} · 已尝试 {op.attempts} 次
                      </div>
                    </div>
                  </div>

                  {op.lastError && (
                    <div className="text-[11px] px-2.5 py-1.5 rounded bg-red-50/80 dark:bg-red-950/40 text-red-700 dark:text-red-300 leading-relaxed">
                      {op.lastError}
                    </div>
                  )}

                  <div className="flex items-center gap-1.5 flex-wrap pt-1">
                    {!isConflict && (
                      <button
                        type="button"
                        disabled={busy || syncing}
                        onClick={() => void retryOperation(op.opId)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-40"
                      >
                        <RefreshCw className="w-3 h-3" />
                        重试
                      </button>
                    )}

                    {isConflict && op.type === 'update' && (
                      <>
                        <button
                          type="button"
                          disabled={busy || isOffline}
                          onClick={() => setResolveTarget({ op, mode: 'local' })}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40"
                        >
                          <UploadCloud className="w-3 h-3" />
                          使用本地
                        </button>
                        <button
                          type="button"
                          disabled={busy || isOffline}
                          onClick={() => setResolveTarget({ op, mode: 'server' })}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
                        >
                          <CloudDownload className="w-3 h-3" />
                          使用服务端
                        </button>
                      </>
                    )}

                    {(op.type === 'update' || op.type === 'create') && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            selectNode(op.nodeId, { recordRecent: false });
                            setOpen(false);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900"
                        >
                          <ExternalLink className="w-3 h-3" />
                          {isConflict ? '打开笔记' : '打开草稿'}
                        </button>

                        {(isConflict || op.status === 'failed') && (
                          <button
                            type="button"
                            disabled={busy || isOffline}
                            onClick={() => void handleSaveConflictCopy(op)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60 disabled:opacity-40"
                          >
                            <CopyPlus className="w-3 h-3" />
                            另存本地副本
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => void handleExportOpDraft(op)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900"
                        >
                          <Download className="w-3 h-3" />
                          导出草稿
                        </button>
                      </>
                    )}

                    {(op.status === 'failed' || isConflict) && (
                      <button
                        type="button"
                        onClick={() => setDiscardTarget(op)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 ml-auto"
                      >
                        <Trash2 className="w-3 h-3" />
                        放弃此项
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}

          {/* 旧版 localStorage 离线数据受控恢复入口 */}
          {legacySnapshot.hasLegacyData && (
            <div className="mt-4 p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50/50 dark:bg-amber-950/30 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
                  <Archive className="w-4 h-4" />
                  检测到旧版离线数据（{legacySnapshot.pendingOpsCount} 条待发操作，{legacySnapshot.noteCount} 篇缓存）
                </div>
              </div>
              <p className="text-[11px] text-amber-700/90 dark:text-amber-300/80 leading-relaxed">
                为防止跨账号串数据，旧版离线数据不会自动提交到当前账号。你可以先导出备份，或将单篇草稿另存为新笔记。
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={handleExportLegacy}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded bg-amber-600 hover:bg-amber-700 text-white"
                >
                  <Download className="w-3 h-3" />
                  导出全部旧离线数据
                </button>
                <button
                  type="button"
                  onClick={() => setClearLegacyConfirm(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40"
                >
                  确认清除旧数据
                </button>
              </div>
              {legacySnapshot.notes.length > 0 && (
                <div className="pt-2 space-y-1 max-h-40 overflow-y-auto">
                  {legacySnapshot.notes.map((n) => (
                    <div
                      key={n.nodeId}
                      className="flex items-center justify-between gap-2 text-[11px] px-2 py-1 rounded bg-white/80 dark:bg-black/60 border border-amber-200/60 dark:border-amber-900/60"
                    >
                      <span className="truncate text-slate-700 dark:text-slate-200">{n.title}</span>
                      <button
                        type="button"
                        disabled={isOffline}
                        onClick={() => void handleSaveLegacyNoteCopy(n)}
                        className="text-blue-600 dark:text-blue-400 hover:underline shrink-0 disabled:opacity-40"
                      >
                        另存为新笔记
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(resolveTarget)}
        title={resolveTarget?.mode === 'local' ? '使用本地版本覆盖服务端' : '采用服务端最新版本'}
        description={
          resolveTarget?.mode === 'local'
            ? `确定用「${resolveTarget.op.nodeTitle}」的本地修改覆盖云端吗？云端原有内容会自动保存在「版本历史」中，随时可找回。`
            : `确定放弃「${resolveTarget?.op.nodeTitle ?? ''}」的本地冲突修改，并采用服务端最新版本吗？如需保留本地内容，请先点击「另存本地副本」或「导出草稿」。`
        }
        confirmText={resolveTarget?.mode === 'local' ? '确认使用本地' : '确认使用服务端'}
        danger={resolveTarget?.mode === 'server'}
        onConfirm={async () => {
          if (!resolveTarget) return;
          const { op, mode } = resolveTarget;
          setResolveTarget(null);
          setBusyOpId(op.opId);
          try {
            const ok =
              mode === 'local'
                ? await resolveConflictUseLocal(op.opId)
                : await resolveConflictUseServer(op.opId);
            if (ok) {
              selectNode(op.nodeId, { recordRecent: false });
            }
          } finally {
            setBusyOpId(null);
          }
        }}
        onCancel={() => setResolveTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(discardTarget)}
        title="放弃待同步修改"
        description={`确定放弃「${discardTarget?.nodeTitle ?? ''}」的这条待同步操作吗？建议先点击「导出草稿」或「另存本地副本」保留内容。`}
        confirmText="确认放弃"
        danger
        onConfirm={async () => {
          if (discardTarget) await discardOperation(discardTarget.opId);
          setDiscardTarget(null);
        }}
        onCancel={() => setDiscardTarget(null)}
      />

      <ConfirmDialog
        open={clearLegacyConfirm}
        title="清除旧版离线数据"
        description="确定清除浏览器中残留的旧版离线数据吗？清除前建议先点击「导出全部旧离线数据」备份。"
        confirmText="确认清除"
        danger
        onConfirm={() => {
          clearLegacyLocalStorageOfflineData();
          refreshLegacySnapshot();
          setClearLegacyConfirm(false);
          showTip('已清除旧版离线缓存数据');
        }}
        onCancel={() => setClearLegacyConfirm(false)}
      />
    </div>
  );
};
