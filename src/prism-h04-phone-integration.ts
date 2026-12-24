// PRISM1222-H04 production bridge for the Mate50 RS black-panel collect path.
// It combines authorized system observations with explicit projection evidence,
// persists the one-shot retry ledger, and executes wrap-up in a safe order.
// It never unlocks, wakes, records, opens network control, or treats physical
// panel-off as a lock/user reclaim.

import {
  G07_HOSTS,
  G07_PUBLIC_PACKAGES,
  planG07WrapUp,
  retryKey,
  setG07Observation,
  setG07RetryObservations,
  setG07RetryTasks,
  tickStoredG07RetriesIfObserved,
  type G07Observation,
  type G07RetryObservation,
  type G07RetryTask,
  type G07WrapRequest,
} from "./prism-g07-collect-session.ts";
import { bindC24DualEndObservation, type C24BackendProjection } from "./prism-c24-g01-dual-observe.ts";

export const H04_PROJECTION_SCHEMA = "prism-h04-dual-projection-observation-v1";
export const H04_RETRY_SCHEMA = "prism-h04-phone-retry-ledger-v1";
export const H04_SYSTEM_INPUT_SCHEMA = "prism-h04-system-observation-v1";
export const H04_OWNER_ATTESTATION_MAX_AGE_MS = 5 * 60 * 1000;
export const H04_SYSTEM_OBSERVATION_MAX_AGE_MS = 5 * 1000;

export type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
};

type UnknownMap = Record<string, unknown>;
const object = (value: unknown): value is UnknownMap => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const boolOrNull = (value: unknown) => value === true ? true : value === false ? false : null;
const safeMs = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
const PUBLIC = new Set<string>(G07_PUBLIC_PACKAGES);
const PANEL_METHODS = new Set([
  "scrcpy-turn-screen-off",
  "cmd-display-power-off",
  "brightness-min",
  "black-overlay",
  "black-frame",
  "unknown",
]);
const CHANNELS = new Set(["authorized-intranet", "os-native-cast", "two-scrcpy-instances", "none"]);

export type H04FrameFact = {
  host: string;
  taskId: string;
  frameVersion: number;
  at: number;
  fake?: boolean;
};

export type H04ProjectionObservation = {
  schema: typeof H04_PROJECTION_SCHEMA;
  taskId: string;
  deviceId: string;
  g01DeviceIdHash: string;
  controllerHost: typeof G07_HOSTS.controller;
  viewerHost: typeof G07_HOSTS.viewer;
  phoneHost: typeof G07_HOSTS.controller;
  phoneHosts: [typeof G07_HOSTS.controller];
  dualChannel: "authorized-intranet" | "os-native-cast" | "two-scrcpy-instances" | "none";
  singleController: true;
  viewerControl: false;
  panelOffMethod?: G07Observation["panelOffMethod"];
  identityKnown: boolean;
  ownerUnlockedAttested: boolean;
  ownerAttestation: { seat: "05"; method: "explicit-operator"; at: number };
  controllerFrame: H04FrameFact;
  viewerFrame: H04FrameFact;
  userReclaimed?: boolean;
  takeoverConflict?: boolean;
  stopControlRequested?: boolean;
  liveTaskAlive?: boolean;
};

export type H04PhoneSystemObservation = {
  deviceId: string;
  connected: boolean;
  locked: boolean | null;
  displayOn: boolean | null;
  foregroundPackage?: string | null;
  observedAtMs: number;
};

const FORBIDDEN_PROJECTION_KEYS = [
  "publicUrl",
  "remoteUrl",
  "recording",
  "recorded",
  "recordingPath",
  "remoteControl",
  "controlBridge",
  "tcpip",
  "tunnelForward",
];

