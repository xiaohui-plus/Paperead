"""非桌面壳环境下的研究 agent 启动器。

桌面版由 Tauri 壳分配端口/token、拉起 Node 进程后把
``PAPEREAD_AGENT_PORT`` / ``PAPEREAD_AGENT_TOKEN`` 注入 Python；直接
``python -m server.main``（服务器、容器、源码调试）没有壳，研究/综述
因为读不到这两个变量会一直返回「研究 agent 尚未启动」。

这里作为兜底：环境里没有 agent 端口时，由 Python 自己拉起
``agent/src/bin.mjs``，等 ``/v1/health`` 就绪后再把端口/token 写回环境变量。
壳已经注入时完全不介入，避免桌面版出现两个 agent 进程。
"""

from __future__ import annotations

import json
import logging
import os
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import httpx

from server.runtime import bundle_root
from server import node_setup

log = logging.getLogger("paperead.agent")

DEFAULT_MODEL = "deepseek-v4-flash"
START_TIMEOUT = 90.0


def _env(name: str) -> str:
    return os.environ.get(name, "")


def _is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


class AgentLauncher:
    """在后台线程里启动并守护本地研究 agent。"""

    def __init__(self, data_dir: Path, server_port: int, server_token: str = "") -> None:
        self.data_dir = Path(data_dir)
        self.server_port = int(server_port)
        self.server_token = server_token
        self._proc: subprocess.Popen | None = None

    def start(self) -> None:
        if _env("PAPEREAD_AGENT_PORT"):
            log.info("研究 agent 由外部进程管理：port=%s", _env("PAPEREAD_AGENT_PORT"))
            return
        # 测试里用 TestClient(app) 会触发 lifespan；不拉起真实 agent 进程，
        # 避免每个用例都启动一次 Node 并占用端口。
        if "pytest" in sys.modules or _env("PYTEST_CURRENT_TEST"):
            return
        # 桌面版（frozen）默认不自动拉起：壳已经负责 agent，壳启动失败时
        # Python 再起一份会出现两个 agent 抢同一个数据目录。
        autostart = _env("PAPEREAD_AGENT_AUTOSTART") or ("0" if _is_frozen() else "1")
        if autostart != "1":
            log.info("未注入 PAPEREAD_AGENT_PORT，且自动启动已关闭，研究功能保持离线")
            return
        threading.Thread(target=self._run, name="agent-launcher", daemon=True).start()

    def stop(self) -> None:
        proc, self._proc = self._proc, None
        if proc is None or proc.poll() is not None:
            return
        log.info("停止研究 agent：pid=%d", proc.pid)
        try:
            if os.name == "nt":
                proc.terminate()
            else:
                os.killpg(proc.pid, signal.SIGTERM)
        except OSError:
            pass
        try:
            proc.wait(timeout=5)
            return
        except subprocess.TimeoutExpired:
            pass
        try:
            if os.name == "nt":
                proc.kill()
            else:
                os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass

    def _run(self) -> None:
        try:
            self._launch()
        except Exception:
            log.exception("研究 agent 自动启动失败")

    def _launch(self) -> None:
        agent_dir = _find_agent_dir()
        if agent_dir is None:
            log.warning(
                "未找到可用的 agent/（需要 src/bin.mjs 与 node_modules），研究功能保持离线。"
                "请在 agent/ 下执行 pnpm install 后重启服务。"
            )
            return
        node = _find_node(agent_dir, self.data_dir)
        if node is None and os.name == "nt" and _env("PAPEREAD_NODE_AUTODOWNLOAD") != "0":
            node_setup.start()
            deadline = time.monotonic() + 480
            while node is None and time.monotonic() < deadline:
                if node_setup.status()["status"] == "error":
                    break
                time.sleep(2)
                node = _find_node(agent_dir, self.data_dir)
        if node is None:
            log.warning(
                "未找到 node 运行时，研究功能保持离线。请安装 Node.js 24.22.3（或兼容的 26.13.1+），"
                "或用 PAPEREAD_NODE 指定可执行文件。"
            )
            return

        port = _free_port()
        token = secrets.token_urlsafe(32)
        home = _agent_home(self.data_dir)
        _ensure_profile(agent_dir, home)
        env = self._child_env(agent_dir, node, home, port, token)

        log_path = self.data_dir / "logs" / "agent.log"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        log.info("启动研究 agent：node=%s port=%d 日志=%s", node, port, log_path)
        with log_path.open("a", encoding="utf-8", errors="replace") as stream:
            stream.write(
                f"\n=== {time.strftime('%Y-%m-%d %H:%M:%S')} 启动研究 agent port={port} ===\n"
            )
            stream.flush()
            self._proc = _spawn(node, agent_dir, env, stream)

        if not self._wait_ready(self._proc, port, token):
            self.stop()
            log.warning("研究 agent 启动失败，日志末尾：\n%s", _tail(log_path))
            return

        # 健康检查通过后再写回环境变量：此前 research 代理继续返回
        # 「尚未启动」，前端按原有逻辑退避重试，不会把连接失败当成正式错误。
        os.environ["PAPEREAD_AGENT_PORT"] = str(port)
        os.environ["PAPEREAD_AGENT_TOKEN"] = token
        log.info("研究 agent 已就绪：http://127.0.0.1:%d", port)

    def _child_env(
        self, agent_dir: Path, node: Path, home: Path, port: int, token: str
    ) -> dict[str, str]:
        env = dict(os.environ)
        env["DSH_HOME"] = str(home)
        env["PAPEREAD_DATA"] = str(self.data_dir)
        env["PAPEREAD_AGENT_PORT"] = str(port)
        env["PAPEREAD_AGENT_TOKEN"] = token
        env["PAPEREAD_AGENT_COMPOSE"] = "full"
        env["PAPEREAD_API_BASE"] = f"http://127.0.0.1:{self.server_port}"
        env["PAPEREAD_TOKEN"] = self.server_token

        internal = _env("PAPEREAD_INTERNAL_TOKEN") or self.server_token
        env["PAPEREAD_INTERNAL_TOKEN"] = internal
        if internal:
            # Python 侧的工具接口按同名变量校验，两边必须是同一个值。
            os.environ.setdefault("PAPEREAD_INTERNAL_TOKEN", internal)

        if _env("PAPEREAD_LLM_DIRECT"):
            env.setdefault(
                "PAPEREAD_LLM_KEY",
                _env("PAPEREAD_API_KEY") or _env("DEEPSEEK_API_KEY"),
            )
        else:
            # 与桌面壳一致：默认走本机 LLM 代理，研究输入框里切换模型即时生效。
            env["PAPEREAD_LLM_BASE"] = (
                f"http://127.0.0.1:{self.server_port}/api/llm-proxy/v1"
            )
            # 代理在 PAPEREAD_TOKEN 为空时不校验 Authorization，但 dsh 的
            # provider 要求 apiKeyEnv 非空，否则整轮直接 MISSING_CREDENTIAL。
            env["PAPEREAD_LLM_KEY"] = self.server_token or "paperead-local-proxy"
        env.setdefault("PAPEREAD_MODEL", DEFAULT_MODEL)

        tmp = self.data_dir / "tmp"
        tmp.mkdir(parents=True, exist_ok=True)
        env["TMP"] = env["TEMP"] = env["TMPDIR"] = str(tmp)
        env["PAPEREAD_PYTHON"] = sys.executable

        node_dir = str(node.parent)
        path = env.get("PATH", "")
        env["PATH"] = f"{node_dir}{os.pathsep}{path}" if path else node_dir
        return env

    def _wait_ready(self, proc: subprocess.Popen, port: int, token: str) -> bool:
        deadline = time.monotonic() + START_TIMEOUT
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                return False
            if _healthy(port, token):
                return True
            time.sleep(0.25)
        return False


