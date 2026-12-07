import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileCode2,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Folder,
  Home,
  Inbox,
  Link2,
  Moon,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { NodeType, SearchHit } from '@yunshu/shared';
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

function renderHighlighted(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const lower = text.toLowerCase();
  const qLower = q.toLowerCase();
  const idx = lower.indexOf(qLower);
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="bg-amber-200/80 dark:bg-amber-500/35 text-inherit rounded px-0.5">
        {text.slice(idx, idx + q.length)}
      </mark>
      {text.slice(idx + q.length)}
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
  const createNodeDurable = useAppStore((s) => s.createNodeDurable);
  const showTip = useAppStore((s) => s.showTip);

  const [queryText, setQueryText] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const localLinkMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!workspaceKey) return map;
    for (const link of listLocalMarkdownLinks(workspaceKey)) {
      map.set(link.nodeId, link.localPath);
    }
    return map;
  }, [workspaceKey, searchOpen]);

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
        hint: '配置文件关联、按类型云端同步策略、外观与回收站',
        keywords: 'settings 设置 配置 文件关联 打开方式',
        icon: <Settings className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />,
        run: () => window.dispatchEvent(new Event('yunshu-open-settings')),
      },
      {
        id: 'cmd-theme',
        label: theme === 'dark' ? '切换为浅色主题' : '切换为深色主题',
        hint: '即时切换界面明暗模式',
        keywords: 'theme dark light 主题 深色 浅色',
        icon: theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400 shrink-0" /> : <Moon className="w-4 h-4 text-indigo-500 shrink-0" />,
        run: () => setTheme(theme === 'dark' ? 'light' : 'dark'),
      },
    ],
    [createNodeDurable, flushCurrentEditor, manualSync, openWorkspaceHome, selectNode, setInboxOpen, setTrashOpen, setTheme, theme]
  );

  useEffect(() => {
    if (searchOpen) {
      setActiveIdx(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [searchOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    const timer = window.setTimeout(async () => {
      const q = queryText.trim();
      if (!q && filter !== 'local_md') {
        setHits([]);
        setLoading(false);
        return;
      }

      if (filter === 'local_md') {
        const lower = q.toLowerCase();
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
          }));
        setHits(localHits);
        setLoading(false);
        return;
      }

      // 离线模式：降级检索本地节点标题与 IndexedDB 缓存正文
      if (isOffline) {
        setLoading(true);
        try {
          const lower = q.toLowerCase();
          const matched: SearchHit[] = [];
          for (const n of nodes) {
            if (n.isDeleted) continue;
            if (filter !== 'all' && n.nodeType !== filter) continue;
            const titleHit = n.title.toLowerCase().includes(lower);
            let snippet = '';
            let bodyHit = false;
            if (n.nodeType === 'note' || n.nodeType === 'markdown') {
              const cached = loadCachedNoteContent(n.id);
              const plain = cached?.plainText ?? '';
              const idx = plain.toLowerCase().indexOf(lower);
              if (idx >= 0) {
                bodyHit = true;
                snippet = plain.slice(Math.max(0, idx - 24), idx + q.length + 56).replace(/\s+/g, ' ');
              }
            }
            if (titleHit || bodyHit) {
              matched.push({
                id: n.id,
                title: n.title,
                nodeType: n.nodeType,
                breadcrumb: [],
                snippet,
                updatedAt: n.updatedAt,
              });
            }
          }
          setHits(matched.slice(0, 40));
        } finally {
          setLoading(false);
        }
        return;
      }

      setLoading(true);
      try {
        const res = await api.search(q, filter === 'all' ? undefined : [filter]);
        setHits(res.hits);
      } catch (err) {
        showTip(err instanceof Error ? err.message : '搜索失败', 'error');
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [queryText, filter, searchOpen, isOffline, nodes, localLinkMap, showTip]);

  const openTabNodes = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    return openTabIds
      .map((id) => nodes.find((n) => n.id === id && !n.isDeleted))
      .filter((n): n is NonNullable<typeof n> => Boolean(n))
      .filter((n) => !q || n.title.toLowerCase().includes(q));
  }, [openTabIds, nodes, queryText]);

  const matchedCommands = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) => c.label.toLowerCase().includes(q) || c.keywords.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q)
    );
  }, [commands, queryText]);

  type PaletteEntry =
    | { kind: 'hit'; hit: SearchHit }
    | { kind: 'tab'; node: (typeof openTabNodes)[number] }
    | { kind: 'cmd'; cmd: QuickCommand };

  const entries = useMemo<PaletteEntry[]>(() => {
    const list: PaletteEntry[] = [];
    if (queryText.trim() || filter === 'local_md') {
      for (const hit of hits) list.push({ kind: 'hit', hit });
      if (filter === 'all') {
        for (const cmd of matchedCommands.slice(0, 4)) list.push({ kind: 'cmd', cmd });
      }
    } else {
      for (const tab of openTabNodes.slice(0, 6)) list.push({ kind: 'tab', node: tab });
      for (const cmd of matchedCommands) list.push({ kind: 'cmd', cmd });
    }
    return list;
  }, [queryText, filter, hits, matchedCommands, openTabNodes]);

  useEffect(() => {
    setActiveIdx(0);
  }, [entries.length, queryText, filter]);

  const openDocumentAndFind = async (nodeId: string, keyword?: string) => {
    await flushCurrentEditor();
    selectNode(nodeId);
    setSearchOpen(false);
    const q = keyword?.trim();
    if (q) {
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent('yunshu-find-in-doc', { detail: { nodeId, query: q } }));
      }, 220);
    }
  };

  const executeEntry = (entry: PaletteEntry) => {
    if (entry.kind === 'hit') {
      void openDocumentAndFind(entry.hit.id, queryText);
    } else if (entry.kind === 'tab') {
      void openDocumentAndFind(entry.node.id);
    } else {
      setSearchOpen(false);
      void entry.cmd.run();
    }
  };

  if (!searchOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-start justify-center pt-[10vh] px-4"
      onClick={() => setSearchOpen(false)}
    >
      <div
        className="w-full max-w-2xl bg-white dark:bg-neutral-950 rounded-xl shadow-2xl border border-slate-200 dark:border-neutral-800 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-200 dark:border-neutral-800">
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
                setActiveIdx((i) => (entries.length ? (i + 1) % entries.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => (entries.length ? (i - 1 + entries.length) % entries.length : 0));
              } else if (e.key === 'Enter' && entries[activeIdx]) {
                e.preventDefault();
                executeEntry(entries[activeIdx]);
              }
            }}
            placeholder={
              isOffline
                ? '离线搜索本地缓存的笔记、Markdown 或快捷命令... (↑↓ 选择，Enter 跳转)'
                : '全文搜索笔记、Markdown、Word、Excel、PDF，或执行快捷命令... (Ctrl+K)'
            }
            className="flex-1 text-sm bg-transparent outline-none text-slate-900 dark:text-slate-100"
          />
          {queryText && (
            <button
              type="button"
              onClick={() => setQueryText('')}
              className="text-slate-400 hover:text-slate-600 p-0.5"
              title="清空"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd className="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono rounded border border-slate-200 dark:border-neutral-700 text-slate-400">
            ESC
          </kbd>
        </div>

        <div className="px-4 py-2 flex items-center gap-1.5 flex-wrap border-b border-slate-100 dark:border-neutral-800 bg-slate-50/60 dark:bg-black/40">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setFilter(opt.key)}
              className={`px-2.5 py-0.5 text-xs rounded-full transition-colors ${
                filter === opt.key
                  ? 'bg-blue-600 text-white font-medium'
                  : 'bg-slate-100 dark:bg-neutral-900 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-neutral-800'
              }`}
            >
              {opt.label}
            </button>
          ))}
          {isOffline && (
            <span className="ml-auto text-[11px] text-amber-600 dark:text-amber-400">离线缓存检索</span>
          )}
        </div>

        <div className="max-h-[58vh] overflow-y-auto p-2 space-y-0.5">
          {loading ? (
            <div className="py-10 text-center text-xs text-slate-400">正在全文检索...</div>
          ) : entries.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              {queryText.trim() ? '未找到匹配的文档或命令' : '输入关键词即可全文检索，或直接选择下方快捷命令'}
            </div>
          ) : (
            entries.map((entry, idx) => {
              const selected = idx === activeIdx;
              const baseClass = `w-full text-left px-3 py-2 rounded-lg transition-colors flex items-start gap-2.5 ${
                selected
                  ? 'bg-blue-50 dark:bg-blue-950/50 ring-1 ring-blue-200 dark:ring-blue-800'
                  : 'hover:bg-slate-50 dark:hover:bg-neutral-900'
              }`;

              if (entry.kind === 'hit') {
                const { hit } = entry;
                const linkedLocal = localLinkMap.has(hit.id);
                return (
                  <button
                    key={`hit-${hit.id}`}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => executeEntry(entry)}
                    className={baseClass}
                  >
                    <div className="mt-0.5">
                      <NodeTypeIcon type={hit.nodeType} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {renderHighlighted(hit.title, queryText)}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {linkedLocal && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                              <Link2 className="w-2.5 h-2.5" />
                              本地
                            </span>
                          )}
                          <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-slate-100 dark:bg-neutral-800 text-slate-500">
                            {hit.nodeType}
                          </span>
                        </div>
                      </div>
                      {hit.breadcrumb.length > 0 && (
                        <div className="text-[11px] text-slate-400 mt-0.5 truncate">{hit.breadcrumb.join(' / ')}</div>
                      )}
                      {hit.snippet && (
                        <div className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 line-clamp-2">
                          {renderHighlighted(hit.snippet, queryText)}
                        </div>
                      )}
                    </div>
                  </button>
                );
              }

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
                      <div className="text-sm font-medium text-slate-800 dark:text-slate-200">{entry.cmd.label}</div>
                      <div className="text-[11px] text-slate-400">{entry.cmd.hint}</div>
                    </div>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-neutral-800 text-slate-500 shrink-0">
                      命令
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-slate-100 dark:border-neutral-800 bg-slate-50/70 dark:bg-black/40 flex items-center justify-between text-[11px] text-slate-400">
          <span>↑↓ 选择 · Enter 打开并文内高亮定位 · Ctrl+K / Ctrl+Shift+F 唤起</span>
          <span>{entries.length} 项</span>
        </div>
      </div>
    </div>
  );
};
