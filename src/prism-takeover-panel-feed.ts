// H49-H 1455H/1506H 接管联验 → 面板喂数 只读宿主适配:
// 消费已授权业务事件流(prism_ops_report 快照会话 + 直供事件)与可重启游标,
// 复用 auditTakeoverJoint 九项联验,产出 bindH49PanelVerifyFeed 契约的
// takeovers{verdict,keys[]}。键判定由联验九项推导——绝不只拿内层 audit 报通过;
// 各 store|platform|capability 键与缺项(joint-*-missing)原样保留供面板展示。
//
// 严格区分: 真实失联(02挂起/失败探测/租约到期)vs 模拟标记(primary_simulated/
// primarySimulated/simulatedOnly 等全约定);同账号互斥(shared-login-standby-
// conflict);五店机独占(standby-machine-conflict);02恢复探测;停备确认次序;
// 下一周期唯一执行。乱序/跨重启重复/回切后迟到旧回执由联验与审计层判拒。
//
// 重启与消费失败契约(只读、纯函数、零写):
// - 摄入时即时投影: 多源事件按真实消费次序统一入积压,跨源不打乱;同快照重复摄入
//   凭游标指纹去重零产出(跨重启重复不伪造)。
// - feed() 为纯函数: 消费方(bindH49PanelVerifyFeed)失败不污染宿主,重试输出一致。
// - 游标 = 投影指纹边界,配合已消费事件积压方能完整重放;两种持久化方式:
//   (a) host.state() 全量导出{sessions,sessionAt,backlog,cursor},makeHost({state}) 原样恢复;
//   (b) 检查点模式: 持久化 {cursor: out.cursor, events: out.events},重启后
//       makeHost({bootCursor:cursor}) + ingestEvents(events) + 仅摄入新会话。
// - 游标/日志落盘失败(消费失败)→ 以旧游标重读: 指纹去重保证同快照不重复产事件,
//   提供 sessionAt 时重投影逐事件一致;审计状态机对重复同态记录幂等吸收,
//   不伪造新事实。
// 主线接入: const host=makeTakeoverPanelVerifyFeedHost({now}); 定时/收件处
// host.ingestSession(reportJson, readAt) 或 host.ingestEvents(batch); 然后
// bindH49PanelVerifyFeed({...host.feed()})——feed() 返回对象除 takeovers 外
// 携带 simulated/simulatedOnly/source,面板据此标注"核验来源为模拟不采信"。
import {
  auditTakeoverJoint,
  projectTakeoverEvents,
  simMarked,
  type TakeoverAuditCursor,
  type TakeoverAuditEvent,
  type TakeoverAuditJointItemName,
  type TakeoverAuditJointReport,
  type TakeoverAuditOptions,
  type TakeoverAuditProjectionGap,
} from "./prism-takeover-audit";

// ── 1523H 真实事件归一化(只读): 生产事件形状 → 联验事件,按实体/平台/能力/登录主体/代次对齐 ──
// 生产事实(对照 aed1f2d status_json / ProbeReportLine / H49StoreChannelObservation):
// - ops_report 快照 takeovers 行无 processId/nextCycle 字段;snap.splitPlatformTasks===true
//   为隔离演练专用开关(PRISM_OPS_SPLIT_PLATFORM=1),该快照整体属演练输出→标 simulatedOnly。
// - 探测批 prism-ops-takeover-probes-*.jsonl 行: storeId/platform/capability/loginGroup/
//   targetExecutor/generation/ok/readonly/standbyStopped/resourceHeld/reportedAtMs。
// - 五店机实测回执 H49StoreChannelObservation: taskId/generation/executorSeat(原02|原机)/
//   executorSubjectId(登录主体)/evidenceRef/at/platformConfirmedAt/nextCycleTaskId/
//   nextCycleUniqueExecution/nextCycleScheduledAt——原02与原机回执凭 executorSeat+代次对齐。
export interface TakeoverRealNormalizeGap {code: string; message: string; key?: string}
export interface TakeoverRealNormalized {
  events: TakeoverAuditEvent[];
  gaps: TakeoverRealNormalizeGap[];
}
const nrmRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const nrmId = (v: unknown) => typeof v === "string" ? v.trim() : "";
const nrmMs = (v: unknown): number | undefined => typeof v === "number" && Number.isFinite(v) ? v : undefined;
const nrmInt = (v: unknown): number | undefined => typeof v === "number" && Number.isInteger(v) ? v : undefined;
const nrmKey = (s: string, p: string, c: string) => `${s}|${p}|${c}`;

