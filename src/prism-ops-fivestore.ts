// R76-1222-F02 五店机经营工单执行契约。
// 只做结构化核验与经营适配数据契约：不路由、不调度、不直接触达设备；
// 传输由 F01/宿主注入，原件索引由授权执行端生成。未知或无法证明一律阻断。

import {
  canonicalOpsMachineId,
  normalizeOpsMachineTransition,
  opsMachineIdIsGeneric,
  opsMachineSideById,
  validateOpsMachineExecutionTiming,
  type OpsMachineHandoffTransition,
} from "./prism-ops-machine-handoff";

export const OPS_FIVESTORE_PROFILE_SCHEMA = "ops-fivestore-profile-v2";
export const OPS_FIVESTORE_EXECUTION_SCHEMA = "ops-fivestore-execution-v2";
export const OPS_FIVESTORE_PROOF_SCHEMA = "ops-fivestore-proof-v2";
export const OPS_FIVESTORE_BUSINESS_SCHEMA = "ops-fivestore-business-record-v2";
export const OPS_FIVESTORE_TIMEOUT_MS = 10 * 60 * 1000;
export const OPS_FIVESTORE_EXECUTOR_SEATS = ["02", "07", "08", "09"] as const;
export const OPS_FIVESTORE_READONLY_TOOLS = ["desktop_ui_tree", "desktop_screenshot", "desktop_browser"] as const;

const EXECUTOR_SEATS = new Set<string>(OPS_FIVESTORE_EXECUTOR_SEATS);
const READONLY_TOOLS = new Set<string>(OPS_FIVESTORE_READONLY_TOOLS);
const DAY_RE = /^20\d\d-\d\d-\d\d$/;
const HASH_RE = /^[a-f0-9]{64}$/i;
const FINANCE_KEY_RE = /金额|结算|资金|余额|财务|收入|成本|利润|付款|银行|流水|保证金|提现/i;
const SENSITIVE_RE = /(?:^|\D)1[3-9]\d{9}(?!\d)|sk-[\w-]{10,}|bearer\s+|密码|密钥|验证码|cookie|token|api[_ -]?key|PRIVATE KEY|身份证/i;
// 0553 项2:脱敏指标按业务域扩展——一律计数(零金额/零名称/零财务原件),
// 核销 verified/pending、评价 reviewCount、商品 product/onShelf、直播 viewer/分钟、
// 短视频 video/play、竞品 observation、转化 conversion/click;敏感财务原件不进群。
const OPS_FIVESTORE_METRIC_KEYS = new Set([
  "people", "newSaves", "newReviews",
  "verifiedCount", "pendingCount",
  "reviewCount",
  "productCount", "onShelfCount",
  "viewerCount", "liveMinutes",
  "videoCount", "playCount",
  "observationCount",
  "conversionCount", "clickCount",
  // 0653 项2c:访问量独立口径——曝光核验不再凭收藏数冒充;
  // 曝光量对齐既有报表数据源字段 people(曝光人数,单位:人);visitorCount 访问人数(单位:人);
  // 转化分母 clickCount(点击次数),分子 conversionCount(成交计数)——一律计数不报名称金额
  "visitorCount",
]);

/** 0653 项2b/2c:每类业务必需指标字段——单一真值源(consume 核验与下发指令同源)。
 * 计数类脱敏,允许合法零;缺数据即报告缺项(必需字段全缺/无关指标一律未验证)。 */
export const OPS_FIVESTORE_REQUIRED_METRICS: Record<string, string[]> = {
  exposure_verify: ["people", "visitorCount"],
  conversion: ["conversionCount", "clickCount"],
  product: ["productCount", "onShelfCount"],
  payment_verify: ["verifiedCount", "pendingCount"],
  review: ["reviewCount", "newReviews"],
  live: ["viewerCount", "liveMinutes"],
  video: ["videoCount", "playCount"],
  competitor: ["observationCount"],
  ad_placement: [],
  coverage_recover: [],
};

/** 0653 项2b:本地经营原件报表解析——真实结构形状。
 * 席端采集的本地只读原件为 JSON 报表:上下文(店/平台/业务日)+计数指标。
 * 解析仅本地只读核验用途——原件内容不进群不外发;失败原因不带原件值,防敏感泄露入账。 */
export type OpsOriginalReport = {
  storeId: string;
  platform: string;
  businessDay: string;
  metrics: Record<string, number>;
};

