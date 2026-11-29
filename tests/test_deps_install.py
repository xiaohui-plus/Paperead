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