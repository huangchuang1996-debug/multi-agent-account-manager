import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync} from "node:fs";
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
  validateNonsecretConfig,
} from "../src/prism-seven-cloud-adapter.ts";
import {createApprovedManagementExecutor, seedManagementRoot} from "../src/prism-seven-cloud-mgmt.ts";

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

function runCli(args) {
  return spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], {encoding: "utf8"});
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
  assert.equal((await transport.probeVersion("10")).version, "pkg-e04-2");
  assert.equal((await transport.probeAppEgress("10")).egress, "vultr");
});

test("已批准 live 传输接入管理通道后可探针，缺执行器立即失败关闭", async () => {
  const config = defaultNonsecretConfig();
  const root = mkdtempSync(join(tmpdir(), "e04-mgmt-"));
  seedManagementRoot(root, config, { "01": "pkg-e04-2", "02": "pkg-e04-2", "03": "pkg-e04-2", "04": "pkg-e04-2", "05": "pkg-e04-2", "10": "pkg-e04-2", "11": "pkg-e04-2" });
  const executor = createApprovedManagementExecutor({root, config, approval, now});
  const transport = createLiveTransport({approval, config, executor, now});
  assert.equal((await transport.probeVersion("01")).version, "pkg-e04-2");
  assert.throws(() => createLiveTransport({approval, config, now}), /管理通道执行器/);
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
  assert.equal(report.synthetic, true);
  assert.equal(report.label, "offline-synthetic");
  assert.match(report.reasons.join("；"), /版本不匹配/);
});

test("命令行默认 dry-run；live dry-run 不退出 2；批准后 live 缺管理通道失败关闭", () => {
  const dry = runCli(["--action", "deploy"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout).dryRun, true);
  const live = runCli(["--live", "--action", "deploy"]);
  assert.equal(live.status, 0, live.stderr + live.stdout);
  assert.equal(JSON.parse(live.stdout).live, true);
  const liveApply = runCli(["--live", "--apply", "--operator-approved", "--action", "deploy", "--now", String(now)]);
  assert.notEqual(liveApply.status, 0);
  assert.match(liveApply.stdout + liveApply.stderr, /management-root|管理通道/);
});

test("CLI 管理通道部署会先落盘备份，健康检查通过，回滚读取备份清单", () => {
  const config = defaultNonsecretConfig();
  const root = mkdtempSync(join(tmpdir(), "e04-cli-"));
  seedManagementRoot(root, config);
  const backup = join(root, "backups.json");
  const deployed = runCli([
    "--offline", "--apply", "--operator-approved", "--action", "deploy",
    "--management-root", root, "--backup-out", backup, "--now", String(now),
  ]);
  assert.equal(deployed.status, 0, deployed.stderr + deployed.stdout);
  const deployedPayload = JSON.parse(deployed.stdout);
  assert.equal(deployedPayload.ok, true);
  const manifest = JSON.parse(readFileSync(backup, "utf8"));
  assert.equal(manifest.schema, "prism-seven-cloud-backup-v1");
  assert.equal(manifest.hosts.length, 7);
  const health = runCli([
    "--offline", "--operator-approved", "--action", "health",
    "--management-root", root, "--now", String(now),
  ]);
  assert.equal(health.status, 0, health.stderr + health.stdout);
  const healthPayload = JSON.parse(health.stdout);
  assert.equal(healthPayload.ok, true);
  assert.equal(healthPayload.synthetic, false);
  const rolled = runCli([
    "--offline", "--apply", "--operator-approved", "--action", "rollback",
    "--management-root", root, "--backups", backup, "--now", String(now),
  ]);
  assert.equal(rolled.status, 0, rolled.stderr + rolled.stdout);
  const rolledPayload = JSON.parse(rolled.stdout);
  assert.equal(rolledPayload.rollbackVerified, true);
});
