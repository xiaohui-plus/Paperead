"""Local Windows folder chooser (the system IFileOpenDialog).

Never run a command supplied by the web request.  A fixed COM dialog returns
a filesystem directory selected by the user, or None on cancellation.
"""
from __future__ import annotations

import ctypes
import re
import sys
from pathlib import Path
from queue import Queue
from threading import Lock, Thread
from uuid import UUID

_PICK_LOCK = Lock()
_TITLE = "选择工作文件夹 · Paperead"
_CANCELLED_HRESULT = 0x800704C7


class FolderPickerError(RuntimeError):
    """Safe explanation for the UI."""


class FolderPickerUnavailable(FolderPickerError):
    pass


class FolderPickerBusy(FolderPickerError):
    pass


class _GUID(ctypes.Structure):
    _fields_ = [("raw", ctypes.c_ubyte * 16)]


def _guid(value: str) -> _GUID:
    return _GUID.from_buffer_copy(UUID(value).bytes_le)


def _unsigned_hresult(result: int) -> int:
    return int(result) & 0xFFFFFFFF


def _check(result: int, operation: str) -> None:
    if _unsigned_hresult(result) & 0x80000000:
        raise FolderPickerError(f"系统文件夹选择器无法{operation}（0x{_unsigned_hresult(result):08X}），请重试。")


def _method(obj: ctypes.c_void_p, index: int, restype, *argtypes):
    vtable = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    return ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)(vtable[index])


def _release(obj: ctypes.c_void_p) -> None:
    if obj.value:
        _method(obj, 2, ctypes.c_ulong)(obj)


def _initial_folder(raw: str) -> str | None:
    # Do not let a web-supplied starting location initiate UNC/device access.
    # If the stored project folder is gone, the native dialog opens normally.
    # The actual selection is made in the operating system dialog, never here.
    if not isinstance(raw, str) or not re.match(r"^[A-Za-z]:[\\/]", raw):
        return None
    if ":" in raw[2:] or any(ord(c) < 32 for c in raw):
        return None
    try:
        path = Path(raw)
        if not path.is_absolute() or ".." in path.parts:
            return None
        drive_type = ctypes.WinDLL("kernel32").GetDriveTypeW
        drive_type.argtypes = [ctypes.c_wchar_p]
        drive_type.restype = ctypes.c_uint
        if drive_type(path.anchor) not in (2, 3, 5, 6):
            return None
        # Inspect ancestors before entering them. A local drive-letter path
        # may still redirect through a junction to a network share.
        for parent in reversed(path.parents):
            if parent == Path(path.anchor):
                continue
            if getattr(parent.lstat(), "st_file_attributes", 0) & 0x400:
                return None
        if getattr(path.lstat(), "st_file_attributes", 0) & 0x400:
            return None
        return str(path) if path.is_dir() else None
    except (OSError, ValueError, AttributeError):
        return None


def _interactive_desktop() -> bool:
    class _UserObjectFlags(ctypes.Structure):
        _fields_ = [
            ("fInherit", ctypes.c_int), ("fReserved", ctypes.c_int),
            ("dwFlags", ctypes.c_ulong),
        ]
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetProcessWindowStation.argtypes = []
    user32.GetProcessWindowStation.restype = ctypes.c_void_p
    user32.GetUserObjectInformationW.argtypes = [
        ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p,
        ctypes.c_ulong, ctypes.POINTER(ctypes.c_ulong),
    ]
    user32.GetUserObjectInformationW.restype = ctypes.c_int
    station = user32.GetProcessWindowStation()
    flags, needed = _UserObjectFlags(), ctypes.c_ulong()
    return bool(station and user32.GetUserObjectInformationW(
        station, 1, ctypes.byref(flags), ctypes.sizeof(flags), ctypes.byref(needed)
    ) and (flags.dwFlags & 1))  # WSF_VISIBLE


