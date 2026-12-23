#!/usr/bin/env bash
# Build Studio: Typst + Manim in one editor (apps/studio/).
#
#   scripts/build_studio.sh <out-dir> [wanim-git-ref]
#
# Produces a self-contained static app in <out-dir>:
#   studio.js / studio.css      the app, with a slim Monaco editor (esbuild)
#   editor.worker.js            Monaco's worker
#   typst.worker.js             Typst compiler + renderer (typst.ts)
#   pptx.js                     PowerPoint export as pictures (PptxGenJS), loaded when used
#   pptx.worker.js, pptx/       editable PowerPoint export (TJC-LP Typst fork, Rust), if Rust is there
#   wasm/                       typst.ts WebAssembly (compiler ~28 MB, renderer ~1 MB)
#   fonts/                      Typst's standard text fonts (typst-assets)
#   fonts/extra/                fonts loaded only when a document names them (Fira)
#   packages/preview/*.tar.gz   Typst packages shipped with the site (packages.txt + deps)
#   packages/studio/*.tar.gz    Studio's own Typst packages (apps/studio/typst-packages/*), as @studio/…
#   packages/index.json         what's shipped, for the editor's completions and Packages list
#   wanim/                      Wanim's browser bundles, built from source
#   wanim/fonts/                Wanim's text fonts (if they could be fetched)
# With STUDIO_SINGLE_HTML=<path>, also writes the whole app as one HTML file
# that works when opened from disk (scripts/build_studio_single.py).
# Nothing is loaded from a CDN at run time except Typst Universe packages that
# aren't shipped here (fetched from packages.typst.org on first use).
set -euo pipefail

OUT="${1:?output directory}"
WANIM_REF="${2:-${WANIM_REF:-}}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../apps/studio" && pwd)"
TYPST_ASSETS_TAG="v0.13.1"                     # the text fonts typst.ts expects (same in 0.7 and 0.8)
TYPST_VERSION="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['typstVersion'])" "$APP_DIR/package.json")"
SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_ID="$( (cat "${BASH_SOURCE[0]}" "$SCRIPTS_DIR/studio_packages.py" "$SCRIPTS_DIR/patch_rapydscript.py" "$SCRIPTS_DIR/build_studio_single.py"; find "$APP_DIR" -type f ! -path '*/node_modules/*' -print0 | sort -z | xargs -0 cat) | sha256sum | cut -c1-12)"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
site="$work/site"
mkdir -p "$site/wasm" "$site/fonts" "$site/packages/preview" "$site/wanim"

