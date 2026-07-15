# reset-dev.ps1 — Borra DB, uploads y cola Redis para reiniciar pruebas desde cero.
# Uso: .\reset-dev.ps1          (pide confirmación)
#      .\reset-dev.ps1 -Force   (sin confirmación)

param([switch]$Force)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# ── Leer .env ────────────────────────────────────────────────────────────────
$envFile = Join-Path $PSScriptRoot '.env'
if (-not (Test-Path $envFile)) {
    Write-Error ".env no encontrado en $PSScriptRoot"
    exit 1
}

$envVars = @{}
Get-Content $envFile | ForEach-Object {
    if ($_ -match '^\s*([^#][^=]+?)\s*=\s*(.*)\s*$') {
        $envVars[$Matches[1]] = $Matches[2]
    }
}

$dbUser     = $envVars['DB_USER']
$dbPassword = $envVars['DB_PASSWORD']
$dbHost     = $envVars['DB_HOST']
$dbPort     = $envVars['DB_PORT']
$dbName     = $envVars['DB_NAME']
$storagePath = $envVars['STORAGE_PATH']
$redisPassword = $envVars['REDIS_PASSWORD']

$dbUrl = "postgresql://${dbUser}:${dbPassword}@${dbHost}:${dbPort}/${dbName}"

# ── Confirmación ─────────────────────────────────────────────────────────────
if (-not $Force) {
    Write-Host ""
    Write-Host "  ATENCION: esto borrara TODO" -ForegroundColor Yellow
    Write-Host "  - Base de datos:  $dbName @ $dbHost`:$dbPort" -ForegroundColor Yellow
    Write-Host "  - Uploads:        $storagePath" -ForegroundColor Yellow
    Write-Host "  - Cola Redis:     FLUSHALL" -ForegroundColor Yellow
    Write-Host ""
    $confirm = Read-Host "  Continuar? (s/N)"
    if ($confirm -notmatch '^[sS]$') {
        Write-Host "Cancelado." -ForegroundColor Cyan
        exit 0
    }
}

# ── 1. Reset DB ───────────────────────────────────────────────────────────────
Write-Host ""
Write-Host "[1/3] Reseteando base de datos..." -ForegroundColor Cyan
$env:DATABASE_URL = $dbUrl
npx prisma migrate reset --force --skip-seed
if ($LASTEXITCODE -ne 0) {
    Write-Host "FALLO: prisma migrate reset" -ForegroundColor Red
    exit 1
}
Write-Host "      DB reseteada y migraciones aplicadas" -ForegroundColor Green

# ── 2. Limpiar uploads ────────────────────────────────────────────────────────
Write-Host ""
Write-Host "[2/3] Limpiando uploads..." -ForegroundColor Cyan
$videosDir = Join-Path $storagePath 'videos'
if (Test-Path $videosDir) {
    Get-ChildItem -Path $videosDir -Force | Remove-Item -Recurse -Force
    Write-Host "      Uploads limpiados: $videosDir" -ForegroundColor Green
} else {
    New-Item -ItemType Directory -Force -Path $videosDir | Out-Null
    Write-Host "      Carpeta creada: $videosDir" -ForegroundColor Green
}

# ── 3. Flush Redis ────────────────────────────────────────────────────────────
Write-Host ""
Write-Host "[3/3] Flusheando Redis..." -ForegroundColor Cyan
$redisArgs = @('exec', 'svr-redis', 'redis-cli')
if ($redisPassword) { $redisArgs += @('-a', $redisPassword) }
$redisArgs += 'FLUSHALL'
docker @redisArgs 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Host "      AVISO: no se pudo flushear Redis (container corriendo?)" -ForegroundColor Yellow
} else {
    Write-Host "      Redis limpiado" -ForegroundColor Green
}

Write-Host ""
Write-Host "Reset completo. Listo para reiniciar pruebas." -ForegroundColor Green
Write-Host ""
