<#
.SYNOPSIS
  启动旧程序采集基线，并把产物哈希回写到 fixtures/baseline/manifest.json。

.DESCRIPTION
  旧程序（CEF 桌面壳）无法无头执行：--mode 只预填界面参数，需要人工点击“下载”。
  脚本负责启动、等待窗口关闭、计算产物 SHA256、更新清单；不保存任何令牌。

.EXAMPLE
  .\tests\compat\tools\capture_baseline.ps1 -CaseId image-small -Mode 2 -Path 'fixtures\baseline\legacy\image-small.json'

.EXAMPLE
  .\tests\compat\tools\capture_baseline.ps1 -CaseId dnm-small -Mode 0 -Path 'fixtures\baseline\cases\dnm-small\output.dnm'
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$CaseId,

    [Parameter(Mandatory = $true)]
    [string]$Path,

    [ValidateRange(-1, 3)]
    [int]$Mode = -1,

    [string]$Exe = 'F:\DnnGisWorker\x64\Release\DnnGisWorker.exe',

    [string]$OutDir = '',

    [string]$Manifest = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
if ($OutDir -eq '') { $OutDir = Join-Path $repoRoot 'fixtures\baseline' }
if ($Manifest -eq '') { $Manifest = Join-Path $repoRoot 'fixtures\baseline\manifest.json' }

$OutDir = [System.IO.Path]::GetFullPath($OutDir)
$Manifest = [System.IO.Path]::GetFullPath($Manifest)

if (-not (Test-Path -LiteralPath $Exe)) {
    throw "旧程序不存在：$Exe"
}
if (-not (Test-Path -LiteralPath $Manifest)) {
    throw "基线清单不存在：$Manifest"
}

$caseDir = Join-Path $OutDir "cases\$CaseId"
if (-not (Test-Path -LiteralPath $caseDir)) {
    New-Item -ItemType Directory -Force -Path $caseDir | Out-Null
}

$inputArg = $Path
$inputFile = Resolve-Path -LiteralPath $Path -ErrorAction SilentlyContinue
if ($null -ne $inputFile) { $inputArg = $inputFile.Path }

$argLine = "--mode $Mode --path `"$inputArg`""
Write-Host "启动旧程序：$Exe $argLine"
Write-Host '请在界面中完成任务并关闭窗口，脚本随后自动归集产物。'

$process = Start-Process -FilePath $Exe -ArgumentList $argLine -PassThru
$process.WaitForExit()

$files = @(Get-ChildItem -LiteralPath $caseDir -Recurse -File)
if ($files.Count -eq 0) {
    throw "用例目录为空，未采集到产物：$caseDir"
}

$artifacts = foreach ($file in $files) {
    $relative = $file.FullName.Substring($caseDir.Length + 1).Replace('\', '/')
    [pscustomobject]@{
        path   = $relative
        bytes  = $file.Length
        sha256 = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLower()
    }
}

$exeHash = (Get-FileHash -LiteralPath $Exe -Algorithm SHA256).Hash.ToLower()
$doc = Get-Content -LiteralPath $Manifest -Raw -Encoding UTF8 | ConvertFrom-Json
$case = $doc.cases | Where-Object { $_.id -eq $CaseId } | Select-Object -First 1
if ($null -eq $case) {
    throw "清单中不存在用例：$CaseId"
}

$case.mode = $Mode
$case.input = $inputArg
$case.captured = [pscustomobject]@{
    at              = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
    legacyExe       = $Exe
    legacyExeSha256 = $exeHash
    artifacts       = @($artifacts)
}

$json = $doc | ConvertTo-Json -Depth 20
[System.IO.File]::WriteAllText($Manifest, $json, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "已更新清单：$Manifest"
foreach ($artifact in $artifacts) {
    Write-Host ("  {0}  {1} bytes  {2}" -f $artifact.path, $artifact.bytes, $artifact.sha256)
}
