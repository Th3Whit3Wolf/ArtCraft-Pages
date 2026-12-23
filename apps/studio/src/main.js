// Studio: Typst documents and Manim (Wanim) animations in one editor.
import * as monaco from "monaco";
import * as store from "./store.js";
import { makeZip, readZip, packText, unpackText } from "./zip.js";
import { prepareImage, toBase64, embedEdits, isImageFile } from "./images.js";
import { registerTypst, typstTheme } from "./typst-lang.js";
import { ManimRunner, QUALITY, scenesInSource, wanimNames, numpyNames, PHYSICS_NAMES, TYPST_NAMES, buildShareHash, decodeShareHash } from "./manim.js";
import { TypstForManim } from "./manim-typst.js";
import { ManimFrames, HELPER_PATH } from "./manim-frames.js";
import { importLine, exampleFor, importInsertLine, universeUrl, specOf, MANIM_HELPER } from "./packages.js";
import { EMBEDDED, embeddedBytes, embeddedJson, embeddedNames, embeddedWorker } from "./assets.js";
import { animateSteps } from "./pptx-steps.js";

const APP_BASE = EMBEDDED ? "" : new URL("./", import.meta.url).href;
self.MonacoEnvironment = {
  getWorker: () => (EMBEDDED ? embeddedWorker("editor.worker.js") : new Worker(new URL("./editor.worker.js", import.meta.url), { type: "module" })),
};

// ------------------------------------------------------------------ helpers
const $ = (id) => document.getElementById(id);
const prefs = {
  get(k, d) { try { const v = localStorage.getItem("studio." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("studio." + k, JSON.stringify(v)); } catch { /* blocked */ } },
};
const debounce = (fn, ms) => { let t; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; d.flush = () => { clearTimeout(t); fn(); }; return d; };
let toastTimer;
function toast(text, ms = 2800) { const el = $("toast"); el.textContent = text; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, ms); }
function download(blob, name) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}
const safeName = (s) => s.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "file";
const ext = (p) => (p.split(".").pop() || "").toLowerCase();
const TEXT_EXT = new Set(["typ", "py", "bib", "yml", "yaml", "json", "toml", "csv", "tsv", "txt", "md", "xml", "svg", "tex", "css", "html", "js", "cff", "csl"]);
const isText = (path) => TEXT_EXT.has(ext(path));
const isFont = (path) => /\.(ttf|otf|ttc|otc)$/i.test(path);
const langOf = (path) => ({ typ: "typst", py: "python" })[ext(path)] ?? "plaintext";
const kb = (n) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

const TEMPLATES = {
  typ: `#set page(paper: "us-letter", margin: 1in, numbering: "1")
#set text(font: "Libertinus Serif", size: 11pt)
#set heading(numbering: "1.")

= My document

Start writing here. Drop or paste an image into this editor to embed it.

$ sum_(n=1)^oo 1 / n^2 = pi^2 / 6 $
`,
  py: `from manim import *


class MyScene(Scene):
    def construct(self):
        title = Text("Hello, Manim")
        formula = MathTex(r"e^{i\\pi} + 1 = 0").next_to(title, DOWN)
        self.play(Write(title))
        self.play(FadeIn(formula, shift=UP))
        self.wait()
`,
  slides: `#import "@preview/touying:0.8.1": *
#import themes.metropolis: *
#import "@preview/cetz:0.5.3"
#import "@preview/fletcher:0.6.0" as fletcher: diagram, node, edge

#show: metropolis-theme.with(
  aspect-ratio: "16-9",
  footer: self => self.info.institution,
  config-info(
    title: [My talk],
    subtitle: [Made with Typst and Touying],
    author: [Your name],
    date: datetime.today(),
    institution: [Your organization],
  ),
)
#set text(font: "Fira Sans", weight: "light", size: 20pt)
#show math.equation: set text(font: "Fira Math")

#title-slide()

= Introduction

== Step by step

Things can appear #pause one click at a time.

#pause

- *Export → PowerPoint* makes a .pptx
- Every step becomes its own slide

#speaker-note[
  Speaker notes go into the PowerPoint file too.
]

== A diagram

#align(center + horizon, diagram(
  node-stroke: 1pt,
  node-inset: 14pt,
  spacing: 5em,
  node((0, 0), [Write], corner-radius: 4pt),
  edge("-|>"),
  node((1, 0), [Compile], corner-radius: 4pt),
  edge("-|>"),
  node((2, 0), [Present], corner-radius: 4pt),
))

== A drawing

#align(center + horizon, cetz.canvas(length: 1.5cm, {
  import cetz.draw: *
  circle((0, 0), radius: 1.6, fill: rgb("#eb811b").lighten(70%), stroke: none)
  line((-2.6, 0), (2.6, 0), mark: (end: ">"))
  line((0, -2), (0, 2), mark: (end: ">"))
  content((1.6, 1.6), $e^(i theta)$)
}))

#focus-slide[
  Questions?
]
`,
  physics: `from manim import *
from manim_physics import *


class FallingShapes(SpaceScene):
    def construct(self):
        walls = VGroup(
            Line([-4, -3.5, 0], [4, -3.5, 0]),
            Line([-4, -3.5, 0], [-4, 3.5, 0]),
            Line([4, -3.5, 0], [4, 3.5, 0]),
        )
        circle = Circle(radius=0.6).set_fill(RED, 1).shift(UP + RIGHT)
        square = Square(side_length=1).rotate(PI / 4).set_fill(YELLOW_A, 1).shift(UP * 3)
        self.add(walls)
        self.play(DrawBorderThenFill(circle), DrawBorderThenFill(square))
        self.make_rigid_body(circle, square)
        self.make_static_body(walls)
        self.wait(4)


class Pendulums(SpaceScene):
    def construct(self):
        pendulum = MultiPendulum(RIGHT, LEFT)
        self.add(pendulum)
        self.make_rigid_body(*pendulum.bobs)
        pendulum.start_swinging()
        self.add(TracedPath(pendulum.bobs[-1].get_center, stroke_color=BLUE))
        self.wait(6)


class Fields(Scene):
    def construct(self):
        charges = [Charge(-1, LEFT + DOWN), Charge(2, RIGHT + DOWN), Charge(-1, UP)]
        self.add(ElectricField(*charges), *charges)
        self.wait()
`,
  bib: `@article{example,
  title = {An Example Article},
  author = {Doe, Jane},
  journal = {Journal of Examples},
  year = {2024},
}
`,
};

// ------------------------------------------------------------------ state
let project = null;            // { id, name, main, tabs, active }
const files = new Map();       // path -> { text?, blob?, model?, dirty }
let tabs = [];
let active = null;
const viewStates = new Map();

// ------------------------------------------------------------------ built-in packages & fonts
// packages/index.json: Typst packages shipped with the app (works offline).
// fonts/extra/index.json: fonts loaded only when a document names them.
const shipped = { packages: [], fonts: {}, typst: "" };
const readJson = (path) => (EMBEDDED ? embeddedJson(path) : fetch(APP_BASE + path).then((r) => (r.ok ? r.json() : null)));
const shippedReady = Promise.all([
  readJson("packages/index.json").then((d) => { shipped.packages = d?.packages ?? []; shipped.typst = d?.typst ?? ""; }).catch(() => {})
    .then(() => { shipped.packages.unshift(MANIM_HELPER); }),
  readJson("fonts/extra/index.json").then((d) => { shipped.fonts = d?.families ?? {}; }).catch(() => {}),
]);
function typSources() {
  return [...files].filter(([p]) => p.endsWith(".typ")).map(([, f]) => (f.model ? f.model.getValue() : f.text ?? ""));
}
function neededExtraFonts() {
  const fams = Object.keys(shipped.fonts);
  if (!fams.length) return [];
  // .py files too: Typst in Manim scenes can name them.
  const py = [...files].filter(([p]) => p.endsWith(".py")).map(([, f]) => (f.model ? f.model.getValue() : f.text ?? ""));
  const text = [...typSources(), ...py].join("\n").toLowerCase();
  return fams.filter((f) => text.includes(f.toLowerCase())).flatMap((f) => shipped.fonts[f].map((file) => ({ family: f, path: `fonts/extra/${file}` })));
}

// ------------------------------------------------------------------ Monaco
registerTypst(monaco, { listFiles: () => [...files.keys()], packages: () => shipped.packages });
monaco.editor.defineTheme("studio", { base: "vs-dark", inherit: true, rules: typstTheme, colors: { "editor.background": "#1e1e1e" } });
const editor = monaco.editor.create($("editor"), {
  model: null, theme: "studio", automaticLayout: true, fontSize: 13.5, minimap: { enabled: false },
  fontFamily: "'Geist Mono', ui-monospace, 'DejaVu Sans Mono', monospace", fontLigatures: false,
  wordWrap: "on", wrappingStrategy: "advanced", scrollBeyondLastLine: false, tabSize: 2, renderWhitespace: "selection",
  folding: true, showFoldingControls: "always", stopRenderingLineAfter: 2000, maxTokenizationLineLength: 5000,
  dropIntoEditor: { enabled: false }, quickSuggestions: { other: true, strings: true, comments: false },
});
let manimCompletions = null;
async function ensureManimCompletions() {
  if (manimCompletions) return;
  manimCompletions = true;
  try {
    const names = [...await wanimNames(), ...PHYSICS_NAMES, ...TYPST_NAMES];
    const npNames = await numpyNames();
    const K = monaco.languages.CompletionItemKind;
    const SELF = ["play", "wait", "add", "remove", "clear", "next_slide", "bring_to_front", "bring_to_back", "add_foreground_mobject", "play_backwards"];
    const SPACE_SCENE = ["make_rigid_body", "make_static_body", "stop_rigidity", "space"];
    monaco.languages.registerCompletionItemProvider("python", {
      triggerCharacters: ["."],
      provideCompletionItems(model, pos) {
        const word = model.getWordUntilPosition(pos);
        const range = new monaco.Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn);
        const before = model.getLineContent(pos.lineNumber).slice(0, word.startColumn - 1);
        if (/\bself\.$/.test(before)) return { suggestions: [...SELF, ...SPACE_SCENE].map((n) => ({ label: n, kind: K.Method, insertText: n, range })) };
        if (/\bnp\.$/.test(before)) return { suggestions: npNames.map((n) => ({ label: n, kind: K.Function, insertText: n, range, detail: "numpy" })) };
        if (/\.$/.test(before)) return { suggestions: [] };
        return {
          suggestions: names.map((n) => ({
            label: n, insertText: n, range, detail: PHYSICS_NAMES.includes(n) ? "manim_physics" : TYPST_NAMES.includes(n) ? "typst_mobject" : "manim",
            kind: /^[A-Z][A-Z0-9_]+$/.test(n) ? K.Constant : /^[A-Z]/.test(n) ? K.Class : K.Function,
          })),
        };
      },
    });
  } catch (e) { manimCompletions = null; console.warn("Manim completions unavailable:", e); }
}

