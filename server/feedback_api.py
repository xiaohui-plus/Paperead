"""问题反馈：把用户填写的标题、描述与截图提交到 Gitee Issue。

Gitee 开放 API 没有「Issue 附件上传」接口，唯一可用的附件接口只服务于发行版。
因此截图先通过「仓库内容」接口落到公开仓库的 `feedback-attachments/` 目录，
再用 raw 链接内嵌到 Issue 正文里，这样 Issue 页面能直接看到图片。

此路由仅使用用户主动配置的个人令牌。官方代提交独立由 paperead.cn 上的服务完成，
不读取客户端环境中的旧官方令牌，也不将任何令牌返回给前端。
"""

from __future__ import annotations

import base64
import binascii
import json
import logging
import re
import os
import time
import uuid
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

API_BASE = "https://gitee.com/api/v5"
# 反馈统一收集到独立仓库；可用环境变量临时指向别的仓库，避免改代码重编译。
OWNER = os.getenv("PAPEREAD_FEEDBACK_OWNER", "deng_xiaohui").strip()
REPO = os.getenv("PAPEREAD_FEEDBACK_REPO", "paperead_issue").strip()
BRANCH = os.getenv("PAPEREAD_FEEDBACK_BRANCH", "master").strip()

SETTINGS_NAME = "feedback-settings.json"


class _RedactFeedbackToken(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        message = record.getMessage()
        if "access_token=" in message:
            record.msg = re.sub(r"(?i)(access_token=)[^&\s\"']+", r"\1[redacted]", message)
            record.args = ()
        return True


# Gitee v5's documented GET credential parameter must not appear in httpx INFO logs.
logging.getLogger("httpx").addFilter(_RedactFeedbackToken())

ATTACHMENT_DIR = "feedback-attachments"
MAX_IMAGES = 6
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_TITLE = 120
MAX_BODY = 20000

IMAGE_EXTENSIONS = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
}



class FeedbackSettings:
    """用户自定义令牌的落盘读写；只存本机数据目录，不随安装包分发。"""

    def __init__(self, data_dir: Path):
        self.path = Path(data_dir) / SETTINGS_NAME

    def read(self) -> dict[str, Any]:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError, OSError):
            return {}
        return data if isinstance(data, dict) else {}

    def user_token(self) -> str:
        token = self.read().get("token")
        return token.strip() if isinstance(token, str) else ""

    def save_user_token(self, token: str) -> None:
        payload = {**self.read(), "token": token, "updated_at": int(time.time())}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name(f"{self.path.name}.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(self.path)

    def clear_user_token(self) -> None:
        payload = self.read()
        payload.pop("token", None)
        payload["updated_at"] = int(time.time())
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name(f"{self.path.name}.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(self.path)

    def resolve(self) -> tuple[str, str]:
        user = self.user_token()
        return (user, "user") if user else ("", "none")


class FeedbackImage(BaseModel):
    name: str | None = None
    type: str = "image/png"
    data: str


class FeedbackIn(BaseModel):
    title: str
    body: str = ""
    images: list[FeedbackImage] = []


class FeedbackTokenIn(BaseModel):
    token: str


def _decode_image(item: FeedbackImage, index: int) -> tuple[bytes, str]:
    mime = (item.type or "").split(";")[0].strip().lower()
    if mime not in IMAGE_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"第 {index} 张图片格式不支持，请使用 PNG / JPG / GIF / WebP",
        )
    text = (item.data or "").strip()
    if text.startswith("data:"):
        _, _, text = text.partition(",")
    try:
        raw = base64.b64decode(text, validate=False)
    except (binascii.Error, ValueError) as error:
        raise HTTPException(status_code=400, detail=f"第 {index} 张图片数据无法解析") from error
    if not raw:
        raise HTTPException(status_code=400, detail=f"第 {index} 张图片是空文件")
    if len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"第 {index} 张图片超过 {MAX_IMAGE_BYTES // (1024 * 1024)}MB",
        )
    return raw, mime


def _gitee_error(response: httpx.Response, fallback: str, token: str = "") -> HTTPException:
    message = ""
    try:
        payload = response.json()
    except ValueError:
        payload = None
    if isinstance(payload, dict):
        message = str(payload.get("message") or "").strip()
    if token:
        message = message.replace(token, "[已隐藏]")
    message = message[:400]
    return HTTPException(
        status_code=502,
        detail=f"{fallback}：{message or f'HTTP {response.status_code}'}",
    )


def _upload_image(
    client: httpx.Client,
    *,
    api_base: str,
    owner: str,
    repo: str,
    branch: str,
    token: str,
    raw: bytes,
    mime: str,
) -> str:
    ext = IMAGE_EXTENSIONS.get(mime, ".png")
    stamp = time.strftime("%Y%m%d%H%M%S")
    relative = f"{ATTACHMENT_DIR}/{time.strftime('%Y-%m')}/{stamp}-{uuid.uuid4().hex[:10]}{ext}"
    response = client.post(
        f"{api_base}/repos/{owner}/{repo}/contents/{relative}",
        data={
            "access_token": token,
            "content": base64.b64encode(raw).decode("ascii"),
            "message": f"feedback: add screenshot {relative.rsplit('/', 1)[-1]}",
            "branch": branch,
        },
    )
    if response.status_code not in (200, 201):
        raise _gitee_error(response, "截图上传失败（个人账号可能没有附件仓库写入权限）", token)
    return f"https://gitee.com/{owner}/{repo}/raw/{branch}/{relative}"


