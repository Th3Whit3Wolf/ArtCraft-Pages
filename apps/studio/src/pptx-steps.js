// PowerPoint click animations for Typst slide steps.
//
// Typst lays out each step of a slide (Touying's #pause, Polylux's #uncover)
// as its own page, and both PowerPoint exports make one slide per page. This
// merges the steps of each slide back into one PowerPoint slide: what's new in
// a step appears on a click, and what a step drops disappears. It works on any
// .pptx whose slides are the pages in order (the picture export and the
// editable export alike), by comparing the shapes of consecutive step slides.
import { readZip, makeZip } from "./zip.js";

const NS = {
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  rel: "http://schemas.openxmlformats.org/package/2006/relationships",
  ct: "http://schemas.openxmlformats.org/package/2006/content-types",
};
const REL_SLIDE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide";
const REL_NOTES = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide";

const dec = new TextDecoder(), enc = new TextEncoder();
const parse = (text) => new DOMParser().parseFromString(text, "application/xml");
const serialize = (doc) => new XMLSerializer().serializeToString(doc);

function dirOf(path) { return path.slice(0, path.lastIndexOf("/") + 1); }
function relsPathOf(part) { return dirOf(part) + "_rels/" + part.slice(part.lastIndexOf("/") + 1) + ".rels"; }
function resolve(base, target) {
  const parts = (target.startsWith("/") ? target.slice(1) : dirOf(base) + target).split("/");
  const out = [];
  for (const p of parts) { if (p === "..") out.pop(); else if (p !== "." && p !== "") out.push(p); }
  return out.join("/");
}
function relative(fromPart, toPart) {
  const from = dirOf(fromPart).split("/").filter(Boolean), to = toPart.split("/");
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  return "../".repeat(from.length - i) + to.slice(i).join("/");
}
function hash(bytes) {        // FNV-1a over the bytes, plus their length
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  return `${bytes.length}:${(h >>> 0).toString(16)}`;
}

class Package {
  constructor(entries) { this.files = new Map(entries.map((e) => [e.path, e.bytes])); this.order = entries.map((e) => e.path); }
  text(path) { const b = this.files.get(path); return b ? dec.decode(b) : null; }
  setText(path, text) { if (!this.files.has(path)) this.order.push(path); this.files.set(path, enc.encode(text)); }
  delete(path) { this.files.delete(path); }
  rels(part) {
    const text = this.text(relsPathOf(part));
    const list = [];
    if (text) for (const r of parse(text).getElementsByTagNameNS(NS.rel, "Relationship")) {
      list.push({ id: r.getAttribute("Id"), type: r.getAttribute("Type"), target: r.getAttribute("Target"), mode: r.getAttribute("TargetMode") || "" });
    }
    return list;
  }
  setRels(part, list) {
    const rows = list.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${esc(r.target)}"${r.mode ? ` TargetMode="${r.mode}"` : ""}/>`);
    this.setText(relsPathOf(part), `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS.rel}">${rows.join("")}</Relationships>`);
  }
  entries() { return this.order.filter((p) => this.files.has(p)).map((path) => ({ path, bytes: this.files.get(path) })); }
}
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The deck's slide parts in order: [{ part, relId, el }] (el: its sldId in `pres`). */
function slideList(pkg, pres = parse(pkg.text("ppt/presentation.xml"))) {
  const rels = new Map(pkg.rels("ppt/presentation.xml").map((r) => [r.id, r]));
  return [...pres.getElementsByTagNameNS(NS.p, "sldId")].map((el) => {
    const relId = el.getAttributeNS(NS.r, "id");
    return { part: resolve("ppt/presentation.xml", rels.get(relId).target), relId, el };
  });
}

/** Shapes of a slide: the children of its shape tree after the group's own properties. */
function shapesOf(doc) {
  const tree = doc.getElementsByTagNameNS(NS.p, "spTree")[0];
  return { tree, shapes: [...tree.children].filter((el) => !(el.namespaceURI === NS.p && (el.localName === "nvGrpSpPr" || el.localName === "grpSpPr"))) };
}

/** What a shape looks like, ignoring ids, names and which relationship id points at its picture. */
function signature(el, rels, part, pkg, memo) {
  const clone = el.cloneNode(true);
  for (const n of [clone, ...clone.getElementsByTagName("*")]) {
    if (n.localName === "cNvPr") { n.removeAttribute("id"); n.removeAttribute("name"); }
    if (n.localName === "creationId") n.parentNode?.removeChild(n);
    for (const at of [...n.attributes]) {
      if (at.namespaceURI !== NS.r) continue;
      const rel = rels.get(at.value);
      if (!rel) continue;
      let key = rel.mode === "External" ? rel.target : resolve(part, rel.target);
      if (rel.mode !== "External" && pkg.files.has(key)) {
        if (!memo.has(key)) memo.set(key, hash(pkg.files.get(key)));
        key = memo.get(key);
      }
      n.setAttributeNS(NS.r, at.name, `${rel.type.split("/").pop()}|${key}`);
    }
  }
  return new XMLSerializer().serializeToString(clone);
}

