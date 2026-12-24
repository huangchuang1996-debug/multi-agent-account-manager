/**
 * A00-R4-1224-0754 项二:首次建单真实入口——采集请求生命周期核心。
 *
 * 纪律(页面与测试同一逻辑,不得分叉):
 * - 普通业务工单选目标/门店分店/平台/业务日/维度——全部来自实际界面输入,不得预置;
 * - 提交即待审批,审批页面可见;未批无任何执行面(无信封、无挑战、无指令);
 * - 批准=主理人真实点击驱动的正式链编排:create_work_order(真实后端)→
 *   set_work_order_approval_scope(真实绑定)→upsert_approval_grant(真实授权记录)→
 *   群内真实用户消息承载拍板信封(localPrincipalMessage 鉴权正当——主理人真实动作)。
 *   严禁手写 JSON 预置已批信封/伪造授权/自动批准/临时特批代替本路径;
 * - 批准后只派一次:loop 信封幂等+一次性挑战语义保证,宿主消费链原样复用;
 * - 拒绝/重开/重复/未知结果如实入账,不得绿饰。
 * - 机器身份与经核切换记录为部署事实:本模块仅从部署注册表读取,
 *   缺失即诚实阻塞——不得为满足校验而编造机器事实。
 */
import type { ManagerSnapshot, WorkOrder, ApprovalGrantInput } from "./types";
import { SHH_ENTRYPOINT_REGISTRY, type ShhEntrypoint } from "./prism-shh-ops-dispatch";
import { createShhActionIntent } from "./prism-shh-ops-create";
import {
  OPS_H47_ENVELOPE_MARKER,
  OPS_POSITION,
  OPS_WORKFLOW_MODE,
  buildWorkOrderContent,
  resolveOpsSeatEndpoint,
} from "./prism-ops-fivestore-host";
import { normalizeOpsMachineTransition, type OpsMachineHandoffTransition } from "./prism-ops-machine-handoff";
import { beijingBusinessDay } from "./prism-ops-fivestore";
import { MUSE_STORE_ROUTES } from "./prism-muse-interconnect";

export const SHH_COLLECT_REQUEST_SCHEMA = "shh-collect-request-v1";
export const OPS_MACHINE_TRANSITION_REGISTRY_KEY = "prism:ops-machine-transition:v1";

export type ShhCollectRequestStatus = "pending" | "approved" | "rejected";

export interface ShhCollectRequest {
  schema: typeof SHH_COLLECT_REQUEST_SCHEMA;
  id: string;
  /** 发起入口的普通业务工单——业务上下文来源 */
  workOrderId: string;
  groupId: string | null;
  entrypoint: ShhEntrypoint;
  coverageDimension?: string;
  storeId: string;
  storeName: string;
  entityName: string;
  platform: string;
  businessDay: string;
  /** 决策依附——工单可信拍板号,批准时核验仍为采纳态 */
  decisionId: string;
  status: ShhCollectRequestStatus;
  createdAtMs: number;
  updatedAtMs: number;
  createdBy: string;
  /** 批准后事实记录——信封消息号/执行工单号/授权号;拒绝记原因 */
  approveMessageId?: string;
  execWorkOrderId?: string;
  grantId?: string;
  rejectReason?: string;
  /** 0850 项2:批准编排处理中持久化——步骤/开始时刻;
   *  结果未知(发送响应丢失)时保留,重启后 reconcile-first 核对稳定请求号再决定继续或收尾 */
  processing?: { atMs: number; step: string; note?: string };
  /** 重开历史——每次状态迁移留痕 */
  history: { atMs: number; action: string; note?: string }[];
}

export interface ShhCollectRequestLedger {
  schema: "shh-collect-request-ledger-v1";
  requests: ShhCollectRequest[];
  updatedAtMs: number;
}

type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void };

const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export function shhCollectRequestLedgerKey(ownerKey: string) {
  return `prism:shh-collect-requests:${clean(ownerKey) || "default"}`;
}

export function readShhCollectRequests(storage: StorageLike, ownerKey: string): ShhCollectRequestLedger {
  const empty: ShhCollectRequestLedger = { schema: "shh-collect-request-ledger-v1", requests: [], updatedAtMs: 0 };
  try {
    const raw = storage.getItem(shhCollectRequestLedgerKey(ownerKey));
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    if (parsed?.schema !== "shh-collect-request-ledger-v1" || !Array.isArray(parsed.requests)) return empty;
    const requests = parsed.requests.filter((r: unknown): r is ShhCollectRequest =>
      !!r && typeof r === "object" &&
      (r as ShhCollectRequest).schema === SHH_COLLECT_REQUEST_SCHEMA &&
      typeof (r as ShhCollectRequest).id === "string" &&
      typeof (r as ShhCollectRequest).workOrderId === "string" &&
      ["pending", "approved", "rejected"].includes((r as ShhCollectRequest).status));
    return { schema: "shh-collect-request-ledger-v1", requests, updatedAtMs: typeof parsed.updatedAtMs === "number" ? parsed.updatedAtMs : 0 };
  } catch {
    return empty;
  }
}

export function writeShhCollectRequests(storage: StorageLike, ownerKey: string, ledger: ShhCollectRequestLedger): void {
  storage.setItem(shhCollectRequestLedgerKey(ownerKey), JSON.stringify(ledger));
}

/** 六实体十路——与 prism-ops-fivestore ROUTES 同一清单;建单入口的选择项真值源 */
const ROUTE_TABLE: readonly { storeId: string; storeName: string; entityName: string; platforms: readonly string[] }[] = [
  { storeId: "S1", storeName: "苏杭汇", entityName: "昆山首创奥特莱斯店", platforms: ["抖音来客", "美团经营宝"] },
  { storeId: "S2", storeName: "江南公社", entityName: "奥特莱斯店", platforms: ["抖音来客", "美团经营宝"] },
  { storeId: "S3", storeName: "海屿季", entityName: "昆山奥莱店", platforms: ["抖音来客", "美团经营宝"] },
  { storeId: "S4", storeName: "芝小官", entityName: "太仓华发广场店", platforms: ["抖音来客", "美团经营宝"] },
  { storeId: "S5", storeName: "PARTYKING星悦里", entityName: "工业园区星悦里", platforms: ["抖音来客"] },
  { storeId: "S6", storeName: "PARTYKING钜潮荟", entityName: "昆山钜潮荟", platforms: ["抖音来客"] },
];

