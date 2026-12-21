// H49-C 十一席调度桌面消费面板：蜂巢实验室内的虚构样例。
// 展示待绑定岗位、独立身份、能力额度、备援决策、任务检查点和规则兜底；
// 不接真实账号、额度回执、平台写入或 06 主对话。

import {
  type H49RunResult,
} from "./prism-h49-orchestrator";
import {
  buildH49StoreMachineStatus,
  createH49TeamScheduler,
  planH49RuleExecution,
  renderH49StoreMachineStatus,
  renderH49TeamBoard,
  type H49SeatAuthorization,
  type H49SeatBindingInput,
  type H49SeatId,
  type H49StoreMachineGap,
  type H49StoreMachineStatus,
  type H49TeamScheduler,
} from "./prism-h49-team";
import {buildH49VerifyFeedInput, type H49VerifyFeedPorts} from "./prism-verify-feed-consumer";

// 1332C：会话级面板标记——模拟回执、撤权、当前账号与收件错误。
// 只存在本面板会话内；新报告入账或切账号时按规则清除，不写回上游模块。
interface H49PanelMarks {
  simulated: Map<string, {receiptId: string; at: number}>;
  revokedAuthIds: string[];
  activeAccount: string;
  lastError?: string;
}

// 1341C：面板到 F/G/H 核验输出的单一只读绑定层。F=飞书同日同店原件对账
// （devin/h49-f-feishu reconcileDailyOriginals）、G=评价回执六段核验
// （devin/h49-g-receipts auditReviewReceipts）、H=主备接管/回切证据核验
// （devin/h49-h-recovery auditTakeoverEvents）。三个模块不在本分支，
// 用结构鸭子类型对接输出，不写回、不产记录、永不升级本地列为绿。
export interface H49PanelVerifyFeed {
  feishu?: {
    day?: unknown;
    channels?: {
      locator?: {store?: unknown; platform?: unknown; businessDay?: unknown};
      status?: unknown;
      missingFields?: unknown;
      late?: unknown;
      staleIgnored?: unknown;
      detail?: unknown;
      day?: unknown; blockReason?: unknown; nextStep?: unknown;
    }[];
  } | null;
  reviews?: {
    entries?: {
      storeId?: unknown; platform?: unknown; reviewId?: unknown;
      stage?: unknown; stageLabel?: unknown; nextStep?: unknown; sendAllowed?: unknown;
      batchDay?: unknown;
    }[];
  } | null;
  takeovers?: {
    verdict?: unknown;
    keys?: {
      key?: unknown; storeId?: unknown; platform?: unknown; capability?: unknown;
      verdict?: unknown; recoveryPath?: unknown;
      reasons?: {code?: unknown; message?: unknown}[];
      businessDay?: unknown; blockReason?: unknown; nextStep?: unknown;
    }[];
  } | null;
}

interface H49PanelVerifyState {
  feishu: Map<string, {status: string; late: boolean; missingFields: number; detail?: string; day?: string; blockReason?: string; nextStep?: string}>;
  reviews: Map<string, {stage: string; stageLabel: string; nextStep: string; count: number; day?: string}>;
  takeovers: Map<string, {verdict: string; recoveryPath: string; reasons: string[]; day?: string; blockReason?: string; nextStep?: string}>;
  businessDay: string;
  blocked: string[];
  simulated: boolean;
  at: number;
}

const VERIFY_SIM_RE = /simulat|mock|fict|test[-_]?fixture|rehearsal|虚构|模拟/i;
const cleanStr = (v: unknown) => typeof v === "string" ? v.trim() : "";

