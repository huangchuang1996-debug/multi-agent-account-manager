import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";

let mod;
if (process.env.PRISM_H03_MODULE_DATA_URL) {
  mod = await import(process.env.PRISM_H03_MODULE_DATA_URL);
} else {
  const {build} = await import("esbuild");
  const bundled = await build({stdin: {
    contents: 'export * from "./src/prism-h49-collect-controller"; export * from "./src/prism-h49-collect-scheduler"; export * from "./src/prism-ops-collect-queues";',
    resolveDir: process.cwd(),
  }, bundle: true, write: false, platform: "node", format: "esm"});
  mod = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].contents).toString("base64"));
}

const DAY = "2026-12-19";
const ASOF = "2026-12-20";
const vnow = (t0 = 1_700_000_000_000) => { let t = t0; return () => ++t; };
const healthyProbe = () => ({availableMb: 2048, commitHeadroomMb: 4096});

function held(key, store = "S1", channel = "抖音来客") {
  return {
    businessKey: key,
    storeId: store,
    channel,
    module: "daily",
    businessDay: DAY,
    lastStatus: "BROWSER_MEMORY_HELD",
    notExecuted: true,
  };
}

function wireScheduler({disk, available, runs} = {}) {
  const calls = runs ?? [];
  const binding = {
    probe: healthyProbe,
    makeJob: (s) => ({run: async () => {
      calls.push(s.businessKey);
      return {rc: 0};
    }}),
    asOf: () => ASOF,
    now: vnow(),
    sleep: () => Promise.resolve(),
    waitPollMs: 1,
    waitTimeoutMs: 20,
    minRecoveryProbes: 1,
    minStableMs: 0,
  };
  if (disk !== undefined) binding.freeDiskGib = disk;
  if (available !== undefined) binding.availableGib = available;
  const wired = mod.wireCollectScheduler(binding);
  return {...wired, runs: calls};
}

test("H03 反例：缺磁盘探针不得按 40GiB 默认值放行历史补采", async () => {
  const runs = [];
  const {scheduler} = wireScheduler({runs}); // 故意不接 freeDiskGib/availableGib
  assert.deepEqual(scheduler.ingest([held("hist-missing-probe")]), []);
  const report = await scheduler.tick();
  assert.deepEqual(runs, []);
  assert.equal(report.stepped, 0);
  assert.equal(report.requeued, 1);
  assert.deepEqual(report.pendingKeys, ["hist-missing-probe"]);
});

test("H03 连续三轮磁盘低于 40GiB：blocked 历史补采跨 tick 保持阻断，恢复后只执行一次", async () => {
  let disk = 39.9;
  const runs = [];
  const {scheduler} = wireScheduler({runs, disk: () => disk});
  assert.deepEqual(scheduler.ingest([held("hist-three-low")]), []);
  for (let round = 1; round <= 3; round++) {
    const report = await scheduler.tick();
    assert.deepEqual(runs, [], `第 ${round} 轮低余量不得启动历史补采`);
    assert.equal(report.stepped, 0, `第 ${round} 轮不得进入 controller.step`);
    assert.equal(report.requeued, 1);
    assert.deepEqual(report.pendingKeys, ["hist-three-low"]);
  }
  disk = 40;
  const recovered = await scheduler.tick();
  assert.deepEqual(runs, ["hist-three-low"]);
  assert.equal(recovered.terminal.length, 1);
  assert.equal(recovered.terminal[0].status, "collected");
  assert.equal(scheduler.pendingCount(), 0);
});

test("H03 缺探针后恢复：undefined/NaN 都 fail-closed，新鲜有效读数才恢复", async () => {
  let disk;
  const runs = [];
  const {scheduler} = wireScheduler({runs, disk: () => disk});
  scheduler.ingest([held("hist-probe-recovery")]);
  const missing = await scheduler.tick();
  assert.deepEqual(runs, []);
  assert.equal(missing.stepped, 0);
  disk = Number.NaN;
  const nan = await scheduler.tick();
  assert.deepEqual(runs, []);
  assert.equal(nan.stepped, 0);
  disk = 40;
  const recovered = await scheduler.tick();
  assert.deepEqual(runs, ["hist-probe-recovery"]);
  assert.equal(recovered.terminal.at(-1)?.status, "collected");
});

test("H03 探针抛错 fail-closed：不得 fallback 到内存或默认余量", async () => {
  const runs = [];
  const {scheduler} = wireScheduler({runs, disk: () => { throw new Error("disk probe offline"); }});
  scheduler.ingest([held("hist-probe-throw")]);
  const report = await scheduler.tick();
  assert.deepEqual(runs, []);
  assert.equal(report.stepped, 0);
  assert.equal(report.requeued, 1);
});

