#!/usr/bin/env node
// Offline seven-cloud orchestrator. Default dry-run. Never opens the network or reads credentials.
const live = process.argv.includes("--live") || process.argv.includes("--apply-live");
if (live) {
  console.error("拒绝真实网络操作：本脚本只允许离线 dry-run 或 --offline 内存演练。");
  process.exit(2);
}

const action = valueOf("--action") ?? "precheck";
const apply = process.argv.includes("--offline-apply");
const dryRun = !apply;
const mod = await import(new URL("../src/prism-seven-cloud-deploy.ts", import.meta.url));

const config = mod.defaultPlaceholderConfig();
let state = mod.emptyDeployState();
const health = {
  vultrUp: !process.argv.includes("--vultr-down"),
  fiveStoreUp: !process.argv.includes("--five-store-down"),
};

function valueOf(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function print(payload) {
  console.log(JSON.stringify({dryRun, action, ...payload}, null, 2));
}

if (action === "precheck") {
  print(mod.precheckDeploy(config, health));
} else if (action === "deploy") {
  print(mod.applyDeploy({config, state, health, dryRun}));
} else if (action === "health") {
  print(mod.batchHealthCheck(state));
} else if (action === "rollback") {
  const deployed = mod.applyDeploy({config, state, health, dryRun: false, now: 1});
  state = deployed.state;
  print(mod.rollbackDeploy({state, dryRun, now: 2}));
} else if (action === "tables") {
  print(mod.verificationTables(config));
} else {
  console.error("未知动作，可用: precheck | deploy | health | rollback | tables");
  process.exit(2);
}
