// H49-H 1802H: 真实接管事件格式只读装载器(纯函数,零写)。
// 统一装载 W04 风格 {events}、status_json 快照序列、探测批 JSONL/行数组、
// H49StoreChannelObservation 实测观察,产出可直接喂 auditTakeoverJoint /
// makeTakeoverPanelFeedHost 的 sessions+events,并验证**一条连续时间线**:
//   02失联 → 备用独占 → 执行回执 → 02恢复 → 备用停止 → 下一周期唯一
// 拒绝: 心跳证据缺口(关键窗口相邻证据间隔超租约宽度)、错误代次(审计层透传)、
// 混合门店、混合模拟、乱序。缺证据记缺项判 unverified,不推断通过。
//
// 主线绑定(loadTakeoverSnapshots binding):
//   import {loadTakeoverSnapshots} from "./prism-takeover-loader";
//   const out = loadTakeoverSnapshots({
//     snapshots: opsReportFrames,        // [{snapshot: statusJson, at: readMs}] 按读取序
//     probeLines: probeBatchJsonlText,   // prism-ops-takeover-probes-<batch>.jsonl 文本(可选)
//     observations: channelObservations, // H49StoreChannelObservation[](可选)
//   }, {now: Date.now, writerId: "ops-manager-host"});
//   if (out.verdict === "pass") { /* 时间线连续且九项联验全过 */ }
//   // out.sessions/out.events 可直接喂 makeTakeoverPanelFeedHost 做跨重启持续验收;
//   // out.timelines 给面板逐键展示六阶段时刻;out.reasons 为拒绝/缺项原因。
//   // 约束: 输入必须按源内时间单调(真实消费顺序),乱序输入即拒,不重排不伪造。

import {
  auditTakeoverJoint,
  projectTakeoverEvents,
  simMarked,
  type TakeoverAuditCursor,
  type TakeoverAuditEvent,
  type TakeoverAuditJointReport,
} from "./prism-takeover-audit";
import {
  buildTakeoverPanelKeys,
  normalizeOpsReportSnapshot,
  normalizeProbeReportLine,
  normalizeProbeBatchJsonl,
  normalizeStoreChannelObservation,
  type TakeoverPanelKeyFeed,
  type TakeoverRealNormalizeGap,
} from "./prism-takeover-panel-feed";

const LEASE_MS = 15 * 60_000;
const PRIMARY = "02";
const STANDBY = "windows";

export type TakeoverTimelineStage =
  "disconnect" | "standbyExclusive" | "executionReceipt"
  | "primaryRecovery" | "standbyStop" | "nextCycle";
export const TIMELINE_STAGES: readonly TakeoverTimelineStage[] = Object.freeze([
  "disconnect", "standbyExclusive", "executionReceipt",
  "primaryRecovery", "standbyStop", "nextCycle",
]);

export interface TakeoverLoaderReason {code: string; message: string; key?: string}
export interface TakeoverTimeline {
  key: string; storeId: string; platform: string; capability: string;
  stages: Partial<Record<TakeoverTimelineStage, number>> & {recoveryComplete?: number};
  missing: TakeoverTimelineStage[];
  continuous: boolean;
  heartbeatGaps: {fromMs: number; toMs: number; widthMs: number}[];
}
export interface TakeoverLoaderInput {
  events?: unknown[];
  snapshots?: unknown[];
  takeovers?: unknown[];
  probes?: unknown[];
  probeLines?: string;
  observations?: unknown[];
}
export interface TakeoverLoaderOptions {
  now?: () => number;
  writerId?: string;
  expectStoreId?: string;
  allowMultiStore?: boolean;
  heartbeatMs?: number;
}
export interface TakeoverLoaderOutput {
  verdict: "pass" | "rejected" | "unverified";
  sessions: {snapshot: unknown; at: number | undefined}[];
  events: TakeoverAuditEvent[];
  timelines: TakeoverTimeline[];
  reasons: TakeoverLoaderReason[];
  gaps: TakeoverRealNormalizeGap[];
  joint: TakeoverAuditJointReport;
  simulated: boolean;
  stats: {snapshots: number; probes: number; observations: number; events: number; keys: number};
}

const rec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const id = (v: unknown) => typeof v === "string" ? v.trim() : "";
const ms = (v: unknown): number | undefined => typeof v === "number" && Number.isFinite(v) ? v : undefined;
const intN = (v: unknown): number | undefined => typeof v === "number" && Number.isInteger(v) ? v : undefined;
const keyOf = (s: string, p: string, c: string) => `${s}|${p}|${c}`;

