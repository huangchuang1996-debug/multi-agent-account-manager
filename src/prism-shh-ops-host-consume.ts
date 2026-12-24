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
  validateOpsFiveStoreEventProof,
  validateOpsFiveStoreExecutionSpec,
  type OpsFiveStoreProfile,
} from "./prism-ops-fivestore";
import {
  triggerShhDispatchFromRegisteredUpstream,
} from "./prism-shh-ops-registry";
import { runShhActionLoop, type ShhExecutor, type ShhExecutionReceipt, type ShhActionIntent } from "./prism-shh-action-loop";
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
 * 宿主生产执行器:真实经营只读回执适配(A00-R4-1224-0142 重构)。
 * 旧实现经 prism_devices(action=scan) 读 factEvidence.fingerprint——该字段在生产
 * DeviceStatus 不存在(scan 为安卓设备枚举,与经营采集无关),属从模拟数据制造成功指纹,已废除。
 * 真实桥协议:05 席端执行采集后,经 H47 deliver 信封回报 ops-fivestore-proof-v2 证明,
 * artifactHash 为原件字节 SHA-256——效果指纹唯一诚实来源。
 * 纪律:回执未达/畸形/校验阻断一律 ok:false 明确原因,缺接口明示,绝不伪造。
 */
// 0553/0653:必需指标字段单一真值源在 prism-ops-fivestore——consume 核验与下发指令同源,
// 核销指令 verifiedCount/pendingCount 与代码完全一致;曝光 exposureCount/visitorCount 独立口径
import { OPS_FIVESTORE_REQUIRED_METRICS, OPS_FIVESTORE_COVERAGE_METRICS, parseOpsOriginalReport } from "./prism-ops-fivestore";
const SHH_REQUIRED_METRICS: Record<string, string[]> = OPS_FIVESTORE_REQUIRED_METRICS;
const COVERAGE_DIMENSION_METRICS: Record<string, string[]> = OPS_FIVESTORE_COVERAGE_METRICS;

