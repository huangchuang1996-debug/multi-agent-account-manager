// F01 Muse 原生互联：席位成员关系、36 对双向消息/工单核销、01 主路由。
// 只依赖快照类型；不写本地存储、不生成或保存邀请链接、不伪造账号间 API。
// 官方能力边界见 MUSE_OFFICIAL_CAPABILITY：无官方能力的配对环节如实标待人工。
import type {
  AccountKey,
  ManagerSnapshot,
  WorkOrder,
} from "./types";

// ---------------- 席位与路由常量 ----------------
export const MUSE_SEATS = ["01", "02", "03", "04", "05", "06", "07", "08", "09"] as const;
export type MuseSeatId = (typeof MUSE_SEATS)[number];
export const MUSE_PAIR_TOTAL = 36;
/** 涉 06 的 8 对只允许人工核对；其余 28 对才提供群内自动核销路径。 */
export const MUSE_MANUAL_ONLY_PAIR_TOTAL = 8;
export const MUSE_AUTO_VERIFIABLE_PAIR_TOTAL = MUSE_PAIR_TOTAL - MUSE_MANUAL_ONLY_PAIR_TOTAL;

export interface MuseSeatRole {
  label: string;
  position: string;
  duty: string;
}
export const MUSE_SEAT_ROLES: Record<MuseSeatId, MuseSeatRole> = {
  "01": { label: "主入口", position: "ops-executor", duty: "统一接单入口，按规则分派到专席" },
  "02": { label: "按店经营", position: "ops-executor", duty: "苏杭汇 / PARTYKING星悦里 / PARTYKING钜潮荟" },
  "03": { label: "独立主审", position: "reviewer", duty: "独立复核，不审自己产出的工单" },
  "04": { label: "图文封面", position: "xhs", duty: "图文与封面产出" },
  "05": { label: "竞品选题", position: "growth", duty: "竞品监测与选题" },
  "06": { label: "统筹", position: "director", duty: "仅专用旁聊，禁止主对话/群聊接管" },
  "07": { label: "按店经营", position: "ops-executor", duty: "江南公社" },
  "08": { label: "按店经营", position: "ops-executor", duty: "海屿季" },
  "09": { label: "按店经营", position: "ops-executor", duty: "芝小官" },
};

export interface MuseStoreRoute {
  store: string;
  seat: MuseSeatId;
}
export const MUSE_STORE_ROUTES: MuseStoreRoute[] = [
  { store: "苏杭汇", seat: "02" },
  { store: "PARTYKING星悦里", seat: "02" },
  { store: "PARTYKING钜潮荟", seat: "02" },
  { store: "江南公社", seat: "07" },
  { store: "海屿季", seat: "08" },
  { store: "芝小官", seat: "09" },
];
/** PARTYKING 不加分店后缀时同时命中星悦里/钜潮荟，必须人工澄清，不得猜测。 */
export const MUSE_AMBIGUOUS_STORES: Record<string, string[]> = {
  partyking: ["PARTYKING星悦里", "PARTYKING钜潮荟"],
};

/** 官方能力边界（只读核对 protocol_muse.rs 结论）：无账号间联系人/配对/私信 API。 */
export const MUSE_OFFICIAL_CAPABILITY = {
  automatedPairing: false,
  pairingManualRequired: true,
  inviteLinksStored: false,
  verifiedEntries: [
    "open_official_site(providerId=muse)：打开 Muse 官方入口，人工完成配对/联系人操作",
    "独立旁聊 data-muse-side → switch_account：本机已登录席位的隔离对话",
    "create_work_order / update_work_order：工单生命周期往返",
    "群聊消息流：双席位同群时的真实消息证据",
  ],
  unavailable: [
    "Muse 账号间联系人/好友关系读取",
    "配对邀请链接生成、接受或存储",
    "跨账号原生私信发送 API",
  ],
  note: "protocol_muse.rs 仅有会话列表、旁聊会话、流式回复与历史读取，无成员互联 API。"
    + "席位间配对关系须人工在 Muse 官方入口完成；本模块只核销 PRISM 内可核实的消息与工单证据，不伪造配对状态。",
} as const;

// ---------------- 席位别名解析与端点采集 ----------------
/** 席位别名形如「05 · 竞品选题」。仅识别显式编号前缀，匿名/同名无编号一律不认。 */
export function parseMuseSeatAlias(alias: string): MuseSeatId | null {
  const m = /^\s*(0[1-9])\s*[·．]/.exec(alias ?? "");
  return m ? (m[1] as MuseSeatId) : null;
}

export interface MuseSeatEndpoint {
  account: AccountKey;
  alias: string;
  seat: MuseSeatId;
  source: "local" | "remote";
  hostDeviceId: string;
  hostDeviceName: string;
  available: boolean;
  hostOnline: boolean;
}
export function endpointOnline(ep: MuseSeatEndpoint): boolean {
  return ep.available && ep.hostOnline;
}
function sameKey(a: AccountKey, b: AccountKey): boolean {
  return a.providerId === b.providerId && a.uuid.toLowerCase() === b.uuid.toLowerCase();
}
function endpointId(ep: MuseSeatEndpoint): string {
  return `${ep.hostDeviceId}|${ep.account.providerId}|${ep.account.uuid.toLowerCase()}`;
}

/**
 * 采集 Muse 席位端点：本机账号 + teamSeatDirectory 远端心跳。
 * 本机回显（hostDeviceId===localDeviceId）以本机账号为准去重；
 * 同一账号跨多执行端保留为重复端点，绝不自动挑选。
 */
export function collectMuseSeatEndpoints(state: ManagerSnapshot): MuseSeatEndpoint[] {
  const out: MuseSeatEndpoint[] = [];
  const localHost = state.localDeviceId || "local";
  for (const acc of state.accounts ?? []) {
    if (acc.providerId !== "muse") continue;
    const seat = parseMuseSeatAlias(acc.alias);
    if (!seat) continue;
    out.push({
      account: { providerId: acc.providerId, uuid: acc.uuid },
      alias: acc.alias,
      seat,
      source: "local",
      hostDeviceId: localHost,
      hostDeviceName: state.localDeviceName || "本机",
      available: acc.authState === "authenticated",
      hostOnline: true,
    });
  }
  for (const entry of state.teamSeatDirectory ?? []) {
    if (entry.account?.providerId !== "muse") continue;
    const seat = parseMuseSeatAlias(entry.alias ?? "");
    if (!seat) continue;
    if (entry.hostDeviceId === localHost) continue; // 本机回显以 accounts 为准
    out.push({
      account: { providerId: entry.account.providerId, uuid: entry.account.uuid },
      alias: entry.alias,
      seat,
      source: "remote",
      hostDeviceId: entry.hostDeviceId || "unknown-host",
      hostDeviceName: entry.hostDeviceName || "远端执行端",
      available: entry.available !== false,
      hostOnline: entry.hostOnline !== false,
    });
  }
  const seen = new Map<string, MuseSeatEndpoint>();
  for (const ep of out) {
    const id = endpointId(ep);
    const prev = seen.get(id);
    if (!prev || (prev.source === "remote" && ep.source === "local")) seen.set(id, ep);
  }
  return [...seen.values()];
}

