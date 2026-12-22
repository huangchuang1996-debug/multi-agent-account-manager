import type { ManagerSnapshot } from "./types";

export const REAL_LINK_PROBE_SCHEMA = "prism-real-link-probe-v2";
export const REAL_LINK_PROBE_STORE_ID = "isolated-real-link-probe";
export const REAL_LINK_PROBE_ACTIVE_MS = 120_000;
export const REAL_LINK_VISIBILITY_BUDGET_MS = 10_000;
export const REAL_LINK_PROBE_COMMAND = "sync_prism_real_link_probe";

const MAX_SAFE_JS_INTEGER = 9_007_199_254_740_991;
const MAX_SESSIONS = 20;
const MAX_OBSERVATIONS_PER_SESSION = 64;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{3,128}$/;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{6,128}$/;
const DIGEST_RE = /^[0-9a-f]{16,64}$/;
const CATEGORY_KEYS = ["task", "messageReceipt", "approval", "fileIndex", "memberStatus"] as const;
export const REAL_LINK_ENDPOINTS = ["macos", "windows", "iosNative", "androidNative", "feishu"] as const;
export const REAL_LINK_REQUIRED_ENDPOINTS = ["macos", "windows", "iosNative"] as const;

export type RealLinkProbeCategoryKey = (typeof CATEGORY_KEYS)[number];
export type RealLinkProbeEndpoint = (typeof REAL_LINK_ENDPOINTS)[number];
export type RealLinkProbeRequiredEndpoint = (typeof REAL_LINK_REQUIRED_ENDPOINTS)[number];

export interface RealLinkProbeCategoryObservation {
  count: number;
  newestAtMs: number;
  digest: string;
}

export type RealLinkProbeCategorySet = Record<RealLinkProbeCategoryKey, RealLinkProbeCategoryObservation>;

export interface RealLinkProbeObservation {
  deviceId: string;
  endpoint: RealLinkProbeEndpoint;
  generation: number;
  firstSeenAtMs: number;
  latencyMs: number;
  categories: RealLinkProbeCategorySet;
}

export interface RealLinkProbeSession {
  sessionId: string;
  taskId: string;
  storeId: string;
  generation: number;
  state: "open" | "claimed" | "revoked";
  createdByDeviceId: string;
  createdAtMs: number;
  updatedAtMs: number;
  claim?: {
    deviceId: string;
    atMs: number;
    generation: number;
  };
  revoke?: {
    deviceId: string;
    atMs: number;
    generation: number;
  };
  observations: RealLinkProbeObservation[];
}

export interface RealLinkProbeBoard {
  schema: typeof REAL_LINK_PROBE_SCHEMA;
  updatedAtMs: number;
  sessions: RealLinkProbeSession[];
}

export type RealLinkProbeMutation =
  | { type: "begin"; deviceId: string; storeId: string; nowMs: number; sessionId?: string }
  | { type: "claim"; sessionId: string; deviceId: string; storeId: string; expectedGeneration: number; nowMs: number }
  | {
      type: "observe";
      sessionId: string;
      deviceId: string;
      endpoint: RealLinkProbeEndpoint;
      storeId: string;
      expectedGeneration: number;
      categories: RealLinkProbeCategorySet;
      nowMs: number;
    }
  | { type: "revoke"; sessionId: string; deviceId: string; storeId: string; expectedGeneration: number; nowMs: number };

export type RealLinkProbeMutationStatus =
  | "started"
  | "claimed"
  | "held"
  | "observed"
  | "duplicate"
  | "observation-conflict"
  | "revoked"
  | "missing"
  | "stale-generation"
  | "revoked-terminal";

export interface RealLinkProbeMutationResult {
  board: RealLinkProbeBoard;
  changed: boolean;
  status: RealLinkProbeMutationStatus;
  session: RealLinkProbeSession | null;
}

export interface RealLinkProbeCasView {
  revision: number;
  channel: string;
  data: RealLinkProbeBoard;
}

export interface RealLinkProbeCasTransport {
  read(): Promise<RealLinkProbeCasView>;
  write(
    view: { revision: number; channel: string },
    data: RealLinkProbeBoard
  ): Promise<{ revision: number; channel: string }>;
}

