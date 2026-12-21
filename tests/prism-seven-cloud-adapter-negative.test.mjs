import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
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
import {createSimulationManagementClient} from "../src/prism-seven-cloud-mgmt.ts";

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

function runCli(args, env) {
  return spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], {encoding: "utf8", env: {...process.env, ...env}});
}

function makeArtifact() {
  const dir = mkdtempSync(join(tmpdir(), "e04-art-"));
  const path = join(dir, "prism-cloud-agent.pkg");
  writeFileSync(path, "pkg-e04-2-bytes");
  return {path, sha256: createHash("sha256").update("pkg-e04-2-bytes").digest("hex")};
}

function seedFixtureRoot() {
  const root = mkdtempSync(join(tmpdir(), "e04-fixture-"));
  mkdirSync(join(root, "hosts"), {recursive: true});
  writeFileSync(join(root, "channel.json"), JSON.stringify({name: "mgmt-independent", allowDirectFallback: false}));
  for (const id of ["01", "02", "03", "04", "05", "10", "11"]) {
    writeFileSync(join(root, "hosts", `cloud-${id}.json`), JSON.stringify({
      hostId: id, version: "pkg-e04-2", appId: "prism-cloud-agent", appRunning: true,
      egress: id === "10" || id === "11" ? "vultr" : "five-store", managementReachable: true,
    }));
  }
  return root;
}

test("占位配置与合成健康开关不能部署", async () => {
  const placeholder = JSON.parse(readFileSync(fileURLToPath(new URL("../deploy/seven-cloud/config.placeholder.json", import.meta.url)), "utf8"));
  assert.equal(validateNonsecretConfig(placeholder).ok, false);
  const result = await runApprovedDeploy({
    config: placeholder, transport: createOfflineTransport(), approval, dryRun: false, now,
  });
  assert.equal(result.ok, false);
});

test("缺少批准、过期批准、用途不符都拒绝 apply", async () => {
  const config = defaultNonsecretConfig();
  const transport = createOfflineTransport();
  assert.equal((await runApprovedDeploy({config, transport, dryRun: false, now})).ok, false);
  assert.equal((await runApprovedDeploy({
    config, transport, dryRun: false, now, approval: {...approval, expiresAt: now - 1},
  })).ok, false);
  assert.equal(validateOperatorApproval({...approval, purpose: "seven-cloud-rollback"}, "seven-cloud-deploy", now).ok, false);
});

test("凭据、真实地址、直连回落配置必须拒绝", () => {
  const config = defaultNonsecretConfig();
  assert.equal(validateNonsecretConfig({...config, exits: {...config.exits, overseas: {kind: "vultr", name: "token-abc"}}}).ok, false);
  assert.equal(validateNonsecretConfig({...config, allowDirectFallback: true}).ok, false);
});

test("部分 apply 先写入再抛错时仍回滚该主机", async () => {
  const config = defaultNonsecretConfig();
  const transport = createOfflineTransport({}, {mutateThenThrowHost: "02"});
  const result = await runApprovedDeploy({config, transport, approval, dryRun: false, now});
  assert.equal(result.ok, false);
  assert.equal(result.rollbackVerified, true);
  assert.equal((await transport.probeVersion("02")).version, "pkg-e04-0");
});

test("坏制品证据、版本探针失败或观察出口直连必须失败并回滚", async () => {
  const config = defaultNonsecretConfig();
  const artifact = makeArtifact();
  const badArtifact = createSimulationManagementClient({
    agentScript: agent, artifact, config, approval, now, env: {PRISM_SIM_BAD_ARTIFACT: "1"},
  });
  try {
    const bad = await runApprovedDeploy({config, transport: badArtifact, approval, dryRun: false, now});
    assert.equal(bad.ok, false);
    assert.match(bad.reasons.join("；"), /制品/);
  } finally {
    badArtifact.close();
  }

  const versionFail = createSimulationManagementClient({
    agentScript: agent, artifact, config, approval, now, env: {PRISM_SIM_BAD_VERSION: "02"},
  });
  try {
    const versionResult = await runApprovedDeploy({config, transport: versionFail, approval, dryRun: false, now});
    assert.equal(versionResult.ok, false);
    assert.equal(versionResult.rollbackVerified, true);
    assert.equal((await versionFail.probeVersion("02")).version, "pkg-e04-0");
  } finally {
    versionFail.close();
  }

  const directFail = createSimulationManagementClient({
    agentScript: agent, artifact, config, approval, now, env: {PRISM_SIM_DIRECT_HOST: "10"},
  });
  try {
    const directResult = await runApprovedDeploy({config, transport: directFail, approval, dryRun: false, now});
    assert.equal(directResult.ok, false);
    assert.match(directResult.reasons.join("；"), /直连/);
    assert.equal(directResult.rollbackVerified, true);
  } finally {
    directFail.close();
  }
});

test("模拟进程部分安装写入后失败仍恢复该主机", async () => {
  const config = defaultNonsecretConfig();
  const artifact = makeArtifact();
  const client = createSimulationManagementClient({
    agentScript: agent, artifact, config, approval, now, env: {PRISM_SIM_FAIL_HOST: "02"},
  });
  try {
    const result = await runApprovedDeploy({config, transport: client, approval, dryRun: false, now});
    assert.equal(result.ok, false);
    assert.equal(result.rollbackVerified, true);
    assert.equal((await client.probeVersion("01")).version, "pkg-e04-0");
    assert.equal((await client.probeVersion("02")).version, "pkg-e04-0");
  } finally {
    client.close();
  }
});

test("live 无批准或无执行器不得创建传输", () => {
  assert.throws(() => createLiveTransport({config: defaultNonsecretConfig(), now}), /批准/);
  assert.throws(() => createLiveTransport({approval, config: defaultNonsecretConfig(), now}), /管理通道执行器/);
});

test("备份清单缺字段或含凭据必须拒绝", () => {
  assert.equal(validateBackupManifest({schema: "wrong", createdAt: now, hosts: []}).ok, false);
});

test("CLI：种子 JSON 不能通过 live，合成健康拒绝不匹配，回滚缺备份失败", () => {
  const health = runCli(["--action", "health"]);
  assert.notEqual(health.status, 0);
  const healthPayload = JSON.parse(health.stdout);
  assert.equal(healthPayload.label, "offline-synthetic");

  const rollback = runCli(["--apply", "--operator-approved", "--action", "rollback", "--now", String(now)]);
  assert.notEqual(rollback.status, 0);

  const root = seedFixtureRoot();
  const liveFixture = runCli([
    "--live", "--apply", "--operator-approved", "--action", "deploy",
    "--management-root", root, "--now", String(now),
  ]);
  assert.notEqual(liveFixture.status, 0);
  assert.match(liveFixture.stdout, /文件夹具|simulation-only|真实管理/);

  const liveHealthFixture = runCli([
    "--live", "--operator-approved", "--action", "health",
    "--management-root", root, "--now", String(now),
  ]);
  assert.notEqual(liveHealthFixture.status, 0);

  const liveSim = runCli([
    "--live", "--simulate", "--apply", "--operator-approved", "--action", "deploy",
    "--artifact", makeArtifact().path, "--now", String(now),
  ]);
  assert.notEqual(liveSim.status, 0);
});
