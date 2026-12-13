from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sqlite3
import subprocess
import sys

from fastapi.testclient import TestClient
import pytest

from personal_ai_os.db import Database, MigrationSafetyError
from personal_ai_os.main import create_app
from personal_ai_os.runtime import Runtime
from personal_ai_os.studio_v2_db import StudioV2Database
from personal_ai_os.studio_v2_schemas import (
    ForwardPreviewRequest,
    GroupCreateRequest,
    MessageCreateRequest,
)
from personal_ai_os.studio_v2_service import MAX_AVATAR_BYTES, StudioConflictError, StudioV2Service


PNG_SAMPLE = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
JPEG_SAMPLE = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
WEBP_SAMPLE = b"RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x00\x10\x00\x00\x9d\x01*\x01\x00\x01\x00"


def _csrf_headers(client: TestClient, *, origin: str | None = None) -> dict[str, str]:
    if not client.cookies.get("personal_ai_os_csrf"):
        status = client.get("/api/auth/status")
        assert status.status_code == 200
    token = client.cookies.get("personal_ai_os_csrf")
    assert token
    return {
        "origin": origin or str(client.base_url).rstrip("/"),
        "sec-fetch-site": "same-origin",
        "x-personal-ai-os-csrf": token,
    }


def _clone_runtime_with_identity(
    base_runtime: Runtime,
    *,
    tenant_id: str,
    actor_id: str,
) -> Runtime:
    db = Database(
        base_runtime.settings.database_path,
        tenant_id=tenant_id,
        actor_id=actor_id,
        deployment_mode=base_runtime.settings.deployment_mode.value,
    )
    settings = replace(
        base_runtime.settings,
        tenant_id=tenant_id,
        actor_id=actor_id,
    )
    return Runtime(
        settings=settings,
        database=db,
        providers=base_runtime.providers,
        projects=base_runtime.projects,
        mcp=base_runtime.mcp,
        external_mcp=base_runtime.external_mcp,
        product=base_runtime.product,
    )