function frameFact(raw: unknown, taskId: string, host: string, field: string, now: number): H04FrameFact | string {
  if (!object(raw)) return `${field}缺失`;
  const frameHost = text(raw.host);
  const frameTask = text(raw.taskId);
  const frameVersion = Number(raw.frameVersion);
  const at = safeMs(raw.at);
  if (frameHost !== host) return `${field}主机不符`;
  if (frameTask !== taskId) return `${field}任务不符`;
  if (!Number.isSafeInteger(frameVersion) || frameVersion <= 0) return `${field}帧版本无效`;
  if (at === null || at > now + 1_000) return `${field}时间无效`;
  return { host: frameHost, taskId: frameTask, frameVersion, at, ...(raw.fake === true ? { fake: true } : {}) };
}

export function parseH04ProjectionObservation(raw: unknown, now = Date.now()): { status: "accepted"; value: H04ProjectionObservation } | { status: "rejected"; reason: string } {
  if (!object(raw)) return { status: "rejected", reason: "投映观测不是对象" };
  if (raw.schema !== H04_PROJECTION_SCHEMA) return { status: "rejected", reason: "投映观测 schema 不符" };
  for (const key of FORBIDDEN_PROJECTION_KEYS) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== false && raw[key] !== "") {
      return { status: "rejected", reason: `投映观测含禁止的远控/录屏字段 ${key}` };
    }
  }
  const taskId = text(raw.taskId);
  const deviceId = text(raw.deviceId);
  const g01DeviceIdHash = text(raw.g01DeviceIdHash);
  if (!taskId || !deviceId || !g01DeviceIdHash) return { status: "rejected", reason: "投映观测缺任务、设备或 G01 设备哈希" };
  if (raw.controllerHost !== G07_HOSTS.controller || raw.viewerHost !== G07_HOSTS.viewer || raw.phoneHost !== G07_HOSTS.controller) {
    return { status: "rejected", reason: "投映主机边界不符：084 单控、Lenovo 只看、手机只接 084" };
  }
  const hosts = Array.isArray(raw.phoneHosts) ? raw.phoneHosts : [];
  if (hosts.length !== 1 || hosts[0] !== G07_HOSTS.controller) return { status: "rejected", reason: "手机接主机不是单台 084" };
  if (raw.singleController !== true) return { status: "rejected", reason: "未证明单一控制者" };
  if (raw.viewerControl !== false) return { status: "rejected", reason: "Lenovo 只看端不得带控制" };
  if (!CHANNELS.has(String(raw.dualChannel))) return { status: "rejected", reason: "双端投映通道类型未知" };
  if (raw.panelOffMethod !== undefined && !PANEL_METHODS.has(String(raw.panelOffMethod))) return { status: "rejected", reason: "面板熄灭方式未知" };
  if (typeof raw.identityKnown !== "boolean" || typeof raw.ownerUnlockedAttested !== "boolean") {
    return { status: "rejected", reason: "身份或主人解锁证明须为明确布尔值" };
  }
  if (!object(raw.ownerAttestation) || raw.ownerAttestation.seat !== "05" || raw.ownerAttestation.method !== "explicit-operator") {
    return { status: "rejected", reason: "缺 05 本人显式解锁证明" };
  }
  const attestedAt = safeMs(raw.ownerAttestation.at);
  if (attestedAt === null || attestedAt > now + 1_000 || now - attestedAt > H04_OWNER_ATTESTATION_MAX_AGE_MS) {
    return { status: "rejected", reason: "05 本人解锁证明过期或时间无效" };
  }
  const controllerFrame = frameFact(raw.controllerFrame, taskId, G07_HOSTS.controller, "控制端帧", now);
  if (typeof controllerFrame === "string") return { status: "rejected", reason: controllerFrame };
  const viewerFrame = frameFact(raw.viewerFrame, taskId, G07_HOSTS.viewer, "观看端帧", now);
  if (typeof viewerFrame === "string") return { status: "rejected", reason: viewerFrame };
  return {
    status: "accepted",
    value: {
      schema: H04_PROJECTION_SCHEMA,
      taskId,
      deviceId,
      g01DeviceIdHash,
      controllerHost: G07_HOSTS.controller,
      viewerHost: G07_HOSTS.viewer,
      phoneHost: G07_HOSTS.controller,
      phoneHosts: [G07_HOSTS.controller],
      dualChannel: raw.dualChannel as H04ProjectionObservation["dualChannel"],
      singleController: true,
      viewerControl: false,
      ...(raw.panelOffMethod ? { panelOffMethod: raw.panelOffMethod as H04ProjectionObservation["panelOffMethod"] } : {}),
      identityKnown: raw.identityKnown,
      ownerUnlockedAttested: raw.ownerUnlockedAttested,
      ownerAttestation: { seat: "05", method: "explicit-operator", at: attestedAt },
      controllerFrame,
      viewerFrame,
      ...(raw.userReclaimed === true ? { userReclaimed: true } : {}),
      ...(raw.takeoverConflict === true ? { takeoverConflict: true } : {}),
      ...(raw.stopControlRequested === true ? { stopControlRequested: true } : {}),
      ...(raw.liveTaskAlive === true ? { liveTaskAlive: true } : {}),
    },
  };
}

