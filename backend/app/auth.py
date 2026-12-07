"""为 HTTP 接口和实时录制解析同一个本地用户。"""

from fastapi import Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import get_db
from app.models import User

_LOCAL_USER_SUB = "classrecord-local-user"


def get_local_user(db: Session) -> User | None:
    user_id = get_settings().local_user_id
    if user_id is not None:
        return db.get(User, user_id)

    query = select(User).where(User.sub == _LOCAL_USER_SUB)
    user = db.scalar(query)
    if user is not None:
        return user

    user = User(sub=_LOCAL_USER_SUB, name="本地用户")
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing_user = db.scalar(query)
        if existing_user is None:
            raise
        return existing_user
    db.refresh(user)
    return user


def get_current_user(db: Session = Depends(get_db)) -> User:
    user = get_local_user(db)
    if user is None:
        raise HTTPException(status_code=503, detail="LOCAL_USER_ID 对应的用户不存在")
    return user
