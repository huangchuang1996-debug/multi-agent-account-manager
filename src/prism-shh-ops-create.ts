/**
 * A00-R4-1224-0347 项4:苏杭汇动作真实创建入口——页面/调度输入到意图构造的唯一合规层。
 * 此前 shhAction 在应用内只有类型和消费,没有构造来源:测试拼好信封直接喂宿主,
 * 生产无任何真实创建路径。本模块是 UI/调度输入→shhAction 意图的唯一构造器:
 * - fresh_capture(默认):新鲜采集——载荷指纹为采集规格摘要(canonical hash);
 *   规格内容门店+入口+维度+店号+版本,五元组唯一确定采集任务,审批对象即该规格;
 * - preknown_material:事先已知素材比对——调用方必须给真实素材字节哈希;
 * - actionId 机械生成(时间+计数),同刻多次创建唯一;analysisRef 必填决策证据链。
 * 纪律:本层只构造意图——审批/挑战/工单绑定仍由宿主真实链核验,意图无授权效力。
 */
import type { ShhEntrypoint } from "./prism-shh-ops-dispatch";
import { SHH_ENTRYPOINT_REGISTRY } from "./prism-shh-ops-dispatch";

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** canonical 规格串:五元组排序拼接——同义不同序不得产生不同指纹。 */
export function shhCaptureSpecCanonical(spec: {
  storeId: string;
  entrypoint: ShhEntrypoint;
  dimension: string;
  storeNumber?: string;
  coverageDimension?: string;
}): string {
  return JSON.stringify({
    coverageDimension: clean(spec.coverageDimension),
    dimension: clean(spec.dimension),
    entrypoint: spec.entrypoint,
    storeId: clean(spec.storeId),
    storeNumber: clean(spec.storeNumber),
  });
}

/** sha256 hex——与宿主同实现:优先 subtle,退化 node crypto。 */
async function sha256HexText(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", bytes as BufferSource);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const nodeCrypto = (globalThis as { process?: unknown }).process ? await import("node:crypto") : null;
  if (nodeCrypto) return nodeCrypto.createHash("sha256").update(bytes).digest("hex");
  throw new Error("sha256 不可用——缺能力明示");
}

let actionCounter = 0;

export type ShhCreateIntentInput = {
  storeId: string;
  entrypoint: ShhEntrypoint;
  analysisRef: string;
  storeNumber?: string;
  coverageDimension?: string;
  now: number;
  /** preknown 模式必填:真实素材字节 sha256 hex——比对对象必须事先真实存在 */
  materialHash?: string;
  /** 显式指定模式;缺省按 materialHash 有无推导——有素材即比对,无素材即新采 */
  proofMode?: "preknown_material" | "fresh_capture";
};

export type ShhCreatedIntent = {
  entrypoint: string;
  actionId: string;
  payloadFingerprint: string;
  analysisRef: string;
  storeNumber?: string;
  coverageDimension?: string;
  proofMode: "preknown_material" | "fresh_capture";
};

/** 从页面/调度真实输入构造 shhAction 意图——唯一合规构造器。 */
export async function createShhActionIntent(input: ShhCreateIntentInput): Promise<
  { ok: true; intent: ShhCreatedIntent } | { ok: false; reason: string }
> {
  const storeId = clean(input.storeId);
  if (!storeId) return { ok: false, reason: "缺门店——意图必须绑定真实门店" };
  if (!(input.entrypoint in SHH_ENTRYPOINT_REGISTRY)) {
    return { ok: false, reason: `业务入口未知:${input.entrypoint}——十类入口之外不得创建` };
  }
  const analysisRef = clean(input.analysisRef);
  if (!analysisRef) return { ok: false, reason: "缺分析引用——无决策证据链不得创建动作" };
  const spec = SHH_ENTRYPOINT_REGISTRY[input.entrypoint];
  const mode = input.proofMode ?? (clean(input.materialHash) ? "preknown_material" : "fresh_capture");
  if (mode === "preknown_material") {
    const hash = clean(input.materialHash);
    if (!/^[0-9a-f]{64}$/i.test(hash)) {
      return { ok: false, reason: "事先素材模式必须给真实素材 sha256——比对对象不得虚构" };
    }
  }
  const dimension = input.coverageDimension ?? spec.coverageDimension ?? spec.dimension;
  const fingerprint = mode === "preknown_material"
    ? clean(input.materialHash).toLowerCase()
    : await sha256HexText(shhCaptureSpecCanonical({
        storeId,
        entrypoint: input.entrypoint,
        dimension,
        storeNumber: input.storeNumber,
        coverageDimension: input.coverageDimension,
      }));
  actionCounter += 1;
  const actionId = `shh-${input.now.toString(36)}-${actionCounter.toString(36)}-${Math.floor(Math.random() * 0xffff).toString(16)}`;
  return {
    ok: true,
    intent: {
      entrypoint: input.entrypoint,
      actionId,
      payloadFingerprint: fingerprint,
      analysisRef,
      ...(clean(input.storeNumber) ? { storeNumber: clean(input.storeNumber) } : {}),
      ...(input.coverageDimension ? { coverageDimension: input.coverageDimension } : {}),
      proofMode: mode,
    },
  };
}
