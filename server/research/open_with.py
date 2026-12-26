"""Open local project documents with installed applications.

Windows uses Shell association enumeration and invocation rather than parsing
registry command strings. Choices are re-enumerated at launch; the client can
never supply an executable path or shell command. Source/script files are
offered only verified installed editors (never their executable association).
"""
from __future__ import annotations

import ctypes
import hashlib
import os
import subprocess
import sys
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from . import app_icons

# Only document-like formats can use Shell execution/default associations.
DOCUMENTS = frozenset(("""
pdf doc docx docm odt rtf wps xls xlsx xlsm xlsb ods csv tsv ppt pptx pptm odp
txt text md markdown mdx log bib ris tex epub json jsonl json5 yaml yml toml xml
html htm xhtml css scss less svg png jpg jpeg gif webp bmp tif tiff ico heic avif
mp3 wav ogg m4a flac aac mp4 webm mov avi mkv wmv srt vtt zip rar 7z tar gz
ipynb sql db sqlite sqlite3 psd ai stl obj gltf glb step stp
""").split())
SOURCE = frozenset(("""
js mjs cjs jsx ts tsx mts cts py pyw pyi rb php pl lua r jl m c h cpp cc cxx hpp
cs java kt kts go rs swift vue svelte sh bash zsh fish ps1 psm1 psd1 bat cmd vbs
vbe wsf wsh ahk ini conf cfg env gitignore dockerfile makefile
""").split())
SAFE_EDITOR_EXES = frozenset(("code.exe", "code - insiders.exe", "cursor.exe", "trae.exe",
    "trae cn.exe", "notepad.exe", "notepad++.exe", "notepad3.exe", "pycharm64.exe",
    "idea64.exe", "sublime_text.exe", "hbuilderx.exe", "codearts.exe", "codebuddy.exe"))
EDITABLE = SOURCE | frozenset("txt text md markdown mdx log bib ris tex csv tsv json jsonl json5 yaml yml toml xml html htm xhtml css scss less svg ipynb sql srt vtt".split())


class OpenWithError(RuntimeError):
    pass


def _ext(path: Path) -> str:
    return path.suffix.lower().lstrip(".")


def _id(prefix: str, value: str) -> str:
    return prefix + "-" + hashlib.sha256(value.casefold().encode("utf-8")).hexdigest()[:24]


class GUID(ctypes.Structure):
    _fields_ = [("Data1", ctypes.c_uint32), ("Data2", ctypes.c_uint16),
                ("Data3", ctypes.c_uint16), ("Data4", ctypes.c_ubyte * 8)]

    @classmethod
    def parse(cls, value: str) -> "GUID":
        return cls.from_buffer_copy(uuid.UUID(value).bytes_le)


@contextmanager
def _com():
    ole = ctypes.WinDLL("ole32")
    ole.CoUninitialize.restype = None
    ole.CoUninitialize.argtypes = []
    # OleDLL raises on failed HRESULT; WinDLL lets us handle RPC_E_CHANGED_MODE.
    init = ctypes.WinDLL("ole32").CoInitializeEx
    init.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    init.restype = ctypes.c_long
    hr = init(None, 2)  # COINIT_APARTMENTTHREADED
    if hr < 0 and hr & 0xffffffff != 0x80010106:
        raise OpenWithError("无法初始化 Windows 打开方式")
    try:
        yield
    finally:
        if hr >= 0:
            ole.CoUninitialize()


def _method(obj: ctypes.c_void_p, index: int, restype, *argtypes):
    table = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    return ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)(table[index])


def _release(obj: ctypes.c_void_p) -> None:
    if obj:
        _method(obj, 2, ctypes.c_ulong)(obj)


