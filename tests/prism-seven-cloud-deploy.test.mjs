import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {chmodSync, existsSync, mkdtempSync, writeFileSync, mkdirSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {
  applyDeploy,
  batchHealthCheck,
  defaultPlaceholderConfig,
  emptyDeployState,
  precheckDeploy,
  resolveBusinessExit,
  resolveManagementChannel,
  rollbackDeploy,
  validatePlaceholderConfig,
  verificationTables,
  SEVEN_CLOUD_IDS,
} from "../src/prism-seven-cloud-deploy.ts";
import {
  createLiveTransport,
  createOfflineTransport,
  defaultNonsecretConfig,
  evaluateHealthProbes,
  runApprovedDeploy,
  runApprovedRollback,
  validateNonsecretConfig,
} from "../src/prism-seven-cloud-adapter.ts";
import {
  createHttpsManagementTransport,
  createLiveManagementClient,
  createSimulationManagementClient,
} from "../src/prism-seven-cloud-mgmt.ts";

const healthUp = {vultrUp: true, fiveStoreUp: true};
const now = 1_766_300_000_000;
const approval = {
  approved: true,
  operator: "qa-operator",
  purpose: "seven-cloud-deploy",
  hosts: ["01", "02", "03", "04", "05", "10", "11"],
  issuedAt: now - 1_000,
  expiresAt: now + 60_000,
};
const script = fileURLToPath(new URL("../scripts/prism-seven-cloud-deploy.mjs", import.meta.url));
const agent = fileURLToPath(new URL("../scripts/prism-seven-cloud-sim-agent.mjs", import.meta.url));
const fetchMock = fileURLToPath(new URL("./prism-seven-cloud-fetch-mock.mjs", import.meta.url));

function runCli(args, env) {
  return spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], {
    encoding: "utf8",
    env: {...process.env, ...env},
  });
}

function runCliWithFetchMock(args, scenario = "ok", useFixedNow = true, extraEnv = {}) {
  const env = {...process.env, PRISM_QA05_FETCH: scenario, ...extraEnv};
  if (useFixedNow) env.PRISM_QA05_NOW = String(now);
  else delete env.PRISM_QA05_NOW;
  return spawnSync(process.execPath, ["--import", fetchMock, "--experimental-strip-types", script, ...args], {
    encoding: "utf8",
    env,
  });
}

function writeLiveApproval(dir, purpose = "seven-cloud-deploy") {
  const issuedAt = Date.now() - 1_000;
  const path = join(dir, `${purpose}.json`);
  writeFileSync(path, JSON.stringify({
    approved: true,
    operator: "qa-operator",
    purpose,
    hosts: ["01", "02", "03", "04", "05", "10", "11"],
    issuedAt,
    expiresAt: issuedAt + 30 * 60_000,
  }));
  return path;
}

function makeArtifact() {
  const dir = mkdtempSync(join(tmpdir(), "e04-art-"));
  const path = join(dir, "prism-cloud-agent.pkg");
  writeFileSync(path, "pkg-e04-2-bytes");
  return {path, sha256: createHash("sha256").update("pkg-e04-2-bytes").digest("hex")};
}

test("七云清单固定为 01/02/03/04/05/10/11，占位配置可通过旧预检但不能部署", () => {
  assert.deepEqual([...SEVEN_CLOUD_IDS], ["01", "02", "03", "04", "05", "10", "11"]);
  const config = defaultPlaceholderConfig();
  assert.equal(validatePlaceholderConfig(config).ok, true);
  assert.equal(precheckDeploy(config, healthUp).ok, true);
  assert.equal(validateNonsecretConfig(config).ok, false);
});

test("境外走 Vultr，境内走五店机，管理通道独立", () => {
  const config = defaultPlaceholderConfig();
  assert.equal(resolveBusinessExit("02", config, healthUp).exit, "five-store");
  assert.equal(resolveBusinessExit("10", config, healthUp).exit, "vultr");
  assert.equal(resolveManagementChannel("02", config).ref, "ref:mgmt-channel");
});

test("出口异常不得静默直连，凭据或真实地址配置必须拒绝", () => {
  const config = defaultPlaceholderConfig();
  const down = resolveBusinessExit("10", config, {vultrUp: false, fiveStoreUp: true});
  assert.equal(down.ok, false);
  assert.equal(down.silentDirect, false);
  assert.equal(validatePlaceholderConfig({...config, vultrExitRef: "https://user:pass@example.invalid"}).ok, false);
});

test("旧内存编排仍保持 dry-run 默认与幂等回滚", () => {
  const config = defaultPlaceholderConfig();
  const state = emptyDeployState();
  assert.equal(applyDeploy({config, state, health: healthUp}).dryRun, true);
  const first = applyDeploy({config, state, health: healthUp, dryRun: false, now: 10});
  const second = applyDeploy({config, state: first.state, health: healthUp, dryRun: false, now: 11});
  assert.equal(second.plan.every(step => step.action === "skip"), true);
  assert.equal(batchHealthCheck(first.state, 2).batches.length, 4);
  assert.equal(rollbackDeploy({state: first.state, dryRun: false, now: 12}).ok, true);
});

test("验证表覆盖逐机出口、五桌面、重启恢复与同步", () => {
  const tables = verificationTables();
  assert.equal(tables.exits.length, 7);
  assert.equal(tables.desktops.length, 5);
});

