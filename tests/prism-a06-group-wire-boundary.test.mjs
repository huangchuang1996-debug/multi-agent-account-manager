import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const injected = globalThis.__PRISM_A06_SOURCES__ ?? {};
function readSource(path) {
  if (Object.hasOwn(injected, path)) return injected[path];
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const groupChat = readSource("src-tauri/src/session_manager/group_chat.rs");
const groupExecution = readSource("src-tauri/src/session_manager/group_execution.rs");

test("A06 正向：普通消息正文不再由群聊构造器添加内部问题包装", () => {
  const directPushes = groupChat.match(/user_sections\.push\(clean_question\.clone\(\)\);/g) ?? [];
  assert.equal(directPushes.length, 2, "parallel 与 general 两个分支都应直接放入 clean_question");
  assert.equal(
    groupChat.includes('user_sections.push(format!("问题：\\n{clean_question}"));'),
    false,
    "旧的“问题：”内部前缀不得进入用户正文",
  );
  assert.equal(
    groupChat.includes('"[当前问题]\\n{}\\n（请直接回答「当前问题」，不要复述上方方括号标题）"'),
    false,
    "旧的“[当前问题]/不要复述”内部包装不得进入用户正文",
  );
});

test("A06 正向：无系统角色的 Web 提供方发送边界只消费 user_section", () => {
  assert.match(groupExecution, /pub\(super\) fn compose_group_user_wire_prompt/);
  assert.ok(
    groupExecution.includes("let Some((_, user_section, _, fingerprint, context_ids)) = self"),
    "协议直连必须解构用户正文通道",
  );
  assert.ok(
    groupExecution.includes("let prompt = compose_group_user_wire_prompt(&user_section, &extra_sections);"),
    "协议直连最终 prompt 必须来自用户正文通道",
  );
  assert.ok(
    groupExecution.includes("let mut effective_prompt_text = compose_group_user_wire_prompt(&user_section, &[]);"),
    "WebView 初始发送文本必须来自用户正文通道",
  );
  assert.ok(
    groupExecution.includes("effective_prompt_text = compose_group_user_wire_prompt(&fb_user_section, &[]);"),
    "WebView 附件回退发送文本必须来自用户正文通道",
  );
  assert.ok(
    groupExecution.includes("let Some((system_section, user_section, _, _, _)) = self"),
    "外部成员通道必须同时拆分 system 与 user",
  );
  assert.match(
    groupExecution,
    /execute_openai_api_turn_with_attachments\(\s*agent,\s*&system_section,\s*&user_section,/s,
    "OpenAI 兼容 API 必须继续使用真实 system/user 角色分离",
  );
});

test("A06 负向：系统内容与生成边界不得混入用户消息 payload", () => {
  const helperStart = groupExecution.indexOf("pub(super) fn compose_group_user_wire_prompt");
  assert.notEqual(helperStart, -1);
  const helper = groupExecution.slice(helperStart, helperStart + 1600);
  assert.ok(helper.includes("strip_prefix(crate::context_guard::BOUNDARY)"), "附件资料块生成的 BOUNDARY 头不得作为用户消息发送");
  assert.ok(helper.includes("parts.push(user_section.to_string())"), "用户正文必须按原 user_section 保留");

  const protocolStart = groupExecution.indexOf("pub(super) async fn try_protocol_member_turn");
  const protocolEnd = groupExecution.indexOf('crate::group_timing::mark("attachments")', protocolStart);
  assert.notEqual(protocolStart, -1);
  assert.ok(protocolEnd > protocolStart);
  const protocolHead = groupExecution.slice(protocolStart, protocolEnd);
  assert.equal(protocolHead.includes("base_prompt"), false, "协议直连不得退回 full_prompt/base_prompt");

  const webviewStart = groupExecution.indexOf("let Some((_, user_section, _, mut fingerprint, mut context_ids)) = self");
  const webviewEnd = groupExecution.indexOf("let send_js = build_group_send_js", webviewStart);
  assert.notEqual(webviewStart, -1);
  assert.ok(webviewEnd > webviewStart);
  const webviewBlock = groupExecution.slice(webviewStart, webviewEnd);
  assert.equal(webviewBlock.includes("full_prompt"), false, "WebView 发送路径不得使用 full_prompt");

  const localStart = groupExecution.indexOf("ExternalAgentKind::LocalCli =>");
  assert.notEqual(localStart, -1);
  const localBlock = groupExecution.slice(localStart, localStart + 1800);
  assert.equal(localBlock.includes("full_prompt"), false, "LocalCli 单通道输入不得拼接 full_prompt/system 内容");
  assert.ok(
    localBlock.includes("let cli_prompt = compose_group_user_wire_prompt(&user_section, &extra_sections);"),
    "LocalCli 最终 stdin/argv prompt 必须来自用户正文通道",
  );
});
