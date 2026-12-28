from contextlib import closing
from pathlib import Path
import sqlite3

import pytest

from test_backup_restore import _script_module


def _values(database):
    with closing(sqlite3.connect(database)) as db:
        return db.execute("SELECT note FROM notes ORDER BY rowid").fetchall()


def test_backup_fails_without_recreating_database_moved_after_listing(tmp_path, monkeypatch):
    backup = _script_module("backup")
    restore = _script_module("restore")
    data = tmp_path / "data"
    data.mkdir()
    source = data / "personal_ai_os.db"
    with closing(sqlite3.connect(source)) as db:
        db.execute("CREATE TABLE notes (note TEXT)")
        db.execute("INSERT INTO notes VALUES ('keep me')")
        db.commit()
    output = tmp_path / "backups"
    prior = backup.build_backup(data, output)
    prior_bytes = prior.read_bytes()
    moved = tmp_path / "moved.db"
    original_walk = backup.os.walk

    def move_after_listing(*args, **kwargs):
        for root, dirs, files in original_walk(*args, **kwargs):
            if Path(root) == data and source.name in files:
                source.rename(moved)
            yield root, dirs, files

    with monkeypatch.context() as patch:
        patch.setattr(backup.os, "walk", move_after_listing)
        with pytest.raises(sqlite3.OperationalError):
            backup.build_backup(data, output)

    assert not source.exists()
    assert _values(moved) == [("keep me",)]
    assert list(output.iterdir()) == [prior]
    assert prior.read_bytes() == prior_bytes
    restored = tmp_path / "restored"
    restore.restore(prior, restored)
    assert _values(restored / source.name) == [("keep me",)]


def test_backup_reads_committed_wal_on_escaped_source_path(tmp_path):
    backup = _script_module("backup")
    restore = _script_module("restore")
    data = tmp_path / "space # 百分%23"
    data.mkdir()
    source = data / "core #%.sqlite3"
    with closing(sqlite3.connect(source)) as writer:
        assert writer.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
        writer.execute("CREATE TABLE notes (note TEXT)")
        writer.commit()
        writer.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        writer.execute("INSERT INTO notes VALUES ('committed in WAL')")
        writer.commit()
        writer.execute("INSERT INTO notes VALUES ('uncommitted')")
        assert Path(str(source) + "-wal").stat().st_size > 0
        archive = backup.build_backup(data, tmp_path / "backups")
        writer.rollback()
    restored = tmp_path / "restored"
    restore.restore(archive, restored)
    assert _values(restored / source.name) == [("committed in WAL",)]
