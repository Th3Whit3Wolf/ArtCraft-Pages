// Manim scenes via Wanim (Python -> JavaScript -> live canvas).
// Wanim's bundles are loaded on first use through the page's import map
// ("wanim", "numpy-ts", "py2js" -> ./wanim/*.js).
// numpy works out of the box (Wanim's numpy-ts facade). manim_physics is our
// port (physics/manim_physics.py), run as a prelude when a scene imports it.
import MANIM_PHYSICS from "./physics/manim_physics.py";
import TYPST_MOBJECT from "./typst/typst_mobject.py";
import * as physicsEngine from "./physics/engine.js";
import { EMBEDDED, embeddedNames, embeddedText, embeddedUrl } from "./assets.js";
import { usesTypst, rewriteTypstImports } from "./manim-typst.js";
import { pickFrames } from "./manim-frames.js";

export const TYPST_NAMES = ["Typst", "MathTypst"];
export const PHYSICS_NAMES = ["Charge", "ElectricField", "Wire", "MagneticField", "Lens", "Ray", "SpaceScene", "Space",
  "Pendulum", "MultiPendulum", "RadialWave", "LinearWave", "StandingWave"];

// `from manim_physics import …` lines become `pass` (the names are globals
// from the prelude); `import manim_physics [as mp]` binds a namespace. Line
// numbers stay the same, so error locations still match the editor.
const MP_FROM_PAREN = /^([ \t]*)from[ \t]+manim_physics(?:\.[\w.]+)?[ \t]+import[ \t]*\(([^)]*)\)/gm;
const MP_FROM = /^([ \t]*)from[ \t]+manim_physics(?:\.[\w.]+)?[ \t]+import[ \t]+[^\n]*$/gm;
const MP_IMPORT = /^([ \t]*)import[ \t]+manim_physics(?:\.[\w.]+)?(?:[ \t]+as[ \t]+(\w+))?[ \t]*(?:#[^\n]*)?$/gm;
export function rewritePhysicsImports(src) {
  let physics = false;
  const out = src
    .replace(MP_FROM_PAREN, (m, ind) => { physics = true; return ind + "pass" + "\n".repeat((m.match(/\n/g) ?? []).length); })
    .replace(MP_FROM, (m, ind) => { physics = true; return ind + "pass"; })
    .replace(MP_IMPORT, (m, ind, alias) => { physics = true; return `${ind}${alias ?? "manim_physics"} = __manim_physics__`; });
  return { source: out, physics };
}
const PRELUDE = MANIM_PHYSICS + `

class __ManimPhysicsModule:
    pass


__manim_physics__ = __ManimPhysicsModule()
${PHYSICS_NAMES.map((n) => `__manim_physics__.${n} = ${n}`).join("\n")}
`;

export const QUALITY = {
  "-ql": { label: "480p · 15 fps", w: 854, h: 480, fps: 15, bps: 4e6 },
  "-qm": { label: "720p · 30 fps", w: 1280, h: 720, fps: 30, bps: 8e6 },
  "-qh": { label: "1080p · 60 fps", w: 1920, h: 1080, fps: 60, bps: 16e6 },
  "-q4k": { label: "4K · 60 fps", w: 3840, h: 2160, fps: 60, bps: 40e6 },
};

let mods = null;
async function load() {
  mods ??= (async () => {
    const np = await import("numpy-ts");
    try { np.configureWasm({ maxMemory: 1024 * 1024 * 1024 }); } catch (e) { console.warn("numpy-ts:", e.message); }
    const py2js = await import("py2js");
    const wanim = await import("wanim");
    // Wanim's text fonts come from jsDelivr by default; use the copies shipped
    // with this app when they're there.
    const local = new URL("./wanim/fonts/", document.baseURI).href;
    const have = EMBEDDED ? new Set(embeddedNames("wanim/fonts/")) : null;
    const urls = await Promise.all((wanim.DEFAULT_FONT_URLS ?? []).map(async (u) => {
      const file = u.split("/").pop();
      if (EMBEDDED) return have.has("wanim/fonts/" + file) ? embeddedUrl("wanim/fonts/" + file) : u;
      const mine = local + file;
      return (await fetch(mine, { method: "HEAD" }).then((r) => r.ok, () => false)) ? mine : u;
    }));
    wanim.configure_fonts(urls.length ? urls : wanim.DEFAULT_FONT_URLS);
    if (EMBEDDED && !window.RapydScript) {
      const s = document.createElement("script");
      s.textContent = await embeddedText("wanim/rapydscript.js");
      document.head.append(s);
    }
    await new Promise((resolve, reject) => {
      if (window.RapydScript) return resolve();
      const s = document.createElement("script");
      s.src = new URL("./wanim/rapydscript.js", document.baseURI).href;
      s.onload = resolve;
      s.onerror = () => reject(new Error("Could not load the Python compiler (wanim/rapydscript.js)."));
      document.head.append(s);
    });
    return { py2js, wanim };
  })();
  try { return await mods; } catch (e) { mods = null; throw e; }
}

export async function wanimNames() {
  const { wanim } = await load();
  return Object.keys(wanim).filter((k) => /^[A-Za-z]\w*$/.test(k) && !/^(render_|build_|decode_|encode_|parse_|configure_|preload_|DEFAULT_)/.test(k));
}
export async function numpyNames() {
  const np = await import("numpy-ts");
  return [...new Set([...Object.keys(np).filter((k) => /^[a-z][a-z0-9_]*$/.test(k)), "pi", "e", "inf", "nan", "linalg", "random"])].sort();
}
export async function buildShareHash(code, quality) { const { wanim } = await load(); return wanim.build_embed_hash(code, { quality }); }
export async function decodeShareHash(hash) { const { wanim } = await load(); return wanim.decode_embed_hash(hash); }

export function scenesInSource(src) {
  return [...src.matchAll(/^class\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*:/gm)].filter((m) => /Scene/.test(m[2])).map((m) => m[1]);
}

// Studio's Python libraries for a scene: manim_physics if it's imported, the
// Typst mobjects if it makes any. Both are a "prelude" compiled with the scene.
function prepare(source, typst) {
  const { source: noPhysics, physics } = rewritePhysicsImports(source);
  const code = rewriteTypstImports(noPhysics);
  const withTypst = !!typst && usesTypst(code);
  const prelude = (withTypst ? TYPST_MOBJECT + "\n" : "") + (physics ? PRELUDE : "");
  const options = !prelude ? {} : {
    prelude, preludeName: "studio_prelude.py",
    preludeNames: [...(withTypst ? TYPST_NAMES : []), ...(physics ? PHYSICS_NAMES : [])],
    globals: { ...(physics && { __mp_engine: physicsEngine }), ...(withTypst && { __studio_typst: typst }) },
  };
  return { code, options, withTypst };
}

let hiddenBox = null;
function offscreenCanvas() {
  if (!hiddenBox) {
    hiddenBox = document.createElement("div");
    hiddenBox.style.cssText = "position:fixed;left:-10000px;top:0;width:10px;height:10px;overflow:hidden;visibility:hidden";
    document.body.append(hiddenBox);
  }
  const c = document.createElement("canvas");
  hiddenBox.replaceChildren(c);
  return c;
}

export class ManimRunner {
  constructor({ canvas, onStatus, onLog, onScenes, onRecording, onSaved, typst }) {
    Object.assign(this, { canvas, onStatus, onLog, onScenes, onRecording, onSaved, typst });
    this.current = null;      // { abort, promise, recorder }
    this.controller = null;   // wanim navigation: next / previous / replay / restart
  }

  // Typst mobjects: run the scene once quickly (animations skipped, nothing
  // drawn) to collect the Typst it makes, then compile it all.
  async typesetTypst(prepared, sceneName, quality) {
    if (!prepared.withTypst) return;
    const { py2js, wanim } = await load();
    const config = wanim.config;
    const saved = config.save_last_frame;
    config.save_last_frame = true;
    try {
      await py2js.runPythonOnCanvas(prepared.code, offscreenCanvas(), {
        ...prepared.options, quality, sceneName: sceneName || undefined, mode: "normal",
        realtime: false, drawFrames: false, recordFrames: false,
      });
    } catch (e) { console.debug("Typst dry run:", e?.message ?? e); /* the real run reports errors */ } finally {
      config.save_last_frame = saved;
      if (quality) wanim.apply_quality(quality);
    }
    if (this.typst.pending) {
      this.onStatus("Typesetting Typst…", "busy");
      await this.typst.fill();
    }
  }

  /**
   * Render a scene off screen, as fast as it computes (for Manim in Typst).
   * Returns { frames, meta, wanim, raster, pick(what) }: pick gives MJSON
   * frames (drawn as SVG by the caller), or PNG bytes if the scene can't be
   * recorded as vectors (images, point clouds) or raster is asked for.
   */
  async renderOffscreen({ source, sceneName, quality = "-qm", raster = false, wants = [] }) {
    const { py2js, wanim } = await load();
    const prepared = prepare(source, this.typst);
    await this.typesetTypst(prepared, sceneName, quality);
    const run = async (asRaster) => {
      const canvas = offscreenCanvas();
      const shots = new Map();      // "pl:N" | "t:X" -> canvas
      const times = wants.filter((w) => w.startsWith("t=")).map((w) => parseFloat(w.slice(2)));
      let renderer = null;
      const snap = (key) => {
        const cam = renderer.camera;
        const c = shots.get(key) ?? Object.assign(document.createElement("canvas"), { width: cam.pixel_width, height: cam.pixel_height });
        c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
        shots.set(key, c);
      };
      const res = await py2js.runPythonOnCanvas(prepared.code, canvas, {
        ...prepared.options, quality, sceneName, mode: "normal", realtime: false,
        drawFrames: asRaster, recordFrames: !asRaster,
        onSceneReady: (scene) => {
          const r = scene.renderer;
          renderer = r;
          const add = r.add_frame.bind(r);
          r.add_frame = (frame, n = 1) => {
            const before = r.frames.length, count = r.stats.frames;
            add(frame, n);
            if (r.frames.length > before) r.frames[r.frames.length - 1].pl = r.num_plays;
            if (asRaster && r.stats.frames > count) {
              snap("pl:" + r.num_plays);
              const fps = r.camera.frame_rate;
              for (const T of times) if (!shots.has("t:" + T) && r.stats.frames / fps > T) snap("t:" + T);
            }
          };
        },
      });
      return { res, shots };
    };
    let out, asRaster = raster;
    try { out = await run(asRaster); } catch (e) {
      if (asRaster || !/cannot be serialized/i.test(e?.message ?? "")) throw e;
      asRaster = true;
      out = await run(true);
    }
    const { frames = [], meta } = out.res.result ?? {};
    if (!asRaster) return { frames, meta, wanim, raster: false, pick: (w) => pickFrames(frames, meta?.frame_rate ?? 30, w) };
    const png = new Map();
    for (const [k, c] of out.shots) png.set(k, new Uint8Array(await (await new Promise((r) => c.toBlob(r, "image/png"))).arrayBuffer()));
    const ends = [...png.keys()].filter((k) => k.startsWith("pl:")).sort((a, b) => +a.slice(3) - +b.slice(3)).map((k) => png.get(k));
    const pick = (w) => {
      if (w.startsWith("t=")) return [png.get("t:" + parseFloat(w.slice(2))) ?? ends.at(-1)].filter(Boolean);
      if (w.startsWith("step=")) return [ends[Math.max(1, Math.min(ends.length, parseInt(w.slice(5), 10) || 1)) - 1]].filter(Boolean);
      if (w === "steps") return ends;
      return ends.slice(-1);
    };
    return { frames: [], meta, wanim, raster: true, pick };
  }
  get running() { return !!this.current; }

  async stop(reason) {
    const run = this.current;
    if (!run) return;
    this.current = null;
    run.abort.abort();
    if (run.promise) { try { await run.promise; } catch { /* aborted */ } }
    this.finishRecording(run);
    if (reason) { this.onStatus(reason, ""); this.onLog("info", reason); }
  }

  async run({ source, quality = "-qm", mode = "normal", sceneName, record = false, baseName = "scene", again = false }) {
    await this.stop();
    const q = QUALITY[quality] ?? QUALITY["-qm"];
    const run = { abort: new AbortController(), promise: null, recorder: null };
    this.current = run;
    this.controller = null;
    this.onStatus("Loading Manim…", "busy");
    const started = performance.now();
    try {
      const { py2js } = await load();
      if (this.current !== run) return null;
      this.onStatus("Compiling…", "busy");
      if (record) {
        this.canvas.width = q.w; this.canvas.height = q.h;
        run.recorder = this.startRecording(q, sceneName || baseName);
      }
      const prepared = prepare(source, this.typst);
      if (prepared.withTypst) {
        await this.typesetTypst(prepared, sceneName, quality);
        if (this.current !== run) return null;
      }
      run.promise = py2js.runPythonOnCanvas(prepared.code, this.canvas, {
        quality, mode, sceneName: sceneName || undefined, realtime: true, drawFrames: true, recordFrames: false,
        ...prepared.options,
        signal: run.abort.signal,
        onScene: (name) => { if (this.current === run) this.onStatus(`Playing ${name}`, "busy"); },
        onController: (c) => { this.controller = c; },
        onMessage: (m) => this.onMessage?.(m),
      });
      const result = await run.promise;
      if (this.current !== run) return null;
      this.current = null;
      if (result?.sceneNames?.length) this.onScenes(result.sceneNames);
      const secs = ((performance.now() - started) / 1000).toFixed(1);
      const frames = result?.stats?.frames;
      this.onStatus(`Done${frames ? ` · ${frames} frames` : ""} · ${secs} s`, "ok");
      this.onLog("done", `Finished ${result?.sceneNames?.join(", ") || "scene"}${frames ? ` (${frames} frames)` : ""} in ${secs} s`);
      if (run.recorder) setTimeout(() => this.finishRecording(run), 300);
      // Typst made only during the animation (in an updater…): typeset it now
      // and play the scene again, once.
      if (prepared.withTypst && this.typst.pending && !again && !record) {
        const n = await this.typst.fill();
        this.onLog("info", `Typeset ${n} more Typst snippet${n > 1 ? "s" : ""} made during the animation; playing again.`);
        return this.run({ source, quality, mode, sceneName, record, baseName, again: true });
      }
      return result;
    } catch (error) {
      if (this.current !== run) return null;
      this.current = null;
      this.finishRecording(run);
      this.onStatus("Error", "err");
      throw error;
    }
  }

  startRecording(q, baseName) {
    if (!window.MediaRecorder || !this.canvas.captureStream) { this.onLog("error", "This browser can't record video from a canvas."); return null; }
    const types = ["video/mp4;codecs=avc1.640028", "video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported?.(t)) ?? "";
    const stream = this.canvas.captureStream(q.fps);
    const rec = new MediaRecorder(stream, { ...(mimeType && { mimeType }), videoBitsPerSecond: q.bps });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      this.onRecording(false);
      if (!chunks.length) return;
      const type = rec.mimeType || mimeType || "video/webm";
      const ext = type.includes("mp4") ? "mp4" : "webm";
      this.onSaved(new Blob(chunks, { type }), `${baseName.replace(/[^\w.-]+/g, "_")}-${q.h}p.${ext}`);
    };
    rec.start(1000);
    this.onRecording(true);
    this.onLog("info", `Recording ${q.w}×${q.h} @ ${q.fps} fps (${(rec.mimeType || mimeType || "webm").split(";")[0]})`);
    return rec;
  }
  finishRecording(run) {
    const rec = run?.recorder;
    if (rec && rec.state !== "inactive") rec.stop();
    if (run) run.recorder = null;
  }
  stopRecording() { if (this.current?.recorder) this.finishRecording(this.current); }
  get recording() { return !!this.current?.recorder && this.current.recorder.state !== "inactive"; }

  snapshot() { return new Promise((r) => this.canvas.toBlob(r, "image/png")); }
}
