// Cloud-VM readiness is five independent gates. Session age never forces a disconnect.
import {sameMerchant, type CloudEnvironment} from "./prism-cloud-guard.ts";

export const RESOURCE_AVAILABLE_MB = 1536;
export const RESOURCE_COMMIT_HEADROOM_MB = 3072;
export const REPLAY_QUEUE_SAMPLE_MS = 37 * 60_000;
export const ONLINE_DURATION_SAMPLE_MS = 4 * 60 * 60_000;

export type ReadyGateName = "resources" | "desktop" | "authorization" | "sameStoreRead" | "handoff";

export type GateResult = {
  ok: boolean;
  reason: string;
};

export type CloudVmObservation = {
  hostId: string;
  targetStore: string;
  platform: string;
  environment?: CloudEnvironment;
  resources: {
    availableMb: number;
    commitHeadroomMb: number;
    occupiedByOther?: boolean;
  };
  desktop: {
    paintReady: boolean;
    windowPresent: boolean;
    focusedAlias?: string;
    userActive?: boolean;
    memberVmMixedIntoDesktop?: boolean;
  };
  authorization: {
    purpose?: string;
    deviceId?: string;
    grantActive?: boolean;
    grantRevoked?: boolean;
    platformState?: string;
  };
  sameStoreRead: {
    currentMerchant?: string;
    readOk?: boolean;
  };
  handoff: {
    uniqueHolder?: string;
    expectedHolder?: string;
    generation?: number;
    expectedGeneration?: number;
    previousReleased?: boolean;
    complete?: boolean;
  };
};

export type CloudVmReadyResult = {
  ready: boolean;
  gates: Record<ReadyGateName, GateResult>;
  blockers: {gate: ReadyGateName; reason: string}[];
};

function finiteAtLeast(value: number, min: number) {
  return Number.isFinite(value) && value >= min;
}

function gateResources(obs: CloudVmObservation): GateResult {
  const env = obs.environment;
  if (!env?.alias.trim() || !env.persistentId.trim() || (env.reviewStatus ?? "unverified") !== "verified") {
    return {ok: false, reason: "持久环境未核验，资源门不放行"};
  }
  if (obs.resources.occupiedByOther) {
    return {ok: false, reason: "同一持久环境已被其他任务占用"};
  }
  if (!finiteAtLeast(obs.resources.availableMb, RESOURCE_AVAILABLE_MB)) {
    return {ok: false, reason: `可用内存不足 ${RESOURCE_AVAILABLE_MB}MB`};
  }
  if (!finiteAtLeast(obs.resources.commitHeadroomMb, RESOURCE_COMMIT_HEADROOM_MB)) {
    return {ok: false, reason: `提交余量不足 ${RESOURCE_COMMIT_HEADROOM_MB}MB`};
  }
  return {ok: true, reason: "资源与持久环境可用"};
}

function gateDesktop(obs: CloudVmObservation): GateResult {
  if (obs.desktop.memberVmMixedIntoDesktop) {
    return {ok: false, reason: "成员 VM 不得拼入桌面协议"};
  }
  if (!obs.desktop.windowPresent) {
    return {ok: false, reason: "未找到绑定环境的桌面窗口"};
  }
  if (!obs.desktop.paintReady) {
    return {ok: false, reason: "桌面尚未绘制就绪"};
  }
  if (obs.desktop.userActive) {
    return {ok: false, reason: "用户正在接管桌面"};
  }
  const alias = obs.environment?.alias;
  if (!alias || obs.desktop.focusedAlias !== alias) {
    return {ok: false, reason: "焦点窗口不属于绑定环境"};
  }
  return {ok: true, reason: "桌面窗口与焦点匹配"};
}

function gateAuthorization(obs: CloudVmObservation): GateResult {
  const auth = obs.authorization;
  if (!auth.purpose?.trim()) {
    return {ok: false, reason: "电脑控制缺少本次目的"};
  }
  if (!auth.deviceId?.trim() || auth.deviceId !== obs.hostId) {
    return {ok: false, reason: "电脑控制设备与目标云机不一致"};
  }
  if (auth.grantRevoked) {
    return {ok: false, reason: "授权已撤销"};
  }
  if (!auth.grantActive) {
    return {ok: false, reason: "本次电脑控制尚未授权"};
  }
  const platformState = auth.platformState ?? obs.environment?.platformStates?.[obs.platform] ?? "unknown";
  if (platformState !== "authenticated") {
    return {ok: false, reason: "目标平台登录或授权未核验"};
  }
  return {ok: true, reason: "目的、设备与授权均已核验"};
}

