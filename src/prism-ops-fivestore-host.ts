// R76-1548-F02 五店机经营闭环生产宿主绑定。
// 本模块只接既有宿主能力：create_work_order / set_work_order_approval_scope /
// send_group_message 与 receiveBusinessFormalBatch。它不创建授权、不扩大授权、
// 不执行桌面动作、不把群消息文本当作审批事实；无可信工单或窄授权时一律待人审。

import {
  createH48ExecutionLoop,
  type H47Envelope,
  type H48ApprovalContract,
  type H48ApprovalRequest,
  type H48ApprovalVerdict,
  type H48LoopPayload,
  type H48SeatTransport,
} from "./prism-h48-loop";
import { normalizeOpsFiveStoreProfile, opsFiveStoreLogicalKey, opsFiveStoreSharedLoginGroup, validateOpsFiveStoreExecutionSpec, validateOpsFiveStoreWorkOrder, OPS_FIVESTORE_REQUIRED_METRICS, OPS_FIVESTORE_COVERAGE_METRICS, type OpsFiveStoreExecutionSpec, type OpsFiveStoreExecutionSpecStore, type OpsFiveStoreProfile } from "./prism-ops-fivestore";
import {
  canonicalOpsMachineId,
  opsMachineEndpointForSide,
  opsMachineEndpointMatches,
  opsMachineSideById,
  opsMachineSideForTime,
  validateOpsMachineExecutionTiming,
} from "./prism-ops-machine-handoff";
import { createOpsFiveStoreBusinessSink } from "./prism-ops-fivestore-business";
import { SHH_ENTRYPOINT_REGISTRY, type ShhEntrypoint } from "./prism-shh-ops-dispatch";
import { consumeShhActionIntents, resumePendingShhDispatch, type ShhDispatchTrace } from "./prism-shh-ops-host-consume";
import { deriveShhCoverageCollected, readShhTraceLedgerFromStorage } from "./prism-shh-trace-ledger";
import type {
  AccountKey,
  ApprovalGrant,
  GroupChatMessage,
  GroupChatRecord,
  ManagerSnapshot,
  WorkOrder,
} from "./types";

export const OPS_H47_ENVELOPE_MARKER = "PRISM-H47-ENVELOPE ";
export const OPS_FIVESTORE_DISPATCH_MARKER = "PRISM-F02-OPS-DISPATCH";
export const OPS_FIVESTORE_WORKORDER_MARKER = "PRISM-F02-OPS-WO ";
export const OPS_POSITION = "ops-executor";
export const OPS_WORKFLOW_MODE = "ops-fivestore-h48";
const ACTIVE_ORDER_STATUSES = new Set(["pending", "in_progress", "paused"]);
const MAX_MARKER_CHARS = 40000;

type HostInvoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type SnapshotGetter = () => ManagerSnapshot | null | undefined;
type ChallengeFactory = (input: {decisionId: string; subtaskId: string; attempt: number; atMs: number}) => string;

type EpochCarriers = {
  workEpoch?: string;
  work_epoch?: string;
};

export interface OpsSeatEndpoint {
  account: AccountKey;
  alias: string;
  hostDeviceId: string;
  hostDeviceName: string;
  available: boolean;
  hostOnline: boolean;
  source: "local" | "remote";
}

export interface OpsFiveStoreHostOptions {
  invoke: HostInvoke;
  getSnapshot: SnapshotGetter;
  now?: () => number;
  opsChallenge?: ChallengeFactory;
  opsExecutionStore?: OpsFiveStoreExecutionSpecStore;
  /** 宿主属主键——在途持久化 scope 授权隔离(A00-R4-1224-0238) */
  ownerKey?: string;
}

export interface OpsFiveStoreHostIngestResult {
  scanned: number;
  accepted: number;
  deduped: number;
  rejected: number;
  needsHuman: number;
  needsClarification: number;
  conflict: number;
  errors: string[];
  results: {messageId: string; status: string; reason?: string}[];
  /** A00-R4-1224 苏杭汇动作派发调用轨迹——含拒绝与阻塞,不得静默。 */
  shhDispatches?: ShhDispatchTrace[];
}

const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const sameAccount = (a?: AccountKey | null, b?: AccountKey | null) =>
  !!a && !!b && a.providerId === b.providerId && a.uuid.toLowerCase() === b.uuid.toLowerCase();
const accountKey = (account: AccountKey) => `${account.providerId}:${account.uuid.toLowerCase()}`;
const activeOrder = (order: WorkOrder) => ACTIVE_ORDER_STATUSES.has(order.status);
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function seatAliasPattern(seat: string) {
  return new RegExp(`^${seat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*·`);
}

function endpointDeviceMatches(endpoint: OpsSeatEndpoint, profile: OpsFiveStoreProfile) {
  const side = opsMachineSideById(profile.machineTransition, profile.deviceId);
  if (!side) return false;
  return opsMachineEndpointMatches(
    opsMachineEndpointForSide(profile.machineTransition, side),
    endpoint.hostDeviceId,
    endpoint.hostDeviceName,
  );
}

function endpointDirectMachineMatches(endpoint: OpsSeatEndpoint, machineId: unknown) {
  const expected = canonicalOpsMachineId(machineId);
  if (!expected) return false;
  return canonicalOpsMachineId(endpoint.hostDeviceId) === expected || canonicalOpsMachineId(endpoint.hostDeviceName) === expected;
}

/** 按显式编号别名解析席位端点。无编号同名账号不认；同席多端点/多账号一律歧义阻断。 */
export function resolveOpsSeatEndpoint(snapshot: ManagerSnapshot, seat: string, options: {allowUnavailable?: boolean} = {}): {endpoint?: OpsSeatEndpoint; error?: string} {
  const cleanSeat = clean(seat);
  if (!/^(0[23789]|03)$/.test(cleanSeat)) return {error: `席位 ${cleanSeat || "空"} 不在宿主可绑定范围`};
  const pattern = seatAliasPattern(cleanSeat);
  const endpoints: OpsSeatEndpoint[] = [];
  for (const account of snapshot.accounts ?? []) {
    if (account.providerId !== "muse" || !pattern.test(account.alias.trim())) continue;
    if (account.authState === "logged_out") continue;
    endpoints.push({
      account: {providerId: account.providerId, uuid: account.uuid},
      alias: account.alias.trim(),
      hostDeviceId: clean(snapshot.localDeviceId),
      hostDeviceName: clean(snapshot.localDeviceName) || clean(snapshot.localDeviceId),
      available: true,
      hostOnline: true,
      source: "local",
    });
  }
  for (const entry of snapshot.teamSeatDirectory ?? []) {
    if (entry.account.providerId !== "muse" || !pattern.test(clean(entry.alias))) continue;
    endpoints.push({
      account: entry.account,
      alias: clean(entry.alias),
      hostDeviceId: clean(entry.hostDeviceId),
      hostDeviceName: clean(entry.hostDeviceName) || clean(entry.hostDeviceId),
      available: entry.available === true,
      hostOnline: entry.hostOnline === true,
      source: "remote",
    });
  }
  const unique = new Map<string, OpsSeatEndpoint>();
  for (const endpoint of endpoints) {
    unique.set(`${accountKey(endpoint.account)}@${endpoint.hostDeviceId}`, endpoint);
  }
  const list = [...unique.values()];
  if (!list.length) return {error: `${cleanSeat} 席无显式编号账号端点`};
  const distinctAccounts = new Set(list.map((endpoint) => accountKey(endpoint.account)));
  if (list.length !== 1 || distinctAccounts.size !== 1) return {error: `${cleanSeat} 席端点重复或账号歧义，须人工澄清`};
  const endpoint = list[0];
  if (!options.allowUnavailable && (!endpoint.available || !endpoint.hostOnline)) return {error: `${cleanSeat} 席端点离线或不可用`};
  return {endpoint};
}

function requireOpsDevice(endpoint: OpsSeatEndpoint, profile: OpsFiveStoreProfile) {
  if (!endpointDeviceMatches(endpoint, profile)) {
    return `执行端点 ${endpoint.hostDeviceName || endpoint.hostDeviceId || "未知设备"} 与授权设备 ${profile.deviceAlias || profile.deviceId} 不符`;
  }
  return "";
}

