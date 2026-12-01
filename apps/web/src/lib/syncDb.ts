import type { NodeMeta, NodeType, RecentEntry, UserProfile, WorkspaceSection } from '@yunshu/shared';

const DB_NAME = 'yunshu_sync_v1';
const DB_VERSION = 1;

export type SyncOpStatus = 'pending' | 'sending' | 'failed' | 'conflict' | 'blocked';
export type SyncOpType = 'create' | 'update' | 'move' | 'delete';

export interface DurableDraft {
  workspaceKey: string;
  nodeId: string;
  title: string;
  contentHtml: string;
  plainText: string;
  draftGen: number;
  ackedGen: number;
  baseRevision?: number;
  updatedAt: string;
}

export interface DurableOperation {
  workspaceKey: string;
  opId: string;
  seq: number;
  type: SyncOpType;
  nodeId: string;
  nodeTitle: string;
  dependsOnTempId?: string | null;
  status: SyncOpStatus;
  attempts: number;
  nextRetryAt: number;
  lastError?: string;
  errorCode?: string;
  serverRevision?: number;
  draftGen?: number;
  baseRevision?: number;
  createdAt: number;
  updatedAt: number;
  payload: {
    parentId?: string | null;
    newParentId?: string | null;
    title?: string;
    nodeType?: NodeType;
    section?: WorkspaceSection;
    contentHtml?: string;
    plainText?: string;
    isPinned?: boolean;
    saveVersion?: 'auto' | 'manual';
  };
}

export interface IdMappingRecord {
  workspaceKey: string;
  tempId: string;
  realId: string;
  mappedAt: number;
}

export interface WorkspaceMetaRecord {
  workspaceKey: string;
  apiBase: string;
  instanceId: string;
  user: UserProfile;
  capabilities: string[];
  nodes: NodeMeta[];
  lastVerifiedAt: number;
  lastWriteConfirmedAt: number | null;
}

export interface RecentRecord {
  workspaceKey: string;
  nodeId: string;
  openedAt: string;
}

export interface LegacyOfflineSnapshot {
  hasLegacyData: boolean;
  pendingOpsCount: number;
  noteCount: number;
  rawPendingOps: unknown[];
  notes: Array<{ nodeId: string; title: string; contentHtml: string; plainText: string; updatedAt: string }>;
}

const LAST_WORKSPACE_KEY = 'yunshu_last_verified_workspace_key';

export function buildWorkspaceKey(apiBase: string, instanceId: string, userId: string): string {
  const normalizedBase = (apiBase || (typeof location !== 'undefined' ? location.origin : '')).replace(/\/+$/, '');
  return `${normalizedBase}::${instanceId}::${userId}`;
}

export function getLastVerifiedWorkspaceKey(): string | null {
  try {
    return localStorage.getItem(LAST_WORKSPACE_KEY);
  } catch {
    return null;
  }
}

export function setLastVerifiedWorkspaceKey(key: string | null): void {
  try {
    if (key) localStorage.setItem(LAST_WORKSPACE_KEY, key);
    else localStorage.removeItem(LAST_WORKSPACE_KEY);
  } catch {
    /* ignore */
  }
}

export function makeDurableOpId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openSyncDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境不支持 IndexedDB 本地存储'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('drafts')) {
        const s = db.createObjectStore('drafts', { keyPath: ['workspaceKey', 'nodeId'] });
        s.createIndex('byWorkspace', 'workspaceKey', { unique: false });
      }
      if (!db.objectStoreNames.contains('operations')) {
        const s = db.createObjectStore('operations', { keyPath: ['workspaceKey', 'opId'] });
        s.createIndex('byWorkspace', 'workspaceKey', { unique: false });
      }
      if (!db.objectStoreNames.contains('idMappings')) {
        const s = db.createObjectStore('idMappings', { keyPath: ['workspaceKey', 'tempId'] });
        s.createIndex('byWorkspace', 'workspaceKey', { unique: false });
      }
      if (!db.objectStoreNames.contains('workspaceMeta')) {
        db.createObjectStore('workspaceMeta', { keyPath: 'workspaceKey' });
      }
      if (!db.objectStoreNames.contains('recents')) {
        const s = db.createObjectStore('recents', { keyPath: ['workspaceKey', 'nodeId'] });
        s.createIndex('byWorkspace', 'workspaceKey', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('打开本地数据库失败'));
    };
  });
  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('本地存储写入失败'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('本地存储事务被中止（可能空间不足）'));
    tx.onerror = () => reject(tx.error ?? new Error('本地存储事务失败'));
  });
}