test("非密配置经操作员批准后可通过离线传输分批部署并探针复核", async () => {
  const config = defaultNonsecretConfig();
  const dry = await runApprovedDeploy({config, transport: createOfflineTransport(), dryRun: true, now});
  assert.equal(dry.dryRun, true);
  const transport = createOfflineTransport();
  const applied = await runApprovedDeploy({config, transport, approval, dryRun: false, now});
  assert.equal(applied.ok, true, applied.reasons.join(";"));
});

test("独立模拟进程可校验制品、分阶段安装、观察出口并复核回滚", async () => {
  const config = defaultNonsecretConfig();
  const artifact = makeArtifact();
  const client = createSimulationManagementClient({
    agentScript: agent, artifact, config, approval, now,
  });
  try {
    const applied = await runApprovedDeploy({config, transport: client, approval, dryRun: false, now});
    assert.equal(applied.ok, true, applied.reasons.join(";"));
    assert.equal((await client.probeVersion("10")).version, "pkg-e04-2");
    assert.equal((await client.probeAppEgress("10")).egress, "vultr");
    const rolled = await runApprovedRollback({
      config,
      transport: client,
      backups: applied.backups ?? [],
      approval: {...approval, purpose: "seven-cloud-rollback"},
      dryRun: false,
      now,
    });
    assert.equal(rolled.ok, true, rolled.reasons.join(";"));
    assert.equal((await client.probeVersion("01")).version, "pkg-e04-0");
  } finally {
    client.close();
  }
});

test("健康检查拒绝版本出口不匹配，并标记离线合成结果", async () => {
  const config = defaultNonsecretConfig();
  const transport = createOfflineTransport();
  const probes = [];
  for (const hostId of SEVEN_CLOUD_IDS) {
    probes.push({
      hostId,
      version: await transport.probeVersion(hostId),
      app: await transport.probeAppEgress(hostId),
    });
  }
  const report = evaluateHealthProbes(config, probes, true);
  assert.equal(report.ok, false);
  assert.equal(report.label, "offline-synthetic");
});

test("命令行默认 dry-run；live dry-run 不退出 2；live 缺真实配置失败关闭", () => {
  const dry = runCli(["--action", "deploy"]);
  assert.equal(dry.status, 0, dry.stderr);
  const live = runCli(["--live", "--action", "deploy"]);
  assert.equal(live.status, 0, live.stderr + live.stdout);
  const liveApply = runCli(["--live", "--apply", "--operator-approved", "--action", "deploy", "--now", String(now)]);
  assert.notEqual(liveApply.status, 0);
  assert.match(liveApply.stdout + liveApply.stderr, /缺少|管理|批准|时钟|备份/);
});

test("CLI simulation-only 部署标记模拟，不得冒充 live", () => {
  const artifact = makeArtifact();
  const backup = join(mkdtempSync(join(tmpdir(), "e04-bak-")), "backups.json");
  const deployed = runCli([
    "--simulate", "--apply", "--operator-approved", "--action", "deploy",
    "--artifact", artifact.path, "--backup-out", backup, "--now", String(now),
  ]);
  assert.equal(deployed.status, 0, deployed.stderr + deployed.stdout);
  const payload = JSON.parse(deployed.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.simulationOnly, true);
  assert.equal(payload.label, "simulation-only");
  assert.equal(payload.fleetPrecheck, undefined);
});

test("live 传输拒绝模拟执行器", () => {
  const artifact = makeArtifact();
  const client = createSimulationManagementClient({
    agentScript: agent, artifact, config: defaultNonsecretConfig(), approval, now,
  });
  try {
    assert.throws(() => createLiveTransport({
      approval, config: defaultNonsecretConfig(), executor: client, now,
    }), /simulation-only|模拟/);
  } finally {
    client.close();
  }
});

test("live 客户端在真实接口未知时失败关闭", () => {
  assert.throws(() => createLiveManagementClient({approval, now}), /缺少/);
});

function liveConfig() {
  const hosts = {};
  for (const id of ["01", "02", "03", "04", "05", "10", "11"]) {
    hosts[id] = {managementEndpoint: `https://mgmt.example.invalid/cloud-${id}`};
  }
  return {
    schema: "prism-seven-cloud-mgmt-v1",
    interface: "prism-mgmt-v1",
    artifact: {
      version: "pkg-e04-2",
      sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      source: "https://artifacts.example.invalid/prism-cloud-agent",
    },
    hosts,
  };
}

