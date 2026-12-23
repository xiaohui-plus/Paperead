"""研究 agent 的本地 LLM 代理。

研究 agent（dsh）只会在启动时读取一次 PAPEREAD_LLM_BASE / PAPEREAD_LLM_KEY，
无法在运行中切换供应商。这里让 agent 固定访问本机代理，由前端把用户选中的
模型同步过来，代理再按选择注入真实的 baseURL、API Key 和模型名。
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import time
from pathlib import Path
from typing import Any, AsyncIterator

import httpx
from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from paperead.env import DEEPSEEK_KEY_REF, resolve_model_key
from server import model_settings

log = logging.getLogger(__name__)

SSE_MEDIA = "text/event-stream"

# 研究 agent 的 SSE 解析器（dsh-llm-deepseek）要求流以 `data: [DONE]` 收尾，
# 否则整轮判为 STREAM_CLOSED。部分 OpenAI 兼容网关（中转站、自建网关、
# CDN 边缘）只发数据块就关流，所以代理要替它们补结束标记。
DONE_MARKER = b"[DONE]"
DONE_SCAN_TAIL = 64

ENV_BASE = os.environ.get("PAPEREAD_LLM_BASE", "https://api.deepseek.com").rstrip("/")
ENV_KEY = (
    os.environ.get("PAPEREAD_LLM_KEY")
    or os.environ.get("PAPEREAD_API_KEY")
    or (DEEPSEEK_KEY_REF if os.environ.get("DEEPSEEK_API_KEY") else "")
)
ENV_MODEL = os.environ.get("PAPEREAD_MODEL", "deepseek-v4-flash")

TIMEOUT = httpx.Timeout(connect=15.0, read=600.0, write=120.0, pool=None)


class ResearchModelIn(BaseModel):
    base_url: str = Field(..., min_length=1)
    api_key: str = Field(..., min_length=8)
    model: str = Field(..., min_length=1)
    label: str = ""


def _shared_answer_models(
    data_dir: Path,
) -> tuple[str, list[dict[str, str]]]:
    """读取设置页保存的统一模型配置，返回当前选中的 id 与全部可用回答模型。"""
    payload = model_settings.read_settings(data_dir / "model-settings.json")
    settings = payload.get("settings") if isinstance(payload, dict) else None
    if not isinstance(settings, dict):
        return "", []
    models = settings.get("models")
    if not isinstance(models, list):
        return "", []
    active = settings.get("active")
    active_id = str(active.get("answer") or "").strip() if isinstance(active, dict) else ""
    ready: list[dict[str, str]] = []
    for item in models:
        if not isinstance(item, dict):
            continue
        if str(item.get("kind") or "") != "answer":
            continue
        base_url = str(item.get("baseUrl") or "").strip().rstrip("/")
        api_key = str(item.get("apiKey") or "").strip()
        model = str(item.get("model") or "").strip()
        if not (base_url and api_key and model):
            continue
        ready.append(
            {
                "id": str(item.get("id") or ""),
                "base_url": base_url,
                "api_key": model_settings.REFERENCE + item["id"] if item.get("id") else api_key,
                "model": model,
                "label": str(item.get("label") or ""),
            }
        )
    return active_id, ready


def _preferred_entry(
    entries: list[dict[str, str]], active_id: str
) -> dict[str, str] | None:
    for entry in entries:
        if entry["id"] and entry["id"] == active_id:
            return entry
    return entries[0] if entries else None


def _done_suffix(tail: bytes) -> bytes:
    """构造 `data: [DONE]` 收尾块，保证与前一条事件之间有完整的空行分隔。"""
    if tail.endswith(b"\n\n"):
        separator = b""
    elif tail.endswith(b"\n"):
        separator = b"\n"
    else:
        separator = b"\n\n"
    return separator + b"data: [DONE]\n\n"


def _join(base: str, path: str) -> str:
    base = base.rstrip("/")
    if base.endswith("/chat/completions") and path == "/chat/completions":
        return base
    return f"{base}{path}"


# OpenAI GPT-5 / GPT-6 及 o 系列推理模型：不支持自定义采样参数，
# 输出上限要从 max_tokens 改成 max_completion_tokens，否则上游直接 400。
REASONING_PREFIXES = ("gpt-5", "gpt-6", "o1", "o3", "o4")
UNSUPPORTED_REASONING_KEYS = (
    "temperature",
    "top_p",
    "presence_penalty",
    "frequency_penalty",
    "logprobs",
    "top_logprobs",
)


def _adapt_body_for_model(body: dict[str, Any], model: str) -> None:
    """研究 agent 按 DeepSeek 习惯发的参数，转发前按模型族改写。"""
    name = (model or "").lower().rsplit("/", 1)[-1]
    if not name.startswith(REASONING_PREFIXES):
        return
    max_tokens = body.pop("max_tokens", None)
    if max_tokens is not None and "max_completion_tokens" not in body:
        body["max_completion_tokens"] = max_tokens
    for key in UNSUPPORTED_REASONING_KEYS:
        body.pop(key, None)


def _completion_to_sse(payload: dict[str, Any], model: str) -> bytes:
    """把一次性返回的 chat.completion 重新包装成 SSE 增量流。

    部分 OpenAI 兼容服务（自建网关、中转站）会忽略 `stream: true`，直接回一份
    完整 JSON。阅读里的问答走的是非流式调用，遇到这种服务照常能用；研究 agent
    只认 SSE，会一直读到结尾发现没有 `[DONE]`，于是整轮以 STREAM_CLOSED 失败。
    这里把同一份结果改写成 agent 能消费的流，两边行为就一致了。
    """
    choice = (payload.get("choices") or [{}])[0] or {}
    message = choice.get("message") or {}
    base = {
        "id": payload.get("id") or "chatcmpl-proxy",
        "object": "chat.completion.chunk",
        "created": payload.get("created") or int(time.time()),
        "model": payload.get("model") or model,
    }

    def emit(delta: dict[str, Any], finish: str | None = None) -> bytes:
        chunk = {
            **base,
            "choices": [
                {"index": 0, "delta": delta, "finish_reason": finish}
            ],
        }
        return (
            "data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n"
        ).encode("utf-8")

    parts = [emit({"role": "assistant", "content": ""})]
    reasoning = message.get("reasoning_content")
    if isinstance(reasoning, str) and reasoning:
        parts.append(emit({"reasoning_content": reasoning}))
    content = message.get("content")
    if isinstance(content, str) and content:
        parts.append(emit({"content": content}))
    tool_calls = message.get("tool_calls")
    if isinstance(tool_calls, list) and tool_calls:
        parts.append(
            emit(
                {
                    "tool_calls": [
                        {
                            "index": index,
                            "id": call.get("id") or f"call_{index}",
                            "type": "function",
                            "function": {
                                "name": (call.get("function") or {}).get("name", ""),
                                "arguments": (call.get("function") or {}).get(
                                    "arguments", ""
                                ),
                            },
                        }
                        for index, call in enumerate(tool_calls)
                        if isinstance(call, dict)
                    ]
                }
            )
        )
    finish = choice.get("finish_reason") or ("tool_calls" if tool_calls else "stop")
    parts.append(emit({}, finish))
    parts.append(b"data: [DONE]\n\n")
    return b"".join(parts)


# 连接级重试：断网 / 代理未就绪 / DNS 抖动时先在本机代理内部重试，比让
# agent 整轮重试少一次完整往返。只在「上游尚未开始回包」时重试；流一旦
# 开始就不再重试，避免同一段回答被写两遍（流中断由 agent 的 llm-retry
# 以整轮为单位兜底）。
PROXY_RETRIES = max(1, int(os.environ.get("PAPEREAD_PROXY_RETRIES", "3")))
PROXY_RETRY_BASE_S = float(os.environ.get("PAPEREAD_PROXY_RETRY_BASE", "0.8"))


async def _open_stream(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    json_body: dict[str, Any],
    headers: dict[str, str],
    label: str,
) -> httpx.Response:
    last: httpx.HTTPError | None = None
    for attempt in range(PROXY_RETRIES):
        try:
            request = client.build_request(method, url, json=json_body, headers=headers)
            return await client.send(request, stream=True)
        except httpx.HTTPError as error:
            last = error
            if attempt + 1 >= PROXY_RETRIES:
                break
            delay = PROXY_RETRY_BASE_S * (2**attempt)
            log.warning(
                "%s 连接失败（第 %d/%d 次），%.1fs 后重试：url=%s %s",
                label,
                attempt + 1,
                PROXY_RETRIES,
                delay,
                url,
                str(error) or type(error).__name__,
            )
            await asyncio.sleep(delay)
    if last is None:
        raise RuntimeError(f"{label} 连接失败：未知错误")
    raise last


def build_llm_proxy_router(data_dir: Path, token: str) -> APIRouter:
    router = APIRouter()
    config_path = data_dir / "research-model.json"

    state: dict[str, str] = {
        "base_url": ENV_BASE,
        "api_key": ENV_KEY,
        "model": ENV_MODEL,
        "label": "",
        # env：还没人在研究页里选过模型，允许用设置页的配置兜底；
        # user：研究页明确选过，必须严格用它，否则会出现「界面显示 A、实际调用 B」。
        "source": "env",
    }

    def load() -> None:
        try:
            raw = json.loads(config_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        base_url = str(raw.get("base_url") or "").strip()
        api_key = str(raw.get("api_key") or "").strip()
        model = str(raw.get("model") or "").strip()
        if base_url and api_key and model:
            state.update(
                base_url=base_url,
                api_key=api_key,
                model=model,
                label=str(raw.get("label") or ""),
                source="user",
            )

    def save() -> None:
        payload = {
            key: state[key] for key in ("base_url", "api_key", "model", "label")
        }
        try:
            config_path.write_text(
                json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
            )
        except OSError:
            # 写盘失败不影响当前进程内使用，下次启动回退到环境变量
            pass

    load()

    def sync_shared() -> None:
        # 研究页明确选过的模型优先：设置页里可能还留着旧服务商/旧模型名，
        # 拿它覆盖会让 agent 调用一个和阅读问答完全不同的模型。
        if state["source"] == "user" and state["api_key"]:
            return
        active_id, entries = _shared_answer_models(data_dir)
        if not entries:
            return
        current = None
        if state["api_key"]:
            current = next(
                (
                    item
                    for item in entries
                    if item["base_url"] == state["base_url"]
                    and item["model"] == state["model"]
                ),
                None,
            )
        target = current or _preferred_entry(entries, active_id)
        if target is None:
            return
        picked = {
            key: target[key]
            for key in ("base_url", "api_key", "model", "label")
        }
        if all(state[key] == picked[key] for key in picked):
            return
        state.update(picked)
        save()

    sync_shared()

    def authorize(authorization: str | None) -> None:
        if token and authorization != f"Bearer {token}":
            raise HTTPException(status_code=403, detail="unauthorized")

    def current_reference() -> str:
        return model_settings.stored_key(
            data_dir / "model-settings.json", state["api_key"], state["base_url"]
        )

    @router.get("/api/research/model")
    def get_model() -> dict[str, Any]:
        sync_shared()
        ref = current_reference()
        return {
            "base_url": state["base_url"],
            "api_key": "",
            "key_source": model_settings.source(ref),
            "model": state["model"],
            "label": state["label"],
            "configured": bool(resolve_model_key(ref, state["base_url"])),
        }

    @router.put("/api/research/model")
    def set_model(payload: ResearchModelIn) -> dict[str, Any]:
        state.update(
            base_url=payload.base_url.strip().rstrip("/"),
            api_key=payload.api_key.strip(),
            model=payload.model.strip(),
            label=payload.label.strip(),
            source="user",
        )
        save()
        return get_model()

    @router.post("/api/llm-proxy/v1/chat/completions")
    async def chat_completions(
        request: Request,
        authorization: str | None = Header(default=None),
    ):
        authorize(authorization)
        try:
            body = await request.json()
        except ValueError:
            raise HTTPException(status_code=400, detail="invalid json body") from None
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="invalid json body")
        # 在最后一次 await 之后一起读取密钥与地址，避免并发切换模型时错配。
        sync_shared()
        api_key = resolve_model_key(current_reference(), state["base_url"])
        if not api_key:
            return JSONResponse(
                {
                    "error": {
                        "message": "尚未配置回答模型：请在设置里填写 API Key，或在研究输入框里选择模型。",
                        "type": "missing_credential",
                    }
                },
                status_code=503,
            )

        body["model"] = state["model"]
        _adapt_body_for_model(body, state["model"])

        url = _join(state["base_url"], "/chat/completions")
        headers = {
            "authorization": f"Bearer {api_key}",
            "content-type": "application/json",
            "accept": request.headers.get("accept", "text/event-stream"),
            # 代理不转发上游的 content-encoding，压缩后的流会把 agent 的 SSE
            # 解析器喂成乱码（最终同样以 STREAM_CLOSED 结束），所以先要求明文。
            "accept-encoding": "identity",
        }
        client = httpx.AsyncClient(timeout=TIMEOUT)
        upstream = None
        started = time.monotonic()
        try:
            upstream = await _open_stream(
                client,
                "POST",
                url,
                json_body=body,
                headers=headers,
                label="llm 代理",
            )
        except httpx.HTTPError as error:
            await client.aclose()
            reason = str(error) or type(error).__name__
            log.warning("llm 代理连接失败：url=%s model=%s %s", url, state["model"], reason)
            return JSONResponse(
                {
                    "error": {
                        "message": f"连接模型服务失败：{reason}",
                        "type": "transport",
                    }
                },
                status_code=502,
            )

        if upstream.status_code >= 400:
            detail = (await upstream.aread()).decode("utf-8", "replace")
            status = upstream.status_code
            await upstream.aclose()
            await client.aclose()
            log.warning(
                "llm 代理上游报错：url=%s model=%s status=%s body=%s",
                url,
                state["model"],
                status,
                detail[:500],
            )
            try:
                payload = json.loads(detail)
            except ValueError:
                payload = {"error": {"message": detail[:2000]}}
            return JSONResponse(payload, status_code=status)

        content_type = upstream.headers.get("content-type", "")
        content_encoding = upstream.headers.get("content-encoding", "")
        # aiter_bytes 会按上游 content-encoding 解压；配合上面的 identity 请求头，
        # 保证转发给 agent 的是明文 SSE。
        chunks = upstream.aiter_bytes()
        try:
            first = await chunks.__anext__()
        except StopAsyncIteration:
            first = b""
        except httpx.HTTPError as error:
            await upstream.aclose()
            await client.aclose()
            reason = str(error) or type(error).__name__
            log.warning("llm 代理读流失败：url=%s model=%s %s", url, state["model"], reason)
            return JSONResponse(
                {
                    "error": {
                        "message": f"读取模型响应失败：{reason}",
                        "type": "transport",
                    }
                },
                status_code=502,
            )
        status = upstream.status_code
        # 有些网关嘴上说 text/event-stream，实际吐的是 JSON，所以内容也要看一眼。
        looks_sse = SSE_MEDIA in content_type or first.lstrip().startswith(
            (b"data:", b":", b"event:")
        )
        if not looks_sse:
            # 供应商忽略了 stream:true（或这个地址根本不是 API）：自己包一层。
            # 否则 agent 会读到一段没有 [DONE] 的普通响应，并把整轮判成 STREAM_CLOSED。
            raw = first + b"".join([chunk async for chunk in chunks])
            await upstream.aclose()
            await client.aclose()
            log.warning(
                "llm 代理收到非流式响应：url=%s model=%s status=%s type=%s 耗时=%.2fs body=%s",
                url,
                state["model"],
                status,
                content_type or "-",
                time.monotonic() - started,
                raw[:300].decode("utf-8", "replace"),
            )
            if not raw.strip():
                return JSONResponse(
                    {
                        "error": {
                            "message": (
                                "模型服务返回了空响应（HTTP "
                                f"{status}，{content_type or '未知类型'}）："
                                "请确认模型名在该服务商下可用。"
                            ),
                            "type": "bad_gateway",
                        }
                    },
                    status_code=502,
                )
            try:
                payload: Any = json.loads(raw.decode("utf-8", "replace"))
            except ValueError:
                payload = None
            if isinstance(payload, dict) and payload.get("choices"):
                return StreamingResponse(
                    iter([_completion_to_sse(payload, state["model"])]),
                    media_type=SSE_MEDIA,
                    headers={"cache-control": "no-cache", "x-accel-buffering": "no"},
                )
            if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
                return JSONResponse(payload, status_code=502)
            return JSONResponse(
                {
                    "error": {
                        "message": (
                            "模型服务返回的不是 API 响应（HTTP "
                            f"{status}，{content_type or '未知类型'}）："
                            "请检查设置里的服务地址，应填该服务商的 API 地址，通常以 /v1 结尾。"
                            "返回内容开头：" + raw[:200].decode("utf-8", "replace")
                        ),
                        "type": "bad_gateway",
                    }
                },
                status_code=502,
            )

        log.info(
            "llm 代理：url=%s model=%s status=%s type=%s encoding=%s 建连=%.2fs",
            url,
            state["model"],
            status,
            content_type or "-",
            content_encoding or "-",
            time.monotonic() - started,
        )

        async def stream():
            tail = b""
            seen_done = False
            finish_seen = False
            delivered = 0
            failure = ""
            try:
                if first:
                    seen_done = DONE_MARKER in first
                    finish_seen = b"finish_reason" in first
                    tail = first[-DONE_SCAN_TAIL:]
                    delivered += len(first)
                    yield first
                async for chunk in chunks:
                    if not chunk:
                        continue
                    # `[DONE]` 可能被上游切在两个数据块之间，所以连上尾部一起看。
                    if not seen_done:
                        seen_done = DONE_MARKER in tail + chunk
                    if not finish_seen:
                        finish_seen = b"finish_reason" in chunk
                    tail = (tail + chunk)[-DONE_SCAN_TAIL:]
                    delivered += len(chunk)
                    yield chunk
            except (httpx.HTTPError, OSError) as error:
                failure = str(error) or type(error).__name__
                log.warning(
                    "llm 代理读流中断：url=%s model=%s 已转发=%d 字节 %s",
                    url,
                    state["model"],
                    delivered,
                    failure,
                )
            finally:
                with contextlib.suppress(Exception):
                    await upstream.aclose()
                with contextlib.suppress(Exception):
                    await client.aclose()

            if seen_done:
                return
            if delivered:
                log.warning(
                    "llm 代理补齐流结束标记：url=%s model=%s 已转发=%d 字节 finish_reason=%s 中断=%s",
                    url,
                    state["model"],
                    delivered,
                    "有" if finish_seen else "无",
                    failure or "-",
                )
            else:
                log.warning(
                    "llm 代理收到空流：url=%s model=%s status=%s type=%s 中断=%s",
                    url,
                    state["model"],
                    status,
                    content_type or "-",
                    failure or "-",
                )
            yield _done_suffix(tail)

        return StreamingResponse(
            stream(),
            status_code=status,
            media_type=SSE_MEDIA,
            headers={"cache-control": "no-cache", "x-accel-buffering": "no"},
        )

    # ── 网页搜索（DeepSeek Messages API） ─────────────────────────
    #
    # DSH 的 web_search provider 走 Anthropic 兼容的 /messages 端点，
    # 与聊天用的 /chat/completions 不是同一个地址。agent 只拿到本机代理
    # 的 token，真实 Key 只留在 Python 侧，所以这里按同一套模型配置转发，
    # 前端/agent 都不需要知道供应商密钥。

    def _anthropic_base(base_url: str) -> str:
        override = os.environ.get("PAPEREAD_SEARCH_BASE_URL", "").strip().rstrip("/")
        if override:
            return override
        parsed = httpx.URL(base_url)
        host = (parsed.host or "").lower()
        if host == "deepseek.com" or host.endswith(".deepseek.com"):
            # httpx.URL.netloc 是 bytes，直接拼进 URL 会得到
            # "https://b'api.deepseek.com'/..."，表现为 getaddrinfo failed。
            scheme = parsed.scheme or "https"
            port = parsed.port
            authority = host if port in (None, 80, 443) else f"{host}:{port}"
            return f"{scheme}://{authority}/anthropic/v1"
        # 非 DeepSeek 的聊天服务通常没有 Anthropic 兼容端点；搜索仍走
        # 官方地址，Key 不匹配时由上游返回明确错误，而不是静默降级。
        return "https://api.deepseek.com/anthropic/v1"

    @router.post("/api/llm-proxy/anthropic/v1/messages")
    async def anthropic_messages(
        request: Request,
        authorization: str | None = Header(default=None),
        anthropic_version: str | None = Header(default=None, alias="anthropic-version"),
    ):
        authorize(authorization)
        try:
            body = await request.json()
        except ValueError:
            raise HTTPException(status_code=400, detail="invalid json body") from None
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="invalid json body")
        sync_shared()
        ref = current_reference()
        api_key = resolve_model_key(ref, state["base_url"])
        if not api_key:
            return JSONResponse(
                {
                    "error": {
                        "message": "尚未配置回答模型：请在设置里填写 API Key，或在研究输入框里选择模型。",
                        "type": "missing_credential",
                    }
                },
                status_code=503,
            )

        body["model"] = state["model"]

        base = _anthropic_base(state["base_url"])
        if ref == DEEPSEEK_KEY_REF and base != "https://api.deepseek.com/anthropic/v1":
            raise HTTPException(status_code=400, detail="环境变量密钥仅可用于 DeepSeek 官方搜索接口")
        url = f"{base}/messages"
        headers = {
            "x-api-key": api_key,
            "authorization": f"Bearer {api_key}",
            "anthropic-version": anthropic_version or "2023-06-01",
            "content-type": "application/json",
            "accept": request.headers.get("accept", "application/json"),
            "accept-encoding": "identity",
        }

        client = httpx.AsyncClient(timeout=TIMEOUT)
        try:
            upstream = await _open_stream(
                client,
                "POST",
                url,
                json_body=body,
                headers=headers,
                label="搜索代理",
            )
        except httpx.HTTPError as error:
            await client.aclose()
            reason = str(error) or type(error).__name__
            log.warning("搜索代理连接失败：url=%s model=%s %s", url, state["model"], reason)
            return JSONResponse(
                {
                    "error": {
                        "message": f"连接搜索服务失败：{reason}",
                        "type": "transport",
                    }
                },
                status_code=502,
            )

        if upstream.status_code >= 400:
            detail = (await upstream.aread()).decode("utf-8", "replace")
            status = upstream.status_code
            await upstream.aclose()
            await client.aclose()
            log.warning(
                "搜索代理上游报错：url=%s model=%s status=%s body=%s",
                url,
                state["model"],
                status,
                detail[:500],
            )
            try:
                payload = json.loads(detail)
            except ValueError:
                payload = {"error": {"message": detail[:2000]}}
            return JSONResponse(payload, status_code=status)

        media_type = upstream.headers.get("content-type") or "application/json"

        async def relay() -> AsyncIterator[bytes]:
            try:
                async for chunk in upstream.aiter_bytes():
                    if chunk:
                        yield chunk
            except httpx.HTTPError as error:
                log.warning(
                    "搜索代理读流失败：url=%s model=%s %s",
                    url,
                    state["model"],
                    str(error) or type(error).__name__,
                )
            finally:
                await upstream.aclose()
                await client.aclose()

        return StreamingResponse(
            relay(),
            status_code=upstream.status_code,
            media_type=media_type,
            headers={"cache-control": "no-cache", "x-accel-buffering": "no"},
        )

    return router
