// Manim scenes via Wanim (Python -> JavaScript -> live canvas).
// Wanim's bundles are loaded on first use through the page's import map
// ("wanim", "numpy-ts", "py2js" -> ./wanim/*.js).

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
    const urls = await Promise.all((wanim.DEFAULT_FONT_URLS ?? []).map(async (u) => {
      const mine = local + u.split("/").pop();
      return (await fetch(mine, { method: "HEAD" }).then((r) => r.ok, () => false)) ? mine : u;
    }));
    wanim.configure_fonts(urls.length ? urls : wanim.DEFAULT_FONT_URLS);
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
export async function buildShareHash(code, quality) { const { wanim } = await load(); return wanim.build_embed_hash(code, { quality }); }
export async function decodeShareHash(hash) { const { wanim } = await load(); return wanim.decode_embed_hash(hash); }

export function scenesInSource(src) {
  return [...src.matchAll(/^class\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*:/gm)].filter((m) => /Scene/.test(m[2])).map((m) => m[1]);
}

export class ManimRunner {
  constructor({ canvas, onStatus, onLog, onScenes, onRecording, onSaved }) {
    Object.assign(this, { canvas, onStatus, onLog, onScenes, onRecording, onSaved });
    this.current = null;      // { abort, promise, recorder }
    this.controller = null;   // wanim navigation: next / previous / replay / restart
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

  async run({ source, quality = "-qm", mode = "normal", sceneName, record = false, baseName = "scene" }) {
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
      run.promise = py2js.runPythonOnCanvas(source, this.canvas, {
        quality, mode, sceneName: sceneName || undefined, realtime: true, drawFrames: true, recordFrames: false,
        signal: run.abort.signal,
        onScene: (name) => { if (this.current === run) this.onStatus(`Playing ${name}`, "busy"); },
        onController: (c) => { this.controller = c; },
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