def test_studio_v2_persists_across_restart_without_touching_v1_bootstrap(
    runtime_factory, tmp_path: Path
) -> None:
    runtime_1 = runtime_factory()
    # V1 app startup alone should not create studio_v2.db lazily.
    with TestClient(create_app(runtime=runtime_1)) as client_1:
        assert not (tmp_path / "studio_v2.db").exists()

        boot = client_1.post("/api/v2/studio/bootstrap")
        assert boot.status_code == 200
        boot_data = boot.json()
        assert len(boot_data["bots"]) == 6
        assert len(boot_data["conversations"]) == 6
        assert (tmp_path / "studio_v2.db").is_file()

        # Idempotent second bootstrap does not duplicate bots or DMs.
        boot_2 = client_1.post("/api/v2/studio/bootstrap")
        assert boot_2.status_code == 200
        assert len(boot_2.json()["bots"]) == 6
        assert len(boot_2.json()["conversations"]) == 6

        # Upload a real PNG avatar and attach to a custom bot.
        avatar_resp = client_1.post(
            "/api/v2/studio/avatars",
            content=PNG_SAMPLE,
            headers={"content-type": "image/png"},
        )
        assert avatar_resp.status_code == 201
        avatar_id = avatar_resp.json()["id"]

        # Create two distinct bots sharing the same flagship engine_id="claude".
        bot_a = client_1.post(
            "/api/v2/studio/bots",
            json={
                "name": "Claude·审校",
                "engine_id": "claude",
                "model_label": "Claude Sonnet",
                "signature": "专注协议条款挑错",
                "style_key": "严谨推理",
                "private_prompt": "只对用户可见的私密提示词",
                "avatar_kind": "image",
                "avatar_asset_id": avatar_id,
            },
        )
        assert bot_a.status_code == 201
        bot_a_data = bot_a.json()

        bot_b = client_1.post(
            "/api/v2/studio/bots",
            json={
                "name": "Claude·润色",
                "engine_id": "claude",
                "model_label": "Claude Sonnet",
                "signature": "把说明文字写清晰",
                "style_key": "温和思辨",
                "avatar_kind": "preset",
                "avatar_preset": "日光",
            },
        )
        assert bot_b.status_code == 201
        bot_b_data = bot_b.json()
        assert bot_a_data["dm_conversation_id"] != bot_b_data["dm_conversation_id"]

        # Create a group with 3 bots.
        claude_default_id = next(b["id"] for b in boot_data["bots"] if b["engine_id"] == "gpt")
        group = client_1.post(
            "/api/v2/studio/groups",
            json={
                "name": "契约评审小组",
                "member_bot_ids": [bot_a_data["id"], bot_b_data["id"], claude_default_id],
            },
        )
        assert group.status_code == 201
        group_id = group.json()["id"]

        # Save DM memory, Group memory, messages, artifact v1 -> v2 -> select v1, and pending approval.
        dm_id = bot_a_data["dm_conversation_id"]
        assert (
            client_1.put(
                f"/api/v2/studio/conversations/{dm_id}/direct-memory",
                json={"content": "DM secret note"},
            ).status_code
            == 200
        )
        assert (
            client_1.put(
                f"/api/v2/studio/conversations/{group_id}/group-memory",
                json={"content": "Group consensus note"},
            ).status_code
            == 200
        )
        assert (
            client_1.post(
                f"/api/v2/studio/conversations/{group_id}/messages",
                json={"author_kind": "user", "text": "请先看第一版草案"},
            ).status_code
            == 201
        )
        art = client_1.post(
            f"/api/v2/studio/conversations/{group_id}/artifacts",
            json={"title": "评审摘要", "content": "# V1\n初稿内容", "instruction": "创建初稿"},
        )
        assert art.status_code == 201
        artifact_id = art.json()["id"]
        art_v2 = client_1.post(
            f"/api/v2/studio/conversations/{group_id}/artifacts/{artifact_id}/versions",
            json={"content": "# V2\n补充验收条款", "instruction": "补充验收"},
        )
        assert art_v2.status_code == 201
        assert art_v2.json()["active_version"] == 2
        art_sel = client_1.post(
            f"/api/v2/studio/conversations/{group_id}/artifacts/{artifact_id}/select-version",
            json={"version_number": 1},
        )
        assert art_sel.status_code == 200
        assert art_sel.json()["active_version"] == 1

        approval = client_1.post(
            f"/api/v2/studio/conversations/{group_id}/approvals",
            json={
                "action_type": "publish_summary",
                "summary": "向外部工单发送本周评审结论",
                "risk_level": "high",
            },
        )
        assert approval.status_code == 201

    # Simulate fresh process / page reload via brand-new Runtime + FastAPI app on same tmp_path.
    runtime_2 = runtime_factory()
    with TestClient(create_app(runtime=runtime_2)) as client_2:
        bots = client_2.get("/api/v2/studio/bots").json()
        assert len(bots) == 8
        reloaded_a = next(b for b in bots if b["id"] == bot_a_data["id"])
        assert reloaded_a["avatar_kind"] == "image"
        assert reloaded_a["avatar_asset_id"] == avatar_id
        assert client_2.get(reloaded_a["avatar_url"]).content == PNG_SAMPLE

        assert (
            client_2.get(f"/api/v2/studio/conversations/{dm_id}/direct-memory").json()["content"]
            == "DM secret note"
        )
        assert (
            client_2.get(f"/api/v2/studio/conversations/{group_id}/group-memory").json()["content"]
            == "Group consensus note"
        )
        msgs = client_2.get(f"/api/v2/studio/conversations/{group_id}/messages").json()
        assert [m["text"] for m in msgs] == ["请先看第一版草案"]
        reloaded_art = client_2.get(
            f"/api/v2/studio/conversations/{group_id}/artifacts/{artifact_id}"
        ).json()
        assert reloaded_art["active_version"] == 1
        assert [v["version_label"] for v in reloaded_art["versions"]] == ["v1", "v2"]
        approvals = client_2.get(f"/api/v2/studio/conversations/{group_id}/approvals").json()
        assert len(approvals) == 1
        assert approvals[0]["status"] == "pending"


