from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import zipfile
from pathlib import Path

import pytest


REPO_ROOT = Path(__file__).resolve().parents[3]
INSTALLER = REPO_ROOT / "scripts" / "install-windows-distribution.ps1"
WINDOWS_CONTRACT_AVAILABLE = INSTALLER.exists() and shutil.which("powershell.exe") is not None

pytestmark = pytest.mark.skipif(
    not WINDOWS_CONTRACT_AVAILABLE,
    reason="Windows distribution contract requires install-windows-distribution.ps1 and powershell.exe",
)


def _package(path: Path, *, valid_hash: bool = True) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    application = path / "application.zip"
    with zipfile.ZipFile(application, "w") as archive:
        archive.writestr("compose.yaml", "services: {}\n")
    digest = hashlib.sha256(application.read_bytes()).hexdigest()
    manifest = {
        "format": "personal-ai-os-windows-distribution-v1",
        "version": "fixture-1",
        "application_sha256": digest if valid_hash else "0" * 64,
        "migration_version": 8,
        "backup_compatibility": "personal-ai-os-data-backup-v1",
        "signing_status": "SIGNING_EXTERNAL_NOT_CONFIGURED",
    }
    manifest_path = path / "personal-ai-os-release.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    package = path / "personal-ai-os-windows-fixture.zip"
    with zipfile.ZipFile(package, "w") as archive:
        archive.write(application, "application.zip")
        archive.write(manifest_path, "personal-ai-os-release.json")
    return package


def _run(*arguments: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(INSTALLER), *arguments],
        text=True,
        capture_output=True,
        check=False,
        timeout=30,
    )


def test_windows_distribution_check_only_accepts_hashed_unicode_and_space_path(tmp_path: Path) -> None:
    package = _package(tmp_path / "release")
    install_path = tmp_path / "安装 空间"
    completed = _run(
        "-Action", "Install", "-PackagePath", str(package), "-InstallPath", str(install_path), "-CheckOnly"
    )
    assert completed.returncode == 0, completed.stderr
    assert "Verification" in completed.stdout and "PASS" in completed.stdout
    assert not (install_path / "installation.json").exists()


def test_windows_distribution_check_only_rejects_checksum_mismatch_without_creating_installation(tmp_path: Path) -> None:
    package = _package(tmp_path / "mismatch", valid_hash=False)
    install_path = tmp_path / "must remain empty"
    completed = _run(
        "-Action", "Install", "-PackagePath", str(package), "-InstallPath", str(install_path), "-CheckOnly"
    )
    assert completed.returncode != 0
    assert "hash" in (completed.stderr + completed.stdout).lower()
    assert not (install_path / "installation.json").exists()


def test_windows_distribution_refuses_rollback_without_snapshot_before_docker_access(tmp_path: Path) -> None:
    install_path = tmp_path / "fixture install"
    completed = _run("-Action", "Rollback", "-InstallPath", str(install_path), "-NoLaunch")
    assert completed.returncode != 0
    assert "No rollback application snapshot is available" in (completed.stderr + completed.stdout)


@pytest.mark.parametrize("reject", [False, True])
def test_offline_rollback_switches_only_after_restore(tmp_path, monkeypatch, reject):
    import os

    root = tmp_path / "test install"
    previous = root / "backups" / "old"
    previous.mkdir(parents=True)
    (previous / "compose.yaml").write_text("services: {}")
    (root / "app/scripts").mkdir(parents=True)
    (root / "app/scripts/restore-data.py").write_text("# mock")
    (root / "app/compose.yaml").write_text("services: {}")
    archive = root / "backups/snapshot.zip"
    archive.write_bytes(b"fixture")
    (root / "installation.json").write_text(json.dumps(dict(
        available_version="new", migration_version=6, backup_compatibility="v1", signing_status="unsigned"
    )))
    (root / "update-state.json").write_text(json.dumps(dict(
        previous_application_path=str(previous), previous_version="old", previous_migration_version=5,
        rollback_available=True, data_backup=str(archive)
    )))
    log = tmp_path / "commands.txt"
    fake = tmp_path / "docker.cmd"
    fake.write_text('@echo off\necho %* >> "%TEST_COMMAND_LOG%"\n'
                    'if "%REJECT%"=="no" exit /b 0\necho %* | findstr /C:"--empty-volume" >nul && exit /b 2\n'
                    'exit /b 0\n')
    monkeypatch.setenv("PATH", str(tmp_path) + os.pathsep + os.environ["PATH"])
    monkeypatch.setenv("TEST_COMMAND_LOG", str(log))
    monkeypatch.setenv("REJECT", "yes" if reject else "no")
    monkeypatch.setenv("TEST_INSTALLER", str(INSTALLER))
    monkeypatch.setenv("TEST_ROOT", str(root))
    result = subprocess.run([
        "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
        'if ((Get-Command docker).Source -ne $env:TEST_DOCKER) { exit 88 }; '
        'function Invoke-RestMethod { return @{status="ok"} }; '
        '& $env:TEST_INSTALLER -Action Rollback -InstallPath $env:TEST_ROOT'
    ], env={**os.environ, "TEST_DOCKER": str(fake)}, capture_output=True, timeout=30)
    calls = log.read_text()
    assert calls.index(" down") < calls.index("--empty-volume")
    switch = root / "recovery-volume.json"
    assert archive.read_bytes() == b"fixture"
    if reject:
        assert result.returncode != 0 and not switch.exists() and " up " not in calls
    else:
        assert result.returncode == 0, result.stderr
        assert calls.index("--empty-volume") < calls.index(" up ")
        assert "recovery-volume.json" in calls.split(" up ")[0].splitlines()[-1]
        assert json.loads(switch.read_text())["volumes"]["personal_ai_os_data"]["name"].startswith("personal-ai-os-recovery-")
        assert json.loads((root / "installation.json").read_text())["migration_version"] == 5
