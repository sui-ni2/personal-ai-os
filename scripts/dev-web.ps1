$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repoRoot
$pnpmCommand = Get-Command pnpm -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($pnpmCommand) {
    & $pnpmCommand.Source --filter @personal-ai-os/web dev @args
} else {
    $corepackCommand = Get-Command corepack -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $corepackCommand) {
        throw "pnpm or Corepack is required to start the web app."
    }
    & $corepackCommand.Source pnpm --filter @personal-ai-os/web dev @args
}
exit $LASTEXITCODE
