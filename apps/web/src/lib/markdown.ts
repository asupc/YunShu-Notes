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
  if (/^(https?:|mailto:|yunshu:|file:)/i.test(raw)) {
    return raw;
  }
  // 允许相对路径文档引用（如 TMS_FTP组件使用说明.md、docs/guide.md），同时拦截 javascript:/vbscript:/data: 等协议
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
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
        const info = (token.lang ?? '').trim();
        const lang = info.split(/\s+/)[0]?.toLowerCase() ?? '';
        const safeLang = lang.replace(/[^a-z0-9_+-]/g, '');
        const classAttr = safeLang ? ` class="language-${safeLang}"` : '';
        const infoAttr = info ? ` data-code-info="${escapeHtml(info)}"` : '';
        return `<pre${infoAttr}><code${classAttr}>${escapeHtml(token.text)}</code></pre>`;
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

function extractFrontmatterBlock(normalizedMd: string): {
  frontmatterHtml: string;
  body: string;
  lineOffset: number;
} {
  const match = normalizedMd.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) return { frontmatterHtml: '', body: normalizedMd, lineOffset: 0 };
  const rawBlock = match[1];
  const entries: Array<[string, string]> = [];
  for (const line of rawBlock.split('\n')) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (key && /^[a-zA-Z0-9_\-\u4e00-\u9fa5]+$/.test(key)) {
      entries.push([key, val]);
    }
  }
  if (entries.length === 0) {
    return { frontmatterHtml: '', body: normalizedMd, lineOffset: 0 };
  }
  const pills = entries
    .map(
      ([k, v]) =>
        `<span class="md-fm-pill"><span class="md-fm-key">${escapeHtml(k)}:</span><span class="md-fm-val">${escapeHtml(
          v
        )}</span></span>`
    )
    .join('');
  const frontmatterHtml = `<div class="md-frontmatter-card" data-source-line="0"><span class="md-fm-badge">FRONTMATTER</span>${pills}</div>`;
  const lineOffset = match[0].split('\n').length - 1;
  return {
    frontmatterHtml,
    body: normalizedMd.slice(match[0].length),
    lineOffset,
  };
}

function transformCalloutsHtml(html: string): string {
  const map: Record<string, { cls: string; label: string; icon: string }> = {
    note: { cls: 'md-callout-note', label: '说明 NOTE', icon: 'ℹ️' },
    tip: { cls: 'md-callout-tip', label: '提示 TIP', icon: '💡' },
    warning: { cls: 'md-callout-warning', label: '注意 WARNING', icon: '⚠️' },
    caution: { cls: 'md-callout-caution', label: '警告 CAUTION', icon: '🚨' },
    important: { cls: 'md-callout-important', label: '重要 IMPORTANT', icon: '📌' },
  };
  return html.replace(
    /<blockquote>\s*<p>\[!(NOTE|TIP|WARNING|CAUTION|IMPORTANT)\](?:<br\s*\/?>|\s)*([\s\S]*?)<\/blockquote>/gi,
    (_m, rawType: string, rest: string) => {
      const info = map[rawType.toLowerCase()] ?? map.note;
      return `<div class="md-callout ${info.cls}"><div class="md-callout-title"><span>${info.icon}</span><span>${info.label}</span></div><div class="md-callout-body"><p>${rest}</div></div>`;
    }
  );
}

/**
 * 增强版 Markdown 预览 HTML 渲染器：
 * 在 markdownToHtml 基础上增加 Frontmatter 属性条、GitHub Callouts、脚注、
 * 任务列表源行号 data-task-line 及用于分屏精准同步滚动的 data-source-line。
 */
