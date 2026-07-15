<#
.SYNOPSIS
  Stop the chat stack started by start.ps1.

.DESCRIPTION
  Terminates the backend (tsx) and frontend (vite) dev servers for THIS repo,
  then stops the Docker containers. Postgres data persists in the pgdata volume.

  By default containers are stopped (fast to restart). Use -Down to also remove
  the containers (the named data volume still persists).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\stop.ps1
  powershell -ExecutionPolicy Bypass -File scripts\stop.ps1 -Down
#>
param(
  [switch]$Down
)

$ErrorActionPreference = "Continue"
$root = Split-Path $PSScriptRoot -Parent
$rootPattern = [regex]::Escape($root)

function Info($msg) { Write-Host "[stop] $msg" -ForegroundColor Cyan }

# 1. Dev servers - match node processes running tsx/vite from within THIS repo
# only, so unrelated node processes are never touched.
$procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine -match $rootPattern -and $_.CommandLine -match 'tsx|vite' }

if ($procs) {
  foreach ($p in $procs) {
    Info "Stopping dev server PID $($p.ProcessId)"
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
} else {
  Info "No backend/frontend dev servers found."
}

# 2. Containers
$compose = Join-Path $root "docker-compose.yml"
docker info 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) {
  if ($Down) {
    Info "Removing Postgres + Redis containers (data volume persists)..."
    docker compose -f $compose down | Out-Null
  } else {
    Info "Stopping Postgres + Redis containers..."
    docker compose -f $compose stop | Out-Null
  }
} else {
  Info "Docker engine not running - nothing to stop."
}

Info "Done. Data is preserved; restart with scripts\start.ps1."