function coversSlide(el, size) {
  if (el.localName !== "pic") return false;
  const off = el.getElementsByTagNameNS(NS.a, "off")[0], ext = el.getElementsByTagNameNS(NS.a, "ext")[0];
  if (!off || !ext) return false;
  const x = +off.getAttribute("x"), y = +off.getAttribute("y"), cx = +ext.getAttribute("cx"), cy = +ext.getAttribute("cy");
  const tol = Math.max(size.cx, size.cy) * 0.01;
  return x <= tol && y <= tol && x + cx >= size.cx - tol && y + cy >= size.cy - tol;
}

/**
 * @param {Blob|Uint8Array} pptx
 * @param {number[][]} groups  1-based slide numbers per Typst slide, e.g. [[1], [2, 3, 4], [5]]
 * @param {{effect?: "fade"|"appear", durationMs?: number, transition?: "none"|"fade"}} options
 * @returns {Promise<{blob: Blob, slides: number, clicks: number}>}
 */
export async function animateSteps(pptx, groups, { effect = "fade", durationMs = 300, transition = "none" } = {}) {
  const pkg = new Package(await readZip(pptx));
  const presDoc = parse(pkg.text("ppt/presentation.xml"));
  const slides = slideList(pkg, presDoc);
  const sz = presDoc.getElementsByTagNameNS(NS.p, "sldSz")[0];
  const size = { cx: +sz.getAttribute("cx"), cy: +sz.getAttribute("cy") };
  const removed = new Map();      // removed slide part -> merged slide part
  const memo = new Map();
  let clicks = 0;

  for (const group of groups) {
    const steps = group.map((n) => slides[n - 1]).filter(Boolean);
    if (steps.length < 2) continue;
    const base = steps[0].part;
    const docs = steps.map((s) => parse(pkg.text(s.part)));
    const rels = steps.map((s) => pkg.rels(s.part));
    const relMaps = rels.map((list) => new Map(list.map((r) => [r.id, r])));

    // Follow each shape through the steps.
    const items = [], order = [];
    let live = [];
    docs.forEach((doc, k) => {
      const { shapes } = shapesOf(doc);
      const sigs = shapes.map((el) => signature(el, relMaps[k], steps[k].part, pkg, memo));
      const pool = new Map();
      for (const it of live) { if (!pool.has(it.sig)) pool.set(it.sig, []); pool.get(it.sig).push(it); }
      const matches = shapes.map((el, i) => pool.get(sigs[i])?.shift() ?? null);
      const now = [];
      let prev = null;
      shapes.forEach((el, i) => {
        if (matches[i]) { now.push(matches[i]); prev = matches[i]; return; }
        const it = { el, step: k, sig: sigs[i], start: k, end: null };
        items.push(it);
        // Keep the step's stacking order: after the shape below it, else
        // under the next shape that was already there, else on top.
        const next = matches.slice(i + 1).find(Boolean);
        const at = prev ? order.indexOf(prev) + 1 : next ? order.indexOf(next) : order.length;
        order.splice(at, 0, it);
        now.push(it); prev = it;
      });
      for (const it of live) if (!now.includes(it)) it.end = k;
      live = now;
    });

    // The merged slide: the first step's slide with every shape of every step.
    const doc = docs[0];
    const { tree, shapes: oldShapes } = shapesOf(doc);
    for (const el of oldShapes) tree.removeChild(el);
    const merged = rels[0].filter((r) => r.type !== REL_NOTES);
    const relKey = (r) => `${r.type}|${r.mode}|${r.mode === "External" ? r.target : resolve(steps[0].part, r.target)}`;
    const byKey = new Map(merged.map((r) => [relKey(r), r.id]));
    let nextRel = 1 + Math.max(0, ...merged.map((r) => +(/\d+/.exec(r.id)?.[0] ?? 0)));
    let nextId = 2;
    for (const it of order) {
      const el = doc.importNode(it.el, true);
      for (const n of [el, ...el.getElementsByTagName("*")]) {
        for (const at of [...n.attributes]) {
          if (at.namespaceURI !== NS.r) continue;
          const rel = relMaps[it.step].get(at.value);
          if (!rel) continue;
          const abs = rel.mode === "External" ? rel.target : resolve(steps[it.step].part, rel.target);
          const key = `${rel.type}|${rel.mode}|${abs}`;
          if (!byKey.has(key)) {
            const id = `rId${nextRel++}`;
            merged.push({ id, type: rel.type, target: rel.mode === "External" ? rel.target : relative(base, abs), mode: rel.mode });
            byKey.set(key, id);
          }
          n.setAttributeNS(NS.r, at.name, byKey.get(key));
        }
        if (n.localName === "cNvPr" && n.namespaceURI === NS.p) n.setAttribute("id", String(nextId++));
      }
      it.spid = el.getElementsByTagNameNS(NS.p, "cNvPr")[0]?.getAttribute("id");
      it.text = el.localName === "sp" && el.getElementsByTagNameNS(NS.a, "t").length > 0;
      tree.appendChild(el);
    }
    // Notes: those of the last step that has any (Touying writes them on the step they're in).
    const withNotes = rels.map((list, k) => [k, list.find((r) => r.type === REL_NOTES)]).filter(([, r]) => r);
    let keptNotes = null;
    if (withNotes.length) {
      const [k, r] = withNotes[withNotes.length - 1];
      keptNotes = resolve(steps[k].part, r.target);
      merged.push({ id: `rId${nextRel++}`, type: REL_NOTES, target: relative(base, keptNotes), mode: "" });
      pkg.setRels(keptNotes, pkg.rels(keptNotes).map((x) => (x.type === REL_SLIDE ? { ...x, target: relative(keptNotes, base) } : x)));
    }

    // Clicks.
    const perClick = [];
    for (let c = 1; c < steps.length; c++) {
      const enter = order.filter((it) => it.start === c && it.spid);
      let exit = order.filter((it) => it.end === c && it.spid);
      if (enter.some((it) => coversSlide(it.el, size))) exit = [];   // hidden under a full-slide picture anyway
      perClick.push({ enter, exit });
      clicks++;
    }
    setTiming(doc, perClick, effect, durationMs);
    pkg.setText(base, serialize(doc));
    pkg.setRels(base, merged);

    // Drop the other step slides (and their notes, unless kept).
    for (const s of steps.slice(1)) {
      removed.set(s.part, base);
      for (const r of pkg.rels(s.part)) {
        if (r.type === REL_NOTES) {
          const notes = resolve(s.part, r.target);
          if (notes !== keptNotes) { pkg.delete(notes); pkg.delete(relsPathOf(notes)); }
        }
      }
      pkg.delete(s.part); pkg.delete(relsPathOf(s.part));
      s.el.parentNode.removeChild(s.el);
    }
    if (rels[0].some((r) => r.type === REL_NOTES)) {
      const first = resolve(base, rels[0].find((r) => r.type === REL_NOTES).target);
      if (first !== keptNotes) { pkg.delete(first); pkg.delete(relsPathOf(first)); }
    }
  }

  if (transition !== "none") {
    for (const { part } of slideList(pkg, presDoc)) {
      if (!pkg.files.has(part)) continue;
      const doc = parse(pkg.text(part));
      addTransition(doc, durationMs);
      pkg.setText(part, serialize(doc));
    }
  }

  if (removed.size) {
    pkg.setText("ppt/presentation.xml", serialize(presDoc));
    pkg.setRels("ppt/presentation.xml", pkg.rels("ppt/presentation.xml").filter((r) => !(r.type === REL_SLIDE && removed.has(resolve("ppt/presentation.xml", r.target)))));
    // Links to a removed step slide now go to its merged slide.
    for (const path of [...pkg.files.keys()].filter((p) => p.endsWith(".rels"))) {
      const owner = path.replace(/_rels\/([^/]+)\.rels$/, "$1");
      const list = pkg.rels(owner);
      let changed = false;
      for (const r of list) {
        if (r.mode === "External" || r.type !== REL_SLIDE) continue;
        const abs = resolve(owner, r.target);
        if (removed.has(abs)) { r.target = relative(owner, removed.get(abs)); changed = true; }
      }
      if (changed) pkg.setRels(owner, list);
    }
    dropOrphans(pkg);
    fixContentTypes(pkg);
    const count = slideList(pkg).length;
    const app = pkg.text("docProps/app.xml");
    if (app) pkg.setText("docProps/app.xml", app.replace(/<Slides>\d+<\/Slides>/, `<Slides>${count}</Slides>`));
  }
  const blob = new Blob([makeZip(pkg.entries())], { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
  return { blob, slides: slideList(pkg).length, clicks };
}

/** Removes notes, media, charts and other parts no relationship points at any more. */
function dropOrphans(pkg) {
  const removable = /^ppt\/(media|charts|embeddings|notesSlides)\/[^/]+$/;
  for (let pass = 0; pass < 3; pass++) {
    const used = new Set();
    for (const path of pkg.files.keys()) {
      if (!path.endsWith(".rels")) continue;
      const owner = path === "_rels/.rels" ? "" : path.replace(/_rels\/([^/]+)\.rels$/, "$1");
      if (owner && !pkg.files.has(owner)) continue;          // rels of a deleted part
      for (const r of pkg.rels(owner)) if (r.mode !== "External") used.add(resolve(owner || "/", r.target));
    }
    const doomed = [...pkg.files.keys()].filter((p) => removable.test(p) && !used.has(p));
    for (const p of doomed) { pkg.delete(p); pkg.delete(relsPathOf(p)); }
    if (!doomed.length) break;
  }
  // Rels files whose part is gone.
  for (const path of [...pkg.files.keys()]) {
    if (path.endsWith(".rels") && path !== "_rels/.rels" && !pkg.files.has(path.replace(/_rels\/([^/]+)\.rels$/, "$1"))) pkg.delete(path);
  }
}

function fixContentTypes(pkg) {
  const doc = parse(pkg.text("[Content_Types].xml"));
  for (const o of [...doc.getElementsByTagNameNS(NS.ct, "Override")]) {
    if (!pkg.files.has(o.getAttribute("PartName").replace(/^\//, ""))) o.parentNode.removeChild(o);
  }
  pkg.setText("[Content_Types].xml", serialize(doc));
}

function addTransition(doc, ms) {
  const sld = doc.documentElement;
  if (doc.getElementsByTagNameNS(NS.p, "transition").length) return;
  const t = parse(`<p:transition xmlns:p="${NS.p}" spd="${ms <= 300 ? "fast" : ms <= 600 ? "med" : "slow"}"><p:fade/></p:transition>`).documentElement;
  const after = [...sld.children].find((el) => el.localName === "timing" || el.localName === "extLst");
  sld.insertBefore(doc.importNode(t, true), after ?? null);
}

/** Writes <p:timing>: one click per step, entrances fading (or appearing) in, exits after them. */
function setTiming(doc, perClick, effect, ms) {
  let id = 2;
  const tgt = (spid) => `<p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl>`;
  const vis = (spid, val, delay = 0) => `<p:set><p:cBhvr><p:cTn id="${++id}" dur="1" fill="hold"><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst></p:cTn>${tgt(spid)}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="${val}"/></p:to></p:set>`;
  const fade = (spid, dir) => `<p:animEffect transition="${dir}" filter="fade"><p:cBhvr><p:cTn id="${++id}" dur="${ms}"/>${tgt(spid)}</p:cBhvr></p:animEffect>`;
  const built = new Set();
  const one = (it, kind, first, delay) => {
    const fadeIt = effect === "fade";
    const preset = fadeIt && !(kind === "exit" && delay > 0) ? 10 : 1;
    const grp = it.text ? ' grpId="0"' : "";
    if (it.text) built.add(it.spid);
    const ctn = ++id;
    let body;
    if (kind === "entr") body = vis(it.spid, "visible") + (preset === 10 ? fade(it.spid, "in") : "");
    else body = preset === 10 ? fade(it.spid, "out") + vis(it.spid, "hidden", ms - 1) : vis(it.spid, "hidden");
    return `<p:par><p:cTn id="${ctn}" presetID="${preset}" presetClass="${kind}" presetSubtype="0" fill="hold"${grp} nodeType="${first ? "clickEffect" : "withEffect"}"><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst><p:childTnLst>${body}</p:childTnLst></p:cTn></p:par>`;
  };
  const clicks = perClick.map(({ enter, exit }) => {
    const outer = ++id, inner = ++id;
    // Exits wait for the entrances, so text that stays doesn't flicker.
    const exitDelay = enter.length && effect === "fade" ? ms : 0;
    const effects = [...enter.map((it, i) => one(it, "entr", i === 0, 0)), ...exit.map((it, i) => one(it, "exit", !enter.length && i === 0, exitDelay))];
    if (!effects.length) return "";
    return `<p:par><p:cTn id="${outer}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${inner}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${effects.join("")}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`;
  }).filter(Boolean);
  if (!clicks.length) return;
  const bld = built.size ? `<p:bldLst>${[...built].map((s) => `<p:bldP spid="${s}" grpId="0"/>`).join("")}</p:bldLst>` : "";
  const xml = `<p:timing xmlns:p="${NS.p}"><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${clicks.join("")}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst>${bld}</p:timing>`;
  const sld = doc.documentElement;
  for (const old of [...sld.children].filter((el) => el.localName === "timing")) sld.removeChild(old);
  const after = [...sld.children].find((el) => el.localName === "extLst");
  sld.insertBefore(doc.importNode(parse(xml).documentElement, true), after ?? null);
}