// 主线调用点：F/G/H 核验输出落这里即被面板只读标注。输入整体标模拟
// （simulated/simulatedOnly 或来源含模拟字样）则整层不采信，只显示来源。
export function bindH49PanelVerifyFeed(input: H49PanelVerifyFeed & Record<string, unknown>): void {
  const s = session();
  const simulated = input.simulated === true || input.simulatedOnly === true
    || VERIFY_SIM_RE.test([cleanStr(input.source), cleanStr(input.sourceKind)].join(" "));
  const feishu: H49PanelVerifyState["feishu"] = new Map();
  for (const ch of input.feishu?.channels ?? []) {
    const store = cleanStr(ch?.locator?.store), platform = cleanStr(ch?.locator?.platform);
    if (!store || !platform) continue;
    feishu.set(`${store}|${platform}`, {
      status: cleanStr(ch?.status) || "unknown",
      late: ch?.late === true,
      missingFields: Array.isArray(ch?.missingFields) ? ch.missingFields.length : 0,
      detail: cleanStr(ch?.detail) || undefined,
      day: cleanStr(ch?.day) || undefined,
      blockReason: cleanStr(ch?.blockReason) || undefined,
      nextStep: cleanStr(ch?.nextStep) || undefined,
    });
  }
  const REVIEW_SEVERITY: Record<string, number> = {conflict: 5, status_unknown: 4, reserved: 3, drafted: 2, collected: 1, displayed: 0};
  const reviews: H49PanelVerifyState["reviews"] = new Map();
  for (const e of input.reviews?.entries ?? []) {
    const store = cleanStr(e?.storeId), platform = cleanStr(e?.platform);
    const stage = cleanStr(e?.stage);
    if (!store || !platform || !stage) continue;
    const key = `${store}|${platform}`;
    const prior = reviews.get(key);
    const item = {stage, stageLabel: cleanStr(e?.stageLabel) || stage, nextStep: cleanStr(e?.nextStep), count: (prior?.count ?? 0) + 1, day: cleanStr(e?.batchDay) || undefined};
    reviews.set(key, !prior || (REVIEW_SEVERITY[stage] ?? 0) > (REVIEW_SEVERITY[prior.stage] ?? 0) ? item : {...item, stage: prior.stage, stageLabel: prior.stageLabel, nextStep: prior.nextStep, day: item.day ?? prior.day});
  }
  const takeovers: H49PanelVerifyState["takeovers"] = new Map();
  for (const k of input.takeovers?.keys ?? []) {
    const key = cleanStr(k?.key) || [k?.storeId, k?.platform, k?.capability].map(cleanStr).join("|");
    if (key === "||") continue;
    takeovers.set(key, {
      verdict: cleanStr(k?.verdict) || "unknown",
      recoveryPath: cleanStr(k?.recoveryPath) || "none",
      reasons: (k?.reasons ?? []).map((r) => cleanStr(r?.code) || cleanStr(r?.message)).filter(Boolean).slice(0, 3),
      day: cleanStr(k?.businessDay) || undefined,
      blockReason: cleanStr(k?.blockReason) || undefined,
      nextStep: cleanStr(k?.nextStep) || undefined,
    });
  }
  const businessDay = cleanStr((input as Record<string, unknown>).businessDay);
  const blocked = Array.isArray((input as Record<string, unknown>).blocked)
    ? ((input as Record<string, unknown>).blocked as unknown[]).filter((b): b is string => typeof b === "string" && !!b.trim()).slice(0, 8)
    : [];
  s.verifyFeed = {feishu, reviews, takeovers, businessDay, blocked, simulated, at: NOW()};
  queueMicrotask(() => panelRerender?.());
}

interface H49PanelSession {
  scheduler: H49TeamScheduler;
  log: string[];
  rulePlan?: ReturnType<typeof planH49RuleExecution>;
  // 工单编排器隔离会话(主线集成): 后端命令回执+待回传计数
  orchPending?: unknown[];
  lastRun?: H49RunResult;
  storeMachine?: H49StoreMachineStatus;
  marks: H49PanelMarks;
  verifyFeed?: H49PanelVerifyState;
  // H51C1：按「账号|业务日」单次加载——已成功/失败/丢弃都标记，
  // 重绑不再自动回读（断 初始回读→rerender→重绑 自循环）；
  // 在途键防重入，序号令牌保证最新一次胜出、旧页输出丢弃。
  verifyLoadedKey?: string;
  verifyInFlightKey?: string;
  verifyFlightSeq?: number;
}

let h49Session: H49PanelSession | null = null;
const NOW = () => Date.now();

const FICTION_SCOPE = {
  projectIds: ["h49-isolated"],
  storeIds: ["store-fiction-a"],
  channels: ["douyin-fiction"],
  entities: ["store-fiction-a"],
  platforms: ["douyin-fiction"],
};

function sampleAuthorization(id: string, seat: H49SeatId): H49SeatAuthorization {
  return {
    authorizationId: id,
    seat,
    capabilities: ["text-inference", "image", "tool", "feishu-readwrite"],
    scope: {...FICTION_SCOPE},
    validUntilMs: NOW() + 86400000,
    status: "active" as const,
  };
}

function bindInput(seat: "07" | "08" | "09"): H49SeatBindingInput {
  const role = seat === "07" ? "投放直播增长" : seat === "08" ? "品牌营销策划" : "经营数据分析";
  const subjectId = `h49-fiction-${seat}-subject`;
  return {
    seat,
    role,
    identity: {
      subjectId,
      accountAlias: `fiction-${seat}`,
      verifier: "test-fixture" as const,
      verifiedAt: NOW() - 1000,
    },
    capabilities: ["text-inference", "image", "tool", "feishu-readwrite"] as ("text-inference" | "image" | "tool" | "feishu-readwrite")[],
    authorizations: [sampleAuthorization(`auth-${seat}-fiction`, seat)],
  };
}

function freshMarks(): H49PanelMarks {
  return {simulated: new Map(), revokedAuthIds: [], activeAccount: "fiction-acct-1"};
}