function orderEpoch(order: WorkOrder) {
  const carrier = order as WorkOrder & EpochCarriers;
  return clean(carrier.workEpoch) || clean(carrier.work_epoch) || clean(order.rootMsgId);
}

function grantEpoch(grant: ApprovalGrant) {
  const carrier = grant as ApprovalGrant & EpochCarriers;
  return clean(carrier.workEpoch) || clean(carrier.work_epoch);
}

interface BoundOrderInput {
  workOrderId?: string;
  groupId?: string;
  decisionId: string;
  ruleVersion: string;
  storeId: string;
  platform: string;
  account: AccountKey;
}

function validateBoundWorkOrder(snapshot: ManagerSnapshot, input: BoundOrderInput): {order?: WorkOrder; error?: string} {
  const id = clean(input.workOrderId);
  if (!id) return {error: "缺可信工单号，宿主不得用任务键冒充工单"};
  const order = (snapshot.workOrders ?? []).find((item) => item.id === id);
  if (!order) return {error: `可信工单 ${id} 不存在或已清理`};
  if (!activeOrder(order)) return {error: `可信工单 ${id} 不在在途状态`};
  if (order.sourceKind !== "group") return {error: "经营执行工单必须属于原群，旁聊工单不得替代"};
  if (clean(order.groupId) !== clean(input.groupId)) return {error: "可信工单项目与原派单群不一致"};
  if (!order.account || !sameAccount(order.account, input.account)) return {error: "可信工单执行账号与指定席位不符"};
  if (clean(order.position) !== OPS_POSITION) return {error: `可信工单岗位必须是 ${OPS_POSITION}`};
  if (!clean(order.rootMsgId)) return {error: "可信工单缺原群根消息绑定"};
  if (clean(order.decisionId) !== input.decisionId) return {error: "可信工单拍板号不一致"};
  if (clean(order.ruleVersion) !== input.ruleVersion) return {error: "可信工单规则版本不一致"};
  if (clean(order.storeId) !== input.storeId) return {error: "可信工单店号不一致"};
  if (clean(order.platform) !== input.platform) return {error: "可信工单平台不一致"};
  return {order};
}

function normScopeToken(raw: string) {
  return raw.trim().toLowerCase().replace(/[\s\-/:]+/g, "_").replace(/^_+|_+$/g, "");
}

function scopeListAllows(list: string[] | undefined, value: string | undefined) {
  const entries = Array.isArray(list) ? list : [];
  if (entries.some((entry) => entry.trim() === "*")) return true;
  const wanted = normScopeToken(clean(value));
  if (!wanted) return false;
  return entries.some((entry) => {
    const scope = normScopeToken(entry);
    if (!scope) return false;
    if (scope.endsWith("*")) return wanted.startsWith(scope.slice(0, -1));
    return scope === wanted;
  });
}

function approvalActionAllows(actions: string[] | undefined, action: string) {
  const wanted = normScopeToken(action);
  return (actions ?? []).some((entry) => entry.trim() === "*" || normScopeToken(entry) === wanted);
}

function grantMismatches(
  grant: ApprovalGrant,
  req: H48ApprovalRequest,
  order: WorkOrder,
  endpoint: OpsSeatEndpoint,
  nowMs: number,
) {
  const missing: string[] = [];
  const spec = req.opsExecution;
  if (grant.status === "revoked") missing.push("授权已撤销");
  if (grant.status === "completed") missing.push("授权已结束");
  if (grant.decisionId !== req.decisionId) missing.push("决策号");
  if (grant.ruleVersion !== clean(req.ruleVersion ?? req.version)) missing.push("规则版本");
  if (grant.workOrderId !== order.id) missing.push("可信工单");
  if (grantEpoch(grant) !== orderEpoch(order)) missing.push("工作代次");
  if (grant.subtaskId && grant.subtaskId !== req.subtaskId) missing.push("子任务");
  if ((grant.groupId ?? null) !== (order.groupId ?? null)) missing.push("项目");
  if (grant.seatId !== clean(order.position)) missing.push("执行席");
  if (!sameAccount(grant.account, endpoint.account)) missing.push("账号");
  if (!grant.storeId || grant.storeId !== clean(req.storeId)) missing.push("门店");
  if (!grant.platform || grant.platform !== clean(req.platform)) missing.push("平台");
  if (nowMs < grant.validFromMs || nowMs >= grant.expiresAtMs || (spec && spec.expiresAtMs > grant.expiresAtMs)) missing.push("时间窗");
  if (!grant.maxActions || grant.usedActions >= grant.maxActions) missing.push("次数");
  if (!scopeListAllows(grant.tools, req.tool)) missing.push("工具");
  if (!scopeListAllows(grant.resources, req.resource)) missing.push("资源");
  const action = req.actionKind === "read" || !req.actionKind ? "read" : req.actionKind;
  if (!approvalActionAllows(grant.actions, action)) missing.push("业务动作");
  if (grant.publishAllowed) missing.push("发布");
  if (grant.externalSendAllowed && action === "read") missing.push("对外发送");
  return [...new Set(missing)].sort();
}

type OpsConcurrencyTaskView = {
  decisionId: string;
  subtaskId: string;
  status: string;
  opsProfile?: OpsFiveStoreProfile;
  opsExecution?: OpsFiveStoreExecutionSpec;
};

const OPS_CONCURRENCY_REOPENABLE_STATUSES = new Set(["denied", "revoked"]);
const OPS_SHARED_LOGIN_BUSY_STATUSES = new Set(["dispatched", "claimed", "executing", "delivered", "readback", "returned", "unknown"]);

function opsTaskExpired(task: OpsConcurrencyTaskView, nowMs: number) {
  return !!task.opsExecution && nowMs > task.opsExecution.expiresAtMs;
}

function opsTaskBlocksDuplicate(task: OpsConcurrencyTaskView, nowMs: number) {
  if (OPS_CONCURRENCY_REOPENABLE_STATUSES.has(task.status)) return false;
  if (task.status === "reviewed") return true;
  return !opsTaskExpired(task, nowMs);
}

function opsTaskBlocksSharedLogin(task: OpsConcurrencyTaskView, nowMs: number) {
  if (!OPS_SHARED_LOGIN_BUSY_STATUSES.has(task.status)) return false;
  return !opsTaskExpired(task, nowMs);
}

function livePriorityConflict(snapshot: ManagerSnapshot) {
  return (snapshot.workOrders ?? []).find((order) => {
    if (!activeOrder(order)) return false;
    if (clean(order.position) === OPS_POSITION || clean(order.workflowMode) === OPS_WORKFLOW_MODE) return false;
    const text = `${clean(order.title)}
${clean(order.content)}
${clean(order.workflowMode)}
${clean(order.orderType)}`;
    return /直播|实时|livestream|live[-_ ]?special|\blive\b|\brealtime\b/i.test(text);
  });
}

