import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bold,
  CloudDownload,
  Code,
  Columns2,
  Download,
  Eye,
  FileCode2,
  FolderOpen,
  Heading2,
  History,
  CopyPlus,
  HardDrive,
  Image as ImageIcon,
  Italic,
  Link2,
  RefreshCw,
  Unlink,
  List,
  ListTree,
  Network,
  Paperclip,
  Table as TableIcon,
  UploadCloud,
  X,
} from 'lucide-react';
import type { NodeMeta } from '@yunshu/shared';
import { api, isOfflineError, isTauriRuntime } from '../lib/api';
import { extractMarkdownOutline, htmlToMarkdown, markdownToHtml, resolveMarkdownSource, slugifyHeading, type MarkdownHeadingItem } from '../lib/markdown';
import { renderMermaidSvg } from '../lib/mermaidRender';
import { isTempNodeId } from '../lib/offlineCache';
import {
  backupLocalMarkdownConflict,
  forceWriteNoteToLocal,
  getLocalMarkdownLink,
  pushNoteToLocalMarkdown,
  reconcileLinkedLocalMarkdown,
  removeLocalMarkdownLink,
  readLocalRelativeImage,
  revealLocalMarkdownInExplorer,
  saveLocalMarkdownLink,
  sha256Text,
  type LocalMarkdownLink,
} from '../lib/localMdSync';
import { loadDraft, saveDraftClean } from '../lib/syncDb';
import { useAppStore } from '../store/useAppStore';
import { formatFileSize } from './FileAttachmentExtension';
import { isCodeOrPlainTextFileName, loadAppSettings } from '../lib/appSettings';
import { handleYunshuUri } from '../lib/deepLink';
import { CodeMirrorEditor } from './CodeMirrorEditor';
import { buildDocumentFindRegExp, DocumentFindBar, type FindMatchOptions } from './DocumentFindBar';
import { KnowledgeFooterBar } from './KnowledgeFooterBar';
import { MediaLightbox } from './MediaLightbox';
import { NoteHistoryDrawer } from './NoteHistoryDrawer';

export type MarkdownViewMode = 'edit' | 'split' | 'preview';

const MD_VIEW_MODE_KEY = 'yunshu_md_view_mode';
const MD_TOC_OPEN_KEY = 'yunshu_md_toc_open';
const MD_TOC_WIDTH_KEY = 'yunshu_md_toc_width';
const DEFAULT_TOC_WIDTH = 248;