function session(): H49PanelSession {
  if (!h49Session) h49Session = {scheduler: createH49TeamScheduler({now: NOW}), log: [], marks: freshMarks()};
  return h49Session;
}

// 更新后清除过期状态：新报告入账后，丢弃不在新行集合中或早于生成窗口的模拟标记，
// 并清掉已被新数据解决的收件错误。
function pruneH49PanelMarks(s: H49PanelSession, status: H49StoreMachineStatus) {
  const keys = new Set(status.rows.map((row) => row.key));
  const floor = status.generatedAt - status.staleAfterMs;
  for (const [key, mark] of s.marks.simulated) {
    if (!keys.has(key) || mark.at < floor) s.marks.simulated.delete(key);
  }
  if (s.marks.lastError && status.stats.accepted > 0) s.marks.lastError = undefined;
}

export function resetH49Panel() {
  h49Session = null;
}

export function h49PanelState() {
  const s = session();
  return {snapshot: s.scheduler.snapshot(), log: [...s.log], rulePlan: s.rulePlan ? {...s.rulePlan} : undefined, storeMachine: s.storeMachine};
}

export interface H49StoreMachineIngestResult {
  status: "accepted" | "rejected";
  records: number;
  accepted: number;
  rejected: number;
  rows: number;
  generatedAt: number;
  gaps: H49StoreMachineGap[];
}

// 收件→刷新链路：bindH49Panel 注册的重绘回调；收件后自动触发一次面板刷新，
// 未绑定（测试/无界面）时为空操作。
let panelRerender: (() => void) | undefined;

// 主线调用点：把五店机脱敏实测记录（ops_report status_json 的 takeovers/
// channelEvidence 等裁剪字段）传入这里；不接真实飞书、账号或平台写入。
// options.now 仅供测试注入时钟；收件成功后经 panelRerender 通知界面刷新。
export function ingestH49StoreMachineReport(input: unknown, options: {now?: () => number} = {}): H49StoreMachineIngestResult {
  const s = session();
  const status = buildH49StoreMachineStatus(input, {now: options.now ?? NOW});
  s.storeMachine = status;
  pruneH49PanelMarks(s, status);
  const invalidReport = status.gaps.some((gap) => gap.code === "invalid-report");
  if (status.stats.accepted === 0 && status.stats.records > 0) s.marks.lastError = "本次报告全部记录被转换拒绝";
  const result: H49StoreMachineIngestResult = {
    status: invalidReport && status.stats.accepted === 0 ? "rejected" : "accepted",
    records: status.stats.records,
    accepted: status.stats.accepted,
    rejected: status.stats.rejected,
    rows: status.rows.length,
    generatedAt: status.generatedAt,
    gaps: status.gaps,
  };
  queueMicrotask(() => panelRerender?.());
  return result;
}

function routeTask(seat: "02" | "07", taskId: string) {
  return {
    taskId,
    capability: "text-inference" as const,
    requiredSeat: seat,
    allowFallback: seat === "07",
    fallbackSeats: seat === "07" ? ["09" as const] : undefined,
    scope: {...FICTION_SCOPE},
    generation: 1,
  };
}

const esc = (value: unknown) => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

// 工单编排五段回读渲染——隔离验收模式的界面证据面
function renderOrchRun(
  run: H49RunResult | undefined,
  pending: unknown[] | undefined,
): string {
  if (!run) {
    return `<div class="hive-state"><h3>工单编排五段（隔离）</h3><p class="hv-muted">未运行——点「⑧ 编排虚构工单」走 A接管→B复核→预览边界→核销→D待回传</p></div>`;
  }
  const st = run.stages;
  const row = (name: string, r?: {status?: string} & Record<string, unknown>) => {
    if (!r) return `<tr><td>${name}</td><td>—</td><td>未到达</td></tr>`;
    const extra = Object.entries(r)
      .filter(([k]) => k !== "status" && k !== "evidence" && k !== "reason")
      .map(([k, v]) => `${k}=${esc(v)}`).join(" ");
    const why = r.reason ? ` · ${esc(r.reason)}` : "";
    return `<tr><td>${name}</td><td>${esc(r.status)}</td><td>${extra}${why}</td></tr>`;
  };
  const queue = pending?.length ?? 0;
  // rust 命令返回 invokePlan(预填声明);TS 编排器返回 invokeLog(层内自记)——均非全链路实测
  const plan: string[] = (run as { invokePlan?: string[] }).invokePlan ?? run.invokeLog ?? [];
  return `<div class="hive-state"><h3>工单编排五段（隔离·虚构）</h3>
    <p>工单 <b>${esc(run.orderId)}</b> · 终态 <b>${esc(run.status)}</b> · 声明调用 ${plan.length} 项(预填非实测) · D待回传队列 ${queue}</p>
    <table class="hv-table"><thead><tr><th>阶段</th><th>状态</th><th>细节</th></tr></thead><tbody>
      ${row("① A接管核验", st.takeover)}
      ${row("② B预留核验", st.approval)}
      ${row("③ 预览验证", st.preview)}
      ${row("④ D待回传", st.outbox)}
      ${row("⑤ 回执核销", st.receipt)}
    </tbody></table></div>`;
}