// W04 风格/平铺事件 kind 推断(对齐 h50-w04-failover-timeline inferKind 语义)
function inferKind(item: Record<string, unknown>): string | undefined {
  if (rec(item.probe)) return "probe";
  if (rec(item.receipt)) return "receipt";
  if (rec(item.cycle)) return "cycle";
  if (rec(item.record)) return "record";
  if (item.targetExecutor !== undefined) return "probe";
  if (item.nextCycleTaskId !== undefined || item.nextCycleUniqueExecution !== undefined) return "cycle";
  if (item.validatedAtMs !== undefined || item.receiptId !== undefined
    || (item.evidenceRef !== undefined
      && (item.executor !== undefined || item.executorSeat !== undefined || item.result !== undefined))) return "receipt";
  if (item.status !== undefined && (item.executor !== undefined || item.executorSeat !== undefined)) return "record";
  return undefined;
}

// 事件体提取(归一化 W04/直供两种包装)
function eventBody(e: TakeoverAuditEvent): Record<string, unknown> | undefined {
  const k = e.kind;
  if (k === "record") return rec(e.record) ? e.record as Record<string, unknown> : undefined;
  if (k === "probe") return rec(e.probe) ? e.probe as Record<string, unknown> : undefined;
  if (k === "receipt") return rec(e.receipt) ? e.receipt as Record<string, unknown> : undefined;
  if (k === "cycle") return rec(e.cycle) ? e.cycle as Record<string, unknown> : undefined;
  return undefined;
}
function bodyOf(e: TakeoverAuditEvent): Record<string, unknown> {
  return eventBody(e) ?? {};
}
function bodyKey(b: Record<string, unknown>): string {
  return keyOf(id(b.storeId), id(b.platform), id(b.capability));
}
function eventSimulated(e: TakeoverAuditEvent): boolean {
  if (simMarked(e)) return true;
  const b = bodyOf(e);
  return simMarked(b);
}

