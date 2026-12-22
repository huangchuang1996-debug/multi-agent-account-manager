import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath, pathToFileURL} from "node:url";

const MODULE = fileURLToPath(new URL("../scripts/h49-collect-host.mjs", import.meta.url));
const NOW = Date.parse("2026-12-20T02:00:00Z");
const DAY = "2026-12-19";
const OK_MEM = {availableMb: 2200, commitHeadroomMb: 5000, diskFreeMb: 64 * 1024, capturedAtMs: NOW};
const LOW_MEM = {availableMb: 800, commitHeadroomMb: 1000, diskFreeMb: 64 * 1024, capturedAtMs: NOW};

async function loadHost() {
  try {
    return await import(pathToFileURL(MODULE).href);
  } catch (e) {
    assert.fail(`宿主装配模块不可载入: ${String(e?.message ?? e)}`);
  }
}

async function tempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  await fs.writeFile(file, JSON.stringify(value, null, 2), "utf8");
}

function locatorOf(route, reportType = "ops-daily", metricVersion = "mv-test-1") {
  return {
    store: route.store,
    platform: route.platform,
    accountAlias: route.accountAlias,
    businessDay: DAY,
    reportType,
    metricVersion,
  };
}

function makeKnowledgeFixture(initialRows = []) {
  const keyOf = (l) => [l.store, l.platform, l.accountAlias, l.businessDay, l.reportType, l.metricVersion].join("|");
  const rows = new Map(initialRows.map((input) => [keyOf(input.locator), input]));
  return {
    ingested: [],
    readbacks: 0,
    rows,
    keyOf,
    setOriginal(input) {
      rows.set(keyOf(input.locator), input);
    },
    async readBusinessFactOriginal(locator) {
      this.readbacks++;
      const row = rows.get(keyOf(locator));
      const base = {
        businessDay: locator.businessDay,
        store: locator.store,
        channel: locator.platform,
        reportType: locator.reportType,
        metricVersion: locator.metricVersion,
      };
      if (!row) return {...base, found: false, consistency: "missing", reason: "原件不存在"};
      return {...base, found: true, consistency: "stable", rowVersion: 1, reason: "本地测试原件稳定"};
    },
    async ingestBusinessFactChecked(input) {
      this.ingested.push(JSON.parse(JSON.stringify(input)));
      rows.set(keyOf(input.locator), input);
      return {
        status: "confirmed",
        original: {
          found: true,
          consistency: "stable",
          rowVersion: 1,
          businessDay: input.locator.businessDay,
          store: input.locator.store,
          channel: input.locator.platform,
          reportType: input.locator.reportType,
          metricVersion: input.locator.metricVersion,
        },
      };
    },
  };
}

function invokeFixture(routes) {
  const loginGroupOf = (route) => `lg-fixture-${route.store}-${route.platform}`;
  return async (cmd, args = {}) => {
    if (cmd === "prism_ops_report") {
      return {
        takeovers: routes.map((route) => ({
          storeId: route.store,
          platform: route.platform,
          capability: "collection",
          loginGroup: loginGroupOf(route),
          executor: "windows",
          generation: 7,
          status: "active",
          leaseUntilMs: NOW + 60_000,
        })),
      };
    }
    if (cmd === "prism_ops_authority") {
      const route = routes.find((item) => item.store === args.storeId && item.platform === args.platform);
      const granted = !!route
        && args.capability === "collection"
        && args.loginGroup === loginGroupOf(route)
        && args.executor === "windows"
        && args.generation === 7;
      return {granted, reason: granted ? "" : "fixture_authority_mismatch"};
    }
    if (cmd === "get_manager_state") {
      return {
        approvalGrants: routes.map((route) => ({
          id: `grant-${route.orderId}`,
          workOrderId: route.orderId,
          storeId: route.store,
          platform: route.platform,
          status: "active",
          validFromMs: NOW - 60_000,
          expiresAtMs: NOW + 60_000,
          publishAllowed: false,
          externalSendAllowed: false,
        })),
      };
    }
    throw new Error(`unexpected invoke ${cmd}`);
  };
}

const FIXTURE_COLLECTOR_SOURCE = `import fs from "node:fs";
const args = process.argv.slice(2);
const jobFile = args[args.indexOf("--job") + 1];
const job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
const mode = job.fixtureMode || "ok";
if (mode === "no-write") process.exit(0);
const wrongDay = mode === "wrong-day";
const receipt = {
  schema: "h49-windows-collect-receipt-v1",
  status: "ok",
  store: job.store,
  platform: job.platform,
  accountAlias: job.accountAlias,
  businessDay: wrongDay ? "2026-12-18" : job.businessDay,
  reportType: job.reportType,
  metricVersion: job.metricVersion,
  metrics: {people: 11, newSaves: 2, newReviews: 3},
  evidence: {
    evidenceId: "fixture-evidence-" + job.orderId,
    capturedAt: Date.parse(job.businessDay + "T23:59:00+08:00"),
    storeName: job.merchant || job.store,
    expectedStoreName: job.merchant || job.store,
    businessDay: wrongDay ? "2026-12-18" : job.businessDay,
    sourceVersion: "fixture-windows-collector/1.0",
    paginationComplete: true,
    windowKind: "daily"
  },
  evidenceRef: "fixture-evidence-ref-" + job.orderId,
  readonly: true
};
if (mode === "simulated") {
  receipt.simulated = true;
  receipt.evidence.sourceKind = "simulation";
}
fs.writeFileSync(job.resultFile, JSON.stringify({receipt}, null, 2));
console.log(JSON.stringify({status: "ok", resultFile: job.resultFile}));
`;

async function makeFixture(t, overrides = {}) {
  const dir = await tempDir("h49-collect-host-test-");
  t.after(async () => fs.rm(dir, {recursive: true, force: true}));
  const stateDir = path.join(dir, "state");
  await fs.mkdir(stateDir, {recursive: true});
  const collectorFixture = path.join(dir, "fixture-collector.mjs");
  const invokeFixtureFile = path.join(dir, "fixture-invoke.mjs");
  await fs.writeFile(collectorFixture, FIXTURE_COLLECTOR_SOURCE, "utf8");
  await fs.writeFile(invokeFixtureFile, "console.log('{}')\n", "utf8");
  const keyFile = path.join(dir, "host.key");
  const grantFile = path.join(dir, "identity-grant.json");
  await fs.writeFile(keyFile, "h49-host-test-key-not-a-real-secret", "utf8");
  await writeJson(grantFile, {
    verified: true,
    verifier: "lark-user",
    subjectId: "fixture-lark-user",
    verifiedAt: NOW - 60_000,
    expiresAt: NOW + 60_000,
  });
  const memoryFile = path.join(dir, "memory.json");
  await writeJson(memoryFile, OK_MEM);
  const config = {
    schema: "h49-collect-host-config-v1",
    stateDir,
    keyFile,
    queue: {pendingFile: path.join(stateDir, "execution-queue.json")},
    knowledge: {
      pendingFile: path.join(stateDir, "knowledge-queue.json"),
      profile: "fixture-profile",
      cliAs: "user",
      baseToken: "fixture-base-token",
      hiveTableId: "fixture-hive-table",
      seatMemoryTableId: "fixture-seat-table",
    },
    collector: {
      command: process.execPath,
      args: [collectorFixture, "--read-only", "--job", "{jobFile}"],
      readOnlyFlag: "--read-only",
      readonly: true,
      timeoutMs: 5_000,
    },
    memory: {snapshotFile: memoryFile},
    invoke: {command: process.execPath, args: [invokeFixtureFile, "{command}"], timeoutMs: 5_000},
    identity: {grantFile},
    controller: {
      lockFile: path.join(stateDir, "collect.lock"),
      doneFile: path.join(stateDir, "done.json"),
      minRecoveryProbes: 2,
      minStableMs: 2,
      stepPollMs: 1,
      waitTimeoutMs: 20,
      maxWaitMs: 200,
      probeMaxAgeMs: 60_000,
    },
    ...overrides,
  };
  return {dir, stateDir, config, keyFile, grantFile, memoryFile, collectorFixture};
}

