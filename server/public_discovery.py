"""Paperead public discovery sidecar. No personal library or user credentials. Public-only bounded PDF relay.

Run independently of the local reader on a loopback socket. Public upstreams only.
"""
from __future__ import annotations

import asyncio
import hashlib
from html.parser import HTMLParser
import json
import logging
import os
import re
import tempfile
import time
from collections import OrderedDict
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlsplit, urljoin

import httpx
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware

from paperead.notes_import import NOTE_LICENSE, NOTE_ORIGIN, NOTE_SOURCE, parse_note
from paperead.scholar import daily as scholar_daily
from paperead.scholar import http as scholar_http
from paperead.scholar import search as scholar_search
from paperead.scholar.http import FriendlyError
from server.notes_catalog import NotesCatalog, _items_from_entries, TREE_URL, GITEE_CATALOG_URL
from server.notes_terms import expand_query
from server.public_web_search import PublicWebSearch
from server.public_note_snapshot import PublicNoteSnapshot
from server.public_note_pdf import relay as relay_public_pdf

DATA = Path(os.environ.get("PAPEREAD_DISCOVERY_DATA", "/var/lib/paperead-discover-v1"))
MAX_NOTE_BYTES = 512 * 1024
CATALOG_MAX_BYTES = 14 * 1024 * 1024
MAX_RESPONSE_BYTES = 6 * 1024 * 1024
LICENSE = {"source": NOTE_SOURCE, "license": NOTE_LICENSE, "license_url": "https://creativecommons.org/licenses/by-nc-sa/4.0/",
           "origin": NOTE_ORIGIN, "attribution": "Paper Notes / zhaoyang97 and M0rtzz repository contributors",
           "changes": "Markdown parsed to structured reading blocks; metadata and short excerpts; no claim of authorship.",
           "noncommercial": True}
NOTES = ("https://cdn.jsdelivr.net/gh/M0rtzz/paper-notes@main/", "https://raw.githubusercontent.com/M0rtzz/paper-notes/main/")
SCHOLAR_HOSTS = {"export.arxiv.org", "arxiv.org", "eutils.ncbi.nlm.nih.gov", "api.openalex.org", "www.ebi.ac.uk",
                 "api.unpaywall.org", "api.semanticscholar.org", "api.core.ac.uk"}
PATH_RE = re.compile(r"^docs/[A-Z]{2,8}\d{4}/[a-z0-9_-]{1,72}/[^/\\:\x00-\x1f]{1,220}\.md$")
PAPER_ID_RE = re.compile(r"^(?:arxiv:(?:\d{4}\.\d{4,5}|[a-zA-Z.-]+/\d{7})(?:v\d+)?|openalex:W\d{1,20}|pubmed:\d{1,15}|europepmc:[A-Z]{1,10}/[a-zA-Z0-9_.-]{1,64}|semanticscholar:[a-fA-F0-9]{40}|core:\d{1,20})$")
DOI_RE = re.compile(r"^10\.\d{4,9}/[^\s\x00-\x1f]{1,180}$", re.I)
log = logging.getLogger("paperead.public_discovery")
# Never log search terms, upstream URLs, API tokens or submitted paths in this public service.

def canonical_note(path: str) -> bool:
    return isinstance(path, str) and len(path) <= 256 and bool(PATH_RE.fullmatch(path)) and ".." not in path and not path.endswith("/index.md")

def note_link(path: str) -> str:
    return NOTE_ORIGIN + "/blob/main/" + quote(path, safe="/")

def limited_text(url: str, cap: int, timeout: float) -> str:
    with httpx.Client(timeout=timeout, follow_redirects=False, trust_env=False) as client:
        original=url
        for _ in range(2):
            with client.stream("GET", url, headers={"User-Agent": "Paperead discovery/1"}) as r:
                if r.status_code in (301,302,307,308):
                    nxt=urljoin(url,r.headers.get("location",""));parsed=urlsplit(nxt)
                    if original!=GITEE_CATALOG_URL or parsed.scheme!="https" or parsed.hostname!="raw.giteeusercontent.com" or parsed.path!="/deng_xiaohui/paperead/raw/master/notes-catalog.json":
                        raise ValueError("unexpected public catalog redirect")
                    url=nxt
                    continue
                r.raise_for_status()
                out=bytearray()
                for part in r.iter_bytes():
                    if len(out)+len(part)>cap:
                        raise ValueError("public catalog response too large")
                    out.extend(part)
                return out.decode("utf-8-sig")
    raise ValueError("public catalog redirect limit")

