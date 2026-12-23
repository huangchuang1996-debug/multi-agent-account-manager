import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 邮件台账独立 OS 进程隔离验证（22:34 指令）：
// 真实 spawn 子进程、真实文件存储、经共享文件完成"实际同步调用"——
// 不再用单进程内两个模块实例冒充跨进程。
// 覆盖:离线重放、撤销优先(阶段单调不回退)、身份切换(ownerKey/deviceId 隔离)、迟到回执。
// 「原附件」维度:台账模型不携带附件(附件在 cue 消息层)——如实记录模型边界,不伪造。

const bundleOut = await build({
  entryPoints: ["src/prism-mail-ledger.ts"],
  bundle: true, write: false, platform: "node", format: "esm",
});
const dir = mkdtempSync(join(tmpdir(), "mail-os-test-"));
const bundlePath = join(dir, "mail-ledger-bundle.mjs");
writeFileSync(bundlePath, bundleOut.outputFiles[0].contents);

const childPath = new URL("./helpers/mail-ledger-os-child.mjs", import.meta.url).pathname;

function runChild(op, ledgerFile, args = {}) {
  const stdout = execFileSync("node", [childPath, bundlePath, op, ledgerFile, JSON.stringify(args)], { encoding: "utf8" });
  return JSON.parse(stdout.trim().split("\n").pop());
}

function order(id, brief, ownerKey, deviceId, extra = {}) {
  // id 必须匹配 PRISM-(CHAT|ART)-XXXXXXXX-XXXX 十六进制形
  return { id, muse: "01", dot: "02", follow: false, brief, stage: "draft", createdAt: 1000, ownerKey, deviceId, uuid: "u-1", ...extra };
}

const ID_A = "PRISM-CHAT-AAAA1111-0001";
const ID_B = "PRISM-CHAT-BBBB2222-0002";
const ID_C = "PRISM-ART-CCCC3333-0003";

test("OS-process: independent processes with file storage, real sync via merge, offline replay", () => {
  const f1 = join(dir, "p1.json");
  const f2 = join(dir, "p2.json");

  // P1 离线期本地两单(未联网,纯本地持久化)
  let r = runChild("upsert", f1, { order: order(ID_A, "首单", "owner-a", "device-p1"), nowMs: 1000 });
  assert.equal(r.outcome, "added");
  r = runChild("upsert", f1, { order: order(ID_B, "次单", "owner-a", "device-p1"), nowMs: 1100 });
  assert.equal(r.outcome, "added");
  r = runChild("mark-sent", f1, { orderId: ID_A, nowMs: 1200 });
  assert.equal(r.outcome, "sent");

  // P2 独立进程独立存储:离线期本地下一单
  r = runChild("upsert", f2, { order: order(ID_C, "P2独立单", "owner-a", "device-p2"), nowMs: 1150 });
  assert.equal(r.outcome, "added");

  // 上线后实际同步:P1 merge P2,P2 merge P1——双向
  assert.equal(runChild("merge-from", f1, { otherFile: f2, nowMs: 2000 }).ok, true);
  assert.equal(runChild("merge-from", f2, { otherFile: f1, nowMs: 2100 }).ok, true);

  const s1 = runChild("summary", f1);
  const s2 = runChild("summary", f2);
  assert.equal(s1.orders.length, 3, "P1 holds all three orders after sync");
  assert.equal(s2.orders.length, 3, "P2 converges to same three orders");
  assert.deepEqual(s1.orders.map((o) => o.id).sort(), s2.orders.map((o) => o.id).sort(), "deterministic convergence");

  // 离线重放:P1 再次 merge 同一旧版本 P2 快照——幂等,无双倍无回退
  assert.equal(runChild("merge-from", f1, { otherFile: f2, nowMs: 2200 }).ok, true);
  const s1b = runChild("summary", f1);
  assert.equal(s1b.orders.length, 3, "replay idempotent");
  assert.equal(s1b.orders.find((o) => o.id === ID_A).stage, "sent", "stage preserved");
});

