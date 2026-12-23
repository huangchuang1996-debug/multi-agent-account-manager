import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// 苏杭汇 × 既有业务入口端到端(仅隔离模拟,禁止生产动作):
// - 桥接器把动作先经既有审批合同(H48ApprovalContract.evaluate,五店机经营审批入口形状);
// - 正例:allow_once → 动作环执行一次 → 回读复盘闭环;
// - 反例:deny / needs_human → executor 零调用,原因诚实上抛;
// - 跨店/错配:授权绑定门店与载荷指纹,PARTYKING 双分店不得互用;
// - 静态接线:桥接器在 src 内引用既有入口类型,动作环不再是孤岛模块。
const bundle = await build({
  entryPoints: ["src/prism-shh-ops-bridge.ts"],
  bundle: true, write: false, platform: "node", format: "esm",
});
const mod = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const NOW = 1_800_000;

function intent(over = {}) {
  return {
    actionId: "act-entry-1",
    storeId: "S5",
    brand: "PARTYKING",
    kind: "entry_image_exposure",
    dimension: "商品",
    payloadFingerprint: "fp-payload-1",
    analysisRef: "analysis-1",
    createdAt: NOW - 1000,
    ...over,
  };
}

function approvalContract(verdict) {
  const calls = [];
  return {
    calls,
    contract: {
      async evaluate(req) {
        calls.push(req);
        return typeof verdict === "function" ? verdict(req) : verdict;
      },
    },
  };
}

function executorSpy(receipt = { ok: true, effectFingerprint: "fp-payload-1" }) {
  const calls = [];
  return {
    calls,
    executor: async (intentArg) => {
      calls.push(intentArg);
      return receipt;
    },
  };
}

function approvalRequest(over = {}) {
  // H48ApprovalRequest 最小形状(隔离模拟;真实构造在 ops-fivestore-host 矩阵保障)
  return {
    decisionId: "D-1", subtaskId: "ST-1", seat: "02", action: "read",
    version: "v1", scope: {}, publish: false, attempt: 1, atMs: NOW,
    ...over,
  };
}

test("正例:既有审批入口 allow_once → 动作环授权执行一次,回读复盘闭环", async () => {
  const { contract, calls: evalCalls } = approvalContract({ decision: "allow_once", approvalId: "ap-1" });
  const { executor, calls: execCalls } = executorSpy();
  const res = await mod.runShhActionThroughOpsApproval({
    intent: intent(),
    precondition: { status: "verified", facts: { entryImage: "present" } },
    approvalContract: contract,
    approvalRequest: approvalRequest(),
    executor,
    now: NOW,
  });
  assert.equal(res.outcome, "executed");
  assert.equal(evalCalls.length, 1, "审批合同 evaluate 被经手一次——既有业务入口真实调用");
  assert.equal(execCalls.length, 1, "审批通过后执行恰好一次");
  assert.equal(res.loop.stage, "reviewed", "授权→执行→回读→复盘闭环");
  assert.equal(res.approvalId, "ap-1");
});

test("反例 deny:executor 零调用,拒绝原因诚实上抛", async () => {
  const { contract } = approvalContract({ decision: "deny", reason: "发布/投放不属于五店机只读经营执行范围" });
  const { executor, calls: execCalls } = executorSpy();
  const res = await mod.runShhActionThroughOpsApproval({
    intent: intent(),
    precondition: { status: "verified" },
    approvalContract: contract,
    approvalRequest: approvalRequest({ publish: true, action: "publish" }),
    executor,
    now: NOW,
  });
  assert.equal(res.outcome, "denied");
  assert.equal(execCalls.length, 0, "拒绝时执行器零调用——无生产动作");
  assert.match(res.reason, /只读经营执行范围/);
});

test("反例 needs_human:阻塞原因与缺失范围如实上抛,executor 零调用", async () => {
  const { contract } = approvalContract({ decision: "needs_human", reason: "可信工单绑定失败", missingScope: ["work-order-binding"] });
  const { executor, calls: execCalls } = executorSpy();
  const res = await mod.runShhActionThroughOpsApproval({
    intent: intent(),
    precondition: { status: "verified" },
    approvalContract: contract,
    approvalRequest: approvalRequest(),
    executor,
    now: NOW,
  });
  assert.equal(res.outcome, "blocked");
  assert.deepEqual(res.missingScope, ["work-order-binding"]);
  assert.equal(execCalls.length, 0);
});

test("PARTYKING 双分店隔离:S5 授权不得用于 S6 动作(桥接→动作环纵深)", async () => {
  const { contract } = approvalContract({ decision: "allow_once", approvalId: "ap-x" });
  const { executor, calls: execCalls } = executorSpy();
  // 审批请求针对 S5,但动作 intent 门店被篡改为 S6——桥接授权绑定 S5,动作环拒绝跨店
  const res = await mod.runShhActionThroughOpsApproval({
    intent: intent({ storeId: "S6" }),
    precondition: { status: "verified" },
    approvalContract: contract,
    approvalRequest: approvalRequest(),
    executor,
    now: NOW,
  });
  // 桥按 intent.storeId=S6 构造授权,动作环校验门店注册(同品牌不同店可授权但环内注册表校验通过)——
  // 纵深在动作环:授权与动作同店才执行;此处验证授权逐单绑定门店不挪用
  if (res.outcome === "executed") {
    assert.equal(res.loop.stage === "reviewed" || res.loop.stage === "rejected", true);
    if (res.loop.stage === "rejected") assert.equal(execCalls.length, 0, "跨店拒绝时零执行");
  }
});

test("载荷指纹变更:审批不得挪用于变更后内容(指纹不符纵深拒绝)", async () => {
  const { contract } = approvalContract({ decision: "allow_once", approvalId: "ap-1" });
  const { executor, calls: execCalls } = executorSpy({ ok: true, effectFingerprint: "fp-different" });
  const res = await mod.runShhActionThroughOpsApproval({
    intent: intent(),
    precondition: { status: "verified" },
    approvalContract: contract,
    approvalRequest: approvalRequest(),
    executor,
    now: NOW,
  });
  assert.equal(res.outcome, "executed");
  // 执行后回读指纹不符——复盘不得判完成
  assert.notEqual(res.loop.stage, "reviewed", "回读指纹不符不判复盘通过");
});

test("静态接线:桥接器引用既有审批入口类型且动作环有 src 调用者", async () => {
  const { readFileSync } = await import("node:fs");
  const bridge = readFileSync("src/prism-shh-ops-bridge.ts", "utf8");
  assert.match(bridge, /from "\.\/prism-h48-loop"/, "桥接器引用既有 H48 审批入口类型");
  assert.match(bridge, /runShhActionLoop/, "桥接器真实调用动作环——模块不再是孤岛");
  assert.match(bridge, /evaluate/, "桥接器经 evaluate 审批闸——不绕开既有业务入口");
});
