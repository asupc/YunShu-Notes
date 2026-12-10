import type { NodeType } from '@yunshu/shared';
import { api, isTauriRuntime, tauriInvoke } from './api';
import { isTextSyncExtension, shouldUploadExtToCloud } from './appSettings';
import { markdownToHtml } from './markdown';
import { findLocalMarkdownLinkByPath, saveLocalMarkdownLink, sha256Text } from './localMdSync';
import { useAppStore } from '../store/useAppStore';
import { useUploadProgressStore } from '../store/useUploadProgressStore';
import { putFileWithProgress } from './uploadProgress';


async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

interface LocalOpenFilePayload {
  fileName: string;
  ext: string;
  mimeType: string;
  bytes: number[];
}

/**
 * 桌面端通过系统「打开方式」或双击 md / word / excel / pdf 启动云树笔记时，
 * 自动读取本地文件并导入打开到对应工作区（笔记区或文档区）。
 */

function dispatchLocalOnlyFile(
  filePath: string,
  payload: LocalOpenFilePayload,
  u8: Uint8Array,
  kind: 'text' | 'pdf' | 'office'
): void {
  const ext = payload.ext.toLowerCase();
  useAppStore.getState().registerLocalOpenedFile({
    localPath: filePath,
    fileName: payload.fileName,
    ext,
    kind,
  });
  let content = '';
  let blobUrl: string | undefined;
  if (kind === 'text') {
    content = new TextDecoder('utf-8').decode(u8).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  } else if (kind === 'pdf') {
    const copy = new Uint8Array(u8.byteLength);
    copy.set(u8);
    blobUrl = URL.createObjectURL(new Blob([copy], { type: 'application/pdf' }));
  }
  window.dispatchEvent(
    new CustomEvent('yunshu-open-local-only-file', {
      detail: {
        localPath: filePath,
        fileName: payload.fileName,
        ext,
        kind,
        content,
        fileSize: u8.byteLength,
        blobUrl,
        rawBytes: kind === 'text' ? undefined : u8,
        mimeType: payload.mimeType,
      },
    })
  );
}

/**
 * 从左侧「本地电脑」列表直接重新读取并打开本机文件
 */
interface LocalWorkspaceFilePayload {
  fileName: string;
  ext: string;
  content: string;
  fileSize: number;
}

/**
 * 从本地目录（VS Code 资源管理器模式）或已打开标签读取任意文本/PDF 文件并打开编辑
 */
export async function openLocalWorkspaceFileFromDisk(
  localPath: string,
  opts?: { registerInRecent?: boolean }
): Promise<void> {
  if (!isTauriRuntime()) return;
  const lower = localPath.toLowerCase();
  if (lower.endsWith('.pdf') || lower.endsWith('.docx') || lower.endsWith('.doc') || lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    await openLocalFileEntryFromDisk(localPath);
    return;
  }
  try {
    const payload = await tauriInvoke<LocalWorkspaceFilePayload>('read_local_workspace_text_file', {
      path: localPath,
    });
    const ext = (payload.ext || '').toLowerCase();
    if (opts?.registerInRecent !== false) {
      useAppStore.getState().registerLocalOpenedFile({
        localPath,
        fileName: payload.fileName,
        ext,
        kind: 'text',
      });
    }
    window.dispatchEvent(
      new CustomEvent('yunshu-open-local-only-file', {
        detail: {
          localPath,
          fileName: payload.fileName,
          ext,
          kind: 'text',
          content: payload.content,
          fileSize: payload.fileSize,
          mimeType: 'text/plain',
        },
      })
    );
  } catch (err) {
    // 兼容旧版桌面端：回退到 read_local_open_file
    if (err instanceof Error && /unknown command|not found/i.test(err.message)) {
      await openLocalFileEntryFromDisk(localPath);
      return;
    }
    useAppStore.getState().showTip(
      err instanceof Error ? `打开本地文件失败：${err.message}` : '打开本地文件失败',
      'error'
    );
  }
}

