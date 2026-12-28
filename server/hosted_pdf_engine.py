"""BabelDOC adapter for a small official compute node. Secrets travel over stdin,
not the process command line or persistent configuration. All output stays per-job."""
from __future__ import annotations
import asyncio
import contextlib
import json
import logging
import os
from pathlib import Path
import shutil
import signal
import sys
import time

from .babeldoc_engine import EngineCancelled, EngineError, LANG_OUT, _progress_stage, _native_pdf_il

ASSETS = Path(os.environ.get("PAPEREAD_PDF_ASSETS", "/opt/paperead-pdf-worker/assets"))
STATIC = ("fonts", "models", "tiktoken", "cmap")
# One page at a time limits native PDF parse and tensor-memory growth.
# Output is assembled with unchanged page ordering and dimensions.
CHUNK_PAGES = 1

def available(lang=None):
    return (lang is None or lang in LANG_OUT) and (ASSETS / ".verified").is_file() and all((ASSETS / n).is_dir() for n in STATIC)

def _child():
    # No raw exception, request/response body, document text or credential is
    # written to logs. Capped diagnostics are emitted as categories only.
    cfg = json.loads(sys.stdin.buffer.read(16384))
    from babeldoc import main
    failed = False
    def progress(event):
        nonlocal failed
        if event.get("type") in ("progress_start","progress_update","progress_end"):
            stage=_progress_stage(str(event.get("stage","")))
            if stage:
                print("PR_PROGRESS "+json.dumps({"stage":stage,"done":event.get("stage_current",0),"total":event.get("stage_total",0)}),flush=True)
        elif event.get("type")=="error":
            failed=True
            raw=str(event.get("error","")).lower()
            code="auth" if any(x in raw for x in ("401","403","authentication","invalid api key")) else "rate_limit" if "429" in raw else "quota" if any(x in raw for x in ("402","insufficient_quota","balance")) else "network" if "connection" in raw else "timeout" if "timeout" in raw else "engine_failed"
            print("PR_ERROR "+code,flush=True)
    if callable(getattr(main,"create_progress_handler",None)):
        main.create_progress_handler=lambda *a,**kw:(contextlib.nullcontext(),progress)
    # Limit memory arena retention for CPU inference, and avoid competing with
    # unrelated web services on the same small machine.
    import onnxruntime as ort
    original_session=ort.InferenceSession
    def limited_session(path_or_bytes, sess_options=None, *args, **kwargs):
        opts=sess_options or ort.SessionOptions()
        opts.intra_op_num_threads=1
        opts.inter_op_num_threads=1
        opts.enable_cpu_mem_arena=False
        opts.enable_mem_pattern=False
        opts.execution_mode=ort.ExecutionMode.ORT_SEQUENTIAL
        return original_session(path_or_bytes,opts,*args,**kwargs)
    ort.InferenceSession=limited_session
    sys.argv=["babeldoc","--openai","--openai-model",cfg["model"],"--openai-base-url",cfg["base_url"],
              "--openai-api-key",cfg["api_key"],"--openai-thinking","disabled","--lang-in","en",
              "--lang-out",LANG_OUT[cfg["lang"]],"--files",cfg["source"],"--output",cfg["output"],
              "--working-dir",cfg["work"],"--qps","2","--pool-max-workers","2","--term-pool-max-workers","1",
              "--no-auto-extract-glossary","--report-interval","1","--no-dual","--watermark-output-mode","no_watermark"]
    cfg.clear()
    logging.disable(logging.CRITICAL)
    try:
        main.cli()
    except SystemExit as e:
        if e.code or failed:raise SystemExit(1)
    except BaseException:
        print("PR_ERROR engine_failed",flush=True)
        raise SystemExit(1) from None
    finally:
        sys.argv=["babeldoc"]
    raise SystemExit(1 if failed else 0)