test("OS-process: monotonic stages — late stale snapshot never regresses replied order (撤销优先语义)", () => {
  const f1 = join(dir, "mono1.json");
  const f2 = join(dir, "mono2.json");

  runChild("upsert", f1, { order: order(ID_A, "阶段单", "owner-a", "device-p1"), nowMs: 1000 });
  runChild("mark-sent", f1, { orderId: ID_A, nowMs: 1100 });
  // 回执到达:扫描含编号的回复文本
  const r = runChild("scan", f1, { messages: [{ id: "m1", text: `回复 ${ID_A} 已完成`, at: 1500 }], nowMs: 1500 });
  assert.equal(r.matched.length, 1, "receipt matched");
  let s = runChild("summary", f1);
  assert.equal(s.orders[0].stage, "replied");

  // P2 只拿到早期快照(sent 阶段)——迟到同步不得把 replied 拉回 sent
  runChild("upsert", f2, { order: { ...order(ID_A, "阶段单", "owner-a", "device-p1"), stage: "sent", sentAt: 1100 }, nowMs: 1200 });
  runChild("merge-from", f1, { otherFile: f2, nowMs: 2000 });
  s = runChild("summary", f1);
  assert.equal(s.orders[0].stage, "replied", "stale snapshot never regresses stage (撤销优先/单调不回退)");
  assert.ok(s.orders[0].repliedAt > 0, "reply evidence preserved");
});

test("OS-process: identity switch — cross-identity same-content merges monotonic; divergent content deterministic conflict", () => {
  const f1 = join(dir, "idsw1.json");
  const f2 = join(dir, "idsw2.json");

  // 身份切换语义(台账契约):fingerprint=id+muse+dot+brief,ownerKey/deviceId 为审计元数据。
  // 同编号同内容跨身份:合并后阶段单调取最远——多设备协作是设计目标,身份切换不丢进度。
  runChild("upsert", f1, { order: order(ID_A, "协作单", "owner-a", "device-p1"), nowMs: 1000 });
  runChild("mark-sent", f1, { orderId: ID_A, nowMs: 1100 });
  runChild("upsert", f2, { order: order(ID_A, "协作单", "owner-b", "device-p2"), nowMs: 1050 });
  runChild("merge-from", f1, { otherFile: f2, nowMs: 2000 });
  let s = runChild("summary", f1);
  assert.equal(s.orders.find((o) => o.id === ID_A).stage, "sent", "cross-identity same-content keeps furthest stage");
  assert.equal(s.conflicts, 0, "same content never conflicts");

  // 同编号异内容跨身份:确定性赢家(createdAt 早优先)+冲突显式存证——进程顺序无关
  const f3 = join(dir, "idsw3.json");
  const f4 = join(dir, "idsw4.json");
  runChild("upsert", f3, { order: { ...order(ID_B, "早建单版本", "owner-a", "device-p1"), createdAt: 500 }, nowMs: 1000 });
  runChild("upsert", f4, { order: { ...order(ID_B, "晚建异内容", "owner-b", "device-p2"), createdAt: 900 }, nowMs: 1050 });
  runChild("merge-from", f3, { otherFile: f4, nowMs: 2000 });
  s = runChild("summary", f3);
  assert.equal(s.orders.find((o) => o.id === ID_B).brief, "早建单版本", "deterministic winner by earliest createdAt");
  assert.ok(s.conflicts >= 1, "divergent content conflict explicitly recorded");
  // 反向合并同结果——确定性不随进程/方向漂移
  const f5 = join(dir, "idsw5.json");
  const f6 = join(dir, "idsw6.json");
  runChild("upsert", f6, { order: { ...order(ID_B, "晚建异内容", "owner-b", "device-p2"), createdAt: 900 }, nowMs: 1050 });
  runChild("upsert", f5, { order: { ...order(ID_B, "早建单版本", "owner-a", "device-p1"), createdAt: 500 }, nowMs: 1000 });
  runChild("merge-from", f5, { otherFile: f6, nowMs: 2000 });
  const s5 = runChild("summary", f5);
  assert.equal(s5.orders.find((o) => o.id === ID_B).brief, "早建单版本", "merge direction independent");
});

