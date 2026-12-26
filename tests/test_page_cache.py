"""Regression tests for repeat page requests and atomic fallback PNG caching."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import pymupdf

from server.store import LibraryStore


def _pdf(path: Path, pages=3):
    with pymupdf.open() as doc:
        for i in range(pages):
            page=doc.new_page()
            page.insert_text((72,72), f"Page {i+1}", fontsize=20)
        doc.save(path)


def test_page_geometry_reuses_immutable_revision_cache(tmp_path):
    src=tmp_path/"source.pdf"
    _pdf(src, pages=12)
    store=LibraryStore(tmp_path/"library")
    paper=store.add(src.name, src.read_bytes())["id"]
    with patch("server.store.pymupdf.open", wraps=pymupdf.open) as opened:
        sizes=store.page_sizes(paper)
        sizes[0][0]=-1
        for _ in range(40):
            result=store.page_sizes(paper)
            assert len(result)==12 and result[0][0]>0
        assert opened.call_count==1
        replacement=tmp_path/"replacement.pdf"
        _pdf(replacement, pages=1)
        replacement.replace(store.pdf_path(paper))
        assert len(store.page_sizes(paper))==1


def test_same_page_requests_coalesce_and_repair_partial_cache(tmp_path):
    src=tmp_path/"source.pdf"
    _pdf(src)
    store=LibraryStore(tmp_path/"library")
    paper=store.add(src.name,src.read_bytes())["id"]
    target=store.page_dir(paper)/"p0001@600.png"
    target.parent.mkdir(parents=True)
    target.write_bytes(b"\x89PNG\r\n\x1a\npartial")
    with patch("server.store.pymupdf.open", wraps=pymupdf.open) as opened:
        with ThreadPoolExecutor(max_workers=6) as pool:
            images=list(pool.map(lambda _:store.render_page(paper,1,600),range(6)))
        assert opened.call_count==1
    assert all(image==images[0] for image in images)
    assert target.read_bytes()==images[0]
    assert not list(target.parent.glob("*.tmp"))
    with pymupdf.open(stream=images[0],filetype="png") as image_doc:
        assert len(image_doc)==1


def test_library_snapshot_survives_failed_write_and_progress_polling(tmp_path, monkeypatch):
    import json
    import pytest
    src=tmp_path/"source.pdf"
    _pdf(src)
    store=LibraryStore(tmp_path/"library")
    paper=store.add(src.name,src.read_bytes())["id"]
    initial=store.index.read_bytes()
    real_write=Path.write_text
    def fail_after_partial_temp(path, contents, **kwargs):
        if path.name.startswith("library.json."):
            real_write(path, "[", **kwargs)
            raise OSError("simulated disk write error")
        return real_write(path, contents, **kwargs)
    with monkeypatch.context() as m:
        m.setattr(Path,"write_text", fail_after_partial_temp)
        with pytest.raises(OSError):
            store.update(paper, translated=1)
    assert store.index.read_bytes()==initial
    assert store.get(paper) is not None
    assert not list(store.root.glob("library.json.*.tmp"))

    def write():
        for index in range(30):
            store.update(paper, translated=index)
    def read():
        for _ in range(100):
            assert store.get(paper)["id"]==paper
    with ThreadPoolExecutor(max_workers=4) as pool:
        tasks=[pool.submit(write),*[pool.submit(read) for _ in range(3)]]
        for task in tasks:
            task.result()
    assert json.loads(store.index.read_text(encoding="utf-8"))[0]["translated"]==29
