// C03 静态契约守卫：夜班约束禁止构建 Rust，本测试不声称编译或实机验收。
// 它直接读取本提交内的生产源，锁定 ops_report 持久化字段映射和 failover
// 去硬编码边界，防止后续改动把 primary/standby 角色丢掉或重新写死 windows。
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const readRepo = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const report = readRepo("src-tauri/src/session_manager/ops_report.rs");
const schedule = readRepo("src-tauri/src/session_manager/ops_schedule.rs");
const orchestrator = readRepo("src/prism-h49-orchestrator.ts");
const cloudRunner = readRepo("src/prism-cloud-runner.ts");
const cloudIngest = readRepo("src/prism-cloud-ingest.ts");

const count = (text, re) => (text.match(re) ?? []).length;

test("ops_report 持久化并双向映射 primary/standby 执行端角色", () => {
  assert.match(report, /primary_executor:\s*String,/);
  assert.match(report, /standby_executor:\s*String,/);
  assert.match(report, /#\[serde\(default\)\]\s*\n\s*primary_executor/);
  assert.match(report, /#\[serde\(default\)\]\s*\n\s*standby_executor/);
  assert.equal(count(report, /primary_executor:\s*record\.primary_executor\.clone\(\)/g), 2, "to_sched + single-record clone mappings");
  assert.equal(count(report, /standby_executor:\s*record\.standby_executor\.clone\(\)/g), 2, "to_sched + single-record clone mappings");
  assert.match(report, /primary_executor:\s*record\.primary_executor,/);
  assert.match(report, /standby_executor:\s*record\.standby_executor,/);
  assert.match(report, /primary_executor:\s*fresh\.primary_executor,/);
  assert.match(report, /standby_executor:\s*fresh\.standby_executor,/);
  assert.match(report, /"primaryExecutor":\s*record\.primary_executor/);
  assert.match(report, /"standbyExecutor":\s*record\.standby_executor/);
});

test("failover/handback 生产路径不再用 windows 或 02 做持权身份硬编码", () => {
  for (const [name, text] of [["ops_report", report], ["ops_schedule", schedule]]) {
    assert.equal(count(text, /record\.executor\s*==\s*(?:sched::)?EXECUTOR_STANDBY/g), 0, `${name} must not hardcode windows holder`);
    assert.equal(count(text, /record\.executor\s*!=\s*(?:sched::)?EXECUTOR_STANDBY/g), 0, `${name} must not hardcode windows non-holder`);
    assert.equal(count(text, /record\.executor\s*==\s*EXECUTOR_PRIMARY/g), 0, `${name} must not hardcode 02 holder`);
    assert.equal(count(text, /record\.executor\s*!=\s*EXECUTOR_PRIMARY/g), 0, `${name} must not hardcode 02 non-holder`);
  }
  assert.ok(count(report, /sched::standby_holds_authority/g) >= 5, "ops_report state machine uses role relation");
  assert.match(schedule, /canonical_executor_id\(nominated\)/);
  assert.match(schedule, /matching\.next\(\)\.is_some\(\)[\s\S]*?dual_authority_conflict/, "authority_query itself rejects duplicate same-key rows");
  assert.equal(count(schedule, /let target = return_executor\(record\)\.to_string\(\);/g), 2, "reclaim + complete handover return to the persisted return executor");
  assert.match(schedule, /pub const EXECUTOR_FLEET: \[&str; 8\] = \["01", "02", "03", "04", "05", "10", "11", EXECUTOR_STANDBY\]/);
});

test("执行端写边界静态契约：runner、outbox、receipt 前都重核 prism_ops_authority", () => {
  assert.match(orchestrator, /prism_ops_authority/);
  assert.match(orchestrator, /boundary: "execution"/);
  assert.match(orchestrator, /boundary: "outbox_enqueue"/);
  assert.match(orchestrator, /boundary: "receipt_seal"/);
  assert.ok(count(orchestrator, /await checkAuthority\(\)/g) >= 4, "initial + three write-boundary checks");

  assert.match(cloudRunner, /authorityEnd\("start"\)/, "cloud runner checks before even observing/acting");
  assert.match(cloudRunner, /authorityEnd\("lease_acquire"\)/, "cloud runner checks before acquiring the environment lease");
  assert.match(cloudRunner, /authorityEnd\("action"\)[\s\S]*?await driver\.act/, "every UI write action is fenced");
  assert.match(cloudRunner, /authorityEnd\("verified_output"\)/, "verified rows are fenced before output");
  assert.match(cloudRunner, /assignedExecutor !== localExecutor/, "cloud runner binds assignment to the local endpoint identity");
  assert.match(cloudIngest, /authority: CloudExecutorAuthority/, "cloud ingest requires authority injection");
  assert.match(cloudIngest, /clock, authority,/, "cloud ingest passes the same checker into the runner");
});
