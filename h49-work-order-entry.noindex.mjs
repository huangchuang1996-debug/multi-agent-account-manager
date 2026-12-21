// H49 工单真实入口(node 宿主): runH49WorkOrder 的真实调用点——不再只有定义。
// 用法: node h49-work-order-entry.mjs --iso <dir> --order <order.json>
// 隔离目录契约(与 rust 侧虚构快照同构,但每段走真实依赖):
//   evidence/<cmd>.json   invoke 只读证据(prism_ops_report/get_manager_state)
//   runner.json           {"ops":{"review_check":[argv...],"collect":[argv...]},"cwd":"."}
//                         ——真实子进程 spawn,末行 stdout JSON 作 evidence
//   mem.json              {"availableMb":N,"commitHeadroomMb":N}(可选;缺省=不达阈值退让,不虚构达标)
//   replay/               D 真队列文件目录(createPendingReplayBuffer 持久化)
//   sealed.jsonl          核销台账(跨进程共享文件账本)
//   knowledge/host.json   TrustedKnowledgeHost 执行事件队列文件
//   result.json           本次 runH49WorkOrder 结果全量落盘(可追溯)
// 全程不写生产、不发顾客、不动网络系统;runner 未配=如实 blocked(no_runner_wired)。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";
import { pathToFileURL } from "node:url";

function argOf(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
}
const ISO = argOf("--iso");
const ORDER_FILE = argOf("--order");
if (!ISO || !ORDER_FILE) {
  console.error("usage: node h49-work-order-entry.mjs --iso <dir> --order <order.json>");
  process.exit(2);
}

