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
  /** 0653 项1:物化采集维度——在途凭据/续跑 trace 贯穿载体,
   * 采集事实派生唯一来源;非补采类入口可为空(维度由注册表映射物化后写入) */
  coverageDimension?: string;
  /** A00-R4-1224-0347 项5:核验语义分流——
   * preknown_material(缺省):事先已知素材比对(既存图/文件),payloadFingerprint 即素材
   *   字节哈希,回读效果指纹必须相等(原固定素材语义不变);
   * fresh_capture:新鲜采集——下单时原图/报表字节尚未存在,数学上不可能预知哈希。
   *   payloadFingerprint 为采集规格摘要(门店+入口+维度+参数 canonical hash);
   *   回读核验三件套替代相等性:回执哈希形状合法+来源时序(采集晚于批准)+
   *   原件字节独立回读重算一致——不得去掉校验或伪造证据。 */
  proofMode?: "preknown_material" | "fresh_capture";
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
  /** 0347 项5:原件采集时间(毫秒)——fresh_capture 时序核验证据:必须先批后采 */
  capturedAtMs?: number;
  /** 0347 项5:执行器已对原件字节独立回读重算——fresh_capture 核验要件;preknown 不要求 */
  artifactBytesVerified?: boolean;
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
    // 0347:executor 的诚实失败原因(原件重算不一致/字节缺失/校验阻断)必须原样上传,
    // 不得用通用文案吞掉——复盘证据链依赖真实原因
    const detail = execError ?? (receipt && typeof receipt === "object" && typeof receipt.detail === "string" && receipt.detail
      ? receipt.detail
      : "执行回执无法验证（非 {ok:true} 形状）");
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

  // A00-R4-1224-0347 项5:回读核验按证明模式分流——不得去掉校验,也不拿审批前
  // 不可能预知的未来字节哈希冒充比对对象。
  const proofMode = intent.proofMode ?? "preknown_material";
  let verified = false;
  let failReason = "";
  if (proofMode === "preknown_material") {
    // 事先已知素材:效果指纹必须与授权载荷一致——不一致即明示失败,不假成功(原语义不变)
    verified = receipt.effectFingerprint === intent.payloadFingerprint;
    if (!verified) failReason = `回读不一致：期望效果 ${intent.payloadFingerprint}，实读 ${receipt.effectFingerprint ?? "缺失"}，按失败处理不假成功`;
  } else {
    // 新鲜采集三件套分别核验:
    // ①回执哈希形状合法(sha256 hex)——deliver 自述原件哈希
    // ②来源时序:采集必须晚于批准(先批后采)——防止拿批准前的旧件冒充本次采集
    // ③原件字节独立回读重算一致——executor 经同步层读回字节重算 sha256 的诚实标记
    const hashShape = typeof receipt.effectFingerprint === "string" && /^[0-9a-f]{64}$/.test(receipt.effectFingerprint);
    const capturedAt = typeof receipt.capturedAtMs === "number" && Number.isFinite(receipt.capturedAtMs) ? receipt.capturedAtMs : null;
    const afterApproval = capturedAt !== null && approval !== null && capturedAt >= approval.grantedAt;
    const bytesVerified = receipt.artifactBytesVerified === true;
    verified = hashShape && afterApproval && bytesVerified;
    if (!verified) {
      const gaps: string[] = [];
      if (!hashShape) gaps.push("回执原件哈希缺失或形状非法");
      if (!afterApproval) gaps.push(capturedAt === null ? "采集来源时间缺失——无法证明先批后采" : `采集时间 ${capturedAt} 早于批准时间 ${approval?.grantedAt}——批准前旧件不得冒充本次采集`);
      if (!bytesVerified) gaps.push("原件字节未经独立回读重算——不得以自述哈希充当核验");
      failReason = `新鲜采集回读核验失败：${gaps.join("；")}，按失败处理不假成功`;
    }
  }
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
      reason: failReason,
      loop: withReview(loop, "failed", now, intent, [proofMode === "preknown_material" ? "回读效果与授权载荷不一致" : "新鲜采集回读核验三件套不齐全"]),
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
  collected: { ref: string; at: number; dimension?: string; storeId?: string; platform?: string; businessDay?: string }[];
  now: number;
  /** 0653 项2a:评估上下文——平台/业务日。采集事实必须同店+同平台+同业务日+同维度
   * 才构成当前缺项的补齐依据;跨店跨日异平台串用禁止,PARTYKING 两店隔离 */
  platform?: string;
  businessDay?: string;
}): { status: "present" | "missing"; reCollect: boolean; dimension: string } {
  // 0653:上下文四维比对——维度之外,店/平台/业务日必须同当前工单;
  // 行缺上下文字段(旧持久化残留/断链)即「历史缺上下文」,不得补齐当前缺项
  const dimensionCollected = input.collected.filter((row) => {
    if (row.dimension !== input.dimension) return false;
    if (!row.storeId || row.storeId !== input.storeId) return false;
    // 行缺上下文(undefined)天然不等于当前值——「历史缺上下文不能补齐」由不等式自然承担
    if (input.platform && row.platform !== input.platform) return false;
    if (input.businessDay && row.businessDay !== input.businessDay) return false;
    return true;
  });
  const missing = dimensionCollected.length === 0;
  return {
    status: missing ? "missing" : "present",
    reCollect: missing,
    dimension: input.dimension,
  };
}
