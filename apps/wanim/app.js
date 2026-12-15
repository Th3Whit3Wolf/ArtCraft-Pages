// Wanim editor: write ManimCE-style Python, run it in the browser, record it.
//
// Built on Wanim's own browser bundles (./dist): the Python is translated to
// JavaScript (rapydscript) and drawn live onto the canvas by wanim.
//   py2js.runPythonOnCanvas(source, canvas, options) -> { sceneNames, stats, controller }

import { configureWasm } from "numpy-ts";

try { configureWasm({ maxMemory: 1024 * 1024 * 1024 }); } catch (e) { console.warn("numpy-ts:", e.message); }
const py2js = await import("py2js");
const wanim = await import("wanim");
wanim.configure_fonts(wanim.DEFAULT_FONT_URLS);
const { createEditor } = await import("./dist/editor.browser.js");

// ------------------------------------------------------------------ helpers
const $ = (id) => document.getElementById(id);
const store = {
  get(key, fallback) { try { const v = localStorage.getItem("wanim." + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem("wanim." + key, JSON.stringify(value)); } catch { /* storage full or blocked */ } },
};
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
let toastTimer;
function toast(text) {
  const el = $("toast"); el.textContent = text; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}
function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
const safeName = (s) => s.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "scene";

const QUALITY = {
  "-ql": { w: 854, h: 480, fps: 15, bps: 4e6 },
  "-qm": { w: 1280, h: 720, fps: 30, bps: 8e6 },
  "-qh": { w: 1920, h: 1080, fps: 60, bps: 16e6 },
  "-q4k": { w: 3840, h: 2160, fps: 60, bps: 40e6 },
};

const TEMPLATE = `from manim import *


class MyScene(Scene):
    def construct(self):
        title = Text("Hello, Wanim")
        formula = MathTex(r"e^{i\\pi} + 1 = 0").next_to(title, DOWN)
        self.play(Write(title))
        self.play(FadeIn(formula, shift=UP))
        self.wait()
`;

// ------------------------------------------------------------------ files
// Scripts live in this browser's storage: [{ id, name, code, updated }]
let files = store.get("files", []);
let currentId = store.get("current", null);
if (!files.length) files = [{ id: crypto.randomUUID(), name: "scene.py", code: TEMPLATE, updated: Date.now() }];
if (!files.some((f) => f.id === currentId)) currentId = files[0].id;
const current = () => files.find((f) => f.id === currentId);
const saveFiles = () => { store.set("files", files); store.set("current", currentId); };

function uniqueName(name) {
  let base = name.endsWith(".py") ? name : name + ".py", n = 2, out = base;
  while (files.some((f) => f.name === out)) out = base.replace(/\.py$/, `-${n++}.py`);
  return out;
}
function renderFileList() {
  const sel = $("file");
  sel.replaceChildren(...[...files].sort((a, b) => a.name.localeCompare(b.name)).map((f) => new Option(f.name, f.id)));
  sel.value = currentId;
}
function openFile(id) {
  if (!files.some((f) => f.id === id)) return;
  flushSave();
  currentId = id; saveFiles(); renderFileList();
  loading = true; editor.setValue(current().code); loading = false;
  updateSceneList(); setEmptyHint(true);
}
function addFile(name, code) {
  const f = { id: crypto.randomUUID(), name: uniqueName(name), code, updated: Date.now() };
  files.push(f); saveFiles(); openFile(f.id);
  return f;
}

// ------------------------------------------------------------------ editor
let loading = false;
const editor = createEditor({
  parent: $("editor"),
  doc: current().code,
  ariaLabel: "Python source",
  onChange: () => {
    if (loading) return;
    scheduleSave();
    updateSceneListSoon();
    if ($("autorun").checked) autoRunSoon();
  },
});
const flushSave = () => {
  const f = current();
  if (!f) return;
  const code = editor.getValue();
  if (code !== f.code) { f.code = code; f.updated = Date.now(); saveFiles(); }
};
const scheduleSave = debounce(flushSave, 400);
addEventListener("pagehide", flushSave);

function gotoLine(n, col) {
  const view = editor.view, doc = view.state.doc;
  const line = doc.line(Math.max(1, Math.min(n, doc.lines)));
  const at = col ? Math.min(line.from + col - 1, line.to) : null;
  view.dispatch({ selection: at === null ? { anchor: line.from, head: line.to } : { anchor: at }, scrollIntoView: true });
  view.focus();
}

// Scene names, read from the source (refined with the real list after a run).
function scenesInSource(src) {
  return [...src.matchAll(/^class\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*:/gm)]
    .filter((m) => /Scene/.test(m[2])).map((m) => m[1]);
}
function updateSceneList(names = scenesInSource(editor.getValue())) {
  const sel = $("scene"), keep = sel.value;
  sel.replaceChildren(new Option(names.length > 1 ? "All scenes" : names[0] ?? "No scene found", ""),
    ...(names.length > 1 ? names.map((n) => new Option(n, n)) : []));
  sel.value = names.includes(keep) ? keep : "";
}
const updateSceneListSoon = debounce(() => updateSceneList(), 500);

// ------------------------------------------------------------------ log
const logEl = $("log");
function setStatus(text, kind = "") { const s = $("status"); s.textContent = text; s.className = "status " + kind; }
function log(kind, text) {
  const p = document.createElement("p"); p.className = kind;
  const t = document.createElement("time"); t.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  p.append(t);
  // Make "scene.py:14:23" and "line 14" references jump to that spot.
  let last = 0;
  for (const m of text.matchAll(/\b[\w.-]+\.py:(\d+)(?::(\d+))?|\bline (\d+)/gi)) {
    const line = +(m[1] ?? m[3]), col = m[2] ? +m[2] : undefined;
    p.append(text.slice(last, m.index));
    const a = document.createElement("a"); a.textContent = m[0]; a.title = `Go to line ${line}`;
    a.addEventListener("click", () => gotoLine(line, col));
    p.append(a); last = m.index + m[0].length;
  }
  p.append(text.slice(last));
  logEl.append(p);
  while (logEl.childElementCount > 300) logEl.firstElementChild.remove();
  logEl.scrollTop = logEl.scrollHeight;
}
$("clear-log").addEventListener("click", () => logEl.replaceChildren());
const setEmptyHint = (show) => { $("stage-empty").hidden = !show; };

// ------------------------------------------------------------------ compiler
let rapyd = null;
function loadCompiler() {
  if (window.RapydScript) return Promise.resolve();
  rapyd ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "./dist/rapydscript.js"; s.onload = resolve;
    s.onerror = () => { rapyd = null; reject(new Error("Could not load the Python compiler (dist/rapydscript.js).")); };
    document.head.append(s);
  });
  return rapyd;
}

