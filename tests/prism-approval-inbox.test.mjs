import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {readFileSync} from "node:fs";

const NOW = Date.parse("2026-12-21T02:00:00+08:00");
let mod = null;
let loadError = null;
try {
  const injectedDataUrl = process.env.PRISM_APPROVAL_INBOX_DATA_URL;
  if (injectedDataUrl) {
    // 夜班约束下不写本地工程：验证脚本可把内存转译产物以 data URL 注入；
    // 正常仓库运行时省略该变量，仍直接从 tests 相对路径加载真实源码。
    mod = await import(injectedDataUrl);
  } else {
    const result = await build({
      stdin: {
        contents: 'export * from "./src/prism-approval-inbox";',
        resolveDir: process.cwd(),
      },
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
    });
    mod = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));
  }
} catch (error) {
  loadError = error;
}
function api() {
  assert.equal(loadError, null, `应存在可离线加载的统一审批待办模块：${loadError?.message ?? ""}`);
  assert.ok(mod, "统一审批待办模块应已加载");
  return mod;
}

function approvalEvent(over = {}) {
  return {
    id: "ev-manual-1",
    atMs: NOW - 1000,
    kind: "manual_required",
    grantId: "grant-1",
    decisionId: "dec-1",
    ruleVersion: "v1",
    workOrderId: "wo-1",
    approvalId: "appr-1",
    actionKey: "key-1",
    actor: "owner",
    deviceId: "dev-a",
    outcome: "held",
    reason: "该动作需要本人确认",
    supplementDelta: [],
    targetAlias: "虚构店",
    tool: "muse-write",
    action: "internal_write",
    storeId: "store-fiction",
    ...over,
  };
}
function approvalGrant(over = {}) {
  return {
    id: "grant-1",
    decisionId: "dec-1",
    ruleVersion: "v1",
    workOrderId: "wo-1",
    subtaskId: "",
    groupId: "g-1",
    seatId: "02",
    account: null,
    accountAlias: "虚构账号",
    storeId: "store-fiction",
    platform: "douyin",
    tools: ["muse-write"],
    resources: ["虚构资源"],
    actions: ["internal_write"],
    publishAllowed: false,
    externalSendAllowed: false,
    validFromMs: NOW - 7200000,
    expiresAtMs: NOW + 3600000,
    maxActions: 3,
    usedActions: 0,
    status: "active",
    createdBy: "owner",
    createdAtMs: NOW - 7200000,
    updatedAtMs: NOW - 1000,
    revokedAtMs: 0,
    revokeReason: "",
    handoffs: [],
    ...over,
  };
}
function approvalAction(over = {}) {
  return {
    actionKey: "key-1",
    approvalId: "appr-1",
    requestDedupeId: "appr-1",
    grantId: "grant-1",
    decisionId: "dec-1",
    ruleVersion: "v1",
    workOrderId: "wo-1",
    subtaskId: "",
    seatId: "02",
    account: null,
    accountAlias: "虚构账号",
    storeId: "store-fiction",
    platform: "douyin",
    tool: "muse-write",
    action: "internal_write",
    resource: "虚构资源",
    decision: "allow_once",
    status: "reserved",
    firstSeenMs: NOW - 900,
    lastSeenMs: NOW - 100,
    deviceId: "dev-a",
    protocolStatus: 200,
    resultNote: "",
    ...over,
  };
}
function snapshot({events = [], grants = [], actions = []} = {}) {
  return {
    workOrders: [{
      id: "wo-1",
      dedupeKey: "wo-1",
      title: "虚构工单：核对商品事实",
      content: "虚构内容",
      sourceKind: "group",
      groupId: "g-1",
      account: null,
      status: "in_progress",
      workflowMode: "decision",
      rootMsgId: null,
      decisionId: "dec-1",
      ruleVersion: "v1",
      storeId: "store-fiction",
      platform: "douyin",
      lastError: null,
      createdAtMs: NOW - 7200000,
      updatedAtMs: NOW - 1000,
    }],
    approvalEvents: events,
    approvalGrants: grants,
    approvalActions: actions,
  };
}
function rowCount(html) {
  return (html.match(/data-approval-inbox=/g) ?? []).length;
}

function optionalSource(injected, url) {
  if (injected) return injected;
  try {
    return readFileSync(url, "utf8");
  } catch {
    return "";
  }
}

