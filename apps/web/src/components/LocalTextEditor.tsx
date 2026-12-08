import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CloudUpload,
  Columns2,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  ListTree,
} from 'lucide-react';
import type { NodeType } from '@yunshu/shared';
import { api } from '../lib/api';
import { loadAppSettings } from '../lib/appSettings';
import {
  readLocalRelativeImage,
  revealLocalMarkdownInExplorer,
  saveLocalMarkdownLink,
  sha256Text,
  writeLocalMarkdownDisk,
} from '../lib/localMdSync';
import {
  extractMarkdownOutline,
  markdownToHtml,
  slugifyHeading,
  type MarkdownHeadingItem,
} from '../lib/markdown';
import { renderMermaidSvg } from '../lib/mermaidRender';
import { useAppStore } from '../store/useAppStore';
import { MoveNodeDialog, type MoveFolderOption } from './AppDialog';
import { CodeMirrorEditor } from './CodeMirrorEditor';
import { DocumentFindBar } from './DocumentFindBar';
import { MediaLightbox } from './MediaLightbox';

export interface LocalOnlyFileSession {
  localPath: string;
  fileName: string;
  ext: string;
  kind: 'text' | 'pdf' | 'office';
  content: string;
  fileSize?: number;
  blobUrl?: string;
  rawBytes?: Uint8Array;
  mimeType?: string;
}

type LocalMdViewMode = 'edit' | 'split' | 'preview';

interface Props {
  session: LocalOnlyFileSession;
  onClose: () => void;
  onPromotedToCloud: (nodeId: string) => void;
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * 本地电脑文件查看与编辑器：
 * - Markdown (.md / .markdown)：支持 预览 / 分屏 / 源码 多视图、大纲目录跳转、Mermaid/KaTeX 渲染、本地相对图片解析与 Ctrl+S 存盘
 * - 其他纯文本/代码文件：纯净 CodeMirror 6 编辑与存盘
 * - PDF / Office：本地阅读与一键上传至云端
 */
export const LocalTextEditor: React.FC<Props> = ({ session, onPromotedToCloud }) => {
  const isMarkdown = session.kind === 'text' && (session.ext === 'md' || session.ext === 'markdown');

  const [content, setContent] = useState(session.content);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);

  const [viewMode, setViewMode] = useState<LocalMdViewMode>(() => loadAppSettings().defaultMarkdownViewMode);
  const [tocOpen, setTocOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 960 : true
  );
  const [activeHeadingIdx, setActiveHeadingIdx] = useState<number>(0);
  const [lightbox, setLightbox] = useState<
    | { kind: 'mermaid'; svgHtml: string; title?: string }
    | { kind: 'image'; imageSrc: string; imageAlt?: string }
    | null
  >(null);

  const previewScrollRef = useRef<HTMLDivElement>(null);
  const previewBodyRef = useRef<HTMLDivElement>(null);

  const theme = useAppStore((s) => s.theme);
  const showTip = useAppStore((s) => s.showTip);
  const isOffline = useAppStore((s) => s.isOffline);
  const workspaceKey = useAppStore((s) => s.workspaceKey);
  const createNodeDurable = useAppStore((s) => s.createNodeDurable);
  const loadTree = useAppStore((s) => s.loadTree);
  const removeLocalOpenedFile = useAppStore((s) => s.removeLocalOpenedFile);
  const notesTree = useAppStore((s) => s.notesTree);
  const docsTree = useAppStore((s) => s.docsTree);

  const cloudFolderOptions = useMemo<MoveFolderOption[]>(() => {
    const tree = session.kind === 'text' ? notesTree : docsTree;
    const out: MoveFolderOption[] = [
      { id: null, title: session.kind === 'text' ? '笔记根目录' : '文档根目录', depth: 0 },
    ];
    const walk = (items: typeof tree, depth: number) => {
      for (const item of items) {
        if (item.nodeType === 'folder') {
          out.push({ id: item.id, title: item.title, depth });
          if (item.children.length > 0) walk(item.children, depth + 1);
        }
      }
    };
    walk(tree, 1);
    return out;
  }, [session.kind, notesTree, docsTree]);