// ------------------------------------------------------------------ log & status
const logEl = $("log");
function setStatus(text, kind = "") { const s = $("status"); s.textContent = text; s.className = "status " + kind; }
function linkify(p, text, defaultPath) {
  let last = 0;
  const re = /\b([\w./-]+\.(?:typ|py)):(\d+)(?::(\d+))?|\bline (\d+)/gi;
  for (const m of text.matchAll(re)) {
    p.append(text.slice(last, m.index));
    const path = m[1] ?? defaultPath, line = +(m[2] ?? m[4]), col = m[3] ? +m[3] : 1;
    const a = document.createElement("a"); a.textContent = m[0];
    a.addEventListener("click", () => reveal(resolveLogPath(path, defaultPath), line, col));
    p.append(a); last = m.index + m[0].length;
  }
  p.append(text.slice(last));
}
// Wanim names the running source "scene.py": map that to the file that ran.
function resolveLogPath(path, fallback) { return files.has(path) ? path : fallback; }
function log(kind, text, { path, hints } = {}) {
  const p = document.createElement("p"); p.className = kind;
  const t = document.createElement("time"); t.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  p.append(t); linkify(p, text, path);
  for (const h of hints ?? []) { const s = document.createElement("span"); s.className = "hint"; s.textContent = "hint: " + h; p.append(s); }
  logEl.append(p);
  while (logEl.childElementCount > 300) logEl.firstElementChild.remove();
  logEl.scrollTop = logEl.scrollHeight;
}
$("log-clear").addEventListener("click", () => logEl.replaceChildren());

// ------------------------------------------------------------------ saving
const pendingSave = new Set();
const saveSoon = debounce(saveNow, 500);
function markDirty(path) { pendingSave.add(path); $("save-state").textContent = "Saving…"; $("save-state").classList.add("dirty"); saveSoon(); }
async function saveNow() {
  const paths = [...pendingSave]; pendingSave.clear();
  try {
    for (const path of paths) {
      const f = files.get(path);
      if (!f) continue;
      if (f.model) f.text = f.model.getValue();
      await store.putFile({ projectId: project.id, path, text: f.text, blob: f.blob });
      f.dirty = false;
    }
    if (project) await store.putProject({ ...project, tabs, active });
    $("save-state").textContent = "Saved"; $("save-state").classList.remove("dirty");
  } catch (e) {
    $("save-state").textContent = "Not saved!";
    log("error", "Couldn't save to browser storage: " + (e?.message ?? e));
  }
  renderTabs();
}
addEventListener("pagehide", () => { if (pendingSave.size) saveSoon.flush(); });
addEventListener("beforeunload", (e) => { if (pendingSave.size) { saveSoon.flush(); e.preventDefault(); } });

// ------------------------------------------------------------------ projects
async function createProject(name, initial = { "main.typ": TEMPLATES.typ, "scene.py": TEMPLATES.py }) {
  const p = { id: crypto.randomUUID(), name, main: Object.keys(initial).find((k) => k.endsWith(".typ")) ?? null, created: Date.now(), tabs: [], active: null };
  await store.putProject(p);
  for (const [path, content] of Object.entries(initial)) {
    await store.putFile(typeof content === "string" ? { projectId: p.id, path, text: content } : { projectId: p.id, path, blob: content });
  }
  return p;
}

async function renderProjectList() {
  const list = (await store.listProjects()).sort((a, b) => a.name.localeCompare(b.name));
  $("project").replaceChildren(...list.map((p) => new Option(p.name, p.id)));
  if (project) $("project").value = project.id;
}

async function openProject(id) {
  if (pendingSave.size) await saveNow();
  await manim.stop();
  for (const f of files.values()) f.model?.dispose();
  files.clear(); viewStates.clear();
  project = await store.getProject(id);
  if (!project) return;
  prefs.set("project", id);
  for (const f of await store.listFiles(id)) files.set(f.path, { text: f.text, blob: f.blob });
  if (!project.main || !files.has(project.main)) project.main = [...files.keys()].find((p) => p.endsWith(".typ")) ?? null;
  tabs = (project.tabs ?? []).filter((p) => files.has(p));
  const start = files.has(project.active) ? project.active : project.main ?? [...files.keys()].sort()[0] ?? null;
  active = null;
  renderProjectList(); renderTree(); renderMainSelect();
  $("typst-pages").replaceChildren(); lastSvg = null;
  await typst.resetProject();
  if (start) openFile(start); else showWelcome();
  compileSoon(50);
}

async function projectAction(act) {
  if (act === "project-new") {
    const name = prompt("Name for the new project:", "Untitled");
    if (!name?.trim()) return;
    const kind = prompt("Start with:\n  1 = Typst document + Manim scene\n  2 = Typst document only\n  3 = Manim scene only\n  4 = Slides (Touying)\n  5 = Physics animation (manim_physics)", "1");
    const initial = kind === "2" ? { "main.typ": TEMPLATES.typ } : kind === "3" ? { "scene.py": TEMPLATES.py }
      : kind === "4" ? { "slides.typ": TEMPLATES.slides } : kind === "5" ? { "scene.py": TEMPLATES.physics } : undefined;
    const p = await createProject(name.trim(), initial);
    await openProject(p.id);
  } else if (act === "project-rename") {
    const name = prompt("Rename project:", project.name);
    if (!name?.trim()) return;
    project.name = name.trim(); await store.putProject(project); renderProjectList();
  } else if (act === "project-duplicate") {
    await saveNow();
    const initial = Object.fromEntries([...files].map(([p, f]) => [p, f.blob ?? (f.model ? f.model.getValue() : f.text)]));
    const p = await createProject(project.name + " copy", initial);
    p.main = project.main; await store.putProject(p);
    await openProject(p.id);
  } else if (act === "project-export") {
    await saveNow();
    const enc = new TextEncoder();
    const list = await Promise.all([...files].map(async ([path, f]) => ({
      path, bytes: f.blob ? new Uint8Array(await f.blob.arrayBuffer()) : enc.encode(f.model ? f.model.getValue() : f.text ?? ""),
    })));
    download(makeZip(list), `${safeName(project.name)}.zip`);
  } else if (act === "project-import") {
    $("zip-input").click();
  } else if (act === "project-delete") {
    if (!confirm(`Delete the project “${project.name}” and all its files? This can't be undone.`)) return;
    await store.deleteProject(project.id);
    const rest = await store.listProjects();
    const next = rest[0] ?? await createProject("My project");
    await openProject(next.id);
  }
}
$("project").addEventListener("change", (e) => openProject(e.target.value));
$("zip-input").addEventListener("change", async (e) => {
  const file = e.target.files[0]; e.target.value = "";
  if (file) await importZip(file);
});
async function importZip(file) {
  try {
    const entries = await readZip(file);
    // Drop a single top-level folder if every entry is inside it.
    const tops = new Set(entries.map((x) => x.path.split("/")[0]));
    const strip = tops.size === 1 && entries.every((x) => x.path.includes("/")) ? [...tops][0].length + 1 : 0;
    const initial = {};
    const dec = new TextDecoder();
    for (const x of entries) {
      const path = x.path.slice(strip);
      if (!path || path.startsWith("__MACOSX/") || /(^|\/)\.DS_Store$/.test(path)) continue;
      initial[path] = isText(path) ? dec.decode(x.bytes) : new Blob([x.bytes]);
    }
    const p = await createProject(file.name.replace(/\.zip$/i, ""), initial);
    p.main = Object.keys(initial).find((k) => k === "main.typ") ?? Object.keys(initial).find((k) => k.endsWith(".typ")) ?? null;
    await store.putProject(p);
    await openProject(p.id);
    toast(`Opened ${Object.keys(initial).length} files from ${file.name}`);
  } catch (err) { log("error", `Couldn't open ${file.name}: ${err?.message ?? err}`); }
}

// ------------------------------------------------------------------ file tree
const FILE_ICON = (p) => isFont(p) ? "Aa" : { typ: "T", py: "Py", bib: "📚", png: "🖼", jpg: "🖼", jpeg: "🖼", gif: "🖼", svg: "🖼", webp: "🖼", csv: "▦", json: "{}", yml: "⚙", yaml: "⚙", toml: "⚙" }[ext(p)] ?? "·";
function renderTree() {
  const ul = $("tree"); ul.replaceChildren();
  const paths = [...files.keys()].sort((a, b) => {
    const da = a.split("/").length, db = b.split("/").length;
    const fa = a.split("/").slice(0, -1).join("/"), fb = b.split("/").slice(0, -1).join("/");
    return fa === fb ? a.localeCompare(b) : fa.localeCompare(fb) || da - db;
  });
  const shownDirs = new Set();
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (shownDirs.has(dir)) continue;
      shownDirs.add(dir);
      const li = document.createElement("li"); li.className = "folder"; li.style.setProperty("--depth", i - 1);
      li.innerHTML = `<span class="ico">▾</span><span class="name"></span>`; li.querySelector(".name").textContent = parts[i - 1];
      ul.append(li);
    }
    const li = document.createElement("li");
    li.dataset.path = path; li.style.setProperty("--depth", parts.length - 1); li.role = "treeitem";
    li.className = path === active ? "active" : "";
    li.innerHTML = `<span class="ico"></span><span class="name"></span>${path === project.main ? '<span class="main-badge" title="Typst compiles this file">main</span>' : ""}<button type="button" class="more" title="File actions">⋯</button>`;
    li.querySelector(".ico").textContent = FILE_ICON(path);
    li.querySelector(".name").textContent = parts.at(-1);
    li.title = path;
    li.addEventListener("click", (e) => { if (!e.target.closest(".more")) openFile(path); });
    li.querySelector(".more").addEventListener("click", (e) => { e.stopPropagation(); fileMenu(path, e.currentTarget); });
    ul.append(li);
  }
}

