"""Stage a verified Windows full distribution from clean build inputs.

No personal app data is copied: input must be an isolated project .tmp directory;
only the exact executable, runtime, portable TeX, and licensed asset trees are
included. A release build never falls back to the host's PATH or desktop cache.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / ".tmp"
DEST = ROOT / "src-tauri" / "resources" / "offline-dependencies"
NODE_VERSION = "24.11.1"
PANDOC_VERSION = "2.19.2"
ENGINE_VERSION = "0.7.1"
TEX = Path("engines/miktex/portable")
TEX_BIN = TEX / "texmfs/install/miktex/bin/x64"
ENGINE = Path("engines/babeldoc") / ENGINE_VERSION
ASSETS = Path("engines/babeldoc/assets")
MANIFEST = "bundle-manifest.json"
REQUIRED = [
    Path("tools/pandoc/pandoc.exe"),
    Path("engines/node") / NODE_VERSION / "node.exe",
    ENGINE / "python/python.exe",
    ENGINE / "run_babeldoc.py",
    TEX_BIN / "xelatex.exe",
    TEX_BIN / "bibtex.exe",
    Path("notices/REDISTRIBUTION.md"),
]


def require_file(path: Path) -> None:
    if not path.is_file() or path.stat().st_size == 0:
        raise ValueError(f"Missing required file: {path}")


def safe_entry(path: Path) -> None:
    st = path.lstat()
    if path.is_symlink() or getattr(st, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f"Links/junctions are not allowed in full bundle: {path}")
    if not (path.is_file() or path.is_dir()):
        raise ValueError(f"Not a regular file or directory: {path}")


def safe_tree(path: Path) -> None:
    safe_entry(path)
    for child in path.rglob("*"):
        safe_entry(child)


def checksum(path: Path, name="sha256") -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, name).hexdigest()


def clean_env(home: Path) -> dict[str, str]:
    """Do not propagate API keys, host language packages, or private config."""
    system = os.environ.get("SystemRoot", r"C:\Windows")
    env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR", "SystemDrive", "COMSPEC", "PATHEXT", "PROCESSOR_ARCHITECTURE") if k in os.environ}
    env.update(
        PATH=str(Path(system) / "System32") + os.pathsep + system,
        USERPROFILE=str(home),
        HOME=str(home),
        LOCALAPPDATA=str(home / "local"),
        APPDATA=str(home / "roaming"),
        TEMP=str(home / "tmp"),
        TMP=str(home / "tmp"),
        PYTHONUTF8="1",
        PYTHONDONTWRITEBYTECODE="1",
    )
    for key in ("LOCALAPPDATA", "APPDATA", "TEMP"):
        Path(env[key]).mkdir(parents=True, exist_ok=True)
    return env


def run(args: list[str], env: dict[str, str], cwd: Path, timeout=180) -> str:
    cp = subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if cp.returncode:
        raise ValueError(f"{args[0]} failed ({cp.returncode}): {(cp.stdout + cp.stderr)[-3000:]}")
    return cp.stdout


def asset_metadata(src: Path, scratch: Path) -> dict:
    python = src / ENGINE / "python/python.exe"
    return json.loads(run(
        [str(python), "-I", "-B", "-c", "import json; from babeldoc.assets.assets import generate_all_assets_file_list; print(json.dumps(generate_all_assets_file_list()))"],
        clean_env(scratch), scratch,
    ).splitlines()[-1])


def copy_file(src: Path, dst: Path) -> None:
    safe_entry(src)
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)


def copy_tree(src: Path, dst: Path) -> None:
    safe_tree(src)
    shutil.copytree(src, dst)


def copy_assets(src: Path, dst: Path, metadata: dict) -> None:
    kinds = {"fonts", "models", "tiktoken", "cmap"}
    if set(metadata) != kinds or any(not metadata[k] for k in kinds):
        raise ValueError("BabelDOC asset metadata incomplete")
    for kind, items in metadata.items():
        for item in items:
            name = item["name"]
            if Path(name).name != name or "/" in name or "\\" in name:
                raise ValueError(f"Unexpected asset path: {name}")
            source = src / ASSETS / kind / name
            require_file(source)
            safe_entry(source)
            if checksum(source, "sha3_256") != item["sha3_256"].lower():
                raise ValueError(f"BabelDOC asset checksum mismatch: {source}")
            copy_file(source, dst / ASSETS / kind / name)


def check_required(root: Path) -> None:
    for name in REQUIRED:
        require_file(root / name)


def smoke(root: Path, scratch: Path) -> dict:
    """Real staged binaries only. TeX auto-install is explicitly disabled."""
    check_required(root)
    env = clean_env(scratch)
    pandoc = root / REQUIRED[0]
    node = root / REQUIRED[1]
    py = root / REQUIRED[2]
    pandoc_v = run([str(pandoc), "--version"], env, scratch).splitlines()[0]
    node_v = run([str(node), "--version"], env, scratch).strip()
    babeldoc_v = run([str(py), "-I", "-B", "-c", "import importlib.metadata; print(importlib.metadata.version('babeldoc'))"], env, scratch).strip()
    if pandoc_v != f"pandoc {PANDOC_VERSION}" or node_v != f"v{NODE_VERSION}" or babeldoc_v != ENGINE_VERSION:
        raise ValueError(f"Unexpected runtime versions: {pandoc_v}, {node_v}, {babeldoc_v}")
    tex = root / TEX_BIN / "xelatex.exe"
    env["PATH"] = str(tex.parent) + os.pathsep + env["PATH"]
    tex_v = run([str(tex), "--version"], env, scratch).splitlines()[0]
    # Exercises the exact default report package set, including Chinese fonts.
    source = scratch / "offline-ctex-smoke.tex"
    source.write_text(r"""\documentclass[UTF8,fontset=fandol]{ctexart}
