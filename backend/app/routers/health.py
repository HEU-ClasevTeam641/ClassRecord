"""健康检查：供华为云 ELB 探活，同时检查 RDS 与 DCS Redis。"""

import asyncio
import logging

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.database import SessionLocal
from app.services import redis_service

router = APIRouter(tags=["health"])
logger = logging.getLogger(__name__)


def _check_database() -> None:
    with SessionLocal() as db:
        db.execute(text("SELECT 1"))


@router.get("/health")
async def health():
    database_state = "ok"
    try:
        await asyncio.to_thread(_check_database)
    except Exception:
        database_state = "error"
        logger.exception("健康检查：RDS 数据库不可用")

    redis_state = "disabled"
    if redis_service.enabled():
        redis_state = "ok" if await redis_service.ping() else "error"

    healthy = database_state == "ok" and redis_state != "error"
    return JSONResponse(
        status_code=200 if healthy else 503,
        content={
            "status": "ok" if healthy else "error",
            "database": database_state,
            "redis": redis_state,
        },
    )