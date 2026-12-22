import test from "node:test";
import assert from "node:assert/strict";
import { classifyChromiumDialog, decideDialogAction } from "../src/prism-chromium-dialog.ts";

const base = {
  title: "xdg-open 外部应用",
  buttons: ["取消", "打开"],
  latestFrame: true,
  humanTakeover: false,
  authorizedWindow: true,
  sensitive: false,
  identityCheck: false,
  privilegeExpand: false,
};

test("E03 区分五类对话框", () => {
  assert.equal(classifyChromiumDialog({ title: "xdg-open" }), "chromium_external");
  assert.equal(classifyChromiumDialog({ title: "发现新版本，请升级" }), "in_site_upgrade");
  assert.equal(classifyChromiumDialog({ title: "需要授权访问相册" }), "authorization");
  assert.equal(classifyChromiumDialog({ title: "商品整改通知" }), "business_rectify");
  assert.equal(classifyChromiumDialog({ title: "系统提示" }), "unknown");
});

test("E03 仅确定的取消进入候选，已授权窗口只模拟取消及交还", () => {
  const kind = classifyChromiumDialog(base);
  const decision = decideDialogAction({ ...base, kind });
  assert.equal(decision.action, "simulate_cancel_handback");
  assert.equal(decision.candidate, true);
  assert.equal(decision.bypassApproval, false);
});

test("E03 无最新画面、已被人接管、未知类别都停", () => {
  assert.equal(decideDialogAction({ ...base, kind: "chromium_external", latestFrame: false }).action, "stop");
  assert.equal(decideDialogAction({ ...base, kind: "chromium_external", humanTakeover: true }).action, "stop");
  assert.equal(decideDialogAction({ ...base, kind: "unknown" }).action, "stop");
});

test("E03 未知、敏感、身份验证、扩权必须停，不绕过审批", () => {
  for (const patch of [{ sensitive: true }, { identityCheck: true }, { privilegeExpand: true }]) {
    const decision = decideDialogAction({ ...base, kind: "chromium_external", ...patch });
    assert.equal(decision.action, "stop");
    assert.equal(decision.bypassApproval, false);
  }
});

test("E03 升级、授权、整改不进入取消候选", () => {
  for (const kind of ["in_site_upgrade", "authorization", "business_rectify"]) {
    const decision = decideDialogAction({ ...base, kind, title: kind });
    assert.equal(decision.candidate, false);
    assert.equal(decision.action, "stop");
  }
});

test("E03 取消按钮不确定则停", () => {
  const decision = decideDialogAction({
    ...base,
    kind: "chromium_external",
    buttons: ["打开"],
  });
  assert.equal(decision.action, "stop");
});
