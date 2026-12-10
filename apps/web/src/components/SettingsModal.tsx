import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Cloud,
  FileCode2,
  FolderOpen,
  HardDrive,
  Keyboard,
  LogIn,
  LogOut,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Settings,
  Sun,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { api, getApiBase, isTauriRuntime, tauriInvoke } from '../lib/api';
import {
  ALL_SUPPORTED_EXTENSIONS,
  getAllSupportedExtensions,
  getRegisteredAssociationExtensions,
  isTextSyncExtension,
  loadAppSettings,
  normalizeCustomFormatInput,
  saveAppSettings,
  shouldRegisterExtAssoc,
  shouldUploadExtToCloud,
  type YunShuAppSettings,
} from '../lib/appSettings';
import {
  listLocalMarkdownLinks,
  removeLocalMarkdownLink,
  revealLocalMarkdownInExplorer,
  type LocalMarkdownLink,
} from '../lib/localMdSync';
import { ConfirmDialog } from './AppDialog';
import { useAppStore } from '../store/useAppStore';

interface Props {
  open: boolean;
  onClose: () => void;
}

type SettingsTab = 'appearance' | 'file_assoc' | 'sync_trash' | 'shortcuts';
type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

const SETTINGS_MODAL_SIZE_KEY = 'yunshu_settings_modal_size_v1';
const DEFAULT_MODAL_WIDTH = 900;
const DEFAULT_MODAL_HEIGHT = 620;
const MIN_MODAL_WIDTH = 420;
const MIN_MODAL_HEIGHT = 360;

function computeCenteredModalRect(preferredW?: number, preferredH?: number) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const maxW = Math.max(320, vw - 16);
  const maxH = Math.max(300, vh - 16);
  const minW = Math.min(MIN_MODAL_WIDTH, maxW);
  const minH = Math.min(MIN_MODAL_HEIGHT, maxH);
  const width = Math.max(minW, Math.min(maxW, Math.round(preferredW ?? DEFAULT_MODAL_WIDTH)));
  const height = Math.max(minH, Math.min(maxH, Math.round(preferredH ?? DEFAULT_MODAL_HEIGHT)));
  return {
    x: Math.max(8, Math.round((vw - width) / 2)),
    y: Math.max(8, Math.round((vh - height) / 2)),
    width,
    height,
  };
}

function loadInitialModalRect() {
  try {
    const raw = localStorage.getItem(SETTINGS_MODAL_SIZE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { width?: number; height?: number };
      if (Number.isFinite(parsed.width) && Number.isFinite(parsed.height)) {
        return computeCenteredModalRect(parsed.width, parsed.height);
      }
    }
  } catch {
    /* ignore */
  }
  return computeCenteredModalRect();
}

const SHORTCUTS = [
  { keys: 'Ctrl + K / Ctrl + Shift + F', desc: '全局全文搜索与命令面板' },
  { keys: 'Ctrl + F', desc: '聚焦当前文档固定搜索框' },
  { keys: 'Ctrl + H', desc: '展开文内查找与替换' },
  { keys: 'Ctrl + S', desc: '立即保存并同步当前笔记/本地文件' },
  { keys: 'Ctrl + Tab / Ctrl + Shift + Tab', desc: '在已打开的多文档标签间快速切换' },
  { keys: 'Ctrl + \\', desc: '折叠或展开左侧目录树' },
  { keys: 'F2', desc: '行内重命名当前选中的笔记/文档/目录（回车保存）' },
  { keys: '[[文档名]]', desc: '在 Markdown 源码中输入 [[ 唤起双链联想补全' },
  { keys: '#标签名', desc: '正文自动识别标签，或在底栏手动增删标签' },
];