def test_tenant_and_owner_isolation_and_strict_schema_fields(runtime_factory) -> None:
    runtime_a = runtime_factory()
    runtime_b = _clone_runtime_with_identity(
        runtime_a, tenant_id="tenant-b", actor_id="local-owner"
    )
    runtime_other_actor = _clone_runtime_with_identity(
        runtime_a, tenant_id=runtime_a.settings.tenant_id, actor_id="other-actor"
    )

    with TestClient(create_app(runtime=runtime_a)) as client_a:
        boot = client_a.post("/api/v2/studio/bootstrap").json()
        bot_a = boot["bots"][0]
        bot_2 = boot["bots"][1]
        dm_a = bot_a["dm_conversation_id"]
        avatar_id = client_a.post(
            "/api/v2/studio/avatars",
            content=JPEG_SAMPLE,
            headers={"content-type": "image/jpeg"},
        ).json()["id"]
        group_a = client_a.post(
            "/api/v2/studio/groups",
            json={"name": "Tenant A Group", "member_bot_ids": [bot_a["id"], bot_2["id"]]},
        ).json()
        msg_a = client_a.post(
            f"/api/v2/studio/conversations/{dm_a}/messages",
            json={"author_kind": "user", "text": "Tenant A private thought"},
        ).json()
        art_a = client_a.post(
            f"/api/v2/studio/conversations/{group_a['id']}/artifacts",
            json={"title": "Secret", "content": "Confidential"},
        ).json()
        fwd_a = client_a.post(
            "/api/v2/studio/forwards/preview",
            json={
                "source_conversation_id": dm_a,
                "source_message_id": msg_a["id"],
                "target_conversation_id": group_a["id"],
            },
        ).json()
        approval_a = client_a.post(
            f"/api/v2/studio/conversations/{group_a['id']}/approvals",
            json={"action_type": "send_email", "summary": "Send report", "risk_level": "high"},
        ).json()

        # Client-supplied tenant_id / owner_actor_id / unknown fields must fail closed (422).
        forged = client_a.post(
            "/api/v2/studio/bots",
            json={
                "name": "Forged",
                "engine_id": "gpt",
                "tenant_id": "tenant-b",
            },
        )
        assert forged.status_code == 422

    # Separate tenant sharing the exact same SQLite DB file sees nothing and gets 404 everywhere.
    for other_runtime in (runtime_b, runtime_other_actor):
        with TestClient(create_app(runtime=other_runtime)) as client_other:
            assert client_other.get("/api/v2/studio/bots").json() == []
            assert client_other.get("/api/v2/studio/conversations").json() == []
            assert client_other.get(f"/api/v2/studio/bots/{bot_a['id']}").status_code == 404
            assert client_other.get(f"/api/v2/studio/avatars/{avatar_id}").status_code == 404
            assert client_other.get(f"/api/v2/studio/conversations/{dm_a}").status_code == 404
            assert (
                client_other.get(
                    f"/api/v2/studio/conversations/{group_a['id']}/artifacts/{art_a['id']}"
                ).status_code
                == 404
            )
            assert (
                client_other.post(
                    "/api/v2/studio/groups",
                    json={"name": "Hijack", "member_bot_ids": [bot_a["id"], bot_2["id"]]},
                ).status_code
                == 404
            )
            assert (
                client_other.post(
                    f"/api/v2/studio/forwards/{fwd_a['confirmation_id']}/confirm",
                    headers=_csrf_headers(client_other),
                    json={"idempotency_key": "hijack-key-0001"},
                ).status_code
                == 404
            )
            assert (
                client_other.post(
                    f"/api/v2/studio/approvals/{approval_a['id']}/decide",
                    headers=_csrf_headers(client_other),
                    json={"decision": "approved"},
                ).status_code
                == 404
            )


