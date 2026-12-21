export type H49SeatId = "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09" | "Dot" | "Grok";
export type H49Capability =
  | "text-inference" | "image" | "video" | "cloud-computer"
  | "browser" | "tool" | "login" | "feishu-readwrite";
export type H49QuotaState =
  | "ok" | "priority-own" | "compressed" | "critical" | "handoff"
  | "exhausted" | "unknown" | "rate-limit" | "service-unavailable" | "timeout"
  | "identity" | "permission";
export type H49QuotaErrorClass = "none" | "identity" | "permission" | "rate-limit" | "quota-exhausted" | "service-unavailable" | "timeout" | "unknown";

export interface H49Scope {
  projectIds?: string[];
  storeIds?: string[];
  channels?: string[];
  entities?: string[];
  platforms?: string[];
}

export interface H49IdentityBinding {
  subjectId: string;
  accountAlias: string;
  verifier: "lark-user" | "lark-bot" | "desktop-local" | "test-fixture";
  verifiedAt: number;
  expiresAt?: number;
}

export interface H49SeatAuthorization {
  authorizationId: string;
  authorizationVersion?: string;
  seat: H49SeatId;
  capabilities: H49Capability[];
  scope: H49Scope;
  validUntilMs?: number;
  status: "active" | "revoked" | "expired";
}

export interface H49SeatProfile {
  seat: H49SeatId;
  role: string;
  status: "active" | "pending-binding" | "unavailable";
  capabilities: H49Capability[];
  identity?: H49IdentityBinding;
  authorizations: H49SeatAuthorization[];
  boundAtMs?: number;
  source: "default" | "bound";
}

export interface H49SeatBindingInput {
  seat: H49SeatId;
  role: string;
  identity: H49IdentityBinding;
  capabilities: H49Capability[];
  authorizations: H49SeatAuthorization[];
}

export interface H49QuotaRecord {
  seat: H49SeatId;
  capability: H49Capability;
  observedAt: number;
  remainingPercent?: number | null;
  state?: H49QuotaState;
  errorClass?: H49QuotaErrorClass;
  retryAfterMs?: number;
  evidenceRef?: string;
}

export interface H49RouteTask {
  taskId: string;
  capability: H49Capability;
  requiredSeat?: H49SeatId;
  scope?: H49Scope;
  allowFallback?: boolean;
  fallbackSeats?: H49SeatId[];
  generation?: number;
  checkpointKey?: string;
}

export interface H49RouteCandidate {
  seat: H49SeatId;
  status: "eligible" | "pending-binding" | "unavailable" | "authorization-blocked" | "quota-blocked" | "retryable";
  reason?: string;
}

export type H49TaskStage = "routed" | "claimed" | "executing" | "submitted" | "readback" | "completed" | "failed" | "resumed" | "checked";
export interface H49TaskProgress {
  stage: H49TaskStage;
  generation: number;
  checkpointKey: string;
  at: number;
  note?: string;
}
export interface H49TaskEvidence {
  kind: string;
  ref: string;
  at: number;
  note?: string;
}

export interface H49RouteDecision {
  taskId: string;
  capability: H49Capability;
  status: "routed" | "pending-binding" | "authorization-blocked" | "quota-blocked" | "retryable" | "unavailable" | "deduped" | "stale-generation" | "conflict";
  seat?: H49SeatId;
  requiredSeat?: H49SeatId;
  authorizationId?: string;
  authorizationVersion?: string;
  identitySubjectId?: string;
  scope?: H49Scope;
  generation: number;
  checkpointKey: string;
  mode: "model" | "rule";
  capacityState?: H49QuotaState;
  reason?: string;
  candidates: H49RouteCandidate[];
  progress?: H49TaskProgress[];
  needsCheck?: boolean;
  needsCheckReason?: string;
  allowFallback?: boolean;
  fallbackSeats?: H49SeatId[];
  knowledgeRefs?: string[];
  evidenceChain?: H49TaskEvidence[];
}

export type H49ChannelState = "available" | "unavailable";
export interface H49CommanderDecision {
  commander: "linlan" | "m06" | "rules";
  mode: "model" | "rule";
  channel: string;
  reason: string;
  canApproveNewActions: boolean;
  term: number;
}

export interface H49TaskProgressInput {
  taskId: string;
  generation: number;
  checkpointKey?: string;
  stage: Exclude<H49TaskStage, "routed">;
  at?: number;
  note?: string;
}

export type H49ProgressResult =
  | {status: "recorded"; task: H49RouteDecision}
  | {status: "missing" | "stale-generation" | "checkpoint-mismatch"; reason?: string; task?: H49RouteDecision};

export type H49RecheckResult =
  | {status: "recorded" | "not-needed"; task: H49RouteDecision}
  | {status: "missing" | "stale-generation" | "checkpoint-mismatch" | "missing-evidence"; reason?: string; task?: H49RouteDecision};

export type H49ResumeBlockReason =
  | "missing-checkpoint" | "checkpoint-mismatch" | "seat-unbound" | "identity-changed"
  | "authorization-unavailable" | "scope-mismatch" | "capability-removed" | "quota-unavailable"
  | "provider-unavailable" | "provider-rejected" | "state-changed" | "task-terminated"
  | "already-resumed" | "resume-in-progress" | "needs-check";

export interface H49ResumeVerificationRequest {
  taskId: string;
  capability: H49Capability;
  seat: H49SeatId;
  requiredSeat?: H49SeatId;
  generation: number;
  checkpointKey: string;
  scope?: H49Scope;
  authorizationId?: string;
  authorizationVersion?: string;
  identitySubjectId?: string;
  observedAt: number;
}

export interface H49ResumeVerificationResult {
  ok: boolean;
  identitySubjectId?: string;
  authorizationId?: string;
  authorizationVersion?: string;
  scope?: H49Scope;
  capabilities?: H49Capability[];
  quotaState?: H49QuotaState;
  checkedAt?: number;
  evidenceRef?: string;
  reason?: string;
}

export interface H49ResumeVerificationReport {
  mode: "simulated" | "provider";
  checkedAt: number;
  ok: boolean;
  blockReason?: H49ResumeBlockReason;
  retryable?: boolean;
  evidenceRef?: string;
  checks: string[];
}

export interface H49ResumeResult {
  status: "resumed" | "missing" | "stale-generation" | "checkpoint-mismatch" | "blocked";
  reason?: string;
  blockReason?: H49ResumeBlockReason;
  retryable?: boolean;
  task?: H49RouteDecision;
  verification?: H49ResumeVerificationReport;
}

export interface H49ResumeAttempt {
  taskId: string;
  generation: number;
  checkpointKey: string;
  startedAt: number;
  finishedAt?: number;
  status: "in-flight" | "resumed" | "blocked";
  blockReason?: H49ResumeBlockReason;
}

export interface H49ReviewAssignmentInput {
  taskId?: string;
  executorSeat: H49SeatId;
  reviewerSeat?: H49SeatId;
}

export interface H49ReviewAssignment {
  status: "assigned" | "suspended" | "rejected";
  taskId?: string;
  executorSeat: H49SeatId;
  reviewerSeat?: H49SeatId;
  reviewerSubjectId?: string;
  independent: boolean;
  reason: string;
  checks: string[];
}

export interface H49ReviewAssignmentRecord extends H49ReviewAssignment {
  key: string;
  assignedAt: number;
  generation?: number;
  checkpointKey?: string;
}

export interface H49TeamRestoreState {
  tasks?: H49RouteDecision[];
  taskFingerprints?: Record<string, string>;
  quotas?: H49QuotaRecord[];
  commander?: H49CommanderDecision;
  reviewAssignments?: H49ReviewAssignmentRecord[];
  resumeAttempts?: H49ResumeAttempt[];
}

export interface H49TeamSchedulerDeps {
  now?: () => number;
  seats?: H49SeatProfile[];
  simulatedOnly?: boolean;
  verifyResume?: (request: H49ResumeVerificationRequest) => H49ResumeVerificationResult | Promise<H49ResumeVerificationResult>;
  restore?: H49TeamRestoreState;
}

export interface H49RuleExecutionReceipt {
  taskId: string;
  generation?: number;
  checkpointKey?: string;
  capability?: H49Capability | (string & {});
  executorSeat?: H49SeatId | (string & {});
  executorSubjectId?: string;
  scope?: H49Scope;
  result?: "accepted" | "executed" | "readback" | "degraded" | "failed" | (string & {});
  modelCalls?: number;
  evidenceRef: string;
  receiptId?: string;
  at?: number;
}

export interface H49RuleWorkOrderInput {
  taskId: string;
  capability?: H49Capability | (string & {});
  seat?: H49SeatId | (string & {});
  generation?: number;
  checkpointKey?: string;
  scope?: H49Scope;
  identitySubjectId?: string;
}

export interface H49RuleExecutionInput {
  businessDate: string;
  stores?: string[];
  channels?: string[];
  platforms?: string[];
  tasks?: string[];
  capabilities?: Array<H49Capability | (string & {})>;
  workOrders?: H49RuleWorkOrderInput[];
  executionReceipts?: H49RuleExecutionReceipt[];
}

export type H49RuleCapabilityMode = "rule" | "rule-limited" | "blocked";
export interface H49RuleCapabilityPlan {
  capability: string;
  mode: H49RuleCapabilityMode;
  plannedModelCalls: 0;
  modelCalls: number | "unknown";
  reason: string;
}

export interface H49RuleWorkOrderPlan {
  taskId: string;
  capability: string;
  mode: H49RuleCapabilityMode;
  plannedModelCalls: 0;
  modelCalls: number | "unknown";
  requiresExecutionReceipt: boolean;
  execution: {
    status: "planned" | "accepted" | "executed" | "readback" | "degraded" | "failed" | "conflict";
    modelCalls: number | "unknown";
    evidenceRef?: string;
    takenOver: boolean;
    issue?: string;
  };
  reason: string;
}

export interface H49RuleExecutionPlan {
  mode: "rule";
  plannedModelCalls: 0;
  modelCalls: number | "unknown";
  modelRequired: false;
  executionEvidence: {
    status: "planned" | "receipt-mixed";
    modelCalls: number | "unknown";
    takenOver: false;
  };
  businessDate: string;
  stores: string[];
  channels: string[];
  platforms: string[];
  tasks: string[];
  capabilities: H49RuleCapabilityPlan[];
  workOrders?: H49RuleWorkOrderPlan[];
  steps: string[];
  constraints: {
    noNewApprovals: true;
    noCustomerMessages: true;
    encryptedOutboxOnly: true;
    readbackBeforeReport: true;
  };
}

