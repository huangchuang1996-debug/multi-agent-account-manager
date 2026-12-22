import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { build } from "esbuild";
const bundle = await build({
  stdin: { contents: 'export * from "./src/prism-mobile-task-bridge";', resolveDir: process.cwd() },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const p = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const {
  MOBILE_TASK_ACK_TYPE,
  MOBILE_TASK_COMMAND_TYPE,
  bindMobileTaskBridge,
  canonicalMobileTaskCommandJson,
  decodeMobileTaskRows,
  encodeMobileTaskCommandRow,
  executeMobileTaskCommand,
  makeMobileTaskCommand,
  mobileTaskDeviceId,
  processMobileFeishuTaskCommands,
  renderMobileTaskBridgeSection,
  resetMobileTaskBridgeForTest,
  resumeMobileTaskCommands,
  submitNativeMobileApprovalDecision,
} = p;

const NOW = 1_770_000_000_000;
if (!globalThis.localStorage) {
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", { value: {
    getItem: (k) => data.has(k) ? data.get(k) : null,
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); },
    clear: () => { data.clear(); },
    key: (i) => [...data.keys()][i] ?? null,
    get length() { return data.size; },
  }, configurable: true });
}
const localStorage = globalThis.localStorage;

function clearStorage() {
  localStorage?.clear?.();
  localStorage?.setItem?.("prism.hiveTaskEvents.enabled", "1");
  localStorage?.setItem?.("prism.hiveBaseToken", "BT1");
  localStorage?.setItem?.("prism.hiveTableId", "T1");
  resetMobileTaskBridgeForTest();
}

function state(over = {}) {
  return {
    platform: "ios",
    localDeviceId: "mac",
    settings: { webdav: { syncDeviceId: "mac" }, teamModeEnabled: false },
    workOrders: [],
    approvalGrants: [],
    approvalActions: [],
    approvalEvents: [],
    groupChats: [],
    cueDirectChats: [],
    ...over,
  };
}

function approvalState(over = {}) {
  const before = {
    platform: "ios",
    localDeviceId: "mac",
    settings: { webdav: { syncDeviceId: "mac" }, teamModeEnabled: false },
    workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 1 }],
    approvalGrants: [{
      id: "grant1", workOrderId: "wo1", status: "active",
      validFromMs: NOW - 1000, expiresAtMs: NOW + 3_600_000,
      usedActions: 1, maxActions: 3, updatedAtMs: NOW - 100,
    }],
    approvalActions: [{
      actionKey: "act1", approvalId: "ap1", requestDedupeId: "dedupe1",
      grantId: "grant1", workOrderId: "wo1", status: "reserved",
      firstSeenMs: NOW - 500, lastSeenMs: NOW - 500, deviceId: "mac",
      protocolStatus: 0, resultNote: "", ruleVersion: "1",
    }],
    approvalEvents: [],
    groupChats: [{
      id: "g1", messages: [{
        id: "m1", role: "assistant", status: "needs_auth",
        pendingApproval: { provider: "muse", approvalId: "ap1", summary: "允许导出", options: [] },
      }],
    }],
    cueDirectChats: [],
  };
  return { ...before, ...over };
}

function hostWith(initialState, handlers = {}) {
  let current = initialState;
  const calls = [];
  const host = {
    invoke: async (cmd, args) => {
      calls.push([cmd, args]);
      if (handlers[cmd]) {
        const out = await handlers[cmd](args, current);
        if (out && typeof out === "object" && out.__replaceState) {
          current = out.__replaceState;
          return current;
        }
        if (out && typeof out === "object" && /^(resolve_|set_work_order_status|revoke_approval_grant)/.test(cmd)) {
          current = out;
        }
        return out;
      }
      if (cmd === "get_manager_state") return current;
      return current;
    },
    getState: () => current,
    setState: (next) => { current = next; },
    calls,
  };
  return host;
}

function listPayload(rows) {
  const fields = ["话题编号", "类型", "状态", "创建时间", "内容JSON"];
  return JSON.stringify({ ok: true, data: { fields, data: rows.map((r) => fields.map((f) => r[f] ?? null)), record_id_list: rows.map((_, i) => `rec${i}`), skipped_lines: 0 } });
}

function command(over = {}) {
  return {
    schema: "prism-mobile-task-command-v1",
    commandId: "cmd1",
    taskId: "wo1",
    action: "approve",
    source: "feishu_mobile",
    ownerKey: "local:mac",
    actorDeviceId: "feishu-mobile",
    targetDeviceId: "mac",
    issuedAtMs: NOW - 1000,
    expiresAtMs: NOW + 3_600_000,
    approvalId: "ap1",
    actionKey: "act1",
    decision: "allow_once",
    route: { kind: "group", groupId: "g1", msgId: "m1" },
    ...over,
  };
}

test("手机任务指令行编解码往返；篡改内容或行键即拒绝", async () => {
  clearStorage();
  const cmd = command();
  const row = await encodeMobileTaskCommandRow(cmd);
  assert.equal(row["类型"], MOBILE_TASK_COMMAND_TYPE);
  const decoded = await decodeMobileTaskRows(listPayload([row]));
  assert.equal(decoded.invalidRows, 0);
  assert.equal(decoded.commands.length, 1);
  assert.equal(canonicalMobileTaskCommandJson(decoded.commands[0].command), canonicalMobileTaskCommandJson(cmd));
  const tampered = { ...row, 内容JSON: row["内容JSON"].replace("allow_once", "allow_always") };
  const bad = await decodeMobileTaskRows(listPayload([tampered]));
  assert.equal(bad.commands.length, 0);
  assert.equal(bad.invalidRows, 1);
});

