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
import {
  createLiveTransport,
  createOfflineTransport,
  defaultNonsecretConfig,
  runApprovedDeploy,
  validateNonsecretConfig,
} from "../src/prism-seven-cloud-adapter.ts";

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

test("七云清单固定为 01/02/03/04/05/10/11，占位配置可通过旧预检但不能部署", () => {
  assert.deepEqual([...SEVEN_CLOUD_IDS], ["01", "02", "03", "04", "05", "10", "11"]);
  const config = defaultPlaceholderConfig();
  assert.equal(validatePlaceholderConfig(config).ok, true);
  const pre = precheckDeploy(config, healthUp);
  assert.equal(pre.ok, true);
  assert.equal(validateNonsecretConfig(config).ok, false);
});

test("境外走 Vultr，境内走五店机，管理通道独立", () => {
  const config = defaultPlaceholderConfig();
  assert.equal(resolveBusinessExit("02", config, healthUp).exit, "five-store");
  assert.equal(resolveBusinessExit("10", config, healthUp).exit, "vultr");
  const management = resolveManagementChannel("02", config);
  assert.equal(management.ref, "ref:mgmt-channel");
});

test("出口异常不得静默直连，凭据或真实地址配置必须拒绝", () => {
  const config = defaultPlaceholderConfig();
  const down = resolveBusinessExit("10", config, {vultrUp: false, fiveStoreUp: true});
  assert.equal(down.ok, false);
  assert.equal(down.silentDirect, false);
  const secret = validatePlaceholderConfig({...config, vultrExitRef: "https://user:pass@example.invalid"});
  assert.equal(secret.ok, false);
});

test("旧内存编排仍保持 dry-run 默认与幂等回滚", () => {
  const config = defaultPlaceholderConfig();
  const state = emptyDeployState();
  const dry = applyDeploy({config, state, health: healthUp});
  assert.equal(dry.dryRun, true);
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
  assert.equal(validateNonsecretConfig(config).ok, true);
  const dry = await runApprovedDeploy({config, transport: createOfflineTransport(), dryRun: true, now});
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  const transport = createOfflineTransport();
  const applied = await runApprovedDeploy({config, transport, approval, dryRun: false, now});
  assert.equal(applied.ok, true, applied.reasons.join(";"));
  assert.deepEqual(applied.applied, ["01", "02", "03", "04", "05", "10", "11"]);
  assert.equal(applied.stages.length, 4);
  const version = await transport.probeVersion("10");
  const app = await transport.probeAppEgress("10");
  assert.equal(version.version, "pkg-e04-2");
  assert.equal(app.egress, "vultr");
  assert.equal(app.usedDirect, false);
});

test("命令行默认 dry-run；live 不再直接退出 2，未批准 apply 失败关闭", () => {
  const script = fileURLToPath(new URL("../scripts/prism-seven-cloud-deploy.mjs", import.meta.url));
  const dry = spawnSync(process.execPath, ["--experimental-strip-types", script, "--action", "deploy"], {encoding: "utf8"});
  assert.equal(dry.status, 0, dry.stderr);
  const payload = JSON.parse(dry.stdout);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.ok, true);
  const live = spawnSync(process.execPath, ["--experimental-strip-types", script, "--live", "--action", "deploy"], {encoding: "utf8"});
  assert.equal(live.status, 0, live.stderr + live.stdout);
  const livePayload = JSON.parse(live.stdout);
  assert.equal(livePayload.dryRun, true);
  assert.equal(livePayload.live, true);
  const liveApply = spawnSync(process.execPath, ["--experimental-strip-types", script, "--live", "--apply", "--action", "deploy"], {encoding: "utf8"});
  assert.notEqual(liveApply.status, 0);
  assert.notEqual(liveApply.status, 2);
  assert.match(liveApply.stdout + liveApply.stderr, /批准/);
});

test("live 传输必须注入管理通道执行器，缺省失败关闭", async () => {
  const config = defaultNonsecretConfig();
  const transport = createLiveTransport({approval, config, now});
  await assert.rejects(() => transport.probeVersion("01"), /禁止直连/);
});
