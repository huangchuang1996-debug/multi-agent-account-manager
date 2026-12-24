// F06 手机审批与离线交接桥：原生移动入口与手机飞书入口共用同一套
// 指令校验、持单复核、执行、独立回读和核销逻辑。飞书行只承载脱敏指令
// 元数据，不承载口令输入、验证码、登录态或私聊内容；交互式输入仍走原生端。

import { hiveStableHash16, hiveTaskEventOwnerKey, hiveTaskEventScopeForState, type HiveTaskEventScope, type HiveTaskOwnerState } from "./prism-hive-task-events";

export const MOBILE_TASK_COMMAND_TYPE = "实验室-移动任务指令";
export const MOBILE_TASK_ACK_TYPE = "实验室-移动任务回执";
export const MOBILE_TASK_COMMAND_SCHEMA = "prism-mobile-task-command-v1";
export const MOBILE_TASK_ACK_SCHEMA = "prism-mobile-task-ack-v1";

const COMMAND_ROW_PREFIX = "mtc1_";
const ACK_ROW_PREFIX = "mta1_";
const JOURNAL_SCHEMA = "prism-mobile-task-journal-v1";
const JOURNAL_PREFIX = "prism.mobileTaskBridge.journal.v1";
const LAST_VERIFY_KEY = "prism.mobileTaskBridge.lastVerify.v1";
const MAX_JOURNAL_ENTRIES = 500;
const DEFAULT_COMMAND_TTL_MS = 10 * 60_000;
const AUTO_POLL_IDLE_MS = 30_000;

const ID_TOKEN = /^[A-Za-z0-9_:\-.]{1,128}$/;
const TEXT_CONTROL = /\p{Cc}/u;
const COMMAND_ACTIONS = new Set(["pause", "resume", "revoke", "approve", "reject"]);
const COMMAND_SOURCES = new Set(["mobile_native", "feishu_mobile"]);
const ACK_OUTCOMES = new Set(["applied", "already_processed", "rejected", "expired", "stale_holder", "conflict"]);
const TERMINAL_JOURNAL = new Set(["applied", "already_processed", "rejected", "expired", "stale_holder", "conflict"]);
const SUCCESS_OR_HELD_ACTION = new Set(["decision_sent", "already_processed"]);
const FAILED_CLOSED_ACTION = new Set(["failed", "blocked", "cancelled"]);

export type MobileTaskCommandAction = "pause" | "resume" | "revoke" | "approve" | "reject";
export type MobileTaskCommandSource = "mobile_native" | "feishu_mobile";
export type MobileTaskRoute =
  | { kind: "direct"; providerId: string; uuid: string; msgId: string }
  | { kind: "group"; groupId: string; msgId: string }
  | { kind: "desktop"; approvalId?: string };

export interface MobileTaskCommand {
  schema: typeof MOBILE_TASK_COMMAND_SCHEMA;
  commandId: string;
  taskId: string;
  action: MobileTaskCommandAction;
  source: MobileTaskCommandSource;
  ownerKey?: string;
  actorDeviceId: string;
  targetDeviceId: string;
  issuedAtMs: number;
  expiresAtMs: number;
  approvalId?: string;
  actionKey?: string;
  grantId?: string;
  decision?: string;
  route?: MobileTaskRoute;
  note?: string;
}

export interface MobileTaskAck {
  schema: typeof MOBILE_TASK_ACK_SCHEMA;
  commandId: string;
  commandFingerprint: string;
  taskId: string;
  action: MobileTaskCommandAction;
  targetDeviceId: string;
  outcome: "applied" | "already_processed" | "rejected" | "expired" | "stale_holder" | "conflict";
  reason: string;
  atMs: number;
  readbackHash?: string;
}

export type MobileTaskExecuteStatus =
  | "applied"
  | "already_processed"
  | "duplicate_held"
  | "rejected"
  | "expired"
  | "stale_holder"
  | "conflict"
  | "wrong_target"
  | "readback_failed"
  | "error";

export interface MobileTaskExecuteResult {
  status: MobileTaskExecuteStatus;
  invoked: boolean;
  reason: string;
  commandFingerprint: string;
  snapshot?: unknown;
  ack?: MobileTaskAck;
}

export interface MobileTaskBridgeHost {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  getState?(): unknown;
  setState?(next: unknown): void;
  notice?(msg: string): void;
  rerender?(): void;
}

interface JournalEntry {
  ownerKey: string;
  commandId: string;
  fingerprint: string;
  command: MobileTaskCommand;
  status: "pending" | "applied" | "already_processed" | "rejected" | "expired" | "stale_holder" | "conflict";
  reason: string;
  updatedAtMs: number;
  readbackHash?: string;
  requiresInteractiveInput?: boolean;
  ackAtMs?: number;
  ackFingerprint?: string;
  ackScopeKey?: string;
}

interface CommandEvaluation {
  verdict: "executable" | "wrong_target" | "expired" | "stale_holder" | "already_processed" | "rejected";
  reason: string;
  grantId?: string;
}

interface DecodedCommandRow {
  command: MobileTaskCommand;
  fingerprint: string;
  rowKey: string;
}

interface DecodedAckRow {
  ack: MobileTaskAck;
  fingerprint: string;
  rowKey: string;
}

const inFlight = new Map<string, Promise<MobileTaskExecuteResult>>();
const inFlightByCommandId = new Map<string, Promise<void>>();
let lastAutoPollAt = 0;
let autoPollInFlight: Promise<{ resumed: Awaited<ReturnType<typeof resumeMobileTaskCommands>>; remote: Awaited<ReturnType<typeof processMobileFeishuTaskCommands>> }> | null = null;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalValue(item));
  if (value && typeof value === "object") {
    const input = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(input).sort()) {
      if (input[key] !== undefined) out[key] = canonicalValue(input[key]);
    }
    return out;
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function commandSemanticJson(command: MobileTaskCommand): string {
  const value: Partial<MobileTaskCommand> = { ...command };
  delete value.issuedAtMs;
  delete value.expiresAtMs;
  return canonicalJson(value);
}

function sameMobileTaskCommandSemantics(left: MobileTaskCommand, right: MobileTaskCommand): boolean {
  return commandSemanticJson(left) === commandSemanticJson(right);
}

export function canonicalMobileTaskCommandJson(command: MobileTaskCommand): string {
  return canonicalJson(command);
}

export function canonicalMobileTaskAckJson(ack: MobileTaskAck): string {
  return canonicalJson(ack);
}

async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("当前宿主缺 WebCrypto SHA-256，移动任务指令停止执行");
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function idOk(value: unknown, max = 128): value is string {
  return typeof value === "string" && value.length <= max && ID_TOKEN.test(value);
}

function textOk(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && [...value].length <= max && !TEXT_CONTROL.test(value);
}

function intMs(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER;
}

function commandKeysOk(command: MobileTaskCommand): boolean {
  const allowed = new Set([
    "schema", "commandId", "taskId", "action", "source", "ownerKey", "actorDeviceId", "targetDeviceId",
    "issuedAtMs", "expiresAtMs", "approvalId", "actionKey", "grantId", "decision", "route", "note",
  ]);
  return Object.keys(command).every((key) => allowed.has(key));
}

function validRoute(route: MobileTaskRoute | undefined): boolean {
  if (!route || typeof route !== "object") return false;
  const keys = Object.keys(route as Record<string, unknown>);
  if (keys.includes("inputText") || keys.includes("password") || keys.includes("secret")) return false;
  if (route.kind === "direct") {
    return keys.every((key) => ["kind", "providerId", "uuid", "msgId"].includes(key))
      && idOk(route.providerId) && idOk(route.uuid) && idOk(route.msgId);
  }
  if (route.kind === "group") {
    return keys.every((key) => ["kind", "groupId", "msgId"].includes(key))
      && idOk(route.groupId) && idOk(route.msgId);
  }
  if (route.kind === "desktop") {
    return keys.every((key) => ["kind", "approvalId"].includes(key))
      && (route.approvalId === undefined || idOk(route.approvalId));
  }
  return false;
}