// 1332C 正式展示板：七个独立维度分列——设备健康、真实采集、飞书核验、
// 接管、恢复、模拟、未证实。模拟回执只进「模拟」列，绝不升级未证实或计完成。
interface H49FormalBoardRow {
  key: string;
  channel: string;
  taskId: string;
  device: string;
  collection: string;
  feishu: string;
  takeover: string;
  recovery: string;
  simulated: string;
  unverified: string;
  nextStep: string;
  external: string[];   // 1341C：F/G/H 只读核验标注——只提示不升级
}
interface H49FormalBoard {
  rows: H49FormalBoardRow[];
  verified: number;
  total: number;
  simulated: number;
  unverified: number;
  waitingRecovery: number;
  handover: number;
  lastError?: string;
  generatedAt?: number;
  verify?: {feishu: string; reviews: string; takeovers: string; simulated: boolean; businessDay: string; blocked: string[]};
}

const HANDOVER_PENDING = /(pending|waiting|await|requested|handover)/i;
const HANDOVER_DONE = /(completed|done|finished|closed)/i;

function h49FormalBoard(s: H49PanelSession): H49FormalBoard {
  const status = s.storeMachine;
  const snap = s.scheduler.snapshot();
  const revokedTasks = new Set(snap.tasks
    .filter((task) => task.authorizationId && s.marks.revokedAuthIds.includes(task.authorizationId))
    .map((task) => task.taskId));
  const resumedTasks = new Set(snap.tasks
    .filter((task) => (task.progress ?? []).some((item) => item.stage === "resumed"))
    .map((task) => task.taskId));
  const board: H49FormalBoard = {rows: [], verified: 0, total: 0, simulated: 0, unverified: 0, waitingRecovery: 0, handover: 0, lastError: s.marks.lastError, generatedAt: status?.generatedAt};
  for (const row of status?.rows ?? []) {
    const device = row.deferred ? (row.deferred.memoryHeld ? "内存不足暂缓" : "暂缓")
      : row.phase === "stale" ? "失联/陈旧"
      : row.lastEffectiveDayState === "stale" ? "业务日非当期"
      : row.healthy ? "健康" : "待查";
    const collection = row.phase === "draft-only" ? "仅拟稿"
      : row.evidence.status === "executed" ? "已采集"
      : row.evidence.status === "readback" ? "已回读"
      : row.evidence.status === "accepted" ? "已受理未执行"
      : row.evidence.status === "failed" ? "失败"
      : row.evidence.status === "degraded" ? "降级"
      : "未采集";
    const feishu = row.platformConfirmed === true ? "已核验" : row.platformConfirmed === false ? "未确认" : "待核验";
    const takeover = revokedTasks.has(row.taskId) ? "授权已撤"
      : !row.handover ? "—"
      : HANDOVER_PENDING.test(row.handover.stage) && !HANDOVER_DONE.test(row.handover.stage) ? "交接中" : "已接管";
    const recovery = row.waitingRecovery ? "等待恢复" : resumedTasks.has(row.taskId) ? "已恢复" : "—";
    const simulated = s.marks.simulated.has(row.key) ? "仅模拟" : "—";
    const unverified = (row.unconfirmedReports ?? 0) > 0 ? `未证实 ${row.unconfirmedReports}`
      : row.platformConfirmed !== true || !row.evidence.evidenceRef ? "未证实" : "已证实";
    const nextStep =
      device === "失联/陈旧" || device === "业务日非当期" ? "先恢复设备并重采当期"
      : recovery === "等待恢复" ? "等资源恢复后补采"
      : takeover === "授权已撤" ? "换授权或改派"
      : collection === "未采集" ? "补真实采集工单"
      : collection === "已受理未执行" ? "催执行或改派"
      : collection === "失败" || collection === "降级" ? "查失败后重采"
      : collection === "仅拟稿" ? "转真实执行"
      : takeover === "交接中" ? "等回切证据"
      : feishu === "未确认" ? "追飞书确认"
      : feishu === "待核验" ? "补飞书核验回执"
      : simulated === "仅模拟" ? "接真实取数验证"
      : "—";
    // 1341C：F/G/H 只读核验标注——只提示问题与证据面，不升级任何本地列。
    const external: string[] = [];
    const feed = s.verifyFeed;
    if (feed) {
      const prefix = feed.simulated ? "模拟·" : "";
      const f = feed.feishu.get(`${row.storeId}|${row.platform}`);
      if (f) {
        const label: Record<string, string> = {ok: "F:原件齐", late: "F:原件迟到", partial: "F:部分字段", "empty-sync": "F:空回传", missing: "F:缺当日原件", duplicate: "F:重复原件", "date-mismatch": "F:日期不符", permission: "F:权限读取失败", unreadable: "F:读回失败"};
        const why = f.blockReason || (f.missingFields ? `缺${f.missingFields}字段` : "");
        external.push(`${prefix}${label[f.status] ?? `F:${f.status}`}${f.day ? `@${f.day}` : ""}${why ? `（${why}）` : ""}${f.nextStep && f.nextStep !== "—" ? `→${f.nextStep}` : ""}`);
      }
      const g = feed.reviews.get(`${row.storeId}|${row.platform}`);
      if (g) external.push(`${prefix}G:${g.stageLabel}${g.day ? `@${g.day}` : ""}${g.count > 1 ? `×${g.count}` : ""}${g.nextStep ? `→${g.nextStep}` : ""}`);
      const h = feed.takeovers.get(row.key);
      if (h) external.push(`${prefix}H:${{pass: "接管核验通过", rejected: "接管核验驳回", unverified: "接管未证实"}[h.verdict] ?? `接管${h.verdict}`}${h.day ? `@${h.day}` : ""}${h.recoveryPath !== "none" ? `（${h.recoveryPath === "handover" ? "交接恢复" : "主端回切"}）` : ""}${h.blockReason ? `（${h.blockReason}）` : ""}${h.nextStep && h.nextStep !== "—" ? `→${h.nextStep}` : ""}`);
    }
    if (row.issues.includes("missing-business-day") || (row.capability === "collection" && !row.lastEffectiveBusinessDay)) external.push("缺业务日");
    board.rows.push({key: row.key, channel: `${row.storeId} · ${row.platform} · ${row.capability}`, taskId: row.taskId, device, collection, feishu, takeover, recovery, simulated, unverified, nextStep, external});
  }
  board.total = board.rows.length;
  for (const row of board.rows) {
    // 防模拟冒充：带模拟标记的渠道不计已核实，未证实保持未证实。
    if ((row.collection === "已采集" || row.collection === "已回读") && row.feishu === "已核验" && row.simulated !== "仅模拟") board.verified += 1;
    if (row.simulated === "仅模拟") board.simulated += 1;
    if (row.unverified !== "已证实") board.unverified += 1;
    if (row.recovery === "等待恢复") board.waitingRecovery += 1;
    if (row.takeover === "交接中") board.handover += 1;
  }
  const feed = s.verifyFeed;
  if (feed) {
    const fCounts = new Map<string, number>();
    for (const f of feed.feishu.values()) fCounts.set(f.status, (fCounts.get(f.status) ?? 0) + 1);
    const hCounts = new Map<string, number>();
    for (const h of feed.takeovers.values()) hCounts.set(h.verdict, (hCounts.get(h.verdict) ?? 0) + 1);
    const gCounts = new Map<string, number>();
    for (const g of feed.reviews.values()) gCounts.set(g.stage, (gCounts.get(g.stage) ?? 0) + 1);
    board.verify = {
      feishu: [...fCounts.entries()].map(([k, n]) => `${k}:${n}`).join(" ") || "无渠道",
      reviews: [...gCounts.entries()].map(([k, n]) => `${k}:${n}`).join(" ") || "无评价",
      takeovers: [...hCounts.entries()].map(([k, n]) => `${k}:${n}`).join(" ") || "无接管键",
      simulated: feed.simulated,
      businessDay: feed.businessDay,
      blocked: feed.blocked,
    };
  }
  return board;
}

