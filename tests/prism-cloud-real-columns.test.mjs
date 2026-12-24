import assert from "node:assert/strict";
import test from "node:test";
import { classifyCloudFact } from "../src/prism-cloud-columns.ts";

/** M4-D24-P2 独验真实分类回归——飞书经营指标明细 8 个真实业务分类必须有映射;
 * 2689/3513 漏分类修复后不得回退 */
const fact = (over) => ({
  store: "江南公社", platform: "美团", day: "2026-12-23", metric: "指标", value: 1,
  unit: "元", source: "飞书云端·江南公社月库·经营指标明细", recordId: "r1",
  collectedAt: "2026-12-24T10:00:00.000Z", ...over,
});

test("独验 8 个真实业务分类全映射", () => {
  assert.equal(classifyCloudFact(fact({ category: "流量与互动" })), "流量来源");
  assert.equal(classifyCloudFact(fact({ category: "门店页流量" })), "流量来源");
  assert.equal(classifyCloudFact(fact({ category: "搜索经营" })), "搜索分析");
  assert.equal(classifyCloudFact(fact({ category: "交易经营" })), "商品交易");
  assert.equal(classifyCloudFact(fact({ category: "商品经营" })), "商品交易");
  assert.equal(classifyCloudFact(fact({ category: "投放表现" })), "投放营销");
  assert.equal(classifyCloudFact(fact({ category: "顾客原周期" })), "顾客资产");
  assert.equal(classifyCloudFact(fact({ category: "人群" })), "顾客资产");
});

test("未知分类仍返回 null——不猜", () => {
  assert.equal(classifyCloudFact(fact({ category: "未来新分类" })), null);
});
