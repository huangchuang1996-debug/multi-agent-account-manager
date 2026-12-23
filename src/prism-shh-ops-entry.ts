/**
 * A00-R4 项2:苏杭汇动作调度入口适配——真实产品入口(调度层)到派发层的接线。
 * 指令要求「从真实产品入口经现有工单→createOpsFiveStoreApproval→审批→执行适配
 * →平台回读→复盘」。本层是从宿主快照中的真实工单事实构造审批请求基底的唯一入口:
 * - 工单必须真实存在于快照(在途、原群、ops 岗位、拍板号/规则版本一致)——
 *   不得用任务键冒充工单,与 validateBoundWorkOrder 同一纪律;
 * - opsExecution 一次性挑战必须随工单事实给出(宿主签发),本层不伪造挑战;
 * - 入口调用方(调度宿主/业务页)只需给工单号+动作意图,审批请求形状由本层统一构造,
 *   避免各调用方自造审批字段绕开纪律。
 */
import type { H48ApprovalContract, H48ApprovalRequest } from "./prism-h48-loop";
import type { ManagerSnapshot, WorkOrder } from "./types";
import {
  dispatchShhAction,
  type ShhDispatchResult,
  type ShhEntrypoint,
} from "./prism-shh-ops-dispatch";
import type { ShhExecutor, ShhLoopRecord, ShhPrecondition } from "./prism-shh-action-loop";

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export type ShhScheduleEntryRequest = {
  /** 现有可信工单号——必须在快照中真实存在且在途 */
  workOrderId: string;
  entrypoint: ShhEntrypoint;
  actionId: string;
  payloadFingerprint: string;
  analysisRef: string;
  storeNumber?: string;
  /** 0347 项5:核验语义——preknown 比对事先素材(缺省);fresh_capture 新鲜采集三件套 */
  proofMode?: "preknown_material" | "fresh_capture";
  /** 宿主签发的一次性挑战(opsExecution)——调度入口不伪造 */
  opsExecution: H48ApprovalRequest["opsExecution"];
  seat: string;
  tool: string;
  version: string;
  /** 经营执行逻辑子任务号——宿主消费点传入真实 subtask,与合同重复守卫的同一执行豁免对齐 */
  subtaskId?: string;
  attempt?: number;
  knowledgeRefs?: never;
  precondition: ShhPrecondition;
  executor: ShhExecutor;
  now: number;
  priorLoop?: ShhLoopRecord;
  coverageCollected?: { ref: string; at: number; dimension?: string }[];
  /** 缺项补采目标维度——按门店真实缺项给出,不得缺省 */
  coverageDimension?: string;
};

export type ShhScheduleEntryResult =
  | { outcome: "dispatched"; workOrderId: string; result: ShhDispatchResult }
  | { outcome: "rejected"; workOrderId: string; reason: string };

function activeOrder(order: WorkOrder): boolean {
  return ["pending", "in_progress", "paused"].includes(clean(order.status));
}

/** 从真实工单事实构造审批基底并派发——调度入口/业务页的唯一合规入口。 */
export async function dispatchShhActionFromWorkOrder(input: {
  snapshot: ManagerSnapshot;
  approvalContract: H48ApprovalContract;
  request: ShhScheduleEntryRequest;
}): Promise<ShhScheduleEntryResult> {
  const { snapshot, request } = input;
  const orderId = clean(request.workOrderId);
  if (!orderId) return { outcome: "rejected", workOrderId: orderId, reason: "缺可信工单号——调度入口不得用任务键冒充工单" };
  const order = (snapshot.workOrders ?? []).find((item) => item.id === orderId);
  if (!order) return { outcome: "rejected", workOrderId: orderId, reason: `可信工单 ${orderId} 不存在或已清理` };
  if (!activeOrder(order)) return { outcome: "rejected", workOrderId: orderId, reason: `可信工单 ${orderId} 不在在途状态` };
  if (order.sourceKind !== "group") return { outcome: "rejected", workOrderId: orderId, reason: "经营执行工单必须属于原群,旁聊工单不得替代" };
  const storeId = clean(order.storeId);
  const platform = clean(order.platform);
  if (!storeId || !platform) return { outcome: "rejected", workOrderId: orderId, reason: "可信工单缺门店/平台绑定,不得派发苏杭汇动作" };
  const brand = clean((order as unknown as Record<string, unknown>).storeName) || undefined;

  const result = await dispatchShhAction({
    entrypoint: request.entrypoint,
    actionId: request.actionId,
    storeId,
    brand: brand ?? clean((snapshot.decisions ?? []).find((d) => d.id === clean(order.decisionId))?.brief?.area) ?? storeId,
    storeNumber: request.storeNumber,
    payloadFingerprint: request.payloadFingerprint,
    proofMode: request.proofMode,
    analysisRef: request.analysisRef,
    approvalContract: input.approvalContract,
    approvalBase: {
      opsExecution: request.opsExecution,
      decisionId: clean(order.decisionId),
      subtaskId: clean(request.subtaskId) || clean(order.dedupeKey) || request.actionId,
      seat: request.seat,
      tool: request.tool,
      version: request.version,
      ruleVersion: clean(order.ruleVersion) || undefined,
      scope: {
        storeId,
        platform,
        analysisOnly: true,
        publish: false,
        readWrite: "read",
      } as never,
      attempt: request.attempt ?? 1,
      workOrderId: orderId,
      groupId: clean(order.groupId),
      platform,
    },
    precondition: request.precondition,
    executor: request.executor,
    now: request.now,
    priorLoop: request.priorLoop,
    coverageCollected: request.coverageCollected,
    coverageDimension: request.coverageDimension,
  });
  return { outcome: "dispatched", workOrderId: orderId, result };
}