/** 生产审批适配：只读核对宿主快照中已存在的窄授权；不创建、不补批、不消耗授权。 */
export function createOpsFiveStoreApproval(input: {getSnapshot: SnapshotGetter; now?: () => number; getOpsTasks?: () => OpsConcurrencyTaskView[]}): H48ApprovalContract {
  const now = input.now ?? (() => Date.now());
  const needsHuman = (reason: string, missingScope: string[] = []): H48ApprovalVerdict => ({decision: "needs_human", reason, missingScope});
  return {
    evaluate(req) {
      if (!req.opsExecution) return needsHuman("经营工单缺一次性挑战，不能进入宿主审批", ["ops-execution-challenge"]);
      if (req.publish || req.actionKind === "publish") return {decision: "deny", reason: "发布/投放不属于五店机只读经营执行范围"};
      if (req.actionKind && req.actionKind !== "read") return needsHuman("五店机经营工单只允许 read 动作", ["read-only-action"]);
      const snapshot = input.getSnapshot();
      if (!snapshot) return needsHuman("宿主快照不可用，无法核对工单与授权", ["host-snapshot"]);
      const resolved = resolveOpsSeatEndpoint(snapshot, req.seat);
      if (!resolved.endpoint) return needsHuman(resolved.error ?? "执行席端点不可核验", ["seat-endpoint"]);
      const bound = validateBoundWorkOrder(snapshot, {
        workOrderId: req.workOrderId,
        groupId: req.groupId,
        decisionId: req.decisionId,
        ruleVersion: clean(req.ruleVersion ?? req.version),
        storeId: clean(req.storeId),
        platform: clean(req.platform),
        account: resolved.endpoint.account,
      });
      if (!bound.order) return needsHuman(bound.error ?? "可信工单绑定失败", ["work-order-binding"]);
      const nowMs = now();
      const profile = req.opsExecution.profile;
      const content = buildOpsFiveStoreDispatchContent(req, bound.order);
      const group = snapshot.groupChats.find((item) => item.id === clean(req.groupId));
      const exactDispatch = group ? exactOpsDispatchMessages(group, content, resolved.endpoint.account) : [];
      if (exactDispatch.length > 1) return needsHuman("同一挑战的派单消息读回不唯一，须人工核销后才能继续", ["ops-dispatch-readback-ambiguous"]);
      const replayingVerifiedDispatch = exactDispatch.length === 1;
      if (!replayingVerifiedDispatch) {
        const deviceError = requireOpsDevice(resolved.endpoint, profile);
        if (deviceError) return needsHuman(deviceError, ["device-binding"]);
        const machineTiming = validateOpsMachineExecutionTiming({
          transition: profile.machineTransition,
          machineId: profile.deviceId,
          issuedAtMs: req.opsExecution.issuedAtMs,
          stageAtMs: nowMs,
        });
        if (!machineTiming.ok) return needsHuman(machineTiming.reason, ["machine-handoff-timing"]);
        const liveOrder = livePriorityConflict(snapshot);
        if (liveOrder) return needsHuman(`直播优先任务 ${liveOrder.id} 在途，经营采集不得抢占机器`, ["live-priority-active"]);
        const logicalKey = opsFiveStoreLogicalKey(profile);
        const sharedGroup = opsFiveStoreSharedLoginGroup(profile);
        const currentTaskKey = `${req.decisionId}:${req.subtaskId}`;
        for (const task of input.getOpsTasks?.() ?? []) {
          if (!task.opsProfile || `${task.decisionId}:${task.subtaskId}` === currentTaskKey) continue;
          if (opsFiveStoreLogicalKey(task.opsProfile) === logicalKey && opsTaskBlocksDuplicate(task, nowMs)) {
            return needsHuman(`同一店/平台/业务日已有经营执行 ${task.decisionId}/${task.subtaskId}，切换前后不得重复接单`, ["ops-logical-task-duplicate"]);
          }
          if (sharedGroup && opsFiveStoreSharedLoginGroup(task.opsProfile) === sharedGroup && opsTaskBlocksSharedLogin(task, nowMs)) {
            return needsHuman(`PARTYKING 共享登录正执行 ${task.decisionId}/${task.subtaskId}，S5/S6 必须串行`, ["shared-login-serial-busy"]);
          }
        }
      }
      const grants = snapshot.approvalGrants ?? [];
      const exact = grants.filter((grant) => grant.subtaskId === req.subtaskId);
      const pool = exact.length ? exact : grants;
      const ranked = pool
        .map((grant) => ({grant, missing: grantMismatches(grant, req, bound.order!, resolved.endpoint!, nowMs)}))
        .sort((a, b) => a.missing.length - b.missing.length);
      const best = ranked[0];
      if (!best) return needsHuman("没有与可信工单匹配的有效范围授权，须主理人登记后重试", ["active-approval-grant"]);
      if (!best.missing.length) {
        const ties = ranked.filter((item) => item.missing.length === 0);
        if (ties.length !== 1) return needsHuman("有效范围授权不唯一，须人工收敛后再执行", ["approval-grant-ambiguous"]);
        return {decision: "allow_once", approvalId: best.grant.id, reason: "命中宿主既有窄授权（预检；实际动作仍由后端审批链把关）"};
      }
      return needsHuman(`范围授权不足以自动执行：${best.missing.join("、")}`, best.missing);
    },
  };
}

function safeSpecForMessage(spec: OpsFiveStoreExecutionSpec) {
  return {
    schema: spec.schema,
    taskId: spec.taskId,
    ruleVersion: spec.ruleVersion,
    seat: spec.seat,
    challengeId: spec.challengeId,
    issuedAtMs: spec.issuedAtMs,
    expiresAtMs: spec.expiresAtMs,
    readOnlyTools: spec.readOnlyTools,
    artifactRefScheme: spec.artifactRefScheme,
    profile: spec.profile,
  };
}

type OpsDispatchContentRequest = Pick<H48ApprovalRequest, "decisionId" | "version" | "ruleVersion"> & {
  opsExecution?: OpsFiveStoreExecutionSpec;
  /** 0553 项1:采集资源与动作意图——指令必须如实写明,席端据实收到的指令行动 */
  resource?: string;
  shhAction?: unknown;
};

const SHH_ENTRYPOINT_DIMENSION_LABEL: Record<string, string> = {
  exposure_verify: "曝光核验",
  conversion: "转化",
  product: "商品",
  payment_verify: "支付核销",
  review: "评价",
  live: "直播",
  video: "短视频",
  competitor: "竞品",
  coverage_recover: "缺项补采",
  ad_placement: "投放",
};

export function buildOpsFiveStoreDispatchContent(req: OpsDispatchContentRequest, order: WorkOrder) {
  const spec = req.opsExecution!;
  // 0553 项1:采集动作/资源/维度必须写进下发指令——席端只能凭实际收到的已授权
  // 只读指令确定采什么、怎么回;指令无目标等于让席端猜,测试不得代为补答案。
  const shh = req.shhAction as { entrypoint?: string; coverageDimension?: string } | undefined;
  const entrypoint = clean(shh?.entrypoint);
  // 0553:资源真值源为入口注册表(动作唯一许可目标)——subtask 泛化占位
  // (current-store-local-original)不得充当采集目标;注册表未收录时兜底请求资源
  const registryResource = entrypoint && entrypoint in SHH_ENTRYPOINT_REGISTRY
    ? SHH_ENTRYPOINT_REGISTRY[entrypoint as ShhEntrypoint].resource
    : "";
  const resource = registryResource || clean(req.resource);
  const dimensionLabel = SHH_ENTRYPOINT_DIMENSION_LABEL[entrypoint] ?? "";
  const objectiveLines: string[] = [];
  if (entrypoint) {
    objectiveLines.push(`采集动作:${entrypoint}${dimensionLabel ? `(${dimensionLabel})` : ""}`);
  }
  if (resource) {
    objectiveLines.push(`采集资源(唯一许可目标):${resource}——只采集该资源对应的本店本地原件,其他资源一律不得触碰`);
  }
  if (entrypoint === "coverage_recover" && clean(shh?.coverageDimension)) {
    objectiveLines.push(`补采维度:${clean(shh?.coverageDimension)}`);
  }
  // 0653 项2c:必需指标字段名按动作精确写入指令——与核验代码单一真值源同名,
  // 核销 verifiedCount/pendingCount、曝光 exposureCount/visitorCount,杜绝 verified/pending 泛称错位
  const requiredKeys = entrypoint === "coverage_recover"
    ? (OPS_FIVESTORE_COVERAGE_METRICS[clean(shh?.coverageDimension)] ?? [])
    : (entrypoint ? (OPS_FIVESTORE_REQUIRED_METRICS[entrypoint] ?? []) : []);
  if (requiredKeys.length) {
    objectiveLines.push(`回执必需字段:${requiredKeys.join("/")}——ops.metrics 按此字段名回报,合法的零有效,缺项即未验证不得冒报`);
  }
  if (!objectiveLines.length) {
    objectiveLines.push("采集动作:未随工单下达——本指令不含采集目标,席端不得凭猜测行动,应回报缺目标阻塞");
  }
  return [
    `${OPS_FIVESTORE_DISPATCH_MARKER} task=${spec.taskId}`,
    "五店机经营执行（只读，本人实调）",
    `任务号：${spec.taskId}`,
    `拍板/规则：${req.decisionId} / ${clean(req.ruleVersion ?? req.version)}`,
    `可信工单：${order.id}；原群根消息：${order.rootMsgId ?? "未绑定"}`,
    `执行席/设备：${spec.seat} / ${spec.profile.deviceAlias}（${spec.profile.deviceId}）`,
    `门店/分店：${spec.profile.storeId} ${spec.profile.storeName} / ${spec.profile.entityName}`,
    `平台/业务日/来源版本：${spec.profile.platform} / ${spec.profile.businessDay} / ${spec.profile.sourceVersion}`,
    `一次性挑战：${spec.challengeId}；有效至：${new Date(spec.expiresAtMs).toISOString()}`,
    ...objectiveLines,
    `只允许只读工具：${spec.readOnlyTools.join(" / ")}；只能读取当前店本地经营原件；禁止任意路径、任意命令。`,
    "转发附件、他人代调、旧挑战、错店/错分店、超 10 分钟或缺独立回读一律不得作为本人实调。",
    `回执必须回到本群并保持 contextKey；首行格式：${OPS_H47_ENVELOPE_MARKER}<单行 JSON>。`,
    "loop.action 依次使用 claim / deliver；ops 必须是 ops-fivestore-proof-v2，artifactHash 为原件字节的小写 SHA-256 十六进制，artifactRef 必须为 ops-original:<原件哈希>。",
    `回执 ops.resource 必须原样填写本指令的采集资源${resource ? `(${resource})` : ""}——缺失或与指令不符的回执不得作为核验证据。`,
    "脱敏指标按指令「回执必需字段」精确字段名回报,一律计数不报名称金额;不得回报 cookie/token/密码/验证码/金额/结算/流水等敏感原件内容。",
    "原件必须是本店本地 JSON 报表(含 storeId/platform/businessDay/metrics 计数层)——门店/平台/业务日与本工单一致;报表与回执申报同源,内容相反或无法解析一律不得充当证据。",
    `${OPS_FIVESTORE_WORKORDER_MARKER}${JSON.stringify(safeSpecForMessage(spec))}`,
  ].join("\n");
}

