// C04 工单任务事件接线：生产暂停/恢复、授权撤销与审批回执统一落到同一 taskId。
// 只复用已授权的 hive_lark_list/write 命令面；本地先入离线队列，联网后读远端、
// 补缺、再回读核验。重复事实幂等，同号异内容由后端投影 fail-closed 为冲突。
// 默认不写任何飞书：须显式 localStorage["prism.hiveTaskEvents.enabled"]="1"
// 并提供 prism.hiveBaseToken/prism.hiveTableId，避免生产工单误入蜂巢隔离测试 base。

export type HiveTaskLane = "real" | "simulated";
export type HiveTaskEventKind = "pause" | "resume" | "revoke" | "receipt";

export interface HiveTaskEvent {
  eventId: string;
  taskId: string;
  kind: HiveTaskEventKind;
  lane: HiveTaskLane;
  deviceId: string;
  generation: number;
  atMs: number;
  receiptId?: string;
  outcome?: string;
  evidenceRef?: string;
  note?: string;
}

export interface HiveTaskProjection {
  taskId: string;
  lane: HiveTaskLane;
  generation: number;
  lifecycle: "active" | "paused" | "revoked" | "conflict" | string;
  receiptState: "no_receipt" | "receipted" | "conflict" | string;
  appliedEventCount: number;
  staleEventCount: number;
  receiptCount: number;
  devices: string[];
  ledgerFingerprint: string;
}

export interface HiveTaskSyncTarget {
  baseToken: string;
  tableId: string;
}

export interface HiveTaskOwnerState {
  localDeviceId?: string;
  settings?: {
    webdav?: { syncDeviceId?: string };
    teamModeEnabled?: boolean;
    teamServerUrl?: string;
  };
  teamSession?: { username?: string; serverTeamId?: string } | null;
  teamUsers?: readonly { id?: string; username?: string }[];
  cloudAccount?: {
    loggedIn?: boolean;
    serverUrl?: string;
    userId?: string;
    username?: string;
  };
}

export interface HiveTaskEventScope extends HiveTaskSyncTarget {
  ownerKey: string;
}

export type HiveTaskInvoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export interface HiveTaskEventHost {
  invoke: HiveTaskInvoke;
  getState?(): HiveTaskOwnerState | null;
  notice?(msg: string): void;
  rerender?(): void;
}

export interface HiveTaskSyncResult {
  status: "disabled" | "synced" | "conflict";
  uploaded: number;
  queued: number;
  remoteEvents: number;
  conflicts: number;
}

interface HiveTaskEventShelf {
  schema: "hive-task-event-ledger-v1" | "hive-task-event-ledger-v2";
  events: HiveTaskEvent[];
  updatedAtMs: number;
  ownerKey?: string;
  baseToken?: string;
  tableId?: string;
  lastSyncAtMs?: number;
  lastError?: string;
}

interface HiveTaskProjectionCache {
  schema: "hive-task-event-projection-v2";
  updatedAtMs: number;
  ownerKey: string;
  baseToken: string;
  tableId: string;
  projections: HiveTaskProjection[];
}

interface HiveTaskListMeta {
  remoteEventKeys: string[];
  remoteEventFingerprints: string[];
  projection: HiveTaskProjection[];
  remoteEvents: number;
  conflictCount: number;
}

const LEGACY_SHELF_KEY = "prism.hiveTaskEventLedger.v1";
const SCOPED_SHELF_PREFIX = "prism.hiveTaskEventLedger.v2";
const SCOPED_PROJECTION_PREFIX = "prism.hiveTaskEventProjection.v2";
const ENABLED_KEY = "prism.hiveTaskEvents.enabled";
const BASE_KEY = "prism.hiveBaseToken";
const TABLE_KEY = "prism.hiveTableId";
const MAX_LOCAL_EVENTS = 2000;
const RETRY_IDLE_MS = 30_000;

