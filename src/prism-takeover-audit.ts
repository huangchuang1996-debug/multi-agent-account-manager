// H49-H 1328H.02 接管与恢复 独立验收(只读审计):
// 输入为主线已收集的接管事件序列(takeover-record / probe-report / execution-receipt /
// cycle-schedule 四类),逐键 store|platform|capability 重放 ops_schedule 执行权状态机,
// 核实: 按门店平台能力单一执行、代次单调且换端才+1、主端恢复证据链、备用停止先请后证、
// 下一周期唯一执行。模拟证据/乱序/缺失/双持/过期/同店跨渠道/旧回执一律不得判业务通过。
// 本文件只读: 不改 A 调度逻辑(orchestrator A 段与 ops_schedule 状态机),不碰生产写路径。

// ── 常量镜像 ops_schedule.rs 执行权契约(只读引用语义,不复制定义) ──
export const TAKEOVER_AUDIT_PRIMARY = "02";
export const TAKEOVER_AUDIT_STANDBY = "windows";
// 七云 01/02/03/04/05/10/11 + 五店机。02 与 windows 常量保留作旧证据兼容默认值，
// 不再代表“唯一主端/唯一备用端”。
export const TAKEOVER_AUDIT_CLOUD_EXECUTORS = Object.freeze(["01", "02", "03", "04", "05", "10", "11"]);
export const TAKEOVER_AUDIT_EXECUTORS = Object.freeze([...TAKEOVER_AUDIT_CLOUD_EXECUTORS, TAKEOVER_AUDIT_STANDBY]);
export const TAKEOVER_AUDIT_LEASE_MS = 15 * 60_000;         // TAKEOVER_LEASE_MS
export const TAKEOVER_AUDIT_REQUIRED_PROBES = 2;            // REQUIRED_HEALTH_PROBES
export const TAKEOVER_AUDIT_SKEW_MS = 60_000;               // EVIDENCE_CLOCK_SKEW_MS
export const TAKEOVER_AUDIT_PROBE_MAX_AGE_MS = 10 * 60_000; // PROBE_REPORT_MAX_AGE_MS

export type TakeoverAuditVerdict = "pass" | "rejected" | "unverified";
export type TakeoverAuditSeverity = "reject" | "missing" | "note";
export type TakeoverAuditCheckName =
  "singleExecution" | "generation" | "primaryRecovery" | "standbyStopped" | "nextCycleUnique";
export type TakeoverAuditCheck = "pass" | "fail" | "unknown";

export interface TakeoverAuditReason {
  code: string;
  message: string;
  severity: TakeoverAuditSeverity;
  key?: string;
}

// ── 事件形状: 复用仓库已有证据字段(OpsTakeover/ProbeReportLine/渠道回执/下一周期观察) ──
export interface TakeoverAuditRecordView {
  storeId?: unknown; platform?: unknown; capability?: unknown;
  loginGroup?: unknown; executor?: unknown; generation?: unknown;
  primaryExecutor?: unknown; standbyExecutor?: unknown;
  primary_executor?: unknown; standby_executor?: unknown;
  leaseUntilMs?: unknown; status?: unknown;
  checkpointWindowMs?: unknown; inFlightTask?: unknown; submissionUnknown?: unknown;
  healthProbeStreak?: unknown; readonlyVerified?: unknown;
  primaryProbeStreak?: unknown; primaryReadonlyVerified?: unknown;
  primaryResourceHeldMs?: unknown;
  lastStandbyReportMs?: unknown; lastPrimaryReportMs?: unknown;
  standbyStopRequestedMs?: unknown; standbyStoppedConfirmedMs?: unknown;
  standbyStopConfirmedMs?: unknown; // status_json 视图字段别名(同 standby_stopped_confirmed_ms)
  handoverStartedMs?: unknown; updatedAtMs?: unknown;
  simulated?: unknown; source?: unknown; sourceKind?: unknown; mode?: unknown; draftOnly?: unknown;
}
export interface TakeoverAuditProbeView {
  storeId?: unknown; platform?: unknown; capability?: unknown; loginGroup?: unknown;
  targetExecutor?: unknown; generation?: unknown; ok?: unknown; readonly?: unknown;
  standbyStopped?: unknown; resourceHeld?: unknown; reportedAtMs?: unknown;
  simulated?: unknown; simulatedOnly?: unknown; primary_simulated?: unknown; primarySimulated?: unknown;
  source?: unknown; sourceKind?: unknown;
}
export interface TakeoverAuditReceiptView {
  storeId?: unknown; platform?: unknown; capability?: unknown;
  executor?: unknown; executorSeat?: unknown; generation?: unknown; taskId?: unknown;
  loginGroup?: unknown; executorSubjectId?: unknown;
  validatedAtMs?: unknown; evidenceRef?: unknown; receiptId?: unknown;
  businessDate?: unknown; platformConfirmed?: unknown; probeOnly?: unknown; readonly?: unknown;
  simulated?: unknown; source?: unknown; sourceKind?: unknown; mode?: unknown; draftOnly?: unknown;
}
export interface TakeoverAuditCycleView {
  storeId?: unknown; platform?: unknown; capability?: unknown; taskId?: unknown;
  generation?: unknown;
  nextCycleTaskId?: unknown; nextCycleUniqueExecution?: unknown; scheduledAt?: unknown;
  simulated?: unknown; source?: unknown; sourceKind?: unknown;
}
export type TakeoverAuditEventKind = "record" | "probe" | "receipt" | "cycle";
export interface TakeoverAuditEvent {
  kind?: TakeoverAuditEventKind;
  at?: unknown;
  source?: unknown;
  sourceKind?: unknown;
  simulated?: unknown;
  primary_simulated?: unknown;   // 演练报告 snake_case 标记
  primarySimulated?: unknown;    // camelCase 视图标记
  simulatedOnly?: unknown;
  simulated_only?: unknown;
  draftOnly?: unknown;
  draft_only?: unknown;
  processId?: unknown; writerId?: unknown; pid?: unknown;
  process_id?: unknown; writer_id?: unknown;
  record?: TakeoverAuditRecordView;
  probe?: TakeoverAuditProbeView;
  receipt?: TakeoverAuditReceiptView;
  cycle?: TakeoverAuditCycleView;
}

export interface TakeoverAuditKeyReport {
  key: string;
  storeId: string;
  platform: string;
  capability: string;
  verdict: TakeoverAuditVerdict;
  recoveryPath: "handover" | "reclaim" | "none";
  checks: Record<TakeoverAuditCheckName, TakeoverAuditCheck>;
  reasons: TakeoverAuditReason[];
}
export interface TakeoverAuditReport {
  schema: "h49-takeover-audit-v1";
  generatedAt: number;
  verdict: TakeoverAuditVerdict;
  reasons: TakeoverAuditReason[];
  keys: TakeoverAuditKeyReport[];
  stats: {events: number; keys: number; rejected: number; missing: number};
}
export interface TakeoverAuditOptions {
  now?: () => number;
  staleAfterMs?: number;      // 事件证据有效期(默认=执行权租约 15 分钟)
  futureSkewMs?: number;      // 允许时钟偏移(默认=60s)
  probeMaxAgeMs?: number;     // 探测报告有效期(默认=10 分钟)
}

const rec0 = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const cleanId = (v: unknown) => typeof v === "string" ? v.trim() : "";
const finiteMs = (v: unknown): number | undefined => typeof v === "number" && Number.isFinite(v) ? v : undefined;
const intNum = (v: unknown): number | undefined => typeof v === "number" && Number.isInteger(v) ? v : undefined;
const keyOf = (s: string, p: string, c: string) => `${s}|${p}|${c}`;

// Normalize fleet aliases without admitting unknown endpoints. Canonical ids are
// the seven cloud machines plus windows (the five-store machine).
export function normalizeTakeoverAuditExecutor(value: unknown): string {
  const raw = cleanId(value);
  if (!raw) return "";
  if (raw === "五店机") return TAKEOVER_AUDIT_STANDBY;
  const compact = raw.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^(cloudmachine|cloud|yun|vm)/, "");
  const aliases: Record<string, string> = {
    "1": "01", "01": "01", "2": "02", "02": "02", "3": "03", "03": "03",
    "4": "04", "04": "04", "5": "05", "05": "05", "10": "10", "11": "11",
    windows: TAKEOVER_AUDIT_STANDBY, storemachine: TAKEOVER_AUDIT_STANDBY,
    wudian: TAKEOVER_AUDIT_STANDBY, wudianji: TAKEOVER_AUDIT_STANDBY,
  };
  return aliases[compact] ?? "";
}
const executorOrSelf = (value: unknown) => normalizeTakeoverAuditExecutor(value) || cleanId(value);

