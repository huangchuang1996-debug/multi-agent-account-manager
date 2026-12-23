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

    // G07-R1 契约更新：导入观测随时间陈旧。无观察者重观测时，
    // 宿主不得把陈旧快照当证据做终结——必须保持等待并明示阻塞。
    // （新鲜观测驱动的一次性迁移见 R1 系列用例）
    await host.fn();
    const stored = JSON.parse(h.storage._map.get(storeKey));
    assert.equal(stored.tasks.length, 1);
    assert.equal(stored.tasks[0].status, "waiting_retry", "stale observation must not drive any transition");

    // idempotent across subsequent host ticks: no transition, no fabrication
    await host.fn();
    await host.fn();
    const again = JSON.parse(h.storage._map.get(storeKey));
    assert.equal(again.tasks.length, 1, "same task, never duplicated");
    assert.equal(again.tasks[0].status, "waiting_retry", "still honestly waiting for fresh evidence");

    // 持久台账未被伪造成交：观测时间戳保持导入原值
    assert.equal(again.observations[taskKey].now, 5000, "stale observation left untouched, no fabricated refresh");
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
  assert.match(panel, /tickPersistedG07Retries\(storage,storeKey,executorId,now\)/);
  assert.match(panel, /createG07RetryDeviceObserver/);
  assert.match(panel, /G07_HOSTS\.controller&&g07RetryHostObserver/, "re-observation is controller-only");
  assert.match(panel, /G07_RETRY_HOST_MS=60_000/);
});


// ---------- G07-R1 评审回归：时钟推进/真实宿主重启/无页面/跨进程 ----------

function clockHarness() {
  const h = harness();
  let now = 0;
  const realNow = Date.now;
  Date.now = () => now;
  return {
    ...h,
    setNow: (v) => { now = v; },
    getNow: () => now,
    restore() { Date.now = realNow; h.restore(); },
  };
}

const R1 = {
  day: "2026-12-23", store: "su02", platform: "xhs", taskId: "t-r1",
  device: "huawei-g07", tz: "Asia/Shanghai",
};
const r1TaskKey = [R1.day, R1.store, R1.platform, R1.taskId, R1.device, R1.tz].join("|");
const r1LedgerKey = 'prism:business:v1:' + JSON.stringify(["084-mac", "single"]);
const r1StoreKey = r1LedgerKey + ":g07-phone-retry:v1";

function seedR1Ledger(storage, extraTask = {}, obsOverrides = {}) {
  const task = {
    businessDay: R1.day, storeId: R1.store, platform: R1.platform, taskId: R1.taskId,
    deviceId: R1.device, timeZone: R1.tz,
    dueAt: 1000, status: "waiting_retry", retryCount: 0, nextDueAt: 1805000,
    ...extraTask,
  };
  const snapshot = {
    schema: "prism-h04-phone-retry-ledger-v1",
    tasks: [task],
    observations: {
      [r1TaskKey]: { now: 5000, connected: false, locked: false, authorized: true, taskValid: true, executorId: "084-mac", ...obsOverrides },
    },
    updatedAt: 4000,
  };
  return phoneBridge.installG07RetrySnapshot(storage, r1StoreKey, snapshot, 4000);
}

function observerHarness() {
  const calls = [];
  return {
    calls,
    // behavior: "disconnect" | "restore" | "unavailable" | (task)=>...
    make(behavior) {
      return async (task) => {
        calls.push({ task: task.taskId, at: Date.now() });
        if (behavior === "unavailable") return null;
        const connected = behavior === "restore";
        // 生产观察者语义：继承既有授权/有效性，刷新连接/锁屏/屏幕实证。
        // G07-R2：连接恢复的正例必须携带真实观测齐备证据（解锁+黑屏），
        // 未知锁态阻塞的反向契约由 R2 系列用例专门覆盖。
        return {
          now: Date.now(), connected,
          locked: connected ? false : null,
          displayOn: connected ? false : null,
          authorized: true, taskValid: true, executorId: "084-mac",
        };
      };
    },
  };
}