export async function saveWorkspaceMeta(record: WorkspaceMetaRecord): Promise<void> {
  const db = await openSyncDb();
  const tx = db.transaction('workspaceMeta', 'readwrite');
  tx.objectStore('workspaceMeta').put(record);
  await txDone(tx);
}

export async function loadWorkspaceMeta(workspaceKey: string): Promise<WorkspaceMetaRecord | null> {
  const db = await openSyncDb();
  const tx = db.transaction('workspaceMeta', 'readonly');
  const res = await reqToPromise(tx.objectStore('workspaceMeta').get(workspaceKey));
  return (res as WorkspaceMetaRecord | undefined) ?? null;
}

export async function loadDraft(workspaceKey: string, nodeId: string): Promise<DurableDraft | null> {
  const db = await openSyncDb();
  const tx = db.transaction('drafts', 'readonly');
  const res = await reqToPromise(tx.objectStore('drafts').get([workspaceKey, nodeId]));
  return (res as DurableDraft | undefined) ?? null;
}

export async function saveDraftClean(
  workspaceKey: string,
  nodeId: string,
  input: { title: string; contentHtml: string; plainText: string; baseRevision?: number }
): Promise<DurableDraft> {
  const db = await openSyncDb();
  const tx = db.transaction('drafts', 'readwrite');
  const store = tx.objectStore('drafts');
  const prev = (await reqToPromise(store.get([workspaceKey, nodeId]))) as DurableDraft | undefined;
  const nextGen = prev ? Math.max(prev.draftGen, prev.ackedGen) : 0;
  const record: DurableDraft = {
    workspaceKey,
    nodeId,
    title: input.title,
    contentHtml: input.contentHtml,
    plainText: input.plainText,
    draftGen: nextGen,
    ackedGen: nextGen,
    baseRevision: input.baseRevision ?? prev?.baseRevision,
    updatedAt: new Date().toISOString(),
  };
  store.put(record);
  await txDone(tx);
  return record;
}

/**
 * 同一事务原子写入：更新本地草稿 + 合并或入队待同步 update 操作。
 * 规则：仅未发出（status === 'pending'）的同节点连续编辑可合并；已发出（sending）的保持不变。
 */
