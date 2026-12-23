/**
 * A00-R4-1224 退修项1:苏杭汇动作宿主调度消费点。
 * 本模块把 H47 工单 subtask 携带的 shhAction 意图接入宿主 ingest 真实调度链:
 * - 意图严格形状校验——畸形意图明示拒绝入账,绝不静默或误执行;
 * - 宿主签发一次性挑战(与 loop 同一签发原语),executor 为宿主 invoke 只读通道适配——
 *   invoke 即最外层平台 I/O 唯一接缝,隔离运行时替换 invoke 即全链隔离;
 * - 触发经注册中心(triggerShhDispatchFromRegisteredUpstream):宿主未注册/换主作废时
 *   诚实失败入账,禁止任何执行;
 * - 全部结果(含拒绝)写入 shhDispatches 调用轨迹,带出审批许可号/工单绑定/失败原因。
 */
import type { ManagerSnapshot } from "./types";
import type { H48ApprovalRequest, H48LoopPayload } from "./prism-h48-loop";
import {
  issueOpsFiveStoreExecutionSpec,
  type OpsFiveStoreProfile,
} from "./prism-ops-fivestore";
import {
  triggerShhDispatchFromRegisteredUpstream,
} from "./prism-shh-ops-registry";
import type { ShhExecutor, ShhExecutionReceipt, ShhActionIntent } from "./prism-shh-action-loop";
import { SHH_ENTRYPOINT_REGISTRY, type ShhEntrypoint } from "./prism-shh-ops-dispatch";

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export type ShhActionIntentInput = NonNullable<NonNullable<H48LoopPayload["subtasks"]>[number]["shhAction"]>;

/** 意图形状校验——缺关键事实即畸形,宿主不得派发。 */
export function validateShhActionIntent(raw: unknown): { ok: true; value: ShhActionIntentInput } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "shhAction 意图缺失或非对象" };
  const intent = raw as Record<string, unknown>;
  const entrypoint = clean(intent.entrypoint);
  if (!entrypoint || !(entrypoint in SHH_ENTRYPOINT_REGISTRY)) {
    return { ok: false, reason: `shhAction 业务入口未知:${entrypoint || "空"}——十类入口之外不得派发` };
  }
  if (!clean(intent.actionId)) return { ok: false, reason: "shhAction 缺动作号,无法幂等与追责" };
  if (!clean(intent.payloadFingerprint)) return { ok: false, reason: "shhAction 缺载荷指纹——回读核验无依据,畸形意图禁止执行" };
  if (!clean(intent.analysisRef)) return { ok: false, reason: "shhAction 缺分析引用,无决策证据链" };
  if (entrypoint === "coverage_recover" && !clean(intent.coverageDimension)) {
    return { ok: false, reason: "缺项补采意图必须声明真实缺项维度,不得缺省兜底" };
  }
  return { ok: true, value: intent as unknown as ShhActionIntentInput };
}

/**
 * 宿主生产执行器:经 invoke 设备只读通道采集业务事实。
 * 诚实纪律:通道拒绝/事实不足时 ok:false 入账失败——绝不伪造效果指纹冒充成功;
 * 指纹证据必须来自通道回执的 factEvidence,宿主不自行编造。
 */
export function createShhHostInvokeExecutor(
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>,
  resolveDeviceId: () => string,
): ShhExecutor {
  return async (intent: ShhActionIntent): Promise<ShhExecutionReceipt> => {
    const deviceId = resolveDeviceId();
    if (!deviceId) {
      return { ok: false, detail: "执行席设备身份不可核验——缺能力明示阻塞,禁止误执行" };
    }
    let reply: { notice?: string; factEvidence?: { fingerprint?: string; observedAt?: number } } | null = null;
    try {
      reply = await invoke<{ notice?: string; factEvidence?: { fingerprint?: string; observedAt?: number } }>("prism_devices", {
        action: "scan",
        id: deviceId,
        holder: "05",
        shhProbe: { entrypoint: intent.kind, storeId: intent.storeId, actionId: intent.actionId },
      });
    } catch (error) {
      return { ok: false, detail: `只读采集通道调用失败:${error instanceof Error ? error.message : String(error)}——按失败入账不冒充` };
    }
    const fingerprint = reply?.factEvidence?.fingerprint;
    if (!fingerprint) {
      return { ok: false, detail: "采集回执缺业务事实指纹证据——缺能力明示,不得伪造核验依据" };
    }
    return {
      ok: true,
      effectFingerprint: fingerprint,
      detail: `经宿主设备只读通道采集:${reply?.notice ?? "回执在案"}(observedAt ${reply?.factEvidence?.observedAt ?? "未知"})`,
    };
  };
}

export type ShhDispatchTrace = {
  subtaskId: string;
  entrypoint: string;
  outcome: "executed" | "blocked" | "denied" | "blocked_unknown" | "rejected" | "recollect_required";
  reason?: string;
  approvalId?: string;
  workOrderId?: string;
  at: number;
};

type HostInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * 宿主调度消费点:对已 accept 工单内携带 shhAction 意图的 subtask 执行真实派发链。
 * 返回轨迹(含拒绝)——调用方入账 ingest 结果。
 */
export async function consumeShhActionIntents(input: {
  subtasks: NonNullable<H48LoopPayload["subtasks"]>;
  snapshot: ManagerSnapshot;
  approvalContract: Parameters<typeof triggerShhDispatchFromRegisteredUpstream>[0]["approvalContract"];
  invoke: HostInvoke;
  opsChallenge: (input: { decisionId: string; subtaskId: string; attempt: number; atMs: number }) => string;
  decisionId: string;
  version: string;
  scope: H48ApprovalRequest["scope"];
  now: number;
}): Promise<ShhDispatchTrace[]> {
  const traces: ShhDispatchTrace[] = [];
  for (const subtask of input.subtasks) {
    if (!subtask.shhAction) continue;
    const subtaskId = clean(subtask.subtaskId);
    const entrypoint = clean((subtask.shhAction as Record<string, unknown>).entrypoint);
    const base = { subtaskId, entrypoint: entrypoint || "unknown", at: input.now };

    const validated = validateShhActionIntent(subtask.shhAction);
    if (!validated.ok) {
      traces.push({ ...base, outcome: "rejected", reason: validated.reason });
      continue;
    }
    const intent = validated.value;
    const workOrderId = clean(subtask.workOrderId);
    if (!workOrderId) {
      traces.push({ ...base, outcome: "rejected", reason: "subtask 缺可信工单绑定——宿主未绑定工单不得派发苏杭汇动作" });
      continue;
    }
    const profile = subtask.opsProfile as OpsFiveStoreProfile | undefined;
    if (!profile) {
      traces.push({ ...base, outcome: "rejected", reason: "subtask 缺经营范围档案,无法签发一次性挑战" });
      continue;
    }
    // 宿主签发一次性挑战——与 loop 同一签发原语,绑定工单/profile/只读工具
    const challengeId = input.opsChallenge({
      decisionId: input.decisionId,
      subtaskId: `shh-${subtaskId}`,
      attempt: 1,
      atMs: input.now,
    });
    const issued = issueOpsFiveStoreExecutionSpec({
      profile,
      taskId: `shh-${subtaskId}`,
      seat: clean(subtask.seat),
      now: input.now,
      challengeId,
      validUntilMs: typeof input.scope?.validUntilMs === "number" ? input.scope.validUntilMs : undefined,
      readOnlyTools: [clean(subtask.tool)].filter(Boolean),
      ruleVersion: clean(subtask.ruleVersion) || input.version,
    });
    if (!issued.ok) {
      traces.push({ ...base, outcome: "rejected", reason: `一次性挑战签发失败:${issued.reason}` });
      continue;
    }
    const executor = createShhHostInvokeExecutor(input.invoke, () => clean(profile.deviceId));
    const result = await triggerShhDispatchFromRegisteredUpstream({
      snapshot: input.snapshot,
      approvalContract: input.approvalContract,
      request: {
        workOrderId,
        entrypoint: entrypoint as ShhEntrypoint,
        actionId: clean(intent.actionId),
        payloadFingerprint: clean(intent.payloadFingerprint),
        analysisRef: clean(intent.analysisRef),
        storeNumber: clean(intent.storeNumber) || undefined,
        opsExecution: issued.value,
        subtaskId,
        seat: clean(subtask.seat),
        tool: clean(subtask.tool),
        version: input.version,
        attempt: 1,
        precondition: { status: "verified", facts: { source: "host-work-order-binding", workOrderId } },
        executor,
        now: input.now,
        coverageCollected: Array.isArray(intent.coverageCollected) ? intent.coverageCollected : undefined,
        coverageDimension: clean(intent.coverageDimension) || undefined,
      } as Parameters<typeof triggerShhDispatchFromRegisteredUpstream>[0]["request"],
    });
    if (result.outcome === "rejected") {
      traces.push({ ...base, outcome: "rejected", reason: result.detail, workOrderId });
      continue;
    }
    const inner = result.result;
    if (inner.outcome === "rejected") {
      traces.push({ ...base, outcome: "rejected", reason: inner.reason, workOrderId });
      continue;
    }
    const dispatch = inner.result;
    traces.push({
      ...base,
      outcome: dispatch.outcome === "executed" ? "executed"
        : dispatch.outcome === "denied" ? "denied"
        : dispatch.outcome === "blocked" ? "blocked"
        : dispatch.outcome === "blocked_unknown" ? "blocked_unknown"
        : dispatch.outcome === "recollect_required" ? "recollect_required"
        : "rejected",
      reason: "reason" in dispatch ? dispatch.reason : undefined,
      approvalId: dispatch.outcome === "executed" ? dispatch.approvalId : undefined,
      workOrderId,
    });
  }
  return traces;
}
