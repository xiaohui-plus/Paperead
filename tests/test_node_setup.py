"""node 运行时按需安装的下载 / 校验 / 解压 / 幂等回归。

这里不依赖真实 node.exe：只验证「下载 → SHA-256 校验 → 解压出唯一文件」
这条链路和状态机，运行可用性由 ``_verify``（隐藏窗口跑 ``node --version``）
在真实环境里负责。
"""

from __future__ import annotations

import hashlib
import http.server
import io
import threading
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest

from server import node_setup


def _zip_with_node(name: str = "node.exe", data: bytes = b"fake-node") -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as bundle:
        bundle.writestr(name, data)
    return buffer.getvalue()


class _Handler(http.server.BaseHTTPRequestHandler):
    payload = b""

    def do_GET(self) -> None:  # noqa: N802 - http.server 约定
        self.send_response(200)
        self.send_header("Content-Length", str(len(self.payload)))
        self.end_headers()
        self.wfile.write(self.payload)

    def log_message(self, *args: object) -> None:  # 静默测试日志
        pass


@pytest.fixture()
def server():
    handler = type("Handler", (_Handler,), {"payload": _zip_with_node()})
    httpd = http.server.HTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield SimpleNamespace(url=f"http://127.0.0.1:{httpd.server_port}/asset.zip")
    finally:
        httpd.shutdown()


@pytest.fixture()
def isolated(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path))
    monkeypatch.delenv("PAPEREAD_MOCK", raising=False)
    monkeypatch.delenv("PAPEREAD_NODE_URL", raising=False)
    monkeypatch.setattr(node_setup, "compatible_exe", lambda path: path.is_file())
    monkeypatch.setattr(node_setup, "system_exe", lambda: None)
    monkeypatch.setattr(node_setup, "NODE_EXE_SHA256", hashlib.sha256(b"fake-node").hexdigest().upper())
    node_setup._STATE.update(
        status="idle", percent=0, error="", startedAt=0, finishedAt=0
    )
    node_setup._THREAD = None
    yield tmp_path
    node_setup._THREAD = None


def test_install_extracts_node_after_sha_check(
    monkeypatch: pytest.MonkeyPatch, isolated: Path, server
) -> None:
    payload = _zip_with_node()
    monkeypatch.setattr(
        node_setup, "ASSET_SHA256", hashlib.sha256(payload).hexdigest().upper()
    )
    monkeypatch.setattr(node_setup, "_sources", lambda: [server.url])
    monkeypatch.setattr(node_setup, "_verify", lambda exe: None)
    monkeypatch.setattr(node_setup, "_apply_to_mathjax", lambda: None)

    node_setup._run()

    state = node_setup.status()
    assert state["status"] == "done"
    assert state["installed"] is True
    exe = node_setup.installed_exe()
    assert exe is not None
    assert exe.name == "node.exe"
    # 只解出 node.exe，压缩包本身不留在安装目录。
    assert not (node_setup.install_dir() / node_setup.ASSET_NAME).exists()


def test_bad_sha_marks_error_and_removes_artifact(
    monkeypatch: pytest.MonkeyPatch, isolated: Path, server
) -> None:
    monkeypatch.setattr(node_setup, "ASSET_SHA256", "0" * 64)
    monkeypatch.setattr(node_setup, "_sources", lambda: [server.url])
    monkeypatch.setattr(node_setup, "_verify", lambda exe: None)
    monkeypatch.setattr(node_setup, "_apply_to_mathjax", lambda: None)

    node_setup._run()

    state = node_setup.status()
    assert state["status"] == "error"
    assert state["installed"] is False
    assert "校验失败" in state["error"]
    assert node_setup.installed_exe() is None


