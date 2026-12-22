// H49 主线编排器 v2(0413M P0 修正): 单一工单走 A接管核验→B预留核验→唯一原程序预览→D待回传→回执核销。
// 修正原则: 未验证绝不成功——任何段失败即 blocked;核销放最后一步(持久化确认后才写账);
// 未知先回查;modelCalls 不声明常量而以调用记录仪实测;invoke 仅白名单读命令(禁生产写)。

// D 正式接口由调用方注入(replayBuffer.enqueue)——本文件不直接依赖 store 类型。

export interface H49WorkOrder {
  orderId: string;
  storeId: string;
  platform?: string;
  capability: string; // "review"|"collect"
  kind: "review_preview" | "collect";
  // Optional fencing claim carried by the assignment. The authoritative check
  // compares it with the current holder; stale generations and revived old
  // executors are denied before the runner is reached.
  executor?: string;
  generation?: number;
  loginGroup?: string;
  payload?: Record<string, unknown>;
}

import type { PendingOperation } from "./prism-knowledge-outbox";
import type { ExecutionEventInput } from "./prism-knowledge";
import { resolveAuthorizedActorIdentity, type AuthorizedIdentityGrant } from "./prism-knowledge-host";
import type { ActorRef } from "./prism-knowledge";

// D 正式接口: createPendingReplayBuffer 返回体的 enqueue 面(真实 PendingOperation 联合)
export interface H49ReplayBuffer {
  enqueue(op: PendingOperation): Promise<{
    status: "queued" | "duplicate" | "conflict" | "rejected";
    businessKey: string;
    reason?: string;
    item?: unknown;
  }>;
}

export interface H49OrchestratorDeps {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  previewRunner?: (op: string) => Promise<{ rc: number; evidence?: Record<string, unknown>; notExecuted?: boolean }>;
  replayBuffer?: H49ReplayBuffer;      // D 正式 buffer(注入)
  sealedReceipts?: { has(key: string): boolean; add(key: string): void }; // 核销台账(Set 或文件账本)
  // 1046M: 飞书原件 ingest 门——D receipt-to-original 判定;未注入=not_wired 阻断。
  knowledge?: {
    ingestBusinessFactChecked(input: unknown, opts?: unknown): Promise<{ status: string; reason?: string }>;
  };
  // 1056M: 8GB 串行单采控制器——collect 类工单注入则经其排队(生产调用路径)。
  collectController?: {
    submit(job: { businessKey: string; storeId: string; channel: string; run: () => Promise<{ rc: number; output?: string; notExecuted?: boolean }> }): Promise<{ status: string; rc?: number; output?: string; waitedMs?: number }>;
  };
  // 1341M-D: 主线真实授权服务产出的身份 grant——工单自证 actorIdentity 不再作为身份来源;
  // 缺/不全 grant → resolveAuthorizedActorIdentity ok:false,编排如实回落 desktop-local(D 原件门独立拒)。
  authorizedIdentity?: (order: H49WorkOrder) => AuthorizedIdentityGrant | undefined | Promise<AuthorizedIdentityGrant | undefined>;
  // Local executor identity injected by the endpoint deployment. When both the
  // order and the endpoint declare identities they must agree; neither is trusted
  // until prism_ops_authority confirms holder + latest generation + live lease.
  executorIdentity?: string;
  loginGroup?: string;
  now?: () => number;
}

export interface H49StageResult {
  status: string;
  [k: string]: unknown;
}

export interface H49RunResult {
  status: "queued_for_replay" | "blocked";
  orderId: string;
  // 模型调用实测: 记录全部 invoke 命令——模型类命令(推理/生成)在编排层从不发起,
  // 由证据列表实测支撑,而非声明常量。
  invokeLog: string[];
  stages: {
    takeover?: H49StageResult;
    approval?: H49StageResult;
    preview?: H49StageResult;
    outbox?: H49StageResult;
    knowledge?: H49StageResult;
    receipt?: H49StageResult;
  };
}