test("R1 repro: clock advance without reimport must not strand retry in wait forever", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("r1-clock");
    const obs = observerHarness();
    schedule.startG07RetryHost(h.ctx, { observe: obs.make("disconnect") });
    const host = h.intervals[0];
    assert.ok(host, "host registered");
    assert.equal(seedR1Ledger(h.storage).status, "accepted");

    h.setNow(5000);
    await host.fn();
    let stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "waiting_retry", "not yet due: still waiting");
    assert.equal(obs.calls.length, 0, "not due: observer must not be probed early");

    h.setNow(1805000);
    await host.fn();
    stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(obs.calls.length, 1, "at due: exactly one fresh observation attempt");
    assert.equal(stored.tasks[0].status, "pending_access",
      "due + fresh disconnected observation -> terminal pending_access, never infinite retry");

    h.setNow(1865000);
    await host.fn();
    h.setNow(3605000);
    await host.fn();
    stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "pending_access", "terminal stable across later ticks");
    assert.equal(obs.calls.length, 1, "terminal tasks are never re-observed or re-dispatched");
  } finally {
    h.restore();
  }
});

test("R1 restored connection: exactly one real dispatch with receipt, no replay", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("r1-restore");
    const obs = observerHarness();
    const exec = executorHarness();
    schedule.startG07RetryHost(h.ctx, { observe: obs.make("restore"), execute: exec.execute });
    const host = h.intervals[0];
    assert.equal(seedR1Ledger(h.storage).status, "accepted");

    h.setNow(1805000);
    await host.fn();
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "running", "restored connection at due -> dispatch");
    assert.equal(stored.tasks[0].retryCount, 1, "the one allowed retry consumed");
    assert.equal(stored.tasks[0].executorId, "084", "controller claims execution");
    // 观测必须被刷新为到期时刻的实证，不允许沿用 5000 的陈旧记录
    assert.equal(stored.observations[r1TaskKey].now, 1805000, "fresh observation persisted, no stale replay");

    await host.fn();
    await host.fn();
    const again = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(again.tasks[0].status, "running", "no duplicate dispatch while running");
    assert.equal(obs.calls.length, 1, "no re-observation after dispatch");
  } finally {
    h.restore();
  }
});

test("R1 unavailable observation explicitly blocked, never fabricated, recovers honestly", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("r1-blocked");
    const gate = { behavior: "unavailable" };
    const obs = observerHarness();
    const observe = (task) => obs.make(gate.behavior)(task);
    schedule.startG07RetryHost(h.ctx, { observe });
    const host = h.intervals[0];
    assert.equal(seedR1Ledger(h.storage).status, "accepted");

    h.setNow(1805000);
    await host.fn();
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "waiting_retry",
      "unavailable observation: task must wait for honest evidence, not terminal, not dispatch");

    // 观测恢复后，同一到期任务按真实连接执行一次
    gate.behavior = "restore";
    h.setNow(1805000 + 60_000);
    await host.fn();
    const recovered = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(recovered.tasks[0].status, "running", "recovered observation enables the one dispatch");
  } finally {
    h.restore();
  }
});

test("R1 stale replay forbidden: no observer at all -> explicit blocked, not silent eternal wait", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("r1-nostale");
    schedule.startG07RetryHost(h.ctx); // 无观察者：宿主不得拿陈旧导入冒充新鲜证据
    const host = h.intervals[0];
    assert.equal(seedR1Ledger(h.storage).status, "accepted");

    h.setNow(1805000);
    const result = await host.fn();
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "waiting_retry", "still waiting: no fabrication either way");
    assert.equal(stored.observations[r1TaskKey].now, 5000, "stale imported observation left untouched");
    // 关键：回执必须明示阻塞而非静默 wait——评审复现的静默卡死即此分歧
    const receipts = result?.receipts ?? [];
    const mine = receipts.find((r) => r.key === r1TaskKey) ?? receipts[0];
    assert.ok(mine, "tick must produce a receipt for the due task");
    assert.notEqual(mine.action, "wait", "past-due task may not report wait — that is the silent stranding");
    assert.match(String(mine.action + " " + mine.reason), /观测|observation|blocked/i,
      "receipt must explicitly surface the observation blockage");
  } finally {
    h.restore();
  }
});

