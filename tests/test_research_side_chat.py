from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server.research import agent_client
from server.research.api import _AgentEventPump, build_router
from server.research.store import ResearchStore

@pytest.fixture
def side_fixture(tmp_path: Path, monkeypatch):
    store = ResearchStore(tmp_path / "research")
    project = store.create_project("research", "synthetic project")
    other_project = store.create_project("research", "unrelated project")
    main = store.create_session(project["id"], "main")
    side = store.create_session(project["id"], "side")
    foreign = store.create_session(other_project["id"], "foreign")
    calls = []

    async def ensure(session, cwd):
        calls.append(("ensure", session))

    async def command(session, line):
        calls.append(("command", session, line))
        return {"name": "permission", "kind": "success", "text": "preset read-only"}

    async def pump(self, session, cwd):
        calls.append(("pump", session))

    async def send(session, text, cwd):
        calls.append(("send", session, text))

    async def approval(session, request, outcome):
        calls.append(("approval", session, request, outcome))

    monkeypatch.setattr(agent_client, "ensure_session", ensure)
    monkeypatch.setattr(agent_client, "run_command", command)
    monkeypatch.setattr(_AgentEventPump, "restart", pump)
    monkeypatch.setattr(agent_client, "send_message", send)
    monkeypatch.setattr(agent_client, "respond_approval", approval)
    app = FastAPI()
    app.include_router(build_router(store))
    with TestClient(app) as client:
        yield store, client, main["id"], side["id"], foreign["id"], calls


def send_side(client, side, main):
    return client.post(f"/api/research/sessions/{side}/messages", json={
        "text": "quick independent question", "mode": "standard",
        "scope": "workspace", "sideChat": True, "contextSessionId": main,
    })


def test_side_chat_visible_context_readonly_and_main_unchanged(side_fixture):
    store, client, main, side, foreign, calls = side_fixture
    for event in (
        {"type": "message.user", "text": "main original question"},
        {"type": "turn.start", "turn": 1},
        {"type": "reasoning.delta", "turn": 1, "text": "hidden reasoning marker"},
        {"type": "tool.end", "turn": 1, "result": "private tool marker"},
        {"type": "text.delta", "turn": 1, "text": "visible assistant "},
        {"type": "text.delta", "turn": 1, "text": "answer"},
        {"type": "turn.end", "turn": 1},
        {"type": "message.user", "text": "currently running task"},
        {"type": "turn.start", "turn": 2},
        {"type": "text.delta", "turn": 2, "text": "unfinished reply marker"},
    ):
        store.append_event(main, event)
    main_before = store.list_events(main)
    main_row = store.get_session(main)
    res = send_side(client, side, main)
    assert res.status_code == 202, res.text
    assert calls[:3] == [("ensure", side), ("command", side, "/permission read-only"), ("pump", side)]
    _, sid, agent_text = calls[3]
    assert sid == side
    assert "main original question" in agent_text
    assert "visible assistant answer" in agent_text
    assert "currently running task" in agent_text
    assert "quick independent question" in agent_text
    assert "hidden reasoning marker" not in agent_text
    assert "private tool marker" not in agent_text
    assert "unfinished reply marker" not in agent_text
    assert store.list_events(main) == main_before
    assert store.get_session(main) == main_row
    event = store.list_events(side)[0]
    assert event["text"] == "quick independent question"
    assert event["scope"] == "readonly" and event["sideChat"] is True
    assert event["contextSessionId"] == main
    assert event["contextMessages"] == 3
    assert store.last_message_is_side_chat(side)
    # Side-only explicit approval escalation is blocked; normal main approval is unchanged.
    assert client.post(f"/api/research/sessions/{side}/approvals/a1", json={"outcome": "allowed-once"}).status_code == 403
    assert client.post(f"/api/research/sessions/{main}/approvals/a2", json={"outcome": "allowed-once"}).status_code == 200
    assert ("approval", main, "a2", "allowed-once") in calls


def test_side_chat_rejects_other_project_and_self(side_fixture):
    store, client, main, side, foreign, calls = side_fixture
    assert send_side(client, side, foreign).status_code == 403
    assert send_side(client, side, side).status_code == 400
    assert store.list_events(side) == [] and calls == []


def test_side_chat_permission_failure_never_dispatches(side_fixture, monkeypatch):
    store, client, main, side, foreign, calls = side_fixture

    async def bad_command(session, line):
        calls.append(("command", session, line))
        return {"name": "permission", "kind": "success", "text": "preset workspace-write"}

    monkeypatch.setattr(agent_client, "run_command", bad_command)
    res = send_side(client, side, main)
    assert res.status_code == 503
    assert calls == [("ensure", side), ("command", side, "/permission read-only")]
    assert store.list_events(main) == []
    assert store.list_events(side)[0]["text"] == "quick independent question"
