import type {
  FileAccessUrls,
  ImportJobState,
  InlineOfficePreview,
  OnlyOfficeConfigResponse,
  OnlyOfficeStatusInfo,
  NodeFileVersion,
  NodeMeta,
  NodeType,
  NoteVersionDetail,
  NoteVersionSummary,
  BacklinkItem,
  ReadingProgress,
  SearchHit,
  SearchResponse,
  TagSummary,
  ArchiveInboxResponse,
  InboxItem,
  InboxListResponse,
  ServerHealthInfo,
  UserProfile,
  WorkspaceSection,
} from '@yunshu/shared';

const API_BASE_STORAGE_KEY = 'yunshu_api_base';
const DEFAULT_API_BASE = (import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '');

/**
 * 规范化用户填写的服务端地址：
 * - 自动补全 https://
 * - 去掉末尾斜杠
 * - 校验必须是 http/https
 */
export function normalizeApiBase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('服务器地址格式不正确');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('服务器地址必须以 http:// 或 https:// 开头');
  }
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname === '/' ? '' : pathname}`;
}

/** 当前生效的 API 根地址；空字符串表示与页面同源（Web 部署模式） */
export function getApiBase(): string {
  try {
    const saved = localStorage.getItem(API_BASE_STORAGE_KEY);
    if (saved !== null) return saved;
  } catch {
    /* localStorage 不可用时回退到默认值 */
  }
  return DEFAULT_API_BASE;
}

/** 保存用户填写的服务端地址；传空字符串则清除并回到默认值 */
export function setApiBase(value: string): void {
  const normalized = normalizeApiBase(value);
  try {
    if (normalized) localStorage.setItem(API_BASE_STORAGE_KEY, normalized);
    else localStorage.removeItem(API_BASE_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** 登录前检测服务端是否可达（调用 /api/health） */
export async function testApiBase(value: string): Promise<{ status: string; service?: string }> {
  const base = normalizeApiBase(value);
  if (!base) throw new Error('请先填写服务器地址');
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${base}/api/health`, { signal: controller.signal });
    const data = (await res.json().catch(() => ({}))) as { status?: string; service?: string; error?: string };
    if (!res.ok) throw new Error(data.error ?? `连接失败（HTTP ${res.status}）`);
    return { status: data.status ?? 'ok', service: data.service };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('连接超时，请检查地址和网络');
    }
    throw err instanceof Error ? err : new Error('连接失败');
  } finally {
    window.clearTimeout(timer);
  }
}

export const PERSISTENT_TOKEN_PREFIX = 'ys_';

export function isPersistentSessionToken(token: string | null | undefined): boolean {
  return Boolean(token && token.startsWith(PERSISTENT_TOKEN_PREFIX));
}

export function getToken(): string | null {
  return localStorage.getItem('yunshu_token');
}

export function setToken(token: string | null): void {
  if (token) localStorage.setItem('yunshu_token', token);
  else localStorage.removeItem('yunshu_token');
}

export type ApiError = Error & {
  status?: number;
  payload?: unknown;
  isNetworkError?: boolean;
  code?: string;
  retryAfterSec?: number;
};

export function isOfflineError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as ApiError;
  if (e.status === 401 || e.status === 403 || e.status === 400 || e.status === 404 || e.status === 409) {
    return false;
  }
  if (e.isNetworkError) return true;
  if (typeof e.status === 'number' && (e.status === 0 || e.status >= 500)) return true;
  if (err instanceof TypeError) return true;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export interface RequestOptions extends RequestInit {
  idempotencyKey?: string;
  apiBaseOverride?: string;
  tokenOverride?: string | null;
}

async function request<T>(path: string, init?: RequestOptions): Promise<T> {
  const token = init?.tokenOverride !== undefined ? init.tokenOverride : getToken();
  const base = init?.apiBaseOverride !== undefined ? init.apiBaseOverride : getApiBase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init?.idempotencyKey) headers['Idempotency-Key'] = init.idempotencyKey;

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 12000);
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      headers,
      signal: init?.signal ?? controller.signal,
    });
  } catch (err) {
    const netErr = new Error(
      err instanceof DOMException && err.name === 'AbortError'
        ? '连接服务端超时，已切换离线模式'
        : '无法连接服务端，已切换离线模式'
    ) as ApiError;
    netErr.isNetworkError = true;
    throw netErr;
  } finally {
    window.clearTimeout(timer);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((data as { error?: string }).error ?? `请求失败（HTTP ${res.status}）`) as ApiError;
    err.status = res.status;
    err.payload = data;
    err.code = (data as { code?: string }).code;
    const retryAfter = res.headers.get('retry-after');
    if (retryAfter) {
      const sec = Number.parseInt(retryAfter, 10);
      if (Number.isFinite(sec) && sec > 0) err.retryAfterSec = sec;
    }
    if (res.status >= 500) err.isNetworkError = true;
    throw err;
  }
  return data as T;
}

