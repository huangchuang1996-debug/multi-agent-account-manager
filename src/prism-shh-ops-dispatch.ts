/**
 * A00-R4 项2:苏杭汇动作真实业务接入层——从真实产品入口经真实审批合同到执行回读复盘。
 * 与桥接层(prism-shh-ops-bridge)的差异:桥接层接受任意注入合同(测试可fake);
 * 本层强制按真实 H48ApprovalRequest 形状构造审批请求(含 opsExecution 一次性挑战、
 * 可信工单绑定、门店/平台/席位/规则版本),并暴露十类业务入口的集中映射,供调度入口
 * 与业务页调用。纪律:
 * - 入口→actionKind 映射诚实:采集/核验类为 read;投放/发布类为 publish——
 *   真实合同对 publish 一律 deny,对非 read 一律 needs_human,本层不做任何宽免;
 * - 每次派发携带 opsExecution 一次性挑战,缺挑战真实合同即拒——不得绕过;
 * - 审批通过才构造逐单动作环授权(一次性、绑门店与载荷指纹、10分钟有效);
 * - 执行器为注入接缝:隔离运行时替换最外层平台 I/O,绝不真实写入;
 * - 复盘证据链 05采集→03复核→01汇报 由动作环生成,本层原样上抛不修饰。
 */
import type { H48ApprovalContract, H48ApprovalRequest } from "./prism-h48-loop";
import {
  assessShhCoverage,
  runShhActionLoop,
  type ShhActionIntent,
  type ShhActionKind,
  type ShhApproval,
  type ShhExecutor,
  type ShhLoopRecord,
  type ShhLoopResult,
  type ShhPrecondition,
} from "./prism-shh-action-loop";

/** 十类业务入口:曝光/转化/商品/支付核销/评价/投放/直播/短视频/竞品/缺项补采。 */
export type ShhEntrypoint =
  | "exposure_verify"   // 曝光核验(入口图在架状态读取)
  | "conversion"        // 转化数据读取
  | "product"           // 商品在架/库存核验读取
  | "payment_verify"    // 支付核销回读
  | "review"            // 评价采集读取
  | "ad_placement"      // 投放(写入语义——真实合同将 deny)
  | "live"              // 直播数据读取
  | "video"             // 短视频数据读取
  | "competitor"        // 竞品采集读取
  | "coverage_recover"; // 缺项补采

export type ShhEntrypointSpec = {
  entrypoint: ShhEntrypoint;
  kind: ShhActionKind;
  /** 翻译为审批请求的业务动作:read 采集核验类;publish 投放类(合同硬拒) */
  actionKind: "read" | "publish";
  resource: string;
  dimension: string;
  coverageDimension?: string;
};

/** 入口集中映射表——可审计、禁止调用方自造语义。 */
export const SHH_ENTRYPOINT_REGISTRY: Record<ShhEntrypoint, ShhEntrypointSpec> = {
  // 0653 项2a:核验类动作(曝光核验/转化/核销)不充当覆盖采集——它们核验的是交易与
  // 曝光指标,不证明商品货架覆盖;coverageDimension 缺省即不参与采集事实派生。
  // 覆盖五维只认直采入口:product(商品)/review(评价)/live(直播)/video(短视频)/competitor(竞品)
  exposure_verify: { entrypoint: "exposure_verify", kind: "entry_image_exposure", actionKind: "read", resource: "entry-image-current-local-original", dimension: "曝光核验" },
  conversion: { entrypoint: "conversion", kind: "payment_verify", actionKind: "read", resource: "conversion-metrics-local-original", dimension: "转化" },
  product: { entrypoint: "product", kind: "entry_image_exposure", actionKind: "read", resource: "product-shelf-local-original", dimension: "商品", coverageDimension: "商品" },
  payment_verify: { entrypoint: "payment_verify", kind: "payment_verify", actionKind: "read", resource: "payment-verify-local-original", dimension: "支付核销" },
  review: { entrypoint: "review", kind: "entry_image_exposure", actionKind: "read", resource: "review-list-local-original", dimension: "评价", coverageDimension: "评价" },
  ad_placement: { entrypoint: "ad_placement", kind: "ad_placement", actionKind: "publish", resource: "ad-placement-write", dimension: "投放" },
  live: { entrypoint: "live", kind: "entry_image_exposure", actionKind: "read", resource: "live-metrics-local-original", dimension: "直播", coverageDimension: "直播" },
  video: { entrypoint: "video", kind: "entry_image_exposure", actionKind: "read", resource: "video-metrics-local-original", dimension: "短视频", coverageDimension: "短视频" },
  competitor: { entrypoint: "competitor", kind: "entry_image_exposure", actionKind: "read", resource: "competitor-public-observation", dimension: "竞品", coverageDimension: "竞品" },
  coverage_recover: { entrypoint: "coverage_recover", kind: "entry_image_exposure", actionKind: "read", resource: "coverage-recollect-local-original", dimension: "缺项补采" },
};

