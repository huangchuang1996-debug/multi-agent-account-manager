// 0850 项2:采集审批真实 UI 绑定与回读测试——不只测函数调用。
// 驱动 bindApprovals 真绑定(假 DOM 按钮→真 onclick 编排),
// dispatchToGroup 用生产形状替身(main.ts:17436 行为:无 skipWorkOrder 即自动追加通用派活工单)。
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({
  stdin: {
    contents: 'export * as approval from "./src/prism-approval";export * as collectReq from "./src/prism-shh-collect-request";',
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, platform: "node", format: "esm",
});
const mod = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const BASE = Date.parse("2026-12-22T20:00:00+08:00");
const DAY = "2026-12-22";
const GROUP = "oc_ops_binding";
const DECISION = "D-BIND";
const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => memory.get(k) ?? null,
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
};

function machineTransition() {
  return {
    schema: "ops-fivestore-machine-transition-v1", transitionId: "h02-bind-handoff", verificationStatus: "verified",
    effectiveAtMs: BASE - 3600000, verifiedAtMs: BASE - 3500000, evidenceRef: "offline-handoff#bind",
    legacy: { machineId: "084", label: "原机084", hostDeviceIds: ["084"], hostDeviceNames: ["原机084"] },
    next: { machineId: "Lenovo", label: "Lenovo五店机", hostDeviceIds: ["lenovo", "win-dev-5"], hostDeviceNames: ["Lenovo", "Lenovo五店机"] },
  };
}
const SEAT02 = { providerId: "muse", uuid: "u-02" };

function makeState() {
  return {
    platform: "macos", localDeviceId: "mac-main", localDeviceName: "Mac 主控",
    settings: { teamModeEnabled: false },
    accounts: [], workOrders: [], approvalGrants: [],
    decisions: [{ id: DECISION, submittedBy: "owner", createdAtMs: BASE - 2000, groupId: GROUP, sourceId: null, brief: { title: "虚构经营读取", area: "经营", evidence: "", proposal: "", impact: "", question: "" }, history: [{ result: "adopt", by: "owner", atMs: BASE - 1000, note: "" }] }],
    teamSeatDirectory: [{
      account: SEAT02, alias: "02 · 按店经营", available: true, positions: ["ops-executor"], memberNames: ["02席"],
      hostDeviceId: "win-dev-5", hostDeviceName: "五店机", updatedAtMs: BASE - 1000, hostOnline: true, lastSeenAgoMs: 1000,
    }],
    groupChats: [{ id: GROUP, name: "经营原群", members: [SEAT02], createdAtMs: BASE - 5000, messages: [], sharedContext: "", sharedSkills: [], memberRoles: [] }],
  };
}