/** 0653 项2b:同源原件构造——席端交付的经营报表与申报指标天然同源:
 * 采集即报表,报表即原件。生产席端与本仓库测试隔离替身共用此规范形状。 */
export function buildOpsOriginalReport(input: {
  storeId: string; platform: string; businessDay: string;
  metrics: Record<string, number>;
}): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({
    schema: "ops-original-report-v1",
    storeId: input.storeId,
    platform: input.platform,
    businessDay: input.businessDay,
    metrics: input.metrics,
  }));
}

export function parseOpsOriginalReport(bytes: Uint8Array): { ok: true; report: OpsOriginalReport } | { ok: false; reason: string } {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, reason: "原件非 UTF-8 文本——不支持解析" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "原件非 JSON 报表——不支持解析" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "原件非报表对象——不支持解析" };
  }
  const obj = parsed as Record<string, unknown>;
  const metrics = obj.metrics;
  if (!metrics || typeof metrics !== "object" || Array.isArray(metrics)) {
    return { ok: false, reason: "原件缺计数指标层——不支持解析" };
  }
  const cleanMetrics: Record<string, number> = {};
  for (const [key, value] of Object.entries(metrics as Record<string, unknown>)) {
    if (typeof value === "number" && Number.isFinite(value)) cleanMetrics[key] = value;
  }
  if (!Object.keys(cleanMetrics).length) {
    return { ok: false, reason: "原件无任何有效计数指标——不支持解析" };
  }
  const storeId = typeof obj.storeId === "string" ? obj.storeId.trim() : "";
  const platform = typeof obj.platform === "string" ? obj.platform.trim() : "";
  const businessDay = typeof obj.businessDay === "string" ? obj.businessDay.trim() : "";
  if (!storeId || !platform || !businessDay) {
    return { ok: false, reason: "原件缺店/平台/业务日上下文——无法核对实际目标与日" };
  }
  return { ok: true, report: { storeId, platform, businessDay, metrics: cleanMetrics } };
}

/** 补采维度→业务域必需字段映射——coverage_recover 按目标维度套用同域口径 */
export const OPS_FIVESTORE_COVERAGE_METRICS: Record<string, string[]> = {
  "商品": ["productCount", "onShelfCount"],
  "短视频": ["videoCount", "playCount"],
  "直播": ["viewerCount", "liveMinutes"],
  "评价": ["reviewCount", "newReviews"],
  "竞品": ["observationCount"],
};
const FORBIDDEN_PROOF_KEYS = new Set([
  "path", "localpath", "filepath", "command", "cmd", "shell", "secret", "cookie", "token", "password", "apikey", "api_key",
]);
const FORBIDDEN_PROOF_KEY_RE = /(?:path|command|cmd|shell|secret|cookie|token|password|api[_-]?key|apikey)/i;
const ALLOWED_PROOF_KEYS = new Set([
  "schema", "taskId", "seat", "deviceId", "deviceAlias", "machineTransitionId", "storeId", "storeName", "entityName", "platform", "businessDay",
  "challengeId", "sourceVersion", "accessMethod", "artifactKind", "artifactHash", "artifactCapturedAtMs", "artifactBytes", "resource",
  "independentReadback", "metrics", "summary", "failure",
]);

interface Route {
  storeId: string;
  storeName: string;
  entityName: string;
  platforms: readonly string[];
}

// 与六实体十路清单保持一致；PARTYKING 两店按经营看板的分店名入账。
const ROUTES: readonly Route[] = [
  {storeId: "S1", storeName: "苏杭汇", entityName: "昆山首创奥特莱斯店", platforms: ["抖音来客", "美团经营宝"]},
  {storeId: "S2", storeName: "江南公社", entityName: "奥特莱斯店", platforms: ["抖音来客", "美团经营宝"]},
  {storeId: "S3", storeName: "海屿季", entityName: "昆山奥莱店", platforms: ["抖音来客", "美团经营宝"]},
  {storeId: "S4", storeName: "芝小官", entityName: "太仓华发广场店", platforms: ["抖音来客", "美团经营宝"]},
  {storeId: "S5", storeName: "PARTYKING星悦里", entityName: "工业园区星悦里", platforms: ["抖音来客"]},
  {storeId: "S6", storeName: "PARTYKING钜潮荟", entityName: "昆山钜潮荟", platforms: ["抖音来客"]},
];

export interface OpsFiveStoreProfile {
  schema: typeof OPS_FIVESTORE_PROFILE_SCHEMA;
  storeId: string;
  storeName: string;
  entityName: string;
  platform: string;
  businessDay: string;
  deviceId: string;
  deviceAlias: string;
  sourceVersion: string;
  machineTransition: OpsMachineHandoffTransition;
}

