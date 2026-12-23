from __future__ import annotations

import json
import shutil
import time
from pathlib import Path

import pymupdf
import pytest

from server import babeldoc_engine as engine
from tests.test_translation_job import CONFIG, _add_paper, _block, _load_main


def _pdf(path: Path, text: str, *, pages: int = 1) -> None:
    with pymupdf.open() as doc:
        for _ in range(pages):
            page = doc.new_page()
            page.insert_text((72, 72), text, fontsize=14, fontname="china-s")
        doc.save(path)


def test_native_output_is_real_and_page_anchored(tmp_path: Path) -> None:
    source, translated = tmp_path / "source.pdf", tmp_path / "translated.pdf"
    _pdf(source, "Original body text")
    _pdf(translated, "这是一段真实译文")
    il = engine._native_pdf_il(source, translated, "zh-Hans")
    assert il["native_pdf_verified"]
    paragraphs = il["page"][0]["pdf_paragraph"]
    assert "真实译文" in paragraphs[0]["unicode"]
    assert paragraphs[0]["box"]["x"] >= 70
    block = _block("b1", "Original body text")
    block["bbox"] = [68, 50, 250, 87]
    mapped, stats = engine.map_translations(il, [block], "zh-Hans", eligible_ids={"b1"})
    assert "真实译文" in mapped["b1"]
    assert stats["filled"] == 1


def test_native_output_rejects_unchanged_wrong_language_and_page_count(tmp_path: Path) -> None:
    source, translated = tmp_path / "source.pdf", tmp_path / "translated.pdf"
    _pdf(source, "Original body text")
    shutil.copyfile(source, translated)
    with pytest.raises(engine.EngineError, match="目标语种"):
        engine._native_pdf_il(source, translated, "zh-Hans")
    translated.unlink()
    _pdf(translated, "Still an English paragraph.")
    with pytest.raises(engine.EngineError, match="目标语种"):
        engine._native_pdf_il(source, translated, "zh-Hans")
    translated.unlink()
    _pdf(translated, "这是一段中文译文", pages=2)
    with pytest.raises(engine.EngineError, match="页数"):
        engine._native_pdf_il(source, translated, "zh-Hans")


def test_job_native_pdf_served_even_with_unmatched_reflow_blocks(monkeypatch, tmp_path) -> None:
    main = _load_main(monkeypatch, tmp_path)
    paper = _add_paper(main)
    # Deliberately no overlap: preserve zero reflow coverage rather than
    # inventing a mapping, while delivering a verified layout PDF.
    block = _block("b1", "Body text.")
    block["bbox"] = [350, 500, 450, 530]
    main.store.write_blocks(paper, [block])

    async def fake_run(source, cfg, *, save_pdf, **kwargs):
        save_pdf.parent.mkdir(parents=True, exist_ok=True)
        _pdf(save_pdf, "这是已经翻译完成的正文。")
        il = engine._native_pdf_il(source, save_pdf, cfg["lang"])
        return il, {"native_pdf_verified": True, "mono_pdf": str(save_pdf)}

    monkeypatch.setattr(main.babeldoc_engine, "available", lambda lang=None: True)
    monkeypatch.setattr(main.babeldoc_engine, "run", fake_run)
    from fastapi.testclient import TestClient

    with TestClient(main.app) as client:
        head = client.head(f"/api/papers/{paper}/translated-pdf")
        assert head.status_code == 404
        assert head.headers["x-translation-code"] == "pdf_missing"
        started = client.post(f"/api/papers/{paper}/translation/jobs",
                              json={"config": CONFIG, "target_lang": "zh-Hans", "rebuild_pdf": True})
        assert started.status_code == 200, started.text
        job_id = started.json()["job_id"]
        for _ in range(100):
            job = client.get(f"/api/papers/{paper}/translation/jobs/{job_id}").json()
            if job["status"] not in {"queued", "running"}:
                break
            time.sleep(.02)
        assert job["status"] == "partial", job
        assert job["coverage"] == 0, job
        assert job["stage"] == ""
        assert client.head(f"/api/papers/{paper}/translated-pdf").status_code == 204
        # Installing the engine isn't required to open an existing valid PDF.
        monkeypatch.setattr(main.babeldoc_engine, "available", lambda lang=None: False)
        served = client.get(f"/api/papers/{paper}/translated-pdf")
        assert served.status_code == 200 and served.content.startswith(b"%PDF")
        with pymupdf.open(stream=served.content, filetype="pdf") as doc:
            assert "已经翻译完成" in doc[0].get_text()
        out = main._engine_output_dir(paper, "zh-Hans")
        meta = json.loads((out/"engine.json").read_text(encoding="utf-8"))
        assert meta["native_pdf_verified"] and meta["source_sha256"] and meta["pdf_sha256"]
        assert client.post(f"/api/papers/{paper}/translated-pdf/build").json()["status"] == "partial"
        # Tampering with the artifact invalidates its verification.
        (out/meta["file"]).write_bytes(b"not a PDF")
        assert client.head(f"/api/papers/{paper}/translated-pdf").status_code == 404


def test_paused_no_pending_still_regenerates_missing_pdf(monkeypatch, tmp_path) -> None:
    main = _load_main(monkeypatch, tmp_path)
    paper = _add_paper(main)
    block = _block("b1", "Body text.")
    block["translated"] = "正文译文"
    main.store.write_blocks(paper, [block])
    called = []
    async def fake_run(source, cfg, *, save_pdf, **kwargs):
        called.append(True)
        save_pdf.parent.mkdir(parents=True, exist_ok=True)
        _pdf(save_pdf, "这是重新生成的译文 PDF。")
        return engine._native_pdf_il(source, save_pdf, cfg["lang"]), {"mono_pdf": str(save_pdf), "native_pdf_verified": True}
    monkeypatch.setattr(main.babeldoc_engine, "available", lambda lang=None: True)
    monkeypatch.setattr(main.babeldoc_engine, "run", fake_run)
    j = main.new_job(paper, "zh-Hans")
    j["status"] = "paused"
    j["started_at"] = int(time.time())
    main._remember_job(j)
    main.write_translation_job(main.DATA_DIR, j)
    from fastapi.testclient import TestClient
    with TestClient(main.app) as client:
        res = client.post(f"/api/papers/{paper}/translation/jobs/{j['job_id']}/resume", json={"config": CONFIG})
        assert res.status_code == 200, res.text
        for _ in range(100):
            data = client.get(f"/api/papers/{paper}/translation/jobs/{j['job_id']}").json()
            if data["status"] not in {"queued", "running"}:
                break
            time.sleep(.02)
        assert data["status"] == "succeeded", data
        assert called == [True]
        assert client.head(f"/api/papers/{paper}/translated-pdf").status_code == 204