function planFor(routes, over = {}) {
  return {
    schema: "h49-collect-plan-v1",
    businessDay: DAY,
    reportType: "ops-daily",
    metricVersion: "mv-test-1",
    routes,
    ...over,
  };
}

function fakeClock(start = NOW) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms) => { t += ms; },
  };
}

const ROUTE_A = {store: "苏杭汇", platform: "抖音来客", accountAlias: "alias-shh-dy", orderId: "wo-test-1"};
const ROUTE_B = {store: "海屿季", platform: "美团经营宝", accountAlias: "alias-hyj-mt", orderId: "wo-test-2"};
const ROUTE_C = {store: "芝小官", platform: "抖音来客", accountAlias: "alias-zxg-dy", orderId: "wo-test-3"};

function formalBatch(present, missing = [], over = {}) {
  const captured = "2026-12-19T23:59+08:00";
  return {
    schema: "business-formal-batch-v1",
    batchId: "raw-20261219-fixture",
    revision: 1,
    day: DAY,
    source: "prism-collect raw-report",
    authorized: true,
    records: present.map((route, i) => ({
      series: "ops-daily",
      store: route.store,
      platform: route.platform,
      day: DAY,
      captured,
      at: Date.parse(captured),
      sourceKind: "collection",
      source: "prism-collect raw-report",
      evidenceRef: `raw-report:f1l${i + 2}:fixture${i}`,
      receiptId: `raw-2026-12-19-fixture${i}`,
      people: 20 + i,
      newSaves: 3,
      newReviews: 2,
    })),
    missing: missing.map((route) => ({store: route.store, platform: route.platform, reason: "指标缺失"})),
    ...over,
  };
}

async function readState(f, name) {
  return JSON.parse(await fs.readFile(path.join(f.stateDir, name), "utf8"));
}

function noExecutor() {
  return async () => {
    throw new Error("执行器不得被调用");
  };
}

test("宿主装配导出生产接线 API", async (t) => {
  const host = await loadHost();
  for (const name of ["runH49CollectPlan", "diagnoseH49CollectHost", "installH49CollectHost", "rollbackH49CollectHost"]) {
    assert.equal(typeof host[name], "function", `${name} 必须导出`);
  }
});

test("缺渠道原件时经 step 稳定门采集：真实回执 enrichment、回读确认、队列不落明文", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const knowledge = makeKnowledgeFixture();
  let probes = 0;
  const seq = [LOW_MEM, LOW_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM];
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => seq[Math.min(probes++, seq.length - 1)],
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: knowledge,
  });
  assert.equal(report.status, "ok");
  assert.equal(report.results[0].status, "confirmed");
  assert.equal(report.results[0].readback?.consistency, "stable");
  assert.ok(probes >= 4, `低水位后必须重攒连续稳定探针，实际 ${probes}`);

  assert.equal(knowledge.ingested.length, 1);
  const fact = knowledge.ingested[0];
  assert.deepEqual(fact.metrics, {people: 11, newSaves: 2, newReviews: 3});
  assert.equal(fact.locator.reportType, "ops-daily");
  assert.equal(fact.evidence.sourceVersion, "fixture-windows-collector/1.0");
  assert.notEqual(fact.evidence.sourceVersion, "h49-preview");
  assert.equal(fact.evidence.businessDay, DAY);
  assert.equal(fact.evidence.evidenceId, "fixture-evidence-wo-test-1");
  assert.ok(knowledge.readbacks >= 2, "采前缺件核查与采后回读都必须发生");

  const resultFiles = await fs.readdir(path.join(f.stateDir, "artifacts")).catch(() => []);
  assert.equal(resultFiles.filter((name) => name.includes("wo-test-1") && name.endsWith(".result.json")).length, 1);
  assert.equal(resultFiles.filter((name) => name.includes("wo-test-1") && name.endsWith(".job.json")).length, 1);
  const rawQueue = await fs.readFile(f.config.queue.pendingFile, "utf8").catch(() => "");
  assert.ok(rawQueue, "编排器执行事件必须进入真实持久化待回传队列");
  for (const plaintext of ["fixture-windows-collector", "fixture-evidence-wo-test-1", "alias-shh-dy", "\"people\""]) {
    assert.ok(!rawQueue.includes(plaintext), `待回传队列不得落明文 ${plaintext}`);
  }
});

test("原件已稳定存在时 already_present：缺渠道才采，执行器零调用", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const knowledge = makeKnowledgeFixture();
  knowledge.setOriginal({
    locator: locatorOf(ROUTE_A),
    metrics: {people: 8, newSaves: 1, newReviews: 0},
    evidence: {evidenceId: "existing-original", capturedAt: NOW - 1000, storeName: "苏杭汇", expectedStoreName: "苏杭汇", businessDay: DAY, sourceVersion: "existing/1"},
    actor: {seat: "fixture", identity: {verified: true, verifier: "lark-user", subjectId: "fixture", verifiedAt: NOW - 1000}},
  });
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: knowledge,
    collectorExecutor: async () => {
      throw new Error("执行器不得被调用");
    },
  });
  assert.equal(report.status, "ok");
  assert.equal(report.results[0].status, "already_present");
  assert.equal(knowledge.ingested.length, 0);
  const artifacts = await fs.readdir(path.join(f.stateDir, "artifacts")).catch(() => []);
  assert.equal(artifacts.length, 0);
});

test("原件查不清时不补采：unknown/changing 按未核实阻断，执行器零调用", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const knowledge = makeKnowledgeFixture();
  knowledge.readBusinessFactOriginal = async (locator) => ({
    found: true,
    consistency: "changing",
    reason: "两次读回不一致",
    businessDay: locator.businessDay,
    store: locator.store,
    channel: locator.platform,
  });
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: knowledge,
    collectorExecutor: async () => {
      throw new Error("执行器不得被调用");
    },
  });
  assert.equal(report.status, "blocked");
  assert.equal(report.results[0].status, "blocked");
  assert.match(report.results[0].reason, /original_unverified|changing/);
});

test("持续低内存不启动采集：step 只在连续稳定后放行，超时如实 notExecuted", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const knowledge = makeKnowledgeFixture();
  let runs = 0;
  let clock = NOW;
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    memoryProbe: () => ({availableMb: 700, commitHeadroomMb: 900, capturedAtMs: clock}),
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: knowledge,
    collectorExecutor: async () => {
      runs++;
      return {rc: 0, receipt: {}};
    },
  });
  assert.equal(report.status, "blocked");
  assert.equal(report.results[0].status, "blocked");
  assert.match(report.results[0].reason, /resource_wait_timeout|awaiting_stable/);
  assert.equal(report.results[0].notExecuted, true);
  assert.equal(runs, 0);
  assert.equal(knowledge.ingested.length, 0);
});

