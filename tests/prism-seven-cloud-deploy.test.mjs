import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync, writeFileSync, mkdirSync} from "node:fs";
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

function runCli(args) {
  return spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], {encoding: "utf8"});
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
  assert.match(liveApply.stdout + liveApply.stderr, /缺少|管理/);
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
