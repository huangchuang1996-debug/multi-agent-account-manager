// h50-c06 超时已收评价防重：审核回执 + 超时报告 → 四列分账 + 只读计划。
// 隔离键：storeId / platform / reviewId / replyVersion / batchDay。
// 任何计划项 resendAllowed 恒为 false；续跑仅允许只读核验。

import { createHash } from 'node:crypto';

export const CATEGORY = Object.freeze({
  RECEIVED: 'received',
  PENDING: 'pending',
  CROSS_DAY: 'crossDay',
  CONFLICT: 'conflict',
});

export const CATEGORY_LABEL = Object.freeze({
  received: '已收到',
  pending: '待核',
  crossDay: '跨日',
  conflict: '冲突',
});

export const PLAN_MODE = 'readonly-verify';
export const READONLY_ACTIONS = Object.freeze(['none', 'readonly-verify']);
export const SNAPSHOT_VERSION = 1;

const KEY_FIELDS = Object.freeze(['storeId', 'platform', 'reviewId', 'replyVersion', 'batchDay']);
const RECEIPT_FIELDS = Object.freeze([...KEY_FIELDS, 'receiptId', 'decision', 'contentDigest', 'receivedAt']);
const TIMEOUT_FIELDS = Object.freeze([...KEY_FIELDS, 'reportId', 'reportedAt']);
const DECISIONS = new Set(['approved', 'rejected']);
const MAX_ID_LENGTH = 128;

function normId(v) {
  if (typeof v !== 'string' && !(typeof v === 'number' && Number.isFinite(v))) return null;
  const s = String(v).trim();
  return s && s.length <= MAX_ID_LENGTH ? s : null;
}

function normPlatform(v) {
  const s = normId(v);
  return s ? s.toLowerCase() : null;
}

