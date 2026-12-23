// PRISM 01 邮件协作单机械化台账（A00-R3-R2）。
// 此前邮件单只有内存 Map 与每会话最后一单持久化：多单丢失、跨重启去重
// 依赖执行代理自律、迟到/错单回执无机械匹配。本模块把台账机械化：
// - 多单按编号持久，跨重启完整恢复
// - 同编号同指纹迟到重复幂等去重；同编号异指纹错单明示冲突，禁静默覆盖
// - 回执严格按编号匹配，未知编号入孤儿记录诚实存证，禁错配
// - 两独立进程同步回放确定性合并，阶段单调不回退

export const MAIL_LEDGER_SCHEMA = "prism-mail-ledger-v1";

export type MailOrderStage = "draft" | "sent" | "replied";

export type MailOrderRecord = {
  id: string;
  muse: string;
  dot: string;
  follow: boolean;
  brief: string;
  stage: MailOrderStage;
  createdAt: number;
  sentAt?: number;
  repliedAt?: number;
  replyEvidence?: string;
  ownerKey: string;
  deviceId: string;
  uuid: string;
};

export type MailLedgerConflict = {
  orderId: string;
  keptBrief: string;
  rejectedBrief: string;
  at: number;
};

export type MailLedgerOrphan = {
  orderId: string;
  evidence: string;
  at: number;
};

export type MailLedger = {
  schema: typeof MAIL_LEDGER_SCHEMA;
  orders: MailOrderRecord[];
  orphans: MailLedgerOrphan[];
  conflicts: MailLedgerConflict[];
  updatedAt: number;
};

const ORDER_ID = /^PRISM-(CHAT|ART)-[A-F0-9]{8}-[A-F0-9]{4}$/;
const STAGE_RANK: Record<MailOrderStage, number> = { draft: 0, sent: 1, replied: 2 };

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function ms(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function fingerprint(record: Pick<MailOrderRecord, "id" | "muse" | "dot" | "brief">): string {
  return JSON.stringify([record.id, record.muse, record.dot, record.brief]);
}

export function validMailOrderRecord(raw: unknown): MailOrderRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = text(row.id);
  const muse = text(row.muse);
  const dot = text(row.dot);
  const brief = typeof row.brief === "string" ? row.brief : null;
  const createdAt = ms(row.createdAt);
  const ownerKey = text(row.ownerKey);
  const deviceId = text(row.deviceId);
  const uuid = text(row.uuid);
  if (!id || !ORDER_ID.test(id) || !muse || !dot || brief === null || createdAt === null || !ownerKey || !deviceId || !uuid) return null;
  const stage = row.stage;
  if (stage !== "draft" && stage !== "sent" && stage !== "replied") return null;
  const sentAt = row.sentAt === undefined ? undefined : ms(row.sentAt);
  if (row.sentAt !== undefined && sentAt == null) return null;
  const repliedAt = row.repliedAt === undefined ? undefined : ms(row.repliedAt);
  if (row.repliedAt !== undefined && repliedAt == null) return null;
  return {
    id,
    muse,
    dot,
    follow: row.follow === true,
    brief,
    stage,
    createdAt,
    ...(sentAt != null ? { sentAt } : {}),
    ...(repliedAt != null ? { repliedAt } : {}),
    ...(text(row.replyEvidence) ? { replyEvidence: String(row.replyEvidence) } : {}),
    ownerKey,
    deviceId,
    uuid,
  };
}

export function emptyMailLedger(now: number): MailLedger {
  return { schema: MAIL_LEDGER_SCHEMA, orders: [], orphans: [], conflicts: [], updatedAt: now };
}

