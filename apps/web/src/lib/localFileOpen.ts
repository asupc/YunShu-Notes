import type { NodeType } from '@yunshu/shared';
import { api, isTauriRuntime, tauriInvoke } from './api';
import { markdownToHtml } from './markdown';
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
        const text = new TextDecoder('utf-8').decode(u8);
        const html = markdownToHtml(text);
        const title = payload.fileName.replace(/\.(md|markdown)$/i, '') || '未命名 Markdown';

        if (useAppStore.getState().isOffline) {
          const created = await useAppStore.getState().createNodeDurable({
            parentId: null,
            title,
            nodeType: 'markdown',
            section: 'notes',
            contentHtml: html,
            plainText: text,
          });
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
          await useAppStore.getState().loadTree();
          useAppStore.getState().selectNode(created.node.id);
        }
        useAppStore.getState().showTip(`已通过云树笔记打开「${payload.fileName}」`);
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
