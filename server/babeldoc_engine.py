"""BabelDOC 翻译引擎接入。

为什么用独立引擎
----------------
BabelDOC 依赖 ``pymupdf<2``，主应用用的是 2.x，两者不能装进同一个
虚拟环境；同时 BabelDOC 进程峰值内存约 1.2GB，独立子进程崩了也不会拖垮
主服务。所以引擎是一个独立的 venv（``engines/babeldoc/<version>``），
由应用按需下载，与 App 版本解耦。

分工
----
- **BabelDOC**：解析版面、按段落翻译、保留公式/样式，产出
  ``il_translated.json``（中间表示）与排版后的 PDF；
- **本模块**：把 IL 里已翻译的段落按 bbox 映射回应用的 ``Block``，
  再把文字写回阅读页。表格交给应用自己的表格翻译保护，不写回。

坐标：IL 的 y 轴原点在页面底部，应用是左上原点，映射时统一翻转。
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

log = logging.getLogger("paperead.babeldoc")

# 应用语言代码 → BabelDOC 的 lang-out
LANG_OUT = {
    "zh-Hans": "zh",
    "zh-Hant": "zh-TW",
    "en": "en",
    "ja": "ja",
    "ko": "ko",
    "fr": "fr",
    "de": "de",
    "es": "es",
    "ru": "ru",
}

ENGINE_NAME = "babeldoc"
# IL 里允许写回正文的段落类型；table/abandon/fallback_line 一律不用。
_ALLOWED_LABELS = {"title", "plain text", "figure_caption", "table_caption", "table_footnote"}
_PLACEHOLDER_RE = re.compile(r"\{\s*v\s*\d+\s*\}")
_STYLE_TAG_RE = re.compile(r"<\s*/?\s*style[^>]*>")
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
_PROGRESS_RE = re.compile(
    r"([A-Za-z][A-Za-z \-]*?)(?:\s*\(\s*\d+\s*/\s*\d+\s*\))?\s*[-━─╺╸]+\s*(\d+)/(\d+)"
)


class EngineError(RuntimeError):
    """Engine failure with a safe, actionable explanation for the job UI."""

    def __init__(self, detail: str, *, code: str = "engine_failed", user_message: str = ""):
        super().__init__(detail)
        self.code = code
        self.user_message = user_message or "PDF 翻译未完成，已保留原文；可以稍后重试。"


class EngineCancelled(RuntimeError):
    """用户取消/任务中断：调用方按取消处理，不要当失败。"""


# ── 定位引擎 ───────────────────────────────────────────────────────────


def _data_root() -> Path:
    from server.runtime import default_data_dir

    return default_data_dir()


def engine_root() -> Path:
    return _data_root() / "engines" / ENGINE_NAME


def _repo_root() -> Path:
    # server/babeldoc_engine.py → 仓库根
    return Path(__file__).resolve().parent.parent


def _exe_in(home: Path) -> Path | None:
    for rel in ("Scripts/babeldoc.exe", "bin/babeldoc", "Scripts/babeldoc"):
        candidate = home / rel
        if candidate.is_file():
            return candidate
    return None


def _engine_candidates() -> list[Path]:
    from server.dependency_paths import dependency_data_roots, find_system_executable

    out: list[Path] = []
    explicit = os.environ.get("PAPEREAD_BABELDOC_HOME", "").strip()
    if explicit:
        out.append(Path(explicit).expanduser())
    # Active library first, then an existing desktop install. An invalid explicit
    # override must not hide a valid engine or leave the installer in a loop.
    for data_root in dependency_data_roots():
        root = data_root / "engines" / ENGINE_NAME
        try:
            out.extend(sorted((p for p in root.iterdir() if p.is_dir()), reverse=True))
        except OSError:
            continue
    out.append(_repo_root().parent / ".refs" / "babeldoc-venv")
    out.append(_repo_root() / ".refs" / "babeldoc-venv")
    out.append(Path(sys.prefix))
    cli = find_system_executable("babeldoc") or find_system_executable("babeldoc.exe")
    if cli:
        exe = Path(cli)
        if exe.parent.name.lower() in ("scripts", "bin"):
            out.append(exe.parent.parent)
    return out


def launcher(home: Path) -> list[str] | None:
    """返回启动 BabelDOC 的命令前缀。

    发布包里是便携 Python（``python/python.exe`` + ``run_babeldoc.py``），
    开发态是独立 venv 的 ``Scripts/babeldoc.exe``。两种形态都支持，
    但都不能依赖 Scripts 里写死旧绝对路径的 exe 启动器。
    """
    for rel in ("python/python.exe", "python/bin/python3", "python/bin/python"):
        python = home / rel
        runner = home / "run_babeldoc.py"
        if python.is_file() and runner.is_file():
            # -u：日志走管道时保持实时刷新，进度条与取消才能及时生效。
            return [str(python), "-u", str(runner)]
    exe = _exe_in(home)
    return [str(exe)] if exe is not None else None


def launcher_missing(home: Path) -> list[str]:
    """``launcher`` 失败时缺了哪些文件；用于把「没有启动文件」变成可诊断信息。

    只做只读判定，不抛异常：解压目录不存在、权限不足时按「全部缺失」返回，
    让调用方仍能给出明确文案而不是一个笼统的失败。
    """
    try:
        if _exe_in(home) is not None:
            return []
        has_python = any(
            (home / rel).is_file()
            for rel in ("python/python.exe", "python/bin/python3", "python/bin/python")
        )
        has_runner = (home / "run_babeldoc.py").is_file()
    except OSError:
        return ["python/python.exe", "run_babeldoc.py"]
    if has_python and has_runner:
        return []
    missing: list[str] = []
    if not has_python:
        missing.append("python/python.exe")
    if not has_runner:
        missing.append("run_babeldoc.py")
    return missing


def engine_home() -> Path | None:
    for home in _engine_candidates():
        try:
            if launcher(home) is not None:
                return home
        except OSError:
            continue
    return None


def engine_cache_home(home: Path | None = None) -> Path:
    """引擎进程的「用户主目录」。

    BabelDOC 0.7.1 的 ``const.py`` 把缓存固定写成 ``Path.home()/.cache/babeldoc``，
    完全不读 ``BABELDOC_CACHE_DIR``。Windows 上用户主目录可能被 ACL 限制为只读，
    sqlite 建不了 ``-wal/-shm`` 时会在模块导入期直接 ``unable to open database file``
    退出。因此给引擎一个数据目录内的可写 home，子进程用 ``USERPROFILE`` / ``HOME``
    指过去，缓存与数据库都落在数据目录里。
    """
    resolved = home if home is not None else engine_home()
    # Full installers carry executables in immutable application resources.
    # Keep all caches/database/WAL files in the writable active data store.
    bundled = os.environ.get("PAPEREAD_BUNDLED_DEPS", "").strip()
    if resolved is not None and bundled:
        try:
            if resolved.resolve().is_relative_to(Path(bundled).resolve()):
                return engine_root() / "home"
        except (OSError, RuntimeError):
            pass
    root = resolved.parent if resolved is not None and resolved.parent.name == ENGINE_NAME else engine_root()
    return root / "home"


def cache_dir(home: Path | None = None) -> Path:
    """BabelDOC 实际使用的缓存目录（= 引擎 home 下的 ``.cache/babeldoc``）。"""
    env = os.environ.get("BABELDOC_CACHE_DIR", "").strip()
    if env:
        return Path(env).expanduser()
    return engine_cache_home(home) / ".cache" / "babeldoc"


def _seed_engine_cache(target: Path) -> None:
    """把旧版写在用户主目录里的模型/字体缓存搬进可写目录，避免首次重新下载。

    只搬只读资源（``fonts`` / ``models`` / ``tiktoken``），不搬 ``cache.v1.db``：
    旧库所在目录可能只读、也可能残留只读 WAL，目标目录里让 BabelDOC 重建即可。
    """
    sources = []
    bundled = os.environ.get("PAPEREAD_BUNDLED_DEPS", "").strip()
    if bundled:
        sources.append(Path(bundled) / "engines" / ENGINE_NAME / "assets")
    sources.append(Path.home() / ".cache" / "babeldoc")
    target.mkdir(parents=True, exist_ok=True)
    for source in sources:
        if not source.is_dir():
            continue
        try:
            if source.resolve() == target.resolve():
                continue
        except OSError:
            pass
        for name in ("fonts", "models", "tiktoken", "cmap"):
            src = source / name
            dst = target / name
            if not src.is_dir():
                continue
            try:
                # Recover from a previous interrupted copy without replacing any
                # independently downloaded assets. Never seed databases or WAL.
                if source != sources[-1]:
                    def copy_missing(source_file, dest_file, *, follow_symlinks=True):
                        if Path(dest_file).is_file() and Path(source_file).stat().st_size == Path(dest_file).stat().st_size:
                            return dest_file
                        partial = Path(dest_file).with_name(Path(dest_file).name + ".seed.tmp")
                        shutil.copyfile(source_file, partial, follow_symlinks=follow_symlinks)
                        partial.replace(dest_file)
                        return dest_file
                    shutil.copytree(src, dst, dirs_exist_ok=True, copy_function=copy_missing)
                elif not dst.exists():
                    shutil.copytree(src, dst)
            except OSError as exc:
                log.warning("迁移 BabelDOC 资源 %s 失败：%s", name, exc)


def status() -> dict[str, Any]:
    home = engine_home()
    cache = cache_dir(home) if home is not None else None
    cache_ready = False
    if cache is not None and cache.is_dir():
        try:
            cache_ready = any(cache.iterdir())
        except OSError:
            cache_ready = False
    return {
        "installed": home is not None,
        "home": str(home) if home is not None else "",
        "cache_dir": str(cache) if cache is not None else "",
        "cache_ready": cache_ready,
        "supported_langs": sorted(LANG_OUT),
    }


def available(lang: str | None = None) -> bool:
    # 离线联调（PAPEREAD_MOCK=1）用固定的假后端，真实引擎会绕过 mock 卡住测试。
    if os.environ.get("PAPEREAD_MOCK") == "1":
        return False
    if os.environ.get("PAPEREAD_BABELDOC", "1") == "0":
        return False
    if engine_home() is None:
        return False
    return lang is None or lang in LANG_OUT


# ── IL → Block 映射 ────────────────────────────────────────────────────


def _box(raw: dict) -> tuple[float, float, float, float]:
    return (float(raw["x"]), float(raw["y"]), float(raw["x2"]), float(raw["y2"]))


def _area(box: tuple[float, float, float, float]) -> float:
    return max(0.0, box[2] - box[0]) * max(0.0, box[3] - box[1])


def _intersection(
    a: tuple[float, float, float, float], b: tuple[float, float, float, float]
) -> float:
    w = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    h = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    return w * h


def _formula_text(item: dict) -> str:
    chars = (item.get("pdf_formula") or {}).get("pdf_character") or []
    return "".join(str(ch.get("char_unicode") or "") for ch in chars)


def _restore(text: str, composition: list[dict]) -> str:
    """把 ``{vN}`` 按出现顺序还原成 composition 里第 N 个公式的字符。

    占位符编号在 BabelDOC 内部是「段落内联元素 id」，并不连续；
    实测按出现顺序与 composition 中公式顺序一一对应，所以按序替换。
    """
    formulas = [
        _formula_text(item) for item in composition if item.get("pdf_formula") is not None
    ]
    index = 0

    def repl(match: re.Match) -> str:
        nonlocal index
        if index >= len(formulas):
            return match.group(0)
        value = formulas[index]
        index += 1
        return value

    out = _PLACEHOLDER_RE.sub(repl, text)
    out = _STYLE_TAG_RE.sub("", out)
    out = re.sub(r"[ \t]+", " ", out)
    # 中文字符两侧不需要空格；拉丁字母之间保留单个空格
    out = re.sub(r"\s+(?=[\u4e00-\u9fff，。；：、！？）】」》])", "", out)
    out = re.sub(r"(?<=[\u4e00-\u9fff，。；：、！？（【「《])\s+", "", out)
    return out.strip()


def _sentences(text: str) -> list[str]:
    out: list[str] = []
    buf = ""
    for ch in text:
        buf += ch
        if ch in "。！？；!?;":
            out.append(buf)
            buf = ""
    if buf.strip():
        out.append(buf)
    return [s for s in out if s.strip()] or [text]


def _split_by_weights(text: str, weights: list[float]) -> list[str]:
    """一个 IL 段落跨多个 Block 时，按重叠面积把译文按句子切开。"""
    if len(weights) <= 1 or sum(weights) <= 0:
        return [text] + [""] * max(0, len(weights) - 1)
    segs = _sentences(text)
    if len(segs) <= 1:
        return [text] + [""] * (len(weights) - 1)
    total = sum(weights)
    targets: list[float] = []
    acc = 0.0
    for weight in weights:
        acc += weight
        targets.append(acc / total * len(text))
    parts = [""] * len(weights)
    slot = 0
    consumed = 0
    for seg in segs:
        while slot < len(weights) - 1 and consumed + len(seg) / 2 > targets[slot]:
            slot += 1
        parts[slot] += seg
        consumed += len(seg)
    return parts


def _has_target_text(text: str, lang_out: str) -> bool:
    if lang_out in ("zh", "zh-TW"):
        return bool(_CJK_RE.search(text))
    return bool(re.search(r"[A-Za-z\u0400-\u04ff\u3040-\u30ff\uac00-\ud7af]", text))


def _norm_block_text(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def map_translations(
    il: dict,
    blocks: list[dict],
    lang: str,
    *,
    eligible_ids: set[str] | None = None,
) -> tuple[dict[str, str], dict[str, int]]:
    """把 IL 中的译文映射回 Block。

    Args:
        il: ``il_translated.json`` 解析结果。
        blocks: 应用里的块（dict，含 page / bbox / kind / text）。
        lang: 应用语言代码（zh-Hans 等）。
        eligible_ids: 只写这些块；None 表示按块自身字段判断。

    Returns:
        ``({block_id: 译文}, 统计)``；已有译文的块不会被覆盖。
    """
    lang_out = LANG_OUT.get(lang, "zh")
    stats = {
        "paragraphs": 0,
        "assigned": 0,
        "split": 0,
        "skipped": 0,
        "unmatched": 0,
        "blocks": 0,
        "filled": 0,
    }

    by_page: dict[int, list[dict]] = {}
    skip_kinds = {"table", "equation", "figure", "reference", "author", "affiliation", "margin", "footnote"}
    for block in blocks:
        if not block.get("bbox"):
            continue
        if str(block.get("kind") or "para") in skip_kinds:
            continue
        if eligible_ids is not None and str(block.get("id") or "") not in eligible_ids:
            continue
        if (block.get("translated") or "").strip():
            continue
        by_page.setdefault(int(block.get("page") or 0), []).append(block)

    collected: dict[str, list[tuple[float, float, str]]] = {}

    for page in il.get("page") or []:
        pno = int(page.get("page_number") or 0) + 1
        page_blocks = by_page.get(pno)
        if not page_blocks:
            continue
        crop = page.get("cropbox") or page.get("mediabox") or {}
        crop_box = crop.get("box") or {}
        top = float(crop_box.get("y2") or 0.0)

        def to_top_box(raw: dict) -> tuple[float, float, float, float]:
            box = _box(raw)
            return (box[0], top - box[3], box[2], top - box[1])

        # 表格区域里的文字不写回正文；表格由应用自己的 table_html 负责
        table_boxes = [
            to_top_box(item["box"])
            for item in page.get("page_layout") or []
            if str(item.get("class_name") or "").lower() == "table" and item.get("box")
        ]

        for para in page.get("pdf_paragraph") or []:
            if str(para.get("layout_label") or "") not in _ALLOWED_LABELS:
                continue
            raw_text = (para.get("unicode") or "").strip()
            if not raw_text or not para.get("box"):
                continue
            text = _restore(raw_text, para.get("pdf_paragraph_composition") or [])
            if not text or text.strip() in _ALLOWED_LABELS:
                continue
            if not _has_target_text(text, lang_out):
                stats["skipped"] += 1
                continue

            stats["paragraphs"] += 1
            mapped = to_top_box(para["box"])

            center = ((mapped[0] + mapped[2]) / 2, (mapped[1] + mapped[3]) / 2)
            inside_table = any(
                tb[0] <= center[0] <= tb[2] and tb[1] <= center[1] <= tb[3]
                for tb in table_boxes
            )
            if inside_table:
                stats["skipped"] += 1
                continue

            scored: list[tuple[float, dict]] = []
            for block in page_blocks:
                bbox = tuple(float(v) for v in block["bbox"])
                overlap = _intersection(mapped, bbox)
                if overlap <= 0:
                    continue
                ratio = overlap / max(_area(mapped), 1.0)
                if ratio >= 0.1:
                    scored.append((overlap, block))
            if not scored:
                for block in page_blocks:
                    bbox = tuple(float(v) for v in block["bbox"])
                    if bbox[0] <= center[0] <= bbox[2] and bbox[1] <= center[1] <= bbox[3]:
                        scored = [(1.0, block)]
                        break
            if not scored:
                stats["unmatched"] += 1
                continue

            scored.sort(key=lambda item: item[0], reverse=True)
            scored = scored[:3]
            stats["assigned"] += 1
            if len(scored) > 1:
                stats["split"] += 1
                parts = _split_by_weights(text, [w for w, _ in scored])
            else:
                parts = [text]

            for (_weight, block), part in zip(scored, parts):
                if part.strip():
                    collected.setdefault(str(block["id"]), []).append(
                        (mapped[1], mapped[0], part)
                    )

    result: dict[str, str] = {}
    for block in blocks:
        bid = str(block.get("id") or "")
        if bid not in collected:
            continue
        stats["blocks"] += 1
        items = sorted(collected[bid])
        joined = "\n".join(text for _y, _x, text in items).strip()
        # 极少数段落译文与原文完全相同（多为参考文献/邮件），不写回，
        # 留给兜底路径或保持英文，避免制造「假译文」。
        if not joined or _norm_block_text(joined) == _norm_block_text(block.get("text") or ""):
            continue
        result[bid] = joined
        stats["filled"] += 1
    return result, stats


# ── 运行引擎 ───────────────────────────────────────────────────────────


def _build_command(
    launcher_cmd: list[str],
    pdf: Path,
    out_dir: Path,
    work_dir: Path,
    cfg: dict,
    *,
    qps: int = 16,
    pages: list[int] | None = None,
) -> list[str]:
    lang_out = LANG_OUT.get(str(cfg.get("lang") or "zh-Hans"), "zh")
    command = [
        *launcher_cmd,
        "--openai",
        "--openai-model",
        str(cfg.get("model") or ""),
        "--openai-base-url",
        str(cfg.get("base_url") or ""),
        "--openai-api-key",
        str(cfg.get("api_key") or ""),
        "--openai-thinking",
        "disabled",
        "--lang-in",
        "en",
        "--lang-out",
        lang_out,
        "--files",
        str(pdf),
        "--output",
        str(out_dir),
        "--working-dir",
        str(work_dir),
        # 提速：并发档位比默认 8 翻倍；worker 数跟 qps 走，避免解析/排版线程成为瓶颈。
        "--qps",
        str(int(qps)),
        "--pool-max-workers",
        str(max(int(qps), 16)),
        # 提速：自动术语抽取会额外跑一轮模型，正文翻译不需要它；
        # 关掉后整篇耗时明显下降，代价是全篇术语一致性略降。
        "--no-auto-extract-glossary",
        "--report-interval",
        "2",
        "--skip-scanned-detection",
        "--no-dual",
        "--watermark-output-mode",
        "no_watermark",

    ]
    # 增量重译：只让引擎处理指定的页（1-indexed），其余页在产物里保留原样，
    # 由调用方按页与既有译文 PDF 合并，从而不再重复解析/排版已译页。
    if pages:
        command += ["--pages", ",".join(str(int(p)) for p in sorted(set(pages)))]
    return command


_PROGRESS_PREFIX = "PAPEREAD_PROGRESS "
# Native BabelDOC's Rich progress is normally buffered in a subprocess pipe.
# Use its real callback instead of interpreting a terminal dashboard. Older
# executable distributions still use the bounded text fallback below.
_PROGRESS_WRAPPER = """import contextlib, json, runpy, sys
import babeldoc.main as main
failed = False
def progress_handler(event):
    global failed
    if event.get("type") in ("progress_start", "progress_update", "progress_end"):
        print("PAPEREAD_PROGRESS " + json.dumps({
            "stage": event.get("stage"),
            "done": event.get("stage_current", 0),
            "total": event.get("stage_total", 0),
        }), flush=True)
    elif event.get("type") == "error":
        failed = True
        print("PAPEREAD_ENGINE_ERROR " + str(event.get("error", "")), flush=True)
