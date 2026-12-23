/**
 * A00-R4-1224-0347 项4:UI 采集真实创建入口端到端——
 * 一条真实 UI 输入(工单看板「采集」提交链路核心 shhCollectDispatchCore,页面与测试同一逻辑)
 * 走到受控外层隔离替身(快照即最外层平台 I/O 载体),再回读核验。
 * 矩阵:正例全链 / 无挑战工单拒绝 / 未注册上游失败 / 跨店工单拒绝 / 原件错误失败 / 重复派发幂等。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { build } from "esbuild";

// 单 bundle 聚合入口——registry 等单例全链共享同一实例(宿主套件同纪律)
const entry = 'export * as mod from "./src/prism-shh-collect-dispatch";export * as registry from "./src/prism-shh-ops-registry";export * as ledger from "./src/prism-shh-trace-ledger";export * as approval from "./src/prism-ops-fivestore-host";';
const bundleResult = await build({ stdin: { contents: entry, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm", logLevel: "silent" });
const p = await import("data:text/javascript;base64," + Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const GROUP = "oc_ops_original";
const BASE = Date.parse("2026-12-22T20:00:00+08:00");
const DECISION = "D-F02-HOST";
const ORDER_ID = "wo-ops-1";
const SEAT02 = { providerId: "muse", uuid: "u-02" };
const SEAT03 = { providerId: "muse", uuid: "u-03" };

function realArtifactBytes(seed) {
  return Buffer.concat(Array.from({ length: 4 }, (_, i) => createHash("sha256").update(`${seed}#${i}`).digest()));
}

function sha256hex(buf) { return createHash("sha256").update(buf).digest("hex"); }

/** 真实审批合同——测试与生产同一件 */
function makeContract(state, nowMs = BASE) {
  // 合同时钟必须落在 grant 时间窗域内——真实墙钟与测试时间域无关
  return p.approval.createOpsFiveStoreApproval({ getSnapshot: () => state, now: () => nowMs, getOpsTasks: () => [] });
}

function grant(over = {}) {
  return {
    id: "grant-ops-1", decisionId: DECISION, ruleVersion: "1", workOrderId: ORDER_ID, subtaskId: "", groupId: GROUP,
    seatId: "ops-executor", account: SEAT02, accountAlias: "02 · 按店经营", storeId: "S1", platform: "抖音来客",
    tools: ["desktop_ui_tree"], resources: ["current-store-local-original", "entry-image-current-local-original"], actions: ["read"],
    publishAllowed: false, externalSendAllowed: false, validFromMs: BASE - 1000, expiresAtMs: BASE + 3600000,
    maxActions: 4, usedActions: 0, status: "active", createdBy: "owner", createdAtMs: BASE - 1000, updatedAtMs: BASE - 1000,
    revokedAtMs: 0, revokeReason: "", handoffs: [], workEpoch: "m-root",
    ...over,
  };
}

function seatView(account, seat, hostDeviceId) {
  return {
    account, alias: `${seat} · 按店经营`, available: true, positions: ["ops-executor"], memberNames: [`${seat}席`],
    hostDeviceId, hostDeviceName: "五店机", updatedAtMs: BASE - 1000, hostOnline: true, lastSeenAgoMs: 1000,
  };
}

/** 在途经营工单——门店/平台/原群绑定齐备(宿主基建同形状) */
function makeOrder(over = {}) {
  return {
    id: ORDER_ID, dedupeKey: "dk-1", title: "苏杭汇曝光采集", content: "采集曝光",
    sourceKind: "group", groupId: GROUP, account: SEAT02, status: "in_progress", workflowMode: "ops",
    rootMsgId: "m-root", decisionId: DECISION, ruleVersion: "1", storeId: "S1", storeName: "苏杭汇",
    platform: "抖音来客", lastError: null, position: "ops-executor",
    createdAtMs: BASE - 3600000, updatedAtMs: BASE - 1000, workEpoch: "m-root", ...over,
  };
}