export function validateMobileTaskCommand(command: MobileTaskCommand): string {
  if (!command || typeof command !== "object") return "指令不是对象";
  if (!commandKeysOk(command)) return "指令含未允许字段";
  if (command.schema !== MOBILE_TASK_COMMAND_SCHEMA) return "指令schema不符";
  if (!idOk(command.commandId) || !idOk(command.taskId) || !idOk(command.actorDeviceId) || !idOk(command.targetDeviceId)) return "指令标识不合法";
  if (!COMMAND_ACTIONS.has(command.action)) return "指令动作不合法";
  if (!COMMAND_SOURCES.has(command.source)) return "指令来源不合法";
  if (!intMs(command.issuedAtMs) || !intMs(command.expiresAtMs) || command.expiresAtMs <= command.issuedAtMs) return "指令时间窗不合法";
  for (const value of [command.approvalId, command.actionKey, command.grantId, command.ownerKey]) {
    if (value !== undefined && !idOk(value)) return "审批/授权/owner标识不合法";
  }
  if (command.source === "feishu_mobile" && !idOk(command.ownerKey)) return "飞书指令缺稳定owner归属，禁止自动执行";
  if (command.decision !== undefined && !textOk(command.decision, 256)) return "审批决策不合法";
  if (command.note !== undefined && !textOk(command.note, 240)) return "指令备注不合法";
  if (command.route !== undefined && !validRoute(command.route)) return "审批路由不合法或试图携带敏感输入";
  if (command.action === "approve" || command.action === "reject") {
    if (!idOk(command.approvalId) || !textOk(command.decision ?? "", 256) || !validRoute(command.route)) return "审批指令缺审批号、决策或安全路由";
    if (command.source === "feishu_mobile" && command.decision?.trim().toLowerCase() === "submit") {
      return "飞书不能替代 iOS/Android 原生交互式口令输入，submit 审批必须在原生端完成";
    }
  } else if (command.action === "revoke") {
    if (!idOk(command.grantId)) return "撤销指令必须绑定显式授权号，不得按工单猜测最新授权";
    if (command.approvalId !== undefined || command.decision !== undefined || command.route !== undefined) return "撤销指令不得携带审批决策路由";
  } else if (command.approvalId !== undefined || command.decision !== undefined || command.route !== undefined) {
    return "暂停/恢复指令不得携带审批决策路由";
  }
  return "";
}

function validateMobileTaskAck(ack: MobileTaskAck): string {
  if (!ack || typeof ack !== "object") return "回执不是对象";
  const allowed = new Set(["schema", "commandId", "commandFingerprint", "taskId", "action", "targetDeviceId", "outcome", "reason", "atMs", "readbackHash"]);
  if (Object.keys(ack).some((key) => !allowed.has(key))) return "回执含未允许字段";
  if (ack.schema !== MOBILE_TASK_ACK_SCHEMA) return "回执schema不符";
  if (!idOk(ack.commandId) || !/^[0-9a-f]{64}$/.test(ack.commandFingerprint) || !idOk(ack.taskId) || !idOk(ack.targetDeviceId)) return "回执标识不合法";
  if (!COMMAND_ACTIONS.has(ack.action) || !ACK_OUTCOMES.has(ack.outcome)) return "回执动作或结果不合法";
  if (!intMs(ack.atMs)) return "回执时间不合法";
  if (!textOk(ack.reason ?? "", 240)) return "回执原因不合法";
  if (ack.readbackHash !== undefined && !/^[0-9a-f]{64}$/.test(ack.readbackHash)) return "回执读回哈希不合法";
  return "";
}

function safeToken(raw: unknown, fallback = "device"): string {
  const value = String(raw ?? "").trim();
  if (ID_TOKEN.test(value)) return value;
  return `${fallback}-${hiveStableHash16(value || "unknown")}`.slice(0, 128);
}

export function mobileTaskDeviceId(state?: unknown): string {
  const s = state as {
    localDeviceId?: string;
    settings?: { webdav?: { syncDeviceId?: string } };
  } | null | undefined;
  return safeToken(s?.settings?.webdav?.syncDeviceId || s?.localDeviceId || "device-unknown");
}

function journalKey(deviceId: string, ownerKey: string): string {
  return `${JOURNAL_PREFIX}:${safeToken(ownerKey, "owner")}:${safeToken(deviceId)}`;
}

function ownerKeyForState(state: unknown): string {
  return hiveTaskEventOwnerKey(state as HiveTaskOwnerState | null | undefined);
}

const JOURNAL_CORRUPT = "本机任务核销日志损坏，停止执行以免重放";

function readJournal(deviceId: string, ownerKey: string): JournalEntry[] {
  const store = storage();
  if (!store) return [];
  const raw = store.getItem(journalKey(deviceId, ownerKey));
  if (!raw) return [];
  let parsed: { schema?: string; entries?: unknown };
  try {
    parsed = JSON.parse(raw) as { schema?: string; entries?: unknown };
  } catch {
    throw new Error(JOURNAL_CORRUPT);
  }
  if (parsed.schema !== JOURNAL_SCHEMA || !Array.isArray(parsed.entries)) {
    throw new Error(JOURNAL_CORRUPT);
  }
  return parsed.entries
    .filter((item): item is JournalEntry =>
      !!item && typeof item === "object"
      && idOk((item as JournalEntry).commandId)
      && typeof (item as JournalEntry).fingerprint === "string"
      && !!(item as JournalEntry).command
      && typeof (item as JournalEntry).status === "string"
    )
    .map((item) => ({
      ...item,
      ownerKey: typeof item.ownerKey === "string" && item.ownerKey ? item.ownerKey : "legacy-unbound",
    }));
}

function writeJournal(deviceId: string, ownerKey: string, entries: JournalEntry[]): boolean {
  const store = storage();
  if (!store) return false;
  try {
    const trimmed = entries.slice(-MAX_JOURNAL_ENTRIES);
    const key = journalKey(deviceId, ownerKey);
    const raw = JSON.stringify({ schema: JOURNAL_SCHEMA, updatedAtMs: Date.now(), entries: trimmed });
    store.setItem(key, raw);
    return store.getItem(key) === raw;
  } catch {
    return false;
  }
}

function upsertJournal(entry: JournalEntry): boolean {
  try {
    const entries = readJournal(entry.command.targetDeviceId, entry.ownerKey);
    const index = entries.findIndex((item) => item.commandId === entry.commandId && item.fingerprint === entry.fingerprint);
    if (index >= 0) {
      const prior = entries[index];
      entries[index] = {
        ...entry,
        ackAtMs: entry.ackAtMs ?? prior.ackAtMs,
        ackFingerprint: entry.ackFingerprint ?? prior.ackFingerprint,
        ackScopeKey: entry.ackScopeKey ?? prior.ackScopeKey,
      };
    } else entries.push(entry);
    return writeJournal(entry.command.targetDeviceId, entry.ownerKey, entries);
  } catch {
    return false;
  }
}

function journalEntriesFor(deviceId: string, ownerKey: string, commandId: string): JournalEntry[] {
  return readJournal(deviceId, ownerKey).filter((item) => item.commandId === commandId);
}

async function commandFingerprint(command: MobileTaskCommand): Promise<string> {
  return sha256Hex(canonicalMobileTaskCommandJson(command));
}

async function ackFingerprint(ack: MobileTaskAck): Promise<string> {
  return sha256Hex(canonicalMobileTaskAckJson(ack));
}

export async function encodeMobileTaskCommandRow(command: MobileTaskCommand): Promise<Record<string, string>> {
  const invalid = validateMobileTaskCommand(command);
  if (invalid) throw new Error(invalid);
  const content = canonicalMobileTaskCommandJson(command);
  const digest = await sha256Hex(content);
  return {
    "话题编号": `${COMMAND_ROW_PREFIX}${digest.slice(0, 32)}`,
    "类型": MOBILE_TASK_COMMAND_TYPE,
    "状态": command.action,
    "创建时间": String(command.issuedAtMs),
    "内容JSON": content,
  };
}