test("R1 cold start without ops panel: host alone drives due retry to execution", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("r1-coldstart");
    const obs = observerHarness();
    // 冷启动路径：从不调用 bindOpsSchedule，宿主独立存在
    schedule.startG07RetryHost(h.ctx, { observe: obs.make("restore") });
    assert.equal(seedR1Ledger(h.storage).status, "accepted");
    h.setNow(1805000);
    await h.intervals[0].fn();
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "running", "cold-start host executes without any page");
  } finally {
  h.restore();
  }
});

test("R1 actual host restart: fresh module on same ledger never duplicates dispatch", async () => {
  const h = clockHarness();
  try {
    const first = await freshSchedule("r1-boot1");
    const obs = observerHarness();
    first.startG07RetryHost(h.ctx, { observe: obs.make("restore"), execute: executorHarness().execute });
    assert.equal(seedR1Ledger(h.storage).status, "accepted");
    h.setNow(1805000);
    await h.intervals[0].fn();
    let stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "running", "first boot dispatches");
    assert.equal(obs.calls.length, 1);

    // 真实重启语义：全新模块实例（模块级单例与会话缓存归零），
    // 同一持久台账同一存储——重启后宿主不得重跑已领取的派发
    const intervalCountBefore = h.intervals.length;
    const second = await freshSchedule("r1-boot2");
    const obs2 = observerHarness();
    second.startG07RetryHost(h.ctx, { observe: obs2.make("restore"), execute: executorHarness().execute });
    assert.ok(h.intervals.length > intervalCountBefore, "restart registers a fresh host interval");
    const restartedHost = h.intervals[h.intervals.length - 1];
    await restartedHost.fn();
    await restartedHost.fn();
    stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "running", "restarted host must not duplicate the claimed dispatch");
    assert.equal(stored.tasks[0].executorId, "084", "claim preserved");
    assert.equal(obs2.calls.length, 0, "running tasks are not re-observed after restart");

    // 重启补偿正向路径：首期未完成且仍到期等待的任务，重启后按持久 nextDueAt 补做
    const h2 = clockHarness();
    try {
      const boot1 = await freshSchedule("r1-rc1");
      boot1.startG07RetryHost(h2.ctx, { observe: observerHarness().make("unavailable") });
      assert.equal(seedR1Ledger(h2.storage).status, "accepted");
      h2.setNow(1805000);
      await h2.intervals[0].fn();
      let s2 = JSON.parse(h2.storage._map.get(r1StoreKey));
      assert.equal(s2.tasks[0].status, "waiting_retry", "blocked before restart: nothing executed");

      const boot2 = await freshSchedule("r1-rc2");
      boot2.startG07RetryHost(h2.ctx, { observe: observerHarness().make("restore"), execute: executorHarness().execute });
      h2.setNow(1805000 + 60_000);
      await h2.intervals[h2.intervals.length - 1].fn();
      s2 = JSON.parse(h2.storage._map.get(r1StoreKey));
      assert.equal(s2.tasks[0].status, "running", "restart compensation: persisted due task executes after reboot");
    } finally {
      h2.restore();
    }
  } finally {
    h.restore();
  }
});

test("R1 cross-process shared ledger: 084 executes once, Lenovo never observes nor executes", async () => {
  const h = clockHarness();
  try {
    // 两个独立模块实例共享同一 storage——模拟共享同步台账的两个进程
    const p084 = await freshSchedule("r1-x-084");
    const pLenovo = await freshSchedule("r1-x-lenovo");
    const obs084 = observerHarness();
    const obsLenovo = observerHarness();
    const lenovoState = {
      teamModeEnabled: false, localDeviceId: "Lenovo-notebook",
      settings: { webdav: { syncDeviceId: "Lenovo-notebook" } }, groupChats: [], accounts: [],
    };
    p084.startG07RetryHost(h.ctx, { observe: obs084.make("restore"), execute: executorHarness().execute });
    pLenovo.startG07RetryHost({ getState: () => lenovoState }, { observe: obsLenovo.make("restore") });
    assert.equal(seedR1Ledger(h.storage).status, "accepted");

    // Lenovo 先 tick：只看——不观测、不执行、不改变任务
    h.setNow(1805000);
    const lenovoHost = h.intervals.find((row) => row !== h.intervals[0]) ?? h.intervals[1];
    await h.intervals[1].fn();
    let stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "waiting_retry", "Lenovo viewer must not consume the retry");
    assert.equal(obsLenovo.calls.length, 0, "Lenovo never probes the device");

    // 084 tick：执行一次并持久化领取
    await h.intervals[0].fn();
    stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "running", "084 dispatches");
    assert.equal(stored.tasks[0].executorId, "084");

    // Lenovo 再 tick + 084 重复 tick：不二次派发
    await h.intervals[1].fn();
    await h.intervals[0].fn();
    stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "running", "still exactly one dispatch");
    assert.equal(obs084.calls.length, 1, "084 probed exactly once");
    assert.equal(obsLenovo.calls.length, 0, "Lenovo never probed");
  } finally {
    h.restore();
  }
});

