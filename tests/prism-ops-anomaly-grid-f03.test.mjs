import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

let P;
try {
  const bundled = await build({stdin: {
    contents: 'export * from "./src/prism-ops-anomaly-grid";',
    resolveDir: process.cwd(),
  }, bundle: true, write: false, platform: "node", format: "esm"});
  P = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].contents).toString("base64"));
} catch (error) {
  assert.fail(`F03 30格异常投影模块必须存在并可打包: ${String(error?.message ?? error)}`);
}

const TEN_MIN = 600_000;
const BASE = Math.floor(Date.parse("2026-12-20T21:00:00+08:00") / TEN_MIN) * TEN_MIN;
const win = (n) => BASE + n * TEN_MIN;
const now = win(2) + 90_000;

function channel(platform, over = {}) {
  return {
    platform,
    live: "未开播",
    ads: "无异常",
    negative: "无新增",
    entrance: "可读",
    platformUpdate: "2026-12-20T20:50:00+08:00",
    omission: "",
    ...over,
  };
}

function evaluation(platform, over = {}) {
  return {
    platform,
    pending: "0",
    drafted: "0",
    displayed: "0",
    manual: "0",
    review: "0",
    needsCheck: "0",
    failed: "0",
    carryNext: "0",
    blocker: "",
    ...over,
  };
}

function task(id, storeId, platform, windowStartMs, status, over = {}) {
  return {
    id,
    storeId,
    platform,
    kind: over.kind ?? "inspection",
    windowStartMs,
    slot: over.slot ?? "21:00",
    createdAtMs: windowStartMs,
    dispatchedAtMs: status === "queued" ? 0 : windowStartMs + 1000,
    status,
    channels: over.channels ?? [],
    evaluations: over.evaluations ?? [],
    validatedAtMs: over.validatedAtMs ?? (status === "done" || status === "late_done" ? windowStartMs + 60_000 : 0),
    ...over,
  };
}

test("F03 30格：三轮×六实体十路逐格投影，开播/投放/评价异常分开记录", () => {
  const tasks = [
    task("OPS-w0-S1", "S1", "抖音来客", win(0), "done", {
      channels: [channel("抖音来客", {live: "直播中"})],
      evaluations: [evaluation("抖音来客")],
    }),
    task("OPS-w1-S1", "S1", "抖音来客", win(1), "sent", {
      channels: [channel("抖音来客", {live: "中断"})],
    }),
    task("OPS-w2-S1", "S1", "抖音来客", win(2), "done", {
      channels: [channel("抖音来客", {live: "中断", ads: "需优化", negative: "新增差评"})],
      evaluations: [evaluation("抖音来客", {pending: "3", needsCheck: "1", blocker: "结果不明"})],
    }),
    task("OPS-w2-S1-mt", "S1", "美团经营宝", win(2), "timeout", {
      channels: [channel("美团经营宝", {ads: "异常"})],
    }),
    task("OPS-w2-S5", "S5", "抖音来客", win(2), "done", {
      channels: [channel("抖音来客", {negative: "好评含负面"})],
      evaluations: [evaluation("抖音来客", {failed: "1"})],
    }),
  ];
  const grid = P.projectOpsAnomalyGrid(tasks, {now});
  assert.equal(grid.schema, "ops-anomaly-grid-v1");
  assert.equal(grid.windowMs, TEN_MIN);
  assert.equal(grid.rounds, 3);
  assert.equal(grid.routeCount, 10);
  assert.equal(grid.cells.length, 30);
  assert.deepEqual(grid.summary, {
    cells: 30,
    recorded: 3,
    unresolved: 1,
    gaps: 1,
    missing: 25,
    liveAnomalies: 1,
    adsAnomalies: 1,
    reviewAnomalies: 2,
  });

  const key = (round, store, platform) => grid.cells.find((c) => c.round === round && c.storeId === store && c.platform === platform);
  const recorded = key(3, "S1", "抖音来客");
  assert.equal(recorded.state, "recorded");
  assert.equal(recorded.taskId, "OPS-w2-S1");
  assert.equal(recorded.live.status, "中断");
  assert.equal(recorded.live.anomaly, true);
  assert.equal(recorded.ads.status, "需优化");
  assert.equal(recorded.ads.anomaly, true);
  assert.equal(recorded.review.status, "新增差评");
  assert.equal(recorded.review.anomaly, true);
  assert.deepEqual(recorded.anomalies, ["live", "ads", "review"]);

  const unresolved = key(2, "S1", "抖音来客");
  assert.equal(unresolved.state, "unresolved");
  assert.equal(unresolved.taskId, "OPS-w1-S1");
  assert.equal(unresolved.live.status, "");
  assert.equal(unresolved.noResend, true, "未决格必须显式禁止重发");

  const gap = key(3, "S1", "美团经营宝");
  assert.equal(gap.state, "gap");
  assert.equal(gap.taskId, "OPS-w2-S1-mt");

  const missing = key(3, "S2", "抖音来客");
  assert.equal(missing.state, "missing");
  assert.equal(missing.taskId, "");

  const shared = key(3, "S5", "抖音来客");
  assert.equal(shared.requiresStoreReverification, true, "PARTYKING 共登录路每次复用前必须重新验店");
  assert.equal(shared.review.anomaly, true);
  assert.equal(key(3, "S1", "抖音来客").requiresStoreReverification, false);
});

