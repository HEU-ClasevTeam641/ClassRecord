import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_serializer

from app.models import RecordingStatus


class ApiModel(BaseModel):
    """API 中的数据库时间均按 UTC 存储，并显式输出时区标记。"""

    @field_serializer("*", check_fields=False, when_used="json")
    def serialize_utc_datetimes(self, value):
        if not isinstance(value, datetime.datetime):
            return value
        if value.tzinfo is None:
            value = value.replace(tzinfo=datetime.UTC)
        else:
            value = value.astimezone(datetime.UTC)
        return value.isoformat().replace("+00:00", "Z")


class RecordingOut(ApiModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    course: str = ""
    status: RecordingStatus
    transcript_text: str | None
    summary_text: str | None
    error_message: str | None
    record_type: str
    is_live: bool
    is_paused: bool
    is_connected: bool
    auto_summary: bool
    language: str
    share_expires_at: datetime.datetime | None
    created_at: datetime.datetime
    updated_at: datetime.datetime


class RecordingListOut(ApiModel):
    """记录列表的轻量响应，不携带可能很大的转写与总结正文。"""

    id: int
    title: str
    course: str = ""
    status: RecordingStatus
    record_type: str
    is_live: bool
    is_paused: bool
    is_connected: bool
    has_summary: bool
    created_at: datetime.datetime
    updated_at: datetime.datetime


class RecordingUpdateIn(ApiModel):
    title: str | None = None
    course: str | None = None


class CourseSummaryOut(ApiModel):
    """单课程的聚合信息：记录数、最近课堂时间、未完成作业任务数。"""

    course: str
    recording_count: int
    homework_open: int = 0
    last_recorded_at: datetime.datetime | None = None


class ShareLinkIn(ApiModel):
    # 分享有效期（小时）：24 / 72 / 168
    hours: int


class MergeRecordingsIn(ApiModel):
    # 要并入主记录的来源记录 id 列表（主记录由 URL 指定）
    source_ids: list[int]


class ExtractHomeworkIn(ApiModel):
    # 显式选择的课堂记录；与 course 二选一
    recording_ids: list[int] = Field(default_factory=list)
    # 按课程整理：自动选取该课程下全部有转写的普通课堂记录
    course: str | None = None


class HomeworkOut(ApiModel):
    job_id: str
    status: Literal["pending", "processing", "completed", "failed"]
    recording_names: list[str] = Field(default_factory=list)
    homework: str | None = None
    error: str | None = None
    result_recording_id: int | None = None


class HomeworkTaskUpdateIn(ApiModel):
    completed: bool


class HomeworkTaskSourceOut(ApiModel):
    id: int
    title: str


class HomeworkTaskOut(ApiModel):
    id: int
    content: str
    deadline: str | None
    details: str | None
    quote: str | None = None
    completed: bool
    sort_order: int
    sources: list[HomeworkTaskSourceOut] = Field(default_factory=list)


class ShareLinkOut(ApiModel):
    token: str
    expires_at: datetime.datetime


class SharedSegmentOut(ApiModel):
    model_config = ConfigDict(from_attributes=True)

    seq: int
    text: str


class SharedRecordingOut(ApiModel):
    """免登录分享页可见的内容（只读，不含用户信息与提问功能）。"""

    title: str
    language: str
    transcript_text: str | None
    summary_text: str | None
    segments: list[SharedSegmentOut]
    expires_at: datetime.datetime


class SegmentSummaryOut(ApiModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    seq: int
    text: str
    created_at: datetime.datetime


class AskQuestionIn(ApiModel):
    question: str


class QaRecordOut(ApiModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    question: str
    answer: str
    created_at: datetime.datetime

class LlmProviderPreset(ApiModel):
    key: str
    label: str
    base_url: str
    models: list[str] = Field(default_factory=list)


class LlmSettingsOut(ApiModel):
    """用户模型设置：只返回 Key 是否已配置与掩码，绝不返回明文。"""

    using_server_default: bool
    provider: str
    base_url: str
    model: str
    api_key_set: bool
    api_key_hint: str | None
    server_default_base_url: str
    server_default_model: str
    server_default_api_key_set: bool
    presets: list[LlmProviderPreset] = Field(default_factory=list)


class LlmSettingsIn(ApiModel):
    use_server_default: bool = False
    provider: str = "custom"
    base_url: str = ""
    model: str = ""
    # 留空表示沿用已保存的 Key；首次配置必须填写
    api_key: str | None = None


class LlmTestOut(ApiModel):
    ok: bool
    message: str