test("R1 static wiring: cold startup path starts the host outside the ops panel", async () => {
  const { readFileSync } = await import("node:fs");
  const main = readFileSync("src/main.ts", "utf8");
  assert.match(main, /startG07RetryHost/, "main.ts must wire the host at startup, not only via panel bind");
  const panel = readFileSync("src/prism-ops-schedule.ts", "utf8");
  assert.match(panel, /observe/, "host accepts a re-observation seam");
});

// ---------- G07-R2 评审回归：未知锁态阻塞/执行器消费/回执/失败恢复 ----------

// R2 语义：
// - 生产 scan 只给 locked:null——未知锁态必须等待真实观测，禁止派发
// - 解锁(locked===false实证)+黑屏(displayOn===false实证)等条件齐备才调执行器一次
// - 执行器结果必须验回执；失败显式终结不无限重试；重启不重派；人工收回不执行
// - 测试用假执行器接缝，不得实控设备

function r2ObserverHarness() {
  const calls = [];
  return {
    calls,
    make(facts) {
      return async (task) => {
        calls.push({ task: task.taskId, at: Date.now() });
        if (facts === null) return null;
        const resolved = typeof facts === "function" ? facts() : facts;
        if (resolved === null) return null;
        return {
          now: Date.now(),
          connected: resolved.connected !== false,
          locked: resolved.locked ?? null,
          ...(resolved.displayOn !== undefined ? { displayOn: resolved.displayOn } : {}),
          authorized: true,
          taskValid: true,
          executorId: "084-mac",
        };
      };
    },
  };
}

function executorHarness(behavior = "ok") {
  const calls = [];
  return {
    calls,
    execute: async (task) => {
      calls.push({ task: task.taskId, device: task.deviceId, at: Date.now() });
      if (behavior === "fail") throw new Error("mirror refused: panel not confirmed off");
      if (behavior === "garbage") return "not-a-valid-receipt";
      return { ok: true, detail: "projection started, panel off verified" };
    },
  };
}

test("R2 repro: connected with unknown lock (locked:null) must not dispatch nor execute", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("r2-repro");
    const obs = r2ObserverHarness();
    const exec = executorHarness();
    // 生产 scan 语义实证：connected=true 但 locked 永远 null
    schedule.startG07RetryHost(h.ctx, { observe: obs.make({ connected: true, locked: null }), execute: exec.execute });
    const host = h.intervals[0];
    assert.equal(seedR1Ledger(h.storage).status, "accepted");

    // 评审复现场景：到期 1805000，tickNow/obs 1865000
    h.setNow(1865000);
    const result = await host.fn();
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.notEqual(stored.tasks[0].status, "running",
      "unknown lock state must never reach running — the reproduced defect");
    assert.equal(stored.tasks[0].status, "waiting_retry",
      "unknown lock waits for real observation: not terminal, not dispatched");
    assert.equal(exec.calls.length, 0, "executor must not be invoked on unknown lock evidence");
    const receipts = result?.receipts ?? [];
    const mine = receipts.find((r) => r.key === r1TaskKey) ?? receipts[0];
    assert.match(String(mine?.action), /blocked/,
      "receipt must explicitly surface the blockage, not silent wait");
  } finally {
    h.restore();
  }
});

