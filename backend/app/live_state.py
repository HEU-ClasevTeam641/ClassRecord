"""单进程实时会话占用；暂停标记与连接是否存活分别维护。"""

# 同一记录只允许一个连接，收尾落库完成后才释放占用。
active_recordings: set[int] = set()
finishing_recordings: set[int] = set()

# 客户端每 30 秒发送心跳，允许连续丢失数次后释放半开连接。
LIVE_RECEIVE_TIMEOUT_SECONDS = 120.0


def recover_stale_recordings(*, startup: bool = False) -> None:
    """重启或遗留占位行恢复为可继续的暂停状态，保留转写和音频。"""
    import datetime
    import logging

    from app.database import SessionLocal
    from app.models import Recording, RecordingStatus

    with SessionLocal() as db:
        query = db.query(Recording).filter(
            Recording.status == RecordingStatus.RECORDING,
            Recording.is_live.is_(True),
            Recording.is_paused.is_not(True),
        )
        if not startup:
            query = query.filter(
                Recording.updated_at < datetime.datetime.utcnow() - datetime.timedelta(minutes=10)
            )
        count = 0
        for recording in query.all():
            if recording.id in active_recordings or recording.id in finishing_recordings:
                continue
            recording.is_paused = True
            count += 1
        db.commit()
        if count:
            logging.getLogger(__name__).warning("已恢复 %s 条中断录制为可继续的暂停记录", count)


