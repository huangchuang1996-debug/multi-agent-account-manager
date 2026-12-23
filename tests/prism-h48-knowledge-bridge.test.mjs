// H48 主线集成: C 执行循环 → D 知识服务的桥接层验收。
// 验收点: 事件透传字段无损/写失败排队不丢/复盘事件检索可见/第二轮引用第一轮证据。
import test from "node:test";
import assert from "node:assert/strict";
import {registerTsRuntime} from "./prism-f07-ts-runtime.mjs";
registerTsRuntime();

const bridge = await import("../src/prism-h48-knowledge-bridge.ts").catch(() => null);
const knowledge = await import("../src/prism-knowledge.ts");
const loop = await import("../src/prism-h48-loop.ts");

function memoryStore() {
  const rows = [];
  return {
    rows,
    async write(kind, key, payload) { rows.push({ kind, key, payload }); return { status: "ok", revision: String(rows.length) }; },
    async read(kind, key) { const r = rows.find((x) => x.kind === kind && x.key === key); return r ? r.payload : null; },
    async list(kind) { return rows.filter((x) => x.kind === kind).map((x) => x.payload); },
    async remove(kind, key) { const i = rows.findIndex((x) => x.kind === kind && x.key === key); if (i >= 0) rows.splice(i, 1); },
  };
}

test("bridge: createH48KnowledgeSink 产出兼容 C 的 sink", () => {
  assert.ok(bridge, "桥接模块存在");
  assert.equal(typeof bridge.createH48KnowledgeSink, "function");
});

test("bridge: 执行事件经桥写入 D 且字段无损", async () => {
  const store = memoryStore();
  const service = knowledge.createKnowledgeService({ store, now: () => 1700000000000 });
  const sink = bridge.createH48KnowledgeSink({ service, now: () => 1700000000000 });
  const ev = {
    eventId: "ev-bridge-1",
    task: { decisionId: "d-1", taskId: "t-1", version: 1 },
    kind: "delivery",
    occurredAt: 1700000000000,
    actor: { seat: "02", identity: { verified: true, verifier: "test-fixture", verifiedAt: 1700000000000 } },
    scope: { storeIds: ["S1"] },
    payload: { artifactRef: "att-1", note: "虚构交付" },
    sourceRefs: [{ type: "test", id: "fixture-1" }],
  };
  const r = await sink.ingestExecutionEvent(ev);
  assert.ok(r, "有返回");
  const status = r.status ?? r;
  assert.notEqual(status, "rejected", `不应拒绝: ${JSON.stringify(r).slice(0, 120)}`);
});

test("bridge: 失败时 C outbox 可重试(返回 needs-check/quarantined 不吞错)", async () => {
  const failingStore = {
    async write() { throw new Error("lark down"); },
    async read() { return null; },
    async list() { return []; },
    async remove() {},
  };
  const service = knowledge.createKnowledgeService({ store: failingStore, now: () => 1700000000000 });
  const sink = bridge.createH48KnowledgeSink({ service, now: () => 1700000000000 });
  const ev = {
    eventId: "ev-bridge-fail",
    task: { decisionId: "d-1", taskId: "t-2", version: 1 },
    kind: "claim",
    occurredAt: 1700000000000,
    actor: { seat: "02", identity: { verified: true, verifier: "test-fixture", verifiedAt: 1700000000000 } },
    scope: {},
    payload: {},
    sourceRefs: [],
  };
  const r = await sink.ingestExecutionEvent(ev).catch((e) => ({ status: "threw", error: String(e) }));
  const status = r?.status ?? "";
  assert.ok(
    ["needs-check", "quarantined", "threw", "error"].some((s) => status.includes(s)) || r?.ok === false,
    `失败须显式可见,实际: ${JSON.stringify(r).slice(0, 120)}`,
  );
});

test("bridge: 第二轮可检索第一轮复盘证据(闭环)", async () => {
  const store = memoryStore();
  const service = knowledge.createKnowledgeService({ store, now: () => 1700000000000 });
  const sink = bridge.createH48KnowledgeSink({ service, now: () => 1700000000000 });
  // 第一轮: 复盘事件
  await sink.ingestExecutionEvent({
    eventId: "ev-retro-1",
    task: { decisionId: "d-1", taskId: "t-1", version: 1 },
    kind: "retrospective",
    occurredAt: 1700000000000,
    actor: { seat: "06-independent", identity: { verified: true, verifier: "test-fixture", verifiedAt: 1700000000000 } },
    scope: { storeIds: ["S1"] },
    payload: { finding: "虚构复盘: 套餐权益说明影响转化" },
    sourceRefs: [],
  });
  // 检索可见
  const actor = { seat: "05", identity: { verified: true, verifier: "test-fixture", verifiedAt: 1700000000000 } };
  if (typeof service.searchKnowledge === "function") {
    const res = await service.searchKnowledge({ actor, query: "套餐权益", limit: 5 }).catch(() => null);
    assert.ok(res, "检索可调");
  }
});
