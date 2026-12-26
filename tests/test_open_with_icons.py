from __future__ import annotations

import base64
import io
import sys
from pathlib import Path

import pytest
from PIL import Image

from server.research import app_icons, open_with


def _decode(uri: str) -> Image.Image:
    assert uri.startswith("data:image/png;base64,")
    raw = base64.b64decode(uri.split(",", 1)[1], validate=True)
    result = Image.open(io.BytesIO(raw))
    result.load()
    assert result.format == "PNG"
    assert result.mode == "RGBA" and result.size == (app_icons.SIZE, app_icons.SIZE)
    return result


def test_png_encoding_preserves_transparent_pixel_and_color():
    rgba = bytearray(app_icons.SIZE * app_icons.SIZE * 4)
    rgba[:4] = bytes((255, 42, 9, 173))
    uri = "data:image/png;base64," + base64.b64encode(app_icons._png(rgba)).decode("ascii")
    image = _decode(uri)
    assert image.getpixel((0, 0)) == (255, 42, 9, 173)
    assert image.getpixel((1, 0)) == (0, 0, 0, 0)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows local path policy")
def test_icon_resource_accepts_no_remote_device_relative_or_non_icon_paths(tmp_path, monkeypatch):
    for value in (
        r"\server\share\app.exe",
        chr(92)*2 + "server" + chr(92) + "share" + chr(92) + "app.exe",
        r"\\?\C:\Windows\System32\notepad.exe",
        r"\\.\C:\Windows\System32\notepad.exe",
        r"relative\app.exe",
        "https://example.invalid/app.png",
        r"C:\Windows\System32\notepad.exe:stream",
    ):
        assert app_icons.local_resource(value) is None
        assert app_icons.icon_data_url(value) is None
    text = tmp_path / "secret.txt"
    text.write_text("not an icon", encoding="utf-8")
    assert app_icons.local_resource(str(text)) is None


@pytest.mark.skipif(sys.platform != "win32", reason="Windows native icon cache")
def test_icon_cache_reuses_same_resource_and_invalidates_file_update(tmp_path, monkeypatch):
    exe = tmp_path / "synthetic.exe"
    exe.write_bytes(b"synthetic v1")
    calls = []
    rgba = bytes((10, 20, 30, 255)) * (app_icons.SIZE**2)
    def extract(path, index):
        calls.append((path, index))
        return app_icons._png(rgba)
    monkeypatch.setattr(app_icons, "_resource_png", extract)
    app_icons._cached_icon.cache_clear()
    try:
        first = app_icons.icon_data_url(str(exe), -5)
        assert _decode(first).getpixel((0, 0)) == (10, 20, 30, 255)
        assert app_icons.icon_data_url(str(exe), -5) == first
        assert len(calls) == 1
        # Icon resource indices are independent cache keys.
        assert app_icons.icon_data_url(str(exe), 0) == first
        assert len(calls) == 2
        exe.write_bytes(b"synthetic v2 with different size")
        assert app_icons.icon_data_url(str(exe), -5) == first
        assert len(calls) == 3
    finally:
        app_icons._cached_icon.cache_clear()


@pytest.mark.skipif(sys.platform != "win32", reason="Windows default association")
def test_default_identity_is_verified_and_generic_dispatcher_not_claimed(tmp_path, monkeypatch):
    exe = tmp_path / "real-app.exe"
    exe.touch()
    monkeypatch.setattr(app_icons, "_assoc_string", lambda ext, prop: str(exe) if prop == 2 else "Verified label")
    assert app_icons.default_application("html") == (exe.resolve(), "Verified label")
    host = tmp_path / "ApplicationFrameHost.exe"
    host.touch()
    monkeypatch.setattr(app_icons, "_assoc_string", lambda ext, prop: str(host) if prop == 2 else "Not the real app")
    assert app_icons.default_application("html") is None
    assert app_icons.default_application("../../bad") is None


@pytest.mark.skipif(sys.platform != "win32", reason="Windows real app icons")
def test_real_windows_shell_icons_are_valid_and_failure_keeps_open_choices(tmp_path, monkeypatch):
    file = tmp_path / "synthetic.html"
    file.write_text("<h1>synthetic</h1>", encoding="utf-8")
    normal = open_with.list_apps(file)
    icons = {}
    for row in normal["apps"]:
        assert all(not key.startswith("_") for key in row)
        if row.get("iconDataUrl"):
            image = _decode(row["iconDataUrl"])
            assert image.getchannel("A").getbbox()
            icons[row["name"]] = row["iconDataUrl"]
    # Do not assume optional software exists on a clean Windows CI machine.
    known = [icons[name] for name in ("Microsoft Edge", "Google Chrome", "Visual Studio Code", "Trae CN") if name in icons]
    assert len(set(known)) == len(known)
    default = normal.get("defaultApp")
    if default:
        assert default["name"] and not default["name"].endswith(".exe")
        if default.get("iconDataUrl"):
            _decode(default["iconDataUrl"])
    monkeypatch.setattr(app_icons, "icon_data_url", lambda *args: None)
    fallback = open_with.list_apps(file)
    assert [(row["id"], row["name"], row["recommended"]) for row in fallback["apps"]] == [
        (row["id"], row["name"], row["recommended"]) for row in normal["apps"]
    ]
    assert fallback["defaultAvailable"] and fallback["pickerAvailable"]
    assert all("iconDataUrl" not in row for row in fallback["apps"])

