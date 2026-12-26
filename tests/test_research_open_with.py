from pathlib import Path
import sys

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server.research import open_with
from server.research.api import build_router
from server.research.store import ResearchStore


@pytest.fixture
def setup(tmp_path, monkeypatch):
    store = ResearchStore(tmp_path / "research")
    project = store.create_project("research", "local open fixture")
    foreign = store.create_project("research", "other")
    root = store.workspace_root(project["id"])
    file = root / "研究报告.html"
    file.write_text("<h1>synthetic</h1>", encoding="utf-8")
    item = store.add_file(project["id"], file.name, file.name, size=file.stat().st_size)
    other_file = store.workspace_root(foreign["id"]) / "private.txt"
    other_file.write_text("synthetic", encoding="utf-8")
    other_item = store.add_file(foreign["id"], other_file.name, other_file.name, size=9)
    launches = []
    monkeypatch.setattr(open_with, "list_apps", lambda path: {
        "apps": [{"id": "assoc-test", "name": "Synthetic editor", "recommended": True}],
        "defaultAvailable": True, "pickerAvailable": True, "platform": "win32",
        "name": path.name,
    })

    def launch(path, app_id):
        launches.append((path, app_id))
        if app_id == "unknown":
            raise open_with.OpenWithError("unknown app")
        return app_id != "picker"

    monkeypatch.setattr(open_with, "open_file", launch)
    app = FastAPI()
    app.include_router(build_router(store))
    with TestClient(app) as client:
        yield client, store, project["id"], file, item["id"], other_item["id"], launches


def request(client, pid, kind, value, app_id="assoc-test", headers=None):
    return client.post(f"/api/research/projects/{pid}/open-with",
        json={"kind": kind, "value": value, "appId": app_id},
        headers=headers if headers is not None else {"x-paperead-local-action": "open-with"})


def test_local_path_managed_file_and_picker(setup):
    client, _, pid, file, item_id, _, launches = setup
    url = f"/api/research/projects/{pid}/open-with"
    res = client.get(url, params={"kind": "path", "value": file.name})
    assert res.status_code == 200 and res.json()["name"] == file.name
    assert request(client, pid, "path", file.name).json()["ok"]
    assert request(client, pid, "item", item_id, "default").json()["ok"]
    assert request(client, pid, "item", item_id, "picker").json()["cancelled"]
    assert launches == [(file.resolve(), "assoc-test"), (file.resolve(), "default"), (file.resolve(), "picker")]


def test_reject_outside_projects_and_external_websites(setup):
    client, _, pid, file, _, other_id, launches = setup
    assert request(client, pid, "path", "../outside.txt").status_code == 404
    assert request(client, pid, "path", str(file)).status_code == 404
    assert request(client, pid, "item", other_id).status_code == 404
    assert request(client, pid, "path", file.name, headers={}).status_code == 403
    assert request(client, pid, "path", file.name, headers={"x-paperead-local-action":"open-with", "origin":"https://evil.test"}).status_code == 403
    assert request(client, pid, "path", file.name, headers={"x-paperead-local-action":"open-with", "host":"evil.test"}).status_code == 403
    assert request(client, pid, "path", file.name, headers={"x-paperead-local-action":"open-with", "sec-fetch-site":"cross-site"}).status_code == 403
    assert not launches


def test_unknown_handler_reports_error(setup):
    client, _, pid, file, _, _, _ = setup
    assert request(client, pid, "path", file.name, "unknown").status_code == 409


def test_executable_and_script_default_blocked(monkeypatch, tmp_path):
    launched = []
    monkeypatch.setattr(open_with.subprocess, "Popen", lambda *a, **kw: launched.append(a))
    if sys.platform == "win32":
        monkeypatch.setattr(open_with.os, "startfile", lambda *a: launched.append(a))
        monkeypatch.setattr(open_with, "_editor_candidates", lambda: [])
    for filename in ("app.exe", "launch.cmd", "script.py", "setup.msi", "shortcut.lnk", "evil.reg"):
        file = tmp_path / filename
        file.touch()
        with pytest.raises(open_with.OpenWithError):
            open_with.open_file(file, "default")
        with pytest.raises(open_with.OpenWithError):
            open_with.open_file(file, "picker")
    assert not launched


@pytest.mark.skipif(sys.platform != "win32", reason="Windows native Shell test")
def test_real_windows_associations_and_unknown_id(tmp_path):
    file = tmp_path / "index.html"
    file.write_text("<h1>synthetic</h1>", encoding="utf-8")
    options = open_with.list_apps(file)
    assert options["platform"] == "win32"
    assert options["defaultAvailable"] and options["pickerAvailable"]
    assert all("name" in app and "id" in app and "_identity" not in app for app in options["apps"])
    assert len({app["id"] for app in options["apps"]}) == len(options["apps"])
    with pytest.raises(open_with.OpenWithError):
        open_with.open_file(file, "assoc-fake-unregistered")
