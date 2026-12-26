"""拉取 paper-notes 原文。

部分网络环境下 Python 的 TLS 握手会被直接重置（WinError 10054），
但系统 curl 可以正常访问。这里统一封装：httpx 优先，失败回退 curl。
"""

from __future__ import annotations

import shutil
import subprocess
import tempfile
import time
from urllib.parse import urljoin, urlsplit
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import httpx

from server.winproc import run_hidden

USER_AGENT = "Paperead/notes (+https://github.com/xiaohui-plus/Paperead)"
MAX_PDF_BYTES = 100 * 1024 * 1024
_parallel_supported: bool | None = None


def _curl(url: str, timeout: int) -> bytes:
    try:
        completed = run_hidden(
            ["curl", "-sL", "--max-time", str(timeout), "-A", USER_AGENT, url],
            capture_output=True,
            timeout=timeout + 10,
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise RuntimeError(f"curl 不可用：{error}") from error
    if completed.returncode != 0 or not completed.stdout:
        detail = completed.stderr.decode("utf-8", "ignore").strip()[:120]
        raise RuntimeError(detail or f"curl 退出码 {completed.returncode}")
    return completed.stdout


def http_get_bytes(
    url: str,
    timeout: int = 45,
    max_bytes: int | None = None,
    prefer_curl: bool = True,
) -> bytes:
    """本机 httpx 直连 GitHub 系会被 RST，默认先走 curl，失败再回退 httpx。"""
    if prefer_curl:
        try:
            data = _curl(url, min(timeout, 12))
            if max_bytes is not None and len(data) > max_bytes:
                raise ValueError("文件超过大小上限")
            return data
        except (RuntimeError, ValueError):
            pass

    data: bytes | None = None
    try:
        with httpx.Client(
            follow_redirects=True, timeout=timeout, headers={"User-Agent": USER_AGENT}
        ) as client:
            with client.stream("GET", url) as response:
                if response.status_code == 200:
                    chunks: list[bytes] = []
                    total = 0
                    for chunk in response.iter_bytes():
                        total += len(chunk)
                        if max_bytes is not None and total > max_bytes:
                            raise ValueError("文件超过大小上限")
                        chunks.append(chunk)
                    data = b"".join(chunks)
    except (httpx.HTTPError, ValueError):
        data = None

    if data is None:
        data = _curl(url, timeout)
        if max_bytes is not None and len(data) > max_bytes:
            raise ValueError("文件超过大小上限")
    return data


def _allowed_pdf_target(url: str, allowed_hosts: set[str]) -> None:
    """Only exact trusted academic hosts, including every redirect hop."""
    try:
        target = urlsplit(url)
        permitted = (
            target.scheme == "https" and target.hostname in allowed_hosts
            and not target.username and not target.password
            and target.port in (None, 443)
            and not any(ch in url for ch in "\r\n\t\\")
        )
    except ValueError:
        permitted = False
    if not permitted:
        raise RuntimeError("论文下载重定向到了不受支持的地址")


def _pdf_hop(url: str, timeout: float, max_bytes: int) -> tuple[int, str, bytes]:
    # Never use the legacy follow-redirects helpers for note-supplied PDF URLs.
    try:
        with httpx.Client(follow_redirects=False, timeout=timeout, headers={"User-Agent": USER_AGENT}) as client:
            with client.stream("GET", url) as response:
                if response.is_redirect:
                    return response.status_code, response.headers.get("location", ""), b""
                if response.status_code != 200:
                    return response.status_code, "", b""
                chunks: list[bytes] = []
                total = 0
                for chunk in response.iter_bytes():
                    total += len(chunk)
                    if total > max_bytes:
                        raise ValueError("文件超过大小上限")
                    chunks.append(chunk)
                return 200, "", b"".join(chunks)
    except httpx.TransportError:
        # Windows TLS fallback: curl does not follow redirects, and the target
        # has already been validated by the caller. Bound the body on disk.
        with tempfile.TemporaryDirectory(prefix="paperead-pdf-hop-") as temp:
            body = Path(temp) / "body"
            headers = Path(temp) / "headers"
            result = run_hidden(
                ["curl", "-sS", "--proto", "=https", "--max-redirs", "0",
                 "--max-time", str(max(1, int(timeout))), "--max-filesize", str(max_bytes),
                 "-A", USER_AGENT, "-D", str(headers), "-o", str(body), "-w", "%{http_code}", url],
                capture_output=True, timeout=timeout + 3,
            )
            if result.returncode == 63 or (body.exists() and body.stat().st_size > max_bytes):
                raise ValueError("文件超过大小上限")
            if result.returncode != 0:
                raise RuntimeError("论文下载连接失败")
            status = int(result.stdout.decode("ascii").strip()[-3:])
            locations = []
            for line in headers.read_text(encoding="iso-8859-1").splitlines():
                if line.lower().startswith("location:"):
                    locations.append(line.split(":", 1)[1].strip())
            return status, locations[-1] if locations else "", body.read_bytes() if status == 200 else b""


def http_get_paper_pdf(url: str, allowed_hosts: set[str], timeout: int = 60,
                       max_bytes: int = MAX_PDF_BYTES) -> bytes:
    """Fetch a bounded PDF, validating every redirect before sending a request."""
    deadline = time.monotonic() + timeout
    for _ in range(5):
        _allowed_pdf_target(url, allowed_hosts)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RuntimeError("论文下载超时")
        status, location, data = _pdf_hop(url, remaining, max_bytes)
        if status == 200:
            if len(data) > max_bytes:
                raise ValueError("文件超过大小上限")
            return data
        if status in (301, 302, 303, 307, 308) and location:
            url = urljoin(url, location)
            continue
        raise RuntimeError(f"论文下载返回 HTTP {status}")
    raise RuntimeError("论文下载重定向次数过多")


def http_get_text(url: str, timeout: int = 12) -> str:
    return http_get_bytes(url, timeout=timeout).decode("utf-8", "replace")

def http_get_prefix(url: str, limit: int = 8192, timeout: int = 6) -> str:
    """只取文件开头若干字节：笔记的 front-matter 都在头部，不必下全文。

    GitHub 系在本机会先被 httpx 重置、白等数秒，因此与正文一致走 curl 优先。
    """
    try:
        completed = run_hidden(
            ["curl", "-fsL", "--max-time", str(timeout), "-A", USER_AGENT,
             "-r", f"0-{limit - 1}", url],
            capture_output=True,
            timeout=timeout + 10,
        )
        if completed.returncode == 0 and completed.stdout:
            return completed.stdout[:limit].decode("utf-8", "replace")
    except (OSError, subprocess.SubprocessError):
        pass

    try:
        with httpx.Client(
            follow_redirects=True, timeout=timeout, headers={"User-Agent": USER_AGENT}
        ) as client:
            headers = {"Range": f"bytes=0-{limit - 1}"}
            with client.stream("GET", url, headers=headers) as response:
                if response.status_code in (200, 206):
                    chunks: list[bytes] = []
                    total = 0
                    for chunk in response.iter_bytes():
                        chunks.append(chunk)
                        total += len(chunk)
                        if total >= limit:
                            break
                    return b"".join(chunks)[:limit].decode("utf-8", "replace")
    except httpx.HTTPError:
        pass
    raise RuntimeError("摘要拉取失败")


def _prefix_many_fallback(urls: list[str], limit: int, timeout: int) -> list[str]:
    """For old Windows curl, use a few hidden single requests rather than an
    unsupported --parallel flag or an unbounded number of subprocesses."""
    def fetch(url: str) -> str:
        try:
            return http_get_prefix(url, limit=limit, timeout=min(timeout, 6))
        except Exception:
            return ""
    with ThreadPoolExecutor(max_workers=min(6, max(1, len(urls)))) as pool:
        return list(pool.map(fetch, urls))


def http_get_prefix_many(
    urls: list[str], limit: int = 8192, timeout: int = 12
) -> list[str]:
    """Parallel curl where supported; bounded fallback on Windows 7.55."""
    global _parallel_supported
    if not urls:
        return []
    if _parallel_supported is False:
        return _prefix_many_fallback(urls, limit, timeout)

    try:
        folder = Path(tempfile.mkdtemp(prefix="paperead-prefix-"))
    except OSError:
        return _prefix_many_fallback(urls, limit, timeout)

    try:
        files = [folder / f"{index}.part" for index in range(len(urls))]
        command = [
            "curl", "-fsL", "--parallel", "--parallel-max", "24",
            "--max-time", str(timeout), "-A", USER_AGENT,
        ]
        for url, target in zip(urls, files):
            command += ["-r", f"0-{limit - 1}", "-o", str(target), url]
        try:
            result = run_hidden(command, capture_output=True, timeout=timeout + 20)
            message = result.stderr.decode("utf-8", "replace").lower()
            if result.returncode and "parallel" in message and ("unknown" in message or "unrecognized" in message or result.returncode == 2):
                _parallel_supported = False
                return _prefix_many_fallback(urls, limit, timeout)
            if result.returncode == 0:
                _parallel_supported = True
        except OSError:
            return _prefix_many_fallback(urls, limit, timeout)
        except subprocess.SubprocessError:
            # A timed-out batch can still have completed some independent files.
            pass
        out: list[str] = []
        for target in files:
            try:
                out.append(target.read_bytes()[:limit].decode("utf-8", "replace"))
            except OSError:
                out.append("")
        return out
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def _race(urls: list[str], task) -> bytes | str:
    """多个源并发请求，取最先成功的结果，不再串行等慢源。"""
    if not urls:
        raise RuntimeError("没有可用来源")
    pool = ThreadPoolExecutor(max_workers=len(urls))
    last: Exception | None = None
    try:
        futures = [pool.submit(task, url) for url in urls]
        for future in as_completed(futures):
            try:
                return future.result()
            except Exception as error:  # 单源失败，等下一个
                last = error
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    raise RuntimeError(str(last) if last else "所有来源都失败")


def http_get_text_any(urls: list[str], timeout: int = 8) -> str:
    return str(_race(urls, lambda url: http_get_text(url, timeout=timeout)))


def http_get_prefix_any(urls: list[str], limit: int = 8192, timeout: int = 6) -> str:
    return str(_race(urls, lambda url: http_get_prefix(url, limit=limit, timeout=timeout)))


def http_download(url: str, dest: Path, timeout: int = 600) -> int:
    """流式下载到文件；大包不能先读进内存。"""
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        with httpx.Client(
            follow_redirects=True, timeout=timeout, headers={"User-Agent": USER_AGENT}
        ) as client:
            with client.stream("GET", url) as response:
                if response.status_code == 200:
                    total = 0
                    with dest.open("wb") as handle:
                        for chunk in response.iter_bytes():
                            handle.write(chunk)
                            total += len(chunk)
                    if total:
                        return total
    except httpx.HTTPError:
        pass

    completed = run_hidden(
        ["curl", "-sL", "--max-time", str(timeout), "-A", USER_AGENT,
         "-o", str(dest), url],
        capture_output=True,
        timeout=timeout + 30,
    )
    if completed.returncode != 0 or not dest.is_file() or dest.stat().st_size == 0:
        detail = completed.stderr.decode("utf-8", "ignore").strip()[:120]
        raise RuntimeError(detail or "下载镜像包失败")
    return dest.stat().st_size