export type MuseSeatStatus = "ready" | "offline" | "duplicate" | "missing";
export interface MuseSeatAnalysis {
  seat: MuseSeatId;
  role: MuseSeatRole;
  endpoints: MuseSeatEndpoint[];
  status: MuseSeatStatus;
  reason: string;
  endpoint: MuseSeatEndpoint | null;
}
export function analyzeMuseSeats(
  state: ManagerSnapshot,
  endpoints: MuseSeatEndpoint[] = collectMuseSeatEndpoints(state)
): Record<MuseSeatId, MuseSeatAnalysis> {
  const result = {} as Record<MuseSeatId, MuseSeatAnalysis>;
  for (const seat of MUSE_SEATS) {
    const eps = endpoints.filter((ep) => ep.seat === seat);
    let status: MuseSeatStatus;
    let reason: string;
    if (!eps.length) {
      status = "missing";
      reason = "未发现该席位已登录账号或远端心跳";
    } else if (eps.length > 1) {
      status = "duplicate";
      reason = `${eps.length} 个端点同名同席，须人工澄清，系统不自动挑选`;
    } else if (!endpointOnline(eps[0])) {
      status = "offline";
      reason = eps[0].hostOnline ? "账号未保持登录态" : "执行端离线（心跳中断）";
    } else {
      status = "ready";
      reason = "唯一端点在线";
    }
    result[seat] = {
      seat,
      role: MUSE_SEAT_ROLES[seat],
      endpoints: eps,
      status,
      reason,
      endpoint: status === "ready" || status === "offline" ? eps[0] ?? null : null,
    };
  }
  return result;
}

// ---------------- 36 对与探针标记 ----------------
export interface MusePair {
  a: MuseSeatId;
  b: MuseSeatId;
  key: string;
}
export function musePairKey(a: MuseSeatId, b: MuseSeatId): string {
  return [a, b].sort().join("|");
}
export function listMusePairs(): MusePair[] {
  const pairs: MusePair[] = [];
  for (let i = 0; i < MUSE_SEATS.length; i += 1) {
    for (let j = i + 1; j < MUSE_SEATS.length; j += 1) {
      pairs.push({ a: MUSE_SEATS[i], b: MUSE_SEATS[j], key: `${MUSE_SEATS[i]}|${MUSE_SEATS[j]}` });
    }
  }
  return pairs;
}

export type MuseProbeLane = "message" | "work-order";
export type MuseProbeKind = "request" | "ack";
export interface MuseProbeMarker {
  probe: string;
  lane: MuseProbeLane;
  from: MuseSeatId;
  to: MuseSeatId;
  kind: MuseProbeKind;
}
const PROBE_RE = /(?:^|[\r\n])PRISM-F01\s+probe=([A-Za-z0-9][A-Za-z0-9._-]{1,79})\s+lane=(message|work-order)\s+from=(0[1-9])\s+to=(0[1-9])\s+kind=(request|ack)(?=[\s\r\n]|$)/;
/** 解析首条核销标记。token 字符集不含空白与斜杠，邀请链接/URL 永远无法构成合法标记。 */
export function parseMuseProbeMarker(text: string | null | undefined): MuseProbeMarker | null {
  if (!text) return null;
  const m = PROBE_RE.exec(text);
  if (!m) return null;
  if (m[3] === m[4]) return null;
  if (/http|invite/i.test(m[1])) return null;
  return { probe: m[1], lane: m[2] as MuseProbeLane, from: m[3] as MuseSeatId, to: m[4] as MuseSeatId, kind: m[5] as MuseProbeKind };
}
/** 生成消息探针文本。请求方发第一段，接收方原样回复第二段 ack 行完成核销。 */
export function buildMuseMessageProbe(input: { from: MuseSeatId; to: MuseSeatId; token: string }): { request: string; ack: string } {
  const token = input.token.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 80);
  const ack = `PRISM-F01 probe=${token} lane=message from=${input.from} to=${input.to} kind=ack`;
  const request = [
    `PRISM-F01 probe=${token} lane=message from=${input.from} to=${input.to} kind=request`,
    `互联核销：请 ${input.to} 席收到后原样回复下一行（不要改字）：`,
    ack,
  ].join("\n");
  return { request, ack };
}

// ---------------- 证据采集：群消息 + 工单 ----------------
export interface MuseMessageEvidence {
  id: string;
  groupId: string;
  marker: MuseProbeMarker;
  senderAccount: AccountKey | null;
  senderSeat: MuseSeatId | null;
  senderResolution: "unique" | "ambiguous" | "unknown";
  expectedSenderSeat: MuseSeatId;
  wrongSeat: boolean;
  status: string;
  atMs: number;
}
function accountKeyStr(key: AccountKey): string {
  return `${key.providerId}:${key.uuid.toLowerCase()}`;
}
/** 消息状态是核销硬证据：缺失/空白只能记 unknown，绝不能默认 done。 */
function evidenceStatus(status: string | null | undefined): string {
  const normalized = (status ?? "").trim();
  return normalized || "unknown";
}
function buildAccountSeatIndex(endpoints: MuseSeatEndpoint[]): Map<string, MuseSeatId[]> {
  const index = new Map<string, MuseSeatId[]>();
  for (const ep of endpoints) {
    const id = accountKeyStr(ep.account);
    const list = index.get(id) ?? [];
    if (!list.includes(ep.seat)) list.push(ep.seat);
    index.set(id, list);
  }
  return index;
}
function resolveSenderSeat(
  sender: AccountKey | null,
  index: Map<string, MuseSeatId[]>
): { seat: MuseSeatId | null; resolution: "unique" | "ambiguous" | "unknown" } {
  if (!sender) return { seat: null, resolution: "unknown" };
  const seats = index.get(accountKeyStr(sender)) ?? [];
  if (seats.length === 1) return { seat: seats[0], resolution: "unique" };
  if (seats.length > 1) return { seat: null, resolution: "ambiguous" };
  return { seat: null, resolution: "unknown" };
}

/**
 * 群消息证据：只认 sender 为真实 AccountKey 的消息（账号主体是稳定身份，匿名同名不错认）。
 * sender 为空或无法唯一映射席位时保留证据但标记错席/不明，绝不按显示名猜测。
 */
export function scanMuseMessageEvidence(
  state: ManagerSnapshot,
  endpoints: MuseSeatEndpoint[] = collectMuseSeatEndpoints(state)
): MuseMessageEvidence[] {
  const index = buildAccountSeatIndex(endpoints);
  const out: MuseMessageEvidence[] = [];
  for (const group of state.groupChats ?? []) {
    for (const msg of group.messages ?? []) {
      const marker = parseMuseProbeMarker(msg.content);
      if (!marker || marker.lane !== "message") continue;
      const resolved = resolveSenderSeat(msg.sender ?? null, index);
      const expected = marker.kind === "request" ? marker.from : marker.to;
      const wrongSeat = resolved.resolution !== "unique" || resolved.seat !== expected;
      out.push({
        id: `${group.id}:${msg.id}`,
        groupId: group.id,
        marker,
        senderAccount: msg.sender ?? null,
        senderSeat: resolved.seat,
        senderResolution: resolved.resolution,
        expectedSenderSeat: expected,
        wrongSeat,
        status: evidenceStatus(msg.status),
        atMs: msg.createdAtMs || 0,
      });
    }
  }
  return out.sort((x, y) => x.atMs - y.atMs);
}

export interface MuseWorkOrderEvidence {
  id: string;
  marker: MuseProbeMarker;
  sourceKind: WorkOrder["sourceKind"];
  groupId: string | null;
  targetAccount: AccountKey | null;
  targetSeat: MuseSeatId | null;
  targetResolution: "unique" | "ambiguous" | "unknown";
  wrongSeat: boolean;
  orderStatus: WorkOrder["status"];
  createdAtMs: number;
  updatedAtMs: number;
  title: string;
}
/** 工单证据：核销工单 account 必须唯一映射到 marker.to 席位，否则错席。 */
export function scanMuseWorkOrderEvidence(
  state: ManagerSnapshot,
  endpoints: MuseSeatEndpoint[] = collectMuseSeatEndpoints(state)
): MuseWorkOrderEvidence[] {
  const index = buildAccountSeatIndex(endpoints);
  const out: MuseWorkOrderEvidence[] = [];
  for (const order of state.workOrders ?? []) {
    const marker = parseMuseProbeMarker(order.content);
    if (!marker || marker.lane !== "work-order") continue;
    const resolved = resolveSenderSeat(order.account ?? null, index);
    const wrongSeat = resolved.resolution !== "unique" || resolved.seat !== marker.to;
    out.push({
      id: order.id,
      marker,
      sourceKind: order.sourceKind,
      groupId: order.groupId ?? null,
      targetAccount: order.account ?? null,
      targetSeat: resolved.seat,
      targetResolution: resolved.resolution,
      wrongSeat,
      orderStatus: order.status,
      createdAtMs: order.createdAtMs || 0,
      updatedAtMs: order.updatedAtMs || 0,
      title: order.title || "",
    });
  }
  return out.sort((x, y) => x.updatedAtMs - y.updatedAtMs);
}