type G01Facts = {
  ready: boolean;
  connected: boolean | null;
  locked: boolean | null;
  panelOff: boolean | null;
  foregroundPackage: string | null;
  foregroundKind: string | null;
  deviceIdHash: string | null;
};

function g01Facts(raw: unknown): G01Facts {
  if (!object(raw)) return { ready: false, connected: null, locked: null, panelOff: null, foregroundPackage: null, foregroundKind: null, deviceIdHash: null };
  const screen = object(raw.screen) ? raw.screen : {};
  const foreground = object(raw.foreground) ? raw.foreground : {};
  const handover = object(raw.f04Handover) ? raw.f04Handover : {};
  const devices = Array.isArray(raw.devices) ? raw.devices : [];
  const readyDevices = devices.filter((row) => object(row) && row.state === "device");
  return {
    ready: raw.stop !== true && handover.ready === true,
    connected: devices.length ? readyDevices.length === 1 : null,
    locked: boolOrNull(screen.locked),
    panelOff: boolOrNull(screen.screenOff),
    foregroundPackage: typeof foreground.packageId === "string" ? foreground.packageId : null,
    foregroundKind: typeof foreground.kind === "string" ? foreground.kind : null,
    deviceIdHash: object(devices[0]) && typeof devices[0].idHash === "string" ? devices[0].idHash : null,
  };
}

function mergeNullableBool(label: string, a: boolean | null, b: boolean | null, problems: string[]) {
  if (a === null) return b;
  if (b === null) return a;
  if (a !== b) {
    problems.push(`${label}在 G01 与系统观测间冲突`);
    return null;
  }
  return a;
}

function mergeText(label: string, a: string | null, b: string | null, problems: string[]) {
  if (!a) return b;
  if (!b) return a;
  if (a !== b) {
    problems.push(`${label}在 G01 与系统观测间冲突`);
    return null;
  }
  return a;
}

export function parseH04SystemObservationInput(raw: unknown, now = Date.now()): { status: "accepted"; g01: unknown; projection: H04ProjectionObservation } | { status: "rejected"; reason: string } {
  if (!object(raw)) return { status: "rejected", reason: "授权系统观测不是对象" };
  if (raw.schema !== H04_SYSTEM_INPUT_SCHEMA) return { status: "rejected", reason: "授权系统观测 schema 不符" };
  if (!object(raw.g01)) return { status: "rejected", reason: "授权系统观测缺 G01 自检报告" };
  const projection = parseH04ProjectionObservation(raw.projection, now);
  if (projection.status === "rejected") return projection;
  return { status: "accepted", g01: raw.g01, projection: projection.value };
}