export function createShhOpsReadbackExecutor(input: {
  getSnapshot: () => ManagerSnapshot | null;
  challengeId: string;
  spec: Parameters<typeof validateOpsFiveStoreEventProof>[1];
  now: () => number;
  /** A00-R4-1224-0451:本动作入口期望的采集资源——由调用方按 entrypoint 从注册表解析传入
   * (intent 的 kind 不唯一反推资源:多入口共享 entry_image_exposure)。
   * 回执 resource 缺失或不符即判维度错配——曝光回执不得替核销交差。 */
  expectedResource?: string;
  /** 0553 项2:本动作入口与补采维度——必需指标字段按业务域核验,
   * 无关指标(核销配评价数等)不得冒充证据;未传按资源反查退化为泛化核验并明示 */
  entrypoint?: string;
  coverageDimension?: string;
  /** A00-R4-1224-0347 项5:原件字节独立回读通道——deliver 自述 artifactHash 不得
   * 直接充当核验;经同步层读回原件字节重算 sha256 比对一致才算独立回读。
   * 生产由宿主接线注入同步附件存储实现;未注入即缺接口——fresh_capture 核验必败,
   * 诚实明示,绝不放宽。返回 null 为原件缺失/未达。 */
  readArtifactBytes?: (hash: string) => Promise<Uint8Array | null>;
}): ShhExecutor {
  return async (intent: ShhActionIntent): Promise<ShhExecutionReceipt> => {
    const snapshot = input.getSnapshot();
    if (!snapshot) {
      return { ok: false, detail: "宿主快照不可用——无法核验经营回执,缺能力明示阻塞" };
    }
    const now = input.now();
    const receipts: { hash: string; at: number; capturedAtMs?: number; resource?: string; metrics?: Record<string, number | null> }[] = [];
    const rejections: string[] = [];
    for (const group of snapshot.groupChats ?? []) {
      for (const message of group.messages ?? []) {
        const content = typeof message.content === "string" ? message.content : "";
        if (!content) continue;
        // 解析群内 H47 信封(结构化回执行)——与宿主同一解析纪律
        const jsonStart = content.indexOf("{");
        if (jsonStart < 0) continue;
        type EnvelopeShape = { loop?: { action?: string; ops?: unknown; subtaskId?: string } };
        let envelope: EnvelopeShape | null = null;
        try {
          envelope = JSON.parse(content.slice(jsonStart)) as EnvelopeShape;
        } catch {
          continue;
        }
        if (!envelope || typeof envelope !== "object" || !envelope.loop) continue;
        if (envelope.loop.action !== "deliver") continue;
        const ops = envelope.loop.ops;
        if (!ops || typeof ops !== "object") continue;
        const proofInput = ops as Record<string, unknown>;
        // 挑战绑定:只采纳本动作一次性挑战的回执——他单回执不得挪用
        if (proofInput.challengeId !== input.challengeId) continue;
        const validated = validateOpsFiveStoreEventProof("deliver", input.spec, ops, now);
        if (!validated.ok) {
          rejections.push(validated.reason ?? "回执校验失败");
          continue;
        }
        const proof = validated.proof;
        if (proof?.artifactHash) receipts.push({
          hash: proof.artifactHash, at: now,
          ...(typeof proof.artifactCapturedAtMs === "number" ? { capturedAtMs: proof.artifactCapturedAtMs } : {}),
          ...(proof.resource ? { resource: proof.resource } : {}),
          ...(proof.metrics ? { metrics: proof.metrics } : {}),
        });
      }
    }
    if (rejections.length && !receipts.length) {
      return { ok: false, detail: `经营只读回执校验阻断:${rejections[0]}——按失败入账不冒充` };
    }
    if (!receipts.length) {
      return {
        ok: false,
        pending: true,
        detail: `经营只读回执未达——05 席端 deliver 为异步在途,本动作(${clean(intent.actionId)})暂不可核验;接口真实存在但证据未到位,绝不伪造指纹`,
      };
    }
    if (receipts.length > 1) {
      return { ok: false, detail: "同一挑战的经营回执不唯一——须人工核销,不得擅自采纳" };
    }
    // 0451:业务维度关联核验——回执必须证明采集对象与本动作入口的资源维度一致。
    // 相同挑战只证明时序绑定,不证明业务归属:曝光回执不得替核销交差,反之亦然。
    const expectedResource = input.expectedResource;
    const actualResource = receipts[0].resource;
    if (!actualResource) {
      return { ok: false, detail: `回执缺采集资源维度载体——无法证明与本动作(${clean(intent.actionId)})业务关联,相同挑战不构成采纳依据` };
    }
    if (expectedResource && actualResource !== expectedResource) {
      return { ok: false, detail: `回执业务维度不符——本动作期望采集 ${expectedResource},回执实为 ${actualResource};维度错配按失败入账,不得跨入口冒领` };
    }
    // 0451:空指标不构成采集证据——metrics 缺失/全空/全 null 不得判过
    const metrics = receipts[0].metrics;
    const metricValues = metrics ? Object.values(metrics).filter((v) => typeof v === "number" && Number.isFinite(v)) : [];
    if (!metrics || !metricValues.length) {
      return { ok: false, detail: "回执空指标——无任何有效采集数值不构成经营证据,按失败入账不冒充核验通过" };
    }
    // 0553 项2:按业务必需字段核验——每类业务独立证据要求,无关指标不得顶数。
    // 允许合法零(已核销 0 是有效证据);必需字段全缺/全 null 即「未验证」诚实入账。
    const ep = clean(input.entrypoint);
    const required = ep === "coverage_recover"
      ? (COVERAGE_DIMENSION_METRICS[clean(input.coverageDimension)] ?? [])
      : (SHH_REQUIRED_METRICS[ep] ?? []);
    if (ep && required.length) {
      const hits = required.filter((key) => typeof metrics[key] === "number" && Number.isFinite(metrics[key] as number));
      const reportedKeys = Object.keys(metrics).filter((key) => typeof metrics[key] === "number" && Number.isFinite(metrics[key] as number));
      if (!hits.length) {
        return {
          ok: false,
          detail: `回执指标与本动作(${ep})业务必需字段无关——需 ${required.join("/")} 至少其一(合法零有效),实报仅 [${reportedKeys.join(",")}] 属无关指标;证据未验证,不得冒充核验通过`,
        };
      }
      // 0653 项2c:必需字段全命中——缺任一即「缺数据报告缺项」,不得部分命中冒充通过。
      // 合法的零仍是有效值(已核销 0 属真实经营事实);缺项与零严格区分。
      const missing = required.filter((key) => !(typeof metrics[key] === "number" && Number.isFinite(metrics[key] as number)));
      if (missing.length) {
        return {
          ok: false,
          detail: `回执缺本动作(${ep})必需字段 ${missing.join("/")}——缺数据即报告缺项,证据未验证不得冒充核验通过(已报 [${reportedKeys.join(",")}])`,
        };
      }
    } else if (ep && !required.length && ep !== "coverage_recover" && !(ep in SHH_REQUIRED_METRICS)) {
      return { ok: false, detail: `本动作(${ep})无注册必需字段口径——证据要求未定义即未验证,不得放宽判过` };
    }
    // 0347 项5:独立回读——deliver 自述哈希必须经原件字节重算复核。
    // 字节通道缺失时如实标记未核验(fresh_capture 将由 loop 判失败),绝不用自述冒充核验。
    let bytesVerified = false;
    let byteNote = "";
    if (input.readArtifactBytes) {
      const bytes = await input.readArtifactBytes(receipts[0].hash);
      if (!bytes) {
        return { ok: false, detail: `原件字节读回缺失——hash ${receipts[0].hash.slice(0, 16)}… 同步层无对应字节,不得凭自述哈希核验` };
      }
      const digest = await sha256Hex(bytes);
      if (digest !== receipts[0].hash) {
        return { ok: false, detail: `原件字节重算不一致——自述 ${receipts[0].hash.slice(0, 16)}… 实算 ${digest.slice(0, 16)}…,原件错误按失败入账` };
      }
      bytesVerified = true;
      byteNote = ";原件字节独立回读重算一致";
      // 0653 项2b:业务事实核验——附件完整(字节一致)不等于业务事实一致。
      // 本地只读解析真实报表:核对实际目标(店/平台)、日(业务日)与申报指标;
      // 矛盾即失败,不支持解析则待核——绝不只凭附件完整报已验证。
      const parsed = parseOpsOriginalReport(bytes);
      if (!parsed.ok) {
        return { ok: false, detail: `原件不支持解析(${parsed.reason})——待核不报已验证;附件完整不构成业务事实证据` };
      }
      const report = parsed.report;
      const profile = (input.spec as { profile?: { storeId?: string; platform?: string; businessDay?: string } }).profile ?? {};
      const contextMismatch: string[] = [];
      if (profile.storeId && report.storeId !== profile.storeId) contextMismatch.push("门店");
      if (profile.platform && report.platform !== profile.platform) contextMismatch.push("平台");
      if (profile.businessDay && report.businessDay !== profile.businessDay) contextMismatch.push("业务日");
      if (contextMismatch.length) {
        return { ok: false, detail: `原件业务事实与工单目标矛盾——${contextMismatch.join("/")}不符:跨店跨日或异平台原件不得充当本工单证据,按失败入账` };
      }
      // 申报指标核对:必需字段命中项——原件值与申报值必须一致(零也是值,同源一致性不含糊);
      // 原件缺该必需字段即无法核对申报——待核不报已验证
      if (required.length) {
        const hits = required; // 0653:全命中口径——必需字段逐项核对,无一豁免
        for (const key of hits) {
          const original = report.metrics[key];
          if (typeof original !== "number" || !Number.isFinite(original)) {
            return { ok: false, detail: `原件缺申报必需字段(${key})——无法核对申报指标,待核不报已验证` };
          }
          if (original !== (metrics[key] as number)) {
            return { ok: false, detail: `原件业务事实与申报矛盾——指标 ${key} 申报与原件不一致(附件完整但内容相反),按失败入账不得核验通过` };
          }
        }
      }
      byteNote += ";业务事实同源核对一致";
    } else {
      byteNote = ";缺字节回读接口——独立核验未完成";
    }
    return {
      ok: true,
      effectFingerprint: receipts[0].hash,
      ...(receipts[0].capturedAtMs != null ? { capturedAtMs: receipts[0].capturedAtMs } : {}),
      artifactBytesVerified: bytesVerified,
      detail: `经营只读回执核验:挑战 ${input.challengeId} 绑定原件哈希在案(采集于 ${receipts[0].capturedAtMs ?? receipts[0].at})${byteNote}`,
    };
  };
}

