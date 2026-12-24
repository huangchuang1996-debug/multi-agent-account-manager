// PRISM1222-G07: Mate50 RS collect with physical panel off, dual Windows view,
// wrap-up, and one 30-minute missing-connection retry.
// Reuses G01 preflight facts and F04 claim/frame contracts. Does not unlock,
// wake, fake a black frame, or treat two local scrcpy windows as dual-end.

export const G07_PUBLIC_PACKAGES = [
  "com.dianping.v1",
  "com.sankuai.meituan",
  "com.ss.android.ugc.aweme",
  "com.xingin.xhs",
] as const;

export const G07_HOSTS = { controller: "084", viewer: "Lenovo" } as const;
export const G07_RETRY_MS = 30 * 60 * 1000;
// 观测新鲜度上限：两个宿主周期。凡依赖连接证据的决定，陈旧观测一律明示阻塞，
// 不得把导入时刻的快照冒充为当前连接状态（G07-R1 评审修复）。
export const G07_OBSERVATION_FRESH_MS = 120_000;
export const G07_DISPLAY_IDLE_SEC = 600;
export const G07_SCRCPY_PANEL_OFF = ["--turn-screen-off", "--no-power-on"] as const;
export const G07_SCRCPY_VIEW_ONLY = ["--no-control"] as const;

export type G07StopReason =
  | "screen_unknown"
  | "panel_not_off"
  | "panel_rebound"
  | "locked"
  | "identity_unknown"
  | "not_target_foreground"
  | "private_content"
  | "stale_frame"
  | "disconnected"
  | "no_trusted_dual_projection"
  | "dual_end_lost"
  | "second_controller"
  | "takeover_conflict"
  | "user_reclaimed"
  | "stop_control_requested"
  | "phone_on_two_hosts"
  | "fake_panel_off"
  | "g01_preflight_blocked"
  | "f04_claim_missing"
  | "owner_unlock_missing"
  | "session_already_started"
  | "session_stopped"
  | "control_not_restored"
  | "view_only_unknown"
  | "view_only_fabricated";

export type G07Observation = {
  now: number;
  taskId: string;
  holder: string;
  controllerHost: string;
  viewerHost: string;
  phoneHost: string;
  phoneHosts?: string[];
  connected: boolean;
  locked: boolean | null;
  panelOff: boolean | null;
  panelOffMethod?: "scrcpy-turn-screen-off" | "cmd-display-power-off" | "brightness-min" | "black-overlay" | "black-frame" | "unknown";
  unlockedByOwner: boolean;
  identityKnown: boolean;
  foregroundPackage?: string | null;
  pageKind?: "public" | "private" | "unknown";
  frameVersion?: number;
  lastAcceptedFrame?: number;
  controllerFrame?: { host: string; taskId: string; frameVersion: number; at: number; fake?: boolean };
  viewerFrame?: { host: string; taskId: string; frameVersion: number; at: number; fake?: boolean };
  dualChannel?: "authorized-intranet" | "os-native-cast" | "two-scrcpy-instances" | "none";
  viewOnlyRunning?: boolean | null;
  takeoverConflict?: boolean;
  userReclaimed?: boolean;
  stopControlRequested?: boolean;
  g01Ready?: boolean;
  f04Claimed?: boolean;
  liveTaskAlive?: boolean;
};

export type G07Gate = {
  allowCollect: boolean;
  transmit: boolean;
  stop: boolean;
  reasons: G07StopReason[];
  panelOffIsNotLock: true;
  panelOffIsNotOffline: true;
  fakeSuccess: false;
};

const PUBLIC = new Set<string>(G07_PUBLIC_PACKAGES);

export function isHuaweiMate50RS(model: string): boolean {
  const text = String(model || "").toLowerCase().replace(/[\s_-]+/g, "");
  return text.includes("mate50") && (text.includes("rs") || text.includes("porsche"));
}

