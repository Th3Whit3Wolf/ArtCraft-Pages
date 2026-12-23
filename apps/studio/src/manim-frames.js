// Manim in Typst: pictures of the project's Manim scenes in a Typst document.
//
//   #import "/.studio/manim.typ": manim, manim-steps
//   #manim("scene.py", "Intro")               // the last frame
//   #manim("scene.py", "Intro", t: 1.5)       // the frame at 1.5 s
//   #manim("scene.py", "Intro", step: 2)      // the end of the 2nd animation
//   #manim-steps("scene.py", "Intro")         // the end of every animation (for slides)
//
// The helper is a file Studio adds to every project (/.studio/manim.typ). It
// looks each picture up in /.manim/index.json, and leaves a note (metadata
// <studio-manim>) saying what it wants. After a compile Studio reads those
// notes, renders what's missing or out of date with Wanim, off screen and
// without waiting for real time, writes the pictures to /.manim/, and compiles
// again. Pictures are vector (SVG): Wanim's own drawing code paints each frame
// onto a stand-in canvas that writes SVG paths. Scenes Wanim can't record that
// way (images, point clouds) fall back to PNG.

export const HELPER_PATH = ".studio/manim.typ";
export const INDEX_PATH = ".manim/index.json";

export const HELPER = `// Manim scenes in Typst, from Studio (this file is part of Studio, not your project).
// Studio renders the scenes this asks for with Wanim (the Manim preview's
// engine) and stores the pictures in /.manim/; a grey box stands in until then.
//
//   #import "/.studio/manim.typ": manim, manim-steps
//   #manim("scene.py", "Intro")              // the last frame
//   #manim("scene.py", "Intro", t: 1.5)      // the frame at 1.5 s
//   #manim("scene.py", "Intro", step: 2)     // the end of the 2nd animation (play or wait)
//   #manim-steps("scene.py", "Intro")        // an array: the end of each animation
//
// Options: width, height (default: the full width, 16:9), background: false
// (transparent), format: "png" (a picture instead of vector), and any other
// argument of image().
#let _index = json("/${INDEX_PATH}")

#let _key(r) = (r.file, r.scene, r.what, if r.background { "bg" } else { "clear" }, r.format).join("|")

#let _size(width, height, avail) = {
  let resolve(v, full) = if type(v) == ratio { v * full } else if type(v) == relative { v.ratio * full + v.length } else { v }
  let w = resolve(width, avail.width)
  let h = resolve(height, avail.height)
  if w == auto and h == auto { w = avail.width }
  if h == auto { h = w * 9 / 16 }
  if w == auto { w = h * 16 / 9 }
  (w, h)
}

#let _placeholder(r, width, height, body) = layout(avail => {
  let (w, h) = _size(width, height, avail)
  box(width: w, height: h, fill: luma(238), stroke: 0.5pt + luma(180), radius: 3pt, inset: 6pt,
    align(center + horizon, text(size: 9pt, fill: luma(80), font: ("Libertinus Serif", "New Computer Modern"))[
      #r.scene (#r.file) \\ #body
    ]))
})

#let _image(path, width, height, args) = image(path,
  width: if width == auto and height == auto { 100% } else { width }, height: height, ..args)

#let _what(t, step) = if t != auto { "t=" + str(t) } else if step != auto { "step=" + str(step) } else { "last" }

#let manim(file, scene, t: auto, step: auto, width: auto, height: auto, background: true, format: "svg", ..args) = {
  let r = (file: file, scene: scene, what: _what(t, step), background: background, format: format)
  let hit = _index.at(_key(r), default: none)
  [#metadata(r)<studio-manim>]
  if hit == none { _placeholder(r, width, height, [rendering…]) }
  else if "error" in hit { _placeholder(r, width, height, text(fill: red.darken(30%), hit.error)) }
  else { _image(hit.frames.first(), width, height, args.named()) }
}

#let manim-steps(file, scene, width: auto, height: auto, background: true, format: "svg", ..args) = {
  let r = (file: file, scene: scene, what: "steps", background: background, format: format)
  let hit = _index.at(_key(r), default: none)
  let note = [#metadata(r)<studio-manim>]
  if hit == none { (note + _placeholder(r, width, height, [rendering…]),) }
  else if "error" in hit { (note + _placeholder(r, width, height, text(fill: red.darken(30%), hit.error)),) }
  else { hit.frames.map(f => note + _image(f, width, height, args.named())) }
}
`;

