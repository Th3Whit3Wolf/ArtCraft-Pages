#!/usr/bin/env python3
"""Pack Studio into one HTML file that also works when opened from disk (file://).

    build_studio_single.py --built <studio build dir> --node-modules <dir> \\
        --monaco-entry <monaco-entry.js> --out studio.html

Run by build_studio.sh after the normal build (set STUDIO_SINGLE_HTML), so it
can reuse that build's assets and npm packages. Browsers opening a page from
file:// refuse module scripts, worker scripts and fetching other files, so:

- the app (with Monaco, Wanim and PptxGenJS) is bundled as one classic script;
- the workers are classic scripts started from blob: URLs;
- every file the app needs (Typst compiler, fonts, packages, Wanim's fonts and
  Python compiler) is embedded as base64 (gzipped where that helps) in
  <script type="application/x-studio-asset"> elements, which src/assets.js
  reads instead of fetching.
"""

from __future__ import annotations

import argparse
import base64
import gzip
import html
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "apps" / "studio"
IMPORT_META = '"file:///studio/"'   # import.meta.url doesn't exist in a classic script


def esbuild(nm: Path, entry: Path, out: Path, *extra: str) -> None:
    # No identifier mangling: Wanim maps Python keyword arguments to JS
    # parameters by reading parameter names from the function source.
    cmd = [str(nm / ".bin" / "esbuild"), str(entry), "--bundle", "--format=iife", "--minify-whitespace",
           "--minify-syntax", "--target=es2022",
           "--define:__SINGLE_FILE__=true", f"--define:import.meta.url={IMPORT_META}", "--log-level=error",
           f"--outfile={out}", *extra]
    subprocess.run(cmd, check=True, env={**os.environ, "NODE_PATH": str(nm)})


def asset(name: str, data: bytes, gz: bool) -> str:
    if gz:
        data = gzip.compress(data, 9, mtime=0)
    b64 = base64.b64encode(data).decode("ascii")
    return f'<script type="application/x-studio-asset" data-name="{html.escape(name)}"{" data-gz" if gz else ""}>{b64}</script>\n'


BOOT = """<script>
// Unpack and start the app (it's stored gzipped in the "app.js" asset above).
(async () => {
  const el = [...document.querySelectorAll('script[type="application/x-studio-asset"]')].find((e) => e.dataset.name === "app.js");
  try {
    if (typeof DecompressionStream === "undefined") throw new Error("this browser is too old (needs Chrome/Edge 80+, Firefox 113+ or Safari 16.4+)");
    const bin = atob(el.textContent.replace(/\\s+/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const code = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
    const s = document.createElement("script");
    s.textContent = code;
    document.body.append(s);
  } catch (e) {
    const p = document.createElement("p");
    p.style.cssText = "position:fixed;inset:auto 0 0 0;margin:0;padding:12px 16px;background:#5a1d1d;color:#fff;font:14px system-ui;z-index:9";
    p.textContent = "Studio couldn't start: " + (e && e.message || e);
    document.body.append(p);
  }
})();
</script>
"""

