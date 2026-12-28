from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path

import pytest

from server import babeldoc_engine, babeldoc_setup, dependency_paths, deps_install, node_setup, tex_setup
from server.research import latex


def _write(root: Path, name: str | Path, data: bytes = b"fixture") -> Path:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def test_full_resources_selected_in_clean_library(monkeypatch, tmp_path):
    active = tmp_path / "new-library"
    bundled = tmp_path / "resources/offline-dependencies"
    monkeypatch.setenv("PAPEREAD_DATA", str(active))
    monkeypatch.setenv("PAPEREAD_CONFIG_DIR", str(tmp_path / "config"))
    monkeypatch.setenv("PAPEREAD_BUNDLED_DEPS", str(bundled))
    monkeypatch.delenv("PAPEREAD_DEPENDENCY_ROOTS", raising=False)
    monkeypatch.delenv("PAPEREAD_NODE", raising=False)
    monkeypatch.delenv("PAPEREAD_PANDOC", raising=False)
    monkeypatch.delenv("PAPEREAD_BABELDOC_HOME", raising=False)
    monkeypatch.delenv("PAPEREAD_MOCK", raising=False)
    monkeypatch.setattr(latex, "bundled_tools_dir", lambda: None)
    monkeypatch.setattr(dependency_paths, "find_system_executable", lambda name: None)
    monkeypatch.setattr(node_setup, "compatible_exe", lambda path: path.is_file())
    for key in ("PROGRAMFILES", "ProgramFiles(x86)", "LOCALAPPDATA"):
        monkeypatch.setenv(key, str(tmp_path / "empty"))
    _write(bundled, "bundle-manifest.json", b"{}")
    pandoc = _write(bundled, "tools/pandoc/pandoc.exe")
    node = _write(bundled, f"engines/node/{node_setup.NODE_VERSION}/node.exe")
    engine = bundled / "engines/babeldoc" / babeldoc_setup.ENGINE_VERSION
    _write(engine, "python/python.exe")
    _write(engine, "run_babeldoc.py")
    tex = _write(bundled, "engines/miktex/portable/texmfs/install/miktex/bin/x64/xelatex.exe")
    downloads = []
    monkeypatch.setattr(deps_install, "start_install", lambda: downloads.append("attempt"))
    monkeypatch.setattr(deps_install, "_LAST_ERROR", "")
    monkeypatch.setattr(deps_install, "_LAST_FAILED_KEY", None)
    monkeypatch.setattr(deps_install, "_skipped", lambda key: False)
    latex.reset_engine_cache()
    try:
        assert dependency_paths.dependency_data_roots() == [active, bundled]
        assert latex.find_pandoc() == str(pandoc)
        assert node_setup.system_exe() == node
        assert babeldoc_engine.engine_home() == engine
        assert tex_setup.system_engine() == str(tex)
        assert not active.exists(), "runtime detection does not copy resources"
        result = deps_install.snapshot(ensure=True)
        assert result["ready"] is True
        assert {x["status"] for x in result["items"]} == {"done"}
        assert downloads == []
        assert (active / deps_install.RECORD_NAME).is_file()
    finally:
        latex.reset_engine_cache()


def test_missing_manifest_never_selects_bundle(monkeypatch, tmp_path):
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "new-library"))
    monkeypatch.setenv("PAPEREAD_CONFIG_DIR", str(tmp_path / "config"))
    monkeypatch.setenv("PAPEREAD_BUNDLED_DEPS", str(tmp_path / "resources"))
    _write(tmp_path, "resources/tools/pandoc/pandoc.exe")
    assert dependency_paths.bundled_dependency_root() is None


