from __future__ import annotations

from pathlib import Path

import pytest

from personal_ai_os.db import MigrationSafetyError
from personal_ai_os.studio_v2_db import StudioV2Database, V2_MIGRATIONS
from personal_ai_os.studio_v2_schemas import SharedToolRef
from personal_ai_os.studio_v2_service import StudioNotFoundError, StudioV2Service
from personal_ai_os.studio_v2_tool_policy import evaluate_effective_tool_policy
from test_studio_v2_persistence import _csrf_headers

BASE = "/api/v2/studio"


def bootstrap(client):
    response = client.post(f"{BASE}/bootstrap")
    assert response.status_code == 200, response.text
    return {bot["engine_id"]: bot for bot in response.json()["bots"]}


def test_upgrade_keeps_old_bots_and_restorable_sqlite_snapshot(tmp_path: Path):
    path = tmp_path / "legacy.db"
    db = StudioV2Database(path)
    old_sql = V2_MIGRATIONS[0][1]
    with db.connect() as connection:
        connection.executescript(old_sql)
        connection.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)")
        connection.execute("INSERT INTO schema_migrations VALUES (1, 'legacy')")
        connection.execute("""INSERT INTO v2_bots(id, tenant_id, owner_actor_id, name, name_normalized,
                           engine_id, model_label, role_title, private_prompt, created_at, updated_at)
                           VALUES ('old', ?, ?, 'Legacy', 'legacy', 'gpt', 'Legacy model', 'Existing role', 'old prompt', 'before', 'before')""",
                           (db.tenant_id, db.owner_actor_id))

    def interrupt(version, phase):
        if version == 2 and phase == "before_receipt":
            raise RuntimeError("interrupted upgrade")

    with pytest.raises(MigrationSafetyError):
        StudioV2Database(path, migration_failure_hook=interrupt).migrate()
    with db.connect() as connection:
        assert [row[0] for row in connection.execute("SELECT version FROM schema_migrations")] == [1]
        assert "execution_policy" not in [row[1] for row in connection.execute("PRAGMA table_info(v2_bots)")]
    backup, = tmp_path.glob("legacy.db.backup-before-v2-*")
    with StudioV2Database(backup).connect() as connection:
        assert connection.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert connection.execute("SELECT name FROM v2_bots").fetchone()[0] == "Legacy"
    db.migrate()
    backups = set(tmp_path.glob("legacy.db.backup-before-v2-*"))
    db.migrate()
    assert set(tmp_path.glob("legacy.db.backup-before-v2-*")) == backups
    with db.connect() as connection:
        assert [row[0] for row in connection.execute("SELECT version FROM schema_migrations ORDER BY version")] == [version for version, _ in V2_MIGRATIONS]
    bot = StudioV2Service(db, data_dir=tmp_path).get_bot("old")
    assert (bot.role_title, bot.private_prompt, bot.execution_policy, bot.binding, bot.enabled) == ("Existing role", "old prompt", "ask", None, True)
    assert bot.duties == []


def test_bootstrap_examples_and_collaboration_settings(client):
    bots = bootstrap(client)
    assert len(bots) == 6
    assert len(bootstrap(client)) == 6
    assert [bots[key]["role_title"] for key in ("gpt", "claude", "deepseek")] == ["幕僚长 / 总控", "分析专员", "执行专员"]
    assert all(bots[key]["duties"] and bots[key]["stop_rules"] for key in ("gpt", "claude", "deepseek"))
    current = client.get(f"{BASE}/settings").json()
    assert current["max_auto_turns"] == 6
    assert current["coordinator_bot_id"] == bots["gpt"]["id"]
    assert current["pipeline_bot_ids"] == [bots["claude"]["id"], bots["deepseek"]["id"]]
    payload = {"default_collaboration_mode": "pipeline", "max_auto_turns": 12, "expected_updated_at": current["updated_at"], "pipeline_bot_ids": current["pipeline_bot_ids"][::-1]}
    assert client.patch(f"{BASE}/settings", json=payload).status_code == 200
    assert client.get(f"{BASE}/settings").json()["pipeline_bot_ids"] == payload["pipeline_bot_ids"]
    assert client.patch(f"{BASE}/settings", json=payload).status_code == 409
    assert client.patch(f"{BASE}/settings", json={"max_auto_turns": 13}).status_code == 422