export interface OpsFiveStoreExecutionSpec {
  schema: typeof OPS_FIVESTORE_EXECUTION_SCHEMA;
  taskId: string;
  ruleVersion: string;
  seat: string;
  profile: OpsFiveStoreProfile;
  challengeId: string;
  issuedAtMs: number;
  expiresAtMs: number;
  readOnlyTools: string[];
  artifactRefScheme: "ops-original";
}

export type OpsFiveStoreAccessMethod = "direct-local-original" | "forwarded-attachment" | "unavailable";
export type OpsFiveStoreArtifactKind = "local-original" | "forwarded-attachment";

export interface OpsFiveStoreProof {
  schema: typeof OPS_FIVESTORE_PROOF_SCHEMA;
  taskId: string;
  seat: string;
  deviceId: string;
  deviceAlias: string;
  machineTransitionId: string;
  storeId: string;
  storeName: string;
  entityName: string;
  platform: string;
  businessDay: string;
  challengeId: string;
  sourceVersion: string;
  accessMethod?: OpsFiveStoreAccessMethod;
  artifactKind?: OpsFiveStoreArtifactKind;
  /** A00-R4-1224-0451:采集资源维度载体——05 席端按下发工单资源清单回报实际采集对象。
   * 无此字段的回执无法证明与动作业务维度关联,核验不得判过(空指标/相同挑战不构成依据)。 */
  resource?: string;
  artifactHash?: string;
  artifactCapturedAtMs?: number;
  artifactBytes?: number;
  independentReadback?: boolean;
  metrics?: Record<string, number | null>;
  summary?: string;
  failure?: string;
}

export interface OpsFiveStoreBusinessRecord {
  schema: typeof OPS_FIVESTORE_BUSINESS_SCHEMA;
  series: "ops-daily";
  store: string;
  platform: string;
  day: string;
  captured: string;
  at: number;
  people: number | null;
  newSaves: number | null;
  newReviews: number | null;
  metrics: Record<string, number | null>;
  sourceKind: "collection";
  source: "ops-fivestore-direct-local-original";
  evidenceRef: string;
  receiptId: string;
  taskId: string;
  revision: number;
  sourceVersion: string;
  artifactHash: string;
  artifactCapturedAtMs: number;
  deviceAlias: string;
  machineId: string;
  machineTransitionId: string;
  machineHandoffEvidenceRef: string;
  challengeId: string;
  authorizationId: string;
  reviewedBy: "03";
  reviewEvidenceRef: string;
}

type Result<T> = {ok: true; value: T} | {ok: false; reason: string};
type Validation<T> = {ok: true; proof?: T} | {ok: false; reason: string};

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function text(value: unknown, max = 160) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : "";
}

function canonicalFiveStoreDeviceId(value: unknown) {
  return canonicalOpsMachineId(value);
}

function finiteMs(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : undefined;
}

function validDay(day: string) {
  if (!DAY_RE.test(day)) return false;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

export function beijingBusinessDay(ms: number) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
}

