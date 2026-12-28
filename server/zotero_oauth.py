"""Zotero OAuth 1.0a 登录：换取带读写权限的 API Key。

为什么要 OAuth
--------------
Zotero Web API 只认 API Key，不支持用账号密码直接认证。让用户去设置页手动创建
Key、再复制粘贴，是过去推送配置最容易卡住的一步。OAuth 授权把这一步收敛成
「点登录 → 在 Zotero 授权页点允许」，密钥由本模块自动换取并保存。

前置条件
--------
需要在 https://www.zotero.org/oauth/apps 注册一个应用，拿到 Client Key /
Client Secret，并把注册时的回调地址填成 ``public_config()["callback"]``
（默认 ``http://127.0.0.1:<sidecar 端口>/api/zotero/oauth/callback``）。

配置来源（优先级从高到低）：
1. 环境变量 ``PAPEREAD_ZOTERO_OAUTH_CLIENT_KEY`` / ``..._CLIENT_SECRET`` /
   ``..._CALLBACK``；
2. 数据目录下的 ``zotero-oauth.json``（``client_key`` / ``client_secret`` /
   ``callback`` 三个字段）；
3. 代码内置的 Paperead 官方 OAuth 应用凭据（正式安装包默认可用）。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, quote, urlencode

import httpx

CONFIG_NAME = "zotero-oauth.json"
DEFAULT_REQUEST = "https://www.zotero.org/oauth/request"
DEFAULT_AUTHORIZE = "https://www.zotero.org/oauth/authorize"
DEFAULT_ACCESS = "https://www.zotero.org/oauth/access"
KEY_NAME = "Paperead"
TEMP_TTL = 15 * 60.0
# Zotero OAuth 应用注册于 https://www.zotero.org/oauth/apps。
# 桌面客户端需要内置应用凭据，用户才能直接点「登录 Zotero」完成授权；
# 可通过环境变量或数据目录的 zotero-oauth.json 覆盖。
BUILTIN_CLIENT_KEY = "3e8fb27ea548395ec548"
BUILTIN_CLIENT_SECRET = "44d0200622f83c544c39"

_LOCK = threading.Lock()
_PENDING: dict[str, dict[str, Any]] = {}


class ZoteroOAuthError(Exception):
    """OAuth 流程失败（配置缺失、用户拒绝、网络错误等）。"""


def config_path(data_dir: Path | str) -> Path:
    return Path(data_dir) / CONFIG_NAME


def load_config(data_dir: Path | str) -> dict[str, str]:
    defaults = {"client_key": "", "client_secret": "", "callback": ""}
    path = config_path(data_dir)
    if not path.is_file():
        return defaults
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return defaults
    if not isinstance(payload, dict):
        return defaults
    return {
        key: str(payload.get(key) or "").strip()
        for key in defaults
    }


def save_config(data_dir: Path | str, config: dict[str, str]) -> None:
    path = config_path(data_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "client_key": str(config.get("client_key") or "").strip(),
        "client_secret": str(config.get("client_secret") or "").strip(),
        "callback": str(config.get("callback") or "").strip(),
    }
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")


def _setting(data_dir: Path | str, key: str, env: str) -> str:
    value = os.environ.get(env, "").strip()
    if value:
        return value
    value = load_config(data_dir).get(key, "")
    if value:
        return value
    if key == "client_key":
        return BUILTIN_CLIENT_KEY
    if key == "client_secret":
        return BUILTIN_CLIENT_SECRET
    return ""


def client_key(data_dir: Path | str) -> str:
    return _setting(data_dir, "client_key", "PAPEREAD_ZOTERO_OAUTH_CLIENT_KEY")


def client_secret(data_dir: Path | str) -> str:
    return _setting(data_dir, "client_secret", "PAPEREAD_ZOTERO_OAUTH_CLIENT_SECRET")


def callback_url(data_dir: Path | str) -> str:
    value = _setting(data_dir, "callback", "PAPEREAD_ZOTERO_OAUTH_CALLBACK")
    if value:
        return value
    # sidecar 启动时会把实际端口写进 PAPEREAD_PORT；固定端口优先保证注册的回调可用。
    port = os.environ.get("PAPEREAD_PORT", "").strip() or "17321"
    return f"http://127.0.0.1:{port}/api/zotero/oauth/callback"


def public_config(data_dir: Path | str) -> dict[str, Any]:
    key = client_key(data_dir)
    secret = client_secret(data_dir)
    return {
        "configured": bool(key and secret),
        "callback": callback_url(data_dir),
        "pending": _pending_count(),
    }


def _pending_count() -> int:
    now = time.time()
    with _LOCK:
        expired = [token for token, row in _PENDING.items() if now - row["created"] > TEMP_TTL]
        for token in expired:
            _PENDING.pop(token, None)
        return len(_PENDING)


def _endpoints() -> tuple[str, str, str]:
    # 测试可用本机 mock 服务替代整条 OAuth 链路。
    override = os.environ.get("PAPEREAD_ZOTERO_OAUTH_BASE", "").strip()
    if override:
        base = override.rstrip("/")
        return (
            f"{base}/oauth/request",
            f"{base}/oauth/authorize",
            f"{base}/oauth/access",
        )
    return DEFAULT_REQUEST, DEFAULT_AUTHORIZE, DEFAULT_ACCESS


def _percent(value: Any) -> str:
    return quote(str(value), safe="~")


def base_string(method: str, url: str, params: dict[str, str]) -> str:
    """OAuth 1.0a 签名基串：参数按 key、再按 value 排序后百分号编码。"""
    normalized = "&".join(
        f"{_percent(key)}={_percent(value)}" for key, value in sorted(params.items())
    )
    return "&".join([method.upper(), _percent(url), _percent(normalized)])


def sign(
    method: str,
    url: str,
    params: dict[str, str],
    consumer_secret: str,
    token_secret: str = "",
) -> str:
    key = f"{_percent(consumer_secret)}&{_percent(token_secret)}".encode()
    digest = hmac.new(key, base_string(method, url, params).encode(), hashlib.sha1).digest()
    return base64.b64encode(digest).decode()


def _oauth_params(consumer_key: str) -> dict[str, str]:
    return {
        "oauth_consumer_key": consumer_key,
        "oauth_signature_method": "HMAC-SHA1",
        "oauth_timestamp": str(int(time.time())),
        "oauth_nonce": secrets.token_hex(16),
        "oauth_version": "1.0",
    }


async def _post_form(url: str, params: dict[str, str]) -> dict[str, str]:
    async with httpx.AsyncClient(timeout=30.0, follow_redirects=False) as client:
        response = await client.post(
            url,
            data=params,
            headers={
                "Content-Type": "application/x-www-form-urlencoded",
                "User-Agent": "Paperead",
            },
        )
    text = response.text[:400].replace("\n", " ")
    if response.status_code >= 400:
        raise ZoteroOAuthError(f"Zotero 授权请求失败（HTTP {response.status_code}）：{text}")
    parsed = dict(parse_qsl(response.text, keep_blank_values=True))
    if not parsed:
        raise ZoteroOAuthError(f"Zotero 返回了无法识别的授权响应：{text}")
    return parsed


async def start(data_dir: Path | str) -> dict[str, str]:
    """第 1 步：申请临时 token，返回用户需要在浏览器里打开的授权地址。"""
    consumer_key = client_key(data_dir)
    consumer_secret = client_secret(data_dir)
    if not consumer_key or not consumer_secret:
        raise ZoteroOAuthError(
            "还没有配置 Zotero OAuth 应用：请先在 zotero.org/oauth/apps 注册应用，"
            "并填写 Client Key / Client Secret。"
        )
    callback = callback_url(data_dir)
    request_url, authorize_url, _ = _endpoints()
    params = _oauth_params(consumer_key)
    params["oauth_callback"] = callback
    params["oauth_signature"] = sign("POST", request_url, params, consumer_secret)

    payload = await _post_form(request_url, params)
    token = payload.get("oauth_token", "")
    token_secret = payload.get("oauth_token_secret", "")
    if not token or not token_secret:
        raise ZoteroOAuthError(
            "Zotero 没有返回临时 token，请检查回调地址是否与注册信息一致。"
        )
    with _LOCK:
        _PENDING[token] = {"secret": token_secret, "created": time.time()}

    # 授权页预填 Key 的名称与权限，用户只需要点一次「允许」。
    authorize = f"{authorize_url}?" + urlencode(
        {
            "oauth_token": token,
            "name": KEY_NAME,
            "library_access": 1,
            "notes_access": 1,
            "write_access": 1,
            "all_groups": "read",
        }
    )
    return {"authorize_url": authorize, "callback": callback}


async def finish(data_dir: Path | str, token: str, verifier: str) -> dict[str, Any]:
    """第 2 步：Zotero 回调后，用临时 token + verifier 换取长期 API Key。"""
    if not token or not verifier:
        raise ZoteroOAuthError("授权回调缺少 oauth_token 或 oauth_verifier。")
    with _LOCK:
        pending = _PENDING.pop(token, None)
    if pending is None:
        raise ZoteroOAuthError("授权已过期，或这次登录不是本应用发起的，请重新登录。")
    if time.time() - float(pending.get("created") or 0) > TEMP_TTL:
        raise ZoteroOAuthError("授权已超时，请重新登录。")

    consumer_key = client_key(data_dir)
    consumer_secret = client_secret(data_dir)
    _, _, access_url = _endpoints()
    params = _oauth_params(consumer_key)
    params["oauth_token"] = token
    params["oauth_verifier"] = verifier
    params["oauth_signature"] = sign(
        "POST", access_url, params, consumer_secret, str(pending["secret"])
    )

    payload = await _post_form(access_url, params)
    # Zotero 把长期凭据放在 oauth_token_secret；userID 用来拼 /users/<id> 前缀。
    api_key = payload.get("oauth_token_secret") or payload.get("oauth_token") or ""
    user_id = str(
        payload.get("userID")
        or payload.get("userid")
        or payload.get("user_id")
        or ""
    )
    if not api_key or not user_id:
        raise ZoteroOAuthError("Zotero 没有返回 API Key 或用户 ID，请重新授权。")

    from server import zotero_web

    current = zotero_web.load_config(data_dir)
    config = {
        **current,
        "api_key": api_key,
        "user_id": user_id,
        "library_type": "user",
        "auth": "oauth",
        "can_write": False,
        "username": "",
    }
    username = ""
    try:
        async with zotero_web.ZoteroWebClient(config) as client:
            info = await client.verify()
        username = str(info.get("username") or "")
        config["can_write"] = zotero_web.can_write_personal(info)
    except Exception:  # noqa: BLE001 - 验证失败不影响已到手的 Key
        username = ""
    if username:
        config["username"] = username
    zotero_web.save_config(data_dir, config)
    return {"user_id": user_id, "username": username, "api_key": api_key}


def disconnect(data_dir: Path | str) -> None:
    """退出登录：只清掉换取来的 Key，保留 OAuth 应用配置。"""
    from server import zotero_web

    current = zotero_web.load_config(data_dir)
    zotero_web.save_config(
        data_dir,
        {
            **current,
            "api_key": "",
            "user_id": "",
            "username": "",
            "auth": "",
            "can_write": False,
            "group_id": "",
        },
    )


def reset_for_tests() -> None:
    with _LOCK:
        _PENDING.clear()