function makeInvoke(state, calls) {
  let orderSeq = 1;
  let sendSeq = 0;
  return async (cmd, args = {}) => {
    calls.push({ cmd, args: structuredClone(args) });
    if (cmd === "get_manager_state") {
      return state;
    }
    if (cmd === "find_group_messages_by_content") {
      const group = state.groupChats.find((g) => g.id === args.groupId);
      if (!group) return [];
      return group.messages
        .map((m, i) => [m, i])
        .filter(([m]) => typeof m.content === "string" && m.content.includes(args.needle))
        .slice(0, 8)
        .map(([m, i]) => [m.id, i]);
    }
    if (cmd === "create_work_order") {
      let order = state.workOrders.find((o) => o.sourceKind === "group" && o.groupId === args.groupId && o.content === args.content && ["pending", "in_progress", "paused"].includes(o.status));
      if (!order) {
        orderSeq += 1;
        order = {
          id: `wo-exec-${orderSeq}`, dedupeKey: `dedupe:${args.content}`, title: args.title, content: args.content,
          sourceKind: args.sourceKind, groupId: args.groupId, account: args.account, status: "pending",
          workflowMode: args.workflowMode, rootMsgId: args.rootMsgId, decisionId: "", ruleVersion: "",
          storeId: "", platform: "", lastError: null, position: args.position, createdAtMs: BASE, updatedAtMs: BASE,
        };
        state.workOrders.push(order);
      }
      return state;
    }
    if (cmd === "set_work_order_approval_scope") {
      const order = state.workOrders.find((o) => o.id === args.workOrderId);
      if (order) { order.decisionId = args.decisionId; order.ruleVersion = args.ruleVersion; order.storeId = args.storeId; order.platform = args.platform; }
      return state;
    }
    if (cmd === "upsert_approval_grant") {
      const input = args.input ?? {};
      const existing = (state.approvalGrants ??= []).find((g) => g.id === input.id);
      if (existing) Object.assign(existing, input, { updatedAtMs: BASE });
      else state.approvalGrants.push({ ...input, status: "active", usedActions: 0, createdAtMs: BASE, updatedAtMs: BASE });
      return state;
    }
    if (cmd === "revoke_approval_grant") {
      const grant = (state.approvalGrants ?? []).find((g) => g.id === args.grantId);
      if (grant) { grant.status = "revoked"; grant.revokeReason = args.reason; grant.updatedAtMs = BASE + 5; }
      return state;
    }
    if (cmd === "send_group_message") {
      sendSeq += 1;
      state.groupChats.find((g) => g.id === args.groupId)?.messages.push({
        id: `m-send-${sendSeq}`, role: "user", sender: null, senderName: "我", content: args.content,
        createdAtMs: BASE + sendSeq, status: "done", targets: [], error: null,
      });
      return state;
    }
    return {};
  };
}

// 假 DOM——驱动真 bindApprovals;选择器精确匹配,未涉及一律空
function fakeRoot(buttons) {
  return {
    querySelectorAll(sel) {
      return buttons.filter((b) => {
        if (sel === "[data-collect-req-approve]") return b.dataset.collectReqApprove;
        if (sel === "[data-collect-req-reject]") return b.dataset.collectReqReject;
        if (sel === "[data-collect-req-reopen]") return b.dataset.collectReqReopen;
        if (sel === "[data-mach-reg-submit]") return b.dataset.machRegSubmit !== undefined;
        return false;
      });
    },
    querySelector() { return null; },
  };
}
function fakeButton(dataset) {
  return { dataset, disabled: false, onclick: null, textContent: "" };
}