interface TakeoverView {
  storeId: string; platform?: string; capability: string;
  executor: string; generation: number; status: string;
  loginGroup?: string; primaryExecutor?: string; standbyExecutor?: string;
  inFlightTask?: string; submissionUnknown?: boolean; leaseUntilMs?: number;
}
interface AuthorityDecisionView { granted?: unknown; reason?: unknown }
interface OpsStatusView { takeovers?: TakeoverView[] }
interface ApprovalGrantView {
  id: string; workOrderId: string; storeId: string; platform: string;
  status: string; validFromMs: number; expiresAtMs: number;
  actions?: string[]; publishAllowed?: boolean; externalSendAllowed?: boolean;
}
interface ManagerSnapshotView { approvalGrants?: ApprovalGrantView[] }

// 白名单读命令——编排器只允许查询,写命令(建授权/改范围/发送)结构上不可达。
const READ_ONLY_CMDS = new Set(["prism_ops_report", "prism_ops_authority", "get_manager_state"]);
const cleanText = (v: unknown) => typeof v === "string" ? v.trim() : "";
// Fold common fleet aliases before comparing order/endpoint claims. Unknown
// non-fleet isolated executors keep their trimmed identity (matching the Rust
// authority check); they are never silently admitted as fleet members.
const executorIdOrSelf = (value: unknown) => {
  const raw = cleanText(value);
  if (!raw) return "";
  if (raw === "五店机") return "windows";
  const compact = raw.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^(cloudmachine|cloud|yun|vm)/, "");
  const aliases: Record<string, string> = {
    "1": "01", "01": "01", "2": "02", "02": "02", "3": "03", "03": "03",
    "4": "04", "04": "04", "5": "05", "05": "05", "10": "10", "11": "11",
    windows: "windows", storemachine: "windows", wudian: "windows", wudianji: "windows",
  };
  return aliases[compact] ?? raw;
};

export function makeH49ReadOnlyInvoke(
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>,
) {
  return async (cmd: string, args?: Record<string, unknown>) => {
    if (!READ_ONLY_CMDS.has(cmd)) {
      throw new Error(`orchestrator_read_only: ${cmd}`);
    }
    return invoke(cmd, args);
  };
}

export function makeH49ReceiptKey(r: { orderId: string; stages: H49RunResult["stages"] }): string {
  const gen = (r.stages.takeover?.generation as number) ?? 0;
  return `${r.orderId}|gen:${gen}`;
}

// 0948M 独立复验: runner rc=0 不足为凭——evidence 须有正向业务终态。
// 负向/未决→failed;无 evidence 或无终态字段→unverified(缺执行凭证不放行)。
const TERMINAL_OK = new Set(["ok", "verified", "pass", "passed", "prepared", "done", "healthy", "ready"]);
const TERMINAL_BAD = new Set(["failed", "error", "pending", "timeout", "held", "blocked", "unknown"]);

// 1027M: 全信号核验——status/ok/checks 任一负向即 failed;矛盾输入不得误核销。
// status=ok 但 ok=false、checks 任一 failed、status 未决但 ok=true,均不得 verified。
export function h49BusinessTerminal(ev: Record<string, unknown> | undefined): "verified" | "failed" | "unverified" {
  if (!ev || typeof ev !== "object") return "unverified";
  let positive = false;
  const s = (ev.status ?? ev.state) as unknown;
  if (typeof s === "string") {
    if (TERMINAL_BAD.has(s)) return "failed";
    if (TERMINAL_OK.has(s)) positive = true;
  }
  if (ev.ok === false) return "failed";
  if (ev.ok === true) positive = true;
  const checks = ev.checks;
  if (checks && typeof checks === "object" && !Array.isArray(checks)) {
    const vals = Object.values(checks as Record<string, unknown>);
    if (vals.some((v) => v === "failed" || v === "error" || v === false)) return "failed";
    if (vals.length && vals.every((v) => v === "ok" || v === "pass" || v === "verified" || v === true)) positive = true;
  }
  return positive ? "verified" : "unverified";
}

// 文件持久化核销台账(node 宿主专用——两独立进程可共用同一文件验证重启/中途退出)。
// WebView 不用——面板走后端命令;此实现供测试与守护进程。
export interface H49SealedFile {
  has(key: string): boolean;
  add(key: string): void;
  path: string;
}

