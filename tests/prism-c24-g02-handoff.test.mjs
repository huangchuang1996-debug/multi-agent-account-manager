import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const load = async (entry) => {
  const bundle = await build({
    stdin: { contents: `export * from "${entry}";`, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  return import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
};

const history = await load("./src/prism-business-history");
const panel = await load("./src/prism-competitor-panel");
const mobile = await load("./src/prism-mobile-competitor");
const bridge = await load("./src/prism-c24-g02-bridge");
const recovery = await load("./src/prism-recovery");

const NOW = Date.parse("2026-12-22T12:00:00+08:00");
const scope = { businessDistrict: "昆山城西", category: "江浙菜", benchmark: "标杆甲", branchId: "branch-a" };
const sample = (over = {}) => ({
  platform: "点评",
  operatorSeat: "05",
  accessPath: "direct-usb",
  ...scope,
  surface: "expanded-branch",
  collapsedBranch: false,
  listDetail: { consistent: true, listEvidenceRef: "shot-list-1", detailEvidenceRef: "shot-detail-1" },
  ranking: { region: "昆山", listName: "江浙菜热门榜", rank: 3, surface: "expanded-branch" },
  metrics: {
    heat: 80, starRating: 4.6, collections: 30, checkIns: 15, reviews: 120, packagePrice: null,
    interactions: { likes: null, collections: null, comments: null, shares: null },
  },
  adMarked: false,
  work: null,
  candidate: false,
  capturedAt: Date.parse("2026-12-20T10:00:00+08:00"),
  sourceLabel: "05真机公开页",
  observedAt: Date.parse("2026-12-20T09:59:00+08:00"),
  evidenceRef: "shot-detail-1",
  timeEvidenceRef: "shot-time-1",
  city: "昆山",
  searchTerm: "城西江浙菜",
  ...over,
});
const review = (over = {}) => ({
  id: "review-c24",
  reviewerSeat: "03",
  verdict: "pass",
  reviewedAt: Date.parse("2026-12-22T11:00:00+08:00"),
  scope,
  evidenceRefs: ["shot-detail-1", "shot-time-1", "shot-list-1", "shot-detail-2", "shot-time-2", "shot-detail-late", "shot-time-late"],
  sameStoreEvidenceRef: "shot-detail-1",
  note: "03同店复核通过",
  ...over,
});
const ledger = (samples, reviews = [review()]) => ({
  revision: 1, metrics: [], assets: [], plans: [], competitorSamples: samples, competitorReviews: reviews,
});

test("基线断链已接通：05已核样本进入分店榜，交接保留搜索词人群和反证", () => {
  const d = ledger([sample()]);
  const html = history.historyPanel(d, "", "", true);
  assert.doesNotMatch(html, /尚无竞品榜单样本/);
  assert.match(html, /标杆甲/);
  assert.match(html, /branch-a/);
  assert.match(html, /江浙菜热门榜/);
  const panelHtml = panel.renderMobileCompetitorPanel(d, true, null);
  assert.match(panelHtml, /搜索词/);
  assert.match(panelHtml, /适用人群/);
  assert.match(panelHtml, /可反证/);
  const handoff = mobile.competitorTopicHandoff(d.competitorSamples, d.competitorReviews);
  assert.equal(handoff.rows.length, 1);
  assert.match(handoff.rows[0].evidence, /搜索词 城西江浙菜/);
  assert.match(handoff.rows[0].evidence, /适用人群/);
  assert.match(handoff.rows[0].evidence, /可反证/);
  assert.match(handoff.rows[0].evidence, /城市 昆山/);
  assert.match(handoff.rows[0].evidence, /原件 shot-detail-1/);
});

test("03未复核不得进入正式排行或01机会", () => {
  const d = ledger([sample()], []);
  const html = history.historyPanel(d, "", "", true);
  assert.match(html, /待核|pending_review|待 03/);
  const opportunities = bridge.competitorOpportunities(d, NOW);
  assert.equal(opportunities.some((row) => row.status === "ready"), false);
  assert.equal(mobile.competitorTopicHandoff(d.competitorSamples, []).rows.length, 0);
});

test("跨日上升可成热点，单日热度升高不得误判", () => {
  const day1 = sample();
  const day2 = sample({
    capturedAt: Date.parse("2026-12-21T10:00:00+08:00"),
    observedAt: Date.parse("2026-12-21T09:59:00+08:00"),
    evidenceRef: "shot-detail-2",
    timeEvidenceRef: "shot-time-2",
    ranking: { region: "昆山", listName: "江浙菜热门榜", rank: 1, surface: "expanded-branch" },
    metrics: { ...sample().metrics, heat: 96 },
  });
  const ready = bridge.competitorOpportunities(ledger([day1, day2]), NOW);
  assert.equal(ready.some((row) => row.status === "ready" && row.branchId === "branch-a"), true);
  const sameDay = sample({
    capturedAt: Date.parse("2026-12-20T18:00:00+08:00"),
    observedAt: Date.parse("2026-12-20T17:59:00+08:00"),
    evidenceRef: "shot-detail-2",
    timeEvidenceRef: "shot-time-2",
    metrics: { ...sample().metrics, heat: 99 },
  });
  const single = bridge.competitorOpportunities(ledger([day1, sameDay]), NOW);
  assert.equal(single.some((row) => row.status === "single_day"), true);
  assert.equal(single.some((row) => row.status === "ready"), false);
});

test("过期热点、换榜、同名、缺价、缺原件、重复和迟到都有防错", () => {
  const expired = sample({
    capturedAt: Date.parse("2026-12-10T10:00:00+08:00"),
    observedAt: Date.parse("2026-12-10T09:59:00+08:00"),
  });
  const expiredNext = sample({
    capturedAt: Date.parse("2026-12-11T10:00:00+08:00"),
    observedAt: Date.parse("2026-12-11T09:59:00+08:00"),
    evidenceRef: "shot-detail-2",
    timeEvidenceRef: "shot-time-2",
    ranking: { region: "昆山", listName: "江浙菜热门榜", rank: 1, surface: "expanded-branch" },
    metrics: { ...sample().metrics, heat: 99 },
  });
  const expiredRows = bridge.competitorOpportunities(ledger([expired, expiredNext]), NOW);
  assert.equal(expiredRows.some((row) => row.status === "expired"), true);
  assert.equal(expiredRows.some((row) => row.status === "ready"), false);

  const switched = sample({
    capturedAt: Date.parse("2026-12-21T10:00:00+08:00"),
    observedAt: Date.parse("2026-12-21T09:59:00+08:00"),
    evidenceRef: "shot-detail-2",
    timeEvidenceRef: "shot-time-2",
    ranking: { region: "昆山", listName: "口味榜", rank: 1, surface: "expanded-branch" },
  });
  const switchChanges = bridge.competitorGuardChanges([sample(), switched], [review()]);
  assert.equal(switchChanges.some((row) => row.kind === "换榜"), true);

  const twin = sample({ branchId: "branch-b", evidenceRef: "shot-detail-2", timeEvidenceRef: "shot-time-2" });
  const nameChanges = bridge.competitorGuardChanges([sample(), twin], [review({ scope: { ...scope, branchId: "branch-a" } })]);
  assert.equal(nameChanges.some((row) => row.kind === "同名分列" && /branch-a/.test(row.detail) && /branch-b/.test(row.detail)), true);

  const priceChanges = bridge.competitorGuardChanges([
    sample(),
    sample({
      capturedAt: Date.parse("2026-12-21T10:00:00+08:00"),
      observedAt: Date.parse("2026-12-21T09:59:00+08:00"),
      evidenceRef: "shot-detail-2",
      timeEvidenceRef: "shot-time-2",
    }),
  ], [review()]);
  assert.equal(priceChanges.some((row) => row.kind === "缺价"), true);
  const html = history.historyPanel(ledger([sample()]), "", "", true);
  assert.match(html, /价格 —/);
  assert.doesNotMatch(html, /价格 0/);

  const missing = { ...sample(), evidenceRef: "" };
  const missingChanges = bridge.competitorGuardChanges([missing], []);
  assert.equal(missingChanges.some((row) => row.kind === "缺原件"), true);
  assert.equal(bridge.competitorSamplesToRankRows([missing], []).length, 0);

  const dup = bridge.competitorGuardChanges([sample(), sample()], [review()]);
  assert.equal(dup.some((row) => row.kind === "重复"), true);

  const laterFirst = sample({
    capturedAt: Date.parse("2026-12-21T10:00:00+08:00"),
    observedAt: Date.parse("2026-12-21T09:59:00+08:00"),
    evidenceRef: "shot-detail-2",
    timeEvidenceRef: "shot-time-2",
    ranking: { region: "昆山", listName: "江浙菜热门榜", rank: 2, surface: "expanded-branch" },
  });
  const late = sample({
    evidenceRef: "shot-detail-late",
    timeEvidenceRef: "shot-time-late",
  });
  const lateChanges = bridge.competitorGuardChanges([laterFirst, late], [review()]);
  assert.equal(lateChanges.some((row) => row.kind === "迟到"), true);
  const lateHtml = history.historyPanel(ledger([laterFirst, late]), "", "", true);
  assert.match(lateHtml, /迟到/);
});

test("真实导入入口保留城市和搜索词，缺原件样本包仍拒绝", () => {
  const NOW_PARSE = Date.parse("2026-12-22T10:00:00+08:00");
  const bundle = {
    schema: "huawei-competitor-mobile-v1",
    exportedAt: NOW_PARSE - 30000,
    collectorSeat: "05",
    device: { deviceId: "phone-hash-05", serial: "SER-MATE50", model: "HUAWEI Mate 50 RS", holder: "05", operatorSeat: "05", accessPath: "direct-usb", claimedAt: NOW_PARSE - 60000, userRevoked: false, screenOffRequested: false },
    scope,
    session: {
      boot: { deviceSerial: "SER-MATE50", model: "HUAWEI Mate 50 RS", seat: "05", operatorSeat: "05", accessPath: "direct-usb", at: NOW_PARSE - 59000 },
      attach: { deviceSerial: "SER-MATE50", operatorSeat: "05", accessPath: "direct-usb", at: NOW_PARSE - 58000, controlChannel: "local-readonly" },
      events: [
        { type: "act", actionId: "a1", action: "open-public-list", frameVersion: 1, currentFrameVersion: 1, pageKind: "public", pageId: "list", connected: true, at: NOW_PARSE - 57000 },
        { type: "act", actionId: "a2", action: "capture-list", frameVersion: 2, currentFrameVersion: 2, pageKind: "public", pageId: "list", connected: true, at: NOW_PARSE - 56000 },
        { type: "receipt", at: NOW_PARSE - 55500, evidenceRef: "shot-list-1" },
        { type: "act", actionId: "a3", action: "open-public-detail", frameVersion: 3, currentFrameVersion: 3, pageKind: "public", pageId: "detail", connected: true, at: NOW_PARSE - 55000 },
        { type: "act", actionId: "a4", action: "capture-detail", frameVersion: 4, currentFrameVersion: 4, pageKind: "public", pageId: "detail", connected: true, at: NOW_PARSE - 54000 },
        { type: "receipt", at: NOW_PARSE - 53500, evidenceRef: "shot-detail-1" },
        { type: "act", actionId: "a5", action: "capture-time", frameVersion: 5, currentFrameVersion: 5, pageKind: "public", pageId: "detail", connected: true, at: NOW_PARSE - 53000 },
        { type: "receipt", at: NOW_PARSE - 52500, evidenceRef: "shot-time-1" },
      ],
      terminal: { at: NOW_PARSE - 40000, reason: "released" },
    },
    samples: [{
      ...sample({ capturedAt: NOW_PARSE - 45000, observedAt: NOW_PARSE - 46000 }),
      city: "昆山",
      searchTerm: "城西江浙菜",
    }],
  };
  const parsed = mobile.parseCompetitorBundle(JSON.stringify(bundle), NOW_PARSE);
  assert.equal(parsed.status, "accepted");
  assert.equal(parsed.import.samples[0].city, "昆山");
  assert.equal(parsed.import.samples[0].searchTerm, "城西江浙菜");
  const missing = structuredClone(bundle);
  missing.samples[0].evidenceRef = "";
  assert.equal(mobile.parseCompetitorBundle(JSON.stringify(missing), NOW_PARSE).status, "rejected");
});

test("恢复 schema 接受可选城市搜索词，仍拒绝未知键", () => {
  const key = "prism:business:v1:" + JSON.stringify(["local-device", "single"]);
  const ok = ledger([sample()]);
  assert.equal(recovery.validRecord(key, JSON.stringify(ok)), true);
  const extra = structuredClone(ok);
  extra.competitorSamples[0].accountCookie = "secret";
  assert.equal(recovery.validRecord(key, JSON.stringify(extra)), false);
});