/** 0850 项1b:采集执行席位路由——岗位台账(MUSE_STORE_ROUTES)唯一真值源。
 *  苏杭汇/PARTYKING星悦里/PARTYKING钜潮荟→02,江南公社→07,海屿季→08,芝小官→09;
 *  台账无路由即空——调用方必须阻塞,严禁静默回落 02(跨店串执行即越权)。 */
export function opsExecutorSeatForStore(storeName: string): "02" | "07" | "08" | "09" | null {
  const wanted = clean(storeName);
  if (!wanted) return null;
  const route = MUSE_STORE_ROUTES.find((item) => item.store === wanted);
  if (!route) return null;
  return route.seat as "02" | "07" | "08" | "09";
}

export function shhCollectRouteOptions() {
  return ROUTE_TABLE.map((route) => ({
    storeId: route.storeId,
    storeName: route.storeName,
    entityName: route.entityName,
    platforms: [...route.platforms],
  }));
}

function routeFor(storeId: string, platform: string) {
  return ROUTE_TABLE.find((route) => route.storeId === storeId && route.platforms.includes(platform));
}

function validBusinessDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

/** 提交采集请求——实际界面输入全量校验;重复提交诚实拒绝。 */
export function submitShhCollectRequest(input: {
  ledger: ShhCollectRequestLedger;
  workOrder: WorkOrder | undefined;
  entrypoint: string;
  coverageDimension?: string;
  storeId: string;
  platform: string;
  businessDay: string;
  now: number;
  actor?: string;
}): { ok: true; request: ShhCollectRequest; ledger: ShhCollectRequestLedger } | { ok: false; reason: string } {
  const order = input.workOrder;
  if (!order?.id) return { ok: false, reason: "工单不存在或已移除——采集请求必须依附真实业务工单" };
  if (!["pending", "in_progress", "paused"].includes(order.status)) {
    return { ok: false, reason: `工单状态 ${order.status} 不可发起采集——仅进行中工单可建采集请求` };
  }
  const entrypoint = clean(input.entrypoint);
  if (!(entrypoint in SHH_ENTRYPOINT_REGISTRY)) return { ok: false, reason: `采集目标 ${entrypoint || "空"} 不在注册表——不得编造入口` };
  const registry = SHH_ENTRYPOINT_REGISTRY[entrypoint as ShhEntrypoint];
  if (registry.actionKind !== "read") return { ok: false, reason: `${entrypoint} 为投放/发布类——只读范围外,采集请求不承接` };
  const coverageDimension = clean(input.coverageDimension);
  if (entrypoint === "coverage_recover" && !coverageDimension) {
    return { ok: false, reason: "缺项补采必须选择维度——缺维度不得猜测,请明确商品/短视频/直播/评价/竞品之一" };
  }
  const storeId = clean(input.storeId);
  const platform = clean(input.platform);
  const route = routeFor(storeId, platform);
  if (!route) return { ok: false, reason: `门店 ${storeId || "空"}/平台 ${platform || "空"} 不在六实体十路范围——不得编造采集对象` };
  // 0850 项1c:工单已绑定店/平台的,提交目标必须一致——S2 工单不得提交 S1 采集;
  // 未绑定的工单由界面显式选择传入(此处即显式输入),不得默认 S1 来客冒充
  const boundStore = clean(order.storeId);
  if (boundStore && boundStore !== storeId) {
    return { ok: false, reason: `工单已绑定门店 ${boundStore},与提交目标 ${storeId} 冲突——不得跨店串用工单上下文;如需变更请先更正工单绑定` };
  }
  const boundPlatform = clean(order.platform);
  if (boundPlatform && boundPlatform !== platform) {
    return { ok: false, reason: `工单已绑定平台 ${boundPlatform},与提交目标 ${platform} 冲突——不得跨平台串用工单上下文` };
  }
  const businessDay = clean(input.businessDay);
  if (!validBusinessDay(businessDay)) return { ok: false, reason: `业务日 ${businessDay || "空"} 无效——需 YYYY-MM-DD 真实日期` };
  const decisionId = clean(order.decisionId);
  if (!decisionId) {
    return { ok: false, reason: "该工单尚无可信拍板记录——采集审批必须依附已采纳拍板;请先经拍板链采纳工单决策" };
  }
  // 重复闸:同工单同目标同维度同店同平台同业务日的在途/已批请求不得重复提交
  const dup = input.ledger.requests.find((r) =>
    r.workOrderId === order.id &&
    r.entrypoint === entrypoint &&
    (r.coverageDimension ?? "") === coverageDimension &&
    r.storeId === storeId && r.platform === platform && r.businessDay === businessDay &&
    r.status !== "rejected");
  if (dup) {
    return { ok: false, reason: `已有相同采集请求 ${dup.id}(${dup.status === "pending" ? "待审批" : "已批准"})——不得重复建单;如需变更请先拒绝后重开` };
  }
  const now = input.now;
  const request: ShhCollectRequest = {
    schema: SHH_COLLECT_REQUEST_SCHEMA,
    id: `shh-req-${now}-${Math.random().toString(36).slice(2, 8)}`,
    workOrderId: order.id,
    groupId: order.groupId ?? null,
    entrypoint: entrypoint as ShhEntrypoint,
    ...(coverageDimension ? { coverageDimension } : {}),
    storeId: route.storeId,
    storeName: route.storeName,
    entityName: route.entityName,
    platform,
    businessDay,
    decisionId,
    status: "pending",
    createdAtMs: now,
    updatedAtMs: now,
    createdBy: clean(input.actor) || "local",
    history: [{ atMs: now, action: "submit", note: `${entrypoint} ${route.storeName}/${platform}/${businessDay}` }],
  };
  const ledger: ShhCollectRequestLedger = {
    schema: "shh-collect-request-ledger-v1",
    requests: [...input.ledger.requests, request],
    updatedAtMs: now,
  };
  return { ok: true, request, ledger };
}

