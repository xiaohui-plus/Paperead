"""Regression coverage: optional public-note refresh cannot block local reading."""
from __future__ import annotations

import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path


def test_library_opens_while_optional_mirror_is_waiting(tmp_path):
    token = "startup-regression-token"
    data = tmp_path / "data"
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    env = {
        **os.environ,
        "PAPEREAD_DATA": str(data),
        "PAPEREAD_CONFIG_DIR": str(tmp_path / "config"),
        "PAPEREAD_NOTES_CACHE_ROOTS": "",
        "PAPEREAD_MOCK": "1",
        "PAPEREAD_HOST": "127.0.0.1",
        "PAPEREAD_PORT": str(port),
        "PAPEREAD_TOKEN": token,
        "PAPEREAD_INTERNAL_TOKEN": token,
        "PAPEREAD_AGENT_PORT": "38998",
        "PAPEREAD_AGENT_TOKEN": token,
        "PAPEREAD_NOTES_AUTOSYNC": "1",
        "PAPEREAD_SCHOLAR_PREFETCH": "0",
        "PYTHONUTF8": "1",
    }
    # Simulate a stalled public-network request with a sentinel, not a real
    # network or model call. Also ensure optional Office code hasn't loaded.
    child = """
import os, pathlib, time, sys
from server import main as m
root = pathlib.Path(os.environ["PAPEREAD_DATA"])
assert "pptx" not in sys.modules and "docx" not in sys.modules
def blocked_mirror():
    (root / "mirror-start").touch()
    deadline = time.monotonic() + 70
    while not (root / "mirror-release").exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    (root / "mirror-done").touch()
m.notes_mirror.auto_sync = blocked_mirror
m.main()
"""
    output = tmp_path / "server.log"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def request(path):
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}{path}",
            headers={"x-paperead-token": token},
        )
        with opener.open(req, timeout=1) as response:
            return response.status

    with output.open("wb") as log:
        process = subprocess.Popen(
            [sys.executable, "-c", child], cwd=Path(__file__).resolve().parents[1],
            env=env, stdout=log, stderr=subprocess.STDOUT,
        )
        try:
            deadline = time.monotonic() + 50
            while time.monotonic() < deadline:
                assert process.poll() is None, output.read_text(errors="replace")
                try:
                    if request("/api/health") == 200:
                        break
                except OSError:
                    time.sleep(0.05)
            else:
                raise AssertionError("local library did not become ready before mirror finished")
            deadline = time.monotonic() + 15
            while not (data / "mirror-start").exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            assert (data / "mirror-start").exists()
            assert not (data / "mirror-done").exists()
            assert request("/api/papers") == 200
            (data / "mirror-release").touch()
            deadline = time.monotonic() + 5
            while not (data / "mirror-done").exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            assert (data / "mirror-done").exists()
        finally:
            process.terminate()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def test_mirror_manifest_preparation_is_single_flight(tmp_path, monkeypatch):
    import threading
    from server import notes_mirror

    mirror = notes_mirror.NotesMirror(tmp_path)
    entered = threading.Event()
    release = threading.Event()
    calls = []

    def slow_manifest(*args, **kwargs):
        calls.append(1)
        entered.set()
        assert release.wait(5)
        return '{"conferences":[]}'

    monkeypatch.setattr(notes_mirror, "http_get_text", slow_manifest)
    worker = threading.Thread(target=mirror.auto_sync)
    worker.start()
    try:
        assert entered.wait(2)
        mirror.auto_sync()
        assert calls == [1]
    finally:
        release.set()
        worker.join(5)
        assert not worker.is_alive()