export interface MuseOrderReturnEvidence {
  id: string;
  groupId: string;
  marker: MuseProbeMarker;
  senderSeat: MuseSeatId | null;
  senderResolution: "unique" | "ambiguous" | "unknown";
  wrongSeat: boolean;
  status: string;
  atMs: number;
}
/**
 * 工单独立回执证据：目标席在同群消息中发出 lane=work-order kind=ack 标记。
 * 该证据独立于工单记录本身（任何人都能翻转工单状态），
 * 账号主体证明确实由目标席回应；不含回执的审结单一律不计核销。
 */
export function scanMuseOrderReturnEvidence(
  state: ManagerSnapshot,
  endpoints: MuseSeatEndpoint[] = collectMuseSeatEndpoints(state)
): MuseOrderReturnEvidence[] {
  const index = buildAccountSeatIndex(endpoints);
  const out: MuseOrderReturnEvidence[] = [];
  for (const group of state.groupChats ?? []) {
    for (const msg of group.messages ?? []) {
      const marker = parseMuseProbeMarker(msg.content);
      if (!marker || marker.lane !== "work-order" || marker.kind !== "ack") continue;
      const resolved = resolveSenderSeat(msg.sender ?? null, index);
      const wrongSeat = resolved.resolution !== "unique" || resolved.seat !== marker.to;
      out.push({
        id: `${group.id}:${msg.id}`,
        groupId: group.id,
        marker,
        senderSeat: resolved.seat,
        senderResolution: resolved.resolution,
        wrongSeat,
        status: evidenceStatus(msg.status),
        atMs: msg.createdAtMs || 0,
      });
    }
  }
  return out.sort((x, y) => x.atMs - y.atMs);
}

// ---------------- 方向核销 ----------------
export type MuseLaneState =
  | "none"
  | "unacknowledged"
  | "pending"
  | "verified"
  | "duplicate"
  | "wrong-seat"
  | "error"
  | "manual-required";
export interface MuseDirectionReconciliation {
  lane: MuseProbeLane;
  from: MuseSeatId;
  to: MuseSeatId;
  state: MuseLaneState;
  token: string;
  requestCount: number;
  ackCount: number;
  detail: string;
}

/**
 * 消息方向核销：锚定最新有效请求（正确席位发出的 request）的 token 与线程。
 * 旧轮迟到的回执、孤立回执和跨线程副本都不能覆盖更新请求；同时间戳出现
 * 多个请求轮次时无法确定“最新”，失败关闭。核销硬条件（缺一即不计 verified）：
 * 1. 请求与回执必须在同一线程（同群），跨线程回执不计；
 * 2. 请求本身必须 done（在途请求配 done 回执是假阳性）；
 * 3. 回执必须严格晚于该请求（早于或同时回执时序不成立）；
 * 4. 回执必须 done。同 token 重发/重复回执计重复，本轮同线程错席优先。
 */
export function reconcileMuseMessageDirection(
  events: MuseMessageEvidence[],
  from: MuseSeatId,
  to: MuseSeatId
): MuseDirectionReconciliation {
  const base = { lane: "message" as const, from, to, token: "", requestCount: 0, ackCount: 0 };
  const mine = events.filter((ev) => ev.marker.from === from && ev.marker.to === to);
  if (!mine.length) return { ...base, state: "none", detail: "无消息证据" };

  const correctRequests = mine.filter((ev) => ev.marker.kind === "request" && !ev.wrongSeat);
  if (!correctRequests.length) {
    const bad = mine.find((ev) => ev.wrongSeat);
    if (bad) {
      const who = bad.senderResolution === "unique" ? `实发 ${bad.senderSeat}` : bad.senderResolution === "ambiguous" ? "发送端多席歧义" : "发送端身份不明";
      return { ...base, state: "wrong-seat", token: bad.marker.probe, detail: `错席：期待 ${bad.expectedSenderSeat} 席发出，${who}` };
    }
    const orphanAcks = mine.filter((ev) => ev.marker.kind === "ack").length;
    return { ...base, state: "error", token: mine[mine.length - 1].marker.probe, ackCount: orphanAcks, detail: "只有回执没有请求，证据链不完整" };
  }

  const latestAtMs = Math.max(...correctRequests.map((ev) => ev.atMs));
  const latestRequests = correctRequests.filter((ev) => ev.atMs === latestAtMs);
  const latestTokens = new Set(latestRequests.map((ev) => ev.marker.probe));
  if (latestRequests.length > 1) {
    const sameToken = latestTokens.size === 1 ? latestRequests[0].marker.probe : "";
    const detail = latestTokens.size > 1
      ? `同一时间戳存在 ${latestRequests.length} 条不同轮次请求，无法确定最新有效请求，轮次歧义，不计核销`
      : "同 token 请求在同一时间戳重发/重复，须人工核对哪条有效";
    return { ...base, state: "duplicate", token: sameToken, requestCount: latestRequests.length, detail };
  }

  const request = latestRequests[0];
  const token = request.marker.probe;
  const threadId = request.groupId;
  const sameTokenEvents = mine.filter((ev) => ev.marker.probe === token);
  const sameThreadEvents = sameTokenEvents.filter((ev) => ev.groupId === threadId);
  const correctRoundRequests = sameTokenEvents.filter((ev) => ev.marker.kind === "request" && !ev.wrongSeat);
  const roundAcks = sameTokenEvents.filter((ev) => ev.marker.kind === "ack" && !ev.wrongSeat);
  const timelyAcks = roundAcks.filter((ev) => ev.groupId === threadId && ev.atMs > request.atMs);
  const staleAckCount = roundAcks.filter((ev) => ev.groupId === threadId && ev.atMs <= request.atMs).length;
  const crossThreadAckCount = roundAcks.filter((ev) => ev.groupId !== threadId).length;
  const ignored: string[] = [];
  if (crossThreadAckCount) ignored.push(`${crossThreadAckCount} 条跨线程回执已排除`);
  if (staleAckCount) ignored.push(`${staleAckCount} 条不晚于请求的回执已排除（时序不成立）`);
  const ignoredNote = ignored.length ? `；${ignored.join("；")}` : "";
  const count = { requestCount: correctRoundRequests.length, ackCount: timelyAcks.length };

  const bad = sameThreadEvents.find((ev) => ev.wrongSeat);
  if (bad) {
    const who = bad.senderResolution === "unique" ? `实发 ${bad.senderSeat}` : bad.senderResolution === "ambiguous" ? "发送端多席歧义" : "发送端身份不明";
    return { ...base, ...count, state: "wrong-seat", token, detail: `错席：期待 ${bad.expectedSenderSeat} 席发出，${who}${ignoredNote}` };
  }
  if (correctRoundRequests.length > 1) {
    const crossThreadRequestCount = correctRoundRequests.filter((ev) => ev.groupId !== threadId).length;
    const where = crossThreadRequestCount ? "，含跨线程副本" : "";
    return { ...base, ...count, state: "duplicate", token, detail: `同 token 请求重发/重复${where}，须人工核对哪条有效${ignoredNote}` };
  }
  if (timelyAcks.length > 1) {
    return { ...base, ...count, state: "duplicate", token, detail: `本线程本轮同 token 回执多于一条，须人工核对${ignoredNote}` };
  }
  if (request.status === "error" || request.status === "needs_auth") {
    return { ...base, ...count, state: "error", token, detail: `请求消息发送失败或掉线${ignoredNote}` };
  }
  if (request.status === "unknown") {
    return { ...base, ...count, state: "pending", token, detail: `请求消息缺少状态，不能视为送达，任何回执都不提前核销${ignoredNote}` };
  }
  if (request.status !== "done") {
    return { ...base, ...count, state: "pending", token, detail: `请求消息在途，尚未确认送达，任何回执都不提前核销${ignoredNote}` };
  }
  if (!timelyAcks.length) {
    const why = crossThreadAckCount
      ? "回执与请求不在同一线程，不计核销"
      : staleAckCount
        ? "回执不晚于请求，时序不成立，不计核销"
        : "请求已送达但未收到回执";
    return { ...base, ...count, state: "unacknowledged", token, detail: `${why}${ignoredNote}` };
  }
  const ack = timelyAcks[0];
  if (ack.status === "error" || ack.status === "needs_auth") {
    return { ...base, ...count, state: "error", token, detail: `回执发送失败或掉线${ignoredNote}` };
  }
  if (ack.status === "unknown") {
    return { ...base, ...count, state: "pending", token, detail: `回执缺少状态，不能视为完成${ignoredNote}` };
  }
  if (ack.status !== "done") {
    return { ...base, ...count, state: "pending", token, detail: `回执在途（${ack.status}）${ignoredNote}` };
  }
  return { ...base, ...count, state: "verified", token, detail: `同线程有序双向 done 消息对，原生通路实证${ignoredNote}` };
}

