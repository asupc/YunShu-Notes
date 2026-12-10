import type { Extension } from '@codemirror/state';
import { StreamLanguage, type StringStream } from '@codemirror/language';

const EXACT_FILE_LANG_MAP: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  cmakelists: 'cmake',
  'cmakelists.txt': 'cmake',
  jenkinsfile: 'groovy',
  vagrantfile: 'ruby',
  '.bashrc': 'sh',
  '.zshrc': 'sh',
  '.profile': 'sh',
  '.gitignore': 'gitignore',
  '.dockerignore': 'dockerignore',
  '.npmignore': 'npmignore',
  '.editorconfig': 'editorconfig',
  '.npmrc': 'npmrc',
  '.yarnrc': 'yarnrc',
};

export function extractExt(fileNameOrExt: string): string {
  const trimmed = fileNameOrExt.trim().split(/[\\/]/).pop()?.trim().toLowerCase() || '';
  if (!trimmed) return '';
  if (EXACT_FILE_LANG_MAP[trimmed]) return EXACT_FILE_LANG_MAP[trimmed];
  if (trimmed.startsWith('.') && trimmed.indexOf('.', 1) === -1) return trimmed.slice(1);
  if (!trimmed.includes('.')) return trimmed;
  return trimmed.split('.').pop() || '';
}

const LANG_LABEL_MAP: Record<string, string> = {
  auto: '自动识别',
  md: 'Markdown',
  markdown: 'Markdown',
  txt: 'Plain Text',
  plaintext: 'Plain Text',
  log: 'Log 日志',
  csv: 'CSV',
  json: 'JSON',
  jsonc: 'JSONC',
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
  kt: 'Kotlin',
  kts: 'Kotlin',
  scala: 'Scala',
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
  lua: 'Lua',
  swift: 'Swift',
  nginx: 'Nginx',
  diff: 'Diff / Patch',
  patch: 'Diff / Patch',
  gitignore: 'Git Ignore',
  dockerignore: 'Docker Ignore',
  npmignore: 'NPM Ignore',
  editorconfig: 'EditorConfig',
  npmrc: 'NPM Config',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  cmake: 'CMake',
  csproj: 'C# Project (XML)',
  xaml: 'XAML',
};

export const MANUAL_LANGUAGE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'auto', label: '自动识别' },
  { value: 'ts', label: 'TypeScript' },
  { value: 'tsx', label: 'TSX' },
  { value: 'js', label: 'JavaScript' },
  { value: 'json', label: 'JSON' },
  { value: 'md', label: 'Markdown' },
  { value: 'py', label: 'Python' },
  { value: 'rs', label: 'Rust' },
  { value: 'go', label: 'Go' },
  { value: 'java', label: 'Java' },
  { value: 'cpp', label: 'C / C++' },
  { value: 'cs', label: 'C#' },
  { value: 'sql', label: 'SQL' },
  { value: 'html', label: 'HTML / Vue' },
  { value: 'css', label: 'CSS / SCSS' },
  { value: 'yaml', label: 'YAML' },
  { value: 'toml', label: 'TOML' },
  { value: 'sh', label: 'Shell / Bash' },
  { value: 'dockerfile', label: 'Dockerfile' },
  { value: 'nginx', label: 'Nginx' },
  { value: 'diff', label: 'Diff / Patch' },
  { value: 'log', label: 'Log 日志' },
  { value: 'plaintext', label: 'Plain Text' },
];

export function getLanguageDisplayName(fileNameOrExt: string): string {
  const ext = extractExt(fileNameOrExt);
  return LANG_LABEL_MAP[ext] || (ext ? ext.toUpperCase() : 'Plain Text');
}

const logStreamLanguage = StreamLanguage.define({
  token(stream: StringStream) {
    if (stream.sol() && stream.match(/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/)) {
      return 'meta';
    }
    if (stream.match(/^\[(?:ERROR|FATAL|ERR)\]/i) || stream.match(/^\b(?:ERROR|FATAL)\b/)) {
      return 'invalid';
    }
    if (stream.match(/^\[(?:WARN|WARNING)\]/i) || stream.match(/^\b(?:WARN|WARNING)\b/)) {
      return 'keyword';
    }
    if (stream.match(/^\[(?:INFO)\]/i) || stream.match(/^\bINFO\b/)) {
      return 'atom';
    }
    if (stream.match(/^\[(?:DEBUG|TRACE)\]/i) || stream.match(/^\b(?:DEBUG|TRACE)\b/)) {
      return 'comment';
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"/) || stream.match(/^'(?:[^'\\]|\\.)*'/)) {
      return 'string';
    }
    if (stream.match(/^[A-Za-z]:\\[^\s)\]]+/) || stream.match(/^\/[\w.\-/]+\.[a-z0-9]+/i)) {
      return 'link';
    }
    if (stream.match(/^\d+(?:\.\d+)?(?:ms|s|KB|MB|GB|%)?\b/)) {
      return 'number';
    }
    stream.next();
    return null;
  },
});

/**
 * 按扩展名或手动指定语言动态懒加载 CodeMirror 6 语言高亮扩展
 */
export async function loadCodeMirrorLanguage(fileNameOrExt: string): Promise<Extension[]> {
  const ext = extractExt(fileNameOrExt);
  if (ext === 'plaintext' || ext === 'txt') return [];
  if (ext === 'log') return [logStreamLanguage];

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
      case 'kt':
      case 'kts': {
        const { kotlin } = await import('@codemirror/legacy-modes/mode/clike');
        return [StreamLanguage.define(kotlin)];
      }
      case 'scala': {
        const { scala } = await import('@codemirror/legacy-modes/mode/clike');
        return [StreamLanguage.define(scala)];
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
      case 'jsonc': {
        const { javascript } = await import('@codemirror/lang-javascript');
        return [javascript()];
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
      case 'dockerfile': {
        const { dockerFile } = await import('@codemirror/legacy-modes/mode/dockerfile');
        return [StreamLanguage.define(dockerFile)];
      }
      case 'diff':
      case 'patch': {
        const { diff } = await import('@codemirror/legacy-modes/mode/diff');
        return [StreamLanguage.define(diff)];
      }
      case 'nginx': {
        const { nginx } = await import('@codemirror/legacy-modes/mode/nginx');
        return [StreamLanguage.define(nginx)];
      }
      case 'lua': {
        const { lua } = await import('@codemirror/legacy-modes/mode/lua');
        return [StreamLanguage.define(lua)];
      }
      case 'swift': {
        const { swift } = await import('@codemirror/legacy-modes/mode/swift');
        return [StreamLanguage.define(swift)];
      }
      case 'cmake': {
        const { cmake } = await import('@codemirror/legacy-modes/mode/cmake');
        return [StreamLanguage.define(cmake)];
      }
      case 'sh':
      case 'bash':
      case 'gitignore':
      case 'dockerignore':
      case 'npmignore':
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