export async function saveDraftAndEnqueueUpdate(
  workspaceKey: string,
  input: {
    nodeId: string;
    title: string;
    contentHtml: string;
    plainText: string;
    baseRevision?: number;
    saveVersion?: 'auto' | 'manual';
  }
): Promise<{ draft: DurableDraft; op: DurableOperation }> {
  const db = await openSyncDb();
  const tx = db.transaction(['drafts', 'operations'], 'readwrite');
  const draftStore = tx.objectStore('drafts');
  const opStore = tx.objectStore('operations');

  const prevDraft = (await reqToPromise(draftStore.get([workspaceKey, input.nodeId]))) as DurableDraft | undefined;
  const nextGen = (prevDraft?.draftGen ?? 0) + 1;
  const nowIso = new Date().toISOString();

  // 绝不允许编辑器残留的旧 baseRevision 把 IndexedDB 中已 ACK 推进的版本号倒退回旧值
  const resolvedBaseRevision =
    prevDraft?.baseRevision !== undefined && input.baseRevision !== undefined
      ? Math.max(prevDraft.baseRevision, input.baseRevision)
      : (prevDraft?.baseRevision ?? input.baseRevision);

  const draft: DurableDraft = {
    workspaceKey,
    nodeId: input.nodeId,
    title: input.title,
    contentHtml: input.contentHtml,
    plainText: input.plainText,
    draftGen: nextGen,
    ackedGen: prevDraft?.ackedGen ?? 0,
    baseRevision: resolvedBaseRevision,
    updatedAt: nowIso,
  };
  draftStore.put(draft);

  const allOps = (await reqToPromise(opStore.index('byWorkspace').getAll(workspaceKey))) as DurableOperation[];
  allOps.sort((a, b) => a.seq - b.seq);

  // 若该节点存在尚未发出的 create 操作，直接合并正文/标题到该 create（仅当 create 仍为 pending）
  const pendingCreate = allOps.find(
    (o) => o.type === 'create' && o.nodeId === input.nodeId && o.status === 'pending'
  );
  if (pendingCreate) {
    pendingCreate.nodeTitle = input.title;
    pendingCreate.payload = {
      ...pendingCreate.payload,
      title: input.title,
      contentHtml: input.contentHtml,
      plainText: input.plainText,
    };
    pendingCreate.draftGen = nextGen;
    pendingCreate.updatedAt = Date.now();
    opStore.put(pendingCreate);
    await txDone(tx);
    return { draft, op: pendingCreate };
  }

  // 若该节点已有冲突中的 update，原地更新其本地载荷与草稿代次，避免在冲突后堆积重复 pending 导致循环同步
  const existingConflict = [...allOps]
    .reverse()
    .find((o) => o.type === 'update' && o.nodeId === input.nodeId && o.status === 'conflict');
  if (existingConflict) {
    existingConflict.nodeTitle = input.title;
    existingConflict.payload = {
      ...existingConflict.payload,
      title: input.title,
      contentHtml: input.contentHtml,
      plainText: input.plainText,
      saveVersion: input.saveVersion ?? existingConflict.payload.saveVersion ?? 'auto',
    };
    existingConflict.draftGen = nextGen;
    existingConflict.updatedAt = Date.now();
    opStore.put(existingConflict);
    await txDone(tx);
    return { draft, op: existingConflict };
  }

  // 合并同节点最后一条尚未发出的 update（绝不改动 sending 态）
  const mergeable = [...allOps]
    .reverse()
    .find((o) => o.type === 'update' && o.nodeId === input.nodeId && o.status === 'pending');

  if (mergeable) {
    mergeable.nodeTitle = input.title;
    mergeable.payload = {
      ...mergeable.payload,
      title: input.title,
      contentHtml: input.contentHtml,
      plainText: input.plainText,
      saveVersion: input.saveVersion ?? mergeable.payload.saveVersion ?? 'auto',
    };
    mergeable.draftGen = nextGen;
    if (draft.baseRevision !== undefined) {
      mergeable.baseRevision =
        mergeable.baseRevision !== undefined
          ? Math.max(mergeable.baseRevision, draft.baseRevision)
          : draft.baseRevision;
    }
    mergeable.updatedAt = Date.now();
    opStore.put(mergeable);
    await txDone(tx);
    return { draft, op: mergeable };
  }

  const maxSeq = allOps.reduce((m, o) => Math.max(m, o.seq), 0);
  const op: DurableOperation = {
    workspaceKey,
    opId: makeDurableOpId(),
    seq: maxSeq + 1,
    type: 'update',
    nodeId: input.nodeId,
    nodeTitle: input.title,
    status: 'pending',
    attempts: 0,
    nextRetryAt: 0,
    draftGen: nextGen,
    baseRevision: draft.baseRevision,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    payload: {
      title: input.title,
      contentHtml: input.contentHtml,
      plainText: input.plainText,
      saveVersion: input.saveVersion ?? 'auto',
    },
  };
  opStore.put(op);
  await txDone(tx);
  return { draft, op };
}