test("OS-process: late receipt after restart lands via rescan; wrong-order text never mismatches", () => {
  const f1 = join(dir, "late1.json");
  runChild("upsert", f1, { order: order(ID_A, "回执单甲", "owner-a", "device-p1"), nowMs: 1000 });
  runChild("upsert", f1, { order: order(ID_B, "回执单乙", "owner-a", "device-p1"), nowMs: 1010 });
  runChild("mark-sent", f1, { orderId: ID_A, nowMs: 1100 });
  runChild("mark-sent", f1, { orderId: ID_B, nowMs: 1110 });

  // 进程重启=全新 OS 进程再扫描(迟到回复)
  const r = runChild("scan", f1, { messages: [{ id: "m9", text: `关于 ${ID_A} 的迟到回复`, at: 3000 }], nowMs: 3000 });
  assert.equal(r.matched.length, 1);
  const s = runChild("summary", f1);
  assert.equal(s.orders.find((o) => o.id === ID_A).stage, "replied", "late receipt landed after restart");
  assert.equal(s.orders.find((o) => o.id === ID_B).stage, "sent", "wrong order untouched");

  // 未知编号回执:孤儿存证,不错配
  runChild("scan", f1, { messages: [{ id: "m10", text: "回复 PRISM-CHAT-DEAD9999-0009 不存在单", at: 3100 }], nowMs: 3100 });
  const s2 = runChild("summary", f1);
  assert.ok(s2.orphans >= 1, "unknown receipt orphaned honestly");
  assert.equal(s2.orders.find((o) => o.id === ID_B).stage, "sent", "orphan never mismatches onto other orders");
});

test("OS-process: invalid attachment shapes rejected — fake fields must not roundtrip (无效附件拒绝反例)", () => {
  // A00-R4 项3 后台账模型携带严格 attachments 契约(direction/hash/orderRef/addedAt)。
  // 本测试锁定无效形状的诚实拒绝:伪造字段(字符串数组)使整单校验失败,
  // 绝不静默 roundtrip——无效附件拒绝反例,按指令保留。
  const f1 = join(dir, "att1.json");
  const ord = order(ID_A, "带附件语义单", "owner-a", "device-p1");
  ord.attachments = ["fake.png"]; // 注入伪造字段——非严格附件形状
  runChild("upsert", f1, { order: ord, nowMs: 1000 });
  const s = runChild("summary", f1);
  const kept = (s.orders ?? []).find((o) => o.id === ID_A);
  assert.equal(kept, undefined,
    "invalid attachment shape must fail whole-record validation — fake fields never roundtrip");
});

test("OS-process: valid strict attachments roundtrip — direction/hash/orderRef contract", () => {
  // 正面对照:严格形状的附件(direction+hash+orderRef+addedAt)合法入册并持久化。
  const f1 = join(dir, "att2.json");
  const ord = order(ID_A, "严格附件单", "owner-a", "device-p1");
  ord.attachments = [{ direction: "out", hash: "sha256-real", orderRef: ID_A, byteSize: 1024, addedAt: 1000 }];
  runChild("upsert", f1, { order: ord, nowMs: 1000 });
  const s = runChild("summary", f1);
  const kept = (s.orders ?? []).find((o) => o.id === ID_A);
  assert.ok(kept, "strict attachment record accepted");
  assert.equal(kept.attachments.length, 1);
  assert.equal(kept.attachments[0].orderRef, ID_A, "附件绑定本单号");
  assert.equal(kept.attachments[0].direction, "out");
});