class PublicCatalog(NotesCatalog):
    # Only the project public curated tree, not desktop mirrors or private directories.
    def _fetch(self):
        for url, key in ((GITEE_CATALOG_URL, "items"), (TREE_URL, "tree")):
            try:
                payload = json.loads(limited_text(url, CATALOG_MAX_BYTES, 15))
                rows = [row for row in _items_from_entries(payload.get(key)) if canonical_note(row["path"])]
                if rows:
                    return rows[:35000]
            except Exception:
                continue
        raise RuntimeError("公共笔记目录暂时无法更新，保留缓存")

# Fixed deployment directory, no client-selected input paths.
catalog = PublicCatalog(DATA)
web_rag = PublicWebSearch(DATA)
snapshot = PublicNoteSnapshot(DATA)
upstream_slots = asyncio.Semaphore(3)
note_slots = asyncio.Semaphore(2)
provider_next: dict[str, float] = {}
provider_lock = asyncio.Lock()
provider_cooldown: dict[str, float] = {}
outbound: httpx.AsyncClient | None = None
notes_cache: OrderedDict[str, tuple[float, dict, int]] = OrderedDict()
notes_cache_bytes = 0
desc_cache: OrderedDict[str, tuple[float, str]] = OrderedDict()
note_inflight: dict[str, asyncio.Task] = {}
overview_cache: tuple[float, dict] = (0, {})
daily_retry_after = 0.0
daily_task: asyncio.Task | None = None

async def polite(host: str, gap: float):
    async with provider_lock:
        now = time.monotonic()
        if provider_cooldown.get(host, 0) > now:
            raise FriendlyError("来源正在限流，请稍后重试。", False)
        when = max(now, provider_next.get(host, now))
        # Avoid unbounded queues when the upstream is busy.
        if when - now > 5:
            raise FriendlyError("公共检索服务繁忙，请稍后重试。", False)
        provider_next[host] = when + gap
    await asyncio.sleep(max(0, when-time.monotonic()))

def pause_provider(host: str, response: httpx.Response):
    try:
        retry = int(response.headers.get("retry-after", "60"))
    except ValueError:
        retry = 60
    provider_cooldown[host] = time.monotonic() + max(30, min(3600, retry))

async def bounded_fetch_once(url: str, timeout: float = 12, headers=None) -> httpx.Response:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.hostname not in SCHOLAR_HOSTS or parsed.username or parsed.password or parsed.port not in (None, 443):
        raise FriendlyError("不支持该公共数据源。", False)
    host = parsed.hostname
    assert outbound is not None
    async with upstream_slots:
        await polite(host, 3 if host == "export.arxiv.org" else 1.1 if host in ("api.semanticscholar.org", "api.core.ac.uk") else .45)
        async with outbound.stream("GET", url, headers=headers, timeout=min(10.0, timeout)) as response:
            if response.status_code == 429:
                pause_provider(host, response)
                raise FriendlyError("来源正在限流，请稍后重试。", False)
            if 300 <= response.status_code < 400:
                raise FriendlyError("公共来源暂时重定向，无法检索。", False)
            out = bytearray()
            async for part in response.aiter_bytes():
                if len(out) + len(part) > MAX_RESPONSE_BYTES:
                    raise FriendlyError("公共来源响应过大，请缩小搜索范围。", False)
                out.extend(part)
            headers_out={k:v for k,v in response.headers.items() if k.lower() not in ("content-encoding","content-length","transfer-encoding")}
            return httpx.Response(response.status_code, headers=headers_out, content=bytes(out), request=response.request)