export async function enqueueDurableOperation(
  workspaceKey: string,
  opInput: Omit<DurableOperation, 'workspaceKey' | 'opId' | 'seq' | 'status' | 'attempts' | 'nextRetryAt' | 'createdAt' | 'updatedAt'> & {
    opId?: string;
  }
): Promise<DurableOperation> {
  const db = await openSyncDb();
  const tx = db.transaction('operations', 'readwrite');
  const store = tx.objectStore('operations');
  const allOps = (await reqToPromise(store.index('byWorkspace').getAll(workspaceKey))) as DurableOperation[];
  const maxSeq = allOps.reduce((m, o) => Math.max(m, o.seq), 0);
  const now = Date.now();
  const op: DurableOperation = {
    workspaceKey,
    opId: opInput.opId ?? makeDurableOpId(),
    seq: maxSeq + 1,
    type: opInput.type,
    nodeId: opInput.nodeId,
    nodeTitle: opInput.nodeTitle,
    dependsOnTempId: opInput.dependsOnTempId ?? null,
    status: 'pending',
    attempts: 0,
    nextRetryAt: 0,
    draftGen: opInput.draftGen,
    baseRevision: opInput.baseRevision,
    createdAt: now,
    updatedAt: now,
    payload: opInput.payload,
  };
  store.put(op);
  await txDone(tx);
  return op;
}

export async function listDurableOperations(workspaceKey: string): Promise<DurableOperation[]> {
  const db = await openSyncDb();
  const tx = db.transaction('operations', 'readonly');
  const all = (await reqToPromise(tx.objectStore('operations').index('byWorkspace').getAll(workspaceKey))) as DurableOperation[];
  return all.sort((a, b) => a.seq - b.seq);
}

export async function updateDurableOperation(op: DurableOperation): Promise<void> {
  const db = await openSyncDb();
  const tx = db.transaction('operations', 'readwrite');
  tx.objectStore('operations').put({ ...op, updatedAt: Date.now() });
  await txDone(tx);
}

export async function deleteDurableOperation(workspaceKey: string, opId: string): Promise<void> {
  const db = await openSyncDb();
  const tx = db.transaction('operations', 'readwrite');
  tx.objectStore('operations').delete([workspaceKey, opId]);
  await txDone(tx);
}

export async function clearNodeOperations(workspaceKey: string, nodeId: string): Promise<void> {
  const db = await openSyncDb();
  const tx = db.transaction('operations', 'readwrite');
  const store = tx.objectStore('operations');
  const all = (await reqToPromise(store.index('byWorkspace').getAll(workspaceKey))) as DurableOperation[];
  for (const op of all) {
    if (op.nodeId === nodeId) {
      store.delete([workspaceKey, op.opId]);
    }
  }
  await txDone(tx);
}

/**
 * 逐条原子 ACK：
 * - 从待处理队列删除这一条（绝不覆盖后来新入队的项）；
 * - 若为 create，保存 tempId -> realId 映射、迁移草稿与最近记录、重写后续待发操作的依赖 ID；
 * - 若返回了最新 noteRevision，仅推进该节点后继待发操作的基线与草稿确认代次（旧 ACK 不覆盖更新的草稿）。
 */