let floating = null;
function closeFloating() { floating?.remove(); floating = null; }
function fileMenu(path, anchor) {
  closeFloating();
  const m = document.createElement("div"); m.className = "menu-list"; m.style.position = "fixed";
  const r = anchor.getBoundingClientRect(); m.style.left = `${Math.min(r.left, innerWidth - 230)}px`; m.style.top = `${r.bottom + 4}px`;
  const items = [["Rename / move…", () => renameFile(path)], ["Download", () => downloadFile(path)]];
  if (path.endsWith(".typ") && path !== project.main) items.push(["Compile this file (set as main)", () => setMain(path)]);
  if (isImageFile({ name: path }) && files.get(path).blob) {
    items.push(["Insert into document (embedded)", () => insertProjectImage(path, true)]);
    items.push(["Insert into document (by path)", () => insertProjectImage(path, false)]);
  }
  items.push(["Delete…", () => deleteFile(path), "danger"]);
  for (const [label, fn, cls] of items) {
    const b = document.createElement("button"); b.type = "button"; b.textContent = label; if (cls) b.className = cls;
    b.addEventListener("click", () => { closeFloating(); fn(); });
    m.append(b);
  }
  document.body.append(m); floating = m;
}

function setMain(path) {
  project.main = path; store.putProject(project); renderTree(); renderMainSelect(); compileSoon(0);
}
function renderMainSelect() {
  const typs = [...files.keys()].filter((p) => p.endsWith(".typ")).sort();
  $("typst-main").replaceChildren(...(typs.length ? typs.map((p) => new Option(`Main: ${p}`, p)) : [new Option("No .typ file", "")]));
  $("typst-main").value = project.main ?? "";
}
$("typst-main").addEventListener("change", (e) => { if (e.target.value) setMain(e.target.value); });

async function addFile(path, content, { open = true, quiet = false } = {}) {
  path = path.replace(/^\/+/, "").replace(/\\/g, "/");
  if (files.has(path)) {
    if (!quiet && !confirm(`Replace the existing “${path}”?`)) return null;
    files.get(path).model?.dispose(); files.delete(path);
  }
  const entry = typeof content === "string" ? { text: content } : { blob: content };
  files.set(path, entry);
  await store.putFile({ projectId: project.id, path, ...entry });
  typst.update(path);
  if (isFont(path)) typst.fontsChanged();
  if (path.endsWith(".typ") && !project.main) { project.main = path; await store.putProject(project); }
  renderTree(); renderMainSelect();
  if (open) openFile(path);
  compileSoon();
  return path;
}

async function newFile() {
  const name = prompt("New file name (folders with /, e.g. chapters/intro.typ):", "chapter.typ");
  if (!name?.trim()) return;
  const path = name.trim().replace(/^\/+/, "");
  await addFile(path, TEMPLATES[ext(path)] ?? "");
}

async function renameFile(path) {
  const to = prompt("New name or path:", path)?.trim().replace(/^\/+/, "");
  if (!to || to === path) return;
  if (files.has(to)) { toast(`${to} already exists`); return; }
  if (pendingSave.has(path)) await saveNow();
  const f = files.get(path);
  if (f.model) { f.text = f.model.getValue(); f.model.dispose(); f.model = null; }
  files.delete(path); files.set(to, f);
  await store.renameFile(project.id, path, to);
  typst.remove(path); typst.update(to);
  tabs = tabs.map((p) => (p === path ? to : p));
  if (project.main === path) project.main = to;
  if (active === path) { active = null; openFile(to); }
  await store.putProject({ ...project, tabs, active });
  renderTree(); renderTabs(); renderMainSelect(); compileSoon();
}

async function deleteFile(path) {
  if (!confirm(`Delete “${path}”? This can't be undone.`)) return;
  const f = files.get(path);
  f?.model?.dispose(); files.delete(path); pendingSave.delete(path);
  await store.deleteFile(project.id, path);
  typst.remove(path);
  if (isFont(path)) typst.fontsChanged();
  tabs = tabs.filter((p) => p !== path);
  if (project.main === path) project.main = [...files.keys()].find((p) => p.endsWith(".typ")) ?? null;
  if (active === path) { active = null; tabs.length ? openFile(tabs.at(-1)) : showWelcome(); }
  await store.putProject({ ...project, tabs, active });
  renderTree(); renderTabs(); renderMainSelect(); compileSoon();
}

function downloadFile(path) {
  const f = files.get(path);
  const blob = f.blob ?? new Blob([f.model ? f.model.getValue() : f.text ?? ""], { type: "text/plain" });
  download(blob, path.split("/").pop());
}

// Add files from the computer. Zips can become a new project.
async function uploadFiles(list, folder = "") {
  let last = null;
  for (const file of list) {
    if (/\.zip$/i.test(file.name) && confirm(`Open ${file.name} as a new project?\n(Cancel adds the .zip file itself.)`)) { await importZip(file); continue; }
    const path = folder + file.name;
    const content = isText(path) ? await file.text() : file;
    last = await addFile(path, content, { open: false }) ?? last;
  }
  if (last) { openFile(last); toast(list.length > 1 ? `Added ${list.length} files` : `Added ${last}`); }
}
$("upload-input").addEventListener("change", (e) => { uploadFiles([...e.target.files]); e.target.value = ""; });

// ------------------------------------------------------------------ tabs & editor
function modelFor(path) {
  const f = files.get(path);
  if (!f.model) {
    f.model = monaco.editor.createModel(f.text ?? "", langOf(path), monaco.Uri.parse("file:///" + encodeURI(path)));
    f.model.onDidChangeContent(() => onEdit(path));
  }
  return f.model;
}
function onEdit(path) {
  const f = files.get(path);
  if (!f) return;
  f.dirty = true;
  markDirty(path);
  typst.touch(path);
  if (path.endsWith(".typ") || !path.endsWith(".py")) compileSoon();
  if (path.endsWith(".py")) { updateSceneListSoon(); if ($("manim-auto").checked) autoRunSoon(); if (manimFrames.usesFile(path)) refreshManimSoon(); }
}

function openFile(path) {
  if (!files.has(path)) return;
  if (active && files.get(active)?.model) viewStates.set(active, editor.saveViewState());
  active = path;
  if (!tabs.includes(path)) tabs.push(path);
  const f = files.get(path);
  $("welcome").hidden = true;
  if (f.blob && !isText(path)) {
    $("editor").hidden = true; $("viewer").hidden = false;
    showViewer(path, f.blob);
  } else {
    $("viewer").hidden = true; $("editor").hidden = false;
    editor.setModel(modelFor(path));
    const vs = viewStates.get(path); if (vs) editor.restoreViewState(vs);
    editor.focus();
  }
  if (path.endsWith(".py")) { showPanel("manim"); updateSceneList(); ensureManimCompletions(); }
  else if (path.endsWith(".typ")) showPanel("typst");
  renderTabs(); renderTree();
  store.putProject({ ...project, tabs, active }).catch(() => {});
}
function showWelcome() { active = null; $("editor").hidden = true; $("viewer").hidden = true; $("welcome").hidden = false; editor.setModel(null); renderTabs(); renderTree(); }
let viewerUrl = null;
function showViewer(path, blob) {
  if (viewerUrl) URL.revokeObjectURL(viewerUrl);
  const v = $("viewer"); v.replaceChildren();
  if (isImageFile({ name: path, type: blob.type })) {
    viewerUrl = URL.createObjectURL(blob);
    const img = new Image(); img.src = viewerUrl; img.alt = path;
    const meta = document.createElement("div"); meta.className = "meta";
    img.onload = () => { meta.textContent = `${img.naturalWidth}×${img.naturalHeight} · ${kb(blob.size)} · use the ⋯ menu to insert it`; };
    v.append(img, meta);
  } else {
    const p = document.createElement("p"); p.className = "placeholder";
    p.textContent = isFont(path) ? `Font file (${kb(blob.size)}): Typst can use it by its family name, e.g. #set text(font: "…").`
      : `Binary file (${kb(blob.size)}). Typst documents can read it with read("${path}", encoding: none).`;
    v.append(p);
  }
}
function closeTab(path) {
  if (active === path && files.get(path)?.model) viewStates.set(path, editor.saveViewState());
  tabs = tabs.filter((p) => p !== path);
  if (active === path) { active = null; tabs.length ? openFile(tabs.at(-1)) : showWelcome(); }
  renderTabs();
  store.putProject({ ...project, tabs, active }).catch(() => {});
}
function renderTabs() {
  $("tabs").replaceChildren(...tabs.map((path) => {
    const t = document.createElement("div");
    t.className = "tab" + (path === active ? " active" : "") + (files.get(path)?.dirty ? " dirty" : "");
    t.role = "tab"; t.title = path;
    t.innerHTML = `<span class="name"></span><button type="button" class="close" title="Close">×</button>`;
    t.querySelector(".name").textContent = path.split("/").pop();
    t.addEventListener("click", (e) => { if (!e.target.closest(".close")) openFile(path); });
    t.addEventListener("auxclick", (e) => { if (e.button === 1) closeTab(path); });
    t.querySelector(".close").addEventListener("click", () => closeTab(path));
    return t;
  }));
}
function reveal(path, line, col = 1) {
  if (!path || !files.has(path)) return;
  openFile(path);
  if (!files.get(path).model) return;
  editor.setSelection(new monaco.Range(line, col, line, col));
  editor.revealLineInCenter(line);
  editor.focus();
}

