#!/usr/bin/env bash
# Build the Wanim editor: our own page (apps/wanim/) on top of Wanim's
# browser bundles (Acfboy/Wanim, built from source).
#
#   scripts/build_wanim.sh <out-dir> [git-ref]
#
# <out-dir> gets index.html, app.js and style.css from apps/wanim/, plus
# Wanim's bundles in dist/. All URLs are relative, so no base path is needed.
set -euo pipefail

OUT="${1:?output directory}"
REF="${2:-${WANIM_REF:-}}"
REPO="https://github.com/Acfboy/Wanim"

UI_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../apps/wanim" && pwd)"
BUILD_ID="$(cat "${BASH_SOURCE[0]}" "$UI_DIR"/* | sha256sum | cut -c1-12)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git clone --quiet --filter=blob:none "$REPO" "$work/src"
cd "$work/src"
[ -n "$REF" ] && git checkout --quiet "$REF"
SHA="$(git rev-parse HEAD)"
DATE="$(git log -1 --format=%cI)"
echo "Wanim @ ${SHA:0:7} ($DATE)"

# Firefox fix: after running the user's code in a sandbox iframe, Wanim reads
# every property of that iframe's window to find the Scene classes. Browser
# extensions can leave objects there that Firefox has since disposed, and
# reading one throws "DeadObject", failing every run. Skip unreadable entries.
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
    open(p, "w", encoding="utf-8").write(s.replace(old, new, 1))
    print("patched discoverScenes for Firefox dead objects")
elif "dead object" in s or "try {\n      const value = win[key];" in s:
    print("discoverScenes already guarded upstream")
else:
    sys.exit("Wanim changed upstream: discoverScenes not found; check the Firefox patch in build_wanim.sh")
PY

command -v pnpm >/dev/null || npm install -g pnpm@10 --silent
pnpm install --frozen-lockfile --reporter=silent
pnpm build:demo

site="$work/site"
mkdir -p "$site/dist"
cp "$UI_DIR"/index.html "$UI_DIR"/app.js "$UI_DIR"/style.css "$site/"
# Only what the browser loads: the *.browser.js bundles (incl. the CodeMirror
# editor), rapydscript, and the lazily-imported chunks/ (MathJax etc.).
cp dist/*.browser.js dist/rapydscript.js "$site/dist/"
cp -R dist/chunks "$site/dist/"
[ -f LICENSE ] && cp LICENSE "$site/dist/LICENSE.txt"

cd - >/dev/null
rm -rf "$OUT"
mkdir -p "$OUT"
cp -R "$site/." "$OUT/"
cat > "$OUT/.source.json" <<EOF
{"repo": "Acfboy/Wanim", "commit": "$SHA", "date": "$DATE", "version": "${SHA:0:7}", "build": "$BUILD_ID"}
EOF
echo "built into $OUT ($(du -sh "$OUT" | cut -f1))"