export function createSealedFileLedger(
  filePath: string,
  io?: { readFileSync(p: string): string; appendFileSync(p: string, s: string): void; mkdirSync(p: string, o: {recursive: boolean}): void; dirname(p: string): string },
): H49SealedFile {
  const fsmod = io ?? (() => {
    // 惰性取 node 内置——调用方(node 宿主)保证 process.getBuiltinModule 可用
    const p = (globalThis as { process?: { getBuiltinModule?(n: string): unknown } }).process;
    if (!p?.getBuiltinModule) throw new Error("sealed file ledger requires node host");
    const fs = p.getBuiltinModule("node:fs") as { readFileSync(p: string, o: string): string; appendFileSync(p: string, s: string): void; mkdirSync(p: string, o: {recursive: boolean}): void };
    const path = p.getBuiltinModule("node:path") as { dirname(p: string): string };
    return {
      readFileSync: (fp: string) => fs.readFileSync(fp, "utf8"),
      appendFileSync: (fp: string, s: string) => fs.appendFileSync(fp, s),
      mkdirSync: (fp: string, o: {recursive: boolean}) => fs.mkdirSync(fp, o),
      dirname: (fp: string) => path.dirname(fp),
    };
  })();
  const read = (): Set<string> => {
    try {
      const raw = fsmod.readFileSync(filePath);
      return new Set(
        raw.split("\n").filter(Boolean).map((l) => {
          try { return (JSON.parse(l) as { key?: string }).key ?? ""; } catch { return ""; }
        }).filter(Boolean),
      );
    } catch {
      return new Set();
    }
  };
  return {
    path: filePath,
    has(key) { return read().has(key); },
    add(key) {
      fsmod.mkdirSync(fsmod.dirname(filePath), { recursive: true });
      fsmod.appendFileSync(filePath, JSON.stringify({ key, at: Date.now() }) + "\n");
    },
  };
}

