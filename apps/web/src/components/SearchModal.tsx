import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FileCode2,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Filter,
  Folder,
  History,
  Home,
  Inbox,
  Link2,
  Moon,
  RefreshCw,
  Replace,
  ReplaceAll,
  Search,
  Settings,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { NodeType, SearchHit, SearchLineMatch } from '@yunshu/shared';
import { api } from '../lib/api';
import { listLocalMarkdownLinks } from '../lib/localMdSync';
import { loadCachedNoteContent } from '../lib/offlineCache';
import { useAppStore } from '../store/useAppStore';

const FILTER_OPTIONS = [
  { key: 'all', label: '全部' },
  { key: 'note', label: '笔记' },
  { key: 'markdown', label: 'Markdown' },
  { key: 'docx', label: 'Word' },
  { key: 'xlsx', label: 'Excel' },
  { key: 'pdf', label: 'PDF' },
  { key: 'local_md', label: '本地关联' },
] as const;

type FilterKey = (typeof FILTER_OPTIONS)[number]['key'];

const SEARCH_HISTORY_KEY = 'yunshu_search_history_v1';

function loadSearchHistory(): string[] {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 12) : [];
  } catch {
    return [];
  }
}

function pushSearchHistory(term: string): string[] {
  const clean = term.trim();
  if (!clean) return loadSearchHistory();
  const next = [clean, ...loadSearchHistory().filter((t) => t !== clean)].slice(0, 12);
  try {
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

interface QuickCommand {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  icon: React.ReactNode;
  run: () => void | Promise<void>;
}

function NodeTypeIcon({ type }: { type: NodeType }) {
  switch (type) {
    case 'folder':
      return <Folder className="w-4 h-4 text-amber-500 shrink-0" />;
    case 'markdown':
      return <FileCode2 className="w-4 h-4 text-purple-500 shrink-0" />;
    case 'docx':
      return <FileText className="w-4 h-4 text-blue-500 shrink-0" />;
    case 'xlsx':
      return <FileSpreadsheet className="w-4 h-4 text-emerald-500 shrink-0" />;
    case 'pdf':
      return <FileText className="w-4 h-4 text-red-500 shrink-0" />;
    default:
      return <FileText className="w-4 h-4 text-slate-500 shrink-0" />;
  }
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildClientSearchRegExp(
  rawQuery: string,
  opts: { caseSensitive: boolean; wholeWord: boolean; regex: boolean }
): { re: RegExp | null; error?: string } {
  if (!rawQuery) return { re: null };
  let source = opts.regex ? rawQuery : escapeRegExp(rawQuery);
  if (opts.wholeWord) {
    source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  }
  try {
    return { re: new RegExp(source, opts.caseSensitive ? 'gu' : 'giu') };
  } catch (err) {
    return { re: null, error: err instanceof Error ? err.message : '正则表达式语法错误' };
  }
}

function matchPathFilter(fullPath: string, rawFilter: string): boolean {
  const tokens = rawFilter
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (tokens.length === 0) return false;
  const lower = fullPath.toLowerCase();
  const fileName = lower.split('/').pop() || lower;
  for (const token of tokens) {
    if (token.includes('*') || token.includes('?')) {
      const re = new RegExp(
        '^' +
          token
            .toLowerCase()
            .replace(/[.+^${}()|[\]\\]/g, '\\$&')
            .replace(/\*/g, '.*')
            .replace(/\?/g, '.') +
          '$'
      );
      if (re.test(lower) || re.test(fileName)) return true;
    } else if (lower.includes(token.toLowerCase())) {
      return true;
    }
  }
  return false;
}

function extractClientLineMatches(text: string, re: RegExp, maxPerFile = 20): { matches: SearchLineMatch[]; total: number } {
  const matches: SearchLineMatch[] = [];
  let total = 0;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i];
    if (!lineText) continue;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(lineText)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        if (re.lastIndex > lineText.length) break;
        continue;
      }
      total += 1;
      if (matches.length < maxPerFile) {
        const rawStart = m.index;
        const rawEnd = m.index + m[0].length;
        const winStart = Math.max(0, rawStart - 36);
        const winEnd = Math.min(lineText.length, rawEnd + 72);
        const prefix = winStart > 0 ? '…' : '';
        const suffix = winEnd < lineText.length ? '…' : '';
        const sliced = prefix + lineText.slice(winStart, winEnd) + suffix;
        const delta = prefix.length - winStart;
        matches.push({
          line: i + 1,
          text: sliced,
          matchStart: rawStart + delta,
          matchEnd: rawEnd + delta,
        });
      }
    }
  }
  return { matches, total };
}