const ACTIVE_ORDER = new Set(["pending", "in_progress", "paused"]);
/**
 * 工单方向核销：在途单多于一张即重复；一张在途优先于历史终态。错席优先。
 * 审结单本身不计核销（任何人都能翻转状态）：必须另有独立回执证据——
 * 目标席在同群发出的同 token lane=work-order kind=ack 消息，
 * 且该回执严格晚于工单创建、状态 done。缺证、错 token、时序不成立一律不核销。
 */
export function reconcileMuseWorkOrderDirection(
  events: MuseWorkOrderEvidence[],
  returns: MuseOrderReturnEvidence[],
  from: MuseSeatId,
  to: MuseSeatId
): MuseDirectionReconciliation {
  const base = { lane: "work-order" as const, from, to, token: "", requestCount: 0, ackCount: 0 };
  const mine = events.filter((ev) => ev.marker.from === from && ev.marker.to === to);
  if (!mine.length) return { ...base, state: "none", detail: "无工单证据" };
  if (mine.some((ev) => ev.wrongSeat)) {
    const bad = mine.find((ev) => ev.wrongSeat)!;
    const who = bad.targetResolution === "unique" ? `实派 ${bad.targetSeat}` : bad.targetResolution === "ambiguous" ? "目标账号多席歧义" : "目标账号不明";
    return { ...base, state: "wrong-seat", token: bad.marker.probe, detail: `错席：工单应派 ${to} 席，${who}` };
  }
  const active = mine.filter((ev) => ACTIVE_ORDER.has(ev.orderStatus));
  if (active.length > 1) {
    return { ...base, state: "duplicate", token: active[active.length - 1].marker.probe, detail: `${active.length} 张同方向在途工单，须人工核减` };
  }
  const latest = active.length === 1
    ? active[0]
    : [...mine].sort((x, y) => x.updatedAtMs - y.updatedAtMs).pop()!;
  const token = latest.marker.probe;
  if (latest.orderStatus === "failed") {
    return { ...base, state: "error", token, detail: "最新核销工单失败" };
  }
  if (latest.orderStatus !== "done") {
    return { ...base, state: "pending", token, detail: `工单在途（${latest.orderStatus}）` };
  }

  const sameToken = returns.filter(
    (ev) => ev.marker.from === from && ev.marker.to === to && ev.marker.probe === token
  );
  const expectedGroupId = (latest.groupId ?? "").trim();
  if (latest.sourceKind !== "group" || !expectedGroupId) {
    const ignored = sameToken.length ? `；${sameToken.length} 条同 token 回执因工单未绑定线程全部不计` : "";
    return { ...base, state: "unacknowledged", token, detail: `工单未绑定群线程（sourceKind/groupId 不完整），独立回执无法证明同线程归属，不计核销${ignored}` };
  }
  if (!Number.isFinite(latest.createdAtMs) || latest.createdAtMs <= 0) {
    return { ...base, state: "unacknowledged", token, detail: "工单缺少有效创建时间，无法核对回执时序，不计核销" };
  }

  const inThread = sameToken.filter((ev) => ev.groupId === expectedGroupId);
  const crossThreadCount = sameToken.length - inThread.length;
  const timely = inThread.filter((ev) => ev.atMs > latest.createdAtMs);
  const staleCount = inThread.length - timely.length;
  const ignoredParts: string[] = [];
  if (staleCount) ignoredParts.push(`旧回执 ${staleCount} 条不晚于工单创建（时序不成立）`);
  if (crossThreadCount) ignoredParts.push(`跨线程回执 ${crossThreadCount} 条`);
  const ignoredNote = ignoredParts.length ? `；已排除${ignoredParts.join("，")}` : "";
  const count = { ackCount: timely.length };

  if (timely.some((ev) => ev.wrongSeat)) {
    const bad = timely.find((ev) => ev.wrongSeat)!;
    const who = bad.senderResolution === "unique" ? `实发 ${bad.senderSeat}` : bad.senderResolution === "ambiguous" ? "回执端多席歧义" : "回执端身份不明";
    return { ...base, ...count, state: "wrong-seat", token, detail: `错席：回执应由 ${to} 席发出，${who}${ignoredNote}` };
  }
  if (timely.length > 1) {
    return { ...base, ...count, state: "duplicate", token, detail: `本线程本轮同 token 回执多于一条，须人工核对${ignoredNote}` };
  }
  if (!timely.length) {
    return { ...base, ...count, state: "unacknowledged", token, detail: `工单已审结，但无所属群线程内严格晚于创建的目标席独立回执，不计核销${ignoredNote}` };
  }
  const receipt = timely[0];
  if (receipt.status === "error" || receipt.status === "needs_auth") {
    return { ...base, ...count, state: "error", token, detail: `独立回执发送失败或掉线${ignoredNote}` };
  }
  if (receipt.status === "unknown") {
    return { ...base, ...count, state: "pending", token, detail: `独立回执缺少状态，不能视为完成${ignoredNote}` };
  }
  if (receipt.status !== "done") {
    return { ...base, ...count, state: "pending", token, detail: `独立回执在途（${receipt.status}）${ignoredNote}` };
  }
  return { ...base, ...count, state: "verified", token, detail: `工单审结且目标席独立回执同线程、时序与状态匹配，往返可核实${ignoredNote}` };
}

// ---------------- 互联矩阵模型 ----------------
/**
 * 连接态默认 unknown：两个在线端点只说明账号各自在线，
 * 不证明两账号间存在原生通路。唯有观测到同线程有序 done 消息往返
 * （任一方向 verified）才升级 native-proven；该实证来自消息证据，
 * 不是官方配对状态读回——官方无配对 API，配对本身永远待人工。
 */
export type MusePairConnection = "native-proven" | "unknown" | "offline" | "duplicate" | "missing";
export type MusePairOverall =
  | "missing"
  | "duplicate"
  | "offline"
  | "unknown"
  | "wrong-seat"
  | "duplicate-evidence"
  | "error"
  | "partial"
  | "verified"
  | "manual-required";