export function distinguishPanelAndLock(obs: Pick<G07Observation, "locked" | "panelOff" | "connected">) {
  return {
    locked: obs.locked,
    panelOff: obs.panelOff,
    connected: obs.connected,
    panelOffIsNotLock: true as const,
    panelOffIsNotOffline: true as const,
    screenOffRequestedStopsCollect: false as const,
    f04Conflict: "F04 claimHuaweiMate50RS/reclaimHuaweiCompetitorDevice 把 screenOffRequested 当成停控停传；G07 要求面板灭且未锁时继续采集。集成时不得把面板灭写成锁屏或 screenOffRequested。",
  };
}

function fakePanel(method: G07Observation["panelOffMethod"]) {
  return method === "brightness-min" || method === "black-overlay" || method === "black-frame";
}

function officialPanel(method: G07Observation["panelOffMethod"]) {
  return method === "scrcpy-turn-screen-off" || method === "cmd-display-power-off";
}

function frameFresh(frame: G07Observation["controllerFrame"], obs: G07Observation) {
  if (!frame || frame.fake) return false;
  if (frame.taskId !== obs.taskId) return false;
  if (!Number.isSafeInteger(frame.frameVersion) || frame.frameVersion <= 0) return false;
  if (obs.lastAcceptedFrame != null && frame.frameVersion <= obs.lastAcceptedFrame) return false;
  if (obs.now - frame.at > 5_000) return false;
  return true;
}

export function evaluateG07CollectGate(obs: G07Observation): G07Gate {
  const reasons: G07StopReason[] = [];
  if (obs.g01Ready === false) reasons.push("g01_preflight_blocked");
  if (obs.f04Claimed === false) reasons.push("f04_claim_missing");
  if (!obs.identityKnown || !obs.holder) reasons.push("identity_unknown");
  if (obs.unlockedByOwner !== true) reasons.push("owner_unlock_missing");
  if (obs.userReclaimed) reasons.push("user_reclaimed");
  if (obs.stopControlRequested) reasons.push("stop_control_requested");
  if (obs.takeoverConflict) reasons.push("takeover_conflict");
  if (!obs.connected) reasons.push("disconnected");
  if (obs.locked === true) reasons.push("locked");
  if (obs.locked == null || obs.panelOff == null) reasons.push("screen_unknown");
  if (fakePanel(obs.panelOffMethod)) reasons.push("fake_panel_off");
  if (obs.panelOff === false) reasons.push(obs.panelOffMethod ? "panel_rebound" : "panel_not_off");
  if (obs.panelOff === true && !officialPanel(obs.panelOffMethod) && !fakePanel(obs.panelOffMethod)) {
    reasons.push("panel_not_off");
  }
  const hosts = obs.phoneHosts ?? [obs.phoneHost];
  if (hosts.filter(Boolean).length !== 1 || obs.phoneHost !== G07_HOSTS.controller) reasons.push("phone_on_two_hosts");
  if (obs.controllerHost !== G07_HOSTS.controller || obs.holder !== "05") reasons.push("second_controller");
  if (obs.viewerHost !== G07_HOSTS.viewer) reasons.push("no_trusted_dual_projection");
  if (obs.dualChannel !== "authorized-intranet" && obs.dualChannel !== "os-native-cast") {
    reasons.push("no_trusted_dual_projection");
  }
  if (obs.dualChannel === "two-scrcpy-instances") reasons.push("no_trusted_dual_projection");
  if (obs.viewOnlyRunning === true || obs.viewOnlyRunning === false) reasons.push("view_only_fabricated");
  const controllerOk = frameFresh(obs.controllerFrame, obs);
  const viewerOk = frameFresh(obs.viewerFrame, obs);
  if (!controllerOk || !viewerOk) {
    if (obs.controllerFrame || obs.viewerFrame) reasons.push(controllerOk !== viewerOk ? "dual_end_lost" : "stale_frame");
    else reasons.push("no_trusted_dual_projection");
  } else if (obs.controllerFrame && obs.viewerFrame && obs.controllerFrame.frameVersion !== obs.viewerFrame.frameVersion) {
    reasons.push("dual_end_lost");
  }
  if ((obs.viewOnlyRunning === null || obs.viewOnlyRunning === undefined) && (!controllerOk || !viewerOk)) {
    reasons.push("view_only_unknown");
  }
  if (obs.pageKind === "private") reasons.push("private_content");
  if (obs.pageKind !== "public" || !obs.foregroundPackage || !PUBLIC.has(obs.foregroundPackage)) {
    reasons.push("not_target_foreground");
  }
  const unique = [...new Set(reasons)];
  const stop = unique.length > 0;
  return {
    allowCollect: !stop,
    transmit: !stop,
    stop,
    reasons: unique,
    panelOffIsNotLock: true,
    panelOffIsNotOffline: true,
    fakeSuccess: false,
  };
}

