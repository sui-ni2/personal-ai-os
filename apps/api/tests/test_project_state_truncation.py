from __future__ import annotations

import json

from personal_ai_os.project_state import (
    MAX_CONTEXT_CHARS,
    MAX_CONTEXT_RECORDS,
    ProjectStateService,
)
from personal_ai_os.runtime import Runtime


def _service(runtime: Runtime) -> ProjectStateService:
    runtime.database.migrate()
    return ProjectStateService(
        runtime.database,
        data_dir=runtime.settings.data_dir,
        tenant_id=runtime.settings.tenant_id,
    )


def _seed_overflow(service: ProjectStateService, project_id: str) -> None:
    for index in range(MAX_CONTEXT_RECORDS + 5):
        service.put_state(
            project_id=project_id,
            namespace="ns",
            key=f"key-{index:03d}",
            value={"i": index},
            source="test",
        )
        service.append_experience(
            project_id=project_id,
            namespace="ns",
            text=f"experience-{index:03d}",
            source="test",
            confidence=1.0,
        )


def test_snapshot_reports_truncation_when_records_exceed_limit(runtime: Runtime) -> None:
    service = _service(runtime)
    _seed_overflow(service, "overflow")

    snapshot = service.snapshot("overflow")

    assert len(snapshot.states) == MAX_CONTEXT_RECORDS
    assert len(snapshot.experiences) == MAX_CONTEXT_RECORDS
    assert snapshot.truncated is True


def test_snapshot_not_truncated_within_limit(runtime: Runtime) -> None:
    service = _service(runtime)
    service.put_state(
        project_id="small",
        namespace="ns",
        key="only",
        value={"i": 0},
        source="test",
    )

    assert service.snapshot("small").truncated is False


def test_context_json_reports_truncation(runtime: Runtime) -> None:
    """context_json feeds the chat prompt, so a bounded block must report that it is bounded."""
    service = _service(runtime)
    _seed_overflow(service, "prompt")

    payload = json.loads(service.context_json("prompt"))

    assert payload["truncated"] is True
    assert len(payload["states"]) == MAX_CONTEXT_RECORDS


def test_oversized_state_does_not_hide_other_records_in_chat(client, runtime, monkeypatch):
    provider = runtime.providers.get("openai")
    blocks = []

    async def capture(messages, model):
        message = next(m for m in messages if m.id == "project-persistent-state")
        blocks.append(message.content.split(" Data: ", 1)[1])
        yield "ok"

    monkeypatch.setattr(provider, "stream", capture)
    for key, value in (("a-long", "x" * 41_000), ("z-next", '复查 "result"\n')):
        response = client.put("/api/projects/general/state/records", json={
            "namespace": "task", "key": key, "value": {"text": value}, "source": "test",
        })
        assert response.status_code == 200
    assert client.post("/api/projects/general/state/experience", json={
        "namespace": "lesson", "text": "check the receipt", "source": "test",
    }).status_code == 201
    response = client.post("/api/chat/stream", json={
        "provider": "openai", "model": "openai-test", "project_id": "general",
        "content": "Continue the task.",
    })
    assert response.status_code == 200
    block, = blocks
    data = json.loads(block)
    assert data["truncated"]
    assert len(block) <= MAX_CONTEXT_CHARS
    assert [(s["key"], s["value"]["text"]) for s in data["states"]] == [
        ("z-next", '复查 "result"\n'),
    ]
    assert [e["text"] for e in data["experiences"]] == ["check the receipt"]
    # Context selection must never edit the source, even the item that didn't fit.
    assert len(client.get("/api/projects/general/state").json()["states"][0]["value"]["text"]) == 41_000


def test_oversized_experience_does_not_displace_smaller_older_experience(runtime):
    service = _service(runtime)
    for value in ("older note", "newer note", "x" * 41_000):
        service.append_experience(project_id="notes", namespace="review", text=value,
                                  source="test", confidence=1)
    payload = json.loads(service.context_json("notes"))
    assert payload["truncated"]
    assert [e["text"] for e in payload["experiences"]] == ["newer note", "older note"]


def test_character_budget_includes_serialized_escapes_and_separators(runtime, monkeypatch):
    service = _service(runtime)
    for key in ("aa", "bb", "cc"):
        service.put_state(project_id="boundary", namespace="task", key=key,
                          value={"text": '"\n\\复'}, source="test")
    all_data = service.snapshot("boundary").as_context()
    expected = dict(all_data, states=all_data["states"][:2], truncated=True)
    boundary = len(json.dumps(expected, ensure_ascii=False))
    for budget, count in ((boundary, 2), (boundary - 1, 1)):
        monkeypatch.setattr("personal_ai_os.project_state.MAX_CONTEXT_CHARS", budget)
        block = service.context_json("boundary")
        assert len(block) <= budget
        assert json.loads(block) == dict(expected, states=all_data["states"][:count])