def test_partner_edits_copy_and_archive_preserve_history(client, runtime):
    bots = bootstrap(client)
    chief = bots["gpt"]
    chief_path = f"{BASE}/bots/{chief['id']}"
    prompt = "owner-only configuration test marker"
    patch = {"name": "Coordinator A", "duties": [" review ", "review", " "], "execution_policy": "always", "private_prompt": prompt, "expected_updated_at": chief["updated_at"]}
    updated = client.patch(chief_path, json=patch)
    assert updated.status_code == 200, updated.text
    assert updated.json()["duties"] == ["review"]
    assert client.patch(chief_path, json=patch).status_code == 409
    headers = _csrf_headers(client)
    policy_path = f"{chief_path}/tool-policies"
    assert client.put(policy_path, json={"policies": [{"source": "builtin", "tool_name": "system.echo"}]}, headers=headers).status_code == 200
    copy = client.post(f"{chief_path}/duplicate")
    assert copy.status_code == 201, copy.text
    copied = copy.json()
    assert copied["name"] != "Coordinator A" and copied["execution_policy"] == "ask" and not copied["is_coordinator"]
    assert copied["duties"] == ["review"]
    assert client.get(f"{BASE}/bots/{copied['id']}/tool-policies").json()["policies"] == []
    dm_path = f"{BASE}/conversations/{chief['dm_conversation_id']}"
    assert client.post(f"{dm_path}/messages", json={"text": "Keep this message"}).status_code == 201
    assert client.put(f"{dm_path}/direct-memory", json={"content": "Keep this memory"}).status_code == 200
    assert client.delete(chief_path).status_code == 403
    assert client.delete(chief_path, headers=headers).json()["status"] == "archived"
    assert client.get(chief_path).status_code == 404
    assert client.get(policy_path).status_code == 404
    assert client.get(f"{dm_path}/messages").json()[0]["text"] == "Keep this message"
    assert client.get(f"{dm_path}/direct-memory").json()["content"] == "Keep this memory"
    assert client.get(f"{BASE}/settings").json()["coordinator_bot_id"] is None
    node_path = f"{BASE}/bots/{bots['claude']['id']}"
    assert client.delete(node_path, headers=headers).status_code == 200
    assert client.get(f"{BASE}/settings").json()["pipeline_bot_ids"] == [bots["deepseek"]["id"]]
    assert client.post(f"{BASE}/bots", json={"name": "Coordinator A", "engine_id": "gpt"}).status_code == 201
    assert client.post(f"{BASE}/groups", json={"name": "Archived cannot join", "member_bot_ids": [chief["id"], copied["id"]]}).status_code == 404
    latest = client.get(f"{BASE}/bots").json()
    for bot in latest[:-1]:
        assert client.delete(f"{BASE}/bots/{bot['id']}", headers=headers).status_code == 200
    assert client.delete(f"{BASE}/bots/{latest[-1]['id']}", headers=headers).status_code == 400
    assert len(client.post(f"{BASE}/bootstrap").json()["bots"]) == 1
    raw = runtime.settings.data_dir / "studio_v2.db"
    other = StudioV2Service(StudioV2Database(raw, tenant_id="another-tenant"), data_dir=runtime.settings.data_dir)
    same_tenant = StudioV2Service(StudioV2Database(raw, tenant_id=runtime.database.tenant_id, owner_actor_id="another-owner"), data_dir=runtime.settings.data_dir)
    for isolated in (other, same_tenant):
        assert isolated.list_bots() == []
        with pytest.raises(StudioNotFoundError):
            isolated.get_bot_tool_policies(latest[-1]["id"])
    with other.db.connect() as connection:
        assert all(prompt not in " ".join(row) for row in connection.execute("SELECT summary, metadata_json FROM v2_audit_events"))


