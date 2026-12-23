import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// 01 邮件协作单机械化台账契约：
// - 多单持久化：全部订单按编号持久，跨重启完整恢复（不是只有最后一单）
// - 迟到错单去重：同编号同内容迟到重复=幂等；同编号不同内容=错单明示冲突，禁静默覆盖
// - 回执匹配：严格按编号，未知编号入孤儿记录诚实存证，禁错配到别的单
// - 两独立进程同步回放：合并确定性与顺序无关，阶段单调不回退，冲突显式存证
const bundle = await build({
  entryPoints: ["src/prism-mail-ledger.ts"],
  bundle: true, write: false, platform: "node", format: "esm",
});
const mod = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    _map: map,
  };
}

const scope = { ownerKey: "owner", deviceId: "084-mac", uuid: "conv-1" };
const orderA = {
  id: "PRISM-CHAT-A1B2C3D4-E5F6", muse: "ops@muse.ai", dot: "whale@dotmail.com",
  follow: false, brief: "请核对本周曝光图", stage: "draft", createdAt: 1000,
};
const orderB = {
  id: "PRISM-ART-B2C3D4E5-F6A1", muse: "ops@muse.ai", dot: "whale@dotmail.com",
  follow: false, brief: "出一张门店海报原图", stage: "draft", createdAt: 2000,
};

test("multi-order persistence: all orders survive write/read roundtrip across restart", () => {
  const storage = memStorage();
  const key = "ledger";
  let ledger = mod.emptyMailLedger(1000);
  const r1 = mod.upsertMailOrder(ledger, { ...orderA, ...scope }, 1000);
  assert.equal(r1.outcome, "added");
  const r2 = mod.upsertMailOrder(r1.ledger, { ...orderB, ...scope }, 2000);
  assert.equal(r2.outcome, "added");
  assert.equal(mod.writeMailLedger(storage, key, r2.ledger, 3000).status, "accepted");

  // 重启语义：全新读取——两单都必须在场，不是只有最后一单
  const restored = mod.readMailLedger(storage, key);
  assert.equal(restored.status, "accepted");
  const ids = restored.ledger.orders.map((o) => o.id).sort();
  assert.deepEqual(ids, [orderA.id, orderB.id].sort(), "both orders persisted, not just the last");
});

test("late duplicate same order dedups idempotently; wrong-order collision is explicit conflict", () => {
  let ledger = mod.emptyMailLedger(1000);
  ledger = mod.upsertMailOrder(ledger, { ...orderA, ...scope }, 1000).ledger;
  ledger = mod.markMailOrderSent(ledger, orderA.id, 1500).ledger;

  // 迟到重复：同编号同指纹——幂等去重，不新增不改证据
  const dup = mod.upsertMailOrder(ledger, { ...orderA, ...scope, stage: "draft" }, 9000);
  assert.equal(dup.outcome, "dedup", "late duplicate of the same order dedups");
  assert.equal(dup.ledger.orders.length, 1, "no duplicate record");
  assert.equal(dup.ledger.orders[0].stage, "sent", "late replay must not regress sent back to draft");

  // 错单：同编号不同内容——明示冲突，原单证据不得被覆盖
  const wrong = mod.upsertMailOrder(ledger, { ...orderA, ...scope, brief: "完全不同的内容" }, 9500);
  assert.equal(wrong.outcome, "conflict", "same id with different content is a wrong-order conflict");
  assert.equal(wrong.ledger.orders[0].brief, orderA.brief, "original content preserved, no silent overwrite");
  assert.ok((wrong.ledger.conflicts ?? []).length >= 1, "conflict explicitly recorded");
});

test("monotonic stages: draft->sent, repeated sent idempotent, regression rejected", () => {
  let ledger = mod.emptyMailLedger(1000);
  ledger = mod.upsertMailOrder(ledger, { ...orderA, ...scope }, 1000).ledger;
  const sent = mod.markMailOrderSent(ledger, orderA.id, 1500);
  assert.equal(sent.outcome, "sent");
  assert.ok(sent.ledger.orders[0].sentAt > 0);
  const again = mod.markMailOrderSent(sent.ledger, orderA.id, 1600);
  assert.equal(again.outcome, "dedup", "duplicate sent marking is idempotent");
  assert.equal(again.ledger.orders[0].sentAt, 1500, "first sent evidence kept");
  const missing = mod.markMailOrderSent(sent.ledger, "PRISM-CHAT-00000000-0000", 1700);
  assert.equal(missing.outcome, "unknown", "unknown order cannot be marked");
});