function gateSameStoreRead(obs: CloudVmObservation): GateResult {
  if (!obs.sameStoreRead.readOk) {
    return {ok: false, reason: "同店读取未完成"};
  }
  const merchant = obs.sameStoreRead.currentMerchant?.trim() || obs.environment?.currentMerchant?.trim() || "";
  if (!merchant) {
    return {ok: false, reason: "尚未回读商户全名"};
  }
  if (!sameMerchant(merchant, obs.targetStore)) {
    return {ok: false, reason: "当前商户与目标店不符"};
  }
  return {ok: true, reason: "同店读取与目标店一致"};
}

function gateHandoff(obs: CloudVmObservation): GateResult {
  const handoff = obs.handoff;
  if (!handoff.previousReleased) {
    return {ok: false, reason: "上一持有者尚未交还"};
  }
  if (!handoff.complete) {
    return {ok: false, reason: "交接尚未完成"};
  }
  if (!handoff.uniqueHolder?.trim() || handoff.uniqueHolder !== handoff.expectedHolder) {
    return {ok: false, reason: "执行端不是唯一持有者"};
  }
  if (!Number.isSafeInteger(handoff.generation) || handoff.generation !== handoff.expectedGeneration) {
    return {ok: false, reason: "交接代次不是最新"};
  }
  return {ok: true, reason: "交接完成且持有者唯一"};
}

export function evaluateCloudVmReady(obs: CloudVmObservation): CloudVmReadyResult {
  const gates: Record<ReadyGateName, GateResult> = {
    resources: gateResources(obs),
    desktop: gateDesktop(obs),
    authorization: gateAuthorization(obs),
    sameStoreRead: gateSameStoreRead(obs),
    handoff: gateHandoff(obs),
  };
  const blockers = (Object.entries(gates) as [ReadyGateName, GateResult][])
    .filter(([, gate]) => !gate.ok)
    .map(([gate, result]) => ({gate, reason: result.reason}));
  return {ready: blockers.length === 0, gates, blockers};
}

export type OnlineSessionInput = {
  online: boolean;
  queuedMs?: number;
  onlineMs?: number;
  clockForceDisconnect?: boolean;
  revoke?: boolean;
  identityConflict?: boolean;
};

export type OnlineSessionDecision = {
  keepOnline: boolean;
  allowReplay: boolean;
  forceDisconnect: boolean;
  rejectedClockDisconnect: boolean;
  reason: string;
  samples: {
    longQueue: boolean;
    longOnline: boolean;
    queuedMs: number;
    onlineMs: number;
  };
};

export function evaluateOnlineSession(input: OnlineSessionInput): OnlineSessionDecision {
  const queuedMs = input.queuedMs ?? 0;
  const onlineMs = input.onlineMs ?? 0;
  const samples = {
    longQueue: queuedMs > REPLAY_QUEUE_SAMPLE_MS,
    longOnline: onlineMs > ONLINE_DURATION_SAMPLE_MS,
    queuedMs,
    onlineMs,
  };
  if (input.clockForceDisconnect) {
    return {
      keepOnline: input.online,
      allowReplay: input.online,
      forceDisconnect: false,
      rejectedClockDisconnect: true,
      reason: "时钟年龄不得强制断开仍在线会话",
      samples,
    };
  }
  if (input.revoke) {
    return {
      keepOnline: false,
      allowReplay: false,
      forceDisconnect: true,
      rejectedClockDisconnect: false,
      reason: "授权已撤销",
      samples,
    };
  }
  if (input.identityConflict) {
    return {
      keepOnline: false,
      allowReplay: false,
      forceDisconnect: true,
      rejectedClockDisconnect: false,
      reason: "同店身份冲突",
      samples,
    };
  }
  if (!input.online) {
    return {
      keepOnline: false,
      allowReplay: false,
      forceDisconnect: false,
      rejectedClockDisconnect: false,
      reason: "会话已离线，等待重连后重放",
      samples,
    };
  }
  return {
    keepOnline: true,
    allowReplay: true,
    forceDisconnect: false,
    rejectedClockDisconnect: false,
    reason: samples.longQueue || samples.longOnline
      ? "仍在线：重放排队或在线时长超过样本阈值也不按时钟断开"
      : "仍在线",
    samples,
  };
}
