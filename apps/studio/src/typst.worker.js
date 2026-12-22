// Typst compiler + renderer, running off the main thread.
//
// Messages in:  { id, type: "init", base, fonts? }
//               { id, type: "sync", set: [{ path, text } | { path, bytes }], remove: [path] }
//               { id, type: "fonts", fonts: [Uint8Array | url] } (project or extra fonts changed)
//               { id, type: "compile", main, format: "vector" | "pdf" }
//               { id, type: "query", main, selector, field? }   (e.g. speaker notes)
// Messages out: { id, ok: true, ...result } | { id, ok: false, error }
//
// Paths are project-relative ("main.typ", "img/a.png"); the compiler sees them
// at "/main.typ", "/img/a.png".

import { createTypstCompiler, createTypstRenderer, FetchPackageRegistry, MemoryAccessModel, loadFonts } from "@myriaddreamin/typst.ts";
import { withAccessModel, withPackageRegistry } from "@myriaddreamin/typst.ts/options.init";

let base = "";               // URL of the app folder, ending in "/"
let compiler = null;
let renderer = null;
let projectFonts = [];       // Uint8Array[] (project fonts) and URLs (extra fonts the document names)
const files = new Map();     // path -> { text } | { bytes }
const enc = new TextEncoder();

// Packages: the copies shipped with the site (./packages/) first, then
// packages.typst.org. Typst asks synchronously, so this uses sync XHR (fine
// in a worker).
class LocalFirstRegistry extends FetchPackageRegistry {
  pullPackageData(spec) {
    const urls = [
      `${base}packages/${spec.namespace}/${spec.name}-${spec.version}.tar.gz`,
      `https://packages.typst.org/${spec.namespace}/${spec.name}-${spec.version}.tar.gz`,
    ];
    for (const url of urls) {
      try {
        const req = new XMLHttpRequest();
        req.overrideMimeType("text/plain; charset=x-user-defined");
        req.open("GET", url, false);
        req.send(null);
        if (req.status === 200 && typeof req.response === "string") {
          return Uint8Array.from(req.response, (c) => c.charCodeAt(0) & 0xff);
        }
      } catch { /* offline or blocked: try the next source */ }
    }
    return undefined;
  }
}

const isText = (path) => /\.(typ|bib|ya?ml|json|toml|csv|tsv|txt|xml|md|svg|tex|css|html?)$/i.test(path);

function applyFile(path, entry) {
  const abs = "/" + path;
  if (/\.typ$/i.test(path) && entry.text !== undefined) compiler.addSource(abs, entry.text);
  else compiler.mapShadow(abs, entry.bytes ?? enc.encode(entry.text ?? ""));
}

async function buildCompiler() {
  const am = new MemoryAccessModel();
  const c = createTypstCompiler();
  await c.init({
    getModule: () => `${base}wasm/typst_ts_web_compiler_bg.wasm`,
    beforeBuild: [
      // Typst's standard text fonts, shipped with the site, plus project fonts.
      loadFonts(projectFonts, { assets: ["text"], assetUrlPrefix: { text: `${base}fonts/`, _: `${base}fonts/` } }),
      withAccessModel(am),
      withPackageRegistry(new LocalFirstRegistry(am)),
    ],
  });
  compiler = c;
  for (const [path, entry] of files) applyFile(path, entry);
}

async function ensureRenderer() {
  if (renderer) return renderer;
  const r = createTypstRenderer();
  await r.init({ getModule: () => `${base}wasm/typst_ts_renderer_bg.wasm` });
  renderer = r;
  return r;
}

function normalizeDiagnostics(list) {
  // "full" diagnostics: { package, path, severity, range: "l:c-l:c", message }
  return (list ?? []).map((d) => {
    if (typeof d === "string") return { severity: "error", message: d, path: "", range: "" };
    const m = /^(\d+):(\d+)-(\d+):(\d+)$/.exec(d.range ?? "");
    return {
      severity: String(d.severity ?? "error").toLowerCase(),
      message: d.message ?? String(d),
      path: (d.path ?? "").replace(/^\//, ""),
      package: d.package || "",
      // 0-based in typst.ts; converted to 1-based for the editor
      start: m ? { line: +m[1] + 1, col: +m[2] + 1 } : null,
      end: m ? { line: +m[3] + 1, col: +m[4] + 1 } : null,
      hints: d.hints ?? [],
      trace: d.trace ?? [],
    };
  });
}

async function compile({ main, format }) {
  const started = performance.now();
  const res = await compiler.compile({
    mainFilePath: "/" + main,
    format: format === "pdf" ? 1 : 0,
    diagnostics: "full",
  });
  const diagnostics = normalizeDiagnostics(res.diagnostics);
  const out = { diagnostics, ms: Math.round(performance.now() - started) };
  if (!res.result) return out;
  if (format === "pdf") {
    out.pdf = res.result;
    return out;
  }
  const r = await ensureRenderer();
  out.svg = await r.renderSvg({ format: "vector", artifactContent: res.result });
  out.renderMs = Math.round(performance.now() - started - out.ms);
  return out;
}

// One job at a time, in order.
let queue = Promise.resolve();
self.onmessage = (event) => {
  const msg = event.data;
  queue = queue.then(async () => {
    try {
      let result = {};
      if (msg.type === "init") {
        base = msg.base;
        projectFonts = msg.fonts ?? [];
        await buildCompiler();
        result = { ready: true };
      } else if (msg.type === "sync") {
        for (const path of msg.remove ?? []) {
          files.delete(path);
          try { compiler.unmapShadow("/" + path); } catch { /* wasn't mapped */ }
        }
        for (const f of msg.set ?? []) {
          const entry = f.bytes !== undefined && !isText(f.path) ? { bytes: f.bytes } : { text: f.text ?? new TextDecoder().decode(f.bytes) };
          files.set(f.path, entry);
          applyFile(f.path, entry);
        }
      } else if (msg.type === "fonts") {
        projectFonts = msg.fonts ?? [];
        await buildCompiler();
      } else if (msg.type === "compile") {
        result = await compile(msg);
      } else if (msg.type === "query") {
        // Compile in a snapshot of the world, then query it (typst.ts's own query() skips the compile).
        result = {
          value: await compiler.runWithWorld({ mainFilePath: "/" + msg.main }, async (world) => {
            await world.compile({ diagnostics: "none" });
            return world.query({ selector: msg.selector, field: msg.field });
          }),
        };
      }
      const transfer = result.pdf ? [result.pdf.buffer] : [];
      self.postMessage({ id: msg.id, ok: true, ...result }, transfer);
    } catch (error) {
      self.postMessage({ id: msg.id, ok: false, error: error?.message ?? String(error) });
    }
  });
};
