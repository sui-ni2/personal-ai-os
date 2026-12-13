from __future__ import annotations

import sqlite3
from collections.abc import Callable
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from .db import MigrationSafetyError, _statements


def _utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


V2_MIGRATIONS: list[tuple[int, str]] = [
    (
        1,
        """
        CREATE TABLE IF NOT EXISTS v2_avatars (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            content_type TEXT NOT NULL,
            byte_size INTEGER NOT NULL CHECK(byte_size > 0),
            sha256 TEXT NOT NULL,
            storage_relpath TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS v2_avatars_owner_created
            ON v2_avatars(tenant_id, owner_actor_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS v2_bots (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            name TEXT NOT NULL,
            name_normalized TEXT NOT NULL,
            engine_id TEXT NOT NULL,
            model_label TEXT NOT NULL,
            role_title TEXT NOT NULL DEFAULT '',
            signature TEXT NOT NULL DEFAULT '',
            style_key TEXT NOT NULL DEFAULT 'warm',
            private_prompt TEXT NOT NULL DEFAULT '',
            avatar_kind TEXT NOT NULL DEFAULT 'default'
                CHECK(avatar_kind IN ('default', 'preset', 'image')),
            avatar_preset TEXT,
            avatar_asset_id TEXT REFERENCES v2_avatars(id) ON DELETE SET NULL,
            is_default INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(tenant_id, owner_actor_id, name_normalized)
        );
        CREATE INDEX IF NOT EXISTS v2_bots_owner_created
            ON v2_bots(tenant_id, owner_actor_id, created_at ASC);

        CREATE TABLE IF NOT EXISTS v2_conversations (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('dm', 'group')),
            name TEXT NOT NULL,
            direct_bot_id TEXT REFERENCES v2_bots(id) ON DELETE CASCADE,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS v2_conversations_unique_dm_bot
            ON v2_conversations(tenant_id, owner_actor_id, direct_bot_id)
            WHERE kind = 'dm' AND direct_bot_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS v2_conversations_owner_updated
            ON v2_conversations(tenant_id, owner_actor_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS v2_conversation_members (
            conversation_id TEXT NOT NULL REFERENCES v2_conversations(id) ON DELETE CASCADE,
            bot_id TEXT NOT NULL REFERENCES v2_bots(id) ON DELETE CASCADE,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            position INTEGER NOT NULL DEFAULT 0,
            added_at TEXT NOT NULL,
            PRIMARY KEY(conversation_id, bot_id)
        );
        CREATE INDEX IF NOT EXISTS v2_conversation_members_owner_bot
            ON v2_conversation_members(tenant_id, owner_actor_id, bot_id);

        CREATE TABLE IF NOT EXISTS v2_messages (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL REFERENCES v2_conversations(id) ON DELETE CASCADE,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            author_kind TEXT NOT NULL CHECK(author_kind IN ('user', 'bot', 'system')),
            author_bot_id TEXT REFERENCES v2_bots(id) ON DELETE SET NULL,
            text TEXT NOT NULL,
            badge TEXT,
            attachments_json TEXT NOT NULL DEFAULT '[]',
            steps_json TEXT NOT NULL DEFAULT '[]',
            artifact_id TEXT,
            approval_id TEXT,
            source_forward_id TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS v2_messages_owner_conversation_created
            ON v2_messages(tenant_id, owner_actor_id, conversation_id, created_at ASC);

        CREATE TABLE IF NOT EXISTS v2_direct_memories (
            conversation_id TEXT PRIMARY KEY REFERENCES v2_conversations(id) ON DELETE CASCADE,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            content TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS v2_group_memories (
            conversation_id TEXT PRIMARY KEY REFERENCES v2_conversations(id) ON DELETE CASCADE,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            content TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS v2_artifacts (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL REFERENCES v2_conversations(id) ON DELETE CASCADE,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            title TEXT NOT NULL,
            active_version INTEGER NOT NULL DEFAULT 1 CHECK(active_version >= 1),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS v2_artifacts_owner_conversation
            ON v2_artifacts(tenant_id, owner_actor_id, conversation_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS v2_artifact_versions (
            id TEXT PRIMARY KEY,
            artifact_id TEXT NOT NULL REFERENCES v2_artifacts(id) ON DELETE CASCADE,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            version_number INTEGER NOT NULL CHECK(version_number >= 1),
            version_label TEXT NOT NULL,
            content TEXT NOT NULL,
            instruction TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            UNIQUE(artifact_id, version_number)
        );

        CREATE TABLE IF NOT EXISTS v2_forward_confirmations (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            source_conversation_id TEXT NOT NULL REFERENCES v2_conversations(id) ON DELETE CASCADE,
            source_message_id TEXT NOT NULL REFERENCES v2_messages(id) ON DELETE CASCADE,
            target_conversation_id TEXT NOT NULL REFERENCES v2_conversations(id) ON DELETE CASCADE,
            preview_text TEXT NOT NULL,
            content_sha256 TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('previewed', 'confirmed', 'cancelled', 'expired')),
            idempotency_key TEXT,
            result_message_id TEXT REFERENCES v2_messages(id) ON DELETE SET NULL,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL,
            confirmed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS v2_forward_confirmations_owner_status
            ON v2_forward_confirmations(tenant_id, owner_actor_id, status, expires_at);

        CREATE TABLE IF NOT EXISTS v2_approvals (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            conversation_id TEXT NOT NULL REFERENCES v2_conversations(id) ON DELETE CASCADE,
            message_id TEXT REFERENCES v2_messages(id) ON DELETE SET NULL,
            action_type TEXT NOT NULL,
            summary TEXT NOT NULL,
            risk_level TEXT NOT NULL CHECK(risk_level IN ('low', 'medium', 'high')),
            status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'deferred')),
            decided_by_actor_id TEXT,
            decided_at TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS v2_approvals_owner_conversation_status
            ON v2_approvals(tenant_id, owner_actor_id, conversation_id, status);

        CREATE TABLE IF NOT EXISTS v2_audit_events (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            event_type TEXT NOT NULL,
            resource_type TEXT NOT NULL,
            resource_id TEXT NOT NULL,
            summary TEXT NOT NULL,
            metadata_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS v2_audit_events_owner_created
            ON v2_audit_events(tenant_id, owner_actor_id, created_at DESC);
        """,
    ),
    (
        2,
        """
        ALTER TABLE v2_bots ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1));
        ALTER TABLE v2_bots ADD COLUMN archived_at TEXT;
        ALTER TABLE v2_bots ADD COLUMN avatar_shape TEXT NOT NULL DEFAULT 'squircle' CHECK(avatar_shape IN ('circle', 'squircle'));
        ALTER TABLE v2_bots ADD COLUMN avatar_tone TEXT NOT NULL DEFAULT 'inherit' CHECK(avatar_tone IN ('inherit', 'neutral', 'accent', 'info', 'success', 'muted'));
        ALTER TABLE v2_bots ADD COLUMN duties_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE v2_bots ADD COLUMN output_standards_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE v2_bots ADD COLUMN stop_rules_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE v2_bots ADD COLUMN execution_policy TEXT NOT NULL DEFAULT 'ask' CHECK(execution_policy IN ('ask', 'never', 'always'));
        ALTER TABLE v2_bots ADD COLUMN binding_json TEXT;
        ALTER TABLE v2_bots ADD COLUMN capabilities_json TEXT NOT NULL DEFAULT '{"deep_think":false,"web":false,"canvas":false,"connectors":false}';
        ALTER TABLE v2_bots ADD COLUMN trigger_modes_json TEXT NOT NULL DEFAULT '["mention","coordinator_dispatch"]';
        ALTER TABLE v2_bots ADD COLUMN is_coordinator INTEGER NOT NULL DEFAULT 0 CHECK(is_coordinator IN (0, 1));
        ALTER TABLE v2_bots ADD COLUMN routine_spec_json TEXT;
        ALTER TABLE v2_bots ADD COLUMN pinned_in_nav INTEGER NOT NULL DEFAULT 0 CHECK(pinned_in_nav IN (0, 1));
        CREATE TABLE v2_bot_tool_policies (
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            bot_id TEXT NOT NULL REFERENCES v2_bots(id),
            source TEXT NOT NULL CHECK(source IN ('builtin','mcp')),
            connector_id TEXT NOT NULL DEFAULT '',
            tool_name TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
            policy_override TEXT CHECK(policy_override IN ('ask','never','always')),
            updated_by_actor_id TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            CHECK((source = 'builtin' AND connector_id = '') OR (source = 'mcp' AND connector_id != '')),
            PRIMARY KEY (tenant_id, owner_actor_id, bot_id, source, connector_id, tool_name)
        );
        CREATE TABLE v2_studio_settings (
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            default_collaboration_mode TEXT NOT NULL DEFAULT 'coordinator' CHECK(default_collaboration_mode IN ('coordinator','pipeline','mention')),
            max_auto_turns INTEGER NOT NULL DEFAULT 6 CHECK(max_auto_turns BETWEEN 1 AND 12),
            coordinator_bot_id TEXT REFERENCES v2_bots(id),
            pipeline_bot_ids_json TEXT NOT NULL DEFAULT '[]',
            nav_items_json TEXT NOT NULL DEFAULT '["chat","bots","groups","artifacts"]',
            updated_at TEXT NOT NULL,
            PRIMARY KEY (tenant_id, owner_actor_id)
        );
        """,
    ),
    (
        3,
        """
        ALTER TABLE v2_messages ADD COLUMN run_id TEXT;
        ALTER TABLE v2_messages ADD COLUMN turn_index INTEGER;
        ALTER TABLE v2_messages ADD COLUMN parent_message_id TEXT;
        ALTER TABLE v2_messages ADD COLUMN thread_root_id TEXT;
        ALTER TABLE v2_messages ADD COLUMN thread_kind TEXT NOT NULL DEFAULT 'main' CHECK(thread_kind IN ('main','bot_thread','handoff'));
        ALTER TABLE v2_messages ADD COLUMN visibility TEXT NOT NULL DEFAULT 'primary' CHECK(visibility IN ('primary','thread_collapsed'));
        ALTER TABLE v2_messages ADD COLUMN group_key TEXT;
        ALTER TABLE v2_messages ADD COLUMN status_cue TEXT CHECK(status_cue IN ('planning','thinking','handoff','awaiting_approval','stopped'));
        ALTER TABLE v2_messages ADD COLUMN triggered_by TEXT CHECK(triggered_by IN ('user','mention','coordinator','pipeline','routine'));
        ALTER TABLE v2_approvals ADD COLUMN run_id TEXT;
        ALTER TABLE v2_approvals ADD COLUMN turn_index INTEGER;
        ALTER TABLE v2_approvals ADD COLUMN bot_id TEXT;
        ALTER TABLE v2_approvals ADD COLUMN matched_rule_key TEXT;
        ALTER TABLE v2_approvals ADD COLUMN tool_name TEXT;
        ALTER TABLE v2_approvals ADD COLUMN args_preview TEXT;
        ALTER TABLE v2_approvals ADD COLUMN args_sha256 TEXT;
        ALTER TABLE v2_approvals ADD COLUMN expires_at TEXT;
        CREATE INDEX v2_messages_thread_lookup ON v2_messages(tenant_id, owner_actor_id, conversation_id, thread_root_id, created_at, id);
        CREATE TABLE v2_group_orchestration (
            conversation_id TEXT PRIMARY KEY REFERENCES v2_conversations(id), tenant_id TEXT NOT NULL, owner_actor_id TEXT NOT NULL,
            mode TEXT NOT NULL CHECK(mode IN ('coordinator','pipeline','mention')), coordinator_bot_id TEXT REFERENCES v2_bots(id),
            pipeline_bot_ids_json TEXT NOT NULL DEFAULT '[]', max_turns INTEGER NOT NULL CHECK(max_turns BETWEEN 1 AND 12), updated_at TEXT NOT NULL
        );
        CREATE TABLE v2_orchestration_runs (
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, owner_actor_id TEXT NOT NULL,
            conversation_id TEXT NOT NULL REFERENCES v2_conversations(id), root_message_id TEXT NOT NULL REFERENCES v2_messages(id),
            idempotency_key TEXT, request_sha256 TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('coordinator','pipeline','mention')),
            max_turns INTEGER NOT NULL CHECK(max_turns BETWEEN 1 AND 12), current_turn INTEGER NOT NULL DEFAULT 0 CHECK(current_turn BETWEEN 0 AND max_turns),
            status TEXT NOT NULL CHECK(status IN ('queued','running','awaiting_approval','completed','max_turns_reached','aborted','failed')),
            abort_requested INTEGER NOT NULL DEFAULT 0 CHECK(abort_requested IN (0,1)), active_bot_id TEXT,
            status_text TEXT NOT NULL DEFAULT '', pending_approval_id TEXT, resume_state_json TEXT NOT NULL,
            worker_id TEXT, next_event_seq INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX v2_orchestration_active_room ON v2_orchestration_runs(tenant_id,owner_actor_id,conversation_id)
            WHERE status IN ('queued','running','awaiting_approval');
        CREATE UNIQUE INDEX v2_orchestration_idempotency ON v2_orchestration_runs(tenant_id,owner_actor_id,conversation_id,idempotency_key)
            WHERE idempotency_key IS NOT NULL;
        CREATE TABLE v2_orchestration_turns (
            run_id TEXT NOT NULL REFERENCES v2_orchestration_runs(id), turn_index INTEGER NOT NULL CHECK(turn_index >= 1),
            tenant_id TEXT NOT NULL, owner_actor_id TEXT NOT NULL, bot_id TEXT NOT NULL REFERENCES v2_bots(id),
            role TEXT NOT NULL CHECK(role IN ('coordinator_plan','specialist','pipeline_step','mention_reply','coordinator_summary')),
            status TEXT NOT NULL CHECK(status IN ('queued','running','awaiting_approval','completed','aborted','failed')),
            input_message_id TEXT, result_message_id TEXT, approval_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            PRIMARY KEY(run_id,turn_index)
        );
        """,
    ),
    (
        4,
        """
        CREATE TABLE IF NOT EXISTS v2_media (
            id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            owner_actor_id TEXT NOT NULL,
            content_type TEXT NOT NULL,
            byte_size INTEGER NOT NULL CHECK(byte_size > 0),
            sha256 TEXT NOT NULL,
            storage_relpath TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS v2_media_owner_created
            ON v2_media(tenant_id, owner_actor_id, created_at DESC);

        DROP INDEX IF EXISTS v2_conversations_unique_dm_bot;
        CREATE INDEX IF NOT EXISTS v2_conversations_dm_bot_updated
            ON v2_conversations(tenant_id, owner_actor_id, direct_bot_id, updated_at DESC)
            WHERE kind = 'dm' AND direct_bot_id IS NOT NULL;
        """,
    ),
]

