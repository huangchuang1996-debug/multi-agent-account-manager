import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// 苏杭汇模拟授权→执行→回读→复盘动作环契约（A00-R3-R2，包4第一条可运行用例）：
// - 无单独授权/授权错配一律拒绝，不得执行
// - 审批放行后执行器仅被调用一次，重复触发幂等
// - 前置状态未知必须先查，查实齐备才可执行
// - 回读核验执行效果， mismatch 明示失败不假成功
// - 复盘闭环：结果/证据/偏差记录供 03 复核 01 汇报
// - PARTYKING 双分店隔离、芝小官店号校验、缺项补采不伪造
// 全程模拟执行器——不做真实发布、不实控任何平台。
const bundle = await build({
  entryPoints: ["src/prism-shh-action-loop.ts"],
  bundle: true, write: false, platform: "node", format: "esm",
});
const mod = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const NOW = 1_800_000;
const shh = { storeId: "S1", brand: "苏杭汇", entity: "昆山首创奥特莱斯店" };

function exposureIntent(overrides = {}) {
  return {
    actionId: "act-exposure-001",
    storeId: shh.storeId,
    brand: shh.brand,
    kind: "entry_image_exposure",
    dimension: "短视频",
    payloadFingerprint: "fp-entry-img-v1",
    analysisRef: "analysis-05-2026-12-23",
    createdAt: NOW - 60_000,
    ...overrides,
  };
}

function approvalFor(intent, overrides = {}) {
  return {
    approvalId: "apv-001",
    actionId: intent.actionId,
    storeId: intent.storeId,
    payloadFingerprint: intent.payloadFingerprint,
    grantedBy: "ops-admin",
    grantedAt: NOW - 30_000,
    expiresAt: NOW + 3600_000,
    ...overrides,
  };
}

function executorHarness(behavior = "ok") {
  const calls = [];
  return {
    calls,
    execute: async (intent) => {
      calls.push({ actionId: intent.actionId, storeId: intent.storeId, at: Date.now() });
      if (behavior === "fail") throw new Error("platform rejected the action");
      if (behavior === "garbage") return "not-a-receipt";
      if (behavior === "mismatch") return { ok: true, effectFingerprint: "fp-DIFFERENT", detail: "effect diverges" };
      return { ok: true, effectFingerprint: "fp-entry-img-v1", detail: "exposure visit effected" };
    },
  };
}

test("rejection: no approval -> never executes; mismatched approval -> rejected", async () => {
  const intent = exposureIntent();
  const exec = executorHarness();
  const noApproval = await mod.runShhActionLoop({
    intent, approval: null, precondition: { status: "verified", facts: { entryImageLive: false } },
    executor: exec.execute, now: NOW,
  });
  assert.equal(noApproval.stage, "rejected");
  assert.equal(exec.calls.length, 0, "no approval: executor never invoked");

  const wrongAction = await mod.runShhActionLoop({
    intent, approval: approvalFor(intent, { actionId: "act-OTHER" }),
    precondition: { status: "verified", facts: { entryImageLive: false } },
    executor: exec.execute, now: NOW,
  });
  assert.equal(wrongAction.stage, "rejected", "approval bound to a different action rejects");
  assert.equal(exec.calls.length, 0);

  const wrongPayload = await mod.runShhActionLoop({
    intent, approval: approvalFor(intent, { payloadFingerprint: "fp-OTHER" }),
    precondition: { status: "verified", facts: { entryImageLive: false } },
    executor: exec.execute, now: NOW,
  });
  assert.equal(wrongPayload.stage, "rejected", "payload fingerprint mismatch rejects");
  assert.equal(exec.calls.length, 0);

  const expired = await mod.runShhActionLoop({
    intent, approval: approvalFor(intent, { expiresAt: NOW - 1 }),
    precondition: { status: "verified", facts: { entryImageLive: false } },
    executor: exec.execute, now: NOW,
  });
  assert.equal(expired.stage, "rejected", "expired approval rejects");
  assert.equal(exec.calls.length, 0);
});