function createInjectedTransport(hooks = {}) {
  const vms = {};
  for (const id of ["01", "02", "03", "04", "05", "10", "11"]) {
    vms[id] = {
      hostId: id,
      version: "pkg-e04-0",
      appId: "prism-cloud-agent",
      appRunning: true,
      processRunning: true,
      processId: `pid-${id}`,
      egress: id === "10" || id === "11" ? "vultr" : "five-store",
      managementReachable: true,
    };
  }
  return {
    async request({url, method, body}) {
      if (hooks.timeout) throw new Error("管理请求超时");
      if (url === "https://artifacts.example.invalid/prism-cloud-agent") {
        if (hooks.badDigest) return {status: 200, body: {version: "pkg-e04-2", sha256: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}};
        return {status: 200, body: {version: "pkg-e04-2", sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}};
      }
      const hostId = url.split("/cloud-")[1]?.slice(0, 2);
      const vm = vms[hostId];
      if (!vm) return {status: 404, body: {error: "missing"}};
      if (hooks.malformed) return {status: 200, body: "not-json-object"};
      if (hooks.redirect) return {status: 200, body: {}, redirected: true};
      if (url.endsWith("/v1/identity")) {
        return {status: 200, body: {hostId, alias: `cloud-${hostId}`, interface: hooks.unsupported ? "other" : "prism-mgmt-v1"}};
      }
      if (url.endsWith("/v1/backup")) return {status: 200, body: {...vm}};
      if (url.endsWith("/v1/stage-install")) {
        vm.version = hooks.badVersion === hostId ? "pkg-mismatch" : body.version;
        vm.appId = body.appId;
        if (hooks.direct === hostId) vm.egress = "direct";
        return {status: 200, body: {staged: true, version: vm.version, sha256: body.sha256}};
      }
      if (url.endsWith("/v1/version")) {
        return {status: 200, body: {
          version: vm.version, processRunning: true, processId: vm.processId,
          sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        }};
      }
      if (url.endsWith("/v1/egress")) {
        if (hooks.noEvidence) return {status: 200, body: {appId: vm.appId, processRunning: true, egress: vm.egress}};
        return {status: 200, body: {appId: vm.appId, processRunning: true, egress: vm.egress, evidenceId: `ev-${hostId}`, observedAt: Date.now() - 1_000, usedDirect: vm.egress === "direct"}};
      }
      if (url.endsWith("/v1/restore")) {
        Object.assign(vm, body);
        return {status: 200, body: {restored: true}};
      }
      return {status: 404, body: {error: method}};
    },
    snapshot(hostId) {
      return vms[hostId];
    },
  };
}

test("注入离线传输后 live 客户端可校验身份、版本、摘要和独立出口证据", async () => {
  const transport = createInjectedTransport();
  const client = createLiveManagementClient({
    liveConfig: liveConfig(), approval, now, transport,
  });
  const applied = await runApprovedDeploy({
    config: defaultNonsecretConfig(), transport: client, approval, dryRun: false, now,
  });
  assert.equal(applied.ok, true, applied.reasons.join(";"));
  assert.equal(transport.snapshot("10").version, "pkg-e04-2");
  const rolled = await runApprovedRollback({
    config: defaultNonsecretConfig(),
    transport: client,
    backups: applied.backups ?? [],
    approval: {...approval, purpose: "seven-cloud-rollback"},
    dryRun: false,
    now,
  });
  assert.equal(rolled.ok, true, rolled.reasons.join(";"));
  assert.equal(transport.snapshot("01").version, "pkg-e04-0");
});

test("合法配置默认仍阻断真实服务器", async () => {
  const client = createLiveManagementClient({liveConfig: liveConfig(), approval, now});
  await assert.rejects(() => client.probeVersion("01"), /真实服务器可用性已显式阻断/);
});

test("HTTPS 传输经 mock fetch 可完成请求，并拒绝取消、重定向和坏状态", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      assert.equal(init.redirect, "error");
      return {
        status: 200,
        redirected: false,
        async text() {
          return JSON.stringify({ok: true, url: String(url)});
        },
      };
    };
    const transport = createHttpsManagementTransport();
    const ok = await transport.request({
      url: "https://mgmt.example.invalid/cloud-01/v1/identity",
      method: "GET",
      timeoutMs: 50,
      redirect: "error",
    });
    assert.equal(ok.status, 200);

    globalThis.fetch = async (_url, init) => {
      await new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        }, {once: true});
      });
    };
    await assert.rejects(() => transport.request({
      url: "https://mgmt.example.invalid/cloud-01/v1/identity",
      method: "GET",
      timeoutMs: 20,
      redirect: "error",
    }), /取消|超时/);

    globalThis.fetch = async () => ({
      status: 302,
      redirected: true,
      async text() { return ""; },
    });
    const redirected = await transport.request({
      url: "https://mgmt.example.invalid/cloud-01/v1/identity",
      method: "GET",
      timeoutMs: 50,
      redirect: "error",
    });
    assert.equal(redirected.redirected, true);

    globalThis.fetch = async () => ({
      status: 503,
      redirected: false,
      async text() { return JSON.stringify({error: "unavailable"}); },
    });
    const bad = await transport.request({
      url: "https://mgmt.example.invalid/cloud-01/v1/identity",
      method: "GET",
      timeoutMs: 50,
      redirect: "error",
    });
    assert.equal(bad.status, 503);
  } finally {
    globalThis.fetch = original;
  }
});

