import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Check,
  Clock,
  ExternalLink,
  FolderInput,
  Inbox,
  RefreshCw,
  Send,
  Smartphone,
  X,
} from 'lucide-react';
import type { InboxItem, NodeTreeItem } from '@yunshu/shared';
import { api } from '../lib/api';
import {
  ackNativeShareCapture,
  bindNativeShareCapture,
  hasAndroidShareBridge,
  listNativeShareCaptures,
  type NativeShareCapture,
} from '../lib/androidShareBridge';
import { useAppStore } from '../store/useAppStore';
import { MoveNodeDialog, type MoveFolderOption } from './AppDialog';

function formatTime(raw: string): string {
  const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const InboxDrawer: React.FC = () => {
  const open = useAppStore((s) => s.inboxOpen);
  const setOpen = useAppStore((s) => s.setInboxOpen);
  const workspaceKey = useAppStore((s) => s.workspaceKey);
  const user = useAppStore((s) => s.user);
  const isOffline = useAppStore((s) => s.isOffline);
  const serverCapabilities = useAppStore((s) => s.serverCapabilities);
  const notesTree = useAppStore((s) => s.notesTree);
  const loadTree = useAppStore((s) => s.loadTree);
  const selectNode = useAppStore((s) => s.selectNode);
  const refreshInboxCount = useAppStore((s) => s.refreshInboxCount);
  const showTip = useAppStore((s) => s.showTip);

  const [tab, setTab] = useState<'pending' | 'archived'>('pending');
  const [items, setItems] = useState<InboxItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [nativeCaptures, setNativeCaptures] = useState<NativeShareCapture[]>([]);
  const [busyCaptureId, setBusyCaptureId] = useState<string | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<InboxItem | null>(null);

  const inboxSupported = serverCapabilities.includes('inboxV1');

  const refreshNativeCaptures = useCallback(() => {
    if (!hasAndroidShareBridge()) {
      setNativeCaptures([]);
      return;
    }
    const raw = listNativeShareCaptures();
    // 严格隔离：当前账号仅显示未绑定或绑定到当前 workspaceKey 的原生分享条目
    const visible = raw.filter((c) => !c.boundWorkspaceKey || c.boundWorkspaceKey === workspaceKey);
    setNativeCaptures(visible);
  }, [workspaceKey]);

  const deliverBoundNativeCaptures = useCallback(async () => {
    if (!hasAndroidShareBridge() || !workspaceKey || isOffline || !inboxSupported) return;
    const list = listNativeShareCaptures().filter((c) => c.boundWorkspaceKey === workspaceKey);
    let delivered = 0;
    for (const c of list) {
      try {
        const res = await api.createInboxItem({ captureId: c.captureId, text: c.text });
        if (res.item && res.item.captureId === c.captureId && useAppStore.getState().workspaceKey === workspaceKey) {
          const ack = ackNativeShareCapture(c.captureId, workspaceKey);
          if (ack.ok) delivered += 1;
        }
      } catch {
        // 保留待下次重连或手动重试
      }
    }
    refreshNativeCaptures();
    if (delivered > 0) {
      showTip(`已投递 ${delivered} 条本机分享到收件箱`);
    }
  }, [workspaceKey, isOffline, inboxSupported, refreshNativeCaptures, showTip]);

  const fetchServerItems = useCallback(
    async (cursor?: string) => {
      if (!inboxSupported || isOffline) return;
      setLoading(true);
      try {
        const res = await api.listInboxItems({ state: tab, limit: 30, cursor });
        setItems((prev) => (cursor ? [...prev, ...res.items] : res.items));
        setNextCursor(res.nextCursor);
        if (tab === 'pending' && !cursor) {
          void refreshInboxCount();
        }
      } catch (err) {
        showTip(err instanceof Error ? err.message : '加载收件箱失败', 'error');
      } finally {
        setLoading(false);
      }
    },
    [inboxSupported, isOffline, tab, refreshInboxCount, showTip]
  );

  useEffect(() => {
    if (!open) return;
    refreshNativeCaptures();
    void deliverBoundNativeCaptures().then(() => fetchServerItems());
  }, [open, tab, refreshNativeCaptures, deliverBoundNativeCaptures, fetchServerItems]);

  // Android 端回前台时主动刷新原生分享队列并自动投递已绑定条目
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshNativeCaptures();
        void deliverBoundNativeCaptures();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshNativeCaptures, deliverBoundNativeCaptures]);

  const archiveFolderOptions = useMemo<MoveFolderOption[]>(() => {
    const opts: MoveFolderOption[] = [{ id: null, title: '笔记根目录', depth: 0 }];
    const walk = (list: NodeTreeItem[], depth: number) => {
      for (const n of list) {
        if (n.nodeType !== 'folder') continue;
        opts.push({ id: n.id, title: n.title, depth });
        if (n.children.length > 0) walk(n.children, depth + 1);
      }
    };
    walk(notesTree, 1);
    return opts;
  }, [notesTree]);

  if (!open) return null;

  const handleConfirmBindAndSend = async (c: NativeShareCapture) => {
    if (!workspaceKey) {
      showTip('请先登录后再确认分享归属', 'error');
      return;
    }
    setBusyCaptureId(c.captureId);
    try {
      if (!c.boundWorkspaceKey) {
        const bindRes = bindNativeShareCapture(c.captureId, workspaceKey);
        if (!bindRes.ok) {
          showTip(bindRes.error || '绑定分享归属失败', 'error');
          return;
        }
      }
      refreshNativeCaptures();
      if (isOffline) {
        showTip('已确认归属并暂存在本机，联网后将自动投递到服务端收件箱');
        return;
      }
      const res = await api.createInboxItem({ captureId: c.captureId, text: c.text });
      if (res.item && res.item.captureId === c.captureId && useAppStore.getState().workspaceKey === workspaceKey) {
        ackNativeShareCapture(c.captureId, workspaceKey);
        refreshNativeCaptures();
        await fetchServerItems();
        showTip('已投递到云端收件箱');
      }
    } catch (err) {
      showTip(err instanceof Error ? err.message : '投递分享失败', 'error');
    } finally {
      setBusyCaptureId(null);
    }
  };

  const handleConfirmArchive = async (parentId: string | null) => {
    if (!archiveTarget) return;
    try {
      const res = await api.archiveInboxItem(archiveTarget.id, parentId);
      setArchiveTarget(null);
      await Promise.all([loadTree(), fetchServerItems(), refreshInboxCount()]);
      if (res.nodeAvailable) {
        selectNode(res.archivedNodeId, { recordRecent: true });
        setOpen(false);
        showTip('已归档为笔记并打开');
      } else {
        showTip('该条目此前已归档，但原笔记已被删除');
      }
    } catch (err) {
      showTip(err instanceof Error ? err.message : '归档失败', 'error');
      await loadTree().catch(() => {});
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px] flex justify-end"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full sm:w-[480px] lg:w-[540px] max-w-[96vw] h-full bg-white dark:bg-neutral-950 border-l border-slate-200 dark:border-neutral-800 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-black shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Inbox className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">分享收件箱</h3>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={loading || isOffline}
              onClick={() => {
                refreshNativeCaptures();
                void deliverBoundNativeCaptures().then(() => fetchServerItems());
              }}
              className="p-1.5 rounded-md text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-neutral-900 disabled:opacity-40"
              title="刷新收件箱"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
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

        {/* 待归档 / 已归档 Tab */}
        <div className="px-4 py-2 border-b border-slate-200 dark:border-neutral-800 bg-white dark:bg-black flex items-center gap-2 shrink-0">
          <div className="grid grid-cols-2 p-0.5 rounded-md bg-slate-100 dark:bg-neutral-900 border border-slate-200 dark:border-neutral-800 text-xs w-48">
            <button
              type="button"
              onClick={() => setTab('pending')}
              className={`py-1 rounded font-medium transition-colors ${
                tab === 'pending'
                  ? 'bg-white dark:bg-black text-blue-600 dark:text-blue-400 shadow-sm'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              待归档
            </button>
            <button
              type="button"
              onClick={() => setTab('archived')}
              className={`py-1 rounded font-medium transition-colors ${
                tab === 'archived'
                  ? 'bg-white dark:bg-black text-blue-600 dark:text-blue-400 shadow-sm'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              已归档
            </button>
          </div>
        </div>

        {/* 主列表 */}
        <div className="flex-1 overflow-y-auto p-3 space-y-3 bg-slate-50/40 dark:bg-black">
          {/* Android 本机待确认 / 待投递原生分享区 */}
          {nativeCaptures.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-blue-700 dark:text-blue-300 flex items-center gap-1.5 px-1">
                <Smartphone className="w-3.5 h-3.5" />
                本机暂存分享（已保存在本机，等待确认投递）
              </div>
              {nativeCaptures.map((c) => {
                const isBound = Boolean(c.boundWorkspaceKey);
                return (
                  <div
                    key={c.captureId}
                    className="p-3 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/30 space-y-2"
                  >
                    <div className="text-xs text-slate-800 dark:text-slate-100 whitespace-pre-wrap break-words max-h-32 overflow-y-auto">
                      {c.text}
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span>{formatTime(c.createdAt)}</span>
                      <button
                        type="button"
                        disabled={busyCaptureId === c.captureId}
                        onClick={() => void handleConfirmBindAndSend(c)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50"
                      >
                        {isBound ? <Send className="w-3 h-3" /> : <Check className="w-3 h-3" />}
                        {isBound
                          ? isOffline
                            ? '已绑定，等待联网投递'
                            : '立即投递'
                          : `保存到「${user?.displayName || '当前账号'}」`}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {!inboxSupported ? (
            <div className="py-16 text-center text-xs text-slate-400">
              当前服务端尚未支持收件箱接口（inboxV1），请先升级服务端
            </div>
          ) : isOffline ? (
            <div className="py-14 text-center text-xs text-amber-600 dark:text-amber-400">
              当前处于离线模式，联网后将自动加载云端收件箱列表
            </div>
          ) : loading && items.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-400">正在加载收件箱...</div>
          ) : items.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-400 leading-relaxed">
              <Inbox className="w-9 h-9 mx-auto mb-2.5 text-slate-300 dark:text-neutral-700" />
              {tab === 'pending'
                ? '暂无待归档内容，在 Android 任意应用中分享文字/链接到云树笔记即可出现在这里'
                : '暂无已归档记录'}
            </div>
          ) : (
            <>
              {items.map((item) => (
                <div
                  key={item.id}
                  className="p-3 rounded-lg border border-slate-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-950 space-y-2"
                >
                  <div className="text-xs text-slate-800 dark:text-slate-100 whitespace-pre-wrap break-words max-h-40 overflow-y-auto leading-relaxed">
                    {item.text}
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-neutral-900 text-[11px] text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {formatTime(item.createdAt)}
                    </span>

                    {tab === 'pending' ? (
                      <button
                        type="button"
                        onClick={() => setArchiveTarget(item)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-700 text-white font-medium"
                      >
                        <FolderInput className="w-3 h-3" />
                        归档为笔记
                      </button>
                    ) : item.archivedNodeId ? (
                      <button
                        type="button"
                        onClick={() => {
                          selectNode(item.archivedNodeId, { recordRecent: true });
                          setOpen(false);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-neutral-800 text-blue-600 dark:text-blue-400 hover:bg-slate-100 dark:hover:bg-neutral-900"
                      >
                        <ExternalLink className="w-3 h-3" />
                        打开笔记
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-slate-400">
                        <Archive className="w-3 h-3" />
                        已归档
                      </span>
                    )}
                  </div>
                </div>
              ))}

              {nextCursor && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void fetchServerItems(nextCursor)}
                  className="w-full py-2 text-xs text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50"
                >
                  {loading ? '加载中...' : '加载更多'}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <MoveNodeDialog
        open={Boolean(archiveTarget)}
        nodeTitle={archiveTarget ? archiveTarget.text.split('\n')[0].slice(0, 24) || '分享摘录' : ''}
        currentParentId="__none__"
        options={archiveFolderOptions}
        onConfirm={handleConfirmArchive}
        onCancel={() => setArchiveTarget(null)}
      />
    </div>
  );
};
