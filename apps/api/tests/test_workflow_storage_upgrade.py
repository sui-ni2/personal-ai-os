from __future__ import annotations

import hashlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from personal_ai_os.main import create_app
from personal_ai_os.project_state import ProjectStateService


ROOT = "/api/projects/general"
RUN = f"{ROOT}/workflows/daily/synthetic"
WORKFLOW = {
    "workflow_id": "daily", "run_key": "synthetic",
    "steps": ["review", "finish"], "source": "test",
}


def _advance(client: TestClient, step: str, version: int):
    return client.post(
        f"{RUN}/advance",
        json={"next_step": step, "expected_version": version, "source": "test", "evidence": {"receipt": step}},
    )


@pytest.fixture
def legacy(runtime_factory, monkeypatch) -> Path:
    runtime = runtime_factory()
    tenant_scope = hashlib.sha256(runtime.settings.tenant_id.encode()).hexdigest()[:16]
    path = runtime.settings.data_dir / "private" / "project-state" / tenant_scope / "general" / "state.sqlite3"
    # Populate the previous shared SQLite layout via the normal application writes.
    with monkeypatch.context() as ctx:
        ctx.setattr(ProjectStateService, "storage_path", lambda self, project_id: path)
        with TestClient(create_app(runtime=runtime)) as client:
            assert client.put(f"{ROOT}/state/records", json={
                "namespace": "task", "key": "fixture", "value": {"marker": 1}, "source": "test",
            }).status_code == 200
            assert client.post(f"{ROOT}/state/experience", json={
                "namespace": "task", "text": "fixture experience", "source": "test",
            }).status_code == 201
            assert client.post(f"{ROOT}/workflows", json=WORKFLOW).status_code == 201
            assert _advance(client, "review", 1).status_code == 200
    return path


@pytest.mark.parametrize("first", ["list", "detail", "advance", "duplicate", "state"])
def test_legacy_project_survives_first_access_and_restart(runtime_factory, legacy: Path, first: str) -> None:
    legacy_hash = hashlib.sha256(legacy.read_bytes()).digest()
    with TestClient(create_app(runtime=runtime_factory())) as client:
        if first == "list":
            assert [w["version"] for w in client.get(f"{ROOT}/workflows").json()["items"]] == [2]
        elif first == "detail":
            assert client.get(RUN).status_code == 200
        elif first == "advance":
            assert _advance(client, "finish", 2).status_code == 200
        elif first == "duplicate":
            assert client.post(f"{ROOT}/workflows", json=WORKFLOW).status_code == 409
        else:
            assert client.get(f"{ROOT}/state").json()["states"][0]["key"] == "fixture"

    with TestClient(create_app(runtime=runtime_factory())) as restarted:
        snapshot = restarted.get(f"{ROOT}/state").json()
        assert [s["value"] for s in snapshot["states"]] == [{"marker": 1}]
        assert [e["text"] for e in snapshot["experiences"]] == ["fixture experience"]
        expected = ["review", "finish"] if first == "advance" else ["review"]
        assert restarted.get(RUN).json()["completed_steps"] == expected
        receipts = restarted.get(f"{RUN}/transitions").json()["items"]
        assert [r["evidence"]["receipt"] for r in receipts] == expected
        assert restarted.get("/api/projects/p5/workflows").json()["items"] == []
    assert hashlib.sha256(legacy.read_bytes()).digest() == legacy_hash


def test_existing_current_workflow_database_is_never_replaced(runtime_factory, legacy: Path) -> None:
    # Model a current DB with independent edits and an older rollback source.
    original = legacy.read_bytes()
    held = legacy.with_suffix(".fixture")
    legacy.rename(held)
    try:
        with TestClient(create_app(runtime=runtime_factory())) as client:
            current = {**WORKFLOW, "run_key": "current-only"}
            assert client.post(f"{ROOT}/workflows", json=current).status_code == 201
    finally:
        held.rename(legacy)

    with TestClient(create_app(runtime=runtime_factory())) as restarted:
        runs = restarted.get(f"{ROOT}/workflows").json()["items"]
        assert [w["run_key"] for w in runs] == ["current-only"]
        assert restarted.get(f"{ROOT}/state").json()["states"] == []
    assert legacy.read_bytes() == original
