import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  createTakeoverRuntime,
  classifyMuseFailure,
} from "../src/prism-c24-dr-takeover.ts";

const root = path.dirname(fileURLToPath(import.meta.url));

function runtimeWithCounter() {
  const sends = [];
  const runtime = createTakeoverRuntime({
    async send(payload) {
      sends.push(payload);
      return { text: `echo:${payload.content}` };
    },
  });
  return { runtime, sends };
}

const base = {
  requestId: "req-1",
  actorId: "user-a",
  projectId: "proj-a",
  content: "今晚库存怎么看",
  targetModelId: "api-local",
  configuredModelIds: ["api-local", "api-other"],
  accountAuthorized: true,
  textOnly: true,
  hasAttachments: false,
  businessWrite: false,
  backgroundMessage: false,
  merchantData: false,
  taskForward: false,
};

test("default closed: muse auth failure only prompts and does not send", async () => {
  const { runtime, sends } = runtimeWithCounter();
  runtime.beginRequest(base);
  runtime.markSubmitAttempted(base.requestId);
  const result = await runtime.handleMuseFailure({
    ...base,
    failureMessage: "Muse 登录已过期",
  });
  assert.equal(result.action, "prompt");
  assert.equal(result.autoSent, false);
  assert.equal(sends.length, 0);
  assert.equal(runtime.sendCount(), 0);
});

test("admin identity and selected model are not consent", async () => {
  const { runtime, sends } = runtimeWithCounter();
  runtime.beginRequest(base);
  const result = await runtime.executeConsentedTakeover({
    ...base,
    admin: true,
    userSelectedModelId: "api-local",
  });
  assert.equal(result.action, "prompt");
  assert.match(result.reason, /同意/);
  assert.equal(sends.length, 0);
});

test("explicit consent for this request sends once", async () => {
  const { runtime, sends } = runtimeWithCounter();
  runtime.beginRequest({ ...base, requestId: "req-new" });
  runtime.grantConsent({
    requestId: "req-new",
    actorId: base.actorId,
    projectId: base.projectId,
    content: base.content,
    targetModelId: base.targetModelId,
  });
  const result = await runtime.executeConsentedTakeover({ ...base, requestId: "req-new" });
  assert.equal(result.action, "sent");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].content, base.content);
  assert.equal(sends[0].targetModelId, "api-local");
});

test("consent dies when target, content, user or project changes", async () => {
  const { runtime, sends } = runtimeWithCounter();
  runtime.beginRequest({ ...base, requestId: "req-scope" });
  runtime.grantConsent({
    requestId: "req-scope",
    actorId: base.actorId,
    projectId: base.projectId,
    content: base.content,
    targetModelId: "api-local",
  });
  for (const change of [
    { targetModelId: "api-other" },
    { content: "换了一句" },
    { actorId: "user-b" },
    { projectId: "proj-b" },
  ]) {
    const result = await runtime.executeConsentedTakeover({
      ...base,
      requestId: "req-scope",
      ...change,
    });
    assert.equal(result.action, "prompt");
    assert.equal(sends.length, 0);
  }
});

test("duplicate and concurrent duplicate send at most once", async () => {
  const { runtime, sends } = runtimeWithCounter();
  runtime.beginRequest({ ...base, requestId: "req-dup" });
  runtime.grantConsent({
    requestId: "req-dup",
    actorId: base.actorId,
    projectId: base.projectId,
    content: base.content,
    targetModelId: base.targetModelId,
  });
  const [a, b] = await Promise.all([
    runtime.executeConsentedTakeover({ ...base, requestId: "req-dup" }),
    runtime.executeConsentedTakeover({ ...base, requestId: "req-dup" }),
  ]);
  const again = await runtime.executeConsentedTakeover({ ...base, requestId: "req-dup" });
  assert.equal(sends.length, 1);
  assert.equal([a.action, b.action].filter((x) => x === "sent").length, 1);
  assert.equal(again.action, "block");
  assert.match(again.reason, /重复/);
});

