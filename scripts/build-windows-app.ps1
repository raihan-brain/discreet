<#
.SYNOPSIS
  Build the native Windows desktop app (Tauri) with one command.

.DESCRIPTION
  Idempotent - safe to re-run. Refreshes PATH (so a Rust toolchain installed
  earlier in the same terminal session is actually visible), installs app/
  dependencies if needed, then runs the production Tauri build. Prints the
  path to the resulting installer(s) on success.

  Requires: Node.js >= 22, a Rust toolchain (rustc/cargo) on PATH, and the
  MSVC C++ build tools (Visual Studio Build Tools "Desktop development with
  C++" workload). This only builds the app - it does not need Docker/
  Postgres/Redis/the backend running; those are only needed to actually use
  the app afterward.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build-windows-app.ps1
#>

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$appDir = Join-Path $root "app"

function Info($msg) { Write-Host "[build] $msg" -ForegroundColor Cyan }
function Warn($msg) { Write-Host "[build] $msg" -ForegroundColor Yellow }

# A Rust toolchain installed via winget/rustup earlier in this terminal
# session won't be visible to child processes until PATH is re-read from
# the registry - refresh it here instead of requiring a fresh terminal.
$env:Path = [System.Environment]::GetEnvironmentVariable("Path", "User") + ";" +
            [System.Environment]::GetEnvironmentVariable("Path", "Machine")

Info "Checking for the Rust toolchain..."
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
  throw "cargo not found on PATH. Install it with: winget install --id Rustlang.Rustup -e"
}
$cargoVersion = & cargo --version
if ($LASTEXITCODE -ne 0) {
  throw "cargo is on PATH but failed to run (exit $LASTEXITCODE). If Windows " +
        "Smart App Control is enforcing, it silently blocks unsigned " +
        "rustc.exe/rustc_driver DLLs at launch with no crash dialog or " +
        "event-log entry - check with:`n" +
        "  (Get-ItemProperty HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy).VerifiedAndReputablePolicyState`n" +
        "1 means it's enforcing. See CLAUDE.md 'Known gotchas' for the fix."
}
Info "Rust OK: $cargoVersion"

Push-Location $appDir
try {
  Info "Installing app dependencies (npm install)..."
  npm install
  if ($LASTEXITCODE -ne 0) { throw "npm install failed (exit $LASTEXITCODE)." }

  Info "Building the native Windows app (npm run tauri build)..."
  Info "First build compiles Rust from scratch - can take several minutes."
  npm run tauri build
  if ($LASTEXITCODE -ne 0) { throw "npm run tauri build failed (exit $LASTEXITCODE)." }
} finally {
  Pop-Location
}

$bundleDir = Join-Path $appDir "src-tauri\target\release\bundle"
$installers = Get-ChildItem -Path $bundleDir -Recurse -Include "*.msi", "*.exe" -ErrorAction SilentlyContinue

Write-Host ""
if ($installers) {
  Info "Build complete. Installer(s):"
  foreach ($f in $installers) { Write-Host "  $($f.FullName)" -ForegroundColor Green }
} else {
  Warn "Build finished but no installer was found under $bundleDir - check the output above for errors."
}