function loadSavedTocWidth(): number {
  try {
    const raw = Number(localStorage.getItem(MD_TOC_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= 160 && raw <= 480) return raw;
  } catch {
    /* ignore */
  }
  return DEFAULT_TOC_WIDTH;
}

function loadSavedTocOpen(): boolean {
  try {
    const raw = localStorage.getItem(MD_TOC_OPEN_KEY);
    if (raw === '0') return false;
    if (raw === '1') return true;
  } catch {
    /* ignore */
  }
  return typeof window !== 'undefined' ? window.innerWidth >= 960 : true;
}

function loadSavedMdViewMode(): MarkdownViewMode {
  try {
    const raw = localStorage.getItem(MD_VIEW_MODE_KEY);
    if (raw === 'edit' || raw === 'split' || raw === 'preview') return raw;
  } catch {
    /* ignore */
  }
  return 'preview';
}

interface Props {
  node: NodeMeta;
}

export const MarkdownEditor: React.FC<Props> = ({ node }) => {
  const theme = useAppStore((s) => s.theme);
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
  const localMdConflict = useAppStore((s) => s.localMdConflicts[node.id] ?? null);
  const setLocalMdConflict = useAppStore((s) => s.setLocalMdConflict);
  const clearLocalMdConflict = useAppStore((s) => s.clearLocalMdConflict);
  const showTip = useAppStore((s) => s.showTip);

  const [viewMode, setViewMode] = useState<MarkdownViewMode>(loadSavedMdViewMode);
  const [tocOpen, setTocOpen] = useState<boolean>(loadSavedTocOpen);
  const [tocWidth, setTocWidth] = useState<number>(loadSavedTocWidth);
  const [isResizingToc, setIsResizingToc] = useState<boolean>(false);
  const latestTocWidthRef = useRef<number>(tocWidth);
  latestTocWidthRef.current = tocWidth;
  const [activeHeadingIdx, setActiveHeadingIdx] = useState<number>(0);
  const [splitRatio, setSplitRatio] = useState<number>(50);
  const [title, setTitle] = useState(node.title);
  const [markdown, setMarkdown] = useState('');
  const [loadedNodeId, setLoadedNodeId] = useState<string | null>(null);

  // 打开云同步的纯文本/源码文件（如 .txt / .java / .cs / .cpp / .cshtml / .html）时自动切至纯文本源码视图
  useEffect(() => {
    if (isCodeOrPlainTextFileName(node.title)) {
      setViewMode('edit');
    }
  }, [node.id, node.title]);
  const [saveState, setSaveState] = useState<'synced' | 'saving_local' | 'saved_local' | 'local_error'>('synced');
  const [uploadingImg, setUploadingImg] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [localLink, setLocalLink] = useState<LocalMarkdownLink | null>(null);
  const [syncingLocalFile, setSyncingLocalFile] = useState(false);
  const allNodes = useAppStore((s) => s.nodes);
  const [wikiSuggest, setWikiSuggest] = useState<{ start: number; query: string } | null>(null);
  const [lightbox, setLightbox] = useState<
    | { kind: 'mermaid'; svgHtml: string; title?: string }
    | { kind: 'image'; imageSrc: string; imageAlt?: string }
    | null
  >(null);

  const baseRevisionRef = useRef<number | undefined>(node.noteRevision);
  const pendingLocalWriteRef = useRef<Promise<boolean> | null>(null);
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const latestMarkdownRef = useRef('');
  const latestTitleRef = useRef(node.title);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewScrollRef = useRef<HTMLDivElement>(null);
  const previewBodyRef = useRef<HTMLDivElement>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);

  latestMarkdownRef.current = markdown;
  latestTitleRef.current = title;



  const changeViewMode = (mode: MarkdownViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem(MD_VIEW_MODE_KEY, mode);
    } catch {
      /* ignore */
    }
  };

  const toggleTocOpen = () => {
    setTocOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(MD_TOC_OPEN_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // 自动提取文档标题大纲
  const outline = useMemo(() => extractMarkdownOutline(markdown), [markdown]);
  const hasOutline = outline.length > 0;
  const minHeadingLevel = useMemo(
    () => (outline.length > 0 ? Math.min(...outline.map((h) => h.level)) : 1),
    [outline]
  );

  const jumpToHeading = (item: MarkdownHeadingItem) => {
    setActiveHeadingIdx(item.index);

    // 1. 预览区定位（纯预览 / 分屏）
    if (viewMode === 'preview' || viewMode === 'split') {
      const root = previewBodyRef.current;
      if (root) {
        const headings = Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6'));
        const target =
          headings[item.index] ??
          headings.find((h) => slugifyHeading(h.textContent || '') === item.slug);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          target.classList.add('md-heading-flash');
          window.setTimeout(() => target.classList.remove('md-heading-flash'), 1200);
        }
      }
    }

    // 2. 源码编辑区定位（纯文本 / 分屏）
    if (viewMode === 'edit' || viewMode === 'split') {
      const ta = textareaRef.current;
      if (ta) {
        const allLines = latestMarkdownRef.current.replace(/\r\n/g, '\n').split('\n');
        let charOffset = 0;
        for (let i = 0; i < item.line && i < allLines.length; i += 1) {
          charOffset += allLines[i].length + 1;
        }
        const lineLen = allLines[item.line]?.length ?? 0;
        const ratio = allLines.length > 1 ? item.line / (allLines.length - 1) : 0;
        ta.focus();
        ta.setSelectionRange(charOffset, charOffset + lineLen);
        ta.scrollTop = Math.max(0, ratio * (ta.scrollHeight - ta.clientHeight) - 48);
      }
    }

    // 窄屏下点击后自动收起目录抽屉
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setTocOpen(false);
    }
  };

  // 预览区滚动时高亮当前阅读章节
  const handlePreviewScroll = () => {
    if (!hasOutline) return;
    const scroller = previewScrollRef.current;
    const root = previewBodyRef.current;
    if (!scroller || !root) return;
    const headings = Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    if (headings.length === 0) return;
    const topThreshold = scroller.getBoundingClientRect().top + 88;
    let current = 0;
    for (let i = 0; i < headings.length; i += 1) {
      if (headings[i].getBoundingClientRect().top <= topThreshold) {
        current = i;
      } else {
        break;
      }
    }
    setActiveHeadingIdx(current);
  };

  // 节点在后台同步 ACK 推进 noteRevision 后，同步推进编辑器基线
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

  // 加载 Markdown 内容（优先直接读取 plainText 原文，兜底从 contentHtml 反推）
  useEffect(() => {
    setTitle(node.title);
    setLoadedNodeId(null);
    setHistoryOpen(false);
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    let cancelled = false;
    baseRevisionRef.current = node.noteRevision;

    void (async () => {
      const wk = useAppStore.getState().workspaceKey;
      const draft = wk ? await loadDraft(wk, node.id).catch(() => null) : null;
      const hasPendingOps = useAppStore.getState().durableOps.some((o) => o.nodeId === node.id);

      let resolvedMd = resolveMarkdownSource(draft?.plainText, draft?.contentHtml);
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
            resolvedTitle = detail.node.title || node.title;
            resolvedMd = resolveMarkdownSource(detail.plainText, detail.contentHtml);
            baseRevisionRef.current = serverRev;
            if (wk) {
              await saveDraftClean(wk, node.id, {
                title: resolvedTitle,
                contentHtml: detail.contentHtml || markdownToHtml(resolvedMd),
                plainText: resolvedMd,
                baseRevision: serverRev,
              }).catch(() => {});
            }
          } else if (draft) {
            resolvedTitle = draft.title;
            resolvedMd = resolveMarkdownSource(draft.plainText, draft.contentHtml);
            baseRevisionRef.current = draft.baseRevision ?? serverRev;
          }
        } catch (err) {
          if (cancelled) return;
          if (isOfflineError(err)) {
            loadedOffline = true;
            markOffline('服务端暂不可达，正在使用本地缓存离线查看/编辑');
          } else {
            showTip(err instanceof Error ? err.message : '加载 Markdown 文档失败', 'error');
            return;
          }
        }
      }

      if (cancelled) return;
      dirtyRef.current = false;
      setTitle(resolvedTitle);
      setMarkdown(resolvedMd);
      latestTitleRef.current = resolvedTitle;
      latestMarkdownRef.current = resolvedMd;
      setLoadedNodeId(node.id);
      setSaveState(loadedOffline || hasPendingOps ? 'saved_local' : 'synced');

      // 桌面端：检查该文档是否关联了本机 .md 文件，并自动执行三路双向同步
      if (wk && isTauriRuntime()) {
        const curLink = getLocalMarkdownLink(wk, node.id);
        setLocalLink(curLink);
        if (curLink && !hasPendingOps) {
          try {
            const rec = await reconcileLinkedLocalMarkdown(wk, node.id, resolvedMd, baseRevisionRef.current);
            if (cancelled) return;
            if (rec.status === 'wrote_local') {
              setLocalLink(rec.link);
              clearLocalMdConflict(node.id);
              showTip('已将云端最新内容同步写回本地 Markdown 文件');
            } else if (rec.status === 'pull_from_local') {
              setLocalLink(rec.link);
              clearLocalMdConflict(node.id);
              setMarkdown(rec.localText);
              latestMarkdownRef.current = rec.localText;
              await saveNoteDraft({
                nodeId: node.id,
                title: resolvedTitle,
                contentHtml: markdownToHtml(rec.localText),
                plainText: rec.localText,
                baseRevision: baseRevisionRef.current,
                saveVersion: 'auto',
              });
              void replayDurableQueue({ silent: true });
              showTip('检测到本地 Markdown 文件已更新，已同步到云树笔记');
            } else if (rec.status === 'in_sync') {
              setLocalLink(rec.link);
              clearLocalMdConflict(node.id);
            } else if (rec.status === 'conflict') {
              setLocalMdConflict(rec.conflict);
            }
          } catch {
            /* ignore local disk transient error */
          }
        }
      } else {
        setLocalLink(null);
      }
    })();

    return () => {
      cancelled = true;
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [node.id, nodeReloadSeq]);

  const persistMarkdown = useCallback(
    async (
      targetNodeId: string,
      mdText: string,
      saveVersion: 'auto' | 'manual' = 'auto',
      includeTitle?: string,
      triggerReplayNow = false,
      skipLocalPush = false
    ): Promise<boolean> => {
      const effectiveTitle = includeTitle || latestTitleRef.current.trim() || node.title;
      const contentHtml = markdownToHtml(mdText);

      setSaveState('saving_local');
      const writePromise = (async () => {
        try {
          await saveNoteDraft({
            nodeId: targetNodeId,
            title: effectiveTitle,
            contentHtml,
            plainText: mdText,
            baseRevision: baseRevisionRef.current,
            saveVersion,
          });
          setSaveState('saved_local');
          return true;
        } catch (err) {
          setSaveState('local_error');
          showTip(err instanceof Error ? `本地保存失败：${err.message}` : '本地保存失败，请导出备份', 'error');
          return false;
        }
      })();
      pendingLocalWriteRef.current = writePromise;
      const ok = await writePromise;
      if (!ok) return false;

      // 桌面端：若已关联本机 .md 文件，笔记修改同步写回本地磁盘（写入前校验磁盘哈希防覆盖；刚从本地拉入时跳过回写）
      const wkNow = useAppStore.getState().workspaceKey;
      if (!skipLocalPush && wkNow && isTauriRuntime() && getLocalMarkdownLink(wkNow, targetNodeId)) {
        try {
          const pushRes = await pushNoteToLocalMarkdown(wkNow, targetNodeId, mdText, baseRevisionRef.current);
          if (pushRes.status === 'synced') {
            setLocalLink(pushRes.link);
            clearLocalMdConflict(targetNodeId);
          } else if (pushRes.status === 'conflict') {
            setLocalMdConflict(pushRes.conflict);
          }
        } catch (err) {
          showTip(err instanceof Error ? `写回本地文件失败：${err.message}` : '写回本地文件失败', 'error');
        }
      }

      if (triggerReplayNow) {
        const { remaining } = await replayDurableQueue({ silent: true });
        if (remaining === 0) {
          dirtyRef.current = false;
          setSaveState('synced');
        }
      }
      return true;
    },
    [node.title, replayDurableQueue, saveNoteDraft, showTip]
  );

  const scheduleSave = useCallback(
    (nextMd: string, immediate = false, saveVersion: 'auto' | 'manual' = 'auto') => {
      dirtyRef.current = true;
      latestMarkdownRef.current = nextMd;
      const inConflict = useAppStore
        .getState()
        .durableOps.some((o) => o.nodeId === node.id && o.status === 'conflict');
      void persistMarkdown(node.id, nextMd, saveVersion, undefined, immediate && !inConflict);

      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const syncCfg = loadAppSettings();
      if (!immediate && !inConflict && syncCfg.autoSyncEnabled) {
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
    [node.id, persistMarkdown, replayDurableQueue]
  );

  // 注册可等待的 flushCurrentEditor() 契约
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
      if (!dirtyRef.current && !hadTimer) return true;
      const ok = await persistMarkdown(
        node.id,
        latestMarkdownRef.current,
        'manual',
        latestTitleRef.current.trim() || node.title,
        false
      );
      if (ok) dirtyRef.current = false;
      return ok;
    });
    return () => registerEditorFlusher(null);
  }, [loadedNodeId, node.id, node.title, persistMarkdown, registerEditorFlusher]);

  // 渲染 HTML（仅在需要展示预览时计算）
  const renderedHtml = useMemo(() => {
    if (viewMode === 'edit') return '';
    return markdownToHtml(markdown);
  }, [markdown, viewMode]);

  // 预览区后处理：实时渲染 Mermaid SVG、给普通代码块加语言条/复制按钮、给表格加横向滚动包裹
  useEffect(() => {
    if (viewMode === 'edit') return;
    const container = previewBodyRef.current;
    if (!container) return;

    let cancelled = false;

    // 1. 表格横向滚动包裹
    container.querySelectorAll('table').forEach((tbl) => {
      if (tbl.parentElement?.classList.contains('md-table-wrap')) return;
      const wrap = document.createElement('div');
      wrap.className = 'md-table-wrap';
      tbl.parentNode?.insertBefore(wrap, tbl);
      wrap.appendChild(tbl);
    });

    // 2. 处理代码块（Mermaid 渲染为交互 SVG，普通代码块加复制按钮）
    const preList = Array.from(container.querySelectorAll('pre'));
    preList.forEach((pre, idx) => {
      const codeEl = pre.querySelector('code');
      const cls = codeEl?.className || '';
      const langMatch = cls.match(/language-([a-z0-9_+-]+)/i);
      const lang = langMatch ? langMatch[1].toLowerCase() : '';
      const rawCode = codeEl?.textContent || pre.textContent || '';

      if (lang === 'mermaid') {
        const card = document.createElement('div');
        card.className = 'md-mermaid-card';

        const bar = document.createElement('div');
        bar.className = 'md-mermaid-bar';
        bar.innerHTML = `<span class="md-mermaid-label">Mermaid 架构图 / 流程图</span>`;

        const actions = document.createElement('div');
        actions.className = 'md-mermaid-actions';

        const zoomBtn = document.createElement('button');
        zoomBtn.type = 'button';
        zoomBtn.className = 'md-code-btn';
        zoomBtn.textContent = '放大';
        zoomBtn.disabled = true;

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'md-code-btn';
        copyBtn.textContent = '复制源码';
        copyBtn.onclick = () => {
          void navigator.clipboard?.writeText(rawCode).then(() => {
            copyBtn.textContent = '已复制';
            window.setTimeout(() => {
              copyBtn.textContent = '复制源码';
            }, 1500);
          });
        };

        actions.appendChild(zoomBtn);
        actions.appendChild(copyBtn);
        bar.appendChild(actions);

        const body = document.createElement('div');
        body.className = 'md-mermaid-body';
        body.innerHTML = '<div class="md-mermaid-loading">正在渲染 Mermaid 图表...</div>';

        card.appendChild(bar);
        card.appendChild(body);
        pre.replaceWith(card);

        const diagramId = `yunshu-md-mermaid-${idx}-${Date.now().toString(36)}`;
        void renderMermaidSvg(rawCode.trim(), diagramId, theme)
          .then((svg) => {
            if (cancelled) return;
            body.innerHTML = `<div class="mermaid-svg-host flex justify-center cursor-zoom-in" title="双击放大查看">${svg}</div>`;
            const host = body.querySelector('.mermaid-svg-host') as HTMLElement | null;
            const openZoom = () => {
              setLightbox({ kind: 'mermaid', svgHtml: svg, title: 'Mermaid 架构图预览' });
            };
            if (host) host.ondblclick = openZoom;
            zoomBtn.disabled = false;
            zoomBtn.onclick = openZoom;
          })
          .catch((err) => {
            if (cancelled) return;
            const msg = err instanceof Error ? err.message : 'Mermaid 语法解析失败';
            body.innerHTML = `<div class="md-mermaid-error">Mermaid 渲染失败：${msg}</div>`;
          });
        return;
      }

      // 普通代码块：包装语言角标 + 复制按钮
      if (pre.parentElement?.classList.contains('md-code-wrap')) return;
      const wrap = document.createElement('div');
      wrap.className = 'md-code-wrap';

      const bar = document.createElement('div');
      bar.className = 'md-code-bar';
      const langSpan = document.createElement('span');
      langSpan.className = 'md-code-lang';
      langSpan.textContent = lang || 'text';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'md-code-btn';
      copyBtn.textContent = '复制';
      copyBtn.onclick = () => {
        void navigator.clipboard?.writeText(rawCode).then(() => {
          copyBtn.textContent = '已复制';
          window.setTimeout(() => {
            copyBtn.textContent = '复制';
          }, 1500);
        });
      };

      bar.appendChild(langSpan);
      bar.appendChild(copyBtn);
      pre.parentNode?.insertBefore(wrap, pre);
      wrap.appendChild(bar);
      wrap.appendChild(pre);
    });

    return () => {
      cancelled = true;
    };
  }, [renderedHtml, theme, viewMode]);

  // 文本插入辅助（用于工具栏快捷语法与图片上传）
  const insertSnippet = (before: string, after = '', placeholder = '') => {
    const el = textareaRef.current;
    if (!el) {
      const next = `${markdown}${before}${placeholder}${after}`;
      setMarkdown(next);
      scheduleSave(next);
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = markdown.slice(start, end) || placeholder;
    const next = markdown.slice(0, start) + before + selected + after + markdown.slice(end);
    setMarkdown(next);
    scheduleSave(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursorStart = start + before.length;
      el.setSelectionRange(cursorStart, cursorStart + selected.length);
    });
  };

  const uploadAndInsertFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setUploadingImg(true);
    try {
      const snippets: string[] = [];
      for (const file of files) {
        if (file.type.startsWith('image/')) {
          const { url } = await api.uploadImage(file);
          snippets.push(`![${file.name || '图片'}](${url})`);
        } else {
          const res = await api.uploadAttachment(file);
          const sizeLabel = res.size > 0 ? ` (${formatFileSize(res.size)})` : '';
          snippets.push(`[📎 ${res.fileName}${sizeLabel}](${res.url})`);
        }
      }
      if (snippets.length > 0) insertSnippet(`\n${snippets.join('\n')}\n`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '文件上传失败', 'error');
    } finally {
      setUploadingImg(false);
    }
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      scheduleSave(latestMarkdownRef.current, true, 'manual');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      insertSnippet('**', '**', '加粗文字');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      insertSnippet('*', '*', '斜体文字');
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      insertSnippet('\t');
    }
  };

  const handleTextareaScroll = () => {
    if (viewMode !== 'split') return;
    const ta = textareaRef.current;
    const pv = previewScrollRef.current;
    if (!ta || !pv) return;
    const maxTa = ta.scrollHeight - ta.clientHeight;
    const maxPv = pv.scrollHeight - pv.clientHeight;
    if (maxTa > 0 && maxPv > 0) {
      pv.scrollTop = (ta.scrollTop / maxTa) * maxPv;
    }
  };

  const handleTocResizeStart = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = latestTocWidthRef.current;
    setIsResizingToc(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: PointerEvent) => {
      if (ev.cancelable) ev.preventDefault();
      const maxAllowed = Math.min(480, Math.max(240, Math.floor(window.innerWidth * 0.45)));
      const next = Math.max(160, Math.min(maxAllowed, Math.round(startW + (ev.clientX - startX))));
      latestTocWidthRef.current = next;
      setTocWidth(next);
    };
    const onUp = () => {
      setIsResizingToc(false);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      try {
        localStorage.setItem(MD_TOC_WIDTH_KEY, String(latestTocWidthRef.current));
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
  };

  const handleResetTocWidth = () => {
    latestTocWidthRef.current = DEFAULT_TOC_WIDTH;
    setTocWidth(DEFAULT_TOC_WIDTH);
    try {
      localStorage.setItem(MD_TOC_WIDTH_KEY, String(DEFAULT_TOC_WIDTH));
    } catch {
      /* ignore */
    }
  };

  const handleSplitDragStart = (e: React.PointerEvent) => {
    e.preventDefault();
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: PointerEvent) => {
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setSplitRatio(Math.max(25, Math.min(75, Math.round(pct))));
    };
    const onUp = () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleTitleBlur = () => {
    const trimmed = title.trim();
    if (!trimmed) {
      setTitle(node.title);
      return;
    }
    if (trimmed !== node.title) {
      void persistMarkdown(node.id, latestMarkdownRef.current, 'auto', trimmed, true);
    }
  };

  // 监听桌面端本地文件外部保存事件（notify 尾沿防抖派发）及窗口重获焦点兜底检测，自动拉取并同步上云
  const watchedLocalPath = localLink?.localPath ?? null;
  useEffect(() => {
    if (!watchedLocalPath) return;
    let running = false;
    const syncFromExternalDisk = async () => {
      if (running) return;
      const wk = useAppStore.getState().workspaceKey;
      if (!wk) return;
      running = true;
      try {
        const rec = await reconcileLinkedLocalMarkdown(wk, node.id, latestMarkdownRef.current, baseRevisionRef.current);
        if (rec.status === 'pull_from_local') {
          setLocalLink(rec.link);
          clearLocalMdConflict(node.id);
          setMarkdown(rec.localText);
          latestMarkdownRef.current = rec.localText;
          dirtyRef.current = false;
          const st = useAppStore.getState();
          const inConflict = st.durableOps.some((o) => o.nodeId === node.id && o.status === 'conflict');
          const pushCloudNow = loadAppSettings().autoSyncEnabled && !st.isOffline && !inConflict;
          await persistMarkdown(
            node.id,
            rec.localText,
            'auto',
            latestTitleRef.current || node.title,
            pushCloudNow,
            true
          );
          showTip(
            pushCloudNow
              ? `检测到本地文件「${node.title}」在外部被修改，已自动同步到云端`
              : `检测到本地文件「${node.title}」在外部被修改，已同步到当前文档`
          );
        } else if (rec.status === 'in_sync') {
          setLocalLink(rec.link);
          clearLocalMdConflict(node.id);
        } else if (rec.status === 'conflict') {
          setLocalMdConflict(rec.conflict);
          showTip('检测到本地文件外部修改与当前笔记冲突，请选择合并方案', 'error');
        }
      } catch {
        /* ignore transient lock while external editor writes */
      } finally {
        running = false;
      }
    };

    const onExternalChanged = (ev: Event) => {
      const changedPath = (ev as CustomEvent<{ path?: string }>).detail?.path;
      if (!changedPath) return;
      if (changedPath.toLowerCase() !== watchedLocalPath.toLowerCase()) return;
      void syncFromExternalDisk();
    };
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'hidden') return;
      if (!loadAppSettings().watchLocalFilesEnabled) return;
      void syncFromExternalDisk();
    };
    window.addEventListener('yunshu-local-md-changed', onExternalChanged);
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('yunshu-local-md-changed', onExternalChanged);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [watchedLocalPath, node.id, node.title, clearLocalMdConflict, setLocalMdConflict, persistMarkdown, showTip]);

  // 桌面端预览自动解析本地 Markdown 相对路径图片（./assets/xxx.png 等）
  useEffect(() => {
    if (!localLink?.localPath || !previewBodyRef.current) return;
    let cancelled = false;
    const imgs = Array.from(previewBodyRef.current.querySelectorAll('img'));
    for (const img of imgs) {
      const rawSrc = img.getAttribute('src') || '';
      if (!rawSrc || /^(https?:|data:|blob:|\/api\/)/i.test(rawSrc)) continue;
      void readLocalRelativeImage(localLink.localPath, rawSrc).then((asset) => {
        if (cancelled || !asset) return;
        img.setAttribute('data-local-rel-src', rawSrc);
        img.setAttribute('src', asset.dataUrl);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [localLink?.localPath, renderedHtml, viewMode]);

  // 为预览中的非 Mermaid 代码块注入语言标签与一键复制按钮
  useEffect(() => {
    const root = previewBodyRef.current;
    if (!root) return;
    const pres = Array.from(root.querySelectorAll('pre'));
    for (const pre of pres) {
      const code = pre.querySelector('code');
      if (!code) continue;
      if (code.classList.contains('language-mermaid') || pre.closest('.mermaid-preview-card')) continue;
      if (pre.querySelector('.yunshu-code-copy-bar')) continue;

      pre.style.position = 'relative';
      const langMatch = code.className.match(/language-([a-z0-9_+-]+)/i);
      const lang = langMatch ? langMatch[1] : 'text';
      const bar = document.createElement('div');
      bar.className =
        'yunshu-code-copy-bar absolute top-2 right-2 flex items-center gap-1.5 px-1.5 py-0.5 rounded bg-slate-800/80 text-slate-200 text-[10px] select-none';
      const langSpan = document.createElement('span');
      langSpan.className = 'uppercase opacity-75 font-mono';
      langSpan.textContent = lang;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white font-medium cursor-pointer';
      btn.textContent = '复制';
      btn.onclick = (e) => {
        e.stopPropagation();
        const text = code.textContent || '';
        void navigator.clipboard.writeText(text).then(() => {
          btn.textContent = '已复制';
          window.setTimeout(() => {
            btn.textContent = '复制';
          }, 1500);
        });
      };
      bar.appendChild(langSpan);
      bar.appendChild(btn);
      pre.appendChild(bar);
    }
  }, [renderedHtml, viewMode]);

  const handleUploadLocalImagesToCloud = async () => {
    if (!localLink?.localPath) return;
    const md = latestMarkdownRef.current;
    const regex = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    const matches = Array.from(md.matchAll(regex));
    const relTargets = Array.from(
      new Set(
        matches
          .map((m) => m[2])
          .filter((src) => src && !/^(https?:|data:|blob:|\/api\/)/i.test(src))
      )
    );
    if (relTargets.length === 0) {
      showTip('当前文档未检测到需要上传的本地相对路径图片');
      return;
    }
    setUploadingImg(true);
    try {
      let nextMd = md;
      let uploaded = 0;
      for (const rel of relTargets) {
        const asset = await readLocalRelativeImage(localLink.localPath, rel);
        if (!asset) continue;
        const binStr = atob(asset.dataUrl.split(',')[1] || '');
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i += 1) bytes[i] = binStr.charCodeAt(i);
        const file = new File([bytes], asset.fileName, { type: asset.mimeType });
        const { url } = await api.uploadImage(file);
        nextMd = nextMd.split(`(${rel})`).join(`(${url})`);
        uploaded += 1;
      }
      if (uploaded > 0) {
        setMarkdown(nextMd);
        latestMarkdownRef.current = nextMd;
        dirtyRef.current = true;
        await persistMarkdown(node.id, nextMd, 'manual', latestTitleRef.current || node.title, false);
        showTip(`已将 ${uploaded} 张本地相对路径图片上传为云端附件并更新引用`);
      } else {
        showTip('未找到可读取的本地图片文件', 'error');
      }
    } catch (err) {
      showTip(err instanceof Error ? err.message : '上传本地图片失败', 'error');
    } finally {
      setUploadingImg(false);
    }
  };

  const handleManualLocalCheck = async () => {
    const wk = useAppStore.getState().workspaceKey;
    if (!wk || !localLink) return;
    setSyncingLocalFile(true);
    try {
      const rec = await reconcileLinkedLocalMarkdown(wk, node.id, latestMarkdownRef.current, baseRevisionRef.current);
      if (rec.status === 'in_sync') {
        setLocalLink(rec.link);
        clearLocalMdConflict(node.id);
        showTip('云树笔记与本地 Markdown 文件内容一致');
      } else if (rec.status === 'wrote_local') {
        setLocalLink(rec.link);
        clearLocalMdConflict(node.id);
        showTip('已将云树笔记最新内容写回本地文件');
      } else if (rec.status === 'pull_from_local') {
        setLocalLink(rec.link);
        clearLocalMdConflict(node.id);
        setMarkdown(rec.localText);
        latestMarkdownRef.current = rec.localText;
        scheduleSave(rec.localText, true, 'auto');
        showTip('已从本地文件拉取最新修改并同步上云');
      } else if (rec.status === 'conflict') {
        setLocalMdConflict(rec.conflict);
        showTip('检测到笔记与本地文件同时修改，请在上方选择解决方案', 'error');
      }
    } catch (err) {
      showTip(err instanceof Error ? err.message : '检查本地文件同步失败', 'error');
    } finally {
      setSyncingLocalFile(false);
    }
  };

  const handleResolveLocalConflictUseNote = async () => {
    const wk = useAppStore.getState().workspaceKey;
    if (!wk) return;
    setSyncingLocalFile(true);
    try {
      const updated = await forceWriteNoteToLocal(wk, node.id, latestMarkdownRef.current, baseRevisionRef.current);
      if (updated) setLocalLink(updated);
      clearLocalMdConflict(node.id);
      showTip('已以云树笔记为准，覆盖更新本地 Markdown 文件');
    } catch (err) {
      showTip(err instanceof Error ? err.message : '写入本地文件失败', 'error');
    } finally {
      setSyncingLocalFile(false);
    }
  };

  const handleResolveLocalConflictUseDisk = async () => {
    const wk = useAppStore.getState().workspaceKey;
    if (!wk || !localMdConflict) return;
    setSyncingLocalFile(true);
    try {
      const diskText = localMdConflict.localText;
      const diskHash = localMdConflict.localHash || (await sha256Text(diskText));
      setMarkdown(diskText);
      latestMarkdownRef.current = diskText;
      saveLocalMarkdownLink(wk, {
        nodeId: node.id,
        localPath: localMdConflict.localPath,
        lastSyncedHash: diskHash,
        lastSyncedRevision: baseRevisionRef.current,
        lastSyncedAt: new Date().toISOString(),
      });
      setLocalLink(getLocalMarkdownLink(wk, node.id));
      clearLocalMdConflict(node.id);
      await persistMarkdown(node.id, diskText, 'manual', undefined, true);
      showTip('已以本地文件为准，更新云树笔记并同步上云');
    } catch (err) {
      showTip(err instanceof Error ? err.message : '同步本地文件到云端失败', 'error');
    } finally {
      setSyncingLocalFile(false);
    }
  };

  const handleResolveLocalConflictKeepBoth = async () => {
    const wk = useAppStore.getState().workspaceKey;
    if (!wk || !localMdConflict) return;
    setSyncingLocalFile(true);
    try {
      const backupPath = await backupLocalMarkdownConflict(localMdConflict.localPath);
      const updated = await forceWriteNoteToLocal(wk, node.id, latestMarkdownRef.current, baseRevisionRef.current);
      if (updated) setLocalLink(updated);
      clearLocalMdConflict(node.id);
      showTip(`已将本地原文件备份至 ${backupPath}，并用云端笔记更新了原文件`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '生成本地冲突备份失败', 'error');
    } finally {
      setSyncingLocalFile(false);
    }
  };

  const handleUnlinkLocalFile = () => {
    const wk = useAppStore.getState().workspaceKey;
    if (!wk) return;
    removeLocalMarkdownLink(wk, node.id);
    setLocalLink(null);
    clearLocalMdConflict(node.id);
    showTip('已解除与本机 Markdown 文件的双向关联');
  };

  const handleExportMarkdown = () => {
    const blob = new Blob([latestMarkdownRef.current], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title || node.title}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const buildStandaloneExportHtml = () => {
    const bodyHtml = previewBodyRef.current?.innerHTML || renderedHtml;
    const safeTitle = (title || node.title).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${safeTitle}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; color: #1e293b; max-width: 920px; margin: 32px auto; padding: 0 24px; line-height: 1.75; }
  h1,h2,h3,h4 { color: #0f172a; margin-top: 1.4em; }
  pre { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; overflow-x: auto; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; }
  table { border-collapse: collapse; width: 100%; margin: 16px 0; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; }
  th { background: #f1f5f9; }
  blockquote { border-left: 4px solid #3b82f6; margin: 12px 0; padding: 4px 14px; color: #475569; background: #f8fafc; }
  img, svg { max-width: 100%; height: auto; }
  .yunshu-code-copy-bar { display: none !important; }
  @media print { body { margin: 0; max-width: none; } }
</style>
</head>
<body>
<h1>${safeTitle}</h1>
${bodyHtml}
</body>
</html>`;
  };

  const handleExportHtml = () => {
    const htmlStr = buildStandaloneExportHtml();
    const blob = new Blob([htmlStr], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title || node.title}.html`;
    a.click();
    URL.revokeObjectURL(url);
    showTip('已导出单文件 HTML（含图表与样式）');
  };

  const handleExportPdf = () => {
    const htmlStr = buildStandaloneExportHtml();
    const win = window.open('', '_blank', 'width=960,height=800');
    if (!win) {
      showTip('请允许浏览器弹出打印窗口以导出 PDF', 'error');
      return;
    }
    win.document.open();
    win.document.write(htmlStr);
    win.document.close();
    win.focus();
    window.setTimeout(() => {
      win.print();
    }, 300);
  };

  const handleReplaceCurrent = (
    find: string,
    replaceWith: string,
    caseSensitive: boolean,
    activeIndex: number,
    opts?: FindMatchOptions
  ) => {
    if (!find) return false;
    const matchOpts: FindMatchOptions = opts ?? { caseSensitive, wholeWord: false, useRegexp: false };
    const { re } = buildDocumentFindRegExp(find, matchOpts);
    if (!re) return false;
    const src = latestMarkdownRef.current;
    const matches: Array<{ start: number; end: number; raw: string }> = [];
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        if (re.lastIndex > src.length) break;
        continue;
      }
      matches.push({ start: m.index, end: m.index + m[0].length, raw: m[0] });
    }
    if (matches.length === 0) return false;
    const target = matches[activeIndex] ?? matches[0];
    const replacement = matchOpts.useRegexp
      ? target.raw.replace(new RegExp(re.source, matchOpts.caseSensitive ? 'u' : 'iu'), replaceWith)
      : replaceWith;
    const next = src.slice(0, target.start) + replacement + src.slice(target.end);
    setMarkdown(next);
    latestMarkdownRef.current = next;
    dirtyRef.current = true;
    scheduleSave(next);
    showTip('已替换当前匹配项');
    return true;
  };

  const handleReplaceAll = (
    find: string,
    replaceWith: string,
    caseSensitive: boolean,
    opts?: FindMatchOptions
  ) => {
    if (!find) return 0;
    const matchOpts: FindMatchOptions = opts ?? { caseSensitive, wholeWord: false, useRegexp: false };
    const { re } = buildDocumentFindRegExp(find, matchOpts);
    if (!re) return 0;
    const src = latestMarkdownRef.current;
    const matches = src.match(re);
    if (!matches || matches.length === 0) return 0;
    re.lastIndex = 0;
    const next = matchOpts.useRegexp ? src.replace(re, replaceWith) : src.replace(re, () => replaceWith);
    setMarkdown(next);
    latestMarkdownRef.current = next;
    dirtyRef.current = true;
    scheduleSave(next);
    showTip(`已全部替换 ${matches.length} 处`);
    return matches.length;
  };

  const handleVersionRestored = async (payload: {
    title: string;
    contentHtml: string;
    restoredFromVersion: number;
    noteRevision?: number;
  }) => {
    const restoredMd = htmlToMarkdown(payload.contentHtml || '');
    setTitle(payload.title);
    setMarkdown(restoredMd);
    latestTitleRef.current = payload.title;
    latestMarkdownRef.current = restoredMd;
    dirtyRef.current = false;
    if (payload.noteRevision !== undefined) {
      baseRevisionRef.current = payload.noteRevision;
    }
    const wk = useAppStore.getState().workspaceKey;
    if (wk) {
      await saveDraftClean(wk, node.id, {
        title: payload.title,
        contentHtml: payload.contentHtml || markdownToHtml(restoredMd),
        plainText: restoredMd,
        baseRevision: payload.noteRevision ?? baseRevisionRef.current,
      }).catch(() => {});
    }
    setSaveState('synced');
    markSyncedNow();
    await loadTree();
    showTip(`已恢复到版本 v${payload.restoredFromVersion}（原内容已自动备份）`);
  };

  const handlePreviewClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const yunshuAnchor = (e.target as HTMLElement | null)?.closest('a');
    if (yunshuAnchor) {
      const href = yunshuAnchor.getAttribute('href') || '';
      if (href.startsWith('yunshu://')) {
        e.preventDefault();
        e.stopPropagation();
        handleYunshuUri(href);
        return;
      }
    }
    const targetEl = e.target as HTMLElement;
    const imgEl = targetEl.closest('img') as HTMLImageElement | null;
    if (imgEl && imgEl.src && !targetEl.closest('.mermaid-svg-host')) {
      e.preventDefault();
      e.stopPropagation();
      setLightbox({ kind: 'image', imageSrc: imgEl.src, imageAlt: imgEl.alt || '图片预览' });
      return;
    }
    const anchor = targetEl.closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    if (href.startsWith('#')) {
      e.preventDefault();
      const targetSlug = decodeURIComponent(href.slice(1)).toLowerCase();
      const root = previewBodyRef.current;
      if (!root) return;
      const headings = Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6'));
      const matched = headings.find((h) => slugifyHeading(h.textContent || '') === targetSlug);
      if (matched) {
        matched.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }
    if (/^https?:\/\//i.test(href)) {
      e.preventDefault();
      window.open(href, '_blank', 'noopener,noreferrer');
    }
  };

  const showEditTools = viewMode === 'edit' || viewMode === 'split';

  return (
    <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden bg-white dark:bg-black">
      <input
        ref={imageInputRef}
        type="file"
        multiple
        accept="image/*"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          void uploadAndInsertFiles(files);
        }}
        className="hidden"
      />
      <input
        ref={attachmentInputRef}
        type="file"
        multiple
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          void uploadAndInsertFiles(files);
        }}
        className="hidden"
      />

      {/* 顶部工具栏：三形态切换 + 快捷 Markdown 语法 + 同步状态/历史/导出 */}
      <div className="px-3 sm:px-5 py-2 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2 bg-white dark:bg-black shrink-0 flex-wrap">
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
          {/* 左侧目录大纲开关（当文档含标题时显示） */}
          {hasOutline && (
            <button
              type="button"
              onClick={toggleTocOpen}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-xs font-medium shrink-0 transition-colors ${
                tocOpen
                  ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-neutral-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
              title={tocOpen ? '收起文档目录大纲' : '展开文档目录大纲'}
            >
              <ListTree className="w-3.5 h-3.5" />
              <span>目录</span>
              <span className="text-[10px] opacity-70">{outline.length}</span>
            </button>
          )}

          {/* 三形态分段切换器 */}
          <div
            role="tablist"
            aria-label="Markdown 展示形态"
            className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-neutral-900 border border-slate-200/80 dark:border-neutral-800 text-xs shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'edit'}
              onClick={() => changeViewMode('edit')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors ${
                viewMode === 'edit'
                  ? 'bg-white dark:bg-neutral-800 text-blue-600 dark:text-blue-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
              title="纯文本编辑 Markdown 源码"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              <span>纯文本</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'split'}
              onClick={() => changeViewMode('split')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors ${
                viewMode === 'split'
                  ? 'bg-white dark:bg-neutral-800 text-blue-600 dark:text-blue-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
              title="左侧源码编辑 + 右侧实时预览"
            >
              <Columns2 className="w-3.5 h-3.5" />
              <span>分屏</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'preview'}
              onClick={() => changeViewMode('preview')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors ${
                viewMode === 'preview'
                  ? 'bg-white dark:bg-neutral-800 text-blue-600 dark:text-blue-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
              title="纯阅读预览模式"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>纯预览</span>
            </button>
          </div>

          {/* 编辑态快捷插入按钮 */}
          {showEditTools && (
            <div className="flex items-center gap-0.5 pl-1 border-l border-slate-200 dark:border-neutral-800 shrink-0">
              <button
                type="button"
                onClick={() => insertSnippet('## ', '', '二级标题')}
                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900"
                title="插入标题"
              >
                <Heading2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => insertSnippet('**', '**', '加粗文字')}
                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900"
                title="加粗 (Ctrl+B)"
              >
                <Bold className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => insertSnippet('*', '*', '斜体文字')}
                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900"
                title="斜体 (Ctrl+I)"
              >
                <Italic className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => insertSnippet('\n- ', '', '列表项')}
                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900"
                title="无序列表"
              >
                <List className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => insertSnippet('\n```\n', '\n```\n', '代码内容')}
                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900"
                title="插入代码块"
              >
                <Code className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() =>
                  insertSnippet(
                    '\n```mermaid\nflowchart TD\n    A[开始] --> B[处理]\n    B --> C[结束]\n```\n'
                  )
                }
                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 text-blue-600 dark:text-blue-400"
                title="插入 Mermaid 流程图 / 架构图模板"
              >
                <Network className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() =>
                  insertSnippet('\n| 列 1 | 列 2 | 列 3 |\n| :--- | :--- | :--- |\n| 内容 | 内容 | 内容 |\n')
                }
                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900"
                title="插入表格"
              >
                <TableIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={uploadingImg}
                onClick={() => imageInputRef.current?.click()}
                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-50"
                title="上传并插入图片（也支持 Ctrl+V 直接粘贴图片）"
              >
                <ImageIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={uploadingImg}
                onClick={() => attachmentInputRef.current?.click()}
                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-50"
                title="上传并插入文件附件（也支持 Ctrl+V 直接粘贴文件）"
              >
                <Paperclip className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs shrink-0">
          <DocumentFindBar
            containerRef={previewBodyRef}
            textareaRef={textareaRef}
            textMode={viewMode === 'edit'}
            contentKey={`${node.id}:${viewMode}:${markdown.length}`}
            placeholder="搜索/替换 (Ctrl+F)"
            onReplaceCurrent={handleReplaceCurrent}
            onReplaceAll={handleReplaceAll}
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
          <button
            type="button"
            onClick={handleExportHtml}
            className="hidden lg:inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-700 dark:text-slate-200"
            title="导出单文件 HTML（含公式与图表）"
          >
            <span>HTML</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="hidden lg:inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-700 dark:text-slate-200"
            title="打印 / 导出为 PDF"
          >
            <span>PDF</span>
          </button>
        </div>
      </div>

      {/* 内联版本冲突解决横幅 */}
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

      {/* 本地磁盘 Markdown 双向同步冲突解决横幅 */}
      {localMdConflict && (
        <div className="px-3 sm:px-5 py-2.5 border-b border-amber-300 dark:border-amber-800 bg-amber-50/95 dark:bg-amber-950/50 flex items-center justify-between gap-2 flex-wrap text-xs shrink-0">
          <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200 min-w-0">
            <HardDrive className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-semibold">
                {localMdConflict.kind === 'local_missing'
                  ? '关联的本机 Markdown 文件已不存在或被移动'
                  : '本机 Markdown 文件与云端笔记同时发生了修改（双向同步冲突）'}
              </div>
              <div className="text-[11px] text-amber-700/90 dark:text-amber-300/80 truncate" title={localMdConflict.localPath}>
                文件：{localMdConflict.localPath}
                {localMdConflict.kind === 'both_modified' &&
                  ` · 云端 ${localMdConflict.noteText.length} 字 / 本地 ${localMdConflict.localText.length} 字`}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap shrink-0">
            <button
              type="button"
              disabled={syncingLocalFile}
              onClick={() => void handleResolveLocalConflictUseNote()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50"
            >
              <UploadCloud className="w-3.5 h-3.5" />
              {localMdConflict.kind === 'local_missing' ? '重新生成本地文件' : '以笔记为准（覆盖本地）'}
            </button>
            {localMdConflict.kind === 'both_modified' && (
              <>
                <button
                  type="button"
                  disabled={syncingLocalFile}
                  onClick={() => void handleResolveLocalConflictUseDisk()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium disabled:opacity-50"
                >
                  <CloudDownload className="w-3.5 h-3.5" />
                  以本地文件为准
                </button>
                <button
                  type="button"
                  disabled={syncingLocalFile}
                  onClick={() => void handleResolveLocalConflictKeepBoth()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-400 dark:border-amber-700 bg-white dark:bg-neutral-900 text-amber-800 dark:text-amber-200 hover:bg-amber-100/70 dark:hover:bg-amber-900/40 font-medium disabled:opacity-50"
                  title="先将本地原文件备份为 .conflict-时间戳.md，再用云端笔记更新原文件"
                >
                  <CopyPlus className="w-3.5 h-3.5" />
                  保留双方（备份本地副本）
                </button>
              </>
            )}
            <button
              type="button"
              disabled={syncingLocalFile}
              onClick={handleUnlinkLocalFile}
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-amber-800 dark:text-amber-300 hover:bg-amber-200/60 dark:hover:bg-amber-900/40"
            >
              <Unlink className="w-3 h-3" />
              解除关联
            </button>
          </div>
        </div>
      )}

      {/* 标题栏 */}
      <div className="px-4 sm:px-6 lg:px-8 pt-3.5 pb-2.5 border-b border-slate-100 dark:border-neutral-900 shrink-0 bg-white dark:bg-black flex items-center justify-between gap-3 flex-wrap">
        <input
          type="text"
          value={title}
          onChange={(e) => {
            dirtyRef.current = true;
            setTitle(e.target.value);
          }}
          onBlur={handleTitleBlur}
          placeholder="输入 Markdown 文档标题..."
          className="flex-1 min-w-[200px] text-xl sm:text-2xl font-bold bg-transparent outline-none text-slate-900 dark:text-slate-100"
        />
        {localLink ? (
          <div className="inline-flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full bg-blue-50 dark:bg-blue-950/50 border border-blue-200/80 dark:border-blue-900 text-blue-700 dark:text-blue-300 max-w-full">
            <Link2 className="w-3 h-3 shrink-0" />
            <span className="truncate max-w-[240px]" title={`已双向关联本机文件：${localLink.localPath}`}>
              双向同步：{localLink.localPath.split(/[\\/]/).pop()}
            </span>
            <button
              type="button"
              onClick={() => {
                void revealLocalMarkdownInExplorer(localLink.localPath).catch((err) =>
                  showTip(err instanceof Error ? err.message : '打开本地目录失败', 'error')
                );
              }}
              className="p-0.5 rounded hover:bg-blue-100 dark:hover:bg-blue-900/60"
              title={`在文件管理器中打开所在目录：${localLink.localPath}`}
            >
              <FolderOpen className="w-3 h-3" />
            </button>
            <button
              type="button"
              disabled={uploadingImg}
              onClick={() => void handleUploadLocalImagesToCloud()}
              className="px-1 py-0.5 rounded hover:bg-blue-100 dark:hover:bg-blue-900/60 font-medium disabled:opacity-50 shrink-0"
              title="将本文中的本地相对路径图片（如 ./assets/xxx.png）批量上传到云端并替换链接"
            >
              本地图转云端
            </button>
            <button
              type="button"
              disabled={syncingLocalFile}
              onClick={() => void handleManualLocalCheck()}
              className="p-0.5 rounded hover:bg-blue-100 dark:hover:bg-blue-900/60 disabled:opacity-50"
              title="立即核对并双向同步本机文件"
            >
              <RefreshCw className={`w-3 h-3 ${syncingLocalFile ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={handleUnlinkLocalFile}
              className="p-0.5 rounded hover:bg-blue-100 dark:hover:bg-blue-900/60 text-slate-400 hover:text-red-500"
              title="解除本机文件关联"
            >
              <Unlink className="w-3 h-3" />
            </button>
          </div>
        ) : (
          <span className="hidden md:inline text-[11px] text-slate-400 dark:text-neutral-600 shrink-0 select-none">
            Markdown · 支持 GFM 表格与 Mermaid 架构图
          </span>
        )}
      </div>

      {/* 主工作区：左侧目录大纲 + 纯文本 / 左右分屏 / 纯预览 */}
      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        {/* 左侧目录大纲栏（有标题且展开时显示；移动端浮层抽屉，桌面端常驻侧栏） */}
        {loadedNodeId === node.id && hasOutline && tocOpen && (
          <>
            <div
              className="md:hidden fixed inset-0 z-30 bg-black/35"
              onClick={() => setTocOpen(false)}
            />
            <aside
              aria-label="文档目录"
              style={{ width: `${tocWidth}px` }}
              className="fixed md:relative inset-y-0 left-0 z-40 md:z-auto max-w-[78vw] h-full shrink-0 border-r border-slate-200 dark:border-neutral-800 bg-slate-50/95 md:bg-slate-50/60 dark:bg-neutral-950 flex flex-col overflow-hidden shadow-xl md:shadow-none"
            >
              <div className="px-3 py-2 border-b border-slate-200/80 dark:border-neutral-800 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <ListTree className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span>目录</span>
                  <span className="text-[10px] font-normal text-slate-400">({outline.length})</span>
                </div>
                <button
                  type="button"
                  onClick={toggleTocOpen}
                  className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-neutral-900"
                  title="收起目录"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <nav className="flex-1 overflow-y-auto py-2 px-1.5 space-y-0.5">
                {outline.map((item) => {
                  const indent = Math.max(0, item.level - minHeadingLevel);
                  const isActive = activeHeadingIdx === item.index;
                  return (
                    <button
                      key={`${item.index}-${item.slug}`}
                      type="button"
                      onClick={() => jumpToHeading(item)}
                      style={{ paddingLeft: `${10 + indent * 12}px` }}
                      title={item.text}
                      className={`w-full text-left pr-2.5 py-1.5 rounded-md text-xs leading-snug truncate transition-colors block ${
                        isActive
                          ? 'bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 font-semibold'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-neutral-900 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {item.text}
                    </button>
                  );
                })}
              </nav>
              {/* 桌面端目录右侧拖拽调宽手柄（双击恢复默认 248px） */}
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="拖拽调整文档目录宽度"
                onPointerDown={handleTocResizeStart}
                onDoubleClick={handleResetTocWidth}
                style={{ touchAction: 'none' }}
                title="左右拖动调整目录宽度（双击恢复默认）"
                className="hidden md:flex group absolute top-0 -right-[4px] bottom-0 w-[8px] z-20 cursor-col-resize items-center justify-center"
              >
                <div
                  className={`h-full transition-all ${
                    isResizingToc
                      ? 'w-[3px] bg-blue-500'
                      : 'w-[2px] bg-transparent group-hover:bg-blue-500/70'
                  }`}
                />
              </div>
            </aside>
          </>
        )}

        <div ref={splitContainerRef} className="flex-1 min-w-0 min-h-0 flex overflow-hidden relative">
        {loadedNodeId !== node.id ? (
          <div className="flex-1 flex items-center justify-center text-xs text-slate-400">
            正在加载 Markdown 文档...
          </div>
        ) : (
          <>
            {/* 源码编辑面板 */}
            {(viewMode === 'edit' || viewMode === 'split') && (
              <div
                style={viewMode === 'split' ? { width: `${splitRatio}%` } : undefined}
                className={`${viewMode === 'edit' ? 'flex-1' : 'shrink-0'} relative h-full flex flex-col min-w-0 bg-slate-50/40 dark:bg-neutral-950`}
              >
                {isCodeOrPlainTextFileName(title || node.title) ? (
                  <CodeMirrorEditor
                    value={markdown}
                    fileName={title || node.title}
                    onChange={(next) => {
                      setMarkdown(next);
                      latestMarkdownRef.current = next;
                      dirtyRef.current = true;
                      scheduleSave(next);
                    }}
                    onSave={() => {
                      void persistMarkdown(node.id, latestMarkdownRef.current, 'manual', latestTitleRef.current || node.title, false);
                    }}
                  />
                ) : (
                <>
                <textarea
                  ref={textareaRef}
                  value={markdown}
                  onChange={(e) => {
                    const next = e.target.value;
                    setMarkdown(next);
                    scheduleSave(next);
                    const pos = e.target.selectionStart ?? next.length;
                    const before = next.slice(Math.max(0, pos - 80), pos);
                    const m = before.match(/\[\[([^\]\n]*)$/);
                    if (m) {
                      setWikiSuggest({ start: pos - m[0].length, query: m[1] });
                    } else if (wikiSuggest) {
                      setWikiSuggest(null);
                    }
                  }}
                  onKeyDown={handleTextareaKeyDown}
                  onScroll={handleTextareaScroll}
                  onPaste={(e) => {
                    const dt = e.clipboardData;
                    if (!dt) return;
                    const files: File[] = [];
                    if (dt.files && dt.files.length > 0) {
                      for (const f of Array.from(dt.files)) files.push(f);
                    } else if (dt.items) {
                      for (const item of Array.from(dt.items)) {
                        if (item.kind === 'file') {
                          const f = item.getAsFile();
                          if (f) files.push(f);
                        }
                      }
                    }
                    if (files.length > 0) {
                      e.preventDefault();
                      void uploadAndInsertFiles(files);
                    }
                  }}
                  spellCheck={false}
                  placeholder="在此编写 Markdown 源码，支持表格、代码块、Mermaid 架构图及粘贴图片..."
                  className="flex-1 w-full h-full resize-none outline-none px-4 sm:px-6 py-4 bg-transparent font-mono text-[13.5px] leading-7 text-slate-800 dark:text-slate-200 placeholder:text-slate-400 dark:placeholder:text-neutral-600"
                />
                {wikiSuggest && (() => {
                  const q = wikiSuggest.query.trim().toLowerCase();
                  const candidates = allNodes
                    .filter((n) => !n.isDeleted && n.nodeType !== 'folder' && n.id !== node.id)
                    .filter((n) => !q || n.title.toLowerCase().includes(q))
                    .slice(0, 8);
                  if (candidates.length === 0) return null;
                  return (
                    <div className="absolute left-4 bottom-3 z-30 w-72 max-h-56 overflow-y-auto rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-xl p-1">
                      <div className="px-2 py-1 text-[10px] text-slate-400 flex items-center justify-between">
                        <span>插入双链 [[文档名]]</span>
                        <button type="button" onClick={() => setWikiSuggest(null)} className="hover:text-slate-600">
                          关闭
                        </button>
                      </div>
                      {candidates.map((cand) => (
                        <button
                          key={cand.id}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            const ta = textareaRef.current;
                            const endPos = ta ? ta.selectionStart : markdown.length;
                            const inserted = `[[${cand.title}]]`;
                            const next = markdown.slice(0, wikiSuggest.start) + inserted + markdown.slice(endPos);
                            setMarkdown(next);
                            latestMarkdownRef.current = next;
                            scheduleSave(next);
                            setWikiSuggest(null);
                            window.setTimeout(() => {
                              if (ta) {
                                const cur = wikiSuggest.start + inserted.length;
                                ta.focus();
                                ta.setSelectionRange(cur, cur);
                              }
                            }, 10);
                          }}
                          className="w-full text-left px-2 py-1.5 rounded text-xs hover:bg-blue-50 dark:hover:bg-neutral-900 flex items-center justify-between gap-2 text-slate-800 dark:text-slate-100"
                        >
                          <span className="truncate">{cand.title}</span>
                          <span className="text-[10px] uppercase text-slate-400 shrink-0">{cand.nodeType}</span>
                        </button>
                      ))}
                    </div>
                  );
                })()}
                </>
                )}
              </div>
            )}

            {/* 分屏拖拽分隔条 */}
            {viewMode === 'split' && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="拖拽调整编辑与预览宽度比例"
                onPointerDown={handleSplitDragStart}
                onDoubleClick={() => setSplitRatio(50)}
                style={{ touchAction: 'none' }}
                title="左右拖动调整分屏比例（双击恢复 50/50）"
                className="w-2 shrink-0 cursor-col-resize bg-slate-100 dark:bg-neutral-900 hover:bg-blue-500/30 border-x border-slate-200 dark:border-neutral-800 transition-colors"
              />
            )}

            {/* 实时预览面板 */}
            {(viewMode === 'preview' || viewMode === 'split') && (
              <div
                ref={previewScrollRef}
                onClick={handlePreviewClick}
                onScroll={handlePreviewScroll}
                className="flex-1 min-w-0 h-full overflow-auto bg-white dark:bg-black"
              >
                <div
                  ref={previewBodyRef}
                  className="md-preview w-full max-w-none px-5 sm:px-8 lg:px-10 py-5"
                  dangerouslySetInnerHTML={{ __html: renderedHtml }}
                />
              </div>
            )}
          </>
        )}
        </div>
      </div>

      <KnowledgeFooterBar
        nodeId={node.id}
        nodeTitle={title || node.title}
        contentVersionKey={`${node.id}:${saveState}:${markdown.length}`}
      />

      {/* 图片与 Mermaid 通用全屏灯箱（支持滚轮缩放、拖拽平移、ESC 关闭） */}
      <MediaLightbox
        open={Boolean(lightbox)}
        kind={lightbox?.kind}
        title={lightbox?.kind === 'mermaid' ? lightbox.title : lightbox?.imageAlt}
        svgHtml={lightbox?.kind === 'mermaid' ? lightbox.svgHtml : undefined}
        imageSrc={lightbox?.kind === 'image' ? lightbox.imageSrc : undefined}
        imageAlt={lightbox?.kind === 'image' ? lightbox.imageAlt : undefined}
        onClose={() => setLightbox(null)}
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
