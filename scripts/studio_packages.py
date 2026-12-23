#!/usr/bin/env python3
"""Pick, fetch and pack the Typst packages shipped with Studio.

    studio_packages.py --list apps/studio/packages.txt --typst 0.15.1 --out <site>/packages

Reads a list of package names (optionally name:version), picks for each the
newest version that works with Studio's Typst (the `compiler` field of its
typst.toml), adds every package they import (exact versions, recursively),
and writes <out>/preview/<name>-<version>.tar.gz plus <out>/index.json, which
the editor uses for completions and its Packages list.

With --local DIR, each folder of DIR that has a typst.toml is one of Studio's
own packages: it's packed as <out>/studio/<name>-<version>.tar.gz (imported as
@studio/<name>:<version>), and the Universe packages it imports are added.

Packages come from a sparse, blob-less clone of github.com/typst/packages (the
source of packages.typst.org), so only the chosen versions are downloaded.
Files a package's typst.toml lists under `exclude` are left out, as on
packages.typst.org. Standard library only.
"""

from __future__ import annotations

import argparse
import fnmatch
import io
import json
import re
import subprocess
import sys
import tarfile
import tomllib
from pathlib import Path, PurePosixPath

REPO_URL = "https://github.com/typst/packages"
IMPORT_RE = re.compile(r"@preview/([a-z0-9][a-z0-9-]*):(\d+\.\d+\.\d+)")
LOCAL_RE = re.compile(r'\b(?:import|include)\s+"([^"@][^"]*\.typ)"')


def vkey(v: str) -> tuple[int, ...]:
    return tuple(int(x) for x in re.findall(r"\d+", v)[:3])


def git(repo: Path, *args: str, check: bool = True) -> str:
    r = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    if check and r.returncode:
        raise RuntimeError(f"git {' '.join(args)}: {r.stderr.strip()}")
    return r.stdout


def clone(repo: Path) -> None:
    if (repo / ".git").exists():
        return
    subprocess.run(["git", "clone", "--quiet", "--depth", "1", "--filter=blob:none", "--sparse",
                    REPO_URL, str(repo)], check=True)
    git(repo, "sparse-checkout", "set", "--no-cone", "/typst.toml")   # nothing but a tiny file to start


def versions_of(repo: Path, name: str) -> list[str]:
    out = git(repo, "ls-tree", "--name-only", f"HEAD:packages/preview/{name}", check=False)
    return sorted((v for v in out.split() if re.fullmatch(r"\d+\.\d+\.\d+", v)), key=vkey, reverse=True)


def manifest(repo: Path, name: str, version: str) -> dict:
    text = git(repo, "show", f"HEAD:packages/preview/{name}/{version}/typst.toml")
    return tomllib.loads(text).get("package", {})


def pick(repo: Path, name: str, typst: str) -> tuple[str, dict]:
    vs = versions_of(repo, name)
    if not vs:
        raise SystemExit(f"error: no Typst package called '{name}' in {REPO_URL}")
    for v in vs:
        m = manifest(repo, name, v)
        if vkey(m.get("compiler", "0.0.0")) <= vkey(typst):
            return v, m
    raise SystemExit(f"error: no version of '{name}' works with Typst {typst} (newest: {vs[0]})")


def excluded(rel: str, patterns: list[str]) -> bool:
    """gitignore-ish matching of typst.toml `exclude` entries."""
    parts = PurePosixPath(rel).parts
    for raw in patterns:
        pat = raw.strip().rstrip("/")
        if not pat:
            continue
        if pat.startswith("/") or "/" in pat:
            pat = pat.lstrip("/")
            if fnmatch.fnmatch(rel, pat) or fnmatch.fnmatch(rel, pat + "/*") or rel.startswith(pat + "/"):
                return True
        else:
            # Matches a file or folder name at any depth.
            if any(fnmatch.fnmatch(p, pat) for p in parts):
                return True
    return False


def reachable(src: Path, entry: str) -> list[str]:
    """The package's .typ files that its entrypoint imports or includes, directly or not.

    Only these can pull in other packages; examples, docs and tests can't."""
    seen: list[str] = []
    todo = [PurePosixPath(entry).as_posix()]
    while todo:
        rel = todo.pop()
        if rel in seen or not (src / rel).is_file():
            continue
        seen.append(rel)
        text = (src / rel).read_text(encoding="utf-8", errors="replace")
        text = re.sub(r"//[^\n]*", "", text)                    # line comments
        for spec in LOCAL_RE.findall(text):
            target = PurePosixPath(spec.lstrip("/")) if spec.startswith("/") else PurePosixPath(rel).parent / spec
            parts: list[str] = []
            for part in target.parts:
                if part == "..":
                    if parts:
                        parts.pop()
                elif part != ".":
                    parts.append(part)
            todo.append("/".join(parts))
    return seen


