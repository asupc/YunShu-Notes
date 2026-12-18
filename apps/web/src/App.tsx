import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Columns2, FileCode, FileSpreadsheet, FileText, HardDrive, Home, LogIn, Menu, PanelLeft, Pin, RefreshCw, X } from 'lucide-react';
import { AuthScreen } from './components/AuthScreen';
import { MarkdownEditor } from './components/MarkdownEditor';
import { NoteEditor } from './components/NoteEditor';
import { FolderGridView } from './components/FolderGridView';
import { OfficePreview } from './components/OfficePreview';
import { LocalTextEditor, type LocalOnlyFileSession } from './components/LocalTextEditor';
import { SearchModal } from './components/SearchModal';
import { SettingsModal } from './components/SettingsModal';
import { UploadProgressModal } from './components/UploadProgressModal';
import { SplitPreviewPane } from './components/SplitPreviewPane';
import { InboxDrawer } from './components/InboxDrawer';
import { SyncCenterDrawer } from './components/SyncCenterDrawer';
import { TrashDrawer } from './components/TrashDrawer';
import { WorkspaceHome } from './components/WorkspaceHome';
import { SidebarTree } from './components/SidebarTree';
import { useLayoutMode } from './hooks/useLayoutMode';
import { isTauriRuntime } from './lib/api';
import { APP_SETTINGS_CHANGED_EVENT, loadAppSettings, syncCustomFormatsToDesktop } from './lib/appSettings';
import { consumePendingLocalOpenFiles, handleNativeFileDrop, openLocalWorkspaceFileFromDisk, type NativeFileDropDetail } from './lib/localFileOpen';
import {
  findLocalMarkdownLinkByPath,
  listLocalMarkdownLinks,
  readLocalMarkdownDisk,
  syncLinkedLocalFileFromDisk,
  syncWatchedLocalMarkdownFiles,
} from './lib/localMdSync';
import { useAppStore } from './store/useAppStore';

