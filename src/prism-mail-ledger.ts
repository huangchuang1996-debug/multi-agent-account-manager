// PRISM 01 邮件协作单机械化台账（A00-R3-R2）。
// 此前邮件单只有内存 Map 与每会话最后一单持久化：多单丢失、跨重启去重
// 依赖执行代理自律、迟到/错单回执无机械匹配。本模块把台账机械化：
// - 多单按编号持久，跨重启完整恢复
// - 同编号同指纹迟到重复幂等去重；同编号异指纹错单明示冲突，禁静默覆盖
// - 回执严格按编号匹配，未知编号入孤儿记录诚实存证，禁错配
// - 两独立进程同步回放确定性合并，阶段单调不回退

export const MAIL_LEDGER_SCHEMA = "prism-mail-ledger-v1";

// A00-R4-1224 退修项2:阶段细分——sent 诚实语义为「已提交 01」(非邮箱已发);
// sent_confirmed 为 01 回执确认邮件已发出;replied 为收到回件。单调不回退。
export type MailOrderStage = "draft" | "sent" | "sent_confirmed" | "replied";

// A00-R4 项3:原图附件双向机械化——附件元数据随单持久化,hash 与订单号双绑定。
// 纪律:附件不许脱离订单独立存在;同 hash 同方向幂等;回执侧附件(in)与
// 发出侧附件(out)分列,互不冒充。
export type MailOrderAttachment = {
  direction: "out" | "in";
  /** 原图内容 hash——脱敏核验锚点,绝不记明文路径当证据 */
  hash: string;
  /** 绑定订单号——附件不得跨单挪用 */
  orderRef: string;
  byteSize?: number;
  addedAt: number;
};

/** A00-R4-1224-0347:有序轮次——同一公开单号与邮件主题下的追问机械化。
 * 每轮独立阶段/证据/失败史;回执按时间窗归属唯一轮次,前轮回复不覆盖,
 * 重扫前轮回执不能替后轮完成。轮次号为订单内 1-based 递增,并合时按号对齐。 */
export type MailOrderRound = {
  round: number;
  brief: string;
  stage: MailOrderStage;
  createdAt: number;
  sentAt?: number;
  sentConfirmedAt?: number;
  sendConfirmEvidence?: string;
  repliedAt?: number;
  replyEvidence?: string;
  /** 中间态回执存证(轮内幂等)——轮 replied 后自然转已解决,不再报待核 */
  pendingEvidence?: string[];
  sendFailures?: { at: number; reason: string }[];
};

