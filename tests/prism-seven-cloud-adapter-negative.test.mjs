import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {
  createLiveTransport,
  createOfflineTransport,
  defaultNonsecretConfig,
  runApprovedDeploy,
  validateBackupManifest,
  validateNonsecretConfig,
  validateOperatorApproval,
} from "../src/prism-seven-cloud-adapter.ts";
import {seedManagementRoot} from "../src/prism-seven-cloud-mgmt.ts";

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

test("占位配置与合成健康开关不能部署", async () => {
  const placeholder = JSON.parse(readFileSync(fileURLToPath(new URL("../deploy/seven-cloud/config.placeholder.json", import.meta.url)), "utf8"));
  const rejected = validateNonsecretConfig(placeholder);
  assert.equal(rejected.ok, false);
  const result = await runApprovedDeploy({
    config: placeholder,
    transport: createOfflineTransport(),
    approval,
    dryRun: false,
    now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.applied.length, 0);
});

test("缺少批准、过期批准、用途不符都拒绝 apply", async () => {
  const config = defaultNonsecretConfig();
  const transport = createOfflineTransport();
  assert.equal((await runApprovedDeploy({config, transport, dryRun: false, now})).ok, false);
  assert.equal((await runApprovedDeploy({
    config, transport, dryRun: false, now,
    approval: {...approval, expiresAt: now - 1},
  })).ok, false);
  assert.equal(validateOperatorApproval({...approval, purpose: "seven-cloud-rollback"}, "seven-cloud-deploy", now).ok, false);
});

test("凭据、真实地址、直连回落配置必须拒绝", () => {
  const config = defaultNonsecretConfig();
  assert.equal(validateNonsecretConfig({...config, exits: {...config.exits, overseas: {kind: "vultr", name: "token-abc"}}}).ok, false);
  assert.equal(validateNonsecretConfig({...config, hosts: {...config.hosts, "01": {...config.hosts["01"], alias: "https://vm.example"}}}).ok, false);
  assert.equal(validateNonsecretConfig({...config, allowDirectFallback: true}).ok, false);
});

test("部分 apply 先写入再抛错时仍回滚该主机", async () => {
  const config = defaultNonsecretConfig();
  const transport = createOfflineTransport({}, {mutateThenThrowHost: "02"});
  const result = await runApprovedDeploy({config, transport, approval, dryRun: false, now});
  assert.equal(result.ok, false);
  assert.equal(result.rollbackVerified, true);
  assert.ok(result.rolledBack.includes("01"));
  assert.ok(result.rolledBack.includes("02"));
  assert.equal((await transport.probeVersion("01")).version, "pkg-e04-0");
  assert.equal((await transport.probeVersion("02")).version, "pkg-e04-0");
});

test("版本探针失败或应用走直连时必须回滚并复核", async () => {
  const config = defaultNonsecretConfig();
  const versionFail = createOfflineTransport({}, {failVersionHost: "02"});
  const versionResult = await runApprovedDeploy({config, transport: versionFail, approval, dryRun: false, now});
  assert.equal(versionResult.ok, false);
  assert.equal(versionResult.rollbackVerified, true);
  assert.equal((await versionFail.probeVersion("02")).version, "pkg-e04-0");

  const directFail = createOfflineTransport({}, {forceDirectHost: "10"});
  const directResult = await runApprovedDeploy({config, transport: directFail, approval, dryRun: false, now});
  assert.equal(directResult.ok, false);
  assert.match(directResult.reasons.join("；"), /直连/);
  assert.equal(directResult.rollbackVerified, true);
  assert.equal((await directFail.probeAppEgress("10")).egress, "vultr");
});

test("管理通道不可达时失败关闭，不得改走直连", async () => {
  const config = defaultNonsecretConfig();
  const transport = createOfflineTransport({"03": {managementReachable: false}});
  const result = await runApprovedDeploy({config, transport, approval, dryRun: false, now});
  assert.equal(result.ok, false);
  assert.match(result.reasons.join("；"), /禁止直连/);
});

test("live 无批准或无执行器不得创建传输", () => {
  assert.throws(() => createLiveTransport({config: defaultNonsecretConfig(), now}), /批准/);
  assert.throws(() => createLiveTransport({approval, config: defaultNonsecretConfig(), now}), /管理通道执行器/);
});

test("备份清单缺字段或含凭据必须拒绝", () => {
  assert.equal(validateBackupManifest({schema: "wrong", createdAt: now, hosts: []}).ok, false);
  assert.equal(validateBackupManifest({
    schema: "prism-seven-cloud-backup-v1",
    createdAt: now,
    hosts: [{hostId: "01", version: "pkg", appId: "token-abc", appRunning: true, egress: "five-store", managementReachable: true}],
  }).ok, false);
});

test("CLI 负向：合成健康拒绝不匹配，回滚缺备份失败，live 无管理通道失败关闭", () => {
  const health = runCli(["--action", "health"]);
  assert.notEqual(health.status, 0);
  const healthPayload = JSON.parse(health.stdout);
  assert.equal(healthPayload.synthetic, true);
  assert.equal(healthPayload.label, "offline-synthetic");
  assert.match(healthPayload.reasons.join("；"), /版本不匹配/);

  const rollback = runCli(["--apply", "--operator-approved", "--action", "rollback", "--now", String(now)]);
  assert.notEqual(rollback.status, 0);
  assert.match(rollback.stdout, /备份/);

  const liveHealth = runCli(["--live", "--operator-approved", "--action", "health", "--now", String(now)]);
  assert.notEqual(liveHealth.status, 0);
  assert.match(liveHealth.stdout, /management-root|管理通道/);

  const root = mkdtempSync(join(tmpdir(), "e04-bad-backup-"));
  seedManagementRoot(root, defaultNonsecretConfig());
  const bad = join(root, "bad-backups.json");
  writeFileSync(bad, JSON.stringify({schema: "nope", hosts: []}));
  const badRollback = runCli([
    "--offline", "--apply", "--operator-approved", "--action", "rollback",
    "--management-root", root, "--backups", bad, "--now", String(now),
  ]);
  assert.notEqual(badRollback.status, 0);
});
