import { forwardRef, useLayoutEffect, useImperativeHandle, useRef } from 'react';
import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, lineNumbers, highlightActiveLine, highlightActiveLineGutter, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { sql, PostgreSQL } from '@codemirror/lang-sql';
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { syntaxHighlighting, HighlightStyle, bracketMatching } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { tableCompletionSource } from './sqlCompletion';
import type { TableInfo } from './types';

import type { EditorInput } from './workspace';

export type EditorHandle = {
  read: () => EditorInput | undefined;
  focus: () => void;
  forget: (id: string) => void;
};
const syntax = HighlightStyle.define([{ tag: tags.keyword, color: 'var(--syntax-key)' }, { tag: [tags.string, tags.number], color: 'var(--syntax-value)' }, { tag: tags.comment, color: 'var(--muted)', fontStyle: 'italic' }, { tag: tags.operator, color: 'var(--muted)' }]);
const theme = EditorView.theme({ '&': { height: '100%', backgroundColor: 'transparent', color: 'var(--text)' }, '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--mono)', fontSize: '14px', lineHeight: '1.8' }, '.cm-content': { padding: '18px 0', caretColor: 'var(--accent)' }, '.cm-gutters': { background: 'transparent', border: 'none', color: 'var(--faint)' }, '.cm-lineNumbers .cm-gutterElement': { padding: '0 20px 0 18px' }, '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text)' }, '.cm-activeLine': { background: 'var(--editor-line)' }, '&.cm-focused': { outline: 'none' }, '.cm-content ::selection, .cm-content::selection': { background: 'var(--selection) !important' }, '.cm-cursor': { borderLeftColor: 'var(--accent)' }, '.cm-tooltip': { background: 'var(--panel)', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: '6px' } });
const sqlLanguage = (tables: TableInfo[]) => [sql({ dialect: PostgreSQL, upperCaseKeywords: true }), PostgreSQL.language.data.of({ autocomplete: tableCompletionSource(tables) })];
type EditorProps = {
  tabId: string;
  value: string;
  tables: TableInfo[];
  onChange: (value: string) => void;
  onSelection: (selected: boolean) => void;
  onRun: (all: boolean) => void;
};

const SqlEditor = forwardRef<EditorHandle, EditorProps>((props, ref) => {
  const { tabId, value, tables } = props;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  const language = useRef(new Compartment());
  const states = useRef(new Map<string, { state: EditorState; top: number; left: number }>());
  const closed = useRef<string | null>(null);

  useImperativeHandle(ref, () => ({
    read: () => {
      const state = view.current?.state;
      if (!state) return;
      const { from, to } = state.selection.main;
      return { from, to, sql: state.doc.toString() };
    },
    focus: () => view.current?.focus(),
    forget: id => {
      states.current.delete(id);
      if (id === callbacks.current.tabId) closed.current = id;
    },
  }), []);

  useLayoutEffect(() => {
    if (!host.current) return;
    const saved = states.current.get(tabId);
    states.current.delete(tabId);
    const state = saved?.state ?? EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(), history(), highlightActiveLine(), highlightActiveLineGutter(), bracketMatching(),
        closeBrackets(), autocompletion(), language.current.of(sqlLanguage(tables)), syntaxHighlighting(syntax), theme,
        placeholder('Write SQL here or open a table from the sidebar'),
        EditorView.contentAttributes.of({ 'aria-label': 'SQL editor', spellcheck: 'false', autocorrect: 'off', autocapitalize: 'none' }),
        keymap.of([
          { key: 'Mod-Enter', run: () => { callbacks.current.onRun(false); return true; } },
          { key: 'Mod-Shift-Enter', run: () => { callbacks.current.onRun(true); return true; } },
          ...completionKeymap, ...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab,
        ]),
        EditorView.updateListener.of(update => {
          if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
          if (update.selectionSet || update.docChanged) callbacks.current.onSelection(!update.state.selection.main.empty);
        }),
      ],
    });
    const instance = new EditorView({ parent: host.current, state });
    view.current = instance;
    callbacks.current.onSelection(!state.selection.main.empty);
    if (saved) {
      instance.scrollDOM.scrollTop = saved.top;
      instance.scrollDOM.scrollLeft = saved.left;
    }
    return () => {
      if (closed.current !== tabId) states.current.set(tabId, {
        state: instance.state, top: instance.scrollDOM.scrollTop, left: instance.scrollDOM.scrollLeft,
      });
      view.current = null;
      instance.destroy();
    };
    // Each tab owns its document, cursor, selection, and undo stack.
  }, [tabId]);
  useLayoutEffect(() => {
    view.current?.dispatch({ effects: language.current.reconfigure(sqlLanguage(tables)) });
  }, [tabId, tables]);
  return <div className="sql-editor" ref={host} />;
});
export default SqlEditor;
