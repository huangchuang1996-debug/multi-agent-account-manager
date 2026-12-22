import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read=(path,env)=>process.env[env]?Buffer.from(process.env[env],"base64").toString("utf8"):readFileSync(path,"utf8");
const cloud=read("src-tauri/src/session_manager/cloud_sync.rs","PRISM_C02_CLOUD_RS_B64");
const server=read("sync-server/src/lib.rs","PRISM_C02_SERVER_RS_B64");
const rustTests=read("src-tauri/src/session_manager/team_sync_tests.rs","PRISM_C02_TEAM_TESTS_B64");

test("C02 云事件接线：按服务端序号去重排序，已游标覆盖的旧代次不得重放",()=>{
  assert.match(cloud,/fn prepare_self_hosted_event_batch\(/);
  assert.match(cloud,/envelopes\.sort_by_key\(\|env\| env\.seq\)/);
  assert.match(cloud,/env\.seq > cursor && seen\.insert\(env\.seq\)/);
  assert.match(cloud,/retain_events_after_cursor_refresh\(&mut decoded, fresh_cursor\)/);
  assert.match(cloud,/prepare_self_hosted_event_batch\(envelopes, starting_cursor\)/);
  assert.match(cloud,/for \(event_seq, mut event\) in decoded/);
  assert.match(cloud,/!is_remote_control_sync_event\(event\)/);
});

test("C02 云取消接线：同批撤销先于派发生效，旧代次被拒，新代次可重试",()=>{
  assert.match(cloud,/cancelled_remote_dispatches\.insert\(/);
  assert.match(cloud,/remote_dispatch_cancelled\(&cancelled_remote_dispatches, &instance_key, item\.event_seq\)/);
  assert.ok(cloud.indexOf("for (key, msg_id) in pending_cancels")<cloud.indexOf("for item in pending_dispatches"),"取消必须先于派发执行");
  assert.match(cloud,/retrying reuses the assistant message id/i);
  assert.match(rustTests,/c02_remote_cancel_supersedes_only_earlier_dispatch_generation/);
  assert.match(rustTests,/c02_event_batch_orders_generations_and_filters_replayed_sequences/);
});

test("C02 服务端接线：离线拉取保留远程任务撤回，其他远程控制事件仍默认拒绝",()=>{
  assert.match(server,/LOWER\(TRIM\(kind\)\) = 'remote_task_cancel'/);
  assert.match(server,/clean_kind != "remote_task_cancel"/);
  assert.match(server,/远程任务撤回，不支持远程指令控制电脑/);
});