export interface RealLinkProbeRoundInput {
  intent: "sync" | "revoke";
  deviceId: string;
  endpoint: RealLinkProbeEndpoint;
  storeId: string;
  categories: RealLinkProbeCategorySet;
  nowMs: number;
  sessionId?: string;
}

export interface RealLinkProbeRoundResult {
  status: RealLinkProbeMutationStatus | "no-active-session";
  sessionId: string | null;
  generation: number | null;
  state: RealLinkProbeSession["state"] | null;
  holderDeviceId: string | null;
  revision: number;
  latencyMs: number | null;
  withinBudget: boolean | null;
  localLatencyMs: number | null;
  localWithinBudget: boolean | null;
  eventVisibility: RealLinkEventVisibilitySummary;
  conflictRecovered: boolean;
  board: RealLinkProbeBoard;
}

export interface RealLinkEndpointVisibility {
  endpoint: RealLinkProbeRequiredEndpoint;
  observed: boolean;
  deviceIds: string[];
  observationCount: number;
  bestLatencyMs: number | null;
  newestFirstSeenAtMs: number | null;
  withinBudget: boolean;
}

export interface RealLinkEventVisibilitySummary {
  budgetMs: number;
  sessionId: string;
  taskId: string | null;
  generation: number;
  eventKey: string;
  state: RealLinkProbeSession["state"] | null;
  holderDeviceId: string | null;
  endpoints: Record<RealLinkProbeRequiredEndpoint, RealLinkEndpointVisibility>;
  missingEndpoints: RealLinkProbeRequiredEndpoint[];
  allRequiredLanded: boolean;
  withinBudget: boolean;
  maxLatencyMs: number | null;
  feishuObserved: boolean;
  staleObservationCount: number;
}

export interface RealLinkTransportFreshnessSummary {
  budgetMs: number;
  connected: boolean;
  connecting: boolean;
  latestSeq: number;
  syncEventsCursor: number;
  realtimeEnabled: boolean;
  lastSyncAtMs: number | null;
  lastSyncAgeMs: number | null;
  lastRemoteExportedAtMs: number | null;
  transportWithinBudget: boolean;
}

