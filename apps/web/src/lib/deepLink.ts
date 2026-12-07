import { useAppStore } from '../store/useAppStore';

export interface DocJumpTarget {
  nodeId: string;
  page?: number;
  scrollRatio?: number;
  headingText?: string;
}

export const DOC_JUMP_EVENT = 'yunshu-doc-jump';
const PENDING_JUMP_KEY = 'yunshu_pending_doc_jump';

export function setPendingDocJump(target: DocJumpTarget): void {
  try {
    sessionStorage.setItem(PENDING_JUMP_KEY, JSON.stringify(target));
  } catch {
    /* ignore */
  }
}

export function consumePendingDocJump(nodeId: string): DocJumpTarget | null {
  try {
    const raw = sessionStorage.getItem(PENDING_JUMP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DocJumpTarget;
    if (parsed?.nodeId !== nodeId) return null;
    sessionStorage.removeItem(PENDING_JUMP_KEY);
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 统一处理站内双链 [[文档名]]（yunshu://wikilink/...）与摘录回链（yunshu://node/<id>?page=N&scroll=0.5）
 */
export function handleYunshuUri(href: string): boolean {
  if (!href || !href.startsWith('yunshu://')) return false;
  const store = useAppStore.getState();

  if (href.startsWith('yunshu://wikilink/')) {
    const targetTitle = decodeURIComponent(href.slice('yunshu://wikilink/'.length)).trim();
    if (!targetTitle) return true;
    const lower = targetTitle.toLowerCase();
    const matched =
      store.nodes.find((n) => !n.isDeleted && n.nodeType !== 'folder' && n.title.trim().toLowerCase() === lower) ??
      store.nodes.find((n) => !n.isDeleted && n.nodeType !== 'folder' && n.title.toLowerCase().includes(lower));
    if (!matched) {
      store.showTip(`未找到双链目标文档「${targetTitle}」`, 'error');
      return true;
    }
    void store.flushCurrentEditor().then((ok) => {
      if (ok) store.selectNode(matched.id, { recordRecent: true });
    });
    return true;
  }

  if (href.startsWith('yunshu://node/')) {
    const rest = href.slice('yunshu://node/'.length);
    const [nodeIdPart, queryPart] = rest.split('?');
    const nodeId = decodeURIComponent(nodeIdPart || '').trim();
    const matched = store.nodes.find((n) => !n.isDeleted && n.id === nodeId);
    if (!matched) {
      store.showTip('该回链对应的文档已不存在或已被删除', 'error');
      return true;
    }
    const params = new URLSearchParams(queryPart || '');
    const pageNum = Number(params.get('page'));
    const scrollNum = Number(params.get('scroll'));
    const heading = params.get('heading') || undefined;
    const jumpTarget: DocJumpTarget = {
      nodeId: matched.id,
      page: Number.isFinite(pageNum) && pageNum >= 1 ? Math.floor(pageNum) : undefined,
      scrollRatio: Number.isFinite(scrollNum) && scrollNum >= 0 && scrollNum <= 1 ? scrollNum : undefined,
      headingText: heading,
    };
    setPendingDocJump(jumpTarget);
    void store.flushCurrentEditor().then((ok) => {
      if (ok) {
        store.selectNode(matched.id, { recordRecent: true });
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent<DocJumpTarget>(DOC_JUMP_EVENT, { detail: jumpTarget }));
        }, 180);
      }
    });
    return true;
  }

  return false;
}
