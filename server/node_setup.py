"""node 运行时的按需安装。

MathJax 完整 TeX 引擎（``cases`` / ``aligned`` / ``bmatrix`` 等环境）要靠
``paperead/vendor/mathjax/tex2svg_server.js`` 执行，而这个脚本需要 node。
node.exe 解压后约 80MB，塞进安装包会顶破 Gitee 单附件上限，所以改为首次
启动在后台下载一个只含 ``node.exe`` 的精简压缩包（约 30MB），解压到
``<数据目录>/engines/node/<version>``，之后离线可用。

整个流程只用 ``urllib`` 读网络、``zipfile`` 解压，不创建任何子进程，
因此不会弹出 cmd / PowerShell 窗口；装好后用隐藏窗口的方式跑一次
``node --version`` 做完整性校验。失败时静默记录状态，公式自动回退
mathtext / 裁图，不影响应用启动。
"""

from __future__ import annotations

import hashlib
import re
from functools import lru_cache
import logging
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

from server import deps_source

log = logging.getLogger("paperead.node")

NODE_VERSION = "24.22.3"
ASSET_NAME = f"node-{NODE_VERSION}-win-x64-lite.zip"
# Official executable digest is fixed even when the archive is repacked.
NODE_EXE_SHA256 = "86FC4785327DB5F5C7558DC6156C543B433C313E813A222E088086222AB4AFA6"
ASSET_SHA256 = ""  # Optional compressed archive hash; extracted executable is always pinned.
OFFICIAL_EXE_URL = f"https://nodejs.org/dist/v{NODE_VERSION}/win-x64/node.exe"
MAX_NODE_BYTES = 128 * 1024 * 1024
CHUNK = 256 * 1024

_LOCK = threading.Lock()
_THREAD: threading.Thread | None = None
_STATE: dict[str, Any] = {
    "status": "idle",  # idle | running | done | error
    "phase": "",  # download | extract | verify | done
    "percent": 0,
    "bytes": 0,
    "total": 0,
    "error": "",
    "startedAt": 0,
    "finishedAt": 0,
}


def install_dir() -> Path:
    """下载的 node 存放位置：``<数据目录>/engines/node/<version>``。"""
    from server.runtime import default_data_dir

    return default_data_dir() / "engines" / "node" / NODE_VERSION


def compatible_version(value: str) -> bool:
    match = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", value.strip())
    if not match:
        return False
    major, minor, patch = map(int, match.groups())
    return (major == 24 and (minor, patch) >= (22, 3)) or (major, minor, patch) >= (26, 13, 1)


@lru_cache(maxsize=128)
def _probe_version(path: str, mtime_ns: int, size: int) -> bool:
    from server.winproc import run_hidden
    try:
        result = run_hidden([path, "--version"], capture_output=True, text=True, timeout=5)
        return result.returncode == 0 and compatible_version(result.stdout or "")
    except (OSError, subprocess.SubprocessError):
        return False


def compatible_exe(path: Path) -> bool:
    try:
        stat = path.stat()
        return path.is_file() and _probe_version(str(path.resolve()), stat.st_mtime_ns, stat.st_size)
    except OSError:
        return False


def installed_exe() -> Path | None:
    target = install_dir() / "node.exe"
    return target if compatible_exe(target) else None


def system_exe() -> Path | None:
    """本机已有可用的 node（内置 vendor 或 PATH）。

    下载的这份只是兜底：用户机器/安装包里本来就有 node 时不应该再拉 32MB。
    """
    env = os.environ.get("PAPEREAD_NODE", "").strip()
    if env:
        path = Path(env)
        if compatible_exe(path):
            return path
    base = getattr(sys, "_MEIPASS", None)
    roots: list[Path] = [Path(base)] if base else []
    roots.append(Path(__file__).resolve().parent.parent)
    for root in roots:
        for rel in (Path("vendor") / "node", Path("paperead") / "vendor" / "node"):
            candidate = root / rel / ("node.exe" if os.name == "nt" else "node")
            if compatible_exe(candidate):
                return candidate
    from server.dependency_paths import bundled_dependency_root, dependency_data_roots, find_system_executable

    bundled = bundled_dependency_root()
    if bundled is not None:
        candidate = bundled / "engines" / "node" / NODE_VERSION / "node.exe"
        if compatible_exe(candidate):
            return candidate
    found = find_system_executable("node") or find_system_executable("node.exe")
    if found and compatible_exe(Path(found)):
        return Path(found)
    for key in ("PROGRAMFILES", "ProgramFiles(x86)", "LOCALAPPDATA"):
        base = os.environ.get(key)
        if base:
            for candidate in (Path(base) / "nodejs" / "node.exe", Path(base) / "Programs" / "nodejs" / "node.exe"):
                if compatible_exe(candidate):
                    return candidate
    for root in dependency_data_roots()[1:]:
        node_root = root / "engines" / "node"
        preferred = node_root / NODE_VERSION / "node.exe"
        if compatible_exe(preferred):
            return preferred
        try:
            for candidate in sorted(node_root.glob("*/node.exe"), key=lambda p: tuple(int(x) for x in p.parent.name.split(".")) if re.fullmatch(r"\d+\.\d+\.\d+", p.parent.name) else (0,), reverse=True):
                if compatible_exe(candidate):
                    return candidate
        except OSError:
            continue
    return None


