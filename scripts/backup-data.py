from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import tempfile
import zipfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4


def snapshot_database(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    # Never create a database that disappeared after os.walk listed it. Preserve
    # SQLite's normal journal recovery, and treat URI delimiters as filename data.
    source_uri = f"file:{quote(os.fsencode(source), safe='')}?mode=rw"
    with closing(sqlite3.connect(source_uri, uri=True)) as source_db, closing(
        sqlite3.connect(destination)
    ) as destination_db:
        source_db.backup(destination_db)
        destination_db.commit()


def _raise_walk_error(error: OSError) -> None:
    # os.walk skips unreadable directories by default, which would publish an incomplete backup.
    raise OSError(error.errno, "Cannot read a backup source directory; check filesystem access") from None


def build_backup(data_dir: Path, output_dir: Path) -> Path:
    data_dir = data_dir.resolve()
    output_dir = output_dir.resolve()
    if not data_dir.is_dir():
        raise SystemExit(f"Data directory does not exist: {data_dir}")
    if output_dir == data_dir or output_dir.is_relative_to(data_dir):
        raise SystemExit(
            f"Output directory must not be the same as or inside the data directory: {output_dir}"
        )
    output_dir.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    archive = output_dir / f"personal-ai-os-data-{timestamp}-{uuid4().hex}.zip"
    with tempfile.TemporaryDirectory(prefix="personal-ai-os-backup-") as temporary:
        staging = Path(temporary) / "data"
        staging.mkdir()
        for root, directories, files in os.walk(data_dir, onerror=_raise_walk_error, followlinks=False):
            directory = Path(root)
            directories[:] = [name for name in directories if not (directory / name).is_symlink()]
            staged_dir = staging / directory.relative_to(data_dir)
            staged_dir.mkdir(parents=True, exist_ok=True)
            for name in files:
                source = directory / name
                if source.is_symlink():
                    continue
                destination = staged_dir / name
                try:
                    if source.suffix.lower() in {".db", ".sqlite", ".sqlite3"}:
                        snapshot_database(source, destination)
                    elif not name.endswith(("-wal", "-shm", "-journal")):
                        shutil.copy2(source, destination)
                except OSError as error:
                    raise OSError(error.errno, "Cannot stage a backup file; check filesystem access") from None
        manifest = {
            "format": "personal-ai-os-data-backup-v1",
            "created_at": datetime.now(timezone.utc).isoformat(),
            "source_name": data_dir.name,
        }
        (Path(temporary) / "manifest.json").write_text(
            json.dumps(manifest, indent=2), encoding="utf-8"
        )
        # Stage on the destination filesystem: a failed ZIP may still have a valid
        # directory and manifest, and must never be offered as a completed backup.
        with tempfile.TemporaryDirectory(prefix=".paos-backup-", dir=output_dir) as publication:
            pending = Path(publication) / "pending.zip"
            with zipfile.ZipFile(
                pending, "x", compression=zipfile.ZIP_DEFLATED, strict_timestamps=False
            ) as bundle:
                bundle.write(staging, "data/")
                for item in Path(temporary).rglob("*"):
                    if item.is_file():
                        bundle.write(item, item.relative_to(temporary).as_posix())
            with zipfile.ZipFile(pending) as bundle:
                if bundle.testzip() is not None or "manifest.json" not in bundle.namelist():
                    raise SystemExit("Backup verification failed")
            # Reserve exclusively only after verification, so replace cannot
            # overwrite an existing recovery point even on a name collision.
            archive.touch(exist_ok=False)
            try:
                pending.replace(archive)
            except OSError:
                archive.unlink(missing_ok=True)
                raise
    return archive


def main() -> None:
    parser = argparse.ArgumentParser(description="Create a consistent Personal AI OS data backup")
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("--output-dir", type=Path, default=Path("backups"))
    args = parser.parse_args()
    print(build_backup(args.data_dir, args.output_dir))


if __name__ == "__main__":
    main()
