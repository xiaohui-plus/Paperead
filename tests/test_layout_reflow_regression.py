"""Actual synthetic PDF regression for source fidelity and cross-page math."""
from __future__ import annotations

import asyncio
import io
from pathlib import Path

import pymupdf
from PIL import Image, ImageDraw

from paperead.layout import (
    Block, _crop_inline_math, _merge_body_paragraph_fragments, parse_pdf,
)
from paperead.formula import recognize_inline_math


def fixture_pdf(path: Path) -> Path:
    doc = pymupdf.open()
    def line(page, x, y, text, size=10, font="helv"):
        page.insert_text((x, y), text, fontsize=size, fontname=font)

    p = doc.new_page(width=600, height=800)
    line(p, 110, 55, "Synthetic Research Reflow Diagnostics", 20)
    line(p, 150, 78, "Alice Example, Bob Example", 11)
    for i in range(8):
        line(p, 45, 130 + i * 15, f"Left column record {i} with ordinary scientific text.")
        line(p, 326, 130 + i * 15, f"Right column record {i} with different evidence.")
    # An unrelated right-column sentence must not follow an unfinished left word.
    line(p, 45, 700, "Our method uses the same experimental docu-")
    line(p, 326, 720, "The final measured precision p =")

    p2 = doc.new_page(width=600, height=800)
    line(p2, 45, 70, "0.82 across all conditions, which supports the result.")
    line(p2, 45, 110, "Another paragraph starts separately.")
    line(p2, 65, 160, "E = m c^2 (1)", 12)
    line(p2, 45, 195, "The variable ")
    line(p2, 105, 195, "x", font="tiit")
    line(p2, 110, 197, "i", 7, font="tiit")
    line(p2, 114, 195, " = 3 is used for subsequent estimates.")
    im = Image.new("RGB", (180, 100), "white")
    ImageDraw.Draw(im).rectangle((15, 15, 160, 85), fill=(37, 99, 235))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    p2.insert_image(pymupdf.Rect(50, 240, 230, 340), stream=buf.getvalue())
    line(p2, 50, 360, "Figure 1: Synthetic embedded image.")
    for row, y in [(["Metric", "Value", "Status"], 420), (["A", "0.82", "Ready"], 436), (["B", "0.91", "Ready"], 452)]:
        for x, cell in zip([50, 135, 220], row):
            line(p2, x, y, cell)
    line(p2, 50, 475, "Table 1: Measurements.")
    p3 = doc.new_page(width=600, height=800)
    p3.insert_image(p3.rect, stream=buf.getvalue())
    doc.save(path)
    doc.close()
    return path


def test_actual_pdf_preserves_paragraph_equation_table_image_and_scan(tmp_path):
    pdf = fixture_pdf(tmp_path / "synthetic.pdf")
    parsed = parse_pdf(pdf, "test", tmp_path / "assets")
    blocks = parsed.blocks
    assert parsed.columns == 2 and parsed.page_count == 3
    left = next(b for b in blocks if "experimental docu-" in b.text)
    assert "Right column record" not in left.text
    result = next(b for b in blocks if "final measured precision" in b.text)
    assert result.text.endswith("0.82 across all conditions, which supports the result.")
    assert {r[0] for r in result.text_rects} == {1, 2}
    assert "Another paragraph" not in result.text
    eq = next(b for b in blocks if b.kind == "equation")
    assert eq.eq_number == "1" and eq.latex == "E = m c^{2}" and Path(eq.image_path).is_file()
    inline = next(b for b in blocks if "The variable" in b.text)
    math = inline.inline_math[0]
    assert math["latex"] == "x_{i}" and not math["fallback"] and math["page"] == 2
    assert inline.text[math["start"]:math["end"]] == "xi"
    chart = next(b for b in blocks if b.kind == "figure" and b.caption.startswith("Figure 1"))
    assert Path(chart.image_path).is_file()
    table = next(b for b in blocks if b.kind == "table")
    assert all(v in table.table_html for v in ("Metric", "Status", "0.82", "0.91"))
    assert Path(table.image_path).is_file()
    scan = [b for b in blocks if b.page == 3]
    assert len(scan) == 1 and "未进行 OCR" in scan[0].caption and not scan[0].translatable
    assert scan[0].bbox == (0, 0, 600, 800) and Path(scan[0].image_path).is_file()


def test_image_only_pdf_and_correct_formula_crop(tmp_path, monkeypatch):
    doc = pymupdf.open()
    rect = pymupdf.Rect(20, 30, 80, 90)
    p1 = doc.new_page(width=200, height=200)
    p1.draw_rect(rect, fill=(1, 0, 0), color=None)
    p2 = doc.new_page(width=200, height=200)
    p2.draw_rect(rect, fill=(0, 0, 1), color=None)
    pdf = tmp_path / "scanned.pdf"
    doc.save(pdf)
    scan = parse_pdf(pdf, "scan", tmp_path / "assets")
    assert len(scan.blocks) == 2 and all(b.kind == "figure" and b.image_path for b in scan.blocks)
    item = {"start": 0, "end": 1, "latex": "", "fallback": True, "source": "x", "bbox": list(rect), "page": 2}
    block = Block("b0", 0, 1, "para", "x", tuple(rect), inline_math=[item])
    _crop_inline_math(doc, [block], tmp_path / "inline")
    doc.close()
    with Image.open(item["image_path"]) as image:
        r, g, b = image.convert("RGB").getpixel((image.width // 2, image.height // 2))
        assert b > 240 and r < 15 and g < 15

    # The vision recognition path must use the same second-page source.
    import paperead.formula as formula
    monkeypatch.setenv("PAPEREAD_CACHE", str(tmp_path / "cache"))
    captured = []
    async def fake_recognize(image, **kwargs):
        with Image.open(io.BytesIO(image)) as pix:
            captured.append(pix.convert("RGB").getpixel((pix.width // 2, pix.height // 2)))
        return r"x_i"
    monkeypatch.setattr(formula, "recognize_latex", fake_recognize)
    stats = asyncio.run(recognize_inline_math(pdf, [block], force=True))
    assert stats["ok"] == 1 and captured == [(0, 0, 255)]


def test_dehyphenation_keeps_inline_formula_offset():
    a = Block("a", 0, 1, "para", "The inter-", (10, 10, 100, 20))
    b = Block("b", 1, 1, "para", "national x", (10, 21, 100, 31),
              inline_math=[{"start": 9, "end": 10, "source": "x", "latex": "x"}])
    merged = _merge_body_paragraph_fragments([a, b], 10)
    assert len(merged) == 1 and merged[0].text == "The international x"
    item = merged[0].inline_math[0]
    assert merged[0].text[item["start"]:item["end"]] == "x"
