#!/usr/bin/env python3
"""
Build a static GitHub Pages site hosting the web builds of the ArtCraft apps.

For every repo in the ArtCraft org (default: storytold), plus any community
apps listed in the ArtCraft Launcher catalogue, it:
  1. finds the newest release with a "<id>-web-<version>.zip" asset,
  2. downloads it (checking GitHub's SHA-256 digest), unpacks it into <out>/<id>/
     and prunes files that shouldn't be published (Cargo build leftovers,
     precompressed .gz/.br copies, _headers/.htaccess samples),
  3. sets that app's <title> to "<Project> <version>",
  4. stores its big .wasm files gzipped (about a third of the size) with a
     small script that inflates them in the browser, to fit more apps in
     GitHub Pages' 1 GB,
then writes <out>/index.html, a launcher page styled after ArtCraft Web
Launcher, plus <out>/apps.json.

Standard library only. Usage:
    GITHUB_TOKEN=... python scripts/build_site.py --out site
"""

from __future__ import annotations

import argparse
import base64
import gzip
import hashlib
import html
import io
import json
import os
import re
import shutil
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

API = "https://api.github.com"
ROOT = Path(__file__).resolve().parent.parent

# Names, taglines, brand colours and repos of every Craft app, as ArtCraft
# Launcher shows them (vendored from storytold/craft-launcher by the
# artcraft-web-launcher project). Optional: without it, names come from repos.
# The official lineup: what getartcraft.com/apps and ArtCraft Launcher show (names,
# taglines, colours, order, screenshots). Fetched at build time; if unreachable,
# the copy vendored by artcraft-web-launcher is used instead.
OFFICIAL_CATALOG_URL = "https://getartcraft.com/launcher-catalog.toml"
DEFAULT_CATALOG_URL = (
    "https://raw.githubusercontent.com/AurelioB/artcraft-web-launcher/main/"
    "host/assets/vendor/craft-launcher/catalog.json"
)
ICON_URL = "https://getartcraft.com/images/apps/{id}/icon.webp"
# Screenshots shown on each app's page in ArtCraft Launcher (1200x750 JPEGs).
# Licensing per picture: github.com/storytold/craft-launcher-assets/blob/v1/ATTRIBUTION.md
SHOT_URLS = (
    "https://raw.githubusercontent.com/storytold/craft-launcher-assets/v1/{id}/{key}.jpg",
    "https://getartcraft.com/launcher-screenshots/v1/{id}/{key}.jpg",
)

# "<id>-web-<version>.zip", e.g. vectorcraft-web-0.24.1.zip
WEB_ASSET_RE = re.compile(r"^(?P<id>[A-Za-z0-9._-]+?)-web-v?(?P<version>\d[\w.+-]*)\.zip$", re.I)

# Things in upstream web zips that should not be published.
CARGO_MARKERS = (".fingerprint", ".cargo-lock")
CARGO_LEFTOVERS = (".fingerprint", ".cargo-lock", ".cargo-build-lock", ".cargo-artifact-lock",
                   "build", "deps", "examples", "incremental")
HOST_SAMPLES = ("_headers", ".htaccess")
PRECOMPRESSED = (".gz", ".br")

TEXT_EXTS = {".html", ".htm", ".js", ".mjs", ".css", ".json", ".webmanifest"}
STAMP = ".artcraft-build.json"
SKIPPED: list[dict] = []   # repos with releases but no web build, for the end-of-build summary
# Bump when unpacking/patching changes, so cached apps are re-processed.
BUILDER_VERSION = 4


def log(msg: str) -> None:
    print(msg, flush=True)


# --------------------------------------------------------------------------- #
# HTTP
# --------------------------------------------------------------------------- #
def http_get(url: str, token: str | None = None, accept: str | None = None, timeout: int = 120,
             retries: int = 3) -> tuple[bytes, dict]:
    headers = {"User-Agent": "artcraft-pages-builder"}
    if accept:
        headers["Accept"] = accept
    # Only ever send the GitHub token to the GitHub API.
    if token and url.startswith(API):
        headers["Authorization"] = f"Bearer {token}"
        headers["X-GitHub-Api-Version"] = "2022-11-28"
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=timeout) as r:
                return r.read(), dict(r.headers)
        except urllib.error.HTTPError as e:
            if e.code in (403, 429) and e.headers.get("X-RateLimit-Remaining") == "0":
                wait = max(5, int(e.headers.get("X-RateLimit-Reset", time.time() + 60)) - int(time.time()))
                if wait > 900:
                    raise SystemExit("GitHub API rate limit hit; set GITHUB_TOKEN and retry.") from e
                log(f"  rate limited, waiting {wait}s")
                time.sleep(wait)
                continue
            if e.code >= 500 and attempt < retries - 1:
                time.sleep(2 ** attempt)
                continue
            raise
        except (urllib.error.URLError, TimeoutError):
            if attempt < retries - 1:
                time.sleep(2 ** attempt)
                continue
            raise
    raise RuntimeError(f"GET {url} failed")


def gh_json(url: str, token: str | None):
    body, headers = http_get(url, token, accept="application/vnd.github+json")
    m = re.search(r'<([^>]+)>;\s*rel="next"', headers.get("Link", ""))
    return json.loads(body), (m.group(1) if m else None)


def gh_paginate(url: str, token: str | None):
    while url:
        data, url = gh_json(url, token)
        yield from data


# --------------------------------------------------------------------------- #
# Catalogue
# --------------------------------------------------------------------------- #
def _hex(v) -> str:
    if isinstance(v, (list, tuple)) and len(v) == 3:
        return "#{:02x}{:02x}{:02x}".format(*(int(c) for c in v))
    return v if isinstance(v, str) else ""


def normalize_catalog_entry(e: dict, org: str) -> dict:
    """Map an official launcher-catalog.toml row (or the vendored JSON) to one shape."""
    repo = e.get("repository") or e.get("repo") or ""
    if repo and "/" not in repo:
        repo = f"{org}/{repo}"
    details = e.get("details") or {}
    return {
        "id": e.get("id", ""),
        "name": e.get("name", ""),
        "tagline": e.get("tagline", ""),
        "color": _hex(e.get("color")),
        "ink_light": _hex(e.get("ink_light")),
        "ink_dark": _hex(e.get("ink_dark")),
        "repository": repo,
        "former_ids": list(e.get("former_ids") or []),
        "website": e.get("website") or e.get("site") or "",
        "kind": e.get("kind") or "official",
        "publisher": e.get("publisher", ""),
        "shots": [s.get("key") for s in (details.get("shots") or e.get("shots") or [])
                  if isinstance(s, dict) and s.get("key")],
    }


def load_catalog(sources: list[str], org: str) -> list[dict]:
    """First catalogue that loads wins: TOML (official) or JSON (vendored copy)."""
    import tomllib
    for source in sources:
        if not source:
            continue
        try:
            if re.match(r"https?://", source):
                raw, _ = http_get(source, timeout=30, retries=2)
            else:
                raw = Path(source).read_bytes()
            doc = tomllib.loads(raw.decode("utf-8")) if source.endswith(".toml") else json.loads(raw)
            apps = [normalize_catalog_entry(e, org) for e in doc.get("apps", []) if isinstance(e, dict) and e.get("id")]
            if apps:
                log(f"Catalogue: {len(apps)} apps from {source}")
                return apps
        except Exception as e:  # metadata is a nice-to-have
            log(f"warning: could not load catalogue {source} ({e})")
    log("warning: no catalogue; using repo names and descriptions")
    return []


# --------------------------------------------------------------------------- #
# Model
# --------------------------------------------------------------------------- #
@dataclass
class App:
    id: str
    name: str
    tagline: str
    version: str
    tag: str
    published_at: str
    release_url: str
    repo: str
    repo_url: str
    website: str
    color: str
    ink_light: str
    ink_dark: str
    publisher: str
    official: bool
    order: int
    prerelease: bool
    asset_name: str
    asset_url: str
    asset_size: int
    asset_digest: str
    path: str = ""
    icon: str = ""
    isolate: bool = False                 # needs cross-origin isolation (SharedArrayBuffer)
    strip_scripts: tuple = ()             # remove <script src> tags whose URL contains these
    entry: str = ""                       # regex for the page to serve as index.html, if not index.html
    gzip_wasm: bool = True                # store big .wasm files gzipped (see gzip_wasm())
    shot_keys: tuple = ()                 # screenshot keys from the catalogue
    shot: str = ""                        # site path of the downloaded screenshot


def pretty_name(slug: str) -> str:
    out = []
    for p in re.split(r"[-_]+", slug):
        m = re.fullmatch(r"([a-z]+)craft", p, re.I)
        out.append(f"{m.group(1).capitalize()}Craft" if m else p.capitalize())
    return " ".join(out)


def color_for(name: str) -> str:
    hue = int(hashlib.sha1(name.encode()).hexdigest()[:4], 16) % 360
    # hsl -> hex so the page can treat every colour the same way
    import colorsys
    r, g, b = colorsys.hls_to_rgb(hue / 360, 0.55, 0.65)
    return "#{:02x}{:02x}{:02x}".format(int(r * 255), int(g * 255), int(b * 255))


def iter_releases(full_name: str, token: str | None, prereleases: bool, scan: int):
    """Releases newest-first, starting with GitHub's "latest" (newest stable)
    release. Repos that publish a nightly pre-release every day push their
    stable releases far down the list, so a fixed short window misses them."""
    seen = set()
    if not prereleases:
        try:
            latest, _ = gh_json(f"{API}/repos/{full_name}/releases/latest", token)
            seen.add(latest.get("id"))
            yield latest
        except urllib.error.HTTPError as e:
            if e.code != 404:  # 404 = no stable release yet
                raise
    url, count = f"{API}/repos/{full_name}/releases?per_page=30", 0
    while url and count < scan:
        page, url = gh_json(url, token)
        for rel in page:
            count += 1
            if rel.get("id") not in seen:
                yield rel
            if count >= scan:
                break