def _string(obj: ctypes.c_void_p, index: int) -> str:
    value = ctypes.c_void_p()
    hr = _method(obj, index, ctypes.c_long, ctypes.POINTER(ctypes.c_void_p))(obj, ctypes.byref(value))
    if hr < 0 or not value:
        return ""
    try:
        return ctypes.wstring_at(value)
    finally:
        free = ctypes.WinDLL("ole32").CoTaskMemFree
        free.argtypes = [ctypes.c_void_p]
        free.restype = None
        free(value)


def _handler_icon(handler: ctypes.c_void_p, identity: str) -> str | None:
    """IAssocHandler.GetIconLocation retains application-specific icon indices."""
    value, index = ctypes.c_void_p(), ctypes.c_int()
    try:
        hr = _method(handler, 5, ctypes.c_long, ctypes.POINTER(ctypes.c_void_p),
                     ctypes.POINTER(ctypes.c_int))(handler, ctypes.byref(value), ctypes.byref(index))
        if hr >= 0 and value:
            result = app_icons.icon_data_url(ctypes.wstring_at(value), index.value)
            if result:
                return result
    except (OSError, ValueError, OverflowError):
        pass
    finally:
        if value:
            free = ctypes.WinDLL("ole32").CoTaskMemFree
            free.argtypes = [ctypes.c_void_p]
            free.restype = None
            free(value)
    # The Shell's identity itself is an already verified local application
    # path when absolute; icon_data_url rejects all other identities.
    return app_icons.icon_data_url(identity)


@contextmanager
def _associations(ext: str) -> Iterator[list[tuple[dict[str, Any], ctypes.c_void_p]]]:
    """Retain COM handlers only in their original initialized apartment."""
    with _com():
        shell = ctypes.WinDLL("shell32")
        enum = ctypes.c_void_p()
        fn = shell.SHAssocEnumHandlers
        fn.argtypes = [ctypes.c_wchar_p, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p)]
        fn.restype = ctypes.c_long
        entries: list[tuple[dict[str, Any], ctypes.c_void_p]] = []
        pointers = []
        try:
            if fn("." + ext, 0, ctypes.byref(enum)) >= 0 and enum:
                for _ in range(80):
                    obj, fetched = ctypes.c_void_p(), ctypes.c_ulong()
                    hr = _method(enum, 3, ctypes.c_long, ctypes.c_ulong,
                                 ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_ulong))(
                        enum, 1, ctypes.byref(obj), ctypes.byref(fetched))
                    if hr != 0 or not fetched.value or not obj:
                        break
                    pointers.append(obj)
                    name, label = _string(obj, 3), _string(obj, 4)
                    if not name or not label or len(label) > 180:
                        continue
                    exe_name = Path(name).name.casefold()
                    # Avoid the app itself reimporting documents, and host/interpreter entries.
                    if exe_name in {"paperead.exe", "wscript.exe", "cscript.exe", "cmd.exe",
                                    "powershell.exe", "pwsh.exe", "python.exe", "pythonw.exe",
                                    "mshta.exe", "rundll32.exe", "reg.exe", "iexplore.exe"}:
                        continue
                    if Path(name).is_absolute() and not Path(name).is_file():
                        continue
                    app_id = _id("assoc", name)
                    if any(row["id"] == app_id for row, _ in entries):
                        continue
                    recommended = _method(obj, 6, ctypes.c_long)(obj) == 0
                    entries.append(({"id": app_id, "name": label, "recommended": recommended,
                                     "_identity": name}, obj))
            yield entries
        finally:
            for obj in pointers:
                _release(obj)
            _release(enum)