export const SettingsModal: React.FC<Props> = ({ open, onClose }) => {
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const nodeSortBy = useAppStore((s) => s.nodeSortBy);
  const nodeSortOrder = useAppStore((s) => s.nodeSortOrder);
  const setNodeSort = useAppStore((s) => s.setNodeSort);
  const user = useAppStore((s) => s.user);
  const localOnlyMode = useAppStore((s) => s.localOnlyMode);
  const exitLocalOnlyMode = useAppStore((s) => s.exitLocalOnlyMode);
  const isPureLocal = localOnlyMode && !user;
  const isOffline = useAppStore((s) => s.isOffline);
  const workspaceKey = useAppStore((s) => s.workspaceKey);
  const nodes = useAppStore((s) => s.nodes);
  const logout = useAppStore((s) => s.logout);
  const showTip = useAppStore((s) => s.showTip);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);

  const [tab, setTab] = useState<SettingsTab>(() => (isPureLocal ? 'appearance' : 'file_assoc'));
  const [modalRect, setModalRect] = useState(() => loadInitialModalRect());
  const modalRectRef = useRef(modalRect);
  modalRectRef.current = modalRect;
  const [interacting, setInteracting] = useState(false);

  useEffect(() => {
    if (open && isPureLocal && tab === 'sync_trash') {
      setTab('appearance');
    }
  }, [open, isPureLocal, tab]);

  useEffect(() => {
    if (!open) return;
    setModalRect(loadInitialModalRect());
    const onWinResize = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const maxW = Math.max(320, vw - 16);
      const maxH = Math.max(300, vh - 16);
      setModalRect((prev) => {
        const width = Math.min(prev.width, maxW);
        const height = Math.min(prev.height, maxH);
        const x = Math.max(8, Math.min(prev.x, vw - width - 8));
        const y = Math.max(8, Math.min(prev.y, vh - height - 8));
        return { x, y, width, height };
      });
    };
    window.addEventListener('resize', onWinResize);
    return () => window.removeEventListener('resize', onWinResize);
  }, [open]);

  const handleResetModalRect = useCallback(() => {
    const next = computeCenteredModalRect(DEFAULT_MODAL_WIDTH, DEFAULT_MODAL_HEIGHT);
    setModalRect(next);
    try {
      localStorage.removeItem(SETTINGS_MODAL_SIZE_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  const handleDragStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, select, a')) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = modalRectRef.current;
    setInteracting(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'move';

    const onMove = (ev: PointerEvent) => {
      if (ev.cancelable) ev.preventDefault();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const minVisibleX = Math.min(120, orig.width);
      const nextX = Math.max(minVisibleX - orig.width, Math.min(vw - minVisibleX, Math.round(orig.x + dx)));
      const nextY = Math.max(0, Math.min(vh - 48, Math.round(orig.y + dy)));
      setModalRect((prev) => ({ ...prev, x: nextX, y: nextY }));
    };

    const onUp = () => {
      setInteracting(false);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, []);

  const handleResizeStart = useCallback((dir: ResizeDir) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = modalRectRef.current;
    const cursorMap: Record<ResizeDir, string> = {
      n: 'ns-resize',
      s: 'ns-resize',
      e: 'ew-resize',
      w: 'ew-resize',
      ne: 'nesw-resize',
      sw: 'nesw-resize',
      nw: 'nwse-resize',
      se: 'nwse-resize',
    };
    setInteracting(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = cursorMap[dir];

    const onMove = (ev: PointerEvent) => {
      if (ev.cancelable) ev.preventDefault();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const maxW = Math.max(320, vw - 16);
      const maxH = Math.max(300, vh - 16);
      const minW = Math.min(MIN_MODAL_WIDTH, maxW);
      const minH = Math.min(MIN_MODAL_HEIGHT, maxH);
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;

      let { x, y, width, height } = orig;
      if (dir.includes('e')) {
        width = Math.max(minW, Math.min(vw - x - 8, Math.round(orig.width + dx)));
      }
      if (dir.includes('s')) {
        height = Math.max(minH, Math.min(vh - y - 8, Math.round(orig.height + dy)));
      }
      if (dir.includes('w')) {
        const right = orig.x + orig.width;
        const clampedX = Math.max(8, Math.min(right - minW, Math.round(orig.x + dx)));
        x = clampedX;
        width = Math.min(maxW, right - clampedX);
      }
      if (dir.includes('n')) {
        const bottom = orig.y + orig.height;
        const clampedY = Math.max(8, Math.min(bottom - minH, Math.round(orig.y + dy)));
        y = clampedY;
        height = Math.min(maxH, bottom - clampedY);
      }
      setModalRect({ x, y, width, height });
    };

    const onUp = () => {
      setInteracting(false);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      try {
        localStorage.setItem(
          SETTINGS_MODAL_SIZE_KEY,
          JSON.stringify({ width: modalRectRef.current.width, height: modalRectRef.current.height })
        );
      } catch {
        /* ignore */
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, []);
  const [settings, setSettings] = useState<YunShuAppSettings>(() => loadAppSettings());
  const [extKeyword, setExtKeyword] = useState('');
  const [customFormatInput, setCustomFormatInput] = useState('');
  const [folderMenuStatus, setFolderMenuStatus] = useState<{
    supported: boolean;
    directoryMenuExists: boolean;
    backgroundMenuExists: boolean;
    commandMatches: boolean;
    exePath: string;
    detail: string;
  } | null>(null);
  const [checkingFolderMenu, setCheckingFolderMenu] = useState(false);
  const [repairingFolderMenu, setRepairingFolderMenu] = useState(false);
  const [applyingAssoc, setApplyingAssoc] = useState(false);
  const [retentionDays, setRetentionDays] = useState<number>(30);
  const [savingRetention, setSavingRetention] = useState(false);
  const [localLinks, setLocalLinks] = useState<LocalMarkdownLink[]>([]);

  const refreshFolderContextMenuStatus = async () => {
    if (!isTauriRuntime()) {
      setFolderMenuStatus({
        supported: false,
        directoryMenuExists: false,
        backgroundMenuExists: false,
        commandMatches: false,
        exePath: '',
        detail: '当前为网页端，文件夹右键菜单仅支持 Windows 桌面端',
      });
      return;
    }
    setCheckingFolderMenu(true);
    try {
      const res = await tauriInvoke<{
        supported: boolean;
        directoryMenuExists: boolean;
        backgroundMenuExists: boolean;
        commandMatches: boolean;
        exePath: string;
        detail: string;
      }>('check_windows_folder_context_menu');
      setFolderMenuStatus(res);
    } catch {
      setFolderMenuStatus({
        supported: false,
        directoryMenuExists: false,
        backgroundMenuExists: false,
        commandMatches: false,
        exePath: '',
        detail: '当前桌面端版本暂不支持右键菜单检测，请从最新分支重新打包桌面客户端',
      });
    } finally {
      setCheckingFolderMenu(false);
    }
  };

  const handleRepairFolderContextMenu = async () => {
    if (!isTauriRuntime()) {
      showTip('仅 Windows 桌面端支持注入文件夹右键菜单', 'error');
      return;
    }
    setRepairingFolderMenu(true);
    try {
      const res = await tauriInvoke<{
        supported: boolean;
        directoryMenuExists: boolean;
        backgroundMenuExists: boolean;
        commandMatches: boolean;
        exePath: string;
        detail: string;
      }>('repair_windows_folder_context_menu');
      setFolderMenuStatus(res);
      showTip(res.commandMatches ? '已注入并修复 Windows 文件夹右键菜单' : res.detail);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '修复文件夹右键菜单失败', 'error');
    } finally {
      setRepairingFolderMenu(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setSettings(loadAppSettings());
    setLocalLinks(listLocalMarkdownLinks(workspaceKey));
    void refreshFolderContextMenuStatus();
    if (!isOffline) {
      void api
        .getTrashSettings()
        .then((res) => setRetentionDays(res.retentionDays))
        .catch(() => {});
    }
  }, [open, workspaceKey, isOffline]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const updateSettings = (updater: (prev: YunShuAppSettings) => YunShuAppSettings) => {
    setSettings((prev) => {
      const next = updater(prev);
      return saveAppSettings(next);
    });
  };

  const handleApplyWindowsAssoc = async () => {
    if (!isTauriRuntime()) {
      showTip('请在 Windows 桌面客户端中使用系统默认打开方式注册', 'error');
      return;
    }
    setApplyingAssoc(true);
    try {
      const exts = getRegisteredAssociationExtensions(settings);
      const count = await tauriInvoke<number>('apply_windows_file_associations', { extensions: exts });
      showTip(`已为 Windows 当前用户注册 ${count} 种文件扩展名的打开方式（可在系统「默认应用」中设为默认）`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '注册文件关联失败', 'error');
    } finally {
      setApplyingAssoc(false);
    }
  };

  const handleResetLayoutWidths = () => {
    localStorage.setItem('yunshu_sidebar_width', '268');
    localStorage.setItem('yunshu_md_toc_width', '248');
    showTip('已恢复默认侧边栏与 Markdown 目录宽度，刷新或重开文档生效');
  };

  const nodeTitleMap = new Map(nodes.map((n) => [n.id, n.title]));

  const isCompactNav = modalRect.width < 680;
  const isTwoCol = modalRect.width >= 720;
  const sortColsClass = modalRect.width < 580 ? 'grid-cols-2' : 'grid-cols-4';
  const extGridColsClass =
    modalRect.width >= 980 ? 'grid-cols-3' : modalRect.width >= 660 ? 'grid-cols-2' : 'grid-cols-1';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        style={{
          left: `${modalRect.x}px`,
          top: `${modalRect.y}px`,
          width: `${modalRect.width}px`,
          height: `${modalRect.height}px`,
        }}
        className={`fixed bg-white dark:bg-neutral-950 rounded-xl shadow-2xl border border-slate-200 dark:border-neutral-800 flex flex-col overflow-hidden ${
          interacting ? 'select-none' : ''
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 四边与四角缩放热区 */}
        <div onPointerDown={handleResizeStart('n')} style={{ touchAction: 'none' }} className="absolute top-0 inset-x-3 h-1.5 z-20 cursor-ns-resize" />
        <div onPointerDown={handleResizeStart('s')} style={{ touchAction: 'none' }} className="absolute bottom-0 inset-x-3 h-1.5 z-20 cursor-ns-resize" />
        <div onPointerDown={handleResizeStart('w')} style={{ touchAction: 'none' }} className="absolute left-0 inset-y-3 w-1.5 z-20 cursor-ew-resize" />
        <div onPointerDown={handleResizeStart('e')} style={{ touchAction: 'none' }} className="absolute right-0 inset-y-3 w-1.5 z-20 cursor-ew-resize" />
        <div onPointerDown={handleResizeStart('nw')} style={{ touchAction: 'none' }} className="absolute top-0 left-0 w-3 h-3 z-30 cursor-nwse-resize" />
        <div onPointerDown={handleResizeStart('ne')} style={{ touchAction: 'none' }} className="absolute top-0 right-0 w-3 h-3 z-30 cursor-nesw-resize" />
        <div onPointerDown={handleResizeStart('sw')} style={{ touchAction: 'none' }} className="absolute bottom-0 left-0 w-3 h-3 z-30 cursor-nesw-resize" />
        <div
          onPointerDown={handleResizeStart('se')}
          style={{ touchAction: 'none' }}
          title="拖拽调整弹窗宽高"
          className="absolute bottom-0 right-0 w-4 h-4 z-30 cursor-nwse-resize flex items-end justify-end p-0.5 text-slate-300 dark:text-neutral-700 hover:text-blue-500"
        >
          <svg viewBox="0 0 10 10" className="w-2.5 h-2.5" aria-hidden="true">
            <path d="M9 1L1 9M9 5L5 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </div>

        {/* 顶栏（支持拖拽移动，双击恢复默认居中大小） */}
        <div
          onPointerDown={handleDragStart}
          onDoubleClick={handleResetModalRect}
          style={{ touchAction: 'none' }}
          title="按住拖拽移动窗口（双击恢复默认居中大小）"
          className="px-4 py-3 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between bg-slate-50/80 dark:bg-black shrink-0 cursor-move select-none"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Settings className="w-4 h-4 text-blue-600 shrink-0" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">云树笔记 · 系统设置</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 主体：根据弹窗实际宽度自适应左右分栏或上下分栏 */}
        <div className={`flex-1 min-h-0 flex overflow-hidden ${isCompactNav ? 'flex-col' : 'flex-row'}`}>
          <nav
            className={`shrink-0 bg-slate-50/50 dark:bg-neutral-950 p-2.5 flex justify-between gap-2 overflow-x-auto no-scrollbar ${
              isCompactNav
                ? 'border-b border-slate-200 dark:border-neutral-800 flex-row items-center'
                : 'w-48 border-r border-slate-200 dark:border-neutral-800 flex-col'
            }`}
          >
            <div className={`flex gap-1 ${isCompactNav ? 'flex-row' : 'flex-col'}`}>
              {(
                isPureLocal
                  ? ([
                      ['appearance', '外观与编辑器', Palette],
                      ['file_assoc', '文件关联设置', FileCode2],
                      ['shortcuts', '快捷键速查', Keyboard],
                    ] as const)
                  : ([
                      ['file_assoc', '文件关联与云同步', FileCode2],
                      ['appearance', '外观与编辑器', Palette],
                      ['sync_trash', '同步与回收站', RefreshCw],
                      ['shortcuts', '快捷键速查', Keyboard],
                    ] as const)
              ).map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                    tab === key
                      ? 'bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-neutral-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className={`flex gap-1.5 shrink-0 ${isCompactNav ? 'flex-row items-center' : 'pt-2 border-t border-slate-200/80 dark:border-neutral-800 flex-col'}`}>
              {isPureLocal ? (
                <>
                  {!isCompactNav && (
                    <div className="px-3 py-1 text-[11px] text-amber-600 dark:text-amber-400 truncate">
                      当前：纯本地模式
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      exitLocalOnlyMode();
                    }}
                    className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                  >
                    <LogIn className="w-4 h-4 shrink-0" />
                    <span>登录云端账号</span>
                  </button>
                </>
              ) : (
                <>
                  {user && !isCompactNav && (
                    <div className="px-3 py-1 text-[11px] text-slate-400 truncate" title={user.email}>
                      当前账号：{user.displayName || user.email}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setLogoutConfirmOpen(true)}
                    className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                  >
                    <LogOut className="w-4 h-4 shrink-0" />
                    <span>退出登录</span>
                  </button>
                </>
              )}
            </div>
          </nav>

          <div className={`flex-1 min-w-0 ${isCompactNav ? 'p-3.5' : 'p-5'} ${tab === 'sync_trash' || tab === 'file_assoc' ? 'flex flex-col overflow-hidden' : 'overflow-y-auto space-y-4'}`}>
            {tab === 'file_assoc' && (() => {
              const allExts = getAllSupportedExtensions(settings);
              const customSet = new Set(settings.customExtensions);
              const q = extKeyword.trim().toLowerCase().replace(/^\./, '');
              const visibleExts = q ? allExts.filter((ext) => ext.includes(q)) : allExts;
              const regCount = allExts.filter((ext) => shouldRegisterExtAssoc(ext, settings)).length;
              const uploadCount = allExts.filter((ext) => shouldUploadExtToCloud(ext, settings)).length;

              const handleAddCustomFormats = () => {
                const rawItems = customFormatInput
                  .split(/[,;\s]+/)
                  .map((s) => s.trim())
                  .filter(Boolean);
                if (rawItems.length === 0) return;
                const added: string[] = [];
                for (const raw of rawItems) {
                  const res = normalizeCustomFormatInput(raw);
                  if (!res.ok) {
                    showTip(res.error, 'error');
                    continue;
                  }
                  if (ALL_SUPPORTED_EXTENSIONS.includes(res.ext) || settings.customExtensions.includes(res.ext) || added.includes(res.ext)) {
                    showTip(`格式 .${res.ext} 已在列表中`);
                    continue;
                  }
                  added.push(res.ext);
                }
                if (added.length > 0) {
                  updateSettings((prev) => {
                    const nextAssoc = { ...prev.extAssocOverrides };
                    const nextUpload = { ...prev.extUploadOverrides };
                    for (const ext of added) {
                      nextAssoc[ext] = true;
                      nextUpload[ext] = false;
                    }
                    return {
                      ...prev,
                      customExtensions: [...added, ...prev.customExtensions],
                      extAssocOverrides: nextAssoc,
                      extUploadOverrides: nextUpload,
                    };
                  });
                  setCustomFormatInput('');
                  showTip(`已添加自定义格式：${added.map((e) => `.${e}`).join('、')}（默认仅本地打开，可随时切换同步或应用到 Windows 打开方式）`);
                }
              };

              return (
                <div className="flex-1 min-h-0 flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-3 flex-wrap shrink-0">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        默认打开方式与云端同步策略（共 {allExts.length} 种，含 {settings.customExtensions.length} 种自定义）
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                        逐项独立配置每种文件格式的「系统打开方式」与「是否自动上传云端」，支持自定义添加如 .gitignore、.csproj、Dockerfile 等纯文本格式。
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={applyingAssoc}
                      onClick={() => void handleApplyWindowsAssoc()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40 shrink-0"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${applyingAssoc ? 'animate-spin' : ''}`} />
                      <span>{applyingAssoc ? '正在注册...' : `应用到 Windows 打开方式 (${regCount})`}</span>
                    </button>
                  </div>

                  {/* Windows 文件夹右键菜单检测与修复 */}
                  <div className="rounded-xl border border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-950 px-3 py-2.5 flex items-center justify-between gap-3 flex-wrap shrink-0">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <FolderOpen className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                        <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                          Windows 文件夹右键菜单（使用 云树笔记 打开）
                        </span>
                        {folderMenuStatus && (
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                              !folderMenuStatus.supported
                                ? 'bg-slate-200/80 dark:bg-neutral-800 text-slate-500'
                                : folderMenuStatus.commandMatches
                                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {!folderMenuStatus.supported
                              ? '未在桌面端'
                              : folderMenuStatus.commandMatches
                              ? '● 已就绪'
                              : '● 需修复'}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate" title={folderMenuStatus?.exePath || ''}>
                        {checkingFolderMenu
                          ? '正在检测注册表状态...'
                          : folderMenuStatus?.detail || '检测文件夹与目录空白处右键「使用 云树笔记 打开」菜单'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={checkingFolderMenu}
                        onClick={() => void refreshFolderContextMenuStatus()}
                        className="px-2.5 py-1 text-[11px] font-medium rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-black hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-700 dark:text-slate-200 disabled:opacity-40"
                      >
                        {checkingFolderMenu ? '检测中...' : '检测状态'}
                      </button>
                      <button
                        type="button"
                        disabled={repairingFolderMenu || !folderMenuStatus?.supported}
                        onClick={() => void handleRepairFolderContextMenu()}
                        className="px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
                      >
                        {repairingFolderMenu ? '修复中...' : folderMenuStatus?.commandMatches ? '重新注入' : '一键修复'}
                      </button>
                    </div>
                  </div>

                  {/* 自定义文件格式添加栏 */}
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="text"
                      value={customFormatInput}
                      onChange={(e) => setCustomFormatInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddCustomFormats();
                        }
                      }}
                      placeholder="添加自定义格式，如 .gitignore、.editorconfig、.csproj、Dockerfile（支持逗号/空格批量添加）"
                      className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-black text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500"
                    />
                    <button
                      type="button"
                      disabled={!customFormatInput.trim()}
                      onClick={handleAddCustomFormats}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-40 shrink-0"
                    >
                      添加格式
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 flex-wrap shrink-0 text-xs">
                    <input
                      type="text"
                      value={extKeyword}
                      onChange={(e) => setExtKeyword(e.target.value)}
                      placeholder="筛选后缀，如 gitignore / txt / java / cs / pdf..."
                      className="w-56 sm:w-64 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500"
                    />
                    <div className="flex items-center gap-1.5 text-[11px] flex-wrap">
                      <span className="text-slate-400">
                        已勾选打开方式 {regCount} · 上传云端 {uploadCount}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const allOn = regCount === allExts.length;
                          const nextOverrides: Record<string, boolean> = {};
                          for (const ext of allExts) nextOverrides[ext] = !allOn;
                          updateSettings((prev) => ({ ...prev, extAssocOverrides: nextOverrides }));
                        }}
                        className="px-2 py-1 rounded border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-600 dark:text-slate-300"
                      >
                        {regCount === allExts.length ? '取消全选打开方式' : '全选打开方式'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const allUp = uploadCount === allExts.length;
                          const nextOverrides: Record<string, boolean> = {};
                          for (const ext of allExts) nextOverrides[ext] = !allUp;
                          updateSettings((prev) => ({ ...prev, extUploadOverrides: nextOverrides }));
                        }}
                        className="px-2 py-1 rounded border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-600 dark:text-slate-300"
                      >
                        {uploadCount === allExts.length ? '全部设为仅本地' : '全部设为上传云端'}
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 min-h-0 overflow-y-auto rounded-xl border border-slate-200 dark:border-neutral-800 bg-slate-50/40 dark:bg-black/40 p-2">
                    <div className={`grid ${extGridColsClass} gap-1.5`}>
                      {visibleExts.map((ext) => {
                        const isCustom = customSet.has(ext);
                        const reg = shouldRegisterExtAssoc(ext, settings);
                        const upload = shouldUploadExtToCloud(ext, settings);
                        const twoWay = isTextSyncExtension(ext);
                        return (
                          <div
                            key={ext}
                            className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs"
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-mono font-semibold text-slate-800 dark:text-slate-100 truncate">.{ext}</span>
                              {isCustom && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-300 shrink-0">
                                  自定义
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2.5 text-[11px] shrink-0">
                              <label className="inline-flex items-center gap-1 cursor-pointer select-none text-slate-600 dark:text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={reg}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    updateSettings((prev) => ({
                                      ...prev,
                                      extAssocOverrides: { ...prev.extAssocOverrides, [ext]: checked },
                                    }));
                                  }}
                                  className="rounded accent-blue-600"
                                />
                                <span>打开方式</span>
                              </label>
                              <button
                                type="button"
                                onClick={() => {
                                  updateSettings((prev) => ({
                                    ...prev,
                                    extUploadOverrides: { ...prev.extUploadOverrides, [ext]: !upload },
                                  }));
                                }}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border transition-colors ${
                                  upload
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-slate-100 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-500 dark:text-slate-400'
                                }`}
                                title={
                                  upload
                                    ? twoWay
                                      ? '打开后自动上传并开启本地+云端双向同步'
                                      : '打开后自动上传至云端文档库'
                                    : '仅在左侧「本地」打开，不上传云端'
                                }
                              >
                                {upload ? <Cloud className="w-3 h-3" /> : <HardDrive className="w-3 h-3" />}
                                <span>{upload ? (twoWay ? '上传同步' : '上传云端') : '仅本地'}</span>
                              </button>
                              {isCustom && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    updateSettings((prev) => {
                                      const nextAssoc = { ...prev.extAssocOverrides };
                                      const nextUpload = { ...prev.extUploadOverrides };
                                      delete nextAssoc[ext];
                                      delete nextUpload[ext];
                                      return {
                                        ...prev,
                                        customExtensions: prev.customExtensions.filter((x) => x !== ext),
                                        extAssocOverrides: nextAssoc,
                                        extUploadOverrides: nextUpload,
                                      };
                                    });
                                    showTip(`已移除自定义格式 .${ext}`);
                                  }}
                                  className="p-0.5 rounded text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40"
                                  title={`移除自定义格式 .${ext}`}
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })()}

            {tab === 'appearance' && (
              <div className="space-y-5">
                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-4 flex items-center justify-between gap-4 flex-wrap">
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100">界面主题</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">在浅色与深色护眼模式之间切换</div>
                  </div>
                  <div className="flex items-center gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-neutral-900">
                    <button
                      type="button"
                      onClick={() => setTheme('light')}
                      className={`inline-flex items-center gap-1 px-3 py-1 rounded-md text-xs font-medium ${
                        theme === 'light' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      <Sun className="w-3.5 h-3.5" />
                      浅色
                    </button>
                    <button
                      type="button"
                      onClick={() => setTheme('dark')}
                      className={`inline-flex items-center gap-1 px-3 py-1 rounded-md text-xs font-medium ${
                        theme === 'dark' ? 'bg-black text-blue-400 shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      <Moon className="w-3.5 h-3.5" />
                      深色
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-4 flex-wrap">
                    <div>
                      <div className="text-xs font-bold text-slate-900 dark:text-slate-100">目录排序方式</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        按更新时间、创建时间或文件名排序（置顶项始终优先；默认手动排序支持拖拽调整顺序）
                      </div>
                    </div>
                    <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-neutral-900 text-xs">
                      {(
                        [
                          ['desc', '倒序'],
                          ['asc', '正序'],
                        ] as const
                      ).map(([order, label]) => (
                        <button
                          key={order}
                          type="button"
                          disabled={nodeSortBy === 'manual'}
                          onClick={() => {
                            setNodeSort(nodeSortBy, order);
                            setSettings((prev) => ({ ...prev, nodeSortOrder: order }));
                          }}
                          className={`px-3 py-1 rounded-md font-medium transition-colors ${
                            nodeSortBy === 'manual'
                              ? 'text-slate-400 cursor-not-allowed opacity-60'
                              : nodeSortOrder === order
                              ? 'bg-white dark:bg-black text-blue-600 dark:text-blue-400 shadow-sm'
                              : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className={`grid ${sortColsClass} gap-1.5 text-xs`}>
                    {(
                      [
                        ['manual', '默认（手动）'],
                        ['updatedAt', '更新时间'],
                        ['createdAt', '创建时间'],
                        ['title', '文件名'],
                      ] as const
                    ).map(([field, label]) => (
                      <button
                        key={field}
                        type="button"
                        onClick={() => {
                          const nextOrder =
                            field === 'title' && nodeSortBy === 'manual' ? 'asc' : nodeSortOrder;
                          setNodeSort(field, nextOrder);
                          setSettings((prev) => ({
                            ...prev,
                            nodeSortBy: field,
                            nodeSortOrder: nextOrder,
                          }));
                        }}
                        className={`px-2.5 py-1.5 rounded-lg border text-center font-medium transition-colors ${
                          nodeSortBy === field
                            ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400'
                            : 'border-slate-200 dark:border-neutral-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-neutral-900'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-4 flex items-center justify-between gap-4 flex-wrap">
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100">Markdown 默认视图模式</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      打开 Markdown 文档时的默认布局（纯代码文件会自动优先使用纯文本模式）
                    </div>
                  </div>
                  <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-neutral-900 text-xs">
                    {(
                      [
                        ['edit', '纯文本'],
                        ['split', '分屏'],
                        ['preview', '纯预览'],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() =>
                          updateSettings((prev) => ({
                            ...prev,
                            defaultMarkdownViewMode: m,
                          }))
                        }
                        className={`px-3 py-1 rounded-md font-medium ${
                          settings.defaultMarkdownViewMode === m
                            ? 'bg-white dark:bg-black text-blue-600 dark:text-blue-400 shadow-sm'
                            : 'text-slate-500'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-4 space-y-3">
                  <div className="text-xs font-bold text-slate-900 dark:text-slate-100">代码与文本编辑器参数</div>
                  <div className={`grid ${isTwoCol ? 'grid-cols-2' : 'grid-cols-1'} gap-x-6 gap-y-3 text-xs`}>
                    <div className={`${isTwoCol ? 'col-span-2' : ''} flex items-center justify-between gap-3 flex-wrap`}>
                      <span className="text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">代码高亮配色方案</span>
                      <select
                        value={settings.codeHighlightTheme}
                        onChange={(e) =>
                          updateSettings((prev) => ({
                            ...prev,
                            codeHighlightTheme:
                              e.target.value === 'hc' || e.target.value === 'legacy' ? e.target.value : 'enhanced',
                          }))
                        }
                        className="min-w-0 max-w-full px-2.5 py-1 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-800 dark:text-slate-100"
                      >
                        <option value="enhanced">优化配色（GitHub Light / One Dark Pro）</option>
                        <option value="hc">高对比度（High Contrast）</option>
                        <option value="legacy">经典默认</option>
                      </select>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">代码字号</span>
                      <select
                        value={settings.codeFontSize}
                        onChange={(e) =>
                          updateSettings((prev) => ({ ...prev, codeFontSize: Number(e.target.value) }))
                        }
                        className="px-2 py-1 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-800 dark:text-slate-100"
                      >
                        {[12, 13, 13.5, 14, 15, 16].map((sz) => (
                          <option key={sz} value={sz}>
                            {sz} px
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">Tab 缩进宽度</span>
                      <select
                        value={settings.codeTabSize}
                        onChange={(e) =>
                          updateSettings((prev) => ({ ...prev, codeTabSize: Number(e.target.value) === 4 ? 4 : 2 }))
                        }
                        className="px-2 py-1 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-800 dark:text-slate-100"
                      >
                        <option value={2}>2 空格</option>
                        <option value={4}>4 空格</option>
                      </select>
                    </div>
                    <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                      <span className="text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">代码编辑器默认自动换行</span>
                      <input
                        type="checkbox"
                        checked={settings.codeWordWrap}
                        onChange={(e) =>
                          updateSettings((prev) => ({ ...prev, codeWordWrap: e.target.checked }))
                        }
                        className="rounded accent-blue-600 shrink-0"
                      />
                    </label>
                    <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                      <span className="text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">PDF / Word 自动断点续读</span>
                      <input
                        type="checkbox"
                        checked={settings.resumeReadingProgress}
                        onChange={(e) =>
                          updateSettings((prev) => ({ ...prev, resumeReadingProgress: e.target.checked }))
                        }
                        className="rounded accent-blue-600 shrink-0"
                      />
                    </label>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">多文档 Tab 最大数量</span>
                      <select
                        value={settings.maxOpenTabs}
                        onChange={(e) =>
                          updateSettings((prev) => ({ ...prev, maxOpenTabs: Number(e.target.value) }))
                        }
                        className="px-2 py-1 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-800 dark:text-slate-100"
                      >
                        {[10, 20, 30, 50].map((n) => (
                          <option key={n} value={n}>
                            最多 {n} 个标签
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-4 flex items-center justify-between gap-4 flex-wrap">
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100">界面布局尺寸</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">恢复左侧目录树（268px）与 Markdown 大纲（248px）默认宽度</div>
                  </div>
                  <button
                    type="button"
                    onClick={handleResetLayoutWidths}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-700 dark:text-slate-200"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    恢复默认宽度
                  </button>
                </div>
              </div>
            )}

            {tab === 'sync_trash' && !isPureLocal && (
              <div className="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-3.5 space-y-3 text-xs shrink-0">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <div className="font-bold text-slate-900 dark:text-slate-100">同步规则配置</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        服务端：{getApiBase() || window.location.origin} · {user?.displayName}（{isOffline ? '离线' : '在线'}）
                      </div>
                    </div>
                  </div>

                  <div className={`grid ${isTwoCol ? "grid-cols-2" : "grid-cols-1"} gap-2.5`}>
                    <label className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-neutral-900/70 cursor-pointer select-none">
                      <div>
                        <div className="font-medium text-slate-800 dark:text-slate-100">启用自动同步</div>
                        <div className="text-[10px] text-slate-400">关闭后仅保存本机，需手动点击同步</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.autoSyncEnabled}
                        onChange={(e) =>
                          updateSettings((prev) => ({ ...prev, autoSyncEnabled: e.target.checked }))
                        }
                        className="rounded accent-blue-600"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-neutral-900/70 cursor-pointer select-none">
                      <div>
                        <div className="font-medium text-slate-800 dark:text-slate-100">本地文件变更实时监听</div>
                        <div className="text-[10px] text-slate-400">外部编辑器保存后自动触发同步检测</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.watchLocalFilesEnabled}
                        onChange={(e) =>
                          updateSettings((prev) => ({ ...prev, watchLocalFilesEnabled: e.target.checked }))
                        }
                        className="rounded accent-blue-600"
                      />
                    </label>

                    <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-neutral-900/70">
                      <span className="text-slate-700 dark:text-slate-200">自动同步间隔</span>
                      <select
                        disabled={!settings.autoSyncEnabled}
                        value={settings.autoSyncIntervalSec}
                        onChange={(e) =>
                          updateSettings((prev) => ({ ...prev, autoSyncIntervalSec: Number(e.target.value) }))
                        }
                        className="px-2 py-1 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-800 dark:text-slate-100 disabled:opacity-45"
                      >
                        <option value={10}>10 秒</option>
                        <option value={30}>30 秒（默认）</option>
                        <option value={60}>1 分钟</option>
                        <option value={120}>2 分钟</option>
                        <option value={300}>5 分钟</option>
                      </select>
                    </div>

                    <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-neutral-900/70">
                      <span className="text-slate-700 dark:text-slate-200">断网重连巡检间隔</span>
                      <select
                        disabled={!settings.autoSyncEnabled}
                        value={settings.reconnectIntervalSec}
                        onChange={(e) =>
                          updateSettings((prev) => ({ ...prev, reconnectIntervalSec: Number(e.target.value) }))
                        }
                        className="px-2 py-1 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-800 dark:text-slate-100 disabled:opacity-45"
                      >
                        <option value={10}>10 秒</option>
                        <option value={15}>15 秒（默认）</option>
                        <option value={30}>30 秒</option>
                        <option value={60}>60 秒</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-4 flex items-center justify-between gap-4 flex-wrap">
                  <div className="flex items-start gap-2.5">
                    <Trash2 className="w-4 h-4 text-red-500 mt-0.5 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-slate-900 dark:text-slate-100">回收站自动清理周期</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">超过保留天数的已删除文档将被自动永久清理</div>
                    </div>
                  </div>
                  <select
                    disabled={isOffline || savingRetention}
                    value={retentionDays}
                    onChange={async (e) => {
                      const next = Number(e.target.value);
                      setSavingRetention(true);
                      try {
                        const res = await api.updateTrashSettings(next);
                        setRetentionDays(res.retentionDays);
                        showTip(res.retentionDays === 0 ? '已关闭回收站自动清理' : `已设为 ${res.retentionDays} 天自动清理`);
                      } catch (err) {
                        showTip(err instanceof Error ? err.message : '保存失败', 'error');
                      } finally {
                        setSavingRetention(false);
                      }
                    }}
                    className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-800 dark:text-slate-100"
                  >
                    <option value={0}>不自动清理</option>
                    <option value={7}>7 天后自动清理</option>
                    <option value={30}>30 天后自动清理</option>
                    <option value={90}>90 天后自动清理</option>
                  </select>
                </div>

                <div className="flex-1 min-h-0 flex flex-col rounded-xl border border-slate-200 dark:border-neutral-800 p-4 gap-2.5 overflow-hidden">
                  <div className="flex items-center justify-between shrink-0">
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      本机已绑定双向同步文件（{localLinks.length}）
                    </div>
                    <span className="text-[11px] text-slate-400">支持 Markdown 及全部开启云同步的文本/代码文件</span>
                  </div>
                  {localLinks.length === 0 ? (
                    <div className="text-xs text-slate-400 py-3">当前设备尚未绑定任何本地双向同步文件</div>
                  ) : (
                    <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-0.5">
                      {localLinks.map((link) => (
                        <div
                          key={link.nodeId}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 dark:bg-neutral-900 border border-slate-200/70 dark:border-neutral-800 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-slate-800 dark:text-slate-100 truncate">
                              {nodeTitleMap.get(link.nodeId) || '已删除节点'}
                            </div>
                            <div className="text-[11px] text-slate-400 truncate font-mono">{link.localPath}</div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => void revealLocalMarkdownInExplorer(link.localPath)}
                              className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-neutral-800 text-slate-500"
                              title="打开所在本地目录"
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (!workspaceKey) return;
                                removeLocalMarkdownLink(workspaceKey, link.nodeId);
                                setLocalLinks(listLocalMarkdownLinks(workspaceKey));
                                showTip('已解除该文件的本地双向绑定');
                              }}
                              className="p-1.5 rounded hover:bg-red-50 dark:hover:bg-red-950/60 text-slate-400 hover:text-red-500"
                              title="解除绑定"
                            >
                              <Unlink className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'shortcuts' && (
              <div className="space-y-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mb-3">常用快捷键与效率语法</h3>
                {SHORTCUTS.map((sc) => (
                  <div
                    key={sc.keys}
                    className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-lg border border-slate-200/80 dark:border-neutral-800 bg-slate-50/50 dark:bg-neutral-900/40 text-xs"
                  >
                    <span className="text-slate-700 dark:text-slate-200">{sc.desc}</span>
                    <kbd className="px-2 py-0.5 rounded bg-white dark:bg-black border border-slate-200 dark:border-neutral-700 font-mono text-[11px] text-slate-600 dark:text-slate-300 shrink-0">
                      {sc.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={logoutConfirmOpen}
        title="退出登录"
        description="确定要退出当前账号吗？未同步的本地编辑内容可能会丢失。"
        confirmText="确认退出"
        danger
        onConfirm={() => {
          setLogoutConfirmOpen(false);
          onClose();
          logout();
        }}
        onCancel={() => setLogoutConfirmOpen(false)}
      />
    </div>
  );
};