test("receipt matching: exact id replied with evidence; duplicate idempotent; unknown orphaned", () => {
  let ledger = mod.emptyMailLedger(1000);
  ledger = mod.upsertMailOrder(ledger, { ...orderA, ...scope }, 1000).ledger;
  ledger = mod.upsertMailOrder(ledger, { ...orderB, ...scope }, 2000).ledger;
  ledger = mod.markMailOrderSent(ledger, orderA.id, 1500).ledger;

  const matched = mod.matchMailReceipt(ledger, orderA.id, "回信：图片已生成，附件 sha256…", 5000);
  assert.equal(matched.outcome, "replied");
  assert.equal(matched.ledger.orders[0].stage, "replied");
  assert.match(matched.ledger.orders[0].replyEvidence ?? "", /图片已生成/);
  // B 单不受影响——回执严格按编号，不得错配
  assert.equal(matched.ledger.orders[1].stage, "draft", "receipt must not misattach to the wrong order");

  const dupReceipt = mod.matchMailReceipt(matched.ledger, orderA.id, "重复到达的同一回信", 6000);
  assert.equal(dupReceipt.outcome, "dedup", "late duplicate receipt idempotent");
  assert.match(dupReceipt.ledger.orders[0].replyEvidence ?? "", /图片已生成/, "first evidence not overwritten");

  const orphan = mod.matchMailReceipt(dupReceipt.ledger, "PRISM-ART-99999999-9999", "无主回信", 7000);
  assert.equal(orphan.outcome, "orphaned", "unknown id honestly orphaned");
  assert.equal(orphan.ledger.orphans.length, 1);
  assert.equal(orphan.ledger.orphans[0].orderId, "PRISM-ART-99999999-9999");
});

test("two independent processes sync replay: deterministic merge, order-independent, monotonic", () => {
  // 进程 A：orderA 发出并收到回复；进程 B：orderB 发出——双方独立演进
  let a = mod.emptyMailLedger(1000);
  a = mod.upsertMailOrder(a, { ...orderA, ...scope }, 1000).ledger;
  a = mod.markMailOrderSent(a, orderA.id, 1500).ledger;
  a = mod.matchMailReceipt(a, orderA.id, "A 进程收到的回复", 5000).ledger;

  let b = mod.emptyMailLedger(900);
  b = mod.upsertMailOrder(b, { ...orderB, ...scope }, 2000).ledger;
  b = mod.markMailOrderSent(b, orderB.id, 2500).ledger;
  // B 也独立见到了 orderA 的草稿态（同步延迟只带到早期快照）
  b = mod.upsertMailOrder(b, { ...orderA, ...scope }, 1100).ledger;

  const ab = mod.mergeMailLedgers(a, b, 8000);
  const ba = mod.mergeMailLedgers(b, a, 8000);
  assert.deepEqual(
    JSON.parse(JSON.stringify(ab.ledger.orders)), JSON.parse(JSON.stringify(ba.ledger.orders)),
    "merge must be deterministic regardless of argument order",
  );
  const merged = ab.ledger;
  assert.equal(merged.orders.length, 2, "union of both processes' orders");
  const oa = merged.orders.find((o) => o.id === orderA.id);
  assert.equal(oa.stage, "replied", "furthest stage wins; stale snapshot must not regress");
  assert.match(oa.replyEvidence ?? "", /A 进程/);
  const ob = merged.orders.find((o) => o.id === orderB.id);
  assert.equal(ob.stage, "sent", "B-side progress preserved");
});

