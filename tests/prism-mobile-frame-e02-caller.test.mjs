import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".js") && context.parentURL) {
      try { return await nextResolve(specifier.replace(/\\.js$/, ".ts"), context); } catch {}
    }
    return nextResolve(specifier, context);
  }
`), pathToFileURL("./"));

const { mobileCollectSequence } = await import("../src/prism-mobile-collect.ts");
const { gateDesktopFrameAction } = await import("../src/prism-mobile-frame.ts");

const prelude = [{ status: "ok" }, { status: "ok" }];

test("E02 调用路径：mobileCollectSequence → applyFrameAction；desktop_mouse → gate_desktop_frame_action", () => {
  const collect = readFileSync(new URL("../src/prism-mobile-collect.ts", import.meta.url), "utf8");
  const rust = readFileSync(new URL("../src-tauri/src/desktop_tools.rs", import.meta.url), "utf8");
  assert.match(collect, /from "\.\/prism-mobile-frame\.js"/);
  assert.match(collect, /applyFrameAction/);
  assert.match(rust, /gate_desktop_frame_action\(args\)/);
  assert.match(rust, /旧帧点击被拒/);
});

test("E02 正例：当前公开帧可进入采集操作段", () => {
  const seq = mobileCollectSequence(
    prelude,
    { type: "act", at: 2, action: "open", frameVersion: 4, pageKind: "public", pageId: "home", connected: true },
    { type: "receipt", at: 3, evidenceRef: "ev-1" },
  );
  assert.equal(seq.status, "ok");
  assert.equal(gateDesktopFrameAction({
    frameVersion: 4, currentFrameVersion: 4, pageKind: "public", connected: true,
  }).status, "accepted");
});

test("E02 反例：旧帧、断线、隐私页均拒绝设备动作", () => {
  assert.equal(mobileCollectSequence(
    prelude,
    { type: "act", at: 2, action: "open", frameVersion: 3, currentFrameVersion: 4, pageKind: "public", pageId: "home", connected: true },
    { type: "receipt", at: 3, evidenceRef: "ev-1" },
  ).status, "rejected");
  assert.equal(gateDesktopFrameAction({
    frameVersion: 3, currentFrameVersion: 4, pageKind: "public", connected: true,
  }).status, "rejected");
  assert.equal(gateDesktopFrameAction({
    frameVersion: 4, currentFrameVersion: 4, pageKind: "public", connected: false,
  }).reason, "断线不重放");
  assert.equal(gateDesktopFrameAction({
    frameVersion: 4, currentFrameVersion: 4, pageKind: "privacy", connected: true,
  }).transmit, false);
});
