import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {
  createLiveTransport,
  createOfflineTransport,
  defaultNonsecretConfig,
  runApprovedDeploy,
  validateNonsecretConfig,
  validateOperatorApproval,
} from "../src/prism-seven-cloud-adapter.ts";

const now = 1_766_300_000_000;
const approval = {
  approved: true,
  operator: "qa-operator",
  purpose: "seven-cloud-deploy",
  hosts: ["01", "02", "03", "04", "05", "10", "11"],
  issuedAt: now - 1_000,
  expiresAt: now + 60_000,
};

test("占位配置与合成健康开关不能部署", async () => {
  const placeholder = JSON.parse(readFileSync(fileURLToPath(new URL("../deploy/seven-cloud/config.placeholder.json", import.meta.url)), "utf8"));
  const rejected = validateNonsecretConfig(placeholder);
  assert.equal(rejected.ok, false);
  assert.match(rejected.reasons.join("；"), /占位配置不能部署/);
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
  const missing = await runApprovedDeploy({config, transport, dryRun: false, now});
  assert.equal(missing.ok, false);
  const expired = await runApprovedDeploy({
    config, transport, dryRun: false, now,
    approval: {...approval, expiresAt: now - 1},
  });
  assert.equal(expired.ok, false);
  const wrong = validateOperatorApproval({...approval, purpose: "seven-cloud-rollback"}, "seven-cloud-deploy", now);
  assert.equal(wrong.ok, false);
});

test("凭据、真实地址、直连回落配置必须拒绝", () => {
  const config = defaultNonsecretConfig();
  assert.equal(validateNonsecretConfig({...config, exits: {...config.exits, overseas: {kind: "vultr", name: "token-abc"}}}).ok, false);
  assert.equal(validateNonsecretConfig({...config, hosts: {...config.hosts, "01": {...config.hosts["01"], alias: "https://vm.example"}}}).ok, false);
  assert.equal(validateNonsecretConfig({...config, allowDirectFallback: true}).ok, false);
});

test("版本探针失败或应用走直连时必须回滚并复核", async () => {
  const config = defaultNonsecretConfig();
  const versionFail = createOfflineTransport({}, {failVersionHost: "02"});
  const versionResult = await runApprovedDeploy({config, transport: versionFail, approval, dryRun: false, now});
  assert.equal(versionResult.ok, false);
  assert.equal(versionResult.rollbackVerified, true);
  assert.ok(versionResult.rolledBack.includes("01"));
  assert.ok(versionResult.rolledBack.includes("02"));
  assert.equal((await versionFail.probeVersion("01")).version, "pkg-e04-0");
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
  assert.equal(result.rollbackVerified, true);
});

test("live 无批准不得创建传输", () => {
  assert.throws(() => createLiveTransport({config: defaultNonsecretConfig(), now}), /批准/);
});
