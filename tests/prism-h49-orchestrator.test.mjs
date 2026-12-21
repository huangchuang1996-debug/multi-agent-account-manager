// H49 编排器 v2 隔离测试(0413M P0): 未验证绝不成功/持久化确认后核销/只读 invoke 白名单/正式 buffer。
import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-h49-orchestrator";export * from "./src/prism-knowledge-outbox";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const { runH49WorkOrder, makeH49ReceiptKey, makeH49ReadOnlyInvoke,
        createPendingReplayBuffer, createMemoryPendingReplayStore } = p;

const NOW = Date.parse("2026-12-20T02:00:00Z");

function fictionOrder(over = {}) {
  return {
    orderId: "wo-fiction-001",
    storeId: "store-fiction-a",
    platform: "douyin-fiction",
    capability: "review",
    kind: "review_preview",
    executor: "03",
    generation: 3,
    loginGroup: "lg-fiction-a",
    // 1116M: 缺数据拒绝入库——正例工单须带完整 metrics/locator(虚构测试数据,非生产兜底)
    payload: {
      metrics: { reviews: 1 },
      accountAlias: "fiction-alias-a",
      businessDay: "2026-12-19",
      metricVersion: "fiction-mv-1",
    },
    ...over,
  };
}

function readSide(over = {}) {
  // 只读侧证据: active takeover + 覆盖工单的 active grant
  return {
    "prism_ops_report": {
      enabled: true,
      takeovers: [{
        storeId: "store-fiction-a", platform: "douyin-fiction",
        capability: "review", executor: "03", primaryExecutor: "02", standbyExecutor: "03",
        generation: 3, status: "active", loginGroup: "lg-fiction-a",
        leaseUntilMs: NOW + 900000, inFlightTask: "",
      }],
    },
    "prism_ops_authority": { granted: true, reason: "" },
    "get_manager_state": {
      approvalGrants: [{
        id: "g-fiction-1", workOrderId: "wo-fiction-001",
        storeId: "store-fiction-a", platform: "douyin-fiction",
        status: "active", validFromMs: NOW - 60000, expiresAtMs: NOW + 3600000,
        publishAllowed: false,
      }],
    },
    ...over,
  };
}

async function makeDeps(over = {}) {
  const calls = [];
  const read = over.read ?? readSide();
  const buffer = over.buffer ?? await createPendingReplayBuffer({
    key: "h49-isolated-test-key", store: createMemoryPendingReplayStore(), now: () => NOW,
  });
  const hasRunner = Object.prototype.hasOwnProperty.call(over, "previewRunner");
  return {
    calls,
    buffer,
    invoke: async (cmd, args) => {
      calls.push(cmd);
      const v = read[cmd];
      if (v === undefined) return {};
      if (v instanceof Error) throw v;
      return v;
    },
    previewRunner: hasRunner ? over.previewRunner
      : (async () => ({ rc: 0, evidence: { status: "ok", argv: ["--check"] } })),
    replayBuffer: over.replayBuffer ?? buffer,
    sealedReceipts: over.sealedReceipts ?? new Set(),
    knowledge: Object.prototype.hasOwnProperty.call(over, "knowledge") ? over.knowledge
      : { ingestBusinessFactChecked: async () => ({ status: "confirmed" }) },
    now: () => NOW,
    read,
  };
}

test("有效链路: 五段全过→queued_for_replay(核销在入队后)", async () => {
  const d = await makeDeps();
  const r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "queued_for_replay");
  assert.equal(r.stages.takeover.status, "verified");
  assert.equal(r.stages.approval.status, "verified");
  assert.equal(r.stages.preview.status, "verified");
  assert.equal(r.stages.outbox.status, "queued");
  assert.equal(r.stages.receipt.status, "sealed");
  // 持久化实证: buffer 里真有记录
  const pending = await d.buffer.pending();
  assert.equal(pending.length, 1);
});

test("失败链: 预览 runner 缺席→blocked 不核销不入队", async () => {
  const d = await makeDeps({ previewRunner: undefined });
  const r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.equal(r.stages.preview.status, "blocked");
  assert.equal(r.stages.receipt, undefined);      // 未核销
  const pending = await d.buffer.pending();
  assert.equal(pending.length, 0);                // 未入队
});

