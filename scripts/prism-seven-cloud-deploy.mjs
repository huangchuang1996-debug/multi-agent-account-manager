#!/usr/bin/env node
// Seven-cloud operator adapter. Default dry-run. Live fails closed without a real management interface.
// File fixtures and --simulate are simulation-only and cannot pass live.
import {createHash} from "node:crypto";
import {mkdirSync, readFileSync, renameSync, writeFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const action = valueOf("--action") ?? "precheck";
const apply = process.argv.includes("--apply");
const live = process.argv.includes("--live");
const simulate = process.argv.includes("--simulate");
const offlineFlag = process.argv.includes("--offline");
const offline = offlineFlag || !live;
const dryRun = !apply;
const nowFlag = valueOf("--now");
const now = live ? Date.now() : Number(nowFlag ?? Date.now());

const adapter = await import(new URL("../src/prism-seven-cloud-adapter.ts", import.meta.url));
const deploy = await import(new URL("../src/prism-seven-cloud-deploy.ts", import.meta.url));
const mgmt = await import(new URL("../src/prism-seven-cloud-mgmt.ts", import.meta.url));

function valueOf(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function loadJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function loadConfig() {
  const configPath = valueOf("--config") ?? resolve(here, "../deploy/seven-cloud/config.nonsecret.json");
  return loadJson(configPath);
}

function loadApproval() {
  const approvalPath = valueOf("--approval");
  if (approvalPath) return loadJson(approvalPath);
  if (!process.argv.includes("--operator-approved")) return undefined;
  return {
    approved: true,
    operator: valueOf("--operator") ?? "cli-operator",
    purpose: action === "rollback" ? "seven-cloud-rollback" : "seven-cloud-deploy",
    hosts: ["01", "02", "03", "04", "05", "10", "11"],
    issuedAt: now - 1_000,
    expiresAt: now + 30 * 60_000,
  };
}

function print(payload) {
  console.log(JSON.stringify({
    dryRun,
    live,
    offline,
    simulate,
    action,
    deploymentClaimed: false,
    serverAvailability: live ? "unverified" : "not-applicable",
    ...payload,
  }, null, 2));
}

function persistBackup(path, manifest) {
  mkdirSync(dirname(path), {recursive: true});
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(manifest, null, 2) + "\n");
  renameSync(tmp, path);
  const readback = JSON.parse(readFileSync(path, "utf8"));
  const checked = adapter.validateBackupManifest(readback);
  if (!checked.ok) throw new Error(`备份回读失败: ${checked.reasons.join("；")}`);
  if (JSON.stringify(readback.hosts) !== JSON.stringify(manifest.hosts)) {
    throw new Error("备份回读与写入不一致");
  }
}

const config = loadConfig();
const validated = adapter.validateNonsecretConfig(config);

if (action === "tables") {
  print(deploy.verificationTables());
  process.exit(0);
}

if (action === "precheck") {
  print({
    ok: validated.ok,
    reasons: validated.reasons,
    placeholderRejected: adapter.isPlaceholderConfig(config),
    dryRunDefault: true,
    missingManagementDependency: mgmt.MISSING_MANAGEMENT_DEPENDENCY,
  });
  process.exit(validated.ok ? 0 : 1);
}

if (!validated.ok) {
  print({ok: false, reasons: validated.reasons});
  process.exit(1);
}

if (live && offlineFlag) {
  print({ok: false, reasons: ["禁止混合 --live 与 --offline"]});
  process.exit(1);
}
if (live && nowFlag !== undefined) {
  print({ok: false, reasons: ["live 禁止测试时钟 --now"]});
  process.exit(1);
}
if (live && process.argv.includes("--operator-approved") && !valueOf("--approval")) {
  print({ok: false, reasons: ["live 禁止合成批准，必须提供 --approval 批准文件"]});
  process.exit(1);
}

const approval = loadApproval();
const managementRoot = valueOf("--management-root");
const managementConfigPath = valueOf("--management-config");
const backupOut = valueOf("--backup-out");
const artifactPath = valueOf("--artifact");
const needsLiveIo = live && (!dryRun || action === "health" || action === "rollback");
const needsSimulateIo = simulate && (!dryRun || action === "health" || action === "rollback");

let simulationClient;

async function resolveTransport() {
  if (live && (managementRoot || simulate || isFixtureArg())) {
    throw new Error("live 模式拒绝文件夹具和模拟进程，仅允许真实管理配置；当前为 simulation-only 材料");
  }
  if (needsLiveIo) {
    if (!approval) throw new Error("缺少操作员批准");
    if (!valueOf("--approval")) throw new Error("live 禁止合成批准，必须提供 --approval 批准文件");
    if (!managementConfigPath) {
      throw new Error(`${mgmt.MISSING_MANAGEMENT_DEPENDENCY}。缺少真实管理配置，live 失败关闭，禁止直连回落`);
    }
    if (!dryRun && action === "deploy" && !backupOut) {
      throw new Error("live apply 必须提供 --backup-out 以持久化备份");
    }
    const liveConfig = loadJson(managementConfigPath);
    const executor = mgmt.createLiveManagementClient({
      liveConfig,
      approval,
      purpose: action === "rollback" ? "seven-cloud-rollback" : "seven-cloud-deploy",
      now,
      transport: mgmt.createHttpsManagementTransport(),
    });
    return adapter.createLiveTransport({
      approval,
      config: validated.config,
      executor,
      now,
      purpose: action === "rollback" ? "seven-cloud-rollback" : "seven-cloud-deploy",
    });
  }
  if (needsSimulateIo) {
    if (!approval) throw new Error("缺少操作员批准");
    if (!artifactPath) throw new Error("simulation-only 需要 --artifact");
    const sha256 = createHash("sha256").update(readFileSync(artifactPath)).digest("hex");
    simulationClient = mgmt.createSimulationManagementClient({
      agentScript: resolve(here, "prism-seven-cloud-sim-agent.mjs"),
      artifact: {path: artifactPath, sha256},
      config: validated.config,
      approval,
      purpose: action === "rollback" ? "seven-cloud-rollback" : "seven-cloud-deploy",
      now,
    });
    return {
      kind: "offline",
      backup: hostId => simulationClient.backup(hostId),
      apply: (hostId, version, appId) => simulationClient.apply(hostId, version, appId),
      probeVersion: hostId => simulationClient.probeVersion(hostId),
      probeAppEgress: hostId => simulationClient.probeAppEgress(hostId),
      restore: snapshot => simulationClient.restore(snapshot),
    };
  }
  return adapter.createOfflineTransport();
}

function isFixtureArg() {
  return Boolean(managementRoot) || Boolean(valueOf("--hosts-json"));
}

let transport;
try {
  transport = await resolveTransport();
} catch (error) {
  print({
    ok: false,
    simulationOnly: Boolean(simulate || managementRoot),
    label: live ? "live-fail-closed" : "simulation-only",
    reasons: [error instanceof Error ? error.message : String(error)],
  });
  process.exit(1);
}

function finish(code) {
  simulationClient?.close();
  process.exit(code);
}

if (action === "health") {
  try {
    const probes = [];
    for (const hostId of deploy.SEVEN_CLOUD_IDS) {
      probes.push({
        hostId,
        version: await transport.probeVersion(hostId),
        app: await transport.probeAppEgress(hostId),
      });
    }
    const synthetic = !needsLiveIo;
    const report = adapter.evaluateHealthProbes(validated.config, probes, synthetic);
    print({
      ...report,
      simulationOnly: !needsLiveIo,
      label: needsLiveIo ? "management-channel-unverified" : (simulate ? "simulation-only" : "offline-synthetic"),
    });
    finish(report.ok ? 0 : 1);
  } catch (error) {
    print({
      ok: false,
      synthetic: true,
      simulationOnly: !needsLiveIo,
      label: needsLiveIo ? "management-channel-unverified" : (simulate ? "simulation-only" : "offline-synthetic"),
      reasons: [error instanceof Error ? error.message : String(error)],
    });
    finish(1);
  }
}

if (action === "deploy") {
  const result = await adapter.runApprovedDeploy({
    config: validated.config,
    transport,
    approval,
    dryRun,
    now,
    persistBackup: !dryRun && backupOut ? manifest => persistBackup(backupOut, manifest) : undefined,
  });
  print({
    ...result,
    backupOut: backupOut ?? null,
    simulationOnly: !live || simulate,
    label: live ? (dryRun ? "live-dry-run" : "management-channel-unverified") : (simulate ? "simulation-only" : "offline-synthetic"),
  });
  finish(result.ok ? 0 : 1);
}

if (action === "rollback") {
  if (dryRun) {
    print({ok: true, reasons: ["dry-run：未改任何主机状态"]});
    finish(0);
  }
  const backupPath = valueOf("--backups");
  if (!backupPath) {
    print({ok: false, reasons: ["回滚需要备份清单 --backups"]});
    finish(1);
  }
  const manifest = adapter.validateBackupManifest(loadJson(backupPath));
  if (!manifest.ok) {
    print({ok: false, reasons: manifest.reasons});
    finish(1);
  }
  const result = await adapter.runApprovedRollback({
    config: validated.config,
    transport,
    backups: manifest.manifest.hosts,
    approval,
    dryRun: false,
    now,
  });
  print({
    ...result,
    simulationOnly: !live,
    label: live ? "management-channel-unverified" : (simulate ? "simulation-only" : "offline-synthetic"),
  });
  finish(result.ok ? 0 : 1);
}

console.error("未知动作，可用: precheck | deploy | health | rollback | tables");
finish(2);