export function planG07MirrorStart(model: string, obs: G07Observation | null) {
  if (!isHuaweiMate50RS(model)) {
    return { gated: false, allow: true, reason: "非 Mate50 RS，不走 G07 采集闸门" };
  }
  if (!obs) {
    return {
      gated: true,
      allow: false,
      reason: "Mate50 RS 采集前缺少 G07 观察：须先核 G01 自检、05 领取、物理面板已灭、双端新帧和可信投映",
      reasons: ["screen_unknown", "no_trusted_dual_projection"] as G07StopReason[],
    };
  }
  const gate = evaluateG07CollectGate(obs);
  return { gated: true, allow: gate.allowCollect, reason: gate.reasons.join(",") || "ok", reasons: gate.reasons, gate };
}

export type G07SessionState = {
  sessionId: string;
  taskId: string;
  started: boolean;
  stopped: boolean;
  controllerHost: string;
  startCount: number;
  stopCount: number;
};

export function planG07SessionStart(current: G07SessionState | null, obs: G07Observation) {
  const gate = evaluateG07CollectGate(obs);
  if (current?.started && !current.stopped) {
    return {
      allow: false,
      transmit: false,
      reason: "session_already_started" as const,
      session: { ...current, startCount: current.startCount + 1 },
      gate,
    };
  }
  if (!gate.allowCollect) {
    return { allow: false, transmit: false, reason: gate.reasons[0] ?? "screen_unknown", session: current, gate };
  }
  return {
    allow: true,
    transmit: true,
    reason: "ok",
    session: {
      sessionId: current?.sessionId ?? `g07-${obs.taskId}`,
      taskId: obs.taskId,
      started: true,
      stopped: false,
      controllerHost: obs.controllerHost,
      startCount: (current?.startCount ?? 0) + 1,
      stopCount: current?.stopCount ?? 0,
    },
    gate,
  };
}

export function planG07SessionStop(current: G07SessionState | null) {
  if (!current) {
    return { stopped: true, transmit: false, idempotent: true, reason: "无本任务会话可终止", session: null };
  }
  return {
    stopped: true,
    transmit: false,
    idempotent: current.stopped,
    reason: current.stopped ? "会话已终止，重复终止只收本任务资源" : "终止本任务投映并停止传画面",
    session: { ...current, started: false, stopped: true, stopCount: current.stopCount + 1 },
  };
}

export function planG07RestoreControl(current: G07SessionState | null, obs: G07Observation) {
  const gate = evaluateG07CollectGate(obs);
  if (!current || current.stopped || !current.started) {
    return { allow: false, transmit: false, reason: "session_stopped" as const, gate };
  }
  if (obs.userReclaimed || obs.holder !== "05" || obs.controllerHost !== G07_HOSTS.controller) {
    return { allow: false, transmit: false, reason: "control_not_restored" as const, gate };
  }
  if (!gate.allowCollect) {
    return { allow: false, transmit: false, reason: gate.reasons[0] ?? "control_not_restored", gate };
  }
  return { allow: true, transmit: true, reason: "ok", gate };
}

export type G07WrapRequest = {
  outcome: "completed" | "partial" | "failed" | "cancelled";
  stillOnAuthorizedPage: boolean;
  sameHost: boolean;
  locked: boolean | null;
  exclusive: boolean;
  userReclaimed?: boolean;
  privateForeground?: boolean;
  connected: boolean;
  panelOff: boolean | null;
  reconnectedLate?: boolean;
};