// ------------------------------------------------------------------ Typst
const typst = {
  worker: null, seq: 0, pending: new Map(), stale: new Set(), fontsKey: "", loadedFonts: "",
  call(msg, transfer = []) {
    return new Promise((resolve) => {
      const id = ++this.seq; this.pending.set(id, resolve);
      this.worker.postMessage({ id, ...msg }, transfer);
    });
  },
  start() {
    this.worker = EMBEDDED ? embeddedWorker("typst.worker.js") : new Worker(new URL("./typst.worker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = (e) => { const r = this.pending.get(e.data.id); this.pending.delete(e.data.id); r?.(e.data); };
    this.worker.onerror = (e) => log("error", "Typst worker failed to start: " + (e.message ?? e));
    this.ready = (async () => {
      const init = { type: "init", base: APP_BASE, fonts: [] }, transfer = [];
      if (EMBEDDED) {
        // Single file: hand the worker the compiler, fonts and packages from this page.
        const fontNames = embeddedNames("fonts/").filter((n) => /^fonts\/[^/]+\.(ttf|otf)$/i.test(n));
        const pkgNames = embeddedNames("packages/").filter((n) => n.endsWith(".tar.gz"));
        init.embedded = {
          compiler: await embeddedBytes("wasm/typst_ts_web_compiler_bg.wasm", false),
          renderer: await embeddedBytes("wasm/typst_ts_renderer_bg.wasm", false),
          fonts: await Promise.all(fontNames.map((n) => embeddedBytes(n, false))),
          packages: Object.fromEntries(await Promise.all(pkgNames.map(async (n) => [n.slice(9).replace(/\.tar\.gz$/, ""), await embeddedBytes(n, false)]))),
        };
        transfer.push(init.embedded.compiler.buffer, init.embedded.renderer.buffer, ...init.embedded.fonts.map((f) => f.buffer),
          ...Object.values(init.embedded.packages).map((b) => b.buffer));
      }
      const r = await this.call(init, transfer);
      if (!r.ok) log("error", "Typst failed to start: " + r.error);
      return r;
    })();
  },
  // Project font files, plus the built-in extra fonts (Fira…) a document names.
  keyNow() {
    const list = [...files].filter(([p, f]) => isFont(p) && f.blob);
    return list.map(([p, f]) => p + ":" + f.blob.size).join("|") + "||" + [...new Set(neededExtraFonts().map((e) => e.family))].join("|");
  },
  async fontsList() {
    const list = [...files].filter(([p, f]) => isFont(p) && f.blob);
    const extra = neededExtraFonts();
    this.fontsKey = this.keyNow();
    this.extraFamilies = [...new Set(extra.map((e) => e.family))];
    const own = await Promise.all(list.map(async ([, f]) => new Uint8Array(await f.blob.arrayBuffer())));
    // Extra fonts: URLs for the worker to fetch, or (single file) their bytes.
    const more = EMBEDDED ? await Promise.all(extra.map((e) => embeddedBytes(e.path))) : extra.map((e) => APP_BASE + e.path);
    this.ownFonts = own.length;
    return [...own, ...more];
  },
  async ensureFonts() {
    await this.ready; await shippedReady;
    if (this.keyNow() === this.loadedFonts) return;
    await this.fontsChanged(true);
  },
  async entry(path) {
    const f = files.get(path);
    if (!f) return null;
    if (f.blob && !isText(path)) return { path, bytes: new Uint8Array(await f.blob.arrayBuffer()) };
    if (f.blob) return { path, text: await f.blob.text() };
    return { path, text: f.model ? f.model.getValue() : f.text ?? "" };
  },
  async resetProject() {
    if (!this.worker) this.start();
    await this.ready; await shippedReady;
    if (this.keyNow() !== this.loadedFonts) await this.fontsChanged(true);
    const set = (await Promise.all([...files.keys()].filter((p) => !isFont(p)).map((p) => this.entry(p)))).filter(Boolean);
    set.push(...manimFrames.entries());
    await this.call({ type: "sync", set, remove: this.known ? [...this.known].filter((p) => !files.has(p)) : [] });
    this.known = new Set(files.keys());
    this.stale.clear();
  },
  touch(path) { this.stale.add(path); },
  update(path) { if (!isFont(path)) this.stale.add(path); },
  remove(path) { this.stale.delete(path); this.ready?.then(() => this.call({ type: "sync", remove: [path] })); this.known?.delete(path); },
  async fontsChanged(quiet = false) {
    await this.ready;
    const fonts = await this.fontsList();
    if (this.fontsKey === this.loadedFonts) return;
    await this.call({ type: "fonts", fonts });
    this.loadedFonts = this.fontsKey;
    const own = this.ownFonts ?? 0;
    const what = [own ? `${own} from this project` : "", ...this.extraFamilies].filter(Boolean).join(", ");
    if (what) log("info", `Fonts loaded: ${what}`);
    if (!quiet) compileSoon();
  },
  async query(selector, field) {
    await this.flush();
    const r = await this.call({ type: "query", main: project.main, selector, field });
    if (!r.ok) throw new Error(r.error);
    return r.value;
  },
  async flush() {
    await this.ready;
    if (!this.stale.size) return;
    const paths = [...this.stale]; this.stale.clear();
    const set = (await Promise.all(paths.map((p) => this.entry(p)))).filter(Boolean);
    for (const p of paths) this.known?.add(p);
    await this.call({ type: "sync", set });
  },
  async compile(format) {
    await this.flush();
    return this.call({ type: "compile", main: project.main, format });
  },
};

// Typst in Manim (Typst/MathTypst mobjects) and Manim in Typst (scene pictures).
const typstForManim = new TypstForManim(async (text) => {
  await typst.ensureFonts();
  await typst.flush();
  const r = await typst.call({ type: "snippet", text });
  return r.ok ? r : { error: r.error };
});
const manimFrames = new ManimFrames({
  render: (opts) => manim.renderOffscreen({ ...opts, quality: $("manim-quality").value || "-qm" }),
  readFile: (path) => { const f = files.get(path); return f && !f.blob ? (f.model ? f.model.getValue() : f.text ?? "") : null; },
  sync: async ({ set, remove }) => { await typst.ready; await typst.call({ type: "sync", set, remove }); },
  log: (kind, text) => log(kind, text),
  status: (text) => setStatus(text, "busy"),
});

let compiling = false, compileAgain = false, lastSvg = null, zoom = prefs.get("zoom", "fit");
const compileSoon = debounce(() => { if ($("opt-autocompile").checked) compileNow(); }, 350);
async function compileNow() {
  if (!project?.main) {
    $("typst-placeholder").hidden = false; $("typst-pages").replaceChildren();
    return;
  }
  if (compiling) { compileAgain = true; return; }
  compiling = true;
  $("typst-pages").classList.add("stale");
  setStatus("Compiling…", "busy");
  try {
    await typst.ensureFonts();
    const res = await typst.compile("vector");
    if (!res.ok) throw new Error(res.error);
    showDiagnostics(res.diagnostics);
    const errors = res.diagnostics.filter((d) => d.severity === "error").length;
    const warnings = res.diagnostics.length - errors;
    if (res.svg) { renderSvg(res.svg); $("typst-pages").classList.remove("stale"); }
    setStatus(errors ? `${errors} error${errors > 1 ? "s" : ""}` : `Compiled in ${res.ms + (res.renderMs ?? 0)} ms${warnings ? ` · ${warnings} warning${warnings > 1 ? "s" : ""}` : ""}`, errors ? "err" : warnings ? "warn" : "ok");
    // Manim scenes the document shows: render what's new, then compile again.
    if (await refreshManim()) {
      setStatus("Compiling…", "busy");
      const again = await typst.compile("vector");
      if (again.ok) {
        showDiagnostics(again.diagnostics);
        if (again.svg) renderSvg(again.svg);
        const errs = again.diagnostics.filter((d) => d.severity === "error").length;
        setStatus(errs ? `${errs} error${errs > 1 ? "s" : ""}` : `Compiled in ${again.ms + (again.renderMs ?? 0)} ms`, errs ? "err" : "ok");
      }
    }
  } catch (e) {
    setStatus("Error", "err"); log("error", "Typst: " + (e?.message ?? e));
  } finally {
    compiling = false;
    if (compileAgain) { compileAgain = false; compileNow(); }
  }
}

// ------------------------------------------------------------------ Manim in Typst
async function refreshManim() {
  if (!project?.main || !manimFrames.wanted(typSources())) return false;
  let requests;
  try { requests = await typst.query("<studio-manim>", "value"); } catch { return false; }
  return manimFrames.update(requests);
}
const refreshManimSoon = debounce(() => compileSoon(), 1500);

let lastDiagKey = "";
function packageHints(d) {
  const m = /searched for @(\w+)\/([\w-]+):([\d.]+)|@(\w+)\/([\w-]+):([\d.]+)/.exec(d.message);
  if (!m || !/package|download|registry|network|not found/i.test(d.message)) return;
  const name = m[2] ?? m[5];
  const have = shipped.packages.filter((p) => p.name === name).map(specOf);
  d.hints = [...(d.hints ?? []), have.length
    ? `built in (works offline): ${have.join(", ")}. Use that version, or connect to the internet for others.`
    : `${name} isn't built into Studio and packages.typst.org couldn't be reached. To build it in, add it to apps/studio/packages.txt.`];
}
function showDiagnostics(diags) {
  for (const d of diags) if (d.severity === "error") packageHints(d);
  const byPath = new Map();
  for (const d of diags) {
    if (d.package || !d.start) continue;
    if (!byPath.has(d.path)) byPath.set(d.path, []);
    byPath.get(d.path).push({
      severity: d.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
      message: d.message + (d.hints?.length ? "\n" + d.hints.map((h) => "hint: " + h).join("\n") : ""),
      startLineNumber: d.start.line, startColumn: d.start.col,
      endLineNumber: d.end.line, endColumn: Math.max(d.end.col, d.start.line === d.end.line ? d.start.col + 1 : d.end.col),
      source: "typst",
    });
  }
  for (const [path, f] of files) if (f.model) monaco.editor.setModelMarkers(f.model, "typst", byPath.get(path) ?? []);
  const key = JSON.stringify(diags.map((d) => [d.path, d.start, d.message]));
  if (key === lastDiagKey) return;
  lastDiagKey = key;
  for (const d of diags) {
    const where = d.package ? `${d.package}/${d.path}` : d.start ? `${d.path}:${d.start.line}:${d.start.col}` : d.path;
    log(d.severity === "error" ? "error" : "warning", `${where ? where + " " : ""}${d.severity}: ${d.message}`, { path: d.path, hints: d.hints });
  }
}

// Preview: the renderer's SVG, minus its script and any event handlers.
function sanitizeSvg(svgText) {
  const doc = new DOMParser().parseFromString(svgText, "text/html");
  const svg = doc.querySelector("svg");
  if (!svg) return null;
  svg.querySelectorAll("script").forEach((n) => n.remove());
  for (const el of svg.querySelectorAll("*")) {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name) || (/href$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
    }
    if (el.tagName.toLowerCase() === "a") { el.setAttribute("target", "_blank"); el.setAttribute("rel", "noopener"); }
  }
  return svg;
}
function renderSvg(svgText) {
  const svg = sanitizeSvg(svgText);
  if (!svg) return;
  lastSvg = svgText;
  $("typst-placeholder").hidden = true;
  const view = $("typst-view"), top = view.scrollTop;
  const node = document.importNode(svg, true);
  $("typst-pages").replaceChildren(node);
  applyZoom();
  view.scrollTop = top;
}
function applyZoom() {
  const svg = $("typst-pages").querySelector("svg");
  if (!svg) return;
  const w = parseFloat(svg.getAttribute("data-width") || svg.getAttribute("width"));
  if (zoom === "fit") { svg.style.width = "100%"; svg.style.maxWidth = "none"; }
  else { svg.style.width = `${w * 1.3333 * zoom}px`; svg.style.maxWidth = "none"; }
  $("zoom-fit").textContent = zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`;
}
function setZoom(z) { zoom = z; prefs.set("zoom", z); applyZoom(); }
function currentScale() {
  const svg = $("typst-pages").querySelector("svg");
  if (!svg) return 1;
  return svg.getBoundingClientRect().width / (parseFloat(svg.getAttribute("data-width")) * 1.3333);
}
$("zoom-in").addEventListener("click", () => setZoom(Math.min(4, Math.round((currentScale() * 1.2) * 20) / 20)));
$("zoom-out").addEventListener("click", () => setZoom(Math.max(0.2, Math.round((currentScale() / 1.2) * 20) / 20)));
$("zoom-fit").addEventListener("click", () => setZoom("fit"));
$("typst-compile").addEventListener("click", () => compileNow());
$("opt-autocompile").checked = prefs.get("autocompile", true);
$("opt-autocompile").addEventListener("change", (e) => { prefs.set("autocompile", e.target.checked); if (e.target.checked) compileNow(); });
$("opt-embed").checked = prefs.get("embed", true);
$("opt-embed").addEventListener("change", (e) => prefs.set("embed", e.target.checked));
$("opt-maxdim").value = String(prefs.get("maxdim", 1600));
$("opt-maxdim").addEventListener("change", (e) => prefs.set("maxdim", +e.target.value));
$("opt-dpi").value = String(prefs.get("dpi", 2));
$("opt-dpi").addEventListener("change", (e) => prefs.set("dpi", +e.target.value));
$("opt-pptx-vector").checked = prefs.get("pptx-vector", false);
$("opt-pptx-vector").addEventListener("change", (e) => prefs.set("pptx-vector", e.target.checked));
$("opt-pptx-steps").value = prefs.get("pptx-steps", "fade");
$("opt-pptx-steps").addEventListener("change", (e) => prefs.set("pptx-steps", e.target.value));
$("opt-pptx-transition").checked = prefs.get("pptx-transition", false);
$("opt-pptx-transition").addEventListener("change", (e) => prefs.set("pptx-transition", e.target.checked));

async function exportAs(kind) {
  if (!project.main) { toast("There's no .typ file to export"); return; }
  const base = safeName(project.main.replace(/\.typ$/, "").split("/").pop() === "main" ? project.name : project.main.replace(/\.typ$/, ""));
  if (kind === "pdf") {
    if (await refreshManim()) await compileNow();
    setStatus("Making PDF…", "busy");
    const res = await typst.compile("pdf");
    if (!res.ok || !res.pdf) { setStatus("PDF failed", "err"); if (res.diagnostics) showDiagnostics(res.diagnostics); else log("error", res.error); return; }
    download(new Blob([res.pdf], { type: "application/pdf" }), base + ".pdf");
    setStatus(`PDF saved (${kb(res.pdf.byteLength)})`, "ok");
    return;
  }
  while (compiling) await new Promise((r) => setTimeout(r, 50));
  await compileNow();
  if (!lastSvg) { toast("Fix the errors first"); return; }
  if (kind === "svg") {
    let text = lastSvg.replace(/<script\b[\s\S]*?<\/script>/gi, "");
    if (new DOMParser().parseFromString(text, "image/svg+xml").querySelector("parsererror")) {
      const svg = sanitizeSvg(lastSvg);
      svg.querySelectorAll("foreignObject").forEach((n) => n.remove());
      text = new XMLSerializer().serializeToString(svg);
    }
    download(new Blob([text], { type: "image/svg+xml" }), base + ".svg");
    return;
  }
  const pages = splitPages(lastSvg);
  if (kind === "png") {
    const scale = prefs.get("dpi", 2);
    const out = [];
    for (let i = 0; i < pages.length; i++) {
      setStatus(`Rendering page ${i + 1} of ${pages.length}…`, "busy");
      out.push({ path: `${base}-page-${String(i + 1).padStart(2, "0")}.png`, bytes: await rasterize(pages[i], scale) });
    }
    if (out.length === 1) download(new Blob([out[0].bytes], { type: "image/png" }), `${base}.png`);
    else download(makeZip(out), `${base}-pages.zip`);
    setStatus(`${out.length} page${out.length > 1 ? "s" : ""} exported`, "ok");
    return;
  }
  if (kind === "pptx") {
    try {
      const { notes, groups } = await slideStructure(pages.length);
      const vector = prefs.get("pptx-vector", false);
      const slides = [];
      for (let i = 0; i < pages.length; i++) {
        setStatus(`Rendering slide ${i + 1} of ${pages.length}…`, "busy");
        const pg = pages[i];
        slides.push({ w: pg.w, h: pg.h, svg: pg.svg, notes: notes[i] ?? "", alt: pg.text.slice(0, 900) || `Slide ${i + 1}`,
          png: vector ? null : await rasterize(pg, 2560 / pg.w) });
      }
      setStatus("Making the PowerPoint file…", "busy");
      // eslint-disable-next-line no-undef
      const { buildPptx } = __SINGLE_FILE__ ? await import("./pptx.js") : await import(new URL("./pptx.js", import.meta.url).href);
      let blob = await buildPptx({ slides, title: project.name, vector });
      const steps = await withSteps(blob, groups, slides.length);
      download(steps.blob, base + ".pptx");
      setStatus(`PowerPoint saved: ${steps.summary} (${kb(steps.blob.size)})`, "ok");
    } catch (e) { setStatus("PowerPoint export failed", "err"); log("error", "PowerPoint export: " + (e?.message ?? e)); console.error(e); }
    return;
  }
  if (kind === "pptx-editable") return exportEditable(base, pages.length);
}

// Steps (#pause) as click animations, or as separate slides, per the ⚙ setting.
async function withSteps(blob, groups, pageCount) {
  const mode = prefs.get("pptx-steps", "fade");
  const transition = prefs.get("pptx-transition", false) ? "fade" : "none";
  const stepped = groups.filter((g) => g.length > 1).length;
  if ((mode === "separate" || !stepped) && transition === "none") {
    return { blob, summary: `${pageCount} slide${pageCount > 1 ? "s" : ""}` };
  }
  const res = await animateSteps(blob, mode === "separate" ? [] : groups, { effect: mode === "appear" ? "appear" : "fade", durationMs: 300, transition });
  return { blob: res.blob, summary: `${res.slides} slide${res.slides > 1 ? "s" : ""}${res.clicks ? `, ${res.clicks} click step${res.clicks > 1 ? "s" : ""}` : ""}` };
}

// ------------------------------------------------------------------ editable PowerPoint (TJC-LP Typst fork)
const pptxx = {
  worker: null, seq: 0, pending: new Map(), ready: null, available: null,
  async isAvailable() {
    if (this.available !== null) return this.available;
    if (EMBEDDED) this.available = embeddedNames("pptx/").length > 0;
    else this.available = await fetch(APP_BASE + "pptx/studio_pptx_bg.wasm", { method: "HEAD" }).then((r) => r.ok, () => false);
    return this.available;
  },
  call(msg, transfer = []) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, (r) => (r.ok ? resolve(r) : reject(new Error(r.error))));
      this.worker.postMessage({ id, ...msg }, transfer);
    });
  },
  start() {
    this.worker = EMBEDDED ? embeddedWorker("pptx.worker.js") : new Worker(new URL("./pptx.worker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = (e) => { const r = this.pending.get(e.data.id); this.pending.delete(e.data.id); r?.(e.data); };
    this.ready = (async () => this.call({ type: "init", wasm: EMBEDDED ? await embeddedBytes("pptx/studio_pptx_bg.wasm", false) : APP_BASE + "pptx/studio_pptx_bg.wasm" }))();
    return this.ready;
  },
};
async function standardFonts() {
  if (EMBEDDED) return Promise.all(embeddedNames("fonts/").filter((n) => /^fonts\/[^/]+\.(ttf|otf)$/i.test(n)).map((n) => embeddedBytes(n)));
  const list = (await readJson("fonts/index.json").catch(() => null))?.text ?? [];
  return Promise.all(list.map(async (f) => new Uint8Array(await (await fetch(APP_BASE + "fonts/" + f)).arrayBuffer())));
}
async function exportEditable(base, pageCount) {
  if (!(await pptxx.isAvailable())) {
    toast("The editable PowerPoint export isn't in this build of Studio (it needs Rust at build time)", 5000);
    return;
  }
  try {
    setStatus("Loading the PowerPoint exporter…", "busy");
    if (!pptxx.worker) await pptxx.start(); else await pptxx.ready;
    setStatus("Preparing fonts and packages…", "busy");
    // Fonts: Typst's standard ones, the extra ones the document names, the project's.
    const own = await typst.fontsList();
    const fonts = [...await standardFonts(), ...await Promise.all(own.map(async (f) => (typeof f === "string" ? new Uint8Array(await (await fetch(f)).arrayBuffer()) : f)))];
    await pptxx.call({ type: "fonts", key: typst.keyNow(), fonts });
    const used = await typst.call({ type: "packages-used" });
    if (used.ok) await pptxx.call({ type: "packages", packages: used.packages });
    const enc = new TextEncoder();
    const list = await Promise.all([...files].filter(([p]) => !isFont(p)).map(async ([path, f]) => ({
      path, bytes: f.blob ? new Uint8Array(await f.blob.arrayBuffer()) : enc.encode(f.model ? f.model.getValue() : f.text ?? ""),
    })));
    for (const e of manimFrames.entries()) list.push({ path: e.path, bytes: e.bytes ?? enc.encode(e.text) });
    setStatus("Making the PowerPoint file…", "busy");
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const res = await pptxx.call({ type: "export", files: list, main: project.main, today, timestamp: now.toISOString().replace(/\.\d+Z$/, "Z"), ppi: 192 });
    for (const w of res.warnings ?? []) log("warning", `PowerPoint: ${w.message}`, { hints: w.hints });
    let blob = new Blob([res.bytes], { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
    const entries = await readZip(blob);
    const slideCount = entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.path)).length;
    const { groups } = await slideStructure(pageCount);
    let summary = `${slideCount} slides`;
    if (slideCount === pageCount) ({ blob, summary } = await withSteps(blob, groups, slideCount));
    else if (groups.some((g) => g.length > 1)) log("info", "PowerPoint: the deck has more slides than the document has pages (a long table on a template?), so steps stay separate slides.");
    // Fonts aren't embedded: say which ones the deck names.
    const dec = new TextDecoder(), fams = new Set();
    for (const e of entries) if (/^ppt\/slides\/slide\d+\.xml$/.test(e.path)) for (const m of dec.decode(e.bytes).matchAll(/typeface="([^"+][^"]*)"/g)) fams.add(m[1]);
    if (fams.size) log("info", `PowerPoint names these fonts (not embedded; install them where the deck is shown): ${[...fams].sort().join(", ")}`);
    download(blob, base + ".pptx");
    setStatus(`Editable PowerPoint saved: ${summary} (${kb(blob.size)}, ${((res.ms ?? 0) / 1000).toFixed(1)} s)`, "ok");
  } catch (e) {
    setStatus("PowerPoint export failed", "err");
    log("error", "Editable PowerPoint: " + (e?.message ?? e));
    console.error(e);
  }
}

// The document SVG, one standalone SVG per page: the page's own drawing plus
// only the shared definitions (glyphs, clip paths, images) it uses.
function splitPages(svgText) {
  const doc = sanitizeSvg(svgText);
  const ns = "http://www.w3.org/2000/svg";
  const defs = [...doc.children].filter((n) => !n.matches("g.typst-page"));
  const byId = new Map();
  for (const d of defs) for (const el of [d, ...d.querySelectorAll("[id]")]) if (el.id) byId.set(el.id, el);
  const refsIn = (el) => {
    const ids = new Set();
    const html = el.outerHTML;
    for (const m of html.matchAll(/(?:href="#|url\(#)([^")]+)/g)) ids.add(m[1]);
    return ids;
  };
  return [...doc.querySelectorAll("g.typst-page")].map((g) => {
    const w = +g.dataset.pageWidth, h = +g.dataset.pageHeight;
    const text = [...g.querySelectorAll("foreignObject")].map((f) => f.textContent).join(" ").replace(/\s+/g, " ").trim();
    const page = g.cloneNode(true);
    page.querySelectorAll("foreignObject").forEach((n) => n.remove());
    page.setAttribute("transform", "translate(0, 0)");
    // Definitions the page uses, and the ones those use.
    const keep = new Set(), todo = [...refsIn(page)];
    while (todo.length) {
      const id = todo.pop();
      if (keep.has(id) || !byId.has(id)) continue;
      keep.add(id);
      todo.push(...refsIn(byId.get(id)));
    }
    const out = document.createElementNS(ns, "svg");
    out.setAttributeNS("http://www.w3.org/2000/xmlns/", "xmlns:xlink", "http://www.w3.org/1999/xlink");
    out.setAttribute("viewBox", `0 0 ${w} ${h}`);
    out.setAttribute("width", `${w}pt`); out.setAttribute("height", `${h}pt`);
    for (const d of defs) {
      if (d.tagName.toLowerCase() === "style") { out.append(d.cloneNode(true)); continue; }
      if (d.tagName.toLowerCase() !== "defs") { if (!d.id || keep.has(d.id)) out.append(d.cloneNode(true)); continue; }
      const nd = d.cloneNode(false);
      for (const c of d.children) if (!c.id || keep.has(c.id)) nd.append(c.cloneNode(true));
      if (nd.childElementCount) out.append(nd);
    }
    out.append(page);
    return { w, h, text, svg: new XMLSerializer().serializeToString(out) };
  });
}
async function rasterize(page, scale) {
  const W = Math.round(page.w * scale), H = Math.round(page.h * scale);
  const sized = page.svg.replace(/width="[^"]*pt" height="[^"]*pt"/, `width="${W}" height="${H}"`);
  const url = URL.createObjectURL(new Blob([sized], { type: "image/svg+xml" }));
  try {
    const img = new Image(); img.src = url; await img.decode();
    const c = Object.assign(document.createElement("canvas"), { width: W, height: H });
    const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); ctx.drawImage(img, 0, 0, W, H);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    return new Uint8Array(await blob.arrayBuffer());
  } finally { URL.revokeObjectURL(url); }
}
// Per page: speaker notes, and which pages are steps of one slide (groups of
// 1-based page numbers), from Touying's or Polylux's pdfpc metadata.
async function slideStructure(count) {
  const notes = new Array(count).fill("");
  let groups = Array.from({ length: count }, (_, i) => [i + 1]);
  const add = (idx, note) => { if (note && idx >= 0 && idx < count) notes[idx] = notes[idx] ? notes[idx] + "\n\n" + note : note; };
  try {
    const files = await typst.query("<pdfpc-file>", "value");
    const pages = files?.[0]?.pages;
    if (Array.isArray(pages) && pages.length) {
      // A slide's steps (#pause) are pages with overlay > 0 after its first page:
      // each of them gets the slide's notes.
      groups = [];
      for (const pg of [...pages].sort((a, b) => a.idx - b.idx)) {
        if (!groups.length || !(pg.overlay > 0)) groups.push([]);
        groups.at(-1).push(pg);
      }
      for (const g of groups) {
        const text = [...new Set(g.map((pg) => pg.note).filter(Boolean))].join("\n\n");
        for (const pg of g) add(pg.idx, text);
      }
      return { notes, groups: groups.map((g) => g.map((pg) => pg.idx + 1).filter((n) => n <= count)).filter((g) => g.length) };
    }
  } catch { /* no touying */ }
  try {
    // Polylux, Sanor and others: per page, an Idx (0-based page) and an Overlay
    // (0 on a slide's first step, then 1, 2…), plus Notes. A page with
    // Overlay > 0 is a later step of the slide before it.
    const items = await typst.query("<pdfpc>", "value");
    if (Array.isArray(items) && items.length) {
      const info = new Map();
      let idx = -1;
      for (const it of items) {
        if (it?.t === "Idx") { idx = +it.v; if (!info.has(idx)) info.set(idx, { overlay: null, notes: [] }); }
        else if (idx < 0) continue;
        else if (it?.t === "Overlay") info.get(idx).overlay = +it.v;
        else if (it?.t === "Note") info.get(idx).notes.push(typeof it.v === "string" ? it.v : JSON.stringify(it.v));
      }
      if (info.size) {
        groups = [];
        for (let i = 0; i < count; i++) {
          const pg = info.get(i);
          if (!groups.length || !pg || !(pg.overlay > 0)) groups.push([]);
          groups.at(-1).push(i + 1);
        }
        // A slide's notes go with all its steps.
        for (const g of groups) {
          const text = [...new Set(g.flatMap((n) => info.get(n - 1)?.notes ?? []))].join("\n\n");
          for (const n of g) add(n - 1, text);
        }
      }
    }
  } catch { /* no notes */ }
  return { notes, groups };
}

// ------------------------------------------------------------------ built-in packages dialog
async function showPackages() {
  await shippedReady;
  const dlg = $("packages"), list = $("packages-list");
  const filter = $("packages-filter");
  const render = () => {
    const q = filter.value.trim().toLowerCase();
    list.replaceChildren(...shipped.packages.filter((p) => p.requested && (!q || (p.name + " " + p.description).toLowerCase().includes(q))).map((p) => {
      const li = document.createElement("li");
      li.innerHTML = `<div class="pk-head"><b class="pk-name"></b> <code class="pk-ver"></code> <a class="pk-doc" target="_blank" rel="noopener">docs ↗</a></div><div class="pk-desc"></div><div class="pk-actions"><button type="button" data-pk="import">Insert import</button></div>`;
      li.querySelector(".pk-name").textContent = p.name;
      li.querySelector(".pk-ver").textContent = p.version || "Studio";
      if (p.builtin) {
        li.querySelector(".pk-doc").remove();
      } else if (p.namespace && p.namespace !== "preview") {
        li.querySelector(".pk-doc").href = p.repository || "#";
        li.querySelector(".pk-doc").textContent = "Studio";
        if (!p.repository) li.querySelector(".pk-doc").removeAttribute("href");
      } else li.querySelector(".pk-doc").href = universeUrl(p.name);
      li.querySelector(".pk-desc").textContent = p.description;
      if (exampleFor(p)) {
        const b = document.createElement("button"); b.type = "button"; b.dataset.pk = "example"; b.textContent = "Insert example";
        li.querySelector(".pk-actions").append(b);
      }
      li.addEventListener("click", (e) => {
        const act = e.target.closest("[data-pk]")?.dataset.pk;
        if (act) { dlg.close(); insertPackage(p, act === "example"); }
      });
      return li;
    }));
    const others = shipped.packages.filter((p) => !p.requested).length;
    $("packages-note").textContent = `${shipped.packages.filter((p) => p.requested && !p.builtin).length} packages built in for Typst ${shipped.typst}` + (others ? ` (plus ${others} they use)` : "") + ". Any other package loads from packages.typst.org when it can be reached.";
  };
  filter.oninput = render;
  render();
  dlg.showModal();
  filter.focus();
}
function insertPackage(p, withExample) {
  const target = active?.endsWith(".typ") ? active : project.main;
  if (!target) { toast("Create a .typ file first"); return; }
  openFile(target);
  const model = files.get(target).model ?? modelFor(target);
  if (p.builtin) {   // the Manim helper: suggest a scene from the project
    const py = [...files.keys()].filter((f) => f.endsWith(".py"));
    const withScene = py.map((f) => [f, scenesInSource(files.get(f).model?.getValue() ?? files.get(f).text ?? "")[0]]).find(([, sc]) => sc);
    p = { ...p, file: withScene?.[0] ?? py[0], scene: withScene?.[1] };
  }
  const line = importLine(p);
  const lines = model.getLinesContent();
  const already = lines.some((l) => l.includes(p.path ? `"${p.path}"` : `"@${p.namespace ?? "preview"}/${p.name}:`));
  const edits = [];
  if (!already) {
    const at = importInsertLine(lines);
    edits.push({ range: new monaco.Range(at, 1, at, 1), text: line + "\n", forceMoveMarkers: true });
  }
  if (withExample) {
    const pos = editor.getPosition() ?? new monaco.Position(model.getLineCount(), 1);
    const cur = model.getLineContent(pos.lineNumber);
    const text = (cur.trim() ? "\n" : "") + exampleFor(p);
    const at = cur.trim() ? new monaco.Position(pos.lineNumber, model.getLineMaxColumn(pos.lineNumber)) : pos;
    edits.push({ range: new monaco.Range(at.lineNumber, at.column, at.lineNumber, at.column), text, forceMoveMarkers: true });
  }
  if (!edits.length) { toast(`${p.name} is already imported`); return; }
  editor.executeEdits("insert-package", edits);
  editor.pushUndoStop();
  editor.focus();
  toast(already ? `Inserted the ${p.name} example` : `Imported ${p.name} ${p.version}`);
}
$("typst-packages").addEventListener("click", () => showPackages());

// ------------------------------------------------------------------ images into Typst
async function embedImages(list, position, { atEnd = false } = {}) {
  const target = active?.endsWith(".typ") ? active : project.main;
  if (!target) { toast("Create a .typ file first"); return; }
  if (active !== target) openFile(target);
  const model = files.get(target).model ?? modelFor(target);
  const maxDim = prefs.get("maxdim", 1600);
  if (position) editor.setPosition(position);
  for (const file of list) {
    try {
      const prep = await prepareImage(file, maxDim);
      const name = file.name || `pasted.${prep.ext}`;
      // Where: the cursor (or drop point), or the end of the document on its own line.
      let pos = editor.getPosition(), before = "", after = "";
      if (atEnd) {
        const last = model.getLineCount();
        pos = new monaco.Position(last, model.getLineMaxColumn(last));
        before = model.getLineContent(last).trim() ? "\n\n" : ""; after = "\n";
      } else {
        const line = model.getLineContent(pos.lineNumber);
        if (pos.column === 1 && line.trim()) after = "\n";
        else if (list.length > 1) after = "\n";
      }
      if (prefs.get("embed", true)) {
        const { edits } = embedEdits(model, monaco, pos, { name, base64: toBase64(prep.bytes), before, after });
        editor.executeEdits("embed-image", edits);
      } else {
        const path = await addFile(`images/${name.replace(/\.[^.]+$/, "")}.${prep.ext}`, new Blob([prep.bytes], { type: prep.type }), { open: false, quiet: true });
        openFile(target);
        editor.executeEdits("insert-image", [{ range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column), text: `${before}#image("/${path}", width: 80%)${after}`, forceMoveMarkers: true }]);
      }
      if (atEnd) editor.revealLine(model.getLineCount());
      editor.pushUndoStop();
      toast(`${prefs.get("embed", true) ? "Embedded" : "Added"} ${name} · ${kb(prep.bytes.length)}${prep.resized ? ` · shrunk to ${prep.width}×${prep.height}` : ""}`);
    } catch (e) { log("error", e?.message ?? String(e)); }
  }
  foldImageRegion(model);
  editor.focus();
}
function foldImageRegion(model) {
  const lines = model.getLinesContent();
  const i = lines.findIndex((l) => l.trim() === "// #region embedded images");
  if (i >= 0) editor.trigger("embed-image", "editor.fold", { selectionLines: [i], levels: 1 });
}
async function insertProjectImage(path, embedded) {
  const f = files.get(path);
  if (embedded) return embedImages([new File([f.blob], path.split("/").pop(), { type: f.blob.type })]);
  const target = active?.endsWith(".typ") ? active : project.main;
  if (!target) return;
  openFile(target);
  const pos = editor.getPosition();
  editor.executeEdits("insert-image", [{ range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column), text: `#image("/${path}", width: 80%)`, forceMoveMarkers: true }]);
}
$("typst-insert-image").addEventListener("click", () => $("image-input").click());
$("image-input").addEventListener("change", (e) => { const l = [...e.target.files]; e.target.value = ""; if (l.length) embedImages(l); });
editor.addAction({
  id: "studio.insertImage", label: "Insert image (embedded with based)…", contextMenuGroupId: "navigation", contextMenuOrder: 0,
  precondition: undefined, run: () => $("image-input").click(),
});

