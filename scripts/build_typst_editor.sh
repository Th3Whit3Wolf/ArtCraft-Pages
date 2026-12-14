#!/usr/bin/env bash
# Build Mapaor/typst-online-editor as a static site for a GitHub Pages sub-path.
#
#   scripts/build_typst_editor.sh <base-path> <out-dir> [git-ref]
#   e.g. scripts/build_typst_editor.sh /ArtCraft-Pages/typst build/typst-editor
#
# Changes made to the upstream build (nothing else is touched):
#   - static export with the site's base path (as its README describes)
#   - font URLs get the base path too (upstream uses root-absolute /fonts/…,
#     which 404s under a sub-path)
#   - to stay small enough for GitHub Pages' 1 GB limit, the Typst compiler
#     WASM (~28 MB) and the on-demand emoji/CJK fonts (~58 MB) load from
#     jsDelivr, as upstream's own "option 1" does; set LOCAL_ASSETS=1 to
#     ship them with the site instead.
set -euo pipefail

BASE_PATH="${1:?base path, e.g. /ArtCraft-Pages/typst}"
OUT="${2:?output directory}"
REF="${3:-${TYPST_EDITOR_REF:-}}"
REPO="https://github.com/Mapaor/typst-online-editor"
BASE_PATH="/${BASE_PATH#/}"; BASE_PATH="${BASE_PATH%/}"

BUILD_ID="$(sha256sum "${BASH_SOURCE[0]}" | cut -c1-12)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git clone --quiet --filter=blob:none "$REPO" "$work/src"
cd "$work/src"
[ -n "$REF" ] && git checkout --quiet "$REF"
SHA="$(git rev-parse HEAD)"
DATE="$(git log -1 --format=%cI)"
echo "typst-online-editor @ ${SHA:0:7} ($DATE), base path $BASE_PATH"

cat > next.config.ts <<EOF
import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  reactCompiler: true,
  output: "export",
  images: { unoptimized: true },
  basePath: "$BASE_PATH",
  assetPrefix: "$BASE_PATH",
  trailingSlash: true,
};
export default nextConfig;
EOF
printf 'NEXT_PUBLIC_BASE_PATH="%s"\n' "$BASE_PATH" > .env.production

npm ci --no-audit --no-fund --loglevel=error

WORKER=src/lib/typst/typst.worker.ts
COMPILER_VERSION="$(node -p "require('@myriaddreamin/typst-ts-web-compiler/package.json').version")"
LOCAL_ASSETS="${LOCAL_ASSETS:-0}" COMPILER_VERSION="$COMPILER_VERSION" python3 - "$WORKER" <<'PY'
import os, re, sys
p = sys.argv[1]
s = open(p, encoding="utf-8").read()

# Only rewrite the active (OPTION 2) config, i.e. the code after the commented-out CDN block.
head, sep, tail = s.partition("// OPTION 2")
if not sep:
    sys.exit("worker layout changed upstream: '// OPTION 2' marker not found")

n_fonts = len(re.findall(r"'/fonts/", tail))
if n_fonts == 0:
    sys.exit("worker layout changed upstream: no '/fonts/' URLs found")
tail = tail.replace("'/fonts/", "publicBasePath + '/fonts/")

if os.environ["LOCAL_ASSETS"] != "1":
    v = os.environ["COMPILER_VERSION"]
    wasm = f"https://cdn.jsdelivr.net/npm/@myriaddreamin/typst-ts-web-compiler@{v}/pkg/typst_ts_web_compiler_bg.wasm"
    tail, n = re.subn(r"const TYPST_WASM_URL = `\$\{publicBasePath\}/wasm/typst_ts_web_compiler_bg\.wasm`;",
                      f"const TYPST_WASM_URL = '{wasm}';", tail)
    if n != 1:
        sys.exit("worker layout changed upstream: TYPST_WASM_URL line not found")
    cdn = {
        "NotoColorEmoji.ttf": "https://fonts.gstatic.com/s/notocoloremoji/v37/Yq6P-KqIXTD0t4D9z1ESnKM3-HpFab4.ttf",
        "NotoSansCJKsc-Regular.otf": "https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf",
        "NotoSansCJKsc-Bold.otf": "https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Bold.otf",
    }
    for name, url in cdn.items():
        tail = tail.replace(f"publicBasePath + '/fonts/{name}'", f"'{url}'")
    print(f"patched {n_fonts} font URL(s); compiler {v} and emoji/CJK fonts from CDN")
else:
    print(f"patched {n_fonts} font URL(s); all assets local")
open(p, "w", encoding="utf-8").write(head + sep + tail)
PY

npm run build

if [ "${LOCAL_ASSETS:-0}" != "1" ]; then
  rm -rf out/wasm out/fonts/NotoColorEmoji.ttf out/fonts/NotoSansCJKsc-*.otf
fi
rm -f out/fonts/todo-add-fonts.txt

cd - >/dev/null
rm -rf "$OUT"
mkdir -p "$OUT"
cp -R "$work/src/out/." "$OUT/"
VERSION="$(node -p "require('$work/src/package.json').version")"
cat > "$OUT/.source.json" <<EOF
{"repo": "Mapaor/typst-online-editor", "commit": "$SHA", "date": "$DATE", "version": "$VERSION", "base_path": "$BASE_PATH", "build": "$BUILD_ID"}
EOF
echo "built into $OUT ($(du -sh "$OUT" | cut -f1))"