def _create_issue(
    client: httpx.Client,
    *,
    api_base: str,
    owner: str,
    repo: str,
    token: str,
    title: str,
    body: str,
) -> dict[str, Any]:
    response = client.post(
        f"{api_base}/repos/{owner}/issues",
        data={
            "access_token": token,
            "repo": repo,
            "title": title,
            "body": body,
        },
    )
    if response.status_code not in (200, 201):
        raise _gitee_error(response, "创建 Issue 失败", token)
    try:
        payload = response.json()
    except ValueError as error:
        raise HTTPException(status_code=502, detail="Gitee 返回了无法解析的结果") from error
    if not isinstance(payload, dict) or not payload.get("html_url"):
        raise HTTPException(status_code=502, detail="Gitee 未返回 Issue 地址")
    return payload


def compose_body(text: str, image_urls: list[str]) -> str:
    parts: list[str] = []
    if text.strip():
        parts.append(text.strip())
    if image_urls:
        parts.append(f"### 截图（{len(image_urls)}）")
        parts.extend(f"![截图 {index}]({url})" for index, url in enumerate(image_urls, 1))
    return "\n\n".join(parts) or "（未填写描述）"


def build_feedback_router(
    data_dir: Path,
    *,
    api_base: str = API_BASE,
    owner: str = OWNER,
    repo: str = REPO,
    branch: str = BRANCH,
    transport: httpx.BaseTransport | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/feedback", tags=["feedback"])
    settings = FeedbackSettings(data_dir)

    def client() -> httpx.Client:
        return httpx.Client(
            timeout=httpx.Timeout(60.0, connect=15.0),
            follow_redirects=False,
            transport=transport,
        )

    def snapshot() -> dict[str, Any]:
        token, source = settings.resolve()
        return {
            "configured": bool(token),
            "source": source,
            "owner": owner,
            "repo": repo,
            "issue_page": f"https://gitee.com/{owner}/{repo}/issues",
            "max_images": MAX_IMAGES,
            "max_image_bytes": MAX_IMAGE_BYTES,
        }

    @router.get("/status")
    def feedback_status() -> dict[str, Any]:
        return snapshot()

    @router.post("")
    def submit_feedback(req: FeedbackIn) -> dict[str, Any]:
        title = (req.title or "").strip()
        body = (req.body or "").strip()
        if not title:
            raise HTTPException(status_code=400, detail="请填写问题标题")
        if len(title) > MAX_TITLE:
            raise HTTPException(status_code=400, detail=f"标题请控制在 {MAX_TITLE} 字以内")
        if len(body) > MAX_BODY:
            raise HTTPException(status_code=400, detail=f"描述请控制在 {MAX_BODY} 字以内")
        images = list(req.images or [])
        if len(images) > MAX_IMAGES:
            raise HTTPException(status_code=400, detail=f"最多上传 {MAX_IMAGES} 张图片")

        token, _ = settings.resolve()
        if not token:
            raise HTTPException(
                status_code=503,
                detail="尚未连接你自己的 Gitee 账号。请先配置个人令牌，或选择官方反馈渠道。",
            )

        decoded = [_decode_image(item, index) for index, item in enumerate(images, 1)]

        with client() as http:
            urls: list[str] = []
            for index, (raw, mime) in enumerate(decoded, 1):
                try:
                    urls.append(
                        _upload_image(
                            http,
                            api_base=api_base,
                            owner=owner,
                            repo=repo,
                            branch=branch,
                            token=token,
                            raw=raw,
                            mime=mime,
                        )
                    )
                except httpx.RequestError as error:
                    raise HTTPException(
                        status_code=502,
                        detail=f"第 {index} 张截图上传失败：连接 Gitee 出错",
                    ) from error

            try:
                issue = _create_issue(
                    http,
                    api_base=api_base,
                    owner=owner,
                    repo=repo,
                    token=token,
                    title=title,
                    body=compose_body(body, urls),
                )
            except httpx.RequestError as error:
                raise HTTPException(status_code=502, detail="连接 Gitee 出错，请稍后重试") from error

        return {
            "issue_url": issue.get("html_url"),
            "number": str(issue.get("number") or ""),
            "images": len(urls),
        }

    @router.put("/token")
    def save_token(req: FeedbackTokenIn) -> dict[str, Any]:
        token = (req.token or "").strip()
        if len(token) < 16:
            raise HTTPException(status_code=400, detail="令牌格式不正确")
        try:
            with client() as http:
                response = http.get(f"{api_base}/user", params={"access_token": token})
        except httpx.RequestError as error:
            raise HTTPException(status_code=502, detail="连接 Gitee 出错，请稍后重试") from error
        if response.status_code != 200:
            raise _gitee_error(response, "令牌无效或没有访问权限", token)
        settings.save_user_token(token)
        return snapshot()

    @router.delete("/token")
    def clear_token() -> dict[str, Any]:
        settings.clear_user_token()
        return snapshot()

    return router