export type ShhDispatchRequest = {
  entrypoint: ShhEntrypoint;
  /** 动作身份与门店事实——店号、品牌、载荷指纹、分析引用由产品入口如实给出 */
  actionId: string;
  storeId: string;
  brand: string;
  storeNumber?: string;
  payloadFingerprint: string;
  analysisRef: string;
  /** 0347 项5:核验语义分流——preknown_material 比对事先素材(缺省);fresh_capture 新鲜采集三件套 */
  proofMode?: "preknown_material" | "fresh_capture";
  /** 真实审批合同:createOpsFiveStoreApproval 产出——不接受 fake 宽免 */
  approvalContract: H48ApprovalContract;
  /** 真实审批请求基底:可信工单绑定+一次性挑战+席位+规则版本——与宿主内构造同形状 */
  approvalBase: {
    opsExecution: H48ApprovalRequest["opsExecution"];
    decisionId: string;
    subtaskId: string;
    seat: string;
    tool: string;
    /** 可信工单绑定:宿主绑定工单后方可派发——缺工单号真实合同即拒 */
    workOrderId: string;
    groupId: string;
    platform: string;
    version: string;
    ruleVersion?: string;
    scope: H48ApprovalRequest["scope"];
    attempt: number;
    knowledgeRefs?: H48ApprovalRequest["knowledgeRefs"];
  };
  precondition: ShhPrecondition;
  executor: ShhExecutor;
  now: number;
  priorLoop?: ShhLoopRecord;
  /** 覆盖缺项补采的采集台账(仅 coverage_recover 入口使用)——记录携带维度标记 */
  coverageCollected?: { ref: string; at: number; dimension?: string }[];
  /** 补采目标维度:商品/短视频/直播/评价/竞品——按门店真实缺项维度给出,不得缺省 */
  coverageDimension?: string;
  /** 0653 项2a:评估上下文——签发 spec 的平台/业务日真值源,
   * coverage 比对采集事实必须同平台同业务日;缺失评估即无法核验上下文,按缺项诚实处理 */
  platform?: string;
  businessDay?: string;
};

export type ShhDispatchResult =
  | { outcome: "executed"; entrypoint: ShhEntrypoint; loop: ShhLoopResult; approvalId: string; approvalRequest: H48ApprovalRequest }
  | { outcome: "dispatched"; entrypoint: ShhEntrypoint; reason: string; loop: ShhLoopResult; approvalId: string; approvalRequest: H48ApprovalRequest }
  | { outcome: "failed"; entrypoint: ShhEntrypoint; reason: string; loop: ShhLoopResult; approvalRequest: H48ApprovalRequest }
  | { outcome: "blocked"; entrypoint: ShhEntrypoint; reason: string; missingScope?: string[]; approvalRequest: H48ApprovalRequest }
  | { outcome: "denied"; entrypoint: ShhEntrypoint; reason: string; approvalRequest: H48ApprovalRequest }
  | { outcome: "blocked_unknown"; entrypoint: ShhEntrypoint; reason: string; loop: ShhLoopResult }
  | { outcome: "rejected"; entrypoint: ShhEntrypoint; reason: string; loop?: ShhLoopResult }
  | { outcome: "recollect_required"; entrypoint: ShhEntrypoint; reason: string; dimension: string };

