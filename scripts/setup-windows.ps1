param(
    [switch]$CheckOnly,
    [switch]$SkipSmoke,
    [ValidateNotNullOrEmpty()][string]$PythonPath
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repoRoot

function Assert-LastExitCode {
    param([string]$Step)
    if ($LASTEXITCODE -ne 0) {
        throw "$Step failed with exit code $LASTEXITCODE."
    }
}

if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) {
    throw "This bootstrap is for Windows. Use the manual setup instructions on other platforms."
}

$requiredFiles = @(
    ".env.example",
    "requirements-dev.txt",
    "package.json",
    "pnpm-lock.yaml",
    "scripts/release-provider-smoke.py"
)
foreach ($relativePath in $requiredFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $repoRoot $relativePath))) {
        throw "Missing required repository file: $relativePath"
    }
}

$pythonPrefix = @()
if ($PSBoundParameters.ContainsKey("PythonPath")) {
    if (-not (Test-Path -LiteralPath $PythonPath -PathType Leaf) -or [IO.Path]::GetExtension($PythonPath) -ne ".exe") {
        throw "PythonPath must identify an existing Python executable (.exe)."
    }
    $pythonExe = (Get-Item -LiteralPath $PythonPath).FullName
} else {
    $pythonCommand = Get-Command py -ErrorAction SilentlyContinue
    if ($pythonCommand) {
        $pythonExe = $pythonCommand.Source
        $pythonPrefix = @("-3")
    } else {
        $pythonCommand = Get-Command python -ErrorAction SilentlyContinue
        if (-not $pythonCommand) {
            throw "Python 3.11+ is required. Install Python, reopen the terminal, and run this script again."
        }
        $pythonExe = $pythonCommand.Source
    }
}

$versionProbe = "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')"
$pythonProbeArgs = @() + $pythonPrefix + @("-c", $versionProbe)
$pythonVersionText = (& $pythonExe @pythonProbeArgs).Trim()
Assert-LastExitCode "Python version check"
try {
    $pythonVersion = [version]$pythonVersionText
} catch {
    throw "Could not parse Python version: $pythonVersionText"
}
if ($pythonVersion.Major -ne 3 -or $pythonVersion.Minor -lt 11) {
    throw "Python 3.11+ is required; found $pythonVersionText."
}

$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    throw "Node.js 22.19.0 or newer is required. Install Node.js 24, reopen the terminal, and run this script again."
}
$nodeVersionText = (& $nodeCommand.Source --version).Trim().TrimStart("v")
Assert-LastExitCode "Node.js version check"
try {
    $nodeVersion = [version]$nodeVersionText
} catch {
    throw "Could not parse Node.js version: $nodeVersionText"
}
if ($nodeVersion -lt [version]"22.19.0") {
    throw "Node.js 22.19.0 or newer is required; found v$nodeVersionText. Node.js 24 is recommended."
}

$pnpmCommand = Get-Command pnpm -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$pnpmPrefix = @()
if (-not $pnpmCommand) {
    $pnpmCommand = Get-Command corepack -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $pnpmPrefix = @("pnpm")
}
if (-not $pnpmCommand) {
    throw "pnpm 11 or Corepack is required. Install one, reopen the terminal, and run this script again."
}
$pnpmVersionOutput = & $pnpmCommand.Source @pnpmPrefix --version
Assert-LastExitCode "pnpm version check"
$pnpmVersionText = ([string]$pnpmVersionOutput).Trim()
try {
    $pnpmVersion = [version]$pnpmVersionText
} catch {
    throw "Could not parse pnpm version: $pnpmVersionText"
}
if ($pnpmVersion.Major -ne 11) {
    throw "pnpm 11 is required to match this repository's package-manager line; found $pnpmVersionText."
}
if ($pnpmVersionText -ne "11.16.0") {
    Write-Warning "Repository packageManager is pinned to pnpm 11.16.0; found $pnpmVersionText. Continuing within pnpm 11."
}

Write-Host "[PASS] Windows prerequisites: Python $pythonVersionText, Node.js v$nodeVersionText, pnpm $pnpmVersionText"

if ($CheckOnly) {
    Write-Host "[PASS] Check-only mode completed without changing the working tree or installing dependencies."
    exit 0
}

$envPath = Join-Path $repoRoot ".env"
if (-not (Test-Path -LiteralPath $envPath)) {
    Copy-Item -LiteralPath (Join-Path $repoRoot ".env.example") -Destination $envPath
    Write-Host "Created .env from .env.example. No provider credential was added."
} else {
    Write-Host "Existing .env preserved; it was not overwritten."
}

$venvPath = Join-Path $repoRoot ".venv"
$venvPython = Join-Path $venvPath "Scripts\python.exe"
if (-not (Test-Path -LiteralPath $venvPython)) {
    $venvArgs = @() + $pythonPrefix + @("-m", "venv", ".venv")
    & $pythonExe @venvArgs
    Assert-LastExitCode "Virtual environment creation"
    Write-Host "Created .venv."
} else {
    Write-Host "Existing .venv preserved."
}

if ($PSBoundParameters.ContainsKey("PythonPath")) {
    $venvVersion = & $venvPython -c $versionProbe
    Assert-LastExitCode "Virtual environment Python version check"
    if ($venvVersion -ne $pythonVersionText) {
        throw "The .venv uses Python $venvVersion, not the selected $pythonVersionText. The environment was not replaced."
    }
    Write-Host "[PASS] Virtual environment uses selected Python $venvVersion."
}

& $venvPython -m pip install -r requirements-dev.txt
Assert-LastExitCode "Python dependency installation"

& $pnpmCommand.Source @pnpmPrefix install --frozen-lockfile
Assert-LastExitCode "JavaScript dependency installation"

if (-not $SkipSmoke) {
    & $venvPython scripts/release-provider-smoke.py --provider openai --no-key-only
    Assert-LastExitCode "No-key readiness check"
}

Write-Host ""
Write-Host "Setup complete. No paid provider model call was made by this bootstrap."
Write-Host "Start the API in terminal 1:  .\scripts\dev-api.ps1"
Write-Host "Start the web app in terminal 2: .\scripts\dev-web.ps1"
Write-Host "Then open http://localhost:3000"