_V2_MIGRATION_MARKERS: dict[int, tuple[str, ...]] = {
    1: (
        "v2_avatars",
        "v2_bots",
        "v2_conversations",
        "v2_conversation_members",
        "v2_messages",
        "v2_direct_memories",
        "v2_group_memories",
        "v2_artifacts",
        "v2_artifact_versions",
        "v2_forward_confirmations",
        "v2_approvals",
        "v2_audit_events",
    ),
    2: (
        "v2_bots.enabled", "v2_bots.archived_at", "v2_bots.avatar_shape", "v2_bots.avatar_tone",
        "v2_bots.duties_json", "v2_bots.output_standards_json", "v2_bots.stop_rules_json",
        "v2_bots.execution_policy", "v2_bots.binding_json", "v2_bots.capabilities_json",
        "v2_bots.trigger_modes_json", "v2_bots.is_coordinator", "v2_bots.routine_spec_json",
        "v2_bots.pinned_in_nav", "v2_bot_tool_policies", "v2_studio_settings",
    ),
    3: (
        "v2_messages.run_id",
        "v2_messages.turn_index",
        "v2_messages.parent_message_id",
        "v2_messages.thread_root_id",
        "v2_messages.thread_kind",
        "v2_messages.visibility",
        "v2_messages.group_key",
        "v2_messages.status_cue",
        "v2_messages.triggered_by",
        "v2_approvals.run_id",
        "v2_approvals.turn_index",
        "v2_approvals.bot_id",
        "v2_approvals.matched_rule_key",
        "v2_approvals.tool_name",
        "v2_approvals.args_preview",
        "v2_approvals.args_sha256",
        "v2_approvals.expires_at",
        "v2_group_orchestration",
        "v2_orchestration_runs",
        "v2_orchestration_turns",
    ),
    4: ("v2_media",),
}