function renderH49FormalBoard(s: H49PanelSession): string {
  const board = h49FormalBoard(s);
  const fmtMs = (ms?: number) => ms === undefined ? "—" : new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ");
  const rows = board.rows.map((row) => `<tr>
    <td>${esc(row.channel)}</td><td>${esc(row.taskId)}</td>
    <td>${esc(row.device)}</td><td>${esc(row.collection)}</td><td>${esc(row.feishu)}</td>
    <td>${esc(row.takeover)}</td><td>${esc(row.recovery)}</td><td>${esc(row.simulated)}</td>
    <td>${esc(row.unverified)}</td><td>${esc(row.nextStep)}</td><td>${esc(row.external.join("；") || "—")}</td>
  </tr>`).join("");
  return `<section class="h49-store-machine" data-h49-formal-board>
    <h3>正式展示状态 · 七维独立</h3>
    ${board.verify ? `<p class="pr-muted">外部核验（F/G/H 只读，不升级本地列）· 业务日 ${esc(board.verify.businessDay || "—")} · F对账 ${esc(board.verify.feishu)} · G评价 ${esc(board.verify.reviews)} · H接管 ${esc(board.verify.takeovers)}${board.verify.simulated ? " · <b>核验来源标记为模拟，仅展示不采信</b>" : ""}</p>` : ""}
    ${board.verify?.blocked.length ? `<p role="alert" class="pr-muted">核验阻塞 ${board.verify.blocked.length} 项：${esc(board.verify.blocked.slice(0, 3).join("；"))}${board.verify.blocked.length > 3 ? " …" : ""}</p>` : ""}
    <p class="pr-muted">数据生成 ${esc(fmtMs(board.generatedAt))}（北京） · 渠道 ${board.total} · 已核实 ${board.verified} · 未证实 ${board.unverified} · 交接中 ${board.handover} · 等待恢复 ${board.waitingRecovery} · 仅模拟 ${board.simulated}。模拟回执只标「仅模拟」，不把未证实升级为完成；已核实须已采集/已回读且飞书已核验且无模拟标记。切账号与收件更新会清除过期标记。</p>
    ${board.lastError ? `<p role="alert"><b>收件异常：${esc(board.lastError)}</b></p>` : ""}
    ${board.rows.length ? `<table class="hv-table"><thead><tr><th>渠道</th><th>工单</th><th>设备</th><th>采集</th><th>飞书核验</th><th>接管</th><th>恢复</th><th>模拟</th><th>未证实</th><th>缺项/下一步</th><th>外部核验</th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="pr-muted">暂无渠道记录；正式批次入账后按七维分列展示，缺项渠道在「缺项/下一步」列定位。</p>`}
  </section>`;
}