test("CLI live 在批准且配置齐全时走 HTTPS，dry-run 仍默认且不宣称部署", () => {
  const dir = mkdtempSync(join(tmpdir(), "e04-qa05-"));
  const path = join(dir, "mgmt.json");
  writeFileSync(path, JSON.stringify(liveConfig()));

  const approvalPath = writeLiveApproval(dir);
  const dry = runCliWithFetchMock([
    "--live", "--action", "deploy",
    "--management-config", path,
  ], "ok", false);
  assert.equal(dry.status, 0, dry.stderr + dry.stdout);
  const dryPayload = JSON.parse(dry.stdout);
  assert.equal(dryPayload.dryRun, true);
  assert.equal(dryPayload.deploymentClaimed, false);
  assert.equal(dryPayload.serverAvailability, "unverified");

  const health = runCliWithFetchMock([
    "--live", "--approval", approvalPath, "--action", "health",
    "--management-config", path,
  ], "ok", false);
  assert.equal(health.status, 0, health.stderr + health.stdout);
  const healthPayload = JSON.parse(health.stdout);
  assert.equal(healthPayload.ok, true, health.stdout);
  assert.equal(healthPayload.deploymentClaimed, false);
  assert.equal(healthPayload.serverAvailability, "unverified");
  assert.doesNotMatch(health.stdout, /真实服务器可用性已显式阻断/);

  for (const scenario of ["cancel", "redirect", "bad-status"]) {
    const failed = runCliWithFetchMock([
      "--live", "--approval", approvalPath, "--action", "health",
      "--management-config", path,
    ], scenario, false);
    assert.notEqual(failed.status, 0, scenario + failed.stdout);
    assert.match(failed.stdout, /取消|超时|重定向|状态/);
    const payload = JSON.parse(failed.stdout);
    assert.equal(payload.deploymentClaimed, false);
    assert.equal(payload.serverAvailability, "unverified");
  }
});

test("CLI live 拒绝缺备份落盘、混合模式、合成批准和测试时钟", () => {
  const dir = mkdtempSync(join(tmpdir(), "e04-qa06-"));
  const mgmt = join(dir, "mgmt.json");
  const approvalPath = writeLiveApproval(dir);
  writeFileSync(mgmt, JSON.stringify(liveConfig()));
  const {inventoryPath, targetPath} = writeR76PrecheckInputs(dir);

  const noBackup = runCliWithFetchMock([
    "--live", "--apply", "--approval", approvalPath, "--action", "deploy",
    "--management-config", mgmt, "--inventory", inventoryPath, "--target-artifact", targetPath,
  ], "apply", false);
  assert.notEqual(noBackup.status, 0);
  assert.match(noBackup.stdout, /备份/);

  const mixed = runCliWithFetchMock([
    "--live", "--offline", "--apply", "--approval", approvalPath, "--action", "deploy",
    "--management-config", mgmt, "--backup-out", join(dir, "mixed.json"),
  ], "apply", false);
  assert.notEqual(mixed.status, 0);
  assert.match(mixed.stdout, /混合|offline|live/);

  const synthetic = runCliWithFetchMock([
    "--live", "--apply", "--operator-approved", "--action", "health",
    "--management-config", mgmt,
  ], "ok", false);
  assert.notEqual(synthetic.status, 0);
  assert.match(synthetic.stdout, /合成|批准文件|--approval/);

  const clock = runCliWithFetchMock([
    "--live", "--approval", approvalPath, "--action", "health",
    "--management-config", mgmt, "--now", String(now),
  ], "ok", false);
  assert.notEqual(clock.status, 0);
  assert.match(clock.stdout, /时钟|--now|测试时间/);
});

test("CLI live apply 必须原子落盘并回读备份，回滚标签不得是 offline-synthetic", () => {
  const dir = mkdtempSync(join(tmpdir(), "e04-qa06-bak-"));
  const mgmt = join(dir, "mgmt.json");
  const approvalPath = writeLiveApproval(dir);
  const rollbackApproval = writeLiveApproval(dir, "seven-cloud-rollback");
  const backup = join(dir, "backups.json");
  writeFileSync(mgmt, JSON.stringify(liveConfig()));
  const {inventoryPath, targetPath} = writeR76PrecheckInputs(dir);

  const deployed = runCliWithFetchMock([
    "--live", "--apply", "--approval", approvalPath, "--action", "deploy",
    "--management-config", mgmt, "--backup-out", backup,
    "--inventory", inventoryPath, "--target-artifact", targetPath,
  ], "apply", false);
  assert.equal(deployed.status, 0, deployed.stderr + deployed.stdout);
  const payload = JSON.parse(deployed.stdout);
  assert.equal(payload.ok, true, deployed.stdout);
  assert.equal(payload.deploymentClaimed, false);
  assert.equal(existsSync(backup), true);
  const manifest = JSON.parse(readFileSync(backup, "utf8"));
  assert.equal(manifest.schema, "prism-seven-cloud-backup-v1");
  assert.equal(manifest.hosts.length, 7);

  const rolled = runCliWithFetchMock([
    "--live", "--apply", "--approval", rollbackApproval, "--action", "rollback",
    "--management-config", mgmt, "--backups", backup,
  ], "apply", false);
  const rolledPayload = JSON.parse(rolled.stdout);
  assert.notEqual(rolledPayload.label, "offline-synthetic");
  assert.equal(rolledPayload.label, "management-channel-unverified");
});

