from __future__ import annotations

import io
import os
import zipfile
from pathlib import Path

import pymupdf
import pytest
from docx import Document
from fastapi.testclient import TestClient

from server import docx_import, main
from server.store import LibraryStore


def sample_docx() -> bytes:
    document = Document()
    document.add_heading("Paperead article import", 0)
    document.add_paragraph("Searchable original content. 中文文本")
    table = document.add_table(rows=1, cols=2)
    table.cell(0, 0).text = "Alpha"
    table.cell(0, 1).text = "Beta"
    document.add_page_break()
    document.add_paragraph("Second page")
    stream = io.BytesIO()
    document.save(stream)
    return stream.getvalue()


def sample_pdf() -> bytes:
    with pymupdf.open() as document:
        page = document.new_page()
        page.insert_text((40, 40), "A PDF fixture", fontsize=14)
        for y in range(60, 500, 20):
            page.insert_text((40, y), "Padding for PDF validation")
        return document.tobytes()


@pytest.fixture
def api(tmp_path, monkeypatch):
    store = LibraryStore(tmp_path / "library")
    monkeypatch.setattr(main, "store", store)
    monkeypatch.setattr(main, "TOKEN", "")
    async def noop(*args, **kwargs):
        pass
    monkeypatch.setattr(main, "_parse_task", noop)
    with TestClient(main.app) as client:
        yield client, store


def test_validate_docx():
    docx_import.validate_docx(sample_docx())
    with pytest.raises(docx_import.DocxImportError):
        docx_import.validate_docx(b"not a word file")


def test_reject_external_resources_and_macros():
    data = sample_docx()
    for filename, payload in [
        ("word/test.rels", b'<Relationships><Relationship TargetMode="External" Type="x/image" Target="https://example.invalid/image.png"/></Relationships>'),
        ("word/vbaProject.bin", b"macro"),
        ("word/test.xml", b'<w:root xmlns:w="w"><w:instrText>DDE</w:instrText><w:instrText>AUTO</w:instrText></w:root>'),
    ]:
        stream = io.BytesIO(data)
        with zipfile.ZipFile(stream, "a") as archive:
            archive.writestr(filename, payload)
        with pytest.raises(docx_import.DocxImportError):
            docx_import.validate_docx(stream.getvalue())


def test_mixed_upload_dedup_and_folder(api, monkeypatch):
    client, store = api
    data = sample_docx()
    pdf = sample_pdf()
    calls = []
    def convert(blob):
        docx_import.validate_docx(blob)
        calls.append(blob)
        return pdf
    monkeypatch.setattr(docx_import, "convert_docx", convert)
    folder = store.create_folder("Test folder")["id"]
    def upload():
        return client.post("/api/papers/upload", data={"folder_id": folder}, files=[
            ("files", ("论文.DOCX", data, "application/octet-stream")),
            ("files", ("bad.txt", b"bad", "text/plain")),
        ]).json()
    result = upload()
    row = result["added"][0]
    assert row["filename"] == "论文.pdf"
    assert row["folder_id"] == folder
    assert result["failed"][0]["filename"] == "bad.txt"
    assert store.pdf_path(row["id"]).read_bytes() == pdf
    assert upload()["added"][0]["id"] == row["id"]
    assert len(calls) == 1
    assert len(store.list()) == 1
    assert not list(store.papers_dir.glob("*.docx"))
    # Same converted result in another folder is allowed.
    other = store.create_folder("Other")["id"]
    response = client.post("/api/papers/upload", data={"folder_id": other},
                           files={"files": ("paper.docx", data)})
    assert response.json()["added"][0]["id"] != row["id"]


def test_path_import_and_invalid_docx(api, monkeypatch, tmp_path):
    client, store = api
    source = tmp_path / "source.docx"
    raw = sample_docx()
    source.write_bytes(raw)
    pdf = sample_pdf()
    monkeypatch.setattr(docx_import, "_run_converter", lambda source, target: target.write_bytes(pdf))
    result = client.post("/api/papers/import", json={"path": str(source)})
    assert result.status_code == 200, result.text
    row = result.json()["added"][0]
    assert row["filename"] == "source.pdf"
    assert source.read_bytes() == raw
    bad = client.post("/api/papers/upload", files={"files": ("broken.docx", b"bad")})
    assert bad.json()["failed"] and not bad.json()["added"]
    assert len(store.list()) == 1


def test_mobile_conversion_is_transient(api, monkeypatch):
    client, store = api
    pdf = sample_pdf()
    monkeypatch.setattr(docx_import, "_run_converter", lambda source, target: target.write_bytes(pdf))
    response = client.post("/api/papers/convert-docx", files={"file": ("document.docx", sample_docx())})
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/pdf"
    assert response.content == pdf
    assert not store.list()
    assert not list(store.papers_dir.glob("*.pdf"))
    assert client.post("/api/papers/convert-docx", files={"file": ("broken.docx", b"bad")}).status_code == 400


def test_converter_failure_no_library_row(api, monkeypatch):
    client, store = api
    def fail(*args):
        raise docx_import.DocxImportError("converter failed")
    monkeypatch.setattr(docx_import, "_run_converter", fail)
    response = client.post("/api/papers/upload", files={"files": ("document.docx", sample_docx())})
    assert not response.json()["added"]
    assert response.json()["failed"][0]["error"] == "converter failed"
    assert not store.list()


@pytest.mark.skipif(os.getenv("PAPEREAD_TEST_REAL_DOCX") != "1", reason="optional real Office integration")
def test_real_converter(api):
    client, store = api
    response = client.post("/api/papers/upload", files={"files": ("article.docx", sample_docx())})
    assert not response.json()["failed"], response.text
    row = response.json()["added"][0]
    path = store.pdf_path(row["id"])
    with pymupdf.open(path) as pdf:
        text = pdf[0].get_text()
        assert pdf.page_count == 2
        assert "Searchable original content" in text and "中文文本" in text
        assert "Alpha" in text and "Beta" in text
        assert "Second page" in pdf[1].get_text()
    assert not list(store.papers_dir.glob("*.docx"))