export function renderH49Panel(): string {
  const s = session();
  const snap = s.scheduler.snapshot();
  const commander = snap.commander
    ? `${snap.commander.commander}/${snap.commander.mode}/任期${snap.commander.term}`
    : "未注入";
  const rule = s.rulePlan
    ? `规则规划步骤：${s.rulePlan.steps.join(" → ")}；plannedModelCalls=${s.rulePlan.plannedModelCalls}；modelCalls=${s.rulePlan.modelCalls}（无实测为未知）；执行证据=${s.rulePlan.executionEvidence.status}，未接管`
    : "未触发；触发后仅规划，不报执行";
  return `<section class="h49-team-panel" data-h49-team-panel>
    <div class="hive-banner">⚠ H49 十一席调度 · 虚构样例 · 禁止投产 · 未接真实身份/额度/外发</div>
    <p class="pr-muted">
      07/08/09 先显示待绑定；绑定后才具备产能。额度按席位和能力隔离，401 查身份、403 查权限、
      429 区分限流与额度、超时不算欠费。林岚与 06 专用通道均不可用时进入非模型固定规则。
    </p>
    <div class="hive-actions">
      <button class="pr-btn" data-h49-action="bindSeats" type="button">① 绑定07/08/09虚构身份</button>
      <button class="pr-btn" data-h49-action="routeOld" type="button">② 原八席02样例派单</button>
      <button class="pr-btn" data-h49-action="routeNew" type="button">③ 07样例派单/备援09</button>
      <button class="pr-btn" data-h49-action="quotaCritical" type="button">④ 记录07临界额度</button>
      <button class="pr-btn" data-h49-action="failoverM06" type="button">⑤ 林岚失效→06旁聊</button>
      <button class="pr-btn" data-h49-action="failoverRules" type="button">⑥ 双路失效→固定规则</button>
      <button class="pr-btn" data-h49-action="resume" type="button">⑦ 从检查点续接样例</button>
      <button class="pr-btn" data-h49-action="boardRefresh" type="button">⑧ 刷新正式状态板</button>
      <button class="pr-btn" data-h49-action="boardSim" type="button">⑨ 登记虚构模拟回执</button>
      <button class="pr-btn" data-h49-action="revokeAuth" type="button">⑩ 撤07授权</button>
      <button class="pr-btn" data-h49-action="switchAccount" type="button">⑪ 切账号清标记</button>
      <button class="pr-btn" data-h49-action="recoverError" type="button">⑫ 清收件错误恢复</button>
      <button class="pr-btn primary" data-h49-action="runOrder" type="button">⑬ 编排虚构工单·五段</button>
      <button class="pr-btn" data-h49-action="verifyRefresh" type="button">⑭ 刷新三路核验</button>
    </div>
    <div class="hive-state">
      <h3>H49 能力状态</h3>
      <p>指挥：${esc(commander)} · 规则兜底：${esc(rule)}</p>
      ${renderH49TeamBoard(snap)}
    </div>
    ${renderOrchRun(s.lastRun, s.orchPending)}
    ${renderH49StoreMachineStatus(s.storeMachine)}
    ${renderH49FormalBoard(s)}
    <details class="hive-log"><summary>H49调度日志（${s.log.length}）</summary>
      ${s.log.slice(-24).map((line) => `<div class="hv-logline">${esc(line)}</div>`).join("")}
    </details>
  </section>`;
}