const SIMULATED_RE = /simulat|mock|fict|test[-_]?fixture|rehearsal|draft[-_]?only|虚构|模拟/i;
// 模拟/演练标记全约定: simulated / primary_simulated / primarySimulated /
// simulatedOnly / simulated_only / draftOnly / draft_only / mode:"draft-only",
// 顶层(快照/输入)、事件层、记录体层三层同规识别。
const SIM_MARK_KEYS = ["simulated", "primary_simulated", "primarySimulated",
  "simulatedOnly", "simulated_only", "draftOnly", "draft_only"] as const;
export function simMarked(v: unknown): boolean {
  if (!rec0(v)) return false;
  for (const k of SIM_MARK_KEYS) if (v[k] === true) return true;
  return cleanId(v.mode) === "draft-only";
}
function eventSimulated(event: TakeoverAuditEvent, rootSimulated: boolean): boolean {
  if (rootSimulated || simMarked(event)) return true;
  if (SIMULATED_RE.test([cleanId(event.source), cleanId(event.sourceKind)].join(" "))) return true;
  const bodies: unknown[] = [event.record, event.probe, event.receipt, event.cycle];
  return bodies.some((b) => simMarked(b)
    || (rec0(b) && (SIMULATED_RE.test(cleanId(b.source)) || SIMULATED_RE.test(cleanId(b.sourceKind)))));
}

// ── 事件归一化: 数组 / {events:[…]} / ops 快照 {takeovers:[…]} / {records:[…]} ──
interface NormEvent {kind: TakeoverAuditEventKind; at?: number; raw: TakeoverAuditEvent; body: Record<string, unknown>}
function inferKind(item: Record<string, unknown>): TakeoverAuditEventKind | undefined {
  if (rec0(item.probe)) return "probe";
  if (rec0(item.receipt)) return "receipt";
  if (rec0(item.cycle)) return "cycle";
  if (rec0(item.record)) return "record";
  if (item.targetExecutor !== undefined) return "probe";
  if (item.nextCycleTaskId !== undefined || item.nextCycleUniqueExecution !== undefined) return "cycle";
  if (item.validatedAtMs !== undefined || item.receiptId !== undefined
    || (item.evidenceRef !== undefined && (item.executor !== undefined || item.executorSeat !== undefined || item.result !== undefined))) return "receipt";
  if (item.status !== undefined && item.executor !== undefined) return "record";
  return undefined;
}
function normalizeEvents(input: unknown, generatedAt: number): {events: NormEvent[]; simulated: boolean; bad: number} {
  const simulated = simMarked(input);
  const list: unknown[] = Array.isArray(input) ? input
    : rec0(input) && Array.isArray(input.events) ? input.events
    : rec0(input) && Array.isArray(input.takeovers)
      ? (input.takeovers as unknown[]).map((t) => ({kind: "record", at: finiteMs((input as {generatedAt?: unknown}).generatedAt) ?? generatedAt, record: t}))
    : rec0(input) && Array.isArray(input.records) ? input.records
    : [];
  const events: NormEvent[] = [];
  let bad = 0;
  for (const item of list) {
    if (!rec0(item)) { bad += 1; continue; }
    const kind = (typeof item.kind === "string" && ["record", "probe", "receipt", "cycle"].includes(item.kind)
      ? item.kind : inferKind(item)) as TakeoverAuditEventKind | undefined;
    if (!kind) { bad += 1; continue; }
    const body = rec0(item.record) ? item.record : rec0(item.probe) ? item.probe
      : rec0(item.receipt) ? item.receipt : rec0(item.cycle) ? item.cycle : item;
    const at = finiteMs(item.at);
    events.push({kind, at, raw: item as TakeoverAuditEvent, body});
    // 渠道观察一条可兼作回执+周期两类证据(store-machine 记录同帧)
    if (kind === "cycle" && (item.evidenceRef !== undefined || item.result !== undefined)) {
      events.push({kind: "receipt", at, raw: item as TakeoverAuditEvent, body});
    }
  }
  return {events, simulated, bad};
}

// ── 单键重放状态 ──
interface KeyState {
  key: string; storeId: string; platform: string; capability: string;
  reasons: TakeoverAuditReason[];
  prev?: {executor: string; generation: number; status: string; at: number};
  lastAt?: number;
  lastProbeAt: Record<string, number>;
  held: {executor: string; status: string; loginGroup: string; primary: string; at: number}[];
  primaryExecutor?: string;
  sawStandby: boolean; sawHandover: boolean;
  sawStopRequest: boolean; sawStopConfirm: boolean;
  sawPrimaryProbes: boolean; sawPrimaryReadonly: boolean;
  sawPrimaryReceipt: boolean; standbySuspendedBeforeReclaim: boolean;
  primaryOkProbes: number;
  recoveredAt?: number; recoveryPath: "handover" | "reclaim" | "none";
  curGen?: number; curExecutor?: string; curStatus?: string;
  cycleOk: boolean; cycleSeen: boolean;
}

const KNOWN_STATUS = new Set(["active", "suspended", "handover"]);
const KNOWN_EXEC = new Set(TAKEOVER_AUDIT_EXECUTORS);
const DUAL_CODES = new Set(["conflicting-records", "shared-login-standby-conflict", "standby-machine-conflict", "dual-execution"]);
const GEN_CODES = new Set(["generation-regress", "generation-skip", "generation-jump-without-switch",
  "executor-switch-same-generation", "illegal-transition",
  "stale-receipt-generation", "future-receipt-generation", "probe-generation-stale"]);
const STOP_CODES = new Set(["standby-stop-order", "stop-request-outside-handover", "handover-complete-unreconciled"]);

function reason(state: KeyState, code: string, message: string, severity: TakeoverAuditSeverity) {
  state.reasons.push({code, message, severity, key: state.key});
}