export async function encodeMobileTaskAckRow(ack: MobileTaskAck): Promise<Record<string, string>> {
  const invalid = validateMobileTaskAck(ack);
  if (invalid) throw new Error(invalid);
  const content = canonicalMobileTaskAckJson(ack);
  const digest = await sha256Hex(content);
  return {
    "话题编号": `${ACK_ROW_PREFIX}${digest.slice(0, 32)}`,
    "类型": MOBILE_TASK_ACK_TYPE,
    "状态": ack.outcome,
    "创建时间": String(ack.atMs),
    "内容JSON": content,
  };
}

function parseListPayload(raw: unknown): { rows: Record<string, unknown>[]; skippedLines: number } {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  const data = (parsed as { data?: unknown })?.data as {
    fields?: unknown;
    data?: unknown;
    skipped_lines?: unknown;
  } | undefined;
  if (!data || !Array.isArray(data.fields) || !Array.isArray(data.data)) throw new Error("hive_lark_list 输出缺 fields/data，移动任务入口判读失败");
  const fields = data.fields.map((item) => String(item));
  const rows: Record<string, unknown>[] = [];
  for (const row of data.data) {
    if (!Array.isArray(row)) continue;
    const out: Record<string, unknown> = {};
    fields.forEach((field, index) => {
      out[field] = row[index];
    });
    rows.push(out);
  }
  return { rows, skippedLines: typeof data.skipped_lines === "number" ? data.skipped_lines : 0 };
}

