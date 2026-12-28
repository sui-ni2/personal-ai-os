"""Project ids returned by the Projects API must work in downstream forms."""

import pytest


def create_project(client, name):
    response = client.post("/api/projects", json={
        "name": name, "description": "Synthetic project for a scope round trip.",
    })
    assert response.status_code == 201, response.text
    return response.json()["id"]


def pending_conflict(client):
    def add(value):
        response = client.post("/api/memory", json={
            "type": "preference", "text": f"theme={value}", "source": "fixture",
            "project_id": "general",
        })
        assert response.status_code == 201
        return response.json()

    original, pending = add("light"), add("dark")
    assert original["status"] == "active"
    assert pending["status"] == "conflict_review_required"
    return original["id"], pending["id"]


@pytest.mark.parametrize("length,repeated", [(80, False), (81, False), (120, False), (120, True)])
def test_keep_both_can_select_the_actual_registered_project(client, length, repeated):
    name = "a" * length
    if repeated:
        assert create_project(client, name) == name
    destination = create_project(client, name)
    assert destination == (name + "-2" if repeated else name)
    old, new = pending_conflict(client)
    decision = client.post(f"/api/memory/{new}/resolve", json={
        "action": "keep_both", "scope_project_id": destination,
    })
    assert decision.status_code == 200, decision.text
    by_id = {r["id"]: (r["status"], r["project_id"]) for r in client.get("/api/memory").json()["items"]}
    assert by_id[old] == ("active", "general")
    assert by_id[new] == ("active", destination)


@pytest.mark.parametrize("repeated", [False, True])
def test_budget_round_trip_for_maximum_length_project_names(client, repeated):
    name = "b" * 120
    if repeated:
        assert create_project(client, name) == name
    destination = create_project(client, name)
    saved = client.put("/api/budgets", json={
        "scope_type": "project", "scope_id": destination, "period": "daily", "limit_tokens": 321,
    })
    assert saved.status_code == 200, saved.text
    policy, = client.get("/api/budgets", params={"project_id": destination}).json()["policies"]
    assert (policy["scope_id"], policy["limit_tokens"]) == (destination, 321)
    if repeated:
        assert client.get("/api/budgets", params={"project_id": name}).json()["policies"] == []


def test_only_real_projects_can_be_used_and_invalid_requests_do_not_consume_decisions(client):
    old, new = pending_conflict(client)
    route = f"/api/memory/{new}/resolve"
    unknown, oversized = "c" * 120 + "-999", "c" * 125
    for value, expected in [(unknown, 400), (oversized, 422), ("not a project!", 422)]:
        assert client.post(route, json={"action": "keep_both", "scope_project_id": value}).status_code == expected
    by_id = {r["id"]: r["status"] for r in client.get("/api/memory").json()["items"]}
    assert (by_id[old], by_id[new]) == ("active", "conflict_review_required")
    for scope, value, expected in [("project", unknown, 400), ("project", oversized, 422), ("tenant", unknown, 422)]:
        assert client.put("/api/budgets", json={
            "scope_type": scope, "scope_id": value, "period": "daily", "limit_tokens": 9,
        }).status_code == expected