// Paste and drop images straight into a .typ file.
const editorDom = $("editor");
editorDom.addEventListener("paste", (e) => {
  if (!active?.endsWith(".typ")) return;
  const imgs = [...(e.clipboardData?.files ?? [])].filter(isImageFile);
  if (!imgs.length) return;
  e.preventDefault(); e.stopPropagation();
  embedImages(imgs);
}, true);

// ------------------------------------------------------------------ drag & drop
let dragDepth = 0;
const dragHasFiles = (e) => e.dataTransfer?.types?.includes("Files");
addEventListener("dragenter", (e) => {
  if (!dragHasFiles(e)) return;
  dragDepth++;
  $("drop").hidden = false;
  $("drop").textContent = active?.endsWith(".typ") ? "Drop images on the editor to embed them · anywhere else to add files" : "Drop to add files to the project";
});
addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("drop").hidden = true; } });
addEventListener("dragover", (e) => { if (dragHasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
addEventListener("drop", async (e) => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault(); e.stopPropagation();
  dragDepth = 0; $("drop").hidden = true;
  const list = [...e.dataTransfer.files];
  const onEditor = editorDom.contains(e.target) && active?.endsWith(".typ");
  const imgs = list.filter(isImageFile);
  if (onEditor && imgs.length === list.length) {
    const t = editor.getTargetAtClientPoint(e.clientX, e.clientY);
    embedImages(imgs, t?.position ?? null);
    return;
  }
  const li = e.target.closest?.("#tree li[data-path]");
  const folder = li ? li.dataset.path.split("/").slice(0, -1).join("/") : "";
  uploadFiles(list, folder ? folder + "/" : "");
}, true);

// ------------------------------------------------------------------ Manim
const manim = new ManimRunner({
  canvas: $("stage"),
  typst: typstForManim,
  onStatus: setStatus,
  onLog: (kind, text) => log(kind, text, { path: lastManimPath }),
  onScenes: (names) => updateSceneList(names),
  onRecording: (on) => { $("rec-dot").hidden = !on; $("manim-record").classList.toggle("on", on); $("manim-record").textContent = on ? "■ Stop recording" : "● Record"; },
  onSaved: (blob, name) => { download(blob, name); toast(`Saved ${name}`); },
});
let lastManimPath = null;
$("manim-quality").replaceChildren(...Object.entries(QUALITY).map(([k, q]) => new Option(q.label, k)));
for (const [id, def] of [["manim-quality", "-qm"], ["manim-mode", "normal"]]) {
  const el = $(id); el.value = prefs.get(id, def);
  if (!el.value) el.value = def;
  el.addEventListener("change", () => { prefs.set(id, el.value); if (manim.running) runManim(); });
}
$("manim-auto").checked = prefs.get("manim-auto", false);
$("manim-auto").addEventListener("change", (e) => prefs.set("manim-auto", e.target.checked));
$("manim-scene").addEventListener("change", () => { if (manim.running) runManim(); });

function manimFile() { return active?.endsWith(".py") ? active : lastManimPath && files.has(lastManimPath) ? lastManimPath : [...files.keys()].find((p) => p.endsWith(".py")); }
function updateSceneList(names) {
  const path = manimFile();
  const src = path ? (files.get(path).model?.getValue() ?? files.get(path).text ?? "") : "";
  names ??= scenesInSource(src);
  const sel = $("manim-scene"), keep = sel.value;
  sel.replaceChildren(new Option(names.length > 1 ? "All scenes" : names[0] ?? "No scene found", ""), ...(names.length > 1 ? names.map((n) => new Option(n, n)) : []));
  sel.value = names.includes(keep) ? keep : "";
}
const updateSceneListSoon = debounce(() => updateSceneList(), 500);
const autoRunSoon = debounce(() => { if (!manim.recording) runManim(); }, 1100);

async function runManim({ record = false } = {}) {
  const path = manimFile();
  if (!path) { toast("Create a .py file first"); return; }
  showPanel("manim");
  lastManimPath = path;
  if (pendingSave.size) saveSoon.flush();
  const f = files.get(path);
  const source = f.model?.getValue() ?? f.text ?? "";
  $("manim-stop").disabled = false; $("stage-empty").hidden = true;
  $("slide-nav").hidden = $("manim-mode").value !== "slides";
  if (f.model) monaco.editor.setModelMarkers(f.model, "manim", []);
  try {
    await manim.run({ source, quality: $("manim-quality").value, mode: $("manim-mode").value, sceneName: $("manim-scene").value, record, baseName: path.replace(/\.py$/, "").split("/").pop() });
  } catch (error) {
    const msg = error?.message ?? String(error);
    log("error", msg, { path });
    const m = /\b[\w.-]+\.py:(\d+)(?::(\d+))?|\bline (\d+)/i.exec(msg);
    if (m && f.model) {
      const line = +(m[1] ?? m[3]), col = m[2] ? +m[2] : 1;
      monaco.editor.setModelMarkers(f.model, "manim", [{ severity: monaco.MarkerSeverity.Error, message: msg.split("\n")[0], startLineNumber: line, startColumn: col, endLineNumber: line, endColumn: col + 1 }]);
    }
    console.error(error);
  } finally {
    $("manim-stop").disabled = !manim.running;
  }
}
$("manim-run").addEventListener("click", () => runManim());
$("manim-stop").addEventListener("click", async () => { await manim.stop("Stopped"); $("manim-stop").disabled = true; });
$("manim-record").addEventListener("click", () => { if (manim.recording) manim.stopRecording(); else runManim({ record: true }); });
$("slide-prev").addEventListener("click", () => manim.controller?.previous?.());
$("slide-next").addEventListener("click", () => manim.controller?.next?.());
$("manim-replay").addEventListener("click", () => (manim.controller?.replay ? manim.controller.replay() : runManim()));
$("manim-fullscreen").addEventListener("click", () => toggleFullscreen());
function toggleFullscreen() { if (document.fullscreenElement) document.exitFullscreen(); else $("stage-wrap").requestFullscreen?.().catch(() => {}); }

async function manimMenu(act) {
  if (act === "manim-png") {
    const blob = await manim.snapshot();
    const name = `${safeName($("manim-scene").value || (lastManimPath ?? "scene").replace(/\.py$/, "").split("/").pop())}.png`;
    download(blob, name); toast(`Saved ${name}`);
  } else if (act === "manim-to-typst") {
    const blob = await manim.snapshot();
    const name = `${($("manim-scene").value || (lastManimPath ?? "scene").split("/").pop().replace(/\.py$/, "")).toLowerCase()}-frame.png`;
    showPanel("typst");
    await embedImages([new File([blob], name, { type: "image/png" })], null, { atEnd: true });
  } else if (act === "manim-share") {
    const path = manimFile();
    if (!path) return;
    const code = files.get(path).model?.getValue() ?? files.get(path).text;
    try {
      const hash = await buildShareHash(code, $("manim-quality").value);
      const url = location.href.split("#")[0] + "#manim:" + hash.slice(1);
      await navigator.clipboard.writeText(url).then(() => toast("Share link copied"), () => prompt("Copy this link:", url));
    } catch (e) { log("error", "Couldn't make a share link: " + (e?.message ?? e)); }
  }
}

// ------------------------------------------------------------------ panels & layout
function showPanel(which) {
  $("panel-typst").hidden = which !== "typst"; $("panel-manim").hidden = which !== "manim";
  $("ptab-typst").setAttribute("aria-selected", String(which === "typst"));
  $("ptab-manim").setAttribute("aria-selected", String(which === "manim"));
}
$("ptab-typst").addEventListener("click", () => showPanel("typst"));
$("ptab-manim").addEventListener("click", () => { showPanel("manim"); ensureManimCompletions(); });

const layout = $("layout");
function setStacked(on) { layout.classList.toggle("stacked", on); prefs.set("stacked", on); $("layout-toggle").title = on ? "Move the preview beside the editor" : "Move the preview below the editor"; }
setStacked(prefs.get("stacked", false));
layout.style.setProperty("--split", prefs.get("split", "46%"));
$("layout-toggle").addEventListener("click", () => setStacked(!layout.classList.contains("stacked")));
const gutter = $("gutter");
gutter.addEventListener("pointerdown", (e) => {
  gutter.setPointerCapture(e.pointerId); gutter.classList.add("drag");
  const stacked = layout.classList.contains("stacked") || matchMedia("(max-width: 900px)").matches;
  const move = (ev) => {
    const r = layout.getBoundingClientRect();
    const frac = stacked ? (r.bottom - ev.clientY) / r.height : (r.right - ev.clientX) / r.width;
    layout.style.setProperty("--split", `${Math.round(Math.min(0.8, Math.max(0.18, frac)) * 1000) / 10}%`);
  };
  const up = () => { gutter.classList.remove("drag"); prefs.set("split", layout.style.getPropertyValue("--split")); gutter.removeEventListener("pointermove", move); gutter.removeEventListener("pointerup", up); };
  gutter.addEventListener("pointermove", move); gutter.addEventListener("pointerup", up);
});

// Menus
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".menu-btn");
  const open = btn ? $(btn.dataset.menu) : null;
  for (const m of document.querySelectorAll(".menu-list[id]")) if (m !== open && !m.contains(e.target)) m.hidden = true;
  if (floating && !floating.contains(e.target)) closeFloating();
  if (btn) { open.hidden = !open.hidden; return; }
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  for (const m of document.querySelectorAll(".menu-list[id]")) if (!m.classList.contains("settings")) m.hidden = true;
  if (act.startsWith("project-")) projectAction(act);
  else if (act.startsWith("export-")) exportAs(act.slice(7));
  else if (act.startsWith("manim-")) manimMenu(act);
  else if (act === "file-new") newFile();
  else if (act === "file-upload") $("upload-input").click();
  else if (act === "shortcuts") $("shortcuts").showModal();
  else if (act === "packages") showPackages();
});