test("unknown precondition must be checked first; only verified-complete executes", async () => {
  const intent = exposureIntent();
  const exec = executorHarness();
  const unknown = await mod.runShhActionLoop({
    intent, approval: approvalFor(intent),
    precondition: { status: "unknown" },
    executor: exec.execute, now: NOW,
  });
  assert.equal(unknown.stage, "blocked_unknown", "unknown precondition blocks — query first");
  assert.equal(exec.calls.length, 0, "never act on unknown state");
  assert.match(unknown.reason, /未知|先查|核验/);

  const verified = await mod.runShhActionLoop({
    intent, approval: approvalFor(intent),
    precondition: { status: "verified", facts: { entryImageLive: false } },
    executor: exec.execute, now: NOW,
  });
  assert.equal(verified.stage, "reviewed", "verified precondition completes the loop");
  assert.equal(exec.calls.length, 1, "executor invoked exactly once");
  assert.equal(exec.calls[0].storeId, "S1");
});

test("exactly-once: repeated triggers after approval never re-execute", async () => {
  const intent = exposureIntent();
  const exec = executorHarness();
  const input = {
    intent, approval: approvalFor(intent),
    precondition: { status: "verified", facts: { entryImageLive: false } },
    executor: exec.execute, now: NOW,
  };
  const first = await mod.runShhActionLoop(input);
  assert.equal(first.stage, "reviewed");
  assert.equal(exec.calls.length, 1);
  // 重复触发（带首轮回放状态）：幂等不再执行
  const replay = await mod.runShhActionLoop({ ...input, priorLoop: first.loop });
  assert.equal(replay.stage, "reviewed", "replay converges to the same reviewed loop");
  assert.equal(exec.calls.length, 1, "exactly once — replay never re-executes");
  assert.equal(replay.duplicate, true, "replay honestly marked as duplicate");
});

test("readback verification: effect mismatch is explicit failure, never fake success", async () => {
  const intent = exposureIntent();
  const ok = await mod.runShhActionLoop({
    intent, approval: approvalFor(intent),
    precondition: { status: "verified", facts: { entryImageLive: false } },
    executor: executorHarness("ok").execute, now: NOW,
  });
  assert.equal(ok.loop.readback.verified, true, "matching effect fingerprint verifies");

  const mismatch = await mod.runShhActionLoop({
    intent, approval: approvalFor(intent),
    precondition: { status: "verified", facts: { entryImageLive: false } },
    executor: executorHarness("mismatch").execute, now: NOW,
  });
  assert.equal(mismatch.stage, "failed", "effect mismatch fails honestly");
  assert.equal(mismatch.loop.readback.verified, false);
  assert.match(mismatch.reason, /回读|不一致|偏差/);

  const garbage = await mod.runShhActionLoop({
    intent, approval: approvalFor(intent),
    precondition: { status: "verified", facts: { entryImageLive: false } },
    executor: executorHarness("garbage").execute, now: NOW,
  });
  assert.equal(garbage.stage, "failed", "unverifiable receipt fails");
  assert.equal(garbage.loop.readback.verified, false);
});

test("review closure: outcome/evidence/deviation recorded for 03-review and 01-report", async () => {
  const intent = exposureIntent();
  const result = await mod.runShhActionLoop({
    intent, approval: approvalFor(intent),
    precondition: { status: "verified", facts: { entryImageLive: false } },
    executor: executorHarness().execute, now: NOW,
  });
  assert.equal(result.stage, "reviewed");
  const review = result.loop.review;
  assert.ok(review, "review record exists");
  assert.equal(review.outcome, "completed");
  assert.ok(review.evidence.length >= 2, "evidence chain: execution + readback");
  assert.equal(review.storeId, "S1");
  assert.equal(review.brand, "苏杭汇");
  assert.ok(review.reviewedAt >= NOW);
  assert.match(review.forChain, /03.*复核.*01.*汇报|05采集.*03复核.*01汇报/s, "review feeds the ops chain");
});

test("payment verify and ad placement kinds share the same discipline", async () => {
  for (const kind of ["payment_verify", "ad_placement"]) {
    const intent = exposureIntent({ actionId: `act-${kind}`, kind, payloadFingerprint: `fp-${kind}` });
    const exec = executorHarness();
    exec.execute = async () => ({ ok: true, effectFingerprint: `fp-${kind}`, detail: "effected" });
    const rejected = await mod.runShhActionLoop({
      intent, approval: null, precondition: { status: "verified", facts: {} },
      executor: exec.execute, now: NOW,
    });
    assert.equal(rejected.stage, "rejected", `${kind} requires individual approval too`);
    assert.equal(exec.calls.length, 0);
  }
});

