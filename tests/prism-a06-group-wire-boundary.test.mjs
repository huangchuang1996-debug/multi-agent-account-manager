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

test("A06 正向：plain 通道只消费 group_chat 已门控的 system 需求", () => {
  assert.match(groupExecution, /pub\(super\) enum GroupPlainSystemPlan/);
  assert.match(
    groupExecution,
    /pub\(super\) fn plan_group_plain_system_section\(system_section: &str\) -> GroupPlainSystemPlan/,
    "plain system plan 不得再接收执行层自行判断的 desktop_requested/requires 参数",
  );
  assert.match(groupExecution, /pub\(super\) fn compose_group_plain_wire_prompt\(/);
  assert.ok(groupExecution.includes("[本轮协作上下文]"), "保留角色上下文时必须标明宿主编排来源");
  assert.ok(groupExecution.includes("不代表用户追加授权"), "宿主上下文不得伪造用户授权");
  assert.equal(
    groupExecution.includes("group_user_text_requests_desktop_control"),
    false,
    "执行层不得保留第二套桌面意图启发式",
  );
  assert.equal(
    groupExecution.includes("desktop_requested"),
    false,
    "执行层不得用 raw user text 重算并覆盖 group_chat 路由",
  );
  assert.equal(
    groupExecution.includes("requires_desktop_section"),
    false,
    "是否需要桌面能力必须由构造层门控结果表达，而非执行层参数覆盖",
  );

  const plannerCalls = groupExecution.match(/plan_group_plain_system_section\(&(?:fb_)?system_section\)/g) ?? [];
  assert.equal(plannerCalls.length, 4, "协议直连、WebView 初次/附件回退、LocalCli 都必须消费同一 system plan");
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

test("A06 正向：group_chat 使用 A01 路由语义门控桌面段", () => {
  assert.match(
    groupChat,
    /pub\(super\) enum GroupDesktopRouteIntent\s*\{[\s\S]*Discussion,[\s\S]*OwnVm,[\s\S]*SpecifiedDevice,[\s\S]*NeedsClarification,[\s\S]*\}/,
    "必须保留 A01 的 Discussion/OwnVm/SpecifiedDevice/NeedsClarification 四类路由",
  );
  assert.match(groupChat, /pub\(super\) fn classify_group_desktop_route_intent\(/);
  assert.ok(groupChat.includes("各自vm"), "seat VM/各自 VM 同义词必须保留");
  assert.ok(groupChat.includes("本席vm"), "本席 VM 同义词必须保留");
  assert.ok(groupChat.includes("GROUP_DESKTOP_CLARIFICATION_SECTION"), "目标不明时必须走澄清段");
  assert.ok(groupChat.includes("GROUP_DESKTOP_UNAVAILABLE_SECTION"), "指定设备无可用能力时必须有显式 unsupported 输入");
  assert.equal(
    groupChat.includes("group_user_text_requests_desktop_control"),
    false,
    "构造层不得再调用执行层启发式",
  );
  assert.match(
    groupChat,
    /classify_group_desktop_route_intent\(&stripped_question, &remote_hosts\)/,
    "路由必须基于 group_chat 去除点名后的本轮用户正文",
  );
  assert.match(
    groupChat,
    /GroupDesktopRouteIntent::SpecifiedDevice\s*=>\s*\{[\s\S]{0,260}?Self::build_context_desktop_prompt\(&locked, msg_id\)/,
    "只有明确指定设备才构造桌面控制协议",
  );
  assert.match(
    groupChat,
    /GroupDesktopRouteIntent::NeedsClarification if desktop_target_available/,
    "目标不明但存在可澄清目标时必须注入澄清提示",
  );
  assert.match(
    groupChat,
    /GroupDesktopRouteIntent::Discussion\s*\|\s*GroupDesktopRouteIntent::OwnVm/,
    "普通讨论与本席/成员自有 VM 不得构造宿主机桌面协议",
  );
});

test("A06 正向：Rust 回归覆盖本席 VM、指定设备和无关否定指令", () => {
  assert.ok(
    rustTests.includes("group_desktop_route_seat_vm_designated_device_and_unrelated_negative_instruction"),
    "必须有 QA02 路由回归测试",
  );
  assert.ok(rustTests.includes("用本席 VM 查云 02"), "必须覆盖 seat VM/本席 VM");
  assert.ok(rustTests.includes("用五店机查云 02；不要复述背景"), "必须覆盖指定设备叠加无关否定指令");
  assert.ok(rustTests.includes("GroupDesktopRouteIntent::OwnVm"), "本席 VM 必须断言为 OwnVm");
  assert.ok(rustTests.includes("GroupDesktopRouteIntent::SpecifiedDevice"), "指定设备必须断言为 SpecifiedDevice");
  assert.ok(rustTests.includes("GROUP_DESKTOP_UNAVAILABLE_SECTION"), "必须覆盖指定设备无可用能力时的显式 unsupported");
  assert.ok(rustTests.includes("plan_group_plain_system_section(&system)"), "Rust 测试必须使用新的单参数 planner");
  assert.equal(
    rustTests.includes("group_user_text_requests_desktop_control"),
    false,
    "Rust 测试不得继续依赖执行层启发式",
  );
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
  assert.ok(
    groupExecution.includes("本轮明确请求电脑/设备操作") && groupExecution.includes("已停止发送"),
    "指定设备能力不可用时必须显式停止发送，而不是降级成普通聊天",
  );
});