export async function decodeMobileTaskRows(raw: unknown): Promise<{
  commands: DecodedCommandRow[];
  acks: DecodedAckRow[];
  invalidRows: number;
}> {
  const { rows, skippedLines } = parseListPayload(raw);
  const commands = new Map<string, DecodedCommandRow>();
  const acks = new Map<string, DecodedAckRow>();
  let invalidRows = skippedLines > 0 ? 1 : 0;
  for (const row of rows) {
    const type = row["类型"];
    if (type !== MOBILE_TASK_COMMAND_TYPE && type !== MOBILE_TASK_ACK_TYPE) continue;
    const rowKey = row["话题编号"];
    const status = row["状态"];
    const created = row["创建时间"];
    const content = row["内容JSON"];
    if (typeof rowKey !== "string" || typeof status !== "string" || typeof created !== "string" || typeof content !== "string") {
      invalidRows += 1;
      continue;
    }
    try {
      const digest = await sha256Hex(content);
      if (type === MOBILE_TASK_COMMAND_TYPE) {
        const command = JSON.parse(content) as MobileTaskCommand;
        const invalid = validateMobileTaskCommand(command);
        if (invalid || canonicalMobileTaskCommandJson(command) !== content) throw new Error(invalid || "指令内容未规范化");
        if (rowKey !== `${COMMAND_ROW_PREFIX}${digest.slice(0, 32)}`) throw new Error("指令行键与内容不符");
        if (status !== command.action || created !== String(command.issuedAtMs)) throw new Error("指令行状态或时间与内容不符");
        const fingerprint = digest;
        if (!commands.has(fingerprint)) commands.set(fingerprint, { command, fingerprint, rowKey });
      } else {
        const ack = JSON.parse(content) as MobileTaskAck;
        const invalid = validateMobileTaskAck(ack);
        if (invalid || canonicalMobileTaskAckJson(ack) !== content) throw new Error(invalid || "回执内容未规范化");
        if (rowKey !== `${ACK_ROW_PREFIX}${digest.slice(0, 32)}`) throw new Error("回执行键与内容不符");
        if (status !== ack.outcome || created !== String(ack.atMs)) throw new Error("回执行状态或时间与内容不符");
        const fingerprint = digest;
        if (!acks.has(fingerprint)) acks.set(fingerprint, { ack, fingerprint, rowKey });
      }
    } catch {
      invalidRows += 1;
    }
  }
  return { commands: [...commands.values()], acks: [...acks.values()], invalidRows };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function arrayAt(state: unknown, key: string): Record<string, unknown>[] {
  const value = asRecord(state)[key];
  return Array.isArray(value) ? value.filter((item) => item && typeof item === "object") as Record<string, unknown>[] : [];
}

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function findWorkOrder(state: unknown, taskId: string): Record<string, unknown> | undefined {
  return arrayAt(state, "workOrders").find((item) => clean(item.id) === taskId);
}

function findGrant(state: unknown, grantId: string | undefined, taskId: string): Record<string, unknown> | undefined {
  const grants = arrayAt(state, "approvalGrants");
  if (grantId) return grants.find((item) => clean(item.id) === grantId && clean(item.workOrderId) === taskId);
  return grants
    .filter((item) => clean(item.workOrderId) === taskId && clean(item.status) === "active")
    .sort((a, b) => Number(b.updatedAtMs ?? 0) - Number(a.updatedAtMs ?? 0))[0];
}

function approvalActions(state: unknown): Record<string, unknown>[] {
  return arrayAt(state, "approvalActions");
}

function findApprovalAction(state: unknown, command: MobileTaskCommand): Record<string, unknown> | undefined {
  const rows = approvalActions(state);
  if (command.actionKey) {
    const exact = rows.filter((item) => clean(item.actionKey) === command.actionKey);
    if (exact.length) return exact.sort((a, b) => Number(b.lastSeenMs ?? 0) - Number(a.lastSeenMs ?? 0))[0];
  }
  if (command.approvalId) {
    const matching = rows.filter((item) => clean(item.approvalId) === command.approvalId
      && (!command.taskId || !clean(item.workOrderId) || clean(item.workOrderId) === command.taskId));
    if (matching.length) return matching.sort((a, b) => Number(b.lastSeenMs ?? 0) - Number(a.lastSeenMs ?? 0))[0];
  }
  return undefined;
}

function latestTaskAction(state: unknown, taskId: string): Record<string, unknown> | undefined {
  return approvalActions(state)
    .filter((item) => clean(item.workOrderId) === taskId && ["reserved", "result_unknown"].includes(clean(item.status)))
    .sort((a, b) => Number(b.lastSeenMs ?? 0) - Number(a.lastSeenMs ?? 0))[0];
}

function routeMessages(state: unknown, route: MobileTaskRoute | undefined): Record<string, unknown>[] {
  if (!route) return [];
  if (route.kind === "group") {
    const group = arrayAt(state, "groupChats").find((item) => clean(item.id) === route.groupId);
    return Array.isArray(group?.messages) ? group.messages as Record<string, unknown>[] : [];
  }
  if (route.kind === "direct") {
    const chat = arrayAt(state, "cueDirectChats").find((item) =>
      clean(item.providerId || "cue") === route.providerId && clean(item.accountUuid) === route.uuid
    );
    return Array.isArray(chat?.messages) ? chat.messages as Record<string, unknown>[] : [];
  }
  return [
    ...arrayAt(state, "groupChats").flatMap((group) => Array.isArray(group.messages) ? group.messages as Record<string, unknown>[] : []),
    ...arrayAt(state, "cueDirectChats").flatMap((chat) => Array.isArray(chat.messages) ? chat.messages as Record<string, unknown>[] : []),
  ];
}

function pendingApprovalMessage(state: unknown, command: MobileTaskCommand): Record<string, unknown> | undefined {
  const route = command.route;
  const messages = routeMessages(state, route);
  return messages.find((message) => {
    if (route && route.kind !== "desktop" && clean(message.id) !== route.msgId) return false;
    const pending = asRecord(message.pendingApproval);
    return clean(pending.approvalId) === command.approvalId;
  });
}

function deviceMatches(left: unknown, right: unknown): boolean {
  return clean(left).toLowerCase() === clean(right).toLowerCase();
}

function staleTaskHolderEvidence(order: Record<string, unknown> | undefined, holder: Record<string, unknown>): string {
  const orderEpoch = clean(order?.workEpoch);
  if (!orderEpoch) return "";
  const holderEpoch = clean(holder.workEpoch);
  if (holderEpoch === orderEpoch) return "";
  return holderEpoch
    ? "持单证据属于旧执行代次，本端恢复不得重放"
    : "持单证据缺同代次持有证据，本端恢复不得重放";
}

function evaluateCommand(state: unknown, command: MobileTaskCommand, nowMs: number): CommandEvaluation {
  const localDevice = mobileTaskDeviceId(state);
  if (!deviceMatches(command.targetDeviceId, localDevice)) {
    return { verdict: "wrong_target", reason: `指令目标端为${command.targetDeviceId}，本端为${localDevice}` };
  }
  const commandOwner = clean(command.ownerKey);
  const currentOwner = ownerKeyForState(state);
  if (commandOwner && commandOwner !== currentOwner) {
    return { verdict: "wrong_target", reason: `指令owner为${commandOwner}，当前owner为${currentOwner}；旧owner/他owner指令拒绝执行且不写核销` };
  }
  if (command.expiresAtMs <= nowMs) return { verdict: "expired", reason: "指令已过有效期，过期审批/控制不得执行" };
  if (!state || typeof state !== "object") return { verdict: "rejected", reason: "本端快照不可用，无法独立复核" };

  const order = findWorkOrder(state, command.taskId);
  if (command.action === "pause" || command.action === "resume") {
    if (!order) return { verdict: "rejected", reason: "目标工单不存在，不得伪造暂停/恢复" };
    const holder = latestTaskAction(state, command.taskId);
    if (holder && !clean(holder.deviceId)) {
      return { verdict: "rejected", reason: "当前持单证据缺持有设备，无法证明本端仍可执行，停止恢复/控制" };
    }
    if (holder) {
      const staleEvidence = staleTaskHolderEvidence(order, holder);
      if (staleEvidence) return { verdict: "stale_holder", reason: staleEvidence };
    }
    if (holder && clean(holder.deviceId) && !deviceMatches(holder.deviceId, localDevice)) {
      return { verdict: "stale_holder", reason: `当前合法持单端为${clean(holder.deviceId)}，本端不得恢复旧指令` };
    }
    const want = command.action === "pause" ? "paused" : "in_progress";
    if (clean(order.status) === want) return { verdict: "already_processed", reason: "工单读回已在目标状态" };
    return { verdict: "executable", reason: "" };
  }

  if (command.action === "revoke") {
    if (!order) return { verdict: "rejected", reason: "目标工单不存在，不得伪造撤销" };
    const holder = latestTaskAction(state, command.taskId);
    if (holder && !clean(holder.deviceId)) {
      return { verdict: "rejected", reason: "当前持单证据缺持有设备，无法证明本端仍可撤销，停止恢复/控制" };
    }
    if (holder) {
      const staleEvidence = staleTaskHolderEvidence(order, holder);
      if (staleEvidence) return { verdict: "stale_holder", reason: staleEvidence };
    }
    if (holder && clean(holder.deviceId) && !deviceMatches(holder.deviceId, localDevice)) {
      return { verdict: "stale_holder", reason: `当前合法持单端为${clean(holder.deviceId)}，本端不得恢复旧撤销` };
    }
    const grant = findGrant(state, command.grantId, command.taskId);
    if (!grant) return { verdict: "rejected", reason: "目标授权不存在或不属于该工单，拒绝执行" };
    if (["revoked", "completed"].includes(clean(grant.status))) return { verdict: "already_processed", reason: "授权已撤销或结束" };
    if (Number(grant.expiresAtMs ?? 0) <= nowMs) return { verdict: "expired", reason: "授权已过期，不得再执行撤销外动作" };
    return { verdict: "executable", reason: "", grantId: clean(grant.id) };
  }

  const action = findApprovalAction(state, command);
  const grant = action ? findGrant(state, clean(action.grantId), command.taskId) : undefined;
  if (grant) {
    if (Number(grant.expiresAtMs ?? 0) <= nowMs) return { verdict: "expired", reason: "审批授权已过期，过期审批拒绝" };
    if (clean(grant.status) !== "active") return { verdict: "stale_holder", reason: "审批授权已撤销或结束，旧端不得继续执行" };
    if (Number(grant.validFromMs ?? 0) > nowMs) return { verdict: "rejected", reason: "审批授权尚未生效" };
  }
  if (action) {
    if (clean(action.status) === "result_unknown") return { verdict: "rejected", reason: "审批回执结果待核查，未确认前不得重放也不得伪装已处理" };
    if (SUCCESS_OR_HELD_ACTION.has(clean(action.status))) return { verdict: "already_processed", reason: "审批动作已有成功/已处理回执，不重复提交" };
    if (FAILED_CLOSED_ACTION.has(clean(action.status))) return { verdict: "rejected", reason: "审批动作已有失败、阻塞或取消终态，不重放也不伪装成功" };
    if (["reserved", "result_unknown"].includes(clean(action.status)) && !clean(action.deviceId)) {
      return { verdict: "rejected", reason: "审批动作持有证据缺持有设备，无法证明本端仍持有，停止执行" };
    }
    if (clean(action.deviceId) && !deviceMatches(action.deviceId, localDevice)) {
      return { verdict: "stale_holder", reason: `审批动作当前由${clean(action.deviceId)}持有，本端恢复不得重放` };
    }
    const orderEpoch = clean(order?.workEpoch);
    const actionEpoch = clean(action.workEpoch);
    if (orderEpoch && actionEpoch !== orderEpoch) {
      return { verdict: "stale_holder", reason: actionEpoch
        ? "工单执行代次已切换，旧代次审批不得重放"
        : "审批动作缺同代次持有证据，旧端恢复不得重放" };
    }
  }
  if (!pendingApprovalMessage(state, command)) {
    return { verdict: "already_processed", reason: "读回中同一审批已不在待处理状态" };
  }
  return { verdict: "executable", reason: "" };
}

async function currentState(host: MobileTaskBridgeHost, fresh = false): Promise<unknown> {
  const local = host.getState?.();
  if (!fresh && local) return local;
  try {
    return await host.invoke("get_manager_state");
  } catch {
    return local;
  }
}

async function invokeForCommand(host: MobileTaskBridgeHost, command: MobileTaskCommand, grantId: string | undefined, inputText: string | null): Promise<unknown> {
  if (command.action === "pause" || command.action === "resume") {
    return host.invoke("set_work_order_status", {
      id: command.taskId,
      status: command.action === "pause" ? "paused" : "in_progress",
    });
  }
  if (command.action === "revoke") {
    if (!grantId) throw new Error("撤销指令缺可核验授权号");
    return host.invoke("revoke_approval_grant", {
      grantId,
      reason: command.note || "移动端撤销剩余授权",
    });
  }
  const route = command.route;
  if (!route) throw new Error("审批指令缺路由");
  if (route.kind === "group") {
    return host.invoke("resolve_group_approval", {
      groupId: route.groupId,
      msgId: route.msgId,
      decision: command.decision,
      inputText,
    });
  }
  if (route.kind === "direct") {
    return host.invoke("resolve_direct_approval", {
      providerId: route.providerId,
      uuid: route.uuid,
      msgId: route.msgId,
      decision: command.decision,
    });
  }
  return host.invoke("resolve_desktop_approval", {
    approvalId: command.approvalId,
    decision: command.decision,
  });
}

function readbackDetail(state: unknown, command: MobileTaskCommand, grantId?: string): string {
  if (command.action === "pause" || command.action === "resume") {
    const order = findWorkOrder(state, command.taskId);
    return canonicalJson({ taskId: command.taskId, status: clean(order?.status) });
  }
  if (command.action === "revoke") {
    const grant = findGrant(state, grantId ?? command.grantId, command.taskId);
    return canonicalJson({ taskId: command.taskId, grantId: clean(grant?.id), status: clean(grant?.status) });
  }
  const pending = pendingApprovalMessage(state, command);
  const action = findApprovalAction(state, command);
  return canonicalJson({
    approvalId: command.approvalId,
    pending: !!pending,
    actionStatus: clean(action?.status),
    deviceId: clean(action?.deviceId),
  });
}

type ReadbackVerification = "success" | "failed" | "unclear";

function verifyReadback(state: unknown, command: MobileTaskCommand, grantId?: string): ReadbackVerification {
  if (command.action === "pause") return clean(findWorkOrder(state, command.taskId)?.status) === "paused" ? "success" : "unclear";
  if (command.action === "resume") return clean(findWorkOrder(state, command.taskId)?.status) === "in_progress" ? "success" : "unclear";
  if (command.action === "revoke") {
    const grant = findGrant(state, grantId ?? command.grantId, command.taskId);
    return clean(grant?.status) === "revoked" ? "success" : "unclear";
  }
  if (pendingApprovalMessage(state, command)) return "unclear";
  const action = findApprovalAction(state, command);
  if (!action) return "success";
  const status = clean(action.status);
  if (SUCCESS_OR_HELD_ACTION.has(status)) return "success";
  if (FAILED_CLOSED_ACTION.has(status)) return "failed";
  return "unclear";
}

function terminalAck(command: MobileTaskCommand, fingerprint: string, outcome: MobileTaskAck["outcome"], reason: string, nowMs: number, readbackHash?: string): MobileTaskAck {
  return {
    schema: MOBILE_TASK_ACK_SCHEMA,
    commandId: command.commandId,
    commandFingerprint: fingerprint,
    taskId: command.taskId,
    action: command.action,
    targetDeviceId: command.targetDeviceId,
    outcome,
    reason: (reason || outcome).replace(/[\r\n\t]/g, " ").slice(0, 220) || outcome,
    atMs: nowMs,
    readbackHash,
  };
}

export interface MobileTaskCommandInput {
  commandId?: string;
  taskId: string;
  action: MobileTaskCommandAction;
  source: MobileTaskCommandSource;
  ownerKey?: string;
  actorDeviceId: string;
  targetDeviceId: string;
  issuedAtMs?: number;
  expiresAtMs?: number;
  approvalId?: string;
  actionKey?: string;
  grantId?: string;
  decision?: string;
  route?: MobileTaskRoute;
  note?: string;
}

export function makeMobileTaskCommand(input: MobileTaskCommandInput): MobileTaskCommand {
  const issuedAtMs = intMs(input.issuedAtMs) ? input.issuedAtMs as number : Date.now();
  const base = {
    schema: MOBILE_TASK_COMMAND_SCHEMA,
    commandId: input.commandId || "",
    taskId: input.taskId,
    action: input.action,
    source: input.source,
    ownerKey: input.ownerKey,
    actorDeviceId: safeToken(input.actorDeviceId, "actor"),
    targetDeviceId: safeToken(input.targetDeviceId, "device"),
    issuedAtMs,
    expiresAtMs: intMs(input.expiresAtMs) ? input.expiresAtMs as number : issuedAtMs + DEFAULT_COMMAND_TTL_MS,
    approvalId: input.approvalId,
    actionKey: input.actionKey,
    grantId: input.grantId,
    decision: input.decision,
    route: input.route,
    note: input.note,
  } as MobileTaskCommand;
  if (!base.commandId) {
    base.commandId = `mtc-${hiveStableHash16(canonicalJson({
      taskId: base.taskId,
      action: base.action,
      ownerKey: base.ownerKey,
      approvalId: base.approvalId,
      actionKey: base.actionKey,
      grantId: base.grantId,
      decision: base.decision,
      route: base.route,
    }))}`;
  }
  const invalid = validateMobileTaskCommand(base);
  if (invalid) throw new Error(invalid);
  return base;
}

export async function executeMobileTaskCommand(
  host: MobileTaskBridgeHost,
  command: MobileTaskCommand,
  options: { nowMs?: number; inputText?: string | null; requiresInteractiveInput?: boolean } = {},
): Promise<MobileTaskExecuteResult> {
  const nowMs = options.nowMs ?? Date.now();
  const invalid = validateMobileTaskCommand(command);
  const fingerprint = await commandFingerprint(command);
  if (invalid) {
    return { status: "rejected", invoked: false, reason: invalid, commandFingerprint: fingerprint };
  }
  const key = `${command.commandId}:${fingerprint}`;
  const existingInFlight = inFlight.get(key);
  if (existingInFlight) {
    return { status: "duplicate_held", invoked: false, reason: "同一审批/控制回调正在核销，按住不重复提交", commandFingerprint: fingerprint };
  }
  const previousForCommand = inFlightByCommandId.get(command.commandId) ?? Promise.resolve();
  const promise = previousForCommand.then(() => executeMobileTaskCommandInner(
    host,
    command,
    fingerprint,
    nowMs,
    options.inputText ?? null,
    options.requiresInteractiveInput === true,
  ));
  inFlight.set(key, promise);
  let tail!: Promise<void>;
  tail = promise
    .then(() => undefined, () => undefined)
    .finally(() => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
      if (inFlightByCommandId.get(command.commandId) === tail) inFlightByCommandId.delete(command.commandId);
    });
  inFlightByCommandId.set(command.commandId, tail);
  return promise;
}