def _usable_agent_dir(candidate: Path) -> bool:
    """A partial npm install must not mask a complete installed runtime."""
    required = (
        "src/bin.mjs",
        "bundle/cordis.patch.yml",
        "node_modules/@deepseek-ai/dsh-app-boot/package.json",
        "node_modules/@deepseek-ai/dsh-base/cordis.patch.yml",
    )
    return all((candidate / rel).is_file() for rel in required)


def _installed_agent_candidates() -> list[Path]:
    """Known Windows install locations, including a portable install on the
    source checkout's drive. Do not scan the disk or open another library."""
    if os.name != "nt":
        return []
    roots: list[Path] = []
    local = _env("LOCALAPPDATA")
    if local:
        roots.extend((Path(local) / "Programs", Path(local)))
    for var in ("ProgramFiles", "ProgramFiles(x86)"):
        value = _env(var)
        if value:
            roots.append(Path(value))
    anchor = bundle_root().anchor
    if anchor:
        roots.append(Path(anchor))
    return [root / "Paperead" / "resources" / "agent" for root in roots]


def _compatible_installed_agent(candidate: Path, source: Path) -> bool:
    """Only reuse an installed payload matching this checkout's declared
    runtime dependencies. Source installs and explicit overrides take priority."""
    if not _usable_agent_dir(candidate):
        return False
    try:
        expected = json.loads((source / "package.json").read_text(encoding="utf-8"))
        actual = json.loads((candidate / "package.json").read_text(encoding="utf-8"))
        dependencies = expected.get("dependencies")
        return (
            expected.get("name") == actual.get("name") == "paperead-agent"
            and isinstance(dependencies, dict) and bool(dependencies)
            and dependencies == actual.get("dependencies")
        )
    except (OSError, ValueError, AttributeError):
        return False


