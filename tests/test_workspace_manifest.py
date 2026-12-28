from pathlib import Path

import pytest

from server.research.workspace_manifest import ManifestConflict, WorkspaceManifestStore, relative_path


def test_manifest_stable_ids_delta_conflicts_tombstones(tmp_path):
    source = tmp_path / "selected"
    source.mkdir()
    (source / "paper.md").write_text("one")
    (source / "other.txt").write_text("two")
    db = tmp_path / "meta" / "ws.db"
    service = WorkspaceManifestStore(db)
    assert service.status("p", source)["enabled"] is False
    assert not db.exists()
    bound = service.bind("p", source)
    workspace = bound["workspace_id"]
    device = service.status("p", source)["device_id"]
    assert service.bind("p", source) == bound
    assert service.scan("p", source, workspace, 0, ["paper.md", "other.txt"])["cursor"] == 2
    first = service.changes("p", source, workspace, limit=1)
    second = service.changes("p", source, workspace, after=first["next_cursor"])
    assert first["cursor"] == 2 and len(first["changes"]) == len(second["changes"]) == 1
    record = first["changes"][0]
    file_id = record["file_id"]
    assert str(source) not in str(first) and device not in str(first)
    assert service.scan("p", source, workspace, 2, ["paper.md"])["changed"] == 0
    (source / "paper.md").write_text("edited")
    with pytest.raises(ManifestConflict):
        service.scan("p", source, workspace, 1, ["paper.md"])
    assert service.scan("p", source, workspace, 2, ["paper.md"])["cursor"] == 3
    changed = service.changes("p", source, workspace, 2)["changes"][0]
    assert changed["file_id"] == file_id and changed["revision"] == 2
    assert service.compare("p", source, workspace, file_id, 1)["status"] == "conflict"
    assert service.compare("p", source, workspace, file_id, 2)["status"] == "match"
    with pytest.raises(ManifestConflict):
        service.tombstone("p", source, workspace, 3, file_id, 1)
    assert service.tombstone("p", source, workspace, 3, file_id, 2)["cursor"] == 4
    assert (source / "paper.md").read_text() == "edited"
    deleted = service.changes("p", source, workspace, 3)["changes"][0]
    assert deleted["deleted"] and deleted["revision"] == 3
    assert service.scan("p", source, workspace, 4, ["paper.md"])["cursor"] == 5
    revived = service.changes("p", source, workspace, 4)["changes"][0]
    assert revived["file_id"] == file_id and not revived["deleted"]
    assert WorkspaceManifestStore(db).status("p", source)["device_id"] == device


