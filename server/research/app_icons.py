"""Read small, real Windows application icons without executing the application.

Inputs are discovered from the local Windows Shell or already verified editor
executables (never supplied by a web client). Only local icon resources are
accepted; an unavailable resource is a harmless absence, not a launch error.
"""
from __future__ import annotations

import base64
import ctypes
import io
import os
import re
import struct
import sys
import zlib
from functools import lru_cache
from pathlib import Path

SIZE = 36  # 18 CSS px at 2x density
_RESOURCE_EXTENSIONS = frozenset({".exe", ".dll", ".mui", ".icl", ".ico", ".png", ".bmp"})
_URI_PREFIX = "data:image/png;base64,"


def _fn(dll, name, result, *args):
    f = getattr(dll, name)
    f.restype = result
    f.argtypes = list(args)
    return f


def _local_drive(path: Path) -> bool:
    # Reject UNC paths, device paths, network-mapped drives and relative paths
    # before touching the filesystem. Fixed and removable local disks are OK.
    if not path.is_absolute() or not re.fullmatch(r"[a-zA-Z]:", path.drive):
        return False
    drive_type = _fn(ctypes.WinDLL("kernel32"), "GetDriveTypeW", ctypes.c_uint, ctypes.c_wchar_p)
    return drive_type(path.anchor) in (2, 3, 5, 6)  # removable, fixed, optical, RAM disk


def local_resource(value: str, *, executable: bool = False) -> Path | None:
    """Validate a local installed icon resource or executable, fail closed."""
    if sys.platform != "win32" or not value or len(value) > 32767:
        return None
    try:
        name = os.path.expandvars(value.strip().removeprefix("@").strip('"'))
        path = Path(name)
        if not _local_drive(path):
            return None
        # Exclude NTFS alternate streams and anything outside native file paths.
        if ":" in str(path)[2:]:
            return None
        allowed = {".exe"} if executable else _RESOURCE_EXTENSIONS
        if path.suffix.casefold() not in allowed:
            return None
        # Shell-provided installed paths sometimes contain a local junction,
        # but a symlink must never turn icon extraction into a network request.
        # Reject reparse-point ancestors before traversing them.
        for parent in reversed(path.parents):
            if parent == Path(path.anchor):
                continue
            st = parent.lstat()
            if getattr(st, "st_file_attributes", 0) & 0x400:
                return None
        if getattr(path.lstat(), "st_file_attributes", 0) & 0x400:
            return None
        resolved = path.resolve(strict=True)
        if _local_drive(resolved) and resolved.suffix.casefold() in allowed and resolved.is_file():
            return resolved
    except (OSError, ValueError, OverflowError):
        pass
    return None


def _png(rgba: bytes) -> bytes:
    # Encode the tiny bitmap using the standard library. No GUI or screenshot.
    def chunk(kind: bytes, contents: bytes) -> bytes:
        return struct.pack(">I", len(contents)) + kind + contents + struct.pack(">I", zlib.crc32(kind + contents) & 0xffffffff)
    rows = b"".join(b"\x00" + rgba[y * SIZE * 4:(y + 1) * SIZE * 4] for y in range(SIZE))
    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 6))
            + chunk(b"IEND", b""))


class _BitmapInfoHeader(ctypes.Structure):
    _fields_ = [
        ("biSize", ctypes.c_uint32), ("biWidth", ctypes.c_int32), ("biHeight", ctypes.c_int32),
        ("biPlanes", ctypes.c_uint16), ("biBitCount", ctypes.c_uint16),
        ("biCompression", ctypes.c_uint32), ("biSizeImage", ctypes.c_uint32),
        ("biXPelsPerMeter", ctypes.c_int32), ("biYPelsPerMeter", ctypes.c_int32),
        ("biClrUsed", ctypes.c_uint32), ("biClrImportant", ctypes.c_uint32),
    ]


class _BitmapInfo(ctypes.Structure):
    _fields_ = [("header", _BitmapInfoHeader), ("colors", ctypes.c_uint32)]