export function planG07WrapUp(req: G07WrapRequest) {
  const stopTransmitFirst = true;
  const closeOwnWindowsOnly = true;
  if (req.reconnectedLate) {
    return { stopTransmitFirst, home: false, transmitDesktop: false, keepPanelOff: false, release: false, closeOwnWindowsOnly, reason: "重连后禁止迟到归位" };
  }
  if (req.userReclaimed) {
    return { stopTransmitFirst, home: false, transmitDesktop: false, keepPanelOff: false, release: true, closeOwnWindowsOnly, reason: "用户已收回，禁止抢操作" };
  }
  if (!req.connected) {
    return { stopTransmitFirst, home: false, transmitDesktop: false, keepPanelOff: false, release: true, closeOwnWindowsOnly, reason: "断线，无法安全归位" };
  }
  if (req.locked !== false) {
    return { stopTransmitFirst, home: false, transmitDesktop: false, keepPanelOff: false, release: true, closeOwnWindowsOnly, reason: "锁屏或锁屏状态不明，禁止 Home 或唤醒" };
  }
  if (req.privateForeground || !req.stillOnAuthorizedPage) {
    return { stopTransmitFirst, home: false, transmitDesktop: false, keepPanelOff: req.panelOff === true, release: true, closeOwnWindowsOnly, reason: "已离开授权采集页或进入私密应用，禁止抢操作" };
  }
  if (!req.sameHost || !req.exclusive) {
    return { stopTransmitFirst, home: false, transmitDesktop: false, keepPanelOff: req.panelOff === true, release: false, closeOwnWindowsOnly, reason: "非同机或非本任务独占，禁止归位" };
  }
  return {
    stopTransmitFirst,
    home: true,
    homeAction: "system-home",
    readBack: "launcher",
    transmitDesktop: false,
    keepPanelOff: true,
    endProjection: true,
    release: true,
    closeOwnWindowsOnly,
    killApp: false,
    clearRecents: false,
    logout: false,
    reason: `采集${req.outcome}后先停传，再系统 Home 回桌面并回读，维持面板黑屏`,
  };
}

export type G07RetryTask = {
  businessDay: string;
  storeId: string;
  platform: string;
  taskId: string;
  deviceId: string;
  timeZone: string;
  dueAt: number;
  status: "scheduled" | "waiting_retry" | "pending_access" | "completed" | "paused" | "revoked" | "superseded" | "running";
  retryCount: number;
  nextDueAt?: number;
  lastDetectAt?: number;
  executorId?: string;
  terminalOutcome?: "completed" | "partial" | "failed" | "cancelled";
  // 执行证据：派发被执行器真实消费的时间与备注。
  // 缺失表示仅写了台账未曾执行——验回执依赖本字段（G07-R2 评审修复）。
  executedAt?: number;
  executionNote?: string;
};

export type G07RetryObservation = {
  now: number;
  connected: boolean;
  locked: boolean | null;
  // 物理屏幕状态：true=亮屏，false=黑屏（面板灭），null/缺省=未知。
  // 未知不得冒充黑屏——补采派发前必须有真实观测实证（G07-R2 评审修复）。
  displayOn?: boolean | null;
  authorized: boolean;
  userReclaimed?: boolean;
  taskValid: boolean;
  executorId: string;
};

export function retryKey(task: Pick<G07RetryTask, "businessDay" | "storeId" | "platform" | "taskId" | "deviceId" | "timeZone">) {
  return [task.businessDay, task.storeId, task.platform, task.taskId, task.deviceId, task.timeZone].join("|");
}

