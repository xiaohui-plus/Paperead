"""Bounded public web-RAG retrieval. Query only; no document upload, arbitrary fetch or credentials from users.

An operator may explicitly configure an authorized Tavily server account. Without it
the service honestly returns limited public-knowledge evidence, never simulated web hits.
"""
from __future__ import annotations

import asyncio
import html
import ipaddress
import json
import os
import re
import time
from collections import OrderedDict, deque
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

import httpx

MAX_QUERY=300
MAX_RESULTS=6
MAX_UPSTREAM=1024*1024
TAVILY_URL="https://api.tavily.com/search"
MAX_CACHE=96
WINDOW_CALLS=12

class SourceUnavailable(Exception):
    pass

def clean_text(value,limit):
    if not isinstance(value,str):
        return ""
    value=re.sub(r"<(?:script|style)\b[^>]*>.*?</(?:script|style)>"," ",value,flags=re.I|re.S)
    value=html.unescape(re.sub(r"<[^>]+>"," ",value))
    value=re.sub(r"[\x00-\x1f\x7f]+"," ",value)
    return " ".join(value.split())[:limit]

def safe_url(value):
    # Result URLs are only displayed/cited, never fetched by this service.
    if not isinstance(value,str) or len(value)>2048:
        return None
    try:
        parsed=urlsplit(value.strip())
        host=parsed.hostname or ""
        if parsed.scheme not in ("https","http") or not host or parsed.username or parsed.password or parsed.port not in (None,80,443):
            return None
        if host.lower().rstrip(".")=="localhost" or host.endswith((".local",".localhost",".internal")) or "." not in host:
            return None
        try:
            ip=ipaddress.ip_address(host)
            if not ip.is_global:return None
        except ValueError:
            pass
        return value.strip()
    except ValueError:
        return None

def evidence(title,url,snippet,source,**extra):
    t=clean_text(title,240);u=safe_url(url);s=clean_text(snippet,600)
    if not t or not u or len(s)<12:return None
    return {"title":t,"url":u,"snippet":s,"source":source,**extra}

def unique(rows,limit):
    seen=set();titles=set();out=[]
    for row in rows:
        if not row:continue
        key=row["url"].split("#",1)[0].rstrip("/")
        title=re.sub(r"\W+","",row["title"].casefold())
        if key in seen or title in titles:continue
        seen.add(key);titles.add(title);out.append(row)
        if len(out)>=limit:break
    return out

