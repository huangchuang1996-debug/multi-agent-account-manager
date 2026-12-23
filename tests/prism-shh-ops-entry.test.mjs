import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// A00-R4 项2 终证:真实产品入口(调度层)→现有工单→真实 createOpsFiveStoreApproval
// →审批→执行适配→回读→复盘 全层调用证据。隔离纪律不变:执行器注入替换最外层
// 平台 I/O,无真实写入、无生产动作。
const entry = 'export * as entry from "./src/prism-shh-ops-entry";export * as host from "./src/prism-ops-fivestore-host";';
const bundleResult = await build({
  stdin: { contents: entry, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
});
const p = await import("data:text/javascript;base64," + Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const BASE = Date.parse("2026-12-23T10:00:00+08:00");
const DECISION = "D-SHH-ENTRY";
const ORDER_ID = "wo-entry-1";
const GROUP = "oc_ops_original";
const SEAT02 = { providerId: "muse", uuid: "u-02" };

function grant(over = {}) {
  return {
    id: "grant-entry-1", decisionId: DECISION, ruleVersion: "1", workOrderId: ORDER_ID, subtaskId: "", groupId: GROUP,
    seatId: "ops-executor", account: SEAT02, accountAlias: "02 · 按店经营", storeId: "S1", platform: "抖音来客",
    tools: ["desktop_ui_tree"], resources: ["entry-image-current-local-original", "payment-verify-local-original", "ad-placement-write", "current-store-local-original"],
    actions: ["read"],
    publishAllowed: false, externalSendAllowed: false, validFromMs: BASE - 1000, expiresAtMs: BASE + 3600000,
    maxActions: 30, usedActions: 0, status: "active", createdBy: "owner", createdAtMs: BASE - 1000, updatedAtMs: BASE - 1000,
    revokedAtMs: 0, revokeReason: "", handoffs: [], workEpoch: "m-root",
    ...over,
  };
}

function makeSnapshot(over = {}) {
  return {
    platform: "macos", localDeviceId: "mac-main", localDeviceName: "Mac 主控", settings: {},
    accounts: [], cueDirectChats: [],
    workOrders: [{
      id: ORDER_ID, dedupeKey: "dedupe:entry", title: "苏杭汇曝光核验", content: "c", sourceKind: "group",
      groupId: GROUP, account: SEAT02, status: "in_progress", workflowMode: "ops-fivestore", rootMsgId: "m-root",
      decisionId: DECISION, ruleVersion: "1", storeId: "S1", platform: "抖音来客", lastError: null,
      position: "ops-executor", createdAtMs: BASE - 500, updatedAtMs: BASE - 500, workEpoch: "m-root",
    }],
    approvalGrants: [grant()],
    decisions: [{
      id: DECISION, submittedBy: "owner", createdAtMs: BASE - 2000, groupId: GROUP, sourceId: null,
      brief: { title: "虚构苏杭汇经营读取", area: "苏杭汇", evidence: "", proposal: "", impact: "", question: "" },
      history: [{ result: "adopt", by: "owner", atMs: BASE - 1000, note: "" }],
    }],
    teamSeatDirectory: [{
      account: SEAT02, alias: "02 · 按店经营", available: true, positions: ["ops-executor"], memberNames: ["02席"],
      hostDeviceId: "win-dev-5", hostDeviceName: "五店机", updatedAtMs: BASE - 1000, hostOnline: true, lastSeenAgoMs: 1000,
    }],
    remoteHosts: [{ deviceId: "win-dev-5", deviceName: "五店机", platform: "windows", remoteControlEnabled: true, hostedAgentIds: [], lastSeenMs: BASE - 1000 }],
    groupChats: [],
    ...over,
  };
}

function opsExecution() {
  return {
    schema: "ops-fivestore-execution-v1", taskId: "task-entry-1", challengeId: "ch-entry-1",
    seat: "02", issuedAtMs: BASE - 100, expiresAtMs: BASE + 1800000,
    readOnlyTools: ["desktop_ui_tree"],
    profile: {
      schema: "ops-fivestore-profile-v2", storeId: "S1", storeName: "苏杭汇", entityName: "昆山首创奥特莱斯店",
      platform: "抖音来客", businessDay: "2026-12-23", deviceId: "Lenovo", deviceAlias: "Lenovo五店机",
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

function executorSpy() {
  const calls = [];
  return {
    calls,
    executor: async (intent) => {
      calls.push(intent);
      return { ok: true, effectFingerprint: intent.payloadFingerprint, detail: "隔离回执" };
    },
  };
}

function entryRequest(over = {}) {
  const { executor, calls } = executorSpy();
  return {
    _calls: calls,
    workOrderId: ORDER_ID,
    entrypoint: "exposure_verify",
    actionId: "act-entry-r4-1",
    payloadFingerprint: "fp-entry-1",
    analysisRef: "analysis-r4-entry",
    opsExecution: opsExecution(),
    seat: "02",
    tool: "desktop_ui_tree",
    version: "v1",
    precondition: { status: "verified", facts: { probe: "present" } },
    executor,
    now: BASE,
    ...over,
  };
}

test("正例·真实产品入口全链:工单事实→真实合同→执行→回读→05→03→01 复盘", async () => {
  const snapshot = makeSnapshot();
  const contract = p.host.createOpsFiveStoreApproval({ getSnapshot: () => snapshot, now: () => BASE });
  const req = entryRequest();
  const res = await p.entry.dispatchShhActionFromWorkOrder({ snapshot, approvalContract: contract, request: req });
  assert.equal(res.outcome, "dispatched", `调度入口应派发:${res.reason ?? ""}`);
  assert.equal(res.result.outcome, "executed", `真实合同应放行:${res.result.reason ?? ""}`);
  assert.equal(req._calls.length, 1, "审批通过后执行恰好一次");
  assert.equal(res.result.loop.stage, "reviewed");
  assert.equal(res.result.loop.loop.review.forChain, "05采集→03复核→01汇报");
  // 每层实际调用证据:审批请求携带真实形状
  assert.equal(res.result.approvalRequest.workOrderId, ORDER_ID, "审批请求绑定可信工单");
  assert.equal(res.result.approvalRequest.groupId, GROUP, "审批请求绑定原群");
  assert.ok(res.result.approvalRequest.opsExecution, "审批请求携带一次性挑战");
  assert.equal(res.result.approvalId, "grant-entry-1", "审批命中宿主既有窄授权");
});

test("反例·工单不存在:调度入口直接拒绝,不进入审批", async () => {
  const snapshot = makeSnapshot();
  const contract = p.host.createOpsFiveStoreApproval({ getSnapshot: () => snapshot, now: () => BASE });
  const req = entryRequest({ workOrderId: "wo-nonexistent" });
  const res = await p.entry.dispatchShhActionFromWorkOrder({ snapshot, approvalContract: contract, request: req });
  assert.equal(res.outcome, "rejected");
  assert.match(res.reason, /不存在/);
  assert.equal(req._calls.length, 0, "executor 零调用");
});

test("反例·旁聊工单:非原群工单不得派发苏杭汇动作", async () => {
  const snapshot = makeSnapshot();
  snapshot.workOrders[0].sourceKind = "direct";
  const contract = p.host.createOpsFiveStoreApproval({ getSnapshot: () => snapshot, now: () => BASE });
  const req = entryRequest();
  const res = await p.entry.dispatchShhActionFromWorkOrder({ snapshot, approvalContract: contract, request: req });
  assert.equal(res.outcome, "rejected");
  assert.match(res.reason, /原群/);
  assert.equal(req._calls.length, 0);
});

test("反例·已完结工单:不在在途状态即拒", async () => {
  const snapshot = makeSnapshot();
  snapshot.workOrders[0].status = "completed";
  const contract = p.host.createOpsFiveStoreApproval({ getSnapshot: () => snapshot, now: () => BASE });
  const req = entryRequest();
  const res = await p.entry.dispatchShhActionFromWorkOrder({ snapshot, approvalContract: contract, request: req });
  assert.equal(res.outcome, "rejected");
  assert.match(res.reason, /在途/);
  assert.equal(req._calls.length, 0);
});

test("反例·投放入口经真实产品入口:真实合同 deny,executor 零调用", async () => {
  const snapshot = makeSnapshot();
  const contract = p.host.createOpsFiveStoreApproval({ getSnapshot: () => snapshot, now: () => BASE });
  const req = entryRequest({ entrypoint: "ad_placement" });
  const res = await p.entry.dispatchShhActionFromWorkOrder({ snapshot, approvalContract: contract, request: req });
  assert.equal(res.outcome, "dispatched");
  assert.equal(res.result.outcome, "denied");
  assert.match(res.result.reason, /发布\/投放/);
  assert.equal(req._calls.length, 0, "投放拒绝后 executor 零调用——无真实写入");
});

test("正例·支付核销入口经工单全链闭环", async () => {
  const snapshot = makeSnapshot();
  const contract = p.host.createOpsFiveStoreApproval({ getSnapshot: () => snapshot, now: () => BASE });
  const req = entryRequest({ entrypoint: "payment_verify", actionId: "act-pay-1" });
  const res = await p.entry.dispatchShhActionFromWorkOrder({ snapshot, approvalContract: contract, request: req });
  assert.equal(res.result?.outcome, "executed");
  assert.equal(res.result.loop.loop.review.outcome, "completed");
  assert.equal(req._calls.length, 1);
});
