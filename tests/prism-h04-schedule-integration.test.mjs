import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/prism-ops-schedule.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  plugins: [{
    name: "offline-tauri",
    setup(build) {
      build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "offline", namespace: "fake" }));
      build.onLoad({ filter: /.*/, namespace: "fake" }, () => ({
        contents: "export const invoke=(...args)=>globalThis.mockInvoke(...args);",
      }));
    },
  }],
});
const schedule = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const tick = async () => {
  for (let i = 0; i < 4; i += 1) await new Promise((done) => setImmediate(done));
};

function memoryStorage() {
  const rows = new Map();
  return {
    rows,
    getItem(key) { return rows.has(key) ? rows.get(key) : null; },
    setItem(key, value) { rows.set(key, String(value)); },
    removeItem(key) { rows.delete(key); },
  };
}

test("H04 调度调用链：补采台账经 bindOpsSchedule 校验、持久化、拒绝畸形输入", async () => {
  const nodes = new Map();
  const node = {
    className: "",
    innerHTML: "",
    isConnected: true,
    querySelector(sel) {
      if (sel === "details") return null;
      if (!nodes.has(sel)) nodes.set(sel, { hidden: false, disabled: false, appendChild() {}, querySelector: () => null });
      return nodes.get(sel);
    },
    appendChild() {},
  };
  const previousDocument = globalThis.document;
  const previousLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = memoryStorage();
  globalThis.localStorage = storage;
  globalThis.document = {
    querySelector: (sel) => sel === "[data-ops-schedule]" ? node : null,
    createElement: () => ({ appendChild() {}, querySelector: () => null, remove() {} }),
  };
  globalThis.mockInvoke = async () => ({
    enabled: false,
    splitSeats: false,
    summary: "离线测试",
    takeovers: [],
    coverage: "",
    coverageRisk: [],
  });
  const state = {
    localDeviceId: "084",
    settings: { teamModeEnabled: false, mcpServers: [] },
    accounts: [],
    toolRegistry: [],
  };
  try {
    schedule.bindOpsSchedule({
      getState: () => state,
      invoke: globalThis.mockInvoke,
      notice() {},
    });
    await tick();
    const input = node.querySelector("[data-g07-ledger]");
    const importButton = nodes.get("[data-g07-import]");
    const importStatus = node.querySelector("[data-g07-import-status]");
    assert.ok(input, "调度面板必须暴露补采台账输入");
    assert.equal(typeof importButton.onclick, "function");

    input.value = JSON.stringify({ schema: "wrong", tasks: [], observations: {} });
    importButton.onclick();
    assert.match(importStatus.textContent, /schema 不符/);
    assert.equal([...storage.rows.keys()].filter((key) => key.includes("g07-phone-retry")).length, 0, "畸形台账不得写入");

    const now = Date.now();
    const task = {
      businessDay: "2026-12-22",
      storeId: "S1",
      platform: "大众点评",
      taskId: "task-h04-schedule",
      deviceId: "mate50-hash",
      timeZone: "Asia/Shanghai",
      dueAt: now,
      status: "scheduled",
      retryCount: 0,
    };
    const businessKey = [task.businessDay, task.storeId, task.platform, task.taskId, task.deviceId, task.timeZone].join("|");
    input.value = JSON.stringify({
      schema: "prism-h04-phone-retry-ledger-v1",
      tasks: [task],
      observations: {
        [businessKey]: {
          now,
          connected: false,
          locked: false,
          authorized: true,
          taskValid: true,
          executorId: "084",
        },
      },
    });
    importButton.onclick();
    assert.match(importStatus.textContent, /已纳入 1 项补采任务/);
    const retryKey = `prism:business:v1:${JSON.stringify(["084", "single"])}:g07-phone-retry:v1`;
    const persisted = JSON.parse(storage.rows.get(retryKey));
    assert.equal(persisted.schema, "prism-h04-phone-retry-ledger-v1");
    assert.equal(persisted.tasks.length, 1);
    assert.equal(persisted.tasks[0].taskId, "task-h04-schedule");
    assert.equal(persisted.tasks[0].status, "waiting_retry");
    assert.equal(typeof persisted.tasks[0].nextDueAt, "number");
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (!previousLocalStorageDescriptor) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, "localStorage", previousLocalStorageDescriptor);
  }
});