def _invoke(handler: ctypes.c_void_p, path: Path) -> None:
    # IShellItem -> BHID_DataObject -> IDataObject, then invoke the selected Shell handler.
    shell = ctypes.WinDLL("shell32")
    item, data = ctypes.c_void_p(), ctypes.c_void_p()
    iid_item = GUID.parse("43826d1e-e718-42ee-bc55-a1e261c37bfe")
    bhid_data = GUID.parse("b8c0bd9f-ed24-455c-83e6-d5390c4fe8c4")
    iid_data = GUID.parse("0000010e-0000-0000-c000-000000000046")
    fn = shell.SHCreateItemFromParsingName
    fn.argtypes = [ctypes.c_wchar_p, ctypes.c_void_p, ctypes.POINTER(GUID),
                   ctypes.POINTER(ctypes.c_void_p)]
    fn.restype = ctypes.c_long
    try:
        if fn(str(path), None, ctypes.byref(iid_item), ctypes.byref(item)) < 0 or not item:
            raise OpenWithError("Windows 无法定位此文件")
        bind = _method(item, 3, ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(GUID),
                       ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p))
        if bind(item, None, ctypes.byref(bhid_data), ctypes.byref(iid_data), ctypes.byref(data)) < 0 or not data:
            raise OpenWithError("Windows 无法准备此文件")
        if _method(handler, 8, ctypes.c_long, ctypes.c_void_p)(handler, data) < 0:
            raise OpenWithError("所选应用未能打开文件，请尝试其他应用")
    finally:
        _release(data)
        _release(item)


def _picker(path: Path) -> bool:
    class OpenAsInfo(ctypes.Structure):
        _fields_ = [("file", ctypes.c_wchar_p), ("class_name", ctypes.c_wchar_p),
                    ("flags", ctypes.c_int)]
    with _com():
        fn = ctypes.WinDLL("shell32").SHOpenWithDialog
        fn.argtypes = [ctypes.c_void_p, ctypes.POINTER(OpenAsInfo)]
        fn.restype = ctypes.c_long
        # OAIF_EXEC: ask Windows to open in the selected application.
        # No default association mutation is requested.
        info = OpenAsInfo(str(path), None, 4)
        hr = fn(None, ctypes.byref(info))
        if hr & 0xffffffff == 0x800704c7:
            return False
        if hr < 0:
            raise OpenWithError("Windows 打开方式窗口未能完成")
        return True