test("跨进程锁被持有时 capacity_busy：不启动执行器", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  await fs.writeFile(f.config.controller.lockFile, "99999 other-owner 0", "utf8");
  let runs = 0;
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => {
      runs++;
      return {rc: 0, receipt: {}};
    },
  });
  assert.equal(report.status, "blocked");
  assert.match(report.results[0].reason, /capacity_busy/);
  assert.equal(runs, 0);
});

test("两个缺渠道顺序执行：同一时刻最多一个执行器，业务顺序可审计", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const knowledge = makeKnowledgeFixture();
  let active = 0;
  let peak = 0;
  const calls = [];
  const validReceipt = (job) => ({
    schema: "h49-windows-collect-receipt-v1",
    status: "ok",
    store: job.store,
    platform: job.platform,
    accountAlias: job.accountAlias,
    businessDay: job.businessDay,
    reportType: job.reportType,
    metricVersion: job.metricVersion,
    metrics: {people: 1, newSaves: 0, newReviews: 0},
    evidence: {
      evidenceId: `injected-${job.orderId}`,
      capturedAt: NOW - 1_000,
      storeName: job.store,
      expectedStoreName: job.store,
      businessDay: job.businessDay,
      sourceVersion: "injected-test-executor/1",
      paginationComplete: true,
      zeroEvidence: true,
      windowKind: "daily",
    },
    evidenceRef: `injected-ref-${job.orderId}`,
    readonly: true,
  });
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A, ROUTE_B]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A, ROUTE_B]),
    knowledgeHost: knowledge,
    collectorExecutor: async (job) => {
      calls.push(job.orderId);
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 3));
      active--;
      return {rc: 0, receipt: validReceipt(job)};
    },
  });
  assert.equal(report.status, "ok");
  assert.deepEqual(calls, ["wo-test-1", "wo-test-2"]);
  assert.equal(peak, 1);
  assert.equal(knowledge.ingested.length, 2);
});

test("模拟、preview 或错日回执不得当生产：阻断且不写经营事实", async (t) => {
  const host = await loadHost();
  for (const mode of ["simulated", "wrong-day"]) {
    const f = await makeFixture(t);
    const knowledge = makeKnowledgeFixture();
    const badJobExecutor = async (job) => ({
      rc: 0,
      receipt: {
        schema: "h49-windows-collect-receipt-v1",
        status: "ok",
        store: job.store,
        platform: job.platform,
        accountAlias: job.accountAlias,
        businessDay: mode === "wrong-day" ? "2026-12-18" : job.businessDay,
        reportType: job.reportType,
        metricVersion: job.metricVersion,
        simulated: mode === "simulated" ? true : undefined,
        metrics: {people: 1, newSaves: 1, newReviews: 1},
        evidence: {
          evidenceId: `${mode}-${job.orderId}`,
          capturedAt: NOW - 1_000,
          storeName: job.store,
          expectedStoreName: job.store,
          businessDay: mode === "wrong-day" ? "2026-12-18" : job.businessDay,
          sourceKind: mode === "simulated" ? "simulation" : "collection",
          sourceVersion: `${mode}/1`,
          paginationComplete: true,
        },
        evidenceRef: `${mode}-ref`,
        readonly: true,
      },
    });
    const report = await host.runH49CollectPlan(f.config, planFor([{...ROUTE_A, orderId: `wo-${mode}`}]), {
      ...fakeClock(),
      memoryProbe: () => OK_MEM,
      invoke: invokeFixture([{...ROUTE_A, orderId: `wo-${mode}`}]),
      knowledgeHost: knowledge,
      collectorExecutor: badJobExecutor,
    });
    assert.equal(report.status, "blocked", mode);
    assert.match(report.results[0].reason, /collector_result_invalid|business_terminal|simulated|wrong|mismatch/i, mode);
    assert.equal(knowledge.ingested.length, 0, mode);
  }
});

test("兼容 H50K business-formal-batch-v1 正式批次记录，不另造平行采集格式", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const knowledge = makeKnowledgeFixture();
  const batch = {
    schema: "business-formal-batch-v1",
    batchId: "raw-20261219-fixture",
    revision: 1,
    day: DAY,
    source: "prism-collect raw-report",
    authorized: true,
    records: [{
      series: "ops-daily",
      store: ROUTE_A.store,
      platform: ROUTE_A.platform,
      day: DAY,
      captured: "2026-12-19T23:59+08:00",
      at: Date.parse("2026-12-19T23:59+08:00"),
      sourceKind: "collection",
      source: "prism-collect raw-report",
      evidenceRef: "raw-report:f1l2:abcdef0123456789",
      receiptId: "raw-2026-12-19-abcdef0123456789",
      people: 21,
      newSaves: 3,
      newReviews: 2,
    }],
    missing: [],
  };
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: knowledge,
    collectorExecutor: async () => ({rc: 0, receipt: batch}),
  });
  assert.equal(report.status, "ok", JSON.stringify(report.results[0]));
  assert.equal(knowledge.ingested.length, 1);
  assert.deepEqual(knowledge.ingested[0].metrics, {people: 21, newSaves: 3, newReviews: 2});
  assert.equal(knowledge.ingested[0].evidence.evidenceRef, "raw-report:f1l2:abcdef0123456789");
});

test("缺执行器时如实阻断，不把 preview 或模拟当生产", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  f.config.collector.command = path.join(f.dir, "missing-windows-collector.exe");
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
  });
  assert.equal(report.status, "blocked");
  assert.equal(report.results[0].status, "blocked");
  assert.match(report.results[0].reason, /collector_not_wired|collector_command_missing/);
});

test("invoke 返回模拟标记即使带有有效接管也 fail-closed，执行器零调用", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  let runs = 0;
  const goodInvoke = invokeFixture([ROUTE_A]);
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: async (cmd) => ({...(await goodInvoke(cmd)), simulated: cmd === "prism_ops_report" ? true : undefined}),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => {
      runs++;
      return {rc: 0, receipt: {}};
    },
  });
  assert.equal(report.status, "blocked");
  assert.match(report.results[0].reason, /simulation|preview|host_error|takeover/);
  assert.equal(runs, 0);
});

test("宿主执行事件队列与 h49-exec-queue-cli 使用同一密钥语义，pending 可读且不解密失败", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const knowledge = makeKnowledgeFixture();
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: knowledge,
  });
  assert.equal(report.status, "ok");
  const queueConfig = path.join(f.dir, "queue-cli.config.json");
  await writeJson(queueConfig, {pendingFile: f.config.queue.pendingFile, keyFile: f.keyFile});
  const r = spawnSync(process.execPath, [path.resolve("scripts/h49-exec-queue-cli.mjs"), "pending", "--config", queueConfig], {encoding: "utf8"});
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const pending = JSON.parse(r.stdout.trim());
  assert.equal(pending.count, 1);
  assert.match(pending.items[0].businessKey, /wo-test-1/);
});

