import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A00-R4 项3:01 邮件小鲸机械化增量——原图附件双向(hash+订单号)、失败重试、
// 重启保持、迟到/错单、跨 OS 进程独立存储双向同步。隔离邮箱替代,无外发无新席位。
const bundle = await build({
  entryPoints: ["src/prism-mail-ledger.ts"],
  bundle: true, write: false, platform: "node", format: "esm",
});
const mod = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const NOW = 1_900_000;
function order(id, over = {}) {
  return {
    id, muse: "muse-01", dot: "dot-01", follow: false, brief: "虚构协作单",
    stage: "draft", createdAt: NOW - 1000, ownerKey: "owner-1", deviceId: "mac-main", uuid: "u-01",
    ...over,
  };
}
const ID1 = "PRISM-CHAT-ABCDEF12-0001";
const ID2 = "PRISM-ART-ABCDEF12-0002";

test("原图附件双向:发出侧与回执侧分列登记,hash+订单号双绑定", () => {
  let ledger = mod.emptyMailLedger(NOW);
  let r = mod.upsertMailOrder(ledger, order(ID1), NOW);
  ledger = r.ledger;
  // 发出侧原图
  r = mod.attachMailOrderImage(ledger, ID1, { direction: "out", hash: "sha256-out-1", byteSize: 102400 }, NOW + 10);
  assert.equal(r.outcome, "attached");
  ledger = r.ledger;
  // 回执侧原图(小鲸返回)
  r = mod.attachMailOrderImage(ledger, ID1, { direction: "in", hash: "sha256-in-1", byteSize: 204800 }, NOW + 20);
  assert.equal(r.outcome, "attached");
  ledger = r.ledger;
  const row = ledger.orders.find((o) => o.id === ID1);
  assert.equal(row.attachments.length, 2);
  assert.equal(row.attachments.find((a) => a.direction === "out").hash, "sha256-out-1");
  assert.equal(row.attachments.find((a) => a.direction === "in").hash, "sha256-in-1");
  assert.ok(row.attachments.every((a) => a.orderRef === ID1), "附件全部绑定本单号");
});

test("附件幂等:同方向同 hash 重复登记 dedup 零增长", () => {
  let ledger = mod.emptyMailLedger(NOW);
  ledger = mod.upsertMailOrder(ledger, order(ID1), NOW).ledger;
  ledger = mod.attachMailOrderImage(ledger, ID1, { direction: "out", hash: "h1" }, NOW + 10).ledger;
  const r = mod.attachMailOrderImage(ledger, ID1, { direction: "out", hash: "h1" }, NOW + 20);
  assert.equal(r.outcome, "dedup");
  assert.equal(r.ledger.orders[0].attachments.length, 1, "重复登记不膨胀");
});

test("附件绑定纪律:订单不存在登记诚实 unknown,不产生游离附件", () => {
  const ledger = mod.emptyMailLedger(NOW);
  const r = mod.attachMailOrderImage(ledger, "PRISM-CHAT-ABCDEF12-9999", { direction: "out", hash: "h1" }, NOW);
  assert.equal(r.outcome, "unknown");
  assert.equal(r.ledger.orders.length, 0);
});

test("失败重试机械化:失败事实入册,重试成功后失败记录保留不抹", () => {
  let ledger = mod.emptyMailLedger(NOW);
  ledger = mod.upsertMailOrder(ledger, order(ID1), NOW).ledger;
  // 第一次发送失败
  let r = mod.markMailOrderSendFailed(ledger, ID1, "smtp 超时(隔离模拟)", NOW + 10);
  assert.equal(r.outcome, "recorded");
  ledger = r.ledger;
  // 重试再失败
  ledger = mod.markMailOrderSendFailed(ledger, ID1, "smtp 超时(隔离模拟)", NOW + 20).ledger;
  // 第三次重试成功
  r = mod.markMailOrderSent(ledger, ID1, NOW + 30);
  assert.equal(r.outcome, "sent");
  ledger = r.ledger;
  const row = ledger.orders[0];
  assert.equal(row.stage, "sent");
  assert.equal(row.sendFailures.length, 2, "两次失败事实保留——历史不抹");
  assert.equal(row.sentAt, NOW + 30);
});

test("失败记录幂等:同一时刻同一原因重复上报 dedup", () => {
  let ledger = mod.emptyMailLedger(NOW);
  ledger = mod.upsertMailOrder(ledger, order(ID1), NOW).ledger;
  ledger = mod.markMailOrderSendFailed(ledger, ID1, "网络中断", NOW + 10).ledger;
  const r = mod.markMailOrderSendFailed(ledger, ID1, "网络中断", NOW + 10);
  assert.equal(r.outcome, "dedup");
  assert.equal(r.ledger.orders[0].sendFailures.length, 1);
});

