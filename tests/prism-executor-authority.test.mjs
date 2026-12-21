import test from "node:test";
import assert from "node:assert/strict";
import {
  CLOUD_EXECUTORS,
  EXECUTOR_FLEET,
  STORE_MACHINE_EXECUTOR,
  assessExecutorAuthority,
  evaluateExecutorWrite,
  evaluateExecutorWriteClaims,
  normalizeAuthorityRows,
  normalizeExecutorId,
} from "../scripts/prism-executor-authority.mjs";

const NOW = Date.parse("2026-12-21T15:00:00Z");
const MIN = 60_000;
const K1 = {storeId: "store-fiction-a", platform: "douyin-fiction", capability: "collection"};
const K2 = {storeId: "store-fiction-a", platform: "meituan-fiction", capability: "collection"};
const keyOf = (k) => `${k.storeId}|${k.platform}|${k.capability}`;

function row(over = {}) {
  const base = {
    ...K1,
    key: keyOf(K1),
    loginGroup: "lg-fiction-a",
    executor: "02",
    primaryExecutor: "02",
    generation: 1,
    leaseUntilMs: NOW + 10 * MIN,
    status: "active",
    inFlightTask: "",
    submissionUnknown: false,
    updatedAtMs: NOW - 1000,
  };
  const merged = {...base, ...over};
  if (!over.key) {
    merged.key = keyOf({storeId: merged.storeId, platform: merged.platform, capability: merged.capability});
  }
  return merged;
}

function snakeRow(over = {}) {
  const r = row(over);
  return {
    key: r.key,
    store_id: r.storeId,
    platform: r.platform,
    capability: r.capability,
    login_group: r.loginGroup,
    executor: r.executor,
    primary_executor: r.primaryExecutor,
    generation: r.generation,
    lease_until_ms: r.leaseUntilMs,
    status: r.status,
    in_flight_task: r.inFlightTask,
    submission_unknown: r.submissionUnknown,
    updated_at_ms: r.updatedAtMs,
  };
}

test("执行端识别覆盖七云01/02/03/04/05/10/11和五店机，常见别名归一", () => {
  assert.deepEqual([...CLOUD_EXECUTORS], ["01", "02", "03", "04", "05", "10", "11"]);
  assert.equal(EXECUTOR_FLEET.length, 8);
  assert.equal(STORE_MACHINE_EXECUTOR, "windows");
  for (const id of CLOUD_EXECUTORS) assert.equal(normalizeExecutorId(id), id);
  assert.equal(normalizeExecutorId("cloud-03"), "03");
  assert.equal(normalizeExecutorId("云 04"), "04");
  assert.equal(normalizeExecutorId("五店机"), "windows");
  assert.equal(normalizeExecutorId("store-machine"), "windows");
  assert.equal(normalizeExecutorId("06"), null);
  assert.equal(normalizeExecutorId(""), null);
});

test("正向：故障切换后云03是唯一有效持有者，本端最新代次可写", () => {
  const input = {takeovers: [row({executor: "03", primaryExecutor: "02", generation: 2, updatedAtMs: NOW - 500})]};
  const assessed = assessExecutorAuthority(input, {now: NOW});
  assert.equal(assessed.ok, true, JSON.stringify(assessed.errors));
  assert.equal(assessed.keys[keyOf(K1)].currentExecutor, "03");
  assert.equal(assessed.keys[keyOf(K1)].writable, true);

  const granted = evaluateExecutorWrite(input, {...K1, loginGroup: "lg-fiction-a", executor: "cloud-03", generation: 2, atMs: NOW}, {now: NOW});
  assert.equal(granted.status, "granted", JSON.stringify(granted));
});

test("反向：旧端复活、旧代次、过期租约、交还在途和未核销在途都禁止写", () => {
  const live = {takeovers: [row({executor: "03", primaryExecutor: "02", generation: 2})]};
  const claim = {...K1, loginGroup: "lg-fiction-a", executor: "02", generation: 1, atMs: NOW};
  assert.equal(evaluateExecutorWrite(live, claim, {now: NOW}).reason, "generation_stale");
  assert.equal(evaluateExecutorWrite(live, {...claim, generation: 2}, {now: NOW}).reason, "executor_mismatch");
  assert.equal(evaluateExecutorWrite(live, {...claim, executor: "03", generation: 2, atMs: NOW + 11 * MIN}, {now: NOW}).reason, "lease_expired");

  const handover = {takeovers: [row({executor: "03", primaryExecutor: "02", generation: 2, status: "handover"})]};
  assert.equal(evaluateExecutorWrite(handover, {...claim, executor: "03", generation: 2}, {now: NOW}).reason, "handover_in_progress");
  assert.equal(evaluateExecutorWrite(handover, {...claim, executor: "02", generation: 2}, {now: NOW}).reason, "executor_mismatch");

  const unresolved = {takeovers: [row({executor: "03", primaryExecutor: "02", generation: 2, inFlightTask: "task-fiction"})]};
  assert.equal(evaluateExecutorWrite(unresolved, {...claim, executor: "03", generation: 2}, {now: NOW}).reason, "in_flight_unresolved");
});