@pytest.fixture
def stage_module():
    path = Path(__file__).resolve().parents[1] / "scripts/stage-full-deps.py"
    spec = importlib.util.spec_from_file_location("stage_full_deps", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_staging_only_copies_allowed_runtime_and_verified_assets(stage_module, monkeypatch, tmp_path):
    m = stage_module
    monkeypatch.setattr(m, "WORK", tmp_path / "stage-work")
    src = tmp_path / "fresh"
    target = tmp_path / "staged"
    for file in m.REQUIRED:
        _write(src, file)
    _write(src, "paper-private.pdf")
    _write(src, "engines/babeldoc/home/.cache/babeldoc/cache.v1.db")
    _write(src, "credentials.json")
    _write(src, m.ENGINE / "python/LICENSE.txt")
    _write(src, m.TEX / "license.txt")
    _write(src, "notices/UPSTREAM.txt")
    meta = {}
    for kind in ("fonts", "models", "tiktoken", "cmap"):
        data = kind.encode()
        filename = kind + ".test"
        _write(src, m.ASSETS / kind / filename, data)
        meta[kind] = [{"name": filename, "sha3_256": hashlib.sha3_256(data).hexdigest()}]
        _write(src, m.ASSETS / kind / "unlisted-data.txt")
    monkeypatch.setattr(m, "asset_metadata", lambda *_: meta)
    monkeypatch.setattr(m, "smoke", lambda *_: {"pandoc": f"pandoc {m.PANDOC_VERSION}", "node": f"v{m.NODE_VERSION}", "babeldoc": m.ENGINE_VERSION, "tex": "fixture"})
    out = m.stage(src, target)
    assert out["files"]
    assert m.verify(target) == out
    assert not (target / "paper-private.pdf").exists()
    assert not (target / "engines/babeldoc/home").exists()
    assert not (target / "credentials.json").exists()
    assert not (target / m.ASSETS / "fonts/unlisted-data.txt").exists()
    _write(target, m.ASSETS / "fonts/fonts.test", b"corrupted")
    with pytest.raises(ValueError, match="manifest"):
        m.verify(target)


def test_asset_corruption_hard_fails(stage_module, tmp_path):
    m = stage_module
    src = tmp_path / "fresh"
    meta = {}
    for kind in ("fonts", "models", "tiktoken", "cmap"):
        _write(src, m.ASSETS / kind / "sample", b"bad")
        meta[kind] = [{"name": "sample", "sha3_256": hashlib.sha3_256(b"expected").hexdigest()}]
    with pytest.raises(ValueError, match="checksum mismatch"):
        m.copy_assets(src, tmp_path / "stage", meta)


def test_full_build_config_does_not_change_thin_resources():
    root = Path(__file__).resolve().parents[1] / "src-tauri"
    thin = json.loads((root / "tauri.conf.json").read_text(encoding="utf-8-sig"))
    full = json.loads((root / "tauri.full.conf.json").read_text(encoding="utf-8-sig"))
    assert "resources/offline-dependencies" not in thin["bundle"]["resources"]
    assert set(full["bundle"]["resources"]) == set(thin["bundle"]["resources"]) | {"resources/offline-dependencies"}
    assert full["bundle"]["windows"]["webviewInstallMode"]["type"] == "offlineInstaller"
    assert full["bundle"]["createUpdaterArtifacts"] is False



def test_missing_bundled_node_not_marked_installed(monkeypatch, tmp_path):
    bundle = tmp_path / "resources"
    monkeypatch.setenv("PAPEREAD_BUNDLED_DEPS", str(bundle))
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "new-library"))
    monkeypatch.setenv("PAPEREAD_CONFIG_DIR", str(tmp_path / "config"))
    monkeypatch.delenv("PAPEREAD_NODE", raising=False)
    monkeypatch.delenv("PAPEREAD_DEPENDENCY_ROOTS", raising=False)
    monkeypatch.setattr(dependency_paths, "find_system_executable", lambda name: None)
    monkeypatch.setattr(node_setup, "compatible_exe", lambda path: path.is_file())
    for key in ("PROGRAMFILES", "ProgramFiles(x86)", "LOCALAPPDATA"):
        monkeypatch.setenv(key, str(tmp_path / "empty"))
    _write(bundle, "bundle-manifest.json")
    assert node_setup.system_exe() is None
    assert node_setup.status()["usable"] is False
