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

function stubInvoke(script) {
  const calls = [];
  const invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (script[cmd]) return script[cmd](args, calls);
    throw new Error(`unexpected ${cmd}`);
  };
  return { invoke, calls };
}

const preview = {
  available: true,
  targetModelId: "api-local",
  modelLabel: "自有文本",
  modelName: "text-demo",
  providerLabel: "OpenAI API",
  scope: "仅本次新问题，不含原对话、历史、任务、商户数据和附件",
};

test("panel is default closed and does not carry composer or history", () => {
  const html = renderOptInPanelHtml({
    open: false,
    providerId: "muse",
    uuid: "acc-1",
    preview: null,
    question: "",
    answer: "",
    error: "",
  });
  assert.match(html, /data-dr-optin-open/);
  assert.equal(html.includes("data-dr-optin-confirm"), false);
  assert.equal(html.includes("今晚库存"), false);
});

test("preview shows target model, provider, full new question and scope before confirm", async () => {
  const { invoke, calls } = stubInvoke({
    muse_own_api_takeover_preview: async () => preview,
  });
  const ctl = createOptInController({ invoke, projectId: "direct:muse:acc-1" });
  ctl.open();
  ctl.setQuestion("请只根据这句话回答：仓库还剩几箱？");
  await ctl.prepare();
  const view = ctl.view();
  assert.equal(view.preview.modelLabel, "自有文本");
  assert.equal(view.preview.providerLabel, "OpenAI API");
  assert.equal(view.question, "请只根据这句话回答：仓库还剩几箱？");
  assert.match(view.preview.scope, /不含原对话/);
  assert.equal(view.confirmVisible, true);
  assert.equal(calls.some((c) => c.cmd === "muse_own_api_takeover_execute"), false);
  assert.equal(calls.some((c) => c.cmd === "send_direct_message"), false);
});

test("click confirm grant then execute then read back; cancel and duplicate do not resend", async () => {
  let sends = 0;
  const { invoke, calls } = stubInvoke({
    muse_own_api_takeover_preview: async () => preview,
    muse_own_api_takeover_grant: async () => ({ action: "consent-recorded", reason: "已记录", sendCount: sends }),
    muse_own_api_takeover_execute: async (args) => {
      sends += 1;
      return { action: "sent", reason: "已按本次同意发送", text: `回读:${args.content}`, sendCount: sends };
    },
    muse_own_api_takeover_cancel: async () => ({ action: "block", reason: "已取消", sendCount: sends }),
  });
  const ctl = createOptInController({ invoke, projectId: "direct:muse:acc-1" });
  ctl.open();
  ctl.setQuestion("新问题甲");
  await ctl.prepare();
  await ctl.confirm();
  assert.equal(ctl.view().answer, "回读:新问题甲");
  assert.equal(sends, 1);
  await ctl.confirm();
  assert.equal(sends, 1);
  assert.match(ctl.view().error, /重复/);

  const ctl2 = createOptInController({ invoke, projectId: "direct:muse:acc-1" });
  ctl2.open();
  ctl2.setQuestion("新问题乙");
  await ctl2.prepare();
  await ctl2.cancel();
  await ctl2.confirm();
  assert.equal(sends, 1);
  assert.equal(calls.filter((c) => c.cmd === "muse_own_api_takeover_execute").length, 1);
});

test("failed execute does not retry and does not invent an answer", async () => {
  let sends = 0;
  const { invoke } = stubInvoke({
    muse_own_api_takeover_preview: async () => preview,
    muse_own_api_takeover_grant: async () => ({ action: "consent-recorded", reason: "已记录", sendCount: 0 }),
    muse_own_api_takeover_execute: async () => {
      sends += 1;
      return { action: "block", reason: "提交结果未确认，不重试", sendCount: sends };
    },
  });
  const ctl = createOptInController({ invoke, projectId: "direct:muse:acc-1" });
  ctl.open();
  ctl.setQuestion("新问题丙");
  await ctl.prepare();
  await ctl.confirm();
  assert.equal(sends, 1);
  assert.equal(ctl.view().answer, "");
  assert.match(ctl.view().error, /未确认/);
  await ctl.confirm();
  assert.equal(sends, 1);
  assert.equal(ctl.view().answer, "");
});

test("chat shell, iOS path, command registry and write permission are wired", () => {
  const main = fs.readFileSync(path.join(root, "../src/main.ts"), "utf8");
  assert.match(main, /prism-c24-dr-optin/);
  assert.match(main, /currentOptInHtml/);
  assert.match(main, /bindOptInPanel/);
  assert.match(main, /cfg.providerId === "muse" \? currentOptInHtml/);
  assert.match(main, /renderDirectChatShell/);
  const team = fs.readFileSync(path.join(root, "../src-tauri/src/session_manager/team_accounts.rs"), "utf8");
  assert.match(team, /muse_own_api_takeover_preview/);
  assert.match(team, /muse_own_api_takeover_grant/);
  assert.match(team, /muse_own_api_takeover_execute/);
  assert.match(team, /muse_own_api_takeover_cancel/);
  const caps = fs.readFileSync(path.join(root, "../src-tauri/capabilities/manager.json"), "utf8");
  assert.match(caps, /allow-muse-own-api-takeover-preview/);
  assert.match(caps, /allow-muse-own-api-takeover-cancel/);
  const lib = fs.readFileSync(path.join(root, "../src-tauri/src/lib.rs"), "utf8");
  assert.match(lib, /muse_own_api_takeover_preview/);
  assert.match(lib, /muse_own_api_takeover_cancel/);
  const rust = fs.readFileSync(path.join(root, "../src-tauri/src/session_manager/muse_own_api_takeover.rs"), "utf8");
  assert.match(rust, /require_team_project_access|verify_takeover_project/);
  assert.equal(rust.includes("account_authorized: actor != \"anonymous\""), true);
  assert.equal(/has_attachments,\s*$/m.test(rust) && rust.includes("business_write,"), false);
});
