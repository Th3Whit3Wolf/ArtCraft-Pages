// Sculta in the browser: write Sculta-Pipe, see the model, export it.
// The engine (Sculta's WebAssembly build, from npm) runs in a worker.
import { createEditor, signatures } from "./editor.js";
import { Viewer } from "./viewer.js";
import { EXAMPLES, DEFAULT_CODE } from "./examples.js";
import * as store from "./store.js";

const $ = (id) => document.getElementById(id);
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
let toastTimer;
function toast(text, ms = 2600) { const el = $("toast"); el.textContent = text; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, ms); }
function download(blob, name) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
// eslint-disable-next-line no-undef
$("version").textContent = typeof __SCULTA_VERSION__ === "string" ? __SCULTA_VERSION__ : "";

// ------------------------------------------------------------------ the engine worker
const engine = {
  worker: null, seq: 0, pending: new Map(), ready: null,
  start() {
    this.worker = new Worker(new URL("./engine.worker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = (e) => { const r = this.pending.get(e.data.id); this.pending.delete(e.data.id); r?.(e.data); };
    this.worker.onerror = (e) => { report([{ cls: "err", text: "The Sculta engine failed to start: " + (e.message ?? e) }]); };
    this.ready = this.call({ type: "init" }).then((r) => {
      if (!r.ok) throw new Error(r.error);
      return r;
    });
    return this.ready;
  },
  call(msg) {
    return new Promise((resolve) => {
      const id = ++this.seq;
      this.pending.set(id, resolve);
      this.worker.postMessage({ id, ...msg });
    });
  },
  // A stuck model: end the worker and start a fresh one.
  restart() {
    this.worker?.terminate();
    for (const r of this.pending.values()) r({ ok: false, error: "Stopped." });
    this.pending.clear();
    return this.start();
  },
};

// ------------------------------------------------------------------ scripts (saved in this browser)
let state = store.load();
if (!Object.keys(state.scripts).length) state = { scripts: { "My model": DEFAULT_CODE }, current: "My model" };
if (!(state.current in state.scripts)) state.current = Object.keys(state.scripts)[0];
const save = debounce(() => store.save(state), 400);

function renderScriptList() {
  $("script").replaceChildren(...Object.keys(state.scripts).sort((a, b) => a.localeCompare(b)).map((n) => new Option(n, n, false, n === state.current)));
}
function uniqueName(base) {
  let name = base, i = 2;
  while (name in state.scripts) name = `${base} ${i++}`;
  return name;
}
function openScript(name) {
  state.current = name;
  editor.value = state.scripts[name];
  renderScriptList();
  save();
  runNow({ frame: true });
}

// ------------------------------------------------------------------ editor
const editor = createEditor($("editor"), {
  doc: state.scripts[state.current],
  onChange: (text) => {
    state.scripts[state.current] = text;
    save();
    if ($("auto").checked) runSoon();
  },
  onRun: () => runNow(),
});
renderScriptList();

// ------------------------------------------------------------------ settings
const prefs = store.prefs();
$("auto").checked = prefs.auto ?? true;
$("unit").value = prefs.unit ?? "";
$("dialect").value = prefs.dialect ?? "pipe";
$("strict").checked = prefs.strict ?? true;
for (const id of ["auto", "unit", "dialect", "strict"]) {
  $(id).addEventListener("change", () => {
    store.setPrefs({ auto: $("auto").checked, unit: $("unit").value, dialect: $("dialect").value, strict: $("strict").checked });
    if (id !== "auto" || $("auto").checked) runNow();
  });
}

// ------------------------------------------------------------------ running
// No WebGL (an old or locked-down browser): the engine's own render and
// blueprint views still work, so start there.
let viewer, noWebGL = false;
try { viewer = new Viewer($("viewer")); } catch (e) {
  noWebGL = true;
  console.warn("3D view unavailable:", e);
  const noop = () => {};
  viewer = { load: async () => {}, clear: noop, resize: noop, frame: noop, setWireframe: noop, setGrid: noop, snapshot: async () => new Blob() };
}
let runSeq = 0, hasModel = false, viewMode = "3d";

function report(lines) {
  const pre = $("report");
  pre.replaceChildren(...lines.map((l) => { const s = document.createElement("span"); s.className = l.cls ?? ""; s.textContent = l.text + "\n"; return s; }));
}
function setStatus(text, kind = "") { const s = $("status"); s.textContent = text; s.className = "status " + kind; }

async function runNow({ frame = false } = {}) {
  const seq = ++runSeq;
  const code = editor.value;
  const busyTimer = setTimeout(() => { if (seq === runSeq) { $("busy").hidden = false; $("busy-text").textContent = "Running…"; } }, 250);
  try {
    await engine.ready;
    const assets = await store.assets();
    const r = await engine.call({ type: "run", code, unit: $("unit").value, dialect: $("dialect").value, strict: $("strict").checked, assets });
    if (seq !== runSeq) return;
    if (!r.ok) {
      editor.setError(r.line, r.error);
      setStatus(r.error === "Stopped." ? "stopped" : "error", "err");
      report([{ cls: "err", text: r.error }]);
      return;
    }
    editor.setError(null);
    const o = r.obs;
    const lines = [{ text: o.text }];
    for (const w of o.warnings) lines.push({ cls: "warn", text: "warning: " + w });
    if (o.approximate) lines.push({ cls: "warn", text: "A Boolean was shifted slightly to succeed (approximate)." });
    report(lines);
    const n = Object.keys(o.parts).length;
    const open = Object.values(o.parts).filter((p) => !p.watertight).length;
    setStatus(o.ok ? `${n} part${n === 1 ? "" : "s"} · ${o.ms.toFixed(0)} ms${open ? ` · ${open} not watertight` : ""}` : "not OK (see report)", !o.ok ? "err" : open || o.warnings.length ? "warn" : "ok");
    hasModel = !!r.glb;
    $("empty").hidden = hasModel;
    $("empty").textContent = "This script makes no parts yet: name a shape, e.g. part = box(1, 1, 1).";
    if (r.glb) await viewer.load(r.glb, { frame }); else viewer.clear();
    if (viewMode !== "3d") showPicture();
  } catch (e) {
    if (seq === runSeq) report([{ cls: "err", text: String(e?.message ?? e) }]);
  } finally {
    clearTimeout(busyTimer);
    if (seq === runSeq) $("busy").hidden = true;
  }
}
const runSoon = debounce(() => runNow(), 500);
$("run").addEventListener("click", () => runNow());
$("stop").addEventListener("click", async () => {
  runSeq++;
  $("busy").hidden = true;
  setStatus("stopped", "err");
  report([{ cls: "err", text: "Stopped. (The engine was restarted.)" }]);
  await engine.restart();
});

// ------------------------------------------------------------------ views
async function showPicture() {
  const img = $("picture").querySelector("img");
  if (!hasModel) { img.removeAttribute("src"); return; }
  const r = viewMode === "blueprint"
    ? await engine.call({ type: "export", format: "svg" })
    : await engine.call({ type: "export", format: "png", view: $("render-view").value, mode: $("render-mode").value, size: 1200 });
  if (!r.ok) { toast(r.error); return; }
  const blob = r.text !== undefined ? new Blob([r.text], { type: "image/svg+xml" }) : new Blob([r.bytes], { type: "image/png" });
  if (img.src.startsWith("blob:")) URL.revokeObjectURL(img.src);
  img.src = URL.createObjectURL(blob);
}
$("view-mode").addEventListener("click", (e) => {
  const v = e.target.closest("[data-view]")?.dataset.view;
  if (!v) return;
  viewMode = v;
  for (const b of $("view-mode").children) b.classList.toggle("on", b.dataset.view === v);
  $("viewer").hidden = v !== "3d";
  $("picture").hidden = v === "3d";
  document.querySelector(".for-3d").hidden = v !== "3d";
  document.querySelector(".for-render").hidden = v !== "render";
  if (v === "3d") viewer.resize(); else showPicture();
});
$("render-view").addEventListener("change", showPicture);
$("render-mode").addEventListener("change", showPicture);
$("frame").addEventListener("click", () => viewer.frame());
$("wire").addEventListener("change", (e) => viewer.setWireframe(e.target.checked));
$("grid").addEventListener("change", (e) => viewer.setGrid(e.target.checked));
$("lint").addEventListener("click", async () => {
  const r = await engine.call({ type: "lint" });
  report([{ cls: r.ok ? "" : "err", text: r.ok ? r.text : r.error }]);
  showTab("report");
});

// ------------------------------------------------------------------ menus
let openMenu = null;
function closeMenu() { if (openMenu) { openMenu.hidden = true; openMenu = null; } }
document.addEventListener("click", (e) => {
  const trigger = e.target.closest("[data-menu]");
  if (trigger) {
    const menu = $(trigger.dataset.menu);
    const wasOpen = openMenu === menu;
    closeMenu();
    if (wasOpen) return;
    if (menu.id === "script-menu") renderAssets();
    menu.hidden = false;
    const r = trigger.getBoundingClientRect(), w = menu.offsetWidth;
    menu.style.top = `${r.bottom + 4}px`;
    menu.style.left = `${Math.max(6, Math.min(r.left, window.innerWidth - w - 6))}px`;
    openMenu = menu;
    e.stopPropagation();
    return;
  }
  if (openMenu && !openMenu.contains(e.target)) closeMenu();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });

$("examples-menu").replaceChildren(...EXAMPLES.map((ex) => {
  const b = document.createElement("button");
  b.type = "button"; b.className = "ex";
  b.innerHTML = "<span></span><small></small>";
  b.firstChild.textContent = ex.name;
  b.lastChild.textContent = ex.code.split("\n")[0].replace(/^#\s*/, "");
  b.addEventListener("click", () => {
    closeMenu();
    const name = uniqueName(ex.name);
    state.scripts[name] = ex.code;
    openScript(name);
    showTab("view");
  });
  return b;
}));

$("script").addEventListener("change", (e) => openScript(e.target.value));
$("script-menu").addEventListener("click", async (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  closeMenu();
  const cur = state.current;
  if (act === "new") {
    const name = uniqueName("Untitled");
    state.scripts[name] = "part = box(1, 1, 1)\n";
    openScript(name);
  } else if (act === "duplicate") {
    const name = uniqueName(cur + " copy");
    state.scripts[name] = state.scripts[cur];
    openScript(name);
  } else if (act === "rename") {
    const name = prompt("Name", cur)?.trim();
    if (!name || name === cur) return;
    if (name in state.scripts) { toast("There's already a script with that name"); return; }
    state.scripts[name] = state.scripts[cur];
    delete state.scripts[cur];
    state.current = name;
    renderScriptList(); save();
  } else if (act === "delete") {
    if (!confirm(`Delete “${cur}”? This can't be undone.`)) return;
    delete state.scripts[cur];
    if (!Object.keys(state.scripts).length) state.scripts["My model"] = DEFAULT_CODE;
    openScript(Object.keys(state.scripts)[0]);
  } else if (act === "open") {
    $("open-file").click();
  } else if (act === "save") {
    download(new Blob([editor.value], { type: "text/plain" }), fileBase() + ".sculta");
  } else if (act === "share") {
    const url = location.href.split("#")[0] + "#s=" + await packCode(editor.value);
    try { await navigator.clipboard.writeText(url); toast("Share link copied"); } catch { prompt("Share link", url); }
  } else if (act === "asset") {
    $("asset-file").click();
  }
});
$("open-file").addEventListener("change", async (e) => {
  for (const f of e.target.files) {
    const name = uniqueName(f.name.replace(/\.(sculta|txt)$/i, ""));
    state.scripts[name] = await f.text();
    openScript(name);
  }
  e.target.value = "";
});

// Model files for load("name.glb"): kept in this browser, given to every run.
async function renderAssets() {
  const list = await store.assetNames();
  $("assets").replaceChildren(...list.map((n) => {
    const row = document.createElement("div");
    row.innerHTML = `<code></code><button type="button" title="Remove">✕</button>`;
    row.firstChild.textContent = `load("${n}")`;
    row.lastChild.addEventListener("click", async (e) => { e.stopPropagation(); await store.removeAsset(n); renderAssets(); runNow(); });
    return row;
  }));
}
$("asset-file").addEventListener("change", async (e) => {
  for (const f of e.target.files) await store.addAsset(f.name, new Uint8Array(await f.arrayBuffer()));
  toast(`Added ${[...e.target.files].map((f) => f.name).join(", ")}: use load("${e.target.files[0]?.name}")`, 4000);
  e.target.value = "";
  runNow();
});

// ------------------------------------------------------------------ export
const fileBase = () => state.current.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "model";
$("export-menu").addEventListener("click", async (e) => {
  const fmt = e.target.closest("[data-export]")?.dataset.export;
  if (!fmt) return;
  closeMenu();
  if (fmt === "snapshot") { download(await viewer.snapshot(), fileBase() + "-view.png"); return; }
  await runNow();
  if (!hasModel) { toast("Nothing to export yet"); return; }
  const r = await engine.call({ type: "export", format: fmt, size: 1600, view: "quad" });
  if (!r.ok) { toast(r.error, 5000); return; }
  const types = { glb: "model/gltf-binary", step: "model/step", "3mf": "model/3mf", stl: "model/stl", obj: "model/obj", svg: "image/svg+xml", png: "image/png" };
  download(new Blob([r.text ?? r.bytes], { type: types[fmt] }), `${fileBase()}.${fmt}`);
});

// ------------------------------------------------------------------ reference
const TOPICS = ["deform", "curves", "uv", "remesh", "scene"];
let specText = "";
$("help").addEventListener("click", async () => {
  await engine.ready;
  $("ref-text").textContent = specText;
  $("ref-topics").replaceChildren(...["overview", ...TOPICS].map((t, i) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = t; b.classList.toggle("on", i === 0);
    b.addEventListener("click", async (ev) => {
      ev.preventDefault();
      for (const x of $("ref-topics").children) x.classList.toggle("on", x === b);
      if (t === "overview") { $("ref-text").textContent = specText; return; }
      const r = await engine.call({ type: "topic", name: t });
      $("ref-text").textContent = r.ok ? r.text : r.error;
    });
    return b;
  }));
  $("reference").showModal();
});

// ------------------------------------------------------------------ phone tabs
function showTab(tab) {
  $("layout").dataset.tab = tab;
  for (const b of $("tabs").children) b.classList.toggle("on", b.dataset.tab === tab);
  if (tab === "view") viewer.resize();
}
$("tabs").addEventListener("click", (e) => { const t = e.target.closest("[data-tab]")?.dataset.tab; if (t) showTab(t); });

// ------------------------------------------------------------------ share links (#s=…)
async function packCode(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function unpackCode(packed) {
  const bin = atob(packed.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
}
async function openShared() {
  const m = /[#&]s=([\w-]+)/.exec(location.hash);
  if (!m) return false;
  try {
    const code = await unpackCode(m[1]);
    const name = uniqueName("Shared");
    state.scripts[name] = code;
    state.current = name;
    editor.value = code;
    renderScriptList(); save();
    history.replaceState(null, "", location.pathname + location.search);
    return true;
  } catch { toast("That share link couldn't be read"); return false; }
}

// ------------------------------------------------------------------ start
(async () => {
  setStatus("loading the engine…");
  await openShared();
  if (noWebGL) {
    $("view-mode").querySelector("[data-view='render']").click();
    $("view-mode").querySelector("[data-view='3d']").disabled = true;
    toast("This browser has no WebGL, so the 3D view is off; the Render and Blueprint views work.", 6000);
  }
  try {
    const r = await engine.start();
    specText = r.spec;
    editor.setFunctions(r.functions, signatures(r.spec));
    await runNow({ frame: true });
  } catch (e) {
    setStatus("engine failed", "err");
    report([{ cls: "err", text: "The Sculta engine couldn't load: " + (e?.message ?? e) }]);
  }
})();
window.__sculta = { editor, engine, viewer, runNow, get state() { return state; }, examples: EXAMPLES, showTab };