export async function openLocalFileEntryFromDisk(localPath: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const payload = await tauriInvoke<LocalOpenFilePayload>('read_local_open_file', { path: localPath });
    const u8 = new Uint8Array(payload.bytes);
    const ext = payload.ext.toLowerCase();
    const kind: 'text' | 'pdf' | 'office' = isTextSyncExtension(ext)
      ? 'text'
      : ext === 'pdf'
      ? 'pdf'
      : 'office';
    dispatchLocalOnlyFile(localPath, payload, u8, kind);
  } catch (err) {
    useAppStore.getState().showTip(
      err instanceof Error ? `打开本地文件失败：${err.message}` : '打开本地文件失败',
      'error'
    );
  }
}

function mountLocalFolderToExplorer(dirPath: string): void {
  const clean = dirPath.trim();
  if (!clean) return;
  try {
    const raw = localStorage.getItem('yunshu_local_folders_v1');
    const prev: string[] = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(prev) ? prev.filter((s): s is string => typeof s === 'string') : [];
    if (!list.some((p) => p.toLowerCase() === clean.toLowerCase())) {
      localStorage.setItem('yunshu_local_folders_v1', JSON.stringify([clean, ...list]));
    }
  } catch {
    /* ignore */
  }
  useAppStore.getState().setLocalNavActive(true);
  window.dispatchEvent(new CustomEvent('yunshu-open-local-folder', { detail: { dirPath: clean } }));
}