function renderTitleHighlighted(
  text: string,
  query: string,
  opts: { caseSensitive: boolean; wholeWord: boolean; regex: boolean }
): React.ReactNode {
  if (!query.trim()) return text;
  const { re } = buildClientSearchRegExp(query, opts);
  if (!re) return text;
  re.lastIndex = 0;
  const m = re.exec(text);
  if (!m || m[0].length === 0) return text;
  return (
    <>
      {text.slice(0, m.index)}
      <mark className="bg-amber-200/80 dark:bg-amber-500/35 text-inherit rounded px-0.5">
        {text.slice(m.index, m.index + m[0].length)}
      </mark>
      {text.slice(m.index + m[0].length)}
    </>
  );
}

function renderLineMatchPreview(
  match: SearchLineMatch,
  replaceOpen: boolean,
  replaceText: string
): React.ReactNode {
  const before = match.text.slice(0, Math.max(0, match.matchStart));
  const hitText = match.text.slice(Math.max(0, match.matchStart), Math.max(0, match.matchEnd));
  const after = match.text.slice(Math.max(0, match.matchEnd));
  if (!hitText) return match.text;
  if (replaceOpen) {
    return (
      <>
        {before}
        <span className="bg-red-100 dark:bg-red-950/80 text-red-700 dark:text-red-300 line-through rounded px-0.5">
          {hitText}
        </span>
        {replaceText !== '' && (
          <span className="bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 rounded px-0.5 ml-0.5 font-medium">
            {replaceText}
          </span>
        )}
        {after}
      </>
    );
  }
  return (
    <>
      {before}
      <mark className="bg-amber-200/85 dark:bg-amber-500/35 text-slate-900 dark:text-amber-100 rounded px-0.5 font-medium">
        {hitText}
      </mark>
      {after}
    </>
  );
}

