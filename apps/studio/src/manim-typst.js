// Typst in Manim: the Typst and MathTypst mobjects of Manim Community
// (manim.mobject.text.typst_mobject), for Wanim scenes.
//
// Python can't wait for a compile, so the Typst is compiled before the scene
// runs: a quick dry run of the scene (animations skipped) collects every
// Typst(...) it makes, Studio compiles them with its Typst compiler (the
// project's files, fonts and packages work), and the real run finds them in a
// cache. Typst made only while animating (in an updater, say) is compiled
// after the run, and the scene plays once more.
//
// The SVG that typst.ts draws is flattened here into one <path> per glyph or
// shape, with its transform: easy for Wanim to read, and the leaves line up
// with the mobject's submobjects. Labels (select("name")) are found the way
// Manim finds them: compile again with the label hidden; the leaves that are
// gone are the label's.

const TEMPLATE = (preamble, body) => `#set page(width: auto, height: auto, margin: 0pt, fill: none)
#set text(size: 10pt)
${preamble}
${body}
`;
const LABEL_RE = /^([\s\S]*?)\s*:\s*([A-Za-z_][\w-]*)\s*$/;
const MAX_PROBES = 24;
const EMPTY = { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0 L10 0 L10 10 L0 10 Z" fill="#000000" fill-opacity="0"/></svg>',
  count: 1, leaves: [{ fill: "#000000", fo: 0, stroke: null, so: 1, sw: 0 }], error: null, pending: true };

// `{{ expr : label }}` groups of MathTypst, as Manim reads them: labelled
// groups keep their label, the others are _grp-0, _grp-1… in the order they
// open. Each becomes manimgrp("label", expr).
export function preprocessGroups(src) {
  const labels = [];
  let auto = 0;
  const parse = (s) => {
    let out = "", i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '"') {             // a string: copy as is
        let j = i + 1;
        while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
        out += s.slice(i, j + 1); i = j + 1; continue;
      }
      if (s.startsWith("{{", i)) {
        let depth = 1, j = i + 2;
        while (j < s.length && depth) {
          if (s.startsWith("{{", j)) { depth++; j += 2; } else if (s.startsWith("}}", j)) { depth--; j += 2; } else j++;
        }
        const inner = s.slice(i + 2, depth ? j : j - 2);
        const m = LABEL_RE.exec(inner);
        const label = m ? m[2] : `_grp-${auto++}`;
        labels.push(label);
        out += `manimgrp(#"${label}", ${parse(m ? m[1] : inner).trim()})`;
        i = j; continue;
      }
      out += ch; i++;
    }
    return out;
  };
  return { text: parse(src), labels };
}

function documents(code, preamble, math) {
  if (math) {
    const { text, labels } = preprocessGroups(code);
    const uniq = [...new Set(labels)];
    const helper = (target) => uniq.length ? `#let manimgrp(lbl, body) = if lbl == ${target} { hide(body) } else { body }\n` : "";
    return {
      main: TEMPLATE(preamble, helper("none") + `$ ${text} $`),
      groups: labels,
      probes: uniq.slice(0, MAX_PROBES).map((l) => [l, TEMPLATE(preamble, helper(JSON.stringify(l)) + `$ ${text} $`)]),
    };
  }
  const found = [...new Set([...code.matchAll(/<([A-Za-z_][\w:.-]*)>/g)].map((m) => m[1]))];
  return {
    main: TEMPLATE(preamble, code),
    groups: [],
    probes: found.slice(0, MAX_PROBES).map((l) => [l, TEMPLATE(preamble + `\n#show <${l}>: hide`, code)]),
  };
}

