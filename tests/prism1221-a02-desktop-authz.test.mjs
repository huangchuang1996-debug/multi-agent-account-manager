import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";

const repo=process.env.PRISM_A02_REPO||process.cwd();
const objectCommit=process.env.PRISM_A02_COMMIT||"";
const baseCommit=process.env.PRISM_A02_BASE_COMMIT||"";
function read(path,commit=objectCommit){
  if(commit){
    return execFileSync("git",["-C",repo,"show",`${commit}:${path}`],{encoding:"utf8",maxBuffer:12*1024*1024});
  }
  return readFileSync(path,"utf8");
}
const notes=read("src-tauri/src/session_manager/notes_desktop_tools.rs");
const desktop=read("src-tauri/src/desktop_tools.rs");
const desktopProduction=desktop.split("#[cfg(test)]",1)[0];

test("A02 提示词把在线发现和本轮授权分开",()=>{
  for(const fragment of [
    "电脑控制目标核对（设备可见不等于本轮授权）",
    "在线发现（仅表示设备可见，不代表本轮已授权）",
    "设备 ID 或完整设备名",
    "在线设备不能自动递补本席 VM",
    "远程设备即使在线，也必须在本轮执行前按设备和动作核对授权"
  ]){
    assert.ok(desktopProduction.includes(fragment),`prompt fragment: ${fragment}`);
  }
  for(const stale of ["当前可操控的在线电脑设备","仅有一台可用电脑时可省略"]){
    assert.ok(!desktopProduction.includes(stale),`stale prompt removed: ${stale}`);
  }
  assert.ok(desktop.includes("fn remote_host_discovery_is_not_turn_authorization_in_prompt"),"prompt regression test exists");
});

test("A02 远程目标只接受精确设备且不隐式递补",()=>{
  const resolveStart=notes.indexOf("pub(super) fn resolve_remote_host_target(");
  const resolveEnd=notes.indexOf("pub(super) fn build_context_desktop_prompt",resolveStart);
  assert.ok(resolveStart>=0&&resolveEnd>resolveStart,"resolver exists");
  const resolver=notes.slice(resolveStart,resolveEnd);
  assert.ok(notes.includes("fn exact_remote_host_match"),"exact matcher exists");
  assert.ok(!notes.includes("fn unique_remote_host_match"),"fuzzy/platform matcher removed");
  assert.ok(!notes.includes("hosts.first().map"),"no implicit first-host fallback in this file");
  assert.ok(resolver.includes("let _ = prefer_remote_when_none;"),"legacy preference is intentionally inert");
  assert.ok(resolver.includes("return None;\n    };"),"missing target is not a remote device");
  assert.ok(resolver.includes("exact_remote_host_match(raw, hosts)"),"resolver uses exact device object");
  for(const fragment of [
    'SessionManager::resolve_remote_host_target(None, &hosts, true), None',
    'SessionManager::resolve_remote_host_target(Some("macOS"), &hosts, true), None',
    'SessionManager::resolve_remote_host_target(Some("Mac"), &hosts, true), None',
    'SessionManager::resolve_remote_host_target(Some("dev-mac-b"), &hosts, true)',
    'SessionManager::resolve_remote_host_target(Some("Mac B"), &hosts, true)',
    'assert!(err.contains("未回退到本机或其他在线设备"));'
  ]){
    assert.ok(notes.includes(fragment),`target regression assertion: ${fragment}`);
  }
});