export type H49StoreChannelPhase = "02" | "standby" | "handover" | "needs-check" | "draft-only" | "deferred" | "stale" | "unknown";
export type H49StoreChannelObservation = H49RuleExecutionReceipt & {
  storeId: string;
  platform: string;
  capability: H49Capability | (string & {});
  draftOnly?: boolean;
  mode?: "execute" | "draft-only" | (string & {});
  businessDate?: string;
  lastEffectiveBusinessDay?: string;
  platformConfirmed?: boolean;
  platformConfirmedAt?: number;
  nextCycleTaskId?: string;
  nextCycleUniqueExecution?: boolean;
  nextCycleScheduledAt?: number;
  handoverStage?: string;
  handoverDirection?: string;
  submissionUnknown?: boolean;
  inFlightTask?: string;
  requireZeroModel?: boolean;
  blockageStep?: string;
  blockageReason?: string;
  // 1046C：内存不足等资源约束下的逐渠道暂缓、最近成功、未确认回传与恢复等待。
  // 主线从 ops_report/status_json 裁剪后传入；缺字段保持未知，不补零。
  deferred?: boolean;
  deferReason?: string;
  resourceHold?: string;
  lastSuccessAt?: number;
  unconfirmedReports?: number;
  waitingRecovery?: boolean;
  source?: string;
  sourceKind?: string;
};
export interface H49StoreMachineReport {
  schema?: string;
  generatedAt?: number;
  businessDate?: string;
  records?: unknown[];
}
export interface H49StoreMachineGap {
  code: string;
  message: string;
  storeId?: string;
  platform?: string;
  capability?: string;
  taskId?: string;
  source?: string;
}
export interface H49StoreChannelNextCycle {
  taskId?: string;
  scheduledAt?: number;
  uniqueExecution: boolean | "unknown";
  status: "none" | "unique" | "conflict" | "unknown";
}
export interface H49StoreChannelStatus {
  key: string;
  storeId: string;
  platform: string;
  capability: string;
  taskId: string;
  executor: string;
  executorSubjectId?: string;
  phase: H49StoreChannelPhase;
  phaseLabel: string;
  healthy: boolean;
  lastEffectiveBusinessDay: string;
  businessDate?: string;
  platformConfirmed: boolean | "unknown";
  modelCalls: number | "unknown";
  nextCycle: H49StoreChannelNextCycle;
  handover?: {stage: string; direction?: string; evidenceRef?: string};
  deferred?: {reason?: string; memoryHeld: boolean};
  lastSuccessAt?: number;
  unconfirmedReports?: number;
  waitingRecovery: boolean;
  lastEffectiveDayState: "current" | "stale" | "unknown";
  evidence: {status: string; evidenceRef?: string; receiptId?: string; at?: number; generation?: number; checkpointKey?: string};
  issues: string[];
  blockage: {step: string; label: string; reason?: string};
}
export interface H49StoreMachineStatus {
  schema: "h49-store-machine-status-v1";
  generatedAt: number;
  staleAfterMs: number;
  summary: Record<H49StoreChannelPhase | "healthy" | "rejected" | "needsCheck" | "unconfirmed" | "waitingRecovery", number>;
  rows: H49StoreChannelStatus[];
  gaps: H49StoreMachineGap[];
  stats: {records: number; accepted: number; rejected: number; conflicts: number};
}

export interface H49TeamSnapshot {
  schema: "h49-team-v1";
  simulatedOnly: boolean;
  commander?: H49CommanderDecision;
  seats: H49SeatProfile[];
  quotas: H49QuotaRecord[];
  tasks: H49RouteDecision[];
  taskFingerprints?: Record<string, string>;
  reviewAssignments?: H49ReviewAssignmentRecord[];
  resumeAttempts?: H49ResumeAttempt[];
  generatedAt: number;
}

