/**
 * A00-R4-1224-0347 项4:苏杭汇 UI 采集派发链路核心——可从页面与测试共用的纯逻辑层。
 * 纪律与宿主 consume 同源:
 * - 工单挑战自 loop 台账按 workOrderId 绑定提取,无挑战诚实失败,绝不平行签发;
 * - 意图经 createShhActionIntent 真实构造(fresh_capture 新采语义);
 * - 触发只走 registry 注册上游——断开注册即诚实失败,不存在直调通道;
 * - 结果(含拒绝)转 trace 形状由调用方入账——成功与失败同链可溯。
 */
import type { ManagerSnapshot } from "./types";
import type { H48ApprovalContract } from "./prism-h48-loop";
import { createShhActionIntent } from "./prism-shh-ops-create";
import { validateOpsFiveStoreExecutionSpec } from "./prism-ops-fivestore";
import { buildShhPendingResume, createShhOpsReadbackExecutor, createSnapshotArtifactReader, type ShhDispatchTrace } from "./prism-shh-ops-host-consume";
import { triggerShhDispatchFromRegisteredUpstream } from "./prism-shh-ops-registry";
import { SHH_ENTRYPOINT_REGISTRY, type ShhEntrypoint } from "./prism-shh-ops-dispatch";

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export type ShhCollectDispatchInput = {
  snapshot: ManagerSnapshot;
  workOrderId: string;
  entrypoint: ShhEntrypoint;
  coverageDimension?: string;
  /** loop 台账只读视图——宿主 loop.snapshot() 形状 */
  loopDecisions: { subtasks?: { workOrderId?: string; opsExecution?: unknown; seat?: string; tool?: string; subtaskId?: string }[] }[];
  approvalContract: H48ApprovalContract;
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  now: number;
  /** 0347 项4 重复闸:同工单同入口在途查询——宿主 hasShhPendingInFlight 真实通道,必传 */
  hasInFlight: (workOrderId: string, entrypoint: string) => boolean;
  /** 0451:subtask 级在途查询——同一 subtask 任何入口在途即冲突(不区分入口),
   * 宿主 shhPendingEntrypointForSubtask 真实通道,必传。 */
  inFlightEntrypointForSubtask: (workOrderId: string, subtaskId: string) => string | null;
  /** 0553 项2:采集台账(补采闭环真值源)——宿主按 trace 台账派生的已收敛采集事实,
   * coverage_recover 评估必需;缺失时 collected 为空,缺项诚实 missing 不得伪造齐全 */
  coverageCollected?: { ref: string; at: number; dimension?: string }[];
};

export type ShhCollectDispatchOutcome =
  | { ok: true; trace: ShhDispatchTrace }
  | { ok: false; reason: string; trace?: ShhDispatchTrace };