export function buildG07Observation(args: {
  now: number;
  taskId: string;
  system: H04PhoneSystemObservation | null;
  g01?: unknown;
  projection: unknown;
  f04Claimed: boolean;
  lastAcceptedFrame?: number;
  backendProjection?: C24BackendProjection | null;
}): { observation: G07Observation; problems: string[] } {
  const problems: string[] = [];
  const parsed = parseH04ProjectionObservation(args.projection, args.now);
  const projection = parsed.status === "accepted" ? parsed.value : null;
  if (parsed.status === "rejected") problems.push(parsed.reason);
  const backend = args.backendProjection;
  const bind = backend !== undefined
    ? bindC24DualEndObservation({
      now: args.now,
      taskId: args.taskId,
      deviceId: projection?.deviceId ?? (typeof backend?.deviceId === "string" ? backend.deviceId : ""),
      backend,
      formal: args.projection,
    })
    : null;
  if (bind) problems.push(...bind.reasons);
  const g01 = g01Facts(args.g01);
  if (!args.g01) problems.push("缺 G01 授权自检观测");
  if (!args.system) problems.push("缺后端手机系统观测");
  const systemObservedAt = args.system ? safeMs(args.system.observedAtMs) : null;
  const systemFresh = !!args.system && systemObservedAt !== null && systemObservedAt <= args.now + 1_000 && args.now - systemObservedAt <= H04_SYSTEM_OBSERVATION_MAX_AGE_MS;
  if (args.system && !systemFresh) problems.push("后端手机系统观测过期或时间无效");
  const system = systemFresh ? args.system : null;
  if (projection && system && projection.deviceId !== system.deviceId) {
    problems.push("投映设备与系统观测设备不一致");
  }
  if (projection && projection.taskId !== args.taskId) problems.push("投映任务与当前采集任务不一致");
  if (projection && g01.deviceIdHash && projection.g01DeviceIdHash !== g01.deviceIdHash) {
    problems.push("投映设备与 G01 设备哈希不一致");
  }

  const systemConnected = system ? system.connected : null;
  const connectedMerged = system ? mergeNullableBool("连接状态", systemConnected, g01.connected, problems) : false;
  const locked = system ? mergeNullableBool("锁屏状态", system.locked, g01.locked, problems) : null;
  const systemPanel = system?.displayOn === null || system?.displayOn === undefined ? null : system.displayOn === false;
  const panelOff = system ? mergeNullableBool("物理面板状态", systemPanel, g01.panelOff, problems) : null;
  const foregroundPackage = system ? mergeText("前台包名", system.foregroundPackage ?? null, g01.foregroundPackage, problems) : null;
  const foregroundPublic = !!foregroundPackage && PUBLIC.has(foregroundPackage);
  const pageKind = foregroundPublic ? "public" as const : g01.foregroundKind === "private" ? "private" as const : "unknown" as const;
  const identityKnown = projection?.identityKnown === true
    && !!system
    && system.deviceId === projection.deviceId
    && !!g01.deviceIdHash
    && g01.deviceIdHash === projection.g01DeviceIdHash;
  const observation: G07Observation = {
    now: args.now,
    taskId: args.taskId,
    holder: "05",
    controllerHost: G07_HOSTS.controller,
    viewerHost: G07_HOSTS.viewer,
    phoneHost: G07_HOSTS.controller,
    phoneHosts: [G07_HOSTS.controller],
    connected: connectedMerged === true,
    locked,
    panelOff,
    ...(projection?.panelOffMethod ? { panelOffMethod: projection.panelOffMethod } : {}),
    unlockedByOwner: projection?.ownerUnlockedAttested === true,
    identityKnown,
    ...(foregroundPackage ? { foregroundPackage } : {}),
    pageKind,
    ...(args.lastAcceptedFrame !== undefined ? { lastAcceptedFrame: args.lastAcceptedFrame } : {}),
    ...(projection ? { controllerFrame: projection.controllerFrame, viewerFrame: projection.viewerFrame, dualChannel: projection.dualChannel } : { dualChannel: "none" }),
    ...(backend !== undefined ? { viewOnlyRunning: backend?.viewOnlyRunning ?? null } : {}),
    ...(projection?.takeoverConflict === true ? { takeoverConflict: true } : {}),
    ...(projection?.userReclaimed === true ? { userReclaimed: true } : {}),
    ...(projection?.stopControlRequested === true ? { stopControlRequested: true } : {}),
    g01Ready: g01.ready,
    f04Claimed: args.f04Claimed,
    ...(projection?.liveTaskAlive === true ? { liveTaskAlive: true } : {}),
  };
  setG07Observation(observation);
  return { observation, problems };
}

