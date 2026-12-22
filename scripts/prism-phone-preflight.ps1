# PRISM1222-G01 Windows phone preflight.
# Default: read-only. Never starts adb daemon, never screenshots, never operates the phone.
# -Recover: only start a loopback adb server as the existing current user from a trusted D: SDK.
# Forbidden: persistent tasks, port changes, firewall changes, killing other processes.
# Compatible with Windows PowerShell 5.1.

[CmdletBinding()]
param(
  [switch]$Recover,
  [string]$FixturePath,
  [string]$StatePath,
  [string]$OutPath,
  [switch]$WriteState
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:Packages = @(
  @{ platform = '大众点评'; id = 'com.dianping.v1' },
  @{ platform = '美团'; id = 'com.sankuai.meituan' },
  @{ platform = '抖音'; id = 'com.ss.android.ugc.aweme' },
  @{ platform = '小红书'; id = 'com.xingin.xhs' }
)
$script:PublicPackages = @('com.dianping.v1','com.sankuai.meituan','com.ss.android.ugc.aweme','com.xingin.xhs')
$script:SdkCandidates = @(
  'D:\Android\Sdk\platform-tools\adb.exe',
  'D:\Android\sdk\platform-tools\adb.exe',
  'D:\platform-tools\adb.exe',
  'D:\Android\platform-tools\adb.exe'
)

function Get-RedactedId([string]$Value) {
  if ([string]::IsNullOrWhiteSpace($Value)) { return $null }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes(('prism-g01:' + $Value))
    $hash = $sha.ComputeHash($bytes)
    return (([BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant().Substring(0, 16))
  } finally {
    $sha.Dispose()
  }
}

function ConvertTo-PlainObject($InputObject) {
  if ($null -eq $InputObject) { return $null }
  if ($InputObject -is [System.Collections.IDictionary]) {
    $map = @{}
    foreach ($key in $InputObject.Keys) { $map[$key] = ConvertTo-PlainObject $InputObject[$key] }
    return $map
  }
  if ($InputObject -is [System.Collections.IEnumerable] -and -not ($InputObject -is [string])) {
    $list = @()
    foreach ($item in $InputObject) { $list += ,(ConvertTo-PlainObject $item) }
    return $list
  }
  if ($InputObject -is [pscustomobject]) {
    $map = @{}
    foreach ($prop in $InputObject.PSObject.Properties) { $map[$prop.Name] = ConvertTo-PlainObject $prop.Value }
    return $map
  }
  return $InputObject
}

function Get-MapValue($Map, [string]$Name, $Default = $null) {
  if ($null -eq $Map) { return $Default }
  if ($Map -is [System.Collections.IDictionary]) {
    if ($Map.Contains($Name)) { return $Map[$Name] }
    return $Default
  }
  $prop = $Map.PSObject.Properties[$Name]
  if ($null -eq $prop) { return $Default }
  return $prop.Value
}

function Test-TrustedSdk($Sdk) {
  $candidates = @(Get-MapValue $Sdk 'candidates' @())
  foreach ($c in $candidates) {
    $path = [string](Get-MapValue $c 'path' '')
    $exists = [bool](Get-MapValue $c 'exists' $false)
    $onD = [bool](Get-MapValue $c 'onD' $false)
    if ($exists -and $onD -and $path -match 'adb\.exe$') {
      return @{ found = $true; trusted = $true; pathRedacted = $path; path = $path; reason = $null }
    }
  }
  $anyD = $false
  foreach ($c in $candidates) { if ([bool](Get-MapValue $c 'onD' $false)) { $anyD = $true } }
  $reason = 'sdk_missing'
  if ($anyD) { $reason = 'sdk_untrusted' }
  return @{ found = $false; trusted = $false; pathRedacted = $null; path = $null; reason = $reason }
}

function Test-ExplicitPublicPackage($Foreground) {
  if ($null -eq $Foreground) { return $false }
  $pkg = [string](Get-MapValue $Foreground 'package' '')
  return ($pkg -and ($script:PublicPackages -contains $pkg))
}

function Get-ForegroundKind($Foreground) {
  if ($null -eq $Foreground) { return 'unknown' }
  $kind = [string](Get-MapValue $Foreground 'kind' '')
  $pkg = [string](Get-MapValue $Foreground 'package' '')
  if (Test-ExplicitPublicPackage $Foreground) { return 'public' }
  if ($kind -eq 'private' -or $kind -eq 'privacy') { return 'private' }
  if ($pkg) { return 'other' }
  return 'unknown'
}

function Test-StaleLease($Previous, [string]$CurrentUser, [string]$BootId, [string]$CurrentHash, [int]$ReadyCount) {
  if ($null -eq $Previous) {
    return @{ present = $false; valid = $null; stale = $false; reasons = @() }
  }
  $reasons = New-Object System.Collections.Generic.List[string]
  $prevUser = [string](Get-MapValue $Previous 'user' '')
  $prevBoot = [string](Get-MapValue $Previous 'bootId' '')
  $prevHash = [string](Get-MapValue $Previous 'deviceIdHash' '')
  if (-not $prevUser -or -not $prevBoot -or -not $prevHash) { [void]$reasons.Add('lease_incomplete') }
  if ($prevBoot -and $BootId -and $prevBoot -ne $BootId) { [void]$reasons.Add('lease_boot_changed') }
  if ($prevUser -and $prevUser -ne $CurrentUser) { [void]$reasons.Add('lease_user_changed') }
  if ($prevHash -and $CurrentHash -and $prevHash -ne $CurrentHash) { [void]$reasons.Add('lease_device_changed') }
  $valid = ($reasons.Count -eq 0) -and ($prevUser -eq $CurrentUser) -and ($prevBoot -eq $BootId) -and ($prevHash -eq $CurrentHash) -and ($ReadyCount -eq 1)
  return @{ present = $true; valid = $valid; stale = (-not $valid); reasons = @($reasons) }
}

function Get-PackageReport($Observed) {
  $rows = @(Get-MapValue @{ packages = $Observed } 'packages' @())
  if ($Observed -is [System.Collections.IEnumerable] -and -not ($Observed -is [string]) -and -not ($Observed -is [System.Collections.IDictionary])) {
    $rows = @($Observed)
  }
  $report = @()
  foreach ($want in $script:Packages) {
    $hit = $null
    foreach ($row in $rows) {
      if ([string](Get-MapValue $row 'id' '') -eq $want.id) { $hit = $row; break }
    }
    $installed = $false
    $launch = $null
    $login = 'unknown'
    if ($null -ne $hit) {
      $installed = [bool](Get-MapValue $hit 'installed' $false)
      if ($installed) {
        $launch = [string](Get-MapValue $hit 'launchComponent' 'unknown')
        if ([string]::IsNullOrWhiteSpace($launch)) { $launch = 'unknown' }
      }
      $logged = Get-MapValue $hit 'loggedIn' $null
      if ($logged -eq $true) { $login = 'logged_in' }
      elseif ($logged -eq $false) { $login = 'logged_out' }
    }
    $report += @{
      platform = $want.platform
      packageId = $want.id
      installed = $installed
      launchComponent = $launch
      login = $login
      loginSeparatedFromInstall = $true
    }
  }
  return $report
}

function Invoke-PreflightEvaluate($Obs) {
  $mode = 'readonly'
  if ([string](Get-MapValue $Obs 'mode' 'readonly') -eq 'recover') { $mode = 'recover' }
  $hostInfo = Get-MapValue $Obs 'host' @{}
  $envInfo = Get-MapValue $Obs 'env' @{}
  $sdk = Test-TrustedSdk (Get-MapValue $Obs 'sdk' @{})
  $port = Get-MapValue $Obs 'port5037' @{}
  $usb = @(Get-MapValue $Obs 'usb' @())
  $adbDevices = Get-MapValue $Obs 'adbDevices' $null
  $previous = Get-MapValue $Obs 'previous' $null
  $screen = Get-MapValue $Obs 'screen' $null
  $foreground = Get-MapValue $Obs 'foreground' $null
  $packages = Get-PackageReport (Get-MapValue $Obs 'packages' @())
  $stopReasons = New-Object System.Collections.Generic.List[string]
  $evidence = New-Object System.Collections.Generic.List[string]
  $actionsTaken = New-Object System.Collections.Generic.List[string]

  $currentUser = [string](Get-MapValue $hostInfo 'currentUser' '')
  $interactiveUser = [string](Get-MapValue $hostInfo 'interactiveUser' '')
  $userMatch = (-not [string]::IsNullOrWhiteSpace($currentUser)) -and ($currentUser -eq $interactiveUser)
  if (-not $userMatch) { [void]$stopReasons.Add('user_mismatch') }
  if ($null -ne $previous) {
    $prevUser = [string](Get-MapValue $previous 'user' '')
    if ($prevUser -and $prevUser -ne $currentUser) { [void]$stopReasons.Add('lease_user_changed') }
  }

  $envPort = [string](Get-MapValue $envInfo 'ANDROID_ADB_SERVER_PORT' '')
  if ($envPort -and $envPort -ne '5037') { [void]$stopReasons.Add('port_changed') }
  if (-not $sdk.trusted) { [void]$stopReasons.Add([string]$sdk.reason) }

  $listening = [bool](Get-MapValue $port 'listening' $false)
  $ownerPath = [string](Get-MapValue $port 'ownerPath' '')
  $ownerName = [string](Get-MapValue $port 'ownerName' '')
  $ownerUser = [string](Get-MapValue $port 'ownerUser' '')
  $address = [string](Get-MapValue $port 'address' '')
  $ownerTrusted = $false
  if ($listening -and ($ownerPath -match 'adb\.exe$') -and ($ownerPath.ToLowerInvariant().StartsWith('d:\'))) { $ownerTrusted = $true }
  $ownerSameUser = $true
  if ($listening -and $ownerUser -and $ownerUser -ne $currentUser) { $ownerSameUser = $false }
  $loopbackOnly = $true
  if ($listening -and -not ($address -eq '127.0.0.1' -or $address -eq '::1')) { $loopbackOnly = $false }
  if ($listening -and -not $ownerTrusted) { [void]$stopReasons.Add('port_foreign_owner') }
  if ($listening -and $ownerTrusted -and -not $ownerSameUser) { [void]$stopReasons.Add('port_owner_user_mismatch') }
  if ($listening -and -not $loopbackOnly) { [void]$stopReasons.Add('port_not_loopback') }

  $daemonDown = -not $listening
  if ($daemonDown) { [void]$evidence.Add('port_5037_not_listening') }
  if ($daemonDown) { [void]$stopReasons.Add('daemon_down') }
  if ($null -ne $previous -and [bool](Get-MapValue $previous 'daemonListening' $false) -and $daemonDown) {
    [void]$evidence.Add('next_session_lost_service')
  }

  $bootId = [string](Get-MapValue $hostInfo 'bootId' '')
  $bootChanged = $false
  if ($null -ne $previous) {
    $prevBoot = [string](Get-MapValue $previous 'bootId' '')
    if ($prevBoot -and $bootId -and $prevBoot -ne $bootId) {
      $bootChanged = $true
      [void]$stopReasons.Add('lease_boot_changed')
    }
  }

  $deviceRows = @()
  $ready = @(); $unauthorized = @(); $offline = @()
  if ($null -ne $adbDevices) {
    foreach ($d in @($adbDevices)) {
      $serial = [string](Get-MapValue $d 'serial' '')
      $state = [string](Get-MapValue $d 'state' '')
      $transport = [string](Get-MapValue $d 'transport' '')
      if (-not $transport) {
        if ($serial.Contains(':')) { $transport = 'tcp' } else { $transport = 'usb' }
      }
      $row = @{
        idHash = Get-RedactedId $serial
        state = $state
        model = [string](Get-MapValue $d 'model' 'Android')
        transport = $transport
      }
      $deviceRows += $row
      if ($state -eq 'device') { $ready += $row }
      elseif ($state -eq 'unauthorized') { $unauthorized += $row }
      elseif ($state -eq 'offline') { $offline += $row }
    }
  }

  $usbPresent = $false
  $usbHuawei = $false
  $usbCount = 0
  foreach ($u in $usb) {
    $present = Get-MapValue $u 'present' $true
    if ($present -ne $false) {
      $usbPresent = $true
      $usbCount++
      if (([string](Get-MapValue $u 'vid' '')).ToUpperInvariant() -eq '12D1') { $usbHuawei = $true }
    }
  }
  if (-not $usbPresent -and $deviceRows.Count -eq 0) { [void]$evidence.Add('usb_absent') }

  if ($listening -and $unauthorized.Count -gt 0) { [void]$stopReasons.Add('unauthorized') }
  if ($listening -and $offline.Count -gt 0) { [void]$stopReasons.Add('offline') }
  if ($listening -and (($ready.Count + $unauthorized.Count + $offline.Count) -gt 1)) { [void]$stopReasons.Add('multi_device') }
  if ($listening -and $ready.Count -eq 0 -and $unauthorized.Count -eq 0 -and $offline.Count -eq 0) {
    if ($usbPresent) { [void]$evidence.Add('usb_present_but_no_adb_device') }
    else { [void]$stopReasons.Add('disconnected') }
  }

  $currentHash = $null
  if ($ready.Count -gt 0) { $currentHash = $ready[0].idHash }
  elseif ($deviceRows.Count -gt 0) { $currentHash = $deviceRows[0].idHash }
  if ($null -ne $previous) {
    $prevHash = [string](Get-MapValue $previous 'deviceIdHash' '')
    if ($prevHash -and $currentHash -and $prevHash -ne $currentHash) { [void]$stopReasons.Add('lease_device_changed') }
    if ($prevHash -and -not $currentHash -and -not $usbPresent) { [void]$stopReasons.Add('disconnected') }
  }

  $locked = $null
  $displayOn = $null
  if ($null -ne $screen) {
    $lockedVal = Get-MapValue $screen 'locked' $null
    $displayVal = Get-MapValue $screen 'displayOn' $null
    if ($lockedVal -eq $true) { $locked = $true } elseif ($lockedVal -eq $false) { $locked = $false }
    if ($displayVal -eq $true) { $displayOn = $true } elseif ($displayVal -eq $false) { $displayOn = $false }
  }
  $fgKind = Get-ForegroundKind $foreground
  $explicitPublic = Test-ExplicitPublicPackage $foreground
  if ($locked -eq $true) { [void]$stopReasons.Add('locked') }
  if ($listening -and $ready.Count -eq 1) {
    if ($fgKind -eq 'private') { [void]$stopReasons.Add('foreground_private') }
    elseif ($fgKind -eq 'other') { [void]$stopReasons.Add('foreground_other') }
    elseif (-not $explicitPublic -or $fgKind -ne 'public') { [void]$stopReasons.Add('foreground_unknown') }
  }
  if ($listening -and $ready.Count -eq 1 -and ($null -eq $locked -or -not $explicitPublic)) {
    [void]$evidence.Add('screen_or_foreground_unknown')
  }

  $lease = Test-StaleLease $previous $currentUser $bootId $currentHash $ready.Count
  if ($lease.stale) {
    [void]$stopReasons.Add('lease_stale')
    foreach ($lr in @($lease.reasons)) { if ($lr) { [void]$stopReasons.Add([string]$lr) } }
  }

  $adbProc = $null
  $procs = Get-MapValue (Get-MapValue $Obs 'processes' @{}) 'adb' @()
  if (@($procs).Count -gt 0) { $adbProc = @($procs)[0] }
  $parentAlive = $null
  $parentPid = $null
  if ($null -ne $adbProc) {
    $parentAlive = Get-MapValue $adbProc 'parentAlive' $null
    $parentPid = Get-MapValue $adbProc 'parentPid' $null
  }
  $exitsWithParent = 'unknown'
  if ($null -ne $previous -and (Get-MapValue $previous 'adbParentPid' $null) -and $daemonDown -and [bool](Get-MapValue $previous 'parentWasSsh' $false)) {
    $exitsWithParent = 'supported_by_this_sample_not_conclusive'
    [void]$evidence.Add('previous_ssh_parent_and_service_gone')
  } elseif ($listening -and $parentAlive -eq $false) {
    $exitsWithParent = 'contradicted_by_this_sample'
  }

  $hypotheses = @(
    @{
      id = 'adb_client_autostart'
      statement = 'adb 客户端在连不上 127.0.0.1:5037 时会打印 daemon not running 并尝试拉起本机服务，随后才报告 device。这是客户端既有行为，不是五店机根因结论。'
      status = 'documented_client_behavior'
    },
    @{
      id = 'ssh_session_teardown'
      statement = '新 SSH 会话每次都看到 daemon not running，可能是上一会话拉起的 adb 随父会话退出。需用两次会话的 5037 归属、父进程存活和启动时间核对，本脚本不把它写成结论。'
      status = $(if ($exitsWithParent -eq 'unknown') { 'unverified' } else { $exitsWithParent })
    },
    @{
      id = 'user_profile_split'
      statement = 'SSH 用户与桌面交互用户若不是同一用户态，adbkey 与 5037 服务可能互不可见。检测到不匹配必须停，不能假定同一用户态。'
      status = $(if ($userMatch) { 'not_observed_this_sample' } else { 'observed_mismatch_stop' })
    }
  )

  $recoverInfo = @{ requested = ($mode -eq 'recover'); allowed = $false; started = $false; reason = $null }
  if ($mode -eq 'recover') {
    $block = $null
    foreach ($r in @($stopReasons)) {
      if (@('user_mismatch','lease_user_changed','lease_stale','lease_incomplete','sdk_missing','sdk_untrusted','port_changed','port_foreign_owner','port_owner_user_mismatch','port_not_loopback','lease_boot_changed') -contains $r) {
        $block = $r; break
      }
    }
    if ($block) {
      $recoverInfo = @{ requested = $true; allowed = $false; started = $false; reason = $block }
      [void]$stopReasons.Add('recover_refused')
    } elseif ($listening -and $ownerTrusted) {
      $recoverInfo = @{ requested = $true; allowed = $true; started = $false; reason = 'already_running_trusted' }
    } elseif (-not $listening) {
      $recoverInfo = @{ requested = $true; allowed = $true; started = $true; reason = 'start_loopback_current_user_trusted_sdk' }
      [void]$actionsTaken.Add('start_loopback_adb_server')
    }
  } elseif ($daemonDown) {
    [void]$evidence.Add('readonly_did_not_start_daemon')
  }

  $uniqueStops = @($stopReasons | Select-Object -Unique)
  $ownerTrustedOut = $false
  if ($listening) { $ownerTrustedOut = $ownerTrusted }
  $leaseOk = (-not $lease.present) -or ($lease.valid -eq $true)
  $f04Ready = ($uniqueStops.Count -eq 0) -and $listening -and ($ready.Count -eq 1) -and ($locked -eq $false) -and ($fgKind -eq 'public') -and $explicitPublic -and $leaseOk -and $userMatch -and $sdk.trusted -and $ownerTrustedOut

  $sameDevice = $null
  $leaseValid = $lease.valid
  $prevHashOut = $null
  if ($null -ne $previous) { $prevHashOut = [string](Get-MapValue $previous 'deviceIdHash' '') }
  if ($prevHashOut -and $currentHash) { $sameDevice = ($prevHashOut -eq $currentHash) }

  $fgPackage = $null
  $rawFgPkg = [string](Get-MapValue $foreground 'package' '')
  if ($rawFgPkg) {
    if ($script:PublicPackages -contains $rawFgPkg) { $fgPackage = $rawFgPkg } else { $fgPackage = 'redacted-nonpublic' }
  }

  $nextLost = $false
  if ($null -ne $previous -and [bool](Get-MapValue $previous 'daemonListening' $false) -and $daemonDown) { $nextLost = $true }

  return @{
    task = 'PRISM1222-G01'
    mode = $mode
    conclusion = 'not_established'
    daemonNotRunningThenDevice = @{
      observedPattern = '每次新 SSH 会话调用 adb get-state 都看到 daemon not running 后 device'
      analysis = '该串输出只证明：当时客户端认为本机 5037 无服务，随后服务可用且设备状态为 device。它不能单独证明 USB 闪断、授权丢失或某一具体退出原因。'
      rootCause = 'not_established'
      hypotheses = $hypotheses
    }
    host = @{
      currentUserHash = Get-RedactedId $currentUser
      interactiveUserHash = Get-RedactedId $interactiveUser
      userMatch = $userMatch
      sessionId = Get-MapValue $hostInfo 'sessionId' $null
      bootId = $bootId
      sshSession = [bool](Get-MapValue $hostInfo 'sshSession' $false)
    }
    sdk = @{
      found = $sdk.found
      trusted = $sdk.trusted
      pathRedacted = $sdk.pathRedacted
      reason = $sdk.reason
    }
    port5037 = @{
      listening = $listening
      address = $(if ($listening) { $address } else { $null })
      ownerPid = $(if ($listening) { Get-MapValue $port 'ownerPid' $null } else { $null })
      ownerName = $(if ($listening) { $ownerName } else { $null })
      ownerTrusted = $ownerTrustedOut
      ownerSameUser = $(if ($listening) { $ownerSameUser } else { $null })
      loopbackOnly = $(if ($listening) { $loopbackOnly } else { $null })
      foreign = $(if ($listening) { -not $ownerTrusted } else { $false })
    }
    daemon = @{
      running = ($listening -and $ownerTrusted)
      startedByThisRun = [bool]$recoverInfo.started
      parentPid = $parentPid
      parentAlive = $parentAlive
      exitsWithParent = $exitsWithParent
    }
    usb = @{
      present = $usbPresent
      huaweiVid12d1 = $usbHuawei
      count = $usbCount
    }
    devices = $deviceRows
    screen = @{
      locked = $locked
      displayOn = $displayOn
      screenOff = ($displayOn -eq $false)
      distinguishedFromLock = $true
    }
    foreground = @{
      kind = $fgKind
      packageId = $fgPackage
    }
    packages = $packages
    sessionCompare = @{
      hadPrevious = ($null -ne $previous)
      sameUser = $(if ($null -ne $previous) { [string](Get-MapValue $previous 'user' '') -eq $currentUser } else { $null })
      sameBoot = $(if ($null -ne $previous) { [string](Get-MapValue $previous 'bootId' '') -eq $bootId } else { $null })
      sameDevice = $sameDevice
      previousDaemonListening = $(if ($null -ne $previous) { Get-MapValue $previous 'daemonListening' $null } else { $null })
      nextSessionLostService = $nextLost
      leaseValid = $leaseValid
      leaseStale = [bool]$lease.stale
    }
    recover = $recoverInfo
    stop = ($uniqueStops.Count -gt 0)
    stopReasons = $uniqueStops
    evidence = @($evidence)
    actionsTaken = @($actionsTaken)
    forbiddenNotTaken = @(
      'default_start_daemon','screenshot','unlock','tap_or_input','kill_other_process','change_port','firewall','persistent_scheduled_task','modify_f04_mobile_wiring'
    )
    f04Handover = @{
      ready = $f04Ready
      modifyF04MobileWiring = $false
      steps = @(
        '在五店机用当前既有用户打开只读自检：powershell -File scripts/prism-phone-preflight.ps1',
        '若 JSON.stop 为 true，把 stopReasons 原样交给 F04，不得领取设备、不得绕过锁屏。',
        '默认只读不会启动 daemon。仅当 5037 无服务且用户态、D 盘受信 SDK、回环端口均匹配时，才允许另一次按需：powershell -File scripts/prism-phone-preflight.ps1 -Recover',
        'F04 只消费脱敏 deviceIdHash、锁屏/息屏/前台分类、四包安装与启动组件；序列号、账号、登录凭据不交接。',
        '已安装不等于已登录。login=unknown 时 F04 不得假定已登录，也不得为探测登录去读凭据。',
        '息屏未锁与锁屏分开：锁屏停控停传；息屏是否继续由 F04 按既有诉求处理，本入口不点亮、不解锁。',
        '前台私密或未知时停传。本入口不截图、不点击、不改 F04 移动端接线。',
        '跨会话必须复核同一 deviceIdHash、同一用户、同一 bootId。重启后旧租约失效，断线不重放。'
      )
    }
    redaction = @{
      serials = 'sha256-16'
      users = 'sha256-16'
      accounts = 'omitted'
      credentials = 'omitted'
    }
    realDeviceVerified = $false
    trustedAdbPath = $sdk.path
  }
}

function Get-LiveObservation([switch]$AllowStart) {
  if ($env:OS -notmatch 'Windows') {
    throw 'live collection is Windows-only; pass -FixturePath for offline evaluation'
  }

  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  $currentUser = $identity.Name
  $interactiveUser = ''
  try { $interactiveUser = [string](Get-CimInstance -ClassName Win32_ComputerSystem).UserName } catch { $interactiveUser = '' }
  $bootId = ''
  try {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem
    $bootId = ([Management.ManagementDateTimeConverter]::ToDateTime($os.LastBootUpTime)).ToString('s')
  } catch { $bootId = '' }
  $sessionId = $null
  try { $sessionId = (Get-Process -Id $PID).SessionId } catch { $sessionId = $null }
  $sshSession = [bool]($env:SSH_CONNECTION -or $env:SSH_CLIENT -or $env:SSH_TTY)

  $candidates = @()
  foreach ($p in $script:SdkCandidates) {
    $candidates += @{ path = $p; exists = (Test-Path -LiteralPath $p); onD = $p.ToLowerInvariant().StartsWith('d:\') }
  }
  foreach ($extra in @($env:ANDROID_HOME, $env:ANDROID_SDK_ROOT)) {
    if ($extra) {
      $adb = Join-Path $extra 'platform-tools\adb.exe'
      $candidates += @{ path = $adb; exists = (Test-Path -LiteralPath $adb); onD = $adb.ToLowerInvariant().StartsWith('d:\') }
    }
  }

  $listening = $false
  $address = $null
  $ownerPid = $null
  $ownerName = $null
  $ownerPath = $null
  $ownerUser = $null
  try {
    $conns = @(Get-NetTCPConnection -LocalPort 5037 -State Listen -ErrorAction SilentlyContinue)
    if ($conns.Count -gt 0) {
      $listening = $true
      $pick = $conns | Where-Object { $_.LocalAddress -eq '127.0.0.1' -or $_.LocalAddress -eq '::1' } | Select-Object -First 1
      if (-not $pick) { $pick = $conns[0] }
      $address = [string]$pick.LocalAddress
      $ownerPid = [int]$pick.OwningProcess
    }
  } catch {
    $listening = $false
  }
  if (-not $listening) {
    $netstat = netstat -ano -p tcp | Select-String -Pattern ':5037\s+.*LISTENING'
    if ($netstat) {
      $listening = $true
      $line = [string]$netstat[0]
      if ($line -match '(\d+\.\d+\.\d+\.\d+|\[::1\]|::1):5037') { $address = $Matches[1] }
      if ($line -match '\s(\d+)\s*$') { $ownerPid = [int]$Matches[1] }
    }
  }
  $adbProcs = @()
  if ($ownerPid) {
    try {
      $proc = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId=" + $ownerPid)
      if ($proc) {
        $ownerName = [string]$proc.Name
        $ownerPath = [string]$proc.ExecutablePath
        try {
          $owner = Invoke-CimMethod -InputObject $proc -MethodName GetOwner
          if ($owner -and $owner.User) {
            $ownerUser = [string]$owner.Domain + '\' + [string]$owner.User
          }
        } catch { $ownerUser = $null }
        $parentAlive = $false
        if ($proc.ParentProcessId) {
          $parentAlive = [bool](Get-Process -Id $proc.ParentProcessId -ErrorAction SilentlyContinue)
        }
        $adbProcs += @{
          pid = [int]$proc.ProcessId
          parentPid = [int]$proc.ParentProcessId
          parentAlive = $parentAlive
          user = $ownerUser
          path = $ownerPath
          sessionId = $null
        }
      }
    } catch { }
  }

  $usb = @()
  try {
    $pnp = @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match 'USB\\VID_([0-9A-F]{4})' })
    foreach ($dev in $pnp) {
      if ($dev.InstanceId -match 'VID_([0-9A-F]{4})') {
        $usb += @{ vid = $Matches[1]; present = $true }
      }
    }
  } catch { }

  $sdk = Test-TrustedSdk @{ candidates = $candidates }
  $adbDevices = $null
  $screen = $null
  $foreground = $null
  $packages = @()

  $canQuery = $listening -and $sdk.trusted -and $ownerPath -and ($ownerPath.ToLowerInvariant() -eq ([string]$sdk.path).ToLowerInvariant() -or $ownerPath.ToLowerInvariant().StartsWith('d:\'))
  if ($canQuery) {
    $adb = $sdk.path
    $list = & $adb devices -l 2>$null
    $parsed = @()
    foreach ($line in @($list)) {
      if ($line -match '^\s*List of devices' -or [string]::IsNullOrWhiteSpace($line)) { continue }
      $parts = @($line -split '\s+' | Where-Object { $_ })
      if ($parts.Count -ge 2) {
        $model = 'Android'
        foreach ($part in $parts) { if ($part -like 'model:*') { $model = $part.Substring(6) } }
        $transport = 'usb'
        if ($parts[0].Contains(':')) { $transport = 'tcp' }
        $parsed += @{ serial = $parts[0]; state = $parts[1]; model = $model; transport = $transport }
      }
    }
    $adbDevices = $parsed
    $readySerial = $null
    $readyCount = @($parsed | Where-Object { $_.state -eq 'device' }).Count
    if ($readyCount -eq 1) {
      $readySerial = (@($parsed | Where-Object { $_.state -eq 'device' })[0]).serial
    }
    if ($readySerial) {
      $power = & $adb -s $readySerial shell dumpsys power 2>$null
      $window = & $adb -s $readySerial shell dumpsys window 2>$null
      $powerText = ($power | Out-String)
      $windowText = ($window | Out-String)
      $displayOn = $null
      $locked = $null
      if ($powerText -match 'mWakefulness=(Awake|Asleep|Dozing)') {
        $displayOn = ($Matches[1] -eq 'Awake')
      }
      if ($windowText -match 'mShowingLockscreen=(true|false)' ) {
        $locked = ($Matches[1] -eq 'true')
      } elseif ($windowText -match 'mDreamingLockscreen=(true|false)') {
        $locked = ($Matches[1] -eq 'true')
      } elseif ($windowText -match 'isStatusBarKeyguard=(true|false)') {
        $locked = ($Matches[1] -eq 'true')
      }
      $screen = @{ locked = $locked; displayOn = $displayOn }
      $focus = $null
      if ($windowText -match 'mCurrentFocus=Window\{[^ ]+ [^ ]+ ([^/]+)/') { $focus = $Matches[1] }
      elseif ($windowText -match 'mFocusedApp=AppWindowToken\{[^ ]+ token=Token\{[^ ]+ ActivityRecord\{[^ ]+ [^ ]+ ([^/]+)/') { $focus = $Matches[1] }
      $kind = 'unknown'
      if ($focus) {
        if ($script:PublicPackages -contains $focus) { $kind = 'public' } else { $kind = 'other' }
      }
      $foreground = @{ package = $focus; kind = $kind }
      foreach ($want in $script:Packages) {
        $pathOut = & $adb -s $readySerial shell pm path $want.id 2>$null
        $installed = [bool](($pathOut | Out-String) -match 'package:')
        $launch = $null
        if ($installed) {
          $resolved = & $adb -s $readySerial shell cmd package resolve-activity --brief -c android.intent.category.LAUNCHER $want.id 2>$null
          $resolvedText = (($resolved | Out-String).Trim() -split '\r?\n' | Select-Object -Last 1)
          if ($resolvedText -and $resolvedText -match '/') { $launch = $resolvedText.Trim() } else { $launch = 'unknown' }
        }
        $packages += @{ id = $want.id; installed = $installed; launchComponent = $launch; loggedIn = $null }
      }
    }
  }

  $previous = $null
  if ($StatePath -and (Test-Path -LiteralPath $StatePath)) {
    $previous = ConvertTo-PlainObject (Get-Content -LiteralPath $StatePath -Raw -Encoding UTF8 | ConvertFrom-Json)
  }

  return @{
    mode = $(if ($AllowStart) { 'recover' } else { 'readonly' })
    host = @{
      currentUser = $currentUser
      interactiveUser = $interactiveUser
      sessionId = $sessionId
      bootId = $bootId
      sshSession = $sshSession
    }
    env = @{ ANDROID_ADB_SERVER_PORT = $env:ANDROID_ADB_SERVER_PORT }
    sdk = @{ candidates = $candidates }
    port5037 = @{
      listening = $listening
      address = $address
      ownerPid = $ownerPid
      ownerName = $ownerName
      ownerPath = $ownerPath
      ownerUser = $ownerUser
    }
    processes = @{ adb = $adbProcs }
    usb = $usb
    adbDevices = $adbDevices
    screen = $screen
    foreground = $foreground
    packages = $packages
    previous = $previous
  }
}

function Start-TrustedLoopbackAdb([string]$AdbPath) {
  if ([string]::IsNullOrWhiteSpace($AdbPath) -or -not (Test-Path -LiteralPath $AdbPath)) {
    throw 'trusted adb missing'
  }
  if (-not $AdbPath.ToLowerInvariant().StartsWith('d:\')) { throw 'sdk not on D:' }
  if ($env:ANDROID_ADB_SERVER_PORT -and $env:ANDROID_ADB_SERVER_PORT -ne '5037') {
    throw 'refusing to change or honor a non-5037 adb port'
  }
  # start-server binds the default local port; do not pass -a, do not kill other processes.
  & $AdbPath start-server | Out-Null
}

# ---- main ----
$obs = $null
if ($FixturePath) {
  $obs = ConvertTo-PlainObject (Get-Content -LiteralPath $FixturePath -Raw -Encoding UTF8 | ConvertFrom-Json)
  if ($Recover) { $obs['mode'] = 'recover' }
  elseif (-not (Get-MapValue $obs 'mode' $null)) { $obs['mode'] = 'readonly' }
} else {
  $obs = Get-LiveObservation -AllowStart:$Recover
}

$report = Invoke-PreflightEvaluate $obs

if ($Recover -and $report.recover.allowed -and $report.recover.started -and -not $FixturePath) {
  Start-TrustedLoopbackAdb ([string]$report.trustedAdbPath)
  $obs = Get-LiveObservation
  $obs['mode'] = 'recover'
  $second = Invoke-PreflightEvaluate $obs
  $second.recover = $report.recover
  $second.actionsTaken = @($report.actionsTaken)
  $second.daemon.startedByThisRun = $true
  $report = $second
}

$report.Remove('trustedAdbPath') | Out-Null

if ($WriteState -and $StatePath) {
  $deviceHash = $null
  if (@($report.devices).Count -gt 0) { $deviceHash = $report.devices[0].idHash }
  $state = @{
    user = [string](Get-MapValue $obs.host 'currentUser' '')
    bootId = [string](Get-MapValue $obs.host 'bootId' '')
    deviceIdHash = $deviceHash
    daemonListening = [bool]$report.port5037.listening
    sessionId = Get-MapValue $obs.host 'sessionId' $null
    adbParentPid = $report.daemon.parentPid
    parentWasSsh = [bool](Get-MapValue $obs.host 'sshSession' $false)
  }
  $state | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $StatePath -Encoding UTF8
}

$json = $report | ConvertTo-Json -Depth 8
if ($OutPath) { Set-Content -LiteralPath $OutPath -Value $json -Encoding UTF8 }
$json
if ($report.stop) { exit 2 } else { exit 0 }
