// F03 10 分钟窗 × 六实体十路 × 三轮 = 30 格异常投影。
// 只读派生：输入 ops_report 已持久化任务事实，不回读页面、不调用模型、不写状态。
// 与 src-tauri/src/session_manager/ops_report.rs 的 anomaly_grid_json 保持同一口径；
// 该 Rust 投影是生产真源，本模块供面板/离线回归复用同一分类规则。

export const OPS_ANOMALY_GRID_SCHEMA = "ops-anomaly-grid-v1";
export const OPS_ANOMALY_WINDOW_MS = 600_000;
export const OPS_ANOMALY_ROUNDS = 3;
export const OPS_TEN_ROUTE_COUNT = 10;
export const OPS_ANOMALY_CELL_COUNT = OPS_ANOMALY_ROUNDS * OPS_TEN_ROUTE_COUNT;

export type OpsGridRoute = {
  storeId: string;
  brand: string;
  entity: string;
  platform: string;
  sharedLogin: string | null;
};

// 与 prism-ops-schedule.ts / ops_schedule.rs 的现行六实体十路保持一致。
export const OPS_GRID_TEN_ROUTES: OpsGridRoute[] = [
  {storeId: "S1", brand: "苏杭汇", entity: "昆山首创奥特莱斯店", platform: "抖音来客", sharedLogin: null},
  {storeId: "S1", brand: "苏杭汇", entity: "昆山首创奥特莱斯店", platform: "美团经营宝", sharedLogin: null},
  {storeId: "S2", brand: "江南公社", entity: "奥特莱斯店", platform: "抖音来客", sharedLogin: null},
  {storeId: "S2", brand: "江南公社", entity: "奥特莱斯店", platform: "美团经营宝", sharedLogin: null},
  {storeId: "S3", brand: "海屿季", entity: "昆山奥莱店", platform: "抖音来客", sharedLogin: null},
  {storeId: "S3", brand: "海屿季", entity: "昆山奥莱店", platform: "美团经营宝", sharedLogin: null},
  {storeId: "S4", brand: "芝小官", entity: "太仓华发广场店", platform: "抖音来客", sharedLogin: null},
  {storeId: "S4", brand: "芝小官", entity: "太仓华发广场店", platform: "美团经营宝", sharedLogin: null},
  {storeId: "S5", brand: "PARTYKING", entity: "工业园区星悦里", platform: "抖音来客", sharedLogin: "partyking"},
  {storeId: "S6", brand: "PARTYKING", entity: "昆山钜潮荟", platform: "抖音来客", sharedLogin: "partyking"},
];

export type OpsGridChannelFact = {
  platform: string;
  live?: string;
  ads?: string;
  negative?: string;
  entrance?: string;
  platformUpdate?: string;
  omission?: string;
};

export type OpsGridEvaluationFact = {
  platform: string;
  pending?: string;
  drafted?: string;
  displayed?: string;
  manual?: string;
  review?: string;
  needsCheck?: string;
  failed?: string;
  carryNext?: string;
  blocker?: string;
};

export type OpsGridTask = {
  id: string;
  storeId: string;
  platform?: string;
  kind?: string;
  windowStartMs: number;
  slot?: string;
  createdAtMs?: number;
  dispatchedAtMs?: number;
  status: string;
  channels?: OpsGridChannelFact[];
  evaluations?: OpsGridEvaluationFact[];
  validatedAtMs?: number;
  probeOnly?: boolean;
};

export type OpsGridCellState = "recorded" | "unresolved" | "gap" | "missing";

export type OpsAnomalyCell = {
  key: string;
  round: number;
  windowStartMs: number;
  slot: string;
  storeId: string;
  brand: string;
  entity: string;
  platform: string;
  sharedLogin: string | null;
  requiresStoreReverification: boolean;
  taskId: string;
  taskKind: string;
  taskStatus: string;
  state: OpsGridCellState;
  noResend: boolean;
  live: {status: string; anomaly: boolean};
  ads: {status: string; anomaly: boolean};
  review: {status: string; anomaly: boolean};
  anomalies: string[];
  fingerprint: string;
  updatedAtMs: number;
  reason: string;
};

export type OpsAnomalyGrid = {
  schema: typeof OPS_ANOMALY_GRID_SCHEMA;
  generatedAtMs: number;
  windowMs: number;
  rounds: number;
  routeCount: number;
  cells: OpsAnomalyCell[];
  summary: {
    cells: number;
    recorded: number;
    unresolved: number;
    gaps: number;
    missing: number;
    liveAnomalies: number;
    adsAnomalies: number;
    reviewAnomalies: number;
  };
};