test("R2 unknown lock waits, then exactly one executor call when unlocked + black screen proven", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("r2-once");
    const obs = r2ObserverHarness();
    const exec = executorHarness();
    const gate = { facts: { connected: true, locked: null } };
    schedule.startG07RetryHost(h.ctx, { observe: obs.make(() => gate.facts), execute: exec.execute });
    assert.equal(seedR1Ledger(h.storage).status, "accepted");

    h.setNow(1805000);
    await host_tick(h, 0);
    let stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "waiting_retry", "unknown lock: still waiting");
    assert.equal(exec.calls.length, 0, "no execution yet");

    // 真实观测补齐：解锁 + 黑屏齐备
    gate.facts = { connected: true, locked: false, displayOn: false };
    h.setNow(1805000 + 60_000);
    await host_tick(h, 0);
    stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "running", "conditions complete -> the one dispatch");
    assert.equal(exec.calls.length, 1, "executor invoked exactly once");
    assert.equal(exec.calls[0].device, "huawei-g07", "executor receives the right device");
    // 验回执：执行证据必须持久化在台账中
    assert.ok(stored.tasks[0].executedAt > 0, "execution receipt evidence persisted on the task");

    // 后续 tick：不得重复调用执行器
    await host_tick(h, 0);
    await host_tick(h, 0);
    assert.equal(exec.calls.length, 1, "no repeated execution across later ticks");
  } finally {
    h.restore();
  }
});

test("R2 screen on or screen unknown waits; panel off completes the conditions", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("r2-screen");
    const obs = r2ObserverHarness();
    const exec = executorHarness();
    const gate = { facts: { connected: true, locked: false, displayOn: true } };
    schedule.startG07RetryHost(h.ctx, { observe: obs.make(() => gate.facts), execute: exec.execute });
    assert.equal(seedR1Ledger(h.storage).status, "accepted");

    h.setNow(1805000);
    await host_tick(h, 0);
    let stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "waiting_retry", "screen on: conditions incomplete, wait");
    assert.equal(exec.calls.length, 0);

    gate.facts = { connected: true, locked: false };
    h.setNow(1805000 + 60_000);
    await host_tick(h, 0);
    stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "waiting_retry", "screen state unknown: still wait");
    assert.equal(exec.calls.length, 0);

    gate.facts = { connected: true, locked: false, displayOn: false };
    h.setNow(1805000 + 120_000);
    await host_tick(h, 0);
    stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "running", "black screen proven: dispatch once");
    assert.equal(exec.calls.length, 1);
  } finally {
    h.restore();
  }
});

test("R2 executor failure: explicit terminal failure, no silent stuck-running, no infinite retry", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("r2-fail");
    const obs = r2ObserverHarness();
    const exec = executorHarness("fail");
    schedule.startG07RetryHost(h.ctx, { observe: obs.make({ connected: true, locked: false, displayOn: false }), execute: exec.execute });
    assert.equal(seedR1Ledger(h.storage).status, "accepted");

    h.setNow(1805000);
    const result = await host_tick(h, 0);
    let stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(exec.calls.length, 1, "the one execution was attempted");
    assert.notEqual(stored.tasks[0].status, "running",
      "failed execution must not stay fake-running");
    assert.equal(stored.tasks[0].terminalOutcome, "failed",
      "failure recovery: terminal outcome recorded honestly");

    // 不无限重试：后续 tick 不再调用执行器
    await host_tick(h, 0);
    await host_tick(h, 0);
    assert.equal(exec.calls.length, 1, "failed once: never retried indefinitely");
  } finally {
    h.restore();
  }
});