test("原生移动审批入口：同一审批回调只提交一次，独立回读后才算生效", async () => {
  clearStorage();
  const approved = approvalState({
    approvalActions: [{ ...approvalState().approvalActions[0], status: "decision_sent", protocolStatus: 200 }],
    groupChats: [{ id: "g1", messages: [{ id: "m1", role: "assistant", status: "streaming", pendingApproval: null }] }],
  });
  const host = hostWith(approvalState(), {
    resolve_group_approval: () => approved,
  });
  const first = await submitNativeMobileApprovalDecision(host, {
    route: { kind: "group", groupId: "g1", msgId: "m1" },
    decision: "allow_once",
    inputText: null,
    approvalId: "ap1",
    nowMs: NOW,
  });
  assert.equal(first.groupChats[0].messages[0].pendingApproval, null);
  const submits = host.calls.filter(([cmd]) => cmd === "resolve_group_approval");
  assert.equal(submits.length, 1);
  assert.ok(host.calls.some(([cmd]) => cmd === "get_manager_state"), "必须独立回读");
  const second = await submitNativeMobileApprovalDecision(host, {
    route: { kind: "group", groupId: "g1", msgId: "m1" },
    decision: "allow_once",
    inputText: null,
    approvalId: "ap1",
    nowMs: NOW,
  });
  assert.equal(host.calls.filter(([cmd]) => cmd === "resolve_group_approval").length, 1, "重复回调不得二次提交");
  assert.equal(second.groupChats[0].messages[0].pendingApproval, null);
});

test("同一原生审批稍后重复回调按逻辑身份幂等，不因时间戳误判冲突", async () => {
  clearStorage();
  const approved = approvalState({
    approvalActions: [{ ...approvalState().approvalActions[0], status: "decision_sent", protocolStatus: 200 }],
    groupChats: [{ id: "g1", messages: [{ id: "m1", role: "assistant", status: "streaming", pendingApproval: null }] }],
  });
  const host = hostWith(approvalState(), { resolve_group_approval: () => approved });
  const input = {
    route: { kind: "group", groupId: "g1", msgId: "m1" },
    decision: "allow_once",
    inputText: null,
    approvalId: "ap1",
  };
  await submitNativeMobileApprovalDecision(host, { ...input, nowMs: NOW });
  const second = await submitNativeMobileApprovalDecision(host, { ...input, nowMs: NOW + 100 });
  assert.equal(second.groupChats[0].messages[0].pendingApproval, null, "重复回调应沿用已核销快照；绝不能报同号冲突");
  assert.equal(host.calls.filter(([cmd]) => cmd === "resolve_group_approval").length, 1);
});

test("并发同一审批回调在内存中按住一次，exactly-once", async () => {
  clearStorage();
  let release = null;
  const approved = approvalState({
    approvalActions: [{ ...approvalState().approvalActions[0], status: "decision_sent", protocolStatus: 200 }],
    groupChats: [{ id: "g1", messages: [{ id: "m1", role: "assistant", status: "streaming", pendingApproval: null }] }],
  });
  const host = hostWith(approvalState(), {
    resolve_group_approval: async () => {
      await new Promise((resolve) => { release = resolve; });
      return approved;
    },
    get_manager_state: (args, current) => current,
  });
  const input = {
    route: { kind: "group", groupId: "g1", msgId: "m1" },
    decision: "allow_once",
    inputText: null,
    approvalId: "ap1",
    nowMs: NOW,
  };
  const first = submitNativeMobileApprovalDecision(host, input);
  const second = submitNativeMobileApprovalDecision(host, input);
  await assert.rejects(second, /按住|重复|核销/);
  release?.();
  await first;
  assert.equal(host.calls.filter(([cmd]) => cmd === "resolve_group_approval").length, 1);
});

test("Mac 离线恢复时不重放：读回已经完成后只补核销，不再发送审批", async () => {
  clearStorage();
  let resolveCalls = 0;
  let readbackDone = false;
  const doneState = approvalState({
    approvalActions: [{ ...approvalState().approvalActions[0], status: "decision_sent", protocolStatus: 200 }],
    groupChats: [{ id: "g1", messages: [{ id: "m1", role: "assistant", status: "streaming", pendingApproval: null }] }],
  });
  const host = hostWith(approvalState(), {
    resolve_group_approval: () => {
      resolveCalls += 1;
      readbackDone = true;
      return doneState;
    },
    get_manager_state: () => readbackDone ? doneState : approvalState(),
  });
  host.invoke = async (cmd, args) => {
    host.calls.push([cmd, args]);
    if (cmd === "resolve_group_approval") {
      resolveCalls += 1;
      throw new Error("IPC offline after submit uncertainty");
    }
    if (cmd === "get_manager_state") return resolveCalls ? doneState : approvalState();
    return host.getState();
  };
  await assert.rejects(submitNativeMobileApprovalDecision(host, {
    route: { kind: "group", groupId: "g1", msgId: "m1" },
    decision: "allow_once",
    inputText: null,
    approvalId: "ap1",
    nowMs: NOW,
  }), /IPC offline/);
  assert.equal(resolveCalls, 1);
  const resumed = await resumeMobileTaskCommands(host, { nowMs: NOW });
  assert.equal(resumed.alreadyProcessed, 1);
  assert.equal(resolveCalls, 1, "恢复时读回已完成，不得重放发送");
});

