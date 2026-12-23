"""首次启动的依赖安装门控与安装记录。

安装包不内置 pandoc / node / BabelDOC / MiKTeX，首次启动按顺序补齐。
这里做两件事：

1. **串行安装队列**：pandoc → node → BabelDOC → TeX。四路同时下会互抢带宽，
   大文件（引擎分卷 / MiKTeX 宏包）容易超时；串行后每一行进度都可控。
2. **``deps-installed.json`` 安装记录**：四项全部就绪后落盘。之后启动只要记录
   与文件都对得上，前端就不再进入安装加载页。

前端通过 ``GET /api/toolchain/bootstrap`` 轮询本模块；返回的 items 里已经
归一化了各组件自己的状态机（idle / running / error / done）。
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from pathlib import Path
from typing import Any, Callable

log = logging.getLogger("paperead.deps")

RECORD_NAME = "deps-installed.json"
SCHEMA = 1

ORDER = ("pandoc", "node", "babeldoc", "tex")
META: dict[str, tuple[str, str]] = {
    "pandoc": ("Pandoc", "文献导出"),
    "node": ("Node.js", "公式渲染"),
    "babeldoc": ("BabelDOC", "全文翻译引擎"),
    "tex": ("LaTeX", "PDF 排版引擎"),
}
_DISABLE_ENV = {
    "pandoc": "PAPEREAD_PANDOC_AUTODOWNLOAD",
    "node": "PAPEREAD_NODE_AUTODOWNLOAD",
    "babeldoc": "PAPEREAD_BABELDOC_AUTODOWNLOAD",
    "tex": "PAPEREAD_TEX_AUTODOWNLOAD",
}
# 单依赖安装上限：引擎解压与 MiKTeX 装中文包都可能很久。
_ITEM_TIMEOUT = 3600.0

_LOCK = threading.Lock()
_THREAD: threading.Thread | None = None
_LAST_ERROR = ""
_LAST_FAILED_KEY: str | None = None


def record_path() -> Path:
    from server.runtime import default_data_dir

    return default_data_dir() / RECORD_NAME


def _mock() -> bool:
    return os.environ.get("PAPEREAD_MOCK", "0") == "1"


def _disabled(key: str) -> bool:
    return os.environ.get(_DISABLE_ENV[key], "1") == "0"


def _skipped(key: str) -> bool:
    """该依赖在这台机器上不需要安装（显式关闭，或平台不提供 Windows 包）。"""
    if _disabled(key):
        return True
    if os.name != "nt" and key in ("node", "babeldoc", "tex"):
        return True
    return False


def _module_status(key: str) -> dict[str, Any]:
    """读取单项依赖状态。

    任何一项自己探测失败（例如引擎目录权限异常、子进程探测抛错）都只把该项
    标成 error，不能让整个加载页接口 500——那会让前端停在「正在连接本地服务」
    无限重试。
    """
    try:
        if key == "pandoc":
            from server.research import pandoc_setup

            return pandoc_setup.status()
        if key == "node":
            from server import node_setup

            return node_setup.status()
        if key == "babeldoc":
            from server import babeldoc_setup

            return babeldoc_setup.status()
        if key == "tex":
            from server import tex_setup

            return tex_setup.status()
    except Exception as exc:  # noqa: BLE001 - 单项探测失败不能拖垮整个门控
        log.warning("读取依赖状态失败（%s）：%s", key, exc)
        return {
            "status": "error",
            "phase": "",
            "percent": 0,
            "error": f"状态探测失败：{exc}"[:300],
            "probeError": True,
        }
    return {}


def _starter(key: str) -> Callable[..., Any]:
    if key == "pandoc":
        from server.research import pandoc_setup

        return pandoc_setup.start
    if key == "node":
        from server import node_setup

        return node_setup.start
    if key == "babeldoc":
        from server import babeldoc_setup

        return babeldoc_setup.start
    if key == "tex":
        from server import tex_setup

        return tex_setup.start
    raise KeyError(key)


def _installed(key: str, st: dict[str, Any] | None = None) -> bool:
    st = st if st is not None else _module_status(key)
    if key == "pandoc":
        # 安装包内置 / 系统 PATH 里已有 pandoc 也算可用，不再重复下载。
        return bool(st.get("usable") or st.get("installed"))
    if key == "node":
        # 系统 / 安装包内置的 node 也视为可用，不再重复下载。
        return bool(st.get("usable") or st.get("installed"))
    if key == "babeldoc":
        return bool(st.get("ready") or st.get("installed"))
    if key == "tex":
        # 便携版或系统已装（TeX Live / MiKTeX / CTeX）都算就绪：
        # 这台机器本来就有 LaTeX 时不能再去下 250MB。
        return bool(st.get("usable") or st.get("installed"))
    return False


def _version(key: str, st: dict[str, Any]) -> str:
    if key == "pandoc":
        from server.research import pandoc_setup

        return pandoc_setup.PANDOC_VERSION
    if key == "node":
        from server import node_setup

        return node_setup.NODE_VERSION
    if key == "babeldoc":
        return str(st.get("installedVersion") or st.get("version") or "")
    if key == "tex":
        return str(st.get("version") or "")
    return ""


def _percent(st: dict[str, Any]) -> int:
    try:
        value = int(st.get("percent") or 0)
    except (TypeError, ValueError):
        value = 0
    # 进度到 100% 但文件还没落地时不要显示成已完成。
    return max(0, min(99, value))


def _make_item(key: str, st: dict[str, Any]) -> dict[str, Any]:
    title, note = META[key]
    installed = _installed(key, st)
    skipped = _skipped(key)
    status = str(st.get("status") or "idle")
    if installed:
        display, phase, percent = "done", "done", 100
    elif skipped:
        display, phase, percent = "skipped", "done", 100
    elif status == "running":
        display, phase, percent = "running", str(st.get("phase") or ""), _percent(st)
    elif status == "error":
        display, phase, percent = "error", str(st.get("phase") or ""), _percent(st)
    else:
        display, phase, percent = "queued", "", 0
    return {
        "key": key,
        "title": title,
        "note": note,
        "status": display,
        "phase": phase,
        "percent": percent,
        "version": _version(key, st),
        "error": str(st.get("error") or "")[:800] if display == "error" else "",
    }


def _empty_items() -> list[dict[str, Any]]:
    return [
        {
            "key": key,
            "title": META[key][0],
            "note": META[key][1],
            "status": "done",
            "phase": "done",
            "percent": 100,
            "version": "",
            "error": "",
        }
        for key in ORDER
    ]


def _read_record() -> dict[str, Any] | None:
    try:
        raw = record_path().read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _write_record(items: list[dict[str, Any]]) -> None:
    previous = _read_record() or {}
    previous_items = previous.get("items") if isinstance(previous.get("items"), dict) else {}
    now = int(time.time())
    recorded: dict[str, Any] = {}
    for item in items:
        if item["status"] not in ("done", "skipped"):
            continue
        old = previous_items.get(item["key"]) if isinstance(previous_items.get(item["key"]), dict) else {}
        recorded[item["key"]] = {
            "version": item["version"],
            "installedAt": old.get("installedAt") or now,
        }
    payload = {
        "schema": SCHEMA,
        "completed": True,
        "completedAt": previous.get("completedAt") or now,
        "updatedAt": now,
        "items": recorded,
    }
    try:
        path = record_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(path.suffix + ".tmp")
        temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(temp, path)
    except OSError:
        # 写记录失败只影响下次是否还要探测，不影响安装本身。
        log.warning("写入依赖安装记录失败", exc_info=True)


def _record_completed(record: dict[str, Any] | None) -> bool:
    return bool(record and record.get("completed") and record.get("schema") == SCHEMA)


def snapshot(ensure: bool = True) -> dict[str, Any]:
    """四项依赖的统一状态；``ensure`` 时顺手拉起（幂等的）安装队列。"""
    global _LAST_ERROR, _LAST_FAILED_KEY
    if _mock():
        return {
            "ready": True,
            "firstRun": False,
            "items": _empty_items(),
            "error": "",
            "updatedAt": int(time.time() * 1000),
        }

    statuses = {key: _module_status(key) for key in ORDER}
    items = [_make_item(key, statuses[key]) for key in ORDER]
    if _LAST_FAILED_KEY and _LAST_ERROR:
        failed = next((item for item in items if item["key"] == _LAST_FAILED_KEY), None)
        if failed is not None:
            if failed["status"] in ("done", "skipped"):
                # Dependency became available externally; allow the remaining queue.
                _LAST_FAILED_KEY = None
                _LAST_ERROR = ""
            else:
                failed.update(status="error", phase="error", error=_LAST_ERROR)
    ready = all(item["status"] in ("done", "skipped") for item in items)
    if ready:
        _LAST_ERROR = ""
        _LAST_FAILED_KEY = None
        previous = _read_record()
        recorded = previous.get("items", {}) if previous else {}
        if not _record_completed(previous) or not isinstance(recorded, dict) or any(
            not isinstance(recorded.get(item["key"]), dict) or recorded[item["key"]].get("version") != item["version"]
            for item in items
        ):
            _write_record(items)

    record = _read_record()
    record_done = _record_completed(record)

    # 有完整安装记录就以记录为准直接放行，不再因为某次探测抖动/慢而重新弹加载页。
    # 记录在但个别文件被删/损坏时，后台队列会自愈，不阻塞启动。
    if record_done and not ready:
        if ensure:
            start_install()
        return {
            "ready": True,
            "firstRun": False,
            "items": items,
            "error": "",
            "updatedAt": int(time.time() * 1000),
        }

    if ensure and not ready:
        start_install()

    return {
        "ready": ready,
        "firstRun": not record_done,
        "items": items,
        "error": _LAST_ERROR,
        "updatedAt": int(time.time() * 1000),
    }


def _run() -> None:
    global _LAST_ERROR, _LAST_FAILED_KEY
    try:
        for key in ORDER:
            if _skipped(key):
                continue
            current = _module_status(key)
            if _installed(key, current):
                continue
            if current.get("probeError"):
                _LAST_FAILED_KEY = key
                _LAST_ERROR = str(current.get("error") or "Dependency probe failed")
                return
            _LAST_ERROR = ""
            _LAST_FAILED_KEY = None
            try:
                _starter(key)()
            except Exception as exc:  # noqa: BLE001 - 安装启动失败要回显给加载页
                _LAST_FAILED_KEY = key
                _LAST_ERROR = f"{META[key][0]}：{exc}"
                log.warning("依赖安装启动失败（%s）：%s", key, exc)
                return
            deadline = time.time() + _ITEM_TIMEOUT
            while time.time() < deadline:
                st = _module_status(key)
                if _installed(key, st):
                    break
                if st.get("status") == "done":
                    _LAST_FAILED_KEY = key
                    _LAST_ERROR = f"{META[key][0]}: installation completed but no usable executable was found"
                    log.warning("%s", _LAST_ERROR)
                    return
                if st.get("status") == "error":
                    _LAST_FAILED_KEY = key
                    _LAST_ERROR = str(st.get("error") or "")[-800:]
                    log.warning("依赖安装失败（%s）：%s", key, _LAST_ERROR)
                    return
                time.sleep(1.0)
            else:
                _LAST_FAILED_KEY = key
                _LAST_ERROR = f"{META[key][0]}：安装超时"
                log.warning("依赖安装超时（%s）", key)
                return
        # 全部完成：写记录，之后启动不再进加载页。
        snapshot(ensure=False)
    finally:
        with _LOCK:
            _THREAD = None


def start_install() -> None:
    """启动串行安装队列；已有线程在跑时直接返回。"""
    global _THREAD
    if _mock():
        return
    with _LOCK:
        # Polling is observational after a failed attempt: only a user retry restarts it.
        if _LAST_ERROR or (_THREAD is not None and _THREAD.is_alive()):
            return
        _THREAD = threading.Thread(target=_run, daemon=True, name="deps-install")
        _THREAD.start()


def retry(key: str) -> dict[str, Any]:
    """重试失败的那一项：重新拉起队列会从第一个未就绪的依赖继续。"""
    if key not in ORDER:
        raise KeyError(key)
    global _LAST_ERROR, _LAST_FAILED_KEY
    # 队列线程在失败时可能刚 return、还没走完 finally：等它释放后再重启，
    # 否则 start_install 会误判「已有线程在跑」而不重新排队。
    with _LOCK:
        thread = _THREAD
    if thread is not None and thread.is_alive():
        thread.join(timeout=2.0)
        if thread.is_alive():
            return snapshot(ensure=False)
    _LAST_ERROR = ""
    _LAST_FAILED_KEY = None
    if not _skipped(key) and not _installed(key):
        try:
            # 先让该组件自己把状态从 error 重置为 running，重试后界面立即有反馈。
            _starter(key)()
        except Exception as exc:  # noqa: BLE001 - 启动失败仍由队列与状态机回显
            log.warning("重试依赖安装失败（%s）：%s", key, exc)
    start_install()
    return snapshot()