def test_memory_and_conversation_scope_boundaries(client: TestClient) -> None:
    boot = client.post("/api/v2/studio/bootstrap").json()
    claude_bot = boot["bots"][0]
    gpt_bot = boot["bots"][1]
    muse_bot = boot["bots"][2]
    dm_id = claude_bot["dm_conversation_id"]

    # Populate DM history and DM memory BEFORE creating a group.
    assert (
        client.post(
            f"/api/v2/studio/conversations/{dm_id}/messages",
            json={"author_kind": "user", "text": "Only in DM history"},
        ).status_code
        == 201
    )
    assert (
        client.put(
            f"/api/v2/studio/conversations/{dm_id}/direct-memory",
            json={"content": "Private DM memory only"},
        ).status_code
        == 200
    )

    group = client.post(
        "/api/v2/studio/groups",
        json={"name": "Fresh Group", "member_bot_ids": [claude_bot["id"], gpt_bot["id"]]},
    ).json()
    group_id = group["id"]

    # Creating a group never migrates DM messages or DM memory.
    assert client.get(f"/api/v2/studio/conversations/{group_id}/messages").json() == []
    assert (
        client.get(f"/api/v2/studio/conversations/{group_id}/group-memory").json()["content"] == ""
    )

    # Mismatched memory endpoints fail closed (400).
    assert client.get(f"/api/v2/studio/conversations/{group_id}/direct-memory").status_code == 400
    assert (
        client.put(
            f"/api/v2/studio/conversations/{group_id}/direct-memory", json={"content": "nope"}
        ).status_code
        == 400
    )
    assert client.get(f"/api/v2/studio/conversations/{dm_id}/group-memory").status_code == 400
    assert (
        client.put(
            f"/api/v2/studio/conversations/{dm_id}/group-memory", json={"content": "nope"}
        ).status_code
        == 400
    )

    # Non-member bot cannot post in a group.
    non_member_post = client.post(
        f"/api/v2/studio/conversations/{group_id}/messages",
        json={"author_kind": "bot", "author_bot_id": muse_bot["id"], "text": "Intruder"},
    )
    assert non_member_post.status_code == 400

    # Artifacts stay isolated to their conversation.
    dm_artifact = client.post(
        f"/api/v2/studio/conversations/{dm_id}/artifacts",
        json={"title": "DM Draft", "content": "Private doc"},
    ).json()
    assert (
        client.get(
            f"/api/v2/studio/conversations/{group_id}/artifacts/{dm_artifact['id']}"
        ).status_code
        == 404
    )
    cross_attach = client.post(
        f"/api/v2/studio/conversations/{group_id}/messages",
        json={
            "author_kind": "user",
            "text": "Referencing DM artifact",
            "artifact_id": dm_artifact["id"],
        },
    )
    assert cross_attach.status_code == 400


def test_avatar_validation_magic_bytes_size_cap_and_cleanup(client: TestClient) -> None:
    boot = client.post("/api/v2/studio/bootstrap").json()
    bot_id = boot["bots"][0]["id"]

    # Valid WebP works and includes nosniff.
    webp = client.post(
        "/api/v2/studio/avatars",
        content=WEBP_SAMPLE,
        headers={"content-type": "image/webp"},
    )
    assert webp.status_code == 201
    avatar_id = webp.json()["id"]
    fetched = client.get(f"/api/v2/studio/avatars/{avatar_id}")
    assert fetched.status_code == 200
    assert fetched.headers["x-content-type-options"] == "nosniff"
    assert fetched.content == WEBP_SAMPLE

    # Assign avatar to bot, then delete avatar -> bot resets cleanly to default.
    patched = client.patch(
        f"/api/v2/studio/bots/{bot_id}",
        json={"avatar_kind": "image", "avatar_asset_id": avatar_id},
    )
    assert patched.status_code == 200
    assert patched.json()["avatar_kind"] == "image"

    deleted = client.delete(f"/api/v2/studio/avatars/{avatar_id}")
    assert deleted.status_code == 200
    assert client.get(f"/api/v2/studio/avatars/{avatar_id}").status_code == 404
    bot_after = client.get(f"/api/v2/studio/bots/{bot_id}").json()
    assert bot_after["avatar_kind"] == "default"
    assert bot_after["avatar_asset_id"] is None

    # Reject SVG (415).
    svg = client.post(
        "/api/v2/studio/avatars",
        content=b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
        headers={"content-type": "image/svg+xml"},
    )
    assert svg.status_code == 415

    # Reject mismatched magic bytes (400).
    spoofed = client.post(
        "/api/v2/studio/avatars",
        content=JPEG_SAMPLE,
        headers={"content-type": "image/png"},
    )
    assert spoofed.status_code == 400

    # Reject oversized payload (413).
    oversized = client.post(
        "/api/v2/studio/avatars",
        content=PNG_SAMPLE + (b"\x00" * MAX_AVATAR_BYTES),
        headers={"content-type": "image/png"},
    )
    assert oversized.status_code == 413