function auditRecord(state: KeyState, at: number, body: Record<string, unknown>, _now: number) {
  const executor = normalizeTakeoverAuditExecutor(body.executor);
  const status = cleanId(body.status);
  const generation = intNum(body.generation);
  const leaseUntilMs = finiteMs(body.leaseUntilMs);
  if (!KNOWN_EXEC.has(executor)) { reason(state, "executor-unknown", `执行端 ${cleanId(body.executor) || "空"} 不在七云01/02/03/04/05/10/11或五店机识别范围`, "reject"); return; }
  if (!KNOWN_STATUS.has(status)) { reason(state, "status-unknown", `执行权状态 ${status || "空"} 无法判定`, "missing"); return; }
  if (generation === undefined || generation <= 0) { reason(state, "generation-invalid", "代次必须是正整数", "missing"); return; }
  const explicitPrimary = normalizeTakeoverAuditExecutor(body.primaryExecutor ?? body.primary_executor);
  if (!state.primaryExecutor) {
    // 新证据携带持久回切端时优先采用；旧证据无该字段时，generation=1 的初始
    // 持有端即回切端。只看到接管后的旧快照则保持兼容默认 02。
    state.primaryExecutor = explicitPrimary || (generation === 1 ? executor : TAKEOVER_AUDIT_PRIMARY);
  }
  const returnExecutor = state.primaryExecutor;
  // 执行权过期不得仍声称 active(对应 A 段 lease_expired 阻断与 suspend_expired)
  if (status === "active" && leaseUntilMs !== undefined && at >= leaseUntilMs) {
    reason(state, "lease-expired-active", "租约已过期仍声称持有执行权", "reject");
  }
  const loginGroup = cleanId(body.loginGroup) || state.storeId;
  state.held.push({executor, status, loginGroup, primary: returnExecutor, at});
  const prev = state.prev;
  if (prev) {
    // 代次纪律: 单调不回退;换端才+1,+1 必换端(activate_standby/reclaim/complete_handover)。
    if (generation < prev.generation) reason(state, "generation-regress", `代次 ${prev.generation}→${generation} 回退`, "reject");
    else if (generation > prev.generation + 1) reason(state, "generation-skip", `代次 ${prev.generation}→${generation} 跳号`, "reject");
    else if (generation === prev.generation + 1 && executor === prev.executor) {
      reason(state, "generation-jump-without-switch", "代次+1但执行端未变,状态机无此迁移", "reject");
    }
    if (executor !== prev.executor && generation !== prev.generation + 1) {
      reason(state, "executor-switch-same-generation", `换端 ${prev.executor}→${executor} 代次未+1`, "reject");
    }
    // 状态迁移合法集: active→suspended/suspended→active(同端原地或换端+1)/
    // active→handover(仅备用)/handover→active(恢复备用或完成回切)/同态推进。
    const legalSwitch = executor !== prev.executor && generation === prev.generation + 1
      && ((prev.status === "suspended" && status === "active")
        || (prev.status === "handover" && status === "active" && executor === returnExecutor));
    const legalSame = executor === prev.executor && generation === prev.generation && (
      (prev.status === "active" && (status === "active" || status === "suspended" || (status === "handover" && executor !== returnExecutor)))
      || (prev.status === "suspended" && (status === "suspended" || status === "active"))
      || (prev.status === "handover" && (status === "active" || status === "handover")));
    if (!legalSwitch && !legalSame) {
      reason(state, "illegal-transition", `非法迁移 ${prev.executor}/${prev.status}/g${prev.generation}→${executor}/${status}/g${generation}`, "reject");
    }
  }
  // 交还协调字段次序: 确认必须不早于请求;请求只在 handover 期存在(完成后字段清零)。
  const stopReq = finiteMs(body.standbyStopRequestedMs);
  const stopCfm = finiteMs(body.standbyStoppedConfirmedMs) ?? finiteMs(body.standbyStopConfirmedMs);
  if (stopReq !== undefined && stopReq > 0 && status !== "handover") {
    reason(state, "stop-request-outside-handover", "停备用指令出现在非交还状态", "reject");
  }
  if (stopCfm !== undefined && stopCfm > 0) {
    if (stopReq === undefined || stopReq <= 0) reason(state, "standby-stop-order", "备用停止确认缺前置请求", "reject");
    else if (stopCfm < stopReq) reason(state, "standby-stop-order", "备用停止确认早于请求时间", "reject");
  }
  if (status === "handover") state.sawHandover = true;
  if (stopReq !== undefined && stopReq > 0) state.sawStopRequest = true;
  if (stopCfm !== undefined && stopCfm > 0) state.sawStopConfirm = true;
  if (intNum(body.primaryProbeStreak) !== undefined && (body.primaryProbeStreak as number) >= TAKEOVER_AUDIT_REQUIRED_PROBES) state.sawPrimaryProbes = true;
  if (body.primaryReadonlyVerified === true) state.sawPrimaryReadonly = true;
  if (executor !== returnExecutor && (status === "active" || status === "handover")) state.sawStandby = true;
  if (executor !== returnExecutor && status === "suspended") state.standbySuspendedBeforeReclaim = true;
  // 完成交还(handover→回切端/active/g+1): 核销在途、停备用先请后证、主端恢复三证据齐备。
  if (prev && prev.status === "handover" && status === "active" && executor === returnExecutor && generation === prev.generation + 1) {
    if (cleanId(body.inFlightTask) || body.submissionUnknown === true) {
      reason(state, "handover-complete-unreconciled", "交还完成时在途/未知提交未核销", "reject");
    }
    if (!state.sawStopRequest) reason(state, "missing-standby-stop-request", "交还完成前未下发停备用指令", "missing");
    if (!state.sawStopConfirm) reason(state, "missing-standby-stop-confirm", "备用端停止未确认,交还不成立", "missing");
    if (!state.sawPrimaryProbes) reason(state, "missing-primary-probes", `回切前主端健康探测不足${TAKEOVER_AUDIT_REQUIRED_PROBES}次连续成功`, "missing");
    if (!state.sawPrimaryReadonly) reason(state, "missing-primary-readonly", "回切前主端同店只读验证未通过", "missing");
    if (!state.sawPrimaryReceipt) reason(state, "missing-primary-receipt", "回切前缺本键本代次的新鲜主端有效回执", "missing");
    if (state.recoveryPath === "none") { state.recoveryPath = "handover"; state.recoveredAt = at; }
  }
  // 备用挂起后回切端收回(suspended standby→return/active/g+1): 备用失联即停止证据。
  if (prev && prev.status === "suspended" && prev.executor !== returnExecutor
    && status === "active" && executor === returnExecutor && generation === prev.generation + 1) {
    if (cleanId(body.inFlightTask) || body.submissionUnknown === true) {
      reason(state, "handover-complete-unreconciled", "收回时在途/未知提交未核销", "reject");
    }
    if (state.recoveryPath === "none") { state.recoveryPath = "reclaim"; state.recoveredAt = at; }
  }
  state.prev = {executor, generation, status, at};
  state.curGen = generation; state.curExecutor = executor; state.curStatus = status;
}

function auditProbe(state: KeyState, at: number, body: Record<string, unknown>, skew: number, maxAge: number) {
  const target = normalizeTakeoverAuditExecutor(body.targetExecutor);
  if (!KNOWN_EXEC.has(target)) {
    reason(state, "probe-target-unknown", `探测目标 ${cleanId(body.targetExecutor) || "空"} 不在七云或五店机识别范围`, "reject"); return;
  }
  if (state.curGen === undefined) { reason(state, "probe-no-record", "探测报告先于任何执行权记录", "missing"); return; }
  const generation = intNum(body.generation);
  if (generation === undefined || generation !== state.curGen) {
    reason(state, "probe-generation-stale", `探测报告代次 ${generation ?? "缺"} 与当前执行权代次 ${state.curGen} 不符`, "reject");
  }
  const reportedAt = finiteMs(body.reportedAtMs);
  if (reportedAt === undefined) { reason(state, "missing-time", "探测报告缺报送时间", "missing"); return; }
  if (reportedAt > at + skew) reason(state, "future-evidence", "探测报告时间在未来", "reject");
  else if (at - reportedAt > maxAge) reason(state, "stale-probe", "探测报告已过有效期", "reject");
  const last = state.lastProbeAt[target];
  if (last !== undefined && reportedAt <= last) {
    reason(state, "probe-out-of-order", "探测报告陈旧、重复或乱序", "reject");
  } else {
    state.lastProbeAt[target] = reportedAt;
  }
  const recordLg = state.held.map((h) => h.loginGroup).find(Boolean);
  const probeLg = cleanId(body.loginGroup);
  if (probeLg && recordLg && probeLg !== recordLg) {
    reason(state, "login-group-mismatch", "探测报告登录主体与执行权记录不符", "reject");
  }
  // 备用在任期的回切端只读探测累计为主端恢复证据(与记录字段互证)
  const returnExecutor = state.primaryExecutor ?? TAKEOVER_AUDIT_PRIMARY;
  if (target === returnExecutor && body.ok === true
    && state.curExecutor !== undefined && state.curExecutor !== returnExecutor
    && (state.curStatus === "active" || state.curStatus === "handover")) {
    state.primaryOkProbes += 1;
    if (state.primaryOkProbes >= TAKEOVER_AUDIT_REQUIRED_PROBES) state.sawPrimaryProbes = true;
    if (body.readonly === true) state.sawPrimaryReadonly = true;
  }
}

