// The code editor: CodeMirror 6 with Sculta-Pipe highlighting, completions
// (every function the engine knows, with its signature from the language
// reference), and the error line marked.
import { EditorState, Compartment } from "@codemirror/state";
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection,
  highlightSpecialChars, dropCursor, rectangularSelection, crosshairCursor,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { StreamLanguage, syntaxHighlighting, defaultHighlightStyle, bracketMatching, indentOnInput, foldGutter } from "@codemirror/language";
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { linter, lintGutter, setDiagnostics } from "@codemirror/lint";
import { oneDark } from "@codemirror/theme-one-dark";

const KEYWORDS = new Set(["def", "for", "in", "if", "else", "and", "or", "not", "assert", "true", "false", "True", "False", "none", "None", "range"]);
const SELECTORS = new Set(["vertical", "top_rim", "bottom_rim", "outer_rim", "sharp", "seam", "between", "all", "top", "bottom", "sides",
  "x", "y", "z", "min", "center", "max", "front", "back", "left", "right"]);

const sculta = StreamLanguage.define({
  name: "sculta",
  startState: () => ({}),
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.peek() === "#") { stream.skipToEnd(); return "comment"; }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return "string";
    if (stream.match(/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:deg)?/i)) return "number";
    if (stream.match(/^\|/)) return "operator";
    if (stream.match(/^(?:\/\/|[+\-*/%=<>!]=?)/)) return "operator";
    const word = stream.match(/^[A-Za-z_]\w*/);
    if (word) {
      const w = word[0];
      if (KEYWORDS.has(w)) return "keyword";
      if (stream.peek() === "(") return w.startsWith("_") ? "variableName" : "function";
      if (stream.match(/^\s*=(?!=)/, false)) return "definition";
      if (SELECTORS.has(w)) return "atom";
      return "variableName";
    }
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: "#" } },
});

/** name -> "name(args)" from the compact language reference. */
export function signatures(spec) {
  const out = new Map();
  for (const m of spec.matchAll(/\b([a-z_][a-z0-9_]*)\(((?:[^()]|\([^()]*\))*)\)/g)) if (!out.has(m[1])) out.set(m[1], `${m[1]}(${m[2]})`);
  return out;
}

export function createEditor(parent, { doc, onChange, onRun }) {
  let completions = [];
  const theme = new Compartment();
  const complete = (ctx) => {
    const word = ctx.matchBefore(/[A-Za-z_]\w*/);
    if (!word || (word.from === word.to && !ctx.explicit)) return null;
    return { from: word.from, options: completions, validFor: /^\w*$/ };
  };
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(), drawSelection(), dropCursor(),
        EditorState.allowMultipleSelections.of(true), indentOnInput(), syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        bracketMatching(), closeBrackets(), autocompletion({ override: [complete] }), rectangularSelection(), crosshairCursor(),
        highlightActiveLine(), highlightSelectionMatches(), lintGutter(), linter(null),
        keymap.of([
          { key: "Mod-Enter", run: () => { onRun(); return true; } },
          { key: "Shift-Enter", run: () => { onRun(); return true; } },
          ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab,
        ]),
        sculta, theme.of(oneDark),
        EditorView.lineWrapping,
        EditorView.updateListener.of((u) => { if (u.docChanged) onChange(u.state.doc.toString()); }),
      ],
    }),
  });
  return {
    view,
    get value() { return view.state.doc.toString(); },
    set value(text) { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }); },
    setFunctions(names, sigs) {
      completions = names.map((n) => ({ label: n, type: "function", detail: sigs.get(n) ? sigs.get(n).slice(n.length) : "", apply: n }))
        .concat([...SELECTORS].map((n) => ({ label: n, type: "constant", detail: "selector" })));
    },
    /** Mark an error on a 1-based line (null clears). */
    setError(line, message) {
      if (!line) { view.dispatch(setDiagnostics(view.state, [])); return; }
      const ln = view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines));
      view.dispatch(setDiagnostics(view.state, [{ from: ln.from, to: Math.max(ln.from, ln.to), severity: "error", message }]));
    },
    focus() { view.focus(); },
  };
}
