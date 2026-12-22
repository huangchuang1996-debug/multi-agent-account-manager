import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({
  stdin: { contents: 'export * from "./src/prism-mobile-competitor";', resolveDir: process.cwd() },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const p = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const NOW = Date.parse("2026-12-22T10:00:00+08:00");
const scope = { businessDistrict: "昆山城西", category: "江浙菜", benchmark: "标杆甲", branchId: "branch-a" };
const device = {
  deviceId: "phone-hash-05",
  serial: "SER-MATE50",
  model: "HUAWEI Mate 50 RS",
  holder: "05",
  operatorSeat: "05",
  accessPath: "direct-usb",
  claimedAt: NOW - 60_000,
  userRevoked: false,
  screenOffRequested: false,
};
const boot = { deviceSerial: device.serial, model: device.model, seat: "05", operatorSeat: "05", accessPath: "direct-usb", at: NOW - 59_000 };
const attach = { deviceSerial: device.serial, operatorSeat: "05", accessPath: "direct-usb", at: NOW - 58_000, controlChannel: "local-readonly" };
const act = (actionId, action, frameVersion, at, extra = {}) => ({
  type: "act",
  actionId,
  action,
  frameVersion,
  currentFrameVersion: frameVersion,
  pageKind: "public",
  pageId: action.includes("detail") ? "detail" : "list",
  connected: true,
  at,
  ...extra,
});
const events = [
  act("a1", "open-public-list", 1, NOW - 57_000),
  act("a2", "capture-list", 2, NOW - 56_000),
  { type: "receipt", at: NOW - 55_500, evidenceRef: "shot-list-1" },
  act("a3", "open-public-detail", 3, NOW - 55_000),
  act("a4", "capture-detail", 4, NOW - 54_000),
  { type: "receipt", at: NOW - 53_500, evidenceRef: "shot-detail-1" },
  act("a5", "capture-time", 5, NOW - 53_000),
  { type: "receipt", at: NOW - 52_500, evidenceRef: "shot-time-1" },
];
const work = (platform) => ["抖音", "小红书"].includes(platform)
  ? { id: platform === "抖音" ? "dy-work-1" : "xhs-work-1", format: "图文", title: "公开标题", publishedAt: NOW - 86_400_000 }
  : null;
const sample = (platform, over = {}) => ({
  platform,
  ...scope,
  surface: "expanded-branch",
  collapsedBranch: false,
  listDetail: { consistent: true, listEvidenceRef: "shot-list-1", detailEvidenceRef: "shot-detail-1" },
  ranking: ["点评", "美团"].includes(platform)
    ? { region: "昆山", listName: "江浙菜热门榜", rank: 3, surface: "expanded-branch" }
    : null,
  metrics: {
    heat: platform === "点评" ? 1200 : null,
    starRating: platform === "美团" ? 4.6 : null,
    collections: platform === "点评" ? 88 : null,
    checkIns: platform === "美团" ? 31 : null,
    reviews: platform === "点评" ? 52 : null,
    packagePrice: platform === "美团" ? 128 : null,
    interactions: {
      likes: platform === "抖音" ? 20 : null,
      collections: platform === "小红书" ? 9 : null,
      comments: platform === "抖音" ? 4 : null,
      shares: null,
    },
  },
  adMarked: null,
  work: work(platform),
  capturedAt: NOW - 45_000,
  sourceLabel: "05真机公开页",
  observedAt: NOW - 46_000,
  evidenceRef: "shot-detail-1",
  timeEvidenceRef: "shot-time-1",
  ...over,
});
const validBundle = (mutate = (x) => x) => {
  const b = {
    schema: "huawei-competitor-mobile-v1",
    exportedAt: NOW - 30_000,
    collectorSeat: "05",
    device,
    scope,
    session: {
      boot,
      attach,
      events,
      terminal: { at: NOW - 40_000, reason: "released" },
    },
    samples: [sample("点评"), sample("美团"), sample("抖音"), sample("小红书")],
  };
  const copy = structuredClone(b);
  mutate(copy);
  return copy;
};
const parse = (b) => p.parseCompetitorBundle(JSON.stringify(b), NOW);

test("F04 设备链：05 只能领取华为 Mate50 RS；争用、用户收回、息屏和锁屏均停控停传", () => {
  const req = {
    deviceId: device.deviceId,
    serial: device.serial,
    model: device.model,
    seat: "05",
    holder: "05",
    operatorSeat: "05",
    accessPath: "direct-usb",
    now: 1_000,
    ttlMs: 5_000,
    connected: true,
    locked: false,
    userRevoked: false,
    screenOffRequested: false,
  };
  const claimed = p.claimHuaweiMate50RS(null, req);
  assert.equal(claimed.status, "granted");
  assert.equal(p.claimHuaweiMate50RS(null, { ...req, model: "Pixel 8" }).status, "rejected");
  assert.equal(p.isHuaweiMate50RS("HUAWEI Mate 50 RSX"), false, "近似型号不得当作 Mate50 RS");
  assert.equal(p.isHuaweiMate50RS("Porsche Design HUAWEI Mate 50 RS"), true);
  assert.equal(p.claimHuaweiMate50RS(null, { ...req, seat: "04" }).status, "rejected");
  assert.equal(p.claimHuaweiMate50RS(null, { ...req, operatorSeat: "local-operator" }).status, "rejected");
  assert.equal(p.claimHuaweiMate50RS(null, { ...req, accessPath: "usb-relay" }).status, "rejected");
  assert.equal(p.claimHuaweiMate50RS(claimed.lease, { ...req, holder: "04", now: 1_100 }).status, "rejected");
  for (const observed of [
    { serial: device.serial, connected: true, locked: true },
    { serial: device.serial, connected: true, locked: false, userRevoked: true },
    { serial: device.serial, connected: true, locked: false, screenOffRequested: true },
  ]) {
    const state = p.reclaimHuaweiCompetitorDevice(claimed.lease, 1_200, observed);
    assert.equal(state.status, "invalid");
    assert.match(state.reason, /锁屏|收回|息屏/);
  }
});

test("F04 帧链：公开页当前帧允许只读采集；旧帧、断线、隐私页和写操作拒绝且不重放", () => {
  const claimed = p.claimHuaweiMate50RS(null, {
    deviceId: device.deviceId,
    serial: device.serial,
    model: device.model,
    seat: "05",
    holder: "05",
    operatorSeat: "05",
    accessPath: "direct-usb",
    now: 1_000,
    ttlMs: 10_000,
    connected: true,
    locked: false,
  });
  const base = {
    lease: claimed.lease,
    now: 1_100,
    observed: { serial: device.serial, connected: true, locked: false },
    state: { frameVersion: 4, pageKind: "public", pageId: "list", connected: true },
    returned: { frameVersion: 5, pageKind: "public", pageId: "detail", connected: true },
  };
  const ok = p.performCompetitorFrameAction({
    ...base,
    action: { actionId: "act-ok", frameVersion: 4, kind: "click", target: "open-public-detail" },
  });
  assert.equal(ok.status, "accepted");
  const stale = p.performCompetitorFrameAction({
    ...base,
    action: { actionId: "act-stale", frameVersion: 3, kind: "click", target: "open-public-detail" },
  });
  assert.equal(stale.status, "rejected");
  assert.equal(stale.replay, false);
  const privacy = p.performCompetitorFrameAction({
    ...base,
    state: { ...base.state, pageKind: "privacy" },
    action: { actionId: "act-privacy", frameVersion: 4, kind: "click", target: "open-public-detail" },
  });
  assert.equal(privacy.status, "rejected");
  assert.equal(privacy.transmit, false);
  const write = p.performCompetitorFrameAction({
    ...base,
    action: { actionId: "act-write", frameVersion: 4, kind: "click", target: "login-or-comment" },
  });
  assert.equal(write.status, "rejected");
  assert.match(write.reason, /只读|公开页/);
  const typing = p.performCompetitorFrameAction({
    ...base,
    action: { actionId: "act-type", frameVersion: 4, kind: "type", target: "capture-detail" },
  });
  assert.equal(typing.status, "rejected");
  assert.match(typing.reason, /输入|写操作/);
  const offline = p.performCompetitorFrameAction({
    ...base,
    state: { ...base.state, connected: false },
    action: { actionId: "act-offline", frameVersion: 4, kind: "click", target: "capture-detail" },
  });
  assert.equal(offline.status, "rejected");
  assert.equal(offline.replay, false);
  assert.equal(offline.transmit, false);
  const screenOff = p.performCompetitorFrameAction({
    ...base,
    observed: { ...base.observed, screenOffRequested: true },
    action: { actionId: "act-screen-off", frameVersion: 4, kind: "click", target: "capture-detail" },
  });
  assert.equal(screenOff.status, "rejected");
  assert.equal(screenOff.transmit, false);
});

test("F04 正向样本包：四平台字段、时间出处、本地证据和缺值留空均可验证", () => {
  const parsed = parse(validBundle());
  assert.equal(parsed.status, "accepted", parsed.reason);
  assert.match(parsed.import.deviceLabel, /操作员05 · direct-usb/);
  assert.equal(parsed.import.samples.length, 4);
  assert.deepEqual(parsed.import.samples.map((s) => s.platform), ["点评", "美团", "抖音", "小红书"]);
  const dp = parsed.import.samples[0];
  assert.equal(dp.metrics.heat, 1200);
  assert.equal(dp.metrics.collections, 88);
  assert.equal(dp.adMarked, null);
  const dy = parsed.import.samples.find((s) => s.platform === "抖音");
  assert.equal(dy.metrics.interactions.likes, 20);
  assert.equal(dy.metrics.interactions.shares, null, "缺值不得填零");
  assert.equal(dy.evidenceRef, "shot-detail-1");
  assert.notEqual(
    p.competitorSampleKey({ ...dp, surface: "first-card", collapsedBranch: false }),
    p.competitorSampleKey({ ...dp, surface: "expanded-branch", collapsedBranch: true }),
    "首卡和折叠分店必须分列，不得串榜",
  );
});

test("F04 会话证明闭环：领取必须先于启动，direct-usb 不得混入 relay 通道，终止原因与设备状态一致", () => {
  const rejected = [
    ["领取晚于启动", (b) => { b.device.claimedAt = NOW - 58_500; }],
    ["直连证明混入 USB relay 通道", (b) => { b.session.attach.controlChannel = "usb-relay-local-readonly"; }],
    ["用户收回终止但设备证明未记录", (b) => { b.session.terminal = { at: NOW - 40_000, reason: "user_revoked" }; }],
    ["息屏终止但设备证明未记录", (b) => { b.session.terminal = { at: NOW - 40_000, reason: "screen_off" }; }],
  ];
  for (const [name, mutate] of rejected) {
    const parsed = parse(validBundle(mutate));
    assert.equal(parsed.status, "rejected", `${name}: ${parsed.reason ?? "应拒绝"}`);
  }
});

test("F04 正向终止：用户收回或息屏前取得的本段证据可导入，终止后不得补写", () => {
  for (const [reason, mark] of [
    ["user_revoked", (b) => { b.device.userRevoked = true; }],
    ["screen_off", (b) => { b.device.screenOffRequested = true; }],
  ]) {
    const parsed = parse(validBundle((b) => {
      mark(b);
      b.session.terminal = { at: NOW - 40_000, reason };
    }));
    assert.equal(parsed.status, "accepted", `${reason}: ${parsed.reason ?? "应接受"}`);
    assert.match(parsed.import.warnings.join(" "), /收回|息屏/);
    assert.ok(parsed.import.samples.every((sample) => sample.capturedAt <= NOW - 40_000));
  }
});

test("F04 反向样本包：无会话证据、旧帧、隐私页、断线后事件、越权动作和错店全部拒绝", () => {
  const rejections = [
    (b) => { b.samples[0].evidenceRef = "shot-not-in-receipts"; },
    (b) => { b.session.events[0].currentFrameVersion = 2; },
    (b) => { b.session.events[0].pageKind = "privacy"; },
    (b) => { b.session.terminal = { at: NOW - 56_500, reason: "disconnected" }; },
    (b) => { b.session.events[0].action = "login-or-comment"; },
    (b) => { b.samples[0].branchId = "branch-b"; },
    (b) => { b.samples[0].collapsedBranch = true; b.samples[0].surface = "first-card"; },
    (b) => { b.samples[1].listDetail.consistent = false; },
    (b) => { b.samples[0].capturedAt = NOW + 1_000; },
    (b) => { b.session.events.push({ type: "act", actionId: "a1", action: "capture-detail", frameVersion: 6, currentFrameVersion: 6, pageKind: "public", pageId: "detail", connected: true, at: NOW - 52_000 }); },
    (b) => { b.session.attach.controlChannel = "remote-stream-full-control"; },
    (b) => { b.device.userRevoked = true; },
    (b) => { b.device.screenOffRequested = true; },
    (b) => { b.device.operatorSeat = "local-operator"; },
    (b) => { b.device.accessPath = "usb-relay"; },
    (b) => { b.device.relayOperatorSeat = "local-operator"; },
    (b) => { b.session.attach.operatorSeat = "local-operator"; },
    (b) => { b.session.boot.accessPath = "usb-relay"; },
    (b) => { delete b.session.boot.operatorSeat; },
    (b) => { delete b.session.attach.accessPath; },
    (b) => { b.samples[0].operatorSeat = "local-operator"; },
    (b) => { b.samples[0].accessPath = "usb-relay"; },
    (b) => { b.session.attach.at = NOW - 59_500; },
    (b) => { b.session.events[3].frameVersion = 2; b.session.events[3].currentFrameVersion = 2; },
    (b) => { b.session.events[1].at = NOW - 57_500; },
    (b) => { b.samples[0].capturedAt = NOW - 58_500; b.samples[0].observedAt = NOW - 58_600; },
    (b) => { b.session.terminal = { at: NOW - 20_000, reason: "released" }; },
  ];
  for (const [index, mutate] of rejections.entries()) {
    const parsed = parse(validBundle(mutate));
    assert.equal(parsed.status, "rejected", `case ${index + 1}: ${parsed.reason ?? "应拒绝"}`);
  }
  for (const mutate of [
    (b) => { b.device.operatorSeat = "local-operator"; },
    (b) => { b.device.accessPath = "usb-relay"; },
    (b) => { b.session.attach.operatorSeat = "local-operator"; },
    (b) => { b.session.boot.accessPath = "usb-relay"; },
  ]) {
    const parsed = parse(validBundle(mutate));
    assert.equal(parsed.status, "rejected");
    assert.match(parsed.reason, /USB relay|他人操作|操作员|自主/, parsed.reason);
  }
});

test("F04 同店复核：仅 03 通过后可交 01/04；错席、错店、早于采集或缺同店证据不得交接", () => {
  const parsed = parse(validBundle());
  assert.equal(parsed.status, "accepted");
  const evidenceRefs = [...new Set(parsed.import.samples.flatMap((s) => [s.evidenceRef, s.timeEvidenceRef]))];
  const review = {
    id: "review-f04-1",
    reviewerSeat: "03",
    verdict: "pass",
    reviewedAt: NOW - 20_000,
    scope,
    evidenceRefs,
    sameStoreEvidenceRef: "shot-detail-1",
    note: "03同店复核通过",
  };
  const out = p.reviewCompetitorSamples(parsed.import.samples, review, NOW);
  assert.equal(out.status, "ready_for_topics", out.reason);
  assert.deepEqual(out.handoff.audience, ["01", "04"]);
  assert.equal(out.handoff.rows.length, 4);
  assert.match(out.handoff.rows[0].evidence, /时间|出处|证据/);
  assert.equal(p.reviewCompetitorSamples(parsed.import.samples, { ...review, reviewerSeat: "05" }, NOW).status, "rejected");
  assert.equal(p.reviewCompetitorSamples(parsed.import.samples, { ...review, scope: { ...scope, branchId: "branch-b" } }, NOW).status, "rejected");
  assert.equal(p.reviewCompetitorSamples(parsed.import.samples, { ...review, reviewedAt: NOW - 50_000 }, NOW).status, "rejected");
  assert.equal(p.reviewCompetitorSamples(parsed.import.samples, { ...review, sameStoreEvidenceRef: "" }, NOW).status, "rejected");
  assert.equal(p.reviewCompetitorSamples(parsed.import.samples, { ...review, sameStoreEvidenceRef: "shot-unrelated" }, NOW).status, "rejected");
  assert.equal(p.reviewCompetitorSamples(parsed.import.samples, { ...review, sameStoreEvidenceRef: "shot-list-1" }, NOW).status, "rejected", "同店证据必须同时列入复核清单");
  const handoff = p.competitorTopicHandoff(parsed.import.samples, [out.review]);
  assert.equal(handoff.rows.length, 4);
  assert.ok(handoff.rows.every((r) => r.reviewedBy === "03"));
  assert.equal(p.competitorTopicHandoff(parsed.import.samples, [{ ...out.review, evidenceRefs: [] }]).rows.length, 0, "直接交接不得信任缺证据复核");
  const candidateRows = parsed.import.samples.map((row) => ["抖音", "小红书"].includes(row.platform) ? { ...row, work: null, candidate: true } : row);
  const candidateOut = p.reviewCompetitorSamples(candidateRows, review, NOW);
  assert.equal(candidateOut.status, "ready_for_topics");
  assert.deepEqual(candidateOut.handoff.rows.map((row) => row.platform), ["点评", "美团"]);
  const fail = { ...review, id: "review-f04-fail", verdict: "fail", reviewedAt: NOW - 10_000 };
  const failed = p.reviewCompetitorSamples(parsed.import.samples, fail, NOW);
  assert.equal(failed.status, "review_failed");
  assert.equal(p.competitorTopicHandoff(parsed.import.samples, [out.review, failed.review]).rows.length, 0, "最新复核失败必须阻断选题交接");
});

test("F04 导入准入：重放去重、同证据冲突隔离，缺值保持空而不是零", () => {
  const parsed = parse(validBundle());
  assert.equal(parsed.status, "accepted");
  const rows = parsed.import.samples;
  const first = p.admitCompetitorSamples([], rows);
  assert.equal(first.added.length, 4);
  assert.equal(first.quarantined.length, 0);
  const replay = p.admitCompetitorSamples(first.rows, rows);
  assert.equal(replay.added.length, 0);
  assert.equal(replay.replayed, 4);
  const conflictRow = { ...rows[0], ranking: { ...rows[0].ranking, rank: 4 } };
  const conflict = p.admitCompetitorSamples(first.rows, [conflictRow]);
  assert.equal(conflict.added.length, 0);
  assert.equal(conflict.quarantined.length, 1);
  const dy = first.rows.find((s) => s.platform === "抖音");
  assert.equal(dy.metrics.interactions.shares, null);
  assert.notEqual(dy.metrics.interactions.shares, 0);
});
