// A00-R3-R2 包4：苏杭汇模拟授权→执行→回读→复盘动作环（第一条可运行用例）。
// 纯逻辑模拟层：执行器为注入接缝，测试用模拟执行器——不做真实发布、
// 不实控任何平台。纪律：无单独授权/错配/过期/跨店一律拒绝；审批后仅执行一次；
// 前置未知先查；回读核验效果不一致即失败；复盘闭环供 03 复核 01 汇报。

// 门店注册表：与 prism-ops-schedule.ts TEN_ROUTES 六实体一致（一致性由测试锁定）。
// 店号=storeId；PARTYKING 双分店隔离——S5/S6 是不同实体，跨店授权一律拒绝。
export const SHH_STORE_REGISTRY: Record<string, { brand: string; entity: string }> = {
  S1: { brand: "苏杭汇", entity: "昆山首创奥特莱斯店" },
  S2: { brand: "江南公社", entity: "奥特莱斯店" },
  S3: { brand: "海屿季", entity: "昆山奥莱店" },
  S4: { brand: "芝小官", entity: "太仓华发广场店" },
  S5: { brand: "PARTYKING", entity: "工业园区星悦里" },
  S6: { brand: "PARTYKING", entity: "昆山钜潮荟" },
};

export type ShhActionKind = "entry_image_exposure" | "payment_verify" | "ad_placement";
export type ShhCoverageDimension = "商品" | "短视频" | "直播" | "评价" | "竞品";

export type ShhActionIntent = {
  actionId: string;
  storeId: string;
  brand: string;
  kind: ShhActionKind;
  dimension: ShhCoverageDimension | string;
  payloadFingerprint: string;
  analysisRef: string;
  createdAt: number;
  storeNumber?: string;
};

export type ShhApproval = {
  approvalId: string;
  actionId: string;
  storeId: string;
  payloadFingerprint: string;
  grantedBy: string;
  grantedAt: number;
  expiresAt: number;
};

export type ShhPrecondition = {
  status: "verified" | "unknown";
  facts?: Record<string, unknown>;
  coverageMissing?: boolean;
};

export type ShhExecutionReceipt = {
  ok: boolean;
  effectFingerprint?: string;
  detail?: string;
  /** 异步在途:经营回执尚未到达——不是终态失败,不得记 execution 收敛,须留待续跑核验 */
  pending?: boolean;
};
export type ShhExecutor = (intent: ShhActionIntent) => Promise<ShhExecutionReceipt>;

export type ShhLoopRecord = {
  actionId: string;
  storeId: string;
  /** 品牌复盘元数据——从意图如实写入,续跑重建的唯一诚实来源 */
  brand?: string;
  stage: "analyzed" | "authorized" | "dispatched" | "executed" | "readback" | "reviewed" | "rejected" | "failed";
  execution?: { at: number; receiptDetail?: string };
  readback: { verified: boolean; expectedFingerprint: string; actualFingerprint?: string; at?: number };
  review?: {
    outcome: "completed" | "failed";
    evidence: string[];
    deviations: string[];
    storeId: string;
    brand: string;
    reviewedAt: number;
    forChain: string;
  };
};

export type ShhLoopResult = {
  stage: "rejected" | "blocked_unknown" | "dispatched" | "reviewed" | "failed";
  reason: string;
  loop: ShhLoopRecord;
  duplicate?: boolean;
};

function validateStore(intent: ShhActionIntent): string | null {
  const entry = SHH_STORE_REGISTRY[intent.storeId];
  if (!entry) return `门店 ${intent.storeId} 不在六实体注册表内，拒绝执行`;
  if (entry.brand !== intent.brand) return `店号 ${intent.storeId} 与品牌 ${intent.brand} 不符（注册为${entry.brand}），拒绝执行`;
  // 芝小官店号校验：携带店号时必须与注册实体一致
  if (intent.storeNumber && intent.storeNumber !== entry.entity) {
    return `店号不一致：${intent.storeId} 注册为${entry.entity}，携带 ${intent.storeNumber}，拒绝执行`;
  }
  return null;
}

function validateApproval(intent: ShhActionIntent, approval: ShhApproval | null, now: number): string | null {
  if (!approval) return "无单独授权，拒绝执行——动作必须逐单审批，不得批量默认放行";
  if (approval.actionId !== intent.actionId) return `授权错配：审批 ${approval.approvalId} 绑定 ${approval.actionId}，非本动作，拒绝执行`;
  if (approval.storeId !== intent.storeId) {
    return `跨店授权禁执行：审批门店 ${approval.storeId} 与动作门店 ${intent.storeId} 不一致（PARTYKING 双分店等同隔离），拒绝执行`;
  }
  if (approval.payloadFingerprint !== intent.payloadFingerprint) return "授权载荷指纹不符，拒绝执行——审批不得挪用于变更后的内容";
  if (approval.expiresAt <= now) return "授权已过期，拒绝执行";
  return null;
}

