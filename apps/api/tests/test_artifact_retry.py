from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from personal_ai_os.db import Database


def payload(**extra):
    return {"kind": "note", "locator": "note:synthetic", "title": "Outcome",
            "project_id": "general", "metadata": {"revision": 1}, **extra}


def counts(client):
    return tuple(len(client.get("/api/repository/" + suffix).json()["items"])
                 for suffix in ("artifacts", "timeline"))


def post(client, **extra):
    return client.post("/api/repository/artifacts", json=payload(**extra))


def test_unacknowledged_save_replays_original_receipt(client):
    key = str(uuid4())
    first = post(client, idempotency_key=key)
    replay = post(client, idempotency_key=key)
    assert first.status_code == replay.status_code == 201
    assert counts(client) == (1, 1)
    assert replay.json() == first.json()


def test_same_content_distinct_intents_stay_distinct(client):
    responses = [post(client, idempotency_key=str(uuid4())) for _ in range(2)]
    responses.extend(post(client) for _ in range(2))
    assert all(item.status_code == 201 for item in responses)
    assert len({item.json()["id"] for item in responses}) == 4
    assert counts(client) == (4, 4)


def test_mismatched_retry_never_retargets_or_rewrites(client):
    key = str(uuid4())
    original = post(client, idempotency_key=key).json()
    for altered in ({"project_id": None}, {"title": "Changed"}, {"kind": "file"},
                    {"locator": "elsewhere"}, {"metadata": {"revision": True}}):
        assert post(client, idempotency_key=key, **altered).status_code == 409
    assert post(client, idempotency_key=key).json() == original
    assert counts(client) == (1, 1)


def test_overlapping_retries_are_one_write(client):
    key = str(uuid4())
    def create(_):
        result = post(client, idempotency_key=key)
        assert result.status_code == 201
        return result.json()["id"]
    with ThreadPoolExecutor(max_workers=4) as pool:
        ids = list(pool.map(create, range(8)))
    assert counts(client) == (1, 1)
    assert len(set(ids)) == 1


def test_invalid_retry_identifier_does_not_create(client):
    assert post(client, idempotency_key="not-a-uuid").status_code == 422
    assert counts(client) == (0, 0)

def test_retry_intent_is_scoped_to_tenant_and_actor_and_survives_restart(client, runtime):
    original = runtime.database
    key = str(uuid4())
    def scope(tenant, actor):
        runtime.database = Database(original.path, tenant_id=tenant, actor_id=actor)
        result = post(client, idempotency_key=key)
        assert result.status_code == 201
        return result.json()
    try:
        a = scope("first", "owner")
        b = scope("other", "owner")
        assert counts(client) == (1, 1)
        c = scope("first", "other-actor")
        assert len({x["id"] for x in (a, b, c)}) == 3
        assert scope("first", "owner") == a
        assert counts(client) == (2, 2)
    finally:
        runtime.database = original


def test_explicit_retry_after_core_erase_writes_a_new_receipt(client, runtime):
    key = str(uuid4())
    before = post(client, idempotency_key=key).json()
    runtime.database.erase_core_tenant_data()
    assert counts(client) == (0, 0)
    after = post(client, idempotency_key=key).json()
    assert counts(client) == (1, 1)
    assert before["created_at"] != after["created_at"]
    assert after == post(client, idempotency_key=key).json()
    assert counts(client) == (1, 1)
