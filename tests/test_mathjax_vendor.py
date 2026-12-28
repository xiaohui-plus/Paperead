"""The vendored MathJax output tree must survive a clean checkout."""
from pathlib import Path

import pymupdf
import pytest

from paperead import mathjax_render


def test_mathjax_svg_modules_are_present():
    vendor = Path(mathjax_render.__file__).parent / "vendor" / "mathjax" / "mathjax-full" / "js" / "output"
    assert (vendor / "svg.js").is_file()
    assert (vendor / "svg" / "FontCache.js").is_file()


def test_mathjax_renders_vector_when_node_available():
    if not mathjax_render._node_exe():
        pytest.skip("Node executable unavailable")
    assert mathjax_render.available(), "MathJax SVG runtime is incomplete"
    result = mathjax_render.mathjax_pdf(r"\frac{x_i}{y^2}")
    assert result
    doc = pymupdf.open(stream=result, filetype="pdf")
    try:
        assert len(doc) == 1
        assert not doc[0].get_images(), "formula must contain vector paths, not a bitmap"
        assert doc[0].get_drawings()
    finally:
        doc.close()