export interface H49TeamScheduler {
  bindSeat(input: H49SeatBindingInput): {status: "bound" | "rejected"; reason?: string; seat?: H49SeatProfile};
  recordQuota(record: H49QuotaRecord): {status: "recorded" | "rejected"; reason?: string};
  revokeAuthorization(input: {seat: H49SeatId; authorizationId: string; reason?: string}): {status: "revoked" | "rejected"; reason?: string};
  setCommander(input: {linlan: H49ChannelState; m06: H49ChannelState; term?: number}): H49CommanderDecision;
  routeTask(task: H49RouteTask): Promise<H49RouteDecision>;
  recordTaskProgress(input: H49TaskProgressInput): H49ProgressResult;
  recheckTask(input: {taskId: string; generation: number; checkpointKey?: string; evidenceRef?: string; note?: string}): H49RecheckResult;
  resumeTask(input: {taskId: string; generation: number; checkpointKey: string}): Promise<H49ResumeResult>;
  assignReviewer(input: H49ReviewAssignmentInput): H49ReviewAssignment;
  snapshot(): H49TeamSnapshot;
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const cleanId = (value: unknown) => typeof value === "string" ? value.trim() : "";
const nowDefault = () => Date.now();

const ROLE_BY_SEAT: Record<H49SeatId, string> = {
  "01": "抖音社媒执行",
  "02": "门店经营主责",
  "03": "独立复核",
  "04": "小红书社媒执行",
  "05": "四平台竞品研究",
  "06": "运营统筹与备用指挥",
  "07": "投放直播增长",
  "08": "品牌营销策划",
  "09": "经营数据分析",
  Dot: "原图与视觉素材",
  Grok: "公开研究与备用方案",
};

const OLD_SEAT_ORDER: H49SeatId[] = ["01", "02", "03", "04", "05", "06", "Dot", "Grok"];
const NEW_SEAT_ORDER: H49SeatId[] = ["07", "08", "09"];
const ALL_SEATS: H49SeatId[] = [...OLD_SEAT_ORDER.slice(0, 6), ...NEW_SEAT_ORDER, ...OLD_SEAT_ORDER.slice(6)];
const CAPABILITIES: Record<H49SeatId, H49Capability[]> = {
  "01": ["text-inference", "image", "video", "tool", "feishu-readwrite"],
  "02": ["text-inference", "cloud-computer", "browser", "tool", "login", "feishu-readwrite"],
  "03": ["text-inference", "tool", "feishu-readwrite"],
  "04": ["text-inference", "image", "tool", "feishu-readwrite"],
  "05": ["text-inference", "browser", "tool", "feishu-readwrite"],
  "06": ["text-inference", "tool", "feishu-readwrite"],
  "07": [],
  "08": [],
  "09": [],
  Dot: ["text-inference", "image", "tool", "feishu-readwrite"],
  Grok: ["text-inference", "browser", "tool", "feishu-readwrite"],
};

const ALL_CAPABILITIES: H49Capability[] = ["text-inference", "image", "video", "cloud-computer", "browser", "tool", "login", "feishu-readwrite"];
const RULE_CAPABILITY_PLAN: Record<H49Capability, {mode: H49RuleCapabilityMode; reason: string}> = {
  "text-inference": {mode: "rule-limited", reason: "仅已授权模板与固定格式报表；开放归因和判断留待复核"},
  image: {mode: "blocked", reason: "图像生成需图像模型或原图程序，固定规则不代产"},
  video: {mode: "blocked", reason: "视频生成需视频模型或原程序，固定规则不代产"},
  "cloud-computer": {mode: "blocked", reason: "需02云电脑或指定执行端，固定规则不取得云端执行权"},
  browser: {mode: "rule-limited", reason: "仅已授权只读或模板页面任务；新动作仍需审批"},
  tool: {mode: "rule", reason: "本地程序、采集、去重、回查可由固定规则编排"},
  login: {mode: "blocked", reason: "不新建登录、不复制凭据；仅沿用已授权执行端会话"},
  "feishu-readwrite": {mode: "rule-limited", reason: "仅加密待回传与读回补账；不新建正式业务库、不外发未授权内容"},
};

function wildcardScope(): H49Scope {
  return {
    projectIds: ["*"],
    storeIds: ["*"],
    channels: ["*"],
    entities: ["*"],
    platforms: ["*"],
  };
}

function defaultSeatProfile(seat: H49SeatId, now: number): H49SeatProfile {
  const pending = NEW_SEAT_ORDER.includes(seat);
  const capabilities = CAPABILITIES[seat];
  return {
    seat,
    role: ROLE_BY_SEAT[seat],
    status: pending ? "pending-binding" : "active",
    capabilities: clone(capabilities),
    identity: pending ? undefined : {
      subjectId: `seat-${seat}-subject`,
      accountAlias: `seat-${seat}`,
      verifier: "test-fixture",
      verifiedAt: now,
    },
    authorizations: pending ? [] : [{
      authorizationId: `auth-${seat}-default`,
      seat,
      capabilities: clone(capabilities),
      scope: wildcardScope(),
      status: "active",
    }],
    source: "default",
  };
}

function uniqueStrings(values: (string | undefined)[] | undefined) {
  return [...new Set((values ?? []).map((value) => cleanId(value)).filter(Boolean))];
}

function scopeCovers(granted: H49Scope | undefined, required: H49Scope | undefined) {
  const dimensions: (keyof H49Scope)[] = ["projectIds", "storeIds", "channels", "entities", "platforms"];
  for (const dimension of dimensions) {
    const needed = uniqueStrings(required?.[dimension]);
    if (!needed.length) continue;
    const allowed = new Set(uniqueStrings(granted?.[dimension]));
    if (allowed.has("*")) continue;
    if (needed.some((item) => !allowed.has(item))) return false;
  }
  return true;
}

function authorizationCovers(auth: H49SeatAuthorization, capability: H49Capability, scope: H49Scope | undefined, now: number) {
  return auth.status === "active"
    && auth.capabilities.includes(capability)
    && (auth.validUntilMs == null || auth.validUntilMs > now)
    && scopeCovers(auth.scope, scope);
}

export function classifyH49QuotaError(error: {status?: number; code?: string; message?: string; kind?: string} = {}) {
  const status = error.status;
  const text = `${error.code ?? ""} ${error.message ?? ""} ${error.kind ?? ""}`.toLowerCase();
  if (status === 401 || /identity|unauthorized|auth|登录|身份/.test(text)) {
    return {class: "identity" as const, retryable: false, billingSuspected: false};
  }
  if (status === 403 || /permission|forbidden|权限/.test(text)) {
    return {class: "permission" as const, retryable: false, billingSuspected: false};
  }
  if (status === 429 || /rate.?limit|too many|频率|限流/.test(text)) {
    if (/quota|billing|balance|额度|欠费|耗尽/.test(text)) {
      return {class: "quota-exhausted" as const, retryable: false, billingSuspected: true};
    }
    return {class: "rate-limit" as const, retryable: true, billingSuspected: false};
  }
  if (/timeout|timed out|deadline/.test(text) || error.kind === "timeout") {
    return {class: "timeout" as const, retryable: true, billingSuspected: false};
  }
  if ((typeof status === "number" && status >= 500) || /service|unavailable|network|服务器|服务/.test(text)) {
    return {class: "service-unavailable" as const, retryable: true, billingSuspected: false};
  }
  return {class: "unknown" as const, retryable: true, billingSuspected: false};
}

function quotaStateFromPercent(percent: number | null | undefined): H49QuotaState {
  if (percent == null || !Number.isFinite(percent)) return "unknown";
  if (percent <= 0) return "exhausted";
  if (percent < 5) return "handoff";
  if (percent < 10) return "critical";
  if (percent < 20) return "compressed";
  if (percent < 50) return "priority-own";
  return "ok";
}

function quotaBlocks(state: H49QuotaState) {
  return ["exhausted", "identity", "permission", "rate-limit", "service-unavailable", "timeout"].includes(state);
}

const TERMINAL_H49_TASK_STAGES = new Set<H49TaskStage>(["completed", "failed"]);
function hasH49TerminalProgress(task: H49RouteDecision) {
  return (task.progress ?? []).some((item) => item.generation === task.generation && TERMINAL_H49_TASK_STAGES.has(item.stage));
}
function hasH49ResumedProgress(task: H49RouteDecision) {
  return (task.progress ?? []).some((item) => item.stage === "resumed" && item.generation === task.generation && item.checkpointKey === task.checkpointKey);
}

const H49_UNCLEAR_INFLIGHT_STAGES = new Set<H49TaskStage>(["executing", "submitted"]);
const H49_KNOWN_TASK_STAGES = new Set<H49TaskStage>(["routed", "claimed", "executing", "submitted", "readback", "completed", "failed", "resumed", "checked"]);
function hasH49UnclearInFlight(task: H49RouteDecision) {
  const progress = (task.progress ?? []).filter((item) => item.generation === task.generation && item.checkpointKey === task.checkpointKey);
  const last = progress[progress.length - 1];
  return !!last && H49_UNCLEAR_INFLIGHT_STAGES.has(last.stage);
}

export function decideH49Commander(input: {linlan: H49ChannelState; m06: H49ChannelState; term?: number}): H49CommanderDecision {
  const term = input.term ?? 1;
  if (input.linlan === "available") {
    return {commander: "linlan", mode: "model", channel: "prism-commander", reason: "林岚总控可用", canApproveNewActions: true, term};
  }
  if (input.m06 === "available") {
    return {commander: "m06", mode: "model", channel: "06-independent-sidechat", reason: "林岚不可用，06独立旁聊接管", canApproveNewActions: true, term: term + 1};
  }
  return {commander: "rules", mode: "rule", channel: "windows-fixed-rules", reason: "林岚与06专用通道均不可用，切非模型固定规则", canApproveNewActions: false, term};
}

export function planH49RuleExecution(input: H49RuleExecutionInput): H49RuleExecutionPlan {
  const requested = input.capabilities?.length
    ? [...new Set(input.capabilities.map((capability) => cleanId(capability)).filter(Boolean))]
    : ALL_CAPABILITIES;
  const capabilityPlanFor = (capability: string): {mode: H49RuleCapabilityMode; reason: string} => {
    const known = ALL_CAPABILITIES.includes(capability as H49Capability);
    if (!known) return {mode: "blocked", reason: "未知能力，固定规则不接管，需主线裁定"};
    return RULE_CAPABILITY_PLAN[capability as H49Capability];
  };
  const capabilities = requested.map((capability) => {
    const plan = capabilityPlanFor(capability);
    return {
      capability,
      mode: plan.mode,
      plannedModelCalls: 0 as const,
      modelCalls: "unknown" as const,
      reason: plan.reason,
    };
  });
  const receiptList = (input.executionReceipts ?? []).filter((receipt) => cleanId(receipt.taskId) && cleanId(receipt.evidenceRef));
  const receiptResultOk = (receipt: H49RuleExecutionReceipt) => ["accepted", "executed", "readback", "degraded", "failed"].includes(cleanId(receipt.result));
  const receiptCallsOk = (receipt: H49RuleExecutionReceipt) => typeof receipt.modelCalls === "number" && Number.isInteger(receipt.modelCalls) && receipt.modelCalls >= 0;
  const receiptContent = (receipt: H49RuleExecutionReceipt) => JSON.stringify({
    taskId: cleanId(receipt.taskId), generation: receipt.generation ?? null, checkpointKey: cleanId(receipt.checkpointKey) || null,
    capability: cleanId(receipt.capability) || null, executorSeat: cleanId(receipt.executorSeat) || null, executorSubjectId: cleanId(receipt.executorSubjectId) || null,
    scope: receipt.scope ?? null, result: cleanId(receipt.result) || null, modelCalls: receipt.modelCalls ?? null, evidenceRef: cleanId(receipt.evidenceRef),
  });
  const receiptMatches = (work: H49RuleWorkOrderInput, receipt: H49RuleExecutionReceipt) => {
    if (cleanId(receipt.taskId) !== cleanId(work.taskId)) return false;
    if (work.generation != null && receipt.generation !== work.generation) return false;
    if (work.checkpointKey && cleanId(receipt.checkpointKey) !== cleanId(work.checkpointKey)) return false;
    if (work.capability && cleanId(receipt.capability) !== cleanId(work.capability)) return false;
    if (work.seat && cleanId(receipt.executorSeat) !== cleanId(work.seat)) return false;
    if (work.identitySubjectId && cleanId(receipt.executorSubjectId) !== work.identitySubjectId) return false;
    if (work.scope && (!receipt.scope || !scopeCovers(receipt.scope, work.scope))) return false;
    return true;
  };
  const workOrders = (input.workOrders ?? []).map((work) => {
    const taskId = cleanId(work.taskId);
    const capability = cleanId(work.capability);
    const plan = capability ? capabilityPlanFor(capability) : {mode: "blocked" as const, reason: "工单缺能力，固定规则不接管"};
    const matched = receiptList.filter((receipt) => receiptMatches(work, receipt) && receiptResultOk(receipt) && receiptCallsOk(receipt));
    const byContent = new Map<string, H49RuleExecutionReceipt>();
    let conflict = false;
    for (const receipt of matched) {
      const content = receiptContent(receipt);
      const prior = byContent.get(content);
      if (!prior) byContent.set(content, receipt);
      else if (cleanId(prior.receiptId) && cleanId(receipt.receiptId) && cleanId(prior.receiptId) === cleanId(receipt.receiptId)) continue;
      if (cleanId(receipt.receiptId) && [...byContent.values()].some((item) => cleanId(item.receiptId) === cleanId(receipt.receiptId) && receiptContent(item) !== content)) conflict = true;
    }
    const unique = [...byContent.values()].sort((a, b) => (a.at ?? -Infinity) - (b.at ?? -Infinity) || cleanId(a.receiptId).localeCompare(cleanId(b.receiptId)) || receiptContent(a).localeCompare(receiptContent(b)));
    if (unique.length > 1) {
      const latest = unique[unique.length - 1];
      const previous = unique[unique.length - 2];
      if ((latest.at ?? -Infinity) === (previous.at ?? -Infinity) && receiptContent(latest) !== receiptContent(previous)) conflict = true;
    }
    const receipt = conflict ? undefined : unique[unique.length - 1];
    const result = receipt ? cleanId(receipt.result) : "";
    const calls = receipt?.modelCalls;
    const status: H49RuleWorkOrderPlan["execution"]["status"] = conflict ? "conflict" : receipt ? (calls !== undefined && calls > 0 && (result === "executed" || result === "readback") ? "degraded" : result as H49RuleWorkOrderPlan["execution"]["status"]) : "planned";
    const takenOver = !conflict && !!receipt && (status === "executed" || status === "readback") && calls === 0 && plan.mode !== "blocked";
    const evidenceRef = receipt ? cleanId(receipt.evidenceRef) : "";
    const issue = conflict ? "receipt-conflict" : receipt && calls !== undefined && calls > 0 && (result === "executed" || result === "readback") ? "nonzero-model-not-zero-pass" : undefined;
    return {
      taskId,
      capability,
      mode: plan.mode,
      plannedModelCalls: 0 as const,
      modelCalls: (receipt && receiptCallsOk(receipt) ? receipt.modelCalls : "unknown") as number | "unknown",
      requiresExecutionReceipt: true,
      execution: {
        status,
        modelCalls: (receipt && receiptCallsOk(receipt) ? receipt.modelCalls : "unknown") as number | "unknown",
        evidenceRef: evidenceRef || undefined,
        takenOver,
        issue,
      },
      reason: plan.reason,
    };
  }).filter((work) => !!work.taskId);
  const hasReceipts = (input.executionReceipts ?? []).length > 0;
  return {
    mode: "rule",
    plannedModelCalls: 0,
    modelCalls: "unknown",
    modelRequired: false,
    executionEvidence: {
      status: hasReceipts ? "receipt-mixed" : "planned",
      modelCalls: "unknown",
      takenOver: false,
    },
    businessDate: input.businessDate,
    stores: [...new Set(input.stores ?? [])],
    channels: [...new Set(input.channels ?? [])],
    platforms: [...new Set(input.platforms ?? input.channels ?? [])],
    tasks: [...new Set(input.tasks ?? [])],
    capabilities,
    workOrders: workOrders.length ? workOrders : undefined,
    steps: ["collect", "dedupe", "match-template", "check-authorization", "execute", "readback", "report", "reconcile"],
    constraints: {
      noNewApprovals: true,
      noCustomerMessages: true,
      encryptedOutboxOnly: true,
      readbackBeforeReport: true,
    },
  };
}

const STORE_PHASE_LABEL: Record<H49StoreChannelPhase, string> = {
  "02": "02主端",
  standby: "备用端",
  handover: "等待交接",
  "needs-check": "待查",
  "draft-only": "仅拟稿",
  deferred: "暂缓",
  stale: "失联/陈旧",
  unknown: "未知",
};
const STORE_ISSUE_LABEL: Record<string, string> = {
  "receipt-conflict": "回执冲突",
  "missing-evidence": "缺原件",
  "missing-evidence-time": "缺有效时间",
  "future-evidence": "时间在未来",
  "stale-evidence": "证据陈旧/失联",
  "handover-pending": "等待交接/回切证据",
  "accepted-not-executed": "已受理未执行",
  "execution-failed": "执行失败待查",
  degraded: "降级待查",
  "unknown-result": "结果未知待查",
  "submission-unknown": "提交结果待查",
  "platform-not-confirmed": "平台未确认",
  "model-calls-unknown": "模型次数未知",
  "nonzero-model-not-zero-pass": "非零模型不当零通过",
  "missing-business-day": "缺最后有效业务日",
  "unknown-executor": "执行端未知",
  "next-cycle-not-unique": "下一周期执行不唯一",
  "memory-insufficient": "内存不足暂缓",
  "channel-deferred": "渠道暂缓",
  "waiting-recovery": "等待恢复",
  "unconfirmed-reports": "未确认回传",
  "business-day-stale": "业务日非当期",
  none: "无堵点",
};
const BJ_ZONE_MS = 8 * 3600000;
const bjDay = (ms: number) => new Date(ms + BJ_ZONE_MS).toISOString().slice(0, 10);
const prevBjDay = (day: string) => new Date(Date.parse(day + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
const MEMORY_HOLD_RE = /memory|mem[_-]?held|内存|BROWSER_MEMORY_HELD/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function finiteMs(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function nonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
function storeObservationGap(code: string, message: string, extra: Partial<H49StoreMachineGap> = {}): {ok: false; gap: H49StoreMachineGap} {
  return {ok: false, gap: {code, message, ...extra}};
}
function parseH49StoreObservation(raw: unknown): {ok: true; record: H49StoreChannelObservation} | {ok: false; gap: H49StoreMachineGap} {
  if (!isPlainRecord(raw)) return storeObservationGap("invalid-record", "记录不是对象");
  const storeId = cleanId(raw.storeId);
  const platform = cleanId(raw.platform);
  const capability = cleanId(raw.capability);
  const taskId = cleanId(raw.taskId);
  if (!storeId || !platform || !capability || !taskId) {
    return storeObservationGap("invalid-record", "缺门店/渠道/能力/任务号", {storeId, platform, capability, taskId});
  }
  const evidenceRef = cleanId(raw.evidenceRef);
  if (!evidenceRef) return storeObservationGap("missing-evidence", "缺执行证据原件", {storeId, platform, capability, taskId});
  if (raw.modelCalls !== undefined && !nonNegativeInt(raw.modelCalls)) {
    return storeObservationGap("invalid-model-calls", "模型次数必须是非负整数", {storeId, platform, capability, taskId});
  }
  if (raw.at !== undefined && finiteMs(raw.at) === undefined) {
    return storeObservationGap("invalid-at", "证据时间必须是有限毫秒", {storeId, platform, capability, taskId});
  }
  if (raw.platformConfirmedAt !== undefined && finiteMs(raw.platformConfirmedAt) === undefined) {
    return storeObservationGap("invalid-platform-confirmation", "平台确认时间必须是有限毫秒", {storeId, platform, capability, taskId});
  }
  if (raw.lastSuccessAt !== undefined && finiteMs(raw.lastSuccessAt) === undefined) {
    return storeObservationGap("invalid-last-success", "最近成功时间必须是有限毫秒", {storeId, platform, capability, taskId});
  }
  if (raw.unconfirmedReports !== undefined && !nonNegativeInt(raw.unconfirmedReports)) {
    return storeObservationGap("invalid-unconfirmed", "未确认回传数必须是非负整数", {storeId, platform, capability, taskId});
  }
  if (raw.scope != null) {
    const scope = isPlainRecord(raw.scope) ? raw.scope as H49Scope : undefined;
    const coversStore = !!scope && scopeCovers(scope, {storeIds: [storeId]});
    const coversPlatform = !!scope && (scopeCovers(scope, {platforms: [platform]}) || scopeCovers(scope, {channels: [platform]}));
    if (!coversStore || !coversPlatform) {
      return storeObservationGap("scope-mismatch", "记录范围未覆盖门店/渠道", {storeId, platform, capability, taskId});
    }
  }
  const record = {...raw, storeId, platform, capability, taskId, evidenceRef} as H49StoreChannelObservation;
  return {ok: true, record};
}
function storeObservationContent(record: H49StoreChannelObservation) {
  return JSON.stringify({
    storeId: cleanId(record.storeId), platform: cleanId(record.platform), capability: cleanId(record.capability), taskId: cleanId(record.taskId),
    generation: record.generation ?? null, checkpointKey: cleanId(record.checkpointKey) || null,
    executorSeat: cleanId(record.executorSeat) || null, executorSubjectId: cleanId(record.executorSubjectId) || null,
    result: cleanId(record.result) || null, modelCalls: record.modelCalls ?? null, evidenceRef: cleanId(record.evidenceRef),
    businessDate: cleanId(record.businessDate) || null, lastEffectiveBusinessDay: cleanId(record.lastEffectiveBusinessDay) || null,
    platformConfirmed: record.platformConfirmed ?? null, platformConfirmedAt: finiteMs(record.platformConfirmedAt) ?? null,
    nextCycleTaskId: cleanId(record.nextCycleTaskId) || null, nextCycleUniqueExecution: record.nextCycleUniqueExecution ?? null,
    handoverStage: cleanId(record.handoverStage) || null, handoverDirection: cleanId(record.handoverDirection) || null,
    draftOnly: record.draftOnly === true, submissionUnknown: record.submissionUnknown === true, inFlightTask: cleanId(record.inFlightTask) || null,
    deferred: record.deferred === true, deferReason: cleanId(record.deferReason) || null,
    resourceHold: cleanId(record.resourceHold) || null, waitingRecovery: record.waitingRecovery === true,
    lastSuccessAt: finiteMs(record.lastSuccessAt) ?? null, unconfirmedReports: record.unconfirmedReports ?? null,
    source: cleanId(record.source) || cleanId(record.sourceKind) || null,
  });
}
function latestStoreObservations(records: H49StoreChannelObservation[]) {
  const byContent = new Map<string, H49StoreChannelObservation>();
  let conflict = false;
  for (const record of records) {
    const content = storeObservationContent(record);
    const prior = byContent.get(content);
    if (!prior) {
      byContent.set(content, record);
      continue;
    }
    if (cleanId(prior.receiptId) && cleanId(record.receiptId) && cleanId(prior.receiptId) === cleanId(record.receiptId)) continue;
    if (cleanId(record.receiptId) && [...byContent.values()].some((item) => cleanId(item.receiptId) === cleanId(record.receiptId) && storeObservationContent(item) !== content)) conflict = true;
  }
  const unique = [...byContent.values()].sort((a, b) => (finiteMs(a.at) ?? -Infinity) - (finiteMs(b.at) ?? -Infinity) || cleanId(a.receiptId).localeCompare(cleanId(b.receiptId)) || storeObservationContent(a).localeCompare(storeObservationContent(b)));
  if (unique.length > 1) {
    const latest = unique[unique.length - 1];
    const previous = unique[unique.length - 2];
    if ((finiteMs(latest.at) ?? -Infinity) === (finiteMs(previous.at) ?? -Infinity) && storeObservationContent(latest) !== storeObservationContent(previous)) conflict = true;
  }
  return {record: unique[unique.length - 1], conflict};
}

export function buildH49StoreMachineStatus(input: unknown, options: {now?: () => number; staleAfterMs?: number; futureSkewMs?: number} = {}): H49StoreMachineStatus {
  const now = options.now?.() ?? Date.now();
  const staleAfterMs = options.staleAfterMs ?? 30 * 60 * 1000;
  const futureSkewMs = options.futureSkewMs ?? 60 * 1000;
  const rawRecords = Array.isArray(input) ? input : isPlainRecord(input) && Array.isArray(input.records) ? input.records : null;
  const gaps: H49StoreMachineGap[] = [];
  if (!rawRecords) gaps.push({code: "invalid-report", message: "主线脱敏实测记录必须是数组或含 records 的报告"});
  const accepted: H49StoreChannelObservation[] = [];
  for (const raw of rawRecords ?? []) {
    const parsed = parseH49StoreObservation(raw);
    if (parsed.ok) accepted.push(parsed.record);
    else {
      if (isPlainRecord(raw)) parsed.gap.source = cleanId(raw.source) || cleanId(raw.sourceKind) || parsed.gap.source;
      gaps.push(parsed.gap);
    }
  }
  const groups = new Map<string, H49StoreChannelObservation[]>();
  for (const record of accepted) {
    const key = `${cleanId(record.storeId)}|${cleanId(record.platform)}|${cleanId(record.capability)}`;
    const list = groups.get(key) ?? [];
    list.push(record);
    groups.set(key, list);
  }
  const rows: H49StoreChannelStatus[] = [];
  for (const list of groups.values()) {
    const {record, conflict} = latestStoreObservations(list);
    if (!record) continue;
    const storeId = cleanId(record.storeId);
    const platform = cleanId(record.platform);
    const capability = cleanId(record.capability);
    const taskId = cleanId(record.taskId);
    const result = cleanId(record.result) || "unknown";
    const modelCalls = nonNegativeInt(record.modelCalls) ? record.modelCalls : "unknown";
    const at = finiteMs(record.at);
    const executor = cleanId(record.executorSeat) || "unknown";
    const draftOnly = record.draftOnly === true || cleanId(record.mode) === "draft-only";
    const handoverStage = cleanId(record.handoverStage);
    const platformConfirmed: boolean | "unknown" = record.platformConfirmed === false
      ? false
      : record.platformConfirmed === true || finiteMs(record.platformConfirmedAt) !== undefined || result === "readback"
        ? true
        : "unknown";
    const confirmed = platformConfirmed === true;
    const effectiveResult = result === "executed" || result === "readback";
    const lastEffectiveBusinessDay = cleanId(record.lastEffectiveBusinessDay) || (effectiveResult && confirmed ? cleanId(record.businessDate) : "");
    // 1046C：组内推导最近成功——executed/readback 且平台已确认、时间不越未来偏移；
    // 显式 lastSuccessAt 只接受不越未来偏移的有限毫秒，不补零。
    let lastSuccessAt: number | undefined;
    for (const item of list) {
      const itemAt = finiteMs(item.at);
      const itemResult = cleanId(item.result);
      const itemConfirmed = item.platformConfirmed === true || finiteMs(item.platformConfirmedAt) !== undefined || itemResult === "readback";
      const derived = itemAt !== undefined && itemAt <= now + futureSkewMs && (itemResult === "executed" || itemResult === "readback") && itemConfirmed ? itemAt : undefined;
      const explicit = finiteMs(item.lastSuccessAt);
      const candidate = Math.max(derived ?? -Infinity, explicit !== undefined && explicit <= now + futureSkewMs ? explicit : -Infinity);
      if (candidate !== -Infinity && (lastSuccessAt === undefined || candidate > lastSuccessAt)) lastSuccessAt = candidate;
    }
    // 内存不足等资源约束：deferred 标记或 deferReason/resourceHold 任一出现即逐渠道暂缓。
    const deferReason = cleanId(record.deferReason) || cleanId(record.resourceHold);
    const deferred = record.deferred === true || !!deferReason;
    const memoryHeld = MEMORY_HOLD_RE.test([deferReason, cleanId(record.blockageReason), cleanId(record.resourceHold)].join(" "));
    const waitingRecovery = record.waitingRecovery === true || deferred;
    const unconfirmedReports = nonNegativeInt(record.unconfirmedReports) ? record.unconfirmedReports : undefined;
    const expectedBusinessDay = prevBjDay(bjDay(now));
    const lastEffectiveDayState: H49StoreChannelStatus["lastEffectiveDayState"] =
      !lastEffectiveBusinessDay ? "unknown" : lastEffectiveBusinessDay >= expectedBusinessDay ? "current" : "stale";
    const issues: string[] = [];
    if (conflict) issues.push("receipt-conflict");
    if (at == null) issues.push("missing-evidence-time");
    else if (at > now + futureSkewMs) issues.push("future-evidence");
    const stale = at != null && at <= now + futureSkewMs && now - at > staleAfterMs;
    if (stale) issues.push("stale-evidence");
    if (record.submissionUnknown === true || cleanId(record.inFlightTask)) issues.push("submission-unknown");
    if (unconfirmedReports !== undefined && unconfirmedReports > 0) issues.push("unconfirmed-reports");
    if (lastEffectiveDayState === "stale") issues.push("business-day-stale");
    if (cleanId(record.blockageStep)) issues.push(cleanId(record.blockageStep));

    let phase: H49StoreChannelPhase = "unknown";
    let healthy = false;
    if (conflict) {
      phase = "needs-check";
    } else if (at == null) {
      phase = "unknown";
    } else if (at > now + futureSkewMs) {
      phase = "needs-check";
    } else if (stale) {
      phase = "stale";
    } else if (deferred) {
      phase = "deferred";
      issues.push(memoryHeld ? "memory-insufficient" : "channel-deferred");
      if (waitingRecovery) issues.push("waiting-recovery");
    } else if (draftOnly) {
      phase = "draft-only";
      if (!confirmed) issues.push("platform-not-confirmed");
    } else if (handoverStage && /(pending|waiting|await|requested|handover)/i.test(handoverStage) && !/(completed|done|finished|closed)/i.test(handoverStage)) {
      phase = "handover";
      issues.push("handover-pending");
    } else if (result === "failed" || result === "degraded" || result === "accepted" || result === "unknown" || record.submissionUnknown === true || cleanId(record.inFlightTask)) {
      phase = "needs-check";
      if (result === "accepted") issues.push("accepted-not-executed");
      if (result === "failed") issues.push("execution-failed");
      if (result === "degraded") issues.push("degraded");
      if (result === "unknown") issues.push("unknown-result");
    } else if (effectiveResult) {
      const zeroModelRequired = capability === "collection" || record.requireZeroModel === true;
      if (zeroModelRequired && modelCalls === "unknown") issues.push("model-calls-unknown");
      if (zeroModelRequired && modelCalls !== "unknown" && modelCalls !== 0) issues.push("nonzero-model-not-zero-pass");
      if (!confirmed) issues.push("platform-not-confirmed");
      if (capability === "collection" && !lastEffectiveBusinessDay) issues.push("missing-business-day");
      if (executor === "02") phase = "02";
      else if (executor === "windows") phase = "standby";
      else {
        phase = "unknown";
        issues.push("unknown-executor");
      }
      healthy = issues.length === 0 && (phase === "02" || phase === "standby");
    } else {
      phase = "needs-check";
      issues.push("unknown-result");
    }
    const uniqueIssues = [...new Set(issues)];
    const firstIssue = uniqueIssues[0] ?? "none";
    const nextUniqueRaw = record.nextCycleUniqueExecution;
    const nextTaskId = cleanId(record.nextCycleTaskId) || undefined;
    rows.push({
      key: `${storeId}|${platform}|${capability}`,
      storeId,
      platform,
      capability,
      taskId,
      executor,
      executorSubjectId: cleanId(record.executorSubjectId) || undefined,
      phase,
      phaseLabel: STORE_PHASE_LABEL[phase],
      healthy,
      lastEffectiveBusinessDay,
      businessDate: cleanId(record.businessDate) || undefined,
      platformConfirmed,
      modelCalls,
      nextCycle: {
        taskId: nextTaskId,
        scheduledAt: finiteMs(record.nextCycleScheduledAt),
        uniqueExecution: nextUniqueRaw === true ? true : nextUniqueRaw === false ? false : "unknown",
        status: nextTaskId ? (nextUniqueRaw === false ? "conflict" : nextUniqueRaw === true ? "unique" : "unknown") : "none",
      },
      handover: handoverStage || cleanId(record.handoverDirection)
        ? {stage: handoverStage || "unknown", direction: cleanId(record.handoverDirection) || undefined, evidenceRef: cleanId(record.evidenceRef) || undefined}
        : undefined,
      deferred: deferred ? {reason: deferReason || undefined, memoryHeld} : undefined,
      lastSuccessAt,
      unconfirmedReports,
      waitingRecovery,
      lastEffectiveDayState,
      evidence: {
        status: result,
        evidenceRef: cleanId(record.evidenceRef) || undefined,
        receiptId: cleanId(record.receiptId) || undefined,
        at,
        generation: record.generation,
        checkpointKey: cleanId(record.checkpointKey) || undefined,
      },
      issues: uniqueIssues,
      blockage: {
        step: firstIssue,
        label: STORE_ISSUE_LABEL[firstIssue] ?? firstIssue,
        reason: cleanId(record.blockageReason) || deferReason || undefined,
      },
    });
  }
  rows.sort((a, b) => a.storeId.localeCompare(b.storeId) || a.platform.localeCompare(b.platform) || a.capability.localeCompare(b.capability));
  const byNextCycle = new Map<string, H49StoreChannelStatus[]>();
  for (const row of rows) {
    const task = row.nextCycle.taskId;
    if (!task) continue;
    const list = byNextCycle.get(task) ?? [];
    list.push(row);
    byNextCycle.set(task, list);
  }
  let nextCycleConflicts = 0;
  for (const [task, list] of byNextCycle) {
    const conflict = list.length > 1 || list.some((row) => row.nextCycle.uniqueExecution === false);
    if (conflict) nextCycleConflicts += 1;
    for (const row of list) {
      row.nextCycle.status = conflict ? "conflict" : list.every((item) => item.nextCycle.uniqueExecution === true) ? "unique" : "unknown";
      row.nextCycle.uniqueExecution = conflict ? false : row.nextCycle.status === "unique" ? true : "unknown";
      if (conflict) {
        if (!row.issues.includes("next-cycle-not-unique")) row.issues.push("next-cycle-not-unique");
        if (row.blockage.step === "none") row.blockage = {step: "next-cycle-not-unique", label: STORE_ISSUE_LABEL["next-cycle-not-unique"], reason: `taskId=${task}`};
      }
    }
  }
  const summary: H49StoreMachineStatus["summary"] = {healthy: 0, rejected: gaps.length, needsCheck: 0, "02": 0, standby: 0, handover: 0, "needs-check": 0, "draft-only": 0, deferred: 0, stale: 0, unknown: 0, unconfirmed: 0, waitingRecovery: 0};
  for (const row of rows) {
    summary[row.phase] += 1;
    if (row.healthy) summary.healthy += 1;
    if ((row.unconfirmedReports ?? 0) > 0) summary.unconfirmed += 1;
    if (row.waitingRecovery) summary.waitingRecovery += 1;
  }
  summary.needsCheck = rows.filter((row) => row.phase === "needs-check" || row.issues.length > 0 || row.nextCycle.status === "conflict").length;
  return {
    schema: "h49-store-machine-status-v1",
    generatedAt: now,
    staleAfterMs,
    summary,
    rows,
    gaps,
    stats: {records: rawRecords?.length ?? 0, accepted: accepted.length, rejected: gaps.length, conflicts: rows.filter((row) => row.issues.includes("receipt-conflict") || row.nextCycle.status === "conflict").length + nextCycleConflicts},
  };
}

function escapeStoreHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
export function renderH49StoreMachineStatus(status?: H49StoreMachineStatus): string {
  const esc = escapeStoreHtml;
  if (!status || status.rows.length === 0) {
    return `<section class="h49-store-machine" data-h49-store-machine>
      <h3>五店机逐渠道状态（主线脱敏实测）</h3>
      <p class="pr-muted">未接入主线脱敏实测记录；不显示健康。${status?.gaps.length ? `缺口 ${status.gaps.length} 项。` : ""}</p>
    </section>`;
  }
  const fmtMs = (ms?: number) => ms === undefined ? "—" : new Date(ms + BJ_ZONE_MS).toISOString().slice(5, 16).replace("T", " ");
  const rows = status.rows.map((row) => `<tr>
    <td>${esc(row.storeId)}</td><td>${esc(row.platform)}</td><td>${esc(row.capability)}</td>
    <td>${esc(row.taskId)}</td>
    <td>${esc(row.executor)}${row.executorSubjectId ? `/${esc(row.executorSubjectId)}` : ""}</td>
    <td>${esc(row.phaseLabel)}${row.healthy ? "" : " · 不健康"}${row.deferred?.memoryHeld ? "（内存不足）" : ""}</td>
    <td>${row.lastEffectiveBusinessDay ? esc(row.lastEffectiveBusinessDay) + (row.lastEffectiveDayState === "stale" ? "（旧数据·非当期）" : "") : "未知"}</td>
    <td>${row.platformConfirmed === true ? "已确认" : row.platformConfirmed === false ? "未确认" : "未知"}</td>
    <td>${fmtMs(row.lastSuccessAt)}</td>
    <td>${row.unconfirmedReports === undefined ? "—" : esc(String(row.unconfirmedReports))}</td>
    <td>${row.waitingRecovery ? "等待恢复" : "—"}</td>
    <td>${row.nextCycle.status === "none" ? "—" : `${row.nextCycle.status === "unique" ? "唯一执行" : row.nextCycle.status === "conflict" ? "冲突" : "待确认"}${row.nextCycle.taskId ? `:${esc(row.nextCycle.taskId)}` : ""}`}</td>
    <td>${esc(row.modelCalls)}</td>
    <td>${esc(row.blockage.label)}${row.blockage.reason ? `（${esc(row.blockage.reason)}）` : ""}${row.issues.length > 1 ? `<br><small>${esc(row.issues.join("、"))}</small>` : ""}</td>
    <td>${esc(row.evidence.evidenceRef ?? "—")}</td>
  </tr>`).join("");
  const gapSources = new Map<string, H49StoreMachineGap[]>();
  for (const gap of status.gaps) {
    const source = gap.source || "未标来源";
    const list = gapSources.get(source) ?? [];
    list.push(gap);
    gapSources.set(source, list);
  }
  const gapDetails = [...gapSources.entries()].map(([source, list]) =>
    `<p><b>${esc(source)}</b> · ${list.length} 项：${esc(list.map((g) => `${g.code}${g.taskId ? `@${g.taskId}` : ""}`).join("、"))}</p>`).join("");
  const generated = new Date(status.generatedAt + BJ_ZONE_MS).toISOString().slice(0, 16).replace("T", " ");
  return `<section class="h49-store-machine" data-h49-store-machine>
    <h3>五店机逐渠道状态（主线脱敏实测）</h3>
    <p class="pr-muted">数据生成 ${esc(generated)}（北京） · 阶段口径：02主端 · 备用端 · 等待交接 · 待查 · 仅拟稿 · 暂缓 · 失联/陈旧；内存不足逐渠道暂缓并等待恢复，旧业务日标注非当期，缺数据不补零。记录 ${status.stats.records}，有效 ${status.stats.accepted}，拒绝 ${status.stats.rejected}，冲突 ${status.stats.conflicts}；未确认回传渠道 ${status.summary.unconfirmed}，等待恢复 ${status.summary.waitingRecovery}。</p>
    <table class="hv-table"><thead><tr><th>门店</th><th>渠道</th><th>能力</th><th>工单</th><th>执行端</th><th>阶段</th><th>最后有效业务日</th><th>平台确认</th><th>最近成功</th><th>未确认回传</th><th>恢复</th><th>下一周期</th><th>模型次数</th><th>堵点</th><th>证据</th></tr></thead><tbody>${rows}</tbody></table>
    ${status.gaps.length ? `<details><summary>转换缺口 ${status.gaps.length} 项 · 按来源</summary>${gapDetails}</details>` : ""}
  </section>`;
}

export function renderH49TeamBoard(snapshot: H49TeamSnapshot): string {
  const esc = (value: unknown) => String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const statusLabel: Record<string, string> = {
    active: "已绑定", "pending-binding": "待绑定", unavailable: "不可用",
    routed: "已派单", deduped: "已去重", "stale-generation": "旧代次", conflict: "任务号冲突",
    "authorization-blocked": "授权阻断", "quota-blocked": "额度阻断",
    retryable: "可重试",
  };
  const quotaLabel: Record<string, string> = {
    ok: "正常", "priority-own": "优先本职", compressed: "压缩非必要", critical: "临界", handoff: "预备交接",
    exhausted: "明确耗尽", unknown: "余量未知", "rate-limit": "短时限流", "service-unavailable": "服务异常",
    timeout: "超时", identity: "身份异常", permission: "权限异常",
  };
  const seatRows = snapshot.seats.map((seat) => `<tr>
    <td>${esc(seat.seat)}</td><td>${esc(seat.role)}</td><td>${esc(statusLabel[seat.status] ?? seat.status)}</td>
    <td>${esc(seat.identity?.subjectId ?? "—")}</td><td>${seat.capabilities.length}</td><td>${seat.authorizations.length}</td>
  </tr>`).join("");
  const quotaRows = snapshot.quotas.map((quota) => `<tr>
    <td>${esc(quota.seat)}</td><td>${esc(quota.capability)}</td><td>${esc(quotaLabel[quota.state ?? "unknown"] ?? quota.state ?? "余量未知")}</td>
    <td>${quota.remainingPercent == null ? "未知" : `${quota.remainingPercent}%`}</td><td>${esc(quota.evidenceRef ?? "—")}</td>
  </tr>`).join("");
  const taskRows = snapshot.tasks.map((task) => `<tr>
    <td>${esc(task.taskId)}</td><td>${esc(task.capability)}</td><td>${esc(task.seat ?? "—")}</td>
    <td>${esc(task.status)}</td><td>g${task.generation}</td><td>${esc(task.checkpointKey)}</td>
    <td>${esc(task.authorizationId ?? "—")}</td><td>${esc(task.capacityState ?? "—")}</td>
    <td>${esc((task.evidenceChain ?? []).map((item) => `${item.kind}:${item.ref}${item.note ? `/${item.note}` : ""}`).join("；") || "—")}</td>
  </tr>`).join("");
  const commander = snapshot.commander
    ? `${esc(snapshot.commander.commander)} / ${esc(snapshot.commander.mode)} / 任期${snapshot.commander.term}`
    : "未注入";
  return `<section class="h49-team-board" data-h49-team-board>
    <h3>H49 十一席协作与额度状态</h3>
    <p class="pr-muted">虚构样例 · 禁止投产 · 指挥：${commander} · 规则兜底仅为规划，模型次数无实测为未知，未批准新动作</p>
    <h4>席位绑定</h4>
    <table><thead><tr><th>席位</th><th>岗位</th><th>状态</th><th>身份主体</th><th>能力数</th><th>授权数</th></tr></thead><tbody>${seatRows}</tbody></table>
    <h4>能力额度</h4>
    <table><thead><tr><th>席位</th><th>能力</th><th>状态</th><th>余量</th><th>证据</th></tr></thead><tbody>${quotaRows || "<tr><td colspan=\"5\">暂无额度回执</td></tr>"}</tbody></table>
    <h4>任务续接</h4>
    <table><thead><tr><th>任务</th><th>能力</th><th>席位</th><th>状态</th><th>代次</th><th>检查点</th><th>授权</th><th>容量</th><th>证据链</th></tr></thead><tbody>${taskRows || "<tr><td colspan=\"9\">暂无已派任务</td></tr>"}</tbody></table>
  </section>`;
}

export function createH49TeamScheduler(deps: H49TeamSchedulerDeps = {}): H49TeamScheduler {
  const now = deps.now ?? nowDefault;
  const simulatedOnly = deps.simulatedOnly !== false;
  const configured = new Map<H49SeatId, H49SeatProfile>();
  for (const profile of deps.seats ?? []) {
    if (!ALL_SEATS.includes(profile.seat)) throw new Error(`未知席位配置 ${String(profile.seat)}`);
    if (configured.has(profile.seat)) throw new Error(`席位配置重复 ${profile.seat}`);
    configured.set(profile.seat, clone(profile));
  }
  const seats = new Map<H49SeatId, H49SeatProfile>(ALL_SEATS.map((seat) => [
    seat,
    configured.get(seat) ?? defaultSeatProfile(seat, now()),
  ]));
  const quotas = new Map<string, H49QuotaRecord>();
  const tasks = new Map<string, H49RouteDecision>();
  const taskFingerprints = new Map<string, string>();
  const resumeClaims = new Map<string, {token: number}>();
  const resumeAttempts = new Map<string, H49ResumeAttempt>();
  const reviewAssignments = new Map<string, H49ReviewAssignmentRecord>();
  let resumeClaimSeq = 0;
  let commander: H49CommanderDecision | undefined;
  const restore = deps.restore ?? {};

  function identityUsable(profile: H49SeatProfile) {
    const identity = profile.identity;
    return !!identity?.subjectId && identity.verifiedAt > 0 && (identity.expiresAt == null || identity.expiresAt > now());
  }

  function quotaFor(seat: H49SeatId, capability: H49Capability) {
    const record = quotas.get(`${seat}|${capability}`);
    if (!record) return {state: "unknown" as H49QuotaState, record: undefined};
    const state = record.state ?? quotaStateFromPercent(record.remainingPercent);
    return {state, record};
  }

  function findAuthorization(profile: H49SeatProfile, capability: H49Capability, scope: H49Scope | undefined) {
    return profile.authorizations.find((auth) => authorizationCovers(auth, capability, scope, now()));
  }

  function taskFingerprint(task: H49RouteTask) {
    return JSON.stringify({
      capability: task.capability,
      requiredSeat: task.requiredSeat ?? null,
      allowFallback: task.allowFallback === true,
      fallbackSeats: [...new Set(task.fallbackSeats ?? [])],
      scope: task.scope ?? null,
    });
  }

  function localResumeCheck(task: H49RouteDecision): {ok: boolean; blockReason?: H49ResumeBlockReason; reason?: string; checks: string[]; capacityState?: H49QuotaState} {
    const checks: string[] = [];
    if (hasH49TerminalProgress(task)) {
      return {ok: false, blockReason: "task-terminated", reason: "任务已终止，旧检查点不得续跑", checks};
    }
    if (hasH49ResumedProgress(task)) {
      return {ok: false, blockReason: "already-resumed", reason: "该检查点已完成续跑，不得重复领取", checks};
    }
    if (task.needsCheck === true || hasH49UnclearInFlight(task)) {
      return {ok: false, blockReason: "needs-check", reason: task.needsCheckReason ?? "存在未回查的在途结果，先回查再续跑", checks};
    }
    if (!task.seat) return {ok: false, blockReason: "seat-unbound", reason: "任务没有可续跑席位", checks};
    const profile = seats.get(task.seat);
    if (!profile || profile.status !== "active" || !profile.identity?.subjectId) {
      return {ok: false, blockReason: "seat-unbound", reason: "原席位未绑定或已不可用", checks};
    }
    checks.push("seat-active");
    if (!identityUsable(profile)) {
      return {ok: false, blockReason: "authorization-unavailable", reason: "席位身份未验证或已过期", checks};
    }
    checks.push("identity-usable");
    if (task.identitySubjectId && profile.identity.subjectId !== task.identitySubjectId) {
      return {ok: false, blockReason: "identity-changed", reason: "席位身份主体已变化", checks};
    }
    checks.push("identity-match");
    if (!profile.capabilities.includes(task.capability)) {
      return {ok: false, blockReason: "capability-removed", reason: "席位已不再具备该能力", checks};
    }
    checks.push("capability-present");
    const authorization = profile.authorizations.find((auth) => auth.authorizationId === task.authorizationId);
    const authorizationVersion = authorization?.authorizationVersion ?? authorization?.authorizationId;
    if (!authorization || authorization.status !== "active" || (authorization.validUntilMs != null && authorization.validUntilMs <= now())
      || !authorization.capabilities.includes(task.capability) || !scopeCovers(authorization.scope, task.scope)) {
      return {ok: false, blockReason: "authorization-unavailable", reason: "原授权已撤回、过期或范围不再覆盖", checks};
    }
    if (task.authorizationVersion && authorizationVersion !== task.authorizationVersion) {
      return {ok: false, blockReason: "authorization-unavailable", reason: "原授权版本已变化，需按新版本重新派单", checks};
    }
    checks.push("authorization-scope");
    const quota = quotaFor(task.seat, task.capability);
    if (quotaBlocks(quota.state)) {
      return {ok: false, blockReason: "quota-unavailable", reason: `当前能力额度不可用：${quota.state}`, checks, capacityState: quota.state};
    }
    checks.push("quota-available");
    return {ok: true, checks, capacityState: quota.state};
  }

  function resumeRequest(task: H49RouteDecision): H49ResumeVerificationRequest {
    return {
      taskId: task.taskId,
      capability: task.capability,
      seat: task.seat as H49SeatId,
      requiredSeat: task.requiredSeat,
      generation: task.generation,
      checkpointKey: task.checkpointKey,
      scope: task.scope ? clone(task.scope) : undefined,
      authorizationId: task.authorizationId,
      authorizationVersion: task.authorizationVersion,
      identitySubjectId: task.identitySubjectId,
      observedAt: now(),
    };
  }

  function providerResumeCheck(task: H49RouteDecision, local: {checks: string[]}) {
    return async (): Promise<{ok: boolean; blockReason?: H49ResumeBlockReason; reason?: string; retryable?: boolean; evidenceRef?: string; checks: string[]}> => {
      if (!deps.verifyResume) {
        return {ok: true, checks: [...local.checks, "provider:simulated"]};
      }
      let result: H49ResumeVerificationResult;
      try {
        result = await deps.verifyResume(resumeRequest(task));
      } catch (error) {
        return {ok: false, blockReason: "provider-unavailable", reason: error instanceof Error ? error.message : String(error), retryable: true, checks: [...local.checks, "provider:error"]};
      }
      if (!result || result.ok !== true) {
        return {ok: false, blockReason: "provider-rejected", reason: result?.reason ?? "续跑复核未通过", checks: [...local.checks, "provider:rejected"]};
      }
      if (!result.identitySubjectId || result.identitySubjectId !== task.identitySubjectId) {
        return {ok: false, blockReason: "provider-rejected", reason: "续跑复核返回的身份主体不一致", checks: [...local.checks, "provider:identity-mismatch"]};
      }
      if (!result.authorizationId || result.authorizationId !== task.authorizationId) {
        return {ok: false, blockReason: "provider-rejected", reason: "续跑复核返回的授权编号不一致", checks: [...local.checks, "provider:authorization-mismatch"]};
      }
      if (task.authorizationVersion && result.authorizationVersion !== task.authorizationVersion) {
        return {ok: false, blockReason: "provider-rejected", reason: "续跑复核返回的授权版本不一致", checks: [...local.checks, "provider:version-mismatch"]};
      }
      if (task.scope && (!result.scope || !scopeCovers(result.scope, task.scope))) {
        return {ok: false, blockReason: "provider-rejected", reason: "续跑复核返回的授权范围不覆盖任务", checks: [...local.checks, "provider:scope-mismatch"]};
      }
      if (!Array.isArray(result.capabilities) || !result.capabilities.includes(task.capability)) {
        return {ok: false, blockReason: "provider-rejected", reason: "续跑复核未确认该能力仍可用", checks: [...local.checks, "provider:capability-mismatch"]};
      }
      if (result.quotaState && quotaBlocks(result.quotaState)) {
        return {ok: false, blockReason: "quota-unavailable", reason: `续跑复核额度不可用：${result.quotaState}`, checks: [...local.checks, "provider:quota-blocked"]};
      }
      return {ok: true, evidenceRef: result.evidenceRef, checks: [...local.checks, "provider:verified"]};
    };
  }

  function postResumeStateCheck(input: {taskId: string; generation: number; checkpointKey: string}, providerChecks: string[]) {
    const checks = [...providerChecks, "post-await:state-recheck"];
    const current = tasks.get(input.taskId);
    if (!current) {
      return {ok: false as const, blockReason: "state-changed" as const, reason: "任务在复核期间被移除", checks};
    }
    if (current.generation !== input.generation || current.checkpointKey !== input.checkpointKey) {
      return {ok: false as const, blockReason: "state-changed" as const, reason: "任务代次或检查点在复核期间变化", checks};
    }
    const local = localResumeCheck(current);
    if (!local.ok) {
      return {ok: false as const, blockReason: local.blockReason, reason: local.reason, checks: [...checks, ...local.checks]};
    }
    return {ok: true as const, task: current, checks: [...checks, ...local.checks]};
  }

  function candidateDecision(profile: H49SeatProfile, task: H49RouteTask): {status: H49RouteCandidate["status"]; reason?: string; authorization?: H49SeatAuthorization; capacityState?: H49QuotaState} {
    if (profile.status === "pending-binding") return {status: "pending-binding", reason: "席位未绑定独立身份，不算产能"};
    if (profile.status !== "active") return {status: "unavailable", reason: `席位状态 ${profile.status}`};
    if (!profile.capabilities.includes(task.capability)) return {status: "unavailable", reason: `席位无 ${task.capability} 能力`};
    if (!identityUsable(profile)) return {status: "authorization-blocked", reason: "席位身份未验证或已过期"};
    const authorization = findAuthorization(profile, task.capability, task.scope);
    if (!authorization) return {status: "authorization-blocked", reason: "缺少该席位自己的能力/范围授权"};
    const quota = quotaFor(profile.seat, task.capability);
    if (quotaBlocks(quota.state)) {
      if (quota.state === "identity" || quota.state === "permission") {
        return {status: "authorization-blocked", reason: `额度回执${quota.state === "identity" ? "身份" : "权限"}异常，先核验再重试`, capacityState: quota.state};
      }
      return {
        status: quota.state === "rate-limit" || quota.state === "service-unavailable" || quota.state === "timeout" ? "retryable" : "quota-blocked",
        reason: `额度/服务状态 ${quota.state}${quota.record?.evidenceRef ? `（${quota.record.evidenceRef}）` : ""}`,
        capacityState: quota.state,
      };
    }
    return {status: "eligible", authorization, capacityState: quota.state};
  }

  function routeStatusFor(candidates: H49RouteCandidate[], requiredSeat: H49SeatId | undefined, allowFallback: boolean) {
    if (candidates.some((item) => item.status === "eligible")) return "routed" as const;
    if (requiredSeat && !allowFallback && candidates.some((item) => item.status === "pending-binding")) return "pending-binding" as const;
    if (candidates.some((item) => item.status === "retryable")) return "retryable" as const;
    if (candidates.some((item) => item.status === "quota-blocked")) return "quota-blocked" as const;
    if (candidates.some((item) => item.status === "authorization-blocked")) return "authorization-blocked" as const;
    if (candidates.some((item) => item.status === "pending-binding")) return "pending-binding" as const;
    return "unavailable" as const;
  }

  function applyQuotaRecord(record: H49QuotaRecord) {
    const profile = seats.get(record.seat);
    if (!profile) return {status: "rejected" as const, reason: "未知席位"};
    if (!profile.capabilities.includes(record.capability) && profile.status !== "pending-binding") {
      return {status: "rejected" as const, reason: "席位未声明该能力"};
    }
    const state = record.state ?? (record.errorClass && record.errorClass !== "none" ? record.errorClass === "quota-exhausted" ? "exhausted" : record.errorClass : quotaStateFromPercent(record.remainingPercent));
    quotas.set(`${record.seat}|${record.capability}`, {...clone(record), observedAt: record.observedAt ?? now(), state});
    return {status: "recorded" as const};
  }

  function sanitizeRestoredTask(raw: H49RouteDecision): H49RouteDecision | undefined {
    if (!raw || typeof raw.taskId !== "string" || !cleanId(raw.taskId)) return undefined;
    if (raw.status !== "routed" || !ALL_CAPABILITIES.includes(raw.capability)) return undefined;
    if (raw.seat && !ALL_SEATS.includes(raw.seat)) return undefined;
    const generation = Number.isInteger(raw.generation) && raw.generation > 0 ? raw.generation : 1;
    const checkpointKey = cleanId(raw.checkpointKey) || `${raw.taskId}:g${generation}`;
    const progress = (Array.isArray(raw.progress) ? raw.progress : [])
      .filter((item) => item && H49_KNOWN_TASK_STAGES.has(item.stage) && item.generation === generation && item.checkpointKey === checkpointKey)
      .map((item) => ({...clone(item), at: Number.isFinite(item.at) ? item.at : now()}));
    const candidate: H49RouteDecision = {
      ...clone(raw),
      taskId: raw.taskId,
      capability: raw.capability,
      status: "routed",
      seat: raw.seat,
      requiredSeat: raw.requiredSeat,
      generation,
      checkpointKey,
      mode: raw.mode === "rule" ? "rule" : "model",
      candidates: Array.isArray(raw.candidates) ? clone(raw.candidates) : [],
      progress,
      allowFallback: raw.allowFallback === true,
      fallbackSeats: Array.isArray(raw.fallbackSeats) ? clone(raw.fallbackSeats) : [],
      evidenceChain: Array.isArray(raw.evidenceChain)
        ? raw.evidenceChain.filter((item) => item && cleanId(item.kind) && cleanId(item.ref) && Number.isFinite(item.at))
          .map((item) => ({kind: cleanId(item.kind), ref: cleanId(item.ref), at: item.at as number, note: cleanId(item.note) || undefined}))
        : undefined,
    };
    const needsCheck = raw.needsCheck === true || hasH49UnclearInFlight(candidate);
    candidate.needsCheck = needsCheck || undefined;
    candidate.needsCheckReason = needsCheck ? (raw.needsCheckReason ?? "重建后存在未回查在途结果") : undefined;
    return candidate;
  }

  commander = restore.commander ? clone(restore.commander) : commander;
  for (const record of restore.quotas ?? []) applyQuotaRecord(record);
  for (const raw of restore.tasks ?? []) {
    const restoredTask = sanitizeRestoredTask(raw);
    if (!restoredTask) continue;
    tasks.set(restoredTask.taskId, restoredTask);
    taskFingerprints.set(restoredTask.taskId, restore.taskFingerprints?.[restoredTask.taskId] ?? taskFingerprint(restoredTask));
  }
  for (const raw of restore.resumeAttempts ?? []) {
    const attempt = clone(raw);
    if (!attempt.finishedAt) {
      attempt.finishedAt = now();
      attempt.status = "blocked";
      attempt.blockReason = attempt.blockReason ?? "needs-check";
      const task = tasks.get(attempt.taskId);
      if (task && task.generation === attempt.generation && task.checkpointKey === attempt.checkpointKey) {
        task.needsCheck = true;
        task.needsCheckReason = task.needsCheckReason ?? "续跑复核在进程中断前未返回，先回查在途结果";
      }
    }
    resumeAttempts.set(attempt.taskId, attempt);
  }
  for (const record of restore.reviewAssignments ?? []) {
    if (record?.status === "assigned" && cleanId(record.key)) reviewAssignments.set(record.key, clone(record));
  }

  return {
    bindSeat(input) {
      const profile = seats.get(input.seat);
      if (!profile) return {status: "rejected", reason: "未知席位"};
      if (profile.role !== input.role) return {status: "rejected", reason: `岗位角色不符，应为 ${profile.role}`};
      if (!cleanId(input.identity?.subjectId) || !cleanId(input.identity?.accountAlias)) {
        return {status: "rejected", reason: "独立身份缺主体或账号别名"};
      }
      if (!input.capabilities.length) return {status: "rejected", reason: "待绑定席位必须声明能力"};
      if (!input.authorizations.length) return {status: "rejected", reason: "待绑定席位必须提供自己的授权记录"};
      const badCapability = input.capabilities.find((capability) => !CAPABILITIES[input.seat].includes(capability) && !NEW_SEAT_ORDER.includes(input.seat));
      if (badCapability) return {status: "rejected", reason: `席位无能力 ${badCapability}`};
      for(const auth of input.authorizations){
        if(auth.seat!==input.seat)return {status:"rejected",reason:`授权 ${auth.authorizationId} 席位不符`};
        if(auth.capabilities.some((capability)=>!input.capabilities.includes(capability)))return {status:"rejected",reason:`授权 ${auth.authorizationId} 能力超出席位声明`};
      }
      for (const other of seats.values()) {
        if (other.seat === input.seat) continue;
        if (other.status === "active" && other.identity?.subjectId === input.identity.subjectId) {
          return {status: "rejected", reason: "独立身份主体已绑定其他席位，不得复用"};
        }
        if (other.authorizations.some((auth) => input.authorizations.some((candidate) => candidate.authorizationId === auth.authorizationId))) {
          return {status: "rejected", reason: "授权编号已被其他席位使用，不得复用"};
        }
      }
      if (profile.status === "active" && profile.identity?.subjectId && profile.identity.subjectId !== input.identity.subjectId) {
        return {status: "rejected", reason: "席位已绑定独立身份，换绑需走显式接管流程"};
      }
      const bound: H49SeatProfile = {
        ...clone(profile),
        status: "active",
        capabilities: clone(input.capabilities),
        identity: clone(input.identity),
        authorizations: clone(input.authorizations),
        boundAtMs: now(),
        source: "bound",
      };
      seats.set(input.seat, bound);
      return {status: "bound", seat: clone(bound)};
    },

    recordQuota(record) {
      return applyQuotaRecord(record);
    },

    revokeAuthorization(input) {
      const profile = seats.get(input.seat);
      const authorization = profile?.authorizations.find((auth) => auth.authorizationId === input.authorizationId);
      if (!profile || !authorization) return {status: "rejected", reason: "授权不存在"};
      authorization.status = "revoked";
      return {status: "revoked"};
    },

    setCommander(input) {
      commander = decideH49Commander(input);
      return clone(commander);
    },

    async routeTask(task) {
      const generation = task.generation ?? 1;
      const checkpointKey = task.checkpointKey ?? `${task.taskId}:g${generation}`;
      const fingerprint = taskFingerprint(task);
      const existing = tasks.get(task.taskId);
      if (existing) {
        if (taskFingerprints.get(task.taskId) !== fingerprint) {
          return {...clone(existing), status: "conflict", reason: "同一任务号的能力、席位或范围发生变化，需新任务号"};
        }
        if (existing.generation > generation) {
          return {...clone(existing), status: "stale-generation", reason: "旧代次不能提交或续跑"};
        }
        if (existing.generation === generation) {
          return {...clone(existing), status: "deduped"};
        }
      }
      const orderedSeats: H49SeatId[] = [];
      if (task.requiredSeat) {
        orderedSeats.push(task.requiredSeat);
        if (task.allowFallback) orderedSeats.push(...(task.fallbackSeats ?? []).filter((seat) => seat !== task.requiredSeat));
      } else {
        orderedSeats.push(...ALL_SEATS);
      }
      const candidates: H49RouteCandidate[] = [];
      let selected: {profile: H49SeatProfile; authorization: H49SeatAuthorization; capacityState?: H49QuotaState} | undefined;
      for (const seatId of [...new Set(orderedSeats)]) {
        const profile = seats.get(seatId);
        if (!profile) {
          candidates.push({seat: seatId, status: "unavailable", reason: "未知席位"});
          continue;
        }
        const evaluated = candidateDecision(profile, task);
        candidates.push({seat: seatId, status: evaluated.status, reason: evaluated.reason});
        if (evaluated.status === "eligible" && evaluated.authorization) {
          selected = {profile, authorization: evaluated.authorization, capacityState: evaluated.capacityState};
          break;
        }
      }
      const status = routeStatusFor(candidates, task.requiredSeat, task.allowFallback === true);
      const decision: H49RouteDecision = {
        taskId: task.taskId,
        capability: task.capability,
        status,
        seat: selected?.profile.seat,
        requiredSeat: task.requiredSeat,
        authorizationId: selected?.authorization.authorizationId,
        authorizationVersion: selected?.authorization.authorizationVersion ?? selected?.authorization.authorizationId,
        identitySubjectId: selected?.profile.identity?.subjectId,
        scope: task.scope ? clone(task.scope) : undefined,
        generation,
        checkpointKey,
        mode: "model",
        capacityState: selected?.capacityState,
        reason: selected ? undefined : candidates.find((item) => item.reason)?.reason,
        candidates,
        progress: status === "routed" ? [{stage: "routed", generation, checkpointKey, at: now()}] : [],
        allowFallback: task.allowFallback === true,
        fallbackSeats: [...new Set(task.fallbackSeats ?? [])],
      };
      if (status === "routed") {
        resumeClaims.delete(task.taskId);
        tasks.set(task.taskId, clone(decision));
        taskFingerprints.set(task.taskId, fingerprint);
      }
      return decision;
    },

    recordTaskProgress(input) {
      const task = tasks.get(input.taskId);
      if (!task) return {status: "missing", reason: "任务不存在或尚未派单"};
      if (task.generation !== input.generation) {
        return {status: "stale-generation", reason: "任务代次已变化，旧进度不得写入", task: clone(task)};
      }
      if (input.checkpointKey && input.checkpointKey !== task.checkpointKey) {
        return {status: "checkpoint-mismatch", reason: "检查点不匹配，可能来自旧代次", task: clone(task)};
      }
      const checkpointKey = input.checkpointKey ?? task.checkpointKey;
      task.progress = [...(task.progress ?? []), {stage: input.stage, generation: input.generation, checkpointKey, at: input.at ?? now(), note: input.note}];
      return {status: "recorded", task: clone(task)};
    },

    recheckTask(input) {
      const task = tasks.get(input.taskId);
      if (!task) return {status: "missing", reason: "任务不存在或尚未派单"};
      if (task.generation !== input.generation) {
        return {status: "stale-generation", reason: "任务代次已变化，旧检查点不得回查", task: clone(task)};
      }
      if (input.checkpointKey && input.checkpointKey !== task.checkpointKey) {
        return {status: "checkpoint-mismatch", reason: "检查点不匹配，可能来自旧代次", task: clone(task)};
      }
      const checkpointKey = input.checkpointKey ?? task.checkpointKey;
      const needsCheck = task.needsCheck === true || hasH49UnclearInFlight(task);
      if (!needsCheck) return {status: "not-needed", task: clone(task)};
      const evidenceRef = cleanId(input.evidenceRef);
      const note = cleanId(input.note);
      if (!evidenceRef && !note) {
        return {status: "missing-evidence", reason: "回查必须提供证据引用或说明", task: clone(task)};
      }
      task.needsCheck = false;
      task.needsCheckReason = undefined;
      task.progress = [...(task.progress ?? []), {stage: "checked", generation: input.generation, checkpointKey, at: now(), note: `回查:${evidenceRef || note}${evidenceRef && note ? `:${note}` : ""}`}];
      return {status: "recorded", task: clone(task)};
    },

    async resumeTask(input) {
      const task = tasks.get(input.taskId);
      if (!task) return {status: "missing", reason: "任务不存在或尚未派单"};
      if (task.generation !== input.generation) {
        return {status: "stale-generation", reason: "任务代次已变化，旧检查点不得续跑", task: clone(task)};
      }
      const verificationMode = deps.verifyResume ? "provider" as const : "simulated" as const;
      if (!input.checkpointKey) {
        return {
          status: "blocked",
          reason: "续跑必须提供检查点",
          blockReason: "missing-checkpoint",
          task: clone(task),
          verification: {mode: verificationMode, checkedAt: now(), ok: false, blockReason: "missing-checkpoint", checks: ["checkpoint-required"]},
        };
      }
      if (input.checkpointKey !== task.checkpointKey) {
        return {
          status: "checkpoint-mismatch",
          reason: "检查点不匹配",
          blockReason: "checkpoint-mismatch",
          task: clone(task),
          verification: {mode: verificationMode, checkedAt: now(), ok: false, blockReason: "checkpoint-mismatch", checks: ["checkpoint-match"]},
        };
      }
      const local = localResumeCheck(task);
      if (!local.ok) {
        return {
          status: "blocked",
          reason: local.reason,
          blockReason: local.blockReason,
          task: clone(task),
          verification: {mode: verificationMode, checkedAt: now(), ok: false, blockReason: local.blockReason, checks: local.checks},
        };
      }
      if (resumeClaims.has(input.taskId)) {
        return {
          status: "blocked",
          reason: "该任务已有续跑复核进行中，迟到结果不得二次领取",
          blockReason: "resume-in-progress",
          retryable: true,
          task: clone(task),
          verification: {mode: verificationMode, checkedAt: now(), ok: false, blockReason: "resume-in-progress", retryable: true, checks: [...local.checks, "resume-claim:busy"]},
        };
      }
      const claim = {token: ++resumeClaimSeq};
      resumeClaims.set(input.taskId, claim);
      const attempt: H49ResumeAttempt = {taskId: input.taskId, generation: input.generation, checkpointKey: input.checkpointKey, startedAt: now(), status: "in-flight"};
      resumeAttempts.set(input.taskId, attempt);
      try {
        let provider: {ok: boolean; blockReason?: H49ResumeBlockReason; reason?: string; retryable?: boolean; evidenceRef?: string; checks: string[]};
        try {
          provider = await providerResumeCheck(task, local)();
        } catch (error) {
          provider = {ok: false, blockReason: "provider-unavailable", reason: error instanceof Error ? error.message : String(error), retryable: true, checks: [...local.checks, "provider:error"]};
        }
        if (!provider.ok) {
          return {
            status: "blocked",
            reason: provider.reason,
            blockReason: provider.blockReason,
            retryable: provider.retryable,
            task: clone(task),
            verification: {mode: verificationMode, checkedAt: now(), ok: false, blockReason: provider.blockReason, retryable: provider.retryable, evidenceRef: provider.evidenceRef, checks: provider.checks},
          };
        }
        const post = postResumeStateCheck(input, provider.checks);
        if (!post.ok) {
          return {
            status: "blocked",
            reason: post.reason,
            blockReason: post.blockReason,
            task: clone(tasks.get(input.taskId) ?? task),
            verification: {mode: verificationMode, checkedAt: now(), ok: false, blockReason: post.blockReason, evidenceRef: provider.evidenceRef, checks: post.checks},
          };
        }
        post.task.progress = [...(post.task.progress ?? []), {stage: "resumed", generation: input.generation, checkpointKey: input.checkpointKey, at: now(), note: `${verificationMode}${provider.evidenceRef ? `:${provider.evidenceRef}` : ""}`}];
        return {
          status: "resumed",
          task: clone(post.task),
          verification: {mode: verificationMode, checkedAt: now(), ok: true, evidenceRef: provider.evidenceRef, checks: post.checks},
        };
      } finally {
        const latest = tasks.get(input.taskId);
        const didResume = !!latest?.progress?.some((item) => item.stage === "resumed" && item.generation === input.generation && item.checkpointKey === input.checkpointKey);
        attempt.finishedAt = now();
        attempt.status = didResume ? "resumed" : "blocked";
        if (resumeClaims.get(input.taskId) === claim) resumeClaims.delete(input.taskId);
      }
    },

    assignReviewer(input) {
      const executor = seats.get(input.executorSeat);
      const base = {taskId: input.taskId, executorSeat: input.executorSeat, independent: false, checks: [] as string[]};
      if (!executor) return {status: "rejected" as const, ...base, reason: "执行席位未知", checks: ["executor-seat-known"]};
      if (executor.status !== "active" || !executor.identity?.subjectId) {
        return {status: "rejected" as const, ...base, reason: "执行席位未绑定或不可用", checks: ["executor-active-identity"]};
      }
      const executorSubjectId = executor.identity.subjectId;
      const key = `${input.taskId ? `task:${input.taskId}` : `seat:${input.executorSeat}`}${input.reviewerSeat ? `|reviewer:${input.reviewerSeat}` : ""}`;
      const currentTask = input.taskId ? tasks.get(input.taskId) : undefined;
      const toPublic = (record: H49ReviewAssignmentRecord): H49ReviewAssignment => ({
        status: record.status,
        taskId: record.taskId,
        executorSeat: record.executorSeat,
        reviewerSeat: record.reviewerSeat,
        reviewerSubjectId: record.reviewerSubjectId,
        independent: record.independent,
        reason: record.reason,
        checks: [...record.checks],
      });
      const stored = reviewAssignments.get(key);
      if (stored?.status === "assigned") {
        const reviewer = stored.reviewerSeat ? seats.get(stored.reviewerSeat) : undefined;
        const generationOk = !stored.taskId || !currentTask || (stored.generation === currentTask.generation && stored.checkpointKey === currentTask.checkpointKey);
        const stillValid = !!reviewer && reviewer.status === "active" && identityUsable(reviewer) && !!reviewer.identity?.subjectId
          && reviewer.identity.subjectId !== executorSubjectId
          && (reviewer.seat === "03" || reviewer.role.includes("复核"))
          && generationOk;
        if (stillValid) return toPublic(stored);
        reviewAssignments.delete(key);
      }
      const remember = (assignment: H49ReviewAssignment) => {
        if (assignment.status === "assigned" && assignment.reviewerSeat) {
          reviewAssignments.set(key, {...clone(assignment), key, assignedAt: now(), generation: currentTask?.generation, checkpointKey: currentTask?.checkpointKey});
        }
        return assignment;
      };
      const evaluate = (profile: H49SeatProfile | undefined) => {
        if (!profile) return {ok: false as const, self: false, reason: "复核席位未知", checks: ["reviewer-seat-known"]};
        if (profile.seat === input.executorSeat || (profile.identity?.subjectId && profile.identity.subjectId === executorSubjectId)) {
          return {ok: false as const, self: true, reason: "执行人不得自审", checks: ["reviewer-independent"]};
        }
        if (!(profile.seat === "03" || profile.role.includes("复核"))) {
          return {ok: false as const, self: false, reason: "席位不具备独立复核岗位", checks: ["reviewer-role-qualified"]};
        }
        if (profile.status !== "active" || !profile.identity?.subjectId || !identityUsable(profile)) {
          return {ok: false as const, self: false, reason: "复核席位未绑定或身份不可用", checks: ["reviewer-active-identity"]};
        }
        return {ok: true as const, profile, checks: ["reviewer-not-executor", "reviewer-subject-different", "reviewer-role-qualified", "reviewer-identity-verified"]};
      };
      if (input.reviewerSeat) {
        const evaluated = evaluate(seats.get(input.reviewerSeat));
        if (evaluated.self) return {status: "rejected" as const, ...base, reason: evaluated.reason, checks: evaluated.checks};
        if (!evaluated.ok) return {status: "suspended" as const, ...base, reason: evaluated.reason, checks: evaluated.checks};
        return remember({status: "assigned" as const, ...base, reviewerSeat: evaluated.profile.seat, reviewerSubjectId: evaluated.profile.identity?.subjectId, independent: true, reason: "已指定独立复核人", checks: evaluated.checks});
      }
      const preferred: H49SeatId[] = ["03", ...ALL_SEATS.filter((seat) => seat !== "03" && (seats.get(seat)?.role.includes("复核") ?? false))];
      let sawSelf = false;
      for (const seat of preferred) {
        const profile = seats.get(seat);
        if (!profile) continue;
        if (profile.seat === input.executorSeat || (profile.identity?.subjectId && profile.identity.subjectId === executorSubjectId)) {
          sawSelf = true;
          continue;
        }
        const evaluated = evaluate(profile);
        if (evaluated.ok) {
          return remember({status: "assigned" as const, ...base, reviewerSeat: evaluated.profile.seat, reviewerSubjectId: evaluated.profile.identity?.subjectId, independent: true, reason: "03优先，失效时交独立合格复核人", checks: evaluated.checks});
        }
      }
      return {status: "suspended" as const, ...base, reason: sawSelf ? "执行人不得自审，且无其他合格独立复核人" : "无合格独立复核人，复核挂起", checks: ["reviewer-scan-complete"]};
    },

    snapshot() {
      return {
        schema: "h49-team-v1",
        simulatedOnly,
        commander: commander ? clone(commander) : undefined,
        seats: [...seats.values()].map((seat) => clone(seat)),
        quotas: [...quotas.values()].map((quota) => clone(quota)),
        tasks: [...tasks.values()].map((task) => clone(task)),
        taskFingerprints: Object.fromEntries(taskFingerprints),
        reviewAssignments: [...reviewAssignments.values()].map((record) => clone(record)),
        resumeAttempts: [...resumeAttempts.values()].map((attempt) => clone(attempt)),
        generatedAt: now(),
      };
    },
  };
}

export function restoreH49TeamScheduler(snapshot: H49TeamSnapshot, deps: H49TeamSchedulerDeps = {}): H49TeamScheduler {
  if (!snapshot || snapshot.schema !== "h49-team-v1") throw new Error("不支持的 H49 快照格式");
  return createH49TeamScheduler({
    ...deps,
    seats: deps.seats ?? snapshot.seats,
    simulatedOnly: deps.simulatedOnly ?? snapshot.simulatedOnly,
    restore: {
      tasks: snapshot.tasks,
      taskFingerprints: snapshot.taskFingerprints,
      quotas: snapshot.quotas,
      commander: snapshot.commander,
      reviewAssignments: snapshot.reviewAssignments,
      resumeAttempts: snapshot.resumeAttempts,
    },
  });
}