  useEffect(() => {
    setContent(session.content);
    setDirty(false);
    setActiveHeadingIdx(0);
  }, [session.localPath, session.content]);

  useEffect(() => {
    const onTriggerUpload = (ev: Event) => {
      const targetPath = (ev as CustomEvent<{ localPath?: string }>).detail?.localPath;
      if (targetPath && targetPath.toLowerCase() === session.localPath.toLowerCase()) {
        setFolderPickerOpen(true);
      }
    };
    window.addEventListener('yunshu-trigger-local-upload', onTriggerUpload);
    return () => window.removeEventListener('yunshu-trigger-local-upload', onTriggerUpload);
  }, [session.localPath]);

  const handleSaveLocal = async () => {
    if (session.kind !== 'text') return;
    setSaving(true);
    try {
      await writeLocalMarkdownDisk(session.localPath, content);
      setDirty(false);
      showTip(`已保存到本地文件「${session.fileName}」`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '保存本地文件失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (session.kind !== 'text') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveLocal();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Markdown 大纲提取与渲染 HTML
  const outline = useMemo(() => (isMarkdown ? extractMarkdownOutline(content) : []), [isMarkdown, content]);
  const hasOutline = outline.length > 0;
  const minHeadingLevel = useMemo(
    () => (outline.length > 0 ? Math.min(...outline.map((h) => h.level)) : 1),
    [outline]
  );
  const renderedHtml = useMemo(() => {
    if (!isMarkdown || viewMode === 'edit') return '';
    return markdownToHtml(content);
  }, [isMarkdown, content, viewMode]);

  // 预览区后处理：表格横向滚动、Mermaid 图表渲染、代码块复制栏、本地相对路径图片解析
  useEffect(() => {
    if (!isMarkdown || viewMode === 'edit') return;
    const container = previewBodyRef.current;
    if (!container) return;

    let cancelled = false;

    container.querySelectorAll('table').forEach((tbl) => {
      if (tbl.parentElement?.classList.contains('md-table-wrap')) return;
      const wrap = document.createElement('div');
      wrap.className = 'md-table-wrap';
      tbl.parentNode?.insertBefore(wrap, tbl);
      wrap.appendChild(tbl);
    });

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

        const diagramId = `yunshu-local-mermaid-${idx}-${Date.now().toString(36)}`;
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

    // 解析本地相对路径图片
    const imgs = Array.from(container.querySelectorAll('img'));
    for (const img of imgs) {
      const rawSrc = img.getAttribute('src') || '';
      if (!rawSrc || /^(https?:|data:|blob:|\/api\/)/i.test(rawSrc)) continue;
      void readLocalRelativeImage(session.localPath, rawSrc).then((asset) => {
        if (cancelled || !asset) return;
        img.setAttribute('src', asset.dataUrl);
      });
    }

    return () => {
      cancelled = true;
    };
  }, [isMarkdown, renderedHtml, theme, viewMode, session.localPath]);

  const jumpToHeading = (item: MarkdownHeadingItem) => {
    setActiveHeadingIdx(item.index);
    if (viewMode === 'edit') {
      setViewMode('split');
      window.setTimeout(() => {
        const root = previewBodyRef.current;
        if (!root) return;
        const headings = Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6'));
        const target =
          headings[item.index] ?? headings.find((h) => slugifyHeading(h.textContent || '') === item.slug);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          target.classList.add('md-heading-flash');
          window.setTimeout(() => target.classList.remove('md-heading-flash'), 1200);
        }
      }, 60);
      return;
    }
    const root = previewBodyRef.current;
    if (root) {
      const headings = Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6'));
      const target =
        headings[item.index] ?? headings.find((h) => slugifyHeading(h.textContent || '') === item.slug);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        target.classList.add('md-heading-flash');
        window.setTimeout(() => target.classList.remove('md-heading-flash'), 1200);
      }
    }
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setTocOpen(false);
    }
  };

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

