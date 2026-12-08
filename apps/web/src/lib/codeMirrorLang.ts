import type { Extension } from '@codemirror/state';
import { StreamLanguage } from '@codemirror/language';

export function extractExt(fileNameOrExt: string): string {
  const trimmed = fileNameOrExt.trim().split(/[\\/]/).pop()?.trim().toLowerCase() || '';
  if (!trimmed) return '';
  if (trimmed.startsWith('.') && trimmed.indexOf('.', 1) === -1) return trimmed.slice(1);
  if (!trimmed.includes('.')) return trimmed;
  return trimmed.split('.').pop() || '';
}

const LANG_LABEL_MAP: Record<string, string> = {
  md: 'Markdown',
  markdown: 'Markdown',
  txt: 'Plain Text',
  log: 'Log',
  csv: 'CSV',
  json: 'JSON',
  xml: 'XML',
  yaml: 'YAML',
  yml: 'YAML',
  ini: 'INI',
  toml: 'TOML',
  properties: 'Properties',
  conf: 'Config',
  cfg: 'Config',
  env: 'ENV',
  java: 'Java',
  cs: 'C#',
  cpp: 'C++',
  cc: 'C++',
  cxx: 'C++',
  hpp: 'C++ Header',
  c: 'C',
  h: 'C Header',
  cshtml: 'CSHTML (Razor)',
  razor: 'Razor',
  html: 'HTML',
  htm: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'LESS',
  js: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  jsx: 'JSX',
  ts: 'TypeScript',
  tsx: 'TSX',
  vue: 'Vue',
  svelte: 'Svelte',
  py: 'Python',
  rs: 'Rust',
  go: 'Go',
  rb: 'Ruby',
  php: 'PHP',
  sql: 'SQL',
  sh: 'Shell',
  bash: 'Bash',
  bat: 'Batch',
  cmd: 'Batch',
  ps1: 'PowerShell',
  gitignore: 'Git Ignore',
  dockerignore: 'Docker Ignore',
  npmignore: 'NPM Ignore',
  editorconfig: 'EditorConfig',
  npmrc: 'NPM Config',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  csproj: 'C# Project (XML)',
  xaml: 'XAML',
};

export function getLanguageDisplayName(fileNameOrExt: string): string {
  const ext = extractExt(fileNameOrExt);
  return LANG_LABEL_MAP[ext] || (ext ? ext.toUpperCase() : 'Plain Text');
}

/**
 * 按扩展名动态懒加载 CodeMirror 6 语言高亮扩展（Vite 自动按语言拆包，不拖慢首屏）
 */
export async function loadCodeMirrorLanguage(fileNameOrExt: string): Promise<Extension[]> {
  const ext = extractExt(fileNameOrExt);
  try {
    switch (ext) {
      case 'java': {
        const { java } = await import('@codemirror/lang-java');
        return [java()];
      }
      case 'c':
      case 'h':
      case 'cpp':
      case 'cc':
      case 'cxx':
      case 'hpp': {
        const { cpp } = await import('@codemirror/lang-cpp');
        return [cpp()];
      }
      case 'cs': {
        const { csharp } = await import('@codemirror/legacy-modes/mode/clike');
        return [StreamLanguage.define(csharp)];
      }
      case 'cshtml':
      case 'razor':
      case 'html':
      case 'htm':
      case 'vue':
      case 'svelte': {
        const { html } = await import('@codemirror/lang-html');
        return [html()];
      }
      case 'css':
      case 'scss':
      case 'less': {
        const { css } = await import('@codemirror/lang-css');
        return [css()];
      }
      case 'js':
      case 'mjs':
      case 'cjs': {
        const { javascript } = await import('@codemirror/lang-javascript');
        return [javascript()];
      }
      case 'jsx': {
        const { javascript } = await import('@codemirror/lang-javascript');
        return [javascript({ jsx: true })];
      }
      case 'ts': {
        const { javascript } = await import('@codemirror/lang-javascript');
        return [javascript({ typescript: true })];
      }
      case 'tsx': {
        const { javascript } = await import('@codemirror/lang-javascript');
        return [javascript({ jsx: true, typescript: true })];
      }
      case 'json': {
        const { json } = await import('@codemirror/lang-json');
        return [json()];
      }
      case 'xml':
      case 'csproj':
      case 'vbproj':
      case 'fsproj':
      case 'props':
      case 'targets':
      case 'xaml':
      case 'svg':
      case 'plist': {
        const { xml } = await import('@codemirror/lang-xml');
        return [xml()];
      }
      case 'yaml':
      case 'yml': {
        const { yaml } = await import('@codemirror/lang-yaml');
        return [yaml()];
      }
      case 'sql': {
        const { sql } = await import('@codemirror/lang-sql');
        return [sql()];
      }
      case 'py': {
        const { python } = await import('@codemirror/lang-python');
        return [python()];
      }
      case 'rs': {
        const { rust } = await import('@codemirror/lang-rust');
        return [rust()];
      }
      case 'go': {
        const { go } = await import('@codemirror/lang-go');
        return [go()];
      }
      case 'php': {
        const { php } = await import('@codemirror/lang-php');
        return [php()];
      }
      case 'md':
      case 'markdown': {
        const { markdown } = await import('@codemirror/lang-markdown');
        return [markdown()];
      }
      case 'sh':
      case 'bash':
      case 'gitignore':
      case 'dockerignore':
      case 'npmignore':
      case 'dockerfile':
      case 'makefile': {
        const { shell } = await import('@codemirror/legacy-modes/mode/shell');
        return [StreamLanguage.define(shell)];
      }
      case 'ps1': {
        const { powerShell } = await import('@codemirror/legacy-modes/mode/powershell');
        return [StreamLanguage.define(powerShell)];
      }
      case 'ini':
      case 'properties':
      case 'conf':
      case 'cfg':
      case 'env':
      case 'editorconfig':
      case 'npmrc':
      case 'yarnrc': {
        const { properties } = await import('@codemirror/legacy-modes/mode/properties');
        return [StreamLanguage.define(properties)];
      }
      case 'toml': {
        const { toml } = await import('@codemirror/legacy-modes/mode/toml');
        return [StreamLanguage.define(toml)];
      }
      case 'rb': {
        const { ruby } = await import('@codemirror/legacy-modes/mode/ruby');
        return [StreamLanguage.define(ruby)];
      }
      default:
        return [];
    }
  } catch {
    return [];
  }
}
