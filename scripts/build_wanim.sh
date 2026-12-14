#!/usr/bin/env bash
# Build the Wanim playground (Acfboy/Wanim, demo/) as a static site.
#
#   scripts/build_wanim.sh <out-dir> [git-ref]
#
# Upstream's demo page loads its bundles from ../dist/; here the bundles go
# into <out-dir>/dist/ next to the page, and the page's "../dist/" URLs become
# "./dist/". All URLs are relative, so no base path is needed.
set -euo pipefail

OUT="${1:?output directory}"
REF="${2:-${WANIM_REF:-}}"
REPO="https://github.com/Acfboy/Wanim"

BUILD_ID="$(sha256sum "${BASH_SOURCE[0]}" | cut -c1-12)"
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
cp demo/index.html demo/style.css demo/demo.js "$site/"
for f in demo/*.js demo/*.html; do            # keep any other demo pages (embed, component)
  [ -e "$site/$(basename "$f")" ] || cp "$f" "$site/"
done
# Only what the browser loads: the *.browser.js bundles, rapydscript, and
# the lazily-imported chunks/ (MathJax etc.). The rest of dist/ is tsc output.
cp dist/*.browser.js dist/rapydscript.js "$site/dist/"
cp -R dist/chunks "$site/dist/"
[ -f LICENSE ] && cp LICENSE "$site/LICENSE.txt"

python3 - "$site" <<'PY'
import pathlib, sys
site = pathlib.Path(sys.argv[1])
n = 0
for f in list(site.glob("*.html")) + list(site.glob("*.js")):
    t = f.read_text(encoding="utf-8")
    new = t.replace('"../dist/', '"./dist/').replace("'../dist/", "'./dist/").replace("`../dist/", "`./dist/")
    if new != t:
        f.write_text(new, encoding="utf-8"); n += 1
print(f"pointed {n} file(s) at ./dist/")
PY

cd - >/dev/null
rm -rf "$OUT"
mkdir -p "$OUT"
cp -R "$site/." "$OUT/"
cat > "$OUT/.source.json" <<EOF
{"repo": "Acfboy/Wanim", "commit": "$SHA", "date": "$DATE", "version": "${SHA:0:7}", "build": "$BUILD_ID"}
EOF
echo "built into $OUT ($(du -sh "$OUT" | cut -f1))"