export interface MusePairModel {
  a: MuseSeatId;
  b: MuseSeatId;
  key: string;
  connection: MusePairConnection;
  msgForward: MuseDirectionReconciliation;
  msgBackward: MuseDirectionReconciliation;
  woForward: MuseDirectionReconciliation;
  woBackward: MuseDirectionReconciliation;
  overall: MusePairOverall;
}
export interface MuseInterconnectSummary {
  seatsReady: number;
  seatsOffline: number;
  seatsDuplicate: number;
  seatsMissing: number;
  pairsNativeProven: number;
  pairsUnknown: number;
  pairsManualRequired: number;
  pairsVerified: number;
  pairsAttention: number;
}
export interface MuseInterconnectModel {
  seats: Record<MuseSeatId, MuseSeatAnalysis>;
  pairs: MusePairModel[];
  summary: MuseInterconnectSummary;
  capability: typeof MUSE_OFFICIAL_CAPABILITY;
}
/** 涉 06 对子只给人工核对态：即使群里出现看似完整的证据，也不得自动核销或升级连接。 */
function manualOnlyLane(lane: MuseDirectionReconciliation): MuseDirectionReconciliation {
  if (lane.state === "none") return lane;
  return {
    ...lane,
    state: "manual-required",
    detail: `06 仅专用旁聊，系统禁止自动核销；观察到原判定「${lane.state}」（${lane.detail}），须人工在 06 专用旁聊核对`,
  };
}
function pairOverall(connection: MusePairConnection, lanes: MuseDirectionReconciliation[]): MusePairOverall {
  if (connection === "missing" || connection === "duplicate" || connection === "offline") return connection;
  if (lanes.some((l) => l.state === "wrong-seat")) return "wrong-seat";
  if (lanes.some((l) => l.state === "duplicate")) return "duplicate-evidence";
  if (lanes.some((l) => l.state === "error")) return "error";
  if (lanes.some((l) => l.state === "manual-required")) return "manual-required";
  if (lanes.every((l) => l.state === "none")) return "unknown";
  if (lanes.every((l) => l.state === "verified")) return "verified";
  return "partial";
}
export function buildMuseInterconnectModel(state: ManagerSnapshot): MuseInterconnectModel {
  const endpoints = collectMuseSeatEndpoints(state);
  const seats = analyzeMuseSeats(state, endpoints);
  const msgEvents = scanMuseMessageEvidence(state, endpoints);
  const woEvents = scanMuseWorkOrderEvidence(state, endpoints);
  const woReturns = scanMuseOrderReturnEvidence(state, endpoints);
  const pairs = listMusePairs().map((pair) => {
    const sa = seats[pair.a];
    const sb = seats[pair.b];
    const autoVerifyAllowed = musePairGroupProbeAllowed(pair.a, pair.b);
    const guardLane = (lane: MuseDirectionReconciliation): MuseDirectionReconciliation =>
      autoVerifyAllowed ? lane : manualOnlyLane(lane);
    const msgForward = guardLane(reconcileMuseMessageDirection(msgEvents, pair.a, pair.b));
    const msgBackward = guardLane(reconcileMuseMessageDirection(msgEvents, pair.b, pair.a));
    const woForward = guardLane(reconcileMuseWorkOrderDirection(woEvents, woReturns, pair.a, pair.b));
    const woBackward = guardLane(reconcileMuseWorkOrderDirection(woEvents, woReturns, pair.b, pair.a));
    const endpointProblem: MusePairConnection | null =
      sa.status === "missing" || sb.status === "missing"
        ? "missing"
        : sa.status === "duplicate" || sb.status === "duplicate"
          ? "duplicate"
          : sa.status === "offline" || sb.status === "offline"
            ? "offline"
            : null;
    const nativeProven = msgForward.state === "verified" || msgBackward.state === "verified";
    const connection: MusePairConnection = endpointProblem ?? (nativeProven ? "native-proven" : "unknown");
    return {
      ...pair,
      connection,
      msgForward,
      msgBackward,
      woForward,
      woBackward,
      overall: pairOverall(connection, [msgForward, msgBackward, woForward, woBackward]),
    };
  });
  const seatList = MUSE_SEATS.map((seat) => seats[seat]);
  const summary: MuseInterconnectSummary = {
    seatsReady: seatList.filter((s) => s.status === "ready").length,
    seatsOffline: seatList.filter((s) => s.status === "offline").length,
    seatsDuplicate: seatList.filter((s) => s.status === "duplicate").length,
    seatsMissing: seatList.filter((s) => s.status === "missing").length,
    pairsNativeProven: pairs.filter((p) => p.connection === "native-proven").length,
    pairsUnknown: pairs.filter((p) => p.overall === "unknown").length,
    pairsManualRequired: pairs.filter((p) => p.overall === "manual-required").length,
    pairsVerified: pairs.filter((p) => p.overall === "verified").length,
    pairsAttention: pairs.filter((p) => p.overall === "wrong-seat" || p.overall === "duplicate-evidence" || p.overall === "error" || p.overall === "manual-required").length,
  };
  return { seats, pairs, summary, capability: MUSE_OFFICIAL_CAPABILITY };
}

/**
 * 06 保护：06 统筹仅专用旁聊，禁止主对话/群聊接管。
 * 涉及 06 的对子不提供群线程探针——复制按钮与建单文案不得诱导把 06 拉进群。
 * 群线程扫描仍如实进行（若有人违规拉群，证据照实入表），但系统本身绝不提供便利。
 * 因此 06 对子的消息/工单回执无法自动核销，默认保持 unknown，须人工在专用旁聊核对。
 */
export function musePairGroupProbeAllowed(a: MuseSeatId, b: MuseSeatId): boolean {
  return a !== "06" && b !== "06";
}

/** 寻找同时包含两席位唯一端点的群：恰好一个才可用于消息核销，零个/多个都不猜。 */
export function findMusePairGroup(
  state: ManagerSnapshot,
  a: MuseSeatId,
  b: MuseSeatId
): { group: { id: string; name: string } | null; ambiguous: boolean } {
  const seats = analyzeMuseSeats(state);
  const ea = seats[a].endpoint;
  const eb = seats[b].endpoint;
  if (!ea || !eb) return { group: null, ambiguous: false };
  const matches = (state.groupChats ?? []).filter(
    (g) =>
      (g.members ?? []).some((m) => sameKey(m, ea.account)) &&
      (g.members ?? []).some((m) => sameKey(m, eb.account))
  );
  if (matches.length === 1) return { group: { id: matches[0].id, name: matches[0].name }, ambiguous: false };
  return { group: null, ambiguous: matches.length > 1 };
}

// ---------------- 01 主路由 ----------------
export type MuseDispatchKind =
  | "main-entry"
  | "store-operations"
  | "independent-review"
  | "visual-copy"
  | "competitor-research"
  | "coordination";
export interface MuseRouteRequest {
  kind: MuseDispatchKind;
  store?: string;
  channel?: string;
  targetSeat?: string;
  reviewedSeat?: string;
}
export interface MuseRouteDecision {
  status: "routed" | "manual-required" | "rejected";
  entrySeat: MuseSeatId;
  executorSeat: MuseSeatId | null;
  position: string | null;
  store: string | null;
  requiresStoreReverification: boolean;
  reason: string;
  checks: string[];
}
export function normalizeMuseStoreName(raw: string | undefined): { store: string | null; ambiguous: string[] } {
  const clean = (raw ?? "").replace(/\s+/g, "").toLowerCase();
  if (!clean) return { store: null, ambiguous: [] };
  for (const [key, branches] of Object.entries(MUSE_AMBIGUOUS_STORES)) {
    if (clean === key) return { store: null, ambiguous: branches };
  }
  const hit = MUSE_STORE_ROUTES.find((r) => r.store.toLowerCase() === clean);
  return { store: hit ? hit.store : null, ambiguous: [] };
}
const KIND_EXECUTOR: Record<Exclude<MuseDispatchKind, "store-operations">, MuseSeatId> = {
  "main-entry": "01",
  "independent-review": "03",
  "visual-copy": "04",
  "competitor-research": "05",
  coordination: "06",
};
/**
 * 01 主路由：一切任务从 01 入口登记，再按规则派到专席。
 * - 按店经营必须给出已登记门店；PARTYKING 不带分店命中两实体，待人工澄清，不得猜测。
 * - 独立主审固定 03 且不审自己；其他席位指定目标与规则冲突即拒绝。
 * - 06 仅专用旁聊（channel=06-independent-sidechat），主对话/群聊一律拒绝。
 */
