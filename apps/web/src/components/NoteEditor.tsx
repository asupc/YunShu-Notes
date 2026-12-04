import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
  Bold,
  CheckSquare,
  Code,
  Download,
  Heading1,
  Heading2,
  History,
  Image as ImageIcon,
  Italic,
  List,
  PlusSquare,
  Redo2,
  Table as TableIcon,
  Undo2,
} from 'lucide-react';
import type { NodeMeta } from '@yunshu/shared';
import { api, isOfflineError } from '../lib/api';
import { getPendingUpdateForNode, isTempNodeId, loadCachedNoteContent, saveCachedNoteContent } from '../lib/offlineCache';
import {
  createBlockId,
  exportCanvasToMarkdown,
  parseCanvasHtml,
  serializeCanvasBlocks,
  type CanvasBlock,
} from '../lib/canvasFormat';
import { useAppStore } from '../store/useAppStore';
import { CanvasBlockEditor } from './CanvasBlockEditor';
import { NoteHistoryDrawer } from './NoteHistoryDrawer';

interface Props {
  node: NodeMeta;
}

const MAX_CANVAS_HISTORY = 100;
// 自动保存节流窗口：每 30 秒最多自动同步一次，Ctrl+S 与离开笔记可立即同步
const AUTO_SAVE_INTERVAL_MS = 30_000;

function isBlockHtmlEmpty(html: string): boolean {
  if (!html) return true;
  if (/<img\b|<table\b/i.test(html)) return false;
  const text = html.replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, '').trim();
  return text.length === 0;
}

function cloneBlocks(list: CanvasBlock[]): CanvasBlock[] {
  return list.map((b) => ({ ...b }));
}

function blocksEqual(a: CanvasBlock[], b: CanvasBlock[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.x !== y.x ||
      x.y !== y.y ||
      x.width !== y.width ||
      x.minHeight !== y.minHeight ||
      x.html !== y.html
    ) {
      return false;
    }
  }
  return true;
}