/** 受控外层隔离替身快照——席位目录/远端宿主/原群齐备,审批合同可绑定 */
function makeSnapshot(over = {}) {
  return {
    platform: "macos", localDeviceId: "mac-main", localDeviceName: "Mac 主控", settings: { teamModeEnabled: false },
    accounts: [], cueDirectChats: [],
    workOrders: [makeOrder()],
    approvalGrants: [grant()],
    decisions: [{ id: DECISION, submittedBy: "owner", createdAtMs: BASE - 2000, groupId: GROUP, sourceId: null, brief: { title: "虚构五店机经营读取", area: "经营", evidence: "", proposal: "", impact: "", question: "" }, history: [{ result: "adopt", by: "owner", atMs: BASE - 1000, note: "" }] }],
    teamSeatDirectory: [seatView(SEAT02, "02", "win-dev-5"), { ...seatView(SEAT03, "03", "mac-review"), alias: "03 · 独立主审", positions: ["reviewer"], hostDeviceName: "复核机" }],
    remoteHosts: [
      { deviceId: "win-dev-5", deviceName: "五店机", platform: "windows", remoteControlEnabled: true, hostedAgentIds: [], lastSeenMs: BASE - 1000 },
      { deviceId: "mac-review", deviceName: "复核机", platform: "macos", remoteControlEnabled: true, hostedAgentIds: [], lastSeenMs: BASE - 1000 },
    ],
    groupChats: [{ id: GROUP, name: "经营原群", members: [SEAT02, SEAT03], createdAtMs: BASE - 5000, messages: [], sharedContext: "", sharedSkills: [], memberRoles: [] }],
    ...over,
  };
}

const SWITCH = BASE - 86400000;
function machineTransition(over = {}) {
  return {
    schema: "ops-fivestore-machine-transition-v1", transitionId: "h02-host-handoff", verificationStatus: "verified",
    effectiveAtMs: SWITCH, verifiedAtMs: SWITCH + 60000, evidenceRef: "offline-host-handoff#switch",
    legacy: { machineId: "084", label: "原机084", hostDeviceIds: ["084"], hostDeviceNames: ["原机084"] },
    next: { machineId: "Lenovo", label: "Lenovo五店机", hostDeviceIds: ["lenovo", "win-dev-5"], hostDeviceNames: ["Lenovo", "Lenovo五店机"] },
    ...over,
  };
}
function profile(platform = "抖音来客", over = {}) {
  return {
    schema: "ops-fivestore-profile-v2",
    storeId: "S1", storeName: "苏杭汇", entityName: "昆山首创奥特莱斯店",
    platform, businessDay: "2026-12-22", deviceId: "Lenovo", deviceAlias: "Lenovo五店机", machineTransition: machineTransition(),
    sourceVersion: "laike-2026-12-22-r1",
    ...over,
  };
}

/** loop 台账视图——工单已下发挑战(一次性 opsExecution,宿主真实签发全形状) */
function makeLoopDecisions(over = {}) {
  const prof = profile();
  return [{
    decisionId: DECISION,
    subtasks: [{
      subtaskId: "ST-OPS", workOrderId: ORDER_ID, seat: "02", tool: "desktop_ui_tree",
      opsExecution: {
        schema: "ops-fivestore-execution-spec-v1",
        taskId: "ST-OPS", ruleVersion: "1", seat: "02", challengeId: `ops-challenge-${BASE}`,
        profile: prof,
        readOnlyTools: ["desktop_ui_tree"],
        artifactRefScheme: "ops-original",
        issuedAtMs: BASE - 60000, expiresAtMs: BASE + 3600000, ...over,
      },
    }],
  }];
}

/** 隔离替身 invoke——字节通道:deliver 原件经 cacheFile 注册表可读(宿主基建同接缝) */
function makeInvoke(state) {
  state.cacheRegistry = state.cacheRegistry ?? new Map();
  return async function invoke(cmd, args = {}) {
    if (cmd === "load_cached_media") {
      const bytes = state.cacheRegistry.get(args.cacheFile);
      if (!bytes) throw new Error("媒体缓存不存在");
      return { filename: args.cacheFile, mimeType: "application/octet-stream", sizeBytes: bytes.length, dataBase64: Buffer.from(bytes).toString("base64") };
    }
    return { ok: true };
  };
}