test("失败链: rc 非零→blocked 不核销", async () => {
  const d = await makeDeps({ previewRunner: async () => ({ rc: 3, evidence: { err: "concurrent" } }) });
  const r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.match(String(r.stages.preview.reason), /runner_rc_3/);
});

test("outbox 失败→blocked 且核销未写(下次重试不被吞)", async () => {
  const ledger = new Set();
  const badBuffer = { enqueue: async () => ({ status: "rejected", businessKey: "", reason: "full" }) };
  const d = await makeDeps({ replayBuffer: badBuffer, sealedReceipts: ledger });
  const r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.equal(ledger.size, 0); // 核销没写——恢复后可重试
});

test("active 不凭响应放行: 空 takeovers→blocked", async () => {
  const d = await makeDeps({ read: readSide({ prism_ops_report: { enabled: true, takeovers: [] } }) });
  const r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.match(String(r.stages.takeover.reason), /no_takeover_record/);
});

test("A 判断不凭 active: submission_unknown→blocked 待查", async () => {
  const rd = readSide();
  rd.prism_ops_report.takeovers[0].submissionUnknown = true;
  const d = await makeDeps({ read: rd });
  const r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.match(String(r.stages.takeover.reason), /submission_unknown/);
});

test("执行端核权: 旧代次/旧端复活/租约过期在 runner 前阻断", async () => {
  for (const [name, decision, orderOver] of [
    ["stale", { granted: false, reason: "generation_stale" }, { generation: 2 }],
    ["revived", { granted: false, reason: "executor_mismatch" }, { executor: "02", generation: 3 }],
    ["expired", { granted: false, reason: "lease_expired" }, {}],
  ]) {
    let ran = 0;
    const rd = readSide({ prism_ops_authority: decision });
    const d = await makeDeps({
      read: rd,
      previewRunner: async () => { ran += 1; return { rc: 0, evidence: { status: "ok" } }; },
    });
    const r = await runH49WorkOrder(fictionOrder(orderOver), d);
    assert.equal(r.status, "blocked", name);
    assert.equal(ran, 0, `${name} 不得执行 runner`);
    assert.match(String(r.stages.takeover.reason), /authority_denied/);
  }
});


test("执行端核权: cloud-03 与 03 别名归一可通过；订单/端点身份冲突 fail-closed", async () => {
  let d = await makeDeps();
  let r = await runH49WorkOrder(fictionOrder({ executor: "cloud-03" }), { ...d, executorIdentity: "03" });
  assert.equal(r.status, "queued_for_replay");
  assert.equal(r.stages.takeover.executor, "03");

  d = await makeDeps();
  r = await runH49WorkOrder(fictionOrder({ executor: "cloud-03" }), { ...d, executorIdentity: "04" });
  assert.equal(r.status, "blocked");
  assert.match(String(r.stages.takeover.reason), /executor_identity_mismatch/);
});


test("执行端核权: 平台属执行权精确键，空白平台旧行不得顶替当前键", async () => {
  const rd = readSide();
  rd.prism_ops_report.takeovers[0].platform = "";
  const d = await makeDeps({ read: rd });
  const r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.match(String(r.stages.takeover.reason), /no_takeover_record/);
});

test("执行端核权: 同键双持与在途未核销均 fail-closed", async () => {
  const rd = readSide();
  rd.prism_ops_report.takeovers.push({ ...rd.prism_ops_report.takeovers[0] });
  let d = await makeDeps({ read: rd });
  let r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.match(String(r.stages.takeover.reason), /dual_authority_conflict/);

  const rd2 = readSide();
  rd2.prism_ops_report.takeovers[0].inFlightTask = "task-fiction-inflight";
  d = await makeDeps({ read: rd2 });
  r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.match(String(r.stages.takeover.reason), /in_flight_unresolved/);
});

