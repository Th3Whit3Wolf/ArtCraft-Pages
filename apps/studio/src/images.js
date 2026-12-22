// Images inserted into Typst documents.
//
// Embedded (default): the picture becomes base64 text in the .typ file and is
// decoded with the `based` package, so the document is one self-contained
// file:
//
//   #import "@preview/based:0.2.0": base64
//   // #region embedded images
//   #let img-diagram = base64.decode("iVBORw0KGgo…")
//   // #endregion
//   …
//   #image(img-diagram, width: 80%)
//
// The region folds away in the editor. Large pictures are shrunk first, since
// base64 text is a third bigger than the file and slows the editor down.

export const BASED_IMPORT = '#import "@preview/based:0.2.0": base64';
const REGION_START = "// #region embedded images";
const REGION_END = "// #endregion";
const TYPST_FORMATS = /^image\/(png|jpeg|gif|svg\+xml)$/;

/** File|Blob -> { bytes, type, ext, width?, height?, resized } */
export async function prepareImage(file, maxDim) {
  const type = file.type || guessType(file.name ?? "");
  // SVG and GIF are kept as they are (vector / possibly animated).
  if (type === "image/svg+xml" || type === "image/gif") {
    return { bytes: new Uint8Array(await file.arrayBuffer()), type, ext: type === "image/gif" ? "gif" : "svg", resized: false };
  }
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error(`${file.name || "This file"} isn't an image the browser can read`); }
  const { width, height } = bmp;
  const scale = maxDim && Math.max(width, height) > maxDim ? maxDim / Math.max(width, height) : 1;
  if (scale === 1 && TYPST_FORMATS.test(type)) {
    bmp.close?.();
    return { bytes: new Uint8Array(await file.arrayBuffer()), type, ext: type === "image/jpeg" ? "jpg" : "png", width, height, resized: false };
  }
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  // Photos stay JPEG; anything that might have transparency becomes PNG.
  const outType = type === "image/jpeg" || (type !== "image/png" && !hasAlpha(ctx, w, h)) ? "image/jpeg" : "image/png";
  const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: outType, quality: 0.88 })
    : await new Promise((r) => canvas.toBlob(r, outType, 0.88));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type: outType, ext: outType === "image/jpeg" ? "jpg" : "png", width: w, height: h, resized: scale !== 1 };
}

function hasAlpha(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data;
  for (let i = 3; i < d.length; i += 4 * 7) if (d[i] < 255) return true;
  return false;
}
function guessType(name) {
  const ext = name.split(".").pop().toLowerCase();
  return { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp", bmp: "image/bmp", avif: "image/avif" }[ext] ?? "";
}
export const isImageFile = (f) => (f.type || guessType(f.name ?? "")).startsWith("image/");

export function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function slug(name) {
  return (name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "image").slice(0, 40);
}

/**
 * Edits (Monaco IIdentifiedSingleEditOperation-like, 1-based) that embed an
 * image into `model` and put `#image(...)` at `position`.
 * Returns { edits, varName }.
 */
export function embedEdits(model, monaco, position, { name, base64, width = "80%", before = "", after = "" }) {
  const lines = model.getLinesContent();
  const edits = [];
  const text = (l, t) => ({ range: new monaco.Range(l, 1, l, 1), text: t, forceMoveMarkers: true });

  // A variable name not used yet.
  const used = new Set();
  for (const l of lines) { const m = /^#let\s+(img-[\w-]+)\s*=/.exec(l); if (m) used.add(m[1]); }
  let varName = `img-${slug(name)}`;
  for (let n = 2; used.has(varName); n++) varName = `img-${slug(name)}-${n}`;

  const hasImport = lines.some((l) => /#import\s+"@preview\/based:[^"]+"\s*:.*\bbase64\b/.test(l));
  let start = lines.findIndex((l) => l.trim() === REGION_START);
  let end = start >= 0 ? lines.findIndex((l, i) => i > start && l.trim() === REGION_END) : -1;
  const def = `#let ${varName} = base64.decode("${base64}")\n`;

  if (start >= 0 && end > start) {
    edits.push(text(end + 1, def));
    if (!hasImport) edits.push(text(start + 1, BASED_IMPORT + "\n"));
  } else {
    // New region after the file's leading #import / #set / #show / comment lines.
    let at = 0;
    while (at < lines.length && /^\s*(#import\b|\/\/|$)/.test(lines[at]) && !lines[at].includes(REGION_START)) at++;
    // Don't swallow a trailing blank line into the header.
    while (at > 0 && lines[at - 1].trim() === "") at--;
    const block = (hasImport ? "" : BASED_IMPORT + "\n") + REGION_START + "\n" + def + REGION_END + "\n";
    edits.push(text(at + 1, block + (at === 0 && lines.length && lines[0].trim() ? "\n" : "")));
  }
  edits.push({
    range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column),
    text: `${before}#image(${varName}, width: ${width})${after}`,
    forceMoveMarkers: true,
  });
  return { edits, varName };
}