def test_bindings_and_routines_validate_without_running(client):
    binding = {"provider_id": "openai", "model_id": "openai-test", "channel_id": "openai"}
    model = {"name": "Model bot", "engine_id": "gpt", "binding": binding}
    assert client.post(f"{BASE}/bots", json={**model, "binding": {**binding, "model_id": "unknown"}}).status_code == 400
    assert client.post(f"{BASE}/bots", json={**model, "binding": {**binding, "channel_id": "https://example.test"}}).status_code == 422
    result = client.post(f"{BASE}/bots", json=model)
    assert result.status_code == 201, result.text
    route = f"{BASE}/bots/{result.json()['id']}"
    routine = {"schedule": "daily 09:00", "timezone": "UTC"}
    assert client.patch(route, json={"routine_spec": routine}).status_code == 400
    assert client.patch(route, json={"trigger_modes": ["routine"], "routine_spec": {**routine, "enabled": True}}).status_code == 422
    updated = client.patch(route, json={"trigger_modes": ["routine"], "routine_spec": routine})
    assert updated.status_code == 200 and updated.json()["routine_spec"]["enabled"] is False
    assert client.patch(route, json={"binding": None, "routine_spec": None}).json()["binding"] is None


def test_shared_directory_is_metadata_only_and_revocation_applies(client, runtime):
    connector = runtime.external_mcp.create({"name": "Test catalog", "transport": "stdio", "command": "test-stdio", "allowed_tools": ["documents.lookup"]})
    catalog = client.get(f"{BASE}/shared-tools").json()
    assert set(catalog["connectors"][0]) == {"id", "name", "transport", "enabled", "connection_status", "allowed_tools"}
    assert {item["tool_name"] for item in catalog["tools"]} == {"system.echo", "documents.lookup"}
    bot = client.post(f"{BASE}/bots", json={"name": "Tool bot", "engine_id": "gpt", "execution_policy": "always", "capabilities": {"connectors": True}}).json()
    route = f"{BASE}/bots/{bot['id']}/tool-policies"
    assert client.get(route).json()["policies"] == []
    headers = _csrf_headers(client)
    internal = {"source": "builtin", "tool_name": "system.echo"}
    external = {"source": "mcp", "connector_id": connector.id, "tool_name": "documents.lookup"}
    assert client.put(route, json={"policies": [external]}).status_code == 403
    assert client.put(route, json={"policies": [{**external, "tool_name": "unlisted"}]}, headers=headers).status_code == 400
    valid = client.put(route, json={"policies": [internal, external]}, headers=headers)
    assert valid.status_code == 200, valid.text
    assert [item["effective_decision"] for item in valid.json()["policies"]] == ["allow", "ask"]
    runtime.external_mcp.update(connector.id, {"enabled": False})
    assert client.get(route).json()["policies"][1]["effective_decision"] == "deny"
    runtime.external_mcp.update(connector.id, {"enabled": True, "allowed_tools": []})
    assert client.get(route).json()["policies"][1]["effective_decision"] == "deny"
    assert client.put(route, json={"policies": []}, headers=headers).json()["policies"] == []


@pytest.mark.parametrize(("tool_change", "policy_change", "expected"), [
    ({}, {"granted": False}, "deny"), ({}, {"bot_enabled": False}, "deny"),
    ({"enabled": False}, {}, "deny"), ({"allowed": False}, {}, "deny"),
    ({}, {"execution_policy": "never"}, "deny"), ({}, {"policy_override": "never"}, "deny"),
    ({}, {"matched_rule": "private_scope_transfer"}, "ask"), ({"effect": "external_write"}, {}, "ask"),
    ({"risk": "high"}, {}, "ask"), ({"effect": "local_write"}, {}, "ask"),
    ({}, {"execution_policy": "ask", "policy_override": "always"}, "ask"),
    ({}, {"policy_override": "ask"}, "ask"), ({}, {}, "allow"),
])
def test_policy_preview_is_fail_closed(tool_change, policy_change, expected):
    tool = SharedToolRef(**(dict(source="builtin", connector_name="Reference", tool_name="system.echo", enabled=True, allowed=True, risk="low", effect="read") | tool_change))
    inputs = dict(granted=True, bot_enabled=True, execution_policy="always") | policy_change
    assert evaluate_effective_tool_policy(tool, **inputs)[0] == expected
