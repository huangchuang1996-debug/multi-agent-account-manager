// 跨设备登录证据分层（登录同步优先单）。
// 纪律：每设备每席状态只由本端证据链决定——源机已登录绝不延伸为目标机已登录；
// 可用判定须全链：目录登记+心跳新鲜+本端可用自报+同席身份匹配+只读验证成功+
// 无在后撤销。撤销后旧回执不得复权；身份切换使此前验证失效；同名异号绝不串用；
// 断线/证据过期标待核。事件可离线重放、幂等合并——跨端一致视图，不作实机通过冒充。

export type SeatAccountKey = { providerId: string; uuid: string };

export type SeatDirectoryInput = {
  account: SeatAccountKey;
  alias: string;
  available: boolean;
  positions?: string[];
  memberNames?: string[];
  hostDeviceId: string;
  hostDeviceName?: string;
  updatedAtMs: number;
};

export type SeatLoginEvent = {
  id: string;
  kind: "directory" | "seat_identity" | "identity" | "verification" | "revoke";
  deviceId: string;
  account: SeatAccountKey;
  atMs: number;
  payload: Record<string, unknown>;
};

export type SeatLoginState =
  | "absent"               // 无任何目录登记
  | "directory_only"       // 只看到目录
  | "stale"                // 心跳/证据过期——待核
  | "auth_pending"         // 跨设备授权待确认（身份或验证未齐）
  | "identity_unknown"     // 目标身份未知
  | "mismatch"             // 同名异号/身份不匹配——绝不操作
  | "revoked"              // 已撤销——旧回执不得复权
  | "unavailable_local"    // 本端自报未登录/不可用
  | "verified";            // 全链通过——实测可用（证据级，非实机验收）

export type SeatLoginVerdict = {
  state: SeatLoginState;
  usable: boolean;
  reason: string;
  evidenceAtMs: number;
};

type StorageLike = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem?(k: string): void };

const SCHEMA = "prism-seat-login-evidence-v1";
// 心跳/证据新鲜度窗：与席位目录宿主在线判定同量级（10 分钟）
export const SEAT_LOGIN_EVIDENCE_FRESH_MS = 10 * 60 * 1000;
// 只读验证证据有效期：超过即待核，不拿过期验证冒充可用
export const SEAT_LOGIN_VERIFICATION_FRESH_MS = 30 * 60 * 1000;

/** 证据账本存储键派生（同一同步部署一个逻辑组；跨设备事件经同步服务回放合并到同键）。 */
export function evidenceLedgerKey(groupKey: string) {
  return String(groupKey || "default-sync-group");
}

/** 真实同步组键派生——与 rust 入站落地同规则：`serverUrl:userId`。
 * 未登录官方同步服务（无设备授权层）返回 null——证据层不激活,绝不退化为固定组冒充隔离。 */
export function syncGroupKeyFromCloudAccount(cloudAccount?: { loggedIn?: boolean; serverUrl?: string; userId?: string } | null): string | null {
  if (!cloudAccount || cloudAccount.loggedIn !== true) return null;
  const url = String(cloudAccount.serverUrl ?? "").trim();
  const uid = String(cloudAccount.userId ?? "").trim();
  if (!url || !uid) return null;
  return `${url}:${uid}`;
}

/** 入站收件箱条目形状(rust 落地时包接收组键)。 */
export type SeatLoginInboxEntry = {
  groupKey?: string;
  receivedAtMs?: number;
  event?: SeatLoginEvent;
};

/** 入站合并:只把属于指定组的事件合入该组账本——切组迟件不串组。
 * 返回新合入事件数(幂等:已存在事件 id 不重复计)。 */
export function applyInboxEntries(storage: StorageLike, groupKey: string, entries: SeatLoginInboxEntry[]): number {
  let applied = 0;
  for (const entry of entries ?? []) {
    if (!entry || typeof entry !== "object" || !entry.event) continue;
    if (String(entry.groupKey ?? "") !== groupKey) continue; // 组隔离:非本组事件不落本组账本
    if (applyEvent(storage, groupKey, entry.event)) applied += 1;
  }
  return applied;
}

function storeKey(groupKey: string) {
  return `prism:seat-login-evidence:v1:${groupKey}`;
}

function seatId(account: SeatAccountKey) {
  return `${account.providerId}/${account.uuid}`;
}