export function markdownToPreviewHtml(md: string): string {
  const normalized = md.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const { frontmatterHtml, body, lineOffset } = extractFrontmatterBlock(normalized);

  // 提取脚注定义 [^id]: content
  const footnotes: Array<{ id: string; text: string }> = [];
  const footnoteMap = new Map<string, string>();
  const bodyWithoutFn = body.replace(/^\[\^([^\]]+)\]:\s*(.+)$/gm, (_m, id: string, text: string) => {
    const cleanId = id.trim();
    if (!footnoteMap.has(cleanId)) {
      footnoteMap.set(cleanId, text.trim());
      footnotes.push({ id: cleanId, text: text.trim() });
    }
    return '';
  });

  // 统计原文中的任务行号，供预览区直接点击勾选回写
  const fullLines = normalized.split('\n');
  const taskLineNumbers: number[] = [];
  let inFence = false;
  for (let i = 0; i < fullLines.length; i += 1) {
    const line = fullLines[i];
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && /^\s*[-*+]\s+\[[ xX]\]\s+/.test(line)) {
      taskLineNumbers.push(i);
    }
  }

  // 计算顶级 token 的源行号以便分屏同步滚动
  const tokens = markdownParser.lexer(bodyWithoutFn);
  const blockSourceLines: number[] = [];
  let searchPos = 0;
  for (const tok of tokens) {
    if (tok.type === 'space') {
      searchPos += tok.raw.length;
      continue;
    }
    const idx = bodyWithoutFn.indexOf(tok.raw, searchPos);
    const offsetPos = idx >= 0 ? idx : searchPos;
    const lineNum = lineOffset + bodyWithoutFn.slice(0, offsetPos).split('\n').length - 1;
    blockSourceLines.push(lineNum);
    searchPos = offsetPos + tok.raw.length;
  }

  const rendered = markdownParser.parser(tokens);
  let html = renderMathAndWikilinks(typeof rendered === 'string' ? rendered : '');
  html = transformCalloutsHtml(html);

  // 替换脚注引用 [^id]
  if (footnotes.length > 0) {
    const preserved: string[] = [];
    html = html.replace(/<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>/gi, (m) => {
      const tok = `@@YUNSHU_FN_CODE_${preserved.length}@@`;
      preserved.push(m);
      return tok;
    });
    html = html.replace(/\[\^([^\]]+)\]/g, (m, id: string) => {
      const cleanId = id.trim();
      if (!footnoteMap.has(cleanId)) return m;
      return `<sup class="md-fn-ref"><a href="#md-fn-${escapeHtml(cleanId)}" data-fn-ref="${escapeHtml(
        cleanId
      )}">[${escapeHtml(cleanId)}]</a></sup>`;
    });
    html = html.replace(/@@YUNSHU_FN_CODE_(\d+)@@/g, (_m, i: string) => preserved[Number(i)] ?? '');
  }

  // 注入任务列表源行号与块级元素 data-source-line（仅顶级节点）
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(`<div id="md-root">${html}</div>`, 'text/html');
    const root = doc.getElementById('md-root');
    if (root) {
      let taskIdx = 0;
      root.querySelectorAll('ul[data-type="taskList"] > li[data-type="taskItem"]').forEach((li) => {
        const lineNo = taskLineNumbers[taskIdx++];
        if (lineNo !== undefined) {
          li.setAttribute('data-task-line', String(lineNo));
          const cb = li.querySelector('input[type="checkbox"]');
          if (cb) cb.setAttribute('data-task-line', String(lineNo));
        }
      });
      const children = Array.from(root.children);
      children.forEach((el, idx) => {
        const ln = blockSourceLines[idx];
        if (ln !== undefined && !el.hasAttribute('data-source-line')) {
          el.setAttribute('data-source-line', String(ln));
        }
      });
      html = root.innerHTML;
    }
  }

  if (footnotes.length > 0) {
    const items = footnotes
      .map(
        (fn) =>
          `<li id="md-fn-${escapeHtml(fn.id)}"><span class="md-fn-label">[${escapeHtml(fn.id)}]</span> ${escapeHtml(
            fn.text
          )}</li>`
      )
      .join('');
    html += `<section class="md-footnotes"><div class="md-footnotes-title">脚注</div><ol>${items}</ol></section>`;
  }

  return `${frontmatterHtml}${html}`;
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
