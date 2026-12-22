import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {build} from "esbuild";

const bundled = await build({stdin: {
  contents: 'export * from "./src/prism-h49-collect-controller"; export * from "./src/prism-h49-collect-scheduler";',
  resolveDir: process.cwd(),
}, bundle: true, write: false, platform: "node", format: "esm"});
const P = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].contents).toString("base64"));
const host = await import("../scripts/h49-collect-host.mjs");

const NOW = 1_767_000_000_000;
const healthy8gb = {availableMb: 2048, commitHeadroomMb: 4096, capturedAtMs: NOW};
const lowMemory = {availableMb: 800, commitHeadroomMb: 1000, capturedAtMs: NOW};
const vnow = (t0 = NOW) => { let t = t0; return () => ++t; };
const sleep = () => Promise.resolve();

function controllerDeps(over = {}) {
  return {
    probe: () => healthy8gb,
    now: vnow(),
    sleep,
    waitPollMs: 1,
    waitTimeoutMs: 20,
    minRecoveryProbes: 1,
    ...over,
  };
}

test("F03 容量门：1536/3072 为硬下限，配置不得下调", () => {
  assert.equal(P.BROWSER_MIN_AVAILABLE_MB, 1536);
  assert.equal(P.BROWSER_MIN_COMMIT_HEADROOM_MB, 3072);
  assert.throws(() => new P.H49CollectController(controllerDeps({minAvailableMb: 1024})), /1536|低于|below/i);
  assert.throws(() => new P.H49CollectController(controllerDeps({minCommitHeadroomMb: 2048})), /3072|低于|below/i);
  assert.doesNotThrow(() => new P.H49CollectController(controllerDeps({minAvailableMb: 2048, minCommitHeadroomMb: 4096})));
});

test("F03 等待上限：容量等待最多 300 秒，超出配置 fail-closed", () => {
  assert.equal(P.BROWSER_MAX_WAIT_MS, 300_000);
  assert.throws(() => new P.H49CollectController(controllerDeps({waitTimeoutMs: 300_001})), /300|上限|cap/i);
  assert.doesNotThrow(() => new P.H49CollectController(controllerDeps({waitTimeoutMs: 300_000})));
});

test("F03 安装模板：maxWaitMs 不再生成 600 秒，默认封顶 300 秒", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "f03-install-"));
  t.after(async () => fs.rm(dir, {recursive: true, force: true}));
  const installed = await host.installH49CollectHost(dir);
  assert.equal(installed.ok, true, JSON.stringify(installed.problems));
  const config = JSON.parse(await fs.readFile(path.join(dir, "h49-collect-host.config.json"), "utf8"));
  assert.equal(config.controller.maxWaitMs, 300_000);
  assert.ok(config.controller.waitTimeoutMs <= 300_000);
});

test("F03 8GB 五店机：2GiB 可用内存不被 40GiB 磁盘预留误判为补采资源不足", async () => {
  let runs = 0;
  const wired = P.wireCollectScheduler({
    probe: () => healthy8gb,
    freeDiskGib: () => 64,
    makeJob: () => ({run: async () => { runs++; return {rc: 0, output: "fixture-collected"}; }}),
    asOf: () => "2026-12-20",
    now: vnow(),
    sleep,
    waitPollMs: 1,
    waitTimeoutMs: 20,
    minRecoveryProbes: 1,
    minStableMs: 0,
  });
  const denied = wired.scheduler.ingest([{
    businessKey: "f03-held-8gb",
    storeId: "S1",
    channel: "抖音来客",
    module: "daily",
    businessDay: "2026-12-19",
    lastStatus: "BROWSER_MEMORY_HELD",
    notExecuted: true,
  }]);
  assert.deepEqual(denied, []);
  const report = await wired.scheduler.tick();
  assert.equal(runs, 1, JSON.stringify(report));
  assert.equal(report.terminal.at(-1)?.status, "collected");
});

test("F03 反例：800MiB/1000MiB 双门不达标时不执行，显式留队而不是静默丢弃", async () => {
  let runs = 0;
  const wired = P.wireCollectScheduler({
    probe: () => lowMemory,
    freeDiskGib: () => 64,
    makeJob: () => ({run: async () => { runs++; return {rc: 0}; }}),
    asOf: () => "2026-12-20",
    now: vnow(),
    sleep,
    waitPollMs: 1,
    waitTimeoutMs: 20,
    minRecoveryProbes: 2,
    minStableMs: 0,
  });
  wired.scheduler.ingest([{
    businessKey: "f03-held-low",
    storeId: "S2",
    channel: "美团经营宝",
    module: "daily",
    businessDay: "2026-12-19",
    lastStatus: "BROWSER_MEMORY_HELD",
    notExecuted: true,
  }]);
  const report = await wired.scheduler.tick();
  assert.equal(runs, 0);
  assert.equal(report.terminal.length, 0);
  assert.equal(report.requeued, 1);
  assert.deepEqual(report.pendingKeys, ["f03-held-low"]);
});

test("F03 诊断接线：既有配置若仍写 600 秒等待，diagnose 明确阻断", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "f03-diagnose-"));
  t.after(async () => fs.rm(dir, {recursive: true, force: true}));
  const installed = await host.installH49CollectHost(dir);
  assert.equal(installed.ok, true);
  const file = path.join(dir, "h49-collect-host.config.json");
  const config = JSON.parse(await fs.readFile(file, "utf8"));
  config.controller.maxWaitMs = 600_000;
  const diagnosis = await host.diagnoseH49CollectHost(config, {installDir: dir});
  assert.equal(diagnosis.ok, false);
  assert.ok(diagnosis.problems.some((item) => item.code === "controller_maxWaitMs_exceeds_cap"), JSON.stringify(diagnosis.problems));
});

test("F03 补采隔离：真实磁盘余量探针仍保 40GiB 门，内存门与磁盘门分开", async () => {
  const make = (freeDiskGib) => {
    let runs = 0;
    const wired = P.wireCollectScheduler({
      probe: () => healthy8gb,
      freeDiskGib: () => freeDiskGib,
      makeJob: () => ({run: async () => { runs++; return {rc: 0}; }}),
      asOf: () => "2026-12-20",
      now: vnow(),
      sleep,
      waitPollMs: 1,
      waitTimeoutMs: 20,
      minRecoveryProbes: 1,
      minStableMs: 0,
    });
    wired.scheduler.ingest([{
      businessKey: `f03-disk-${freeDiskGib}`,
      storeId: "S1",
      channel: "抖音来客",
      module: "daily",
      businessDay: "2026-12-19",
      lastStatus: "BROWSER_MEMORY_HELD",
      notExecuted: true,
    }]);
    return {wired, runs: () => runs};
  };
  const low = make(8);
  const lowReport = await low.wired.scheduler.tick();
  assert.equal(low.runs(), 0);
  assert.equal(lowReport.requeued, 1);
  const enough = make(40);
  const okReport = await enough.wired.scheduler.tick();
  assert.equal(enough.runs(), 1, JSON.stringify(okReport));
});