test("正例：后台审批进入统一待办，不依赖成员或群页面上下文", () => {
  const {approvalInboxItems, approvalInboxTodoCount, approvalInboxTodoRows, visibleApprovalInboxItems} = api();
  const s = snapshot({events: [approvalEvent()]});
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, "pending");
  assert.equal(items[0].actionable, true);
  assert.match(items[0].title, /虚构工单：核对商品事实/);
  assert.equal(visibleApprovalInboxItems(items, NOW).length, 1);
  assert.equal(approvalInboxTodoCount(s, NOW), 1);
  const rows = approvalInboxTodoRows(s, NOW);
  assert.equal(rowCount(rows), 1);
  assert.match(rows, /需本人审批/);
  assert.match(rows, /虚构工单：核对商品事实/);
  assert.match(rows, /data-desktop-tab="prism-tasks"/);
});

test("重复事件只出一张卡，跨授权重建仍按同一审批合并", () => {
  const {approvalInboxItems, approvalInboxTodoRows} = api();
  const first = approvalEvent({
    id: "ev-unattributed",
    kind: "manual_required",
    grantId: "",
    actionKey: "unattributed-key",
    atMs: NOW - 4000,
  });
  const second = approvalEvent({
    id: "ev-grant-a",
    kind: "supplement_required",
    grantId: "grant-a",
    actionKey: "key-a",
    atMs: NOW - 3000,
    supplementDelta: ["时间窗"],
  });
  const duplicateSecond = {...second};
  const renewed = approvalEvent({
    id: "ev-grant-b",
    kind: "supplement_required",
    grantId: "grant-b",
    actionKey: "key-b",
    atMs: NOW - 2000,
    supplementDelta: ["时间窗"],
  });
  const s = snapshot({events: [first, second, duplicateSecond, renewed]});
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 1, "同一 approvalId 的重复/换授权事件不得拆成多张卡");
  assert.equal(items[0].occurrences, 4);
  assert.deepEqual([...items[0].eventIds].sort(), ["ev-grant-a", "ev-grant-b", "ev-unattributed"].sort());
  assert.equal(items[0].status, "supplement");
  assert.equal(rowCount(approvalInboxTodoRows(s, NOW)), 1);
});

test("同一 actionKey 的跨设备重复 approvalId 也只出一张卡", () => {
  const {approvalInboxItems, approvalInboxTodoRows} = api();
  const firstDevice = approvalEvent({
    id: "ev-device-a-held",
    approvalId: "appr-device-a",
    actionKey: "same-business-action-key",
    atMs: NOW - 3000,
  });
  const secondDevice = approvalEvent({
    id: "ev-device-b-duplicate",
    approvalId: "appr-device-b",
    actionKey: "same-business-action-key",
    kind: "duplicate_held",
    outcome: "held",
    reason: "同一业务请求已有审批动作，先回查平台结果，不重复送出",
    deviceId: "dev-b",
    atMs: NOW - 1000,
  });
  const s = snapshot({events: [firstDevice, secondDevice]});
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 1, "actionKey 已证明同一业务审批时，不同设备弹窗 id 不得拆卡");
  assert.equal(items[0].occurrences, 2);
  assert.equal(items[0].status, "pending", "重复弹窗被拦截不能抹掉原始人工审批的待处理状态");
  assert.equal(items[0].actionable, true);
  assert.equal(rowCount(approvalInboxTodoRows(s, NOW)), 1);
});

test("仅有重复拦截事件时标为重复已拦截，不产生第二张卡", () => {
  const {approvalInboxItems, approvalInboxTodoRows} = api();
  const s = snapshot({events: [approvalEvent({
    id: "ev-duplicate-only",
    kind: "duplicate_held",
    outcome: "held",
    reason: "同一业务请求已有审批动作，先回查平台结果，不重复送出",
  })]});
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, "duplicate");
  assert.equal(items[0].actionable, false);
  assert.equal(rowCount(approvalInboxTodoRows(s, NOW)), 1);
});

test("同一 approvalId 从缺工单上下文回填到正式工单，也只出一张卡", () => {
  const {approvalInboxItems, approvalInboxTodoRows} = api();
  const unattributed = approvalEvent({
    id: "ev-no-work-order",
    workOrderId: "",
    actionKey: "unattributed-key",
    grantId: "",
    atMs: NOW - 3000,
  });
  const attributed = approvalEvent({
    id: "ev-with-work-order",
    workOrderId: "wo-1",
    actionKey: "grant-specific-key",
    grantId: "grant-1",
    kind: "supplement_required",
    supplementDelta: ["时间窗"],
    atMs: NOW - 1000,
  });
  const s = snapshot({events: [unattributed, attributed]});
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 1, "approvalId 是平台请求的稳定身份，上下文补全不得拆卡");
  assert.equal(items[0].workOrderId, "wo-1");
  assert.equal(items[0].status, "supplement");
  assert.equal(rowCount(approvalInboxTodoRows(s, NOW)), 1);
});