function exactOpsDispatchMessages(group: GroupChatRecord, content: string, account: AccountKey) {
  return (group.messages ?? []).filter((message) =>
    message.role === "user" && !message.sender && message.status === "done" &&
    message.content === content &&
    (message.targets ?? []).some((target) => sameAccount(target, account))
  );
}

/** 生产群传输：只向已核验席位账号发送原群执行指令，并以返回快照中的用户消息读回作为送达证据。 */
export function createOpsFiveStoreGroupTransport(input: {invoke: HostInvoke; getSnapshot: SnapshotGetter; now?: () => number; onSnapshot?: (snapshot: ManagerSnapshot) => void}): H48SeatTransport {
  return {
    async dispatch(req) {
      if (!req.opsExecution) throw new Error("经营执行缺一次性挑战，宿主拒绝传输");
      if (!clean(req.approvalId)) throw new Error("缺审批许可号，宿主拒绝传输");
      const snapshot = input.getSnapshot();
      if (!snapshot) throw new Error("宿主快照不可用，无法执行原群传输");
      const groupId = clean(req.groupId);
      const group = snapshot.groupChats.find((item) => item.id === groupId);
      if (!group) throw new Error("原派单群不存在或不在宿主快照");
      const resolved = resolveOpsSeatEndpoint(snapshot, req.seat);
      if (!resolved.endpoint) throw new Error(resolved.error ?? "执行席端点不可核验");
      const endpoint = resolved.endpoint;
      if (!group.members.some((member) => sameAccount(member, endpoint.account))) throw new Error("指定席位账号不在原派单群成员中");
      const bound = validateBoundWorkOrder(snapshot, {
        workOrderId: req.workOrderId,
        groupId,
        decisionId: req.decisionId,
        ruleVersion: clean(req.ruleVersion ?? req.version),
        storeId: clean(req.storeId),
        platform: clean(req.platform),
        account: endpoint.account,
      });
      if (!bound.order) throw new Error(bound.error ?? "可信工单绑定失败");
      const content = buildOpsFiveStoreDispatchContent(req, bound.order);
      const exactDispatch = exactOpsDispatchMessages(group, content, endpoint.account);
      if (exactDispatch.length === 1) return {accepted: true, receiptId: exactDispatch[0].id};
      if (exactDispatch.length > 1) throw new Error("同一挑战的派单消息读回不唯一，已阻断");
      const atMs = input.now?.() ?? Date.now();
      const deviceError = requireOpsDevice(endpoint, req.opsExecution.profile);
      if (deviceError) throw new Error(deviceError);
      const machineTiming = validateOpsMachineExecutionTiming({
        transition: req.opsExecution.profile.machineTransition,
        machineId: req.opsExecution.profile.deviceId,
        issuedAtMs: req.opsExecution.issuedAtMs,
        stageAtMs: atMs,
      });
      if (!machineTiming.ok) throw new Error(machineTiming.reason);
      if (atMs > req.opsExecution.expiresAtMs) throw new Error("一次性挑战已过期，不得外发旧派单");
      const result = await input.invoke<ManagerSnapshot>("send_group_message", {
        groupId,
        content,
        targetMembers: [endpoint.account],
        autoChannels: null,
        attachments: null,
        replyToId: bound.order.rootMsgId ?? null,
        templateId: null,
      });
      if (isFullSnapshot(result)) input.onSnapshot?.(result);
      const after = result && typeof result === "object" && Array.isArray(result.groupChats) ? result : snapshot;
      const afterGroup = after.groupChats.find((item) => item.id === groupId);
      const readback = (afterGroup?.messages ?? []).filter((message) =>
        message.role === "user" && !message.sender && message.status === "done" &&
        message.content === content &&
        (message.targets ?? []).some((target) => sameAccount(target, endpoint.account))
      );
      if (readback.length !== 1) throw new Error("原群派单传输未被读回或读回不唯一，不能假装已派发");
      return {accepted: true, receiptId: readback[readback.length - 1].id};
    },
  };
}

function isH47Envelope(value: unknown): value is H47Envelope {
  if (!isObject(value)) return false;
  return typeof value.schema === "string" && typeof value.messageId === "string" &&
    typeof value.chatType === "string" && typeof value.chatId === "string" &&
    (value.threadId === undefined || value.threadId === null || typeof value.threadId === "string") &&
    Array.isArray(value.seats) && value.seats.every((seat) => typeof seat === "string") &&
    typeof value.contextKey === "string" && typeof value.text === "string" &&
    typeof value.createTime === "number" && Number.isFinite(value.createTime) &&
    typeof value.nonSensitive === "boolean" &&
    (value.loop === undefined || isObject(value.loop));
}

export function parseOpsH47EnvelopeLine(content: string): {envelope?: H47Envelope; error?: string} {
  const firstLine = (content ?? "").split(/\r?\n/, 1)[0] ?? "";
  if (!firstLine.startsWith(OPS_H47_ENVELOPE_MARKER)) return {};
  if (firstLine.length > MAX_MARKER_CHARS) return {error: "H47 信封行超长"};
  try {
    const parsed = JSON.parse(firstLine.slice(OPS_H47_ENVELOPE_MARKER.length));
    if (!isObject(parsed)) return {error: "H47 信封不是对象"};
    if (!isH47Envelope(parsed)) return {error: "H47 信封缺必需结构或字段类型不符"};
    return {envelope: parsed};
  } catch (error) {
    return {error: `H47 信封 JSON 解析失败：${errorText(error)}`};
  }
}

function materializeEnvelope(parsed: H47Envelope, group: GroupChatRecord, message: GroupChatMessage): H47Envelope {
  return {
    ...parsed,
    messageId: message.id,
    chatType: "group",
    chatId: group.id,
    threadId: message.replyToId ?? parsed.threadId ?? null,
    createTime: Number.isFinite(message.createdAtMs) ? message.createdAtMs : parsed.createTime,
  };
}

function localPrincipalMessage(message: GroupChatMessage) {
  return message.role === "user" && !message.sender;
}