test("原生交互式 submit 结果不明时恢复只核查，绝不用空口令重放", async () => {
  clearStorage();
  let resolveCalls = 0;
  const host = hostWith(approvalState());
  host.invoke = async (cmd, args) => {
    host.calls.push([cmd, args]);
    if (cmd === "resolve_group_approval") {
      resolveCalls += 1;
      throw new Error("IPC offline after interactive submit");
    }
    if (cmd === "get_manager_state") return approvalState();
    return host.getState();
  };
  await assert.rejects(submitNativeMobileApprovalDecision(host, {
    route: { kind: "group", groupId: "g1", msgId: "m1" },
    decision: "submit",
    inputText: "一次性口令",
    approvalId: "ap1",
    nowMs: NOW,
  }), /IPC offline/);
  assert.equal(resolveCalls, 1);
  const resumed = await resumeMobileTaskCommands(host, { nowMs: NOW + 1000 });
  assert.equal(resolveCalls, 1, "恢复不得携带空口令自动重放");
  assert.equal(resumed.applied, 0);
  assert.equal(resumed.retried, 0);
});

test("Windows 合法持单后 Mac 旧端恢复：设备不符即 tombstone，不交回执行", async () => {
  clearStorage();
  const foreign = approvalState({
    approvalActions: [{ ...approvalState().approvalActions[0], deviceId: "windows" }],
  });
  const host = hostWith(foreign);
  const result = await executeMobileTaskCommand(host, command({ commandId: "cmd-mac-stale" }), { nowMs: NOW });
  assert.equal(result.status, "stale_holder");
  assert.equal(result.invoked, false);
  assert.equal(host.calls.filter(([cmd]) => cmd === "resolve_group_approval").length, 0);
});

test("飞书审批指令不得替代原生交互式口令输入", () => {
  clearStorage();
  const base = {
    taskId: "wo1",
    action: "approve",
    ownerKey: "local:mac",
    actorDeviceId: "feishu-mobile",
    targetDeviceId: "mac",
    issuedAtMs: NOW,
    expiresAtMs: NOW + 1000,
    approvalId: "ap1",
    decision: "submit",
    route: { kind: "group", groupId: "g1", msgId: "m1" },
  };
  assert.throws(() => makeMobileTaskCommand({ ...base, source: "feishu_mobile" }), /交互|口令|不能替代/);
  assert.doesNotThrow(() => makeMobileTaskCommand({ ...base, source: "mobile_native" }));
});

test("原生点击已过期审批时明确过期拒绝，不生成非法指令时间窗", async () => {
  clearStorage();
  const expired = approvalState({
    approvalGrants: [{ ...approvalState().approvalGrants[0], expiresAtMs: NOW - 1 }],
  });
  const host = hostWith(expired);
  await assert.rejects(submitNativeMobileApprovalDecision(host, {
    route: { kind: "group", groupId: "g1", msgId: "m1" },
    decision: "allow_once",
    inputText: null,
    approvalId: "ap1",
    nowMs: NOW,
  }), /过期/);
  assert.equal(host.calls.filter(([cmd]) => cmd === "resolve_group_approval").length, 0);
});

test("审批结果未知不是成功核销：只能待核查，不得伪装已处理", async () => {
  clearStorage();
  const unknown = approvalState({
    approvalActions: [{ ...approvalState().approvalActions[0], status: "result_unknown" }],
  });
  const host = hostWith(unknown);
  const result = await executeMobileTaskCommand(host, command({ commandId: "cmd-unknown" }), { nowMs: NOW });
  assert.equal(result.status, "rejected");
  assert.match(result.reason, /待核|核查/);
  assert.equal(host.calls.filter(([cmd]) => cmd === "resolve_group_approval").length, 0);
});

test("审批读回为失败终态时不得核销成功，终态拒绝且不重用", async () => {
  clearStorage();
  const failedState = approvalState({
    approvalActions: [{ ...approvalState().approvalActions[0], status: "failed", protocolStatus: 500, resultNote: "平台明确拒绝" }],
    groupChats: [{ id: "g1", messages: [{ id: "m1", role: "assistant", status: "streaming", pendingApproval: null }] }],
  });
  const host = hostWith(approvalState(), { resolve_group_approval: () => failedState });
  const result = await executeMobileTaskCommand(host, command({ commandId: "cmd-failed-readback" }), { nowMs: NOW });
  assert.equal(result.status, "rejected");
  assert.equal(result.invoked, true);
  assert.match(result.reason, /失败|拒绝|封闭/);
  const replay = await executeMobileTaskCommand(host, command({ commandId: "cmd-failed-readback" }), { nowMs: NOW + 1 });
  assert.equal(replay.status, "rejected");
  assert.equal(host.calls.filter(([cmd]) => cmd === "resolve_group_approval").length, 1, "失败终态不得触发重放");
});