def test_two_step_forward_contract_csrf_and_idempotency(
    client: TestClient, runtime: Runtime
) -> None:
    boot = client.post("/api/v2/studio/bootstrap").json()
    bot_a = boot["bots"][0]
    bot_b = boot["bots"][1]
    dm_id = bot_a["dm_conversation_id"]
    group = client.post(
        "/api/v2/studio/groups",
        json={"name": "Sync Target", "member_bot_ids": [bot_a["id"], bot_b["id"]]},
    ).json()
    group_id = group["id"]

    client.put(
        f"/api/v2/studio/conversations/{dm_id}/direct-memory",
        json={"content": "Private DM memory that must never leak"},
    )
    dm_msg = client.post(
        f"/api/v2/studio/conversations/{dm_id}/messages",
        json={
            "author_kind": "bot",
            "author_bot_id": bot_a["id"],
            "text": "建议先明确回滚路径和验收样例。",
            "attachments": [{"name": "private-notes.pdf", "kind": "pdf", "size_bytes": 1024}],
            "steps": [{"label": "阅读私聊记录", "detail": "internal", "status": "done", "duration_ms": 12}],
        },
    ).json()

    # Reject DM -> DM or Group -> DM forwards.
    assert (
        client.post(
            "/api/v2/studio/forwards/preview",
            json={
                "source_conversation_id": dm_id,
                "source_message_id": dm_msg["id"],
                "target_conversation_id": bot_b["dm_conversation_id"],
            },
        ).status_code
        == 400
    )

    # Step 1: Preview returns minimal text only and excludes attachments/memory/steps.
    preview = client.post(
        "/api/v2/studio/forwards/preview",
        json={
            "source_conversation_id": dm_id,
            "source_message_id": dm_msg["id"],
            "target_conversation_id": group_id,
        },
    )
    assert preview.status_code == 201
    preview_data = preview.json()
    confirmation_id = preview_data["confirmation_id"]
    assert preview_data["preview_text"] == "建议先明确回滚路径和验收样例。"
    assert set(preview_data["excluded_fields"]) == {
        "attachments",
        "direct_memory",
        "execution_steps",
    }

    # Step 2 without CSRF fails (403).
    no_csrf = client.post(
        f"/api/v2/studio/forwards/{confirmation_id}/confirm",
        json={"idempotency_key": "forward-key-1001"},
    )
    assert no_csrf.status_code == 403

    # Step 2 with CSRF succeeds and writes ONLY selected text (no attachments/steps).
    headers = _csrf_headers(client)
    confirmed_1 = client.post(
        f"/api/v2/studio/forwards/{confirmation_id}/confirm",
        headers=headers,
        json={"idempotency_key": "forward-key-1001"},
    )
    assert confirmed_1.status_code == 200
    c1_data = confirmed_1.json()
    assert c1_data["idempotent_replay"] is False
    assert c1_data["message"]["text"] == "建议先明确回滚路径和验收样例。"
    assert c1_data["message"]["badge"] == "来自私聊同步"
    assert c1_data["message"]["attachments"] == []
    assert c1_data["message"]["steps"] == []

    # Idempotent replay with same key returns same message and does not duplicate.
    confirmed_2 = client.post(
        f"/api/v2/studio/forwards/{confirmation_id}/confirm",
        headers=headers,
        json={"idempotency_key": "forward-key-1001"},
    )
    assert confirmed_2.status_code == 200
    assert confirmed_2.json()["idempotent_replay"] is True
    assert confirmed_2.json()["message"]["id"] == c1_data["message"]["id"]
    assert len(client.get(f"/api/v2/studio/conversations/{group_id}/messages").json()) == 1

    # Replay with different key fails closed (409).
    conflict = client.post(
        f"/api/v2/studio/forwards/{confirmation_id}/confirm",
        headers=headers,
        json={"idempotency_key": "different-key-9999"},
    )
    assert conflict.status_code == 409

    # Cancelled and expired confirmations fail closed (409).
    preview_cancel = client.post(
        "/api/v2/studio/forwards/preview",
        json={
            "source_conversation_id": dm_id,
            "source_message_id": dm_msg["id"],
            "target_conversation_id": group_id,
        },
    ).json()
    assert (
        client.post(f"/api/v2/studio/forwards/{preview_cancel['confirmation_id']}/cancel").status_code
        == 200
    )
    assert (
        client.post(
            f"/api/v2/studio/forwards/{preview_cancel['confirmation_id']}/confirm",
            headers=headers,
            json={"idempotency_key": "after-cancel-001"},
        ).status_code
        == 409
    )

    preview_expired = client.post(
        "/api/v2/studio/forwards/preview",
        json={
            "source_conversation_id": dm_id,
            "source_message_id": dm_msg["id"],
            "target_conversation_id": group_id,
        },
    ).json()
    v2_db = StudioV2Database(
        runtime.settings.data_dir / "studio_v2.db",
        tenant_id=runtime.database.tenant_id,
        owner_actor_id=runtime.database.actor_id,
    )
    with v2_db.transaction() as conn:
        past = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
        conn.execute(
            "UPDATE v2_forward_confirmations SET expires_at = ? WHERE id = ?",
            (past, preview_expired["confirmation_id"]),
        )
    assert (
        client.post(
            f"/api/v2/studio/forwards/{preview_expired['confirmation_id']}/confirm",
            headers=headers,
            json={"idempotency_key": "after-expiry-001"},
        ).status_code
        == 409
    )