test("F03 30格：整店旧任务按渠道拆格，裂路任务只填本渠道", () => {
  const whole = task("OPS-w2-S2", "S2", "", win(2), "done", {
    channels: [
      channel("抖音来客", {live: "直播中"}),
      channel("美团经营宝", {ads: "需优化"}),
    ],
  });
  const splitOnly = task("OPS-w2-S3-dy", "S3", "抖音来客", win(2), "done", {
    channels: [channel("抖音来客", {live: "中断"})],
  });
  const grid = P.projectOpsAnomalyGrid([whole, splitOnly], {now});
  const dy = grid.cells.find((c) => c.round === 3 && c.storeId === "S2" && c.platform === "抖音来客");
  const mt = grid.cells.find((c) => c.round === 3 && c.storeId === "S2" && c.platform === "美团经营宝");
  assert.equal(dy.live.status, "直播中");
  assert.equal(mt.ads.status, "需优化");
  assert.equal(mt.ads.anomaly, true);
  const s3mt = grid.cells.find((c) => c.round === 3 && c.storeId === "S3" && c.platform === "美团经营宝");
  assert.equal(s3mt.state, "missing", "裂路抖音任务不得误填同店美团格");
});

test("F03 模型闸门：事实指纹无变化不调用，未决批次不重发，变化后才允许调用", () => {
  const fp = "live:直播中|ads:无异常|review:无新增";
  const unchanged = P.decideOpsModelDispatch({
    kind: "inspection",
    fingerprint: fp,
    priorBatches: [{kind: "inspection", status: "done", fingerprint: fp}],
  });
  assert.equal(unchanged.invoke, false);
  assert.equal(unchanged.reason, "unchanged_no_model_call");

  const changed = P.decideOpsModelDispatch({
    kind: "inspection",
    fingerprint: "live:中断|ads:需优化|review:新增差评",
    priorBatches: [{kind: "inspection", status: "done", fingerprint: fp}],
  });
  assert.equal(changed.invoke, true);

  const unresolved = P.decideOpsModelDispatch({
    kind: "evening_prep",
    fingerprint: "changed-facts",
    priorBatches: [{kind: "evening_prep", status: "sent", fingerprint: fp}],
  });
  assert.equal(unresolved.invoke, false);
  assert.equal(unresolved.reason, "unresolved_no_resend");

  const alert = P.decideOpsModelDispatch({
    kind: "negative_alert",
    fingerprint: fp,
    priorBatches: [{kind: "negative_alert", status: "done", fingerprint: fp}],
  });
  assert.equal(alert.invoke, true, "负面告警事件本身仍须允许一次；卡片去重由既有 alertKey 门负责");
});

test("F03 口径：30格路由表与现行 TEN_ROUTES 六实体十路完全一致", async () => {
  const bundled = await build({stdin: {
    contents: 'export {TEN_ROUTES} from "./src/prism-ops-schedule";',
    resolveDir: process.cwd(),
  }, bundle: true, write: false, platform: "node", format: "esm"});
  const {TEN_ROUTES} = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].contents).toString("base64"));
  assert.deepEqual(P.OPS_GRID_TEN_ROUTES, TEN_ROUTES);
  assert.equal(new Set(TEN_ROUTES.map((route) => route.storeId)).size, 6);
  assert.equal(TEN_ROUTES.filter((route) => ["S1", "S2", "S3", "S4"].includes(route.storeId) && route.platform === "抖音来客").length, 4);
  assert.equal(TEN_ROUTES.filter((route) => ["S1", "S2", "S3", "S4"].includes(route.storeId) && route.platform === "美团经营宝").length, 4);
  assert.deepEqual(TEN_ROUTES.filter((route) => route.sharedLogin === "partyking").map((route) => route.storeId), ["S5", "S6"]);
});