export function loadTakeoverSnapshots(
  input: TakeoverLoaderInput | unknown[] = {},
  options: TakeoverLoaderOptions = {},
): TakeoverLoaderOutput {
  const now = options.now ?? (() => Date.now());
  const heartbeatMs = options.heartbeatMs ?? LEASE_MS;
  const writerId = options.writerId;
  const reasons: TakeoverLoaderReason[] = [];
  const gaps: TakeoverRealNormalizeGap[] = [];
  const src: TakeoverLoaderInput = Array.isArray(input) ? {events: input} : rec(input) ? input as TakeoverLoaderInput : {};

  // ── 1) 分源摄入(各源内部必须时间单调,乱序即拒 input-disorder) ──
  type Tagged = {at: number | undefined; seq: number; events: TakeoverAuditEvent[]};
  const lanes: Tagged[] = [];
  let seqNo = 0;
  const mono = (ats: (number | undefined)[], lane: string) => {
    let prev: number | undefined;
    for (const a of ats) {
      if (a === undefined) continue;
      if (prev !== undefined && a < prev) {
        reasons.push({code: "input-disorder", message: `${lane} 输入时间倒退,装载拒绝(不重排不伪造)`});
        return false;
      }
      prev = a;
    }
    return true;
  };

  // 快照序列: 逐帧投影,游标串联
  const sessions: {snapshot: unknown; at: number | undefined}[] = [];
  let cursor: TakeoverAuditCursor | undefined;
  let rootSimulated = false;
  const snapFrames: {snapshot: unknown; at: number | undefined}[] = [];
  if (Array.isArray(src.snapshots)) {
    for (const item of src.snapshots) {
      if (rec(item) && item.snapshot !== undefined) {
        snapFrames.push({snapshot: item.snapshot, at: ms(item.at)});
      } else {
        snapFrames.push({snapshot: item, at: undefined});
      }
    }
  } else if (Array.isArray(src.takeovers)) {
    snapFrames.push({snapshot: {takeovers: src.takeovers}, at: undefined});
  }
  mono(snapFrames.map((f) => f.at), "snapshots");
  const snapLaneEvents: TakeoverAuditEvent[] = [];
  let simFrameCount = 0;
  for (const frame of snapFrames) {
    const nr = normalizeOpsReportSnapshot(frame.snapshot, {writerId});
    if (nr.simulated) { rootSimulated = true; simFrameCount += 1; }
    const proj = projectTakeoverEvents(nr.snapshot, cursor, {now: frame.at !== undefined ? () => frame.at as number : now});
    cursor = proj.cursor;
    gaps.push(...proj.gaps.map((g) => ({code: g.code, message: g.message, key: g.key})));
    snapLaneEvents.push(...proj.events);
    sessions.push({snapshot: nr.snapshot, at: frame.at});
  }
  lanes.push({at: undefined, seq: seqNo++, events: snapLaneEvents});

  // 探测: 行数组或 JSONL 文本
  const probeEvents: TakeoverAuditEvent[] = [];
  if (typeof src.probeLines === "string") {
    const n = normalizeProbeBatchJsonl(src.probeLines, {writerId});
    probeEvents.push(...n.events);
    gaps.push(...n.gaps);
  }
  if (Array.isArray(src.probes)) {
    for (const line of src.probes) {
      const n = normalizeProbeReportLine(line, {writerId});
      probeEvents.push(...n.events);
      gaps.push(...n.gaps);
    }
  }
  mono(probeEvents.map((e) => ms((e.probe as Record<string, unknown>)?.reportedAtMs) ?? ms(e.at)), "probes");
  lanes.push({at: undefined, seq: seqNo++, events: probeEvents});

  // 实测观察
  const obsEvents: TakeoverAuditEvent[] = [];
  if (Array.isArray(src.observations)) {
    for (const ob of src.observations) {
      const n = normalizeStoreChannelObservation(ob, {writerId});
      obsEvents.push(...n.events);
      gaps.push(...n.gaps);
    }
  }
  mono(obsEvents.map((e) => ms(e.at)), "observations");
  lanes.push({at: undefined, seq: seqNo++, events: obsEvents});

  // 直供事件(W04 风格 {kind,at,body} 或平铺)
  const directEvents: TakeoverAuditEvent[] = [];
  if (Array.isArray(src.events)) {
    src.events.forEach((item, index) => {
      if (!rec(item)) {
        gaps.push({code: "invalid-event", message: `事件#${index} 不是对象`});
        return;
      }
      const kind = typeof item.kind === "string" && ["record", "probe", "receipt", "cycle"].includes(item.kind)
        ? item.kind : inferKind(item);
      if (!kind) {
        gaps.push({code: "invalid-event", message: `事件#${index} 无法识别类型`});
        return;
      }
      const body = rec(item[kind]) ? item[kind] as Record<string, unknown> : item;
      const ev: TakeoverAuditEvent = {kind: kind as TakeoverAuditEvent["kind"], at: ms(item.at), [kind]: body} as TakeoverAuditEvent;
      if (writerId && !id((item as Record<string, unknown>).processId)) ev.processId = writerId;
      if (simMarked(item) || simMarked(body)) ev.simulated = true;
      directEvents.push(ev);
    });
  }
  mono(directEvents.map((e) => ms(e.at)), "events");
  lanes.push({at: undefined, seq: seqNo++, events: directEvents});

  // ── 2) 跨源按 at 稳定归并(各源内部已单调;无 at 事件保持源序置尾) ──
  type Item = {e: TakeoverAuditEvent; lane: number; idx: number};
  const all: Item[] = [];
  lanes.forEach((lane, li) => lane.events.forEach((e, i) => all.push({e, lane: li, idx: i})));
  const timed = all.filter((x) => ms(x.e.at) !== undefined)
    .sort((a, b) => (ms(a.e.at) as number) - (ms(b.e.at) as number) || a.lane - b.lane || a.idx - b.idx);
  const untimed = all.filter((x) => ms(x.e.at) === undefined);
  const events = [...timed.map((x) => x.e), ...untimed.map((x) => x.e)];

  // ── 3) 装载级拒绝: 混合门店 / 混合模拟 ──
  const storeSet = new Set<string>();
  for (const e of events) {
    const s = id(bodyOf(e).storeId);
    if (s) storeSet.add(s);
  }
  if (options.expectStoreId) {
    for (const s of storeSet) {
      if (s !== options.expectStoreId) {
        reasons.push({code: "mixed-stores",
          message: `装载声明单店 ${options.expectStoreId} 但混入 ${s} 事件,串店污染拒绝`});
        break;
      }
    }
  } else if (storeSet.size > 1 && options.allowMultiStore !== true) {
    reasons.push({code: "mixed-stores",
      message: `单批装载混入 ${storeSet.size} 家门店(${[...storeSet].sort().join("/")}),时间线不可信拒绝;确需多店用 allowMultiStore`});
  }
  const simCount = events.filter(eventSimulated).length;
  const allSimulated = events.length > 0 && simCount === events.length;
  const mixedSim = simCount > 0 && simCount < events.length;
  if (mixedSim) {
    reasons.push({code: "mixed-simulation",
      message: `${simCount}/${events.length} 条事件带模拟标记,真实与模拟混杂,整批拒绝`});
  }
  const simulated = allSimulated || (rootSimulated && simFrameCount === snapFrames.length && snapFrames.length > 0);

  // ── 4) 联验(会话仅供重启核查,事件已统一入序) ──
  const joint = auditTakeoverJoint(
    {sessions, sessionAt: sessions.map((s) => s.at), events, cursor, projectSessions: false},
    {now},
  );

  // ── 4.5) 实证一致性(账号/动作) ──
  reasons.push(...verifyEvidenceConsistency(events));

  // ── 5) 连续时间线提取与验证 ──
  const keySet = new Map<string, {storeId: string; platform: string; capability: string}>();
  for (const e of events) {
    const b = bodyOf(e);
    const k = bodyKey(b);
    if (id(b.storeId) && !keySet.has(k)) {
      keySet.set(k, {storeId: id(b.storeId), platform: id(b.platform), capability: id(b.capability)});
    }
  }
  const timelines: TakeoverTimeline[] = [];
  for (const [key, meta] of keySet) {
    const tl = verifyTimeline(key, meta, events.filter((e) => bodyKey(bodyOf(e)) === key), heartbeatMs);
    timelines.push(tl);
    for (const hg of tl.heartbeatGaps) {
      reasons.push({code: "heartbeat-evidence-gap", key,
        message: `心跳证据缺口: 关键窗口内 ${Math.round(hg.widthMs / 6000) / 10} 分钟无证据(超租约宽度),失联/恢复时刻不可锚定`});
    }
    if (tl.missing.length === 0) {
      // 规范偏序链: 失联→接管;接管→回执/02恢复(两者并行无序);02恢复→停备;停备→交还;交还→下一周期
      const orderPairs: [string, string][] = [
        ["disconnect", "standbyExclusive"],
        ["standbyExclusive", "executionReceipt"],
        ["standbyExclusive", "primaryRecovery"],
        ["primaryRecovery", "standbyStop"],
        ["standbyStop", "recoveryComplete"],
        ["recoveryComplete", "nextCycle"],
      ];
      for (const [before, after] of orderPairs) {
        const a = (tl.stages as Record<string, number | undefined>)[before];
        const b = (tl.stages as Record<string, number | undefined>)[after];
        if (a !== undefined && b !== undefined && b < a) {
          reasons.push({code: "timeline-disorder", key,
            message: `时间线次序倒错: ${after} 早于 ${before},违反失联→接管→回执/恢复→停备→交还→下一周期规范链`});
          break;
        }
      }
    }
  }

  // ── 6) 裁决合成 ──
  const loadRejected = reasons.some((r) =>
    ["mixed-stores", "mixed-simulation", "input-disorder", "heartbeat-evidence-gap", "timeline-disorder",
      "evidence-account-mismatch", "duplicate-execution", "next-cycle-conflict"].includes(r.code));
  const auditRejected = joint.verdict === "rejected";
  const jointFailReasons: TakeoverLoaderReason[] = joint.reasons
    .filter((r) => r.severity === "reject")
    .map((r) => ({code: r.code, message: r.message, key: r.key}));
  for (const r of jointFailReasons) {
    if (!reasons.some((x) => x.code === r.code && x.key === r.key)) reasons.push(r);
  }
  // 审计键级拒绝码透传(错误代次等)
  for (const k of joint.audit.keys) {
    for (const r of k.reasons.filter((x) => x.severity === "reject")) {
      if (!reasons.some((x) => x.code === r.code)) reasons.push({code: r.code, message: r.message, key: k.key});
    }
  }
  const timelineIncomplete = timelines.some((t) => t.missing.length > 0);
  let verdict: TakeoverLoaderOutput["verdict"];
  if (loadRejected || auditRejected || jointFailReasons.length > 0) verdict = "rejected";
  else if (simulated || timelineIncomplete || joint.verdict !== "pass") verdict = "unverified";
  else verdict = "pass";

  return {
    verdict, sessions, events, timelines, reasons, gaps, joint, simulated,
    stats: {
      snapshots: snapFrames.length,
      probes: probeEvents.length,
      observations: obsEvents.length,
      events: events.length,
      keys: keySet.size,
    },
  };
}

