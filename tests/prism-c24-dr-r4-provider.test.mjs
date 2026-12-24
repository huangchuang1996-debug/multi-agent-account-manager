import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createOptInController,
  renderOptInPanelHtml,
} from "../src/prism-c24-dr-optin.ts";

const root = path.dirname(fileURLToPath(import.meta.url));

test("preview shows parsed host and model, never hardcoded OpenAI API or secrets", () => {
  const html = renderOptInPanelHtml({
    open: true,
    providerId: "muse",
    uuid: "acc-1",
    preview: {
      available: true,
      targetModelId: "api-local",
      modelLabel: "自有文本",
      modelName: "text-demo",
      providerLabel: "api.example.invalid",
      serviceHost: "api.example.invalid",
      configFingerprint: "api-local|api.example.invalid|text-demo",
      scope: "仅本次新问题，不含原对话、历史、任务、商户数据和附件",
    },
    question: "新问题",
    answer: "",
    error: "",
  });
  assert.match(html, /api\.example\.invalid/);
  assert.match(html, /text-demo/);
  assert.equal(html.includes("OpenAI API"), false);
  assert.equal(html.includes("sk-"), false);
  assert.equal(html.includes("/chat/completions"), false);
  assert.equal(html.includes("apiKey"), false);
});

test("cancel and failure use backend stage text; retry needs a new confirm", async () => {
  const calls = [];
  const invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "muse_own_api_takeover_preview") {
      return {
        available: true,
        targetModelId: "api-local",
        modelLabel: "自有文本",
        modelName: "text-demo",
        providerLabel: "api.example.invalid",
        serviceHost: "api.example.invalid",
        configFingerprint: "fp-1",
        scope: "仅本次新问题",
      };
    }
    if (cmd === "muse_own_api_takeover_grant") return { action: "consent-recorded", reason: "已记录本次转交同意，尚未发送" };
    if (cmd === "muse_own_api_takeover_execute") return { action: "block", reason: "提交结果未确认，不重试" };
    if (cmd === "muse_own_api_takeover_cancel") return { action: "block", reason: "发送中，不能声称未外传", sendCount: 1 };
    throw new Error(cmd);
  };
  const ctl = createOptInController({ invoke, projectId: "direct:muse:acc-1" });
  ctl.open();
  ctl.setQuestion("新问题");
  await ctl.prepare();
  await ctl.confirm();
  assert.match(ctl.view().error, /未确认/);
  await ctl.cancel();
  assert.match(ctl.view().error + ctl.view().answer, /发送中|未确认|已完成|已取消/);
  assert.equal(calls.filter((c) => c.cmd === "muse_own_api_takeover_execute").length, 1);
  await ctl.confirm();
  assert.equal(calls.filter((c) => c.cmd === "muse_own_api_takeover_execute").length, 1);
});

test("chat UI calls the Rust preview grant execute cancel commands", () => {
  const main = fs.readFileSync(path.join(root, "../src/main.ts"), "utf8");
  const optin = fs.readFileSync(path.join(root, "../src/prism-c24-dr-optin.ts"), "utf8");
  const lib = fs.readFileSync(path.join(root, "../src-tauri/src/lib.rs"), "utf8");
  for (const cmd of [
    "muse_own_api_takeover_preview",
    "muse_own_api_takeover_grant",
    "muse_own_api_takeover_execute",
    "muse_own_api_takeover_cancel",
  ]) {
    assert.match(optin, new RegExp(cmd));
    assert.match(lib, new RegExp(cmd));
  }
  assert.match(main, /bindOptInPanel/);
  assert.match(main, /invoke,/);
  const rust = fs.readFileSync(path.join(root, "../src-tauri/src/session_manager/muse_own_api_takeover.rs"), "utf8");
  assert.equal(rust.includes('provider_label: "OpenAI API"'), false);
  assert.match(rust, /safe_service_host|service_host/);
  assert.match(rust, /agent_config_fingerprint|configFingerprint/);
  assert.equal(rust.includes('已取消，未外传'), false);
});

test("model center is reachable without a Muse account", () => {
  const main = fs.readFileSync(path.join(root, "../src/main.ts"), "utf8");
  assert.match(main, /data-open-model-center/);
  assert.match(main, /prism-connect/);
  const office = fs.readFileSync(path.join(root, "../src/prism-office.ts"), "utf8");
  assert.match(office, /renderModelCenter/);
});
