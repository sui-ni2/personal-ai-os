from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Barrier, local

import pytest


def _save_pair(client, runtime, monkeypatch, first, second):
    # Both real HTTP saves start their first write together. Before the fix
    # SQLite's implicit BEGIN came *after* each request's conflict lookup;
    # when the lookup is in the write transaction, SQLite serializes it.
    barrier = Barrier(2, timeout=5)
    worker = local()
    arrivals = []
    connect = runtime.database.connect

    def at_transaction_start(statement):
        if statement.strip().upper().startswith("BEGIN") and not getattr(worker, "started", False):
            worker.started = True
            arrivals.append(statement)
            barrier.wait()

    @contextmanager
    def synchronized_connect():
        with connect() as connection:
            connection.set_trace_callback(at_transaction_start)
            yield connection

    def save(fields):
        return client.post("/api/memory", json={"source": "user", "type": "preference", **fields})

    with monkeypatch.context() as patch, ThreadPoolExecutor(max_workers=2) as pool:
        patch.setattr(runtime.database, "connect", synchronized_connect)
        responses = list(pool.map(save, (first, second)))
    # sqlite trace callbacks do not propagate exceptions, so verify the gate.
    assert not barrier.broken and len(arrivals) == 2
    assert [r.status_code for r in responses] == [201, 201]
    return [r.json() for r in responses]


@pytest.mark.parametrize("project_id", [None, "general"])
@pytest.mark.parametrize("second_text", ["timezone=UTC", "timezone=Asia/Shanghai"])
def test_simultaneous_memory_saves_match_sequential_semantics(
    client, runtime, monkeypatch, project_id, second_text
):
    first = {"project_id": project_id, "text": "timezone=UTC"}
    second = {"project_id": project_id, "text": second_text}
    receipts = _save_pair(client, runtime, monkeypatch, first, second)
    rows = client.get("/api/memory").json()["items"]
    active = client.get("/api/memory?status=active").json()["items"]
    assert len(active) == 1
    assert {r["id"] for r in receipts} == {r["id"] for r in rows}
    if first == second:
        assert len(rows) == 1 and receipts[0]["id"] == receipts[1]["id"]
    else:
        assert Counter(r["status"] for r in rows) == {"active": 1, "conflict_review_required": 1}
        pending = next(r for r in rows if r["status"] == "conflict_review_required")
        conflicts = client.get(f"/api/memory/{pending['id']}/conflicts").json()["items"]
        assert [r["id"] for r in conflicts] == [active[0]["id"]]


@pytest.mark.parametrize("first, second", [
    ({"text": "theme=light"}, {"text": "theme=dark", "project_id": "general"}),
    ({"text": "theme=light", "project_id": "general"}, {"text": "theme=dark", "project_id": "workbench-b"}),
    ({"text": "theme=light"}, {"text": "timezone=UTC"}),
    ({"text": "unkeyed note"}, {"text": "unkeyed note"}),
])
def test_simultaneous_independent_saves_stay_independent(client, runtime, monkeypatch, first, second):
    if second.get("project_id") == "workbench-b":
        assert client.post("/api/projects", json={"name": "Workbench B", "description": "Second project"}).status_code == 201
    receipts = _save_pair(client, runtime, monkeypatch, first, second)
    active = client.get("/api/memory?status=active").json()["items"]
    assert len(active) == 2
    assert {r["id"] for r in active} == {r["id"] for r in receipts}