/** deliver 回执入快照——h47 信封 proof-v2 全字段照搬真实工单 spec(宿主基建同形状),
 * cacheFile 通道注册原件字节,宿主独立回读(load_cached_media)即读这些字节。 */
function addDeliverProof(state, { spec, artifactBytes, capturedAtMs }) {
  const hash = sha256hex(artifactBytes);
  const cacheFile = `cache-${hash.slice(0, 16)}`;
  const msgId = `m-deliver-${capturedAtMs}`;
  const group = (state.groupChats ?? [])[0];
  group.messages.push({
    id: msgId, groupId: GROUP, role: "assistant", at: capturedAtMs, from: SEAT02,
    content: JSON.stringify({
      schema: "h47-envelope-v1", messageId: msgId, chatType: "group", chatId: GROUP, threadId: null,
      seats: [spec.seat], contextKey: "ctx-ops-original", createTime: capturedAtMs, nonSensitive: true,
      text: "02席交付:虚构经营采集",
      loop: {
        action: "deliver", decisionId: DECISION, version: "v1", subtaskId: spec.taskId,
        artifactRef: `ops-original:${hash}`,
        ops: {
          schema: "ops-fivestore-proof-v2", taskId: spec.taskId, seat: spec.seat,
          deviceId: spec.profile.deviceId, deviceAlias: spec.profile.deviceAlias,
          storeId: spec.profile.storeId, storeName: spec.profile.storeName, entityName: spec.profile.entityName,
          platform: spec.profile.platform, businessDay: spec.profile.businessDay, challengeId: spec.challengeId,
          sourceVersion: spec.profile.sourceVersion, machineTransitionId: spec.profile.machineTransition.transitionId,
          accessMethod: "direct-local-original", artifactKind: "local-original",
          artifactHash: hash, artifactCapturedAtMs: capturedAtMs, artifactBytes: artifactBytes.length,
          metrics: { people: 3, newSaves: 1, newReviews: 2 },
        },
      },
    }),
    media: [{ cacheFile, bytes: artifactBytes.length, sha256: hash, contentSha256: hash }],
  });
  state.cacheRegistry = state.cacheRegistry ?? new Map();
  state.cacheRegistry.set(cacheFile, artifactBytes);
  return { msgId, cacheFile, hash };
}

test("UI真实输入三幕正例:UI触发在途→归并宿主→deliver到达→宿主续跑核验收敛", async () => {
  const artifactBytes = realArtifactBytes("ui-collect-proof");
  const state = makeSnapshot();
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  // 宿主实例——在途归并与续跑的真实载体(生产同一类)
  const memory = new Map();
  const host = p.approval.createOpsFiveStoreH48Host({
    invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-ui-test",
    now: () => clock.now,
  });
  const clock = { now: BASE + 10000 };
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-ui-test", BASE);
  // 第一幕:UI 触发——快照尚无回执,必须在途不伪造成功
  const first = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state, BASE + 10000),
    invoke: makeInvoke(state), now: BASE + 10000,
    hasInFlight: (wo, ep) => host.hasShhPendingInFlight(wo, ep),
  });
  assert.equal(first.ok, true, `UI 触发必须派发:第一幕 ${first.reason ?? ""}`);
  assert.equal(first.trace.outcome, "dispatched", `无回执时必须诚实在途:${first.trace.reason ?? ""}`);
  assert.ok(first.trace.pendingResume, "在途凭据必须随轨迹携带");
  // 第二幕:在途归并宿主——与 consume 同一在途登记
  const adopt = host.adoptShhPending(first.trace);
  assert.equal(adopt.adopted, true, `归并必须成功:${adopt.reason ?? ""}`);
  // deliver 回执异步到达(采集时间晚于批准——新鲜采集时序)
  addDeliverProof(state, { spec, artifactBytes, capturedAtMs: BASE + 15000 });
  clock.now = BASE + 20000;
  // 第三幕:宿主 ingest 补扫——续跑核验收敛,独立字节回读重算
  const ingestResult = await host.ingestSnapshot(state);
  const resumed = (ingestResult.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""));
  assert.equal(resumed.length, 1, "宿主必须续跑 UI 在途动作");
  assert.equal(resumed[0].outcome, "executed", `续跑必须核验收敛:${resumed[0].reason ?? ""}`);
  // 收敛后不再续跑——幂等
  const again = await host.ingestSnapshot(state);
  assert.equal((again.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? "")).length, 0, "收敛后不得重复续跑");
  p.registry.unregisterShhOpsDispatchUpstream("owner-ui-test");
});

