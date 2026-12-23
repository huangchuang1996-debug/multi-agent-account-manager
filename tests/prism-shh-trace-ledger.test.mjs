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
// ============ 0653 项1 复验矩阵:失败/缺项/在途不入已采,维度贯穿守恒 ============
import { deriveShhCoverageCollected } from "../src/prism-shh-trace-ledger.ts";

test("0653复验:失败与拒绝 outcome 不得入已采——失败入账不等于采集事实",()=>{
  let ledger=emptyShhTraceLedger("owner1",NOW);
  ledger=appendShhTraces(ledger,[
    trace({outcome:"executed",reason:"核验通过",coverageDimension:"评价"}),
    trace({subtaskId:"ST-2",outcome:"rejected",reason:"执行失败:原件错误",coverageDimension:"商品",at:NOW+1}),
    trace({subtaskId:"ST-3",outcome:"failed",reason:"核验失败",coverageDimension:"直播",at:NOW+2}),
    trace({subtaskId:"ST-4",outcome:"recollect_required",reason:"缺项",coverageDimension:"短视频",at:NOW+3}),
    trace({subtaskId:"ST-5",outcome:"dispatched",reason:"在途",coverageDimension:"竞品",at:NOW+4}),
  ],NOW).ledger;
  const collected=deriveShhCoverageCollected(ledger);
  assert.equal(collected.length,1,"仅 executed 构成采集事实");
  assert.equal(collected[0].dimension,"评价");
  assert.ok(!collected.some(c=>c.dimension==="商品"),"rejected 不入已采");
  assert.ok(!collected.some(c=>c.dimension==="直播"),"failed 不入已采");
  assert.ok(!collected.some(c=>c.dimension==="短视频"),"recollect_required 缺项不入已采");
  assert.ok(!collected.some(c=>c.dimension==="竞品"),"dispatched 在途未收敛不入已采");
});

test("0653复验:维度缺失行不入已采——旧持久化残留断链如实缺失不冒充",()=>{
  let ledger=emptyShhTraceLedger("owner1",NOW);
  ledger=appendShhTraces(ledger,[trace({outcome:"executed"})],NOW).ledger;  // 无 coverageDimension
  const collected=deriveShhCoverageCollected(ledger);
  assert.equal(collected.length,0,"维度缺失不得入已采——如实断链不报已采");
});

test("0653复验:序列化还原后派生守恒——持久化 roundtrip 不失真",()=>{
  let ledger=emptyShhTraceLedger("owner1",NOW);
  ledger=appendShhTraces(ledger,[trace({outcome:"executed",coverageDimension:"评价"})],NOW).ledger;
  const restored=validShhTraceLedger(JSON.parse(JSON.stringify(ledger)));
  assert.ok(restored,"还原来账合法");
  const collected=deriveShhCoverageCollected(restored);
  assert.equal(collected.length,1);
  assert.equal(collected[0].dimension,"评价","重启后派生守恒——跨重启采集事实不丢");
});

