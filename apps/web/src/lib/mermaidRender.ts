// 串行化 Mermaid 渲染队列，避免同页多张图表同时 initialize/render 互相干扰
let mermaidRenderQueue: Promise<void> = Promise.resolve();
let lastMermaidTheme: 'light' | 'dark' | null = null;
const mermaidSvgCache = new Map<string, string>();

function hashMermaidKey(code: string, theme: 'light' | 'dark'): string {
  const normalized = code.trim();
  let h = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${theme}:${normalized.length}:${(h >>> 0).toString(36)}`;
}

function sanitizeMermaidForRetry(code: string): string | null {
  const trimmed = code.trimStart();
  if (!/^(flowchart|graph)\b/i.test(trimmed)) return null;

  // Mermaid v11 中未加引号的边标签 |...| 若包含 () [] {}，会被词法器误判为节点形状 token（如 got 'PS'）
  let changed = false;
  const patched = code.replace(
    /((?:-->|-\.->|==>|---|-\.-|===|--o|--x|<-->|o--o|x--x)\s*)\|([^|\r\n]+)\|/g,
    (full, arrow: string, rawLabel: string) => {
      const label = rawLabel.trim();
      if (!label) return full;
      if (label.startsWith('"') && label.endsWith('"')) return full;
      if (!/[()[\]{}]/.test(label)) return full;
      changed = true;
      const escaped = label.replace(/"/g, '&quot;');
      return `${arrow}|"${escaped}"|`;
    }
  );
  return changed ? patched : null;
}

function cleanupMermaidTempNodes(ids: string[], tempContainer: HTMLDivElement | null): void {
  if (tempContainer && tempContainer.parentNode) {
    tempContainer.parentNode.removeChild(tempContainer);
  }
  if (typeof document === 'undefined') return;
  for (const id of ids) {
    for (const orphanId of [id, `d${id}`]) {
      const el = document.getElementById(orphanId);
      if (el && el.parentNode === document.body) {
        el.parentNode.removeChild(el);
      }
    }
  }
}

export function getCachedMermaidSvg(code: string, theme: 'light' | 'dark'): string | null {
  return mermaidSvgCache.get(hashMermaidKey(code, theme)) ?? null;
}

export async function renderMermaidSvg(code: string, id: string, theme: 'light' | 'dark'): Promise<string> {
  const key = hashMermaidKey(code, theme);
  const cached = mermaidSvgCache.get(key);
  if (cached) return cached;

  const run = async (): Promise<string> => {
    const again = mermaidSvgCache.get(key);
    if (again) return again;

    const mod = await import('mermaid');
    const mermaid = mod.default;
    if (lastMermaidTheme !== theme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: theme === 'dark' ? 'dark' : 'default',
        fontFamily: "'Microsoft YaHei UI', 'PingFang SC', 'Noto Sans SC', -apple-system, sans-serif",
        flowchart: {
          useMaxWidth: true,
          htmlLabels: true,
          curve: 'basis',
        },
        sequence: {
          useMaxWidth: true,
          wrap: true,
        },
      });
      lastMermaidTheme = theme;
    }

    let tempContainer: HTMLDivElement | null = null;
    if (typeof document !== 'undefined' && document.body) {
      tempContainer = document.createElement('div');
      tempContainer.setAttribute('aria-hidden', 'true');
      tempContainer.style.position = 'fixed';
      tempContainer.style.left = '-99999px';
      tempContainer.style.top = '-99999px';
      tempContainer.style.width = '0';
      tempContainer.style.height = '0';
      tempContainer.style.overflow = 'hidden';
      tempContainer.style.visibility = 'hidden';
      tempContainer.style.pointerEvents = 'none';
      document.body.appendChild(tempContainer);
    }

    const usedIds = [id];
    try {
      let svg: string;
      try {
        ({ svg } = tempContainer
          ? await mermaid.render(id, code, tempContainer)
          : await mermaid.render(id, code));
      } catch (firstErr) {
        const sanitized = sanitizeMermaidForRetry(code);
        if (!sanitized) throw firstErr;
        const retryId = `${id}-retry`;
        usedIds.push(retryId);
        try {
          ({ svg } = tempContainer
            ? await mermaid.render(retryId, sanitized, tempContainer)
            : await mermaid.render(retryId, sanitized));
        } catch {
          throw firstErr;
        }
      }

      if (mermaidSvgCache.size > 200) {
        const first = mermaidSvgCache.keys().next().value;
        if (first) mermaidSvgCache.delete(first);
      }
      mermaidSvgCache.set(key, svg);
      return svg;
    } finally {
      cleanupMermaidTempNodes(usedIds, tempContainer);
    }
  };

  const resultPromise = mermaidRenderQueue.then(run, run);
  mermaidRenderQueue = resultPromise.then(
    () => undefined,
    () => undefined
  );
  return resultPromise;
}