test("执行端核权: 审批后执行边界失去授权 → preview blocked 且 runner 不执行", async () => {
  let calls = 0;
  const d = await makeDeps({
    previewRunner: async () => { throw new Error("runner_must_not_run"); },
  });
  const baseInvoke = d.invoke;
  d.invoke = async (cmd, args) => {
    if (cmd === "prism_ops_authority") {
      calls += 1;
      return calls === 1 ? { granted: true } : { granted: false, reason: "generation_stale" };
    }
    return baseInvoke(cmd, args);
  };
  const r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.equal(r.stages.preview.status, "blocked");
  assert.match(String(r.stages.preview.reason), /generation_stale/);
  assert.equal(calls, 2);
});


test("执行端核权: outbox 入队前失去授权 → 不写待回传", async () => {
  let denied = false;
  let enqueued = 0;
  const d = await makeDeps({
    previewRunner: async () => {
      denied = true; // 执行中发生切换/回切;runner 结束后不得再写 outbox
      return { rc: 0, evidence: { status: "ok", argv: ["--check"] } };
    },
    replayBuffer: { enqueue: async () => { enqueued += 1; return { status: "queued", businessKey: "x" }; } },
  });
  const baseInvoke = d.invoke;
  d.invoke = async (cmd, args) => {
    if (cmd === "prism_ops_authority") {
      return denied ? { granted: false, reason: "generation_stale" } : { granted: true };
    }
    return baseInvoke(cmd, args);
  };
  const r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.equal(r.stages.outbox.status, "blocked");
  assert.match(String(r.stages.outbox.reason), /generation_stale/);
  assert.equal(r.stages.outbox.boundary, "outbox_enqueue");
  assert.equal(enqueued, 0);
});

test("执行端核权: receipt 核销前失去授权 → 不写完成回执", async () => {
  let denied = false;
  const ledger = new Set();
  const d = await makeDeps({
    sealedReceipts: ledger,
    knowledge: {
      ingestBusinessFactChecked: async () => {
        denied = true; // ingest 期间发生切换;旧代次不得继续写核销
        return { status: "confirmed" };
      },
    },
  });
  const baseInvoke = d.invoke;
  d.invoke = async (cmd, args) => {
    if (cmd === "prism_ops_authority") {
      return denied ? { granted: false, reason: "executor_mismatch" } : { granted: true };
    }
    return baseInvoke(cmd, args);
  };
  const r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.equal(r.stages.receipt.status, "blocked");
  assert.match(String(r.stages.receipt.reason), /executor_mismatch/);
  assert.equal(r.stages.receipt.boundary, "receipt_seal");
  assert.equal(ledger.size, 0);
  const pending = await d.buffer.pending();
  assert.equal(pending.length, 1, "outbox 已入队但核销未写,恢复后应由幂等/重试路径处理");
});

test("B 核验: publishAllowed 的 grant 不算覆盖", async () => {
  const rd = readSide();
  rd.get_manager_state.approvalGrants[0].publishAllowed = true;
  const d = await makeDeps({ read: rd });
  const r = await runH49WorkOrder(fictionOrder(), d);
  assert.equal(r.status, "blocked");
  assert.match(String(r.stages.approval.reason), /no_covering/);
});

test("重启恢复: 核销台账恢复后重复跑=already_sealed 不重复入队", async () => {
  const ledger = new Set();
  const d1 = await makeDeps({ sealedReceipts: ledger });
  const r1 = await runH49WorkOrder(fictionOrder(), d1);
  assert.equal(r1.stages.receipt.status, "sealed");
  // 模拟重启: 同 ledger 新 deps
  const d2 = await makeDeps({ sealedReceipts: ledger });
  const r2 = await runH49WorkOrder(fictionOrder(), d2);
  assert.equal(r2.stages.receipt.status, "already_sealed");
  const pending = await d2.buffer.pending();
  // 0948M: 核销查重前移——已核销工单重启后连队都不入(防重在 seal 不在 D 幂等)
  assert.equal(pending.length, 0);
});

test("只读白名单: 写命令结构不可达", async () => {
  const invoked = [];
  const ro = makeH49ReadOnlyInvoke(async (cmd) => { invoked.push(cmd); return {}; });
  await assert.rejects(() => ro("upsert_approval_grant", {}), /orchestrator_read_only/);
  await ro("get_manager_state");
  assert.deepEqual(invoked, ["get_manager_state"]);
});

