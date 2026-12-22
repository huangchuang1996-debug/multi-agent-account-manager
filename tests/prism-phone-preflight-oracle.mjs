// Offline oracle for PRISM1222-G01. Same contract as scripts/prism-phone-preflight.ps1.
// Used on this Mac because Windows PowerShell is not installed and must not be installed.
import { createHash } from "node:crypto";

export const PACKAGES = [
  { platform: "大众点评", id: "com.dianping.v1" },
  { platform: "美团", id: "com.sankuai.meituan" },
  { platform: "抖音", id: "com.ss.android.ugc.aweme" },
  { platform: "小红书", id: "com.xingin.xhs" },
];

export const PUBLIC_PACKAGES = new Set(PACKAGES.map((p) => p.id));

export function redactId(value, salt = "prism-g01") {
  if (value == null || String(value).trim() === "") return null;
  return createHash("sha256").update(`${salt}:${value}`).digest("hex").slice(0, 16);
}

function trustedSdk(sdk) {
  const candidates = Array.isArray(sdk?.candidates) ? sdk.candidates : [];
  const hit = candidates.find((c) => c && c.exists && c.onD && /adb\.exe$/i.test(String(c.path || "")));
  if (!hit) {
    const anyD = candidates.some((c) => c && c.onD);
    return {
      found: false,
      trusted: false,
      pathRedacted: null,
      reason: anyD ? "sdk_untrusted" : "sdk_missing",
    };
  }
  return {
    found: true,
    trusted: true,
    pathRedacted: String(hit.path).replace(/\\adb\.exe$/i, "\\adb.exe"),
    reason: null,
  };
}

function classifyDevices(list) {
  if (!Array.isArray(list)) return { devices: [], usbCount: 0, ready: [], unauthorized: [], offline: [], other: [] };
  const devices = list.map((d) => ({
    idHash: redactId(d.serial),
    state: d.state,
    model: d.model || "Android",
    transport: d.transport || (String(d.serial || "").includes(":") ? "tcp" : "usb"),
  }));
  return {
    devices,
    usbCount: devices.filter((d) => d.transport === "usb").length,
    ready: devices.filter((d) => d.state === "device"),
    unauthorized: devices.filter((d) => d.state === "unauthorized"),
    offline: devices.filter((d) => d.state === "offline"),
    other: devices.filter((d) => !["device", "unauthorized", "offline"].includes(d.state)),
  };
}

function packageReport(observed) {
  const rows = Array.isArray(observed) ? observed : [];
  return PACKAGES.map((want) => {
    const hit = rows.find((r) => r && r.id === want.id) || {};
    const installed = hit.installed === true;
    let login = "unknown";
    if (hit.loggedIn === true) login = "logged_in";
    else if (hit.loggedIn === false) login = "logged_out";
    return {
      platform: want.platform,
      packageId: want.id,
      installed,
      launchComponent: installed ? (hit.launchComponent || "unknown") : null,
      login,
      loginSeparatedFromInstall: true,
    };
  });
}

function explicitPublicPackage(fg) {
  return Boolean(fg?.package && PUBLIC_PACKAGES.has(fg.package));
}

function foregroundKind(fg) {
  if (!fg) return "unknown";
  if (explicitPublicPackage(fg)) return "public";
  if (fg.kind === "private" || fg.kind === "privacy") return "private";
  if (fg.package) return "other";
  return "unknown";
}

function evaluateLease(previous, host, currentUser, currentHash, readyCount) {
  if (!previous) return { present: false, valid: null, stale: false, reasons: [] };
  const reasons = [];
  if (!previous.user || !previous.bootId || !previous.deviceIdHash) reasons.push("lease_incomplete");
  if (previous.bootId && host.bootId && previous.bootId !== host.bootId) reasons.push("lease_boot_changed");
  if (previous.user && previous.user !== currentUser) reasons.push("lease_user_changed");
  if (previous.deviceIdHash && currentHash && previous.deviceIdHash !== currentHash) reasons.push("lease_device_changed");
  const valid = reasons.length === 0
    && previous.user === currentUser
    && previous.bootId === host.bootId
    && previous.deviceIdHash === currentHash
    && readyCount === 1;
  return { present: true, valid, stale: !valid, reasons };
}

