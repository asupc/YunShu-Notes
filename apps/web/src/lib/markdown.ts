import katex from 'katex';
import { Marked, type Tokens } from 'marked';

/**
 * GFM Markdown ↔ HTML 双向转换器
 * - 导入：使用 marked 完整支持 GFM 表格（含行内格式）、H1-H6、引用块、分割线、
 *   有序/无序/嵌套/任务列表、行内加粗/斜体/删除线/代码/链接/图片、围栏代码块语言标识（含 mermaid）
 * - 导出：将 Tiptap HTML 无损还原为标准 GFM Markdown（保留行内格式与 mermaid 块）
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHref(href: string | null | undefined): string {
  const raw = (href ?? '').trim();
  if (!raw) return '';
  if (raw.startsWith('#') || raw.startsWith('/') || raw.startsWith('./') || raw.startsWith('../')) {
    return raw;
  }
  if (/^(https?:|mailto:|yunshu:)/i.test(raw)) {
    return raw;
  }
  return '';
}

function sanitizeImageSrc(src: string | null | undefined): string {
  const raw = (src ?? '').trim();
  if (!raw) return '';
  if (raw.startsWith('/') || raw.startsWith('./') || raw.startsWith('../')) {
    return raw;
  }
  if (/^(https?:|data:image\/(png|jpeg|jpg|gif|webp|bmp|svg\+xml);base64,)/i.test(raw)) {
    return raw;
  }
  // 允许本地相对路径图片（如 images/demo.png），但拦截 javascript: 等协议
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    return raw;
  }
  return '';
}

/** 生成与 GitHub / 常见 Markdown 目录一致的标题锚点 slug */
export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[`*_~[\]()（）【】「」《》.,，。:：;；!！?？/\\|'"“”‘’&+]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export interface MarkdownHeadingItem {
  index: number;
  level: number;
  text: string;
  slug: string;
  line: number;
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\s+#+\s*$/, '')
    .trim();
}

/** 解析 Markdown 文档中的标题大纲（自动跳过围栏代码块中的 # 注释） */
export function extractMarkdownOutline(md: string): MarkdownHeadingItem[] {
  const lines = md.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const items: MarkdownHeadingItem[] = [];
  let inFence: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = marker;
      } else if (inFence === marker) {
        inFence = null;
      }
      continue;
    }
    if (inFence) continue;

    const hMatch = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
    if (!hMatch) continue;
    const level = hMatch[1].length;
    const text = stripInlineMarkdown(hMatch[2]);
    if (!text) continue;

    items.push({
      index: items.length,
      level,
      text,
      slug: slugifyHeading(text),
      line: i,
    });
  }
  return items;
}

function createMarkdownParser(): Marked {
  const instance = new Marked({
    gfm: true,
    breaks: false,
  });

  instance.use({
    renderer: {
      heading(this, token: Tokens.Heading) {
        const level = Math.min(6, Math.max(1, token.depth));
        const inner = this.parser.parseInline(token.tokens);
        return `<h${level}>${inner}</h${level}>`;
      },

      code(this, token: Tokens.Code) {
        const lang = (token.lang ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
        const safeLang = lang.replace(/[^a-z0-9_+-]/g, '');
        const classAttr = safeLang ? ` class="language-${safeLang}"` : '';
        return `<pre><code${classAttr}>${escapeHtml(token.text)}</code></pre>`;
      },

      codespan(this, token: Tokens.Codespan) {
        return `<code>${escapeHtml(token.text)}</code>`;
      },

      blockquote(this, token: Tokens.Blockquote) {
        const body = this.parser.parse(token.tokens);
        return `<blockquote>${body}</blockquote>`;
      },

      hr() {
        return '<hr />';
      },

      list(this, token: Tokens.List) {
        const isTaskList = token.items.some((item) => item.task);
        if (isTaskList) {
          const itemsHtml = token.items
            .map((item) => {
              const checked = item.checked ? 'true' : 'false';
              const body = this.parser.parse(item.tokens);
              const wrapped = /^\s*<(p|ul|ol|blockquote|pre|h[1-6]|table)/i.test(body) ? body : `<p>${body}</p>`;
              return `<li data-type="taskItem" data-checked="${checked}"><label><input type="checkbox"${
                item.checked ? ' checked="checked"' : ''
              }><span></span></label><div>${wrapped}</div></li>`;
            })
            .join('');
          return `<ul data-type="taskList">${itemsHtml}</ul>`;
        }
        const tag = token.ordered ? 'ol' : 'ul';
        const startAttr = token.ordered && token.start && token.start !== 1 ? ` start="${token.start}"` : '';
        const itemsHtml = token.items
          .map((item) => {
            const body = this.parser.parse(item.tokens);
            const wrapped = /^\s*<(p|ul|ol|blockquote|pre|h[1-6]|table)/i.test(body) ? body : `<p>${body}</p>`;
            return `<li>${wrapped}</li>`;
          })
          .join('');
        return `<${tag}${startAttr}>${itemsHtml}</${tag}>`;
      },

      table(this, token: Tokens.Table) {
        const headerCells = token.header
          .map((cell) => {
            const alignAttr = cell.align ? ` style="text-align:${cell.align}"` : '';
            const inner = this.parser.parseInline(cell.tokens);
            return `<th${alignAttr}><p>${inner}</p></th>`;
          })
          .join('');
        const bodyRows = token.rows
          .map((row) => {
            const cells = row
              .map((cell, idx) => {
                const align = token.align[idx];
                const alignAttr = align ? ` style="text-align:${align}"` : '';
                const inner = this.parser.parseInline(cell.tokens);
                return `<td${alignAttr}><p>${inner}</p></td>`;
              })
              .join('');
            return `<tr>${cells}</tr>`;
          })
          .join('');
        return `<table><tbody><tr>${headerCells}</tr>${bodyRows}</tbody></table>`;
      },

      link(this, token: Tokens.Link) {
        const safe = sanitizeHref(token.href);
        const inner = this.parser.parseInline(token.tokens);
        if (!safe) return inner;
        const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        return `<a href="${escapeHtml(safe)}"${titleAttr}>${inner}</a>`;
      },

      image(this, token: Tokens.Image) {
        const safe = sanitizeImageSrc(token.href);
        if (!safe) return escapeHtml(token.text || '');
        const alt = escapeHtml(token.text || '');
        const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        return `<img src="${escapeHtml(safe)}" alt="${alt}"${titleAttr} />`;
      },

      html(this, token: Tokens.HTML | Tokens.Tag) {
        const trimmed = token.text.trim();
        if (/^<br\s*\/?>$/i.test(trimmed)) return '<br />';
        // 其余原始 HTML 一律转义，防止注入不安全脚本或破坏 Tiptap 节点结构
        return `<p>${escapeHtml(trimmed)}</p>`;
      },
    },
  });

  return instance;
}

const markdownParser = createMarkdownParser();


function renderMathAndWikilinks(html: string): string {
  // 暂存 <pre>...</pre> 与 <code>...</code> 避免破坏代码块里的 $ 或 [[...]]
  const preserved: string[] = [];
  let work = html.replace(/<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>/gi, (m) => {
    const token = `@@YUNSHU_CODE_${preserved.length}@@`;
    preserved.push(m);
    return token;
  });

  // 块级公式 $$...$$
  work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) => {
    try {
      return `<div class="yunshu-math-block overflow-x-auto my-2">${katex.renderToString(expr.trim(), {
        displayMode: true,
        throwOnError: false,
      })}</div>`;
    } catch {
      return _m;
    }
  });

  // 行内公式 $...$（排除货币如 $10 或含换行的片段）
  work = work.replace(/(^|[^\\$])\$([^\s$][^$\n]*?[^\s$]|[^\s$])\$/g, (m, pre: string, expr: string) => {
    if (/^\d+(\.\d+)?$/.test(expr.trim())) return m;
    try {
      return `${pre}${katex.renderToString(expr.trim(), {
        displayMode: false,
        throwOnError: false,
      })}`;
    } catch {
      return m;
    }
  });

  // 双向链接 [[文档名]]
  work = work.replace(/\[\[([^\]\n<>]{1,120})\]\]/g, (_m, rawTarget: string) => {
    const target = rawTarget.trim();
    if (!target) return _m;
    const encoded = encodeURIComponent(target);
    return `<a href="yunshu://wikilink/${encoded}" data-wikilink="${escapeHtml(target)}" class="yunshu-wikilink text-blue-600 dark:text-blue-400 underline decoration-blue-400/50 hover:decoration-blue-600 cursor-pointer font-medium">[[${escapeHtml(target)}]]</a>`;
  });

  work = work.replace(/@@YUNSHU_CODE_(\d+)@@/g, (_m, i: string) => preserved[Number(i)] ?? '');
  return work;
}

export function markdownToHtml(md: string): string {
  const normalized = md.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rendered = markdownParser.parse(normalized);
  return renderMathAndWikilinks(typeof rendered === 'string' ? rendered : '');
}

function serializeInline(node: ChildNode): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? '';
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  const children = Array.from(el.childNodes).map(serializeInline).join('');

  switch (tag) {
    case 'strong':
    case 'b':
      return children.trim() ? `**${children}**` : '';
    case 'em':
    case 'i':
      return children.trim() ? `*${children}*` : '';
    case 's':
    case 'del':
    case 'strike':
      return children.trim() ? `~~${children}~~` : '';
    case 'code': {
      const content = el.textContent ?? '';
      return content.includes('`') ? `\`\` ${content} \`\`` : `\`${content}\``;
    }
    case 'a': {
      const href = el.getAttribute('href') ?? '';
      return href ? `[${children || href}](${href})` : children;
    }
    case 'img': {
      const src = el.getAttribute('src') ?? '';
      const alt = el.getAttribute('alt') ?? '图片';
      return src ? `![${alt}](${src})` : '';
    }
    case 'br':
      return '  \n';
    default:
      return children;
  }
}