const RETRY_STATUSES = new Set(["scheduled", "waiting_retry", "pending_access", "completed", "paused", "revoked", "superseded", "running"]);

function validRetryTask(raw: unknown): G07RetryTask | null {
  if (!object(raw)) return null;
  for (const field of ["businessDay", "storeId", "platform", "taskId", "deviceId", "timeZone"] as const) {
    if (!text(raw[field])) return null;
  }
  const dueAt = safeMs(raw.dueAt);
  const retryCount = Number(raw.retryCount);
  if (dueAt === null || !Number.isSafeInteger(retryCount) || retryCount < 0 || retryCount > 1) return null;
  if (!RETRY_STATUSES.has(String(raw.status))) return null;
  const nextDueAt = raw.nextDueAt === undefined ? undefined : safeMs(raw.nextDueAt);
  if (raw.nextDueAt !== undefined && nextDueAt == null) return null;
  const lastDetectAt = raw.lastDetectAt === undefined ? undefined : safeMs(raw.lastDetectAt);
  if (raw.lastDetectAt !== undefined && lastDetectAt == null) return null;
  const executorId = raw.executorId === undefined ? undefined : text(raw.executorId);
  if (raw.executorId !== undefined && !executorId) return null;
  const executedAt = raw.executedAt === undefined ? undefined : safeMs(raw.executedAt);
  if (raw.executedAt !== undefined && executedAt == null) return null;
  const executionNote = raw.executionNote === undefined ? undefined : text(raw.executionNote);
  if (raw.executionNote !== undefined && !executionNote) return null;
  return {
    businessDay: text(raw.businessDay),
    storeId: text(raw.storeId),
    platform: text(raw.platform),
    taskId: text(raw.taskId),
    deviceId: text(raw.deviceId),
    timeZone: text(raw.timeZone),
    dueAt,
    status: raw.status as G07RetryTask["status"],
    retryCount,
    ...(nextDueAt !== undefined && nextDueAt !== null ? { nextDueAt } : {}),
    ...(lastDetectAt !== undefined && lastDetectAt !== null ? { lastDetectAt } : {}),
    ...(executorId ? { executorId } : {}),
    ...(executedAt !== undefined && executedAt !== null ? { executedAt } : {}),
    ...(executionNote ? { executionNote } : {}),
    ...(raw.terminalOutcome === "completed" || raw.terminalOutcome === "partial" || raw.terminalOutcome === "failed" || raw.terminalOutcome === "cancelled"
      ? { terminalOutcome: raw.terminalOutcome as G07RetryTask["terminalOutcome"] }
      : {}),
  };
}

function validRetryObservation(raw: unknown): G07RetryObservation | null {
  if (!object(raw)) return null;
  const now = safeMs(raw.now);
  if (now === null || typeof raw.connected !== "boolean" || typeof raw.authorized !== "boolean" || typeof raw.taskValid !== "boolean") return null;
  if (raw.locked !== null && typeof raw.locked !== "boolean") return null;
  const executorId = text(raw.executorId);
  if (!executorId) return null;
  if (raw.displayOn !== undefined && raw.displayOn !== null && typeof raw.displayOn !== "boolean") return null;
  return {
    now,
    connected: raw.connected,
    locked: raw.locked as boolean | null,
    ...(raw.displayOn !== undefined ? { displayOn: raw.displayOn as boolean | null } : {}),
    authorized: raw.authorized,
    taskValid: raw.taskValid,
    executorId,
    ...(raw.userReclaimed === true ? { userReclaimed: true } : {}),
  };
}

export type H04RetryStore = {
  schema: typeof H04_RETRY_SCHEMA;
  tasks: G07RetryTask[];
  observations: Record<string, G07RetryObservation>;
  updatedAt: number;
};

