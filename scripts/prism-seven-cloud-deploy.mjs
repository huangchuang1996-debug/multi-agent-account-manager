#!/usr/bin/env node
// Seven-cloud operator adapter. Default dry-run. Apply requires operator approval.
// Live mode uses the approved management channel and never falls back to direct.
import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const action = valueOf("--action") ?? "precheck";
const apply = process.argv.includes("--apply");
const live = process.argv.includes("--live");
const offline = process.argv.includes("--offline") || !live;
const dryRun = !apply;
const now = Number(valueOf("--now") ?? Date.now());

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
  console.log(JSON.stringify({dryRun, live, offline, action, ...payload}, null, 2));
}

function persistBackup(path, manifest) {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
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
  });
  process.exit(validated.ok ? 0 : 1);
}

if (!validated.ok) {
  print({ok: false, reasons: validated.reasons});
  process.exit(1);
}

const approval = loadApproval();
const managementRoot = valueOf("--management-root");
const backupOut = valueOf("--backup-out") ?? (managementRoot ? resolve(managementRoot, "backups.json") : undefined);
const needsManagementIo = live
  ? (!dryRun || action === "health" || action === "rollback")
  : Boolean(managementRoot) && (!dryRun || action === "health" || (action === "rollback" && !dryRun));

async function resolveTransport() {
  if (needsManagementIo) {
    if (!approval) throw new Error("缺少操作员批准");
    if (!managementRoot) throw new Error("必须提供已批准管理通道 --management-root，禁止直连回落");
    const purpose = action === "rollback" ? "seven-cloud-rollback" : "seven-cloud-deploy";
    const executor = mgmt.createApprovedManagementExecutor({
      root: managementRoot,
      config: validated.config,
      approval,
      purpose,
      now,
    });
    return adapter.createLiveTransport({approval, config: validated.config, executor, now, purpose});
  }
  return adapter.createOfflineTransport();
}

let transport;
try {
  transport = await resolveTransport();
} catch (error) {
  print({ok: false, reasons: [error instanceof Error ? error.message : String(error)]});
  process.exit(1);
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
    const synthetic = !needsManagementIo;
    const report = adapter.evaluateHealthProbes(validated.config, probes, synthetic);
    print(report);
    process.exit(report.ok ? 0 : 1);
  } catch (error) {
    print({
      ok: false,
      synthetic: !needsManagementIo,
      label: !needsManagementIo ? "offline-synthetic" : "management-channel",
      reasons: [error instanceof Error ? error.message : String(error)],
    });
    process.exit(1);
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
  print({...result, backupOut: backupOut ?? null});
  process.exit(result.ok ? 0 : 1);
}

if (action === "rollback") {
  if (dryRun) {
    print({ok: true, reasons: ["dry-run：未改任何主机状态"]});
    process.exit(0);
  }
  const backupPath = valueOf("--backups");
  if (!backupPath) {
    print({ok: false, reasons: ["回滚需要备份清单 --backups"]});
    process.exit(1);
  }
  const manifest = adapter.validateBackupManifest(loadJson(backupPath));
  if (!manifest.ok) {
    print({ok: false, reasons: manifest.reasons});
    process.exit(1);
  }
  const result = await adapter.runApprovedRollback({
    config: validated.config,
    transport,
    backups: manifest.manifest.hosts,
    approval,
    dryRun: false,
    now,
  });
  print(result);
  process.exit(result.ok ? 0 : 1);
}

console.error("未知动作，可用: precheck | deploy | health | rollback | tables");
process.exit(2);