\usepackage[margin=2.5cm]{geometry}
\usepackage{amsmath,amssymb,amsfonts,graphicx}
\usepackage{booktabs,longtable,array,multirow,float,xcolor,url,calc,hyperref,natbib,newunicodechar}
\begin{document}
离线编译测试：$\sum_{i=1}^{n}i$
\begin{tabular}{ll}\toprule a&b\\\bottomrule\end{tabular}
\end{document}
""", encoding="utf-8")
    run([str(tex), "--disable-installer", "-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", source.name], env, scratch, timeout=300)
    require_file(source.with_suffix(".pdf"))
    return {"pandoc": pandoc_v, "node": node_v, "babeldoc": babeldoc_v, "tex": tex_v}


def inventory(root: Path) -> dict:
    files = {}
    for file in sorted(root.rglob("*")):
        safe_entry(file)
        if file.is_file() and file != root / MANIFEST:
            files[file.relative_to(root).as_posix()] = {"size": file.stat().st_size, "sha256": checksum(file)}
    return files


def verify(target: Path) -> dict:
    check_required(target)
    data = json.loads((target / MANIFEST).read_text(encoding="utf-8"))
    versions = data.get("versions", {})
    if (
        data.get("schema") != 1 or data.get("platform") != "windows-x64"
        or versions.get("pandoc") != f"pandoc {PANDOC_VERSION}"
        or versions.get("node") != f"v{NODE_VERSION}"
        or versions.get("babeldoc") != ENGINE_VERSION
        or not versions.get("tex")
        or data.get("files") != inventory(target)
        or data.get("size") != sum(item["size"] for item in data["files"].values())
    ):
        raise ValueError("Full staging manifest does not match files; restage clean inputs")
    return data


def stage(src: Path, target: Path) -> dict:
    safe_tree(src)
    check_required(src)
    if target.exists():
        raise ValueError(f"Target already exists: {target}; verify it or use a fresh project staging")
    workdir = WORK / ("full-bundle-" + uuid.uuid4().hex)
    workdir.mkdir(parents=True)
    scratch = workdir / "smoke"
    scratch.mkdir()
    temp = workdir / "offline-dependencies"
    temp.mkdir()
    # Only these inputs: no root-level configs, papers, logs, cache DB or keys.
    for rel in (REQUIRED[0], REQUIRED[1], ENGINE / "run_babeldoc.py"):
        copy_file(src / rel, temp / rel)
    for rel in (ENGINE / "python", TEX, Path("notices")):
        copy_tree(src / rel, temp / rel)
    metadata = asset_metadata(temp, scratch)
    copy_assets(src, temp, metadata)
    versions = smoke(temp, scratch)
    # Smoke ran under an isolated home. Exclude generated pyc via -B.
    data = {"schema": 1, "platform": "windows-x64", "versions": versions, "files": inventory(temp)}
    data["size"] = sum(file["size"] for file in data["files"].values())
    (temp / MANIFEST).write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    target.parent.mkdir(parents=True, exist_ok=True)
    temp.rename(target)
    return verify(target)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", type=Path, help="Fresh .tmp/full-deps-input-* directory; never an installed app data directory")
    ap.add_argument("--verify", action="store_true", help="Verify current staged bundle against its manifest")
    args = ap.parse_args()
    if os.name != "nt":
        ap.error("Windows x64 staging only")
    if args.verify:
        info = verify(DEST)
    else:
        if not args.source:
            ap.error("--source is required")
        src = args.source.resolve(strict=True)
        if not src.is_relative_to(WORK.resolve()) or not src.name.startswith("full-deps-input-"):
            ap.error("source must be a fresh .tmp/full-deps-input-* directory")
        # fixed, validated destination inside this repository
        dest = DEST.resolve()
        if not dest.is_relative_to(ROOT.resolve()) or dest != DEST.absolute():
            ap.error("unexpected staging destination")
        info = stage(src, dest)
    print(json.dumps({"platform": info["platform"], "versions": info["versions"], "size": info["size"], "files": len(info["files"]), "path": str(DEST)}, ensure_ascii=False))


if __name__ == "__main__":
    main()