export const NoteEditor: React.FC<Props> = ({ node }) => {
  const loadTree = useAppStore((s) => s.loadTree);
  const isOffline = useAppStore((s) => s.isOffline);
  const markSyncedNow = useAppStore((s) => s.markSyncedNow);
  const markOffline = useAppStore((s) => s.markOffline);
  const applyLocalUpdateNode = useAppStore((s) => s.applyLocalUpdateNode);
  const showTip = useAppStore((s) => s.showTip);

  const [title, setTitle] = useState(node.title);
  const [blocks, setBlocks] = useState<CanvasBlock[]>([]);
  const [loadedNodeId, setLoadedNodeId] = useState<string | null>(null);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [autoFocusBlockId, setAutoFocusBlockId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'synced' | 'saving' | 'offline_saved'>('synced');
  const [uploadingImg, setUploadingImg] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [externalSyncToken, setExternalSyncToken] = useState(0);
  const [, setToolbarTick] = useState(0);

  const saveTimerRef = useRef<number | null>(null);
  const snapshotTimerRef = useRef<number | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const canvasScrollRef = useRef<HTMLDivElement>(null);
  const canvasStageRef = useRef<HTMLDivElement>(null);
  const editorsRef = useRef<Map<string, Editor>>(new Map());
  const latestBlocksRef = useRef<CanvasBlock[]>([]);
  const latestTitleRef = useRef(node.title);

  // 画布级全量快照撤销/重做栈（与块内 Tiptap 历史双层协同）
  const undoStackRef = useRef<CanvasBlock[][]>([]);
  const redoStackRef = useRef<CanvasBlock[][]>([]);
  const lastCommittedSnapshotRef = useRef<CanvasBlock[]>([]);

  latestBlocksRef.current = blocks;
  latestTitleRef.current = title;



  const pushCanvasSnapshot = useCallback((beforeState: CanvasBlock[], afterState: CanvasBlock[]) => {
    if (blocksEqual(beforeState, afterState)) return;
    const prevTop = undoStackRef.current[undoStackRef.current.length - 1];
    if (!prevTop || !blocksEqual(prevTop, beforeState)) {
      undoStackRef.current.push(cloneBlocks(beforeState));
      if (undoStackRef.current.length > MAX_CANVAS_HISTORY) {
        undoStackRef.current.shift();
      }
    }
    redoStackRef.current = [];
    lastCommittedSnapshotRef.current = cloneBlocks(afterState);
  }, []);

  const persistBlocks = useCallback(
    async (
      targetNodeId: string,
      blocksToSave: CanvasBlock[],
      saveVersion: 'auto' | 'manual' = 'auto',
      includeTitle?: string,
      // 离开笔记后的补存不再回写编辑器状态，避免覆盖已切换到的下一篇笔记
      skipEditorState = false
    ) => {
      // 同步时自动清理没有任何内容的空文本框（若全部为空则保留 1 个以便继续输入）
      const nonEmpty = blocksToSave.filter((b) => !isBlockHtmlEmpty(b.html));
      const cleanedBlocks = nonEmpty.length > 0 ? nonEmpty : blocksToSave.slice(0, 1);

      if (cleanedBlocks.length !== blocksToSave.length && !skipEditorState) {
        setBlocks(cleanedBlocks);
        latestBlocksRef.current = cleanedBlocks;
        lastCommittedSnapshotRef.current = cloneBlocks(cleanedBlocks);
        setActiveBlockId((cur) =>
          cleanedBlocks.some((b) => b.id === cur) ? cur : cleanedBlocks[0]?.id ?? null
        );
      }

      const { contentHtml, plainText } = serializeCanvasBlocks(cleanedBlocks);
      // skipEditorState 时已离开当前笔记，不能再读会被下一篇覆盖的 latestTitleRef
      const effectiveTitle =
        includeTitle || (!skipEditorState && latestTitleRef.current.trim()) || node.title;

      // 先落盘到本地缓存，确保随时断网或重启都不丢数据
      saveCachedNoteContent(targetNodeId, {
        title: effectiveTitle,
        contentHtml,
        plainText,
        updatedAt: new Date().toISOString(),
      });

      const payload = {
        ...(includeTitle ? { title: includeTitle } : {}),
        contentHtml,
        plainText,
        saveVersion,
      };

      if (useAppStore.getState().isOffline || isTempNodeId(targetNodeId)) {
        applyLocalUpdateNode(targetNodeId, payload, true);
        if (!skipEditorState) setSaveState('offline_saved');
        return;
      }

      try {
        await api.updateNode(targetNodeId, payload);
        if (!skipEditorState) setSaveState('synced');
        // 顶栏「上次同步」只在手动保存时刷新，自动保存不打扰用户
        if (saveVersion === 'manual') markSyncedNow();
      } catch (err) {
        if (isOfflineError(err)) {
          applyLocalUpdateNode(targetNodeId, payload, true);
          markOffline('无法连接服务端，修改已保存到本地，将在恢复后自动同步');
          if (!skipEditorState) setSaveState('offline_saved');
        } else {
          showTip(err instanceof Error ? err.message : '保存笔记失败', 'error');
        }
      }
    },
    [applyLocalUpdateNode, markOffline, markSyncedNow, node.title, showTip]
  );

  const scheduleSave = useCallback(
    (nextBlocks: CanvasBlock[]) => {
      latestBlocksRef.current = nextBlocks;
      // 节流：首次编辑开启 30 秒窗口，窗口内的编辑不再重置计时，到点统一保存最新内容
      if (saveTimerRef.current) return;
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void persistBlocks(node.id, latestBlocksRef.current, 'auto');
      }, AUTO_SAVE_INTERVAL_MS);
    },
    [node.id, persistBlocks]
  );

  // 加载笔记内容并自动还原为自由画布文本块
  useEffect(() => {
    setTitle(node.title);
    setLoadedNodeId(null);
    setAutoFocusBlockId(null);
    setHistoryOpen(false);
    editorsRef.current.clear();
    undoStackRef.current = [];
    redoStackRef.current = [];
    lastCommittedSnapshotRef.current = [];

    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (snapshotTimerRef.current) {
      window.clearTimeout(snapshotTimerRef.current);
      snapshotTimerRef.current = null;
    }

    let cancelled = false;
    void (async () => {
      const viewportW = canvasScrollRef.current?.clientWidth || 860;
      const defaultBlockW = Math.max(300, Math.min(820, viewportW - 64));
      const cached = loadCachedNoteContent(node.id);
      const pending = getPendingUpdateForNode(node.id);

      let resolvedHtml = cached?.contentHtml ?? '';
      let resolvedTitle = cached?.title ?? node.title;
      let loadedOffline = false;

      if (isTempNodeId(node.id) || useAppStore.getState().isOffline) {
        loadedOffline = true;
      } else {
        try {
          const detail = await api.getNode(node.id);
          if (cancelled) return;
          resolvedHtml = detail.contentHtml || '';
          resolvedTitle = detail.node.title || node.title;
          // 无本地待同步改动时，用服务端最新内容刷新本地缓存
          if (!pending) {
            saveCachedNoteContent(node.id, {
              title: resolvedTitle,
              contentHtml: resolvedHtml,
              plainText: detail.plainText || '',
              updatedAt: detail.node.updatedAt || new Date().toISOString(),
            });
          }
        } catch (err) {
          if (cancelled) return;
          if (isOfflineError(err)) {
            loadedOffline = true;
            markOffline('服务端暂不可达，正在使用本地缓存离线编辑');
            if (!cached) {
              showTip('该笔记尚未缓存到本地，暂为空白（连接恢复后将自动同步）');
            }
          } else {
            showTip(err instanceof Error ? err.message : '加载笔记失败', 'error');
            return;
          }
        }
      }

      if (cancelled) return;
      // 若本地存在尚未同步的离线修改，优先展示本地最新修改防止覆盖
      if (pending?.contentHtml !== undefined) resolvedHtml = pending.contentHtml;
      if (pending?.title !== undefined) resolvedTitle = pending.title;

      const parsed = parseCanvasHtml(resolvedHtml, defaultBlockW);
      setTitle(resolvedTitle);
      setBlocks(parsed);
      latestBlocksRef.current = parsed;
      lastCommittedSnapshotRef.current = cloneBlocks(parsed);
      setActiveBlockId(parsed[0]?.id ?? null);
      setLoadedNodeId(node.id);
      setSaveState(loadedOffline || pending ? 'offline_saved' : 'synced');
      setToolbarTick((t) => t + 1);
    })();

    return () => {
      cancelled = true;
      // 离开当前笔记时立即同步尚未保存的改动
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        void persistBlocks(
          node.id,
          latestBlocksRef.current,
          'auto',
          latestTitleRef.current.trim() || node.title,
          true
        );
      }
      if (snapshotTimerRef.current) {
        window.clearTimeout(snapshotTimerRef.current);
        snapshotTimerRef.current = null;
      }
    };
  }, [node.id]);

  // 立即保存当前笔记（顶栏「手动同步」与 Ctrl+S 共用），明确记录为 manual 版本
  const saveNow = useCallback(async () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    setSaveState('saving');
    await persistBlocks(
      node.id,
      latestBlocksRef.current,
      'manual',
      latestTitleRef.current.trim() || node.title
    );
  }, [node.id, node.title, persistBlocks]);

  // 响应顶栏「手动同步」按钮
  useEffect(() => {
    const onManualSync = async () => {
      if (loadedNodeId !== node.id) return;
      await saveNow();
    };
    window.addEventListener('yunshu:manual-sync', onManualSync);
    return () => window.removeEventListener('yunshu:manual-sync', onManualSync);
  }, [loadedNodeId, node.id, saveNow]);

  // Ctrl+S 立即保存当前笔记，并拦截浏览器「保存网页」对话框
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      if (loadedNodeId !== node.id) return;
      void saveNow();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loadedNodeId, node.id, saveNow]);

  const getActiveEditor = useCallback((): Editor | null => {
    if (activeBlockId) {
      const ed = editorsRef.current.get(activeBlockId);
      if (ed) return ed;
    }
    const firstId = latestBlocksRef.current[0]?.id;
    return firstId ? editorsRef.current.get(firstId) ?? null : null;
  }, [activeBlockId]);

  const applyCanvasBlocksFromHistory = useCallback(
    (targetBlocks: CanvasBlock[]) => {
      if (snapshotTimerRef.current) {
        window.clearTimeout(snapshotTimerRef.current);
        snapshotTimerRef.current = null;
      }
      const cloned = cloneBlocks(targetBlocks);
      setBlocks(cloned);
      latestBlocksRef.current = cloned;
      lastCommittedSnapshotRef.current = cloneBlocks(cloned);
      setActiveBlockId((cur) => (cloned.some((b) => b.id === cur) ? cur : cloned[0]?.id ?? null));
      setExternalSyncToken((t) => t + 1);
      scheduleSave(cloned);
      setToolbarTick((t) => t + 1);
    },
    [scheduleSave]
  );

  // 统一撤销：优先执行当前聚焦编辑器的精细撤销，若无可撤或焦点在块外则回退画布级快照
  const handleUndo = useCallback((): boolean => {
    const activeEd = getActiveEditor();
    if (activeEd && activeEd.isFocused && activeEd.can().undo()) {
      const ok = activeEd.chain().focus().undo().run();
      if (ok) {
        setToolbarTick((t) => t + 1);
        return true;
      }
    }

    // 若画布内容有未入栈的删除/修改，先与上次提交快照比较
    const cur = latestBlocksRef.current;
    if (undoStackRef.current.length === 0) {
      // 即使焦点不在编辑器里，如果当前激活编辑器还有可撤步数，也尝试撤回
      if (activeEd && activeEd.can().undo()) {
        const ok = activeEd.chain().focus().undo().run();
        if (ok) {
          setToolbarTick((t) => t + 1);
          return true;
        }
      }
      return false;
    }

    const prevSnapshot = undoStackRef.current.pop()!;
    redoStackRef.current.push(cloneBlocks(cur));
    if (redoStackRef.current.length > MAX_CANVAS_HISTORY) {
      redoStackRef.current.shift();
    }
    applyCanvasBlocksFromHistory(prevSnapshot);
    return true;
  }, [applyCanvasBlocksFromHistory, getActiveEditor]);

  // 统一重做
  const handleRedo = useCallback((): boolean => {
    const activeEd = getActiveEditor();
    if (activeEd && activeEd.isFocused && activeEd.can().redo()) {
      const ok = activeEd.chain().focus().redo().run();
      if (ok) {
        setToolbarTick((t) => t + 1);
        return true;
      }
    }

    if (redoStackRef.current.length === 0) {
      if (activeEd && activeEd.can().redo()) {
        const ok = activeEd.chain().focus().redo().run();
        if (ok) {
          setToolbarTick((t) => t + 1);
          return true;
        }
      }
      return false;
    }

    const nextSnapshot = redoStackRef.current.pop()!;
    undoStackRef.current.push(cloneBlocks(latestBlocksRef.current));
    if (undoStackRef.current.length > MAX_CANVAS_HISTORY) {
      undoStackRef.current.shift();
    }
    applyCanvasBlocksFromHistory(nextSnapshot);
    return true;
  }, [applyCanvasBlocksFromHistory, getActiveEditor]);

  // 全局拦截 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z，保证无论焦点在哪都能完整撤回删除的内容或文本块
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (historyOpen) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;

      const el = document.activeElement as HTMLElement | null;
      // 标题输入框或搜索/弹窗输入框保留浏览器原生撤销
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;

      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        handleUndo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        handleRedo();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleUndo, handleRedo, historyOpen]);

  const handleRegisterEditor = useCallback((blockId: string, ed: Editor | null) => {
    if (ed) {
      editorsRef.current.set(blockId, ed);
    } else {
      editorsRef.current.delete(blockId);
    }
  }, []);

  const handleFocusBlock = useCallback((blockId: string, ed: Editor) => {
    editorsRef.current.set(blockId, ed);
    setActiveBlockId(blockId);
    setToolbarTick((t) => t + 1);
    setBlocks((prev) => {
      // 聚焦到其他文本框时，自动清理之前未输入任何内容的临时空框（至少保留当前聚焦框）
      const cleaned =
        prev.length > 1
          ? prev.filter((b) => b.id === blockId || !isBlockHtmlEmpty(b.html))
          : prev;
      const list = cleaned.length > 0 ? cleaned : prev;
      const maxZ = list.reduce((m, b) => Math.max(m, b.zIndex), 1);
      const target = list.find((b) => b.id === blockId);
      if (list.length === prev.length && (!target || target.zIndex === maxZ)) return prev;
      return list.map((b) => (b.id === blockId ? { ...b, zIndex: maxZ + 1 } : b));
    });
  }, []);

  const handleContentChange = useCallback(
    (blockId: string, html: string, deletedContent: boolean) => {
      const before = lastCommittedSnapshotRef.current;
      setBlocks((prev) => {
        const next = prev.map((b) => (b.id === blockId ? { ...b, html } : b));
        latestBlocksRef.current = next;

        // 检测到内容被删除时立即把删除前的快照入栈，防止快速删完后焦点切走丢步
        if (deletedContent && before.length > 0 && !blocksEqual(before, next)) {
          if (snapshotTimerRef.current) {
            window.clearTimeout(snapshotTimerRef.current);
            snapshotTimerRef.current = null;
          }
          pushCanvasSnapshot(before, next);
        } else {
          if (snapshotTimerRef.current) window.clearTimeout(snapshotTimerRef.current);
          snapshotTimerRef.current = window.setTimeout(() => {
            snapshotTimerRef.current = null;
            pushCanvasSnapshot(lastCommittedSnapshotRef.current, latestBlocksRef.current);
            setToolbarTick((t) => t + 1);
          }, 350);
        }

        scheduleSave(next);
        return next;
      });
      setToolbarTick((t) => t + 1);
    },
    [pushCanvasSnapshot, scheduleSave]
  );

  const handleGeometryChange = useCallback(
    (
      blockId: string,
      patch: Partial<Pick<CanvasBlock, 'x' | 'y' | 'width' | 'minHeight'>>,
      commit = false
    ) => {
      setBlocks((prev) => {
        const next = prev.map((b) => (b.id === blockId ? { ...b, ...patch } : b));
        if (commit) {
          pushCanvasSnapshot(lastCommittedSnapshotRef.current, next);
          scheduleSave(next);
          setToolbarTick((t) => t + 1);
        } else {
          latestBlocksRef.current = next;
        }
        return next;
      });
    },
    [pushCanvasSnapshot, scheduleSave]
  );

  const handleDeleteBlock = useCallback(
    (blockId: string) => {
      setBlocks((prev) => {
        if (prev.length <= 1) return prev;
        const next = prev.filter((b) => b.id !== blockId);
        pushCanvasSnapshot(prev, next);
        if (activeBlockId === blockId) {
          setActiveBlockId(next[0]?.id ?? null);
        }
        scheduleSave(next);
        setToolbarTick((t) => t + 1);
        showTip('已删除文本区域，按 Ctrl+Z 可撤销');
        return next;
      });
    },
    [activeBlockId, pushCanvasSnapshot, scheduleSave, showTip]
  );

  const addBlockAt = useCallback(
    (x: number, y: number, initialHtml = '') => {
      const viewportW = canvasScrollRef.current?.clientWidth || 800;
      const defaultW = Math.min(420, Math.max(240, viewportW - 48));
      const newId = createBlockId();
      setBlocks((prev) => {
        // 先清理此前遗留的纯空白文本框，避免随手点击空白处产生多余空框
        const nonEmpty = prev.filter((b) => !isBlockHtmlEmpty(b.html));
        const maxZ = nonEmpty.reduce((m, b) => Math.max(m, b.zIndex), 1);
        const next: CanvasBlock[] = [
          ...nonEmpty,
          {
            id: newId,
            x: Math.max(0, Math.round(x)),
            y: Math.max(0, Math.round(y)),
            width: defaultW,
            minHeight: 0,
            zIndex: maxZ + 1,
            html: initialHtml,
          },
        ];
        pushCanvasSnapshot(prev, next);
        // 仅当新建的文本框带初始内容（如拖入图片）时才纳入同步；空白框等输入后再同步
        if (!isBlockHtmlEmpty(initialHtml)) {
          scheduleSave(next);
        }
        return next;
      });
      setActiveBlockId(newId);
      setAutoFocusBlockId(newId);
      setToolbarTick((t) => t + 1);
      return newId;
    },
    [pushCanvasSnapshot, scheduleSave]
  );

  const handleToolbarAddBlock = () => {
    const cur = latestBlocksRef.current;
    if (cur.length === 0) {
      addBlockAt(0, 0);
      return;
    }
    const refBlock = cur.find((b) => b.id === activeBlockId) || cur[cur.length - 1];
    const viewportW = canvasScrollRef.current?.clientWidth || 960;
    const candidateRightX = refBlock.x + refBlock.width + 24;
    if (candidateRightX + 320 <= viewportW) {
      addBlockAt(candidateRightX, refBlock.y);
    } else {
      const maxY = cur.reduce((m, b) => Math.max(m, b.y + Math.max(b.minHeight, 140)), 0);
      addBlockAt(refBlock.x, maxY + 24);
    }
  };

  const uploadAndInsertImage = useCallback(async (file: File, targetEditor: Editor) => {
    if (!file.type.startsWith('image/')) return;
    setUploadingImg(true);
    try {
      const { url } = await api.uploadImage(file);
      targetEditor.chain().focus().setImage({ src: url, alt: file.name || '图片' }).run();
    } catch (err) {
      console.error('图片上传失败:', err);
    } finally {
      setUploadingImg(false);
    }
  }, []);

  const handleTitleBlur = async () => {
    const trimmed = title.trim();
    if (!trimmed || trimmed === node.title) return;
    const { contentHtml, plainText } = serializeCanvasBlocks(latestBlocksRef.current);
    saveCachedNoteContent(node.id, {
      title: trimmed,
      contentHtml,
      plainText,
      updatedAt: new Date().toISOString(),
    });
    if (useAppStore.getState().isOffline || isTempNodeId(node.id)) {
      applyLocalUpdateNode(node.id, { title: trimmed }, true);
      setSaveState('offline_saved');
      return;
    }
    try {
      await api.updateNode(node.id, { title: trimmed });
      await loadTree();
    } catch (err) {
      if (isOfflineError(err)) {
        applyLocalUpdateNode(node.id, { title: trimmed }, true);
        markOffline('无法连接服务端，标题修改已保存到本地');
        setSaveState('offline_saved');
      }
    }
  };

  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    const targetEditor = getActiveEditor();
    if (files && files.length > 0 && targetEditor) {
      for (const f of Array.from(files)) {
        await uploadAndInsertImage(f, targetEditor);
      }
    }
    e.target.value = '';
  };

  const handleExportMarkdown = () => {
    const text = exportCanvasToMarkdown(title || node.title, latestBlocksRef.current);
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title || node.title}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCanvasDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-canvas-box="1"]')) return;
    // 忽略点击在滚动条上的情况
    const scroller = canvasScrollRef.current;
    if (scroller) {
      const sRect = scroller.getBoundingClientRect();
      if (e.clientX >= sRect.left + scroller.clientWidth || e.clientY >= sRect.top + scroller.clientHeight) {
        return;
      }
    }
    const stage = canvasStageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left - 16);
    const y = Math.max(0, e.clientY - rect.top - 12);
    addBlockAt(x, y);
  };

  const handleCanvasDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('[data-canvas-box="1"]')) return;
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const images = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (images.length === 0) return;
    e.preventDefault();
    e.stopPropagation();

    const stage = canvasStageRef.current;
    const rect = stage?.getBoundingClientRect();
    const x = rect ? Math.max(0, e.clientX - rect.left - 16) : 24;
    const y = rect ? Math.max(0, e.clientY - rect.top - 12) : 24;

    setUploadingImg(true);
    try {
      const imgTags: string[] = [];
      for (const img of images) {
        const { url } = await api.uploadImage(img);
        imgTags.push(`<img src="${url}" alt="${img.name || '图片'}" />`);
      }
      addBlockAt(x, y, imgTags.join(''));
    } catch (err) {
      console.error('画布拖入图片失败:', err);
    } finally {
      setUploadingImg(false);
    }
  };

  const handleVersionRestored = async (payload: {
    title: string;
    contentHtml: string;
    restoredFromVersion: number;
  }) => {
    const viewportW = canvasScrollRef.current?.clientWidth || 860;
    const defaultBlockW = Math.max(300, Math.min(820, viewportW - 64));
    const parsed = parseCanvasHtml(payload.contentHtml || '', defaultBlockW);
    pushCanvasSnapshot(latestBlocksRef.current, parsed);
    setTitle(payload.title);
    setBlocks(parsed);
    latestBlocksRef.current = parsed;
    lastCommittedSnapshotRef.current = cloneBlocks(parsed);
    setActiveBlockId(parsed[0]?.id ?? null);
    setExternalSyncToken((t) => t + 1);
    setSaveState('synced');
    markSyncedNow();
    await loadTree();
    showTip(`已恢复到版本 v${payload.restoredFromVersion}（原内容已自动备份）`);
  };

  // 自动向右下扩展的画布舞台尺寸
  const stageSize = useMemo(() => {
    const maxRight = blocks.reduce((m, b) => Math.max(m, b.x + b.width), 0);
    const maxBottom = blocks.reduce((m, b) => Math.max(m, b.y + Math.max(b.minHeight, 260)), 0);
    return {
      minWidth: Math.max(640, maxRight + 240),
      minHeight: Math.max(560, maxBottom + 320),
    };
  }, [blocks]);

  const activeEditor = getActiveEditor();
  const inTable = Boolean(activeEditor?.isActive('table'));
  const canUndo = Boolean(activeEditor?.can().undo() || undoStackRef.current.length > 0);
  const canRedo = Boolean(activeEditor?.can().redo() || redoStackRef.current.length > 0);

  return (
    <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden bg-white dark:bg-black">
      <input
        ref={imageInputRef}
        type="file"
        multiple
        accept="image/*"
        onChange={handleImagePick}
        className="hidden"
      />

      {/* 顶部格式工具栏（作用于当前激活的画布文本区域） */}
      <div className="px-3 sm:px-5 py-2 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2 bg-white dark:bg-black shrink-0">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
          <button
            type="button"
            disabled={!canUndo}
            onClick={() => handleUndo()}
            className="p-2 sm:p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0 disabled:opacity-35"
            title="撤销 (Ctrl+Z)"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={() => handleRedo()}
            className="p-2 sm:p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0 disabled:opacity-35 mr-1"
            title="重做 (Ctrl+Y / Ctrl+Shift+Z)"
          >
            <Redo2 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleToolbarAddBlock}
            className="inline-flex items-center gap-1 px-2 py-1.5 sm:py-1 rounded bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 text-xs font-medium shrink-0 mr-1"
            title="在画布上新增一个独立文本区域（也可直接双击空白处）"
          >
            <PlusSquare className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">文本框</span>
          </button>

          <button
            type="button"
            onClick={() => getActiveEditor()?.chain().focus().toggleHeading({ level: 1 }).run()}
            className="p-2 sm:p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0"
            title="一级标题"
          >
            <Heading1 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => getActiveEditor()?.chain().focus().toggleHeading({ level: 2 }).run()}
            className="p-2 sm:p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0"
            title="二级标题"
          >
            <Heading2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => getActiveEditor()?.chain().focus().toggleBold().run()}
            className="p-2 sm:p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0"
            title="加粗"
          >
            <Bold className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => getActiveEditor()?.chain().focus().toggleItalic().run()}
            className="p-2 sm:p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0"
            title="斜体"
          >
            <Italic className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => getActiveEditor()?.chain().focus().toggleBulletList().run()}
            className="p-2 sm:p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0"
            title="无序列表"
          >
            <List className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => getActiveEditor()?.chain().focus().toggleTaskList().run()}
            className="p-2 sm:p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0"
            title="待办清单"
          >
            <CheckSquare className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => getActiveEditor()?.chain().focus().toggleCodeBlock().run()}
            className="p-2 sm:p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0"
            title="代码块"
          >
            <Code className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={uploadingImg}
            onClick={() => imageInputRef.current?.click()}
            className="p-2 sm:p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0 disabled:opacity-50"
            title="插入图片（支持拖拽角标调整大小，也可直接粘贴或拖入）"
          >
            <ImageIcon className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() =>
              getActiveEditor()?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
            }
            className="p-2 sm:p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0"
            title="插入表格 (3x3)"
          >
            <TableIcon className="w-4 h-4" />
          </button>

          {inTable && (
            <div className="flex items-center gap-1 ml-1 pl-2 border-l border-slate-200 dark:border-neutral-800 text-xs shrink-0">
              <button
                type="button"
                onClick={() => getActiveEditor()?.chain().focus().addRowAfter().run()}
                className="px-1.5 py-1 rounded bg-slate-100 dark:bg-neutral-900 hover:bg-slate-200 dark:hover:bg-neutral-800"
              >
                +行
              </button>
              <button
                type="button"
                onClick={() => getActiveEditor()?.chain().focus().deleteRow().run()}
                className="px-1.5 py-1 rounded bg-slate-100 dark:bg-neutral-900 hover:bg-slate-200 dark:hover:bg-neutral-800"
              >
                -行
              </button>
              <button
                type="button"
                onClick={() => getActiveEditor()?.chain().focus().addColumnAfter().run()}
                className="px-1.5 py-1 rounded bg-slate-100 dark:bg-neutral-900 hover:bg-slate-200 dark:hover:bg-neutral-800"
              >
                +列
              </button>
              <button
                type="button"
                onClick={() => getActiveEditor()?.chain().focus().deleteColumn().run()}
                className="px-1.5 py-1 rounded bg-slate-100 dark:bg-neutral-900 hover:bg-slate-200 dark:hover:bg-neutral-800"
              >
                -列
              </button>
              <button
                type="button"
                onClick={() => getActiveEditor()?.chain().focus().deleteTable().run()}
                className="px-1.5 py-1 rounded bg-red-50 text-red-600 dark:bg-red-950/50 hover:bg-red-100"
              >
                删表
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs shrink-0">
          {uploadingImg && <span className="text-blue-600 dark:text-blue-400">图片上传中...</span>}
          <span
            className={`px-2 py-0.5 rounded-full font-medium whitespace-nowrap ${
              saveState === 'synced' && !isOffline
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                : saveState === 'offline_saved' || isOffline
                ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300'
                : 'bg-amber-50 text-amber-700'
            }`}
          >
            {saveState === 'saving'
              ? '○ 保存中...'
              : saveState === 'offline_saved' || isOffline
              ? '● 已本地保存'
              : '● 已同步'}
          </span>
          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            className="flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900 whitespace-nowrap"
            title="查看最近 30 天版本历史并恢复"
          >
            <History className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">版本历史</span>
          </button>
          <button
            type="button"
            onClick={handleExportMarkdown}
            className="flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">导出 MD</span>
          </button>
        </div>
      </div>

      {/* 固定在画布上方的笔记标题区 */}
      <div className="px-4 sm:px-6 lg:px-8 pt-4 pb-2.5 border-b border-slate-100 dark:border-neutral-900 shrink-0 bg-white dark:bg-black flex items-baseline justify-between gap-4">
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={handleTitleBlur}
          placeholder="输入笔记标题..."
          className="flex-1 min-w-0 text-2xl sm:text-3xl font-bold bg-transparent outline-none text-slate-900 dark:text-slate-100"
        />
        <span className="hidden md:inline text-[11px] text-slate-400 dark:text-neutral-600 shrink-0 select-none">
          双击空白处新建文本框 · 拖动顶栏移位 · 拖边框改大小
        </span>
      </div>

      {/* 自动无限延伸的类 OneNote 自由画布区 */}
      <div
        ref={canvasScrollRef}
        className="flex-1 w-full overflow-auto bg-white dark:bg-black"
        onDoubleClick={handleCanvasDoubleClick}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes('Files')) {
            e.preventDefault();
          }
        }}
        onDrop={(e) => void handleCanvasDrop(e)}
      >
        <div
          ref={canvasStageRef}
          style={{
            minWidth: `${stageSize.minWidth}px`,
            minHeight: `${stageSize.minHeight}px`,
          }}
          className="relative w-full h-full mx-4 sm:mx-6 lg:mx-8 my-4"
        >
          {loadedNodeId === node.id &&
            blocks.map((block) => (
              <CanvasBlockEditor
                key={`${node.id}:${block.id}`}
                block={block}
                isActive={activeBlockId === block.id}
                canDelete={blocks.length > 1}
                autoFocus={autoFocusBlockId === block.id}
                externalSyncToken={externalSyncToken}
                onRegisterEditor={handleRegisterEditor}
                onFocusBlock={handleFocusBlock}
                onContentChange={handleContentChange}
                onGeometryChange={handleGeometryChange}
                onDeleteBlock={handleDeleteBlock}
                onUploadImage={uploadAndInsertImage}
              />
            ))}
        </div>
      </div>

      <NoteHistoryDrawer
        open={historyOpen}
        nodeId={node.id}
        currentTitle={title || node.title}
        onClose={() => setHistoryOpen(false)}
        onRestored={(res) => void handleVersionRestored(res)}
      />
    </div>
  );
};