/** 注册表审计键——登记/替换留痕(谁/何时/证据/切换号),本地可核对。 */
export const OPS_MACHINE_TRANSITION_AUDIT_KEY = "prism:ops-machine-transition:audit:v1";

/**
 * 0850 项1a:部署登记正式入口——H02 经核机器切换的受控登记写入链。
 * 纪律:
 * - 本入口登记的是「线下已完成核验」的机器切换事实——操作人须提供证据引用并实名(attestedBy);
 *   系统核验形状/时序/双机相异/泛称拒绝,不冒充核验物理切换本身;
 * - 空白/泛机(五店机/windows 等泛称)/无证据/时序倒置/同机冒充 一律拒绝,不得入库;
 * - 替换既有登记必须显式 confirmReplace 并留痕——机器事实不得静默改写;
 * - 登记写入与读取同一键同一 schema,读回校验一致才返回成功。
 */
export function registerOpsMachineTransition(
  storage: StorageLike & { setItem(key: string, value: string): void },
  input: unknown,
  opts: { now: number; attestedBy: string; confirmReplace?: boolean },
): { ok: true; value: OpsMachineHandoffTransition } | { ok: false; reason: string } {
  const attestedBy = clean(opts.attestedBy);
  if (!attestedBy) return { ok: false, reason: "登记必须实名操作人——不得匿名登记机器事实" };
  const normalized = normalizeOpsMachineTransition(input);
  if (!normalized.ok) return { ok: false, reason: `登记被拒绝:${normalized.reason}` };
  const existing = readOpsMachineTransitionRegistry(storage);
  if (existing.ok) {
    if (existing.value.transitionId === normalized.value.transitionId) {
      // 同号重复登记——幂等读回,不产生新事实
      return { ok: true, value: existing.value };
    }
    if (opts.confirmReplace !== true) {
      return { ok: false, reason: `已有经核切换登记 ${existing.value.transitionId}(证据 ${existing.value.evidenceRef})——替换须显式确认;若系误录请先核对原件证据` };
    }
  }
  storage.setItem(OPS_MACHINE_TRANSITION_REGISTRY_KEY, JSON.stringify(normalized.value));
  // 审计留痕——只追加不改写;敏感字段不入(证据引用本身即非密引用)
  let audit: { atMs: number; action: string; transitionId: string; evidenceRef: string; attestedBy: string }[] = [];
  try {
    const raw = storage.getItem(OPS_MACHINE_TRANSITION_AUDIT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) audit = parsed.filter((r) => r && typeof r === "object");
    }
  } catch { /* 审计畸形不阻断登记,重写为干净序列 */ }
  audit.push({
    atMs: Math.floor(opts.now),
    action: existing.ok ? "replace" : "register",
    transitionId: normalized.value.transitionId,
    evidenceRef: normalized.value.evidenceRef,
    attestedBy,
  });
  storage.setItem(OPS_MACHINE_TRANSITION_AUDIT_KEY, JSON.stringify(audit));
  // 读回核验——写入与读取同键同 schema,不一致即失败
  const readback = readOpsMachineTransitionRegistry(storage);
  if (!readback.ok) return { ok: false, reason: `登记写入后读回失败:${readback.reason}` };
  if (readback.value.transitionId !== normalized.value.transitionId) return { ok: false, reason: "登记读回切换号不一致——存储异常,不得视为已登记" };
  return { ok: true, value: readback.value };
}