/** 生产字节回读实现:遍历快照群消息媒体定位 hash 对应 cacheFile,
 * 经 load_cached_media 官方命令读回字节(base64 解码)——真实通道,非测试替身。 */
export function createSnapshotArtifactReader(input: {
  getSnapshot: () => ManagerSnapshot | null;
  invoke: HostInvoke;
}): (hash: string) => Promise<Uint8Array | null> {
  return async (hash: string): Promise<Uint8Array | null> => {
    const snapshot = input.getSnapshot();
    if (!snapshot) return null;
    for (const group of snapshot.groupChats ?? []) {
      for (const message of group.messages ?? []) {
        for (const media of (message as { media?: { contentSha256?: string | null; syncBlobSha256?: string | null; cacheFile?: string | null }[] }).media ?? []) {
          const mediaHash = (media.contentSha256 ?? "") || (media.syncBlobSha256 ?? "");
          if (mediaHash !== hash) continue;
          const cacheFile = typeof media.cacheFile === "string" && media.cacheFile ? media.cacheFile : null;
          if (!cacheFile) return null;
          try {
            const payload = await input.invoke<{ dataBase64?: string }>("load_cached_media", { cacheFile });
            if (!payload || typeof payload.dataBase64 !== "string") return null;
            const binary = atob(payload.dataBase64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            return bytes;
          } catch {
            return null;
          }
        }
      }
    }
    return null;
  };
}

/** sha256 hex——宿主侧原件重算唯一实现;优先 subtle,退化 node crypto(测试/隔离运行)。 */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", bytes as BufferSource);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const nodeCrypto = (globalThis as { process?: unknown }).process ? await import("node:crypto") : null;
  if (nodeCrypto) {
    return nodeCrypto.createHash("sha256").update(bytes).digest("hex");
  }
  throw new Error("sha256 不可用——无法独立回读,缺能力明示");
}