def find_web_release(full_name: str, repo: dict, catalog: dict, token: str | None,
                     prereleases: bool, scan: int) -> App | None:
    seen = 0
    try:
        for rel in iter_releases(full_name, token, prereleases, scan):
            seen += 1
            if rel.get("draft") or (rel.get("prerelease") and not prereleases):
                continue
            app = web_app_from_release(rel, full_name, repo, catalog)
            if app:
                return app
    except urllib.error.HTTPError as e:
        log(f"  ! {full_name}: could not list releases ({e.code})")
        SKIPPED.append({"repo": full_name, "reason": f"GitHub API error {e.code} listing releases"})
        return None
    if seen:
        kind = "release" if prereleases else "stable release"
        SKIPPED.append({"repo": full_name, "reason": f"no <id>-web-<version>.zip in the latest {kind} "
                                                     f"or the {min(seen, scan)} most recent releases"})
    return None


def web_app_from_release(rel: dict, full_name: str, repo: dict, catalog: dict) -> App | None:
    for asset in rel.get("assets", []):
        m = WEB_ASSET_RE.match(asset["name"])
        if not m:
            continue
        asset_id = m.group("id").lower()
        entry = catalog.get(asset_id) or catalog.get(repo["name"].lower()) or {}
        app_id = entry.get("id", asset_id)
        name = entry.get("name") or pretty_name(app_id)
        color = entry.get("color") or color_for(name)
        return App(
            id=app_id,
            name=name,
            tagline=entry.get("tagline") or (repo.get("description") or "").strip(),
            version=m.group("version"),
            tag=rel["tag_name"],
            published_at=rel.get("published_at") or "",
            release_url=rel["html_url"],
            repo=full_name,
            repo_url=repo["html_url"],
            website=entry.get("website") or "",
            color=color,
            ink_light=entry.get("ink_light") or color,
            ink_dark=entry.get("ink_dark") or color,
            publisher=entry.get("publisher") or "",
            official=entry.get("kind", "official") == "official",
            order=entry.get("_order", 10_000),
            prerelease=bool(rel.get("prerelease")),
            asset_name=asset["name"],
            asset_url=asset["url"],
            asset_size=asset.get("size") or 0,
            asset_digest=asset.get("digest") or "",
            shot_keys=tuple(entry.get("shots") or ()),
        )
    return None


# --------------------------------------------------------------------------- #
# Unpacking
# --------------------------------------------------------------------------- #
def _check_member(dest: Path, name: str) -> Path:
    name = name.replace("\\", "/")
    if name.startswith("/") or ".." in PurePosixPath(name).parts:
        raise ValueError(f"unsafe path in archive: {name}")
    target = (dest / name).resolve()
    if target != dest and dest not in target.parents:
        raise ValueError(f"unsafe path in archive: {name}")
    return target


def safe_extract(data: bytes, dest: Path, name: str = ".zip") -> None:
    """Extract a .zip or .tar(.gz/.xz/.bz2) archive, refusing paths that escape
    `dest` and skipping links and special files."""
    dest = dest.resolve()
    if re.search(r"\.(tar(\.(gz|xz|bz2))?|tgz)$", name, re.I):
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:*") as tf:
            for m in tf.getmembers():
                if not (m.isfile() or m.isdir()):
                    continue
                target = _check_member(dest, m.name)
                if m.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with tf.extractfile(m) as src, open(target, "wb") as out:
                    shutil.copyfileobj(src, out)
        return
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        for info in zf.infolist():
            name = info.filename.replace("\\", "/")
            if name.startswith("/") or ".." in PurePosixPath(name).parts:
                raise ValueError(f"unsafe path in zip: {info.filename}")
            if (info.external_attr >> 16) & 0o170000 == 0o120000:  # symlink
                continue
            target = (dest / name).resolve()
            if target != dest and dest not in target.parents:
                raise ValueError(f"unsafe path in zip: {info.filename}")
            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out)


def use_entry_page(app_dir: Path, pattern: str) -> None:
    """Serve the page matching `pattern` (e.g. CyberChef_v11.5.0.html) as index.html."""
    rx = re.compile(pattern, re.I)
    hits = sorted((p for p in app_dir.rglob("*") if p.is_file() and rx.search(p.name)),
                  key=lambda p: len(p.relative_to(app_dir).parts))
    if not hits:
        raise FileNotFoundError(f"no file matching {pattern!r} to use as index.html")
    hits[0].replace(hits[0].with_name("index.html"))


def hoist_app_root(app_dir: Path) -> None:
    """Upstream zips hold one top-level folder; move the folder holding the
    shallowest index.html up so the app lives directly in app_dir."""
    found = sorted(app_dir.rglob("index.html"), key=lambda p: len(p.relative_to(app_dir).parts))
    found = [p for p in found if not any(part in CARGO_LEFTOVERS for part in p.relative_to(app_dir).parts)]
    if not found:
        raise FileNotFoundError("no index.html in web zip")
    root = found[0].parent
    if root == app_dir:
        return
    tmp = app_dir.with_name(app_dir.name + ".__tmp")
    if tmp.exists():
        shutil.rmtree(tmp)
    shutil.move(str(root), str(tmp))
    shutil.rmtree(app_dir)
    tmp.rename(app_dir)


def prune(app_dir: Path) -> int:
    doomed = [app_dir / n for n in HOST_SAMPLES]
    if any((app_dir / m).exists() for m in CARGO_MARKERS):
        doomed += [app_dir / n for n in CARGO_LEFTOVERS]
    doomed += [p for p in app_dir.rglob("*") if p.is_file() and p.suffix in PRECOMPRESSED
               and p.with_suffix("").exists()]
    n = 0
    for p in doomed:
        if p.is_dir() and not p.is_symlink():
            shutil.rmtree(p); n += 1
        elif p.exists() or p.is_symlink():
            p.unlink(); n += 1
    return n


def set_title(text: str, title: str) -> str:
    esc = html.escape(title, quote=False)
    new, n = re.subn(r"<title\b[^>]*>.*?</title\s*>", f"<title>{esc}</title>", text, count=1, flags=re.I | re.S)
    if n:
        return new
    new, n = re.subn(r"(<head\b[^>]*>)", rf"\1\n    <title>{esc}</title>", text, count=1, flags=re.I)
    return new if n else f"<title>{esc}</title>\n{text}"


def set_framework_title(app_dir: Path, old: str, new: str) -> None:
    """Next.js sets document.title again after load from its RSC payload
    (inline in index.html and in the root *.txt files), so change it there too."""
    jold, jnew = json.dumps(old), json.dumps(new)
    pairs = [(f'"title","0",{{"children":{jold}}}', f'"title","0",{{"children":{jnew}}}')]
    pairs.append(tuple(json.dumps(a)[1:-1] for a in pairs[0]))  # escaped form inside <script> strings
    for f in [app_dir / "index.html", *app_dir.glob("*.txt")]:
        text = f.read_text(encoding="utf-8", errors="surrogateescape")
        new_text = text
        for a, b in pairs:
            new_text = new_text.replace(a, b)
        if new_text != text:
            f.write_text(new_text, encoding="utf-8", errors="surrogateescape")


def relativize_root_paths(app_dir: Path) -> int:
    """Rewrite "/name" -> "./name" for the app's top-level entries. Current
    ArtCraft builds already use relative URLs; this is for builds that don't."""
    entries = sorted((p.name for p in app_dir.iterdir()), key=len, reverse=True)
    if not entries:
        return 0
    pattern = re.compile(r"""(?P<q>["'`(])/(?P<n>(?:%s)(?=[/"'`?#)]))""" % "|".join(map(re.escape, entries)))
    changed = 0
    for f in app_dir.iterdir():
        if f.is_file() and f.suffix.lower() in TEXT_EXTS:
            text = f.read_text(encoding="utf-8", errors="surrogateescape")
            new, n = pattern.subn(r"\g<q>./\g<n>", text)
            if n:
                f.write_text(new, encoding="utf-8", errors="surrogateescape")
                changed += n
    return changed


# Relative module references: `import … from "./x.js"`, `import("./x.js")`,
# `export … from "./x.js"`, and <script src> / <link rel=modulepreload|preload href> in HTML.
JS_REF_RE = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.\.?/[^"'?#]+)""")
HTML_REF_RE = re.compile(r"""<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["'](\.\.?/[^"'?#]+)""", re.I)


def missing_refs(app_dir: Path):
    """Yield (referring file, referenced path) for relative module references
    that point at a file that doesn't exist."""
    root = app_dir.resolve()
    for f in app_dir.rglob("*"):
        if not f.is_file() or f.suffix.lower() not in (".js", ".mjs", ".html", ".htm"):
            continue
        if f.stat().st_size > 20_000_000:
            continue
        text = f.read_text(encoding="utf-8", errors="replace")
        rx = HTML_REF_RE if f.suffix.lower() in (".html", ".htm") else JS_REF_RE
        for spec in set(rx.findall(text)):
            target = (f.parent / spec).resolve()
            if (target == root or root in target.parents) and not target.exists():
                yield f, spec, target


def repair_relative_imports(app_dir: Path) -> list[str]:
    """Work around upstream packaging slips where a module in a subfolder
    imports "./x" but x only ships at the app root (PhotoCraft 0.23.1:
    app/photocraft-web.js -> ./snippets/…, shipped as /snippets/…).
    Copies the root-level file to where the import expects it."""
    root = app_dir.resolve()
    fixed: list[str] = []
    for _ in range(5):  # copied files may import further files
        changed = False
        for f, spec, target in list(missing_refs(app_dir)):
            rel = PurePosixPath(spec)
            parts = [p for p in rel.parts if p not in (".", "..")]
            source = root.joinpath(*parts)
            if source.is_file() and not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target)
                fixed.append(target.relative_to(root).as_posix())
                changed = True
        if not changed:
            break
    return fixed