// ── 实证一致性(H51H1): 账号/门店/平台/动作四要素对齐;动作只执行一次 ──
// 账号: 同键事件 loginGroup 跨源不一致即拒(回执/探测/记录互核)。
// 动作: 同键同代同 taskId 业务回执有两个不同证据原件 → 重复执行拒;
//       同键同代两个不同 nextCycleTaskId → 下一周期冲突拒。原件重读幂等不算。
function verifyEvidenceConsistency(
  events: TakeoverAuditEvent[],
): TakeoverLoaderReason[] {
  const out: TakeoverLoaderReason[] = [];
  const byKey = new Map<string, TakeoverAuditEvent[]>();
  for (const e of events) {
    const k = bodyKey(bodyOf(e));
    if (!id(bodyOf(e).storeId)) continue;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k)?.push(e);
  }
  for (const [key, list] of byKey) {
    // 账号一致: 键主导 loginGroup = 首个执行权记录;后续证据不符即拒
    let domain = "";
    for (const e of list) {
      const b = bodyOf(e);
      const lg = id(b.loginGroup) || id(b.executorSubjectId);
      if (e.kind === "record" && lg && !domain) domain = lg;
      if (!domain) continue;
      if (lg && lg !== domain) {
        out.push({code: "evidence-account-mismatch", key,
          message: `实证账号不一致: ${e.kind} 证据登录主体 ${lg} 与执行权记录 ${domain} 不符,跨账号证据不算实证`});
        break;
      }
    }
    // 动作只执行一次: 业务回执按 代次+taskId 分组,不同证据原件 ≥2 → 重复执行
    const receipts = new Map<string, Set<string>>();
    for (const e of list) {
      if (e.kind !== "receipt" || eventSimulated(e)) continue;
      const b = bodyOf(e);
      if (b.probeOnly === true || b.readonly === true) continue;
      const taskId = id(b.taskId);
      if (!taskId) continue;
      const gen = intN(b.generation) ?? 0;
      const k2 = `${gen}|${taskId}`;
      if (!receipts.has(k2)) receipts.set(k2, new Set());
      const ev = id(b.evidenceRef);
      if (ev) receipts.get(k2)?.add(ev);
    }
    for (const [k2, refs] of receipts) {
      if (refs.size > 1) {
        out.push({code: "duplicate-execution", key,
          message: `同一动作 ${k2.split("|")[1]} 出现 ${refs.size} 个不同证据原件,动作被执行不止一次,不算实证`});
      }
    }
    // 下一周期唯一: 同键同代两个不同任务号 → 冲突
    const cycles = new Map<number, Set<string>>();
    for (const e of list) {
      if (e.kind !== "cycle" || eventSimulated(e)) continue;
      const b = bodyOf(e);
      const taskId = id(b.nextCycleTaskId);
      if (!taskId) continue;
      const gen = intN(b.generation) ?? 0;
      if (!cycles.has(gen)) cycles.set(gen, new Set());
      cycles.get(gen)?.add(taskId);
    }
    for (const [gen, ids2] of cycles) {
      if (ids2.size > 1) {
        out.push({code: "next-cycle-conflict", key,
          message: `代次 g${gen} 下一周期出现 ${ids2.size} 个不同任务号(${[...ids2].sort().join("/")}),违反唯一执行`});
      }
    }
  }
  return out;
}