test("过期审批与已撤销授权拒绝执行，不伪造成功回执", async () => {
  clearStorage();
  const expired = approvalState({
    approvalGrants: [{ ...approvalState().approvalGrants[0], expiresAtMs: NOW - 1 }],
  });
  const host = hostWith(expired);
  const byCommandExpiry = await executeMobileTaskCommand(host, command({ commandId: "cmd-expired", expiresAtMs: NOW - 1 }), { nowMs: NOW });
  assert.equal(byCommandExpiry.status, "expired");
  const byGrantExpiry = await executeMobileTaskCommand(host, command({ commandId: "cmd-grant-expired" }), { nowMs: NOW });
  assert.equal(byGrantExpiry.status, "expired");
  const revokedHost = hostWith(approvalState({
    approvalGrants: [{ ...approvalState().approvalGrants[0], status: "revoked" }],
  }));
  const revoked = await executeMobileTaskCommand(revokedHost, command({ commandId: "cmd-revoked" }), { nowMs: NOW });
  assert.equal(revoked.status, "stale_holder");
  assert.equal(host.calls.filter(([cmd]) => cmd === "resolve_group_approval").length, 0);
  assert.equal(revokedHost.calls.filter(([cmd]) => cmd === "resolve_group_approval").length, 0);
});

test("同号异内容指令冲突隔离，任一变体都不得执行", async () => {
  clearStorage();
  const doneState = approvalState({
    approvalActions: [{ ...approvalState().approvalActions[0], status: "decision_sent", protocolStatus: 200 }],
    groupChats: [{ id: "g1", messages: [{ id: "m1", role: "assistant", status: "streaming", pendingApproval: null }] }],
  });
  const host = hostWith(approvalState(), { resolve_group_approval: () => doneState });
  const first = await executeMobileTaskCommand(host, command({ commandId: "cmd-conflict" }), { nowMs: NOW });
  assert.equal(first.status, "applied");
  const other = await executeMobileTaskCommand(host, command({ commandId: "cmd-conflict", decision: "deny" }), { nowMs: NOW });
  assert.equal(other.status, "conflict");
  assert.equal(host.calls.filter(([cmd]) => cmd === "resolve_group_approval").length, 1, "后续异内容变体不得再执行");
});

test("撤销指令身份必须含授权号：旧授权核销不得按住新授权", () => {
  clearStorage();
  const first = makeMobileTaskCommand({
    taskId: "wo1", action: "revoke", source: "mobile_native", actorDeviceId: "mac", targetDeviceId: "mac",
    issuedAtMs: NOW, expiresAtMs: NOW + 1000, grantId: "grant-old",
  });
  const second = makeMobileTaskCommand({
    taskId: "wo1", action: "revoke", source: "mobile_native", actorDeviceId: "mac", targetDeviceId: "mac",
    issuedAtMs: NOW, expiresAtMs: NOW + 1000, grantId: "grant-new",
  });
  assert.notEqual(first.commandId, second.commandId);
});

test("飞书指令必须绑定稳定 owner；owner 不符不执行也不写核销", async () => {
  clearStorage();
  const unbound = command({ commandId: "cmd-unbound-owner", ownerKey: undefined });
  assert.throws(() => makeMobileTaskCommand({
    taskId: unbound.taskId,
    action: unbound.action,
    source: "feishu_mobile",
    actorDeviceId: unbound.actorDeviceId,
    targetDeviceId: unbound.targetDeviceId,
    issuedAtMs: unbound.issuedAtMs,
    expiresAtMs: unbound.expiresAtMs,
    approvalId: unbound.approvalId,
    actionKey: unbound.actionKey,
    decision: unbound.decision,
    route: unbound.route,
  }), /owner|Owner|归属/);

  const approved = approvalState({
    approvalActions: [{ ...approvalState().approvalActions[0], status: "decision_sent", protocolStatus: 200 }],
    groupChats: [{ id: "g1", messages: [{ id: "m1", role: "assistant", status: "streaming", pendingApproval: null }] }],
  });
  let mutations = 0;
  const writes = [];
  const host = hostWith(approvalState(), {
    resolve_group_approval: () => { mutations += 1; return approved; },
    hive_lark_write: (args) => { writes.push(args); return JSON.stringify({ ok: true }); },
  });
  const foreignRow = await encodeMobileTaskCommandRow(command({ commandId: "cmd-foreign-owner", ownerKey: "local:other-owner" }));
  host.invoke = ((orig) => async (cmdName, args) => {
    if (cmdName === "hive_lark_list") return listPayload([foreignRow]);
    return orig(cmdName, args);
  })(host.invoke);
  const wrongOwner = await processMobileFeishuTaskCommands(host, { nowMs: NOW });
  assert.equal(mutations, 0);
  assert.equal(writes.length, 0, "owner不符不得写全局核销，避免吞掉正确owner后续执行");
  assert.equal(wrongOwner.skippedOtherTarget, 1);

  const ownRow = await encodeMobileTaskCommandRow(command({ commandId: "cmd-own-owner", ownerKey: "local:mac" }));
  host.invoke = ((orig) => async (cmdName, args) => {
    if (cmdName === "hive_lark_list") return listPayload([ownRow]);
    return orig(cmdName, args);
  })(host.invoke);
  const own = await processMobileFeishuTaskCommands(host, { nowMs: NOW });
  assert.equal(own.applied, 1);
  assert.equal(mutations, 1);
  assert.equal(writes.length, 1);
});

