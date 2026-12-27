import sqlite3

import pytest
from fastapi.testclient import TestClient


def _pair(client):
    def add(text):
        response = client.post("/api/memory", json={
            "type": "preference", "text": text, "source": "test",
            "project_id": "general",
        })
        assert response.status_code == 201
        return response.json()

    old, new = add("theme=light"), add("theme=dark")
    assert old["status"] == "active" and new["status"] == "conflict_review_required"
    return old["id"], new["id"]


def _states(client):
    return {row["id"]: row["status"] for row in client.get("/api/memory").json()["items"]}


@pytest.mark.parametrize("first", ["replace", "merge", "keep_existing"])
def test_stale_second_decision_cannot_undo_first(client: TestClient, first: str) -> None:
    old, new = _pair(client)
    route = f"/api/memory/{new}/resolve"
    assert client.post(route, json={"action": first}).status_code == 200
    expected = ({old: "active", new: "rejected"} if first == "keep_existing"
                else {old: "superseded", new: "active"})
    assert _states(client) == expected
    for stale in ["keep_existing", "replace", "merge", "keep_both"]:
        payload = {"action": stale}
        if stale == "keep_both":
            payload["scope_project_id"] = "general"
        assert client.post(route, json=payload).status_code == 409
        assert _states(client) == expected


def test_activation_failure_keeps_both_predecision_statuses(client: TestClient, runtime) -> None:
    old, new = _pair(client)
    with runtime.database.connect() as conn:
        conn.execute("""CREATE TRIGGER fixture_activation_failure BEFORE UPDATE OF status ON memories
                     WHEN NEW.status = 'active' AND OLD.status = 'conflict_review_required'
                     BEGIN SELECT RAISE(ABORT, 'synthetic activation failure'); END""")
    with pytest.raises(sqlite3.IntegrityError, match="synthetic activation failure"):
        client.post(f"/api/memory/{new}/resolve", json={"action": "replace"})
    assert _states(client) == {old: "active", new: "conflict_review_required"}
    with runtime.database.connect() as conn:
        conn.execute("DROP TRIGGER fixture_activation_failure")
    assert client.post(f"/api/memory/{new}/resolve", json={"action": "replace"}).status_code == 200
    assert _states(client) == {old: "superseded", new: "active"}


def test_scope_collision_and_missing_record_are_nonmutating(client: TestClient) -> None:
    old, new = _pair(client)
    assert client.post(f"/api/memory/{new}/resolve", json={
        "action": "keep_both", "scope_project_id": "general",
    }).status_code == 409
    assert client.post("/api/memory/missing-fixture/resolve", json={"action": "replace"}).status_code == 404
    assert _states(client) == {old: "active", new: "conflict_review_required"}