// 同指纹合并：阶段单调取最远，证据取最早实证（首次发送/首次回复），
// 迟到回放的旧快照永远不得把已推进的状态拉回。
function mergeSameOrder(a: MailOrderRecord, b: MailOrderRecord): MailOrderRecord {
  const primary = STAGE_RANK[a.stage] >= STAGE_RANK[b.stage] ? a : b;
  const sentCandidates = [a.sentAt, b.sentAt].filter((v): v is number => v != null);
  const repliedCandidates = [a.repliedAt, b.repliedAt].filter((v): v is number => v != null);
  const evidence = [a, b]
    .filter((row) => row.replyEvidence)
    .sort((x, y) => (x.repliedAt ?? Number.MAX_SAFE_INTEGER) - (y.repliedAt ?? Number.MAX_SAFE_INTEGER))[0]?.replyEvidence;
  return {
    ...primary,
    createdAt: Math.min(a.createdAt, b.createdAt),
    ...(sentCandidates.length ? { sentAt: Math.min(...sentCandidates) } : {}),
    ...(repliedCandidates.length ? { repliedAt: Math.min(...repliedCandidates) } : {}),
    ...(evidence ? { replyEvidence: evidence } : primary.replyEvidence ? { replyEvidence: primary.replyEvidence } : {}),
    follow: primary.follow,
  };
}

export function upsertMailOrder(
  ledger: MailLedger,
  record: MailOrderRecord,
  now: number,
): { outcome: "added" | "dedup" | "conflict"; ledger: MailLedger } {
  const index = ledger.orders.findIndex((row) => row.id === record.id);
  if (index < 0) {
    return { outcome: "added", ledger: { ...ledger, orders: [...ledger.orders, { ...record }], updatedAt: now } };
  }
  const existing = ledger.orders[index];
  if (fingerprint(existing) !== fingerprint(record)) {
    // 错单：同编号异内容——明示冲突存证，原单一个字节都不覆盖
    const conflict: MailLedgerConflict = {
      orderId: record.id,
      keptBrief: existing.brief.slice(0, 120),
      rejectedBrief: record.brief.slice(0, 120),
      at: now,
    };
    const conflicts = ledger.conflicts.some((row) => row.orderId === record.id && row.rejectedBrief === conflict.rejectedBrief)
      ? ledger.conflicts
      : [...ledger.conflicts, conflict];
    return { outcome: "conflict", ledger: { ...ledger, conflicts, updatedAt: now } };
  }
  const merged = mergeSameOrder(existing, record);
  const orders = ledger.orders.slice();
  orders[index] = merged;
  return { outcome: "dedup", ledger: { ...ledger, orders, updatedAt: now } };
}

export function markMailOrderSent(
  ledger: MailLedger,
  orderId: string,
  now: number,
): { outcome: "sent" | "dedup" | "unknown"; ledger: MailLedger } {
  const index = ledger.orders.findIndex((row) => row.id === orderId);
  if (index < 0) return { outcome: "unknown", ledger };
  const existing = ledger.orders[index];
  if (STAGE_RANK[existing.stage] >= STAGE_RANK.sent) {
    return { outcome: "dedup", ledger };
  }
  const orders = ledger.orders.slice();
  orders[index] = { ...existing, stage: "sent", sentAt: existing.sentAt ?? now };
  return { outcome: "sent", ledger: { ...ledger, orders, updatedAt: now } };
}

export function matchMailReceipt(
  ledger: MailLedger,
  orderId: string,
  evidence: string,
  now: number,
): { outcome: "replied" | "dedup" | "orphaned"; ledger: MailLedger } {
  const index = ledger.orders.findIndex((row) => row.id === orderId);
  if (index < 0) {
    // 未知编号：诚实入孤儿记录，绝不错配到别的单；同编号孤儿幂等
    if (ledger.orphans.some((row) => row.orderId === orderId)) {
      return { outcome: "orphaned", ledger };
    }
    return {
      outcome: "orphaned",
      ledger: { ...ledger, orphans: [...ledger.orphans, { orderId, evidence: evidence.slice(0, 500), at: now }], updatedAt: now },
    };
  }
  const existing = ledger.orders[index];
  if (existing.stage === "replied") {
    return { outcome: "dedup", ledger };
  }
  const orders = ledger.orders.slice();
  orders[index] = { ...existing, stage: "replied", repliedAt: existing.repliedAt ?? now, replyEvidence: evidence.slice(0, 500) };
  return { outcome: "replied", ledger: { ...ledger, orders, updatedAt: now } };
}

