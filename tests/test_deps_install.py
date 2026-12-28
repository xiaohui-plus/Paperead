"""首启依赖门控：本机已有对应依赖时必须直接复用，不得重复下载。

这组回归对应真实反馈「电脑明明有 LaTeX，首启页面还在下载宏包」：
根因是门控只认「应用自己下载的那份」，没有看系统已有的引擎 / pandoc。
"""

from __future__ import annotations

from pathlib import Path

import pytest

from server import deps_install


def test_installed_treats_system_dependencies_as_ready() -> None:
    assert deps_install._installed("tex", {"installed": False, "usable": True}) is True
    assert deps_install._installed("tex", {"installed": False, "usable": False}) is False
    assert deps_install._installed("pandoc", {"installed": False, "usable": True}) is True
    assert deps_install._installed("pandoc", {"installed": False}) is False


def test_run_skips_every_item_already_usable(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))
    statuses = {
        "pandoc": {"installed": False, "usable": True},
        "node": {"installed": False, "usable": True},
        "babeldoc": {"installed": True, "ready": True},
        "tex": {"installed": False, "usable": True},
    }
    started: list[str] = []
    monkeypatch.setattr(deps_install, "_module_status", lambda key: statuses[key])
    monkeypatch.setattr(deps_install, "_skipped", lambda key: False)
    monkeypatch.setattr(
        deps_install, "_starter", lambda key: (lambda: started.append(key))
    )
    monkeypatch.setattr(deps_install, "snapshot", lambda ensure=True: {})

    deps_install._run()

    assert started == []


def test_run_installs_only_missing_items(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))
    statuses = {
        "pandoc": {"installed": False, "usable": True},
        "node": {"installed": False, "usable": True},
        "babeldoc": {"installed": True, "ready": True},
        "tex": {"installed": False, "usable": False},
    }
    started: list[str] = []

    def starter(key: str):
        def run() -> None:
            started.append(key)
            statuses[key] = {**statuses[key], "installed": True, "usable": True}

        return run

    monkeypatch.setattr(deps_install, "_module_status", lambda key: statuses[key])
    monkeypatch.setattr(deps_install, "_skipped", lambda key: False)
    monkeypatch.setattr(deps_install, "_starter", starter)
    monkeypatch.setattr(deps_install, "snapshot", lambda ensure=True: {})

    deps_install._run()

    assert started == ["tex"]


def _fake_exe(tmp_path: Path, rel: str) -> Path:
    exe = tmp_path / rel
    exe.parent.mkdir(parents=True, exist_ok=True)
    exe.write_bytes(b"")
    return exe