// ------------------------------------------------------------------ SVG flattening
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
function parseTransform(str) {
  let m = [1, 0, 0, 1, 0, 0];
  for (const [, fn, args] of str.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const a = args.split(/[\s,]+/).filter(Boolean).map(Number);
    let t = null;
    if (fn === "matrix" && a.length === 6) t = a;
    else if (fn === "translate") t = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0];
    else if (fn === "scale") t = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0];
    else if (fn === "rotate") {
      const r = ((a[0] ?? 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      t = [c, s, -s, c, 0, 0];
      if (a.length >= 3) t = mul(mul([1, 0, 0, 1, a[1], a[2]], t), [1, 0, 0, 1, -a[1], -a[2]]);
    } else if (fn === "skewX") t = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0];
    else if (fn === "skewY") t = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0];
    if (t) m = mul(m, t);
  }
  return m;
}
const NAMED = { black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff", transparent: null, none: null };
function parseColor(v, byId) {
  if (v == null) return undefined;
  v = String(v).trim();
  if (v in NAMED) return NAMED[v] ? { hex: NAMED[v], a: 1 } : null;
  let m = /^#([0-9a-f]{3,8})$/i.exec(v);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
    return { hex: "#" + h.slice(0, 6).toLowerCase(), a: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 };
  }
  m = /^rgba?\(([^)]*)\)$/i.exec(v);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map((x) => (x.endsWith("%") ? (parseFloat(x) * 2.55) : parseFloat(x)));
    const hex = "#" + p.slice(0, 3).map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0")).join("");
    return { hex, a: p.length > 3 ? (p[3] > 1 ? p[3] / 255 : p[3]) : 1 };
  }
  m = /^url\(#([^)]+)\)$/.exec(v);
  if (m) {   // a gradient or pattern: its first colour
    const stop = byId.get(m[1])?.querySelector("stop");
    return parseColor(stop?.getAttribute("stop-color") ?? "#000000", byId) ?? null;
  }
  return { hex: "#000000", a: 1 };
}
const STYLE_KEYS = ["fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "opacity", "fill-rule"];
function ownStyle(el) {
  const st = {};
  for (const k of STYLE_KEYS) { const v = el.getAttribute(k); if (v != null) st[k] = v; }
  const css = el.getAttribute("style");
  if (css) for (const part of css.split(";")) { const i = part.indexOf(":"); if (i > 0) { const k = part.slice(0, i).trim(); if (STYLE_KEYS.includes(k)) st[k] = part.slice(i + 1).trim(); } }
  return st;
}
const SKIP = new Set(["defs", "style", "foreignObject", "title", "desc", "metadata", "clipPath", "mask", "linearGradient", "radialGradient", "pattern", "symbol", "image", "script"]);
const DRAWS = /[LlHhVvCcSsQqTtAa]/;
const r3 = (x) => Math.round(x * 1000) / 1000;

export function flattenSvg(text) {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const root = doc.documentElement;
  const byId = new Map([...doc.querySelectorAll("[id]")].map((e) => [e.id, e]));
  const leaves = [];
  let images = 0;
  const leaf = (d, m, st, ref) => {
    if (!d || !DRAWS.test(d)) return;
    const fill = st.fill === undefined ? null : parseColor(st.fill, byId);
    const stroke = st.stroke === undefined ? null : parseColor(st.stroke, byId);
    const op = st.opacity ?? 1;
    const sw = stroke ? +(st["stroke-width"] ?? 1) * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) : 0;
    leaves.push({
      d, m, fill: fill?.hex ?? null, fo: (fill?.a ?? 1) * +(st["fill-opacity"] ?? 1) * op,
      stroke: stroke?.hex ?? null, so: (stroke?.a ?? 1) * +(st["stroke-opacity"] ?? 1) * op, sw,
      rule: st["fill-rule"] ?? "nonzero", sig: (ref ?? d.slice(0, 64)) + "@" + m.map(r3).join(","),
    });
  };
  const walk = (el, m, st) => {
    const tag = el.localName;
    if (SKIP.has(tag)) { if (tag === "image") images++; return; }
    if (el.classList?.contains("pseudo-link")) return;
    const tr = el.getAttribute("transform");
    if (tr) m = mul(m, parseTransform(tr));
    const own = ownStyle(el);
    if (own.opacity !== undefined) own.opacity = String(+(st.opacity ?? 1) * +own.opacity);
    st = { ...st, ...own };
    if (tag === "use") {
      const id = (el.getAttribute("href") ?? el.getAttribute("xlink:href") ?? "").replace(/^#/, "");
      const target = byId.get(id);
      if (!target) return;
      const mm = mul(m, [1, 0, 0, 1, +(el.getAttribute("x") ?? 0), +(el.getAttribute("y") ?? 0)]);
      if (target.localName === "path") leaf(target.getAttribute("d"), mm, st, id);
      else for (const c of target.children) walk(c, mm, st);
      return;
    }
    if (tag === "path") { leaf(el.getAttribute("d"), m, st); return; }
    if (tag === "rect") {
      const [x, y, w, h] = ["x", "y", "width", "height"].map((k) => +(el.getAttribute(k) ?? 0));
      if (w > 0 && h > 0) leaf(`M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z`, m, st);
      return;
    }
    if (tag === "line") {
      const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((k) => +(el.getAttribute(k) ?? 0));
      leaf(`M ${x1} ${y1} L ${x2} ${y2}`, m, st);
      return;
    }
    for (const c of el.children) walk(c, m, st);
  };
  // typst.ts styles its <svg> with `fill: none`: shapes take their colours from
  // their own attributes or a parent's.
  walk(root, [1, 0, 0, 1, 0, 0], { fill: "none" });
  const vb = root.getAttribute("viewBox") ?? "0 0 100 100";
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const body = leaves.map((l) => `<path d="${esc(l.d)}" transform="matrix(${l.m.map(r3).join(" ")})" fill="${l.fill ?? "none"}"${l.stroke ? ` stroke="${l.stroke}" stroke-width="${r3(l.sw)}"` : ""}${l.rule === "evenodd" ? ' fill-rule="evenodd"' : ""}/>`).join("\n");
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${esc(vb)}">\n${body}\n</svg>`,
    leaves: leaves.map(({ fill, fo, stroke, so, sw }) => ({ fill, fo, stroke, so, sw: r3(sw) })),
    sigs: leaves.map((l) => l.sig),
    images,
  };
}

