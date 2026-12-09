/**
 * 基于浏览器原生 DOMParser 的安全 HTML 净化器，用于防御富文本、历史版本、
 * Office 预览及外部导入内容中的 DOM XSS（特别是桌面端 WebView 场景）。
 */
const BLOCKED_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'base',
  'meta',
  'link',
  'style',
  'form',
  'svg',
  'math',
  'template',
]);

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster']);

function isSafeUrl(raw: string): boolean {
  const cleaned = raw.replace(/[\u0000-\u001F\u007F\s]+/g, '').toLowerCase();
  if (!cleaned) return true;
  if (cleaned.startsWith('#') || cleaned.startsWith('/') || cleaned.startsWith('./') || cleaned.startsWith('../')) {
    return true;
  }
  if (/^(https?:|mailto:|tel:|yunshu:|blob:)/i.test(cleaned)) {
    return true;
  }
  if (/^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,/i.test(cleaned)) {
    return true;
  }
  return !/^[a-z][a-z0-9+.-]*:/i.test(cleaned);
}

export function sanitizeHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return rawHtml
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  }

  const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
  const walk = (root: Element) => {
    const children = Array.from(root.children);
    for (const el of children) {
      const tag = el.tagName.toLowerCase();
      if (BLOCKED_TAGS.has(tag)) {
        el.remove();
        continue;
      }
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc') {
          el.removeAttribute(attr.name);
          continue;
        }
        if (URL_ATTRS.has(name) && !isSafeUrl(attr.value)) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (name === 'style' && /expression\s*\(|url\s*\(\s*["']?\s*javascript:/i.test(attr.value)) {
          el.removeAttribute(attr.name);
        }
      }
      walk(el);
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}