def _editor_candidates() -> list[tuple[dict[str, Any], Path]]:
    """Discover known text editors from App Paths and installed PATH directories."""
    import winreg

    definitions = [
        ("Visual Studio Code", "Code.exe", "code.cmd", ("Microsoft VS Code",)),
        ("Visual Studio Code Insiders", "Code - Insiders.exe", "code-insiders.cmd", ("Microsoft VS Code Insiders",)),
        ("Cursor", "Cursor.exe", "cursor.cmd", ("cursor", "Cursor")),
        ("Trae", "Trae.exe", "trae.cmd", ("Trae", "TRAE")),
        ("Notepad++", "notepad++.exe", "", ("Notepad++",)),
        ("记事本", "notepad.exe", "", ()),
    ]
    result = []
    env_dirs = [Path(os.environ[key]) for key in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA") if os.environ.get(key)]
    path_dirs = []
    for value in os.environ.get("PATH", "").split(os.pathsep):
        directory = Path(value.strip('"'))
        if value and directory.is_absolute() and directory != Path.cwd():
            path_dirs.append(directory)
    for label, exe, shim, folders in definitions:
        candidates = []
        for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            for view in (0, winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
                try:
                    with winreg.OpenKey(hive, r"Software\Microsoft\Windows\CurrentVersion\App Paths" + chr(92) + exe, 0,
                                        winreg.KEY_READ | view) as key:
                        candidates.append(Path(os.path.expandvars(str(winreg.QueryValueEx(key, "")[0])).strip('"')))
                except OSError:
                    pass
        for base in env_dirs:
            for folder in folders:
                candidates.extend([base / folder / exe, base / "Programs" / folder / exe])
        if exe == "notepad.exe" and os.environ.get("SystemRoot"):
            candidates.append(Path(os.environ["SystemRoot"]) / "System32" / exe)
        for directory in path_dirs:
            candidates.append(directory / exe)
            if shim and directory.name.casefold() == "bin" and (directory / shim).is_file():
                candidates.append(directory.parent / exe)
        for candidate in candidates:
            if not candidate.is_absolute() or candidate.name.casefold() != exe.casefold() or not candidate.is_file():
                continue
            resolved = candidate.resolve()
            if any(old == resolved for _, old in result):
                break
            result.append(({"id": _id("editor", str(resolved)), "name": label,
                            "recommended": False, "_identity": str(resolved)}, resolved))
            break
    return result


def _public(row: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in row.items() if not k.startswith("_")}


def list_apps(path: Path) -> dict[str, Any]:
    ext = _ext(path)
    can_default = ext in DOCUMENTS
    if sys.platform != "win32":
        return {"apps": [], "defaultAvailable": can_default and sys.platform in ("darwin", "linux"),
                "pickerAvailable": False, "platform": sys.platform}
    rows = []
    if can_default or ext in SOURCE:
        try:
            with _associations(ext) as choices:
                for row, handler in choices:
                    if ((can_default and row["recommended"]) or
                            (ext in EDITABLE and Path(row["_identity"]).name.casefold() in SAFE_EDITOR_EXES)):
                        icon = _handler_icon(handler, row["_identity"])
                        if icon:
                            row["iconDataUrl"] = icon
                        rows.append(row)
        except (OSError, OpenWithError):
            # Windows' native dialog remains available even if enumeration fails.
            pass
    if ext in EDITABLE or path.name.casefold() in ("dockerfile", "makefile", ".gitignore", ".env"):
        existing = {str(row["_identity"]).casefold() for row in rows}
        for row, exe in _editor_candidates():
            if str(row["_identity"]).casefold() not in existing:
                icon = app_icons.icon_data_url(str(exe))
                if icon:
                    row["iconDataUrl"] = icon
                rows.append(row)
    rows.sort(key=lambda row: (not row["recommended"], row["name"].casefold()))
    result = {"apps": [_public(row) for row in rows], "defaultAvailable": can_default,
              "pickerAvailable": can_default, "platform": "win32"}
    if can_default:
        default = app_icons.default_application(ext)
        if default:
            default_exe, default_label = default
            # Match the actual executable, never infer the default from the first
            # recommended row. Prefer its precise Shell icon resource if present.
            matching = next((row for row in rows
                             if app_icons.local_resource(str(row["_identity"]), executable=True) == default_exe), None)
            icon = (matching or {}).get("iconDataUrl") or app_icons.icon_data_url(str(default_exe))
            result["defaultApp"] = {"name": default_label}
            if icon:
                result["defaultApp"]["iconDataUrl"] = icon
    return result


def open_file(path: Path, app_id: str) -> bool:
    ext = _ext(path)
    if app_id == "default" and ext in DOCUMENTS:
        if sys.platform == "win32":
            os.startfile(str(path))
        elif sys.platform in ("darwin", "linux"):
            subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(path)],
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            raise OpenWithError("此系统不支持本地打开")
        return True
    if sys.platform == "win32":
        if app_id == "picker" and ext in DOCUMENTS:
            return _picker(path)
        if app_id.startswith("assoc-") and (ext in DOCUMENTS or ext in SOURCE):
            with _associations(ext) as choices:
                for row, handler in choices:
                    if row["id"] == app_id and ((ext in DOCUMENTS and row["recommended"]) or (ext in EDITABLE and Path(row["_identity"]).name.casefold() in SAFE_EDITOR_EXES)):
                        _invoke(handler, path)
                        return True
        if app_id.startswith("editor-") and (ext in EDITABLE or path.name.casefold() in ("dockerfile", "makefile", ".gitignore", ".env")):
            for row, exe in _editor_candidates():
                if row["id"] == app_id:
                    # Absolute verified executable + single absolute file argument.
                    subprocess.Popen([str(exe), str(path)], cwd=str(exe.parent),
                                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    return True
    raise OpenWithError("此文件不支持该打开方式，或者所选应用已卸载")