# ---------------------------------------------------------------- Wanim
git clone --quiet --filter=blob:none https://github.com/Acfboy/Wanim "$work/wanim"
(
  cd "$work/wanim"
  [ -n "$WANIM_REF" ] && git checkout --quiet "$WANIM_REF"
  # Firefox fix: skip unreadable globals ("dead objects" left by extensions)
  # when looking for Scene classes in the sandbox iframe.
  python3 - py2js/src/browser.ts <<'PY'
import sys
p = sys.argv[1]
s = open(p, encoding="utf-8").read()
old = """    const value = win[key];
    if (injected[key] === value) continue;
    if (isSceneSubclass(value)) found[key] = value as new (...a: Any[]) => Any;"""
new = """    try {
      const value = win[key];
      if (injected[key] === value) continue;
      if (isSceneSubclass(value)) found[key] = value as new (...a: Any[]) => Any;
    } catch {
      /* unreadable global (e.g. a Firefox "dead object" left by an extension) */
    }"""
if old in s:
    open(p, "w", encoding="utf-8").write(s.replace(old, new, 1)); print("Wanim: patched discoverScenes for Firefox")
elif "try {\n      const value = win[key];" in s:
    print("Wanim: discoverScenes already guarded upstream")
else:
    sys.exit("Wanim changed upstream: discoverScenes not found; check the Firefox patch")
PY
  # Studio's Python libraries (manim_physics, Typst mobjects): a "prelude" of Python source
  # compiled together with the user's code (one module, so one rapydscript
  # runtime), whose classes count as built-ins (its Scene classes don't play
  # as scenes). Error line numbers are mapped back. Also extra JS globals
  # (the physics engine).
  python3 - py2js/src/browser.ts <<'PY'
import sys
p = sys.argv[1]
s = open(p, encoding="utf-8").read()
fn = s.index("export async function runPythonOnCanvas(")
old = """  const { js, numpyNames } = await compilePython(source);
  await applyPreload(source, options);
  const runtime = buildRuntime();
"""
new = """  const preludeSource: string = (options as Any).prelude ?? "";
  const preludeLines = preludeSource ? preludeSource.split("\\n").length : 0;
  const fullSource = preludeSource ? preludeSource + "\\n" + source : source;
  const { js, numpyNames } = await compilePython(fullSource).catch((e: Any) => {
    if (preludeLines && e && typeof e.message === "string") {
      e.message = e.message.replace(/scene\\.py:(\\d+)/g, (_m: string, n: string) =>
        +n > preludeLines ? `scene.py:${+n - preludeLines}` : `${(options as Any).preludeName ?? "prelude.py"}:${n}`);
    }
    throw e;
  });
  await applyPreload(fullSource, options);
  const runtime = buildRuntime();
  Object.assign(runtime.globals, (options as Any).globals ?? {});
"""
old2 = """    sandbox.win.eval(js);
"""
new2 = """    sandbox.win.eval(js);
    for (const name of ((options as Any).preludeNames ?? []) as string[]) {
      try { sandbox.injected[name] = sandbox.win[name]; } catch { /* unreadable */ }
    }
"""
if "const preludeSource" in s:
    print("Wanim: prelude support already present")
else:
    i = s.find(old, fn); j = s.find(old2, fn)
    if i < 0 or j < 0:
        sys.exit("Wanim changed upstream: runPythonOnCanvas not as expected; check the prelude patch")
    s = s[:j] + new2 + s[j + len(old2):]
    s = s[:i] + new + s[i + len(old):]
    open(p, "w", encoding="utf-8").write(s); print("Wanim: added prelude/globals options")
PY
  command -v pnpm >/dev/null || npm install -g pnpm@10 --silent
  pnpm install --frozen-lockfile --reporter=silent
  pnpm build:demo >/dev/null
  echo "Wanim @ $(git rev-parse --short HEAD)"
)
WANIM_SHA="$(git -C "$work/wanim" rev-parse HEAD)"
for f in "$work/wanim/dist/"*.browser.js; do
  case "$(basename "$f")" in editor.browser.js|wanim-element.browser.js) ;; *) cp "$f" "$site/wanim/" ;; esac
