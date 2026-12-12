import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Replace, Search, X } from 'lucide-react';
import { Compartment, EditorState } from '@codemirror/state';
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  findNext,
  findPrevious,
  highlightSelectionMatches,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  setSearchQuery,
} from '@codemirror/search';
import { oneDark } from '@codemirror/theme-one-dark';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { HighlightStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { APP_SETTINGS_CHANGED_EVENT, loadAppSettings } from '../lib/appSettings';
import {
  getLanguageDisplayName,
  loadCodeMirrorLanguage,
  MANUAL_LANGUAGE_OPTIONS,
} from '../lib/codeMirrorLang';
import { extractMarkdownLinkAtColumn } from '../lib/markdownLinkNav';
import { useAppStore } from '../store/useAppStore';

interface Props {
  value: string;
  fileName: string;
  onChange: (nextValue: string) => void;
  onSave?: () => void;
  onCtrlClickLink?: (href: string) => void;
  readOnly?: boolean;
  statusText?: string;
}

const baseEditorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '13.5px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  },
  '.cm-scroller': {
    overflow: 'auto',
    lineHeight: '1.65',
  },
  '.cm-content': {
    padding: '12px 0',
  },
  '.cm-gutters': {
    borderRight: '1px solid rgba(148, 163, 184, 0.2)',
    userSelect: 'none',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-searchMatch': {
    backgroundColor: 'rgba(250, 204, 21, 0.32)',
    borderRadius: '2px',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'rgba(249, 115, 22, 0.55)',
    outline: '1px solid rgba(251, 146, 60, 0.9)',
  },
});

const lightTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#ffffff',
      color: '#1e293b',
    },
    '.cm-gutters': {
      backgroundColor: '#f8fafc',
      color: '#94a3b8',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(59, 130, 246, 0.06)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(59, 130, 246, 0.1)',
      color: '#2563eb',
    },
  },
  { dark: false }
);

const githubLightHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.controlKeyword, t.definitionKeyword], color: '#cf222e', fontWeight: '600' },
  { tag: [t.string, t.special(t.string), t.regexp], color: '#0a3069' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#6e7781', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#8250df', fontWeight: '600' },
  { tag: [t.typeName, t.className, t.namespace], color: '#953800', fontWeight: '600' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#0550ae' },
  { tag: [t.propertyName, t.attributeName], color: '#0550ae' },
  { tag: [t.tagName], color: '#116329' },
  { tag: [t.invalid], color: '#dc2626', fontWeight: '700' },
  { tag: [t.meta], color: '#64748b' },
  { tag: [t.link], color: '#0f766e', textDecoration: 'underline' },
]);

const oneDarkProHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.controlKeyword, t.definitionKeyword], color: '#c678dd', fontWeight: '600' },
  { tag: [t.string, t.special(t.string), t.regexp], color: '#98c379' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#7f848e', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#61afef', fontWeight: '600' },
  { tag: [t.typeName, t.className, t.namespace], color: '#e5c07b', fontWeight: '600' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#d19a66' },
  { tag: [t.propertyName, t.attributeName], color: '#56b6c2' },
  { tag: [t.tagName], color: '#e06c75' },
  { tag: [t.invalid], color: '#f87171', fontWeight: '700' },
  { tag: [t.meta], color: '#94a3b8' },
  { tag: [t.link], color: '#2dd4bf', textDecoration: 'underline' },
]);

const highContrastLightHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword], color: '#1d4ed8', fontWeight: '700' },
  { tag: [t.string], color: '#b45309', fontWeight: '500' },
  { tag: [t.comment], color: '#15803d', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#7e22ce', fontWeight: '700' },
  { tag: [t.number, t.bool, t.atom], color: '#dc2626', fontWeight: '600' },
  { tag: [t.invalid], color: '#b91c1c', fontWeight: '700' },
]);

const highContrastDarkHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword], color: '#60a5fa', fontWeight: '700' },
  { tag: [t.string], color: '#fbbf24', fontWeight: '500' },
  { tag: [t.comment], color: '#4ade80', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#e879f9', fontWeight: '700' },
  { tag: [t.number, t.bool, t.atom], color: '#fb7185', fontWeight: '600' },
  { tag: [t.invalid], color: '#f87171', fontWeight: '700' },
]);