function validateRetryStore(raw: unknown): { status: "accepted"; tasks: G07RetryTask[]; observations: Record<string, G07RetryObservation> } | { status: "rejected"; reason: string } {
  if (!object(raw) || raw.schema !== H04_RETRY_SCHEMA) return { status: "rejected", reason: "补采台账 schema 不符" };
  if (!Array.isArray(raw.tasks) || raw.tasks.length > 500) return { status: "rejected", reason: "补采任务列表无效" };
  const tasks: G07RetryTask[] = [];
  const keys = new Set<string>();
  for (const row of raw.tasks) {
    const task = validRetryTask(row);
    if (!task) return { status: "rejected", reason: "补采任务字段无效" };
    const key = retryKey(task);
    if (keys.has(key)) return { status: "rejected", reason: "补采任务业务键重复" };
    keys.add(key);
    tasks.push(task);
  }
  if (!object(raw.observations)) return { status: "rejected", reason: "补采观测表无效" };
  const observations: Record<string, G07RetryObservation> = {};
  for (const [key, value] of Object.entries(raw.observations)) {
    if (!keys.has(key)) return { status: "rejected", reason: "补采观测无法对应任务业务键" };
    const obs = validRetryObservation(value);
    if (!obs) return { status: "rejected", reason: "补采观测字段无效" };
    observations[key] = obs;
  }
  return { status: "accepted", tasks, observations };
}

export function writeG07RetryStore(storage: StorageLike, key: string, tasks: G07RetryTask[], observations: Record<string, G07RetryObservation>, now = Date.now()) {
  const payload: H04RetryStore = { schema: H04_RETRY_SCHEMA, tasks, observations, updatedAt: now };
  storage.setItem(key, JSON.stringify(payload));
}

export function readG07RetryStore(storage: StorageLike, key: string): { status: "empty" } | { status: "invalid"; reason: string } | { status: "rejected"; reason: string } | { status: "accepted"; tasks: G07RetryTask[]; observations: Record<string, G07RetryObservation> } {
  let rawText: string | null;
  try {
    rawText = storage.getItem(key);
  } catch {
    return { status: "invalid", reason: "补采台账读取失败" };
  }
  if (rawText === null) return { status: "empty" };
  try {
    return validateRetryStore(JSON.parse(rawText));
  } catch {
    return { status: "invalid", reason: "补采台账 JSON 无效" };
  }
}

export function loadG07RetryStoreIntoSession(storage: StorageLike, key: string) {
  const loaded = readG07RetryStore(storage, key);
  if (loaded.status !== "accepted") {
    setG07RetryTasks([]);
    setG07RetryObservations(null);
    return loaded;
  }
  setG07RetryTasks(loaded.tasks);
  setG07RetryObservations(loaded.observations);
  return loaded;
}

export function installG07RetrySnapshot(storage: StorageLike, key: string, raw: unknown, now = Date.now()) {
  const validated = validateRetryStore(raw);
  if (validated.status === "rejected") return validated;
  try {
    writeG07RetryStore(storage, key, validated.tasks, validated.observations, now);
  } catch {
    return { status: "rejected" as const, reason: "补采台账持久化失败" };
  }
  setG07RetryTasks(validated.tasks);
  setG07RetryObservations(validated.observations);
  return validated;
}

export function upsertG07RetryObservation(storage: StorageLike, key: string, taskKey: string, observation: unknown, now = Date.now()) {
  const loaded = readG07RetryStore(storage, key);
  if (loaded.status !== "accepted") return { status: "rejected" as const, reason: loaded.status === "empty" ? "补采台账尚未建立" : loaded.reason };
  const valid = validRetryObservation(observation);
  if (!valid) return { status: "rejected" as const, reason: "补采观测字段无效" };
  if (!loaded.tasks.some((task) => retryKey(task) === taskKey)) return { status: "rejected" as const, reason: "补采观测无法对应任务业务键" };
  const observations = { ...loaded.observations, [taskKey]: valid };
  try {
    writeG07RetryStore(storage, key, loaded.tasks, observations, now);
  } catch {
    return { status: "rejected" as const, reason: "补采观测持久化失败" };
  }
  setG07RetryTasks(loaded.tasks);
  setG07RetryObservations(observations);
  return { status: "accepted" as const, tasks: loaded.tasks, observations };
}