test("0850项2:真实 UI 绑定——批准点击经 dispatchToGroup skipWorkOrder,无通用派活工单无多余收件人", async () => {
  memory.clear();
  // 部署登记走正式入口
  const reg = mod.collectReq.registerOpsMachineTransition(localStorage, machineTransition(), { now: BASE - 2000, attestedBy: "owner-isolated" });
  assert.ok(reg.ok, "部署登记正式入口");
  const state = makeState();
  // 普通业务工单(已采纳拍板)
  state.workOrders.push({
    id: "wo-biz-bind", dedupeKey: "dedupe:bind", title: "门店经营分析", content: "分析本店经营",
    sourceKind: "group", groupId: GROUP, account: null, status: "in_progress", workflowMode: null,
    rootMsgId: "m-biz-bind", decisionId: DECISION, ruleVersion: "1", storeId: "", platform: "",
    lastError: null, position: "", createdAtMs: BASE - 3000, updatedAtMs: BASE - 3000,
  });
  const order = state.workOrders[0];
  // 提交采集请求(真实入口)
  const ownerKey = "single"; // prismOwnerKey(state) 真值源——非团队模式即 single,审批绑定同源
  const submitted = mod.collectReq.submitShhCollectRequest({
    ledger: mod.collectReq.readShhCollectRequests(localStorage, ownerKey),
    workOrder: order, entrypoint: "review", storeId: "S1", platform: "抖音来客", businessDay: DAY, now: BASE,
  });
  assert.ok(submitted.ok, `提交:${submitted.reason ?? ""}`);
  mod.collectReq.writeShhCollectRequests(localStorage, ownerKey, submitted.ledger);

  const calls = [];
  const invoke = makeInvoke(state, calls);
  const dispatchCalls = [];
  // 生产形状 dispatchToGroup 替身:模拟 main.ts 真实行为——发送入群,
  // 且无 skipWorkOrder 时自动追加通用派活工单(main.ts:17436 行为复刻);
  // 若审批绑定未传 skip,此替身即制造额外工单——测试即红
  const productionShapedDispatch = async (groupId, content, attachments, options) => {
    dispatchCalls.push({ groupId, options });
    await invoke("send_group_message", { groupId, content });
    if (!options?.skipWorkOrder) {
      state.workOrders.push({
        id: `wo-generic-${state.workOrders.length + 1}`, dedupeKey: `dedupe:generic:${content.slice(0, 30)}`,
        title: content.split(/\r?\n/)[0].slice(0, 60), content, sourceKind: "group", groupId,
        account: null, status: "pending", workflowMode: null, rootMsgId: "auto-generic",
        lastError: null, position: "", createdAtMs: BASE, updatedAtMs: BASE,
      });
    }
    return true;
  };
  const notices = [];
  const ctx = {
    getState: () => state,
    setState: (next) => { if (next && typeof next === "object") Object.assign(state, next); },
    invoke,
    dispatchToGroup: productionShapedDispatch,
    notice: (m) => notices.push(String(m)),
    rerender: () => {},
  };
  // 假 DOM 真绑定——批准按钮 dataset 对齐渲染输出
  const btn = fakeButton({ collectReqApprove: submitted.request.id });
  const root = fakeRoot([btn]);
  mod.approval.bindApprovals(root, ctx);
  assert.equal(typeof btn.onclick, "function", "真绑定必须接线 onclick");
  // 点击批准——走真实 UI 绑定链
  await btn.onclick();
  // 核验一:dispatchToGroup 必须带 skipWorkOrder——否则生产会追加通用派活工单
  if(dispatchCalls.length!==1)console.error("DEBUG notices:",JSON.stringify(notices),"msgs:",state.groupChats[0].messages.length,"orders:",state.workOrders.length);
  assert.equal(dispatchCalls.length, 1, "批准必须经 dispatchToGroup 真实发送");
  assert.equal(dispatchCalls[0].options?.skipWorkOrder, true, "必须 skipWorkOrder——不得触发通用派活工单自动追加");
  // 核验二:无额外通用派活工单——工单仅执行工单一件(编排显式创建)
  const generics = state.workOrders.filter((o) => o.rootMsgId === "auto-generic" || (o.position ?? "") === "" && o.id.startsWith("wo-generic"));
  assert.equal(generics.length, 0, `正式审批不得产生通用派活工单(实际 ${generics.length} 件)`);
  const execOrders = state.workOrders.filter((o) => (o.position ?? "") === "ops-executor");
  assert.equal(execOrders.length, 1, "执行工单恰一件——编排显式创建");
  // 核验三:回读——信封真实入群且为主理人用户消息,无多余收件人
  const envMsgs = state.groupChats[0].messages.filter((m) => typeof m.content === "string" && m.content.startsWith("PRISM-H47-ENVELOPE ") && m.role === "user");
  assert.equal(envMsgs.length, 1, "信封回读恰一条");
  assert.deepEqual(envMsgs[0].targets ?? [], [], "无多余收件人——拍板为群广播非定向");
  // 核验四:台账收尾 approved 且 messageId 与群回读同源
  const final = mod.collectReq.readShhCollectRequests(localStorage, ownerKey);
  assert.equal(final.requests[0].status, "approved", "UI 绑定链收尾 approved");
  assert.equal(final.requests[0].approveMessageId, envMsgs[0].id, "messageId 与群回读同源");
  // 核验五:席位路由显示要素——批准链用 02(苏杭汇)且授权账号一致
  const grant = state.approvalGrants.find((g) => g.id === `grant-${submitted.request.id}`);
  assert.equal(grant?.account?.uuid, "u-02", "授权账号为岗位台账路由席");
});

