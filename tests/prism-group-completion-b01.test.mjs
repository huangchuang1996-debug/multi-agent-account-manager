import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";

const gitRepo = process.env.PRISM_TEST_GIT_REPO;
const gitRev = process.env.PRISM_TEST_REV || "HEAD";
function source(path) {
  if (gitRepo) {
    return execFileSync("git", ["-C", gitRepo, "show", `${gitRev}:${path}`], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
  }
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}
function rustFn(src, name) {
  const re = new RegExp(`fn\\s+${name}\\s*[(<]`);
  const match = re.exec(src);
  if (!match) return "";
  const open = src.indexOf("{", match.index);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(match.index, i + 1);
    }
  }
  return "";
}

function classifyLocalCliReference({text, exitCode, stderr}) {
  const deliveredText = text.trim() ? text : null;
  const detail = stderr.trim().slice(0, 240);
  if (exitCode !== 0) {
    const error = exitCode == null
      ? "本地 CLI 退出状态不明，未计完成"
      : detail
        ? `CLI 错误(${exitCode}): ${detail}`
        : `本地 CLI 退出码 ${exitCode}`;
    return {kind: "failed", deliveredText, error};
  }
  if (!text.trim()) {
    return {kind: "failed", deliveredText: null, error: detail || "本地 CLI 未输出有效内容"};
  }
  return {kind: "complete", text};
}

function chainOutcomeReference(messages, rootId) {
  const byParent = new Map();
  for (const m of messages) {
    if (!m.replyToId) continue;
    if (!byParent.has(m.replyToId)) byParent.set(m.replyToId, []);
    byParent.get(m.replyToId).push(m);
  }
  const root = messages.find(m => m.id === rootId);
  const texts = [];
  const failures = [];
  const queue = [root];
  const seen = new Set();
  while (queue.length) {
    const cur = queue.shift();
    if (!cur || seen.has(cur.id)) continue;
    seen.add(cur.id);
    if (["queued", "sending", "streaming", "waiting_approval"].includes(cur.status)) {
      return {kind: "pending"};
    }
    if (["error", "needs_auth"].includes(cur.status)) {
      failures.push(cur.error || (cur.status === "needs_auth" ? "成员授权未完成" : "成员执行失败"));
    }
    if (cur.status === "done" && cur.content.trim()) texts.push(cur.content);
    queue.push(...(byParent.get(cur.id) ?? []));
  }
  if (failures.length) return {kind: "failed", error: failures[0]};
  return {kind: "complete", text: texts.join("\n\n")};
}

const groupTransport = source("src-tauri/src/group_transport.rs");
const groupExecution = source("src-tauri/src/session_manager/group_execution.rs");
const groupChat = source("src-tauri/src/session_manager/group_chat.rs");

test("G7P 反向夹具：CLI 交付「收到」但退出 255，执行终态必须失败且保留送达文本", () => {
  assert.deepEqual(
    classifyLocalCliReference({text: "收到", exitCode: 255, stderr: "fatal"}),
    {kind: "failed", deliveredText: "收到", error: "CLI 错误(255): fatal"},
  );
  assert.deepEqual(
    classifyLocalCliReference({text: "收到", exitCode: 255, stderr: ""}),
    {kind: "failed", deliveredText: "收到", error: "本地 CLI 退出码 255"},
  );
});

test("正向夹具：CLI 退出 0 且有正文才算完成；空输出或退出状态未知不得计完成", () => {
  assert.deepEqual(
    classifyLocalCliReference({text: "完成", exitCode: 0, stderr: ""}),
    {kind: "complete", text: "完成"},
  );
  assert.equal(
    classifyLocalCliReference({text: "", exitCode: 0, stderr: ""}).error,
    "本地 CLI 未输出有效内容",
  );
  assert.deepEqual(
    classifyLocalCliReference({text: "收到", exitCode: null, stderr: ""}),
    {kind: "failed", deliveredText: "收到", error: "本地 CLI 退出状态不明，未计完成"},
  );
});

