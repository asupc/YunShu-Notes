import { api, isTauriRuntime, tauriInvoke } from './api';
import { loadAppSettings } from './appSettings';
import { markdownToHtml, resolveMarkdownSource } from './markdown';
import { loadDraft, saveDraftClean } from './syncDb';

export interface LocalMarkdownLink {
  nodeId: string;
  localPath: string;
  lastSyncedHash: string;
  lastSyncedRevision?: number;
  lastSyncedAt: string;
}

export interface LocalMarkdownConflict {
  nodeId: string;
  localPath: string;
  kind: 'both_modified' | 'local_missing';
  noteText: string;
  localText: string;
  noteHash: string;
  localHash: string;
  detectedAt: string;
}

interface LocalMarkdownMeta {
  exists: boolean;
  size: number;
  sha256: string;
  text: string;
}

interface LocalMarkdownWriteResult {
  ok: boolean;
  sha256: string;
  size: number;
}

const STORAGE_PREFIX = 'yunshu_local_md_links_v1_';

function normalizeLf(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export async function sha256Text(text: string): Promise<string> {
  const normalized = normalizeLf(text);
  const bytes = new TextEncoder().encode(normalized);
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function readLinkMap(workspaceKey: string): Record<string, LocalMarkdownLink> {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${workspaceKey}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, LocalMarkdownLink>) : {};
  } catch {
    return {};
  }
}

export const LOCAL_MD_LINKS_CHANGED_EVENT = 'yunshu-local-md-links-changed';

function notifyLocalMdLinksChanged(workspaceKey?: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(LOCAL_MD_LINKS_CHANGED_EVENT));
  }
  if (workspaceKey) {
    void syncWatchedLocalMarkdownFiles(workspaceKey);
  }
}

const relativeAssetCache = new Map<
  string,
  { dataUrl: string; mimeType: string; fileName: string; resolvedPath: string }
>();

let lastWatchedSignature: string | null = null;

export async function syncWatchedLocalMarkdownFiles(
  workspaceKey: string | null | undefined,
  force = false
): Promise<void> {
  if (!isTauriRuntime() || !workspaceKey) return;
  const enabled = loadAppSettings().watchLocalFilesEnabled;
  const paths = enabled
    ? Array.from(new Set(listLocalMarkdownLinks(workspaceKey).map((l) => l.localPath))).sort()
    : [];
  const signature = `${enabled ? '1' : '0'}|${paths.join('\n')}`;
  if (!force && signature === lastWatchedSignature) {
    return;
  }
  try {
    await tauriInvoke<number>('watch_local_markdown_files', { paths });
    lastWatchedSignature = signature;
  } catch {
    /* 旧版客户端未包含监听命令时静默忽略 */
  }
}

export async function readLocalRelativeImage(
  mdPath: string,
  relPath: string
): Promise<{ dataUrl: string; mimeType: string; fileName: string; resolvedPath: string } | null> {
  if (!isTauriRuntime() || !mdPath || !relPath) return null;
  const cacheKey = `${mdPath}::${relPath}`;
  const cached = relativeAssetCache.get(cacheKey);
  if (cached) return cached;
  try {
    const res = await tauriInvoke<{ base64: string; mimeType: string; fileName: string; resolvedPath: string }>(
      'read_local_relative_asset',
      { mdPath, relPath }
    );
    const dataUrl = `data:${res.mimeType};base64,${res.base64}`;
    const entry = { dataUrl, mimeType: res.mimeType, fileName: res.fileName, resolvedPath: res.resolvedPath };
    relativeAssetCache.set(cacheKey, entry);
    return entry;
  } catch {
    return null;
  }
}

