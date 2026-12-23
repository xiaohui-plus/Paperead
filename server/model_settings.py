"""桌面端模型设置。页面持有模型引用，使用密钥前核对原接口地址。"""

from __future__ import annotations

import json
from pathlib import Path

from paperead.env import DEEPSEEK_KEY_REF, resolve_model_key

REFERENCE = "stored:model:"


def read_settings(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _models(settings: dict) -> list[dict]:
    rows = settings.get("models")
    return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []


def _base(row: dict) -> str:
    return str(row.get("baseUrl") or "").strip().rstrip("/")


def _key(row: dict) -> str:
    return str(row.get("apiKey") or "").strip()


def source(key: str) -> str:
    return "environment" if key == DEEPSEEK_KEY_REF else "file" if key else ""


def stored_key(path: Path, key: str, base_url: str) -> str:
    """普通输入和环境变量标记原样传递，文件引用仅能用于保存时的地址。"""
    if not key.startswith(REFERENCE):
        return key
    model_id = key.removeprefix(REFERENCE)
    settings = read_settings(path).get("settings")
    if model_id and isinstance(settings, dict):
        for row in _models(settings):
            if row.get("id") == model_id and _base(row) == base_url.rstrip("/"):
                value = _key(row)
                return "" if value.startswith(REFERENCE) else value
    return ""


def public_settings(data: dict) -> dict:
    settings = data.get("settings")
    if not isinstance(settings, dict):
        return {}
    profiles = []
    for row in _models(settings):
        key = _key(row)
        item = {k: v for k, v in row.items() if k not in ("apiKey", "api_key")}
        item["keySource"] = source(key)
        item["keyConfigured"] = bool(resolve_model_key(key, _base(row)))
        item["keyRef"] = REFERENCE + str(row["id"]) if key and row.get("id") else ""
        profiles.append(item)
    return {"settings": {**settings, "models": profiles}, "updated_at": data.get("updated_at")}


def merge_settings(settings: dict, previous: dict) -> dict:
    """空输入沿用同一模型的值。联动识图配置可继承同一端点的回答密钥。"""
    if not isinstance(settings.get("models"), list):
        raise ValueError("缺少模型列表")
    old = {row.get("id"): row for row in _models(previous) if row.get("id")}
    rows = []
    seen: set[str] = set()
    for row in settings["models"]:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not row["id"]:
            raise ValueError("模型缺少标识")
        model_id = row["id"]
        if model_id in seen:
            raise ValueError("模型标识重复")
        seen.add(model_id)
        key = _key(row)
        if not key or key.startswith(REFERENCE):
            ref = key or str(row.get("keyRef") or "")
            ref_id = ref.removeprefix(REFERENCE) if ref else model_id
            saved = old.get(ref_id)
            linked = row.get("kind") == "vision" and row.get("linkedFrom") == "answer"
            if ref and (not ref.startswith(REFERENCE) or not saved):
                raise ValueError("原密钥不存在，请重新配置")
            if ref_id != model_id and not (linked and saved and saved.get("kind") == "answer"):
                raise ValueError("密钥引用与模型不匹配")
            if saved and _key(saved):
                if _base(row) != _base(saved):
                    raise ValueError("接口地址已更改，请重新输入密钥")
                key = _key(saved)
        if key == DEEPSEEK_KEY_REF and _base(row) not in ("https://api.deepseek.com", "https://api.deepseek.com/v1"):
            raise ValueError("环境变量密钥仅支持 DeepSeek 官方接口")
        item = {k: v for k, v in row.items() if k not in ("keyRef", "keySource", "keyConfigured", "api_key")}
        item["apiKey"] = key
        rows.append(item)
    return {**settings, "models": rows}