done
cp "$work/wanim/dist/rapydscript.js" "$site/wanim/"
python3 "$SCRIPTS_DIR/patch_rapydscript.py" "$site/wanim/rapydscript.js"
cp -R "$work/wanim/dist/chunks" "$site/wanim/"
[ -f "$work/wanim/LICENSE" ] && cp "$work/wanim/LICENSE" "$site/wanim/LICENSE.txt"
# Wanim's text fonts (Tinos, Noto Serif SC), from the same pinned URLs Wanim uses.
mkdir -p "$site/wanim/fonts"
# If jsDelivr is blocked, the same files come from GitHub or npm.
fetch_font() {
  local url="$1" dest="$2"
  curl -fsSL --retry 2 -o "$dest" "$url" 2>/dev/null && return 0
  if [[ "$url" =~ ^https://cdn\.jsdelivr\.net/gh/([^/]+)/([^@/]+)@([^/]+)/(.+)$ ]]; then
    curl -fsSL --retry 2 -o "$dest" "https://raw.githubusercontent.com/${BASH_REMATCH[1]}/${BASH_REMATCH[2]}/${BASH_REMATCH[3]}/${BASH_REMATCH[4]}" && return 0
  elif [[ "$url" =~ ^https://cdn\.jsdelivr\.net/npm/(@?[^@]+)@([^/]+)/(.+)$ ]]; then
    local d; d="$(mktemp -d)"
    if (cd "$d" && npm pack "${BASH_REMATCH[1]}@${BASH_REMATCH[2]}" --silent >/dev/null 2>&1) && tar xzf "$d"/*.tgz -C "$d" "package/${BASH_REMATCH[3]}" 2>/dev/null; then
      cp "$d/package/${BASH_REMATCH[3]}" "$dest"; rm -rf "$d"; return 0
    fi
    rm -rf "$d"
  fi
  return 1
}
grep -ohE 'https://cdn\.jsdelivr\.net/[^"]+\.(ttf|woff2?|otf)' "$work/wanim/src/mobject/text/pango/font-loader.ts" | sort -u | while read -r url; do
  if fetch_font "$url" "$site/wanim/fonts/$(basename "$url")"; then
    echo "Wanim font: $(basename "$url")"
  else
    rm -f "$site/wanim/fonts/$(basename "$url")"; echo "warning: couldn't fetch $url; the app will load it from the CDN"
  fi
done

# ---------------------------------------------------------------- npm deps
cp "$APP_DIR/package.json" "$work/"
(cd "$work" && npm install --no-audit --no-fund --loglevel=error)
NM="$work/node_modules"
TYPST_TS_VERSION="$(node -p "require('$NM/@myriaddreamin/typst.ts/package.json').version")"

# Slim Monaco: the full editor (find, folding, suggestions, …) but only the
# Python language; Typst support is our own. Generated from Monaco's own entry.
python3 - "$NM/monaco-editor/esm/vs/editor/editor.main.js" "$work/monaco-entry.js" <<'PY'
import sys
src, dst = sys.argv[1], sys.argv[2]
nm = src.split("/monaco-editor/")[0] + "/monaco-editor/esm/vs/"
out = []
for ln in open(src, encoding="utf-8").read().split("\n"):
    if "monaco-lsp-client" in ln or ln.startswith("export { index as lsp"): continue
    if "languages/definitions/" in ln and "/python/" not in ln: continue
    if "languages/features/" in ln or ln.startswith("export { __src_languages_features"): continue
    ln = ln.replace("from './", f"from '{nm}editor/").replace("import './", f"import '{nm}editor/")
    ln = ln.replace("from '../", f"from '{nm}").replace("import '../", f"import '{nm}")
    out.append(ln)
open(dst, "w", encoding="utf-8").write("\n".join(out))
PY
echo 'import "'"$NM"'/monaco-editor/esm/vs/editor/editor.worker.start.js";' > "$work/editor-worker-entry.js"

ESBUILD="$NM/.bin/esbuild"
export NODE_PATH="$NM"
"$ESBUILD" "$APP_DIR/src/main.js" --bundle --format=esm --minify --target=es2022 \
  --alias:monaco="$work/monaco-entry.js" --external:wanim --external:numpy-ts --external:py2js \
  --loader:.ttf=file --loader:.py=text --define:__SINGLE_FILE__=false --asset-names=[name] --outfile="$site/studio.js" --log-level=warning
"$ESBUILD" "$work/editor-worker-entry.js" --bundle --format=esm --minify --outfile="$site/editor.worker.js" --log-level=warning
"$ESBUILD" "$APP_DIR/src/typst.worker.js" --bundle --format=esm --minify --target=es2022 --outfile="$site/typst.worker.js" --log-level=warning
# PowerPoint export, loaded only when used.
"$ESBUILD" "$APP_DIR/src/pptx.js" --bundle --format=esm --minify --target=es2022 --platform=browser --outfile="$site/pptx.js" --log-level=warning

cp "$NM/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm" "$site/wasm/"
cp "$NM/@myriaddreamin/typst-ts-renderer/pkg/typst_ts_renderer_bg.wasm" "$site/wasm/"

# ---------------------------------------------------------------- Typst fonts & packages
git clone --quiet --depth 1 --branch "$TYPST_ASSETS_TAG" --filter=blob:none --sparse https://github.com/typst/typst-assets "$work/typst-assets"
git -C "$work/typst-assets" sparse-checkout set files/fonts
FONT_LIST="$(node -e "
  const s = require('fs').readFileSync('$NM/@myriaddreamin/typst.ts/dist/esm/options.init.mjs', 'utf8');
  const m = /const _textFonts = \[([\s\S]*?)\]/.exec(s);
  console.log([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).join('\n'));
")"
while read -r f; do
  [ -z "$f" ] && continue
  cp "$work/typst-assets/files/fonts/$f" "$site/fonts/" || { echo "missing font $f"; exit 1; }
done <<< "$FONT_LIST"
cp "$work/typst-assets/LICENSE"* "$site/fonts/" 2>/dev/null || true
python3 -c "import json,sys; json.dump({'text': [l for l in sys.argv[2].splitlines() if l]}, open(sys.argv[1], 'w'))" "$site/fonts/index.json" "$FONT_LIST"

# Packages listed in apps/studio/packages.txt, plus what they import.
python3 "$SCRIPTS_DIR/studio_packages.py" --list "$APP_DIR/packages.txt" --typst "$TYPST_VERSION" \
  --out "$site/packages" --repo "$work/typst-packages" --local "$APP_DIR/typst-packages"

# Extra fonts, loaded only by documents that name them: Fira Sans/Mono/Math,
# which touying's Metropolis theme suggests (SIL Open Font License).
mkdir -p "$site/fonts/extra"
GF="https://raw.githubusercontent.com/google/fonts/main/ofl"
EXTRA_FONTS=(
  "Fira Sans|$GF/firasans/FiraSans-Light.ttf"
  "Fira Sans|$GF/firasans/FiraSans-LightItalic.ttf"
  "Fira Sans|$GF/firasans/FiraSans-Regular.ttf"
  "Fira Sans|$GF/firasans/FiraSans-Italic.ttf"
  "Fira Sans|$GF/firasans/FiraSans-Medium.ttf"
  "Fira Sans|$GF/firasans/FiraSans-SemiBold.ttf"
  "Fira Sans|$GF/firasans/FiraSans-Bold.ttf"
  "Fira Sans|$GF/firasans/FiraSans-BoldItalic.ttf"
  "Fira Mono|$GF/firamono/FiraMono-Regular.ttf"
  "Fira Mono|$GF/firamono/FiraMono-Bold.ttf"
  "Fira Math|https://github.com/firamath/firamath/releases/download/v0.3.4/FiraMath-Regular.otf"
)
: > "$work/extra-fonts.txt"
for entry in "${EXTRA_FONTS[@]}"; do
  family="${entry%%|*}"; url="${entry#*|}"; file="$(basename "$url")"
  if curl -fsSL --retry 2 -o "$site/fonts/extra/$file" "$url"; then
    printf '%s\t%s\n' "$family" "$file" >> "$work/extra-fonts.txt"
  else
    rm -f "$site/fonts/extra/$file"; echo "warning: couldn't fetch $url"
  fi
done
curl -fsSL --retry 2 -o "$site/fonts/extra/OFL-FiraSans.txt" "$GF/firasans/OFL.txt" || true
python3 - "$work/extra-fonts.txt" "$site/fonts/extra/index.json" <<'PY'
import json, sys
fams = {}
for line in open(sys.argv[1]):
    fam, f = line.rstrip("\n").split("\t")
    fams.setdefault(fam, []).append(f)
json.dump({"families": fams}, open(sys.argv[2], "w"), indent=1)
print("Extra fonts:", ", ".join(f"{k} ({len(v)})" for k, v in fams.items()))
PY

# ---------------------------------------------------------------- editable PowerPoint
# The TJC-LP Typst fork's .pptx exporter, compiled to WebAssembly
# (apps/studio/pptx-wasm). Needs Rust with the wasm32-unknown-unknown target
# and wasm-bindgen-cli (same version as Cargo.toml's wasm-bindgen); without
# them Studio is built without the editable export.
PPTX_DIR="$APP_DIR/pptx-wasm"
PPTX_TARGET="${CARGO_TARGET_DIR:-$PPTX_DIR/target}"
if command -v cargo >/dev/null && command -v wasm-bindgen >/dev/null \
   && rustup target list --installed 2>/dev/null | grep -qx wasm32-unknown-unknown; then
  echo "Building the PowerPoint exporter (Rust → WebAssembly)…"
  # Follow the fork's develop branch (its recommended line): move Cargo.lock
  # to develop's latest commit, unless PPTX_LOCKED=1 asks for the pinned one.
  if [ "${PPTX_LOCKED:-}" != "1" ]; then
    (cd "$PPTX_DIR" && cargo update -p typst-pptx --quiet) || echo "warning: couldn't update the Typst fork; using the commit in Cargo.lock"
  fi
  echo "Typst fork: $(grep -A2 'name = "typst-pptx"' "$PPTX_DIR/Cargo.lock" | sed -n 's/.*#\([0-9a-f]\{7\}\).*/develop @ \1/p')"
  if (cd "$PPTX_DIR" && CARGO_TARGET_DIR="$PPTX_TARGET" cargo build --release --locked --target wasm32-unknown-unknown) \
     && wasm-bindgen --target web --no-typescript --out-dir "$work/pptx-pkg" --out-name studio_pptx \
          "$PPTX_TARGET/wasm32-unknown-unknown/release/studio_pptx.wasm"; then
    if command -v wasm-opt >/dev/null; then
      wasm-opt -O2 --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
        "$work/pptx-pkg/studio_pptx_bg.wasm" -o "$work/pptx-pkg/studio_pptx_bg.wasm" || true
    fi
    mkdir -p "$site/pptx"
    cp "$work/pptx-pkg/studio_pptx_bg.wasm" "$site/pptx/"
    "$ESBUILD" "$APP_DIR/src/pptx.worker.js" --bundle --format=esm --minify --target=es2022 \
      --alias:studio-pptx="$work/pptx-pkg/studio_pptx.js" --outfile="$site/pptx.worker.js" --log-level=warning
    echo "PowerPoint exporter: $(du -h "$site/pptx/studio_pptx_bg.wasm" | cut -f1)"
  else
    echo "warning: the PowerPoint exporter didn't build; Studio is built without the editable export"
  fi
else
  echo "Note: no Rust/wasm-bindgen here, so Studio is built without the editable PowerPoint export"
fi

# ---------------------------------------------------------------- page
cp "$APP_DIR/index.html" "$APP_DIR/style.css" "$APP_DIR/icon.svg" "$site/"

rm -rf "$OUT"; mkdir -p "$OUT"
cp -R "$site/." "$OUT/"
cat > "$OUT/.source.json" <<EOF
{"repo": "${GITHUB_REPOSITORY:-Acfboy/Wanim}", "commit": "$WANIM_SHA", "date": "$(date -u +%Y-%m-%dT%H:%M:%SZ)", "version": "$(date -u +%Y.%m.%d)", "typst_ts": "$TYPST_TS_VERSION", "wanim": "${WANIM_SHA:0:7}", "build": "$BUILD_ID"}
EOF
echo "built into $OUT ($(du -sh "$OUT" | cut -f1)): typst.ts $TYPST_TS_VERSION, Wanim ${WANIM_SHA:0:7}"

# Optional: the same app as one HTML file that works from file:// too.
if [ -n "${STUDIO_SINGLE_HTML:-}" ]; then
  python3 "$SCRIPTS_DIR/build_studio_single.py" --built "$OUT" --node-modules "$NM" \
    --monaco-entry "$work/monaco-entry.js" --out "$STUDIO_SINGLE_HTML" --pptx-glue "$work/pptx-pkg/studio_pptx.js"
fi
