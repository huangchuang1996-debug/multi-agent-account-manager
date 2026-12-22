import test from "node:test";
import assert from "node:assert/strict";
import { applyFrameAction, disconnectFrame } from "../src/prism-mobile-frame.ts";

const publicFrame = {
  frameVersion: 4,
  pageKind: "public",
  pageId: "shop-home",
  connected: true,
};

test("E02 当前公开帧点击并核对返回变化", () => {
  const result = applyFrameAction(
    publicFrame,
    { actionId: "a1", frameVersion: 4, kind: "click", target: "menu" },
    { frameVersion: 5, pageKind: "public", pageId: "shop-menu", connected: true },
  );
  assert.equal(result.status, "accepted");
  assert.equal(result.next.frameVersion, 5);
});

test("E02 旧帧点击被拒", () => {
  const result = applyFrameAction(
    publicFrame,
    { actionId: "a2", frameVersion: 3, kind: "click", target: "menu" },
    { frameVersion: 5, pageKind: "public", pageId: "shop-menu", connected: true },
  );
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "旧帧点击被拒");
});

test("E02 断线不重放", () => {
  const offline = disconnectFrame(publicFrame);
  const result = applyFrameAction(
    offline,
    { actionId: "a3", frameVersion: 4, kind: "click", target: "menu" },
    { frameVersion: 5, pageKind: "public", pageId: "shop-menu", connected: true },
  );
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "断线不重放");
  assert.equal(result.replay, false);
  assert.equal(result.transmit, false);
});

test("E02 隐私页面停传", () => {
  const privacy = { ...publicFrame, pageKind: "privacy", pageId: "account-secret" };
  const result = applyFrameAction(
    privacy,
    { actionId: "a4", frameVersion: 4, kind: "click", target: "ok" },
    { frameVersion: 5, pageKind: "privacy", pageId: "account-secret", connected: true },
  );
  assert.equal(result.status, "rejected");
  assert.equal(result.transmit, false);
});

test("E02 返回无变化不得当作成功", () => {
  const result = applyFrameAction(
    publicFrame,
    { actionId: "a5", frameVersion: 4, kind: "click", target: "menu" },
    { frameVersion: 4, pageKind: "public", pageId: "shop-home", connected: true },
  );
  assert.equal(result.status, "rejected");
});
