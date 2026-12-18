import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  CheckSquare,
  CloudDownload,
  Code,
  Code2,
  Download,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  History,
  Image as ImageIcon,
  Italic,
  List,
  ListOrdered,
  Minus,
  Paperclip,
  PlusSquare,
  Quote,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Table as TableIcon,
  Underline as UnderlineIcon,
  Undo2,
  UploadCloud,
} from 'lucide-react';
import type { NodeMeta } from '@yunshu/shared';
import { api, isOfflineError } from '../lib/api';
import { isTempNodeId } from '../lib/offlineCache';
import { loadDraft, saveDraftClean } from '../lib/syncDb';
import {
  createBlockId,
  exportCanvasToMarkdown,
  parseCanvasHtml,
  serializeCanvasBlocks,
  type CanvasBlock,
} from '../lib/canvasFormat';
import { useAppStore } from '../store/useAppStore';
import { CanvasBlockEditor } from './CanvasBlockEditor';
import { loadAppSettings } from '../lib/appSettings';
import { handleYunshuUri } from '../lib/deepLink';
import { buildDocumentFindRegExp, DocumentFindBar } from './DocumentFindBar';
import { KnowledgeFooterBar } from './KnowledgeFooterBar';
import { NoteHistoryDrawer } from './NoteHistoryDrawer';

interface Props {
  node: NodeMeta;
}

const MAX_CANVAS_HISTORY = 100;

const FONT_FAMILY_OPTIONS = [
  { label: '默认字体', value: '' },
  { label: '微软雅黑', value: "'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif" },
  { label: '苹方 / 黑体', value: "'PingFang SC', 'Hiragino Sans GB', 'Heiti SC', sans-serif" },
  { label: '宋体', value: "'SimSun', 'Songti SC', serif" },
  { label: '楷体', value: "'KaiTi', 'Kaiti SC', serif" },
  { label: '等宽代码', value: "'JetBrains Mono', Consolas, ui-monospace, monospace" },
];

const FONT_SIZE_OPTIONS = ['', '12px', '13px', '14px', '15px', '16px', '18px', '20px', '24px', '28px', '32px', '36px'];

const TEXT_COLOR_PRESETS = [
  { label: '炭黑', value: '#1e293b' },
  { label: '银灰', value: '#64748b' },
  { label: '红色', value: '#dc2626' },
  { label: '橙色', value: '#ea580c' },
  { label: '琥珀', value: '#d97706' },
  { label: '翠绿', value: '#16a34a' },
  { label: '青色', value: '#0891b2' },
  { label: '蓝色', value: '#2563eb' },
  { label: '紫色', value: '#7c3aed' },
  { label: '玫红', value: '#db2777' },
];

const HIGHLIGHT_COLOR_PRESETS = [
  { label: '柠檬黄', value: '#fef08a' },
  { label: '暖橙', value: '#fed7aa' },
  { label: '樱花粉', value: '#fbcfe8' },
  { label: '薄荷绿', value: '#bbf7d0' },
  { label: '天空蓝', value: '#bfdbfe' },
  { label: '薰衣草', value: '#ddd6fe' },
  { label: '浅青', value: '#a5f3fc' },
  { label: '浅灰', value: '#e2e8f0' },
];
// 自动同步节流窗口：每 30 秒最多自动重放一次，Ctrl+S 与离开笔记可立即同步
const AUTO_SAVE_INTERVAL_MS = 30_000;