export function planMuseRoute(input: MuseRouteRequest): MuseRouteDecision {
  const base: MuseRouteDecision = {
    status: "routed",
    entrySeat: "01",
    executorSeat: null,
    position: null,
    store: null,
    requiresStoreReverification: false,
    reason: "",
    checks: [],
  };
  const finish = (seat: MuseSeatId, extra: Partial<MuseRouteDecision> = {}): MuseRouteDecision => {
    const decision = { ...base, ...extra, executorSeat: seat, position: MUSE_SEAT_ROLES[seat].position };
    if (input.targetSeat && input.targetSeat !== seat) {
      return {
        ...decision,
        status: "rejected",
        executorSeat: null,
        position: null,
        reason: `指定目标 ${input.targetSeat} 与路由规则冲突（应为 ${seat}），拒绝错席派发`,
      };
    }
    return decision;
  };
  if (input.kind === "store-operations") {
    const { store, ambiguous } = normalizeMuseStoreName(input.store);
    if (ambiguous.length) {
      return { ...base, status: "manual-required", reason: `「${input.store}」命中 ${ambiguous.join(" / ")} 两实体，须人工澄清分店，不得猜测` };
    }
    if (!store) {
      return { ...base, status: "manual-required", reason: input.store?.trim() ? `门店「${input.store}」未登记在按店路由表` : "按店经营必须明确门店" };
    }
    const route = MUSE_STORE_ROUTES.find((r) => r.store === store)!;
    const checks = [`下单前复核当前登录主体确为「${store}」对应门店`];
    return finish(route.seat, {
      store,
      requiresStoreReverification: route.seat === "02",
      reason: `${store} → ${route.seat} 席`,
      checks,
    });
  }
  if (input.kind === "coordination") {
    if (input.channel !== "06-independent-sidechat") {
      return { ...base, status: "rejected", reason: "06 统筹仅允许专用旁聊，主对话/群聊一律拒绝接管" };
    }
    return finish("06", { reason: "统筹任务仅限 06 专用旁聊" });
  }
  if (input.kind === "independent-review") {
    if (input.reviewedSeat === "03") {
      return { ...base, status: "rejected", reason: "独立主审不得复核自己产出的工单" };
    }
    return finish("03", { reason: "复核固定由 03 独立主审执行", checks: ["复核人须独立于产出席"] });
  }
  const seat = KIND_EXECUTOR[input.kind];
  if (!seat) return { ...base, status: "rejected", reason: `未知任务类型 ${String(input.kind)}` };
  return finish(seat, { reason: `${MUSE_SEAT_ROLES[seat].label}固定专席 ${seat}` });
}
/** 路由 + 席位可用性核验：执行席不就绪时降级为待人工，绝不另择席位。 */
export function validateMuseRoute(state: ManagerSnapshot, input: MuseRouteRequest): MuseRouteDecision {
  const decision = planMuseRoute(input);
  if (decision.status !== "routed" || !decision.executorSeat) return decision;
  const seat = analyzeMuseSeats(state)[decision.executorSeat];
  if (seat.status === "ready") return decision;
  return {
    ...decision,
    status: "manual-required",
    reason: `路由目标 ${decision.executorSeat} 席不就绪（${seat.reason}），须人工处理，系统不另择席位`,
  };
}

// ---------------- 工单草案（纯函数，接线处在 prism-office） ----------------
export interface MuseWorkOrderDraftArgs {
  title: string;
  content: string;
  sourceKind: "direct" | "group";
  groupId: string | null;
  account: AccountKey;
  workflowMode: string;
  rootMsgId: null;
  position: string;
}
export type MuseDraftResult =
  | { ok: true; args: MuseWorkOrderDraftArgs; token: string }
  | { ok: false; error: string };
function draftForEndpoint(
  seats: Record<MuseSeatId, MuseSeatAnalysis>,
  seat: MuseSeatId,
  build: (account: AccountKey) => MuseDraftResult
): MuseDraftResult {
  const analysis = seats[seat];
  if (analysis.status === "duplicate") return { ok: false, error: `${seat} 席端点重复，须人工澄清后才可派单` };
  if (analysis.status === "missing") return { ok: false, error: `${seat} 席无已登录账号，无法派单` };
  if (analysis.status === "offline") return { ok: false, error: `${seat} 席离线（${analysis.reason}），待人工恢复` };
  if (!analysis.endpoint) return { ok: false, error: `${seat} 席端点异常` };
  return build(analysis.endpoint.account);
}
/** 核销工单草案：token 按方向确定，重复点击由后端同内容去重兜底，不产生双张在途。 */
export function buildMuseVerificationWorkOrderDraft(
  state: ManagerSnapshot,
  input: { from: MuseSeatId; to: MuseSeatId }
): MuseDraftResult {
  if (!musePairGroupProbeAllowed(input.from, input.to)) {
    return { ok: false, error: "06 仅专用旁聊：涉 06 对子不提供自动核销单，请人工在 06 专用旁聊核对，系统不诱导入群" };
  }
  const seats = analyzeMuseSeats(state);
  const token = `F01WO-${input.from}${input.to}`;
  return draftForEndpoint(seats, input.to, (account) => {
    const shared = findMusePairGroup(state, input.from, input.to);
    if (!shared.group) {
      return {
        ok: false,
        error: shared.ambiguous
          ? `${input.from}↔${input.to} 有多个共同群，核销线程歧义，须人工选定，系统不猜测`
          : `${input.from}↔${input.to} 无唯一共同群，无法绑定核销线程；先人工建立唯一共同群`,
      };
    }
    return {
      ok: true,
      token,
      args: {
        title: `F01核销 ${input.from}→${input.to}`,
        content: [
          `PRISM-F01 probe=${token} lane=work-order from=${input.from} to=${input.to} kind=request`,
          `Muse 互联核销工单：请 ${input.to} 席（${MUSE_SEAT_ROLES[input.to].label}）在其专用通道回应 ${input.from} 席。`,
          `完成后两步缺一不可：1) 推进本单审结；2) 在本单所属群原样发送下一行作为独立回执（审结单本身不计核销）：`,
          `PRISM-F01 probe=${token} lane=work-order from=${input.from} to=${input.to} kind=ack`,
        ].join("\n"),
        sourceKind: "group",
        groupId: shared.group.id,
        account,
        workflowMode: "muse-f01-verify",
        rootMsgId: null,
        position: MUSE_SEAT_ROLES[input.to].position,
      },
    };
  });
}
export interface MuseRoutedDraftInput extends MuseRouteRequest {
  title: string;
  brief?: string;
}
/** 业务派单草案：先过 01 主路由与席位核验，再生成定向工单。拒绝/待人工一律不出单。 */
export function buildMuseRoutedWorkOrderDraft(state: ManagerSnapshot, input: MuseRoutedDraftInput): MuseDraftResult {
  const title = (input.title ?? "").trim();
  if (!title) return { ok: false, error: "请填写任务摘要" };
  const decision = validateMuseRoute(state, input);
  if (decision.status !== "routed" || !decision.executorSeat) {
    return { ok: false, error: `${decision.status === "rejected" ? "路由拒绝" : "待人工"}：${decision.reason}` };
  }
  const seats = analyzeMuseSeats(state);
  const seat = decision.executorSeat;
  return draftForEndpoint(seats, seat, (account) => ({
    ok: true,
    token: "",
    args: {
      title: title.slice(0, 60),
      content: [
        input.brief?.trim() || title,
        "",
        `PRISM-F01-ROUTE kind=${input.kind} entry=01 executor=${seat}${decision.store ? ` store=${decision.store}` : ""}${decision.requiresStoreReverification ? " reverify-store=required" : ""}`,
        ...decision.checks.map((c) => `核验：${c}`),
      ].join("\n"),
      sourceKind: "direct",
      groupId: null,
      account,
      workflowMode: "muse-f01-routed",
      rootMsgId: null,
      position: decision.position ?? MUSE_SEAT_ROLES[seat].position,
    },
  }));
}

