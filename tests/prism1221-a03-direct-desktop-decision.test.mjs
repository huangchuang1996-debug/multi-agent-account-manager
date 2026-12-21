import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const injected = globalThis.__PRISM_A03_SOURCES__ ?? {};
function readSource(path) {
  if (Object.hasOwn(injected, path)) return injected[path];
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const directChat = readSource("src-tauri/src/session_manager/direct_chat.rs");

function windowFrom(token, length = 1200) {
  const start = directChat.indexOf(token);
  assert.notEqual(start, -1, `missing token: ${token}`);
  return directChat.slice(start, start + length);
}

test("PRISM1221-A03 正向：三类轮次统一进入同一桌面决策", () => {
  for (const token of [
    "enum DirectDesktopTurnKind",
    "NewUser",
    "Retry",
    "ToolFollowup",
    "fn direct_desktop_turn_decision",
    "fn decide_direct_desktop_turn",
    "reset_session: turn_kind == DirectDesktopTurnKind::NewUser",
  ]) {
    assert.ok(directChat.includes(token), `missing decision token: ${token}`);
  }
  assert.equal((directChat.match(/Self::decide_direct_desktop_turn\(&locked/g) ?? []).length, 3);
  assert.ok(directChat.includes("Self::decide_direct_desktop_turn(&locked, &content, DirectDesktopTurnKind::NewUser);"));
  assert.ok(directChat.includes("Self::decide_direct_desktop_turn(&locked, &prompt, DirectDesktopTurnKind::Retry);"));
  assert.ok(directChat.includes("DirectDesktopTurnKind::ToolFollowup"));
});

test("PRISM1221-A03 正向：设备操作注入工具，重试保留同一轮授权但重新判别意图", () => {
  for (const token of [
    '"请打开电脑上的微信并截图"',
    '"请在云 02 上截图"',
    '"用云 02 查一下"',
    '"把这张图发到微信"',
    "fn retrying_same_turn_preserves_scoped_session_but_rechecks_intent",
    "assert!(desktop_retry.include_tools);",
    "assert!(!desktop_retry.reset_session);",
    "assert!(!casual_retry.include_tools);",
    "assert!(!casual_retry.reset_session);",
  ]) {
    assert.ok(directChat.includes(token), `missing positive/retry assertion: ${token}`);
  }
  assert.ok(directChat.includes("fn dispatch_direct_turn_with_brain_targets_inner"));
  const retryStart = directChat.indexOf("  pub async fn retry_direct_message(");
  const retryEnd = directChat.indexOf("  pub async fn resolve_direct_approval(", retryStart);
  assert.notEqual(retryStart, -1);
  assert.ok(retryEnd > retryStart);
  const retryFn = directChat.slice(retryStart, retryEnd);
  assert.ok(retryFn.includes("self.dispatch_direct_turn_with_brain_targets_inner("));
  assert.ok(retryFn.includes("        true,\n      );"));
});

test("PRISM1221-A03 负向：闲聊、讨论和成员 VM 不带工具，新用户轮仍清旧授权", () => {
  for (const token of [
    '"今天谁值班"',
    '"各自 VM 查云 02"',
    '"帮我写一篇微信软文"',
    '"怎么在电脑上截图"',
    '"远程控制安全吗"',
    'assert!(!decision.include_tools, "{text}");',
    'assert!(decision.reset_session, "{text}");',
  ]) {
    assert.ok(directChat.includes(token), `missing negative assertion: ${token}`);
  }
  assert.ok(!directChat.includes("let is_desktop_followup = base_prompt.contains"));
  const initial = windowFrom("Self::decide_direct_desktop_turn(&locked, &content, DirectDesktopTurnKind::NewUser);", 900);
  assert.ok(initial.indexOf("reset_chat_desktop_session") < initial.indexOf("desktop_decision.include_tools"));
  const retry = windowFrom("Self::decide_direct_desktop_turn(&locked, &prompt, DirectDesktopTurnKind::Retry);", 900);
  assert.ok(retry.indexOf("reset_chat_desktop_session") < retry.indexOf("desktop_decision.include_tools"));
});