async function executeMobileTaskCommandInner(
  host: MobileTaskBridgeHost,
  command: MobileTaskCommand,
  fingerprint: string,
  nowMs: number,
  inputText: string | null,
  requiresInteractiveInput: boolean,
): Promise<MobileTaskExecuteResult> {
  const state = await currentState(host, true);
  const ownerKey = ownerKeyForState(state);
  let prior: JournalEntry[];
  try {
    prior = journalEntriesFor(command.targetDeviceId, ownerKey, command.commandId);
  } catch (error) {
    const reason = String((error as Error)?.message ?? error);
    return { status: "error", invoked: false, reason, commandFingerprint: fingerprint };
  }
  const exact = prior.find((item) => item.fingerprint === fingerprint);
  if (exact && TERMINAL_JOURNAL.has(exact.status)) {
    const status = exact.status === "applied" ? "already_processed" : exact.status;
    const ackAtMs = exact.ackAtMs ?? exact.updatedAtMs;
    const ackOutcome = exact.status === "conflict" ? "conflict" : exact.status as MobileTaskAck["outcome"];
    return {
      status: status as MobileTaskExecuteStatus,
      invoked: false,
      reason: exact.reason || "同一回调已核销，不重复执行",
      commandFingerprint: fingerprint,
      snapshot: await currentState(host),
      ack: terminalAck(command, fingerprint, ackOutcome, exact.reason || "同一回调已核销，不重复执行", ackAtMs, exact.readbackHash),
    };
  }
  const differentContent = prior.filter((item) => item.fingerprint !== fingerprint);
  if (differentContent.some((item) => !sameMobileTaskCommandSemantics(item.command, command))) {
    const reason = "同号异内容指令冲突，任一变体不得执行";
    upsertJournal({ ownerKey, commandId: command.commandId, fingerprint, command, status: "conflict", reason, updatedAtMs: nowMs });
    return { status: "conflict", invoked: false, reason, commandFingerprint: fingerprint, ack: terminalAck(command, fingerprint, "conflict", reason, nowMs) };
  }
  if (differentContent.length) {
    const terminal = differentContent.find((item) => TERMINAL_JOURNAL.has(item.status));
    if (!terminal) {
      return { status: "duplicate_held", invoked: false, reason: "同一逻辑指令已有待核记录，按住待独立回读，不重放", commandFingerprint: fingerprint };
    }
    const status = terminal.status === "applied" ? "already_processed" : terminal.status;
    const reason = terminal.reason || "同一逻辑指令已核销，时间戳差异不构成新指令";
    const persisted = upsertJournal({
      ownerKey,
      commandId: command.commandId,
      fingerprint,
      command,
      status: terminal.status,
      reason,
      updatedAtMs: nowMs,
      readbackHash: terminal.readbackHash,
    });
    if (!persisted) return { status: "error", invoked: false, reason: "本地核销日志不可写，为防止重放停止执行", commandFingerprint: fingerprint };
    const ackOutcome = terminal.status === "conflict" ? "conflict" : terminal.status as MobileTaskAck["outcome"];
    return {
      status: status as MobileTaskExecuteStatus,
      invoked: false,
      reason,
      commandFingerprint: fingerprint,
      snapshot: await currentState(host),
      ack: terminalAck(command, fingerprint, ackOutcome, reason, terminal.ackAtMs ?? terminal.updatedAtMs, terminal.readbackHash),
    };
  }

  const evaluation = evaluateCommand(state, command, nowMs);
  if (evaluation.verdict === "wrong_target") {
    return { status: "wrong_target", invoked: false, reason: evaluation.reason, commandFingerprint: fingerprint };
  }
  if (evaluation.verdict !== "executable") {
    const status = evaluation.verdict as "expired" | "stale_holder" | "already_processed" | "rejected";
    const persisted = upsertJournal({ ownerKey, commandId: command.commandId, fingerprint, command, status, reason: evaluation.reason, updatedAtMs: nowMs });
    if (!persisted) return { status: "error", invoked: false, reason: "本地核销日志不可写，为防止重放停止执行", commandFingerprint: fingerprint };
    const ackOutcome = status === "already_processed" ? "already_processed" : status;
    return {
      status,
      invoked: false,
      reason: evaluation.reason,
      commandFingerprint: fingerprint,
      snapshot: state,
      ack: terminalAck(command, fingerprint, ackOutcome as MobileTaskAck["outcome"], evaluation.reason, nowMs),
    };
  }

  const pending: JournalEntry = { ownerKey, commandId: command.commandId, fingerprint, command, status: "pending", reason: "已受理，等待执行与独立回读", updatedAtMs: nowMs, requiresInteractiveInput };
  if (!upsertJournal(pending)) {
    return { status: "error", invoked: false, reason: "本地核销日志不可写，为防止重放停止执行", commandFingerprint: fingerprint };
  }
  try {
    const mutation = await invokeForCommand(host, command, evaluation.grantId, inputText);
    const readback = await host.invoke("get_manager_state");
    const verification = verifyReadback(readback, command, evaluation.grantId);
    if (verification === "failed") {
      const reason = "审批平台/策略读回为失败、阻塞或取消终态，不伪装成功且不重用";
      upsertJournal({ ownerKey, commandId: command.commandId, fingerprint, command, status: "rejected", reason, updatedAtMs: nowMs });
      return {
        status: "rejected",
        invoked: true,
        reason,
        commandFingerprint: fingerprint,
        snapshot: readback,
        ack: terminalAck(command, fingerprint, "rejected", reason, nowMs),
      };
    }
    if (verification !== "success") {
      upsertJournal({ ...pending, reason: "执行后独立读回不吻合，保持待核且不重放", updatedAtMs: nowMs });
      return { status: "readback_failed", invoked: true, reason: "执行后独立读回不吻合，未写核销且不宣称成功", commandFingerprint: fingerprint, snapshot: readback };
    }
    const hash = await sha256Hex(readbackDetail(readback, command, evaluation.grantId));
    const reason = command.action === "approve" || command.action === "reject"
      ? "审批指令已受理并经独立读回核销；平台最终执行回执仍以消息/审批动作状态为准"
      : "执行并经独立读回核验";
    upsertJournal({ ownerKey, commandId: command.commandId, fingerprint, command, status: "applied", reason, updatedAtMs: nowMs, readbackHash: hash });
    const snapshot = readback || mutation;
    if (snapshot && host.setState) {
      try { host.setState(snapshot); } catch { /* state handoff is best-effort */ }
    }
    return {
      status: "applied",
      invoked: true,
      reason,
      commandFingerprint: fingerprint,
      snapshot,
      ack: terminalAck(command, fingerprint, "applied", reason, nowMs, hash),
    };
  } catch (error) {
    const reason = String((error as Error)?.message ?? error).slice(0, 220);
    upsertJournal({ ...pending, reason: `执行结果未确认：${reason}；恢复时先独立读回`, updatedAtMs: nowMs });
    return { status: "error", invoked: true, reason, commandFingerprint: fingerprint };
  }
}

