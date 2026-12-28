"""Two ordinary windows saving into the same synthetic project and SQLite file."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Barrier, Event

import pytest
from fastapi.testclient import TestClient

from personal_ai_os.project_recovery import ProjectRecoveryService
from personal_ai_os.project_state import ProjectStateService
from personal_ai_os.project_workflow import ProjectWorkflowService

PROJECT = "/api/projects/general"
RUN = f"{PROJECT}/workflows/daily/synthetic-run"
STATE = f"{PROJECT}/state"
WINDOWS = ("window-one", "window-two")


def concurrent_saves(monkeypatch, service, request):
    # Pause each real connection just before its first transaction starts. This
    # makes two normal saves overlap without sleeping or faking any SQL result.
    overlapped = Event()
    barrier = Barrier(2, action=overlapped.set, timeout=5)
    connect = service._connect

    @contextmanager
    def synchronized(self, project_id):
        with connect(self, project_id) as connection:

            def trace(statement):
                if statement.strip().upper().startswith("BEGIN"):
                    connection.set_trace_callback(None)
                    barrier.wait()

            connection.set_trace_callback(trace)
            yield connection

    with monkeypatch.context() as patch:
        patch.setattr(service, "_connect", synchronized)
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(request, WINDOWS))
    assert overlapped.is_set() and not barrier.broken
    return responses


def create_payload(window):
    return {
        "workflow_id": "daily",
        "run_key": "synthetic-run",
        "steps": ["review", "finish"],
        "source": window,
    }


def test_simultaneous_workflow_creation_returns_one_run_and_one_conflict(
    client, monkeypatch
):
    # A real application error should be observed as the HTTP 500 a window sees.
    transport = TestClient(client.app, raise_server_exceptions=False)
    try:
        responses = concurrent_saves(
            monkeypatch,
            ProjectWorkflowService,
            lambda window: transport.post(
                f"{PROJECT}/workflows", json=create_payload(window)
            ),
        )
    finally:
        transport.close()
    assert sorted(response.status_code for response in responses) == [201, 409]
    runs = client.get(f"{PROJECT}/workflows").json()["items"]
    assert len(runs) == 1
    assert runs[0]["source"] == next(
        w for w, r in zip(WINDOWS, responses) if r.status_code == 201
    )


def test_simultaneous_workflow_advance_records_only_winning_receipt(
    client, monkeypatch
):
    assert (
        client.post(f"{PROJECT}/workflows", json=create_payload("setup")).status_code
        == 201
    )
    responses = concurrent_saves(
        monkeypatch,
        ProjectWorkflowService,
        lambda window: client.post(
            f"{RUN}/advance",
            json={
                "next_step": "review",
                "expected_version": 1,
                "source": window,
                "evidence": {"receipt": window},
            },
        ),
    )
    receipts = client.get(f"{RUN}/transitions").json()["items"]
    assert (sorted(r.status_code for r in responses), len(receipts)) == ([200, 409], 1)
    winner = next(w for w, r in zip(WINDOWS, responses) if r.status_code == 200)
    assert (receipts[0]["version"], receipts[0]["evidence"]) == (2, {"receipt": winner})
    latest = client.get(RUN).json()
    assert (latest["source"], latest["next_step"], latest["version"]) == (
        winner,
        "finish",
        2,
    )


@pytest.mark.parametrize("existing", [False, True])
def test_simultaneous_versioned_state_saves_preserve_one_winner(
    client, monkeypatch, existing
):
    def save(window, expected):
        return client.put(
            f"{STATE}/records",
            json={
                "namespace": "notes",
                "key": "draft",
                "value": {"text": window},
                "source": window,
                "expected_version": expected,
            },
        )

    if existing:
        assert save("original", 0).status_code == 200
    responses = concurrent_saves(
        monkeypatch, ProjectStateService, lambda w: save(w, int(existing))
    )
    records = client.get(STATE).json()["states"]
    history = client.get(f"{STATE}/history").json()["items"]
    assert (sorted(r.status_code for r in responses), len(history)) == (
        [200, 409],
        int(existing),
    )
    winner = next(w for w, r in zip(WINDOWS, responses) if r.status_code == 200)
    assert len(records) == 1
    assert (records[0]["version"], records[0]["value"]) == (
        int(existing) + 1,
        {"text": winner},
    )
    if existing:
        assert (history[0]["version"], history[0]["value"]) == (1, {"text": "original"})


def test_simultaneous_unversioned_saves_retain_both_values_in_order(
    client, monkeypatch
):
    def save(window):
        return client.put(
            f"{STATE}/records",
            json={
                "namespace": "notes",
                "key": "draft",
                "value": {"text": window},
                "source": window,
            },
        )

    responses = concurrent_saves(monkeypatch, ProjectStateService, save)
    assert [r.status_code for r in responses] == [200, 200]
    assert sorted(r.json()["version"] for r in responses) == [1, 2]
    latest = client.get(STATE).json()["states"][0]
    history = client.get(f"{STATE}/history").json()["items"]
    assert [h["version"] for h in history] == [1]
    assert {latest["value"]["text"], history[0]["value"]["text"]} == set(WINDOWS)


@pytest.mark.parametrize("actions", [("checkpoint", "checkpoint"), ("close", "close"), ("checkpoint", "close")])
def test_simultaneous_recovery_writes_accept_only_one_action(client, monkeypatch, actions):
    # A window must not report it saved a checkpoint that another just closed.
    recovery = f"{PROJECT}/recovery"
    assert client.put(
        f"{STATE}/records",
        json={"namespace": "notes", "key": "original", "value": {"keep": True}, "source": "setup"},
    ).status_code == 200
    # Initialize continuity storage before the two writes.
    assert client.get(f"{PROJECT}/workflows").status_code == 200
    started = client.post(f"{recovery}/sessions")
    assert started.status_code == 201
    session = started.json()
    session_id, version = session["session_id"], session["recovery_version"]
    window_action = dict(zip(WINDOWS, actions))
    responses = concurrent_saves(
        monkeypatch,
        ProjectRecoveryService,
        lambda window: client.post(
            f"{recovery}/sessions/{session_id}/{window_action[window]}",
            json={"expected_version": version},
        ),
    )
    receipts = [
        item for item in client.get("/api/repository/timeline?project_id=general").json()["items"]
        if item["details"].get("session_id") == session_id
        and item["details"].get("version") == version + 1
    ]
    assert (sorted(r.status_code for r in responses), len(receipts)) == ([200, 409], 1)
    winner = next(action for action, response in zip(actions, responses) if response.status_code == 200)
    assert receipts[0]["event_type"] == {
        "checkpoint": "project_recovery.checkpointed", "close": "project_recovery.session_closed",
    }[winner]
    observed = client.get(recovery).json()
    assert observed["status"] == ("recovery_available" if winner == "checkpoint" else "clean")
    if winner == "checkpoint":
        assert observed["recovery_version"] == version + 1
    assert client.get(STATE).json()["states"][0]["value"] == {"keep": True}