async def local_keyword_translation(q: str):
    # No undocumented translation website, no user model keys, no model call.
    # Use the existing offline bilingual vocabulary only if every Chinese term maps.
    if not re.search(r"[\u4e00-\u9fff]", q):
        return q, False
    concepts = expand_query(q).concepts
    words = []
    for concept in concepts:
        valid = [v for v in concept.terms if v and not re.search(r"[\u4e00-\u9fff]", v)]
        if concept.chinese and not valid:
            return q, False
        words.append(valid[0] if valid else concept.source)
    translated = " ".join(words)[:300]
    return (translated, translated != q) if translated else (q, False)

def get_cached_desc(path: str) -> str:
    item = desc_cache.get(path)
    if not item or item[0] <= time.monotonic():
        return ""
    desc_cache.move_to_end(path)
    return item[1]

def put_desc(path: str, text: str):
    desc_cache[path] = (time.monotonic() + (86400 if text else 180), text[:400])
    desc_cache.move_to_end(path)
    while len(desc_cache) > 4000:
        desc_cache.popitem(last=False)

def note_cache_get(path: str):
    item = notes_cache.get(path)
    if item and item[0] > time.monotonic():
        notes_cache.move_to_end(path)
        return item[1]
    return None

def note_cache_put(path: str, value: dict):
    global notes_cache_bytes
    size = len(json.dumps(value, ensure_ascii=False).encode("utf-8"))
    if size > 2 * MAX_NOTE_BYTES:
        raise HTTPException(413, "公开笔记过大，请访问原始页面阅读。")
    old = notes_cache.pop(path, None)
    if old:
        notes_cache_bytes -= old[2]
    notes_cache[path] = (time.monotonic() + 86400, value, size)
    notes_cache_bytes += size
    while notes_cache_bytes > 20 * 1024 * 1024 or len(notes_cache) > 200:
        _, item = notes_cache.popitem(last=False)
        notes_cache_bytes -= item[2]

def valid_paths():
    return {row["path"] for row in catalog._items}

def require_known_path(path: str):
    if not canonical_note(path):
        raise HTTPException(400, "笔记路径不合法。")
    if path not in valid_paths():
        raise HTTPException(404, "此笔记不在公共授权目录中。")

