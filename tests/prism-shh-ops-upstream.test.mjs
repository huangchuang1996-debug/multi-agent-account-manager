import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// A00-R4 审计终证:苏杭汇派发必须从已注册页面/调度宿主真实触发——
// 测试一律从上游入口(triggerShhDispatchFromRegisteredUpstream)进入,
// 断开注册必须失败,换主作废旧注册。不直调适配层冒充产品链路。
const entry = 'export * as registry from "./src/prism-shh-ops-registry";export * as host from "./src/prism-ops-fivestore-host";';
const bundleResult = await build({
  stdin: { contents: entry, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
});
const p = await import("data:text/javascript;base64," + Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const BASE = Date.parse("2026-12-23T10:00:00+08:00");
const DECISION = "D-SHH-UPSTREAM";
const ORDER_ID = "wo-upstream-1";
const GROUP = "oc_ops_original";
const SEAT02 = { providerId: "muse", uuid: "u-02" };
const OWNER = "owner-host-1";

function makeSnapshot() {
  return {
    platform: "macos", localDeviceId: "mac-main", localDeviceName: "Mac 主控", settings: {},
    accounts: [], cueDirectChats: [],
    workOrders: [{
      id: ORDER_ID, dedupeKey: "dedupe:upstream", title: "苏杭汇曝光核验", content: "c", sourceKind: "group",
      groupId: GROUP, account: SEAT02, status: "in_progress", workflowMode: "ops-fivestore", rootMsgId: "m-root",
      decisionId: DECISION, ruleVersion: "1", storeId: "S1", platform: "抖音来客", lastError: null,
      position: "ops-executor", createdAtMs: BASE - 500, updatedAtMs: BASE - 500, workEpoch: "m-root",
    }],
    approvalGrants: [{
      id: "grant-upstream-1", decisionId: DECISION, ruleVersion: "1", workOrderId: ORDER_ID, subtaskId: "", groupId: GROUP,
      seatId: "ops-executor", account: SEAT02, accountAlias: "02 · 按店经营", storeId: "S1", platform: "抖音来客",
      tools: ["desktop_ui_tree"], resources: ["entry-image-current-local-original", "current-store-local-original"], actions: ["read"],
      publishAllowed: false, externalSendAllowed: false, validFromMs: BASE - 1000, expiresAtMs: BASE + 3600000,
      maxActions: 30, usedActions: 0, status: "active", createdBy: "owner", createdAtMs: BASE - 1000, updatedAtMs: BASE - 1000,
      revokedAtMs: 0, revokeReason: "", handoffs: [], workEpoch: "m-root",
    }],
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
  };
}

function opsExecution() {
  return {
    schema: "ops-fivestore-execution-v1", taskId: "task-upstream-1", challengeId: "ch-upstream-1",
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

function upstreamInput(executor) {
  return {
    snapshot: makeSnapshot(),
    approvalContract: p.host.createOpsFiveStoreApproval({ getSnapshot: () => makeSnapshot(), now: () => BASE }),
    request: {
      workOrderId: ORDER_ID,
      entrypoint: "exposure_verify",
      actionId: "act-upstream-1",
      payloadFingerprint: "fp-upstream-1",
      analysisRef: "analysis-r4-upstream",
      opsExecution: opsExecution(),
      seat: "02",
      tool: "desktop_ui_tree",
      version: "v1",
      precondition: { status: "verified", facts: {} },
      executor,
      now: BASE,
    },
  };
}

// 测试顺序即注册生命周期:未注册→注册→全链→断开→换主
test("上游生命周期全链:未注册失败→注册触发闭环→断开失败→换主作废", async () => {
  const execCalls = [];
  const executor = async (intent) => {
    execCalls.push(intent);
    return { ok: true, effectFingerprint: intent.payloadFingerprint, detail: "隔离回执" };
  };

  // 1. 未注册:触发必须诚实失败——不得直调适配层冒充
  p.registry.unregisterShhOpsDispatchUpstream(OWNER);
  const before = await p.registry.triggerShhDispatchFromRegisteredUpstream(upstreamInput(executor));
  assert.equal(before.outcome, "rejected");
  assert.equal(before.reason, "no_registered_upstream", "未注册调度宿主——触发失败");
  assert.match(before.detail, /未注册/);
  assert.equal(execCalls.length, 0, "executor 零调用");

  // 2. 调度宿主注册(生产处理器)后:从上游入口触发全链闭环
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, OWNER, BASE);
  assert.equal(p.registry.shhOpsDispatchUpstreamRegistered(), true);
  const after = await p.registry.triggerShhDispatchFromRegisteredUpstream(upstreamInput(executor));
  assert.equal(after.outcome, "dispatched", `注册后应派发:${after.detail ?? ""}`);
  assert.equal(after.result.outcome, "dispatched");
  assert.equal(after.result.result.outcome, "executed", `真实合同放行:${after.result.result.reason ?? ""}`);
  assert.equal(execCalls.length, 1, "审批通过后执行恰好一次");
  assert.equal(after.result.result.loop.stage, "reviewed");
  assert.equal(after.result.result.loop.loop.review.forChain, "05采集→03复核→01汇报");

  // 3. 断开注册:触发再次失败——注销不是装饰
  p.registry.unregisterShhOpsDispatchUpstream(OWNER);
  assert.equal(p.registry.shhOpsDispatchUpstreamRegistered(), false);
  const disconnected = await p.registry.triggerShhDispatchFromRegisteredUpstream(upstreamInput(executor));
  assert.equal(disconnected.outcome, "rejected");
  assert.equal(disconnected.reason, "no_registered_upstream");
  assert.equal(execCalls.length, 1, "断开后零新增执行");

  // 4. 换主:旧主注册后,以旧 ownerKey 注销不影响新注册;
  //    宿主重建时先注销旧 key——旧处理器不得继续派发
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, OWNER, BASE + 1000);
  p.registry.unregisterShhOpsDispatchUpstream(OWNER); // 宿主销毁
  const stale = await p.registry.triggerShhDispatchFromRegisteredUpstream(upstreamInput(executor));
  assert.equal(stale.outcome, "rejected", "宿主销毁后旧注册不得继续派发");
  // 新宿主接管注册新 key——派发恢复
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, "owner-host-2", BASE + 2000);
  const resumed = await p.registry.triggerShhDispatchFromRegisteredUpstream(upstreamInput(executor));
  assert.equal(resumed.outcome, "dispatched");
  assert.equal(execCalls.length, 2, "新宿主接管后派发恢复");
  p.registry.unregisterShhOpsDispatchUpstream("owner-host-2");
});

test("上游入口拒绝下游营业拒绝的诚实上抛:投放经上游触发仍 deny", async () => {
  const execCalls = [];
  const executor = async () => {
    execCalls.push(1);
    return { ok: true };
  };
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler, OWNER, BASE);
  const input = upstreamInput(executor);
  input.request = { ...input.request, entrypoint: "ad_placement" };
  const res = await p.registry.triggerShhDispatchFromRegisteredUpstream(input);
  assert.equal(res.outcome, "dispatched", "上游入口接受触发——下游裁决不冒充上游失败");
  assert.equal(res.result.result.outcome, "denied", "真实合同 deny 原样上抛");
  assert.equal(execCalls.length, 0, "投放零执行");
  p.registry.unregisterShhOpsDispatchUpstream(OWNER);
});