function eventId(kind: string, deviceId: string, account: SeatAccountKey, atMs: number, extra = "") {
  return `${kind}|${deviceId}|${seatId(account)}|${atMs}|${extra}`;
}

function readLedger(storage: StorageLike, groupKey: string): { events: SeatLoginEvent[] } {
  try {
    const raw = storage.getItem(storeKey(groupKey));
    if (!raw) return { events: [] };
    const parsed = JSON.parse(raw);
    if (parsed?.schema !== SCHEMA || !Array.isArray(parsed.events)) return { events: [] };
    return { events: parsed.events.filter((e: unknown) => !!e && typeof e === "object") };
  } catch {
    return { events: [] };
  }
}

function writeLedger(storage: StorageLike, groupKey: string, events: SeatLoginEvent[]) {
  storage.setItem(storeKey(groupKey), JSON.stringify({ schema: SCHEMA, events, updatedAtMs: Date.now() }));
}

function appendEvent(storage: StorageLike, groupKey: string, ev: SeatLoginEvent) {
  const ledger = readLedger(storage, groupKey);
  if (ledger.events.some((e) => e.id === ev.id)) return false; // 幂等：同 id 不重复
  ledger.events.push(ev);
  writeLedger(storage, groupKey, ledger.events);
  return true;
}

function validAccount(account: unknown): account is SeatAccountKey {
  return !!account && typeof account === "object"
    && typeof (account as SeatAccountKey).providerId === "string"
    && typeof (account as SeatAccountKey).uuid === "string"
    && !!(account as SeatAccountKey).uuid;
}

// ---------- 写入端（本端证据产生） ----------

export function upsertDirectoryEntry(storage: StorageLike, groupKey: string, entry: SeatDirectoryInput, atMs: number) {
  if (!validAccount(entry.account) || !entry.hostDeviceId) return false;
  return appendEvent(storage, groupKey, {
    id: eventId("directory", entry.hostDeviceId, entry.account, atMs),
    kind: "directory",
    deviceId: entry.hostDeviceId,
    account: entry.account,
    atMs,
    payload: {
      alias: String(entry.alias ?? ""),
      available: entry.available === true,
      positions: Array.isArray(entry.positions) ? entry.positions : [],
      memberNames: Array.isArray(entry.memberNames) ? entry.memberNames : [],
      hostDeviceName: String(entry.hostDeviceName ?? entry.hostDeviceId),
      updatedAtMs: Number.isSafeInteger(entry.updatedAtMs) ? entry.updatedAtMs : atMs,
    },
  });
}

export function registerSeatIdentity(storage: StorageLike, groupKey: string, input: { account: SeatAccountKey; expectedIdentityFp: string; atMs: number; deviceId?: string }) {
  if (!validAccount(input.account) || !input.expectedIdentityFp) return false;
  const deviceId = input.deviceId ?? "seat-registry";
  return appendEvent(storage, groupKey, {
    id: eventId("seat_identity", deviceId, input.account, input.atMs, input.expectedIdentityFp),
    kind: "seat_identity",
    deviceId,
    account: input.account,
    atMs: input.atMs,
    payload: { expectedIdentityFp: input.expectedIdentityFp },
  });
}

export function attestIdentity(storage: StorageLike, groupKey: string, input: { deviceId: string; account: SeatAccountKey; identityFp: string; atMs: number }) {
  if (!validAccount(input.account) || !input.deviceId || !input.identityFp) return false;
  return appendEvent(storage, groupKey, {
    id: eventId("identity", input.deviceId, input.account, input.atMs, input.identityFp),
    kind: "identity",
    deviceId: input.deviceId,
    account: input.account,
    atMs: input.atMs,
    payload: { identityFp: input.identityFp },
  });
}

// no-manual-PASS 纪律：验证证据必须声明来源且只接受 readback（真实只读回读产生）。
// 手工勾选/人工填写/未知来源的"通过"一律拒收——授权可用性不许由人工声明冒充。
export type VerificationOrigin = "readback" | "manual" | "unknown";