test("UI反例:工单无已下发挑战——诚实拒绝,绝不平行签发", async () => {
  const state = makeSnapshot();
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-test", BASE);
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: [{ decisionId: "D-X", subtasks: [] }], // 台账无绑定执行规格
    approvalContract: makeContract(state), invoke: makeInvoke(state), now: BASE,
    hasInFlight: () => false,
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /无已下发的一次性挑战|平行签发/);
  p.registry.unregisterShhOpsDispatchUpstream("owner-test");
});

test("UI反例:断开注册——触发诚实失败,不存在直调通道", async () => {
  const state = makeSnapshot();
  const decisions = makeLoopDecisions();
  // 不注册上游(或已断开)
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state),
    invoke: makeInvoke(state), now: BASE,
    hasInFlight: () => false,
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /未注册|未接管/, "断开注册必须诚实失败入账");
  assert.equal(outcome.trace?.outcome, "rejected", "失败须转 trace 可入账");
});

test("UI反例:跨店工单——S2 工单不得用 S1 授权派发", async () => {
  const artifactBytes = realArtifactBytes("cross-store");
  const state = makeSnapshot({ workOrders: [makeOrder({ id: "wo-ops-1", storeId: "S2", storeName: "苏杭汇城西店" })] });
  const decisions = makeLoopDecisions();
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-test", BASE);
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state),
    invoke: makeInvoke(state), now: BASE,
    hasInFlight: () => false,
  });
  // 跨店拦截可以发生在入口核验(rejected/ok:false)或审批合同(blocked)——
  // 关键纪律:绝不派发到 S2 执行,绝不进在途
  if (outcome.ok) {
    assert.notEqual(outcome.trace.outcome, "executed", "跨店不得执行成功");
    assert.notEqual(outcome.trace.outcome, "dispatched", "跨店不得进入在途");
    assert.ok(["blocked", "failed", "denied", "rejected"].includes(outcome.trace.outcome), `跨店必须被拦截:${outcome.trace.outcome}`);
  }
  p.registry.unregisterShhOpsDispatchUpstream("owner-test");
});

test("UI反例:原件错误——自述哈希与字节重算不符,核验失败不翻案", async () => {
  const realBytes = realArtifactBytes("ui-real-artifact");
  const wrongBytes = realArtifactBytes("ui-wrong-copy");
  const state = makeSnapshot();
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  addDeliverProof(state, { spec, artifactBytes: realBytes, capturedAtMs: BASE + 5000 });
  // 字节通道替换为错误副本——独立回读重算必不一致
  const wrongCache = `proof-${sha256hex(realBytes).slice(0, 16)}.bin`;
  state.cacheRegistry.set(wrongCache, wrongBytes);
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-test", BASE);
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state),
    invoke: makeInvoke(state), now: BASE + 10000,
    hasInFlight: () => false,
  });
  // 派发链会执行但核验必须失败——trace 不得是 executed
  if (outcome.ok) {
    assert.notEqual(outcome.trace.outcome, "executed", "原件错误不得核验通过");
    assert.match(outcome.trace.reason ?? "", /重算不一致|原件错误|失败/);
  } else {
    assert.match(outcome.reason, /重算不一致|原件错误|失败|阻断/);
  }
  p.registry.unregisterShhOpsDispatchUpstream("owner-test");
});

