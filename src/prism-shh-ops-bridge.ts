/**
 * 苏杭汇动作环 × 五店机经营审批合同桥接（22:34 指令：复用现有业务入口）。
 * createOpsFiveStoreApproval 是既有业务审批入口；苏杭汇动作不得绕开它自建审批。
 * 桥接纪律：
 * - 动作先经既有审批合同 evaluate;allow_once/allow_in_scope 才构造动作环授权;
 * - deny/needs_human 一律不执行,原因诚实上抛,executor 零调用;
 * - 桥接只产生逐单授权(一次性、绑定门店与载荷指纹),不产生批量/永久授权;
 * - 全程隔离模拟可测:审批合同与执行器均为注入依赖,无生产动作。
 */
import type { H48ApprovalContract } from "./prism-h48-loop";
import {
  runShhActionLoop,
  type ShhActionIntent,
  type ShhApproval,
  type ShhExecutor,
  type ShhLoopResult,
  type ShhPrecondition,
} from "./prism-shh-action-loop";

export type ShhOpsBridgeRequest = {
  intent: ShhActionIntent;
  precondition: ShhPrecondition;
  /** 既有业务入口:五店机经营审批合同(隔离模拟时注入 fake/真实合同均可) */
  approvalContract: H48ApprovalContract;
  /** 审批请求构造:把 shh 动作翻译为经营审批请求的业务字段 */
  approvalRequest: Parameters<H48ApprovalContract["evaluate"]>[0];
  executor: ShhExecutor;
  now: number;
};

export type ShhOpsBridgeResult =
  | { outcome: "executed"; loop: ShhLoopResult; approvalId: string }
  | { outcome: "blocked"; reason: string; missingScope?: string[]; loop?: undefined }
  | { outcome: "denied"; reason: string; loop?: undefined };

/** 经既有业务审批入口授权后执行苏杭汇动作环;未经授权绝不执行。 */
export async function runShhActionThroughOpsApproval(req: ShhOpsBridgeRequest): Promise<ShhOpsBridgeResult> {
  const verdict = await req.approvalContract.evaluate(req.approvalRequest);
  if (verdict.decision === "deny") {
    return { outcome: "denied", reason: `既有业务审批拒绝：${verdict.reason}` };
  }
  if (verdict.decision === "needs_human") {
    return { outcome: "blocked", reason: `需人工介入：${verdict.reason}`, missingScope: verdict.missingScope };
  }
  // 审批通过:构造逐单动作环授权——绑定动作、门店、载荷指纹,一次性短时有效
  const approval: ShhApproval = {
    approvalId: verdict.approvalId,
    actionId: req.intent.actionId,
    storeId: req.intent.storeId,
    payloadFingerprint: req.intent.payloadFingerprint,
    grantedBy: "ops-fivestore-approval",
    grantedAt: req.now,
    expiresAt: req.now + 10 * 60 * 1000, // 逐单授权 10 分钟有效——不得永久化
  };
  const loop = await runShhActionLoop({
    intent: req.intent,
    approval,
    precondition: req.precondition,
    executor: req.executor,
    now: req.now,
  });
  return { outcome: "executed", loop, approvalId: verdict.approvalId };
}