def _draw_icon(icon: ctypes.c_void_p) -> bytes | None:
    """Convert HICON (alpha or legacy AND/XOR mask) to transparent PNG.

    DrawIconEx on black and white surfaces recovers alpha without guessing
    Windows' mixture of premultiplied alpha and legacy mask bitmaps.
    """
    gdi, user = ctypes.WinDLL("gdi32"), ctypes.WinDLL("user32")
    ptr = ctypes.c_void_p
    new_dc = _fn(gdi, "CreateCompatibleDC", ptr, ptr)
    delete_dc = _fn(gdi, "DeleteDC", ctypes.c_int, ptr)
    new_dib = _fn(gdi, "CreateDIBSection", ptr, ptr, ctypes.POINTER(_BitmapInfo), ctypes.c_uint,
                  ctypes.POINTER(ptr), ptr, ctypes.c_uint32)
    select = _fn(gdi, "SelectObject", ptr, ptr, ptr)
    delete = _fn(gdi, "DeleteObject", ctypes.c_int, ptr)
    draw = _fn(user, "DrawIconEx", ctypes.c_int, ptr, ctypes.c_int, ctypes.c_int, ptr,
               ctypes.c_int, ctypes.c_int, ctypes.c_uint, ptr, ctypes.c_uint)
    dc = new_dc(None)
    if not dc:
        return None
    bitmap = old = None
    try:
        bmi = _BitmapInfo()
        bmi.header.biSize = ctypes.sizeof(_BitmapInfoHeader)
        bmi.header.biWidth = SIZE
        bmi.header.biHeight = -SIZE  # top-down DIB, BGRA
        bmi.header.biPlanes = 1
        bmi.header.biBitCount = 32
        bits = ptr()
        count = SIZE * SIZE * 4
        bitmap = new_dib(dc, ctypes.byref(bmi), 0, ctypes.byref(bits), None, 0)
        if not bitmap or not bits:
            return None
        old = select(dc, bitmap)
        if not old or old == ptr(-1).value:
            old = None
            return None
        backgrounds = []
        for value in (0, 255):
            ctypes.memset(bits, value, count)
            if not draw(dc, 0, 0, icon, SIZE, SIZE, 0, None, 3):  # DI_NORMAL
                return None
            backgrounds.append(ctypes.string_at(bits, count))
        black, white = backgrounds
        rgba = bytearray(count)
        for i in range(0, count, 4):
            differences = [max(0, white[i + c] - black[i + c]) for c in range(3)]
            opacity = 255 - sorted(differences)[1]
            if opacity:
                rgba[i:i + 4] = bytes(
                    [min(255, (black[i + c] * 255 + opacity // 2) // opacity) for c in (2, 1, 0)] + [opacity]
                )
        if not any(rgba[3::4]):
            return None
        return _png(rgba)
    finally:
        if old:
            select(dc, old)
        if bitmap:
            delete(bitmap)
        delete_dc(dc)


def _resource_png(path: str, index: int) -> bytes | None:
    """Extract the exact resource index supplied by IAssocHandler, then release HICON."""
    user, shell = ctypes.WinDLL("user32"), ctypes.WinDLL("shell32")
    ptr = ctypes.c_void_p
    destroy = _fn(user, "DestroyIcon", ctypes.c_int, ptr)
    icon = ptr()
    try:
        # PrivateExtractIconsW supports explicit size as well as signed resource id.
        # ExtractIconExW is the supported fallback on systems where it is absent.
        try:
            extract = _fn(user, "PrivateExtractIconsW", ctypes.c_uint, ctypes.c_wchar_p, ctypes.c_int,
                          ctypes.c_int, ctypes.c_int, ctypes.POINTER(ptr), ctypes.POINTER(ctypes.c_uint),
                          ctypes.c_uint, ctypes.c_uint)
            icon_id = ctypes.c_uint()
            extract(path, index, SIZE, SIZE, ctypes.byref(icon), ctypes.byref(icon_id), 1, 0)
        except AttributeError:
            pass
        if not icon:
            extract_large = _fn(shell, "ExtractIconExW", ctypes.c_uint, ctypes.c_wchar_p, ctypes.c_int,
                                ctypes.POINTER(ptr), ctypes.POINTER(ptr), ctypes.c_uint)
            extract_large(path, index, ctypes.byref(icon), None, 1)
        if icon:
            return _draw_icon(icon)
    finally:
        if icon:
            destroy(icon)
    return None


def _picture_png(path: str) -> bytes | None:
    # Some packaged applications expose icon assets directly (PNG/ICO).
    # Pillow is already used by workspace preview; imports are optional here.
    try:
        from PIL import Image
        if os.path.getsize(path) > 8 * 1024 * 1024:
            return None
        with Image.open(path) as src:
            if src.width > 2048 or src.height > 2048:
                return None
            image = src.convert("RGBA")
            image.thumbnail((SIZE, SIZE), Image.Resampling.LANCZOS)
            canvas = Image.new("RGBA", (SIZE, SIZE))
            canvas.paste(image, ((SIZE - image.width) // 2, (SIZE - image.height) // 2))
            out = io.BytesIO()
            canvas.save(out, "PNG")
            return out.getvalue()
    except (ImportError, OSError, ValueError, OverflowError):
        return None


@lru_cache(maxsize=256)
def _cached_icon(path: str, index: int, modified: int, size: int) -> str | None:
    try:
        suffix = Path(path).suffix.casefold()
        raw = _picture_png(path) if suffix in (".png", ".bmp", ".ico") else _resource_png(path, index)
        if raw and len(raw) <= 16 * 1024:
            return _URI_PREFIX + base64.b64encode(raw).decode("ascii")
    except (OSError, ValueError, OverflowError, ctypes.ArgumentError):
        pass
    return None


def icon_data_url(value: str, index: int = 0) -> str | None:
    """A bounded process-local cache invalidates automatically on app updates."""
    path = local_resource(value)
    if path is None or not -32768 <= index <= 32767:
        return None
    try:
        st = path.stat()
        return _cached_icon(str(path), index, st.st_mtime_ns, st.st_size)
    except (OSError, ValueError, OverflowError):
        return None


def _assoc_string(extension: str, prop: int) -> str:
    query = _fn(ctypes.WinDLL("shlwapi"), "AssocQueryStringW", ctypes.c_long,
                ctypes.c_uint, ctypes.c_uint, ctypes.c_wchar_p, ctypes.c_wchar_p,
                ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_ulong))
    size = ctypes.c_ulong()
    query(0, prop, "." + extension, "open", None, ctypes.byref(size))
    if not 0 < size.value <= 32768:
        return ""
    out = ctypes.create_unicode_buffer(size.value)
    if query(0, prop, "." + extension, "open", out, ctypes.byref(size)) != 0:
        return ""
    return out.value


def default_application(extension: str) -> tuple[Path, str] | None:
    """Resolve the actual default association rather than guessing from recommendation order."""
    if sys.platform != "win32" or not extension or not re.fullmatch(r"[a-z0-9]+", extension):
        return None
    try:
        exe = local_resource(_assoc_string(extension, 2), executable=True)  # ASSOCSTR_EXECUTABLE
        label = _assoc_string(extension, 4)  # ASSOCSTR_FRIENDLYAPPNAME
        # Generic system dispatchers cannot identify the underlying application.
        if (exe is None or not label or len(label) > 180 or exe.name.casefold() in
                {"applicationframehost.exe", "rundll32.exe", "openwith.exe", "explorer.exe",
                 "dllhost.exe", "mshta.exe", "wscript.exe", "cscript.exe", "cmd.exe",
                 "powershell.exe", "pwsh.exe"}):
            return None
        return exe, label
    except (OSError, ValueError, OverflowError):
        return None
