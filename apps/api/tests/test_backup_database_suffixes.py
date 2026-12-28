"""Exercise both user-facing CLIs while a project database has committed changes in WAL."""

from contextlib import closing
from pathlib import Path
import sqlite3
import subprocess
import sys
import zipfile

import pytest


SCRIPTS = Path(__file__).resolve().parents[3] / "scripts"


@pytest.mark.parametrize("suffix", [".DB", ".Sqlite", ".SQLITE3", ".db"])
def test_live_project_db_roundtrips_committed_rows_regardless_of_extension_case(tmp_path, suffix):
    data, output, restored = (tmp_path / name for name in ("data", "backups", "restored"))
    project = data / "projects" / "journal"
    project.mkdir(parents=True)
    source = project / f"Research{suffix}"
    with closing(sqlite3.connect(source)) as writer:
        assert writer.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
        writer.execute("PRAGMA wal_autocheckpoint=0")
        writer.execute("CREATE TABLE notes (value TEXT)")
        writer.execute("INSERT INTO notes VALUES ('earlier')")
        writer.commit()
        assert writer.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0] == 0
        writer.execute("INSERT INTO notes VALUES ('latest committed')")
        writer.commit()
        writer.execute("INSERT INTO notes VALUES ('draft not committed')")
        assert Path(str(source) + "-wal").stat().st_size > 0
        backup = subprocess.run(
            [sys.executable, str(SCRIPTS / "backup-data.py"), "--data-dir", str(data), "--output-dir", str(output)],
            check=True, capture_output=True, text=True,
        )
        archive = Path(backup.stdout.strip())
        with zipfile.ZipFile(archive) as bundle:
            assert bundle.testzip() is None
            assert not any(name.endswith(("-wal", "-shm", "-journal")) for name in bundle.namelist())
        writer.rollback()
    subprocess.run(
        [sys.executable, str(SCRIPTS / "restore-data.py"), str(archive), "--data-dir", str(restored)],
        check=True, capture_output=True,
    )
    result = restored / source.relative_to(data)
    assert result.is_file()
    with closing(sqlite3.connect(result)) as db:
        assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert db.execute("SELECT value FROM notes ORDER BY rowid").fetchall() == [
            ("earlier",), ("latest committed",)
        ]
