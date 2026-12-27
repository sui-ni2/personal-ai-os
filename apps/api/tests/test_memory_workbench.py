import pytest
from fastapi.testclient import TestClient


def _memory(client: TestClient, text: str, *, project_id: str | None = "general") -> dict[str, object]:
    response = client.post(
        "/api/memory",
        json={
            "type": "preference",
            "text": text,
            "source": "workbench-test",
            "confidence": 1,
            "project_id": project_id,
            "provenance": {"kind": "user_review"},
            "source_reference": "manual entry",
        },
    )
    assert response.status_code == 201
    return response.json()


def test_memory_workbench_requires_review_and_resolves_conflicts_explicitly(client: TestClient) -> None:
    existing = _memory(client, "timezone=UTC")
    proposed = _memory(client, "timezone=Asia/Shanghai")
    assert proposed["status"] == "conflict_review_required"
    assert proposed["provenance"] == {"kind": "user_review"}
    conflicts = client.get(f"/api/memory/{proposed['id']}/conflicts")
    assert conflicts.status_code == 200
    assert [item["id"] for item in conflicts.json()["items"]] == [existing["id"]]

    direct_activation = client.patch(f"/api/memory/{proposed['id']}", json={"status": "active"})
    assert direct_activation.status_code == 200
    assert direct_activation.json()["status"] == "conflict_review_required"

    resolved = client.post(f"/api/memory/{proposed['id']}/resolve", json={"action": "replace"})
    assert resolved.status_code == 200
    assert resolved.json()["status"] == "active"
    prior = client.get("/api/memory").json()["items"]
    assert next(item for item in prior if item["id"] == existing["id"])["status"] == "superseded"


def test_memory_workbench_can_reject_or_keep_both_with_explicit_scope(client: TestClient) -> None:
    global_memory = _memory(client, "editor=vim", project_id=None)
    rejected = _memory(client, "editor=emacs", project_id=None)
    assert rejected["status"] == "conflict_review_required"
    keep = client.post(f"/api/memory/{rejected['id']}/resolve", json={"action": "keep_existing"})
    assert keep.status_code == 200
    assert keep.json()["status"] == "rejected"

    scoped = _memory(client, "editor=emacs", project_id=None)
    both = client.post(
        f"/api/memory/{scoped['id']}/resolve",
        json={"action": "keep_both", "scope_project_id": "general"},
    )
    assert both.status_code == 200
    assert both.json()["status"] == "active"
    assert both.json()["project_id"] == "general"
    items = client.get("/api/memory").json()["items"]
    assert next(item for item in items if item["id"] == global_memory["id"])["status"] == "active"


def test_identical_memory_creation_is_idempotent(client: TestClient) -> None:
    first = _memory(client, "timezone=UTC")
    duplicate = _memory(client, "timezone=UTC")

    assert duplicate["id"] == first["id"]
    active = client.get("/api/memory?status=active").json()["items"]
    matches = [
        item
        for item in active
        if item["type"] == "preference"
        and item["project_id"] == "general"
        and item["text"] == "timezone=UTC"
    ]
    assert [item["id"] for item in matches] == [first["id"]]


def test_memory_provenance_patch_round_trips_without_changing_other_memories(client: TestClient) -> None:
    target = _memory(client, "editor=vim")
    other = _memory(client, "timezone=UTC")
    evidence = {"kind": "纠正来源", "document": {"pages": [3, 5], "verified": True}}

    result = client.patch(
        f"/api/memory/{target['id']}",
        json={"provenance": evidence, "source_reference": "fixture:source-page-3"},
    )
    assert result.status_code == 200
    assert result.json()["provenance"] == evidence
    assert result.json()["source_reference"] == "fixture:source-page-3"

    # Omission of the field on a subsequent lifecycle edit must not erase it.
    assert client.patch(f"/api/memory/{target['id']}", json={"confidence": 0.8}).status_code == 200
    items = {item["id"]: item for item in client.get("/api/memory").json()["items"]}
    assert items[target["id"]]["provenance"] == evidence
    assert items[other["id"]]["provenance"] == other["provenance"]


@pytest.mark.parametrize("clear", [{}, None], ids=["empty-object", "explicit-null"])
def test_memory_provenance_can_be_cleared_without_making_record_unreadable(
    client: TestClient, clear: dict[str, object] | None
) -> None:
    target = _memory(client, "editor=vim")
    result = client.patch(f"/api/memory/{target['id']}", json={"provenance": clear})
    assert result.status_code == 200
    assert result.json()["provenance"] == {}
    assert client.get("/api/memory").json()["items"][0]["provenance"] == {}