test("0850项2:真实 UI 绑定——渲染含部署登记区与席位设备显示", () => {
  memory.clear();
  const state = makeState();
  const html = mod.approval.approvalCenter(state);
  assert.match(html, /部署 · 机器切换登记/, "审批页必须含部署登记区");
  assert.match(html, /未登记|登记/, "部署区诚实显示登记状态");
  // 登记后渲染含现行登记与机名
  mod.collectReq.registerOpsMachineTransition(localStorage, machineTransition(), { now: BASE - 2000, attestedBy: "owner-isolated" });
  const html2 = mod.approval.approvalCenter(state);
  assert.match(html2, /h02-bind-handoff/, "登记后切换号可见");
  assert.match(html2, /Lenovo五店机/, "新机显示名可见——批准前可核对执行设备");
});


test("0850项2:真实 UI 绑定——结果未知中断后拒绝,临时授权妥善收束 revoked", async () => {
  memory.clear();
  mod.collectReq.registerOpsMachineTransition(localStorage, machineTransition(), { now: BASE - 2000, attestedBy: "owner-isolated" });
  const state = makeState();
  state.workOrders.push({
    id: "wo-biz-rej", dedupeKey: "dedupe:rej", title: "门店经营分析", content: "分析",
    sourceKind: "group", groupId: GROUP, account: null, status: "in_progress", workflowMode: null,
    rootMsgId: "m-biz-rej", decisionId: DECISION, ruleVersion: "1", storeId: "", platform: "",
    lastError: null, position: "", createdAtMs: BASE - 3000, updatedAtMs: BASE - 3000,
  });
  const ownerKey = "single";
  const submitted = mod.collectReq.submitShhCollectRequest({
    ledger: mod.collectReq.readShhCollectRequests(localStorage, ownerKey),
    workOrder: state.workOrders[0], entrypoint: "review", storeId: "S1", platform: "抖音来客", businessDay: DAY, now: BASE,
  });
  assert.ok(submitted.ok);
  mod.collectReq.writeShhCollectRequests(localStorage, ownerKey, submitted.ledger);
  const calls = [];
  const invoke = makeInvoke(state, calls);
  // 第一次批准:响应丢失——授权已建但信封结果未知中断
  const realSend = async ({ groupId, content }) => {
    await invoke("send_group_message", { groupId, content });
    const msgs = state.groupChats[0].messages.filter((m) => m.role === "user" && m.content === content);
    return msgs.length ? { ok: true, messageId: msgs[msgs.length - 1].id } : { ok: false, error: "未读回" };
  };
  const timeoutSend = async (args) => { await realSend(args); return { ok: false, error: "timeout" }; };
  const transitionReg = mod.collectReq.readOpsMachineTransitionRegistry(localStorage);
  const persist = (next) => mod.collectReq.writeShhCollectRequests(localStorage, ownerKey, next);
  const first = await mod.collectReq.approveShhCollectRequest({
    request: submitted.request, ledger: submitted.ledger, snapshot: state,
    invoke, sendOwnerMessage: timeoutSend, machineTransition: transitionReg.value, now: BASE + 1000, persist,
  });
  assert.equal(first.ok, false, "响应丢失如实失败");
  const tempGrant = state.approvalGrants.find((g) => g.id === `grant-${submitted.request.id}`);
  assert.equal(tempGrant?.status, "active", "中断时临时授权在案 active——拒绝必须收束");
  // 用户决定拒绝——UI 绑定真点击;window.prompt 替身给原因
  globalThis.window = { prompt: () => "改期再采" };
  const btn = fakeButton({ collectReqReject: submitted.request.id });
  const root = fakeRoot([btn]);
  const ctx = {
    getState: () => state,
    setState: (next) => { if (next && typeof next === "object") Object.assign(state, next); },
    invoke,
    dispatchToGroup: async () => true,
    notice: () => {},
    rerender: () => {},
  };
  mod.approval.bindApprovals(root, ctx);
  await btn.onclick();
  // 收束核验:临时授权 revoked+原因留痕;请求 rejected
  const after = state.approvalGrants.find((g) => g.id === `grant-${submitted.request.id}`);
  assert.equal(after?.status, "revoked", "拒绝必须撤销临时授权——不得留活口");
  assert.match(after?.revokeReason ?? "", /改期再采/, "撤销原因留痕同源");
  const final = mod.collectReq.readShhCollectRequests(localStorage, ownerKey);
  assert.equal(final.requests[0].status, "rejected", "请求收尾 rejected");
  delete globalThis.window;
});


