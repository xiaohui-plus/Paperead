import asyncio
import json
from pathlib import Path

import httpx
import pytest

from server.public_web_search import PublicWebSearch, evidence, safe_url

def test_safe_citations_and_plain_snippets():
    assert safe_url("https://example.org/article")
    assert not safe_url("http://127.0.0.1/private")
    assert not safe_url("https://user:secret@example.org/")
    assert not safe_url("javascript:alert(1)")
    assert not safe_url("https://machine.local/doc")
    got=evidence("<b>Title</b>","https://example.org","<script>bad()</script> Actual public source excerpt.","Test")
    assert got["title"]=="Title" and "bad()" not in got["snippet"]
    assert not evidence("Title","https://example.org","", "Test")

@pytest.mark.asyncio
async def test_public_fallback_real_schema_and_cache(tmp_path,monkeypatch):
    monkeypatch.setenv("PAPEREAD_RAG_PROVIDER","public")
    calls=[]
    async def handler(request):
        calls.append(str(request.url))
        assert request.url.host=="en.wikipedia.org" and request.url.path=="/w/api.php"
        assert request.url.params["srsearch"]=="graph network"
        return httpx.Response(200,json={"query":{"search":[{"pageid":7,"title":"Graph network","snippet":"A graph network <span>models</span> connected entities."}]}})
    async def academic(q,source,limit):
        assert q=="graph network" and source in ("openalex","europepmc")
        return [{"title":source+" article","url":"https://example.org/"+source,"abstract":"This abstract supplies relevant public evidence."}]
    rag=PublicWebSearch(tmp_path)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler),follow_redirects=False) as client:
        results=await asyncio.gather(rag.search("graph network",5,client,academic),rag.search("graph network",5,client,academic))
        assert results[0]["coverage"]=="public-knowledge" and results[0]["error"] is None
        assert len(results[0]["results"])==3
        assert results[0]["results"][0]["url"]=="https://en.wikipedia.org/?curid=7"
        assert "Wikipedia" in results[0]["provider"] and "OpenAlex" in results[0]["provider"]
        assert len(calls)==1
        cache=await rag.search("graph network",5,client,academic)
        assert cache["cached"] is True and len(calls)==1
    assert not list(tmp_path.iterdir()),"Fallback must not persist search queries"
    await rag.close()

@pytest.mark.asyncio
async def test_authorized_tavily_only_keyed_and_budget_persisted(tmp_path,monkeypatch):
    monkeypatch.setenv("PAPEREAD_RAG_PROVIDER","tavily")
    monkeypatch.setenv("PAPEREAD_RAG_TAVILY_API_KEY","test-not-a-real-key")
    monkeypatch.setenv("PAPEREAD_RAG_DAILY_LIMIT","1")
    requests=[]
    async def handler(request):
        requests.append(request.url.host)
        if request.url.host=="api.tavily.com":
            assert request.headers["Authorization"]=="Bearer test-not-a-real-key"
            payload=json.loads(request.content)
            assert payload["query"]=="first explicit query" and payload["search_depth"]=="basic"
            assert payload["include_raw_content"] is False and payload["include_answer"] is False
            return httpx.Response(200,json={"results":[{"title":"Public page","url":"https://example.org/source","content":"Real mock web evidence about the explicit query."}]})
        return httpx.Response(503)
    async def academic(*args):
        return [{"title":"Academic paper","url":"https://example.org/paper","abstract":"Public abstract from limited academic source."}]
    rag=PublicWebSearch(tmp_path)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler),follow_redirects=False) as client:
        web=await rag.search("first explicit query",5,client,academic)
        assert web["coverage"]=="web" and web["provider"]=="Tavily" and web["results"][0]["url"]=="https://example.org/source"
        limited=await rag.search("second explicit query",5,client,academic)
        assert limited["coverage"]=="public-knowledge" and "OpenAlex" in limited["provider"]+str(limited["results"])
        assert requests.count("api.tavily.com")==1
        budget=json.loads((tmp_path/"rag-tavily-budget.json").read_text())
        assert set(budget)=={"date","count"} and budget["count"]==1
        new_process=PublicWebSearch(tmp_path)
        assert not await new_process.reserve_tavily(1)
    await rag.close()

@pytest.mark.asyncio
async def test_no_fake_results_and_credential_rejection(tmp_path,monkeypatch):
    monkeypatch.setenv("PAPEREAD_RAG_PROVIDER","public")
    async def handler(request):return httpx.Response(429,headers={"Retry-After":"120"})
    async def academic(*args):raise TimeoutError()
    rag=PublicWebSearch(tmp_path)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        denied=await rag.search("API_KEY=private-secret-value",5,client,academic)
        assert not denied["results"] and denied["query"]=="" and denied["error"]
        result=await rag.search("public query",5,client,academic)
        assert result["results"]==[] and result["error"]
        assert not rag.available("en.wikipedia.org")
    await rag.close()

@pytest.mark.asyncio
async def test_global_budget_and_bounded_results(tmp_path,monkeypatch):
    monkeypatch.setenv("PAPEREAD_RAG_PROVIDER","public")
    rag=PublicWebSearch(tmp_path)
    async def fake(q,limit,*args):
        return {"query":q,"results":[],"provider":"public-knowledge","coverage":"public-knowledge","error":"not found"}
    monkeypatch.setattr(rag,"retrieve",fake)
    for i in range(12):await rag.search(f"query {i}",50,None,None)
    denied=await rag.search("different query",5,None,None)
    assert "繁忙" in denied["error"] and len(rag.calls)==12
    await rag.close()