# --------------------------------------------------------------------------- #
# Cross-origin isolation on GitHub Pages
# --------------------------------------------------------------------------- #
# Apps that use WebAssembly threads need SharedArrayBuffer, which browsers only
# allow when the page is served with COOP/COEP headers. GitHub Pages can't set
# headers, so a service worker scoped to the app's folder adds them to every
# response. The app's own module scripts are held back until the page is
# isolated, so the app never starts (and downloads its wasm) only to reload.

COI_SW = """\
// Adds the cross-origin isolation headers GitHub Pages can't send.
const COEP = new URL(self.location).searchParams.get("coep") || "require-corp";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  e.respondWith((async () => {
    const r = COEP === "credentialless" && req.mode === "no-cors"
      ? new Request(req, { credentials: "omit" }) : req;
    const res = await fetch(r);
    if (res.status === 0) return res;  // opaque: headers can't be changed
    const h = new Headers(res.headers);
    h.set("Cross-Origin-Embedder-Policy", COEP);
    h.set("Cross-Origin-Opener-Policy", "same-origin");
    if (!h.has("Cross-Origin-Resource-Policy")) h.set("Cross-Origin-Resource-Policy", "cross-origin");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  })());
});
"""

COI_LOADER = """<script data-coi-loader>
(() => {
  // Start the scripts held back below (type="text/coi-deferred").
  const start = () => document.querySelectorAll('script[type="text/coi-deferred"]').forEach((old) => {
    const s = document.createElement("script");
    for (const a of old.attributes) if (a.name !== "type") s.setAttribute(a.name, a.value);
    s.type = old.dataset.coiType || "module";
    s.removeAttribute("data-coi-type");
    s.text = old.text;
    old.replaceWith(s);
  });
  const go = () => document.readyState === "loading" ? addEventListener("DOMContentLoaded", start) : start();
  const KEY = "coi-reloaded";
  let tried = false;
  try { tried = sessionStorage.getItem(KEY) === "1"; } catch {}
  if (window.crossOriginIsolated || !window.isSecureContext || !navigator.serviceWorker || tried) {
    try { sessionStorage.removeItem(KEY); } catch {}
    if (!window.crossOriginIsolated) console.warn("Not cross-origin isolated; threads (SharedArrayBuffer) unavailable.");
    return go();
  }
  const coep = window.chrome ? "credentialless" : "require-corp";
  const reload = () => { try { sessionStorage.setItem(KEY, "1"); } catch {} location.reload(); };
  navigator.serviceWorker.register("./coi-sw.js?coep=" + coep).then(() => {
    if (navigator.serviceWorker.controller) reload();
    else navigator.serviceWorker.addEventListener("controllerchange", reload, { once: true });
  }, (err) => { console.error("coi service worker failed:", err); go(); });
})();
</script>"""


def add_isolation_shim(app_dir: Path) -> None:
    (app_dir / "coi-sw.js").write_text(COI_SW, encoding="utf-8")
    index = app_dir / "index.html"
    text = index.read_text(encoding="utf-8", errors="surrogateescape")
    if "data-coi-loader" in text:
        return

    def hold(m: re.Match) -> str:
        tag = m.group(0)
        tm = re.search(r'\btype\s*=\s*["\']([^"\']*)["\']', tag, re.I)
        kind = (tm.group(1) if tm else "").lower()
        if kind not in ("", "module", "text/javascript", "application/javascript"):
            return tag  # JSON, templates, etc.
        if kind in ("", "text/javascript", "application/javascript") and not re.search(r"\bsrc\s*=", tag, re.I):
            return tag  # small classic inline scripts (config, analytics stubs) can run as-is
        new_type = f'type="text/coi-deferred" data-coi-type="{kind or "text/javascript"}"'
        return re.sub(r'\btype\s*=\s*["\'][^"\']*["\']', new_type, tag, count=1, flags=re.I) if tm \
            else tag.replace("<script", f"<script {new_type}", 1)

    text = re.sub(r"<script\b[^>]*>", hold, text, flags=re.I)
    # The loader must run before everything else in <head>.
    text, n = re.subn(r"(<head\b[^>]*>)", lambda m: m.group(1) + "\n" + COI_LOADER, text, count=1, flags=re.I)
    if not n:
        text = COI_LOADER + "\n" + text
    index.write_text(text, encoding="utf-8", errors="surrogateescape")


def strip_scripts(app_dir: Path, needles) -> int:
    """Remove <script src=…> tags (and their inline stubs) whose URL contains a needle."""
    index = app_dir / "index.html"
    text = index.read_text(encoding="utf-8", errors="surrogateescape")
    count = 0
    for needle in needles:
        pat = re.compile(r"<script\b[^>]*\bsrc\s*=\s*[\"'][^\"']*%s[^\"']*[\"'][^>]*>\s*</script>\s*" % re.escape(needle), re.I)
        text, n = pat.subn("", text)
        count += n
    index.write_text(text, encoding="utf-8", errors="surrogateescape")
    return count


# --------------------------------------------------------------------------- #
# Extra (non-ArtCraft) apps from extra-apps.json
# --------------------------------------------------------------------------- #
def natural_key(s: str):
    """Sort key for names like blender8 < blender8-1 < blender10 (extension ignored)."""
    s = re.sub(r"\.(tar\.(gz|xz|bz2)|tgz|zip)$", "", s, flags=re.I)
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]


# --- Gzipped WebAssembly -----------------------------------------------------
# GitHub Pages counts a site's files as stored, and the apps are mostly .wasm,
# which gzip shrinks to about a third. So big .wasm files are stored as
# "<name>.wasm.gz", and a small script in each page (and in each worker script
# that loads one) makes fetch() of "<name>.wasm" get the .gz and inflate it
# with the browser's DecompressionStream, handing the app an ordinary
# application/wasm response. PhotoCraft's own release does the same with its
# app. Needs Chrome/Edge 80+, Firefox 113+ or Safari 16.4+.

GZ_MIN_BYTES = 1 << 20          # leave small .wasm files alone
GZ_SHIM = """/* ArtCraft Pages: big .wasm files are stored gzipped (name.wasm.gz); this inflates them. */
(function(){var g=typeof self!=="undefined"?self:globalThis,f=g.fetch;if(!f||f.__gzWasm)return;
var L=__FILES__,K=Object.keys(L);function B(){return g.document&&g.document.baseURI||g.location&&g.location.href}
function hit(u){try{var p=new URL(u,B()).pathname;for(var i=0;i<K.length;i++)
if(p.slice(-K[i].length-1)==="/"+K[i])return K[i]}catch(e){}return null}
function inflate(r,n){if(!r.ok||!r.body)return r;var rd=r.body.getReader();return rd.read().then(function(a){
var h=a.value||new Uint8Array(0),b=new ReadableStream({start:function(c){if(h.length)c.enqueue(h);if(a.done)c.close()},
pull:function(c){return rd.read().then(function(x){x.done?c.close():c.enqueue(x.value)})},cancel:function(w){return rd.cancel(w)}});
if(h[0]===31&&h[1]===139){if(typeof DecompressionStream==="undefined")throw new Error("This browser can't unpack "+
"compressed WebAssembly (needs Chrome/Edge 80+, Firefox 113+ or Safari 16.4+).");b=b.pipeThrough(new DecompressionStream("gzip"))}
return new Response(b,{status:200,statusText:"OK",headers:{"Content-Type":"application/wasm","Content-Length":String(n)}})})}
function gzf(input,init){var req=typeof Request!=="undefined"&&input instanceof Request,u=req?input.url:String(input),k=hit(u);
if(!k)return f.apply(this,arguments);var x=new URL(u,B());x.pathname+=".gz";
var o=req?{credentials:input.credentials,signal:input.signal,cache:input.cache}:{};for(var j in init||{})o[j]=init[j];delete o.integrity;
return f.call(g,x.href,o).then(function(r){return inflate(r,L[k])})}
gzf.__gzWasm=1;g.fetch=gzf})();
"""
SW_RE = re.compile(r"""addEventListener\(\s*["']fetch["']|\bonfetch\s*=""")
SRI_TAG_RE = re.compile(r"""<(?:script|link)\b[^>]*>""", re.I)
SHA_ENTRY_RE = re.compile(r"""(\{\s*"file"\s*:\s*")([^"]+)("\s*,\s*"sha256"\s*:\s*")([0-9a-f]{64})(")""")


def _read(p: Path) -> str:
    return p.read_text(encoding="utf-8", errors="surrogateescape")


def _write(p: Path, text: str) -> None:
    p.write_text(text, encoding="utf-8", errors="surrogateescape")


def _prepend_js(text: str, code: str) -> str:
    """Put code at the top of a script, after any "use strict" prologue (so it stays strict)."""
    m = re.match(r"""(\s*(?:(?://[^\n]*\n|/\*.*?\*/)\s*)*)(["']use strict["'];?[^\n]*\n)?""", text, re.S)
    at = m.end() if m and m.group(2) else 0
    return text[:at] + code.replace("\n", "") + "\n" + text[at:]


