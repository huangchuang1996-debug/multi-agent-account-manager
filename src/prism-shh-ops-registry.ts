/**
 * A00-R4 审计修复:苏杭汇派发上游注册中心——派发必须从已注册页面/调度宿主真实触发。
 * 纪律:
 * - 调度宿主/业务页启动时必须注册派发入口处理器;未注册时触发一律诚实失败,
 *   不得以直调适配层冒充产品链路;
 * - 注册绑定宿主身份(ownerKey),宿主重建/换主时旧注册作废,防止悬空处理器
 *   把动作派发到已失效的审批上下文;
 * - 注册中心只做入口寻址,不做任何审批宽免——审批纪律全在下游真实合同。
 */
import type { ManagerSnapshot } from "./types";
import type { H48ApprovalContract } from "./prism-h48-loop";
import {
  dispatchShhActionFromWorkOrder,
  type ShhScheduleEntryRequest,
  type ShhScheduleEntryResult,
} from "./prism-shh-ops-entry";

export type ShhDispatchUpstreamInput = {
  snapshot: ManagerSnapshot;
  approvalContract: H48ApprovalContract;
  request: ShhScheduleEntryRequest;
};

export type ShhDispatchUpstreamHandler = (input: ShhDispatchUpstreamInput) => Promise<ShhScheduleEntryResult>;

type Registration = {
  handler: ShhDispatchUpstreamHandler;
  ownerKey: string;
  registeredAt: number;
};

let registration: Registration | null = null;

/** 已注册页面/调度宿主登记派发入口——重复注册按换主处理,旧注册作废。 */
export function registerShhOpsDispatchUpstream(handler: ShhDispatchUpstreamHandler, ownerKey: string, now: number): void {
  registration = { handler, ownerKey, registeredAt: now };
}

/** 宿主销毁/换主时注销——断开注册后触发必须失败。 */
export function unregisterShhOpsDispatchUpstream(ownerKey: string): void {
  if (registration && registration.ownerKey === ownerKey) registration = null;
}

export function shhOpsDispatchUpstreamRegistered(): boolean {
  return registration !== null;
}

export type ShhUpstreamTriggerResult =
  | { outcome: "dispatched"; result: ShhScheduleEntryResult }
  | { outcome: "rejected"; reason: "no_registered_upstream" | "upstream_rejected"; detail: string };

/**
 * 上游触发入口:业务动作唯一合规入口。未注册调度宿主/页面时诚实失败——
 * 测试与生产同路径,不存在绕过注册的直调通道。
 */
export async function triggerShhDispatchFromRegisteredUpstream(input: ShhDispatchUpstreamInput): Promise<ShhUpstreamTriggerResult> {
  if (!registration) {
    return {
      outcome: "rejected",
      reason: "no_registered_upstream",
      detail: "苏杭汇派发入口未注册:调度宿主/业务页未接管,动作不得派发——不得以直调适配层冒充产品链路",
    };
  }
  const result = await registration.handler(input);
  if (result.outcome === "rejected") {
    return { outcome: "rejected", reason: "upstream_rejected", detail: result.reason };
  }
  return { outcome: "dispatched", result };
}

/** 生产注册处理器:调度宿主的标准入口实现——经工单事实适配层下行。 */
export const shhOpsHostUpstreamHandler: ShhDispatchUpstreamHandler = (input) =>
  dispatchShhActionFromWorkOrder(input);
