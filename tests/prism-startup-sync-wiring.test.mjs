import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// 多端同步启动契约：启动时既要注册实时通道也要触发初始云端拉取。
// 历史上 run_cloud_auto_pull 实现完整但启动路径从未调用——实时 ws 只推
// 增量事件，缺初始整包拉取会让多端状态滞后。本测试锁定接线不回退。
test("startup tasks trigger initial cloud auto pull, not only realtime registration", () => {
  const mod = readFileSync("src-tauri/src/session_manager/mod.rs", "utf8");
  const start = mod.indexOf("pub async fn run_startup_tasks");
  assert.ok(start >= 0, "run_startup_tasks exists");
  const body = mod.slice(start, start + 12000);
  assert.match(body, /sync_with_config/, "realtime engine registration present");
  assert.match(body, /run_cloud_auto_pull\(&app_pull, true\)/, "startup bundle pull must be triggered with is_startup=true");
});

test("resume path unchanged: focus-triggered pull with cooldown intact", () => {
  const lib = readFileSync("src-tauri/src/lib.rs", "utf8");
  assert.match(lib, /trigger_cloud_pull_on_resume\(&app_inner, 60_000\)/);
  const cloud = readFileSync("src-tauri/src/session_manager/cloud_sync.rs", "utf8");
  assert.match(cloud, /run_cloud_auto_pull\(&app_handle, false\)/);
  // startup/resume 配置门控均在 run_cloud_auto_pull 内部
  assert.match(cloud, /if is_startup && !cfg\.auto_pull_on_startup/);
  assert.match(cloud, /!cfg\.auto_pull_on_resume/);
  // 冲突未决时绝不自动拉取覆盖本地
  assert.match(cloud, /if !locked\.conflicts\.is_empty\(\) \{\s*return;/);
});