test("离线待恢复指令按 owner 隔离：A→B 不执行，切回 A 才复核", async () => {
  clearStorage();
  const teamState = (teamId, orderStatus = "in_progress") => state({
    settings: { webdav: { syncDeviceId: "mac" }, teamModeEnabled: true, teamServerUrl: "teamserver" },
    teamSession: { username: "owner", serverTeamId: teamId },
    teamUsers: [{ id: `user-${teamId}`, username: "owner" }],
    workOrders: [{ id: "wo1", status: orderStatus, updatedAtMs: 1 }],
  });
  const pauseCmd = command({
    commandId: "cmd-owner-isolated", action: "pause", approvalId: undefined,
    actionKey: undefined, decision: undefined, route: undefined,
    ownerKey: "team:teamserver:A:user-A:owner",
  });
  let currentTeam = "A";
  let mutations = 0;
  const host = hostWith(teamState("A"), {
    set_work_order_status: () => {
      mutations += 1;
      throw new Error("IPC offline before pause ack");
    },
    get_manager_state: () => teamState(currentTeam),
  });
  const first = await executeMobileTaskCommand(host, pauseCmd, { nowMs: NOW });
  assert.equal(first.status, "error");
  assert.equal(mutations, 1);
  currentTeam = "B";
  const inB = await resumeMobileTaskCommands(host, { nowMs: NOW + 1000 });
  assert.equal(inB.scanned, 0, "B owner 不得看到 A owner 的待恢复指令");
  assert.equal(mutations, 1);
  currentTeam = "A";
  const backA = await resumeMobileTaskCommands(host, { nowMs: NOW + 2000 });
  assert.equal(backA.scanned, 1);
});

test("手机飞书入口：合法远程指令只由目标端执行一次并写独立回读核销", async () => {
  clearStorage();
  const paused = state({ workOrders: [{ id: "wo1", status: "paused", updatedAtMs: NOW }] });
  const pauseCmd = command({
    commandId: "cmd-pause-feishu", action: "pause", approvalId: undefined,
    actionKey: undefined, decision: undefined, route: undefined,
  });
  const row = await encodeMobileTaskCommandRow(pauseCmd);
  const remoteRows = [row];
  const writes = [];
  const host = hostWith(state({ workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 1 }] }), {
    hive_lark_list: () => listPayload(remoteRows),
    hive_lark_write: (args) => {
      writes.push(args);
      remoteRows.push(JSON.parse(args.fieldsJson));
      return JSON.stringify({ ok: true });
    },
    set_work_order_status: () => paused,
    get_manager_state: (args, current) => current,
  });
  const first = await processMobileFeishuTaskCommands(host, { nowMs: NOW });
  assert.equal(first.applied, 1);
  assert.equal(host.calls.filter(([cmd]) => cmd === "set_work_order_status").length, 1);
  assert.equal(writes.length, 1);
  const ackFields = JSON.parse(writes[0].fieldsJson);
  assert.equal(ackFields["类型"], MOBILE_TASK_ACK_TYPE);
  const second = await processMobileFeishuTaskCommands(host, { nowMs: NOW + 1000 });
  assert.equal(host.calls.filter(([cmd]) => cmd === "set_work_order_status").length, 1, "同目标重放不得二次执行");
  assert.equal(second.alreadyProcessed + second.duplicateHeld >= 1, true);
  assert.equal(writes.length, 1, "同一指令的核销回执也不得重复追加");
});

test("飞书同一逻辑指令补发新时间戳不判冲突，逐行核销但只执行一次", async () => {
  clearStorage();
  const approved = approvalState({
    approvalActions: [{ ...approvalState().approvalActions[0], status: "decision_sent", protocolStatus: 200 }],
    groupChats: [{ id: "g1", messages: [{ id: "m1", role: "assistant", status: "streaming", pendingApproval: null }] }],
  });
  const firstCmd = command({ commandId: "cmd-feishu-logical-retry", issuedAtMs: NOW - 1000, expiresAtMs: NOW + 1000 });
  const secondCmd = command({ commandId: "cmd-feishu-logical-retry", issuedAtMs: NOW - 500, expiresAtMs: NOW + 2000 });
  const rows = [await encodeMobileTaskCommandRow(firstCmd), await encodeMobileTaskCommandRow(secondCmd)];
  const writes = [];
  let mutations = 0;
  const host = hostWith(approvalState(), {
    hive_lark_list: () => listPayload(rows),
    hive_lark_write: (args) => {
      writes.push(args);
      rows.push(JSON.parse(args.fieldsJson));
      return JSON.stringify({ ok: true });
    },
    resolve_group_approval: () => { mutations += 1; return approved; },
  });
  const result = await processMobileFeishuTaskCommands(host, { nowMs: NOW });
  assert.equal(result.conflicted, 0);
  assert.equal(result.applied, 1);
  assert.equal(result.alreadyProcessed, 1);
  assert.equal(mutations, 1);
  assert.equal(writes.length, 2, "两个飞书行键不同，应各自有同结果回执");
});

