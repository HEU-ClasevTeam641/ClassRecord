"""用户级大模型配置读写与连通性测试。"""

import logging

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.database import get_db
from app.models import LlmConfig, User
from app.schemas import LlmProviderPreset, LlmSettingsIn, LlmSettingsOut, LlmTestOut
from app.services import llm_config as cfg
from app.services.llm_service import test_llm_connection

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/settings", tags=["settings"])


def _presets() -> list[LlmProviderPreset]:
    return [LlmProviderPreset(**item) for item in cfg.PROVIDER_PRESETS]


def _build_out(db: Session, user: User) -> LlmSettingsOut:
    server = cfg.server_default_config()
    row = cfg.get_user_config(db, user.id)
    if row is not None and row.api_key_encrypted:
        try:
            hint = cfg.mask_api_key(cfg.decrypt_api_key(row.api_key_encrypted))
        except RuntimeError:
            hint = "****（无法解密）"
        return LlmSettingsOut(
            using_server_default=False,
            provider=row.provider,
            base_url=row.base_url,
            model=row.model,
            api_key_set=True,
            api_key_hint=hint,
            server_default_base_url=server.base_url,
            server_default_model=server.model,
            server_default_api_key_set=bool(server.api_key),
            presets=_presets(),
        )
    return LlmSettingsOut(
        using_server_default=True,
        provider="custom",
        base_url=server.base_url,
        model=server.model,
        api_key_set=False,
        api_key_hint=None,
        server_default_base_url=server.base_url,
        server_default_model=server.model,
        server_default_api_key_set=bool(server.api_key),
        presets=_presets(),
    )


@router.get("/llm", response_model=LlmSettingsOut)
def get_llm_settings(
    user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> LlmSettingsOut:
    return _build_out(db, user)


@router.put("/llm", response_model=LlmSettingsOut)
def update_llm_settings(
    payload: LlmSettingsIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LlmSettingsOut:
    row = cfg.get_user_config(db, user.id)
    if payload.use_server_default:
        if row is not None:
            db.delete(row)
            db.commit()
        return _build_out(db, user)

    base_url = payload.base_url.strip()
    model = payload.model.strip()
    provider = payload.provider.strip() or "custom"
    if not base_url or not model:
        raise HTTPException(status_code=400, detail="接口地址和模型名不能为空")
    if not (base_url.startswith("http://") or base_url.startswith("https://")):
        raise HTTPException(status_code=400, detail="接口地址必须以 http:// 或 https:// 开头")

    new_key = (payload.api_key or "").strip()
    if new_key:
        encrypted = cfg.encrypt_api_key(new_key)
    elif row is not None and row.api_key_encrypted:
        encrypted = row.api_key_encrypted
    else:
        raise HTTPException(status_code=400, detail="首次配置需要填写 API Key")

    if row is None:
        db.add(
            LlmConfig(
                user_id=user.id,
                provider=provider,
                base_url=base_url,
                model=model,
                api_key_encrypted=encrypted,
            )
        )
    else:
        row.provider = provider
        row.base_url = base_url
        row.model = model
        row.api_key_encrypted = encrypted
        db.add(row)
    db.commit()
    return _build_out(db, user)


@router.delete("/llm", response_model=LlmSettingsOut)
def reset_llm_settings(
    user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> LlmSettingsOut:
    row = cfg.get_user_config(db, user.id)
    if row is not None:
        db.delete(row)
        db.commit()
    return _build_out(db, user)


@router.post("/llm/test", response_model=LlmTestOut)
async def test_llm_settings(
    payload: LlmSettingsIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LlmTestOut:
    """测试当前表单值（未保存也可）；缺省回退到已保存配置或服务器默认。"""
    server = cfg.server_default_config()
    row = cfg.get_user_config(db, user.id)

    if payload.use_server_default:
        base_url = server.base_url
        model = server.model
        api_key = server.api_key
    else:
        base_url = payload.base_url.strip() or (row.base_url if row else server.base_url)
        model = payload.model.strip() or (row.model if row else server.model)
        raw_key = (payload.api_key or "").strip()
        if raw_key:
            api_key = raw_key
        elif row is not None and row.api_key_encrypted:
            try:
                api_key = cfg.decrypt_api_key(row.api_key_encrypted)
            except RuntimeError as exc:
                return LlmTestOut(ok=False, message=str(exc))
        else:
            api_key = server.api_key

    if not base_url or not model:
        return LlmTestOut(ok=False, message="接口地址和模型名不能为空")
    if not api_key:
        return LlmTestOut(ok=False, message="未配置 API Key")

    runtime = cfg.LlmRuntimeConfig(base_url=base_url, api_key=api_key, model=model)
    try:
        text = await test_llm_connection(runtime)
    except Exception as exc:  # noqa: BLE001 - 把网络/鉴权错误回传前端展示
        logger.info("用户 %s 测试大模型连接失败: %s", user.id, exc)
        return LlmTestOut(ok=False, message=str(exc) or "连接失败")
    return LlmTestOut(ok=True, message=f"连接成功：{text[:80] or '模型已响应'}")