test("R2 restart dedup: fresh module on same ledger never re-invokes executor", async () => {
  const h = clockHarness();
  try {
    const first = await freshSchedule("r2-boot1");
    const obs = r2ObserverHarness();
    const exec = executorHarness();
    first.startG07RetryHost(h.ctx, { observe: obs.make({ connected: true, locked: false, displayOn: false }), execute: exec.execute });
    assert.equal(seedR1Ledger(h.storage).status, "accepted");
    h.setNow(1805000);
    await h.intervals[0].fn();
    assert.equal(exec.calls.length, 1, "first boot dispatched once");

    // 真实重启：全新模块实例+同一持久台账
    const second = await freshSchedule("r2-boot2");
    const obs2 = r2ObserverHarness();
    const exec2 = executorHarness();
    second.startG07RetryHost(h.ctx, { observe: obs2.make({ connected: true, locked: false, displayOn: false }), execute: exec2.execute });
    const restarted = h.intervals[h.intervals.length - 1];
    await restarted.fn();
    await restarted.fn();
    assert.equal(exec2.calls.length, 0, "restarted host never re-executes a claimed dispatch");
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "running", "claim preserved across restart");
  } finally {
    h.restore();
  }
});

test("R2 manual reclaim: revoked before dispatch, executor never invoked", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("r2-reclaim");
    const obs = r2ObserverHarness();
    const exec = executorHarness();
    schedule.startG07RetryHost(h.ctx, { observe: obs.make({ connected: true, locked: false, displayOn: false }), execute: exec.execute });
    // 人工收回证据随导入观测进场
    assert.equal(seedR1Ledger(h.storage, {}, { userReclaimed: true }).status, "accepted");
    h.setNow(1805000);
    await host_tick(h, 0);
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(stored.tasks[0].status, "revoked", "manual reclaim revokes the retry");
    assert.equal(exec.calls.length, 0, "executor never invoked on reclaimed task");
  } finally {
    h.restore();
  }
});

test("R2 executor receipt verified: malformed result is failure, never fake success", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("r2-garbage");
    const obs = r2ObserverHarness();
    const exec = executorHarness("garbage");
    schedule.startG07RetryHost(h.ctx, { observe: obs.make({ connected: true, locked: false, displayOn: false }), execute: exec.execute });
    assert.equal(seedR1Ledger(h.storage).status, "accepted");
    h.setNow(1805000);
    await host_tick(h, 0);
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.notEqual(stored.tasks[0].status, "running", "unverifiable receipt must not count as success");
    assert.equal(stored.tasks[0].terminalOutcome, "failed", "malformed receipt -> honest failure");
  } finally {
    h.restore();
  }
});

test("R2 static wiring: production observer reads real lock/screen via g07-observe, executor seam wired", async () => {
  const { readFileSync } = await import("node:fs");
  const panel = readFileSync("src/prism-ops-schedule.ts", "utf8");
  assert.match(panel, /g07-observe/, "production observer must use the deep observation channel for real lock state");
  assert.match(panel, /displayOn/, "screen state must flow through observation facts");
  assert.match(panel, /execute/, "host must accept an executor seam");
  const main = readFileSync("src/main.ts", "utf8");
  assert.match(main, /createG07RetryDeviceExecutor/, "production executor must be wired at bootstrap");
});

// 辅助：宿主 tick 并回传结果（host.fn 语义）
async function host_tick(h, index) {
  return h.intervals[index].fn();
}

// ============ P0（第三轮评审）：单一领取消费路径 ============
// 评审复现：面板/导入的裸 tick（src/prism-ops-schedule.ts:402 旧路径）先领取
// running 却无执行器消费——executedAt 缺失、执行器 0 次、任务假死 running。
// 修复契约：无论谁先 tick，系统收敛到恰好一次执行并持久化 executedAt；
// 重启遗留 running+无 executedAt 的未知执行态必须先核（新鲜重观测）再消费一次；
// 人工收回优先于一切恢复消费；失效观测明示阻塞；失败显式终结。

// P0 专用：同刻新鲜观测种子（评审场景 now=1865000 观测同刻齐备）
function seedP0FreshLedger(storage, extraTask = {}) {
  return seedR1Ledger(storage, extraTask, {
    now: 1865000, connected: true, locked: false, displayOn: false,
    authorized: true, taskValid: true, executorId: "084-mac",
  });
}

