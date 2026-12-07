"""华为云 DCS Redis 缓存客户端。

未配置 REDIS_URL 时整体禁用，本地 SQLite 开发不受影响；
配置后用于跨进程共享 OIDC discovery 等低频缓存，Redis 故障时自动降级。
"""

import json
import logging
from typing import Any

from app.config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()

_client: Any = None
_logged_error = False


def enabled() -> bool:
    return bool(settings.redis_url)


def _cache_key(key: str) -> str:
    return f"{settings.redis_key_prefix}{key}"


def _get_client():
    """惰性创建异步客户端，避免未配置 Redis 时引入连接开销。"""
    global _client
    if _client is None:
        import redis.asyncio as redis

        _client = redis.from_url(
            settings.redis_url,
            decode_responses=True,
            socket_timeout=settings.redis_socket_timeout_seconds,
            socket_connect_timeout=settings.redis_connect_timeout_seconds,
        )
    return _client


def _log_failure(action: str) -> None:
    """同一进程只完整记录一次连接异常，避免缓存故障刷屏。"""
    global _logged_error
    if not _logged_error:
        logger.warning("DCS Redis %s失败，已降级为不缓存", action, exc_info=True)
        _logged_error = True


async def cache_get_json(key: str) -> Any | None:
    if not enabled():
        return None
    try:
        raw = await _get_client().get(_cache_key(key))
        return json.loads(raw) if raw else None
    except Exception:
        _log_failure("读取")
        return None


async def cache_set_json(key: str, value: Any, ttl_seconds: int) -> bool:
    if not enabled():
        return False
    try:
        payload = json.dumps(value, ensure_ascii=False)
        client = _get_client()
        if ttl_seconds > 0:
            await client.set(_cache_key(key), payload, ex=ttl_seconds)
        else:
            await client.set(_cache_key(key), payload)
        return True
    except Exception:
        _log_failure("写入")
        return False


async def ping() -> bool:
    if not enabled():
        return False
    try:
        return bool(await _get_client().ping())
    except Exception:
        _log_failure("探活")
        return False


async def close() -> None:
    global _client
    if _client is None:
        return
    try:
        await _client.aclose()
    except Exception:
        logger.warning("关闭 DCS Redis 连接失败", exc_info=True)
    finally:
        _client = None