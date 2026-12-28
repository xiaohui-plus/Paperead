from pathlib import Path
from fastapi import FastAPI
from fastapi.testclient import TestClient
from server.research.store import ResearchStore
from server.research.tools_api import build_router

TOKEN = {"x-internal-token": "synthetic-native-token"}
SESSION = "session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"


def test_native_session_exact_mapping_and_dedup(tmp_path, monkeypatch):
    monkeypatch.setenv("PAPEREAD_INTERNAL_TOKEN", TOKEN["x-internal-token"])
    store = ResearchStore(tmp_path / "research")
    project = store.create_project("research", "synthetic")
    root = store.workspace_root(project["id"])
    app = FastAPI()
    app.include_router(build_router(store, None, lambda *a: {}, lambda a: a))
    with TestClient(app) as client:
        payload = {"sessionId": SESSION, "cwd": str(root), "source": "startup"}
        assert client.post("/internal/research/native/session", json=payload).status_code == 401
        response = client.post("/internal/research/native/session", headers=TOKEN, json=payload)
        assert response.json()["projectId"] == project["id"]
        assert store.get_session(SESSION)["project_id"] == project["id"]
        response = client.post("/internal/research/native/session", headers=TOKEN, json={**payload, "source":"resume"})
        assert response.json()["sessionId"] == SESSION
        frames = {"events": [
            {"seq": 1, "at": 123456, "type": "message.user", "text": "native prompt"},
            {"seq": 2, "at": 123457, "type": "turn.start", "turn": 1},
            {"seq": 3, "at": 123458, "type": "text.delta", "turn": 1, "text": "native answer"},
            {"seq": 4, "at": 123459, "type": "turn.end", "turn": 1},
        ]}
        path = f"/internal/research/native/sessions/{SESSION}/events"
        assert client.post(path, headers=TOKEN, json=frames).json()["accepted"] == 4
        assert client.post(path, headers=TOKEN, json=frames).json()["accepted"] == 4
        assert len(store.list_events(SESSION)) == 4
        other = tmp_path / "unbound"
        other.mkdir()
        assert client.post("/internal/research/native/session", headers=TOKEN, json={**payload, "cwd": str(other)}).status_code == 409
        assert client.post("/internal/research/native/session", headers=TOKEN, json={**payload, "sessionId": "b"*32, "cwd": str(other)}).status_code == 409
        store.delete_session(SESSION)
        assert client.post(path, headers=TOKEN, json=frames).status_code == 404
        assert client.post("/internal/research/native/session", headers=TOKEN, json={**payload, "source":"resume"}).status_code == 404


def test_duplicate_workspace_never_guessed(tmp_path):
    store=ResearchStore(tmp_path/"research")
    workspace=tmp_path/"shared"; workspace.mkdir()
    store.create_project("research","A",root_path=str(workspace))
    store.create_project("review","B",root_path=str(workspace))
    import pytest
    with pytest.raises(PermissionError):
        store.register_native_session("c"*32,str(workspace),"startup")