  const handlePromoteToCloud = async (targetParentId: string | null) => {
    setFolderPickerOpen(false);
    setPromoting(true);
    try {
      if (session.kind === 'text') {
        if (dirty) {
          await writeLocalMarkdownDisk(session.localPath, content);
          setDirty(false);
        }
        const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const contentHash = await sha256Text(normalized);
        const html = isMarkdown
          ? markdownToHtml(normalized)
          : `<pre><code>${normalized.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></pre>`;
        const title = isMarkdown
          ? session.fileName.replace(/\.(md|markdown)$/i, '') || '未命名 Markdown'
          : session.fileName;

        if (isOffline) {
          const created = await createNodeDurable({
            parentId: targetParentId,
            title,
            nodeType: 'markdown',
            section: 'notes',
            contentHtml: html,
            plainText: normalized,
          });
          if (workspaceKey) {
            saveLocalMarkdownLink(workspaceKey, {
              nodeId: created.id,
              localPath: session.localPath,
              lastSyncedHash: contentHash,
              lastSyncedRevision: 0,
              lastSyncedAt: new Date().toISOString(),
            });
          }
          showTip(`已将「${session.fileName}」转存并开启本地+云端双向同步`);
          removeLocalOpenedFile(session.localPath);
          onPromotedToCloud(created.id);
        } else {
          const created = await api.createNode({
            parentId: targetParentId,
            title,
            nodeType: 'markdown',
            section: 'notes',
            contentHtml: html,
            plainText: normalized,
          });
          if (workspaceKey) {
            saveLocalMarkdownLink(workspaceKey, {
              nodeId: created.node.id,
              localPath: session.localPath,
              lastSyncedHash: contentHash,
              lastSyncedRevision: created.noteRevision ?? created.node.noteRevision ?? 1,
              lastSyncedAt: new Date().toISOString(),
            });
          }
          await loadTree();
          showTip(`已将「${session.fileName}」上传并开启本地+云端双向同步`);
          removeLocalOpenedFile(session.localPath);
          onPromotedToCloud(created.node.id);
        }
        return;
      }

      if (isOffline) {
        showTip('当前处于离线模式，暂无法上传文档到云端', 'error');
        return;
      }
      if (!session.rawBytes) {
        showTip('未读取到原始文件字节，请重新从左侧「本地电脑」点击打开后再上传', 'error');
        return;
      }
      const ext = session.ext.toLowerCase();
      const nodeType: NodeType = ext === 'xlsx' || ext === 'xls' ? 'xlsx' : ext === 'pdf' ? 'pdf' : 'docx';
      const bytesCopy = new Uint8Array(session.rawBytes.byteLength);
      bytesCopy.set(session.rawBytes);
      const file = new File([bytesCopy], session.fileName, { type: session.mimeType || 'application/octet-stream' });
      const created = await api.createNode({
        parentId: targetParentId,
        title: session.fileName,
        nodeType,
        section: 'docs',
      });
      const hash = await computeSha256Hex(bytesCopy);
      const presign = await api.presignFile({
        nodeId: created.node.id,
        fileName: file.name,
        fileSize: file.size,
        sha256: hash,
        mimeType: file.type || 'application/octet-stream',
      });
      if (!presign.alreadyExists && presign.uploadUrl) {
        const putRes = await fetch(presign.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file,
        });
        if (!putRes.ok) throw new Error(`上传「${session.fileName}」失败`);
      }
      await api.commitFile({
        nodeId: created.node.id,
        baseVersion: 0,
        storageKey: presign.storageKey,
        fileName: file.name,
        fileSize: file.size,
        sha256: hash,
        mimeType: file.type || 'application/octet-stream',
        deviceName: '本地转存云端',
      });
      await loadTree();
      showTip(`已将「${session.fileName}」上传至云端文档库`);
      removeLocalOpenedFile(session.localPath);
      onPromotedToCloud(created.node.id);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '上传到云端失败', 'error');
    } finally {
      setPromoting(false);
    }
  };

  const IconComp =
    session.ext === 'xlsx' || session.ext === 'xls'
      ? FileSpreadsheet
      : session.kind === 'text'
      ? FileCode2
      : FileText;

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col bg-white dark:bg-black overflow-hidden">
      {isMarkdown ? (
        <>
          {/* 本地 Markdown 精简视图切换与目录栏 */}
          <div className="px-3 py-1.5 border-b border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-black flex items-center justify-between gap-2 flex-wrap shrink-0">
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('edit')}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded ${
                    viewMode === 'edit'
                      ? 'bg-blue-600 text-white font-medium'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-neutral-900'
                  }`}
                  title="仅源码编辑"
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  <span>源码</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('split')}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded ${
                    viewMode === 'split'
                      ? 'bg-blue-600 text-white font-medium'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-neutral-900'
                  }`}
                  title="左侧编辑 + 右侧实时预览"
                >
                  <Columns2 className="w-3.5 h-3.5" />
                  <span>分屏</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('preview')}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded ${
                    viewMode === 'preview'
                      ? 'bg-blue-600 text-white font-medium'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-neutral-900'
                  }`}
                  title="纯净预览阅读"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>预览</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => setTocOpen((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 text-xs rounded-md border transition-colors ${
                  tocOpen
                    ? 'border-blue-500/60 bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400'
                    : 'border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-neutral-900'
                }`}
                title="展开/收起文档大纲目录"
              >
                <ListTree className="w-3.5 h-3.5" />
                <span>目录</span>
                {hasOutline && (
                  <span className="text-[10px] font-mono opacity-75">({outline.length})</span>
                )}
              </button>
            </div>

            <div className="flex items-center gap-2">
              {viewMode === 'preview' && (
                <DocumentFindBar
                  containerRef={previewBodyRef}
                  contentKey={`${session.localPath}:${content.length}`}
                  placeholder="文内搜索 (Ctrl+F)"
                />
              )}
              {saving ? (
                <span className="text-[11px] text-blue-500">保存中...</span>
              ) : dirty ? (
                <span className="text-[11px] text-amber-600 dark:text-amber-400">未保存 (Ctrl+S)</span>
              ) : null}
            </div>
          </div>

          {/* 主工作区：左侧大纲目录 + 中间源码/分屏/预览 */}
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {tocOpen && (
              <aside className="w-56 shrink-0 border-r border-slate-200 dark:border-neutral-800 bg-slate-50/50 dark:bg-black flex flex-col overflow-hidden">
                <div className="px-3 py-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-neutral-900 shrink-0">
                  文档目录
                </div>
                <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
                  {hasOutline ? (
                    outline.map((item) => {
                      const indent = Math.max(0, item.level - minHeadingLevel) * 12;
                      const isActive = item.index === activeHeadingIdx;
                      return (
                        <button
                          key={`${item.index}-${item.slug}`}
                          type="button"
                          onClick={() => jumpToHeading(item)}
                          style={{ paddingLeft: `${8 + indent}px` }}
                          className={`w-full text-left pr-2 py-1 rounded text-xs truncate transition-colors ${
                            isActive
                              ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 font-medium'
                              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-neutral-900'
                          }`}
                          title={item.text}
                        >
                          {item.text}
                        </button>
                      );
                    })
                  ) : (
                    <div className="px-2 py-4 text-xs text-slate-400">暂无标题大纲</div>
                  )}
                </div>
              </aside>
            )}

            <div className="flex-1 min-w-0 h-full flex overflow-hidden">
              {(viewMode === 'edit' || viewMode === 'split') && (
                <div
                  className={`${
                    viewMode === 'split'
                      ? 'w-1/2 border-r border-slate-200 dark:border-neutral-800'
                      : 'w-full'
                  } h-full flex flex-col min-w-0 overflow-hidden`}
                >
                  <CodeMirrorEditor
                    value={content}
                    fileName={session.fileName}
                    onChange={(next) => {
                      setContent(next);
                      setDirty(true);
                    }}
                    onSave={() => void handleSaveLocal()}
                    statusText={saving ? '保存中...' : dirty ? '未保存 (Ctrl+S)' : undefined}
                  />
                </div>
              )}

              {(viewMode === 'preview' || viewMode === 'split') && (
                <div
                  ref={previewScrollRef}
                  onScroll={handlePreviewScroll}
                  className={`${
                    viewMode === 'split' ? 'w-1/2' : 'w-full'
                  } h-full overflow-y-auto bg-white dark:bg-black px-6 sm:px-10 py-6`}
                >
                  <div
                    ref={previewBodyRef}
                    className="md-preview max-w-4xl mx-auto"
                    onClick={(e) => {
                      const img = (e.target as HTMLElement | null)?.closest('img');
                      if (img instanceof HTMLImageElement && img.src) {
                        setLightbox({ kind: 'image', imageSrc: img.src, imageAlt: img.alt || '图片预览' });
                      }
                    }}
                    dangerouslySetInnerHTML={{ __html: renderedHtml }}
                  />
                </div>
              )}
            </div>
          </div>

          {lightbox && (
            <MediaLightbox
              open={Boolean(lightbox)}
              kind={lightbox.kind}
              svgHtml={lightbox.kind === 'mermaid' ? lightbox.svgHtml : undefined}
              imageSrc={lightbox.kind === 'image' ? lightbox.imageSrc : undefined}
              imageAlt={lightbox.kind === 'image' ? lightbox.imageAlt : undefined}
              title={lightbox.kind === 'mermaid' ? lightbox.title : undefined}
              onClose={() => setLightbox(null)}
            />
          )}
        </>
      ) : session.kind === 'text' ? (
        <CodeMirrorEditor
          value={content}
          fileName={session.fileName}
          onChange={(next) => {
            setContent(next);
            setDirty(true);
          }}
          onSave={() => void handleSaveLocal()}
          statusText={saving ? '保存中...' : dirty ? '未保存 (Ctrl+S)' : undefined}
        />
      ) : session.kind === 'pdf' && session.blobUrl ? (
        <iframe
          src={session.blobUrl}
          title={session.fileName}
          className="w-full flex-1 border-0 bg-slate-100 dark:bg-black"
        />
      ) : (
        <div className="flex-1 flex items-center justify-center p-6 bg-slate-50 dark:bg-black">
          <div className="max-w-md w-full rounded-xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-6 text-center space-y-3 shadow-sm">
            <IconComp className="w-10 h-10 text-blue-500 mx-auto" />
            <div className="text-base font-bold text-slate-900 dark:text-slate-100 break-all">{session.fileName}</div>
            <div className="text-xs text-slate-500 font-mono break-all">{session.localPath}</div>
            {typeof session.fileSize === 'number' && (
              <div className="text-xs text-slate-400">大小：{(session.fileSize / 1024).toFixed(1)} KB</div>
            )}
            <p className="text-xs text-slate-500 leading-relaxed">
              当前文件类型在设置中配置为「仅本地打开（不自动上传云端）」。你可以直接打开所在目录，或点击下方按钮将其上传到云端文档库并开启在线预览。
            </p>
            <div className="flex items-center justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => void revealLocalMarkdownInExplorer(session.localPath)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-700 dark:text-slate-200"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                打开所在目录
              </button>
              <button
                type="button"
                disabled={promoting}
                onClick={() => setFolderPickerOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                {promoting ? '上传中...' : '上传到云端预览'}
              </button>
            </div>
          </div>
        </div>
      )}

      <MoveNodeDialog
        open={folderPickerOpen}
        nodeTitle={`选择「${session.fileName}」要保存的云端目录`}
        currentParentId={null}
        options={cloudFolderOptions}
        onCancel={() => setFolderPickerOpen(false)}
        onConfirm={(parentId) => void handlePromoteToCloud(parentId)}
      />
    </div>
  );
};