function resolveEditorThemeExtensions(
  mode: 'light' | 'dark',
  highlightMode: 'enhanced' | 'hc' | 'legacy'
) {
  if (mode === 'dark') {
    const hl =
      highlightMode === 'hc'
        ? syntaxHighlighting(highContrastDarkHighlight, { fallback: true })
        : highlightMode === 'enhanced'
        ? syntaxHighlighting(oneDarkProHighlight, { fallback: true })
        : [];
    return [pureBlackDarkTheme, hl];
  }
  const hl =
    highlightMode === 'hc'
      ? syntaxHighlighting(highContrastLightHighlight, { fallback: true })
      : highlightMode === 'enhanced'
      ? syntaxHighlighting(githubLightHighlight, { fallback: true })
      : syntaxHighlighting(defaultHighlightStyle, { fallback: true });
  return [lightTheme, hl];
}

const pureBlackDarkTheme = [
  oneDark,
  EditorView.theme(
    {
      '&': {
        backgroundColor: '#000000',
      },
      '.cm-scroller': {
        backgroundColor: '#000000',
      },
      '.cm-gutters': {
        backgroundColor: '#000000',
        borderRight: '1px solid #262626',
        color: '#64748b',
      },
      '.cm-activeLine': {
        backgroundColor: 'rgba(255, 255, 255, 0.06)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: '#0a0a0a',
        color: '#93c5fd',
      },
    },
    { dark: true }
  ),
];