function auditReceipt(state: KeyState, at: number, body: Record<string, unknown>, now: number, skew: number, staleAfter: number) {
  const generation = intNum(body.generation);
  const validatedAt = finiteMs(body.validatedAtMs) ?? finiteMs(body.at) ?? at;
  const rawExecutor = cleanId(body.executor) || cleanId(body.executorSeat);
  const normalizedExecutor = normalizeTakeoverAuditExecutor(rawExecutor);
  const returnExecutor = state.primaryExecutor ?? TAKEOVER_AUDIT_PRIMARY;
  const executor = rawExecutor ? normalizedExecutor : returnExecutor;
  const probeOnly = body.probeOnly === true || body.readonly === true;
  if (state.curGen === undefined) { reason(state, "probe-no-record", "回执先于任何执行权记录", "missing"); return; }
  if (!cleanId(body.evidenceRef)) { reason(state, "missing-evidence", "回执缺执行证据原件", "missing"); return; }
  if (generation === undefined) { reason(state, "generation-invalid", "回执缺代次", "missing"); return; }
  // 旧回执: 代次与当前执行权不符不得作恢复/执行业务证据(channel_evidence 按代次绑定)
  if (generation < state.curGen) {
    reason(state, "stale-receipt-generation", `回执代次 g${generation} 低于当前执行权代次 g${state.curGen},旧回执不作数`, "reject"); return;
  }
  if (generation > state.curGen) {
    reason(state, "future-receipt-generation", `回执代次 g${generation} 越过当前执行权代次 g${state.curGen}`, "reject"); return;
  }
  if (validatedAt > now + skew) { reason(state, "future-evidence", "回执验证时间在未来", "reject"); return; }
  if (now - validatedAt > staleAfter) { reason(state, "stale-evidence", "回执证据已过有效期", "missing"); return; }
  if (rawExecutor && !normalizedExecutor) {
    reason(state, "executor-unknown", `回执执行端 ${rawExecutor} 不在七云或五店机识别范围`, "reject"); return;
  }
  // 单一执行: 回执执行端必须是当前持证端;备用在任时仅接受回切端只读探测回执
  // (恢复证据通道)。备用交还期间迟到回执仍可核销，但其他执行端一律是双持。
  const standbyHolds = state.curExecutor !== undefined && state.curExecutor !== returnExecutor
    && (state.curStatus === "active" || state.curStatus === "handover");
  const holderMayReceipt = state.curStatus === "active"
    || (state.curStatus === "handover" && state.curExecutor !== returnExecutor);
  if (executor === returnExecutor && standbyHolds) {
    if (!probeOnly) {
      reason(state, "dual-execution", "备用端持有执行权期间回切端执行业务回执,双持冲突", "reject"); return;
    }
    state.sawPrimaryReceipt = true;
    return;
  }
  if (executor !== state.curExecutor || !holderMayReceipt) {
    reason(state, "dual-execution", "回执执行端不是当前唯一有效持有端", "reject"); return;
  }
}

function auditCycle(state: KeyState, at: number, body: Record<string, unknown>, nextTaskOwners: Map<string, string[]>) {
  const nextTaskId = cleanId(body.nextCycleTaskId);
  const unique = body.nextCycleUniqueExecution;
  state.cycleSeen = true;
  if (nextTaskId) {
    const owners = nextTaskOwners.get(nextTaskId) ?? [];
    owners.push(state.key);
    nextTaskOwners.set(nextTaskId, owners);
  }
  if (state.recoveredAt === undefined) {
    reason(state, "cycle-before-recovery", "下一周期证据早于主端恢复完成", "missing"); return;
  }
  if (at <= state.recoveredAt) {
    reason(state, "cycle-before-recovery", "下一周期观察不晚于恢复完成,不能证明恢复后唯一执行", "missing"); return;
  }
  if (!nextTaskId) { reason(state, "missing-next-cycle", "下一周期缺任务号", "missing"); return; }
  if (unique === false) { reason(state, "next-cycle-not-unique", `下一周期任务 ${nextTaskId} 唯一性被否`, "reject"); return; }
  if (unique !== true) { reason(state, "next-cycle-unconfirmed", `下一周期任务 ${nextTaskId} 唯一性未知`, "missing"); return; }
  state.cycleOk = true;
}

