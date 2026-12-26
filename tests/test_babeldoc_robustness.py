from __future__ import annotations

import asyncio
import shutil
import sys
import time
from pathlib import Path

import pymupdf
import pytest

from server import babeldoc_engine as engine
from tests.test_translation_job import CONFIG, _add_paper, _block, _load_main


def _pdf(path: Path, text: str) -> None:
    with pymupdf.open() as doc:
        doc.new_page().insert_text((72, 72), text, fontname="china-s", fontsize=12)
        doc.save(path)


def _fake_subprocess(monkeypatch, tmp_path, code):
    home = tmp_path / "engine"
    monkeypatch.setattr(engine, "engine_home", lambda: home)
    monkeypatch.setattr(engine, "launcher", lambda _: [sys.executable])
    monkeypatch.setattr(engine, "cache_dir", lambda _: home / ".cache" / "babeldoc")
    monkeypatch.setattr(engine, "_seed_engine_cache", lambda _: None)
    monkeypatch.setattr(engine, "engine_cache_home", lambda _: home)
    monkeypatch.setattr(engine, "_build_command", lambda *args, **kwargs: [
        sys.executable, "-u", "-c", code(args[2], args[3])
    ])


def test_oversized_stdout_carriage_progress_and_bad_il_do_not_discard_real_pdf(monkeypatch, tmp_path):
    src, translated = tmp_path / "source.pdf", tmp_path / "translated.pdf"
    _pdf(src, "English text")
    _pdf(translated, "这是经过翻译的真实页面")
    def code(out, work):
        return (
            "import shutil, sys, pathlib; "
            "sys.stdout.write('X'*200000+'\\r'); sys.stdout.flush(); "
            "print('PAPEREAD_PROGRESS {\"stage\":\"Translate Paragraphs\",\"done\":1,\"total\":2}', end='\\r', flush=True); "
            f"pathlib.Path({str(work / 'il_translated.json')!r}).write_text('broken json'); "
            f"shutil.copyfile({str(translated)!r},{str(out / 'sample.mono.pdf')!r})"
        )
    _fake_subprocess(monkeypatch, tmp_path, code)
    seen = []
    dest = tmp_path / "result.pdf"
    started = time.monotonic()
    il, stats = asyncio.run(engine.run(src, {"api_key":"mock", "lang":"zh-Hans"},
        timeout=8, save_pdf=dest, on_progress=lambda *x: seen.append(x)))
    assert time.monotonic() - started < 8, "oversized log must not stall the event loop"
    assert stats["native_pdf_verified"] and il["page"]
    assert ("translate", 1, 2) in seen and seen[-1] == ("done", 1, 1)
    assert dest.exists()


def test_cr_only_formula_progress_is_normal_and_bounded():
    assert engine._parse_progress('PAPEREAD_PROGRESS {"stage":"Parse Formulas and Styles","done":2,"total":5}') == ("parse", 2, 5)
    assert engine._parse_progress('Translate Paragraphs (1/1) ━━━ 2/5') == ("translate", 2, 5)
    assert engine._parse_progress('PAPEREAD_PROGRESS {"stage":"Typesetting","done":99,"total":5}') == ("typeset", 5, 5)
    assert engine._parse_progress('PAPEREAD_PROGRESS bad JSON') is None
    started = time.monotonic()
    assert engine._parse_progress("X" * 200000 + "/1") is None
    assert time.monotonic() - started < 1


def test_process_failure_propagates_specific_safe_error(monkeypatch, tmp_path):
    src = tmp_path / "source.pdf"
    _pdf(src, "English text")
    def code(out, work):
        return "import sys; print('Error code: 429 raw request abcsecret'); sys.exit(1)"
    _fake_subprocess(monkeypatch, tmp_path, code)
    with pytest.raises(engine.EngineError) as caught:
        asyncio.run(engine.run(src, {"api_key":"abcsecret","lang":"zh-Hans"},timeout=5))
    assert caught.value.code == "rate_limit"
    assert "限流" in caught.value.user_message
    assert "abcsecret" not in str(caught.value)
    assert "raw request" not in caught.value.user_message


def test_long_silent_subprocess_cancel_is_responsive(monkeypatch, tmp_path):
    src = tmp_path / "source.pdf"
    _pdf(src, "English text")
    _fake_subprocess(monkeypatch, tmp_path, lambda *_: "import time; time.sleep(90)")
    import time
    started = time.monotonic()
    with pytest.raises(engine.EngineCancelled):
        asyncio.run(engine.run(src, {"api_key":"mock","lang":"zh-Hans"}, timeout=10,
            should_cancel=lambda: time.monotonic()-started>1))
    assert time.monotonic()-started < 6


def test_bundle_assets_seed_into_writable_home_and_skip_existing(monkeypatch, tmp_path):
    bundled = tmp_path / "resources"
    home = bundled / "engines" / "babeldoc" / "0.7.1"
    asset = home.parent / "assets"
    for kind in ("fonts", "models", "tiktoken", "cmap"):
        (asset / kind).mkdir(parents=True)
        (asset / kind / "seed").write_bytes(b"abc")
    (asset / "cache.v1.db").write_bytes(b"private database must never be copied")
    monkeypatch.setenv("PAPEREAD_BUNDLED_DEPS", str(bundled))
    monkeypatch.setattr(engine, "_data_root", lambda: tmp_path / "writable")
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "no-legacy")
    cache = engine.engine_cache_home(home) / ".cache" / "babeldoc"
    assert not cache.is_relative_to(bundled)
    engine._seed_engine_cache(cache)
    assert not (cache / "cache.v1.db").exists()
    for kind in ("fonts", "models", "tiktoken", "cmap"):
        seeded = cache / kind / "seed"
        assert seeded.read_bytes() == b"abc"
        original_mtime = seeded.stat().st_mtime_ns
        engine._seed_engine_cache(cache)
        assert seeded.stat().st_mtime_ns == original_mtime