def test_archive_without_node_exe_is_rejected(
    monkeypatch: pytest.MonkeyPatch, isolated: Path
) -> None:
    payload = _zip_with_node("readme.txt", b"no binary")

    class Handler(_Handler):
        pass

    Handler.payload = payload
    httpd = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        monkeypatch.setattr(
            node_setup, "ASSET_SHA256", hashlib.sha256(payload).hexdigest().upper()
        )
        monkeypatch.setattr(
            node_setup,
            "_sources",
            lambda: [f"http://127.0.0.1:{httpd.server_port}/asset.zip"],
        )
        monkeypatch.setattr(node_setup, "_apply_to_mathjax", lambda: None)
        node_setup._run()
    finally:
        httpd.shutdown()

    state = node_setup.status()
    assert state["status"] == "error"
    assert "node.exe" in state["error"]
    assert node_setup.installed_exe() is None


def test_start_if_missing_skips_in_mock(
    monkeypatch: pytest.MonkeyPatch, isolated: Path
) -> None:
    monkeypatch.setenv("PAPEREAD_MOCK", "1")
    node_setup.start_if_missing()
    assert node_setup.status()["status"] == "idle"


@pytest.mark.parametrize("autodownload", ["0", "1"])
def test_start_if_missing_registers_existing_node(
    monkeypatch: pytest.MonkeyPatch, isolated: Path, autodownload: str
) -> None:
    monkeypatch.setenv("PAPEREAD_NODE_AUTODOWNLOAD", autodownload)
    target = node_setup.install_dir()
    target.mkdir(parents=True, exist_ok=True)
    (target / "node.exe").write_bytes(b"installed")
    registered: list[str] = []
    monkeypatch.setattr(node_setup, "_apply_to_mathjax", lambda: registered.append("hit"))

    node_setup.start_if_missing()

    assert registered == ["hit"]
    assert node_setup.status()["status"] == "done"


