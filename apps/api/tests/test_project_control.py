from fastapi.testclient import TestClient

from personal_ai_os.db import Database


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
