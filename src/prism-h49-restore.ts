// H49-C 0413C：飞书正式记录（工单/执行/复核事件）到 h49-team-v1 重建快照的最小转换。
// 只读参考 D 侧 ExecutionEventInput/KnowledgeInput 形状；缺字段只标缺口，不猜值。
import { decideH49Commander } from "./prism-h49-team";
import type {
  H49Capability,
  H49CommanderDecision,
  H49IdentityBinding,
  H49QuotaErrorClass,
  H49QuotaRecord,
  H49QuotaState,
  H49ReviewAssignmentRecord,
  H49RouteDecision,
  H49Scope,
  H49SeatAuthorization,
  H49SeatId,
  H49SeatProfile,
  H49TaskEvidence,
  H49TaskProgress,
  H49TaskStage,
  H49TeamSnapshot,
} from "./prism-h49-team";

export type H49FormalRecordType = "seat-state" | "quota-observation" | "work-order" | "execution-event" | "review-event" | "commander-state" | "knowledge";
export interface H49FormalRecordBase {
  recordType: H49FormalRecordType;
  recordId: string;
  revision?: number;
  page?: number | string;
  updatedAt?: number;
}
export interface H49FormalSeatStateRecord extends H49FormalRecordBase {
  recordType: "seat-state";
  seat?: unknown;
  status?: unknown;
  role?: unknown;
  capabilities?: unknown;
  identity?: unknown;
  authorizations?: unknown;
}
export interface H49FormalQuotaRecord extends H49FormalRecordBase {
  recordType: "quota-observation";
  seat?: unknown;
  capability?: unknown;
  observedAt?: unknown;
  remainingPercent?: unknown;
  state?: unknown;
  errorClass?: unknown;
  retryAfterMs?: unknown;
  evidenceRef?: unknown;
}
export interface H49FormalWorkOrderRecord extends H49FormalRecordBase {
  recordType: "work-order";
  taskId?: unknown;
  capability?: unknown;
  seat?: unknown;
  requiredSeat?: unknown;
  scope?: unknown;
  generation?: unknown;
  checkpointKey?: unknown;
  authorizationId?: unknown;
  authorizationVersion?: unknown;
  identitySubjectId?: unknown;
  allowFallback?: unknown;
  fallbackSeats?: unknown;
  knowledgeRefs?: unknown;
  status?: unknown;
}
export interface H49FormalExecutionEvent {
  eventId?: unknown;
  task?: unknown;
  kind?: unknown;
  occurredAt?: unknown;
  actor?: unknown;
  scope?: unknown;
  payload?: unknown;
  sourceRefs?: unknown;
  expectedRevision?: unknown;
  relations?: unknown;
}
export interface H49FormalExecutionEventRecord extends H49FormalRecordBase {
  recordType: "execution-event";
  event?: H49FormalExecutionEvent;
}
export interface H49FormalReviewEvent {
  reviewId?: unknown;
  taskId?: unknown;
  executorSeat?: unknown;
  reviewerSeat?: unknown;
  reviewerSubjectId?: unknown;
  generation?: unknown;
  checkpointKey?: unknown;
  status?: unknown;
  assignedAt?: unknown;
  occurredAt?: unknown;
  key?: unknown;
  independent?: unknown;
  reason?: unknown;
  checks?: unknown;
  note?: unknown;
}
export interface H49FormalReviewEventRecord extends H49FormalRecordBase {
  recordType: "review-event";
  review?: H49FormalReviewEvent;
}
export interface H49FormalCommanderRecord extends H49FormalRecordBase {
  recordType: "commander-state";
  linlan?: unknown;
  m06?: unknown;
  term?: unknown;
}
export interface H49FormalKnowledgeRecord extends H49FormalRecordBase {
  recordType: "knowledge";
  knowledgeId?: unknown;
  status?: unknown;
  review?: unknown;
  permission?: unknown;
  applicability?: unknown;
  sourceRefs?: unknown;
  task?: unknown;
  currentVersion?: unknown;
}
export type H49FormalRecord =
  | H49FormalSeatStateRecord
  | H49FormalQuotaRecord
  | H49FormalWorkOrderRecord
  | H49FormalExecutionEventRecord
  | H49FormalReviewEventRecord
  | H49FormalCommanderRecord
  | H49FormalKnowledgeRecord;
export interface H49FormalRecordPage {
  pageToken?: string;
  nextPageToken?: string;
  records: H49FormalRecord[];
}
export interface H49FormalRestoreGap {
  code: string;
  message: string;
  severity: "missing" | "reject" | "suspend";
  recordId?: string;
  taskId?: string;
  seat?: string;
}
export interface H49FormalRestoreResult {
  snapshot: H49TeamSnapshot;
  gaps: H49FormalRestoreGap[];
  suspendedTaskIds: string[];
  stats: {pages: number; records: number; duplicates: number; conflicts: number};
}

