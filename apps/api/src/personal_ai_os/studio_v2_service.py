from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from personal_ai_os_core.events import _sanitize_audit_value

from .studio_v2_db import StudioV2Database
from .studio_v2_schemas import (
    ApprovalCreateRequest,
    ApprovalDecideRequest,
    ApprovalResponse,
    ArtifactCreateRequest,
    ArtifactResponse,
    ArtifactReviseRequest,
    ArtifactSelectVersionRequest,
    ArtifactVersionResponse,
    AttachmentMeta,
    AvatarUploadResponse,
    BotConfigFields,
    BotCreateRequest,
    BotToolPoliciesResponse,
    BotToolPoliciesUpdateRequest,
    BotToolPolicyItem,
    BotResponse,
    BotUpdateRequest,
    ConversationResponse,
    ConversationUpdateRequest,
    DirectConversationCreateRequest,
    ForwardConfirmResponse,
    ForwardPreviewRequest,
    ForwardPreviewResponse,
    GroupCreateRequest,
    GroupMembersUpdateRequest,
    MediaUploadResponse,
    MemoryResponse,
    MemoryUpdateRequest,
    MessageCreateRequest,
    MessageResponse,
    PublicStepItem,
    StudioBootstrapResponse,
    SharedToolsCatalogResponse,
    StudioSettingsResponse,
    StudioSettingsUpdateRequest,
)
from .studio_v2_tool_policy import build_shared_tools_catalog, evaluate_effective_tool_policy

if TYPE_CHECKING:
    from .runtime import Runtime


MAX_AVATAR_BYTES = 5 * 1024 * 1024  # 5 MiB
MAX_MEDIA_BYTES = 4 * 1024 * 1024  # 4 MiB
FORWARD_CONFIRMATION_TTL = timedelta(minutes=15)
FORWARD_SYNC_BADGE = "来自私聊同步"
ALLOWED_AVATAR_EXTENSIONS: dict[str, str] = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
}

_DEFAULT_BOT_SPECS: tuple[dict[str, str], ...] = (
    {
        "name": "Claude",
        "engine_id": "claude",
        "model_label": "Claude",
        "signature": "擅长深读、写作与审校",
        "style_key": "温和思辨",
    },
    {
        "name": "GPT",
        "engine_id": "gpt",
        "model_label": "GPT",
        "signature": "把复杂问题拆成下一步",
        "style_key": "全局拆解",
    },
    {
        "name": "Muse",
        "engine_id": "muse",
        "model_label": "Muse",
        "signature": "一起找找新的表达与灵感",
        "style_key": "灵感创意",
    },
    {
        "name": "Gemini",
        "engine_id": "gemini",
        "model_label": "Gemini",
        "signature": "擅长资料对照与多模态",
        "style_key": "严谨推理",
    },
    {
        "name": "DeepSeek",
        "engine_id": "deepseek",
        "model_label": "DeepSeek",
        "signature": "擅长逻辑推演与代码",
        "style_key": "严谨推理",
    },
    {
        "name": "Grok",
        "engine_id": "grok",
        "model_label": "Grok",
        "signature": "习惯先找一个反例",
        "style_key": "直言挑刺",
    },
)


_SAMPLE_ROLES: dict[str, dict[str, Any]] = {
    "gpt": dict(role_title="幕僚长 / 总控", is_coordinator=True, avatar_shape="circle", avatar_tone="success",
                duties=["拆解目标并派发任务", "汇总各位专员的交付"], output_standards=["列出目标、分工和验收标准"],
                stop_rules=[dict(id="external", label="向外发送前确认", match_key="external_write"),
                            dict(id="private", label="跨私聊共享前确认", match_key="private_scope_transfer")]),
    "claude": dict(role_title="分析专员", avatar_tone="accent",
                   duties=["深读材料并审校方案", "标明证据缺口"], output_standards=["区分证据、推断与待验证事项"],
                   trigger_modes=["mention", "coordinator_dispatch", "pipeline_node"],
                   stop_rules=[dict(id="scope", label="授权范围不清时先询问", match_key="uncertain_authority")]),
    "deepseek": dict(role_title="执行专员", avatar_tone="info",
                     duties=["拆解可执行步骤", "拟定测试和回滚方案"], output_standards=["每步说明交付和验证方式"],
                     trigger_modes=["mention", "coordinator_dispatch", "pipeline_node"],
                     stop_rules=[dict(id="destructive", label="破坏性变更前确认", match_key="destructive_change"),
                                 dict(id="external", label="外部写入前确认", match_key="external_write")]),
    "muse": dict(role_title="创意专员", avatar_tone="muted"),
    "gemini": dict(role_title="资料专员", avatar_tone="info"),
    "grok": dict(role_title="反例审校", avatar_tone="neutral"),
}
_CONFIG_SCALARS = ("enabled", "avatar_shape", "avatar_tone", "execution_policy", "is_coordinator", "pinned_in_nav")
_CONFIG_JSON = ("duties", "output_standards", "stop_rules", "binding", "capabilities", "trigger_modes", "routine_spec")
_NAV_BUILTINS = frozenset({"chat", "bots", "groups", "artifacts"})


class StudioError(RuntimeError):
    """Base error for Studio V2 domain operations."""


class StudioNotFoundError(StudioError):
    """Raised when a resource does not exist within the current tenant and owner scope."""


class StudioValidationError(StudioError):
    """Raised when input violates domain scope or format constraints."""


class StudioConflictError(StudioError):
    """Raised on duplicate names, invalid state transitions, or conflicting replays."""


class StudioPayloadTooLargeError(StudioError):
    """Raised when an uploaded payload exceeds configured size limits."""