// ops_report 快照归一化: 演练开关/演练标记 → simulatedOnly;可选 writerId 注入进程标识
// (生产行本身无进程标识——writerId 是宿主对写端身份的真实声明,缺省不注入,联验 multiProcess 维持缺项)。
export function normalizeOpsReportSnapshot(
  snapshot: unknown,
  opts: {writerId?: string} = {},
): {snapshot: unknown; simulated: boolean} {
  if (!nrmRec(snapshot)) return {snapshot, simulated: false};
  const rehearsal = snapshot.splitPlatformTasks === true;
  const marked = snapshot.simulatedOnly === true || snapshot.simulated === true
    || snapshot.primary_simulated === true || snapshot.primarySimulated === true;
  const out: Record<string, unknown> = {...snapshot};
  if ((rehearsal || marked) && out.simulatedOnly !== true) out.simulatedOnly = true;
  if (opts.writerId && Array.isArray(out.takeovers)) {
    out.takeovers = out.takeovers.map((row) => nrmRec(row) && !nrmId(row.processId) && !nrmId(row.writerId)
      ? {...row, processId: opts.writerId} : row);
  }
  return {snapshot: out, simulated: rehearsal || marked};
}

// 探测批行归一化: 一条 JSONL → probe 事件;键要素/目标/代次/时间缺失记 gap 不出事件。
export function normalizeProbeReportLine(
  line: unknown,
  opts: {at?: number; writerId?: string} = {},
): TakeoverRealNormalized {
  const gaps: TakeoverRealNormalizeGap[] = [];
  if (!nrmRec(line)) return {events: [], gaps: [{code: "probe-invalid", message: "探测行不是对象"}]};
  const storeId = nrmId(line.storeId), platform = nrmId(line.platform), capability = nrmId(line.capability);
  const targetExecutor = nrmId(line.targetExecutor);
  const generation = nrmInt(line.generation);
  const reportedAtMs = nrmMs(line.reportedAtMs);
  if (!storeId || !platform || !capability) {
    return {events: [], gaps: [{code: "probe-missing-key", message: "探测行缺门店/渠道/能力", key: nrmKey(storeId, platform, capability)}]};
  }
  if (!targetExecutor || generation === undefined || reportedAtMs === undefined) {
    return {events: [], gaps: [{code: "probe-missing-fields", message: "探测行缺目标执行端/代次/报送时间", key: nrmKey(storeId, platform, capability)}]};
  }
  const sim = simMarked(line);
  return {events: [{kind: "probe", at: opts.at ?? reportedAtMs, processId: opts.writerId || undefined,
    simulated: sim || undefined,
    probe: {storeId, platform, capability,
      loginGroup: nrmId(line.loginGroup) || undefined, targetExecutor, generation,
      ok: line.ok === true, readonly: line.readonly === true,
      standbyStopped: line.standbyStopped === true, resourceHeld: line.resourceHeld === true,
      reportedAtMs, simulated: sim || undefined,
      simulatedOnly: line.simulatedOnly === true || line.simulated_only === true || undefined}}], gaps};
}

// 探测批 JSONL 文本归一化: 逐行解析,坏行记 gap 不阻断。
export function normalizeProbeBatchJsonl(
  text: string,
  opts: {at?: number; writerId?: string} = {},
): TakeoverRealNormalized {
  const events: TakeoverAuditEvent[] = [];
  const gaps: TakeoverRealNormalizeGap[] = [];
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch {
      gaps.push({code: "probe-invalid-json", message: "探测批行不是合法 JSON"});
      continue;
    }
    const one = normalizeProbeReportLine(parsed, opts);
    events.push(...one.events);
    gaps.push(...one.gaps);
  }
  return {events, gaps};
}

