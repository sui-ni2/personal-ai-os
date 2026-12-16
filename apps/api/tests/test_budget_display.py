from datetime import datetime

import pytest

from personal_ai_os import governance


@pytest.mark.parametrize(("period", "at", "end"), [
    ("daily", "2026-12-31T23:59:59", "2027-01-01"),
    ("weekly", "2026-12-13T23:59:59", "2026-12-14"),
    ("weekly", "2026-12-14T00:00:00", "2026-12-21"),
    ("monthly", "2024-02-15T12:00:00", "2024-03-01"),
    ("monthly", "2026-12-29T23:59:59", "2027-01-01"),
])
def test_budget_period_end_is_server_utc(client, monkeypatch, period, at, end):
    instant = datetime.fromisoformat(at + "+00:00")
    monkeypatch.setattr(governance, "_now", lambda: instant)
    saved = client.put("/api/budgets", json={
        "scope_type": "project", "scope_id": "general", "period": period, "limit_tokens": 100,
    })
    assert saved.status_code == 200
    policy = client.get("/api/budgets?project_id=general").json()["policies"][0]
    assert policy["period_ends_at"] == end + "T00:00:00+00:00"


def test_period_rollover_keeps_unexpired_reservations(client, runtime, monkeypatch):
    instant = datetime.fromisoformat("2026-12-31T23:58:00+00:00")
    monkeypatch.setattr(governance, "_now", lambda: instant)
    service = governance.GovernanceService(runtime.database)
    service.set_budget_policy({
        "scope_type": "project", "scope_id": "general", "period": "daily",
        "limit_tokens": 100, "warn_percent": 80, "hard_limit": True,
    })
    service.record_usage(
        conversation_id="example", project_id="general", provider="fixture", model="mock",
        input_tokens=30, output_tokens=10, status="ok", latency_ms=10,
    )
    service.reserve_budget("general", tokens=45, reason="example")

    def read():
        return client.get("/api/budgets?project_id=general").json()["policies"][0]

    before = read()
    assert (before["projected_tokens"], before["warn"]) == (85, True)
    instant = datetime.fromisoformat("2027-01-01T00:00:00+00:00")
    after = read()
    assert after["period_ends_at"] == "2027-01-02T00:00:00+00:00"
    assert (after["used_tokens"], after["reserved_tokens"], after["warn"]) == (0, 45, False)
    instant = datetime.fromisoformat("2027-01-01T00:13:00+00:00")
    assert read()["reserved_tokens"] == 0
