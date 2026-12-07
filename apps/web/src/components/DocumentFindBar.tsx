import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Replace, Search, X } from 'lucide-react';

interface DocumentFindBarProps {
  /** DOM 预览/富文本容器（支持多块画布或 Markdown 预览区） */
  containerRef: React.RefObject<HTMLElement | null>;
  /** 可选：纯文本编辑框（当存在且处于纯文本模式时在 textarea 中定位匹配） */
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  /** 当前是否处于纯文本编辑模式 */
  textMode?: boolean;
  /** 内容变化触发重新匹配（可传内容长度或版本号） */
  contentKey?: string | number;
  placeholder?: string;
  /** 可选：替换当前匹配项 */
  onReplaceCurrent?: (find: string, replaceWith: string, caseSensitive: boolean, activeIndex: number) => boolean | void;
  /** 可选：替换全部匹配项，返回替换数量 */
  onReplaceAll?: (find: string, replaceWith: string, caseSensitive: boolean) => number | void;
}

const HIGHLIGHT_ALL = 'yunshu-find-all';
const HIGHLIGHT_ACTIVE = 'yunshu-find-active';

function clearCssHighlights() {
  const hl = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  if (!hl) return;
  hl.delete(HIGHLIGHT_ALL);
  hl.delete(HIGHLIGHT_ACTIVE);
}

function applyCssHighlights(ranges: Range[], activeIdx: number) {
  const hl = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  const HighlightCtor = (window as unknown as { Highlight?: new (...r: AbstractRange[]) => unknown }).Highlight;
  if (!hl || !HighlightCtor) return false;

  hl.delete(HIGHLIGHT_ALL);
  hl.delete(HIGHLIGHT_ACTIVE);
  if (ranges.length === 0) return true;

  try {
    hl.set(HIGHLIGHT_ALL, new HighlightCtor(...ranges));
    if (activeIdx >= 0 && activeIdx < ranges.length) {
      hl.set(HIGHLIGHT_ACTIVE, new HighlightCtor(ranges[activeIdx]));
    }
    return true;
  } catch {
    return false;
  }
}