test("跨授权重建时最新事件的新授权优先于旧动作回执授权", () => {
  const {approvalInboxItems} = api();
  const s = snapshot({
    events: [
      approvalEvent({
        id: "ev-old-grant-manual",
        grantId: "grant-old",
        actionKey: "key-old",
        atMs: NOW - 3000,
      }),
      approvalEvent({
        id: "ev-new-grant-supplement",
        kind: "supplement_required",
        grantId: "grant-new",
        actionKey: "key-new",
        supplementDelta: ["时间窗"],
        atMs: NOW - 1000,
      }),
    ],
    grants: [
      approvalGrant({id: "grant-old", status: "revoked", revokedAtMs: NOW - 2500, updatedAtMs: NOW - 2500, revokeReason: "旧授权已撤回"}),
      approvalGrant({id: "grant-new", status: "active", updatedAtMs: NOW - 900}),
    ],
    actions: [approvalAction({
      actionKey: "key-old",
      grantId: "grant-old",
      status: "failed",
      resultNote: "旧提交失败",
      firstSeenMs: NOW - 2400,
      lastSeenMs: NOW - 2000,
    })],
  });
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, "supplement", "最新事件已指向新授权时，旧授权撤回不得误回填当前请求");
  assert.equal(items[0].grantId, "grant-new");
  assert.equal(items[0].actionable, true);
});

test("拒绝回填同一张卡，不新增第二张卡", () => {
  const {approvalInboxItems, approvalInboxTodoRows} = api();
  const s = snapshot({events: [
    approvalEvent({id: "ev-pending", atMs: NOW - 2000}),
    approvalEvent({
      id: "ev-reject",
      kind: "scope_rejected",
      atMs: NOW,
      outcome: "rejected",
      reason: "超出主理人拍板范围，已拒绝",
    }),
  ]});
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, "rejected");
  assert.equal(items[0].actionable, false);
  assert.match(items[0].body, /已拒绝/);
  const rows = approvalInboxTodoRows(s, NOW);
  assert.equal(rowCount(rows), 1);
  assert.match(rows, /已拒绝/);
});

test("过期回填：有效窗结束后原审批卡标为已过期", () => {
  const {approvalInboxItems, approvalInboxTodoRows} = api();
  const s = snapshot({
    events: [approvalEvent({id: "ev-before-expiry", atMs: NOW - 3600000})],
    grants: [approvalGrant({expiresAtMs: NOW - 1, updatedAtMs: NOW - 1})],
  });
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, "expired");
  assert.equal(items[0].actionable, false);
  assert.match(items[0].body, /过期|到期/);
  assert.match(approvalInboxTodoRows(s, NOW), /已过期/);
});

test("撤回回填：撤销生命周期事件只回填原卡，不产生第二张卡", () => {
  const {approvalInboxItems, approvalInboxTodoRows} = api();
  const revokeEvent = approvalEvent({
    id: "ev-grant-revoked",
    kind: "grant_revoked",
    approvalId: "",
    actionKey: "",
    atMs: NOW,
    reason: "主理人撤回剩余授权",
  });
  const s = snapshot({
    events: [approvalEvent({id: "ev-before-revoke", atMs: NOW - 2000}), revokeEvent],
    grants: [approvalGrant({
      status: "revoked",
      revokedAtMs: NOW,
      updatedAtMs: NOW,
      revokeReason: "主理人撤回剩余授权",
    })],
  });
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, "withdrawn");
  assert.equal(items[0].actionable, false);
  assert.match(items[0].body, /撤回剩余授权/);
  const rows = approvalInboxTodoRows(s, NOW);
  assert.equal(rowCount(rows), 1);
  assert.match(rows, /已撤回/);
});

test("结果不明和提交失败仍留在统一待办，提示人工核查", () => {
  const {approvalInboxItems} = api();
  const unknown = approvalInboxItems(snapshot({events: [approvalEvent({
    id: "ev-unknown",
    kind: "decision_result_unknown",
    outcome: "ResultUnknown",
    reason: "平台回执丢失，结果不明",
  })]}), NOW);
  assert.equal(unknown[0].status, "unknown");
  assert.equal(unknown[0].actionable, true);
  const failed = approvalInboxItems(snapshot({events: [approvalEvent({
    id: "ev-failed",
    kind: "decision_failed",
    outcome: "Failed",
    reason: "审批提交失败",
  })]}), NOW);
  assert.equal(failed[0].status, "failed");
  assert.equal(failed[0].actionable, true);
});