const SEAT_IDS: H49SeatId[] = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "Dot", "Grok"];
const NEW_SEATS = new Set<H49SeatId>(["07", "08", "09"]);
const CAPABILITY_SET = new Set<string>(["text-inference", "image", "video", "cloud-computer", "browser", "tool", "login", "feishu-readwrite"]);
const QUOTA_STATES = new Set<string>(["ok", "priority-own", "compressed", "critical", "handoff", "exhausted", "unknown", "rate-limit", "service-unavailable", "timeout", "identity", "permission"]);
const QUOTA_ERROR_CLASSES = new Set<string>(["none", "identity", "permission", "rate-limit", "quota-exhausted", "service-unavailable", "timeout", "unknown"]);
const SEAT_STATUSES = new Set<string>(["active", "pending-binding", "unavailable"]);
const AUTH_STATUSES = new Set<string>(["active", "revoked", "expired"]);
const VERIFIERS = new Set<string>(["lark-user", "lark-bot", "desktop-local", "test-fixture"]);
const TERMINAL_STAGES = new Set<H49TaskStage>(["completed", "failed"]);

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const cleanId = (value: unknown) => typeof value === "string" ? value.trim() : "";
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const uniqueStrings = (values: unknown): string[] => [...new Set((Array.isArray(values) ? values : []).map(cleanId).filter(Boolean))];
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
function eventWithoutExpectedRevision(value: unknown) {
  const copy = record(value) ? {...value} : {};
  delete copy.expectedRevision;
  return stableStringify(copy);
}
const knowledgeRefKey = (taskId: string, knowledgeId: string) => `${taskId}|${knowledgeId}`;
function canonicalScope(value: unknown): H49Scope | undefined {
  if (!record(value)) return undefined;
  const scope: H49Scope = {};
  for (const key of ["projectIds", "storeIds", "channels", "entities", "platforms"] as const) {
    const items = uniqueStrings(value[key]);
    if (items.length) scope[key] = items;
  }
  return Object.keys(scope).length ? scope : undefined;
}
function validSeat(value: unknown): value is H49SeatId {
  return typeof value === "string" && (SEAT_IDS as string[]).includes(value);
}
function validCapability(value: unknown): value is H49Capability {
  return typeof value === "string" && CAPABILITY_SET.has(value);
}
function validQuotaState(value: unknown): value is H49QuotaState {
  return typeof value === "string" && QUOTA_STATES.has(value);
}
function validQuotaErrorClass(value: unknown): value is H49QuotaErrorClass {
  return typeof value === "string" && QUOTA_ERROR_CLASSES.has(value);
}
function timeOf(item: H49FormalRecord): number {
  const direct = (item as {observedAt?: unknown}).observedAt;
  if (finite(direct)) return direct;
  if (finite(item.updatedAt)) return item.updatedAt;
  const event = (item as H49FormalExecutionEventRecord).event;
  if (event && finite(event.occurredAt)) return event.occurredAt;
  const review = (item as H49FormalReviewEventRecord).review;
  if (review) {
    const at = review.assignedAt ?? review.occurredAt;
    if (finite(at)) return at as number;
  }
  return 0;
}
function betterVersion(candidate: H49FormalRecord, current: H49FormalRecord) {
  const candRev = finite(candidate.revision) ? candidate.revision : 0;
  const curRev = finite(current.revision) ? current.revision : 0;
  if (candRev !== curRev) return candRev > curRev;
  return timeOf(candidate) > timeOf(current);
}
function collapseByRecordId(items: H49FormalRecord[], gaps: H49FormalRestoreGap[], conflicts: {count: number}) {
  const groups = new Map<string, H49FormalRecord[]>();
  for (const item of items) {
    const key = `${item.recordType}|${cleanId(item.recordId)}`;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  const selected: H49FormalRecord[] = [];
  let duplicates = 0;
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => {
      const rev = (finite(b.revision) ? b.revision : 0) - (finite(a.revision) ? a.revision : 0);
      if (rev) return rev;
      return timeOf(b) - timeOf(a);
    });
    const best = sorted[0];
    const sameTop = sorted.filter((item) => (finite(item.revision) ? item.revision : 0) === (finite(best.revision) ? best.revision : 0) && timeOf(item) === timeOf(best));
    if (sameTop.length > 1 && new Set(sameTop.map(stableStringify)).size > 1) {
      conflicts.count += 1;
      gaps.push({code: "record-conflict", message: "同一飞书记录号存在同版本不同内容，已拒绝猜值", severity: "reject", recordId: cleanId(best.recordId)});
      continue;
    }
    duplicates += list.filter((item) => stableStringify(item) === stableStringify(best)).length - 1;
    selected.push(best);
  }
  return {items: selected, duplicates};
}
function latestBy<T>(items: T[], time: (item: T) => number, id: (item: T) => string) {
  const map = new Map<string, T>();
  for (const item of items) {
    const key = id(item);
    const current = map.get(key);
    if (!current || time(item) > time(current)) map.set(key, item);
  }
  return [...map.values()];
}
function conservativeSeat(seat: H49SeatId): H49SeatProfile {
  return {seat, role: seat, status: NEW_SEATS.has(seat) ? "pending-binding" : "unavailable", capabilities: [], authorizations: [], source: "default"};
}
function parseIdentity(value: unknown, now: number, gaps: H49FormalRestoreGap[], seat: H49SeatId): H49IdentityBinding | undefined {
  if (value == null) return undefined;
  if (!record(value)) {
    gaps.push({code: "identity-invalid", message: "席位身份不是对象，未恢复", severity: "missing", seat});
    return undefined;
  }
  if (value.verified === false) {
    gaps.push({code: "identity-unqualified", message: "席位身份未通过验证，不恢复授权", severity: "reject", seat});
    return undefined;
  }
  const subjectId = cleanId(value.subjectId);
  const accountAlias = cleanId(value.accountAlias);
  const verifier = cleanId(value.verifier);
  if (!subjectId || !accountAlias || !VERIFIERS.has(verifier) || !finite(value.verifiedAt)) {
    gaps.push({code: "identity-invalid", message: "席位身份缺主体、别名、验证器或验证时间", severity: "missing", seat});
    return undefined;
  }
  let expiresAt: number | undefined;
  if (value.expiresAt === undefined || value.expiresAt === null || value.expiresAt === "unlimited") expiresAt = undefined;
  else if (finite(value.expiresAt)) expiresAt = value.expiresAt;
  else {
    gaps.push({code: "identity-invalid-expiry", message: "席位身份 expiresAt 非法格式，不按不限期恢复", severity: "reject", seat});
    return undefined;
  }
  if (expiresAt != null && expiresAt <= now) {
    gaps.push({code: "identity-expired", message: "席位身份已过期，仍记录事实但调度器不得使用", severity: "missing", seat});
  }
  return {subjectId, accountAlias, verifier: verifier as H49IdentityBinding["verifier"], verifiedAt: value.verifiedAt, expiresAt};
}
const SCOPE_KEYS = new Set(["projectIds", "storeIds", "channels", "entities", "platforms"]);
const EXPLICIT_UNLIMITED = new Set<unknown>([null, "unlimited", "none", "permanent"]);
function parseScopeField(value: unknown): {kind: "missing" | "invalid" | "empty" | "known" | "partial" | "unrecognized"; scope?: H49Scope} {
  if (value === undefined || value === null) return {kind: "missing"};
  if (!record(value)) return {kind: "invalid"};
  const keys = Object.keys(value);
  const scope = canonicalScope(value);
  if (scope) return {kind: keys.some((key) => !SCOPE_KEYS.has(key)) ? "partial" : "known", scope};
  if (keys.length === 0) return {kind: "empty", scope: {}};
  return {kind: "unrecognized", scope: {}};
}
function parseAuthorizationValidity(value: unknown): {ok: true; validUntilMs?: number} | {ok: false; reason: "missing" | "invalid"} {
  if (value === undefined) return {ok: false, reason: "missing"};
  if (EXPLICIT_UNLIMITED.has(value)) return {ok: true};
  if (finite(value)) return {ok: true, validUntilMs: value};
  return {ok: false, reason: "invalid"};
}
function parseAuthorizations(value: unknown, seat: H49SeatId, gaps: H49FormalRestoreGap[], authOwner: Map<string, H49SeatId>) {
  const list = Array.isArray(value) ? value : [];
  const result: H49SeatAuthorization[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    if (!record(raw)) {
      gaps.push({code: "authorization-invalid", message: "授权记录不是对象，未恢复", severity: "missing", seat});
      continue;
    }
    const authorizationId = cleanId(raw.authorizationId);
    if (!authorizationId) {
      gaps.push({code: "authorization-missing-id", message: "授权缺编号，未恢复", severity: "missing", seat});
      continue;
    }
    const authSeat = raw.seat == null ? seat : raw.seat;
    if (!validSeat(authSeat) || authSeat !== seat) {
      gaps.push({code: "authorization-seat-mismatch", message: `授权 ${authorizationId} 席位不符`, severity: "reject", seat, recordId: authorizationId});
      continue;
    }
    const status = cleanId(raw.status);
    if (!AUTH_STATUSES.has(status)) {
      gaps.push({code: "authorization-missing-status", message: `授权 ${authorizationId} 缺合法状态`, severity: "missing", seat, recordId: authorizationId});
      continue;
    }
    const scopeField = parseScopeField(raw.scope);
    if (scopeField.kind === "missing" || scopeField.kind === "invalid" || scopeField.kind === "unrecognized") {
      gaps.push({code: `authorization-scope-${scopeField.kind}`, message: `授权 ${authorizationId} 范围缺失/非法/仅含未知维度，不恢复`, severity: "suspend", seat, recordId: authorizationId});
      continue;
    }
    if (scopeField.kind === "partial") gaps.push({code: "authorization-scope-unknown-dimensions", message: `授权 ${authorizationId} 范围含未知维度，已忽略未知维度`, severity: "missing", seat, recordId: authorizationId});
    const validity = parseAuthorizationValidity(raw.validUntilMs);
    if (!validity.ok) {
      gaps.push({code: validity.reason === "missing" ? "authorization-missing-validity" : "authorization-invalid-validity", message: `授权 ${authorizationId} ${validity.reason === "missing" ? "缺期限字段" : "期限格式非法"}，不按不限期恢复`, severity: "suspend", seat, recordId: authorizationId});
      continue;
    }
    const capabilities = uniqueStrings(raw.capabilities).filter((item): item is H49Capability => {
      if (validCapability(item)) return true;
      gaps.push({code: "authorization-capability-invalid", message: `授权 ${authorizationId} 含非法能力 ${item}`, severity: "missing", seat, recordId: authorizationId});
      return false;
    });
    const owner = authOwner.get(authorizationId);
    if (owner && owner !== seat) {
      gaps.push({code: "authorization-id-reused", message: `授权编号 ${authorizationId} 已被 ${owner} 使用，不恢复`, severity: "reject", seat, recordId: authorizationId});
      continue;
    }
    if (seen.has(authorizationId)) {
      gaps.push({code: "authorization-id-duplicate", message: `席位 ${seat} 授权编号重复`, severity: "reject", seat, recordId: authorizationId});
      continue;
    }
    seen.add(authorizationId);
    authOwner.set(authorizationId, seat);
    result.push({
      authorizationId,
      authorizationVersion: cleanId(raw.authorizationVersion) || undefined,
      seat,
      capabilities,
      scope: scopeField.scope ?? {},
      validUntilMs: validity.validUntilMs,
      status: status as H49SeatAuthorization["status"],
    });
  }
  return result;
}
function taskFingerprint(task: {capability: H49Capability; requiredSeat?: H49SeatId; allowFallback?: boolean; fallbackSeats?: H49SeatId[]; scope?: H49Scope}) {
  return JSON.stringify({
    capability: task.capability,
    requiredSeat: task.requiredSeat ?? null,
    allowFallback: task.allowFallback === true,
    fallbackSeats: [...new Set(task.fallbackSeats ?? [])],
    scope: task.scope ?? null,
  });
}
const PROGRESS_EVENT_KINDS = new Set(["claim", "dispatch", "delivery", "result", "failure"]);
function stageForEvent(event: H49FormalExecutionEvent): H49TaskStage | undefined {
  const kind = cleanId(event.kind);
  if (!PROGRESS_EVENT_KINDS.has(kind)) return undefined;
  const payload = record(event.payload) ? event.payload : {};
  if (kind === "claim") return "claimed";
  if (kind === "dispatch") return "executing";
  if (kind === "delivery") return "submitted";
  if (kind === "result") return payload.resultType === "artifact-readback" || cleanId(payload.action) === "readback" ? "readback" : "completed";
  return "failed";
}
function eventSourceRefsOk(event: H49FormalExecutionEvent) {
  const refs = event.sourceRefs;
  return Array.isArray(refs) && refs.length > 0 && refs.every((ref) => record(ref) && cleanId(ref.type) && cleanId(ref.id));
}
function sourceRefsBusinessTimeOk(refs: unknown) {
  return Array.isArray(refs) && refs.some((ref) => record(ref) && finite(ref.businessTime));
}
function payloadHasEvidence(payload: Record<string, unknown>) {
  return ["evidenceRef", "artifactRef", "readbackText", "receiptText", "verdict", "outcome", "note", "resultType", "reason", "summary"].some((key) => cleanId(payload[key]));
}
function canonicalKnowledgeIds(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : value == null ? [] : [value];
  return [...new Set(raw.map((item) => cleanId(item) || (record(item) ? cleanId(item.knowledgeId) : "")).filter(Boolean))];
}
function eventRelations(event: H49FormalExecutionEvent) {
  return record(event.relations) ? event.relations : {};
}
function eventKnowledgeIds(event: H49FormalExecutionEvent) {
  return canonicalKnowledgeIds(eventRelations(event).knowledgeIds);
}
function eventResultRef(event: H49FormalExecutionEvent) {
  return cleanId(eventRelations(event).resultRef);
}
function eventNextTaskId(event: H49FormalExecutionEvent) {
  return cleanId(eventRelations(event).nextTaskId);
}
function knowledgeResultRefParts(ref: string) {
  const match = /^knowledge\|([^|]+)\|v(\d+)$/.exec(ref);
  return match ? {knowledgeId: match[1], version: Number(match[2])} : undefined;
}
function baseExecutionEventBlock(event: H49FormalExecutionEvent, nowMs: number): string | null {
  const payload = eventPayload(event);
  const status = cleanId(payload.status) || cleanId(payload.outboxStatus);
  if (status === "queued" || status === "pending" || status === "enqueued") return "only-enqueued";
  if (payload.echo === true || payload.echoOnly === true) return "echo-only";
  const occurred = event.occurredAt;
  if (finite(occurred) && occurred > nowMs + 5 * 60 * 1000) return "future-event";
  const actor = record(event.actor) ? event.actor : {};
  const identity = record(actor.identity) ? actor.identity : {};
  if (identity.verified !== true) return "actor-unverified";
  if (!VERIFIERS.has(cleanId(identity.verifier))) return "actor-verifier-invalid";
  if (!finite(identity.verifiedAt)) return "actor-unverified-at";
  const expiresAt = identity.expiresAt;
  if (finite(expiresAt) && finite(occurred) && expiresAt <= occurred) return "actor-expired-at-event";
  if (!eventSourceRefsOk(event)) return "missing-source";
  if (!payloadHasEvidence(payload)) return "missing-evidence";
  return null;
}
function chainEventBlock(event: H49FormalExecutionEvent, nowMs: number): string | null {
  const base = baseExecutionEventBlock(event, nowMs);
  if (base) return base;
  const kind = cleanId(event.kind);
  if ((kind === "retrospective" || kind === "next-action") && !sourceRefsBusinessTimeOk(event.sourceRefs)) return "missing-source-business-time";
  if (kind === "retrospective" && (!eventKnowledgeIds(event).length || !eventResultRef(event))) return "retrospective-missing-link";
  if (kind === "next-action" && (!eventNextTaskId(event) || !eventKnowledgeIds(event).length || !eventResultRef(event))) return "next-action-missing-link";
  return null;
}
function executionEventBlock(event: H49FormalExecutionEvent, stage: H49TaskStage, nowMs: number): string | null {
  const base = baseExecutionEventBlock(event, nowMs);
  if (base) return base;
  const payload = eventPayload(event);
  if ((stage === "submitted" || stage === "readback" || stage === "completed") && !cleanId(payload.artifactRef)) return "missing-original";
  if (stage === "readback" && !cleanId(payload.readbackText) && !cleanId(payload.evidenceRef)) return "missing-readback";
  if (stage === "completed" && !cleanId(payload.readbackText) && !cleanId(payload.evidenceRef) && !cleanId(payload.outcome) && !cleanId(payload.verdict)) return "missing-completion-evidence";
  return null;
}
function eventTask(event: H49FormalExecutionEvent) {
  return record(event.task) ? event.task : {};
}
function eventPayload(event: H49FormalExecutionEvent) {
  return record(event.payload) ? event.payload : {};
}