test("CLI live 在停机备份上可精确恢复，进程中断后备份仍可回读", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e04-qa06-stop-"));
  const mgmt = join(dir, "mgmt.json");
  const approvalPath = writeLiveApproval(dir);
  const backup = join(dir, "backups.json");
  writeFileSync(mgmt, JSON.stringify(liveConfig()));
  const {inventoryPath, targetPath} = writeR76PrecheckInputs(dir);

  const stopped = runCliWithFetchMock([
    "--live", "--apply", "--approval", approvalPath, "--action", "deploy",
    "--management-config", mgmt, "--backup-out", backup,
    "--inventory", inventoryPath, "--target-artifact", targetPath,
  ], "stopped", false);
  assert.equal(stopped.status, 0, stopped.stderr + stopped.stdout);
  const rollbackApproval = writeLiveApproval(dir, "seven-cloud-rollback");
  const rolled = runCliWithFetchMock([
    "--live", "--apply", "--approval", rollbackApproval, "--action", "rollback",
    "--management-config", mgmt, "--backups", backup,
  ], "stopped", false);
  assert.equal(rolled.status, 0, rolled.stderr + rolled.stdout);
  assert.equal(JSON.parse(rolled.stdout).rollbackVerified, true);

  const interruptBackup = join(dir, "interrupt.json");
  const child = spawn(process.execPath, [
    "--import", fetchMock, "--experimental-strip-types", script,
    "--live", "--apply", "--approval", approvalPath, "--action", "deploy",
    "--management-config", mgmt, "--backup-out", interruptBackup,
    "--inventory", inventoryPath, "--target-artifact", targetPath,
  ], {env: (() => {
    const env = {...process.env, PRISM_QA05_FETCH: "delay-install"};
    delete env.PRISM_QA05_NOW;
    return env;
  })()});
  const started = Date.now();
  while (!existsSync(interruptBackup) && Date.now() - started < 5_000) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  child.kill("SIGTERM");
  await new Promise(resolve => child.on("exit", resolve));
  assert.equal(existsSync(interruptBackup), true);
  const interrupted = JSON.parse(readFileSync(interruptBackup, "utf8"));
  assert.equal(interrupted.schema, "prism-seven-cloud-backup-v1");
  assert.equal(interrupted.hosts.length >= 1, true);
});

test("CLI live 拒绝版本停机但出口仍报运行的不一致证据", () => {
  const dir = mkdtempSync(join(tmpdir(), "e04-qa07-mismatch-"));
  const mgmt = join(dir, "mgmt.json");
  const approvalPath = writeLiveApproval(dir);
  writeFileSync(mgmt, JSON.stringify(liveConfig()));
  const health = runCliWithFetchMock([
    "--live", "--approval", approvalPath, "--action", "health",
    "--management-config", mgmt,
  ], "mismatch", false);
  assert.notEqual(health.status, 0, health.stdout);
  assert.match(health.stdout, /进程|不一致|停机|运行/);
});

test("CLI live 停机回滚要求版本与出口都报告停机", () => {
  const dir = mkdtempSync(join(tmpdir(), "e04-qa07-stop-"));
  const mgmt = join(dir, "mgmt.json");
  const approvalPath = writeLiveApproval(dir);
  const backup = join(dir, "backups.json");
  writeFileSync(mgmt, JSON.stringify(liveConfig()));
  const {inventoryPath, targetPath} = writeR76PrecheckInputs(dir);
  const deployed = runCliWithFetchMock([
    "--live", "--apply", "--approval", approvalPath, "--action", "deploy",
    "--management-config", mgmt, "--backup-out", backup,
    "--inventory", inventoryPath, "--target-artifact", targetPath,
  ], "stopped", false);
  assert.equal(deployed.status, 0, deployed.stderr + deployed.stdout);
  const rollbackApproval = writeLiveApproval(dir, "seven-cloud-rollback");
  const rolled = runCliWithFetchMock([
    "--live", "--apply", "--approval", rollbackApproval, "--action", "rollback",
    "--management-config", mgmt, "--backups", backup,
  ], "stopped", false);
  assert.equal(rolled.status, 0, rolled.stderr + rolled.stdout);
  assert.equal(JSON.parse(rolled.stdout).rollbackVerified, true);
});

test("CLI live 延迟探针按当前观察时钟接受新鲜证据", () => {
  const dir = mkdtempSync(join(tmpdir(), "e04-qa07-delay-"));
  const mgmt = join(dir, "mgmt.json");
  const approvalPath = writeLiveApproval(dir);
  writeFileSync(mgmt, JSON.stringify(liveConfig()));
  const health = runCliWithFetchMock([
    "--live", "--approval", approvalPath, "--action", "health",
    "--management-config", mgmt,
  ], "delay-probe", false);
  assert.equal(health.status, 0, health.stderr + health.stdout);
  assert.equal(JSON.parse(health.stdout).ok, true, health.stdout);
});

test("CLI live 拒绝相对当前观察时钟已过期的出口证据", () => {
  const dir = mkdtempSync(join(tmpdir(), "e04-qa07-stale-"));
  const mgmt = join(dir, "mgmt.json");
  const approvalPath = writeLiveApproval(dir);
  writeFileSync(mgmt, JSON.stringify(liveConfig()));
  const health = runCliWithFetchMock([
    "--live", "--approval", approvalPath, "--action", "health",
    "--management-config", mgmt,
  ], "stale", false);
  assert.notEqual(health.status, 0, health.stdout);
  assert.match(health.stdout, /过期/);
});

const r76TargetSha = "a".repeat(64);
const r76CurrentSha = "0".repeat(64);
const r76RollbackSha = "c".repeat(64);

function r76DestinationProbe(destination, observedAt = Date.now() - 1_000) {
  const overseas = destination === "overseas";
  return {
    destination,
    expectedEgress: overseas ? "vultr" : "five-store",
    observedEgress: overseas ? "vultr" : "five-store",
    evidenceId: `cli-ev-${destination}`,
    observedAt,
    usedDirect: false,
    managementIndependent: true,
  };
}

