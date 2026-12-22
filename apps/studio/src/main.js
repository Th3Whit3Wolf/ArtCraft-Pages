// Studio: Typst documents and Manim (Wanim) animations in one editor.
import * as monaco from "monaco";
import * as store from "./store.js";
import { makeZip, readZip, packText, unpackText } from "./zip.js";
import { prepareImage, toBase64, embedEdits, isImageFile } from "./images.js";
import { registerTypst, typstTheme } from "./typst-lang.js";
import { ManimRunner, QUALITY, scenesInSource, wanimNames, buildShareHash, decodeShareHash } from "./manim.js";

const APP_BASE = new URL("./", import.meta.url).href;
self.MonacoEnvironment = { getWorker: () => new Worker(new URL("./editor.worker.js", import.meta.url), { type: "module" }) };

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

// ------------------------------------------------------------------ Monaco
registerTypst(monaco, { listFiles: () => [...files.keys()] });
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
    const names = await wanimNames();
    const K = monaco.languages.CompletionItemKind;
    const SELF = ["play", "wait", "add", "remove", "clear", "next_slide", "bring_to_front", "bring_to_back", "add_foreground_mobject", "play_backwards"];
    monaco.languages.registerCompletionItemProvider("python", {
      triggerCharacters: ["."],
      provideCompletionItems(model, pos) {
        const word = model.getWordUntilPosition(pos);
        const range = new monaco.Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn);
        const before = model.getLineContent(pos.lineNumber).slice(0, word.startColumn - 1);
        if (/\bself\.$/.test(before)) return { suggestions: SELF.map((n) => ({ label: n, kind: K.Method, insertText: n, range })) };
        if (/\.$/.test(before)) return { suggestions: [] };
        return {
          suggestions: names.map((n) => ({
            label: n, insertText: n, range, detail: "manim",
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
    const kind = prompt("Start with:\n  1 = Typst document + Manim scene\n  2 = Typst document only\n  3 = Manim scene only", "1");
    const initial = kind === "2" ? { "main.typ": TEMPLATES.typ } : kind === "3" ? { "scene.py": TEMPLATES.py } : undefined;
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
  if (path.endsWith(".py")) { updateSceneListSoon(); if ($("manim-auto").checked) autoRunSoon(); }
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
    this.worker = new Worker(new URL("./typst.worker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = (e) => { const r = this.pending.get(e.data.id); this.pending.delete(e.data.id); r?.(e.data); };
    this.worker.onerror = (e) => log("error", "Typst worker failed to start: " + (e.message ?? e));
    this.ready = this.call({ type: "init", base: APP_BASE, fonts: [] }).then((r) => {
      if (!r.ok) log("error", "Typst failed to start: " + r.error);
      return r;
    });
  },
  async fontsList() {
    const list = [...files].filter(([p, f]) => isFont(p) && f.blob);
    this.fontsKey = list.map(([p, f]) => p + ":" + f.blob.size).join("|");
    return Promise.all(list.map(async ([, f]) => new Uint8Array(await f.blob.arrayBuffer())));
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
    await this.ready;
    const fonts = await this.fontsList();
    if (this.fontsKey !== this.loadedFonts) { await this.call({ type: "fonts", fonts }); this.loadedFonts = this.fontsKey; }
    const set = (await Promise.all([...files.keys()].filter((p) => !isFont(p)).map((p) => this.entry(p)))).filter(Boolean);
    await this.call({ type: "sync", set, remove: this.known ? [...this.known].filter((p) => !files.has(p)) : [] });
    this.known = new Set(files.keys());
    this.stale.clear();
  },
  touch(path) { this.stale.add(path); },
  update(path) { if (!isFont(path)) this.stale.add(path); },
  remove(path) { this.stale.delete(path); this.ready?.then(() => this.call({ type: "sync", remove: [path] })); this.known?.delete(path); },
  async fontsChanged() {
    await this.ready;
    const fonts = await this.fontsList();
    if (this.fontsKey === this.loadedFonts) return;
    await this.call({ type: "fonts", fonts });
    this.loadedFonts = this.fontsKey;
    log("info", `Fonts reloaded (${fonts.length} from this project)`);
    compileSoon();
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
    const res = await typst.compile("vector");
    if (!res.ok) throw new Error(res.error);
    showDiagnostics(res.diagnostics);
    const errors = res.diagnostics.filter((d) => d.severity === "error").length;
    const warnings = res.diagnostics.length - errors;
    if (res.svg) { renderSvg(res.svg); $("typst-pages").classList.remove("stale"); }
    setStatus(errors ? `${errors} error${errors > 1 ? "s" : ""}` : `Compiled in ${res.ms + (res.renderMs ?? 0)} ms${warnings ? ` · ${warnings} warning${warnings > 1 ? "s" : ""}` : ""}`, errors ? "err" : warnings ? "warn" : "ok");
  } catch (e) {
    setStatus("Error", "err"); log("error", "Typst: " + (e?.message ?? e));
  } finally {
    compiling = false;
    if (compileAgain) { compileAgain = false; compileNow(); }
  }
}

let lastDiagKey = "";
function showDiagnostics(diags) {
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

async function exportAs(kind) {
  if (!project.main) { toast("There's no .typ file to export"); return; }
  const base = safeName(project.main.replace(/\.typ$/, "").split("/").pop() === "main" ? project.name : project.main.replace(/\.typ$/, ""));
  if (kind === "pdf") {
    setStatus("Making PDF…", "busy");
    const res = await typst.compile("pdf");
    if (!res.ok || !res.pdf) { setStatus("PDF failed", "err"); if (res.diagnostics) showDiagnostics(res.diagnostics); else log("error", res.error); return; }
    download(new Blob([res.pdf], { type: "application/pdf" }), base + ".pdf");
    setStatus(`PDF saved (${kb(res.pdf.byteLength)})`, "ok");
    return;
  }
  if (!lastSvg) await compileNow();
  if (!lastSvg) { toast("Fix the errors first"); return; }
  const svg = sanitizeSvg(lastSvg);
  if (kind === "svg") {
    let text = lastSvg.replace(/<script\b[\s\S]*?<\/script>/gi, "");
    if (new DOMParser().parseFromString(text, "image/svg+xml").querySelector("parsererror")) {
      svg.querySelectorAll("foreignObject").forEach((n) => n.remove());
      text = new XMLSerializer().serializeToString(svg);
    }
    download(new Blob([text], { type: "image/svg+xml" }), base + ".svg");
    return;
  }
  // PNG: one image per page, cropped from the document SVG.
  svg.querySelectorAll("foreignObject").forEach((n) => n.remove());   // text layer would taint the canvas
  const pages = [...svg.querySelectorAll("g.typst-page")];
  const scale = prefs.get("dpi", 2);
  const out = [];
  setStatus("Rendering pages…", "busy");
  for (let i = 0; i < pages.length; i++) {
    const g = pages[i];
    const y = +(/translate\(\s*[-\d.]+[\s,]+([-\d.]+)/.exec(g.getAttribute("transform"))?.[1] ?? 0);
    const w = +g.dataset.pageWidth, h = +g.dataset.pageHeight;
    svg.setAttribute("viewBox", `0 ${y} ${w} ${h}`);
    svg.setAttribute("width", w * scale); svg.setAttribute("height", h * scale);
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
    const img = new Image(); img.src = url; await img.decode(); URL.revokeObjectURL(url);
    const c = Object.assign(document.createElement("canvas"), { width: Math.round(w * scale), height: Math.round(h * scale) });
    const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    out.push({ path: `${base}-page-${String(i + 1).padStart(2, "0")}.png`, bytes: new Uint8Array(await blob.arrayBuffer()) });
  }
  if (out.length === 1) download(new Blob([out[0].bytes], { type: "image/png" }), `${base}.png`);
  else download(makeZip(out), `${base}-pages.zip`);
  setStatus(`${out.length} page${out.length > 1 ? "s" : ""} exported`, "ok");
}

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

window.__studio = { monaco, editor, files, typst, manim, compileNow, runManim, embedImages, openFile, get project() { return project; } };
