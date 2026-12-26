from __future__ import annotations

import sys
from threading import Event, Thread

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server.research import folder_picker
from server.research.api import build_router
from server.research.store import ResearchStore

URL = "/api/research/fs/pick-folder"
HEADERS = {
    "x-paperead-local-action": "pick-folder",
    "origin": "http://testserver",
    "sec-fetch-site": "same-origin",
}


@pytest.fixture
def app_setup(tmp_path):
    store = ResearchStore(tmp_path / "research")
    project = store.create_project("research", "local folder fixture")
    external = tmp_path / "中文合成目录 with spaces"
    external.mkdir()
    app = FastAPI()
    app.include_router(build_router(store))
    return app, store, project["id"], external


def test_pick_returns_actual_path_but_only_patch_binds_workspace(app_setup, monkeypatch):
    app, store, pid, external = app_setup
    calls = []
    def pick(initial):
        calls.append(initial)
        return str(external)
    monkeypatch.setattr(folder_picker, "pick_folder", pick)
    original = store.workspace_root(pid)
    with TestClient(app) as client:
        picked = client.post(URL, json={"path": ""}, headers=HEADERS)
        assert picked.status_code == 200
        assert picked.json() == {"path": str(external), "cancelled": False}
        assert store.workspace_root(pid) == original
        bound = client.patch(f"/api/research/projects/{pid}/root",
            json={"path": picked.json()["path"]})
        assert bound.status_code == 200
        assert store.workspace_root(pid) == external.resolve()
        assert calls == [""]
        monkeypatch.setattr(folder_picker, "pick_folder", lambda _: None)
        cancelled = client.post(URL, json={"path": str(external)}, headers=HEADERS)
        assert cancelled.json() == {"path": None, "cancelled": True}
        assert store.workspace_root(pid) == external.resolve()
        reset = client.patch(f"/api/research/projects/{pid}/root", json={"path": ""})
        assert reset.status_code == 200
        assert store.workspace_root(pid) == original


def test_no_foreign_page_or_remote_client_can_launch(app_setup, monkeypatch):
    app, _, _, _ = app_setup
    launches = []
    monkeypatch.setattr(folder_picker, "pick_folder", lambda initial: launches.append(initial))
    with TestClient(app) as client:
        for headers in (
            {},
            {"x-paperead-local-action": "pick-folder"},
            {**HEADERS, "x-paperead-local-action": "open-with"},
            {**HEADERS, "origin": "https://other.example"},
            {**HEADERS, "host": "other.example"},
            {**HEADERS, "sec-fetch-site": "cross-site"},
            {**HEADERS, "origin": "http://localhost:9999", "sec-fetch-site": "same-site"},
        ):
            assert client.post(URL, json={"path": ""}, headers=headers).status_code == 403
        assert client.get(URL).status_code == 405
        assert client.post(URL, json={"path": "x"*4097}, headers=HEADERS).status_code == 400
    with TestClient(app, client=("192.168.1.10", 54321)) as remote:
        assert remote.post(URL, json={"path": ""}, headers=HEADERS).status_code == 403
    assert not launches


def test_busy_and_unavailable_return_actionable_error(app_setup, monkeypatch):
    app, _, _, _ = app_setup
    with TestClient(app) as client:
        for issue in (folder_picker.FolderPickerBusy("已有系统窗口"),
                      folder_picker.FolderPickerUnavailable("本机桌面不可用")):
            def fail(_):
                raise issue
            monkeypatch.setattr(folder_picker, "pick_folder", fail)
            res = client.post(URL, json={"path": ""}, headers=HEADERS)
            assert res.status_code == 409
            assert res.json()["detail"] == str(issue)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows picker worker")
def test_single_native_chooser_stays_locked_until_user_cancels(monkeypatch):
    entered = Event()
    close = Event()
    results = []
    def fake_windows(path, title):
        entered.set()
        assert close.wait(5)
        return None
    monkeypatch.setattr(folder_picker, "_pick_windows", fake_windows)
    worker = Thread(target=lambda: results.append(folder_picker.pick_folder()), daemon=True)
    worker.start()
    assert entered.wait(2)
    try:
        with pytest.raises(folder_picker.FolderPickerBusy):
            folder_picker.pick_folder()
    finally:
        close.set()
        worker.join(5)
    assert results == [None]
    assert folder_picker.pick_folder() is None


def test_automatic_start_hint_rejects_network_device_and_relative_paths(monkeypatch):
    for hint in (
        r"\\server\share\folder", r"\\?\C:\folder", r"\\.\C:\folder",
        r"C:\test:stream", r"relative\folder", "", "C:\test\x00",
    ):
        assert folder_picker._initial_folder(hint) is None


@pytest.mark.skipif(sys.platform != "win32", reason="Windows drive metadata")
def test_initial_hint_rejects_mapped_drive_without_any_directory_probe(monkeypatch, tmp_path):
    class DriveType:
        def __call__(self, _):
            return 4  # DRIVE_REMOTE
    class FakeKernel:
        GetDriveTypeW = DriveType()
    monkeypatch.setattr(folder_picker.ctypes, "WinDLL", lambda _: FakeKernel())
    assert folder_picker._initial_folder(str(tmp_path)) is None