function r76FleetNode(nodeId) {
  const cloud = nodeId !== "windows";
  return {
    nodeId,
    alias: cloud ? `cloud-${nodeId}` : "five-store-windows",
    role: cloud ? "cloud" : "store-machine",
    management: {
      kind: "ssh-independent",
      reachable: true,
      identity: nodeId,
      independentFromBusiness: true,
    },
    process: {
      appId: cloud ? "prism-cloud-agent" : "prism-sync-service",
      processName: cloud ? "prism-cloud-agent" : "prism-sync-service",
      serviceUnit: cloud ? "prism-cloud-agent.service" : "PrismSyncService",
      running: true,
      pidEvidence: `pid-${nodeId}`,
    },
    artifact: {
      artifactId: cloud ? "prism-cloud-agent" : "prism-sync-service",
      version: cloud ? "pkg-e04-0" : "sync-1.0.0",
      sha256: cloud ? r76CurrentSha : r76RollbackSha,
      sourceKind: "https-manifest",
      sourceRef: cloud ? "https://artifacts.example.invalid/current-cloud" : "https://artifacts.example.invalid/current-sync",
      signatureState: "signed-valid",
      installable: true,
    },
    resources: {diskFreeBytes: 64 * 1024 ** 3},
    backup: {
      capable: true,
      restoreCapable: true,
      rollbackVersion: cloud ? "pkg-e04-0" : "sync-0.9.0",
      rollbackSha256: cloud ? r76CurrentSha : r76RollbackSha,
    },
    inFlightWrites: 0,
    destinations: {
      domestic: r76DestinationProbe("domestic"),
      overseas: r76DestinationProbe("overseas"),
    },
  };
}

function r76FleetInventory() {
  return {
    schema: "prism-fleet-readonly-v1",
    capturedAt: Date.now(),
    nodes: ["01", "02", "03", "04", "05", "10", "11", "windows"].map(r76FleetNode),
  };
}

function r76TargetArtifact(overrides = {}) {
  return {
    artifactId: "prism-cloud-agent",
    version: "pkg-e04-2",
    sha256: r76TargetSha,
    sourceKind: "https-manifest",
    sourceRef: "https://artifacts.example.invalid/prism-cloud-agent/pkg-e04-2",
    signatureState: "signed-valid",
    installable: true,
    ...overrides,
  };
}

function writeR76PrecheckInputs(dir, mutateInventory, mutateTarget) {
  const inventory = r76FleetInventory();
  const target = r76TargetArtifact();
  mutateInventory?.(inventory);
  mutateTarget?.(target);
  const inventoryPath = join(dir, "fleet-inventory.json");
  const targetPath = join(dir, "target-artifact.json");
  writeFileSync(inventoryPath, JSON.stringify(inventory));
  writeFileSync(targetPath, JSON.stringify(target));
  return {inventoryPath, targetPath};
}

function writeR76SshApproval(dir, purpose = "seven-cloud-deploy") {
  const issuedAt = Date.now() - 1_000;
  const path = join(dir, `${purpose}-readonly.json`);
  writeFileSync(path, JSON.stringify({
    approved: true,
    operator: "qa-operator",
    purpose,
    hosts: ["01", "02", "03", "04", "05", "10", "11"],
    readonlyHosts: ["01", "02", "03", "04", "05", "10", "11", "windows"],
    issuedAt,
    expiresAt: issuedAt + 30 * 60_000,
  }));
  return path;
}

function r76SshConfig() {
  const ids = ["01", "02", "03", "04", "05", "10", "11", "windows"];
  const hosts = {};
  for (const [index, id] of ids.entries()) {
    hosts[id] = {
      alias: id === "windows" ? "five-store-windows" : `cloud-${id}`,
      user: "mgmt",
      host: `192.0.2.${index + 10}`,
      port: 22,
      managementIdentity: id,
    };
  }
  return {
    schema: "prism-seven-cloud-ssh-v1",
    interface: "prism-ssh-mgmt-v1",
    artifact: {
      artifactId: "prism-cloud-agent",
      version: "pkg-e04-2",
      sha256: r76TargetSha,
      source: {kind: "https-manifest", uri: "https://artifacts.example.invalid/prism-cloud-agent/pkg-e04-2"},
      signature: {state: "signed-valid", evidenceRef: "signing-evidence-ref", installable: true},
    },
    process: {appId: "prism-cloud-agent", processName: "prism-cloud-agent", serviceUnit: "prism-cloud-agent.service"},
    remoteHelper: {path: "/opt/prism/prism-mgmt", timeoutMs: 5_000},
    ssh: {port: 22, connectTimeoutSec: 5, knownHostsFile: "/tmp/prism-fake-known-hosts"},
    hosts,
  };
}

