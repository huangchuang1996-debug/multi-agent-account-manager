import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// 不构建 Rust。此文件只核对注册、命名空间、CAS、脱敏输入校验和只读投影
// 接线是否仍然存在；行为证据由 caller/sync 内存测试提供。
const read=path=>globalThis.__prismReadSource?globalThis.__prismReadSource(path):readFileSync(path,"utf8");

test("后端注册 sync_prism_ops_status,使用独立自建同步 profile 且保持 expectedRevision/channel CAS",()=>{
  const lib=read("src-tauri/src/lib.rs");
  const mod=read("src-tauri/src/session_manager/mod.rs");
  const sync=read("src-tauri/src/session_manager/ops_status_sync.rs");
  const unit=read("src-tauri/src/session_manager/ops_status_sync_tests.rs");

  assert.ok(lib.includes('require_team_admin("sync_prism_ops_status")'),"命令必须复用管理员身份边界");
  assert.ok(lib.includes("async fn sync_prism_ops_status"),"Tauri 命令函数缺失");
  assert.ok(lib.includes("mgr.sync_prism_ops_status(&owner, upload)"),"命令必须转发到 SessionManager 实现");
  assert.ok(lib.includes("sync_prism_ops_status,"),"命令未加入 invoke_handler");
  assert.ok(mod.includes("pub(crate) mod ops_status_sync;"),"session_manager 未注册同步模块");

  assert.ok(sync.includes('OPS_STATUS_PROFILE_SCOPE: &str = "prism-ops-status-v1"'),"必须使用独立 profile 命名空间,不能复用项目同步 key");
  assert.ok(sync.includes('format!("{base}/v1/projects/{profile}")'),"必须复用自建同步服务既有加密文档端点");
  assert.ok(sync.includes('"expectedRevision":v.revision'),"服务端字段必须保持 expectedRevision 契约");
  assert.ok(sync.includes('"channel":v.channel'),"上传必须带当前 channel");
  assert.ok(sync.includes('format!("{OPS_STATUS_PROFILE_SCOPE}\\0{owner}")'),"项目 owner 与采集状态 profile 必须显式隔离");
  assert.match(sync,/v\.data\.validate\(\)\?;/,"上传前必须校验脱敏文档");
  assert.match(sync,/v\.validate\(\)\?;/,"远端读取后必须校验脱敏文档");
  assert.match(sync,/slots\.insert\(/,"必须检测同 store/platform/capability 重复槽");
  assert.match(sync,/receipt_ids\.insert\(/,"必须检测 receiptId 重复");
  assert.match(sync,/deny_unknown_fields/,"线格式必须拒绝未知字段,避免敏感字段混入");
  assert.match(sync,/async fn exchange\(/,"必须存在 GET/PUT CAS 交换路径");
  assert.ok(sync.includes('#[path = "ops_status_sync_tests.rs"]'),"后端线格式负测文件必须随模块编译");

  for(const bad of["token","customer","trigger"])
    assert.ok(unit.includes(`["entries"][0]["${bad}"]`)||unit.includes(`["${bad}"]`),"缺敏感字段负测 "+bad);
  assert.ok(unit.includes("ops_status_wire_format_refuses_duplicate_or_conflicting_slots"),"缺重复/冲突槽负测");
  assert.ok(unit.includes("ops_status_wire_format_refuses_duplicate_receipts_and_bad_keys"),"缺重复回执/坏 key 负测");
  assert.ok(unit.includes("ops_status_wire_format_refuses_out_of_range_time_and_generation"),"缺越界代次/时间负测");
});

test("ops_report 只读投影暴露真实观测时间,前端巡检调用者摄入并同步脱敏事实",()=>{
  const report=read("src-tauri/src/session_manager/ops_report.rs");
  const panel=read("src/prism-ops-schedule.ts");
  const front=read("src/prism-ops-status-sync.ts");

  assert.ok(report.includes('"updatedAtMs": record.updated_at_ms'),"takeovers 投影必须暴露持久状态真实 updated_at_ms");
  assert.ok(panel.includes('if(action==="status")'),"只有 status 只读查看路径可摄入/同步,enable/disable 不得附带造事实");
  assert.ok(panel.includes("recordOpsStatusProjection(live,r.takeovers??[])"),"巡检只读报告必须摄入投影");
  assert.ok(panel.includes("syncStoredOpsStatus(ctx,live,true)"),"巡检查看后必须以自动同步方式补发本机事实");
  assert.ok(front.includes('OPS_STATUS_SYNC_COMMAND="sync_prism_ops_status"'),"前端默认命令必须是已注册命令");
  assert.ok(front.includes("opsFactsFromTakeoverProjection"),"缺投影转换函数");
  assert.ok(front.includes("typeof at!==\"number\"||!Number.isFinite(at)||at<=0"),"不得用查看时间伪造事实");
  assert.ok(front.includes("mergeOpsStatus(empty(),local,{entries:facts,receipts:[]})"),"摄入必须走既有 generation/at 归并语义");
  assert.ok(front.includes("loginGroup、租约、探测 streak、资源持有等后端控制字段不入脱敏事实板"),"控制字段边界说明缺失");
});
