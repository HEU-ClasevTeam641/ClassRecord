"""课程分组功能的单元测试（REQ-016 / issue #12）。

运行：cd backend && python -m unittest tests.test_courses -v
仅覆盖课程字段、列表筛选、课程聚合与 PATCH 行为，不触发转写与 LLM。
"""

import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import get_current_user
from app.database import Base, get_db
from app.models import HomeworkTask, Recording, RecordingStatus, User
from app.routers import recordings as recordings_router


class CourseGroupTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autoflush=False, autocommit=False)

        with self.Session() as db:
            user = User(sub="tester", email="t@example.com", name="测试用户")
            db.add(user)
            db.commit()
            db.refresh(user)
            self.user_id = user.id

        app = FastAPI()
        app.include_router(recordings_router.router)

        def override_db():
            db = self.Session()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_db
        app.dependency_overrides[get_current_user] = self._current_user
        self.client = TestClient(app)

    def _current_user(self) -> User:
        with self.Session() as db:
            return db.get(User, self.user_id)

    def _add_recording(self, title: str, course: str = "", record_type: str = "class") -> int:
        with self.Session() as db:
            recording = Recording(
                user_id=self.user_id,
                title=title,
                course=course,
                filename=f"{title}.webm",
                status=RecordingStatus.COMPLETED,
                record_type=record_type,
                transcript_text=f"{title} 的转写文本",
                summary_text=f"{title} 的课堂总结",
            )
            db.add(recording)
            db.commit()
            db.refresh(recording)
            return recording.id

    def test_default_course_is_empty(self) -> None:
        recording_id = self._add_recording("无课程标记的课堂")
        data = self.client.get(f"/api/recordings/{recording_id}").json()
        self.assertEqual(data["course"], "")

    def test_compact_includes_course(self) -> None:
        self._add_recording("高数第一讲", course="高数")
        data = self.client.get("/api/recordings/compact").json()
        self.assertEqual(data[0]["course"], "高数")

    def test_list_filter_by_course(self) -> None:
        math_id = self._add_recording("高数第一讲", course="高数")
        self._add_recording("英语第一讲", course="英语")
        self._add_recording("未分组记录")

        math_ids = {item["id"] for item in self.client.get("/api/recordings/compact?course=高数").json()}
        english_ids = {item["id"] for item in self.client.get("/api/recordings/compact?course=英语").json()}
        ungrouped_ids = {item["id"] for item in self.client.get("/api/recordings/compact?course=").json()}

        self.assertEqual(math_ids, {math_id})
        self.assertEqual(len(english_ids), 1)
        self.assertEqual(len(ungrouped_ids), 1)

    def test_patch_course_and_title(self) -> None:
        recording_id = self._add_recording("旧标题")
        data = self.client.patch(
            f"/api/recordings/{recording_id}",
            json={"course": " 线性代数 "},
        ).json()
        self.assertEqual(data["course"], "线性代数")
        self.assertEqual(data["title"], "旧标题")

        data = self.client.patch(
            f"/api/recordings/{recording_id}",
            json={"title": "新标题", "course": ""},
        ).json()
        self.assertEqual(data["title"], "新标题")
        self.assertEqual(data["course"], "")

        # 不再接受空 payload
        resp = self.client.patch(f"/api/recordings/{recording_id}", json={})
        self.assertEqual(resp.status_code, 400)

    def test_courses_aggregate(self) -> None:
        math_id = self._add_recording("高数第一讲", course="高数")
        self._add_recording("高数第二讲", course="高数")
        self._add_recording("未分组记录")
        with self.Session() as db:
            db.add(
                HomeworkTask(
                    recording_id=math_id,
                    content="课后习题",
                    source_recording_ids_json="[]",
                    sort_order=0,
                    completed=False,
                )
            )
            db.add(
                HomeworkTask(
                    recording_id=math_id,
                    content="已完成任务",
                    source_recording_ids_json="[]",
                    sort_order=1,
                    completed=True,
                )
            )
            db.commit()

        data = {item["course"]: item for item in self.client.get("/api/recordings/courses").json()}
        self.assertEqual(data["高数"]["recording_count"], 2)
        self.assertEqual(data["高数"]["homework_open"], 1)
        self.assertIn("last_recorded_at", data["高数"])
        self.assertEqual(data[""]["recording_count"], 1)
        self.assertEqual(data[""]["homework_open"], 0)

    def test_extract_homework_by_course_validates_minimum(self) -> None:
        self._add_recording("高数第一讲", course="高数")
        resp = self.client.post("/api/recordings/homework", json={"course": "高数"})
        self.assertEqual(resp.status_code, 400)
        self.assertIn("不足 2 条", resp.json()["detail"])

    def test_extract_homework_requires_ids_or_course(self) -> None:
        resp = self.client.post("/api/recordings/homework", json={"recording_ids": []})
        self.assertEqual(resp.status_code, 400)

    def test_extract_homework_by_course_ignores_running_and_untranscribed(self) -> None:
        eligible_a = self._add_recording("高数第一讲", course="高数")
        eligible_b = self._add_recording("高数第二讲", course="高数")
        with self.Session() as db:
            db.get(Recording, eligible_a).status = RecordingStatus.RECORDING
            db.get(Recording, eligible_b).transcript_text = None
            db.commit()

        resp = self.client.post("/api/recordings/homework", json={"course": "高数"})
        self.assertEqual(resp.status_code, 400)


if __name__ == "__main__":
    unittest.main()