// ------------------------------------------------------------------ run
const stage = $("stage");
let currentRun = null;   // { controller, promise, recorder }
let controller = null;   // wanim's navigation handle (next/previous/replay/restart)

async function stop(reason) {
  const run = currentRun;
  if (!run) return;
  currentRun = null;
  run.controller.abort();
  if (run.promise) { try { await run.promise; } catch { /* aborted */ } }
  finishRecording(run);
  if (reason) { setStatus(reason); log("info", reason); }
  setRunning(false);
}

function setRunning(on) {
  $("stop").disabled = !on;
  $("run").textContent = on ? "↻ Re-run" : "▶ Run";
}

async function run({ record = false } = {}) {
  await stop();
  flushSave();
  const source = editor.getValue();
  const quality = $("quality").value, mode = $("mode").value, sceneName = $("scene").value || undefined;
  const q = QUALITY[quality];
  const ac = new AbortController();
  const thisRun = { controller: ac, promise: null, recorder: null };
  currentRun = thisRun;
  controller = null;
  setRunning(true); setEmptyHint(false);
  $("slide-nav").hidden = mode !== "slides";
  setStatus("Compiling…", "busy");
  const started = performance.now();
  try {
    await loadCompiler();
    if (currentRun !== thisRun) return;
    if (record) {
      stage.width = q.w; stage.height = q.h;   // fix the size before capturing
      thisRun.recorder = startRecording(q, sceneName ?? current().name.replace(/\.py$/, ""), quality);
    }
    thisRun.promise = py2js.runPythonOnCanvas(source, stage, {
      quality, mode, sceneName, realtime: true, drawFrames: true, recordFrames: false, signal: ac.signal,
      onScene: (name) => { if (currentRun === thisRun) { setStatus(`Playing ${name}`, "busy"); } },
      onController: (c) => { controller = c; },
    });
    const result = await thisRun.promise;
    if (currentRun !== thisRun) return;
    currentRun = null;
    if (result?.sceneNames?.length) updateSceneList(result.sceneNames.length > 1 ? result.sceneNames : scenesInSource(source));
    const secs = ((performance.now() - started) / 1000).toFixed(1);
    const frames = result?.stats?.frames;
    setStatus(`Done${frames ? ` · ${frames} frames` : ""} · ${secs} s`, "ok");
    log("done", `Finished ${result?.sceneNames?.join(", ") || "scene"}${frames ? ` (${frames} frames)` : ""} in ${secs} s`);
    // Let the last frame reach the recorder before stopping it.
    if (thisRun.recorder) setTimeout(() => finishRecording(thisRun), 300);
    setRunning(false);
  } catch (error) {
    if (currentRun !== thisRun) return;
    currentRun = null;
    finishRecording(thisRun);
    setRunning(false);
    const msg = error?.message ?? String(error);
    setStatus("Error", "err");
    log("error", msg);
    console.error(error);
  }
}