def _pick_windows(initial_path: str, title: str = _TITLE) -> str | None:
    """Run on a dedicated STA thread; no Tk, PowerShell or shell command."""
    if sys.platform != "win32" or not _interactive_desktop():
        raise FolderPickerUnavailable("请在本机 Windows 桌面窗口选择工作文件夹；当前没有可用的系统对话框。")
    ole = ctypes.WinDLL("ole32", use_last_error=True)
    shell = ctypes.WinDLL("shell32", use_last_error=True)
    HRESULT = ctypes.c_long
    PVOID = ctypes.c_void_p
    ole.CoInitializeEx.argtypes = [PVOID, ctypes.c_ulong]
    ole.CoInitializeEx.restype = HRESULT
    ole.CoUninitialize.argtypes = []
    ole.CoUninitialize.restype = None
    ole.CoCreateInstance.argtypes = [
        ctypes.POINTER(_GUID), PVOID, ctypes.c_ulong,
        ctypes.POINTER(_GUID), ctypes.POINTER(PVOID),
    ]
    ole.CoCreateInstance.restype = HRESULT
    ole.CoTaskMemFree.argtypes = [PVOID]
    ole.CoTaskMemFree.restype = None
    shell.SHCreateItemFromParsingName.argtypes = [
        ctypes.c_wchar_p, PVOID, ctypes.POINTER(_GUID), ctypes.POINTER(PVOID),
    ]
    shell.SHCreateItemFromParsingName.restype = HRESULT

    clsid_dialog = _guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")
    iid_dialog = _guid("D57C7288-D4AD-4768-BE02-9D969532D960")
    iid_item = _guid("43826D1E-E718-42EE-BC55-A1E261C37BFE")
    dialog = PVOID()
    initial = PVOID()
    selected = PVOID()
    allocated_path = PVOID()

    # COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE
    _check(ole.CoInitializeEx(None, 0x2 | 0x4), "初始化")
    try:
        _check(ole.CoCreateInstance(
            ctypes.byref(clsid_dialog), None, 1,  # CLSCTX_INPROC_SERVER
            ctypes.byref(iid_dialog), ctypes.byref(dialog)
        ), "启动")

        # IFileDialog::GetOptions/SetOptions. Select folders only, require valid
        # filesystem paths, avoid changing process CWD or Explorer recents.
        options = ctypes.c_ulong()
        _check(_method(dialog, 10, HRESULT, ctypes.POINTER(ctypes.c_ulong))(
            dialog, ctypes.byref(options)
        ), "读取设置")
        flags = (
            0x20 | 0x40 | 0x800 | 0x8 | 0x02000000
        )  # PICKFOLDERS, FORCEFILESYSTEM, PATHMUSTEXIST, NOCHANGEDIR, DONTADDTORECENT
        _check(_method(dialog, 9, HRESULT, ctypes.c_ulong)(dialog, options.value | flags), "设置模式")
        _check(_method(dialog, 17, HRESULT, ctypes.c_wchar_p)(dialog, title), "设置标题")
        _check(_method(dialog, 18, HRESULT, ctypes.c_wchar_p)(dialog, "选择文件夹"), "设置确认按钮")

        start = _initial_folder(initial_path)
        if start and shell.SHCreateItemFromParsingName(
            start, None, ctypes.byref(iid_item), ctypes.byref(initial)
        ) >= 0:
            # SetFolder is just a navigation hint. Failure shouldn't prevent opening.
            _method(dialog, 12, HRESULT, PVOID)(dialog, initial)

        # IModalWindow::Show. No arbitrary foreign window is disabled; the
        # operating system owns the dialog and user chooses/cancels normally.
        result = _method(dialog, 3, HRESULT, PVOID)(dialog, None)
        if _unsigned_hresult(result) == _CANCELLED_HRESULT:
            return None
        _check(result, "打开")
        _check(_method(dialog, 20, HRESULT, ctypes.POINTER(PVOID))(
            dialog, ctypes.byref(selected)
        ), "读取选择")
        # IShellItem::GetDisplayName(SIGDN_FILESYSPATH)
        _check(_method(selected, 5, HRESULT, ctypes.c_uint, ctypes.POINTER(PVOID))(
            selected, 0x80058000, ctypes.byref(allocated_path)
        ), "取得目录")
        path = ctypes.wstring_at(allocated_path.value) if allocated_path.value else ""
        if not path or not Path(path).is_dir():
            raise FolderPickerError("选中的文件夹已不存在或无法读取，请重新选择。")
        return path
    finally:
        if allocated_path.value:
            ole.CoTaskMemFree(allocated_path)
        _release(selected)
        _release(initial)
        _release(dialog)
        ole.CoUninitialize()


def pick_folder(initial_path: str = "", *, title: str = _TITLE) -> str | None:
    """Open exactly one native chooser per process, returning None on Cancel."""
    if sys.platform != "win32":
        raise FolderPickerUnavailable("网页版仅支持本机 Windows 系统文件夹选择器；请使用桌面客户端选择工作文件夹。")
    if not _PICK_LOCK.acquire(blocking=False):
        raise FolderPickerBusy("已有系统文件夹选择窗口，请先完成或取消该窗口。")
    try:
        # FastAPI workers may already be COM-initialized in a different
        # apartment. A fresh STA gives IFileOpenDialog its own message pump.
        result: Queue = Queue(maxsize=1)
        def worker() -> None:
            try:
                result.put((True, _pick_windows(initial_path, title)))
            except BaseException as error:
                result.put((False, error))

        thread = Thread(target=worker, name="paperead-folder-picker-sta", daemon=True)
        thread.start()
        ok, value = result.get()
        thread.join()
        if not ok:
            if isinstance(value, FolderPickerError):
                raise value
            raise FolderPickerError("无法打开系统文件夹选择窗口，请在本机桌面客户端重试。") from value
        return value
    finally:
        _PICK_LOCK.release()