async def _process(source, output, work, cfg, env, deadline, cancel, progress):
    proc=await asyncio.create_subprocess_exec(
        sys.executable,"-u","-m","server.hosted_pdf_engine","--child",
        stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.STDOUT,
        env=env,start_new_session=(os.name!="nt"))
    assert proc.stdin and proc.stdout
    payload=dict(cfg,source=str(source),output=str(output),work=str(work))
    proc.stdin.write(json.dumps(payload).encode());payload.clear()
    await proc.stdin.drain();proc.stdin.close()
    error="engine_failed"
    async def monitor():
        nonlocal error
        buf=b""
        while chunk:=await proc.stdout.read(8192):
            buf+=chunk
            lines=buf.split(b"\n");buf=lines.pop()[-16384:]
            for line in lines:
                if line.startswith(b"PR_PROGRESS "):
                    try:
                        info=json.loads(line[12:]);progress(info["stage"],int(info["done"]),int(info["total"]))
                    except (ValueError,TypeError,KeyError):pass
                elif line.startswith(b"PR_ERROR "):
                    value=line[9:].decode("ascii","ignore").strip()
                    if value in ("auth","rate_limit","quota","network","timeout","engine_failed"):error=value
    task=asyncio.create_task(monitor())
    try:
        while proc.returncode is None:
            if cancel():raise EngineCancelled()
            if time.monotonic()>=deadline:raise EngineError("job deadline",code="timeout")
            try:await asyncio.wait_for(proc.wait(),.3)
            except asyncio.TimeoutError:pass
        await task
        if proc.returncode!=0:raise EngineError("engine process failed",code=error)
    finally:
        if proc.returncode is None:
            try:
                if os.name!="nt":os.killpg(proc.pid,signal.SIGKILL)
                else:proc.kill()
            except ProcessLookupError:pass
            await proc.wait()
        if not task.done():task.cancel()
        await asyncio.gather(task,return_exceptions=True)

async def run(source,cfg,*,on_progress,should_cancel,save_pdf,timeout,qps,private_home):
    import pymupdf as fitz
    home=private_home.resolve()
    cache=home/".cache"/"babeldoc"
    cache.mkdir(parents=True,exist_ok=True)
    for n in STATIC:
        (cache/n).symlink_to(ASSETS/n,target_is_directory=True)
    env=dict(os.environ,HOME=str(home),BABELDOC_CACHE_DIR=str(cache),
             TIKTOKEN_CACHE_DIR=str(cache/"tiktoken"),PYTHONNOUSERSITE="1",
             OMP_NUM_THREADS="1",OPENBLAS_NUM_THREADS="1",MKL_NUM_THREADS="1",
             NUMEXPR_NUM_THREADS="1",TMPDIR=str(home),HF_HUB_OFFLINE="1")
    # Relay secrets are not inherited by the worker process.
    env.pop("PAPEREAD_PDF_RELAY_TOKEN",None)
    deadline=time.monotonic()+timeout
    work=home/"chunks";work.mkdir()
    with fitz.open(source) as doc:
        pages=doc.page_count
        toc=doc.get_toc()
        metadata=doc.metadata
        with fitz.open() as merged:
            for start in range(0,pages,CHUNK_PAGES):
                if should_cancel():raise EngineCancelled()
                end=min(start+CHUNK_PAGES,pages)
                part=work/f"part-{start}.pdf"
                out=work/f"out-{start}";out.mkdir()
                temp=work/f"work-{start}";temp.mkdir()
                with fitz.open() as piece:
                    piece.insert_pdf(doc,from_page=start,to_page=end-1)
                    piece.save(part,garbage=3,deflate=True)
                # Report the actual current engine stage without treating its
                # paragraph counters as whole-document progress. A page is only
                # counted as complete once its translated PDF is validated.
                phase = "prepare"
                on_progress(phase,start,pages)
                def report_phase(stage, _done, _total):
                    nonlocal phase
                    label = {"parse":"parsing","translate":"translate",
                             "typeset":"typesetting","save":"saving"}.get(stage)
                    if label and label != phase:
                        phase = label
                        on_progress(phase,start,pages)
                await _process(part,out,temp,cfg,env,deadline,should_cancel,report_phase)
                candidates=sorted([p for p in out.rglob("*.pdf") if ".mono." in p.name and ".decompressed" not in p.name],key=lambda p:(".no_watermark" not in p.name,len(p.name)))
                if not candidates:raise EngineError("translated output missing",code="output_missing")
                with fitz.open(candidates[0]) as translated:
                    if translated.page_count!=end-start:raise EngineError("page count mismatch",code="output_missing")
                    merged.insert_pdf(translated)
                part.unlink(missing_ok=True)
                shutil.rmtree(out);shutil.rmtree(temp)
                on_progress("pages",end,pages)
            if toc:
                try:merged.set_toc(toc)
                except ValueError:pass
            if metadata:
                try:merged.set_metadata({k:v for k,v in metadata.items() if k not in ("format","encryption") and isinstance(v,str)})
                except ValueError:pass
            merged.save(save_pdf,garbage=3,deflate=True)
    # Reject unchanged or wrong-language output; verify page dimensions too.
    _native_pdf_il(source,save_pdf,cfg["lang"])

if __name__=="__main__":
    if sys.argv[1:]==["--child"]:_child()