export function tickPersistedG07Retries(storage: StorageLike, key: string, executorId: string, tickNow = Date.now()) {
  const loaded = loadG07RetryStoreIntoSession(storage, key);
  if (loaded.status !== "accepted") {
    const skipReceipts: { key: string; action: string; reason: string; nextDueAt?: number | null }[] = [
      { key: "", action: "skip", reason: loaded.status === "empty" ? "尚无补采台账" : loaded.reason },
    ];
    return {
      tasks: [],
      receipts: skipReceipts,
      busyWait: false,
      fullBatchRerun: false,
      skipped: true as const,
    };
  }
  const result = tickStoredG07RetriesIfObserved(executorId, tickNow);
  if (!result.skipped) {
    try {
      writeG07RetryStore(storage, key, result.tasks, loaded.observations, Date.now());
    } catch {
      return { ...result, persistenceError: "补采结果持久化失败" };
    }
  }
  return result;
}

export function upsertG07RetryTask(storage: StorageLike, key: string, rawTask: unknown, now = Date.now()) {
  const task = validRetryTask(rawTask);
  if (!task) return { status: "rejected" as const, reason: "补采任务字段无效" };
  const loaded = readG07RetryStore(storage, key);
  if (loaded.status !== "accepted") return { status: "rejected" as const, reason: loaded.status === "empty" ? "补采台账尚未建立" : loaded.reason };
  const keyForTask = retryKey(task);
  const index = loaded.tasks.findIndex((row) => retryKey(row) === keyForTask);
  if (index < 0) return { status: "rejected" as const, reason: "补采任务业务键不存在，拒绝凭空新增" };
  const tasks = loaded.tasks.slice();
  tasks[index] = task;
  try {
    writeG07RetryStore(storage, key, tasks, loaded.observations, now);
  } catch {
    return { status: "rejected" as const, reason: "补采任务持久化失败" };
  }
  setG07RetryTasks(tasks);
  setG07RetryObservations(loaded.observations);
  return { status: "accepted" as const, tasks, observations: loaded.observations };
}

export function markG07RetryTaskStatus(storage: StorageLike, key: string, taskKey: string, status: G07RetryTask["status"], now = Date.now()) {
  if (!RETRY_STATUSES.has(status)) return { status: "rejected" as const, reason: "补采任务状态无效" };
  const loaded = readG07RetryStore(storage, key);
  if (loaded.status !== "accepted") return { status: "rejected" as const, reason: loaded.status === "empty" ? "补采台账尚未建立" : loaded.reason };
  const task = loaded.tasks.find((row) => retryKey(row) === taskKey);
  if (!task) return { status: "rejected" as const, reason: "补采任务业务键不存在" };
  return upsertG07RetryTask(storage, key, { ...task, status }, now);
}

export function completeG07RetryForSession(storage: StorageLike, key: string, taskId: string, deviceId: string, outcome: "completed" | "partial" | "failed" | "cancelled", now = Date.now()) {
  const loaded = readG07RetryStore(storage, key);
  if (loaded.status !== "accepted") return { status: "rejected" as const, reason: loaded.status === "empty" ? "补采台账尚未建立" : loaded.reason };
  const matches = loaded.tasks.filter((row) => row.taskId === taskId && row.deviceId === deviceId);
  if (matches.length !== 1) return { status: "rejected" as const, reason: matches.length ? "补采台账任务 ID 不唯一，拒绝错误终结" : "补采台账中没有当前任务与设备" };
  const task = matches[0];
  const terminalStatus: G07RetryTask["status"] = outcome === "cancelled" ? "revoked" : "completed";
  return upsertG07RetryTask(storage, key, { ...task, status: terminalStatus, terminalOutcome: outcome }, now);
}

