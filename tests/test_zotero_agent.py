from pathlib import Path

import httpx
import pymupdf
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server import zotero_web
from server.research import zotero_api


def item(key, title, abstract="", collection="COLL0001", tags=()):
    return {"key": key, "data": {"key": key, "itemType": "journalArticle",
        "title": title, "abstractNote": abstract, "date": "2025",
        "DOI": "10.1234/example", "creators": [{"firstName": "A", "lastName": "Author"}],
        "collections": [collection], "tags": [{"tag": t} for t in tags]}}


@pytest.fixture
def fixture(tmp_path, monkeypatch):
    monkeypatch.setenv("PAPEREAD_INTERNAL_TOKEN", "internal-token")
    monkeypatch.setenv("PAPEREAD_ZOTERO_WEB_BASE", "https://api.zotero.org")
    zotero_web.reset_remote_cache()
    cfg = {"api_key": "synthetic-key-secret", "user_id": "123", "library_type": "user"}
    zotero_web.save_config(tmp_path, cfg)
    doc = pymupdf.open()
    for text in ["First page synthetic evidence.", "Second page independently verified evidence."]:
        doc.new_page().insert_text((40, 60), text)
    pdf = doc.tobytes()
    doc.close()
    first = item("ITEM0001", "Graph learning", "Predictive models of immune response", tags=["HCC"])
    second = item("ITEM0002", "Metadata only", "Other topic", collection="COLL0002")
    child = {"key": "ATT00001", "data": {"itemType": "attachment", "parentItem": "ITEM0001",
               "contentType": "application/pdf", "filename": "test.pdf", "md5": "123"}}
    requests = []
    flags = {"fail": False, "oversized": False}
    original = httpx.AsyncClient

    def respond(req):
        requests.append((req.method, req.url.path))
        assert req.method == "GET"
        assert req.headers["Zotero-API-Key"] == "synthetic-key-secret"
        path = req.url.path
        if flags["fail"]:
            return httpx.Response(403, text="synthetic-key-secret upstream debug private")
        if path.endswith("/collections"):
            return httpx.Response(200, json=[{"key": "COLL0001", "data": {"name": "Research",
                "parentCollection": False}}], headers={"Total-Results": "1"})
        if path.endswith("/items"):
            return httpx.Response(200, json=[first, second, child], headers={"Total-Results": "3"})
        if path.endswith("/items/ITEM0001"):
            return httpx.Response(200, json=first)
        if path.endswith("/items/ITEM0002"):
            return httpx.Response(200, json=second)
        if path.endswith("/ITEM0001/children"):
            return httpx.Response(200, json=[child])
        if path.endswith("/ITEM0002/children"):
            return httpx.Response(200, json=[])
        if path.endswith("/ATT00001/file"):
            return httpx.Response(200, content=pdf, headers={"Content-Length": str(
                zotero_api.MAX_PDF_BYTES + 1 if flags["oversized"] else len(pdf))})
        return httpx.Response(404)

    def client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(respond)
        return original(*args, **kwargs)

    monkeypatch.setattr(zotero_web.httpx, "AsyncClient", client)
    app = FastAPI()
    app.include_router(zotero_api.build_router(tmp_path))
    with TestClient(app, headers={"x-internal-token": "internal-token"}) as test:
        yield test, tmp_path, requests, flags, cfg
    zotero_web.reset_remote_cache()


BASE = "/internal/research/zotero"


def test_collection_search_and_cache(fixture):
    client, _, calls, _, _ = fixture
    assert client.get(BASE + "/collections").json()["collections"][0]["name"] == "Research"
    found = client.get(BASE + "/search", params={"q": "immune HCC", "collection": "COLL0001"}).json()
    assert found["total"] == 1
    row = found["results"][0]
    assert row["itemId"] == "zotero:user:123:ITEM0001"
    assert row["hasPdf"] and row["evidence"] == "metadata_only"
    assert "Predictive models" in row["abstract"]
    assert "synthetic-key-secret" not in str(found)
    assert client.get(BASE + "/search", params={"limit": 1}).json()["hasMore"]
    assert client.get(BASE + "/search", params={"start": 1, "limit": 1}).json()["total"] == 2
    assert sum(path.endswith("/items") for _, path in calls) == 1
    assert not any(path.endswith("/file") for _, path in calls)


def test_metadata_and_pdf_page(fixture):
    client, _, calls, _, _ = fixture
    item_id = "zotero:user:123:ITEM0001"
    meta = client.get(BASE + "/read", params={"itemId": item_id, "metadataOnly": True}).json()
    assert meta["evidence"] == "metadata_only"
    assert not any(path.endswith("/file") for _, path in calls)
    response = client.get(BASE + "/read", params={"itemId": item_id, "page": 2})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["evidence"] == "pdf_text" and body["pageCount"] == 2
    assert body["blocks"] == [{"page": 2, "text": "Second page independently verified evidence."}]
    assert client.get(BASE + "/read", params={"itemId": item_id, "page": 3}).status_code == 400
    no_pdf = client.get(BASE + "/read", params={"itemId": "zotero:user:123:ITEM0002"}).json()
    assert no_pdf["evidence"] == "metadata_only" and not no_pdf["hasPdf"] and no_pdf["blocks"] == []


def test_authentication_logout_and_scope(fixture):
    client, directory, calls, _, cfg = fixture
    assert client.get(BASE + "/search", headers={"x-internal-token": "wrong"}).status_code == 401
    assert not calls
    assert client.get(BASE + "/read", params={"itemId": "zotero:user:999:ITEM0001"}).status_code == 409
    assert client.get(BASE + "/read", params={"itemId": "zotero:user:123:../config"}).status_code == 400
    assert not calls
    assert client.get(BASE + "/search").status_code == 200
    zotero_web.save_config(directory, {**cfg, "api_key": ""})
    assert client.get(BASE + "/search").status_code == 409
    assert client.get(BASE + "/read", params={"itemId": "zotero:user:123:ITEM0001"}).status_code == 409


def test_error_redaction_and_size_limit(fixture):
    client, _, _, flags, _ = fixture
    flags["fail"] = True
    res = client.get(BASE + "/search")
    assert res.status_code == 403
    assert "synthetic-key-secret" not in res.text
    flags["fail"] = False
    flags["oversized"] = True
    res = client.get(BASE + "/read", params={"itemId": "zotero:user:123:ITEM0001"})
    assert res.status_code == 413


def test_credentials_do_not_share_cached_snapshot(fixture):
    client, directory, calls, flags, cfg = fixture
    assert client.get(BASE + "/search").status_code == 200
    assert zotero_web._credential_cache_key(cfg) != zotero_web._credential_cache_key({**cfg, "api_key": "another"})
    assert zotero_web._credential_cache_key(cfg) != zotero_web._credential_cache_key({**cfg, "library_type": "group", "group_id": "123"})
    flags["fail"] = True
    # A distinct account/key cannot retrieve prior cached metadata.
    zotero_web.save_config(directory, {**cfg, "user_id": "999"})
    assert client.get(BASE + "/search").status_code == 403


def test_scanned_page():
    doc = pymupdf.open()
    doc.new_page()
    result = zotero_api._extract(doc.tobytes(), 1, 6000, 1)
    doc.close()
    assert result["evidence"] == "no_extractable_text"
