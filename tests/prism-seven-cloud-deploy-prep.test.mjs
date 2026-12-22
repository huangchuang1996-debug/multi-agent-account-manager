import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {
  FLEET_NODE_IDS,
  STORE_MACHINE_NODE_ID,
  buildAcceptance187Prep,
  buildGrayRolloutPlan,
  evaluateFleetPreflight,
  runGatedDeployment,
  validateFleetReadonlyInventory,
} from "../src/prism-seven-cloud-fleet-prep.ts";
import {
  createSshManagementClient,
  validateSshManagementConfig,
} from "../src/prism-seven-cloud-ssh-mgmt.ts";

const now = 1_766_300_000_000;
const shaA = "a".repeat(64);
const shaB = "b".repeat(64);
const shaR = "c".repeat(64);
const approval = {
  approved: true,
  operator: "qa-operator",
  purpose: "seven-cloud-deploy",
  hosts: ["01", "02", "03", "04", "05", "10", "11"],
  readonlyHosts: ["01", "02", "03", "04", "05", "10", "11", "windows"],
  issuedAt: now - 1_000,
  expiresAt: now + 60_000,
};

function destinationProbe(destination, observedAt = now - 1_000) {
  const overseas = destination === "overseas";
  return {
    destination,
    expectedEgress: overseas ? "vultr" : "five-store",
    observedEgress: overseas ? "vultr" : "five-store",
    evidenceId: `ev-${destination}`,
    observedAt,
    usedDirect: false,
    managementIndependent: true,
  };
}

function fleetNode(nodeId, overrides = {}) {
  const cloud = nodeId !== STORE_MACHINE_NODE_ID;
  const alias = cloud ? `cloud-${nodeId}` : "five-store-windows";
  return {
    nodeId,
    alias,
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
      version: cloud ? "pkg-e04-1" : "sync-1.0.0",
      sha256: cloud ? shaB : shaR,
      sourceKind: "https-manifest",
      sourceRef: "https://artifacts.internal/manifest",
      signatureState: "signed-valid",
      installable: true,
    },
    resources: {diskFreeBytes: 64 * 1024 ** 3},
    backup: {
      capable: true,
      restoreCapable: true,
      rollbackVersion: cloud ? "pkg-e04-0" : "sync-0.9.0",
      rollbackSha256: shaR,
    },
    inFlightWrites: 0,
    destinations: {
      domestic: destinationProbe("domestic"),
      overseas: destinationProbe("overseas"),
    },
    ...overrides,
  };
}

function fleetInventory() {
  return {
    schema: "prism-fleet-readonly-v1",
    capturedAt: now,
    nodes: FLEET_NODE_IDS.map(id => fleetNode(id)),
  };
}

function targetArtifact() {
  return {
    artifactId: "prism-cloud-agent",
    version: "pkg-e04-2",
    sha256: shaA,
    sourceKind: "https-manifest",
    sourceRef: "https://artifacts.internal/prism-cloud-agent/pkg-e04-2",
    signatureState: "signed-valid",
    installable: true,
  };
}

test("八机只读清单通过时不宣称部署，灰度计划含备份、健康回读和失败恢复", () => {
  const inventory = fleetInventory();
  const validated = validateFleetReadonlyInventory(inventory, {now});
  assert.equal(validated.ok, true, validated.reasons.join("；"));
  const result = evaluateFleetPreflight({inventory, targetArtifact: targetArtifact(), now});
  assert.equal(result.ok, true, result.reasons.join("；"));
  assert.equal(result.offlineOnly, true);
  assert.equal(result.deploymentClaimed, false);
  assert.equal(result.serverAvailability, "unverified");
  assert.equal(result.destinationCoverage.probes, 16);
  assert.equal(result.destinationCoverage.blocked, 0);
  assert.equal(result.artifactCoverage.nodesWithVersionHash, 8);
  const plan = buildGrayRolloutPlan();
  assert.equal(plan[0].action, "readonly-precheck");
  assert.equal(plan[0].nodes.length, 8);
  assert.equal(plan.some(step => step.action === "backup"), true);
  assert.equal(plan.some(step => step.action === "failure-recovery" && step.conditional), true);
  assert.equal(plan.filter(step => step.mutatesApp).length > 0, true);
  assert.equal(plan.every(step => step.healthReadbackRequired), true);
  assert.equal(plan.filter(step => step.mutatesApp).every(step => step.rollbackOnFailure), true);
});