export function buildH49TeamSnapshotFromFormalRecords(input: {pages?: H49FormalRecordPage[]; records?: H49FormalRecord[]; now?: () => number; simulatedOnly?: boolean} = {}): H49FormalRestoreResult {
  const now = input.now ?? (() => Date.now());
  const nowMs = now();
  const gaps: H49FormalRestoreGap[] = [];
  const suspended = new Set<string>();
  const conflicts = {count: 0};
  const pages = input.pages ?? [];
  const flat = [...(input.records ?? []), ...pages.flatMap((page) => page.records ?? [])];
  const byType = new Map<H49FormalRecordType, H49FormalRecord[]>();
  for (const item of flat) {
    if (!item || typeof item.recordType !== "string" || !cleanId(item.recordId)) {
      gaps.push({code: "record-invalid", message: "正式记录缺类型或记录号，未恢复", severity: "reject"});
      continue;
    }
    const list = byType.get(item.recordType) ?? [];
    list.push(item);
    byType.set(item.recordType, list);
  }
  const collapsed = new Map<H49FormalRecordType, H49FormalRecord[]>();
  let duplicates = 0;
  for (const [type, items] of byType) {
    const result = collapseByRecordId(items, gaps, conflicts);
    collapsed.set(type, result.items);
    duplicates += result.duplicates;
  }

  const authOwner = new Map<string, H49SeatId>();
  const seatRecords = new Map<H49SeatId, H49FormalSeatStateRecord>();
  for (const item of collapsed.get("seat-state") ?? []) {
    const rec = item as H49FormalSeatStateRecord;
    if (!validSeat(rec.seat)) {
      gaps.push({code: "seat-state-invalid-seat", message: "席位状态记录席位非法", severity: "reject", recordId: cleanId(rec.recordId)});
      continue;
    }
    const current = seatRecords.get(rec.seat);
    if (current && betterVersion(rec, current)) seatRecords.set(rec.seat, rec);
    else if (!current) seatRecords.set(rec.seat, rec);
    else gaps.push({code: "seat-state-superseded", message: `席位 ${rec.seat} 存在更新正式记录，旧记录不恢复`, severity: "missing", seat: rec.seat, recordId: cleanId(rec.recordId)});
  }
  const seats: H49SeatProfile[] = SEAT_IDS.map((seat) => {
    const rec = seatRecords.get(seat);
    if (!rec) return conservativeSeat(seat);
    const statusRaw = cleanId(rec.status);
    let status = SEAT_STATUSES.has(statusRaw) ? statusRaw as H49SeatProfile["status"] : "unavailable";
    if (!SEAT_STATUSES.has(statusRaw)) gaps.push({code: "seat-state-missing-status", message: `席位 ${seat} 状态缺失或非法，按不可用处理`, severity: "missing", seat, recordId: cleanId(rec.recordId)});
    const identity = parseIdentity(rec.identity, nowMs, gaps, seat);
    if (status === "active" && !identity?.subjectId) {
      status = "unavailable";
      gaps.push({code: "identity-missing", message: `席位 ${seat} 声明 active 但无合格身份，降级为不可用`, severity: "reject", seat, recordId: cleanId(rec.recordId)});
    }
    const capabilities = uniqueStrings(rec.capabilities).filter((item): item is H49Capability => {
      if (validCapability(item)) return true;
      gaps.push({code: "seat-capability-invalid", message: `席位 ${seat} 含非法能力 ${item}`, severity: "missing", seat, recordId: cleanId(rec.recordId)});
      return false;
    });
    const role = cleanId(rec.role);
    if (!role) gaps.push({code: "seat-role-missing", message: `席位 ${seat} 缺岗位角色，使用席位号占位`, severity: "missing", seat, recordId: cleanId(rec.recordId)});
    return {
      seat,
      role: role || seat,
      status,
      capabilities,
      identity,
      authorizations: parseAuthorizations(rec.authorizations, seat, gaps, authOwner),
      boundAtMs: status === "active" && finite(rec.updatedAt) ? rec.updatedAt : undefined,
      source: "bound",
    };
  });
  const missingSeatStates = SEAT_IDS.filter((seat) => !seatRecords.has(seat));
  if (missingSeatStates.length) {
    gaps.push({code: "seat-state-missing", message: `缺席位状态正式记录，未恢复默认权限：${missingSeatStates.join(",")}`, severity: "missing"});
  }

  const quotaRecords = latestBy(
    (collapsed.get("quota-observation") ?? []) as H49FormalQuotaRecord[],
    (item) => (finite(item.observedAt) ? item.observedAt as number : timeOf(item)),
    (item) => `${cleanId(item.seat)}|${cleanId(item.capability)}`,
  );
  const quotas: H49QuotaRecord[] = [];
  for (const item of quotaRecords) {
    if (!validSeat(item.seat) || !validCapability(item.capability)) {
      gaps.push({code: "quota-invalid-target", message: "额度观察席位或能力非法", severity: "reject", recordId: cleanId(item.recordId)});
      continue;
    }
    const observedAt = finite(item.observedAt) ? item.observedAt : finite(item.updatedAt) ? item.updatedAt : nowMs;
    if (!finite(item.observedAt) && !finite(item.updatedAt)) gaps.push({code: "quota-missing-time", message: `额度观察 ${item.seat}/${item.capability} 缺时间，使用转换时间`, severity: "missing", seat: item.seat, recordId: cleanId(item.recordId)});
    const state = validQuotaState(item.state) ? item.state : undefined;
    if (item.state != null && !state) gaps.push({code: "quota-state-invalid", message: `额度状态 ${String(item.state)} 非法，按余量/错误类推导`, severity: "missing", seat: item.seat, recordId: cleanId(item.recordId)});
    const errorClass = validQuotaErrorClass(item.errorClass) ? item.errorClass : undefined;
    if (item.errorClass != null && !errorClass) gaps.push({code: "quota-error-class-invalid", message: `额度错误类 ${String(item.errorClass)} 非法，忽略`, severity: "missing", seat: item.seat, recordId: cleanId(item.recordId)});
    quotas.push({
      seat: item.seat,
      capability: item.capability,
      observedAt,
      remainingPercent: finite(item.remainingPercent) || item.remainingPercent === null ? item.remainingPercent as number | null : undefined,
      state,
      errorClass,
      retryAfterMs: finite(item.retryAfterMs) ? item.retryAfterMs : undefined,
      evidenceRef: cleanId(item.evidenceRef) || undefined,
    });
  }

  const workItems = (collapsed.get("work-order") ?? []) as H49FormalWorkOrderRecord[];
  const workByTask = new Map<string, H49FormalWorkOrderRecord[]>();
  for (const item of workItems) {
    const taskId = cleanId(item.taskId);
    if (!taskId || !validCapability(item.capability)) {
      gaps.push({code: "work-order-invalid", message: "工单缺任务号或合法能力，未恢复", severity: "reject", recordId: cleanId(item.recordId)});
      continue;
    }
    const generation = finite(item.generation) ? item.generation : NaN;
    const checkpointKey = cleanId(item.checkpointKey);
    if (!Number.isInteger(generation) || generation <= 0) gaps.push({code: "work-order-missing-generation", message: `工单 ${taskId} 缺合法代次，不猜值`, severity: "missing", taskId, recordId: cleanId(item.recordId)});
    if (!checkpointKey) gaps.push({code: "work-order-missing-checkpoint", message: `工单 ${taskId} 缺检查点，不猜值`, severity: "missing", taskId, recordId: cleanId(item.recordId)});
    if (!Number.isInteger(generation) || generation <= 0 || !checkpointKey) continue;
    const list = workByTask.get(taskId) ?? [];
    list.push(item);
    workByTask.set(taskId, list);
  }
  const workOrders = new Map<string, H49FormalWorkOrderRecord>();
  for (const [taskId, list] of workByTask) {
    const sorted = [...list].sort((a, b) => {
      const gen = (finite(b.generation) ? b.generation : 0) - (finite(a.generation) ? a.generation : 0);
      if (gen) return gen;
      return timeOf(b) - timeOf(a);
    });
    const current = sorted[0];
    const sameGenConflict = sorted.slice(1).some((item) => finite(item.generation) && item.generation === current.generation && stableStringify(item) !== stableStringify(current));
    if (sameGenConflict) {
      conflicts.count += 1;
      suspended.add(taskId);
      gaps.push({code: "conflicting-work-order", message: `工单 ${taskId} 同代次正式记录内容冲突，先挂起`, severity: "suspend", taskId});
      continue;
    }
    for (const item of sorted.slice(1)) gaps.push({code: "work-order-superseded", message: `工单 ${taskId} 存在更新代次/记录，旧工单不恢复`, severity: "missing", taskId, recordId: cleanId(item.recordId)});
    workOrders.set(taskId, current);
  }

  const knowledgeById = new Map<string, {knowledgeId: string; status: string; reviewState: string; permission?: Record<string, unknown>; applicability?: Record<string, unknown>; sourceRefs: unknown; taskId: string; currentVersion?: number; record: H49FormalKnowledgeRecord}>();
  for (const item of collapsed.get("knowledge") ?? []) {
    const rec = item as H49FormalKnowledgeRecord;
    const knowledgeId = cleanId(rec.knowledgeId);
    if (!knowledgeId) {
      gaps.push({code: "knowledge-missing-id", message: "知识正式记录缺 knowledgeId，不复用", severity: "missing", recordId: cleanId(rec.recordId)});
      continue;
    }
    const review = record(rec.review) ? rec.review : {};
    const task = record(rec.task) ? rec.task : {};
    const entry = {
      knowledgeId,
      status: cleanId(rec.status) || "missing",
      reviewState: cleanId(review.state),
      permission: record(rec.permission) ? rec.permission : undefined,
      applicability: record(rec.applicability) ? rec.applicability : undefined,
      sourceRefs: rec.sourceRefs,
      taskId: cleanId(task.taskId),
      currentVersion: typeof rec.currentVersion === "number" && Number.isFinite(rec.currentVersion) ? rec.currentVersion : undefined,
      record: rec,
    };
    const existing = knowledgeById.get(knowledgeId);
    if (existing) {
      if (betterVersion(rec, existing.record)) knowledgeById.set(knowledgeId, entry);
      else if ((finite(rec.revision) ? rec.revision : 0) === (finite(existing.record.revision) ? existing.record.revision : 0) && timeOf(rec) === timeOf(existing.record) && stableStringify(rec) !== stableStringify(existing.record)) {
        conflicts.count += 1;
        knowledgeById.delete(knowledgeId);
        gaps.push({code: "knowledge-conflict", message: `知识 ${knowledgeId} 同版本不同内容，已拒绝猜值`, severity: "reject", recordId: cleanId(rec.recordId)});
      }
      continue;
    }
    knowledgeById.set(knowledgeId, entry);
  }
  function permissionOverlaps(values: unknown, needed: string[] | undefined) {
    const allowed = uniqueStrings(values);
    if (!allowed.length) return true;
    const target = needed ?? [];
    return target.length > 0 && allowed.some((item) => target.includes(item));
  }
  function knowledgeReusable(entry: {status: string; reviewState: string; permission?: Record<string, unknown>; applicability?: Record<string, unknown>; sourceRefs: unknown} | undefined, work: H49FormalWorkOrderRecord): {ok: boolean; reason?: string} {
    if (!entry || entry.status !== "active") return {ok: false, reason: "knowledge-not-active"};
    if (entry.reviewState !== "verified") return {ok: false, reason: "knowledge-review-not-verified"};
    if (!entry.permission) return {ok: false, reason: "knowledge-permission-missing"};
    if (!sourceRefsBusinessTimeOk(entry.sourceRefs)) return {ok: false, reason: "knowledge-source-business-time"};
    const applicability = entry.applicability ?? {};
    const validFrom = applicability.validFrom;
    const validUntil = applicability.validUntil;
    if ((finite(validFrom) && validFrom > nowMs) || (finite(validUntil) && validUntil <= nowMs)) return {ok: false, reason: "knowledge-applicability-expired"};
    const scope = canonicalScope(work.scope);
    const seat = validSeat(work.seat) ? work.seat : validSeat(work.requiredSeat) ? work.requiredSeat : undefined;
    const permission = entry.permission;
    if (!permissionOverlaps(permission.projects, scope?.projectIds)) return {ok: false, reason: "knowledge-permission-project"};
    if (!permissionOverlaps(permission.stores, scope?.storeIds)) return {ok: false, reason: "knowledge-permission-store"};
    if (!permissionOverlaps(permission.channels, scope?.channels)) return {ok: false, reason: "knowledge-permission-channel"};
    const allowedSeats = uniqueStrings(permission.seats);
    if (allowedSeats.length && (!seat || !allowedSeats.includes(seat))) return {ok: false, reason: "knowledge-permission-seat"};
    return {ok: true};
  }

  const execCollapsed = collapseByRecordId((collapsed.get("execution-event") ?? []), gaps, conflicts);
  duplicates += execCollapsed.duplicates;
  const execByEvent = new Map<string, H49FormalExecutionEventRecord>();
  const execConflicts = new Set<string>();
  for (const item of execCollapsed.items as H49FormalExecutionEventRecord[]) {
    const event = item.event;
    const eventId = event && cleanId(event.eventId);
    if (!event || !eventId) {
      gaps.push({code: "execution-event-missing-id", message: "执行事件缺稳定 eventId，未恢复", severity: "reject", recordId: cleanId(item.recordId)});
      continue;
    }
    const existing = execByEvent.get(eventId);
    if (existing) {
      if (stableStringify(existing.event) === stableStringify(event)) {
        duplicates += 1;
        continue;
      }
      execConflicts.add(eventId);
      const revisionOnly = eventWithoutExpectedRevision(existing.event) === eventWithoutExpectedRevision(event);
      gaps.push({code: revisionOnly ? "execution-event-expected-revision-conflict" : "execution-event-conflict", message: `执行事件 ${eventId} 同号不同${revisionOnly ? "expectedRevision" : "内容"}，已拒绝猜值`, severity: "reject", recordId: cleanId(item.recordId), taskId: cleanId(eventTask(event).taskId) || undefined});
      continue;
    }
    execByEvent.set(eventId, item);
  }
  for (const eventId of execConflicts) execByEvent.delete(eventId);

  const progressByTask = new Map<string, H49TaskProgress[]>();
  const eventTimesByTask = new Map<string, number[]>();
  const evidenceByTask = new Map<string, H49TaskEvidence[]>();
  const producedKnowledge = new Map<string, {taskId: string; decisionId: string; eventId: string; at: number}>();
  const usageKnowledgeLinks = new Map<string, {knowledgeId: string; nextTaskId: string; resultRef: string; eventId: string; at: number}[]>();
  const chainKinds = new Set(["review", "observation", "retrospective", "next-action"]);
  const addEvidence = (taskId: string, item: H49TaskEvidence) => {
    const list = evidenceByTask.get(taskId) ?? [];
    list.push(item);
    evidenceByTask.set(taskId, list);
  };
  for (const item of execByEvent.values()) {
    const event = item.event!;
    const taskRef = eventTask(event);
    const taskId = cleanId(taskRef.taskId);
    const work = taskId ? workOrders.get(taskId) : undefined;
    if (!work) {
      gaps.push({code: "execution-without-work-order", message: `执行事件 ${cleanId(event.eventId)} 无对应当前工单`, severity: "missing", recordId: cleanId(item.recordId), taskId: taskId || undefined});
      continue;
    }
    if (!finite(event.occurredAt)) {
      gaps.push({code: "execution-event-missing-time", message: `执行事件 ${cleanId(event.eventId)} 缺发生时间`, severity: "missing", recordId: cleanId(item.recordId), taskId});
      continue;
    }
    const payload = eventPayload(event);
    const eventGeneration = finite(payload.generation) ? payload.generation : undefined;
    const eventCheckpoint = cleanId(payload.checkpointKey);
    if ((eventGeneration != null && eventGeneration !== work.generation) || (eventCheckpoint && eventCheckpoint !== cleanId(work.checkpointKey))) {
      gaps.push({code: "event-generation-mismatch", message: `执行事件 ${cleanId(event.eventId)} 属旧代次/检查点，不入当前代`, severity: "missing", recordId: cleanId(item.recordId), taskId});
      continue;
    }
    const kind = cleanId(event.kind);
    const at = event.occurredAt as number;
    const eventId = cleanId(event.eventId);
    if (!PROGRESS_EVENT_KINDS.has(kind)) {
      if (!chainKinds.has(kind)) continue;
      const blocked = chainEventBlock(event, nowMs);
      if (blocked) {
        gaps.push({code: `execution-event-${blocked}`, message: `执行事件 ${eventId} ${blocked}，不计入证据链`, severity: "reject", recordId: cleanId(item.recordId), taskId});
        continue;
      }
      if (kind === "review") {
        const actor = record(event.actor) ? event.actor : {};
        const actorSeat = cleanId(actor.seat);
        const actorIdentity = record(actor.identity) ? actor.identity : {};
        const actorSubject = cleanId(actorIdentity.subjectId);
        if (actorSeat === work.seat || (cleanId(work.identitySubjectId) && actorSubject === cleanId(work.identitySubjectId))) {
          gaps.push({code: "execution-event-self-review", message: `执行事件 ${eventId} 同主体复核，不计入证据链`, severity: "reject", recordId: cleanId(item.recordId), taskId});
          continue;
        }
        addEvidence(taskId, {kind: "review", ref: cleanId(payload.evidenceRef) || cleanId(payload.verdict) || eventId, at, note: `event:${eventId}`});
        continue;
      }
      if (kind === "observation") {
        addEvidence(taskId, {kind: "observation", ref: cleanId(payload.evidenceRef) || cleanId(payload.summary) || eventId, at, note: `event:${eventId}`});
        continue;
      }
      const knowledgeIds = eventKnowledgeIds(event);
      const resultRef = eventResultRef(event);
      if (kind === "retrospective") {
        const result = knowledgeResultRefParts(resultRef);
        const knowledge = result ? knowledgeById.get(result.knowledgeId) : undefined;
        const currentVersion = knowledge && typeof knowledge.currentVersion === "number" ? knowledge.currentVersion : undefined;
        if (!result || !knowledgeIds.includes(result.knowledgeId) || (currentVersion !== undefined && result.version !== currentVersion)) {
          gaps.push({code: "retrospective-result-ref-invalid", message: `复盘事件 ${eventId} 的 resultRef 与知识编号/版本不一致`, severity: "reject", recordId: cleanId(item.recordId), taskId});
          continue;
        }
        for (const knowledgeId of knowledgeIds) {
          const existing = producedKnowledge.get(knowledgeId);
          if (!existing) producedKnowledge.set(knowledgeId, {taskId, decisionId: cleanId(taskRef.decisionId), eventId, at});
          else if (existing.taskId !== taskId) gaps.push({code: "retrospective-knowledge-multi-source", message: `知识 ${knowledgeId} 被多个任务复盘产出，需主线裁定`, severity: "suspend", taskId, recordId: cleanId(item.recordId)});
        }
        addEvidence(taskId, {kind: "retrospective", ref: result.knowledgeId, at, note: `event:${eventId};result:${resultRef}`});
        continue;
      }
      const nextTaskId = eventNextTaskId(event);
      const decisionId = cleanId(taskRef.decisionId);
      if (!nextTaskId || !workOrders.has(nextTaskId)) {
        gaps.push({code: "next-action-missing-work-order", message: `执行事件 ${eventId} 的 relations.nextTaskId 无当前工单`, severity: "reject", recordId: cleanId(item.recordId), taskId});
        continue;
      }
      if (resultRef !== `usage|${decisionId}/${taskId}`) {
        gaps.push({code: "next-action-result-ref-mismatch", message: `执行事件 ${eventId} 的 resultRef 与当前任务不一致`, severity: "reject", recordId: cleanId(item.recordId), taskId});
        continue;
      }
      const links = usageKnowledgeLinks.get(taskId) ?? [];
      for (const knowledgeId of knowledgeIds) links.push({knowledgeId, nextTaskId, resultRef, eventId, at});
      usageKnowledgeLinks.set(taskId, links);
      addEvidence(taskId, {kind: "next-action", ref: nextTaskId, at, note: `event:${eventId};result:${resultRef}`});
      continue;
    }
    const stage = stageForEvent(event);
    if (!stage) continue;
    const blocked = executionEventBlock(event, stage, nowMs);
    if (blocked) {
      gaps.push({code: `execution-event-${blocked}`, message: `执行事件 ${eventId} ${blocked}，不计入任务进度`, severity: "reject", recordId: cleanId(item.recordId), taskId});
      continue;
    }
    const list = progressByTask.get(taskId) ?? [];
    list.push({stage, generation: work.generation as number, checkpointKey: cleanId(work.checkpointKey), at, note: `event:${eventId}`});
    progressByTask.set(taskId, list);
    const times = eventTimesByTask.get(taskId) ?? [];
    times.push(at);
    eventTimesByTask.set(taskId, times);
    addEvidence(taskId, {kind: stage, ref: cleanId(payload.artifactRef) || cleanId(payload.evidenceRef) || eventId, at, note: `event:${eventId}`});
  }

  const reusableKnowledgeByTask = new Map<string, Map<string, {at: number; sourceTaskId: string}>>();
  const failedKnowledgeRef = new Set<string>();
  for (const [consumerTaskId, links] of usageKnowledgeLinks) {
    const target = workOrders.get(consumerTaskId);
    for (const link of links) {
      const key = knowledgeRefKey(consumerTaskId, link.knowledgeId);
      const fail = (code: string, message: string) => {
        failedKnowledgeRef.add(key);
        gaps.push({code, message, severity: "reject", taskId: consumerTaskId, recordId: link.eventId});
      };
      const produced = producedKnowledge.get(link.knowledgeId);
      if (!produced) {
        fail("next-action-knowledge-not-produced", `任务 ${consumerTaskId} 引用 ${link.knowledgeId} 无同源复盘事件`);
        continue;
      }
      if (!target) {
        fail("next-action-missing-work-order", `任务 ${consumerTaskId} 无当前工单`);
        continue;
      }
      if (!canonicalKnowledgeIds(target.knowledgeRefs).includes(link.knowledgeId)) {
        fail("knowledge-link-mismatch", `工单 ${consumerTaskId} 未在 knowledgeRefs 声明 ${link.knowledgeId}`);
        continue;
      }
      const usable = knowledgeReusable(knowledgeById.get(link.knowledgeId), target);
      if (!usable.ok) {
        fail(usable.reason ?? "knowledge-not-reusable", `知识 ${link.knowledgeId} 不可复用：${usable.reason ?? "unknown"}`);
        continue;
      }
      const reusable = reusableKnowledgeByTask.get(consumerTaskId) ?? new Map<string, {at: number; sourceTaskId: string}>();
      reusable.set(link.knowledgeId, {at: link.at, sourceTaskId: produced.taskId});
      reusableKnowledgeByTask.set(consumerTaskId, reusable);
      addEvidence(consumerTaskId, {kind: "knowledge-reuse", ref: link.knowledgeId, at: link.at, note: `from:${produced.eventId};usage:${link.resultRef};next:${link.nextTaskId}`});
      addEvidence(link.nextTaskId, {kind: "next-task", ref: link.knowledgeId, at: link.at, note: `from:${consumerTaskId};event:${link.eventId}`});
    }
  }

  const tasks: H49RouteDecision[] = [];
  const taskFingerprints: Record<string, string> = {};
  for (const [taskId, work] of workOrders) {
    const generation = work.generation as number;
    const checkpointKey = cleanId(work.checkpointKey);
    const events = (progressByTask.get(taskId) ?? []).sort((a, b) => a.at - b.at || String(a.note).localeCompare(String(b.note)));
    const terminal = new Set(events.filter((item) => TERMINAL_STAGES.has(item.stage)).map((item) => item.stage));
    let progressEvents = events;
    let needsCheck = false;
    let needsCheckReason: string | undefined;
    if (terminal.size > 1) {
      conflicts.count += 1;
      suspended.add(taskId);
      progressEvents = events.filter((item) => !TERMINAL_STAGES.has(item.stage));
      needsCheck = true;
      needsCheckReason = "同单存在矛盾终态，先挂起回查";
      gaps.push({code: "conflicting-terminal", message: `工单 ${taskId} 同代次出现多个矛盾终态，已挂起`, severity: "suspend", taskId});
    }
    const routedAt = Math.min(finite(work.updatedAt) ? work.updatedAt : nowMs, ...(eventTimesByTask.get(taskId) ?? [nowMs]));
    const progress: H49TaskProgress[] = [
      {stage: "routed", generation, checkpointKey, at: routedAt, note: `work-order:${cleanId(work.recordId)}`},
      ...progressEvents,
    ];
    const seat = validSeat(work.seat) ? work.seat : undefined;
    const requiredSeat = validSeat(work.requiredSeat) ? work.requiredSeat : seat;
    const missingResumeFields: string[] = [];
    if (!seat) missingResumeFields.push("seat");
    if (!cleanId(work.authorizationId)) missingResumeFields.push("authorizationId");
    if (!cleanId(work.identitySubjectId)) missingResumeFields.push("identitySubjectId");
    for (const field of missingResumeFields) gaps.push({code: `work-order-missing-${field}`, message: `工单 ${taskId} 缺 ${field}，续跑前必须回查`, severity: "missing", taskId, recordId: cleanId(work.recordId)});
    if (missingResumeFields.length && !needsCheck) {
      needsCheck = true;
      needsCheckReason = "工单缺席位/授权/身份回执，先回查";
    }
    const scope = canonicalScope(work.scope);
    const fallbackSeats = uniqueStrings(work.fallbackSeats).filter((item): item is H49SeatId => validSeat(item));
    const declaredKnowledgeRefs = canonicalKnowledgeIds(work.knowledgeRefs);
    const reusableKnowledge = reusableKnowledgeByTask.get(taskId);
    const knowledgeRefs: string[] = [];
    for (const ref of declaredKnowledgeRefs) {
      if (missingResumeFields.length) {
        gaps.push({code: "knowledge-ref-missing-authorization", message: `工单 ${taskId} 缺授权/身份回执，知识 ${ref} 不复用`, severity: "suspend", taskId, recordId: cleanId(work.recordId)});
        continue;
      }
      if (reusableKnowledge?.has(ref)) {
        knowledgeRefs.push(ref);
        continue;
      }
      if (!failedKnowledgeRef.has(knowledgeRefKey(taskId, ref))) {
        gaps.push({code: "knowledge-ref-unverified", message: `工单 ${taskId} 引用知识 ${ref} 无可验证复盘↔下一单关联或正式知识记录，不复用`, severity: "missing", taskId, recordId: cleanId(work.recordId)});
      }
    }
    const evidenceChain = (evidenceByTask.get(taskId) ?? []).sort((a, b) => a.at - b.at || a.ref.localeCompare(b.ref));
    const routeLike = {capability: work.capability as H49Capability, requiredSeat, allowFallback: work.allowFallback === true, fallbackSeats, scope};
    tasks.push({
      taskId,
      capability: work.capability as H49Capability,
      status: "routed",
      seat,
      requiredSeat,
      authorizationId: cleanId(work.authorizationId) || undefined,
      authorizationVersion: cleanId(work.authorizationVersion) || undefined,
      identitySubjectId: cleanId(work.identitySubjectId) || undefined,
      scope,
      generation,
      checkpointKey,
      mode: "model",
      reason: needsCheckReason,
      candidates: [],
      progress,
      needsCheck: needsCheck || undefined,
      needsCheckReason,
      knowledgeRefs: knowledgeRefs.length ? knowledgeRefs : undefined,
      evidenceChain: evidenceChain.length ? evidenceChain : undefined,
      allowFallback: work.allowFallback === true,
      fallbackSeats,
    });
    taskFingerprints[taskId] = taskFingerprint(routeLike);
  }

  const reviewCollapsed = collapseByRecordId((collapsed.get("review-event") ?? []), gaps, conflicts);
  duplicates += reviewCollapsed.duplicates;
  const reviewByKey = new Map<string, {record: H49ReviewAssignmentRecord; at: number}>();
  for (const item of reviewCollapsed.items as H49FormalReviewEventRecord[]) {
    const review = item.review;
    if (!review || cleanId(review.status) !== "assigned") continue;
    const taskId = cleanId(review.taskId);
    const executorSeat = review.executorSeat;
    const reviewerSeat = review.reviewerSeat;
    if (!taskId && !validSeat(executorSeat)) {
      gaps.push({code: "review-missing-target", message: "复核事件缺任务号或合法执行席位", severity: "missing", recordId: cleanId(item.recordId)});
      continue;
    }
    if (!validSeat(executorSeat)) {
      gaps.push({code: "review-invalid-executor", message: "复核事件执行席位非法", severity: "reject", recordId: cleanId(item.recordId), taskId: taskId || undefined});
      continue;
    }
    if (!validSeat(reviewerSeat)) {
      gaps.push({code: "review-missing-reviewer", message: `复核事件 ${taskId || cleanId(executorSeat)} 缺合法复核人，不恢复分配`, severity: "missing", recordId: cleanId(item.recordId), taskId: taskId || undefined});
      continue;
    }
    const executorSubject = seats.find((seat) => seat.seat === executorSeat)?.identity?.subjectId;
    const reviewerSubject = cleanId(review.reviewerSubjectId);
    if (!reviewerSubject) {
      gaps.push({code: "review-missing-reviewer-subject", message: `复核事件 ${taskId || cleanId(executorSeat)} 缺复核主体，不恢复分配`, severity: "missing", recordId: cleanId(item.recordId), taskId: taskId || undefined});
      continue;
    }
    if (executorSubject && reviewerSubject === executorSubject) {
      gaps.push({code: "review-same-subject", message: `复核事件 ${taskId || cleanId(executorSeat)} 同主体换席复核，不恢复分配`, severity: "reject", recordId: cleanId(item.recordId), taskId: taskId || undefined});
      continue;
    }
    const work = taskId ? workOrders.get(taskId) : undefined;
    const key = cleanId(review.key) || (taskId ? `task:${taskId}` : `seat:${executorSeat}`);
    const at = finite(review.assignedAt) ? review.assignedAt as number : finite(review.occurredAt) ? review.occurredAt as number : finite(item.updatedAt) ? item.updatedAt : nowMs;
    const checks = Array.isArray(review.checks) ? review.checks.map(cleanId).filter(Boolean) : [];
    const recordValue: H49ReviewAssignmentRecord = {
      status: "assigned",
      taskId: taskId || undefined,
      executorSeat: executorSeat as H49SeatId,
      reviewerSeat: reviewerSeat as H49SeatId,
      reviewerSubjectId: cleanId(review.reviewerSubjectId) || undefined,
      independent: review.independent === true,
      reason: cleanId(review.reason) || cleanId(review.note) || "飞书复核事件恢复",
      checks: checks.length ? checks : ["formal-review-event"],
      key,
      assignedAt: at,
      generation: finite(review.generation) ? review.generation : work ? work.generation as number : undefined,
      checkpointKey: cleanId(review.checkpointKey) || (work ? cleanId(work.checkpointKey) : undefined),
    };
    const existing = reviewByKey.get(key);
    if (existing && existing.at === at && stableStringify(existing.record) !== stableStringify(recordValue)) {
      conflicts.count += 1;
      gaps.push({code: "review-assignment-conflict", message: `复核分配 ${key} 同时间不同内容，已拒绝猜值`, severity: "reject", taskId: taskId || undefined, recordId: cleanId(item.recordId)});
      continue;
    }
    if (!existing || at >= existing.at) reviewByKey.set(key, {record: recordValue, at});
  }

  let commander: H49CommanderDecision | undefined;
  const commanderItems = collapsed.get("commander-state") ?? [];
  if (commanderItems.length) {
    const rec = commanderItems[commanderItems.length - 1] as H49FormalCommanderRecord;
    const linlan = cleanId(rec.linlan);
    const m06 = cleanId(rec.m06);
    if ((linlan === "available" || linlan === "unavailable") && (m06 === "available" || m06 === "unavailable")) {
      commander = decideH49Commander({linlan: linlan as "available" | "unavailable", m06: m06 as "available" | "unavailable", term: finite(rec.term) ? rec.term : undefined});
    } else {
      gaps.push({code: "commander-state-invalid", message: "指挥状态记录缺合法林岚/06通道状态", severity: "missing", recordId: cleanId(rec.recordId)});
    }
  }

  return {
    snapshot: {
      schema: "h49-team-v1",
      simulatedOnly: input.simulatedOnly !== false,
      commander,
      seats,
      quotas,
      tasks,
      taskFingerprints,
      reviewAssignments: [...reviewByKey.values()].map((item) => clone(item.record)),
      resumeAttempts: [],
      generatedAt: nowMs,
    },
    gaps,
    suspendedTaskIds: [...suspended],
    stats: {pages: pages.length, records: flat.length, duplicates, conflicts: conflicts.count},
  };
}
