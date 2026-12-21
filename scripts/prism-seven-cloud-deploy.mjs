#!/usr/bin/env node
// Seven-cloud operator adapter. Default dry-run. Apply requires operator approval.
// Live mode uses the management-channel adapter and never falls back to direct.
import {readFileSync} from "node:fs";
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

async function resolveTransport() {
  if (live && !dryRun) {
    return adapter.createLiveTransport({approval, config: validated.config, now});
  }
  if (live && action === "health") {
    return adapter.createLiveTransport({approval, config: validated.config, now});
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
    print({ok: true, probes, syntheticHealth: false});
    process.exit(0);
  } catch (error) {
    print({ok: false, reasons: [error instanceof Error ? error.message : String(error)], syntheticHealth: false});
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
  });
  print(result);
  process.exit(result.ok ? 0 : 1);
}

if (action === "rollback") {
  print({ok: dryRun, reasons: dryRun ? ["dry-run：未改任何主机状态"] : ["回滚需要备份清单 --backups"]});
  process.exit(dryRun ? 0 : 1);
}

console.error("未知动作，可用: precheck | deploy | health | rollback | tables");
process.exit(2);
