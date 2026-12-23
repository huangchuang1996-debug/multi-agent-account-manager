// H48-C 八席协作闭环消费端：消费 H47 路由信封，把一次拍板落到
// 审批门控、执行传输、席位领取、原件回读、异人复核、复盘和再提案。
// 本文件只做桌面消费侧状态机与契约边界：不重写 H47 路由传输，不实现 B 的权限判定，
// 不触达 06 主对话，不把群消息或模型文字冒充席位执行回执。

import {
  buildOpsFiveStoreBusinessRecord,
  defaultOpsChallengeId,
  expectedOpsArtifactRef,
  issueOpsFiveStoreExecutionSpec,
  opsFiveStoreEventFingerprint,
  opsFiveStoreExecutionStoreKey,
  sameOpsFiveStoreProfile,
  validateOpsFiveStoreExecutionSpec,
  validateOpsFiveStoreEventProof,
  validateOpsFiveStoreWorkOrder,
  type OpsFiveStoreBusinessRecord,
  type OpsFiveStoreProfile as H48OpsExecutionProfile,
  type OpsFiveStoreProof as H48OpsExecutionProof,
  type OpsFiveStoreExecutionSpec as H48OpsExecutionSpec,
} from "./prism-ops-fivestore";

export type H48CommanderId = "linlan" | "m06-independent";
export type H48TaskStatus =
  | "pending" | "needs_human" | "denied" | "dispatch_blocked" | "dispatched"
  | "claimed" | "executing" | "delivered" | "readback" | "reviewed"
  | "returned" | "revoked" | "unknown";
export type H48DecisionStatus =
  | "approved" | "dispatched" | "needs_human" | "blocked" | "in_progress"
  | "reviewed" | "retrospected" | "reproposed" | "stopped";

export interface H48Scope {
  analysisOnly?: boolean;
  publish?: boolean;
  store?: string;
  storeId?: string;
  projectId?: string;
  accountAlias?: string;
  platform?: string;
  entity?: string;
  conversation?: string;
  readWrite?: string;
  validUntilMs?: number;
  maxActions?: number;
  originalRequestId?: string;
  requestDedupeId?: string;
  ruleVersion?: string;
  workOrderId?: string;
  groupId?: string;
  sessionId?: string;
  deviceId?: string;
  actionKind?: H48ApprovalActionKind;
  accountKey?: H48AccountKeyRef;
  [key: string]: unknown;
}

export type H48ApprovalActionKind = "read" | "internal_write" | "external_write" | "publish" | "identity_verify" | "system_auth" | "unknown";

export interface H48AccountKeyRef {
  providerId: string;
  uuid: string;
}

export interface H48ScopeCarriedFields {
  accountAlias?: string;
  platform?: string;
  entity?: string;
  storeId?: string;
  conversation?: string;
  readWrite?: string;
  validUntilMs?: number;
  maxActions?: number;
  executedActions?: number;
  originalRequestId?: string;
  requestDedupeId?: string;
  ruleVersion?: string;
  workOrderId?: string;
  groupId?: string;
  sessionId?: string;
  deviceId?: string;
  taskStatus?: string;
  actionKind?: H48ApprovalActionKind;
  accountKey?: H48AccountKeyRef;
}

export interface H48KnowledgeCitation {
  knowledgeId: string;
  version: number;
  sourceUrl?: string;
  sourceVersion?: string;
}

export interface H48SubtaskInput {
  subtaskId: string;
  seat: string;
  action: string;
  tool?: string;
  resource?: string;
  deliverable?: string;
  knowledgeRefs?: H48KnowledgeCitation[];
  /** 可信派单侧为单个执行子任务登记的工单绑定；群文本自报时不被审批适配直接信任。 */
  workOrderId?: string;
  ruleVersion?: string;
  groupId?: string;
  accountKey?: H48AccountKeyRef;
  /** F02 结构化经营工单范围；非经营工单不得伪造该字段。 */
  opsProfile?: H48OpsExecutionProfile;
  /**
   * A00-R4-1224 苏杭汇业务动作意图（可选）：宿主调度消费点的派发依据。
   * 仅声明意图——审批/挑战/工单绑定全部由宿主真实链核验，意图本身不携带任何授权效力。
   */
  shhAction?: {
    entrypoint: string;
    actionId: string;
    payloadFingerprint: string;
    analysisRef: string;
    storeNumber?: string;
    coverageDimension?: string;
    coverageCollected?: {ref: string; at: number; dimension?: string}[];
    /** 0347 项5:核验语义——preknown_material 比对事先素材;fresh_capture 新鲜采集三件套 */
    proofMode?: "preknown_material" | "fresh_capture";
  };
}

export interface H48LoopPayload {
  action: string;
  decisionId: string;
  version?: string;
  subtaskId?: string;
  title?: string;
  approvedBy?: string;
  commanderTerm?: number;
  scope?: H48Scope;
  subtasks?: H48SubtaskInput[];
  seat?: string;
  actorSeat?: string;
  reviewerSeat?: string;
  evidenceRef?: string;
  artifactRef?: string;
  receiptText?: string;
  readbackText?: string;
  verdict?: string;
  note?: string;
  outcome?: string;
  sampleSufficient?: boolean;
  proposal?: string;
  newDecisionId?: string;
  /** F02 领取/交付/回读/复核的结构化经营执行证明。 */
  ops?: unknown;
}

export interface H47Envelope {
  schema: string;
  messageId: string;
  chatType: string;
  chatId: string;
  threadId?: string | null;
  seats: string[];
  contextKey: string;
  text: string;
  createTime: number;
  nonSensitive: boolean;
  loop?: Partial<H48LoopPayload>;
}

export interface H48ApprovalRequest extends H48ScopeCarriedFields {
  opsExecution?: H48OpsExecutionSpec;
  knowledgeRefs?: H48KnowledgeCitation[];
  decisionId: string;
  subtaskId: string;
  seat: string;
  action: string;
  tool?: string;
  resource?: string;
  version: string;
  scope: H48Scope;
  publish: boolean;
  attempt: number;
  atMs: number;
}

export type H48ApprovalVerdict =
  | {decision: "allow_once" | "allow_in_scope"; approvalId: string; reason?: string}
  | {decision: "needs_human"; reason: string; missingScope?: string[]}
  | {decision: "deny"; reason: string};

export interface H48ApprovalContract {
  evaluate(req: H48ApprovalRequest): Promise<H48ApprovalVerdict> | H48ApprovalVerdict;
}

export interface H48DispatchRequest extends H48SubtaskInput, H48ScopeCarriedFields {
  opsExecution?: H48OpsExecutionSpec;
  idempotencyKey: string;
  decisionId: string;
  version: string;
  scope: H48Scope;
  publish: boolean;
  approvalId: string;
  commanderTerm: number;
  atMs: number;
}

export interface H48SeatTransport {
  dispatch(req: H48DispatchRequest): Promise<{accepted: boolean; receiptId?: string; error?: string}>;
}

export type H48KnowledgeEventKind =
  | "clue" | "proposal" | "approval" | "dispatch" | "claim"
  | "delivery" | "review" | "result" | "failure" | "retrospective"
  | "observation" | "next-action" | "correction" | "withdrawal";

export interface H48KnowledgeActorIdentity {
  verified: boolean;
  verifier: "lark-user" | "lark-bot" | "desktop-local" | "test-fixture";
  subjectId?: string;
  verifiedAt: number;
  expiresAt?: number;
}

export interface H48KnowledgeActor {
  seat: string;
  accountAlias?: string;
  identity: H48KnowledgeActorIdentity;
}

export interface H48KnowledgeActorGrants {
  projectIds?: string[];
  storeIds?: string[];
  channels?: string[];
  admin?: boolean;
}

export interface H48KnowledgeVerificationScope {
  projectIds?: string[];
  storeIds?: string[];
  channels?: string[];
  seats?: string[];
}

export interface H48KnowledgeActorVerificationRequest {
  purpose: "execution-event" | "knowledge-registration";
  seat: string;
  accountAlias?: string;
  decisionId?: string;
  taskId?: string;
  knowledgeId?: string;
  scope: H48KnowledgeVerificationScope;
  occurredAt?: number;
  requestedAt: number;
  originalIdentity?: H48KnowledgeActorIdentity;
}

export interface H48KnowledgeActorVerificationResult {
  status?: "allowed" | "retryable" | "blocked";
  reason?: string;
  seat?: string;
  identity?: Partial<H48KnowledgeActorIdentity>;
  grants?: H48KnowledgeActorGrants;
}

export type H48KnowledgeSourceRef = {type: string; id: string; url?: string; label?: string; version?: string; businessTime?: number};

export interface H48KnowledgeExecutionEvent {
  eventId: string;
  task: {
    decisionId: string;
    taskId: string;
    version: number;
    operationId?: string;
    sourceEventId?: string;
  };
  kind: H48KnowledgeEventKind;
  occurredAt: number;
  actor: H48KnowledgeActor;
  scope: {
    projectIds?: string[];
    storeIds?: string[];
    channels?: string[];
    seats?: string[];
  };
  payload: Record<string, unknown>;
  sourceRefs: H48KnowledgeSourceRef[];
  expectedRevision?: number;
}

export interface H48KnowledgeRegistration {
  knowledgeId: string;
  task?: H48KnowledgeExecutionEvent["task"];
  layer: "principal-rule" | "shared" | "project" | "store" | "seat-private" | "temporary";
  title: string;
  body: string;
  applicability: {
    projects?: string[];
    stores?: string[];
    channels?: string[];
    seats?: string[];
    validFrom?: number;
    validUntil?: number;
    conditions?: string;
    counterexamples?: string;
  };
  review: {
    state: "pending" | "verified" | "invalid" | "superseded";
    reviewerSeat?: string;
    reviewedAt?: number;
    note?: string;
  };
  permission: {
    projects?: string[];
    stores?: string[];
    channels?: string[];
    seats?: string[];
    ownerSeat?: string;
    shared?: boolean;
  };
  sourceRefs: H48KnowledgeSourceRef[];
  actor: H48KnowledgeActor;
}

export interface H48KnowledgeSink {
  ingestExecutionEvent(event: H48KnowledgeExecutionEvent): Promise<unknown> | unknown;
  registerKnowledge?(input: H48KnowledgeRegistration): Promise<unknown> | unknown;
}

export interface H48KnowledgeOutboxEntry {
  outboxId: string;
  kind: "execution" | "knowledge";
  enqueuedAt: number;
  attempts: number;
  lastError?: string;
  authState?: "retryable" | "blocked";
  authReason?: string;
  authCheckedAt?: number;
  event?: H48KnowledgeExecutionEvent;
  knowledge?: H48KnowledgeRegistration;
}

export interface H48EventRecord {
  action: string;
  atMs: number;
  actorSeat?: string;
  evidenceRef?: string;
  messageId?: string;
  result: "accepted" | "rejected" | "deduped";
  reason?: string;
}