export async function consumePendingLocalOpenFiles(): Promise<void> {
  if (!isTauriRuntime()) return;
  const store = useAppStore.getState();
  if (!store.user && !store.localOnlyMode) return;
  const isPureLocal = store.localOnlyMode && !store.user;

  try {
    const folders = await tauriInvoke<string[]>('take_pending_open_folders');
    if (Array.isArray(folders) && folders.length > 0) {
      for (const dir of folders) {
        mountLocalFolderToExplorer(dir);
      }
      const last = folders[folders.length - 1];
      const name = last.replace(/[\/]+$/, '').split(/[\/]/).pop() || last;
      useAppStore.getState().showTip(`已在「本地」目录资源管理器中打开「${name}」`);
    }
  } catch {
    /* 旧版客户端未包含该命令时静默忽略 */
  }

  let paths: string[] = [];
  try {
    paths = await tauriInvoke<string[]>('take_pending_open_files');
  } catch {
    return;
  }
  if (!Array.isArray(paths) || paths.length === 0) return;

  for (const filePath of paths) {
    try {
      const payload = await tauriInvoke<LocalOpenFilePayload>('read_local_open_file', { path: filePath });
      const u8 = new Uint8Array(payload.bytes);
      const ext = payload.ext.toLowerCase();

      if (isPureLocal) {
        const kind: 'text' | 'pdf' | 'office' =
          ext === 'pdf' ? 'pdf' : isTextSyncExtension(ext) ? 'text' : 'office';
        dispatchLocalOnlyFile(filePath, payload, u8, kind);
        useAppStore.getState().showTip(`已在纯本地模式中打开「${payload.fileName}」`);
        continue;
      }

      if (isTextSyncExtension(ext)) {
        const wk = useAppStore.getState().workspaceKey;
        const existingLink = findLocalMarkdownLinkByPath(wk, filePath);
        if (existingLink && useAppStore.getState().nodes.some((n) => n.id === existingLink.nodeId)) {
          useAppStore.getState().selectNode(existingLink.nodeId);
          useAppStore.getState().showTip(`已定位到关联文档「${payload.fileName}」并检查双向同步`);
          continue;
        }

        const text = new TextDecoder('utf-8').decode(u8).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        if (!shouldUploadExtToCloud(ext)) {
          dispatchLocalOnlyFile(filePath, payload, u8, 'text');
          useAppStore.getState().showTip(`已在「本地电脑」中打开「${payload.fileName}」（未上传云端）`);
          continue;
        }

        const isMd = ext === 'md' || ext === 'markdown';
        const html = isMd
          ? markdownToHtml(text)
          : `<pre><code>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></pre>`;
        const title = isMd ? payload.fileName.replace(/\.(md|markdown)$/i, '') || '未命名 Markdown' : payload.fileName;
        const contentHash = await sha256Text(text);

        if (useAppStore.getState().isOffline) {
          const created = await useAppStore.getState().createNodeDurable({
            parentId: null,
            title,
            nodeType: 'markdown',
            section: 'notes',
            contentHtml: html,
            plainText: text,
          });
          if (wk) {
            saveLocalMarkdownLink(wk, {
              nodeId: created.id,
              localPath: filePath,
              lastSyncedHash: contentHash,
              lastSyncedRevision: 0,
              lastSyncedAt: new Date().toISOString(),
            });
          }
          useAppStore.getState().selectNode(created.id);
        } else {
          const created = await api.createNode({
            parentId: null,
            title,
            nodeType: 'markdown',
            section: 'notes',
            contentHtml: html,
            plainText: text,
          });
          if (wk) {
            saveLocalMarkdownLink(wk, {
              nodeId: created.node.id,
              localPath: filePath,
              lastSyncedHash: contentHash,
              lastSyncedRevision: created.noteRevision ?? created.node.noteRevision ?? 1,
              lastSyncedAt: new Date().toISOString(),
            });
          }
          await useAppStore.getState().loadTree();
          useAppStore.getState().selectNode(created.node.id);
        }
        useAppStore.getState().showTip(`已导入并双向关联本地文件「${payload.fileName}」`);
        continue;
      }

      if (!shouldUploadExtToCloud(ext)) {
        dispatchLocalOnlyFile(filePath, payload, u8, ext === 'pdf' ? 'pdf' : 'office');
        useAppStore.getState().showTip(`已在「本地电脑」中打开「${payload.fileName}」（未上传云端）`);
        continue;
      }
      if (useAppStore.getState().isOffline) {
        useAppStore.getState().showTip(`当前处于离线模式，暂无法导入文档「${payload.fileName}」`, 'error');
        continue;
      }

      const nodeType: NodeType =
        ext === 'xlsx' || ext === 'xls' ? 'xlsx' : ext === 'pdf' ? 'pdf' : 'docx';
      const file = new File([u8], payload.fileName, { type: payload.mimeType || 'application/octet-stream' });

      const created = await api.createNode({
        parentId: null,
        title: payload.fileName,
        nodeType,
        section: 'docs',
      });
      const hash = await computeSha256Hex(u8);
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
        if (!putRes.ok) {
          throw new Error(`上传本地文件「${payload.fileName}」失败`);
        }
      }
      await api.commitFile({
        nodeId: created.node.id,
        baseVersion: 0,
        storageKey: presign.storageKey,
        fileName: file.name,
        fileSize: file.size,
        sha256: hash,
        mimeType: file.type || 'application/octet-stream',
        deviceName: '桌面端打开方式',
      });
      await useAppStore.getState().loadTree();
      useAppStore.getState().selectNode(created.node.id);
      useAppStore.getState().showTip(`已通过云树笔记打开「${payload.fileName}」`);
    } catch (err) {
      useAppStore.getState().showTip(
        err instanceof Error ? `打开本地文件失败：${err.message}` : '打开本地文件失败',
        'error'
      );
    }
  }
}

export interface NativeFileDropDetail {
  paths: string[];
  dirPaths?: string[];
  x: number;
  y: number;
}

interface ScannedDropFolderPayload {
  rootName: string;
  files: Array<{ localPath: string; relativeDir: string; fileName: string }>;
}

