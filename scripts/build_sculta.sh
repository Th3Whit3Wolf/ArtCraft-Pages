#!/usr/bin/env bash
# Builds Sculta for the site: a web editor (apps/sculta/) around Sculta, the
# pure-Rust 3D modelling engine (github.com/wrong-nebula/sculta, GPL-3.0-or-later),
# whose WebAssembly build comes from npm (sculta-3d).
#
#   bash scripts/build_sculta.sh <out dir> [sculta version]
#
# The version defaults to npm's latest (or $SCULTA_VERSION). The output folder
# gets the app (index.html, app.js, engine.worker.js, style.css, icon.svg),
# sculta.wasm, licences, and .source.json for scripts/build_site.py.
set -euo pipefail

OUT="${1:?usage: build_sculta.sh <out dir> [sculta version]}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="$ROOT/apps/sculta"
VERSION="${2:-${SCULTA_VERSION:-}}"
[ -n "$VERSION" ] || VERSION="$(npm view sculta-3d version)"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Sculta's engine and its JavaScript loader, from npm.
(
  cd "$work"
  npm pack --silent "sculta-3d@$VERSION" >/dev/null
  mkdir pkg
  tar -xzf sculta-3d-*.tgz -C pkg --strip-components=1
)
[ -f "$work/pkg/wasm/sculta.wasm" ] && [ -f "$work/pkg/lib/edge.mjs" ] || { echo "sculta-3d@$VERSION has no wasm/sculta.wasm or lib/edge.mjs" >&2; exit 1; }

# The editor's own libraries (CodeMirror, three.js), as pinned in package-lock.json.
( cd "$APP_DIR" && npm ci --no-audit --no-fund --silent )
ESBUILD="$APP_DIR/node_modules/.bin/esbuild"

mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
find "$OUT" -mindepth 1 -delete
"$ESBUILD" "$APP_DIR/src/main.js" --bundle --format=esm --minify --target=es2022 \
  --define:__SCULTA_VERSION__="\"$VERSION\"" --outfile="$OUT/app.js" --log-level=warning
"$ESBUILD" "$APP_DIR/src/engine.worker.js" --bundle --format=esm --minify --target=es2022 \
  --alias:sculta-3d="$work/pkg/lib/edge.mjs" --outfile="$OUT/engine.worker.js" --log-level=warning
cp "$work/pkg/wasm/sculta.wasm" "$OUT/"
cp "$APP_DIR/index.html" "$APP_DIR/style.css" "$APP_DIR/icon.svg" "$OUT/"
cp "$work/pkg/LICENSE" "$OUT/LICENSE-sculta.txt"
cat > "$OUT/CREDITS.txt" <<EOF
Sculta $VERSION — https://github.com/wrong-nebula/sculta — GPL-3.0-or-later (LICENSE-sculta.txt).
  The engine (sculta.wasm) and its loader, from the npm package sculta-3d.
This editor — apps/sculta in this site's repository — GPL-3.0-or-later.
three.js $(node -p "require('$APP_DIR/node_modules/three/package.json').version") — MIT — https://threejs.org
CodeMirror 6 — MIT — https://codemirror.net
EOF

# The release's commit, for the launcher's link.
COMMIT="$(git ls-remote https://github.com/wrong-nebula/sculta "refs/tags/v$VERSION^{}" "refs/tags/v$VERSION" 2>/dev/null | sort -k2 | tail -1 | cut -f1 || true)"
BUILD_ID="$( (cat "${BASH_SOURCE[0]}"; echo "$VERSION"; find "$APP_DIR" -type f ! -path '*/node_modules/*' -print0 | sort -z | xargs -0 cat) | sha256sum | cut -c1-12)"
cat > "$OUT/.source.json" <<EOF
{"repo": "wrong-nebula/sculta", "commit": "$COMMIT", "date": "$(date -u +%Y-%m-%dT%H:%M:%SZ)", "version": "$VERSION", "build": "$BUILD_ID"}
EOF
echo "built Sculta $VERSION into $OUT ($(du -sh "$OUT" | cut -f1))"
