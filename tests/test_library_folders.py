from __future__ import annotations

import json
from pathlib import Path

import pytest
import pymupdf

from server.store import (
    FolderExistsError,
    FolderNameError,
    LibraryStore,
)


def _paper(
    paper_id: str,
    *,
    folder_id: str | None = None,
    project_id: str | None = None,
) -> dict:
    row = {
        "id": paper_id,
        "title": f"Paper {paper_id}",
        "authors": "",
        "filename": f"{paper_id}.pdf",
        "pages": 1,
        "size": 1024,
        "created_at": 1,
        "status": "ready",
        "error": "",
        "translated": 0,
        "blocks": 0,
    }
    if folder_id:
        row["folder_id"] = folder_id
    if project_id:
        row["project_id"] = project_id
    return row


def _seed(store: LibraryStore, rows: list[dict]) -> None:
    store.index.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")


def test_folder_lifecycle_and_counts(tmp_path: Path):
    store = LibraryStore(tmp_path / "lib")
    _seed(store, [_paper("p1"), _paper("p2")])

    folder = store.create_folder("免疫治疗")
    assert folder["name"] == "免疫治疗"
    assert folder["paper_count"] == 0
    assert store.list_folders()[0]["paper_count"] == 0

    moved = store.move_paper("p1", folder["id"])
    assert moved is not None
    assert moved["folder_id"] == folder["id"]
    assert store.list_folders()[0]["paper_count"] == 1

    renamed = store.rename_folder(folder["id"], "肿瘤免疫")
    assert renamed is not None
    assert renamed["name"] == "肿瘤免疫"
    assert renamed["paper_count"] == 1

    deleted = store.delete_folder(folder["id"])
    assert deleted == {"ok": True, "moved": 1}
    assert store.list_folders() == []
    assert store.get("p1") is not None
    assert store.get("p1").get("folder_id") is None


def test_folder_name_validation_and_duplicate(tmp_path: Path):
    store = LibraryStore(tmp_path / "lib")

    with pytest.raises(FolderNameError):
        store.create_folder("   ")
    with pytest.raises(FolderNameError):
        store.create_folder("x" * 41)

    first = store.create_folder("免疫治疗")
    with pytest.raises(FolderExistsError):
        store.create_folder("  免疫治疗  ")

    same = store.rename_folder(first["id"], "免疫治疗")
    assert same is not None and same["name"] == "免疫治疗"

    other = store.create_folder("CRISPR")
    with pytest.raises(FolderExistsError):
        store.rename_folder(other["id"], "免疫治疗")


def test_move_to_missing_folder_and_missing_paper(tmp_path: Path):
    store = LibraryStore(tmp_path / "lib")
    _seed(store, [_paper("p1")])

    with pytest.raises(LookupError):
        store.move_paper("p1", "f_missing")
    assert store.move_paper("missing", None) is None


def test_project_papers_do_not_count_in_folders(tmp_path: Path):
    store = LibraryStore(tmp_path / "lib")
    folder = store.create_folder("免疫治疗")
    _seed(
        store,
        [
            _paper("p1", folder_id=folder["id"]),
            _paper("p2", folder_id=folder["id"], project_id="pr_1"),
        ],
    )

    folders = store.list_folders()
    assert folders[0]["paper_count"] == 1
    assert [row["id"] for row in store.list()] == ["p1"]

from fastapi.testclient import TestClient

import server.main as main


@pytest.fixture()
def api(tmp_path: Path, monkeypatch):
    store = LibraryStore(tmp_path / "api-lib")
    monkeypatch.setattr(main, "store", store)
    monkeypatch.setattr(main, "TOKEN", "")

    async def _noop(_paper_id: str, _vision_config=None) -> None:
        return None

    monkeypatch.setattr(main, "_parse_task", _noop)
    with TestClient(main.app) as client:
        yield client, store


def test_api_folder_crud_and_paper_move(api):
    client, store = api
    _seed(store, [_paper("p1")])

    created = client.post("/api/folders", json={"name": "免疫治疗"})
    assert created.status_code == 201
    folder = created.json()
    assert folder["paper_count"] == 0

    listed = client.get("/api/folders")
    assert listed.status_code == 200
    assert listed.json()["folders"][0]["id"] == folder["id"]

    renamed = client.patch(
        f"/api/folders/{folder['id']}",
        json={"name": "肿瘤免疫"},
    )
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "肿瘤免疫"

    moved = client.patch(
        "/api/papers/p1/folder",
        json={"folder_id": folder["id"]},
    )
    assert moved.status_code == 200
    assert moved.json()["folder_id"] == folder["id"]
    assert client.get("/api/papers").json()["papers"][0]["folder_id"] == folder["id"]

    deleted = client.delete(f"/api/folders/{folder['id']}")
    assert deleted.status_code == 200
    assert deleted.json() == {"ok": True, "moved": 1}
    assert client.get("/api/papers").json()["papers"][0].get("folder_id") is None


def test_api_errors(api):
    client, _ = api
    assert client.post("/api/folders", json={"name": "  "}).status_code == 400

    first = client.post("/api/folders", json={"name": "免疫治疗"}).json()
    assert client.post("/api/folders", json={"name": "免疫治疗"}).status_code == 409
    assert client.patch(
        "/api/folders/missing", json={"name": "x"}
    ).status_code == 404
    assert client.delete("/api/folders/missing").status_code == 404
    assert client.patch(
        "/api/papers/missing/folder", json={"folder_id": first["id"]}
    ).status_code == 404
    assert client.patch(
        "/api/papers/p1/folder", json={"folder_id": "f_missing"}
    ).status_code == 404


def test_upload_into_folder(api):
    client, store = api
    folder = client.post("/api/folders", json={"name": "免疫治疗"}).json()
    with pymupdf.open() as document:
        document.new_page().insert_text((40, 40), "Folder upload fixture")
        payload = document.tobytes()

    res = client.post(
        "/api/papers/upload",
        files=[("files", ("paper.pdf", payload, "application/pdf"))],
        data={"folder_id": folder["id"]},
    )
    assert res.status_code == 200
    added = res.json()["added"]
    assert len(added) == 1
    assert added[0]["folder_id"] == folder["id"]
    assert store.get(added[0]["id"])["folder_id"] == folder["id"]

    missing = client.post(
        "/api/papers/upload",
        files=[("files", ("paper.pdf", payload, "application/pdf"))],
        data={"folder_id": "f_missing"},
    )
    assert missing.status_code == 404