export async function runH49WorkOrder(
  order: H49WorkOrder,
  deps: H49OrchestratorDeps,
): Promise<H49RunResult> {
  const now = deps.now ?? Date.now;
  const invokeLog: string[] = [];
  const invoked = async (cmd: string, args?: Record<string, unknown>) => {
    invokeLog.push(cmd);
    return deps.invoke(cmd, args);
  };
  const result: H49RunResult = {
    status: "blocked",
    orderId: order.orderId,
    invokeLog,
    stages: {},
  };
  const blocked = (stage: keyof H49RunResult["stages"], reason: string, extra?: Record<string, unknown>) => {
    result.stages[stage] = { status: "blocked", reason, ...(extra ?? {}) };
    return result;
  };

  // ── 身份解析(1341M-D): 只认主线授权服务产出的 grant(resolveAuthorizedActorIdentity)——
  // 工单 payload.actorIdentity 等自证字段不再作为来源;缺/不全 grant 如实回落
  // desktop-local 本机执行端,D 原件门独立拒(防护成立,核验失败不标成功)。
  const nowMs0 = now();
  const identityGrant = deps.authorizedIdentity ? await deps.authorizedIdentity(order) : undefined;
  const resolvedIdentity = resolveAuthorizedActorIdentity(identityGrant ?? null, nowMs0);
  const actorIdentity: ActorRef["identity"] = resolvedIdentity.ok
    ? resolvedIdentity.identity
    : { verified: true, verifier: "desktop-local" as const, subjectId: "h49-orchestrator", verifiedAt: nowMs0 };

  // ── 段 1: A 接管核验(只读真判断——不凭空响应/active 放行) ──
  const ops = (await invoked("prism_ops_report", { action: "status" })) as OpsStatusView;
  const leases = (ops.takeovers ?? []).filter((t) =>
    t.storeId === order.storeId &&
    t.capability === order.capability &&
    (!order.platform || t.platform === order.platform),
  );
  if (leases.length === 0) return blocked("takeover", "no_takeover_record");
  const leaseKeys = new Set(leases.map((t) => [
    cleanText(t.storeId), cleanText(t.platform), cleanText(t.capability),
  ].join("|")));
  if (leaseKeys.size !== leases.length) {
    return blocked("takeover", "dual_authority_conflict", { matches: leases.length });
  }
  if (!order.platform && leases.length !== 1) {
    return blocked("takeover", "authority_key_ambiguous", { matches: leases.length });
  }
  const lease = leases[0];
  // 真判断: active 不够——还须 generation>0、executor 已指派、无提交未知态
  if (lease.status !== "active") {
    return blocked("takeover", `lease_not_active:${lease.status}`, { generation: lease.generation });
  }
  if (lease.generation <= 0 || !lease.executor) {
    return blocked("takeover", "lease_evidence_incomplete", { generation: lease.generation });
  }
  if (lease.submissionUnknown === true) {
    return blocked("takeover", "submission_unknown_pending_check", { generation: lease.generation });
  }
  if (cleanText(lease.inFlightTask)) {
    return blocked("takeover", "in_flight_unresolved", { generation: lease.generation });
  }
  // 0948M: 执行权过期不得放行——leaseUntilMs 报送且已过期即阻断(缺失=未报送,标注不判)
  if (typeof lease.leaseUntilMs === "number" && lease.leaseUntilMs <= now()) {
    return blocked("takeover", "lease_expired", {
      generation: lease.generation, leaseUntilMs: lease.leaseUntilMs,
    });
  }
  const orderExecutor = executorIdOrSelf(order.executor);
  const endpointExecutor = executorIdOrSelf(deps.executorIdentity);
  if (orderExecutor && endpointExecutor && orderExecutor !== endpointExecutor) {
    return blocked("takeover", "executor_identity_mismatch", {
      orderExecutor, endpointExecutor,
    });
  }
  // 兼容旧调用方时以快照持有者作为声明值;真正的防复活/防旧代次仍由后端
  // prism_ops_authority 在持久化当前快照上重判,不是信任这份可能过期的 status。
  const claimedExecutor = orderExecutor || endpointExecutor || executorIdOrSelf(lease.executor);
  const claimedGeneration = Number.isInteger(order.generation) && (order.generation as number) > 0
    ? order.generation as number
    : lease.generation;
  const loginGroup = cleanText(order.loginGroup) || cleanText(deps.loginGroup) || cleanText(lease.loginGroup);
  if (!claimedExecutor || !loginGroup || !(claimedGeneration > 0)) {
    return blocked("takeover", "authority_claim_incomplete", {
      generation: lease.generation,
      executor: claimedExecutor || "absent",
    });
  }
  const authorityArgs = {
    storeId: order.storeId,
    platform: order.platform ?? lease.platform ?? "",
    capability: order.capability,
    loginGroup,
    executor: claimedExecutor,
    generation: claimedGeneration,
  };
  const checkAuthority = async (): Promise<{ ok: true } | { ok: false; reason: string }> => {
    let decision: AuthorityDecisionView;
    try {
      decision = (await invoked("prism_ops_authority", { ...authorityArgs, atMs: now() })) as AuthorityDecisionView;
    } catch {
      return { ok: false, reason: "authority_query_unavailable" };
    }
    if (decision?.granted !== true) {
      const reason = cleanText(decision?.reason) || "authority_unconfirmed";
      return { ok: false, reason: `authority_denied:${reason}` };
    }
    return { ok: true };
  };
  const authority = await checkAuthority();
  if (!authority.ok) {
    return blocked("takeover", authority.reason, {
      generation: claimedGeneration,
      executor: claimedExecutor,
    });
  }
  result.stages.takeover = {
    status: "verified", generation: claimedGeneration, executor: claimedExecutor,
    leaseUntilMs: lease.leaseUntilMs ?? "absent",
    contract: "prism_ops_authority",
  };

  // ── 段 1.5: 同单同代次核销查重前移——已核销直接返回,不重复执行 runner ──
  const earlyKey = makeH49ReceiptKey(result);
  if (deps.sealedReceipts?.has(earlyKey)) {
    result.stages.receipt = { status: "already_sealed", key: earlyKey };
    result.status = "queued_for_replay";
    return result;
  }

  // ── 段 2: B 预留核验(只读——查既有 grant 覆盖,不建授权不改范围) ──
  const snap = (await invoked("get_manager_state")) as ManagerSnapshotView;
  const nowMs = now();
  const grant = (snap.approvalGrants ?? []).find((g) =>
    g.workOrderId === order.orderId &&
    g.storeId === order.storeId &&
    (!order.platform || g.platform === order.platform) &&
    g.status === "active" &&
    g.validFromMs <= nowMs && g.expiresAtMs > nowMs &&
    g.publishAllowed === false && g.externalSendAllowed !== true,
  );
  if (!grant) {
    return blocked("approval", "no_covering_active_grant");
  }
  result.stages.approval = { status: "verified", grantId: grant.id, expiresAtMs: grant.expiresAtMs };

  // ── 段 3: 唯一原程序预览(未验证绝不算成功) ──
  // 1056M: collect 类工单经 H49CollectController——串行单采+排队退让+资源回升幂等恢复。
  // 非 collect 走注入 previewRunner;两者缺一即阻断。执行边界再核一次同一
  // holder+generation+lease: 审批等待期间发生切换/回切或旧端复活时不得落 runner。
  const authorityAtExecution = await checkAuthority();
  if (!authorityAtExecution.ok) {
    return blocked("preview", authorityAtExecution.reason, {
      generation: claimedGeneration,
      executor: claimedExecutor,
      boundary: "execution",
    });
  }
  const op = order.kind === "collect" ? "collect" : "review_check";
  let pv: { rc: number; evidence?: Record<string, unknown> };
  if (order.kind === "collect" && deps.collectController) {
    const outcome = await deps.collectController.submit({
      businessKey: `collect|${order.orderId}`,
      storeId: order.storeId,
      channel: order.platform ?? "unknown",
      run: async () => {
        const r = await deps.previewRunner!(op);
        // 1116M: rc4 不自动推断未执行——仅 runner 显式 notExecuted:true(已证实未执行)才标记,
        // 否则落 needs_recheck 留待回查。
        return { rc: r.rc, output: JSON.stringify(r.evidence ?? {}), notExecuted: r.notExecuted === true };
      },
    });
    if (outcome.status === "duplicate") {
      return blocked("preview", "collect_already_running_or_done");
    }
    if (outcome.status === "resource_wait_timeout" || outcome.status === "capacity_busy") {
      return blocked("preview", `resource_${outcome.status}`);
    }
    if (outcome.status === "resource_failed" || outcome.status === "needs_recheck") {
      return blocked("preview", `collect_${outcome.status}_rc${"rc" in outcome ? outcome.rc : ""}`);
    }
    pv = { rc: 0, evidence: outcome.output ? JSON.parse(outcome.output) : undefined };
  } else {
    if (!deps.previewRunner) {
      return blocked("preview", "no_runner_wired");
    }
    try {
      pv = await deps.previewRunner(op);
    } catch (e) {
      return blocked("preview", `runner_error:${String(e)}`);
    }
  }
  if (pv.rc !== 0) {
    return blocked("preview", `runner_rc_${pv.rc}`, { evidence: pv.evidence });
  }
  // 0948M: rc=0 不算成功——核 evidence 业务终态(缺凭证/负向/未决一律阻断)
  const term = h49BusinessTerminal(pv.evidence);
  if (term !== "verified") {
    return blocked("preview", `business_terminal_${term}`, { evidence: pv.evidence });
  }
  result.stages.preview = { status: "verified", rc: pv.rc, evidence: pv.evidence };

  // ── 段 4: D 待回传(正式 buffer.enqueue——持久化确认才算) ──
  if (!deps.replayBuffer) {
    return blocked("outbox", "no_replay_buffer_wired");
  }
  // Outbox enqueue is itself a write. Re-check the same fencing tuple immediately
  // before it so a stale/revived endpoint cannot continue writing after approval
  // or after the preview runner has completed.
  const authorityAtOutbox = await checkAuthority();
  if (!authorityAtOutbox.ok) {
    return blocked("outbox", authorityAtOutbox.reason, {
      generation: claimedGeneration,
      executor: claimedExecutor,
      boundary: "outbox_enqueue",
    });
  }
  let enq;
  try {
    const input: ExecutionEventInput = {
        eventId: `h49-${order.orderId}`,
        task: { decisionId: `${order.orderId}-preflight`, taskId: order.orderId, version: 1 },
        kind: "observation",
        occurredAt: nowMs,
        actor: { seat: "h49-orchestrator", identity: actorIdentity },
        scope: { storeIds: [order.storeId] },
        payload: {
          orderId: order.orderId,
          takeoverGeneration: lease.generation,
          grantId: grant.id,
          preview: result.stages.preview,
          // 1245M: 业务指纹随 event 入队——stored 待回传可比对载荷冲突(同键不同业务=停住)
          businessFingerprint: (order.payload?.businessFingerprint as string | undefined),
        },
        sourceRefs: [],
      };
    enq = await deps.replayBuffer.enqueue({ kind: "execution-event", input });
  } catch (e) {
    return blocked("outbox", `enqueue_error:${String(e)}`);
  }
  // 1027M: 外层信封 ok=false 与内层 queued 矛盾——待核不核销(不得重复执行)。
  if ((enq as {ok?: unknown}).ok === false) {
    return blocked("outbox", "envelope_ok_false");
  }
  if (enq.status === "rejected" || enq.status === "conflict") {
    return blocked("outbox", `enqueue_${enq.status}:${enq.reason ?? ""}`);
  }
  // 0948M: 队列业务键须含本工单号——错键等于入了他队
  if (!enq.businessKey || !enq.businessKey.includes(order.orderId)) {
    return blocked("outbox", `business_key_mismatch:${enq.businessKey ?? ""}`);
  }
  result.stages.outbox = { status: enq.status, businessKey: enq.businessKey };

  // ── 段 4b: 飞书原件核验——D ingestBusinessFactChecked receipt-to-original 门 ──
  // 已入队≠已上原件;执行回执(队列 event)与经营事实(business fact)两类对象分开——
  // 此处构造真 BusinessFactInput(locator/metrics/evidence/actor)过原件核验门,
  // confirmed 才核销。未接入=如实阻断。
  if (!deps.knowledge) {
    return blocked("knowledge", "host_not_wired");
  }
  // 1116M: 去虚构兜底——metrics/locator 缺字段拒绝入库,不补 reviews:1 或 executor 占位。
  const metrics = order.payload?.metrics as Record<string, number | null> | undefined;
  if (!metrics || Object.keys(metrics).length === 0) {
    return blocked("knowledge", "metrics_missing_refuse_ingest");
  }
  const accountAlias = order.payload?.accountAlias as string | undefined;
  const businessDay = order.payload?.businessDay as string | undefined;
  const metricVersion = order.payload?.metricVersion as string | undefined;
  if (!order.platform || !accountAlias || !businessDay || !metricVersion) {
    return blocked("knowledge", "locator_fields_missing_refuse_ingest");
  }
  const factInput = {
    task: { decisionId: `${order.orderId}-preflight`, taskId: order.orderId, version: 1 },
    locator: {
      store: order.storeId,
      platform: order.platform,
      accountAlias,
      businessDay,
      reportType: order.capability,
      metricVersion,
    },
    metrics,
    evidence: {
      evidenceId: `E-${order.orderId}`,
      capturedAt: nowMs,
      storeName: order.storeId,
      expectedStoreName: order.storeId,
      sourceVersion: "h49-preview",
    },
    // 桌面本地执行端真实身份(desktop-local);身份只来自授权服务 grant——
    // D 原件门只认 lark-user/lark-bot,desktop-local 将被其独立拒绝(自证防护,不算通过)。
    actor: { seat: "h49-orchestrator", identity: actorIdentity },
  };
  let ingest;
  try {
    ingest = await deps.knowledge.ingestBusinessFactChecked(
      factInput,
      { expect: { store: order.storeId, channel: order.platform, requireExisting: false }, allowMissing: true },
    );
  } catch (e) {
    return blocked("knowledge", `ingest_error:${String(e)}`);
  }
  if (ingest.status !== "confirmed") {
    return blocked("knowledge", `ingest_${ingest.status}:${ingest.reason ?? ""}`);
  }
  result.stages.knowledge = { status: "confirmed", businessKey: enq.businessKey };

  // ── 段 5: 回执核销(最后一步——前五段全过才写账;重复=already_sealed) ──
  // 台账不可用不得声称已核销——未知状态阻断(0948M)。
  const key = makeH49ReceiptKey(result);
  const ledger = deps.sealedReceipts;
  if (!ledger) {
    return blocked("receipt", "ledger_unavailable");
  }
  if (ledger.has(key)) {
    result.stages.receipt = { status: "already_sealed", key };
    result.status = "queued_for_replay";
    return result;
  }
  // Receipt sealing is the final local write; apply the same latest-generation
  // fence here as well. A failover during ingest must leave the retry path open
  // rather than letting the old endpoint write a completion receipt.
  const authorityAtReceipt = await checkAuthority();
  if (!authorityAtReceipt.ok) {
    return blocked("receipt", authorityAtReceipt.reason, {
      generation: claimedGeneration,
      executor: claimedExecutor,
      boundary: "receipt_seal",
    });
  }
  ledger.add(key);
  result.stages.receipt = { status: "sealed", key };
  result.status = "queued_for_replay";
  return result;
}