// ------------------------------------------------------------------ a canvas that writes SVG
const r2 = (x) => Math.round(x * 100) / 100;
const mulT = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function cssColor(v) {
  if (typeof v !== "string") return null;
  let m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/i.exec(v);
  if (m) return { hex: "#" + [m[1], m[2], m[3]].map((x) => Math.round(+x).toString(16).padStart(2, "0")).join(""), a: m[4] === undefined ? 1 : +m[4] };
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(v);
  if (m) return { hex: "#" + m[1].toLowerCase(), a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  m = /^#([0-9a-f]{3})$/i.exec(v);
  if (m) return { hex: "#" + [...m[1]].map((c) => c + c).join("").toLowerCase(), a: 1 };
  return { hex: "#000000", a: 1 };
}

class SvgPath {
  constructor() { this.ops = []; }
  moveTo(x, y) { this.ops.push(["M", x, y]); }
  lineTo(x, y) { this.ops.push(["L", x, y]); }
  bezierCurveTo(a, b, c, d, e, f) { this.ops.push(["C", a, b, c, d, e, f]); }
  quadraticCurveTo(a, b, c, d) { this.ops.push(["Q", a, b, c, d]); }
  closePath() { this.ops.push(["Z"]); }
  rect(x, y, w, h) { this.ops.push(["M", x, y], ["L", x + w, y], ["L", x + w, y + h], ["L", x, y + h], ["Z"]); }
  addPath(p) { this.ops.push(...p.ops); }
}

class Gradient {
  constructor(x0, y0, x1, y1) { Object.assign(this, { x0, y0, x1, y1, stops: [] }); }
  addColorStop(o, c) { this.stops.push([o, c]); }
}

class SvgCtx {
  constructor(width, height) {
    this.canvas = { width, height };
    this.m = [1, 0, 0, 1, 0, 0];
    this.stack = [];
    this.fillStyle = "#000"; this.strokeStyle = "#000"; this.lineWidth = 1; this.lineJoin = "miter"; this.lineCap = "butt"; this.globalAlpha = 1;
    this.imageSmoothingEnabled = true; this.imageSmoothingQuality = "high";
    this.path = [];
    this.out = []; this.defs = []; this.ids = 0;
  }
  setTransform(a, b, c, d, e, f) { this.m = typeof a === "object" ? [a.a, a.b, a.c, a.d, a.e, a.f] : [a, b, c, d, e, f]; }
  transform(a, b, c, d, e, f) { this.m = mulT(this.m, [a, b, c, d, e, f]); }
  translate(x, y) { this.transform(1, 0, 0, 1, x, y); }
  scale(x, y) { this.transform(x, 0, 0, y, 0, 0); }
  getTransform() { const [a, b, c, d, e, f] = this.m; return { a, b, c, d, e, f }; }
  save() { this.stack.push([this.m, this.fillStyle, this.strokeStyle, this.lineWidth, this.lineJoin, this.lineCap, this.globalAlpha]); }
  restore() { const s = this.stack.pop(); if (s) [this.m, this.fillStyle, this.strokeStyle, this.lineWidth, this.lineJoin, this.lineCap, this.globalAlpha] = s; }
  beginPath() { this.path = []; }
  moveTo(x, y) { this.path.push(["M", ...apply(this.m, x, y)]); }
  lineTo(x, y) { this.path.push(["L", ...apply(this.m, x, y)]); }
  bezierCurveTo(a, b, c, d, e, f) { this.path.push(["C", ...apply(this.m, a, b), ...apply(this.m, c, d), ...apply(this.m, e, f)]); }
  quadraticCurveTo(a, b, c, d) { this.path.push(["Q", ...apply(this.m, a, b), ...apply(this.m, c, d)]); }
  closePath() { this.path.push(["Z"]); }
  rect(x, y, w, h) { this.moveTo(x, y); this.lineTo(x + w, y); this.lineTo(x + w, y + h); this.lineTo(x, y + h); this.closePath(); }
  arc(x, y, r, a0, a1, ccw) {   // as line segments (only point clouds use it)
    const n = 24, span = ccw ? a0 - a1 : a1 - a0;
    for (let i = 0; i <= n; i++) { const t = a0 + (ccw ? -1 : 1) * span * i / n; this[i ? "lineTo" : "moveTo"](x + r * Math.cos(t), y + r * Math.sin(t)); }
  }
  setLineDash() {} drawImage() {} putImageData() {} clearRect() {} clip() {}
  createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  createLinearGradient(x0, y0, x1, y1) { return new Gradient(x0, y0, x1, y1); }
  createRadialGradient(x0, y0) { return new Gradient(x0, y0, x0, y0); }
  d(ops) {
    return ops.map((o) => o[0] + (o.length > 1 ? " " + o.slice(1).map(r2).join(" ") : "")).join(" ");
  }
  pathOps(p) {
    if (!p) return this.path;
    return p.ops.map((o) => {
      if (o[0] === "Z") return o;
      const pts = [];
      for (let i = 1; i < o.length; i += 2) pts.push(...apply(this.m, o[i], o[i + 1]));
      return [o[0], ...pts];
    });
  }
  paint(style) {
    if (style instanceof Gradient) {
      const id = `g${++this.ids}`;
      const [x0, y0] = apply(this.m, style.x0, style.y0), [x1, y1] = apply(this.m, style.x1, style.y1);
      const stops = style.stops.map(([o, c]) => { const k = cssColor(c); return `<stop offset="${r2(o)}" stop-color="${k.hex}"${k.a < 1 ? ` stop-opacity="${r2(k.a)}"` : ""}/>`; }).join("");
      this.defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${r2(x0)}" y1="${r2(y0)}" x2="${r2(x1)}" y2="${r2(y1)}">${stops}</linearGradient>`);
      return { ref: `url(#${id})`, a: 1 };
    }
    const k = cssColor(style);
    return { ref: k.hex, a: k.a };
  }
  fill(p, rule) {
    if (typeof p === "string") { rule = p; p = null; }
    const ops = this.pathOps(p);
    if (!ops.length) return;
    const c = this.paint(this.fillStyle), a = c.a * this.globalAlpha;
    if (a <= 0) return;
    this.out.push(`<path d="${this.d(ops)}" fill="${c.ref}"${a < 1 ? ` fill-opacity="${r2(a)}"` : ""}${rule === "evenodd" ? ' fill-rule="evenodd"' : ""}/>`);
  }
  stroke(p) {
    const ops = this.pathOps(p);
    if (!ops.length || this.lineWidth <= 0) return;
    const c = this.paint(this.strokeStyle), a = c.a * this.globalAlpha;
    if (a <= 0) return;
    const w = this.lineWidth * Math.sqrt(Math.abs(this.m[0] * this.m[3] - this.m[1] * this.m[2]));
    this.out.push(`<path d="${this.d(ops)}" fill="none" stroke="${c.ref}" stroke-width="${r2(w)}"${a < 1 ? ` stroke-opacity="${r2(a)}"` : ""}${this.lineJoin !== "miter" ? ` stroke-linejoin="${this.lineJoin}"` : ""}${this.lineCap !== "butt" ? ` stroke-linecap="${this.lineCap}"` : ""}/>`);
  }
  fillRect(x, y, w, h) {
    const c = this.paint(this.fillStyle), a = c.a * this.globalAlpha;
    if (a <= 0) return;
    const pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => apply(this.m, px, py));
    this.out.push(`<path d="M ${pts.map((p) => p.map(r2).join(" ")).join(" L ")} Z" fill="${c.ref}"${a < 1 ? ` fill-opacity="${r2(a)}"` : ""}/>`);
  }
  toSvg() {
    const { width: W, height: H } = this.canvas;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${this.defs.length ? `<defs>${this.defs.join("")}</defs>` : ""}\n${this.out.join("\n")}\n</svg>`;
  }
}

/** One recorded (MJSON) frame as SVG, drawn by Wanim's own painter. */
export function frameToSvg(wanim, frame, meta, { background = true } = {}) {
  const cam = frame.cam?.["3d"] && wanim.PreviewThreeDCamera ? new wanim.PreviewThreeDCamera() : new wanim.PreviewCamera();
  const ctx = new SvgCtx(cam.pixel_width, cam.pixel_height);
  const bg = background ? wanim.backgroundCss(meta) : "rgba(0, 0, 0, 0)";
  const saved = globalThis.Path2D;
  globalThis.Path2D = SvgPath;
  try { wanim.drawFrame(ctx, cam, frame, bg); } finally { globalThis.Path2D = saved; }
  return ctx.toSvg();
}

/** The frames a request wants, from the recorded frames (each with .pl, its animation number). */
export function pickFrames(frames, fps, what) {
  if (!frames.length) return [];
  const last = frames.at(-1);
  if (what.startsWith("t=")) {
    const T = parseFloat(what.slice(2));
    let n = 0;
    for (const f of frames) { n += Math.max(1, f.repeat ?? 1); if (n / fps > T) return [f]; }
    return [last];
  }
  // Frames grouped by animation. An animation's last frame is drawn just short
  // of its end; the next animation's first frame (drawn at its start, before
  // it changes anything) shows how the previous one finished.
  const groups = [];
  for (const f of frames) { if (!groups.length || groups.at(-1)[0].pl !== f.pl) groups.push([]); groups.at(-1).push(f); }
  const ends = groups.map((g, k) => groups[k + 1]?.[0] ?? g.at(-1));
  if (what.startsWith("step=")) return [ends[Math.max(0, Math.min(ends.length, parseInt(what.slice(5), 10) || 1) - 1)] ?? last];
  if (what === "steps") return ends.length ? ends : [last];
  return [last];
}

// ------------------------------------------------------------------ requests → pictures
function hash(s) {   // FNV-1a, 52 bits, as hex
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 0x01000193); h2 = Math.imul(h2 ^ c, 0x5bd1e995); }
  return ((h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0")).slice(0, 13);
}
const keyOf = (r) => [r.file, r.scene, r.what, r.background ? "bg" : "clear", r.format].join("|");

export class ManimFrames {
  /**
   * render({ source, sceneName, raster }) -> { frames, meta, wanim } (or throws)
   * readFile(path) -> string | null; sync({ set, remove }) -> Promise
   */
  constructor({ render, readFile, sync, log, status }) {
    Object.assign(this, { render, readFile, sync, log, status });
    this.index = {};          // key -> { frames: [paths] } | { error }
    this.made = new Map();    // key -> { hash, paths }
    this.files = new Map([[HELPER_PATH, { path: HELPER_PATH, text: HELPER }], [INDEX_PATH, { path: INDEX_PATH, text: "{}" }]]);
    this.busy = null;
    this.usedFiles = new Set();
  }
  /** The files Studio adds to the project for Typst (synced to the compiler, sent with exports). */
  entries() { return [...this.files.values()]; }
  wanted(sources) { return sources.some((s) => s.includes(HELPER_PATH)); }
  usesFile(path) { return this.usedFiles.has(path); }

  /** Render what the requests (metadata <studio-manim>) need. Returns true if any picture changed. */
  async update(requests) {
    if (this.busy) await this.busy;
    let done;
    this.busy = new Promise((r) => { done = r; });
    try { return await this.updateNow(requests); } finally { this.busy = null; done(); }
  }
  async updateNow(requests) {
    const byScene = new Map();
    for (const r of requests ?? []) {
      if (!r || typeof r.file !== "string" || typeof r.scene !== "string") continue;
      const sceneKey = [r.file, r.scene, r.background ? "bg" : "clear", r.format].join("|");
      if (!byScene.has(sceneKey)) byScene.set(sceneKey, { file: r.file, scene: r.scene, background: !!r.background, format: r.format, whats: new Set() });
      byScene.get(sceneKey).whats.add(String(r.what));
    }
    this.usedFiles = new Set([...byScene.values()].map((s) => s.file.replace(/^\//, "")));
    const set = [], remove = [];
    for (const job of byScene.values()) {
      const file = job.file.replace(/^\//, "");
      const source = this.readFile(file);
      const srcHash = source == null ? "missing" : hash(source);
      const todo = [...job.whats].filter((w) => this.made.get(keyOf({ ...job, what: w }))?.hash !== srcHash);
      if (!todo.length) continue;
      const setAll = (entry) => { for (const w of todo) this.index[keyOf({ ...job, what: w })] = entry; };
      if (source == null) {
        setAll({ error: `There's no ${file} in this project.` });
        for (const w of todo) this.made.set(keyOf({ ...job, what: w }), { hash: srcHash, paths: [] });
        continue;
      }
      this.status?.(`Rendering ${job.scene} for Typst…`);
      await new Promise((r) => setTimeout(r, 30));   // let the status paint before the (blocking) render
      const started = performance.now();
      try {
        const raster = job.format === "png";
        const out = await this.render({ source, sceneName: job.scene, raster, wants: todo });
        for (const w of todo) {
          const key = keyOf({ ...job, what: w });
          for (const p of this.made.get(key)?.paths ?? []) { this.files.delete(p); remove.push(p); }
          const base = `.manim/${hash(key + "|" + srcHash)}`;
          const paths = [];
          let prev = null;
          for (const [i, f] of out.pick(w).entries()) {
            if (out.raster) {
              const path = `${base}-${i}.png`;
              this.files.set(path, { path, bytes: f });
              paths.push(path); set.push(this.files.get(path));
            } else {
              const svg = frameToSvg(out.wanim, f, out.meta, { background: job.background });
              if (svg === prev) continue;     // a wait: same picture as before
              prev = svg;
              const path = `${base}-${i}.svg`;
              this.files.set(path, { path, text: svg });
              paths.push(path); set.push(this.files.get(path));
            }
          }
          this.index[key] = { frames: paths.map((p) => "/" + p) };
          this.made.set(key, { hash: srcHash, paths });
        }
        this.log?.("info", `Manim in Typst: rendered ${job.scene} (${todo.join(", ")}) in ${((performance.now() - started) / 1000).toFixed(1)} s${out.raster && !raster ? " as PNG (it has images or point clouds)" : ""}`);
      } catch (e) {
        const msg = (e?.message ?? String(e)).split("\n")[0];
        setAll({ error: msg });
        for (const w of todo) this.made.set(keyOf({ ...job, what: w }), { hash: srcHash, paths: [] });
        this.log?.("error", `Manim in Typst: ${job.scene} (${file}): ${msg}`);
      }
    }
    if (!set.length && !remove.length && !this.indexDirty()) return false;
    const index = { path: INDEX_PATH, text: JSON.stringify(this.index) };
    this.files.set(INDEX_PATH, index);
    this.lastIndex = index.text;
    await this.sync({ set: [...set, index], remove });
    return true;
  }
  indexDirty() { return JSON.stringify(this.index) !== (this.lastIndex ?? "{}"); }
}