test("collect 配置缺真实探针/桥接时返回结构化 blocked，不把异常当采集结果", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  delete f.config.memory;
  delete f.config.invoke;
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: undefined,
    invoke: undefined,
    knowledgeHost: makeKnowledgeFixture(),
  });
  assert.equal(report.status, "blocked");
  assert.equal(report.results[0].status, "blocked");
  assert.match(report.results[0].reason, /config_invalid|memory_probe_not_wired|invoke_bridge_not_wired/);
});

test("冻结的江南公社路由即使列入计划也不执行采集", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const frozen = {store: "江南公社", platform: "抖音来客", accountAlias: "alias-jngs-dy", orderId: "wo-frozen-1"};
  let runs = 0;
  const report = await host.runH49CollectPlan(f.config, planFor([frozen]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([frozen]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => {
      runs++;
      return {rc: 0, receipt: {}};
    },
  });
  assert.equal(report.status, "blocked");
  assert.match(report.results[0].reason, /route_frozen|business_terminal|collect_route_frozen/);
  assert.equal(runs, 0);
});

test("done 持久投影跨宿主实例阻止未知结果盲重跑", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const validReceipt = (job) => ({
    schema: "h49-windows-collect-receipt-v1",
    status: "ok",
    store: job.store,
    platform: job.platform,
    accountAlias: job.accountAlias,
    businessDay: job.businessDay,
    reportType: job.reportType,
    metricVersion: job.metricVersion,
    metrics: {people: 2, newSaves: 1, newReviews: 1},
    evidence: {
      evidenceId: `done-${job.orderId}`,
      capturedAt: NOW - 1_000,
      storeName: job.store,
      expectedStoreName: job.store,
      businessDay: job.businessDay,
      sourceVersion: "injected-test-executor/1",
      paginationComplete: true,
      windowKind: "daily",
    },
    evidenceRef: `done-ref-${job.orderId}`,
    readonly: true,
  });
  let runs = 0;
  const executor = async (job) => {
    runs++;
    return {rc: 0, receipt: validReceipt(job)};
  };
  const first = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: executor,
  });
  assert.equal(first.status, "ok");
  assert.equal(runs, 1);
  const second = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: executor,
  });
  assert.equal(second.status, "blocked");
  assert.match(second.results[0].reason, /already_running_or_done|duplicate|final_readback_unconfirmed/);
  assert.equal(runs, 1, "原件缺失但 done 已持久化时不得盲重跑");
});

test("install 命令缺少 --dir 必须阻断，不得隐式写入当前目录", async (t) => {
  const cwd = await tempDir("h49-install-empty-");
  t.after(async () => fs.rm(cwd, {recursive: true, force: true}));
  const r = spawnSync(process.execPath, [MODULE, "install"], {encoding: "utf8", cwd});
  assert.equal(r.status, 2);
  assert.equal(JSON.parse(r.stdout.trim()).ok, false);
  assert.equal((await fs.readdir(cwd)).length, 0);
});

test("diagnose 命令指出缺执行器与低稳定配置，退出码为阻断", async (t) => {
  const f = await makeFixture(t);
  f.config.collector.command = path.join(f.dir, "missing-windows-collector.exe");
  f.config.controller.minRecoveryProbes = 1;
  f.config.controller.minStableMs = 0;
  const configPath = path.join(f.dir, "host.config.json");
  await writeJson(configPath, f.config);
  const r = spawnSync(process.execPath, [MODULE, "diagnose", "--config", configPath], {encoding: "utf8"});
  assert.equal(r.status, 2, r.stderr);
  const json = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.equal(json.ok, false);
  const problems = json.problems.map((x) => typeof x === "string" ? x : x.code).join("|");
  assert.match(problems, /collector/);
  assert.match(problems, /minRecoveryProbes|minStableMs/);
  assert.equal(typeof json.rollback, "object");
});

test("install 生成主线装配入口与 Windows 内存探针模板；rollback 给安全回退顺序", async (t) => {
  const installDir = await tempDir("h49-collect-install-");
  t.after(async () => fs.rm(installDir, {recursive: true, force: true}));
  const first = spawnSync(process.execPath, [MODULE, "install", "--dir", installDir], {encoding: "utf8"});
  assert.equal(first.status, 0, first.stderr);
  const installed = JSON.parse(first.stdout.trim().split("\n").pop());
  assert.equal(installed.ok, true);
  assert.equal(installed.command, "install");
  assert.ok((await fs.readFile(path.join(installDir, "h49-collect-host.config.json"), "utf8")).includes("h49-collect-host-config-v1"));
  assert.ok((await fs.readFile(path.join(installDir, "memory-probe.ps1"), "utf8")).includes("Win32_PerfRawData_PerfOS_Memory"));
  assert.ok((await fs.readFile(path.join(installDir, "h49-exec-queue.production.config.json"), "utf8")).includes("authorization-file"));

  const second = spawnSync(process.execPath, [MODULE, "install", "--dir", installDir], {encoding: "utf8"});
  assert.equal(second.status, 2);
  assert.match(second.stdout, /already_exists|force/);

  const rb = spawnSync(process.execPath, [MODULE, "rollback", "--dir", installDir], {encoding: "utf8"});
  assert.equal(rb.status, 0, rb.stderr);
  const rollback = JSON.parse(rb.stdout.trim().split("\n").pop());
  assert.equal(rollback.ok, true);
  const text = JSON.stringify(rollback.steps);
  assert.match(text, /停用|禁用|disable/i);
  assert.match(text, /待回传|pending/i);
});

test("退出2部分成功：本渠道有效记录单渠道恢复，缺失渠道落待核账本，不当成功", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const knowledge = makeKnowledgeFixture();
  let runs = 0;
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A, ROUTE_B]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A, ROUTE_B]),
    knowledgeHost: knowledge,
    collectorExecutor: async () => {
      runs++;
      return {rc: 2, receipt: formalBatch([ROUTE_A], [ROUTE_B])};
    },
  });
  assert.equal(report.status, "partial");
  const [a, b] = report.results;
  assert.equal(a.status, "confirmed", JSON.stringify(a));
  assert.equal(a.recoveredFromExit, 2);
  assert.equal(b.status, "blocked");
  assert.match(b.reason, /needs_recheck|collector_rc_2/);
  assert.equal(runs, 2, "一次一项：每渠道各自调用一次");
  assert.equal(knowledge.ingested.length, 1);
  assert.equal(knowledge.ingested[0].locator.store, ROUTE_A.store);
  const ledger = await readState(f, "recheck.json");
  assert.deepEqual(Object.keys(ledger.items), [`collect|${ROUTE_B.orderId}`]);
  assert.equal(ledger.items[`collect|${ROUTE_B.orderId}`].rc, 2);
  assert.ok(ledger.items[`collect|${ROUTE_B.orderId}`].artifactFile.endsWith(".result.json"));
  const slots = await readState(f, "slots.json");
  assert.equal(slots.items[`collect|${ROUTE_A.orderId}`].lastStatus, "collected");
  assert.equal(slots.items[`collect|${ROUTE_B.orderId}`].lastStatus, "needs_recheck");
  assert.equal(slots.items[`collect|${ROUTE_B.orderId}`].notExecuted, false);
});