def gzip_wasm(app_dir: Path) -> tuple[int, int, int]:
    """Store big .wasm files as .wasm.gz and make the app inflate them. Returns (files, before, after)."""
    files: dict[str, int] = {}
    before = after = 0
    for p in sorted(app_dir.rglob("*.wasm")):
        size = p.stat().st_size
        if size < GZ_MIN_BYTES:
            continue
        packed = gzip.compress(p.read_bytes(), 9, mtime=0)
        if len(packed) > 0.9 * size:
            continue
        p.with_name(p.name + ".gz").write_bytes(packed)
        p.unlink()
        files[p.relative_to(app_dir).as_posix()] = size
        before += size
        after += len(packed)
    if not files:
        return 0, 0, 0

    shim = GZ_SHIM.replace("__FILES__", json.dumps(files, separators=(",", ":")))
    names = sorted({PurePosixPath(r).name for r in files}, key=len, reverse=True)
    name_alt = "|".join(re.escape(n) for n in names)
    quoted = re.compile(rf"""(?<=[/"'`])({name_alt})(?=["'`?#])""")
    preload = re.compile(rf"""<link\b[^>]*?\bhref\s*=\s*["'][^"']*?(?:{name_alt})["'][^>]*>""", re.I)

    def fix_preload(m: re.Match) -> str:
        tag = re.sub(r"""\s(?:integrity|type)\s*=\s*(?:"[^"]*"|'[^']*')""", "", m.group(0))
        return quoted.sub(lambda q: q.group(1) + ".gz", tag)

    for f in sorted(app_dir.rglob("*")):
        ext = f.suffix.lower()
        if not f.is_file() or ext not in (".html", ".htm", ".js", ".mjs", ".json"):
            continue
        text = _read(f)
        if ext in (".html", ".htm"):
            if "data-gz-wasm" in text:
                continue
            text = preload.sub(fix_preload, text)
            tag = f"<script data-gz-wasm>{shim}</script>"
            text, n = re.subn(r"(<head\b[^>]*>)", lambda m: m.group(1) + tag, text, count=1, flags=re.I)
            _write(f, text if n else tag + text)
        elif not any(n in text for n in names):
            continue
        elif ext == ".json" or SW_RE.search(text):
            # Service workers and their file lists fetch and keep the .gz itself.
            _write(f, quoted.sub(lambda q: q.group(1) + ".gz", text))
        elif "__gzWasm" not in text:
            _write(f, _prepend_js(text, shim))   # a loader or worker that fetches the wasm
    return len(files), before, after


def fix_integrity(app_dir: Path) -> int:
    """Recompute Subresource Integrity hashes of local files whose contents we changed."""
    changed = 0
    for page in list(app_dir.rglob("*.html")) + list(app_dir.rglob("*.htm")):
        text = _read(page)
        if "integrity" not in text:
            continue

        def fix(m: re.Match) -> str:
            nonlocal changed
            tag = m.group(0)
            ref = re.search(r"""\b(?:src|href)\s*=\s*["']([^"']+)["']""", tag)
            sri = re.search(r"""\bintegrity\s*=\s*["'](sha256|sha384|sha512)-([^"'\s]+)["']""", tag)
            if not ref or not sri or re.match(r"^[a-z][\w+.-]*:|^//", ref.group(1), re.I):
                return tag
            target = (page.parent / urllib.parse.unquote(re.split(r"[?#]", ref.group(1))[0])).resolve()
            if not target.is_file() or app_dir.resolve() not in target.parents:
                return tag
            digest = base64.b64encode(hashlib.new(sri.group(1), target.read_bytes()).digest()).decode()
            if digest == sri.group(2):
                return tag
            changed += 1
            return tag[:sri.start(2)] + digest + tag[sri.end(2):]

        new = SRI_TAG_RE.sub(fix, text)
        if new != text:
            _write(page, new)
    return changed


def fix_sha_manifests(app_dir: Path) -> int:
    """Update {"file": ..., "sha256": ...} lists (an app's own offline service worker checks them)."""
    changed = 0
    for f in sorted(app_dir.rglob("*")):
        if not f.is_file() or f.suffix.lower() not in (".js", ".json") or f.stat().st_size > 5_000_000:
            continue
        text = _read(f)
        if '"sha256"' not in text:
            continue

        def fix(m: re.Match) -> str:
            nonlocal changed
            target = app_dir / m.group(2)
            if not target.is_file():
                return m.group(0)
            digest = hashlib.sha256(target.read_bytes()).hexdigest()
            if digest == m.group(4):
                return m.group(0)
            changed += 1
            return m.group(1) + m.group(2) + m.group(3) + digest + m.group(5)

        new = SHA_ENTRY_RE.sub(fix, text)
        if new != text:
            _write(f, new)
    return changed


def find_extra_release(spec: dict, token: str | None, prereleases: bool, scan: int) -> App | None:
    full = spec["repo"]
    repo, _ = gh_json(f"{API}/repos/{full}", token)
    patterns = [re.compile(p, re.I) for p in spec.get("asset_patterns") or [spec["asset_pattern"]]]
    allow_pre = spec.get("prereleases", prereleases)
    for rel in iter_releases(full, token, allow_pre, scan):  # newest first
        if rel.get("draft") or (rel.get("prerelease") and not allow_pre):
            continue
        for pat in patterns:  # patterns in order of preference
            hits = [(a, pat.match(a["name"])) for a in rel.get("assets", [])]
            hits = [(a, m) for a, m in hits if m]
            if not hits:
                continue
            asset, m = max(hits, key=lambda h: natural_key(h[0]["name"]))
            version = (m.groupdict().get("version") or rel["tag_name"]).lstrip("vV")
            name = spec.get("name") or pretty_name(spec["id"])
            color = spec.get("color") or color_for(name)
            return App(
                id=spec["id"], name=name,
                tagline=spec.get("tagline") or (repo.get("description") or "").strip(),
                version=version, tag=rel["tag_name"], published_at=rel.get("published_at") or "",
                release_url=rel["html_url"], repo=repo["full_name"], repo_url=repo["html_url"],
                website=spec.get("website", ""), color=color,
                ink_light=spec.get("ink_light", color), ink_dark=spec.get("ink_dark", color),
                publisher=spec.get("publisher", repo["owner"]["login"]), official=False,
                order=spec.get("order", 20_000), prerelease=bool(rel.get("prerelease")),
                asset_name=asset["name"], asset_url=asset["url"], asset_size=asset.get("size") or 0,
                asset_digest=asset.get("digest") or "",
                isolate=bool(spec.get("cross_origin_isolation")),
                strip_scripts=tuple(spec.get("strip_scripts") or ()),
                entry=spec.get("entry_html", ""),
                gzip_wasm=spec.get("gzip_wasm", True) is not False,
            )
    return None


def local_app(spec: dict) -> App | None:
    """An app built earlier in the workflow (e.g. by build_studio.sh)
    into spec["path"], described by the .source.json written next to it."""
    src = Path(spec["path"])
    if not src.is_absolute():
        src = ROOT / src
    meta_file = src / ".source.json"
    if not (src / "index.html").is_file() or not meta_file.is_file():
        log(f"  ! {spec['id']}: no build in {spec['path']} (did its build step run?), skipping")
        return None
    meta = json.loads(meta_file.read_text())
    base = meta.get("base_path", "")
    if base and not base.rstrip("/").endswith("/" + spec["id"]):
        log(f"  ! warning: {spec['id']} was built for {base}, but will be served from …/{spec['id']}/")
    repo = meta.get("repo") or spec["repo"]
    commit = meta.get("commit", "")
    name = spec.get("name") or pretty_name(spec["id"])
    color = spec.get("color") or color_for(name)
    return App(
        id=spec["id"], name=name, tagline=spec.get("tagline", ""),
        version=meta.get("version") or commit[:7], tag=commit[:7], published_at=meta.get("date", ""),
        release_url=f"https://github.com/{repo}/commit/{commit}" if commit else f"https://github.com/{repo}",
        repo=repo, repo_url=f"https://github.com/{repo}", website=spec.get("website", ""), color=color,
        ink_light=spec.get("ink_light", color), ink_dark=spec.get("ink_dark", color),
        publisher=spec.get("publisher", repo.split("/")[0]), official=False,
        order=spec.get("order", 20_000), prerelease=False,
        asset_name=f"{repo}@{commit}+build.{meta.get('build', '')}", asset_url=f"local:{src}", asset_size=0, asset_digest="",
        isolate=bool(spec.get("cross_origin_isolation")),
        strip_scripts=tuple(spec.get("strip_scripts") or ()),
        gzip_wasm=spec.get("gzip_wasm", True) is not False,
    )


def favicon_of(app_dir: Path) -> str | None:
    text = (app_dir / "index.html").read_text(encoding="utf-8", errors="replace")
    for tag in re.findall(r"<link\b[^>]*>", text, re.I):
        if re.search(r'rel\s*=\s*["\']?[^"\'>]*icon', tag, re.I):
            m = re.search(r'href\s*=\s*(?:"([^"]+)"|\'([^\']+)\'|([^\s>]+))', tag, re.I)
            m = m and re.match(r"(.*)", next(g for g in m.groups() if g))
            if m and not re.match(r"(https?:|data:)", m.group(1)):
                parts = re.split(r"[?#]", m.group(1))[0].split("/")
                # "./x", "/x" or "/<base path>/<app>/x": take the longest suffix that exists
                for i in range(len(parts)):
                    rel = "/".join(p for p in parts[i:] if p not in ("", "."))
                    if rel and (app_dir / rel).is_file():
                        return rel
    return None