// 五店机实测观察归一化: H49StoreChannelObservation → 回执事件(+下一周期事件同帧)。
// 原02与原机回执按 executorSeat+generation 对齐本键;登录主体 executorSubjectId 原样透传。
// 缺键要素/证据原件记 gap 不出事件(对齐 store-machine invalid-record/missing-evidence 语义)。
export function normalizeStoreChannelObservation(
  obs: unknown,
  opts: {at?: number; writerId?: string} = {},
): TakeoverRealNormalized {
  const gaps: TakeoverRealNormalizeGap[] = [];
  if (!nrmRec(obs)) return {events: [], gaps: [{code: "observation-invalid", message: "实测记录不是对象"}]};
  const storeId = nrmId(obs.storeId), platform = nrmId(obs.platform), capability = nrmId(obs.capability);
  const taskId = nrmId(obs.taskId);
  const key = nrmKey(storeId, platform, capability);
  if (!storeId || !platform || !capability || !taskId) {
    return {events: [], gaps: [{code: "invalid-record", message: "缺门店/渠道/能力/任务号", key}]};
  }
  const evidenceRef = nrmId(obs.evidenceRef);
  if (!evidenceRef) {
    return {events: [], gaps: [{code: "missing-evidence", message: "缺执行证据原件", key}]};
  }
  const events: TakeoverAuditEvent[] = [];
  const at = nrmMs(obs.at) ?? opts.at;
  const validatedAtMs = nrmMs(obs.platformConfirmedAt) ?? at;
  const executor = nrmId(obs.executorSeat) || undefined;
  const generation = nrmInt(obs.generation);
  const sim = obs.draftOnly === true || nrmId(obs.mode) === "draft-only" || obs.simulated === true
    || obs.primary_simulated === true || obs.primarySimulated === true || obs.simulatedOnly === true;
  events.push({kind: "receipt", at, processId: opts.writerId || undefined, simulated: sim || undefined,
    receipt: {storeId, platform, capability, taskId, evidenceRef,
      receiptId: nrmId(obs.receiptId) || undefined,
      executor, executorSeat: executor, generation, validatedAtMs,
      businessDate: nrmId(obs.businessDate) || undefined,
      platformConfirmed: obs.platformConfirmed === true,
      probeOnly: obs.probeOnly === true || obs.readonly === true,
      loginGroup: nrmId(obs.loginGroup) || nrmId(obs.executorSubjectId) || undefined,
      draftOnly: obs.draftOnly === true || undefined, mode: nrmId(obs.mode) || undefined}});
  const ncy = nrmId(obs.nextCycleTaskId);
  if (ncy) {
    events.push({kind: "cycle", at, processId: opts.writerId || undefined, simulated: sim || undefined,
      cycle: {storeId, platform, capability, nextCycleTaskId: ncy, generation,
        nextCycleUniqueExecution: obs.nextCycleUniqueExecution,
        scheduledAt: nrmMs(obs.nextCycleScheduledAt)}});
  }
  return {events, gaps};
}

