// A00-R4-1224-0142:苏杭汇派发轨迹台账——trace 消费展示的持久层契约。
import test from "node:test";
import assert from "node:assert/strict";
import {
  appendShhTraces, emptyShhTraceLedger, validShhTraceLedger, shhTracesForWorkOrder,
  SHH_TRACE_MAX_ROWS, SHH_TRACE_LEDGER_SCHEMA,
} from "../src/prism-shh-trace-ledger.ts";

const NOW = 1797940800000;
const trace = (over = {}) => ({
  subtaskId: "ST-1", entrypoint: "exposure_verify", outcome: "dispatched",
  reason: "在途", approvalId: "ap-1", workOrderId: "wo-1", at: NOW, ...over,
});

test("入账去重:同键轨迹重复 ingest 不产生重复行——幂等安全", () => {
  let ledger = emptyShhTraceLedger("owner1", NOW);
  const t = trace();
  const r1 = appendShhTraces(ledger, [t], NOW);
  assert.equal(r1.appended, 1);
  const r2 = appendShhTraces(r1.ledger, [t], NOW + 1000);
  assert.equal(r2.appended, 0, "同键去重——重复 ingest 不得重复入账");
  assert.equal(r2.ledger.rows.length, 1);
});

test("在途→收敛同链可溯:dispatched 与续跑收敛是两行独立轨迹", () => {
  let ledger = emptyShhTraceLedger("owner1", NOW);
  ledger = appendShhTraces(ledger, [trace()], NOW).ledger;
  ledger = appendShhTraces(ledger, [trace({ outcome: "executed", reason: "在途续跑收敛:核验通过", at: NOW + 10000 })], NOW + 10000).ledger;
  const rows = shhTracesForWorkOrder(ledger, "wo-1");
  assert.equal(rows.length, 2, "在途与收敛同链两行——时间升序可溯");
  assert.equal(rows[0].outcome, "dispatched");
  assert.equal(rows[1].outcome, "executed");
});

test("拒绝与阻塞同权入账:不得只留成功轨迹", () => {
  let ledger = emptyShhTraceLedger("owner1", NOW);
  ledger = appendShhTraces(ledger, [
    trace({ outcome: "denied", reason: "投放合同拒绝" }),
    trace({ outcome: "rejected", subtaskId: "ST-2", reason: "畸形意图" }),
    trace({ outcome: "blocked", subtaskId: "ST-3", reason: "授权不足" }),
  ], NOW).ledger;
  assert.equal(ledger.rows.length, 3, "拒绝/阻塞/畸形全入账——诚实纪律不筛选");
});

test("滚动上限:超 200 条 FIFO 裁剪", () => {
  let ledger = emptyShhTraceLedger("owner1", NOW);
  const batch = [];
  for (let i = 0; i < SHH_TRACE_MAX_ROWS + 20; i++) batch.push(trace({ subtaskId: `ST-${i}`, at: NOW + i }));
  ledger = appendShhTraces(ledger, batch, NOW).ledger;
  assert.equal(ledger.rows.length, SHH_TRACE_MAX_ROWS);
  assert.equal(ledger.rows[0].subtaskId, "ST-20", "最早 20 条已裁剪");
});

test("往返持久化:JSON 序列化回读一致——重启可溯", () => {
  let ledger = emptyShhTraceLedger("owner1", NOW);
  ledger = appendShhTraces(ledger, [trace()], NOW).ledger;
  const roundtrip = validShhTraceLedger(JSON.parse(JSON.stringify(ledger)));
  assert.deepEqual(roundtrip, ledger);
});

test("畸形数据拒收:schema 错/行缺字段/null 返回 null 不崩", () => {
  assert.equal(validShhTraceLedger(null), null);
  assert.equal(validShhTraceLedger({ schema: "wrong", ownerKey: "o", rows: [] }), null);
  assert.equal(validShhTraceLedger({ schema: SHH_TRACE_LEDGER_SCHEMA, ownerKey: "o", rows: "not-array" }), null);
  const partial = validShhTraceLedger({ schema: SHH_TRACE_LEDGER_SCHEMA, ownerKey: "o", rows: [{ key: "k", subtaskId: "s", outcome: "executed", at: 1 }, { bad: true }, null], updatedAt: 0 });
  assert.equal(partial.rows.length, 1, "畸形行滤除、合规行保留——部分可读不整账报废");
});

test("工单关联查询:按 workOrderId 精确过滤,他单不串", () => {
  let ledger = emptyShhTraceLedger("owner1", NOW);
  ledger = appendShhTraces(ledger, [
    trace({ workOrderId: "wo-1" }),
    trace({ workOrderId: "wo-2", subtaskId: "ST-9" }),
    trace({ workOrderId: undefined, subtaskId: "ST-X" }),
  ], NOW).ledger;
  assert.equal(shhTracesForWorkOrder(ledger, "wo-1").length, 1);
  assert.equal(shhTracesForWorkOrder(ledger, "wo-2").length, 1);
  assert.equal(shhTracesForWorkOrder(ledger, "").length, 0, "空工单号不串绑");
  assert.equal(shhTracesForWorkOrder(null, "wo-1").length, 0, "无台账零行不崩");
});
