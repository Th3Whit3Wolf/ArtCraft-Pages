#!/usr/bin/env bash
# Build Studio: Typst + Manim in one editor (apps/studio/).
#
#   scripts/build_studio.sh <out-dir> [wanim-git-ref]
#
# Produces a self-contained static app in <out-dir>:
#   studio.js / studio.css      the app, with a slim Monaco editor (esbuild)
#   editor.worker.js            Monaco's worker
#   typst.worker.js             Typst compiler + renderer (typst.ts)
#   wasm/                       typst.ts WebAssembly (compiler ~28 MB, renderer ~1 MB)
#   fonts/                      Typst's standard text fonts (typst-assets)
#   packages/preview/*.tar.gz   Typst packages shipped with the site (based)
#   wanim/                      Wanim's browser bundles, built from source
#   wanim/fonts/                Wanim's text fonts (if they could be fetched)
# Nothing is loaded from a CDN at run time except Typst Universe packages that
# aren't shipped here (fetched from packages.typst.org on first use).
set -euo pipefail

OUT="${1:?output directory}"
WANIM_REF="${2:-${WANIM_REF:-}}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../apps/studio" && pwd)"
TYPST_ASSETS_TAG="v0.13.1"                     # the fonts typst.ts 0.7 expects
SHIPPED_PACKAGES=("based:0.2.0")               # Typst packages bundled with the app
BUILD_ID="$( (cat "${BASH_SOURCE[0]}"; find "$APP_DIR" -type f ! -path '*/node_modules/*' -print0 | sort -z | xargs -0 cat) | sha256sum | cut -c1-12)"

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
cp -R "$work/wanim/dist/chunks" "$site/wanim/"
[ -f "$work/wanim/LICENSE" ] && cp "$work/wanim/LICENSE" "$site/wanim/LICENSE.txt"
# Wanim's text fonts (Tinos, Noto Serif SC), from the same pinned URLs Wanim uses.
mkdir -p "$site/wanim/fonts"
grep -ohE 'https://cdn\.jsdelivr\.net/[^"]+\.(ttf|woff2?|otf)' "$work/wanim/src/mobject/text/pango/font-loader.ts" | sort -u | while read -r url; do
  curl -fsSL --retry 2 -o "$site/wanim/fonts/$(basename "$url")" "$url" \
    && echo "Wanim font: $(basename "$url")" \
    || { rm -f "$site/wanim/fonts/$(basename "$url")"; echo "warning: couldn't fetch $url; the app will load it from the CDN"; }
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
  --loader:.ttf=file --asset-names=[name] --outfile="$site/studio.js" --log-level=warning
"$ESBUILD" "$work/editor-worker-entry.js" --bundle --format=esm --minify --outfile="$site/editor.worker.js" --log-level=warning
"$ESBUILD" "$APP_DIR/src/typst.worker.js" --bundle --format=esm --minify --target=es2022 --outfile="$site/typst.worker.js" --log-level=warning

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

git clone --quiet --depth 1 --filter=blob:none --sparse https://github.com/typst/packages "$work/typst-packages"
for spec in "${SHIPPED_PACKAGES[@]}"; do
  name="${spec%%:*}"; ver="${spec##*:}"
  git -C "$work/typst-packages" sparse-checkout add "packages/preview/$name/$ver"
  dir="$work/typst-packages/packages/preview/$name/$ver"
  # Entries without a "./" prefix: that's what typst.ts's untar expects.
  (cd "$dir" && tar czf "$site/packages/preview/$name-$ver.tar.gz" $(ls -A))
  echo "Typst package: @preview/$name:$ver"
done

# ---------------------------------------------------------------- page
cp "$APP_DIR/index.html" "$APP_DIR/style.css" "$APP_DIR/icon.svg" "$site/"

rm -rf "$OUT"; mkdir -p "$OUT"
cp -R "$site/." "$OUT/"
cat > "$OUT/.source.json" <<EOF
{"repo": "${GITHUB_REPOSITORY:-Acfboy/Wanim}", "commit": "$WANIM_SHA", "date": "$(date -u +%Y-%m-%dT%H:%M:%SZ)", "version": "$(date -u +%Y.%m.%d)", "typst_ts": "$TYPST_TS_VERSION", "wanim": "${WANIM_SHA:0:7}", "build": "$BUILD_ID"}
EOF
echo "built into $OUT ($(du -sh "$OUT" | cut -f1)): typst.ts $TYPST_TS_VERSION, Wanim ${WANIM_SHA:0:7}"
