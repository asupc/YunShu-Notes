import { loadAppSettings, saveAppSettings } from '../lib/appSettings';
import { create } from 'zustand';
import {
  buildNodeTree,
  rankBetween,
  type NodeMeta,
  type NodeSortBy,
  type NodeSortOptions,
  type NodeSortOrder,
  type NodeTreeItem,
  type NodeType,
  type OfficeSyncState,
  type RecentEntry,
  type UserProfile,
  type WorkspaceSection,
} from '@yunshu/shared';
import { api, getApiBase, getToken, isOfflineError, isPersistentSessionToken, setToken, type ApiError } from '../lib/api';
import { createTempNodeId, isTempNodeId } from '../lib/offlineCache';
import {
  migrateLocalMarkdownLinkNodeId,
  syncAllLinkedLocalMarkdownOnPull,
  type LocalMarkdownConflict,
} from '../lib/localMdSync';
import {
  ackDurableOperation,
  buildWorkspaceKey,
  clearNodeOperations,
  deleteDurableOperation,
  enqueueDurableOperation,
  getLastVerifiedWorkspaceKey,
  inspectLegacyLocalStorageOfflineData,
  listDurableOperations,
  listRecentOpens,
  loadDraft,
  loadWorkspaceMeta,
  makeDurableOpId,
  pruneInvalidRecents,
  recordRecentOpen,
  resetSendingOpsOnStartup,
  saveDraftAndEnqueueUpdate,
  saveDraftClean,
  saveWorkspaceMeta,
  setLastVerifiedWorkspaceKey,
  updateDurableOperation,
  type DurableOperation,
  type LegacyOfflineSnapshot,
} from '../lib/syncDb';

const LAST_ACTIVE_PREFIX = 'yunshu_last_active_';
const OPEN_TABS_PREFIX = 'yunshu_open_tabs_';
const PINNED_TABS_PREFIX = 'yunshu_pinned_tabs_';
const LOCAL_OPENED_FILES_KEY = 'yunshu_local_opened_files_v1';
const LOCAL_ONLY_MODE_KEY = 'yunshu_local_only_mode_v1';
const LOCAL_ONLY_WORKSPACE_KEY = 'local_only';