export interface H48RouteEvidence {
  messageId: string;
  contextKey: string;
  chatId: string;
  threadId?: string | null;
  createTimeMs?: number;
}

export interface H48ClaimEvidence {
  actorSeat: string;
  evidenceRef: string;
  atMs: number;
  messageId?: string;
  ops?: H48OpsExecutionProof;
}

export interface H48DeliveryEvidence {
  actorSeat: string;
  evidenceRef: string;
  artifactRef: string;
  receiptText: string;
  atMs: number;
  messageId?: string;
  ops?: H48OpsExecutionProof;
}

export interface H48ReadbackEvidence {
  evidenceRef: string;
  artifactRef: string;
  readbackText: string;
  atMs: number;
  messageId?: string;
  ops?: H48OpsExecutionProof;
}

export interface H48ReviewEvidence {
  reviewerSeat: string;
  verdict: "pass" | "return";
  note: string;
  evidenceRef?: string;
  atMs: number;
  messageId?: string;
  ops?: H48OpsExecutionProof;
}

export interface H48RevisionRecord {
  delivery?: H48DeliveryEvidence;
  readback?: H48ReadbackEvidence;
  review?: H48ReviewEvidence;
}

export interface H48Subtask extends H48SubtaskInput {
  key: string;
  decisionId: string;
  status: H48TaskStatus;
  approval?: {
    decision: string;
    approvalId?: string;
    reason?: string;
    missingScope?: string[];
  };
  dispatch?: {
    attempts: number;
    receiptId?: string;
    lastError?: string;
  };
  route?: H48RouteEvidence;
  claim?: H48ClaimEvidence;
  delivery?: H48DeliveryEvidence;
  readback?: H48ReadbackEvidence;
  review?: H48ReviewEvidence;
  revisionHistory: H48RevisionRecord[];
  events: H48EventRecord[];
  needsCheck?: boolean;
  opsProfile?: H48OpsExecutionProfile;
  opsExecution?: H48OpsExecutionSpec;
  businessRecord?: OpsFiveStoreBusinessRecord;
}

export interface H48Decision {
  decisionId: string;
  version: string;
  title: string;
  approvedBy: string;
  commanderTerm: number;
  scope: H48Scope;
  status: H48DecisionStatus;
  createdAtMs: number;
  updatedAtMs: number;
  subtasks: H48Subtask[];
  conflicts: string[];
  events: H48EventRecord[];
  retro?: {outcome: string; sampleSufficient: boolean; actorSeat?: string; atMs: number};
  reproposals: {newDecisionId: string; proposal: string; actorSeat?: string; atMs: number}[];
}

export interface H48Commander {
  commander: H48CommanderId;
  term: number;
  sinceMs: number;
  reason: string;
  channel: string;
  independentChannelVerified: boolean;
}

export interface H48LoopSnapshot {
  schema: "h48-execution-loop-v1";
  simulatedOnly: boolean;
  knowledgeSinkConfigured: boolean;
  commander: H48Commander;
  decisions: H48Decision[];
  routeKeys: string[];
  eventKeys: string[];
  approvalKeys: string[];
  clarifications: {messageId: string; reason: string; text: string; atMs: number}[];
  knowledgeSyncErrors: {eventId: string; atMs: number; reason: string}[];
  knowledgeOutbox: H48KnowledgeOutboxEntry[];
}

export interface H48OpsBusinessSink {
  ingestOpsBusinessRecord(record: OpsFiveStoreBusinessRecord): Promise<{status?: string} | unknown> | {status?: string} | unknown;
}

export interface H48Deps {
  approval?: H48ApprovalContract;
  transport?: H48SeatTransport;
  knowledgeSink?: H48KnowledgeSink;
  businessSink?: H48OpsBusinessSink;
  opsChallenge?: (input: {decisionId: string; subtaskId: string; attempt: number; atMs: number}) => string;
  opsExecutionStore?: {
    read(key: string): unknown;
    write(key: string, spec: H48OpsExecutionSpec): void;
  };
  identityFor?: (seat: string) => Partial<H48KnowledgeActorIdentity>;
  verifyKnowledgeActor?: (request: H48KnowledgeActorVerificationRequest) => Promise<H48KnowledgeActorVerificationResult> | H48KnowledgeActorVerificationResult;
  now?: () => number;
  simulatedOnly?: boolean;
}

type ConsumeStatus = "accepted" | "rejected" | "deduped" | "conflict" | "needs_human" | "needs_clarification";
export interface H48ConsumeResult {
  status: ConsumeStatus;
  reason?: string;
}

const ACTIVE_RECOVERY_STATES = new Set<H48TaskStatus>(["dispatched", "claimed", "executing"]);
const VALID_SEATS = new Set(["01", "02", "03", "04", "05", "06", "07", "08", "09", "Dot", "Grok"]);
const REVOCABLE_STATUSES = new Set<H48TaskStatus>(["pending", "needs_human", "dispatch_blocked", "dispatched", "claimed", "executing", "unknown"]);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const cleanId = (value: unknown) => typeof value === "string" ? value.trim() : "";
const businessKey = (decisionId: string, subtaskId: string) => `${decisionId}:${subtaskId}`;

