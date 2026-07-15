<#
.SYNOPSIS
  Start the whole chat stack: Postgres + Redis (Docker), backend, frontend.

.DESCRIPTION
  Idempotent - safe to re-run. Ensures the Docker engine is up, starts the
  database + cache containers, bootstraps server/.env if missing, then launches
  the backend and frontend dev servers.

  By default each dev server opens in its own window so you see live logs.
  Use -Background to run them detached with logs written to scripts/logs/.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\start.ps1
  powershell -ExecutionPolicy Bypass -File scripts\start.ps1 -Background
#>
param(
  [switch]$Background
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$dockerDesktop = "C:\Program Files\Docker\Docker\Docker Desktop.exe"

function Info($msg) { Write-Host "[start] $msg" -ForegroundColor Cyan }
function Warn($msg) { Write-Host "[start] $msg" -ForegroundColor Yellow }

# 1. Docker engine
docker info 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  if (Test-Path $dockerDesktop) {
    Info "Docker engine not running - launching Docker Desktop..."
    Start-Process $dockerDesktop
    $deadline = (Get-Date).AddSeconds(120)
    while ((Get-Date) -lt $deadline) {
      Start-Sleep -Seconds 4
      docker info 2>$null | Out-Null
      if ($LASTEXITCODE -eq 0) { break }
    }
  }
  docker info 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Docker engine is not available. Start Docker Desktop and retry." }
}
Info "Docker engine is up."

# 2. Database + cache
Info "Starting Postgres + Redis..."
docker compose -f (Join-Path $root "docker-compose.yml") up -d postgres redis | Out-Null

Info "Waiting for Postgres to be healthy..."
$deadline = (Get-Date).AddSeconds(60)
$status = ""
while ((Get-Date) -lt $deadline) {
  $status = docker inspect --format "{{.State.Health.Status}}" chat-postgres-1 2>$null
  if ($status -eq "healthy") { break }
  Start-Sleep -Seconds 2
}
if ($status -ne "healthy") { Warn "Postgres not healthy yet - the backend will retry on boot." }

# 3. Bootstrap server/.env
$envFile = Join-Path $root "server\.env"
if (-not (Test-Path $envFile)) {
  Info "Creating server/.env from .env.example..."
  Copy-Item (Join-Path $root "server\.env.example") $envFile
}

# 4. Backend + frontend
$serverDir = Join-Path $root "server"
$appDir = Join-Path $root "app"

if ($Background) {
  # npm is a .cmd, which Start-Process can't exec with redirection - wrap each
  # dev server in powershell.exe (a real exe) and redirect all streams to a log.
  $logDir = Join-Path $PSScriptRoot "logs"
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $serverLog = Join-Path $logDir "server.log"
  $appLog = Join-Path $logDir "app.log"
  Info "Starting backend (logs: scripts\logs\server.log)..."
  Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -ArgumentList `
    "-NoProfile","-Command","Set-Location '$serverDir'; npm run dev *>&1 | Out-File -Encoding utf8 '$serverLog'"
  Info "Starting frontend (logs: scripts\logs\app.log)..."
  Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -ArgumentList `
    "-NoProfile","-Command","Set-Location '$appDir'; npm run dev *>&1 | Out-File -Encoding utf8 '$appLog'"
} else {
  Info "Opening backend + frontend dev-server windows..."
  Start-Process powershell -ArgumentList "-NoExit","-Command","Set-Location '$serverDir'; npm run dev"
  Start-Process powershell -ArgumentList "-NoExit","-Command","Set-Location '$appDir'; npm run dev"
}

Write-Host ""
Info "Stack starting up:"
Write-Host "  Frontend : http://localhost:5173" -ForegroundColor Green
Write-Host "  Backend  : http://127.0.0.1:8787  (health: /healthz)" -ForegroundColor Green
Write-Host "  Postgres : localhost:5432   Redis: localhost:6380" -ForegroundColor Green
Write-Host ""
Info "Stop everything with:  powershell -ExecutionPolicy Bypass -File scripts\stop.ps1"