test("并发同号异内容控制指令按指令号串行，不得双双越过冲突检查", async () => {
  clearStorage();
  let mutations = 0;
  let current = state({ workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 1 }] });
  const host = hostWith(current, {
    set_work_order_status: async (args) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      mutations += 1;
      current = state({ workOrders: [{ id: "wo1", status: args.status, updatedAtMs: NOW }] });
      return current;
    },
    get_manager_state: (args, stateNow) => current,
  });
  const pauseCmd = command({
    commandId: "cmd-concurrent-conflict", action: "pause", approvalId: undefined,
    actionKey: undefined, decision: undefined, route: undefined,
  });
  const resumeCmd = command({
    commandId: "cmd-concurrent-conflict", action: "resume", approvalId: undefined,
    actionKey: undefined, decision: undefined, route: undefined,
  });
  const results = await Promise.all([
    executeMobileTaskCommand(host, pauseCmd, { nowMs: NOW }),
    executeMobileTaskCommand(host, resumeCmd, { nowMs: NOW }),
  ]);
  assert.equal(mutations <= 1, true, `同号异内容不得并发双写，实际${mutations}次`);
  assert.equal(results.some((item) => item.status === "conflict"), true);
});

test("撤销指令缺显式授权号不得按工单猜最新授权", async () => {
  clearStorage();
  const host = hostWith(state({
    workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 1 }],
    approvalGrants: [{ id: "grant-active", workOrderId: "wo1", status: "active", expiresAtMs: NOW + 1000, validFromMs: 1, updatedAtMs: 1 }],
  }));
  const result = await executeMobileTaskCommand(host, command({
    commandId: "cmd-revoke-no-grant", action: "revoke", approvalId: undefined,
    actionKey: undefined, decision: undefined, route: undefined, grantId: undefined,
  }), { nowMs: NOW });
  assert.equal(result.status, "rejected");
  assert.match(result.reason, /授权号|grant/);
  assert.equal(host.calls.filter(([cmd]) => cmd === "revoke_approval_grant").length, 0);
});

test("撤销指令绑定显式授权号后执行一次并独立读回核销", async () => {
  clearStorage();
  const before = state({
    workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 1 }],
    approvalGrants: [{ id: "grant-active", workOrderId: "wo1", status: "active", expiresAtMs: NOW + 1000, validFromMs: 1, updatedAtMs: 1 }],
  });
  const after = state({
    workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 2 }],
    approvalGrants: [{ id: "grant-active", workOrderId: "wo1", status: "revoked", expiresAtMs: NOW + 1000, validFromMs: 1, updatedAtMs: NOW }],
  });
  const host = hostWith(before, {
    revoke_approval_grant: () => after,
  });
  const result = await executeMobileTaskCommand(host, command({
    commandId: "cmd-revoke-explicit", action: "revoke", approvalId: undefined,
    actionKey: undefined, decision: undefined, route: undefined, grantId: "grant-active",
  }), { nowMs: NOW });
  assert.equal(result.status, "applied");
  assert.equal(host.calls.filter(([cmd]) => cmd === "revoke_approval_grant").length, 1);
  const replay = await executeMobileTaskCommand(host, command({
    commandId: "cmd-revoke-explicit", action: "revoke", approvalId: undefined,
    actionKey: undefined, decision: undefined, route: undefined, grantId: "grant-active",
  }), { nowMs: NOW + 1 });
  assert.equal(replay.status, "already_processed");
  assert.equal(host.calls.filter(([cmd]) => cmd === "revoke_approval_grant").length, 1, "撤销重放不得二次调用");
});

test("同 owner 切换飞书表后不重用，但核销回执按表隔离补写", async () => {
  clearStorage();
  const paused = state({ workOrders: [{ id: "wo1", status: "paused", updatedAtMs: NOW }] });
  const pauseCmd = command({
    commandId: "cmd-ack-table-scope", action: "pause", approvalId: undefined,
    actionKey: undefined, decision: undefined, route: undefined,
  });
  const row = await encodeMobileTaskCommandRow(pauseCmd);
  const rowsByTable = { T1: [row], T2: [row] };
  const writes = [];
  const host = hostWith(state({ workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 1 }] }), {
    hive_lark_list: (args) => listPayload(rowsByTable[args.tableId] ?? []),
    hive_lark_write: (args) => {
      writes.push(args);
      rowsByTable[args.tableId].push(JSON.parse(args.fieldsJson));
      return JSON.stringify({ ok: true });
    },
    set_work_order_status: () => paused,
    get_manager_state: (args, current) => current,
  });
  const first = await processMobileFeishuTaskCommands(host, { nowMs: NOW });
  assert.equal(first.applied, 1);
  assert.equal(writes.length, 1);
  localStorage.setItem("prism.hiveTableId", "T2");
  const second = await processMobileFeishuTaskCommands(host, { nowMs: NOW + 1000 });
  assert.equal(host.calls.filter(([cmd]) => cmd === "set_work_order_status").length, 1, "跨表只看到同一指令不得重放执行");
  assert.equal(writes.length, 2, "ack属于传输表账本，换表后应补写同一指纹而不是跨表吞掉");
  assert.equal(second.applied, 0);
});

