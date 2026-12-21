import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gateDesktopDialogAction } from "../src/prism-chromium-dialog.ts";

test("E03 调用路径：desktop_mouse → gate_chromium_dialog_action；TS gateDesktopDialogAction → decideDialogAction", () => {
  const rust = readFileSync(new URL("../src-tauri/src/desktop_tools.rs", import.meta.url), "utf8");
  const ts = readFileSync(new URL("../src/prism-chromium-dialog.ts", import.meta.url), "utf8");
  assert.match(rust, /gate_chromium_dialog_action\(args\)/);
  assert.match(rust, /classify_chromium_dialog/);
  assert.match(ts, /export function gateDesktopDialogAction/);
  assert.match(ts, /decideDialogAction\(/);
});

test("E03 正例：已授权窗口确定取消可模拟交还", () => {
  const decision = gateDesktopDialogAction({
    dialogTitle: "xdg-open 外部应用",
    dialogButtons: ["取消", "打开"],
    latestFrame: true,
    authorizedWindow: true,
  });
  assert.equal(decision.action, "simulate_cancel_handback");
  assert.equal(decision.bypassApproval, false);
});

test("E03 反例：无画面、接管、未知、授权、扩权均停止设备点击", () => {
  assert.equal(gateDesktopDialogAction({ dialogTitle: "xdg-open", dialogButtons: ["取消"], latestFrame: false }).action, "stop");
  assert.equal(gateDesktopDialogAction({ dialogTitle: "xdg-open", dialogButtons: ["取消"], latestFrame: true, humanTakeover: true }).action, "stop");
  assert.equal(gateDesktopDialogAction({ dialogTitle: "系统提示", dialogButtons: ["取消"], latestFrame: true }).action, "stop");
  assert.equal(gateDesktopDialogAction({ dialogTitle: "需要授权", dialogButtons: ["取消"], latestFrame: true }).action, "stop");
  assert.equal(gateDesktopDialogAction({
    dialogTitle: "xdg-open", dialogButtons: ["取消"], latestFrame: true, privilegeExpand: true,
  }).action, "stop");
});
