// The Sculta engine (WebAssembly), off the main thread, so a slow model never
// freezes the page (and a stuck one can be stopped by ending the worker).
//
// In:  { id, type: "init" }
//      { id, type: "run", code, unit, dialect, strict, assets: [{ name, bytes }] }
//      { id, type: "export", format, view?, size?, mode?, transparent? }
//      { id, type: "lint" } | { id, type: "topic", name }
// Out: { id, ok: true, ...result } | { id, ok: false, error, line? }
import { loadSculta } from "sculta-3d";

const WASM_URL = new URL("./sculta.wasm", import.meta.url);
let engine = null;
let session = null;

// Every function the language knows, from the engine itself: an unknown
// call's error lists them.
function knownFunctions() {
  const s = engine.createSession();
  try { s.eval("__list_functions__()"); } catch (e) {
    const m = /accepted:\s*([\w\s,]+)/.exec(String(e?.message ?? e));
    if (m) return m[1].split(/[\s,]+/).filter(Boolean);
  } finally { s.free(); }
  return [];
}

function plainObservation(o) {
  const parts = {};
  for (const [name, p] of Object.entries(o.parts ?? {})) {
    parts[name] = { tris: p.tris, watertight: p.watertight, volume: p.volume, size: p.size, components: p.components, genus: p.genus };
  }
  return { ok: o.ok, text: o.text, warnings: o.warnings ?? [], diff: o.diff ?? "", ms: o.elapsed_ms, approximate: !!o.boolean_approximate, parts };
}

self.onmessage = async (event) => {
  const msg = event.data;
  try {
    let result = {}, transfer = [];
    if (msg.type === "init") {
      engine = await loadSculta(fetch(WASM_URL));
      result = { spec: engine.spec(), functions: knownFunctions() };
    } else if (msg.type === "run") {
      session?.free();
      session = engine.createSession();
      for (const a of msg.assets ?? []) session.insertAsset(a.name, a.bytes);
      const obs = session.eval(msg.code, { dialect: msg.dialect || "pipe", strict: msg.strict !== false, ...(msg.unit && { unit: msg.unit }) });
      result = { obs: plainObservation(obs) };
      if (Object.keys(obs.parts ?? {}).length) {
        const glb = session.exportSceneBytes("glb");
        result.glb = glb;
        transfer = [glb.buffer];
      }
    } else if (msg.type === "export") {
      if (!session) throw new Error("Run the model first.");
      const f = msg.format;
      if (f === "svg") result = { text: session.exportSceneSvg() };
      else if (f === "png") {
        const bytes = session.exportViewPngBytes({ scene: true, size: msg.size ?? 1024, view: msg.view ?? "quad", mode: msg.mode ?? "shaded", transparent: !!msg.transparent, labels: msg.view === "quad" || !msg.view });
        result = { bytes }; transfer = [bytes.buffer];
      } else {
        const bytes = session.exportSceneBytes(f);
        result = { bytes }; transfer = [bytes.buffer];
      }
    } else if (msg.type === "lint") {
      if (!session) throw new Error("Run the model first.");
      result = { text: session.lint().text };
    } else if (msg.type === "topic") {
      result = { text: engine.specTopic(msg.name) };
    }
    self.postMessage({ id: msg.id, ok: true, ...result }, transfer);
  } catch (error) {
    const text = String(error?.message ?? error);
    const m = /\bline (\d+)/i.exec(text);
    self.postMessage({ id: msg.id, ok: false, error: text, line: m ? +m[1] : null });
  }
};