test("飞书核销行写后必须独立读回；缺行不算已核销且下轮可补写", async () => {
  clearStorage();
  const paused = state({ workOrders: [{ id: "wo1", status: "paused", updatedAtMs: NOW }] });
  const pauseCmd = command({
    commandId: "cmd-ack-readback", action: "pause", approvalId: undefined,
    actionKey: undefined, decision: undefined, route: undefined,
  });
  const row = await encodeMobileTaskCommandRow(pauseCmd);
  const writes = [];
  const host = hostWith(state({ workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 1 }] }), {
    hive_lark_list: () => listPayload([row]),
    hive_lark_write: (args) => { writes.push(args); return JSON.stringify({ ok: true }); },
    set_work_order_status: () => paused,
    get_manager_state: (args, current) => current,
  });
  const first = await processMobileFeishuTaskCommands(host, { nowMs: NOW });
  assert.equal(first.applied, 1);
  assert.equal(first.ackWriteFailed, 1, "stdout成功但回读缺ack行，不得标记核销完成");
  const second = await processMobileFeishuTaskCommands(host, { nowMs: NOW + 1000 });
  assert.equal(writes.length, 2, "ack未读回确认前下轮应补写同一指纹，而不是静默丢失");
  assert.equal(second.ackWriteFailed, 1);
});

test("撤销授权必须绑定同一工单，跨工单授权号不得执行", async () => {
  clearStorage();
  const foreignGrant = state({
    workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 1 }],
    approvalGrants: [{ id: "grant-other", workOrderId: "wo2", status: "active", expiresAtMs: NOW + 1000, validFromMs: 1 }],
  });
  const host = hostWith(foreignGrant);
  const result = await executeMobileTaskCommand(host, command({
    commandId: "cmd-wrong-grant", action: "revoke", approvalId: undefined,
    actionKey: undefined, decision: undefined, route: undefined, grantId: "grant-other",
  }), { nowMs: NOW });
  assert.equal(result.status, "rejected");
  assert.equal(host.calls.filter(([cmd]) => cmd === "revoke_approval_grant").length, 0);
});

test("独立回读不吻合时不得写核销，也不得宣称成功", async () => {
  clearStorage();
  const pauseCmd = command({
    commandId: "cmd-pause-badread", action: "pause", approvalId: undefined,
    actionKey: undefined, decision: undefined, route: undefined,
  });
  const row = await encodeMobileTaskCommandRow(pauseCmd);
  const writes = [];
  const unchanged = state({ workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 1 }] });
  const host = hostWith(unchanged, {
    hive_lark_list: () => listPayload([row]),
    hive_lark_write: (args) => { writes.push(args); return JSON.stringify({ ok: true }); },
    set_work_order_status: () => unchanged,
    get_manager_state: () => unchanged,
  });
  const result = await processMobileFeishuTaskCommands(host, { nowMs: NOW });
  assert.equal(result.readbackFailed, 1);
  assert.equal(writes.length, 0);
});

test("移动任务入口渲染暂停/撤销/审批核验入口，并明示飞书不能替代 iOS 原生交互", () => {
  clearStorage();
  const html = renderMobileTaskBridgeSection(approvalState());
  assert.match(html, /手机任务审批与交接/);
  assert.match(html, /data-mobile-task-action="pause"/);
  assert.match(html, /data-mobile-task-action="revoke"/);
  assert.match(html, /data-mobile-task-verify/);
  assert.match(html, /飞书只作指令传输/);
  assert.match(html, /不能替代 iOS/);
  assert.equal(mobileTaskDeviceId(approvalState()), "mac");
});

test("飞书核销必须与同一指令字段一致，伪造异字段回执不得压制执行", async () => {
  clearStorage();
  const approved = approvalState({
    approvalActions: [{ ...approvalState().approvalActions[0], status: "decision_sent", protocolStatus: 200 }],
    groupChats: [{ id: "g1", messages: [{ id: "m1", role: "assistant", status: "streaming", pendingApproval: null }] }],
  });
  let mutations = 0;
  const host = hostWith(approvalState(), {
    resolve_group_approval: () => { mutations += 1; return approved; },
    hive_lark_write: () => JSON.stringify({ ok: true }),
  });
  const cmd = command({ commandId: "cmd-mismatched-ack" });
  const commandRow = await encodeMobileTaskCommandRow(cmd);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalMobileTaskCommandJson(cmd)));
  const fp = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const badAckRow = await p.encodeMobileTaskAckRow({
    schema: "prism-mobile-task-ack-v1",
    commandId: cmd.commandId,
    commandFingerprint: fp,
    taskId: "wo-other",
    action: "reject",
    targetDeviceId: "mac",
    outcome: "applied",
    reason: "伪造异字段核销",
    atMs: NOW,
  });
  host.invoke = ((orig) => async (cmdName, args) => {
    if (cmdName === "hive_lark_list") return listPayload([commandRow, badAckRow]);
    return orig(cmdName, args);
  })(host.invoke);
  const result = await processMobileFeishuTaskCommands(host, { nowMs: NOW });
  assert.equal(result.applied, 1);
  assert.equal(mutations, 1, "异字段回执不得让真实指令被误判已处理");
});

