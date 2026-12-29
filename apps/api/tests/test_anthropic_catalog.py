"""Catalog and saved-routing regressions. No vendor credentials or remote requests."""
from unittest.mock import patch

from fastapi.testclient import TestClient

from personal_ai_os.config import Settings
from personal_ai_os.main import create_app


def test_fresh_anthropic_catalog_and_global_default(tmp_path):
    with patch.dict("os.environ", {"PERSONAL_AI_OS_DATA_DIR": str(tmp_path)}, clear=True):
        with TestClient(create_app(), base_url="http://localhost") as client:
            providers = client.get("/api/providers")
            settings = client.get("/api/settings")
            assert providers.status_code == settings.status_code == 200
            catalog = {item["id"]: item for item in providers.json()["items"]}
            assert catalog["anthropic"] == {
                "id": "anthropic", "configured": False,
                "models": ["claude-sonnet-4-6", "claude-haiku-4-5"],
            }
            assert catalog["openai"]["models"] == ["gpt-5.1", "gpt-4.1-mini"]
            assert (settings.json()["default_provider"], settings.json()["default_model"]) == ("openai", "gpt-5.1")


def test_existing_anthropic_allowlist_and_saved_choice_survive_restart(tmp_path):
    model = "claude-sonnet-4-5-20250929"
    env = {"PERSONAL_AI_OS_DATA_DIR": str(tmp_path), "PERSONAL_AI_OS_ANTHROPIC_MODELS": f"custom-first,{model}"}
    with patch.dict("os.environ", env, clear=True):
        assert Settings.from_env().anthropic_models == ("custom-first", model)
        with TestClient(create_app(), base_url="http://localhost") as client:
            saved = client.patch("/api/settings", json={"default_provider": "anthropic", "default_model": model})
            assert saved.status_code == 200
    with patch.dict("os.environ", {"PERSONAL_AI_OS_DATA_DIR": str(tmp_path)}, clear=True):
        with TestClient(create_app(), base_url="http://localhost") as client:
            saved = client.get("/api/settings").json()
            assert (saved["default_provider"], saved["default_model"]) == ("anthropic", model)
