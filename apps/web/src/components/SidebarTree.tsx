import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  ChevronDown,
  ChevronsDownUp,
  Files,
  ChevronRight,
  CloudUpload,
  CornerLeftUp,
  Edit3,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Link2,
  Inbox,
  Pin,
  Plus,
  HardDrive,
  LogIn,
  Search,
  Settings,
  X,
  Trash2,
  Upload,
} from 'lucide-react';
import type { NodeMeta, NodeSortBy, NodeTreeItem, NodeType, WorkspaceSection } from '@yunshu/shared';
import { api, sha256File } from '../lib/api';
import { LOCAL_MD_LINKS_CHANGED_EVENT, listLocalMarkdownLinks, revealLocalMarkdownInExplorer, type LocalMarkdownLink } from '../lib/localMdSync';
import { openLocalFileEntryFromDisk } from '../lib/localFileOpen';
import { markdownToHtml } from '../lib/markdown';
import { useAppStore } from '../store/useAppStore';
import { useUploadProgressStore } from '../store/useUploadProgressStore';
import { putFileWithProgress } from '../lib/uploadProgress';
import { ConfirmDialog, MoveNodeDialog, type MoveFolderOption } from './AppDialog';
import { LocalFolderExplorer } from './LocalFolderExplorer';

function NodeIcon({ type }: { type: NodeType }) {
  switch (type) {
    case 'folder':
      return <Folder className="w-4 h-4 text-slate-500 shrink-0" />;
    case 'markdown':
      return <FileCode2 className="w-4 h-4 text-purple-600 shrink-0" />;
    case 'docx':
      return <FileText className="w-4 h-4 text-blue-600 shrink-0" />;
    case 'xlsx':
      return <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />;
    case 'pdf':
      return <FileText className="w-4 h-4 text-red-600 shrink-0" />;
    default:
      return <FileText className="w-4 h-4 text-slate-600 shrink-0" />;
  }
}

interface ContextMenuState {
  x: number;
  y: number;
  node: NodeTreeItem | null;
}

interface PointerDragState {
  sourceNode: NodeMeta;
  x: number;
  y: number;
  /** 目标目录 ID；null 表示根目录；undefined 表示尚未悬停在有效投放区 */
  targetParentId: string | null | undefined;
  /** 高亮显示的节点 ID（悬停目录或其父目录） */
  highlightNodeId: string | null;
  /** 是否悬停在根目录投放区 */
  highlightRoot: boolean;
  /** 投放提示与合法性 */
  targetLabel: string;
  status: 'valid' | 'same' | 'invalid' | 'idle';
}

