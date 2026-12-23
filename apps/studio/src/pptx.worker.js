// Editable PowerPoint export, off the main thread: the TJC-LP Typst fork's
// exporter (apps/studio/pptx-wasm), compiled to WebAssembly.
//
// Messages in:  { id, type: "init", wasm: url | Uint8Array }
//               { id, type: "fonts", key, fonts: [Uint8Array] }      (when the set changes)
//               { id, type: "packages", packages: { "preview/name-1.0.0": Uint8Array } }
//               { id, type: "export", files: [{ path, bytes }], main, today, timestamp, ppi }
// Messages out: { id, ok: true, ...result } | { id, ok: false, error }
import init, { Exporter } from "studio-pptx";

let exporter = null;
let fontsKey = null, fonts = [];
const packages = new Map();

function fresh() {
  exporter?.free?.();
  exporter = new Exporter();
  for (const f of fonts) exporter.add_font(f);
  for (const [key, bytes] of packages) exporter.add_package(key, bytes);
}

self.onmessage = async (event) => {
  const msg = event.data;
  try {
    let result = {};
    if (msg.type === "init") {
      await init({ module_or_path: msg.wasm });
      fresh();
    } else if (msg.type === "fonts") {
      if (msg.key !== fontsKey) { fontsKey = msg.key; fonts = msg.fonts; fresh(); }
    } else if (msg.type === "packages") {
      for (const [key, bytes] of Object.entries(msg.packages)) {
        if (packages.has(key)) continue;
        packages.set(key, bytes);
        exporter.add_package(key, bytes);
      }
    } else if (msg.type === "export") {
      exporter.clear_files();
      for (const f of msg.files) exporter.set_file(f.path, f.bytes);
      const started = performance.now();
      const bytes = exporter.export(msg.main, msg.today, msg.timestamp, msg.ppi ?? 192);
      result = { bytes, warnings: JSON.parse(exporter.warnings()), ms: Math.round(performance.now() - started) };
    }
    self.postMessage({ id: msg.id, ok: true, ...result }, result.bytes ? [result.bytes.buffer] : []);
  } catch (error) {
    self.postMessage({ id: msg.id, ok: false, error: error?.message ?? String(error) });
  }
};