// 两独立进程同步回放：按编号取并集，同指纹单调合并，异指纹确定性取舍并双方存证。
// 合并结果与参数顺序无关——冲突赢家由内容决定，不由谁先谁后决定。
export function mergeMailLedgers(a: MailLedger, b: MailLedger, now: number): { ledger: MailLedger } {
  const ids = [...new Set([...a.orders.map((row) => row.id), ...b.orders.map((row) => row.id)])].sort();
  const orders: MailOrderRecord[] = [];
  let conflicts: MailLedgerConflict[] = [];
  for (const id of ids) {
    const rows = [a, b].map((ledger) => ledger.orders.find((row) => row.id === id)).filter((row): row is MailOrderRecord => !!row);
    if (rows.length === 1) {
      orders.push({ ...rows[0] });
      continue;
    }
    const [x, y] = rows;
    if (fingerprint(x) === fingerprint(y)) {
      orders.push(mergeSameOrder(x, y));
      continue;
    }
    // 异指纹冲突：确定性赢家（createdAt 早者优先，并列则内容字典序），与进程顺序无关
    const winner = x.createdAt !== y.createdAt
      ? (x.createdAt < y.createdAt ? x : y)
      : (JSON.stringify(x) <= JSON.stringify(y) ? x : y);
    const loser = winner === x ? y : x;
    orders.push({ ...winner });
    conflicts = [...conflicts, {
      orderId: id,
      keptBrief: winner.brief.slice(0, 120),
      rejectedBrief: loser.brief.slice(0, 120),
      at: now,
    }];
  }
  const orphanKeys = new Set<string>();
  const orphans = [...a.orphans, ...b.orphans]
    .sort((x, y) => x.at - y.at || x.orderId.localeCompare(y.orderId))
    .filter((row) => {
      if (orphanKeys.has(row.orderId)) return false;
      orphanKeys.add(row.orderId);
      return true;
    });
  const conflictKeys = new Set<string>();
  const mergedConflicts = [...a.conflicts, ...b.conflicts, ...conflicts].filter((row) => {
    const key = `${row.orderId}|${row.rejectedBrief}`;
    if (conflictKeys.has(key)) return false;
    conflictKeys.add(key);
    return true;
  });
  return { ledger: { schema: MAIL_LEDGER_SCHEMA, orders, orphans, conflicts: mergedConflicts, updatedAt: now } };
}

const RECEIPT_ID = /PRISM-(?:CHAT|ART)-[A-F0-9]{8}-[A-F0-9]{4}/g;

// 扫描会话消息文本中的订单编号并机械化匹配回执。
// 迟到回复在重启后仍能落回持久台账；未知编号孤儿存证；重复扫描幂等。
export function scanMessagesForReceipts(
  ledger: MailLedger,
  messages: { id?: string; text: string; at?: number }[],
  now: number,
): { ledger: MailLedger; matched: string[] } {
  let current = ledger;
  const matched: string[] = [];
  const ordered = messages.slice().sort((x, y) => (x.at ?? 0) - (y.at ?? 0));
  for (const message of ordered) {
    if (!message || typeof message.text !== "string") continue;
    const ids = message.text.match(RECEIPT_ID);
    if (!ids) continue;
    for (const orderId of new Set(ids)) {
      const before = current.orders.find((row) => row.id === orderId);
      const result = matchMailReceipt(current, orderId, message.text, now);
      if (result.outcome === "replied" && before?.stage !== "replied") matched.push(orderId);
      current = result.ledger;
    }
  }
  return { ledger: current, matched };
}

function validOrphan(raw: unknown): MailLedgerOrphan | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const orderId = text(row.orderId);
  const at = ms(row.at);
  if (!orderId || at === null || typeof row.evidence !== "string") return null;
  return { orderId, evidence: row.evidence, at };
}

function validConflict(raw: unknown): MailLedgerConflict | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const orderId = text(row.orderId);
  const at = ms(row.at);
  if (!orderId || at === null || typeof row.keptBrief !== "string" || typeof row.rejectedBrief !== "string") return null;
  return { orderId, keptBrief: row.keptBrief, rejectedBrief: row.rejectedBrief, at };
}

export type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
};

