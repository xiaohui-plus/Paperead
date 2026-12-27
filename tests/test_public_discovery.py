import asyncio
import json
import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

# No live external provider calls or user library in unit tests.
os.environ.setdefault("PAPEREAD_DISCOVERY_DATA", str(Path.cwd()/".tmp"/"public-discovery-test-data"))
from server import public_discovery as d
from paperead.scholar.models import Paper
from paperead.scholar.search import SearchResult

PATH="docs/AAAI2026/3d_vision/synthetic.md"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(d.catalog,"_items",[{"path":PATH,"conference":"AAAI2026","field":"3d_vision","slug":"synthetic","title":"Synthetic"}])
    monkeypatch.setattr(d.catalog,"ensure",lambda:{"state":"ready","phase":"ready","total":1,"percent":100,"updated_at":3,"error":"","stale":False})
    monkeypatch.setattr(d,"queue_daily",lambda:None)
    with TestClient(d.app) as c:
        yield c


def test_only_public_routes_and_params(client):
    assert client.get("/health").json()["version"]==1
    assert client.post("/notes/import",json={"path":"D:/private"}).status_code==404
    assert client.get("/notes/online",params={"path":"../../secret.md"}).status_code==400
    assert client.get("/notes/online",params={"path":"docs/AAAI2026/3d_vision/missing.md"}).status_code==404
    assert client.get("/scholar/paper",params={"id":"arxiv:https://127.0.0.1"}).status_code==400
    assert client.get("/scholar/fulltext",params={"doi":"https://127.0.0.1"}).status_code==400
    assert client.get("/scholar/search",params={"q":"graph","source":"https://local"}).status_code==400
    assert client.get("/scholar/search",params={"q":"graph","page":300}).status_code==422
    assert client.post("/notes/catalog/descriptions",json={"paths":[PATH]*31}).status_code==400
    assert client.post("/api/config/scholar",json={"s2ApiKey":"private"}).status_code==404


def test_public_notes_attribution_and_render_conversion(client,monkeypatch):
    html='''<nav>PRIVATE_NAVIGATION</nav><article class="md-content__inner md-typeset"><h1>Test note<a class="headerlink" href="#x">¶</a></h1><p>Public educational summary.</p><script>LEAK_SCRIPT</script><a href="https://arxiv.org/abs/2401.00001">Paper</a></article>'''
    parser=d.PublishedArticle();parser.feed(html);md=parser.markdown()
    assert md.startswith("# Test note") and "Public educational summary" in md
    assert "PRIVATE_NAVIGATION" not in md and "LEAK_SCRIPT" not in md and "¶" not in md
    async def note(*args,**kwargs):return md
    monkeypatch.setattr(d,"fetch_note_text",note)
    result=client.get("/notes/online",params={"path":PATH})
    assert result.status_code==200
    n=result.json()["note"]
    assert n["id"].startswith("n_") and n["license"]=="CC BY-NC-SA 4.0"
    assert "github.com/M0rtzz/paper-notes/blob/main/docs/" in n["source_url"] and n["paper_id"] is None
    assert "creative commons" not in n["source_url"] and n["license_url"].startswith("https://creativecommons.org")
    assert client.get("/notes/online",params={"path":PATH}).json()["cached"] is True
    c=client.get("/notes/catalog",params={"limit":20})
    assert c.status_code==200 and c.json()["items"][0]["source_url"]==n["source_url"]
    assert client.get("/notes/catalog/overview").json()["total"]==1