export const CodeMirrorEditor: React.FC<Props> = ({ value, fileName, onChange, onSave, onCtrlClickLink, readOnly = false, statusText }) => {
  const theme = useAppStore((s) => s.theme);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);

  const langCompartmentRef = useRef(new Compartment());
  const themeCompartmentRef = useRef(new Compartment());
  const wrapCompartmentRef = useRef(new Compartment());
  const fontCompartmentRef = useRef(new Compartment());
  const tabCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCtrlClickLinkRef = useRef(onCtrlClickLink);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCtrlClickLinkRef.current = onCtrlClickLink;

  const initialCfg = loadAppSettings();
  const [wordWrap, setWordWrap] = useState(initialCfg.codeWordWrap);
  const [fontSize, setFontSize] = useState(initialCfg.codeFontSize);
  const [tabSize, setTabSize] = useState<2 | 4>(initialCfg.codeTabSize);
  const [highlightTheme, setHighlightTheme] = useState<'enhanced' | 'hc' | 'legacy'>(initialCfg.codeHighlightTheme);
  const [manualLang, setManualLang] = useState<string>('auto');
  const isLargeFile = value.length > 500_000;
  const [findQuery, setFindQuery] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegexp, setUseRegexp] = useState(false);
  const [regexInvalid, setRegexInvalid] = useState(false);
  const [matchStats, setMatchStats] = useState<{ active: number; total: number }>({ active: 0, total: 0 });
  const syncingExternalRef = useRef(false);
  const [cursorInfo, setCursorInfo] = useState<{ line: number; col: number; lines: number; chars: number }>({
    line: 1,
    col: 1,
    lines: 1,
    chars: value.length,
  });

  const syncSearchToView = useCallback(
    (q: string, rep: string, cs: boolean, ww: boolean, re: boolean) => {
      const view = viewRef.current;
      if (!view) return;
      const sq = new SearchQuery({
        search: q,
        replace: rep,
        caseSensitive: cs,
        wholeWord: ww,
        regexp: re,
      });
      view.dispatch({ effects: setSearchQuery.of(sq) });

      if (!q) {
        setRegexInvalid(false);
        setMatchStats({ active: 0, total: 0 });
        return;
      }
      if (!sq.valid) {
        setRegexInvalid(true);
        setMatchStats({ active: 0, total: 0 });
        return;
      }
      setRegexInvalid(false);

      const cursor = sq.getCursor(view.state.doc);
      const selFrom = view.state.selection.main.from;
      const selTo = view.state.selection.main.to;
      let total = 0;
      let active = 0;
      const MAX_COUNT = 5000;
      let step = cursor.next();
      while (!step.done && total < MAX_COUNT) {
        total += 1;
        if (step.value.from === selFrom && step.value.to === selTo) {
          active = total;
        }
        step = cursor.next();
      }
      setMatchStats({ active, total });
    },
    []
  );

  // 初始化 CodeMirror 6 实例（不挂载默认英文搜索面板，使用统一的中文搜索替换栏）
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        ...(isLargeFile ? [] : [foldGutter()]),
        history(),
        drawSelection(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        ...(isLargeFile ? [] : [highlightSelectionMatches()]),
        search({ top: true }),
        baseEditorTheme,
        EditorState.readOnly.of(readOnly),
        themeCompartmentRef.current.of(resolveEditorThemeExtensions(theme, highlightTheme)),
        wrapCompartmentRef.current.of(wordWrap ? EditorView.lineWrapping : []),
        fontCompartmentRef.current.of(EditorView.theme({ '&': { fontSize: `${fontSize}px` } })),
        tabCompartmentRef.current.of([EditorState.tabSize.of(tabSize), indentUnit.of('\t')]),
        langCompartmentRef.current.of([]),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              onSaveRef.current?.();
              return true;
            },
          },
          {
            key: 'Mod-f',
            run: (v) => {
              const sel = v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to);
              if (sel && !sel.includes('\n') && sel.length <= 120) setFindQuery(sel);
              window.setTimeout(() => {
                searchInputRef.current?.focus();
                searchInputRef.current?.select();
              }, 10);
              return true;
            },
          },
          {
            key: 'Mod-h',
            run: (v) => {
              const sel = v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to);
              if (sel && !sel.includes('\n') && sel.length <= 120) setFindQuery(sel);
              setReplaceOpen(true);
              window.setTimeout(() => {
                if (!sel && !searchInputRef.current?.value) searchInputRef.current?.focus();
                else {
                  replaceInputRef.current?.focus();
                  replaceInputRef.current?.select();
                }
              }, 20);
              return true;
            },
          },
          indentWithTab,
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...foldKeymap,
        ]),
        EditorView.domEventHandlers({
          mousedown(event, view) {
            if (event.button !== 0 || !(event.ctrlKey || event.metaKey)) return false;
            const handler = onCtrlClickLinkRef.current;
            if (!handler) return false;
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (pos === null) return false;
            const line = view.state.doc.lineAt(pos);
            const href = extractMarkdownLinkAtColumn(line.text, pos - line.from);
            if (!href) return false;
            event.preventDefault();
            handler(href);
            return true;
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !syncingExternalRef.current) {
            const next = update.state.doc.toString();
            onChangeRef.current(next);
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const lineObj = update.state.doc.lineAt(head);
            setCursorInfo({
              line: lineObj.number,
              col: head - lineObj.from + 1,
              lines: update.state.doc.lines,
              chars: update.state.doc.length,
            });
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    const pickViewSel = (): string => {
      const curView = viewRef.current;
      if (!curView) return '';
      const sel = curView.state.sliceDoc(curView.state.selection.main.from, curView.state.selection.main.to);
      return sel && !sel.includes('\n') && sel.length <= 120 ? sel : '';
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        e.stopPropagation();
        const sel = pickViewSel();
        if (sel) setFindQuery(sel);
        window.setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 10);
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'h' && !readOnly) {
        e.preventDefault();
        e.stopPropagation();
        const sel = pickViewSel();
        if (sel) setFindQuery(sel);
        setReplaceOpen(true);
        window.setTimeout(() => {
          if (!sel && !searchInputRef.current?.value) searchInputRef.current?.focus();
          else {
            replaceInputRef.current?.focus();
            replaceInputRef.current?.select();
          }
        }, 20);
      }
    };
    const onFindInDoc = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          query?: string;
          line?: number;
          caseSensitive?: boolean;
          wholeWord?: boolean;
          regex?: boolean;
        }>
      ).detail;
      if (typeof detail?.caseSensitive === 'boolean') setCaseSensitive(detail.caseSensitive);
      if (typeof detail?.wholeWord === 'boolean') setWholeWord(detail.wholeWord);
      if (typeof detail?.regex === 'boolean') setUseRegexp(detail.regex);
      if (detail?.query && detail.query.trim()) {
        setFindQuery(detail.query);
      }
      if (typeof detail?.line === 'number' && detail.line > 0 && viewRef.current) {
        const doc = viewRef.current.state.doc;
        const safeLine = Math.min(Math.max(1, detail.line), doc.lines);
        const lineObj = doc.line(safeLine);
        viewRef.current.dispatch({
          selection: { anchor: lineObj.from },
          effects: EditorView.scrollIntoView(lineObj.from, { y: 'center' }),
        });
      }
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('yunshu-find-in-doc', onFindInDoc);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('yunshu-find-in-doc', onFindInDoc);
      view.destroy();
      viewRef.current = null;
    };
  }, [readOnly]);

  // 同步外部文本变更（标记 syncingExternalRef，避免触发 onChange 造成重复保存循环）
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== value) {
      syncingExternalRef.current = true;
      try {
        view.dispatch({
          changes: { from: 0, to: cur.length, insert: value },
        });
      } finally {
        syncingExternalRef.current = false;
      }
    }
  }, [value]);

  // 同步深浅色与高亮配色主题
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(resolveEditorThemeExtensions(theme, highlightTheme)),
    });
  }, [theme, highlightTheme]);

  // 同步自动换行开关
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  // 监听全局设置变更（字号、Tab 缩进宽度、默认自动换行）即时生效
  useEffect(() => {
    const onSettings = () => {
      const cfg = loadAppSettings();
      setFontSize(cfg.codeFontSize);
      setTabSize(cfg.codeTabSize);
      setWordWrap(cfg.codeWordWrap);
      setHighlightTheme(cfg.codeHighlightTheme);
    };
    window.addEventListener(APP_SETTINGS_CHANGED_EVENT, onSettings);
    return () => window.removeEventListener(APP_SETTINGS_CHANGED_EVENT, onSettings);
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        fontCompartmentRef.current.reconfigure(EditorView.theme({ '&': { fontSize: `${fontSize}px` } })),
        tabCompartmentRef.current.reconfigure([EditorState.tabSize.of(tabSize), indentUnit.of('\t')]),
      ],
    });
  }, [fontSize, tabSize]);

  useEffect(() => {
    setManualLang('auto');
  }, [fileName, manualLang]);

  // 动态懒加载语法高亮语言包（支持底部状态栏手动切换覆盖）
  useEffect(() => {
    let cancelled = false;
    const targetLang = manualLang === 'auto' ? fileName : manualLang;
    void loadCodeMirrorLanguage(targetLang).then((exts) => {
      if (cancelled || !viewRef.current) return;
      viewRef.current.dispatch({
        effects: langCompartmentRef.current.reconfigure(exts),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [fileName]);

  // 搜索词或选项变化时同步高亮与匹配计数
  useEffect(() => {
    syncSearchToView(findQuery, replaceText, caseSensitive, wholeWord, useRegexp);
  }, [findQuery, replaceText, caseSensitive, wholeWord, useRegexp, value, syncSearchToView]);

  const handleFindStep = (dir: 1 | -1) => {
    const view = viewRef.current;
    if (!view || !findQuery || regexInvalid) return;
    if (dir === 1) findNext(view);
    else findPrevious(view);
    syncSearchToView(findQuery, replaceText, caseSensitive, wholeWord, useRegexp);
  };

  const handleReplaceCurrent = () => {
    const view = viewRef.current;
    if (!view || !findQuery || readOnly || regexInvalid) return;
    replaceNext(view);
    syncSearchToView(findQuery, replaceText, caseSensitive, wholeWord, useRegexp);
  };

  const handleReplaceAll = () => {
    const view = viewRef.current;
    if (!view || !findQuery || readOnly || regexInvalid) return;
    replaceAll(view);
    syncSearchToView(findQuery, replaceText, caseSensitive, wholeWord, useRegexp);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-white dark:bg-black">
      {/* 统一中文紧凑搜索与替换栏（固定常驻，保留 Ctrl+F / Ctrl+H） */}
      <div className="px-3 py-1.5 border-b border-slate-200 dark:border-neutral-800 bg-slate-50/80 dark:bg-neutral-950 flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <div className={`inline-flex items-center gap-1 px-2 py-0.5 h-7 rounded-md border bg-white dark:bg-black transition-colors ${regexInvalid ? 'border-red-500' : 'border-slate-200 dark:border-neutral-800 focus-within:border-blue-500'}`}>
            <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleFindStep(e.shiftKey ? -1 : 1);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setFindQuery('');
                  setReplaceOpen(false);
                  viewRef.current?.focus();
                }
              }}
              placeholder="文内搜索 (Ctrl+F)"
              className="w-36 sm:w-48 bg-transparent outline-none text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-neutral-500"
            />
            <button
              type="button"
              onClick={() => setCaseSensitive((v) => !v)}
              className={`px-1 py-0.5 rounded text-[10px] font-mono font-semibold shrink-0 transition-colors ${
                caseSensitive
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800'
              }`}
              title="区分大小写 (Aa)"
            >
              Aa
            </button>
            <button
              type="button"
              onClick={() => setWholeWord((v) => !v)}
              className={`px-1 py-0.5 rounded text-[10px] font-mono font-semibold underline decoration-dotted shrink-0 transition-colors ${
                wholeWord
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800'
              }`}
              title="全词匹配 (ab)"
            >
              ab
            </button>
            <button
              type="button"
              onClick={() => setUseRegexp((v) => !v)}
              className={`px-1 py-0.5 rounded text-[10px] font-mono font-semibold shrink-0 transition-colors ${
                useRegexp
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800'
              }`}
              title="使用正则表达式"
            >
              .*
            </button>
            {!readOnly && (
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
            {findQuery !== '' && (
              <>
                <span className={`text-[10px] font-mono shrink-0 tabular-nums px-0.5 ${regexInvalid ? 'text-red-500' : 'text-slate-400 dark:text-neutral-500'}`}>
                  {regexInvalid
                    ? 'Err'
                    : matchStats.total > 0
                    ? `${matchStats.active > 0 ? matchStats.active : 1}/${matchStats.total}${matchStats.total >= 5000 ? '+' : ''}`
                    : '0/0'}
                </span>
                <button
                  type="button"
                  disabled={matchStats.total === 0}
                  onClick={() => handleFindStep(-1)}
                  className="p-0.5 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-800 text-slate-500 disabled:opacity-35"
                  title="上一个匹配 (Shift+Enter)"
                >
                  <ChevronUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={matchStats.total === 0}
                  onClick={() => handleFindStep(1)}
                  className="p-0.5 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-800 text-slate-500 disabled:opacity-35"
                  title="下一个匹配 (Enter)"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setFindQuery('')}
                  className="p-0.5 rounded hover:bg-slate-200/70 dark:hover:bg-neutral-800 text-slate-400 hover:text-slate-600"
                  title="清空搜索 (ESC)"
                >
                  <X className="w-3 h-3" />
                </button>
              </>
            )}
          </div>

          {!readOnly && replaceOpen && (
            <div className="inline-flex items-center gap-1.5">
              <input
                ref={replaceInputRef}
                type="text"
                value={replaceText}
                onChange={(e) => setReplaceText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleReplaceCurrent();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setReplaceOpen(false);
                  }
                }}
                placeholder="替换为..."
                className="w-32 sm:w-40 h-7 px-2 text-xs rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-black text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500"
              />
              <button
                type="button"
                disabled={!findQuery || matchStats.total === 0}
                onClick={handleReplaceCurrent}
                className="h-7 px-2.5 text-[11px] font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40 whitespace-nowrap"
              >
                替换
              </button>
              <button
                type="button"
                disabled={!findQuery || matchStats.total === 0}
                onClick={handleReplaceAll}
                className="h-7 px-2.5 text-[11px] font-medium rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 text-slate-700 dark:text-slate-200 disabled:opacity-40 whitespace-nowrap"
              >
                全部替换
              </button>
            </div>
          )}
        </div>
      </div>

      <div ref={hostRef} className="flex-1 min-h-0 overflow-hidden" />

      <div className="h-6 px-3 border-t border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-950 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 select-none shrink-0">
        <div className="flex items-center gap-3">
          <select
            value={manualLang}
            onChange={(e) => setManualLang(e.target.value)}
            title="点击手动切换代码高亮语言"
            className="bg-transparent font-mono font-medium text-blue-600 dark:text-blue-400 outline-none cursor-pointer hover:underline"
          >
            {MANUAL_LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-white dark:bg-neutral-900 text-slate-800 dark:text-slate-100">
                {opt.value === 'auto' ? `${getLanguageDisplayName(fileName)} (自动)` : opt.label}
              </option>
            ))}
          </select>
          {isLargeFile && (
            <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 text-[10px]">
              大文件性能模式
            </span>
          )}
          <span>
            行 {cursorInfo.line}, 列 {cursorInfo.col}
          </span>
          <span className="hidden sm:inline">
            共 {cursorInfo.lines} 行 · {cursorInfo.chars} 字符
          </span>
        </div>
        <div className="flex items-center gap-2">
          {statusText && (
            <span className="text-[11px] text-amber-600 dark:text-amber-400">{statusText}</span>
          )}
          <button
            type="button"
            onClick={() => setWordWrap((w) => !w)}
            className={`px-1.5 rounded ${
              wordWrap
                ? 'bg-blue-50 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400'
                : 'hover:bg-slate-200/70 dark:hover:bg-neutral-800'
            }`}
          >
            自动换行：{wordWrap ? '开' : '关'}
          </button>
        </div>
      </div>
    </div>
  );
};