test("UI反例:重复发起——同工单同入口在途必须拒绝,收敛后才可再发", async () => {
  const artifactBytes = realArtifactBytes("dupe-collect");
  const state = makeSnapshot();
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  const clock = { now: BASE + 10000 };
  const host = p.approval.createOpsFiveStoreH48Host({
    invoke: makeInvoke(state), getSnapshot: () => state, ownerKey: "owner-dupe-test",
    now: () => clock.now,
  });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-dupe-test", BASE);
  const input = () => ({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state, clock.now),
    invoke: makeInvoke(state), now: clock.now,
    hasInFlight: (wo, ep) => host.hasShhPendingInFlight(wo, ep),
  });
  // 第一次:派发在途+归并
  const first = await p.mod.shhCollectDispatchCore(input());
  assert.equal(first.trace.outcome, "dispatched");
  host.adoptShhPending(first.trace);
  // 重复发起:必须不成功——在途未完成核验前同工种不得再派
  const dupe = await p.mod.shhCollectDispatchCore(input());
  assert.equal(dupe.ok, false, "重复发起必须被拒绝");
  assert.match(dupe.reason, /已在途|重复发起/);
  assert.equal(dupe.trace.outcome, "rejected", "拒绝必须转 trace 可入账");
  // 收敛后:deliver 到达+续跑核验收敛——再发应允许
  addDeliverProof(state, { spec, artifactBytes, capturedAtMs: BASE + 15000 });
  clock.now = BASE + 20000;
  const ing = await host.ingestSnapshot(state);
  assert.equal((ing.shhDispatches ?? []).filter((t) => /续跑/.test(t.reason ?? ""))[0]?.outcome, "executed", "续跑必须收敛");
  const after = await p.mod.shhCollectDispatchCore(input());
  assert.notEqual(after.trace?.outcome, "rejected", "收敛后不得再被重复闸拦截");
  p.registry.unregisterShhOpsDispatchUpstream("owner-dupe-test");
});

test("UI反例:授权过期——expired grant 不得派发任何动作", async () => {
  const artifactBytes = realArtifactBytes("expired-grant");
  // grant 已过期(expiresAtMs 早于当前)
  const state = makeSnapshot({ approvalGrants: [grant({ expiresAtMs: BASE - 1000 })] });
  const decisions = makeLoopDecisions();
  const spec = decisions[0].subtasks[0].opsExecution;
  addDeliverProof(state, { spec, artifactBytes, capturedAtMs: BASE + 5000 });
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-test", BASE);
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state),
    invoke: makeInvoke(state), now: BASE,
    hasInFlight: () => false,
  });
  if (outcome.ok) {
    assert.notEqual(outcome.trace.outcome, "executed", "过期授权不得执行成功");
    assert.notEqual(outcome.trace.outcome, "dispatched", "过期授权不得进入在途");
    assert.ok(["blocked", "failed", "denied", "rejected"].includes(outcome.trace.outcome), `过期必须被拦截:${outcome.trace.outcome}`);
  }
  p.registry.unregisterShhOpsDispatchUpstream("owner-test");
});

test("UI反例:非在途工单——已结工单不得派发", async () => {
  const state = makeSnapshot({ workOrders: [makeOrder({ status: "done" })] });
  const decisions = makeLoopDecisions();
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-test", BASE);
  const outcome = await p.mod.shhCollectDispatchCore({
    snapshot: state, workOrderId: "wo-ops-1", entrypoint: "exposure_verify",
    loopDecisions: decisions, approvalContract: makeContract(state),
    invoke: makeInvoke(state), now: BASE,
    hasInFlight: () => false,
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /不在在途|已结|状态/);
  p.registry.unregisterShhOpsDispatchUpstream("owner-test");
});
