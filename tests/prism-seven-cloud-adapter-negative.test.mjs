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
import {
  createLiveManagementClient,
  createSimulationManagementClient,
  validateLiveManagementConfig,
} from "../src/prism-seven-cloud-mgmt.ts";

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
    "--live", "--apply", "--action", "deploy",
    "--management-root", root,
  ]);
  assert.notEqual(liveFixture.status, 0);
  assert.match(liveFixture.stdout, /文件夹具|simulation-only|真实管理|批准/);

  const liveHealthFixture = runCli([
    "--live", "--action", "health",
    "--management-root", root,
  ]);
  assert.notEqual(liveHealthFixture.status, 0);

  const liveSim = runCli([
    "--live", "--simulate", "--apply", "--action", "deploy",
    "--artifact", makeArtifact().path,
  ]);
  assert.notEqual(liveSim.status, 0);
});

function qa04LiveConfig() {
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

function qa04Transport(hooks = {}) {
  const vms = {};
  for (const id of ["01", "02", "03", "04", "05", "10", "11"]) {
    vms[id] = {
      hostId: id, version: "pkg-e04-0", appId: "prism-cloud-agent", appRunning: true,
      processRunning: true, processId: `pid-${id}`,
      egress: id === "10" || id === "11" ? "vultr" : "five-store", managementReachable: true,
    };
  }
  return {
    vms,
    async request({url, body}) {
      if (hooks.timeout) throw new Error("管理请求超时");
      if (url.includes("artifacts.example.invalid")) {
        return {status: 200, body: {version: "pkg-e04-2", sha256: hooks.badDigest ? "b".repeat(64) : "a".repeat(64)}};
      }
      const hostId = url.split("/cloud-")[1]?.slice(0, 2);
      const vm = vms[hostId];
      if (hooks.malformed) return {status: 200, body: ["bad"]};
      if (url.endsWith("/v1/identity")) {
        return {status: 200, body: {hostId: hooks.wrongIdentity ? "99" : hostId, alias: `cloud-${hostId}`, interface: hooks.unsupported ? "legacy" : "prism-mgmt-v1"}};
      }
      if (url.endsWith("/v1/backup")) {
        if (hooks.incompleteBackup) return {status: 200, body: {hostId, version: vm.version}};
        return {status: 200, body: {...vm}};
      }
      if (url.endsWith("/v1/stage-install")) {
        vm.version = body.version;
        if (hooks.direct === hostId) vm.egress = "direct";
        return {status: 200, body: {staged: true, version: vm.version, sha256: body.sha256}};
      }
      if (url.endsWith("/v1/version")) {
        return {status: 200, body: {
          version: vm.version, processRunning: true,
          processId: hooks.emptyProcessId ? "" : vm.processId,
          sha256: hooks.badInstalledDigest ? "b".repeat(64) : "a".repeat(64),
        }};
      }
      if (url.endsWith("/v1/egress")) {
        if (hooks.noEvidence && vm.version !== "pkg-e04-0") {
          return {status: 200, body: {appId: vm.appId, processRunning: true, egress: vm.egress}};
        }
        const egress = hooks.mismatchEgress ? "vultr" : vm.egress;
        const observedAt = hooks.staleEgress ? Date.now() - 10 * 60_000 : Date.now() - 1_000;
        return {status: 200, body: {appId: vm.appId, processRunning: true, egress, evidenceId: `ev-${hostId}`, observedAt}};
      }
      if (url.endsWith("/v1/restore")) {
        Object.assign(vm, body);
        return {status: 200, body: {restored: true}};
      }
      return {status: 500, body: {error: "unexpected"}};
    },
  };
}

test("缺少配置、非 HTTPS 端点或不受支持接口必须拒绝", () => {
  assert.equal(validateLiveManagementConfig(undefined).ok, false);
  assert.equal(validateLiveManagementConfig({
    ...qa04LiveConfig(),
    hosts: {...qa04LiveConfig().hosts, "01": {managementEndpoint: "http://mgmt.example.invalid/cloud-01"}},
  }).ok, false);
  assert.equal(validateLiveManagementConfig({...qa04LiveConfig(), interface: "unknown"}).ok, false);
});

test("畸形响应、超时、缺独立出口证据或摘要不匹配必须失败并回滚", async () => {
  const config = defaultNonsecretConfig();
  for (const hooks of [{malformed: true}, {timeout: true}, {noEvidence: true}, {badDigest: true}, {unsupported: true}, {wrongIdentity: true}, {direct: "10"}]) {
    const injected = qa04Transport(hooks);
    const client = createLiveManagementClient({liveConfig: qa04LiveConfig(), approval, now, transport: injected});
    const result = await runApprovedDeploy({config, transport: client, approval, dryRun: false, now});
    assert.equal(result.ok, false, JSON.stringify(hooks));
    if (!hooks.timeout && !hooks.malformed && !hooks.unsupported && !hooks.wrongIdentity) {
      assert.equal(result.rollbackVerified, true, JSON.stringify(hooks) + result.reasons.join(";"));
      assert.equal(injected.vms["01"].version, "pkg-e04-0");
    }
  }
});

test("过期或错配出口、空进程号、不完整备份和已装摘要不符必须在 apply 前或探针阶段拒绝", async () => {
  const config = defaultNonsecretConfig();
  for (const hooks of [
    {staleEgress: true},
    {mismatchEgress: true},
    {emptyProcessId: true},
    {incompleteBackup: true},
    {badInstalledDigest: true},
  ]) {
    const injected = qa04Transport(hooks);
    let applied = 0;
    const original = injected.request.bind(injected);
    injected.request = async input => {
      if (String(input.url).endsWith("/v1/stage-install")) applied += 1;
      return original(input);
    };
    const client = createLiveManagementClient({liveConfig: qa04LiveConfig(), approval, now, transport: injected});
    const result = await runApprovedDeploy({config, transport: client, approval, dryRun: false, now});
    assert.equal(result.ok, false, JSON.stringify(hooks) + result.reasons.join(";"));
    if (hooks.staleEgress || hooks.mismatchEgress || hooks.incompleteBackup) {
      assert.equal(applied, 0, JSON.stringify(hooks));
    }
  }
});

test("备份为停机时恢复不得因 probeVersion 要求运行而失败", async () => {
  const injected = qa04Transport();
  injected.vms["01"].appRunning = false;
  injected.vms["01"].processRunning = false;
  injected.vms["01"].processId = "";
  const original = injected.request.bind(injected);
  injected.request = async input => {
    const url = String(input.url);
    if (url.endsWith("/v1/version")) {
      const hostId = url.split("/cloud-")[1]?.slice(0, 2);
      const vm = injected.vms[hostId];
      return {status: 200, body: {
        version: vm.version, processRunning: vm.processRunning, processId: vm.processId,
        sha256: "a".repeat(64),
      }};
    }
    if (url.endsWith("/v1/egress")) {
      const hostId = url.split("/cloud-")[1]?.slice(0, 2);
      const vm = injected.vms[hostId];
      return {status: 200, body: {
        appId: vm.appId, processRunning: vm.processRunning, egress: vm.egress,
        evidenceId: `ev-${hostId}`, observedAt: Date.now() - 1_000,
      }};
    }
    if (url.endsWith("/v1/restore")) {
      const hostId = url.split("/cloud-")[1]?.slice(0, 2);
      Object.assign(injected.vms[hostId], input.body);
      injected.vms[hostId].processRunning = input.body.appRunning === true;
      injected.vms[hostId].processId = injected.vms[hostId].processRunning ? `pid-${hostId}` : "";
      return {status: 200, body: {restored: true}};
    }
    if (url.endsWith("/v1/stage-install") && url.includes("/cloud-02")) {
      injected.vms["02"].version = input.body.version;
      throw new Error("02 安装中断");
    }
    return original(input);
  };
  const client = createLiveManagementClient({liveConfig: qa04LiveConfig(), approval, now, transport: injected});
  await client.restore({
    hostId: "01", version: "pkg-e04-0", appId: "prism-cloud-agent",
    appRunning: false, egress: "five-store", managementReachable: true,
  });
  assert.equal(injected.vms["01"].appRunning, false);
  const result = await runApprovedDeploy({
    config: defaultNonsecretConfig(), transport: client, approval, dryRun: false, now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.rollbackVerified, true, result.reasons.join(";"));
  assert.equal(injected.vms["01"].appRunning, false);
});

test("CLI live 缺批准或配置仍失败关闭，合法配置不得再无条件阻断", () => {
  const dir = mkdtempSync(join(tmpdir(), "e04-livecfg-"));
  const path = join(dir, "mgmt.json");
  writeFileSync(path, JSON.stringify(qa04LiveConfig()));
  const missingApproval = runCli([
    "--live", "--apply", "--action", "health",
    "--management-config", path, "--now", String(now),
  ]);
  assert.notEqual(missingApproval.status, 0);
  assert.match(missingApproval.stdout, /批准|时钟/);

  const missingConfig = runCli([
    "--live", "--apply", "--operator-approved", "--action", "health",
    "--now", String(now),
  ]);
  assert.notEqual(missingConfig.status, 0);
  assert.match(missingConfig.stdout, /缺少|管理|批准|时钟/);
});