export function beijingCaptured(ms: number) {
  return `${new Date(ms + 8 * 3600000).toISOString().slice(0, 19)}+08:00`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function routeFor(profile: Pick<OpsFiveStoreProfile, "storeId" | "storeName" | "entityName" | "platform">) {
  return ROUTES.find((route) =>
    route.storeId === profile.storeId &&
    route.storeName === profile.storeName &&
    route.entityName === profile.entityName &&
    route.platforms.includes(profile.platform));
}

export function normalizeOpsFiveStoreProfile(input: unknown): Result<OpsFiveStoreProfile> {
  if (!isObject(input)) return {ok: false, reason: "经营工单范围不是结构化对象"};
  if (input.schema !== OPS_FIVESTORE_PROFILE_SCHEMA) return {ok: false, reason: "经营工单范围 schema 不符"};
  const machineTransition = normalizeOpsMachineTransition(input.machineTransition);
  if (!machineTransition.ok) return {ok: false, reason: `经营工单机器切换记录不可信：${machineTransition.reason}`};
  const profile: OpsFiveStoreProfile = {
    schema: OPS_FIVESTORE_PROFILE_SCHEMA,
    storeId: text(input.storeId, 24),
    storeName: text(input.storeName, 80),
    entityName: text(input.entityName, 120),
    platform: text(input.platform, 40),
    businessDay: text(input.businessDay, 10),
    deviceId: canonicalFiveStoreDeviceId(input.deviceId),
    deviceAlias: text(input.deviceAlias, 120),
    sourceVersion: text(input.sourceVersion, 160),
    machineTransition: machineTransition.value,
  };
  if (!profile.storeId || !profile.storeName || !profile.entityName || !profile.platform) {
    return {ok: false, reason: "经营工单缺店号、店名、分店或平台"};
  }
  if (!validDay(profile.businessDay)) return {ok: false, reason: "经营工单业务日无效"};
  if (!profile.deviceId || !profile.deviceAlias) return {ok: false, reason: "经营工单缺独立执行机器身份或非密设备名"};
  if (opsMachineIdIsGeneric(profile.deviceId)) return {ok: false, reason: "经营工单执行机器不得用五店机/windows泛称冒充独立身份"};
  if (!opsMachineSideById(profile.machineTransition, profile.deviceId)) return {ok: false, reason: "经营工单执行机器不在经核切换记录原机/新机两端"};
  if (opsMachineIdIsGeneric(profile.deviceAlias)) return {ok: false, reason: "经营工单设备别名不得只用五店机/windows泛称"};
  if (!profile.sourceVersion) return {ok: false, reason: "经营工单缺来源版本"};
  if (!routeFor(profile)) return {ok: false, reason: "店号、分店或平台不在六实体十路范围"};
  if (SENSITIVE_RE.test(profile.deviceId) || SENSITIVE_RE.test(profile.deviceAlias) || SENSITIVE_RE.test(profile.sourceVersion)) {
    return {ok: false, reason: "经营工单设备或来源字段含敏感特征"};
  }
  return {ok: true, value: profile};
}

function scopeReadonly(scope: Record<string, unknown>) {
  const readWrite = text(scope.readWrite, 40).toLowerCase();
  const actionKind = text(scope.actionKind, 40).toLowerCase();
  return scope.publish !== true &&
    scope.analysisOnly === true &&
    (!readWrite || ["read", "readonly", "read_only", "只读"].includes(readWrite)) &&
    (!actionKind || actionKind === "read");
}

function resourceIsSafe(resource: string) {
  const value = resource.trim();
  if (!value) return true;
  if (/^(?:[a-z]:[\\/]|\\\\|\/|~\/)/i.test(value)) return false;
  if (value.includes("..")) return false;
  if (/^(?:cmd|powershell|pwsh|bash|sh|zsh|osascript)(?:\s|$)/i.test(value)) return false;
  return true;
}

export function validateOpsFiveStoreWorkOrder(
  input: unknown,
  context: {
    seat: string;
    action?: string;
    tool?: string;
    resource?: string;
    scope?: Record<string, unknown>;
  },
): Result<OpsFiveStoreProfile> {
  const normalized = normalizeOpsFiveStoreProfile(input);
  if (!normalized.ok) return normalized;
  const profile = normalized.value;
  if (!EXECUTOR_SEATS.has(context.seat)) return {ok: false, reason: "经营工单执行席必须是02/07/08/09"};
  const scope = context.scope ?? {};
  if (!scopeReadonly(scope)) return {ok: false, reason: "经营工单必须是只读分析范围，发布或写权限不得进入"};
  const scopePlatform = text(scope.platform, 40);
  const scopeStoreId = text(scope.storeId, 80);
  const scopeStore = text(scope.store, 80);
  const scopeEntity = text(scope.entity, 120);
  if (scopePlatform && scopePlatform !== profile.platform) return {ok: false, reason: "审批范围平台与经营工单不符"};
  if (scopeStoreId && scopeStoreId !== profile.storeId) return {ok: false, reason: "审批范围店号与经营工单不符"};
  if (scopeStore && scopeStore !== profile.storeName && scopeStore !== profile.storeId) return {ok: false, reason: "审批范围门店与经营工单不符"};
  if (scopeEntity && scopeEntity !== profile.entityName) return {ok: false, reason: "审批范围分店与经营工单不符"};
  const tool = text(context.tool, 80);
  if (!tool) return {ok: false, reason: "经营工单缺显式只读工具授权"};
  if (!READONLY_TOOLS.has(tool)) return {ok: false, reason: `经营工单工具 ${tool} 不在只读授权范围`};
  const resource = text(context.resource, 160);
  if (!resource) return {ok: false, reason: "经营工单缺显式当前店本地原件资源授权"};
  if (!resourceIsSafe(resource)) return {ok: false, reason: "经营工单资源不得是任意路径或任意命令"};
  if (context.action && SENSITIVE_RE.test(context.action)) return {ok: false, reason: "经营工单动作含敏感特征"};
  return {ok: true, value: profile};
}

export function defaultOpsChallengeId(input: {decisionId: string; subtaskId: string; attempt: number; atMs: number}) {
  const cryptoObj = typeof globalThis !== "undefined" ? (globalThis as {crypto?: {randomUUID?: () => string}}).crypto : undefined;
  const random = cryptoObj?.randomUUID?.() ?? `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  return `ops-challenge-${input.attempt}-${random}`;
}


export interface OpsFiveStoreExecutionSpecStore {
  read(key: string): unknown;
  write(key: string, spec: OpsFiveStoreExecutionSpec): void;
}

export function opsFiveStoreExecutionStoreKey(taskId: string, attempt: number) {
  return `ops-fivestore-exec:${encodeURIComponent(taskId)}:${Math.max(1, Math.floor(attempt))}`;
}

export function validateOpsFiveStoreExecutionSpec(input: unknown): Result<OpsFiveStoreExecutionSpec> {
  if (!isObject(input)) return {ok: false, reason: "持久化经营执行挑战不是结构化对象"};
  if (input.schema !== OPS_FIVESTORE_EXECUTION_SCHEMA) return {ok: false, reason: "持久化经营执行挑战 schema 不符"};
  const profile = normalizeOpsFiveStoreProfile(input.profile);
  if (!profile.ok) return {ok: false, reason: `持久化经营执行挑战经营范围不可信：${profile.reason}`};
  const spec: OpsFiveStoreExecutionSpec = {
    schema: OPS_FIVESTORE_EXECUTION_SCHEMA,
    taskId: text(input.taskId, 240),
    ruleVersion: text(input.ruleVersion, 80),
    seat: text(input.seat, 24),
    profile: profile.value,
    challengeId: text(input.challengeId, 160),
    issuedAtMs: finiteMs(input.issuedAtMs) ?? 0,
    expiresAtMs: finiteMs(input.expiresAtMs) ?? 0,
    readOnlyTools: Array.isArray(input.readOnlyTools) ? [...new Set(input.readOnlyTools.filter((tool): tool is string => typeof tool === "string").map((tool) => tool.trim()))] : [],
    artifactRefScheme: "ops-original",
  };
  if (!spec.taskId || !spec.ruleVersion || !spec.challengeId || /\s/.test(spec.challengeId)) return {ok: false, reason: "持久化经营执行挑战任务号、规则版本或挑战畸形"};
  if (!EXECUTOR_SEATS.has(spec.seat)) return {ok: false, reason: "持久化经营执行挑战席位不符"};
  if (!spec.issuedAtMs || !spec.expiresAtMs || spec.expiresAtMs <= spec.issuedAtMs) return {ok: false, reason: "持久化经营执行挑战时间窗畸形"};
  if (spec.expiresAtMs - spec.issuedAtMs > OPS_FIVESTORE_TIMEOUT_MS) return {ok: false, reason: "持久化经营执行挑战超过10分钟上限"};
  if (!spec.readOnlyTools.length || spec.readOnlyTools.some((tool) => !READONLY_TOOLS.has(tool))) return {ok: false, reason: "持久化经营执行挑战工具白名单不符"};
  if (input.artifactRefScheme !== "ops-original") return {ok: false, reason: "持久化经营执行挑战原件引用方案不符"};
  return {ok: true, value: spec};
}

export function sameOpsFiveStoreProfile(left: OpsFiveStoreProfile, right: OpsFiveStoreProfile) {
  return stableStringify(left) === stableStringify(right);
}

export function issueOpsFiveStoreExecutionSpec(input: {
  profile: OpsFiveStoreProfile;
  taskId: string;
  seat: string;
  now: number;
  challengeId: string;
  validUntilMs?: number;
  readOnlyTools: string[];
  ruleVersion: string;
}): Result<OpsFiveStoreExecutionSpec> {
  const taskId = text(input.taskId, 240);
  const challengeId = text(input.challengeId, 160);
  const readOnlyTools = [...new Set((input.readOnlyTools ?? []).map((tool) => text(tool, 80)).filter(Boolean))];
  const ruleVersion = text(input.ruleVersion, 80);
  if (!taskId || !challengeId || /\s/.test(challengeId)) return {ok: false, reason: "经营工单一次性挑战缺失或畸形"};
  if (!ruleVersion) return {ok: false, reason: "经营工单缺规则版本，一次性挑战不得跨规则沿用"};
  if (!EXECUTOR_SEATS.has(input.seat)) return {ok: false, reason: "经营工单执行席必须是02/07/08/09"};
  if (!readOnlyTools.length || readOnlyTools.some((tool) => !READONLY_TOOLS.has(tool))) return {ok: false, reason: "经营工单缺显式只读工具授权"};
  if (!Number.isFinite(input.now)) return {ok: false, reason: "经营工单签发时间无效"};
  const machineTiming = validateOpsMachineExecutionTiming({
    transition: input.profile.machineTransition,
    machineId: input.profile.deviceId,
    issuedAtMs: input.now,
    stageAtMs: input.now,
  });
  if (!machineTiming.ok) return {ok: false, reason: machineTiming.reason};
  if (input.profile.businessDay > beijingBusinessDay(input.now)) return {ok: false, reason: "经营工单业务日在未来，不得预支执行"};
  const expiresAtMs = Math.min(input.now + OPS_FIVESTORE_TIMEOUT_MS, input.validUntilMs ?? Number.POSITIVE_INFINITY);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= input.now) return {ok: false, reason: "经营工单授权窗口已过期，需重新拍板"};
  return {ok: true, value: {
    schema: OPS_FIVESTORE_EXECUTION_SCHEMA,
    taskId,
    ruleVersion,
    seat: input.seat,
    profile: input.profile,
    challengeId,
    issuedAtMs: Math.floor(input.now),
    expiresAtMs: Math.floor(expiresAtMs),
    readOnlyTools,
    artifactRefScheme: "ops-original",
  }};
}

function normalizeMetrics(input: unknown): Result<Record<string, number | null> | undefined> {
  if (input === undefined) return {ok: true, value: undefined};
  if (!isObject(input)) return {ok: false, reason: "经营指标不是结构化对象"};
  const metrics: Record<string, number | null> = {};
  for (const [rawKey, rawValue] of Object.entries(input)) {
    const key = rawKey.trim();
    if (!key || key.length > 48) return {ok: false, reason: "经营指标字段名缺失或过长"};
    if (!OPS_FIVESTORE_METRIC_KEYS.has(key)) return {ok: false, reason: `经营指标字段 ${key} 不在限定脱敏采集范围`};
    if (FINANCE_KEY_RE.test(key) || SENSITIVE_RE.test(key)) return {ok: false, reason: `经营指标字段 ${key} 不在脱敏采集范围`};
    if (rawValue === null) metrics[key] = null;
    else if (typeof rawValue === "number" && Number.isSafeInteger(rawValue) && rawValue >= 0 && rawValue <= 999999999999) metrics[key] = rawValue;
    else return {ok: false, reason: `经营指标 ${key} 只接受非负整数或 null`};
  }
  return {ok: true, value: metrics};
}

export function normalizeOpsFiveStoreProof(input: unknown): Result<OpsFiveStoreProof> {
  if (!isObject(input)) return {ok: false, reason: "经营回执不是结构化对象"};
  if (input.schema !== OPS_FIVESTORE_PROOF_SCHEMA) return {ok: false, reason: "经营回执 schema 不符"};
  for (const key of Object.keys(input)) {
    if (!ALLOWED_PROOF_KEYS.has(key)) return {ok: false, reason: `经营回执字段 ${key} 不在限定脱敏范围`};
    if (FORBIDDEN_PROOF_KEYS.has(key.toLowerCase()) || FORBIDDEN_PROOF_KEY_RE.test(key)) return {ok: false, reason: `经营回执不得携带 ${key} 字段`};
  }
  const metrics = normalizeMetrics(input.metrics);
  if (!metrics.ok) return metrics;
  const proof: OpsFiveStoreProof = {
    schema: OPS_FIVESTORE_PROOF_SCHEMA,
    taskId: text(input.taskId, 240),
    seat: text(input.seat, 24),
    deviceId: canonicalFiveStoreDeviceId(input.deviceId),
    deviceAlias: text(input.deviceAlias, 120),
    machineTransitionId: text(input.machineTransitionId, 160),
    storeId: text(input.storeId, 24),
    storeName: text(input.storeName, 80),
    entityName: text(input.entityName, 120),
    platform: text(input.platform, 40),
    businessDay: text(input.businessDay, 10),
    challengeId: text(input.challengeId, 160),
    sourceVersion: text(input.sourceVersion, 160),
    accessMethod: input.accessMethod === "direct-local-original" || input.accessMethod === "forwarded-attachment" || input.accessMethod === "unavailable" ? input.accessMethod : undefined,
    artifactKind: input.artifactKind === "local-original" || input.artifactKind === "forwarded-attachment" ? input.artifactKind : undefined,
    artifactHash: typeof input.artifactHash === "string" && HASH_RE.test(input.artifactHash) ? input.artifactHash.toLowerCase() : undefined,
    resource: typeof input.resource === "string" && input.resource.trim() ? input.resource.trim() : undefined,
    artifactCapturedAtMs: finiteMs(input.artifactCapturedAtMs),
    artifactBytes: typeof input.artifactBytes === "number" && Number.isSafeInteger(input.artifactBytes) && input.artifactBytes > 0 ? input.artifactBytes : undefined,
    independentReadback: input.independentReadback === true ? true : undefined,
    metrics: metrics.value,
    summary: text(input.summary, 500) || undefined,
    failure: text(input.failure, 240) || undefined,
  };
  if (!proof.taskId || !proof.seat || !proof.deviceId || !proof.deviceAlias || !proof.machineTransitionId || !proof.storeId || !proof.storeName || !proof.entityName || !proof.platform || !proof.businessDay || !proof.challengeId || !proof.sourceVersion) {
    return {ok: false, reason: "经营回执缺任务、席位、设备、机器切换号、店号、平台、业务日、挑战或来源版本"};
  }
  if ((proof.summary && SENSITIVE_RE.test(proof.summary)) || (proof.failure && SENSITIVE_RE.test(proof.failure))) {
    return {ok: false, reason: "经营回执摘要或失败原因含敏感特征"};
  }
  return {ok: true, value: proof};
}

export function opsFiveStoreEventFingerprint(input: unknown) {
  const normalized = normalizeOpsFiveStoreProof(input);
  if (normalized.ok) return stableStringify(normalized.value);
  if (!isObject(input)) return typeof input;
  const subset: Record<string, unknown> = {};
  for (const key of ["schema", "taskId", "seat", "machineTransitionId", "challengeId", "artifactHash", "sourceVersion", "accessMethod", "artifactKind", "artifactCapturedAtMs", "independentReadback"]) {
    const value = input[key];
    if (["string", "number", "boolean"].includes(typeof value) || value === null) subset[key] = value;
  }
  return stableStringify(subset);
}

export function validateOpsFiveStoreEventProof(
  stage: "claim" | "deliver" | "readback" | "review",
  spec: OpsFiveStoreExecutionSpec,
  input: unknown,
  now: number,
): Validation<OpsFiveStoreProof> {
  const normalized = normalizeOpsFiveStoreProof(input);
  if (!normalized.ok) return {ok: false, reason: normalized.reason};
  const proof = normalized.value;
  const profile = spec.profile;
  const mismatches: string[] = [];
  const expect = (label: string, actual: string, wanted: string) => { if (actual !== wanted) mismatches.push(label); };
  expect("任务号", proof.taskId, spec.taskId);
  expect("席位", proof.seat, spec.seat);
  expect("授权设备", proof.deviceId, profile.deviceId);
  expect("授权设备别名", proof.deviceAlias, profile.deviceAlias);
  expect("店号", proof.storeId, profile.storeId);
  expect("门店", proof.storeName, profile.storeName);
  expect("分店", proof.entityName, profile.entityName);
  expect("平台", proof.platform, profile.platform);
  expect("业务日", proof.businessDay, profile.businessDay);
  expect("一次性挑战", proof.challengeId, spec.challengeId);
  expect("来源版本", proof.sourceVersion, profile.sourceVersion);
  if (mismatches.length) return {ok: false, reason: `经营回执${mismatches.join("、")}不符，已阻断`};
  if (proof.machineTransitionId !== profile.machineTransition.transitionId) return {ok: false, reason: "经营回执机器切换号不符，已阻断"};
  const machineTiming = validateOpsMachineExecutionTiming({
    transition: profile.machineTransition,
    machineId: proof.deviceId,
    issuedAtMs: spec.issuedAtMs,
    stageAtMs: stage === "claim" || stage === "deliver" ? now : undefined,
    artifactCapturedAtMs: proof.artifactCapturedAtMs,
  });
  if (!machineTiming.ok) return {ok: false, reason: machineTiming.reason};
  if ((stage === "claim" || stage === "deliver") && now > spec.expiresAtMs) return {ok: false, reason: "一次性挑战已过期，旧挑战不得继续执行"};
  if (proof.failure) return {ok: false, reason: `经营执行失败已显式阻断：${proof.failure}`};
  if (proof.accessMethod === "unavailable") return {ok: false, reason: "无法直连五店机本地原件，已显式阻断"};
  if (proof.accessMethod === "forwarded-attachment" || proof.artifactKind === "forwarded-attachment") {
    return {ok: false, reason: "转发附件不能冒充本人在五店机实调原件，已阻断"};
  }
  if (stage === "claim") return {ok: true, proof};
  if (proof.accessMethod !== "direct-local-original") return {ok: false, reason: "经营回执缺本人实调本地原件声明"};
  if (proof.artifactKind !== "local-original") return {ok: false, reason: "经营回执原件类型不是本地原件"};
  if (!proof.artifactHash) return {ok: false, reason: "经营回执缺挑战绑定原件哈希"};
  if (!proof.artifactCapturedAtMs) return {ok: false, reason: "经营回执缺原件采集时间"};
  if (proof.artifactCapturedAtMs <= spec.issuedAtMs) return {ok: false, reason: "原件采集未晚于一次性挑战签发，疑似旧作业伪归属"};
  if (proof.artifactCapturedAtMs > now) return {ok: false, reason: "原件采集时间在未来，已阻断"};
  if (proof.artifactCapturedAtMs > spec.expiresAtMs) return {ok: false, reason: "原件采集晚于一次性挑战有效期，已阻断"};
  if (stage === "review" && proof.independentReadback !== true) return {ok: false, reason: "03复核缺独立回读确认"};
  return {ok: true, proof};
}


export function opsFiveStoreLogicalKey(profile: Pick<OpsFiveStoreProfile, "storeId" | "platform" | "businessDay">) {
  return `${profile.storeId}|${profile.platform}|${profile.businessDay}`;
}

export function opsFiveStoreSharedLoginGroup(profile: Pick<OpsFiveStoreProfile, "storeId" | "platform">) {
  if ((profile.storeId === "S5" || profile.storeId === "S6") && profile.platform === "抖音来客") return "partyking-douyin";
  return "";
}

export function expectedOpsArtifactRef(artifactHash: string) {
  return `ops-original:${artifactHash.toLowerCase()}`;
}

export function buildOpsFiveStoreBusinessRecord(
  spec: OpsFiveStoreExecutionSpec,
  proof: OpsFiveStoreProof,
  review: {evidenceRef: string; revision: number; authorizationId: string},
): OpsFiveStoreBusinessRecord | null {
  if (!proof.artifactHash || !proof.artifactCapturedAtMs) return null;
  const authorizationId = text(review.authorizationId, 160);
  if (!authorizationId || /\s/.test(authorizationId) || SENSITIVE_RE.test(authorizationId)) return null;
  const metrics = {...(proof.metrics ?? {})};
  const people = metrics.people ?? null;
  const newSaves = metrics.newSaves ?? null;
  const newReviews = metrics.newReviews ?? null;
  if (people === null || newSaves === null || newReviews === null) return null;
  const artifactRef = expectedOpsArtifactRef(proof.artifactHash);
  return {
    schema: OPS_FIVESTORE_BUSINESS_SCHEMA,
    series: "ops-daily",
    store: spec.profile.storeName,
    platform: spec.profile.platform,
    day: spec.profile.businessDay,
    captured: beijingCaptured(proof.artifactCapturedAtMs),
    at: proof.artifactCapturedAtMs,
    people,
    newSaves,
    newReviews,
    metrics,
    sourceKind: "collection",
    source: "ops-fivestore-direct-local-original",
    evidenceRef: `${artifactRef}:source:${spec.profile.sourceVersion}`,
    receiptId: spec.taskId,
    taskId: spec.taskId,
    revision: Math.max(1, Math.floor(review.revision)),
    sourceVersion: spec.profile.sourceVersion,
    artifactHash: proof.artifactHash,
    artifactCapturedAtMs: proof.artifactCapturedAtMs,
    deviceAlias: spec.profile.deviceAlias,
    machineId: spec.profile.deviceId,
    machineTransitionId: spec.profile.machineTransition.transitionId,
    machineHandoffEvidenceRef: spec.profile.machineTransition.evidenceRef,
    challengeId: spec.challengeId,
    authorizationId,
    reviewedBy: "03",
    reviewEvidenceRef: review.evidenceRef,
  };
}
