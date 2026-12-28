"""The bounded state API is also used to build every project's chat context."""
import json
import sqlite3
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event

import pytest

from personal_ai_os.project_state import MAX_CONTEXT_RECORDS, ProjectStateService


def _seed(service, states, experiences):
    with service._connect("general") as con:
        con.executemany(
            "INSERT INTO current_state VALUES ('task', ?, ?, 'test', 1, 1, 'active', ?, ?)",
            [(f"k{i:04}", json.dumps({"i": i}), str(i), str(i)) for i in range(states)],
        )
        con.executemany(
            "INSERT INTO experiences VALUES (?, 'note', ?, 'test', 1, ?)",
            [(f"e{i:04}", f"note {i}", f"2026-01-01T00:00:00.{i:06}Z") for i in range(experiences)],
        )


@pytest.mark.parametrize("states,experiences", [(0, 0), (80, 80), (81, 0), (0, 81), (240, 320)])
def test_snapshot_bounds_materialized_rows_without_changing_coverage(
    client, runtime, monkeypatch, states, experiences
):
    service = ProjectStateService(runtime.database)
    _seed(service, states, experiences)
    rows = Counter()
    original_connect = ProjectStateService._connect

    @contextmanager
    def count_rows(self, project_id):
        with original_connect(self, project_id) as conn:
            def counted(cursor, values):
                columns = {col[0] for col in cursor.description}
                if "value_json" in columns:
                    rows["states"] += 1
                if "text" in columns:
                    rows["experiences"] += 1
                return sqlite3.Row(cursor, values)
            conn.row_factory = counted
            yield conn

    monkeypatch.setattr(ProjectStateService, "_connect", count_rows)
    response = client.get("/api/projects/general/state")
    assert response.status_code == 200
    data = response.json()
    cap = MAX_CONTEXT_RECORDS
    assert [r["key"] for r in data["states"]] == [f"k{i:04}" for i in range(min(cap, states))]
    assert [r["text"] for r in data["experiences"]] == [
        f"note {i}" for i in range(experiences - 1, max(-1, experiences - cap - 1), -1)
    ]
    assert data["truncated"] is (max(states, experiences) > cap)
    assert max(rows.values(), default=0) <= cap + 1, rows


def test_snapshot_does_not_mix_old_state_and_new_experience(client, runtime, monkeypatch):
    base = "/api/projects/general/state"
    def record(version):
        return client.put(f"{base}/records", json={
            "namespace": "task", "key": "position", "value": {"revision": version}, "source": "test",
        })
    assert record(1).status_code == 200
    service = ProjectStateService(runtime.database)
    with sqlite3.connect(service.storage_path("general")) as connection:
        assert connection.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"

    between, resume = Event(), Event()
    original_connect = ProjectStateService._connect

    @contextmanager
    def pause_second_read(self, project_id):
        with original_connect(self, project_id) as conn:
            def observe(sql):
                if sql.lstrip().upper().startswith("SELECT") and "FROM EXPERIENCES" in sql.upper():
                    between.set()
                    resume.wait(timeout=10)
            conn.set_trace_callback(observe)
            yield conn

    monkeypatch.setattr(ProjectStateService, "_connect", pause_second_read)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(client.get, base)
        try:
            assert between.wait(timeout=10)
            assert record(2).status_code == 200
            assert client.post(f"{base}/experience", json={
                "namespace": "note", "text": "revision 2 committed", "source": "test",
            }).status_code == 201
        finally:
            resume.set()
        response = pending.result(timeout=10)
    assert response.status_code == 200
    snapshot = response.json()
    assert snapshot["states"][0]["value"] == {"revision": 1}
    assert snapshot["experiences"] == []
    latest = client.get(base).json()
    assert latest["states"][0]["value"] == {"revision": 2}
    assert [e["text"] for e in latest["experiences"]] == ["revision 2 committed"]