function approvalIdFromRoute(state: unknown, route: MobileTaskRoute): string {
  if (route.kind === "desktop") return route.approvalId || "";
  const messages = routeMessages(state, route);
  const message = messages.find((item) => clean(item.id) === route.msgId);
  return clean(asRecord(message?.pendingApproval).approvalId);
}

function isNegativeApprovalDecision(decision: string): boolean {
  return /deny|reject|cancel|never|block|disallow|拒绝|取消|禁止/i.test(decision);
}

export async function submitNativeMobileApprovalDecision(
  host: MobileTaskBridgeHost,
  input: {
    route: MobileTaskRoute;
    decision: string;
    inputText?: string | null;
    taskId?: string;
    approvalId?: string;
    nowMs?: number;
  },
): Promise<unknown> {
  const nowMs = input.nowMs ?? Date.now();
  const state = await currentState(host);
  const localDevice = mobileTaskDeviceId(state);
  const approvalId = input.approvalId || approvalIdFromRoute(state, input.route);
  if (!approvalId) throw new Error("未找到同一待审批请求，可能已被其他端处理；不会重复提交");
  const probe = {
    actionKey: undefined,
    approvalId,
    taskId: input.taskId || "",
  } as MobileTaskCommand;
  const action = findApprovalAction(state, probe);
  const grant = action ? findGrant(state, clean(action.grantId), clean(action.workOrderId) || input.taskId || "") : undefined;
  const taskId = input.taskId || clean(action?.workOrderId) || `approval-${hiveStableHash16(approvalId)}`;
  const grantExpiry = Number(grant?.expiresAtMs ?? 0);
  const expiresAtMs = grantExpiry > nowMs ? Math.min(grantExpiry, nowMs + DEFAULT_COMMAND_TTL_MS) : nowMs + DEFAULT_COMMAND_TTL_MS;
  const command = makeMobileTaskCommand({
    taskId,
    action: isNegativeApprovalDecision(input.decision) ? "reject" : "approve",
    source: "mobile_native",
    ownerKey: ownerKeyForState(state),
    actorDeviceId: localDevice,
    targetDeviceId: localDevice,
    issuedAtMs: nowMs,
    expiresAtMs,
    approvalId,
    actionKey: clean(action?.actionKey) || undefined,
    decision: input.decision,
    route: input.route,
  });
  const result = await executeMobileTaskCommand(host, command, {
    nowMs,
    inputText: input.inputText ?? null,
    requiresInteractiveInput: input.decision.trim().toLowerCase() === "submit" || Boolean(input.inputText),
  });
  if ((result.status === "applied" || result.status === "already_processed") && result.snapshot) return result.snapshot;
  if (result.status === "error") throw new Error(result.reason || "审批提交结果未确认");
  throw new Error(result.reason || `审批未执行：${result.status}`);
}

export async function resumeMobileTaskCommands(
  host: MobileTaskBridgeHost,
  options: { nowMs?: number } = {},
): Promise<{ scanned: number; retried: number; applied: number; alreadyProcessed: number; expired: number; staleHolder: number; conflicted: number }> {
  const nowMs = options.nowMs ?? Date.now();
  const state = await currentState(host, true);
  const device = mobileTaskDeviceId(state);
  const ownerKey = ownerKeyForState(state);
  let pending: JournalEntry[] = [];
  try {
    pending = readJournal(device, ownerKey).filter((item) => item.status === "pending");
  } catch {
    return { scanned: 0, retried: 0, applied: 0, alreadyProcessed: 0, expired: 0, staleHolder: 0, conflicted: 0 };
  }
  const out = { scanned: pending.length, retried: 0, applied: 0, alreadyProcessed: 0, expired: 0, staleHolder: 0, conflicted: 0 };
  for (const entry of pending) {
    const evaluation = evaluateCommand(state, entry.command, nowMs);
    if (evaluation.verdict === "executable") {
      if (entry.requiresInteractiveInput) {
        const reason = "交互式口令输入不持久化；上次submit结果未确认，恢复时只读回核查，绝不用空输入重放";
        upsertJournal({ ...entry, status: "rejected", reason, updatedAtMs: nowMs });
        continue;
      }
      out.retried += 1;
      const result = await executeMobileTaskCommand(host, entry.command, { nowMs });
      if (result.status === "applied") out.applied += 1;
      else if (result.status === "already_processed") out.alreadyProcessed += 1;
      continue;
    }
    if (evaluation.verdict === "wrong_target") continue;
    const status = evaluation.verdict === "already_processed" ? "already_processed"
      : evaluation.verdict === "expired" ? "expired"
        : evaluation.verdict === "stale_holder" ? "stale_holder"
          : "rejected";
    upsertJournal({ ...entry, status, reason: evaluation.reason, updatedAtMs: nowMs });
    if (status === "already_processed") out.alreadyProcessed += 1;
    if (status === "expired") out.expired += 1;
    if (status === "stale_holder") out.staleHolder += 1;
  }
  try {
    out.conflicted = readJournal(device, ownerKey).filter((item) => item.status === "conflict").length;
  } catch {
    out.conflicted = 0;
  }
  return out;
}

