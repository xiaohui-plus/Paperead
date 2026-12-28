from fastapi import FastAPI
from fastapi.testclient import TestClient
from server.research import agent_client
from server.research.api import build_router
from server.research.store import ResearchStore


def test_official_search_filters_unknown_and_archived_sessions(monkeypatch, tmp_path):
    store = ResearchStore(tmp_path / "research")
    a = store.create_project("research", "A")
    b = store.create_project("review", "B")
    first = store.create_session(a["id"], "English title")
    second = store.create_session(b["id"], "中文标题")
    async def agent(path, payload, **kwargs):
        assert path == "/v1/session-search"
        assert set(payload["sessionIds"]) == {first["id"], second["id"]}
        return {"items": [{"sessionId": "unrelated-native", "snippet": "secret"}, {"sessionId": first["id"], "snippet": "中文内容"}], "complete": True}
    monkeypatch.setattr(agent_client, "post_json", agent)
    app = FastAPI()
    app.include_router(build_router(store))
    with TestClient(app) as client:
        data = client.get("/api/research/session-search", params={"q": "中文"}).json()
    assert [row["id"] for row in data["items"]] == [first["id"], second["id"]]
    assert data["fullText"] is True
    assert data["items"][0]["snippet"] == "中文内容"


def test_offline_title_fallback(monkeypatch, tmp_path):
    store = ResearchStore(tmp_path / "research")
    project = store.create_project("research", "project")
    row = store.create_session(project["id"], "Scientific Review")
    async def agent(*args, **kwargs):
        raise agent_client.AgentUnavailable("offline")
    monkeypatch.setattr(agent_client, "post_json", agent)
    app = FastAPI()
    app.include_router(build_router(store))
    with TestClient(app) as client:
        result = client.get("/api/research/session-search", params={"q": "review"}).json()
    assert result["items"][0]["id"] == row["id"]
    assert result["fullText"] is False
