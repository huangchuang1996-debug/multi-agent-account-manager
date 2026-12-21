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
const rustTests = readSource("src-tauri/src/session_manager/tests.rs");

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

test("A06 正向：plain 通道普通聊天与必要角色上下文都有明确接线", () => {
  assert.match(groupExecution, /pub\(super\) enum GroupPlainSystemPlan/);
  assert.match(groupExecution, /pub\(super\) fn plan_group_plain_system_section\(/);
  assert.match(groupExecution, /pub\(super\) fn compose_group_plain_wire_prompt\(/);
  assert.ok(groupExecution.includes("[本轮协作上下文]"), "保留角色上下文时必须标明宿主编排来源");
  assert.ok(groupExecution.includes("不代表用户追加授权"), "宿主上下文不得伪造用户授权");

  assert.ok(
    groupExecution.includes("let Some((system_section, user_section, _, fingerprint, context_ids)) = self"),
    "协议直连必须同时检查 system 需求与 user 正文",
  );
  assert.match(
    groupExecution,
    /compose_group_plain_wire_prompt\(\s*&plain_system_plan,\s*&user_section,\s*&extra_sections,?\s*\)/s,
    "协议直连最终 prompt 必须经过 plain system plan",
  );
  assert.match(
    groupExecution,
    /compose_group_plain_wire_prompt\(\s*&plain_system_plan,\s*&user_section,\s*&\[\],?\s*\)/s,
    "WebView 初始发送文本必须经过 plain system plan",
  );
  assert.match(
    groupExecution,
    /compose_group_plain_wire_prompt\(\s*&fb_plain_system_plan,\s*&fb_user_section,\s*&\[\],?\s*\)/s,
    "WebView 附件回退也必须重新走 plain system plan",
  );
  assert.match(
    groupExecution,
    /execute_openai_api_turn_with_attachments\(\s*agent,\s*&system_section,\s*&user_section,/s,
    "OpenAI 兼容 API 必须继续使用真实 system/user 角色分离",
  );
});

test("A06 正向：明确设备操作、普通聊天和角色上下文都有回归覆盖", () => {
  assert.match(groupExecution, /pub\(super\) fn group_user_text_requests_desktop_control\(/);
  assert.ok(
    groupChat.includes("let desktop_requested = super::group_execution::group_user_text_requests_desktop_control(raw_user_content)"),
    "构造桌面协议前必须先识别本轮明确设备请求",
  );
  assert.match(
    groupChat,
    /let desktop_section = if desktop_requested\s*&& !member_key\.provider_id\.is_external\(\)/,
    "普通聊天不得预置桌面控制协议",
  );
  assert.ok(groupExecution.includes("本轮明确请求电脑/设备操作"), "缺少 scoped 桌面能力时必须给出显式 unsupported");
  assert.ok(groupExecution.includes("已停止发送"), "unsupported 文案必须明确任务未发送");
  assert.ok(
    groupExecution.includes("plan_group_plain_system_section(&system_section, desktop_requested, true)"),
    "Web/协议 plain 通道必须要求 scoped desktop section",
  );
  assert.ok(
    groupExecution.includes("plan_group_plain_system_section(&system_section, desktop_requested, false)"),
    "LocalCli 执行体不要求注入网页桌面协议，但仍需处理 system 需求",
  );

  assert.ok(
    rustTests.includes("group_plain_wire_preserves_required_role_context_with_host_provenance"),
    "必须有角色上下文保留回归",
  );
  assert.ok(
    rustTests.includes("group_plain_wire_scopes_desktop_capability_and_rejects_missing_capability"),
    "必须有明确设备/普通聊天/缺失能力回归",
  );
  assert.ok(rustTests.includes("今天谁值班"), "普通聊天反例必须覆盖");
  assert.ok(rustTests.includes("请用云02电脑截图当前屏幕"), "明确设备操作正例必须覆盖");
});

test("A06 负向：生成边界不得泄漏，plain 通道不得静默丢弃任务", () => {
  const helperStart = groupExecution.indexOf("pub(super) fn compose_group_user_wire_prompt");
  assert.notEqual(helperStart, -1);
  const helper = groupExecution.slice(helperStart, helperStart + 1600);
  assert.ok(helper.includes("strip_prefix(crate::context_guard::BOUNDARY)"), "附件资料块生成的 BOUNDARY 头不得作为用户消息发送");
  assert.ok(helper.includes("parts.push(user_section.to_string())"), "用户正文必须按原 user_section 保留");

  assert.equal(groupExecution.includes("full_prompt"), false, "任何 plain 单通道都不得退回 full_prompt");
  assert.equal(groupExecution.includes("base_prompt"), false, "协议直连不得退回 base_prompt");

  const protocolStart = groupExecution.indexOf("pub(super) async fn try_protocol_member_turn");
  const protocolEnd = groupExecution.indexOf('crate::group_timing::mark("attachments")', protocolStart);
  assert.notEqual(protocolStart, -1);
  assert.ok(protocolEnd > protocolStart);
  const protocolHead = groupExecution.slice(protocolStart, protocolEnd);
  assert.ok(protocolHead.includes("system_section"), "协议直连不得再静默丢弃 system_section");

  const webviewStart = groupExecution.indexOf("let Some((system_section, user_section, _, mut fingerprint, mut context_ids)) = self");
  const webviewEnd = groupExecution.indexOf("let send_js = build_group_send_js", webviewStart);
  assert.notEqual(webviewStart, -1);
  assert.ok(webviewEnd > webviewStart);
  const webviewBlock = groupExecution.slice(webviewStart, webviewEnd);
  assert.ok(webviewBlock.includes("fb_system_section"), "WebView 附件回退不得沿用未检查的 system 需求");

  const localStart = groupExecution.indexOf("ExternalAgentKind::LocalCli =>");
  assert.notEqual(localStart, -1);
  const localBlock = groupExecution.slice(localStart, localStart + 2200);
  assert.ok(
    localBlock.includes("compose_group_plain_wire_prompt("),
    "LocalCli 最终 stdin/argv prompt 必须经过同一 plain system plan",
  );
});
