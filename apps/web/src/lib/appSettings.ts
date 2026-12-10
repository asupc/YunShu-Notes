import type { NodeSortBy, NodeSortOrder } from '@yunshu/shared';
import { isTauriRuntime, tauriInvoke } from './api';

export interface FileTypeGroupDef {
  id: string;
  label: string;
  description: string;
  extensions: string[];
  defaultUploadToCloud: boolean;
  defaultRegisterAssoc: boolean;
  supportsTwoWayTextSync: boolean;
}

export const FILE_TYPE_GROUPS: FileTypeGroupDef[] = [
  {
    id: 'markdown',
    label: 'Markdown 文档',
    description: '默认仅本地打开（支持预览/分屏/源码与本地保存），可按需开启云端双向同步',
    extensions: ['md', 'markdown'],
    defaultUploadToCloud: false,
    defaultRegisterAssoc: true,
    supportsTwoWayTextSync: true,
  },
  {
    id: 'plain_text',
    label: '纯文本与日志',
    description: '打开后可选择同步至云端（同 Markdown 双向同步）或仅本地编辑',
    extensions: ['txt', 'log', 'csv'],
    defaultUploadToCloud: true,
    defaultRegisterAssoc: true,
    supportsTwoWayTextSync: true,
  },
  {
    id: 'config',
    label: '配置与结构化数据',
    description: 'JSON / XML / YAML / INI / TOML 等配置文件',
    extensions: ['json', 'xml', 'yaml', 'yml', 'ini', 'toml', 'properties', 'conf', 'cfg', 'env'],
    defaultUploadToCloud: false,
    defaultRegisterAssoc: true,
    supportsTwoWayTextSync: true,
  },
  {
    id: 'code_backend',
    label: '后端与系统源码',
    description: 'Java / C# / C++ / C / Python / Rust / Go / SQL / Shell 等',
    extensions: [
      'java',
      'cs',
      'cpp',
      'cc',
      'cxx',
      'c',
      'h',
      'hpp',
      'py',
      'rs',
      'go',
      'rb',
      'php',
      'sql',
      'sh',
      'bash',
      'ps1',
    ],
    defaultUploadToCloud: false,
    defaultRegisterAssoc: true,
    supportsTwoWayTextSync: true,
  },
  {
    id: 'code_web',
    label: '前端与页面模板',
    description: 'CSHTML / HTML / CSS / JS / TS / Vue / Svelte 等',
    extensions: [
      'cshtml',
      'razor',
      'html',
      'htm',
      'css',
      'scss',
      'less',
      'js',
      'mjs',
      'cjs',
      'ts',
      'tsx',
      'jsx',
      'vue',
      'svelte',
    ],
    defaultUploadToCloud: false,
    defaultRegisterAssoc: true,
    supportsTwoWayTextSync: true,
  },
  {
    id: 'word',
    label: 'Word 文档',
    description: '支持在线预览、ONLYOFFICE 编辑、断点续读与划词摘录回链',
    extensions: ['docx', 'doc'],
    defaultUploadToCloud: true,
    defaultRegisterAssoc: true,
    supportsTwoWayTextSync: false,
  },
  {
    id: 'excel',
    label: 'Excel 表格',
    description: '支持多 Sheet 零依赖在线预览与本机 Office 联动回传',
    extensions: ['xlsx', 'xls'],
    defaultUploadToCloud: true,
    defaultRegisterAssoc: true,
    supportsTwoWayTextSync: false,
  },
  {
    id: 'pdf',
    label: 'PDF 文档',
    description: '支持高清阅读、页码断点续读与摘录回链',
    extensions: ['pdf'],
    defaultUploadToCloud: true,
    defaultRegisterAssoc: true,
    supportsTwoWayTextSync: false,
  },
];

export interface FileTypeGroupSetting {
  uploadToCloud: boolean;
  registerAssoc: boolean;
}