async function importDroppedLocalFolder(dirPath: string, baseParentId: string | null): Promise<number> {
  const scanned = await tauriInvoke<ScannedDropFolderPayload>('scan_local_drop_folder', { dirPath });
  if (!scanned.files || scanned.files.length === 0) {
    useAppStore.getState().showTip(`文件夹「${scanned.rootName}」下未找到 .md / .markdown 文件`, 'error');
    return 0;
  }
  const wk = useAppStore.getState().workspaceKey;
  const isOffline = useAppStore.getState().isOffline;

  const createFolder = async (parentId: string | null, title: string): Promise<string> => {
    if (isOffline) {
      const c = await useAppStore.getState().createNodeDurable({
        parentId,
        title,
        nodeType: 'folder',
        section: 'notes',
      });
      return c.id;
    }
    const c = await api.createNode({ parentId, title, nodeType: 'folder', section: 'notes' });
    return c.node.id;
  };

  const rootFolderId = await createFolder(baseParentId, scanned.rootName);
  const folderIdMap = new Map<string, string>([['', rootFolderId]]);

  const ensureFolderPath = async (relDir: string): Promise<string> => {
    if (!relDir) return rootFolderId;
    const cached = folderIdMap.get(relDir);
    if (cached) return cached;
    const parts = relDir.split('/').filter(Boolean);
    let curPath = '';
    let parentId = rootFolderId;
    for (const part of parts) {
      curPath = curPath ? `${curPath}/${part}` : part;
      const existing = folderIdMap.get(curPath);
      if (existing) {
        parentId = existing;
      } else {
        parentId = await createFolder(parentId, part);
        folderIdMap.set(curPath, parentId);
      }
    }
    return parentId;
  };

  const uploadStore = useUploadProgressStore.getState();
  const dirTasks = scanned.files.map((f, idx) => ({
    id: `drop-dir-${Date.now()}-${idx}`,
    fileName: f.relativeDir ? `${f.relativeDir}/${f.fileName}` : f.fileName,
    file: f,
  }));
  const batchId =
    dirTasks.length > 0
      ? uploadStore.startBatch(
          `正在上传目录「${scanned.rootName}」（${dirTasks.length} 个文件）`,
          dirTasks.map(({ id, fileName }) => ({ id, fileName }))
        )
      : 0;

  let imported = 0;
  let lastNodeId: string | null = null;
  try {
    for (const task of dirTasks) {
      const f = task.file;
      try {
        uploadStore.updateItem(task.id, { status: 'uploading', stage: '读取文件', progress: 20 });
        const existingLink = findLocalMarkdownLinkByPath(wk, f.localPath);
        if (existingLink && useAppStore.getState().nodes.some((n) => n.id === existingLink.nodeId)) {
          lastNodeId = existingLink.nodeId;
          imported += 1;
          uploadStore.updateItem(task.id, { status: 'done', stage: '已关联', progress: 100 });
          continue;
        }
        const payload = await tauriInvoke<LocalOpenFilePayload>('read_local_drop_file', { path: f.localPath });
        const u8 = new Uint8Array(payload.bytes);
        const text = new TextDecoder('utf-8').decode(u8).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const html = markdownToHtml(text);
        const title = f.fileName.replace(/\.(md|markdown)$/i, '') || '未命名 Markdown';
        const contentHash = await sha256Text(text);
        const parentId = await ensureFolderPath(f.relativeDir);

        uploadStore.updateItem(task.id, { stage: '上传保存', progress: 65, fileSize: u8.byteLength });
        if (isOffline) {
          const created = await useAppStore.getState().createNodeDurable({
            parentId,
            title,
            nodeType: 'markdown',
            section: 'notes',
            contentHtml: html,
            plainText: text,
          });
          if (wk) {
            saveLocalMarkdownLink(wk, {
              nodeId: created.id,
              localPath: f.localPath,
              lastSyncedHash: contentHash,
              lastSyncedRevision: 0,
              lastSyncedAt: new Date().toISOString(),
            });
          }
          lastNodeId = created.id;
        } else {
          const created = await api.createNode({
            parentId,
            title,
            nodeType: 'markdown',
            section: 'notes',
            contentHtml: html,
            plainText: text,
          });
          if (wk) {
            saveLocalMarkdownLink(wk, {
              nodeId: created.node.id,
              localPath: f.localPath,
              lastSyncedHash: contentHash,
              lastSyncedRevision: created.noteRevision ?? created.node.noteRevision ?? 1,
              lastSyncedAt: new Date().toISOString(),
            });
          }
          lastNodeId = created.node.id;
        }
        imported += 1;
        uploadStore.updateItem(task.id, { status: 'done', stage: '已完成', progress: 100 });
      } catch (err) {
        uploadStore.updateItem(task.id, {
          status: 'error',
          stage: '失败',
          error: err instanceof Error ? err.message : '导入失败',
        });
      }
    }
  } finally {
    if (batchId) uploadStore.finishBatch(batchId);
  }

  if (!isOffline) {
    await useAppStore.getState().loadTree();
  }
  if (lastNodeId) {
    useAppStore.getState().selectNode(lastNodeId);
  }
  useAppStore.getState().showTip(`已按目录挂载本地文件夹「${scanned.rootName}」（双向关联 ${imported} 篇 Markdown）`);
  return imported;
}