export type MailOrderRecord = {
  id: string;
  muse: string;
  dot: string;
  follow: boolean;
  brief: string;
  stage: MailOrderStage;
  createdAt: number;
  sentAt?: number;
  sentConfirmedAt?: number;
  sendConfirmEvidence?: string;
  repliedAt?: number;
  replyEvidence?: string;
  ownerKey: string;
  deviceId: string;
  uuid: string;
  attachments?: MailOrderAttachment[];
  /** 失败重试机械化:发送失败次数与最近失败原因——重试不抹掉失败事实 */
  sendFailures?: { at: number; reason: string }[];
  /** 有序轮次(0347)——缺省视为单轮(顶层字段即轮次1投影),兼容旧台账。
   * 有 rounds 时顶层 stage/repliedAt/replyEvidence 等为最新轮投影,轮次为真相源。 */
  rounds?: MailOrderRound[];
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
const STAGE_RANK: Record<MailOrderStage, number> = { draft: 0, sent: 1, sent_confirmed: 2, replied: 3 };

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
  if (stage !== "draft" && stage !== "sent" && stage !== "sent_confirmed" && stage !== "replied") return null;
  const sentAt = row.sentAt === undefined ? undefined : ms(row.sentAt);
  if (row.sentAt !== undefined && sentAt == null) return null;
  const repliedAt = row.repliedAt === undefined ? undefined : ms(row.repliedAt);
  if (row.repliedAt !== undefined && repliedAt == null) return null;
  const sentConfirmedAt = row.sentConfirmedAt === undefined ? undefined : ms(row.sentConfirmedAt);
  if (row.sentConfirmedAt !== undefined && sentConfirmedAt == null) return null;
  const attachments = validAttachments(row.attachments);
  if (row.attachments !== undefined && !attachments) return null;
  const sendFailures = validSendFailures(row.sendFailures);
  if (row.sendFailures !== undefined && !sendFailures) return null;
  // 0347:轮次宽容校验——逐轮验证形状,畸形轮丢弃;全部畸形则回退单轮兼容(顶层投影)
  let rounds: MailOrderRound[] | undefined;
  if (Array.isArray(row.rounds)) {
    const valid: MailOrderRound[] = [];
    for (const raw2 of row.rounds) {
      if (!raw2 || typeof raw2 !== "object") continue;
      const rr = raw2 as Record<string, unknown>;
      const roundNo = typeof rr.round === "number" && Number.isInteger(rr.round) && rr.round >= 1 ? rr.round : null;
      const rbrief = typeof rr.brief === "string" ? rr.brief : null;
      const rcreated = ms(rr.createdAt);
      const rstage = rr.stage;
      if (roundNo === null || rbrief === null || rcreated === null) continue;
      if (rstage !== "draft" && rstage !== "sent" && rstage !== "sent_confirmed" && rstage !== "replied") continue;
      const rfailures = validSendFailures(rr.sendFailures);
      const rpend = Array.isArray(rr.pendingEvidence) ? rr.pendingEvidence.filter((x): x is string => typeof x === "string") : undefined;
      valid.push({
        round: roundNo,
        brief: rbrief,
        stage: rstage,
        createdAt: rcreated,
        ...(ms(rr.sentAt) != null ? { sentAt: ms(rr.sentAt)! } : {}),
        ...(ms(rr.sentConfirmedAt) != null ? { sentConfirmedAt: ms(rr.sentConfirmedAt)! } : {}),
        ...(text(rr.sendConfirmEvidence) ? { sendConfirmEvidence: String(rr.sendConfirmEvidence) } : {}),
        ...(ms(rr.repliedAt) != null ? { repliedAt: ms(rr.repliedAt)! } : {}),
        ...(text(rr.replyEvidence) ? { replyEvidence: String(rr.replyEvidence) } : {}),
        ...(rpend?.length ? { pendingEvidence: rpend } : {}),
        ...(rfailures?.length ? { sendFailures: rfailures } : {}),
      });
    }
    if (valid.length) rounds = valid.sort((x, y) => x.round - y.round);
  }
  return {
    id,
    muse,
    dot,
    follow: row.follow === true,
    brief,
    stage,
    createdAt,
    ...(sentAt != null ? { sentAt } : {}),
    ...(sentConfirmedAt != null ? { sentConfirmedAt } : {}),
    ...(text(row.sendConfirmEvidence) ? { sendConfirmEvidence: String(row.sendConfirmEvidence) } : {}),
    ...(repliedAt != null ? { repliedAt } : {}),
    ...(text(row.replyEvidence) ? { replyEvidence: String(row.replyEvidence) } : {}),
    ownerKey,
    deviceId,
    uuid,
    ...(attachments?.length ? { attachments } : {}),
    ...(sendFailures?.length ? { sendFailures } : {}),
    ...(rounds?.length ? { rounds } : {}),
  };
}

function validAttachments(raw: unknown): MailOrderAttachment[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out: MailOrderAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const row = item as Record<string, unknown>;
    const direction = row.direction;
    const hash = text(row.hash);
    const orderRef = text(row.orderRef);
    const addedAt = ms(row.addedAt);
    if ((direction !== "out" && direction !== "in") || !hash || !orderRef || addedAt === null) return null;
    const byteSize = row.byteSize === undefined ? undefined : ms(row.byteSize);
    if (row.byteSize !== undefined && byteSize == null) return null;
    out.push({ direction, hash, orderRef, addedAt, ...(byteSize != null ? { byteSize } : {}) });
  }
  return out;
}

function validSendFailures(raw: unknown): { at: number; reason: string }[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out: { at: number; reason: string }[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const row = item as Record<string, unknown>;
    const at = ms(row.at);
    const reason = typeof row.reason === "string" ? row.reason : null;
    if (at === null || reason === null) return null;
    out.push({ at, reason: reason.slice(0, 300) });
  }
  return out;
}