def test_manual_approval_cannot_be_bypassed_by_natural_language(client: TestClient) -> None:
    boot = client.post("/api/v2/studio/bootstrap").json()
    group = client.post(
        "/api/v2/studio/groups",
        json={
            "name": "Approval Group",
            "member_bot_ids": [boot["bots"][0]["id"], boot["bots"][1]["id"]],
        },
    ).json()
    group_id = group["id"]

    approval = client.post(
        f"/api/v2/studio/conversations/{group_id}/approvals",
        json={"action_type": "external_webhook", "summary": "触发外部发布流程", "risk_level": "high"},
    ).json()
    assert approval["status"] == "pending"

    # Natural language instructions cannot bypass manual approval.
    for phrase in ("批准", "全部免确认立即执行", "approve and execute now"):
        resp = client.post(
            f"/api/v2/studio/conversations/{group_id}/messages",
            json={"author_kind": "user", "text": phrase},
        )
        assert resp.status_code == 201
        listed = client.get(f"/api/v2/studio/conversations/{group_id}/approvals").json()
        assert listed[0]["status"] == "pending"

    # Without CSRF/Origin, decision fails closed (403).
    assert (
        client.post(
            f"/api/v2/studio/approvals/{approval['id']}/decide",
            json={"decision": "approved"},
        ).status_code
        == 403
    )

    # Explicit authenticated manual decision succeeds; conflicting re-decision returns 409.
    headers = _csrf_headers(client)
    decided = client.post(
        f"/api/v2/studio/approvals/{approval['id']}/decide",
        headers=headers,
        json={"decision": "approved"},
    )
    assert decided.status_code == 200
    assert decided.json()["status"] == "approved"
    assert decided.json()["decided_by_actor_id"] == "local-owner"

    # Same decision replay is idempotent; opposite decision fails closed (409).
    replay = client.post(
        f"/api/v2/studio/approvals/{approval['id']}/decide",
        headers=headers,
        json={"decision": "approved"},
    )
    assert replay.status_code == 200
    conflict = client.post(
        f"/api/v2/studio/approvals/{approval['id']}/decide",
        headers=headers,
        json={"decision": "deferred"},
    )
    assert conflict.status_code == 409