function collectDomRanges(root: HTMLElement, query: string, caseSensitive: boolean): Range[] {
  const q = caseSensitive ? query : query.toLowerCase();
  if (!q) return [];
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      const tag = parent.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript') return NodeFilter.FILTER_REJECT;
      if (parent.closest('.hidden, [aria-hidden="true"]')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let cur = walker.nextNode();
  while (cur) {
    const text = cur.textContent || '';
    const hay = caseSensitive ? text : text.toLowerCase();
    let idx = hay.indexOf(q);
    while (idx !== -1) {
      const range = document.createRange();
      range.setStart(cur, idx);
      range.setEnd(cur, idx + q.length);
      ranges.push(range);
      idx = hay.indexOf(q, idx + q.length);
    }
    cur = walker.nextNode();
  }
  return ranges;
}

function collectTextOffsets(
  text: string,
  query: string,
  caseSensitive: boolean
): Array<{ start: number; end: number }> {
  const q = caseSensitive ? query : query.toLowerCase();
  if (!q) return [];
  const hay = caseSensitive ? text : text.toLowerCase();
  const hits: Array<{ start: number; end: number }> = [];
  let idx = hay.indexOf(q);
  while (idx !== -1) {
    hits.push({ start: idx, end: idx + q.length });
    idx = hay.indexOf(q, idx + q.length);
  }
  return hits;
}

export const DocumentFindBar: React.FC<DocumentFindBarProps> = ({
  containerRef,
  textareaRef,
  textMode = false,
  contentKey,
  placeholder = '文内搜索 (Ctrl+F)',
  onReplaceCurrent,
  onReplaceAll,
}) => {
  const [query, setQuery] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matchCount, setMatchCount] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);

  const inputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const domRangesRef = useRef<Range[]>([]);
  const textHitsRef = useRef<Array<{ start: number; end: number }>>([]);
  const canReplace = Boolean(onReplaceCurrent || onReplaceAll);

  // 保留 Ctrl+F / Cmd+F 聚焦搜索，Ctrl+H / Cmd+H 展开替换行，支持全局搜索跳转高亮
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        e.stopPropagation();
        inputRef.current?.focus();
        inputRef.current?.select();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'h' && canReplace) {
        e.preventDefault();
        e.stopPropagation();
        setReplaceOpen(true);
        window.setTimeout(() => {
          if (!inputRef.current?.value) {
            inputRef.current?.focus();
          } else {
            replaceInputRef.current?.focus();
            replaceInputRef.current?.select();
          }
        }, 20);
      }
    };
    const onFindInDoc = (ev: Event) => {
      const detail = (ev as CustomEvent<{ query?: string }>).detail;
      if (detail?.query && detail.query.trim()) {
        setQuery(detail.query.trim());
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('yunshu-find-in-doc', onFindInDoc);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('yunshu-find-in-doc', onFindInDoc);
    };
  }, [canReplace]);

  useEffect(() => () => clearCssHighlights(), []);

  const focusMatch = useCallback(
    (idx: number, stealFocus = false) => {
      if (textMode && textareaRef?.current) {
        const hits = textHitsRef.current;
        if (hits.length === 0) return;
        const safeIdx = ((idx % hits.length) + hits.length) % hits.length;
        setActiveIndex(safeIdx);
        const ta = textareaRef.current;
        const hit = hits[safeIdx];
        const beforeLines = ta.value.slice(0, hit.start).split('\n').length - 1;
        const totalLines = Math.max(1, ta.value.split('\n').length);
        const ratio = totalLines > 1 ? beforeLines / (totalLines - 1) : 0;
        ta.scrollTop = Math.max(0, ratio * (ta.scrollHeight - ta.clientHeight) - 80);
        if (stealFocus) {
          ta.focus();
          ta.setSelectionRange(hit.start, hit.end);
        } else {
          ta.setSelectionRange(hit.start, hit.end);
        }
        return;
      }

      const ranges = domRangesRef.current;
      if (ranges.length === 0) {
        clearCssHighlights();
        return;
      }
      const safeIdx = ((idx % ranges.length) + ranges.length) % ranges.length;
      setActiveIndex(safeIdx);
      const targetRange = ranges[safeIdx];
      const highlighted = applyCssHighlights(ranges, safeIdx);
      if (!highlighted) {
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(targetRange);
        }
      }
      const el =
        targetRange.startContainer.nodeType === Node.ELEMENT_NODE
          ? (targetRange.startContainer as HTMLElement)
          : targetRange.startContainer.parentElement;
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    [textMode, textareaRef]
  );

  useEffect(() => {
    const trimmed = query;
    if (!trimmed.trim()) {
      domRangesRef.current = [];
      textHitsRef.current = [];
      setMatchCount(0);
      setActiveIndex(-1);
      clearCssHighlights();
      return;
    }

    if (textMode && textareaRef?.current) {
      clearCssHighlights();
      const hits = collectTextOffsets(textareaRef.current.value, trimmed, caseSensitive);
      textHitsRef.current = hits;
      domRangesRef.current = [];
      setMatchCount(hits.length);
      if (hits.length > 0) {
        const nextIdx = activeIndex >= 0 && activeIndex < hits.length ? activeIndex : 0;
        setActiveIndex(nextIdx);
        focusMatch(nextIdx, false);
      } else {
        setActiveIndex(-1);
      }
      return;
    }

    const root = containerRef.current;
    if (!root) {
      domRangesRef.current = [];
      setMatchCount(0);
      setActiveIndex(-1);
      clearCssHighlights();
      return;
    }

    const ranges = collectDomRanges(root, trimmed, caseSensitive);
    domRangesRef.current = ranges;
    textHitsRef.current = [];
    setMatchCount(ranges.length);
    if (ranges.length > 0) {
      const nextIdx = activeIndex >= 0 && activeIndex < ranges.length ? activeIndex : 0;
      setActiveIndex(nextIdx);
      applyCssHighlights(ranges, nextIdx);
      const el = ranges[nextIdx].startContainer.parentElement;
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      setActiveIndex(-1);
      clearCssHighlights();
    }
  }, [query, caseSensitive, textMode, contentKey, containerRef, textareaRef, focusMatch]);

  const handleStep = (delta: number) => {
    if (matchCount === 0) return;
    const next = activeIndex < 0 ? 0 : activeIndex + delta;
    focusMatch(next, false);
  };

  return (
    <div className="relative inline-flex items-center shrink-0">
      <div className="inline-flex items-center gap-1 px-2 py-0.5 h-7 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50/90 dark:bg-neutral-900/90 focus-within:border-blue-500 focus-within:bg-white dark:focus-within:bg-neutral-950 transition-colors shrink-0">
        <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleStep(e.shiftKey ? -1 : 1);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setQuery('');
              setReplaceOpen(false);
              inputRef.current?.blur();
            }
          }}
          placeholder={placeholder}
          className="w-24 sm:w-32 bg-transparent outline-none text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-neutral-500"
        />
        <button
          type="button"
          onClick={() => setCaseSensitive((v) => !v)}
          className={`px-1 py-0.5 rounded text-[10px] font-mono font-semibold shrink-0 transition-colors ${
            caseSensitive
              ? 'bg-blue-600 text-white'
              : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800'
          }`}
          title="区分大小写"
        >
          Aa
        </button>
        {canReplace && (
          <button
            type="button"
            onClick={() => setReplaceOpen((v) => !v)}
            className={`p-0.5 rounded shrink-0 transition-colors ${
              replaceOpen
                ? 'bg-blue-100 dark:bg-blue-950 text-blue-600 dark:text-blue-400'
                : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800'
            }`}
            title="查找与替换 (Ctrl+H)"
          >
            <Replace className="w-3.5 h-3.5" />
          </button>
        )}
        {query.trim() !== '' && (
          <>
            <span className="text-[10px] font-mono text-slate-400 dark:text-neutral-500 shrink-0 tabular-nums">
              {matchCount > 0 ? `${activeIndex + 1}/${matchCount}` : '0/0'}
            </span>
            <button
              type="button"
              disabled={matchCount === 0}
              onClick={() => handleStep(-1)}
              className="p-0.5 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-800 text-slate-500 disabled:opacity-35"
              title="上一个匹配 (Shift+Enter)"
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={matchCount === 0}
              onClick={() => handleStep(1)}
              className="p-0.5 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-800 text-slate-500 disabled:opacity-35"
              title="下一个匹配 (Enter)"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setQuery('')}
              className="p-0.5 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-800 text-slate-400 hover:text-slate-600"
              title="清空搜索 (ESC)"
            >
              <X className="w-3 h-3" />
            </button>
          </>
        )}
      </div>

      {canReplace && replaceOpen && (
        <div className="absolute right-0 top-8 z-40 flex items-center gap-1.5 p-1.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-lg">
          <input
            ref={replaceInputRef}
            type="text"
            value={replaceText}
            onChange={(e) => setReplaceText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && query && onReplaceCurrent) {
                e.preventDefault();
                onReplaceCurrent(query, replaceText, caseSensitive, Math.max(0, activeIndex));
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setReplaceOpen(false);
              }
            }}
            placeholder="替换为..."
            className="w-32 sm:w-40 px-2 py-1 text-xs rounded border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500"
          />
          {onReplaceCurrent && (
            <button
              type="button"
              disabled={!query || matchCount === 0}
              onClick={() => onReplaceCurrent(query, replaceText, caseSensitive, Math.max(0, activeIndex))}
              className="px-2 py-1 text-[11px] font-medium rounded bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40 whitespace-nowrap"
            >
              替换
            </button>
          )}
          {onReplaceAll && (
            <button
              type="button"
              disabled={!query || matchCount === 0}
              onClick={() => onReplaceAll(query, replaceText, caseSensitive)}
              className="px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-neutral-700 hover:bg-slate-100 dark:hover:bg-neutral-800 text-slate-700 dark:text-slate-200 disabled:opacity-40 whitespace-nowrap"
            >
              全部替换
            </button>
          )}
          <button
            type="button"
            onClick={() => setReplaceOpen(false)}
            className="p-1 rounded text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            title="收起替换栏"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