// ── 生产事件缺口逐项清单: 联验项 → 满足该项所需的生产事件类型 ──
export interface TakeoverProductionGap {
  key?: string;
  item: TakeoverAuditJointItemName;
  status: "fail" | "missing";
  productionEvents: string[];
  detail?: string;
}
const PRODUCTION_EVENT_NEEDS: Record<TakeoverAuditJointItemName, string[]> = {
  disconnectReal: [
    "probe批 prism-ops-takeover-probes-*.jsonl: targetExecutor=02 且 ok=false 的失败探测行",
    "ops_report 快照行: 02 status=suspended 或 active 但 leaseUntilMs 已到期(时间不晚于备用接管)",
  ],
  standbyExclusive: ["ops_report 快照行: windows active/handover 在任记录(多帧撑开区间)"],
  executionReceipt: [
    "H49StoreChannelObservation 实测回执: executorSeat+generation+evidenceRef(原02/原机分端)",
    "或 tasks[].channelEvidence 明细(status_json 输出不含 tasks,需主线明细读取)",
  ],
  primaryRecovery: [
    "probe批 02成功探测行×2连续且 readonly=true",
    "快照行 primaryProbeStreak/primaryReadonlyVerified/primaryEvidenceMs+TaskId+Fresh 字段",
  ],
  standbyStopConfirmed: [
    "快照行 standbyStopRequestedMs→standbyStopConfirmedMs 次序字段",
    "或 probe批 windows standbyStopped=true 行",
  ],
  nextCycleUnique: [
    "H49StoreChannelObservation.nextCycleTaskId/nextCycleUniqueExecution/nextCycleScheduledAt",
    "(status_json takeovers 行不含下一周期字段——必须另有观察源)",
  ],
  ordering: ["带时事件: 会话读取时刻 sessionAt / 探测 reportedAtMs / 观察 at"],
  multiProcess: [
    "processId/writerId 进程标识——生产快照行与探测行均无此字段",
    "需写入端注入,或宿主按批文件来源/读取会话真实标注 writerId",
  ],
  restartContinuity: ["多次会话快照 + 持久化游标(host.state()/cursor())"],
};
export function assessTakeoverProductionGaps(joint: TakeoverAuditJointReport): TakeoverProductionGap[] {
  const out: TakeoverProductionGap[] = [];
  for (const sub of joint.subjects) {
    for (const [name, item] of Object.entries(sub.items) as [TakeoverAuditJointItemName, {status: string; detail?: string}][]) {
      if (item.status === "pass") continue;
      out.push({key: sub.key, item: name, status: item.status as "fail" | "missing",
        productionEvents: PRODUCTION_EVENT_NEEDS[name], detail: item.detail});
    }
  }
  if (joint.restart.status !== "pass" && joint.subjects.length === 0) {
    out.push({item: "restartContinuity", status: joint.restart.status as "fail" | "missing",
      productionEvents: PRODUCTION_EVENT_NEEDS.restartContinuity, detail: joint.restart.detail});
  }
  return out;
}

// 面板契约(对齐 aed1f2d prism-h49-panel.ts bindH49PanelVerifyFeed 输入):
// input.takeovers.keys[] 每项 {key,storeId,platform,capability,verdict,
// recoveryPath,reasons[{code,message}]}；顶层 simulated/simulatedOnly/source
// 标记整源是否采信。多余字段面板忽略(Record<string,unknown> 入参)。
export interface TakeoverPanelKeyFeed {
  key: string;
  storeId: string;
  platform: string;
  capability: string;
  verdict: "pass" | "rejected" | "unverified" | string;
  recoveryPath: string;
  reasons: {code: string; message: string}[];
}
export interface TakeoverPanelFeedTakeovers {
  verdict: string;
  keys: TakeoverPanelKeyFeed[];
}
export interface TakeoverPanelFeedOut {
  takeovers: TakeoverPanelFeedTakeovers;
  joint: TakeoverAuditJointReport;              // 完整九项联验(审计/落账用)
  cursor: TakeoverAuditCursor;                  // 投影指纹游标(可持久化)
  events: unknown[];                            // 本次审计消费的全部事件(检查点持久化用)
  gaps: (TakeoverAuditProjectionGap | TakeoverRealNormalizeGap)[];
  productionGaps: TakeoverProductionGap[];      // 缺哪类生产事件逐项清单(1523H)
  simulated: boolean;
  simulatedOnly: boolean;                       // 面板顶层标记: 任一模拟→整层不采信
  source: string;
}
export interface TakeoverPanelFeedState {
  sessions: unknown[];                          // 摄入过的快照(重启连续性证据)
  sessionAt: (number | undefined)[];
  backlog: unknown[];                           // 统一消费顺序事件积压(含投影产出)
  cursor: TakeoverAuditCursor | null;           // 摄入游标(投影指纹,重启去重边界)
}
export interface TakeoverPanelFeedHostOptions {
  now?: () => number;
  bootCursor?: TakeoverAuditCursor | null;      // 重启恢复的投影游标(首启种子)
  state?: TakeoverPanelFeedState | null;        // host.state() 导出的恢复快照
  source?: string;
}
export interface TakeoverPanelFeedHost {
  ingestSession(snapshot: unknown, at?: number): void;
  ingestEvent(event: unknown): void;
  ingestEvents(events: readonly unknown[]): void;
  // 1523H 生产形状入口: ops_report 快照(自动演练标记)/探测批 JSONL/五店机实测观察
  ingestOpsReport(snapshot: unknown, at?: number, opts?: {writerId?: string}): void;
  ingestProbeJsonl(text: string, opts?: {at?: number; writerId?: string}): void;
  ingestObservation(obs: unknown, opts?: {at?: number; writerId?: string}): void;
  feed(options?: TakeoverAuditOptions): TakeoverPanelFeedOut;
  cursor(): TakeoverAuditCursor;
  state(): TakeoverPanelFeedState;
}