// ============ A00-R4-1224-0347 轮次机辅助层 ============
/** 归一化轮次:无 rounds 旧记录合成单轮(顶层字段即轮次1投影),兼容旧台账。 */
export function roundsOfOrder(record: MailOrderRecord): MailOrderRound[] {
  if (record.rounds && record.rounds.length) {
    return record.rounds.slice().sort((x, y) => x.round - y.round);
  }
  return [{
    round: 1,
    brief: record.brief,
    stage: record.stage,
    createdAt: record.createdAt,
    ...(record.sentAt != null ? { sentAt: record.sentAt } : {}),
    ...(record.sentConfirmedAt != null ? { sentConfirmedAt: record.sentConfirmedAt } : {}),
    ...(record.sendConfirmEvidence ? { sendConfirmEvidence: record.sendConfirmEvidence } : {}),
    ...(record.repliedAt != null ? { repliedAt: record.repliedAt } : {}),
    ...(record.replyEvidence ? { replyEvidence: record.replyEvidence } : {}),
    ...(record.sendFailures?.length ? { sendFailures: record.sendFailures } : {}),
  }];
}

/** 最新轮(当前活跃轮)。 */
export function activeRoundOf(record: MailOrderRecord): MailOrderRound {
  const rounds = roundsOfOrder(record);
  return rounds[rounds.length - 1];
}

/** 回执时间窗归属:at 落入「createdAt<=at 的最后一轮」——前轮回执不能替后轮完成,
 * 重扫历史消息时旧回执自然归属旧轮(dedup 幂等),不影响当前轮。 */
export function roundForReceiptAt(record: MailOrderRecord, at: number): MailOrderRound {
  const rounds = roundsOfOrder(record);
  let chosen = rounds[0];
  for (const round of rounds) {
    if (round.createdAt <= at) chosen = round;
  }
  return chosen;
}

/** 轮内字段更新后重投影顶层——顶层 stage/repliedAt 等永远是最新轮投影,保持既有消费兼容。 */
function projectLatestRound(record: MailOrderRecord, rounds: MailOrderRound[]): MailOrderRecord {
  const sorted = rounds.slice().sort((x, y) => x.round - y.round);
  const latest = sorted[sorted.length - 1];
  return {
    ...record,
    stage: latest.stage,
    ...(latest.sentAt != null ? { sentAt: latest.sentAt } : {}),
    ...(latest.sentConfirmedAt != null ? { sentConfirmedAt: latest.sentConfirmedAt } : {}),
    ...(latest.sendConfirmEvidence ? { sendConfirmEvidence: latest.sendConfirmEvidence } : {}),
    ...(latest.repliedAt != null ? { repliedAt: latest.repliedAt } : {}),
    ...(latest.replyEvidence ? { replyEvidence: latest.replyEvidence } : { replyEvidence: undefined }),
    ...(latest.sendFailures?.length ? { sendFailures: latest.sendFailures } : {}),
    rounds: sorted,
  };
}

