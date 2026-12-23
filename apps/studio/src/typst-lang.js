// Typst support for Monaco: highlighting, brackets/comments, region folding,
// and completions (common functions, snippets, project file paths).

const KEYWORDS = ["let", "set", "show", "import", "include", "if", "else", "for", "in", "while", "return", "break",
  "continue", "context", "as", "not", "and", "or", "none", "auto", "true", "false"];

const FUNCS = [
  ["image", 'image("${1:path}", width: ${2:80%})', "Insert an image"],
  ["figure", "figure(\n  ${1:image(\"path\")},\n  caption: [${2:Caption}],\n) <${3:fig-label}>", "Numbered figure with caption"],
  ["table", "table(\n  columns: ${1:3},\n  table.header[*${2:A}*][*B*][*C*],\n  [${3:1}], [2], [3],\n)", "Table"],
  ["grid", "grid(\n  columns: (${1:1fr, 1fr}),\n  gutter: ${2:1em},\n  [${3:left}], [right],\n)", "Grid layout"],
  ["heading", "heading(level: ${1:1})[${2:Title}]", "Heading"],
  ["outline", "outline()", "Table of contents"],
  ["bibliography", 'bibliography("${1:refs.bib}")', "Bibliography from a .bib or .yml file"],
  ["cite", "cite(<${1:key}>)", "Citation"],
  ["footnote", "footnote[${1:text}]", "Footnote"],
  ["link", 'link("${1:https://}")[${2:text}]', "Hyperlink"],
  ["lorem", "lorem(${1:30})", "Placeholder text"],
  ["pagebreak", "pagebreak()", "Page break"],
  ["colbreak", "colbreak()", "Column break"],
  ["v", "v(${1:1em})", "Vertical space"],
  ["h", "h(${1:1em})", "Horizontal space"],
  ["align", "align(${1:center})[${2:content}]", "Align content"],
  ["block", "block(${1:inset: 8pt, fill: luma(240)})[${2:content}]", "Block container"],
  ["box", "box(${1:inset: 4pt})[${2:content}]", "Inline box"],
  ["columns", "columns(${1:2})[${2:content}]", "Multi-column layout"],
  ["rect", "rect(width: ${1:100%}, fill: ${2:luma(230)})[${3:}]", "Rectangle"],
  ["circle", "circle(radius: ${1:1cm})", "Circle"],
  ["line", "line(length: ${1:100%})", "Line"],
  ["stack", "stack(dir: ${1:ttb}, spacing: ${2:1em}, [${3:a}], [b])", "Stack"],
  ["pad", "pad(${1:x: 1em})[${2:content}]", "Padding"],
  ["place", "place(${1:top + right})[${2:content}]", "Absolutely placed content"],
  ["raw", 'raw("${1:code}", lang: "${2:python}")', "Raw text / code"],
  ["quote", "quote(block: true, attribution: [${1:Who}])[${2:Quote}]", "Quote"],
  ["read", 'read("${1:file.txt}")', "Read a project file as text"],
  ["json", 'json("${1:data.json}")', "Load JSON"],
  ["csv", 'csv("${1:data.csv}")', "Load CSV"],
  ["yaml", 'yaml("${1:data.yml}")', "Load YAML"],
  ["toml", 'toml("${1:data.toml}")', "Load TOML"],
  ["text", "text(${1:fill: red})[${2:text}]", "Styled text"],
  ["strong", "strong[${1:text}]", "Bold"],
  ["emph", "emph[${1:text}]", "Italic"],
  ["underline", "underline[${1:text}]", "Underline"],
  ["highlight", "highlight[${1:text}]", "Highlight"],
  ["smallcaps", "smallcaps[${1:text}]", "Small caps"],
  ["numbering", 'numbering("${1:1.}", ${2:1})', "Format a number"],
  ["counter", "counter(${1:page}).display()", "Counter"],
  ["datetime", "datetime.today().display()", "Today's date"],
  ["measure", "measure(${1:body})", "Measure content"],
];