// ---------------- 渲染 ----------------
function esc(text: unknown): string {
  return String(text ?? "").replace(/[&<>"']/g, (ch) =>
    ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === '"' ? "&quot;" : "&#39;");
}
const LANE_LABEL: Record<MuseLaneState, string> = {
  none: "无证据",
  unacknowledged: "已发未回",
  pending: "在途",
  verified: "已核销",
  "manual-required": "人工核对",
  duplicate: "重复",
  "wrong-seat": "错席",
  error: "异常",
};
const CONNECTION_LABEL: Record<MusePairConnection, string> = {
  "native-proven": "原生实证",
  unknown: "未知",
  offline: "离线",
  duplicate: "端点重复",
  missing: "缺席位",
};
export const MUSE_PAIR_OVERALL_LABEL: Record<MusePairOverall, string> = {
  offline: "离线",
  duplicate: "端点重复",
  missing: "缺席位",
  unknown: "未知·无证据",
  "wrong-seat": "错席",
  "duplicate-evidence": "重复证据",
  error: "异常",
  partial: "部分核销",
  verified: "双向已核销",
  "manual-required": "人工核对",
};
function laneCell(lane: MuseDirectionReconciliation): string {
  return `<span class="f01-lane f01-${esc(lane.state)}" title="${esc(lane.detail)}">${esc(LANE_LABEL[lane.state])}</span>`;
}
function seatStatusLabel(status: MuseSeatStatus): string {
  return status === "ready" ? "就绪" : status === "offline" ? "离线" : status === "duplicate" ? "重复" : "缺账号";
}
/** 连接中心完整面板：9 席状态 + 36 对分列核销 + 01 路由派单 + 官方入口/待人工说明。 */
export function renderMuseInterconnectPanel(state: ManagerSnapshot): string {
  const model = buildMuseInterconnectModel(state);
  const seatRows = MUSE_SEATS.map((seat) => {
    const analysis = model.seats[seat];
    const ep = analysis.endpoint;
    const localReady = ep && ep.source === "local" && endpointOnline(ep);
    const epDesc = analysis.endpoints.length
      ? analysis.endpoints
          .map((e) => `${esc(e.alias)}（${e.source === "local" ? "本机" : esc(e.hostDeviceName)}${endpointOnline(e) ? "" : "·离线"}）`)
          .join("、")
      : "—";
    return `<tr>
      <td><b>${seat}</b> ${esc(analysis.role.label)}<br><small>${esc(analysis.role.duty)}</small></td>
      <td><span class="f01-seat-${esc(analysis.status)}">${seatStatusLabel(analysis.status)}</span><br><small>${esc(analysis.reason)}</small></td>
      <td><small>${epDesc}</small></td>
      <td>${localReady ? `<button class="pr-btn ghost" data-muse-side="${esc(ep.account.uuid)}" type="button">独立旁聊</button>` : "<small>—</small>"}</td>
    </tr>`;
  }).join("");
  const pairRows = model.pairs.map((pair) => {
    const targetFw = model.seats[pair.b];
    const targetBw = model.seats[pair.a];
    const probeOk = musePairGroupProbeAllowed(pair.a, pair.b);
    const shared = findMusePairGroup(state, pair.a, pair.b);
    const threadOk = Boolean(shared.group);
    const fwOk = probeOk && threadOk && targetFw.status === "ready" && targetFw.endpoint?.source === "local";
    const bwOk = probeOk && threadOk && targetBw.status === "ready" && targetBw.endpoint?.source === "local";
    return `<tr>
      <td><b>${pair.a} ↔ ${pair.b}</b></td>
      <td>${esc(CONNECTION_LABEL[pair.connection])}</td>
      <td>${laneCell(pair.msgForward)}</td>
      <td>${laneCell(pair.msgBackward)}</td>
      <td>${laneCell(pair.woForward)}</td>
      <td>${laneCell(pair.woBackward)}</td>
      <td>${esc(MUSE_PAIR_OVERALL_LABEL[pair.overall])}</td>
      <td class="f01-ops">
        <button class="mini-btn" data-f01-verify-wo="${pair.a}|${pair.b}" type="button" ${fwOk ? "" : "disabled"}>工单→</button>
        <button class="mini-btn" data-f01-verify-wo="${pair.b}|${pair.a}" type="button" ${bwOk ? "" : "disabled"}>工单←</button>
        ${musePairGroupProbeAllowed(pair.a, pair.b)
          ? `<button class="mini-btn" data-f01-copy-probe="${pair.a}|${pair.b}" type="button">复制探针</button>`
          : "<small>06 仅专用旁聊，核销须人工</small>"}
        ${shared.group && musePairGroupProbeAllowed(pair.a, pair.b) ? `<button class="mini-btn" data-f01-open-pair-group="${esc(shared.group.id)}" type="button">进入同群</button>` : !musePairGroupProbeAllowed(pair.a, pair.b) ? "" : shared.ambiguous ? "<small>多群歧义</small>" : "<small>无共同群</small>"}
      </td>
    </tr>`;
  }).join("");
  const s = model.summary;
  return `<section class="pr-card f01-panel" data-f01-panel>
    <div class="po-row"><strong>Muse 九席互联核销</strong><span class="pr-spacer"></span>
      <button class="pr-btn ghost" data-f01-official type="button">打开 Muse 官方入口</button>
      <button class="pr-btn ghost" data-f01-refresh type="button">刷新核对</button></div>
    <small>席位就绪 ${s.seatsReady}/9 · 离线 ${s.seatsOffline} · 重复 ${s.seatsDuplicate} · 缺账号 ${s.seatsMissing}；36 对（${MUSE_AUTO_VERIFIABLE_PAIR_TOTAL} 对可自动核销，涉 06 ${MUSE_MANUAL_ONLY_PAIR_TOTAL} 对仅人工）中原生实证 ${s.pairsNativeProven}、未知·无证据 ${s.pairsUnknown}、人工核对 ${s.pairsManualRequired}、双向已核销 ${s.pairsVerified}、需人工 ${s.pairsAttention}。连接默认未知：双端在线不等于原生互通，须同线程有序 done 消息对实证。</small>
    <small><b>官方能力边界：</b>${esc(model.capability.note)} 配对关系人工在官方入口完成：<b>待人工</b>（${model.capability.unavailable.map(esc).join("；")}）。本系统不生成、不保存邀请链接。</small>
    <details><summary>01 主路由派单</summary>
      <div class="po-row">
        <input class="pr-input" data-f01-route-title maxlength="60" placeholder="任务摘要（必填）" />
        <select class="pr-input" data-f01-route-kind>
          <option value="store-operations">按店经营</option>
          <option value="independent-review">独立复核</option>
          <option value="visual-copy">图文封面</option>
          <option value="competitor-research">竞品选题</option>
          <option value="coordination">06 统筹（仅专用旁聊）</option>
          <option value="main-entry">01 主入口自办</option>
        </select>
        <input class="pr-input" data-f01-route-store maxlength="30" placeholder="门店（按店必填，PARTYKING 须带分店）" />
        <input class="pr-input" data-f01-route-seat maxlength="2" placeholder="指定席位（可空）" />
        <button class="pr-btn primary" data-f01-route-create type="button">按路由建单</button>
      </div>
      <small>路由纪律：01 统一入口；03 独立主审不审自己；06 仅专用旁聊；目标席不就绪或重复时待人工，绝不另择席位。</small>
    </details>
    <details open><summary>九席状态</summary>
      <table class="h48-table"><thead><tr><th>席位</th><th>状态</th><th>端点</th><th>操作</th></tr></thead><tbody>${seatRows}</tbody></table>
    </details>
    <details open><summary>36 对双向核销（消息/工单分列）</summary>
      <table class="h48-table"><thead><tr><th>对</th><th>连接</th><th>消息→</th><th>消息←</th><th>工单→</th><th>工单←</th><th>汇总</th><th>操作</th></tr></thead><tbody>${pairRows}</tbody></table>
      <small>消息核销：在双席位同群发送「复制探针」内容，对方原样回复 ack 行；请求与回执须同线程、done、回执严格晚于请求，缺一不计。工单核销：目标席完成核销单并审结，且须在本单所属群另发同 token 的 lane=work-order kind=ack 独立回执——审结单本身不算证据；跨线程、旧轮、错席和缺状态回执均不计。06 仅专用旁聊，其对子默认保持未知，核销须人工。离线/重复/错席一律入表待人工。</small>
    </details>
  </section>`;
}
/** 工单板内嵌的一行摘要，点击进连接中心看全表。 */
export function renderMuseInterconnectCompact(state: ManagerSnapshot): string {
  const model = buildMuseInterconnectModel(state);
  const s = model.summary;
  return `<div class="mcp-section-box">
    <div class="mcp-section-title">Muse 九席互联（01 主路由）</div>
    <div class="wx-task-filter-row"><small>席位就绪 ${s.seatsReady}/9 · 36 对（28 自动/8 人工）：原生实证 ${s.pairsNativeProven} · 未知·无证据 ${s.pairsUnknown} · 人工核对 ${s.pairsManualRequired} · 双向已核销 ${s.pairsVerified} · 需人工 ${s.pairsAttention}</small>
    <button class="mini-btn primary-text" data-desktop-tab="prism-connect" type="button">连接中心核对</button></div>
  </div>`;
}

// ---------------- 事件接线（连接中心面板；structural ctx，prism-office 传入 PrismUiCtx） ----------------
export interface MuseInterconnectCtx {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  getState(): ManagerSnapshot | null;
  setState(s: ManagerSnapshot): void;
  notice(msg: string): void;
  rerender(): void;
  openGroup(groupId: string): void;
}
function isFullSnapshot(v: unknown): v is ManagerSnapshot {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return Boolean(o.settings && typeof o.settings === "object" && Array.isArray(o.groupChats));
}
/**
 * 建单并回读：create_work_order 返回完整快照；同内容在途由后端去重。
 * 回读不到匹配工单时抛错提示人工核对，绝不假装成功或重复提交。
 */
export async function createMuseF01WorkOrder(
  ctx: MuseInterconnectCtx,
  draft: Extract<MuseDraftResult, { ok: true }>
): Promise<{ created: boolean; orderId: string }> {
  const beforeIds = new Set((ctx.getState()?.workOrders ?? []).map((o) => o.id));
  const signature = draft.token || `${draft.args.title}\n${draft.args.content}`;
  const result = await ctx.invoke<unknown>("create_work_order", {
    title: draft.args.title,
    content: draft.args.content,
    sourceKind: draft.args.sourceKind,
    groupId: draft.args.groupId,
    account: draft.args.account,
    workflowMode: draft.args.workflowMode,
    rootMsgId: draft.args.rootMsgId,
    position: draft.args.position,
  });
  if (isFullSnapshot(result)) ctx.setState(result);
  const after = ctx.getState();
  const match = (o: WorkOrder): boolean =>
    draft.token ? o.content.includes(draft.token) : `${o.title}\n${o.content}` === signature;
  const matches = (after?.workOrders ?? []).filter(match);
  if (!matches.length) {
    throw new Error("未读回新建工单，请在任务中心核对后再试，勿重复点击");
  }
  const fresh = matches.filter((o) => !beforeIds.has(o.id));
  return { created: fresh.length > 0, orderId: matches[matches.length - 1].id };
}
function probeToken(a: MuseSeatId, b: MuseSeatId): string {
  return `F01MSG-${a}${b}-${Date.now().toString(36)}`;
}
/** 绑定面板事件。可重复调用（幂等覆盖 onclick）；无面板时自然为零元素。 */
export function bindMuseInterconnectEvents(ctx: MuseInterconnectCtx): void {
  document.querySelectorAll<HTMLButtonElement>("[data-f01-official]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        await ctx.invoke("open_official_site", { providerId: "muse" });
        ctx.notice("已请求打开 Muse 官方入口；配对/联系人操作须人工完成，系统不代办");
      } catch (err) {
        ctx.notice(`打开官方入口失败：${err instanceof Error ? err.message : String(err)}`);
      }
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-f01-refresh]").forEach((btn) => {
    btn.onclick = () => ctx.rerender();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-f01-open-pair-group]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.f01OpenPairGroup;
      if (id) ctx.openGroup(id);
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-f01-copy-probe]").forEach((btn) => {
    btn.onclick = async () => {
      const [a, b] = (btn.dataset.f01CopyProbe ?? "").split("|") as MuseSeatId[];
      if (!a || !b) return;
      const { request } = buildMuseMessageProbe({ from: a, to: b, token: probeToken(a, b) });
      try {
        await navigator.clipboard.writeText(request);
        ctx.notice(`已复制 ${a}→${b} 消息探针：请到双席位同群发送，由 ${b} 席原样回复 ack 行`);
      } catch {
        ctx.notice("复制失败，请检查剪贴板权限后重试");
      }
    };
  });
  const create = async (btn: HTMLButtonElement, buildDraft: () => MuseDraftResult) => {
    if (btn.dataset.f01Busy) return;
    const draft = buildDraft();
    if (!draft.ok) {
      ctx.notice(draft.error);
      return;
    }
    btn.dataset.f01Busy = "1";
    btn.disabled = true;
    try {
      const result = await createMuseF01WorkOrder(ctx, draft);
      ctx.notice(result.created ? "核销/派单工单已创建并回读确认" : "已存在相同在途工单，未重复创建");
      ctx.rerender();
    } catch (err) {
      ctx.notice(err instanceof Error ? err.message : String(err));
    } finally {
      delete btn.dataset.f01Busy;
      btn.disabled = false;
    }
  };
  document.querySelectorAll<HTMLButtonElement>("[data-f01-verify-wo]").forEach((btn) => {
    btn.onclick = () => {
      const state = ctx.getState();
      if (!state) return;
      const [from, to] = (btn.dataset.f01VerifyWo ?? "").split("|") as MuseSeatId[];
      if (!from || !to) return;
      void create(btn, () => buildMuseVerificationWorkOrderDraft(state, { from, to }));
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-f01-route-create]").forEach((btn) => {
    btn.onclick = () => {
      const state = ctx.getState();
      const panel = btn.closest("[data-f01-panel]");
      if (!state || !panel) return;
      const val = (sel: string) => panel.querySelector<HTMLInputElement>(sel)?.value.trim() ?? "";
      const kind = (panel.querySelector<HTMLSelectElement>("[data-f01-route-kind]")?.value || "store-operations") as MuseDispatchKind;
      const targetSeat = val("[data-f01-route-seat]");
      void create(btn, () =>
        buildMuseRoutedWorkOrderDraft(state, {
          kind,
          store: val("[data-f01-route-store]") || undefined,
          targetSeat: targetSeat || undefined,
          channel: kind === "coordination" ? "06-independent-sidechat" : undefined,
          title: val("[data-f01-route-title]"),
        })
      );
    };
  });
}