export function g07RetryStorageKey(ledgerKey: string) {
  return `${ledgerKey}:g07-phone-retry:v1`;
}

export function resolveG07ExecutorHost(state?: { localDeviceId?: string; settings?: { webdav?: { syncDeviceId?: string } } } | null): string {
  const candidates = [state?.settings?.webdav?.syncDeviceId, state?.localDeviceId].filter((value): value is string => typeof value === "string" && !!value.trim());
  for (const candidate of candidates) {
    const normalized = candidate.trim().toLowerCase();
    if (normalized === "084" || normalized.startsWith("084-") || normalized.startsWith("084_")) return G07_HOSTS.controller;
    if (normalized === "lenovo" || normalized.startsWith("lenovo-") || normalized.startsWith("lenovo_")) return G07_HOSTS.viewer;
  }
  return "unknown";
}

export function g07WrapRequestFromObservation(obs: G07Observation, outcome: G07WrapRequest["outcome"], reconnectedLate = false): G07WrapRequest {
  const foregroundPublic = obs.pageKind === "public" && !!obs.foregroundPackage && PUBLIC.has(obs.foregroundPackage);
  const singleHost = (obs.phoneHosts ?? [obs.phoneHost]).filter(Boolean).length === 1 && obs.phoneHost === G07_HOSTS.controller;
  return {
    outcome,
    stillOnAuthorizedPage: foregroundPublic,
    sameHost: singleHost,
    locked: obs.locked,
    exclusive: obs.f04Claimed !== false && obs.holder === "05" && obs.controllerHost === G07_HOSTS.controller && obs.takeoverConflict !== true,
    connected: obs.connected,
    panelOff: obs.panelOff,
    ...(obs.userReclaimed === true ? { userReclaimed: true } : {}),
    ...(obs.pageKind === "private" ? { privateForeground: true } : {}),
    ...(reconnectedLate ? { reconnectedLate: true } : {}),
  };
}

export async function executeG07WrapUp(args: {
  request: G07WrapRequest;
  stopProjection: () => Promise<unknown>;
  homeAndReadback: () => Promise<{ launcher: boolean; foregroundPackage?: string | null; panelOff: boolean | null; desktopTransmitted?: boolean }>;
  release?: () => Promise<unknown>;
  closeOwnWindows?: () => Promise<unknown>;
}): Promise<{ ok: boolean; home: boolean; reason: string; steps: string[] }> {
  const plan = planG07WrapUp(args.request);
  const steps: string[] = [];
  const problems: string[] = [];
  let homeAttempted = false;
  try {
    await args.stopProjection();
    steps.push("stop-projection");
  } catch (error) {
    return {
      ok: false,
      home: false,
      reason: `撤画面失败，禁止继续 Home：${error instanceof Error ? error.message : String(error)}`,
      steps,
    };
  }
  if (args.closeOwnWindows) {
    try {
      await args.closeOwnWindows();
      steps.push("close-own-windows");
    } catch (error) {
      problems.push(`收起本任务窗口失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (plan.home) {
    homeAttempted = true;
    try {
      const readback = await args.homeAndReadback();
      steps.push("home-readback");
      if (readback.desktopTransmitted === true) problems.push("桌面画面不得外传");
      if (!readback.launcher) problems.push(`Home 回读未到系统桌面${readback.foregroundPackage ? `：${readback.foregroundPackage}` : ""}`);
      if (readback.panelOff !== true) problems.push("Home 后物理面板未保持熄灭或状态未知");
    } catch (error) {
      problems.push(`Home 或桌面回读失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (plan.release && args.release) {
    try {
      await args.release();
      steps.push("release");
    } catch (error) {
      problems.push(`释放占用失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const ok = problems.length === 0;
  return {
    ok,
    home: homeAttempted && ok,
    reason: ok ? plan.reason : `${plan.reason}；${problems.join("；")}`,
    steps,
  };
}