def test_scholar_response_shape_and_cors(client,monkeypatch):
    async def search(data):
        return SearchResult([Paper(id="arxiv:2401.00001",source="arxiv",title="Graph test")],1,None),data.q,False
    monkeypatch.setattr(d.scholar_search,"search",search)
    r=client.get("/scholar/search",params={"q":"graph"},headers={"Origin":"tauri://localhost"})
    assert r.status_code==200 and r.headers["access-control-allow-origin"]=="*"
    assert r.json()["papers"][0]["title"]=="Graph test" and r.json()["error"] is None
    monkeypatch.setattr(d.scholar_search,"unavailable_sources",lambda:{"core":"needs API"})
    assert "core" in client.get("/scholar/sources").json()["disabled"]
    preflight=client.options("/notes/catalog/descriptions",headers={"Origin":"http://localhost","Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"content-type"})
    assert preflight.status_code==200

def test_lifespan_restores_desktop_modules(monkeypatch):
    monkeypatch.setattr(d,"queue_daily",lambda:None)
    monkeypatch.setattr(d.catalog,"ensure",lambda:{"state":"ready"})
    original=(d.scholar_http.fetch_once,d.scholar_search.to_english_query,d.scholar_http.cache,d.scholar_daily._cache_dir)
    with TestClient(d.app):
        assert d.scholar_http.fetch_once is d.bounded_fetch_once
        assert d.scholar_http.cache is d.scholar_search.cache and d.scholar_http.cache is not original[2]
    assert (d.scholar_http.fetch_once,d.scholar_search.to_english_query,d.scholar_http.cache,d.scholar_daily._cache_dir)==original

def test_snapshot_catalog_and_body_never_request_upstream(client,monkeypatch,tmp_path):
    import sqlite3
    from collections import OrderedDict
    from server.public_note_snapshot import PublicNoteSnapshot, build_payload, SNAPSHOT_NAME
    raw = "---\ntitle: Original Paper Title\ndescription: \u8fd9\u662f\u6e90\u7b14\u8bb0\u81ea\u5e26\u7684\u4e2d\u6587\u7b80\u4ecb\uff0c\u4e0d\u9700\u7f51\u7edc\u8bf7\u6c42\u3002\n---\n# Original Paper Title\n\n## \u4e00\u53e5\u8bdd\u603b\u7ed3\n\n\u6b63\u6587\u7ed3\u6784\u5b8c\u6574\uff0c\u7528\u4e8e\u672c\u5730\u5feb\u901f\u52a0\u8f7d\u3002"
    revision="a"*40
    desc,title,body,size=build_payload(PATH,raw,revision)
    conn=sqlite3.connect(tmp_path/SNAPSHOT_NAME)
    conn.execute("CREATE TABLE notes(path TEXT PRIMARY KEY, description TEXT, title TEXT, body BLOB, body_size INTEGER)")
    conn.execute("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT)")
    conn.execute("INSERT INTO notes VALUES(?,?,?,?,?)",(PATH,desc,title,body,size))
    conn.executemany("INSERT INTO meta VALUES(?,?)", [("schema","1"),("count","1"),("descriptions","1"),("chinese_descriptions","1"),("revision",revision)])
    conn.commit();conn.close()
    monkeypatch.setattr(d,"snapshot",PublicNoteSnapshot(tmp_path))
    monkeypatch.setattr(d,"notes_cache",OrderedDict())
    monkeypatch.setattr(d,"notes_cache_bytes",0)
    async def no_network(*args,**kwargs):
        pytest.fail("preloaded notes must never make an upstream request")
    monkeypatch.setattr(d,"fetch_note_text",no_network)
    catalog=client.get("/notes/catalog").json()
    assert catalog["items"][0]["description"]==desc and catalog["items"][0]["title"]=="Original Paper Title"
    field=client.get("/notes/catalog/field",params={"conference":"AAAI2026","field":"3d_vision"}).json()
    assert field["items"][0]["description"]==desc
    assert client.post("/notes/catalog/descriptions",json={"paths":[PATH]}).json()["descriptions"][PATH]==desc
    response=client.get("/notes/online",params={"path":PATH}).json()
    assert response["cached"] is True and response["snapshot"] is True
    assert response["note"]["description"]==desc and response["note"]["source_revision"]==revision
    assert response["note"]["blocks"] and response["note"]["license"]=="CC BY-NC-SA 4.0"
    assert client.get("/health").json()["snapshot_chinese"]==1
    assert client.get("/notes/online",params={"path":"docs/AAAI2026/3d_vision/private.md"}).status_code==404


def test_pdf_endpoint_uses_known_note_only(client,monkeypatch):
    from fastapi.responses import Response
    called=[]
    async def get(path):
        called.append(path)
        d.require_known_path(path)
        return {"note":{"id":"synthetic","blocks":[]}}
    async def relay(note,directory):
        assert note["id"]=="synthetic"
        return Response(b"%PDF-1.7\n%%EOF\n",media_type="application/pdf")
    monkeypatch.setattr(d,"get_note",get)
    monkeypatch.setattr(d,"relay_public_pdf",relay)
    res=client.get("/notes/pdf",params={"path":PATH},headers={"Origin":"http://tauri.localhost"})
    assert res.status_code==200 and res.content.startswith(b"%PDF-")
    assert res.headers["access-control-allow-origin"]=="*" and res.headers["cache-control"]=="no-store"
    assert client.get("/notes/pdf",params={"path":"../../secret.md"}).status_code==400
    assert client.get("/notes/pdf",params={"path":"docs/AAAI2026/3d_vision/private.md"}).status_code==404


def test_web_rag_endpoint_cors_and_query_only(client,monkeypatch):
    async def fake(q,limit,client,academic):
        assert q=="explicit user query" and limit==5
        return {"query":q,"results":[{"title":"Source","url":"https://example.org","snippet":"Actual mock evidence.","source":"OpenAlex"}],
                "provider":"OpenAlex","coverage":"public-knowledge","error":None}
    monkeypatch.setattr(d.web_rag,"search",fake)
    r=client.get("/web/search",params={"q":"explicit user query"},headers={"Origin":"http://tauri.localhost"})
    assert r.status_code==200 and r.headers["access-control-allow-origin"]=="*" and r.headers["cache-control"]=="no-store"
    assert r.json()["results"][0]["url"]=="https://example.org"
    assert client.get("/web/search",params={"q":"x","limit":100}).status_code==422
    post=client.post("/web/search",json={"q":"explicit user query","limit":5},headers={"Origin":"http://tauri.localhost"})
    assert post.status_code==200 and post.headers["access-control-allow-origin"]=="*" and post.headers["cache-control"]=="no-store"
    assert client.post("/web/search",json={"q":"explicit user query","pdf":"private"}).status_code==400
    assert client.post("/web/search",json={"q":"x","limit":100}).status_code==400
    assert client.post("/web/search",json={"q":"x"*5000}).status_code==413