// ── 连续时间线: 六阶段首证时刻提取 + 关键窗口心跳空洞检测 ──
function verifyTimeline(
  key: string,
  meta: {storeId: string; platform: string; capability: string},
  keyEvents: TakeoverAuditEvent[],
  heartbeatMs: number,
): TakeoverTimeline {
  const stages: TakeoverTimeline["stages"] = {};
  const timed = keyEvents.filter((e) => ms(e.at) !== undefined && !eventSimulated(e))
    .sort((a, b) => (ms(a.at) as number) - (ms(b.at) as number));
  let prevRecord: {executor: string; status: string; generation: number} | undefined;
  let standbySince: number | undefined;
  const evidenceAts: number[] = [];

  const mark = (stage: TakeoverTimelineStage | "recoveryComplete", at: number) => {
    const cur = (stages as Record<string, number | undefined>)[stage];
    if (cur === undefined || at < cur) (stages as Record<string, number>)[stage] = at;
  };

  for (const e of timed) {
    const at = ms(e.at) as number;
    const b = bodyOf(e);
    evidenceAts.push(at);
    if (e.kind === "record") {
      const executor = id(b.executor);
      const status = id(b.status);
      const generation = intN(b.generation) ?? 0;
      const lease = ms(b.leaseUntilMs);
      // 失联首证: 02挂起 / 02租约到期仍声称active
      if (executor === PRIMARY && status === "suspended") mark("disconnect", at);
      if (executor === PRIMARY && status === "active" && lease !== undefined && at >= lease) mark("disconnect", at);
      // 备用接管
      if (executor === STANDBY && (status === "active" || status === "handover")) {
        mark("standbyExclusive", at);
        if (standbySince === undefined) standbySince = at;
      }
      // 02 恢复证据(快照健康字段)
      if (standbySince !== undefined
        && ((intN(b.primaryProbeStreak) ?? 0) >= 2 || b.primaryReadonlyVerified === true
          || (b.primaryEvidenceFresh === true && ms(b.primaryEvidenceMs) !== undefined && ms(b.primaryEvidenceMs) as number > 0))) {
        mark("primaryRecovery", at);
      }
      // 备用停止确认(语义时刻优先)
      const stopCfm = ms(b.standbyStopConfirmedMs) ?? ms(b.standbyStoppedConfirmedMs);
      if (stopCfm !== undefined && stopCfm > 0) mark("standbyStop", stopCfm);
      // 交还/收回完成: 02 active 且代次+1 迁移
      if (prevRecord && executor === PRIMARY && status === "active"
        && generation === prevRecord.generation + 1
        && (prevRecord.status === "handover"
          || (prevRecord.executor === STANDBY && prevRecord.status === "suspended"))) {
        mark("recoveryComplete", at);
      }
      if (generation > 0) prevRecord = {executor, status, generation};
    } else if (e.kind === "probe") {
      const target = id(b.targetExecutor);
      if (target === PRIMARY && b.ok !== true) mark("disconnect", at);
      if (target === PRIMARY && b.ok === true && standbySince !== undefined) mark("primaryRecovery", at);
    } else if (e.kind === "receipt") {
      const probeOnly = b.probeOnly === true || b.readonly === true;
      const executor = id(b.executor) || id(b.executorSeat);
      // 旧代次回执不算实证: 代次低于当前在任代次即旧件,不进时间线计数
      const rGen = intN(b.generation);
      const curGen = prevRecord?.generation;
      const staleGen = rGen !== undefined && curGen !== undefined && rGen < curGen;
      if (!probeOnly && !staleGen) mark("executionReceipt", at);
      if (probeOnly && !staleGen && executor === PRIMARY && standbySince !== undefined) mark("primaryRecovery", at);
    } else if (e.kind === "cycle") {
      mark("nextCycle", at);
    }
  }

  const missing = TIMELINE_STAGES.filter((s) => stages[s] === undefined);
  // 心跳空洞: 关键窗口 [disconnect, recoveryComplete] 内相邻证据间隔超租约宽度
  const heartbeatGaps: TakeoverTimeline["heartbeatGaps"] = [];
  const winStart = stages.disconnect;
  const winEnd = (stages as Record<string, number | undefined>).recoveryComplete;
  if (winStart !== undefined && winEnd !== undefined) {
    const inWin = evidenceAts.filter((a) => a >= winStart && a <= winEnd).sort((a, b) => a - b);
    for (let i = 1; i < inWin.length; i++) {
      if (inWin[i] - inWin[i - 1] > heartbeatMs) {
        heartbeatGaps.push({fromMs: inWin[i - 1], toMs: inWin[i], widthMs: inWin[i] - inWin[i - 1]});
      }
    }
  }
  const continuous = missing.length === 0 && heartbeatGaps.length === 0;
  return {key, ...meta, stages, missing, continuous, heartbeatGaps};
}

