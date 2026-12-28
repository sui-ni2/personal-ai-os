"""A model route is a tuple: exposing individual successful rows is not enough."""
from contextlib import contextmanager
import sqlite3

import pytest


@pytest.fixture(params=["default", "fallback"])
def route_case(request):
    if request.param == "default":
        return "/api/settings", "patch", "default_model", (
            {"default_provider": "openai", "default_model": "openai-test"},
            {"default_provider": "anthropic", "default_model": "anthropic-test"},
        )
    return "/api/routing", "put", "fallback_model", (
        {"policy": "STRICT_PROVIDER", "fallback_provider": "openai", "fallback_model": "openai-test"},
        {"policy": "ASK_BEFORE_FALLBACK", "fallback_provider": "anthropic", "fallback_model": "anthropic-test"},
    )


def test_failed_save_keeps_whole_previous_route(client, runtime, route_case):
    path, method, key, (previous, new) = route_case
    save = getattr(client, method)
    assert save(path, json=previous).status_code == 200
    with runtime.database.connect() as connection:
        connection.execute(f"""CREATE TRIGGER fail_route_change BEFORE INSERT ON tenant_settings
            WHEN NEW.key = '{key}' BEGIN SELECT RAISE(ABORT, 'synthetic save failure'); END""")
    with pytest.raises(sqlite3.IntegrityError, match="synthetic save failure"):
        save(path, json=new)
    stored = client.get(path).json()
    assert {k: stored[k] for k in previous} == previous
    with runtime.database.connect() as connection:
        connection.execute("DROP TRIGGER fail_route_change")
    assert save(path, json=new).status_code == 200
    stored = client.get(path).json()
    assert {k: stored[k] for k in new} == new


def test_read_is_one_route_even_if_settings_change_mid_request(client, runtime, route_case, monkeypatch):
    path, method, _, (previous, new) = route_case
    assert getattr(client, method)(path, json=previous).status_code == 200
    db = runtime.database
    connect = db.connect
    changed = False

    @contextmanager
    def commit_new_route_after_first_setting_read():
        nonlocal changed
        statements = []
        with connect() as connection:
            connection.set_trace_callback(statements.append)
            yield connection
        if not changed and any("FROM tenant_settings" in stmt for stmt in statements):
            changed = True
            with connect() as writer:
                writer.executemany("UPDATE tenant_settings SET value = ? WHERE tenant_id = ? AND key = ?",
                                   [(v, db.tenant_id, ("routing_policy" if k == "policy" else k))
                                    for k, v in new.items()])

    monkeypatch.setattr(db, "connect", commit_new_route_after_first_setting_read)
    response = client.get(path).json()
    assert changed
    assert {k: response[k] for k in previous} == previous
    response = client.get(path).json()
    assert {k: response[k] for k in new} == new
