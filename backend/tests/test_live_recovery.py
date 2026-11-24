"""运行：cd backend && python -m unittest discover -s tests -v。使用独立临时数据库。"""

import asyncio
import datetime
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import BackgroundTasks, FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from starlette.websockets import WebSocketDisconnect

from app import database, live_pipeline
from app.auth import get_current_user
from app.database import Base, get_db
from app.live_state import active_recordings, finishing_recordings, recover_stale_recordings
from app.models import Recording, RecordingStatus, User
from app.routers import recordings as routes


class LiveRecoveryTests(unittest.TestCase):
    def setUp(self):
        active_recordings.clear()
        finishing_recordings.clear()
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.engine = create_engine(
            f"sqlite:///{self.temp.name}/test.db", connect_args={"check_same_thread": False}
        )
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(bind=self.engine, autoflush=False)
        with self.sessions() as db:
            db.add_all([User(id=1, sub="owner"), User(id=2, sub="other")])
            db.commit()
        for module in (database, live_pipeline, routes):
            self.enterContext(patch.object(module, "SessionLocal", self.sessions))
        self.enterContext(patch.object(routes.settings, "storage_dir", self.temp.name))
        self.enterContext(patch.object(routes, "get_current_user_ws", lambda ws, db: db.get(User, 1)))
        app = FastAPI()
        app.include_router(routes.router)

        def test_db():
            with self.sessions() as db:
                yield db

        def owner():
            with self.sessions() as db:
                return db.get(User, 1)

        app.dependency_overrides[get_db] = test_db
        app.dependency_overrides[get_current_user] = owner
        self.client = self.enterContext(TestClient(app))

    def create_recording(self, **fields):
        values = dict(
            user_id=1, title="课堂", filename="lesson.webm", is_live=True,
            status=RecordingStatus.RECORDING, auto_summary=False,
            transcript_text="已有转写。", is_paused=True,
        )
        values.update(fields)
        with self.sessions() as db:
            rec = Recording(**values)
            db.add(rec)
            db.commit()
            return rec.id

    def read(self, rec_id):
        with self.sessions() as db:
            return db.get(Recording, rec_id)

    def wait_disconnected(self, rec_id):
        deadline = time.monotonic() + 3
        while rec_id in active_recordings and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertNotIn(rec_id, active_recordings)

    def test_pause_disconnect_remains_resumable_without_browser_storage(self):
        rec_id = self.create_recording()
        with self.client.websocket_connect(f"/api/recordings/ws/{rec_id}/stream") as ws:
            ws.send_json({"type": "pause"})
            ws.send_text("")
            self.assertEqual(ws.receive_json(), {"type": "pong"})
            self.assertTrue(self.read(rec_id).is_paused)
            self.assertTrue(self.client.get(f"/api/recordings/{rec_id}").json()["is_connected"])
            ws.close()
            self.wait_disconnected(rec_id)
        item = self.client.get("/api/recordings/compact").json()[0]
        self.assertTrue(item["is_paused"])
        self.assertFalse(item["is_connected"])
        self.assertNotIn("transcript_text", item)
        self.assertEqual(self.read(rec_id).transcript_text, "已有转写。")

    def test_native_pcm_switch_keeps_every_sample_once(self):
        path = Path(self.temp.name) / "lesson.webm"
        session = live_pipeline.LiveSession(1, path)
        self.addCleanup(session.close_file)
        header = live_pipeline.LIVE_PCM_WAV_HEADER
        first = b"\x01\x00" * 2003
        tail = b"\x02\x00" * 701
        second = b"\x03\x00" * 3147
        session.write_chunk(header + first)
        session._ingest_new_audio()
        session.write_chunk(tail)
        session.pause()
        session.resume()
        session.write_chunk(header + second)
        session._ingest_new_audio()
        session._ingest_new_audio()
        self.assertEqual(path.with_suffix(".raw").read_bytes(), first + tail + second)

    def test_paused_half_open_connection_times_out_and_releases_lock(self):
        rec_id = self.create_recording()
        with patch.object(routes, "LIVE_RECEIVE_TIMEOUT_SECONDS", 0.05):
            with self.client.websocket_connect(f"/api/recordings/ws/{rec_id}/stream") as ws:
                ws.send_json({"type": "pause"})
                ws.send_text("")
                self.assertEqual(ws.receive_json(), {"type": "pong"})
                with self.assertRaises(WebSocketDisconnect):
                    ws.receive_json()  # 未收到 disconnect 通知，也应主动关闭。
        self.assertNotIn(rec_id, active_recordings)
        self.assertTrue(self.read(rec_id).is_paused)
        self.assertEqual(self.read(rec_id).status, RecordingStatus.RECORDING)

    def test_resume_seeds_existing_text_and_finishes_once(self):
        rec_id = self.create_recording()
        original = Path(self.temp.name) / "lesson.webm"
        original.write_bytes(b"preserve prior audio")
        with self.client.websocket_connect(f"/api/recordings/ws/{rec_id}/stream") as ws:
            ws.send_text("")
            self.assertEqual(ws.receive_json(), {"type": "pong"})
            self.assertFalse(self.read(rec_id).is_paused)
            ws.send_json({"type": "stt_text", "text": "继续讲课。"})
            ws.send_text("stop")
            self.assertEqual(ws.receive_json(), {"type": "done"})
            self.wait_disconnected(rec_id)
        rec = self.read(rec_id)
        self.assertEqual(rec.status, RecordingStatus.TRANSCRIBED)
        self.assertEqual(rec.transcript_text, "已有转写。继续讲课。 ")
        self.assertEqual(original.read_bytes(), b"preserve prior audio")

    def test_active_connection_blocks_rest_finish_and_second_socket(self):
        rec_id = self.create_recording()
        with self.client.websocket_connect(f"/api/recordings/ws/{rec_id}/stream") as ws:
            ws.send_text("")
            ws.receive_json()
            self.assertEqual(self.client.post(f"/api/recordings/{rec_id}/finish").status_code, 409)
            with self.client.websocket_connect(f"/api/recordings/ws/{rec_id}/stream") as other:
                with self.assertRaises(WebSocketDisconnect) as closed:
                    other.receive_json()
                self.assertEqual(closed.exception.code, 4409)
            self.assertIn(rec_id, active_recordings)
            ws.send_text("stop")
            ws.receive_json()
            self.wait_disconnected(rec_id)

    def test_disconnected_finish_preserves_transcript_and_clears_pause(self):
        rec_id = self.create_recording()
        response = self.client.post(f"/api/recordings/{rec_id}/finish")
        self.assertEqual(response.status_code, 200)
        rec = self.read(rec_id)
        self.assertEqual(rec.status, RecordingStatus.TRANSCRIBED)
        self.assertFalse(rec.is_paused)
        self.assertEqual(rec.transcript_text, "已有转写。")
        self.assertNotIn(rec_id, finishing_recordings)

    def test_duplicate_finish_is_rejected_before_background_task_runs(self):
        rec_id = self.create_recording()
        tasks = BackgroundTasks()
        with self.sessions() as db:
            user = db.get(User, 1)
            asyncio.run(routes.finish_recording(rec_id, tasks, user, db))
            with self.assertRaises(HTTPException) as error:
                asyncio.run(routes.finish_recording(rec_id, BackgroundTasks(), user, db))
            self.assertEqual(error.exception.status_code, 409)
        asyncio.run(tasks())
        self.assertNotIn(rec_id, finishing_recordings)

    def test_other_user_cannot_finish_recording(self):
        rec_id = self.create_recording(user_id=2)
        self.assertEqual(self.client.post(f"/api/recordings/{rec_id}/finish").status_code, 404)
        self.assertEqual(self.read(rec_id).status, RecordingStatus.RECORDING)

    def test_finished_recording_rejects_socket(self):
        rec_id = self.create_recording(status=RecordingStatus.TRANSCRIBED, is_paused=False)
        with self.client.websocket_connect(f"/api/recordings/ws/{rec_id}/stream") as ws:
            with self.assertRaises(WebSocketDisconnect) as closed:
                ws.receive_json()
            self.assertEqual(closed.exception.code, 4400)
        self.assertNotIn(rec_id, active_recordings)

    def test_session_initialization_error_releases_lock(self):
        rec_id = self.create_recording()
        with patch.object(routes, "LiveSession", side_effect=OSError("test disk failure")):
            with self.assertRaises(OSError):
                with self.client.websocket_connect(f"/api/recordings/ws/{rec_id}/stream") as ws:
                    ws.receive_json()
        self.assertNotIn(rec_id, active_recordings)

    def test_sweeper_preserves_active_silent_and_paused_sessions(self):
        old = datetime.datetime.utcnow() - datetime.timedelta(days=1)
        stale = self.create_recording(is_paused=False, updated_at=old)
        active = self.create_recording(is_paused=False, updated_at=old)
        finishing = self.create_recording(is_paused=False, updated_at=old)
        paused = self.create_recording(updated_at=old)
        recent = self.create_recording(is_paused=False)
        active_recordings.add(active)
        finishing_recordings.add(finishing)
        recover_stale_recordings()
        self.assertTrue(self.read(stale).is_paused)
        self.assertFalse(self.read(active).is_paused)
        self.assertFalse(self.read(finishing).is_paused)
        self.assertTrue(self.read(paused).is_paused)
        self.assertFalse(self.read(recent).is_paused)
        self.assertEqual(self.read(stale).transcript_text, "已有转写。")

    def test_startup_recovers_recent_orphan_and_is_idempotent(self):
        rec_id = self.create_recording(is_paused=False)
        recover_stale_recordings(startup=True)
        first_update = self.read(rec_id).updated_at
        recover_stale_recordings(startup=True)
        self.assertTrue(self.read(rec_id).is_paused)
        self.assertEqual(self.read(rec_id).updated_at, first_update)


if __name__ == "__main__":
    unittest.main()