export const SearchModal: React.FC = () => {
  const searchOpen = useAppStore((s) => s.searchOpen);
  const setSearchOpen = useAppStore((s) => s.setSearchOpen);
  const selectNode = useAppStore((s) => s.selectNode);
  const nodes = useAppStore((s) => s.nodes);
  const openTabIds = useAppStore((s) => s.openTabIds);
  const workspaceKey = useAppStore((s) => s.workspaceKey);
  const isOffline = useAppStore((s) => s.isOffline);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const openWorkspaceHome = useAppStore((s) => s.openWorkspaceHome);
  const flushCurrentEditor = useAppStore((s) => s.flushCurrentEditor);
  const setInboxOpen = useAppStore((s) => s.setInboxOpen);
  const setTrashOpen = useAppStore((s) => s.setTrashOpen);
  const manualSync = useAppStore((s) => s.manualSync);
  const loadTree = useAppStore((s) => s.loadTree);
  const createNodeDurable = useAppStore((s) => s.createNodeDurable);
  const showTip = useAppStore((s) => s.showTip);

  const [queryText, setQueryText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [pathFilterOpen, setPathFilterOpen] = useState(false);
  const [includeFilter, setIncludeFilter] = useState('');
  const [excludeFilter, setExcludeFilter] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [regexError, setRegexError] = useState<string | null>(null);
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [searchHistory, setSearchHistory] = useState<string[]>(loadSearchHistory);

  const inputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);

  const isCommandMode = queryText.trimStart().startsWith('>');
  const effectiveQuery = isCommandMode ? queryText.trimStart().slice(1).trim() : queryText;

  // 监听来自 App.tsx 的快捷键启动参数（Ctrl+Shift+F / Ctrl+Shift+H / Ctrl+K）
  useEffect(() => {
    const onOpenWithOpts = (ev: Event) => {
      const detail = (ev as CustomEvent<{ query?: string; replace?: boolean; commandMode?: boolean }>).detail;
      if (detail?.commandMode) {
        setQueryText('>');
        setReplaceOpen(false);
      } else {
        if (detail?.query) setQueryText(detail.query);
        if (typeof detail?.replace === 'boolean') setReplaceOpen(detail.replace);
      }
      setSearchOpen(true);
      window.setTimeout(() => {
        if (detail?.replace && (detail?.query || inputRef.current?.value)) {
          replaceInputRef.current?.focus();
          replaceInputRef.current?.select();
        } else {
          inputRef.current?.focus();
          inputRef.current?.select();
        }
      }, 30);
    };
    window.addEventListener('yunshu-open-search-with-options', onOpenWithOpts);
    return () => window.removeEventListener('yunshu-open-search-with-options', onOpenWithOpts);
  }, [setSearchOpen]);

  const localLinkMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!workspaceKey) return map;
    for (const link of listLocalMarkdownLinks(workspaceKey)) {
      map.set(link.nodeId, link.localPath);
    }
    return map;
  }, [workspaceKey, searchOpen]);

  const nodeTitleMap = useMemo(() => new Map(nodes.map((n) => [n.id, n.title])), [nodes]);

  const commands = useMemo<QuickCommand[]>(
    () => [
      {
        id: 'cmd-new-note',
        label: '新建空白笔记',
        hint: '在根目录创建富文本笔记',
        keywords: 'new note 新建 笔记',
        icon: <FilePlus2 className="w-4 h-4 text-blue-500 shrink-0" />,
        run: async () => {
          await flushCurrentEditor();
          const created = await createNodeDurable({
            parentId: null,
            title: '未命名笔记',
            nodeType: 'note',
            section: 'notes',
            contentHtml: '',
            plainText: '',
          });
          selectNode(created.id);
        },
      },
      {
        id: 'cmd-new-md',
        label: '新建 Markdown 文档',
        hint: '在根目录创建独立 Markdown',
        keywords: 'new md markdown 新建 文档',
        icon: <FileCode2 className="w-4 h-4 text-purple-500 shrink-0" />,
        run: async () => {
          await flushCurrentEditor();
          const created = await createNodeDurable({
            parentId: null,
            title: '未命名文档',
            nodeType: 'markdown',
            section: 'notes',
            contentHtml: '',
            plainText: '',
          });
          selectNode(created.id);
        },
      },
      {
        id: 'cmd-sync',
        label: '立即手动同步',
        hint: '刷新远端树与本地待同步队列',
        keywords: 'sync 同步 刷新',
        icon: <RefreshCw className="w-4 h-4 text-emerald-500 shrink-0" />,
        run: async () => {
          await manualSync();
        },
      },
      {
        id: 'cmd-home',
        label: '返回工作台首页',
        hint: '查看最近访问与置顶文档',
        keywords: 'home 首页 工作台',
        icon: <Home className="w-4 h-4 text-slate-500 shrink-0" />,
        run: async () => {
          await flushCurrentEditor();
          openWorkspaceHome();
        },
      },
      {
        id: 'cmd-inbox',
        label: '打开收件箱（Inbox）',
        hint: '查看与归档快捷收集内容',
        keywords: 'inbox 收件箱 收集',
        icon: <Inbox className="w-4 h-4 text-amber-500 shrink-0" />,
        run: () => setInboxOpen(true),
      },
      {
        id: 'cmd-trash',
        label: '打开回收站',
        hint: '恢复误删文档或设置自动清理周期',
        keywords: 'trash 回收站 删除 恢复',
        icon: <Trash2 className="w-4 h-4 text-red-500 shrink-0" />,
        run: () => setTrashOpen(true),
      },
      {
        id: 'cmd-settings',
        label: '打开系统设置',
        hint: '配置同步规则、文件关联、编辑器参数与外观',
        keywords: 'settings 设置 配置 文件关联 打开方式 同步',
        icon: <Settings className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />,
        run: () => window.dispatchEvent(new Event('yunshu-open-settings')),
      },
      {
        id: 'cmd-theme',
        label: theme === 'dark' ? '切换为浅色主题' : '切换为深色主题',
        hint: '即时切换界面明暗模式',
        keywords: 'theme dark light 主题 深色 浅色',
        icon:
          theme === 'dark' ? (
            <Sun className="w-4 h-4 text-amber-400 shrink-0" />
          ) : (
            <Moon className="w-4 h-4 text-indigo-500 shrink-0" />
          ),
        run: () => setTheme(theme === 'dark' ? 'light' : 'dark'),
      },
    ],
    [createNodeDurable, flushCurrentEditor, manualSync, openWorkspaceHome, selectNode, setInboxOpen, setTrashOpen, setTheme, theme]
  );

  useEffect(() => {
    if (searchOpen) {
      setActiveIdx(0);
      setDismissedIds(new Set());
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [searchOpen]);

  const runSearch = useCallback(async () => {
    if (!searchOpen) return;
    if (isCommandMode) {
      setHits([]);
      setTotalMatches(0);
      setRegexError(null);
      setLoading(false);
      return;
    }

    const q = queryText;
    if (!q.trim() && filter !== 'local_md') {
      setHits([]);
      setTotalMatches(0);
      setRegexError(null);
      setLoading(false);
      return;
    }

    setDismissedIds(new Set());

    if (filter === 'local_md') {
      const lower = q.trim().toLowerCase();
      const localHits: SearchHit[] = nodes
        .filter((n) => !n.isDeleted && localLinkMap.has(n.id))
        .filter((n) => {
          if (!lower) return true;
          const path = localLinkMap.get(n.id) ?? '';
          return n.title.toLowerCase().includes(lower) || path.toLowerCase().includes(lower);
        })
        .map((n) => ({
          id: n.id,
          title: n.title,
          nodeType: n.nodeType,
          breadcrumb: [],
          snippet: localLinkMap.get(n.id) ?? '',
          updatedAt: n.updatedAt,
          matchCount: 1,
          matches: [],
        }));
      setHits(localHits);
      setTotalMatches(localHits.length);
      setRegexError(null);
      setLoading(false);
      return;
    }

    // 离线模式：同样支持 Aa / ab / .* / 包含排除过滤 与 逐行匹配
    if (isOffline) {
      setLoading(true);
      try {
        const { re, error } = buildClientSearchRegExp(q, { caseSensitive, wholeWord, regex: useRegex });
        if (!re) {
          setHits([]);
          setTotalMatches(0);
          setRegexError(error || '无效的正则表达式');
          return;
        }
        setRegexError(null);
        const matched: SearchHit[] = [];
        let sum = 0;
        for (const n of nodes) {
          if (n.isDeleted) continue;
          if (filter !== 'all' && n.nodeType !== filter) continue;
          const breadcrumb = n.path
            .split('/')
            .filter((seg) => seg && seg !== 'root' && seg !== n.id)
            .map((pid) => nodeTitleMap.get(pid))
            .filter((t): t is string => Boolean(t));
          const fullPath = [...breadcrumb, n.title].join('/');
          if (includeFilter.trim() && !matchPathFilter(fullPath, includeFilter)) continue;
          if (excludeFilter.trim() && matchPathFilter(fullPath, excludeFilter)) continue;

          re.lastIndex = 0;
          const titleHit = re.test(n.title);
          let lineMatches: SearchLineMatch[] = [];
          let bodyCount = 0;
          if (n.nodeType === 'note' || n.nodeType === 'markdown') {
            const cached = loadCachedNoteContent(n.id);
            const plain = cached?.plainText ?? '';
            const res = extractClientLineMatches(plain, re, 20);
            lineMatches = res.matches;
            bodyCount = res.total;
          }
          if (titleHit || bodyCount > 0) {
            const count = bodyCount + (titleHit && bodyCount === 0 ? 1 : 0);
            sum += count;
            matched.push({
              id: n.id,
              title: n.title,
              nodeType: n.nodeType,
              breadcrumb,
              snippet: lineMatches[0]?.text ?? '',
              updatedAt: n.updatedAt,
              matchCount: count,
              matches: lineMatches,
            });
          }
          if (matched.length >= 60) break;
        }
        setHits(matched);
        setTotalMatches(sum);
      } finally {
        setLoading(false);
      }
      return;
    }

    // 在线全文检索（服务端 FTS5 + 正则/全词/区分大小写/路径过滤 + 逐行匹配）
    setLoading(true);
    try {
      const res = await api.search(q, {
        types: filter === 'all' ? undefined : [filter],
        caseSensitive,
        wholeWord,
        regex: useRegex,
        include: includeFilter,
        exclude: excludeFilter,
      });
      setHits(res.hits || []);
      setTotalMatches(res.totalMatches ?? res.hits.reduce((acc, h) => acc + (h.matchCount ?? 1), 0));
      setRegexError(res.regexError ?? null);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '搜索失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [
    searchOpen,
    isCommandMode,
    queryText,
    filter,
    isOffline,
    caseSensitive,
    wholeWord,
    useRegex,
    includeFilter,
    excludeFilter,
    nodes,
    localLinkMap,
    nodeTitleMap,
    showTip,
  ]);

  useEffect(() => {
    if (!searchOpen) return;
    const timer = window.setTimeout(() => {
      void runSearch();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchOpen, runSearch]);

  const visibleHits = useMemo(() => hits.filter((h) => !dismissedIds.has(h.id)), [hits, dismissedIds]);
  const visibleMatchTotal = useMemo(
    () => visibleHits.reduce((acc, h) => acc + (h.matchCount ?? 1), 0),
    [visibleHits]
  );

  const openTabNodes = useMemo(() => {
    if (isCommandMode) return [];
    const q = queryText.trim().toLowerCase();
    return openTabIds
      .map((id) => nodes.find((n) => n.id === id && !n.isDeleted))
      .filter((n): n is NonNullable<typeof n> => Boolean(n))
      .filter((n) => !q || n.title.toLowerCase().includes(q));
  }, [openTabIds, nodes, queryText, isCommandMode]);

  const matchedCommands = useMemo(() => {
    const q = effectiveQuery.toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.keywords.toLowerCase().includes(q) ||
        c.hint.toLowerCase().includes(q)
    );
  }, [commands, effectiveQuery]);

  type PaletteEntry =
    | { kind: 'hit'; hit: SearchHit; line?: number }
    | { kind: 'tab'; node: (typeof openTabNodes)[number] }
    | { kind: 'cmd'; cmd: QuickCommand };

  const quickEntries = useMemo<PaletteEntry[]>(() => {
    if (isCommandMode) {
      return matchedCommands.map((cmd) => ({ kind: 'cmd', cmd }));
    }
    if (queryText.trim() || filter === 'local_md') {
      const list: PaletteEntry[] = [];
      for (const hit of visibleHits) {
        if (hit.matches && hit.matches.length > 0 && !collapsedIds.has(hit.id)) {
          for (const m of hit.matches) {
            list.push({ kind: 'hit', hit, line: m.line });
          }
        } else {
          list.push({ kind: 'hit', hit });
        }
      }
      return list;
    }
    const list: PaletteEntry[] = [];
    for (const tab of openTabNodes.slice(0, 6)) list.push({ kind: 'tab', node: tab });
    for (const cmd of matchedCommands) list.push({ kind: 'cmd', cmd });
    return list;
  }, [isCommandMode, queryText, filter, visibleHits, collapsedIds, openTabNodes, matchedCommands]);

  useEffect(() => {
    setActiveIdx(0);
  }, [quickEntries.length, queryText, filter]);

  const openDocumentAndFind = async (nodeId: string, keyword?: string, line?: number) => {
    if (keyword?.trim()) {
      setSearchHistory(pushSearchHistory(keyword));
    }
    await flushCurrentEditor();
    selectNode(nodeId);
    setSearchOpen(false);
    const q = keyword?.trim();
    if (q || line) {
      window.setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent('yunshu-find-in-doc', {
            detail: {
              nodeId,
              query: q || '',
              line,
              caseSensitive,
              wholeWord,
              regex: useRegex,
            },
          })
        );
      }, 220);
    }
  };

  const executeEntry = (entry: PaletteEntry) => {
    if (entry.kind === 'hit') {
      void openDocumentAndFind(entry.hit.id, queryText, entry.line);
    } else if (entry.kind === 'tab') {
      void openDocumentAndFind(entry.node.id);
    } else {
      setSearchOpen(false);
      void entry.cmd.run();
    }
  };

  const handleGlobalReplace = async (targetNodeIds: string[]) => {
    if (isOffline) {
      showTip('离线模式下暂不支持跨文档批量替换，请联网后重试', 'error');
      return;
    }
    if (!queryText || regexError || targetNodeIds.length === 0) return;
    setReplacing(true);
    try {
      await flushCurrentEditor();
      const res = await api.searchReplace({
        query: queryText,
        replaceWith: replaceText,
        caseSensitive,
        wholeWord,
        regex: useRegex,
        nodeIds: targetNodeIds,
      });
      setSearchHistory(pushSearchHistory(queryText));
      if (res.updatedNodeIds.length > 0) {
        useAppStore.setState((st) => {
          const nextSeq = { ...st.nodeReloadSeq };
          for (const nid of res.updatedNodeIds) {
            nextSeq[nid] = (nextSeq[nid] ?? 0) + 1;
          }
          return { nodeReloadSeq: nextSeq };
        });
        void loadTree();
      }
      showTip(`已在 ${res.replacedFiles} 篇文档中替换 ${res.replacedCount} 处`);
      void runSearch();
    } catch (err) {
      showTip(err instanceof Error ? err.message : '跨文档替换失败', 'error');
    } finally {
      setReplacing(false);
    }
  };

  const toggleFileCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allCollapsed = visibleHits.length > 0 && visibleHits.every((h) => collapsedIds.has(h.id));
  const toggleCollapseAll = () => {
    if (allCollapsed) {
      setCollapsedIds(new Set());
    } else {
      setCollapsedIds(new Set(visibleHits.map((h) => h.id)));
    }
  };

  const replaceableNodeIds = useMemo(
    () => visibleHits.filter((h) => h.nodeType === 'markdown' || h.nodeType === 'note').map((h) => h.id),
    [visibleHits]
  );

  if (!searchOpen) return null;

  const isSearchingDocs = !isCommandMode && (queryText.trim().length > 0 || filter === 'local_md');

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-start justify-center pt-[6vh] px-4"
      onClick={() => setSearchOpen(false)}
    >
      <div
        className="w-full max-w-3xl bg-white dark:bg-neutral-950 rounded-xl shadow-2xl border border-slate-200 dark:border-neutral-800 overflow-hidden flex flex-col max-h-[84vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部 VS Code 风格搜索 / 替换区 */}
        <div className="px-3.5 pt-3 pb-2.5 border-b border-slate-200 dark:border-neutral-800 space-y-2 bg-slate-50/50 dark:bg-black/40">
          <div className="flex items-center gap-1.5">
            {!isCommandMode && (
              <button
                type="button"
                onClick={() => setReplaceOpen((v) => !v)}
                className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800 shrink-0"
                title="展开/收起跨文档替换 (Ctrl+Shift+H)"
              >
                {replaceOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              </button>
            )}
            <div
              className={`flex-1 flex items-center gap-1.5 px-2.5 h-9 rounded-lg border bg-white dark:bg-black transition-colors ${
                regexError
                  ? 'border-red-500 ring-1 ring-red-500/30'
                  : 'border-slate-200 dark:border-neutral-800 focus-within:border-blue-500'
              }`}
            >
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                ref={inputRef}
                autoFocus
                type="text"
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setSearchOpen(false);
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setActiveIdx((i) => (quickEntries.length ? (i + 1) % quickEntries.length : 0));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActiveIdx((i) => (quickEntries.length ? (i - 1 + quickEntries.length) % quickEntries.length : 0));
                  } else if (e.key === 'Enter' && quickEntries[activeIdx]) {
                    e.preventDefault();
                    executeEntry(quickEntries[activeIdx]);
                  }
                }}
                placeholder={
                  isOffline
                    ? '离线全文搜索（支持正则/全词/区分大小写），或输入 > 执行命令...'
                    : '全文搜索（支持 Aa / 全词 / 正则 / 跨文档替换），或输入 > 执行快捷命令...'
                }
                className="flex-1 text-sm bg-transparent outline-none text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-neutral-500"
              />
              {queryText && (
                <button
                  type="button"
                  onClick={() => setQueryText('')}
                  className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5"
                  title="清空"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              {!isCommandMode && (
                <div className="flex items-center gap-0.5 pl-1 border-l border-slate-200 dark:border-neutral-800">
                  <button
                    type="button"
                    onClick={() => setCaseSensitive((v) => !v)}
                    className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold transition-colors ${
                      caseSensitive
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-neutral-800'
                    }`}
                    title="区分大小写 (Aa)"
                  >
                    Aa
                  </button>
                  <button
                    type="button"
                    onClick={() => setWholeWord((v) => !v)}
                    className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold underline decoration-dotted transition-colors ${
                      wholeWord
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-neutral-800'
                    }`}
                    title="全词匹配 (ab)"
                  >
                    ab
                  </button>
                  <button
                    type="button"
                    onClick={() => setUseRegex((v) => !v)}
                    className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold transition-colors ${
                      useRegex
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-neutral-800'
                    }`}
                    title="使用正则表达式 (.*)"
                  >
                    .*
                  </button>
                </div>
              )}
            </div>
            {!isCommandMode && (
              <button
                type="button"
                onClick={() => setPathFilterOpen((v) => !v)}
                className={`h-9 px-2.5 rounded-lg border text-xs inline-flex items-center gap-1 transition-colors shrink-0 ${
                  pathFilterOpen || includeFilter.trim() || excludeFilter.trim()
                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400'
                    : 'border-slate-200 dark:border-neutral-800 bg-white dark:bg-black text-slate-500 hover:text-slate-700 dark:hover:text-slate-200'
                }`}
                title="包含 / 排除文件或目录（支持 *.md 通配符）"
              >
                <Filter className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">筛选</span>
              </button>
            )}
          </div>

          {regexError && (
            <div className="pl-7 text-[11px] text-red-600 dark:text-red-400">
              正则表达式错误：{regexError}
            </div>
          )}

          {/* 跨文档替换输入行（VS Code Ctrl+Shift+H） */}
          {!isCommandMode && replaceOpen && (
            <div className="pl-6 flex items-center gap-1.5">
              <div className="flex-1 flex items-center gap-1.5 px-2.5 h-8 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-black focus-within:border-blue-500">
                <Replace className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <input
                  ref={replaceInputRef}
                  type="text"
                  value={replaceText}
                  onChange={(e) => setReplaceText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setReplaceOpen(false);
                    }
                  }}
                  placeholder="替换为...（下方列表将实时预览替换前后对比）"
                  className="flex-1 text-xs bg-transparent outline-none text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-neutral-500"
                />
              </div>
              <button
                type="button"
                disabled={replacing || isOffline || !queryText || Boolean(regexError) || replaceableNodeIds.length === 0}
                onClick={() => void handleGlobalReplace(replaceableNodeIds)}
                className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-1 disabled:opacity-40 shrink-0"
                title="替换当前所有命中的 Markdown 与笔记文档"
              >
                <ReplaceAll className="w-3.5 h-3.5" />
                {replacing ? '替换中...' : `全部替换 (${replaceableNodeIds.length} 篇)`}
              </button>
            </div>
          )}

          {/* 包含 / 排除路径过滤（VS Code files to include / exclude） */}
          {!isCommandMode && pathFilterOpen && (
            <div className="pl-6 grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                value={includeFilter}
                onChange={(e) => setIncludeFilter(e.target.value)}
                placeholder="包含文件/目录（如：前端, *.md, API）"
                className="h-7 px-2.5 text-xs rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-black text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500"
              />
              <input
                type="text"
                value={excludeFilter}
                onChange={(e) => setExcludeFilter(e.target.value)}
                placeholder="排除文件/目录（如：归档, 草稿, *.pdf）"
                className="h-7 px-2.5 text-xs rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-black text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500"
              />
            </div>
          )}

          {/* 文档类型过滤胶囊 + 汇总统计 */}
          {!isCommandMode && (
            <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
              {FILTER_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setFilter(opt.key)}
                  className={`px-2 py-0.5 text-[11px] rounded-full transition-colors ${
                    filter === opt.key
                      ? 'bg-blue-600 text-white font-medium'
                      : 'bg-slate-100 dark:bg-neutral-900 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-neutral-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
              {isSearchingDocs && !loading && (
                <div className="ml-auto flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span>
                    {visibleMatchTotal} 个结果，分布在 {visibleHits.length} 个文件中
                  </span>
                  {visibleHits.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleCollapseAll}
                      className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-800 text-slate-500"
                      title={allCollapsed ? '全部展开' : '全部折叠'}
                    >
                      {allCollapsed ? (
                        <ChevronsUpDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronsDownUp className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </div>
              )}
              {isOffline && !isSearchingDocs && (
                <span className="ml-auto text-[11px] text-amber-600 dark:text-amber-400">离线缓存检索</span>
              )}
            </div>
          )}
        </div>

        {/* 主结果区 */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {loading ? (
            <div className="py-10 text-center text-xs text-slate-400">正在全文检索...</div>
          ) : isSearchingDocs ? (
            visibleHits.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                {regexError ? '请修正正则表达式后重试' : '未找到匹配的文档或行内容'}
              </div>
            ) : (
              visibleHits.map((hit) => {
                const isCollapsed = collapsedIds.has(hit.id);
                const linkedLocal = localLinkMap.has(hit.id);
                const canReplaceFile = !isOffline && (hit.nodeType === 'markdown' || hit.nodeType === 'note');
                const lineMatches = hit.matches ?? [];
                return (
                  <div
                    key={hit.id}
                    className="rounded-lg border border-transparent hover:border-slate-200/70 dark:hover:border-neutral-800/80 overflow-hidden"
                  >
                    {/* 文件分组头（类似 VS Code 树节点） */}
                    <div className="group flex items-center gap-1.5 px-2 py-1.5 rounded-md hover:bg-slate-100/80 dark:hover:bg-neutral-900 transition-colors">
                      <button
                        type="button"
                        onClick={() => toggleFileCollapse(hit.id)}
                        className="p-0.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0"
                        title={isCollapsed ? '展开匹配行' : '折叠匹配行'}
                      >
                        {isCollapsed ? (
                          <ChevronRight className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void openDocumentAndFind(hit.id, queryText, lineMatches[0]?.line)}
                        className="flex-1 min-w-0 flex items-center gap-2 text-left"
                      >
                        <NodeTypeIcon type={hit.nodeType} />
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {renderTitleHighlighted(hit.title, queryText, {
                            caseSensitive,
                            wholeWord,
                            regex: useRegex,
                          })}
                        </span>
                        {hit.breadcrumb.length > 0 && (
                          <span className="text-[11px] text-slate-400 truncate">
                            {hit.breadcrumb.join(' / ')}
                          </span>
                        )}
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        {linkedLocal && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                            <Link2 className="w-2.5 h-2.5" />
                            本地
                          </span>
                        )}
                        {replaceOpen && canReplaceFile && (
                          <button
                            type="button"
                            disabled={replacing}
                            onClick={() => void handleGlobalReplace([hit.id])}
                            className="opacity-0 group-hover:opacity-100 px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-600 text-white hover:bg-blue-700 transition-opacity"
                            title="替换此文档中的所有匹配"
                          >
                            替换
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setDismissedIds((prev) => {
                              const next = new Set(prev);
                              next.add(hit.id);
                              return next;
                            })
                          }
                          className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-opacity"
                          title="从本次搜索结果中移除"
                        >
                          <X className="w-3 h-3" />
                        </button>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-neutral-800 text-slate-600 dark:text-slate-300 tabular-nums">
                          {hit.matchCount ?? Math.max(1, lineMatches.length)}
                        </span>
                      </div>
                    </div>

                    {/* 逐行命中列表 */}
                    {!isCollapsed && lineMatches.length > 0 && (
                      <div className="pl-7 pr-2 pb-1 space-y-0.5">
                        {lineMatches.map((m, idx) => (
                          <button
                            key={`${hit.id}-L${m.line}-${idx}`}
                            type="button"
                            onClick={() => void openDocumentAndFind(hit.id, queryText, m.line)}
                            className="w-full text-left px-2 py-1 rounded hover:bg-blue-50 dark:hover:bg-blue-950/40 flex items-baseline gap-2 text-xs font-mono transition-colors"
                          >
                            <span className="text-[10px] text-slate-400 dark:text-neutral-500 w-7 text-right shrink-0 tabular-nums select-none">
                              {m.line}
                            </span>
                            <span className="text-slate-700 dark:text-slate-300 truncate">
                              {renderLineMatchPreview(m, replaceOpen && canReplaceFile, replaceText)}
                            </span>
                          </button>
                        ))}
                        {(hit.matchCount ?? 0) > lineMatches.length && (
                          <div className="pl-9 py-0.5 text-[10px] text-slate-400">
                            还有 {(hit.matchCount ?? 0) - lineMatches.length} 处匹配（点击打开文档后用 Ctrl+F 浏览）
                          </div>
                        )}
                      </div>
                    )}

                    {/* 仅标题命中或本地路径命中时的摘要 */}
                    {!isCollapsed && lineMatches.length === 0 && hit.snippet && (
                      <div className="pl-9 pr-3 pb-1.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {hit.snippet}
                      </div>
                    )}
                  </div>
                );
              })
            )
          ) : (
            /* 空查询或 > 命令模式：显示搜索历史、已打开标签与快捷命令 */
            <div className="space-y-2">
              {!isCommandMode && searchHistory.length > 0 && (
                <div className="px-2 pt-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1.5">
                    <span className="inline-flex items-center gap-1">
                      <History className="w-3 h-3" />
                      最近搜索
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        localStorage.removeItem(SEARCH_HISTORY_KEY);
                        setSearchHistory([]);
                      }}
                      className="hover:text-slate-600 dark:hover:text-slate-200"
                    >
                      清空
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {searchHistory.map((term) => (
                      <button
                        key={term}
                        type="button"
                        onClick={() => setQueryText(term)}
                        className="px-2 py-0.5 text-xs rounded-md bg-slate-100 dark:bg-neutral-900 hover:bg-slate-200 dark:hover:bg-neutral-800 text-slate-700 dark:text-slate-300"
                      >
                        {term}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {quickEntries.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400">未找到匹配的命令</div>
              ) : (
                quickEntries.map((entry, idx) => {
                  const selected = idx === activeIdx;
                  const baseClass = `w-full text-left px-3 py-2 rounded-lg transition-colors flex items-start gap-2.5 ${
                    selected
                      ? 'bg-blue-50 dark:bg-blue-950/50 ring-1 ring-blue-200 dark:ring-blue-800'
                      : 'hover:bg-slate-50 dark:hover:bg-neutral-900'
                  }`;
                  if (entry.kind === 'tab') {
                    return (
                      <button
                        key={`tab-${entry.node.id}`}
                        type="button"
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={() => executeEntry(entry)}
                        className={baseClass}
                      >
                        <div className="mt-0.5">
                          <NodeTypeIcon type={entry.node.nodeType} />
                        </div>
                        <div className="min-w-0 flex-1 flex items-center justify-between gap-2">
                          <span className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">
                            {entry.node.title}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 shrink-0">
                            已打开标签
                          </span>
                        </div>
                      </button>
                    );
                  }
                  if (entry.kind === 'cmd') {
                    return (
                      <button
                        key={entry.cmd.id}
                        type="button"
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={() => executeEntry(entry)}
                        className={baseClass}
                      >
                        <div className="mt-0.5">{entry.cmd.icon}</div>
                        <div className="min-w-0 flex-1 flex items-center justify-between gap-2">
                          <div>
                            <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
                              {entry.cmd.label}
                            </div>
                            <div className="text-[11px] text-slate-400">{entry.cmd.hint}</div>
                          </div>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-neutral-800 text-slate-500 shrink-0">
                            命令
                          </span>
                        </div>
                      </button>
                    );
                  }
                  return null;
                })
              )}
            </div>
          )}
        </div>

        {/* 底部快捷键提示栏 */}
        <div className="px-4 py-2 border-t border-slate-100 dark:border-neutral-800 bg-slate-50/70 dark:bg-black/40 flex items-center justify-between text-[11px] text-slate-400 shrink-0">
          <span>
            Ctrl+Shift+F 全局搜索 · Ctrl+Shift+H 跨文档替换 · 输入 &gt; 执行命令 · 点击行号直达定位
          </span>
          <span className="tabular-nums">
            {isSearchingDocs ? `${totalMatches} 处匹配` : `${quickEntries.length} 项`}
          </span>
        </div>
      </div>
    </div>
  );
};