// ── H51H1: 面板可绑定调用(主线 verify-host 接线点) ──
// makeTakeoverVerifyFeedPort: 完整三源实证端口,签名对齐 verifyFeedPorts.takeovers。
//   主线接线: createH49ProductionVerifyPorts 的 takeovers 可整体替换为
//     takeovers: makeTakeoverVerifyFeedPort(collectRealTakeoverEvidence, {
//       now: Date.now, writerId: "ops-manager-host", source: "h49-verify-host" })
//   collect 由主线宿主注入(真实只读收集: status_json 帧+探测批+渠道观察),
//   缺数据源时 collect 抛错——错误直通面板「读取失败/未接入」,绝不虚构。
// makeTakeoverSnapshotLoader: 轻量快照通道,签名对齐既有 deps.loadTakeoverSnapshots
//   () => Promise<unknown[]>;仅快照路径(含 probes/observations 输入即抛错,
//   提示改用完整端口——实证证据不得静默丢弃)。帧时间乱序抛错,不静默重排。

export interface TakeoverVerifyFeedPortOptions extends TakeoverLoaderOptions {
  source?: string;
}
export interface TakeoverVerifyFeed {
  takeovers: {verdict: "pass" | "rejected" | "unverified"; keys: TakeoverPanelKeyFeed[]};
  joint: TakeoverAuditJointReport;
  loader: TakeoverLoaderOutput;
  events: TakeoverAuditEvent[];
  gaps: TakeoverRealNormalizeGap[];
  simulated: boolean;
  simulatedOnly: boolean;
  source: string;
}