def test_set_node_path_registers_and_resets_probe(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    import os

    from paperead import mathjax_render

    exe = tmp_path / "node.exe"
    exe.write_bytes(b"")

    mathjax_render._AVAILABLE = False
    try:
        mathjax_render.set_node_path(str(exe))
        assert os.environ["PAPEREAD_NODE"] == str(exe)
        assert mathjax_render._AVAILABLE is None
    finally:
        # 同一进程里后面的公式测试还要用真实 node，必须把缓存还原。
        os.environ.pop("PAPEREAD_NODE", None)
        mathjax_render._NODE_EXE = mathjax_render._UNSET
        mathjax_render._AVAILABLE = None
        mathjax_render._AVAILABLE_AT = 0.0

def test_status_reports_usable_with_system_node(
    monkeypatch: pytest.MonkeyPatch, isolated: Path
) -> None:
    """系统/内置 node 也算可用：设置页不能显示「未安装」却实际能排版公式。"""
    fake = isolated / "system" / "node.exe"
    monkeypatch.setattr(node_setup, "installed_exe", lambda: None)
    monkeypatch.setattr(node_setup, "system_exe", lambda: fake)

    state = node_setup.status()

    assert state["installed"] is False
    assert state["usable"] is True
    assert state["system"] == str(fake)


@pytest.mark.parametrize("autodownload", ["0", "1"])
def test_start_if_missing_skips_download_when_system_node_exists(
    monkeypatch: pytest.MonkeyPatch, isolated: Path, autodownload: str
) -> None:
    """本机已有 node 时不要再下载 32MB 精简包。"""
    from paperead import mathjax_render

    monkeypatch.setenv("PAPEREAD_NODE_AUTODOWNLOAD", autodownload)

    fake = isolated / "system" / "node.exe"
    fake.parent.mkdir(parents=True, exist_ok=True)
    fake.write_bytes(b"")
    monkeypatch.setattr(node_setup, "installed_exe", lambda: None)
    monkeypatch.setattr(node_setup, "system_exe", lambda: fake)
    started: list[str] = []
    registered: list[str] = []
    monkeypatch.setattr(node_setup, "start", lambda: started.append("start"))
    monkeypatch.setattr(
        mathjax_render, "set_node_path", lambda path: registered.append(path)
    )

    node_setup.start_if_missing()

    assert started == []
    assert registered == [str(fake)]
    assert node_setup.status()["status"] == "done"


def test_manual_start_reuses_system_node(monkeypatch: pytest.MonkeyPatch, isolated: Path) -> None:
    from paperead import mathjax_render

    fake = isolated / "system" / "node.exe"
    fake.parent.mkdir(parents=True, exist_ok=True)
    fake.write_bytes(b"already installed")
    monkeypatch.setattr(node_setup, "installed_exe", lambda: None)
    monkeypatch.setattr(node_setup, "system_exe", lambda: fake)
    registered: list[str] = []
    monkeypatch.setattr(mathjax_render, "set_node_path", lambda path: registered.append(path))
    def unexpected():
        raise AssertionError("download started for available Node")
    monkeypatch.setattr(node_setup, "_run", unexpected)

    state = node_setup.start()

    assert registered == [str(fake)]
    assert state["status"] == "done"
    assert state["usable"] is True
    assert node_setup._THREAD is None


@pytest.mark.parametrize("version,expected", [
    ("v24.11.1", False), ("v24.22.2", False), ("v24.22.3", True),
    ("v24.30.0", True), ("v25.99.0", False), ("v26.13.0", False),
    ("v26.13.1", True), ("v27.0.0", True), ("v24.22.3-rc.1", False), ("garbage", False)])
def test_version_range(version, expected):
    assert node_setup.compatible_version(version) == expected


def test_wrong_executable_in_valid_zip_rejected(monkeypatch, isolated, server):
    monkeypatch.setattr(node_setup, "NODE_EXE_SHA256", "0" * 64)
    monkeypatch.setattr(node_setup, "_sources", lambda: [server.url])
    monkeypatch.setattr(node_setup, "_verify", lambda path: pytest.fail("unverified file executed"))
    node_setup._run()
    assert not node_setup.installed_exe()
    assert not (node_setup.install_dir() / "node.pending.exe").exists()


def test_raw_official_fallback(monkeypatch, isolated):
    monkeypatch.setattr(node_setup, "_sources", lambda: ["https://example.invalid/node.exe"])
    monkeypatch.setattr(node_setup, "_download", lambda url, dest: dest.write_bytes(b"fake-node"))
    monkeypatch.setattr(node_setup, "_verify", lambda path: None)
    monkeypatch.setattr(node_setup, "_apply_to_mathjax", lambda: None)
    node_setup._run()
    assert node_setup.installed_exe().read_bytes() == b"fake-node"


def test_launcher_skips_old_explicit_and_bundled(monkeypatch, tmp_path):
    from server.agent_launcher import _find_node
    import os
    name = "node.exe" if os.name == "nt" else "node"
    old = tmp_path / "agent" / name
    old.parent.mkdir()
    old.write_bytes(b"old")
    new = tmp_path / "engines" / "node" / node_setup.NODE_VERSION / name
    new.parent.mkdir(parents=True)
    new.write_bytes(b"new")
    monkeypatch.setenv("PAPEREAD_NODE", str(old))
    monkeypatch.setattr(node_setup, "compatible_exe", lambda path: path.is_file() and path.read_bytes() == b"new")
    assert _find_node(old.parent, tmp_path) == new


def test_start_if_missing_does_not_download_when_disabled(monkeypatch: pytest.MonkeyPatch, isolated: Path) -> None:
    monkeypatch.setenv("PAPEREAD_NODE_AUTODOWNLOAD", "0")
    monkeypatch.setattr(node_setup, "installed_exe", lambda: None)
    monkeypatch.setattr(node_setup, "system_exe", lambda: None)
    monkeypatch.setattr(node_setup, "start", lambda: pytest.fail("unexpected download"))
    node_setup.start_if_missing()
    assert node_setup.status()["status"] == "idle"