def install_app(app: App, out: Path, token: str | None, fix_paths: bool, gz: bool = True) -> None:
    app_dir = out / app.id
    stamp = app_dir / STAMP
    app.path = f"{app.id}/"
    if stamp.is_file():
        try:
            prev = json.loads(stamp.read_text())
            if prev.get("asset_name") == app.asset_name and prev.get("builder") == BUILDER_VERSION \
                    and prev.get("gz", True) == (gz and app.gzip_wasm):
                log(f"  = up to date, skipping download")
                return
        except json.JSONDecodeError:
            pass

    if app_dir.exists():
        shutil.rmtree(app_dir)
    if app.asset_url.startswith("local:"):
        log(f"  ⧉ copying {app.asset_url[6:]}")
        shutil.copytree(app.asset_url[6:], app_dir, ignore=shutil.ignore_patterns(".source.json"))
    else:
        log(f"  ↓ {app.asset_name} ({app.asset_size / 1_048_576:.1f} MB)")
        data, _ = http_get(app.asset_url, token, accept="application/octet-stream", timeout=900)
        if app.asset_digest.startswith("sha256:"):
            got = hashlib.sha256(data).hexdigest()
            if got != app.asset_digest.split(":", 1)[1]:
                raise ValueError(f"SHA-256 mismatch for {app.asset_name}")
        app_dir.mkdir(parents=True)
        safe_extract(data, app_dir, app.asset_name)
    if app.entry:
        use_entry_page(app_dir, app.entry)
    hoist_app_root(app_dir)
    pruned = prune(app_dir)
    if pruned:
        log(f"    pruned {pruned} unneeded file(s)/folder(s)")

    index = app_dir / "index.html"
    text = index.read_text(encoding="utf-8", errors="surrogateescape")
    m = re.search(r"<title\b[^>]*>(.*?)</title\s*>", text, re.I | re.S)
    old_title = html.unescape(m.group(1)).strip() if m else ""
    index.write_text(set_title(text, f"{app.name} {app.version}"), encoding="utf-8", errors="surrogateescape")
    if old_title:
        set_framework_title(app_dir, old_title, f"{app.name} {app.version}")
    if fix_paths and (n := relativize_root_paths(app_dir)):
        log(f"    rewrote {n} root-absolute path(s)")
    if app.strip_scripts and (n := strip_scripts(app_dir, app.strip_scripts)):
        log(f"    removed {n} third-party script tag(s)")
    if app.isolate:
        add_isolation_shim(app_dir)
        log("    added cross-origin isolation service worker")
    for path in repair_relative_imports(app_dir):
        log(f"    repaired missing module: {path}")
    for f, spec, _ in missing_refs(app_dir):
        log(f"    warning: {f.relative_to(app_dir).as_posix()} references missing {spec}")
    if gz and app.gzip_wasm:
        n, before, after = gzip_wasm(app_dir)
        if n:
            log(f"    gzipped {n} .wasm file(s): {before / 1e6:.1f} MB -> {after / 1e6:.1f} MB")
    if n := fix_integrity(app_dir):
        log(f"    updated {n} integrity hash(es)")
    stamp.write_text(json.dumps({"asset_name": app.asset_name, "builder": BUILDER_VERSION,
                                 "gz": gz and app.gzip_wasm}))


def fetch_shot(app: App, out: Path, refresh: bool) -> None:
    """Download the app's first launcher screenshot into assets/shots/."""
    if not app.shot_keys:
        return
    key = app.shot_keys[0]
    shots = out / "assets" / "shots"
    shots.mkdir(parents=True, exist_ok=True)
    target = shots / f"{app.id}-{re.sub(r'[^a-z0-9-]', '', key.lower())}.jpg"
    if target.is_file() and not refresh:
        app.shot = f"assets/shots/{target.name}"
        return
    for tmpl in SHOT_URLS:
        try:
            data, _ = http_get(tmpl.format(id=app.id, key=key), timeout=30, retries=2)
        except Exception:
            continue
        if data[:3] == b"\xff\xd8\xff" and len(data) <= 2 << 20:  # a JPEG, within the launcher's own cap
            for old in shots.glob(f"{app.id}-*.jpg"):
                old.unlink()
            target.write_bytes(data)
            app.shot = f"assets/shots/{target.name}"
            return


def fetch_icon(app: App, out: Path, refresh: bool) -> None:
    icons = out / "assets" / "icons"
    icons.mkdir(parents=True, exist_ok=True)
    target = icons / f"{app.id}.webp"
    if target.is_file() and not refresh:
        app.icon = f"assets/icons/{target.name}"
        return
    if app.official:
        try:
            data, headers = http_get(ICON_URL.format(id=app.id), timeout=30, retries=2)
            if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
                target.write_bytes(data)
                app.icon = f"assets/icons/{target.name}"
                return
        except Exception:
            pass
    fav = favicon_of(out / app.id)
    if fav:
        app.icon = f"{app.id}/{fav}"


# --------------------------------------------------------------------------- #
# Launcher page
# --------------------------------------------------------------------------- #
PAGE = r"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#1e2327">
  <title>__TITLE__</title>
  <meta name="description" content="Web builds of the ArtCraft apps, running entirely in your browser.">
  <link rel="preload" href="assets/fonts/archivo-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="manifest" href="manifest.webmanifest">
  <link rel="icon" href="assets/pwa/icon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="assets/pwa/apple-touch-icon.png">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="ArtCraft">
  <script>try{const t=localStorage.getItem("theme");if(t&&t!=="system")document.documentElement.dataset.theme=t}catch(e){}</script>
  <style>
@font-face{font-family:Archivo;src:url("assets/fonts/archivo-latin.woff2") format("woff2");font-weight:100 900;font-stretch:62% 125%;font-display:swap}
@font-face{font-family:"Geist Mono";src:url("assets/fonts/geist-mono-latin.woff2") format("woff2");font-weight:100 900;font-display:swap}
:root{--bg:#f2f1ee;--panel:#fbfbf9;--sunken:#e9e8e4;--ink:#101014;--muted:#656562;--faint:#797975;--line:#cfcec9;
  --sans:Archivo,system-ui,sans-serif;--mono:"Geist Mono",ui-monospace,"DejaVu Sans Mono",monospace;color-scheme:light}