export function htmlToMarkdown(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const lines: string[] = [];

  const walkList = (listEl: HTMLElement, depth: number) => {
    const isOrdered = listEl.tagName.toLowerCase() === 'ol';
    const indent = '  '.repeat(depth);
    let idx = Number.parseInt(listEl.getAttribute('start') || '1', 10);
    if (!Number.isFinite(idx)) idx = 1;

    Array.from(listEl.children).forEach((child) => {
      if (child.tagName.toLowerCase() !== 'li') return;
      const li = child as HTMLElement;
      const checked = li.getAttribute('data-checked');
      const prefix =
        checked === 'true'
          ? `${indent}- [x] `
          : checked === 'false'
          ? `${indent}- [ ] `
          : isOrdered
          ? `${indent}${idx}. `
          : `${indent}- `;
      idx += 1;

      const subLists: HTMLElement[] = [];
      const textParts: string[] = [];

      const collect = (container: HTMLElement) => {
        Array.from(container.childNodes).forEach((c) => {
          if (c.nodeType === Node.ELEMENT_NODE) {
            const cEl = c as HTMLElement;
            const cTag = cEl.tagName.toLowerCase();
            if (cTag === 'ul' || cTag === 'ol') {
              subLists.push(cEl);
              return;
            }
            if (cTag === 'label' && li.getAttribute('data-type') === 'taskItem') {
              return;
            }
            if (cTag === 'div' && li.getAttribute('data-type') === 'taskItem') {
              collect(cEl);
              return;
            }
            if (cTag === 'p') {
              const t = serializeInline(cEl).trim();
              if (t) textParts.push(t);
              return;
            }
          }
          const t = serializeInline(c).trim();
          if (t) textParts.push(t);
        });
      };

      collect(li);
      lines.push(`${prefix}${textParts.join(' ')}`);
      subLists.forEach((sub) => walkList(sub, depth + 1));
    });
  };

  const walk = (node: ChildNode) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.textContent?.trim();
      if (t) lines.push(t, '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag.slice(1));
      lines.push(`${'#'.repeat(level)} ${serializeInline(el).trim()}`, '');
    } else if (tag === 'hr') {
      lines.push('---', '');
    } else if (tag === 'blockquote') {
      const innerMd = htmlToMarkdown(el.innerHTML);
      const quoted = innerMd
        .split('\n')
        .map((l) => (l ? `> ${l}` : '>'))
        .join('\n');
      lines.push(quoted, '');
    } else if (tag === 'pre') {
      const codeEl = el.querySelector('code');
      const className = codeEl?.getAttribute('class') ?? '';
      const langMatch = className.match(/language-([a-z0-9_+-]+)/i);
      const lang = langMatch ? langMatch[1] : '';
      const rawCode = (codeEl?.textContent ?? el.textContent ?? '').replace(/\n$/, '');
      lines.push(`\`\`\`${lang}`, rawCode, '```', '');
    } else if (tag === 'ul' || tag === 'ol') {
      walkList(el, 0);
      lines.push('');
    } else if (tag === 'table') {
      const rows = Array.from(el.querySelectorAll('tr'));
      if (rows.length > 0) {
        rows.forEach((tr, rowIdx) => {
          const cells = Array.from(tr.querySelectorAll('th, td')).map((c) => {
            const p = c.querySelector('p');
            const raw = serializeInline(p ?? c);
            return raw.replace(/\s*\n\s*/g, '<br>').replace(/\|/g, '\\|').trim();
          });
          lines.push(`| ${cells.join(' | ')} |`);
          if (rowIdx === 0) {
            lines.push(`| ${cells.map(() => '---').join(' | ')} |`);
          }
        });
        lines.push('');
      }
    } else if (tag === 'img') {
      const src = el.getAttribute('src') ?? '';
      const alt = el.getAttribute('alt') ?? '图片';
      if (src) lines.push(`![${alt}](${src})`, '');
    } else if (tag === 'p') {
      const t = serializeInline(el).trim();
      if (t) lines.push(t, '');
    } else {
      Array.from(el.childNodes).forEach(walk);
    }
  };

  Array.from(doc.body.childNodes).forEach(walk);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 兼容旧版画布编辑器保存过的 Markdown 文档：
 * - 旧版本曾把 .md 用 NoteEditor 的画布包装（data-yunshu-canvas="1"）并将 plainText 覆盖为去格式纯文本；
 * - 若检测到 contentHtml 含画布包装，或 plainText 不含 Markdown 块级标记但 contentHtml 含丰富结构，
 *   则优先从 contentHtml 还原出结构化 Markdown；否则直接返回原始 plainText 源码（零转换损耗）。
 */
export function resolveMarkdownSource(
  plainText: string | null | undefined,
  contentHtml: string | null | undefined
): string {
  const plain = (plainText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const html = (contentHtml || '').trim();

  if (!plain.trim()) {
    return html ? htmlToMarkdown(html) : '';
  }

  if (html && html.includes('data-yunshu-canvas="1"')) {
    return htmlToMarkdown(html);
  }

  const hasMarkdownSyntax =
    /(^|\n)\s*(#{1,6}\s+|```|~~~|>\s+|[-*+]\s+|\d+\.\s+|\|.+\|)/m.test(plain);
  const hasRichHtmlStructure = /<(h[1-6]|table|ul|ol|pre|blockquote)\b/i.test(html);

  if (!hasMarkdownSyntax && hasRichHtmlStructure) {
    return htmlToMarkdown(html);
  }

  return plain;
}
