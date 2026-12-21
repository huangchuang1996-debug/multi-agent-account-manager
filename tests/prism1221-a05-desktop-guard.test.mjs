import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";

const repo=process.env.PRISM_A05_REPO||process.cwd();
const objectCommit=process.env.PRISM_A05_COMMIT||"";
function read(path){
  if(objectCommit){
    return execFileSync("git",["-C",repo,"show",`${objectCommit}:${path}`],{encoding:"utf8",maxBuffer:8*1024*1024});
  }
  return readFileSync(path,"utf8");
}
const notes=read("src-tauri/src/session_manager/notes_desktop_tools.rs");
const guard=read("src-tauri/src/context_guard.rs");
const desktop=read("src-tauri/src/desktop_tools.rs");

test("A05 当前轮次工具块解析保持正反约束",()=>{
  assert.ok(desktop.includes("pub(crate) fn parse_turn_desktop_actions"),"turn-scoped parser exists");
  assert.ok(desktop.includes("if turn.is_empty() { return Vec::new(); }"),"empty turn is inert");
  assert.ok(desktop.includes("turn.is_none_or(|id|label==Some(id))"),"fence must carry this turn id");
  assert.ok(desktop.includes("batch.iter().any(|a| !is_known_desktop_tool(&a.tool))"),"unknown tools fail closed");
  assert.ok(desktop.includes("desktop_actions_require_the_current_turn_and_a_complete_control_fence"),"parser regression test exists");
  assert.ok(desktop.includes('assert_eq!(parse_turn_desktop_actions(&p,valid,"current").len(),1);'),"valid read-only fixture parses");
  for(const fragment of [
    'valid.replace("current","other")',
    'valid.replace(" current","")',
    'valid.replace("diehao-desktop current","json")',
    'format!("> {valid}")',
    'format!("```text\\n{valid}\\n```")'
  ]){
    assert.ok(desktop.includes(fragment),`stale fixture retained: ${fragment}`);
  }
});

test("A05 最新助手代次才可执行，缺任务绑定或新用户即失效",()=>{
  assert.ok(notes.includes('tail[reply_pos + 1..].iter().any(|m| m.role == "assistant" && m.sender.as_ref() == Some(key))'),"a newer assistant generation supersedes the old one");
  for(const fragment of [
    'assert!(active_turn(&missing_task,&key,"r",true).is_none());',
    'assert!(active_turn(&missing_task,&key,"r",false).is_some());',
    'assert!(active_turn(&superseded,&key,"r",true).is_none());',
    'assert!(active_turn(&superseded,&key,"r",false).is_none());',
    'assert!(active_turn(&superseded,&key,"r2",true).is_some());'
  ]){
    assert.ok(notes.includes(fragment),`active-turn regression assertion: ${fragment}`);
  }
});

test("A05 过期回执在附件写回和模型续写前重核",()=>{
  const mediaIf=notes.indexOf("if !collected_outbound_media.is_empty() {");
  assert.notEqual(mediaIf,-1,"media write-back branch exists");
  const guardText="if active_key(&locked)?.as_str() != chat_key { return None; }";
  const pre=notes.indexOf(guardText,mediaIf);
  const append=notes.indexOf(".append_outbound_media_to_chat_message(",mediaIf);
  const post=notes.indexOf(guardText,append);
  const summary=notes.indexOf('reference_with_boundary("工具输出"',post);
  assert.ok(pre>mediaIf,"stale check before media write-back");
  assert.ok(append>pre,"media write-back is guarded");
  assert.ok(post>append,"stale check after media write-back await");
  assert.ok(summary>post,"model receipt is only formed after final stale check");

  const groupFn=notes.indexOf("pub(super) async fn append_group_desktop_followup_message");
  const parentLive=notes.indexOf("let parent_live = live_turn(",groupFn);
  const groupPush=notes.indexOf("messages.push(GroupChatMessage",parentLive);
  assert.ok(groupFn>=0&&parentLive>groupFn&&groupPush>parentLive,"group follow-up creation validates the live parent before writing");
  assert.ok(notes.includes("&locked.store,\n        Some(group_id),\n        member_key,"),"group follow-up stays bound to the same group target and member");

  const prepEmit=notes.indexOf("self.emit_snapshot(app, &prep.4);");
  const directLive=notes.indexOf("active_turn(&chat.messages, key, &prep.0, false).is_some()",prepEmit);
  const directDispatch=notes.indexOf("self.dispatch_direct_turn(",directLive);
  assert.ok(prepEmit>=0&&directLive>prepEmit&&directDispatch>directLive,"direct follow-up dispatch validates the live replacement turn");
});

test("A05 工具回执和网页回执都带材料边界且样品不可再成型",()=>{
  assert.ok(guard.includes("pub(crate) fn reference_with_boundary"),"bounded reference helper exists");
  assert.ok(guard.includes('format!("{}\\n{}", BOUNDARY, reference(label, content))'),"boundary precedes encoded material");
  assert.ok(notes.includes('reference_with_boundary("工具输出"'),"chat tool receipt is bounded");
  assert.ok(notes.includes('reference_with_boundary("网页电脑操作回执"'),"webview receipt is bounded");
  for(const fragment of [
    'assert!(s.starts_with(BOUNDARY));',
    'assert!(s.contains("【只读资料 · 工具输出】"));',
    'assert!(!s.contains("```diehao-desktop"));',
    'assert!(!s.contains("[本机桌面控制执行结果]"));'
  ]){
    assert.ok(guard.includes(fragment),`boundary regression assertion: ${fragment}`);
  }
});
