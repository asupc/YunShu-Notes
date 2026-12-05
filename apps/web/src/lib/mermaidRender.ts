// 串行化 Mermaid 渲染队列，避免同页多张图表同时 initialize/render 互相干扰
let mermaidRenderQueue: Promise<void> = Promise.resolve();
let lastMermaidTheme: 'light' | 'dark' | null = null;

export async function renderMermaidSvg(code: string, id: string, theme: 'light' | 'dark'): Promise<string> {
  const run = async (): Promise<string> => {
    const mod = await import('mermaid');
    const mermaid = mod.default;
    if (lastMermaidTheme !== theme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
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
    const { svg } = await mermaid.render(id, code);
    return svg;
  };

  const resultPromise = mermaidRenderQueue.then(run, run);
  mermaidRenderQueue = resultPromise.then(
    () => undefined,
    () => undefined
  );
  return resultPromise;
}
