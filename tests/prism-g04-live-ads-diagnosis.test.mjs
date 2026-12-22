import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({
  stdin: {
    contents: 'export * from "./src/prism-live-ads-diagnosis"; export * from "./src/prism-business-records"; export * from "./src/prism-business-panels"; export * from "./src/prism-business-data";',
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
  enter = "50", stay = "30", click = "20", order = "4", slice = "1",
} = {}) => [store, "抖音来客", day, captured, proof, session, expo, state, enter, stay, click, order, slice];
const parseAds = (rows, parseNow = now) => p.parseRecords(adText(rows), ["PARTYKING星悦里", "PARTYKING钜潮荟"], parseNow);
const parseLives = (rows, parseNow = now) => p.parseRecords(liveText(rows), ["PARTYKING星悦里", "PARTYKING钜潮荟"], parseNow);
const ledger = records => ({ revision: 0, metrics: [], assets: [], plans: [], records, extraStores: ["PARTYKING星悦里", "PARTYKING钜潮荟"] });

test("lanes stay split: 推广通 / 本地推 / 直播逐场", () => {
  const rows = [
    ...parseAds([
      adRow({ platform: "美团经营宝", day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证通1", plan: "planT", account: "推广通甲" }),
      adRow({ platform: "抖音来客", day: "2026-12-21", captured: "2026-12-21T12:10:00+08:00", proof: "凭证推1", plan: "planL", account: "本地推甲" }),
    ]),
    ...parseLives([
      liveRow({ day: "2026-12-21", captured: "2026-12-21T12:20:00+08:00", proof: "凭证播1", session: "live01" }),
    ]),
  ];
  assert.equal(p.diagLane(rows[0]), "经营宝推广通");
  assert.equal(p.diagLane(rows[1]), "本地推");
  assert.equal(p.diagLane(rows[2]), "直播逐场");
  const html = p.recordsPanel(ledger(rows), "ads", false, [], "");
  assert.match(html, /data-g04-diagnosis="readonly"/);
  assert.match(html, /经营宝推广通/);
  assert.match(html, /本地推/);
  assert.match(html, /直播逐场/);
  assert.match(html, /不调整预算/);
  assert.doesNotMatch(html, /data-biz-form="budget"|name="budget"|自动改预算/);
});

test("unverified account and PARTYKING shared summary do not attribute to branches", () => {
  const rows = parseAds([
    adRow({ store: "PARTYKING", platform: "抖音来客", day: "2026-12-21", captured: "2026-12-21T11:00:00+08:00", proof: "凭证共用", plan: "planP", account: "共用户", click: "90", redeem: "1" }),
    adRow({ store: "苏杭汇", day: "2026-12-21", captured: "2026-12-21T11:05:00+08:00", proof: "凭证待核", plan: "planU", account: "待核户", verified: "待核", click: "90", redeem: "1" }),
    adRow({ store: "PARTYKING星悦里", day: "2026-12-21", captured: "2026-12-21T11:10:00+08:00", proof: "凭证星悦", plan: "planX", account: "星悦户", click: "40", redeem: "6" }),
  ]);
  const report = p.diagnoseLiveAds(rows, { now });
  assert.equal(report.excluded.some(x => x.store === "PARTYKING" && /共用汇总/.test(x.reason)), true);
  assert.equal(report.excluded.some(x => x.account === "待核户" && /归属待核/.test(x.reason)), true);
  assert.equal(report.open.some(f => f.store === "PARTYKING" && f.kind !== "归因排除"), false);
  assert.equal(report.open.some(f => f.account === "待核户"), false);
  assert.equal(report.open.some(f => f.store === "PARTYKING星悦里"), true);
  const html = p.renderLiveAdsDiagnosis(rows, "", now);
  assert.match(html, /PARTYKING 共用汇总不参与分店归因/);
  assert.match(html, /账号归属待核/);
});

test("live offline and unknown status raise; healthy live does not raise state alarm", () => {
  const bad = parseLives([
    liveRow({ day: "2026-12-21", captured: "2026-12-21T19:00:00+08:00", proof: "凭证断", session: "liveOff", state: "未开播" }),
    liveRow({ day: "2026-12-21", captured: "2026-12-21T19:05:00+08:00", proof: "凭证未知", session: "liveUnk", state: "未知" }),
  ]);
  const report = p.diagnoseLiveAds(bad, { now });
  assert.equal(report.open.some(f => f.kind === "断播或未开播" && f.id === "liveOff"), true);
  assert.equal(report.open.some(f => f.kind === "直播状态未知" && f.id === "liveUnk"), true);
  const ok = parseLives([
    liveRow({ day: "2026-12-21", captured: "2026-12-21T19:00:00+08:00", proof: "凭证开", session: "liveOn", state: "开播", click: "30", order: "6" }),
  ]);
  const okReport = p.diagnoseLiveAds(ok, { now });
  assert.equal(okReport.open.some(f => f.kind === "断播或未开播" || f.kind === "直播状态未知"), false);
});

test("equal-length same-period funnel drop fires; different clock hour does not compare", () => {
  const drop = parseAds([
    adRow({ day: "2026-12-20", captured: "2026-12-20T12:00:00+08:00", proof: "凭证前", plan: "planF", click: "100", order: "20", redeem: "10" }),
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:30:00+08:00", proof: "凭证后", plan: "planF", click: "100", order: "20", redeem: "4" }),
  ]);
  const dropReport = p.diagnoseLiveAds(drop, { now });
  const hit = dropReport.open.find(f => f.kind === "点击到核销漏斗异常");
  assert.ok(hit);
  assert.equal(hit.denominator, 100);
  assert.equal(hit.numerator, 4);
  assert.equal(hit.baselineDenominator, 100);
  assert.equal(hit.baselineNumerator, 10);
  assert.match(hit.proof, /凭证后/);
  assert.match(hit.baselineProof, /凭证前/);

  const skew = parseAds([
    adRow({ day: "2026-12-20", captured: "2026-12-20T09:00:00+08:00", proof: "凭证早", plan: "planS", click: "100", redeem: "10" }),
    adRow({ day: "2026-12-21", captured: "2026-12-21T18:00:00+08:00", proof: "凭证晚钟", plan: "planS", click: "100", redeem: "4" }),
  ]);
  const skewReport = p.diagnoseLiveAds(skew, { now });
  assert.equal(skewReport.open.some(f => f.kind === "点击到核销漏斗异常"), false);
  assert.equal(skewReport.open.some(f => f.kind === "时段不可比"), true);
});

test("missing or zero denominator does not compute conversion or ROI; GMV stays distinct from redeem amount", () => {
  const rows = parseAds([
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证零点", plan: "planZ", click: "0", order: "0", redeem: "0" }),
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:10:00+08:00", proof: "凭证缺核", plan: "planM", click: "50", order: "10", redeem: "" }),
  ]);
  const report = p.diagnoseLiveAds(rows, { now });
  assert.equal(report.open.some(f => f.kind === "零分母" && f.id === "planZ" && f.rate === null), true);
  assert.equal(report.open.some(f => f.kind === "计数缺数" && f.id === "planM"), true);
  assert.equal(report.open.every(f => f.roiGmv === null && f.roiRedeem === null), true);
  assert.equal(report.open.some(f => f.kind === "成交额或核销额缺数"), true);
  const html = p.renderLiveAdsDiagnosis(rows, "", now);
  assert.match(html, /成交额ROI —/);
  assert.match(html, /核销额ROI —/);
  assert.match(html, /订单次数≠成交额/);

  const money = [
    { store: "苏杭汇", platform: "抖音来客", account: "本地推甲", id: "planR", day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", spend: 100, balance: 20, gmv: 400, redeemAmount: 150, proof: "金额1" },
  ];
  const paid = parseAds([
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证成交", plan: "planR", click: "40", redeem: "8" }),
  ]);
  const paidReport = p.diagnoseLiveAds(paid, { now, money });
  const sample = paidReport.roiRows.find(f => f.id === "planR");
  assert.ok(sample);
  assert.equal(sample.gmv, 400);
  assert.equal(sample.redeemAmount, 150);
  assert.equal(sample.roiGmv, 4);
  assert.equal(sample.roiRedeem, 1.5);
  const paidHtml = p.renderLiveAdsDiagnosis(paid, "", now, money);
  assert.match(paidHtml, /成交额ROI 400.0%/);
  assert.match(paidHtml, /核销额ROI 150.0%/);
  const zeroSpend = p.diagnoseLiveAds(paid, { now, money: [{ ...money[0], spend: 0 }] });
  assert.equal(zeroSpend.roiRows.find(f => f.id === "planR")?.roiGmv, null);
  assert.equal(zeroSpend.roiRows.find(f => f.id === "planR")?.roiRedeem, null);
  assert.equal(zeroSpend.open.some(f => f.kind === "ROI无法计算" && f.roiGmv === null && f.roiRedeem === null), true);
});

test("spend mutation uses amount overlay and equal windows; missing spend is not treated as mutation", () => {
  const rows = parseAds([
    adRow({ day: "2026-12-20", captured: "2026-12-20T12:00:00+08:00", proof: "耗前", plan: "planC", click: "40", redeem: "8" }),
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:20:00+08:00", proof: "耗后", plan: "planC", click: "40", redeem: "8" }),
  ]);
  const noMoney = p.diagnoseLiveAds(rows, { now });
  assert.equal(noMoney.open.some(f => f.kind === "消耗突变"), false);
  assert.equal(noMoney.open.some(f => f.kind === "消耗缺数"), true);
  const money = [
    { store: "苏杭汇", platform: "抖音来客", account: "本地推甲", id: "planC", day: "2026-12-20", captured: "2026-12-20T12:00:00+08:00", spend: 100, balance: 80, gmv: 200, redeemAmount: 90, proof: "金额前" },
    { store: "苏杭汇", platform: "抖音来客", account: "本地推甲", id: "planC", day: "2026-12-21", captured: "2026-12-21T12:20:00+08:00", spend: 180, balance: 10, gmv: 210, redeemAmount: 95, proof: "金额后" },
  ];
  const mutated = p.diagnoseLiveAds(rows, { now, money });
  const hit = mutated.open.find(f => f.kind === "消耗突变");
  assert.ok(hit);
  assert.equal(hit.numerator, 180);
  assert.equal(hit.denominator, 100);
  assert.match(hit.suggestion, /不改预算/);
});

test("cross-day late receipt is marked late and uses Beijing business day", () => {
  const rows = parseAds([
    adRow({ day: "2026-12-21", captured: "2026-12-22T09:15:00+08:00", proof: "凭证迟到", plan: "planLate", click: "40", redeem: "8" }),
  ]);
  const report = p.diagnoseLiveAds(rows, { now });
  const late = report.open.find(f => f.kind === "迟到回执");
  assert.ok(late);
  assert.equal(late.day, "2026-12-21");
  assert.equal(late.captured.slice(0, 10), "2026-12-22");
});

test("backfill fills missing counts and recovers the missing-data alarm", () => {
  const rows = parseAds([
    adRow({ day: "2026-12-21", captured: "2026-12-21T10:00:00+08:00", proof: "凭证缺", plan: "planB", click: "", order: "", redeem: "" }),
    adRow({ day: "2026-12-21", captured: "2026-12-21T16:00:00+08:00", proof: "凭证补", plan: "planB", click: "40", order: "10", redeem: "6" }),
  ]);
  const report = p.diagnoseLiveAds(rows, { now });
  assert.equal(report.open.some(f => f.kind === "计数缺数" && f.id === "planB"), false);
  assert.equal(report.recovered.some(f => f.kind === "计数缺数" && f.id === "planB"), true);
});

test("same anomaly is deduped until recovery, then can alarm again", () => {
  const first = parseLives([
    liveRow({ day: "2026-12-21", captured: "2026-12-21T10:00:00+08:00", proof: "断1", session: "liveR", state: "未开播" }),
    liveRow({ day: "2026-12-21", captured: "2026-12-21T11:00:00+08:00", proof: "断2", session: "liveR", state: "未开播" }),
  ]);
  const mid = p.diagnoseLiveAds(first, { now });
  const alerts = mid.findings.filter(f => f.kind === "断播或未开播" && f.id === "liveR" && !f.suppressed && !f.recovered);
  const suppressed = mid.findings.filter(f => f.kind === "断播或未开播" && f.id === "liveR" && f.suppressed);
  assert.equal(alerts.length, 1);
  assert.equal(suppressed.length >= 1, true);
  assert.equal(mid.open.filter(f => f.kind === "断播或未开播" && f.id === "liveR").length, 1);

  const recoveredRows = parseLives([
    liveRow({ day: "2026-12-21", captured: "2026-12-21T10:00:00+08:00", proof: "断1", session: "liveR", state: "未开播" }),
    liveRow({ day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "复1", session: "liveR", state: "开播" }),
  ]);
  const recovered = p.diagnoseLiveAds(recoveredRows, { now });
  assert.equal(recovered.open.some(f => f.kind === "断播或未开播" && f.id === "liveR"), false);
  assert.equal(recovered.recovered.some(f => f.kind === "断播或未开播" && f.id === "liveR"), true);

  const again = parseLives([
    liveRow({ day: "2026-12-21", captured: "2026-12-21T10:00:00+08:00", proof: "断1", session: "liveR", state: "未开播" }),
    liveRow({ day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "复1", session: "liveR", state: "开播" }),
    liveRow({ day: "2026-12-21", captured: "2026-12-21T15:00:00+08:00", proof: "再断", session: "liveR", state: "未开播" }),
  ]);
  const realert = p.diagnoseLiveAds(again, { now });
  assert.equal(realert.open.some(f => f.kind === "断播或未开播" && f.id === "liveR"), true);
  const realerts = realert.findings.filter(f => f.kind === "断播或未开播" && f.id === "liveR" && !f.suppressed && !f.recovered);
  assert.equal(realerts.length, 2);
});

test("click-to-redeem break when clicks meet threshold and redeem is zero", () => {
  const rows = parseAds([
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证断漏", plan: "planK", click: "30", order: "0", redeem: "0" }),
  ]);
  const report = p.diagnoseLiveAds(rows, { now });
  assert.equal(report.open.some(f => f.kind === "点击到核销中断" && f.denominator === 30 && f.numerator === 0), true);
});

test("stable funnel is not labelled as drop", () => {
  const rows = parseAds([
    adRow({ day: "2026-12-20", captured: "2026-12-20T12:00:00+08:00", proof: "稳前", plan: "planOK", click: "100", redeem: "10" }),
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:10:00+08:00", proof: "稳后", plan: "planOK", click: "110", redeem: "11" }),
  ]);
  const report = p.diagnoseLiveAds(rows, { now });
  assert.equal(report.open.some(f => f.kind === "点击到核销漏斗异常" && f.id === "planOK"), false);
});

const moneyText = rows => "02 已核金额 V1\n" + rows.map(r => r.join(",")).join("\n");
const moneyRow = ({
  store = "苏杭汇", platform = "抖音来客", account = "本地推甲", id, day, captured, proof,
  spend = "", balance = "", gmv = "", redeem = "", verified = "金额已核",
} = {}) => [store, platform, account, id, day, captured, proof, spend, balance, gmv, redeem, verified];

test("panel absent money keeps spend, balance and ROI unreachable as missing", () => {
  const rows = parseAds([
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证缺项", plan: "planAbs", click: "40", redeem: "8" }),
  ]);
  const html = p.recordsPanel(ledger(rows), "ads", true, [], "");
  assert.match(html, /data-g04-diagnosis="readonly"/);
  assert.match(html, /消耗缺数/);
  assert.match(html, /余额缺数/);
  assert.match(html, /成交额ROI —/);
  assert.match(html, /核销额ROI —/);
  assert.doesNotMatch(html, /消耗突变 ·/);
  assert.match(html, /02 已核金额 V1/);
  assert.match(html, /data-biz-form="liveAdsMoney"/);
});

test("panel positive verified money reaches spend mutation, balance and split ROI", () => {
  const rows = parseAds([
    adRow({ day: "2026-12-20", captured: "2026-12-20T12:00:00+08:00", proof: "凭证正前", plan: "planPos", click: "40", redeem: "8" }),
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:20:00+08:00", proof: "凭证正后", plan: "planPos", click: "40", redeem: "8" }),
  ]);
  const money = p.parseLiveAdsMoney(moneyText([
    moneyRow({ id: "planPos", day: "2026-12-20", captured: "2026-12-20T12:00:00+08:00", proof: "核验正前", spend: "100", balance: "80", gmv: "400", redeem: "150" }),
    moneyRow({ id: "planPos", day: "2026-12-21", captured: "2026-12-21T12:20:00+08:00", proof: "核验正后", spend: "180", balance: "10", gmv: "360", redeem: "90" }),
  ]), [], now);
  const bound = p.bindVerifiedMoney(rows, money);
  assert.equal(bound.accepted.length, 2);
  assert.equal(bound.rejected.length, 0);
  const html = p.recordsPanel({ ...ledger(rows), liveAdsMoney: money }, "ads", false, [], "");
  assert.match(html, /消耗突变/);
  assert.match(html, /消耗 180/);
  assert.match(html, /余额 10/);
  assert.match(html, /成交额 360/);
  assert.match(html, /核销额 90/);
  assert.match(html, /成交额ROI 200.0%/);
  assert.match(html, /核销额ROI 50.0%/);
  assert.doesNotMatch(html, /消耗缺数 · 苏杭汇 · 抖音来客 · 本地推甲 · planPos/);
});

test("panel account mismatch and unverified money do not feed branch spend diagnosis", () => {
  const rows = parseAds([
    adRow({ day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "凭证本户", plan: "planMis", account: "本地推甲", click: "40", redeem: "8" }),
  ]);
  const mismatch = p.parseLiveAdsMoney(moneyText([
    moneyRow({ id: "planMis", account: "错户乙", day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "核验错户", spend: "180", balance: "10", gmv: "360", redeem: "90" }),
  ]), [], now);
  const pending = p.parseLiveAdsMoney(moneyText([
    moneyRow({ id: "planMis", day: "2026-12-21", captured: "2026-12-21T12:05:00+08:00", proof: "核验待核", spend: "180", balance: "10", gmv: "360", redeem: "90", verified: "待核" }),
  ]), [], now);
  const htmlMis = p.recordsPanel({ ...ledger(rows), liveAdsMoney: mismatch }, "ads", false, [], "");
  assert.match(htmlMis, /账号不符/);
  assert.match(htmlMis, /消耗缺数/);
  assert.doesNotMatch(htmlMis, /消耗 180/);
  assert.doesNotMatch(htmlMis, /成交额ROI 200.0%/);
  const htmlPending = p.recordsPanel({ ...ledger(rows), liveAdsMoney: pending }, "ads", false, [], "");
  assert.match(htmlPending, /金额待核/);
  assert.match(htmlPending, /消耗缺数/);
  assert.doesNotMatch(htmlPending, /核销额ROI 50.0%/);
  assert.throws(() => p.parseLiveAdsMoney(moneyText([
    moneyRow({ id: "planMis", day: "2026-12-21", captured: "2026-12-21T12:00:00+08:00", proof: "核验坏值", spend: "-1", balance: "10", gmv: "360", redeem: "90" }),
  ]), [], now));
});