test("未知回执先只读核：原件缺席而旧工件含本渠道有效记录，不调执行器从工件恢复并清账", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const first = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => ({rc: 3221225786, receipt: formalBatch([ROUTE_A])}),
  });
  assert.equal(first.results[0].status, "blocked", "受控中断的回执未知，不得当场采信");
  assert.ok((await readState(f, "recheck.json")).items[`collect|${ROUTE_A.orderId}`]);
  const knowledge = makeKnowledgeFixture();
  const second = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: knowledge,
    collectorExecutor: noExecutor(),
  });
  assert.equal(second.results[0].status, "confirmed", JSON.stringify(second.results[0]));
  assert.equal(second.results[0].recoveredFrom, "artifact-recheck");
  assert.equal(knowledge.ingested.length, 1);
  assert.deepEqual((await readState(f, "recheck.json")).items, {});
});

test("未知回执只读核：原件已稳定存在即清账 already_present；原件 changing 保持待核且执行器零调用", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  await host.runH49CollectPlan(f.config, planFor([ROUTE_A, ROUTE_B]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A, ROUTE_B]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => ({rc: 1}),
  });
  assert.equal(Object.keys((await readState(f, "recheck.json")).items).length, 2);
  const knowledge = makeKnowledgeFixture([{locator: locatorOf(ROUTE_A), metrics: {people: 5, newSaves: 1, newReviews: 1}}]);
  const original = knowledge.readBusinessFactOriginal.bind(knowledge);
  knowledge.readBusinessFactOriginal = async (locator) => locator.store === ROUTE_B.store
    ? {found: true, consistency: "changing", businessDay: locator.businessDay, store: locator.store, channel: locator.platform}
    : original(locator);
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A, ROUTE_B]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A, ROUTE_B]),
    knowledgeHost: knowledge,
    collectorExecutor: noExecutor(),
  });
  assert.equal(report.results[0].status, "already_present");
  assert.equal(report.results[1].status, "blocked");
  assert.match(report.results[1].reason, /original_unverified:changing/);
  assert.deepEqual(Object.keys((await readState(f, "recheck.json")).items), [`collect|${ROUTE_B.orderId}`]);
});

test("账本未决且原件缺席、无工件=证实未产出才重采；仍经稳定门，低内存不放行并记 HELD", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => ({rc: 1}),
  });
  let runs = 0;
  let clock = NOW;
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    memoryProbe: () => ({...LOW_MEM, capturedAtMs: clock}),
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => { runs++; return {rc: 0, receipt: formalBatch([ROUTE_A])}; },
  });
  assert.equal(runs, 0, "保护阈值不降：低内存时证实未产出也不启动");
  assert.equal(report.results[0].notExecuted, true);
  assert.deepEqual((await readState(f, "recheck.json")).items, {});
  const slot = (await readState(f, "slots.json")).items[`collect|${ROUTE_A.orderId}`];
  assert.equal(slot.lastStatus, "BROWSER_MEMORY_HELD");
  assert.equal(slot.notExecuted, true);
});

test("recheck 只读核验：不调执行器、不建队列、不写状态，逐渠道给出可恢复/证实未产出/待核", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  await host.runH49CollectPlan(f.config, planFor([ROUTE_A, ROUTE_B]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A, ROUTE_B]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async (job) => job.store === ROUTE_A.store ? {rc: 1, receipt: formalBatch([ROUTE_A])} : {rc: 1},
  });
  await fs.rm(f.config.queue.pendingFile, {force: true});
  const before = JSON.stringify(await readState(f, "recheck.json"));
  const out = await host.recheckH49CollectPlan(f.config, planFor([ROUTE_A, ROUTE_B, ROUTE_C]), {
    now: () => NOW,
    knowledgeHost: makeKnowledgeFixture(),
  });
  assert.equal(out.readOnly, true);
  assert.deepEqual(out.results.map((r) => r.verdict), ["recoverable_from_artifact", "verified_not_produced", "not_pending"]);
  assert.equal(JSON.stringify(await readState(f, "recheck.json")), before);
  await assert.rejects(fs.access(f.config.queue.pendingFile));
});

test("对上 E ebc2e54(H51E1/H51E2)：HELD 投影恢复，未知先只读核证实未产出转单路续跑，已采不重跑，每键至多一次", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  let clock = NOW;
  await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    memoryProbe: () => ({...LOW_MEM, capturedAtMs: clock}),
    invoke: invokeFixture([ROUTE_A, ROUTE_B, ROUTE_C]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: noExecutor(),
  });
  await host.runH49CollectPlan(f.config, planFor([ROUTE_B, ROUTE_C]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A, ROUTE_B, ROUTE_C]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async (job) => job.store === ROUTE_B.store ? {rc: 0, receipt: formalBatch([ROUTE_B])} : {rc: 1},
  });
  const knowledge = makeKnowledgeFixture();
  const runsByStore = new Map();
  const byOrder = Object.fromEntries([ROUTE_A, ROUTE_B, ROUTE_C].map((r) => [r.orderId, r]));
  let probes = 0;
  const seq = [LOW_MEM, OK_MEM, LOW_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM];
  clock = NOW;
  const report = await host.recoverH49CollectSlots(f.config, {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    memoryProbe: () => ({...seq[Math.min(probes++, seq.length - 1)], capturedAtMs: clock}),
    invoke: invokeFixture([ROUTE_A, ROUTE_B, ROUTE_C]),
    knowledgeHost: knowledge,
    collectorExecutor: async (job) => {
      runsByStore.set(job.store, (runsByStore.get(job.store) ?? 0) + 1);
      return {rc: 0, receipt: formalBatch([byOrder[job.orderId]])};
    },
  });
  assert.equal(report.command, "recover");
  // H51E1：C 未知投影先只读核——原件缺席且无工件=证实未产出，转 HELD 入调度单路续跑（非盲重）。
  const recheckC = report.recheck.find((r) => r.businessKey === `collect|${ROUTE_C.orderId}`);
  assert.equal(recheckC?.verdict, "verified_not_produced");
  assert.equal(recheckC?.action, "reprojected_held");
  assert.deepEqual([...runsByStore], [[ROUTE_A.store, 1], [ROUTE_C.store, 1]]);
  assert.ok(report.ticks > 1, "低水位与稳定门必须真实拦截后续排");
  assert.equal(report.terminal.find((o) => o.businessKey === `collect|${ROUTE_A.orderId}`)?.status, "collected");
  assert.equal(report.terminal.find((o) => o.businessKey === `collect|${ROUTE_C.orderId}`)?.status, "collected");
  const denied = Object.fromEntries(report.denied.map((o) => [o.businessKey, o]));
  assert.equal(denied[`collect|${ROUTE_B.orderId}`].status, "slot_skipped");
  assert.match(denied[`collect|${ROUTE_B.orderId}`].reason, /state:collected/);
  assert.equal(knowledge.ingested.length, 2);
  const finalSlots = (await readState(f, "slots.json")).items;
  assert.equal(finalSlots[`collect|${ROUTE_A.orderId}`].lastStatus, "collected");
  assert.equal(finalSlots[`collect|${ROUTE_C.orderId}`].lastStatus, "collected");
  assert.deepEqual((await readState(f, "recheck.json")).items, {});
});