/** UI 采集提交核心——真实创建入口全链,返回 trace 供入账。 */
export async function shhCollectDispatchCore(input: ShhCollectDispatchInput): Promise<ShhCollectDispatchOutcome> {
  const order = (input.snapshot.workOrders ?? []).find((o) => o.id === input.workOrderId);
  if (!order) return { ok: false, reason: "工单不存在或已移除" };
  // 1. 工单挑战自 loop 台账真实提取
  // 0653 项2a:同工单多子任务按真实目标选中——不得总取首项。
  // 优先本入口目标精确匹配的 subtask;无精确匹配时取首个本工单任务交目标闸判定,
  // 闸会给出「目标不符/无意图」诚实拒绝——绝不错峰挂接到其他目标的任务上冒领
  type LoopTask = { opsExecution?: unknown; seat?: string; tool?: string; subtaskId?: string; workOrderId?: string };
  let task: LoopTask | null = null;
  let firstHit: LoopTask | null = null;
  // 0754 项一:coverage_recover 双维匹配——同 entrypoint 下各 subtask 目标维度不同,
  // 必须按真实目标维度选中;无论排序均选对,不得总取首项
  const wantDimension = input.entrypoint === "coverage_recover" ? clean(input.coverageDimension) : "";
  for (const decision of input.loopDecisions ?? []) {
    for (const t of (decision.subtasks ?? []).filter((x) => x.workOrderId === input.workOrderId && x.opsExecution)) {
      if (!firstHit) firstHit = t;
      const shh = (t as { shhAction?: { entrypoint?: string; coverageDimension?: string } }).shhAction;
      if (shh?.entrypoint !== input.entrypoint) continue;
      if (wantDimension && clean(shh?.coverageDimension) !== wantDimension) continue;
      task = t; break;
    }
    if (task) break;
  }
  if (!task) task = firstHit;
  if (!task?.opsExecution) {
    return {
      ok: false,
      reason: "该工单无已下发的一次性挑战(loop 台账无绑定执行规格)——采集必须依附已下发工单,不得平行签发;请先经调度宿主下发该工单",
    };
  }
  // 0451:spec 同源校验与 consume 同纪律——畸形/伪造执行规格不得进入派发链
  const validatedSpec = validateOpsFiveStoreExecutionSpec(task.opsExecution);
  if (!validatedSpec.ok) {
    return { ok: false, reason: `工单挑战畸形不可信:${validatedSpec.reason ?? "schema 不符"}——不得派发,已阻塞` };
  }
  // 0553 项1:既有任务未含目标时不能挂接冒领——下发指令的目标来自 subtask 的
  // shhAction 意图;任务无意图或意图与发起入口不符,席端实际收到的指令根本
  // 没有本动作目标,挂接即冒领。拒绝并提示创建正确的独立待审批任务。
  const taskIntent = (task as { shhAction?: { entrypoint?: string } }).shhAction;
  const rejectTrace = (reason: string): ShhDispatchTrace => ({
    subtaskId: task.subtaskId ?? input.workOrderId, entrypoint: input.entrypoint,
    outcome: "rejected", reason, workOrderId: input.workOrderId, at: input.now,
  });
  if (!taskIntent?.entrypoint) {
    const reason = `该工单下发指令不含采集目标(subtask 无 shhAction 意图)——席端无据可依,挂接即冒领;请创建携带 ${input.entrypoint} 目标的独立待审批任务`;
    return { ok: false, reason, trace: rejectTrace(reason) };
  }
  if (taskIntent.entrypoint !== input.entrypoint) {
    const reason = `该工单下发目标为 ${taskIntent.entrypoint},与发起入口 ${input.entrypoint} 不符——不得跨目标挂接冒领;请创建正确的独立待审批任务`;
    return { ok: false, reason, trace: rejectTrace(reason) };
  }
  // 0754 项一:补采维度绑定——工单已审批实际目标维度必须与面板选择一致;
  // 缺维度即目标不明确,不得猜测;不符即串项,阻塞并保留原动作在案
  if (input.entrypoint === "coverage_recover") {
    const taskDim = clean((taskIntent as { coverageDimension?: string }).coverageDimension);
    if (!taskDim) {
      const reason = `该工单补采目标维度不明确(subtask 意图缺 coverageDimension)——缺维度不得猜测,已阻塞;请创建携带明确维度目标的独立待审批任务`;
      return { ok: false, reason, trace: rejectTrace(reason) };
    }
    const wantDim = clean(input.coverageDimension);
    if (wantDim && taskDim !== wantDim) {
      const reason = `该工单已审批补采目标为「${taskDim}」,与面板选择「${wantDim}」不符——不得串项执行;原动作保留在案,如需补采${wantDim}请创建对应目标的独立待审批任务`;
      return { ok: false, reason, trace: rejectTrace(reason) };
    }
  }
  // 2. 真实创建入口构造意图
  const created = await createShhActionIntent({
    storeId: order.storeId ?? "",
    entrypoint: input.entrypoint,
    analysisRef: `wo:${input.workOrderId}`,
    now: input.now,
    coverageDimension: input.coverageDimension,
  });
  if (!created.ok) return { ok: false, reason: `创建入口拒绝:${created.reason}` };
  const intent = created.intent;
  // 2.5 在途冲突闸(0451 升级):同一 subtask 任何在途动作即冲突——一次性挑战语义,
  // 一个挑战一个动作;同入口为重复发起,异入口为串项冒领,均拒绝并保留原任务。
  // 并行采集须独立合法任务(独立 subtask/挑战),本入口不伪造。
  const subtaskId = task.subtaskId ?? input.workOrderId;
  const inFlightEp = input.inFlightEntrypointForSubtask(input.workOrderId, subtaskId);
  if (inFlightEp) {
    const reason = inFlightEp === intent.entrypoint
      ? `工单 ${input.workOrderId} 的 ${intent.entrypoint} 采集已在途——重复发起被拒绝,待在途核验收敛后再发起`
      : `在途冲突——该工单子任务已有 ${inFlightEp} 动作在途,${intent.entrypoint} 不得共用同一挑战冒领;原任务保留在案,待其收敛或经独立任务发起`;
    return { ok: false, reason, trace: { subtaskId, entrypoint: intent.entrypoint, outcome: "rejected", reason, workOrderId: input.workOrderId, at: input.now } };
  }
  // 3. executor 与 consume 同构造——真实只读回执+独立字节回读通道
  const spec = task.opsExecution as { challengeId: string };
  const executor = createShhOpsReadbackExecutor({
    getSnapshot: () => input.snapshot,
    challengeId: spec.challengeId,
    spec: task.opsExecution as never,
    expectedResource: SHH_ENTRYPOINT_REGISTRY[intent.entrypoint as ShhEntrypoint]?.resource,
    now: () => input.now,
    readArtifactBytes: createSnapshotArtifactReader({ getSnapshot: () => input.snapshot, invoke: input.invoke }),
  });
  // 4. 经 registry 注册上游——唯一合规触发通道
  const result = await triggerShhDispatchFromRegisteredUpstream({
    snapshot: input.snapshot,
    approvalContract: input.approvalContract,
    request: {
      workOrderId: input.workOrderId,
      entrypoint: intent.entrypoint as ShhEntrypoint,
      actionId: intent.actionId,
      payloadFingerprint: intent.payloadFingerprint,
      proofMode: intent.proofMode,
      analysisRef: intent.analysisRef,
      storeNumber: intent.storeNumber,
      opsExecution: task.opsExecution as never,
      subtaskId: task.subtaskId ?? "",
      seat: task.seat ?? "",
      tool: task.tool ?? "",
      version: "v1",
      attempt: 1,
      precondition: { status: "verified", facts: { source: "ui-work-order-collect", workOrderId: input.workOrderId } },
      executor,
      now: input.now,
      coverageDimension: intent.coverageDimension,
      coverageCollected: input.coverageCollected ?? [],
      // 0653 项2a:评估上下文——签发 spec 真值源,跨店跨日串用防护与 consume 同源
      platform: (validatedSpec.value as { profile?: { platform?: string } }).profile?.platform,
      businessDay: (validatedSpec.value as { profile?: { businessDay?: string } }).profile?.businessDay,
    } as never,
  });
  // 5. 结果转 trace——含拒绝,成功与失败同链;补采维度随入账(采集事实闭环)
  // 0653 项2a:UI 路径维度+上下文物化与 consume 同源——explicit 维度优先,
  // 缺省注册表映射;上下文自签发 spec 真值源,入账 trace 跨店串用防护完整
  const uiDim = (typeof intent.coverageDimension === "string" && intent.coverageDimension.trim())
    ? intent.coverageDimension.trim()
    : SHH_ENTRYPOINT_REGISTRY[intent.entrypoint as ShhEntrypoint]?.coverageDimension;
  const uiProfile = (validatedSpec.value as { profile?: { storeId?: string; platform?: string; businessDay?: string } }).profile ?? {};
  const traceBase = {
    subtaskId: task.subtaskId ?? input.workOrderId, entrypoint: intent.entrypoint, workOrderId: input.workOrderId, at: input.now,
    ...(uiDim ? { coverageDimension: uiDim } : {}),
    ...(uiProfile.storeId ? { storeId: uiProfile.storeId } : {}),
    ...(uiProfile.platform ? { platform: uiProfile.platform } : {}),
    ...(uiProfile.businessDay ? { businessDay: uiProfile.businessDay } : {}),
  };
  if (result.outcome === "rejected") {
    return { ok: false, reason: result.detail, trace: { ...traceBase, outcome: "rejected", reason: result.detail } };
  }
  if (result.result.outcome === "rejected") {
    return { ok: false, reason: result.result.reason, trace: { ...traceBase, outcome: "rejected", reason: result.result.reason } };
  }
  const dispatch = result.result.result;
  const trace: ShhDispatchTrace = {
    ...traceBase,
    outcome: dispatch.outcome as ShhDispatchTrace["outcome"],
    reason: "reason" in dispatch ? dispatch.reason : undefined,
    approvalId: "approvalId" in dispatch ? dispatch.approvalId : undefined,
  };
  // 0451:阻断/拒绝/失败不得冒充成功——ok 只反映动作层面可接受结果(在执行或已收敛),
  // blocked/denied/failed/recollect_required 一律 ok:false,UI 红色明示不得绿色报完成
  const actionOk = dispatch.outcome === "executed" || dispatch.outcome === "dispatched";
  // 在途凭据——与 consume 同一构造器(不分叉):宿主归并后下轮补扫续跑收敛
  if (dispatch.outcome === "dispatched") {
    trace.pendingResume = buildShhPendingResume({
      dispatch: dispatch as never,
      intent: { actionId: intent.actionId, payloadFingerprint: intent.payloadFingerprint, analysisRef: intent.analysisRef, storeNumber: intent.storeNumber, proofMode: intent.proofMode },
      spec: task.opsExecution as never,
      challengeId: spec.challengeId,
      entrypoint: intent.entrypoint,
      workOrderId: input.workOrderId,
      namespace: order.groupId ?? "ungrouped",
      ruleVersion: order.ruleVersion ?? "v1",
      decisionId: order.decisionId ?? "",
      subtaskId: task.subtaskId ?? input.workOrderId,
      now: input.now,
      // 0653:维度贯穿与 consume 同源——explicit 优先,缺省注册表映射
      coverageDimension: input.coverageDimension ?? SHH_ENTRYPOINT_REGISTRY[intent.entrypoint as ShhEntrypoint]?.coverageDimension,
      collectCtx: {
        ...(uiProfile.storeId ? { storeId: uiProfile.storeId } : {}),
        ...(uiProfile.platform ? { platform: uiProfile.platform } : {}),
        ...(uiProfile.businessDay ? { businessDay: uiProfile.businessDay } : {}),
      },
    });
  }
  if (!actionOk) {
    return { ok: false, reason: trace.reason ?? `动作${dispatch.outcome}——未完成核验`, trace };
  }
  return { ok: true, trace };
}