async function main() {
  // 打包 orchestrator+knowledge 依赖树(node 宿主,不进 UI bundle)
  const bundlePath = path.join(ISO, ".orch-bundle.mjs");
  await build({
    stdin: {
      contents:
        'export * from "./src/prism-h49-orchestrator";export * from "./src/prism-knowledge-outbox";export * from "./src/prism-knowledge-host";export * from "./src/prism-knowledge-work-order-queue";export * from "./src/prism-h49-collect-controller";',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: true,
    outfile: bundlePath,
    platform: "node",
    format: "esm",
  });
  const P = await import(pathToFileURL(bundlePath).href);
  const order = JSON.parse(fs.readFileSync(ORDER_FILE, "utf8"));

  // ── D 原子占位+归属校验: 文件锁事务内抢占业务键,先核授权与业务指纹再执行 ──
  // claimed=本实例执行权(stolen=接管过期持有);claimed-by-other=他进程执行中不得跑;
  // already-pending=已转正待回传→核业务指纹,一致才 resumed_replay,不一致=冲突停住。
  const replayBuffer = await P.createTrustedPendingReplayBuffer({
    key: `h49-entry-${order.orderId}`,
    filePath: path.join(ISO, "replay", "queue.json"),
    flushHeartbeat: true,
    now: () => Date.now(),
  });
  const stable = (v) =>
    v === null || typeof v !== "object" ? JSON.stringify(v)
      : Array.isArray(v) ? `[${v.map(stable).join(",")}]`
      : `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",")}}`;
  const crypto = await import("node:crypto");
  const businessFingerprint = crypto.createHash("sha256").update(stable({
    storeId: order.storeId, platform: order.platform, capability: order.capability,
    kind: order.kind, businessDay: order.payload?.businessDay,
    metricVersion: order.payload?.metricVersion, accountAlias: order.payload?.accountAlias,
    metrics: order.payload?.metrics,
  })).digest("hex").slice(0, 24);
  // 指纹随 claim 载荷进占位,也随工单 payload 进正式 event——stored 可比对
  order.payload = { ...(order.payload ?? {}), businessFingerprint };
  const claimOp = P.workOrderClaimOperation(order.orderId);
  claimOp.input.payload.fingerprint = businessFingerprint;
  const claim = await replayBuffer.claim(claimOp, { leaseMs: 10 * 60_000 });
  const shortResult = async (status, extra) => {
    const result = { status, orderId: order.orderId, fingerprint: businessFingerprint, ...extra, stages: {} };
    fs.mkdirSync(ISO, { recursive: true });
    fs.writeFileSync(path.join(ISO, "result.json"), JSON.stringify({ order, result, ranAt: new Date().toISOString(), pid: process.pid }, null, 2));
    console.log(JSON.stringify({ status: result.status, ...extra }));
    process.exitCode = 0;
  };
  if (claim.status === "claimed-by-other") {
    await shortResult("blocked", { replay: { reason: "order_in_flight_by_other_owner", businessKey: claim.businessKey, owner: claim.item?.ownerId } });
    return;
  }
  if (claim.status === "already-pending") {
    const storedFp = claim.item?.operation?.input?.payload?.businessFingerprint;
    if (storedFp && storedFp !== businessFingerprint) {
      await shortResult("blocked", { replay: { reason: `replay_conflict:fingerprint_mismatch`, businessKey: claim.businessKey, storedFp, wantFp: businessFingerprint } });
      return;
    }
    await shortResult("resumed_replay", { replay: { businessKey: claim.businessKey, enqueuedAt: claim.item?.createdAt, attempts: claim.item?.attempts } });
    return;
  }
  if (claim.status === "rejected" || claim.status === "conflict") {
    await shortResult("blocked", { replay: { reason: `claim_${claim.status}:${claim.reason ?? ""}`, businessKey: claim.businessKey } });
    return;
  }
  const claimed = claim.status === "claimed";
  const stolen = claim.stolen === true;

  const evDir = path.join(ISO, "evidence");
  const runnerSpec = fs.existsSync(path.join(ISO, "runner.json"))
    ? JSON.parse(fs.readFileSync(path.join(ISO, "runner.json"), "utf8"))
    : null;

  const deps = {
    // invoke: 只读证据文件——与 rust 版虚构快照同构,实跑时由宿主预置真实导出
    invoke: async (cmd) => {
      const f = path.join(evDir, `${cmd}.json`);
      if (!fs.existsSync(f)) throw new Error(`evidence_missing:${cmd}`);
      return JSON.parse(fs.readFileSync(f, "utf8"));
    },
    // previewRunner: 真实子进程——spawn runner.json 声明的 argv,末行 JSON 作 evidence
    previewRunner: runnerSpec
      ? async (op) => {
          const argv = runnerSpec.ops?.[op];
          if (!argv) return { rc: 2, evidence: { error: `op_not_declared:${op}` } };
          const r = spawnSync(argv[0], argv.slice(1), {
            cwd: runnerSpec.cwd || ISO,
            encoding: "utf8",
            timeout: (runnerSpec.timeoutMs ?? 300_000),
          });
          const lines = (r.stdout ?? "").trim().split("\n").filter(Boolean);
          let evidence = {};
          try {
            evidence = JSON.parse(lines[lines.length - 1] ?? "{}");
          } catch {
            evidence = { raw_tail: lines.slice(-3).join("\n"), parse: "non-json" };
          }
          return {
            rc: r.status ?? -1,
            evidence: { ...evidence, pid: r.pid, argv: [argv[0], ...argv.slice(1).map((a) => (a.length > 60 ? a.slice(0, 60) + "…" : a))] },
            notExecuted: evidence.notExecuted === true,
          };
        }
      : undefined,
    // 1341M-D: 身份只认主线授权服务产出 grant——宿主预置 ISO/grants/<orderId>.json
    // (verified/verifier/subjectId/verifiedAt/expiresAt);缺文件即无授权→desktop-local→D 门独立拒。
    authorizedIdentity: (o) => {
      const gp = path.join(ISO, "grants", `${o.orderId}.json`);
      if (!fs.existsSync(gp)) return undefined;
      try { return JSON.parse(fs.readFileSync(gp, "utf8")); } catch { return undefined; }
    },
    // D 真队列: 上面已建的持久化文件队列(预检通过才走到这)
    replayBuffer,
    sealedReceipts: P.createSealedFileLedger(path.join(ISO, "sealed.jsonl")),
    // knowledge: 真 TrustedKnowledgeHost——D 原件门 ingestBusinessFactChecked 独立核验
    knowledge: await (async () => {
      const host = await P.createTrustedKnowledgeHost({
        key: `h49-entry-knowledge-${order.orderId}`,
        filePath: path.join(ISO, "knowledge", "host-queue.json"),
        now: () => Date.now(),
      });
      return { ingestBusinessFactChecked: (input, opts) => host.ingestBusinessFactChecked(input, opts) };
    })(),
    // 8GB 串行单采控制器: probe 取 mem.json(宿主预置真实探测)——缺省=不达阈值退让不虚构
    collectController: new P.H49CollectController({
      probe: () => {
        const mf = path.join(ISO, "mem.json");
        if (fs.existsSync(mf)) {
          try {
            return JSON.parse(fs.readFileSync(mf, "utf8"));
          } catch { /* fallthrough */ }
        }
        return { availableMb: 0, commitHeadroomMb: 0 }; // 无真实探测=不达阈值退让(保守)
      },
      waitPollMs: 1000,
      waitTimeoutMs: 60_000,
      lockFile: path.join(ISO, "collect.lock"),
    }),
    now: () => Date.now(),
  };

  const result = await P.runH49WorkOrder(order, deps);
  // 归属收尾: outbox 已转正(同 owner enqueue 自动把 claim 占位换成真载荷);
  // 未到 outbox 的失败执行→释放占位不留锁(重试可走正常流程),核验失败绝不标成功。
  const outboxSt = result.stages?.outbox?.status;
  if (!(outboxSt === "queued" || outboxSt === "duplicate" || outboxSt === "already-pending")) {
    try { await replayBuffer.releaseClaim(P.workOrderEventBusinessKey(order.orderId)); } catch { /* best effort */ }
  }
  result.claim = { claimed, stolen, businessKey: claim.businessKey };
  fs.mkdirSync(ISO, { recursive: true });
  fs.writeFileSync(
    path.join(ISO, "result.json"),
    JSON.stringify({ order, result, ranAt: new Date().toISOString(), pid: process.pid }, null, 2),
  );
  console.log(JSON.stringify({ status: result.status, stages: Object.fromEntries(Object.entries(result.stages).map(([k, v]) => [k, v.status])), claim: result.claim }));
}

main().catch((e) => {
  console.error("entry_fatal:" + (e?.stack ?? e));
  process.exit(1);
});