export async function handleNativeFileDrop(detail: NativeFileDropDetail): Promise<void> {
  if (!isTauriRuntime()) return;
  const store = useAppStore.getState();
  if (!store.user && !store.localOnlyMode) return;
  const isPureLocal = store.localOnlyMode && !store.user;
  const hasFiles = Array.isArray(detail.paths) && detail.paths.length > 0;
  const hasDirs = Array.isArray(detail.dirPaths) && detail.dirPaths.length > 0;
  if (!hasFiles && !hasDirs) return;

  const dpr = window.devicePixelRatio || 1;
  const cssX = detail.x / dpr;
  const cssY = detail.y / dpr;
  const hitEl = document.elementFromPoint(cssX, cssY) as HTMLElement | null;
  const isLocalNavMode =
    isPureLocal ||
    useAppStore.getState().localNavActive ||
    Boolean(hitEl?.closest('[data-local-drop-zone="true"]'));

  // 在「本地」导航下拖拽文件夹或文件：一律仅在本地打开，永不自动上传服务器
  if (isLocalNavMode) {
    if (hasDirs && detail.dirPaths) {
      for (const dirPath of detail.dirPaths) {
        mountLocalFolderToExplorer(dirPath);
      }
      const last = detail.dirPaths[detail.dirPaths.length - 1];
      const name = last.replace(/[\/]+$/, '').split(/[\/]/).pop() || last;
      useAppStore.getState().showTip(`已挂载本地目录「${name}」（仅本地模式，不上传云端）`);
    }
    for (const filePath of detail.paths ?? []) {
      const lower = filePath.toLowerCase();
      if (
        lower.endsWith('.pdf') ||
        lower.endsWith('.docx') ||
        lower.endsWith('.doc') ||
        lower.endsWith('.xlsx') ||
        lower.endsWith('.xls')
      ) {
        await openLocalFileEntryFromDisk(filePath);
      } else {
        await openLocalWorkspaceFileFromDisk(filePath, { registerInRecent: true });
      }
    }
    return;
  }

  const dropFolderAttr = hitEl?.closest('[data-drop-folder-id]')?.getAttribute('data-drop-folder-id');
  const resolvedFolderId = dropFolderAttr ? dropFolderAttr : null;

  if (hasDirs && detail.dirPaths) {
    const targetNode = resolvedFolderId
      ? useAppStore.getState().nodes.find((n) => n.id === resolvedFolderId)
      : null;
    const baseParentId = targetNode && targetNode.section !== 'docs' ? targetNode.id : null;
    for (const dirPath of detail.dirPaths) {
      try {
        await importDroppedLocalFolder(dirPath, baseParentId);
      } catch (err) {
        useAppStore.getState().showTip(
          err instanceof Error ? `拖入目录导入失败：${err.message}` : '拖入目录导入失败',
          'error'
        );
      }
    }
  }

  const dropPaths = detail.paths ?? [];
  if (dropPaths.length === 0) return;
  const uploadStore = useUploadProgressStore.getState();
  const dropTasks = dropPaths.map((filePath, idx) => ({
    id: `native-drop-${Date.now()}-${idx}`,
    filePath,
    fileName: filePath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || filePath,
  }));
  const batchId = uploadStore.startBatch(
    dropTasks.length === 1 ? '正在拖拽上传文件' : `正在拖拽上传 ${dropTasks.length} 个文件`,
    dropTasks.map(({ id, fileName }) => ({ id, fileName }))
  );

  try {
    for (const task of dropTasks) {
      const { id, filePath } = task;
      try {
        uploadStore.updateItem(id, { status: 'uploading', stage: '读取文件', progress: 12 });
        const payload = await tauriInvoke<LocalOpenFilePayload>('read_local_drop_file', { path: filePath });
        const u8 = new Uint8Array(payload.bytes);
        const ext = payload.ext.toLowerCase();
        uploadStore.updateItem(id, { fileName: payload.fileName, fileSize: u8.byteLength });

        if (isTextSyncExtension(ext)) {
          const wk = useAppStore.getState().workspaceKey;
          const existingLink = findLocalMarkdownLinkByPath(wk, filePath);
          if (existingLink && useAppStore.getState().nodes.some((n) => n.id === existingLink.nodeId)) {
            useAppStore.getState().selectNode(existingLink.nodeId);
            uploadStore.updateItem(id, { status: 'done', stage: '已关联', progress: 100 });
            useAppStore.getState().showTip(`已定位到关联文档「${payload.fileName}」并核对双向同步`);
            continue;
          }

          uploadStore.updateItem(id, { stage: '解析文本', progress: 35 });
          const text = new TextDecoder('utf-8').decode(u8).replace(/\r\n/g, '\n').replace(/\r/g, '\n');

          const isMd = ext === 'md' || ext === 'markdown';
          const html = isMd
            ? markdownToHtml(text)
            : `<pre><code>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></pre>`;
          const title = isMd ? payload.fileName.replace(/\.(md|markdown)$/i, '') || '未命名 Markdown' : payload.fileName;
          const contentHash = await sha256Text(text);

          const targetNode = resolvedFolderId
            ? useAppStore.getState().nodes.find((n) => n.id === resolvedFolderId)
            : null;
          const targetParentId = targetNode && targetNode.section !== 'docs' ? targetNode.id : null;

          uploadStore.updateItem(id, { stage: '上传保存', progress: 70 });
          if (useAppStore.getState().isOffline) {
            const created = await useAppStore.getState().createNodeDurable({
              parentId: targetParentId,
              title,
              nodeType: 'markdown',
              section: 'notes',
              contentHtml: html,
              plainText: text,
            });
            if (wk) {
              saveLocalMarkdownLink(wk, {
                nodeId: created.id,
                localPath: filePath,
                lastSyncedHash: contentHash,
                lastSyncedRevision: 0,
                lastSyncedAt: new Date().toISOString(),
              });
            }
            useAppStore.getState().selectNode(created.id);
          } else {
            const created = await api.createNode({
              parentId: targetParentId,
              title,
              nodeType: 'markdown',
              section: 'notes',
              contentHtml: html,
              plainText: text,
            });
            if (wk) {
              saveLocalMarkdownLink(wk, {
                nodeId: created.node.id,
                localPath: filePath,
                lastSyncedHash: contentHash,
                lastSyncedRevision: created.noteRevision ?? created.node.noteRevision ?? 1,
                lastSyncedAt: new Date().toISOString(),
              });
            }
            await useAppStore.getState().loadTree();
            useAppStore.getState().selectNode(created.node.id);
          }
          uploadStore.updateItem(id, { status: 'done', stage: '已完成', progress: 100 });
          useAppStore.getState().showTip(`已拖入并双向关联本地 Markdown「${payload.fileName}」`);
          continue;
        }

        if (['docx', 'doc', 'xlsx', 'xls', 'pdf'].includes(ext)) {
          if (useAppStore.getState().isOffline) {
            uploadStore.updateItem(id, {
              status: 'error',
              stage: '失败',
              error: '当前处于离线模式，暂无法上传文档',
            });
            useAppStore.getState().showTip(`当前处于离线模式，暂无法拖入文档「${payload.fileName}」`, 'error');
            continue;
          }
          const targetNode = resolvedFolderId
            ? useAppStore.getState().nodes.find((n) => n.id === resolvedFolderId)
            : null;
          const targetParentId = targetNode && targetNode.section === 'docs' ? targetNode.id : null;
          const nodeType: NodeType =
            ext === 'xlsx' || ext === 'xls' ? 'xlsx' : ext === 'pdf' ? 'pdf' : 'docx';
          const mimeType = payload.mimeType || 'application/octet-stream';
          const file = new File([u8], payload.fileName, { type: mimeType });

          uploadStore.updateItem(id, { stage: '创建文档', progress: 20 });
          const created = await api.createNode({
            parentId: targetParentId,
            title: payload.fileName,
            nodeType,
            section: 'docs',
          });
          uploadStore.updateItem(id, { stage: '校验文件', progress: 28 });
          const hash = await computeSha256Hex(u8);
          const presign = await api.presignFile({
            nodeId: created.node.id,
            fileName: file.name,
            fileSize: file.size,
            sha256: hash,
            mimeType,
          });
          if (!presign.alreadyExists && presign.uploadUrl) {
            uploadStore.updateItem(id, { stage: '上传中', progress: 32 });
            await putFileWithProgress(presign.uploadUrl, file, mimeType, (loaded, total) => {
              const pct = 32 + (loaded / Math.max(1, total)) * 58;
              uploadStore.updateItem(id, { stage: '上传中', progress: pct });
            });
          } else {
            uploadStore.updateItem(id, { stage: '秒传校验通过', progress: 90 });
          }
          uploadStore.updateItem(id, { stage: '提交版本', progress: 95 });
          await api.commitFile({
            nodeId: created.node.id,
            baseVersion: 0,
            storageKey: presign.storageKey,
            fileName: file.name,
            fileSize: file.size,
            sha256: hash,
            mimeType,
            deviceName: '桌面端拖拽上传',
          });
          await useAppStore.getState().loadTree();
          useAppStore.getState().selectNode(created.node.id);
          uploadStore.updateItem(id, { status: 'done', stage: '已完成', progress: 100 });
          useAppStore.getState().showTip(`已拖入文档「${payload.fileName}」`);
          continue;
        }

        const file = new File([u8], payload.fileName, { type: payload.mimeType || 'application/octet-stream' });
        window.dispatchEvent(new CustomEvent('yunshu-editor-insert-file', { detail: { file, x: cssX, y: cssY } }));
        uploadStore.updateItem(id, { status: 'done', stage: '已插入编辑器', progress: 100 });
      } catch (err) {
        uploadStore.updateItem(id, {
          status: 'error',
          stage: '失败',
          error: err instanceof Error ? err.message : '拖入文件处理失败',
        });
        useAppStore.getState().showTip(
          err instanceof Error ? `拖入文件处理失败：${err.message}` : '拖入文件处理失败',
          'error'
        );
      }
    }
  } finally {
    uploadStore.finishBatch(batchId);
  }
}
