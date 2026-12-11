import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  CloudUpload,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { isTauriRuntime, tauriInvoke } from '../lib/api';
import { openLocalWorkspaceFileFromDisk } from '../lib/localFileOpen';
import { useAppStore } from '../store/useAppStore';

export interface LocalDirEntry {
  name: string;
  path: string;
  isDir: boolean;
  ext: string;
  isText: boolean;
  size: number;
}

const LOCAL_FOLDERS_KEY = 'yunshu_local_folders_v1';
const LOCAL_EXPANDED_DIRS_KEY = 'yunshu_local_expanded_dirs_v1';

export function loadSavedLocalFolders(): string[] {
  try {
    const raw = localStorage.getItem(LOCAL_FOLDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function saveLocalFolders(folders: string[]): void {
  try {
    localStorage.setItem(LOCAL_FOLDERS_KEY, JSON.stringify(folders));
  } catch {
    /* ignore */
  }
}

function loadSavedExpandedDirs(): Set<string> {
  try {
    const raw = localStorage.getItem(LOCAL_EXPANDED_DIRS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0));
  } catch {
    return new Set();
  }
}

function saveExpandedDirs(dirs: Set<string>): void {
  try {
    localStorage.setItem(LOCAL_EXPANDED_DIRS_KEY, JSON.stringify(Array.from(dirs)));
  } catch {
    /* ignore */
  }
}

function getFolderDisplayName(folderPath: string): string {
  const cleaned = folderPath.replace(/[\\/]+$/, '');
  return cleaned.split(/[\\/]/).pop() || cleaned;
}

export const LocalFolderExplorer: React.FC = () => {
  const activeNodeId = useAppStore((s) => s.activeNodeId);
  const homeVisible = useAppStore((s) => s.homeVisible);
  const user = useAppStore((s) => s.user);
  const localOnlyMode = useAppStore((s) => s.localOnlyMode);
  const isPureLocal = localOnlyMode && !user;
  const showTip = useAppStore((s) => s.showTip);

  const [folders, setFolders] = useState<string[]>(loadSavedLocalFolders);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(loadSavedExpandedDirs);
  const autoLoadedDirsRef = useRef<Set<string>>(new Set());
  const [childrenMap, setChildrenMap] = useState<Record<string, LocalDirEntry[]>>({});
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set());
  const [selectedDir, setSelectedDir] = useState<string | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');
  const [dirContextMenu, setDirContextMenu] = useState<{
    x: number;
    y: number;
    path: string;
    name: string;
    isDir: boolean;
    canOpen?: boolean;
    isActive?: boolean;
    entry?: LocalDirEntry;
  } | null>(null);
  const [picking, setPicking] = useState(false);

  const isPathEqualOrUnder = (candidate: string, base: string): boolean => {
    const c = candidate.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
    const b = base.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
    return c === b || c.startsWith(`${b}/`);
  };

  const loadDir = useCallback(
    async (dirPath: string, opts?: { silentError?: boolean }): Promise<boolean> => {
      if (!isTauriRuntime()) return false;
      setLoadingDirs((prev) => new Set(prev).add(dirPath));
      try {
        const list = await tauriInvoke<LocalDirEntry[]>('list_local_dir_entries', { dirPath });
        setChildrenMap((prev) => ({ ...prev, [dirPath]: list }));
        return true;
      } catch (err) {
        if (!opts?.silentError) {
          showTip(err instanceof Error ? err.message : '读取本地目录失败', 'error');
        }
        return false;
      } finally {
        setLoadingDirs((prev) => {
          const next = new Set(prev);
          next.delete(dirPath);
          return next;
        });
      }
    },
    [showTip]
  );

  const refreshDirTree = useCallback(
    async (targetDir: string) => {
      if (!isTauriRuntime()) {
        showTip('刷新本地目录仅支持云树笔记桌面端', 'error');
        return;
      }
      const dirsToReload = new Set<string>([targetDir]);
      for (const expanded of expandedDirs) {
        if (isPathEqualOrUnder(expanded, targetDir)) {
          dirsToReload.add(expanded);
        }
      }
      // 清除未展开子目录的旧缓存，确保下次展开也能读取最新磁盘状态
      setChildrenMap((prev) => {
        let changed = false;
        const next: Record<string, LocalDirEntry[]> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (isPathEqualOrUnder(k, targetDir) && !dirsToReload.has(k)) {
            autoLoadedDirsRef.current.delete(k);
            changed = true;
            continue;
          }
          next[k] = v;
        }
        return changed ? next : prev;
      });

      const results = await Promise.all(
        Array.from(dirsToReload).map((d) => loadDir(d, { silentError: d !== targetDir }))
      );
      if (results[0]) {
        showTip(`已刷新目录「${getFolderDisplayName(targetDir)}」`);
      }
    },
    [expandedDirs, loadDir, showTip]
  );

  // 持久化记住本地目录的展开/折叠状态
  useEffect(() => {
    saveExpandedDirs(expandedDirs);
  }, [expandedDirs]);

  // 仅自动加载用户上次保持展开状态的目录（默认全部折叠不展开）
  useEffect(() => {
    if (!isTauriRuntime()) return;
    for (const dir of expandedDirs) {
      if (!childrenMap[dir] && !autoLoadedDirsRef.current.has(dir)) {
        autoLoadedDirsRef.current.add(dir);
        void loadDir(dir);
      }
    }
  }, [expandedDirs, childrenMap, loadDir]);

  // 支持从外部事件（如拖入文件夹）挂载本地目录
  useEffect(() => {
    const onMountFolder = (ev: Event) => {
      const dirPath = (ev as CustomEvent<{ dirPath?: string }>).detail?.dirPath?.trim();
      if (!dirPath) return;
      setFolders((prev) => {
        const exists = prev.some((p) => p.toLowerCase() === dirPath.toLowerCase());
        const next = exists ? prev : [dirPath, ...prev];
        saveLocalFolders(next);
        return next;
      });
      /* 新挂载的本地目录默认保持折叠，由用户按需展开 */
    };
    window.addEventListener('yunshu-open-local-folder', onMountFolder);
    return () => window.removeEventListener('yunshu-open-local-folder', onMountFolder);
  }, [loadDir]);

  const handlePickFolder = async () => {
    if (!isTauriRuntime()) {
      showTip('打开本地目录功能仅支持云树笔记桌面端', 'error');
      return;
    }
    setPicking(true);
    try {
      const picked = await tauriInvoke<string | null>('pick_local_folder');
      if (!picked) return;
      setFolders((prev) => {
        const exists = prev.some((p) => p.toLowerCase() === picked.toLowerCase());
        const next = exists ? prev : [picked, ...prev];
        saveLocalFolders(next);
        return next;
      });
      setExpandedDirs((prev) => new Set(prev).add(picked));
      setSelectedDir(picked);
      await loadDir(picked);
      showTip(`已打开本地目录「${getFolderDisplayName(picked)}」`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '打开文件夹选择框失败', 'error');
    } finally {
      setPicking(false);
    }
  };

  const handleRemoveFolder = (dirPath: string) => {
    setFolders((prev) => {
      const next = prev.filter((p) => p !== dirPath);
      saveLocalFolders(next);
      return next;
    });
    const normPrefix = dirPath.replace(/[\\/]+$/, '').toLowerCase();
    setExpandedDirs((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const d of prev) {
        const dl = d.replace(/[\\/]+$/, '').toLowerCase();
        if (dl === normPrefix || dl.startsWith(normPrefix + '/') || dl.startsWith(normPrefix + '\\')) {
          changed = true;
          continue;
        }
        next.add(d);
      }
      return changed ? next : prev;
    });
    if (selectedDir === dirPath) setSelectedDir(null);
  };

  const handleCollapseAll = () => {
    setExpandedDirs(new Set());
  };

  const toggleDir = (dirPath: string) => {
    setSelectedDir(dirPath);
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
        void loadDir(dirPath);
      }
      return next;
    });
  };

  useEffect(() => {
    if (!dirContextMenu) return;
    const close = () => setDirContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDirContextMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [dirContextMenu]);

  const openDirContextMenu = (e: React.MouseEvent, targetPath: string, name: string) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedDir(targetPath);
    setDirContextMenu({ x: e.clientX, y: e.clientY, path: targetPath, name, isDir: true });
  };

  const openFileContextMenu = (
    e: React.MouseEvent,
    entry: LocalDirEntry,
    canOpen: boolean,
    isActive: boolean
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedFilePath(entry.path);
    setSelectedDir(null);
    setDirContextMenu({
      x: e.clientX,
      y: e.clientY,
      path: entry.path,
      name: entry.name,
      isDir: false,
      canOpen,
      isActive,
      entry,
    });
  };

  const triggerUploadForFile = async (filePath: string, isActive: boolean) => {
    if (!isActive) {
      await openLocalWorkspaceFileFromDisk(filePath, { registerInRecent: false });
      window.setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent('yunshu-trigger-local-upload', {
            detail: { localPath: filePath },
          })
        );
      }, 60);
      return;
    }
    window.dispatchEvent(
      new CustomEvent('yunshu-trigger-local-upload', {
        detail: { localPath: filePath },
      })
    );
  };

  const revealPath = async (targetPath: string) => {
    try {
      await tauriInvoke<void>('reveal_local_path_in_explorer', { path: targetPath });
    } catch (err) {
      showTip(err instanceof Error ? err.message : '打开系统资源管理器失败', 'error');
    }
  };

  const openWithSystemApp = async (entry: LocalDirEntry) => {
    if (!isTauriRuntime()) {
      showTip('使用本地软件打开仅支持云树笔记桌面端', 'error');
      return;
    }
    try {
      await tauriInvoke<void>('open_local_file_with_system_default', { path: entry.path });
      showTip(`已调用本地默认软件打开「${entry.name}」`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '使用本地软件打开失败', 'error');
    }
  };

  const lowerFilter = filterText.trim().toLowerCase();

  const renderEntries = (dirPath: string, depth: number): React.ReactNode => {
    const isLoading = loadingDirs.has(dirPath);
    const list = childrenMap[dirPath];
    if (isLoading && !list) {
      return (
        <div style={{ paddingLeft: `${depth * 16 + 32}px` }} className="py-1 text-xs text-slate-400">
          读取中...
        </div>
      );
    }
    const items = (list ?? []).filter((entry) => {
      if (!lowerFilter) return true;
      return entry.isDir || entry.name.toLowerCase().includes(lowerFilter);
    });

    return (
      <>
        {items.map((entry) => {
          if (entry.isDir) {
            const isOpen = expandedDirs.has(entry.path);
            const isSel = selectedDir === entry.path;
            return (
              <div key={entry.path}>
                <div
                  onClick={() => toggleDir(entry.path)}
                  onContextMenu={(e) => openDirContextMenu(e, entry.path, entry.name)}
                  style={{ paddingLeft: `${depth * 16 + 10}px` }}
                  title={entry.path}
                  className={`group relative flex items-center gap-1.5 py-1.5 text-[13.5px] pr-2 cursor-pointer rounded-md select-none transition-colors overflow-hidden ${
                    isSel
                      ? 'bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-200 font-semibold'
                      : 'hover:bg-slate-200/60 dark:hover:bg-neutral-900 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <span className="w-4 h-4 flex items-center justify-center text-slate-400 shrink-0">
                    {isOpen ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </span>
                  {isOpen ? (
                    <FolderOpen className="w-4 h-4 text-slate-500 shrink-0" />
                  ) : (
                    <Folder className="w-4 h-4 text-slate-500 shrink-0" />
                  )}
                  <span className="truncate flex-1 min-w-0">{entry.name}</span>
                </div>
                {isOpen && renderEntries(entry.path, depth + 1)}
              </div>
            );
          }

          const tabId = `local:${entry.path}`;
          const isActive = !homeVisible && activeNodeId === tabId;
          const canOpen = entry.isText || entry.ext === 'pdf';
          const isMd = entry.ext === 'md' || entry.ext === 'markdown';
          const isSelectedExternal = !canOpen && selectedFilePath === entry.path;

          return (
            <div
              key={entry.path}
              onClick={() => {
                setSelectedFilePath(entry.path);
                setSelectedDir(null);
                if (!canOpen) return;
                void openLocalWorkspaceFileFromDisk(entry.path, { registerInRecent: false });
              }}
              onContextMenu={(e) => openFileContextMenu(e, entry, canOpen, isActive)}
              onDoubleClick={() => {
                if (!canOpen) {
                  void openWithSystemApp(entry);
                }
              }}
              style={{ paddingLeft: `${depth * 16 + 10}px` }}
              title={canOpen ? entry.path : `${entry.path}\n双击使用本地默认软件打开`}
              className={`group relative flex items-center gap-1.5 py-1.5 text-[13.5px] pr-2 rounded-md select-none transition-colors cursor-pointer overflow-hidden ${
                !canOpen
                  ? isSelectedExternal
                    ? 'bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-200 font-semibold'
                    : 'text-slate-500 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-neutral-900'
                  : isActive
                  ? 'bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-200 font-semibold'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-neutral-900'
              }`}
            >
              <span className="w-4 h-4 shrink-0" />
              {entry.ext === 'pdf' ? (
                <FileText className="w-4 h-4 text-red-600 shrink-0" />
              ) : isMd ? (
                <FileCode2 className="w-4 h-4 text-purple-600 shrink-0" />
              ) : entry.isText ? (
                <FileCode2 className="w-4 h-4 text-amber-500 shrink-0" />
              ) : (
                <FileText className="w-4 h-4 text-slate-500 shrink-0" />
              )}
              <span className="truncate flex-1 min-w-0">{entry.name}</span>
              {!canOpen && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void openWithSystemApp(entry);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-500 dark:text-slate-300 shrink-0 transition-opacity"
                  title="使用本地软件打开"
                >
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
          );
        })}
        {items.length === 0 && !isLoading && (
          <div style={{ paddingLeft: `${depth * 16 + 32}px` }} className="py-1 text-xs text-slate-400">
            {lowerFilter ? '无匹配文件' : '空目录'}
          </div>
        )}
      </>
    );
  };

  return (
    <div className="mb-3 pb-2 border-b border-slate-200/80 dark:border-neutral-800 space-y-1.5">
      <div className="px-1.5 py-1 flex items-center justify-between gap-1 text-[11px] text-slate-400">
        <span className="font-semibold text-slate-600 dark:text-slate-300 truncate">本地目录（资源管理器）</span>
        <div className="flex items-center gap-1 shrink-0">
          {folders.length > 0 && (
            <button
              type="button"
              disabled={expandedDirs.size === 0}
              onClick={handleCollapseAll}
              className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-800 text-slate-500 dark:text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed"
              title="一键折叠所有本地目录"
            >
              <ChevronsDownUp className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            disabled={picking}
            onClick={() => void handlePickFolder()}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-medium disabled:opacity-50"
            title="选择一个本机文件夹，像 VS Code 一样浏览和编辑目录内所有文本文件"
          >
            <FolderOpen className="w-3 h-3" />
            <span>{picking ? '选择中...' : '打开目录'}</span>
          </button>
        </div>
      </div>

      {folders.length > 0 && (
        <div className="px-1">
          <div className="flex items-center gap-1 px-2 h-7 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-black focus-within:border-blue-500">
            <Search className="w-3 h-3 text-slate-400 shrink-0" />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="筛选已展开目录中的文件..."
              className="flex-1 min-w-0 text-[11px] bg-transparent outline-none text-slate-700 dark:text-slate-200 placeholder:text-slate-400"
            />
            {filterText && (
              <button
                type="button"
                onClick={() => setFilterText('')}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {folders.length === 0 ? (
        <div className="px-2 py-3 text-center text-[11px] text-slate-400 leading-relaxed">
          点击右上角「打开目录」，像 VS Code 一样直接浏览、编辑并保存目录中的所有文本与 Markdown 文件
        </div>
      ) : (
        <div>
          {folders.map((dirPath) => {
            const isOpen = expandedDirs.has(dirPath);
            const isSel = selectedDir === dirPath;
            const isSpinning = loadingDirs.has(dirPath);
            const rootName = getFolderDisplayName(dirPath);
            return (
              <div key={dirPath}>
                <div
                  onClick={() => toggleDir(dirPath)}
                  onContextMenu={(e) => openDirContextMenu(e, dirPath, rootName)}
                  style={{ paddingLeft: '10px' }}
                  title={dirPath}
                  className={`group relative flex items-center gap-1.5 py-1.5 text-[13.5px] pr-2 cursor-pointer rounded-md select-none transition-colors overflow-hidden ${
                    isSel
                      ? 'bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-200 font-semibold'
                      : 'hover:bg-slate-200/60 dark:hover:bg-neutral-900 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <span className="w-4 h-4 flex items-center justify-center text-slate-400 shrink-0">
                    {isOpen ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </span>
                  {isOpen ? (
                    <FolderOpen className="w-4 h-4 text-slate-500 shrink-0" />
                  ) : (
                    <Folder className="w-4 h-4 text-slate-500 shrink-0" />
                  )}
                  <span className="truncate flex-1 min-w-0">{rootName}</span>
                  <div
                    className={`flex items-center gap-0.5 shrink-0 transition-opacity ${
                      isSpinning ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void refreshDirTree(dirPath);
                      }}
                      className="p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                      title="刷新此目录及所有已展开子目录"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isSpinning ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void revealPath(dirPath);
                      }}
                      className="p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                      title="在系统资源管理器中打开"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveFolder(dirPath);
                      }}
                      className="p-0.5 rounded hover:bg-red-100 dark:hover:bg-red-950/60 text-slate-400 hover:text-red-500"
                      title="关闭此本地目录（不删除磁盘文件）"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {isOpen && <div>{renderEntries(dirPath, 1)}</div>}
              </div>
            );
          })}
        </div>
      )}

      {dirContextMenu && (
        <div
          style={{
            left: `${Math.min(dirContextMenu.x, window.innerWidth - 210)}px`,
            top: `${Math.min(dirContextMenu.y, window.innerHeight - 110)}px`,
          }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-50 min-w-[190px] py-1 rounded-lg bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 shadow-xl text-xs text-slate-700 dark:text-slate-200"
        >
          {!isPureLocal && !dirContextMenu.isDir && dirContextMenu.canOpen && (
            <button
              type="button"
              onClick={() => {
                const target = dirContextMenu.path;
                const active = Boolean(dirContextMenu.isActive);
                setDirContextMenu(null);
                void triggerUploadForFile(target, active);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900 text-left"
            >
              <CloudUpload className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>上传到云端</span>
            </button>
          )}
          {!dirContextMenu.isDir && !dirContextMenu.canOpen && dirContextMenu.entry && (
            <button
              type="button"
              onClick={() => {
                const targetEntry = dirContextMenu.entry!;
                setDirContextMenu(null);
                void openWithSystemApp(targetEntry);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900 text-left"
            >
              <ExternalLink className="w-3.5 h-3.5 text-blue-500 shrink-0" />
              <span>使用本地软件打开</span>
            </button>
          )}
          {dirContextMenu.isDir && (
            <button
              type="button"
              onClick={() => {
                const target = dirContextMenu.path;
                setDirContextMenu(null);
                void refreshDirTree(target);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900 text-left"
            >
              <RefreshCw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>刷新目录</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const target = dirContextMenu.path;
              setDirContextMenu(null);
              void revealPath(target);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900 text-left"
          >
            <FolderOpen className="w-3.5 h-3.5 text-blue-500 shrink-0" />
            <span>在文件资源管理器中打开</span>
          </button>
        </div>
      )}
    </div>
  );
};