export async function sha256File(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const hashBuf = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const api = {
  register: (email: string, password: string, displayName?: string) =>
    request<{ token: string; user: UserProfile }>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, displayName }),
    }),

  login: (email: string, password: string) =>
    request<{ token: string; user: UserProfile }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  health: (apiBaseOverride?: string) => request<ServerHealthInfo>('/api/health', { apiBaseOverride, tokenOverride: null }),

  me: (opts?: RequestOptions) => request<UserProfile>('/api/v1/auth/me', opts),

  upgradeSession: (opts?: RequestOptions) =>
    request<{ token: string; upgraded: boolean }>('/api/v1/auth/session/upgrade', {
      method: 'POST',
      body: JSON.stringify({}),
      ...opts,
    }),

  logout: (opts?: RequestOptions) =>
    request<{ ok: boolean }>('/api/v1/auth/logout', {
      method: 'POST',
      body: JSON.stringify({}),
      ...opts,
    }),

  getTree: (deleted = false) =>
    request<{ nodes: NodeMeta[]; serverTime: string }>(`/api/v1/nodes/tree?deleted=${deleted}`),

  createNode: (
    payload: {
      parentId?: string | null;
      title: string;
      nodeType: NodeType;
      section?: WorkspaceSection;
      contentHtml?: string;
      plainText?: string;
    },
    opts?: RequestOptions
  ) =>
    request<{ node: NodeMeta; noteRevision?: number; opId?: string }>('/api/v1/nodes', {
      method: 'POST',
      body: JSON.stringify(payload),
      ...opts,
    }),

  getNode: (id: string) =>
    request<{ node: NodeMeta; contentHtml: string; plainText: string }>(`/api/v1/nodes/${id}`),

  updateNode: (
    id: string,
    payload: {
      title?: string;
      contentHtml?: string;
      plainText?: string;
      isPinned?: boolean;
      saveVersion?: 'auto' | 'manual';
      baseRevision?: number;
    },
    opts?: RequestOptions
  ) =>
    request<{ node: NodeMeta; noteRevision?: number; opId?: string }>(`/api/v1/nodes/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      ...opts,
    }),

  listNoteVersions: (nodeId: string) =>
    request<{ retentionDays: number; versions: NoteVersionSummary[] }>(
      `/api/v1/nodes/${nodeId}/note-versions`
    ),

  getNoteVersion: (nodeId: string, versionId: string) =>
    request<{ version: NoteVersionDetail }>(`/api/v1/nodes/${nodeId}/note-versions/${versionId}`),

  restoreNoteVersion: (nodeId: string, versionId: string, baseRevision?: number) =>
    request<{
      node: NodeMeta;
      noteRevision?: number;
      contentHtml: string;
      plainText: string;
      restoredFromVersion: number;
    }>(`/api/v1/nodes/${nodeId}/note-versions/${versionId}/restore`, {
      method: 'POST',
      body: JSON.stringify(baseRevision !== undefined ? { baseRevision } : {}),
    }),

  // 收件箱 API（C1/C3）
  createInboxItem: (payload: { captureId: string; text: string }, opts?: RequestOptions) =>
    request<{ item: InboxItem }>('/api/v1/inbox/items', {
      method: 'POST',
      body: JSON.stringify(payload),
      ...opts,
    }),

  listInboxItems: (params?: { state?: 'pending' | 'archived'; limit?: number; cursor?: string }) => {
    const sp = new URLSearchParams();
    sp.set('state', params?.state ?? 'pending');
    if (params?.limit) sp.set('limit', String(params.limit));
    if (params?.cursor) sp.set('cursor', params.cursor);
    return request<InboxListResponse>(`/api/v1/inbox/items?${sp.toString()}`);
  },

  archiveInboxItem: (id: string, parentId: string | null) =>
    request<ArchiveInboxResponse>(`/api/v1/inbox/items/${id}/archive`, {
      method: 'POST',
      body: JSON.stringify({ parentId }),
    }),

  moveNode: (
    id: string,
    payload: { newParentId: string | null; prevRank?: string | null; nextRank?: string | null },
    opts?: RequestOptions
  ) =>
    request<{ ok: boolean; rank: string; opId?: string }>(`/api/v1/nodes/${id}/move`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      ...opts,
    }),

  deleteNode: (id: string, opts?: RequestOptions) => request<{ ok: boolean; opId?: string }>(`/api/v1/nodes/${id}`, { method: 'DELETE', ...opts }),

  restoreNode: (id: string) =>
    request<{ ok: boolean; movedToRoot?: boolean }>(`/api/v1/nodes/${id}/restore`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  permanentDeleteNode: (id: string) =>
    request<{ ok: boolean; deletedCount: number }>(`/api/v1/nodes/${id}/permanent`, {
      method: 'DELETE',
    }),

  emptyTrash: () =>
    request<{ ok: boolean; deletedCount: number }>('/api/v1/trash', {
      method: 'DELETE',
    }),

  search: (
    q: string,
    opts?:
      | string[]
      | {
          types?: string[];
          caseSensitive?: boolean;
          wholeWord?: boolean;
          regex?: boolean;
          include?: string;
          exclude?: string;
        }
  ) => {
    const params = new URLSearchParams({ q });
    if (Array.isArray(opts)) {
      if (opts.length > 0) params.set('types', opts.join(','));
    } else if (opts) {
      if (opts.types && opts.types.length > 0) params.set('types', opts.types.join(','));
      if (opts.caseSensitive) params.set('caseSensitive', '1');
      if (opts.wholeWord) params.set('wholeWord', '1');
      if (opts.regex) params.set('regex', '1');
      if (opts.include?.trim()) params.set('include', opts.include.trim());
      if (opts.exclude?.trim()) params.set('exclude', opts.exclude.trim());
    }
    return request<SearchResponse>(`/api/v1/search?${params.toString()}`);
  },

  searchReplace: (payload: {
    query: string;
    replaceWith: string;
    caseSensitive?: boolean;
    wholeWord?: boolean;
    regex?: boolean;
    nodeIds: string[];
  }) =>
    request<{ ok: boolean; replacedFiles: number; replacedCount: number; updatedNodeIds: string[] }>(
      '/api/v1/search/replace',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  presignFile: (payload: {
    nodeId: string;
    fileName: string;
    fileSize: number;
    sha256: string;
    mimeType: string;
  }) =>
    request<{ alreadyExists: boolean; storageKey: string; uploadUrl: string | null }>(
      '/api/v1/files/presign',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  commitFile: (payload: {
    nodeId: string;
    baseVersion: number;
    storageKey: string;
    fileName: string;
    mimeType: string;
    fileSize: number;
    sha256: string;
    deviceName?: string;
    forceConflictCopy?: boolean;
  }) =>
    request<{ ok: boolean; nodeId: string; version: number; createdConflictCopy: boolean }>(
      '/api/v1/files/commit',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getFileUrls: (nodeId: string, version?: number) =>
    request<FileAccessUrls>(
      `/api/v1/nodes/${nodeId}/file-urls${version ? `?version=${version}` : ''}`
    ),

  getInlinePreview: (nodeId: string) =>
    request<InlineOfficePreview>(`/api/v1/nodes/${nodeId}/inline-preview`),

  getOnlyOfficeConfig: (nodeId: string, theme: 'light' | 'dark' = 'light') =>
    request<OnlyOfficeConfigResponse>(`/api/v1/nodes/${nodeId}/onlyoffice/config?theme=${theme}`),

  getOnlyOfficeStatus: () => request<OnlyOfficeStatusInfo>('/api/v1/onlyoffice/status'),

  wakeOnlyOffice: () =>
    request<OnlyOfficeStatusInfo>('/api/v1/onlyoffice/wake', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  heartbeatOnlyOffice: () =>
    request<{ ok: boolean }>('/api/v1/onlyoffice/heartbeat', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getVersions: (nodeId: string) =>
    request<{ versions: NodeFileVersion[] }>(`/api/v1/nodes/${nodeId}/versions`),

  restoreVersion: (nodeId: string, version: number) =>
    request<{ ok: boolean; version: number }>(`/api/v1/nodes/${nodeId}/versions/${version}/restore`, {
      method: 'POST',
    }),

  importOnePkgBatch: (payload: {
    targetNodeId?: string | null;
    rootTitle: string;
    pages: Array<{ title: string; folderPath: string[]; level: number; htmlContent: string }>;
  }) =>
    request<{ ok: boolean; jobId: string; archiveNodeId: string; importedPages: number }>(
      '/api/v1/migrations/onepkg-batch',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  startGraphMigration: (accessToken: string, targetNodeId?: string | null) =>
    request<{ ok: boolean; jobId: string }>('/api/v1/migrations/graph', {
      method: 'POST',
      body: JSON.stringify({ accessToken, targetNodeId }),
    }),

  getMigrationJob: (jobId: string) =>
    request<{ job: ImportJobState }>(`/api/v1/migrations/${jobId}`),

  uploadImage: async (file: File): Promise<{ ok: boolean; fileName: string; url: string }> => {
    const token = getToken();
    const headers: Record<string, string> = {
      'Content-Type': file.type || 'image/png',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${getApiBase()}/api/v1/assets/image`, {
      method: 'POST',
      headers,
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data as { error?: string }).error ?? '图片上传失败');
    return data as { ok: boolean; fileName: string; url: string };
  },

  uploadAttachment: async (
    file: File
  ): Promise<{ ok: boolean; sha256: string; fileName: string; size: number; mimeType: string; url: string }> => {
    const token = getToken();
    const headers: Record<string, string> = {
      'Content-Type': file.type || 'application/octet-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(
      `${getApiBase()}/api/v1/assets/file?fileName=${encodeURIComponent(file.name || 'attachment.bin')}`,
      {
        method: 'POST',
        headers,
        body: file,
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data as { error?: string }).error ?? '附件上传失败');
    return data as { ok: boolean; sha256: string; fileName: string; size: number; mimeType: string; url: string };
  },

  getTrashSettings: () =>
    request<{ retentionDays: number; purgedCount: number }>('/api/v1/trash/settings'),

  updateTrashSettings: (retentionDays: number) =>
    request<{ ok: boolean; retentionDays: number; purgedCount: number }>('/api/v1/trash/settings', {
      method: 'PATCH',
      body: JSON.stringify({ retentionDays }),
    }),

  getBacklinks: (nodeId: string) =>
    request<{ backlinks: BacklinkItem[] }>(`/api/v1/nodes/${nodeId}/backlinks`),

  listTags: () =>
    request<{ tags: TagSummary[] }>('/api/v1/tags'),

  getNodeTags: (nodeId: string) =>
    request<{ manualTags: string[]; inlineTags: string[]; tags: string[] }>(`/api/v1/nodes/${nodeId}/tags`),

  setNodeTags: (nodeId: string, tags: string[]) =>
    request<{ ok: boolean; manualTags: string[] }>(`/api/v1/nodes/${nodeId}/tags`, {
      method: 'PUT',
      body: JSON.stringify({ tags }),
    }),

  getReadingProgress: (nodeId: string) =>
    request<{ progress: ReadingProgress | null }>(`/api/v1/nodes/${nodeId}/reading-progress`),

  saveReadingProgress: (
    nodeId: string,
    payload: { page?: number; totalPages?: number; scrollRatio?: number; headingText?: string }
  ) =>
    request<{ ok: boolean; progress: ReadingProgress }>(`/api/v1/nodes/${nodeId}/reading-progress`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  pauseMigrationJob: (jobId: string) =>
    request<{ ok: boolean }>(`/api/v1/migrations/${jobId}/pause`, { method: 'POST' }),
};

/**
 * Tauri 2.0 桌面/移动端运行时桥接（Web 浏览器下自动安全降级）
 */
interface TauriInternals {
  invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__?.invoke);
}

export async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!internals?.invoke) {
    throw new Error('当前运行在浏览器模式，请使用 Windows 桌面客户端以启用本机 Office 唤起与自动回传');
  }
  return internals.invoke<T>(cmd, args);
}