function normVersion(v) {
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v.trim()) : v;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function normDay(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

// 只接受显式时区的 ISO 时间，避免按运行机本地时区解析。
function normInstant(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) {
    return null;
  }
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

function normDigest(v) {
  if (v === undefined || v === null) return { ok: true, value: null };
  if (typeof v === 'string' && /^[a-f0-9]{8,64}$/.test(v)) return { ok: true, value: v };
  return { ok: false, value: null };
}

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function pick(raw, fields) {
  const picked = {};
  let dropped = 0;
  if (!isPlainObject(raw)) return { picked, dropped };
  for (const k of Object.keys(raw)) {
    if (fields.includes(k)) picked[k] = raw[k];
    else dropped += 1;
  }
  return { picked, dropped };
}

function normalizeKey(picked) {
  const parts = {
    storeId: normId(picked.storeId),
    platform: normPlatform(picked.platform),
    reviewId: normId(picked.reviewId),
    replyVersion: normVersion(picked.replyVersion),
    batchDay: normDay(picked.batchDay),
  };
  const invalid = KEY_FIELDS.filter((f) => parts[f] === null);
  return { parts, invalid };
}

function encodeKey(p) {
  return JSON.stringify([p.storeId, p.platform, p.reviewId, p.replyVersion, p.batchDay]);
}

function encodePartial(p) {
  return JSON.stringify([p.storeId, p.platform, p.reviewId, p.replyVersion]);
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function sortedUnique(arr) {
  return [...new Set(arr)].sort();
}

export function createLedger({ tzOffsetMinutes = 480 } = {}) {
  if (!Number.isInteger(tzOffsetMinutes) || tzOffsetMinutes < -840 || tzOffsetMinutes > 840) {
    throw new RangeError('tzOffsetMinutes must be an integer in [-840, 840]');
  }

  // receiptSlot(key#receiptId) -> Map(fp -> record)，同一回执号出现不同内容时保留为变体。
  const receipts = new Map();
  const timeouts = new Map();
  const unbound = new Map();
  const duplicates = { receipts: 0, timeouts: 0, unbound: 0 };
  let droppedFieldCount = 0;

  const dayOf = (ms) => new Date(ms + tzOffsetMinutes * 60_000).toISOString().slice(0, 10);

  function addUnbound(kind, ref, invalid, identitySource) {
    const id = `unbound:${kind}:${ref ?? fingerprint(identitySource)}`;
    if (unbound.has(id)) {
      duplicates.unbound += 1;
      return { status: 'duplicate', id };
    }
    unbound.set(id, { kind, id, ref, invalid: [...invalid].sort() });
    return { status: 'unbound', id };
  }

  function ingestReceipt(raw) {
    const { picked, dropped } = pick(raw, RECEIPT_FIELDS);
    droppedFieldCount += dropped;
    const { parts, invalid } = normalizeKey(picked);
    const receiptId = normId(picked.receiptId);
    const decision = DECISIONS.has(picked.decision) ? picked.decision : null;
    const digest = normDigest(picked.contentDigest);
    const receivedAtMs = normInstant(picked.receivedAt);
    if (!receiptId) invalid.push('receiptId');
    if (!decision) invalid.push('decision');
    if (!digest.ok) invalid.push('contentDigest');
    if (receivedAtMs === null) invalid.push('receivedAt');
    if (invalid.length) {
      return addUnbound('receipt', receiptId, invalid, [parts, receiptId, picked.receivedAt ?? null]);
    }

    const keyId = encodeKey(parts);
    const slotId = `${keyId}#${receiptId}`;
    const fp = fingerprint([decision, digest.value]);
    let slot = receipts.get(slotId);
    if (!slot) {
      slot = new Map();
      receipts.set(slotId, slot);
    }
    const existing = slot.get(fp);
    if (existing) {
      duplicates.receipts += 1;
      if (receivedAtMs < existing.receivedAtMs) existing.receivedAtMs = receivedAtMs;
      return { status: 'duplicate', keyId };
    }
    slot.set(fp, {
      parts, keyId, partialId: encodePartial(parts), receiptId, decision,
      contentDigest: digest.value, receivedAtMs, fp,
    });
    return { status: slot.size > 1 ? 'variant' : 'accepted', keyId };
  }

  function ingestTimeout(raw) {
    const { picked, dropped } = pick(raw, TIMEOUT_FIELDS);
    droppedFieldCount += dropped;
    const { parts, invalid } = normalizeKey(picked);
    const reportId = normId(picked.reportId);
    const reportedAtMs = normInstant(picked.reportedAt);
    if (!reportId) invalid.push('reportId');
    if (reportedAtMs === null) invalid.push('reportedAt');
    if (invalid.length) {
      return addUnbound('timeout', reportId, invalid, [parts, reportId, picked.reportedAt ?? null]);
    }

    const keyId = encodeKey(parts);
    const id = `${keyId}#${reportId}`;
    const existing = timeouts.get(id);
    if (existing) {
      duplicates.timeouts += 1;
      if (reportedAtMs < existing.reportedAtMs) existing.reportedAtMs = reportedAtMs;
      return { status: 'duplicate', keyId };
    }
    timeouts.set(id, { parts, keyId, partialId: encodePartial(parts), reportId, reportedAtMs });
    return { status: 'accepted', keyId };
  }

  function ingestBatch({ receipts: rs = [], timeouts: ts = [] } = {}) {
    return {
      receipts: rs.map((r) => ingestReceipt(r)),
      timeouts: ts.map((t) => ingestTimeout(t)),
    };
  }

  function buildReport() {
    const receiptsByKey = new Map();
    const timeoutsByKey = new Map();
    const receiptDaysByPartial = new Map();
    const timeoutDaysByPartial = new Map();
    const partsByKey = new Map();

    const push = (m, k, v) => (m.get(k) ?? m.set(k, []).get(k)).push(v);
    const addDay = (m, k, d) => (m.get(k) ?? m.set(k, new Set()).get(k)).add(d);

    for (const slot of receipts.values()) {
      for (const r of slot.values()) {
        push(receiptsByKey, r.keyId, r);
        addDay(receiptDaysByPartial, r.partialId, r.parts.batchDay);
        partsByKey.set(r.keyId, r.parts);
      }
    }
    for (const t of timeouts.values()) {
      push(timeoutsByKey, t.keyId, t);
      addDay(timeoutDaysByPartial, t.partialId, t.parts.batchDay);
      partsByKey.set(t.keyId, t.parts);
    }

    const items = [];
    for (const keyId of [...partsByKey.keys()].sort()) {
      const parts = partsByKey.get(keyId);
      const partialId = encodePartial(parts);
      const rs = receiptsByKey.get(keyId) ?? [];
      const ts = timeoutsByKey.get(keyId) ?? [];
      const otherDays = (m) => [...(m.get(partialId) ?? [])].filter((d) => d !== parts.batchDay);
      const otherReceiptDays = otherDays(receiptDaysByPartial);
      const otherTimeoutDays = otherDays(timeoutDaysByPartial);
      const earliestTimeout = ts.length ? Math.min(...ts.map((t) => t.reportedAtMs)) : null;
      const lateAfterTimeout = earliestTimeout !== null && rs.some((r) => r.receivedAtMs > earliestTimeout);

      let category;
      let reason;
      let linkedBatchDays = [];
      if (new Set(rs.map((r) => r.fp)).size > 1) {
        category = CATEGORY.CONFLICT;
        reason = 'divergent-receipts';
      } else if (rs.length) {
        if (rs.some((r) => dayOf(r.receivedAtMs) !== parts.batchDay)) {
          category = CATEGORY.CROSS_DAY;
          reason = 'received-outside-batch-day';
          linkedBatchDays = rs.map((r) => dayOf(r.receivedAtMs)).filter((d) => d !== parts.batchDay);
        } else if (!ts.length && otherTimeoutDays.length) {
          category = CATEGORY.CROSS_DAY;
          reason = 'timeout-on-other-batch-day';
          linkedBatchDays = otherTimeoutDays;
        } else {
          category = CATEGORY.RECEIVED;
          reason = !ts.length ? 'receipt-only' : lateAfterTimeout ? 'late-receipt-after-timeout' : 'receipt-before-timeout';
        }
      } else if (otherReceiptDays.length) {
        category = CATEGORY.CROSS_DAY;
        reason = 'receipt-on-other-batch-day';
        linkedBatchDays = otherReceiptDays;
      } else {
        category = CATEGORY.PENDING;
        reason = 'timeout-without-receipt';
      }

      items.push({
        keyId,
        key: { ...parts },
        category,
        label: CATEGORY_LABEL[category],
        reason,
        receiptIds: sortedUnique(rs.map((r) => r.receiptId)),
        timeoutReportIds: sortedUnique(ts.map((t) => t.reportId)),
        linkedBatchDays: sortedUnique(linkedBatchDays),
        lateAfterTimeout,
        resendAllowed: false,
        action: category === CATEGORY.RECEIVED ? 'none' : 'readonly-verify',
      });
    }

    for (const id of [...unbound.keys()].sort()) {
      const u = unbound.get(id);
      items.push({
        keyId: u.id,
        key: null,
        category: CATEGORY.PENDING,
        label: CATEGORY_LABEL.pending,
        reason: `unbound-${u.kind}`,
        ref: u.ref,
        invalid: [...u.invalid],
        receiptIds: [],
        timeoutReportIds: [],
        linkedBatchDays: [],
        lateAfterTimeout: false,
        resendAllowed: false,
        action: 'readonly-verify',
      });
    }

    const columns = { received: [], pending: [], crossDay: [], conflict: [] };
    for (const it of items) columns[it.category].push(it);

    return deepFreeze({
      plan: { mode: PLAN_MODE, resendAllowed: false, items },
      columns,
      stats: {
        received: columns.received.length,
        pending: columns.pending.length,
        crossDay: columns.crossDay.length,
        conflict: columns.conflict.length,
        unbound: unbound.size,
        duplicates: { ...duplicates },
        droppedFieldCount,
      },
    });
  }

  function snapshot() {
    const rs = [];
    for (const slot of receipts.values()) {
      for (const r of slot.values()) {
        rs.push({
          ...r.parts, receiptId: r.receiptId, decision: r.decision,
          contentDigest: r.contentDigest, receivedAt: new Date(r.receivedAtMs).toISOString(),
        });
      }
    }
    const ts = [...timeouts.values()].map((t) => ({
      ...t.parts, reportId: t.reportId, reportedAt: new Date(t.reportedAtMs).toISOString(),
    }));
    return {
      version: SNAPSHOT_VERSION,
      tzOffsetMinutes,
      receipts: rs,
      timeouts: ts,
      unbound: [...unbound.values()].map((u) => ({ ...u, invalid: [...u.invalid] })),
      duplicates: { ...duplicates },
      droppedFieldCount,
    };
  }

  function loadSnapshot(snap) {
    for (const r of snap.receipts) {
      const res = ingestReceipt(r);
      if (res.status !== 'accepted' && res.status !== 'variant') throw new Error('snapshot receipt rejected');
    }
    for (const t of snap.timeouts) {
      if (ingestTimeout(t).status !== 'accepted') throw new Error('snapshot timeout rejected');
    }
    for (const u of snap.unbound) {
      unbound.set(u.id, { kind: u.kind, id: u.id, ref: u.ref ?? null, invalid: [...u.invalid] });
    }
    Object.assign(duplicates, snap.duplicates);
    droppedFieldCount = snap.droppedFieldCount;
  }

  return { ingestReceipt, ingestTimeout, ingestBatch, buildReport, snapshot, _loadSnapshot: loadSnapshot };
}

export function restoreLedger(snap) {
  if (!isPlainObject(snap) || snap.version !== SNAPSHOT_VERSION) {
    throw new Error(`unsupported snapshot version: ${snap?.version}`);
  }
  for (const f of ['receipts', 'timeouts', 'unbound']) {
    if (!Array.isArray(snap[f])) throw new Error(`snapshot.${f} must be an array`);
  }
  const ledger = createLedger({ tzOffsetMinutes: snap.tzOffsetMinutes });
  ledger._loadSnapshot(snap);
  const { _loadSnapshot, ...publicApi } = ledger;
  return publicApi;
}

export function assertPlanSafe(plan) {
  const fail = (msg) => {
    const err = new Error(`unsafe plan: ${msg}`);
    err.code = 'UNSAFE_PLAN';
    throw err;
  };
  if (!isPlainObject(plan)) fail('not an object');
  if (plan.mode !== PLAN_MODE) fail(`mode=${plan.mode}`);
  if (plan.resendAllowed !== false) fail('plan.resendAllowed must be false');
  if (!Array.isArray(plan.items)) fail('items missing');
  for (const it of plan.items) {
    if (it.resendAllowed !== false) fail(`item ${it.keyId} resendAllowed must be false`);
    if (!READONLY_ACTIONS.includes(it.action)) fail(`item ${it.keyId} action=${it.action}`);
  }
  return true;
}

// 重启续跑：从快照恢复，重建计划并校验只读。
export function resume(snap) {
  const ledger = restoreLedger(snap);
  const report = ledger.buildReport();
  assertPlanSafe(report.plan);
  return { ledger, report };
}

// 只读核验：只调用 reader.readReceiptStatus，不触碰 reader 上的其他方法。
export async function runReadonlyVerification(plan, reader) {
  assertPlanSafe(plan);
  const read = reader?.readReceiptStatus;
  if (typeof read !== 'function') throw new TypeError('reader.readReceiptStatus is required');

  const results = [];
  for (const it of plan.items) {
    if (it.action !== 'readonly-verify') continue;
    const base = { keyId: it.keyId, category: it.category, resendAllowed: false };
    if (!it.key) {
      results.push({ ...base, outcome: 'manual-review-required' });
      continue;
    }
    try {
      const raw = await read.call(reader, Object.freeze({ ...it.key }));
      const observed = {
        found: raw?.found === true,
        decision: DECISIONS.has(raw?.decision) ? raw.decision : null,
      };
      results.push({ ...base, outcome: 'observed', observed });
    } catch (err) {
      results.push({ ...base, outcome: 'error', error: String(err?.message ?? err) });
    }
  }
  return deepFreeze(results);
}
