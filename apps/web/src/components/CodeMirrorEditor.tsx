import React, { useEffect, useRef, useState } from 'react';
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
  syntaxHighlighting,
} from '@codemirror/language';
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { oneDark } from '@codemirror/theme-one-dark';
import { getLanguageDisplayName, loadCodeMirrorLanguage } from '../lib/codeMirrorLang';
import { useAppStore } from '../store/useAppStore';

interface Props {
  value: string;
  fileName: string;
  onChange: (nextValue: string) => void;
  onSave?: () => void;
  readOnly?: boolean;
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
      '.cm-panels': {
        backgroundColor: '#0a0a0a',
        color: '#e2e8f0',
      },
    },
    { dark: true }
  ),
];

export const CodeMirrorEditor: React.FC<Props> = ({ value, fileName, onChange, onSave, readOnly = false }) => {
  const theme = useAppStore((s) => s.theme);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());
  const themeCompartmentRef = useRef(new Compartment());
  const wrapCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  const [wordWrap, setWordWrap] = useState(true);
  const [cursorInfo, setCursorInfo] = useState<{ line: number; col: number; lines: number; chars: number }>({
    line: 1,
    col: 1,
    lines: 1,
    chars: value.length,
  });

  // 初始化 CodeMirror 6 实例
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        foldGutter(),
        history(),
        drawSelection(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        baseEditorTheme,
        EditorState.readOnly.of(readOnly),
        themeCompartmentRef.current.of(theme === 'dark' ? pureBlackDarkTheme : lightTheme),
        wrapCompartmentRef.current.of(wordWrap ? EditorView.lineWrapping : []),
        langCompartmentRef.current.of([]),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              onSaveRef.current?.();
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...foldKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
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

    const onFindInDoc = () => {
      openSearchPanel(view);
    };
    window.addEventListener('yunshu-find-in-doc', onFindInDoc);

    return () => {
      window.removeEventListener('yunshu-find-in-doc', onFindInDoc);
      view.destroy();
      viewRef.current = null;
    };
  }, [readOnly]);

  // 同步外部文本变更（例如切换文档或远端/本地双向同步拉取新内容）
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== value) {
      view.dispatch({
        changes: { from: 0, to: cur.length, insert: value },
      });
    }
  }, [value]);

  // 同步深浅色主题
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(theme === 'dark' ? pureBlackDarkTheme : lightTheme),
    });
  }, [theme]);

  // 同步自动换行开关
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  // 按文件名动态懒加载对应语法高亮包
  useEffect(() => {
    let cancelled = false;
    void loadCodeMirrorLanguage(fileName).then((exts) => {
      if (cancelled || !viewRef.current) return;
      viewRef.current.dispatch({
        effects: langCompartmentRef.current.reconfigure(exts),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [fileName]);

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-white dark:bg-black">
      <div ref={hostRef} className="flex-1 min-h-0 overflow-hidden" />
      <div className="h-6 px-3 border-t border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-950 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 select-none shrink-0">
        <div className="flex items-center gap-3">
          <span className="font-mono font-medium text-blue-600 dark:text-blue-400">
            {getLanguageDisplayName(fileName)}
          </span>
          <span>
            行 {cursorInfo.line}, 列 {cursorInfo.col}
          </span>
          <span className="hidden sm:inline">
            共 {cursorInfo.lines} 行 · {cursorInfo.chars} 字符
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (viewRef.current) openSearchPanel(viewRef.current);
            }}
            className="hover:text-slate-800 dark:hover:text-slate-200"
            title="打开代码查找替换 (Ctrl+F)"
          >
            查找/替换 (Ctrl+F)
          </button>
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