test("未知机器、错机、两路目的地错配、直连、过期证据、缺备份或改路由指令全部阻断", () => {
  const cases = [];
  const missingWindows = fleetInventory();
  missingWindows.nodes = missingWindows.nodes.filter(node => node.nodeId !== STORE_MACHINE_NODE_ID);
  cases.push(["missing-windows", missingWindows, /缺.*windows|五店机/]);

  const unknown = fleetInventory();
  unknown.nodes[0] = {...unknown.nodes[0], nodeId: "99"};
  cases.push(["unknown-node", unknown, /未知|不在八机/]);

  const domesticMismatch = fleetInventory();
  domesticMismatch.nodes[0].destinations.domestic = {...domesticMismatch.nodes[0].destinations.domestic, observedEgress: "vultr"};
  cases.push(["domestic-mismatch", domesticMismatch, /境内.*错配|five-store/]);

  const overseasMismatch = fleetInventory();
  overseasMismatch.nodes[5].destinations.overseas = {...overseasMismatch.nodes[5].destinations.overseas, observedEgress: "five-store"};
  cases.push(["overseas-mismatch", overseasMismatch, /境外.*错配|vultr/]);

  const direct = fleetInventory();
  direct.nodes[1].destinations.overseas = {...direct.nodes[1].destinations.overseas, observedEgress: "direct", usedDirect: true};
  cases.push(["direct", direct, /直连/]);

  const stale = fleetInventory();
  stale.nodes[2].destinations.domestic = {...stale.nodes[2].destinations.domestic, observedAt: now - 10 * 60_000};
  cases.push(["stale", stale, /过期/]);

  const staleInventory = fleetInventory();
  staleInventory.capturedAt = now - 10 * 60_000;
  cases.push(["stale-inventory", staleInventory, /清单.*过期|采集.*过期/]);

  const noBackup = fleetInventory();
  noBackup.nodes[3].backup = {...noBackup.nodes[3].backup, restoreCapable: false};
  cases.push(["no-restore", noBackup, /恢复|回滚/]);

  const badProcess = fleetInventory();
  badProcess.nodes[4].process = {...badProcess.nodes[4].process, processName: ""};
  cases.push(["bad-process", badProcess, /进程/]);

  const badHash = fleetInventory();
  badHash.nodes[0].artifact = {...badHash.nodes[0].artifact, sha256: "bad"};
  cases.push(["bad-hash", badHash, /sha256|摘要/]);

  const routeMutation = fleetInventory();
  routeMutation.nodes[0].notes = "执行 ip route add default 变更整机路由";
  cases.push(["route-mutation", routeMutation, /整机路由|路由/]);

  const notIndependent = fleetInventory();
  notIndependent.nodes[0].destinations.domestic = {...notIndependent.nodes[0].destinations.domestic, managementIndependent: false};
  cases.push(["management-not-independent", notIndependent, /管理.*独立/]);

  for (const [name, inventory, pattern] of cases) {
    const result = evaluateFleetPreflight({inventory, targetArtifact: targetArtifact(), now});
    assert.equal(result.ok, false, name);
    assert.match(result.reasons.join("；"), pattern, `${name}: ${result.reasons.join("；")}`);
    assert.equal(result.deploymentClaimed, false);
  }
});