export function attestVerification(storage: StorageLike, groupKey: string, input: { deviceId: string; account: SeatAccountKey; verifierSeat: string; result: "pass" | "fail"; atMs: number; origin?: VerificationOrigin; evidenceDetail?: string }) {
  if (!validAccount(input.account) || !input.deviceId || (input.result !== "pass" && input.result !== "fail")) return false;
  if (input.origin !== "readback") return false; // 手工/未声明来源的验证不入证
  return appendEvent(storage, groupKey, {
    id: eventId("verification", input.deviceId, input.account, input.atMs, input.verifierSeat),
    kind: "verification",
    deviceId: input.deviceId,
    account: input.account,
    atMs: input.atMs,
    payload: {
      verifierSeat: String(input.verifierSeat ?? ""),
      result: input.result,
      origin: input.origin,
      evidenceDetail: String(input.evidenceDetail ?? "").slice(0, 200),
    },
  });
}

// 撤销可由本人在任意设备发起、针对任意目标设备——revokerDeviceId 记发起设备。
// 跨设备回放时 rust 信封校验：attest 类事件 deviceId 必须等于信封设备（自证不可代签）；
// revoke 事件的 revokerDeviceId 必须等于信封设备（撤销者必须是真实发起端）。
export function revokeSeatAuthorization(storage: StorageLike, groupKey: string, input: { deviceId: string; account: SeatAccountKey; atMs: number; reason?: string; revokerDeviceId?: string }) {
  if (!validAccount(input.account) || !input.deviceId) return false;
  const revoker = String(input.revokerDeviceId ?? input.deviceId).slice(0, 120);
  return appendEvent(storage, groupKey, {
    id: eventId("revoke", input.deviceId, input.account, input.atMs, revoker),
    kind: "revoke",
    deviceId: input.deviceId,
    account: input.account,
    atMs: input.atMs,
    payload: { reason: String(input.reason ?? "").slice(0, 180), revokerDeviceId: revoker },
  });
}

// ---------- 同步端（事件导出/重放） ----------

export function exportEvents(storage: StorageLike, groupKey: string): SeatLoginEvent[] {
  return readLedger(storage, groupKey).events.slice().sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id));
}

export function applyEvent(storage: StorageLike, groupKey: string, ev: SeatLoginEvent): boolean {
  if (!ev || typeof ev !== "object" || !ev.id || !ev.kind || !validAccount(ev.account) || !Number.isSafeInteger(ev.atMs)) return false;
  if (!["directory", "seat_identity", "identity", "verification", "revoke"].includes(ev.kind)) return false;
  return appendEvent(storage, groupKey, {
    id: String(ev.id),
    kind: ev.kind,
    deviceId: String(ev.deviceId ?? ""),
    account: ev.account,
    atMs: ev.atMs,
    payload: ev.payload && typeof ev.payload === "object" ? { ...ev.payload } : {},
  });
}

// ---------- 判定端（每设备每席） ----------

