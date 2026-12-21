import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({
  stdin: {
    contents: 'export * from "./src/prism-approval";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const approval = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

test("写入无回执在审批中心显示结果不明待核，且不宣称送达或可重交", () => {
  const now = Date.now();
  const state = {
    settings: { teamModeEnabled: false },
    accounts: [],
    groupChats: [],
    workOrders: [],
    decisions: [],
    approvalGrants: [{
      id: "grant-ui-unknown",
      decisionId: "decision-ui-unknown",
      ruleVersion: "3.1",
      workOrderId: "work-ui-unknown",
      seatId: "seat-02",
      account: null,
      accountAlias: "02 评价执行",
      storeId: "suhanghui",
      platform: "douyin",
      tools: ["review_reply"],
      resources: ["review:douyin:suhanghui"],
      actions: ["external_write"],
      publishAllowed: false,
      externalSendAllowed: true,
      validFromMs: now - 60_000,
      expiresAtMs: now + 3_600_000,
      maxActions: 1,
      usedActions: 1,
      status: "active",
      createdBy: "team:owner",
      createdAtMs: now - 60_000,
      updatedAtMs: now,
    }],
    approvalActions: [{
      actionKey: "action-ui-unknown",
      approvalId: "approval-ui-unknown",
      requestDedupeId: "dedupe-ui-unknown",
      grantId: "grant-ui-unknown",
      decisionId: "decision-ui-unknown",
      ruleVersion: "3.1",
      workOrderId: "work-ui-unknown",
      subtaskId: "",
      seatId: "seat-02",
      account: null,
      accountAlias: "02 评价执行",
      storeId: "suhanghui",
      platform: "douyin",
      tool: "review_reply",
      action: "external_write",
      resource: "review:douyin:suhanghui",
      decision: "allow_once",
      status: "result_unknown",
      firstSeenMs: now - 1_000,
      lastSeenMs: now - 1_000,
      deviceId: "store-machine-02",
      protocolStatus: 0,
      unknownRechecks: 1,
      resultNote: "平台结果未知：提交后页面超时",
    }],
    approvalEvents: [],
  };
  const html = approval.approvalCenter(state);
  assert.match(html, /结果不明，需人工回查/);
  assert.match(html, /平台结果未知：提交后页面超时/);
  assert.match(html, /回执 未回/);
  assert.doesNotMatch(html, /已送达|可重新提交|二次提交/);
});