test("unconfirmed is judged before recovery and is never retried or replayed", async () => {
  const { runtime, sends } = runtimeWithCounter();
  runtime.beginRequest({ ...base, requestId: "req-unk" });
  runtime.markSubmitAttempted("req-unk");
  runtime.markUnconfirmed("req-unk");
  runtime.grantConsent({
    requestId: "req-unk",
    actorId: base.actorId,
    projectId: base.projectId,
    content: base.content,
    targetModelId: base.targetModelId,
  });
  const blocked = await runtime.executeConsentedTakeover({
    ...base,
    requestId: "req-unk",
    museRecovered: true,
  });
  assert.equal(blocked.action, "block");
  assert.match(blocked.reason, /未确认/);
  assert.equal(sends.length, 0);
  runtime.markRecovered("req-unk");
  const after = await runtime.executeConsentedTakeover({
    ...base,
    requestId: "req-unk",
    museRecovered: true,
  });
  assert.equal(after.action, "block");
  assert.equal(sends.length, 0);
});

test("cancel, missing account auth, attachments, and background payloads do not send", async () => {
  const { runtime, sends } = runtimeWithCounter();
  runtime.beginRequest({ ...base, requestId: "req-cancel" });
  runtime.grantConsent({
    requestId: "req-cancel",
    actorId: base.actorId,
    projectId: base.projectId,
    content: base.content,
    targetModelId: base.targetModelId,
  });
  runtime.cancel("req-cancel");
  assert.equal((await runtime.executeConsentedTakeover({ ...base, requestId: "req-cancel" })).action, "block");

  runtime.beginRequest({ ...base, requestId: "req-auth" });
  runtime.grantConsent({
    requestId: "req-auth",
    actorId: base.actorId,
    projectId: base.projectId,
    content: base.content,
    targetModelId: base.targetModelId,
  });
  assert.equal(
    (await runtime.executeConsentedTakeover({ ...base, requestId: "req-auth", accountAuthorized: false })).action,
    "block",
  );

  runtime.beginRequest({ ...base, requestId: "req-file" });
  runtime.grantConsent({
    requestId: "req-file",
    actorId: base.actorId,
    projectId: base.projectId,
    content: base.content,
    targetModelId: base.targetModelId,
  });
  assert.equal(
    (await runtime.executeConsentedTakeover({
      ...base,
      requestId: "req-file",
      hasAttachments: true,
      textOnly: false,
    })).action,
    "block",
  );

  for (const flag of ["businessWrite", "backgroundMessage", "merchantData", "taskForward"]) {
    const id = `req-${flag}`;
    runtime.beginRequest({ ...base, requestId: id });
    runtime.grantConsent({
      requestId: id,
      actorId: base.actorId,
      projectId: base.projectId,
      content: base.content,
      targetModelId: base.targetModelId,
    });
    assert.equal((await runtime.executeConsentedTakeover({ ...base, requestId: id, [flag]: true })).action, "block");
  }
  assert.equal(sends.length, 0);
});

test("single-account login expiry is not treated as full-line outage", () => {
  assert.equal(classifyMuseFailure("Muse 登录已过期"), "account-auth");
  assert.equal(classifyMuseFailure("缺少 Muse 登录 Cookie"), "account-auth");
  assert.notEqual(classifyMuseFailure("Muse 登录已过期"), "line-down");
});

test("direct chat source does not auto consult or hardcode duplicate flags", () => {
  const src = fs.readFileSync(path.join(root, "../src-tauri/src/session_manager/direct_chat.rs"), "utf8");
  assert.equal(src.includes("model_center::consult"), false);
  assert.equal(/submission_unconfirmed:\s*false/.test(src), false);
  assert.equal(/duplicate_submit:\s*false/.test(src), false);
  assert.match(src, /muse_own_api_takeover/);
  assert.match(src, /prompt_after_muse_failure/);
  const rust = fs.readFileSync(path.join(root, "../src-tauri/src/session_manager/muse_own_api_takeover.rs"), "utf8");
  assert.match(rust, /muse_own_api_takeover_grant/);
  assert.match(rust, /muse_own_api_takeover_execute/);
  assert.equal(/submission_unconfirmed:\s*false/.test(rust), false);
  assert.equal(/duplicate_submit:\s*false/.test(rust), false);
});
