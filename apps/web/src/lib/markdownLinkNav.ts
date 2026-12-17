import { isTauriRuntime } from './api';
import { openLocalWorkspaceFileFromDisk } from './localFileOpen';
import { useAppStore } from '../store/useAppStore';

function safeDecodeUri(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

function stripFragmentAndQuery(raw: string): string {
  const hashIdx = raw.indexOf('#');
  const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const queryIdx = withoutHash.indexOf('?');
  return queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
}

/**
 * 判断链接是否为指向本地/相对文档的引用链接（排除页内锚点、外链、mailto、yunshu:// 等）
 */
export function isReferencedDocHref(rawHref: string | null | undefined): boolean {
  const trimmed = (rawHref ?? '').trim().replace(/^<|>$/g, '');
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return false;
  if (/^(https?:|mailto:|tel:|yunshu:|javascript:|vbscript:|data:)/i.test(trimmed)) {
    return false;
  }
  return true;
}

function normalizePathSegments(parts: string[], isAbsolutePosix: boolean, drivePrefix: string): string[] {
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbsolutePosix && !drivePrefix) {
        stack.push('..');
      }
      continue;
    }
    stack.push(part);
  }
  return stack;
}

/**
 * 将 Markdown 中的相对路径、file:/// URI 或绝对路径解析为标准化本地磁盘路径
 */
export function resolveLocalLinkPath(rawHref: string, baseLocalPath?: string | null): string | null {
  const cleaned = rawHref.trim().replace(/^<|>$/g, '');
  if (!cleaned || cleaned.startsWith('#')) return null;
  if (/^(https?:|mailto:|tel:|yunshu:|javascript:|vbscript:|data:)/i.test(cleaned)) {
    return null;
  }

  const targetPart = safeDecodeUri(stripFragmentAndQuery(cleaned).trim());
  if (!targetPart) return null;

  const preferBackslash = Boolean(
    baseLocalPath?.includes('\\') ||
      /^[a-zA-Z]:\\/.test(targetPart) ||
      (typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent))
  );
  const sep = preferBackslash ? '\\' : '/';

  // 1. file:// URI（如 file:///D:/kyber/ymtc/tms/docs/xxx.md）
  if (/^file:\/\//i.test(targetPart)) {
    let rest = targetPart.replace(/^file:\/\//i, '');
    if (/^localhost\//i.test(rest)) {
      rest = rest.slice('localhost'.length);
    }
    // Windows 盘符：/D:/path -> D:/path
    if (/^\/[a-zA-Z]:[\\/]/.test(rest)) {
      rest = rest.slice(1);
    }
    const driveMatch = rest.match(/^([a-zA-Z]:)[\\/](.*)$/);
    if (driveMatch) {
      const drive = driveMatch[1];
      const segments = normalizePathSegments(driveMatch[2].split(/[\\/]+/), false, drive);
      return `${drive}${sep}${segments.join(sep)}`;
    }
    const isAbs = rest.startsWith('/');
    const segments = normalizePathSegments(rest.split(/[\\/]+/), isAbs, '');
    return isAbs ? `/${segments.join('/')}` : segments.join(sep);
  }

  // 2. Windows UNC / SMB 绝对路径（\\server\share\...）
  const uncAbs = targetPart.match(/^\\\\([^\\/]+)[\\/]([^\\/]+)(?:[\\/](.*))?$/);
  if (uncAbs) {
    const uncRoot = `\\\\${uncAbs[1]}\\${uncAbs[2]}`;
    const segments = normalizePathSegments((uncAbs[3] ?? '').split(/[\\/]+/), false, uncRoot);
    return segments.length > 0 ? `${uncRoot}\\${segments.join('\\')}` : uncRoot;
  }

  // 3. Windows 盘符绝对路径（D:\... 或 D:/...）
  const winAbs = targetPart.match(/^([a-zA-Z]:)[\\/](.*)$/);
  if (winAbs) {
    const drive = winAbs[1];
    const segments = normalizePathSegments(winAbs[2].split(/[\\/]+/), false, drive);
    return `${drive}${sep}${segments.join(sep)}`;
  }

  // 4. POSIX 绝对路径（/Users/...）
  if (targetPart.startsWith('/')) {
    const segments = normalizePathSegments(targetPart.split(/[\\/]+/), true, '');
    return `/${segments.join('/')}`;
  }

  // 5. 相对路径：基于当前文档的本地目录解析
  if (!baseLocalPath) return null;
  const normalizedBase = baseLocalPath.trim();
  const lastSlashIdx = Math.max(normalizedBase.lastIndexOf('/'), normalizedBase.lastIndexOf('\\'));
  if (lastSlashIdx < 0) return null;
  const baseDir = normalizedBase.slice(0, lastSlashIdx);

  const baseUncMatch = baseDir.match(/^\\\\([^\\/]+)[\\/]([^\\/]+)(?:[\\/](.*))?$/);
  if (baseUncMatch) {
    const uncRoot = `\\\\${baseUncMatch[1]}\\${baseUncMatch[2]}`;
    const baseParts = (baseUncMatch[3] ?? '').split(/[\\/]+/).filter(Boolean);
    const relParts = targetPart.split(/[\\/]+/);
    const merged = normalizePathSegments([...baseParts, ...relParts], false, uncRoot);
    return merged.length > 0 ? `${uncRoot}\\${merged.join('\\')}` : uncRoot;
  }

  const baseDriveMatch = baseDir.match(/^([a-zA-Z]:)(?:[\\/](.*))?$/);
  if (baseDriveMatch) {
    const drive = baseDriveMatch[1];
    const baseParts = (baseDriveMatch[2] ?? '').split(/[\\/]+/).filter(Boolean);
    const relParts = targetPart.split(/[\\/]+/);
    const merged = normalizePathSegments([...baseParts, ...relParts], false, drive);
    return `${drive}${sep}${merged.join(sep)}`;
  }

  const isPosixBase = baseDir.startsWith('/');
  const baseParts = baseDir.split(/[\\/]+/).filter(Boolean);
  const relParts = targetPart.split(/[\\/]+/);
  const merged = normalizePathSegments([...baseParts, ...relParts], isPosixBase, '');
  return isPosixBase ? `/${merged.join('/')}` : merged.join(sep);
}