test("scanMessagesForReceipts: order ids in chat text matched; late reply after restart lands", () => {
  const storage = memStorage();
  const key = "ledger";
  let ledger = mod.emptyMailLedger(1000);
  ledger = mod.upsertMailOrder(ledger, { ...orderA, ...scope }, 1000).ledger;
  ledger = mod.markMailOrderSent(ledger, orderA.id, 1500).ledger;
  mod.writeMailLedger(storage, key, ledger, 1600);

  // 重启后迟到回复到达：扫描消息文本按编号匹配
  const restored = mod.readMailLedger(storage, key).ledger;
  const messages = [
    { id: "m1", text: `01 回传编号 ${orderA.id}，完整回复：原图已完成`, at: 9000 },
    { id: "m2", text: "无关闲聊内容", at: 9001 },
    { id: "m3", text: "编号 PRISM-CHAT-FFFFFFFF-FFFF 的陌生素材", at: 9002 },
  ];
  const scan = mod.scanMessagesForReceipts(restored, messages, 9100);
  assert.equal(scan.matched.length, 1);
  assert.equal(scan.matched[0], orderA.id);
  const oa = scan.ledger.orders.find((o) => o.id === orderA.id);
  assert.equal(oa.stage, "replied", "late reply matched after restart");
  assert.equal(scan.ledger.orphans.length, 1, "unknown id honestly orphaned, not misattached");
  assert.equal(scan.ledger.orphans[0].orderId, "PRISM-CHAT-FFFFFFFF-FFFF");

  // 幂等：重复扫描同一批消息不产生重复回执/孤儿
  const rescan = mod.scanMessagesForReceipts(scan.ledger, messages, 9200);
  assert.equal(rescan.matched.length, 0, "rescan dedups already-matched receipts");
  assert.equal(rescan.ledger.orphans.length, 1, "orphan not duplicated");
});

test("legacy :last migration imports prior sent order into the ledger once", () => {
  const storage = memStorage();
  const key = "ledger";
  // 旧格式遗留：只有 :last 单槽
  storage.setItem(key + ":last", JSON.stringify({ id: orderA.id, muse: orderA.muse, dot: orderA.dot, stage: "sent" }));
  const migrated = mod.migrateLegacyMailSlot(storage, key, scope, 5000);
  assert.equal(migrated.outcome, "migrated");
  const restored = mod.readMailLedger(storage, key);
  assert.equal(restored.ledger.orders.length, 1);
  assert.equal(restored.ledger.orders[0].id, orderA.id);
  assert.equal(restored.ledger.orders[0].stage, "sent");
  // 幂等：二次迁移不重复
  const again = mod.migrateLegacyMailSlot(storage, key, scope, 6000);
  assert.equal(again.outcome, "dedup");
  assert.equal(mod.readMailLedger(storage, key).ledger.orders.length, 1);
});

test("corrupt or foreign ledger storage rejected honestly, never silently trusted", () => {
  const storage = memStorage();
  storage.setItem("ledger", "not-json");
  assert.equal(mod.readMailLedger(storage, "ledger").status, "invalid");
  storage.setItem("ledger", JSON.stringify({ schema: "wrong", orders: [] }));
  assert.equal(mod.readMailLedger(storage, "ledger").status, "rejected");
});

test("static wiring: main.ts persists multi-order ledger, scans receipts, migrates legacy slot", async () => {
  const { readFileSync } = await import("node:fs");
  const main = readFileSync("src/main.ts", "utf8");
  // A00-R4-1224 退修项2:接线经机械化管线模块——submit/scan 全部入账语义在管线内
  assert.match(main, /submitMailOrderTo01/, "dispatch must submit via mechanized pipeline");
  assert.match(main, /scanReceiptsWithAttachments/, "receipts scanned via pipeline with attachment evidence");
  assert.match(main, /migrateLegacyMailSlot/, "legacy single-slot migrated once");
  assert.match(main, /mailScanReceipts\(key,s,uuid\)/, "scan wired at panel render");
  // 自我错配防护：只有 assistant 来信计入回执匹配
  assert.match(main, /\.filter\(m=>m\.role==='assistant'\)/, "user's own dispatch text must not self-match");
  const ledger = readFileSync("src/prism-mail-ledger.ts", "utf8");
  assert.match(ledger, /mergeMailLedgers/, "two-process replay primitive present");
  assert.match(ledger, /outcome: "conflict"/, "wrong-order conflict explicit");
  assert.match(ledger, /markMailOrderSendFailed/, "send failure primitive present");
  assert.match(ledger, /sent_confirmed/, "submit/confirmed/replied stage distinction present");
  const pipe = readFileSync("src/prism-mail-pipeline.ts", "utf8");
  assert.match(pipe, /attachMailOrderImage/, "attachment intake wired in pipeline");
});