test("A02 目标授权对象绑定任务、精确设备和风险类别",()=>{
  for(const fragment of [
    "struct DesktopTargetGrant",
    "read_only: bool,",
    "gui: bool,",
    "high_risk: bool,",
    "pub fn is_chat_desktop_session_target_allowed",
    "pub fn set_chat_desktop_session_target_allow"
  ]){
    assert.ok(desktop.includes(fragment),`grant object fragment: ${fragment}`);
  }
  const execStart=notes.indexOf("pub(super) async fn execute_chat_desktop_action_blocks");
  const execEnd=notes.indexOf("pub(super) async fn handle_direct_reply_desktop_actions",execStart);
  assert.ok(execStart>=0&&execEnd>execStart,"chat executor exists");
  const exec=notes.slice(execStart,execEnd);
  assert.ok(exec.includes("member_uuid, &user.id"),"task session key includes member device and user-message generation");
  assert.ok(exec.includes("serde_json::to_string(&identity)"),"task session key is serialized from the exact turn identity");
  assert.ok(exec.includes("let chat_key = session.as_str();"),"grant checks use the turn-scoped key");
  const planPos=exec.indexOf("desktop_target_plan(");
  const riskPos=exec.indexOf("is_chat_desktop_session_target_allowed(chat_key, &target_scope, risk)",planPos);
  const approvalPos=exec.indexOf("destination: Some(target_scope.clone())",riskPos);
  const setterPos=exec.indexOf("set_chat_desktop_session_target_allow(chat_key, &target_scope, risk)",approvalPos);
  const remotePos=exec.indexOf("match remote_dest",setterPos);
  assert.ok(planPos>=0&&riskPos>planPos&&approvalPos>riskPos&&setterPos>approvalPos&&remotePos>setterPos,"target plan precedes scoped approval and execution");
  assert.ok(exec.includes('action_type: Some(match risk'),"approval carries action risk");
  assert.ok(exec.includes('resource_hint: Some(target_label.clone())'),"approval carries target label");
  assert.ok(exec.includes('本轮允许此设备同类'),"session option is exact-device scoped");
  assert.ok(!exec.includes("resolve_remote_host_target(act.target"),"executor does not re-resolve or fall back after approval");
  assert.ok(!notes.includes("remote_needs_task_grant")&&!notes.includes("device_must_ask"),"A05 read-only/execution policy is not overtaken");
});

test("A02 正反测试覆盖任务串扰、设备串扰和风险串扰",()=>{
  for(const fragment of [
    "fn target_scoped_session_grants_do_not_cross_devices_or_tasks",
    'set_chat_desktop_session_target_allow(task_one, "remote:mac-1", DesktopToolRisk::HighRisk)',
    'is_chat_desktop_session_target_allowed(task_one, "remote:mac-1", DesktopToolRisk::HighRisk)',
    '!is_chat_desktop_session_target_allowed(task_one, "remote:win-1", DesktopToolRisk::HighRisk)',
    '!is_chat_desktop_session_target_allowed(task_two, "remote:mac-1", DesktopToolRisk::HighRisk)',
    '!is_chat_desktop_session_target_allowed(task_one, "remote:mac-1", DesktopToolRisk::Gui)',
    'set_chat_desktop_session_target_allow(task_two, "remote:mac-1", DesktopToolRisk::ReadOnly)',
    'is_chat_desktop_session_target_allowed(task_two, "remote:mac-1", DesktopToolRisk::ReadOnly)'
  ]){
    assert.ok(desktop.includes(fragment),`grant regression assertion: ${fragment}`);
  }
  assert.ok(notes.includes("fn desktop_target_plan_keeps_local_seat_when_it_is_available"),"positive local target test exists");
  assert.ok(notes.includes('assert_eq!(scope, "local:local-dev-1");'),"local target uses exact device id");
  assert.ok(notes.includes('assert!(label.contains("local-dev-1"));'),"local approval label carries exact device id");
});

test("A02 WebView 目标选择同样禁止未匹配回退且不越界改执行文件",()=>{
  const wvStart=notes.indexOf("pub(super) async fn handle_desktop_webview_action");
  const wvEnd=notes.indexOf("pub(super) async fn process_desktop_actions_for_group",wvStart);
  assert.ok(wvStart>=0&&wvEnd>wvStart,"desktop webview handler exists");
  const wv=notes.slice(wvStart,wvEnd);
  assert.ok(wv.includes("let target_plan = desktop_target_plan("),"approval label resolves exact target");
  assert.ok(wv.includes("let (remote_dest, _target_scope, target_label) = match desktop_target_plan("),"execution reuses exact target plan");
  assert.ok(!wv.includes('target_clean.is_empty() || target_clean == "__local__"'),"unmatched explicit target cannot fall back to local");
  if(baseCommit){
    const baseWeb=read("src-tauri/src/session_manager/webview_lifecycle.rs",baseCommit);
    const finalWeb=read("src-tauri/src/session_manager/webview_lifecycle.rs");
    assert.equal(finalWeb,baseWeb,"mobile execution lifecycle remains outside A02 diff");
  }
});