const OPEN_STATUSES = new Set(["queued", "sent", "waiting", "parked"]);
const RECORDED_STATUSES = new Set(["done", "late_done"]);
const GAP_STATUSES = new Set(["timeout", "error", "rejected", "expired", "cancelled"]);

function windowStart(now: number): number {
  return Math.floor(now / OPS_ANOMALY_WINDOW_MS) * OPS_ANOMALY_WINDOW_MS;
}

function channelFor(task: OpsGridTask, platform: string): OpsGridChannelFact | undefined {
  const rows = task.channels ?? [];
  return rows.find((row) => row.platform === platform)
    ?? (task.platform === platform ? rows[0] : undefined);
}

function evaluationFor(task: OpsGridTask, platform: string): OpsGridEvaluationFact | undefined {
  const rows = task.evaluations ?? [];
  return rows.find((row) => row.platform === platform)
    ?? (task.platform === platform ? rows[0] : undefined);
}

function taskMatchesRoute(task: OpsGridTask, route: OpsGridRoute, start: number): boolean {
  if (task.probeOnly || task.storeId !== route.storeId || task.windowStartMs !== start) return false;
  if ((task.platform ?? "") === route.platform) return true;
  // 旧整店任务覆盖该店所有声明渠道；裂路任务绝不倒灌同店其他平台格。
  return !task.platform;
}

function taskRank(task: OpsGridTask): number {
  return Math.max(task.validatedAtMs ?? 0, task.dispatchedAtMs ?? 0, task.createdAtMs ?? 0);
}

function chooseTask(tasks: OpsGridTask[], route: OpsGridRoute, start: number): OpsGridTask | undefined {
  return tasks
    .filter((task) => taskMatchesRoute(task, route, start))
    .sort((a, b) => {
      const exactA = a.platform === route.platform ? 1 : 0;
      const exactB = b.platform === route.platform ? 1 : 0;
      if (exactA !== exactB) return exactB - exactA;
      return taskRank(b) - taskRank(a);
    })[0];
}

function liveAnomaly(status: string): boolean {
  return status === "中断" || status === "无法确认";
}

function adsAnomaly(status: string): boolean {
  return status === "需优化" || status === "异常" || status === "无法确认";
}

function countPositive(value: string | undefined): boolean {
  return typeof value === "string" && /^\d+$/.test(value.trim()) && Number(value) > 0;
}

function reviewFact(channel: OpsGridChannelFact | undefined, evaluation: OpsGridEvaluationFact | undefined) {
  const negative = channel?.negative ?? "";
  const blocker = evaluation?.blocker ?? "";
  const checkOrFailed = countPositive(evaluation?.needsCheck) || countPositive(evaluation?.failed);
  const negativeAnomaly = negative === "新增差评" || negative === "好评含负面" || negative === "无法确认";
  const anomaly = negativeAnomaly || blocker.trim() !== "" || checkOrFailed;
  let status = negative;
  if (!status && blocker) status = blocker;
  if (!status && evaluation) {
    status = `待核${evaluation.needsCheck || "未知"}/失败${evaluation.failed || "未知"}`;
  }
  return {status, anomaly};
}

function fingerprintOf(platform: string, live: string, ads: string, review: string, evaluation: OpsGridEvaluationFact | undefined): string {
  return [
    platform,
    `live:${live}`,
    `ads:${ads}`,
    `review:${review}`,
    `pending:${evaluation?.pending ?? ""}`,
    `drafted:${evaluation?.drafted ?? ""}`,
    `needsCheck:${evaluation?.needsCheck ?? ""}`,
    `failed:${evaluation?.failed ?? ""}`,
    `blocker:${evaluation?.blocker ?? ""}`,
  ].join("|");
}