class PublicWebSearch:
    def __init__(self,data:Path):
        self.data=Path(data)
        self.cache=OrderedDict()
        self.inflight={}
        self.calls=deque()
        self.slots=asyncio.Semaphore(2)
        self.cooldown={}
        self.quota_lock=asyncio.Lock()

    @staticmethod
    def config():
        requested=os.getenv("PAPEREAD_RAG_PROVIDER","public").strip().lower()
        key=os.getenv("PAPEREAD_RAG_TAVILY_API_KEY","").strip()
        try:
            daily=max(0,min(1000,int(os.getenv("PAPEREAD_RAG_DAILY_LIMIT","30"))))
        except ValueError:
            daily=0
        return ("tavily",key,daily) if requested=="tavily" and key and daily else ("public","",0)

    async def reserve_tavily(self,max_daily):
        # Persist only UTC date and aggregate request counter, never the query/key.
        async with self.quota_lock:
            path=self.data/"rag-tavily-budget.json"
            stamp=datetime.now(timezone.utc).date().isoformat()
            try:
                item=json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
                count=int(item.get("count",0)) if item.get("date")==stamp else 0
                if count<0 or count>=max_daily:return False
                self.data.mkdir(parents=True,exist_ok=True)
                tmp=path.with_suffix(".tmp")
                tmp.write_text(json.dumps({"date":stamp,"count":count+1}),encoding="utf-8")
                os.replace(tmp,path)
                return True
            except (OSError,ValueError,TypeError):
                return False # fail closed: no uncontrolled paid quota consumption

    def available(self,host):
        return self.cooldown.get(host,0)<=time.monotonic()

    def failed(self,host,status=None,retry_after=None):
        delay=120
        if status==429:
            try:delay=max(60,min(3600,int(retry_after or 60)))
            except ValueError:delay=300
        elif status in (401,403):delay=300
        self.cooldown[host]=time.monotonic()+delay

    async def json_api(self,client,method,url,host,**kwargs):
        if not self.available(host):raise SourceUnavailable()
        # URLs are constants constructed by the caller; never follow redirects.
        try:
            async with client.stream(method,url,timeout=httpx.Timeout(7.0,connect=3.0),**kwargs) as response:
                if response.status_code!=200:
                    self.failed(host,response.status_code,response.headers.get("Retry-After"))
                    raise SourceUnavailable()
                body=bytearray()
                async for part in response.aiter_bytes():
                    if len(body)+len(part)>MAX_UPSTREAM:raise SourceUnavailable()
                    body.extend(part)
                result=json.loads(body)
                if not isinstance(result,dict):raise SourceUnavailable()
                return result
        except (httpx.HTTPError,ValueError):
            self.failed(host)
            raise SourceUnavailable() from None

    async def tavily(self,q,limit,client,key,max_daily):
        if not self.available("tavily") or not await self.reserve_tavily(max_daily):
            return []
        data=await self.json_api(client,"POST",TAVILY_URL,"tavily",
              headers={"Authorization":"Bearer "+key,"Content-Type":"application/json"},
              json={"query":q,"search_depth":"basic","max_results":limit,"include_answer":False,
                    "include_raw_content":False,"include_images":False,"auto_parameters":False})
        return unique([evidence(x.get("title"),x.get("url"),x.get("content"),"Tavily Web Search")
                       for x in data.get("results",[])[:20] if isinstance(x,dict)],limit)

    async def wiki(self,q,limit,client):
        lang="zh" if re.search(r"[\u4e00-\u9fff]",q) else "en"
        host=f"{lang}.wikipedia.org"
        data=await self.json_api(client,"GET",f"https://{host}/w/api.php",host,
              params={"action":"query","list":"search","srsearch":q,"srnamespace":"0","srlimit":limit,
                      "srprop":"snippet","format":"json","formatversion":"2","maxlag":"5"})
        out=[]
        for row in data.get("query",{}).get("search",[])[:limit]:
            if not isinstance(row,dict) or not isinstance(row.get("pageid"),int):continue
            out.append(evidence(row.get("title"),f"https://{host}/?curid={row['pageid']}",row.get("snippet"),
                                "Wikipedia ("+lang+") contributors",license="CC BY-SA 4.0"))
        return unique(out,limit)

    async def academic(self,q,source,limit,academic_search):
        results=await academic_search(q,source,limit)
        name={"openalex":"OpenAlex","europepmc":"Europe PMC","arxiv":"arXiv"}.get(source,source)
        rows=[]
        for row in results:
            if not isinstance(row,dict):continue
            url=row.get("url")
            if not safe_url(url) and isinstance(row.get("doi"),str):
                doi=row["doi"].removeprefix("https://doi.org/")
                if re.fullmatch(r"10\.\d{4,9}/[^\s]{1,190}",doi):url="https://doi.org/"+doi
            rows.append(evidence(row.get("title"),url,row.get("abstract"),name))
        return unique(rows,limit)

    async def retrieve(self,q,limit,client,academic_search):
        provider,key,daily=self.config()
        async with self.slots:
            if provider=="tavily":
                try:
                    rows=await asyncio.wait_for(self.tavily(q,limit,client,key,daily),timeout=8)
                    if rows:
                        return {"query":q,"results":rows,"provider":"Tavily","coverage":"web","error":None}
                except Exception:
                    pass
            # Public fallback uses official API results only. Wikipedia may be
            # unreachable; yield real academic evidence without pretending web scope.
            calls=[self.wiki(q,limit,client),
                   self.academic(q,"openalex",limit,academic_search),
                   self.academic(q,"europepmc",limit,academic_search)]
            tasks=[asyncio.create_task(c) for c in calls]
            try:
                done,pending=await asyncio.wait(tasks,timeout=9)
                groups=[]
                for task in tasks:
                    if task in done:
                        try:groups.append(task.result())
                        except Exception:groups.append([])
                    else:
                        groups.append([])
            finally:
                pending=[task for task in tasks if not task.done()]
                for task in pending:task.cancel()
                if pending:await asyncio.gather(*pending,return_exceptions=True)
            # Round-robin prioritizes encyclopedia and scholarly diversity when present.
            rows=[]
            for i in range(limit):
                for group in groups:
                    if i<len(group):rows.append(group[i])
            rows=unique(rows,limit)
            actual=list(dict.fromkeys(r["source"] for r in rows))
            return {"query":q,"results":rows,"provider":" / ".join(actual) if actual else "public-knowledge",
                    "coverage":"public-knowledge","error":None if rows else "公共知识源暂时没有可用证据，请稍后重试。",
                    "scope_note":"未配置或暂时不可用的全网搜索 API；本次只有公开知识源证据，不代表全网或实时信息。"}

    async def search(self,q,limit,client,academic_search):
        q=" ".join(q.split())
        limit=max(1,min(MAX_RESULTS,int(limit)))
        if not q or len(q)>MAX_QUERY:
            return {"query":q,"results":[],"provider":"public-knowledge","coverage":"public-knowledge",
                    "error":"请输入不超过300字的检索关键词。"}
        # Never retain obvious API keys accidentally pasted into a search query.
        if re.search(r"(?i)\b(?:api[_ -]?key|authorization|password)\s*[:=]\s*\S+|\b(?:sk|tvly)-[A-Za-z0-9_-]{16,}",q):
            return {"query":"","results":[],"provider":"public-knowledge","coverage":"public-knowledge",
                    "error":"检索关键词中疑似包含凭据，请移除后重试。"}
        config=self.config()[0]
        cache_key=(config,q.casefold(),limit)
        now=time.monotonic()
        cached=self.cache.get(cache_key)
        if cached and cached[0]>now:
            self.cache.move_to_end(cache_key)
            return {**cached[1],"query":q,"cached":True}
        task=self.inflight.get(cache_key)
        if task is None:
            while self.calls and self.calls[0]<now-60:self.calls.popleft()
            if len(self.calls)>=WINDOW_CALLS or len(self.inflight)>=6:
                return {"query":q,"results":[],"provider":"public-knowledge","coverage":"public-knowledge",
                        "error":"公共联网检索繁忙，请稍后重试。"}
            self.calls.append(now)
            task=asyncio.create_task(self.retrieve(q,limit,client,academic_search))
            self.inflight[cache_key]=task
            def finish(t):
                self.inflight.pop(cache_key,None)
                try:
                    data=t.result()
                    self.cache[cache_key]=(time.monotonic()+(300 if data["results"] else 60),data)
                    self.cache.move_to_end(cache_key)
                    while len(self.cache)>MAX_CACHE:self.cache.popitem(last=False)
                except (asyncio.CancelledError,Exception):pass
            task.add_done_callback(finish)
        try:
            data=await asyncio.wait_for(asyncio.shield(task),timeout=18)
            return {**data,"query":q,"cached":False}
        except (asyncio.TimeoutError,SourceUnavailable):
            return {"query":q,"results":[],"provider":"public-knowledge","coverage":"public-knowledge",
                    "error":"联网检索超时，请稍后重试。"}

    async def close(self):
        tasks=list(self.inflight.values())
        for t in tasks:t.cancel()
        if tasks:await asyncio.gather(*tasks,return_exceptions=True)
        self.inflight.clear()