def test_polling_cost_does_not_scale_with_unchanged_blocks(monkeypatch, tmp_path):
    main = _load_main(monkeypatch, tmp_path)
    paper = _add_paper(main)
    block = _block("b1", "One sentence to translate.")
    main.store.write_blocks(paper, [block])
    job = main.new_job(paper, "zh-Hans", total=1)
    main._cached_job_counts.cache_clear()
    real = main.build_manifest
    count = 0
    def build(*args, **kwargs):
        nonlocal count
        count += 1
        return real(*args, **kwargs)
    monkeypatch.setattr(main, "build_manifest", build)
    for _ in range(30):
        assert main._job_payload(job)["pending"] == 1
    assert count == 1
    block["translated"] = "一句已翻译的话。"
    main.store.write_blocks(paper, [block])
    assert main._job_payload(job)["coverage"] == 1
    assert count == 2


def test_backend_job_rate_limit_reason_is_safe_and_resume_uses_lower_qps(monkeypatch, tmp_path):
    main = _load_main(monkeypatch, tmp_path)
    paper = _add_paper(main)
    main.store.write_blocks(paper, [_block("b1","Body text.")])
    calls = []
    async def fake_run(source, cfg, *, qps, save_pdf, **kwargs):
        calls.append(qps)
        if len(calls) == 1:
            raise engine.EngineError("raw secret must not leak", code="rate_limit", user_message="模型服务限流，稍后重试。")
        save_pdf.parent.mkdir(parents=True,exist_ok=True)
        _pdf(save_pdf, "这是已经完成的译文页面")
        return engine._native_pdf_il(source,save_pdf,"zh-Hans"), {"native_pdf_verified":True,"mono_pdf":str(save_pdf)}
    monkeypatch.setattr(main.babeldoc_engine,"available",lambda lang=None:True)
    monkeypatch.setattr(main.babeldoc_engine, "run",fake_run)
    from fastapi.testclient import TestClient
    import time
    with TestClient(main.app) as client:
        started = client.post(f"/api/papers/{paper}/translation/jobs",json={"config":CONFIG,"target_lang":"zh-Hans","rebuild_pdf":True})
        jid = started.json()["job_id"]
        def wait():
            for _ in range(200):
                job = client.get(f"/api/papers/{paper}/translation/jobs/{jid}").json()
                if job["status"] not in {"queued","running"}:
                    return job
                time.sleep(.02)
            raise AssertionError(job)
        failed = wait()
        assert failed["status"] == "paused" and failed["error"]["code"] == "rate_limit"
        assert failed["resume_available"] and "raw secret" not in str(failed)
        assert client.post(f"/api/papers/{paper}/translation/jobs/{jid}/resume",json={"config":CONFIG}).status_code == 200
        result = wait()
        assert result["status"] in {"partial","succeeded"} and result["error"] is None
        assert calls == [16,8]
        assert client.head(f"/api/papers/{paper}/translated-pdf").status_code == 204



def test_translation_snapshot_preserves_concurrent_formula_result(monkeypatch,tmp_path):
    main=_load_main(monkeypatch,tmp_path)
    paper=_add_paper(main)
    stale=[_block("p","Body text."), _block("math","a+b",kind="equation",translatable=False)]
    main.store.write_blocks(paper,stale)
    assert main.store.update_block_latex(paper,"math","a+b")
    stale[0]["translated"]="正文"
    job=main.new_job(paper,"zh-Hans",total=1)
    job["translated_ids"]=["p"]
    main._flush_job(paper,job,stale)
    blocks=main.store.read_blocks(paper)
    assert blocks[0]["translated"]=="正文"
    assert blocks[1]["latex"]=="a+b"
    assert stale[1]["latex"]=="a+b"


def test_failed_regeneration_keeps_previously_registered_pdf(monkeypatch,tmp_path):
    main=_load_main(monkeypatch,tmp_path)
    paper=_add_paper(main)
    blocks=[_block("b1","Body text.")]
    main.store.write_blocks(paper,blocks)
    previous=main._engine_output_dir(paper,"zh-Hans")/"babeldoc.mono.pdf"
    previous.parent.mkdir(parents=True)
    _pdf(previous,"已有的有效译文")
    import json
    (previous.parent/"engine.json").write_text(json.dumps({
        "provider":"babeldoc","file":previous.name,"lang":"zh-Hans",
        "native_pdf_verified":True,"source_sha256":main._pdf_sha256(main.store.pdf_path(paper)),
        "pdf_sha256":main._pdf_sha256(previous)
    }),encoding="utf-8")
    initial_hash=main._pdf_sha256(previous)
    async def fail_after_output(source,cfg,*,save_pdf,**kwargs):
        _pdf(save_pdf,"尚未验证的新译文")
        raise engine.EngineError("unexpected downstream failure")
    monkeypatch.setattr(main.babeldoc_engine,"available",lambda lang=None:True)
    monkeypatch.setattr(main.babeldoc_engine,"run",fail_after_output)
    job=main.new_job(paper,"zh-Hans",total=1)
    main._remember_job(job)
    asyncio.run(main._run_translation_job(paper,job["job_id"],main.LLMConfigIn(**CONFIG)))
    assert job["status"]=="paused"
    assert main._pdf_sha256(previous)==initial_hash
    assert main._engine_pdf_meta(paper,"zh-Hans")["path"]==previous
    assert list(previous.parent.glob("babeldoc.mono.*.pdf"))==[]