test("同一 approvalId 的跨上下文动作回执也回填原卡", () => {
  const {approvalInboxItems} = api();
  const s = snapshot({
    events: [approvalEvent({
      id: "ev-unattributed-before-receipt",
      workOrderId: "",
      actionKey: "unattributed-key",
      grantId: "",
      atMs: NOW - 2000,
    })],
    actions: [approvalAction({
      actionKey: "grant-specific-key",
      approvalId: "appr-1",
      workOrderId: "wo-1",
      status: "decision_sent",
      resultNote: "单次许可已送出",
      lastSeenMs: NOW,
    })],
  });
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, "sent", "approvalId 已证明同一请求时，回执不得因工单上下文补全而失联");
  assert.equal(items[0].actionable, false);
});

test("反例：不同审批请求不得过度合并，纯生命周期事件不凭空出卡", () => {
  const {approvalInboxItems, approvalInboxTodoCount, approvalInboxTodoRows} = api();
  const first = approvalEvent({
    id: "ev-distinct-a",
    approvalId: "appr-distinct-a",
    actionKey: "key-distinct-a",
  });
  const second = approvalEvent({
    id: "ev-distinct-b",
    approvalId: "appr-distinct-b",
    actionKey: "key-distinct-b",
    atMs: NOW - 500,
  });
  const lifecycleOnly = approvalEvent({
    id: "ev-lifecycle-only",
    kind: "grant_revoked",
    approvalId: "",
    actionKey: "",
    atMs: NOW,
  });
  const s = snapshot({events: [first, second, lifecycleOnly]});
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 2, "不同 approvalId/actionKey 的业务审批不得被归约误合并");
  assert.equal(approvalInboxTodoCount(s, NOW), 2);
  assert.equal(rowCount(approvalInboxTodoRows(s, NOW)), 2);
});

test("反例：例行创建授权和自动单次放行本身不制造统一待办", () => {
  const {approvalInboxItems, approvalInboxTodoCount, approvalInboxTodoRows} = api();
  const s = snapshot({events: [
    approvalEvent({id: "ev-created", kind: "grant_created", approvalId: "", actionKey: ""}),
    approvalEvent({id: "ev-auto", kind: "auto_allow_once", outcome: "reserved_single_use"}),
  ]});
  assert.equal(approvalInboxItems(s, NOW).length, 0);
  assert.equal(approvalInboxTodoCount(s, NOW), 0);
  assert.equal(approvalInboxTodoRows(s, NOW), "");
});

test("许可已送出后原卡回填为已送出，不再占用待处理", () => {
  const {approvalInboxItems} = api();
  const s = snapshot({
    events: [approvalEvent({id: "ev-before-send", atMs: NOW - 2000})],
    actions: [approvalAction({status: "decision_sent", resultNote: "单次许可已送出", lastSeenMs: NOW})],
  });
  const items = approvalInboxItems(s, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, "sent");
  assert.equal(items[0].actionable, false);
});

test("界面接线：首页统一待办、通知中心和审批行使用同一归约来源", () => {
  const ui = optionalSource(process.env.PRISM_UI_SOURCE, new URL("../src/prism-ui.ts", import.meta.url));
  const css = optionalSource(process.env.PRISM_UI_CSS_SOURCE, new URL("../src/prism-ui.css", import.meta.url));
  assert.ok(ui.includes('from "./prism-approval-inbox"'), "prism-ui 应引入统一审批待办模块");
  assert.ok(ui.includes("approvalInboxTodoCount(state, now.getTime())"), "首页计数应包含审批统一待办");
  assert.ok(ui.includes('${approvalInboxTodoRows(state, now.getTime())}'), "首页需我处理应渲染审批卡");
  assert.ok(ui.includes('| "approval"'), "通知类型应包含后台审批");
  assert.ok(ui.includes("visibleApprovalInboxItems(approvalInboxItems(state, now), now)"), "通知中心应复用同一归约结果");
  assert.ok(ui.includes("approval-inbox:${item.dedupeKey}:${item.status}"), "通知 id 应按同一卡及状态去重并在回填后更新");
  assert.ok(css.includes(".pr-approval-inbox-dot"), "审批待办行应有独立样式");
});
