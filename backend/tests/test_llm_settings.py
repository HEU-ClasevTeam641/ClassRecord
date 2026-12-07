"""每用户大模型配置的单元测试。

运行：cd backend && python -m unittest tests.test_llm_settings -v
仅依赖 CPU 侧最小依赖（fastapi/sqlalchemy/pydantic-settings/httpx/cryptography），
不加载 Whisper/SenseVoice，因此可在无 GPU 的开发机上执行。
"""

import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import get_current_user
from app.database import Base, get_db
from app.models import LlmConfig, User
from app.routers import settings as settings_router
from app.services import llm_config as cfg


class LlmSettingsTests(unittest.TestCase):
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
        app.include_router(settings_router.router)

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

    def _save(self, **overrides) -> dict:
        payload = {
            "use_server_default": False,
            "provider": "deepseek",
            "base_url": "https://api.deepseek.com/v1",
            "model": "deepseek-chat",
            "api_key": "sk-abcdefgh1234",
        }
        payload.update(overrides)
        return payload

    def _stored(self) -> LlmConfig | None:
        with self.Session() as db:
            return db.query(LlmConfig).filter(LlmConfig.user_id == self.user_id).one_or_none()

    def test_encrypt_and_mask_roundtrip(self) -> None:
        token = cfg.encrypt_api_key("sk-abcdefgh1234")
        self.assertNotIn("sk-abcdefgh1234", token)
        self.assertEqual(cfg.decrypt_api_key(token), "sk-abcdefgh1234")
        self.assertEqual(cfg.mask_api_key("sk-abcdefgh1234"), "sk-a****1234")
        self.assertEqual(cfg.mask_api_key("short"), "****")

    def test_default_falls_back_to_server(self) -> None:
        resp = self.client.get("/api/settings/llm")
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["using_server_default"])
        self.assertFalse(body["api_key_set"])
        self.assertEqual(len(body["presets"]), len(cfg.PROVIDER_PRESETS))
        self.assertNotIn("api_key", body)

    def test_save_encrypts_and_never_returns_plaintext(self) -> None:
        resp = self.client.put("/api/settings/llm", json=self._save())
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertFalse(body["using_server_default"])
        self.assertTrue(body["api_key_set"])
        self.assertEqual(body["api_key_hint"], "sk-a****1234")
        self.assertEqual(body["model"], "deepseek-chat")
        self.assertNotIn("sk-abcdefgh1234", resp.text)

        row = self._stored()
        self.assertIsNotNone(row)
        assert row is not None
        self.assertNotEqual(row.api_key_encrypted, "sk-abcdefgh1234")
        self.assertEqual(cfg.decrypt_api_key(row.api_key_encrypted or ""), "sk-abcdefgh1234")

    def test_blank_key_keeps_existing_secret(self) -> None:
        self.client.put("/api/settings/llm", json=self._save())
        resp = self.client.put(
            "/api/settings/llm",
            json=self._save(model="deepseek-reasoner", api_key=None),
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["model"], "deepseek-reasoner")
        self.assertTrue(resp.json()["api_key_set"])
        row = self._stored()
        assert row is not None
        self.assertEqual(cfg.decrypt_api_key(row.api_key_encrypted or ""), "sk-abcdefgh1234")

    def test_first_save_requires_api_key(self) -> None:
        resp = self.client.put("/api/settings/llm", json=self._save(api_key=""))
        self.assertEqual(resp.status_code, 400)
        self.assertIn("API Key", resp.json()["detail"])
        self.assertIsNone(self._stored())

    def test_reset_returns_to_server_default(self) -> None:
        self.client.put("/api/settings/llm", json=self._save())
        resp = self.client.delete("/api/settings/llm")
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.json()["using_server_default"])
        self.assertIsNone(self._stored())

    def test_resolve_uses_user_then_server(self) -> None:
        self.client.put("/api/settings/llm", json=self._save())
        with self.Session() as db:
            resolved = cfg.resolve_llm_config(db, self.user_id)
        self.assertEqual(resolved.source, "user")
        self.assertEqual(resolved.api_key, "sk-abcdefgh1234")
        self.assertEqual(resolved.model, "deepseek-chat")

        self.client.delete("/api/settings/llm")
        with self.Session() as db:
            resolved = cfg.resolve_llm_config(db, self.user_id)
        self.assertEqual(resolved.source, "server")

    def test_test_endpoint_reports_success_and_failure(self) -> None:
        with patch.object(settings_router, "test_llm_connection", new=AsyncMock(return_value="连接成功")):
            resp = self.client.post("/api/settings/llm/test", json=self._save())
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.json()["ok"])

        with patch.object(
            settings_router,
            "test_llm_connection",
            new=AsyncMock(side_effect=RuntimeError("鉴权失败")),
        ):
            resp = self.client.post("/api/settings/llm/test", json=self._save())
        self.assertEqual(resp.status_code, 200)
        self.assertFalse(resp.json()["ok"])
        self.assertIn("鉴权失败", resp.json()["message"])


if __name__ == "__main__":
    unittest.main()