def test_switch_root_never_creates_implicit_deletions(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir()
    b.mkdir()
    (a / "same.txt").write_text("A")
    (b / "same.txt").write_text("B")
    service = WorkspaceManifestStore(tmp_path / "metadata.db")
    old = service.bind("p", a)["workspace_id"]
    service.scan("p", a, old, 0, ["same.txt"])
    assert service.status("p", b)["root_changed"]
    with pytest.raises(ManifestConflict):
        service.scan("p", b, old, 1, ["same.txt"])
    with pytest.raises(ManifestConflict):
        service.bind("p", b)
    new = service.bind("p", b, replace=old)["workspace_id"]
    assert old != new
    service.scan("p", b, new, 0, ["same.txt"])
    assert service.changes("p", b, new)["changes"][0]["deleted"] is False
    assert (a / "same.txt").read_text() == "A"


@pytest.mark.parametrize("path", ["../example", "a/../b", ".env", "folder/.git/config",
                                  "C:/Windows", "a\\b", "node_modules/lib", "keys/x.pem",
                                  "credentials.json", "a//b", "x:stream", "a."])
def test_excluded_paths(path):
    with pytest.raises(ValueError):
        relative_path(path)


def test_missing_file_scan_is_atomic(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    (root / "good.txt").write_text("fine")
    service = WorkspaceManifestStore(tmp_path / "metadata.db")
    workspace = service.bind("p", root)["workspace_id"]
    with pytest.raises(OSError):
        service.scan("p", root, workspace, 0, ["good.txt", "absent.txt"])
    assert service.changes("p", root, workspace)["changes"] == []


def test_explicit_local_http_flow(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from server.research.store import ResearchStore
    from server.research.api import build_router

    store = ResearchStore(tmp_path / "data")
    root = tmp_path / "root"
    root.mkdir()
    (root / "paper.md").write_text("synthetic")
    project = store.create_project("research", "test", root_path=str(root))
    app = FastAPI()
    app.include_router(build_router(store))
    headers = {"X-Paperead-Local-Action": "workspace-manifest", "Sec-Fetch-Site": "same-origin"}
    base = f"/api/research/projects/{project['id']}/workspace-manifest"
    with TestClient(app) as client:
        assert client.get(base).status_code == 403
        assert client.get(base, headers=headers | {"Origin": "https://example.org"}).status_code == 403
        assert client.get(base, headers=headers | {"Origin": "http://127.0.0.1:5173"}).status_code == 403
        assert client.get(base, headers=headers | {"Origin": "http://testserver"}).status_code == 200
        assert client.get(base, headers=headers).json()["enabled"] is False
        assert client.post(base+"/bind", json={}, headers=headers).status_code == 400
        assert client.post(base+"/scan", json={"workspace_id": "a"*32, "cursor": 0, "paths": ["paper.md"]}, headers=headers).status_code == 409
        assert not (store.root / "workspace-manifests.db").exists()
        bound = client.post(base+"/bind", json={"confirmed": True}, headers=headers).json()
        scan = client.post(base+"/scan", json=bound | {"paths": ["paper.md"]}, headers=headers)
        assert scan.status_code == 200 and scan.json()["changed"] == 1
        delta = client.get(base+"/changes", params={"workspace_id": bound["workspace_id"]}, headers=headers).json()
        assert delta["changes"][0]["path"] == "paper.md"
        assert client.post(base+"/scan", json=bound | {"paths": ["paper.md"]}, headers=headers).status_code == 409
        assert client.get(base, headers=headers | {"Sec-Fetch-Site": "cross-site"}).status_code == 403


def test_explicit_rename_keeps_file_id(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    original = root / "paper.txt"
    original.write_text("text")
    target = root / "moved.txt"
    target.write_text("text")
    service = WorkspaceManifestStore(tmp_path / "metadata.db")
    workspace = service.bind("p", root)["workspace_id"]
    service.scan("p", root, workspace, 0, ["paper.txt"])
    first = service.changes("p", root, workspace)["changes"][0]
    with pytest.raises(ManifestConflict):
        service.rename("p", root, workspace, 1, first["file_id"], 1, "moved.txt")
    original.unlink()
    result = service.rename("p", root, workspace, 1, first["file_id"], 1, "moved.txt")
    assert result["cursor"] == 2
    moved = service.changes("p", root, workspace, 1)["changes"][0]
    assert moved["file_id"] == first["file_id"] and moved["revision"] == 2
    assert moved["path"] == "moved.txt" and target.exists()


def test_case_collision_rejected(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    (root / "paper.md").write_text("text")
    service = WorkspaceManifestStore(tmp_path / "metadata.db")
    workspace = service.bind("p", root)["workspace_id"]
    service.scan("p", root, workspace, 0, ["paper.md"])
    # On POSIX the second spelling would be a different file; the manifest
    # intentionally rejects it for interoperability with Windows devices.
    (root / "Paper.md").write_text("different")
    with pytest.raises(ManifestConflict):
        service.scan("p", root, workspace, 1, ["Paper.md"])
    assert service.changes("p", root, workspace, 1)["cursor"] == 1


def test_symlink_not_followed(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    outside = tmp_path / "outside.txt"
    outside.write_text("synthetic outside")
    try:
        (root / "shortcut.txt").symlink_to(outside)
    except OSError:
        pytest.skip("symlinks unavailable")
    service = WorkspaceManifestStore(tmp_path / "metadata.db")
    workspace = service.bind("p", root)["workspace_id"]
    with pytest.raises(ValueError, match="symlink"):
        service.scan("p", root, workspace, 0, ["shortcut.txt"])
    assert service.changes("p", root, workspace)["changes"] == []