CREDITS = """<!--
  Studio, as one file. Built from the ArtCraft Pages repo (apps/studio).
  Includes: Typst via typst.ts (Apache-2.0), Monaco editor (MIT), Wanim (MIT),
  numpy-ts, RapydScript-NG (BSD), planck.js (MIT), PptxGenJS (MIT), a port of
  manim-physics (MIT), Typst Universe packages (each under its own license, in
  its archive), and fonts under the SIL Open Font License (Libertinus, New
  Computer Modern, DejaVu, Fira, Tinos, Noto Serif SC).
-->
"""


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--built", required=True, type=Path, help="output of build_studio.sh")
    ap.add_argument("--node-modules", required=True, type=Path)
    ap.add_argument("--monaco-entry", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--pptx-glue", default="", help="wasm-bindgen's studio_pptx.js, if the PowerPoint exporter was built")
    args = ap.parse_args()
    built, nm = args.built.resolve(), args.node_modules.resolve()
    wanim = built / "wanim"

    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        esbuild(nm, APP / "src" / "main.js", t / "app.js",
                f"--alias:monaco={args.monaco_entry.resolve()}",
                f"--alias:wanim={wanim / 'wanim.browser.js'}",
                f"--alias:numpy-ts={wanim / 'numpy-ts.browser.js'}",
                f"--alias:py2js={wanim / 'bridge.browser.js'}",
                "--external:node:*", "--loader:.ttf=dataurl", "--loader:.py=text")
        esbuild(nm, APP / "src" / "typst.worker.js", t / "typst.worker.js")
        pptx_glue = Path(args.pptx_glue).resolve() if args.pptx_glue else None
        if pptx_glue and pptx_glue.exists() and (built / "pptx" / "studio_pptx_bg.wasm").exists():
            esbuild(nm, APP / "src" / "pptx.worker.js", t / "pptx.worker.js", f"--alias:studio-pptx={pptx_glue}")
        (t / "editor-entry.js").write_text(f'import "{nm}/monaco-editor/esm/vs/editor/editor.worker.start.js";\n')
        esbuild(nm, t / "editor-entry.js", t / "editor.worker.js")
        app_js = (t / "app.js").read_bytes()
        app_css = (t / "app.css").read_text(encoding="utf-8") if (t / "app.css").exists() else ""
        typst_worker = (t / "typst.worker.js").read_bytes()
        editor_worker = (t / "editor.worker.js").read_bytes()
        pptx_worker = (t / "pptx.worker.js").read_bytes() if (t / "pptx.worker.js").exists() else None

    page = (APP / "index.html").read_text(encoding="utf-8")
    page = re.sub(r'\s*<link rel="stylesheet" href="\./(studio|style)\.css">', "", page)
    page = re.sub(r'\s*<script type="importmap">.*?</script>', "", page, flags=re.S)
    page = re.sub(r'\s*<script type="module" src="\./studio\.js"></script>', "", page)
    icon = base64.b64encode((APP / "icon.svg").read_bytes()).decode()
    page = page.replace('href="./icon.svg"', f'href="data:image/svg+xml;base64,{icon}"')
    css = app_css + "\n" + (APP / "style.css").read_text(encoding="utf-8")
    # The site's UI fonts (Archivo, Geist Mono), inlined.
    for font in (ROOT / "assets" / "fonts").glob("*.woff2"):
        data = base64.b64encode(font.read_bytes()).decode()
        css = css.replace(f"../assets/fonts/{font.name}", f"data:font/woff2;base64,{data}")
    css = css.replace("</style", "<\\/style")
    page = page.replace("</head>", "<style>\n" + css + "\n</style>\n</head>", 1)
    page = page.replace("<!doctype html>\n", "<!doctype html>\n" + CREDITS, 1)

    parts = [asset("app.js", app_js, True),
             asset("typst.worker.js", typst_worker, False),
             asset("editor.worker.js", editor_worker, False),
             asset("wanim/rapydscript.js", (wanim / "rapydscript.js").read_bytes(), True)]
    if pptx_worker:
        parts.append(asset("pptx.worker.js", pptx_worker, False))
    files = sorted(p for p in built.rglob("*") if p.is_file())
    for p in files:
        rel = p.relative_to(built).as_posix()
        keep = ((rel.startswith("wasm/") and rel.endswith(".wasm"))
                or (rel.startswith("fonts/") and re.search(r"\.(ttf|otf|json)$", rel))
                or (rel.startswith("packages/") and rel.endswith((".tar.gz", "index.json")))
                or rel.startswith("wanim/fonts/")
                or (pptx_worker is not None and rel == "pptx/studio_pptx_bg.wasm"))
        if keep:
            gz = not rel.endswith((".tar.gz", ".woff", ".woff2", ".json"))
            parts.append(asset(rel, p.read_bytes(), gz))
    page = page.replace("</body>", "".join(parts) + BOOT + "</body>", 1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(page, encoding="utf-8")
    print(f"single file: {args.out} ({args.out.stat().st_size / 1e6:.1f} MB, {len(parts)} embedded files)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
