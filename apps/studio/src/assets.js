// Where Studio's files come from: next to the page (the normal build), or
// inside the page itself (the single-file build, studio.html, which also works
// when opened straight from disk with file://, where browsers block fetching
// files, module scripts and worker scripts).
//
// In the single file, each asset is a <script type="application/x-studio-asset"
// data-name="path" [data-gz]> holding base64 (gzipped when data-gz is set).

/* global __SINGLE_FILE__ */
export const EMBEDDED = __SINGLE_FILE__;   // defined at build time (esbuild --define)

const SELECTOR = 'script[type="application/x-studio-asset"]';
const cache = new Map();

function element(name) {
  for (const el of document.querySelectorAll(SELECTOR)) if (el.dataset.name === name) return el;
  return null;
}
export function embeddedNames(prefix = "") {
  return [...document.querySelectorAll(SELECTOR)].map((el) => el.dataset.name).filter((n) => n.startsWith(prefix));
}
function fromBase64(text) {
  const clean = text.replace(/\s+/g, "");
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(clean);
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function decode(name) {
  const el = element(name);
  if (!el) throw new Error(`Studio: ${name} is missing from this page`);
  const raw = fromBase64(el.textContent);
  return el.dataset.gz !== undefined ? gunzip(raw) : raw;
}
/** The bytes of an embedded file. keep=true caches it and returns copies (safe to transfer). */
export async function embeddedBytes(name, keep = true) {
  if (!keep) return decode(name);
  if (!cache.has(name)) cache.set(name, decode(name));
  return (await cache.get(name)).slice();
}
/** An embedded file that isn't gzipped, synchronously (worker code). */
export function embeddedTextSync(name) {
  const el = element(name);
  if (!el) throw new Error(`Studio: ${name} is missing from this page`);
  return new TextDecoder().decode(fromBase64(el.textContent));
}
export async function embeddedText(name) { return new TextDecoder().decode(await embeddedBytes(name)); }
export async function embeddedJson(name) { return JSON.parse(await embeddedText(name)); }

const blobUrls = new Map();
/** A blob: URL for an embedded file (for code that wants a URL). */
export async function embeddedUrl(name, type = "application/octet-stream") {
  if (!blobUrls.has(name)) blobUrls.set(name, URL.createObjectURL(new Blob([await embeddedBytes(name)], { type })));
  return blobUrls.get(name);
}
/** A classic (non-module) worker from embedded code. */
export function embeddedWorker(name) {
  const url = URL.createObjectURL(new Blob([embeddedTextSync(name)], { type: "text/javascript" }));
  return new Worker(url, { name });
}