export async function ackDurableOperation(
  workspaceKey: string,
  op: DurableOperation,
  receipt: { realNodeId?: string; noteRevision?: number }
): Promise<{ mappedFrom?: string; mappedTo?: string }> {
  const db = await openSyncDb();
  const tx = db.transaction(['operations', 'drafts', 'idMappings', 'recents'], 'readwrite');
  const opStore = tx.objectStore('operations');
  const draftStore = tx.objectStore('drafts');
  const mapStore = tx.objectStore('idMappings');
  const recentStore = tx.objectStore('recents');

  // 1. 删除已确认的这一条
  opStore.delete([workspaceKey, op.opId]);

  let mappedFrom: string | undefined;
  let mappedTo: string | undefined;

  // 2. 若是临时节点创建成功，建立映射并迁移草稿、最近记录与后继依赖
  if (op.type === 'create' && receipt.realNodeId && receipt.realNodeId !== op.nodeId) {
    mappedFrom = op.nodeId;
    mappedTo = receipt.realNodeId;
    mapStore.put({
      workspaceKey,
      tempId: op.nodeId,
      realId: receipt.realNodeId,
      mappedAt: Date.now(),
    } satisfies IdMappingRecord);

    const oldDraft = (await reqToPromise(draftStore.get([workspaceKey, op.nodeId]))) as DurableDraft | undefined;
    if (oldDraft) {
      draftStore.delete([workspaceKey, op.nodeId]);
      draftStore.put({
        ...oldDraft,
        nodeId: receipt.realNodeId,
        ackedGen: Math.max(oldDraft.ackedGen, op.draftGen ?? oldDraft.ackedGen),
        baseRevision: receipt.noteRevision ?? oldDraft.baseRevision,
      });
    }

    const oldRecent = (await reqToPromise(recentStore.get([workspaceKey, op.nodeId]))) as RecentRecord | undefined;
    if (oldRecent) {
      recentStore.delete([workspaceKey, op.nodeId]);
      const targetRecent = (await reqToPromise(recentStore.get([workspaceKey, receipt.realNodeId]))) as RecentRecord | undefined;
      const latestOpened =
        targetRecent && targetRecent.openedAt > oldRecent.openedAt ? targetRecent.openedAt : oldRecent.openedAt;
      recentStore.put({
        workspaceKey,
        nodeId: receipt.realNodeId,
        openedAt: latestOpened,
      } satisfies RecentRecord);
    }

    // 重写后续待处理操作中对 tempId 的引用
    const remaining = (await reqToPromise(opStore.index('byWorkspace').getAll(workspaceKey))) as DurableOperation[];
    for (const nextOp of remaining) {
      let changed = false;
      if (nextOp.nodeId === op.nodeId) {
        nextOp.nodeId = receipt.realNodeId;
        if (receipt.noteRevision !== undefined) nextOp.baseRevision = receipt.noteRevision;
        changed = true;
      }
      if (nextOp.dependsOnTempId === op.nodeId) {
        nextOp.dependsOnTempId = null;
        changed = true;
      }
      if (nextOp.payload.parentId === op.nodeId) {
        nextOp.payload = { ...nextOp.payload, parentId: receipt.realNodeId };
        changed = true;
      }
      if (nextOp.payload.newParentId === op.nodeId) {
        nextOp.payload = { ...nextOp.payload, newParentId: receipt.realNodeId };
        changed = true;
      }
      if (changed) opStore.put(nextOp);
    }
  } else {
    // 3. 普通 update ACK：仅推进 ackedGen 和同节点后继待发操作的 baseRevision
    const targetId = receipt.realNodeId ?? op.nodeId;
    const draft = (await reqToPromise(draftStore.get([workspaceKey, targetId]))) as DurableDraft | undefined;
    if (draft) {
      draft.ackedGen = Math.max(draft.ackedGen, op.draftGen ?? 0);
      if (receipt.noteRevision !== undefined) {
        draft.baseRevision = receipt.noteRevision;
      }
      draftStore.put(draft);
    }
    if (receipt.noteRevision !== undefined) {
      const remaining = (await reqToPromise(opStore.index('byWorkspace').getAll(workspaceKey))) as DurableOperation[];
      for (const nextOp of remaining) {
        if (nextOp.nodeId === targetId && nextOp.type === 'update' && nextOp.status === 'pending') {
          nextOp.baseRevision = receipt.noteRevision;
          opStore.put(nextOp);
        }
      }
    }
  }

  await txDone(tx);
  return { mappedFrom, mappedTo };
}

export async function resetSendingOpsOnStartup(workspaceKey: string): Promise<void> {
  const ops = await listDurableOperations(workspaceKey);
  const sending = ops.filter((o) => o.status === 'sending');
  if (sending.length === 0) return;
  const db = await openSyncDb();
  const tx = db.transaction('operations', 'readwrite');
  const store = tx.objectStore('operations');
  for (const op of sending) {
    store.put({ ...op, status: 'pending', nextRetryAt: 0, updatedAt: Date.now() });
  }
  await txDone(tx);
}

// ---------------- 最近打开（按 workspaceKey 本机保存最近 30 条） ----------------