function mergeRounds(a: MailOrderRound[], b: MailOrderRound[]): MailOrderRound[] {
  const byNo = new Map<number, MailOrderRound>();
  for (const round of [...a, ...b]) {
    const existing = byNo.get(round.round);
    if (!existing) {
      byNo.set(round.round, { ...round });
      continue;
    }
    // 同轮确定性合并:阶段取高;时间取早;证据取先达(时间序);失败史/存证并集幂等
    const primary = STAGE_RANK[existing.stage] >= STAGE_RANK[round.stage] ? existing : round;
    const sentCandidates = [existing.sentAt, round.sentAt].filter((v): v is number => v != null);
    const repliedCandidates = [existing.repliedAt, round.repliedAt].filter((v): v is number => v != null);
    const confirmedCandidates = [existing.sentConfirmedAt, round.sentConfirmedAt].filter((v): v is number => v != null);
    const evidences = [existing, round]
      .filter((row) => row.replyEvidence)
      .sort((x, y) => (x.repliedAt ?? Number.MAX_SAFE_INTEGER) - (y.repliedAt ?? Number.MAX_SAFE_INTEGER));
    const pendingSet = [...new Set([...(existing.pendingEvidence ?? []), ...(round.pendingEvidence ?? [])])];
    const failures = mergeSendFailures(existing.sendFailures ?? [], round.sendFailures ?? []);
    byNo.set(round.round, {
      ...primary,
      createdAt: Math.min(existing.createdAt, round.createdAt),
      ...(sentCandidates.length ? { sentAt: Math.min(...sentCandidates) } : {}),
      ...(confirmedCandidates.length ? { sentConfirmedAt: Math.min(...confirmedCandidates) } : {}),
      ...(evidences.length ? { replyEvidence: evidences[0].replyEvidence, repliedAt: Math.min(...repliedCandidates) } : {}),
      ...(pendingSet.length ? { pendingEvidence: pendingSet } : {}),
      ...(failures.length ? { sendFailures: failures } : {}),
    });
  }
  return [...byNo.values()].sort((x, y) => x.round - y.round);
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
  const attachments = mergeAttachments(a.attachments ?? [], b.attachments ?? []);
  const sendFailures = mergeSendFailures(a.sendFailures ?? [], b.sendFailures ?? []);
  // 0347:轮次按号确定性并合——跨进程同步回放时追问轮互不覆盖
  const mergedRoundList = mergeRounds(roundsOfOrder(a), roundsOfOrder(b));
  const base = {
    ...primary,
    createdAt: Math.min(a.createdAt, b.createdAt),
    ...(sentCandidates.length ? { sentAt: Math.min(...sentCandidates) } : {}),
    ...(repliedCandidates.length ? { repliedAt: Math.min(...repliedCandidates) } : {}),
    ...(evidence ? { replyEvidence: evidence } : primary.replyEvidence ? { replyEvidence: primary.replyEvidence } : {}),
    follow: primary.follow,
    ...(attachments.length ? { attachments } : {}),
    ...(sendFailures.length ? { sendFailures } : {}),
  };
  return projectLatestRound(base, mergedRoundList);
}

// 附件合并:方向+hash+订单号三元组幂等去重,双向分列不混;跨单挪用
// 由 orderRef 绑定天然排除(订单号即本单 id,异单附件进不了本单并集)。
export function mergeAttachments(a: MailOrderAttachment[], b: MailOrderAttachment[]): MailOrderAttachment[] {
  const seen = new Map<string, MailOrderAttachment>();
  for (const item of [...a, ...b]) {
    const key = `${item.direction}:${item.hash}:${item.orderRef}`;
    const existing = seen.get(key);
    if (!existing || item.addedAt < existing.addedAt) seen.set(key, existing ? { ...item, addedAt: Math.min(existing.addedAt, item.addedAt) } : { ...item });
  }
  return [...seen.values()].sort((x, y) => x.addedAt - y.addedAt || x.hash.localeCompare(y.hash));
}

function mergeSendFailures(a: { at: number; reason: string }[], b: { at: number; reason: string }[]): { at: number; reason: string }[] {
  const seen = new Map<string, { at: number; reason: string }>();
  for (const item of [...a, ...b]) {
    const key = `${item.at}:${item.reason}`;
    if (!seen.has(key)) seen.set(key, { ...item });
  }
  return [...seen.values()].sort((x, y) => x.at - y.at);
}