const ID_TOKEN = /^[A-Za-z0-9_:\-.]{1,128}$/;
const OUTCOME_TOKEN = /^[A-Za-z0-9_:\-.]{1,64}$/;
const LARK_TOKEN = /^[A-Za-z0-9_]{1,128}$/;
const TASK_EVENT_TYPE = "实验室-任务事件";
const TASK_EVENT_FILTER = JSON.stringify({
  conjunction: "and",
  conditions: [{ field_name: "类型", operator: "is", value: TASK_EVENT_TYPE }],
});

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** 非安全边界的稳定短哈希：只用于把过长/非法本地 ID 折叠成确定事件标识。 */
export function hiveStableHash16(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

function safeToken(raw: string, fallbackPrefix: string): string {
  const value = String(raw ?? "");
  if (ID_TOKEN.test(value)) return value;
  return `${fallbackPrefix}-${hiveStableHash16(value)}`.slice(0, 128);
}

function safeOutcome(raw: string): string {
  const value = String(raw ?? "");
  if (OUTCOME_TOKEN.test(value)) return value;
  return `outcome-${hiveStableHash16(value)}`.slice(0, 64);
}

function positiveMs(value: unknown, fallback = Date.now()): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function boundedText(value: string, maxChars: number): boolean {
  return value.length > 0 && [...value].length <= maxChars && !/\p{Cc}/u.test(value);
}

function validEvent(event: HiveTaskEvent): boolean {
  const allowedKeys = new Set(["eventId", "taskId", "kind", "lane", "deviceId", "generation", "atMs", "receiptId", "outcome", "evidenceRef", "note"]);
  if (Object.keys(event).some((key) => !allowedKeys.has(key))) return false;
  if (typeof event.eventId !== "string" || typeof event.taskId !== "string" || typeof event.deviceId !== "string") return false;
  if (!ID_TOKEN.test(event.eventId) || !ID_TOKEN.test(event.taskId) || !ID_TOKEN.test(event.deviceId)) return false;
  if (typeof event.generation !== "number" || !Number.isInteger(event.generation) || event.generation < 0 || event.generation > Number.MAX_SAFE_INTEGER) return false;
  if (typeof event.atMs !== "number" || !Number.isInteger(event.atMs) || event.atMs <= 0 || event.atMs > Number.MAX_SAFE_INTEGER) return false;
  if (typeof event.kind !== "string" || !["pause", "resume", "revoke", "receipt"].includes(event.kind)) return false;
  if (typeof event.lane !== "string" || !["real", "simulated"].includes(event.lane)) return false;
  if (event.kind === "receipt") {
    if (typeof event.receiptId !== "string" || !ID_TOKEN.test(event.receiptId)) return false;
  } else if (event.receiptId !== undefined) return false;
  if (event.outcome !== undefined && (typeof event.outcome !== "string" || !OUTCOME_TOKEN.test(event.outcome))) return false;
  if (event.evidenceRef !== undefined && (typeof event.evidenceRef !== "string" || !boundedText(event.evidenceRef, 512))) return false;
  if (event.note !== undefined && (typeof event.note !== "string" || !boundedText(event.note, 300))) return false;
  return true;
}

function assertValidEvent(event: HiveTaskEvent): void {
  if (!validEvent(event)) throw new Error(`任务事件事实不合法: ${event.eventId || event.kind}`);
}

/** 与 Rust serde 字段顺序一致的规范 JSON；远端行内容与本地去重均使用它。 */
export function canonicalHiveTaskEventJson(event: HiveTaskEvent): string {
  const out: Record<string, unknown> = {
    eventId: event.eventId,
    taskId: event.taskId,
    kind: event.kind,
    lane: event.lane,
    deviceId: event.deviceId,
    generation: event.generation,
    atMs: event.atMs,
  };
  if (event.receiptId !== undefined) out.receiptId = event.receiptId;
  if (event.outcome !== undefined) out.outcome = event.outcome;
  if (event.evidenceRef !== undefined) out.evidenceRef = event.evidenceRef;
  if (event.note !== undefined) out.note = event.note;
  return JSON.stringify(out);
}

function scopeId(scope: HiveTaskEventScope): string {
  return `${scope.ownerKey}|${scope.baseToken}|${scope.tableId}`;
}

function sameScope(left: HiveTaskEventScope | null, right: HiveTaskEventScope | null): boolean {
  return !!left && !!right
    && left.ownerKey === right.ownerKey
    && left.baseToken === right.baseToken
    && left.tableId === right.tableId;
}

function scopedShelfKey(scope: HiveTaskEventScope): string {
  return `${SCOPED_SHELF_PREFIX}.${hiveStableHash16(scopeId(scope))}`;
}

function scopedProjectionKey(scope: HiveTaskEventScope): string {
  return `${SCOPED_PROJECTION_PREFIX}.${hiveStableHash16(scopeId(scope))}`;
}

function emptyShelf(scope?: HiveTaskEventScope): HiveTaskEventShelf {
  if (!scope) return { schema: "hive-task-event-ledger-v1", events: [], updatedAtMs: 0 };
  return {
    schema: "hive-task-event-ledger-v2",
    events: [],
    updatedAtMs: 0,
    ownerKey: scope.ownerKey,
    baseToken: scope.baseToken,
    tableId: scope.tableId,
  };
}

function validEventList(value: unknown): HiveTaskEvent[] {
  return Array.isArray(value)
    ? value.filter((event): event is HiveTaskEvent => !!event && typeof event === "object" && validEvent(event as HiveTaskEvent))
    : [];
}

function readShelf(scope?: HiveTaskEventScope): HiveTaskEventShelf {
  const store = storage();
  if (!store) return emptyShelf(scope);
  if (!scope) {
    try {
      const raw = store.getItem(LEGACY_SHELF_KEY);
      if (!raw) return emptyShelf();
      const parsed = JSON.parse(raw) as Partial<HiveTaskEventShelf>;
      if (parsed.schema !== "hive-task-event-ledger-v1" || !Array.isArray(parsed.events)) return emptyShelf();
      return {
        schema: "hive-task-event-ledger-v1",
        events: validEventList(parsed.events),
        updatedAtMs: positiveMs(parsed.updatedAtMs, 0),
        lastSyncAtMs: parsed.lastSyncAtMs ? positiveMs(parsed.lastSyncAtMs, 0) : undefined,
        lastError: typeof parsed.lastError === "string" ? parsed.lastError.slice(0, 300) : undefined,
      };
    } catch {
      return emptyShelf();
    }
  }
  const raw = store.getItem(scopedShelfKey(scope));
  if (!raw) return emptyShelf(scope);
  let parsed: Partial<HiveTaskEventShelf>;
  try {
    parsed = JSON.parse(raw) as Partial<HiveTaskEventShelf>;
  } catch {
    throw new Error("任务事件队列损坏，停止本轮同步且不向任何目标补写");
  }
  if (
    parsed.schema !== "hive-task-event-ledger-v2"
    || parsed.ownerKey !== scope.ownerKey
    || parsed.baseToken !== scope.baseToken
    || parsed.tableId !== scope.tableId
    || !Array.isArray(parsed.events)
  ) {
    throw new Error("任务事件队列owner/destination绑定不符，停止本轮同步且不向任何目标补写");
  }
  return {
    schema: "hive-task-event-ledger-v2",
    events: validEventList(parsed.events),
    updatedAtMs: positiveMs(parsed.updatedAtMs, 0),
    ownerKey: scope.ownerKey,
    baseToken: scope.baseToken,
    tableId: scope.tableId,
    lastSyncAtMs: parsed.lastSyncAtMs ? positiveMs(parsed.lastSyncAtMs, 0) : undefined,
    lastError: typeof parsed.lastError === "string" ? parsed.lastError.slice(0, 300) : undefined,
  };
}

function writeShelf(shelf: HiveTaskEventShelf, scope?: HiveTaskEventScope): void {
  const store = storage();
  if (!store) return;
  const clean: HiveTaskEventShelf = { ...shelf, events: shelf.events.slice(-MAX_LOCAL_EVENTS) };
  if (!clean.lastError) delete clean.lastError;
  store.setItem(scope ? scopedShelfKey(scope) : LEGACY_SHELF_KEY, JSON.stringify(clean));
}

export function readHiveTaskEventLedger(scope?: HiveTaskEventScope): HiveTaskEvent[] {
  return readShelf(scope).events.map((event) => ({ ...event }));
}

/** 精确内容重放只入队一次；同 eventId 的异内容不会合并或覆盖，留给后端冲突投影。 */
export function queueHiveTaskEvents(events: readonly HiveTaskEvent[], scope?: HiveTaskEventScope): { added: number; total: number } {
  const shelf = readShelf(scope);
  const seen = new Set(shelf.events.map((event) => canonicalHiveTaskEventJson(event)));
  let added = 0;
  for (const event of events) {
    assertValidEvent(event);
    const key = canonicalHiveTaskEventJson(event);
    if (seen.has(key)) continue;
    seen.add(key);
    shelf.events.push({ ...event });
    added += 1;
  }
  if (added) {
    shelf.updatedAtMs = Date.now();
    writeShelf(shelf, scope);
    if (scope) ledgerVersionByScope.set(scopeId(scope), (ledgerVersionByScope.get(scopeId(scope)) ?? 0) + 1);
  }
  return { added, total: shelf.events.length };
}

export function hiveTaskEventDeviceId(state?: { localDeviceId?: string; settings?: { webdav?: { syncDeviceId?: string } } } | null): string {
  return safeToken(state?.settings?.webdav?.syncDeviceId || state?.localDeviceId || "device-unknown", "device");
}

export function hiveTaskIdForWorkOrder(workOrderId: string): string {
  return safeToken(workOrderId, "wo");
}

function generationFromRuleVersion(ruleVersion?: string): number {
  const value = String(ruleVersion ?? "").trim();
  if (!/^\d{1,15}$/.test(value)) return 1;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 1;
}

function lifecycleEventId(taskId: string, kind: HiveTaskEventKind, deviceId: string, atMs: number): string {
  return `${kind}-${hiveStableHash16(`${taskId}|${kind}|${deviceId}|${atMs}`)}-${atMs}`.slice(0, 128);
}

export function lifecycleKindForWorkOrderTransition(
  beforeStatus: string | undefined,
  afterStatus: string | undefined,
): "pause" | "resume" | null {
  if (afterStatus === "paused" && beforeStatus !== "paused") return "pause";
  if (afterStatus === "in_progress" && (beforeStatus === "paused" || beforeStatus === "failed")) return "resume";
  return null;
}

export function workOrderLifecycleEventFromOrder(
  order: { id: string; updatedAtMs?: number; ruleVersion?: string },
  kind: "pause" | "resume",
  deviceId: string,
  lane: HiveTaskLane = "real",
): HiveTaskEvent {
  if (!order.id.trim()) throw new Error("工单号为空，不能生成任务事件");
  const taskId = hiveTaskIdForWorkOrder(order.id);
  const device = safeToken(deviceId, "device");
  const atMs = positiveMs(order.updatedAtMs);
  return {
    eventId: lifecycleEventId(taskId, kind, device, atMs),
    taskId,
    kind,
    lane,
    deviceId: device,
    generation: generationFromRuleVersion(order.ruleVersion),
    atMs,
    outcome: kind === "pause" ? "workorder_paused" : "workorder_resumed",
    evidenceRef: `workorder:${hiveStableHash16(order.id)}`,
  };
}

export function approvalRevokeEventFromGrant(
  grant: { id: string; workOrderId: string; revokedAtMs?: number; updatedAtMs?: number; ruleVersion?: string },
  deviceId: string,
  lane: HiveTaskLane = "real",
): HiveTaskEvent {
  if (!grant.workOrderId.trim()) throw new Error("撤销授权缺工单号，不能生成任务事件");
  const taskId = hiveTaskIdForWorkOrder(grant.workOrderId);
  const device = safeToken(deviceId, "device");
  const atMs = positiveMs(grant.revokedAtMs || grant.updatedAtMs);
  return {
    eventId: lifecycleEventId(taskId, "revoke", `${device}:${hiveStableHash16(grant.id)}`, atMs),
    taskId,
    kind: "revoke",
    lane,
    deviceId: device,
    generation: generationFromRuleVersion(grant.ruleVersion),
    atMs,
    outcome: "grant_revoked",
    evidenceRef: `approval-grant:${safeToken(grant.id, "grant")}`,
  };
}

export function approvalRevokeEventsFromRecords(
  events: readonly {
    kind?: string;
    workOrderId?: string;
    grantId?: string;
    approvalId?: string;
    deviceId?: string;
    atMs?: number;
    ruleVersion?: string;
  }[],
  lane: HiveTaskLane = "real",
): HiveTaskEvent[] {
  return events.flatMap((record) => {
    const workOrderId = record.workOrderId?.trim();
    if (record.kind !== "grant_revoked" || !workOrderId) return [];
    const taskId = hiveTaskIdForWorkOrder(workOrderId);
    const device = safeToken(record.deviceId || "device-unknown", "device");
    const grantRef = record.grantId || record.approvalId || "grant-unknown";
    const atMs = positiveMs(record.atMs, 1);
    return [{
      eventId: lifecycleEventId(taskId, "revoke", `${device}:${hiveStableHash16(grantRef)}`, atMs),
      taskId,
      kind: "revoke" as const,
      lane,
      deviceId: device,
      generation: generationFromRuleVersion(record.ruleVersion),
      atMs,
      outcome: "grant_revoked",
      evidenceRef: `approval-grant:${safeToken(grantRef, "grant")}`,
    }];
  });
}

export function approvalReceiptEventsFromRecords(
  actions: readonly {
    workOrderId: string;
    requestDedupeId?: string;
    actionKey?: string;
    approvalId?: string;
    ruleVersion?: string;
    status?: string;
    protocolStatus?: number;
    resultNote?: string;
    firstSeenMs?: number;
    lastSeenMs?: number;
    deviceId?: string;
  }[],
  lane: HiveTaskLane = "real",
): HiveTaskEvent[] {
  return actions.flatMap((action) => {
    if (!action.workOrderId?.trim()) return [];
    const hasReceipt = !!action.status && action.status !== "reserved";
    if (!hasReceipt) return [];
    const taskId = hiveTaskIdForWorkOrder(action.workOrderId);
    const receiptId = safeToken(action.requestDedupeId || action.actionKey || action.approvalId || "", "receipt");
    const outcome = safeOutcome(action.status || "receipted");
    const actionRef = safeToken(action.actionKey || action.approvalId || receiptId, "action");
    const evidenceRef = `approval-action:${actionRef}`;
    const device = safeToken(action.deviceId || "device-unknown", "device");
    const atMs = positiveMs(action.firstSeenMs || action.lastSeenMs, 1);
    return [{
      eventId: `rc-${hiveStableHash16(`${taskId}|${receiptId}|${outcome}|${evidenceRef}`)}`,
      taskId,
      kind: "receipt" as const,
      lane,
      deviceId: device,
      generation: generationFromRuleVersion(action.ruleVersion),
      atMs,
      receiptId,
      outcome,
      evidenceRef,
    }];
  });
}

export function hiveTaskEventSyncTarget(): HiveTaskSyncTarget | null {
  const store = storage();
  if (!store) return null;
  const enabled = store.getItem(ENABLED_KEY);
  if (enabled !== "1" && enabled !== "true") return null;
  const baseToken = store.getItem(BASE_KEY) || "";
  const tableId = store.getItem(TABLE_KEY) || "";
  if (!LARK_TOKEN.test(baseToken) || !LARK_TOKEN.test(tableId)) return null;
  return { baseToken, tableId };
}

function normalizedServerUrl(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
}

export function hiveTaskEventOwnerKey(state?: HiveTaskOwnerState | null): string {
  const teamServer = normalizedServerUrl(state?.settings?.teamServerUrl) || "local-team";
  if (state?.settings?.teamModeEnabled === true) {
    const username = state.teamSession?.username?.trim().toLowerCase() || "";
    if (username) {
      const teamUser = state.teamUsers?.find((user) => user.username?.trim().toLowerCase() === username);
      const teamUserId = teamUser?.id?.trim() || username;
      const serverTeamId = state.teamSession?.serverTeamId?.trim() || "no-server-team";
      return safeToken(`team:${teamServer}:${serverTeamId}:${teamUserId}:${username}`, "team-owner");
    }
    return safeToken(`team-anonymous:${teamServer}`, "team-owner");
  }
  const cloud = state?.cloudAccount;
  const cloudUser = cloud?.userId?.trim() || cloud?.username?.trim().toLowerCase() || "";
  if (cloud?.loggedIn === true && cloudUser) {
    const server = normalizedServerUrl(cloud.serverUrl) || "cloud-local";
    return safeToken(`cloud:${server}:${cloudUser}`, "cloud-owner");
  }
  const device = state?.settings?.webdav?.syncDeviceId || state?.localDeviceId || "device-unknown";
  return safeToken(`local:${device}`, "local-owner");
}

export function hiveTaskEventScopeForState(state?: HiveTaskOwnerState | null): HiveTaskEventScope | null {
  const target = hiveTaskEventSyncTarget();
  if (!target) return null;
  return { ...target, ownerKey: hiveTaskEventOwnerKey(state) };
}

async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("当前宿主缺 WebCrypto SHA-256，任务事件暂停同步且不重发");
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function laneRank(lane: HiveTaskLane): number {
  return lane === "real" ? 0 : 1;
}

function compareEvents(a: HiveTaskEvent, b: HiveTaskEvent): number {
  return laneRank(a.lane) - laneRank(b.lane)
    || a.taskId.localeCompare(b.taskId)
    || a.generation - b.generation
    || a.atMs - b.atMs
    || a.eventId.localeCompare(b.eventId);
}

/** 精确内容去重但保留全部冲突变体：同号异内容也需上行，第三端才能 fail-closed 看到冲突。 */
async function uniqueUploadEvents(events: readonly HiveTaskEvent[]): Promise<{ event: HiveTaskEvent; fingerprint: string }[]> {
  const unique = new Map<string, HiveTaskEvent>();
  for (const event of events) {
    assertValidEvent(event);
    const fingerprint = await sha256Hex(canonicalHiveTaskEventJson(event));
    if (!unique.has(fingerprint)) unique.set(fingerprint, event);
  }
  return [...unique.entries()]
    .map(([fingerprint, event]) => ({ event, fingerprint }))
    .sort((a, b) => compareEvents(a.event, b.event) || a.fingerprint.localeCompare(b.fingerprint));
}

export async function encodeHiveTaskEventRow(event: HiveTaskEvent): Promise<Record<string, string>> {
  assertValidEvent(event);
  const laneCode = event.lane === "real" ? "r" : "s";
  const digest = await sha256Hex(`${event.lane}|${event.taskId}|${event.eventId}`);
  return {
    "话题编号": `tev1_${laneCode}_${digest.slice(0, 32)}`,
    "类型": TASK_EVENT_TYPE,
    "状态": event.kind,
    "创建时间": String(event.atMs),
    "内容JSON": canonicalHiveTaskEventJson(event),
  };
}

function parseInvokeJson(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  return JSON.parse(raw) as unknown;
}

function readTaskEventMeta(raw: unknown): HiveTaskListMeta {
  const parsed = parseInvokeJson(raw) as { data?: { taskEvents?: unknown } };
  const meta = parsed?.data?.taskEvents as {
    remoteEventKeys?: unknown;
    remoteEventFingerprints?: unknown;
    projection?: unknown;
    remoteEvents?: unknown;
    conflictCount?: unknown;
  } | undefined;
  if (!meta) {
    throw new Error("hive_lark_list 未返回任务事件投影，状态待核且不得重发");
  }
  const remoteEventKeys = meta.remoteEventKeys;
  const remoteEventFingerprints = meta.remoteEventFingerprints;
  const projection = meta.projection;
  if (!Array.isArray(remoteEventKeys) || !Array.isArray(remoteEventFingerprints) || !Array.isArray(projection)) {
    throw new Error("hive_lark_list 未返回任务事件投影，状态待核且不得重发");
  }
  return {
    remoteEventKeys: remoteEventKeys.filter((key): key is string => typeof key === "string"),
    remoteEventFingerprints: remoteEventFingerprints.filter((key): key is string => typeof key === "string"),
    projection: projection as HiveTaskProjection[],
    remoteEvents: typeof meta.remoteEvents === "number" ? meta.remoteEvents : 0,
    conflictCount: typeof meta.conflictCount === "number" ? meta.conflictCount : 0,
  };
}

function assertWriteAccepted(raw: unknown, eventId: string): void {
  const parsed = parseInvokeJson(raw) as { ok?: boolean; error?: unknown };
  if (parsed && typeof parsed === "object" && parsed.ok === false) {
    throw new Error(`事件${eventId}写入被远端拒绝: ${JSON.stringify(parsed.error ?? "").slice(0, 160)}`);
  }
}

function tryStorageSet(store: Storage, key: string, value: string): boolean {
  try {
    store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function tryWriteShelf(shelf: HiveTaskEventShelf, scope?: HiveTaskEventScope): boolean {
  try {
    writeShelf(shelf, scope);
    return true;
  } catch {
    return false;
  }
}

function writeProjectionCache(scope: HiveTaskEventScope, projection: readonly HiveTaskProjection[]): void {
  const store = storage();
  if (!store) return;
  const cache: HiveTaskProjectionCache = {
    schema: "hive-task-event-projection-v2",
    updatedAtMs: Date.now(),
    ownerKey: scope.ownerKey,
    baseToken: scope.baseToken,
    tableId: scope.tableId,
    projections: projection.map((item) => ({ ...item, devices: [...(item.devices ?? [])] })),
  };
  tryStorageSet(store, scopedProjectionKey(scope), JSON.stringify(cache));
}

function readProjectionCache(scope: HiveTaskEventScope): HiveTaskProjectionCache | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(scopedProjectionKey(scope));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<HiveTaskProjectionCache>;
    if (
      parsed.schema !== "hive-task-event-projection-v2"
      || parsed.ownerKey !== scope.ownerKey
      || parsed.baseToken !== scope.baseToken
      || parsed.tableId !== scope.tableId
      || !Array.isArray(parsed.projections)
    ) return null;
    return {
      schema: "hive-task-event-projection-v2",
      updatedAtMs: positiveMs(parsed.updatedAtMs, 0),
      ownerKey: scope.ownerKey,
      baseToken: scope.baseToken,
      tableId: scope.tableId,
      projections: parsed.projections.filter((item): item is HiveTaskProjection =>
        !!item && typeof item === "object" && typeof item.taskId === "string" && typeof item.lane === "string" && Array.isArray(item.devices)
      ),
    };
  } catch {
    return null;
  }
}

export function cachedHiveTaskProjection(workOrderId: string, lane: HiveTaskLane = "real", state?: HiveTaskOwnerState | null): HiveTaskProjection | null {
  const scope = hiveTaskEventScopeForState(state);
  if (!scope) return null;
  const taskId = hiveTaskIdForWorkOrder(workOrderId);
  return readProjectionCache(scope)?.projections.find((item) => item.taskId === taskId && item.lane === lane) ?? null;
}

export function hiveTaskProjectionSummary(workOrderId: string, lane: HiveTaskLane = "real", state?: HiveTaskOwnerState | null): string {
  const projection = cachedHiveTaskProjection(workOrderId, lane, state);
  if (!projection) return "";
  const lifecycle = projection.lifecycle === "revoked" ? "已撤销"
    : projection.lifecycle === "paused" ? "已暂停"
      : projection.lifecycle === "conflict" ? "事件冲突，停用自动判断"
        : "进行中";
  const receipt = projection.receiptState === "receipted" ? `回执 ${projection.receiptCount} 张`
    : projection.receiptState === "conflict" ? "回执冲突"
      : "未回执";
  const stale = projection.staleEventCount ? ` · 旧代次 ${projection.staleEventCount}` : "";
  return `跨端任务事件：${lifecycle} · ${receipt} · 设备 ${projection.devices.length} · 事件 ${projection.appliedEventCount}${stale} · 账本 ${String(projection.ledgerFingerprint || "").slice(0, 10)}`;
}

async function listWithLocalEvents(invoke: HiveTaskInvoke, scope: HiveTaskEventScope, events: readonly HiveTaskEvent[]): Promise<HiveTaskListMeta> {
  const raw = await invoke("hive_lark_list", {
    baseToken: scope.baseToken,
    tableId: scope.tableId,
    filterJson: TASK_EVENT_FILTER,
    localTaskEventsJson: JSON.stringify(events),
  });
  return readTaskEventMeta(raw);
}

function markSyncError(error: unknown, scope?: HiveTaskEventScope): string {
  const message = `跨端任务事件同步待核：${String((error as Error)?.message ?? error).slice(0, 220)}；已保留本地队列，不盲目重发`;
  let shelf: HiveTaskEventShelf;
  try {
    shelf = readShelf(scope);
  } catch {
    return message;
  }
  const previous = shelf.lastError;
  shelf.lastError = message;
  tryWriteShelf(shelf, scope);
  return previous === message ? "" : message;
}

function assertScopeCurrent(scope: HiveTaskEventScope, currentScope: () => HiveTaskEventScope | null): void {
  if (!sameScope(scope, currentScope())) {
    throw new Error("任务事件同步owner/destination已切换，停止本轮写入且不向新目标补写");
  }
}

async function doSyncHiveTaskEventsOnce(
  invoke: HiveTaskInvoke,
  scope: HiveTaskEventScope,
  currentScope: () => HiveTaskEventScope | null,
): Promise<HiveTaskSyncResult> {
  const shelf = readShelf(scope);
  assertScopeCurrent(scope, currentScope);
  const localEvents = shelf.events;
  const before = await listWithLocalEvents(invoke, scope, localEvents);
  const beforeFingerprints = new Set(before.remoteEventFingerprints);
  const uploadCandidates = await uniqueUploadEvents(localEvents);
  const missing = uploadCandidates.filter(({ fingerprint }) => !beforeFingerprints.has(fingerprint));
  let uploaded = 0;
  for (const { event } of missing) {
    const fields = await encodeHiveTaskEventRow(event);
    assertScopeCurrent(scope, currentScope);
    try {
      const raw = await invoke("hive_lark_write", {
        baseToken: scope.baseToken,
        tableId: scope.tableId,
        fieldsJson: JSON.stringify(fields),
      });
      assertWriteAccepted(raw, event.eventId);
    } catch (error) {
      throw new Error(`事件${event.eventId}写入失败（本批已成功${uploaded}条）: ${String((error as Error)?.message ?? error)}`);
    }
    uploaded += 1;
  }
  assertScopeCurrent(scope, currentScope);
  const after = await listWithLocalEvents(invoke, scope, localEvents);
  assertScopeCurrent(scope, currentScope);
  const afterFingerprints = new Set(after.remoteEventFingerprints);
  const missingAfter = uploadCandidates.filter(({ fingerprint }) => !afterFingerprints.has(fingerprint)).map(({ event }) => event.eventId);
  if (missingAfter.length) {
    throw new Error(`任务事件写入后回读缺事件${missingAfter.join(",")}，状态待核且不得重发`);
  }
  writeProjectionCache(scope, after.projection);
  const nextShelf = readShelf(scope);
  nextShelf.lastSyncAtMs = Date.now();
  nextShelf.lastError = undefined;
  writeShelf(nextShelf, scope);
  const conflicts = after.conflictCount;
  return {
    status: conflicts ? "conflict" : "synced",
    uploaded,
    queued: nextShelf.events.length,
    remoteEvents: after.remoteEvents,
    conflicts,
  };
}

const syncInFlightByScope = new Map<string, Promise<HiveTaskSyncResult>>();
const lastSyncAttemptByScope = new Map<string, number>();
const ledgerVersionByScope = new Map<string, number>();

export interface HiveTaskSyncOptions {
  scope?: HiveTaskEventScope;
  currentScope?: () => HiveTaskEventScope | null;
}

export function syncHiveTaskEvents(invoke: HiveTaskInvoke, options: HiveTaskSyncOptions = {}): Promise<HiveTaskSyncResult> {
  const scope = options.scope ?? hiveTaskEventScopeForState(null);
  if (!scope) {
    return Promise.resolve({ status: "disabled", uploaded: 0, queued: readShelf().events.length, remoteEvents: 0, conflicts: 0 });
  }
  const key = scopeId(scope);
  const existing = syncInFlightByScope.get(key);
  if (existing) return existing;
  const currentScope = options.currentScope ?? (() => hiveTaskEventScopeForState(null));
  const promise = (async () => {
    let version = ledgerVersionByScope.get(key) ?? 0;
    let result = await doSyncHiveTaskEventsOnce(invoke, scope, currentScope);
    while (sameScope(scope, currentScope()) && (ledgerVersionByScope.get(key) ?? 0) !== version) {
      version = ledgerVersionByScope.get(key) ?? 0;
      result = await doSyncHiveTaskEventsOnce(invoke, scope, currentScope);
    }
    return result;
  })().finally(() => {
    syncInFlightByScope.delete(key);
    lastSyncAttemptByScope.set(key, Date.now());
  });
  syncInFlightByScope.set(key, promise);
  return promise;
}

/** 生产调用方入口：先入本地离线队列；只有显式配置目标后才经既有授权命令同步。 */
export function queueHiveTaskEventsAndSync(
  host: HiveTaskEventHost,
  events: readonly HiveTaskEvent[],
  options: { force?: boolean } = {},
): number {
  const state = host.getState?.() ?? null;
  const scope = hiveTaskEventScopeForState(state);
  let added = 0;
  try {
    added = queueHiveTaskEvents(events, scope ?? undefined).added;
  } catch (error) {
    const message = markSyncError(error, scope ?? undefined);
    if (message) host.notice?.(message);
    return 0;
  }
  if (!scope) return added;
  const key = scopeId(scope);
  const now = Date.now();
  const lastAttempt = lastSyncAttemptByScope.get(key) ?? 0;
  const due = options.force === true || added > 0 || now - lastAttempt >= RETRY_IDLE_MS;
  if (!due) return added;
  lastSyncAttemptByScope.set(key, now);
  void syncHiveTaskEvents(host.invoke, {
    scope,
    currentScope: () => hiveTaskEventScopeForState(host.getState?.() ?? null),
  })
    .then((result) => {
      if (result.status !== "disabled") host.rerender?.();
    })
    .catch((error) => {
      const message = markSyncError(error, scope);
      if (message) host.notice?.(message);
    });
  return added;
}

export function resetHiveTaskEventSyncStateForTest(): void {
  lastSyncAttemptByScope.clear();
}
