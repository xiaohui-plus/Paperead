"""Locate already installed tools without moving a library or installing anything."""

from __future__ import annotations

import os
import shutil
from pathlib import Path


def bundled_dependency_root() -> Path | None:
    """Full installer resources. Explicit override also supports isolated tests.

    The launcher supplies this path itself; a thin install has no such bundle.
    Do not scan arbitrary user paths or treat a directory as an installed tool.
    Each tool still checks for its actual executable.
    """
    configured = os.environ.get("PAPEREAD_BUNDLED_DEPS", "").strip()
    if not configured:
        return None
    root = Path(configured).expanduser()
    try:
        return root.resolve() if (root / "bundle-manifest.json").is_file() else None
    except OSError:
        return None


def dependency_data_roots() -> list[Path]:
    """The active data directory, then known existing desktop dependency stores.

    A source checkout has its own data/ directory, but a desktop installation may
    already have downloaded the very same tools. Only inspect these known roots,
    never scan whole drives or switch the user's paper/library storage.

    Explicit PAPEREAD_DATA remains isolated (important for tests/portable usage).
    An explicit optional PAPEREAD_DEPENDENCY_ROOTS can share particular stores.
    """
    from paperead.env import env
    from server.runtime import default_data_dir, DATA_DIR_NAME, LEGACY_DATA_DIR_NAME, is_frozen, load_data_location

    roots = [default_data_dir()]
    bundled = bundled_dependency_root()
    if bundled is not None:
        roots.append(bundled)
    configured = env("PAPEREAD_DEPENDENCY_ROOTS", "") or ""
    roots.extend(Path(raw.strip().strip('"')).expanduser() for raw in configured.split(os.pathsep) if raw.strip())
    # Packaged shells pass PAPEREAD_DATA even for their normal library. A real
    # configured library should also be able to reuse the prior desktop tools.
    # Explicit temporary/developer data overrides remain isolated by default.
    configured_library = load_data_location() if env("PAPEREAD_DATA") else None
    is_configured_library = False
    if configured_library is not None:
        try:
            is_configured_library = configured_library.resolve() == roots[0].resolve()
        except OSError:
            pass
    if os.name == "nt" and (not env("PAPEREAD_DATA") or is_frozen() or is_configured_library):
        base = os.getenv("LOCALAPPDATA") or os.getenv("APPDATA")
        if base:
            roots.extend((Path(base) / DATA_DIR_NAME, Path(base) / LEGACY_DATA_DIR_NAME))
    result: list[Path] = []
    seen: set[str] = set()
    for root in roots:
        try:
            key = os.path.normcase(str(root.resolve()))
        except (OSError, RuntimeError):
            key = os.path.normcase(str(root.absolute()))
        if key not in seen:
            seen.add(key)
            result.append(root)
    return result


def reused_dependency_file(*parts: str) -> Path | None:
    """Find a dependency in another known data store, never a partial download."""
    for root in dependency_data_roots()[1:]:
        path = root.joinpath(*parts)
        try:
            if path.is_file():
                return path
        except OSError:
            continue
    return None


def _registered_windows_path() -> str:
    """Read current user/machine PATH; Explorer/sidecars can have a stale PATH."""
    if os.name != "nt":
        return ""
    import winreg

    entries: list[str] = []
    for hive, key_name in (
        (winreg.HKEY_CURRENT_USER, "Environment"),
        (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
    ):
        try:
            with winreg.OpenKey(hive, key_name) as key:
                value, _ = winreg.QueryValueEx(key, "Path")
            if isinstance(value, str):
                entries.extend(os.path.expandvars(part.strip().strip('"')) for part in value.split(os.pathsep) if part.strip())
        except OSError:
            continue
    return os.pathsep.join(entries)


def find_system_executable(name: str) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    registered = _registered_windows_path()
    return shutil.which(name, path=registered) if registered else None