function formatSyncTime(iso: string | null): string {
  if (!iso) return '尚未同步';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '尚未同步';
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

// 文档预览/编辑器出错时只降级主内容区，避免整个应用白屏。
type EditorErrorBoundaryProps = { children: React.ReactNode; resetKey?: string };

class EditorErrorBoundary extends React.Component<
  EditorErrorBoundaryProps,
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: EditorErrorBoundaryProps) {
    // 切换到另一篇文档时自动恢复，不必整页刷新
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  componentDidCatch(error: unknown) {
    console.error('[Editor] 渲染失败', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md text-center p-8 bg-white dark:bg-black rounded-xl border border-slate-200 dark:border-neutral-800 shadow-sm">
            <p className="text-base font-semibold text-slate-800 dark:text-slate-100 mb-2">
              内容加载异常
            </p>
            <p className="text-xs text-slate-500 mb-5">
              请重新加载；若问题持续，可切换到其他文档后再返回。
            </p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false })}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700"
            >
              重新加载
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export const App: React.FC = () => {
  const user = useAppStore((s) => s.user);
  const localOnlyMode = useAppStore((s) => s.localOnlyMode);
  const exitLocalOnlyMode = useAppStore((s) => s.exitLocalOnlyMode);
  const workspaceKey = useAppStore((s) => s.workspaceKey);
  const authChecked = useAppStore((s) => s.authChecked);
  const isPureLocal = localOnlyMode && !user;
  const nodes = useAppStore((s) => s.nodes);
  const activeNodeId = useAppStore((s) => s.activeNodeId);
  const openTabIds = useAppStore((s) => s.openTabIds);
  const theme = useAppStore((s) => s.theme);
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const mobileDrawerOpen = useAppStore((s) => s.mobileDrawerOpen);
  const syncing = useAppStore((s) => s.syncing);
  const isOffline = useAppStore((s) => s.isOffline);
  const authExpired = useAppStore((s) => s.authExpired);
  const needsServerUpgrade = useAppStore((s) => s.needsServerUpgrade);
  const durableOps = useAppStore((s) => s.durableOps);
  const localMdConflicts = useAppStore((s) => s.localMdConflicts);
  const pendingCount = useAppStore((s) => s.pendingCount);
  const lastWriteConfirmedAt = useAppStore((s) => s.lastWriteConfirmedAt);
  const lastSyncedAt = useAppStore((s) => s.lastSyncedAt);
  const statusTip = useAppStore((s) => s.statusTip);
  const dismissTip = useAppStore((s) => s.dismissTip);
  const homeVisible = useAppStore((s) => s.homeVisible);

  const initAuth = useAppStore((s) => s.initAuth);
  const manualSync = useAppStore((s) => s.manualSync);
  const tryReconnect = useAppStore((s) => s.tryReconnect);
  const flushCurrentEditor = useAppStore((s) => s.flushCurrentEditor);
  const openWorkspaceHome = useAppStore((s) => s.openWorkspaceHome);
  const selectNode = useAppStore((s) => s.selectNode);
  const closeTab = useAppStore((s) => s.closeTab);
  const closeOtherTabs = useAppStore((s) => s.closeOtherTabs);
  const closeAllTabs = useAppStore((s) => s.closeAllTabs);
  const closeLeftTabs = useAppStore((s) => s.closeLeftTabs);
  const closeRightTabs = useAppStore((s) => s.closeRightTabs);
  const [tabMenu, setTabMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);
  const [tabScrollOverflow, setTabScrollOverflow] = useState<{ left: boolean; right: boolean }>({
    left: false,
    right: false,
  });
  const pinnedTabIds = useAppStore((s) => s.pinnedTabIds);
  const togglePinTab = useAppStore((s) => s.togglePinTab);
  const reorderTabs = useAppStore((s) => s.reorderTabs);
  const splitNodeId = useAppStore((s) => s.splitNodeId);
  const setSplitNodeId = useAppStore((s) => s.setSplitNodeId);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const localOpenedFiles = useAppStore((s) => s.localOpenedFiles);
  const [localSessionMap, setLocalSessionMap] = useState<Record<string, LocalOnlyFileSession>>({});
  const setSyncDrawerOpen = useAppStore((s) => s.setSyncDrawerOpen);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const setMobileDrawerOpen = useAppStore((s) => s.setMobileDrawerOpen);
  const setSearchOpen = useAppStore((s) => s.setSearchOpen);

  const { layoutMode, isSplitLayout, isTouchDevice } = useLayoutMode();
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('yunshu_sidebar_width') || '268');
    return Number.isFinite(saved) && saved >= 180 && saved <= 640 ? saved : 268;
  });
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const [headerMetaSlot, setHeaderMetaSlot] = useState<HTMLDivElement | null>(null);
  const [headerActionsSlot, setHeaderActionsSlot] = useState<HTMLDivElement | null>(null);

  const resizingRef = useRef(false);
  const latestSidebarWidthRef = useRef(sidebarWidth);
  latestSidebarWidthRef.current = sidebarWidth;
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    void initAuth();
  }, [initAuth]);

  // 桌面端通过系统「打开方式」或原生拖拽 md / word / excel / pdf 时自动接管并建立本地双向关联（纯本地模式同样支持）
  useEffect(() => {
    if (!user && !localOnlyMode) return;
    void consumePendingLocalOpenFiles();
    const onNativeDrop = (ev: Event) => {
      const detail = (ev as CustomEvent<NativeFileDropDetail>).detail;
      if (detail) void handleNativeFileDrop(detail);
    };
    const syncBackgroundLinkedFile = async (wk: string, nodeId: string, silentRepeatConflict = false) => {
      const st = useAppStore.getState();
      const targetNode = st.nodes.find((n) => n.id === nodeId && !n.isDeleted);
      if (!targetNode) return;
      const fallbackTitle = targetNode.title || '未命名文档';
      const hasPendingOps = st.durableOps.some((o) => o.nodeId === nodeId);
      try {
        const res = await syncLinkedLocalFileFromDisk(wk, nodeId, {
          fallbackTitle,
          isOffline: st.isOffline,
          hasPendingOps,
          saveOfflineDraft: async (input) => {
            await useAppStore.getState().saveNoteDraft(input);
          },
        });
        if (res.status === 'pulled_to_cloud') {
          useAppStore.getState().clearLocalMdConflict(nodeId);
          useAppStore.getState().markSyncedNow();
          useAppStore.getState().showTip(`检测到本地文件「${res.title}」在外部被修改，已自动同步到云端`);
          void useAppStore.getState().loadTree();
        } else if (res.status === 'saved_offline_draft') {
          useAppStore.getState().clearLocalMdConflict(nodeId);
          useAppStore.getState().showTip(`检测到本地文件「${res.title}」在外部被修改，已保存至待同步队列`);
        } else if (res.status === 'conflict') {
          const prevConflict = useAppStore.getState().localMdConflicts[nodeId];
          const isSameConflict =
            prevConflict &&
            prevConflict.kind === res.conflict.kind &&
            prevConflict.localHash === res.conflict.localHash &&
            prevConflict.noteHash === res.conflict.noteHash;
          useAppStore.getState().setLocalMdConflict(res.conflict);
          if (!(silentRepeatConflict && isSameConflict)) {
            const msg =
              res.conflict.kind === 'local_missing'
                ? `本地关联文件「${res.title}」已移动或删除`
                : `本地文件「${res.title}」在外部被修改且与云端存在冲突`;
            useAppStore.getState().showTip(msg, 'error', {
              durationMs: 9000,
              action: {
                label: '去处理',
                onClick: () => {
                  useAppStore.getState().setLocalNavActive(false);
                  useAppStore.getState().selectNode(nodeId);
                },
              },
            });
          }
        }
      } catch {
        /* 忽略外部软件写入瞬间产生的瞬时读锁 */
      }
    };

    const onExternalMdChanged = (ev: Event) => {
      const changedPath = (ev as CustomEvent<{ path?: string }>).detail?.path;
      const wk = useAppStore.getState().workspaceKey;
      if (!changedPath || !wk) return;
      const link = findLocalMarkdownLinkByPath(wk, changedPath);
      if (!link) return;
      // 当前激活的编辑文档交由 MarkdownEditor 实时刷新并同步；其余后台已关联文档直接自动同步上云
      if (useAppStore.getState().activeNodeId === link.nodeId) return;
      void syncBackgroundLinkedFile(wk, link.nodeId);
    };

    // 窗口重获焦点时兜底核对所有后台双向同步文件（覆盖网络盘/OneDrive 等偶发漏通知场景，未改动的零网络请求）
    let lastFocusScanAt = 0;
    const onWindowFocusCheck = () => {
      if (!user || !isTauriRuntime() || document.visibilityState === 'hidden') return;
      if (!loadAppSettings().watchLocalFilesEnabled) return;
      const now = Date.now();
      if (now - lastFocusScanAt < 3000) return;
      lastFocusScanAt = now;
      const wk = useAppStore.getState().workspaceKey;
      if (!wk) return;
      const activeId = useAppStore.getState().activeNodeId;
      const links = listLocalMarkdownLinks(wk);
      void (async () => {
        const activeNodes = useAppStore.getState().nodes;
        for (const link of links) {
          if (link.nodeId === activeId) continue;
          if (!activeNodes.some((n) => n.id === link.nodeId && !n.isDeleted)) continue;
          try {
            const disk = await readLocalMarkdownDisk(link.localPath);
            if (!disk.exists || disk.sha256 !== link.lastSyncedHash) {
              await syncBackgroundLinkedFile(wk, link.nodeId, true);
            }
          } catch {
            /* ignore */
          }
        }
      })();
    };

    void syncCustomFormatsToDesktop();
    if (user && workspaceKey) {
      void syncWatchedLocalMarkdownFiles(workspaceKey, true);
    }
    window.addEventListener('yunshu-native-file-drop', onNativeDrop);
    const onOpenSettings = () => setSettingsOpen(true);
    const onPendingOpenFiles = () => {
      void consumePendingLocalOpenFiles();
    };
    const onOpenLocalOnly = (ev: Event) => {
      const detail = (ev as CustomEvent<LocalOnlyFileSession>).detail;
      if (!detail?.localPath) return;
      const tabId = `local:${detail.localPath}`;
      setLocalSessionMap((prev) => {
        const old = prev[tabId];
        if (old?.blobUrl && old.blobUrl !== detail.blobUrl) {
          URL.revokeObjectURL(old.blobUrl);
        }
        return { ...prev, [tabId]: detail };
      });
      void useAppStore.getState().flushCurrentEditor().then((ok) => {
        if (ok) useAppStore.getState().selectNode(tabId, { recordRecent: false });
      });
    };
    window.addEventListener('yunshu-local-md-changed', onExternalMdChanged);
    window.addEventListener('focus', onWindowFocusCheck);
    window.addEventListener('yunshu-open-settings', onOpenSettings);
    window.addEventListener('yunshu-pending-open-files', onPendingOpenFiles);
    const onLocalEntryRenamed = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          oldPath: string;
          newPath: string;
          isDir: boolean;
          newName?: string;
          newExt?: string;
        }>
      ).detail;
      if (!detail?.oldPath || !detail?.newPath) return;
      const normOld = detail.oldPath.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
      const normNewBase = detail.newPath.replace(/[\\/]+$/, '');
      const sep = detail.newPath.includes('\\') && !detail.newPath.includes('/') ? '\\' : '/';

      setLocalSessionMap((prev) => {
        let changed = false;
        const next: Record<string, LocalOnlyFileSession> = {};
        for (const [k, session] of Object.entries(prev)) {
          if (!k.startsWith('local:')) {
            next[k] = session;
            continue;
          }
          const raw = k.slice('local:'.length);
          const normRaw = raw.replace(/[\\/]+$/, '').replace(/\\/g, '/');
          const normRawLower = normRaw.toLowerCase();
          if (normRawLower === normOld) {
            changed = true;
            const nextKey = `local:${detail.newPath}`;
            next[nextKey] = {
              ...session,
              localPath: detail.newPath,
              fileName: detail.newName || session.fileName,
              ext: typeof detail.newExt === 'string' ? detail.newExt : session.ext,
            };
          } else if (detail.isDir && normRawLower.startsWith(`${normOld}/`)) {
            changed = true;
            const suffix = normRaw.slice(normOld.length + 1);
            const mapped = `${normNewBase}${sep}${sep === '\\' ? suffix.replace(/\//g, '\\') : suffix}`;
            next[`local:${mapped}`] = {
              ...session,
              localPath: mapped,
            };
          } else {
            next[k] = session;
          }
        }
        return changed ? next : prev;
      });
    };
    window.addEventListener('yunshu-open-local-only-file', onOpenLocalOnly);
    window.addEventListener('yunshu-local-entry-renamed', onLocalEntryRenamed);
    return () => {
      window.removeEventListener('yunshu-native-file-drop', onNativeDrop);
      window.removeEventListener('yunshu-local-md-changed', onExternalMdChanged);
      window.removeEventListener('focus', onWindowFocusCheck);
      window.removeEventListener('yunshu-open-settings', onOpenSettings);
      window.removeEventListener('yunshu-pending-open-files', onPendingOpenFiles);
      window.removeEventListener('yunshu-open-local-only-file', onOpenLocalOnly);
      window.removeEventListener('yunshu-local-entry-renamed', onLocalEntryRenamed);
    };
  }, [user, localOnlyMode, workspaceKey]);

  const hasActionablePending = durableOps.some((o) => o.status === 'pending' || o.status === 'sending');

  const [syncSettingsTick, setSyncSettingsTick] = useState(0);
  useEffect(() => {
    const onSettingsChanged = () => {
      setSyncSettingsTick((t) => t + 1);
      const st = useAppStore.getState();
      if (st.user && st.workspaceKey) {
        void syncWatchedLocalMarkdownFiles(st.workspaceKey);
      }
    };
    window.addEventListener(APP_SETTINGS_CHANGED_EVENT, onSettingsChanged);
    return () => window.removeEventListener(APP_SETTINGS_CHANGED_EVENT, onSettingsChanged);
  }, []);

  // 按设置中的自动同步开关与重连巡检间隔执行后台同步；关闭自动同步时不主动轮询
  useEffect(() => {
    const appCfg = loadAppSettings();
    if (!appCfg.autoSyncEnabled) return;
    if (!user || authExpired || needsServerUpgrade) return;
    if (!isOffline && !hasActionablePending) return;

    const onOnline = () => {
      if (loadAppSettings().autoSyncEnabled) void tryReconnect(false);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible' && loadAppSettings().autoSyncEnabled) void tryReconnect(true);
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(() => {
      if (loadAppSettings().autoSyncEnabled) void tryReconnect(true);
    }, Math.max(5_000, (appCfg.reconnectIntervalSec || 15) * 1000));

    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, [user, isOffline, hasActionablePending, authExpired, needsServerUpgrade, tryReconnect, syncSettingsTick]);

  // 当切换到尚未载入内存的本地文件 Tab（如重启恢复的标签）时自动从本机磁盘读取
  useEffect(() => {
    if (homeVisible || !activeNodeId || !activeNodeId.startsWith('local:')) return;
    if (localSessionMap[activeNodeId]) return;
    const localPath = activeNodeId.slice('local:'.length);
    if (localPath) {
      void openLocalWorkspaceFileFromDisk(localPath, { registerInRecent: false });
    }
  }, [activeNodeId, homeVisible, localSessionMap]);

  const updateTabScrollOverflow = () => {
    const el = tabStripRef.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setTabScrollOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  };

  // 打开多个文档标签时，自动将当前激活的 Tab 平滑滚动到可视区域内
  useEffect(() => {
    const el = tabStripRef.current;
    if (!el) return;
    const raf = window.requestAnimationFrame(() => {
      if (!homeVisible && activeNodeId) {
        const activeEl = el.querySelector<HTMLElement>('[data-active-tab="true"]');
        activeEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      }
      updateTabScrollOverflow();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeNodeId, homeVisible, openTabIds]);

  useEffect(() => {
    const el = tabStripRef.current;
    if (!el) return;
    updateTabScrollOverflow();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => updateTabScrollOverflow());
    ro.observe(el);
    return () => ro.disconnect();
  }, [openTabIds.length, sidebarOpen]);

  useEffect(() => {
    if (!tabMenu) return;
    const closeMenu = () => setTabMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTabMenu(null);
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('keydown', onKey);
    };
  }, [tabMenu]);

  useEffect(() => {
    if (isSplitLayout && mobileDrawerOpen) {
      setMobileDrawerOpen(false);
    }
  }, [isSplitLayout, mobileDrawerOpen, setMobileDrawerOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const selectedStr = (() => {
        const s = window.getSelection()?.toString() || '';
        return s && !s.includes('\n') && s.length <= 120 ? s : '';
      })();
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        if (!useAppStore.getState().user) return;
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent('yunshu-open-search-with-options', { detail: { query: selectedStr, replace: false } })
        );
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'h') {
        if (!useAppStore.getState().user) return;
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent('yunshu-open-search-with-options', { detail: { query: selectedStr, replace: true } })
        );
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'p')) {
        if (!useAppStore.getState().user) return;
        e.preventDefault();
        setSearchOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
        e.preventDefault();
        if (isSplitLayout) {
          setSidebarOpen(!useAppStore.getState().sidebarOpen);
        } else {
          setMobileDrawerOpen(!useAppStore.getState().mobileDrawerOpen);
        }
      } else if (e.ctrlKey && e.key === 'Tab') {
        const tabs = useAppStore.getState().openTabIds;
        if (tabs.length > 1) {
          e.preventDefault();
          const curId = useAppStore.getState().activeNodeId;
          const curIdx = curId ? tabs.indexOf(curId) : -1;
          const delta = e.shiftKey ? -1 : 1;
          const nextId = tabs[(curIdx + delta + tabs.length) % tabs.length];
          if (nextId && nextId !== curId) {
            void useAppStore.getState().flushCurrentEditor().then((ok) => {
              if (ok) useAppStore.getState().selectNode(nextId, { recordRecent: true });
            });
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setSearchOpen, setSidebarOpen, setMobileDrawerOpen, isSplitLayout]);

  const handleResizeStart = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    resizingRef.current = true;
    setIsResizingSidebar(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const startX = e.clientX;
    const startW = latestSidebarWidthRef.current;

    const onMove = (ev: PointerEvent) => {
      if (!resizingRef.current) return;
      if (ev.cancelable) ev.preventDefault();
      const maxAllowed = Math.min(640, Math.max(360, Math.floor(window.innerWidth * 0.55)));
      const next = Math.min(maxAllowed, Math.max(180, Math.round(startW + (ev.clientX - startX))));
      latestSidebarWidthRef.current = next;
      setSidebarWidth(next);
    };

    const finishResize = () => {
      if (!resizingRef.current) return;
      resizingRef.current = false;
      setIsResizingSidebar(false);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      localStorage.setItem('yunshu_sidebar_width', String(latestSidebarWidthRef.current));
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finishResize);
      window.removeEventListener('pointercancel', finishResize);
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', finishResize);
    window.addEventListener('pointercancel', finishResize);
  };

  const handleResetSidebarWidth = () => {
    latestSidebarWidthRef.current = 268;
    setSidebarWidth(268);
    localStorage.setItem('yunshu_sidebar_width', '268');
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (isSplitLayout || e.touches.length !== 1) return;
    const t = e.touches[0];
    if (t.clientX <= 28 || mobileDrawerOpen) {
      touchStartRef.current = { x: t.clientX, y: t.clientY };
    } else {
      touchStartRef.current = null;
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (isSplitLayout || !touchStartRef.current || e.changedTouches.length !== 1) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const dy = Math.abs(t.clientY - touchStartRef.current.y);
    if (dy < 60) {
      if (!mobileDrawerOpen && dx > 56) setMobileDrawerOpen(true);
      else if (mobileDrawerOpen && dx < -56) setMobileDrawerOpen(false);
    }
    touchStartRef.current = null;
  };

  if (!authChecked) {
    return (
      <div className="h-[100dvh] flex items-center justify-center text-sm text-slate-500">
        正在加载云树笔记...
      </div>
    );
  }

  if (!user && !localOnlyMode) {
    return <AuthScreen />;
  }

  const activeNode = nodes.find((n) => n.id === activeNodeId) ?? null;
  const isOfficeFile =
    activeNode && (activeNode.nodeType === 'docx' || activeNode.nodeType === 'xlsx' || activeNode.nodeType === 'pdf');

  const drawerWidthClass = layoutMode === 'tablet-portrait' ? 'w-[320px]' : 'w-[82vw] max-w-[300px]';

  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      className="h-[100dvh] flex flex-col overflow-hidden bg-white dark:bg-black safe-area-shell"
    >
      {/* 顶部全局导航栏（含手动同步按钮与上次同步时间） */}
      <header className="h-11 shrink-0 px-3 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2 bg-slate-50/80 dark:bg-black">
        <div className="flex items-center gap-2 min-w-0">
          {isSplitLayout ? (
            <button
              type="button"
              onClick={() => setSidebarOpen(!sidebarOpen)}
              className="inline-flex items-center justify-center p-1.5 rounded hover:bg-slate-200 dark:hover:bg-neutral-900"
              title="展开/收起左侧目录树 (Ctrl+\)"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(!mobileDrawerOpen)}
              className="inline-flex items-center justify-center p-2 -ml-1 rounded hover:bg-slate-200 dark:hover:bg-neutral-900"
              title="打开目录树"
            >
              <Menu className="w-4 h-4" />
            </button>
          )}
          {!isTauriRuntime() && (
            <>
              <img src="/logo-192.png" alt="云树笔记" className="w-5 h-5 rounded shrink-0" />
              <span className="text-sm font-bold text-slate-900 dark:text-slate-100 shrink-0">云树笔记</span>
              {activeNode && <span className="text-slate-300 shrink-0">/</span>}
            </>
          )}
          <button
            type="button"
            onClick={() => {
              void flushCurrentEditor().then((ok) => {
                if (ok) openWorkspaceHome();
              });
            }}
            className="inline-flex items-center gap-1 px-1.5 py-1 rounded hover:bg-slate-200 dark:hover:bg-neutral-900 text-xs text-slate-600 dark:text-slate-300 shrink-0"
            title="返回工作区首页（继续上次 / 最近打开 / 置顶）"
          >
            <Home className="w-3.5 h-3.5" />
            <span className="hidden md:inline">首页</span>
          </button>
          {(() => {
            const activeLocalTitle =
              !homeVisible && activeNodeId?.startsWith('local:')
                ? localSessionMap[activeNodeId]?.fileName ||
                  localOpenedFiles.find((f) => f.id === activeNodeId)?.fileName ||
                  activeNodeId.slice('local:'.length).split(/[\/]/).pop() ||
                  '本地文件'
                : null;
            const currentTitle = activeNode ? activeNode.title : activeLocalTitle;
            return (
              <>
                {currentTitle && <span className="text-slate-300 dark:text-neutral-700 shrink-0">/</span>}
                {currentTitle ? (
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate">{currentTitle}</span>
                ) : (
                  <span className="text-xs text-slate-400 truncate">
                    {isPureLocal ? '纯本地工作区' : '工作区首页'}
                  </span>
                )}
              </>
            );
          })()}
          <div ref={setHeaderMetaSlot} className="flex items-center gap-1.5 shrink-0" />
        </div>

        <div className="flex items-center gap-2 shrink-0 text-xs">
          <div ref={setHeaderActionsSlot} className="flex items-center gap-1.5 shrink-0" />
          {isPureLocal ? (
            <>
              <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 whitespace-nowrap">
                <HardDrive className="w-3.5 h-3.5" />
                <span>纯本地模式</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  void flushCurrentEditor().then((ok) => {
                    if (ok) exitLocalOnlyMode();
                  });
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 font-medium whitespace-nowrap"
                title="登录云端账号以开启云同步与在线知识库"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>登录云端</span>
              </button>
            </>
          ) : (
            <>
          {(() => {
            const durableConflictCount = durableOps.filter((o) => o.status === 'conflict').length;
            const localMdConflictCount = Object.keys(localMdConflicts).length;
            const totalConflictCount = durableConflictCount + localMdConflictCount;
            const hasConflict = totalConflictCount > 0;
            const hasFailed = durableOps.some((o) => o.status === 'failed' || o.status === 'blocked');
            let label = `已同步 ${formatSyncTime(lastWriteConfirmedAt || lastSyncedAt)}`;
            let cls = 'text-slate-500 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-neutral-900';
            if (authExpired) {
              label = '● 等待登录';
              cls = 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800';
            } else if (needsServerUpgrade) {
              label = '● 需升级服务端';
              cls = 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800';
            } else if (hasConflict) {
              label = `● 存在冲突（${totalConflictCount}）`;
              cls = 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800';
            } else if (hasFailed) {
              label = `● 同步失败（${pendingCount}）`;
              cls = 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800';
            } else if (isOffline) {
              label = pendingCount > 0 ? `● 离线（${pendingCount} 项待同步）` : '● 离线';
              cls = 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800';
            } else if (syncing) {
              label = '○ 同步中...';
              cls = 'text-blue-600 dark:text-blue-400';
            } else if (pendingCount > 0) {
              label = `● 已保存在本机，待同步（${pendingCount}）`;
              cls = 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800';
            }
            return (
              <button
                type="button"
                onClick={() => setSyncDrawerOpen(true)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md whitespace-nowrap transition-colors ${cls}`}
                title="点击打开同步中心查看详情、处理冲突或重试"
              >
                {label}
              </button>
            );
          })()}

          <button
            type="button"
            disabled={syncing}
            onClick={() => void manualSync()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 text-slate-700 dark:text-slate-200 disabled:opacity-60"
            title="立即手动同步当前笔记与目录树"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin text-blue-600' : ''}`} />
            <span className="hidden sm:inline">手动同步</span>
          </button>

          <span className="text-slate-500 hidden md:inline">{user?.displayName}</span>
            </>
          )}
        </div>
      </header>

      {/* 主体：PC/平板横屏常驻可调宽分栏 + 平板竖屏/手机侧滑抽屉 + 全宽编辑区 */}
      <div className="flex-1 flex overflow-hidden relative">
        {isSplitLayout && sidebarOpen && (
          <div className="relative h-full flex shrink-0" style={{ width: `${sidebarWidth}px` }}>
            <SidebarTree touchFriendly={isTouchDevice} />
            {/* 宽热区（10px）分割拖拽条，视觉纤细、支持鼠标与触控拖动，双击恢复默认宽度 */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="拖拽调整目录树宽度"
              onPointerDown={handleResizeStart}
              onDoubleClick={handleResetSidebarWidth}
              style={{ touchAction: 'none' }}
              title="左右拖动调整导航宽度（双击恢复默认）"
              className="group absolute top-0 -right-[5px] bottom-0 w-[10px] z-30 cursor-col-resize flex items-center justify-center"
            >
              <div
                className={`h-full transition-all ${
                  isResizingSidebar
                    ? 'w-[3px] bg-blue-500'
                    : 'w-[2px] bg-transparent group-hover:bg-blue-500/70'
                }`}
              />
            </div>
          </div>
        )}

        {!isSplitLayout && mobileDrawerOpen && (
          <div
            className="fixed inset-0 z-40 bg-slate-900/40 flex"
            onClick={() => setMobileDrawerOpen(false)}
          >
            <div
              className={`h-full ${drawerWidthClass} shadow-xl`}
              onClick={(e) => e.stopPropagation()}
            >
              <SidebarTree touchFriendly />
            </div>
          </div>
        )}

        <main className={`flex-1 min-w-0 flex flex-col overflow-hidden ${isResizingSidebar ? 'pointer-events-none select-none' : ''}`}>
          {/* 多文档标签栏（已打开文档一键切换、中键关闭、关闭其他/全部） */}
          {(() => {
            type UnifiedTab = {
              id: string;
              title: string;
              isLocal: boolean;
              kind: 'markdown' | 'xlsx' | 'pdf' | 'docx' | 'note' | 'local_text';
            };
            const tabNodes: UnifiedTab[] = [];
            for (const tid of openTabIds) {
              if (tid.startsWith('local:')) {
                const lf = localOpenedFiles.find((f) => f.id === tid);
                const cached = localSessionMap[tid];
                const fileName = lf?.fileName || cached?.fileName || tid.slice('local:'.length).split(/[\\/]/).pop() || '本地文件';
                const ext = (lf?.ext || cached?.ext || '').toLowerCase();
                const kind: UnifiedTab['kind'] =
                  ext === 'xlsx' || ext === 'xls'
                    ? 'xlsx'
                    : ext === 'pdf'
                    ? 'pdf'
                    : ext === 'docx' || ext === 'doc'
                    ? 'docx'
                    : 'local_text';
                tabNodes.push({ id: tid, title: fileName, isLocal: true, kind });
              } else {
                const n = nodes.find((x) => x.id === tid && !x.isDeleted && x.nodeType !== 'folder');
                if (n) {
                  tabNodes.push({
                    id: n.id,
                    title: n.title,
                    isLocal: false,
                    kind: n.nodeType === 'folder' ? 'note' : n.nodeType,
                  });
                }
              }
            }
            if (tabNodes.length === 0) return null;
            return (
              <div className="h-10 shrink-0 flex items-center border-b border-slate-200 dark:border-neutral-800 bg-slate-100/80 dark:bg-neutral-950 px-1.5 gap-1">
                {tabScrollOverflow.left && (
                  <button
                    type="button"
                    onClick={() => {
                      tabStripRef.current?.scrollBy({ left: -220, behavior: 'smooth' });
                    }}
                    className="p-1 rounded hover:bg-slate-200/80 dark:hover:bg-neutral-800 text-slate-500 dark:text-slate-300 shrink-0"
                    title="向左滚动标签"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                )}
                <div
                  ref={tabStripRef}
                  onScroll={updateTabScrollOverflow}
                  onWheel={(e) => {
                    const el = tabStripRef.current;
                    if (!el || el.scrollWidth <= el.clientWidth) return;
                    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                      el.scrollLeft += e.deltaY;
                    }
                  }}
                  className="flex items-center gap-1 flex-1 min-w-0 overflow-x-auto no-scrollbar py-1"
                >
                  {tabNodes.map((tn) => {
                    const isCurrent = !homeVisible && activeNodeId === tn.id;
                    const Icon =
                      tn.kind === 'markdown' || tn.kind === 'local_text'
                        ? FileCode
                        : tn.kind === 'xlsx'
                        ? FileSpreadsheet
                        : FileText;
                    const iconCls = tn.isLocal
                      ? 'text-amber-500'
                      : tn.kind === 'markdown'
                      ? 'text-violet-500'
                      : tn.kind === 'xlsx'
                      ? 'text-emerald-600'
                      : tn.kind === 'pdf'
                      ? 'text-red-500'
                      : tn.kind === 'docx'
                      ? 'text-blue-600'
                      : 'text-sky-500';
                    const isPinnedTab = pinnedTabIds.includes(tn.id);
                    const isSplitTab = splitNodeId === tn.id;
                    return (
                      <div
                        key={tn.id}
                        role="tab"
                        aria-selected={isCurrent}
                        data-active-tab={isCurrent ? 'true' : undefined}
                        draggable
                        onDragStart={() => setDraggingTabId(tn.id)}
                        onDragOver={(e) => {
                          if (draggingTabId && draggingTabId !== tn.id) e.preventDefault();
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (draggingTabId && draggingTabId !== tn.id) {
                            reorderTabs(draggingTabId, tn.id);
                          }
                          setDraggingTabId(null);
                        }}
                        onDragEnd={() => setDraggingTabId(null)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setTabMenu({ tabId: tn.id, x: e.clientX, y: e.clientY });
                        }}
                        onMouseDown={(e) => {
                          if (e.button === 1) {
                            e.preventDefault();
                          }
                        }}
                        onAuxClick={(e) => {
                          if (e.button === 1 && !isPinnedTab) {
                            e.preventDefault();
                            void flushCurrentEditor().then((ok) => {
                              if (ok) closeTab(tn.id);
                            });
                          }
                        }}
                        onClick={() => {
                          if (isCurrent) return;
                          void flushCurrentEditor().then((ok) => {
                            if (ok) selectNode(tn.id, { recordRecent: true });
                          });
                        }}
                        title={`${tn.title}（可拖拽排序${isPinnedTab ? ' · 已固定' : ' · 中键关闭'}）`}
                        className={`group/tab relative inline-flex items-center gap-1.5 h-[30px] pl-2.5 pr-1.5 rounded-md text-xs cursor-pointer max-w-[220px] shrink-0 select-none transition-all border ${
                          isCurrent
                            ? tn.isLocal
                              ? 'bg-amber-50 dark:bg-amber-950/75 text-amber-900 dark:text-amber-100 font-semibold border-amber-300 dark:border-amber-500/80 shadow-sm ring-1 ring-amber-400/25'
                              : 'bg-blue-50 dark:bg-blue-950/75 text-blue-800 dark:text-blue-100 font-semibold border-blue-300 dark:border-blue-500/80 shadow-sm ring-1 ring-blue-500/25'
                            : 'bg-transparent border-transparent text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-neutral-900 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        {isCurrent && (
                          <span
                            className={`absolute inset-x-2 bottom-0 h-[2.5px] rounded-full ${
                              tn.isLocal ? 'bg-amber-500' : 'bg-blue-500'
                            }`}
                          />
                        )}
                        {isPinnedTab && <Pin className="w-2.5 h-2.5 text-amber-500 shrink-0" />}
                        <Icon className={`w-3.5 h-3.5 shrink-0 ${iconCls}`} />
                        <span className="truncate">{tn.title}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            togglePinTab(tn.id);
                          }}
                          title={isPinnedTab ? '取消固定标签' : '固定标签（防止误关）'}
                          className={`p-0.5 rounded hover:bg-slate-200 dark:hover:bg-neutral-800 shrink-0 ${
                            isPinnedTab
                              ? 'text-amber-500 opacity-85 hover:opacity-100'
                              : 'opacity-0 group-hover/tab:opacity-70 hover:!opacity-100'
                          }`}
                        >
                          <Pin className="w-2.5 h-2.5" />
                        </button>
                        {!tn.isLocal && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSplitNodeId(isSplitTab ? null : tn.id);
                          }}
                          title={isSplitTab ? '关闭右侧分屏对照' : '在右侧分屏对照阅读'}
                          className={`p-0.5 rounded hover:bg-slate-200 dark:hover:bg-neutral-800 shrink-0 hidden md:inline-flex ${
                            isSplitTab
                              ? 'text-blue-600 dark:text-blue-400 opacity-100'
                              : 'opacity-0 group-hover/tab:opacity-70 hover:!opacity-100'
                          }`}
                        >
                          <Columns2 className="w-3 h-3" />
                        </button>
                        )}
                        {!isPinnedTab && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void flushCurrentEditor().then((ok) => {
                                if (ok) closeTab(tn.id);
                              });
                            }}
                            title="关闭标签"
                            className={`p-0.5 rounded hover:bg-slate-200 dark:hover:bg-neutral-800 shrink-0 ${
                              isCurrent ? 'opacity-75 hover:opacity-100' : 'opacity-0 group-hover/tab:opacity-80 hover:!opacity-100'
                            }`}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                {tabScrollOverflow.right && (
                  <button
                    type="button"
                    onClick={() => {
                      tabStripRef.current?.scrollBy({ left: 220, behavior: 'smooth' });
                    }}
                    className="p-1 rounded hover:bg-slate-200/80 dark:hover:bg-neutral-800 text-slate-500 dark:text-slate-300 shrink-0"
                    title="向右滚动标签"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                )}
                {tabNodes.length > 1 && (
                  <div className="flex items-center gap-1 pl-1.5 border-l border-slate-200 dark:border-neutral-800 shrink-0 text-[11px]">
                    {activeNodeId && !homeVisible && (
                      <button
                        type="button"
                        onClick={() => closeOtherTabs(activeNodeId)}
                        className="px-1.5 py-0.5 rounded text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-900 whitespace-nowrap"
                        title="仅保留当前标签，关闭其余标签"
                      >
                        关闭其他
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void flushCurrentEditor().then((ok) => {
                          if (ok) closeAllTabs();
                        });
                      }}
                      className="px-1.5 py-0.5 rounded text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-200/70 dark:hover:bg-neutral-900 whitespace-nowrap"
                      title="关闭全部已打开标签"
                    >
                      全关
                    </button>
                  </div>
                )}
              </div>
            );
          })()}

          <div className="flex-1 min-h-0 flex overflow-hidden">
            <div className="flex-1 min-w-0 h-full flex overflow-hidden">
              <EditorErrorBoundary resetKey={activeNodeId ?? ''}>
                {!homeVisible && activeNodeId?.startsWith('local:') ? (
                  localSessionMap[activeNodeId] ? (
                    <LocalTextEditor
                      session={localSessionMap[activeNodeId]}
                      onClose={() => closeTab(activeNodeId)}
                      onPromotedToCloud={(nodeId) => {
                        const oldLocalId = activeNodeId;
                        closeTab(oldLocalId);
                        selectNode(nodeId, { recordRecent: true });
                      }}
                    />
                  ) : (
                    <div className="flex-1 flex items-center justify-center text-xs text-slate-400">
                      正在读取本地文件...
                    </div>
                  )
                ) : !activeNode || homeVisible ? (
                  <WorkspaceHome />
                ) : activeNode.nodeType === 'folder' ? (
                  <FolderGridView folder={activeNode} />
                ) : isOfficeFile ? (
                  <OfficePreview node={activeNode} headerMetaSlot={headerMetaSlot} headerActionsSlot={headerActionsSlot} />
                ) : activeNode.nodeType === 'markdown' ? (
                  <MarkdownEditor node={activeNode} />
                ) : (
                  <NoteEditor node={activeNode} />
                )}
              </EditorErrorBoundary>
            </div>
            {(() => {
              const splitNode = splitNodeId ? nodes.find((n) => n.id === splitNodeId && !n.isDeleted && n.nodeType !== 'folder') : null;
              if (!splitNode || !isSplitLayout) return null;
              return (
                <SplitPreviewPane
                  node={splitNode}
                  onClose={() => setSplitNodeId(null)}
                  onPromoteToMain={(id) => {
                    void flushCurrentEditor().then((ok) => {
                      if (ok) {
                        selectNode(id, { recordRecent: true });
                        setSplitNodeId(null);
                      }
                    });
                  }}
                />
              );
            })()}
          </div>
        </main>
      </div>

      {!isPureLocal && <SearchModal />}
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      {!isPureLocal && <UploadProgressModal />}

      {tabMenu && (() => {
        const idx = openTabIds.indexOf(tabMenu.tabId);
        const isPinnedTarget = pinnedTabIds.includes(tabMenu.tabId);
        const hasLeftClosable = openTabIds.slice(0, Math.max(0, idx)).some((id) => !pinnedTabIds.includes(id));
        const hasRightClosable = idx >= 0 && openTabIds.slice(idx + 1).some((id) => !pinnedTabIds.includes(id));
        const hasOtherClosable = openTabIds.some((id) => id !== tabMenu.tabId && !pinnedTabIds.includes(id));
        const left = Math.min(tabMenu.x, window.innerWidth - 176);
        const top = Math.min(tabMenu.y, window.innerHeight - 230);
        return (
          <div
            style={{ left: `${left}px`, top: `${top}px` }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 w-40 py-1 rounded-lg bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 shadow-xl text-xs text-slate-700 dark:text-slate-200"
          >
            <button
              type="button"
              disabled={isPinnedTarget}
              onClick={() => {
                setTabMenu(null);
                void flushCurrentEditor().then((ok) => {
                  if (ok) closeTab(tabMenu.tabId);
                });
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-40"
            >
              关闭当前
            </button>
            <button
              type="button"
              disabled={!hasLeftClosable}
              onClick={() => {
                setTabMenu(null);
                void flushCurrentEditor().then((ok) => {
                  if (ok) closeLeftTabs(tabMenu.tabId);
                });
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-40"
            >
              关闭左侧
            </button>
            <button
              type="button"
              disabled={!hasRightClosable}
              onClick={() => {
                setTabMenu(null);
                void flushCurrentEditor().then((ok) => {
                  if (ok) closeRightTabs(tabMenu.tabId);
                });
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-40"
            >
              关闭右侧
            </button>
            <button
              type="button"
              disabled={!hasOtherClosable}
              onClick={() => {
                setTabMenu(null);
                void flushCurrentEditor().then((ok) => {
                  if (ok) closeOtherTabs(tabMenu.tabId);
                });
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-40"
            >
              关闭其他
            </button>
            <button
              type="button"
              onClick={() => {
                setTabMenu(null);
                void flushCurrentEditor().then((ok) => {
                  if (ok) closeAllTabs();
                });
              }}
              className="w-full text-left px-3 py-1.5 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50"
            >
              关闭所有
            </button>
            <div className="my-1 border-t border-slate-200 dark:border-neutral-800" />
            <button
              type="button"
              onClick={() => {
                setTabMenu(null);
                togglePinTab(tabMenu.tabId);
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-slate-100 dark:hover:bg-neutral-900"
            >
              {isPinnedTarget ? '取消固定标签' : '固定标签'}
            </button>
          </div>
        );
      })()}
      {!isPureLocal && <TrashDrawer />}
      {!isPureLocal && <SyncCenterDrawer />}
      {!isPureLocal && <InboxDrawer />}

      {/* 全局底部统一 Tips 提示条 */}
      {statusTip && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-50 max-w-[92vw] px-4 py-2 rounded-lg text-xs font-medium shadow-xl border backdrop-blur-sm flex items-center gap-2.5 ${
            statusTip.action ? 'pointer-events-auto' : 'pointer-events-none'
          } ${
            statusTip.tone === 'error'
              ? 'bg-red-50/95 dark:bg-red-950/95 text-red-700 dark:text-red-200 border-red-200 dark:border-red-800'
              : 'bg-slate-900/92 dark:bg-neutral-900/95 text-white dark:text-slate-100 border-slate-700/80 dark:border-neutral-700'
          }`}
        >
          <span>{statusTip.text}</span>
          {statusTip.action && (
            <button
              type="button"
              onClick={() => {
                const fn = statusTip.action?.onClick;
                dismissTip();
                fn?.();
              }}
              className={`shrink-0 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                statusTip.tone === 'error'
                  ? 'bg-red-600 hover:bg-red-700 text-white'
                  : 'bg-blue-600 hover:bg-blue-700 text-white'
              }`}
            >
              {statusTip.action.label}
            </button>
          )}
          {statusTip.action && (
            <button
              type="button"
              onClick={() => dismissTip()}
              className="shrink-0 p-0.5 rounded opacity-70 hover:opacity-100"
              title="关闭提示"
              aria-label="关闭提示"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
};
