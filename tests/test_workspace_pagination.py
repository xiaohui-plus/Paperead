from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server.research import explorer
from server.research.api import build_router
from server.research.store import ResearchStore


@pytest.fixture
def fixture(tmp_path):
    store = ResearchStore(tmp_path / "data")
    root = tmp_path / "folder"
    root.mkdir()
    (root / "folder-z").mkdir()
    (root / "folder-a").mkdir()
    for i in range(230):
        (root / f"paper-{i:04}.txt").write_text("synthetic", encoding="utf-8")
    (root / "zz-highlight.md").write_text("unique", encoding="utf-8")
    p = store.create_project("research", "synthetic", root_path=str(root))
    app = FastAPI()
    app.include_router(build_router(store))
    with TestClient(app) as c:
        yield c, store, root, p["id"]


def test_metadata_first_and_stable_pagination(fixture):
    c, _, root, pid = fixture
    base = f"/api/research/projects/{pid}/explorer"
    with patch.object(Path, "read_bytes", side_effect=AssertionError("no file reads")):
        first = c.get(base, params={"limit": 160}).json()
        second = c.get(base, params={"limit": 160, "offset": first["nextOffset"], "revision": first["revision"]}).json()
    assert first["total"] == 233
    assert [x["name"] for x in first["items"][:2]] == ["folder-a", "folder-z"]
    assert len(first["items"]) == 160 and len(second["items"]) == 73
    assert second["nextOffset"] is None
    paths = [x["path"] for x in first["items"] + second["items"]]
    assert len(set(paths)) == 233 and paths[-1] == "zz-highlight.md"
    # Search includes entries beyond the initial page and directories for navigation.
    found = c.get(base, params={"q": "highlight", "limit": 160}).json()
    assert [x["name"] for x in found["items"]] == ["folder-a", "folder-z", "zz-highlight.md"]


def test_directory_change_rejects_stale_cursor(fixture):
    c, _, root, pid = fixture
    base = f"/api/research/projects/{pid}/explorer"
    first = c.get(base, params={"limit": 160}).json()
    (root / "new-file.txt").write_text("synthetic", encoding="utf-8")
    import os
    # Ensure deterministic mtime change on coarse clock filesystems.
    st = root.stat()
    os.utime(root, ns=(st.st_atime_ns, st.st_mtime_ns + 2_000_000_000))
    assert c.get(base, params={"offset":160, "revision":first["revision"], "limit":160}).status_code == 409
    assert c.get(base, params={"limit":160}).json()["total"] == 234


def test_normal_entries_resolve_root_once(fixture):
    _, _, root, _ = fixture
    old_resolver = explorer.resolve_in_root
    calls = []
    def counted(*a, **kw):
        calls.append(a[1])
        return old_resolver(*a, **kw)
    with patch.object(explorer, "resolve_in_root", counted):
        page = explorer.list_project(root, "", limit=160)
    assert len(page["items"]) == 160
    assert calls == ["."]


def test_bulk_managed_metadata_does_not_reopen_db_per_item(fixture):
    c, store, root, pid = fixture
    for i in range(12):
        name = f"paper-{i:04}.txt"
        store.add_file(pid, name, name, size=9)
    with patch.object(store, "workspace_root", wraps=store.workspace_root) as rc,          patch.object(store, "item_path", side_effect=AssertionError("no per-item DB query")):
        res = c.get(f"/api/research/projects/{pid}/files")
    assert res.status_code == 200
    assert rc.call_count == 1
    assert len(res.json()["items"]) == 12
    assert Path(res.json()["items"][0]["absolute"]).parent == root


def test_recent_folder_check_and_folder_switch_do_not_scan_or_copy(fixture, tmp_path):
    c, store, root, pid = fixture
    another = tmp_path / "another"
    another.mkdir()
    with patch.object(explorer, "_list_children", side_effect=AssertionError("no scan")),          patch.object(explorer, "list_project", side_effect=AssertionError("no scan")),          patch("shutil.copytree", side_effect=AssertionError("no copy")):
        assert c.get("/api/research/fs/check", params={"path": str(root)}).json()["path"] == str(root.resolve())
        assert c.patch(f"/api/research/projects/{pid}/root", json={"path": str(another)}).status_code == 200
    assert (root / "paper-0000.txt").is_file()
    assert not list(another.iterdir())
    assert store.workspace_root(pid) == another.resolve()


def test_pagination_keeps_outside_symlink_hidden(fixture, tmp_path):
    c, _, root, pid = fixture
    external = tmp_path / "outside.txt"
    external.write_text("private synthetic", encoding="utf-8")
    try:
        (root / "link-outside.txt").symlink_to(external)
    except OSError:
        pytest.skip("symlink permission unavailable")
    res = c.get(f"/api/research/projects/{pid}/explorer", params={"q":"link-outside","limit":160})
    assert res.status_code == 200 and not any(x["name"]=="link-outside.txt" for x in res.json()["items"])