export interface YunShuAppSettings {
  defaultMarkdownViewMode: 'edit' | 'split' | 'preview';
  /** 是否开启编辑后自动同步到云端（关闭后仅本地保存，手动点「同步」或 Ctrl+S 触发） */
  autoSyncEnabled: boolean;
  /** 云端自动同步节流间隔（秒）：10 / 30 / 60 / 120 / 300 */
  autoSyncIntervalSec: number;
  /** 离线重连与后台待同步队列巡检间隔（秒）：10 / 15 / 30 / 60 */
  reconnectIntervalSec: number;
  /** 桌面端是否启用本地绑定文件外部修改实时监听（notify） */
  watchLocalFilesEnabled: boolean;
  /** 代码/文本编辑器字号（px）：12 / 13 / 13.5 / 14 / 15 / 16 */
  codeFontSize: number;
  /** 代码编辑器默认自动换行 */
  codeWordWrap: boolean;
  /** 代码编辑器 Tab 缩进空格数：2 / 4 */
  codeTabSize: 2 | 4;
  codeHighlightTheme: 'enhanced' | 'hc' | 'legacy';
  /** 多文档 Tab 栏最大保留数量：10 / 20 / 30 / 50 */
  maxOpenTabs: number;
  /** PDF / Word 打开时是否自动恢复上次阅读进度（断点续读） */
  resumeReadingProgress: boolean;
  nodeSortBy: NodeSortBy;
  nodeSortOrder: NodeSortOrder;
  groupRules: Record<string, FileTypeGroupSetting>;
  /** 按具体扩展名（不含点、小写）独立覆写是否打开后上传云端 */
  extUploadOverrides: Record<string, boolean>;
  /** 按具体扩展名（不含点、小写）独立覆写是否注册系统打开方式 */
  extAssocOverrides: Record<string, boolean>;
  /** 用户自定义允许打开与编辑的文本/代码格式（不含点、小写，如 gitignore / csproj / dockerfile） */
  customExtensions: string[];
  /** 内部迁移标记：是否已将 Markdown 默认策略迁移为本地模式 */
  mdLocalDefaultMigrated?: boolean;
}

export const BLOCKED_CUSTOM_EXTENSIONS = new Set([
  'exe', 'dll', 'msi', 'bat', 'cmd', 'com', 'scr', 'vbs', 'vbe', 'jse',
  'wsf', 'wsh', 'lnk', 'reg', 'sys', 'pif', 'cpl', 'msp',
]);

export function normalizeCustomFormatInput(
  raw: string
): { ok: true; ext: string } | { ok: false; error: string } {
  const clean = raw
    .trim()
    .replace(/^\*+/, '')
    .replace(/^\.+/, '')
    .toLowerCase();
  if (!clean) return { ok: false, error: '请输入文件格式（如 .gitignore 或 csproj）' };
  if (clean.length > 32 || !/^[a-z0-9][a-z0-9_+-]*$/.test(clean)) {
    return { ok: false, error: `格式「${raw.trim()}」仅支持英文字母、数字、下划线、短横线或加号` };
  }
  if (BLOCKED_CUSTOM_EXTENSIONS.has(clean)) {
    return { ok: false, error: `出于安全考虑，不允许关联可执行脚本/程序格式 .${clean}` };
  }
  return { ok: true, ext: clean };
}

export function extractFormatKeyFromFileName(titleOrName: string): string {
  const base = titleOrName.trim().split(/[\/]/).pop()?.trim().toLowerCase() || '';
  if (!base) return '';
  if (base.startsWith('.') && base.indexOf('.', 1) === -1) {
    return base.slice(1);
  }
  const idx = base.lastIndexOf('.');
  if (idx > 0 && idx < base.length - 1) {
    return base.slice(idx + 1);
  }
  return base;
}

const SETTINGS_STORAGE_KEY = 'yunshu_app_settings_v1';
export const APP_SETTINGS_CHANGED_EVENT = 'yunshu-app-settings-changed';

export const TEXT_SYNC_EXT_SET = new Set(
  FILE_TYPE_GROUPS.filter((g) => g.supportsTwoWayTextSync).flatMap((g) => g.extensions)
);

export function buildDefaultSettings(): YunShuAppSettings {
  const groupRules: Record<string, FileTypeGroupSetting> = {};
  for (const g of FILE_TYPE_GROUPS) {
    groupRules[g.id] = {
      uploadToCloud: g.defaultUploadToCloud,
      registerAssoc: g.defaultRegisterAssoc,
    };
  }
  const savedMode = localStorage.getItem('yunshu_md_view_mode');
  const defaultMarkdownViewMode =
    savedMode === 'edit' || savedMode === 'split' || savedMode === 'preview' ? savedMode : 'split';
  return {
    defaultMarkdownViewMode,
    autoSyncEnabled: true,
    autoSyncIntervalSec: 30,
    reconnectIntervalSec: 15,
    watchLocalFilesEnabled: true,
    codeFontSize: 13.5,
    codeWordWrap: true,
    codeTabSize: 2,
    codeHighlightTheme: 'enhanced',
    maxOpenTabs: 20,
    resumeReadingProgress: true,
    nodeSortBy: 'manual',
    nodeSortOrder: 'desc',
    groupRules,
    extUploadOverrides: {},
    extAssocOverrides: {},
    customExtensions: [],
    mdLocalDefaultMigrated: true,
  };
}