function invalid(message: string): Error {
  return new Error(`联测 schema 无效：${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const allowed = new Set(keys);
  return Object.keys(value).every((key) => allowed.has(key));
}

function safeInt(value: unknown, min = 0, max = MAX_SAFE_JS_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

function validDeviceId(value: unknown): value is string {
  return typeof value === "string" && DEVICE_ID_RE.test(value);
}

function validSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_RE.test(value);
}

function validEndpoint(value: unknown): value is RealLinkProbeEndpoint {
  return typeof value === "string" && (REAL_LINK_ENDPOINTS as readonly string[]).includes(value);
}

function assertStore(storeId: unknown): asserts storeId is string {
  if (storeId !== REAL_LINK_PROBE_STORE_ID) {
    throw invalid("联测只允许使用隔离 storeId，跨店/真实门店数据被拒绝");
  }
}

function emptyCategories(): RealLinkProbeCategorySet {
  const empty = { count: 0, newestAtMs: 0, digest: "0".repeat(24) };
  return {
    task: { ...empty },
    messageReceipt: { ...empty },
    approval: { ...empty },
    fileIndex: { ...empty },
    memberStatus: { ...empty },
  };
}

function validateCategorySet(value: unknown): asserts value is RealLinkProbeCategorySet {
  if (!isRecord(value) || !onlyKeys(value, [...CATEGORY_KEYS])) {
    throw invalid("观测类别不完整或含未知字段");
  }
  for (const key of CATEGORY_KEYS) {
    const item = value[key];
    if (!isRecord(item) || !onlyKeys(item, ["count", "newestAtMs", "digest"])) {
      throw invalid(`观测类别 ${key} 含未知字段`);
    }
    if (!safeInt(item.count, 0, 1_000_000) || !safeInt(item.newestAtMs)) {
      throw invalid(`观测类别 ${key} 计数或时间无效`);
    }
    if (typeof item.digest !== "string" || !DIGEST_RE.test(item.digest)) {
      throw invalid(`观测类别 ${key} digest 摘要无效`);
    }
  }
}

function validateSession(session: unknown): asserts session is RealLinkProbeSession {
  if (!isRecord(session)) throw invalid("会话不是对象");
  if (
    !onlyKeys(session, [
      "sessionId",
      "taskId",
      "storeId",
      "generation",
      "state",
      "createdByDeviceId",
      "createdAtMs",
      "updatedAtMs",
      "claim",
      "revoke",
      "observations",
    ])
  ) {
    throw invalid("会话含未知字段");
  }
  if (!validSessionId(session.sessionId)) throw invalid("sessionId 无效");
  if (!validSessionId(session.taskId)) throw invalid("taskId 无效");
  assertStore(session.storeId);
  if (!safeInt(session.generation, 1)) throw invalid("generation 代次无效");
  if (session.state !== "open" && session.state !== "claimed" && session.state !== "revoked") {
    throw invalid("会话状态无效");
  }
  if (!validDeviceId(session.createdByDeviceId)) throw invalid("创建设备标识无效");
  if (!safeInt(session.createdAtMs, 1) || !safeInt(session.updatedAtMs, 1)) {
    throw invalid("会话时间无效");
  }
  if (session.claim !== undefined) {
    const claim = session.claim;
    if (!isRecord(claim) || !onlyKeys(claim, ["deviceId", "atMs", "generation"])) {
      throw invalid("领取事实含未知字段");
    }
    if (!validDeviceId(claim.deviceId) || !safeInt(claim.atMs, 1) || !safeInt(claim.generation, 1)) {
      throw invalid("领取事实无效");
    }
  }
  if (session.revoke !== undefined) {
    const revoke = session.revoke;
    if (!isRecord(revoke) || !onlyKeys(revoke, ["deviceId", "atMs", "generation"])) {
      throw invalid("撤销事实含未知字段");
    }
    if (!validDeviceId(revoke.deviceId) || !safeInt(revoke.atMs, 1) || !safeInt(revoke.generation, 1)) {
      throw invalid("撤销事实无效");
    }
  }
  if (session.state === "open" && session.claim) throw invalid("open 会话不得已有领取人");
  if (session.state === "claimed" && !session.claim) throw invalid("claimed 会话缺少领取事实");
  if (session.state === "revoked" && !session.revoke) throw invalid("revoked 会话缺少撤销事实");
  if (!Array.isArray(session.observations) || session.observations.length > MAX_OBSERVATIONS_PER_SESSION) {
    throw invalid("观测列表无效或过多");
  }
  const seen = new Set<string>();
  for (const observation of session.observations) {
    if (!isRecord(observation) || !onlyKeys(observation, ["deviceId", "endpoint", "generation", "firstSeenAtMs", "latencyMs", "categories"])) {
      throw invalid("观测含未知字段");
    }
    if (!validDeviceId(observation.deviceId)) throw invalid("观测设备标识无效");
    if (!validEndpoint(observation.endpoint)) throw invalid("观测端点无效");
    if (
      !safeInt(observation.generation, 1) ||
      !safeInt(observation.firstSeenAtMs, 1) ||
      !safeInt(observation.latencyMs)
    ) {
      throw invalid("观测代次或计时无效");
    }
    validateCategorySet(observation.categories);
    const key = `${observation.deviceId}\n${observation.generation}`;
    if (seen.has(key)) throw invalid("同一设备同一代次重复观测");
    seen.add(key);
  }
}

export function validateRealLinkProbeBoard(board: unknown): asserts board is RealLinkProbeBoard {
  if (!isRecord(board) || !onlyKeys(board, ["schema", "updatedAtMs", "sessions"])) {
    throw invalid("联测板含未知字段");
  }
  if (board.schema !== REAL_LINK_PROBE_SCHEMA) throw invalid("schema 版本不匹配");
  if (!safeInt(board.updatedAtMs)) throw invalid("联测板更新时间无效");
  if (!Array.isArray(board.sessions) || board.sessions.length > MAX_SESSIONS) {
    throw invalid("联测会话列表无效或过多");
  }
  const ids = new Set<string>();
  for (const session of board.sessions) {
    validateSession(session);
    if (ids.has(session.sessionId)) throw invalid("sessionId 重复");
    ids.add(session.sessionId);
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function emptyRealLinkProbeBoard(nowMs = 0): RealLinkProbeBoard {
  return { schema: REAL_LINK_PROBE_SCHEMA, updatedAtMs: nowMs, sessions: [] };
}

export function canonicalRealLinkProbeBoard(board: RealLinkProbeBoard): RealLinkProbeBoard {
  validateRealLinkProbeBoard(board);
  const copy = clone(board);
  copy.sessions.sort((a, b) =>
    a.createdAtMs - b.createdAtMs || a.sessionId.localeCompare(b.sessionId)
  );
  for (const session of copy.sessions) {
    session.observations.sort((a, b) =>
      a.generation - b.generation ||
      a.deviceId.localeCompare(b.deviceId) ||
      a.firstSeenAtMs - b.firstSeenAtMs
    );
  }
  return copy;
}

function findSession(board: RealLinkProbeBoard, sessionId: string): RealLinkProbeSession | null {
  return board.sessions.find((session) => session.sessionId === sessionId) ?? null;
}

function mutationResult(
  board: RealLinkProbeBoard,
  changed: boolean,
  status: RealLinkProbeMutationStatus,
  session: RealLinkProbeSession | null
): RealLinkProbeMutationResult {
  if (changed) validateRealLinkProbeBoard(board);
  return { board, changed, status, session };
}

export function applyRealLinkProbeMutation(
  inputBoard: RealLinkProbeBoard,
  mutation: RealLinkProbeMutation
): RealLinkProbeMutationResult {
  validateRealLinkProbeBoard(inputBoard);
  assertStore(mutation.storeId);
  if (!validDeviceId(mutation.deviceId) || !safeInt(mutation.nowMs, 1)) {
    throw invalid("设备标识或时间无效");
  }
  if (mutation.type === "observe" && !validEndpoint(mutation.endpoint)) {
    throw invalid("观测端点无效");
  }
  const board = clone(inputBoard);
  board.updatedAtMs = mutation.nowMs;

  if (mutation.type === "begin") {
    const sessionId = mutation.sessionId ?? `rl-${digestRows([[mutation.deviceId, String(mutation.nowMs)].join("|")]).slice(0, 18)}`;
    if (!validSessionId(sessionId) || findSession(board, sessionId)) throw invalid("sessionId 无效或重复");
    const taskId = `task-${sessionId}`;
    if (!validSessionId(taskId)) throw invalid("taskId 无效");
    const session: RealLinkProbeSession = {
      sessionId,
      taskId,
      storeId: REAL_LINK_PROBE_STORE_ID,
      generation: 1,
      state: "open",
      createdByDeviceId: mutation.deviceId,
      createdAtMs: mutation.nowMs,
      updatedAtMs: mutation.nowMs,
      observations: [],
    };
    board.sessions.push(session);
    if (board.sessions.length > MAX_SESSIONS) {
      board.sessions = board.sessions
        .slice()
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        .slice(0, MAX_SESSIONS);
    }
    return mutationResult(board, true, "started", session);
  }

  const session = findSession(board, mutation.sessionId);
  if (!session) return mutationResult(inputBoard, false, "missing", null);
  if (mutation.expectedGeneration !== session.generation) {
    return mutationResult(inputBoard, false, "stale-generation", clone(session));
  }

  if (mutation.type === "claim") {
    if (session.state === "revoked") return mutationResult(inputBoard, false, "revoked-terminal", clone(session));
    if (session.claim) return mutationResult(inputBoard, false, "held", clone(session));
    const generation = session.generation + 1;
    session.generation = generation;
    session.state = "claimed";
    session.updatedAtMs = mutation.nowMs;
    session.claim = { deviceId: mutation.deviceId, atMs: mutation.nowMs, generation };
    return mutationResult(board, true, "claimed", session);
  }

  if (mutation.type === "revoke") {
    if (session.state === "revoked") return mutationResult(inputBoard, false, "duplicate", clone(session));
    const generation = session.generation + 1;
    session.generation = generation;
    session.state = "revoked";
    session.updatedAtMs = mutation.nowMs;
    session.revoke = { deviceId: mutation.deviceId, atMs: mutation.nowMs, generation };
    return mutationResult(board, true, "revoked", session);
  }

  validateCategorySet(mutation.categories);
  const existing = session.observations.find(
    (item) => item.deviceId === mutation.deviceId && item.generation === session.generation
  );
  if (existing) {
    const same = existing.endpoint === mutation.endpoint
      && JSON.stringify(existing.categories) === JSON.stringify(mutation.categories);
    return mutationResult(inputBoard, false, same ? "duplicate" : "observation-conflict", clone(session));
  }
  session.observations.push({
    deviceId: mutation.deviceId,
    endpoint: mutation.endpoint,
    generation: session.generation,
    firstSeenAtMs: mutation.nowMs,
    latencyMs: Math.max(0, mutation.nowMs - session.updatedAtMs),
    categories: clone(mutation.categories),
  });
  return mutationResult(board, true, "observed", session);
}

function activeSession(board: RealLinkProbeBoard, nowMs: number): RealLinkProbeSession | null {
  const candidates = board.sessions.filter(
    (session) => session.state !== "revoked" && nowMs - session.updatedAtMs <= REAL_LINK_PROBE_ACTIVE_MS
  );
  candidates.sort((a, b) => b.updatedAtMs - a.updatedAtMs || b.sessionId.localeCompare(a.sessionId));
  return candidates[0] ?? null;
}

function prepareRound(
  inputBoard: RealLinkProbeBoard,
  input: RealLinkProbeRoundInput
): RealLinkProbeMutationResult & { roundStatus: RealLinkProbeRoundResult["status"] } {
  let current = canonicalRealLinkProbeBoard(inputBoard);
  let session = activeSession(current, input.nowMs);
  if (input.intent === "revoke") {
    if (!session) {
      return { board: current, changed: false, status: "missing", session: null, roundStatus: "no-active-session" };
    }
    const revoked = applyRealLinkProbeMutation(current, {
      type: "revoke",
      sessionId: session.sessionId,
      deviceId: input.deviceId,
      storeId: input.storeId,
      expectedGeneration: session.generation,
      nowMs: input.nowMs,
    });
    current = revoked.board;
    if (!revoked.changed) return { ...revoked, roundStatus: revoked.status };
    const observed = applyRealLinkProbeMutation(current, {
      type: "observe",
      sessionId: session.sessionId,
      deviceId: input.deviceId,
      endpoint: input.endpoint,
      storeId: input.storeId,
      expectedGeneration: revoked.session!.generation,
      categories: input.categories,
      nowMs: input.nowMs,
    });
    return { ...observed, roundStatus: observed.status === "observed" || observed.status === "duplicate" ? "revoked" : observed.status };
  }

  if (!session) {
    const begun = applyRealLinkProbeMutation(current, {
      type: "begin",
      deviceId: input.deviceId,
      storeId: input.storeId,
      nowMs: input.nowMs,
      sessionId: input.sessionId,
    });
    current = begun.board;
    session = begun.session;
    const observed = applyRealLinkProbeMutation(current, {
      type: "observe",
      sessionId: session!.sessionId,
      deviceId: input.deviceId,
      endpoint: input.endpoint,
      storeId: input.storeId,
      expectedGeneration: session!.generation,
      categories: input.categories,
      nowMs: input.nowMs,
    });
    return { ...observed, roundStatus: observed.changed || observed.status === "duplicate" ? "started" : observed.status };
  }

  if (!session.claim) {
    const claimed = applyRealLinkProbeMutation(current, {
      type: "claim",
      sessionId: session.sessionId,
      deviceId: input.deviceId,
      storeId: input.storeId,
      expectedGeneration: session.generation,
      nowMs: input.nowMs,
    });
    current = claimed.board;
    if (claimed.status === "held" || claimed.status === "revoked-terminal" || claimed.status === "stale-generation") {
      return { ...claimed, roundStatus: claimed.status };
    }
    const observed = applyRealLinkProbeMutation(current, {
      type: "observe",
      sessionId: session.sessionId,
      deviceId: input.deviceId,
      endpoint: input.endpoint,
      storeId: input.storeId,
      expectedGeneration: claimed.session!.generation,
      categories: input.categories,
      nowMs: input.nowMs,
    });
    return { ...observed, roundStatus: observed.status === "observed" || observed.status === "duplicate" ? "claimed" : observed.status };
  }

  const observed = applyRealLinkProbeMutation(current, {
    type: "observe",
    sessionId: session.sessionId,
    deviceId: input.deviceId,
    endpoint: input.endpoint,
    storeId: input.storeId,
    expectedGeneration: session.generation,
    categories: input.categories,
    nowMs: input.nowMs,
  });
  return { ...observed, roundStatus: observed.status };
}

function isCasConflict(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return status === 409 || /409|另一台设备|conflict|版本已改变/i.test(message);
}

function emptyEndpointVisibility(endpoint: RealLinkProbeRequiredEndpoint): RealLinkEndpointVisibility {
  return {
    endpoint,
    observed: false,
    deviceIds: [],
    observationCount: 0,
    bestLatencyMs: null,
    newestFirstSeenAtMs: null,
    withinBudget: false,
  };
}

function emptyEventVisibility(sessionId: string, generation = 0): RealLinkEventVisibilitySummary {
  return {
    budgetMs: REAL_LINK_VISIBILITY_BUDGET_MS,
    sessionId,
    taskId: null,
    generation,
    eventKey: `${sessionId}/${generation}`,
    state: null,
    holderDeviceId: null,
    endpoints: {
      macos: emptyEndpointVisibility("macos"),
      windows: emptyEndpointVisibility("windows"),
      iosNative: emptyEndpointVisibility("iosNative"),
    },
    missingEndpoints: [...REAL_LINK_REQUIRED_ENDPOINTS],
    allRequiredLanded: false,
    withinBudget: false,
    maxLatencyMs: null,
    feishuObserved: false,
    staleObservationCount: 0,
  };
}

export function realLinkEventVisibilitySummary(
  inputBoard: RealLinkProbeBoard,
  sessionId: string,
  generation?: number
): RealLinkEventVisibilitySummary {
  const board = canonicalRealLinkProbeBoard(inputBoard);
  const session = findSession(board, sessionId);
  const eventGeneration = generation ?? session?.generation ?? 0;
  const summary = emptyEventVisibility(sessionId, eventGeneration);
  if (!session) return summary;
  summary.taskId = session.taskId;
  summary.state = session.state;
  summary.holderDeviceId = session.claim?.deviceId ?? null;

  const sameEvent = session.observations.filter((item) => item.generation === eventGeneration);
  summary.staleObservationCount = session.observations.length - sameEvent.length;
  summary.feishuObserved = sameEvent.some((item) => item.endpoint === "feishu");
  for (const endpoint of REAL_LINK_REQUIRED_ENDPOINTS) {
    const matches = sameEvent.filter((item) => item.endpoint === endpoint);
    const target = summary.endpoints[endpoint];
    target.observationCount = matches.length;
    target.deviceIds = [...new Set(matches.map((item) => item.deviceId))].sort();
    target.observed = matches.length > 0;
    if (matches.length) {
      target.bestLatencyMs = Math.min(...matches.map((item) => item.latencyMs));
      target.newestFirstSeenAtMs = Math.max(...matches.map((item) => item.firstSeenAtMs));
      target.withinBudget = target.bestLatencyMs <= REAL_LINK_VISIBILITY_BUDGET_MS;
    }
  }
  summary.missingEndpoints = REAL_LINK_REQUIRED_ENDPOINTS.filter(
    (endpoint) => !summary.endpoints[endpoint].observed
  );
  summary.allRequiredLanded = summary.missingEndpoints.length === 0;
  summary.withinBudget = summary.allRequiredLanded
    && REAL_LINK_REQUIRED_ENDPOINTS.every((endpoint) => summary.endpoints[endpoint].withinBudget);
  summary.maxLatencyMs = summary.allRequiredLanded
    ? Math.max(...REAL_LINK_REQUIRED_ENDPOINTS.map((endpoint) => summary.endpoints[endpoint].bestLatencyMs ?? 0))
    : null;
  return summary;
}

function roundResult(
  prepared: RealLinkProbeMutationResult & { roundStatus: RealLinkProbeRoundResult["status"] },
  revision: number,
  deviceId: string,
  conflictRecovered: boolean
): RealLinkProbeRoundResult {
  const board = canonicalRealLinkProbeBoard(prepared.board);
  const session = prepared.session ? board.sessions.find((item) => item.sessionId === prepared.session!.sessionId) ?? null : null;
  const observation = session?.observations.find(
    (item) => item.deviceId === deviceId && item.generation === session.generation
  );
  const latencyMs = observation?.latencyMs ?? null;
  const eventVisibility = session
    ? realLinkEventVisibilitySummary(board, session.sessionId, session.generation)
    : emptyEventVisibility("", 0);
  const localWithinBudget = latencyMs === null ? null : latencyMs <= REAL_LINK_VISIBILITY_BUDGET_MS;
  return {
    status: prepared.roundStatus,
    sessionId: session?.sessionId ?? null,
    generation: session?.generation ?? null,
    state: session?.state ?? null,
    holderDeviceId: session?.claim?.deviceId ?? null,
    revision,
    latencyMs,
    withinBudget: eventVisibility.allRequiredLanded ? eventVisibility.withinBudget : false,
    localLatencyMs: latencyMs,
    localWithinBudget,
    eventVisibility,
    conflictRecovered,
    board,
  };
}

export async function runRealLinkProbeRound(
  transport: RealLinkProbeCasTransport,
  input: RealLinkProbeRoundInput
): Promise<RealLinkProbeRoundResult> {
  assertStore(input.storeId);
  if (!validEndpoint(input.endpoint)) throw invalid("联测端点无效");
  let view = await transport.read();
  let board = canonicalRealLinkProbeBoard(view.data ?? emptyRealLinkProbeBoard(input.nowMs));
  let conflictRecovered = false;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const prepared = prepareRound(board, input);
    if (!prepared.changed) return roundResult(prepared, view.revision, input.deviceId, conflictRecovered);
    try {
      const ack = await transport.write(
        { revision: view.revision, channel: view.channel },
        canonicalRealLinkProbeBoard(prepared.board)
      );
      if (ack.channel !== view.channel || ack.revision !== view.revision + 1) {
        throw new Error("联测回执无效，未更新本机");
      }
      const readback = await transport.read();
      const expected = JSON.stringify(canonicalRealLinkProbeBoard(prepared.board));
      const actual = JSON.stringify(canonicalRealLinkProbeBoard(readback.data));
      if (readback.channel !== ack.channel || readback.revision !== ack.revision || actual !== expected) {
        throw new Error("联测写后回读不一致，未采信本轮结果");
      }
      return roundResult(prepared, ack.revision, input.deviceId, conflictRecovered);
    } catch (error) {
      if (!isCasConflict(error) || attempt === 1) throw error;
      conflictRecovered = true;
      view = await transport.read();
      board = canonicalRealLinkProbeBoard(view.data ?? board);
    }
  }
  throw new Error("联测同步冲突未收敛，未覆盖对方改动");
}

function fnv1a(text: string, seed: number): number {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

function hex8(value: number): string {
  return value.toString(16).padStart(8, "0");
}

function digestRows(rows: string[]): string {
  const canonical = rows.slice().sort().join("\n");
  return [
    hex8(fnv1a(canonical, 0x811c9dc5)),
    hex8(fnv1a(canonical, 0x01000193)),
    hex8(fnv1a(canonical, 0xdeadbeef)),
  ].join("");
}

function finiteMs(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function category(rows: string[], newestAtMs: number): RealLinkProbeCategoryObservation {
  return { count: rows.length, newestAtMs, digest: digestRows(rows) };
}

function scalar(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(scalar).sort().join(",");
  return typeof value === "string" ? value : "";
}

function row(parts: unknown[]): string {
  return parts.map(scalar).join("\u001f");
}

export function collectRealLinkObservation(
  state: Partial<ManagerSnapshot>,
  _nowMs = Date.now()
): RealLinkProbeCategorySet {
  const workOrders = Array.isArray(state.workOrders) ? state.workOrders : [];
  const taskRows = workOrders.map((order) =>
    row([order.id, order.status, order.storeId, order.platform, finiteMs(order.updatedAtMs)])
  );
  const taskNewest = workOrders.reduce((max, order) => Math.max(max, finiteMs(order.updatedAtMs)), 0);

  const groups = Array.isArray(state.groupChats) ? state.groupChats : [];
  const receiptRows: string[] = [];
  const fileRows: string[] = [];
  let receiptNewest = 0;
  let fileNewest = 0;
  for (const group of groups) {
    for (const message of Array.isArray(group.messages) ? group.messages : []) {
      if (message.task) {
        receiptRows.push(
          row([
            group.id,
            message.id,
            message.status,
            finiteMs(message.createdAtMs),
            message.task.kind,
            message.task.submissionUnconfirmed === true,
            Boolean(message.task.dotReceipt),
            Boolean(message.task.hasDispatch),
          ])
        );
        receiptNewest = Math.max(receiptNewest, finiteMs(message.createdAtMs));
      }
      for (const media of Array.isArray(message.media) ? message.media : []) {
        const ref = scalar(media.syncBlobSha256) || scalar(media.contentSha256);
        if (!ref) continue;
        fileRows.push(row([group.id, message.id, media.kind, ref, finiteMs(media.sizeBytes)]));
        fileNewest = Math.max(fileNewest, finiteMs(message.createdAtMs));
      }
    }
  }

  const grants = Array.isArray(state.approvalGrants) ? state.approvalGrants : [];
  const actions = Array.isArray(state.approvalActions) ? state.approvalActions : [];
  const events = Array.isArray(state.approvalEvents) ? state.approvalEvents : [];
  const approvalRows = [
    ...grants.map((grant) => row(["grant", grant.id, grant.status, grant.storeId, grant.platform, finiteMs(grant.updatedAtMs)])),
    ...actions.map((action) => row(["action", action.actionKey, action.status, action.storeId, action.platform, finiteMs(action.lastSeenMs)])),
    ...events.map((event) => row(["event", event.id, event.kind, event.storeId, finiteMs(event.atMs)])),
  ];
  const approvalNewest = Math.max(
    grants.reduce((max, grant) => Math.max(max, finiteMs(grant.updatedAtMs)), 0),
    actions.reduce((max, action) => Math.max(max, finiteMs(action.lastSeenMs)), 0),
    events.reduce((max, event) => Math.max(max, finiteMs(event.atMs)), 0)
  );

  const seats = Array.isArray(state.teamSeatDirectory) ? state.teamSeatDirectory : [];
  const memberRows = seats.map((seat) =>
    row([seat.account, seat.hostDeviceId, seat.hostOnline, finiteMs(seat.updatedAtMs), seat.positions])
  );
  const memberNewest = seats.reduce((max, seat) => Math.max(max, finiteMs(seat.updatedAtMs)), 0);

  return {
    task: category(taskRows, taskNewest),
    messageReceipt: category(receiptRows, receiptNewest),
    approval: category(approvalRows, approvalNewest),
    fileIndex: category(fileRows, fileNewest),
    memberStatus: category(memberRows, memberNewest),
  };
}

export function realLinkTransportFreshnessSummary(
  state: Partial<ManagerSnapshot>,
  nowMs = Date.now()
): RealLinkTransportFreshnessSummary {
  const webdav = state.settings?.webdav;
  const status = state.selfHostedSyncStatus;
  const lastSyncAtMs = finiteMs(webdav?.lastSyncAtMs) || null;
  const lastSyncAgeMs = lastSyncAtMs === null ? null : Math.max(0, nowMs - lastSyncAtMs);
  return {
    budgetMs: REAL_LINK_VISIBILITY_BUDGET_MS,
    connected: status?.connected === true,
    connecting: status?.connecting === true,
    latestSeq: finiteMs(status?.latestSeq),
    syncEventsCursor: finiteMs(webdav?.syncEventsCursor),
    realtimeEnabled: webdav?.syncRealtimeEnabled === true,
    lastSyncAtMs,
    lastSyncAgeMs,
    lastRemoteExportedAtMs: finiteMs(webdav?.lastRemoteExportedAtMs) || null,
    transportWithinBudget: lastSyncAgeMs !== null && lastSyncAgeMs <= REAL_LINK_VISIBILITY_BUDGET_MS,
  };
}