// ------------------------------------------------------------------ record
function pickMime() {
  const types = ["video/mp4;codecs=avc1.640028", "video/mp4;codecs=avc1", "video/mp4",
    "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
  return types.find((t) => window.MediaRecorder?.isTypeSupported?.(t)) ?? "";
}
function startRecording(q, baseName, quality) {
  if (!window.MediaRecorder || !stage.captureStream) { log("error", "This browser can't record video from a canvas."); return null; }
  const mimeType = pickMime();
  const stream = stage.captureStream(q.fps);
  const rec = new MediaRecorder(stream, { ...(mimeType && { mimeType }), videoBitsPerSecond: q.bps });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    stream.getTracks().forEach((t) => t.stop());
    $("rec-dot").hidden = true; $("record").classList.remove("on"); $("record").textContent = "● Record";
    if (!chunks.length) return;
    const type = rec.mimeType || mimeType || "video/webm";
    const ext = type.includes("mp4") ? "mp4" : "webm";
    download(new Blob(chunks, { type }), `${safeName(baseName)}-${q.h}p.${ext}`);
    toast(`Saved ${safeName(baseName)}-${q.h}p.${ext}`);
  };
  rec.start(1000);
  $("rec-dot").hidden = false; $("record").classList.add("on"); $("record").textContent = "■ Stop recording";
  log("info", `Recording ${q.w}×${q.h} @ ${q.fps} fps (${(rec.mimeType || mimeType || "webm").split(";")[0]})`);
  return rec;
}
function finishRecording(run) {
  const rec = run?.recorder;
  if (rec && rec.state !== "inactive") rec.stop();
  if (run) run.recorder = null;
}
$("record").addEventListener("click", () => {
  const rec = currentRun?.recorder;
  // Loops and slides never finish on their own: the button then stops the recording.
  if (rec && rec.state !== "inactive") { finishRecording(currentRun); return; }
  void run({ record: true });
});

// ------------------------------------------------------------------ controls
$("run").addEventListener("click", () => void run());
$("stop").addEventListener("click", () => void stop("Stopped"));
const autoRunSoon = debounce(() => { if (!currentRun?.recorder) void run(); }, 1100);
$("autorun").checked = store.get("autorun", false);
$("autorun").addEventListener("change", (e) => store.set("autorun", e.target.checked));
for (const id of ["quality", "mode"]) {
  const el = $(id); el.value = store.get(id, el.value);
  el.addEventListener("change", () => { store.set(id, el.value); if (currentRun) void run(); });
}
$("scene").addEventListener("change", () => { if (currentRun) void run(); });
$("prev").addEventListener("click", () => controller?.previous?.());
$("next").addEventListener("click", () => controller?.next?.());
$("replay").addEventListener("click", () => (controller?.replay ? controller.replay() : run()));
$("fullscreen").addEventListener("click", () => toggleFullscreen());
function toggleFullscreen() {
  const el = $("stage-wrap");
  if (document.fullscreenElement) document.exitFullscreen(); else el.requestFullscreen?.().catch(() => {});
}
$("snapshot").addEventListener("click", () => {
  stage.toBlob((blob) => {
    if (!blob) return;
    const name = `${safeName($("scene").value || current().name.replace(/\.py$/, ""))}.png`;
    download(blob, name); toast(`Saved ${name}`);
  }, "image/png");
});

// Layout: side by side or stacked, with a draggable divider.
const main = $("main");
function setLayout(l) { main.classList.toggle("side", l === "side"); main.classList.toggle("stack", l === "stack"); store.set("layout", l); }
setLayout(store.get("layout", innerWidth < 760 ? "stack" : "side"));
main.style.setProperty("--split", store.get("split", "50%"));
$("layout").addEventListener("click", () => setLayout(main.classList.contains("side") ? "stack" : "side"));
const gutter = $("gutter");
gutter.addEventListener("pointerdown", (e) => {
  gutter.setPointerCapture(e.pointerId); gutter.classList.add("drag");
  const move = (ev) => {
    const r = main.getBoundingClientRect(), side = main.classList.contains("side");
    const pct = side ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
    main.style.setProperty("--split", `${Math.round(Math.min(.85, Math.max(.15, pct)) * 1000) / 10}%`);
  };
  const up = () => {
    gutter.classList.remove("drag"); store.set("split", main.style.getPropertyValue("--split"));
    gutter.removeEventListener("pointermove", move); gutter.removeEventListener("pointerup", up);
  };
  gutter.addEventListener("pointermove", move); gutter.addEventListener("pointerup", up);
});

