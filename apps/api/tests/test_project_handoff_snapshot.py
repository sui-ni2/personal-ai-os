from __future__ import annotations

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
from threading import Event

from fastapi.testclient import TestClient
import pytest

from personal_ai_os.project_state import ProjectStateService
from personal_ai_os.runtime import Runtime


def _project_path(runtime: Runtime) -> Path:
    return ProjectStateService(
        runtime.database, data_dir=runtime.settings.data_dir, tenant_id=runtime.settings.tenant_id
    ).storage_path("general")


def _watch_project_reads(monkeypatch, path, connection_type):
    original = sqlite3.connect

    def connect(database, *args, **kwargs):
        if database == path:
            kwargs["factory"] = connection_type
        return original(database, *args, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", connect)


@pytest.mark.parametrize("mode", ["compact", "full"])
def test_handoff_returns_one_committed_instant(
    client: TestClient, runtime: Runtime, monkeypatch, mode: str
) -> None:
    base = "/api/projects/general"
    record = {"namespace": "task", "key": "phase", "source": "test"}
    assert client.put(base + "/state/records", json={
        **record, "value": {"phase": "draft"}, "expected_version": 0
    }).status_code == 200
    assert client.post(base + "/workflows", json={
        "workflow_id": "release", "run_key": "run", "steps": ["review"], "source": "test"
    }).status_code == 201
    path = _project_path(runtime)
    with closing(sqlite3.connect(path)) as conn:
        assert conn.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"

    reached, resume = Event(), Event()

    class Hook(sqlite3.Connection):
        def execute(self, sql, *args, **kwargs):
            if sql.lstrip().upper().startswith("SELECT") and "FROM experiences" in sql and not reached.is_set():
                reached.set()
                assert resume.wait(10), "writer did not finish"
            return super().execute(sql, *args, **kwargs)

    _watch_project_reads(monkeypatch, path, Hook)
    with ThreadPoolExecutor(max_workers=1) as pool:
        handoff = pool.submit(client.get, base + "/handoff", params={"mode": mode})
        try:
            assert reached.wait(10), "handoff did not reach experience read"
            assert client.put(base + "/state/records", json={
                **record, "value": {"phase": "approved"}, "expected_version": 1
            }).status_code == 200
            assert client.post(base + "/state/experience", json={
                "namespace": "test", "text": "Approved before review finished.", "source": "test"
            }).status_code == 201
            assert client.post(base + "/workflows/release/run/advance", json={
                "next_step": "review", "expected_version": 1, "evidence": {}, "source": "test"
            }).status_code == 200
        finally:
            resume.set()
        response = handoff.result(timeout=10)
    assert response.status_code == 200

    def observed(payload):
        return (payload["states"][0]["value"]["phase"], len(payload["experiences"]),
                payload["workflows"][0]["status"], payload["counts"]["experiences"],
                payload["resume"]["recorded_workflows"]["completed"])

    # The handoff had already read the old state before any writer ran.
    assert observed(response.json()) == ("draft", 0, "active", 0, 0)
    later = client.get(base + "/handoff", params={"mode": mode})
    assert observed(later.json()) == ("approved", 1, "completed", 1, 1)


@pytest.mark.parametrize(("mode", "bounds"), [
    ("compact", (20, 20, 10)),
    ("full", (200, 200, 100)),
])
def test_handoff_only_materializes_included_payloads(
    client: TestClient, runtime: Runtime, monkeypatch, mode: str, bounds
) -> None:
    route = "/api/projects/general/handoff"
    assert client.get(route).status_code == 200
    path = _project_path(runtime)
    total = 205
    with closing(sqlite3.connect(path)) as conn, conn:
        for i in range(total):
            ident = f"{i:04d}"
            conn.execute("INSERT INTO current_state VALUES ('test', ?, '{}', 'test', 1, 1, 'active', ?, ?)",
                         (ident, ident, ident))
            conn.execute("INSERT INTO experiences VALUES (?, 'test', ?, 'test', 1, ?)", (ident, ident, ident))
            conn.execute("INSERT INTO workflows VALUES ('test', ?, ?, ?, ?, ?, 'test', ?, ?)",
                         (ident, '["review"]', -1 if i % 2 else 0, 1 if i % 2 else 2,
                          "active" if i % 2 else "completed", ident, ident))

    delivered = Counter()

    class CountPayloadRows(sqlite3.Connection):
        def execute(self, sql, *args, **kwargs):
            cursor = super().execute(sql, *args, **kwargs)
            columns = {c[0] for c in cursor.description or ()}
            for table, payload in (("states", "value_json"), ("experiences", "text"), ("workflows", "steps_json")):
                if payload in columns:
                    factory = cursor.row_factory

                    def count(c, row, *, table=table, factory=factory):
                        delivered[table] += 1
                        return factory(c, row) if factory is not None else row

                    cursor.row_factory = count
            return cursor

    _watch_project_reads(monkeypatch, path, CountPayloadRows)
    response = client.get(route, params={"mode": mode})
    assert response.status_code == 200
    data = response.json()
    expected = dict(zip(("states", "experiences", "workflows"), bounds))
    assert data["counts"] == {key: total for key in expected}
    assert data["truncated"] and data["resume"]["coverage"] == "partial"
    assert data["resume"]["recorded_workflows"] == {"active": 102, "completed": 103, "other": 0}
    assert {key: len(data[key]) for key in expected} == expected
    assert data["states"][0]["key"] == "0000"
    assert data["experiences"][0]["text"] == data["workflows"][0]["run_key"] == "0204"
    assert dict(delivered) == expected
