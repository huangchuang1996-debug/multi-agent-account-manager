import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read=path=>globalThis.__prismReadSource?globalThis.__prismReadSource(path):readFileSync(path,"utf8");
const block=(src,name)=>{
  const start=src.indexOf(name);
  assert.notEqual(start,-1,"缺函数块: "+name);
  const next=src.indexOf("\n    pub",start+name.length);
  return src.slice(start,next===-1?src.length:next);
};

test("审批链本地变更必须标记 store dirty,触发自建实时 3+2 秒内快照推送",()=>{
  const approval=read("src-tauri/src/session_manager/approval.rs");
  const modrs=read("src-tauri/src/session_manager/mod.rs");
  const cloud=read("src-tauri/src/session_manager/cloud_sync.rs");

  for(const [name,label] of[
    ["pub async fn set_work_order_approval_scope","授权上下文登记"],
    ["pub async fn upsert_approval_grant","授权创建"],
    ["pub async fn revoke_approval_grant","授权撤销"],
    ["pub async fn handoff_approval_grant","授权移交"],
    ["pub async fn complete_approval_grant","授权完成"],
    ["pub(crate) async fn reserve_scoped_protocol_decision","协议审批预留"],
    ["pub(crate) async fn finalize_scoped_protocol_decision","协议审批回执 finalize"],
  ]){
    const body=block(approval,name);
    assert.ok(body.includes("persist"),label+" 必须先持久化");
    assert.ok(body.includes("self.mark_store_dirty();"),label+" 持久化成功后必须标记 store dirty,否则 10 秒实链不会推送");
  }

  const watcher=block(modrs,"let mgr_sh_dirty");
  assert.ok(watcher.includes("Duration::from_secs(3)"),"dirty watcher 必须 3 秒轮询");
  assert.ok(watcher.includes("Duration::from_secs(2)"),"dirty watcher 必须 2 秒去抖");
  assert.ok(watcher.includes("sync_realtime_enabled"),"只有实时同步开启才走 10 秒预算");
  assert.ok(watcher.includes("run_cloud_auto_push(&app_sh_dirty, true)"),"dirty watcher 必须绕过分钟级 interval");

  const push=block(cloud,"pub(super) async fn run_cloud_auto_push");
  assert.ok(push.includes("build_sync_bundle_payload"),"自动推送必须重新打包真实快照");
  assert.ok(push.includes("last_pushed_mutation_version"),"推送成功后必须记录 mutation version");
});

test("非敏感团队快照真实覆盖工单/审批/成员目录,冲突合并撤销优先且范围只缩不扩",()=>{
  const team=read("src-tauri/src/team_sync.rs");
  const policy=read("src-tauri/src/approval_policy.rs");
  const cloud=read("src-tauri/src/session_manager/cloud_sync.rs");

  const workspace=block(team,"pub fn workspace_from_store");
  for(const needle of["work_orders","approval_grants","approval_actions","approval_events","prism_members"])
    assert.ok(workspace.includes(needle),"workspace_from_store 未携带: "+needle);

  const merge=block(team,"pub fn merge_team_workspace");
  for(const needle of["merge_approval_grant","merge_approval_actions","merge_approval_events","work_orders","decisions"])
    assert.ok(merge.includes(needle),"merge_team_workspace 未合并: "+needle);
  assert.ok(cloud.includes("merge_non_sensitive_sections"),"快照导入必须走非敏感目录/工作区合并");
  assert.ok(cloud.includes("sensitive_findings"),"非敏感快照必须做敏感自检");

  const grant=block(policy,"pub fn merge_approval_grant");
  for(const needle of[
    "merge_handoffs",
    "used_actions.max",
    "max_actions.min",
    "intersect_tokens",
    "ApprovalGrantStatus::Revoked",
    "publish_allowed &&",
    "external_send_allowed &&",
  ])assert.ok(grant.includes(needle),"授权冲突合并缺 fail-closed 规则: "+needle);

  const actions=block(policy,"pub fn merge_approval_actions");
  for(const needle of["Evidence rank is stronger than wall-clock order","terminal outcome stays sticky","unknown_rechecks.max"])
    assert.ok(actions.includes(needle),"审批动作合并缺断网恢复/终态粘性规则: "+needle);
});
