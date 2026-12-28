"""The actual backup/restore CLIs must not lose an imported file or publish a partial ZIP."""

from __future__ import annotations

import os
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

from test_backup_restore import _script_module


SCRIPTS = Path(__file__).resolve().parents[3] / "scripts"


@pytest.mark.parametrize(
    ("stamp", "stored_year"),
    [(1, 1980), (4_440_000_000, 2107), (1_750_000_000, 2025)],
    ids=["before-1980", "after-2107", "ordinary"],
)
def test_imported_attachment_roundtrips_at_zip_timestamp_bounds(tmp_path, stamp, stored_year):
    data = tmp_path / "data"
    data.mkdir()
    asset = data / "imported-note.txt"
    payload = b"synthetic import with preserved bytes\x00\xff"
    asset.write_bytes(payload)
    try:
        os.utime(asset, (stamp, stamp))
    except (OSError, OverflowError):
        pytest.skip("filesystem cannot represent this fixture timestamp")
    if abs(asset.stat().st_mtime - stamp) > 1:
        pytest.skip("filesystem clipped this fixture timestamp")
    out = tmp_path / "backups"
    result = subprocess.run(
        [sys.executable, str(SCRIPTS / "backup-data.py"), "--data-dir", str(data), "--output-dir", str(out)],
        capture_output=True, text=True,
    )
    assert result.returncode == 0, result.stderr
    archive = next(out.glob("*.zip"))
    assert str(archive) == result.stdout.strip()
    with zipfile.ZipFile(archive) as bundle:
        assert bundle.getinfo(f"data/{asset.name}").date_time[0] == stored_year
        assert bundle.testzip() is None
    dest = tmp_path / "restored"
    subprocess.run([sys.executable, str(SCRIPTS / "restore-data.py"), str(archive), "--data-dir", str(dest)], check=True)
    assert (dest / asset.name).read_bytes() == payload
    assert abs(asset.stat().st_mtime - stamp) <= 1


@pytest.mark.parametrize("fault", ["write", "verify"])
@pytest.mark.parametrize("existing", [False, True], ids=["first", "after-good"])
def test_failed_archive_never_appears_as_a_completed_backup(tmp_path, monkeypatch, fault, existing):
    backup = _script_module("backup")
    restore = _script_module("restore")
    data = tmp_path / "data"
    data.mkdir()
    asset = data / "fixture.bin"
    asset.write_bytes(b"prior state")
    out = tmp_path / "backups"
    prior = backup.build_backup(data, out) if existing else None
    prior_zip = prior.read_bytes() if prior else None
    asset.write_bytes(b"changed state")
    write = zipfile.ZipFile.write

    def write_fault(self, filename, arcname=None, *args, **kwargs):
        if arcname == "data/fixture.bin":
            raise OSError("simulated write failure")
        return write(self, filename, arcname, *args, **kwargs)

    def verify_fault(self):
        raise OSError("simulated verification failure")

    with monkeypatch.context() as patch:
        if fault == "write":
            patch.setattr(zipfile.ZipFile, "write", write_fault)
        else:
            patch.setattr(zipfile.ZipFile, "testzip", verify_fault)
        with pytest.raises(OSError, match="simulated"):
            backup.build_backup(data, out)
    assert list(out.iterdir()) == ([prior] if prior else [])
    if prior is None:
        return
    assert prior.read_bytes() == prior_zip
    dest = tmp_path / "restore"
    restore.restore(prior, dest)
    assert (dest / asset.name).read_bytes() == b"prior state"