export type ShhDispatchTrace = {
  subtaskId: string;
  entrypoint: string;
  outcome: "executed" | "dispatched" | "failed" | "blocked" | "denied" | "blocked_unknown" | "rejected" | "recollect_required";
  reason?: string;
  approvalId?: string;
  workOrderId?: string;
  at: number;
  /** 0553 项2:补采目标维度——coverage_recover 动作的采集事实归属维度,
   * 补采闭环评估的唯一诚实来源(同维度补齐后再次评估须能结束) */
  coverageDimension?: string;
  /** 0653 项2a:采集上下文——店/平台/业务日入账物化(签发 spec 真值源)。
   * 跨店跨日异平台采集不得补当前缺项;历史缺上下文不能补齐当前缺项 */
  storeId?: string;
  platform?: string;
  businessDay?: string;
  /** 在途续跑凭据:dispatched 时携带——宿主每轮补扫重投,回执到位后核验收敛 */
  pendingResume?: {
    loopRecord: import("./prism-shh-action-loop").ShhLoopRecord;
    challengeId: string;
    /** opsExecutionStore 持久副本键——宿主重建后按实际单据来源验证在途凭据(0238) */
    storeKey: string;
    spec: import("./prism-ops-fivestore").OpsFiveStoreExecutionSpec;
    intent: import("./prism-shh-action-loop").ShhActionIntent;
    approval: import("./prism-shh-action-loop").ShhApproval;
    precondition: import("./prism-shh-action-loop").ShhPrecondition;
    entrypoint: string;
    workOrderId: string;
    /** 0754 项一:子任务归属随凭据——续跑 trace 必须归真实派发子任务,
     * 不得以 actionId 冒充(同工单多子任务时归因断裂即串项) */
    subtaskId?: string;
    /** 0653 项2a:采集上下文随凭据——跨重启续跑 trace 物化守恒 */
    storeId?: string;
    platform?: string;
    businessDay?: string;
  };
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
  /** 真实工单挑战来源:loop snapshot 中已签发下发的 opsExecution——A00-R4-1224-0238 修复。
   *  苏杭汇动作不得使用平行编号:回执必须绑定确实下发给经营席的工单挑战。 */
  getLoopSnapshot: () => { decisions?: { decisionId?: string; subtasks?: { subtaskId?: string; opsExecution?: unknown }[] }[] } | null;
  decisionId: string;
  version: string;
  scope: H48ApprovalRequest["scope"];
  now: number;
  /** 0553 项2:采集事实——补采闭环评估依据。由宿主从 trace 台账派生注入;
   *  上游 intent 不可能知道什么已采集,不得由 intent 自称已采。 */
  coverageCollected?: { ref: string; at: number; dimension?: string }[];
}): Promise<ShhDispatchTrace[]> {
  const traces: ShhDispatchTrace[] = [];
  for (const subtask of input.subtasks) {
    if (!subtask.shhAction) continue;
    const subtaskId = clean(subtask.subtaskId);
    const entrypoint = clean((subtask.shhAction as Record<string, unknown>).entrypoint);
    // 0553:采集维度入账即物化——explicit 优先,缺省取注册表 coverageDimension 映射;
    // 派生采集事实时零依赖读 row 即可,不得在读取侧再查表(读取侧漂移即断链)
    const intentDim = clean((subtask.shhAction as Record<string, unknown>).coverageDimension);
    const registryDim = entrypoint && entrypoint in SHH_ENTRYPOINT_REGISTRY
      ? SHH_ENTRYPOINT_REGISTRY[entrypoint as ShhEntrypoint]?.coverageDimension
      : undefined;
    const materializedDim = intentDim || clean(registryDim);
    const base = {
      subtaskId, entrypoint: entrypoint || "unknown", at: input.now,
      ...(materializedDim ? { coverageDimension: materializedDim } : {}),
    };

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
    // A00-R4-1224-0238:复用真实下发工单的 opsExecution——approve consume 时
    // evaluateAndDispatch 已为工单 subtask 签发一次性挑战(持久化副本幂等恢复)。
    // 苏杭汇动作核验的正是该工单采集回执;平行签发将产生无人接收的编号,严禁。
    const loopSnapshot = input.getLoopSnapshot();
    const workOrderTask = loopSnapshot?.decisions
      ?.find((decision) => decision.decisionId === input.decisionId)
      ?.subtasks?.find((task) => task.subtaskId === subtaskId);
    const validatedSpec = validateOpsFiveStoreExecutionSpec(workOrderTask?.opsExecution);
    if (!validatedSpec.ok) {
      traces.push({
        ...base,
        outcome: "rejected",
        reason: `工单挑战不可用:${workOrderTask?.opsExecution ? (validatedSpec.reason ?? "畸形") : "尚未签发或不在台账"}——苏杭汇动作不得使用平行编号,已阻塞`,
      });
      continue;
    }
    const spec = validatedSpec.value;
    const challengeId = spec.challengeId;
    // 0653 项2a:采集上下文物化——店/平台/业务日取自签发 spec 真值源,
    // 跨店跨日异平台串用防护依赖入账上下文的完整性;缺失如实空,不伪造
    const collectCtx = {
      ...(clean(spec.profile?.storeId) ? { storeId: clean(spec.profile.storeId) } : {}),
      ...(clean(spec.profile?.platform) ? { platform: clean(spec.profile.platform) } : {}),
      ...(clean(spec.profile?.businessDay) ? { businessDay: clean(spec.profile.businessDay) } : {}),
    };
    // 真实经营只读回执适配——快照即最外层平台 I/O 载体,隔离测试替换快照即全链隔离
    const activeSnapshot = input.snapshot;
    const executor = createShhOpsReadbackExecutor({
      getSnapshot: () => activeSnapshot,
      challengeId,
      spec,
      expectedResource: SHH_ENTRYPOINT_REGISTRY[entrypoint as ShhEntrypoint]?.resource,
      entrypoint,
      coverageDimension: clean((intent as { coverageDimension?: string }).coverageDimension) || undefined,
      now: () => input.now,
      readArtifactBytes: createSnapshotArtifactReader({ getSnapshot: () => activeSnapshot, invoke: input.invoke }),
    });
    const result = await triggerShhDispatchFromRegisteredUpstream({
      snapshot: input.snapshot,
      approvalContract: input.approvalContract,
      request: {
        workOrderId,
        entrypoint: entrypoint as ShhEntrypoint,
        actionId: clean(intent.actionId),
        payloadFingerprint: clean(intent.payloadFingerprint),
        proofMode: (intent as { proofMode?: "preknown_material" | "fresh_capture" }).proofMode,
        analysisRef: clean(intent.analysisRef),
        storeNumber: clean(intent.storeNumber) || undefined,
        opsExecution: spec,
        subtaskId,
        seat: clean(subtask.seat),
        tool: clean(subtask.tool),
        version: input.version,
        attempt: 1,
        precondition: { status: "verified", facts: { source: "host-work-order-binding", workOrderId } },
        executor,
        now: input.now,
        // 0553:采集事实只认宿主派生——intent 自称已采不构成事实(上游无从知道,自称即伪造面)
        coverageCollected: input.coverageCollected,
        coverageDimension: clean(intent.coverageDimension) || undefined,
        // 0653 项2a:评估上下文同源——签发 spec 平台/业务日,跨店跨日串用防护
        platform: collectCtx.platform,
        businessDay: collectCtx.businessDay,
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
    const trace: ShhDispatchTrace = {
      ...base,
      ...collectCtx,
      outcome: dispatch.outcome === "executed" ? "executed"
        : dispatch.outcome === "dispatched" ? "dispatched"
        : dispatch.outcome === "failed" ? "failed"
        : dispatch.outcome === "denied" ? "denied"
        : dispatch.outcome === "blocked" ? "blocked"
        : dispatch.outcome === "blocked_unknown" ? "blocked_unknown"
        : dispatch.outcome === "recollect_required" ? "recollect_required"
        : "rejected",
      reason: "reason" in dispatch ? dispatch.reason : undefined,
      approvalId: dispatch.outcome === "executed" || dispatch.outcome === "dispatched" ? dispatch.approvalId : undefined,
      workOrderId,
    };
    // 在途登记:续跑所需的全部凭据随轨迹携带——宿主实例持久记忆,下轮补扫重投
    if (dispatch.outcome === "dispatched") {
      const namespace = clean((subtask as unknown as Record<string, unknown>).groupId) || clean((input.scope as unknown as Record<string, unknown> | undefined)?.groupId) || "ungrouped";
      const ruleVersion = clean((subtask as unknown as Record<string, unknown>).ruleVersion) || clean((input.scope as unknown as Record<string, unknown> | undefined)?.ruleVersion) || input.version;
      trace.pendingResume = buildShhPendingResume({
        dispatch, intent, spec, challengeId, entrypoint, workOrderId,
        namespace, ruleVersion, decisionId: input.decisionId, subtaskId, now: input.now,
        coverageDimension: materializedDim || undefined,
        collectCtx,
      });
    }
    traces.push(trace);
  }
  return traces;
}

/** 在途凭据构造——consume 与 UI 采集链共享的唯一构造器(0347 项4):
 * 续跑所需全部凭据(loop 记录/挑战/spec/意图/审批)按 dispatch 真实台账重建,
 * brand 等复盘元数据取自台账溯源,绝不虚构。 */
export function buildShhPendingResume(args: {
  dispatch: { loop: { loop: import("./prism-shh-action-loop").ShhLoopRecord }; approvalId: string };
  intent: { actionId?: unknown; payloadFingerprint?: unknown; analysisRef?: unknown; storeNumber?: unknown; proofMode?: "preknown_material" | "fresh_capture" };
  spec: import("./prism-ops-fivestore").OpsFiveStoreExecutionSpec;
  challengeId: string;
  entrypoint: string;
  workOrderId: string;
  namespace: string;
  ruleVersion: string;
  decisionId: string;
  subtaskId: string;
  now: number;
  /** 0653 项1:物化采集维度——续跑 trace 维度贯穿的唯一来源;
   *  缺则在途恢复后采集事实断链,coverage 补采永不收敛 */
  coverageDimension?: string;
  /** 0653 项2a:采集上下文(店/平台/业务日)——续跑 trace 物化同源 */
  collectCtx?: { storeId?: string; platform?: string; businessDay?: string };
}): NonNullable<ShhDispatchTrace["pendingResume"]> {
  const { dispatch, intent, spec, challengeId, entrypoint, workOrderId, namespace, ruleVersion, decisionId, subtaskId, now, coverageDimension, collectCtx } = args;
  const storeKey = `ops-fivestore-exec:${encodeURIComponent(`${namespace}:${ruleVersion}:${decisionId}:${subtaskId}`)}:1`;
  return {
    loopRecord: dispatch.loop.loop,
    challengeId,
    storeKey,
    spec,
    intent: {
      actionId: clean(intent.actionId),
      storeId: dispatch.loop.loop.storeId,
      brand: dispatch.loop.loop.brand ?? dispatch.loop.loop.storeId,
      kind: SHH_ENTRYPOINT_REGISTRY[entrypoint as ShhEntrypoint]?.kind ?? "entry_image_exposure",
      dimension: SHH_ENTRYPOINT_REGISTRY[entrypoint as ShhEntrypoint]?.dimension ?? "",
      payloadFingerprint: clean(intent.payloadFingerprint),
      proofMode: intent.proofMode,
      analysisRef: clean(intent.analysisRef),
      createdAt: now,
      storeNumber: clean(intent.storeNumber) || undefined,
      // 0653:维度随凭据持久化——重启恢复后续跑 trace 仍贯穿,采集事实可派生
      ...(coverageDimension ? { coverageDimension } : {}),
    },
    approval: {
      approvalId: dispatch.approvalId,
      actionId: clean(intent.actionId),
      storeId: dispatch.loop.loop.storeId,
      payloadFingerprint: clean(intent.payloadFingerprint),
      grantedBy: "ops-fivestore-approval",
      grantedAt: now,
      expiresAt: now + 10 * 60 * 1000,
    },
    precondition: { status: "verified", facts: { source: "host-work-order-binding", workOrderId } },
    entrypoint,
    workOrderId,
    subtaskId,
    // 0653 项2a:上下文随凭据——跨重启续跑 trace 物化守恒
    ...(collectCtx?.storeId ? { storeId: collectCtx.storeId } : {}),
    ...(collectCtx?.platform ? { platform: collectCtx.platform } : {}),
    ...(collectCtx?.businessDay ? { businessDay: collectCtx.businessDay } : {}),
  };
}

/**
 * 在途续跑:宿主每轮补扫入口——对历史 dispatched 在途动作重投动作环。
 * 幂等纪律:priorLoop 传入,已核验收敛的动作绝不二次执行;回执未达保持在途,到位即核验。
 * 快照取当轮最新——回执是异步到达的,续跑的唯一新输入就是时间与新快照。
 */
export async function resumePendingShhDispatch(input: {
  pending: NonNullable<ShhDispatchTrace["pendingResume"]>;
  snapshot: ManagerSnapshot;
  now: number;
  /** 0347 项5:字节回读经官方 load_cached_media 命令——宿主 invoke 真实通道 */
  invoke: HostInvoke;
}): Promise<{ outcome: "reviewed" | "failed" | "dispatched" | "rejected"; reason: string; loopRecord: import("./prism-shh-action-loop").ShhLoopRecord }> {
  const executor = createShhOpsReadbackExecutor({
    getSnapshot: () => input.snapshot,
    challengeId: input.pending.challengeId,
    spec: input.pending.spec,
    expectedResource: SHH_ENTRYPOINT_REGISTRY[input.pending.entrypoint as ShhEntrypoint]?.resource,
    entrypoint: input.pending.entrypoint,
    coverageDimension: clean((input.pending.intent as { coverageDimension?: string }).coverageDimension) || undefined,
    now: () => input.now,
    // 0347 项5:生产字节回读——同步媒体 cacheFile 官方通道,缺媒体/缺字节如实 null
    readArtifactBytes: createSnapshotArtifactReader({ getSnapshot: () => input.snapshot, invoke: input.invoke }),
  });
  const result = await runShhActionLoop({
    intent: input.pending.intent,
    approval: input.pending.approval,
    precondition: input.pending.precondition,
    executor,
    now: input.now,
    priorLoop: input.pending.loopRecord,
  });
  return { outcome: result.stage as "reviewed" | "failed" | "dispatched" | "rejected", reason: result.reason, loopRecord: result.loop };
}
