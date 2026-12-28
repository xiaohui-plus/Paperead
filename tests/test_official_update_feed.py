import asyncio
import importlib
import json
import httpx
import pytest


@pytest.fixture
def main(tmp_path, monkeypatch):
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("PAPEREAD_CONFIG_DIR", str(tmp_path / "config"))
    module = importlib.import_module("server.main")
    monkeypatch.setattr(module, "_update_cache", {"checked_at": 0.0, "payload": None})
    monkeypatch.setattr(module, "__version__", "0.2.51")
    return module


def manifest(url=None, version="0.2.52"):
    return {"version": version, "platforms": {"windows-x86_64": {
        "url": url or f"https://paperead.cn/updates/stable/artifacts/v{version}/Paperead_{version}_x64-setup.exe",
        "signature": "synthetic-only-not-used-to-install"}}, "notes": "fixture"}


def stub(main, monkeypatch, responses):
    calls = []
    class Client:
        def __init__(self, **kwargs): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *args): pass
        async def get(self, url, **kwargs):
            calls.append((url, kwargs.get("follow_redirects")))
            result = responses.pop(0)
            if isinstance(result, Exception): raise result
            return result
    monkeypatch.setattr(main.httpx, "AsyncClient", Client)
    return calls


def test_official_manifest_entrypoint(main, monkeypatch):
    calls = stub(main, monkeypatch, [httpx.Response(200,json=manifest())])
    result = asyncio.run(main.check_update(force=True))
    assert result["has_update"] and result["latest"] == "0.2.52"
    assert result["source"] == main.UPDATE_ENDPOINTS[0]
    assert calls == [(main.UPDATE_ENDPOINTS[0], False)]


@pytest.mark.parametrize("offline", [httpx.Response(404), httpx.ConnectError("offline")])
def test_only_missing_or_unreachable_uses_gitee(main, monkeypatch, offline):
    legacy = manifest("https://gitee.com/deng_xiaohui/paperead/releases/download/v0.2.52/Paperead_0.2.52_x64-setup.exe")
    calls = stub(main, monkeypatch, [offline,httpx.Response(200,json=legacy)])
    result = asyncio.run(main.check_update(force=True))
    assert result["has_update"] and result["source"] == main.UPDATE_ENDPOINTS[1]
    assert calls == [(main.UPDATE_ENDPOINTS[0],False),(main.UPDATE_ENDPOINTS[1],True)]


@pytest.mark.parametrize("response", [
    httpx.Response(503), httpx.Response(403), httpx.Response(302),
    httpx.Response(200,content=b"<html>not a manifest</html>"),
    httpx.Response(200,json={}),
    httpx.Response(200,json=manifest("https://paperead.cn/updates/test/Paperead_0.2.52_x64-setup.exe")),
    httpx.Response(200,json=manifest("http://paperead.cn/updates/stable/artifacts/v0.2.52/Paperead_0.2.52_x64-setup.exe")),
])
def test_official_gate_is_not_a_fallback(main, monkeypatch, response):
    calls = stub(main, monkeypatch, [response])
    result = asyncio.run(main.check_update(force=True))
    assert not result["has_update"] and result["error"]
    assert len(calls)==1


def test_no_downgrade(main, monkeypatch):
    stub(main, monkeypatch,[httpx.Response(200,json=manifest(version="0.2.50"))])
    assert not asyncio.run(main.check_update(force=True))["has_update"]


def test_existing_gitee_manifest_may_reference_fixed_github_repo(main, monkeypatch):
    legacy = manifest("https://github.com/xiaohui-plus/Paperead/releases/download/v0.2.52/Paperead_0.2.52_x64-setup.exe")
    calls = stub(main, monkeypatch, [httpx.Response(404),httpx.Response(200,json=legacy)])
    result = asyncio.run(main.check_update(force=True))
    assert result["has_update"] and result["source"] == main.UPDATE_ENDPOINTS[1] and len(calls)==2


def test_gitee_manifest_cannot_reference_unrelated_github_repo(main, monkeypatch):
    legacy = manifest("https://github.com/another/another/releases/download/v0.2.52/Paperead_0.2.52_x64-setup.exe")
    calls = stub(main, monkeypatch, [httpx.Response(404),httpx.Response(200,json=legacy)])
    result = asyncio.run(main.check_update(force=True))
    assert not result["has_update"] and result["error"] and len(calls)==2