const SNIPPETS = [
  ["set page", "set page(paper: \"${1:us-letter}\", margin: ${2:1in}, numbering: \"${3:1}\")", "Page setup"],
  ["set text", "set text(font: \"${1:Libertinus Serif}\", size: ${2:11pt}, lang: \"${3:en}\")", "Default text style"],
  ["set par", "set par(justify: ${1:true}, leading: ${2:0.65em})", "Paragraph style"],
  ["set heading", "set heading(numbering: \"${1:1.1}\")", "Numbered headings"],
  ["show heading", "show heading: it => [\n  ${1:#set text(fill: blue)}\n  #it\n]", "Restyle headings"],
  ["show link", "show link: underline", "Underline links"],
  ["let function", "let ${1:name}(${2:arg}) = {\n  ${3:arg}\n}", "Define a function"],
  ["import package", 'import "@preview/${1:package}:${2:0.1.0}": ${3:*}', "Import a Typst Universe package"],
  ["include file", 'include "${1:chapter.typ}"', "Include another .typ file"],
  ["for loop", "for ${1:item} in ${2:items} [\n  ${3:#item}\n]", "Loop"],
  ["if", "if ${1:cond} [\n  ${2:yes}\n] else [\n  ${3:no}\n]", "Conditional"],
];

// Which project files make sense inside which call.
const PATH_CALLS = {
  image: /\.(png|jpe?g|gif|svg|webp)$/i,
  include: /\.typ$/i, import: /\.typ$/i,
  bibliography: /\.(bib|ya?ml)$/i,
  read: /./, json: /\.json$/i, csv: /\.(csv|tsv)$/i, yaml: /\.ya?ml$/i, toml: /\.toml$/i, xml: /\.xml$/i, cbor: /\.cbor$/i,
};