test("P0 repro: bare panel-tick claims first, host must still converge to exactly one execution", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("p0-race");
    const obs = r2ObserverHarness();
    const exec = executorHarness();
    schedule.startG07RetryHost(h.ctx, { observe: obs.make({ connected: true, locked: false, displayOn: false }), execute: exec.execute });
    assert.equal(seedP0FreshLedger(h.storage).status, "accepted");

    h.setNow(1865000);
    // 模拟 :402 面板/导入路径的裸 tick（无消费）——任何调用方裸 tick 都不许把系统带入假死
    const bare = phoneBridge.tickPersistedG07Retries(h.storage, r1StoreKey, "084", 1865000);
    const bareReceipts = bare?.receipts ?? [];
    const claimed = bareReceipts.some((r) => r.action === "run_retry" || r.action === "run");
    assert.ok(claimed, "bare tick claims the dispatch (the race precondition)");

    // 宿主随后两轮：必须收敛——恰好一次执行、executedAt 持久化
    await host_tick(h, 0);
    await host_tick(h, 0);
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(exec.calls.length, 1, "exactly one execution regardless of who ticked first");
    assert.ok(stored.tasks[0].executedAt > 0, "executedAt evidence persisted");
    assert.equal(stored.tasks[0].status, "running", "confirmed execution stays legitimately running");
  } finally {
    h.restore();
  }
});

test("P0 control: host-only path executes exactly once (regression control)", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("p0-control");
    const obs = r2ObserverHarness();
    const exec = executorHarness();
    schedule.startG07RetryHost(h.ctx, { observe: obs.make({ connected: true, locked: false, displayOn: false }), execute: exec.execute });
    assert.equal(seedP0FreshLedger(h.storage).status, "accepted");
    h.setNow(1865000);
    await host_tick(h, 0);
    await host_tick(h, 0);
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(exec.calls.length, 1, "host-only: exactly one execution");
    assert.ok(stored.tasks[0].executedAt > 0);
  } finally {
    h.restore();
  }
});

test("P0 restart-unknown: stranded running without executedAt is re-verified then consumed once", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("p0-stranded");
    const obs = r2ObserverHarness();
    const exec = executorHarness();
    schedule.startG07RetryHost(h.ctx, { observe: obs.make({ connected: true, locked: false, displayOn: false }), execute: exec.execute });
    // 直接种入滞留态：running、retryCount 已耗、无 executedAt——崩溃/竞态遗留的未知执行态
    assert.equal(seedP0FreshLedger(h.storage, { status: "running", retryCount: 1, executorId: "084" }).status, "accepted");

    h.setNow(1865000);
    await host_tick(h, 0);
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(obs.calls.length, 1, "restart-unknown must be re-observed first (先核), not blindly consumed");
    assert.equal(exec.calls.length, 1, "unconfirmed execution recovered exactly once");
    assert.ok(stored.tasks[0].executedAt > 0, "recovery execution evidence persisted");

    // 后续 tick 不再重复执行
    await host_tick(h, 0);
    assert.equal(exec.calls.length, 1, "no repeated execution after recovery");
    assert.equal(obs.calls.length, 1, "confirmed tasks are not re-observed");
  } finally {
    h.restore();
  }
});

test("P0 restart-unknown with unavailable observation: explicitly blocked, never consumed blind", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("p0-stranded-blocked");
    const obs = r2ObserverHarness();
    const exec = executorHarness();
    schedule.startG07RetryHost(h.ctx, { observe: obs.make("unavailable"), execute: exec.execute });
    assert.equal(seedP0FreshLedger(h.storage, { status: "running", retryCount: 1, executorId: "084" }).status, "accepted");

    h.setNow(1865000 + 400000); // 远超新鲜度窗——种子观测失效
    const result = await host_tick(h, 0);
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(exec.calls.length, 0, "unverified state must never be consumed on stale/absent evidence");
    assert.equal(stored.tasks[0].status, "running", "unverified task stays visible, not silently terminal");
    const receipts = result?.receipts ?? [];
    const mine = receipts.find((r) => r.key === r1TaskKey) ?? receipts[0];
    assert.match(String(mine?.action), /blocked/,
      "unverified execution state with stale observation must surface explicit blockage");
  } finally {
    h.restore();
  }
});