export function planG07MissingConnectionRetry(task: G07RetryTask, obs: G07RetryObservation, tickNow = Date.now()) {
  const key = retryKey(task);
  if (["completed", "paused", "revoked", "superseded"].includes(task.status)) {
    return { key, action: "skip" as const, reason: `任务已${task.status}，不再执行`, task };
  }
  if (obs.userReclaimed) return { key, action: "skip" as const, reason: "人工收回，不再补采", task: { ...task, status: "revoked" as const } };
  if (!obs.taskValid) return { key, action: "skip" as const, reason: "任务有效期已过", task };
  if (obs.locked === true) return { key, action: "blocked_locked" as const, reason: "锁屏不当作未连接，不自动解锁", task };
  if (!obs.authorized) return { key, action: "blocked_unauthorized" as const, reason: "未授权不当作未连接", task };

  // 等待判定只看真实时钟：观测快照的 now 是取证时刻不是当前时间——
  // 用 obs.now 比较会让到期任务永远卡在等待（评审复现的静默卡死）。
  if (task.status === "waiting_retry" && task.nextDueAt && tickNow < task.nextDueAt) {
    return { key, action: "wait" as const, reason: "未到 30 分钟，提前恢复也不提前执行", task };
  }
  // 新鲜度门：凡依赖连接证据的决定（到期判定/派发/终结），陈旧观测一律明示阻塞。
  const observationStale = tickNow - obs.now > G07_OBSERVATION_FRESH_MS;
  if (observationStale) {
    return {
      key,
      action: "blocked_observation" as const,
      reason: "补采观测不可用或已陈旧，明示阻塞；不拿陈旧证据冒充连接状态，等待新鲜授权观测",
      task,
    };
  }

  if (!obs.connected) {
    if (task.retryCount >= 1 || task.status === "pending_access" || task.status === "running") {
      return {
        key,
        action: "pending_access" as const,
        reason: "补采后仍无连接，标待接入并合并报告，不无限重试",
        task: { ...task, status: "pending_access" as const },
      };
    }
    if (task.status === "waiting_retry") {
      return {
        key,
        action: "pending_access" as const,
        reason: "补采时刻仍无连接，标待接入并合并报告，不无限重试",
        task: { ...task, status: "pending_access" as const, lastDetectAt: tickNow },
      };
    }
    const nextDueAt = tickNow + G07_RETRY_MS;
    return {
      key,
      action: "schedule_retry" as const,
      reason: "计划时刻未连接，持久化 30 分钟后仅补这一次",
      task: {
        ...task,
        status: "waiting_retry" as const,
        retryCount: 0,
        lastDetectAt: tickNow,
        nextDueAt,
        businessDay: task.businessDay,
        storeId: task.storeId,
        platform: task.platform,
        taskId: task.taskId,
        deviceId: task.deviceId,
        timeZone: task.timeZone,
      },
    };
  }

  // 已连接区域先分执行身份：Lenovo/unknown 只看——他们的 tick 不评估派发条件，
  // 一律 skip 而非阻塞（阻塞是控制端决策语义，不是旁观端的）。
  if (obs.executorId !== G07_HOSTS.controller) {
    return { key, action: "skip" as const, reason: "仅 084 可执行补采，Lenovo 只看不跑", task };
  }

  // 派发前安全门（G07-R2 评审修复）：
  // 锁屏与物理屏幕状态必须是**实证**，未知一律明示阻塞等待真实观测——
  // 生产 scan 只给 locked:null，凡把未知当可派发即在锁屏设备上贸然启动采集。
  if (obs.locked == null) {
    return {
      key,
      action: "blocked_lock_unknown" as const,
      reason: "锁屏状态未知，等待真实观测补齐锁屏证据；不把未知当解锁贸然派发",
      task,
    };
  }
  if (obs.displayOn == null) {
    return {
      key,
      action: "blocked_screen_unknown" as const,
      reason: "物理屏幕状态未知，等待真实观测补齐黑屏证据；不把未知当黑屏贸然派发",
      task,
    };
  }
  if (obs.displayOn === true) {
    return {
      key,
      action: "blocked_screen_on" as const,
      reason: "物理屏幕仍亮，黑屏条件未齐备；等待面板灭后按实证派发，不抢操作",
      task,
    };
  }

  if (task.status === "waiting_retry") {
    if (task.executorId && task.executorId !== obs.executorId) {
      return { key, action: "skip" as const, reason: "另一执行端已领取补采，禁止双重补采", task };
    }
    return {
      key,
      action: "run_retry" as const,
      reason: "到达 30 分钟且重验通过，仅补这一次",
      task: { ...task, status: "running" as const, retryCount: 1, executorId: obs.executorId },
    };
  }

  if (task.status === "running") {
    if (task.executedAt) {
      return { key, action: "skip" as const, reason: "采集已在执行，禁止二次启动", task };
    }
    // 未知执行态（P0 评审修复）：running 但无 executedAt——执行确认从未持久化，
    // 系崩溃或竞态遗留。走到这里说明全部派发安全门已按新鲜重观测通过（先核），
    // 发出验核派发：消费端按同一执行器补验一次并持久化 executedAt——
    // mirror 通道自身幂等（已运行投映回读确认不重复拉起）且失败显式终结。
    // 任务状态不变更：executedAt 持久化之前，任何重启都能看到同一未知态。
    return { key, action: "verify_running" as const, reason: "执行确认缺失，经新鲜重观测核验后补验一次", task };
  }
  return { key, action: "run" as const, reason: "首次计划执行", task: { ...task, status: "running" as const, executorId: obs.executorId } };
}

