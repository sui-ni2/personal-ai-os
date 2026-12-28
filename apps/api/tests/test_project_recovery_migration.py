from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
from threading import Event

import pytest
from fastapi.testclient import TestClient

from personal_ai_os.main import create_app
from personal_ai_os.project_recovery import ProjectRecoveryService


RECOVERY = "/api/projects/general/recovery"
CONTROL = "/api/projects/general/control-center"
MARKER = "INSERT INTO PROJECT_RECOVERY_SCHEMA_MIGRATIONS"


@pytest.mark.parametrize("paths", [(RECOVERY, RECOVERY), (RECOVERY, CONTROL)])
def test_concurrent_first_open_serializes_recovery_migration(runtime, monkeypatch, paths):
    """Both requests reach actual SQLite with independent connections.

    Pause the first before writing the migration receipt. Without a transaction
    the second also sees the migration as unapplied and tries the same insert.
    With a transaction the second attempts to reserve the writer before reading
    migration metadata. Wake the first at either boundary; no timing sleeps.
    """
    service = ProjectRecoveryService(runtime.database)
    path = service._storage_path("general")
    assert not path.exists()
    original = sqlite3.connect
    first_at_receipt, second_at_boundary = Event(), Event()
    traced = []
    connection_number = 0

    class ObservedConnection(sqlite3.Connection):
        def execute(self, sql, *args, **kwargs):
            normalized = sql.strip().upper()
            if self.ordinal == 1 and normalized.startswith(MARKER):
                first_at_receipt.set()
                if not second_at_boundary.wait(8):
                    raise AssertionError("Second connection did not reach migration boundary")
            if self.ordinal == 2 and (
                normalized == "BEGIN IMMEDIATE" or normalized.startswith(MARKER)
            ):
                second_at_boundary.set()
            try:
                return super().execute(sql, *args, **kwargs)
            except sqlite3.Error as exc:
                traced.append(str(exc))
                raise

    def connect(database, *args, **kwargs):
        nonlocal connection_number
        if Path(database) != path:
            return original(database, *args, **kwargs)
        conn = original(database, *args, factory=ObservedConnection, **kwargs)
        connection_number += 1
        conn.ordinal = connection_number
        return conn

    with TestClient(create_app(runtime=runtime), raise_server_exceptions=False) as client:
        monkeypatch.setattr(sqlite3, "connect", connect)
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(client.get, paths[0])
            try:
                assert first_at_receipt.wait(8)
                second = pool.submit(client.get, paths[1])
                results = [first.result(timeout=15), second.result(timeout=15)]
            finally:
                second_at_boundary.set()
        assert connection_number == 2
        assert [r.status_code for r in results] == [200, 200], traced
        assert not traced
        for response, url in zip(results, paths):
            payload = response.json()
            if url == CONTROL:
                payload = payload["recovery"]
            assert payload["status"] == "clean"
            assert not payload["recovery_available"]

    with closing(original(path)) as conn:
        marker = conn.execute(
            "SELECT version, applied_at FROM project_recovery_schema_migrations"
        ).fetchall()
        assert len(marker) == 1 and marker[0][0] == 1 and marker[0][1]
        assert conn.execute("SELECT COUNT(*) FROM recovery_sessions").fetchone() == (0,)
        assert conn.execute(
            "SELECT name FROM sqlite_master WHERE type='index' "
            "AND name='recovery_sessions_status_updated'"
        ).fetchone() == ("recovery_sessions_status_updated",)
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)


def test_failed_migration_rolls_back_schema_and_retries(client, runtime, monkeypatch):
    service = ProjectRecoveryService(runtime.database)
    path = service._storage_path("general")
    original = sqlite3.connect
    assert not path.exists()

    class FailingConnection(sqlite3.Connection):
        def execute(self, sql, *args, **kwargs):
            if sql.strip().upper().startswith(MARKER):
                raise sqlite3.OperationalError("synthetic failure before receipt insert")
            return super().execute(sql, *args, **kwargs)

    def connect(database, *args, **kwargs):
        if Path(database) != path:
            return original(database, *args, **kwargs)
        return original(database, *args, factory=FailingConnection, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", connect)
        with pytest.raises(sqlite3.OperationalError, match="synthetic failure"):
            client.get(RECOVERY)

    # New schema and receipt are all-or-nothing, including on a failed first
    # open. SQLite may leave an empty database file; that is safe to retry.
    with closing(original(path)) as conn:
        assert conn.execute(
            "SELECT name FROM sqlite_master WHERE name IN "
            "('project_recovery_schema_migrations','recovery_sessions','recovery_sessions_status_updated')"
        ).fetchall() == []
    assert client.get(RECOVERY).status_code == 200
    assert client.post(f"{RECOVERY}/sessions").status_code == 201
    with closing(original(path)) as conn:
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert conn.execute("SELECT version FROM project_recovery_schema_migrations").fetchall() == [(1,)]
        assert conn.execute("SELECT version FROM recovery_sessions").fetchall() == [(1,)]


def test_reopening_existing_recovery_preserves_receipt_and_session(client, runtime):
    service = ProjectRecoveryService(runtime.database)
    path = service._storage_path("general")
    assert client.get(RECOVERY).json()["status"] == "clean"
    started = client.post(f"{RECOVERY}/sessions")
    assert started.status_code == 201
    with closing(sqlite3.connect(path)) as conn:
        marker = conn.execute("SELECT * FROM project_recovery_schema_migrations").fetchall()
        session = conn.execute("SELECT * FROM recovery_sessions").fetchall()
    for _ in range(3):
        response = client.get(RECOVERY)
        assert response.status_code == 200
        assert response.json()["session_id"] == started.json()["session_id"]
        assert response.json()["recovery_version"] == 1
    with closing(sqlite3.connect(path)) as conn:
        assert conn.execute("SELECT * FROM project_recovery_schema_migrations").fetchall() == marker
        assert conn.execute("SELECT * FROM recovery_sessions").fetchall() == session
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)


def test_preexisting_unrecorded_schema_preserves_session_when_migration_retries(client, runtime):
    service = ProjectRecoveryService(runtime.database)
    path = service._storage_path("general")
    assert client.get(RECOVERY).status_code == 200
    assert client.post(f"{RECOVERY}/sessions").status_code == 201
    # Represent a preexisting partial migration in an isolated synthetic DB,
    # keeping actual session table and data exactly as they were.
    with closing(sqlite3.connect(path)) as conn:
        with conn:
            session = conn.execute("SELECT * FROM recovery_sessions").fetchall()
            conn.execute("DELETE FROM project_recovery_schema_migrations")
    assert client.get(RECOVERY).status_code == 200
    with closing(sqlite3.connect(path)) as conn:
        assert conn.execute("SELECT * FROM recovery_sessions").fetchall() == session
        assert conn.execute("SELECT version FROM project_recovery_schema_migrations").fetchall() == [(1,)]
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)


def test_ready_schema_read_does_not_need_writer_lock(client, runtime, monkeypatch):
    service = ProjectRecoveryService(runtime.database)
    path = service._storage_path("general")
    assert client.get(RECOVERY).status_code == 200
    original = sqlite3.connect

    def connect(database, *args, **kwargs):
        if Path(database) == path:
            kwargs["timeout"] = 0.1
        return original(database, *args, **kwargs)

    # A separate connection can reserve the writer without preventing a
    # current-schema GET from reading the last committed recovery metadata.
    with closing(original(path)) as writer:
        writer.execute("BEGIN IMMEDIATE")
        monkeypatch.setattr(sqlite3, "connect", connect)
        assert client.get(RECOVERY).json()["status"] == "clean"
