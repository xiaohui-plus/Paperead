"""Reuse only public paper-note assets, never another library or its settings."""

from __future__ import annotations

import os
from pathlib import Path


def readonly_notes_roots(data_dir: Path) -> tuple[Path, ...]:
    # Source previews use a separate data directory; the installed desktop app
    # may already have megabytes of public mirror files and cached excerpts.
    # Explicit isolated/portable data roots must not implicitly inherit them.
    from paperead.env import env
    from server.runtime import DATA_DIR_NAME, LEGACY_DATA_DIR_NAME

    current = Path(data_dir).resolve()
    roots = []
    configured = env("PAPEREAD_NOTES_CACHE_ROOTS", "") or ""
    roots.extend(Path(value.strip()).expanduser() for value in configured.split(os.pathsep) if value.strip())
    if os.name == "nt" and not env("PAPEREAD_DATA"):
        local = os.getenv("LOCALAPPDATA") or os.getenv("APPDATA")
        if local:
            roots.extend((Path(local) / DATA_DIR_NAME, Path(local) / LEGACY_DATA_DIR_NAME))
    result = []
    for root in roots:
        try:
            root = root.resolve()
            if root != current and root not in result and ((root / "notes-mirror" / "docs").is_dir() or (root / "notes" / "descriptions.json").is_file()):
                result.append(root)
        except (OSError, RuntimeError):
            continue
    return tuple(result)
