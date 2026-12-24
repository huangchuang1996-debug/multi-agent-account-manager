import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({
  stdin: {
    contents: 'export * from "./src/prism-c24-g04-layers"; export * from "./src/prism-live-ads-diagnosis"; export * from "./src/prism-ops-daily-series"; export * from "./src/prism-business-records"; export * from "./src/prism-business-panels"; export * from "./src/prism-business-data";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const p = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const now = Date.parse("2026-12-22T18:00:00+08:00");
const adText = rows => "02 投放回执 V1\n" + rows.map(r => r.join(",")).join("\n");
const liveText = rows => "02 直播回执 V1\n" + rows.map(r => r.join(",")).join("\n");
const adRow = ({
  store = "苏杭汇", platform = "抖音来客", day, captured, proof, plan, account = "本地推甲",
  verified = "归属已核", lastActive, state = "在投",
  expo = "1000", click = "80", visit = "60", order = "20", redeem = "8",
} = {}) => [store, platform, day, captured, proof, plan, account, verified, lastActive ?? day, state, expo, click, visit, order, redeem];
const liveRow = ({
  store = "苏杭汇", day, captured, proof, session, expo = "200", state = "开播",
  enter = "50", stay = "30", click = "40", order = "8", slice = "1",
} = {}) => [store, "抖音来客", day, captured, proof, session, expo, state, enter, stay, click, order, slice];
const parseAds = (rows, parseNow = now) => p.parseRecords(adText(rows), ["PARTYKING星悦里", "PARTYKING钜潮荟"], parseNow);
const parseLives = (rows, parseNow = now) => p.parseRecords(liveText(rows), ["PARTYKING星悦里", "PARTYKING钜潮荟"], parseNow);
const ledger = records => ({ revision: 0, metrics: [], assets: [], plans: [], records, extraStores: ["PARTYKING星悦里", "PARTYKING钜潮荟"] });

test("C24-G04 canonicalAdRows keeps same plan id on different accounts apart", () => {
  const rows = parseAds([
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证甲", plan: "planSame", account: "本地推甲", click: "20" }),
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证乙", plan: "planSame", account: "本地推乙", click: "10" }),
  ]);
  const canon = p.canonicalAdRows(rows);
  assert.equal(canon.length, 2);
  assert.equal(canon.every(item => item.conflict === false), true);
  assert.deepEqual(canon.map(item => item.row.account).sort(), ["本地推乙", "本地推甲"].sort());
});

test("C24-G04 shared account across PARTYKING branches is not attributed or billed twice", () => {
  const rows = parseAds([
    adRow({ store: "PARTYKING星悦里", day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证星", plan: "planShare", account: "共用户", click: "40", redeem: "2" }),
    adRow({ store: "PARTYKING钜潮荟", day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证钜", plan: "planShare", account: "共用户", click: "40", redeem: "2" }),
  ]);
  const money = [
    { store: "PARTYKING星悦里", platform: "抖音来客", account: "共用户", id: "planShare", day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", spend: 100, balance: 10, gmv: 400, redeemAmount: 150, proof: "金额星", verified: true },
    { store: "PARTYKING钜潮荟", platform: "抖音来客", account: "共用户", id: "planShare", day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", spend: 100, balance: 10, gmv: 400, redeemAmount: 150, proof: "金额钜", verified: true },
  ];
  const bound = p.bindVerifiedMoney(rows, money);
  assert.equal(bound.accepted.length, 0);
  assert.equal(bound.rejected.every(item => /共账号跨店/.test(item.reason)), true);
  const report = p.diagnoseLiveAds(rows, { now, money: bound.accepted });
  assert.equal(report.excluded.some(item => item.account === "共用户" && /共账号跨店/.test(item.reason)), true);
  assert.equal(report.roiRows.length, 0);
  assert.equal(report.open.some(item => item.account === "共用户" && item.roiGmv !== null), false);
  const series = p.buildAdDailySeries(rows, "2026-12-22");
  assert.equal(series[0].sharedAccount, true);
  assert.equal(series[0].points.find(point => point.day === "2026-12-21").planCount, 1);
  assert.equal(series[0].points.find(point => point.day === "2026-12-21").values[1], 40);
  const html = p.recordsPanel({ ...ledger(rows), liveAdsMoney: money }, "ads", false, [], "");
  assert.match(html, /共账号跨店/);
  assert.match(html, /日度序列已接入/);
  assert.doesNotMatch(html, /成交额ROI 400.0%/);
});

test("C24-G04 incomplete live stay does not yield a definite funnel drop", () => {
  const rows = parseLives([
    liveRow({ day: "2026-12-20", captured: "2026-12-20T12:00:00+08:00", proof: "直播前", session: "liveX", click: "40", order: "8", stay: "30" }),
    liveRow({ day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "直播后", session: "liveX", click: "40", order: "2", stay: "" }),
  ]);
  const report = p.diagnoseLiveAds(rows, { now });
  assert.equal(report.open.some(item => item.kind === "点击到订单漏斗异常"), false);
  assert.equal(report.open.some(item => item.kind === "层级缺数" && /停留/.test(item.suggestion)), true);
  assert.equal(report.layers.some(item => item.id === "liveX" && item.missing.includes("停留") && item.missing.includes("场次时长") && item.missing.includes("支付") && item.missing.includes("退款")), true);
  const html = p.renderLiveAdsDiagnosis(rows, "", now);
  assert.match(html, /可能原因/);
  assert.match(html, /反例/);
  assert.match(html, /下一步试验/);
  assert.match(html, /止损/);
  assert.match(html, /缺成本不报净利|净利 —/);
});

test("C24-G04 panel consumes received daily reports, sessions and verified money together", () => {
  const rows = [
    ...parseAds([
      adRow({ platform: "美团经营宝", day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证通", plan: "planT", account: "推广通甲" }),
      adRow({ platform: "抖音来客", day: "2026-12-21", captured: "2026-12-21T12:10:00+08:00", proof: "凭证推", plan: "planL", account: "本地推甲" }),
    ]),
    ...parseLives([
      liveRow({ day: "2026-12-21", captured: "2026-12-21T12:20:00+08:00", proof: "凭证播", session: "live01" }),
    ]),
  ];
  const metrics = [{ store: "苏杭汇", platform: "抖音来客", alias: "日报", day: "2026-12-21", post: "", source: "日报", captured: "2026-12-21T12:00:00+08:00", definition: "v1", coverage: "完整", views: 999, saves: 3, comments: 1 }];
  const html = p.recordsPanel({ ...ledger(rows), metrics }, "ads", false, [], "");
  assert.match(html, /data-g04-diagnosis="readonly"/);
  assert.match(html, /实收日报 1 行/);
  assert.match(html, /日度序列已接入/);
  assert.match(html, /经营宝推广通/);
  assert.match(html, /本地推/);
  assert.match(html, /直播逐场/);
  assert.match(html, /自然待核|自然\/付费未拆/);
  assert.match(html, /达人证据缺失/);
  assert.match(html, /场次时长/);
  assert.match(html, /不调整预算/);
  assert.doesNotMatch(html, /data-biz-form="budget"|自动改预算|建议加投/);
});

test("C24-G04 missing denominator stays blank and missing cost never reports net profit", () => {
  assert.equal(p.ratioOrNull(3, 0), null);
  assert.equal(p.ratioOrNull(3, null), null);
  assert.equal(p.netProfitOrNull(400, 100, null), null);
  const rows = parseAds([
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证零", plan: "planZ", click: "0", visit: "0", order: "0", redeem: "0" }),
  ]);
  const money = [{ store: "苏杭汇", platform: "抖音来客", account: "本地推甲", id: "planZ", day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", spend: 100, balance: 10, gmv: 400, redeemAmount: 150, proof: "金额零", verified: true }];
  const report = p.diagnoseLiveAds(rows, { now, money });
  assert.equal(report.roiRows[0].roiGmv, 4);
  assert.equal(report.roiRows[0].netProfit, null);
  assert.equal(report.open.some(item => item.kind === "零分母" && item.rate === null), true);
});

test("C24-G04 daily-series conflict blocks definite funnel conclusion", () => {
  const rows = [
    { store: "苏杭汇", platform: "抖音来客", day: "2026-12-20", captured: "2026-12-20T12:00:00+08:00", proof: "冲突前", id: "planC", kind: "投放", account: "本地推甲", verified: true, lastActive: "2026-12-20", state: "在投", numbers: [1000, 100, 60, 20, 10] },
    { store: "苏杭汇", platform: "抖音来客", day: "2026-12-21", captured: "2026-12-21T12:10:00+08:00", proof: "冲突后甲", id: "planC", kind: "投放", account: "本地推甲", verified: true, lastActive: "2026-12-21", state: "在投", numbers: [1000, 100, 60, 20, 10] },
    { store: "苏杭汇", platform: "抖音来客", day: "2026-12-21", captured: "2026-12-21T12:10:00+08:00", proof: "冲突后乙", id: "planC", kind: "投放", account: "本地推甲", verified: true, lastActive: "2026-12-21", state: "在投", numbers: [1000, 100, 60, 20, 2] },
  ];
  const report = p.diagnoseLiveAds(rows, { now });
  assert.equal(report.open.some(item => item.kind === "回执冲突"), true);
  assert.equal(report.open.some(item => item.kind === "点击到核销漏斗异常"), false);
});
