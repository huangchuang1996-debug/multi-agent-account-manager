import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

async function load(entry) {
  const b = await build({
    stdin: { contents: `export * from "./${entry}";`, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    plugins: [{
      name: "stub-ui-team",
      setup(api) {
        api.onResolve({ filter: /prism-ui$/ }, () => ({ path: "prism-ui", namespace: "stub" }));
        api.onResolve({ filter: /prism-team$/ }, () => ({ path: "prism-team", namespace: "stub" }));
        api.onResolve({ filter: /\/types$/ }, () => ({ path: "types", namespace: "stub" }));
        api.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
          if (args.path === "prism-team") {
            return { contents: `export function teamGate(s){return {teamMode:!!s?.settings?.teamModeEnabled, canAdmin:true};}`, loader: "js" };
          }
          return { contents: "export {}", loader: "js" };
        });
      },
    }],
  });
  return import("data:text/javascript;base64," + Buffer.from(b.outputFiles[0].contents).toString("base64"));
}

const store = new Map();
function resetStore() {
  store.clear();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
  globalThis.document = { querySelector: () => null };
}
resetStore();

const mobile = await load("src/prism-mobile-task-bridge.ts");
const projects = await load("src/prism-project-sync.ts");
const ops = await load("src/prism-ops-status-sync.ts");

const NOW = 1_770_000_000_000;
const pauseState = {
  platform: "windows",
  localDeviceId: "win-a",
  settings: { webdav: { syncDeviceId: "win-a" }, teamModeEnabled: false },
  workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 1 }],
  approvalGrants: [], approvalActions: [], approvalEvents: [], groupChats: [], cueDirectChats: [],
};

function hostWith(initial) {
  let current = initial;
  const calls = [];
  return {
    calls,
    getState: () => current,
    setState: (n) => { current = n; },
    invoke: async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === "get_manager_state") return current;
      if (cmd === "set_work_order_status") {
        current = {
          ...current,
          workOrders: current.workOrders.map((o) => o.id === args.id ? { ...o, status: args.status, updatedAtMs: NOW } : o),
        };
        return current;
      }
      return current;
    },
  };
}

function pauseCommand() {
  return mobile.makeMobileTaskCommand({
    taskId: "wo1", action: "pause", source: "mobile_native",
    ownerKey: "local:win-a", actorDeviceId: "win-a", targetDeviceId: "win-a",
    issuedAtMs: NOW - 1000, expiresAtMs: NOW + 3_600_000,
  });
}

test("C24-D01 核销日志损坏后重放不得再次执行", async () => {
  resetStore();
  mobile.resetMobileTaskBridgeForTest();
  const host = hostWith(pauseState);
  const cmd = pauseCommand();
  const first = await mobile.executeMobileTaskCommand(host, cmd, { nowMs: NOW });
  assert.equal(first.status, "applied");
  assert.equal(host.calls.filter((c) => c[0] === "set_work_order_status").length, 1);
  const journalKey = [...store.keys()].find((k) => String(k).includes("mobileTaskBridge.journal"));
  assert.ok(journalKey);
  store.set(journalKey, "{not-json");
  host.setState({ ...pauseState, workOrders: [{ id: "wo1", status: "in_progress", updatedAtMs: 2 }] });
  const replay = await mobile.executeMobileTaskCommand(host, cmd, { nowMs: NOW + 10 });
  assert.equal(replay.status, "error");
  assert.match(replay.reason, /核销日志损坏/);
  assert.equal(replay.invoked, false);
  assert.equal(host.calls.filter((c) => c[0] === "set_work_order_status").length, 1, "损坏日志不得重放暂停");
  const resumed = await mobile.resumeMobileTaskCommands(host, { nowMs: NOW + 20 });
  assert.equal(resumed.retried, 0);
  assert.equal(host.calls.filter((c) => c[0] === "set_work_order_status").length, 1);
});

test("C24-D01 核销日志未落盘不得执行业务写入", async () => {
  resetStore();
  mobile.resetMobileTaskBridgeForTest();
  const host = hostWith(pauseState);
  const origSet = localStorage.setItem.bind(localStorage);
  localStorage.setItem = (k, v) => {
    if (!String(k).includes("journal")) origSet(k, v);
  };
  const result = await mobile.executeMobileTaskCommand(host, pauseCommand(), { nowMs: NOW });
  localStorage.setItem = origSet;
  assert.equal(result.invoked, false);
  assert.equal(result.status, "error");
  assert.match(result.reason, /核销日志不可写/);
  assert.equal(host.calls.filter((c) => c[0] === "set_work_order_status").length, 0);
});