:root[data-theme=dark]{--bg:#111214;--panel:#17181b;--sunken:#08090a;--ink:#f4f3f0;--muted:#a4a5a3;--faint:#959694;--line:#343538;color-scheme:dark}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#111214;--panel:#17181b;--sunken:#08090a;--ink:#f4f3f0;--muted:#a4a5a3;--faint:#959694;--line:#343538;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:400 14px/1.5 var(--sans);-webkit-font-smoothing:antialiased}
a{color:inherit}a:hover{text-decoration:underline}
button,input,select{font:inherit;color:inherit;border:1px solid var(--line);background:transparent;border-radius:0}
button,select{cursor:pointer}
:focus-visible{outline:2px solid var(--ink);outline-offset:4px}
[hidden]{display:none!important}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.hud{font-family:var(--mono);font-size:11px;letter-spacing:.12em;text-transform:uppercase}
.faint{color:var(--faint)}
.wrap{width:100%;max-width:1480px;margin:auto;padding:0 28px}
.topbar{display:flex;align-items:center;min-height:58px;border-bottom:1px solid var(--line);padding:0 20px;gap:20px}
.brand{display:flex;align-items:center;gap:10px;text-decoration:none!important;font-size:22px;font-weight:700;letter-spacing:-.03em;white-space:nowrap;padding-right:20px;border-right:1px solid var(--line);min-height:58px}
.suite{color:var(--muted);white-space:nowrap}
.topbar-end{display:flex;align-items:center;gap:16px;margin-left:auto}
.segments{display:flex;border-left:1px solid var(--line);padding-left:12px}
.segments button{border:0;padding:5px 8px;font-family:var(--mono);font-size:11px;letter-spacing:.12em;text-transform:uppercase}
.segments button[aria-pressed=true]{background:var(--ink);color:var(--bg)}
.install{padding:6px 10px;border:1px solid var(--ink);background:var(--ink);color:var(--bg)}
.install:hover{opacity:.85}
.offline{position:absolute;top:12px;right:12px;z-index:2;font:500 10px var(--mono);letter-spacing:.08em;text-transform:uppercase;
  padding:3px 7px;border-radius:99px;background:rgba(8,9,10,.72);color:#fff;backdrop-filter:blur(4px)}
.offline::before{content:"● ";color:#5fd38d}
#theme{padding:7px;font-size:12px;max-width:142px;background:var(--bg)}
.toolbar{display:flex;align-items:center;gap:16px;flex-wrap:wrap;padding:20px 0 8px}
.search-sort{display:flex;gap:10px;align-items:center;margin-left:auto;flex-wrap:wrap}
.search-sort label{display:flex;align-items:center;gap:8px}
#sort{padding:8px 10px;background:var(--bg)}
#search{padding:8px 12px;width:210px;background:var(--sunken)}
#apps{margin:18px 0 30px}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px}
/* lineup tiles: picture on top, lift + app-coloured edge and glow on hover */
.tile{--app:#808080;position:relative;display:flex;flex-direction:column;min-width:0;background:var(--panel);
  border:1px solid var(--line);border-radius:14px;overflow:hidden;isolation:isolate}
.tile-link{position:absolute;inset:0;z-index:1;border-radius:inherit}
.tile-link:focus-visible{outline:2px solid var(--app-ink);outline-offset:-2px}
.media{position:relative;aspect-ratio:8/5;overflow:hidden;border-bottom:1px solid var(--line);
  background:radial-gradient(120% 90% at 20% 10%,color-mix(in srgb,var(--app) 70%,#fff 30%),var(--app) 45%,color-mix(in srgb,var(--app) 55%,#000 45%))}
.shot{display:block;width:100%;height:100%;object-fit:cover;object-position:top left}
.media::after{content:"";position:absolute;inset:0;pointer-events:none;
  background:linear-gradient(180deg,transparent 55%,color-mix(in srgb,var(--panel) 35%,transparent))}
.art{position:absolute;inset:0;display:grid;place-items:center}
.art img,.art span{width:38%;max-width:150px;aspect-ratio:1;border-radius:22%;object-fit:cover;
  box-shadow:0 18px 36px -12px rgba(0,0,0,.45)}
.art span{display:grid;place-items:center;background:var(--panel);color:var(--app-ink);font-size:56px;font-weight:700}
.media .number{position:absolute;top:12px;left:12px;z-index:2;box-shadow:0 2px 8px rgba(0,0,0,.25)}
.tile-body{display:flex;flex-direction:column;flex:1;gap:4px;padding:16px 18px 16px}
.tile-title{display:flex;align-items:center;gap:12px;min-width:0}
.badge{flex:none;width:40px;height:40px;border-radius:10px;object-fit:cover;margin-top:-34px;
  border:3px solid var(--panel);background:var(--panel);box-shadow:0 6px 14px -6px rgba(0,0,0,.4);position:relative;z-index:2}
.badge.monogram{display:grid;place-items:center;font-size:20px}
.tile .name{font-size:21px}
.tile .tagline{margin:4px 0 0}
.tile .version{margin:10px 0 12px}
.tile-foot{display:flex;align-items:center;gap:14px;margin-top:auto;padding-top:12px;border-top:1px solid var(--line)}
.open-cue{font:700 11px var(--mono);letter-spacing:.15em;text-transform:uppercase;color:var(--app-ink)}
.open-cue::after{content:" →";display:inline-block}
.tile-foot .links{margin-left:auto;position:relative;z-index:2}
@media (prefers-reduced-motion:no-preference){
  .tile{transition:transform .28s cubic-bezier(.2,.8,.2,1),box-shadow .28s,border-color .28s}
  .shot,.art img,.art span{transition:transform .5s cubic-bezier(.2,.8,.2,1)}
  .open-cue::after{transition:transform .25s}
  .tile:hover,.tile:focus-within{transform:translateY(-5px)}
  .tile:hover .shot{transform:scale(1.05)}
  .tile:hover .art img,.tile:hover .art span{transform:scale(1.08) rotate(-3deg)}
  .tile:hover .open-cue::after{transform:translateX(4px)}
}
.tile:hover,.tile:focus-within{border-color:color-mix(in srgb,var(--app) 70%,var(--line));
  box-shadow:0 22px 44px -22px color-mix(in srgb,var(--app) 75%,transparent),0 0 0 1px color-mix(in srgb,var(--app) 45%,transparent)}
@media (max-width:1100px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:700px){.grid{gap:14px}}
@media (max-width:700px){.grid{grid-template-columns:1fr}.suite{display:none}.wrap{padding:0 16px}.topbar{flex-wrap:wrap;padding:8px 16px}.brand{border:0;min-height:0;font-size:19px}.search-sort{width:100%}.search-sort label:last-child{flex:1}#search{width:100%}.card-body{min-height:0}.version{margin-bottom:18px}}
.card{--app:#808080;display:flex;flex-direction:column;min-width:0;border-right:1px solid var(--line);border-bottom:1px solid var(--line)}
.tint{--app-ink:var(--app-light)}
:root[data-theme=dark] .tint{--app-ink:var(--app-dark)}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]) .tint{--app-ink:var(--app-dark)}}
.card-head{min-height:40px;padding:8px 19px;display:flex;justify-content:space-between;align-items:center;gap:10px;border-bottom:1px solid var(--line)}
.number{background:var(--app);color:#08090a;font:700 11px var(--mono);letter-spacing:.14em;padding:4px 7px}
.links{display:flex;gap:13px;font:10px var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
.links a{text-decoration:none}.links a:hover{color:var(--ink)}
.card-body{display:flex;flex-direction:column;flex:1;padding:20px 19px 19px;min-height:235px}
.identity{display:flex;align-items:flex-start;gap:14px;min-width:0}
.logo{flex:none;width:56px;height:56px;object-fit:cover;border-radius:12px}
.monogram{display:flex;align-items:center;justify-content:center;background:var(--app);color:#08090a;font-size:28px;font-weight:700}
.name{margin:0;font-weight:680;font-stretch:110%;letter-spacing:-.025em;font-size:23px;line-height:1.2}
.name a{text-decoration:none}
.accent{color:var(--app-ink)}
.tagline{color:var(--muted);margin:7px 0 0;font-size:14px;line-height:1.45}
.byline{margin:6px 0 0;font:400 10px var(--mono);letter-spacing:.05em;text-transform:uppercase;color:var(--muted)}
.pill{display:inline-block;border:1px solid var(--line);padding:1px 5px;font:10px var(--mono);letter-spacing:.05em;text-transform:uppercase;color:var(--app-ink);margin-left:6px;vertical-align:1px}
.version{color:var(--muted);margin:24px 0 15px;font-size:13px}
.actions{display:flex;gap:8px;margin-top:auto}
.open,.more{display:flex;align-items:center;justify-content:center;min-height:36px;border:1px solid var(--muted);text-decoration:none!important;font:700 11px var(--mono);letter-spacing:.15em;text-transform:uppercase;padding:8px 16px}
.open{flex:1}.more{padding:8px 12px;font-weight:400;color:var(--muted)}
.open:hover,.more:hover{background:var(--sunken);border-color:var(--ink);color:var(--ink)}
.table-scroll{overflow-x:auto;border:1px solid var(--line)}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:10px 14px;border-bottom:1px solid var(--line);vertical-align:middle}
th{font:400 10px var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--faint);font-weight:400}
tr:last-child td{border-bottom:0}
td .identity{align-items:center}td .logo{width:36px;height:36px;border-radius:8px}td .monogram{font-size:18px}
td .name{font-size:17px}td .open{min-height:30px;padding:5px 14px}
td.num{width:1%}td.links-cell .links{gap:10px}
.empty{color:var(--muted);padding:40px 0}
.footer{border-top:1px solid var(--line);padding:22px 28px 40px;color:var(--muted);font-size:13px}
.footer p{margin:0 0 6px}

  </style>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="./">__TITLE__</a>
    <span class="suite hud">Craft App Suite</span>
    <div class="topbar-end">
      <button id="install" type="button" class="install hud" hidden>Install app</button>
      <div class="segments" role="group" aria-label="View">
        <button type="button" data-view="grid" aria-pressed="true">Grid</button>
        <button type="button" data-view="table" aria-pressed="false">Table</button>
      </div>
      <label><span class="sr-only">Theme</span><select id="theme"><option value="system">Match system</option><option value="dark">Dark</option><option value="light">Light</option></select></label>
    </div>
  </header>
  <main class="wrap">
    <div class="toolbar">
      <span id="count" class="hud faint" aria-live="polite"></span>
      <div class="search-sort">
        <label><span class="hud faint">Sort</span><select id="sort"><option value="suite">Suite order</option><option value="name">Name</option><option value="newest">Newest release</option></select></label>
        <label><span class="sr-only">Search apps</span><input id="search" type="search" placeholder="Search apps" autocomplete="off"></label>
      </div>
    </div>
    <div id="apps">
      <noscript><ul>__NOSCRIPT__</ul></noscript>
    </div>
  </main>
  <footer class="footer">
    <p class="hud faint">Built __BUILT__ · <a href="apps.json">apps.json</a></p>
    <p>Each app runs entirely in your browser. Documents and libraries stay in this browser for this site; export or back them up from inside each app.</p>
    <p class="faint">Craft apps and logos by <a href="https://getartcraft.com/apps" rel="noopener">ArtCraft</a> (Apache-2.0 / MIT); other apps by their authors, linked on each card. Screenshots from <a href="https://github.com/storytold/craft-launcher-assets/blob/v1/ATTRIBUTION.md" rel="noopener">ArtCraft Launcher</a> (licenses per picture). Fonts: Archivo and Geist Mono (SIL OFL).</p>
  </footer>
  <script id="data" type="application/json">__DATA__</script>
  <script>
(() => {
  const apps = JSON.parse(document.getElementById("data").textContent);
  const $ = (s) => document.querySelector(s);
  const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } },
                  set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const date = (iso) => iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
  const vars = (a) => `--app:${esc(a.color)};--app-light:${esc(a.ink_light)};--app-dark:${esc(a.ink_dark)}`;
  const name = (a) => { const m = /^(.+?)(Craft)$/.exec(a.name);
    return m ? `${esc(m[1])}<span class="accent">${m[2]}</span>` : esc(a.name); };
  const logo = (a) => a.icon
    ? `<img class="logo" src="${esc(a.icon)}" alt="" width="56" height="56" loading="lazy" onerror="this.outerHTML='<span class=&quot;logo monogram&quot; aria-hidden=&quot;true&quot;>${esc(a.name[0])}</span>'">`
    : `<span class="logo monogram" aria-hidden="true">${esc(a.name[0])}</span>`;
  const links = (a) => `<span class="links">${a.website ? `<a href="${esc(a.website)}" rel="noopener">Website ↗</a>` : ""}<a href="${esc(a.repo_url)}" rel="noopener">GitHub ↗</a></span>`;
  const pre = (a) => a.prerelease ? `<span class="pill">pre-release</span>` : "";
  let offlineReady = new Set();
  const byline = (a) => !a.official && a.publisher ? `<p class="byline">by ${esc(a.publisher)}</p>` : "";

  const media = (a) => a.shot
    ? `<img class="shot" src="${esc(a.shot)}" alt="" loading="lazy" width="1200" height="750">`
    : `<div class="art">${a.icon
        ? `<img src="${esc(a.icon)}" alt="" loading="lazy" onerror="this.outerHTML='<span aria-hidden=&quot;true&quot;>${esc(a.name[0])}</span>'">`
        : `<span aria-hidden="true">${esc(a.name[0])}</span>`}</div>`;
  const badge = (a) => a.icon
    ? `<img class="badge" src="${esc(a.icon)}" alt="" loading="lazy" onerror="this.outerHTML='<span class=&quot;badge monogram&quot; aria-hidden=&quot;true&quot;>${esc(a.name[0])}</span>'">`
    : `<span class="badge monogram" aria-hidden="true">${esc(a.name[0])}</span>`;
  const card = (a) => `
    <article class="tile tint" style="${vars(a)}">
      <a class="tile-link" href="${esc(a.path)}"><span class="sr-only">Open ${esc(a.name)}</span></a>
      <div class="media">${media(a)}<span class="number">${a.num}</span>${offlineReady.has(a.id) ? `<span class="offline" title="Opened before: works without internet">Offline</span>` : ""}</div>
      <div class="tile-body">
        <div class="tile-title">${a.shot ? badge(a) : ""}<h2 class="name">${name(a)}${pre(a)}</h2></div>
        ${a.tagline ? `<p class="tagline">${esc(a.tagline)}</p>` : ""}${byline(a)}
        <p class="version">Version ${esc(a.version)}${a.published_at ? " · " + date(a.published_at) : ""}</p>
        <div class="tile-foot">
          <span class="open-cue" aria-hidden="true">Open</span>
          <span class="links"><a href="${esc(a.release_url)}" rel="noopener">Notes</a>${a.website ? `<a href="${esc(a.website)}" rel="noopener">Website ↗</a>` : ""}<a href="${esc(a.repo_url)}" rel="noopener">GitHub ↗</a></span>
        </div>
      </div>
    </article>`;

  const row = (a) => `
    <tr class="tint" style="${vars(a)}">
      <td class="num"><span class="number">${a.num}</span></td>
      <td><div class="identity">${logo(a)}<div><div class="name"><a href="${esc(a.path)}">${name(a)}</a>${pre(a)}</div>${byline(a)}</div></div></td>
      <td>${esc(a.tagline)}</td>
      <td>${esc(a.version)}</td>
      <td>${date(a.published_at)}</td>
      <td class="links-cell">${links(a)}</td>
      <td><a class="open" href="${esc(a.path)}">Open</a></td>
    </tr>`;

  let view = store.get("view") === "table" ? "table" : "grid";
  const sortSel = $("#sort"), search = $("#search"), theme = $("#theme");
  sortSel.value = store.get("sort") || "suite";
  theme.value = store.get("theme") || "system";

  function render() {
    const q = search.value.trim().toLowerCase();
    let list = apps.filter((a) => !q || [a.name, a.tagline, a.repo, a.publisher].join(" ").toLowerCase().includes(q));
    const by = sortSel.value;
    list = list.slice().sort((x, y) =>
      by === "name" ? x.name.localeCompare(y.name)
      : by === "newest" ? (y.published_at || "").localeCompare(x.published_at || "")
      : x.idx - y.idx);
    $("#count").textContent = q ? `${list.length} of ${apps.length} apps` : `${apps.length} apps`;
    document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.view === view));
    const box = $("#apps");
    if (!list.length) { box.innerHTML = `<p class="empty">${apps.length ? "No apps match your search." : "No web builds found yet."}</p>`; return; }
    box.innerHTML = view === "grid"
      ? `<div class="grid">${list.map(card).join("")}</div>`
      : `<div class="table-scroll"><table><thead><tr><th>#</th><th>App</th><th>Description</th><th>Version</th><th>Released</th><th>Links</th><th></th></tr></thead><tbody>${list.map(row).join("")}</tbody></table></div>`;
  }

  document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => { view = b.dataset.view; store.set("view", view); render(); }));
  sortSel.addEventListener("change", () => { store.set("sort", sortSel.value); render(); });
  search.addEventListener("input", render);
  theme.addEventListener("change", () => {
    store.set("theme", theme.value);
    if (theme.value === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme.value;
  });
  render();

  // Offline support / installable app (service worker: sw.js).
  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data?.type !== "offline-status") return;
      offlineReady = new Set(e.data.ready); render();
    });
    const ask = () => navigator.serviceWorker.controller?.postMessage({ type: "offline-status" });
    navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(ask).catch((err) => console.warn("service worker:", err));
    navigator.serviceWorker.addEventListener("controllerchange", ask);
    addEventListener("pageshow", ask);
  }
  const installBtn = $("#install");
  let installEvent = null;
  addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; installBtn.hidden = false; });
  installBtn.addEventListener("click", async () => {
    if (!installEvent) return;
    installEvent.prompt();
    await installEvent.userChoice.catch(() => {});
    installEvent = null; installBtn.hidden = true;
  });
  addEventListener("appinstalled", () => { installBtn.hidden = true; });
})();
  </script>