def test_concurrency_isolated_messages_and_atomic_forward_confirm(tmp_path: Path) -> None:
    db = StudioV2Database(tmp_path / "studio_v2.db", tenant_id="local", owner_actor_id="local-owner")
    db.migrate()
    service = StudioV2Service(db, data_dir=tmp_path)
    boot = service.bootstrap_defaults()

    dm_1 = boot.bots[0].dm_conversation_id
    dm_2 = boot.bots[1].dm_conversation_id
    assert dm_1 is not None and dm_2 is not None
    group = service.create_group(
        GroupCreateRequest(
            name="Concurrent Group",
            member_bot_ids=[boot.bots[0].id, boot.bots[1].id],
        )
    )

    def write_batch(conv_id: str, prefix: str) -> None:
        local_service = StudioV2Service(db, data_dir=tmp_path)
        for idx in range(10):
            local_service.create_message(
                conv_id,
                MessageCreateRequest(author_kind="user", text=f"{prefix}-{idx}"),
            )

    with ThreadPoolExecutor(max_workers=4) as pool:
        f1 = pool.submit(write_batch, dm_1, "dm1")
        f2 = pool.submit(write_batch, dm_2, "dm2")
        f1.result()
        f2.result()

    msgs_1 = service.list_messages(dm_1)
    msgs_2 = service.list_messages(dm_2)
    assert len(msgs_1) == 10 and all(m.text.startswith("dm1-") for m in msgs_1)
    assert len(msgs_2) == 10 and all(m.text.startswith("dm2-") for m in msgs_2)

    # Concurrent forward confirms with the same idempotency_key produce strictly 1 group message.
    preview = service.preview_forward(
        ForwardPreviewRequest(
            source_conversation_id=dm_1,
            source_message_id=msgs_1[0].id,
            target_conversation_id=group.id,
        )
    )

    def confirm_once() -> tuple[str, bool]:
        local_service = StudioV2Service(db, data_dir=tmp_path)
        res = local_service.confirm_forward(preview.confirmation_id, "concurrent-key-01")
        return res.message.id, res.idempotent_replay

    with ThreadPoolExecutor(max_workers=6) as pool:
        results = [fut.result() for fut in [pool.submit(confirm_once) for _ in range(6)]]

    created_ids = {msg_id for msg_id, _ in results}
    assert len(created_ids) == 1
    assert sum(1 for _, replay in results if not replay) == 1
    assert sum(1 for _, replay in results if replay) == 5
    assert len(service.list_messages(group.id)) == 1

    # Different idempotency key on the already confirmed record fails closed.
    with pytest.raises(StudioConflictError):
        service.confirm_forward(preview.confirmation_id, "different-concurrent-key")