/** 读取部署登记审计轨迹——界面核对用。 */
export function readOpsMachineTransitionAudit(storage: StorageLike): { atMs: number; action: string; transitionId: string; evidenceRef: string; attestedBy: string }[] {
  try {
    const raw = storage.getItem(OPS_MACHINE_TRANSITION_AUDIT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((r) => r && typeof r === "object" && typeof r.transitionId === "string");
  } catch {
    return [];
  }
}

/** 读取部署注册表的经核机器切换记录——部署事实唯一来源;缺失/畸形诚实阻塞。 */
export function readOpsMachineTransitionRegistry(storage: StorageLike): { ok: true; value: OpsMachineHandoffTransition } | { ok: false; reason: string } {
  const raw = storage.getItem(OPS_MACHINE_TRANSITION_REGISTRY_KEY);
  if (!raw) return { ok: false, reason: "部署未登记经核机器切换记录——采集执行机器事实缺失,不得编造;请先在部署中登记 H02 经核切换" };
  try {
    const normalized = normalizeOpsMachineTransition(JSON.parse(raw));
    if (!normalized.ok) return { ok: false, reason: `部署机器切换记录不可信:${normalized.reason}` };
    return { ok: true, value: normalized.value };
  } catch {
    return { ok: false, reason: "部署机器切换记录不是有效 JSON——部署事实畸形,不得猜测" };
  }
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * 批准采集请求——主理人真实点击驱动的正式链编排。
 * 每一步皆为真实后端命令/真实消息通道;任何一步失败即如实失败,请求保持待审批不得半批准。
 */
/**
 * 1309:拍板信封三类分类——同一真值源,缓存扫描/全史过滤/发送前自查三处共用。
 * valid   = 全维一致正式批准回执:壳正(本人/user/done/前缀)+结构完整+批准动作+
 *           原决策一致+精确请求号+范围(scope/opsProfile 店/平台)+唯一子单+子单要件齐备;
 * conflict= 壳正且认领本请求号(或不可解析),但内容核验任一不符——
 *           错误决策/拒绝动作/缺字段/越界子单/数据损坏。冲突即保留待核:严禁冒批严禁重发;
 * not-claim=不构成本请求认领:噪声(备注/引用/异号/壳不正)——不计证据不计冲突。
 */
export type OpsEnvelopeVerdict = "valid" | "conflict" | "not-claim";

export function classifyOpsEnvelopeCandidate(
  msg: { role?: unknown; sender?: unknown; content?: unknown; status?: unknown },
  req: { id: string; decisionId?: string; storeId?: string; platform?: string },
): OpsEnvelopeVerdict {
  // 壳:正式本人派单(user 无 sender)+done+前缀——壳不正即不认领(噪声,不阻重发)
  if (msg?.role !== "user" || msg?.sender) return "not-claim";
  if (msg?.status !== "done") return "not-claim";
  const content = typeof msg?.content === "string" ? msg.content : "";
  if (!content.startsWith(OPS_H47_ENVELOPE_MARKER)) return "not-claim";
  let env: unknown;
  try {
    env = JSON.parse(content.slice(OPS_H47_ENVELOPE_MARKER.length));
  } catch {
    // 壳正但不可解析——持久数据损坏/残缺,保守按冲突保留待核
    return "conflict";
  }
  const e = env as Record<string, unknown>;
  // 异号信封属其他请求——不认领(既不充当回执也不构成冲突)
  if (e?.messageId !== `pending-${req.id}`) return "not-claim";
  // 以下任一不符皆冲突——认领本请求号但内容不成立
  if (e?.schema !== "h47-envelope-v1") return "conflict";
  const loop = e?.loop as Record<string, unknown> | undefined;
  if (!loop || typeof loop !== "object") return "conflict";
  // 批准动作——拒绝/其他动作严禁误记批准
  if (loop.action !== "approve") return "conflict";
  // 原决策一致——错误决策不得充当本请求批准
  if (req.decisionId && loop.decisionId !== req.decisionId) return "conflict";
  if (typeof loop.decisionId !== "string" || !loop.decisionId) return "conflict";
  // 范围一致——loop.scope 店/平台核验(缺 scope 即缺字段)
  const scope = loop.scope as Record<string, unknown> | undefined;
  if (!scope || typeof scope !== "object") return "conflict";
  if (req.storeId && scope.storeId !== req.storeId) return "conflict";
  if (req.platform && scope.platform !== req.platform) return "conflict";
  // 子单核验——恰一子单,要件齐备,opsProfile 范围一致;越界/多子单/缺件皆冲突(不得只看第一项)
  const subtasks = loop.subtasks;
  if (!Array.isArray(subtasks) || subtasks.length !== 1) return "conflict";
  const st = subtasks[0] as Record<string, unknown>;
  if (typeof st?.subtaskId !== "string" || !st.subtaskId) return "conflict";
  if (typeof st?.workOrderId !== "string" || !st.workOrderId) return "conflict";
  const profile = st?.opsProfile as Record<string, unknown> | undefined;
  if (!profile || typeof profile !== "object") return "conflict";
  if (req.storeId && profile.storeId !== req.storeId) return "conflict";
  if (req.platform && profile.platform !== req.platform) return "conflict";
  return "valid";
}

/** 正式批准回执布尔判定——valid 即真;兼容既有调用语义 */
export function isFormalOpsEnvelopeMessage(
  msg: { role?: unknown; sender?: unknown; content?: unknown; status?: unknown },
  req: { id: string; decisionId?: string; storeId?: string; platform?: string },
): boolean {
  return classifyOpsEnvelopeCandidate(msg, req) === "valid";
}

/**
 * 1101 项1:可信回读——经 invoke 权威通道(get_manager_state)重新拉取原群消息,
 * 不信任调用方传入的缓存快照(可能旧/分页不可见/离线滞后)。
 * 返回 found=信封已在原群;absent=权威回读完整可读且无信封=明确未发送;
 * unavailable=回读通道失败/数据残缺——不可信,不得据此做任何派发决定。
 */
async function trustedEnvelopeReadback(
  invoke: Invoke,
  groupId: string,
  req: { id: string; decisionId?: string; storeId?: string; platform?: string },
): Promise<{ kind: "found"; messageId: string } | { kind: "absent" } | { kind: "conflict"; reason: string } | { kind: "unavailable"; reason: string }> {
  // 1134:全史准确查询——messages 表物理留存全史(120 窗口仅裁剪内存/快照视图),
  // find_group_messages_by_content 直查 SQLite 绕过窗口,群作用域严格;
  // 查无即明确未发送(完整可证),查询失败/形状残缺即不可信——不得据此做任何派发决定
  let rows: unknown;
  try {
    rows = await invoke<[string, number][]>("find_group_messages_by_content", { groupId, needle: `pending-${req.id}` });
  } catch (e) {
    return { kind: "unavailable", reason: `权威全史回读不可用:${e instanceof Error ? e.message : String(e)}——不得据缓存快照重发` };
  }
  if (!Array.isArray(rows) || rows.some((r) => !Array.isArray(r) || typeof r[0] !== "string" || typeof r[2] !== "string")) {
    return { kind: "unavailable", reason: "权威全史回读形状残缺——回读不可信,不得据此决定派发" };
  }
  if (rows.length === 0) return { kind: "absent" };
  // 1207+1309:粗筛候选严格判定——payload 反序列化后经统一三类判定;
  // 噪声不计;任一冲突即整体冲突(冲突优先于有效——存疑保留待核不得冒批)
  const formal: [string, number][] = [];
  let conflictCount = 0;
  for (const row of rows as [string, number, string][]) {
    try {
      const msg = JSON.parse(row[2]);
      const verdict = classifyOpsEnvelopeCandidate(msg, req);
      if (verdict === "valid") formal.push([row[0], row[1]]);
      else if (verdict === "conflict") conflictCount += 1;
    } catch {
      // 不可解析候选——持久数据损坏,保守按冲突保留待核
      conflictCount += 1;
    }
  }
  if (conflictCount > 0) {
    return { kind: "conflict", reason: `原群存在 ${conflictCount} 件认领本请求号但内容不成立的冲突证据(拒绝/异决策/缺字段/越界子单/损坏)——保留待核,严禁冒批严禁重发` };
  }
  if (formal.length === 0) return { kind: "absent" };
  // 多条命中=历史遗留重复证据——取位置最先的原始信封收尾,重复事实如实留痕由调用方记录
  return { kind: "found", messageId: formal[0][0] };
}

export async function approveShhCollectRequest(input: {
  request: ShhCollectRequest;
  ledger: ShhCollectRequestLedger;
  snapshot: ManagerSnapshot;
  invoke: Invoke;
  /** 真实用户消息发送——生产为 send_group_message 官方通道;信封文本由本函数真实构造,
   *  主理人点击即真实发出(与手发拍板同一鉴权面:本机主理人用户消息) */
  sendOwnerMessage: (args: { groupId: string; content: string }) => Promise<{ ok: boolean; messageId?: string; error?: string }>;
  machineTransition: OpsMachineHandoffTransition;
  now: number;
  grantValidHours?: number;
  /** 0850 项2:逐步持久化回调——处理中状态/结果未知态实时落账,
   *  进程崩溃或响应丢失后重启可按稳定请求号 reconcile;生产接线写存储,测试接线写隔离存储 */
  persist?: (ledger: ShhCollectRequestLedger) => void;
}): Promise<{ ok: true; messageId: string; ledger: ShhCollectRequestLedger } | { ok: false; reason: string }> {
  const req = input.request;
  if (req.status !== "pending") return { ok: false, reason: `请求 ${req.id} 状态 ${req.status} 不可批准——仅待审批可批准,不得重复批准` };
  const nowEarly = input.now;
  const snapshot = input.snapshot;
  const now = input.now;
  // 0. 0850 项2:reconcile-first——以稳定请求号(pending-${req.id})核对原群官方回读;
  // 信封已在群即收尾记账返回,不得重发/重复建单/重复授权——结果未知场景防重复派单的根闸
  {
    const group0 = (snapshot.groupChats ?? []).find((g) => g.id === req.groupId);
    const cacheVerdicts = (group0?.messages ?? []).map((m) => ({ m, v: classifyOpsEnvelopeCandidate(m, req) }));
    const cacheConflict = cacheVerdicts.find((x) => x.v === "conflict");
    if (cacheConflict) {
      return { ok: false, reason: `原群缓存快照存在认领本请求号但内容不成立的冲突证据(${cacheConflict.m.id})——保留待核,严禁冒批严禁重发;请人工核对` };
    }
    const existingEnvelope = cacheVerdicts.filter((x) => x.v === "valid").map((x) => x.m);
    const existingMsg = existingEnvelope[existingEnvelope.length - 1];
    if (existingMsg) {
      const execOrder0 = (snapshot.workOrders ?? []).find((o) => o.rootMsgId === `shh-req-${req.id}`);
      const grant0 = (snapshot.approvalGrants ?? []).find((g) => g.id === `grant-${req.id}`);
      const settled: ShhCollectRequest = {
        ...req,
        status: "approved",
        processing: undefined,
        updatedAtMs: now,
        approveMessageId: existingMsg.id,
        ...(execOrder0 ? { execWorkOrderId: execOrder0.id } : {}),
        ...(grant0 ? { grantId: grant0.id } : {}),
        history: [...req.history, { atMs: now, action: "approve", note: `reconcile 收尾:信封 ${existingMsg.id} 已在原群——不重发不重复授权` }],
      };
      const settledLedger: ShhCollectRequestLedger = {
        schema: "shh-collect-request-ledger-v1",
        requests: input.ledger.requests.map((r) => (r.id === req.id ? settled : r)),
        updatedAtMs: now,
      };
      input.persist?.(settledLedger);
      return { ok: true, messageId: existingMsg.id, ledger: settledLedger };
    }
  }
  // 0850 项2:快速重复闸——处理中记录新鲜(60s 内)即拒绝重复批准;
  // 超时或进程重开后记录自然陈旧,reconcile 路径接管
  // send-result-unknown 是「已完结但结果未知」态——首次尝试已返回,无任何在途;
  // 重试必须可达 reconcile/续跑,不得被快速闸误伤;其余步骤为真在途标记,新鲜即拒
  if (req.processing && req.processing.step !== "send-result-unknown" && nowEarly - req.processing.atMs < 60000) {
    return { ok: false, reason: `请求 ${req.id} 正在批准处理中(步骤 ${req.processing.step})——不得重复批准;若长时间未完成请稍后重试,系统将先核对既有工单/授权/群回读再决定继续` };
  }
  // 1101 项1:原子在途标记——并行点击互斥的根闸。
  // 本写入与上方闸检查在同一同步执行片内(JS run-to-completion):并行点击的第二处理器
  // 作为独立事件任务启动重读存储时,在途标记已在——新鲜即拒,绝无双发缝隙。
  // 关键纪律:本写入必须先于函数内一切 await,否则让出间隙并行点击可穿闸。
  {
    const inflight: ShhCollectRequestLedger = {
      schema: "shh-collect-request-ledger-v1",
      requests: input.ledger.requests.map((r) => (r.id === req.id ? { ...r, processing: { atMs: nowEarly, step: "accepting" }, updatedAtMs: nowEarly } : r)),
      updatedAtMs: nowEarly,
    };
    input.persist?.(inflight);
  }
  // 0.5 可信回读——在途标记落账后方才 await(并行互斥不变量守恒):
  //   found→收尾一次;conflict→恢复原始处理态保留待核;unavailable→processing 在案阻塞/首次放行;
  //   absent→明确未发送放行全链。早退一律恢复 req.processing 原值,不留伪在途。
  {
    const restoreProcessing = () => {
      const restored: ShhCollectRequestLedger = {
        schema: "shh-collect-request-ledger-v1",
        requests: input.ledger.requests.map((r) => (r.id === req.id ? { ...r, processing: req.processing, updatedAtMs: nowEarly } : r)),
        updatedAtMs: nowEarly,
      };
      input.persist?.(restored);
    };
    const readback = await trustedEnvelopeReadback(input.invoke, req.groupId ?? "", req);
    if (readback.kind === "found") {
      // 记账依据传入快照——工单/授权不受消息窗口裁剪影响,快照缺失时容错不记而非阻塞
      const execOrder0 = (snapshot.workOrders ?? []).find((o) => o.rootMsgId === `shh-req-${req.id}`);
      const grant0 = (snapshot.approvalGrants ?? []).find((g) => g.id === `grant-${req.id}`);
      const settled: ShhCollectRequest = {
        ...req,
        status: "approved",
        processing: undefined,
        updatedAtMs: now,
        approveMessageId: readback.messageId,
        ...(execOrder0 ? { execWorkOrderId: execOrder0.id } : {}),
        ...(grant0 ? { grantId: grant0.id } : {}),
        history: [...req.history, { atMs: now, action: "approve", note: `全史回读收尾:信封 ${readback.messageId} 经准确查询核实在原群——窗口裁剪/快照滞后未误重发` }],
      };
      const settledLedger: ShhCollectRequestLedger = {
        schema: "shh-collect-request-ledger-v1",
        requests: input.ledger.requests.map((r) => (r.id === req.id ? settled : r)),
        updatedAtMs: now,
      };
      input.persist?.(settledLedger);
      return { ok: true, messageId: readback.messageId, ledger: settledLedger };
    }
    if (readback.kind === "conflict") {
      // 冲突证据在群——无论首次或重试,严禁冒批严禁触发下发编排;保留待核
      restoreProcessing();
      return { ok: false, reason: `${readback.reason}——请求保持待审批;请人工核对原群证据后处理` };
    }
    if (readback.kind === "unavailable" && req.processing) {
      // 1101:结果未知重试——回读不可信严禁放行,防重复根闸;
      // 1309:首次批准(无在途)不阻塞正常审批(可用性),编排层发送前自查兜底
      restoreProcessing();
      return { ok: false, reason: `${readback.reason}——请求保持待审批且结果未知;未确认不重发,请恢复后重试` };
    }
    // absent=明确未发送(或首次回读不可用)——放行全链(下方编排)
  }
  const persistLedger = (mutate: (r: ShhCollectRequest) => ShhCollectRequest): ShhCollectRequestLedger => {
    const next: ShhCollectRequestLedger = {
      schema: "shh-collect-request-ledger-v1",
      requests: input.ledger.requests.map((r) => (r.id === req.id ? mutate(r) : r)),
      updatedAtMs: nowEarly,
    };
    input.persist?.(next);
    return next;
  };
  // 1. 决策依附核验——拍板记录必须仍存在且为采纳态(与宿主绑定链同一纪律)
  const decision = (snapshot.decisions ?? []).find((item) => item.id === req.decisionId);
  if (!decision) return { ok: false, reason: `可信拍板记录 ${req.decisionId} 不存在——不得把采集请求当作拍板事实` };
  if (!decision.history?.length || decision.history[decision.history.length - 1]?.result !== "adopt") {
    return { ok: false, reason: "可信拍板记录当前不是已采纳状态——不得进入经营执行" };
  }
  const ruleVersion = String(decision.history.length);
  const group = (snapshot.groupChats ?? []).find((item) => item.id === req.groupId);
  if (!group) return { ok: false, reason: "原派单群不存在——拍板信封无处投递,不得跨群伪造语境" };
  if (decision.groupId !== group.id) return { ok: false, reason: "可信拍板记录不属于该工单原群——禁止跨项目绑定经营执行" };
  // 1.5 0850 项1c:审批当刻回读原工单——状态/决策/目标任一漂移即不得派发;
  // 已完成/已撤销工单不得再生产执行面,目标冲突不得冒充同一上下文
  const bizOrder = (snapshot.workOrders ?? []).find((o) => o.id === req.workOrderId);
  if (!bizOrder) return { ok: false, reason: `原业务工单 ${req.workOrderId} 已不存在——不得为消失工单派采集` };
  if (!["pending", "in_progress", "paused"].includes(bizOrder.status)) {
    return { ok: false, reason: `原业务工单状态 ${bizOrder.status} 不可派发——已完成/已撤销工单不得再生产执行面;如需新采集请另起工单` };
  }
  if (clean(bizOrder.decisionId) !== req.decisionId) {
    return { ok: false, reason: "原业务工单拍板绑定已变化——审批所依附的决策版本不再可信,已阻塞" };
  }
  const boundStoreNow = clean(bizOrder.storeId);
  if (boundStoreNow && boundStoreNow !== req.storeId) {
    return { ok: false, reason: `原业务工单门店绑定已变为 ${boundStoreNow},与请求目标 ${req.storeId} 冲突——目标漂移不得派发` };
  }
  const boundPlatformNow = clean(bizOrder.platform);
  if (boundPlatformNow && boundPlatformNow !== req.platform) {
    return { ok: false, reason: `原业务工单平台绑定已变为 ${boundPlatformNow},与请求目标 ${req.platform} 冲突——目标漂移不得派发` };
  }
  // 2. 执行席端点核验——0850 项1b:席位按岗位台账路由(苏杭汇/PARTYKING→02,江南公社→07,海屿季→08,芝小官→09);
  // 台账无路由或端点不可核验即阻塞,严禁静默转 02——跨店串执行即越权
  const routedSeat = opsExecutorSeatForStore(req.storeName);
  if (!routedSeat) return { ok: false, reason: `门店 ${req.storeName} 在岗位台账无执行席位路由——不得猜测席位,请核对台账登记` };
  const seat = routedSeat;
  const resolved = resolveOpsSeatEndpoint(snapshot, seat);
  if (!resolved.endpoint) return { ok: false, reason: resolved.error ?? "执行席端点不可核验——不得签发采集" };
  const endpoint = resolved.endpoint;
  if (!group.members.some((member) => member && member.providerId === endpoint.account.providerId && member.uuid === endpoint.account.uuid)) {
    return { ok: false, reason: "指定席位账号不在原派单群成员中——不得在席端缺席的群里派采集" };
  }
  // 3. opsProfile 真实构造——店/平台/业务日来自请求输入;机器事实来自部署经核切换记录
  if (!input.machineTransition || typeof input.machineTransition !== "object") {
    return { ok: false, reason: "经核机器切换记录缺失——采集执行机器事实不明,不得编造;请核对部署登记" };
  }
  const transitionCheck = normalizeOpsMachineTransition(input.machineTransition);
  if (!transitionCheck.ok) return { ok: false, reason: `经核机器切换记录不可信:${transitionCheck.reason}` };
  const transition = transitionCheck.value;
  const side = now < transition.effectiveAtMs ? transition.legacy : transition.next;
  const entrypoint = req.entrypoint;
  const registry = SHH_ENTRYPOINT_REGISTRY[entrypoint];
  const profile = {
    schema: "ops-fivestore-profile-v2" as const,
    storeId: req.storeId,
    storeName: req.storeName,
    entityName: req.entityName,
    platform: req.platform,
    businessDay: req.businessDay,
    deviceId: side.machineId,
    deviceAlias: side.label,
    machineTransition: transition,
    sourceVersion: `${req.platform === "抖音来客" ? "laike" : "jingyingbao"}-${req.businessDay}-r1`,
  };
  // 4. 意图真实构造——创建入口算载荷摘要,绝不审批前预算未来字节哈希
  const created = await createShhActionIntent({
    storeId: req.storeId,
    entrypoint,
    analysisRef: `wo:${req.workOrderId}`,
    now,
    ...(req.coverageDimension ? { coverageDimension: req.coverageDimension } : {}),
  });
  if (!created.ok) return { ok: false, reason: `创建入口拒绝:${created.reason}` };
  const intent = created.intent;
  const subtaskId = `ST-COLLECT-${req.id.replace(/^shh-req-/, "").slice(0, 12)}`;
  const content = buildWorkOrderContent({
    decisionId: req.decisionId,
    subtaskId,
    seat,
    action: `采集${registry.dimension}经营原件`,
    tool: "desktop_ui_tree",
    profile,
  });
  // 5. 执行工单——真实后端命令;后端对相同内容在途工单幂等复用,不得重复建单
  persistLedger((r) => ({ ...r, processing: { atMs: now, step: "exec-order-creating" }, updatedAtMs: now }));
  let execSnapshot = snapshot;
  const createdSnap = await input.invoke<ManagerSnapshot>("create_work_order", {
    title: `五店机经营 ${profile.storeName} ${profile.platform} ${profile.businessDay}`,
    content,
    sourceKind: "group",
    groupId: group.id,
    account: endpoint.account,
    workflowMode: OPS_WORKFLOW_MODE,
    rootMsgId: `shh-req-${req.id}`,
    position: OPS_POSITION,
  });
  if (createdSnap && Array.isArray(createdSnap.workOrders)) execSnapshot = createdSnap;
  const execOrder = (execSnapshot.workOrders ?? []).find((o) =>
    o.sourceKind === "group" && o.groupId === group.id && o.content === content &&
    ["pending", "in_progress", "paused"].includes(o.status));
  if (!execOrder) return { ok: false, reason: "执行工单创建后未读回——已阻塞,不得重复建单" };
  // 6. 审批范围绑定——真实后端命令
  const boundSnap = await input.invoke<ManagerSnapshot>("set_work_order_approval_scope", {
    workOrderId: execOrder.id,
    decisionId: req.decisionId,
    ruleVersion,
    storeId: profile.storeId,
    platform: profile.platform,
  });
  if (boundSnap && Array.isArray(boundSnap.workOrders)) execSnapshot = boundSnap;
  // 7. 范围授权——主理人批准的真实授权记录(审批页既有正式机制,可撤销可审计)
  const grantId = `grant-${req.id}`;
  const validHours = Math.min(24, Math.max(1, Math.floor(input.grantValidHours ?? 4)));
  const grantInput: ApprovalGrantInput = {
    id: grantId,
    decisionId: req.decisionId,
    ruleVersion,
    workOrderId: execOrder.id,
    subtaskId,
    groupId: group.id,
    seatId: OPS_POSITION,
    account: endpoint.account,
    accountAlias: endpoint.alias,
    storeId: profile.storeId,
    platform: profile.platform,
    tools: ["desktop_ui_tree"],
    resources: [...new Set(["current-store-local-original", registry.resource])],
    actions: ["read"],
    publishAllowed: false,
    externalSendAllowed: false,
    validFromMs: now,
    expiresAtMs: now + validHours * 3600000,
    maxActions: 2,
  };
  await input.invoke<ManagerSnapshot>("upsert_approval_grant", { input: grantInput });
  persistLedger((r) => ({ ...r, processing: { atMs: now, step: "grant-created" }, updatedAtMs: now }));
  // 8. 拍板信封——真实构造并作为本机主理人真实用户消息发出
  const envelope = {
    schema: "h47-envelope-v1",
    messageId: `pending-${req.id}`,
    chatType: "group",
    chatId: group.id,
    threadId: null,
    seats: [seat],
    contextKey: `ctx-${group.id}`,
    createTime: now,
    nonSensitive: true,
    text: `拍板:${registry.dimension}采集 ${req.storeName}/${req.platform}/${req.businessDay}`,
    loop: {
      action: "approve",
      decisionId: req.decisionId,
      version: "v1",
      title: `${registry.dimension}采集 ${req.storeName}${req.entityName} ${req.platform} ${req.businessDay}`,
      approvedBy: "owner",
      commanderTerm: 1,
      scope: {
        analysisOnly: true,
        publish: false,
        readWrite: "read",
        storeId: req.storeId,
        store: req.storeName,
        entity: req.entityName,
        platform: req.platform,
        validUntilMs: now + validHours * 3600000,
        maxActions: 2,
        ruleVersion,
        workOrderId: execOrder.id,
      },
      subtasks: [{
        subtaskId,
        seat,
        action: `采集${registry.dimension}经营原件`,
        tool: "desktop_ui_tree",
        resource: "current-store-local-original",
        deliverable: "脱敏经营指标与原件哈希",
        workOrderId: execOrder.id,
        opsProfile: profile,
        shhAction: {
          entrypoint,
          actionId: intent.actionId,
          payloadFingerprint: intent.payloadFingerprint,
          analysisRef: intent.analysisRef,
          proofMode: intent.proofMode,
          ...(req.coverageDimension ? { coverageDimension: req.coverageDimension } : {}),
        },
      }],
    },
  };
  const content2 = `${OPS_H47_ENVELOPE_MARKER}${JSON.stringify(envelope)}`;
  persistLedger((r) => ({ ...r, processing: { atMs: now, step: "envelope-sending" }, updatedAtMs: now }));
  // 1101 项1:发送端去重最后防线——写入前经权威通道自查稳定请求号;
  // 信封已在(任何上层时序缝隙)即跳过发送直接收尾,物理上杜绝双信封
  {
    const precheck = await trustedEnvelopeReadback(input.invoke, group.id, req);
    if (precheck.kind === "found") {
      const settled: ShhCollectRequest = {
        ...req,
        status: "approved",
        processing: undefined,
        updatedAtMs: now,
        approveMessageId: precheck.messageId,
        execWorkOrderId: execOrder.id,
        grantId,
        history: [...req.history, { atMs: now, action: "approve", note: `发送端去重收尾:信封 ${precheck.messageId} 已在原群——跳过重复发送` }],
      };
      const settledLedger: ShhCollectRequestLedger = {
        schema: "shh-collect-request-ledger-v1",
        requests: input.ledger.requests.map((r) => (r.id === req.id ? settled : r)),
        updatedAtMs: now,
      };
      input.persist?.(settledLedger);
      return { ok: true, messageId: precheck.messageId, ledger: settledLedger };
    }
    // 1309:发送前自查冲突/不可用严禁穿透——回读不可信或冲突证据在群时,
    // 发送即制造重复/冒认风险;保持待核如实返回,未确认不发
    if (precheck.kind === "conflict") {
      return { ok: false, reason: `${precheck.reason}——发送前自查拦截,请求保持待审批;请人工核对` };
    }
    if (precheck.kind === "unavailable") {
      return { ok: false, reason: `${precheck.reason}——发送前自查回读不可信,未确认不发送;请恢复后重试` };
    }
  }
  // 1101 项1:发送抛错视同结果未知——写入与否不可知,落账待核不得穿透
  let sent: { ok: boolean; messageId?: string; error?: string };
  try {
    sent = await input.sendOwnerMessage({ groupId: group.id, content: content2 });
  } catch (e) {
    const errText = e instanceof Error ? e.message : String(e);
    persistLedger((r) => ({
      ...r,
      processing: { atMs: now, step: "send-result-unknown", note: `发送异常:${errText}——重启须先核对原群回读` },
      updatedAtMs: now,
      history: [...r.history, { atMs: now, action: "send-unknown", note: `发送异常:${errText}——待 reconcile` }],
    }));
    return { ok: false, reason: `拍板消息发送异常:${errText}——结果未知已落账;重试将先核对原群回读,未确认不重发` };
  }
  if (!sent.ok || !sent.messageId) {
    // 0850 项2:结果未知持久化——本地记录可能已到而响应丢失;
    // 落账后重启/重试先 reconcile 稳定请求号核对原群回读,未确认不重发
    persistLedger((r) => ({
      ...r,
      processing: { atMs: now, step: "send-result-unknown", note: `发送未确认${sent.error ? `:${sent.error}` : ""}——重启须先核对原群回读` },
      updatedAtMs: now,
      history: [...r.history, { atMs: now, action: "send-unknown", note: `发送响应丢失:${sent.error ?? "未读回"}——待 reconcile` }],
    }));
    return { ok: false, reason: `拍板消息发送未确认${sent.error ? `:${sent.error}` : ""}——请求保持待审批且结果未知已落账;重试将先核对原群回读,未确认不重发` };
  }
  // 9. 入账——批准事实留痕
  const updated: ShhCollectRequest = {
    ...req,
    status: "approved",
    processing: undefined,
    updatedAtMs: now,
    approveMessageId: sent.messageId,
    execWorkOrderId: execOrder.id,
    grantId,
    history: [...req.history, { atMs: now, action: "approve", note: `信封 ${sent.messageId} · 工单 ${execOrder.id} · 授权 ${grantId}` }],
  };
  const ledger: ShhCollectRequestLedger = {
    schema: "shh-collect-request-ledger-v1",
    requests: input.ledger.requests.map((r) => (r.id === req.id ? updated : r)),
    updatedAtMs: now,
  };
  // 1101 项1:终态成功同步落账——批准事实是持久层真相,不得只在内存返回;
  // 进程在此后任何时刻崩溃,重启读到的都是已批准而非未知在途
  input.persist?.(ledger);
  return { ok: true, messageId: sent.messageId, ledger };
}

/** 拒绝采集请求——主理人明确拒绝,留痕原因;已批准不得拒绝(执行链已启动,应走撤销授权)。 */
export function rejectShhCollectRequest(input: {
  request: ShhCollectRequest;
  ledger: ShhCollectRequestLedger;
  reason: string;
  now: number;
}): { ok: true; ledger: ShhCollectRequestLedger } | { ok: false; reason: string } {
  const req = input.request;
  if (req.status !== "pending") return { ok: false, reason: `请求 ${req.id} 状态 ${req.status} 不可拒绝` };
  const reason = clean(input.reason);
  if (!reason) return { ok: false, reason: "拒绝必须填写原因——不得无据驳回" };
  const updated: ShhCollectRequest = {
    ...req,
    status: "rejected",
    rejectReason: reason,
    updatedAtMs: input.now,
    history: [...req.history, { atMs: input.now, action: "reject", note: reason }],
  };
  return {
    ok: true,
    ledger: {
      schema: "shh-collect-request-ledger-v1",
      requests: input.ledger.requests.map((r) => (r.id === req.id ? updated : r)),
      updatedAtMs: input.now,
    },
  };
}

/** 重开——已拒绝请求回到待审批(新一轮审批);已批准不得重开。 */
export function reopenShhCollectRequest(input: {
  request: ShhCollectRequest;
  ledger: ShhCollectRequestLedger;
  now: number;
}): { ok: true; ledger: ShhCollectRequestLedger } | { ok: false; reason: string } {
  const req = input.request;
  if (req.status !== "rejected") return { ok: false, reason: `请求 ${req.id} 状态 ${req.status} 不可重开——仅已拒绝可重开` };
  const updated: ShhCollectRequest = {
    ...req,
    status: "pending",
    updatedAtMs: input.now,
    rejectReason: undefined,
    history: [...req.history, { atMs: input.now, action: "reopen", note: "重开待审批" }],
  };
  return {
    ok: true,
    ledger: {
      schema: "shh-collect-request-ledger-v1",
      requests: input.ledger.requests.map((r) => (r.id === req.id ? updated : r)),
      updatedAtMs: input.now,
    },
  };
}

/** 业务日缺省——当前北京时间自然日(界面缺省值,用户可改) */
export function shhCollectDefaultBusinessDay(now: number) {
  return beijingBusinessDay(now);
}
