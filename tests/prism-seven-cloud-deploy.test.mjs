import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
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

const healthUp = {vultrUp: true, fiveStoreUp: true};

test("七云清单固定为 01/02/03/04/05/10/11，占位配置可通过预检", () => {
  assert.deepEqual([...SEVEN_CLOUD_IDS], ["01", "02", "03", "04", "05", "10", "11"]);
  const config = defaultPlaceholderConfig();
  assert.equal(validatePlaceholderConfig(config).ok, true);
  const pre = precheckDeploy(config, healthUp);
  assert.equal(pre.ok, true);
  assert.equal(pre.dryRunDefault, true);
});

test("境外走 Vultr，境内走五店机，管理通道独立", () => {
  const config = defaultPlaceholderConfig();
  assert.equal(resolveBusinessExit("02", config, healthUp).exit, "five-store");
  assert.equal(resolveBusinessExit("10", config, healthUp).exit, "vultr");
  assert.equal(resolveBusinessExit("11", config, healthUp).ref, "ref:vultr-exit");
  const management = resolveManagementChannel("02", config);
  assert.equal(management.channel, "management");
  assert.equal(management.ref, "ref:mgmt-channel");
  assert.notEqual(management.ref, resolveBusinessExit("02", config, healthUp).ref);
});

test("出口异常不得静默直连，凭据或真实地址配置必须拒绝", () => {
  const config = defaultPlaceholderConfig();
  const down = resolveBusinessExit("10", config, {vultrUp: false, fiveStoreUp: true});
  assert.equal(down.ok, false);
  assert.equal(down.silentDirect, false);
  assert.match(down.reason, /禁止静默直连/);
  const domesticDown = precheckDeploy(config, {vultrUp: true, fiveStoreUp: false});
  assert.equal(domesticDown.ok, false);
  const secret = validatePlaceholderConfig({...config, vultrExitRef: "https://user:pass@example.invalid"});
  assert.equal(secret.ok, false);
  const fallback = validatePlaceholderConfig({...config, allowDirectFallback: true});
  assert.equal(fallback.ok, false);
});

test("部署默认 dry-run，离线 apply 幂等，分批健康检查后可回滚", () => {
  const config = defaultPlaceholderConfig();
  const state = emptyDeployState();
  const dry = applyDeploy({config, state, health: healthUp});
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.state.hosts["01"].version, "pkg-e04-0");
  const first = applyDeploy({config, state, health: healthUp, dryRun: false, now: 10});
  assert.equal(first.ok, true);
  assert.equal(first.state.hosts["01"].version, "pkg-e04-1");
  assert.equal(first.state.hosts["11"].previousVersion, "pkg-e04-0");
  const second = applyDeploy({config, state: first.state, health: healthUp, dryRun: false, now: 11});
  assert.equal(second.plan.every(step => step.action === "skip"), true);
  assert.equal(second.state.hosts["05"].generation, first.state.hosts["05"].generation);
  const health = batchHealthCheck(first.state, 2);
  assert.equal(health.ok, true);
  assert.equal(health.batches.length, 4);
  assert.deepEqual(health.batches[0].hosts.map(host => host.id), ["01", "02"]);
  const rolled = rollbackDeploy({state: first.state, dryRun: false, now: 12});
  assert.equal(rolled.ok, true);
  assert.equal(rolled.state.hosts["03"].version, "pkg-e04-0");
});

test("验证表覆盖逐机出口、五桌面、重启恢复与同步", () => {
  const tables = verificationTables();
  assert.equal(tables.exits.length, 7);
  assert.equal(tables.desktops.length, 5);
  assert.equal(tables.restart.length, 5);
  assert.equal(tables.sync.length, 4);
  assert.equal(tables.exits.find(row => row.hostId === "10").businessExit, "vultr");
  assert.equal(tables.exits.find(row => row.hostId === "01").businessExit, "five-store");
});

test("命令行默认 dry-run，拒绝 --live", () => {
  const script = fileURLToPath(new URL("../scripts/prism-seven-cloud-deploy.mjs", import.meta.url));
  const dry = spawnSync(process.execPath, ["--experimental-strip-types", script, "--action", "deploy"], {encoding: "utf8"});
  assert.equal(dry.status, 0, dry.stderr);
  const payload = JSON.parse(dry.stdout);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.state.hosts["01"].version, "pkg-e04-0");
  const live = spawnSync(process.execPath, ["--experimental-strip-types", script, "--live"], {encoding: "utf8"});
  assert.equal(live.status, 2);
  assert.match(live.stderr, /拒绝真实网络操作/);
});