function loadSavedLocalOnlyMode(): boolean {
  try {
    return localStorage.getItem(LOCAL_ONLY_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveLocalOnlyMode(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(LOCAL_ONLY_MODE_KEY, '1');
    else localStorage.removeItem(LOCAL_ONLY_MODE_KEY);
  } catch {
    /* ignore */
  }
}

export interface LocalOpenedFileEntry {
  id: string;
  localPath: string;
  fileName: string;
  ext: string;
  kind: 'text' | 'pdf' | 'office';
  openedAt: string;
}

function sortLocalOpenedFilesByTime(list: LocalOpenedFileEntry[]): LocalOpenedFileEntry[] {
  return [...list].sort((a, b) => (a.openedAt || '').localeCompare(b.openedAt || ''));
}

function isLocalPathInOpenedFolders(tabId: string): boolean {
  if (!tabId.startsWith('local:')) return false;
  const pathLower = tabId.slice('local:'.length).toLowerCase();
  try {
    const raw = localStorage.getItem('yunshu_local_folders_v1');
    if (!raw) return false;
    const folders = JSON.parse(raw);
    if (!Array.isArray(folders)) return false;
    return folders.some(
      (f) => typeof f === 'string' && f.trim().length > 0 && pathLower.startsWith(f.trim().toLowerCase())
    );
  } catch {
    return false;
  }
}

function loadLocalOpenedFiles(): LocalOpenedFileEntry[] {
  try {
    const raw = localStorage.getItem(LOCAL_OPENED_FILES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? sortLocalOpenedFilesByTime(parsed) : [];
  } catch {
    return [];
  }
}

function saveLocalOpenedFiles(list: LocalOpenedFileEntry[]): void {
  try {
    localStorage.setItem(LOCAL_OPENED_FILES_KEY, JSON.stringify(list.slice(0, 60)));
  } catch {
    /* ignore */
  }
}

function getScopedPinnedTabs(workspaceKey: string | null): string[] {
  if (!workspaceKey) return [];
  try {
    const raw = localStorage.getItem(`${PINNED_TABS_PREFIX}${workspaceKey}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function setScopedPinnedTabs(workspaceKey: string | null, ids: string[]): void {
  if (!workspaceKey) return;
  try {
    localStorage.setItem(`${PINNED_TABS_PREFIX}${workspaceKey}`, JSON.stringify(ids.slice(0, loadAppSettings().maxOpenTabs)));
  } catch {
    /* ignore */
  }
}

function getScopedOpenTabs(workspaceKey: string | null): string[] {
  if (!workspaceKey) return [];
  try {
    const raw = localStorage.getItem(`${OPEN_TABS_PREFIX}${workspaceKey}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, loadAppSettings().maxOpenTabs) : [];
  } catch {
    return [];
  }
}

function setScopedOpenTabs(workspaceKey: string | null, ids: string[]): void {
  if (!workspaceKey) return;
  try {
    localStorage.setItem(`${OPEN_TABS_PREFIX}${workspaceKey}`, JSON.stringify(ids.slice(0, loadAppSettings().maxOpenTabs)));
  } catch {
    /* ignore */
  }
}
const EXPANDED_IDS_KEY = 'yunshu_expanded_ids';
const ACTIVE_TAB_KEY = 'yunshu_active_tab';

function loadSavedTab(): WorkspaceSection {
  return localStorage.getItem(ACTIVE_TAB_KEY) === 'docs' ? 'docs' : 'notes';
}

function loadSavedExpandedIds(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(EXPANDED_IDS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function saveExpandedIds(map: Record<string, boolean>): void {
  try {
    localStorage.setItem(EXPANDED_IDS_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

function getScopedLastActive(workspaceKey: string | null): string | null {
  if (!workspaceKey) return null;
  try {
    return localStorage.getItem(`${LAST_ACTIVE_PREFIX}${workspaceKey}`);
  } catch {
    return null;
  }
}

function setScopedLastActive(workspaceKey: string | null, nodeId: string | null): void {
  if (!workspaceKey) return;
  try {
    if (nodeId) localStorage.setItem(`${LAST_ACTIVE_PREFIX}${workspaceKey}`, nodeId);
    else localStorage.removeItem(`${LAST_ACTIVE_PREFIX}${workspaceKey}`);
  } catch {
    /* ignore */
  }
}

function expandAncestors(
  nodes: NodeMeta[],
  targetId: string | null,
  base: Record<string, boolean>
): Record<string, boolean> {
  if (!targetId) return base;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let cur = byId.get(targetId);
  if (!cur) return base;
  const next = { ...base };
  let changed = false;
  while (cur?.parentId) {
    if (!next[cur.parentId]) {
      next[cur.parentId] = true;
      changed = true;
    }
    cur = byId.get(cur.parentId);
  }
  return changed ? next : base;
}

function getCurrentSortOptions(): NodeSortOptions {
  const s = loadAppSettings();
  return { sortBy: s.nodeSortBy, sortOrder: s.nodeSortOrder };
}

function rebuildTrees(nodes: NodeMeta[], sort?: NodeSortOptions) {
  const opt = sort ?? getCurrentSortOptions();
  return {
    tree: buildNodeTree(nodes, opt),
    notesTree: buildNodeTree(nodes.filter((n) => n.section !== 'docs'), opt),
    docsTree: buildNodeTree(nodes.filter((n) => n.section === 'docs'), opt),
  };
}

/** 将当前作用域未同步的本地创建/更新/移动/删除叠加到远端节点列表上，避免拉树后临时节点或未同步标题消失 */
function overlayPendingOpsOnNodes(remoteNodes: NodeMeta[], ops: DurableOperation[]): NodeMeta[] {
  let list = remoteNodes.map((n) => ({ ...n }));
  for (const op of ops) {
    if (op.type === 'create') {
      if (list.some((n) => n.id === op.nodeId)) continue;
      const parentId = op.payload.parentId ?? null;
      const parent = parentId ? list.find((n) => n.id === parentId) : null;
      const parentPath = parent ? parent.path : '/root/';
      const section = op.payload.section ?? 'notes';
      const siblings = list.filter((n) => n.parentId === parentId && n.section === section);
      const lastRank = siblings.length > 0 ? siblings[siblings.length - 1].rank : null;
      const nowIso = new Date(op.createdAt).toISOString();
      list.push({
        id: op.nodeId,
        parentId,
        path: `${parentPath}${op.nodeId}/`,
        rank: rankBetween(lastRank, null),
        title: op.payload.title || op.nodeTitle,
        nodeType: op.payload.nodeType ?? 'note',
        section,
        currentVersion: 1,
        noteRevision: 0,
        isPinned: false,
        isDeleted: false,
        createdAt: nowIso,
        updatedAt: new Date(op.updatedAt).toISOString(),
      });
    } else if (op.type === 'update') {
      list = list.map((n) =>
        n.id === op.nodeId
          ? {
              ...n,
              ...(op.payload.title !== undefined ? { title: op.payload.title } : {}),
              ...(op.payload.isPinned !== undefined ? { isPinned: op.payload.isPinned } : {}),
              updatedAt: new Date(op.updatedAt).toISOString(),
            }
          : n
      );
    } else if (op.type === 'move') {
      const target = list.find((n) => n.id === op.nodeId);
      if (target) {
        const newParentId = op.payload.newParentId ?? null;
        const newParent = newParentId ? list.find((n) => n.id === newParentId) : null;
        const newParentPath = newParent ? newParent.path : '/root/';
        const oldPath = target.path;
        const newPrefix = `${newParentPath}${target.id}/`;
        list = list.map((n) => {
          if (n.id === target.id) return { ...n, parentId: newParentId, path: newPrefix };
          if (n.path.startsWith(oldPath)) return { ...n, path: newPrefix + n.path.slice(oldPath.length) };
          return n;
        });
      }
    } else if (op.type === 'delete') {
      const target = list.find((n) => n.id === op.nodeId);
      if (target) {
        list = list.filter((n) => n.id !== target.id && !n.path.startsWith(target.path));
      }
    }
  }
  return list;
}

async function upgradeLegacyTokenIfNeeded(
  apiBase: string,
  currentToken: string,
  capabilities: string[],
  isStillCurrent: () => boolean
): Promise<string> {
  if (isPersistentSessionToken(currentToken)) return currentToken;
  if (!capabilities.includes('persistentAuthV1')) return currentToken;
  try {
    const res = await api.upgradeSession({
      apiBaseOverride: apiBase,
      tokenOverride: currentToken,
    });
    if (
      isStillCurrent() &&
      getToken() === currentToken &&
      res?.token &&
      isPersistentSessionToken(res.token)
    ) {
      setToken(res.token);
      return res.token;
    }
  } catch {
    // 静默忽略：不影响当前已认证会话，下次启动或重连再升级
  }
  return currentToken;
}

type EditorFlusher = () => Promise<boolean>;

interface AppState {
  user: UserProfile | null;
  authChecked: boolean;
  workspaceKey: string | null;
  serverInstanceId: string | null;
  serverCapabilities: string[];
  sessionGeneration: number;
  authExpired: boolean;
  needsServerUpgrade: boolean;

  nodes: NodeMeta[];
  tree: NodeTreeItem[];
  notesTree: NodeTreeItem[];
  docsTree: NodeTreeItem[];
  activeTab: WorkspaceSection;
  localOnlyMode: boolean;
  localNavActive: boolean;
  activeNodeId: string | null;
  openTabIds: string[];
  pinnedTabIds: string[];
  splitNodeId: string | null;
  localOpenedFiles: LocalOpenedFileEntry[];
  homeVisible: boolean;
  expandedIds: Record<string, boolean>;
  recents: RecentEntry[];
  locateNodeId: string | null;

  theme: 'light' | 'dark';
  sidebarOpen: boolean;
  mobileDrawerOpen: boolean;
  searchOpen: boolean;
  trashOpen: boolean;
  syncDrawerOpen: boolean;
  inboxOpen: boolean;
  inboxPendingCount: number;

  officeSyncMap: Record<string, OfficeSyncState>;
  syncing: boolean;
  isOffline: boolean;
  durableOps: DurableOperation[];
  pendingCount: number;
  nodeReloadSeq: Record<string, number>;
  localMdConflicts: Record<string, LocalMarkdownConflict>;
  lastSyncedAt: string | null;
  lastWriteConfirmedAt: string | null;
  syncError: string | null;
  legacySnapshot: LegacyOfflineSnapshot;
  statusTip: {
    id: number;
    text: string;
    tone: 'info' | 'error';
    action?: { label: string; onClick: () => void };
  } | null;

  initAuth: () => Promise<void>;
  showTip: (
    text: string,
    tone?: 'info' | 'error',
    opts?: { action?: { label: string; onClick: () => void }; durationMs?: number }
  ) => void;
  dismissTip: () => void;
  setUser: (user: UserProfile | null, token?: string | null) => void;
  logout: (opts?: { revokeRemote?: boolean }) => void;
  enterLocalOnlyMode: () => void;
  exitLocalOnlyMode: () => void;
  registerEditorFlusher: (flusher: EditorFlusher | null) => void;
  flushCurrentEditor: () => Promise<boolean>;

  loadTree: () => Promise<void>;
  refreshDurableOps: () => Promise<DurableOperation[]>;
  replayDurableQueue: (opts?: { forceRetryFailed?: boolean; silent?: boolean }) => Promise<{ synced: number; remaining: number }>;
  retryOperation: (opId: string) => Promise<void>;
  discardOperation: (opId: string) => Promise<void>;
  resolveConflictUseLocal: (opId: string) => Promise<boolean>;
  resolveConflictUseServer: (opId: string) => Promise<boolean>;
  setLocalMdConflict: (conflict: LocalMarkdownConflict) => void;
  clearLocalMdConflict: (nodeId: string) => void;
  manualSync: () => Promise<void>;
  tryReconnect: (silent?: boolean) => Promise<boolean>;
  markOffline: (tipText?: string) => void;
  refreshLegacySnapshot: () => void;
  refreshInboxCount: () => Promise<void>;

  saveNoteDraft: (input: {
    nodeId: string;
    title: string;
    contentHtml: string;
    plainText: string;
    baseRevision?: number;
    saveVersion?: 'auto' | 'manual';
  }) => Promise<void>;
  createNodeDurable: (input: {
    parentId: string | null;
    title: string;
    nodeType: NodeType;
    section: WorkspaceSection;
    contentHtml?: string;
    plainText?: string;
    opId?: string;
  }) => Promise<NodeMeta>;
  updateNodeMetaDurable: (nodeId: string, patch: { title?: string; isPinned?: boolean }) => Promise<void>;
  moveNodeDurable: (nodeId: string, newParentId: string | null) => Promise<void>;
  deleteNodeDurable: (nodeId: string) => Promise<void>;

  nodeSortBy: NodeSortBy;
  nodeSortOrder: NodeSortOrder;
  setNodeSort: (sortBy: NodeSortBy, sortOrder: NodeSortOrder) => void;
  setActiveTab: (tab: WorkspaceSection) => void;
  setLocalNavActive: (active: boolean) => void;
  selectNode: (id: string | null, opts?: { recordRecent?: boolean }) => void;
  openWorkspaceHome: () => void;
  closeTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  closeAllTabs: () => void;
  closeLeftTabs: (id: string) => void;
  closeRightTabs: (id: string) => void;
  registerLocalOpenedFile: (entry: Omit<LocalOpenedFileEntry, 'id' | 'openedAt'>) => LocalOpenedFileEntry;
  removeLocalOpenedFile: (localPath: string) => void;
  renameLocalPathRefs: (
    oldPath: string,
    newPath: string,
    isDir: boolean,
    newName?: string,
    newExt?: string
  ) => void;
  clearLocalOpenedFiles: () => void;
  togglePinTab: (id: string) => void;
  reorderTabs: (fromId: string, toId: string) => void;
  setSplitNodeId: (id: string | null) => void;
  locateNodeInTree: (id: string) => void;
  clearLocateNode: () => void;
  toggleExpand: (id: string) => void;
  setAllExpanded: (expanded: boolean, section?: WorkspaceSection) => void;
  setTheme: (theme: 'light' | 'dark') => void;
  setSidebarOpen: (open: boolean) => void;
  setMobileDrawerOpen: (open: boolean) => void;
  setSearchOpen: (open: boolean) => void;
  setTrashOpen: (open: boolean) => void;
  setSyncDrawerOpen: (open: boolean) => void;
  setInboxOpen: (open: boolean) => void;
  setOfficeSyncState: (nodeId: string, state: OfficeSyncState) => void;
  markSyncedNow: () => void;
}

let activeEditorFlusher: EditorFlusher | null = null;
let replayInFlight = false;
let reconnectInFlight = false;
let activeAbortController: AbortController | null = null;

function cancelActiveRequests() {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
}

async function runWithCrossTabLock<T>(lockName: string, fn: () => Promise<T>): Promise<T | null> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(lockName, { ifAvailable: true }, async (lock) => {
      if (!lock) return null;
      return fn();
    });
  }
  if (replayInFlight) return null;
  return fn();
}

export const useAppStore = create<AppState>((set, get) => ({
  user: null,
  authChecked: false,
  workspaceKey: null,
  serverInstanceId: null,
  serverCapabilities: [],
  sessionGeneration: 0,
  authExpired: false,
  needsServerUpgrade: false,

  nodes: [],
  tree: [],
  notesTree: [],
  docsTree: [],
  nodeSortBy: loadAppSettings().nodeSortBy,
  nodeSortOrder: loadAppSettings().nodeSortOrder,
  activeTab: loadSavedTab(),
  localOnlyMode: loadSavedLocalOnlyMode(),
  localNavActive: loadSavedLocalOnlyMode(),
  activeNodeId: null,
  openTabIds: [],
  pinnedTabIds: [],
  splitNodeId: null,
  localOpenedFiles: loadLocalOpenedFiles(),
  homeVisible: false,
  expandedIds: loadSavedExpandedIds(),
  recents: [],
  locateNodeId: null,

  theme: (localStorage.getItem('yunshu_theme') as 'light' | 'dark') || 'light',
  sidebarOpen: true,
  mobileDrawerOpen: false,
  searchOpen: false,
  trashOpen: false,
  syncDrawerOpen: false,
  inboxOpen: false,
  inboxPendingCount: 0,

  officeSyncMap: {},
  syncing: false,
  isOffline: false,
  durableOps: [],
  pendingCount: 0,
  nodeReloadSeq: {},
  localMdConflicts: {},
  lastSyncedAt: null,
  lastWriteConfirmedAt: null,
  syncError: null,
  legacySnapshot: inspectLegacyLocalStorageOfflineData(),
  statusTip: null,

  showTip: (text, tone = 'info', opts) => {
    const id = Date.now() + Math.random();
    const action = opts?.action;
    const durationMs = opts?.durationMs ?? (action ? 8000 : 3400);
    set({ statusTip: { id, text, tone, action } });
    window.setTimeout(() => {
      set((s) => (s.statusTip?.id === id ? { statusTip: null } : s));
    }, durationMs);
  },

  dismissTip: () => set({ statusTip: null }),

  registerEditorFlusher: (flusher) => {
    activeEditorFlusher = flusher;
  },

  flushCurrentEditor: async () => {
    if (!activeEditorFlusher) return true;
    try {
      return await activeEditorFlusher();
    } catch {
      return false;
    }
  },

  refreshLegacySnapshot: () => {
    set({ legacySnapshot: inspectLegacyLocalStorageOfflineData() });
  },

  refreshInboxCount: async () => {
    const { user, isOffline, serverCapabilities } = get();
    if (!user || isOffline || !serverCapabilities.includes('inboxV1')) return;
    try {
      const res = await api.listInboxItems({ state: 'pending', limit: 50 });
      set({ inboxPendingCount: res.items.length });
    } catch {
      /* ignore transient errors */
    }
  },

  markOffline: (tipText) => {
    const wasOffline = get().isOffline;
    set({ isOffline: true });
    if (!wasOffline && tipText) {
      get().showTip(tipText);
    }
  },

  refreshDurableOps: async () => {
    const wk = get().workspaceKey;
    if (!wk) {
      set({ durableOps: [], pendingCount: 0 });
      return [];
    }
    const ops = await listDurableOperations(wk);
    set({ durableOps: ops, pendingCount: ops.length });
    return ops;
  },

  initAuth: async () => {
    const token = getToken();
    const myGen = get().sessionGeneration + 1;
    cancelActiveRequests();
    set({ sessionGeneration: myGen, legacySnapshot: inspectLegacyLocalStorageOfflineData() });

    if (!token) {
      if (loadSavedLocalOnlyMode()) {
        const localFiles = loadLocalOpenedFiles();
        const localIdSet = new Set(localFiles.map((f) => f.id));
        const savedTabs = getScopedOpenTabs(LOCAL_ONLY_WORKSPACE_KEY).filter(
          (id) => id.startsWith('local:') && (localIdSet.has(id) || isLocalPathInOpenedFolders(id))
        );
        const savedActive = getScopedLastActive(LOCAL_ONLY_WORKSPACE_KEY);
        const nextActiveId =
          savedActive && savedActive.startsWith('local:') && savedTabs.includes(savedActive)
            ? savedActive
            : savedTabs[0] ?? null;
        set({
          user: null,
          localOnlyMode: true,
          localNavActive: true,
          authChecked: true,
          isOffline: false,
          authExpired: false,
          workspaceKey: LOCAL_ONLY_WORKSPACE_KEY,
          localOpenedFiles: localFiles,
          openTabIds: savedTabs,
          activeNodeId: nextActiveId,
          homeVisible: !nextActiveId,
        });
        return;
      }
      set({
        user: null,
        localOnlyMode: false,
        authChecked: true,
        isOffline: false,
        authExpired: false,
        workspaceKey: null,
      });
      return;
    }

    const currentApiBase = getApiBase();

    const hydrateLastVerifiedOffline = async () => {
      const lastWk = getLastVerifiedWorkspaceKey();
      if (!lastWk) {
        set({ user: null, authChecked: true, isOffline: true });
        return;
      }
      const meta = await loadWorkspaceMeta(lastWk).catch(() => null);
      if (!meta || meta.apiBase !== (currentApiBase || location.origin)) {
        set({ user: null, authChecked: true, isOffline: true });
        return;
      }
      await resetSendingOpsOnStartup(lastWk).catch(() => {});
      const ops = await listDurableOperations(lastWk).catch(() => []);
      const recents = await listRecentOpens(lastWk).catch(() => []);
      const overlaid = overlayPendingOpsOnNodes(meta.nodes, ops);
      const { tree, notesTree, docsTree } = rebuildTrees(overlaid);
      const byId = new Map(overlaid.map((n) => [n.id, n]));
      let nextActiveId = getScopedLastActive(lastWk);
      if (nextActiveId && !byId.has(nextActiveId)) nextActiveId = null;
      let nextTab = get().activeTab;
      if (nextActiveId) {
        const activeNode = byId.get(nextActiveId);
        if (activeNode) nextTab = activeNode.section === 'docs' ? 'docs' : 'notes';
      }
      const nextExpanded = expandAncestors(overlaid, nextActiveId, get().expandedIds);
      if (get().sessionGeneration !== myGen) return;
      set({
        user: meta.user,
        authChecked: true,
        workspaceKey: lastWk,
        serverInstanceId: meta.instanceId,
        serverCapabilities: meta.capabilities,
        isOffline: true,
        authExpired: false,
        needsServerUpgrade: !meta.capabilities.includes('durableSyncV1'),
        nodes: overlaid,
        tree,
        notesTree,
        docsTree,
        activeTab: nextTab,
        activeNodeId: nextActiveId,
        openTabIds: (() => {
          const localIdSet = new Set(loadLocalOpenedFiles().map((f) => f.id));
          const saved = getScopedOpenTabs(lastWk).filter((id) => {
            if (id.startsWith('local:')) return localIdSet.has(id) || isLocalPathInOpenedFolders(id);
            const n = byId.get(id);
            return Boolean(n && n.nodeType !== 'folder');
          });
          if (nextActiveId && byId.get(nextActiveId)?.nodeType !== 'folder' && !saved.includes(nextActiveId)) {
            saved.push(nextActiveId);
          }
          return saved;
        })(),
        homeVisible: !nextActiveId,
        expandedIds: nextExpanded,
        recents,
        durableOps: ops,
        pendingCount: ops.length,
        lastWriteConfirmedAt: meta.lastWriteConfirmedAt ? new Date(meta.lastWriteConfirmedAt).toISOString() : null,
      });
      get().showTip('服务端暂不可达，已打开上次验证过的离线工作区');
    };

    try {
      const [initialHealth, user] = await Promise.all([
        api.health(currentApiBase).catch(() => null),
        api.me({ apiBaseOverride: currentApiBase, tokenOverride: token }),
      ]);
      if (get().sessionGeneration !== myGen) return;

      const health = initialHealth ?? (await api.health(currentApiBase).catch(() => null));
      if (get().sessionGeneration !== myGen) return;

      let instanceId = 'legacy-server';
      let capabilities: string[] = [];
      if (health) {
        instanceId = health.instanceId || 'legacy-server';
        capabilities = Array.isArray(health.capabilities) ? health.capabilities : [];
      } else {
        const lastWk = getLastVerifiedWorkspaceKey();
        const lastMeta = lastWk ? await loadWorkspaceMeta(lastWk).catch(() => null) : null;
        if (get().sessionGeneration !== myGen) return;
        if (lastMeta && lastMeta.apiBase === (currentApiBase || location.origin) && lastMeta.user.id === user.id) {
          instanceId = lastMeta.instanceId || 'legacy-server';
          capabilities = Array.isArray(lastMeta.capabilities) ? lastMeta.capabilities : [];
        }
      }

      const wk = buildWorkspaceKey(currentApiBase, instanceId, user.id);
      setLastVerifiedWorkspaceKey(wk);

      await upgradeLegacyTokenIfNeeded(
        currentApiBase,
        token,
        capabilities,
        () => get().sessionGeneration === myGen
      );
      if (get().sessionGeneration !== myGen) return;

      await resetSendingOpsOnStartup(wk).catch(() => {});
      const ops = await listDurableOperations(wk).catch(() => []);
      const recents = await listRecentOpens(wk).catch(() => []);
      const prevMeta = await loadWorkspaceMeta(wk).catch(() => null);
      const needsUpgrade = !capabilities.includes('durableSyncV1');

      set({
        user,
        authChecked: true,
        workspaceKey: wk,
        serverInstanceId: instanceId,
        serverCapabilities: capabilities,
        isOffline: false,
        authExpired: false,
        needsServerUpgrade: needsUpgrade,
        durableOps: ops,
        pendingCount: ops.length,
        recents,
        lastWriteConfirmedAt: prevMeta?.lastWriteConfirmedAt
          ? new Date(prevMeta.lastWriteConfirmedAt).toISOString()
          : null,
      });

      if (ops.length > 0 && !needsUpgrade) {
        const { synced } = await get().replayDurableQueue({ silent: true });
        if (synced > 0) get().showTip(`已自动同步 ${synced} 项离线修改`);
      }
      await get().loadTree();
      void get().refreshInboxCount();
    } catch (err) {
      if (get().sessionGeneration !== myGen) return;
      const status = (err as ApiError)?.status;
      if (status === 401) {
        // 401 暂停，不删除 IndexedDB 隔离队列
        setToken(null);
        set({ user: null, authChecked: true, isOffline: false, authExpired: true });
        return;
      }
      await hydrateLastVerifiedOffline();
    }
  },

  setUser: (user, token) => {
    if (token !== undefined) setToken(token);
    if (!user) {
      get().logout();
      return;
    }
    saveLocalOnlyMode(false);
    set({ user, localOnlyMode: false, localNavActive: false, authChecked: true, authExpired: false, isOffline: false });
    void get().initAuth();
  },

  enterLocalOnlyMode: () => {
    cancelActiveRequests();
    saveLocalOnlyMode(true);
    const localFiles = loadLocalOpenedFiles();
    const localIdSet = new Set(localFiles.map((f) => f.id));
    const savedTabs = getScopedOpenTabs(LOCAL_ONLY_WORKSPACE_KEY).filter(
      (id) => id.startsWith('local:') && (localIdSet.has(id) || isLocalPathInOpenedFolders(id))
    );
    const savedActive = getScopedLastActive(LOCAL_ONLY_WORKSPACE_KEY);
    const nextActiveId =
      savedActive && savedActive.startsWith('local:') && savedTabs.includes(savedActive)
        ? savedActive
        : savedTabs[0] ?? null;
    set((st) => ({
      sessionGeneration: st.sessionGeneration + 1,
      user: null,
      localOnlyMode: true,
      localNavActive: true,
      authChecked: true,
      workspaceKey: LOCAL_ONLY_WORKSPACE_KEY,
      authExpired: false,
      needsServerUpgrade: false,
      isOffline: false,
      nodes: [],
      tree: [],
      notesTree: [],
      docsTree: [],
      localOpenedFiles: localFiles,
      openTabIds: savedTabs,
      activeNodeId: nextActiveId,
      homeVisible: !nextActiveId,
      syncDrawerOpen: false,
      inboxOpen: false,
      trashOpen: false,
      searchOpen: false,
    }));
  },

  exitLocalOnlyMode: () => {
    saveLocalOnlyMode(false);
    set((st) => ({
      sessionGeneration: st.sessionGeneration + 1,
      localOnlyMode: false,
      localNavActive: false,
      workspaceKey: null,
      activeNodeId: null,
      openTabIds: [],
      homeVisible: false,
      syncDrawerOpen: false,
      inboxOpen: false,
      trashOpen: false,
      searchOpen: false,
    }));
  },

  logout: (opts) => {
    const prevToken = getToken();
    const prevApiBase = getApiBase();
    cancelActiveRequests();
    if (opts?.revokeRemote !== false && prevToken) {
      void api.logout({ apiBaseOverride: prevApiBase, tokenOverride: prevToken }).catch(() => {});
    }
    // 显式退出必须清掉旧令牌，从 UI 隐藏当前账号缓存，但保留 IndexedDB 中按 workspaceKey 隔离的草稿供原账号重登
    setToken(null);
    saveLocalOnlyMode(false);
    set((s) => ({
      sessionGeneration: s.sessionGeneration + 1,
      user: null,
      localOnlyMode: false,
      localNavActive: false,
      authChecked: true,
      workspaceKey: null,
      serverInstanceId: null,
      serverCapabilities: [],
      authExpired: false,
      needsServerUpgrade: false,
      isOffline: false,
      nodes: [],
      tree: [],
      notesTree: [],
      docsTree: [],
      activeNodeId: null,
      openTabIds: [],
      homeVisible: false,
      recents: [],
      durableOps: [],
      pendingCount: 0,
      inboxPendingCount: 0,
      syncDrawerOpen: false,
      inboxOpen: false,
      trashOpen: false,
      searchOpen: false,
    }));
  },

  loadTree: async () => {
    const { workspaceKey, user, serverInstanceId, serverCapabilities, homeVisible } = get();
    const myGen = get().sessionGeneration;
    try {
      const res = await api.getTree(false);
      if (get().sessionGeneration !== myGen) return;

      const ops = workspaceKey ? await listDurableOperations(workspaceKey).catch(() => []) : [];
      const overlaid = overlayPendingOpsOnNodes(res.nodes, ops);
      const { tree, notesTree, docsTree } = rebuildTrees(overlaid);
      const byId = new Map(overlaid.map((n) => [n.id, n]));
      const remoteValidIds = new Set(res.nodes.map((n) => n.id));
      for (const op of ops) {
        if (op.type === 'create') remoteValidIds.add(op.nodeId);
      }

      // 持久化权威树快照到 workspaceMeta
      if (workspaceKey && user && serverInstanceId) {
        const prevMeta = await loadWorkspaceMeta(workspaceKey).catch(() => null);
        await saveWorkspaceMeta({
          workspaceKey,
          apiBase: getApiBase() || location.origin,
          instanceId: serverInstanceId,
          user,
          capabilities: serverCapabilities,
          nodes: res.nodes,
          lastVerifiedAt: Date.now(),
          lastWriteConfirmedAt: prevMeta?.lastWriteConfirmedAt ?? null,
        }).catch(() => {});
      }

      // 成功拿到权威树后过滤已永久失效的最近记录
      let nextRecents = get().recents;
      if (workspaceKey) {
        nextRecents = await pruneInvalidRecents(workspaceKey, remoteValidIds).catch(() => nextRecents);
      }

      const state = get();
      let nextActiveId = state.activeNodeId;
      if (nextActiveId && !nextActiveId.startsWith('local:') && !byId.has(nextActiveId)) {
        nextActiveId = null;
        setScopedLastActive(workspaceKey, null);
      }

      // 若用户正在主动看「工作区首页」（homeVisible === true），拉树绝不抢走首页
      if (!nextActiveId && !homeVisible) {
        let savedId = getScopedLastActive(workspaceKey);
        // 兼容旧全局最后选中键：仅在权威树中确认存在才迁移
        if (!savedId) {
          const legacyId = localStorage.getItem('yunshu_last_active_node_id');
          if (legacyId && remoteValidIds.has(legacyId)) {
            savedId = legacyId;
            setScopedLastActive(workspaceKey, legacyId);
          }
        }
        if (savedId && byId.has(savedId)) {
          nextActiveId = savedId;
        }
      }

      let nextTab = state.activeTab;
      if (nextActiveId) {
        const activeNode = byId.get(nextActiveId);
        if (activeNode) {
          nextTab = activeNode.section === 'docs' ? 'docs' : 'notes';
          localStorage.setItem(ACTIVE_TAB_KEY, nextTab);
        }
      }

      const nextExpanded = expandAncestors(overlaid, nextActiveId, state.expandedIds);
      if (nextExpanded !== state.expandedIds) {
        saveExpandedIds(nextExpanded);
      }

      const localIdSet = new Set(state.localOpenedFiles.map((f) => f.id));
      const baseTabs = state.openTabIds.length > 0 ? state.openTabIds : getScopedOpenTabs(workspaceKey);
      const validTabs = baseTabs.filter((id) => {
        if (id.startsWith('local:')) return localIdSet.has(id) || isLocalPathInOpenedFolders(id);
        const n = byId.get(id);
        return Boolean(n && n.nodeType !== 'folder');
      });
      if (nextActiveId && byId.get(nextActiveId)?.nodeType !== 'folder' && !validTabs.includes(nextActiveId)) {
        validTabs.push(nextActiveId);
      }
      setScopedOpenTabs(workspaceKey, validTabs);

      set({
        nodes: overlaid,
        tree,
        notesTree,
        docsTree,
        activeTab: nextTab,
        activeNodeId: nextActiveId,
        openTabIds: validTabs,
        expandedIds: nextExpanded,
        recents: nextRecents,
        durableOps: ops,
        pendingCount: ops.length,
        isOffline: false,
        lastSyncedAt: new Date().toISOString(),
      });

      // 桌面端：远端树同步完成后，自动检查并同步已关联的本地 Markdown 文件
      if (workspaceKey) {
        const pendingIds = new Set(ops.map((o) => o.nodeId));
        void syncAllLinkedLocalMarkdownOnPull(workspaceKey, res.nodes, pendingIds).then(
          ({ wroteLocalCount, pulledToNoteCount, conflicts }) => {
            if (conflicts.length > 0) {
              set((st) => {
                const next = { ...st.localMdConflicts };
                for (const c of conflicts) next[c.nodeId] = c;
                return { localMdConflicts: next };
              });
              if (conflicts.length === 1) {
                const first = conflicts[0];
                const docTitle = byId.get(first.nodeId)?.title || '未命名文档';
                get().showTip(`检测到本地 Markdown「${docTitle}」存在同步冲突`, 'error', {
                  durationMs: 9000,
                  action: {
                    label: '去处理',
                    onClick: () => {
                      get().setLocalNavActive(false);
                      get().selectNode(first.nodeId);
                    },
                  },
                });
              } else {
                get().showTip(`检测到 ${conflicts.length} 个本地 Markdown 文件存在同步冲突`, 'error', {
                  durationMs: 9000,
                  action: {
                    label: '查看冲突',
                    onClick: () => get().setSyncDrawerOpen(true),
                  },
                });
              }
            } else if (wroteLocalCount > 0) {
              get().showTip(`已将云端最新修改同步写回本机 ${wroteLocalCount} 个 Markdown 文件`);
            }
            if (pulledToNoteCount > 0) {
              void get().loadTree();
            }
          }
        );
      }
    } catch (err) {
      if (isOfflineError(err)) {
        set({ isOffline: true });
        return;
      }
      throw err;
    }
  },

  replayDurableQueue: async (opts) => {
    const state0 = get();
    const wk = state0.workspaceKey;
    const token = getToken();
    const apiBase = getApiBase();
    const myGen = state0.sessionGeneration;

    if (!wk || !token || state0.authExpired) {
      return { synced: 0, remaining: state0.pendingCount };
    }
    if (state0.needsServerUpgrade) {
      return { synced: 0, remaining: state0.pendingCount };
    }

    const result = await runWithCrossTabLock(`yunshu-sync-replay:${wk}`, async () => {
      replayInFlight = true;
      activeAbortController = new AbortController();
      let synced = 0;
      const attemptedOpIds = new Set<string>();

      try {
        while (true) {
          if (get().sessionGeneration !== myGen) break;
          const allOps = await listDurableOperations(wk);
          const now = Date.now();

          // 找出下一条可执行操作（同节点有序；单次运行内每条 op 至多尝试一次，防止死循环）
          const blockedNodes = new Set<string>();
          const failedTempIds = new Set<string>();
          let candidate: DurableOperation | null = null;

          for (const op of allOps) {
            if (attemptedOpIds.has(op.opId)) {
              blockedNodes.add(op.nodeId);
              if (op.type === 'create') failedTempIds.add(op.nodeId);
              continue;
            }
            // 冲突项绝不自动重放，必须由用户明确选择「使用本地 / 使用服务端 / 另存副本」
            if (op.status === 'conflict') {
              blockedNodes.add(op.nodeId);
              if (op.type === 'create') failedTempIds.add(op.nodeId);
              continue;
            }
            if (op.status === 'failed') {
              if (!opts?.forceRetryFailed) {
                blockedNodes.add(op.nodeId);
                if (op.type === 'create') failedTempIds.add(op.nodeId);
                continue;
              }
            }
            if (op.dependsOnTempId && failedTempIds.has(op.dependsOnTempId)) {
              if (op.status !== 'blocked') {
                await updateDurableOperation({
                  ...op,
                  status: 'blocked',
                  lastError: '依赖的上级目录尚未同步成功',
                });
              }
              blockedNodes.add(op.nodeId);
              continue;
            }
            if (op.dependsOnTempId && allOps.some((x) => x.nodeId === op.dependsOnTempId && x.type === 'create')) {
              blockedNodes.add(op.nodeId);
              continue;
            }
            if (blockedNodes.has(op.nodeId)) continue;
            if (!opts?.forceRetryFailed && op.nextRetryAt > now) {
              blockedNodes.add(op.nodeId);
              continue;
            }
            candidate = op;
            break;
          }

          if (!candidate) break;
          attemptedOpIds.add(candidate.opId);

          const sendingOp: DurableOperation = {
            ...candidate,
            status: 'sending',
            attempts: candidate.attempts + 1,
          };
          await updateDurableOperation(sendingOp);
          await get().refreshDurableOps();

          const reqOpts = {
            idempotencyKey: sendingOp.opId,
            apiBaseOverride: apiBase,
            tokenOverride: token,
            signal: activeAbortController.signal,
          };

          try {
            let realNodeId: string | undefined;
            let noteRevision: number | undefined;

            if (sendingOp.type === 'create') {
              const res = await api.createNode(
                {
                  parentId: sendingOp.payload.parentId ?? null,
                  title: sendingOp.payload.title || sendingOp.nodeTitle,
                  nodeType: sendingOp.payload.nodeType ?? 'note',
                  section: sendingOp.payload.section ?? 'notes',
                  contentHtml: sendingOp.payload.contentHtml,
                  plainText: sendingOp.payload.plainText,
                },
                reqOpts
              );
              realNodeId = res.node.id;
              noteRevision = res.noteRevision ?? res.node.noteRevision;
            } else if (sendingOp.type === 'update') {
              const res = await api.updateNode(
                sendingOp.nodeId,
                {
                  ...(sendingOp.payload.title !== undefined ? { title: sendingOp.payload.title } : {}),
                  ...(sendingOp.payload.contentHtml !== undefined ? { contentHtml: sendingOp.payload.contentHtml } : {}),
                  ...(sendingOp.payload.plainText !== undefined ? { plainText: sendingOp.payload.plainText } : {}),
                  ...(sendingOp.payload.isPinned !== undefined ? { isPinned: sendingOp.payload.isPinned } : {}),
                  saveVersion: sendingOp.payload.saveVersion ?? 'auto',
                  ...(sendingOp.baseRevision !== undefined ? { baseRevision: sendingOp.baseRevision } : {}),
                },
                reqOpts
              );
              realNodeId = res.node.id;
              noteRevision = res.noteRevision ?? res.node.noteRevision;
            } else if (sendingOp.type === 'move') {
              await api.moveNode(
                sendingOp.nodeId,
                { newParentId: sendingOp.payload.newParentId ?? null },
                reqOpts
              );
            } else if (sendingOp.type === 'delete') {
              await api.deleteNode(sendingOp.nodeId, reqOpts);
            }

            if (get().sessionGeneration !== myGen) break;

            const { mappedFrom, mappedTo } = await ackDurableOperation(wk, sendingOp, {
              realNodeId,
              noteRevision,
            });
            synced += 1;

            // 同步更新内存中节点的真实 ID 与最新 noteRevision，避免编辑器或后续重命名继续携带过期基线
            const confirmedNodeId = mappedTo ?? realNodeId ?? sendingOp.nodeId;
            if ((mappedFrom && mappedTo) || noteRevision !== undefined) {
              const curNodes = get().nodes;
              let nodesChanged = false;
              const nextNodes = curNodes.map((n) => {
                if (mappedFrom && mappedTo && n.id === mappedFrom) {
                  nodesChanged = true;
                  return {
                    ...n,
                    id: mappedTo,
                    ...(noteRevision !== undefined ? { noteRevision } : {}),
                  };
                }
                if (n.id === confirmedNodeId && noteRevision !== undefined && n.noteRevision !== noteRevision) {
                  nodesChanged = true;
                  return { ...n, noteRevision };
                }
                return n;
              });
              if (nodesChanged) {
                set({ nodes: nextNodes, ...rebuildTrees(nextNodes) });
              }
            }

            // 若临时节点落地，同步迁移内存中的 activeNodeId、本地最后选中项与本机 Markdown 关联
            if (mappedFrom && mappedTo) {
              migrateLocalMarkdownLinkNodeId(wk, mappedFrom, mappedTo);
              const curTabs = get().openTabIds;
              if (curTabs.includes(mappedFrom)) {
                const nextTabs = Array.from(new Set(curTabs.map((tid) => (tid === mappedFrom ? mappedTo : tid))));
                setScopedOpenTabs(wk, nextTabs);
                set({ openTabIds: nextTabs });
              }
              if (get().activeNodeId === mappedFrom) {
                setScopedLastActive(wk, mappedTo);
                set({ activeNodeId: mappedTo });
              }
              const updatedRecents = await listRecentOpens(wk).catch(() => get().recents);
              set({ recents: updatedRecents });
            }

            const nowIso = new Date().toISOString();
            set({ lastWriteConfirmedAt: nowIso, isOffline: false });
            const prevMeta = await loadWorkspaceMeta(wk).catch(() => null);
            if (prevMeta) {
              await saveWorkspaceMeta({ ...prevMeta, lastWriteConfirmedAt: Date.now() }).catch(() => {});
            }
            await get().refreshDurableOps();
          } catch (err) {
            if (get().sessionGeneration !== myGen) break;
            const apiErr = err as ApiError;

            if (apiErr.status === 401) {
              await updateDurableOperation({
                ...sendingOp,
                status: 'pending',
                nextRetryAt: 0,
                lastError: '登录凭证已失效，重新登录后继续同步',
              });
              set({ authExpired: true, syncError: '登录凭证已失效，请重新登录' });
              break;
            }

            if (apiErr.status === 409 && apiErr.code === 'NOTE_REVISION_CONFLICT') {
              const payloadObj = apiErr.payload as { currentRevision?: number } | undefined;
              await updateDurableOperation({
                ...sendingOp,
                status: 'conflict',
                errorCode: 'NOTE_REVISION_CONFLICT',
                serverRevision: payloadObj?.currentRevision,
                lastError: '云端存在更新版本，本地草稿已完整保留，请打开同步中心处理冲突',
              });
              await get().refreshDurableOps();
              if (!opts?.silent) get().showTip(`「${sendingOp.nodeTitle}」存在版本冲突，已保留本地草稿`, 'error');
              continue;
            }

            if (isOfflineError(err) || apiErr.status === 429) {
              const backoffMs = apiErr.retryAfterSec
                ? apiErr.retryAfterSec * 1000
                : Math.min(60_000, 2000 * Math.pow(2, Math.min(5, sendingOp.attempts)));
              await updateDurableOperation({
                ...sendingOp,
                status: 'pending',
                nextRetryAt: Date.now() + backoffMs,
                lastError: apiErr.status === 429 ? '请求过于频繁，稍后自动重试' : '网络连接中断，等待自动重连',
              });
              set({ isOffline: apiErr.status !== 429 });
              await get().refreshDurableOps();
              break;
            }

            // 400 / 403 / 404 / 其他 409 / 422：永久性错误，清晰分类保留，不静默删除
            const safeMsg =
              apiErr.code === 'NODE_UNAVAILABLE'
                ? '目标笔记或目录已删除，可在同步中心另存为新笔记或导出草稿'
                : apiErr.message || `同步被拒绝（HTTP ${apiErr.status ?? '未知'}）`;
            await updateDurableOperation({
              ...sendingOp,
              status: 'failed',
              errorCode: apiErr.code || `HTTP_${apiErr.status ?? 'ERR'}`,
              lastError: safeMsg,
            });
            await get().refreshDurableOps();
            continue;
          }
        }
      } finally {
        replayInFlight = false;
        activeAbortController = null;
      }

      const finalOps = await get().refreshDurableOps();
      return { synced, remaining: finalOps.length };
    });

    return result ?? { synced: 0, remaining: get().pendingCount };
  },

  retryOperation: async (opId) => {
    const wk = get().workspaceKey;
    if (!wk) return;
    const ops = await listDurableOperations(wk);
    const target = ops.find((o) => o.opId === opId);
    if (!target) return;
    await updateDurableOperation({ ...target, status: 'pending', nextRetryAt: 0, lastError: undefined });
    await get().refreshDurableOps();
    const { synced } = await get().replayDurableQueue({ forceRetryFailed: true });
    if (synced > 0) {
      await get().loadTree();
      get().showTip('重试同步成功');
    }
  },

  discardOperation: async (opId) => {
    const wk = get().workspaceKey;
    if (!wk) return;
    await deleteDurableOperation(wk, opId);
    await get().refreshDurableOps();
    await get().loadTree().catch(() => {});
  },

  resolveConflictUseLocal: async (opId) => {
    const wk = get().workspaceKey;
    if (!wk) return false;
    const ops = await listDurableOperations(wk);
    const op = ops.find((o) => o.opId === opId);
    if (!op) return false;

    try {
      const draft = await loadDraft(wk, op.nodeId);
      const title = (draft?.title || op.payload.title || op.nodeTitle || '未命名笔记').trim() || '未命名笔记';
      const contentHtml = draft?.contentHtml ?? op.payload.contentHtml ?? '';
      const plainText = draft?.plainText ?? op.payload.plainText ?? '';

      // 先获取服务端最新 revision，确保覆盖提交前已知最新基线且触发历史快照备份
      const detail = await api.getNode(op.nodeId);
      const latestRev = detail.node.noteRevision ?? op.serverRevision ?? 0;

      const res = await api.updateNode(
        op.nodeId,
        {
          title,
          contentHtml,
          plainText,
          saveVersion: 'manual',
          baseRevision: latestRev,
        },
        { idempotencyKey: makeDurableOpId() }
      );

      const confirmedRev = res.noteRevision ?? res.node.noteRevision ?? latestRev + 1;
      await clearNodeOperations(wk, op.nodeId);
      await saveDraftClean(wk, op.nodeId, {
        title,
        contentHtml,
        plainText,
        baseRevision: confirmedRev,
      });

      const nowIso = new Date().toISOString();
      set((st) => ({
        lastWriteConfirmedAt: nowIso,
        isOffline: false,
        nodeReloadSeq: { ...st.nodeReloadSeq, [op.nodeId]: (st.nodeReloadSeq[op.nodeId] ?? 0) + 1 },
      }));
      const prevMeta = await loadWorkspaceMeta(wk).catch(() => null);
      if (prevMeta) {
        await saveWorkspaceMeta({ ...prevMeta, lastWriteConfirmedAt: Date.now() }).catch(() => {});
      }
      await get().refreshDurableOps();
      await get().loadTree().catch(() => {});
      get().showTip('已使用本地版本覆盖服务端（云端原版已自动保存在版本历史中）');
      return true;
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.status === 404 || apiErr.code === 'NODE_UNAVAILABLE') {
        get().showTip('服务端原笔记已被删除，请使用「另存本地副本」保留本地内容', 'error');
      } else {
        get().showTip(err instanceof Error ? err.message : '使用本地覆盖失败', 'error');
      }
      return false;
    }
  },

  resolveConflictUseServer: async (opId) => {
    const wk = get().workspaceKey;
    if (!wk) return false;
    const ops = await listDurableOperations(wk);
    const op = ops.find((o) => o.opId === opId);
    if (!op) return false;

    try {
      const detail = await api.getNode(op.nodeId);
      const serverTitle = detail.node.title || op.nodeTitle || '未命名笔记';
      const serverHtml = detail.contentHtml || '';
      const serverPlain = detail.plainText || '';
      const serverRev = detail.node.noteRevision ?? 0;

      await clearNodeOperations(wk, op.nodeId);
      await saveDraftClean(wk, op.nodeId, {
        title: serverTitle,
        contentHtml: serverHtml,
        plainText: serverPlain,
        baseRevision: serverRev,
      });

      set((st) => ({
        nodeReloadSeq: { ...st.nodeReloadSeq, [op.nodeId]: (st.nodeReloadSeq[op.nodeId] ?? 0) + 1 },
      }));
      await get().refreshDurableOps();
      await get().loadTree().catch(() => {});
      get().showTip('已采用服务端最新版本并清除本地冲突');
      return true;
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.status === 404 || apiErr.code === 'NODE_UNAVAILABLE') {
        get().showTip('服务端原笔记已被删除，请先导出草稿或使用「另存本地副本」', 'error');
      } else {
        get().showTip(err instanceof Error ? err.message : '拉取服务端版本失败', 'error');
      }
      return false;
    }
  },

  tryReconnect: async (silent = true) => {
    const token = getToken();
    if (reconnectInFlight || !token || get().authExpired) return false;
    reconnectInFlight = true;
    const myGen = get().sessionGeneration;
    try {
      const apiBase = getApiBase();
      const [initialHealth, user] = await Promise.all([
        api.health(apiBase).catch(() => null),
        api.me({ apiBaseOverride: apiBase, tokenOverride: token }),
      ]);
      if (get().sessionGeneration !== myGen) return false;

      const health = initialHealth ?? (await api.health(apiBase).catch(() => null));
      if (get().sessionGeneration !== myGen) return false;
      if (!health) {
        set({ isOffline: true });
        return false;
      }

      const instanceId = health.instanceId || 'legacy-server';
      const capabilities = Array.isArray(health.capabilities) ? health.capabilities : [];
      const expectedWk = buildWorkspaceKey(apiBase, instanceId, user.id);

      const curWk = get().workspaceKey;
      const upgradedFromLegacyServer =
        get().serverInstanceId === 'legacy-server' &&
        instanceId !== 'legacy-server' &&
        get().user?.id === user.id;

      // 实例 ID 或身份变更时，不自动认领旧作用域队列
      if (curWk && curWk !== expectedWk && !upgradedFromLegacyServer) {
        get().showTip('检测到服务端实例或账号已变化，请重新登录确认工作区', 'error');
        get().logout({ revokeRemote: false });
        return false;
      }
      if (upgradedFromLegacyServer) {
        setLastVerifiedWorkspaceKey(expectedWk);
      }

      await upgradeLegacyTokenIfNeeded(
        apiBase,
        token,
        capabilities,
        () => get().sessionGeneration === myGen
      );
      if (get().sessionGeneration !== myGen) return false;

      const wasOffline = get().isOffline;
      const needsUpgrade = !capabilities.includes('durableSyncV1');
      set({
        user,
        workspaceKey: expectedWk,
        serverInstanceId: instanceId,
        serverCapabilities: capabilities,
        isOffline: false,
        needsServerUpgrade: needsUpgrade,
        syncError: null,
      });

      const { synced } = needsUpgrade ? { synced: 0 } : await get().replayDurableQueue({ silent: true });
      await get().loadTree();
      void get().refreshInboxCount();

      if (synced > 0) {
        get().showTip(`已恢复连接，同步了 ${synced} 项离线修改`);
      } else if (wasOffline && !silent) {
        get().showTip('已重新连接服务端');
      } else if (wasOffline) {
        get().showTip('已重新连接服务端');
      }
      return true;
    } catch (err) {
      const status = (err as ApiError)?.status;
      if (status === 401) {
        set({ authExpired: true, syncError: '登录凭证已失效，请重新登录' });
        get().showTip('登录凭证已失效，本地修改已保留，请重新登录后同步', 'error');
        return false;
      }
      set({ isOffline: true });
      return false;
    } finally {
      reconnectInFlight = false;
    }
  },

  manualSync: async () => {
    if (get().syncing) return;
    set({ syncing: true, syncError: null });
    try {
      const flushed = await get().flushCurrentEditor();
      if (!flushed) {
        get().showTip('当前笔记本地保存失败，已取消本次同步', 'error');
        return;
      }
      if (get().authExpired) {
        get().showTip('登录凭证已失效，请先重新登录以同步本地修改', 'error');
        return;
      }
      if (get().needsServerUpgrade) {
        get().showTip('服务端尚未支持新版耐久同步协议，本地草稿已安全保留', 'error');
        return;
      }
      const ok = await get().tryReconnect(false);
      if (!ok) {
        get().showTip('服务端暂不可达，修改已保存在本机，将在恢复后自动同步');
      }
    } finally {
      set({ syncing: false });
    }
  },

  saveNoteDraft: async (input) => {
    const wk = get().workspaceKey;
    if (!wk) throw new Error('尚未初始化工作区会话');
    await saveDraftAndEnqueueUpdate(wk, input);
    const ops = await get().refreshDurableOps();
    const overlaid = overlayPendingOpsOnNodes(
      get().nodes.map((n) => (n.id === input.nodeId ? { ...n, title: input.title } : n)),
      ops
    );
    set({ nodes: overlaid, ...rebuildTrees(overlaid) });
  },

  createNodeDurable: async ({ parentId, title, nodeType, section, contentHtml = '', plainText = '', opId }) => {
    const wk = get().workspaceKey;
    if (!wk) throw new Error('尚未初始化工作区会话');
    const tempId = createTempNodeId();
    const curNodes = get().nodes;
    const parent = parentId ? curNodes.find((n) => n.id === parentId) : null;
    const parentPath = parent ? parent.path : '/root/';
    const siblings = curNodes.filter((n) => n.parentId === parentId && n.section === section);
    const lastRank = siblings.length > 0 ? siblings[siblings.length - 1].rank : null;
    const nowIso = new Date().toISOString();

    const newNode: NodeMeta = {
      id: tempId,
      parentId,
      path: `${parentPath}${tempId}/`,
      rank: rankBetween(lastRank, null),
      title,
      nodeType,
      section,
      currentVersion: 1,
      noteRevision: 0,
      isPinned: false,
      isDeleted: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await enqueueDurableOperation(wk, {
      opId: opId ?? makeDurableOpId(),
      type: 'create',
      nodeId: tempId,
      nodeTitle: title,
      dependsOnTempId: isTempNodeId(parentId) ? parentId : null,
      payload: { parentId, title, nodeType, section, contentHtml, plainText },
    });

    const nextNodes = [...curNodes, newNode];
    await get().refreshDurableOps();
    set({ nodes: nextNodes, ...rebuildTrees(nextNodes) });

    if (!get().isOffline && !get().needsServerUpgrade && !get().authExpired) {
      void get().replayDurableQueue({ silent: true }).then(({ synced }) => {
        if (synced > 0) void get().loadTree();
      });
    }
    return newNode;
  },

  updateNodeMetaDurable: async (nodeId, patch) => {
    const wk = get().workspaceKey;
    if (!wk) throw new Error('尚未初始化工作区会话');
    const cur = get().nodes.find((n) => n.id === nodeId);
    const title = patch.title ?? cur?.title ?? '未命名';
    await enqueueDurableOperation(wk, {
      type: 'update',
      nodeId,
      nodeTitle: title,
      dependsOnTempId: isTempNodeId(nodeId) ? nodeId : null,
      baseRevision: patch.title !== undefined && (cur?.nodeType === 'note' || cur?.nodeType === 'markdown')
        ? cur.noteRevision
        : undefined,
      payload: patch,
    });
    const ops = await get().refreshDurableOps();
    const overlaid = overlayPendingOpsOnNodes(get().nodes, ops);
    set({ nodes: overlaid, ...rebuildTrees(overlaid) });

    if (!get().isOffline && !get().needsServerUpgrade && !get().authExpired) {
      void get().replayDurableQueue({ silent: true }).then(({ synced }) => {
        if (synced > 0) void get().loadTree();
      });
    }
  },

  moveNodeDurable: async (nodeId, newParentId) => {
    const wk = get().workspaceKey;
    if (!wk) throw new Error('尚未初始化工作区会话');
    const cur = get().nodes.find((n) => n.id === nodeId);
    await enqueueDurableOperation(wk, {
      type: 'move',
      nodeId,
      nodeTitle: cur?.title ?? '未命名',
      dependsOnTempId: isTempNodeId(newParentId) ? newParentId : isTempNodeId(nodeId) ? nodeId : null,
      payload: { newParentId },
    });
    const ops = await get().refreshDurableOps();
    const overlaid = overlayPendingOpsOnNodes(get().nodes, ops);
    set({ nodes: overlaid, ...rebuildTrees(overlaid) });

    if (!get().isOffline && !get().needsServerUpgrade && !get().authExpired) {
      void get().replayDurableQueue({ silent: true }).then(({ synced }) => {
        if (synced > 0) void get().loadTree();
      });
    }
  },

  deleteNodeDurable: async (nodeId) => {
    const wk = get().workspaceKey;
    if (!wk) throw new Error('尚未初始化工作区会话');
    const cur = get().nodes.find((n) => n.id === nodeId);
    await enqueueDurableOperation(wk, {
      type: 'delete',
      nodeId,
      nodeTitle: cur?.title ?? '未命名',
      dependsOnTempId: isTempNodeId(nodeId) ? nodeId : null,
      payload: {},
    });
    const ops = await get().refreshDurableOps();
    const overlaid = overlayPendingOpsOnNodes(get().nodes, ops);
    const validIdSet = new Set(overlaid.map((n) => n.id));
    const localIdSet = new Set(get().localOpenedFiles.map((f) => f.id));
    const nextTabs = get().openTabIds.filter((tid) =>
      tid.startsWith('local:') ? localIdSet.has(tid) || isLocalPathInOpenedFolders(tid) : validIdSet.has(tid)
    );
    setScopedOpenTabs(wk, nextTabs);
    const prevActiveId = get().activeNodeId;
    const prevStillValid = prevActiveId
      ? prevActiveId.startsWith('local:')
        ? localIdSet.has(prevActiveId) || isLocalPathInOpenedFolders(prevActiveId)
        : validIdSet.has(prevActiveId)
      : false;
    const nextActiveId = prevStillValid ? prevActiveId : nextTabs[nextTabs.length - 1] ?? null;
    setScopedLastActive(wk, nextActiveId);
    set({
      nodes: overlaid,
      ...rebuildTrees(overlaid),
      openTabIds: nextTabs,
      activeNodeId: nextActiveId,
      homeVisible: !nextActiveId ? true : get().homeVisible,
    });

    if (!get().isOffline && !get().needsServerUpgrade && !get().authExpired) {
      void get().replayDurableQueue({ silent: true }).then(({ synced }) => {
        if (synced > 0) void get().loadTree();
      });
    }
  },

  setNodeSort: (sortBy, sortOrder) => {
    const current = loadAppSettings();
    saveAppSettings({ ...current, nodeSortBy: sortBy, nodeSortOrder: sortOrder });
    set({
      nodeSortBy: sortBy,
      nodeSortOrder: sortOrder,
      ...rebuildTrees(get().nodes, { sortBy, sortOrder }),
    });
  },

  setActiveTab: (tab) => {
    localStorage.setItem(ACTIVE_TAB_KEY, tab);
    set({ activeTab: tab, localNavActive: false });
  },

  setLocalNavActive: (active) => set({ localNavActive: active }),

  selectNode: (id, opts) => {
    const wk = get().workspaceKey;
    const recordRecent = opts?.recordRecent ?? true;
    setScopedLastActive(wk, id);

    set((s) => {
      const target = id ? s.nodes.find((n) => n.id === id) : null;
      const nextTab: WorkspaceSection = target
        ? target.section === 'docs'
          ? 'docs'
          : 'notes'
        : s.activeTab;
      if (nextTab !== s.activeTab) {
        localStorage.setItem(ACTIVE_TAB_KEY, nextTab);
      }
      const nextExpanded = expandAncestors(s.nodes, id, s.expandedIds);
      if (nextExpanded !== s.expandedIds) {
        saveExpandedIds(nextExpanded);
      }
      let nextTabs = s.openTabIds;
      const isLocal = Boolean(id && id.startsWith('local:'));
      if (id && (isLocal || (target && target.nodeType !== 'folder'))) {
        if (!s.openTabIds.includes(id)) {
          nextTabs = [...s.openTabIds, id].slice(-loadAppSettings().maxOpenTabs);
          setScopedOpenTabs(wk, nextTabs);
        }
      }
      return {
        activeNodeId: id,
        openTabIds: nextTabs,
        homeVisible: id === null,
        activeTab: nextTab,
        expandedIds: nextExpanded,
        mobileDrawerOpen: false,
      };
    });

    // 仅记录用户真正打开的非目录节点（笔记/Markdown/Office/PDF），不记录文件夹或自动恢复
    if (recordRecent && id && wk) {
      const target = get().nodes.find((n) => n.id === id);
      if (target && target.nodeType !== 'folder') {
        void recordRecentOpen(wk, id)
          .then((recents) => set({ recents }))
          .catch(() => {
            // 存储不可用时退化为本次会话内存记录
            set((s) => {
              const filtered = s.recents.filter((r) => r.nodeId !== id);
              return { recents: [{ nodeId: id, openedAt: new Date().toISOString() }, ...filtered].slice(0, 30) };
            });
          });
      }
    }
  },

  openWorkspaceHome: () => {
    // 主动返回工作区首页：仅清当前选中，不清最近记录与已打开标签，且拉树不自动抢回旧节点
    set({ activeNodeId: null, homeVisible: true, mobileDrawerOpen: false });
  },

  closeTab: (id) => {
    const wk = get().workspaceKey;
    const { openTabIds, activeNodeId, homeVisible } = get();
    const idx = openTabIds.indexOf(id);
    if (idx === -1) return;
    const nextTabs = openTabIds.filter((tid) => tid !== id);
    setScopedOpenTabs(wk, nextTabs);

    if (activeNodeId === id && !homeVisible) {
      const nextId = nextTabs[idx] ?? nextTabs[idx - 1] ?? null;
      setScopedLastActive(wk, nextId);
      const nextNode = nextId && !nextId.startsWith('local:') ? get().nodes.find((n) => n.id === nextId) : null;
      const nextSection: WorkspaceSection = nextNode
        ? nextNode.section === 'docs'
          ? 'docs'
          : 'notes'
        : get().activeTab;
      if (nextSection !== get().activeTab) localStorage.setItem(ACTIVE_TAB_KEY, nextSection);
      const nextExpanded = nextNode ? expandAncestors(get().nodes, nextNode.id, get().expandedIds) : get().expandedIds;
      if (nextExpanded !== get().expandedIds) saveExpandedIds(nextExpanded);
      set({
        openTabIds: nextTabs,
        activeNodeId: nextId,
        activeTab: nextSection,
        expandedIds: nextExpanded,
        homeVisible: nextId === null,
      });
    } else {
      set({ openTabIds: nextTabs });
    }
  },

  closeOtherTabs: (keepId) => {
    const wk = get().workspaceKey;
    const pinnedSet = new Set(get().pinnedTabIds);
    const nextTabs = get().openTabIds.filter((tid) => tid === keepId || pinnedSet.has(tid));
    setScopedOpenTabs(wk, nextTabs);
    const nextActive = nextTabs.includes(keepId) ? keepId : nextTabs[0] ?? null;
    setScopedLastActive(wk, nextActive);
    set({
      openTabIds: nextTabs,
      activeNodeId: nextActive,
      homeVisible: nextTabs.length === 0,
    });
  },

  closeAllTabs: () => {
    const wk = get().workspaceKey;
    const pinnedSet = new Set(get().pinnedTabIds);
    const nextTabs = get().openTabIds.filter((tid) => pinnedSet.has(tid));
    const nextActive = nextTabs[0] ?? null;
    setScopedOpenTabs(wk, nextTabs);
    setScopedLastActive(wk, nextActive);
    set({
      openTabIds: nextTabs,
      activeNodeId: nextActive,
      homeVisible: nextActive === null,
      splitNodeId: null,
    });
  },

  closeLeftTabs: (targetId) => {
    const wk = get().workspaceKey;
    const tabs = get().openTabIds;
    const idx = tabs.indexOf(targetId);
    if (idx <= 0) return;
    const pinnedSet = new Set(get().pinnedTabIds);
    const nextTabs = tabs.filter((tid, i) => i >= idx || pinnedSet.has(tid));
    const curActive = get().activeNodeId;
    const nextActive = curActive && nextTabs.includes(curActive) ? curActive : targetId;
    setScopedOpenTabs(wk, nextTabs);
    setScopedLastActive(wk, nextActive);
    set({
      openTabIds: nextTabs,
      activeNodeId: nextActive,
      homeVisible: nextTabs.length === 0,
    });
  },

  closeRightTabs: (targetId) => {
    const wk = get().workspaceKey;
    const tabs = get().openTabIds;
    const idx = tabs.indexOf(targetId);
    if (idx < 0 || idx >= tabs.length - 1) return;
    const pinnedSet = new Set(get().pinnedTabIds);
    const nextTabs = tabs.filter((tid, i) => i <= idx || pinnedSet.has(tid));
    const curActive = get().activeNodeId;
    const nextActive = curActive && nextTabs.includes(curActive) ? curActive : targetId;
    setScopedOpenTabs(wk, nextTabs);
    setScopedLastActive(wk, nextActive);
    set({
      openTabIds: nextTabs,
      activeNodeId: nextActive,
      homeVisible: nextTabs.length === 0,
    });
  },

  registerLocalOpenedFile: (entry) => {
    const id = `local:${entry.localPath}`;
    const existingList = get().localOpenedFiles;
    const existingIdx = existingList.findIndex((x) => x.localPath.toLowerCase() === entry.localPath.toLowerCase());
    if (existingIdx >= 0) {
      // 已在列表中时保持原打开时间与显示顺序，不因点击激活而移动位置
      const prev = existingList[existingIdx];
      const updated: LocalOpenedFileEntry = {
        ...prev,
        fileName: entry.fileName,
        ext: entry.ext,
        kind: entry.kind,
      };
      if (prev.fileName !== updated.fileName || prev.ext !== updated.ext || prev.kind !== updated.kind) {
        const nextList = [...existingList];
        nextList[existingIdx] = updated;
        saveLocalOpenedFiles(nextList);
        set({ localOpenedFiles: nextList });
      }
      return updated;
    }

    const full: LocalOpenedFileEntry = {
      ...entry,
      id,
      openedAt: new Date().toISOString(),
    };
    const nextList = sortLocalOpenedFilesByTime([...existingList, full]);
    saveLocalOpenedFiles(nextList);
    set({ localOpenedFiles: nextList });
    return full;
  },

  removeLocalOpenedFile: (localPath) => {
    const targetId = `local:${localPath}`;
    const nextList = get().localOpenedFiles.filter((x) => x.localPath.toLowerCase() !== localPath.toLowerCase());
    saveLocalOpenedFiles(nextList);
    set({ localOpenedFiles: nextList });
    if (get().openTabIds.includes(targetId)) {
      get().closeTab(targetId);
    }
  },

  renameLocalPathRefs: (oldPath, newPath, isDir, newName, newExt) => {
    const wk = get().workspaceKey;
    const normOld = oldPath.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
    const normNewBase = newPath.replace(/[\\/]+$/, '');
    const sep = newPath.includes('\\') && !newPath.includes('/') ? '\\' : '/';

    const remapLocalPath = (p: string): string => {
      const normP = p.replace(/[\\/]+$/, '').replace(/\\/g, '/');
      const normPLower = normP.toLowerCase();
      if (normPLower === normOld) return newPath;
      if (isDir && normPLower.startsWith(`${normOld}/`)) {
        const suffix = normP.slice(normOld.length + 1);
        const joinedSuffix = sep === '\\' ? suffix.replace(/\//g, '\\') : suffix;
        return `${normNewBase}${sep}${joinedSuffix}`;
      }
      return p;
    };

    const remapTabId = (tid: string): string => {
      if (!tid.startsWith('local:')) return tid;
      const raw = tid.slice('local:'.length);
      const mapped = remapLocalPath(raw);
      return mapped === raw ? tid : `local:${mapped}`;
    };

    const dedupe = (ids: string[]): string[] => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const id of ids) {
        if (!seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
      return out;
    };

    const prevTabs = get().openTabIds;
    const nextTabs = dedupe(prevTabs.map(remapTabId));
    const prevPinned = get().pinnedTabIds;
    const nextPinned = dedupe(prevPinned.map(remapTabId));
    const prevActive = get().activeNodeId;
    const nextActive = prevActive ? remapTabId(prevActive) : null;

    const prevOpened = get().localOpenedFiles;
    let openedChanged = false;
    const nextOpened = prevOpened.map((item) => {
      const mapped = remapLocalPath(item.localPath);
      if (mapped === item.localPath) return item;
      openedChanged = true;
      const isDirect = item.localPath.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase() === normOld;
      return {
        ...item,
        id: `local:${mapped}`,
        localPath: mapped,
        fileName: isDirect && newName ? newName : item.fileName,
        ext: isDirect && typeof newExt === 'string' ? newExt : item.ext,
      };
    });

    const tabsChanged =
      nextTabs.length !== prevTabs.length || nextTabs.some((t, i) => t !== prevTabs[i]);
    const pinnedChanged =
      nextPinned.length !== prevPinned.length || nextPinned.some((t, i) => t !== prevPinned[i]);
    const activeChanged = nextActive !== prevActive;

    if (tabsChanged) setScopedOpenTabs(wk, nextTabs);
    if (pinnedChanged) setScopedPinnedTabs(wk, nextPinned);
    if (activeChanged) setScopedLastActive(wk, nextActive);
    if (openedChanged) saveLocalOpenedFiles(nextOpened);

    if (tabsChanged || pinnedChanged || activeChanged || openedChanged) {
      set({
        ...(tabsChanged ? { openTabIds: nextTabs } : {}),
        ...(pinnedChanged ? { pinnedTabIds: nextPinned } : {}),
        ...(activeChanged ? { activeNodeId: nextActive } : {}),
        ...(openedChanged ? { localOpenedFiles: nextOpened } : {}),
      });
    }
  },

  clearLocalOpenedFiles: () => {
    const wk = get().workspaceKey;
    saveLocalOpenedFiles([]);
    const nextTabs = get().openTabIds.filter((tid) => !tid.startsWith('local:'));
    const curActive = get().activeNodeId;
    const nextActive = curActive && curActive.startsWith('local:') ? nextTabs[nextTabs.length - 1] ?? null : curActive;
    setScopedOpenTabs(wk, nextTabs);
    setScopedLastActive(wk, nextActive);
    set({
      localOpenedFiles: [],
      openTabIds: nextTabs,
      activeNodeId: nextActive,
      homeVisible: nextActive === null,
    });
  },

  togglePinTab: (id) => {
    const wk = get().workspaceKey;
    const curPinned = get().pinnedTabIds;
    const isPinned = curPinned.includes(id);
    const nextPinned = isPinned ? curPinned.filter((x) => x !== id) : [...curPinned, id];
    const pinnedSet = new Set(nextPinned);
    const curTabs = get().openTabIds;
    const sortedTabs = [
      ...curTabs.filter((t) => pinnedSet.has(t)),
      ...curTabs.filter((t) => !pinnedSet.has(t)),
    ];
    setScopedPinnedTabs(wk, nextPinned);
    setScopedOpenTabs(wk, sortedTabs);
    set({ pinnedTabIds: nextPinned, openTabIds: sortedTabs });
  },

  reorderTabs: (fromId, toId) => {
    if (fromId === toId) return;
    const wk = get().workspaceKey;
    const tabs = [...get().openTabIds];
    const fromIdx = tabs.indexOf(fromId);
    const toIdx = tabs.indexOf(toId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = tabs.splice(fromIdx, 1);
    tabs.splice(toIdx, 0, moved);
    const pinnedSet = new Set(get().pinnedTabIds);
    const ordered = [...tabs.filter((t) => pinnedSet.has(t)), ...tabs.filter((t) => !pinnedSet.has(t))];
    setScopedOpenTabs(wk, ordered);
    set({ openTabIds: ordered });
  },

  setSplitNodeId: (id) => {
    set({ splitNodeId: id });
  },

  locateNodeInTree: (id) => {
    const target = get().nodes.find((n) => n.id === id);
    if (!target) return;
    const section: WorkspaceSection = target.section === 'docs' ? 'docs' : 'notes';
    localStorage.setItem(ACTIVE_TAB_KEY, section);
    set((s) => {
      const nextExpanded = expandAncestors(s.nodes, id, s.expandedIds);
      if (target.nodeType === 'folder') nextExpanded[target.id] = true;
      saveExpandedIds(nextExpanded);
      return {
        activeTab: section,
        expandedIds: nextExpanded,
        sidebarOpen: true,
        mobileDrawerOpen: true,
        locateNodeId: id,
      };
    });
  },

  clearLocateNode: () => set({ locateNodeId: null }),
  setLocalMdConflict: (conflict) =>
    set((s) => ({ localMdConflicts: { ...s.localMdConflicts, [conflict.nodeId]: conflict } })),
  clearLocalMdConflict: (nodeId) =>
    set((s) => {
      if (!(nodeId in s.localMdConflicts)) return s;
      const next = { ...s.localMdConflicts };
      delete next[nodeId];
      return { localMdConflicts: next };
    }),

  toggleExpand: (id) =>
    set((s) => {
      const next = { ...s.expandedIds, [id]: !s.expandedIds[id] };
      saveExpandedIds(next);
      return { expandedIds: next };
    }),

  setAllExpanded: (expanded, section) =>
    set((s) => {
      const next = { ...s.expandedIds };
      for (const n of s.nodes) {
        if (!section || n.section === section) {
          if (expanded) next[n.id] = true;
          else delete next[n.id];
        }
      }
      saveExpandedIds(next);
      return { expandedIds: next };
    }),

  setTheme: (theme) => {
    localStorage.setItem('yunshu_theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
    set({ theme });
  },

  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setMobileDrawerOpen: (mobileDrawerOpen) => set({ mobileDrawerOpen }),
  setSearchOpen: (searchOpen) => set({ searchOpen }),
  setTrashOpen: (trashOpen) => set({ trashOpen }),
  setSyncDrawerOpen: (syncDrawerOpen) => set({ syncDrawerOpen }),
  setInboxOpen: (inboxOpen) => set({ inboxOpen }),
  setOfficeSyncState: (nodeId, state) =>
    set((s) => ({ officeSyncMap: { ...s.officeSyncMap, [nodeId]: state } })),
  markSyncedNow: () =>
    set({
      lastSyncedAt: new Date().toISOString(),
      lastWriteConfirmedAt: new Date().toISOString(),
      syncError: null,
    }),
}));