test("PARTYKING dual-store isolation: action never crosses stores", async () => {
  const s5 = exposureIntent({ actionId: "act-pk-s5", storeId: "S5", brand: "PARTYKING" });
  const exec = executorHarness();
  // 授权绑定 S6——错店授权不得放行 S5 动作
  const crossStore = await mod.runShhActionLoop({
    intent: s5, approval: approvalFor(s5, { storeId: "S6" }),
    precondition: { status: "verified", facts: {} },
    executor: exec.execute, now: NOW,
  });
  assert.equal(crossStore.stage, "rejected", "cross-store approval must never execute");
  assert.match(crossStore.reason, /隔离|跨店|门店不一致/);
  assert.equal(exec.calls.length, 0);
});

test("store registry validation: unknown store id and 芝小官店号 mismatch rejected", async () => {
  const bogus = exposureIntent({ storeId: "S99" });
  const result = await mod.runShhActionLoop({
    intent: bogus, approval: approvalFor(bogus, { storeId: "S99" }),
    precondition: { status: "verified", facts: {} },
    executor: executorHarness().execute, now: NOW,
  });
  assert.equal(result.stage, "rejected", "unknown store never executes");
  assert.match(result.reason, /门店|店号/);

  // 芝小官店号校验：S4 必须携带正确店号
  const zxg = exposureIntent({ actionId: "act-zxg", storeId: "S4", brand: "芝小官", storeNumber: "wrong-number" });
  const bad = await mod.runShhActionLoop({
    intent: zxg, approval: approvalFor(zxg),
    precondition: { status: "verified", facts: {} },
    executor: executorHarness().execute, now: NOW,
  });
  assert.equal(bad.stage, "rejected", "wrong 芝小官 store number rejects");
  assert.match(bad.reason, /店号/);
});

test("missing collection items flagged for re-collect, never fabricated", async () => {
  const intent = exposureIntent();
  for (const dimension of ["商品", "短视频", "直播", "评价", "竞品"]) {
    const coverage = mod.assessShhCoverage({
      storeId: "S1", dimension,
      collected: dimension === "直播" ? [] : [{ ref: "item-1", at: NOW - 1000, dimension, storeId: "S1", platform: "抖音来客", businessDay: "2026-12-22" }],
      now: NOW,
    });
    if (dimension === "直播") {
      assert.equal(coverage.status, "missing", "missing dimension honestly flagged");
      assert.equal(coverage.reCollect, true, "missing triggers re-collect, not fabrication");
    } else {
      assert.equal(coverage.status, "present");
    }
  }
  // 执行环拒绝在缺项覆盖下执行
  const exec = executorHarness();
  const result = await mod.runShhActionLoop({
    intent: { ...exposureIntent(), dimension: "直播" }, approval: approvalFor(exposureIntent()),
    precondition: { status: "verified", facts: {}, coverageMissing: true },
    executor: exec.execute, now: NOW,
  });
  assert.equal(result.stage, "rejected", "missing coverage blocks execution");
  assert.equal(exec.calls.length, 0);
  assert.match(result.reason, /缺项|补采/);
});

test("store registry consistency: SHH registry matches canonical TEN_ROUTES inventory", async () => {
  const schedBundle = await build({
    entryPoints: ["src/prism-ops-schedule.ts"],
    bundle: true, write: false, platform: "node", format: "esm",
    plugins: [{
      name: "offline-tauri",
      setup(build) {
        build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "offline", namespace: "fake" }));
        build.onLoad({ filter: /.*/, namespace: "fake" }, () => ({
          contents: "export const invoke=async()=>{throw new Error('offline')};",
        }));
      },
    }],
  });
  const sched = await import("data:text/javascript;base64," + Buffer.from(schedBundle.outputFiles[0].contents).toString("base64"));
  const routes = sched.TEN_ROUTES;
  assert.ok(Array.isArray(routes) && routes.length === 10, "canonical inventory present");
  const seen = new Map();
  for (const route of routes) {
    if (!seen.has(route.storeId)) seen.set(route.storeId, { brand: route.brand, entity: route.entity });
    assert.equal(mod.SHH_STORE_REGISTRY[route.storeId]?.brand, route.brand, `registry brand drift at ${route.storeId}`);
    assert.equal(mod.SHH_STORE_REGISTRY[route.storeId]?.entity, route.entity, `registry entity drift at ${route.storeId}`);
  }
  assert.equal(seen.size, 6, "six distinct entities");
  assert.notEqual(seen.get("S5").entity, seen.get("S6").entity, "PARTYKING dual stores are distinct entities");
});