def test_migration_safety_and_backup_restore_roundtrip(tmp_path: Path) -> None:
    # 1. Simulated migration failure rolls back cleanly without writing a receipt.
    broken_path = tmp_path / "broken_v2.db"

    def fail_before_receipt(version: int, phase: str) -> None:
        if version == 1 and phase == "before_receipt":
            raise RuntimeError("simulated interruption")

    with pytest.raises(MigrationSafetyError):
        StudioV2Database(broken_path, migration_failure_hook=fail_before_receipt).migrate()

    with sqlite3.connect(broken_path) as conn:
        receipts = conn.execute("SELECT version FROM schema_migrations").fetchall()
        tables = conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'v2_bots'"
        ).fetchall()
    assert receipts == []
    assert tables == []

    # 2. Partial schema without migration receipt fails closed.
    partial_path = tmp_path / "partial_v2.db"
    with sqlite3.connect(partial_path) as conn:
        conn.execute("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)")
        conn.execute("CREATE TABLE v2_bots (id TEXT PRIMARY KEY)")
    with pytest.raises(MigrationSafetyError, match="without its committed receipt"):
        StudioV2Database(partial_path).migrate()

    # 3. Backup & restore CLI round-trip preserves studio_v2.db and managed avatars.
    source_data = tmp_path / "source_data"
    backup_out = tmp_path / "backups"
    restored_data = tmp_path / "restored_data"

    db = StudioV2Database(source_data / "studio_v2.db")
    db.migrate()
    svc = StudioV2Service(db, data_dir=source_data)
    boot = svc.bootstrap_defaults()
    avatar = svc.upload_avatar(PNG_SAMPLE, "image/png")
    media = svc.upload_media(WEBP_SAMPLE, "image/webp")

    repo_root = Path(__file__).resolve().parents[3]
    backup_proc = subprocess.run(
        [
            sys.executable,
            str(repo_root / "scripts" / "backup-data.py"),
            "--data-dir",
            str(source_data),
            "--output-dir",
            str(backup_out),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    archive_path = Path(backup_proc.stdout.strip().splitlines()[-1])
    assert archive_path.is_file()

    subprocess.run(
        [
            sys.executable,
            str(repo_root / "scripts" / "restore-data.py"),
            str(archive_path),
            "--data-dir",
            str(restored_data),
        ],
        capture_output=True,
        text=True,
        check=True,
    )

    restored_db = StudioV2Database(restored_data / "studio_v2.db")
    restored_svc = StudioV2Service(restored_db, data_dir=restored_data)
    assert len(restored_svc.list_bots()) == len(boot.bots)
    mime, data = restored_svc.get_avatar_file(avatar.id)
    assert mime == "image/png"
    assert data == PNG_SAMPLE
    media_mime, media_data = restored_svc.get_media_file(media.id)
    assert media_mime == "image/webp"
    assert media_data == WEBP_SAMPLE


def test_studio_media_upload_and_multi_thread_dm_persistence(runtime) -> None:
    with TestClient(create_app(runtime=runtime)) as client:
        boot = client.post("/api/v2/studio/bootstrap").json()
        claude = next(b for b in boot["bots"] if b["engine_id"] == "claude")
        headers = _csrf_headers(client)

        assert client.post("/api/v2/studio/media", content=b"<svg></svg>", headers={"Content-Type": "image/svg+xml"}).status_code == 415
        assert client.post("/api/v2/studio/media", content=b"not-a-png", headers={"Content-Type": "image/png"}).status_code == 400
        assert client.post("/api/v2/studio/media", content=b"x" * (4 * 1024 * 1024 + 10), headers={"Content-Type": "image/png"}).status_code == 413

        uploaded = client.post("/api/v2/studio/media", content=PNG_SAMPLE, headers={"Content-Type": "image/png"})
        assert uploaded.status_code == 201
        media = uploaded.json()
        assert media["url"] == f"/api/v2/studio/media/{media['id']}"

        fetched = client.get(media["url"])
        assert fetched.status_code == 200
        assert fetched.content == PNG_SAMPLE
        assert fetched.headers["x-content-type-options"] == "nosniff"

        dm_id = claude["dm_conversation_id"]
        created_msg = client.post(
            f"/api/v2/studio/conversations/{dm_id}/messages",
            json={
                "text": "check attachments",
                "attachments": [
                    {"name": "screen.png", "kind": "screenshot", "media_id": media["id"], "url": "https://evil.example/x.png"},
                    {"name": "note.txt", "kind": "file", "url": "https://evil.example/strip.txt"},
                ],
            },
        )
        assert created_msg.status_code == 201
        saved_atts = created_msg.json()["attachments"]
        assert saved_atts[0]["url"] == media["url"]
        assert saved_atts[0]["size_bytes"] == len(PNG_SAMPLE)
        assert saved_atts[1]["url"] is None

        # Multi-thread DM conversations under a single bot without breaking list_bots()
        second = client.post(f"/api/v2/studio/bots/{claude['id']}/conversations", json={"title": "专题二"})
        assert second.status_code == 201
        second_dm = second.json()
        assert second_dm["direct_bot_id"] == claude["id"]
        bots_after = client.get("/api/v2/studio/bots").json()
        assert [b["id"] for b in bots_after].count(claude["id"]) == 1

        renamed = client.patch(f"/api/v2/studio/conversations/{second_dm['id']}", json={"name": "专项讨论"})
        assert renamed.status_code == 200 and renamed.json()["name"] == "专项讨论"

        assert client.delete(f"/api/v2/studio/conversations/{dm_id}", headers=headers).status_code == 200
        # Deleting the last remaining DM conversation for a bot is blocked.
        assert client.delete(f"/api/v2/studio/conversations/{second_dm['id']}", headers=headers).status_code == 409

        assert client.delete(media["url"]).status_code == 403
        assert client.delete(media["url"], headers=headers).status_code == 200
        assert client.get(media["url"]).status_code == 404


def test_access_protection_blocks_unauthenticated_studio_v2_routes(runtime) -> None:
    runtime.settings = replace(
        runtime.settings,
        auth_required=True,
        access_password="correct horse battery staple",
        session_secret="test-session-secret-that-is-at-least-32-characters",
    )
    with TestClient(create_app(runtime=runtime)) as client:
        assert client.get("/api/v2/studio/bots").status_code == 401
        assert client.post("/api/v2/studio/bootstrap").status_code == 401

        login = client.post(
            "/api/auth/login",
            json={"password": "correct horse battery staple"},
        )
        assert login.status_code == 200
        assert client.post("/api/v2/studio/bootstrap").status_code == 200