def create_progress_handler(*args, **kwargs):
    return contextlib.nullcontext(), progress_handler
if callable(getattr(main, "create_progress_handler", None)):
    main.create_progress_handler = create_progress_handler
runner = sys.argv[1]
sys.argv = sys.argv[1:]
try:
    runpy.run_path(runner, run_name="__main__")
except SystemExit as exc:
    if failed and not exc.code:
        sys.exit(1)
    raise
if failed:
    sys.exit(1)
"""


def _structured_launcher(command: list[str]) -> list[str]:
    if len(command) == 3 and command[1] == "-u" and Path(command[-1]).name == "run_babeldoc.py":
        return [*command[:2], "-c", _PROGRESS_WRAPPER, command[-1]]
    return command


def _progress_stage(stage: str) -> str | None:
    lowered = stage.lower()
    if "translate paragraph" in lowered:
        return "translate"
    if "typesetting" in lowered:
        return "typeset"
    if "save pdf" in lowered:
        return "save"
    # Formula/styles are part of normal preparation, not an error state.
    if any(word in lowered for word in ("parse", "extract", "layout", "formula", "style")):
        return "parse"
    return None


def _parse_progress(line: str) -> tuple[str, int, int] | None:
    plain = _ANSI_RE.sub("", line).strip()
    if plain.startswith(_PROGRESS_PREFIX):
        try:
            event = json.loads(plain[len(_PROGRESS_PREFIX):])
            stage = _progress_stage(str(event.get("stage") or ""))
            total = max(0, int(event.get("total") or 0))
            done = max(0, min(total, int(event.get("done") or 0)))
            return (stage, done, total) if stage else None
        except (ValueError, TypeError, AttributeError):
            return None
    # The terminal fallback supports both Rich's ASCII/Unicode bars and
    # tqdm's stage (current/total) description. Never run the textual regex
    # over arbitrary long diagnostics (quadratic backtracking on letters).
    # Actual progress lines are short, contain a recognized stage and a slash.
    if "/" not in plain:
        return None
    plain = plain[-512:]
    if _progress_stage(plain) is None:
        return None
    matches = list(_PROGRESS_RE.finditer(plain))
    if matches:
        match = matches[-1]
        stage = _progress_stage(match.group(1).strip())
        total = max(0, int(match.group(3)))
        return (stage, min(int(match.group(2)), total), total) if stage else None
    match = re.search(r"([A-Za-z][A-Za-z \-]*?)\s*\(\s*(\d+)\s*/\s*(\d+)\s*\)", plain)
    if match:
        stage = _progress_stage(match.group(1).strip())
        total = max(0, int(match.group(3)))
        return (stage, min(int(match.group(2)), total), total) if stage else None
    return None


def _process_failure(code: int, tail: list[str]) -> EngineError:
    # Diagnostics stay in logs; provider responses may contain document text or
    # request metadata, so only stable explanations are exposed to the client.
    detail = "\n".join(tail)[-4000:]
    raw = detail.casefold()
    cases = [
        ("quota", ("insufficient_quota", "insufficient balance", "payment required", "error code: 402"), "模型账户额度不足，请检查模型服务余额后继续翻译。"),
        ("auth", ("authenticationerror", "invalid api key", "unauthorized", "incorrect api key", "error code: 401", "error code: 403"), "模型认证失败，请检查 API Key、服务地址及模型权限后重试。"),
        ("rate_limit", ("ratelimiterror", "rate limit", "too many requests", "error code: 429"), "模型服务限流，翻译已暂停。稍后重试时会降低请求并发。"),
        ("timeout", ("apitimeouterror", "timeout", "timed out"), "模型响应超时，翻译进度已保留；请稍后重试。"),
        ("network", ("apiconnectionerror", "connection refused", "connection error", "connecterror", "remoteprotocolerror", "getaddrinfo failed"), "无法连接模型服务，请检查网络或服务地址后重试。"),
        ("engine_io", ("unable to open database file", "permission denied", "access is denied", "no space left on device"), "翻译引擎无法写入缓存，请检查磁盘空间或数据目录权限。"),
        ("context", ("context length", "maximum context", "too many tokens"), "部分内容超出模型上下文长度，请更换支持更长上下文的模型后重试。"),
    ]
    for error_code, needles, message in cases:
        if any(needle in raw for needle in needles):
            return EngineError(f"BabelDOC 退出码 {code}：{detail[-1000:]}", code=error_code, user_message=message)
    return EngineError(f"BabelDOC 退出码 {code}：{detail[-1000:]}")


def _pdf_candidate(out_dir: Path, kind: str = "mono") -> Path | None:
    try:
        candidates = [
            p for p in out_dir.rglob("*.pdf")
            if f".{kind}." in p.name and ".decompressed" not in p.name
        ]
    except OSError:
        return None
    if not candidates:
        return None
    candidates.sort(key=lambda p: (".no_watermark" not in p.name, len(p.name)))
    return candidates[0]


def _native_pdf_il(source: Path, translated: Path, lang: str, pages: list[int] | None = None) -> dict:
    """Rust production engines do not emit the legacy debug IL JSON.

    Extract real translated text from their mono PDF, retaining the legacy
    page/paragraph shape for our conservative geometric block mapping.  Never
    turn an unchanged English output or an unreadable file into a translation.
    """
    import pymupdf

    lang_out = LANG_OUT.get(lang, "zh")
    # Normalize PDF glyph spacing; native output sometimes inserts spaces
    # between Latin/CJK spans in otherwise unchanged original material.
    def normalized(text: str) -> str:
        return _norm_block_text(text).casefold()

    result: list[dict] = []
    count = 0
    try:
        with pymupdf.open(source) as original, pymupdf.open(translated) as output:
            if not original.page_count or original.page_count != output.page_count:
                raise EngineError("译文 PDF 普通/译文页数不一致")
            selected = set(pages or range(1, original.page_count + 1))
            for i, target in enumerate(output):
                if i + 1 not in selected:
                    continue
                src = original[i]
                src_box, dst_box = src.rect, target.rect
                if min(src_box.width, src_box.height, dst_box.width, dst_box.height) <= 0:
                    raise EngineError("译文 PDF 页面尺寸无效")
                if abs(src_box.width - dst_box.width) > 2 or abs(src_box.height - dst_box.height) > 2:
                    raise EngineError("译文 PDF 页面尺寸与原文不一致")
                original_text = normalized(src.get_text("text"))
                top = src_box.height
                paragraphs = []
                for block in target.get_text("blocks", sort=True):
                    if len(block) < 7 or block[6] != 0:
                        continue
                    x0, y0, x1, y1, text = block[:5]
                    text = str(text).strip()
                    norm = normalized(text)
                    if len(norm) < 2 or norm in original_text or not _has_target_text(text, lang_out):
                        continue
                    # Reuse source coordinates (top-origin here, bottom-origin
                    # in the legacy IL).  Mappings with insufficient overlap
                    # are ignored by map_translations, not guessed.
                    paragraphs.append({
                        "layout_label": "plain text",
                        "unicode": text,
                        "box": {"x": x0, "y": top-y1, "x2": x1, "y2": top-y0},
                    })
                    count += 1
                result.append({
                    "page_number": i,
                    "cropbox": {"box": {"x": 0, "y": 0, "x2": src_box.width, "y2": top}},
                    "pdf_paragraph": paragraphs,
                })
    except EngineError:
        raise
    except Exception as exc:
        raise EngineError("无法读取 BabelDOC 单语译文 PDF") from exc
    if not count:
        raise EngineError("BabelDOC 未生成可验证的目标语种译文（成品为空或仍为原文）")
    return {"page": result, "native_pdf_verified": True}


def _save_pdf_copy(out_dir: Path, dest: Path, kind: str = "mono") -> Path | None:
    """把引擎产出的 mono/dual PDF 拷到 dest（工作目录随后删掉）。"""
    candidate = _pdf_candidate(out_dir, kind)
    if candidate is None:
        return None
    dest = Path(dest)
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(".tmp.pdf")
        shutil.copyfile(candidate, tmp)
        try:
            _strip_debug_drawings(tmp)
        except Exception:
            # Debug overlays are cosmetic; preserve the original engine output.
            log.warning("清理 BabelDOC 调试框失败，保留原始译文 PDF", exc_info=True)
        tmp.replace(dest)
    except OSError as exc:
        log.warning("保存 BabelDOC %s PDF 失败：%s", kind, exc)
        return None
    return dest


# BabelDOC 历史上 debug 模式会用彩色细线画出各类版面框；其中 figure/image 的框
# 是红色 (1, 0.176, 0.333)，曾残留在交付的译文里（图片周围一圈红线）。
# 即使在非 debug 模式下，为兼容引擎版本变化/双语文档拼页，这里仍按「孤立的描边
# 矩形组」`q n R G B RG w x y W H re S Q` 精确删除命中调色板的描边。
_DEBUG_COLORS = {
    (0.204, 0.780, 0.349),  # 绿
    (0.0, 0.478, 1.0),      # 蓝
    (0.188, 0.690, 0.780),  # 青
    (1.0, 0.584, 0.0),      # 橙（旧版引擎）
    (1.0, 0.8, 0.0),        # 橙（BabelDOC 0.7.1 实际输出）
    (0.345, 0.337, 0.839),  # 紫
    (1.0, 0.176, 0.333),    # 红（figure/image 框）
}
_RECT_GROUP_RE = re.compile(
    r"q\s+(?:n\s+)?(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+RG\s+([\d.]+)\s+w\s+"
    r"(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+re S"
    # 双语对照版里同一段内容会被重写成 `... re S <color> rg n Q`
    r"(?:\s+-?[\d.]+\s+-?[\d.]+\s+-?[\d.]+\s+rg\s+n)?\s*Q\s?"
)
# debug 模式还会把 "paragraph[xx][plain text]" 这类小字标签逐字画进页面，
# 形态固定为 `q R G B rg R G B RG BT...ET Q`，同样按调色板识别删除。
_DEBUG_TEXT_RE = re.compile(
    r"q\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+rg\s+"
    r"(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+RG\s+BT.*?ET Q\s?",
    re.S,
)


def _is_debug_color(r: float, g: float, b: float) -> bool:
    return (round(r, 3), round(g, 3), round(b, 3)) in _DEBUG_COLORS


def _strip_debug_drawings(path: Path) -> None:
    try:
        import pymupdf
    except Exception:  # pragma: no cover - 主应用一定带 pymupdf
        return
    try:
        doc = pymupdf.open(path)
    except Exception as exc:
        log.warning("打开 BabelDOC 产物失败，跳过调试框清理：%s", exc)
        return
    removed = 0

    def clean_stream(xref: int) -> None:
        nonlocal removed
        try:
            raw = doc.xref_stream(xref)
        except Exception:
            return
        text = raw.decode("latin-1")

        def rect_repl(match: re.Match) -> str:
            nonlocal removed
            try:
                r, g, b, width = (
                    float(match.group(1)),
                    float(match.group(2)),
                    float(match.group(3)),
                    float(match.group(4)),
                )
            except ValueError:
                return match.group(0)
            if _is_debug_color(r, g, b) and width <= 0.6:
                removed += 1
                return ""
            return match.group(0)

        cleaned = _RECT_GROUP_RE.sub(rect_repl, text)

        def text_repl(match: re.Match) -> str:
            nonlocal removed
            try:
                r, g, b = (
                    float(match.group(1)),
                    float(match.group(2)),
                    float(match.group(3)),
                )
            except ValueError:
                return match.group(0)
            if _is_debug_color(r, g, b):
                removed += 1
                return ""
            return match.group(0)

        cleaned = _DEBUG_TEXT_RE.sub(text_repl, cleaned)
        if cleaned != text:
            doc.update_stream(xref, cleaned.encode("latin-1"))

    try:
        for page in doc:
            for xref in page.get_contents():
                clean_stream(xref)
        # 双语对照版把两页拼成 Form XObject，调试框藏在表单流里，也要清一遍。
        for xref in range(1, doc.xref_length()):
            try:
                kind = doc.xref_get_key(xref, "Subtype")
            except Exception:
                continue
            if kind and kind[1] == "/Form":
                clean_stream(xref)
        if removed:
            tmp = path.with_suffix(".clean.pdf")
            doc.save(tmp, garbage=3, deflate=True)
            doc.close()
            tmp.replace(path)
            log.info("已移除 BabelDOC 调试框：%s 个", removed)
            return
    finally:
        if not doc.is_closed:
            doc.close()


def merge_pdf_pages(
    base_pdf: Path,
    translated_pdf: Path,
    replace_pages: set[int],
    dest: Path,
) -> bool:
    """把 ``translated_pdf`` 中 ``replace_pages``（1-indexed）的页替换进 ``base_pdf``。

    增量重译时引擎只翻「失败/未完成」的页，产物里其它页保留原文；这里用既有
    完整译文 PDF 的已译页 + 新产物的待译页拼出新的整篇译文，屏幕与下载看到
    的都是完整、正确的译文。页数对不上（异常产物）直接判失败，交给调用方回退。
    """
    try:
        import pymupdf
    except Exception:  # pragma: no cover - 主应用一定带 pymupdf
        return False
    base = new = out = None
    tmp: Path | None = None
    dest = Path(dest)
    try:
        base = pymupdf.open(str(base_pdf))
        new = pymupdf.open(str(translated_pdf))
        if base.page_count == 0 or base.page_count != new.page_count:
            return False
        out = pymupdf.open()
        replace = {int(p) for p in replace_pages}
        for idx in range(base.page_count):
            src = new if (idx + 1) in replace else base
            out.insert_pdf(src, from_page=idx, to_page=idx)
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(".merge.tmp.pdf")
        out.save(str(tmp), garbage=3, deflate=True)
    except Exception as exc:  # noqa: BLE001
        log.warning("合并译文 PDF 失败：%s", exc)
        return False
    finally:
        for doc in (out, new, base):
            if doc is not None and not doc.is_closed:
                doc.close()
    try:
        Path(tmp).replace(dest)
    except OSError as exc:
        log.warning("写回合并译文 PDF 失败：%s", exc)
        return False
    _strip_debug_drawings(dest)
    return True


async def run(
    pdf: Path,
    cfg: dict,
    *,
    on_progress: Callable[[str, int, int], None] | None = None,
    should_cancel: Callable[[], bool] | None = None,
    timeout: float = 1800.0,
    qps: int = 16,
    save_pdf: Path | None = None,
    pages: list[int] | None = None,
    private_home: Path | None = None,
) -> tuple[dict, dict[str, int]]:
    """用引擎翻译一篇 PDF，返回 ``(il, stats)``。

    Args:
        cfg: ``{"api_key", "base_url", "model", "lang"}``。
        on_progress: ``(阶段, 阶段内已完成, 阶段内总数)`` 回调，用于刷新任务进度。
        should_cancel: 轮询取消标记；返回 True 时立刻杀掉子进程。
        save_pdf: 把引擎自己排好版的单语 PDF 另存到该路径（译文 PDF 直接用它）。
        pages: 只翻译这些页（1-indexed）；None 表示整篇。增量重译用。
    """
    home = engine_home()
    if home is None:
        raise EngineError("BabelDOC 引擎未安装", code="engine_missing", user_message="PDF 翻译引擎尚未安装。")
    launcher_cmd = launcher(home)
    if launcher_cmd is None:
        raise EngineError("BabelDOC 引擎启动文件缺失")
    if not str(cfg.get("api_key") or "").strip():
        raise EngineError("缺少模型 API Key", code="auth", user_message="请先配置模型 API Key。")

    shared_cache = cache_dir(home)
    cache = private_home / ".cache" / "babeldoc" if private_home is not None else shared_cache
    cache.mkdir(parents=True, exist_ok=True)
    if private_home is not None:
        # BabelDOC's cache.v1.db contains source and translated paragraphs.
        # Copy only verified static asset directories; never share that DB
        # with the desktop library or other temporary mobile jobs.
        def seed_private():
            for name in ("fonts", "models", "tiktoken", "cmap"):
                source = shared_cache / name
                if source.is_dir():
                    shutil.copytree(source, cache / name, dirs_exist_ok=True)
        await asyncio.to_thread(seed_private)
    # 迁移旧版缓存的模型/字体（一次性）；放线程里做，不阻塞事件循环。
    await asyncio.to_thread(_seed_engine_cache, cache)

    # 临时目录也放数据目录内：从 git-bash 启动的服务端会把 TEMP/TMP 继承成
    # Windows 下并不存在的 /tmp，引擎写中间文件时会直接失败。
    work_parent = cache.parent.parent / "work"
    work_parent.mkdir(parents=True, exist_ok=True)
    for old in work_parent.glob("paperead-babeldoc-*"):
        try:
            if time.time() - old.stat().st_mtime > 24 * 3600:
                shutil.rmtree(old, ignore_errors=True)
        except OSError:
            pass
    work_root = Path(tempfile.mkdtemp(prefix="paperead-babeldoc-", dir=str(work_parent)))
    out_dir = work_root / "out"
    work_dir = work_root / "work"
    out_dir.mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)

    engine_user_home = private_home if private_home is not None else engine_cache_home(home)
    env = {
        **os.environ,
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUTF8": "1",
        # 便携 Python 不该读用户目录里的 site-packages，避免版本串味。
        "PYTHONNOUSERSITE": "1",
        "BABELDOC_CACHE_DIR": str(cache),
        # BabelDOC 只认 Path.home()：把 home 指到数据目录内的可写位置，
        # 用户主目录只读时也不会再因 sqlite 建不了 WAL 而启动失败。
        "USERPROFILE": str(engine_user_home),
        "HOME": str(engine_user_home),
        "TEMP": str(work_root),
        "TMP": str(work_root),
    }
    key = str(cfg.get("api_key") or "")
    command = _build_command(_structured_launcher(launcher_cmd), pdf, out_dir, work_dir, cfg, qps=qps, pages=pages)

    creationflags = 0
    if os.name == "nt":
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)

    log.info("启动 BabelDOC，qps=%s", qps)
    started = time.monotonic()
    tail: list[str] = []
    try:
        try:
            proc = await asyncio.create_subprocess_exec(
                *command,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                env=env,
                cwd=str(work_root),
                creationflags=creationflags,
            )
        except OSError as exc:
            raise EngineError(f"无法启动 BabelDOC：{exc}") from exc

        assert proc.stdout is not None
        # Read bounded chunks, rather than StreamReader.readline() (which
        # raises on lines >64 KiB and previously left the task waiting 30 min).
        # A CR-only rich/tqdm update is also a complete progress record.
        pending = b""
        last_progress: tuple[str, int, int] | None = None
        engine_error_line = ""

        def consume(raw: bytes) -> None:
            nonlocal last_progress, engine_error_line
            line = raw.decode("utf-8", errors="replace")
            if key:
                line = line.replace(key, "***")
            parsed = _parse_progress(line)
            if parsed:
                if on_progress is not None and parsed != last_progress:
                    last_progress = parsed
                    on_progress(*parsed)
                return
            plain = _ANSI_RE.sub("", line).strip()
            if plain.startswith("PAPEREAD_ENGINE_ERROR "):
                engine_error_line = plain[-2000:]
            if plain:
                tail.append(plain[-1000:])
                del tail[:-30]

        async def stop_process() -> None:
            if proc.returncode is None:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
            # Drain the bounded subprocess pipe after termination, so wait()
            # cannot deadlock if the output was full.
            try:
                await asyncio.wait_for(proc.communicate(), timeout=5)
            except TimeoutError:
                log.warning("BabelDOC subprocess did not close its output promptly")

        def check_abort() -> None:
            if should_cancel is not None and should_cancel():
                raise EngineCancelled("翻译任务已取消")
            if time.monotonic() - started > timeout:
                raise EngineError("BabelDOC 运行超时", code="timeout",
                                  user_message="PDF 翻译运行超时，已保留已有结果；可以稍后重试。")

        try:
            while True:
                check_abort()
                try:
                    raw = await asyncio.wait_for(proc.stdout.read(8192), timeout=0.5)
                except TimeoutError:
                    continue
                if not raw:
                    if pending:
                        consume(pending)
                    break
                parts = re.split(rb"[\r\n]", pending + raw)
                pending = parts.pop()
                for record in parts:
                    consume(record)
                # No unbounded allocation for non-newline diagnostics.
                if len(pending) >= 64 * 1024:
                    consume(pending)
                    pending = b""
            while proc.returncode is None:
                check_abort()
                try:
                    await asyncio.wait_for(proc.wait(), timeout=0.5)
                except TimeoutError:
                    continue
            code = proc.returncode
            check_abort()
        except BaseException:
            await stop_process()
            raise
        if code != 0 or engine_error_line:
            raise _process_failure(code, [*tail, engine_error_line])

        il_files = sorted(
            work_dir.rglob("il_translated.json"),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        native_verified = False
        il = None
        if il_files:
            try:
                candidate_il = await asyncio.to_thread(
                    lambda: json.loads(il_files[0].read_text(encoding="utf-8"))
                )
                if isinstance(candidate_il, dict) and candidate_il.get("page"):
                    il = candidate_il
                else:
                    log.warning("BabelDOC debug IL is empty; trying native PDF")
            except (OSError, ValueError):
                log.warning("BabelDOC debug IL is unreadable; trying native PDF")
        if il is None:
            # Stage capture is optional in modern native builds. Empty or
            # corrupted debug IL also must not discard a real translated PDF.
            candidate = _pdf_candidate(out_dir, "mono")
            if candidate is None:
                if tail:
                    failure = _process_failure(0, tail)
                    if failure.code != "engine_failed":
                        raise failure
                raise EngineError("BabelDOC 未生成单语译文 PDF，也没有可用中间表示",
                                  user_message="引擎没有生成可用的译文 PDF，请重试或检查模型配置。")
            il = await asyncio.to_thread(
                _native_pdf_il, pdf, candidate, str(cfg.get("lang") or "zh-Hans"), pages,
            )
            native_verified = True
            log.info("BabelDOC native PDF output verified; using geometric text mapping")
        # BabelDOC 自己排好版的 PDF 比我们回写原版面更稳（公式/表格/行距
        # 都由它处理），译文 PDF 直接用它；应用侧不再维护第二套回写实现。
        saved: dict[str, Path] = {}
        if save_pdf is not None:
            mono = await asyncio.to_thread(_save_pdf_copy, out_dir, Path(save_pdf), "mono")
            if mono is None:
                raise EngineError("BabelDOC 单语译文 PDF 未生成或保存失败")
            saved["mono_pdf"] = mono
        if on_progress is not None:
            on_progress("done", 1, 1)
        stats: dict[str, Any] = {
            "elapsed_ms": int((time.monotonic() - started) * 1000),
            "native_pdf_verified": native_verified,
        }
        for name, path in saved.items():
            stats[name] = str(path)
        return il, stats
    finally:
        await asyncio.to_thread(shutil.rmtree, work_root, ignore_errors=True)


__all__ = [
    "LANG_OUT",
    "EngineCancelled",
    "EngineError",
    "available",
    "cache_dir",
    "engine_home",
    "map_translations",
    "merge_pdf_pages",
    "run",
    "status",
]