function canonicalSeat(value: unknown) {
  const raw = cleanId(value);
  if (!raw) return "";
  const lower = raw.toLowerCase();
  if (/^m0[1-6]$/.test(lower)) return lower.slice(1);
  if (lower === "dot") return "Dot";
  if (lower === "grok") return "Grok";
  return raw;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

const KNOWLEDGE_SENSITIVE_RE = /(?:^|\D)1[3-9]\d{9}(?!\d)|sk-[\w-]{10,}|bearer\s+|密码|密钥|验证码|cookie|token|api[_ -]?key|PRIVATE KEY|身份证/i;
const KNOWLEDGE_REDACTED = "[已脱敏]";

function redactKnowledgeText(text: string) {
  return KNOWLEDGE_SENSITIVE_RE.test(text) ? KNOWLEDGE_REDACTED : text;
}

function redactKnowledgeValue(value: unknown): unknown {
  if (typeof value === "string") return redactKnowledgeText(value);
  if (Array.isArray(value)) return value.map((item) => redactKnowledgeValue(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (KNOWLEDGE_SENSITIVE_RE.test(key)) continue;
      out[key] = redactKnowledgeValue(item);
    }
    return out;
  }
  return value;
}

function redactKnowledgeSourceRefs(refs: H48KnowledgeSourceRef[]): H48KnowledgeSourceRef[] {
  return refs.map((ref) => redactKnowledgeValue(ref) as H48KnowledgeSourceRef);
}

function canonicalKnowledgeRefs(refs: H48KnowledgeCitation[] | undefined) {
  return (Array.isArray(refs) ? refs : []).map((ref) => ({
    knowledgeId: cleanId(ref?.knowledgeId),
    version: Number.isFinite(Number(ref?.version)) ? Math.floor(Number(ref.version)) : 0,
    sourceUrl: cleanId(ref?.sourceUrl) || undefined,
    sourceVersion: cleanId(ref?.sourceVersion) || undefined,
  })).sort((a, b) => `${a.knowledgeId}:${a.version}:${a.sourceVersion ?? ""}`.localeCompare(`${b.knowledgeId}:${b.version}:${b.sourceVersion ?? ""}`));
}

function validKnowledgeRefs(refs: H48KnowledgeCitation[] | undefined) {
  return canonicalKnowledgeRefs(refs).every((ref) => ref.knowledgeId && ref.version > 0);
}

function canonicalSubtasks(subtasks: H48SubtaskInput[]) {
  return subtasks.map((task) => ({
    subtaskId: task.subtaskId,
    seat: canonicalSeat(task.seat),
    action: task.action,
    tool: task.tool ?? "",
    resource: task.resource ?? "",
    deliverable: task.deliverable ?? "",
    knowledgeRefs: canonicalKnowledgeRefs(task.knowledgeRefs),
    workOrderId: task.workOrderId ?? "",
    ruleVersion: task.ruleVersion ?? "",
    groupId: task.groupId ?? "",
    accountKey: task.accountKey ?? null,
    opsProfile: task.opsProfile ?? null,
  })).sort((a, b) => a.subtaskId.localeCompare(b.subtaskId));
}

function canonicalDecision(payload: Pick<H48LoopPayload, "decisionId" | "version" | "title" | "scope" | "subtasks">) {
  return stableStringify({
    decisionId: payload.decisionId,
    version: payload.version ?? "v1",
    title: payload.title ?? "",
    scope: payload.scope ?? {},
    subtasks: canonicalSubtasks(payload.subtasks ?? []),
  });
}

function normalizedEventActor(payload: H48LoopPayload) {
  if (payload.action === "review") return canonicalSeat(payload.reviewerSeat ?? payload.actorSeat ?? payload.seat);
  if (payload.action === "readback") return "system";
  return canonicalSeat(payload.actorSeat ?? payload.seat);
}

function eventKey(payload: H48LoopPayload) {
  return stableStringify({
    decisionId: payload.decisionId,
    subtaskId: payload.subtaskId ?? "-",
    action: payload.action,
    actorSeat: normalizedEventActor(payload),
    evidenceRef: payload.evidenceRef ?? "",
    artifactRef: payload.artifactRef ?? "",
    verdict: payload.verdict ?? "",
    note: payload.note ?? "",
    outcome: payload.outcome ?? "",
    sampleSufficient: payload.sampleSufficient,
    proposal: payload.proposal ?? "",
    newDecisionId: payload.newDecisionId ?? "",
    ops: payload.ops === undefined ? "" : opsFiveStoreEventFingerprint(payload.ops),
  });
}

function approvalKey(payload: H48LoopPayload) {
  return `${payload.decisionId}:${payload.version ?? "v1"}:${canonicalDecision(payload)}`;
}

function missingApproval(): H48ApprovalContract {
  return {
    evaluate: () => ({decision: "needs_human", reason: "B审批契约尚未注入，默认不得执行", missingScope: ["approval-contract"]}),
  };
}

function normalizeApprovalVerdict(value: unknown): H48ApprovalVerdict {
  const record = typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  const decision = cleanId(record.decision);
  const reason = stringField(record.reason);
  if ((decision === "allow_once" || decision === "allow_in_scope") && cleanId(record.approvalId)) {
    return {decision, approvalId: cleanId(record.approvalId), reason};
  }
  if (decision === "needs_human") {
    return {
      decision: "needs_human",
      reason: reason ?? "B审批要求补人审",
      missingScope: Array.isArray(record.missingScope) ? record.missingScope.filter((item): item is string => typeof item === "string") : undefined,
    };
  }
  if (decision === "deny") return {decision: "deny", reason: reason ?? "B审批拒绝"};
  return {decision: "needs_human", reason: "B审批适配返回畸形结论或缺approvalId，按未批准处理", missingScope: ["approval-verdict-invalid"]};
}

function parseField(text: string, name: string) {
  const re = new RegExp(`(?:^|\\s)${name}[:：]\\s*([^\\s]+)`);
  return text.match(re)?.[1]?.trim() ?? "";
}

export function parseH47LoopPayload(envelope: H47Envelope): H48LoopPayload | null {
  if (envelope.loop && cleanId(envelope.loop.action) && cleanId(envelope.loop.decisionId)) {
    return clone(envelope.loop) as H48LoopPayload;
  }
  const text = envelope.text ?? "";
  const decisionId = parseField(text, "决策号") || parseField(text, "决策");
  const subtaskId = parseField(text, "子任务号") || parseField(text, "子任务");
  if (!/拍板/.test(text) || !decisionId || !subtaskId) return null;
  return {
    action: "approve",
    decisionId,
    version: parseField(text, "版本") || "v1",
    title: text.slice(0, 80),
    approvedBy: "owner",
    scope: {
      analysisOnly: true,
      publish: /允许发布|批准发布|已批发布/.test(text) && !/不发布|禁止发布/.test(text),
    },
    subtasks: [{
      subtaskId,
      seat: parseField(text, "席位") || envelope.seats[0] || "",
      action: parseField(text, "动作"),
      tool: parseField(text, "工具") || undefined,
      resource: parseField(text, "对象") || undefined,
      deliverable: parseField(text, "交付") || undefined,
    }],
  };
}

function validateApprovalPayload(payload: H48LoopPayload) {
  if (!cleanId(payload.decisionId)) return "缺业务决策号";
  if (!Array.isArray(payload.subtasks) || payload.subtasks.length === 0) return "缺子任务";
  for (const task of payload.subtasks) {
    if (!cleanId(task.subtaskId)) return "缺子任务号";
    if (!cleanId(task.seat)) return "缺执行席位";
    if (!VALID_SEATS.has(canonicalSeat(task.seat))) return `未知执行席位 ${task.seat}`;
    if (!cleanId(task.action)) return "缺子任务动作";
    if (!validKnowledgeRefs(task.knowledgeRefs)) return `子任务 ${task.subtaskId} 的知识复用引用缺 knowledgeId 或有效版本`;
    if (task.opsProfile !== undefined) {
      const ops = validateOpsFiveStoreWorkOrder(task.opsProfile, {
        seat: canonicalSeat(task.seat),
        action: task.action,
        tool: task.tool,
        resource: task.resource,
        scope: payload.scope as Record<string, unknown> | undefined,
      });
      if (!ops.ok) return `子任务 ${task.subtaskId} ${ops.reason}`;
    }
  }
  return "";
}

function statusAfterDispatch(tasks: H48Subtask[]): H48DecisionStatus {
  if (tasks.every((task) => task.status === "dispatched")) return "dispatched";
  if (tasks.some((task) => task.status === "needs_human")) return "needs_human";
  if (tasks.some((task) => task.status === "dispatch_blocked" || task.status === "denied")) return "blocked";
  return "in_progress";
}

function deepCopyEvents(events: H48EventRecord[]) {
  return events.map((event) => ({...event}));
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function revisionHistory(task: H48Subtask) {
  if (!Array.isArray(task.revisionHistory)) task.revisionHistory = [];
  return task.revisionHistory;
}

function hashText(text: string) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}`;
}

function versionNumber(version: string) {
  const numeric = Number(String(version ?? "").replace(/^v/i, ""));
  return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 1;
}

function stringField(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberField(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function accountKeyField(value: unknown): H48AccountKeyRef | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const providerId = stringField(record.providerId);
  const uuid = stringField(record.uuid);
  return providerId && uuid ? {providerId, uuid} : undefined;
}

function inferApprovalActionKind(scope: H48Scope, action: string): H48ApprovalActionKind {
  const explicit = stringField(scope.actionKind) as H48ApprovalActionKind | undefined;
  if (explicit && ["read", "internal_write", "external_write", "publish", "identity_verify", "system_auth", "unknown"].includes(explicit)) return explicit;
  if (/身份核验|扫码|短信验证|生物识别/.test(action)) return "identity_verify";
  if (/系统授权|系统弹窗/.test(action)) return "system_auth";
  if (scope.publish === true || /发布|投放/.test(action)) return "publish";
  if (/对客|回复|外发|发送/.test(action)) return "external_write";
  const readWrite = stringField(scope.readWrite) ?? "";
  if (/write|写/.test(readWrite) || /制作|导出|剪辑|生成/.test(action)) return "internal_write";
  return "read";
}

function carriedScopeFields(scope: H48Scope, dedupeFallback: string, route: H48RouteEvidence | undefined, executedActions: number, action = ""): H48ScopeCarriedFields {
  return {
    accountAlias: stringField(scope.accountAlias),
    platform: stringField(scope.platform),
    entity: stringField(scope.entity ?? scope.store),
    storeId: stringField(scope.storeId ?? scope.store ?? scope.entity),
    conversation: stringField(scope.conversation) ?? route?.chatId,
    readWrite: stringField(scope.readWrite) ?? (scope.analysisOnly === true ? "read" : undefined),
    validUntilMs: numberField(scope.validUntilMs),
    maxActions: numberField(scope.maxActions),
    executedActions,
    originalRequestId: stringField(scope.originalRequestId) ?? dedupeFallback,
    requestDedupeId: stringField(scope.requestDedupeId) ?? dedupeFallback,
    ruleVersion: stringField(scope.ruleVersion),
    workOrderId: stringField(scope.workOrderId) ?? dedupeFallback,
    groupId: stringField(scope.groupId) ?? route?.chatId,
    sessionId: stringField(scope.sessionId) ?? route?.threadId ?? route?.messageId,
    deviceId: stringField(scope.deviceId),
    actionKind: inferApprovalActionKind(scope, action),
    accountKey: accountKeyField(scope.accountKey),
  };
}

function createInternalState(snapshot?: H48LoopSnapshot) {
  return {
    commander: snapshot ? clone(snapshot.commander) : {
      commander: "linlan" as H48CommanderId,
      term: 1,
      sinceMs: 0,
      reason: "初始林岚总控",
      channel: "prism-commander",
      independentChannelVerified: true,
    },
    decisions: new Map<string, H48Decision>((snapshot?.decisions ?? []).map((decision) => [decision.decisionId, clone(decision)])),
    routeKeys: new Set(snapshot?.routeKeys ?? []),
    eventKeys: new Set(snapshot?.eventKeys ?? []),
    approvalKeys: new Set(snapshot?.approvalKeys ?? []),
    clarifications: clone(snapshot?.clarifications ?? []),
    knowledgeSyncErrors: clone(snapshot?.knowledgeSyncErrors ?? []),
    knowledgeOutbox: clone(snapshot?.knowledgeOutbox ?? []),
  };
}

export function createH48ExecutionLoop(deps: H48Deps = {}, restoredSnapshot?: H48LoopSnapshot) {
  const now = deps.now ?? (() => Date.now());
  const approval = deps.approval ?? missingApproval();
  const transport = deps.transport;
  const state = createInternalState(restoredSnapshot);
  let redispatched = 0;
  let knowledgeFlushChain: Promise<void> = Promise.resolve();

  function snapshot(): H48LoopSnapshot {
    return {
      schema: "h48-execution-loop-v1",
      simulatedOnly: deps.simulatedOnly !== false,
      knowledgeSinkConfigured: !!deps.knowledgeSink,
      commander: clone(state.commander),
      decisions: [...state.decisions.values()].map((decision) => ({
        ...clone(decision),
        subtasks: decision.subtasks.map((task) => ({...clone(task), events: deepCopyEvents(task.events)})),
        events: deepCopyEvents(decision.events),
      })),
      routeKeys: [...state.routeKeys],
      eventKeys: [...state.eventKeys],
      approvalKeys: [...state.approvalKeys],
      clarifications: clone(state.clarifications),
      knowledgeSyncErrors: clone(state.knowledgeSyncErrors),
      knowledgeOutbox: clone(state.knowledgeOutbox),
    };
  }

  function recordDecisionEvent(decision: H48Decision, payload: H48LoopPayload, route: H48RouteEvidence, result: H48EventRecord["result"], reason?: string) {
    decision.events.push({
      action: payload.action,
      atMs: now(),
      actorSeat: payload.actorSeat ?? payload.seat,
      evidenceRef: payload.evidenceRef,
      messageId: route.messageId,
      result,
      reason,
    });
    decision.updatedAtMs = now();
  }

  function recordTaskEvent(task: H48Subtask, payload: H48LoopPayload, route: H48RouteEvidence, result: H48EventRecord["result"], reason?: string) {
    task.events.push({
      action: payload.action,
      atMs: now(),
      actorSeat: payload.actorSeat ?? payload.seat,
      evidenceRef: payload.evidenceRef,
      messageId: route.messageId,
      result,
      reason,
    });
  }

  function decisionProjectId(decision: H48Decision) {
    return stringField(decision.scope.projectId) ?? "prism-h48";
  }

  function decisionStoreId(decision: H48Decision) {
    return stringField(decision.scope.storeId ?? decision.scope.store);
  }

  function currentRevisionNumber(task: H48Subtask) {
    return Math.max(1, task.revisionHistory?.length ?? 0);
  }

  function knowledgeActorSeat(kind: H48KnowledgeEventKind, decision: H48Decision, task: H48Subtask) {
    if (kind === "approval") return decision.approvedBy || "owner";
    if (kind === "dispatch" || kind === "result") return "system";
    if (kind === "review") return task.review?.reviewerSeat ?? "03";
    if (kind === "retrospective") return decision.retro?.actorSeat ?? "linlan";
    if (kind === "withdrawal" || kind === "proposal") return "linlan";
    return task.claim?.actorSeat ?? task.delivery?.actorSeat ?? task.seat;
  }

  function identityForSeat(seat: string, atMs: number): H48KnowledgeActorIdentity {
    const provided = deps.identityFor?.(seat) ?? {};
    const fixture = deps.simulatedOnly !== false;
    return {
      verified: provided.verified ?? fixture,
      verifier: provided.verifier ?? (fixture ? "test-fixture" : "desktop-local"),
      subjectId: provided.subjectId,
      verifiedAt: provided.verifiedAt ?? atMs,
      expiresAt: provided.expiresAt,
    };
  }

  function makeKnowledgeActor(seat: string, accountAlias: string | undefined, atMs: number): H48KnowledgeActor {
    return {
      seat,
      accountAlias: accountAlias ? redactKnowledgeText(accountAlias) : undefined,
      identity: identityForSeat(seat, atMs),
    };
  }

  function uniqueStrings(values: (string | undefined)[]) {
    return [...new Set(values.map((value) => stringField(value)).filter((value): value is string => !!value))];
  }

  function verificationScopeForKnowledge(input: H48KnowledgeRegistration, actorSeat: string): H48KnowledgeVerificationScope {
    return {
      projectIds: uniqueStrings([...(input.permission.projects ?? []), ...(input.applicability.projects ?? [])]),
      storeIds: uniqueStrings([...(input.permission.stores ?? []), ...(input.applicability.stores ?? [])]),
      channels: uniqueStrings([...(input.permission.channels ?? []), ...(input.applicability.channels ?? [])]),
      seats: uniqueStrings([...(input.permission.seats ?? []), ...(input.applicability.seats ?? []), actorSeat]),
    };
  }

  function verificationTarget(entry: H48KnowledgeOutboxEntry) {
    if (entry.kind === "execution") {
      const event = entry.event;
      if (!event?.actor?.seat) return null;
      return {
        actor: event.actor,
        purpose: "execution-event" as const,
        scope: clone(event.scope ?? {}),
        decisionId: event.task?.decisionId,
        taskId: event.task?.taskId,
        occurredAt: event.occurredAt,
      };
    }
    const knowledge = entry.knowledge;
    if (!knowledge?.actor?.seat) return null;
    return {
      actor: knowledge.actor,
      purpose: "knowledge-registration" as const,
      scope: verificationScopeForKnowledge(knowledge, knowledge.actor.seat),
      decisionId: knowledge.task?.decisionId,
      taskId: knowledge.task?.taskId,
      knowledgeId: knowledge.knowledgeId,
      occurredAt: knowledge.review.reviewedAt,
    };
  }

  type VerificationTarget = NonNullable<ReturnType<typeof verificationTarget>>;
  type VerificationOutcome =
    | {ok: true; actor: H48KnowledgeActor}
    | {ok: false; state: "retryable" | "blocked"; reason: string};

  function blockedVerification(reason: string): VerificationOutcome {
    return {ok: false, state: "blocked", reason};
  }

  function retryableVerification(reason: string): VerificationOutcome {
    return {ok: false, state: "retryable", reason};
  }

  function simulatedVerification(target: VerificationTarget, requestedAt: number): H48KnowledgeActorVerificationResult {
    return {
      status: "allowed",
      seat: target.actor.seat,
      identity: {
        verified: true,
        verifier: "test-fixture",
        subjectId: target.actor.identity.subjectId,
        verifiedAt: requestedAt,
      },
      grants: {
        projectIds: clone(target.scope.projectIds ?? []),
        storeIds: clone(target.scope.storeIds ?? []),
        channels: clone(target.scope.channels ?? []),
      },
    };
  }

  function missingGrantDetails(grants: H48KnowledgeActorGrants | undefined, scope: H48KnowledgeVerificationScope) {
    const missing: string[] = [];
    const dimensions: {key: "projectIds" | "storeIds" | "channels"; label: string}[] = [
      {key: "projectIds", label: "项目"},
      {key: "storeIds", label: "门店"},
      {key: "channels", label: "平台"},
    ];
    for (const dimension of dimensions) {
      const granted = new Set(grants?.[dimension.key] ?? []);
      for (const required of scope[dimension.key] ?? []) {
        if (!granted.has(required)) missing.push(`${dimension.key}:${required}`);
      }
    }
    return missing;
  }

  function validVerifier(value: unknown): value is H48KnowledgeActorIdentity["verifier"] {
    return value === "lark-user" || value === "lark-bot" || value === "desktop-local" || value === "test-fixture";
  }

  async function verifyOutboxActor(entry: H48KnowledgeOutboxEntry): Promise<VerificationOutcome> {
    const target = verificationTarget(entry);
    const requestedAt = now();
    if (!target) return blockedVerification("知识outbox载荷缺身份或业务范围，需人工更正，不得硬写D");
    let result: H48KnowledgeActorVerificationResult;
    if (deps.verifyKnowledgeActor) {
      try {
        result = await deps.verifyKnowledgeActor({
          purpose: target.purpose,
          seat: target.actor.seat,
          accountAlias: target.actor.accountAlias,
          decisionId: target.decisionId,
          taskId: target.taskId,
          knowledgeId: target.knowledgeId,
          scope: clone(target.scope),
          occurredAt: target.occurredAt,
          requestedAt,
          originalIdentity: clone(target.actor.identity),
        });
      } catch (error) {
        return retryableVerification(`可信身份认证不可用，补写可稍后重试：${errorText(error)}`);
      }
    } else if (deps.simulatedOnly !== false) {
      result = simulatedVerification(target, requestedAt);
    } else {
      return retryableVerification("可信身份提供方未注入，认证不可用；真实模式不得默认测试夹具或管理员");
    }
    if (!result || typeof result !== "object") return retryableVerification("可信身份认证结果为空或畸形，补写可稍后重试");
    if (result.status === "retryable") return retryableVerification(result.reason ?? "可信身份认证暂不可用，补写可稍后重试");
    if (result.status === "blocked") return blockedVerification(result.reason ?? "可信身份认证已阻止该补写");
    if (result.status && result.status !== "allowed") return retryableVerification("可信身份认证状态未知，补写可稍后重试");

    const currentSeat = canonicalSeat(result.seat ?? target.actor.seat);
    if (!currentSeat || currentSeat !== target.actor.seat) {
      return blockedVerification(`席位/角色变化：原身份 ${target.actor.seat}，当前核验 ${result.seat ?? "缺失"}，不得沿用历史权限`);
    }
    const identity = result.identity;
    if (!identity || typeof identity !== "object") return retryableVerification("可信身份认证结果缺 identity，认证不可用");
    if (identity.verified !== true) return blockedVerification("当前身份未验证或授权已撤销，不得沿用历史权限");
    if (identity.expiresAt != null && identity.expiresAt <= requestedAt) return blockedVerification("当前身份验证已过期，不得沿用历史权限");
    if (!validVerifier(identity.verifier)) return retryableVerification("可信身份认证结果缺有效 verifier，认证不可用");
    const originalSubject = target.actor.identity.subjectId;
    const currentSubject = stringField(identity.subjectId);
    if (originalSubject && !currentSubject) return blockedVerification("当前身份缺主体标识，不能排除席位角色变化");
    if (originalSubject && currentSubject && originalSubject !== currentSubject) {
      return blockedVerification("身份主体变化或席位角色已换绑，不得沿用历史权限");
    }
    const missing = missingGrantDetails(result.grants, target.scope);
    if (missing.length) {
      const adminHint = result.grants?.admin === true ? "；admin 不能替代项目/门店/平台明细授权" : "";
      return blockedVerification(`当前席位项目/门店/平台授权不足或已撤销：${missing.join("、")}${adminHint}`);
    }
    return {
      ok: true,
      actor: {
        seat: target.actor.seat,
        accountAlias: target.actor.accountAlias,
        identity: {
          verified: true,
          verifier: identity.verifier,
          subjectId: currentSubject || undefined,
          verifiedAt: identity.verifiedAt ?? requestedAt,
          expiresAt: identity.expiresAt,
        },
      },
    };
  }

  function clearKnowledgeAuthState(entry: H48KnowledgeOutboxEntry) {
    delete entry.authState;
    delete entry.authReason;
    delete entry.authCheckedAt;
  }

  function markKnowledgeAuthState(entry: H48KnowledgeOutboxEntry, state: "retryable" | "blocked", reason: string) {
    entry.authState = state;
    entry.authReason = reason;
    entry.authCheckedAt = now();
    entry.lastError = reason;
    recordKnowledgeSyncError(entry.outboxId, reason, entry);
  }

  function knowledgePayloadWithActor(entry: H48KnowledgeOutboxEntry, actor: H48KnowledgeActor) {
    if (entry.kind === "execution") {
      const event = clone(entry.event!);
      event.actor = {...event.actor, identity: clone(actor.identity)};
      return event;
    }
    const knowledge = clone(entry.knowledge!);
    knowledge.actor = {...knowledge.actor, identity: clone(actor.identity)};
    return knowledge;
  }

  function currentRevisionNumberLabel(task: H48Subtask) {
    return `r${currentRevisionNumber(task)}`;
  }

  function knowledgeSourceRefs(task: H48Subtask, eventMessageId?: string) {
    const refs: H48KnowledgeSourceRef[] = [];
    const revision = currentRevisionNumberLabel(task);
    const add = (type: string, id: string | undefined, label: string, version?: string) => {
      if (!id || refs.some((item) => item.type === type && item.id === id && item.version === version)) return;
      refs.push({type, id, label, version});
    };
    add("h47-message", task.route?.messageId, "H47拍板来源信封");
    if (eventMessageId && eventMessageId !== task.route?.messageId) add("h47-event-message", eventMessageId, "H47当前闭环事件信封");
    for (const ref of canonicalKnowledgeRefs(task.knowledgeRefs)) {
      add("knowledge", ref.knowledgeId, "上一轮复用知识", String(ref.version));
    }
    add("claim-evidence", task.claim?.evidenceRef, "席位领取证据", task.claim ? revision : undefined);
    add("delivery-evidence", task.delivery?.evidenceRef, "席位交付回执", task.delivery ? revision : undefined);
    add("artifact", task.delivery?.artifactRef, "交付原件", task.delivery ? revision : undefined);
    add("readback-evidence", task.readback?.evidenceRef, "原件回读证据", task.readback ? revision : undefined);
    add("review-evidence", task.review?.evidenceRef, "异人复核证据", task.review ? revision : undefined);
    return refs;
  }

  function recordKnowledgeSyncError(outboxId: string, reason: string, entry?: H48KnowledgeOutboxEntry) {
    if (entry) entry.lastError = reason;
    const existing = state.knowledgeSyncErrors.find((item) => item.eventId === outboxId);
    if (existing) {
      existing.atMs = now();
      existing.reason = reason;
    } else {
      state.knowledgeSyncErrors.push({eventId: outboxId, atMs: now(), reason});
    }
    if (state.knowledgeSyncErrors.length > 100) state.knowledgeSyncErrors.splice(0, state.knowledgeSyncErrors.length - 100);
  }

  function clearKnowledgeSyncError(outboxId: string) {
    const index = state.knowledgeSyncErrors.findIndex((item) => item.eventId === outboxId);
    if (index >= 0) state.knowledgeSyncErrors.splice(index, 1);
  }

  function enqueueKnowledgeOutbox(entry: Omit<H48KnowledgeOutboxEntry, "enqueuedAt" | "attempts">) {
    if (state.knowledgeOutbox.some((item) => item.outboxId === entry.outboxId)) return;
    state.knowledgeOutbox.push({...clone(entry), enqueuedAt: now(), attempts: 0});
  }

  function writeResultStatus(result: unknown) {
    return typeof result === "object" && result !== null && "status" in result
      ? String((result as {status?: unknown}).status)
      : "";
  }

  async function flushKnowledgeOutboxInner() {
    const summary = {pending: 0, written: 0, deduped: 0, skipped: 0, failed: 0, retryable: 0, blocked: 0};
    const sink = deps.knowledgeSink;
    if (!sink) {
      summary.pending = state.knowledgeOutbox.length;
      return summary;
    }
    for (const entry of [...state.knowledgeOutbox]) {
      entry.attempts += 1;
      const verification = await verifyOutboxActor(entry);
      if (!verification.ok) {
        markKnowledgeAuthState(entry, verification.state, verification.reason);
        if (verification.state === "retryable") summary.retryable += 1;
        else summary.blocked += 1;
        continue;
      }
      clearKnowledgeAuthState(entry);
      let result: unknown;
      try {
        if (entry.kind === "execution") {
          if (!entry.event) throw new Error("知识outbox缺执行事件载荷");
          result = await sink.ingestExecutionEvent(knowledgePayloadWithActor(entry, verification.actor) as H48KnowledgeExecutionEvent);
        } else {
          if (!entry.knowledge) throw new Error("知识outbox缺复盘登记载荷");
          if (!sink.registerKnowledge) throw new Error("D知识端口缺 registerKnowledge，复盘不能落库");
          result = await sink.registerKnowledge(knowledgePayloadWithActor(entry, verification.actor) as H48KnowledgeRegistration);
        }
      } catch (error) {
        recordKnowledgeSyncError(entry.outboxId, errorText(error), entry);
        summary.failed += 1;
        continue;
      }
      const status = writeResultStatus(result);
      if (["written", "deduped", "skipped"].includes(status)) {
        const index = state.knowledgeOutbox.findIndex((item) => item.outboxId === entry.outboxId);
        if (index >= 0) state.knowledgeOutbox.splice(index, 1);
        clearKnowledgeSyncError(entry.outboxId);
        if (status === "written") summary.written += 1;
        else if (status === "deduped") summary.deduped += 1;
        else summary.skipped += 1;
      } else {
        recordKnowledgeSyncError(entry.outboxId, `D知识写入未确认：${status || "无状态返回"}`, entry);
        summary.failed += 1;
      }
    }
    summary.pending = state.knowledgeOutbox.length;
    return summary;
  }

  async function flushKnowledgeOutbox() {
    const run = knowledgeFlushChain.then(() => flushKnowledgeOutboxInner());
    knowledgeFlushChain = run.then(() => undefined, () => undefined);
    return run;
  }

  async function emitKnowledgeEvent(
    decision: H48Decision,
    task: H48Subtask,
    kind: H48KnowledgeEventKind,
    details: Record<string, unknown>,
    actorSeat?: string,
    eventMessageId?: string,
  ): Promise<void> {
    const occurredAt = now();
    const revision = currentRevisionNumber(task);
    const basis = stableStringify({
      decisionId: decision.decisionId,
      taskId: task.subtaskId,
      kind,
      revision,
      attempt: task.dispatch?.attempts ?? 0,
      details,
    });
    const eventId = `H48C:${decision.decisionId}:${task.subtaskId}:${kind}:${hashText(basis)}`;
    const event: H48KnowledgeExecutionEvent = {
      eventId,
      task: {
        decisionId: decision.decisionId,
        taskId: task.subtaskId,
        version: versionNumber(decision.version),
        operationId: `${task.key}:r${revision}`,
        sourceEventId: task.route?.messageId,
      },
      kind,
      occurredAt,
      actor: makeKnowledgeActor(actorSeat || knowledgeActorSeat(kind, decision, task), stringField(decision.scope.accountAlias), occurredAt),
      scope: {
        projectIds: [decisionProjectId(decision)],
        storeIds: decisionStoreId(decision) ? [decisionStoreId(decision)!] : [],
        channels: decision.scope.platform ? [String(decision.scope.platform)] : [],
        seats: [task.seat],
      },
      payload: redactKnowledgeValue({
        action: task.action,
        tool: task.tool,
        resource: task.resource,
        deliverable: task.deliverable,
        knowledgeRefs: clone(task.knowledgeRefs ?? []),
        taskStatus: task.status,
        decisionStatus: decision.status,
        fictional: deps.simulatedOnly !== false,
        ...details,
      }) as Record<string, unknown>,
      sourceRefs: redactKnowledgeSourceRefs(knowledgeSourceRefs(task, eventMessageId)),
      expectedRevision: revision,
    };
    enqueueKnowledgeOutbox({outboxId: eventId, kind: "execution", event});
    await flushKnowledgeOutbox();
  }

  function currentRevisionEvidenceRefs(task: H48Subtask) {
    const revision = currentRevisionNumberLabel(task);
    const refs: H48KnowledgeSourceRef[] = [];
    const add = (type: string, id: string | undefined, label: string) => {
      if (id) refs.push({type, id, label, version: revision});
    };
    add("subtask", task.subtaskId, "闭环子任务");
    add("delivery-evidence", task.delivery?.evidenceRef, "当前版席位交付回执");
    add("artifact", task.delivery?.artifactRef, "当前版交付原件");
    add("readback-evidence", task.readback?.evidenceRef, "当前版原件回读证据");
    add("review-evidence", task.review?.evidenceRef, "当前版异人复核证据");
    return refs;
  }

  function retrospectiveKnowledgeInput(decision: H48Decision, actorSeat: string): H48KnowledgeRegistration {
    const retro = decision.retro!;
    const atMs = retro.atMs;
    const allPassBy03 = decision.subtasks.every((task) => task.review?.verdict === "pass" && task.review.reviewerSeat === "03");
    const stores = decisionStoreId(decision) ? [decisionStoreId(decision)!] : [];
    const channels = decision.scope.platform ? [String(decision.scope.platform)] : [];
    const seats = [...new Set(decision.subtasks.map((task) => task.seat).concat(["03"]))];
    const evidenceRefs = decision.subtasks.flatMap((task) => currentRevisionEvidenceRefs(task));
    const uniqueRefs: H48KnowledgeSourceRef[] = [
      {type: "decision", id: decision.decisionId, label: "拍板决策", version: decision.version},
    ];
    for (const ref of evidenceRefs) {
      if (!uniqueRefs.some((item) => item.type === ref.type && item.id === ref.id && item.version === ref.version)) uniqueRefs.push(ref);
    }
    const verified = allPassBy03 && retro.sampleSufficient;
    return {
      knowledgeId: `K-${decision.decisionId}-RETRO-${decision.version.toUpperCase()}`,
      layer: "project",
      title: `${redactKnowledgeText(decision.title)} 复盘`,
      body: [
        `决策：${redactKnowledgeText(decision.title)}（${decision.decisionId} / ${decision.version}）`,
        `复盘结论：${redactKnowledgeText(retro.outcome)}`,
        `样本充分：${retro.sampleSufficient ? "是" : "否"}`,
        "证据边界：本知识只引用各子任务当前修订版的交付、原件回读和03复核证据；被退回旧版仅保留在修订审计链，不得作为新版通过证据。",
        "复用要求：第二轮任务引用本条时，必须携带 knowledgeId 与版本，并由新任务说明改变了哪个行动。",
      ].join("\n"),
      applicability: {
        projects: [decisionProjectId(decision)],
        stores,
        channels,
        seats,
        validFrom: atMs,
        conditions: "仅适用于来源证据对应的项目、门店、平台和席位范围；超出范围需新一轮复核。",
        counterexamples: retro.sampleSufficient ? "样本内未见反例；这不构成经营效果承诺。" : "样本不足，不能作为可复用结论。",
      },
      review: {
        state: verified ? "verified" : "pending",
        reviewerSeat: allPassBy03 ? "03" : undefined,
        reviewedAt: atMs,
        note: verified ? "全部子任务当前版均已由03复核通过，且复盘样本充足。" : "复盘尚缺03当前版复核或样本不足，待核。",
      },
      permission: {
        projects: [decisionProjectId(decision)],
        stores,
        channels,
        seats,
        shared: true,
      },
      sourceRefs: redactKnowledgeSourceRefs(uniqueRefs),
      actor: makeKnowledgeActor(actorSeat || retro.actorSeat || "linlan", stringField(decision.scope.accountAlias), atMs),
    };
  }

  async function emitRetrospectiveKnowledge(decision: H48Decision, actorSeat: string): Promise<void> {
    if (!decision.retro) return;
    const input = retrospectiveKnowledgeInput(decision, actorSeat);
    enqueueKnowledgeOutbox({outboxId: input.knowledgeId, kind: "knowledge", knowledge: input});
    await flushKnowledgeOutbox();
  }

  function opsRuleVersion(decision: H48Decision, task: H48Subtask) {
    return cleanId(task.ruleVersion) || stringField(decision.scope.ruleVersion) || decision.version;
  }

  function prepareOpsExecution(decision: H48Decision, task: H48Subtask, attempt: number): {spec?: H48OpsExecutionSpec; error?: string} {
    if (!task.opsProfile) return {};
    task.opsExecution = undefined;
    const atMs = now();
    const store = deps.opsExecutionStore;
    const ruleVersion = opsRuleVersion(decision, task);
    const storeNamespace = cleanId(task.groupId) || cleanId(task.route?.chatId) || cleanId(decision.scope.groupId) || "ungrouped";
    const storeKey = opsFiveStoreExecutionStoreKey(`${storeNamespace}:${ruleVersion}:${task.key}`, attempt);
    if (store) {
      let stored: unknown;
      try {
        stored = store.read(storeKey);
      } catch (error) {
        return {error: `经营执行挑战持久化读取失败：${errorText(error)}`};
      }
      if (stored !== undefined && stored !== null) {
        const validatedSpec = validateOpsFiveStoreExecutionSpec(stored);
        if (!validatedSpec.ok) return {error: `经营执行挑战持久化副本不可信，已阻断：${validatedSpec.reason}`};
        const spec = validatedSpec.value;
        const expectedTools = [...new Set([cleanId(task.tool)].filter(Boolean))];
        if (
          spec.taskId !== task.key ||
          spec.ruleVersion !== ruleVersion ||
          spec.seat !== task.seat ||
          !sameOpsFiveStoreProfile(spec.profile, task.opsProfile) ||
          stableStringify(spec.readOnlyTools) !== stableStringify(expectedTools)
        ) {
          return {error: "经营执行挑战持久化副本与当前工单或显式工具授权不符，禁止重签覆盖"};
        }
        task.opsExecution = spec;
        return {spec};
      }
    }
    const challengeId = (deps.opsChallenge ?? defaultOpsChallengeId)({
      decisionId: decision.decisionId,
      subtaskId: task.subtaskId,
      attempt,
      atMs,
    });
    const issued = issueOpsFiveStoreExecutionSpec({
      profile: task.opsProfile,
      taskId: task.key,
      seat: task.seat,
      now: atMs,
      challengeId,
      validUntilMs: numberField(decision.scope.validUntilMs),
      readOnlyTools: task.tool ? [task.tool] : [],
      ruleVersion,
    });
    if (!issued.ok) return {error: issued.reason};
    if (store) {
      try {
        store.write(storeKey, clone(issued.value));
      } catch (error) {
        return {error: `经营执行挑战持久化写入失败，禁止派发后无法幂等恢复：${errorText(error)}`};
      }
    }
    task.opsExecution = issued.value;
    return {spec: issued.value};
  }

  function opsArtifactHashUsed(artifactHash: string) {
    for (const decision of state.decisions.values()) {
      for (const item of decision.subtasks) {
        if (item.delivery?.ops?.artifactHash === artifactHash) return true;
      }
    }
    return false;
  }

  function routeIdentity(route: H48RouteEvidence) {
    return {chatId: route.chatId ?? "", contextKey: route.contextKey ?? ""};
  }

  function validateOpsEvent(payload: H48LoopPayload, task: H48Subtask, currentRoute: H48RouteEvidence): {proof?: H48OpsExecutionProof; error?: string} {
    if (!task.opsProfile || !["claim", "deliver", "readback", "review"].includes(payload.action)) return {};
    if (!task.opsExecution) return {error: "经营工单缺一次性挑战签发记录，按无法核验阻断"};
    if (task.route && (
      routeIdentity(task.route).chatId !== routeIdentity(currentRoute).chatId ||
      routeIdentity(task.route).contextKey !== routeIdentity(currentRoute).contextKey
    )) return {error: "经营回执必须回到原派单群，跨群或跨上下文不得入账"};
    const eventAtMs = typeof currentRoute.createTimeMs === "number" && Number.isFinite(currentRoute.createTimeMs) ? Math.floor(currentRoute.createTimeMs) : 0;
    if (!eventAtMs) return {error: "经营回执缺可信原群创建时间，无法判定机器切换侧，已阻断"};
    const validated = validateOpsFiveStoreEventProof(
      payload.action as "claim" | "deliver" | "readback" | "review",
      task.opsExecution,
      payload.ops,
      eventAtMs,
    );
    if (!validated.ok || !validated.proof) return {error: validated.ok ? "经营回执缺结构化证明" : validated.reason};
    const proof = validated.proof;
    if (payload.action === "deliver" || payload.action === "readback") {
      if (proof.artifactHash && payload.artifactRef !== expectedOpsArtifactRef(proof.artifactHash)) {
        return {error: "原件引用不是挑战绑定哈希的 ops-original opaque 引用，任意路径或附件引用不得入账"};
      }
    }
    if (payload.action === "deliver" && proof.artifactHash && opsArtifactHashUsed(proof.artifactHash)) {
      return {error: "挑战绑定原件哈希已被使用，复用附件或旧作业不得再次入账"};
    }
    if (payload.action === "readback" || payload.action === "review") {
      const delivered = task.delivery?.ops;
      if (delivered && (
        delivered.artifactHash !== proof.artifactHash ||
        delivered.challengeId !== proof.challengeId ||
        delivered.sourceVersion !== proof.sourceVersion ||
        delivered.businessDay !== proof.businessDay
      )) {
        return {error: "回读或复核证明与当前交付原件不一致，已阻断"};
      }
    }
    if (payload.action === "review" && !payload.evidenceRef) {
      return {error: "03经营复核缺独立证据引用"};
    }
    return {proof};
  }

  async function adaptOpsBusinessRecord(task: H48Subtask, payload: H48LoopPayload): Promise<string | undefined> {
    if (!task.opsProfile || payload.verdict !== "pass" || !task.opsExecution || !task.delivery?.ops) return undefined;
    const record = buildOpsFiveStoreBusinessRecord(task.opsExecution, task.delivery.ops, {
      evidenceRef: payload.evidenceRef ?? "",
      revision: currentRevisionNumber(task),
      authorizationId: task.approval?.approvalId ?? "",
    });
    if (!record) return deps.simulatedOnly === false ? "经营工单缺可入账经营指标，03通过不得冒充经营实绩" : undefined;
    if (deps.simulatedOnly === false && !deps.businessSink) return "真实模式缺经营入账出口，03通过不得冒充经营实绩";
    if (deps.businessSink) {
      let status = "";
      try {
        const written = await deps.businessSink.ingestOpsBusinessRecord(clone(record));
        status = typeof written === "object" && written !== null && "status" in written ? String((written as {status?: unknown}).status ?? "") : "";
      } catch (error) {
        return `经营适配入账失败：${errorText(error)}`;
      }
      if (!["written", "deduped"].includes(status)) return `经营适配入账未确认：${status || "无状态"}`;
    }
    task.businessRecord = record;
    return undefined;
  }

  function opsProfileScope(task: H48Subtask): Partial<H48ScopeCarriedFields> {
    if (!task.opsProfile) return {};
    return {
      platform: task.opsProfile.platform,
      entity: task.opsProfile.entityName,
      storeId: task.opsProfile.storeId,
      deviceId: task.opsProfile.deviceId,
    };
  }

  function subtaskBindingScope(task: H48Subtask): Partial<H48ScopeCarriedFields> {
    const out: Partial<H48ScopeCarriedFields> = {};
    if (cleanId(task.workOrderId)) out.workOrderId = cleanId(task.workOrderId);
    if (cleanId(task.ruleVersion)) out.ruleVersion = cleanId(task.ruleVersion);
    if (cleanId(task.groupId)) out.groupId = cleanId(task.groupId);
    const account = accountKeyField(task.accountKey);
    if (account) out.accountKey = account;
    return out;
  }

  async function evaluateAndDispatch(decision: H48Decision, task: H48Subtask, attempt: number): Promise<void> {
    const executedActions = decision.subtasks.filter((item) => item.dispatch?.receiptId).length;
    const opsPrepared = prepareOpsExecution(decision, task, attempt);
    if (opsPrepared.error) {
      task.status = "dispatch_blocked";
      task.dispatch = {attempts: Math.max(0, attempt - 1), lastError: opsPrepared.error};
      await emitKnowledgeEvent(decision, task, "dispatch", {
        accepted: false,
        attempt,
        error: opsPrepared.error,
        publish: decision.scope.publish === true,
      });
      return;
    }
    const taskBinding = subtaskBindingScope(task);
    const effectiveCarried = {
      ...carriedScopeFields(decision.scope, task.key, task.route, executedActions, task.action),
      ...taskBinding,
    };
    const effectiveScope = {
      ...clone(decision.scope),
      ...taskBinding,
    };
    const request: H48ApprovalRequest = {
      ...effectiveCarried,
      ...opsProfileScope(task),
      opsExecution: opsPrepared.spec,
      decisionId: decision.decisionId,
      subtaskId: task.subtaskId,
      seat: task.seat,
      action: task.action,
      knowledgeRefs: clone(task.knowledgeRefs ?? []),
      tool: task.tool,
      resource: task.resource,
      version: decision.version,
      ruleVersion: stringField(effectiveCarried.ruleVersion) ?? decision.version,
      taskStatus: task.status,
      scope: effectiveScope,
      publish: decision.scope.publish === true,
      attempt,
      atMs: now(),
    };
    let verdict: H48ApprovalVerdict;
    try {
      verdict = normalizeApprovalVerdict(await approval.evaluate(request));
    } catch (error) {
      verdict = {decision: "needs_human", reason: `B审批适配异常：${errorText(error)}`, missingScope: ["approval-contract-error"]};
    }
    const approvalDetails = {
      approvalDecision: verdict.decision,
      approvalId: "approvalId" in verdict ? verdict.approvalId : undefined,
      approvalReason: verdict.reason,
      missingScope: "missingScope" in verdict ? verdict.missingScope : undefined,
      attempt,
      publish: decision.scope.publish === true,
    };
    if (verdict.decision === "needs_human") {
      task.status = "needs_human";
      task.approval = {decision: verdict.decision, reason: verdict.reason, missingScope: verdict.missingScope};
      await emitKnowledgeEvent(decision, task, "approval", approvalDetails);
      return;
    }
    if (verdict.decision === "deny") {
      task.status = "denied";
      task.approval = {decision: verdict.decision, reason: verdict.reason};
      await emitKnowledgeEvent(decision, task, "approval", approvalDetails);
      return;
    }
    task.approval = {decision: verdict.decision, approvalId: verdict.approvalId, reason: verdict.reason};
    await emitKnowledgeEvent(decision, task, "approval", approvalDetails);
    if (!transport) {
      task.status = "dispatch_blocked";
      task.dispatch = {attempts: attempt - 1, lastError: "执行传输未注入；不能只写群消息"};
      await emitKnowledgeEvent(decision, task, "dispatch", {
        accepted: false,
        attempt,
        error: task.dispatch.lastError,
        publish: decision.scope.publish === true,
      });
      return;
    }
    let dispatchResult: {accepted: boolean; receiptId?: string; error?: string};
    try {
      dispatchResult = await transport.dispatch({
        ...effectiveCarried,
        ...opsProfileScope(task),
        opsExecution: opsPrepared.spec,
        subtaskId: task.subtaskId,
        seat: task.seat,
        action: task.action,
        // 0553 项1:shhAction 必须随派发透传——下发指令需如实写明采集动作/资源/维度,
        // 席端从实际收到的指令确定采什么怎么回;缺失则指令无目标,席端无从下手
        shhAction: task.shhAction ? clone(task.shhAction) : undefined,
        knowledgeRefs: clone(task.knowledgeRefs ?? []),
        tool: task.tool,
        resource: task.resource,
        deliverable: task.deliverable,
        idempotencyKey: task.key,
        decisionId: decision.decisionId,
        version: decision.version,
        ruleVersion: stringField(effectiveCarried.ruleVersion) ?? decision.version,
        taskStatus: task.status,
        scope: effectiveScope,
        publish: decision.scope.publish === true,
        approvalId: verdict.approvalId,
        commanderTerm: decision.commanderTerm,
        atMs: now(),
      });
    } catch (error) {
      dispatchResult = {accepted: false, error: errorText(error)};
    }
    if (dispatchResult.accepted && cleanId(dispatchResult.receiptId)) {
      task.status = "dispatched";
      task.dispatch = {attempts: attempt, receiptId: dispatchResult.receiptId};
    } else {
      task.status = "dispatch_blocked";
      task.dispatch = {attempts: attempt, lastError: dispatchResult.error ?? "执行传输未确认受理"};
    }
    await emitKnowledgeEvent(decision, task, "dispatch", {
      accepted: task.status === "dispatched",
      attempt,
      receiptId: task.dispatch.receiptId,
      error: task.dispatch.lastError,
      publish: decision.scope.publish === true,
    });
  }

  async function approveDecision(payload: H48LoopPayload, route: H48RouteEvidence): Promise<H48ConsumeResult> {
    const invalid = validateApprovalPayload(payload);
    if (invalid) return {status: "rejected", reason: invalid};
    const decisionId = cleanId(payload.decisionId);
    const key = approvalKey(payload);
    const existing = state.decisions.get(decisionId);
    if (existing) {
      if (state.approvalKeys.has(key) || canonicalDecision({
        decisionId: existing.decisionId,
        version: existing.version,
        title: existing.title,
        scope: existing.scope,
        subtasks: existing.subtasks,
      }) === canonicalDecision(payload)) {
        return {status: "deduped"};
      }
      const conflict = `决策 ${decisionId} 已存在不同版本或子任务范围，拒绝覆盖`;
      if (!existing.conflicts.includes(conflict)) existing.conflicts.push(conflict);
      return {status: "conflict", reason: conflict};
    }

    const decision: H48Decision = {
      decisionId,
      version: payload.version ?? "v1",
      title: payload.title ?? "未命名虚构决策",
      approvedBy: payload.approvedBy ?? "owner",
      commanderTerm: payload.commanderTerm ?? state.commander.term,
      scope: clone(payload.scope ?? {}),
      status: "approved",
      createdAtMs: now(),
      updatedAtMs: now(),
      subtasks: [],
      conflicts: [],
      events: [],
      reproposals: [],
    };
    state.decisions.set(decisionId, decision);
    state.approvalKeys.add(key);
    recordDecisionEvent(decision, payload, route, "accepted");

    for (const rawInput of payload.subtasks ?? []) {
      let opsProfile: H48OpsExecutionProfile | undefined;
      if (rawInput.opsProfile !== undefined) {
        const validated = validateOpsFiveStoreWorkOrder(rawInput.opsProfile, {
          seat: canonicalSeat(rawInput.seat),
          action: rawInput.action,
          tool: rawInput.tool,
          resource: rawInput.resource,
          scope: payload.scope as Record<string, unknown> | undefined,
        });
        if (!validated.ok) return {status: "rejected", reason: `子任务 ${rawInput.subtaskId} ${validated.reason}`};
        opsProfile = validated.value;
      }
      const input: H48SubtaskInput = {
        ...clone(rawInput),
        seat: canonicalSeat(rawInput.seat),
        knowledgeRefs: canonicalKnowledgeRefs(rawInput.knowledgeRefs),
        opsProfile,
      };
      const task: H48Subtask = {
        ...clone(input),
        key: businessKey(decisionId, input.subtaskId),
        decisionId,
        status: "pending",
        revisionHistory: [],
        events: [],
      };
      task.route = route;
      decision.subtasks.push(task);
      await evaluateAndDispatch(decision, task, 1);
    }
    decision.status = statusAfterDispatch(decision.subtasks);
    return decision.status === "needs_human" ? {status: "needs_human"} : {status: "accepted"};
  }

  function commanderActorValid(actorSeat: string | undefined) {
    const actor = canonicalSeat(actorSeat);
    if (!actor) return false;
    if (state.commander.commander === "linlan") return ["linlan", "owner"].includes(actor);
    return ["m06-independent", "06"].includes(actor);
  }

  function knowledgeDetailsForAction(payload: H48LoopPayload, task: H48Subtask | undefined, decision: H48Decision): Record<string, unknown> {
    if (payload.action === "claim") return {evidenceRef: payload.evidenceRef};
    if (payload.action === "deliver") {
      return {
        evidenceRef: payload.evidenceRef,
        artifactRef: payload.artifactRef,
        receiptLength: payload.receiptText?.length ?? 0,
      };
    }
    if (payload.action === "readback") {
      return {
        resultType: "artifact-readback",
        evidenceRef: payload.evidenceRef,
        artifactRef: payload.artifactRef,
        readbackLength: payload.readbackText?.length ?? 0,
      };
    }
    if (payload.action === "review") return {verdict: payload.verdict, note: payload.note, evidenceRef: payload.evidenceRef, businessRecord: task?.businessRecord};
    if (payload.action === "revoke") return {reason: payload.note ?? payload.outcome, affectedTaskStatus: task?.status};
    if (payload.action === "retrospect") return {outcome: payload.outcome, sampleSufficient: payload.sampleSufficient === true};
    if (payload.action === "reproposal") return {proposal: payload.proposal, newDecisionId: payload.newDecisionId, sourceDecisionStatus: decision.status};
    return {};
  }

  function knowledgeKindForAction(action: string): H48KnowledgeEventKind | "" {
    if (action === "claim") return "claim";
    if (action === "deliver") return "delivery";
    if (action === "readback") return "result";
    if (action === "review") return "review";
    if (action === "revoke") return "withdrawal";
    if (action === "retrospect") return "retrospective";
    if (action === "reproposal") return "proposal";
    return "";
  }

  async function applyLoopEvent(payload: H48LoopPayload, route: H48RouteEvidence): Promise<H48ConsumeResult> {
    const decision = state.decisions.get(cleanId(payload.decisionId));
    if (!decision) return {status: "rejected", reason: "业务决策不存在"};
    const key = eventKey(payload);
    if (state.eventKeys.has(key)) return {status: "deduped"};
    if (payload.commanderTerm !== state.commander.term) {
      return {status: "rejected", reason: "指挥任期过期或缺失，旧任迟到事件不得生效"};
    }
    const task = decision.subtasks.find((item) => item.subtaskId === payload.subtaskId);
    const reject = (reason: string): H48ConsumeResult => {
      if (task) recordTaskEvent(task, payload, route, "rejected", reason);
      recordDecisionEvent(decision, payload, route, "rejected", reason);
      return {status: "rejected", reason};
    };

    if (["claim", "deliver", "readback", "review"].includes(payload.action) && !task) {
      return reject("子任务不存在");
    }

    const opsValidated: {proof?: H48OpsExecutionProof; error?: string} = task ? validateOpsEvent(payload, task, route) : {};
    if (opsValidated.error) return reject(opsValidated.error);
    const opsProof = opsValidated.proof;

    if (payload.action === "claim" && task) {
      const actor = canonicalSeat(payload.actorSeat ?? payload.seat);
      if (!payload.evidenceRef) return reject("领取缺席位回执证据");
      if (actor !== task.seat || canonicalSeat(payload.seat) !== task.seat) return reject("非指定席位不得领取");
      if (task.status === "claimed" && task.claim?.evidenceRef === payload.evidenceRef) {
        state.eventKeys.add(key);
        return {status: "deduped"};
      }
      if (task.status !== "dispatched" && task.status !== "unknown") return reject("工单不在可领取阶段");
      task.status = "claimed";
      task.claim = {actorSeat: actor, evidenceRef: payload.evidenceRef, atMs: now(), messageId: route.messageId, ops: opsProof};
    } else if (payload.action === "deliver" && task) {
      const actor = canonicalSeat(payload.actorSeat ?? payload.seat);
      if (!payload.evidenceRef || !payload.artifactRef || !payload.receiptText) return reject("交付缺回执、原件引用或正文");
      if (actor !== task.seat) return reject("非认领席位不得交付");
      if (!["claimed", "executing", "unknown", "returned"].includes(task.status)) return reject("工单不在可交付阶段");
      task.status = "delivered";
      const delivery: H48DeliveryEvidence = {
        actorSeat: actor,
        evidenceRef: payload.evidenceRef,
        artifactRef: payload.artifactRef,
        receiptText: payload.receiptText,
        atMs: now(),
        messageId: route.messageId,
        ops: opsProof,
      };
      task.delivery = delivery;
      task.readback = undefined;
      task.review = undefined;
      revisionHistory(task).push({delivery});
    } else if (payload.action === "readback" && task) {
      if (!payload.evidenceRef || !payload.artifactRef || !payload.readbackText) return reject("原件回读缺证据、原件引用或正文");
      if (task.status !== "delivered") return reject("未交付不能原件回读");
      if (task.delivery?.artifactRef !== payload.artifactRef) return reject("回读原件引用与交付不一致");
      task.status = "readback";
      const readback: H48ReadbackEvidence = {
        evidenceRef: payload.evidenceRef,
        artifactRef: payload.artifactRef,
        readbackText: payload.readbackText,
        atMs: now(),
        messageId: route.messageId,
        ops: opsProof,
      };
      task.readback = readback;
      const history = revisionHistory(task);
      const currentRevision = history[history.length - 1];
      if (currentRevision) currentRevision.readback = readback;
      else history.push({readback});
    } else if (payload.action === "review" && task) {
      const reviewer = canonicalSeat(payload.reviewerSeat ?? payload.actorSeat ?? payload.seat);
      if (!reviewer || !payload.note?.trim()) return reject("复核须有复核人和意见");
      if (reviewer !== "03") return reject("异人复核必须由03执行");
      if (reviewer === task.seat || reviewer === task.claim?.actorSeat) return reject("执行人不得自审");
      if (task.status !== "readback") return reject("未原件回读不能复核");
      const verdict = payload.verdict === "return" ? "return" : payload.verdict === "pass" ? "pass" : "";
      if (!verdict) return reject("复核结论只能是 pass 或 return");
      if (verdict === "return") task.businessRecord = undefined;
      const businessError = await adaptOpsBusinessRecord(task, {...payload, verdict});
      if (businessError) return reject(businessError);
      task.status = verdict === "pass" ? "reviewed" : "returned";
      const review: H48ReviewEvidence = {reviewerSeat: reviewer, verdict, note: payload.note, evidenceRef: payload.evidenceRef, atMs: now(), messageId: route.messageId, ops: opsProof};
      task.review = review;
      const history = revisionHistory(task);
      const currentRevision = history[history.length - 1];
      if (currentRevision) currentRevision.review = review;
      else history.push({review});
    } else if (payload.action === "revoke") {
      const actor = canonicalSeat(payload.actorSeat);
      if (actor !== "owner" && !commanderActorValid(actor)) return reject("只有主理人或当班总控可撤销剩余授权");
      if (!payload.note?.trim() && !payload.outcome?.trim()) return reject("撤销须注明原因");
      for (const item of decision.subtasks) {
        if (REVOCABLE_STATUSES.has(item.status)) item.status = "revoked";
      }
      decision.status = "stopped";
    } else if (payload.action === "retrospect") {
      if (decision.retro) return reject("已有复盘结论，不得覆盖；需按再提案另起决策");
      if (!commanderActorValid(payload.actorSeat)) return reject("只有当班总控可发起复盘");
      if (!payload.outcome?.trim()) return reject("复盘缺结论");
      if (!decision.subtasks.every((item) => item.status === "reviewed")) return reject("尚有工单未完成异人复核");
      decision.retro = {
        outcome: payload.outcome,
        sampleSufficient: payload.sampleSufficient === true,
        actorSeat: payload.actorSeat,
        atMs: now(),
      };
      decision.status = "retrospected";
    } else if (payload.action === "reproposal") {
      if (!commanderActorValid(payload.actorSeat)) return reject("只有当班总控可发起再提案");
      if (decision.status !== "retrospected") return reject("未复盘不得再提案");
      if (!payload.proposal?.trim() || !payload.newDecisionId?.trim()) return reject("再提案缺新编号或内容");
      if (payload.newDecisionId === decision.decisionId) return reject("再提案必须另起独立决策编号");
      decision.reproposals.push({
        newDecisionId: payload.newDecisionId,
        proposal: payload.proposal,
        actorSeat: payload.actorSeat,
        atMs: now(),
      });
      decision.status = "reproposed";
    } else {
      return reject("未知闭环动作");
    }

    state.eventKeys.add(key);
    if (task) recordTaskEvent(task, payload, route, "accepted");
    recordDecisionEvent(decision, payload, route, "accepted");
    if (!["reproposed", "retrospected", "stopped"].includes(decision.status)) {
      if (decision.subtasks.every((item) => item.status === "reviewed")) decision.status = "reviewed";
      else if (decision.subtasks.some((item) => ["claimed", "executing", "delivered", "readback", "returned"].includes(item.status))) decision.status = "in_progress";
    }
    const kind = knowledgeKindForAction(payload.action);
    if (kind) {
      const targets = task ? [task] : ["retrospect", "reproposal", "revoke"].includes(payload.action) ? decision.subtasks : [];
      for (const item of targets) {
        await emitKnowledgeEvent(decision, item, kind, knowledgeDetailsForAction(payload, item, decision), normalizedEventActor(payload), route.messageId);
      }
    }
    if (payload.action === "retrospect") {
      await emitRetrospectiveKnowledge(decision, normalizedEventActor(payload));
    }
    return {status: "accepted"};
  }

  return {
    hasConsumedRoute(messageId: string): boolean {
      return state.routeKeys.has(`h47:${cleanId(messageId)}`);
    },

    async consumeH47(envelope: H47Envelope): Promise<H48ConsumeResult> {
      if (envelope.schema !== "h47-envelope-v1" || envelope.nonSensitive !== true || !cleanId(envelope.messageId)) {
        return {status: "rejected", reason: "H47信封格式不符"};
      }
      const routeKey = `h47:${envelope.messageId}`;
      if (state.routeKeys.has(routeKey)) return {status: "deduped"};
      state.routeKeys.add(routeKey);
      const route: H48RouteEvidence = {
        messageId: envelope.messageId,
        contextKey: envelope.contextKey,
        chatId: envelope.chatId,
        threadId: envelope.threadId ?? null,
        createTimeMs: envelope.createTime,
      };
      const payload = parseH47LoopPayload(envelope);
      if (!payload || !cleanId(payload.action) || !cleanId(payload.decisionId)) {
        const reason = "缺业务决策号或子任务号，待澄清，不生成执行工单";
        state.clarifications.push({messageId: envelope.messageId, reason, text: envelope.text.slice(0, 160), atMs: now()});
        return {status: "needs_clarification", reason};
      }
      if (payload.action === "approve") return approveDecision(payload, route);
      return applyLoopEvent(payload, route);
    },

    async retrySubtask(decisionId: string, subtaskId: string): Promise<H48ConsumeResult> {
      const decision = state.decisions.get(decisionId);
      const task = decision?.subtasks.find((item) => item.subtaskId === subtaskId);
      if (!decision || !task) return {status: "rejected", reason: "业务决策或子任务不存在"};
      if (task.dispatch?.receiptId) return {status: "deduped"};
      if (task.status === "denied") return {status: "rejected", reason: "审批已拒绝，不能绕过原判定重试"};
      if (!["pending", "needs_human", "dispatch_blocked"].includes(task.status)) {
        return {status: "rejected", reason: "工单不在可恢复派单阶段"};
      }
      const attempt = (task.dispatch?.attempts ?? 0) + 1;
      await evaluateAndDispatch(decision, task, attempt);
      if (!["retrospected", "reproposed", "reviewed"].includes(decision.status)) {
        decision.status = statusAfterDispatch(decision.subtasks);
      }
      decision.updatedAtMs = now();
      return task.status === "needs_human" ? {status: "needs_human", reason: task.approval?.reason} : {status: "accepted"};
    },

    async signalCommanderHandback(input: {atMs: number; reason: string; linlanVerified: boolean; channel: string}): Promise<H48ConsumeResult> {
      if (!input.linlanVerified || input.channel !== "prism-commander") {
        return {status: "rejected", reason: "林岚恢复必须先验证可用执行路径，未验证不得交回"};
      }
      if (state.commander.commander === "linlan") return {status: "deduped"};
      state.commander = {
        commander: "linlan",
        term: state.commander.term + 1,
        sinceMs: input.atMs,
        reason: input.reason,
        channel: input.channel,
        independentChannelVerified: true,
      };
      return {status: "accepted"};
    },

    async signalCommanderFailover(input: {atMs: number; reason: string; independentChannelVerified: boolean; channel: string}): Promise<H48ConsumeResult> {
      if (!input.independentChannelVerified || input.channel !== "06-independent-sidechat") {
        return {status: "rejected", reason: "06接管必须先验证独立旁聊通道，不得触碰06主对话"};
      }
      if (state.commander.commander === "m06-independent" && state.commander.channel === input.channel) {
        return {status: "deduped"};
      }
      state.commander = {
        commander: "m06-independent",
        term: state.commander.term + 1,
        sinceMs: input.atMs,
        reason: input.reason,
        channel: input.channel,
        independentChannelVerified: true,
      };
      return {status: "accepted"};
    },

    flushKnowledgeEvents: flushKnowledgeOutbox,
    snapshot,
    redispatchCount: () => redispatched,
    _markRedispatchedForTest(value: number) { redispatched = value; },
  };
}

export function restoreH48ExecutionLoop(snapshot: H48LoopSnapshot, deps: H48Deps = {}) {
  const copy = clone(snapshot);
  for (const decision of copy.decisions) {
    for (const task of decision.subtasks) {
      if (ACTIVE_RECOVERY_STATES.has(task.status)) {
        task.status = "unknown";
        task.needsCheck = true;
      }
    }
  }
  return createH48ExecutionLoop(deps, copy);
}

const esc = (value: unknown) => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

const taskStatusLabel: Record<H48TaskStatus, string> = {
  pending: "待审批", needs_human: "待人审", denied: "审批拒绝", dispatch_blocked: "派单受阻",
  dispatched: "已派单", claimed: "已领取", executing: "执行中", delivered: "已交付",
  readback: "原件已回读", reviewed: "异人已复核", returned: "退回补做", revoked: "已撤权", unknown: "结果待核",
};

function stageCell(done: boolean, label: string) {
  return `<td class="h48-stage ${done ? "done" : "open"}">${done ? "✓ " : "· "}${esc(label)}</td>`;
}

export function renderH48LoopBoard(snapshot: H48LoopSnapshot): string {
  const decisions = snapshot.decisions ?? [];
  const rows = decisions.map((decision) => {
    const tasks = decision.subtasks.map((task) => {
      const dispatched = !!task.dispatch?.receiptId;
      const revisions = task.revisionHistory ?? [];
      const revisionText = revisions.length
        ? `修订 ${revisions.length} 版 · ${revisions.map((revision, index) => `v${index + 1}:${revision.delivery?.artifactRef ?? "—"}`).join(" ")}`
        : "修订 0 版";
      const approvalText = task.approval?.approvalId ?? task.approval?.reason ?? "未评估";
      const dispatchText = task.dispatch?.receiptId ?? task.dispatch?.lastError ?? "未派单";
      return `<tr>
        <td><code>${esc(task.subtaskId)}</code><br><small>${esc(task.seat)} · ${esc(task.action)}</small><br><small>${esc(revisionText)}</small><br><small>审批 ${esc(approvalText)}</small><br><small>派单 ${esc(dispatchText)}</small></td>
        ${stageCell(true, "拍板")}
        ${stageCell(dispatched, dispatched ? "已派单" : taskStatusLabel[task.status])}
        ${stageCell(!!task.claim, task.claim ? "已领取" : "未领取")}
        ${stageCell(!!task.delivery, task.delivery ? "已交付" : "未交付")}
        ${stageCell(!!task.readback, task.readback ? "原件回读" : "未回读")}
        ${stageCell(!!task.review, task.review ? `${task.review.reviewerSeat}复核` : "未复核")}
        <td>${esc(taskStatusLabel[task.status])}${task.needsCheck ? "<br><small>重启后结果待核，不自动重派</small>" : ""}</td>
      </tr>`;
    }).join("");
    const repro = decision.reproposals.length
      ? decision.reproposals.map((item) => `<p>再提案 <code>${esc(item.newDecisionId)}</code>：${esc(item.proposal)}</p>`).join("")
      : "<p>再提案：未发起</p>";
    return `<article class="h48-decision">
      <header><b>${esc(decision.title)}</b> <code>${esc(decision.decisionId)}</code> <span>${esc(decision.version)}</span></header>
      <p>当班指挥：${esc(snapshot.commander.commander)} · 任期 ${snapshot.commander.term} · 决策状态 ${esc(decision.status)}</p>
      <table class="h48-table"><thead><tr><th>子任务</th><th>拍板</th><th>派单</th><th>领取</th><th>交付</th><th>原件回读</th><th>异人复核</th><th>当前状态</th></tr></thead><tbody>${tasks}</tbody></table>
      <p>复盘：${decision.retro ? esc(decision.retro.outcome) : "未复盘"}</p>${repro}
    </article>`;
  }).join("");
  const knowledgeOutbox = snapshot.knowledgeOutbox ?? [];
  const knowledgeErrors = snapshot.knowledgeSyncErrors ?? [];
  const latestKnowledgeError = knowledgeErrors[knowledgeErrors.length - 1];
  const retryableAuthCount = knowledgeOutbox.filter((entry) => entry.authState === "retryable").length;
  const blockedAuthCount = knowledgeOutbox.filter((entry) => entry.authState === "blocked").length;
  const authSummary = retryableAuthCount || blockedAuthCount ? ` · 可重试认证 ${retryableAuthCount} 条 · 需阻止 ${blockedAuthCount} 条` : "";
  const knowledgeSync = `<section class="h48-knowledge-sync"><h4>知识同步</h4>
    ${snapshot.knowledgeSinkConfigured
      ? `<p>待补写 ${knowledgeOutbox.length} 条${authSummary}${latestKnowledgeError ? ` · 最近失败：${esc(latestKnowledgeError.reason)}` : " · 暂无失败"}</p>`
      : "<p>未接入D知识端口；闭环状态只在本地，未写入飞书知识存储。</p>"}
    <p><small>本地outbox只用于恢复补写，不能把本地outbox当正式提交；飞书写入并读回确认后才清除。</small></p>
  </section>`;
  const clarifications = snapshot.clarifications.length
    ? `<section class="h48-clarifications"><h4>待澄清入口</h4>${snapshot.clarifications.map((item) => `<p><code>${esc(item.messageId)}</code> ${esc(item.reason)}</p>`).join("")}</section>`
    : "";
  return `<section class="h48-loop-board" data-h48-loop-board>
    <h3>H48 八席闭环状态</h3>
    <p class="h48-honest">虚构样例 · 禁止投产；只展示有回执证据的状态，群消息本身不等于席位执行。</p>
    ${rows || '<p class="h48-empty">尚无闭环决策。普通群消息不会自动生成执行工单。</p>'}
    ${knowledgeSync}
    ${clarifications}
  </section>`;
}