test("部署预检：同键最新代次双持、旧代次仍 active、五店机重叠、共享登录备用重叠均失败", () => {
  const dual = assessExecutorAuthority({takeovers: [
    row({executor: "03", primaryExecutor: "02", generation: 2, updatedAtMs: NOW - 900}),
    row({executor: "04", primaryExecutor: "02", generation: 2, updatedAtMs: NOW - 800, leaseUntilMs: NOW + 9 * MIN}),
  ]}, {now: NOW});
  assert.equal(dual.ok, false);
  assert.ok(dual.errors.some((e) => e.code === "dual-authority-conflict"));

  const stale = assessExecutorAuthority({takeovers: [
    row({executor: "02", primaryExecutor: "02", generation: 1, leaseUntilMs: NOW + 30 * MIN, updatedAtMs: NOW - 700}),
    row({executor: "03", primaryExecutor: "02", generation: 2, updatedAtMs: NOW - 600}),
  ]}, {now: NOW});
  assert.equal(stale.ok, false);
  assert.ok(stale.errors.some((e) => e.code === "stale-generation-active"));

  const windowsOverlap = assessExecutorAuthority({takeovers: [
    row({executor: "windows", primaryExecutor: "02", generation: 2}),
    row({...K2, executor: "windows", primaryExecutor: "02", generation: 2}),
  ]}, {now: NOW});
  assert.equal(windowsOverlap.ok, false);
  assert.ok(windowsOverlap.errors.some((e) => e.code === "store-machine-conflict"));

  const sharedLogin = assessExecutorAuthority({takeovers: [
    row({executor: "05", primaryExecutor: "02", generation: 2}),
    row({...K2, executor: "10", primaryExecutor: "02", generation: 2}),
  ]}, {now: NOW});
  assert.equal(sharedLogin.ok, false);
  assert.ok(sharedLogin.errors.some((e) => e.code === "shared-login-standby-conflict"));
});

test("部署预检：过期 active、交还在途、缺快照不得放行；快照重复同事实不误判双持", () => {
  const expired = assessExecutorAuthority({takeovers: [row({executor: "03", generation: 2, leaseUntilMs: NOW - 1})]}, {now: NOW});
  assert.equal(expired.ok, false);
  assert.ok(expired.errors.some((e) => e.code === "lease-expired-active"));

  const handover = assessExecutorAuthority({takeovers: [row({executor: "03", generation: 2, status: "handover"})]}, {now: NOW});
  assert.equal(handover.ok, false);
  assert.ok(handover.errors.some((e) => e.code === "handover-in-progress"));

  const empty = assessExecutorAuthority({takeovers: []}, {now: NOW});
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.some((e) => e.code === "authority-rows-missing"));

  const duplicated = assessExecutorAuthority({snapshots: [
    {endpoint: "02", atMs: NOW - 1000, takeovers: [row({executor: "03", generation: 2})]},
    {endpoint: "03", atMs: NOW - 900, takeovers: [row({executor: "03", generation: 2})]},
  ]}, {now: NOW});
  assert.equal(duplicated.ok, true, JSON.stringify(duplicated.errors));
});

test("snake_case 快照与 camelCase 等价归一；批量写入声明逐条裁决", () => {
  const input = {takeovers: [snakeRow({executor: "cloud-05", primary_executor: "02", generation: 3})]};
  const assessed = assessExecutorAuthority(input, {now: NOW});
  assert.equal(assessed.ok, true, JSON.stringify(assessed.errors));
  assert.equal(assessed.keys[keyOf(K1)].currentExecutor, "05");

  const results = evaluateExecutorWriteClaims(input, [
    {...K1, loginGroup: "lg-fiction-a", executor: "05", generation: 3},
    {...K1, loginGroup: "lg-fiction-a", executor: "02", generation: 2},
  ], {now: NOW});
  assert.equal(results[0].status, "granted");
  assert.equal(results[1].reason, "generation_stale");
});