function mobileTaskAckScopeKey(scope: HiveTaskEventScope): string {
  return `${scope.baseToken}:${scope.tableId}`;
}

async function markMobileTaskAckWritten(command: MobileTaskCommand, scope: HiveTaskEventScope, fingerprint: string, ack: MobileTaskAck): Promise<void> {
  let entries: JournalEntry[];
  try {
    entries = readJournal(command.targetDeviceId, scope.ownerKey);
  } catch {
    return;
  }
  const index = entries.findIndex((item) => item.commandId === command.commandId && item.fingerprint === fingerprint);
  if (index < 0) return;
  entries[index] = {
    ...entries[index],
    ackAtMs: ack.atMs,
    ackFingerprint: await ackFingerprint(ack),
    ackScopeKey: mobileTaskAckScopeKey(scope),
  };
  writeJournal(command.targetDeviceId, scope.ownerKey, entries);
}

function sameMobileTaskScope(left: HiveTaskEventScope | null, right: HiveTaskEventScope | null): boolean {
  return !!left && !!right
    && left.baseToken === right.baseToken
    && left.tableId === right.tableId
    && left.ownerKey === right.ownerKey;
}

async function writeMobileTaskAck(host: MobileTaskBridgeHost, scope: HiveTaskEventScope, ack: MobileTaskAck): Promise<void> {
  const fields = await encodeMobileTaskAckRow(ack);
  const raw = await host.invoke("hive_lark_write", {
    baseToken: scope.baseToken,
    tableId: scope.tableId,
    fieldsJson: JSON.stringify(fields),
  });
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (parsed && typeof parsed === "object" && (parsed as { ok?: boolean }).ok === false) {
    throw new Error(`移动任务回执写入被远端拒绝:${canonicalJson(parsed).slice(0, 180)}`);
  }
}

async function assertMobileTaskScopeCurrent(host: MobileTaskBridgeHost, scope: HiveTaskEventScope): Promise<void> {
  const freshState = await currentState(host, true);
  const activeScope = hiveTaskEventScopeForState(freshState as HiveTaskOwnerState);
  if (!sameMobileTaskScope(activeScope, scope)) throw new Error("owner或飞书目标已切换，停止向旧目标写入/核销");
}

async function verifyMobileTaskAckReadback(host: MobileTaskBridgeHost, scope: HiveTaskEventScope, ack: MobileTaskAck): Promise<void> {
  const raw = await host.invoke("hive_lark_list", { baseToken: scope.baseToken, tableId: scope.tableId });
  const decoded = await decodeMobileTaskRows(raw);
  if (decoded.invalidRows) throw new Error("移动任务回执写入后读回含非法行，不得标记核销");
  const fingerprint = await ackFingerprint(ack);
  if (!decoded.acks.some((row) => row.fingerprint === fingerprint)) {
    throw new Error("移动任务回执写入后独立读回缺同一指纹行，不得标记核销");
  }
}