test("部分行补缺：未知退出部分批——有效行工件回放零执行补缺，缺行证实未产出才单路补采", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const byOrder = Object.fromEntries([ROUTE_A, ROUTE_B].map((r) => [r.orderId, r]));
  // 首次批结果未知：A 行留了有效工件（rc1 带 receipt）、B 行什么都没有——两路都进待核。
  await host.runH49CollectPlan(f.config, planFor([ROUTE_A, ROUTE_B]), {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A, ROUTE_B]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async (job) => job.store === ROUTE_A.store ? {rc: 1, receipt: formalBatch([ROUTE_A])} : {rc: 1},
  });
  assert.equal(Object.keys((await readState(f, "recheck.json")).items).length, 2);
  const runsByStore = new Map();
  const knowledge = makeKnowledgeFixture();
  const report = await host.recoverH49CollectSlots(f.config, {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A, ROUTE_B]),
    knowledgeHost: knowledge,
    collectorExecutor: async (job) => {
      runsByStore.set(job.store, (runsByStore.get(job.store) ?? 0) + 1);
      return {rc: 0, receipt: formalBatch([byOrder[job.orderId]])};
    },
  });
  // A 行工件可恢复——不重启采集器；B 行证实未产出——补采且只补 B。
  const recheckA = report.recheck.find((r) => r.businessKey === `collect|${ROUTE_A.orderId}`);
  const recheckB = report.recheck.find((r) => r.businessKey === `collect|${ROUTE_B.orderId}`);
  assert.equal(recheckA?.verdict, "recoverable_from_artifact");
  assert.equal(recheckA?.action, "artifact_recovered");
  assert.equal(recheckB?.verdict, "verified_not_produced");
  assert.equal(recheckB?.action, "reprojected_held");
  assert.deepEqual([...runsByStore], [[ROUTE_B.store, 1]], "补缺只重采缺行，有效行零执行");
  assert.equal(report.ok, true);
  assert.equal(knowledge.ingested.length, 2);
  assert.deepEqual((await readState(f, "recheck.json")).items, {});
});

test("内存恢复单路续跑：多路 HELD 恢复严格串行，低水位不放行，水位回升逐路补齐", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  let clock = NOW;
  await host.runH49CollectPlan(f.config, planFor([ROUTE_A, ROUTE_B]), {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    memoryProbe: () => ({...LOW_MEM, capturedAtMs: clock}),
    invoke: invokeFixture([ROUTE_A, ROUTE_B]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: noExecutor(),
  });
  const slots0 = (await readState(f, "slots.json")).items;
  assert.equal(slots0[`collect|${ROUTE_A.orderId}`].lastStatus, "BROWSER_MEMORY_HELD");
  assert.equal(slots0[`collect|${ROUTE_B.orderId}`].lastStatus, "BROWSER_MEMORY_HELD");
  const byOrder = Object.fromEntries([ROUTE_A, ROUTE_B].map((r) => [r.orderId, r]));
  let active = 0;
  let maxActive = 0;
  const runsByStore = new Map();
  let probes = 0;
  const seq = [LOW_MEM, LOW_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM, OK_MEM];
  clock = NOW;
  const report = await host.recoverH49CollectSlots(f.config, {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    memoryProbe: () => ({...seq[Math.min(probes++, seq.length - 1)], capturedAtMs: clock}),
    invoke: invokeFixture([ROUTE_A, ROUTE_B]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async (job) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 1));
      runsByStore.set(job.store, (runsByStore.get(job.store) ?? 0) + 1);
      active--;
      return {rc: 0, receipt: formalBatch([byOrder[job.orderId]])};
    },
  });
  assert.equal(maxActive, 1, "单路串行：任一时刻至多一路在执行");
  assert.equal(runsByStore.get(ROUTE_A.store), 1);
  assert.equal(runsByStore.get(ROUTE_B.store), 1);
  assert.ok(report.ticks > 1, "低水位必须真实拦截，水位回升后才逐路放行");
  assert.equal(report.ok, true);
});

test("旧作业防重：旧营业日 HELD 出队不执行不覆写，已采键不重跑，仅当日缺路补采", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  const jobOf = (route, businessDay) => ({
    orderId: route.orderId, store: route.store, storeId: route.store, platform: route.platform, channel: route.platform,
    accountAlias: route.accountAlias, businessDay, reportType: "ops-daily", metricVersion: "mv-test-1",
  });
  const OLD = "2026-12-16";
  const slotOf = (route, businessDay, lastStatus, notExecuted) => ({
    businessKey: `collect|${route.orderId}`, storeId: route.store, channel: route.platform, module: "daily",
    businessDay, lastStatus, notExecuted, at: NOW - 3_600_000, job: jobOf(route, businessDay),
  });
  await writeJson(path.join(f.stateDir, "slots.json"), {schema: "h49-collect-slots-v1", items: {
    [`collect|${ROUTE_A.orderId}`]: slotOf(ROUTE_A, OLD, "BROWSER_MEMORY_HELD", true),
    [`collect|${ROUTE_B.orderId}`]: slotOf(ROUTE_B, DAY, "BROWSER_MEMORY_HELD", true),
    [`collect|${ROUTE_C.orderId}`]: slotOf(ROUTE_C, DAY, "collected", false),
  }});
  const knowledge = makeKnowledgeFixture();
  const runsByStore = new Map();
  const report = await host.recoverH49CollectSlots(f.config, {
    ...fakeClock(),
    memoryProbe: () => OK_MEM,
    invoke: invokeFixture([ROUTE_A, ROUTE_B, ROUTE_C]),
    knowledgeHost: knowledge,
    collectorExecutor: async (job) => {
      runsByStore.set(job.store, (runsByStore.get(job.store) ?? 0) + 1);
      return {rc: 0, receipt: formalBatch([ROUTE_B])};
    },
  });
  assert.deepEqual([...runsByStore], [[ROUTE_B.store, 1]], "只有当日缺路补采");
  // 旧营业日项准入即拒（business_day_mismatch）；已排队项遇跨日翻转另有 day_rolled 出队——二者皆不执行。
  const bookkeeping = [...report.denied, ...(report.evicted ?? [])];
  const evictA = bookkeeping.find((o) => o.businessKey === `collect|${ROUTE_A.orderId}` && /business_day_mismatch|day_rolled/.test(o.reason ?? ""));
  assert.ok(evictA, "旧营业日待决项必须如实记账不执行");
  const finalSlots = (await readState(f, "slots.json")).items;
  assert.equal(finalSlots[`collect|${ROUTE_A.orderId}`].lastStatus, "BROWSER_MEMORY_HELD", "出队不覆写旧日台账");
  assert.equal(finalSlots[`collect|${ROUTE_A.orderId}`].businessDay, OLD);
  assert.equal(finalSlots[`collect|${ROUTE_C.orderId}`].lastStatus, "collected");
  assert.equal(knowledge.ingested.length, 1);
});