test("部署预检：接管后缺回切端绑定不得被默默当成自持，初始代次可推断自持", () => {
  const missingPrimary = row({executor: "03", generation: 2});
  delete missingPrimary.primaryExecutor;
  const denied = assessExecutorAuthority({takeovers: [missingPrimary]}, {now: NOW});
  assert.equal(denied.ok, false);
  assert.ok(denied.errors.some((e) => e.code === "primary-executor-unknown"));

  const initial = row({executor: "05", generation: 1});
  delete initial.primaryExecutor;
  const inferred = normalizeAuthorityRows({takeovers: [initial]}).rows[0];
  assert.equal(inferred.primaryExecutor, "05");

  const legacyWindows = row({executor: "windows", generation: 2});
  delete legacyWindows.primaryExecutor;
  const legacy = normalizeAuthorityRows({takeovers: [legacyWindows]}).rows[0];
  assert.equal(legacy.primaryExecutor, "02");
});

test("执行端清单：requireFleet 全量同版本通过；缺机、重复、版本不一致阻断", () => {
  const authority = [row({executor: "03", generation: 2})];
  const executors = EXECUTOR_FLEET.map((id) => ({id, version: "1.0.0-fiction"}));
  const pass = assessExecutorAuthority({takeovers: authority, executors}, {now: NOW, requireFleet: true});
  assert.equal(pass.ok, true, JSON.stringify(pass.errors));

  const missing = assessExecutorAuthority({takeovers: authority, executors: executors.slice(1)}, {now: NOW, requireFleet: true});
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((e) => e.code === "endpoint-missing"));

  const duplicate = assessExecutorAuthority({takeovers: authority, executors: [...executors, {id: "cloud-01", version: "1.0.0-fiction"}]}, {now: NOW, requireFleet: true});
  assert.equal(duplicate.ok, false);
  assert.ok(duplicate.errors.some((e) => e.code === "endpoint-duplicate"));

  const mismatch = assessExecutorAuthority({takeovers: authority, executors: executors.map((e) => ({...e, version: e.id === "11" ? "1.0.1-fiction" : e.version}))}, {now: NOW, requireFleet: true});
  assert.equal(mismatch.ok, false);
  assert.ok(mismatch.errors.some((e) => e.code === "executor-version-mismatch"));
});

test("CLI: 正例 exit 0 且写入授权 granted；旧代次 exit 1 且 generation_stale", async () => {
  const {mkdtempSync, writeFileSync} = await import("node:fs");
  const {tmpdir} = await import("node:os");
  const {join} = await import("node:path");
  const {fileURLToPath} = await import("node:url");
  const {spawnSync} = await import("node:child_process");
  const dir = mkdtempSync(join(tmpdir(), "executor-precheck-"));
  const authorityPath = join(dir, "authority.json");
  const claimsPath = join(dir, "claims.json");
  const staleClaimsPath = join(dir, "claims-stale.json");
  const authority = {takeovers: [row({executor: "03", primaryExecutor: "02", generation: 2})]};
  writeFileSync(authorityPath, JSON.stringify(authority));
  const baseClaim = {...K1, loginGroup: "lg-fiction-a", generation: 2, atMs: NOW};
  writeFileSync(claimsPath, JSON.stringify([{id: "write-current", ...baseClaim, executor: "03"}]));
  writeFileSync(staleClaimsPath, JSON.stringify([{id: "write-old", ...baseClaim, executor: "02", generation: 1}]));
  const cli = fileURLToPath(new URL("../scripts/prism-executor-precheck.mjs", import.meta.url));
  const pass = spawnSync(process.execPath, [cli, "--input", authorityPath, "--claim", claimsPath, "--now", String(NOW), "--json"], {encoding: "utf8"});
  assert.equal(pass.status, 0, pass.stderr + pass.stdout);
  assert.equal(JSON.parse(pass.stdout).writeClaims[0].status, "granted");
  const stale = spawnSync(process.execPath, [cli, "--input", authorityPath, "--claim", staleClaimsPath, "--now", String(NOW), "--json"], {encoding: "utf8"});
  assert.equal(stale.status, 1, stale.stderr + stale.stdout);
  const staleOut = JSON.parse(stale.stdout);
  assert.equal(staleOut.writeClaims[0].reason, "generation_stale");
});
