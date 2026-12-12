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
  Loader2,
  Pencil,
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

interface LocalSearchMatchLine {
  line: number;
  text: string;
}

interface LocalSearchFileHit {
  name: string;
  path: string;
  rootPath: string;
  relativePath: string;
  ext: string;
  isText: boolean;
  size: number;
  nameMatched: boolean;
  contentMatchCount: number;
  snippets: LocalSearchMatchLine[];
}

interface LocalWorkspaceSearchResponse {
  hits: LocalSearchFileHit[];
  scannedFiles: number;
  truncated: boolean;
}

const LOCAL_FOLDERS_KEY = 'yunshu_local_folders_v1';
const LOCAL_EXPANDED_DIRS_KEY = 'yunshu_local_expanded_dirs_v1';
const LOCAL_SEARCH_OPTS_KEY = 'yunshu_local_search_opts_v1';

interface LocalSearchOptions {
  searchFilename: boolean;
  searchContent: boolean;
  caseSensitive: boolean;
}

function loadSavedSearchOptions(): LocalSearchOptions {
  try {
    const raw = localStorage.getItem(LOCAL_SEARCH_OPTS_KEY);
    if (!raw) return { searchFilename: true, searchContent: true, caseSensitive: false };
    const parsed = JSON.parse(raw);
    let searchFilename = typeof parsed?.searchFilename === 'boolean' ? parsed.searchFilename : true;
    let searchContent = typeof parsed?.searchContent === 'boolean' ? parsed.searchContent : true;
    if (!searchFilename && !searchContent) {
      searchFilename = true;
      searchContent = true;
    }
    const caseSensitive = typeof parsed?.caseSensitive === 'boolean' ? parsed.caseSensitive : false;
    return { searchFilename, searchContent, caseSensitive };
  } catch {
    return { searchFilename: true, searchContent: true, caseSensitive: false };
  }
}

function saveSearchOptions(opts: LocalSearchOptions): void {
  try {
    localStorage.setItem(LOCAL_SEARCH_OPTS_KEY, JSON.stringify(opts));
  } catch {
    /* ignore */
  }
}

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

function getParentDirPath(targetPath: string): string | null {
  const cleaned = targetPath.replace(/[\\/]+$/, '');
  const idx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  if (idx <= 0) return null;
  return cleaned.slice(0, idx);
}