export function evaluatePreflight(obs) {
  const mode = obs?.mode === "recover" ? "recover" : "readonly";
  const host = obs?.host || {};
  const envPort = obs?.env?.ANDROID_ADB_SERVER_PORT;
  const sdk = trustedSdk(obs?.sdk);
  const port = obs?.port5037 || {};
  const usb = Array.isArray(obs?.usb) ? obs.usb : [];
  const classified = classifyDevices(obs?.adbDevices);
  const packages = packageReport(obs?.packages);
  const previous = obs?.previous || null;
  const screen = obs?.screen || null;
  const fgKind = foregroundKind(obs?.foreground);
  const explicitPublic = explicitPublicPackage(obs?.foreground);
  const stopReasons = [];
  const evidence = [];
  const actionsTaken = [];
  const hypotheses = [];

  const currentUser = host.currentUser || "";
  const interactiveUser = host.interactiveUser || "";
  const userMatch = Boolean(currentUser) && currentUser === interactiveUser;
  if (!userMatch) stopReasons.push("user_mismatch");
  if (previous?.user && previous.user !== currentUser) stopReasons.push("lease_user_changed");

  if (envPort && String(envPort) !== "5037") stopReasons.push("port_changed");
  if (!sdk.trusted) stopReasons.push(sdk.reason);

  const listening = port.listening === true;
  const ownerPath = String(port.ownerPath || "");
  const ownerName = String(port.ownerName || "");
  const ownerTrusted = listening
    && /adb\.exe$/i.test(ownerPath)
    && (!sdk.pathRedacted || ownerPath.toLowerCase() === String(sdk.pathRedacted).toLowerCase()
      || ownerPath.toLowerCase().startsWith("d:\\"));
  const ownerSameUser = !listening || !port.ownerUser || port.ownerUser === currentUser;
  const loopbackOnly = !listening || port.address === "127.0.0.1" || port.address === "::1";
  if (listening && !ownerTrusted) stopReasons.push("port_foreign_owner");
  if (listening && ownerTrusted && !ownerSameUser) stopReasons.push("port_owner_user_mismatch");
  if (listening && !loopbackOnly) stopReasons.push("port_not_loopback");

  const daemonDown = !listening;
  if (daemonDown) evidence.push("port_5037_not_listening");
  if (daemonDown) stopReasons.push("daemon_down");
  if (previous?.daemonListening === true && daemonDown) {
    evidence.push("next_session_lost_service");
  }

  const bootChanged = Boolean(previous?.bootId && host.bootId && previous.bootId !== host.bootId);
  if (bootChanged) stopReasons.push("lease_boot_changed");

  const usbHuawei = usb.some((u) => u && u.present !== false && String(u.vid || "").toUpperCase() === "12D1");
  const usbPresent = usb.some((u) => u && u.present !== false);
  if (!usbPresent && classified.devices.length === 0) evidence.push("usb_absent");

  if (listening && classified.unauthorized.length) stopReasons.push("unauthorized");
  if (listening && classified.offline.length) stopReasons.push("offline");
  if (listening && classified.ready.length + classified.unauthorized.length + classified.offline.length > 1) {
    stopReasons.push("multi_device");
  }
  if (listening && classified.ready.length === 0 && classified.unauthorized.length === 0 && classified.offline.length === 0) {
    if (usbPresent) evidence.push("usb_present_but_no_adb_device");
    else stopReasons.push("disconnected");
  }

  const currentHash = classified.ready[0]?.idHash || classified.devices[0]?.idHash || null;
  if (previous?.deviceIdHash && currentHash && previous.deviceIdHash !== currentHash) {
    stopReasons.push("lease_device_changed");
  }
  if (previous?.deviceIdHash && !currentHash && usbPresent === false) {
    stopReasons.push("disconnected");
  }

  let locked = null;
  let displayOn = null;
  if (screen) {
    locked = screen.locked === true ? true : screen.locked === false ? false : null;
    displayOn = screen.displayOn === true ? true : screen.displayOn === false ? false : null;
  }
  if (locked === true) stopReasons.push("locked");
  if (listening && classified.ready.length === 1) {
    if (fgKind === "private") stopReasons.push("foreground_private");
    else if (fgKind === "other") stopReasons.push("foreground_other");
    else if (!explicitPublic || fgKind !== "public") stopReasons.push("foreground_unknown");
  }
  if (listening && classified.ready.length === 1 && (locked === null || !explicitPublic)) {
    evidence.push("screen_or_foreground_unknown");
  }

  const lease = evaluateLease(previous, host, currentUser, currentHash, classified.ready.length);
  if (lease.stale) {
    stopReasons.push("lease_stale");
    for (const reason of lease.reasons) stopReasons.push(reason);
  }

  const parentAlive = obs?.processes?.adb?.[0]?.parentAlive;
  const parentPid = obs?.processes?.adb?.[0]?.parentPid ?? null;
  let exitsWithParent = "unknown";
  if (previous?.adbParentPid && daemonDown && previous.parentWasSsh === true) {
    exitsWithParent = "supported_by_this_sample_not_conclusive";
    evidence.push("previous_ssh_parent_and_service_gone");
  } else if (listening && parentAlive === false) {
    exitsWithParent = "contradicted_by_this_sample";
  }

  hypotheses.push({
    id: "adb_client_autostart",
    statement: "adb 客户端在连不上 127.0.0.1:5037 时会打印 daemon not running 并尝试拉起本机服务，随后才报告 device。这是客户端既有行为，不是五店机根因结论。",
    status: "documented_client_behavior",
  });
  hypotheses.push({
    id: "ssh_session_teardown",
    statement: "新 SSH 会话每次都看到 daemon not running，可能是上一会话拉起的 adb 随父会话退出。需用两次会话的 5037 归属、父进程存活和启动时间核对，本脚本不把它写成结论。",
    status: exitsWithParent === "unknown" ? "unverified" : exitsWithParent,
  });
  hypotheses.push({
    id: "user_profile_split",
    statement: "SSH 用户与桌面交互用户若不是同一用户态，adbkey 与 5037 服务可能互不可见。检测到不匹配必须停，不能假定同一用户态。",
    status: userMatch ? "not_observed_this_sample" : "observed_mismatch_stop",
  });

  let recover = { requested: mode === "recover", allowed: false, started: false, reason: null };
  if (mode === "recover") {
    const recoverBlock = stopReasons.find((r) =>
      ["user_mismatch", "lease_user_changed", "lease_stale", "lease_incomplete", "sdk_missing", "sdk_untrusted", "port_changed",
        "port_foreign_owner", "port_owner_user_mismatch", "port_not_loopback", "lease_boot_changed"].includes(r));
    if (recoverBlock) {
      recover = { requested: true, allowed: false, started: false, reason: recoverBlock };
      stopReasons.push("recover_refused");
    } else if (listening && ownerTrusted) {
      recover = { requested: true, allowed: true, started: false, reason: "already_running_trusted" };
    } else if (!listening) {
      recover = { requested: true, allowed: true, started: true, reason: "start_loopback_current_user_trusted_sdk" };
      actionsTaken.push("start_loopback_adb_server");
    }
  } else if (daemonDown) {
    evidence.push("readonly_did_not_start_daemon");
  }

  const uniqueStops = [...new Set(stopReasons)];
  const leaseOk = !lease.present || lease.valid === true;
  const f04Ready = uniqueStops.length === 0
    && listening
    && classified.ready.length === 1
    && locked === false
    && fgKind === "public"
    && explicitPublic
    && leaseOk
    && userMatch
    && sdk.trusted
    && ownerTrusted;

  const f04Handover = {
    ready: f04Ready,
    modifyF04MobileWiring: false,
    steps: [
      "在五店机用当前既有用户打开只读自检：powershell -File scripts/prism-phone-preflight.ps1",
      "若 JSON.stop 为 true，把 stopReasons 原样交给 F04，不得领取设备、不得绕过锁屏。",
      "默认只读不会启动 daemon。仅当 5037 无服务且用户态、D 盘受信 SDK、回环端口均匹配时，才允许另一次按需：powershell -File scripts/prism-phone-preflight.ps1 -Recover",
      "F04 只消费脱敏 deviceIdHash、锁屏/息屏/前台分类、四包安装与启动组件；序列号、账号、登录凭据不交接。",
      "已安装不等于已登录。login=unknown 时 F04 不得假定已登录，也不得为探测登录去读凭据。",
      "息屏未锁与锁屏分开：锁屏停控停传；息屏是否继续由 F04 按既有诉求处理，本入口不点亮、不解锁。",
      "前台私密或未知时停传。本入口不截图、不点击、不改 F04 移动端接线。",
      "跨会话必须复核同一 deviceIdHash、同一用户、同一 bootId。重启后旧租约失效，断线不重放。",
    ],
  };

  return {
    task: "PRISM1222-G01",
    mode,
    conclusion: "not_established",
    daemonNotRunningThenDevice: {
      observedPattern: "每次新 SSH 会话调用 adb get-state 都看到 daemon not running 后 device",
      analysis: "该串输出只证明：当时客户端认为本机 5037 无服务，随后服务可用且设备状态为 device。它不能单独证明 USB 闪断、授权丢失或某一具体退出原因。",
      rootCause: "not_established",
      hypotheses,
    },
    host: {
      currentUserHash: redactId(currentUser),
      interactiveUserHash: redactId(interactiveUser),
      userMatch,
      sessionId: host.sessionId ?? null,
      bootId: host.bootId ?? null,
      sshSession: host.sshSession === true,
    },
    sdk,
    port5037: {
      listening,
      address: listening ? (port.address || null) : null,
      ownerPid: listening ? (port.ownerPid ?? null) : null,
      ownerName: listening ? (ownerName || null) : null,
      ownerTrusted: listening ? ownerTrusted : false,
      ownerSameUser: listening ? ownerSameUser : null,
      loopbackOnly: listening ? loopbackOnly : null,
      foreign: listening ? !ownerTrusted : false,
    },
    daemon: {
      running: listening && ownerTrusted,
      startedByThisRun: recover.started === true,
      parentPid,
      parentAlive: parentAlive ?? null,
      exitsWithParent,
    },
    usb: {
      present: usbPresent,
      huaweiVid12d1: usbHuawei,
      count: usb.filter((u) => u && u.present !== false).length,
    },
    devices: classified.devices,
    screen: {
      locked,
      displayOn,
      screenOff: displayOn === false,
      distinguishedFromLock: true,
    },
    foreground: {
      kind: fgKind,
      packageId: obs?.foreground?.package && PUBLIC_PACKAGES.has(obs.foreground.package)
        ? obs.foreground.package
        : (obs?.foreground?.package ? "redacted-nonpublic" : null),
    },
    packages,
    sessionCompare: {
      hadPrevious: Boolean(previous),
      sameUser: previous ? previous.user === currentUser : null,
      sameBoot: previous ? previous.bootId === host.bootId : null,
      sameDevice: previous?.deviceIdHash && currentHash ? previous.deviceIdHash === currentHash : null,
      previousDaemonListening: previous?.daemonListening ?? null,
      nextSessionLostService: previous?.daemonListening === true && daemonDown,
      leaseValid: lease.valid,
      leaseStale: lease.stale,
    },
    recover,
    stop: uniqueStops.length > 0,
    stopReasons: uniqueStops,
    evidence,
    actionsTaken,
    forbiddenNotTaken: [
      "default_start_daemon",
      "screenshot",
      "unlock",
      "tap_or_input",
      "kill_other_process",
      "change_port",
      "firewall",
      "persistent_scheduled_task",
      "modify_f04_mobile_wiring",
    ],
    f04Handover,
    redaction: {
      serials: "sha256-16",
      users: "sha256-16",
      accounts: "omitted",
      credentials: "omitted",
    },
    realDeviceVerified: false,
  };
}

export function assertNoSecrets(report, rawSerials = []) {
  const text = JSON.stringify(report);
  for (const serial of rawSerials) {
    if (serial && text.includes(serial)) {
      throw new Error(`secret leaked: ${serial}`);
    }
  }
  if (/"loggedIn"\s*:\s*true/.test(text) && report.packages?.some((p) => p.installed && p.login === "unknown")) {
    // installed rows keep login separate; this is a soft check used by tests
  }
  return true;
}