export interface H49PanelCtx {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  notice?(msg: string): void;
  rerender(): void;
  // 1523C：宿主注入三路只读核验输出端口（F飞书对账/G评价批次/H接管联验）。
  // 消费层零写纯函数校验；缺宿主/权限/日期或标模拟绝不显示通过。
  verifyFeedPorts?: H49VerifyFeedPorts;
  verifyFeedDay?: () => string;
}

export function bindH49Panel(ctx: H49PanelCtx) {
  const root = document.querySelector<HTMLElement>("[data-h49-team-panel]");
  panelRerender = () => { if (root?.isConnected) ctx.rerender(); };
  if (!root) return;
  const s = session();
  const say = (message: string) => {
    s.log.push(`${new Date().toISOString().slice(11, 19)} ${message}`);
    ctx.notice?.(message);
  };
  // 三路核验消费接线：按账号+业务日单次加载（H51C1）。
  // · 初始回读只在 loadKey 未加载且不在途时触发——重绑（rerender 回路）不再连读；
  // · 成功/失败/异常都标记 loadedKey，失败不循环，重试走显式「刷新三路核验」；
  // · 在途序号令牌：切账号、业务日变化或更新一次刷新启动后，旧页输出丢弃。
  const consumeVerify = async (trigger: string) => {
    if (!ctx.verifyFeedPorts) return;
    const accountAtStart = s.marks.activeAccount;
    const dayAtStart = ctx.verifyFeedDay?.() ?? "";
    const loadKey = `${accountAtStart}|${dayAtStart}`;
    const flight = (s.verifyFlightSeq ?? 0) + 1;
    s.verifyFlightSeq = flight;
    s.verifyInFlightKey = loadKey;
    const settle = (loaded: boolean) => {
      if (s.verifyInFlightKey === loadKey) s.verifyInFlightKey = undefined;
      if (loaded && s.verifyFlightSeq === flight) s.verifyLoadedKey = loadKey;
    };
    try {
      const built = await buildH49VerifyFeedInput(ctx.verifyFeedPorts, {businessDay: dayAtStart || undefined});
      if (!root.isConnected) {
        settle(false);
        return;
      }
      if (s.marks.activeAccount !== accountAtStart) {
        s.log.push(`${new Date().toISOString().slice(11, 19)} ${trigger}：身份已切换，本次核验输出丢弃`);
        settle(false);
        return;
      }
      if (s.verifyFlightSeq !== flight) {
        s.log.push(`${new Date().toISOString().slice(11, 19)} ${trigger}：已有更新的刷新在途，本次旧页输出丢弃`);
        return;
      }
      s.verifyLoadedKey = loadKey;
      s.verifyInFlightKey = undefined;
      bindH49PanelVerifyFeed(built.input);
      say(`${trigger}：核验源已回读（F ${built.report.sources.feishu} · G ${built.report.sources.reviews} · H ${built.report.sources.takeovers}）${built.report.blocked.length ? ` · 阻塞 ${built.report.blocked.length} 项` : ""}`);
    } catch (error) {
      // 失败同样标记加载键——失败不循环；重试走显式刷新。
      settle(true);
      say(`${trigger}：核验消费异常 ${error instanceof Error ? error.message : String(error)}（已停自动回读，可用「刷新三路核验」重试）`);
    }
  };
  if (ctx.verifyFeedPorts) {
    const loadKey = `${s.marks.activeAccount}|${ctx.verifyFeedDay?.() ?? ""}`;
    if (s.verifyLoadedKey !== loadKey && s.verifyInFlightKey !== loadKey) void consumeVerify("初始回读");
  }
  root.querySelectorAll<HTMLButtonElement>("[data-h49-action]").forEach((btn) => {
    btn.addEventListener("click", () => void (async () => {
      const action = btn.dataset.h49Action ?? "";
      try {
        if (action === "bindSeats") {
          const results = (["07", "08", "09"] as const).map((seat) => s.scheduler.bindSeat(bindInput(seat)));
          say(`绑定结果: ${results.map((item) => `${item.seat?.seat ?? "?"}:${item.status}`).join(",")}`);
        } else if (action === "routeOld") {
          const decision = await s.scheduler.routeTask(routeTask("02", "T-H49-PANEL-OLD"));
          say(`02样例: ${decision.status}${decision.seat ? `→${decision.seat}` : ""}`);
        } else if (action === "routeNew") {
          const decision = await s.scheduler.routeTask(routeTask("07", "T-H49-PANEL-NEW"));
          say(`07样例: ${decision.status}${decision.seat ? `→${decision.seat}` : ""}${decision.authorizationId ? `/${decision.authorizationId}` : ""}`);
        } else if (action === "quotaCritical") {
          const result = s.scheduler.recordQuota({seat: "07", capability: "text-inference", remainingPercent: 8, state: "critical", observedAt: NOW(), evidenceRef: "quota-07-panel-fiction"});
          say(`07文本额度: ${result.status}`);
        } else if (action === "failoverM06") {
          const decision = s.scheduler.setCommander({linlan: "unavailable", m06: "available"});
          say(`指挥切换: ${decision.commander}/${decision.mode}`);
        } else if (action === "failoverRules") {
          const decision = s.scheduler.setCommander({linlan: "unavailable", m06: "unavailable"});
          s.rulePlan = planH49RuleExecution({businessDate: "2026-12-19", stores: ["store-fiction-a"], channels: ["douyin-fiction"], platforms: ["douyin-fiction"]});
          say(`规则兜底: ${decision.commander}/${decision.mode}, 规划modelCalls未知/未实测`);
        } else if (action === "resume") {
          const snap = s.scheduler.snapshot();
          const task = snap.tasks.find((item) => item.status === "routed");
          if (!task) {
            say("无已派任务可续接");
          } else {
            const result = await s.scheduler.resumeTask({taskId: task.taskId, generation: task.generation, checkpointKey: task.checkpointKey});
            say(`续接 ${task.taskId}: ${result.status}`);
          }
        } else if (action === "boardRefresh") {
          if (s.storeMachine) pruneH49PanelMarks(s, s.storeMachine);
          say(`状态板刷新 ${s.marks.simulated.size ? `· 模拟标记 ${s.marks.simulated.size}` : "· 无模拟标记"}`);
        } else if (action === "boardSim") {
          const row = s.storeMachine?.rows[0];
          if (!row) {
            say("无渠道可标模拟");
          } else {
            s.marks.simulated.set(row.key, {receiptId: `sim-${Date.now()}`, at: NOW()});
            say(`模拟回执已登记（仅标模拟）: ${row.key}`);
          }
        } else if (action === "revokeAuth") {
          const authId = s.scheduler.snapshot().seats.find((seat) => seat.seat === "07")?.authorizations[0]?.authorizationId;
          if (!authId) {
            say("07 无授权可撤");
          } else {
            const result = s.scheduler.revokeAuthorization({seat: "07", authorizationId: authId, reason: "panel-fiction-revoke"});
            if (result.status === "revoked") s.marks.revokedAuthIds.push(authId);
            say(`撤权 ${authId}: ${result.status}${result.reason ? `/${result.reason}` : ""}`);
          }
        } else if (action === "switchAccount") {
          const next = `fiction-acct-${Number(s.marks.activeAccount.split("-").pop() ?? "1") + 1}`;
          s.marks = {...freshMarks(), activeAccount: next};
          s.verifyFeed = undefined;
          s.verifyLoadedKey = undefined;
          s.verifyInFlightKey = undefined;
          say(`切账号到 ${next}，账号范围标记与核验源已清除`);
        } else if (action === "recoverError") {
          s.marks.lastError = undefined;
          say("收件错误标记已清除");
        } else if (action === "runOrder") {
          // 虚构工单五段编排: 调后端隔离命令 prism_h49_work_order_preview——
          // WebView 不载 node crypto;runner/D 队列属 node 宿主(测试/守护),面板只显后端判定
          const invoke = typeof ctx.invoke === "function" ? ctx.invoke : undefined;
          if (!invoke) {
            say("invoke 未注入——编排器停边界(不伪造接管/审批)");
            s.lastRun = {
              status: "blocked", orderId: "wo-fiction-panel", invokeLog: [],
              stages: {takeover: {status: "no_invoke"}},
            };
          } else {
            // 稳定同单重放——固定虚构单号,重复点击走同一管线(便于 already_sealed 判重观察)
            const orderId = "h49-iso-001";
            const r = (await invoke("prism_h49_work_order_preview", {
              orderId, storeId: "store-fiction-a",
              platform: "douyin-fiction", capability: "review", kind: "review_preview",
            })) as H49RunResult;
            s.lastRun = r;
            say(`工单 ${orderId}: ${r.status} · A=${r.stages.takeover?.status} B=${r.stages.approval?.status} 预览=${r.stages.preview?.status ?? "未达"} outbox=${r.stages.outbox?.status ?? "—"} 核销=${r.stages.receipt?.status}`);
          }
        } else if (action === "verifyRefresh") {
          if (!ctx.verifyFeedPorts) {
            say("核验端口未注入——宿主未接入时不显示任何核验结论");
          } else {
            await consumeVerify("手动刷新");
          }
        }
      } catch (error) {
        say(`异常: ${error instanceof Error ? error.message : String(error)}`);
      }
      ctx.rerender();
    })());
  });
}