test("1101项1:真实 UI 绑定并行点击——原子在途互斥,发送/授权各恰 1 次", async () => {
  memory.clear();
  mod.collectReq.registerOpsMachineTransition(localStorage, machineTransition(), { now: BASE - 2000, attestedBy: "owner-isolated" });
  const state = makeState();
  state.workOrders.push({
    id: "wo-biz-par", dedupeKey: "dedupe:par", title: "门店经营分析", content: "分析",
    sourceKind: "group", groupId: GROUP, account: null, status: "in_progress", workflowMode: null,
    rootMsgId: "m-biz-par", decisionId: DECISION, ruleVersion: "1", storeId: "", platform: "",
    lastError: null, position: "", createdAtMs: BASE - 3000, updatedAtMs: BASE - 3000,
  });
  const ownerKey = "single";
  const submitted = mod.collectReq.submitShhCollectRequest({
    ledger: mod.collectReq.readShhCollectRequests(localStorage, ownerKey),
    workOrder: state.workOrders[0], entrypoint: "review", storeId: "S1", platform: "抖音来客", businessDay: DAY, now: BASE,
  });
  assert.ok(submitted.ok);
  mod.collectReq.writeShhCollectRequests(localStorage, ownerKey, submitted.ledger);
  const calls = [];
  const invoke = makeInvoke(state, calls);
  const btn = fakeButton({ collectReqApprove: submitted.request.id });
  const root = fakeRoot([btn]);
  const ctx = {
    getState: () => state,
    setState: (next) => { if (next && typeof next === "object") Object.assign(state, next); },
    invoke,
    dispatchToGroup: async (groupId, content) => {
      await invoke("send_group_message", { groupId, content });
      const msgs = state.groupChats[0].messages.filter((m) => m.role === "user" && m.content === content);
      return msgs.length > 0;
    },
    notice: (m) => { notices.push(String(m)); },
    rerender: () => {},
  };
  const notices = [];
  mod.approval.bindApprovals(root, ctx);
  // 并行双击——两处理器独立事件任务,均不等待对方
  btn.disabled = false;
  const click1 = btn.onclick();
  btn.disabled = false; // 真实双击缝隙:第一点击 await 让出后按钮态可能被重置/用户连击
  const click2 = btn.onclick();
  const [r1, r2] = await Promise.all([click1, click2]);
  // 核心实证:无论两次点击内部如何交错——发送/授权各恰 1 次
  const sends = calls.filter((c) => c.cmd === "send_group_message");
  const upserts = calls.filter((c) => c.cmd === "upsert_approval_grant");
  const envelopes = state.groupChats[0].messages.filter((m) => typeof m.content === "string" && m.content.startsWith("PRISM-H47-ENVELOPE ") && m.role === "user");
  assert.equal(envelopes.length, 1, `并行点击信封必须恰 1——实际 ${envelopes.length};notices=${JSON.stringify(notices)}`);
  assert.equal(upserts.length, 1, `并行点击授权必须恰 1——实际 ${upserts.length}`);
  const final = mod.collectReq.readShhCollectRequests(localStorage, ownerKey);
  assert.equal(final.requests[0].status, "approved", "收尾恰一次 approved");
  assert.equal(final.requests[0].processing, undefined, "无处理中残留");
});
