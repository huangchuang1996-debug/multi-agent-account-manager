# Negative fixture assertions for PRISM1222-G01.
# Fixture-only. Never starts adb, never talks to a real device.
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$entry = Join-Path $root 'scripts\prism-phone-preflight.ps1'
$fixtureDir = Join-Path $PSScriptRoot 'fixtures\prism1222-g01'
$failed = 0

function Invoke-Fixture([string]$Name) {
  $path = Join-Path $fixtureDir $Name
  $hostExe = $null
  if (Get-Command powershell -ErrorAction SilentlyContinue) { $hostExe = 'powershell' }
  elseif (Get-Command pwsh -ErrorAction SilentlyContinue) { $hostExe = 'pwsh' }
  else { throw 'Windows PowerShell is required for fixture assertions' }
  $out = & $hostExe -NoProfile -File $entry -FixturePath $path
  return (($out | Out-String) | ConvertFrom-Json)
}

function Assert-True([bool]$Cond, [string]$Message) {
  if (-not $Cond) {
    Write-Output ("FAIL " + $Message)
    $script:failed++
  } else {
    Write-Output ("PASS " + $Message)
  }
}

$ready = Invoke-Fixture 'ready-readonly.json'
Assert-True ($ready.f04Handover.ready -eq $true) 'ready fixture may hand over only with explicit public package'
Assert-True ($ready.foreground.kind -eq 'public') 'ready fixture foreground is public'
Assert-True ($ready.stop -eq $false) 'ready fixture is not stopped'

$unknown = Invoke-Fixture 'unknown-foreground-unlocked.json'
Assert-True ($unknown.screen.locked -eq $false) 'unknown foreground sample is unlocked'
Assert-True ($unknown.foreground.kind -eq 'unknown') 'unknown foreground stays unknown'
Assert-True ($unknown.stop -eq $true) 'unknown foreground must stop'
Assert-True (@($unknown.stopReasons) -contains 'foreground_unknown') 'unknown foreground stop reason'
Assert-True ($unknown.f04Handover.ready -eq $false) 'unknown foreground must not be F04 ready'

$kindOnly = Invoke-Fixture 'public-kind-without-package.json'
Assert-True ($kindOnly.screen.locked -eq $false) 'kind-only public sample is unlocked'
Assert-True ($kindOnly.foreground.kind -ne 'public') 'kind=public without package is not public'
Assert-True ($kindOnly.stop -eq $true) 'kind=public without package must stop'
Assert-True ($kindOnly.f04Handover.ready -eq $false) 'kind=public without package must not be F04 ready'

$other = Invoke-Fixture 'other-foreground.json'
Assert-True ($other.screen.locked -eq $false) 'other foreground sample is unlocked'
Assert-True ($other.foreground.kind -eq 'other') 'launcher is other foreground'
Assert-True (@($other.stopReasons) -contains 'foreground_other') 'other foreground stop reason'
Assert-True ($other.f04Handover.ready -eq $false) 'other foreground must not be F04 ready'

$stale = Invoke-Fixture 'stale-lease-otherwise-ready.json'
Assert-True ($stale.sessionCompare.leaseValid -eq $false) 'stale lease is invalid'
Assert-True ($stale.sessionCompare.leaseStale -eq $true) 'stale lease is reported separately'
Assert-True (@($stale.stopReasons) -contains 'lease_stale') 'stale lease stop reason'
Assert-True ($stale.f04Handover.ready -eq $false) 'stale lease must not be F04 ready'

if ($failed -gt 0) {
  Write-Output ("FAILED " + $failed)
  exit 1
}
Write-Output 'ALL_PASS'
exit 0
