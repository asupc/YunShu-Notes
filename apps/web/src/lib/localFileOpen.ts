import type { NodeType } from '@yunshu/shared';
import { api, isTauriRuntime, tauriInvoke } from './api';
import { markdownToHtml } from './markdown';
import { findLocalMarkdownLinkByPath, saveLocalMarkdownLink, sha256Text } from './localMdSync';
import { useAppStore } from '../store/useAppStore';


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
export async function consumePendingLocalOpenFiles(): Promise<void> {
  if (!isTauriRuntime()) return;
  const store = useAppStore.getState();
  if (!store.user) return;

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

      if (ext === 'md' || ext === 'markdown') {
        const wk = useAppStore.getState().workspaceKey;
        const existingLink = findLocalMarkdownLinkByPath(wk, filePath);
        if (existingLink && useAppStore.getState().nodes.some((n) => n.id === existingLink.nodeId)) {
          useAppStore.getState().selectNode(existingLink.nodeId);
          useAppStore.getState().showTip(`已定位到关联文档「${payload.fileName}」并检查双向同步`);
          continue;
        }

        const text = new TextDecoder('utf-8').decode(u8).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const html = markdownToHtml(text);
        const title = payload.fileName.replace(/\.(md|markdown)$/i, '') || '未命名 Markdown';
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
  x: number;
  y: number;
}

export async function handleNativeFileDrop(detail: NativeFileDropDetail): Promise<void> {
  if (!isTauriRuntime()) return;
  const store = useAppStore.getState();
  if (!store.user) return;
  if (!Array.isArray(detail.paths) || detail.paths.length === 0) return;

  const dpr = window.devicePixelRatio || 1;
  const cssX = detail.x / dpr;
  const cssY = detail.y / dpr;
  const hitEl = document.elementFromPoint(cssX, cssY) as HTMLElement | null;
  const dropFolderAttr = hitEl?.closest('[data-drop-folder-id]')?.getAttribute('data-drop-folder-id');
  const resolvedFolderId = dropFolderAttr ? dropFolderAttr : null;

  for (const filePath of detail.paths) {
    try {
      const payload = await tauriInvoke<LocalOpenFilePayload>('read_local_drop_file', { path: filePath });
      const u8 = new Uint8Array(payload.bytes);
      const ext = payload.ext.toLowerCase();

      if (ext === 'md' || ext === 'markdown') {
        const wk = useAppStore.getState().workspaceKey;
        const existingLink = findLocalMarkdownLinkByPath(wk, filePath);
        if (existingLink && useAppStore.getState().nodes.some((n) => n.id === existingLink.nodeId)) {
          useAppStore.getState().selectNode(existingLink.nodeId);
          useAppStore.getState().showTip(`已定位到关联文档「${payload.fileName}」并核对双向同步`);
          continue;
        }

        const text = new TextDecoder('utf-8').decode(u8).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const html = markdownToHtml(text);
        const title = payload.fileName.replace(/\.(md|markdown)$/i, '') || '未命名 Markdown';
        const contentHash = await sha256Text(text);

        const targetNode = resolvedFolderId
          ? useAppStore.getState().nodes.find((n) => n.id === resolvedFolderId)
          : null;
        const targetParentId = targetNode && targetNode.section !== 'docs' ? targetNode.id : null;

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
        useAppStore.getState().showTip(`已拖入并双向关联本地 Markdown「${payload.fileName}」`);
        continue;
      }

      if (['docx', 'doc', 'xlsx', 'xls', 'pdf'].includes(ext)) {
        if (useAppStore.getState().isOffline) {
          useAppStore.getState().showTip(`当前处于离线模式，暂无法拖入文档「${payload.fileName}」`, 'error');
          continue;
        }
        const targetNode = resolvedFolderId
          ? useAppStore.getState().nodes.find((n) => n.id === resolvedFolderId)
          : null;
        const targetParentId = targetNode && targetNode.section === 'docs' ? targetNode.id : null;
        const nodeType: NodeType =
          ext === 'xlsx' || ext === 'xls' ? 'xlsx' : ext === 'pdf' ? 'pdf' : 'docx';
        const file = new File([u8], payload.fileName, { type: payload.mimeType || 'application/octet-stream' });

        const created = await api.createNode({
          parentId: targetParentId,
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
          if (!putRes.ok) throw new Error(`上传文件「${payload.fileName}」失败`);
        }
        await api.commitFile({
          nodeId: created.node.id,
          baseVersion: 0,
          storageKey: presign.storageKey,
          fileName: file.name,
          fileSize: file.size,
          sha256: hash,
          mimeType: file.type || 'application/octet-stream',
          deviceName: '桌面端拖拽上传',
        });
        await useAppStore.getState().loadTree();
        useAppStore.getState().selectNode(created.node.id);
        useAppStore.getState().showTip(`已拖入文档「${payload.fileName}」`);
        continue;
      }

      const file = new File([u8], payload.fileName, { type: payload.mimeType || 'application/octet-stream' });
      window.dispatchEvent(new CustomEvent('yunshu-editor-insert-file', { detail: { file, x: cssX, y: cssY } }));
    } catch (err) {
      useAppStore.getState().showTip(
        err instanceof Error ? `拖入文件处理失败：${err.message}` : '拖入文件处理失败',
        'error'
      );
    }
  }
}
