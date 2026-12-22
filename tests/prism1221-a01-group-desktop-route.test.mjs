import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const injected = globalThis.__PRISM_A01_SOURCES__ ?? {};
function readSource(path) {
  if (Object.hasOwn(injected, path)) return injected[path];
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const groupChat = readSource("src-tauri/src/session_manager/group_chat.rs");

test("PRISM1221-A01 正向：路由意图覆盖讨论、本人 VM、指定设备、待澄清", () => {
  for (const variant of ["Discussion", "OwnVm", "SpecifiedDevice", "NeedsClarification"]) {
    assert.ok(groupChat.includes(variant), `missing route variant ${variant}`);
  }
  assert.ok(groupChat.includes("classify_group_desktop_route_intent(&stripped_question"));
  for (const token of [
    'classify_group_desktop_route_intent("今天谁值班"',
    'classify_group_desktop_route_intent("各自 VM 查云 02"',
    'classify_group_desktop_route_intent("用本席 VM 查云 02"',
    'classify_group_desktop_route_intent("用五店机查云 02"',
    'classify_group_desktop_route_intent("查一下云 02"',
    'classify_group_desktop_route_intent("打开桌面上的文件"',
  ]) {
    assert.ok(groupChat.includes(token), `missing Rust regression vector: ${token}`);
  }
});

test("PRISM1221-A01 正向：desktop_section 仅让指定设备进入桌面协议", () => {
  const start = groupChat.indexOf("let desktop_eligible");
  const end = groupChat.indexOf("let mut cutoff", start);
  assert.notEqual(start, -1);
  assert.ok(end > start);
  const gate = groupChat.slice(start, end);
  assert.equal((gate.match(/build_context_desktop_prompt/g) ?? []).length, 1);
  assert.ok(gate.includes("GroupDesktopRouteIntent::SpecifiedDevice =>"));
  assert.match(
    gate,
    /GroupDesktopRouteIntent::Discussion\s*\|\s*GroupDesktopRouteIntent::OwnVm\s*\|\s*GroupDesktopRouteIntent::NeedsClarification\s*=>\s*None/,
  );
  assert.ok(gate.includes("GroupDesktopRouteIntent::NeedsClarification if desktop_target_available"));
  assert.ok(!groupChat.includes("target_count == 1"), "ambiguous targets must not fall back to a sole local Mac");
  assert.ok(groupChat.includes("if let Some(ref ds) = desktop_section"), "parallel branch must consume the gated section");
  assert.ok(groupChat.includes("if let Some(ds) = desktop_section"), "general branch must consume the gated section");
});

test("PRISM1221-A01 负向：普通问答和成员 VM 不拼入桌面协议", () => {
  for (const token of [
    'assert_eq!(full, "今天谁值班");',
    'assert_eq!(full, "各自 VM 查云 02");',
    'assert!(sys.contains("[电脑控制协议]"));',
    'assert!(sys.contains("[电脑目标待澄清]"));',
    'assert!(!sys.contains("[电脑控制协议]"));',
    'assert!(!full.contains("[电脑控制协议]"));',
    'assert!(!full.contains("```diehao-desktop"));',
    '"打开桌面上的文件"',
    "GroupWorkflowMode::Parallel",
    "GroupWorkflowMode::Review",
  ]) {
    assert.ok(groupChat.includes(token), `missing regression assertion/mode: ${token}`);
  }
});
