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
}): Promise<{ ok: true; messageId: string; ledger: ShhCollectRequestLedger } | { ok: false; reason: string }> {
  const req = input.request;
  if (req.status !== "pending") return { ok: false, reason: `请求 ${req.id} 状态 ${req.status} 不可批准——仅待审批可批准,不得重复批准` };
  const snapshot = input.snapshot;
  const now = input.now;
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
  // 2. 执行席端点核验——真实席位目录解析,不可核验即阻塞
  const seat = "02";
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
  const sent = await input.sendOwnerMessage({ groupId: group.id, content: content2 });
  if (!sent.ok || !sent.messageId) {
    return { ok: false, reason: `拍板消息发送未确认${sent.error ? `:${sent.error}` : ""}——请求保持待审批,不得冒充已批准` };
  }
  // 9. 入账——批准事实留痕
  const updated: ShhCollectRequest = {
    ...req,
    status: "approved",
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