export async function processMobileFeishuTaskCommands(
  host: MobileTaskBridgeHost,
  options: { nowMs?: number; scope?: HiveTaskEventScope } = {},
): Promise<{
  status: "disabled" | "processed" | "invalid_readback";
  scanned: number;
  applied: number;
  alreadyProcessed: number;
  duplicateHeld: number;
  expired: number;
  staleHolder: number;
  conflicted: number;
  skippedOtherTarget: number;
  readbackFailed: number;
  invalidRows: number;
  ackWritten: number;
  ackWriteFailed: number;
}> {
  const nowMs = options.nowMs ?? Date.now();
  const state = await currentState(host);
  const scope = options.scope ?? hiveTaskEventScopeForState(state as HiveTaskOwnerState);
  const out = {
    status: "disabled" as "disabled" | "processed" | "invalid_readback",
    scanned: 0, applied: 0, alreadyProcessed: 0, duplicateHeld: 0, expired: 0,
    staleHolder: 0, conflicted: 0, skippedOtherTarget: 0, readbackFailed: 0,
    invalidRows: 0, ackWritten: 0, ackWriteFailed: 0,
  };
  if (!scope) return out;
  const raw = await host.invoke("hive_lark_list", { baseToken: scope.baseToken, tableId: scope.tableId });
  const decoded = await decodeMobileTaskRows(raw);
  out.invalidRows = decoded.invalidRows;
  if (decoded.invalidRows) {
    out.status = "invalid_readback";
    return out;
  }
  const variants = new Map<string, DecodedCommandRow[]>();
  for (const row of decoded.commands) {
    const list = variants.get(row.command.commandId) ?? [];
    if (!list.some((item) => item.fingerprint === row.fingerprint)) list.push(row);
    variants.set(row.command.commandId, list);
  }
  const commandsByAckKey = new Map<string, MobileTaskCommand>();
  for (const row of decoded.commands) {
    commandsByAckKey.set(`${row.command.commandId}:${row.fingerprint}`, row.command);
  }
  const acked = new Set<string>();
  for (const { ack } of decoded.acks) {
    const key = `${ack.commandId}:${ack.commandFingerprint}`;
    const linked = commandsByAckKey.get(key);
    if (!linked) continue;
    if (ack.taskId === linked.taskId && ack.action === linked.action && ack.targetDeviceId === linked.targetDeviceId) {
      acked.add(key);
    }
  }
  const ordered = [...variants.values()].flat().sort((a, b) => a.command.issuedAtMs - b.command.issuedAtMs || a.command.commandId.localeCompare(b.command.commandId));
  out.scanned = ordered.length;
  const conflictIds = new Set([...variants.entries()]
    .filter(([, rows]) => new Set(rows.map((row) => commandSemanticJson(row.command))).size > 1)
    .map(([id]) => id));
  for (const row of ordered) {
    const command = row.command;
    const ackKey = `${command.commandId}:${row.fingerprint}`;
    if (acked.has(ackKey)) {
      out.alreadyProcessed += 1;
      continue;
    }
    let result: MobileTaskExecuteResult;
    if (conflictIds.has(command.commandId)) {
      const reason = "同一指令号在飞书出现异内容变体，冲突隔离且不执行";
      upsertJournal({ ownerKey: scope.ownerKey, commandId: command.commandId, fingerprint: row.fingerprint, command, status: "conflict", reason, updatedAtMs: nowMs });
      result = { status: "conflict", invoked: false, reason, commandFingerprint: row.fingerprint, ack: terminalAck(command, row.fingerprint, "conflict", reason, nowMs) };
    } else {
      result = await executeMobileTaskCommand(host, command, { nowMs });
    }
    if (result.status === "wrong_target") {
      out.skippedOtherTarget += 1;
      continue;
    }
    if (result.status === "applied") out.applied += 1;
    else if (result.status === "already_processed") out.alreadyProcessed += 1;
    else if (result.status === "duplicate_held") out.duplicateHeld += 1;
    else if (result.status === "expired") out.expired += 1;
    else if (result.status === "stale_holder") out.staleHolder += 1;
    else if (result.status === "conflict") out.conflicted += 1;
    else if (result.status === "readback_failed") out.readbackFailed += 1;

    const terminalOutcome = result.status === "applied" ? "applied"
      : result.status === "already_processed" ? "already_processed"
        : result.status === "expired" ? "expired"
          : result.status === "stale_holder" ? "stale_holder"
            : result.status === "conflict" ? "conflict"
              : result.status === "rejected" ? "rejected"
                : "";
    if (terminalOutcome) {
      const ack = result.ack ?? terminalAck(command, row.fingerprint, terminalOutcome as MobileTaskAck["outcome"], result.reason, nowMs);
      let exactEntry: JournalEntry | undefined;
      try {
        exactEntry = journalEntriesFor(command.targetDeviceId, scope.ownerKey, command.commandId)
          .find((item) => item.fingerprint === row.fingerprint);
      } catch {
        out.ackWriteFailed += 1;
        continue;
      }
      const nextAckFingerprint = await ackFingerprint(ack);
      if (exactEntry?.ackFingerprint !== nextAckFingerprint || exactEntry?.ackScopeKey !== mobileTaskAckScopeKey(scope)) {
        try {
          await assertMobileTaskScopeCurrent(host, scope);
          await writeMobileTaskAck(host, scope, ack);
          await assertMobileTaskScopeCurrent(host, scope);
          await verifyMobileTaskAckReadback(host, scope, ack);
          await markMobileTaskAckWritten(command, scope, row.fingerprint, ack);
          out.ackWritten += 1;
        } catch {
          out.ackWriteFailed += 1;
        }
      }
    }
  }
  out.status = "processed";
  return out;
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function visibleMobileOrders(state: unknown): Record<string, unknown>[] {
  return arrayAt(state, "workOrders")
    .filter((order) => ["pending", "in_progress", "paused"].includes(clean(order.status)))
    .sort((a, b) => Number(b.updatedAtMs ?? 0) - Number(a.updatedAtMs ?? 0))
    .slice(0, 6);
}

export function renderMobileTaskBridgeSection(state: unknown): string {
  const orders = visibleMobileOrders(state);
  const grants = arrayAt(state, "approvalGrants").filter((grant) => clean(grant.status) === "active");
  const lastVerify = storage()?.getItem(LAST_VERIFY_KEY) || "";
  const rows = orders.map((order) => {
    const taskId = clean(order.id);
    const status = clean(order.status);
    const grant = grants
      .filter((item) => clean(item.workOrderId) === taskId)
      .sort((a, b) => Number(b.updatedAtMs ?? 0) - Number(a.updatedAtMs ?? 0))[0];
    const pauseAction = status === "paused" ? "resume" : "pause";
    return `<div class="me-cell mobile-task-row" data-mobile-task-id="${esc(taskId)}">
      <span class="me-cell-main"><span class="me-cell-label">${esc(clean(order.title) || taskId)}</span>
      <span class="me-cell-sub">${esc(status)}${grant ? ` · 授权 ${esc(clean(grant.id))}` : " · 无生效授权"}</span></span>
      <button class="mini-btn" type="button" data-mobile-task-action="${pauseAction}" data-task-id="${esc(taskId)}">${status === "paused" ? "继续" : "暂停"}</button>
      ${grant ? `<button class="mini-btn danger" type="button" data-mobile-task-action="revoke" data-task-id="${esc(taskId)}" data-grant-id="${esc(clean(grant.id))}">撤销授权</button>` : ""}
    </div>`;
  }).join("");
  return `<div class="me-section-title">手机任务审批与交接</div>
  <div class="me-section mobile-task-bridge" data-mobile-task-bridge>
    <div class="me-cell mobile-task-info"><span class="me-cell-main">
      <span class="me-cell-label">任务暂停 / 撤销 / 审批核验</span>
      <span class="me-cell-sub">飞书只作指令传输与回读账本，不能替代 iOS / Android 原生交互、口令输入或本人现场确认。</span>
      ${lastVerify ? `<span class="me-cell-sub">上次核验：${esc(lastVerify)}</span>` : ""}
    </span>
    <button class="mini-btn" type="button" data-mobile-task-verify>独立回读核验</button></div>
    ${rows || `<div class="me-cell"><span class="me-cell-main"><span class="me-cell-sub">当前无进行中/暂停工单；审批仍可在原生聊天卡片中处理。</span></span></div>`}
  </div>`;
}

async function executeNativeControl(host: MobileTaskBridgeHost, action: "pause" | "resume" | "revoke", taskId: string, grantId?: string): Promise<MobileTaskExecuteResult> {
  const state = await currentState(host);
  const device = mobileTaskDeviceId(state);
  const nowMs = Date.now();
  const command = makeMobileTaskCommand({
    taskId,
    action,
    source: "mobile_native",
    ownerKey: ownerKeyForState(state),
    actorDeviceId: device,
    targetDeviceId: device,
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + DEFAULT_COMMAND_TTL_MS,
    grantId,
  });
  return executeMobileTaskCommand(host, command, { nowMs });
}

export async function pollMobileTaskBridge(
  host: MobileTaskBridgeHost,
  options: { force?: boolean; nowMs?: number } = {},
): Promise<{ resumed: Awaited<ReturnType<typeof resumeMobileTaskCommands>>; remote: Awaited<ReturnType<typeof processMobileFeishuTaskCommands>> } | null> {
  const nowMs = options.nowMs ?? Date.now();
  if (!options.force && nowMs - lastAutoPollAt < AUTO_POLL_IDLE_MS) return null;
  if (autoPollInFlight) return autoPollInFlight;
  lastAutoPollAt = nowMs;
  const promise = (async () => {
    const resumed = await resumeMobileTaskCommands(host, { nowMs });
    const remote = await processMobileFeishuTaskCommands(host, { nowMs });
    return { resumed, remote };
  })();
  autoPollInFlight = promise;
  try {
    return await promise;
  } finally {
    if (autoPollInFlight === promise) autoPollInFlight = null;
  }
}

function summarizeVerify(resume: Awaited<ReturnType<typeof resumeMobileTaskCommands>>, remote: Awaited<ReturnType<typeof processMobileFeishuTaskCommands>>): string {
  return `恢复${resume.applied + resume.alreadyProcessed}/${resume.scanned} · 飞书执行${remote.applied} · 已核销${remote.alreadyProcessed} · 过期${remote.expired} · 持单冲突${remote.staleHolder + remote.conflicted} · 回读失败${remote.readbackFailed + remote.invalidRows}`;
}

export function bindMobileTaskBridge(root: HTMLElement, ctx: MobileTaskBridgeHost): void {
  root.querySelectorAll<HTMLButtonElement>("[data-mobile-task-action]").forEach((btn) => {
    btn.onclick = async () => {
      if (btn.disabled) return;
      const action = (btn.dataset.mobileTaskAction || "") as "pause" | "resume" | "revoke";
      const taskId = btn.dataset.taskId || "";
      const grantId = btn.dataset.grantId || undefined;
      if (!["pause", "resume", "revoke"].includes(action) || !taskId) return;
      btn.disabled = true;
      try {
        const result = await executeNativeControl(ctx, action, taskId, grantId);
        ctx.notice?.(result.status === "applied" ? "已执行并经独立读回核验" : result.reason);
      } finally {
        btn.disabled = false;
        ctx.rerender?.();
      }
    };
  });
  root.querySelectorAll<HTMLButtonElement>("[data-mobile-task-verify]").forEach((btn) => {
    btn.onclick = async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        const polled = await pollMobileTaskBridge(ctx, { force: true });
        if (!polled) throw new Error("核验轮询未启动");
        const summary = summarizeVerify(polled.resumed, polled.remote);
        try { storage()?.setItem(LAST_VERIFY_KEY, summary); } catch { /* best-effort */ }
        ctx.notice?.(`手机任务核验：${summary}`);
      } catch (error) {
        ctx.notice?.(`手机任务核验失败，未确认事项不得当作完成：${String((error as Error)?.message ?? error).slice(0, 180)}`);
      } finally {
        btn.disabled = false;
        ctx.rerender?.();
      }
    };
  });
  void pollMobileTaskBridge(ctx).catch(() => {
    // 自动轮询失败必须留待显式核验入口报告，不在后台伪装成功。
  });
}

export function resetMobileTaskBridgeForTest(): void {
  lastAutoPollAt = 0;
}