const JOINT_ITEM_ORDER: TakeoverAuditJointItemName[] = [
  "disconnectReal", "standbyExclusive", "executionReceipt", "primaryRecovery",
  "standbyStopConfirmed", "nextCycleUnique", "ordering", "multiProcess", "restartContinuity",
];

// 面板键构造(共享): 联验九项 ∧ 审计键裁决 → bindH49PanelVerifyFeed 契约键数组。
// extraReasons 为装载层附加原因(实证一致性等),按 key 上浮进键 reasons 并参与键裁决:
// 附加拒绝码存在时键不得报 pass——实证违例与联验违例同级。
export function buildTakeoverPanelKeys(
  joint: TakeoverAuditJointReport,
  extraReasons: {code: string; message: string; key?: string}[] = [],
): TakeoverPanelKeyFeed[] {
  const keys: TakeoverPanelKeyFeed[] = joint.subjects.map((sub) => {
    const ak = joint.audit.keys.find((k) => k.key === sub.key);
    const issues = JOINT_ITEM_ORDER
      .map((name) => ({name, item: sub.items[name]}))
      .filter((x) => x.item.status !== "pass")
      .sort((a, b) => (a.item.status === b.item.status ? 0 : a.item.status === "fail" ? -1 : 1));
    const itemFail = issues.some((x) => x.item.status === "fail");
    const itemMissing = issues.some((x) => x.item.status === "missing");
    const extra = extraReasons.filter((r) => r.key === sub.key || r.key === undefined);
    const extraReject = extra.some((r) => !r.code.endsWith("-missing") && !r.code.startsWith("missing-"));
    const verdict = itemFail || extraReject || ak?.verdict === "rejected" ? "rejected"
      : ak?.verdict === "pass" && !itemMissing && extra.length === 0 ? "pass" : "unverified";
    const jointReasons = issues.map((x) => ({
      code: `joint-${x.name}-${x.item.status === "fail" ? "fail" : "missing"}`,
      message: x.item.detail ?? JOINT_ITEM_LABEL_FALLBACK[x.name],
    }));
    const auditReasons = (ak?.reasons ?? []).map((r) => ({code: r.code, message: r.message}));
    // 联验层原因(人工失联/多进程双持/重启分叉)带 key 归属,一并上浮给面板
    const jointLayerReasons = joint.reasons.filter((r) => r.key === sub.key)
      .map((r) => ({code: r.code, message: r.message}));
    const extraKeyReasons = extra.map((r) => ({code: r.code, message: r.message}));
    const seen = new Set<string>();
    // 拒绝/失败类优先,缺项随后——九项缺项同时存在时不得把审计层真实拒绝码挤出面板
    const merged = [...extraKeyReasons, ...jointReasons, ...jointLayerReasons, ...auditReasons]
      .filter((r) => (seen.has(r.code) ? false : (seen.add(r.code), true)));
    const rank = (code: string) => code.endsWith("-missing") || code.startsWith("missing-") ? 1 : 0;
    const reasons = merged.sort((a, b) => rank(a.code) - rank(b.code)).slice(0, 16);
    return {
      key: sub.key, storeId: sub.storeId, platform: sub.platform, capability: sub.capability,
      verdict, recoveryPath: ak?.recoveryPath ?? "none", reasons,
    };
  });
  keys.sort((a, b) => a.key.localeCompare(b.key));
  return keys;
}