export function registerTypst(monaco, { listFiles, packages = () => [] }) {
  monaco.languages.register({ id: "typst", extensions: [".typ"], aliases: ["Typst"] });

  monaco.languages.setLanguageConfiguration("typst", {
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: [["{", "}"], ["[", "]"], ["(", ")"]],
    autoClosingPairs: [
      { open: "{", close: "}" }, { open: "[", close: "]" }, { open: "(", close: ")" },
      { open: '"', close: '"', notIn: ["string"] }, { open: "$", close: "$", notIn: ["string"] },
    ],
    surroundingPairs: [
      { open: "*", close: "*" }, { open: "_", close: "_" }, { open: "$", close: "$" }, { open: "`", close: "`" },
      { open: "[", close: "]" }, { open: "(", close: ")" }, { open: '"', close: '"' },
    ],
    folding: { markers: { start: /^\s*\/\/\s*#region\b/, end: /^\s*\/\/\s*#endregion\b/ } },
    wordPattern: /(-?\d*\.\d\w*)|([^\`\~\!\@\#\$\%\^\&\*\(\)\=\+\[\{\]\}\\\|\;\:\'\"\,\.\<\>\/\?\s]+)/g,
  });

  monaco.languages.setMonarchTokensProvider("typst", {
    keywords: KEYWORDS,
    tokenizer: {
      root: [
        [/\/\/.*$/, "comment"],
        [/\/\*/, "comment", "@comment"],
        [/^\s*=+\s.*$/, "keyword.heading"],
        [/```/, "string.raw", "@rawblock"],
        [/`[^`]*`/, "string.raw"],
        [/\$/, "string.math", "@math"],
        [/#(let|set|show|import|include|if|else|for|while|return|break|continue|context)\b/, "keyword"],
        [/#[a-zA-Z_][\w-]*(\.[a-zA-Z_][\w-]*)*/, "function"],
        [/<[\w:.-]+>/, "tag"],
        [/@[\w:.-]+/, "tag"],
        [/\*[^*\n]+\*/, "strong"],
        [/\b_[^_\n]+_\b/, "emphasis"],
        [/^\s*([-+]|\d+\.)\s/, "keyword.list"],
        [/\\./, "string.escape"],
        [/"/, "string", "@string"],
        [/\b\d+(\.\d+)?(pt|mm|cm|in|em|fr|%|deg|rad)\b/, "number"],
        [/\b(none|auto|true|false)\b/, "keyword"],
      ],
      comment: [[/[^/*]+/, "comment"], [/\*\//, "comment", "@pop"], [/[/*]/, "comment"]],
      string: [[/[^\\"]+/, "string"], [/\\./, "string.escape"], [/"/, "string", "@pop"]],
      rawblock: [[/```/, "string.raw", "@pop"], [/[^`]+/, "string.raw"], [/`/, "string.raw"]],
      math: [[/\$/, "string.math", "@pop"], [/\\./, "string.escape"], [/"[^"]*"/, "string"], [/#[a-zA-Z_][\w.-]*/, "function"], [/[^$\\"#]+/, "string.math"], [/#/, "string.math"]],
    },
  });

  monaco.languages.registerCompletionItemProvider("typst", {
    triggerCharacters: ["#", '"', "/"],
    provideCompletionItems(model, position) {
      const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const K = monaco.languages.CompletionItemKind, R = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;

      // Inside a path string: image("…, include "…, bibliography("… etc.
      const call = /\b(image|include|import|bibliography|read|json|csv|yaml|toml|xml|cbor)\s*\(?\s*"([^"]*)$/.exec(line);
      if (call) {
        const typed = call[2];
        const range = new monaco.Range(position.lineNumber, position.column - typed.length, position.lineNumber, position.column);
        const filter = PATH_CALLS[call[1]];
        const spec = (p) => p.path ?? `@${p.namespace ?? "preview"}/${p.name}:${p.version}`;
        const pkgs = call[1] === "import" && (typed === "" || typed.startsWith("@") || typed.startsWith("/."))
          ? packages().map((p, i) => ({
            label: spec(p), kind: K.Module, insertText: spec(p), range,
            detail: p.requested ? "built in" : "built in (used by another package)", documentation: p.description,
            sortText: (p.requested ? "0" : "1") + String(i).padStart(3, "0"),
          }))
          : [];
        return {
          suggestions: [...pkgs, ...listFiles().filter((p) => filter.test(p)).map((p) => ({
            label: p, kind: K.File, insertText: p, range, detail: "project file", sortText: "2" + p,
          }))],
        };
      }
      // After '#': functions, keywords and snippets.
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      const afterHash = line.slice(0, word.startColumn - 1).endsWith("#");
      const suggestions = [
        ...FUNCS.map(([label, body, doc]) => ({ label, kind: K.Function, insertText: body, insertTextRules: R, documentation: doc, range })),
        ...SNIPPETS.map(([label, body, doc]) => ({ label, kind: K.Snippet, insertText: body, insertTextRules: R, documentation: doc, range, sortText: "~" + label })),
        ...KEYWORDS.map((k) => ({ label: k, kind: K.Keyword, insertText: k, range, sortText: "~~" + k })),
        ...packages().filter((p) => p.requested).map((p) => ({
          label: `import ${p.name}`, kind: K.Module, range, sortText: "~import " + p.name,
          insertText: p.path ? `import "${p.path}": \${1:${p.names}}` : `import "@${p.namespace ?? "preview"}/${p.name}:${p.version}": \${1:*}`, insertTextRules: R,
          documentation: `${p.description} (built in, works offline)`,
        })),
      ];
      return { suggestions: afterHash || /[(,:]\s*$/.test(line.slice(0, word.startColumn - 1)) ? suggestions : suggestions.filter((s) => s.kind !== K.Keyword) };
    },
  });
}

export const typstTheme = [
  { token: "keyword.heading", foreground: "e5c07b", fontStyle: "bold" },
  { token: "keyword.list", foreground: "c678dd" },
  { token: "keyword", foreground: "c678dd" },
  { token: "function", foreground: "61afef" },
  { token: "string.math", foreground: "56b6c2" },
  { token: "string.raw", foreground: "98c379" },
  { token: "string.escape", foreground: "d19a66" },
  { token: "string", foreground: "98c379" },
  { token: "tag", foreground: "e06c75" },
  { token: "strong", fontStyle: "bold" },
  { token: "emphasis", fontStyle: "italic" },
  { token: "number", foreground: "d19a66" },
  { token: "comment", foreground: "7f848e", fontStyle: "italic" },
];
