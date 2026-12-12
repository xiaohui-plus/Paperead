from __future__ import annotations

from pathlib import Path

from server import babeldoc_engine


def _cmd() -> list[str]:
    return babeldoc_engine._build_command(
        ["babeldoc"],
        Path("paper.pdf"),
        Path("out"),
        Path("work"),
        {
            "api_key": "sk-test",
            "base_url": "https://example.invalid/v1",
            "model": "test-model",
            "lang": "zh-Hans",
        },
    )


def test_build_command_disables_debug():
    command = _cmd()
    assert "--debug" not in command
    assert "--watermark-output-mode" in command


def test_debug_palette_covers_figure_red():
    # BabelDOC 0.7.1 给 figure/image 画的框：1 0.1764706 0.33333335 RG
    assert babeldoc_engine._is_debug_color(1.0, 0.1764706, 0.33333335)
    assert babeldoc_engine._is_debug_color(1.0, 0.8, 0.0)
    assert not babeldoc_engine._is_debug_color(0.5, 0.5, 0.5)