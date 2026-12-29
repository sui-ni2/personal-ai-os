from datetime import datetime, timezone

import pytest


REQUEST = {"provider": "openai", "model": "openai-test", "project_id": "general", "content": "Plan today."}


def add(client, text, valid_from=None, project="general"):
    response = client.post("/api/memory", json={
        "type": "preference", "text": text, "source": "synthetic",
        "project_id": project, "valid_from": valid_from,
    })
    assert response.status_code == 201
    return response.json()["id"]


@pytest.mark.parametrize(("stamp", "expected"), [
    (None, True),
    ("2030-03-01T00:00:00Z", True),
    ("2030-03-01T08:00:00+08:00", True),
    ("2030-02-28T19:00:00-05:00", True),
    ("2030-03-01T00:00:00", True),
    ("2030-03-01T08:00:00.000001+08:00", False),
    ("2030-02-28T19:00:00.000001-05:00", False),
    ("2030-03-01T00:00:00.000001", False),
])
def test_preview_uses_effective_instant(client, monkeypatch, stamp, expected):
    monkeypatch.setattr("personal_ai_os.governance._now", lambda: datetime(2030, 3, 1, tzinfo=timezone.utc))
    memory = add(client, "test preference", stamp)
    ids = client.post("/api/send-scope/preview", json=REQUEST).json()["reviewed_memory_ids"]
    assert (memory in ids) is expected


def test_deferred_memories_do_not_crowd_out_due_global_memory(client):
    due = add(client, "current preference", project=None)
    for index in range(22):
        add(client, f"scheduled preference {index}", "2099-01-01T00:00:00Z")
    assert client.post("/api/send-scope/preview", json=REQUEST).json()["reviewed_memory_ids"] == [due]


def test_chat_uses_only_due_memories_but_preserves_scheduled_records(client, runtime, monkeypatch):
    current = add(client, "currently applicable", "2000-01-01T00:00:00Z")
    future = add(client, "switch later", "2099-01-01T00:00:00Z")
    captured = []

    async def capture(messages, model):
        captured.extend(m.content for m in messages if m.id == "reviewed-memory-context")
        yield "synthetic result"

    monkeypatch.setattr(runtime.providers.get("openai"), "stream", capture)
    response = client.post("/api/chat/stream", json=REQUEST)
    assert response.status_code == 200 and "event: done" in response.text
    assert len(captured) == 1 and "currently applicable" in captured[0]
    assert "switch later" not in captured[0] and future not in response.text
    rows = {m["id"]: m for m in client.get("/api/memory").json()["items"]}
    assert rows[current]["last_used_at"] is not None
    assert rows[future]["status"] == "active" and rows[future]["last_used_at"] is None
    assert client.patch(f"/api/memory/{future}", json={"valid_from": "2000-01-01T00:00:00Z"}).status_code == 200
    assert future in client.post("/api/send-scope/preview", json=REQUEST).json()["reviewed_memory_ids"]


def test_control_context_honors_date_without_changing_review_status_or_project_scope(client):
    due = add(client, "current shared preference", project=None)
    future = add(client, "deferred local preference", "2099-01-01T00:00:00Z")
    other = add(client, "other project preference", project="soccer")
    proposed = client.post("/api/memory", json={
        "type": "preference", "text": "not reviewed", "source": "synthetic", "status": "proposed",
    }).json()["id"]
    response = client.get("/api/projects/general/control-center")
    assert response.status_code == 200
    assert {m["id"] for m in response.json()["reviewed_memory"]} == {due}
    listed = {m["id"]: m for m in client.get("/api/memory").json()["items"]}
    assert set(listed) >= {due, future, other, proposed}
    assert listed[proposed]["status"] == "proposed"


def test_invalid_date_is_rejected_without_rescheduling_existing_record(client):
    memory = add(client, "scheduled preference", "2099-01-01T00:00:00Z")
    assert client.patch(f"/api/memory/{memory}", json={"valid_from": "not a date"}).status_code == 422
    original = next(m for m in client.get("/api/memory").json()["items"] if m["id"] == memory)
    assert original["valid_from"].startswith("2099-01-01")


def test_inflight_send_keeps_request_start_as_date_boundary(client, runtime, monkeypatch):
    class RequestClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2030, 1, 1, tzinfo=timezone.utc)

    monkeypatch.setattr("personal_ai_os.chat.datetime", RequestClock, raising=False)
    # Once the request starts, all later policy clock reads are on the following day.
    monkeypatch.setattr("personal_ai_os.governance._now", lambda: datetime(2030, 1, 2, tzinfo=timezone.utc))
    scheduled = add(client, "tomorrow preference", "2030-01-02T00:00:00Z")
    response = client.post("/api/chat/stream", json=REQUEST)
    assert "event: done" in response.text and scheduled not in response.text
    assert runtime.database.get_memory(scheduled).last_used_at is None
    assert scheduled in client.post("/api/send-scope/preview", json=REQUEST).json()["reviewed_memory_ids"]


def test_invalid_legacy_start_cannot_disable_healthy_chat_context(client, runtime):
    good = add(client, "applicable")
    bad = add(client, "unusable start")
    # HTTP already rejects this input. Simulate a legacy/imported SQLite record.
    with runtime.database.connect() as conn:
        conn.execute("UPDATE memories SET valid_from = ? WHERE id = ?", ("not-a-date", bad))
    assert client.post("/api/send-scope/preview", json=REQUEST).json()["reviewed_memory_ids"] == [good]
    response = client.post("/api/chat/stream", json=REQUEST)
    assert "event: done" in response.text and bad not in response.text
    with runtime.database.connect() as conn:
        row = conn.execute("SELECT valid_from, last_used_at FROM memories WHERE id = ?", (bad,)).fetchone()
    assert tuple(row) == ("not-a-date", None)
