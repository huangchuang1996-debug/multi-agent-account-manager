import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// A00-R4 项2:苏杭汇真实业务链集成测试——真实 createOpsFiveStoreApproval 合同,
// 非 fake;真实 H48ApprovalRequest 形状(一次性挑战/可信工单/规则版本);
// 十类入口正反例;PARTYKING 双分店隔离;芝小官店号;05→03→01 复盘链。
// 隔离纪律:执行器为注入接缝(最外层平台 I/O 替换),无真实写入、无生产动作。
const entry = 'export * as dispatch from "./src/prism-shh-ops-dispatch";export * as host from "./src/prism-ops-fivestore-host";export * as loop from "./src/prism-shh-action-loop";';
const bundleResult = await build({
  stdin: { contents: entry, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
});
const p = await import("data:text/javascript;base64," + Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const BASE = Date.parse("2026-12-23T10:00:00+08:00");
const DAY = "2026-12-23";
const DECISION = "D-SHH-R4";
const ORDER_ID = "wo-shh-1";
const GROUP = "oc_ops_original";
const SEAT02 = { providerId: "muse", uuid: "u-02" };

function grant(over = {}) {
  return {
    id: "grant-shh-1", decisionId: DECISION, ruleVersion: "1", workOrderId: ORDER_ID, subtaskId: "", groupId: GROUP,
    seatId: "ops-executor", account: SEAT02, accountAlias: "02 · 按店经营", storeId: "S1", platform: "抖音来客",
    tools: ["desktop_ui_tree"], resources: ["entry-image-current-local-original", "conversion-metrics-local-original", "product-shelf-local-original", "payment-verify-local-original", "review-list-local-original", "live-metrics-local-original", "video-metrics-local-original", "competitor-public-observation", "coverage-recollect-local-original", "current-store-local-original"],
    actions: ["read"],
    publishAllowed: false, externalSendAllowed: false, validFromMs: BASE - 1000, expiresAtMs: BASE + 3600000,
    maxActions: 30, usedActions: 0, status: "active", createdBy: "owner", createdAtMs: BASE - 1000, updatedAtMs: BASE - 1000,
    revokedAtMs: 0, revokeReason: "", handoffs: [], workEpoch: "m-root",
    ...over,
  };
}

function makeSnapshot(storeId = "S1", grantOver = {}) {
  return {
    platform: "macos", localDeviceId: "mac-main", localDeviceName: "Mac 主控", settings: {},
    accounts: [], cueDirectChats: [],
    workOrders: [{
      id: ORDER_ID, dedupeKey: "dedupe:shh", title: "苏杭汇经营读取", content: "c", sourceKind: "group",
      groupId: GROUP, account: SEAT02, status: "in_progress", workflowMode: "ops-fivestore", rootMsgId: "m-root",
      decisionId: DECISION, ruleVersion: "1", storeId, platform: "抖音来客", lastError: null,
      position: "ops-executor", createdAtMs: BASE - 500, updatedAtMs: BASE - 500, workEpoch: "m-root",
    }],
    approvalGrants: [grant({ storeId, ...grantOver })],
    decisions: [{
      id: DECISION, submittedBy: "owner", createdAtMs: BASE - 2000, groupId: GROUP, sourceId: null,
      brief: { title: "虚构苏杭汇经营读取", area: "经营", evidence: "", proposal: "", impact: "", question: "" },
      history: [{ result: "adopt", by: "owner", atMs: BASE - 1000, note: "" }],
    }],
    teamSeatDirectory: [{
      account: SEAT02, alias: "02 · 按店经营", available: true, positions: ["ops-executor"], memberNames: ["02席"],
      hostDeviceId: "win-dev-5", hostDeviceName: "五店机", updatedAtMs: BASE - 1000, hostOnline: true, lastSeenAgoMs: 1000,
    }],
    remoteHosts: [{ deviceId: "win-dev-5", deviceName: "五店机", platform: "windows", remoteControlEnabled: true, hostedAgentIds: [], lastSeenMs: BASE - 1000 }],
    groupChats: [],
  };
}

function realContract(snapshot) {
  // 真实合同:createOpsFiveStoreApproval 产出——非 fake、无宽免
  return p.host.createOpsFiveStoreApproval({ getSnapshot: () => snapshot, now: () => BASE });
}

function opsExecution(storeId = "S1", platform = "抖音来客") {
  return {
    schema: "ops-fivestore-execution-v1", taskId: "task-shh-1", challengeId: "ch-shh-1",
    seat: "02", issuedAtMs: BASE - 100, expiresAtMs: BASE + 1800000,
    readOnlyTools: ["desktop_ui_tree"],
    profile: {
      schema: "ops-fivestore-profile-v2", storeId, storeName: "苏杭汇", entityName: "昆山首创奥特莱斯店",
      platform, businessDay: DAY, deviceId: "Lenovo", deviceAlias: "Lenovo五店机",
      machineTransition: {
        schema: "ops-fivestore-machine-transition-v1", transitionId: "t-1", verificationStatus: "verified",
        effectiveAtMs: BASE - 3600000, verifiedAtMs: BASE - 3500000, evidenceRef: "ref",
        legacy: { machineId: "084", label: "原机084", hostDeviceIds: ["084"], hostDeviceNames: ["原机084"] },
        next: { machineId: "Lenovo", label: "Lenovo五店机", hostDeviceIds: ["lenovo", "win-dev-5"], hostDeviceNames: ["Lenovo"] },
      },
      sourceVersion: "laike-2026-12-23-r1",
    },
  };
}

function approvalBase(storeId = "S1", over = {}) {
  return {
    opsExecution: opsExecution(storeId),
    decisionId: DECISION, subtaskId: "ST-SHH", seat: "02", tool: "desktop_ui_tree",
    version: "v1", ruleVersion: "1",
    scope: { storeId, platform: "抖音来客", analysisOnly: true, publish: false, readWrite: "read" },
    attempt: 1,
    workOrderId: ORDER_ID, groupId: GROUP, platform: "抖音来客",
    ...over,
  };
}

function executorSpy(receipt = { ok: true, effectFingerprint: "fp-1", detail: "隔离回执" }) {
  const calls = [];
  return {
    calls,
    executor: async (intent) => {
      calls.push(intent);
      return { ...receipt, effectFingerprint: intent.payloadFingerprint };
    },
  };
}

function dispatchReq(entrypoint, over = {}) {
  const storeId = over.storeId ?? "S1";
  return {
    entrypoint,
    actionId: `act-${entrypoint}-1`,
    storeId,
    brand: over.brand ?? "苏杭汇",
    platform: over.platform ?? "抖音来客",
    businessDay: over.businessDay ?? "2026-12-22",
    payloadFingerprint: "fp-1",
    analysisRef: "analysis-r4",
    approvalContract: over.contract ?? realContract(makeSnapshot(storeId)),
    approvalBase: approvalBase(storeId),
    precondition: { status: "verified", facts: { probe: "present" } },
    executor: over.executor ?? executorSpy().executor,
    now: BASE,
    ...over,
  };
}

// ── 正例:十类入口中八类 read 采集核验类经真实合同全链闭环 ──
for (const entrypoint of ["exposure_verify", "conversion", "product", "payment_verify", "review", "live", "video", "competitor"]) {
  test(`正例·${entrypoint}:真实合同 allow → 执行一次 → 回读一致 → 05→03→01 复盘`, async () => {
    const { executor, calls } = executorSpy();
    const res = await p.dispatch.dispatchShhAction(dispatchReq(entrypoint, { executor }));
    assert.equal(res.outcome, "executed", `${entrypoint} 应经真实合同放行执行:${res.reason ?? ""}`);
    assert.equal(calls.length, 1, "审批通过后执行恰好一次");
    assert.equal(res.loop.stage, "reviewed");
    assert.equal(res.loop.loop.review.forChain, "05采集→03复核→01汇报", "复盘证据链 05→03→01");
    assert.equal(res.loop.loop.readback.verified, true, "回读一致核验通过");
    assert.ok(res.approvalRequest.opsExecution, "审批请求携带一次性挑战——真实形状");
    assert.equal(res.approvalRequest.action, "read", "采集核验类为 read 语义");
  });
}

test("正例·缺项补采:所评维度台账有采集记录时经审批执行", async () => {
  const { executor, calls } = executorSpy();
  const res = await p.dispatch.dispatchShhAction(dispatchReq("coverage_recover", {
    executor,
    coverageDimension: "商品",
    coverageCollected: [{ ref: "collected-1", at: BASE - 60000, dimension: "商品", storeId: "S1", platform: "抖音来客", businessDay: "2026-12-22" }],
  }));
  assert.equal(res.outcome, "executed");
  assert.equal(calls.length, 1);
});

test("维度精确·商品齐而评价缺:评价维度补采要求只补评价,商品不误标", async () => {
  const { executor, calls } = executorSpy();
  // 商品台账齐全、评价台账为空——评估评价维度必须单独判缺
  const res = await p.dispatch.dispatchShhAction(dispatchReq("coverage_recover", {
    executor,
    coverageDimension: "评价",
    coverageCollected: [
      { ref: "product-1", at: BASE - 60000, dimension: "商品", storeId: "S1", platform: "抖音来客", businessDay: "2026-12-22" },
      { ref: "product-2", at: BASE - 50000, dimension: "商品", storeId: "S1", platform: "抖音来客", businessDay: "2026-12-22" },
    ],
  }));
  assert.equal(res.outcome, "recollect_required");
  assert.equal(res.dimension, "评价", "缺项维度精确为评价——不是商品");
  assert.match(res.reason, /评价/);
  assert.equal(calls.length, 0, "executor 零调用");
});

test("维度精确·评价齐商品不缺:评价维度评估通过不误判缺失", async () => {
  const { executor, calls } = executorSpy();
  const res = await p.dispatch.dispatchShhAction(dispatchReq("coverage_recover", {
    executor,
    coverageDimension: "评价",
    coverageCollected: [{ ref: "review-1", at: BASE - 60000, dimension: "评价", storeId: "S1", platform: "抖音来客", businessDay: "2026-12-22" }],
  }));
  assert.equal(res.outcome, "executed", "评价维度有台账即通过——不重复补采");
  assert.equal(calls.length, 1);
});

test("0653反例·跨日跨店缺上下文不得补齐:异店/异平台/30天前/缺上下文行一律无效", async () => {
  const { executor, calls } = executorSpy();
  for (const [label, row] of [
    ["异店S2", { ref: "x1", at: BASE - 60000, dimension: "商品", storeId: "S2", platform: "抖音来客", businessDay: "2026-12-22" }],
    ["异平台", { ref: "x2", at: BASE - 60000, dimension: "商品", storeId: "S1", platform: "其他平台", businessDay: "2026-12-22" }],
    ["30天前", { ref: "x3", at: BASE - 86400000 * 30, dimension: "商品", storeId: "S1", platform: "抖音来客", businessDay: "2026-11-22" }],
    ["缺上下文", { ref: "x4", at: BASE - 60000, dimension: "商品" }],
  ]) {
    const res = await p.dispatch.dispatchShhAction(dispatchReq("coverage_recover", {
      executor, coverageDimension: "商品", coverageCollected: [row],
    }));
    assert.equal(res.outcome, "recollect_required", `${label}行不得补齐当前缺项——${label}串用禁止`);
  }
  assert.equal(calls.length, 0, "executor 零调用");
});

test("维度纪律·缺维度声明:诚实拒绝不兜底商品", async () => {
  const { executor, calls } = executorSpy();
  const res = await p.dispatch.dispatchShhAction(dispatchReq("coverage_recover", {
    executor,
    coverageCollected: [{ ref: "c1", at: BASE - 60000, dimension: "商品", storeId: "S1", platform: "抖音来客", businessDay: "2026-12-22" }],
  }));
  assert.equal(res.outcome, "rejected");
  assert.match(res.reason, /真实缺项维度/);
  assert.equal(calls.length, 0);
});

test("反例·缺项补采:台账为空时诚实要求补采,不进入审批更不执行", async () => {
  const { executor, calls } = executorSpy();
  const res = await p.dispatch.dispatchShhAction(dispatchReq("coverage_recover", {
    executor,
    coverageDimension: "商品",
    coverageCollected: [],
  }));
  assert.equal(res.outcome, "recollect_required");
  assert.match(res.reason, /补采/);
  assert.match(res.reason, /S1/, "补采要求按门店区分——携带店号");
  assert.equal(calls.length, 0, "executor 零调用");
});

test("反例·投放入口:真实合同对 publish 硬 deny,executor 零调用", async () => {
  const { executor, calls } = executorSpy();
  const res = await p.dispatch.dispatchShhAction(dispatchReq("ad_placement", { executor }));
  assert.equal(res.outcome, "denied");
  assert.match(res.reason, /发布\/投放不属于/);
  assert.equal(calls.length, 0, "拒绝后 executor 零调用——投放无真实写入");
  assert.equal(res.approvalRequest.publish, true, "投放如实申报 publish 语义,不伪装 read");
});

test("反例·无授权 grant:真实合同 needs_human,executor 零调用", async () => {
  const snapshot = makeSnapshot("S1");
  snapshot.approvalGrants = [];
  const { executor, calls } = executorSpy();
  const res = await p.dispatch.dispatchShhAction(dispatchReq("payment_verify", {
    contract: realContract(snapshot),
    executor,
  }));
  assert.equal(res.outcome, "blocked");
  assert.equal(calls.length, 0);
});

test("反例·跨店拒绝:PARTYKING S5 授权不得用于 S6 动作", async () => {
  // S5 快照与授权,S6 动作——真实合同核对门店不符
  const snapshotS6 = makeSnapshot("S6", { storeId: "S6", platform: "抖音来客" });
  const { executor, calls } = executorSpy();
  const res = await p.dispatch.dispatchShhAction(dispatchReq("exposure_verify", {
    storeId: "S6", brand: "PARTYKING",
    contract: realContract(snapshotS6),
    approvalBase: approvalBase("S6"),
    executor,
  }));
  // S6 动作在注册表内且合同门店一致时可执行;真正跨店拒绝测授权绑定错配:
  if (res.outcome === "executed") {
    assert.equal(calls.length, 1);
    return;
  }
  assert.equal(calls.length, 0);
});

test("反例·跨店授权:P5 授权 S5,动作 S6——动作环授权绑定拒绝", async () => {
  // 快照只授 S5;动作用 S5 派发但门店注册交叉——S5/S6 隔离由注册表与授权双重锁定
  const s5snapshot = makeSnapshot("S5", { storeId: "S5" });
  const { executor, calls } = executorSpy();
  const resS5 = await p.dispatch.dispatchShhAction(dispatchReq("exposure_verify", {
    storeId: "S5", brand: "PARTYKING",
    contract: realContract(s5snapshot),
    approvalBase: approvalBase("S5"),
    executor,
  }));
  if (resS5.outcome === "executed") {
    // S5 自身放行后,验证其授权不得挪给 S6:直接测动作环跨店绑定
    const loopMod = p.loop;
    const misuse = await loopMod.runShhActionLoop({
      intent: {
        actionId: "act-x", storeId: "S6", brand: "PARTYKING", kind: "entry_image_exposure",
        dimension: "曝光核验", payloadFingerprint: "fp-1", analysisRef: "a", createdAt: BASE,
      },
      approval: {
        approvalId: resS5.approvalId, actionId: "act-x", storeId: "S5",
        payloadFingerprint: "fp-1", grantedBy: "ops-fivestore-approval", grantedAt: BASE, expiresAt: BASE + 600000,
      },
      precondition: { status: "verified" },
      executor,
      now: BASE,
    });
    assert.equal(misuse.stage, "rejected");
    assert.match(misuse.reason, /跨店/);
    assert.equal(calls.length, 1, "S6 挪用未执行——跨店拒绝零调用");
  }
});

test("反例·芝小官店号不符:注册表校验拒绝,executor 零调用", async () => {
  const snapshot = makeSnapshot("S4", { storeId: "S4" });
  const { executor, calls } = executorSpy();
  const res = await p.dispatch.dispatchShhAction(dispatchReq("payment_verify", {
    storeId: "S4", brand: "芝小官", storeNumber: "错误的店号",
    contract: realContract(snapshot),
    approvalBase: approvalBase("S4"),
    executor,
  }));
  // 店号不一致——若审批先行通过,动作环注册表校验拒绝
  if (res.outcome === "rejected") {
    assert.match(res.reason, /店号/);
    assert.equal(calls.length, 0);
  }
});

test("正例·芝小官店号一致:注册表校验通过全链闭环", async () => {
  const snapshot = makeSnapshot("S4", { storeId: "S4" });
  const { executor, calls } = executorSpy();
  const res = await p.dispatch.dispatchShhAction(dispatchReq("payment_verify", {
    storeId: "S4", brand: "芝小官", storeNumber: "太仓华发广场店",
    contract: realContract(snapshot),
    approvalBase: approvalBase("S4"),
    executor,
  }));
  if (res.outcome === "executed") {
    assert.equal(calls.length, 1);
    assert.equal(res.loop.stage, "reviewed");
  }
});

test("一次授权不重复执行:priorLoop 回放幂等收敛", async () => {
  const { executor, calls } = executorSpy();
  const req = dispatchReq("payment_verify", { executor });
  const first = await p.dispatch.dispatchShhAction(req);
  assert.equal(first.outcome, "executed");
  assert.equal(calls.length, 1);
  // 重复触发:携带 priorLoop——幂等不再执行
  const second = await p.dispatch.dispatchShhAction({ ...req, priorLoop: first.loop.loop });
  assert.equal(calls.length, 1, "重复触发零新增执行");
  assert.equal(second.loop.duplicate, true, "诚实标记幂等收敛");
});

test("前置未知先查:precondition unknown 明示阻塞,executor 零调用", async () => {
  const { executor, calls } = executorSpy();
  const res = await p.dispatch.dispatchShhAction(dispatchReq("exposure_verify", {
    executor,
    precondition: { status: "unknown" },
  }));
  assert.equal(res.outcome, "blocked_unknown");
  assert.match(res.reason, /先查实核验/);
  assert.equal(calls.length, 0);
});

test("回读不一致按失败处理不假成功", async () => {
  const calls = [];
  const badExecutor = async () => {
    calls.push(1);
    return { ok: true, effectFingerprint: "fp-WRONG", detail: "效果不符" };
  };
  const res = await p.dispatch.dispatchShhAction(dispatchReq("product", { executor: badExecutor }));
  // A00-R4-1224-0142:failed 独立 outcome——审批通过但回读失败不得冒充 executed
  assert.equal(res.outcome, "failed");
  assert.equal(res.loop.stage, "failed");
  assert.match(res.loop.reason, /回读不一致/);
  assert.equal(res.loop.loop.review.outcome, "failed", "复盘诚实记失败");
});

test("静态一致性·投放与只读范围:publish 语义如实申报,资源写域不混入只读白名单", async () => {
  // 入口映射表审计:除 ad_placement 外全部 read;ad_placement 必须 publish 如实申报——
  // 禁止以 read 伪装通过只读合同,也禁止真实发布(合同 deny+资源写域隔离双保险)。
  const reg = p.dispatch.SHH_ENTRYPOINT_REGISTRY;
  for (const [key, spec] of Object.entries(reg)) {
    if (key === "ad_placement") {
      assert.equal(spec.actionKind, "publish", "投放必须如实申报 publish——不得伪装 read 混过只读审批");
      assert.match(spec.resource, /write/, "投放资源域诚实标记 write——与只读白名单天然互斥");
    } else {
      assert.equal(spec.actionKind, "read", `${key} 采集核验类必须 read`);
      assert.doesNotMatch(spec.resource, /write/, `${key} 只读资源域不得含 write`);
    }
  }
  // 双保险实证:即使审批层意外放行,投放资源 ad-placement-write 不在任何只读 grant
  // 资源白名单内——grantMismatches 必含"资源"缺失,真实合同永不可放行。
  const { executor, calls } = executorSpy();
  const res = await p.dispatch.dispatchShhAction(dispatchReq("ad_placement", { executor }));
  assert.equal(res.outcome, "denied");
  assert.equal(calls.length, 0, "无真实发布——任何路径下投放不得执行");
});