function normalizePathKey(p: string): string {
  return p.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlightMatch(text: string, query: string, caseSensitive: boolean): React.ReactNode {
  if (!query) return text;
  const regex = new RegExp(escapeRegExp(query), caseSensitive ? 'g' : 'gi');
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let keyIdx = 0;
  for (const m of text.matchAll(regex)) {
    const idx = m.index ?? -1;
    if (idx < 0 || !m[0]) continue;
    if (idx > lastIndex) {
      nodes.push(text.slice(lastIndex, idx));
    }
    nodes.push(
      <mark
        key={`hl-${keyIdx++}`}
        className="bg-amber-200/90 dark:bg-amber-500/35 text-inherit rounded-sm px-0.5"
      >
        {m[0]}
      </mark>
    );
    lastIndex = idx + m[0].length;
  }
  if (nodes.length === 0) return text;
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function getRelativeDirLabel(rootPath: string, relativePath: string): string {
  const rootName = getFolderDisplayName(rootPath);
  const normRel = relativePath.replace(/\\/g, '/');
  const slashIdx = normRel.lastIndexOf('/');
  if (slashIdx <= 0) return rootName;
  return `${rootName} / ${normRel.slice(0, slashIdx)}`;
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
  const [searchOpts, setSearchOpts] = useState<LocalSearchOptions>(loadSavedSearchOptions);
  const { searchFilename, searchContent, caseSensitive } = searchOpts;

  useEffect(() => {
    saveSearchOptions(searchOpts);
  }, [searchOpts]);

  const toggleSearchFilename = () => {
    setSearchOpts((prev) => {
      if (prev.searchFilename && !prev.searchContent) return prev;
      return { ...prev, searchFilename: !prev.searchFilename };
    });
  };

  const toggleSearchContent = () => {
    setSearchOpts((prev) => {
      if (prev.searchContent && !prev.searchFilename) return prev;
      return { ...prev, searchContent: !prev.searchContent };
    });
  };

  const toggleCaseSensitive = () => {
    setSearchOpts((prev) => ({ ...prev, caseSensitive: !prev.caseSensitive }));
  };
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<LocalWorkspaceSearchResponse | null>(null);
  const [searchFallbackMode, setSearchFallbackMode] = useState(false);
  const searchSeqRef = useRef(0);
  const childrenMapRef = useRef(childrenMap);
  childrenMapRef.current = childrenMap;

  // 行内重命名状态（支持 F2 快捷键与右键菜单触发）
  const [renamingTarget, setRenamingTarget] = useState<{
    path: string;
    name: string;
    isDir: boolean;
  } | null>(null);
  const [renamingValue, setRenamingValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameSubmittingRef = useRef(false);

  const [dirContextMenu, setDirContextMenu] = useState<{
    x: number;
    y: number;
    path: string;
    name: string;
    isDir: boolean;
    isRoot?: boolean;
    canOpen?: boolean;
    isActive?: boolean;
    entry?: LocalDirEntry;
  } | null>(null);
  const [picking, setPicking] = useState(false);

  const isPathEqualOrUnder = (candidate: string, base: string): boolean => {
    const c = normalizePathKey(candidate);
    const b = normalizePathKey(base);
    return c === b || c.startsWith(`${b}/`);
  };

  const isMountedRoot = useCallback(
    (targetPath: string): boolean => {
      const key = normalizePathKey(targetPath);
      return folders.some((f) => normalizePathKey(f) === key);
    },
    [folders]
  );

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

  const startInlineRename = useCallback(
    (target: { path: string; name: string; isDir: boolean }) => {
      if (!isTauriRuntime()) {
        showTip('重命名本地文件仅支持云树笔记桌面端', 'error');
        return;
      }
      if (isMountedRoot(target.path)) {
        showTip('暂不支持直接重命名已挂载的根目录', 'error');
        return;
      }
      renameSubmittingRef.current = false;
      setRenamingTarget(target);
      setRenamingValue(target.name);
    },
    [isMountedRoot, showTip]
  );

  const cancelInlineRename = useCallback(() => {
    renameSubmittingRef.current = false;
    setRenamingTarget(null);
    setRenamingValue('');
  }, []);

  const commitInlineRename = useCallback(async () => {
    if (!renamingTarget || renameSubmittingRef.current) return;
    const target = renamingTarget;
    const nextName = renamingValue.trim();

    if (!nextName || nextName === target.name) {
      cancelInlineRename();
      return;
    }
    if (/[\\/:*?"<>|]/.test(nextName) || nextName === '.' || nextName === '..') {
      showTip('文件名不能包含 \\ / : * ? " < > | 等非法字符', 'error');
      cancelInlineRename();
      return;
    }

    renameSubmittingRef.current = true;
    try {
      const renamed = await tauriInvoke<LocalDirEntry>('rename_local_workspace_entry', {
        path: target.path,
        newName: nextName,
      });
      const oldPath = target.path;
      const newPath = renamed.path;
      const normOld = normalizePathKey(oldPath);
      const normNewBase = newPath.replace(/[\\/]+$/, '');
      const sep = newPath.includes('\\') && !newPath.includes('/') ? '\\' : '/';

      const remapPath = (p: string): string => {
        const normP = p.replace(/[\\/]+$/, '').replace(/\\/g, '/');
        const normPLower = normP.toLowerCase();
        if (normPLower === normOld) return newPath;
        if (renamed.isDir && normPLower.startsWith(`${normOld}/`)) {
          const suffix = normP.slice(normOld.length + 1);
          return `${normNewBase}${sep}${sep === '\\' ? suffix.replace(/\//g, '\\') : suffix}`;
        }
        return p;
      };

      if (renamed.isDir) {
        setSelectedDir(newPath);
        setSelectedFilePath(null);
        setExpandedDirs((prev) => {
          let changed = false;
          const next = new Set<string>();
          for (const d of prev) {
            const mapped = remapPath(d);
            if (mapped !== d) changed = true;
            next.add(mapped);
          }
          return changed ? next : prev;
        });
        setChildrenMap((prev) => {
          let changed = false;
          const next: Record<string, LocalDirEntry[]> = {};
          for (const [k, entries] of Object.entries(prev)) {
            const mappedKey = remapPath(k);
            if (mappedKey !== k) {
              changed = true;
              autoLoadedDirsRef.current.delete(k);
              autoLoadedDirsRef.current.add(mappedKey);
              next[mappedKey] = entries.map((item) => ({
                ...item,
                path: remapPath(item.path),
              }));
            } else {
              next[k] = entries;
            }
          }
          return changed ? next : prev;
        });
      } else {
        setSelectedFilePath(newPath);
        setSelectedDir(null);
      }

      // 更新搜索结果中的当前命中条目，避免列表闪烁
      setSearchResult((prev) => {
        if (!prev) return prev;
        let changed = false;
        const nextHits = prev.hits.map((hit) => {
          const mapped = remapPath(hit.path);
          if (mapped === hit.path) return hit;
          changed = true;
          const isDirect = normalizePathKey(hit.path) === normOld;
          const normRoot = hit.rootPath.replace(/[\\/]+$/, '').replace(/\\/g, '/');
          const normMapped = mapped.replace(/\\/g, '/');
          const rel =
            normRoot && normMapped.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)
              ? normMapped.slice(normRoot.length + 1)
              : isDirect
              ? renamed.name
              : hit.relativePath;
          return {
            ...hit,
            path: mapped,
            name: isDirect ? renamed.name : hit.name,
            ext: isDirect ? renamed.ext : hit.ext,
            isText: isDirect ? renamed.isText : hit.isText,
            relativePath: rel,
          };
        });
        return changed ? { ...prev, hits: nextHits } : prev;
      });

      // 重新加载父目录以保证排序与磁盘完全同步
      const parentDir = getParentDirPath(newPath) ?? getParentDirPath(oldPath);
      if (parentDir) {
        const matchedParentKey =
          Object.keys(childrenMapRef.current).find(
            (k) => normalizePathKey(k) === normalizePathKey(parentDir)
          ) ?? parentDir;
        void loadDir(matchedParentKey, { silentError: true });
      }

      // 同步已打开标签页、最近打开记录与编辑器当前会话路径
      useAppStore
        .getState()
        .renameLocalPathRefs(oldPath, newPath, renamed.isDir, renamed.name, renamed.ext);
      window.dispatchEvent(
        new CustomEvent('yunshu-local-entry-renamed', {
          detail: {
            oldPath,
            newPath,
            isDir: renamed.isDir,
            newName: renamed.name,
            newExt: renamed.ext,
          },
        })
      );

      showTip(`已重命名为「${renamed.name}」`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '重命名失败', 'error');
    } finally {
      cancelInlineRename();
    }
  }, [renamingTarget, renamingValue, cancelInlineRename, loadDir, showTip]);

  // 行内重命名输入框自动聚焦，文件默认仅选中扩展名前的主文件名
  useEffect(() => {
    if (!renamingTarget) return;
    const frame = requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (!input) return;
      input.focus();
      const name = renamingTarget.name;
      if (!renamingTarget.isDir) {
        const dotIdx = name.lastIndexOf('.');
        if (dotIdx > 0) {
          input.setSelectionRange(0, dotIdx);
        } else {
          input.select();
        }
      } else {
        input.select();
      }
      input.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [renamingTarget]);

  // F2 快捷键直接行内重命名当前选中的本地文件或子目录
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'F2') return;
      if (renamingTarget) return;
      const el = document.activeElement as HTMLElement | null;
      const inInput =
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.isContentEditable ||
          Boolean(el.closest('.ProseMirror')));
      if (inInput) return;

      const state = useAppStore.getState();
      if (!state.localNavActive) return;

      let target: { path: string; name: string; isDir: boolean } | null = null;
      if (selectedFilePath) {
        target = {
          path: selectedFilePath,
          name: getFolderDisplayName(selectedFilePath),
          isDir: false,
        };
      } else if (selectedDir) {
        target = {
          path: selectedDir,
          name: getFolderDisplayName(selectedDir),
          isDir: true,
        };
      } else if (!state.homeVisible && state.activeNodeId?.startsWith('local:')) {
        const activePath = state.activeNodeId.slice('local:'.length);
        if (activePath && folders.some((f) => isPathEqualOrUnder(activePath, f))) {
          target = {
            path: activePath,
            name: getFolderDisplayName(activePath),
            isDir: false,
          };
        }
      }

      if (!target) return;
      e.preventDefault();
      startInlineRename(target);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [renamingTarget, selectedFilePath, selectedDir, folders, startInlineRename]);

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

  // 递归搜索所有已挂载本地目录中的文件名与文本内容
  const buildFallbackSearch = useCallback(
    (query: string, cs: boolean): LocalWorkspaceSearchResponse => {
      const needle = cs ? query : query.toLowerCase();
      const seen = new Set<string>();
      const hits: LocalSearchFileHit[] = [];
      let scannedFiles = 0;

      for (const entries of Object.values(childrenMapRef.current)) {
        for (const entry of entries) {
          if (entry.isDir) continue;
          const normKey = entry.path.toLowerCase();
          if (seen.has(normKey)) continue;
          seen.add(normKey);
          scannedFiles += 1;

          const matched = cs ? entry.name.includes(needle) : entry.name.toLowerCase().includes(needle);
          if (!matched) continue;

          const rootPath =
            folders.find((f) => isPathEqualOrUnder(entry.path, f)) ?? folders[0] ?? '';
          const normRoot = rootPath.replace(/[\\/]+$/, '').replace(/\\/g, '/');
          const normEntry = entry.path.replace(/\\/g, '/');
          const rel =
            normRoot && normEntry.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)
              ? normEntry.slice(normRoot.length + 1)
              : entry.name;

          hits.push({
            name: entry.name,
            path: entry.path,
            rootPath,
            relativePath: rel,
            ext: entry.ext,
            isText: entry.isText,
            size: entry.size,
            nameMatched: true,
            contentMatchCount: 0,
            snippets: [],
          });
        }
      }

      hits.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
      return { hits, scannedFiles, truncated: false };
    },
    [folders]
  );

  useEffect(() => {
    const q = filterText.trim();
    if (!q || folders.length === 0) {
      searchSeqRef.current += 1;
      setSearching(false);
      setSearchResult(null);
      setSearchFallbackMode(false);
      return;
    }

    const seq = ++searchSeqRef.current;
    setSearching(true);

    const timer = window.setTimeout(() => {
      if (!isTauriRuntime()) {
        if (seq !== searchSeqRef.current) return;
        setSearchFallbackMode(true);
        setSearchResult(
          searchFilename
            ? buildFallbackSearch(q, caseSensitive)
            : { hits: [], scannedFiles: 0, truncated: false }
        );
        setSearching(false);
        return;
      }

      void tauriInvoke<LocalWorkspaceSearchResponse>('search_local_workspace', {
        roots: folders,
        query: q,
        caseSensitive,
        searchFilename,
        searchContent,
        maxResults: 120,
      })
        .then((res) => {
          if (seq !== searchSeqRef.current) return;
          setSearchFallbackMode(false);
          setSearchResult(res);
          setSearching(false);
        })
        .catch(() => {
          if (seq !== searchSeqRef.current) return;
          setSearchFallbackMode(true);
          setSearchResult(
            searchFilename
              ? buildFallbackSearch(q, caseSensitive)
              : { hits: [], scannedFiles: 0, truncated: false }
          );
          setSearching(false);
        });
    }, 120);

    return () => {
      window.clearTimeout(timer);
    };
  }, [filterText, folders, caseSensitive, searchFilename, searchContent, buildFallbackSearch]);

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
      setSelectedFilePath(null);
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
    setSelectedFilePath(null);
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

  const openDirContextMenu = (
    e: React.MouseEvent,
    targetPath: string,
    name: string,
    isRoot = false
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedDir(targetPath);
    setSelectedFilePath(null);
    setDirContextMenu({ x: e.clientX, y: e.clientY, path: targetPath, name, isDir: true, isRoot });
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

  const trimmedQuery = filterText.trim();
  const isSearchActive = trimmedQuery.length > 0;

  const renderFileIcon = (ext: string, isText: boolean) => {
    const isMd = ext === 'md' || ext === 'markdown';
    if (ext === 'pdf') {
      return <FileText className="w-4 h-4 text-red-600 shrink-0" />;
    }
    if (isMd) {
      return <FileCode2 className="w-4 h-4 text-purple-600 shrink-0" />;
    }
    if (isText) {
      return <FileCode2 className="w-4 h-4 text-amber-500 shrink-0" />;
    }
    return <FileText className="w-4 h-4 text-slate-500 shrink-0" />;
  };

  const renderInlineRenameInput = () => (
    <input
      ref={renameInputRef}
      type="text"
      value={renamingValue}
      onChange={(e) => setRenamingValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          void commitInlineRename();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancelInlineRename();
        }
      }}
      onBlur={() => void commitInlineRename()}
      className="flex-1 min-w-0 px-1.5 py-0.5 text-[13px] rounded border border-blue-500 bg-white dark:bg-black text-slate-900 dark:text-slate-100 outline-none"
    />
  );

  const renderSearchResults = (): React.ReactNode => {
    const hits = searchResult?.hits ?? [];

    return (
      <div className="space-y-1 px-0.5">
        <div className="px-1.5 py-0.5 flex items-center justify-between gap-2 text-[11px] text-slate-400">
          {searching && !searchResult ? (
            <span>正在搜索文件名与文本内容...</span>
          ) : (
            <span className="truncate">
              找到 {hits.length}
              {searchResult?.truncated ? '+' : ''} 个匹配文件
              {searchFallbackMode ? '（已展开目录文件名）' : ''}
            </span>
          )}
          {searching && searchResult && (
            <span className="text-blue-500 shrink-0">更新中...</span>
          )}
        </div>

        {!searching && searchResult && hits.length === 0 ? (
          <div className="px-2 py-4 text-center text-xs text-slate-400">
            未找到匹配「{trimmedQuery}」的文件名或内容
          </div>
        ) : (
          <div className="space-y-1">
            {hits.map((hit) => {
              const tabId = `local:${hit.path}`;
              const isActive = !homeVisible && activeNodeId === tabId;
              const canOpen = hit.isText || hit.ext === 'pdf';
              const isSelectedExternal = !canOpen && selectedFilePath === hit.path;
              const isRenaming =
                renamingTarget !== null &&
                normalizePathKey(renamingTarget.path) === normalizePathKey(hit.path);
              const entryObj: LocalDirEntry = {
                name: hit.name,
                path: hit.path,
                isDir: false,
                ext: hit.ext,
                isText: hit.isText,
                size: hit.size,
              };

              return (
                <div
                  key={hit.path}
                  onClick={() => {
                    if (isRenaming) return;
                    setSelectedFilePath(hit.path);
                    setSelectedDir(null);
                    if (!canOpen) return;
                    void openLocalWorkspaceFileFromDisk(hit.path, { registerInRecent: false });
                  }}
                  onDoubleClick={() => {
                    if (isRenaming) return;
                    if (!canOpen) {
                      void openWithSystemApp(entryObj);
                    }
                  }}
                  onContextMenu={(e) => openFileContextMenu(e, entryObj, canOpen, isActive)}
                  title={canOpen ? hit.path : `${hit.path}\n双击使用本地默认软件打开`}
                  className={`group rounded-md px-2 py-1.5 cursor-pointer select-none transition-colors ${
                    !canOpen
                      ? isSelectedExternal
                        ? 'bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-200'
                        : 'text-slate-500 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-neutral-900'
                      : isActive
                      ? 'bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-200'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-neutral-900'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {renderFileIcon(hit.ext, hit.isText)}
                    {isRenaming ? (
                      renderInlineRenameInput()
                    ) : (
                      <>
                        <span
                          className={`truncate flex-1 min-w-0 text-[13px] ${
                            isActive ? 'font-semibold' : 'font-medium'
                          }`}
                        >
                          {hit.nameMatched
                            ? highlightMatch(hit.name, trimmedQuery, caseSensitive)
                            : hit.name}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {hit.nameMatched && (
                            <span className="px-1 py-0.5 rounded text-[10px] leading-none bg-blue-100/90 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300">
                              文件名
                            </span>
                          )}
                          {hit.contentMatchCount > 0 && (
                            <span className="px-1 py-0.5 rounded text-[10px] leading-none bg-amber-100/90 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300">
                              {hit.contentMatchCount} 处
                            </span>
                          )}
                          {!canOpen && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void openWithSystemApp(entryObj);
                              }}
                              className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-slate-300/70 dark:hover:bg-neutral-700 text-slate-500 dark:text-slate-300 transition-opacity"
                              title="使用本地软件打开"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>

                  <div className="pl-[22px] text-[11px] text-slate-400 dark:text-slate-500 truncate">
                    {getRelativeDirLabel(hit.rootPath, hit.relativePath)}
                  </div>

                  {hit.snippets.length > 0 && (
                    <div className="pl-[22px] mt-1 space-y-0.5">
                      {hit.snippets.map((snippet) => (
                        <div
                          key={`${hit.path}:${snippet.line}`}
                          className="flex items-baseline gap-1.5 text-[11.5px] leading-snug text-slate-600 dark:text-slate-300 min-w-0"
                        >
                          <span className="font-mono text-[10px] text-slate-400 dark:text-slate-500 shrink-0">
                            L{snippet.line}
                          </span>
                          <span className="truncate flex-1 min-w-0">
                            {highlightMatch(snippet.text, trimmedQuery, caseSensitive)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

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
    const items = list ?? [];

    return (
      <>
        {items.map((entry) => {
          const isRenaming =
            renamingTarget !== null &&
            normalizePathKey(renamingTarget.path) === normalizePathKey(entry.path);

          if (entry.isDir) {
            const isOpen = expandedDirs.has(entry.path);
            const isSel = selectedDir === entry.path;
            return (
              <div key={entry.path}>
                <div
                  onClick={() => {
                    if (isRenaming) return;
                    toggleDir(entry.path);
                  }}
                  onContextMenu={(e) => openDirContextMenu(e, entry.path, entry.name, false)}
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
                  {isRenaming ? (
                    renderInlineRenameInput()
                  ) : (
                    <span className="truncate flex-1 min-w-0">{entry.name}</span>
                  )}
                </div>
                {isOpen && renderEntries(entry.path, depth + 1)}
              </div>
            );
          }

          const tabId = `local:${entry.path}`;
          const isActive = !homeVisible && activeNodeId === tabId;
          const canOpen = entry.isText || entry.ext === 'pdf';
          const isSelectedExternal = !canOpen && selectedFilePath === entry.path;

          return (
            <div
              key={entry.path}
              onClick={() => {
                if (isRenaming) return;
                setSelectedFilePath(entry.path);
                setSelectedDir(null);
                if (!canOpen) return;
                void openLocalWorkspaceFileFromDisk(entry.path, { registerInRecent: false });
              }}
              onContextMenu={(e) => openFileContextMenu(e, entry, canOpen, isActive)}
              onDoubleClick={() => {
                if (isRenaming) return;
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
              {renderFileIcon(entry.ext, entry.isText)}
              {isRenaming ? (
                renderInlineRenameInput()
              ) : (
                <>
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
                </>
              )}
            </div>
          );
        })}
        {items.length === 0 && !isLoading && (
          <div style={{ paddingLeft: `${depth * 16 + 32}px` }} className="py-1 text-xs text-slate-400">
            空目录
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
          {folders.length > 0 && !isSearchActive && (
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
        <div className="px-1 space-y-1">
          <div className="flex items-center gap-1 px-2 h-7 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-black focus-within:border-blue-500">
            {searching ? (
              <Loader2 className="w-3 h-3 text-blue-500 animate-spin shrink-0" />
            ) : (
              <Search className="w-3 h-3 text-slate-400 shrink-0" />
            )}
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={
                searchFilename && searchContent
                  ? '搜索本地文件名或内容...'
                  : searchFilename
                  ? '搜索本地文件名...'
                  : '搜索本地文件内容...'
              }
              className="flex-1 min-w-0 text-[11px] bg-transparent outline-none text-slate-700 dark:text-slate-200 placeholder:text-slate-400"
            />
            <button
              type="button"
              onClick={toggleCaseSensitive}
              className={`px-1 h-4.5 rounded text-[10px] font-mono leading-none transition-colors shrink-0 ${
                caseSensitive
                  ? 'bg-blue-100 dark:bg-blue-900/60 text-blue-700 dark:text-blue-200 font-semibold'
                  : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
              title={caseSensitive ? '当前：区分大小写（点击关闭）' : '区分大小写'}
            >
              Aa
            </button>
            {filterText && (
              <button
                type="button"
                onClick={() => setFilterText('')}
                className="text-slate-400 hover:text-slate-600 shrink-0"
                title="清空搜索"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-1 px-0.5">
            <button
              type="button"
              onClick={toggleSearchFilename}
              className={`px-1.5 py-0.5 rounded border text-[10.5px] leading-none transition-colors ${
                searchFilename
                  ? 'bg-blue-100/90 dark:bg-blue-900/50 text-blue-700 dark:text-blue-200 border-blue-200/80 dark:border-blue-800/70 font-medium'
                  : 'bg-transparent text-slate-400 dark:text-slate-500 border-slate-200/80 dark:border-neutral-800 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
              title={
                searchFilename && !searchContent
                  ? '至少保留一项搜索范围'
                  : searchFilename
                  ? '已启用文件名搜索（点击取消）'
                  : '点击启用文件名搜索'
              }
            >
              文件名
            </button>
            <button
              type="button"
              onClick={toggleSearchContent}
              className={`px-1.5 py-0.5 rounded border text-[10.5px] leading-none transition-colors ${
                searchContent
                  ? 'bg-blue-100/90 dark:bg-blue-900/50 text-blue-700 dark:text-blue-200 border-blue-200/80 dark:border-blue-800/70 font-medium'
                  : 'bg-transparent text-slate-400 dark:text-slate-500 border-slate-200/80 dark:border-neutral-800 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
              title={
                searchContent && !searchFilename
                  ? '至少保留一项搜索范围'
                  : searchContent
                  ? '已启用文件内容搜索（点击取消）'
                  : '点击启用文件内容搜索'
              }
            >
              文件内容
            </button>
          </div>
        </div>
      )}

      {folders.length === 0 ? (
        <div className="px-2 py-3 text-center text-[11px] text-slate-400 leading-relaxed">
          点击右上角「打开目录」，像 VS Code 一样直接浏览、编辑并保存目录中的所有文本与 Markdown 文件
        </div>
      ) : isSearchActive ? (
        renderSearchResults()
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
                  onContextMenu={(e) => openDirContextMenu(e, dirPath, rootName, true)}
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
            top: `${Math.min(dirContextMenu.y, window.innerHeight - 140)}px`,
          }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-50 min-w-[190px] py-1 rounded-lg bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 shadow-xl text-xs text-slate-700 dark:text-slate-200"
        >
          {!dirContextMenu.isRoot && (
            <button
              type="button"
              onClick={() => {
                const target = {
                  path: dirContextMenu.path,
                  name: dirContextMenu.name,
                  isDir: dirContextMenu.isDir,
                };
                setDirContextMenu(null);
                startInlineRename(target);
              }}
              className="w-full px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-slate-100 dark:hover:bg-neutral-900 text-left"
            >
              <span className="flex items-center gap-2">
                <Pencil className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span>重命名</span>
              </span>
              <kbd className="text-[10px] text-slate-400">F2</kbd>
            </button>
          )}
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