export const SidebarTree: React.FC<{ touchFriendly?: boolean }> = ({ touchFriendly = false }) => {
  const nodes = useAppStore((s) => s.nodes);
  const notesTree = useAppStore((s) => s.notesTree);
  const docsTree = useAppStore((s) => s.docsTree);
  const activeTab = useAppStore((s) => s.activeTab);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const nodeSortBy = useAppStore((s) => s.nodeSortBy);
  const nodeSortOrder = useAppStore((s) => s.nodeSortOrder);
  const setNodeSort = useAppStore((s) => s.setNodeSort);
  const activeNodeId = useAppStore((s) => s.activeNodeId);
  const expandedIds = useAppStore((s) => s.expandedIds);
  const selectNode = useAppStore((s) => s.selectNode);
  const toggleExpand = useAppStore((s) => s.toggleExpand);
  const setAllExpanded = useAppStore((s) => s.setAllExpanded);

  const currentTree = activeTab === 'docs' ? docsTree : notesTree;
  const noteCount = useMemo(
    () => nodes.filter((n) => n.section !== 'docs' && n.nodeType !== 'folder').length,
    [nodes]
  );
  const docCount = useMemo(
    () => nodes.filter((n) => n.section === 'docs' && n.nodeType !== 'folder').length,
    [nodes]
  );
  const loadTree = useAppStore((s) => s.loadTree);
  const setSearchOpen = useAppStore((s) => s.setSearchOpen);
  const setTrashOpen = useAppStore((s) => s.setTrashOpen);
  const showTip = useAppStore((s) => s.showTip);
  const flushCurrentEditor = useAppStore((s) => s.flushCurrentEditor);
  const createNodeDurable = useAppStore((s) => s.createNodeDurable);
  const updateNodeMetaDurable = useAppStore((s) => s.updateNodeMetaDurable);
  const moveNodeDurable = useAppStore((s) => s.moveNodeDurable);
  const deleteNodeDurable = useAppStore((s) => s.deleteNodeDurable);
  const setInboxOpen = useAppStore((s) => s.setInboxOpen);
  const inboxPendingCount = useAppStore((s) => s.inboxPendingCount);
  const workspaceKey = useAppStore((s) => s.workspaceKey);
  const localMdConflicts = useAppStore((s) => s.localMdConflicts);
  const locateNodeId = useAppStore((s) => s.locateNodeId);
  const [localLinkVersion, setLocalLinkVersion] = useState(0);

  useEffect(() => {
    const onLinksChanged = () => setLocalLinkVersion((v) => v + 1);
    window.addEventListener(LOCAL_MD_LINKS_CHANGED_EVENT, onLinksChanged);
    return () => window.removeEventListener(LOCAL_MD_LINKS_CHANGED_EVENT, onLinksChanged);
  }, []);

  const localLinkMap = useMemo(() => {
    void localLinkVersion;
    const map = new Map<string, LocalMarkdownLink>();
    for (const link of listLocalMarkdownLinks(workspaceKey)) {
      map.set(link.nodeId, link);
    }
    return map;
  }, [workspaceKey, localLinkVersion]);

  const handleRevealLocalDir = async (localPath: string) => {
    try {
      await revealLocalMarkdownInExplorer(localPath);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '打开本地目录失败', 'error');
    }
  };
  const clearLocateNode = useAppStore((s) => s.clearLocateNode);

  // 内部节点拖拽（基于 Pointer Events，兼容 Windows WebView2 / 浏览器 / 安卓触控）
  const [pointerDrag, setPointerDrag] = useState<PointerDragState | null>(null);
  // 外部系统文件拖入上传状态（基于 HTML5 Drag & Drop）
  const [fileDropNodeId, setFileDropNodeId] = useState<string | null>(null);
  const isOffline = useAppStore((s) => s.isOffline);
  const [fileDropRoot, setFileDropRoot] = useState(false);
  const localTabActive = useAppStore((s) => s.localNavActive);
  const setLocalTabActive = useAppStore((s) => s.setLocalNavActive);
  const localOpenedFiles = useAppStore((s) => s.localOpenedFiles);
  const removeLocalOpenedFile = useAppStore((s) => s.removeLocalOpenedFile);
  const clearLocalOpenedFiles = useAppStore((s) => s.clearLocalOpenedFiles);

  const user = useAppStore((s) => s.user);
  const localOnlyMode = useAppStore((s) => s.localOnlyMode);
  const exitLocalOnlyMode = useAppStore((s) => s.exitLocalOnlyMode);
  const isPureLocal = localOnlyMode && !user;
  const homeVisible = useAppStore((s) => s.homeVisible);

  // 导航树选中状态与分区自动跟随当前激活文档（含切换多 Tab、本地文件、双链与搜索跳转）
  useEffect(() => {
    if (homeVisible || !activeNodeId) return;
    if (activeNodeId.startsWith('local:')) {
      setLocalTabActive(true);
      return;
    }
    setLocalTabActive(false);
    window.setTimeout(() => {
      const container = treeScrollRef.current;
      if (!container) return;
      const el = container.querySelector(`[data-drop-node-id="${activeNodeId}"]`) as HTMLElement | null;
      el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 60);
  }, [activeNodeId, homeVisible, setLocalTabActive]);


  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [localFileContextMenu, setLocalFileContextMenu] = useState<{
    x: number;
    y: number;
    localPath: string;
    fileName: string;
    kind: string;
    isActive: boolean;
  } | null>(null);

  // 美化弹窗状态：重命名、移动到目录、删除确认、退出登录确认
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState<string>('');
  const inlineInputRef = useRef<HTMLInputElement>(null);
  const inlineRenameDoneRef = useRef(false);
  const [moveTarget, setMoveTarget] = useState<NodeMeta | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadParentRef = useRef<string | null>(null);
  const treeScrollRef = useRef<HTMLDivElement>(null);
  const justDraggedRef = useRef(false);
  const autoExpandTimerRef = useRef<{ folderId: string; timer: number } | null>(null);



  const moveFolderOptions = useMemo<MoveFolderOption[]>(() => {
    const opts: MoveFolderOption[] = [{ id: null, title: '根目录', depth: 0 }];
    if (!moveTarget) return opts;
    const walk = (items: NodeTreeItem[], depth: number) => {
      for (const it of items) {
        if (it.nodeType !== 'folder') continue;
        // 禁止选择自身或自身子目录
        if (it.id === moveTarget.id || it.path.startsWith(moveTarget.path)) continue;
        opts.push({ id: it.id, title: it.title, depth });
        if (it.children.length > 0) walk(it.children, depth + 1);
      }
    };
    walk(currentTree, 1);
    return opts;
  }, [currentTree, moveTarget]);

  // 防止拖入外部文件时浏览器直接打开文件导致离开应用
  useEffect(() => {
    const prevent = (e: DragEvent) => {
      if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
      }
    };
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', prevent);
    return () => {
      window.removeEventListener('dragover', prevent);
      window.removeEventListener('drop', prevent);
    };
  }, []);

  const startInlineRename = useCallback(
    (node: { id: string; title: string; section?: WorkspaceSection }) => {
      const state = useAppStore.getState();
      if (state.localNavActive) {
        state.setLocalNavActive(false);
      }
      if (node.section && state.activeTab !== node.section) {
        state.setActiveTab(node.section);
      }
      // 确保祖先目录已展开，使节点在目录树中可见
      const byId = new Map(state.nodes.map((n) => [n.id, n]));
      let cur = byId.get(node.id);
      while (cur && cur.parentId) {
        if (!state.expandedIds[cur.parentId]) {
          state.toggleExpand(cur.parentId);
        }
        cur = byId.get(cur.parentId);
      }
      inlineRenameDoneRef.current = false;
      setEditingNodeId(node.id);
      setEditingTitle(node.title);
    },
    []
  );

  useEffect(() => {
    if (!editingNodeId) return;
    const frame = requestAnimationFrame(() => {
      const input = inlineInputRef.current;
      if (input) {
        input.focus();
        input.select();
        input.scrollIntoView({ block: 'nearest' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [editingNodeId]);

  // F2 快捷键直接行内重命名当前选中的目录或笔记
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'F2') return;
      const el = document.activeElement as HTMLElement | null;
      const inInput =
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.isContentEditable ||
          Boolean(el.closest('.ProseMirror')));
      if (inInput) return;

      const state = useAppStore.getState();
      if (state.localNavActive) return;
      const active = state.nodes.find((n) => n.id === state.activeNodeId);
      if (!active) return;
      e.preventDefault();
      startInlineRename(active);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [startInlineRename]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!localFileContextMenu) return;
    const close = () => setLocalFileContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLocalFileContextMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [localFileContextMenu]);

  useEffect(() => {
    if (localTabActive) setContextMenu(null);
  }, [localTabActive]);

  useEffect(() => {
    if (!locateNodeId) return;
    const t = window.setTimeout(() => {
      const row = treeScrollRef.current?.querySelector(`[data-drop-node-id="${locateNodeId}"]`) as HTMLElement | null;
      if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => clearLocateNode(), 1800);
    }, 80);
    return () => window.clearTimeout(t);
  }, [locateNodeId, clearLocateNode]);

  const executeMoveNode = useCallback(
    async (sourceNode: NodeMeta, newParentId: string | null) => {
      if (sourceNode.parentId === newParentId) return;
      const allNodes = useAppStore.getState().nodes;
      const targetFolder = newParentId ? allNodes.find((n) => n.id === newParentId) : null;
      if (targetFolder && (targetFolder.id === sourceNode.id || targetFolder.path.startsWith(sourceNode.path))) {
        showTip('不能将目录移动到自身或子目录下', 'error');
        return;
      }
      try {
        await moveNodeDurable(sourceNode.id, newParentId);
        if (newParentId && !useAppStore.getState().expandedIds[newParentId]) {
          toggleExpand(newParentId);
        }
      } catch (err) {
        showTip(err instanceof Error ? err.message : '移动节点失败', 'error');
      }
    },
    [moveNodeDurable, showTip, toggleExpand]
  );

  // 根据指针坐标解析当前悬停的投放目标（零闪烁、兼容 WebView2 / 触控）
  const evaluateDropTarget = useCallback((sourceNode: NodeMeta, clientX: number, clientY: number): Omit<PointerDragState, 'sourceNode' | 'x' | 'y'> => {
    const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    if (!el) {
      return { targetParentId: undefined, highlightNodeId: null, highlightRoot: false, targetLabel: '拖到目标目录松开', status: 'idle' };
    }

    const allNodes = useAppStore.getState().nodes;

    // 1. 悬停在顶部「移至根目录」浮层
    if (el.closest('[data-drop-root="true"]')) {
      if (sourceNode.parentId === null) {
        return { targetParentId: null, highlightNodeId: null, highlightRoot: true, targetLabel: '已在根目录', status: 'same' };
      }
      return { targetParentId: null, highlightNodeId: null, highlightRoot: true, targetLabel: '移至「根目录」', status: 'valid' };
    }

    // 2. 悬停在某个目录树节点行上
    const nodeRow = el.closest('[data-drop-node-id]') as HTMLElement | null;
    if (nodeRow) {
      const hoveredId = nodeRow.dataset.dropNodeId;
      const hoveredNode = hoveredId ? allNodes.find((n) => n.id === hoveredId) : undefined;
      if (hoveredNode) {
        // 拖到目录上 -> 移入该目录；拖到文档/笔记上 -> 移入该文档/笔记所在的目录
        const destParentId = hoveredNode.nodeType === 'folder' ? hoveredNode.id : hoveredNode.parentId;
        const destFolder = destParentId ? allNodes.find((n) => n.id === destParentId) : null;

        if (destFolder && (destFolder.id === sourceNode.id || destFolder.path.startsWith(sourceNode.path))) {
          return {
            targetParentId: destParentId,
            highlightNodeId: destFolder.id,
            highlightRoot: false,
            targetLabel: '不能移动到自身或子目录',
            status: 'invalid',
          };
        }

        if (destParentId === sourceNode.parentId) {
          return {
            targetParentId: destParentId,
            highlightNodeId: destFolder ? destFolder.id : null,
            highlightRoot: destParentId === null,
            targetLabel: destFolder ? `已在「${destFolder.title}」中` : '已在根目录',
            status: 'same',
          };
        }

        return {
          targetParentId: destParentId,
          highlightNodeId: destFolder ? destFolder.id : null,
          highlightRoot: destParentId === null,
          targetLabel: destFolder ? `移动到「${destFolder.title}」` : '移至「根目录」',
          status: 'valid',
        };
      }
    }

    // 3. 悬停在目录树空白区域 -> 移至根目录
    if (el.closest('[data-drop-tree-area="true"]')) {
      if (sourceNode.parentId === null) {
        return { targetParentId: null, highlightNodeId: null, highlightRoot: true, targetLabel: '已在根目录', status: 'same' };
      }
      return { targetParentId: null, highlightNodeId: null, highlightRoot: true, targetLabel: '移至「根目录」', status: 'valid' };
    }

    return { targetParentId: undefined, highlightNodeId: null, highlightRoot: false, targetLabel: '拖到左侧目录松开', status: 'idle' };
  }, []);

  const clearAutoExpandTimer = () => {
    if (autoExpandTimerRef.current) {
      window.clearTimeout(autoExpandTimerRef.current.timer);
      autoExpandTimerRef.current = null;
    }
  };

  // 启动内部节点指针拖拽（PC 鼠标移动 6px 即触发；触控长按 350ms 触发，不干扰列表滚动）
  const startNodePointerDrag = (e: React.PointerEvent, item: NodeTreeItem) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;

    const startX = e.clientX;
    const startY = e.clientY;
    const isTouch = e.pointerType === 'touch';
    let active = false;
    let latestState: PointerDragState | null = null;
    let longPressTimer: number | null = null;

    const activateDrag = (x: number, y: number) => {
      if (active) return;
      active = true;
      document.body.style.userSelect = 'none';
      const evalRes = evaluateDropTarget(item, x, y);
      latestState = { sourceNode: item, x, y, ...evalRes };
      setPointerDrag(latestState);
    };

    if (isTouch) {
      longPressTimer = window.setTimeout(() => {
        activateDrag(startX, startY);
      }, 350);
    }

    const onPointerMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const dist = Math.hypot(dx, dy);

      if (!active) {
        if (isTouch) {
          // 触控在长按激活前发生明显滑动 -> 视为正常滚动，取消拖拽
          if (dist > 8 && longPressTimer !== null) {
            window.clearTimeout(longPressTimer);
            longPressTimer = null;
            cleanup();
          }
          return;
        }
        if (dist < 6) return;
        activateDrag(ev.clientX, ev.clientY);
      }

      if (ev.cancelable) ev.preventDefault();

      // 靠近目录树顶部/底部边缘时自动滚动
      const scrollEl = treeScrollRef.current;
      if (scrollEl) {
        const rect = scrollEl.getBoundingClientRect();
        if (ev.clientY < rect.top + 36) {
          scrollEl.scrollTop -= 12;
        } else if (ev.clientY > rect.bottom - 36) {
          scrollEl.scrollTop += 12;
        }
      }

      const evalRes = evaluateDropTarget(item, ev.clientX, ev.clientY);
      latestState = { sourceNode: item, x: ev.clientX, y: ev.clientY, ...evalRes };
      setPointerDrag(latestState);

      // 悬停在折叠目录上 550ms 自动展开，方便直接拖入子目录
      const targetFolderId = evalRes.highlightNodeId;
      if (
        targetFolderId &&
        evalRes.status === 'valid' &&
        !useAppStore.getState().expandedIds[targetFolderId]
      ) {
        if (autoExpandTimerRef.current?.folderId !== targetFolderId) {
          clearAutoExpandTimer();
          autoExpandTimerRef.current = {
            folderId: targetFolderId,
            timer: window.setTimeout(() => {
              if (!useAppStore.getState().expandedIds[targetFolderId]) {
                toggleExpand(targetFolderId);
              }
              autoExpandTimerRef.current = null;
            }, 550),
          };
        }
      } else {
        clearAutoExpandTimer();
      }
    };

    const cleanup = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      clearAutoExpandTimer();
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && active) {
        cleanup();
        setPointerDrag(null);
      }
    };

    const onPointerCancel = () => {
      cleanup();
      setPointerDrag(null);
    };

    const onPointerUp = () => {
      const finalDrag = latestState;
      const wasActive = active;
      cleanup();
      setPointerDrag(null);

      if (wasActive) {
        justDraggedRef.current = true;
        window.setTimeout(() => {
          justDraggedRef.current = false;
        }, 80);

        if (finalDrag && finalDrag.status === 'valid' && finalDrag.targetParentId !== undefined) {
          void executeMoveNode(finalDrag.sourceNode, finalDrag.targetParentId);
        } else if (finalDrag && finalDrag.status === 'invalid') {
          showTip('不能将目录移动到自身或子目录下', 'error');
        }
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
  };

  const handleCreate = async (
    nodeType: NodeType,
    explicitParentId?: string | null,
    explicitSection?: WorkspaceSection
  ) => {
    const targetSection: WorkspaceSection = explicitSection ?? activeTab;
    const parentId = explicitParentId ?? null;
    const defaultTitle =
      nodeType === 'folder' ? '新建目录' : nodeType === 'markdown' ? '未命名 Markdown' : '未命名笔记';
    try {
      const created = await createNodeDurable({
        parentId,
        title: defaultTitle,
        nodeType,
        section: targetSection,
      });
      if (parentId && !expandedIds[parentId]) toggleExpand(parentId);
      selectNode(created.id, { recordRecent: nodeType !== 'folder' });
    } catch (err) {
      showTip(err instanceof Error ? err.message : '新建失败', 'error');
    }
  };

  const uploadFilesToParent = async (files: FileList | File[], parentId: string | null) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    const uploadStore = useUploadProgressStore.getState();
    const taskItems = list.map((file, idx) => ({
      id: `sidebar-${Date.now()}-${idx}`,
      fileName: file.name,
      fileSize: file.size,
      file,
    }));
    const batchId = uploadStore.startBatch(
      list.length === 1 ? '正在上传文件' : `正在上传 ${list.length} 个文件`,
      taskItems.map(({ id, fileName, fileSize }) => ({ id, fileName, fileSize }))
    );
    let successCount = 0;
    let lastCreatedId: string | null = null;
    try {
      for (const task of taskItems) {
        const { id, file } = task;
        const lower = file.name.toLowerCase();
        try {
          if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
            uploadStore.updateItem(id, { status: 'uploading', stage: '读取内容', progress: 25 });
            const text = await file.text();
            const html = markdownToHtml(text);
            const targetParent = activeTab === 'notes' ? parentId : null;
            uploadStore.updateItem(id, { stage: '保存到云端', progress: 65 });
            const created = await api.createNode({
              parentId: targetParent,
              title: file.name.replace(/\.(md|markdown)$/i, ''),
              nodeType: 'markdown',
              section: 'notes',
              contentHtml: html,
              plainText: text,
            });
            lastCreatedId = created.node.id;
            successCount += 1;
            uploadStore.updateItem(id, { status: 'done', stage: '已完成', progress: 100 });
            continue;
          }

          const nodeType: NodeType =
            lower.endsWith('.xlsx') || lower.endsWith('.xls')
              ? 'xlsx'
              : lower.endsWith('.pdf')
              ? 'pdf'
              : 'docx';

          const targetParent = activeTab === 'docs' ? parentId : null;
          uploadStore.updateItem(id, { status: 'uploading', stage: '创建文档', progress: 10 });
          const created = await api.createNode({
            parentId: targetParent,
            title: file.name,
            nodeType,
            section: 'docs',
          });

          uploadStore.updateItem(id, { stage: '校验文件', progress: 22 });
          const hash = await sha256File(file);
          const mimeType = file.type || 'application/octet-stream';
          const presign = await api.presignFile({
            nodeId: created.node.id,
            fileName: file.name,
            fileSize: file.size,
            sha256: hash,
            mimeType,
          });

          if (!presign.alreadyExists && presign.uploadUrl) {
            uploadStore.updateItem(id, { stage: '上传中', progress: 30 });
            await putFileWithProgress(presign.uploadUrl, file, mimeType, (loaded, total) => {
              const pct = 30 + (loaded / Math.max(1, total)) * 60;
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
            mimeType,
            fileSize: file.size,
            sha256: hash,
            deviceName: '桌面/Web 端',
          });

          lastCreatedId = created.node.id;
          successCount += 1;
          uploadStore.updateItem(id, { status: 'done', stage: '已完成', progress: 100 });
        } catch (err) {
          uploadStore.updateItem(id, {
            status: 'error',
            stage: '失败',
            error: err instanceof Error ? err.message : '上传文件失败',
          });
        }
      }
      if (successCount > 0) {
        await loadTree();
        if (parentId && !expandedIds[parentId]) toggleExpand(parentId);
        if (lastCreatedId) selectNode(lastCreatedId);
        showTip(`已成功上传 ${successCount} 个文件`);
      }
    } finally {
      uploadStore.finishBatch(batchId);
    }
  };

  const triggerUpload = (explicitParentId?: string | null) => {
    uploadParentRef.current = explicitParentId ?? null;
    fileInputRef.current?.click();
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      await uploadFilesToParent(e.target.files, uploadParentRef.current);
    }
    e.target.value = '';
  };

  const cancelInlineRename = () => {
    inlineRenameDoneRef.current = true;
    setEditingNodeId(null);
  };

  const commitInlineRename = async () => {
    if (inlineRenameDoneRef.current || !editingNodeId) return;
    inlineRenameDoneRef.current = true;
    const targetId = editingNodeId;
    const nextTitle = editingTitle.trim();
    const targetNode = nodes.find((n) => n.id === targetId);
    setEditingNodeId(null);
    if (!targetNode || !nextTitle || nextTitle === targetNode.title) return;
    try {
      await updateNodeMetaDurable(targetId, { title: nextTitle });
    } catch (err) {
      showTip(err instanceof Error ? err.message : '重命名失败', 'error');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const idToDelete = deleteTarget.id;
    setDeleteTarget(null);
    try {
      await deleteNodeDurable(idToDelete);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '删除失败', 'error');
    }
  };

  const handleTogglePin = async (item: NodeTreeItem) => {
    try {
      await updateNodeMetaDurable(item.id, { isPinned: !item.isPinned });
    } catch (err) {
      showTip(err instanceof Error ? err.message : '置顶操作失败', 'error');
    }
  };

  const handleMoveToRoot = async (item: NodeMeta) => {
    await executeMoveNode(item, null);
  };

  const isExternalFileDrag = (e: React.DragEvent): boolean =>
    Array.from(e.dataTransfer.types).includes('Files');

  const handleFileDropOnNode = async (e: React.DragEvent, targetItem: NodeTreeItem) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setFileDropNodeId(null);
    setFileDropRoot(false);

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const uploadTargetId = targetItem.nodeType === 'folder' ? targetItem.id : targetItem.parentId;
      await uploadFilesToParent(e.dataTransfer.files, uploadTargetId);
    }
  };

  const handleFileDropOnRoot = async (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setFileDropRoot(false);
    setFileDropNodeId(null);

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await uploadFilesToParent(e.dataTransfer.files, null);
    }
  };

  const openContextMenu = (e: React.MouseEvent, node: NodeTreeItem | null) => {
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 192;
    const menuHeight = node ? 290 : 190;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 8);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 8);
    setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), node });
  };

  const renderItem = (item: NodeTreeItem, depth: number) => {
    const isExpanded = Boolean(expandedIds[item.id]);
    const isActive = !homeVisible && activeNodeId === item.id;
    const isDraggingSource = pointerDrag?.sourceNode.id === item.id;
    const isMoveDropTarget = pointerDrag?.highlightNodeId === item.id;
    const isMoveInvalid = isMoveDropTarget && pointerDrag?.status === 'invalid';
    const isFileDropTarget = fileDropNodeId === item.id;
    const isLocated = locateNodeId === item.id;
    const hasChildren = item.children.length > 0;

    return (
      <div key={item.id}>
        <div
          data-drop-node-id={item.id}
          data-drop-folder-id={item.nodeType === 'folder' ? item.id : (item.parentId ?? '')}
          onPointerDown={(e) => {
            if (editingNodeId === item.id) return;
            startNodePointerDrag(e, item);
          }}
          onDragOver={(e) => {
            if (!isExternalFileDrag(e)) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'copy';
            setFileDropRoot(false);
            setFileDropNodeId(item.id);
          }}
          onDragLeave={(e) => {
            if (!isExternalFileDrag(e)) return;
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setFileDropNodeId((cur) => (cur === item.id ? null : cur));
            }
          }}
          onDrop={(e) => void handleFileDropOnNode(e, item)}
          onContextMenu={(e) => openContextMenu(e, item)}
          onClick={() => {
            if (editingNodeId === item.id) return;
            if (justDraggedRef.current) return;
            if (item.id === activeNodeId) return;
            void flushCurrentEditor().then((ok) => {
              if (ok) selectNode(item.id, { recordRecent: item.nodeType !== 'folder' });
            });
          }}
          style={{ paddingLeft: `${depth * 16 + 10}px` }}
          className={`group relative flex items-center gap-1.5 ${
            touchFriendly ? 'py-2.5 text-sm' : 'py-1.5 text-[13.5px]'
          } pr-2 cursor-pointer rounded-md mx-1.5 select-none transition-colors overflow-hidden ${
            isDraggingSource ? 'opacity-40' : ''
          } ${
            isActive
              ? 'bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-200 font-semibold'
              : 'hover:bg-slate-200/60 dark:hover:bg-neutral-900 text-slate-700 dark:text-slate-300'
          } ${
            isFileDropTarget
              ? 'ring-2 ring-emerald-500 bg-emerald-50 dark:bg-emerald-950/50'
              : isMoveInvalid
              ? 'ring-2 ring-red-500 bg-red-50 dark:bg-red-950/50'
              : isMoveDropTarget || isLocated
              ? 'ring-2 ring-blue-500 bg-blue-50 dark:bg-blue-950/50'
              : ''
          }`}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleExpand(item.id);
            }}
            className="w-4 h-4 flex items-center justify-center text-slate-400 hover:text-slate-700 shrink-0"
            title={isExpanded ? '折叠子级' : '展开子级'}
          >
            {hasChildren || item.nodeType === 'folder' ? (
              isExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )
            ) : (
              <span className="w-3.5" />
            )}
          </button>

          <NodeIcon type={item.nodeType} />
          {editingNodeId === item.id ? (
            <input
              ref={inlineInputRef}
              type="text"
              value={editingTitle}
              onChange={(e) => setEditingTitle(e.target.value)}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  void commitInlineRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelInlineRename();
                }
              }}
              onBlur={() => {
                void commitInlineRename();
              }}
              className="flex-1 min-w-0 px-1.5 py-0.5 text-[13px] leading-tight rounded bg-white dark:bg-neutral-950 text-slate-900 dark:text-slate-100 border border-blue-500 outline-none ring-2 ring-blue-500/25"
            />
          ) : (
            <span className="truncate flex-1 min-w-0">{item.title}</span>
          )}
          {(() => {
            const localLink = item.nodeType === 'markdown' ? localLinkMap.get(item.id) : undefined;
            if (!localLink) return null;
            const hasLocalConflict = Boolean(localMdConflicts[item.id]);
            return (
              <span className="inline-flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRevealLocalDir(localLink.localPath);
                  }}
                  title={
                    hasLocalConflict
                      ? `本地同步冲突（点击打开所在目录）：${localLink.localPath}`
                      : `已关联本地文件（点击打开所在目录）：${localLink.localPath}`
                  }
                  className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors ${
                    hasLocalConflict
                      ? 'bg-amber-100 dark:bg-amber-950/80 text-amber-700 dark:text-amber-300 hover:bg-amber-200 dark:hover:bg-amber-900/80'
                      : 'bg-blue-50 dark:bg-blue-950/70 text-blue-600 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/70'
                  }`}
                >
                  <Link2 className="w-2.5 h-2.5" />
                  <span>{hasLocalConflict ? '冲突' : '本地'}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRevealLocalDir(localLink.localPath);
                  }}
                  title={`在资源管理器中打开目录：${localLink.localPath}`}
                  className="p-0.5 rounded text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-slate-200/70 dark:hover:bg-neutral-800 opacity-0 group-hover:opacity-100 transition-opacity"
                >
                  <FolderOpen className="w-3 h-3" />
                </button>
              </span>
            );
          })()}
          {item.isPinned && <Pin className="w-3 h-3 text-amber-500 shrink-0" />}


        </div>

        {isExpanded && item.children.length > 0 && (
          <div>{item.children.map((child) => renderItem(child, depth + 1))}</div>
        )}
      </div>
    );
  };

  return (
    <aside className="w-full h-full flex flex-col border-r border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-black">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={activeTab === 'notes' ? '.md,.markdown' : '.docx,.doc,.xlsx,.xls,.pdf'}
        onChange={handleFileSelected}
        className="hidden"
      />

      {/* 顶部搜索与新建操作区 */}
      <div className="p-3 space-y-2 border-b border-slate-200 dark:border-neutral-800">
        {isPureLocal ? (
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300 min-w-0">
              <HardDrive className="w-4 h-4 shrink-0" />
              <span className="truncate">纯本地工作区</span>
            </div>
            <button
              type="button"
              onClick={() => {
                void flushCurrentEditor().then((ok) => {
                  if (ok) exitLocalOnlyMode();
                });
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-blue-600 hover:bg-blue-700 text-white shrink-0"
              title="切换登录云端账号"
            >
              <LogIn className="w-3 h-3" />
              <span>登录</span>
            </button>
          </div>
        ) : (
          <>
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-500 bg-white dark:bg-neutral-900 border border-slate-200 dark:border-neutral-800 rounded-md hover:border-blue-400"
        >
          <span className="flex items-center gap-1.5">
            <Search className="w-3.5 h-3.5" />
            全局搜索笔记与文档...
          </span>
          <kbd className="px-1 py-0.5 text-[10px] bg-slate-100 dark:bg-neutral-800 rounded">Ctrl+K</kbd>
        </button>

        {/* 笔记 / 文档 / 本地电脑 独立目录 Tab 切换 */}
        <div className="grid grid-cols-3 p-0.5 rounded-lg bg-slate-200/70 dark:bg-neutral-900 border border-slate-200/80 dark:border-neutral-800">
          <button
            type="button"
            onClick={() => {
              setLocalTabActive(false);
              setActiveTab('notes');
            }}
            className={`flex items-center justify-center gap-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
              !localTabActive && activeTab === 'notes'
                ? 'bg-white dark:bg-black text-blue-600 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            <span>笔记</span>
            <span className="text-[10px] opacity-70">{noteCount}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setLocalTabActive(false);
              setActiveTab('docs');
            }}
            className={`flex items-center justify-center gap-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
              !localTabActive && activeTab === 'docs'
                ? 'bg-white dark:bg-black text-blue-600 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Files className="w-3.5 h-3.5 shrink-0" />
            <span>文档</span>
            <span className="text-[10px] opacity-70">{docCount}</span>
          </button>
          <button
            type="button"
            onClick={() => setLocalTabActive(true)}
            className={`flex items-center justify-center gap-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
              localTabActive
                ? 'bg-white dark:bg-black text-amber-600 dark:text-amber-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
            title="本地电脑打开的文件（未自动上传至云端）"
          >
            <HardDrive className="w-3.5 h-3.5 shrink-0" />
            <span>本地</span>
            <span className="text-[10px] opacity-70">{localOpenedFiles.length}</span>
          </button>
        </div>

        {!localTabActive && (
          <div className="flex items-center justify-between gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <div className="flex items-center gap-1 min-w-0 flex-1">
              <ArrowUpDown className="w-3 h-3 shrink-0 text-slate-400" />
              <select
                value={nodeSortBy}
                onChange={(e) => {
                  const nextBy = e.target.value as NodeSortBy;
                  const nextOrder =
                    nextBy === 'title' && nodeSortBy === 'manual' ? 'asc' : nodeSortOrder;
                  setNodeSort(nextBy, nextOrder);
                }}
                aria-label="目录排序方式"
                className="flex-1 min-w-0 bg-transparent text-[11px] text-slate-600 dark:text-slate-300 outline-none cursor-pointer hover:text-slate-900 dark:hover:text-slate-100"
              >
                <option value="manual" className="bg-white dark:bg-neutral-900">默认排序（手动）</option>
                <option value="updatedAt" className="bg-white dark:bg-neutral-900">按更新时间</option>
                <option value="createdAt" className="bg-white dark:bg-neutral-900">按创建时间</option>
                <option value="title" className="bg-white dark:bg-neutral-900">按文件名</option>
              </select>
            </div>
            {nodeSortBy !== 'manual' && (
              <button
                type="button"
                onClick={() => setNodeSort(nodeSortBy, nodeSortOrder === 'desc' ? 'asc' : 'desc')}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-800 text-slate-600 dark:text-slate-300 shrink-0"
                title={nodeSortOrder === 'desc' ? '当前：倒序（点击切换正序）' : '当前：正序（点击切换倒序）'}
              >
                {nodeSortOrder === 'desc' ? (
                  <>
                    <ArrowDown className="w-3 h-3" />
                    <span>倒序</span>
                  </>
                ) : (
                  <>
                    <ArrowUp className="w-3 h-3" />
                    <span>正序</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => setAllExpanded(false, activeTab)}
              className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-800 text-slate-500 dark:text-slate-300 shrink-0"
              title="一键折叠所有目录"
            >
              <ChevronsDownUp className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
          </>
        )}

      </div>

      {/* 无限层级目录树容器（relative 包裹，顶部根目录投放区采用浮层避免触发任何布局抖动） */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        {pointerDrag && (
          <div
            data-drop-root="true"
            className={`absolute inset-x-2 top-1.5 z-20 py-1.5 px-2 text-center text-xs font-medium rounded-md border border-dashed shadow-sm transition-colors ${
              pointerDrag.highlightRoot
                ? 'border-blue-500 bg-blue-50/95 text-blue-700 dark:bg-blue-950/90 dark:text-blue-300'
                : 'border-slate-300 bg-white/90 text-slate-600 dark:border-neutral-700 dark:bg-neutral-950/90 dark:text-slate-300'
            }`}
          >
            拖到此处移至根目录
          </div>
        )}

        <div
          ref={treeScrollRef}
          data-drop-tree-area="true"
          className={`flex-1 overflow-y-auto overflow-x-hidden py-2 tree-scroll ${
            fileDropRoot
              ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
              : pointerDrag?.highlightRoot && !pointerDrag.highlightNodeId
              ? 'bg-blue-50/30 dark:bg-blue-950/20'
              : ''
          }`}
          onContextMenu={(e) => {
            if (localTabActive) {
              e.preventDefault();
              return;
            }
            openContextMenu(e, null);
          }}
          onDragOver={(e) => {
            if (!isExternalFileDrag(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            setFileDropRoot(true);
          }}
          onDragLeave={(e) => {
            if (!isExternalFileDrag(e)) return;
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setFileDropRoot(false);
            }
          }}
          onDrop={(e) => void handleFileDropOnRoot(e)}
        >
          {localTabActive || isPureLocal ? (
            <div data-local-drop-zone="true" className="px-2 space-y-1 min-h-full">
              <LocalFolderExplorer />
              <div className="px-1.5 py-1 flex items-center justify-between text-[11px] text-slate-400">
                <span>本地电脑打开记录（不上传云端）</span>
                {localOpenedFiles.length > 0 && (
                  <button
                    type="button"
                    onClick={() => clearLocalOpenedFiles()}
                    className="hover:text-red-500"
                    title="清空本地记录（不删除本机文件）"
                  >
                    清空
                  </button>
                )}
              </div>
              {localOpenedFiles.length === 0 ? (
                <div className="px-3 py-8 text-center text-xs text-slate-400 leading-relaxed">
                  暂无仅本地打开的文件
                  <br />
                  在「设置 → 文件关联与云同步」中关闭自动上传的类型，通过系统打开或拖入后会出现在这里
                </div>
              ) : (
                localOpenedFiles.map((lf) => {
                  const isLocalActive = !homeVisible && activeNodeId === lf.id;
                  return (
                  <div
                    key={lf.id}
                    onClick={() => void openLocalFileEntryFromDisk(lf.localPath)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setContextMenu(null);
                      setLocalFileContextMenu({
                        x: Math.min(e.clientX, window.innerWidth - 210),
                        y: Math.min(e.clientY, window.innerHeight - 130),
                        localPath: lf.localPath,
                        fileName: lf.fileName,
                        kind: lf.kind,
                        isActive: isLocalActive,
                      });
                    }}
                    title={lf.localPath}
                    className={`group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-md text-xs cursor-pointer transition-colors ${
                      isLocalActive
                        ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 font-semibold ring-1 ring-amber-200/80 dark:ring-amber-900/80'
                        : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-900'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      {lf.kind === 'text' ? (
                        <FileCode2 className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      ) : lf.ext === 'xlsx' || lf.ext === 'xls' ? (
                        <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <FileText className="w-3.5 h-3.5 text-red-500 shrink-0" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{lf.fileName}</div>
                        <div className="truncate text-[10px] text-slate-400 font-mono">{lf.localPath}</div>
                      </div>
                    </div>
                    <div
                      className={`flex items-center gap-0.5 shrink-0 ${
                        isLocalActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      }`}
                    >

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void revealLocalMarkdownInExplorer(lf.localPath);
                        }}
                        className="p-1 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-800 text-slate-500"
                        title="打开所在本地目录"
                      >
                        <FolderOpen className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeLocalOpenedFile(lf.localPath);
                        }}
                        className="p-1 rounded hover:bg-red-100 dark:hover:bg-red-950/60 text-slate-400 hover:text-red-500"
                        title="从本地列表移除"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  );
                })
              )}
            </div>
          ) : currentTree.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-400 leading-relaxed">
              {activeTab === 'notes' ? (
                <>
                  还没有任何笔记
                  <br />
                  右键空白处新建笔记或目录
                </>
              ) : (
                <>
                  还没有任何文档
                  <br />
                  右键空白处上传文档或直接把 Word / Excel / PDF 拖入此处
                </>
              )}
            </div>
          ) : (
            currentTree.map((node) => renderItem(node, 0))
          )}
        </div>
      </div>

      {/* 底部工具栏 */}
      <div className="p-2.5 border-t border-slate-200 dark:border-neutral-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
        <span className="text-[11px] text-slate-400">
          {isPureLocal ? '纯本地模式 · 仅读写本机文件' : '右键管理 · 拖拽改目录'}
        </span>

        <div className="flex items-center gap-1">
          {!isPureLocal && (
            <>
              <button
                type="button"
                onClick={() => setInboxOpen(true)}
                className="relative p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-900"
                title="分享收件箱"
              >
                <Inbox className="w-3.5 h-3.5" />
                {inboxPendingCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-blue-600 text-white text-[9px] font-bold flex items-center justify-center">
                    {inboxPendingCount > 99 ? '99' : inboxPendingCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setTrashOpen(true)}
                className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-900"
                title="回收站"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event('yunshu-open-settings'))}
            className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-900"
            title={isPureLocal ? '系统设置（外观主题与文件关联）' : '系统设置（外观主题、文件关联、云同步与退出登录）'}
          >
            <Settings className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 跟随光标的拖拽预览浮标 */}
      {pointerDrag && (
        <div
          style={{
            left: `${Math.min(pointerDrag.x + 14, window.innerWidth - 220)}px`,
            top: `${Math.min(pointerDrag.y + 14, window.innerHeight - 64)}px`,
          }}
          className={`fixed z-50 pointer-events-none max-w-[220px] px-2.5 py-1.5 rounded-lg shadow-xl border text-xs backdrop-blur-sm ${
            pointerDrag.status === 'invalid'
              ? 'bg-red-50/95 dark:bg-red-950/95 border-red-300 dark:border-red-800 text-red-700 dark:text-red-300'
              : pointerDrag.status === 'valid'
              ? 'bg-blue-50/95 dark:bg-blue-950/95 border-blue-300 dark:border-blue-700 text-blue-800 dark:text-blue-200'
              : 'bg-white/95 dark:bg-neutral-900/95 border-slate-200 dark:border-neutral-700 text-slate-700 dark:text-slate-200'
          }`}
        >
          <div className="flex items-center gap-1.5 font-medium truncate">
            <NodeIcon type={pointerDrag.sourceNode.nodeType} />
            <span className="truncate">{pointerDrag.sourceNode.title}</span>
          </div>
          <div className="text-[11px] opacity-80 mt-0.5 truncate">{pointerDrag.targetLabel}</div>
        </div>
      )}

      {/* PC 端右键上下文菜单 */}
      {localFileContextMenu && (
        <div
          style={{ left: localFileContextMenu.x, top: localFileContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-50 w-48 py-1 rounded-lg bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 shadow-xl text-xs text-slate-700 dark:text-slate-200"
        >
          {!isPureLocal && (
          <button
            type="button"
            onClick={() => {
              const target = localFileContextMenu;
              setLocalFileContextMenu(null);
              void (async () => {
                if (!target.isActive) {
                  await openLocalFileEntryFromDisk(target.localPath);
                  window.setTimeout(() => {
                    window.dispatchEvent(
                      new CustomEvent('yunshu-trigger-local-upload', {
                        detail: { localPath: target.localPath },
                      })
                    );
                  }, 60);
                } else {
                  window.dispatchEvent(
                    new CustomEvent('yunshu-trigger-local-upload', {
                      detail: { localPath: target.localPath },
                    })
                  );
                }
              })();
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900 text-left"
          >
            <CloudUpload className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>{localFileContextMenu.kind === 'text' ? '上传到云端并同步' : '上传到云端文档库'}</span>
          </button>
          )}
          <button
            type="button"
            onClick={() => {
              const targetPath = localFileContextMenu.localPath;
              setLocalFileContextMenu(null);
              void revealLocalMarkdownInExplorer(targetPath);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900 text-left"
          >
            <FolderOpen className="w-3.5 h-3.5 text-blue-500 shrink-0" />
            <span>在文件资源管理器中打开</span>
          </button>
          <div className="my-1 border-t border-slate-100 dark:border-neutral-800" />
          <button
            type="button"
            onClick={() => {
              const targetPath = localFileContextMenu.localPath;
              setLocalFileContextMenu(null);
              removeLocalOpenedFile(targetPath);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 text-left"
          >
            <X className="w-3.5 h-3.5 shrink-0" />
            <span>从本地列表移除</span>
          </button>
        </div>
      )}

      {contextMenu && !localTabActive && (
        <div
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-48 py-1 rounded-lg shadow-xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs text-slate-700 dark:text-slate-200"
        >
          {contextMenu.node ? (
            <>
              {contextMenu.node.nodeType === 'markdown' && localLinkMap.get(contextMenu.node.id) && (
                <button
                  type="button"
                  onClick={() => {
                    const link = localLinkMap.get(contextMenu.node!.id);
                    setContextMenu(null);
                    if (link) void handleRevealLocalDir(link.localPath);
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-blue-50 dark:hover:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center gap-2 font-medium border-b border-slate-100 dark:border-neutral-800"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  打开本地文件目录
                </button>
              )}
              {activeTab === 'notes' ? (
                <button
                  type="button"
                  onClick={() => {
                    const n = contextMenu.node!;
                    setContextMenu(null);
                    void handleCreate('note', n.id, 'notes');
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900"
                >
                  <Plus className="w-3.5 h-3.5 text-blue-600" />
                  新建子笔记
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const n = contextMenu.node!;
                    setContextMenu(null);
                    triggerUpload(n.id);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900"
                >
                  <Upload className="w-3.5 h-3.5 text-emerald-600" />
                  上传文档到此目录
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const n = contextMenu.node!;
                  setContextMenu(null);
                  void handleCreate('folder', n.id, activeTab);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900"
              >
                <FolderPlus className="w-3.5 h-3.5 text-slate-500" />
                新建子目录
              </button>
              <div className="my-1 border-t border-slate-100 dark:border-neutral-800" />
              <button
                type="button"
                onClick={() => {
                  const n = contextMenu.node!;
                  setContextMenu(null);
                  startInlineRename(n);
                }}
                className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-slate-100 dark:hover:bg-neutral-900"
              >
                <span className="flex items-center gap-2">
                  <Edit3 className="w-3.5 h-3.5" />
                  重命名
                </span>
                <kbd className="text-[10px] text-slate-400">F2</kbd>
              </button>
              <button
                type="button"
                onClick={() => {
                  const n = contextMenu.node!;
                  setContextMenu(null);
                  setMoveTarget(n);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900"
              >
                <FolderInput className="w-3.5 h-3.5 text-blue-500" />
                移动到目录...
              </button>
              <button
                type="button"
                onClick={() => {
                  const n = contextMenu.node!;
                  setContextMenu(null);
                  void handleTogglePin(n);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900"
              >
                <Pin className="w-3.5 h-3.5 text-amber-500" />
                {contextMenu.node.isPinned ? '取消置顶' : '置顶节点'}
              </button>
              {contextMenu.node.parentId && (
                <button
                  type="button"
                  onClick={() => {
                    const n = contextMenu.node!;
                    setContextMenu(null);
                    void handleMoveToRoot(n);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900"
                >
                  <CornerLeftUp className="w-3.5 h-3.5" />
                  移至根目录
                </button>
              )}
              <div className="my-1 border-t border-slate-100 dark:border-neutral-800" />
              <button
                type="button"
                onClick={() => {
                  const n = contextMenu.node!;
                  setContextMenu(null);
                  setDeleteTarget({ id: n.id, title: n.title });
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
              >
                <Trash2 className="w-3.5 h-3.5" />
                移至回收站
              </button>
            </>
          ) : (
            <>
              {activeTab === 'notes' ? (
                <button
                  type="button"
                  onClick={() => {
                    setContextMenu(null);
                    void handleCreate('note', null, 'notes');
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900"
                >
                  <Plus className="w-3.5 h-3.5 text-blue-600" />
                  新建顶级笔记
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setContextMenu(null);
                    triggerUpload(null);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900"
                >
                  <Upload className="w-3.5 h-3.5 text-emerald-600" />
                  上传文档到根目录
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  void handleCreate('folder', null, activeTab);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900"
              >
                <FolderPlus className="w-3.5 h-3.5 text-slate-500" />
                新建顶级目录
              </button>
              <div className="my-1 border-t border-slate-100 dark:border-neutral-800" />
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  setAllExpanded(true, activeTab);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-neutral-900"
              >
                全部展开目录
              </button>
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  setAllExpanded(false, activeTab);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-neutral-900"
              >
                全部折叠目录
              </button>
            </>
          )}
        </div>
      )}

      {/* 美化版自定义弹窗 */}
      <MoveNodeDialog
        open={Boolean(moveTarget)}
        nodeTitle={moveTarget?.title ?? ''}
        currentParentId={moveTarget?.parentId ?? null}
        options={moveFolderOptions}
        onConfirm={async (targetParentId) => {
          if (moveTarget) {
            await executeMoveNode(moveTarget, targetParentId);
          }
          setMoveTarget(null);
        }}
        onCancel={() => setMoveTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="移至回收站"
        description={`确定要将「${deleteTarget?.title ?? ''}」及其全部子项移入回收站吗？`}
        confirmText="确认移入"
        danger
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />

    </aside>
  );
};