export function readMailLedger(
  storage: StorageLike,
  key: string,
): { status: "empty" } | { status: "invalid"; reason: string } | { status: "rejected"; reason: string } | { status: "accepted"; ledger: MailLedger } {
  let rawText: string | null;
  try {
    rawText = storage.getItem(key);
  } catch {
    return { status: "invalid", reason: "邮件台账读取失败" };
  }
  if (rawText === null) return { status: "empty" };
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch {
    return { status: "invalid", reason: "邮件台账 JSON 无效" };
  }
  if (!raw || typeof raw !== "object" || (raw as Record<string, unknown>).schema !== MAIL_LEDGER_SCHEMA) {
    return { status: "rejected", reason: "邮件台账 schema 不符" };
  }
  const row = raw as Record<string, unknown>;
  if (!Array.isArray(row.orders) || row.orders.length > 2000) return { status: "rejected", reason: "邮件订单列表无效" };
  const orders: MailOrderRecord[] = [];
  const seen = new Set<string>();
  for (const entry of row.orders) {
    const record = validMailOrderRecord(entry);
    if (!record) return { status: "rejected", reason: "邮件订单字段无效" };
    if (seen.has(record.id)) return { status: "rejected", reason: "邮件订单编号重复" };
    seen.add(record.id);
    orders.push(record);
  }
  const orphans: MailLedgerOrphan[] = [];
  for (const entry of Array.isArray(row.orphans) ? row.orphans : []) {
    const orphan = validOrphan(entry);
    if (!orphan) return { status: "rejected", reason: "邮件孤儿回执字段无效" };
    orphans.push(orphan);
  }
  const conflicts: MailLedgerConflict[] = [];
  for (const entry of Array.isArray(row.conflicts) ? row.conflicts : []) {
    const conflict = validConflict(entry);
    if (!conflict) return { status: "rejected", reason: "邮件冲突记录字段无效" };
    conflicts.push(conflict);
  }
  return {
    status: "accepted",
    ledger: { schema: MAIL_LEDGER_SCHEMA, orders, orphans, conflicts, updatedAt: ms(row.updatedAt) ?? 0 },
  };
}

export function writeMailLedger(
  storage: StorageLike,
  key: string,
  ledger: MailLedger,
  now: number,
): { status: "accepted" } | { status: "rejected"; reason: string } {
  try {
    storage.setItem(key, JSON.stringify({ ...ledger, updatedAt: now }));
    return { status: "accepted" };
  } catch {
    return { status: "rejected", reason: "邮件台账持久化失败" };
  }
}

// 旧单槽迁移：prism:mail:1:…:last 只存最后一单——导入台账一次，幂等。
export function migrateLegacyMailSlot(
  storage: StorageLike,
  key: string,
  scope: { ownerKey: string; deviceId: string; uuid: string },
  now: number,
): { outcome: "migrated" | "dedup" | "empty" | "invalid"; ledger: MailLedger } {
  const loaded = readMailLedger(storage, key);
  let ledger = loaded.status === "accepted" ? loaded.ledger : emptyMailLedger(now);
  let raw: { id?: unknown; muse?: unknown; dot?: unknown; stage?: unknown } | null = null;
  try {
    raw = JSON.parse(storage.getItem(key + ":last") || "null");
  } catch {
    raw = null;
  }
  if (!raw || typeof raw.id !== "string" || !ORDER_ID.test(raw.id)) {
    return { outcome: raw ? "invalid" : "empty", ledger };
  }
  if (ledger.orders.some((row) => row.id === raw.id)) {
    return { outcome: "dedup", ledger };
  }
  const record = validMailOrderRecord({
    id: raw.id,
    muse: typeof raw.muse === "string" ? raw.muse : "unknown@muse.ai",
    dot: typeof raw.dot === "string" ? raw.dot : "unknown@dotmail.com",
    follow: false,
    brief: "",
    stage: raw.stage === "sent" ? "sent" : "draft",
    createdAt: now,
    sentAt: raw.stage === "sent" ? now : undefined,
    ...scope,
  });
  if (!record) return { outcome: "invalid", ledger };
  ledger = { ...ledger, orders: [...ledger.orders, record], updatedAt: now };
  writeMailLedger(storage, key, ledger, now);
  return { outcome: "migrated", ledger };
}