export async function runShhActionLoop(input: {
  intent: ShhActionIntent;
  approval: ShhApproval | null;
  precondition: ShhPrecondition;
  executor: ShhExecutor;
  now: number;
  priorLoop?: ShhLoopRecord;
}): Promise<ShhLoopResult> {
  const { intent, approval, precondition, executor, now } = input;
  const baseLoop: ShhLoopRecord = input.priorLoop ?? {
    actionId: intent.actionId,
    storeId: intent.storeId,
    brand: intent.brand,
    stage: "analyzed",
    readback: { verified: false, expectedFingerprint: intent.payloadFingerprint },
  };

  const storeError = validateStore(intent);
  if (storeError) {
    return { stage: "rejected", reason: storeError, loop: { ...baseLoop, stage: "rejected" } };
  }
  const approvalError = validateApproval(intent, approval, now);
  if (approvalError) {
    return { stage: "rejected", reason: approvalError, loop: { ...baseLoop, stage: "rejected" } };
  }
  if (precondition.coverageMissing) {
    return { stage: "rejected", reason: "覆盖缺项：须先补采再评估，不得在缺项口径下执行更不伪造齐全", loop: { ...baseLoop, stage: "rejected" } };
  }
  if (precondition.status === "unknown") {
    return {
      stage: "blocked_unknown",
      reason: "前置状态未知，必须先查实核验再决策；不得在未知状态贸然执行",
      loop: { ...baseLoop, stage: "analyzed" },
    };
  }

  // 恰好一次：回放已执行台账——同动作已执行过即幂等收敛，绝不二次调用执行器
  if (input.priorLoop?.execution) {
    const verified = input.priorLoop.readback.verified;
    return {
      stage: verified ? "reviewed" : "failed",
      reason: verified ? "回放收敛：该动作已执行并核验，重复触发幂等不再执行" : "回放收敛：该动作已执行但回读未通过，维持失败结论",
      loop: { ...input.priorLoop },
      duplicate: true,
    };
  }

  const loop: ShhLoopRecord = { ...baseLoop, stage: "authorized" };
  let receipt: ShhExecutionReceipt | null = null;
  let execError: string | null = null;
  try {
    receipt = await executor(intent);
  } catch (error) {
    execError = error instanceof Error ? error.message : String(error);
  }

  // 异步在途:回执未达不等于失败——不记 execution、不写复盘,stage 留 dispatched 待续跑核验
  if (!execError && receipt && typeof receipt === "object" && receipt.ok !== true && receipt.pending === true) {
    return {
      stage: "dispatched",
      reason: receipt.detail ?? "经营回执在途",
      loop: { ...loop, stage: "dispatched" },
    };
  }
  if (execError || !receipt || typeof receipt !== "object" || receipt.ok !== true) {
    const detail = execError ?? "执行回执无法验证（非 {ok:true} 形状）";
    const failed: ShhLoopRecord = {
      ...loop,
      stage: "failed",
      execution: { at: now, receiptDetail: detail },
      readback: { verified: false, expectedFingerprint: intent.payloadFingerprint, at: now },
    };
    return { stage: "failed", reason: `执行失败：${detail}`, loop: withReview(failed, "failed", now, intent, [`执行失败：${detail}`]) };
  }

  loop.stage = "executed";
  loop.execution = { at: now, receiptDetail: receipt.detail };

  // 回读核验：效果指纹必须与授权载荷一致——不一致即明示失败，不假成功
  const verified = receipt.effectFingerprint === intent.payloadFingerprint;
  loop.readback = {
    verified,
    expectedFingerprint: intent.payloadFingerprint,
    actualFingerprint: receipt.effectFingerprint,
    at: now,
  };
  if (!verified) {
    loop.stage = "failed";
    return {
      stage: "failed",
      reason: `回读不一致：期望效果 ${intent.payloadFingerprint}，实读 ${receipt.effectFingerprint ?? "缺失"}，按失败处理不假成功`,
      loop: withReview(loop, "failed", now, intent, ["回读效果与授权载荷不一致"]),
    };
  }

  loop.stage = "reviewed";
  return { stage: "reviewed", reason: "授权、执行、回读、复盘闭环完成", loop: withReview(loop, "completed", now, intent, []) };
}

function withReview(loop: ShhLoopRecord, outcome: "completed" | "failed", now: number, intent: ShhActionIntent, deviations: string[]): ShhLoopRecord {
  const evidence: string[] = [];
  if (loop.execution) evidence.push(`执行于${loop.execution.at}${loop.execution.receiptDetail ? `：${loop.execution.receiptDetail}` : ""}`);
  if (loop.readback.at) evidence.push(`回读${loop.readback.verified ? "一致" : "不一致"}（期望${loop.readback.expectedFingerprint}${loop.readback.actualFingerprint ? `/实读${loop.readback.actualFingerprint}` : ""}）`);
  return {
    ...loop,
    review: {
      outcome,
      evidence,
      deviations,
      storeId: intent.storeId,
      brand: intent.brand,
      reviewedAt: now,
      forChain: "05采集→03复核→01汇报",
    },
  };
}

// 覆盖评估：商品/短视频/直播/评价/竞品五维——按真实缺项维度逐维评估，
// 采集记录携带维度标记,只判定所评维度的台账;缺项诚实标记补采,不伪造齐全。
// A00-R4 审计修复:不得把全量采集的有无当作单一维度的有无——商品齐而评价缺时,
// 评价维度必须独立判定为缺,商品维度不得被误标。
export function assessShhCoverage(input: {
  storeId: string;
  dimension: ShhCoverageDimension | string;
  collected: { ref: string; at: number; dimension?: string }[];
  now: number;
}): { status: "present" | "missing"; reCollect: boolean; dimension: string } {
  // 维度化过滤:无维度标记的旧记录只算入明确匹配;评价缺只由评价台账判定
  const dimensionCollected = input.collected.filter((row) => row.dimension === input.dimension);
  const missing = dimensionCollected.length === 0;
  return {
    status: missing ? "missing" : "present",
    reCollect: missing,
    dimension: input.dimension,
  };
}