export function projectOpsAnomalyGrid(tasks: OpsGridTask[], options: {now: number; routes?: OpsGridRoute[]}): OpsAnomalyGrid {
  const routes = options.routes ?? OPS_GRID_TEN_ROUTES;
  const current = windowStart(options.now);
  const cells: OpsAnomalyCell[] = [];
  for (let roundIndex = 0; roundIndex < OPS_ANOMALY_ROUNDS; roundIndex++) {
    const start = current - (OPS_ANOMALY_ROUNDS - roundIndex - 1) * OPS_ANOMALY_WINDOW_MS;
    for (const route of routes) {
      const task = chooseTask(tasks, route, start);
      let state: OpsGridCellState = "missing";
      let reason = "本格无任务记录";
      let live = {status: "", anomaly: false};
      let ads = {status: "", anomaly: false};
      let review = {status: "", anomaly: false};
      let fingerprint = "";
      if (task) {
        if (OPEN_STATUSES.has(task.status)) {
          state = "unresolved";
          reason = "任务未决，保留原任务不重发";
        } else if (RECORDED_STATUSES.has(task.status)) {
          const channel = channelFor(task, route.platform);
          const evaluation = evaluationFor(task, route.platform);
          if (!channel) {
            state = "gap";
            reason = "已完成任务缺少本渠道事实行";
          } else {
            state = "recorded";
            reason = "";
            live = {status: channel.live ?? "", anomaly: liveAnomaly(channel.live ?? "")};
            ads = {status: channel.ads ?? "", anomaly: adsAnomaly(channel.ads ?? "")};
            review = reviewFact(channel, evaluation);
            fingerprint = fingerprintOf(route.platform, live.status, ads.status, review.status, evaluation);
          }
        } else if (GAP_STATUSES.has(task.status)) {
          state = "gap";
          reason = `任务未形成有效回执：${task.status}`;
        } else {
          state = "gap";
          reason = `任务状态未决外异常：${task.status}`;
        }
      }
      const anomalies = [
        live.anomaly ? "live" : "",
        ads.anomaly ? "ads" : "",
        review.anomaly ? "review" : "",
      ].filter(Boolean);
      cells.push({
        key: `${start}|${route.storeId}|${route.platform}`,
        round: roundIndex + 1,
        windowStartMs: start,
        slot: task?.slot ?? "",
        storeId: route.storeId,
        brand: route.brand,
        entity: route.entity,
        platform: route.platform,
        sharedLogin: route.sharedLogin,
        requiresStoreReverification: route.sharedLogin !== null,
        taskId: task?.id ?? "",
        taskKind: task?.kind ?? "",
        taskStatus: task?.status ?? "",
        state,
        noResend: state === "unresolved",
        live,
        ads,
        review,
        anomalies,
        fingerprint,
        updatedAtMs: task ? taskRank(task) : 0,
        reason,
      });
    }
  }
  return {
    schema: OPS_ANOMALY_GRID_SCHEMA,
    generatedAtMs: options.now,
    windowMs: OPS_ANOMALY_WINDOW_MS,
    rounds: OPS_ANOMALY_ROUNDS,
    routeCount: routes.length,
    cells,
    summary: {
      cells: cells.length,
      recorded: cells.filter((cell) => cell.state === "recorded").length,
      unresolved: cells.filter((cell) => cell.state === "unresolved").length,
      gaps: cells.filter((cell) => cell.state === "gap").length,
      missing: cells.filter((cell) => cell.state === "missing").length,
      liveAnomalies: cells.filter((cell) => cell.live.anomaly).length,
      adsAnomalies: cells.filter((cell) => cell.ads.anomaly).length,
      reviewAnomalies: cells.filter((cell) => cell.review.anomaly).length,
    },
  };
}

export type OpsModelBatchLike = {
  kind: string;
  status: string;
  fingerprint?: string;
  digest?: string;
};

export type OpsModelDispatchDecision = {
  invoke: boolean;
  reason: "invoke" | "unchanged_no_model_call" | "unresolved_no_resend";
};

// 主聊分析模型闸门：未决同类批次绝不重发；非告警批次的 facts 指纹与已完成批次
// 完全一致时不为同一事实再调模型。门店只读采集不受此闸门影响——它必须先观察页面。
export function decideOpsModelDispatch(input: {
  kind: string;
  fingerprint: string;
  priorBatches: OpsModelBatchLike[];
}): OpsModelDispatchDecision {
  const sameKind = input.priorBatches.filter((batch) => batch.kind === input.kind);
  if (sameKind.some((batch) => OPEN_STATUSES.has(batch.status))) {
    return {invoke: false, reason: "unresolved_no_resend"};
  }
  if (input.kind !== "negative_alert" && sameKind.some((batch) =>
    RECORDED_STATUSES.has(batch.status) && (batch.fingerprint ?? batch.digest) === input.fingerprint
  )) {
    return {invoke: false, reason: "unchanged_no_model_call"};
  }
  return {invoke: true, reason: "invoke"};
}