test("C24-D01 手动同步被等待期改动打断后，排队自动同步必须补跑", async () => {
  resetStore();
  const notices = [];
  const state = { localDeviceId: "win-a", settings: { teamModeEnabled: false } };
  const key = (s) => JSON.stringify(["prism.projects.v2", s.localDeviceId, null]);
  const board = { projects: [{ id: "a", title: "项目a", goal: "完成", groups: ["a"], orders: ["a1"], updated: 1, archived: false }], dependencies: [] };
  store.set(key(state), JSON.stringify({ ...board, maintenance: [] }));
  let remote = { data: { projects: [], dependencies: [] }, revision: 1, channel: "admin" };
  let release;
  const gate = new Promise((r) => { release = r; });
  let gets = 0;
  const invoke = async (_name, { upload }) => {
    if (!upload && ++gets === 1) await gate;
    if (!upload) return structuredClone(remote);
    remote = { data: structuredClone(upload.data), revision: upload.revision + 1, channel: remote.channel };
    return { channel: remote.channel, revision: remote.revision };
  };
  const ctx = { invoke, getState: () => state, notice: (t) => notices.push(t), rerender: () => {} };
  const read = () => JSON.parse(store.get(key(state)));
  const manual = projects.syncProjects(ctx, state, key, read, false, 10, 0);
  await Promise.resolve();
  const edited = read();
  edited.projects[0].title = "等待期改名";
  store.set(key(state), JSON.stringify(edited));
  void projects.syncProjects(ctx, state, key, read, true, 10, 0);
  release();
  await manual;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(remote.data.projects[0]?.title, "等待期改名");
  assert.equal(read().synced.revision, remote.revision);
});

test("C24-D01 Mac 离线时两 Windows 端可独立合并已有业务事实", () => {
  const winA = {
    entries: [{ key: "s1|抖音来客|collection", generation: 2, state: "active", at: 10, executor: "win-a" }],
    receipts: [{ receiptId: "r-a", orderId: "o1", at: 10 }],
  };
  const winB = {
    entries: [{ key: "s2|美团|collection", generation: 1, state: "submitted", at: 11, executor: "win-b" }],
    receipts: [{ receiptId: "r-b", orderId: "o2", at: 11 }],
  };
  const merged = ops.mergeOpsStatus({ entries: [], receipts: [] }, winA, winB);
  assert.equal(merged.entries.length, 2);
  assert.equal(merged.receipts.length, 2);
  const reverse = ops.mergeOpsStatus({ entries: [], receipts: [] }, winB, winA);
  assert.deepEqual(ops.projectOpsStatus(reverse), ops.projectOpsStatus(merged));
  const projectsMerged = projects.mergeProjects(
    { projects: [], dependencies: [] },
    { projects: [{ id: "wa", title: "WinA", goal: "续行", groups: ["g"], orders: ["o-a"], updated: 2, archived: false }], dependencies: [] },
    { projects: [{ id: "wb", title: "WinB", goal: "续行", groups: ["g"], orders: ["o-b"], updated: 3, archived: false }], dependencies: [] },
  );
  assert.deepEqual(projectsMerged.projects.map((p) => p.id).sort(), ["wa", "wb"]);
});

test("C24-D01 撤销优先且旧代次不得覆盖新状态", () => {
  const base = { projects: [{ id: "a", title: "项目a", goal: "完成", groups: ["a"], orders: ["a1"], updated: 1, archived: false }], dependencies: [] };
  const edited = structuredClone(base); edited.projects[0].title = "离线继续编辑";
  const withdrawn = structuredClone(base); withdrawn.projects[0].archived = true;
  const merged = projects.mergeProjectsDetailed(base, edited, withdrawn);
  assert.equal(merged.board.projects[0].archived, true);
  const newer = { key: "s1|抖音来客|collection", generation: 5, state: "sealed", at: 50 };
  const stale = { key: "s1|抖音来客|collection", generation: 3, state: "active", at: 90 };
  const unit = ops.projectOpsStatus(ops.mergeOpsStatus({ entries: [], receipts: [] }, { entries: [newer], receipts: [] }, { entries: [stale], receipts: [] }))[0];
  assert.equal(unit.generation, 5);
  assert.equal(unit.state, "sealed");
});

test("C24-D01 同步上传体不含附件原文或登录资料", () => {
  const dirty = {
    key: "s1|抖音来客|collection", generation: 1, state: "active", at: 1,
    attachment: "合同.pdf", cookie: "sid", token: "abc",
  };
  const clean = ops.normalizeStatus({ entries: [dirty], receipts: [] }).entries[0];
  const wire = JSON.stringify(clean);
  for (const bad of ["合同.pdf", "sid", "abc", "attachment", "cookie", "token"]) {
    assert.equal(wire.includes(bad), false, bad);
  }
});