export async function recordRecentOpen(workspaceKey: string, nodeId: string): Promise<RecentEntry[]> {
  const db = await openSyncDb();
  const tx = db.transaction('recents', 'readwrite');
  const store = tx.objectStore('recents');
  store.put({
    workspaceKey,
    nodeId,
    openedAt: new Date().toISOString(),
  } satisfies RecentRecord);

  const all = (await reqToPromise(store.index('byWorkspace').getAll(workspaceKey))) as RecentRecord[];
  all.sort((a, b) => (a.openedAt < b.openedAt ? 1 : -1));
  if (all.length > 30) {
    for (const stale of all.slice(30)) {
      store.delete([workspaceKey, stale.nodeId]);
    }
  }
  await txDone(tx);
  return all.slice(0, 30).map((r) => ({ nodeId: r.nodeId, openedAt: r.openedAt }));
}

export async function listRecentOpens(workspaceKey: string): Promise<RecentEntry[]> {
  const db = await openSyncDb();
  const tx = db.transaction('recents', 'readonly');
  const all = (await reqToPromise(tx.objectStore('recents').index('byWorkspace').getAll(workspaceKey))) as RecentRecord[];
  all.sort((a, b) => (a.openedAt < b.openedAt ? 1 : -1));
  return all.slice(0, 30).map((r) => ({ nodeId: r.nodeId, openedAt: r.openedAt }));
}

export async function pruneInvalidRecents(workspaceKey: string, validNodeIds: Set<string>): Promise<RecentEntry[]> {
  const db = await openSyncDb();
  const tx = db.transaction('recents', 'readwrite');
  const store = tx.objectStore('recents');
  const all = (await reqToPromise(store.index('byWorkspace').getAll(workspaceKey))) as RecentRecord[];
  const kept: RecentRecord[] = [];
  for (const r of all) {
    if (validNodeIds.has(r.nodeId)) kept.push(r);
    else store.delete([workspaceKey, r.nodeId]);
  }
  await txDone(tx);
  kept.sort((a, b) => (a.openedAt < b.openedAt ? 1 : -1));
  return kept.slice(0, 30).map((r) => ({ nodeId: r.nodeId, openedAt: r.openedAt }));
}

// ---------------- 旧版 localStorage 全局离线数据受控检测与导出 ----------------

export function inspectLegacyLocalStorageOfflineData(): LegacyOfflineSnapshot {
  const empty: LegacyOfflineSnapshot = {
    hasLegacyData: false,
    pendingOpsCount: 0,
    noteCount: 0,
    rawPendingOps: [],
    notes: [],
  };
  try {
    const rawOpsStr = localStorage.getItem('yunshu_offline_pending_ops');
    const rawPendingOps = rawOpsStr ? (JSON.parse(rawOpsStr) as unknown[]) : [];
    const notes: LegacyOfflineSnapshot['notes'] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith('yunshu_offline_note_')) {
        const val = localStorage.getItem(k);
        if (!val) continue;
        try {
          const parsed = JSON.parse(val) as {
            title?: string;
            contentHtml?: string;
            plainText?: string;
            updatedAt?: string;
          };
          notes.push({
            nodeId: k.slice('yunshu_offline_note_'.length),
            title: parsed.title || '未命名旧离线草稿',
            contentHtml: parsed.contentHtml || '',
            plainText: parsed.plainText || '',
            updatedAt: parsed.updatedAt || '',
          });
        } catch {
          /* ignore malformed entry */
        }
      }
    }
    const pendingOpsCount = Array.isArray(rawPendingOps) ? rawPendingOps.length : 0;
    const hasLegacyData = pendingOpsCount > 0;
    return {
      hasLegacyData,
      pendingOpsCount,
      noteCount: notes.length,
      rawPendingOps: Array.isArray(rawPendingOps) ? rawPendingOps : [],
      notes,
    };
  } catch {
    return empty;
  }
}

export function clearLegacyLocalStorageOfflineData(): void {
  try {
    localStorage.removeItem('yunshu_offline_pending_ops');
    localStorage.removeItem('yunshu_offline_nodes');
    localStorage.removeItem('yunshu_offline_user');
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith('yunshu_offline_note_')) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}
