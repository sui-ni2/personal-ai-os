from fastapi.testclient import TestClient

from personal_ai_os.db import Database
from personal_ai_os.governance import GovernanceService


def test_project_control_center_uses_authoritative_project_state(client: TestClient) -> None:
    created = client.put(
        "/api/projects/general/state/records",
        json={
            "namespace": "task",
            "key": "verify-control-center",
            "value": {"summary": "Verify the project control center"},
            "source": "test",
        },
    )
    assert created.status_code == 200
    response = client.get("/api/projects/general/control-center")
    assert response.status_code == 200
    body = response.json()
    assert body["state"]["tasks"][0]["value"]["summary"] == "Verify the project control center"
    assert body["continuity"]["provider_session_copied"] is False
    assert body["recovery"]["status"] == "clean"



def test_repository_and_control_center_filter_outcomes_by_project_and_tenant(client, runtime) -> None:
    artifacts = []
    for project, kind, title in (
        ("general", "file", "Project file"),
        ("general", "note", "Latest outcome"),
        ("p5", "note", "Other project outcome"),
        (None, "note", "Unassigned outcome"),
    ):
        result = client.post("/api/repository/artifacts", json={
            "kind": kind, "locator": "fixture", "title": title, "project_id": project,
        })
        assert result.status_code == 201, result.text
        artifacts.append(result.json()["id"])
    other_tenant = Database(runtime.database.path, tenant_id="synthetic-other-tenant")
    other_tenant.create_artifact({
        "kind": "file", "locator": "fixture", "title": "Other tenant", "project_id": "general",
    })

    all_artifacts = client.get("/api/repository/artifacts").json()["items"]
    assert {item["id"] for item in all_artifacts} == set(artifacts)
    for path, id_key in (("artifacts", "id"), ("timeline", "artifact_id")):
        response = client.get(f"/api/repository/{path}", params={"project_id": "general"})
        assert response.status_code == 200
        assert [item[id_key] for item in response.json()["items"]] == artifacts[1::-1]
    response = client.get("/api/projects/general/control-center")
    assert response.status_code == 200
    panel = response.json()
    assert [item["id"] for item in panel["outcomes_artifacts"]] == artifacts[1::-1]
    assert [item["id"] for item in panel["files"]] == artifacts[:1]


def _new_conversation(client, project="general"):
    route = {"provider": "openai", "model": "openai-test", "project_id": project}
    response = client.post("/api/conversations", json={**route, "title": "Synthetic control check"})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _run(client, conversation, project="general"):
    response = client.post("/api/chat/stream", json={
        "provider": "openai", "model": "openai-test", "project_id": project,
        "conversation_id": conversation, "content": "Synthetic panel check",
    })
    assert response.status_code == 200 and "event: done" in response.text
    items = client.get(f"/api/conversations/{conversation}/executions").json()["items"]
    assert len(items) == 1 and items[0]["status"] == "completed"
    return items[0]


def _last_run(client, project="general"):
    response = client.get(f"/api/projects/{project}/control-center")
    assert response.status_code == 200, response.text
    return response.json()["recent_execution"]


def test_last_project_execution_survives_new_empty_conversation(client):
    first = _new_conversation(client)
    receipt = _run(client, first)
    assert _last_run(client) == receipt
    _new_conversation(client)
    assert _last_run(client) == receipt


def test_last_project_execution_ignores_non_execution_activity(client):
    older_chat = _new_conversation(client)
    first_receipt = _run(client, older_chat)
    latest_receipt = _run(client, _new_conversation(client))
    assert first_receipt["id"] != latest_receipt["id"]
    assert _last_run(client) == latest_receipt
    transcript = client.post(f"/api/conversations/{older_chat}/realtime-transcript",
                             json={"role": "user", "content": "Transcript only"})
    assert transcript.status_code == 201, transcript.text
    assert _last_run(client) == latest_receipt


def test_last_project_execution_excludes_other_projects_and_tenants(client, runtime):
    assert _last_run(client) is None
    receipt = _run(client, _new_conversation(client))
    other = _run(client, _new_conversation(client, "p5"), "p5")
    assert other["id"] != receipt["id"]
    database = Database(runtime.database.path, tenant_id="synthetic-other-tenant")
    database.migrate()
    GovernanceService(database).create_execution_run(
        conversation_id=receipt["conversation_id"], project_id="general",
        provider="fixture", model="fixture",
    )
    assert _last_run(client) == receipt
    assert _last_run(client, "p5") == other