def _find_agent_dir() -> Path | None:
    source = bundle_root() / "agent"
    candidates: list[Path] = []
    explicit = _env("PAPEREAD_AGENT_DIR")
    if explicit:
        candidates.append(Path(explicit).expanduser())
    candidates.extend((source, Path(sys.executable).resolve().parent / "agent", Path.cwd() / "agent"))
    for candidate in candidates:
        if _usable_agent_dir(candidate):
            return candidate.resolve()
    for candidate in _installed_agent_candidates():
        if _compatible_installed_agent(candidate, source):
            log.info("复用兼容的本地安装版 agent 运行环境：%s", candidate)
            return candidate.resolve()
    return None


def _find_node(agent_dir: Path, data_dir: Path) -> Path | None:
    name = "node.exe" if os.name == "nt" else "node"
    explicit = _env("PAPEREAD_NODE")
    candidates = ([Path(explicit)] if explicit else []) + [agent_dir / name]
    engines = data_dir / "engines" / "node"
    candidates.append(engines / node_setup.NODE_VERSION / name)
    if engines.is_dir():
        candidates.extend(sorted(engines.glob(f"*/{name}"), reverse=True))
    for candidate in candidates:
        if node_setup.compatible_exe(candidate):
            return candidate
    return node_setup.installed_exe() or node_setup.system_exe()


def _agent_home(data_dir: Path) -> Path:
    explicit = _env("PAPEREAD_AGENT_HOME")
    return Path(explicit).expanduser() if explicit else data_dir / "dsh"


def _ensure_profile(agent_dir: Path, home: Path) -> None:
    target = home / "profiles" / "research"
    if (target / "package.json").is_file():
        return
    try:
        shutil.copytree(agent_dir / "profiles" / "research", target, dirs_exist_ok=True)
    except OSError as error:
        log.warning("复制 research profile 失败：%s", error)


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _spawn(
    node: Path, agent_dir: Path, env: dict[str, str], stream
) -> subprocess.Popen:
    options: dict = {}
    if os.name == "nt":
        options["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    else:
        options["start_new_session"] = True
    return subprocess.Popen(
        [str(node), str(agent_dir / "src" / "bin.mjs")],
        cwd=str(agent_dir),
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=stream,
        stderr=subprocess.STDOUT,
        **options,
    )


def _healthy(port: int, token: str) -> bool:
    try:
        response = httpx.get(
            f"http://127.0.0.1:{port}/v1/health",
            headers={"x-agent-token": token},
            timeout=1.0,
        )
    except httpx.HTTPError:
        return False
    if response.status_code >= 400:
        return False
    try:
        return bool(response.json().get("ok"))
    except ValueError:
        return False


def _tail(path: Path, lines: int = 20) -> str:
    try:
        content = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return "（无法读取 agent 日志）"
    return "\n".join(content[-lines:])