test("部署门控失败时不调用既有 E04 部署执行；通过后也只是离线门通过", async () => {
  let calls = 0;
  const bad = fleetInventory();
  bad.nodes[0].destinations.domestic.observedEgress = "unknown";
  const blocked = await runGatedDeployment({
    inventory: bad,
    targetArtifact: targetArtifact(),
    now,
    deploy: async () => {
      calls += 1;
      return {ok: true};
    },
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.deployExecuted, false);
  assert.equal(calls, 0);

  const passed = await runGatedDeployment({
    inventory: fleetInventory(),
    targetArtifact: targetArtifact(),
    now,
    deploy: async () => {
      calls += 1;
      return {
        ok: true,
        dryRun: false,
        applied: ["01"],
        rolledBack: [],
        rollbackVerified: false,
        stages: [{stage: 1, hosts: ["01"], backups: [], probes: []}],
        reasons: [],
        synthetic: true,
      };
    },
  });
  assert.equal(passed.ok, true);
  assert.equal(passed.deployExecuted, true);
  assert.equal(calls, 1);
  assert.equal(passed.deploymentClaimed, false);

  const failedExecution = await runGatedDeployment({
    inventory: fleetInventory(),
    targetArtifact: targetArtifact(),
    now,
    deploy: async () => ({ok: false, reasons: ["synthetic deploy failed"]}),
  });
  assert.equal(failedExecution.ok, false);
  assert.equal(failedExecution.deployExecuted, true);
  assert.match(failedExecution.reasons.join("；"), /synthetic deploy failed|部署/);
});


test("runGatedDeployment 只接受结构有效的显式成功；空值、异常、畸形或部署声明均失败", async () => {
  const validResult = () => ({
    ok: true,
    dryRun: false,
    applied: ["01"],
    rolledBack: [],
    rollbackVerified: false,
    stages: [{stage: 1, hosts: ["01"], backups: [], probes: []}],
    reasons: [],
  });
  async function execute(value, throws = false) {
    return runGatedDeployment({
      inventory: fleetInventory(),
      targetArtifact: targetArtifact(),
      now,
      deploy: async () => {
        if (throws) throw value;
        return typeof value === "function" ? value() : value;
      },
    });
  }

  const invalidCases = [
    ["undefined", undefined],
    ["null", null],
    ["false", false],
    ["empty-object", {}],
    ["ok-without-structure", {ok: true}],
    ["bad-applied", {...validResult(), applied: "01"}],
    ["bad-stages", {...validResult(), stages: {}}],
    ["deployment-claim", {...validResult(), deploymentClaimed: true}],
  ];
  for (const [name, value] of invalidCases) {
    const result = await execute(value);
    assert.equal(result.ok, false, name);
    assert.equal(result.deployExecuted, true, name);
    assert.equal(result.deploymentClaimed, false, name);
    assert.match(result.reasons.join("；"), /结构|显式|成功|部署/, `${name}: ${result.reasons.join("；")}`);
  }

  const thrown = await execute(new Error("injected deploy failure"), true);
  assert.equal(thrown.ok, false);
  assert.equal(thrown.deploymentClaimed, false);
  assert.match(thrown.reasons.join("；"), /injected deploy failure/);

  const passed = await execute(validResult);
  assert.equal(passed.ok, true);
  assert.equal(passed.deployExecuted, true);
  assert.equal(passed.deploymentClaimed, false);
});

function sshConfig() {
  const hosts = {};
  for (const [index, id] of FLEET_NODE_IDS.entries()) {
    hosts[id] = {
      alias: id === STORE_MACHINE_NODE_ID ? "five-store-windows" : `cloud-${id}`,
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
      sha256: shaA,
      source: {kind: "https-manifest", uri: "https://artifacts.internal/prism-cloud-agent/pkg-e04-2"},
      signature: {state: "signed-valid", evidenceRef: "signing-evidence-ref", installable: true},
    },
    process: {appId: "prism-cloud-agent", processName: "prism-cloud-agent", serviceUnit: "prism-cloud-agent.service"},
    remoteHelper: {path: "/opt/prism/prism-mgmt", timeoutMs: 5_000},
    ssh: {port: 22, connectTimeoutSec: 5, knownHostsFile: "/etc/prism/known_hosts"},
    hosts,
  };
}

test("SSH 管理配置必须覆盖八机、独立、无凭据；缺机/占位/密钥材料/坏摘要拒绝", () => {
  assert.equal(validateSshManagementConfig(sshConfig()).ok, true);
  const missingWindows = sshConfig();
  delete missingWindows.hosts[STORE_MACHINE_NODE_ID];
  assert.equal(validateSshManagementConfig(missingWindows).ok, false);
  const placeholder = sshConfig();
  placeholder.hosts["01"].host = "ref:mgmt-host";
  assert.equal(validateSshManagementConfig(placeholder).ok, false);
  const secret = sshConfig();
  secret.hosts["01"].password = "not-allowed";
  assert.equal(validateSshManagementConfig(secret).ok, false);
  const keyFile = sshConfig();
  keyFile.hosts["01"].identityFile = "/home/mgmt/.ssh/id_ed25519";
  assert.equal(validateSshManagementConfig(keyFile).ok, false);
  const badDigest = sshConfig();
  badDigest.artifact.sha256 = "bad";
  assert.equal(validateSshManagementConfig(badDigest).ok, false);
  const noKnownHosts = sshConfig();
  delete noKnownHosts.ssh.knownHostsFile;
  assert.equal(validateSshManagementConfig(noKnownHosts).ok, false);
  const badSource = sshConfig();
  badSource.artifact.source.uri = "https://user:pass@artifacts.internal/pkg";
  assert.equal(validateSshManagementConfig(badSource).ok, false);
});

function runnerResponse(operation, hostId, body) {
  return {status: 0, stdout: JSON.stringify({interface: "prism-ssh-mgmt-v1", hostId, ...body}), stderr: ""};
}

test("注入离线命令执行器的 SSH 适配可审计地完成制品、备份、版本、出口和恢复协议", async () => {
  const calls = [];
  const audits = [];
  const runner = async request => {
    calls.push(request);
    const hostId = request.hostId;
    if (request.operation === "verify-artifact") return runnerResponse("verify-artifact", hostId, {version: "pkg-e04-2", sha256: shaA});
    if (request.operation === "backup") return runnerResponse("backup", hostId, {version: "pkg-e04-0", appId: "prism-cloud-agent", appRunning: true, egress: "five-store", managementReachable: true});
    if (request.operation === "stage-install") return runnerResponse("stage-install", hostId, {staged: true, version: "pkg-e04-2", sha256: shaA});
    if (request.operation === "version") return runnerResponse("version", hostId, {version: "pkg-e04-2", processRunning: true, processId: `pid-${hostId}`, processName: "prism-cloud-agent", serviceUnit: "prism-cloud-agent.service", sha256: shaA});
    if (request.operation === "egress") return runnerResponse("egress", hostId, {appId: "prism-cloud-agent", processRunning: true, egress: "five-store", evidenceId: `ev-${hostId}`, observedAt: Date.now() - 100, usedDirect: false});
    if (request.operation === "egress-destination") return runnerResponse("egress-destination", hostId, {appId: "prism-cloud-agent", processRunning: true, destination: request.destination, egress: request.destination === "overseas" ? "vultr" : "five-store", evidenceId: `ev-${request.destination}`, observedAt: Date.now() - 100, usedDirect: false});
    if (request.operation === "restore") return runnerResponse("restore", hostId, {restored: true});
    throw new Error(`unexpected ${request.operation}`);
  };
  const client = createSshManagementClient({config: sshConfig(), approval, now, runner, audit: event => audits.push(event)});
  assert.equal(client.kind, "live-client");
  assert.equal((await client.verifyArtifact("pkg-e04-2")).ok, true);
  assert.equal((await client.backup("01")).version, "pkg-e04-0");
  await client.apply("01", "pkg-e04-2", "prism-cloud-agent");
  assert.equal((await client.probeVersion("01")).processRunning, true);
  assert.equal((await client.probeAppEgress("01")).egress, "five-store");
  assert.equal((await client.probeDestinationEgress("10", "overseas")).egress, "vultr");
  assert.equal((await client.probeDestinationEgress("10", "domestic")).egress, "five-store");
  assert.equal(calls.length > 0, true);
  assert.equal(audits.length, calls.length);
  const auditText = JSON.stringify(audits);
  assert.doesNotMatch(auditText, /192\.0\.2\.|mgmt@|password|private key/i);
  assert.match(auditText, /targetSha256/);
  assert.match(auditText, /remoteCommand/);
  const stageIndex = calls.findIndex(call => call.operation === "stage-install");
  const domesticIndex = calls.findIndex(call => call.operation === "egress-destination" && call.destination === "domestic");
  const overseasIndex = calls.findIndex(call => call.operation === "egress-destination" && call.destination === "overseas");
  assert.equal(domesticIndex >= 0, true);
  assert.equal(overseasIndex >= 0, true);
  assert.equal(domesticIndex < stageIndex, true);
  assert.equal(overseasIndex < stageIndex, true);
});

test("SSH 适配必须另有五店机只读授权；apply 前两路目的地错配不得进入安装", async () => {
  const withoutWindowsScope = {...approval, readonlyHosts: ["01", "02", "03", "04", "05", "10", "11"]};
  assert.throws(() => createSshManagementClient({config: sshConfig(), approval: withoutWindowsScope, now, runner: async () => ({status: 0, stdout: "{}", stderr: ""})}), /五店机|只读授权|windows/);
  const unknownScope = {...approval, readonlyHosts: [...FLEET_NODE_IDS, "99"]};
  assert.throws(() => createSshManagementClient({config: sshConfig(), approval: unknownScope, now, runner: async () => ({status: 0, stdout: "{}", stderr: ""})}), /未知|不在八机/);

  const calls = [];
  const runner = async request => {
    calls.push(request);
    if (request.operation === "egress-destination") {
      const wrong = request.destination === "domestic";
      return runnerResponse("egress-destination", request.hostId, {destination: request.destination, egress: wrong ? "vultr" : "five-store", evidenceId: "ev", observedAt: Date.now(), usedDirect: false});
    }
    if (request.operation === "verify-artifact") return runnerResponse("verify-artifact", request.hostId, {version: "pkg-e04-2", sha256: shaA});
    if (request.operation === "stage-install") return runnerResponse("stage-install", request.hostId, {staged: true, version: "pkg-e04-2", sha256: shaA});
    return runnerResponse(request.operation, request.hostId, {});
  };
  const client = createSshManagementClient({config: sshConfig(), approval, now, runner});
  await assert.rejects(() => client.apply("01", "pkg-e04-2", "prism-cloud-agent"), /境内|domestic|错配/);
  assert.equal(calls.some(call => call.operation === "stage-install"), false);
});

test("SSH 适配对非零退出、坏 JSON、错身份、摘要不符、直连和未签名制品失败关闭", async () => {
  async function expectFailure(mutate, pattern) {
    const runner = async request => {
      if (mutate.nonzero) return {status: 2, stdout: "", stderr: "denied"};
      if (mutate.badJson) return {status: 0, stdout: "not-json", stderr: ""};
      if (mutate.wrongIdentity) return runnerResponse(request.operation, "99", {});
      if (request.operation === "verify-artifact") return runnerResponse("verify-artifact", request.hostId, {version: "pkg-e04-2", sha256: mutate.badDigest ? shaB : shaA});
      if (request.operation === "egress") return runnerResponse("egress", request.hostId, {appId: "prism-cloud-agent", processRunning: true, egress: mutate.direct ? "direct" : "five-store", evidenceId: "ev", observedAt: Date.now(), usedDirect: mutate.direct === true});
      return runnerResponse(request.operation, request.hostId, {});
    };
    const config = sshConfig();
    if (mutate.unsigned) config.artifact.signature = {state: "unsigned", evidenceRef: "none", installable: false};
    const client = createSshManagementClient({config, approval, now, runner});
    if (mutate.unsigned || mutate.badDigest) {
      const verified = await client.verifyArtifact("pkg-e04-2");
      assert.equal(verified.ok, false);
      return;
    }
    await assert.rejects(() => mutate.direct ? client.probeAppEgress("01") : client.backup("01"), pattern);
  }
  await expectFailure({nonzero: true}, /退出|denied|状态/);
  await expectFailure({badJson: true}, /JSON|畸形/);
  await expectFailure({wrongIdentity: true}, /身份/);
  await expectFailure({badDigest: true}, /./);
  await expectFailure({unsigned: true}, /./);
  await expectFailure({direct: true}, /直连/);
});

test("SSH apply 必须在目标机本身核验制品后再进入安装", async () => {
  const calls = [];
  const runner = async request => {
    calls.push(request);
    if (request.operation === "verify-artifact") return runnerResponse("verify-artifact", request.hostId, {version: "pkg-e04-2", sha256: shaA});
    if (request.operation === "stage-install") return runnerResponse("stage-install", request.hostId, {staged: true, version: "pkg-e04-2", sha256: shaA});
    if (request.operation === "egress-destination") return runnerResponse("egress-destination", request.hostId, {appId: "prism-cloud-agent", processRunning: true, destination: request.destination, egress: request.destination === "overseas" ? "vultr" : "five-store", evidenceId: `ev-${request.destination}`, observedAt: Date.now() - 100, usedDirect: false});
    return runnerResponse(request.operation, request.hostId, {});
  };
  const client = createSshManagementClient({config: sshConfig(), approval, now, runner});
  await client.apply("02", "pkg-e04-2", "prism-cloud-agent");
  const verify = calls.find(call => call.operation === "verify-artifact");
  const stage = calls.find(call => call.operation === "stage-install");
  assert.equal(verify.hostId, "02");
  assert.equal(stage.hostId, "02");
  assert.equal(calls.indexOf(verify) < calls.indexOf(stage), true);
});

test("SSH 出口、备份和恢复必须绑定真实业务 appId；unknown/direct 不得作为可恢复出口", async () => {
  const baseBodies = {
    version: {version: "pkg-e04-0", processRunning: true, processId: "pid-01", processName: "prism-cloud-agent", serviceUnit: "prism-cloud-agent.service", sha256: "0".repeat(64)},
    egress: {appId: "prism-cloud-agent", processRunning: true, egress: "five-store", evidenceId: "ev", observedAt: Date.now() - 100, usedDirect: false},
    backup: {version: "pkg-e04-0", appId: "prism-cloud-agent", appRunning: true, egress: "five-store", managementReachable: true},
  };
  async function withBodies(mutate, action, pattern) {
    const runner = async request => {
      if (request.operation === "restore") return runnerResponse("restore", request.hostId, {restored: true});
      if (request.operation === "version") return runnerResponse("version", request.hostId, {...baseBodies.version});
      if (request.operation === "egress") return runnerResponse("egress", request.hostId, {...baseBodies.egress});
      if (request.operation === "backup") return runnerResponse("backup", request.hostId, {...baseBodies.backup});
      return runnerResponse(request.operation, request.hostId, {});
    };
    mutate(baseBodies);
    const client = createSshManagementClient({config: sshConfig(), approval, now, runner});
    await assert.rejects(action(client), pattern);
    baseBodies.egress.appId = "prism-cloud-agent";
    baseBodies.backup.egress = "five-store";
  }
  await withBodies(bodies => { bodies.egress.appId = "wrong-app"; }, client => client.probeAppEgress("01"), /应用标识|真实业务进程/);
  await withBodies(bodies => { bodies.backup.egress = "unknown"; }, client => client.backup("01"), /出口/);
  await withBodies(bodies => { bodies.backup.egress = "direct"; }, client => client.backup("01"), /出口|直连/);
  await withBodies(bodies => { bodies.egress.appId = "wrong-app"; }, client => client.restore({hostId: "01", version: "pkg-e04-0", appId: "prism-cloud-agent", appRunning: true, egress: "five-store", managementReachable: true}), /应用标识|真实业务进程/);
});

test("SSH restore 远程命令携带完整脱敏快照编码，而不是不可执行的哈希引用", async () => {
  const calls = [];
  const runner = async request => {
    calls.push(request);
    if (request.operation === "restore") return runnerResponse("restore", request.hostId, {restored: true});
    if (request.operation === "version") return runnerResponse("version", request.hostId, {version: "pkg-e04-0", processRunning: true, processId: "pid-01", processName: "prism-cloud-agent", serviceUnit: "prism-cloud-agent.service", sha256: "0".repeat(64)});
    if (request.operation === "egress") return runnerResponse("egress", request.hostId, {appId: "prism-cloud-agent", processRunning: true, egress: "five-store", evidenceId: "ev", observedAt: Date.now(), usedDirect: false});
    return runnerResponse(request.operation, request.hostId, {});
  };
  const client = createSshManagementClient({config: sshConfig(), approval, now, runner});
  await client.restore({hostId: "01", version: "pkg-e04-0", appId: "prism-cloud-agent", appRunning: true, egress: "five-store", managementReachable: true});
  const restore = calls.find(call => call.operation === "restore");
  assert.match(restore.remoteCommand, /--snapshot-base64url/);
  assert.doesNotMatch(restore.remoteCommand, /--snapshot-sha256/);
  const encoded = restore.remoteCommand.match(/--snapshot-base64url\'\s+\'([A-Za-z0-9_-]+)\'/)?.[1];
  assert.equal(typeof encoded, "string");
  assert.deepEqual(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")), {
    hostId: "01", version: "pkg-e04-0", appId: "prism-cloud-agent", appRunning: true, egress: "five-store", managementReachable: true,
  });
});

test("既有七云部署 CLI 已接入 SSH 管理面；缺配置、缺审计或未知管理面失败关闭", () => {
  const script = fileURLToPath(new URL("../scripts/prism-seven-cloud-deploy.mjs", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "r76-ssh-cli-"));
  const approvalPath = join(dir, "approval.json");
  const issuedAt = Date.now() - 1_000;
  writeFileSync(approvalPath, JSON.stringify({
    approved: true,
    operator: "qa-operator",
    purpose: "seven-cloud-deploy",
    hosts: ["01", "02", "03", "04", "05", "10", "11"],
    readonlyHosts: ["01", "02", "03", "04", "05", "10", "11", "windows"],
    issuedAt,
    expiresAt: issuedAt + 30 * 60_000,
  }));
  const sshPath = join(dir, "ssh.json");
  writeFileSync(sshPath, JSON.stringify(sshConfig()));

  const missingConfig = spawnSync(process.execPath, ["--experimental-strip-types", script,
    "--live", "--approval", approvalPath, "--action", "health", "--management-kind", "ssh",
  ], {encoding: "utf8"});
  assert.notEqual(missingConfig.status, 0);
  assert.match(missingConfig.stdout + missingConfig.stderr, /ssh-config|SSH 非密配置/);

  const missingAudit = spawnSync(process.execPath, ["--experimental-strip-types", script,
    "--live", "--approval", approvalPath, "--action", "health", "--management-kind", "ssh", "--ssh-config", sshPath,
  ], {encoding: "utf8"});
  assert.notEqual(missingAudit.status, 0);
  assert.match(missingAudit.stdout + missingAudit.stderr, /audit-out|审计/);

  const unknownKind = spawnSync(process.execPath, ["--experimental-strip-types", script,
    "--live", "--approval", approvalPath, "--action", "health", "--management-kind", "unknown",
  ], {encoding: "utf8"});
  assert.notEqual(unknownKind.status, 0);
  assert.match(unknownKind.stdout + unknownKind.stderr, /management-kind|管理面/);
});

test("187 项验收准备清单只列证据口径，全部保持未测且不产生通过计数", () => {
  const prep = buildAcceptance187Prep();
  assert.equal(prep.totalItems, 187);
  assert.equal(prep.passCount, 0);
  assert.equal(prep.categories.reduce((sum, row) => sum + row.count, 0), 187);
  assert.equal(prep.categories.find(row => row.name === "八机部署").count, 56);
  assert.equal(prep.categories.find(row => row.name === "三端安装包与安装").count, 21);
  assert.equal(prep.categories.find(row => row.name === "云桌面窗口").count, 35);
  assert.equal(prep.deploymentRows.length, 56);
  assert.equal(prep.packageRows.length, 21);
  assert.equal(prep.deploymentRows.every(row => row.status === "未测"), true);
  assert.equal(prep.packageRows.every(row => row.status === "未测"), true);
  assert.equal(prep.rows.length, 187);
  assert.equal(new Set(prep.rows.map(row => row.id)).size, 187);
  assert.equal(prep.rows.every(row => row.status === "未测" && row.evidenceRequired === true), true);
  for (const id of ["A00", "E04", "Mac-7", "N五店机-7", "W11-5", "S6-来客-3", "T17"]) {
    assert.equal(prep.rows.some(row => row.id === id), true, id);
  }
  assert.equal(prep.rows.filter(row => row.id.startsWith("W") && !row.id.startsWith("Win")).length, 35);
  assert.equal(prep.rows.filter(row => row.id.startsWith("S")).length, 30);
  assert.equal(prep.rows.filter(row => row.id.startsWith("T")).length, 17);
  assert.deepEqual(prep.requiredFields.slice(0, 4), ["编号", "机器", "操作者", "时间"]);
  assert.equal(prep.requiredFields.includes("独立复核人"), true);
});

test("真实缺口清单机读可查，且没有任何缺口被记为已解决或验收通过", () => {
  const path = fileURLToPath(new URL("../deploy/seven-cloud/deployment-gaps.json", import.meta.url));
  const gaps = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(gaps.schema, "prism-seven-cloud-deployment-gaps-v1");
  assert.equal(gaps.integrationCommit, "960762fb1a909c3acc1384c2b4bdebc9242ea7d1");
  assert.equal(gaps.acceptancePassCount, 0);
  const ids = gaps.gaps.map(row => row.id);
  for (const required of [
    "ssh-management-endpoints-missing",
    "remote-helper-and-artifact-source-missing",
    "process-and-egress-probes-unverified",
    "nonlocal-build-resource-unconfirmed",
    "typescript-node-types-and-typecheck-unverified",
    "macos-signing-notarization-missing",
    "windows-authenticode-missing",
    "ios-signing-provisioning-missing",
    "isolated-device-authorization-missing",
  ]) {
    assert.equal(ids.includes(required), true, required);
  }
  assert.equal(gaps.gaps.every(row => row.status === "blocked" || row.status === "unverified"), true);
  assert.equal(JSON.stringify(gaps).includes('"通过"'), false);
});

test("CLI checklist 输出 187 项准备口径；precheck 缺输入失败关闭且不触网", () => {
  const script = fileURLToPath(new URL("../scripts/prism-seven-cloud-deploy-prep.mjs", import.meta.url));
  const checklist = spawnSync(process.execPath, ["--experimental-strip-types", script, "--action", "checklist"], {encoding: "utf8"});
  assert.equal(checklist.status, 0, checklist.stderr + checklist.stdout);
  const payload = JSON.parse(checklist.stdout);
  assert.equal(payload.acceptance187.totalItems, 187);
  assert.equal(payload.acceptance187.passCount, 0);

  const missing = spawnSync(process.execPath, ["--experimental-strip-types", script, "--action", "precheck"], {encoding: "utf8"});
  assert.notEqual(missing.status, 0);
  const missingPayload = JSON.parse(missing.stdout);
  assert.equal(missingPayload.offlineOnly, true);
  assert.equal(missingPayload.deploymentClaimed, false);
  assert.match(missingPayload.reasons.join("；"), /inventory|清单|executor|授权|缺/);
});

test("CLI precheck 对合法八机清单和执行权快照给出离线门通过，但不宣称部署", () => {
  const script = fileURLToPath(new URL("../scripts/prism-seven-cloud-deploy-prep.mjs", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "r76-deploy-prep-"));
  const inventoryPath = join(dir, "inventory.json");
  writeFileSync(inventoryPath, JSON.stringify(fleetInventory()));
  const authorityPath = join(dir, "authority.json");
  const leaseUntilMs = Date.now() + 60_000;
  writeFileSync(authorityPath, JSON.stringify({
    takeovers: [{
      storeId: "store-a", platform: "platform-a", capability: "read", key: "store-a|platform-a|read",
      executor: "02", primaryExecutor: "02", generation: 1, leaseUntilMs, status: "active", updatedAtMs: Date.now(),
    }],
    executors: FLEET_NODE_IDS.map(id => ({id, version: "fleet-prep-1"})),
  }));
  const sshPath = join(dir, "ssh.json");
  writeFileSync(sshPath, JSON.stringify(sshConfig()));
  const run = spawnSync(process.execPath, ["--experimental-strip-types", script, "--action", "precheck", "--inventory", inventoryPath, "--executor-authority", authorityPath, "--ssh-config", sshPath, "--now", String(now)], {encoding: "utf8"});
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const payload = JSON.parse(run.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.offlineOnly, true);
  assert.equal(payload.deploymentClaimed, false);
  assert.equal(payload.serverAvailability, "unverified");
  assert.equal(payload.fleet.destinationCoverage.probes, 16);
  assert.equal(payload.executorAuthority.ok, true);
  assert.equal(payload.sshConfig.ok, true);
});