class StudioUnsupportedMediaTypeError(StudioError):
    """Raised when an uploaded avatar MIME type is unsupported."""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_iso(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _normalize_content_type(raw_content_type: str | None) -> str:
    if not raw_content_type:
        return ""
    return raw_content_type.split(";", maxsplit=1)[0].strip().lower()


def _matches_magic_bytes(content_type: str, data: bytes) -> bool:
    if content_type == "image/png":
        return data.startswith(b"\x89PNG\r\n\x1a\n")
    if content_type == "image/jpeg":
        return data.startswith(b"\xff\xd8\xff")
    if content_type == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    return False


def _dedupe_preserve_order(items: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        stripped = item.strip()
        if stripped and stripped not in seen:
            seen.add(stripped)
            result.append(stripped)
    return result


class StudioV2Service:
    """Server-authoritative Studio V2 business and privacy-boundary service."""

    def __init__(self, db: StudioV2Database, *, data_dir: Path, runtime: Runtime | None = None) -> None:
        self.db = db
        self.runtime = runtime
        self.data_dir = data_dir
        self.tenant_id = db.tenant_id
        self.owner_actor_id = db.owner_actor_id

    @property
    def _avatars_root(self) -> Path:
        return self.data_dir / "studio_v2" / "avatars"

    @property
    def _media_root(self) -> Path:
        return self.data_dir / "studio_v2" / "media"

    def _avatar_url(self, asset_id: str | None) -> str | None:
        if not asset_id:
            return None
        return f"/api/v2/studio/avatars/{asset_id}"

    def _record_audit(
        self,
        connection: sqlite3.Connection,
        *,
        event_type: str,
        resource_type: str,
        resource_id: str,
        summary: str,
        metadata: dict[str, Any] | None = None,
        created_at: str | None = None,
    ) -> None:
        sanitized = _sanitize_audit_value(metadata or {})
        if not isinstance(sanitized, dict):
            sanitized = {}
        connection.execute(
            "INSERT INTO v2_audit_events("
            "id, tenant_id, owner_actor_id, event_type, resource_type, resource_id, summary, metadata_json, created_at"
            ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                str(uuid4()),
                self.tenant_id,
                self.owner_actor_id,
                event_type,
                resource_type,
                resource_id,
                summary[:400],
                json.dumps(sanitized, ensure_ascii=False),
                created_at or _now(),
            ),
        )

    def _fetch_bot_row(self, connection: sqlite3.Connection, bot_id: str) -> sqlite3.Row:
        row = connection.execute(
            "SELECT b.*, ("
            "  SELECT c.id FROM v2_conversations c "
            "  WHERE c.direct_bot_id = b.id AND c.kind = 'dm' "
            "    AND c.tenant_id = b.tenant_id AND c.owner_actor_id = b.owner_actor_id "
            "  ORDER BY c.updated_at DESC, c.created_at DESC, c.id DESC "
            "  LIMIT 1"
            ") AS dm_conversation_id "
            "FROM v2_bots b "
            "WHERE b.id = ? AND b.tenant_id = ? AND b.owner_actor_id = ? AND b.archived_at IS NULL",
            (bot_id, self.tenant_id, self.owner_actor_id),
        ).fetchone()
        if row is None:
            raise StudioNotFoundError("Bot not found")
        return row

    @staticmethod
    def _read_config(row: sqlite3.Row) -> dict[str, Any]:
        return {
            **{key: row[key] for key in _CONFIG_SCALARS},
            **{key: json.loads(row[f"{key}_json"]) if row[f"{key}_json"] is not None else None
               for key in _CONFIG_JSON},
        }

    def _write_config(self, connection: sqlite3.Connection, bot_id: str, values: dict[str, Any]) -> None:
        # The only column names used in SQL come from the fixed application allowlist.
        columns = {key: values[key] for key in _CONFIG_SCALARS if key in values}
        columns.update({f"{key}_json": json.dumps(values[key], ensure_ascii=False) if values[key] is not None else None
                        for key in _CONFIG_JSON if key in values})
        if columns:
            connection.execute(
                "UPDATE v2_bots SET " + ", ".join(f"{column} = ?" for column in columns)
                + " WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (*columns.values(), bot_id, self.tenant_id, self.owner_actor_id),
            )

    def _validate_config(self, connection: sqlite3.Connection, config: BotConfigFields, changed: set[str]) -> None:
        if "binding" in changed and config.binding:
            binding = config.binding
            if binding.channel_id not in (None, binding.provider_id):
                raise StudioValidationError("Channel must match a registered provider")
            if self.runtime is None or not any(
                provider.get("id") == binding.provider_id and binding.model_id in (provider.get("models") or [])
                for provider in self.runtime.providers.describe()
            ):
                raise StudioValidationError("Model is not allowlisted for provider")
        if config.routine_spec:
            if "routine" not in config.trigger_modes:
                raise StudioValidationError("Enable the Routine trigger to save a schedule draft")
            if "routine_spec" in changed and config.routine_spec.conversation_id:
                self._fetch_conversation_row(connection, config.routine_spec.conversation_id)

    def _bot_from_row(self, row: sqlite3.Row) -> BotResponse:
        asset_id = row["avatar_asset_id"]
        return BotResponse(
            id=row["id"],
            name=row["name"],
            engine_id=row["engine_id"],
            model_label=row["model_label"],
            role_title=row["role_title"],
            signature=row["signature"],
            style_key=row["style_key"],
            private_prompt=row["private_prompt"],
            avatar_kind=row["avatar_kind"],
            avatar_preset=row["avatar_preset"],
            avatar_asset_id=asset_id,
            avatar_url=self._avatar_url(asset_id) if row["avatar_kind"] == "image" else None,
            is_default=bool(row["is_default"]),
            dm_conversation_id=row["dm_conversation_id"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            **self._read_config(row),
        )

    def _fetch_conversation_row(
        self, connection: sqlite3.Connection, conversation_id: str
    ) -> sqlite3.Row:
        row = connection.execute(
            "SELECT * FROM v2_conversations "
            "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
            (conversation_id, self.tenant_id, self.owner_actor_id),
        ).fetchone()
        if row is None:
            raise StudioNotFoundError("Conversation not found")
        return row

    def _conversation_from_row(
        self, connection: sqlite3.Connection, row: sqlite3.Row
    ) -> ConversationResponse:
        member_rows = connection.execute(
            "SELECT bot_id FROM v2_conversation_members "
            "WHERE conversation_id = ? AND tenant_id = ? AND owner_actor_id = ? "
            "ORDER BY position ASC, added_at ASC",
            (row["id"], self.tenant_id, self.owner_actor_id),
        ).fetchall()
        return ConversationResponse(
            id=row["id"],
            kind=row["kind"],
            name=row["name"],
            direct_bot_id=row["direct_bot_id"],
            member_bot_ids=[member["bot_id"] for member in member_rows],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def _message_from_row(self, row: sqlite3.Row) -> MessageResponse:
        attachments_raw = json.loads(row["attachments_json"] or "[]")
        steps_raw = json.loads(row["steps_json"] or "[]")
        return MessageResponse(
            id=row["id"],
            conversation_id=row["conversation_id"],
            author_kind=row["author_kind"],
            author_bot_id=row["author_bot_id"],
            text=row["text"],
            badge=row["badge"],
            attachments=[AttachmentMeta(**item) for item in attachments_raw],
            steps=[PublicStepItem(**item) for item in steps_raw],
            artifact_id=row["artifact_id"],
            approval_id=row["approval_id"],
            source_forward_id=row["source_forward_id"],
            **{key: row[key] for key in ("run_id", "turn_index", "parent_message_id", "thread_root_id",
                "thread_kind", "visibility", "group_key", "status_cue", "triggered_by")},
            created_at=row["created_at"],
        )

    def _assert_avatar_owned(self, connection: sqlite3.Connection, avatar_id: str) -> None:
        row = connection.execute(
            "SELECT id FROM v2_avatars WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
            (avatar_id, self.tenant_id, self.owner_actor_id),
        ).fetchone()
        if row is None:
            raise StudioNotFoundError("Avatar asset not found")

    def _insert_bot_and_dm(
        self,
        connection: sqlite3.Connection,
        *,
        name: str,
        engine_id: str,
        model_label: str,
        role_title: str,
        signature: str,
        style_key: str,
        private_prompt: str,
        avatar_kind: str,
        avatar_preset: str | None,
        avatar_asset_id: str | None,
        is_default: bool,
        now: str,
    ) -> str:
        bot_id = str(uuid4())
        dm_id = str(uuid4())
        connection.execute(
            "INSERT INTO v2_bots("
            "id, tenant_id, owner_actor_id, name, name_normalized, engine_id, model_label, "
            "role_title, signature, style_key, private_prompt, avatar_kind, avatar_preset, "
            "avatar_asset_id, is_default, created_at, updated_at"
            ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                bot_id,
                self.tenant_id,
                self.owner_actor_id,
                name,
                name.casefold(),
                engine_id,
                model_label,
                role_title,
                signature,
                style_key,
                private_prompt,
                avatar_kind,
                avatar_preset,
                avatar_asset_id,
                int(is_default),
                now,
                now,
            ),
        )
        connection.execute(
            "INSERT INTO v2_conversations("
            "id, tenant_id, owner_actor_id, kind, name, direct_bot_id, created_at, updated_at"
            ") VALUES (?, ?, ?, 'dm', ?, ?, ?, ?)",
            (dm_id, self.tenant_id, self.owner_actor_id, name, bot_id, now, now),
        )
        connection.execute(
            "INSERT INTO v2_conversation_members("
            "conversation_id, bot_id, tenant_id, owner_actor_id, position, added_at"
            ") VALUES (?, ?, ?, ?, 0, ?)",
            (dm_id, bot_id, self.tenant_id, self.owner_actor_id, now),
        )
        return bot_id

    def bootstrap_defaults(self) -> StudioBootstrapResponse:
        """Idempotently initialize the 6 default partners and their DMs for this tenant/owner."""
        with self.db.transaction(immediate=True) as connection:
            existing_count_row = connection.execute(
                "SELECT COUNT(*) AS count FROM v2_bots WHERE tenant_id = ? AND owner_actor_id = ?",
                (self.tenant_id, self.owner_actor_id),
            ).fetchone()
            seeds: dict[str, str] = {}
            if existing_count_row is not None and int(existing_count_row["count"]) == 0:
                now = _now()
                for spec in _DEFAULT_BOT_SPECS:
                    sample = dict(_SAMPLE_ROLES[spec["engine_id"]])
                    seeds[spec["engine_id"]] = self._insert_bot_and_dm(
                        connection,
                        name=spec["name"],
                        engine_id=spec["engine_id"],
                        model_label=spec["model_label"],
                        role_title=sample.pop("role_title"),
                        signature=spec["signature"],
                        style_key=spec["style_key"],
                        private_prompt="",
                        avatar_kind="default",
                        avatar_preset=None,
                        avatar_asset_id=None,
                        is_default=True,
                        now=now,
                    )
                    self._write_config(connection, seeds[spec["engine_id"]], BotConfigFields(**sample).model_dump(mode="json"))
                self._record_audit(
                    connection,
                    event_type="studio.bootstrap",
                    resource_type="tenant",
                    resource_id=self.tenant_id,
                    summary="Initialized default Studio V2 partners and DMs",
                    created_at=now,
                )
            if seeds:
                self._ensure_settings(connection, coordinator=seeds["gpt"], pipeline=[seeds["claude"], seeds["deepseek"]])
        return StudioBootstrapResponse(
            bots=self.list_bots(),
            conversations=self.list_conversations(),
        )

    def list_bots(self) -> list[BotResponse]:
        with self.db.connect() as connection:
            rows = connection.execute(
                "SELECT b.*, ("
                "  SELECT c.id FROM v2_conversations c "
                "  WHERE c.direct_bot_id = b.id AND c.kind = 'dm' "
                "    AND c.tenant_id = b.tenant_id AND c.owner_actor_id = b.owner_actor_id "
                "  ORDER BY c.updated_at DESC, c.created_at DESC, c.id DESC "
                "  LIMIT 1"
                ") AS dm_conversation_id "
                "FROM v2_bots b "
                "WHERE b.tenant_id = ? AND b.owner_actor_id = ? AND b.archived_at IS NULL "
                "ORDER BY b.is_default DESC, b.created_at ASC, b.id ASC",
                (self.tenant_id, self.owner_actor_id),
            ).fetchall()
            return [self._bot_from_row(row) for row in rows]

    def get_bot(self, bot_id: str) -> BotResponse:
        with self.db.connect() as connection:
            return self._bot_from_row(self._fetch_bot_row(connection, bot_id))

    def create_bot(self, payload: BotCreateRequest) -> BotResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            duplicate = connection.execute(
                "SELECT id FROM v2_bots "
                "WHERE tenant_id = ? AND owner_actor_id = ? AND name_normalized = ?",
                (self.tenant_id, self.owner_actor_id, payload.name.casefold()),
            ).fetchone()
            if duplicate is not None:
                raise StudioConflictError("A partner with this name already exists")
            if payload.avatar_kind == "image":
                assert payload.avatar_asset_id is not None
                self._assert_avatar_owned(connection, payload.avatar_asset_id)
            self._validate_config(connection, payload, payload.model_fields_set)
            bot_id = self._insert_bot_and_dm(
                connection,
                name=payload.name,
                engine_id=payload.engine_id,
                model_label=payload.model_label or payload.engine_id,
                role_title=payload.role_title,
                signature=payload.signature,
                style_key=payload.style_key,
                private_prompt=payload.private_prompt,
                avatar_kind=payload.avatar_kind,
                avatar_preset=payload.avatar_preset,
                avatar_asset_id=payload.avatar_asset_id,
                is_default=False,
                now=now,
            )
            self._write_config(connection, bot_id, payload.model_dump(mode="json"))
            self._validate_navigation_pins(connection)
            self._record_audit(
                connection,
                event_type="studio.bot.created",
                resource_type="bot",
                resource_id=bot_id,
                summary=f"Created partner {payload.name}",
                metadata={"engine_id": payload.engine_id, "avatar_kind": payload.avatar_kind},
                created_at=now,
            )
            return self._bot_from_row(self._fetch_bot_row(connection, bot_id))

    def update_bot(self, bot_id: str, payload: BotUpdateRequest) -> BotResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            current = self._fetch_bot_row(connection, bot_id)
            if payload.expected_updated_at is not None and payload.expected_updated_at != current["updated_at"]:
                raise StudioConflictError("Partner configuration changed; reload it before saving")
            changed_config = payload.model_dump(mode="json", include=set(_CONFIG_SCALARS + _CONFIG_JSON), exclude_unset=True)
            config = BotConfigFields(**(self._read_config(current) | changed_config))
            self._validate_config(connection, config, changed_config.keys())
            new_name = payload.name if payload.name is not None else current["name"]
            if new_name.casefold() != current["name_normalized"]:
                duplicate = connection.execute(
                    "SELECT id FROM v2_bots "
                    "WHERE tenant_id = ? AND owner_actor_id = ? AND name_normalized = ? AND id != ?",
                    (self.tenant_id, self.owner_actor_id, new_name.casefold(), bot_id),
                ).fetchone()
                if duplicate is not None:
                    raise StudioConflictError("A partner with this name already exists")

            fields_set = payload.model_fields_set
            avatar_kind = current["avatar_kind"]
            avatar_preset = current["avatar_preset"]
            avatar_asset_id = current["avatar_asset_id"]

            if "avatar_kind" in fields_set:
                if payload.avatar_kind is None:
                    raise StudioValidationError("avatar_kind cannot be null")
                avatar_kind = payload.avatar_kind
                if avatar_kind == "default":
                    if payload.avatar_preset is not None or payload.avatar_asset_id is not None:
                        raise StudioValidationError(
                            "Default avatar cannot include preset or asset id"
                        )
                    avatar_preset = None
                    avatar_asset_id = None
                elif avatar_kind == "preset":
                    preset = payload.avatar_preset
                    if not preset or payload.avatar_asset_id is not None:
                        raise StudioValidationError(
                            "Preset avatar requires avatar_preset without avatar_asset_id"
                        )
                    avatar_preset = preset
                    avatar_asset_id = None
                elif avatar_kind == "image":
                    asset_id = payload.avatar_asset_id
                    if not asset_id or payload.avatar_preset is not None:
                        raise StudioValidationError(
                            "Image avatar requires avatar_asset_id without avatar_preset"
                        )
                    self._assert_avatar_owned(connection, asset_id)
                    avatar_preset = None
                    avatar_asset_id = asset_id
            elif "avatar_preset" in fields_set or "avatar_asset_id" in fields_set:
                raise StudioValidationError(
                    "Specify avatar_kind when updating avatar_preset or avatar_asset_id"
                )

            new_engine = payload.engine_id if payload.engine_id is not None else current["engine_id"]
            new_model_label = (
                payload.model_label if payload.model_label is not None else current["model_label"]
            )
            new_role_title = (
                payload.role_title if payload.role_title is not None else current["role_title"]
            )
            new_signature = (
                payload.signature if payload.signature is not None else current["signature"]
            )
            new_style_key = (
                payload.style_key if payload.style_key is not None else current["style_key"]
            )
            new_private_prompt = (
                payload.private_prompt
                if payload.private_prompt is not None
                else current["private_prompt"]
            )

            connection.execute(
                "UPDATE v2_bots SET "
                "name = ?, name_normalized = ?, engine_id = ?, model_label = ?, "
                "role_title = ?, signature = ?, style_key = ?, private_prompt = ?, "
                "avatar_kind = ?, avatar_preset = ?, avatar_asset_id = ?, updated_at = ? "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (
                    new_name,
                    new_name.casefold(),
                    new_engine,
                    new_model_label,
                    new_role_title,
                    new_signature,
                    new_style_key,
                    new_private_prompt,
                    avatar_kind,
                    avatar_preset,
                    avatar_asset_id,
                    now,
                    bot_id,
                    self.tenant_id,
                    self.owner_actor_id,
                ),
            )
            self._write_config(connection, bot_id, changed_config)
            if not config.enabled or not config.is_coordinator or "coordinator_dispatch" not in config.trigger_modes:
                self._clear_settings_bot(connection, bot_id, coordinator=True, pipeline=False)
            if not config.enabled or "pipeline_node" not in config.trigger_modes:
                self._clear_settings_bot(connection, bot_id, coordinator=False, pipeline=True)
            if not config.pinned_in_nav and current["pinned_in_nav"]:
                self._clear_settings_bot(connection, bot_id, coordinator=False, pipeline=False, navigation=True)
            self._validate_navigation_pins(connection)
            if new_name != current["name"]:
                connection.execute(
                    "UPDATE v2_conversations SET name = ?, updated_at = ? "
                    "WHERE direct_bot_id = ? AND kind = 'dm' AND name = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (new_name, now, bot_id, current["name"], self.tenant_id, self.owner_actor_id),
                )
            self._record_audit(
                connection,
                event_type="studio.bot.updated",
                resource_type="bot",
                resource_id=bot_id,
                summary=f"Updated partner {new_name}",
                metadata={"avatar_kind": avatar_kind},
                created_at=now,
            )
            return self._bot_from_row(self._fetch_bot_row(connection, bot_id))

    def duplicate_bot(self, bot_id: str) -> BotResponse:
        with self.db.transaction() as connection:
            current = self._fetch_bot_row(connection, bot_id)
            index = 1
            while True:
                suffix = " (副本)" if index == 1 else f" (副本 {index})"
                name = current["name"][:60 - len(suffix)].rstrip() + suffix
                if not connection.execute(
                    "SELECT 1 FROM v2_bots WHERE tenant_id = ? AND owner_actor_id = ? AND name_normalized = ?",
                    (self.tenant_id, self.owner_actor_id, name.casefold()),
                ).fetchone():
                    break
                index += 1
            new_id = self._insert_bot_and_dm(
                connection, name=name, engine_id=current["engine_id"], model_label=current["model_label"],
                role_title=current["role_title"], signature=current["signature"], style_key=current["style_key"],
                private_prompt=current["private_prompt"], avatar_kind=current["avatar_kind"],
                avatar_preset=current["avatar_preset"], avatar_asset_id=current["avatar_asset_id"],
                is_default=False, now=_now(),
            )
            config = self._read_config(current)
            config.update(enabled=True, is_coordinator=False, pinned_in_nav=False, routine_spec=None,
                          execution_policy="ask" if config["execution_policy"] == "always" else config["execution_policy"])
            self._write_config(connection, new_id, config)
            self._record_audit(connection, event_type="studio.bot.duplicated", resource_type="bot",
                               resource_id=new_id, summary="Copied partner configuration without tool grants",
                               metadata={"source_bot_id": bot_id})
            return self._bot_from_row(self._fetch_bot_row(connection, new_id))

    def delete_bot(self, bot_id: str) -> dict[str, str]:
        with self.db.transaction() as connection:
            self._fetch_bot_row(connection, bot_id)
            scope = (self.tenant_id, self.owner_actor_id)
            count = connection.execute(
                "SELECT COUNT(*) FROM v2_bots WHERE tenant_id = ? AND owner_actor_id = ? AND archived_at IS NULL",
                scope,
            ).fetchone()[0]
            if count <= 1:
                raise StudioValidationError("Keep at least one partner in the active list")
            now = _now()
            connection.execute(
                "UPDATE v2_bots SET archived_at = ?, enabled = 0, is_coordinator = 0, pinned_in_nav = 0, "
                "name_normalized = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (now, f"archived:studio-v2:reserved:partner:{bot_id}", now, bot_id, *scope),
            )
            connection.execute(
                "UPDATE v2_bot_tool_policies SET enabled = 0, updated_at = ?, updated_by_actor_id = ? "
                "WHERE bot_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (now, self.owner_actor_id, bot_id, *scope),
            )
            self._clear_settings_bot(connection, bot_id, coordinator=True, pipeline=True, navigation=True)
            self._record_audit(connection, event_type="studio.bot.archived", resource_type="bot",
                               resource_id=bot_id, summary="Archived partner without deleting conversation history")
        return {"status": "archived", "bot_id": bot_id}

    def list_shared_tools(self) -> SharedToolsCatalogResponse:
        return build_shared_tools_catalog(self.runtime, tenant_id=self.tenant_id)

    def _policy_rows(self, connection: sqlite3.Connection, bot_id: str) -> list[sqlite3.Row]:
        return connection.execute(
            "SELECT * FROM v2_bot_tool_policies WHERE tenant_id = ? AND owner_actor_id = ? AND bot_id = ? "
            "ORDER BY source, connector_id, tool_name",
            (self.tenant_id, self.owner_actor_id, bot_id),
        ).fetchall()

    def _policy_response(self, bot: sqlite3.Row, rows: list[sqlite3.Row], catalog: SharedToolsCatalogResponse) -> BotToolPoliciesResponse:
        tools = {(tool.source, tool.connector_id or "", tool.tool_name): tool for tool in catalog.tools}
        policies = []
        for row in rows:
            tool = tools.get((row["source"], row["connector_id"], row["tool_name"]))
            decision, reason = evaluate_effective_tool_policy(
                tool, granted=bool(row["enabled"]) and (row["source"] == "builtin" or json.loads(bot["capabilities_json"])["connectors"]),
                bot_enabled=bool(bot["enabled"]), execution_policy=bot["execution_policy"],
                policy_override=row["policy_override"],
            )
            policies.append(BotToolPolicyItem(
                source=row["source"], connector_id=row["connector_id"] or None, tool_name=row["tool_name"],
                enabled=bool(row["enabled"]), policy_override=row["policy_override"], updated_at=row["updated_at"],
                effective_decision=decision, effective_reason=reason,
            ))
        return BotToolPoliciesResponse(bot_id=bot["id"], execution_policy=bot["execution_policy"],
                                       updated_at=bot["updated_at"], policies=policies)

    def get_bot_tool_policies(self, bot_id: str) -> BotToolPoliciesResponse:
        catalog = self.list_shared_tools()
        with self.db.transaction(immediate=False) as connection:
            return self._policy_response(self._fetch_bot_row(connection, bot_id), self._policy_rows(connection, bot_id), catalog)

    def put_bot_tool_policies(self, bot_id: str, payload: BotToolPoliciesUpdateRequest) -> BotToolPoliciesResponse:
        catalog = self.list_shared_tools()
        allowed = {(tool.source, tool.connector_id or "", tool.tool_name) for tool in catalog.tools if tool.enabled and tool.allowed}
        with self.db.transaction() as connection:
            bot = self._fetch_bot_row(connection, bot_id)
            if payload.expected_updated_at is not None and payload.expected_updated_at != bot["updated_at"]:
                raise StudioConflictError("Partner configuration changed; reload tool permissions before saving")
            old = {(row["source"], row["connector_id"], row["tool_name"]): (bool(row["enabled"]), row["policy_override"])
                   for row in self._policy_rows(connection, bot_id)}
            entries = {(item.source, item.connector_id or "", item.tool_name): (item.enabled, item.policy_override)
                       for item in payload.policies}
            if len(entries) != len(payload.policies):
                raise StudioValidationError("Duplicate tool policy")
            if not set(entries).issubset(allowed):
                raise StudioValidationError("Tool is not in the current shared allowlist or its connector is disabled")
            if old != entries:
                now = _now()
                scope = (self.tenant_id, self.owner_actor_id, bot_id)
                connection.execute("DELETE FROM v2_bot_tool_policies WHERE tenant_id = ? AND owner_actor_id = ? AND bot_id = ?", scope)
                connection.executemany(
                    "INSERT INTO v2_bot_tool_policies(tenant_id, owner_actor_id, bot_id, source, connector_id, tool_name, "
                    "enabled, policy_override, updated_by_actor_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    [(*scope, *key, *value, self.owner_actor_id, now) for key, value in entries.items()],
                )
                connection.execute("UPDATE v2_bots SET updated_at = ? WHERE tenant_id = ? AND owner_actor_id = ? AND id = ?", (now, *scope))
                self._record_audit(connection, event_type="studio.bot.tool_policies.updated", resource_type="bot",
                                   resource_id=bot_id, summary="Updated partner tool permissions", metadata={
                                       "added_count": len(entries.keys() - old.keys()), "removed_count": len(old.keys() - entries.keys()),
                                       "changed_count": sum(entries[key] != old[key] for key in entries.keys() & old.keys()),
                                   })
            return self._policy_response(self._fetch_bot_row(connection, bot_id), self._policy_rows(connection, bot_id), catalog)

    def _settings_row(self, connection: sqlite3.Connection) -> sqlite3.Row | None:
        return connection.execute("SELECT * FROM v2_studio_settings WHERE tenant_id = ? AND owner_actor_id = ?",
                                  (self.tenant_id, self.owner_actor_id)).fetchone()

    def _ensure_settings(self, connection: sqlite3.Connection, *, coordinator: str | None = None, pipeline: list[str] | None = None) -> sqlite3.Row:
        row = self._settings_row(connection)
        if row is None:
            connection.execute(
                "INSERT INTO v2_studio_settings(tenant_id, owner_actor_id, coordinator_bot_id, pipeline_bot_ids_json, updated_at) "
                "VALUES (?, ?, ?, ?, ?)", (self.tenant_id, self.owner_actor_id, coordinator, json.dumps(pipeline or []), _now()),
            )
            row = self._settings_row(connection)
        assert row is not None
        return row

    @staticmethod
    def _settings_response(row: sqlite3.Row) -> StudioSettingsResponse:
        return StudioSettingsResponse(
            default_collaboration_mode=row["default_collaboration_mode"], max_auto_turns=row["max_auto_turns"],
            coordinator_bot_id=row["coordinator_bot_id"], pipeline_bot_ids=json.loads(row["pipeline_bot_ids_json"]),
            nav_items=json.loads(row["nav_items_json"]), updated_at=row["updated_at"],
        )

    def _clear_settings_bot(self, connection: sqlite3.Connection, bot_id: str, *, coordinator: bool, pipeline: bool, navigation: bool = False) -> None:
        row = self._settings_row(connection)
        if row is None:
            return
        previous = self._settings_response(row)
        lead = None if coordinator and previous.coordinator_bot_id == bot_id else previous.coordinator_bot_id
        nodes = [item for item in previous.pipeline_bot_ids if item != bot_id] if pipeline else previous.pipeline_bot_ids
        nav = [item for item in previous.nav_items if item != f"bot:{bot_id}"] if navigation else previous.nav_items
        if len(nav) < 2:
            nav.extend(item for item in ("chat", "bots") if item not in nav)
            nav = nav[:2]
        if (lead, nodes, nav) != (previous.coordinator_bot_id, previous.pipeline_bot_ids, previous.nav_items):
            connection.execute(
                "UPDATE v2_studio_settings SET coordinator_bot_id = ?, pipeline_bot_ids_json = ?, nav_items_json = ?, updated_at = ? "
                "WHERE tenant_id = ? AND owner_actor_id = ?",
                (lead, json.dumps(nodes), json.dumps(nav), _now(), self.tenant_id, self.owner_actor_id),
            )

    def _validate_navigation_pins(self, connection: sqlite3.Connection, nav_items: list[str] | None = None) -> None:
        if nav_items is None:
            settings = self._settings_row(connection)
            nav_items = json.loads(settings["nav_items_json"]) if settings else ["chat", "bots", "groups", "artifacts"]
        pinned = connection.execute(
            "SELECT id FROM v2_bots WHERE tenant_id = ? AND owner_actor_id = ? AND archived_at IS NULL AND pinned_in_nav = 1",
            (self.tenant_id, self.owner_actor_id),
        ).fetchall()
        if len(set(nav_items) | {f"bot:{row['id']}" for row in pinned}) > 5:
            raise StudioValidationError("Studio navigation can contain at most five items including pinned partners")

    def get_studio_settings(self) -> StudioSettingsResponse:
        with self.db.transaction() as connection:
            return self._settings_response(self._ensure_settings(connection))

    def update_studio_settings(self, payload: StudioSettingsUpdateRequest) -> StudioSettingsResponse:
        with self.db.transaction() as connection:
            previous = self._settings_response(self._ensure_settings(connection))
            if payload.expected_updated_at is not None and payload.expected_updated_at != previous.updated_at:
                raise StudioConflictError("Studio settings changed; reload them before saving")
            next_settings = previous.model_copy(update=payload.model_dump(exclude_unset=True, exclude={"expected_updated_at"}))
            if next_settings.coordinator_bot_id:
                lead = self._bot_from_row(self._fetch_bot_row(connection, next_settings.coordinator_bot_id))
                if not lead.enabled or not lead.is_coordinator or "coordinator_dispatch" not in lead.trigger_modes:
                    raise StudioValidationError("Choose an enabled partner configured as coordinator with dispatch enabled")
            for bot_id in next_settings.pipeline_bot_ids:
                node = self._bot_from_row(self._fetch_bot_row(connection, bot_id))
                if not node.enabled or "pipeline_node" not in node.trigger_modes:
                    raise StudioValidationError("Pipeline nodes must be enabled and opted into pipeline handoff")
            for item in next_settings.nav_items:
                if item not in _NAV_BUILTINS:
                    if not item.startswith("bot:") or not self._fetch_bot_row(connection, item[4:])["pinned_in_nav"]:
                        raise StudioValidationError("Invalid Studio navigation item")
            self._validate_navigation_pins(connection, next_settings.nav_items)
            next_settings.updated_at = _now()
            connection.execute(
                "UPDATE v2_studio_settings SET default_collaboration_mode = ?, max_auto_turns = ?, coordinator_bot_id = ?, "
                "pipeline_bot_ids_json = ?, nav_items_json = ?, updated_at = ? WHERE tenant_id = ? AND owner_actor_id = ?",
                (next_settings.default_collaboration_mode, next_settings.max_auto_turns, next_settings.coordinator_bot_id,
                 json.dumps(next_settings.pipeline_bot_ids), json.dumps(next_settings.nav_items), next_settings.updated_at,
                 self.tenant_id, self.owner_actor_id),
            )
            self._record_audit(connection, event_type="studio.settings.updated", resource_type="studio_settings",
                               resource_id=self.owner_actor_id, summary="Updated Studio collaboration preferences")
            return next_settings

    def _store_validated_image(
        self,
        *,
        root: Path,
        rel_folder: str,
        max_bytes: int,
        temp_prefix: str,
        label: str,
        raw_bytes: bytes,
        content_type: str | None,
    ) -> tuple[str, str, int, str, str, Path]:
        normalized_type = _normalize_content_type(content_type)
        ext = ALLOWED_AVATAR_EXTENSIONS.get(normalized_type)
        if ext is None:
            raise StudioUnsupportedMediaTypeError(
                f"{label} must be PNG, JPEG, or WebP; SVG and other formats are rejected"
            )
        if not raw_bytes:
            raise StudioValidationError(f"{label} file cannot be empty")
        if len(raw_bytes) > max_bytes:
            raise StudioPayloadTooLargeError(
                f"{label} exceeds maximum allowed size of {max_bytes} bytes"
            )
        if not _matches_magic_bytes(normalized_type, raw_bytes):
            raise StudioValidationError(
                f"{label} file signature does not match its declared image content type"
            )

        asset_id = str(uuid4())
        digest = hashlib.sha256(raw_bytes).hexdigest()
        tenant_bucket = hashlib.sha256(
            f"{self.tenant_id}:{self.owner_actor_id}".encode("utf-8")
        ).hexdigest()[:16]
        relpath = f"studio_v2/{rel_folder}/{tenant_bucket}/{asset_id}{ext}"
        target_path = (self.data_dir / relpath).resolve()
        resolved_root = root.resolve()
        if not target_path.is_relative_to(resolved_root):
            raise StudioValidationError(f"Invalid managed {label.lower()} path")

        target_path.parent.mkdir(parents=True, exist_ok=True)
        temp_fd, temp_name = tempfile.mkstemp(
            prefix=temp_prefix, suffix=".tmp", dir=str(target_path.parent)
        )
        temp_path = Path(temp_name)
        try:
            with os.fdopen(temp_fd, "wb") as handle:
                handle.write(raw_bytes)
            os.replace(temp_path, target_path)
        except Exception:
            temp_path.unlink(missing_ok=True)
            raise
        return asset_id, normalized_type, len(raw_bytes), digest, relpath, target_path

    def _read_validated_image(
        self, *, root: Path, table: str, asset_id: str, label: str
    ) -> tuple[str, bytes]:
        if table not in {"v2_avatars", "v2_media"}:
            raise ValueError("Unsupported image asset table")
        with self.db.connect() as connection:
            row = connection.execute(
                f"SELECT content_type, storage_relpath FROM {table} "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (asset_id, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            if row is None:
                raise StudioNotFoundError(f"{label} asset not found")
            relpath = Path(row["storage_relpath"])
            if relpath.is_absolute():
                raise StudioNotFoundError(f"{label} asset not found")
            resolved = (self.data_dir / relpath).resolve()
            if not resolved.is_relative_to(root.resolve()) or not resolved.is_file():
                raise StudioNotFoundError(f"{label} asset file is missing")
            return str(row["content_type"]), resolved.read_bytes()

    def upload_avatar(self, raw_bytes: bytes, content_type: str | None) -> AvatarUploadResponse:
        avatar_id, normalized_type, byte_size, digest, relpath, target_path = self._store_validated_image(
            root=self._avatars_root,
            rel_folder="avatars",
            max_bytes=MAX_AVATAR_BYTES,
            temp_prefix=".avatar-",
            label="Avatar",
            raw_bytes=raw_bytes,
            content_type=content_type,
        )
        now = _now()
        try:
            with self.db.transaction(immediate=True) as connection:
                connection.execute(
                    "INSERT INTO v2_avatars("
                    "id, tenant_id, owner_actor_id, content_type, byte_size, sha256, storage_relpath, created_at"
                    ") VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        avatar_id,
                        self.tenant_id,
                        self.owner_actor_id,
                        normalized_type,
                        byte_size,
                        digest,
                        relpath,
                        now,
                    ),
                )
                self._record_audit(
                    connection,
                    event_type="studio.avatar.uploaded",
                    resource_type="avatar",
                    resource_id=avatar_id,
                    summary="Uploaded managed partner avatar",
                    metadata={"content_type": normalized_type, "byte_size": byte_size},
                    created_at=now,
                )
        except Exception:
            target_path.unlink(missing_ok=True)
            raise

        return AvatarUploadResponse(
            id=avatar_id,
            content_type=normalized_type,
            byte_size=byte_size,
            sha256=digest,
            url=f"/api/v2/studio/avatars/{avatar_id}",
            created_at=now,
        )

    def get_avatar_file(self, avatar_id: str) -> tuple[str, bytes]:
        return self._read_validated_image(
            root=self._avatars_root, table="v2_avatars", asset_id=avatar_id, label="Avatar"
        )

    def upload_media(self, raw_bytes: bytes, content_type: str | None) -> MediaUploadResponse:
        media_id, normalized_type, byte_size, digest, relpath, target_path = self._store_validated_image(
            root=self._media_root,
            rel_folder="media",
            max_bytes=MAX_MEDIA_BYTES,
            temp_prefix=".media-",
            label="Media attachment",
            raw_bytes=raw_bytes,
            content_type=content_type,
        )
        now = _now()
        try:
            with self.db.transaction(immediate=True) as connection:
                connection.execute(
                    "INSERT INTO v2_media("
                    "id, tenant_id, owner_actor_id, content_type, byte_size, sha256, storage_relpath, created_at"
                    ") VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        media_id,
                        self.tenant_id,
                        self.owner_actor_id,
                        normalized_type,
                        byte_size,
                        digest,
                        relpath,
                        now,
                    ),
                )
                self._record_audit(
                    connection,
                    event_type="studio.media.uploaded",
                    resource_type="media",
                    resource_id=media_id,
                    summary="Uploaded Studio image attachment",
                    metadata={"content_type": normalized_type, "byte_size": byte_size},
                    created_at=now,
                )
        except Exception:
            target_path.unlink(missing_ok=True)
            raise

        return MediaUploadResponse(
            id=media_id,
            content_type=normalized_type,
            byte_size=byte_size,
            sha256=digest,
            url=f"/api/v2/studio/media/{media_id}",
            created_at=now,
        )

    def get_media_file(self, media_id: str) -> tuple[str, bytes]:
        return self._read_validated_image(
            root=self._media_root, table="v2_media", asset_id=media_id, label="Media"
        )

    def delete_media(self, media_id: str) -> dict[str, str]:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            row = connection.execute(
                "SELECT storage_relpath FROM v2_media "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (media_id, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            if row is None:
                raise StudioNotFoundError("Media asset not found")
            connection.execute(
                "DELETE FROM v2_media WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (media_id, self.tenant_id, self.owner_actor_id),
            )
            self._record_audit(
                connection,
                event_type="studio.media.deleted",
                resource_type="media",
                resource_id=media_id,
                summary="Deleted Studio image attachment",
                created_at=now,
            )
            resolved = (self.data_dir / row["storage_relpath"]).resolve()
        if resolved.is_relative_to(self._media_root.resolve()):
            resolved.unlink(missing_ok=True)
        return {"status": "deleted", "media_id": media_id}

    def resolve_attachments(
        self, connection: sqlite3.Connection, attachments: list[AttachmentMeta]
    ) -> list[dict[str, Any]]:
        resolved: list[dict[str, Any]] = []
        for item in attachments:
            if item.media_id:
                row = connection.execute(
                    "SELECT id, content_type, byte_size FROM v2_media "
                    "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (item.media_id, self.tenant_id, self.owner_actor_id),
                ).fetchone()
                if row is None:
                    raise StudioNotFoundError("Media attachment not found")
                resolved.append(
                    {
                        "name": item.name,
                        "kind": item.kind,
                        "size_bytes": int(row["byte_size"]),
                        "media_id": str(row["id"]),
                        "content_type": str(row["content_type"]),
                        "url": f"/api/v2/studio/media/{row['id']}",
                    }
                )
            else:
                resolved.append(
                    {
                        "name": item.name,
                        "kind": item.kind,
                        "size_bytes": item.size_bytes,
                    }
                )
        return resolved

    def delete_avatar(self, avatar_id: str) -> dict[str, str]:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            row = connection.execute(
                "SELECT storage_relpath FROM v2_avatars "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (avatar_id, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            if row is None:
                raise StudioNotFoundError("Avatar asset not found")
            connection.execute(
                "UPDATE v2_bots SET avatar_kind = 'default', avatar_preset = NULL, "
                "avatar_asset_id = NULL, updated_at = ? "
                "WHERE avatar_asset_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (now, avatar_id, self.tenant_id, self.owner_actor_id),
            )
            connection.execute(
                "DELETE FROM v2_avatars WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (avatar_id, self.tenant_id, self.owner_actor_id),
            )
            self._record_audit(
                connection,
                event_type="studio.avatar.deleted",
                resource_type="avatar",
                resource_id=avatar_id,
                summary="Deleted managed partner avatar",
                created_at=now,
            )
            resolved = (self.data_dir / row["storage_relpath"]).resolve()
        if resolved.is_relative_to(self._avatars_root.resolve()):
            resolved.unlink(missing_ok=True)
        return {"status": "deleted", "avatar_id": avatar_id}

    def list_conversations(self) -> list[ConversationResponse]:
        with self.db.connect() as connection:
            rows = connection.execute(
                "SELECT * FROM v2_conversations "
                "WHERE tenant_id = ? AND owner_actor_id = ? "
                "ORDER BY CASE WHEN kind = 'group' THEN 0 ELSE 1 END, updated_at DESC, created_at ASC",
                (self.tenant_id, self.owner_actor_id),
            ).fetchall()
            return [self._conversation_from_row(connection, row) for row in rows]

    def get_conversation(self, conversation_id: str) -> ConversationResponse:
        with self.db.connect() as connection:
            row = self._fetch_conversation_row(connection, conversation_id)
            return self._conversation_from_row(connection, row)

    def create_direct_conversation(
        self, bot_id: str, payload: DirectConversationCreateRequest
    ) -> ConversationResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            self._fetch_bot_row(connection, bot_id)
            title = (payload.title or "").strip() or "新对话"
            conv_id = str(uuid4())
            connection.execute(
                "INSERT INTO v2_conversations("
                "id, tenant_id, owner_actor_id, kind, name, direct_bot_id, created_at, updated_at"
                ") VALUES (?, ?, ?, 'dm', ?, ?, ?, ?)",
                (conv_id, self.tenant_id, self.owner_actor_id, title, bot_id, now, now),
            )
            connection.execute(
                "INSERT INTO v2_conversation_members("
                "conversation_id, bot_id, tenant_id, owner_actor_id, position, added_at"
                ") VALUES (?, ?, ?, ?, 0, ?)",
                (conv_id, bot_id, self.tenant_id, self.owner_actor_id, now),
            )
            self._record_audit(
                connection,
                event_type="studio.conversation.created",
                resource_type="conversation",
                resource_id=conv_id,
                summary=f"Created DM thread {title}",
                metadata={"direct_bot_id": bot_id},
                created_at=now,
            )
            return self._conversation_from_row(
                connection, self._fetch_conversation_row(connection, conv_id)
            )

    def update_conversation(
        self, conversation_id: str, payload: ConversationUpdateRequest
    ) -> ConversationResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            self._fetch_conversation_row(connection, conversation_id)
            connection.execute(
                "UPDATE v2_conversations SET name = ?, updated_at = ? "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (payload.name, now, conversation_id, self.tenant_id, self.owner_actor_id),
            )
            self._record_audit(
                connection,
                event_type="studio.conversation.updated",
                resource_type="conversation",
                resource_id=conversation_id,
                summary=f"Renamed conversation to {payload.name}",
                created_at=now,
            )
            return self._conversation_from_row(
                connection, self._fetch_conversation_row(connection, conversation_id)
            )

    def delete_conversation(self, conversation_id: str) -> dict[str, str]:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            conv = self._fetch_conversation_row(connection, conversation_id)
            active_run = connection.execute(
                "SELECT 1 FROM v2_orchestration_runs "
                "WHERE conversation_id = ? AND tenant_id = ? AND owner_actor_id = ? "
                "AND status IN ('queued', 'running', 'awaiting_approval')",
                (conversation_id, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            if active_run is not None:
                raise StudioConflictError("当前会话已有协作进行中，请先停止再删除")
            if conv["kind"] == "dm" and conv["direct_bot_id"]:
                dm_count_row = connection.execute(
                    "SELECT COUNT(*) AS count FROM v2_conversations "
                    "WHERE direct_bot_id = ? AND kind = 'dm' AND tenant_id = ? AND owner_actor_id = ?",
                    (conv["direct_bot_id"], self.tenant_id, self.owner_actor_id),
                ).fetchone()
                if dm_count_row is not None and int(dm_count_row["count"]) <= 1:
                    raise StudioConflictError("每个伙伴至少保留一条会话")
            connection.execute(
                "DELETE FROM v2_orchestration_turns "
                "WHERE run_id IN ("
                "  SELECT id FROM v2_orchestration_runs "
                "  WHERE conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?"
                ") AND tenant_id = ? AND owner_actor_id = ?",
                (
                    conversation_id,
                    self.tenant_id,
                    self.owner_actor_id,
                    self.tenant_id,
                    self.owner_actor_id,
                ),
            )
            connection.execute(
                "DELETE FROM v2_orchestration_runs "
                "WHERE conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (conversation_id, self.tenant_id, self.owner_actor_id),
            )
            connection.execute(
                "DELETE FROM v2_group_orchestration "
                "WHERE conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (conversation_id, self.tenant_id, self.owner_actor_id),
            )
            connection.execute(
                "DELETE FROM v2_conversations "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (conversation_id, self.tenant_id, self.owner_actor_id),
            )
            self._record_audit(
                connection,
                event_type="studio.conversation.deleted",
                resource_type="conversation",
                resource_id=conversation_id,
                summary="Deleted Studio conversation",
                created_at=now,
            )
        return {"status": "deleted", "conversation_id": conversation_id}

    def _assert_bots_owned(self, connection: sqlite3.Connection, bot_ids: list[str]) -> list[str]:
        unique_ids = _dedupe_preserve_order(bot_ids)
        if len(unique_ids) < 2:
            raise StudioValidationError("Group conversations require at least 2 distinct partners")
        for bot_id in unique_ids:
            self._fetch_bot_row(connection, bot_id)
        return unique_ids

    def create_group(self, payload: GroupCreateRequest) -> ConversationResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            member_ids = self._assert_bots_owned(connection, payload.member_bot_ids)
            group_id = str(uuid4())
            # Groups are initiated exclusively by the user and never migrate DM messages or DM memory.
            connection.execute(
                "INSERT INTO v2_conversations("
                "id, tenant_id, owner_actor_id, kind, name, direct_bot_id, created_at, updated_at"
                ") VALUES (?, ?, ?, 'group', ?, NULL, ?, ?)",
                (group_id, self.tenant_id, self.owner_actor_id, payload.name, now, now),
            )
            for position, bot_id in enumerate(member_ids):
                connection.execute(
                    "INSERT INTO v2_conversation_members("
                    "conversation_id, bot_id, tenant_id, owner_actor_id, position, added_at"
                    ") VALUES (?, ?, ?, ?, ?, ?)",
                    (group_id, bot_id, self.tenant_id, self.owner_actor_id, position, now),
                )
            self._record_audit(
                connection,
                event_type="studio.group.created",
                resource_type="conversation",
                resource_id=group_id,
                summary=f"Created group conversation {payload.name}",
                metadata={"member_count": len(member_ids)},
                created_at=now,
            )
            settings = self._settings_response(self._ensure_settings(connection))
            lead = settings.coordinator_bot_id if settings.coordinator_bot_id in member_ids else None
            nodes = [item for item in settings.pipeline_bot_ids if item in member_ids]
            connection.execute(
                "INSERT INTO v2_group_orchestration VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (group_id, self.tenant_id, self.owner_actor_id, settings.default_collaboration_mode,
                 lead, json.dumps(nodes), settings.max_auto_turns, now),
            )
            row = self._fetch_conversation_row(connection, group_id)
            return self._conversation_from_row(connection, row)

    def update_group_members(
        self, conversation_id: str, payload: GroupMembersUpdateRequest
    ) -> ConversationResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            conv = self._fetch_conversation_row(connection, conversation_id)
            if conv["kind"] != "group":
                raise StudioValidationError("Members can only be modified on group conversations")
            member_ids = self._assert_bots_owned(connection, payload.member_bot_ids)
            connection.execute(
                "DELETE FROM v2_conversation_members "
                "WHERE conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (conversation_id, self.tenant_id, self.owner_actor_id),
            )
            for position, bot_id in enumerate(member_ids):
                connection.execute(
                    "INSERT INTO v2_conversation_members("
                    "conversation_id, bot_id, tenant_id, owner_actor_id, position, added_at"
                    ") VALUES (?, ?, ?, ?, ?, ?)",
                    (conversation_id, bot_id, self.tenant_id, self.owner_actor_id, position, now),
                )
            connection.execute(
                "UPDATE v2_conversations SET updated_at = ? "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (now, conversation_id, self.tenant_id, self.owner_actor_id),
            )
            self._record_audit(
                connection,
                event_type="studio.group.members_updated",
                resource_type="conversation",
                resource_id=conversation_id,
                summary="Updated group conversation members",
                metadata={"member_count": len(member_ids)},
                created_at=now,
            )
            row = self._fetch_conversation_row(connection, conversation_id)
            return self._conversation_from_row(connection, row)

    def list_messages(self, conversation_id: str, *, thread_root_id: str | None = None,
                      include_threads: bool = True) -> list[MessageResponse]:
        with self.db.connect() as connection:
            self._fetch_conversation_row(connection, conversation_id)
            sql = "SELECT * FROM v2_messages WHERE conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?"
            params = (conversation_id, self.tenant_id, self.owner_actor_id)
            if thread_root_id is not None:
                sql += " AND thread_root_id = ? AND visibility = 'thread_collapsed'"
                params += (thread_root_id,)
            elif not include_threads:
                sql += " AND visibility = 'primary'"
            rows = connection.execute(sql + " ORDER BY created_at ASC, rowid ASC", params).fetchall()
            return [self._message_from_row(row) for row in rows]

    def create_message(
        self, conversation_id: str, payload: MessageCreateRequest
    ) -> MessageResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            conv = self._fetch_conversation_row(connection, conversation_id)
            if payload.author_kind == "bot":
                assert payload.author_bot_id is not None
                member_row = connection.execute(
                    "SELECT bot_id FROM v2_conversation_members "
                    "WHERE conversation_id = ? AND bot_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (conversation_id, payload.author_bot_id, self.tenant_id, self.owner_actor_id),
                ).fetchone()
                if member_row is None and conv["direct_bot_id"] != payload.author_bot_id:
                    raise StudioValidationError(
                        "Bot author is not a member of the target conversation"
                    )
            if payload.artifact_id is not None:
                artifact_row = connection.execute(
                    "SELECT id FROM v2_artifacts "
                    "WHERE id = ? AND conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (payload.artifact_id, conversation_id, self.tenant_id, self.owner_actor_id),
                ).fetchone()
                if artifact_row is None:
                    raise StudioValidationError(
                        "Artifact does not belong to the target conversation"
                    )

            sanitized_steps = [
                _sanitize_audit_value(step.model_dump())
                for step in payload.steps
            ]
            attachments_payload = self.resolve_attachments(connection, payload.attachments)
            message_id = str(uuid4())
            # Natural-language messages never alter approval records.
            connection.execute(
                "INSERT INTO v2_messages("
                "id, conversation_id, tenant_id, owner_actor_id, author_kind, author_bot_id, "
                "text, badge, attachments_json, steps_json, artifact_id, approval_id, source_forward_id, created_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)",
                (
                    message_id,
                    conversation_id,
                    self.tenant_id,
                    self.owner_actor_id,
                    payload.author_kind,
                    payload.author_bot_id,
                    payload.text,
                    payload.badge,
                    json.dumps(attachments_payload, ensure_ascii=False),
                    json.dumps(sanitized_steps, ensure_ascii=False),
                    payload.artifact_id,
                    now,
                ),
            )
            connection.execute(
                "UPDATE v2_conversations SET updated_at = ? "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (now, conversation_id, self.tenant_id, self.owner_actor_id),
            )
            row = connection.execute(
                "SELECT * FROM v2_messages WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (message_id, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            assert row is not None
            return self._message_from_row(row)

    def get_direct_memory(self, conversation_id: str) -> MemoryResponse:
        with self.db.connect() as connection:
            conv = self._fetch_conversation_row(connection, conversation_id)
            if conv["kind"] != "dm":
                raise StudioValidationError(
                    "Direct memory is only available for direct conversations"
                )
            row = connection.execute(
                "SELECT content, updated_at FROM v2_direct_memories "
                "WHERE conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (conversation_id, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            return MemoryResponse(
                conversation_id=conversation_id,
                scope="dm",
                content=row["content"] if row is not None else "",
                updated_at=row["updated_at"] if row is not None else conv["updated_at"],
            )

    def put_direct_memory(
        self, conversation_id: str, payload: MemoryUpdateRequest
    ) -> MemoryResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            conv = self._fetch_conversation_row(connection, conversation_id)
            if conv["kind"] != "dm":
                raise StudioValidationError(
                    "Direct memory can only be written for direct conversations"
                )
            connection.execute(
                "INSERT INTO v2_direct_memories("
                "conversation_id, tenant_id, owner_actor_id, content, updated_at"
                ") VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(conversation_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at",
                (conversation_id, self.tenant_id, self.owner_actor_id, payload.content, now),
            )
            self._record_audit(
                connection,
                event_type="studio.memory.direct_updated",
                resource_type="direct_memory",
                resource_id=conversation_id,
                summary="Updated direct conversation memory",
                created_at=now,
            )
            return MemoryResponse(
                conversation_id=conversation_id,
                scope="dm",
                content=payload.content,
                updated_at=now,
            )

    def get_group_memory(self, conversation_id: str) -> MemoryResponse:
        with self.db.connect() as connection:
            conv = self._fetch_conversation_row(connection, conversation_id)
            if conv["kind"] != "group":
                raise StudioValidationError(
                    "Group memory is only available for group conversations"
                )
            row = connection.execute(
                "SELECT content, updated_at FROM v2_group_memories "
                "WHERE conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (conversation_id, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            return MemoryResponse(
                conversation_id=conversation_id,
                scope="group",
                content=row["content"] if row is not None else "",
                updated_at=row["updated_at"] if row is not None else conv["updated_at"],
            )

    def put_group_memory(
        self, conversation_id: str, payload: MemoryUpdateRequest
    ) -> MemoryResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            conv = self._fetch_conversation_row(connection, conversation_id)
            if conv["kind"] != "group":
                raise StudioValidationError(
                    "Group memory can only be written for group conversations"
                )
            connection.execute(
                "INSERT INTO v2_group_memories("
                "conversation_id, tenant_id, owner_actor_id, content, updated_at"
                ") VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(conversation_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at",
                (conversation_id, self.tenant_id, self.owner_actor_id, payload.content, now),
            )
            self._record_audit(
                connection,
                event_type="studio.memory.group_updated",
                resource_type="group_memory",
                resource_id=conversation_id,
                summary="Updated group conversation memory",
                created_at=now,
            )
            return MemoryResponse(
                conversation_id=conversation_id,
                scope="group",
                content=payload.content,
                updated_at=now,
            )

    def _artifact_from_row(
        self, connection: sqlite3.Connection, row: sqlite3.Row
    ) -> ArtifactResponse:
        version_rows = connection.execute(
            "SELECT * FROM v2_artifact_versions "
            "WHERE artifact_id = ? AND tenant_id = ? AND owner_actor_id = ? "
            "ORDER BY version_number ASC",
            (row["id"], self.tenant_id, self.owner_actor_id),
        ).fetchall()
        return ArtifactResponse(
            id=row["id"],
            conversation_id=row["conversation_id"],
            title=row["title"],
            active_version=int(row["active_version"]),
            versions=[
                ArtifactVersionResponse(
                    id=v["id"],
                    version_number=int(v["version_number"]),
                    version_label=v["version_label"],
                    content=v["content"],
                    instruction=v["instruction"],
                    created_at=v["created_at"],
                )
                for v in version_rows
            ],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def _fetch_artifact_row(
        self, connection: sqlite3.Connection, conversation_id: str, artifact_id: str
    ) -> sqlite3.Row:
        self._fetch_conversation_row(connection, conversation_id)
        row = connection.execute(
            "SELECT * FROM v2_artifacts "
            "WHERE id = ? AND conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
            (artifact_id, conversation_id, self.tenant_id, self.owner_actor_id),
        ).fetchone()
        if row is None:
            raise StudioNotFoundError("Artifact not found in conversation")
        return row

    def list_artifacts(self, conversation_id: str) -> list[ArtifactResponse]:
        with self.db.connect() as connection:
            self._fetch_conversation_row(connection, conversation_id)
            rows = connection.execute(
                "SELECT * FROM v2_artifacts "
                "WHERE conversation_id = ? AND tenant_id = ? AND owner_actor_id = ? "
                "ORDER BY updated_at DESC, created_at DESC",
                (conversation_id, self.tenant_id, self.owner_actor_id),
            ).fetchall()
            return [self._artifact_from_row(connection, row) for row in rows]

    def get_artifact(self, conversation_id: str, artifact_id: str) -> ArtifactResponse:
        with self.db.connect() as connection:
            row = self._fetch_artifact_row(connection, conversation_id, artifact_id)
            return self._artifact_from_row(connection, row)

    def create_artifact(
        self, conversation_id: str, payload: ArtifactCreateRequest
    ) -> ArtifactResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            self._fetch_conversation_row(connection, conversation_id)
            artifact_id = str(uuid4())
            version_id = str(uuid4())
            connection.execute(
                "INSERT INTO v2_artifacts("
                "id, conversation_id, tenant_id, owner_actor_id, title, active_version, created_at, updated_at"
                ") VALUES (?, ?, ?, ?, ?, 1, ?, ?)",
                (
                    artifact_id,
                    conversation_id,
                    self.tenant_id,
                    self.owner_actor_id,
                    payload.title,
                    now,
                    now,
                ),
            )
            connection.execute(
                "INSERT INTO v2_artifact_versions("
                "id, artifact_id, tenant_id, owner_actor_id, version_number, version_label, content, instruction, created_at"
                ") VALUES (?, ?, ?, ?, 1, 'v1', ?, ?, ?)",
                (
                    version_id,
                    artifact_id,
                    self.tenant_id,
                    self.owner_actor_id,
                    payload.content,
                    payload.instruction,
                    now,
                ),
            )
            self._record_audit(
                connection,
                event_type="studio.artifact.created",
                resource_type="artifact",
                resource_id=artifact_id,
                summary=f"Created artifact {payload.title} (v1)",
                created_at=now,
            )
            row = self._fetch_artifact_row(connection, conversation_id, artifact_id)
            return self._artifact_from_row(connection, row)

    def revise_artifact(
        self, conversation_id: str, artifact_id: str, payload: ArtifactReviseRequest
    ) -> ArtifactResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            current = self._fetch_artifact_row(connection, conversation_id, artifact_id)
            max_row = connection.execute(
                "SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM v2_artifact_versions "
                "WHERE artifact_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (artifact_id, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            next_version = int(max_row["max_ver"]) + 1 if max_row is not None else 1
            version_id = str(uuid4())
            connection.execute(
                "INSERT INTO v2_artifact_versions("
                "id, artifact_id, tenant_id, owner_actor_id, version_number, version_label, content, instruction, created_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    version_id,
                    artifact_id,
                    self.tenant_id,
                    self.owner_actor_id,
                    next_version,
                    f"v{next_version}",
                    payload.content,
                    payload.instruction,
                    now,
                ),
            )
            new_title = payload.title.strip() if payload.title else current["title"]
            connection.execute(
                "UPDATE v2_artifacts SET title = ?, active_version = ?, updated_at = ? "
                "WHERE id = ? AND conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (
                    new_title,
                    next_version,
                    now,
                    artifact_id,
                    conversation_id,
                    self.tenant_id,
                    self.owner_actor_id,
                ),
            )
            self._record_audit(
                connection,
                event_type="studio.artifact.revised",
                resource_type="artifact",
                resource_id=artifact_id,
                summary=f"Revised artifact to v{next_version}",
                metadata={"version_number": next_version},
                created_at=now,
            )
            row = self._fetch_artifact_row(connection, conversation_id, artifact_id)
            return self._artifact_from_row(connection, row)

    def select_artifact_version(
        self, conversation_id: str, artifact_id: str, payload: ArtifactSelectVersionRequest
    ) -> ArtifactResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            self._fetch_artifact_row(connection, conversation_id, artifact_id)
            version_row = connection.execute(
                "SELECT id FROM v2_artifact_versions "
                "WHERE artifact_id = ? AND version_number = ? AND tenant_id = ? AND owner_actor_id = ?",
                (artifact_id, payload.version_number, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            if version_row is None:
                raise StudioNotFoundError("Artifact version not found")
            connection.execute(
                "UPDATE v2_artifacts SET active_version = ?, updated_at = ? "
                "WHERE id = ? AND conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (
                    payload.version_number,
                    now,
                    artifact_id,
                    conversation_id,
                    self.tenant_id,
                    self.owner_actor_id,
                ),
            )
            row = self._fetch_artifact_row(connection, conversation_id, artifact_id)
            return self._artifact_from_row(connection, row)

    def preview_forward(self, payload: ForwardPreviewRequest) -> ForwardPreviewResponse:
        if payload.source_conversation_id == payload.target_conversation_id:
            raise StudioValidationError("Source and target conversations must differ")
        now_dt = datetime.now(timezone.utc)
        now = now_dt.isoformat()
        expires_at = (now_dt + FORWARD_CONFIRMATION_TTL).isoformat()
        with self.db.transaction(immediate=True) as connection:
            source_conv = self._fetch_conversation_row(connection, payload.source_conversation_id)
            if source_conv["kind"] != "dm":
                raise StudioValidationError(
                    "Forwarding is only allowed from a direct conversation"
                )
            target_conv = self._fetch_conversation_row(connection, payload.target_conversation_id)
            if target_conv["kind"] != "group":
                raise StudioValidationError(
                    "Forwarding target must be a group conversation"
                )
            source_msg = connection.execute(
                "SELECT * FROM v2_messages "
                "WHERE id = ? AND conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (
                    payload.source_message_id,
                    payload.source_conversation_id,
                    self.tenant_id,
                    self.owner_actor_id,
                ),
            ).fetchone()
            if source_msg is None:
                raise StudioNotFoundError("Source message not found in direct conversation")
            if source_msg["author_kind"] == "system" or not str(source_msg["text"]).strip():
                raise StudioValidationError("Only non-empty user or partner messages can be forwarded")

            preview_text = str(source_msg["text"])
            digest = _sha256_text(preview_text)
            confirmation_id = str(uuid4())
            connection.execute(
                "INSERT INTO v2_forward_confirmations("
                "id, tenant_id, owner_actor_id, source_conversation_id, source_message_id, "
                "target_conversation_id, preview_text, content_sha256, status, "
                "idempotency_key, result_message_id, expires_at, created_at, confirmed_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'previewed', NULL, NULL, ?, ?, NULL)",
                (
                    confirmation_id,
                    self.tenant_id,
                    self.owner_actor_id,
                    payload.source_conversation_id,
                    payload.source_message_id,
                    payload.target_conversation_id,
                    preview_text,
                    digest,
                    expires_at,
                    now,
                ),
            )
            self._record_audit(
                connection,
                event_type="studio.forward.previewed",
                resource_type="forward_confirmation",
                resource_id=confirmation_id,
                summary="Created two-step forward preview from DM to group",
                metadata={
                    "source_conversation_id": payload.source_conversation_id,
                    "target_conversation_id": payload.target_conversation_id,
                },
                created_at=now,
            )
            return ForwardPreviewResponse(
                confirmation_id=confirmation_id,
                source_conversation_id=payload.source_conversation_id,
                source_message_id=payload.source_message_id,
                target_conversation_id=payload.target_conversation_id,
                preview_text=preview_text,
                content_sha256=digest,
                status="previewed",
                expires_at=expires_at,
                excluded_fields=["attachments", "direct_memory", "execution_steps"],
            )

    def _mark_forward_expired(self, confirmation_id: str) -> None:
        with self.db.transaction(immediate=True) as connection:
            connection.execute(
                "UPDATE v2_forward_confirmations SET status = 'expired' "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ? AND status = 'previewed'",
                (confirmation_id, self.tenant_id, self.owner_actor_id),
            )

    def confirm_forward(
        self, confirmation_id: str, idempotency_key: str
    ) -> ForwardConfirmResponse:
        cleaned_key = idempotency_key.strip()
        if len(cleaned_key) < 8:
            raise StudioValidationError("idempotency_key must be at least 8 non-whitespace characters")
        now_dt = datetime.now(timezone.utc)
        now = now_dt.isoformat()
        expired_to_mark = False

        with self.db.transaction(immediate=True) as connection:
            conf = connection.execute(
                "SELECT * FROM v2_forward_confirmations "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (confirmation_id, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            if conf is None:
                raise StudioNotFoundError("Forward confirmation not found")

            status = conf["status"]
            if status == "confirmed":
                if (
                    conf["idempotency_key"] == cleaned_key
                    and conf["result_message_id"] is not None
                ):
                    msg_row = connection.execute(
                        "SELECT * FROM v2_messages WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                        (conf["result_message_id"], self.tenant_id, self.owner_actor_id),
                    ).fetchone()
                    if msg_row is not None:
                        return ForwardConfirmResponse(
                            confirmation_id=confirmation_id,
                            status="confirmed",
                            idempotent_replay=True,
                            message=self._message_from_row(msg_row),
                        )
                raise StudioConflictError(
                    "Forward confirmation has already been consumed with a different request"
                )
            if status == "cancelled":
                raise StudioConflictError("Forward confirmation has been cancelled")
            if status == "expired":
                raise StudioConflictError("Forward confirmation has expired")

            if now_dt > _parse_iso(conf["expires_at"]):
                expired_to_mark = True
            else:
                source_conv = connection.execute(
                    "SELECT kind FROM v2_conversations "
                    "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (conf["source_conversation_id"], self.tenant_id, self.owner_actor_id),
                ).fetchone()
                target_conv = connection.execute(
                    "SELECT kind FROM v2_conversations "
                    "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (conf["target_conversation_id"], self.tenant_id, self.owner_actor_id),
                ).fetchone()
                source_msg = connection.execute(
                    "SELECT text FROM v2_messages "
                    "WHERE id = ? AND conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (
                        conf["source_message_id"],
                        conf["source_conversation_id"],
                        self.tenant_id,
                        self.owner_actor_id,
                    ),
                ).fetchone()
                if (
                    source_conv is None
                    or source_conv["kind"] != "dm"
                    or target_conv is None
                    or target_conv["kind"] != "group"
                    or source_msg is None
                    or _sha256_text(str(source_msg["text"])) != conf["content_sha256"]
                ):
                    raise StudioConflictError(
                        "Source message or target group changed since forward preview"
                    )

                result_message_id = str(uuid4())
                # Write ONLY the previewed text; zero attachments, DM memories, or steps copied.
                connection.execute(
                    "INSERT INTO v2_messages("
                    "id, conversation_id, tenant_id, owner_actor_id, author_kind, author_bot_id, "
                    "text, badge, attachments_json, steps_json, artifact_id, approval_id, source_forward_id, created_at"
                    ") VALUES (?, ?, ?, ?, 'user', NULL, ?, ?, '[]', '[]', NULL, NULL, ?, ?)",
                    (
                        result_message_id,
                        conf["target_conversation_id"],
                        self.tenant_id,
                        self.owner_actor_id,
                        conf["preview_text"],
                        FORWARD_SYNC_BADGE,
                        confirmation_id,
                        now,
                    ),
                )
                connection.execute(
                    "UPDATE v2_conversations SET updated_at = ? "
                    "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (now, conf["target_conversation_id"], self.tenant_id, self.owner_actor_id),
                )
                connection.execute(
                    "UPDATE v2_forward_confirmations SET "
                    "status = 'confirmed', idempotency_key = ?, result_message_id = ?, confirmed_at = ? "
                    "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (
                        cleaned_key,
                        result_message_id,
                        now,
                        confirmation_id,
                        self.tenant_id,
                        self.owner_actor_id,
                    ),
                )
                self._record_audit(
                    connection,
                    event_type="studio.forward.confirmed",
                    resource_type="forward_confirmation",
                    resource_id=confirmation_id,
                    summary="Confirmed DM-to-group text forward",
                    metadata={
                        "target_conversation_id": conf["target_conversation_id"],
                        "result_message_id": result_message_id,
                    },
                    created_at=now,
                )
                msg_row = connection.execute(
                    "SELECT * FROM v2_messages WHERE id = ?",
                    (result_message_id,),
                ).fetchone()
                assert msg_row is not None
                return ForwardConfirmResponse(
                    confirmation_id=confirmation_id,
                    status="confirmed",
                    idempotent_replay=False,
                    message=self._message_from_row(msg_row),
                )

        if expired_to_mark:
            self._mark_forward_expired(confirmation_id)
            raise StudioConflictError("Forward confirmation has expired")
        raise StudioConflictError("Forward confirmation failed")  # pragma: no cover

    def cancel_forward(self, confirmation_id: str) -> dict[str, str]:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            conf = connection.execute(
                "SELECT status FROM v2_forward_confirmations "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (confirmation_id, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            if conf is None:
                raise StudioNotFoundError("Forward confirmation not found")
            if conf["status"] == "confirmed":
                raise StudioConflictError("Cannot cancel an already confirmed forward")
            if conf["status"] == "expired":
                raise StudioConflictError("Forward confirmation has already expired")
            if conf["status"] == "previewed":
                connection.execute(
                    "UPDATE v2_forward_confirmations SET status = 'cancelled' "
                    "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (confirmation_id, self.tenant_id, self.owner_actor_id),
                )
                self._record_audit(
                    connection,
                    event_type="studio.forward.cancelled",
                    resource_type="forward_confirmation",
                    resource_id=confirmation_id,
                    summary="Cancelled forward confirmation",
                    created_at=now,
                )
        return {"confirmation_id": confirmation_id, "status": "cancelled"}

    def _approval_from_row(self, row: sqlite3.Row) -> ApprovalResponse:
        return ApprovalResponse(
            id=row["id"],
            conversation_id=row["conversation_id"],
            message_id=row["message_id"],
            action_type=row["action_type"],
            **{key: row[key] for key in ("run_id", "turn_index", "bot_id", "matched_rule_key", "tool_name", "args_preview", "expires_at")},
            summary=row["summary"],
            risk_level=row["risk_level"],
            status=row["status"],
            decided_by_actor_id=row["decided_by_actor_id"],
            decided_at=row["decided_at"],
            created_at=row["created_at"],
        )

    def list_approvals(self, conversation_id: str) -> list[ApprovalResponse]:
        with self.db.connect() as connection:
            self._fetch_conversation_row(connection, conversation_id)
            rows = connection.execute(
                "SELECT * FROM v2_approvals "
                "WHERE conversation_id = ? AND tenant_id = ? AND owner_actor_id = ? "
                "ORDER BY created_at DESC",
                (conversation_id, self.tenant_id, self.owner_actor_id),
            ).fetchall()
            return [self._approval_from_row(row) for row in rows]

    def create_approval(
        self, conversation_id: str, payload: ApprovalCreateRequest
    ) -> ApprovalResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            self._fetch_conversation_row(connection, conversation_id)
            if payload.message_id is not None:
                msg = connection.execute(
                    "SELECT id FROM v2_messages "
                    "WHERE id = ? AND conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (payload.message_id, conversation_id, self.tenant_id, self.owner_actor_id),
                ).fetchone()
                if msg is None:
                    raise StudioValidationError(
                        "Referenced message does not belong to the target conversation"
                    )
            approval_id = str(uuid4())
            connection.execute(
                "INSERT INTO v2_approvals("
                "id, tenant_id, owner_actor_id, conversation_id, message_id, action_type, "
                "summary, risk_level, status, decided_by_actor_id, decided_at, created_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?)",
                (
                    approval_id,
                    self.tenant_id,
                    self.owner_actor_id,
                    conversation_id,
                    payload.message_id,
                    payload.action_type,
                    payload.summary,
                    payload.risk_level,
                    now,
                ),
            )
            if payload.message_id is not None:
                connection.execute(
                    "UPDATE v2_messages SET approval_id = ? "
                    "WHERE id = ? AND conversation_id = ? AND tenant_id = ? AND owner_actor_id = ?",
                    (
                        approval_id,
                        payload.message_id,
                        conversation_id,
                        self.tenant_id,
                        self.owner_actor_id,
                    ),
                )
            self._record_audit(
                connection,
                event_type="studio.approval.created",
                resource_type="approval",
                resource_id=approval_id,
                summary=f"Created pending manual approval ({payload.action_type})",
                metadata={"conversation_id": conversation_id, "risk_level": payload.risk_level},
                created_at=now,
            )
            row = connection.execute(
                "SELECT * FROM v2_approvals WHERE id = ?",
                (approval_id,),
            ).fetchone()
            assert row is not None
            return self._approval_from_row(row)

    def decide_approval(
        self, approval_id: str, payload: ApprovalDecideRequest
    ) -> ApprovalResponse:
        now = _now()
        with self.db.transaction(immediate=True) as connection:
            row = connection.execute(
                "SELECT * FROM v2_approvals WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (approval_id, self.tenant_id, self.owner_actor_id),
            ).fetchone()
            if row is None:
                raise StudioNotFoundError("Approval request not found")

            if row["run_id"] is not None:
                raise StudioValidationError("Run approval must use the orchestration workflow")
            current_status = row["status"]
            if current_status == payload.decision:
                return self._approval_from_row(row)
            if current_status != "pending":
                raise StudioConflictError(
                    f"Approval has already been decided as '{current_status}'"
                )

            connection.execute(
                "UPDATE v2_approvals SET status = ?, decided_by_actor_id = ?, decided_at = ? "
                "WHERE id = ? AND tenant_id = ? AND owner_actor_id = ?",
                (
                    payload.decision,
                    self.owner_actor_id,
                    now,
                    approval_id,
                    self.tenant_id,
                    self.owner_actor_id,
                ),
            )
            self._record_audit(
                connection,
                event_type="studio.approval.decided",
                resource_type="approval",
                resource_id=approval_id,
                summary=f"Manual approval {payload.decision}",
                metadata={"decision": payload.decision, "conversation_id": row["conversation_id"]},
                created_at=now,
            )
            updated = connection.execute(
                "SELECT * FROM v2_approvals WHERE id = ?",
                (approval_id,),
            ).fetchone()
            assert updated is not None
            return self._approval_from_row(updated)