def pack(src: Path, patterns: list[str]) -> tuple[bytes, list[str]]:
    """A deterministic .tar.gz of the package; entries without a "./" prefix (what typst.ts expects)."""
    files = sorted(p for p in src.rglob("*") if p.is_file())
    kept = [p for p in files if not excluded(p.relative_to(src).as_posix(), patterns) or p.name == "typst.toml"]
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        for p in kept:
            info = tarfile.TarInfo(p.relative_to(src).as_posix())
            data = p.read_bytes()
            info.size, info.mtime, info.mode = len(data), 0, 0o644
            tar.addfile(info, io.BytesIO(data))
    import gzip
    return gzip.compress(raw.getvalue(), 9, mtime=0), [p.relative_to(src).as_posix() for p in kept]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--list", required=True, type=Path, help="packages.txt")
    ap.add_argument("--typst", required=True, help="Studio's Typst version, e.g. 0.15.1")
    ap.add_argument("--out", required=True, type=Path, help="folder for preview/*.tar.gz and index.json")
    ap.add_argument("--repo", type=Path, default=None, help="where to keep the typst/packages clone")
    ap.add_argument("--local", type=Path, default=None, help="folder of Studio's own packages (@studio/...)")
    args = ap.parse_args()

    repo = args.repo or args.out.parent / ".typst-packages"
    clone(repo)

    wanted: list[tuple[str, str | None]] = []
    for line in args.list.read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            name, _, ver = line.partition(":")
            wanted.append((name.strip(), ver.strip() or None))

    chosen: dict[tuple[str, str], dict] = {}     # (name, version) -> info
    queue: list[tuple[str, str, bool]] = []
    for name, ver in wanted:
        if ver:
            m = manifest(repo, name, ver)
            if vkey(m.get("compiler", "0.0.0")) > vkey(args.typst):
                raise SystemExit(f"error: {name}:{ver} needs Typst {m['compiler']} (Studio has {args.typst})")
        else:
            ver, m = pick(repo, name, args.typst)
        queue.append((name, ver, True))

    out_dir = args.out / "preview"
    out_dir.mkdir(parents=True, exist_ok=True)
    total = 0
    own: list[dict] = []
    for src in sorted(p.parent for p in (args.local.glob("*/typst.toml") if args.local else [])):
        m = tomllib.loads((src / "typst.toml").read_text(encoding="utf-8")).get("package", {})
        name, ver = m["name"], m["version"]
        data, kept = pack(src, list(m.get("exclude", [])))
        (args.out / "studio").mkdir(parents=True, exist_ok=True)
        (args.out / "studio" / f"{name}-{ver}.tar.gz").write_bytes(data)
        total += len(data)
        deps = set()
        for f in reachable(src, m.get("entrypoint", "lib.typ")):
            deps.update(IMPORT_RE.findall((src / f).read_text(encoding="utf-8")))
        own.append({
            "name": name, "version": ver, "namespace": "studio", "requested": True,
            "description": m.get("description", ""), "entrypoint": m.get("entrypoint", "lib.typ"),
            "compiler": m.get("compiler", ""), "repository": m.get("repository", ""),
            "categories": m.get("categories", []), "license": m.get("license", ""),
            "deps": sorted(f"{d}:{v}" for d, v in deps), "bytes": len(data),
        })
        print(f"Studio package: @studio/{name}:{ver}  ({len(data) // 1024} KB)")
        queue.extend((d, v, False) for d, v in sorted(deps))
    while queue:
        name, ver, requested = queue.pop(0)
        key = (name, ver)
        if key in chosen:
            chosen[key]["requested"] |= requested
            continue
        rel = f"packages/preview/{name}/{ver}"
        git(repo, "sparse-checkout", "add", "/" + rel + "/")
        src = repo / rel
        if not (src / "typst.toml").is_file():
            raise SystemExit(f"error: {name}:{ver} not found")
        m = tomllib.loads((src / "typst.toml").read_text(encoding="utf-8")).get("package", {})
        data, kept = pack(src, list(m.get("exclude", [])))
        (out_dir / f"{name}-{ver}.tar.gz").write_bytes(data)
        total += len(data)
        deps = set()
        for f in reachable(src, m.get("entrypoint", "lib.typ")):
            for dn, dv in IMPORT_RE.findall((src / f).read_text(encoding="utf-8", errors="replace")):
                if (dn, dv) != key:
                    deps.add((dn, dv))
        chosen[key] = {
            "name": name, "version": ver, "requested": requested,
            "description": m.get("description", ""), "entrypoint": m.get("entrypoint", "lib.typ"),
            "compiler": m.get("compiler", ""), "repository": m.get("repository") or m.get("homepage") or "",
            "categories": m.get("categories", []), "license": m.get("license", ""),
            "deps": sorted(f"{d}:{v}" for d, v in deps), "bytes": len(data),
        }
        print(f"Typst package: @preview/{name}:{ver}  ({len(data) // 1024} KB{'' if requested else ', needed by another package'})")
        for d, v in sorted(deps):
            queue.append((d, v, False))

    index = own + sorted(chosen.values(), key=lambda x: (not x["requested"], x["name"], [-n for n in vkey(x["version"])]))
    (args.out / "index.json").write_text(json.dumps({"typst": args.typst, "packages": index}, indent=1))
    print(f"{len(index)} Typst packages, {total / 1e6:.1f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