function authenticateEnvelope(snapshot: ManagerSnapshot, envelope: H47Envelope, message: GroupChatMessage, resolveSpecProfile: (challengeId: string) => OpsFiveStoreProfile | undefined = () => undefined, scanAtMs = Date.now()): string {
  if (message.status !== "done") return "只采纳已完成发送状态的结构化回执";
  const action = clean(envelope.loop?.action);
  if (!action) return "H47 信封缺 loop.action";
  if (action === "approve") {
    if (localPrincipalMessage(message)) return "";
    return "拍板信封必须来自本机主理人用户消息";
  }
  if (["claim", "deliver"].includes(action)) {
    const seat = clean(envelope.loop?.actorSeat ?? envelope.loop?.seat);
    const resolved = resolveOpsSeatEndpoint(snapshot, seat);
    if (!resolved.endpoint) return resolved.error ?? "执行席端点不可核验";
    if (!(message.role === "assistant" && sameAccount(message.sender, resolved.endpoint.account))) {
      return `${seat || "空"} 席领取/交付必须由该席绑定账号在原群发出`;
    }
    const ops = envelope.loop?.ops;
    if (isObject(ops) && (clean(ops.deviceId) || clean(ops.deviceAlias))) {
      const specProfile = resolveSpecProfile(clean(ops.challengeId));
      if (specProfile) {
        const scanSide = opsMachineSideForTime(specProfile.machineTransition, scanAtMs);
        const activeMachine = scanSide ? opsMachineEndpointForSide(specProfile.machineTransition, scanSide) : undefined;
        if (!activeMachine || !opsMachineEndpointMatches(activeMachine, resolved.endpoint.hostDeviceId, resolved.endpoint.hostDeviceName)) {
          return `回执账号当前宿主不在经核切换记录当前侧现役执行机 ${activeMachine?.label || activeMachine?.machineId || "未知"}，不得采信或翻案历史证据`;
        }
      } else if (!endpointDirectMachineMatches(resolved.endpoint, ops.deviceId)) {
        return "回执账号当前宿主与证明授权设备不符：缺挑战对应的经核机器绑定";
      }
    }
    return "";
  }
  if (action === "review") {
    const seat = clean(envelope.loop?.reviewerSeat ?? envelope.loop?.actorSeat ?? envelope.loop?.seat);
    const resolved = resolveOpsSeatEndpoint(snapshot, seat);
    if (!resolved.endpoint) return resolved.error ?? "复核席端点不可核验";
    if (!(message.role === "assistant" && sameAccount(message.sender, resolved.endpoint.account))) {
      return "复核回执必须由复核席绑定账号在原群发出";
    }
    if (isObject(envelope.loop?.ops)) {
      const executorSeat = clean(envelope.loop?.seat);
      if (!executorSeat) return "经营复核缺被执行席位，无法核验03独立性";
      if (executorSeat === seat) return "经营复核席位不得与执行席位相同";
      const executor = resolveOpsSeatEndpoint(snapshot, executorSeat, {allowUnavailable: true});
      if (!executor.endpoint) return executor.error ?? "执行席账号不可核验，无法确认03独立复核";
      if (sameAccount(executor.endpoint.account, resolved.endpoint.account)) {
        return "03复核账号必须与执行席账号相异，同一账号兼席不得冒充独立复核";
      }
    }
    return "";
  }
  if (action === "readback") {
    const actor = clean(envelope.loop?.actorSeat);
    if (!actor || actor === "system") {
      if (localPrincipalMessage(message)) return "";
      return "系统回读标记必须由本机主理人消息承载";
    }
    const resolved = resolveOpsSeatEndpoint(snapshot, actor);
    if (!resolved.endpoint) return resolved.error ?? "回读席位端点不可核验";
    if (message.role === "assistant" && sameAccount(message.sender, resolved.endpoint.account)) return "";
    return "回读标记账号与声明席位不符";
  }
  return localPrincipalMessage(message) ? "" : "其余闭环控制事件必须由本机主理人用户消息发出";
}

function hostFingerprint(snapshot: ManagerSnapshot) {
  const orders = (snapshot.workOrders ?? []).map((order) => [
    order.id, order.status, order.decisionId ?? "", order.ruleVersion ?? "", order.storeId ?? "", order.platform ?? "",
    order.groupId ?? "", order.position ?? "", order.rootMsgId ?? "", orderEpoch(order), order.updatedAtMs,
  ].join(":")).sort();
  const grants = (snapshot.approvalGrants ?? []).map((grant) => [
    grant.id, grant.status, grant.decisionId, grant.ruleVersion, grant.workOrderId, grant.subtaskId,
    grant.seatId, grant.storeId, grant.platform, grant.usedActions, grant.maxActions, grant.expiresAtMs, grant.updatedAtMs,
  ].join(":")).sort();
  const seats = (snapshot.teamSeatDirectory ?? []).map((seat) => [
    accountKey(seat.account), seat.alias, seat.hostDeviceId, seat.hostDeviceName, seat.available, seat.hostOnline, seat.updatedAtMs,
  ].join(":")).sort();
  const local = (snapshot.accounts ?? []).map((account) => [account.providerId, account.uuid, account.alias, account.authState].join(":")).sort();
  return JSON.stringify({orders, grants, seats, local});
}

function isFullSnapshot(value: unknown): value is ManagerSnapshot {
  return isObject(value) && Array.isArray(value.groupChats) && Array.isArray(value.workOrders) && isObject(value.settings);
}

function subtaskProfile(subtask: unknown): OpsFiveStoreProfile | undefined {
  if (!isObject(subtask) || !isObject(subtask.opsProfile)) return undefined;
  const normalized = normalizeOpsFiveStoreProfile(subtask.opsProfile);
  return normalized.ok ? normalized.value : undefined;
}

export function buildWorkOrderContent(input: {
  decisionId: string;
  subtaskId: string;
  seat: string;
  action: string;
  tool: string;
  profile: OpsFiveStoreProfile;
}) {
  const {profile} = input;
  const meta = {
    schema: "ops-fivestore-workorder-binding-v1",
    decisionId: input.decisionId,
    subtaskId: input.subtaskId,
    seat: input.seat,
    storeId: profile.storeId,
    storeName: profile.storeName,
    entityName: profile.entityName,
    platform: profile.platform,
    businessDay: profile.businessDay,
    sourceVersion: profile.sourceVersion,
    deviceId: profile.deviceId,
    deviceAlias: profile.deviceAlias,
  };
  return [
    "五店机经营执行工单（只读）",
    `任务号：${input.decisionId}/${input.subtaskId}`,
    `执行席：${input.seat}；授权设备：${profile.deviceAlias}（${profile.deviceId}）`,
    `门店/分店：${profile.storeId} ${profile.storeName} / ${profile.entityName}`,
    `平台/业务日/来源版本：${profile.platform} / ${profile.businessDay} / ${profile.sourceVersion}`,
    `执行内容：${input.action}`,
    `只允许本工单已授权只读工具：${input.tool}；禁止任意路径、任意命令；转发附件不得冒充本人实调。`,
    `${OPS_FIVESTORE_WORKORDER_MARKER}${JSON.stringify(meta)}`,
  ].join("\n");
}


type KeyValueStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

const OPS_EXECUTION_STORAGE_PREFIX = "prism:f02:ops-execution:v1:";
const OPS_AUTH_QUARANTINE_STORAGE_KEY = "prism:f02:ops-auth-quarantine:v1";

function localKeyValueStorage(): KeyValueStorage | undefined {
  return typeof globalThis !== "undefined"
    ? (globalThis as {localStorage?: KeyValueStorage}).localStorage
    : undefined;
}

function localOpsExecutionSpecStore(): OpsFiveStoreExecutionSpecStore | undefined {
  const storage = localKeyValueStorage();
  if (!storage) return undefined;
  return {
    read(key) {
      const raw = storage.getItem(`${OPS_EXECUTION_STORAGE_PREFIX}${key}`);
      if (raw === null) return undefined;
      try {
        return JSON.parse(raw);
      } catch {
        return {schema: "corrupt-ops-fivestore-execution"};
      }
    },
    write(key, spec) {
      storage.setItem(`${OPS_EXECUTION_STORAGE_PREFIX}${key}`, JSON.stringify(spec));
    },
  };
}