</body>
</html>
"""


# --------------------------------------------------------------------------- #
# Installable app (PWA)
# --------------------------------------------------------------------------- #
# Shown only inside the installed app's window (which has no browser back
# button, notably on iPhone): a small tab at the top that returns to the launcher.
LAUNCHER_TAB = """<script data-launcher-tab>
(() => {
  const app = matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: window-controls-overlay)").matches
    || navigator.standalone === true;
  if (!app) return;
  const add = () => {
    const a = document.createElement("a");
    a.href = "../"; a.textContent = "\u2039 Apps"; a.title = "Back to all apps";
    a.setAttribute("style", "position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:2147483647;"
      + "padding:3px 12px 4px;border-radius:0 0 9px 9px;background:rgba(18,19,22,.78);color:#fff;opacity:.6;"
      + "font:600 12px/1.4 system-ui,sans-serif;text-decoration:none;-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)");
    a.onmouseenter = () => { a.style.opacity = "1"; };
    a.onmouseleave = () => { a.style.opacity = ".6"; };
    document.body.appendChild(a);
  };
  document.readyState === "loading" ? addEventListener("DOMContentLoaded", add) : add();
})();
</script>"""


def add_launcher_tab(app_dir: Path) -> None:
    """Idempotently add the launcher tab to an app's index.html."""
    index = app_dir / "index.html"
    if not index.is_file():
        return
    text = index.read_text(encoding="utf-8", errors="surrogateescape")
    if "data-launcher-tab" in text:
        return
    new, n = re.subn(r"(</body\s*>)", lambda m: LAUNCHER_TAB + "\n" + m.group(1), text, count=1, flags=re.I)
    index.write_text(new if n else text + "\n" + LAUNCHER_TAB, encoding="utf-8", errors="surrogateescape")


def write_pwa_files(out: Path, apps: list[App], title: str) -> None:
    manifest = {
        "id": "./",
        "name": title,
        "short_name": "ArtCraft",
        "description": "Web builds of the ArtCraft apps, running entirely in your browser.",
        "start_url": "./",
        "scope": "./",
        "display": "standalone",
        "background_color": "#111214",
        "theme_color": "#1e2327",
        "icons": [
            {"src": "assets/pwa/icon-192.png", "sizes": "192x192", "type": "image/png"},
            {"src": "assets/pwa/icon-512.png", "sizes": "512x512", "type": "image/png"},
            {"src": "assets/pwa/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"},
            {"src": "assets/pwa/icon.svg", "sizes": "any", "type": "image/svg+xml"},
        ],
        # Right-click / long-press the installed icon to jump straight into an app.
        "shortcuts": [
            {"name": a.name, "url": a.path, **({"icons": [{"src": a.icon, "sizes": "any"}]} if a.icon else {})}
            for a in apps[:10]
        ],
    }
    (out / "manifest.webmanifest").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    precache = ["./", "apps.json", "manifest.webmanifest"] + sorted(
        p.relative_to(out).as_posix() for p in (out / "assets").rglob("*") if p.is_file())
    build = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    sw = (Path(__file__).parent / "pwa" / "sw.js").read_text(encoding="utf-8")
    sw = sw.replace("__BUILD__", build).replace("__PRECACHE__", json.dumps(precache))
    (out / "sw.js").write_text(sw, encoding="utf-8")


