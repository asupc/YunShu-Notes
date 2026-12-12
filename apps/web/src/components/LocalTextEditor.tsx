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
import { api, tauriInvoke } from '../lib/api';
import { loadAppSettings } from '../lib/appSettings';
import {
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
import { useAppStore } from '../store/useAppStore';
import { MoveNodeDialog, type MoveFolderOption } from './AppDialog';
import { CodeMirrorEditor } from './CodeMirrorEditor';
import { openReferencedMarkdownLink } from '../lib/markdownLinkNav';
import { DocumentFindBar } from './DocumentFindBar';
import {
  MarkdownPreviewPane,
  MarkdownTocSidebar,
  type MarkdownLightboxPayload,
} from './MarkdownPreviewPane';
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
 * - Markdown (.md / .markdown)：与云端笔记共用同一 MarkdownPreviewPane / MarkdownTocSidebar 渲染组件，
 *   保证预览宽度、排版、Mermaid/KaTeX、目录跳转完全一致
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
  const [lightbox, setLightbox] = useState<MarkdownLightboxPayload | null>(null);

  const previewScrollRef = useRef<HTMLDivElement>(null);
  const previewBodyRef = useRef<HTMLDivElement>(null);
  const dirtyRef = useRef(false);
  const latestContentRef = useRef(session.content);
  const latestPathRef = useRef(session.localPath);
  const latestKindRef = useRef(session.kind);

  dirtyRef.current = dirty;
  latestContentRef.current = content;
  latestPathRef.current = session.localPath;
  latestKindRef.current = session.kind;

  const theme = useAppStore((s) => s.theme);
  const user = useAppStore((s) => s.user);
  const localOnlyMode = useAppStore((s) => s.localOnlyMode);
  const exitLocalOnlyMode = useAppStore((s) => s.exitLocalOnlyMode);
  const isPureLocal = localOnlyMode && !user;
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

  // 注册到全局编辑态刷新器：切换文档标签或打开另一本地文件前自动落盘保存，防止静默丢弃未保存修改
  useEffect(() => {
    const flusher = async () => {
      if (latestKindRef.current !== 'text' || !dirtyRef.current) return true;
      const targetPath = latestPathRef.current;
      const snapshot = latestContentRef.current;
      try {
        try {
          await tauriInvoke('write_local_workspace_text_file', { path: targetPath, content: snapshot });
        } catch {
          await writeLocalMarkdownDisk(targetPath, snapshot);
        }
        dirtyRef.current = false;
        setDirty(false);
        return true;
      } catch {
        return false;
      }
    };
    const registerFlusher = useAppStore.getState().registerEditorFlusher;
    registerFlusher(flusher);
    return () => registerFlusher(null);
  }, []);

  useEffect(() => {
    setContent(session.content);
    setDirty(false);
    setActiveHeadingIdx(0);
  }, [session.localPath, session.content]);

  useEffect(() => {
    const onTriggerUpload = (ev: Event) => {
      const targetPath = (ev as CustomEvent<{ localPath?: string }>).detail?.localPath;
      if (targetPath && targetPath.toLowerCase() === session.localPath.toLowerCase()) {
        if (!useAppStore.getState().user) {
          useAppStore.getState().showTip('当前为纯本地模式，请先登录云端账号后再上传', 'error');
          return;
        }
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
      try {
        await tauriInvoke('write_local_workspace_text_file', {
          path: session.localPath,
          content,
        });
      } catch {
        await writeLocalMarkdownDisk(session.localPath, content);
      }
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

  const outline = useMemo(() => (isMarkdown ? extractMarkdownOutline(content) : []), [isMarkdown, content]);
  const hasOutline = outline.length > 0;

  const scrollToHeadingInPreview = (item: MarkdownHeadingItem) => {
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
  };

  const jumpToHeading = (item: MarkdownHeadingItem) => {
    setActiveHeadingIdx(item.index);
    if (viewMode === 'edit') {
      setViewMode('split');
      window.setTimeout(() => scrollToHeadingInPreview(item), 60);
      return;
    }
    scrollToHeadingInPreview(item);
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
          {/* 本地 Markdown 视图切换与目录栏 */}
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

          {/* 主工作区：共享 MarkdownTocSidebar + 源码/分屏 + 共享 MarkdownPreviewPane */}
          <div className="flex-1 min-h-0 flex overflow-hidden relative">
            {tocOpen && (
              <MarkdownTocSidebar
                outline={outline}
                activeHeadingIdx={activeHeadingIdx}
                onSelectHeading={jumpToHeading}
                onClose={() => setTocOpen(false)}
              />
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
                    onCtrlClickLink={(href) => {
                      void openReferencedMarkdownLink(href, session.localPath);
                    }}
                    statusText={saving ? '保存中...' : dirty ? '未保存 (Ctrl+S)' : undefined}
                  />
                </div>
              )}

              {(viewMode === 'preview' || viewMode === 'split') && (
                <MarkdownPreviewPane
                  markdown={content}
                  theme={theme}
                  localBasePath={session.localPath}
                  scrollRef={previewScrollRef}
                  bodyRef={previewBodyRef}
                  onScroll={handlePreviewScroll}
                  onOpenLightbox={setLightbox}
                  onToggleTaskLine={(lineIndex, checked) => {
                    setContent((prev) => {
                      const lines = prev.split('\n');
                      if (lineIndex < 0 || lineIndex >= lines.length) return prev;
                      const line = lines[lineIndex];
                      const nextLine = line.replace(
                        /^(\s*(?:[-*+]|\d+[.)])\s+\[)( |x|X)(\])/,
                        (_m, prefix, _state, suffix) => `${prefix}${checked ? 'x' : ' '}${suffix}`
                      );
                      if (nextLine === line) return prev;
                      lines[lineIndex] = nextLine;
                      return lines.join('\n');
                    });
                    setDirty(true);
                  }}
                />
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
              {isPureLocal ? (
                <button
                  type="button"
                  onClick={() => exitLocalOnlyMode()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                >
                  <CloudUpload className="w-3.5 h-3.5" />
                  登录云端以在线预览
                </button>
              ) : (
                <button
                  type="button"
                  disabled={promoting}
                  onClick={() => setFolderPickerOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
                >
                  <CloudUpload className="w-3.5 h-3.5" />
                  {promoting ? '上传中...' : '上传到云端预览'}
                </button>
              )}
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