// The leaves of `full` that `probe` (the same drawing with some parts hidden) lacks.
function hiddenLeaves(full, probe) {
  const out = [];
  let j = 0;
  for (let i = 0; i < full.length; i++) {
    if (j < probe.length && probe[j] === full[i]) j++;
    else out.push(i);
  }
  return out;
}

// ------------------------------------------------------------------ the bridge Python calls
export class TypstForManim {
  /** compile(text) -> Promise<{ svg?, error? }> (Studio's Typst worker). */
  constructor(compile) {
    this.compile = compile;
    this.cache = new Map();     // key -> result
    this.misses = new Map();    // key -> [code, preamble, math]
  }
  key(code, preamble, math) { return JSON.stringify([code, preamble, !!math]); }
  /** For Python: the compiled result, or a placeholder (and a note to compile it).
   *  (Not named get: RapydScript treats x.get(a, b) as dict.get.) */
  typeset(code, preamble, math) {
    const k = this.key(code, preamble, math);
    const hit = this.cache.get(k);
    if (hit) { this.cache.delete(k); this.cache.set(k, hit); return hit; }
    if (!this.misses.has(k)) this.misses.set(k, [code, preamble, !!math]);
    return { ...EMPTY, labels: {} };
  }
  get pending() { return this.misses.size; }
  /** Compile everything asked for since last time. Returns how many. */
  async fill() {
    const jobs = [...this.misses.entries()];
    this.misses.clear();
    for (const [k, [code, preamble, math]] of jobs) this.cache.set(k, await this.build(code, preamble, math));
    while (this.cache.size > 400) this.cache.delete(this.cache.keys().next().value);
    return jobs.length;
  }
  async build(code, preamble, math) {
    const docs = documents(code, preamble, math);
    const main = await this.compile(docs.main);
    if (main.error || !main.svg) return { ...EMPTY, pending: false, labels: {}, groups: docs.groups, error: main.error ?? "no output" };
    const flat = flattenSvg(main.svg);
    const labels = {};
    for (const [label, text] of docs.probes) {
      const probe = await this.compile(text);
      labels[label] = probe.svg ? hiddenLeaves(flat.sigs, flattenSvg(probe.svg).sigs) : [];
    }
    return { svg: flat.svg, count: flat.leaves.length, leaves: flat.leaves, labels, groups: docs.groups, images: flat.images, error: null, pending: false };
  }
}

/** Does this Python source make Typst mobjects? */
export const usesTypst = (src) => /\b(?:Math)?Typst\s*\(/.test(src);

// `from manim.mobject.text.typst_mobject import …` → `pass` (the names are
// built in); line numbers stay the same.
export function rewriteTypstImports(src) {
  return src
    .replace(/^([ \t]*)from[ \t]+manim\.mobject\.text\.typst_mobject[ \t]+import[ \t]*\(([^)]*)\)/gm, (m, ind) => ind + "pass" + "\n".repeat((m.match(/\n/g) ?? []).length))
    .replace(/^([ \t]*)from[ \t]+manim\.mobject\.text\.typst_mobject[ \t]+import[ \t]+[^\n]*$/gm, (m, ind) => ind + "pass")
    .replace(/^([ \t]*)import[ \t]+manim\.mobject\.text\.typst_mobject\b[^\n]*$/gm, (m, ind) => ind + "pass");
}