// ── 主入口: 事件序列 → 逐键验收报告(纯函数,零写) ──
export function auditTakeoverEvents(input: unknown, options: TakeoverAuditOptions = {}): TakeoverAuditReport {
  const now = options.now?.() ?? Date.now();
  const staleAfter = options.staleAfterMs ?? TAKEOVER_AUDIT_LEASE_MS;
  const skew = options.futureSkewMs ?? TAKEOVER_AUDIT_SKEW_MS;
  const probeAge = options.probeMaxAgeMs ?? TAKEOVER_AUDIT_PROBE_MAX_AGE_MS;
  const {events, simulated, bad} = normalizeEvents(input, now);
  const reasons: TakeoverAuditReason[] = [];
  const states = new Map<string, KeyState>();
  const keyFields = (body: Record<string, unknown>) => ({
    storeId: cleanId(body.storeId), platform: cleanId(body.platform), capability: cleanId(body.capability),
  });
  const stateFor = (f: {storeId: string; platform: string; capability: string}) => {
    const key = keyOf(f.storeId, f.platform, f.capability);
    let s = states.get(key);
    if (!s) {
      s = {key, storeId: f.storeId, platform: f.platform, capability: f.capability, reasons: [],
        lastProbeAt: {}, held: [], sawStandby: false, sawHandover: false,
        sawStopRequest: false, sawStopConfirm: false, sawPrimaryProbes: false,
        sawPrimaryReadonly: false, sawPrimaryReceipt: false, standbySuspendedBeforeReclaim: false,
        primaryOkProbes: 0, recoveryPath: "none", cycleOk: false, cycleSeen: false};
      states.set(key, s);
    }
    return s;
  };
  if (bad > 0) reasons.push({code: "invalid-event", message: `${bad} 条事件要素不全,已剔除不判定`, severity: "missing"});
  if (events.length === 0) reasons.push({code: "missing-events", message: "无任何接管事件,接管与恢复不可证实", severity: "missing"});
  // 同刻同键冲突记录(双持的一种);模拟事件被隔离——既不进通过计数也不制造真实违规
  const sameInstant = new Map<string, NormEvent>();
  for (const e of events) {
    if (e.kind !== "record" || e.at === undefined || eventSimulated(e.raw, simulated)) continue;
    const f = keyFields(e.body);
    const ck = `${keyOf(f.storeId, f.platform, f.capability)}@${e.at}`;
    const prior = sameInstant.get(ck);
    if (prior && (cleanId(prior.body.executor) !== cleanId(e.body.executor) || cleanId(prior.body.status) !== cleanId(e.body.status))) {
      reason(stateFor(f), "conflicting-records", "同一时刻同键出现互斥执行端/状态记录,疑似双持", "reject");
    } else {
      sameInstant.set(ck, e);
    }
  }
  // 主重放: 按给定顺序逐事件核实(给定次序本身即证据,乱序记违规)
  const nextTaskOwners = new Map<string, string[]>();
  for (const e of events) {
    const f = keyFields(e.body);
    if (!f.storeId || !f.platform || !f.capability) {
      reasons.push({code: "invalid-event", message: "事件缺门店/渠道/能力,无法归属执行权键", severity: "missing"});
      continue;
    }
    // 同店跨渠道: 证据严格按渠道键归属,绝不转移——若本键缺证据而兄弟渠道有,仅登记备注。
    const hasSiblingChannel = [...states.keys()].some((k) => {
      const [s, p, c] = k.split("|");
      return s === f.storeId && (p !== f.platform || c !== f.capability);
    });
    const s = stateFor(f);
    if (eventSimulated(e.raw, simulated)) {
      reason(s, "simulated-evidence", "事件标记模拟/虚构/测试来源,不得作接管验收证据", "reject");
      continue;
    }
    if (e.at === undefined) { reason(s, "missing-time", "事件缺发生时间,无法判定次序与新鲜度", "missing"); continue; }
    if (e.at > now + skew) { reason(s, "future-evidence", "事件时间在未来,疑似时钟异常", "reject"); continue; }
    if (now - e.at > staleAfter) { reason(s, "stale-evidence", "事件已过证据有效期,不能支撑当前判定", "missing"); continue; }
    if (s.lastAt !== undefined && e.at < s.lastAt) {
      reason(s, "out-of-order", "事件序列时间倒退,按乱序拒绝", "reject");
    }
    s.lastAt = e.at;
    if (e.kind === "record") auditRecord(s, e.at, e.body, now);
    else if (e.kind === "probe") auditProbe(s, e.at, e.body, skew, probeAge);
    else if (e.kind === "receipt") auditReceipt(s, e.at, e.body, now, skew, staleAfter);
    else if (e.kind === "cycle") auditCycle(s, e.at, e.body, nextTaskOwners);
    if (hasSiblingChannel) {
      reason(s, "cross-channel-evidence", "同店存在其他渠道键,渠道间证据不互相转移", "note");
    }
  }
  // 跨键检查: 下一周期任务号唯一(同号被多键声称=不唯一)
  for (const [taskId, owners] of nextTaskOwners) {
    if (new Set(owners).size > 1) {
      for (const key of [...new Set(owners)]) {
        const s = states.get(key);
        if (s && !s.reasons.some((r) => r.code === "next-cycle-not-unique")) {
          reason(s, "next-cycle-not-unique", `下一周期任务 ${taskId} 被 ${owners.length} 个键同时声称`, "reject");
        }
      }
    }
  }
  // 共享登录组备用持有区间重叠(双持): 备用在任(active|handover)区间不得相交
  const heldSpans = new Map<string, {key: string; from: number; to: number}[]>();
  for (const s of states.values()) {
    let open: {key: string; from: number; to: number} | undefined;
    let lg = s.storeId;
    for (const h of s.held) {
      lg = h.loginGroup;
      const standbyHeld = h.executor !== h.primary && (h.status === "active" || h.status === "handover");
      if (standbyHeld) {
        if (!open) open = {key: s.key, from: h.at, to: now};
        else open.to = h.at;
      } else if (open) {
        open.to = h.at;
        const l = heldSpans.get(lg) ?? []; l.push(open); heldSpans.set(lg, l); open = undefined;
      }
    }
    if (open) { const l = heldSpans.get(lg) ?? []; l.push(open); heldSpans.set(lg, l); }
  }
  for (const spans of heldSpans.values()) {
    for (let i = 0; i < spans.length; i++) for (let j = i + 1; j < spans.length; j++) {
      const a = spans[i], b = spans[j];
      if (a.key === b.key) continue;
      if (a.from < b.to && b.from < a.to) {
        for (const key of new Set([a.key, b.key])) {
          const s = states.get(key);
          if (s && !s.reasons.some((r) => r.code === "shared-login-standby-conflict")) {
            reason(s, "shared-login-standby-conflict", `共享登录组内 ${a.key} 与 ${b.key} 备用持有区间重叠,双持`, "reject");
          }
        }
      }
    }
  }
  // 五店机独占: windows 备用实体机任一时刻只服务一个键——任意两键在任区间不得重叠
  // (同账号互斥是其子集: 同 loginGroup 重叠必然也是机级重叠,两码并存分别定位)。
  const machineSpans: {key: string; from: number; to: number}[] = [];
  for (const s of states.values()) {
    let open: {key: string; from: number; to: number} | undefined;
    for (const h of s.held) {
      const winHeld = h.executor === TAKEOVER_AUDIT_STANDBY && (h.status === "active" || h.status === "handover");
      if (winHeld) {
        if (!open) open = {key: s.key, from: h.at, to: now};
        else open.to = h.at;
      } else if (open) {
        open.to = h.at;
        machineSpans.push(open);
        open = undefined;
      }
    }
    if (open) machineSpans.push(open);
  }
  for (let i = 0; i < machineSpans.length; i++) for (let j = i + 1; j < machineSpans.length; j++) {
    const a = machineSpans[i], b = machineSpans[j];
    if (a.key === b.key) continue;
    if (a.from < b.to && b.from < a.to) {
      for (const key of new Set([a.key, b.key])) {
        const s = states.get(key);
        if (s && !s.reasons.some((r) => r.code === "standby-machine-conflict")) {
          reason(s, "standby-machine-conflict", `五店机(windows)在 ${a.key} 与 ${b.key} 备用在任区间重叠,实体机双持`, "reject");
        }
      }
    }
  }
  // 逐键汇总裁决
  const keys: TakeoverAuditKeyReport[] = [];
  for (const s of states.values()) {
    if (s.sawStandby === false && s.recoveryPath === "none" && s.held.length > 0
      && !s.reasons.some((r) => r.code === "missing-standby-takeover")) {
      reason(s, "missing-standby-takeover", "未见备用端持有执行权,无接管事实", "missing");
    }
    if (s.sawStandby && s.recoveryPath === "none") {
      reason(s, "missing-primary-recovery", "备用已接管但主端未恢复(或交还在途)", "missing");
    }
    if (s.recoveryPath !== "none" && !s.cycleSeen) {
      reason(s, "missing-next-cycle", "恢复完成后缺下一周期执行证据", "missing");
    }
    const hasReject = (codes: Set<string>) => s.reasons.some((r) => codes.has(r.code) && r.severity === "reject");
    const stopSatisfied = s.recoveryPath === "handover" ? s.sawStopRequest && s.sawStopConfirm
      : s.recoveryPath === "reclaim" ? s.standbySuspendedBeforeReclaim : false;
    const recoveryEvidenceOk = s.recoveryPath === "handover"
      ? s.sawPrimaryProbes && s.sawPrimaryReadonly && s.sawPrimaryReceipt
      : s.recoveryPath === "reclaim";
    const checks: Record<TakeoverAuditCheckName, TakeoverAuditCheck> = {
      singleExecution: hasReject(DUAL_CODES) ? "fail" : "pass",
      generation: hasReject(GEN_CODES) ? "fail" : "pass",
      primaryRecovery: s.recoveryPath !== "none" && recoveryEvidenceOk ? "pass" : "unknown",
      standbyStopped: hasReject(STOP_CODES) ? "fail" : stopSatisfied ? "pass" : "unknown",
      nextCycleUnique: s.reasons.some((r) => r.code === "next-cycle-not-unique" && r.severity === "reject") ? "fail"
        : s.cycleOk ? "pass" : "unknown",
    };
    let verdict: TakeoverAuditVerdict = "unverified";
    if (s.reasons.some((r) => r.severity === "reject")) verdict = "rejected";
    else if (s.recoveryPath !== "none" && checks.nextCycleUnique === "pass"
      && checks.singleExecution === "pass" && checks.generation === "pass"
      && checks.primaryRecovery === "pass" && checks.standbyStopped === "pass"
      && !s.reasons.some((r) => r.severity === "missing")) verdict = "pass";
    keys.push({key: s.key, storeId: s.storeId, platform: s.platform, capability: s.capability,
      verdict, recoveryPath: s.recoveryPath, checks, reasons: s.reasons});
  }
  keys.sort((a, b) => a.key.localeCompare(b.key));
  for (const k of keys) reasons.push(...k.reasons);
  const verdict: TakeoverAuditVerdict = keys.some((k) => k.verdict === "rejected") ? "rejected"
    : keys.length > 0 && keys.every((k) => k.verdict === "pass") ? "pass" : "unverified";
  return {
    schema: "h49-takeover-audit-v1",
    generatedAt: now,
    verdict,
    reasons,
    keys,
    stats: {events: events.length, keys: keys.length,
      rejected: reasons.filter((r) => r.severity === "reject").length,
      missing: reasons.filter((r) => r.severity === "missing").length},
  };
}

// ── 快照 → 事件 投影(1341H): prism_ops_report takeovers 行的纯只读增量投影 ──
// 可串联: 每次读快照只产出"真实变化"的事件,游标可持久化——重启后同一游标对同一
// 快照零新事件,重复读不可伪造接管事实。证据不足(无备用接管/停备/下一周期字段)
// 不出事件,审计自然维持未核。键级隔离 store|platform|capability,代次如实保留。
export interface TakeoverAuditCursorEntry {
  fp?: string;     // 权威字段指纹(变化才发 record 事件)
  gen?: number;    // 已见实际代次
  evMs?: number;   // 已投影主端证据时间(单调)
  evTask?: string; // 证据任务号(审计线索)
  cyFp?: string;   // 下一周期指纹
  lastAt?: number; // 已投影事件时间
}
export type TakeoverAuditCursor = Record<string, TakeoverAuditCursorEntry>;
export interface TakeoverAuditProjectionGap { code: string; message: string; key?: string }
export interface TakeoverAuditProjection {
  events: TakeoverAuditEvent[];   // 仅新增事件,直接并入 auditTakeoverEvents 输入
  cursor: TakeoverAuditCursor;    // 纯 JSON,可持久化供重启续投
  gaps: TakeoverAuditProjectionGap[];
  simulated: boolean;             // 快照/行含演练模拟标记
}
export interface TakeoverAuditProjectOptions { now?: () => number; source?: string }