function writeLinkMap(workspaceKey: string, map: Record<string, LocalMarkdownLink>): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${workspaceKey}`, JSON.stringify(map));
  } catch {
    /* ignore */
  }
  notifyLocalMdLinksChanged(workspaceKey);
}

export async function revealLocalMarkdownInExplorer(localPath: string): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('仅桌面端支持打开本机文件所在目录');
  }
  await tauriInvoke<void>('reveal_local_file_in_explorer', { path: localPath });
}

export function listLocalMarkdownLinks(workspaceKey: string | null): LocalMarkdownLink[] {
  if (!workspaceKey) return [];
  return Object.values(readLinkMap(workspaceKey));
}

export function getLocalMarkdownLink(workspaceKey: string | null, nodeId: string): LocalMarkdownLink | null {
  if (!workspaceKey || !nodeId) return null;
  return readLinkMap(workspaceKey)[nodeId] ?? null;
}

export function findLocalMarkdownLinkByPath(workspaceKey: string | null, localPath: string): LocalMarkdownLink | null {
  if (!workspaceKey || !localPath) return null;
  const target = localPath.trim().toLowerCase();
  return listLocalMarkdownLinks(workspaceKey).find((l) => l.localPath.trim().toLowerCase() === target) ?? null;
}

export function saveLocalMarkdownLink(workspaceKey: string, link: LocalMarkdownLink): void {
  const map = readLinkMap(workspaceKey);
  map[link.nodeId] = link;
  writeLinkMap(workspaceKey, map);
}

export function removeLocalMarkdownLink(workspaceKey: string, nodeId: string): void {
  const map = readLinkMap(workspaceKey);
  if (nodeId in map) {
    delete map[nodeId];
    writeLinkMap(workspaceKey, map);
  }
}

/** 离线临时节点落地为真实 nodeId 时，迁移本地文件绑定 */
export function migrateLocalMarkdownLinkNodeId(workspaceKey: string, oldNodeId: string, newNodeId: string): void {
  if (!workspaceKey || oldNodeId === newNodeId) return;
  const map = readLinkMap(workspaceKey);
  const existing = map[oldNodeId];
  if (!existing) return;
  delete map[oldNodeId];
  map[newNodeId] = { ...existing, nodeId: newNodeId };
  writeLinkMap(workspaceKey, map);
}

export async function readLocalMarkdownDisk(path: string): Promise<LocalMarkdownMeta> {
  return tauriInvoke<LocalMarkdownMeta>('read_local_markdown_meta', { path });
}

export async function writeLocalMarkdownDisk(path: string, content: string): Promise<LocalMarkdownWriteResult> {
  return tauriInvoke<LocalMarkdownWriteResult>('write_local_markdown_file', { path, content });
}

export async function backupLocalMarkdownConflict(path: string): Promise<string> {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const suffix = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return tauriInvoke<string>('backup_local_markdown_conflict', { path, suffix });
}

export type PushNoteToLocalResult =
  | { status: 'no_link' }
  | { status: 'synced'; link: LocalMarkdownLink }
  | { status: 'conflict'; conflict: LocalMarkdownConflict };

/**
 * 场景 1：在 A 设备云树笔记中修改后，安全同步写回 A 设备本地 .md 文件。
 * 写入前先检查本地磁盘当前哈希：若外部软件（如 VS Code）也改过，则报冲突不覆盖。
 */
export async function pushNoteToLocalMarkdown(
  workspaceKey: string,
  nodeId: string,
  noteMarkdown: string,
  noteRevision?: number
): Promise<PushNoteToLocalResult> {
  if (!isTauriRuntime()) return { status: 'no_link' };
  const link = getLocalMarkdownLink(workspaceKey, nodeId);
  if (!link) return { status: 'no_link' };

  const normalizedNote = normalizeLf(noteMarkdown);
  const noteHash = await sha256Text(normalizedNote);
  const disk = await readLocalMarkdownDisk(link.localPath);

  if (!disk.exists) {
    return {
      status: 'conflict',
      conflict: {
        nodeId,
        localPath: link.localPath,
        kind: 'local_missing',
        noteText: normalizedNote,
        localText: '',
        noteHash,
        localHash: '',
        detectedAt: new Date().toISOString(),
      },
    };
  }

  // 两边内容已经完全一致，仅刷新基线
  if (disk.sha256 === noteHash) {
    const updated: LocalMarkdownLink = {
      ...link,
      lastSyncedHash: noteHash,
      lastSyncedRevision: noteRevision ?? link.lastSyncedRevision,
      lastSyncedAt: new Date().toISOString(),
    };
    saveLocalMarkdownLink(workspaceKey, updated);
    return { status: 'synced', link: updated };
  }

  // 磁盘自上次同步以来未被外部改动：安全写回
  if (disk.sha256 === link.lastSyncedHash) {
    const res = await writeLocalMarkdownDisk(link.localPath, normalizedNote);
    const updated: LocalMarkdownLink = {
      ...link,
      lastSyncedHash: res.sha256,
      lastSyncedRevision: noteRevision ?? link.lastSyncedRevision,
      lastSyncedAt: new Date().toISOString(),
    };
    saveLocalMarkdownLink(workspaceKey, updated);
    return { status: 'synced', link: updated };
  }

  // 本地磁盘也被外部修改且内容与笔记不同：触发三路冲突
  return {
    status: 'conflict',
    conflict: {
      nodeId,
      localPath: link.localPath,
      kind: 'both_modified',
      noteText: normalizedNote,
      localText: disk.text,
      noteHash,
      localHash: disk.sha256,
      detectedAt: new Date().toISOString(),
    },
  };
}

export type ReconcileLocalMarkdownResult =
  | { status: 'no_link' }
  | { status: 'in_sync'; link: LocalMarkdownLink }
  | { status: 'wrote_local'; link: LocalMarkdownLink }
  | { status: 'pull_from_local'; localText: string; localHash: string; link: LocalMarkdownLink }
  | { status: 'conflict'; conflict: LocalMarkdownConflict };

/**
 * 场景 2：三路双向同步（A 设备从远程同步后，对比云端笔记、本地磁盘文件、上次一致基线）：
 * - 仅远程改过 → 自动写入 A 设备本地 .md 文件
 * - 仅本地改过 → 返回 pull_from_local，由调用方更新云树笔记并同步上云
 * - 双方都改过或本地文件缺失 → 返回 conflict 交由用户选择解决方案
 */
export async function reconcileLinkedLocalMarkdown(
  workspaceKey: string,
  nodeId: string,
  noteMarkdown: string,
  noteRevision?: number
): Promise<ReconcileLocalMarkdownResult> {
  if (!isTauriRuntime()) return { status: 'no_link' };
  const link = getLocalMarkdownLink(workspaceKey, nodeId);
  if (!link) return { status: 'no_link' };

  const normalizedNote = normalizeLf(noteMarkdown);
  const noteHash = await sha256Text(normalizedNote);
  const disk = await readLocalMarkdownDisk(link.localPath);

  if (!disk.exists) {
    return {
      status: 'conflict',
      conflict: {
        nodeId,
        localPath: link.localPath,
        kind: 'local_missing',
        noteText: normalizedNote,
        localText: '',
        noteHash,
        localHash: '',
        detectedAt: new Date().toISOString(),
      },
    };
  }

  // 1. 两边内容相同
  if (noteHash === disk.sha256) {
    const updated: LocalMarkdownLink = {
      ...link,
      lastSyncedHash: noteHash,
      lastSyncedRevision: noteRevision ?? link.lastSyncedRevision,
      lastSyncedAt: new Date().toISOString(),
    };
    saveLocalMarkdownLink(workspaceKey, updated);
    return { status: 'in_sync', link: updated };
  }

  // 2. 仅远端/云树笔记修改，本地文件未动 → 自动写回 A 设备本地文件
  if (disk.sha256 === link.lastSyncedHash && noteHash !== link.lastSyncedHash) {
    const res = await writeLocalMarkdownDisk(link.localPath, normalizedNote);
    const updated: LocalMarkdownLink = {
      ...link,
      lastSyncedHash: res.sha256,
      lastSyncedRevision: noteRevision ?? link.lastSyncedRevision,
      lastSyncedAt: new Date().toISOString(),
    };
    saveLocalMarkdownLink(workspaceKey, updated);
    return { status: 'wrote_local', link: updated };
  }

  // 3. 仅 A 设备本地文件被外部修改，云端未动 → 拉入云树笔记并同步上云
  if (noteHash === link.lastSyncedHash && disk.sha256 !== link.lastSyncedHash) {
    const updated: LocalMarkdownLink = {
      ...link,
      lastSyncedHash: disk.sha256,
      lastSyncedRevision: noteRevision ?? link.lastSyncedRevision,
      lastSyncedAt: new Date().toISOString(),
    };
    saveLocalMarkdownLink(workspaceKey, updated);
    return { status: 'pull_from_local', localText: disk.text, localHash: disk.sha256, link: updated };
  }

  // 4. 两端均相对基线发生变更 → 真实冲突
  return {
    status: 'conflict',
    conflict: {
      nodeId,
      localPath: link.localPath,
      kind: 'both_modified',
      noteText: normalizedNote,
      localText: disk.text,
      noteHash,
      localHash: disk.sha256,
      detectedAt: new Date().toISOString(),
    },
  };
}

/** 强制以笔记内容覆盖本地文件（冲突解决选项 1） */
export async function forceWriteNoteToLocal(
  workspaceKey: string,
  nodeId: string,
  noteMarkdown: string,
  noteRevision?: number
): Promise<LocalMarkdownLink | null> {
  const link = getLocalMarkdownLink(workspaceKey, nodeId);
  if (!link) return null;
  const normalized = normalizeLf(noteMarkdown);
  const res = await writeLocalMarkdownDisk(link.localPath, normalized);
  const updated: LocalMarkdownLink = {
    ...link,
    lastSyncedHash: res.sha256,
    lastSyncedRevision: noteRevision ?? link.lastSyncedRevision,
    lastSyncedAt: new Date().toISOString(),
  };
  saveLocalMarkdownLink(workspaceKey, updated);
  return updated;
}

/**
 * 后台全量巡检（当 A 设备拉取远端树更新或手动同步后触发）：
 * 对所有已绑定本地 .md 的节点检查远端是否有新 revision，自动同步写回 A 设备本地文件，
 * 若遇冲突则返回冲突列表供 store/编辑器提示。
 */
export async function syncAllLinkedLocalMarkdownOnPull(
  workspaceKey: string,
  remoteNodes: Array<{ id: string; title: string; nodeType: string; noteRevision?: number }>,
  pendingNodeIds: Set<string>
): Promise<{
  wroteLocalCount: number;
  pulledToNoteCount: number;
  conflicts: LocalMarkdownConflict[];
}> {
  if (!isTauriRuntime() || !workspaceKey) {
    return { wroteLocalCount: 0, pulledToNoteCount: 0, conflicts: [] };
  }
  const links = listLocalMarkdownLinks(workspaceKey);
  if (links.length === 0) {
    return { wroteLocalCount: 0, pulledToNoteCount: 0, conflicts: [] };
  }

  const nodeById = new Map(remoteNodes.map((n) => [n.id, n]));
  let wroteLocalCount = 0;
  let pulledToNoteCount = 0;
  const conflicts: LocalMarkdownConflict[] = [];

  for (const link of links) {
    const node = nodeById.get(link.nodeId);
    if (!node || node.nodeType !== 'markdown') continue;
    // 该节点在云树侧有未同步队列时交由编辑器或队列本身处理
    if (pendingNodeIds.has(node.id)) continue;

    try {
      const disk = await readLocalMarkdownDisk(link.localPath);
      const revChanged =
        node.noteRevision !== undefined &&
        link.lastSyncedRevision !== undefined &&
        node.noteRevision !== link.lastSyncedRevision;
      const diskChanged = !disk.exists || disk.sha256 !== link.lastSyncedHash;

      // 云端 revision 和本地磁盘均无变化，零网络请求直接跳过
      if (!revChanged && !diskChanged && link.lastSyncedRevision !== undefined) {
        continue;
      }

      const detail = await api.getNode(node.id);
      const remoteMd = resolveMarkdownSource(detail.plainText, detail.contentHtml);
      const res = await reconcileLinkedLocalMarkdown(workspaceKey, node.id, remoteMd, detail.node.noteRevision);

      if (res.status === 'wrote_local') {
        wroteLocalCount += 1;
      } else if (res.status === 'pull_from_local') {
        await api.updateNode(node.id, {
          title: detail.node.title || node.title,
          contentHtml: markdownToHtml(res.localText),
          plainText: res.localText,
          saveVersion: 'auto',
          baseRevision: detail.node.noteRevision,
        });
        const refreshed = await api.getNode(node.id).catch(() => null);
        const nextRev = refreshed?.node.noteRevision ?? (detail.node.noteRevision ?? 0) + 1;
        await saveDraftClean(workspaceKey, node.id, {
          title: detail.node.title || node.title,
          contentHtml: markdownToHtml(res.localText),
          plainText: res.localText,
          baseRevision: nextRev,
        }).catch(() => {});
        saveLocalMarkdownLink(workspaceKey, {
          ...res.link,
          lastSyncedRevision: nextRev,
          lastSyncedAt: new Date().toISOString(),
        });
        pulledToNoteCount += 1;
      } else if (res.status === 'conflict') {
        conflicts.push(res.conflict);
      }
    } catch {
      /* 忽略单条瞬时异常，不影响其余文档同步 */
    }
  }

  return { wroteLocalCount, pulledToNoteCount, conflicts };
}

export type SyncSingleLocalFileResult =
  | { status: 'unchanged' }
  | { status: 'pulled_to_cloud'; nodeId: string; title: string; localText: string }
  | { status: 'saved_offline_draft'; nodeId: string; title: string }
  | { status: 'wrote_local'; nodeId: string; title: string }
  | { status: 'conflict'; nodeId: string; title: string; conflict: LocalMarkdownConflict };

const inFlightLocalNodeSyncs = new Set<string>();

/**
 * 监听到某个双向同步本地文件在外部被修改（非当前打开的编辑器节点）时，
 * 立即执行三路核对并自动同步到云端（离线或关闭自动同步时写入本机待同步队列）。
 */
export async function syncLinkedLocalFileFromDisk(
  workspaceKey: string,
  nodeId: string,
  opts: {
    fallbackTitle: string;
    isOffline: boolean;
    hasPendingOps: boolean;
    saveOfflineDraft: (input: {
      nodeId: string;
      title: string;
      contentHtml: string;
      plainText: string;
      baseRevision?: number;
      saveVersion: 'auto';
    }) => Promise<void>;
  }
): Promise<SyncSingleLocalFileResult> {
  if (!isTauriRuntime() || !workspaceKey || !nodeId) {
    return { status: 'unchanged' };
  }
  const lockKey = `${workspaceKey}::${nodeId}`;
  if (inFlightLocalNodeSyncs.has(lockKey)) {
    return { status: 'unchanged' };
  }
  inFlightLocalNodeSyncs.add(lockKey);
  try {
    const link = getLocalMarkdownLink(workspaceKey, nodeId);
    if (!link) return { status: 'unchanged' };

    const disk = await readLocalMarkdownDisk(link.localPath);
    if (disk.exists && disk.sha256 === link.lastSyncedHash) {
      return { status: 'unchanged' };
    }

    const autoSyncEnabled = loadAppSettings().autoSyncEnabled;

    // 离线、关闭自动同步或该节点已有未同步队列时：仅在本地存在草稿基线时才做三路核对，避免无草稿误判冲突
    if (opts.isOffline || opts.hasPendingOps || !autoSyncEnabled) {
      const draft = await loadDraft(workspaceKey, nodeId).catch(() => null);
      if (!draft) return { status: 'unchanged' };
      const baseMd = resolveMarkdownSource(draft.plainText, draft.contentHtml);
      const title = draft?.title || opts.fallbackTitle;
      const rec = await reconcileLinkedLocalMarkdown(workspaceKey, nodeId, baseMd, draft?.baseRevision ?? link.lastSyncedRevision);
      if (rec.status === 'pull_from_local') {
        await opts.saveOfflineDraft({
          nodeId,
          title,
          contentHtml: markdownToHtml(rec.localText),
          plainText: rec.localText,
          baseRevision: draft?.baseRevision ?? link.lastSyncedRevision,
          saveVersion: 'auto',
        });
        return { status: 'saved_offline_draft', nodeId, title };
      }
      if (rec.status === 'conflict') {
        return { status: 'conflict', nodeId, title, conflict: rec.conflict };
      }
      if (rec.status === 'wrote_local') {
        return { status: 'wrote_local', nodeId, title };
      }
      return { status: 'unchanged' };
    }

    // 在线且开启自动同步：拉取云端最新内容执行三路合并并直接同步上云
    const detail = await api.getNode(nodeId);
    const title = detail.node.title || opts.fallbackTitle;
    const remoteMd = resolveMarkdownSource(detail.plainText, detail.contentHtml);
    const rec = await reconcileLinkedLocalMarkdown(workspaceKey, nodeId, remoteMd, detail.node.noteRevision);

    if (rec.status === 'pull_from_local') {
      const html = markdownToHtml(rec.localText);
      await api.updateNode(nodeId, {
        title,
        contentHtml: html,
        plainText: rec.localText,
        saveVersion: 'auto',
        baseRevision: detail.node.noteRevision,
      });
      const refreshed = await api.getNode(nodeId).catch(() => null);
      const nextRev = refreshed?.node.noteRevision ?? (detail.node.noteRevision ?? 0) + 1;
      await saveDraftClean(workspaceKey, nodeId, {
        title,
        contentHtml: html,
        plainText: rec.localText,
        baseRevision: nextRev,
      }).catch(() => {});
      saveLocalMarkdownLink(workspaceKey, {
        ...rec.link,
        lastSyncedRevision: nextRev,
        lastSyncedAt: new Date().toISOString(),
      });
      return { status: 'pulled_to_cloud', nodeId, title, localText: rec.localText };
    }

    if (rec.status === 'wrote_local') {
      await saveDraftClean(workspaceKey, nodeId, {
        title,
        contentHtml: detail.contentHtml || markdownToHtml(remoteMd),
        plainText: remoteMd,
        baseRevision: detail.node.noteRevision,
      }).catch(() => {});
      return { status: 'wrote_local', nodeId, title };
    }

    if (rec.status === 'conflict') {
      return { status: 'conflict', nodeId, title, conflict: rec.conflict };
    }

    return { status: 'unchanged' };
  } finally {
    inFlightLocalNodeSyncs.delete(lockKey);
  }
}
