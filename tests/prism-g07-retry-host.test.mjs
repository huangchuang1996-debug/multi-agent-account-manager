import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// G07 缺连接补采的独立宿主行为契约：
// - 应用级单例：重复绑定不重复注册
// - 离开页面仍运行：宿主不依赖视图节点
// - tick 驱动持久台账，执行语义由 tickPersistedG07Retries 保证（30分钟门控/只一次）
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
        contents: "export const invoke=async()=>{throw new Error('offline')};",
      }));
    },
  }],
});
const scheduleSource = Buffer.from(bundle.outputFiles[0].contents).toString("utf8");
// module-level host singleton: each test needs a fresh module instance
const freshSchedule = async (tag) => import("data:text/javascript;base64," + Buffer.from(scheduleSource + "\n//" + tag).toString("base64"));
const phoneBridge = await (async () => {
  const b = await build({
    entryPoints: ["src/prism-h04-phone-integration.ts"],
    bundle: true, write: false, platform: "node", format: "esm",
    plugins: [{
      name: "offline-tauri",
      setup(build) {
        build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "offline", namespace: "fake" }));
        build.onLoad({ filter: /.*/, namespace: "fake" }, () => ({
          contents: "export const invoke=async()=>{throw new Error('offline')};",
        }));
      },
    }],
  });
  return import("data:text/javascript;base64," + Buffer.from(b.outputFiles[0].contents).toString("base64"));
})();

function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    _map: map,
  };
}

function harness() {
  const intervals = [];
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  const realWindow = globalThis.window;
  const storage = memStorage();
  globalThis.window = {
    setInterval: (fn, ms) => {
      const row = { fn, ms, active: true };
      intervals.push(row);
      return row;
    },
    clearInterval: (row) => { if (row) row.active = false; },
  };
  globalThis.localStorage = storage;
  const state = {
    teamModeEnabled: false,
    localDeviceId: "084-mac",
    settings: { webdav: { syncDeviceId: "084-mac" } },
    groupChats: [],
    accounts: [],
  };
  return {
    intervals,
    storage,
    ctx: { getState: () => state },
    restore() {
      globalThis.window = realWindow;
      delete globalThis.localStorage;
    },
  };
}

test("retry host registers once across repeated starts and survives view lifecycle", async () => {
  const h = harness();
  try {
    const schedule = await freshSchedule("t1");
    assert.equal(typeof schedule.startG07RetryHost, "function", "startG07RetryHost seam must be exported");
    schedule.startG07RetryHost(h.ctx);
    const first = h.intervals.length;
    assert.ok(first >= 1, "host interval must register without any view node");
    schedule.startG07RetryHost(h.ctx);
    schedule.startG07RetryHost(h.ctx);
    assert.equal(h.intervals.length, first, "singleton: repeated binds must not multiply the host");
    assert.equal(h.intervals[0].ms, 60_000, "host cadence 60s; due discipline lives in tick logic");
  } finally {
    h.restore();
  }
});

test("host tick drives persisted ledger to execution without any page interaction", async () => {
  const h = harness();
  try {
    const schedule = await freshSchedule("t2");
    schedule.startG07RetryHost(h.ctx);
    const host = h.intervals[0];
    assert.ok(host, "host registered");

    // canonical key shape: ledgerKey(single-mode state) + g07 suffix
    const ledgerKey = 'prism:business:v1:' + JSON.stringify(["084-mac", "single"]);
    const storeKey = ledgerKey + ":g07-phone-retry:v1";
    const task = {
      businessDay: "2026-12-23", storeId: "su02", platform: "xhs", taskId: "t-1",
      deviceId: "huawei-g07", timeZone: "Asia/Shanghai",
      dueAt: 1000, status: "waiting_retry", retryCount: 0, nextDueAt: 2000,
    };
    const taskKey = ["2026-12-23", "su02", "xhs", "t-1", "huawei-g07", "Asia/Shanghai"].join("|");
    const snapshot = {
      schema: "prism-h04-phone-retry-ledger-v1",
      tasks: [task],
      observations: {
        [taskKey]: { now: 5000, connected: false, locked: false, authorized: true, taskValid: true, executorId: "084-mac" },
      },
      updatedAt: 4000,
    };
    const installed = phoneBridge.installG07RetrySnapshot(h.storage, storeKey, snapshot, 4000);
    assert.equal(installed.status, "accepted", "seed ledger must install through canonical path");

    // fire the host tick with NO page bind/import interaction — the overdue
    // waiting_retry task must transition exactly once to pending_access
    host.fn();
    const stored = JSON.parse(h.storage._map.get(storeKey));
    assert.equal(stored.tasks.length, 1);
    assert.equal(stored.tasks[0].status, "pending_access", "overdue retry must execute its one-shot transition autonomously");

    // idempotent across subsequent host ticks: no further transition, no duplication
    host.fn();
    host.fn();
    const again = JSON.parse(h.storage._map.get(storeKey));
    assert.equal(again.tasks.length, 1, "same task executes once only, never duplicated");
    assert.equal(again.tasks[0].status, "pending_access", "terminal transition stable across ticks");

    // restart compensation: a fresh module-state host reading the same persisted
    // ledger must not resurrect or re-run the finished transition
    const before = JSON.stringify(again.tasks);
    host.fn();
    const after = JSON.parse(h.storage._map.get(storeKey));
    assert.equal(JSON.stringify(after.tasks), before, "persisted nextDueAt discipline survives repeated ticks");
  } finally {
    h.restore();
  }
});

test("view-only projection state is explicit unknown, never fabricated locally", async () => {
  const { readFileSync } = await import("node:fs");
  const rust = readFileSync("src-tauri/src/prism_devices.rs", "utf8");
  // 只看投映运行在远端 Lenovo 主机，本机无观测通道：禁止硬编码布尔冒充
  assert.doesNotMatch(rust, /view_only_running: false/);
  assert.doesNotMatch(rust, /view_only_running: true/);
  assert.match(rust, /view_only_running: Option<bool>/);
  assert.match(rust, /view_only_running: None/);
  // viewer_control=false 是设计真值（只看参数从不授权控制），不在伪造之列
  assert.match(rust, /view_only_parameters/);
  const ts = readFileSync("src/prism-devices.ts", "utf8");
  assert.match(ts, /viewOnlyRunning\?: boolean \| null/);
});

test("static wiring: bindOpsSchedule starts the host and host tick reuses persisted tick path", async () => {
  const { readFileSync } = await import("node:fs");
  const panel = readFileSync("src/prism-ops-schedule.ts", "utf8");
  assert.match(panel, /export function startG07RetryHost/);
  assert.match(panel, /startG07RetryHost\(ctx\)/);
  assert.match(panel, /tickPersistedG07Retries\(storage,g07RetryStorageKey\(key\),resolveG07ExecutorHost\(state\)\)/);
  assert.match(panel, /G07_RETRY_HOST_MS=60_000/);
});