// File menu
const menu = $("file-menu-list"), menuBtn = $("file-menu");
const closeMenu = () => { menu.hidden = true; menuBtn.setAttribute("aria-expanded", "false"); };
menuBtn.addEventListener("click", (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; menuBtn.setAttribute("aria-expanded", String(!menu.hidden)); });
document.addEventListener("click", (e) => { if (!menu.contains(e.target)) closeMenu(); });
$("file").addEventListener("change", (e) => { void stop(); openFile(e.target.value); });
menu.addEventListener("click", async (e) => {
  const act = e.target.closest("button")?.dataset.act;
  if (!act) return;
  closeMenu();
  const f = current();
  if (act === "new") {
    const name = prompt("Name for the new script:", "scene.py");
    if (name?.trim()) addFile(name.trim(), TEMPLATE);
  } else if (act === "rename") {
    const name = prompt("Rename script:", f.name);
    if (name?.trim() && name.trim() !== f.name) { f.name = uniqueName(name.trim()); saveFiles(); renderFileList(); }
  } else if (act === "duplicate") {
    flushSave(); addFile(f.name.replace(/\.py$/, "") + "-copy.py", editor.getValue());
  } else if (act === "import") {
    $("import-input").click();
  } else if (act === "download") {
    flushSave(); download(new Blob([editor.getValue()], { type: "text/x-python" }), f.name);
  } else if (act === "share") {
    try {
      const hash = await wanim.build_embed_hash(editor.getValue(), { quality: $("quality").value });
      const url = location.href.split("#")[0] + hash;
      await navigator.clipboard.writeText(url).then(() => toast("Share link copied"), () => { prompt("Copy this link:", url); });
    } catch (err) { log("error", "Could not make a share link: " + (err?.message ?? err)); }
  } else if (act === "delete") {
    if (!confirm(`Delete “${f.name}”? This can't be undone.`)) return;
    void stop();
    files = files.filter((x) => x.id !== f.id);
    if (!files.length) files.push({ id: crypto.randomUUID(), name: "scene.py", code: TEMPLATE, updated: Date.now() });
    currentId = files[0].id; saveFiles(); renderFileList(); openFile(currentId);
  }
});

// Open .py files: file picker or drag and drop anywhere.
async function importFiles(list) {
  let last = null;
  for (const file of list) {
    if (!/\.py$|\.txt$/i.test(file.name) && file.type && !file.type.startsWith("text")) continue;
    last = addFile(file.name, await file.text());
  }
  if (last) toast(list.length > 1 ? `Opened ${list.length} files` : `Opened ${last.name}`);
}
$("import-input").addEventListener("change", (e) => { void importFiles([...e.target.files]); e.target.value = ""; });
let dragDepth = 0;
addEventListener("dragenter", (e) => { if (e.dataTransfer?.types?.includes("Files")) { dragDepth++; $("drop").hidden = false; } });
addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("drop").hidden = true; } });
addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); });
addEventListener("drop", (e) => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault(); dragDepth = 0; $("drop").hidden = true;
  void importFiles([...e.dataTransfer.files]);
});

// Keyboard shortcuts
const typing = () => document.activeElement?.closest?.(".cm-editor, input, select, textarea");
document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key === "Enter") { e.preventDefault(); e.stopPropagation(); void run(); return; }
  if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); flushSave(); toast("Saved in this browser"); return; }
  if (e.key === "Escape" && !menu.hidden) { closeMenu(); return; }
  if (e.key === "Escape" && currentRun && !document.fullscreenElement) { void stop("Stopped"); return; }
  if (typing() || mod || e.altKey) return;
  if ($("mode").value === "slides" && controller) {
    if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") { e.preventDefault(); controller.next?.(); }
    if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); controller.previous?.(); }
  }
  if (e.key === "f" || e.key === "F") toggleFullscreen();
}, { capture: true });

// ------------------------------------------------------------------ start
renderFileList();
updateSceneList();
// A share link (#c=...) opens its code as a new script.
if (/[#&]c=/.test(location.hash)) {
  try {
    const { code, quality } = await wanim.decode_embed_hash(location.hash);
    const existing = files.find((f) => f.code === code);
    if (existing) openFile(existing.id); else addFile("shared.py", code);
    if (quality && QUALITY[quality]) { $("quality").value = quality; }
    toast("Opened shared scene");
  } catch (err) { log("error", "Could not open the shared link: " + (err?.message ?? err)); }
  history.replaceState(null, "", location.pathname + location.search);
}
setStatus("Ready");
window.__wanimEditor = { editor, run, stop, files: () => files };
