# PRISM1222-G07 Windows display idle. Default inspect/fixture. Does not sleep or hibernate.
# Apply/rollback only with explicit switches. Never mouse-jitter or keep-awake.
[CmdletBinding()]
param(
  [switch]$Apply,
  [switch]$Rollback,
  [switch]$LiveTaskAlive,
  [switch]$ManualOverride,
  [string]$FixturePath,
  [string]$BackupPath = $(Join-Path $env:TEMP 'prism-g07-display-idle-backup.json'),
  [string]$OutPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$TargetSec = 600

function ConvertTo-JsonOut($Obj) {
  $json = $Obj | ConvertTo-Json -Depth 6
  if ($OutPath) { Set-Content -LiteralPath $OutPath -Value $json -Encoding UTF8 }
  $json
}

if ($FixturePath) {
  $fx = Get-Content -LiteralPath $FixturePath -Raw -Encoding UTF8 | ConvertFrom-Json
  $ac = $fx.acTimeoutSec
  $dc = $fx.dcTimeoutSec
  $blocked = $false
  $reason = 'inspect'
  if ($fx.groupPolicyBlocks) { $blocked = $true; $reason = '组策略阻止显示器息屏，只报告不强制' }
  elseif ($fx.appBlocksDisplayOff) { $blocked = $true; $reason = '应用阻止显示器息屏，只报告不强关应用' }
  elseif ($fx.liveTaskAlive -or $fx.manualOverride) { $blocked = $true; $reason = '直播或手动操作优先，本轮不改显示超时' }
  $already = ($ac -eq $TargetSec -and $dc -eq $TargetSec)
  $report = @{
    task = 'PRISM1222-G07'
    mode = $(if ($Rollback) { 'rollback' } elseif ($Apply) { 'apply' } else { 'inspect' })
    targetSec = $TargetSec
    acTimeoutSec = $ac
    dcTimeoutSec = $dc
    sleepUnchanged = $true
    hibernateUnchanged = $true
    mouseJitter = $false
    keepAwake = $false
    apply = (-not $blocked -and $Apply -and -not $already)
    idempotent = $already
    blocked = $blocked
    reason = $(if ($blocked) { $reason } elseif ($already) { '接电与电池显示超时已是 600 秒' } else { '仅改显示超时到 600 秒' })
    realDeviceVerified = $false
    macPowerUntouched = $true
  }
  ConvertTo-JsonOut $report
  if ($blocked -and $Apply) { exit 2 } else { exit 0 }
}

if ($env:OS -notmatch 'Windows') {
  throw 'display idle apply is Windows-only; this Mac must not change local power'
}

function Get-ActiveScheme {
  $out = powercfg /getactivescheme
  if ($out -match '([0-9a-fA-F-]{36})') { return $Matches[1] }
  throw 'cannot read active power scheme'
}

function Get-DisplayTimeout([string]$Scheme, [string]$Mode) {
  $out = powercfg /q $Scheme SUB_VIDEO VIDEOIDLE
  $text = $out | Out-String
  if ($Mode -eq 'AC' -and $text -match 'Current AC Power Setting Index:\s*0x([0-9a-fA-F]+)') {
    return [Convert]::ToInt32($Matches[1], 16)
  }
  if ($Mode -eq 'DC' -and $text -match 'Current DC Power Setting Index:\s*0x([0-9a-fA-F]+)') {
    return [Convert]::ToInt32($Matches[1], 16)
  }
  return $null
}

$scheme = Get-ActiveScheme
$ac = Get-DisplayTimeout $scheme 'AC'
$dc = Get-DisplayTimeout $scheme 'DC'
$report = @{
  task = 'PRISM1222-G07'
  scheme = $scheme
  acTimeoutSec = $ac
  dcTimeoutSec = $dc
  targetSec = $TargetSec
  sleepUnchanged = $true
  hibernateUnchanged = $true
  mouseJitter = $false
  keepAwake = $false
  realDeviceVerified = $false
}

if (-not $Apply -and -not $Rollback) {
  $report.mode = 'inspect'
  ConvertTo-JsonOut $report
  exit 0
}

if ($Apply) {
  if ($LiveTaskAlive -or $ManualOverride) {
    $report.mode = 'apply'
    $report.apply = $false
    $report.blocked = $true
    $report.reason = '直播或手动操作优先，本轮不改显示超时'
    ConvertTo-JsonOut $report
    exit 2
  }
  if (-not (Test-Path -LiteralPath $BackupPath)) {
    @{ scheme = $scheme; acTimeoutSec = $ac; dcTimeoutSec = $dc; savedAt = (Get-Date).ToString('s') } |
      ConvertTo-Json | Set-Content -LiteralPath $BackupPath -Encoding UTF8
  }
  powercfg /setacvalueindex $scheme SUB_VIDEO VIDEOIDLE $TargetSec | Out-Null
  powercfg /setdcvalueindex $scheme SUB_VIDEO VIDEOIDLE $TargetSec | Out-Null
  powercfg /setactive $scheme | Out-Null
  $report.mode = 'apply'
  $report.acTimeoutSec = Get-DisplayTimeout $scheme 'AC'
  $report.dcTimeoutSec = Get-DisplayTimeout $scheme 'DC'
  $report.backupPath = $BackupPath
  $report.effectiveMatch = ($report.acTimeoutSec -eq $TargetSec -and $report.dcTimeoutSec -eq $TargetSec)
  if (-not $report.effectiveMatch) {
    $report.reason = '写入后生效值不是 600 秒，可能被组策略或应用阻止，只报告不强制'
    ConvertTo-JsonOut $report
    exit 2
  }
  ConvertTo-JsonOut $report
  exit 0
}

if (-not (Test-Path -LiteralPath $BackupPath)) { throw 'no backup to rollback' }
$bak = Get-Content -LiteralPath $BackupPath -Raw -Encoding UTF8 | ConvertFrom-Json
powercfg /setacvalueindex $bak.scheme SUB_VIDEO VIDEOIDLE ([int]$bak.acTimeoutSec) | Out-Null
powercfg /setdcvalueindex $bak.scheme SUB_VIDEO VIDEOIDLE ([int]$bak.dcTimeoutSec) | Out-Null
powercfg /setactive $bak.scheme | Out-Null
$report.mode = 'rollback'
ConvertTo-JsonOut $report
exit 0
