# Backup and move to another computer

Personal AI OS keeps runtime state under `PERSONAL_AI_OS_DATA_DIR` (normally `data`).
Provider keys and access passwords are host secrets and are deliberately excluded from every
backup and transfer archive.

The canonical core database is always `PERSONAL_AI_OS_DATA_DIR/personal_ai_os.db`.
Backup and restore preserve that file together with the rest of the data directory. Doctor reads
that canonical location; if it finds the former diagnostic-only `personal-ai-os.db` name instead,
it reports it as legacy without moving or deleting user data.

## Create a consistent data backup

The backup command uses SQLite's online backup API, so it can snapshot a running local database
without copying WAL or journal files directly:

```powershell
.\.venv\Scripts\python.exe .\scripts\backup-data.py --data-dir .\data --output-dir .\backups
```

Keep the resulting ZIP somewhere separate from the computer. The repository ignores `backups/`.
Each backup has a timestamp and unique suffix; repeated runs keep earlier archives intact.
A completed ZIP is published only after the archive is closed and verified. An archive-name
collision fails rather than overwriting a backup. ZIP timestamps are limited to 1980–2107;
imported files outside that range retain their contents but their timestamp in the archive
is clipped to the nearest ZIP boundary. Empty data directories also
produce a restorable backup. The archive format remains `personal-ai-os-data-backup-v1`, and
existing backups remain compatible with the restore command.

## Restore safely

Stop the API before restoring. The restore command verifies the archive, rejects unsafe paths,
and moves any existing data directory aside instead of deleting it:

```powershell
.\.venv\Scripts\python.exe .\scripts\restore-data.py .\backups\personal-ai-os-data-<timestamp>-<unique-suffix>.zip --data-dir .\data
```

## Make one transfer package

After committing the desired source state:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\export-transfer-package.ps1
```

The generated archive contains the committed source plus a verified data backup. It does not
contain `.env`, model keys, access passwords, browser state, virtual environments, build caches,
or Git history.

On the destination computer, extract it, recreate `.venv`, install Python and pnpm dependencies,
restore the ZIP in `transfer-data/`, and enter secrets in that computer's environment or hosting
secret store. Never send model keys inside the transfer package.