def render_index(apps: list[App], title: str) -> str:
    data = []
    for i, a in enumerate(apps):
        d = asdict(a)
        for k in ("asset_url", "asset_digest", "order", "isolate", "strip_scripts", "shot_keys", "entry",
                  "gzip_wasm"):
            d.pop(k)
        d["idx"] = i
        d["num"] = f"{i + 1:02d}"
        data.append(d)
    blob = json.dumps(data).replace("</", "<\\/")
    noscript = "".join(f'<li><a href="{html.escape(a.path)}">{html.escape(a.name)} {html.escape(a.version)}</a></li>'
                       for a in apps)
    built = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    return (PAGE.replace("__TITLE__", html.escape(title)).replace("__BUILT__", built)
            .replace("__NOSCRIPT__", noscript).replace("__DATA__", blob))


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #
def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--org", default=os.environ.get("ARTCRAFT_ORG", "storytold"))
    ap.add_argument("--out", default="site", type=Path)
    ap.add_argument("--title", default="ArtCraft Web Apps")
    ap.add_argument("--catalog", default=f"{OFFICIAL_CATALOG_URL},{DEFAULT_CATALOG_URL}",
                    help="comma-separated catalogue URLs/files for names, colours, order and "
                         "screenshots; the first that loads wins ('' to disable)")
    ap.add_argument("--extra-repo", nargs="*", default=[], metavar="OWNER/REPO",
                    help="more repos to check (catalogue community apps are added automatically)")
    ap.add_argument("--extra-apps", default=str(ROOT / "extra-apps.json"),
                    help="JSON file of non-ArtCraft apps to add ('' to disable)")
    ap.add_argument("--include", nargs="*", default=[], help="only these app ids or repo names")
    ap.add_argument("--exclude", nargs="*", default=[], help="skip these app ids or repo names")
    ap.add_argument("--prereleases", action="store_true", help="also consider pre-releases")
    ap.add_argument("--scan", type=int, default=100,
                    help="how many recent releases to look through per repo, after the latest stable one")
    ap.add_argument("--no-gzip-wasm", action="store_true",
                    help="store .wasm files as they are (by default big ones are stored gzipped)")
    ap.add_argument("--fix-paths", action="store_true", help="rewrite '/root' asset paths to './relative'")
    ap.add_argument("--refresh-icons", action="store_true")
    ap.add_argument("--max-mb", type=int, default=1000, help="fail if the site is larger (default 1000)")
    ap.add_argument("--clean", action="store_true", help="delete the output folder first")
    args = ap.parse_args()

    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if not token:
        log("warning: no GITHUB_TOKEN; unauthenticated GitHub API limit is 60 requests/hour")

    out: Path = args.out
    if args.clean and out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)

    # Catalogue lookup by id and former ids, remembering suite order.
    catalog: dict[str, dict] = {}
    cat_repos: list[str] = []
    for i, entry in enumerate(load_catalog(args.catalog.split(","), args.org)):
        entry["_order"] = i
        for key in [entry.get("id", "")] + list(entry.get("former_ids") or []):
            if key:
                catalog[key.lower()] = entry
        if entry.get("repository"):
            cat_repos.append(entry["repository"])

    log(f"Listing repos in {args.org}…")
    repos: dict[str, dict] = {}
    for r in gh_paginate(f"{API}/orgs/{args.org}/repos?per_page=100&type=public", token):
        if not r.get("archived") and not r.get("fork"):
            repos[r["full_name"].lower()] = r
    for full in cat_repos + args.extra_repo:
        if full.lower() in repos:
            continue
        try:
            r, _ = gh_json(f"{API}/repos/{full}", token)
            repos[r["full_name"].lower()] = r
        except urllib.error.HTTPError as e:
            log(f"  ! {full}: {e.code}")
    log(f"{len(repos)} repos to check")

    wanted = lambda *keys: (not args.include or any(k in args.include for k in keys)) and \
        not any(k in args.exclude for k in keys)

    apps: dict[str, App] = {}
    failures: list[str] = []
    for full, repo in sorted(repos.items()):
        if not wanted(repo["name"]):
            continue
        app = find_web_release(repo["full_name"], repo, catalog, token, args.prereleases, args.scan)
        if not app or not wanted(app.id, repo["name"]):
            continue
        if app.id in apps:
            log(f"  ! {repo['full_name']}: id '{app.id}' already used by {apps[app.id].repo}, skipping")
            continue
        log(f"• {app.name} {app.version}  ({repo['full_name']} {app.tag})")
        try:
            install_app(app, out, token, args.fix_paths, not args.no_gzip_wasm)
            fetch_icon(app, out, args.refresh_icons)
            fetch_shot(app, out, args.refresh_icons)
            apps[app.id] = app
        except Exception as e:  # one broken release shouldn't take down the site
            log(f"  ! failed: {e}")
            failures.append(f"{repo['full_name']}: {e}")
            shutil.rmtree(out / app.id, ignore_errors=True)

    extra_file = Path(args.extra_apps) if args.extra_apps else None
    extras = json.loads(extra_file.read_text()).get("apps", []) if extra_file and extra_file.is_file() else []
    for spec in extras:
        if spec.get("enabled") is False:
            log(f"- {spec['id']}: disabled in {extra_file.name}")
            continue
        if not wanted(spec["id"], spec["repo"].split("/")[-1]):
            continue
        try:
            if spec.get("source") == "local":
                app = local_app(spec)
                if not app:
                    continue
            else:
                app = find_extra_release(spec, token, args.prereleases, args.scan)
        except urllib.error.HTTPError as e:
            log(f"  ! {spec['repo']}: {e.code}")
            failures.append(f"{spec['repo']}: HTTP {e.code}")
            continue
        if not app:
            log(f"  ! {spec['repo']}: no release asset matches {spec.get('asset_patterns') or spec.get('asset_pattern')}")
            continue
        if app.id in apps:
            log(f"  ! {spec['repo']}: id '{app.id}' already used, skipping")
            continue
        log(f"• {app.name} {app.version}  ({app.repo} {app.tag})")
        try:
            install_app(app, out, token, args.fix_paths, not args.no_gzip_wasm)
            fetch_icon(app, out, args.refresh_icons)
            apps[app.id] = app
        except Exception as e:
            log(f"  ! failed: {e}")
            failures.append(f"{app.repo}: {e}")
            shutil.rmtree(out / app.id, ignore_errors=True)

    for d in out.iterdir():
        if d.is_dir() and (d / STAMP).exists() and d.name not in apps:
            log(f"- removing {d.name}/ (no longer published)")
            shutil.rmtree(d)

    for sub in ("fonts", "pwa"):
        src = ROOT / "assets" / sub
        if src.is_dir():
            shutil.copytree(src, out / "assets" / sub, dirs_exist_ok=True)

    ordered = sorted(apps.values(), key=lambda a: (a.order, a.name.lower()))
    for a in ordered:
        add_launcher_tab(out / a.id)
        fix_sha_manifests(out / a.id)
    (out / "index.html").write_text(render_index(ordered, args.title), encoding="utf-8")
    write_pwa_files(out, ordered, args.title)
    (out / "apps.json").write_text(json.dumps({
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "apps": [{k: getattr(a, k) for k in ("id", "name", "version", "tag", "published_at", "repo",
                                             "release_url", "asset_name", "asset_digest", "path")}
                 for a in ordered],
        "skipped": SKIPPED,
        "failed": failures}, indent=2))
    (out / ".nojekyll").touch()

    total = sum(p.stat().st_size for p in out.rglob("*") if p.is_file() and not p.name.startswith("."))
    log(f"\nBuilt {len(ordered)} app(s) into {out}/ ({total / 1e6:.0f} MB)")
    if total > args.max_mb * 1e6:
        report = size_report(out, ordered, total, int(args.max_mb * 1e6))
        log(f"error: the site is {total / 1e6:.0f} MB, over the {args.max_mb} MB limit "
            "(GitHub Pages sites may be no larger than 1 GB); not deploying.\n")
        log(report)
        if os.environ.get("GITHUB_ACTIONS") == "true":
            print(f"::error title=Site too large::{total / 1e6:.0f} MB is over the {args.max_mb} MB limit. "
                  "See the run summary for app sizes.", flush=True)
            if os.environ.get("GITHUB_STEP_SUMMARY"):
                with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as fh:
                    fh.write(f"### Not deployed: site is {total / 1e6:.0f} MB, over the {args.max_mb} MB limit\n\n"
                             f"```\n{report}\n```\n")
        return 2
    if total > 0.9 * args.max_mb * 1e6:
        log(f"warning: {total / 1e6:.0f} MB is close to the {args.max_mb} MB limit")
    if failures:
        log("Failures:\n  " + "\n  ".join(failures))
    if SKIPPED:
        log("Repos with releases but no web build:\n  " +
            "\n  ".join(f"{x['repo']}: {x['reason']}" for x in SKIPPED))
    write_actions_summary(ordered, failures, total)
    return 1 if failures and not ordered else 0


def dir_size(path: Path) -> int:
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file() and not p.name.startswith("."))


def size_report(out: Path, apps: list[App], total: int, limit: int) -> str:
    """Every app's size, largest first, plus the fewest apps to leave out to fit."""
    rows = [(a.name, a.id, dir_size(out / a.id)) for a in apps]
    shared = total - sum(r[2] for r in rows)
    rows.sort(key=lambda r: r[2], reverse=True)
    shared_label = "Shared (launcher, icons, screenshots)"
    w = max([len(r[0]) for r in rows] + [len(shared_label)])
    lines = ["App sizes, largest first:", ""]
    lines += [f"  {name:<{w}}  {size / 1e6:7.1f} MB  {100 * size / total:5.1f}%   (id: {app_id})"
              for name, app_id, size in rows]
    lines += [f"  {shared_label:<{w}}  {shared / 1e6:7.1f} MB  {100 * shared / total:5.1f}%",
              f"  {'Total':<{w}}  {total / 1e6:7.1f} MB  (limit {limit / 1e6:.0f} MB, "
              f"{(total - limit) / 1e6:.1f} MB over)", ""]
    over = total - limit
    # The smallest single app that fixes it on its own, else the largest ones until it fits.
    single = [r for r in rows if r[2] >= over]
    pick = [min(single, key=lambda r: r[2])] if single else []
    if not pick:
        freed = 0
        for r in rows:
            pick.append(r); freed += r[2]
            if freed >= over:
                break
    after = total - sum(r[2] for r in pick)
    ids = " ".join(r[1] for r in pick)
    lines += [f"Leaving out {', '.join(r[0] for r in pick)} would bring the site to {after / 1e6:.0f} MB.",
              f"Add to the EXCLUDE_APPS variable: {ids}   (or: --exclude {ids})"]
    return "\n".join(lines)


def write_actions_summary(apps: list[App], failures: list[str], total: int) -> None:
    """On GitHub Actions, list built/failed apps on the run's summary page and
    flag failures as warnings so they show without opening the logs."""
    if os.environ.get("GITHUB_ACTIONS") != "true":
        return
    for f in failures:
        print(f"::warning title=App not published::{f}", flush=True)
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    lines = [f"### Site build: {len(apps)} apps, {total / 1e6:.0f} MB", "",
             "| App | Version | Source |", "| --- | --- | --- |"]
    lines += [f"| {a.name} | {a.version} | [{a.repo}]({a.release_url}) |" for a in apps]
    if failures:
        lines += ["", "**Failed** (left out of this deploy):", ""] + [f"- {f}" for f in failures]
    if SKIPPED:
        lines += ["", "<details><summary>Repos with releases but no web build "
                  f"({len(SKIPPED)})</summary>", ""]
        lines += [f"- {x['repo']}: {x['reason']}" for x in SKIPPED] + ["", "</details>"]
    with open(path, "a", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    sys.exit(main())