function readPersistedAuthQuarantine(storage: KeyValueStorage | undefined) {
  if (!storage) return new Set<string>();
  try {
    const parsed = JSON.parse(storage.getItem(OPS_AUTH_QUARANTINE_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return new Set<string>();
    return new Set(parsed.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length < 500));
  } catch {
    return new Set<string>();
  }
}

function persistAuthQuarantine(storage: KeyValueStorage | undefined, keys: Set<string>) {
  if (!storage) return;
  storage.setItem(OPS_AUTH_QUARANTINE_STORAGE_KEY, JSON.stringify([...keys].sort()));
}

/** 创建生产宿主。调用方必须在真实 manager webview 注入 invoke 与当前快照。 */
export function createOpsFiveStoreH48Host(options: OpsFiveStoreHostOptions) {
  const now = options.now ?? (() => Date.now());
  let hostSnapshot: ManagerSnapshot | undefined;
  const currentSnapshot = () => hostSnapshot ?? options.getSnapshot();
  const rememberSnapshot = (snapshot: ManagerSnapshot) => {
    hostSnapshot = snapshot;
  };
  const requireSnapshot = () => {
    const snapshot = currentSnapshot();
    if (!snapshot) throw new Error("宿主快照不可用");
    return snapshot;
  };
  const approval = createOpsFiveStoreApproval({
    getSnapshot: currentSnapshot,
    now,
    getOpsTasks: () => loop.snapshot().decisions.flatMap((decision) =>
      decision.subtasks.map((task) => ({...task, decisionId: decision.decisionId}))),
  });
  const transport = createOpsFiveStoreGroupTransport({invoke: options.invoke, getSnapshot: currentSnapshot, now, onSnapshot: rememberSnapshot});
  const loop = createH48ExecutionLoop({
    approval,
    transport,
    simulatedOnly: false,
    now,
    opsChallenge: options.opsChallenge,
    opsExecutionStore: options.opsExecutionStore ?? localOpsExecutionSpecStore(),
    businessSink: {
      ingestOpsBusinessRecord(record) {
        const snapshot = requireSnapshot();
        return createOpsFiveStoreBusinessSink(snapshot, {now}).ingestOpsBusinessRecord(record);
      },
    },
  });

  async function bindOpsApprovalEnvelope(envelope: H47Envelope, message: GroupChatMessage, group: GroupChatRecord, initialSnapshot: ManagerSnapshot): Promise<{envelope?: H47Envelope; error?: string}> {
    const payload = envelope.loop;
    if (!payload || payload.action !== "approve") return {envelope};
    const subtasks = Array.isArray(payload.subtasks) ? payload.subtasks : [];
    const opsSubtasks = subtasks.filter((subtask) => subtaskProfile(subtask));
    if (!opsSubtasks.length) return {envelope};
    if (opsSubtasks.length !== subtasks.length) {
      return {error: "生产宿主经营拍板混入非经营子任务，已整单阻断，避免半绑定执行"};
    }
    const decisionId = clean(payload.decisionId);
    const decision = (initialSnapshot.decisions ?? []).find((item) => item.id === decisionId);
    if (!decision) return {error: `未找到可信拍板记录 ${decisionId}，不得把群文本当作拍板事实`};
    if (decision.groupId !== group.id) return {error: "可信拍板记录不属于当前原派单群，禁止跨项目绑定经营执行"};
    const currentRevision = String((decision.history ?? []).length);
    if (!currentRevision || currentRevision === "0") return {error: "可信拍板记录没有有效修订版"};
    if (decision.history?.[decision.history.length - 1]?.result !== "adopt") return {error: "可信拍板记录当前不是已采纳状态，不得进入经营执行"};
    const requestedRule = clean(payload.scope?.ruleVersion);
    if (requestedRule && requestedRule !== currentRevision) return {error: `拍板规则版本已变化：信封 ${requestedRule}，当前 ${currentRevision}`};
    const ruleVersion = requestedRule || currentRevision;

    const prepared: {
      subtask: NonNullable<H48LoopPayload["subtasks"]>[number];
      seat: string;
      profile: OpsFiveStoreProfile;
      endpoint: OpsSeatEndpoint;
      content: string;
    }[] = [];
    for (const subtask of subtasks) {
      const seat = clean(subtask.seat);
      const validatedProfile = validateOpsFiveStoreWorkOrder(subtask.opsProfile, {
        seat,
        action: subtask.action,
        tool: subtask.tool,
        resource: subtask.resource,
        scope: payload.scope as Record<string, unknown> | undefined,
      });
      if (!validatedProfile.ok) return {error: `经营范围未通过核验，宿主不得创建工单：${validatedProfile.reason}`};
      const profile = validatedProfile.value;
      const resolved = resolveOpsSeatEndpoint(initialSnapshot, seat);
      if (!resolved.endpoint) return {error: resolved.error ?? "执行席端点不可核验"};
      const endpoint = resolved.endpoint;
      if (!group.members.some((member) => sameAccount(member, endpoint.account))) return {error: "指定席位账号不在原派单群成员中"};
      const content = buildWorkOrderContent({
        decisionId,
        subtaskId: clean(subtask.subtaskId),
        seat,
        action: clean(subtask.action),
        tool: clean(subtask.tool),
        profile,
      });
      if (prepared.some((item) => item.content === content)) return {error: "同一拍板内经营子任务重复，禁止共用可信工单"};
      prepared.push({subtask, seat, profile, endpoint, content});
    }

    let snapshot = initialSnapshot;
    const boundSubtasks: NonNullable<H48LoopPayload["subtasks"]> = [];
    for (const item of prepared) {
      const {subtask, profile, endpoint, content} = item;
      const explicitOrderId = clean(subtask.workOrderId) || (subtasks.length === 1 ? clean(payload.scope?.workOrderId) : "");
      const sameOrder = (order: WorkOrder) =>
        order.sourceKind === "group" && order.groupId === group.id && activeOrder(order) &&
        sameAccount(order.account, endpoint.account) && order.content === content && clean(order.position) === OPS_POSITION;
      let order = explicitOrderId
        ? (snapshot.workOrders ?? []).find((candidate) => candidate.id === explicitOrderId)
        : (snapshot.workOrders ?? []).find(sameOrder);
      if (!order && explicitOrderId) return {error: `指定可信工单 ${explicitOrderId} 不存在`};
      if (!order) {
        const deviceError = requireOpsDevice(endpoint, profile);
        if (deviceError) return {error: deviceError};
        const created = await options.invoke<ManagerSnapshot>("create_work_order", {
          title: `五店机经营 ${profile.storeName} ${profile.platform} ${profile.businessDay}`,
          content,
          sourceKind: "group",
          groupId: group.id,
          account: endpoint.account,
          workflowMode: OPS_WORKFLOW_MODE,
          rootMsgId: message.id,
          position: OPS_POSITION,
        });
        if (isFullSnapshot(created)) {
          snapshot = created;
          rememberSnapshot(created);
        }
        const matches = (snapshot.workOrders ?? []).filter(sameOrder);
        if (matches.length !== 1) return {error: "经营执行工单创建后未唯一读回，已阻断，不得重复建单"};
        order = matches[0];
      }

      const existingDecision = clean(order.decisionId);
      const existingRule = clean(order.ruleVersion);
      const existingStore = clean(order.storeId);
      const existingPlatform = clean(order.platform);
      for (const [label, existing, expected] of [
        ["拍板号", existingDecision, decisionId],
        ["规则版本", existingRule, ruleVersion],
        ["店号", existingStore, profile.storeId],
        ["平台", existingPlatform, profile.platform],
      ] as const) {
        if (existing && existing !== expected) return {error: `可信工单${label}冲突：${existing} ≠ ${expected}`};
      }
      if (existingDecision !== decisionId || existingRule !== ruleVersion || existingStore !== profile.storeId || existingPlatform !== profile.platform) {
        const boundSnapshot = await options.invoke<ManagerSnapshot>("set_work_order_approval_scope", {
          workOrderId: order.id,
          decisionId,
          ruleVersion,
          storeId: profile.storeId,
          platform: profile.platform,
        });
        if (isFullSnapshot(boundSnapshot)) {
          snapshot = boundSnapshot;
          rememberSnapshot(boundSnapshot);
        }
        order = (snapshot.workOrders ?? []).find((candidate) => candidate.id === order!.id);
      }
      if (!order) return {error: "可信工单绑定后读回缺失"};
      const valid = validateBoundWorkOrder(snapshot, {
        workOrderId: order.id,
        groupId: group.id,
        decisionId,
        ruleVersion,
        storeId: profile.storeId,
        platform: profile.platform,
        account: endpoint.account,
      });
      if (!valid.order) return {error: valid.error ?? "可信工单绑定失败"};
      boundSubtasks.push({
        ...subtask,
        opsProfile: profile,
        workOrderId: valid.order.id,
        ruleVersion,
        groupId: group.id,
        accountKey: endpoint.account,
      });
    }

    const scope = {
      ...(payload.scope ?? {}),
      ruleVersion,
      groupId: group.id,
    };
    return {envelope: {...envelope, loop: {...payload, scope, subtasks: boundSubtasks}}};
  }

  async function retryPendingOpsTasks() {
    const state = loop.snapshot();
    for (const decision of state.decisions) {
      for (const task of decision.subtasks) {
        if (!task.opsProfile || task.dispatch?.receiptId) continue;
        if (!["pending", "needs_human", "dispatch_blocked"].includes(task.status)) continue;
        await loop.retrySubtask(decision.decisionId, task.subtaskId);
      }
    }
  }

  function hasExpiredPendingOpsTask() {
    const nowMs = now();
    return loop.snapshot().decisions.some((decision) => decision.subtasks.some((task) =>
      !!task.opsProfile
      && !task.dispatch?.receiptId
      && ["pending", "needs_human", "dispatch_blocked"].includes(task.status)
      && opsTaskExpired(task, nowMs)
    ));
  }

  function blankResult(): OpsFiveStoreHostIngestResult {
    return {scanned: 0, accepted: 0, deduped: 0, rejected: 0, needsHuman: 0, needsClarification: 0, conflict: 0, errors: [], results: []};
  }

  const quarantineStorage = localKeyValueStorage();
  const permanentAuthRejections = readPersistedAuthQuarantine(quarantineStorage);
  const quarantinableAuthError = (reason: string) =>
    reason.includes("当前宿主与证明授权设备不符") || reason.includes("现役执行机") || reason.includes("必须由该席绑定账号在原群发出");
  const quarantineAuthMessage = (key: string) => {
    permanentAuthRejections.add(key);
    persistAuthQuarantine(quarantineStorage, permanentAuthRejections);
  };

  function specProfileByChallenge(challengeId: string) {
    if (!challengeId) return undefined;
    for (const decision of loop.snapshot().decisions) {
      for (const task of decision.subtasks) {
        if (task.opsExecution?.challengeId === challengeId) return task.opsExecution.profile;
      }
    }
    return undefined;
  }

  async function ingestSnapshotInternal(inputSnapshot?: ManagerSnapshot): Promise<OpsFiveStoreHostIngestResult> {
    const snapshot = inputSnapshot ?? requireSnapshot();
    hostSnapshot = snapshot;
    const result = blankResult();
    const candidates: {group: GroupChatRecord; message: GroupChatMessage; envelope: H47Envelope; groupIndex: number; messageIndex: number}[] = [];
    for (const [groupIndex, group] of (snapshot.groupChats ?? []).entries()) {
      for (const [messageIndex, message] of (group.messages ?? []).entries()) {
        const parsed = parseOpsH47EnvelopeLine(message.content ?? "");
        if (parsed.error) {
          result.rejected += 1;
          result.errors.push(`${group.id}/${message.id}: ${parsed.error}`);
          result.results.push({messageId: message.id, status: "rejected", reason: parsed.error});
          continue;
        }
        if (!parsed.envelope) continue;
        candidates.push({group, message, envelope: materializeEnvelope(parsed.envelope, group, message), groupIndex, messageIndex});
      }
    }
    candidates.sort((a, b) =>
      (a.message.createdAtMs - b.message.createdAtMs) ||
      (a.groupIndex - b.groupIndex) ||
      (a.messageIndex - b.messageIndex)
    );
    result.scanned = candidates.length;
    const fingerprint = hostFingerprint(snapshot);
    const shouldRetry = Boolean(lastFingerprint && lastFingerprint !== fingerprint) || hasExpiredPendingOpsTask();

    for (const candidate of candidates) {
      const candidateKey = `${candidate.group.id}/${candidate.message.id}`;
      const activeSnapshot = currentSnapshot() ?? snapshot;
      const alreadyConsumedRoute = loop.hasConsumedRoute(candidate.message.id);
      let authError = alreadyConsumedRoute ? "" : authenticateEnvelope(activeSnapshot, candidate.envelope, candidate.message, specProfileByChallenge, now());
      if (!alreadyConsumedRoute && !authError && permanentAuthRejections.has(candidateKey)) {
        authError = "该回执此前因席位/宿主绑定不符被隔离，不得因宿主状态恢复而翻案";
      }
      if (authError) {
        if (quarantinableAuthError(authError)) quarantineAuthMessage(candidateKey);
        result.rejected += 1;
        result.errors.push(`${candidateKey}: ${authError}`);
        result.results.push({messageId: candidate.message.id, status: "rejected", reason: authError});
        continue;
      }
      let envelope = candidate.envelope;
      if (!alreadyConsumedRoute) {
        try {
          const bound = await bindOpsApprovalEnvelope(envelope, candidate.message, candidate.group, activeSnapshot);
          if (bound.error) {
            result.rejected += 1;
            result.errors.push(`${candidate.group.id}/${candidate.message.id}: ${bound.error}`);
            result.results.push({messageId: candidate.message.id, status: "rejected", reason: bound.error});
            continue;
          }
          envelope = bound.envelope ?? envelope;
        } catch (error) {
          const reason = `宿主工单绑定失败：${errorText(error)}`;
          result.rejected += 1;
          result.errors.push(`${candidate.group.id}/${candidate.message.id}: ${reason}`);
          result.results.push({messageId: candidate.message.id, status: "rejected", reason});
          continue;
        }
      }
      const consumed = await loop.consumeH47(envelope);
      if (consumed.status === "accepted") result.accepted += 1;
      else if (consumed.status === "deduped") result.deduped += 1;
      else if (consumed.status === "rejected") result.rejected += 1;
      else if (consumed.status === "needs_human") result.needsHuman += 1;
      else if (consumed.status === "needs_clarification") result.needsClarification += 1;
      else if (consumed.status === "conflict") result.conflict += 1;
      result.results.push({messageId: candidate.message.id, status: consumed.status, reason: consumed.reason});

      // A00-R4-1224 退修项1:苏杭汇动作宿主调度消费点——工单 accepted 后,
      // subtask 携带的 shhAction 意图经宿主真实审批/挑战/只读通道全链派发。
      // deduped 不重发(天然幂等,重复不执行);轨迹(含拒绝与阻塞)入账不静默。
      if (consumed.status === "accepted" && envelope.loop?.subtasks?.some((subtask) => subtask.shhAction)) {
        try {
          const traces = await consumeShhActionIntents({
            subtasks: envelope.loop.subtasks,
            snapshot: activeSnapshot,
            approvalContract: approval,
            invoke: options.invoke,
            getLoopSnapshot: () => loop.snapshot(),
            decisionId: clean(envelope.loop.decisionId),
            version: clean(envelope.loop.version) || "v1",
            scope: envelope.loop.scope as H48ApprovalRequest["scope"],
            now: now(),
            coverageCollected: deriveShhCoverageCollected(readShhTraceLedgerFromStorage(options.ownerKey ?? "")),
          });
          result.shhDispatches = [...(result.shhDispatches ?? []), ...traces];
          // 在途登记:dispatched 轨迹的续跑凭据入宿主实例记忆——后续每轮补扫重投
          for (const trace of traces) {
            if (trace.outcome === "dispatched" && trace.pendingResume) {
              shhPending.set(`${trace.workOrderId ?? ""}:${trace.subtaskId}`, trace.pendingResume);
            }
          }
          persistShhPending();
        } catch (error) {
          result.shhDispatches = [...(result.shhDispatches ?? []), {
            subtaskId: "",
            entrypoint: "unknown",
            outcome: "rejected",
            reason: `苏杭汇派发消费点异常:${errorText(error)}——按失败入账不静默`,
            at: now(),
          }];
        }
      }
    }

    // A00-R4-1224-0142 在途续跑:经营回执异步到达——每轮对在途动作重投动作环核验。
    // 幂等安全:priorLoop 传入,已收敛动作绝不二次执行;回执未达保持在途,到位即收敛出列。
    if (shhPending.size) {
      for (const [key, pending] of [...shhPending.entries()]) {
        try {
          const resumed = await resumePendingShhDispatch({ pending, snapshot: currentSnapshot() ?? snapshot, now: now(), invoke: options.invoke });
          if (resumed.outcome === "dispatched") {
            shhPending.set(key, { ...pending, loopRecord: resumed.loopRecord });
            persistShhPending();
            continue;
          }
          shhPending.delete(key);
          persistShhPending();
          result.shhDispatches = [...(result.shhDispatches ?? []), {
            // 0754 项一:子任务归因——凭据携带真实 subtaskId 优先;
            // 旧持久化残留无此字段时回退 actionId(如实标注,不冒充新凭据)
            subtaskId: pending.subtaskId ?? pending.intent.actionId,
            entrypoint: pending.entrypoint,
            outcome: resumed.outcome === "reviewed" ? "executed" : resumed.outcome === "rejected" ? "rejected" : "rejected",
            reason: `在途续跑收敛:${resumed.reason}`,
            workOrderId: pending.workOrderId,
            at: now(),
            // 0653 项1:维度贯穿——在途凭据物化维度随续跑 trace 入账,
            // 采集事实派生赖此收敛;凭据缺维度(旧持久化残留)即断链如实缺失
            ...(pending.intent.coverageDimension ? { coverageDimension: pending.intent.coverageDimension } : {}),
            // 0653 项2a:上下文贯穿——跨店跨日串用防护依赖续跑 trace 上下文完整
            ...(pending.storeId ? { storeId: pending.storeId } : {}),
            ...(pending.platform ? { platform: pending.platform } : {}),
            ...(pending.businessDay ? { businessDay: pending.businessDay } : {}),
          }];
        } catch (error) {
          // 续跑异常不得静默丢失在途——保留登记下轮再试,轨迹明示
          result.shhDispatches = [...(result.shhDispatches ?? []), {
            subtaskId: pending.subtaskId ?? pending.intent.actionId,
            entrypoint: pending.entrypoint,
            outcome: "rejected",
            reason: `在途续跑异常:${errorText(error)}——保留登记下轮重试,不静默`,
            workOrderId: pending.workOrderId,
            at: now(),
          }];
        }
      }
    }

    if (shouldRetry) await retryPendingOpsTasks();
    lastFingerprint = fingerprint;
    return result;
  }

  let lastFingerprint = "";
  // A00-R4-1224-0238:在途单持久化——宿主重建后可追踪,不重派不误判。
  // scope 按宿主 ownerKey(授权隔离);恢复时逐单按实际单据来源验证:
  // spec 必须与 opsExecutionStore 持久副本同源同挑战,否则丢弃不续跑。
  const shhPending = new Map<string, NonNullable<ShhDispatchTrace["pendingResume"]>>();
  // scope 授权隔离:宿主 ownerKey 由 main 传入;缺省落单机键不串席
  const shhPendingStoreKey = `prism:shh-pending:v1:${clean(options.ownerKey) || "local"}`;
  const pendingStorage = localKeyValueStorage();
  const opsSpecStore = options.opsExecutionStore ?? localOpsExecutionSpecStore();
  if (pendingStorage && opsSpecStore) {
    try {
      const raw = pendingStorage.getItem(shhPendingStoreKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { entries?: { key: string; pending: NonNullable<ShhDispatchTrace["pendingResume"]> }[] };
        for (const entry of parsed.entries ?? []) {
          const pending = entry?.pending;
          const spec = pending?.spec;
          const storeKey = (pending as unknown as Record<string, unknown>)?.storeKey;
          if (!spec || typeof storeKey !== "string" || !storeKey) continue;
          // 按实际单据来源验证:opsExecutionStore 持久副本必须存在、可信且同挑战同工单——
          // 平行编号/篡改凭据/他单回执一律不得复活在途
          let persisted: unknown;
          try {
            persisted = opsSpecStore.read(storeKey);
          } catch {
            continue;
          }
          const validated = validateOpsFiveStoreExecutionSpec(persisted);
          if (!validated.ok) continue;
          if (validated.value.challengeId !== spec.challengeId || validated.value.taskId !== spec.taskId) continue;
          shhPending.set(entry.key, pending);
        }
      }
    } catch {
      // 畸形持久数据不阻塞宿主启动——视同无在途,回执核验链仍按真实证据运转
    }
  }
  function persistShhPending(): void {
    if (!pendingStorage) return;
    try {
      const entries = [...shhPending.entries()].map(([key, pending]) => ({ key, pending }));
      // KeyValueStorage 无 removeItem——空集合写空账覆盖,不残留死在途
      pendingStorage.setItem(shhPendingStoreKey, JSON.stringify({ schema: "prism-shh-pending-v1", entries }));
    } catch {
      // 持久化失败不阻断 consume——内存态本轮仍正确
    }
  }
  let chain: Promise<void> = Promise.resolve();
  function ingestSnapshot(inputSnapshot?: ManagerSnapshot): Promise<OpsFiveStoreHostIngestResult> {
    const run = chain.then(() => ingestSnapshotInternal(inputSnapshot));
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * 0347 项4:UI 采集在途归并——页面触发的 dispatched 动作凭据并入宿主同一在途登记,
   * 下轮 ingest 补扫续跑收敛。纪律:只接受带完整 pendingResume 凭据的轨迹,
   * 键与 consume 同规则(workOrderId:subtaskId),重复归并幂等覆盖同键。
   */
  function adoptShhPending(trace: ShhDispatchTrace): { adopted: boolean; key?: string; reason?: string } {
    if (!trace.pendingResume) return { adopted: false, reason: "轨迹无在途凭据——只有 dispatched 且凭据完整的动作可归并" };
    if (trace.outcome !== "dispatched") return { adopted: false, reason: "非在途轨迹不得归并——已收敛动作无需续跑" };
    const key = `${trace.workOrderId ?? ""}:${trace.subtaskId}`;
    // 0451:在途冲突拒绝——同一 subtask 已有在途动作时,不同动作不得覆盖冒领。
    // 一次性挑战语义:一个挑战一个动作;并行采集须独立合法任务与独立回执,严禁同挑战顶替。
    const existing = shhPending.get(key);
    if (existing) {
      const sameAction = existing.intent?.actionId === trace.pendingResume.intent?.actionId;
      if (!sameAction) {
        return {
          adopted: false,
          reason: `在途冲突——该工单子任务已有 ${existing.entrypoint ?? "未知入口"} 动作在途(${existing.intent?.actionId ?? "?"}),拒绝以 ${trace.entrypoint} 覆盖;原任务保留在案`,
        };
      }
      // 同动作重复归并——幂等覆盖同键(同凭据重放无害)
    }
    shhPending.set(key, trace.pendingResume);
    persistShhPending();
    return { adopted: true, key };
  }
  /** 0451:subtask 级在途查询——返回在途动作入口,无在途为 null。
   * UI/调度派发前必查:同一 subtask 任何在途(不区分入口)即冲突,不得再派。 */
  function shhPendingEntrypointForSubtask(workOrderId: string, subtaskId: string): string | null {
    const pending = shhPending.get(`${workOrderId}:${subtaskId}`);
    return pending?.entrypoint ?? null;
  }
  /**
   * 0347 项4 重复闸:同工单同入口在途查询——重复发起必须不成功。
   * UI/调度入口派发前必查;在途动作未完成核验前,同工种不得再派。
   */
  function hasShhPendingInFlight(workOrderId: string, entrypoint: string): boolean {
    for (const [, pending] of shhPending.entries()) {
      if (pending.workOrderId === workOrderId && pending.entrypoint === entrypoint) return true;
    }
    return false;
  }
  return {loop, approval, transport, ingestSnapshot, adoptShhPending, hasShhPendingInFlight, shhPendingEntrypointForSubtask};
}