test("C05 内存探针契约：分页文件不得冒充物理可用，注入探针同样归一拦截", async (t) => {
  const host = await loadHost();
  const snap = host.normalizeHostMemorySnapshot({
    physicalAvailableMb: 2048, availableMb: 2048, commitHeadroomMb: 3500, pageFileFreeMb: 7000, capturedAtMs: 9,
  }, 1);
  assert.equal(snap.availableMb, 2048);
  assert.equal(snap.physicalAvailableMb, 2048);
  assert.equal(snap.pageFileFreeMb, 7000);
  assert.throws(() => host.normalizeHostMemorySnapshot({
    availableMb: 8000, physicalAvailableMb: 300, commitHeadroomMb: 4000, pageFileFreeMb: 8000,
  }, 1), /pagefile_not_physical/);
  assert.throws(() => host.normalizeHostMemorySnapshot({availableMb: 8000, commitHeadroomMb: 4000, pageFileFreeMb: 8000}, 1), /pagefile_not_physical/);
  assert.throws(() => host.normalizeHostMemorySnapshot({commitHeadroomMb: 4000}, 1), /memory_physical_missing/);
  assert.throws(() => host.normalizeHostMemorySnapshot({availableMb: 2000}, 1), /memory_commit_missing/);
  const wrapped = host.wrapHostMemoryProbe(() => ({availableMb: 8000, physicalAvailableMb: 300, commitHeadroomMb: 4000, pageFileFreeMb: 8000}), () => 3);
  assert.throws(() => wrapped(), /pagefile_not_physical/);
  // 集成：注入分页文件混淆探针——采集零调用，不得按分页文件空闲放行。
  const f = await makeFixture(t);
  let runs = 0;
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    ...fakeClock(),
    memoryProbe: () => ({availableMb: 8000, physicalAvailableMb: 300, commitHeadroomMb: 4000, pageFileFreeMb: 8000, capturedAtMs: NOW}),
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => { runs++; return {rc: 0, receipt: formalBatch([ROUTE_A])}; },
  });
  assert.equal(runs, 0, "分页文件冒充物理可用时绝不放行");
  assert.notEqual(report.results[0].status, "confirmed");
});

test("recover 重复唤醒合并：在途恢复未完结时共用同一轮，不双驱动采集管道", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  let clock = NOW;
  await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    memoryProbe: () => ({...LOW_MEM, capturedAtMs: clock}),
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: noExecutor(),
  });
  let runs = 0;
  const injections = {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    memoryProbe: () => ({...OK_MEM, capturedAtMs: clock}),
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => { runs++; return {rc: 0, receipt: formalBatch([ROUTE_A])}; },
  };
  const [first, second] = await Promise.all([
    host.recoverH49CollectSlots(f.config, injections),
    host.recoverH49CollectSlots(f.config, injections),
  ]);
  assert.equal(runs, 1, "两轮唤醒合并为同一轮恢复，采集器至多执行一次");
  assert.ok(first.coalesced === true || second.coalesced === true, "后到的唤醒标记为合并");
  assert.equal(first.terminal.length + second.terminal.length >= 1, true);
});

function deployStatus(over = {}) {
  return {
    schemaVersion: 1,
    kind: "prism-windows-deploy-status",
    capturedAt: new Date(NOW).toISOString(),
    readOnly: true,
    tasks: [
      {name: "折光Desktop", role: "desktop", state: "Ready", lastExitCode: 3221225786, triggers: ["MSFT_TaskLogonTrigger"]},
      {name: "折光Background", role: "background", state: "Running", lastExitCode: 267009},
      {name: "H49CollectHost", role: "other", state: "Ready", lastExitCode: 2, triggers: ["MSFT_TaskDailyTrigger"]},
    ],
    processes: [
      {name: "prism-m", role: "desktop", running: false},
      {name: "prism-background", role: "background", running: true},
    ],
    heartbeat: {path: "C:\\fixture\\heartbeat.json", role: "desktop", freshWithinMinutes: 1},
    ...over,
  };
}

function opsStatus(routes, over = {}) {
  return {
    takeovers: routes.map((route) => ({
      storeId: route.store,
      platform: route.platform,
      capability: "collection",
      executor: "windows",
      generation: 7,
      status: "active",
      leaseUntilMs: NOW + 60_000,
      ...over,
    })),
  };
}

test("health：桌面任务 Ready+3221225786+无进程=受控退出不可用；采集退出2=待只读核，不是崩溃；后台存活不等于可承接", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t, {routes: [ROUTE_A]});
  f.config.invoke.backing = "desktop-ipc";
  await writeJson(path.join(f.stateDir, "recheck.json"), {schema: "h49-collect-recheck-v1", items: {[`collect|${ROUTE_A.orderId}`]: {rc: 2}}});
  const out = host.assessH49CollectHealth(deployStatus(), {config: f.config, opsStatus: opsStatus([ROUTE_A]), recheckPending: [`collect|${ROUTE_A.orderId}`]});
  assert.equal(out.readOnly, true);
  assert.equal(out.mutatesDevice, false);
  assert.equal(out.desktop.available, false);
  assert.equal(out.desktop.exitClass, "controlled_exit");
  assert.equal(out.desktop.nextStart, "next_logon");
  assert.equal(out.desktop.heartbeatCounted, false);
  assert.equal(out.collectTask.exitClass, "blocked_or_partial");
  assert.equal(out.background.processRunning, true);
  assert.equal(out.background.collectCapable, false);
  assert.equal(out.independentTakeover.possible, false);
  const codes = out.independentTakeover.blockers.map((b) => b.code);
  assert.ok(codes.includes("invoke_bridge_requires_desktop"), codes.join(","));
  assert.ok(codes.includes("unknown_receipts_pending_readonly_recheck"), codes.join(","));
  assert.equal(out.collectionPath, "blocked");
  assert.ok(out.nextReadOnlyChecks.some((c) => c.includes("recheck")));
  assert.ok(!JSON.stringify(out.nextReadOnlyChecks).match(/Start-ScheduledTask|Restart|Stop-Process|schtasks \/run/i));
});

test("health：桥接不依赖桌面且租约有效、无待核时才可独立承接；租约过期或缺采集任务即阻断", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t, {routes: [ROUTE_A]});
  f.config.invoke.backing = "snapshot-export";
  const ok = host.assessH49CollectHealth(deployStatus(), {config: f.config, opsStatus: opsStatus([ROUTE_A]), recheckPending: []});
  assert.equal(ok.independentTakeover.possible, true, JSON.stringify(ok.independentTakeover));
  assert.equal(ok.collectionPath, "independent");
  const expired = host.assessH49CollectHealth(deployStatus(), {config: f.config, opsStatus: opsStatus([ROUTE_A], {leaseUntilMs: NOW - 1}), recheckPending: []});
  assert.ok(expired.independentTakeover.blockers.some((b) => b.code === "takeover_lease_invalid"));
  const noTask = host.assessH49CollectHealth(deployStatus({tasks: deployStatus().tasks.filter((x) => x.role !== "other")}), {config: f.config, opsStatus: opsStatus([ROUTE_A]), recheckPending: []});
  assert.ok(noTask.independentTakeover.blockers.some((b) => b.code === "collect_task_missing"));
  const noLease = host.assessH49CollectHealth(deployStatus(), {config: f.config, recheckPending: []});
  assert.ok(noLease.independentTakeover.blockers.some((b) => b.code === "takeover_lease_unverified"));
});