test("G7P 链式回执反向夹具：根消息「收到」后随执行失败时，完成文本不可按成功消费", () => {
  const outcome = chainOutcomeReference([
    {id: "root", status: "done", content: "收到"},
    {id: "follow", replyToId: "root", status: "error", error: "本地 CLI 退出码 255", content: ""},
  ], "root");
  assert.deepEqual(outcome, {kind: "failed", error: "本地 CLI 退出码 255"});
});

test("链式回执正向夹具：全部完成才聚合文本；活动分支仍判未决", () => {
  assert.deepEqual(chainOutcomeReference([
    {id: "root", status: "done", content: "初稿"},
    {id: "follow", replyToId: "root", status: "done", content: "终稿"},
  ], "root"), {kind: "complete", text: "初稿\n\n终稿"});
  assert.deepEqual(chainOutcomeReference([
    {id: "root", status: "done", content: "收到"},
    {id: "follow", replyToId: "root", status: "streaming", content: "处理中"},
  ], "root"), {kind: "pending"});
});

test("生产代码接线：送达文本与执行终态分离，链式失败覆盖先前送达", () => {
  const terminalFn = rustFn(groupTransport, "terminal_error");
  assert.match(terminalFn, /Some\(0\)\s*=>\s*None/);
  assert.match(terminalFn, /Some\(code\)/);
  assert.match(terminalFn, /None\s*=>\s*Some/);

  const cliFn = rustFn(groupTransport, "execute_local_cli_turn_with_terminal");
  assert.match(cliFn, /LocalCliTurnOutcome\s*\{/);
  assert.doesNotMatch(cliFn, /code != 0 && final_out\.is_empty/);
  assert.doesNotMatch(cliFn, /Ok\(final_out\)/);

  const classifyFn = rustFn(groupExecution, "classify_local_cli_turn");
  assert.match(classifyFn, /terminal_error\(\)/);
  assert.match(classifyFn, /delivered_text/);
  assert.match(classifyFn, /ExternalTurnCompletion::Complete/);

  const execFn = rustFn(groupExecution, "execute_external_member_turn");
  assert.match(execFn, /execute_local_cli_turn_with_terminal/);
  assert.match(execFn, /classify_local_cli_turn/);
  assert.match(execFn, /ExternalTurnCompletion::Failed\s*\{[\s\S]*?error,[\s\S]*?delivered_text,?[\s\S]*?\}/);
  assert.match(execFn, /GroupReplyStatus::Error/);
  assert.match(execFn, /delivered_clean/);

  const innerFn = rustFn(groupExecution, "run_group_member_turn_inner");
  const terminalReturns = innerFn.match(/if followup_res\.is_some\(\) \{\s*return followup_res;\s*\}\s*return None;/g) ?? [];
  assert.equal(terminalReturns.length, 2, "笔记与桌面 follow-up 失败都不得回落消费原始 ack");

  const chainFn = rustFn(groupChat, "group_reply_chain_outcome");
  assert.match(chainFn, /GroupReplyChainOutcome::Pending/);
  assert.match(chainFn, /GroupReplyStatus::Error/);
  assert.match(chainFn, /GroupReplyStatus::NeedsAuth/);
  assert.match(chainFn, /GroupReplyChainOutcome::Failed/);
  assert.match(chainFn, /GroupReplyChainOutcome::Complete/);

  const commanderFn = rustFn(groupChat, "commander_worker_results");
  assert.match(commanderFn, /group_reply_chain_outcome/);
  assert.match(commanderFn, /GroupReplyChainOutcome::Failed\(error\)\s*=>\s*Err\(error\)/);
  assert.doesNotMatch(commanderFn, /message\.status == GroupReplyStatus::Done/);

  const continueFn = rustFn(groupChat, "continue_group_commander");
  assert.match(continueFn, /group_reply_chain_outcome/);
  assert.match(continueFn, /GroupReplyChainOutcome::Pending/);
  assert.match(continueFn, /GroupReplyChainOutcome::Failed\(error\)/);

  const resumeFn = rustFn(groupChat, "resume_group_workflow_after_recovery");
  assert.match(resumeFn, /group_reply_chain_outcome/);
  assert.match(resumeFn, /ResumeWorkflow::Hold/);
});