class StudioV2Database:
    """Isolated, tenant-and-owner-scoped SQLite store for Studio V2 entities."""

    def __init__(
        self,
        path: Path,
        *,
        tenant_id: str = "local",
        owner_actor_id: str = "local-owner",
        migration_failure_hook: Callable[[int, str], None] | None = None,
        sqlite_timeout_seconds: float = 10.0,
    ) -> None:
        self.path = path
        self.tenant_id = tenant_id
        self.owner_actor_id = owner_actor_id
        self._migration_failure_hook = migration_failure_hook
        self._sqlite_timeout_seconds = sqlite_timeout_seconds

    def _open_connection(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(
            self.path,
            timeout=self._sqlite_timeout_seconds,
            isolation_level=None,
        )
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute(f"PRAGMA busy_timeout = {int(self._sqlite_timeout_seconds * 1000)}")
        return connection

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        """Yield a read/auto-commit connection with foreign keys enabled."""
        connection = self._open_connection()
        try:
            yield connection
        finally:
            connection.close()

    @contextmanager
    def transaction(self, *, immediate: bool = True) -> Iterator[sqlite3.Connection]:
        """Run a block inside an explicit SQLite transaction (BEGIN IMMEDIATE by default)."""
        connection = self._open_connection()
        try:
            connection.execute("BEGIN IMMEDIATE" if immediate else "BEGIN")
            yield connection
            connection.execute("COMMIT")
        except Exception:
            if connection.in_transaction:
                connection.execute("ROLLBACK")
            raise
        finally:
            connection.close()

    def _marker_exists(self, connection: sqlite3.Connection, marker: str) -> bool:
        if "." not in marker:
            return bool(
                connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
                    (marker,),
                ).fetchone()
            )
        table, column = marker.split(".", maxsplit=1)
        columns = connection.execute(f"PRAGMA table_info({table})").fetchall()
        return any(row["name"] == column for row in columns)

    def _assert_no_partial_migration(self, connection: sqlite3.Connection, applied: set[int]) -> None:
        for version, markers in _V2_MIGRATION_MARKERS.items():
            present = [self._marker_exists(connection, marker) for marker in markers]
            if any(present) and version not in applied:
                raise MigrationSafetyError(
                    f"Refusing to continue: Studio V2 migration v{version} has schema changes without its committed receipt. "
                    "Restore the backup created before the interrupted migration."
                )
            if version in applied and not all(present):
                raise MigrationSafetyError(
                    f"Refusing to continue: Studio V2 migration v{version} is recorded but its schema markers are incomplete."
                )

    def _checkpoint(self, version: int, phase: str) -> None:
        if self._migration_failure_hook is not None:
            self._migration_failure_hook(version, phase)

    def migrate(self) -> None:
        """Create or safely upgrade the Studio V2 SQLite schema."""
        existed_before = self.path.exists() and self.path.stat().st_size > 0
        with self.connect() as connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.execute(
                "CREATE TABLE IF NOT EXISTS schema_migrations "
                "(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)"
            )
            applied = {
                row["version"]
                for row in connection.execute("SELECT version FROM schema_migrations")
            }
            self._assert_no_partial_migration(connection, applied)
        pending = [(version, sql) for version, sql in V2_MIGRATIONS if version not in applied]
        if not pending:
            return
        if existed_before:
            timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            backup_path = self.path.with_name(
                f"{self.path.name}.backup-before-v{pending[0][0]}-{timestamp}"
            )
            with sqlite3.connect(self.path) as source, sqlite3.connect(backup_path) as target:
                source.backup(target)
        try:
            with self.transaction(immediate=True) as connection:
                for version, sql in pending:
                    self._checkpoint(version, "before_schema")
                    for statement in _statements(sql):
                        connection.execute(statement)
                        self._checkpoint(version, "after_statement")
                    self._checkpoint(version, "before_receipt")
                    connection.execute(
                        "INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)",
                        (version, _utc_iso()),
                    )
                    self._checkpoint(version, "after_receipt")
        except MigrationSafetyError:
            raise
        except Exception as exc:
            raise MigrationSafetyError(
                "Studio V2 migration failed before commit; schema was rolled back."
            ) from exc