def test_pandoc_status_reuses_system_binary(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from server.research import pandoc_setup

    fake = _fake_exe(tmp_path, "bin/pandoc.exe")
    monkeypatch.setattr(pandoc_setup, "installed_exe", lambda: None)
    monkeypatch.setattr(pandoc_setup, "system_exe", lambda: fake)
    monkeypatch.setattr(
        pandoc_setup,
        "_STATE",
        {**pandoc_setup._STATE, "status": "idle", "phase": "", "percent": 0, "error": ""},
    )

    state = pandoc_setup.status()

    assert state["installed"] is False
    assert state["usable"] is True
    assert state["source"] == "system"
    assert state["status"] == "done"
    assert state["percent"] == 100


def test_pandoc_start_does_not_download_when_system_binary(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from server.research import pandoc_setup

    fake = _fake_exe(tmp_path, "bin/pandoc.exe")
    monkeypatch.setattr(pandoc_setup, "installed_exe", lambda: None)
    monkeypatch.setattr(pandoc_setup, "system_exe", lambda: fake)
    monkeypatch.setattr(pandoc_setup, "_THREAD", None)
    started: list[str] = []
    monkeypatch.setattr(pandoc_setup, "_run", lambda: started.append("run"))

    state = pandoc_setup.start()

    assert started == []
    assert state["status"] == "done"
    assert pandoc_setup._THREAD is None


def test_existing_desktop_dependencies_reused_from_another_data_root(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from server import babeldoc_engine, babeldoc_setup, dependency_paths, node_setup, tex_setup
    from server.research import latex, pandoc_setup

    active = tmp_path / "source-data"
    installed = tmp_path / "desktop-data"
    monkeypatch.setenv("PAPEREAD_DATA", str(active))
    monkeypatch.setenv("PAPEREAD_DEPENDENCY_ROOTS", str(installed))
    monkeypatch.delenv("PAPEREAD_NODE", raising=False)
    monkeypatch.delenv("PAPEREAD_PANDOC", raising=False)
    monkeypatch.delenv("PAPEREAD_BABELDOC_HOME", raising=False)
    monkeypatch.setattr(latex, "bundled_tools_dir", lambda: None)
    monkeypatch.setattr(dependency_paths, "find_system_executable", lambda name: None)
    monkeypatch.setattr(node_setup, "compatible_exe", lambda path: path.is_file())
    for key in ("PROGRAMFILES", "ProgramFiles(x86)", "LOCALAPPDATA"):
        monkeypatch.setenv(key, str(tmp_path / "empty"))
    pandoc = _fake_exe(installed, "tools/pandoc/pandoc.exe")
    node = _fake_exe(installed, f"engines/node/{node_setup.NODE_VERSION}/node.exe")
    engine = installed / "engines" / "babeldoc" / babeldoc_setup.ENGINE_VERSION
    _fake_exe(engine, "python/python.exe")
    (engine / "run_babeldoc.py").write_text("print('ok')", encoding="utf-8")
    tex = _fake_exe(installed, "engines/miktex/portable/texmfs/install/miktex/bin/x64/xelatex.exe")
    latex.reset_engine_cache()
    try:
        assert dependency_paths.dependency_data_roots() == [active, installed]
        assert latex.find_pandoc() == str(pandoc)
        assert pandoc_setup.status()["usable"] is True
        assert node_setup.system_exe() == node
        assert node_setup.status()["usable"] is True
        assert babeldoc_engine.engine_home() == engine
        assert babeldoc_setup.status()["ready"] is True
        assert tex_setup.system_engine() == str(tex)
        assert tex_setup.status()["usable"] is True
        assert not active.exists(), "detection must not copy or download installed tools"
    finally:
        latex.reset_engine_cache()


def test_default_source_discovers_desktop_dependencies(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    import os
    if os.name != "nt":
        pytest.skip("Windows desktop data store")
    from server import dependency_paths, runtime

    active = tmp_path / "source-data"
    localappdata = tmp_path / "local"
    monkeypatch.delenv("PAPEREAD_DATA", raising=False)
    monkeypatch.delenv("PAPER_REFLOW_DATA", raising=False)
    monkeypatch.delenv("PAPEREAD_DEPENDENCY_ROOTS", raising=False)
    monkeypatch.setenv("LOCALAPPDATA", str(localappdata))
    monkeypatch.setattr(runtime, "default_data_dir", lambda: active)
    exe = _fake_exe(localappdata / "paperead-data", "tools/pandoc/pandoc.exe")

    assert dependency_paths.reused_dependency_file("tools", "pandoc", "pandoc.exe") == exe
    monkeypatch.setenv("PAPEREAD_DATA", str(active))
    monkeypatch.setattr(runtime, "is_frozen", lambda: False)
    monkeypatch.setattr(runtime, "load_data_location", lambda: None)
    assert dependency_paths.dependency_data_roots() == [active]


def test_stale_process_path_uses_registered_path(monkeypatch: pytest.MonkeyPatch) -> None:
    from server import dependency_paths

    monkeypatch.setattr(dependency_paths, "_registered_windows_path", lambda: "registered-path")
    monkeypatch.setattr(dependency_paths.shutil, "which", lambda name, path=None: "found.exe" if path == "registered-path" else None)
    assert dependency_paths.find_system_executable("tool.exe") == "found.exe"


def test_failed_install_does_not_restart_on_every_poll(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(deps_install, "_LAST_ERROR", "download failed")
    monkeypatch.setattr(deps_install, "_THREAD", None)
    monkeypatch.setattr(deps_install, "_mock", lambda: False)
    def unexpected(*args, **kwargs):
        raise AssertionError("polling restarted the failing installation")
    monkeypatch.setattr(deps_install.threading, "Thread", unexpected)
    deps_install.start_install()


def test_failed_probe_does_not_treat_dependency_as_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(deps_install, "_skipped", lambda key: False)
    monkeypatch.setattr(deps_install, "_module_status", lambda key: {"status": "error", "probeError": True, "error": "probe denied"})
    monkeypatch.setattr(deps_install, "_LAST_ERROR", "")
    monkeypatch.setattr(deps_install, "_LAST_FAILED_KEY", None)
    def unexpected(key):
        raise AssertionError(f"unexpected install of {key}")
    monkeypatch.setattr(deps_install, "_starter", unexpected)
    deps_install._run()
    assert deps_install._LAST_ERROR == "probe denied"

def test_installer_failure_surfaces_retry_in_snapshot(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path))
    monkeypatch.setattr(deps_install, "_mock", lambda: False)
    monkeypatch.setattr(deps_install, "_module_status", lambda key: {"status": "idle", "usable": key != "pandoc", "installed": key != "pandoc"})
    monkeypatch.setattr(deps_install, "_skipped", lambda key: False)
    monkeypatch.setattr(deps_install, "_LAST_FAILED_KEY", "pandoc")
    monkeypatch.setattr(deps_install, "_LAST_ERROR", "download failed")
    state = deps_install.snapshot(ensure=False)
    item = next(item for item in state["items"] if item["key"] == "pandoc")
    assert item["status"] == "error"
    assert item["error"] == "download failed"
