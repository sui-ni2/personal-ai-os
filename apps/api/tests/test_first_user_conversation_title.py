"""The first saved user turn names a conversation, not the first saved audio event."""

from __future__ import annotations

import sqlite3

import pytest


def _conversation(client, title="New conversation"):
    response = client.post("/api/conversations", json={
        "provider": "openai", "model": "openai-test", "project_id": "general", "title": title,
    })
    assert response.status_code == 201
    return response.json()["id"]


def _live(client, conversation_id, role, text):
    return client.post(
        f"/api/conversations/{conversation_id}/realtime-transcript",
        json={"role": role, "content": text},
    )


@pytest.mark.parametrize("first_user_entry", ["live", "typed"])
def test_first_user_turn_titles_after_assistant_transcript(client, first_user_entry):
    cid = _conversation(client)
    early = _live(client, cid, "assistant", "Ready to help.")
    assert early.status_code == 201
    assert early.json()["conversation"]["title"] == "New conversation"
    text = "Please plan the handoff."
    if first_user_entry == "live":
        reply = _live(client, cid, "user", text)
        assert reply.status_code == 201
    else:
        reply = client.post("/api/chat/stream", json={
            "conversation_id": cid, "provider": "openai", "model": "openai-test",
            "project_id": "general", "content": text,
        })
        assert "event: done" in reply.text
    assert _live(client, cid, "user", "A later topic.").status_code == 201
    record = client.get(f"/api/conversations/{cid}").json()
    assert record["conversation"]["title"] == "plan the handoff"
    assert [msg["content"] for msg in record["messages"]][:2] == ["Ready to help.", text]


@pytest.mark.parametrize(("title", "first"), [
    ("My chosen title", "A different topic"),
    ("New conversation", "New conversation"),
])
def test_existing_or_literal_first_title_is_preserved(client, title, first):
    cid = _conversation(client, title)
    assert _live(client, cid, "user", first).status_code == 201
    followup = _live(client, cid, "user", "Not a replacement title")
    assert followup.json()["conversation"]["title"] == title


def test_failed_first_transcript_does_not_title_empty_conversation(client, runtime):
    cid = _conversation(client)
    # An ordinary persistence failure must not leave a title for unsaved content.
    with runtime.database.connect() as connection:
        connection.execute("""
            CREATE TRIGGER fail_first_message BEFORE INSERT ON messages
            BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END
        """)
    with pytest.raises(sqlite3.IntegrityError, match="fixture write failure"):
        _live(client, cid, "user", "Not saved")
    record = client.get(f"/api/conversations/{cid}").json()
    assert record["messages"] == []
    assert record["conversation"]["title"] == "New conversation"
