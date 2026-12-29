import pytest
from fastapi.testclient import TestClient

from personal_ai_os.main import create_app


def _payload(project):
    return {"kind": "note", "title": "Synthetic outcome", "locator": "fixture",
            "metadata": {"tag": "example"}, "project_id": project}


def _entries(client, path):
    response = client.get("/api/repository/" + path)
    assert response.status_code == 200
    return response.json()["items"]


@pytest.mark.parametrize("project", ["general", None])
def test_event_failure_does_not_persist_artifact_or_duplicate_retry(runtime, project):
    # This trigger exists only inside the test's disposable SQLite database.
    with TestClient(create_app(runtime=runtime), raise_server_exceptions=False) as client:
        with runtime.database.connect() as con:
            con.execute("""
                CREATE TRIGGER interrupt_artifact_event BEFORE INSERT ON repository_events
                WHEN NEW.event_type = 'artifact.created' BEGIN
                    SELECT RAISE(ABORT, 'synthetic event write failure');
                END
            """)
        payload = _payload(project)
        failed = client.post("/api/repository/artifacts", json=payload)
        assert failed.status_code == 500
        after_failure = (_entries(client, "artifacts"), _entries(client, "timeline"))

        with runtime.database.connect() as con:
            con.execute("DROP TRIGGER interrupt_artifact_event")
        retried = client.post("/api/repository/artifacts", json=payload)
        assert retried.status_code == 201
        artifact = retried.json()
        artifacts, events = _entries(client, "artifacts"), _entries(client, "timeline")
        assert (after_failure, artifacts) == (([], []), [artifact])
        assert len(events) == 1
        event = events[0]
        assert event["artifact_id"] == artifact["id"]
        assert event["project_id"] == artifact["project_id"] == project
        assert event["event_type"] == "artifact.created"
        assert event["summary"] == "Created artifact: Synthetic outcome"
        assert event["details"] == {"kind": "note"}


def test_standalone_event_still_commits_without_an_artifact(client, runtime):
    event = runtime.database.add_repository_event(
        "synthetic.checked", "Independent event", project_id="general", details={"count": 1},
    )
    assert _entries(client, "timeline") == [event.model_dump(mode="json")]
    assert _entries(client, "artifacts") == []