// ── 真子进程隔离验证(0613M): spawnSync 独立 PID 共享 seal 文件,非同进程两对象 ──
test("两独立子进程共用 seal 文件: PID 不同 + already_sealed", async () => {
  const { spawnSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "h49-seal-proc-"));
  const sealFile = path.join(dir, "sealed.jsonl");
  const bundlePath = path.join(dir, "orch-bundle.mjs");
  const childPath = path.join(dir, "child.mjs");
  await build({
    stdin: { contents: 'export * from "./src/prism-h49-orchestrator";', resolveDir: process.cwd() },
    bundle: true, write: true, outfile: bundlePath, platform: "node", format: "esm",
  });
  const bundleUrl = pathToFileURL(bundlePath).href;
  fs.writeFileSync(childPath, `
const p = await import(${JSON.stringify(bundleUrl)});
const [mode, sealFile, key] = process.argv.slice(2);
const ledger = p.createSealedFileLedger(sealFile);
if (mode === "seal") { ledger.add(key); console.log(JSON.stringify({pid: process.pid, sealed: key})); }
else if (mode === "check") { console.log(JSON.stringify({pid: process.pid, has: ledger.has(key)})); }
else if (mode === "crash") { ledger.add(key); console.log(JSON.stringify({pid: process.pid, wrote: key})); process.exit(3); }
`);
  const keyA = "wo-fiction-001|gen:3";
  const keyB = "wo-fiction-002|gen:1"; // 全新键——崩溃写入的证据不得与已有键混淆
  const logs = [];
  const run = (mode, key) => {
    const r = spawnSync(process.execPath, [childPath, mode, sealFile, key], { encoding: "utf8" });
    logs.push({ mode, key, status: r.status, pid_line: r.stdout.trim(), stderr: r.stderr.slice(0, 300) });
    return r;
  };
  // 子进程 A(独立 PID): 写核销 keyA
  const a = run("seal", keyA);
  assert.equal(a.status, 0, `seal 子进程失败: ${a.stderr}`);
  const pidA = JSON.parse(a.stdout.trim()).pid;
  // 子进程 B(独立 PID): 读同一文件
  const b = run("check", keyA);
  assert.equal(b.status, 0);
  const outB = JSON.parse(b.stdout.trim());
  assert.notEqual(outB.pid, pidA, "必须是不同 PID 的独立进程");
  assert.equal(outB.has, true, "独立进程必须读到 A 的核销记录");
  // ── 崩溃恢复对照(全新键 keyB): 写前查=absent → 崩溃写 → 写后查=present ──
  const pre = run("check", keyB);
  assert.equal(JSON.parse(pre.stdout.trim()).has, false, "写前对照: keyB 必须不存在");
  const c = run("crash", keyB); // 写 keyB 后 exit(3) 模拟中途退出
  assert.equal(c.status, 3, "崩溃进程应以非零码退出");
  const d = run("check", keyB); // 新进程重启后读
  assert.equal(d.status, 0);
  const outD = JSON.parse(d.stdout.trim());
  assert.equal(outD.has, true, "崩溃前写入的 keyB 必须在新进程可读(写后对照)");
  assert.notEqual(outD.pid, JSON.parse(c.stdout.trim()).pid, "恢复进程必须是新 PID");
  // 原始日志+文件落盘
  const rawLines = fs.readFileSync(sealFile, "utf8").trim().split("\n");
  assert.equal(rawLines.length, 2, "keyA 与 keyB 各一条");
  if (process.env.H49_SEAL_EVIDENCE_DIR) {
    const outDir = process.env.H49_SEAL_EVIDENCE_DIR;
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "h49-seal-process-log.json"),
      JSON.stringify({ sealFile, keyA, keyB, logs, rawLines }, null, 2));
  }
});

test("编排层调用记录无模型命令(TS层真实自记,非全链路证明)", async () => {
  const d = await makeDeps();
  const r = await runH49WorkOrder(fictionOrder(), d);
  const modelCmds = r.invokeLog.filter(c => /model|infer|generate|chat|complet/i.test(c));
  assert.equal(modelCmds.length, 0);
  assert.ok(r.invokeLog.includes("prism_ops_report"));
});