test("H03 legacy availableGib 接线：低余量阻断，恢复后放行", async () => {
  let disk = 8;
  const runs = [];
  const {scheduler} = wireScheduler({runs, available: () => disk});
  scheduler.ingest([held("hist-legacy-probe")]);
  const low = await scheduler.tick();
  assert.deepEqual(runs, []);
  assert.equal(low.stepped, 0);
  disk = 40;
  const recovered = await scheduler.tick();
  assert.deepEqual(runs, ["hist-legacy-probe"]);
  assert.equal(recovered.terminal.at(-1)?.status, "collected");
});

test("H03 队列单元：连续低余量每轮都如实报告 blocked，增量不饿死且先于历史恢复，断点不丢", () => {
  const queues = new mod.IsolatedCollectQueues();
  queues.enqueue({
    id: "hist-q", storeId: "S1", routeId: "S1|抖音来客", kind: "timeout_recapture",
    checkpoint: "page-3", elapsedSecs: 0,
  });
  queues.enqueue({
    id: "inc-low-q", storeId: "S2", routeId: "S2|美团经营宝", kind: "ten_minute_incremental",
    checkpoint: "live-0", elapsedSecs: 0,
  });
  for (let round = 1; round <= 3; round++) {
    const tick = queues.tick(round, {availableGib: 39});
    assert.deepEqual(tick.blocked.map((item) => item.id), ["hist-q"], `第 ${round} 轮仍须报告历史任务 blocked`);
    assert.match(tick.blocked[0]?.reason ?? "", /资源不足|未知|40GiB/);
    assert.equal(tick.started.includes("inc-low-q") || tick.continued.includes("inc-low-q"), true, "十分钟增量不得被历史补采拖住");
    assert.equal(queues.resume("S1|抖音来客"), "page-3");
    assert.equal(queues.collectCalls, 0);
  }
  // 苛刻同 tick 反例：恢复瞬间仍有未启动增量时，它必须先于历史补采，不能用“已在运行”蒙混。
  queues.enqueue({
    id: "inc-order-q", storeId: "S3", routeId: "S3|美团经营宝", kind: "ten_minute_incremental",
    checkpoint: "live-order", elapsedSecs: 0,
  });
  const recovered = queues.tick(4, {availableGib: 40});
  assert.equal(recovered.started.includes("hist-q"), true);
  assert.equal(recovered.started.includes("inc-order-q"), true);
  assert.ok(
    recovered.started.indexOf("inc-order-q") < recovered.started.indexOf("hist-q"),
    `同 tick 恢复时十分钟增量须排在历史补采前：${recovered.started.join(",")}`,
  );
});

test("H03 队列单元：缺探针/非有限读数 fail-closed，只隔离历史补采", () => {
  for (const availableGib of [undefined, Number.NaN, Infinity]) {
    const queues = new mod.IsolatedCollectQueues();
    queues.enqueue({id: "hist-unknown", storeId: "S1", routeId: "S1|dy", kind: "timeout_recapture", checkpoint: "ck", elapsedSecs: 0});
    queues.enqueue({id: "inc-live", storeId: "S2", routeId: "S2|mt", kind: "ten_minute_incremental", checkpoint: "ck", elapsedSecs: 0});
    const tick = queues.tick(1, {availableGib});
    assert.deepEqual(tick.blocked.map((item) => item.id), ["hist-unknown"]);
    assert.match(tick.blocked[0].reason, /探针缺失|未知|40GiB/);
    assert.equal(tick.started.includes("inc-live"), true);
    assert.equal(queues.collectCalls, 0);
  }
});

test("H03 队列归类：NEEDS_RECHECK 归一化形态不得误入十分钟增量", () => {
  assert.equal(mod.classifyCollectQueue("NEEDS_RECHECK", false), "timeout_recapture");
  assert.equal(mod.classifyCollectQueue("needs_recheck", false), "timeout_recapture");
  assert.equal(mod.classifyCollectQueue("BROWSER_MEMORY_HELD", true), "timeout_recapture");
});

test("H03 真链接线：宿主磁盘探针、串行锁、断点队列和恢复入口保持接线", () => {
  const schedulerSource = process.env.PRISM_H03_SCHEDULER_SOURCE ?? readFileSync(fileURLToPath(new URL("../src/prism-h49-collect-scheduler.ts", import.meta.url)), "utf8");
  const hostSource = process.env.PRISM_H03_HOST_SOURCE ?? readFileSync(fileURLToPath(new URL("../scripts/h49-collect-host.mjs", import.meta.url)), "utf8");
  assert.match(schedulerSource, /diskAvailableGib\(\)/);
  assert.match(schedulerSource, /queues\.tick\(now, \{ availableGib \}\)/);
  assert.match(schedulerSource, /timeout_recapture/);
  assert.match(hostSource, /freeDiskGib:\s*\(\)\s*=>/);
  assert.match(hostSource, /diskFreeMb/);
  assert.match(hostSource, /lockFile:\s*ctrlCfg\.lockFile/);
  assert.match(hostSource, /recoverH49CollectSlots/);
  assert.match(hostSource, /recoverInflight|withDirLock/);
});