export function serializeG07RetryLedger(tasks: G07RetryTask[]) {
  return { version: 1, tasks: tasks.map((task) => ({ ...task })) };
}

export function restoreG07RetryLedger(raw: { tasks?: G07RetryTask[] } | G07RetryTask[] | null | undefined) {
  const tasks = Array.isArray(raw) ? raw : raw?.tasks ?? [];
  return tasks.map((task) => ({ ...task }));
}

export function tickG07PhoneRetries(tasks: G07RetryTask[], obsByKey: Record<string, G07RetryObservation>, executorId: string, tickNow = Date.now()) {
  const receipts: { key: string; action: string; reason: string; nextDueAt?: number | null }[] = [];
  const next = [];
  for (const task of tasks) {
    const key = retryKey(task);
    const base = obsByKey[key];
    if (!base) {
      next.push(task);
      receipts.push({ key, action: "skip", reason: "本轮无观察，保持原状态" });
      continue;
    }
    const planned = planG07MissingConnectionRetry(task, { ...base, executorId }, tickNow);
    next.push(planned.task);
    receipts.push({ key, action: planned.action, reason: planned.reason, nextDueAt: planned.task.nextDueAt ?? null });
  }
  return { tasks: next, receipts, busyWait: false, fullBatchRerun: false };
}

export function planG07DisplayIdle(input: {
  acTimeoutSec: number | null;
  dcTimeoutSec: number | null;
  sleepSec: number | null;
  hibernateSec: number | null;
  groupPolicyBlocks?: boolean;
  appBlocksDisplayOff?: boolean;
  liveTaskAlive?: boolean;
  manualOverride?: boolean;
}) {
  if (input.groupPolicyBlocks) {
    return { apply: false, reason: "组策略阻止显示器息屏，只报告不强制", targetSec: G07_DISPLAY_IDLE_SEC };
  }
  if (input.appBlocksDisplayOff) {
    return { apply: false, reason: "应用阻止显示器息屏，只报告不强关应用", targetSec: G07_DISPLAY_IDLE_SEC };
  }
  if (input.liveTaskAlive || input.manualOverride) {
    return { apply: false, reason: "直播或手动操作优先，本轮不改显示超时", targetSec: G07_DISPLAY_IDLE_SEC };
  }
  const already = input.acTimeoutSec === G07_DISPLAY_IDLE_SEC && input.dcTimeoutSec === G07_DISPLAY_IDLE_SEC;
  return {
    apply: !already,
    idempotent: already,
    reason: already ? "接电与电池显示超时已是 600 秒" : "仅把接电/电池显示器空闲超时设为 600 秒",
    targetSec: G07_DISPLAY_IDLE_SEC,
    changeSleep: false,
    changeHibernate: false,
    mouseJitter: false,
    keepAwake: false,
  };
}

