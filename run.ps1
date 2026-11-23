# GeoForge start script (read .env -> build if needed -> launch service)
# Usage:
#   1. Copy .env.example to .env, fill in TERRA_SERVICE_TOKEN
#   2. Right-click Run with PowerShell, or:
#      powershell -ExecutionPolicy Bypass -File run.ps1

param(
    [string]$Port = "8090",
    [string]$Workspace = "workspace",
    [switch]$Rebuild = $false
)

$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

# ---- 1. load .env ----
$envFile = Join-Path $root ".env"
if (Test-Path $envFile) {
    Write-Host "[geo] loading $envFile" -ForegroundColor Cyan
    foreach ($line in Get-Content $envFile) {
        $l = $line.Trim()
        if ($l -eq "" -or $l.StartsWith("#")) { continue }
        $eq = $l.IndexOf("=")
        if ($eq -lt 1) { continue }
        $k = $l.Substring(0, $eq).Trim()
        $v = $l.Substring($eq + 1).Trim()
        if ($v.StartsWith('"') -and $v.EndsWith('"')) { $v = $v.Substring(1, $v.Length - 2) }
        if ($v.StartsWith("'") -and $v.EndsWith("'")) { $v = $v.Substring(1, $v.Length - 2) }
        if ($v) {
            Set-Item -Path "env:$k" -Value $v
            $mask = if ($v.Length -gt 8) { $v.Substring(0, 8) + "***" } else { "***" }
            Write-Host "  $k = $mask"
        }
    }
} else {
    Write-Host "[geo] no .env found (copy from .env.example)" -ForegroundColor Yellow
}

# ---- 2. check TERRA_SERVICE_TOKEN ----
if (-not $env:TERRA_SERVICE_TOKEN) {
    Write-Host ""
    Write-Host "[geo] WARNING: TERRA_SERVICE_TOKEN not set" -ForegroundColor Yellow
    Write-Host "      -> tile download will get 401" -ForegroundColor Yellow
    Write-Host "      -> Sandbox will degrade to placeholder blocks" -ForegroundColor Yellow
    Write-Host "      -> free token: https://cesium.com/ion/tokens" -ForegroundColor Yellow
    Write-Host ""
}

# ---- 3. rebuild (optional) ----
$exe = Join-Path $root "build\vs2022-x64\service\Release\geoforge-service.exe"
if ($Rebuild -or -not (Test-Path $exe)) {
    Write-Host "[geo] building geoforge-service ..." -ForegroundColor Cyan
    Push-Location $root
    cmake --build build/vs2022-x64 --config Release --target geoforge-service
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[geo] BUILD FAILED" -ForegroundColor Red
        Pop-Location
        exit 1
    }
    Pop-Location
    Write-Host "[geo] build done" -ForegroundColor Green
}

# ---- 4. workspace dir ----
$ws = Join-Path $root $Workspace
if (-not (Test-Path $ws)) { New-Item -ItemType Directory -Force -Path $ws | Out-Null }

# ---- 5. launch ----
$vcpkgShare = Join-Path $root 'vcpkg_installed\x64-windows\share'
if (-not $env:PROJ_DATA -and (Test-Path (Join-Path $vcpkgShare 'proj\proj.db'))) {
    $env:PROJ_DATA = Join-Path $vcpkgShare 'proj'
}
if (-not $env:GDAL_DATA -and (Test-Path (Join-Path $vcpkgShare 'gdal'))) {
    $env:GDAL_DATA = Join-Path $vcpkgShare 'gdal'
}
Write-Host ""
Write-Host "========================================" -ForegroundColor DarkGray
Write-Host "  GeoForge Service starting" -ForegroundColor Green
Write-Host "  port:      $Port" -ForegroundColor Gray
Write-Host "  workspace: $ws" -ForegroundColor Gray
Write-Host "========================================" -ForegroundColor DarkGray
Write-Host ""

& $exe --workspace $ws --port $Port
