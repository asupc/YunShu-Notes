import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  CloudUpload,
  ExternalLink,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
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
  const showTip = useAppStore((s) => s.showTip);

  const [folders, setFolders] = useState<string[]>(loadSavedLocalFolders);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(loadSavedExpandedDirs);
  const autoLoadedDirsRef = useRef<Set<string>>(new Set());
  const [childrenMap, setChildrenMap] = useState<Record<string, LocalDirEntry[]>>({});
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set());
  const [selectedDir, setSelectedDir] = useState<string | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');
  const [creating, setCreating] = useState<{ parentDir: string; isDir: boolean } | null>(null);
  const [createName, setCreateName] = useState('');
  const [picking, setPicking] = useState(false);

  const loadDir = useCallback(
    async (dirPath: string) => {
      if (!isTauriRuntime()) return;
      setLoadingDirs((prev) => new Set(prev).add(dirPath));
      try {
        const list = await tauriInvoke<LocalDirEntry[]>('list_local_dir_entries', { dirPath });
        setChildrenMap((prev) => ({ ...prev, [dirPath]: list }));
      } catch (err) {
        showTip(err instanceof Error ? err.message : '读取本地目录失败', 'error');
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
        if (!childrenMap[dirPath]) {
          void loadDir(dirPath);
        }
      }
      return next;
    });
  };

  const handleSubmitCreate = async () => {
    if (!creating) return;
    const name = createName.trim();
    if (!name) {
      setCreating(null);
      return;
    }
    try {
      const created = await tauriInvoke<LocalDirEntry>('create_local_workspace_entry', {
        parentDir: creating.parentDir,
        name,
        isDir: creating.isDir,
      });
      setCreating(null);
      setCreateName('');
      await loadDir(creating.parentDir);
      if (created.isDir) {
        setExpandedDirs((prev) => new Set(prev).add(created.path));
        await loadDir(created.path);
      } else {
        await openLocalWorkspaceFileFromDisk(created.path, { registerInRecent: false });
      }
    } catch (err) {
      showTip(err instanceof Error ? err.message : '新建失败', 'error');
    }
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
        <div style={{ paddingLeft: `${depth * 12 + 18}px` }} className="py-1 text-[11px] text-slate-400">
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
        {creating && creating.parentDir === dirPath && (
          <div
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
            className="pr-1 py-1 flex items-center gap-1"
          >
            {creating.isDir ? (
              <Folder className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            ) : (
              <FileCode2 className="w-3.5 h-3.5 text-blue-500 shrink-0" />
            )}
            <input
              autoFocus
              type="text"
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSubmitCreate();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setCreating(null);
                  setCreateName('');
                }
              }}
              onBlur={() => {
                if (!createName.trim()) setCreating(null);
              }}
              placeholder={creating.isDir ? '新文件夹名...' : '新文件名（如 note.md）...'}
              className="flex-1 min-w-0 px-1.5 py-0.5 text-xs rounded border border-blue-500 bg-white dark:bg-black text-slate-800 dark:text-slate-100 outline-none"
            />
          </div>
        )}
        {items.map((entry) => {
          if (entry.isDir) {
            const isOpen = expandedDirs.has(entry.path);
            const isSel = selectedDir === entry.path;
            return (
              <div key={entry.path}>
                <div
                  onClick={() => toggleDir(entry.path)}
                  style={{ paddingLeft: `${depth * 12 + 4}px` }}
                  title={entry.path}
                  className={`group flex items-center justify-between gap-1 pr-1.5 py-1 rounded text-xs cursor-pointer transition-colors ${
                    isSel
                      ? 'bg-slate-200/80 dark:bg-neutral-800/80 text-slate-900 dark:text-slate-100 font-medium'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-neutral-900'
                  }`}
                >
                  <div className="flex items-center gap-1 min-w-0 flex-1">
                    {isOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    )}
                    {isOpen ? (
                      <FolderOpen className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    ) : (
                      <Folder className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    )}
                    <span className="truncate">{entry.name}</span>
                  </div>
                  <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpandedDirs((prev) => new Set(prev).add(entry.path));
                        if (!childrenMap[entry.path]) void loadDir(entry.path);
                        setCreating({ parentDir: entry.path, isDir: false });
                        setCreateName('');
                      }}
                      className="p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-500"
                      title="在此目录新建文件"
                    >
                      <FilePlus2 className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpandedDirs((prev) => new Set(prev).add(entry.path));
                        if (!childrenMap[entry.path]) void loadDir(entry.path);
                        setCreating({ parentDir: entry.path, isDir: true });
                        setCreateName('');
                      }}
                      className="p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-500"
                      title="在此目录新建子文件夹"
                    >
                      <FolderPlus className="w-3 h-3" />
                    </button>
                  </div>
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
              onDoubleClick={() => {
                if (!canOpen) {
                  void openWithSystemApp(entry);
                }
              }}
              style={{ paddingLeft: `${depth * 12 + 20}px` }}
              title={canOpen ? entry.path : `${entry.path}\n双击使用本地默认软件打开`}
              className={`group flex items-center justify-between gap-1 pr-1.5 py-1 rounded text-xs transition-colors cursor-pointer ${
                !canOpen
                  ? isSelectedExternal
                    ? 'bg-slate-200/80 dark:bg-neutral-800/80 text-slate-800 dark:text-slate-100 font-medium'
                    : 'text-slate-500 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-neutral-900'
                  : isActive
                  ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 font-semibold ring-1 ring-amber-200/80 dark:ring-amber-900/80'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-neutral-900'
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                {entry.ext === 'pdf' ? (
                  <FileText className="w-3.5 h-3.5 text-red-500 shrink-0" />
                ) : isMd ? (
                  <FileCode2 className="w-3.5 h-3.5 text-purple-500 shrink-0" />
                ) : entry.isText ? (
                  <FileCode2 className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                ) : (
                  <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                )}
                <span className="truncate">{entry.name}</span>
              </div>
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
              {isActive && canOpen && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    window.dispatchEvent(
                      new CustomEvent('yunshu-trigger-local-upload', {
                        detail: { localPath: entry.path },
                      })
                    );
                  }}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-medium shrink-0"
                  title="上传到云端并开启双向同步"
                >
                  <CloudUpload className="w-3 h-3" />
                  <span>上传</span>
                </button>
              )}
            </div>
          );
        })}
        {items.length === 0 && !isLoading && (
          <div style={{ paddingLeft: `${depth * 12 + 20}px` }} className="py-1 text-[11px] text-slate-400">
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
        <div className="space-y-1">
          {folders.map((dirPath) => {
            const isOpen = expandedDirs.has(dirPath);
            const rootName = getFolderDisplayName(dirPath);
            return (
              <div key={dirPath} className="space-y-0.5">
                <div
                  onClick={() => toggleDir(dirPath)}
                  title={dirPath}
                  className="group flex items-center justify-between gap-1 px-1.5 py-1 rounded-md bg-slate-100/80 dark:bg-neutral-900/90 hover:bg-slate-200/70 dark:hover:bg-neutral-800 cursor-pointer text-xs"
                >
                  <div className="flex items-center gap-1 min-w-0 flex-1">
                    {isOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    )}
                    <FolderOpen className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                    <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">{rootName}</span>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0 opacity-70 group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpandedDirs((prev) => new Set(prev).add(dirPath));
                        setCreating({ parentDir: dirPath, isDir: false });
                        setCreateName('');
                      }}
                      className="p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-500"
                      title="新建文件"
                    >
                      <FilePlus2 className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpandedDirs((prev) => new Set(prev).add(dirPath));
                        setCreating({ parentDir: dirPath, isDir: true });
                        setCreateName('');
                      }}
                      className="p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-500"
                      title="新建文件夹"
                    >
                      <FolderPlus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void loadDir(dirPath);
                      }}
                      className="p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-500"
                      title="刷新目录"
                    >
                      <RefreshCw className={`w-3 h-3 ${loadingDirs.has(dirPath) ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void revealPath(dirPath);
                      }}
                      className="p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-500"
                      title="在系统资源管理器中打开"
                    >
                      <FolderOpen className="w-3 h-3" />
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
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                {isOpen && <div className="pt-0.5">{renderEntries(dirPath, 1)}</div>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