test("health CLI 只读离线：同一输入可复现，阻断退出 2；install 生成只读部署状态采集脚本", async (t) => {
  const f = await makeFixture(t, {routes: [ROUTE_A]});
  f.config.invoke.backing = "desktop-ipc";
  const configPath = path.join(f.dir, "host.config.json");
  const statusPath = path.join(f.dir, "deploy-status.json");
  const opsPath = path.join(f.dir, "ops-status.json");
  await writeJson(configPath, f.config);
  await writeJson(statusPath, deployStatus());
  await writeJson(opsPath, opsStatus([ROUTE_A]));
  const args = [MODULE, "health", "--deploy-status", statusPath, "--config", configPath, "--ops-status", opsPath];
  const r1 = spawnSync(process.execPath, args, {encoding: "utf8"});
  const r2 = spawnSync(process.execPath, args, {encoding: "utf8"});
  assert.equal(r1.status, 2, r1.stderr);
  const j1 = JSON.parse(r1.stdout.trim().split("\n").pop());
  const j2 = JSON.parse(r2.stdout.trim().split("\n").pop());
  assert.equal(j1.collectionPath, "blocked");
  assert.deepEqual(j1.independentTakeover, j2.independentTakeover);
  assert.deepEqual(await fs.readdir(f.stateDir), [], "health 不得写状态目录");

  const installDir = await tempDir("h51-health-install-");
  t.after(async () => fs.rm(installDir, {recursive: true, force: true}));
  const ins = spawnSync(process.execPath, [MODULE, "install", "--dir", installDir], {encoding: "utf8"});
  assert.equal(ins.status, 0, ins.stderr);
  const ps1 = await fs.readFile(path.join(installDir, "deploy-status-probe.ps1"), "utf8");
  assert.match(ps1, /Get-ScheduledTaskInfo/);
  assert.match(ps1, /prism-windows-deploy-status/);
  assert.doesNotMatch(ps1, /Start-ScheduledTask|Stop-ScheduledTask|Enable-ScheduledTask|Disable-ScheduledTask|Register-ScheduledTask|Unregister-ScheduledTask|Set-ScheduledTask|Stop-Process|Start-Process|Restart-|Remove-Item|Set-Content|Out-File/);
  const cfg = JSON.parse(await fs.readFile(path.join(installDir, "h49-collect-host.config.json"), "utf8"));
  assert.equal(cfg.invoke.backing, "");
  assert.equal(cfg.health.collectTaskName, "H49CollectHost");
});

test("independent states A has one held route, B empty", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  let clock = NOW;
  await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    memoryProbe: () => ({...LOW_MEM, capturedAtMs: clock}),
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: noExecutor(),
  });
  let runs = 0;
  const injections = {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    memoryProbe: () => ({...OK_MEM, capturedAtMs: clock}),
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => { runs++; return {rc: 0, receipt: formalBatch([ROUTE_A])}; },
  };

  const other=await makeFixture(t,{routes:[ROUTE_B]});
  assert.notEqual(other.stateDir,f.stateDir);
  const injectB={...injections,knowledgeHost:makeKnowledgeFixture(),invoke:invokeFixture([ROUTE_B]),collectorExecutor:noExecutor()};
  const [a,b]=await Promise.all([host.recoverH49CollectSlots(f.config,injections),host.recoverH49CollectSlots(other.config,injectB)]);
  const bOnly=await host.recoverH49CollectSlots(other.config,injectB);
  console.log("A_count",a.terminal.length,"B_concurrent",b.terminal.length,"B_standalone",bOnly.terminal.length,"B_coalesced",b.coalesced);
  assert.equal(a.terminal.length,1);assert.equal(b.terminal.length,bOnly.terminal.length);
});

test("F03 宿主补采隔离：内存达标但磁盘余量低于 40GiB 时不执行，显式留队", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  f.config.controller.recoverMaxTicks = 3;
  const job = {
    orderId: ROUTE_A.orderId, store: ROUTE_A.store, storeId: ROUTE_A.store,
    platform: ROUTE_A.platform, channel: ROUTE_A.platform,
    accountAlias: ROUTE_A.accountAlias, businessDay: DAY,
    reportType: "ops-daily", metricVersion: "mv-test-1",
  };
  await writeJson(path.join(f.stateDir, "slots.json"), {schema: "h49-collect-slots-v1", items: {
    [`collect|${ROUTE_A.orderId}`]: {
      businessKey: `collect|${ROUTE_A.orderId}`, storeId: ROUTE_A.store, channel: ROUTE_A.platform,
      module: "daily", businessDay: DAY, lastStatus: "BROWSER_MEMORY_HELD", notExecuted: true,
      at: NOW - 60_000, job,
    },
  }});
  let runs = 0;
  const report = await host.recoverH49CollectSlots(f.config, {
    ...fakeClock(),
    memoryProbe: () => ({...OK_MEM, diskFreeMb: 8 * 1024, capturedAtMs: NOW}),
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => { runs++; return {rc: 0, receipt: formalBatch([ROUTE_A])}; },
  });
  assert.equal(runs, 0, "磁盘余量不足不得把内存达标误当补采资源达标");
  assert.equal(report.status, "pending", JSON.stringify(report));
  assert.deepEqual(report.pending, [`collect|${ROUTE_A.orderId}`]);
});

test("H03 宿主缺磁盘探针：内存达标也不得默认放行历史补采", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  f.config.controller.recoverMaxTicks = 3;
  const job = {
    orderId: ROUTE_A.orderId, store: ROUTE_A.store, storeId: ROUTE_A.store,
    platform: ROUTE_A.platform, channel: ROUTE_A.platform,
    accountAlias: ROUTE_A.accountAlias, businessDay: DAY,
    reportType: "ops-daily", metricVersion: "mv-test-1",
  };
  await writeJson(path.join(f.stateDir, "slots.json"), {schema: "h49-collect-slots-v1", items: {
    [`collect|${ROUTE_A.orderId}`]: {
      businessKey: `collect|${ROUTE_A.orderId}`, storeId: ROUTE_A.store, channel: ROUTE_A.platform,
      module: "daily", businessDay: DAY, lastStatus: "BROWSER_MEMORY_HELD", notExecuted: true,
      at: NOW - 60_000, job,
    },
  }});
  let runs = 0;
  const report = await host.recoverH49CollectSlots(f.config, {
    ...fakeClock(),
    memoryProbe: () => ({availableMb: 2200, commitHeadroomMb: 5000, capturedAtMs: NOW}),
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => { runs++; return {rc: 0, receipt: formalBatch([ROUTE_A])}; },
  });
  assert.equal(runs, 0, "缺 diskFreeMb/systemDriveFreeMb 不得按 40GiB 默认放行");
  assert.equal(report.status, "pending", JSON.stringify(report));
  assert.deepEqual(report.pending, [`collect|${ROUTE_A.orderId}`]);
});

test("F03 宿主容量等待行为：持续低内存最多候 300 秒，超时显式未执行", async (t) => {
  const host = await loadHost();
  const f = await makeFixture(t);
  f.config.controller.maxWaitMs = 300_000;
  f.config.controller.stepPollMs = 1_000;
  let clock = NOW;
  let runs = 0;
  const report = await host.runH49CollectPlan(f.config, planFor([ROUTE_A]), {
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    memoryProbe: () => ({availableMb: 700, commitHeadroomMb: 900, capturedAtMs: clock}),
    invoke: invokeFixture([ROUTE_A]),
    knowledgeHost: makeKnowledgeFixture(),
    collectorExecutor: async () => { runs++; return {rc: 0, receipt: formalBatch([ROUTE_A])}; },
  });
  assert.equal(runs, 0);
  assert.equal(clock - NOW, 300_000, `等待必须恰好触顶而不越过：${clock - NOW}`);
  assert.equal(report.results[0].notExecuted, true);
  assert.match(report.results[0].reason, /resource_wait_timeout|awaiting_stable/);
});
