import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read=(path)=>readFileSync(path,"utf8");

test("H05 集成契约：F05 桌面同步、F06 移动桥、G06 审计在同一入口链互补",()=>{
  const main=read("src/main.ts");
  const probe=read("src/prism-real-link-probe.ts");
  const backend=read("src-tauri/src/session_manager/real_link_probe.rs");
  const mobile=read("src/prism-mobile-task-bridge.ts");
  const hive=read("src-tauri/src/hive_lark.rs");
  const audit=read("scripts/prism-cross-device-audit.mjs");

  assert.ok(main.includes("./prism-real-link-probe"),"F05 实链联测未合入 main");
  assert.ok(main.includes("./prism-mobile-task-bridge"),"F06 移动任务桥未合入 main");
  assert.ok(main.includes("submitNativeMobileApprovalDecision"),"原生移动审批入口未接线");
  assert.ok(main.includes("renderMobileTaskBridgeSection"),"移动 Me 页独立入口未接线");
  assert.ok(main.includes("realLinkEndpointForPlatform"),"联测 caller 未按真实平台端点上报");
  assert.ok(main.includes("endpoint,"),"联测轮次未把端点传入同一事件回执");
  assert.ok(main.includes("同步通道新鲜度（不代表同单落地）"),"UI 仍可能把最近同步时间当同单可见");

  assert.ok(probe.includes("REAL_LINK_REQUIRED_ENDPOINTS"),"联测缺少三端必验端点集合");
  assert.ok(probe.includes("realLinkEventVisibilitySummary"),"联测缺少同一事件/代次三端落地摘要");
  assert.ok(probe.includes("feishuObserved"),"飞书入口未单列");
  assert.ok(backend.includes("prism-real-link-probe-v2"),"后端未使用端点感知 schema");
  assert.ok(backend.includes("iosNative"),"后端未校验原生 iOS 端点");
  assert.ok(backend.includes("feishu"),"后端未保留飞书独立端点");

  assert.ok(mobile.includes("审批动作持有证据缺持有设备"),"移动桥缺持有设备证据 fail-closed");
  assert.ok(mobile.includes("审批动作缺同代次持有证据"),"移动桥缺旧代次恢复 fail-closed");
  assert.ok(mobile.includes("飞书不能替代 iOS/Android 原生交互式口令输入"),"飞书/原生边界缺失");
  assert.ok(hive.includes("prism-mobile-task-command-v1"),"飞书指令行后端校验缺失");

  for(const needle of[
    "handoff-out-of-order",
    "handoff-order-unproven",
    "same-generation-concurrent-holders",
    "missing-holder-evidence",
    "duplicate-event",
    "feishu-cannot-replace-ios",
  ])assert.ok(audit.includes(needle),`G06 审计缺 H05 复核规则: ${needle}`);
});