class PublishedArticle(HTMLParser):
    """Extract only the upstream MkDocs article; do not replicate menus or scripts."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.active=False;self.skip=[];self.parts=[];self.links=[]
    def handle_starttag(self, tag, attrs):
        attrs=dict(attrs)
        if tag=="article" and "md-content__inner" in attrs.get("class",""):
            self.active=True;return
        if not self.active:return
        if self.skip:
            if tag not in ("br","img","meta","link","input","hr"):self.skip.append(tag)
            return
        if tag in ("script","style","nav","button") or "headerlink" in attrs.get("class",""):
            self.skip.append(tag);return
        if re.fullmatch(r"h[1-6]",tag):self.parts.append("\n\n"+"#"*int(tag[1])+" ")
        elif tag in ("p","div","section","blockquote","table","tr"):self.parts.append("\n\n")
        elif tag=="li":self.parts.append("\n- ")
        elif tag in ("td","th"):self.parts.append(" | ")
        elif tag=="br":self.parts.append("\n")
        elif tag=="a":
            href=attrs.get("href","")
            self.links.append(href if href.startswith(("https://","http://")) else "")
            if self.links[-1]:self.parts.append("[")
        elif tag=="pre":self.parts.append("\n\n~~~\n")
    def handle_endtag(self, tag):
        if self.skip:
            if tag==self.skip[-1]:self.skip.pop()
            return
        if tag=="article":
            self.active=False;return
        if not self.active:return
        if tag=="a" and self.links:
            href=self.links.pop()
            if href:self.parts.append("]("+href+")")
        elif tag=="pre":self.parts.append("\n~~~\n")
        elif tag in ("p","li","tr") or re.fullmatch(r"h[1-6]",tag):self.parts.append("\n")
    def handle_data(self,data):
        if self.active and not self.skip:self.parts.append(data)
    def markdown(self):
        return re.sub(r"\n{3,}","\n\n","".join(self.parts)).strip()

async def published_note(path: str):
    # The fork's published site is an official public source named in its README.
    # Use HTML article fallback when GitHub raw/CDN cannot reach the server.
    assert outbound is not None
    url="https://m0rtzz.github.io/paper-notes/"+quote(path[len("docs/"):-len(".md")],safe="/")+"/"
    host="m0rtzz.github.io"
    async with note_slots:
        await polite(host,.55)
        async with outbound.stream("GET",url,timeout=7) as response:
            if response.status_code==429:
                pause_provider(host,response)
                raise HTTPException(429,"公共笔记来源正在限流。")
            response.raise_for_status()
            raw=bytearray()
            async for part in response.aiter_bytes():
                if len(raw)+len(part)>MAX_NOTE_BYTES:
                    raise HTTPException(413,"公开笔记过大，请访问原始页面阅读。")
                raw.extend(part)
    parser=PublishedArticle()
    parser.feed(raw.decode("utf-8",errors="replace"))
    text=parser.markdown()
    if not text.startswith("#") or len(text)<80:
        raise ValueError("public article missing")
    return text

async def fetch_note_text(path: str, prefix=False):
    assert outbound is not None
    cap = 8192 if prefix else MAX_NOTE_BYTES
    try:
        text=await published_note(path)
        return text[:cap] if prefix else text
    except HTTPException as exc:
        if exc.status_code in (413,429):
            raise
    except Exception:
        pass
    for base in NOTES:
        url = base + quote(path, safe="/")
        host = urlsplit(url).hostname
        try:
            async with note_slots:
                await polite(host, .55)
                extra = {"Range": "bytes=0-8191"} if prefix else {}
                async with outbound.stream("GET", url, headers=extra, timeout=6) as response:
                    if response.status_code == 429:
                        pause_provider(host, response)
                        # No alternative request to evade the provider limit.
                        break
                    if response.status_code not in (200, 206):
                        continue
                    raw = bytearray()
                    async for part in response.aiter_bytes():
                        if len(raw)+len(part)>cap:
                            if not prefix:
                                raise HTTPException(413, "公开笔记过大，请访问原始页面阅读。")
                            raw.extend(part[:cap-len(raw)]);break
                        raw.extend(part)
                        if prefix and len(raw)>=cap:
                            break
                    text = raw.decode("utf-8-sig", errors="replace")
                    if text.lstrip().startswith(("---", "#")):
                        return text
        except HTTPException:
            raise
        except Exception:
            continue
    raise HTTPException(502, "公共笔记暂时无法加载，可访问原始页面。")

def parse_public_note(path: str, text: str):
    rel = path[len("docs/"):]
    # Parse only a validated public markdown path in a private temporary directory.
    with tempfile.TemporaryDirectory(prefix="paperead-discover-") as tmp:
        root = Path(tmp)
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True);target.write_text(text, encoding="utf-8")
        result = parse_note(target, root=root).to_dict()
    result.update(LICENSE)
    result.update({"id": "n_"+hashlib.sha1(rel.encode("utf-8")).hexdigest()[:12],
                   "source_url":note_link(path), "paper_id":None})
    return result

def note_excerpt(text: str):
    from paperead.notes_import import _parse_front_matter, _blocks_from_body, _strip_noise
    info, body = _parse_front_matter(text)
    for key in ("description","summary","abstract"):
        val = info.get(key)
        if isinstance(val,str) and val.strip():
            return val.strip()[:400]
    for block in _blocks_from_body(_strip_noise(body)):
        if block.kind != "para":
            continue
        clean = re.sub(r"https?://\S+|<[^>]+>|!\[[^\]]*\]\([^)]*\)", "", block.text)
        clean = re.sub(r"\[([^]]+)\]\([^)]*\)",r"\1",clean)
        clean = " ".join(clean.replace("**","").split())
        if len(clean)>=20:
            return clean[:260]
    return ""

async def fetch_note(path: str):
    text = await fetch_note_text(path)
    result = await asyncio.to_thread(parse_public_note,path,text)
    if not result.get("blocks"):
        raise HTTPException(502,"公开笔记没有正文。")
    note_cache_put(path,result)
    put_desc(path,result.get("description") or note_excerpt(text))
    return result

async def get_note(path: str):
    require_known_path(path)
    item = note_cache_get(path)
    if item:
        return {"note":item,"cached":True}
    # The immutable public snapshot has pre-rendered bodies. No upstream request
    # or parsing is necessary for a curated note already present on disk.
    stored = await asyncio.to_thread(snapshot.note, path)
    if stored is not None:
        note_cache_put(path, stored)
        return {"note":stored,"cached":True,"snapshot":True}
    task = note_inflight.get(path)
    if task is None:
        task = asyncio.create_task(fetch_note(path));note_inflight[path]=task
        task.add_done_callback(lambda t: (note_inflight.pop(path,None), None if t.cancelled() else t.exception()))
    return {"note":await asyncio.shield(task),"cached":False}

def decorate(data):
    items = data.get("items", [])
    saved = snapshot.summaries([row["path"] for row in items])
    for row in items:
        path=row["path"]
        cached=saved.get(path)
        # Use the original source title and authored Chinese description when
        # available instead of the slug or a cache that only warms on click.
        row.update({"description":cached[0] if cached else get_cached_desc(path),
                    "source_url":note_link(path),"license":NOTE_LICENSE,"origin":NOTE_ORIGIN})
        if cached and cached[1]:
            row["title"] = cached[1]
    return {**data,"attribution":LICENSE}

async def daily_warm():
    global daily_retry_after
    try:
        await scholar_daily.prefetch_daily()
    except Exception:
        daily_retry_after = time.monotonic()+300

def queue_daily():
    global daily_task
    if (daily_task is None or daily_task.done()) and daily_retry_after <= time.monotonic():
        daily_task = asyncio.create_task(daily_warm())

@asynccontextmanager
async def lifespan(app):
    global outbound
    DATA.mkdir(parents=True,exist_ok=True)
    catalog.ensure()
    # Only the isolated service lifetime alters these shared module defaults;
    # importing the module alone for regression tests does not touch desktop transport.
    previous=(scholar_http.fetch_once,scholar_search.fetch_once,scholar_search.to_english_query,
              scholar_http.cache,scholar_search.cache)
    daily_names=("_cache_dir","_day_date","_day_papers","_day_fetched_at","_day_from_cache","_pool_task")
    previous_daily={name:getattr(scholar_daily,name) for name in daily_names}
    gate_names=("_gate_lock","_gate_loop","_gate_last")
    previous_gate={name:getattr(scholar_http,name) for name in gate_names}
    previous_pubmed=scholar_search._pubmed_last
    loggers=[logging.getLogger("httpx"),logging.getLogger("paperead.scholar")]
    old_levels=[logger.level for logger in loggers]
    loggers[0].setLevel(logging.WARNING);loggers[1].setLevel(logging.CRITICAL)
    scholar_http.fetch_once=bounded_fetch_once
    scholar_search.fetch_once=bounded_fetch_once
    scholar_search.to_english_query=local_keyword_translation
    scholar_daily.configure_cache_dir(DATA/"daily")
    scholar_http.cache=scholar_http.RequestCache(max_entries=18)
    scholar_search.cache=scholar_http.cache
    outbound=httpx.AsyncClient(follow_redirects=False,trust_env=False,
                               headers={"User-Agent":scholar_http.USER_AGENT,"Accept":"*/*"},
                               limits=httpx.Limits(max_connections=6,max_keepalive_connections=3))
    queue_daily()
    try:
        yield
    finally:
        if daily_task:
            daily_task.cancel()
            await asyncio.gather(daily_task,return_exceptions=True)
        await web_rag.close()
        await outbound.aclose()
        scholar_http.fetch_once,scholar_search.fetch_once,scholar_search.to_english_query,scholar_http.cache,scholar_search.cache=previous
        for name,value in previous_daily.items():
            setattr(scholar_daily,name,value)
        for name,value in previous_gate.items():
            setattr(scholar_http,name,value)
        scholar_search._pubmed_last=previous_pubmed
        for logger,level in zip(loggers,old_levels):
            logger.setLevel(level)

app=FastAPI(title="Paperead Public Discovery",docs_url=None,redoc_url=None,openapi_url=None,lifespan=lifespan)
app.add_middleware(CORSMiddleware,allow_origins=["*"],allow_methods=["GET","POST","OPTIONS"],allow_headers=["Content-Type"],allow_credentials=False,max_age=600)

@app.middleware("http")
async def limits(request:Request,call_next):
    if len(request.url.query)>16000:
        from fastapi.responses import JSONResponse
        return JSONResponse({"detail":"请求参数过大。"},status_code=413)
    # Preserve cacheable public GETs in browser; no shared query cache / user identifiers.
    response=await call_next(request)
    response.headers["X-Content-Type-Options"]="nosniff"
    response.headers["Cache-Control"]="no-store" if request.url.path in ("/scholar/search","/web/search") or request.url.path == "/notes/pdf" else "public, max-age=60"
    return response

@app.get("/health")
def health():
    return {"version":1,"service":"paperead-discovery","catalog_total":catalog.status()["total"],**snapshot.info()}

@app.get("/notes/catalog")
def notes_catalog(conference:str=Query("",max_length=16),field:str=Query("",max_length=72),q:str=Query("",max_length=300),
                  limit:int=Query(60,ge=1,le=100),offset:int=Query(0,ge=0,le=35000)):
    status=catalog.ensure()
    data=catalog.list(conference=conference,field=field,query=q,limit=limit,offset=offset)
    return decorate({**status,**data,"conferences":catalog.conferences(),"fields":catalog.fields(conference)})

@app.get("/notes/catalog/overview")
def notes_overview():
    global overview_cache
    status=catalog.ensure()
    if overview_cache[0]!=status["updated_at"] or not overview_cache[1]:
        overview_cache=(status["updated_at"],catalog.overview())
    return {"status":status,**overview_cache[1],"attribution":LICENSE}

@app.get("/notes/catalog/field")
def notes_field(conference:str=Query("",max_length=16),field:str=Query("",max_length=72),
                limit:int=Query(30,ge=1,le=100),offset:int=Query(0,ge=0,le=35000)):
    catalog.ensure()
    data=catalog.list(conference=conference,field=field,limit=limit,offset=offset)
    return decorate({**data,"across":catalog.field_across(field),"themes":catalog.themes(conference,field)})

async def get_desc_one(path):
    if path in desc_cache and desc_cache[path][0]>time.monotonic():
        return get_cached_desc(path)
    try:
        text=await fetch_note_text(path,True);desc=note_excerpt(text)
    except Exception:
        desc=""
    put_desc(path,desc)
    return desc

async def descriptions(paths):
    if not isinstance(paths,list) or len(paths)>30 or any(not canonical_note(p) for p in paths):
        raise HTTPException(400,"笔记列表无效，最多30条公共目录路径。")
    known=valid_paths()
    wanted=list(dict.fromkeys(p for p in paths if p in known))
    saved = await asyncio.to_thread(snapshot.summaries, wanted)
    out={p:saved[p][0] if p in saved else get_cached_desc(p) for p in wanted}
    # Snapshot-covered notes do not make an upstream request, even if an
    # author provided no synopsis. New catalog items retain bounded fallback.
    missing=[p for p in wanted if p not in saved and not out[p] and (p not in desc_cache or desc_cache[p][0]<=time.monotonic())][:12]
    tasks={p:asyncio.create_task(get_desc_one(p)) for p in missing}
    if tasks:
        done,pending=await asyncio.wait(tasks.values(),timeout=9)
        for p,task in tasks.items():
            if task in done and not task.cancelled():
                out[p]=task.result()
            elif task in pending:
                task.cancel()
        if pending:
            await asyncio.gather(*pending,return_exceptions=True)
    return {"descriptions":out,"attribution":LICENSE}

@app.get("/notes/catalog/descriptions")
async def notes_desc(paths:str=Query("",max_length=8000)):
    return await descriptions(paths.split(",") if paths else [])

@app.post("/notes/catalog/descriptions")
async def notes_desc_post(request:Request):
    raw=await request.body()
    if len(raw)>16000:
        raise HTTPException(413,"笔记列表过大。")
    try:
        payload=json.loads(raw)
    except ValueError:
        raise HTTPException(400,"笔记列表无效。")
    return await descriptions(payload.get("paths") if isinstance(payload,dict) else None)

@app.get("/notes/online")
async def notes_online(path:str=Query(...,max_length=256)):
    return await get_note(path)

@app.get("/notes/pdf")
async def notes_pdf(path:str=Query(...,max_length=256)):
    note = (await get_note(path))["note"]
    return await relay_public_pdf(note, DATA)


def unavailable_public_sources():
    disabled=scholar_search.unavailable_sources()
    if "core" in disabled:
        disabled["core"]="公共服务器尚未授权 CORE 数据源。"
    # The official server's keyless Semantic Scholar endpoint returned 429 in
    # actual testing. Do not repeatedly hit the anonymous pool or evade limits.
    if not scholar_search.s2_api_key():
        disabled["semanticscholar"]="公共服务器尚未配置 Semantic Scholar API Key，匿名接口目前限流。"
    hosts={"arxiv":"export.arxiv.org","pubmed":"eutils.ncbi.nlm.nih.gov","openalex":"api.openalex.org",
           "europepmc":"www.ebi.ac.uk","preprints":"www.ebi.ac.uk","semanticscholar":"api.semanticscholar.org","core":"api.core.ac.uk"}
    for source,host in hosts.items():
        if provider_cooldown.get(host,0)>time.monotonic():
            disabled.setdefault(source,"来源正在限流，请稍后重试。")
    return disabled

@app.get("/scholar/sources")
async def sources():
    return {"disabled": unavailable_public_sources()}

def safe_paper(p):
    row=p.to_dict()
    for key in ("url","pdf_url","html_url"):
        val=row.get(key)
        if val and (not val.startswith("https://") or len(val)>2048):
            row[key]=None if key!="url" else ""
    row["abstract"]=str(row.get("abstract") or "")[:16000]
    row["authors"]=row.get("authors",[])[:100]
    return row

@app.get("/scholar/search")
async def search(q:str=Query("",max_length=300),source:str=Query("arxiv"),sort:str=Query("rel"),page:int=Query(0,ge=0,le=50),
                 field:str=Query("all"),phrase:bool=False,category:str|None=Query(None,max_length=60),
                 from_year:int|None=Query(None,ge=1000,le=2200),to_year:int|None=Query(None,ge=1000,le=2200),
                 per_page:int=Query(20,ge=10,le=30)):
    if source not in scholar_search.SOURCE_KEYS or sort not in scholar_search.SORT_KEYS or field not in scholar_search.FIELD_KEYS:
        raise HTTPException(400,"数据源、排序或字段无效。")
    if category and not re.fullmatch(r"[a-zA-Z0-9.-]{1,60}",category):
        raise HTTPException(400,"学科分类无效。")
    if from_year and to_year and from_year>to_year:
        raise HTTPException(400,"年份范围无效。")
    empty={"papers":[],"total":0,"page_limit":None,"used_query":q,"translated":False}
    if not q.strip():
        return {**empty,"error":"请输入检索关键词。"}
    disabled=unavailable_public_sources()
    if source in disabled:
        return {**empty,"error":disabled[source]}
    try:
        data=scholar_search.SearchInput(q=q,source=source,sort=sort,page=page,field=field,phrase=phrase,category=category,
                                        from_year=from_year,to_year=to_year,per_page=per_page)
        result,used,translated=await asyncio.wait_for(scholar_search.search(data),timeout=18)
        return {"papers":[safe_paper(p) for p in result.papers],"total":result.total,"page_limit":result.page_limit,
                "used_query":used,"translated":translated,"error":None}
    except FriendlyError as exc:
        return {**empty,"error":exc.message}
    except Exception:
        return {**empty,"error":"公共检索服务暂时不可用，请稍后重试或切换来源。"}

@app.get("/scholar/daily")
async def daily(round:int=Query(0,ge=0,le=1000000)):
    queue_daily()
    if daily_retry_after<=time.monotonic():
        try:
            data=await asyncio.wait_for(scholar_daily.get_daily(round),timeout=16)
            return data
        except Exception:
            pass
    # Previous public recommendation pool is clearly dated; not falsely shown as today's.
    today=scholar_daily._today_key()
    for path in sorted((DATA/"daily").glob("*.json"),reverse=True)[:12]:
        date=path.name.split("_")[0]
        if date==today:
            continue
        record=scholar_daily._read_day_cache(date)
        if record:
            papers,fetched_at=record
            ranked=scholar_daily._usable_queue(scholar_daily.rank_daily(papers,datetime.now(timezone.utc),scholar_daily.hash_seed(date),limit=len(papers)))
            return {"papers":[safe_paper(p) for p in scholar_daily.daily_batch(ranked,round)],"date":date,"pool_size":len(ranked),
                    "from_cache":True,"fetched_at":fetched_at,"stale":True,"error":None}
    return {"papers":[],"date":today,"pool_size":0,"error":"推荐内容正在加载或公共来源暂时不可用，请稍后重试。"}

@app.get("/scholar/paper")
async def paper(id:str=Query(...,min_length=3,max_length=200)):
    if not PAPER_ID_RE.fullmatch(id):
        raise HTTPException(400,"公共文献标识无效。")
    try:
        result=await asyncio.wait_for(scholar_search.get_paper(id),timeout=18)
    except Exception:
        raise HTTPException(502,"文献详情暂时不可用。")
    if not result:
        raise HTTPException(404,"没有找到这篇文献。")
    return safe_paper(result)

@app.get("/scholar/fulltext")
async def fulltext(doi:str=Query(...,min_length=3,max_length=200)):
    bare=re.sub(r"^https?://(?:dx\.)?doi\.org/","",doi,flags=re.I)
    if not DOI_RE.fullmatch(bare):
        raise HTTPException(400,"DOI 无效。")
    try:
        result=await asyncio.wait_for(scholar_search.find_free_full_text(bare),timeout=12)
        for key in ("pdf_url","landing_url"):
            if result.get(key) and not result[key].startswith("https://"):
                result[key]=None
        result["pdf_urls"]=[u for u in result.get("pdf_urls",[]) if isinstance(u,str) and u.startswith("https://")][:8]
        return result
    except Exception:
        return {"pdf_url":None,"landing_url":None,"oa_status":None,"error":"开放全文来源暂时不可用。"}


async def rag_academic_results(q: str,source: str,limit: int):
    # Only public, documented scholarly sources. No user library or model credentials.
    data=scholar_search.SearchInput(q=q,source=source,per_page=max(10,limit))
    found,_,_=await scholar_search.search(data)
    return [safe_paper(p) for p in found.papers[:20]]

@app.get("/web/search")
async def public_web_rag(q: str=Query(...,min_length=1,max_length=300),limit: int=Query(5,ge=1,le=6)):
    assert outbound is not None
    return await web_rag.search(q,limit,outbound,rag_academic_results)


@app.post("/web/search")
async def public_web_rag_post(request: Request):
    raw=await request.body()
    if len(raw)>4096:
        raise HTTPException(413,"检索请求过大，只接受显式关键词。")
    try:
        data=json.loads(raw)
        if not isinstance(data,dict) or not set(data)<= {"q","limit"}:
            raise ValueError()
        q=data.get("q")
        limit=data.get("limit",5)
        if not isinstance(q,str) or not (1<=len(q)<=300) or type(limit) is not int or not (1<=limit<=6):
            raise ValueError()
    except (ValueError,TypeError):
        raise HTTPException(400,"只接受检索关键词 q（最多300字）和 limit（1–6）。")
    return await public_web_rag(q,limit)