export function loadAppSettings(): YunShuAppSettings {
  const defaults = buildDefaultSettings();
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<YunShuAppSettings>;
    const mergedRules: Record<string, FileTypeGroupSetting> = { ...defaults.groupRules };
    if (parsed.groupRules && typeof parsed.groupRules === 'object') {
      for (const g of FILE_TYPE_GROUPS) {
        const cur = parsed.groupRules[g.id];
        if (cur && typeof cur === 'object') {
          mergedRules[g.id] = {
            uploadToCloud: typeof cur.uploadToCloud === 'boolean' ? cur.uploadToCloud : g.defaultUploadToCloud,
            registerAssoc: typeof cur.registerAssoc === 'boolean' ? cur.registerAssoc : g.defaultRegisterAssoc,
          };
        }
      }
    }
    // 一次性迁移：将旧版默认上传云端的 Markdown 策略切换为本地模式（不覆盖用户后续手动覆写）
    if (!parsed.mdLocalDefaultMigrated) {
      mergedRules.markdown = {
        ...mergedRules.markdown,
        uploadToCloud: false,
      };
    }
    const extUploadOverrides: Record<string, boolean> = {};
    if (parsed.extUploadOverrides && typeof parsed.extUploadOverrides === 'object') {
      for (const [k, v] of Object.entries(parsed.extUploadOverrides)) {
        if (typeof v === 'boolean') extUploadOverrides[k.toLowerCase()] = v;
      }
    }
    const extAssocOverrides: Record<string, boolean> = {};
    if (parsed.extAssocOverrides && typeof parsed.extAssocOverrides === 'object') {
      for (const [k, v] of Object.entries(parsed.extAssocOverrides)) {
        if (typeof v === 'boolean') extAssocOverrides[k.toLowerCase()] = v;
      }
    }
    const customExtensions: string[] = [];
    if (Array.isArray(parsed.customExtensions)) {
      for (const item of parsed.customExtensions) {
        if (typeof item !== 'string') continue;
        const norm = normalizeCustomFormatInput(item);
        if (norm.ok && !ALL_SUPPORTED_EXTENSIONS.includes(norm.ext) && !customExtensions.includes(norm.ext)) {
          customExtensions.push(norm.ext);
        }
      }
    }
    const validSyncSec = [10, 30, 60, 120, 300];
    const validReconnSec = [10, 15, 30, 60];
    const validFontSizes = [12, 13, 13.5, 14, 15, 16];
    const validMaxTabs = [10, 20, 30, 50];
    return {
      defaultMarkdownViewMode:
        parsed.defaultMarkdownViewMode === 'edit' ||
        parsed.defaultMarkdownViewMode === 'split' ||
        parsed.defaultMarkdownViewMode === 'preview'
          ? parsed.defaultMarkdownViewMode
          : defaults.defaultMarkdownViewMode,
      autoSyncEnabled: typeof parsed.autoSyncEnabled === 'boolean' ? parsed.autoSyncEnabled : defaults.autoSyncEnabled,
      autoSyncIntervalSec:
        typeof parsed.autoSyncIntervalSec === 'number' && validSyncSec.includes(parsed.autoSyncIntervalSec)
          ? parsed.autoSyncIntervalSec
          : defaults.autoSyncIntervalSec,
      reconnectIntervalSec:
        typeof parsed.reconnectIntervalSec === 'number' && validReconnSec.includes(parsed.reconnectIntervalSec)
          ? parsed.reconnectIntervalSec
          : defaults.reconnectIntervalSec,
      watchLocalFilesEnabled:
        typeof parsed.watchLocalFilesEnabled === 'boolean'
          ? parsed.watchLocalFilesEnabled
          : defaults.watchLocalFilesEnabled,
      codeFontSize:
        typeof parsed.codeFontSize === 'number' && validFontSizes.includes(parsed.codeFontSize)
          ? parsed.codeFontSize
          : defaults.codeFontSize,
      codeWordWrap: typeof parsed.codeWordWrap === 'boolean' ? parsed.codeWordWrap : defaults.codeWordWrap,
      codeTabSize: parsed.codeTabSize === 4 ? 4 : 2,
      codeHighlightTheme:
        parsed.codeHighlightTheme === 'hc' || parsed.codeHighlightTheme === 'legacy'
          ? parsed.codeHighlightTheme
          : 'enhanced',
      maxOpenTabs:
        typeof parsed.maxOpenTabs === 'number' && validMaxTabs.includes(parsed.maxOpenTabs)
          ? parsed.maxOpenTabs
          : defaults.maxOpenTabs,
      resumeReadingProgress:
        typeof parsed.resumeReadingProgress === 'boolean'
          ? parsed.resumeReadingProgress
          : defaults.resumeReadingProgress,
      nodeSortBy:
        parsed.nodeSortBy === 'manual' ||
        parsed.nodeSortBy === 'updatedAt' ||
        parsed.nodeSortBy === 'createdAt' ||
        parsed.nodeSortBy === 'title'
          ? parsed.nodeSortBy
          : defaults.nodeSortBy,
      nodeSortOrder:
        parsed.nodeSortOrder === 'asc' || parsed.nodeSortOrder === 'desc'
          ? parsed.nodeSortOrder
          : defaults.nodeSortOrder,
      groupRules: mergedRules,
      extUploadOverrides,
      extAssocOverrides,
      customExtensions,
      mdLocalDefaultMigrated: true,
    };
  } catch {
    return defaults;
  }
}

