// PowerPoint export (loaded only when used): one slide per Typst page, as a
// picture filling the slide, with the presentation's speaker notes.
// Built with PptxGenJS, so the file opens cleanly in PowerPoint, Keynote,
// Google Slides and LibreOffice.
import PptxGenJS from "pptxgenjs";
import { readZip, makeZip } from "./zip.js";

const b64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/**
 * @param {object} o
 * @param {{png?: Uint8Array, svg?: string, w: number, h: number, notes?: string}[]} o.slides  page size in pt
 * @param {string} o.title
 * @returns {Promise<Blob>}
 */
export async function buildPptx({ slides, title = "Presentation", author = "", vector = false }) {
  const pres = new PptxGenJS();
  // Slide size: the first page's, in inches (PowerPoint allows 1–56 in).
  const clamp = (v) => Math.min(56, Math.max(1, v));
  const W = clamp(slides[0].w / 72), H = clamp(slides[0].h / 72);
  pres.defineLayout({ name: "TYPST", width: W, height: H });
  pres.layout = "TYPST";
  pres.title = title;
  if (author) pres.author = author;
  pres.company = "";
  slides.forEach((s, i) => {
    const slide = pres.addSlide();
    slide.background = { color: "FFFFFF" };
    // Pages of another size are fitted and centred.
    const k = Math.min(W / (s.w / 72), H / (s.h / 72));
    const w = (s.w / 72) * k, h = (s.h / 72) * k;
    // Vector: the SVG, plus a PNG copy for apps without SVG support, which
    // PptxGenJS draws from the SVG at the SVG's own size (so make that big).
    const image = vector && s.svg
      ? { data: "data:image/svg+xml;base64," + b64(new TextEncoder().encode(
        s.svg.replace(/width="[^"]*" height="[^"]*"/, `width="2560" height="${Math.round(2560 * s.h / s.w)}"`))) }
      : { data: "image/png;base64," + b64(s.png) };
    slide.addImage({ ...image, x: (W - w) / 2, y: (H - h) / 2, w, h, altText: s.alt || `Slide ${i + 1}`, objectName: `Slide ${i + 1}` });
    if (s.notes) slide.addNotes(s.notes);
  });
  const blob = await pres.write({ outputType: "blob", compression: false });
  // Re-pack without the folder entries JSZip adds: OneDrive/SharePoint can
  // refuse to open or co-edit files that have them.
  const entries = (await readZip(blob)).filter((e) => !e.path.endsWith("/"));
  const out = makeZip(entries);
  return new Blob([out], { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
}
