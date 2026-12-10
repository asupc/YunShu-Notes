import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

const THEME_LIGHT = 'github-light';
const THEME_DARK = 'one-dark-pro';

let highlighterPromise: Promise<HighlighterCore> | null = null;
const loadedLangs = new Set<string>();
const htmlCache = new Map<string, string>();

const LANG_ALIAS: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  py: 'python',
  rs: 'rust',
  rb: 'ruby',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  cs: 'csharp',
  'c#': 'csharp',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  h: 'c',
  md: 'markdown',
  ps1: 'powershell',
  dockerfile: 'dockerfile',
  docker: 'dockerfile',
  nginx: 'nginx',
  diff: 'diff',
  patch: 'diff',
  jsonc: 'jsonc',
  json5: 'json',
  txt: 'text',
  plaintext: 'text',
};

const LANG_LOADERS: Record<string, () => Promise<any>> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsonc: () => import('shiki/langs/jsonc.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  less: () => import('shiki/langs/less.mjs'),
  vue: () => import('shiki/langs/vue.mjs'),
  svelte: () => import('shiki/langs/svelte.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  lua: () => import('shiki/langs/lua.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  dockerfile: () => import('shiki/langs/dockerfile.mjs'),
  nginx: () => import('shiki/langs/nginx.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
};

function normalizeLang(rawLang: string): string {
  const clean = (rawLang || '').trim().toLowerCase();
  if (!clean) return 'text';
  return LANG_ALIAS[clean] || clean;
}

function fastHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function parseHighlightLinesSpec(info: string): Set<number> {
  const result = new Set<number>();
  if (!info) return result;
  const match = info.match(/\{([^}]+)\}/);
  if (!match) return result;
  for (const part of match[1].split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.includes('-')) {
      const [aStr, bStr] = trimmed.split('-');
      const a = Number.parseInt(aStr.trim(), 10);
      const b = Number.parseInt(bStr.trim(), 10);
      if (Number.isFinite(a) && Number.isFinite(b)) {
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        for (let i = lo; i <= hi; i += 1) result.add(i);
      }
    } else {
      const n = Number.parseInt(trimmed, 10);
      if (Number.isFinite(n)) result.add(n);
    }
  }
  return result;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildCacheKey(code: string, lang: string, theme: 'light' | 'dark', info: string): string {
  return `${theme}|${normalizeLang(lang)}|${info.trim()}|${code.length}|${fastHash(code)}`;
}

export function getCachedShikiCodeLines(
  code: string,
  lang: string,
  theme: 'light' | 'dark',
  info = ''
): string | null {
  return htmlCache.get(buildCacheKey(code, lang, theme, info)) ?? null;
}

async function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = (async () => {
      const [lightTheme, darkTheme] = await Promise.all([
        import('shiki/themes/github-light.mjs'),
        import('shiki/themes/one-dark-pro.mjs'),
      ]);
      return createHighlighterCore({
        themes: [lightTheme.default, darkTheme.default],
        langs: [],
        engine: createJavaScriptRegexEngine(),
      });
    })();
  }
  return highlighterPromise;
}

function formatShikiOutput(
  rawShikiHtml: string,
  focusLines: Set<number>
): string {
  // Extract inner lines from shiki <pre><code>...</code></pre>
  const doc = new DOMParser().parseFromString(rawShikiHtml, 'text/html');
  const lineSpans = Array.from(doc.querySelectorAll('code > .line'));
  if (lineSpans.length === 0) {
    return '';
  }
  return lineSpans
    .map((span, idx) => {
      const ln = idx + 1;
      const focusCls = focusLines.has(ln) ? ' md-code-line-focus' : '';
      return `<div class="md-code-line${focusCls}"><span class="md-code-ln">${ln}</span><span class="md-code-txt">${span.innerHTML || ' '}</span></div>`;
    })
    .join('');
}

function formatPlainLines(code: string, focusLines: Set<number>): string {
  return code
    .split('\n')
    .map((line, idx) => {
      const ln = idx + 1;
      const focusCls = focusLines.has(ln) ? ' md-code-line-focus' : '';
      return `<div class="md-code-line${focusCls}"><span class="md-code-ln">${ln}</span><span class="md-code-txt">${escapeHtml(line) || ' '}</span></div>`;
    })
    .join('');
}

/**
 * 使用 Shiki (VS Code TextMate 语法引擎) 异步高亮代码块并写入缓存
 */
export async function highlightCodeBlockWithShiki(
  code: string,
  rawLang: string,
  theme: 'light' | 'dark',
  info = ''
): Promise<string> {
  const key = buildCacheKey(code, rawLang, theme, info);
  const cached = htmlCache.get(key);
  if (cached) return cached;

  const focusLines = parseHighlightLinesSpec(info);
  const lang = normalizeLang(rawLang);
  const loader = LANG_LOADERS[lang];

  if (!loader || lang === 'text' || code.length > 200_000) {
    const plainHtml = formatPlainLines(code, focusLines);
    htmlCache.set(key, plainHtml);
    return plainHtml;
  }

  try {
    const highlighter = await getHighlighter();
    if (!loadedLangs.has(lang)) {
      const langMod = await loader();
      await highlighter.loadLanguage(langMod.default);
      loadedLangs.add(lang);
    }
    const themeName = theme === 'dark' ? THEME_DARK : THEME_LIGHT;
    const rawHtml = highlighter.codeToHtml(code, {
      lang,
      theme: themeName,
    });
    const formatted = formatShikiOutput(rawHtml, focusLines) || formatPlainLines(code, focusLines);
    if (htmlCache.size > 400) {
      const firstKey = htmlCache.keys().next().value;
      if (firstKey) htmlCache.delete(firstKey);
    }
    htmlCache.set(key, formatted);
    return formatted;
  } catch {
    const plainHtml = formatPlainLines(code, focusLines);
    htmlCache.set(key, plainHtml);
    return plainHtml;
  }
}