export function saveAppSettings(next: YunShuAppSettings): YunShuAppSettings {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    localStorage.setItem('yunshu_md_view_mode', next.defaultMarkdownViewMode);
  } catch {
    /* ignore */
  }
  void syncCustomFormatsToDesktop(next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(APP_SETTINGS_CHANGED_EVENT, { detail: next }));
  }
  return next;
}

export async function syncCustomFormatsToDesktop(settings?: YunShuAppSettings): Promise<void> {
  if (!isTauriRuntime()) return;
  const s = settings ?? loadAppSettings();
  try {
    await tauriInvoke<number>('set_custom_file_formats', { formats: s.customExtensions });
  } catch {
    /* 旧版客户端未包含该命令时静默忽略 */
  }
}

export function isTextSyncExtension(ext: string): boolean {
  const clean = ext.trim().replace(/^\./, '').toLowerCase();
  if (!clean) return false;
  if (TEXT_SYNC_EXT_SET.has(clean)) return true;
  return loadAppSettings().customExtensions.includes(clean);
}

export function isCodeOrPlainTextFileName(titleOrName: string): boolean {
  const ext = extractFormatKeyFromFileName(titleOrName);
  if (!ext) return false;
  return isTextSyncExtension(ext) && ext !== 'md' && ext !== 'markdown';
}

export function findGroupForExt(ext: string): FileTypeGroupDef | null {
  const clean = ext.trim().replace(/^\./, '').toLowerCase();
  return FILE_TYPE_GROUPS.find((g) => g.extensions.includes(clean)) ?? null;
}

/**
 * 判断指定扩展名在通过系统打开方式或拖拽打开时，是否自动上传到云端（并开启本地+云双向同步）
 */
export function shouldUploadExtToCloud(ext: string, settings?: YunShuAppSettings): boolean {
  const s = settings ?? loadAppSettings();
  const clean = ext.trim().replace(/^\./, '').toLowerCase();
  if (typeof s.extUploadOverrides[clean] === 'boolean') {
    return s.extUploadOverrides[clean];
  }
  const group = findGroupForExt(clean);
  if (!group) return false;
  return s.groupRules[group.id]?.uploadToCloud ?? group.defaultUploadToCloud;
}

export const ALL_SUPPORTED_EXTENSIONS: string[] = Array.from(
  new Set(FILE_TYPE_GROUPS.flatMap((g) => g.extensions))
);

export function getAllSupportedExtensions(settings?: YunShuAppSettings): string[] {
  const s = settings ?? loadAppSettings();
  return [...s.customExtensions, ...ALL_SUPPORTED_EXTENSIONS];
}

export function shouldRegisterExtAssoc(ext: string, settings?: YunShuAppSettings): boolean {
  const s = settings ?? loadAppSettings();
  const clean = ext.trim().replace(/^\./, '').toLowerCase();
  if (typeof s.extAssocOverrides?.[clean] === 'boolean') {
    return s.extAssocOverrides[clean];
  }
  if (s.customExtensions.includes(clean)) return true;
  const group = findGroupForExt(clean);
  if (!group) return false;
  return s.groupRules[group.id]?.registerAssoc ?? group.defaultRegisterAssoc;
}

export function getRegisteredAssociationExtensions(settings?: YunShuAppSettings): string[] {
  const s = settings ?? loadAppSettings();
  return getAllSupportedExtensions(s).filter((ext) => shouldRegisterExtAssoc(ext, s));
}
