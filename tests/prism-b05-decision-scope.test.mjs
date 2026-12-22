// PRISM1221-B05 offline contract checks. These tests intentionally avoid builds:
// they verify the exact production wiring and the presence of positive/negative
// Rust unit tests, while reading either the working tree or a supplied Git object.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

function readSource(path) {
  if (process.env.PRISM_SOURCE_REPO && process.env.PRISM_SOURCE_COMMIT) {
    return execFileSync("git", [
      "-C", process.env.PRISM_SOURCE_REPO,
      "show", `${process.env.PRISM_SOURCE_COMMIT}:${path}`,
    ], { encoding: "utf8" });
  }
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const storage = readSource("src-tauri/src/storage.rs");
const cycle = readSource("src-tauri/src/session_manager/decision_cycle.rs");
const policy = readSource("src-tauri/src/approval_policy.rs");
const types = readSource("src/types.ts");
const ui = readSource("src/prism-cycle.ts");
const sync = readSource("src-tauri/src/team_sync.rs");

test("正例：同类只读免审绑定目标、动作、到期并接入派单链", () => {
  assert.match(storage, /struct DecisionScopeBinding[\s\S]*target[\s\S]*actions[\s\S]*expires_at_ms[\s\S]*revoked_at_ms/);
  assert.match(types, /interface DecisionScopeBinding[\s\S]*expiresAtMs[\s\S]*revokedAtMs/);
  for (const pattern of [
    /fn read_only_actions/,
    /fn active_scope/,
    /fn automatic_scope_valid/,
    /next\.created_at_ms > scope\.created_at_ms/,
    /scope\.expires_at_ms/,
    /GRANT_SCOPE_TTL_HOURS: u64 = 24 \* 7/,
    /automatic_scope_valid\(locked, r, now\)/,
    /automatic_scope_valid\(l, r, now_ms\(\)\)/,
    /c\.evidence == Evidence::OperatorChecked/,
  ]) assert.match(cycle, pattern);
  assert.match(cycle, /动作「只读」/);
  assert.match(cycle, /decision_scope: grant_scope/);
  assert.match(cycle, /grant_rule_id/);
});

test("反例：撤销、到期、改店和非只读动作均不能继承免审", () => {
  for (const pattern of [
    /revoked_at_ms == 0/,
    /now < scope\.expires_at_ms/,
    /scope\.revoke_reason = "主理人撤销剩余只读免审"\.into\(\)/,
    /scope\.target != value/,
    /改店、上传、发布、费用或身份验证必须停下/,
    /!read_only_actions\(&scope\.actions\)/,
  ]) assert.match(cycle, pattern);
  assert.match(cycle, /b05_scope_binding_expiry_revocation_and_read_actions/);
  assert.match(cycle, /b05_automatic_receipt_rejects_changed_store/);
  assert.match(cycle, /pre-upgrade grant has no target\/action\/expiry binding and must fail closed/);
});

test("正反例：同范围读取可单次放行，上传、费用、发布和身份验证停下", () => {
  assert.match(policy, /"上传", "费用", "收费", "资费", "验证码", "身份核验"/);
  assert.match(policy, /"upload", "attach", "attachment"/);
  assert.match(policy, /select_store/);
  assert.match(policy, /切换门店/);
  assert.match(policy, /b05_store_upload_fees_publish_and_identity_need_owner/);
  assert.match(policy, /b05-read", "read_page", "读取门店页面/);
  assert.match(policy, /ApprovalVerdict::AutoAllowOnce/);
});

test("多端合并同范围撤销优先，目标、动作或到期被改动即失败关闭", () => {
  assert.match(sync, /fn merge_decision_record/);
  assert.match(sync, /decision_cycle_stamp/);
  assert.match(sync, /范围副本不一致，已停止继承/);
  assert.match(sync, /other\.revoked_at_ms < winner_revoked_at_ms/);
  assert.match(sync, /scope metadata must not be erased by a replica/);
  assert.match(sync, /Overlapping replicas are not intersected or widened; they fail closed/);
  assert.match(sync, /b05_decision_scope_merge_keeps_revocation_and_rejects_scope_conflict/);
});

test("界面回显范围、到期和撤销状态，不以旧 grantMs 当作有效授权", () => {
  assert.match(ui, /拍板范围：/);
  assert.match(ui, /scopeActive\(c\)\?action\("revoke","撤销只读免审"\)/);
  assert.match(ui, /旧版免审缺少目标、动作、到期和撤销绑定，已按无权限处理/);
  assert.match(ui, /改店、上传、发布、费用或身份验证必须停下/);
});