export function planG07DisplayOffAfterIdle(input: {
  idleSec: number;
  acTimeoutSec: number | null;
  dcTimeoutSec: number | null;
  onBattery?: boolean;
  liveTaskAlive?: boolean;
  manualOverride?: boolean;
}) {
  if (input.liveTaskAlive || input.manualOverride) {
    return { displayOff: false, reason: "直播或手动操作优先，显示器保持点亮", targetSec: G07_DISPLAY_IDLE_SEC };
  }
  const timeout = input.onBattery ? input.dcTimeoutSec : input.acTimeoutSec;
  if (timeout !== G07_DISPLAY_IDLE_SEC) {
    return { displayOff: false, reason: "显示超时尚未设为 600 秒，不能记为已按本单息屏", targetSec: G07_DISPLAY_IDLE_SEC };
  }
  if (input.idleSec < G07_DISPLAY_IDLE_SEC) {
    return { displayOff: false, reason: "空闲不足 600 秒，显示器不得提前熄灭", targetSec: G07_DISPLAY_IDLE_SEC };
  }
  return { displayOff: true, reason: "空闲已满 600 秒，仅允许显示器息屏，系统不睡眠", targetSec: G07_DISPLAY_IDLE_SEC };
}

export function planG07DisplayIdleRollback(backup: { scheme?: string; acTimeoutSec: number | null; dcTimeoutSec: number | null } | null) {
  if (!backup || backup.acTimeoutSec == null || backup.dcTimeoutSec == null) {
    return { apply: false, reason: "无活动方案备份，拒绝回滚" };
  }
  return {
    apply: true,
    scheme: backup.scheme ?? null,
    acTimeoutSec: backup.acTimeoutSec,
    dcTimeoutSec: backup.dcTimeoutSec,
    changeSleep: false,
    changeHibernate: false,
    reason: "按备份恢复接电/电池显示超时，不改睡眠休眠",
  };
}

let g07Observation: G07Observation | null = null;
let g07RetryTasks: G07RetryTask[] = [];
let g07RetryObservations: Record<string, G07RetryObservation> | null = null;

export function setG07Observation(obs: G07Observation | null) {
  g07Observation = obs;
}

export function currentG07Observation() {
  return g07Observation;
}

export function setG07RetryTasks(tasks: G07RetryTask[]) {
  g07RetryTasks = tasks.slice();
}

export function currentG07RetryTasks() {
  return g07RetryTasks.slice();
}

export function setG07RetryObservations(obsByKey: Record<string, G07RetryObservation> | null) {
  g07RetryObservations = obsByKey ? { ...obsByKey } : null;
}

export function tickStoredG07Retries(obsByKey: Record<string, G07RetryObservation>, executorId: string, tickNow = Date.now()) {
  const result = tickG07PhoneRetries(g07RetryTasks, obsByKey, executorId, tickNow);
  g07RetryTasks = result.tasks;
  return result;
}

export function tickStoredG07RetriesIfObserved(executorId: string, tickNow = Date.now()) {
  if (!g07RetryObservations) {
    return { tasks: g07RetryTasks.slice(), receipts: [], busyWait: false, fullBatchRerun: false, skipped: true as const };
  }
  return { ...tickStoredG07Retries(g07RetryObservations, executorId, tickNow), skipped: false as const };
}

export function summarizeG07Retries() {
  const waiting = g07RetryTasks.filter((t) => t.status === "waiting_retry").length;
  const pending = g07RetryTasks.filter((t) => t.status === "pending_access").length;
  if (!waiting && !pending) return "G07 无待补采";
  return `G07 待补采 ${waiting}，待接入 ${pending}；缺连接只补一次，30 分钟内不提前执行`;
}

export const G07_F04_CALL_SITES = [
  "F04 src/prism-devices.ts claim05 -> claimHuaweiMate50RS -> inspect(claim,id,05)",
  "F04 reclaimHuaweiCompetitorDevice / performCompetitorFrameAction",
  "G01 scripts/prism-phone-preflight.ps1 f04Handover",
  "G07 src/prism-devices.ts mirror Mate50 -> planG07MirrorStart",
  "G07 src/prism-ops-schedule.ts bindOpsSchedule -> tickStoredG07RetriesIfObserved + summarizeG07Retries",
  "G07 scripts/prism-g07-schedule.mjs tickG07PhoneRetries + persist ledger",
] as const;