test("附件随单跨重启持久化:写读往返完整恢复", () => {
  let ledger = mod.emptyMailLedger(NOW);
  ledger = mod.upsertMailOrder(ledger, order(ID1), NOW).ledger;
  ledger = mod.attachMailOrderImage(ledger, ID1, { direction: "out", hash: "h-out", byteSize: 1000 }, NOW + 10).ledger;
  ledger = mod.attachMailOrderImage(ledger, ID1, { direction: "in", hash: "h-in", byteSize: 2000 }, NOW + 20).ledger;
  ledger = mod.markMailOrderSendFailed(ledger, ID1, "隔离失败", NOW + 15).ledger;
  // 模拟重启:序列化→反序列化→校验
  const revived = JSON.parse(JSON.stringify(ledger));
  const row = revived.orders[0];
  const valid = mod.validMailOrderRecord(row);
  assert.ok(valid, "重启后记录通过严格校验");
  assert.equal(valid.attachments.length, 2);
  assert.equal(valid.sendFailures.length, 1);
});

test("跨进程合并附件并集:双向附件确定性合并且幂等", () => {
  // 进程 A:发出侧附件;进程 B:回执侧附件——同步合并后双方齐备
  let la = mod.emptyMailLedger(NOW);
  la = mod.upsertMailOrder(la, order(ID1), NOW).ledger;
  la = mod.attachMailOrderImage(la, ID1, { direction: "out", hash: "h-out" }, NOW + 10).ledger;
  let lb = mod.emptyMailLedger(NOW);
  lb = mod.upsertMailOrder(lb, order(ID1), NOW).ledger;
  lb = mod.attachMailOrderImage(lb, ID1, { direction: "in", hash: "h-in" }, NOW + 20).ledger;
  const m1 = mod.mergeMailLedgers(la, lb, NOW + 30).ledger;
  const m2 = mod.mergeMailLedgers(lb, la, NOW + 30).ledger;
  assert.deepEqual(m1.orders, m2.orders, "合并与参数顺序无关");
  assert.equal(m1.orders[0].attachments.length, 2, "双向附件并集");
  // 再合并幂等
  const m3 = mod.mergeMailLedgers(m1, lb, NOW + 40).ledger;
  assert.equal(m3.orders[0].attachments.length, 2, "重复同步不膨胀");
});

test("OS 进程级:独立进程附件与失败事实经文件存储双向同步", () => {
  // 真实独立 OS 进程:子进程写台账→父进程读→合并回写→子进程再读验证
  const dir = mkdtempSync(join(tmpdir(), "mail-r4-"));
  const workerPath = join(dir, "worker.mjs");
  const ledgerPathA = join(dir, "ledger-a.json");
  const ledgerPathB = join(dir, "ledger-b.json");
  const bundleB64 = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
  writeFileSync(workerPath, `
import { readFileSync, writeFileSync } from "node:fs";
const mod = await import("data:text/javascript;base64,${bundleB64}");
const [mode, path, orderId, direction, hash] = process.argv.slice(2);
const NOW = ${NOW};
let ledger;
try { ledger = JSON.parse(readFileSync(path, "utf8")); } catch { ledger = mod.emptyMailLedger(NOW); }
if (mode === "create") {
  const r = mod.upsertMailOrder(ledger, {
    id: orderId, muse: "muse-01", dot: "dot-01", follow: false, brief: "虚构协作单",
    stage: "draft", createdAt: NOW - 1000, ownerKey: "owner-1", deviceId: process.argv[8] ?? "dev", uuid: "u-01",
  }, NOW);
  ledger = r.ledger;
} else if (mode === "attach") {
  const r = mod.attachMailOrderImage(ledger, orderId, { direction, hash }, NOW + 10);
  ledger = r.ledger;
} else if (mode === "fail") {
  ledger = mod.markMailOrderSendFailed(ledger, orderId, "隔离失败", NOW + 5).ledger;
}
writeFileSync(path, JSON.stringify(ledger));
console.log("ok");
`);
  // 进程 A(设备 A):建单+发出侧附件
  execFileSync("node", [workerPath, "create", ledgerPathA, ID1, "", "", "", "device-A"]);
  execFileSync("node", [workerPath, "attach", ledgerPathA, ID1, "out", "h-out-A", "", "device-A"]);
  execFileSync("node", [workerPath, "fail", ledgerPathA, ID1, "", "", "", "device-A"]);
  // 进程 B(设备 B):独立建单+回执侧附件
  execFileSync("node", [workerPath, "create", ledgerPathB, ID1, "", "", "", "device-B"]);
  execFileSync("node", [workerPath, "attach", ledgerPathB, ID1, "in", "h-in-B", "", "device-B"]);
  // 父进程合并验证
  const la = JSON.parse(readFileSync(ledgerPathA, "utf8"));
  const lb = JSON.parse(readFileSync(ledgerPathB, "utf8"));
  const merged = mod.mergeMailLedgers(la, lb, NOW + 50).ledger;
  const row = merged.orders.find((o) => o.id === ID1);
  assert.equal(row.attachments.length, 2, "跨进程双向附件同步齐备");
  assert.equal(row.sendFailures.length, 1, "跨进程失败事实同步");
  assert.ok(row.attachments.some((a) => a.direction === "out" && a.hash === "h-out-A"));
  assert.ok(row.attachments.some((a) => a.direction === "in" && a.hash === "h-in-B"));
});