test("移动回执跨端校验一致：空原因或非法读回哈希不得通过", async () => {
  clearStorage();
  const ack = {
    schema: "prism-mobile-task-ack-v1",
    commandId: "cmd1",
    commandFingerprint: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    taskId: "wo1",
    action: "pause",
    targetDeviceId: "mac",
    outcome: "applied",
    reason: "",
    atMs: NOW,
  };
  await assert.rejects(p.encodeMobileTaskAckRow(ack), /原因|reason/);
  await assert.rejects(p.encodeMobileTaskAckRow({ ...ack, reason: "已核验", readbackHash: "BAD" }), /哈希|readback/);
});

test("生产接线：移动 Me 页、原生审批点击与 hive_lark 校验都接入同一模块", () => {
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  const hive = readFileSync(new URL("../src-tauri/src/hive_lark.rs", import.meta.url), "utf8");
  assert.match(main, /renderMobileTaskBridgeSection\(state\)/);
  assert.match(main, /bindMobileTaskBridge\(/);
  assert.match(main, /pollMobileTaskBridge\(/);
  assert.match(main, /function resolveGroupApprovalDecision\([\s\S]*?isMobilePlatform\(state\.platform\)[\s\S]*?submitNativeMobileApprovalDecision/);
  assert.match(main, /function resolveDirectApprovalDecision\([\s\S]*?isMobilePlatform\(state\.platform\)[\s\S]*?submitNativeMobileApprovalDecision/);
  assert.match(main, /resolveGroupApprovalDecision\(\s*state,\s*state\.activeGroupId,[\s\S]{0,240}?inputText/);
  assert.match(main, /resolveDirectApprovalDecision\(\s*state,\s*activeDirectPid,\s*activeCueUuid,\s*msgId,\s*decision/);
  assert.match(main, /if \(isMobilePlatform\(state\.platform\)\) \{[\s\S]{0,260}?bindMobileTaskBridge\(mobileTaskBridgeRoot, mobileTaskCtx\)[\s\S]{0,160}?pollMobileTaskBridge\(mobileTaskCtx\)/);
  assert.equal((main.match(/resolveGroupApprovalDecision\(/g) || []).length, 3, "helper定义+两个群审批真实调用点");
  assert.equal((main.match(/resolveDirectApprovalDecision\(/g) || []).length, 2, "helper定义+直聊审批真实调用点");
  assert.match(hive, /实验室-移动任务指令/);
  assert.match(hive, /实验室-移动任务回执/);
  assert.match(hive, /fn validate_mobile_task_write_fields/);
  assert.match(hive, /validate_task_event_write_fields\(&v\)\?;/);
});

test("H05：审批持有证据缺设备时不得执行或恢复，必须 fail-closed", async () => {
  clearStorage();
  const base = approvalState();
  const st = {
    ...base,
    approvalActions: [{ ...base.approvalActions[0], deviceId: "" }],
  };
  const host = hostWith(st);
  const result = await executeMobileTaskCommand(host, command(), { nowMs: NOW });
  assert.equal(result.invoked, false);
  assert.equal(result.status, "rejected");
  assert.match(result.reason, /持有证据|持有设备|设备证据/);
  assert.equal(host.calls.some(([cmd]) => cmd.startsWith("resolve_")), false, "缺持有证据不得发送审批决策");
});

test("H05：工单已进入新代次而审批动作缺同代次证据时按旧端恢复拒绝", async () => {
  clearStorage();
  const base = approvalState();
  const action = { ...base.approvalActions[0] };
  delete action.workEpoch;
  const st = {
    ...base,
    workOrders: [{ ...base.workOrders[0], workEpoch: "epoch-new" }],
    approvalActions: [action],
  };
  const host = hostWith(st);
  const result = await executeMobileTaskCommand(host, command(), { nowMs: NOW });
  assert.equal(result.invoked, false);
  assert.equal(result.status, "stale_holder");
  assert.match(result.reason, /代次|持有证据/);
  assert.equal(host.calls.some(([cmd]) => cmd.startsWith("resolve_")), false);
});

test("H05：暂停/恢复恢复时缺持有设备证据不得继续写工单", async () => {
  clearStorage();
  const base = approvalState();
  const st = {
    ...base,
    approvalActions: [{ ...base.approvalActions[0], deviceId: "" }],
  };
  const host = hostWith(st);
  const result = await executeMobileTaskCommand(host, command({ action: "pause", approvalId: undefined, actionKey: undefined, decision: undefined, route: undefined }), { nowMs: NOW });
  assert.equal(result.invoked, false);
  assert.equal(result.status, "rejected");
  assert.match(result.reason, /持有证据|持有设备|设备证据/);
  assert.equal(host.calls.some(([cmd]) => cmd === "set_work_order_status"), false);
});

test("H05：暂停/恢复恢复时持单证据缺同代次也不得写工单", async () => {
  clearStorage();
  const base = approvalState();
  const action = { ...base.approvalActions[0] };
  delete action.workEpoch;
  const st = {
    ...base,
    workOrders: [{ ...base.workOrders[0], workEpoch: "epoch-new" }],
    approvalActions: [action],
  };
  const host = hostWith(st);
  const result = await executeMobileTaskCommand(host, command({ action: "pause", approvalId: undefined, actionKey: undefined, decision: undefined, route: undefined }), { nowMs: NOW });
  assert.equal(result.invoked, false);
  assert.equal(result.status, "stale_holder");
  assert.match(result.reason, /代次|持有证据/);
  assert.equal(host.calls.some(([cmd]) => cmd === "set_work_order_status"), false);
});