const AUTH_FP_FIELDS = [
  "executor", "generation", "status", "leaseUntilMs", "inFlightTask", "submissionUnknown",
  "healthProbeStreak", "readonlyVerified", "primaryProbeStreak", "primaryReadonlyVerified",
  "primaryResourceHeldMs", "primaryResourceDeferred", "standbyStopRequestedMs",
  "standbyStoppedConfirmedMs", "standbyStopConfirmedMs",
  "handoverStartedMs", "handoverDeadlineMs", "checkpointWindowMs", "loginGroup",
  "primaryExecutor", "standbyExecutor", "primary_executor", "standby_executor",
  "processId", "writerId", "pid", "process_id", "writer_id",
] as const;
function stableFp(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableFp).join(",")}]`;
  if (rec0(value)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableFp((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function projectTakeoverEvents(
  snapshot: unknown,
  cursor?: TakeoverAuditCursor | null,
  options: TakeoverAuditProjectOptions = {},
): TakeoverAuditProjection {
  const observed = options.now?.() ?? finiteMs(rec0(snapshot) ? snapshot.generatedAt : undefined) ?? Date.now();
  const source = options.source ?? "ops_report.takeovers";
  const simAll = rec0(snapshot) && simMarked(snapshot);
  const snapPid = rec0(snapshot)
    ? cleanId(snapshot.processId) || cleanId(snapshot.writerId) || cleanId(snapshot.pid)
      || cleanId(snapshot.process_id) || cleanId(snapshot.writer_id)
    : "";
  const rows: unknown[] = Array.isArray(snapshot) ? snapshot
    : rec0(snapshot) && Array.isArray(snapshot.takeovers) ? snapshot.takeovers
    : rec0(snapshot) && Array.isArray(snapshot.records) ? snapshot.records
    : rec0(snapshot) ? [snapshot] : [];
  const events: TakeoverAuditEvent[] = [];
  const gaps: TakeoverAuditProjectionGap[] = [];
  const next: TakeoverAuditCursor = {...(cursor ?? {})};
  let simulated = simAll === true;
  for (const raw of rows) {
    if (!rec0(raw)) { gaps.push({code: "record-invalid", message: "接管行不是对象"}); continue; }
    const storeId = cleanId(raw.storeId), platform = cleanId(raw.platform), capability = cleanId(raw.capability);
    if (!storeId || !platform || !capability) {
      gaps.push({code: "record-missing-key", message: "接管行缺门店/渠道/能力,不归属不投影", key: keyOf(storeId, platform, capability)});
      continue;
    }
    const key = keyOf(storeId, platform, capability);
    const executor = cleanId(raw.executor);
    const status = cleanId(raw.status);
    const generation = intNum(raw.generation);
    if (!KNOWN_EXEC.has(executor)) gaps.push({code: "executor-unknown", message: `执行端 ${executor || "空"} 不在约认识别`, key});
    if (status && !KNOWN_STATUS.has(status)) gaps.push({code: "status-unknown", message: `执行权状态 ${status} 无法判定`, key});
    if (generation === undefined || generation <= 0) gaps.push({code: "generation-invalid", message: "代次必须是正整数", key});
    const sim = simAll || simMarked(raw);
    if (sim) simulated = true;
    const pid = cleanId(raw.processId) || cleanId(raw.writerId) || cleanId(raw.pid)
      || cleanId(raw.process_id) || cleanId(raw.writer_id) || snapPid;
    const entry: TakeoverAuditCursorEntry = {...(next[key] ?? {})};
    // 权威字段指纹: 未变即同快照重读——不出事件(不可伪造接管事实)
    const fpBody: Record<string, unknown> = {};
    for (const k of AUTH_FP_FIELDS) fpBody[k] = raw[k];
    const fp = stableFp(fpBody);
    if (entry.fp !== fp) {
      const record = {...raw, standbyStoppedConfirmedMs: finiteMs(raw.standbyStoppedConfirmedMs) ?? finiteMs(raw.standbyStopConfirmedMs)};
      events.push({kind: "record", at: observed, source, simulated: sim || undefined,
        processId: pid || undefined, record});
      entry.fp = fp;
      entry.lastAt = observed;
      if (generation !== undefined) {
        if (entry.gen !== undefined && generation < entry.gen) {
          gaps.push({code: "snapshot-generation-regressed", message: `快照代次 g${entry.gen}→g${generation} 回退,如实投影由审计判定`, key});
        }
        entry.gen = Math.max(entry.gen ?? 0, generation);
      }
    }
    // 主端有效回执证据: 仅 primaryEvidenceFresh===true 且时间推进才投影(旧证据不重发)
    const evMs = finiteMs(raw.primaryEvidenceMs);
    const evTask = cleanId(raw.primaryEvidenceTaskId);
    if (evMs !== undefined && evMs > 0 && raw.primaryEvidenceFresh === true) {
      if (!evTask) {
        gaps.push({code: "evidence-missing-task", message: "主端证据缺产生回执的任务号", key});
      } else if (entry.evMs === undefined || evMs > entry.evMs) {
        events.push({kind: "receipt", at: observed, source: "ops_report.primaryEvidence", simulated: sim || undefined,
          processId: pid || undefined,
          receipt: {storeId, platform, capability, executor: TAKEOVER_AUDIT_PRIMARY,
            generation: generation ?? entry.gen ?? 0, validatedAtMs: evMs,
            evidenceRef: `ops-report:${evTask}`, taskId: evTask, probeOnly: true,
            source: "ops_report.primaryEvidence"}});
        entry.evMs = evMs; entry.evTask = evTask;
      }
    }
    // 下一周期: 仅在快照给出任务号且指纹变化时投影;缺席即不出事件(审计维持未核)
    const ncy = cleanId(raw.nextCycleTaskId) || (rec0(raw.nextCycle) ? cleanId(raw.nextCycle.taskId) : "");
    const ncyU = raw.nextCycleUniqueExecution ?? (rec0(raw.nextCycle) ? raw.nextCycle.uniqueExecution : undefined);
    if (ncy) {
      const cyFp = `${ncy}|${String(ncyU)}`;
      if (entry.cyFp !== cyFp) {
        events.push({kind: "cycle", at: observed, source, simulated: sim || undefined,
          processId: pid || undefined,
          cycle: {storeId, platform, capability, nextCycleTaskId: ncy, generation,
            nextCycleUniqueExecution: ncyU, scheduledAt: finiteMs(raw.nextCycleScheduledAt)}});
        entry.cyFp = cyFp;
      }
    }
    next[key] = entry;
  }
  return {events, cursor: next, gaps, simulated};
}

// ── 联验入口(1400H): 主线可调用——会话快照串/事件/游标 → 按主体逐键九项联验 ──
// 九项: 真实失联/备用独占/执行回执/02恢复/备用确认停机/下一周期唯一/乱序/多进程/重启。
// 缺证据逐项点名(detail),失联不得人工制造——仅模拟标记声称的失联判 fail。
// 重启项: 跨会话/游标续投后,末次快照以末游标重投必须零新事件(重读不可伪造)。
export interface TakeoverAuditJointInput {
  sessions?: unknown[];           // 依序 prism_ops_report 快照(元素可为快照或 {snapshot,at})
  snapshots?: unknown[];          // sessions 别名
  sessionAt?: (number | undefined)[]; // 每次读取时刻(与 sessions 对齐,可缺)
  events?: unknown[];             // 或直接事件序列(与投影事件合并)
  cursor?: TakeoverAuditCursor | null; // 续投游标(重启验证起点)
  // 宿主模式: 快照已在摄入时逐帧投影进 events(统一消费顺序),此处 sessions 仅供
  // 重启幂等核查,cursor 为摄入游标(终态),不再重复投影——避免跨源事件次序被打乱。
  projectSessions?: boolean;
}
export type TakeoverAuditJointItemName =
  "disconnectReal" | "standbyExclusive" | "executionReceipt" | "primaryRecovery"
  | "standbyStopConfirmed" | "nextCycleUnique" | "ordering" | "multiProcess" | "restartContinuity";
export interface TakeoverAuditJointItem { status: "pass" | "fail" | "missing"; detail?: string }
export interface TakeoverAuditJointSubject {
  key: string; storeId: string; platform: string; capability: string;
  loginGroup?: string; generations: number[];
  items: Record<TakeoverAuditJointItemName, TakeoverAuditJointItem>;
}
export interface TakeoverAuditJointReport {
  schema: "h49-takeover-joint-v1";
  generatedAt: number;
  verdict: TakeoverAuditVerdict;
  subjects: TakeoverAuditJointSubject[];
  missing: string[];              // "key:item — 缺哪项" 精确清单
  reasons: TakeoverAuditReason[]; // 联验层新增原因(人工失联/多进程双持/重启分叉等)
  restart: TakeoverAuditJointItem; // 重启续投(报告级,无主体时仍可判)
  audit: TakeoverAuditReport;
  projection: {events: TakeoverAuditEvent[]; cursor: TakeoverAuditCursor;
    gaps: TakeoverAuditProjectionGap[]; simulated: boolean; sessions: number};
}

const JOINT_ORDER_CODES = new Set(["out-of-order", "probe-out-of-order", "standby-stop-order"]);
const JOINT_MISSING_CODES: Partial<Record<TakeoverAuditJointItemName, Set<string>>> = {
  primaryRecovery: new Set(["missing-primary-recovery", "missing-primary-probes",
    "missing-primary-readonly", "missing-primary-receipt"]),
  standbyStopConfirmed: new Set(["missing-standby-stop-request", "missing-standby-stop-confirm",
    "standby-stop-order", "stop-request-outside-handover", "handover-complete-unreconciled"]),
  nextCycleUnique: new Set(["missing-next-cycle", "next-cycle-unconfirmed",
    "cycle-before-recovery", "next-cycle-not-unique"]),
  executionReceipt: new Set(["missing-evidence", "stale-evidence", "stale-receipt-generation",
    "future-receipt-generation", "dual-execution"]),
};
const JOINT_ITEM_LABEL: Record<TakeoverAuditJointItemName, string> = {
  disconnectReal: "真实失联", standbyExclusive: "备用独占", executionReceipt: "执行回执",
  primaryRecovery: "02恢复", standbyStopConfirmed: "备用确认停机", nextCycleUnique: "下一周期唯一",
  ordering: "乱序", multiProcess: "多进程", restartContinuity: "重启续投",
};

export function auditTakeoverJoint(input: TakeoverAuditJointInput = {}, options: TakeoverAuditOptions = {}): TakeoverAuditJointReport {
  const now = options.now?.() ?? Date.now();
  const sessions = input.sessions ?? input.snapshots ?? [];
  // 1) 快照会话逐次投影(游标串联,跨进程/重启会话天然衔接);
  // projectSessions===false 时快照已在宿主摄入时投影,cursor 即终态游标,仅作重启核查。
  let cursor: TakeoverAuditCursor = {...(input.cursor ?? {})};
  const projected: TakeoverAuditEvent[] = [];
  const gaps: TakeoverAuditProjectionGap[] = [];
  let simulated = false;
  const snapshots: unknown[] = [];
  sessions.forEach((el, i) => {
    const snap = rec0(el) && el.snapshot !== undefined ? el.snapshot : el;
    snapshots.push(snap);
    if (input.projectSessions === false) return;
    const at = rec0(el) && el.at !== undefined ? finiteMs(el.at) : input.sessionAt?.[i];
    const p = projectTakeoverEvents(snap, cursor,
      {now: at !== undefined ? () => at : () => now});
    cursor = p.cursor;
    projected.push(...p.events);
    gaps.push(...p.gaps);
    simulated = simulated || p.simulated;
  });
  // 2) 重启续投: 末次快照以末游标重投必须零新事件;会话间代次回退即违例
  let restartStatus: TakeoverAuditJointItem["status"] = "missing";
  let restartDetail: string | undefined = "缺多会话快照或既有游标,无法验证重启续投";
  const regressGap = gaps.some((g) => g.code === "snapshot-generation-regressed");
  if (snapshots.length > 0) {
    const again = projectTakeoverEvents(snapshots[snapshots.length - 1], cursor, {now: () => now});
    if (regressGap) {
      restartStatus = "fail";
      restartDetail = "会话间快照代次回退(snapshot-generation-regressed)";
    } else if (again.events.length > 0) {
      restartStatus = "fail";
      restartDetail = `末次快照重投又产 ${again.events.length} 条事件,游标未收敛(重读伪造)`;
    } else if (snapshots.length >= 2 || input.cursor != null) {
      restartStatus = "pass";
      restartDetail = undefined;
    }
  }
  // 3) 合并投影与直供事件 → 复用接管审计。顶层标记只认输入对象自身的全约定标记;
  // 行级标记已由投影逐事件透传,不得聚合污染真实事件(否则整个联验被判模拟)。
  const rootSim = simMarked(input);
  const combined: unknown[] = [...projected, ...(input.events ?? [])];
  const auditInput: Record<string, unknown> = {events: combined};
  if (rootSim) auditInput.simulatedOnly = true;
  const audit = auditTakeoverEvents(auditInput, options);
  // 4) 逐键事实层: 失联证据/备用在任/回执计数/进程标识/世代(模拟事件全部隔离)
  const norm = normalizeEvents(auditInput, now);
  interface Facts {
    standbyAt?: number; disconnectAts: number[]; simDisconnectAts: number[];
    receipts: number; timed: number; loginGroup?: string;
    gens: Set<number>; activePids: Map<number, Set<string>>;
  }
  const facts = new Map<string, Facts>();
  for (const e of norm.events) {
    const storeId = cleanId(e.body.storeId), platform = cleanId(e.body.platform), capability = cleanId(e.body.capability);
    if (!storeId || !platform || !capability) continue;
    const key = keyOf(storeId, platform, capability);
    let F = facts.get(key);
    if (!F) {
      F = {disconnectAts: [], simDisconnectAts: [], receipts: 0, timed: 0,
        gens: new Set<number>(), activePids: new Map<number, Set<string>>()};
      facts.set(key, F);
    }
    const sim = eventSimulated(e.raw, norm.simulated);
    const pid = cleanId(e.raw.processId) || cleanId(e.raw.writerId) || cleanId(e.raw.pid)
      || cleanId(e.raw.process_id) || cleanId(e.raw.writer_id)
      || cleanId(e.body.processId) || cleanId(e.body.writerId) || cleanId(e.body.pid)
      || cleanId(e.body.process_id) || cleanId(e.body.writer_id);
    const gen = intNum(e.body.generation);
    if (gen !== undefined) F.gens.add(gen);
    if (e.at !== undefined) F.timed += 1;
    if (e.kind === "record") {
      const ex = cleanId(e.body.executor), st = cleanId(e.body.status);
      const lg = cleanId(e.body.loginGroup);
      if (lg) F.loginGroup = lg;
      // 失联实迹: 02 挂起记录 / 02 active 但租约已到期(到期仍声称=失联实迹);须带时才能定序
      if (e.at !== undefined && ex === TAKEOVER_AUDIT_PRIMARY && (st === "suspended"
        || (st === "active" && finiteMs(e.body.leaseUntilMs) !== undefined && e.at >= (e.body.leaseUntilMs as number)))) {
        (sim ? F.simDisconnectAts : F.disconnectAts).push(e.at);
      }
      if (ex === TAKEOVER_AUDIT_STANDBY && (st === "active" || st === "handover") && !sim) {
        F.standbyAt = F.standbyAt ?? e.at;
      }
      if (!sim && pid && st === "active" && gen !== undefined) {
        const m = F.activePids.get(gen) ?? new Set<string>();
        m.add(pid);
        F.activePids.set(gen, m);
      }
    } else if (e.kind === "probe") {
      if (e.at !== undefined && cleanId(e.body.targetExecutor) === TAKEOVER_AUDIT_PRIMARY && e.body.ok === false) {
        (sim ? F.simDisconnectAts : F.disconnectAts).push(e.at);
      }
    } else if (e.kind === "receipt" && !sim) {
      F.receipts += 1;
    }
  }
  // 5) 逐键九项裁决(主体=storeId 登录组并列;世代=观察到的代次序列)
  const reasons: TakeoverAuditReason[] = [];
  const missing: string[] = [];
  const subjects: TakeoverAuditJointSubject[] = [];
  const keySet = new Set<string>([...audit.keys.map((k) => k.key), ...facts.keys()]);
  const detailFor = (kr: TakeoverAuditKeyReport | undefined, item: TakeoverAuditJointItemName, fallback: string) => {
    const codes = JOINT_MISSING_CODES[item];
    const msgs = (kr?.reasons ?? []).filter((r) => codes?.has(r.code)).map((r) => r.message);
    return msgs.length ? msgs.join("；") : fallback;
  };
  const mapCheck = (check: TakeoverAuditCheck | undefined, item: TakeoverAuditJointItemName,
    kr: TakeoverAuditKeyReport | undefined, fallback: string): TakeoverAuditJointItem =>
    check === "pass" ? {status: "pass"}
      : check === "fail" ? {status: "fail", detail: detailFor(kr, item, fallback)}
      : {status: "missing", detail: detailFor(kr, item, fallback)};
  for (const key of keySet) {
    const kr = audit.keys.find((k) => k.key === key);
    const F = facts.get(key) ?? {disconnectAts: [], simDisconnectAts: [], receipts: 0,
      timed: 0, gens: new Set<number>(), activePids: new Map<number, Set<string>>()};
    const [storeId = "", platform = "", capability = ""] = key.split("|");
    const kReject = (codes: Set<string>) => (kr?.reasons ?? []).some((r) => codes.has(r.code) && r.severity === "reject");
    const dualPidGen = [...F.activePids.entries()].find(([, pids]) => pids.size > 1);
    const realDisc = F.disconnectAts.some((a) => F.standbyAt === undefined || a <= F.standbyAt);
    const items: Record<TakeoverAuditJointItemName, TakeoverAuditJointItem> = {
      disconnectReal: F.standbyAt === undefined
        ? {status: "missing", detail: "缺备用接管记录(windows active/handover),失联无从判定"}
        : realDisc ? {status: "pass"}
        : F.simDisconnectAts.length > 0
          ? {status: "fail", detail: "失联仅由模拟标记(primary_simulated/simulatedOnly)声称,属人工制造失联"}
          : {status: "missing", detail: "缺02失联证据:02失败探测/主端挂起(suspended)记录/租约到期记录,且时间不晚于备用接管"},
      standbyExclusive: F.standbyAt === undefined
        ? {status: "missing", detail: "缺备用接管记录(windows active/handover)"}
        : kReject(DUAL_CODES)
          ? {status: "fail", detail: "备用在任期间存在双持冲突(dual-execution/共享登录组重叠/五店机独占/同刻互斥记录)"}
          : {status: "pass"},
      executionReceipt: F.receipts === 0
        ? {status: "missing", detail: "缺执行回执:无 executor+代次+evidenceRef 绑定的经验证回执"}
        : kReject(JOINT_MISSING_CODES.executionReceipt ?? new Set())
          ? {status: "fail", detail: detailFor(kr, "executionReceipt", "存在被拒回执")}
          : (kr?.reasons ?? []).some((r) => JOINT_MISSING_CODES.executionReceipt?.has(r.code))
            ? {status: "missing", detail: detailFor(kr, "executionReceipt", "回执证据存在缺口")}
            : {status: "pass"},
      primaryRecovery: mapCheck(kr?.checks.primaryRecovery, "primaryRecovery", kr,
        "缺主端恢复证据:连续2次02探测/同店只读验证/本键本代次新鲜回执/交还或收回完成"),
      standbyStopConfirmed: mapCheck(kr?.checks.standbyStopped, "standbyStopConfirmed", kr,
        "缺备用确认停机:standbyStopRequestedMs→standbyStopConfirmedMs 次序证据或备用挂起收回"),
      nextCycleUnique: mapCheck(kr?.checks.nextCycleUnique, "nextCycleUnique", kr,
        "缺下一周期唯一执行证据:nextCycleTaskId+nextCycleUniqueExecution=true"),
      ordering: kReject(JOINT_ORDER_CODES)
        ? {status: "fail", detail: detailFor(kr, "ordering", "事件序列存在时间倒退/次序违例")}
        : F.timed >= 2 ? {status: "pass"}
        : {status: "missing", detail: "带时事件不足2条,无法判定次序"},
      multiProcess: F.activePids.size === 0
        ? {status: "missing", detail: "缺进程标识:事件无 processId/writerId,无法验证多进程互斥"}
        : dualPidGen
          ? {status: "fail", detail: `同键同代 g${dualPidGen[0]} 有 ${dualPidGen[1].size} 个进程同时声称 active,多进程双持`}
          : {status: "pass"},
      restartContinuity: {status: restartStatus, detail: restartDetail},
    };
    // 联验新增拒绝原因(审计未覆盖的三项)
    if (items.disconnectReal.status === "fail") {
      reasons.push({code: "disconnect-fabricated", severity: "reject", key, message: items.disconnectReal.detail ?? ""});
    }
    if (items.multiProcess.status === "fail" && dualPidGen) {
      reasons.push({code: "multi-process-dual-active", severity: "reject", key, message: items.multiProcess.detail ?? ""});
    }
    // 缺口逐项点名(审计已发 missing 码的三项由 detailFor 承接,不再重复)
    for (const [name, it] of Object.entries(items) as [TakeoverAuditJointItemName, TakeoverAuditJointItem][]) {
      if (it.status === "missing") missing.push(`${key}:${name}(${JOINT_ITEM_LABEL[name]}) — ${it.detail ?? ""}`);
      else if (it.status === "fail") missing.push(`${key}:${name}(${JOINT_ITEM_LABEL[name]}) FAIL — ${it.detail ?? ""}`);
    }
    subjects.push({key, storeId, platform, capability, loginGroup: F.loginGroup,
      generations: [...F.gens].sort((a, b) => a - b), items});
  }
  subjects.sort((a, b) => a.key.localeCompare(b.key));
  if (restartStatus === "fail") {
    reasons.push({code: regressGap ? "restart-generation-regressed" : "restart-cursor-diverged",
      severity: "reject", message: restartDetail ?? "重启续投未收敛"});
  }
  const anyFail = subjects.some((s) => Object.values(s.items).some((i) => i.status === "fail")) || restartStatus === "fail";
  const anyMissing = subjects.some((s) => Object.values(s.items).some((i) => i.status === "missing"));
  const verdict: TakeoverAuditVerdict =
    audit.verdict === "rejected" || anyFail ? "rejected"
    : audit.verdict === "pass" && !anyMissing ? "pass" : "unverified";
  return {schema: "h49-takeover-joint-v1", generatedAt: now, verdict, subjects,
    missing, reasons, restart: {status: restartStatus, detail: restartDetail}, audit,
    projection: {events: projected, cursor, gaps, simulated, sessions: snapshots.length}};
}

// ── 主线只读接口: 白名单 invoke + 注入式取数 → 报告与判定原因(全程零写) ──
export const TAKEOVER_AUDIT_READ_CMDS = new Set(["prism_ops_report"]);
export interface TakeoverAuditInvoke {
  (cmd: string, args?: Record<string, unknown>): Promise<unknown>;
}
export function makeTakeoverAuditReadInvoke(invoke: TakeoverAuditInvoke): TakeoverAuditInvoke {
  return async (cmd, args) => {
    if (!TAKEOVER_AUDIT_READ_CMDS.has(cmd)) throw new Error(`audit_read_only: ${cmd}`);
    return invoke(cmd, args);
  };
}
export type TakeoverAuditReader = () => Promise<unknown> | unknown;
export async function auditTakeoverReadView(read: TakeoverAuditReader, options: TakeoverAuditOptions = {}): Promise<TakeoverAuditReport> {
  const view = await read();
  return auditTakeoverEvents(view, options);
}

// ── 判定原因导出: 供主线只读展示与落账定位 ──
export function formatTakeoverAuditReasons(report: TakeoverAuditReport): string[] {
  const out = report.reasons.map((r) => `[${r.severity}] ${r.code}${r.key ? ` ${r.key}` : ""} — ${r.message}`);
  if (!out.length) out.push(`[ok] verdict=${report.verdict} — 无拒绝或缺口原因`);
  return out;
}
