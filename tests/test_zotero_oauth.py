"""Zotero OAuth 登录与「登录后从云端拉取」的回归。

不联网：OAuth 两端请求与 Web API 客户端都用桩替换，只验证
「签名 / 临时 token → verifier 换 Key → 写入配置」以及云端列表、PDF 拉取。
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest

from server import zotero_oauth, zotero_web

ITEMS = [
    {
        "key": "ABCD1234",
        "version": 7,
        "data": {
            "itemType": "journalArticle",
            "title": "Paper A",
            "creators": [{"firstName": "Ada", "lastName": "Lovelace"}],
            "date": "2026",
            "publicationTitle": "Journal of Tests",
            "DOI": "10.1000/test",
            "dateAdded": "2026-11-28T10:00:00Z",
            "collections": [],
        },
    },
    {
        "key": "PDF00001",
        "data": {
            "itemType": "attachment",
            "parentItem": "ABCD1234",
            "contentType": "application/pdf",
            "filename": "paper-a.pdf",
            "md5": "0123456789abcdef0123456789abcdef",
        },
    },
    {
        "key": "EFGH5678",
        "version": 3,
        "data": {
            "itemType": "journalArticle",
            "title": "Paper Without PDF",
            "date": "2025",
            "dateAdded": "2025-01-01T00:00:00Z",
        },
    },
]


@pytest.fixture()
def isolated(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    monkeypatch.delenv("PAPEREAD_ZOTERO_OAUTH_CLIENT_KEY", raising=False)
    monkeypatch.delenv("PAPEREAD_ZOTERO_OAUTH_CLIENT_SECRET", raising=False)
    monkeypatch.delenv("PAPEREAD_ZOTERO_OAUTH_CALLBACK", raising=False)
    monkeypatch.setenv("PAPEREAD_PORT", "17321")
    monkeypatch.setattr(zotero_oauth, "BUILTIN_CLIENT_KEY", "")
    monkeypatch.setattr(zotero_oauth, "BUILTIN_CLIENT_SECRET", "")
    zotero_oauth.reset_for_tests()
    zotero_web.reset_remote_cache()
    yield tmp_path
    zotero_oauth.reset_for_tests()
    zotero_web.reset_remote_cache()


def _save_client(tmp_path: Path) -> None:
    zotero_oauth.save_config(
        tmp_path,
        {"client_key": "client-key", "client_secret": "client-secret", "callback": ""},
    )


def test_oauth_base_string_sorts_and_encodes() -> None:
    params = {"oauth_nonce": "n", "b": "2", "oauth_consumer_key": "ck", "a": "1"}
    expected = (
        "POST&https%3A%2F%2Fexample.com%2Frequest&"
        "a%3D1%26b%3D2%26oauth_consumer_key%3Dck%26oauth_nonce%3Dn"
    )
    assert zotero_oauth.base_string(
        "POST", "https://example.com/request", params
    ) == expected


def test_oauth_signature_is_stable() -> None:
    params = {"oauth_consumer_key": "ck", "oauth_nonce": "fixed"}
    first = zotero_oauth.sign("POST", "https://example.com/request", params, "cs")
    second = zotero_oauth.sign("POST", "https://example.com/request", params, "cs")
    assert first == second
    assert first


def test_callback_defaults_to_sidecar_port(isolated: Path) -> None:
    assert zotero_oauth.callback_url(isolated) == (
        "http://127.0.0.1:17321/api/zotero/oauth/callback"
    )
    assert zotero_oauth.public_config(isolated)["configured"] is False


def test_builtin_oauth_app_works_without_data_config(tmp_path: Path) -> None:
    """正式安装包的数据目录没有 zotero-oauth.json，也应默认可用 OAuth 登录。"""
    assert zotero_oauth.public_config(tmp_path)["configured"] is True
    assert zotero_oauth.client_key(tmp_path) == zotero_oauth.BUILTIN_CLIENT_KEY
    assert zotero_oauth.client_secret(tmp_path) == zotero_oauth.BUILTIN_CLIENT_SECRET


def test_start_requires_oauth_app(isolated: Path) -> None:
    with pytest.raises(zotero_oauth.ZoteroOAuthError, match="还没有配置"):
        asyncio.run(zotero_oauth.start(isolated))


def test_start_returns_authorize_url_with_permissions(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _save_client(isolated)

    async def fake_post(url: str, params: dict[str, str]) -> dict[str, str]:
        assert url.endswith("/oauth/request")
        assert params["oauth_callback"].endswith("/api/zotero/oauth/callback")
        assert params["oauth_signature"]
        return {"oauth_token": "tmp-token", "oauth_token_secret": "tmp-secret"}

    monkeypatch.setattr(zotero_oauth, "_post_form", fake_post)

    row = asyncio.run(zotero_oauth.start(isolated))

    assert "oauth_token=tmp-token" in row["authorize_url"]
    assert "write_access=1" in row["authorize_url"]
    assert "library_access=1" in row["authorize_url"]
    assert row["callback"].endswith("/api/zotero/oauth/callback")


def test_finish_exchanges_verifier_and_saves_key(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _save_client(isolated)

    async def fake_post(url: str, params: dict[str, str]) -> dict[str, str]:
        if url.endswith("/oauth/request"):
            return {"oauth_token": "tmp-token", "oauth_token_secret": "tmp-secret"}
        assert url.endswith("/oauth/access")
        assert params["oauth_verifier"] == "verifier"
        assert params["oauth_token"] == "tmp-token"
        return {
            "oauth_token": "access-token",
            "oauth_token_secret": "API-KEY-1234",
            "userID": "42",
        }

    class FakeClient:
        def __init__(self, config: dict[str, Any]) -> None:
            self.config = config

        async def __aenter__(self) -> "FakeClient":
            return self

        async def __aexit__(self, *_exc: Any) -> None:
            return None

        async def verify(self) -> dict[str, str]:
            assert self.config["api_key"] == "API-KEY-1234"
            return {"username": "tester"}

    monkeypatch.setattr(zotero_oauth, "_post_form", fake_post)
    monkeypatch.setattr(zotero_web, "ZoteroWebClient", FakeClient)

    asyncio.run(zotero_oauth.start(isolated))
    row = asyncio.run(zotero_oauth.finish(isolated, "tmp-token", "verifier"))

    assert row["user_id"] == "42"
    config = zotero_web.load_config(isolated)
    assert config["api_key"] == "API-KEY-1234"
    assert config["user_id"] == "42"
    assert config["username"] == "tester"
    assert config["auth"] == "oauth"
    assert zotero_web.public_config(isolated)["configured"] is True


def test_finish_rejects_unknown_token(isolated: Path) -> None:
    _save_client(isolated)
    with pytest.raises(zotero_oauth.ZoteroOAuthError, match="授权已过期"):
        asyncio.run(zotero_oauth.finish(isolated, "unknown", "verifier"))


def test_disconnect_clears_key_but_keeps_oauth_app(isolated: Path) -> None:
    _save_client(isolated)
    zotero_web.save_config(
        isolated,
        {"api_key": "k", "user_id": "42", "username": "tester", "auth": "oauth"},
    )

    zotero_oauth.disconnect(isolated)

    config = zotero_web.load_config(isolated)
    assert config["api_key"] == ""
    assert config["username"] == ""
    assert zotero_oauth.public_config(isolated)["configured"] is True


class FakeRemoteClient:
    downloads: list[str] = []

    def __init__(self, config: dict[str, Any]) -> None:
        self.config = config

    async def __aenter__(self) -> "FakeRemoteClient":
        return self

    async def __aexit__(self, *_exc: Any) -> None:
        return None

    async def list_all(self, path: str, params: dict[str, Any] | None = None):
        assert path == "items"
        return ITEMS

    async def download_file(self, attachment_key: str) -> bytes:
        FakeRemoteClient.downloads.append(attachment_key)
        return b"%PDF-1.4 test"


class FakeStore:
    def __init__(self, rows: list[dict[str, Any]] | None = None) -> None:
        self.rows = list(rows or [])
        self.folders: list[dict[str, Any]] = []
        self.added: list[tuple[str, bytes, dict[str, Any]]] = []

    def list(self) -> list[dict[str, Any]]:
        return list(self.rows)

    def list_folders(self) -> list[dict[str, Any]]:
        return list(self.folders)

    def add(self, filename: str, blob: bytes, fields: dict[str, Any]) -> dict[str, Any]:
        row = {"id": f"p{len(self.added) + 1}", "filename": filename, **fields}
        self.rows.append(row)
        self.added.append((filename, blob, fields))
        return row


def _login(tmp_path: Path) -> None:
    zotero_web.save_config(
        tmp_path,
        {"api_key": "API-KEY-1234", "user_id": "42", "library_type": "user"},
    )


def test_remote_list_marks_imported_and_supports_search(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _login(isolated)
    monkeypatch.setattr(zotero_web, "ZoteroWebClient", FakeRemoteClient)
    store = FakeStore([{"id": "p0", "zotero_key": "EFGH5678", "project_id": None}])

    page = asyncio.run(
        zotero_web.list_remote_items(isolated, store, q="paper a", limit=1, start=0)
    )

    assert page["total"] == 1
    assert page["items"][0]["key"] == "ABCD1234"
    assert page["items"][0]["pdf"]["key"] == "PDF00001"
    assert page["items"][0]["imported"] is False

    imported = asyncio.run(
        zotero_web.list_remote_items(isolated, store, q="without", refresh=True)
    )
    assert imported["items"][0]["imported"] is True


def test_pull_remote_items_downloads_pdf(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _login(isolated)
    monkeypatch.setattr(zotero_web, "ZoteroWebClient", FakeRemoteClient)
    store = FakeStore()
    parsed: list[str] = []

    report = asyncio.run(
        zotero_web.pull_remote_items(
            isolated, store, parsed.append, ["ABCD1234", "EFGH5678"]
        )
    )

    assert report["imported"] == 1
    assert report["skipped"] == 1
    assert store.added[0][0] == "paper-a.pdf"
    assert store.added[0][2]["source_id"] == "zotero:ABCD1234"
    assert parsed == ["p1"]
    assert FakeRemoteClient.downloads[-1] == "PDF00001"


def test_remote_pdf_returns_attachment_bytes(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _login(isolated)
    monkeypatch.setattr(zotero_web, "ZoteroWebClient", FakeRemoteClient)

    blob, filename = asyncio.run(zotero_web.remote_pdf(isolated, "ABCD1234"))

    assert blob.startswith(b"%PDF")
    assert filename == "paper-a.pdf"


def test_remote_requires_login(isolated: Path) -> None:
    with pytest.raises(zotero_web.ZoteroWebError, match="还没有登录"):
        asyncio.run(zotero_web.list_remote_items(isolated, FakeStore()))

def test_oauth_routes_are_reachable(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """登录接口必须真实可访问：include_router 是延迟展开的，只看 app.routes 会误判。"""
    import importlib

    from fastapi.testclient import TestClient

    monkeypatch.setenv("PAPEREAD_TOKEN", "zotero-token")
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("PAPEREAD_MOCK", "1")
    monkeypatch.delenv("PAPEREAD_ZOTERO_OAUTH_CLIENT_KEY", raising=False)
    monkeypatch.delenv("PAPEREAD_ZOTERO_OAUTH_CLIENT_SECRET", raising=False)

    monkeypatch.setattr(zotero_oauth, "BUILTIN_CLIENT_KEY", "")
    monkeypatch.setattr(zotero_oauth, "BUILTIN_CLIENT_SECRET", "")

    import server.main as main

    importlib.reload(main)
    client = TestClient(main.app)
    headers = {"X-Paperead-Token": "zotero-token"}

    status = client.get("/api/zotero/oauth/status", headers=headers)
    assert status.status_code == 200
    body = status.json()
    assert body["oauth"]["configured"] is False
    assert body["oauth"]["callback"].endswith("/api/zotero/oauth/callback")

    started = client.post("/api/zotero/oauth/start", headers=headers)
    assert started.status_code == 400
    assert "OAuth" in started.json()["detail"]

    callback = client.get(
        "/api/zotero/oauth/callback?oauth_token=x&oauth_verifier=y", headers=headers
    )
    assert callback.status_code == 400
    assert "授权" in callback.text


def test_real_http_handshake_against_mock_server(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """走真实 httpx 请求（仅端点换成本机 mock），验证表单编码与 Key 落地。"""
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    _save_client(isolated)

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802 - http.server 固定命名
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length).decode()
            assert "oauth_signature=" in body
            if self.path.endswith("/oauth/request"):
                payload = "oauth_token=tmp-token&oauth_token_secret=tmp-secret"
            else:
                payload = (
                    "oauth_token=access-token&oauth_token_secret=API-KEY-1234"
                    "&userID=42"
                )
            data = payload.encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/x-www-form-urlencoded")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802 - http.server 固定命名
            if self.path == "/keys/current":
                data = json.dumps({"username": "tester"}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            self.send_response(404)
            self.end_headers()

        def log_message(self, *_args: Any) -> None:
            return None

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    monkeypatch.setenv("PAPEREAD_ZOTERO_OAUTH_BASE", base)
    monkeypatch.setenv("PAPEREAD_ZOTERO_WEB_BASE", base)
    try:
        started = asyncio.run(zotero_oauth.start(isolated))
        assert started["authorize_url"].startswith(f"{base}/oauth/authorize?")
        assert "oauth_token=tmp-token" in started["authorize_url"]

        row = asyncio.run(
            zotero_oauth.finish(isolated, "tmp-token", "verifier")
        )
        assert row["username"] == "tester"
        config = zotero_web.load_config(isolated)
        assert config["api_key"] == "API-KEY-1234"
        assert config["user_id"] == "42"
    finally:
        server.shutdown()
        server.server_close()