/**
 * 从 Markdown 源码的某一行及光标列位置提取链接目标（支持 [text](href)、[[wikilink]]、file:///...）
 */
export function extractMarkdownLinkAtColumn(lineText: string, col: number): string | null {
  if (!lineText || col < 0) return null;

  // 1. 标准 Markdown 链接 [label](target "optional title")
  const mdLinkRe = /!?\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = mdLinkRe.exec(lineText)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (col >= start && col <= end) {
      if (m[0].startsWith('![')) return null; // 图片语法不按文档跳转
      return m[1].replace(/^<|>$/g, '').trim();
    }
  }

  // 2. 双链 [[目标文档]]
  const wikiRe = /\[\[([^[\]|#]+)(?:#[^[\]|]*)?(?:\|[^[\]]*)?\]\]/g;
  while ((m = wikiRe.exec(lineText)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (col >= start && col <= end) {
      return `${m[1].trim()}.md`;
    }
  }

  // 3. 裸 file:/// 链接
  const fileUriRe = /file:\/\/\/[^\s)"'<>]+/gi;
  while ((m = fileUriRe.exec(lineText)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (col >= start && col <= end) {
      return m[0].trim();
    }
  }

  return null;
}

/**
 * 打开 Markdown 中引用的本地文档或云端同标题笔记（供 Ctrl + 左键调用）
 */
export async function openReferencedMarkdownLink(
  rawHref: string,
  baseLocalPath?: string | null
): Promise<boolean> {
  const cleaned = rawHref.trim().replace(/^<|>$/g, '');
  if (!cleaned || cleaned.startsWith('#')) return false;

  if (/^https?:\/\//i.test(cleaned)) {
    window.open(cleaned, '_blank', 'noopener,noreferrer');
    return true;
  }

  if (!isReferencedDocHref(cleaned)) return false;

  const store = useAppStore.getState();

  // 优先：桌面端解析本地磁盘路径并直接在新 Tab 打开
  if (isTauriRuntime()) {
    const resolvedPath = resolveLocalLinkPath(cleaned, baseLocalPath);
    if (resolvedPath) {
      await openLocalWorkspaceFileFromDisk(resolvedPath, { registerInRecent: false });
      return true;
    }
  }

  // 回退：在云端笔记树中按文件名/标题匹配同名 Markdown 笔记
  const targetPart = safeDecodeUri(stripFragmentAndQuery(cleaned).trim());
  const fileName = targetPart.split(/[\\/]/).pop() || targetPart;
  const stem = fileName.replace(/\.(md|markdown)$/i, '').trim().toLowerCase();
  const fullLower = fileName.trim().toLowerCase();

  if (stem) {
    const matched = store.nodes.find((n) => {
      if (n.nodeType === 'folder') return false;
      const t = n.title.trim().toLowerCase();
      return t === stem || t === fullLower || t.replace(/\.(md|markdown)$/i, '') === stem;
    });
    if (matched) {
      store.selectNode(matched.id, { recordRecent: true });
      store.showTip(`已打开引用文档「${matched.title}」`);
      return true;
    }
  }

  if (!isTauriRuntime()) {
    store.showTip(`未在当前知识库找到引用文档「${fileName}」（本地相对路径仅支持桌面端打开）`, 'error');
  } else {
    store.showTip(`无法解析引用文档路径「${fileName}」（当前文档未关联本地路径且云端无同名笔记）`, 'error');
  }
  return false;
}