export function makeTakeoverPanelFeedHost(options: TakeoverPanelFeedHostOptions = {}): TakeoverPanelFeedHost {
  // 宿主在摄入时即时投影并统一入消费顺序积压——多源事件(快照/探测批/实测观察)
  // 按真实消费次序进入审计,跨源不错乱;同快照重复摄入凭游标指纹去重零产出。
  const sessions: unknown[] = [];
  const sessionAt: (number | undefined)[] = [];
  const backlog: unknown[] = [];
  const projGaps: TakeoverAuditProjectionGap[] = [];
  let liveCursor: TakeoverAuditCursor = {...(options.bootCursor ?? {})};
  if (options.state) {
    sessions.push(...options.state.sessions);
    sessionAt.push(...options.state.sessionAt);
    backlog.push(...options.state.backlog);
    if (options.state.cursor) liveCursor = {...options.state.cursor};
  }
  const now = options.now ?? (() => Date.now());
  const source = options.source ?? "prism_takeover_panel_feed";
  const normGaps: TakeoverRealNormalizeGap[] = [];

  let ingestSimulated = false;
  const projectIn = (snapshot: unknown, at?: number) => {
    const p = projectTakeoverEvents(snapshot, liveCursor,
      {now: at !== undefined ? () => at : now});
    liveCursor = p.cursor;
    backlog.push(...p.events);
    projGaps.push(...p.gaps);
    if (p.simulated) ingestSimulated = true;
  };

  const host: TakeoverPanelFeedHost = {
    ingestSession(snapshot, at) {
      // 主线单参调用兜底: 显式 at 优先,缺省取快照自带 generatedAt(原读取时刻),
      // 避免逐帧 ingestSession(snap) 时全部帧塌缩到当前时刻、时间线证据失真。
      const snapAt = at ?? (nrmRec(snapshot) ? nrmMs(snapshot.generatedAt) : undefined);
      sessions.push(snapshot);
      sessionAt.push(snapAt);
      projectIn(snapshot, snapAt);
    },
    ingestEvent(event) { backlog.push(event); },
    ingestEvents(events) { backlog.push(...events); },
    ingestOpsReport(snapshot, at, ingestOpts = {}) {
      const n = normalizeOpsReportSnapshot(snapshot, ingestOpts);
      sessions.push(n.snapshot);
      sessionAt.push(at);
      projectIn(n.snapshot, at);
    },
    ingestProbeJsonl(text, ingestOpts = {}) {
      const n = normalizeProbeBatchJsonl(text, ingestOpts);
      backlog.push(...n.events);
      normGaps.push(...n.gaps);
    },
    ingestObservation(obs, ingestOpts = {}) {
      const n = normalizeStoreChannelObservation(obs, ingestOpts);
      backlog.push(...n.events);
      normGaps.push(...n.gaps);
    },
    feed(auditOptions = {}) {
      // 事件已在摄入时统一入序;sessions 仅供联验重启幂等核查(不重投)
      const joint = auditTakeoverJoint(
        {sessions, sessionAt, events: backlog, cursor: liveCursor, projectSessions: false},
        {...auditOptions, now: auditOptions.now ?? now},
      );
      // 键判定 = 联验九项 ∧ 审计键裁决: 任一 fail→rejected;审计 pass 且九项全 pass→pass
      const keys = buildTakeoverPanelKeys(joint);
      // 模拟来源检测: 摄入时投影旗标 + 积压事件逐条全约定扫描(事件/记录体层)
      const simulated = ingestSimulated || joint.projection.simulated === true
        || backlog.some((e) => {
          if (!nrmRec(e)) return false;
          if (simMarked(e)) return true;
          return [e.record, e.probe, e.receipt, e.cycle].some((b) => simMarked(b));
        });
      const out: TakeoverPanelFeedOut = {
        takeovers: {verdict: joint.verdict, keys},
        joint,
        cursor: liveCursor,
        events: backlog.map((e) => e),
        gaps: [...projGaps, ...joint.projection.gaps, ...normGaps],
        productionGaps: assessTakeoverProductionGaps(joint),
        simulated,
        simulatedOnly: simulated,
        source,
      };
      return out;
    },
    cursor() { return {...liveCursor}; },
    state() {
      return {
        sessions: sessions.map((s) => s),
        sessionAt: sessionAt.map((t) => t),
        backlog: backlog.map((e) => e),
        cursor: {...liveCursor},
      };
    },
  };
  return host;
}

const JOINT_ITEM_LABEL_FALLBACK: Record<TakeoverAuditJointItemName, string> = {
  disconnectReal: "真实失联", standbyExclusive: "备用独占", executionReceipt: "执行回执",
  primaryRecovery: "02恢复", standbyStopConfirmed: "备用确认停机", nextCycleUnique: "下一周期唯一",
  ordering: "乱序", multiProcess: "多进程", restartContinuity: "重启续投",
};