def _sources() -> list[str]:
    override = os.environ.get("PAPEREAD_NODE_URL", "").strip()
    if override:
        return [override]
    from paperead import __version__

    # 依赖仓库优先（固定 tag，不随 App 版本覆盖），主仓库旧地址兜底。
    return deps_source.release_urls(
        ASSET_NAME,
        extra=[
            f"https://gitee.com/deng_xiaohui/paperead/releases/download/latest/{ASSET_NAME}",
            f"https://gitee.com/deng_xiaohui/paperead/releases/download/v{__version__}/{ASSET_NAME}",
            f"https://ghproxy.net/https://github.com/xiaohui-plus/Paperead/releases/latest/download/{ASSET_NAME}",
            f"https://github.com/xiaohui-plus/Paperead/releases/latest/download/{ASSET_NAME}",
        ],
    )[:2] + [OFFICIAL_EXE_URL]


def status() -> dict[str, Any]:
    with _LOCK:
        data = dict(_STATE)
    local = installed_exe()
    system = system_exe()
    data["installed"] = local is not None
    data["system"] = str(system or "")
    # ``usable`` = 公式引擎现在就能用（下载的 / 内置的 / 系统 node 任一存在）。
    data["usable"] = bool(local or system)
    data["version"] = NODE_VERSION
    alive = _THREAD is not None and _THREAD.is_alive()
    data["threadAlive"] = alive
    if data["usable"] and data["status"] in ("idle", "error") and os.environ.get("PAPEREAD_MOCK") != "1":
        data.update(status="done", phase="done", percent=100, error="")
    elif data["status"] == "running" and not alive:
        data["status"] = "error"
        data["error"] = data.get("error") or "下载线程已退出，请重试。"
    return data


def _set(**fields: Any) -> None:
    with _LOCK:
        _STATE.update(fields)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while True:
            block = handle.read(CHUNK)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest().upper()


def _download(url: str, target: Path) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "paperead"})
    with urllib.request.urlopen(request, timeout=60) as response:
        # Gitee 空仓库 / 缺少附件会返回 200 + JSON 错误，或 302 到仓库首页 HTML。
        content_type = (response.headers.get("Content-Type") or "").lower()
        if content_type.startswith("application/json"):
            detail = response.read(400).decode("utf-8", errors="replace")
            raise ValueError(f"下载源返回错误：{detail.strip()}")
        if "html" in content_type:
            raise ValueError("下载源返回网页而不是文件（依赖仓库为空或附件不存在）")
        total = int(response.headers.get("Content-Length") or 0)
        done = 0
        with target.open("wb") as handle:
            while True:
                block = response.read(CHUNK)
                if not block:
                    break
                done += len(block)
                if done > MAX_NODE_BYTES:
                    raise ValueError("Node 下载超过大小限制")
                handle.write(block)
                _set(phase="download", bytes=done, total=total)
                if total:
                    _set(percent=min(93, int(done * 93 / total)))
    if ASSET_SHA256 and zipfile.is_zipfile(target) and _sha256(target) != ASSET_SHA256:
        target.unlink(missing_ok=True)
        raise ValueError("下载内容校验失败，请重试")


