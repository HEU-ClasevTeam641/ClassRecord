"""每用户大模型配置：API Key 加密、供应商预设与生效配置解析。"""

import base64
import hashlib
from dataclasses import dataclass
from typing import Literal

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import LlmConfig

ProviderSource = Literal["user", "server"]


@dataclass(frozen=True)
class LlmRuntimeConfig:
    """一次大模型调用实际使用的配置。"""

    base_url: str
    api_key: str
    model: str
    source: ProviderSource = "server"


# 国内常见供应商，均提供 OpenAI 兼容接口；models[0] 为默认模型。
PROVIDER_PRESETS: list[dict] = [
    {
        "key": "deepseek",
        "label": "DeepSeek",
        "base_url": "https://api.deepseek.com/v1",
        "models": ["deepseek-chat", "deepseek-reasoner"],
    },
    {
        "key": "qwen",
        "label": "通义千问",
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "models": ["qwen-plus", "qwen-turbo", "qwen-max"],
    },
    {
        "key": "zhipu",
        "label": "智谱 GLM",
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "models": ["glm-4-plus", "glm-4-flash"],
    },
    {
        "key": "moonshot",
        "label": "Kimi (Moonshot)",
        "base_url": "https://api.moonshot.cn/v1",
        "models": ["moonshot-v1-32k", "moonshot-v1-8k", "moonshot-v1-128k"],
    },
    {
        "key": "openai",
        "label": "OpenAI",
        "base_url": "https://api.openai.com/v1",
        "models": ["gpt-4o-mini", "gpt-4o"],
    },
    {
        "key": "custom",
        "label": "自定义（OpenAI 兼容）",
        "base_url": "",
        "models": [],
    },
]


def _fernet() -> Fernet:
    """由 APP_SECRET_KEY 派生固定密钥，保证重启后仍能解密。"""
    secret = get_settings().app_secret_key or "classrecord-local-llm-key"
    digest = hashlib.sha256(secret.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_api_key(api_key: str) -> str:
    return _fernet().encrypt(api_key.encode("utf-8")).decode("ascii")


def decrypt_api_key(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        raise RuntimeError("API Key 解密失败：APP_SECRET_KEY 可能已变更，请重新填写") from exc


def mask_api_key(api_key: str) -> str:
    """只保留首尾各 4 位用于前端提示，绝不下发明文。"""
    if len(api_key) <= 8:
        return "****"
    return f"{api_key[:4]}****{api_key[-4:]}"


def server_default_config() -> LlmRuntimeConfig:
    settings = get_settings()
    return LlmRuntimeConfig(
        base_url=settings.llm_base_url,
        api_key=settings.llm_api_key,
        model=settings.llm_model,
        source="server",
    )


def get_user_config(db: Session, user_id: int) -> LlmConfig | None:
    return db.query(LlmConfig).filter(LlmConfig.user_id == user_id).one_or_none()


def resolve_llm_config(db: Session | None, user_id: int | None) -> LlmRuntimeConfig:
    """用户配置优先；未配置或缺少 Key 时回退到服务器 .env 默认。"""
    if db is not None and user_id is not None:
        row = get_user_config(db, user_id)
        if row is not None and row.api_key_encrypted:
            return LlmRuntimeConfig(
                base_url=row.base_url,
                api_key=decrypt_api_key(row.api_key_encrypted),
                model=row.model,
                source="user",
            )
    return server_default_config()