function installR76FakeSsh(dir) {
  const bin = join(dir, "bin");
  mkdirSync(bin, {recursive: true});
  const helper = join(dir, "fake-ssh.mjs");
  const source = readFileSync(fileURLToPath(new URL("./prism-seven-cloud-fake-ssh.mjs", import.meta.url)), "utf8");
  writeFileSync(helper, source);
  const shim = join(bin, "ssh");
  writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(helper)} "$@"\n`);
  chmodSync(shim, 0o755);
  return {bin, statePath: join(dir, "fake-ssh-state.json")};
}

test("QA1200 CLI live deploy 缺八机清单或目标制品证据必须在任何写入前拒绝", () => {
  const dir = mkdtempSync(join(tmpdir(), "qa1200-missing-precheck-"));
  const mgmt = join(dir, "mgmt.json");
  const approvalPath = writeLiveApproval(dir);
  const backup = join(dir, "backups.json");
  const trace = join(dir, "trace.ndjson");
  writeFileSync(mgmt, JSON.stringify(liveConfig()));

  const run = runCliWithFetchMock([
    "--live", "--apply", "--approval", approvalPath, "--action", "deploy",
    "--management-config", mgmt, "--backup-out", backup,
  ], "apply", false, {PRISM_QA05_TRACE: trace});
  assert.notEqual(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /inventory|八机|target-artifact|目标制品/);
  assert.equal(existsSync(backup), false);
  assert.equal(existsSync(trace), false);
});

test("QA1200 CLI live deploy 合法八机预检和制品一致性通过后才进入既有编排", () => {
  const dir = mkdtempSync(join(tmpdir(), "qa1200-valid-precheck-"));
  const mgmt = join(dir, "mgmt.json");
  const approvalPath = writeLiveApproval(dir);
  const backup = join(dir, "backups.json");
  const trace = join(dir, "trace.ndjson");
  writeFileSync(mgmt, JSON.stringify(liveConfig()));
  const {inventoryPath, targetPath} = writeR76PrecheckInputs(dir);

  const run = runCliWithFetchMock([
    "--live", "--apply", "--approval", approvalPath, "--action", "deploy",
    "--management-config", mgmt, "--backup-out", backup,
    "--inventory", inventoryPath, "--target-artifact", targetPath,
  ], "apply", false, {PRISM_QA05_TRACE: trace});
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const payload = JSON.parse(run.stdout);
  assert.equal(payload.ok, true, run.stdout);
  assert.equal(payload.deploymentClaimed, false);
  assert.equal(payload.fleetPrecheck?.ok, true);
  assert.equal(payload.fleetPrecheck?.destinationCoverage?.probes, 16);
  assert.equal(payload.fleetPrecheck?.destinationCoverage?.blocked, 0);
  assert.equal(payload.fleetPrecheck?.artifactCoverage?.requiredNodes, 8);
  assert.equal(existsSync(backup), true);
  const operations = readFileSync(trace, "utf8").trim().split("\n").map(line => JSON.parse(line).operation);
  assert.equal(operations.filter(operation => operation === "stage-install").length, 7);
  assert.equal(operations.includes("backup"), true);
});

test("QA1200 CLI live deploy 对过期、缺五店机、错件、出口错配、缺回退和待部署版本不一致零写入拒绝", () => {
  const cases = [
    ["stale-inventory", inventory => {
      inventory.capturedAt = Date.now() - 10 * 60_000;
    }, undefined, /过期/],
    ["missing-windows", inventory => {
      inventory.nodes = inventory.nodes.filter(node => node.nodeId !== "windows");
    }, undefined, /五店机|windows/],
    ["wrong-target-hash", undefined, target => {
      target.sha256 = "b".repeat(64);
    }, /错件|不一致|摘要|sha256/],
    ["wrong-target-version", undefined, target => {
      target.version = "pkg-e04-3";
    }, /错件|不一致|版本|待部署/],
    ["wrong-target-artifact-id", undefined, target => {
      target.artifactId = "wrong-package";
    }, /错件|标识|不一致/],
    ["current-same-version-wrong-hash", inventory => {
      inventory.nodes[0].artifact.version = "pkg-e04-2";
    }, undefined, /错件|摘要|不一致/],
    ["unsigned-target", undefined, target => {
      target.signatureState = "unsigned";
      target.installable = false;
    }, /签名|可安装|制品/],
    ["egress-mismatch", inventory => {
      inventory.nodes[0].destinations.domestic.observedEgress = "vultr";
    }, undefined, /错配|five-store|境内/],
    ["missing-restore-evidence", inventory => {
      inventory.nodes[1].backup.restoreCapable = false;
    }, undefined, /恢复|回滚/],
    ["desired-version-mismatch", undefined, undefined, /待部署|版本.*一致/],
  ];

  for (const [name, mutateInventory, mutateTarget, pattern] of cases) {
    const dir = mkdtempSync(join(tmpdir(), `qa1200-negative-${name}-`));
    const mgmt = join(dir, "mgmt.json");
    const approvalPath = writeLiveApproval(dir);
    const backup = join(dir, "backups.json");
    const trace = join(dir, "trace.ndjson");
    writeFileSync(mgmt, JSON.stringify(liveConfig()));
    const {inventoryPath, targetPath} = writeR76PrecheckInputs(dir, mutateInventory, mutateTarget);
    const args = [
      "--live", "--apply", "--approval", approvalPath, "--action", "deploy",
      "--management-config", mgmt, "--backup-out", backup,
      "--inventory", inventoryPath, "--target-artifact", targetPath,
    ];
    if (name === "desired-version-mismatch") {
      const custom = defaultNonsecretConfig();
      for (const host of Object.values(custom.hosts)) host.desiredVersion = "pkg-e04-3";
      const configPath = join(dir, "deploy-config.json");
      writeFileSync(configPath, JSON.stringify(custom));
      args.push("--config", configPath);
    }
    const run = runCliWithFetchMock(args, "apply", false, {PRISM_QA05_TRACE: trace});
    assert.notEqual(run.status, 0, `${name}: ${run.stdout}`);
    assert.match(run.stdout + run.stderr, pattern, `${name}: ${run.stdout}${run.stderr}`);
    assert.equal(existsSync(backup), false, name);
    assert.equal(existsSync(trace), false, name);
  }
});

test("QA1200 CLI live deploy 即使八机清单合法，缺原审批仍零写入拒绝", () => {
  const dir = mkdtempSync(join(tmpdir(), "qa1200-missing-approval-"));
  const mgmt = join(dir, "mgmt.json");
  const backup = join(dir, "backups.json");
  const trace = join(dir, "trace.ndjson");
  writeFileSync(mgmt, JSON.stringify(liveConfig()));
  const {inventoryPath, targetPath} = writeR76PrecheckInputs(dir);
  const run = runCliWithFetchMock([
    "--live", "--apply", "--action", "deploy",
    "--management-config", mgmt, "--backup-out", backup,
    "--inventory", inventoryPath, "--target-artifact", targetPath,
  ], "apply", false, {PRISM_QA05_TRACE: trace});
  assert.notEqual(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /批准/);
  assert.equal(existsSync(backup), false);
  assert.equal(existsSync(trace), false);
});

test("QA1200 CLI live SSH 通过离线注入 executor 先预检再部署，审计脱敏且回滚仍可用", () => {
  const dir = mkdtempSync(join(tmpdir(), "qa1200-ssh-positive-"));
  const approvalPath = writeR76SshApproval(dir);
  const sshPath = join(dir, "ssh.json");
  const audit = join(dir, "audit", "ssh.ndjson");
  const backup = join(dir, "backups.json");
  writeFileSync(sshPath, JSON.stringify(r76SshConfig()));
  const {inventoryPath, targetPath} = writeR76PrecheckInputs(dir);
  const fake = installR76FakeSsh(dir);
  const env = {
    PATH: `${fake.bin}:${process.env.PATH}`,
    PRISM_FAKE_SSH_STATE: fake.statePath,
  };

  const deployed = runCli([
    "--live", "--apply", "--approval", approvalPath, "--action", "deploy",
    "--management-kind", "ssh", "--ssh-config", sshPath, "--audit-out", audit,
    "--backup-out", backup, "--inventory", inventoryPath, "--target-artifact", targetPath,
  ], env);
  assert.equal(deployed.status, 0, deployed.stderr + deployed.stdout);
  const payload = JSON.parse(deployed.stdout);
  assert.equal(payload.ok, true, deployed.stdout);
  assert.equal(payload.fleetPrecheck?.ok, true);
  assert.equal(existsSync(backup), true);
  assert.equal(existsSync(audit), true);
  const auditText = readFileSync(audit, "utf8");
  assert.match(auditText, /targetSha256/);
  assert.doesNotMatch(auditText, /192\.0\.2\.|mgmt@/);
  const state = JSON.parse(readFileSync(fake.statePath, "utf8"));
  assert.equal(state.hosts["01"].version, "pkg-e04-2");
  assert.equal(state.hosts["11"].version, "pkg-e04-2");

  const rollbackApproval = writeR76SshApproval(dir, "seven-cloud-rollback");
  const rolled = runCli([
    "--live", "--apply", "--approval", rollbackApproval, "--action", "rollback",
    "--management-kind", "ssh", "--ssh-config", sshPath, "--audit-out", audit,
    "--backups", backup,
  ], env);
  assert.equal(rolled.status, 0, rolled.stderr + rolled.stdout);
  const rolledPayload = JSON.parse(rolled.stdout);
  assert.equal(rolledPayload.rollbackVerified, true, rolled.stdout);
  const restored = JSON.parse(readFileSync(fake.statePath, "utf8"));
  assert.equal(restored.hosts["01"].version, "pkg-e04-0");
  assert.equal(restored.hosts["11"].version, "pkg-e04-0");
});

test("QA1200 CLI live SSH 缺八机清单在创建审计、备份或执行器状态前拒绝", () => {
  const dir = mkdtempSync(join(tmpdir(), "qa1200-ssh-missing-"));
  const approvalPath = writeR76SshApproval(dir);
  const sshPath = join(dir, "ssh.json");
  const audit = join(dir, "audit", "ssh.ndjson");
  const backup = join(dir, "backups.json");
  writeFileSync(sshPath, JSON.stringify(r76SshConfig()));
  const fake = installR76FakeSsh(dir);
  const run = runCli([
    "--live", "--apply", "--approval", approvalPath, "--action", "deploy",
    "--management-kind", "ssh", "--ssh-config", sshPath, "--audit-out", audit,
    "--backup-out", backup,
  ], {
    PATH: `${fake.bin}:${process.env.PATH}`,
    PRISM_FAKE_SSH_STATE: fake.statePath,
  });
  assert.notEqual(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /inventory|八机|target-artifact|目标制品/);
  assert.equal(existsSync(backup), false);
  assert.equal(existsSync(audit), false);
  assert.equal(existsSync(fake.statePath), false);
});