function isBlockHtmlEmpty(html: string): boolean {
  if (!html) return true;
  if (/<img\b|<table\b|data-yunshu-attachment/i.test(html)) return false;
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
  const authExpired = useAppStore((s) => s.authExpired);
  const needsServerUpgrade = useAppStore((s) => s.needsServerUpgrade);
  const durableOps = useAppStore((s) => s.durableOps);
  const markSyncedNow = useAppStore((s) => s.markSyncedNow);
  const markOffline = useAppStore((s) => s.markOffline);
  const saveNoteDraft = useAppStore((s) => s.saveNoteDraft);
  const replayDurableQueue = useAppStore((s) => s.replayDurableQueue);
  const registerEditorFlusher = useAppStore((s) => s.registerEditorFlusher);
  const setSyncDrawerOpen = useAppStore((s) => s.setSyncDrawerOpen);
  const resolveConflictUseLocal = useAppStore((s) => s.resolveConflictUseLocal);
  const resolveConflictUseServer = useAppStore((s) => s.resolveConflictUseServer);
  const nodeReloadSeq = useAppStore((s) => s.nodeReloadSeq[node.id] ?? 0);
  const showTip = useAppStore((s) => s.showTip);

  const [title, setTitle] = useState(node.title);
  const [blocks, setBlocks] = useState<CanvasBlock[]>([]);
  const [loadedNodeId, setLoadedNodeId] = useState<string | null>(null);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [autoFocusBlockId, setAutoFocusBlockId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'synced' | 'saving_local' | 'saved_local' | 'local_error'>('synced');
  const baseRevisionRef = useRef<number | undefined>(node.noteRevision);
  const pendingLocalWriteRef = useRef<Promise<boolean> | null>(null);
  const dirtyRef = useRef(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [externalSyncToken, setExternalSyncToken] = useState(0);
  const [, setToolbarTick] = useState(0);
  const [colorMenuOpen, setColorMenuOpen] = useState<'text' | 'highlight' | null>(null);
  const colorMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!colorMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (colorMenuRef.current && !colorMenuRef.current.contains(e.target as Node)) {
        setColorMenuOpen(null);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [colorMenuOpen]);

  const saveTimerRef = useRef<number | null>(null);
  const snapshotTimerRef = useRef<number | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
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

  // 节点在后台同步 ACK 推进 noteRevision 后，同步推进编辑器基线，避免下一次自动保存带上过期版本号触发 409 冲突
  useEffect(() => {
    if (node.noteRevision !== undefined) {
      if (baseRevisionRef.current === undefined || node.noteRevision > baseRevisionRef.current) {
        baseRevisionRef.current = node.noteRevision;
      }
    }
  }, [node.noteRevision]);

  // 当手动同步或后台自动同步清空当前节点的待发队列时，立即将局部 saveState 复位为 synced
  useEffect(() => {
    if (loadedNodeId !== node.id) return;
    const hasOpsForMe = durableOps.some((o) => o.nodeId === node.id);
    if (!hasOpsForMe && !isOffline && saveState === 'saved_local') {
      dirtyRef.current = false;
      setSaveState('synced');
    }
  }, [durableOps, isOffline, loadedNodeId, node.id, saveState]);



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
      triggerReplayNow = false
    ): Promise<boolean> => {
      // 同步时自动清理没有任何内容的空文本框（若全部为空则保留 1 个以便继续输入）
      const nonEmpty = blocksToSave.filter((b) => !isBlockHtmlEmpty(b.html));
      const cleanedBlocks = nonEmpty.length > 0 ? nonEmpty : blocksToSave.slice(0, 1);

      if (cleanedBlocks.length !== blocksToSave.length) {
        setBlocks(cleanedBlocks);
        latestBlocksRef.current = cleanedBlocks;
        lastCommittedSnapshotRef.current = cloneBlocks(cleanedBlocks);
        setActiveBlockId((cur) =>
          cleanedBlocks.some((b) => b.id === cur) ? cur : cleanedBlocks[0]?.id ?? null
        );
      }

      const { contentHtml, plainText } = serializeCanvasBlocks(cleanedBlocks);
      const effectiveTitle = includeTitle || latestTitleRef.current.trim() || node.title;

      // 自动保存不切换「正在保存到本机」状态，避免每次按键都让状态胶囊变色闪动
      if (saveVersion === 'manual') setSaveState('saving_local');
      const writePromise = (async () => {
        try {
          await saveNoteDraft({
            nodeId: targetNodeId,
            title: effectiveTitle,
            contentHtml,
            plainText,
            baseRevision: baseRevisionRef.current,
            saveVersion,
          });
          // 自动保存保持原有状态：在线时稳定显示「已同步」，不闪烁
          if (saveVersion === 'manual') setSaveState('saved_local');
          return true;
        } catch (err) {
          setSaveState('local_error');
          showTip(err instanceof Error ? `本地保存失败：${err.message}` : '本地保存失败，请导出草稿', 'error');
          return false;
        }
      })();
      pendingLocalWriteRef.current = writePromise;
      const ok = await writePromise;
      if (!ok) return false;

      if (triggerReplayNow) {
        const { remaining } = await replayDurableQueue({ silent: true });
        // 只有手动同步才显式落定「已同步」；自动保存交给节流回调统一收口
        if (remaining === 0 && saveVersion === 'manual') {
          setSaveState('synced');
        }
      }
      return true;
    },
    [node.title, replayDurableQueue, saveNoteDraft, showTip]
  );

  // 只节流发网请求，不等待网络计时器才开始落盘：每次编辑立即写入 IndexedDB 草稿与待发操作
  const scheduleSave = useCallback(
    (nextBlocks: CanvasBlock[]) => {
      dirtyRef.current = true;
      latestBlocksRef.current = nextBlocks;
      void persistBlocks(node.id, nextBlocks, 'auto');
      // 节流：首次编辑开启 30 秒窗口，窗口内的编辑不再重置计时，到点统一重放最新内容
      if (saveTimerRef.current) return;
      // 若当前笔记已处于版本冲突，仅持续落盘本地草稿，不自动重放触发 409 循环
      const inConflict = useAppStore
        .getState()
        .durableOps.some((o) => o.nodeId === node.id && o.status === 'conflict');
      const syncCfg = loadAppSettings();
      if (!inConflict && syncCfg.autoSyncEnabled) {
        const intervalMs = Math.max(5_000, (syncCfg.autoSyncIntervalSec || 30) * 1000);
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null;
          if (!loadAppSettings().autoSyncEnabled) return;
          void replayDurableQueue({ silent: true }).then(() => {
            const hasOpsForMe = useAppStore
              .getState()
              .durableOps.some((o) => o.nodeId === node.id);
            if (!hasOpsForMe) dirtyRef.current = false;
          });
        }, intervalMs);
      }
    },
    [node.id, persistBlocks, replayDurableQueue]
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
    baseRevisionRef.current = node.noteRevision;
    void (async () => {
      const viewportW = canvasScrollRef.current?.clientWidth || 860;
      const defaultBlockW = Math.max(320, Math.min(1120, viewportW - 64));
      const wk = useAppStore.getState().workspaceKey;
      const draft = wk ? await loadDraft(wk, node.id).catch(() => null) : null;
      const hasPendingOps = useAppStore.getState().durableOps.some((o) => o.nodeId === node.id);

      let resolvedHtml = draft?.contentHtml ?? '';
      let resolvedTitle = draft?.title ?? node.title;
      let loadedOffline = false;

      if (isTempNodeId(node.id) || useAppStore.getState().isOffline) {
        loadedOffline = true;
        if (draft?.baseRevision !== undefined) baseRevisionRef.current = draft.baseRevision;
      } else {
        try {
          const detail = await api.getNode(node.id);
          if (cancelled) return;
          const serverRev = detail.node.noteRevision ?? 0;
          if (!hasPendingOps) {
            resolvedHtml = detail.contentHtml || '';
            resolvedTitle = detail.node.title || node.title;
            baseRevisionRef.current = serverRev;
            if (wk) {
              await saveDraftClean(wk, node.id, {
                title: resolvedTitle,
                contentHtml: resolvedHtml,
                plainText: detail.plainText || '',
                baseRevision: serverRev,
              }).catch(() => {});
            }
          } else if (draft) {
            // 有未同步草稿时优先保留本地草稿，不拿远端 GET 覆盖
            resolvedHtml = draft.contentHtml;
            resolvedTitle = draft.title;
            baseRevisionRef.current = draft.baseRevision ?? serverRev;
          }
        } catch (err) {
          if (cancelled) return;
          if (isOfflineError(err)) {
            loadedOffline = true;
            markOffline('服务端暂不可达，正在使用本地缓存离线编辑');
            if (!draft) {
              showTip('该笔记尚未缓存到本地，暂为空白（连接恢复后将自动同步）');
            }
          } else {
            showTip(err instanceof Error ? err.message : '加载笔记失败', 'error');
            return;
          }
        }
      }

      if (cancelled) return;
      const parsed = parseCanvasHtml(resolvedHtml, defaultBlockW);
      setTitle(resolvedTitle);
      setBlocks(parsed);
      latestBlocksRef.current = parsed;
      lastCommittedSnapshotRef.current = cloneBlocks(parsed);
      setActiveBlockId(parsed[0]?.id ?? null);
      dirtyRef.current = false;
      setLoadedNodeId(node.id);
      setSaveState(loadedOffline || hasPendingOps ? 'saved_local' : 'synced');
      setToolbarTick((t) => t + 1);
    })();

    return () => {
      cancelled = true;
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (snapshotTimerRef.current) {
        window.clearTimeout(snapshotTimerRef.current);
        snapshotTimerRef.current = null;
      }
    };
  }, [node.id, nodeReloadSeq]);

  // 注册可等待的 flushCurrentEditor() 契约：切笔记、返回首页、手动同步前先确认本地事务提交
  useEffect(() => {
    registerEditorFlusher(async () => {
      if (loadedNodeId !== node.id) return true;
      const hadTimer = saveTimerRef.current !== null;
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (pendingLocalWriteRef.current) {
        const ok = await pendingLocalWriteRef.current;
        if (!ok) return false;
      }
      // 无未落盘变更时直接返回，避免手动同步或切换笔记时制造冗余 update 触发冲突/循环同步
      if (!dirtyRef.current && !hadTimer) {
        return true;
      }
      const ok = await persistBlocks(
        node.id,
        latestBlocksRef.current,
        'manual',
        latestTitleRef.current.trim() || node.title,
        false
      );
      if (ok) dirtyRef.current = false;
      return ok;
    });
    return () => registerEditorFlusher(null);
  }, [loadedNodeId, node.id, node.title, persistBlocks, registerEditorFlusher]);

  // Ctrl+S：立即落盘本地草稿并立即重放网络同步，不等 30 秒节流窗口
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      if (loadedNodeId !== node.id) return;
      void (async () => {
        if (saveTimerRef.current) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        if (pendingLocalWriteRef.current) {
          const ok = await pendingLocalWriteRef.current;
          if (!ok) return;
        }
        if (!dirtyRef.current) return;
        const ok = await persistBlocks(
          node.id,
          latestBlocksRef.current,
          'manual',
          latestTitleRef.current.trim() || node.title,
          true
        );
        if (ok) dirtyRef.current = false;
      })();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loadedNodeId, node.id, node.title, persistBlocks]);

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
        // 仅当新建的文本框带初始内容（如拖入图片）时才立即同步；空白框等输入后再同步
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
    // 只落盘本地草稿，网络重放统一交给 30 秒节流窗口，避免失焦就触发一次同步
    await persistBlocks(node.id, latestBlocksRef.current, 'auto', trimmed);
  };

  const uploadAndInsertAttachment = useCallback(
    async (file: File, targetEditor: Editor) => {
      setUploadingImg(true);
      try {
        const res = await api.uploadAttachment(file);
        targetEditor
          .chain()
          .focus()
          .insertContent({
            type: 'fileAttachment',
            attrs: {
              href: res.url,
              fileName: res.fileName,
              size: res.size,
              mimeType: res.mimeType,
            },
          })
          .run();
        showTip(`已插入附件「${res.fileName}」`);
      } catch (err) {
        showTip(err instanceof Error ? err.message : '附件上传失败', 'error');
      } finally {
        setUploadingImg(false);
      }
    },
    [showTip]
  );

  // 接收桌面端原生拖拽转发到当前笔记的图片或附件文件
  useEffect(() => {
    const onInsertFile = (ev: Event) => {
      const detail = (ev as CustomEvent<{ file?: File }>).detail;
      const file = detail?.file;
      if (!file) return;
      const target = getActiveEditor();
      if (!target) return;
      if (file.type.startsWith('image/')) {
        void uploadAndInsertImage(file, target);
      } else {
        void uploadAndInsertAttachment(file, target);
      }
    };
    window.addEventListener('yunshu-editor-insert-file', onInsertFile);
    return () => window.removeEventListener('yunshu-editor-insert-file', onInsertFile);
  }, [getActiveEditor, uploadAndInsertAttachment, uploadAndInsertImage]);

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

  const handleAttachmentPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    const targetEditor = getActiveEditor();
    if (files && files.length > 0 && targetEditor) {
      for (const f of Array.from(files)) {
        if (f.type.startsWith('image/')) {
          await uploadAndInsertImage(f, targetEditor);
        } else {
          await uploadAndInsertAttachment(f, targetEditor);
        }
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
    e.preventDefault();
    e.stopPropagation();

    const stage = canvasStageRef.current;
    const rect = stage?.getBoundingClientRect();
    const x = rect ? Math.max(0, e.clientX - rect.left - 16) : 24;
    const y = rect ? Math.max(0, e.clientY - rect.top - 12) : 24;

    setUploadingImg(true);
    try {
      const tags: string[] = [];
      for (const file of Array.from(files)) {
        if (file.type.startsWith('image/')) {
          const { url } = await api.uploadImage(file);
          tags.push(`<img src="${url}" alt="${file.name || '图片'}" />`);
        } else {
          const res = await api.uploadAttachment(file);
          const safeName = res.fileName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
          tags.push(
            `<a data-yunshu-attachment="1" data-filename="${safeName}" data-size="${res.size}" data-mime="${res.mimeType}" href="${res.url}" target="_blank" rel="noopener noreferrer">📎 ${safeName}</a>`
          );
        }
      }
      if (tags.length > 0) addBlockAt(x, y, tags.join(''));
    } catch (err) {
      showTip(err instanceof Error ? err.message : '拖入文件上传失败', 'error');
    } finally {
      setUploadingImg(false);
    }
  };

  const handleVersionRestored = async (payload: {
    title: string;
    contentHtml: string;
    restoredFromVersion: number;
    noteRevision?: number;
  }) => {
    const viewportW = canvasScrollRef.current?.clientWidth || 860;
    const defaultBlockW = Math.max(320, Math.min(1120, viewportW - 64));
    const parsed = parseCanvasHtml(payload.contentHtml || '', defaultBlockW);
    pushCanvasSnapshot(latestBlocksRef.current, parsed);
    setTitle(payload.title);
    setBlocks(parsed);
    latestBlocksRef.current = parsed;
    lastCommittedSnapshotRef.current = cloneBlocks(parsed);
    setActiveBlockId(parsed[0]?.id ?? null);
    setExternalSyncToken((t) => t + 1);
    dirtyRef.current = false;
    if (payload.noteRevision !== undefined) {
      baseRevisionRef.current = payload.noteRevision;
    }
    const wk = useAppStore.getState().workspaceKey;
    if (wk) {
      const { plainText } = serializeCanvasBlocks(parsed);
      await saveDraftClean(wk, node.id, {
        title: payload.title,
        contentHtml: payload.contentHtml || '',
        plainText,
        baseRevision: payload.noteRevision ?? baseRevisionRef.current,
      }).catch(() => {});
    }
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
      <input
        ref={attachmentInputRef}
        type="file"
        multiple
        onChange={handleAttachmentPick}
        className="hidden"
      />

      {/* 顶部格式工具栏（作用于当前激活的画布文本区域） */}
      <div className="px-3 sm:px-5 py-1.5 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2 bg-white dark:bg-black shrink-0 flex-wrap">
        <div className="flex items-center gap-0.5 flex-wrap">
          <button
            type="button"
            disabled={!canUndo}
            onClick={() => handleUndo()}
            className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0 disabled:opacity-35"
            title="撤销 (Ctrl+Z)"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={() => handleRedo()}
            className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0 disabled:opacity-35 mr-1"
            title="重做 (Ctrl+Y / Ctrl+Shift+Z)"
          >
            <Redo2 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleToolbarAddBlock}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 text-xs font-medium shrink-0 mr-1"
            title="在画布上新增一个独立文本区域（也可直接双击空白处）"
          >
            <PlusSquare className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">文本框</span>
          </button>

          {/* 字体与字号 */}
          <div className="flex items-center gap-1 pl-1 mr-1 border-l border-slate-200 dark:border-neutral-800 shrink-0">
            <select
              aria-label="字体"
              value={String(activeEditor?.getAttributes('textStyle')?.fontFamily || '')}
              onChange={(e) => {
                const val = e.target.value;
                const ed = getActiveEditor();
                if (!ed) return;
                if (val) ed.chain().focus().setFontFamily(val).run();
                else ed.chain().focus().unsetFontFamily().run();
                setToolbarTick((t) => t + 1);
              }}
              className="h-7 px-1.5 text-xs rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-700 dark:text-slate-200 outline-none focus:border-blue-500 max-w-[96px]"
              title="选择字体"
            >
              {FONT_FAMILY_OPTIONS.map((opt) => (
                <option key={opt.label} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              aria-label="字号"
              value={String(activeEditor?.getAttributes('textStyle')?.fontSize || '')}
              onChange={(e) => {
                const val = e.target.value;
                const ed = getActiveEditor();
                if (!ed) return;
                if (val) ed.chain().focus().setFontSize(val).run();
                else ed.chain().focus().unsetFontSize().run();
                setToolbarTick((t) => t + 1);
              }}
              className="h-7 px-1 text-xs rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-700 dark:text-slate-200 outline-none focus:border-blue-500 w-[68px]"
              title="选择字号大小"
            >
              {FONT_SIZE_OPTIONS.map((sz) => (
                <option key={sz || 'default'} value={sz}>
                  {sz || '字号'}
                </option>
              ))}
            </select>
          </div>

          {/* 标题 */}
          <div className="flex items-center gap-0.5 pl-1 mr-1 border-l border-slate-200 dark:border-neutral-800 shrink-0">
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleHeading({ level: 1 }).run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('heading', { level: 1 })
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="一级标题"
            >
              <Heading1 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleHeading({ level: 2 }).run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('heading', { level: 2 })
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="二级标题"
            >
              <Heading2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleHeading({ level: 3 }).run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('heading', { level: 3 })
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="三级标题"
            >
              <Heading3 className="w-4 h-4" />
            </button>
          </div>

          {/* 文本样式：加粗、斜体、下划线、删除线、行内代码 */}
          <div className="flex items-center gap-0.5 pl-1 mr-1 border-l border-slate-200 dark:border-neutral-800 shrink-0">
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleBold().run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('bold')
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="加粗 (Ctrl+B)"
            >
              <Bold className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleItalic().run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('italic')
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="斜体 (Ctrl+I)"
            >
              <Italic className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleUnderline().run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('underline')
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="下划线 (Ctrl+U)"
            >
              <UnderlineIcon className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleStrike().run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('strike')
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="删除线"
            >
              <Strikethrough className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleCode().run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('code')
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="行内代码"
            >
              <Code2 className="w-4 h-4" />
            </button>
          </div>

          {/* 文字颜色 & 背景高亮 */}
          <div ref={colorMenuRef} className="relative flex items-center gap-0.5 pl-1 mr-1 border-l border-slate-200 dark:border-neutral-800 shrink-0">
            <button
              type="button"
              onClick={() => setColorMenuOpen((m) => (m === 'text' ? null : 'text'))}
              className={`p-1.5 rounded flex flex-col items-center justify-center ${
                colorMenuOpen === 'text' ? 'bg-blue-100 dark:bg-blue-950' : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="文字颜色"
            >
              <Baseline
                className="w-4 h-4"
                style={{ color: String(activeEditor?.getAttributes('textStyle')?.color || '') || undefined }}
              />
            </button>

            <button
              type="button"
              onClick={() => setColorMenuOpen((m) => (m === 'highlight' ? null : 'highlight'))}
              className={`p-1.5 rounded ${
                colorMenuOpen === 'highlight' || activeEditor?.isActive('highlight')
                  ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="背景高亮（荧光笔）"
            >
              <Highlighter className="w-4 h-4" />
            </button>

            {colorMenuOpen === 'text' && (
              <div className="absolute left-0 top-full mt-1 z-50 w-52 p-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-xl space-y-2">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>文字颜色</span>
                  <button
                    type="button"
                    onClick={() => {
                      getActiveEditor()?.chain().focus().unsetColor().run();
                      setColorMenuOpen(null);
                      setToolbarTick((t) => t + 1);
                    }}
                    className="text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    恢复默认
                  </button>
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                  {TEXT_COLOR_PRESETS.map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      title={c.label}
                      onClick={() => {
                        getActiveEditor()?.chain().focus().setColor(c.value).run();
                        setColorMenuOpen(null);
                        setToolbarTick((t) => t + 1);
                      }}
                      className="w-7 h-7 rounded-md border border-slate-200 dark:border-neutral-700 hover:scale-110 transition-transform"
                      style={{ backgroundColor: c.value }}
                    />
                  ))}
                </div>
                <label className="flex items-center justify-between pt-1.5 border-t border-slate-100 dark:border-neutral-800 text-[11px] text-slate-500 cursor-pointer">
                  <span>自定义颜色</span>
                  <input
                    type="color"
                    defaultValue={String(activeEditor?.getAttributes('textStyle')?.color || '#2563eb')}
                    onChange={(e) => {
                      getActiveEditor()?.chain().focus().setColor(e.target.value).run();
                      setToolbarTick((t) => t + 1);
                    }}
                    className="w-6 h-5 p-0 border-0 bg-transparent cursor-pointer"
                  />
                </label>
              </div>
            )}

            {colorMenuOpen === 'highlight' && (
              <div className="absolute left-0 top-full mt-1 z-50 w-48 p-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-xl space-y-2">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>背景高亮</span>
                  <button
                    type="button"
                    onClick={() => {
                      getActiveEditor()?.chain().focus().unsetHighlight().run();
                      setColorMenuOpen(null);
                      setToolbarTick((t) => t + 1);
                    }}
                    className="text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    取消高亮
                  </button>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {HIGHLIGHT_COLOR_PRESETS.map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      title={c.label}
                      onClick={() => {
                        getActiveEditor()?.chain().focus().setHighlight({ color: c.value }).run();
                        setColorMenuOpen(null);
                        setToolbarTick((t) => t + 1);
                      }}
                      className="w-8 h-7 rounded-md border border-slate-200 dark:border-neutral-700 hover:scale-110 transition-transform"
                      style={{ backgroundColor: c.value }}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 对齐方式 */}
          <div className="flex items-center gap-0.5 pl-1 mr-1 border-l border-slate-200 dark:border-neutral-800 shrink-0">
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().setTextAlign('left').run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive({ textAlign: 'left' })
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="左对齐"
            >
              <AlignLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().setTextAlign('center').run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive({ textAlign: 'center' })
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="居中对齐"
            >
              <AlignCenter className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().setTextAlign('right').run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive({ textAlign: 'right' })
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="右对齐"
            >
              <AlignRight className="w-4 h-4" />
            </button>
          </div>

          {/* 列表、引用、代码块、分割线 */}
          <div className="flex items-center gap-0.5 pl-1 mr-1 border-l border-slate-200 dark:border-neutral-800 shrink-0">
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleBulletList().run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('bulletList')
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="无序列表"
            >
              <List className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleOrderedList().run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('orderedList')
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="有序列表"
            >
              <ListOrdered className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleTaskList().run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('taskList')
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="待办清单"
            >
              <CheckSquare className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleBlockquote().run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('blockquote')
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="引用块"
            >
              <Quote className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().toggleCodeBlock().run();
                setToolbarTick((t) => t + 1);
              }}
              className={`p-1.5 rounded ${
                activeEditor?.isActive('codeBlock')
                  ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                  : 'hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title="代码块"
            >
              <Code className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => getActiveEditor()?.chain().focus().setHorizontalRule().run()}
              className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900"
              title="插入分割线"
            >
              <Minus className="w-4 h-4" />
            </button>
          </div>

          {/* 媒体与表格 + 清除格式 */}
          <div className="flex items-center gap-0.5 pl-1 border-l border-slate-200 dark:border-neutral-800 shrink-0">
            <button
              type="button"
              disabled={uploadingImg}
              onClick={() => imageInputRef.current?.click()}
              className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-50"
              title="插入图片（支持拖拽角标调整大小，也可直接粘贴或拖入）"
            >
              <ImageIcon className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={uploadingImg}
              onClick={() => attachmentInputRef.current?.click()}
              className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-50"
              title="插入文件附件（也支持 Ctrl+V 直接粘贴文件或拖入画布）"
            >
              <Paperclip className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() =>
                getActiveEditor()?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
              }
              className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900"
              title="插入表格 (3x3)"
            >
              <TableIcon className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                getActiveEditor()?.chain().focus().unsetAllMarks().clearNodes().run();
                setToolbarTick((t) => t + 1);
              }}
              className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-500"
              title="清除选中文字格式"
            >
              <RemoveFormatting className="w-4 h-4" />
            </button>
          </div>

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
          <DocumentFindBar
            containerRef={canvasStageRef}
            contentKey={`${node.id}:${blocks.length}:${saveState}`}
            placeholder="搜索/替换 (Ctrl+F)"
            onReplaceCurrent={(find, replaceWith, caseSensitive, _activeIndex, opts) => {
              if (!find) return false;
              const matchOpts = opts ?? { caseSensitive, wholeWord: false, useRegexp: false };
              const { re } = buildDocumentFindRegExp(find, matchOpts);
              if (!re) return false;
              const singleRe = new RegExp(re.source, matchOpts.caseSensitive ? 'u' : 'iu');
              let replaced = false;
              const nextBlocks = latestBlocksRef.current.map((b) => {
                if (replaced) return b;
                const doc = new DOMParser().parseFromString(b.html, 'text/html');
                const walker = document.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
                let cur = walker.nextNode();
                while (cur && !replaced) {
                  const val = cur.textContent || '';
                  if (singleRe.test(val)) {
                    cur.textContent = matchOpts.useRegexp
                      ? val.replace(singleRe, replaceWith)
                      : val.replace(singleRe, () => replaceWith);
                    replaced = true;
                  }
                  cur = walker.nextNode();
                }
                return replaced ? { ...b, html: doc.body.innerHTML } : b;
              });
              if (replaced) {
                setBlocks(nextBlocks);
                latestBlocksRef.current = nextBlocks;
                dirtyRef.current = true;
                scheduleSave(nextBlocks);
                showTip('已替换当前匹配项');
              }
              return replaced;
            }}
            onReplaceAll={(find, replaceWith, caseSensitive, opts) => {
              if (!find) return 0;
              const matchOpts = opts ?? { caseSensitive, wholeWord: false, useRegexp: false };
              const { re } = buildDocumentFindRegExp(find, matchOpts);
              if (!re) return 0;
              let total = 0;
              const nextBlocks = latestBlocksRef.current.map((b) => {
                const doc = new DOMParser().parseFromString(b.html, 'text/html');
                const walker = document.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
                let cur = walker.nextNode();
                let blockChanged = false;
                while (cur) {
                  const val = cur.textContent || '';
                  re.lastIndex = 0;
                  const m = val.match(re);
                  if (m && m.length > 0) {
                    total += m.length;
                    re.lastIndex = 0;
                    cur.textContent = matchOpts.useRegexp
                      ? val.replace(re, replaceWith)
                      : val.replace(re, () => replaceWith);
                    blockChanged = true;
                  }
                  cur = walker.nextNode();
                }
                return blockChanged ? { ...b, html: doc.body.innerHTML } : b;
              });
              if (total > 0) {
                setBlocks(nextBlocks);
                latestBlocksRef.current = nextBlocks;
                dirtyRef.current = true;
                scheduleSave(nextBlocks);
                showTip(`已全部替换 ${total} 处`);
              }
              return total;
            }}
          />
          {uploadingImg && <span className="text-blue-600 dark:text-blue-400">文件上传中...</span>}
          {(() => {
            const nodeOps = durableOps.filter((o) => o.nodeId === node.id);
            const hasConflict = nodeOps.some((o) => o.status === 'conflict');
            const hasFailed = nodeOps.some((o) => o.status === 'failed' || o.status === 'blocked');
            const hasPending = nodeOps.length > 0;
            let text = '● 已同步';
            let cls = 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300';
            if (saveState === 'local_error') {
              text = '● 本地保存失败';
              cls = 'bg-red-50 text-red-700 dark:bg-red-950/70 dark:text-red-300';
            } else if (saveState === 'saving_local') {
              text = '○ 正在保存到本机...';
              cls = 'bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300';
            } else if (hasConflict) {
              text = '● 存在冲突';
              cls = 'bg-red-50 text-red-700 dark:bg-red-950/70 dark:text-red-300';
            } else if (hasFailed) {
              text = '● 同步失败';
              cls = 'bg-red-50 text-red-700 dark:bg-red-950/70 dark:text-red-300';
            } else if (authExpired) {
              text = '● 等待登录';
              cls = 'bg-amber-50 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300';
            } else if (needsServerUpgrade) {
              text = '● 需升级服务端';
              cls = 'bg-red-50 text-red-700 dark:bg-red-950/70 dark:text-red-300';
            } else if (hasPending || saveState === 'saved_local' || isOffline) {
              text = '● 已保存在本机，待同步';
              cls = 'bg-amber-50 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300';
            }
            return (
              <button
                type="button"
                onClick={() => setSyncDrawerOpen(true)}
                className={`px-2 py-0.5 rounded-full font-medium whitespace-nowrap ${cls}`}
                title="点击打开同步中心查看详情"
              >
                {text}
              </button>
            );
          })()}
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

      {/* 内联版本冲突解决横幅：直接提供「使用本地 / 使用服务端」选项 */}
      {(() => {
        const conflictOp = durableOps.find((o) => o.nodeId === node.id && o.status === 'conflict');
        if (!conflictOp) return null;
        return (
          <div className="px-3 sm:px-5 py-2 border-b border-red-200 dark:border-red-900/70 bg-red-50/90 dark:bg-red-950/40 flex items-center justify-between gap-2 flex-wrap text-xs shrink-0">
            <div className="flex items-center gap-2 text-red-800 dark:text-red-200 min-w-0">
              <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
              <span>检测到版本冲突：云端已有更新版本，本地修改已保留。请选择处理方式：</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={resolvingConflict || isOffline}
                onClick={async () => {
                  setResolvingConflict(true);
                  try {
                    await resolveConflictUseLocal(conflictOp.opId);
                  } finally {
                    setResolvingConflict(false);
                  }
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                使用本地
              </button>
              <button
                type="button"
                disabled={resolvingConflict || isOffline}
                onClick={async () => {
                  setResolvingConflict(true);
                  try {
                    await resolveConflictUseServer(conflictOp.opId);
                  } finally {
                    setResolvingConflict(false);
                  }
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium disabled:opacity-50"
              >
                <CloudDownload className="w-3.5 h-3.5" />
                使用服务端
              </button>
              <button
                type="button"
                onClick={() => setSyncDrawerOpen(true)}
                className="px-2 py-1 rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-100/70 dark:hover:bg-red-900/40"
              >
                更多选项
              </button>
            </div>
          </div>
        );
      })()}

      {/* 固定在画布上方的笔记标题区 */}
      <div className="px-4 sm:px-6 lg:px-8 pt-4 pb-2.5 border-b border-slate-100 dark:border-neutral-900 shrink-0 bg-white dark:bg-black flex items-baseline justify-between gap-4">
        <input
          type="text"
          value={title}
          onChange={(e) => {
            dirtyRef.current = true;
            setTitle(e.target.value);
          }}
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
        onClick={(e) => {
          const anchor = (e.target as HTMLElement | null)?.closest('a');
          if (anchor) {
            const href = anchor.getAttribute('href') || '';
            if (href.startsWith('yunshu://')) {
              e.preventDefault();
              e.stopPropagation();
              handleYunshuUri(href);
            }
          }
        }}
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
          className="relative isolate z-0 w-full h-full mx-4 sm:mx-6 lg:mx-8 my-4"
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
                onSelectionChange={() => setToolbarTick((t) => t + 1)}
                onContentChange={handleContentChange}
                onGeometryChange={handleGeometryChange}
                onDeleteBlock={handleDeleteBlock}
                onUploadImage={uploadAndInsertImage}
                onUploadAttachment={uploadAndInsertAttachment}
              />
            ))}
        </div>
      </div>

      <KnowledgeFooterBar
        nodeId={node.id}
        nodeTitle={title || node.title}
        contentVersionKey={`${node.id}:${saveState}:${blocks.length}`}
      />

      <NoteHistoryDrawer
        open={historyOpen}
        nodeId={node.id}
        currentTitle={title || node.title}
        baseRevision={baseRevisionRef.current}
        hasPendingDraft={durableOps.some((o) => o.nodeId === node.id)}
        onClose={() => setHistoryOpen(false)}
        onRestored={(res) => void handleVersionRestored(res)}
      />
    </div>
  );
};