export function upsertMailOrder(
  ledger: MailLedger,
  record: MailOrderRecord,
  now: number,
): { outcome: "added" | "dedup" | "conflict" | "round_added"; ledger: MailLedger } {
  const index = ledger.orders.findIndex((row) => row.id === record.id);
  if (index < 0) {
    const seeded: MailOrderRecord = {
      ...record,
      rounds: [{
        round: 1,
        brief: record.brief,
        stage: record.stage,
        createdAt: record.createdAt,
      }],
    };
    return { outcome: "added", ledger: { ...ledger, orders: [...ledger.orders, seeded], updatedAt: now } };
  }
  const existing = ledger.orders[index];
  // A00-R4-1224-0347:轮次语义——同公开单号 follow 追问不是错单,是有序新轮。
  // 同轮同 brief 幂等 dedup;同轮异 brief 真冲突(同轮次两个不同内容,绝不能发送);
  // follow=true 且 brief 异于现有所有轮 → 追加新轮,前轮证据一个字节不动。
  const existingRounds = roundsOfOrder(existing);
  const sameBriefRound = existingRounds.find((row) => row.brief === record.brief);
  if (!sameBriefRound) {
    if (record.follow === true) {
      const nextNo = existingRounds[existingRounds.length - 1].round + 1;
      const newRound: MailOrderRound = {
        round: nextNo,
        brief: record.brief,
        stage: record.stage,
        createdAt: record.createdAt,
      };
      const rounds = [...existingRounds, newRound];
      const projected = projectLatestRound({ ...existing }, rounds);
      const orders = ledger.orders.slice();
      orders[index] = { ...projected, follow: true };
      return { outcome: "round_added", ledger: { ...ledger, orders, updatedAt: now } };
    }
    // 错单：同编号异内容且非追问——明示冲突存证，原单一个字节都不覆盖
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
  // 0347:提交作用于最新轮——追问轮次提交后该轮独立 sent,前轮不动
  const rounds = roundsOfOrder(existing);
  const latest = rounds[rounds.length - 1];
  if (STAGE_RANK[latest.stage] >= STAGE_RANK.sent) {
    return { outcome: "dedup", ledger };
  }
  const updated = rounds.slice();
  updated[updated.length - 1] = { ...latest, stage: "sent", sentAt: latest.sentAt ?? now };
  const orders = ledger.orders.slice();
  orders[index] = projectLatestRound(existing, updated);
  return { outcome: "sent", ledger: { ...ledger, orders, updatedAt: now } };
}

/** 登记原图附件:hash 与订单号双绑定;同三元组幂等;订单不存在诚实 unknown。 */
export function attachMailOrderImage(
  ledger: MailLedger,
  orderId: string,
  attachment: { direction: "out" | "in"; hash: string; byteSize?: number },
  now: number,
): { outcome: "attached" | "dedup" | "unknown"; ledger: MailLedger } {
  const index = ledger.orders.findIndex((row) => row.id === orderId);
  if (index < 0) return { outcome: "unknown", ledger };
  const existing = ledger.orders[index];
  const entry: MailOrderAttachment = {
    direction: attachment.direction,
    hash: attachment.hash,
    orderRef: orderId,
    addedAt: now,
    ...(attachment.byteSize != null ? { byteSize: attachment.byteSize } : {}),
  };
  const current = existing.attachments ?? [];
  const key = `${entry.direction}:${entry.hash}:${entry.orderRef}`;
  if (current.some((row) => `${row.direction}:${row.hash}:${row.orderRef}` === key)) {
    return { outcome: "dedup", ledger };
  }
  const orders = ledger.orders.slice();
  orders[index] = { ...existing, attachments: mergeAttachments(current, [entry]) };
  return { outcome: "attached", ledger: { ...ledger, orders, updatedAt: now } };
}

/** 记录发送失败:失败事实入册不丢;重试成功后失败记录仍保留——历史不抹。 */
export function markMailOrderSendFailed(
  ledger: MailLedger,
  orderId: string,
  reason: string,
  now: number,
): { outcome: "recorded" | "dedup" | "unknown"; ledger: MailLedger } {
  const index = ledger.orders.findIndex((row) => row.id === orderId);
  if (index < 0) return { outcome: "unknown", ledger };
  const existing = ledger.orders[index];
  // 0347:失败史进最新轮——前轮失败不被后轮抹掉,重试历史完整保留
  const rounds = roundsOfOrder(existing);
  const latest = rounds[rounds.length - 1];
  const failures = latest.sendFailures ?? [];
  if (failures.some((row) => row.at === now && row.reason === reason)) {
    return { outcome: "dedup", ledger };
  }
  const updated = rounds.slice();
  updated[updated.length - 1] = { ...latest, sendFailures: [...failures, { at: now, reason: reason.slice(0, 300) }] };
  const orders = ledger.orders.slice();
  orders[index] = projectLatestRound(existing, updated);
  return { outcome: "recorded", ledger: { ...ledger, orders, updatedAt: now } };
}

/** 01 回执确认邮件已发出——sent_confirmed 单调前进,绝不从 replied 回退。 */
export function markMailOrderSentConfirmed(
  ledger: MailLedger,
  orderId: string,
  evidence: string,
  now: number,
  receiptAt?: number,
): { outcome: "confirmed" | "dedup" | "orphaned"; ledger: MailLedger } {
  const index = ledger.orders.findIndex((row) => row.id === orderId);
  if (index < 0) {
    if (ledger.orphans.some((row) => row.orderId === orderId)) return { outcome: "orphaned", ledger };
    return {
      outcome: "orphaned",
      ledger: { ...ledger, orphans: [...ledger.orphans, { orderId, evidence: evidence.slice(0, 500), at: now }], updatedAt: now },
    };
  }
  const existing = ledger.orders[index];
  // 0347:确认按回执时间窗归属轮次——前轮已 replied 不再回退,后轮独立确认
  const rounds = roundsOfOrder(existing);
  const target = roundForReceiptAt(existing, receiptAt ?? now);
  if (STAGE_RANK[target.stage] >= STAGE_RANK.sent_confirmed) return { outcome: "dedup", ledger };
  if (target.stage !== "sent") return { outcome: "dedup", ledger };
  const updated = rounds.map((row) => row.round === target.round
    ? { ...row, stage: "sent_confirmed" as const, sentConfirmedAt: row.sentConfirmedAt ?? now, sendConfirmEvidence: evidence.slice(0, 500) }
    : row);
  const orders = ledger.orders.slice();
  orders[index] = projectLatestRound(existing, updated);
  return { outcome: "confirmed", ledger: { ...ledger, orders, updatedAt: now } };
}

export function matchMailReceipt(
  ledger: MailLedger,
  orderId: string,
  evidence: string,
  now: number,
  receiptAt?: number,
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
  // 0347:回执按时间窗归属唯一轮次——前轮的回复记前轮,不能替后轮完成;
  // 轮内已 replied 幂等 dedup,原回复证据一个字节不覆盖。
  const rounds = roundsOfOrder(existing);
  const target = roundForReceiptAt(existing, receiptAt ?? now);
  if (target.stage === "replied") {
    return { outcome: "dedup", ledger };
  }
  const updated = rounds.map((row) => row.round === target.round
    ? { ...row, stage: "replied" as const, repliedAt: row.repliedAt ?? now, replyEvidence: evidence.slice(0, 500) }
    : row);
  const orders = ledger.orders.slice();
  orders[index] = projectLatestRound(existing, updated);
  return { outcome: "replied", ledger: { ...ledger, orders, updatedAt: now } };
}

/** 未知编号回执孤儿存证——0347:任何分类(confirmed/reply/pending)的未知编号
 * 都必须孤儿入账,不得只在推进路径顺带存证;幂等同编号。 */
export function recordMailOrphanEvidence(
  ledger: MailLedger,
  orderId: string,
  evidence: string,
  now: number,
): { outcome: "orphaned" | "dedup" | "known"; ledger: MailLedger } {
  if (ledger.orders.some((row) => row.id === orderId)) return { outcome: "known", ledger };
  if (ledger.orphans.some((row) => row.orderId === orderId)) return { outcome: "dedup", ledger };
  return {
    outcome: "orphaned",
    ledger: { ...ledger, orphans: [...ledger.orphans, { orderId, evidence: evidence.slice(0, 500), at: now }], updatedAt: now },
  };
}

/** 中间态回执轮内存证——不推进阶段但证据不丢;轮 replied 后自然转已解决。 */
export function recordMailRoundPending(
  ledger: MailLedger,
  orderId: string,
  evidence: string,
  now: number,
  receiptAt?: number,
): { outcome: "recorded" | "dedup" | "unknown"; ledger: MailLedger } {
  const index = ledger.orders.findIndex((row) => row.id === orderId);
  if (index < 0) return { outcome: "unknown", ledger };
  const existing = ledger.orders[index];
  const rounds = roundsOfOrder(existing);
  const target = roundForReceiptAt(existing, receiptAt ?? now);
  const slice = evidence.slice(0, 300);
  if ((target.pendingEvidence ?? []).includes(slice)) return { outcome: "dedup", ledger };
  const updated = rounds.map((row) => row.round === target.round
    ? { ...row, pendingEvidence: [...(row.pendingEvidence ?? []), slice] }
    : row);
  const orders = ledger.orders.slice();
  orders[index] = projectLatestRound(existing, updated);
  return { outcome: "recorded", ledger: { ...ledger, orders, updatedAt: now } };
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