export function evaluateSeatLogin(storage: StorageLike, groupKey: string, account: SeatAccountKey, deviceId: string, now: number): SeatLoginVerdict {
  const events = readLedger(storage, groupKey).events
    .filter((e) => seatId(e.account) === seatId(account))
    .sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id));

  const dirEvents = events.filter((e) => e.kind === "directory" && e.deviceId === deviceId);
  const dir = dirEvents[dirEvents.length - 1];
  const none: SeatLoginVerdict = { state: "absent", usable: false, reason: "本端无该席位目录登记——目标身份未知", evidenceAtMs: 0 };
  if (!dir) {
    // 他端登记存在也不延伸——明确区分「看到目录（他端）」与「本端缺席」
    const foreign = events.some((e) => e.kind === "directory");
    return foreign
      ? { state: "identity_unknown", usable: false, reason: "仅见他端目录；本端无登记，目标身份未知——他端已登录不等于本端已登录", evidenceAtMs: 0 }
      : none;
  }

  const dirUpdatedAt = Number(dir.payload?.updatedAtMs ?? dir.atMs) || dir.atMs;
  if (now - dirUpdatedAt > SEAT_LOGIN_EVIDENCE_FRESH_MS) {
    return { state: "stale", usable: false, reason: "心跳/证据过期，标待核；不拿陈旧证据冒充可用", evidenceAtMs: dirUpdatedAt };
  }

  // 撤销因果（撤销优先判定）：最新撤销之后的证据才算数；旧回执一律不得复权。
  // 撤销在后且撤销后未重建全链——状态钉 revoked，不得退化为未知而淡化事实。
  const revokes = events.filter((e) => e.kind === "revoke" && e.deviceId === deviceId);
  const lastRevoke = revokes[revokes.length - 1];
  const revokeAt = lastRevoke?.atMs ?? 0;

  const causal = events.filter((e) => e.atMs > revokeAt);
  const identities = causal.filter((e) => e.kind === "identity" && e.deviceId === deviceId);
  const lastIdentity = identities[identities.length - 1];
  const verifications = causal.filter((e) => e.kind === "verification" && e.deviceId === deviceId);
  const revokedHeadroom = lastRevoke
    ? {
        ...{ state: "revoked" as const, usable: false },
        reason: `已撤销（${String(lastRevoke.payload?.reason ?? "本人撤销")}）：旧端旧回执不得复权，须重新授权与验证`,
        evidenceAtMs: lastRevoke.atMs,
      }
    : null;

  const seatRegs = events.filter((e) => e.kind === "seat_identity");
  const seatReg = seatRegs[seatRegs.length - 1];
  const expectedFp = seatReg ? String(seatReg.payload?.expectedIdentityFp ?? "") : "";

  const base = { evidenceAtMs: Math.max(dirUpdatedAt, lastIdentity?.atMs ?? 0, ...verifications.map((v) => v.atMs), 0) };

  // 身份核验：登记期望指纹在册时，本端观测指纹必须一致——同名异号绝不操作
  if (lastIdentity && expectedFp && String(lastIdentity.payload?.identityFp) !== expectedFp) {
    return { ...base, state: "mismatch", usable: false, reason: "身份不匹配（同名异号）：本端观测身份与席位登记身份不一致，绝不操作" };
  }

  if (dir.payload?.available !== true) {
    // 只看得到目录：本端自报未登录/不可用——既非独立登录更非授权可用
    if (revokedHeadroom) return revokedHeadroom;
    return { ...base, state: "directory_only", usable: false, reason: "只看到目录：本端自报未登录/不可用；独立登录缺失，跨设备授权无从核验" };
  }

  if (!lastIdentity) {
    // 有本端登录自报但无身份证据——已有本地独立登录≠授权可用，目标身份未知
    if (revokedHeadroom) return revokedHeadroom;
    return { ...base, state: "identity_unknown", usable: false, reason: "已有本地登录自报，但目标身份未知：本端无平台身份回读证据，跨设备授权待确认" };
  }

  // 身份切换失效：只有与当前身份同时或之后的验证才有效
  const identityAt = lastIdentity.atMs;
  const passVerification = verifications
    .filter((v) => v.payload?.result === "pass" && v.payload?.origin === "readback" && v.atMs >= identityAt)
    .sort((a, b) => b.atMs - a.atMs)[0];

  if (!passVerification) {
    if (revokedHeadroom) return revokedHeadroom;
    return { ...base, state: "auth_pending", usable: false, reason: "跨设备授权待确认：身份已在册，只读验证未通过或未进行" };
  }

  if (now - passVerification.atMs > SEAT_LOGIN_VERIFICATION_FRESH_MS) {
    return { ...base, state: "stale", usable: false, reason: "只读验证证据过期，标待核；需重新验证，不拿过期结果冒充可用" };
  }

  if (lastRevoke && passVerification.atMs < lastRevoke.atMs) {
    return { ...base, state: "revoked", usable: false, reason: "撤销在后：旧回执不得复权" };
  }

  if (lastRevoke && revokeAt >= identityAt && !identities.some((e) => e.atMs > revokeAt)) {
    return { ...base, state: "revoked", usable: false, reason: `已撤销（${String(lastRevoke.payload?.reason ?? "本人撤销")}）：须重新授权与验证` };
  }

  return {
    ...base,
    state: "verified",
    usable: true,
    reason: "证据链齐备：目录在册+心跳新鲜+本端可用+身份匹配+只读验证通过（证据级结论，实机验收另算）",
  };
}

// 席位全设备概览——界面用：每台设备独立判定，绝不互相延伸
export function evaluateSeatAcrossDevices(storage: StorageLike, groupKey: string, account: SeatAccountKey, deviceIds: string[], now: number) {
  return deviceIds.map((deviceId) => ({ deviceId, ...evaluateSeatLogin(storage, groupKey, account, deviceId, now) }));
}