/** 从真实产品入口派发苏杭汇动作:入口映射→真实审批请求→真实合同→逐单授权→动作环。 */
export async function dispatchShhAction(req: ShhDispatchRequest): Promise<ShhDispatchResult> {
  const spec = SHH_ENTRYPOINT_REGISTRY[req.entrypoint];
  if (!spec) return { outcome: "rejected", entrypoint: req.entrypoint, reason: `未知业务入口 ${req.entrypoint}` };

  // 缺项补采入口:按门店+真实缺项维度逐维评估——评价缺只补评价,
  // 商品齐不得误标;缺维度声明诚实拒绝,不默认商品兜底。
  if (req.entrypoint === "coverage_recover") {
    const dimension = typeof req.coverageDimension === "string" && req.coverageDimension.trim() ? req.coverageDimension.trim() : null;
    if (!dimension) {
      return {
        outcome: "rejected",
        entrypoint: req.entrypoint,
        reason: "缺项补采必须声明真实缺项维度(商品/短视频/直播/评价/竞品)——不得缺省兜底,避免误补",
      };
    }
    const coverage = assessShhCoverage({
      storeId: req.storeId,
      dimension,
      collected: req.coverageCollected ?? [],
      now: req.now,
      platform: req.platform,
      businessDay: req.businessDay,
    });
    if (coverage.status === "missing") {
      return {
        outcome: "recollect_required",
        entrypoint: req.entrypoint,
        reason: `门店 ${req.storeId} 覆盖缺项(${coverage.dimension}):必须先补采该维度再评估,不得在缺项口径下执行更不伪造齐全`,
        dimension: coverage.dimension,
      };
    }
  }

  // 真实审批请求构造——与宿主内 H48 循环同形状:一次性挑战/可信工单/门店平台/规则版本
  const approvalRequest: H48ApprovalRequest = {
    opsExecution: req.approvalBase.opsExecution,
    knowledgeRefs: req.approvalBase.knowledgeRefs,
    decisionId: req.approvalBase.decisionId,
    subtaskId: req.approvalBase.subtaskId,
    seat: req.approvalBase.seat,
    action: spec.actionKind === "publish" ? "publish" : "read",
    tool: req.approvalBase.tool,
    resource: spec.resource,
    version: req.approvalBase.version,
    ruleVersion: req.approvalBase.ruleVersion,
    scope: req.approvalBase.scope,
    publish: spec.actionKind === "publish",
    attempt: req.approvalBase.attempt,
    atMs: req.now,
    storeId: req.storeId,
    platform: req.approvalBase.platform,
    workOrderId: req.approvalBase.workOrderId,
    groupId: req.approvalBase.groupId,
  } as H48ApprovalRequest;

  const verdict = await req.approvalContract.evaluate(approvalRequest);
  if (verdict.decision === "deny") {
    return { outcome: "denied", entrypoint: req.entrypoint, reason: `真实审批合同拒绝:${verdict.reason}`, approvalRequest };
  }
  if (verdict.decision === "needs_human") {
    return { outcome: "blocked", entrypoint: req.entrypoint, reason: `真实审批合同要求人工介入:${verdict.reason}`, missingScope: verdict.missingScope, approvalRequest };
  }

  // 审批通过:构造逐单一次性授权——绑定动作/门店/载荷指纹,10分钟有效
  const intent: ShhActionIntent = {
    actionId: req.actionId,
    storeId: req.storeId,
    brand: req.brand,
    kind: spec.kind,
    dimension: spec.dimension,
    payloadFingerprint: req.payloadFingerprint,
    proofMode: req.proofMode,
    analysisRef: req.analysisRef,
    createdAt: req.now,
    storeNumber: req.storeNumber,
  };
  const approval: ShhApproval = {
    approvalId: verdict.approvalId,
    actionId: intent.actionId,
    storeId: intent.storeId,
    payloadFingerprint: intent.payloadFingerprint,
    grantedBy: "ops-fivestore-approval",
    grantedAt: req.now,
    expiresAt: req.now + 10 * 60 * 1000,
  };
  const loop = await runShhActionLoop({
    intent,
    approval,
    precondition: req.precondition,
    executor: req.executor,
    now: req.now,
    priorLoop: req.priorLoop,
  });
  if (loop.stage === "blocked_unknown") {
    return { outcome: "blocked_unknown", entrypoint: req.entrypoint, reason: loop.reason, loop };
  }
  if (loop.stage === "dispatched") {
    return { outcome: "dispatched", entrypoint: req.entrypoint, reason: loop.reason, loop, approvalId: verdict.approvalId, approvalRequest };
  }
  if (loop.stage === "rejected") {
    return { outcome: "rejected", entrypoint: req.entrypoint, reason: loop.reason, loop, approvalRequest } as ShhDispatchResult;
  }
  // 诚实映射:审批通过但执行/回读失败不得冒充 executed——failed 独立入账(A00-R4-1224-0142)
  if (loop.stage === "failed") {
    return { outcome: "failed", entrypoint: req.entrypoint, reason: loop.reason, loop, approvalRequest };
  }
  return { outcome: "executed", entrypoint: req.entrypoint, loop, approvalId: verdict.approvalId, approvalRequest };
}
