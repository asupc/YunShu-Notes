export type NodeType = 'folder' | 'note' | 'markdown' | 'docx' | 'xlsx' | 'pdf';

export type WorkspaceSection = 'notes' | 'docs';

export type PreviewStatus = 'pending' | 'ready' | 'failed';

export type OfficeSyncState = 'synced' | 'editing_local' | 'uploading' | 'conflict' | 'error';

export type ImportSourceType = 'graph_api' | 'onepkg_local';

export type ImportJobStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed';

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface NodeMeta {
  id: string;
  parentId: string | null;
  path: string;
  rank: string;
  title: string;
  nodeType: NodeType;
  section: WorkspaceSection;
  icon?: string | null;
  currentFileId?: string | null;
  currentVersion: number;
  noteRevision?: number;
  isPinned: boolean;
  isDeleted: boolean;
  deletedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NodeTreeItem extends NodeMeta {
  children: NodeTreeItem[];
}

export type NoteVersionChangeSource = 'auto' | 'manual' | 'before_restore';

export interface NoteVersionSummary {
  id: string;
  nodeId: string;
  version: number;
  title: string;
  plainTextPreview: string;
  charCount: number;
  changeSource: NoteVersionChangeSource;
  createdAt: string;
}

export interface NoteVersionDetail extends NoteVersionSummary {
  contentHtml: string;
  plainText: string;
}

export interface NodeFileVersion {
  id: string;
  nodeId: string;
  version: number;
  fileName: string;
  mimeType: string;
  fileSize: number;
  sha256: string;
  previewStatus: PreviewStatus;
  sourceDevice: string | null;
  createdAt: string;
}

export interface ExcelSheetPreview {
  name: string;
  rows: string[][];
  merges: Array<{ r: number; c: number; rowSpan: number; colSpan: number }>;
  totalRows: number;
  totalCols: number;
  truncated: boolean;
}

export type InlineOfficePreview =
  | { kind: 'excel'; fileName: string; sheets: ExcelSheetPreview[] }
  | { kind: 'docx'; fileName: string; html: string }
  | { kind: 'unsupported'; fileName: string; reason: string };

export type OnlyOfficeRuntimeState = 'ready' | 'starting' | 'stopped' | 'unavailable';

export interface OnlyOfficeStatusInfo {
  enabled: boolean;
  onDemand: boolean;
  state: OnlyOfficeRuntimeState;
  idleMinutes: number;
  message?: string;
}

export interface OnlyOfficeConfigResponse {
  enabled: boolean;
  onDemand?: boolean;
  idleMinutes?: number;
  reason?: string;
  documentServerUrl?: string;
  config?: Record<string, unknown>;
}

export interface FileAccessUrls {
  nodeId: string;
  version: number;
  fileName: string;
  mimeType: string;
  fileSize: number;
  sha256: string;
  downloadUrl: string;
  previewPdfUrl: string | null;
  previewStatus: PreviewStatus;
}

export interface SearchLineMatch {
  line: number;
  text: string;
  matchStart: number;
  matchEnd: number;
}

export interface SearchHit {
  id: string;
  title: string;
  nodeType: NodeType;
  breadcrumb: string[];
  snippet: string;
  updatedAt: string;
  matchCount?: number;
  matches?: SearchLineMatch[];
}

export interface SearchResponse {
  hits: SearchHit[];
  totalMatches?: number;
  totalFiles?: number;
  regexError?: string;
}

export interface ImportJobState {
  id: string;
  sourceType: ImportSourceType;
  targetNodeId: string | null;
  status: ImportJobStatus;
  totalPages: number;
  importedPages: number;
  failedPages: number;
  errorLog: Array<{ pageTitle: string; reason: string; retryable: boolean }>;
  updatedAt: string;
}

/**
 * 将 UUID 转为 PostgreSQL ltree 合法标签（字母数字下划线）
 */
export function uuidToLtreeLabel(uuid: string): string {
  return 'n_' + uuid.replace(/-/g, '');
}

/**
 * 轻量 Fractional Indexing（LexoRank）排序键生成，支持 O(1) 无限拖拽插入
 */
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export function rankBetween(prev: string | null | undefined, next: string | null | undefined): string {
  const a = prev ?? '';
  const b = next ?? '';
  let prefix = '';
  let i = 0;

  while (true) {
    const aIdx = i < a.length ? ALPHABET.indexOf(a[i]) : 0;
    const bIdx = i < b.length ? ALPHABET.indexOf(b[i]) : ALPHABET.length;

    if (bIdx - aIdx > 1) {
      const mid = Math.floor((aIdx + bIdx) / 2);
      return prefix + ALPHABET[mid];
    }

    prefix += i < a.length ? a[i] : ALPHABET[0];
    i += 1;
    if (i > 64) {
      return prefix + ALPHABET[Math.floor(ALPHABET.length / 2)];
    }
  }
}

export type NodeSortBy = 'manual' | 'updatedAt' | 'createdAt' | 'title';
export type NodeSortOrder = 'asc' | 'desc';

export interface NodeSortOptions {
  sortBy: NodeSortBy;
  sortOrder: NodeSortOrder;
}

export function compareNodes(
  x: NodeMeta,
  y: NodeMeta,
  sort?: NodeSortOptions,
  foldersFirst = false
): number {
  if (foldersFirst) {
    const xFolder = x.nodeType === 'folder';
    const yFolder = y.nodeType === 'folder';
    if (xFolder !== yFolder) return xFolder ? -1 : 1;
  }
  if (x.isPinned !== y.isPinned) return x.isPinned ? -1 : 1;
  if (!sort || sort.sortBy === 'manual') {
    return x.rank < y.rank ? -1 : x.rank > y.rank ? 1 : 0;
  }
  const dir = sort.sortOrder === 'asc' ? 1 : -1;
  let cmp = 0;
  if (sort.sortBy === 'title') {
    cmp = x.title.localeCompare(y.title, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  } else if (sort.sortBy === 'updatedAt') {
    cmp = (Date.parse(x.updatedAt) || 0) - (Date.parse(y.updatedAt) || 0);
  } else if (sort.sortBy === 'createdAt') {
    cmp = (Date.parse(x.createdAt) || 0) - (Date.parse(y.createdAt) || 0);
  }
  if (cmp !== 0) return cmp * dir;
  return x.rank < y.rank ? -1 : x.rank > y.rank ? 1 : 0;
}

/**
 * 将扁平 NodeMeta 列表构建为有序无限层级树
 */
export function buildNodeTree(items: NodeMeta[], sort?: NodeSortOptions): NodeTreeItem[] {
  const map = new Map<string, NodeTreeItem>();
  const roots: NodeTreeItem[] = [];

  for (const item of items) {
    if (!item.isDeleted) {
      map.set(item.id, { ...item, children: [] });
    }
  }

  for (const node of map.values()) {
    if (node.parentId && map.has(node.parentId)) {
      map.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const foldersFirst = Boolean(sort && sort.sortBy !== 'manual');
  const sortRec = (list: NodeTreeItem[]) => {
    list.sort((x, y) => compareNodes(x, y, sort, foldersFirst));
    for (const n of list) {
      if (n.children.length > 0) sortRec(n.children);
    }
  };

  sortRec(roots);
  return roots;
}

export interface ServerHealthInfo {
  status: string;
  service: string;
  storage?: string;
  instanceId?: string;
  capabilities?: string[];
}

export interface InboxItem {
  id: string;
  captureId: string;
  text: string;
  createdAt: string;
  archivedAt: string | null;
  archivedNodeId: string | null;
}

export interface InboxListResponse {
  items: InboxItem[];
  nextCursor: string | null;
}

export interface ArchiveInboxResponse {
  archivedNodeId: string;
  nodeAvailable: boolean;
}

export interface RecentEntry {
  nodeId: string;
  openedAt: string;
}

export interface BacklinkItem {
  sourceId: string;
  sourceTitle: string;
  sourceType: NodeType;
  snippet: string;
  updatedAt: string;
}

export interface TagSummary {
  tag: string;
  count: number;
  nodeIds: string[];
}

export interface ReadingProgress {
  nodeId: string;
  page?: number;
  totalPages?: number;
  scrollRatio?: number;
  headingText?: string;
  updatedAt: string;
}