// Keyboard
document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key === "Enter") {
    e.preventDefault(); e.stopPropagation();
    if (active?.endsWith(".py") || (!$("panel-manim").hidden && !active?.endsWith(".typ"))) runManim(); else compileNow();
    return;
  }
  if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); saveSoon.flush(); toast("Saved in this browser"); return; }
  if (e.key === "Escape" && manim.running && !document.fullscreenElement) { manim.stop("Stopped"); return; }
  if (document.activeElement?.closest?.(".monaco-editor, input, select, textarea, dialog")) return;
  if (!$("panel-manim").hidden && manim.controller && $("manim-mode").value === "slides") {
    if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") { e.preventDefault(); manim.controller.next?.(); }
    if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); manim.controller.previous?.(); }
  }
  if ((e.key === "f" || e.key === "F") && !$("panel-manim").hidden && !mod) toggleFullscreen();
}, { capture: true });

// ------------------------------------------------------------------ start
(async () => {
  store.persist();
  let list = await store.listProjects();
  if (!list.length) list = [await createProject("My project")];
  // Share links: #share=<packed file>  or  #manim:<wanim hash>
  const hash = location.hash;
  if (hash.startsWith("#share=") || hash.startsWith("#manim:")) {
    try {
      let name, text;
      if (hash.startsWith("#share=")) ({ name, text } = await unpackText(hash.slice(7)));
      else { text = (await decodeShareHash("#" + hash.slice(7))).code; name = "scene.py"; }
      const p = await createProject(`Shared ${name}`, { [name]: text });
      history.replaceState(null, "", location.pathname + location.search);
      await openProject(p.id);
      toast("Opened the shared file as a new project");
      return;
    } catch (e) { log("error", "Couldn't open the shared link: " + (e?.message ?? e)); }
  }
  const last = prefs.get("project", null);
  await openProject(list.some((p) => p.id === last) ? last : list[0].id);
})();

// Share any text file (Typst or Python) as a link.
editor.addAction({
  id: "studio.shareFile", label: "Copy share link for this file", contextMenuGroupId: "navigation", contextMenuOrder: 1,
  run: async () => {
    if (!active) return;
    const token = await packText({ name: active.split("/").pop(), text: editor.getValue() });
    const url = location.href.split("#")[0] + "#share=" + token;
    if (url.length > 60000) toast("Heads up: this link is very long (embedded images?) and some apps may cut it off", 5000);
    await navigator.clipboard.writeText(url).then(() => toast("Share link copied"), () => prompt("Copy this link:", url));
  },
});

// The editable PowerPoint export exists only if the build had Rust.
pptxx.isAvailable().then((ok) => { if (!ok) { const b = document.querySelector('[data-act="export-pptx-editable"]'); if (b) { b.disabled = true; b.title = "Not in this build: the exporter is built with Rust"; } } });
window.__studio = { monaco, editor, files, typst, manim, compileNow, runManim, embedImages, openFile, exportAs, splitPages, slideStructure, shipped, insertPackage, pptxx, typstForManim, manimFrames, refreshManim, get project() { return project; } };