def _extract(archive: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as bundle:
        member = next(
            (name for name in bundle.namelist() if name.lower().endswith("node.exe")),
            None,
        )
        if member is None:
            raise ValueError("压缩包里没有 node.exe")
        if bundle.getinfo(member).file_size > MAX_NODE_BYTES:
            raise ValueError("Node 解压超过大小限制")
        with bundle.open(member) as source, target.open("wb") as handle:
            while True:
                block = source.read(CHUNK)
                if not block:
                    break
                handle.write(block)


def _verify(exe: Path) -> None:
    """隐藏窗口跑一次 ``node --version``，确认拿到的确实是可用的 node。"""
    from server.winproc import run_hidden

    try:
        result = run_hidden(
            [str(exe), "--version"],
            capture_output=True,
            text=True,
            timeout=15,
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError(f"node 无法运行：{error}") from error
    output = (result.stdout or "").strip()
    if result.returncode != 0 or output != f"v{NODE_VERSION}":
        raise ValueError("下载的 node 无法运行")


def _apply_to_mathjax() -> None:
    """把装好的 node 注册给 MathJax 渲染器，立即生效（不必重启）。"""
    exe = installed_exe()
    if exe is None:
        return
    try:
        from paperead import mathjax_render

        mathjax_render.set_node_path(str(exe))
    except Exception:  # noqa: BLE001 - 注册失败不影响下载结果
        log.warning("注册 node 到 MathJax 失败", exc_info=True)


def _run() -> None:
    work = install_dir()
    work.mkdir(parents=True, exist_ok=True)
    archive = work / ASSET_NAME
    candidate = work / "node.pending.exe"
    errors: list[str] = []
    for url in _sources():
        host = url.split("/")[2] if "://" in url else url
        try:
            _set(phase="download", percent=0, bytes=0, total=0, error="")
            _download(url, archive)
            _set(phase="extract", percent=94)
            if zipfile.is_zipfile(archive):
                _extract(archive, candidate)
            else:
                archive.replace(candidate)
            _set(phase="verify", percent=97)
            if _sha256(candidate) != NODE_EXE_SHA256:
                raise ValueError("Node 可执行文件校验失败")
            _verify(candidate)
            candidate.replace(work / "node.exe")
            archive.unlink(missing_ok=True)
            _apply_to_mathjax()
            _set(status="done", phase="done", percent=100, finishedAt=int(time.time()))
            log.info("node 运行时已安装：%s", work)
            return
        except (
            OSError,
            ValueError,
            zipfile.BadZipFile,
            urllib.error.URLError,
        ) as error:
            errors.append(f"{host}: {error}")
            log.warning("node 运行时下载失败（%s）：%s", host, error)
            archive.unlink(missing_ok=True)
            candidate.unlink(missing_ok=True)
            # 换源时不清零已下载字节的「已完成」，但重新下载会重新计数；
            # 这里只更新失败源，避免界面一直停在旧源的错误上。
            _set(phase="download", error=f"{host}：{error}，正在尝试备用下载源…")
    _set(
        status="error",
        phase="error",
        error="；".join(errors)[-800:] or "下载失败",
        finishedAt=int(time.time()),
    )


def start() -> dict[str, Any]:
    """开始后台下载；已装好/本机已有 node 或正在下载时直接返回当前状态。"""
    global _THREAD
    existing = installed_exe() or system_exe()
    if existing is not None:
        try:
            from paperead import mathjax_render

            mathjax_render.set_node_path(str(existing))
        except Exception:  # noqa: BLE001 - registration failure must not start a duplicate download
            log.warning("Unable to register existing Node runtime", exc_info=True)
        _set(status="done", phase="done", percent=100, error="")
        return status()
    with _LOCK:
        if _THREAD is not None and _THREAD.is_alive():
            return dict(_STATE)
        if _STATE.get("status") == "running":
            _STATE.update(status="error", phase="error", error="下载线程已退出，请重试。")
        _STATE.update(
            status="running",
            phase="download",
            percent=0,
            bytes=0,
            total=0,
            error="",
            startedAt=int(time.time()),
            finishedAt=0,
        )
        _THREAD = threading.Thread(target=_run, daemon=True, name="node-install")
        _THREAD.start()
    return status()


def start_if_missing() -> None:
    """应用启动时调用：本机已经能用 node 时不要重复下载 32MB。"""
    if os.environ.get("PAPEREAD_MOCK") == "1":
        return
    if os.name != "nt":
        # 目前只发布 Windows 精简包；其他平台交给系统 node。
        return
    exe = installed_exe()
    if exe is not None:
        _set(status="done", phase="done", percent=100)
        _apply_to_mathjax()
        return
    # 内置 vendor 或系统 PATH 里已有 node：公式引擎可以直接用，无需再下载。
    existing = system_exe()
    if existing is not None:
        try:
            from paperead import mathjax_render

            mathjax_render.set_node_path(str(existing))
        except Exception:  # noqa: BLE001 - 注册失败不影响下载判断
            pass
        _set(status="done", phase="done", percent=100)
        return
    # Disabling automatic downloads must not disable reuse of a local Node.
    if os.environ.get("PAPEREAD_NODE_AUTODOWNLOAD", "1") == "0":
        return
    st = status()
    if st["status"] == "running":
        return
    try:
        start()
    except OSError:
        pass