export function makeTakeoverVerifyFeedPort(
  collect: () => Promise<TakeoverLoaderInput> | TakeoverLoaderInput,
  options: TakeoverVerifyFeedPortOptions = {},
): () => Promise<TakeoverVerifyFeed> {
  return async () => {
    const input = await collect(); // 缺源/失败直通,诚实阻断不虚构
    const loader = loadTakeoverSnapshots(input, options);
    // 键裁决 = 联验九项 ∧ 审计 ∧ 装载层实证原因(按键上浮)
    const keys = buildTakeoverPanelKeys(loader.joint, loader.reasons);
    const anyRejected = keys.some((k) => k.verdict === "rejected");
    const allPass = keys.length > 0 && keys.every((k) => k.verdict === "pass");
    const verdict: TakeoverVerifyFeed["takeovers"]["verdict"] =
      anyRejected || loader.verdict === "rejected" ? "rejected"
        : loader.verdict === "pass" && allPass ? "pass" : "unverified";
    return {
      takeovers: {verdict, keys},
      joint: loader.joint,
      loader,
      events: loader.events,
      gaps: loader.gaps,
      simulated: loader.simulated,
      simulatedOnly: loader.simulated,
      source: options.source ?? "takeover-verify-feed-port",
    };
  };
}

export function makeTakeoverSnapshotLoader(
  collect: () => Promise<TakeoverLoaderInput | unknown[]> | TakeoverLoaderInput | unknown[],
  options: TakeoverLoaderOptions = {},
): () => Promise<unknown[]> {
  return async () => {
    const input = await collect();
    const asInput: TakeoverLoaderInput = Array.isArray(input) ? {snapshots: input}
      : rec(input) ? input as TakeoverLoaderInput : {};
    if ((asInput.probes && asInput.probes.length > 0) || asInput.probeLines
      || (asInput.observations && asInput.observations.length > 0)
      || (asInput.events && asInput.events.length > 0)) {
      throw new Error("快照通道不承载探测/观察/直供事件——实证证据不得静默丢弃,改用 makeTakeoverVerifyFeedPort");
    }
    const frames = asInput.snapshots ?? [];
    const out: unknown[] = [];
    let prev: number | undefined;
    for (const f of frames) {
      const isFrame = rec(f) && (f as Record<string, unknown>).snapshot !== undefined;
      const snap = isFrame ? (f as Record<string, unknown>).snapshot : f;
      const at = isFrame ? ms((f as Record<string, unknown>).at) : undefined;
      if (at !== undefined) {
        if (prev !== undefined && at < prev) {
          throw new Error(`快照帧时间乱序(at ${at} < ${prev}),装载拒绝——不静默重排`);
        }
        prev = at;
      }
      // 归一化: writerId 注入 + 演练标记,帧序保持输入序(不重排)
      const nr = normalizeOpsReportSnapshot(snap, {writerId: options.writerId});
      out.push(nr.snapshot);
    }
    return out;
  };
}