test("P0 reclaim beats recovery: reclaimed stranded task is revoked, never consumed", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("p0-reclaim");
    const obs = r2ObserverHarness();
    const exec = executorHarness();
    // 观察者带回 userReclaimed——生产语义：收回证据随观测继承
    schedule.startG07RetryHost(h.ctx, {
      observe: async () => ({ now: Date.now(), connected: true, locked: false, displayOn: false, authorized: true, taskValid: true, executorId: "084-mac", userReclaimed: true }),
      execute: exec.execute,
    });
    assert.equal(seedP0FreshLedger(h.storage, { status: "running", retryCount: 1, executorId: "084" }).status, "accepted");

    h.setNow(1865000);
    await host_tick(h, 0);
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(exec.calls.length, 0, "reclaimed task must never be consumed, even in recovery");
    assert.equal(stored.tasks[0].status, "revoked", "manual reclaim revokes the stranded task");
  } finally {
    h.restore();
  }
});

test("P0 recovery failure finalizes honestly: terminalOutcome failed, no fake running", async () => {
  const h = clockHarness();
  try {
    const schedule = await freshSchedule("p0-recover-fail");
    const obs = r2ObserverHarness();
    const exec = executorHarness("fail");
    schedule.startG07RetryHost(h.ctx, { observe: obs.make({ connected: true, locked: false, displayOn: false }), execute: exec.execute });
    assert.equal(seedP0FreshLedger(h.storage, { status: "running", retryCount: 1, executorId: "084" }).status, "accepted");

    h.setNow(1865000);
    await host_tick(h, 0);
    const stored = JSON.parse(h.storage._map.get(r1StoreKey));
    assert.equal(exec.calls.length, 1, "recovery execution attempted once");
    assert.equal(stored.tasks[0].terminalOutcome, "failed", "failed recovery finalizes explicitly");
    assert.notEqual(stored.tasks[0].status, "running", "no fake running after failed recovery");
  } finally {
    h.restore();
  }
});

test("P0 wrap-up wiring: stop-projection first, home readback verified, desktop leak rejected", async () => {
  const order = [];
  const base = {
    request: {
      outcome: "completed", stillOnAuthorizedPage: true, sameHost: true,
      locked: false, exclusive: true, connected: true, panelOff: true,
    },
    stopProjection: async () => { order.push("stop"); },
    homeAndReadback: async () => { order.push("home"); return { launcher: true, foregroundPackage: "com.huawei.android.launcher", panelOff: true }; },
    release: async () => { order.push("release"); },
    closeOwnWindows: async () => { order.push("close"); },
  };
  const ok = await phoneBridge.executeG07WrapUp(base);
  assert.equal(ok.ok, true, "clean wrap-up passes");
  assert.equal(order[0], "stop", "projection transmission stops before anything else");
  assert.ok(order.indexOf("stop") < order.indexOf("home"), "home only after transmission stopped");
  assert.equal(ok.home, true, "home executed and verified");

  // 回读未到桌面：收尾不得报成功
  const badLauncher = await phoneBridge.executeG07WrapUp({
    ...base,
    homeAndReadback: async () => ({ launcher: false, foregroundPackage: "com.tencent.mm", panelOff: true }),
  });
  assert.equal(badLauncher.ok, false, "launcher readback failure must fail the wrap-up");
  assert.match(badLauncher.reason, /桌面|launcher|com\.tencent\.mm/i, "failure reason surfaces the real foreground");

  // 桌面画面外传：绝不允许
  const leak = await phoneBridge.executeG07WrapUp({
    ...base,
    homeAndReadback: async () => ({ launcher: true, panelOff: true, desktopTransmitted: true }),
  });
  assert.equal(leak.ok, false, "desktop transmission leak must fail the wrap-up");

  // 面板未保持熄灭：收尾不得报成功
  const panelOn = await phoneBridge.executeG07WrapUp({
    ...base,
    homeAndReadback: async () => ({ launcher: true, panelOff: false }),
  });
  assert.equal(panelOn.ok, false, "panel not staying off must fail the wrap-up");

  // 撤画面失败：禁止继续 Home
  const stopFail = await phoneBridge.executeG07WrapUp({
    ...base,
    stopProjection: async () => { throw new Error("scrcpy stop refused"); },
  });
  assert.equal(stopFail.ok, false);
  assert.match(stopFail.reason, /禁止继续 Home/, "failed stop blocks home — ordering discipline");
});
