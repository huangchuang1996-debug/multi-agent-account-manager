// 纯内存草稿控制器：按 (accountId, projectId, threadId) 分区，不落盘、无 I/O。

const DEFAULT_LIMITS = Object.freeze({
  maxIdLength: 256,
  maxTextLength: 100_000,
  maxAttachments: 20,
});

const ATTACHMENT_FIELDS = Object.freeze(['id', 'name', 'mime', 'size']);

export class DraftContextError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DraftContextError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new DraftContextError(code, message);
}

function checkId(label, value, maxLen, code = 'INVALID_CONTEXT') {
  if (typeof value !== 'string' || value.length === 0) {
    fail(code, `${label} 必须是非空字符串`);
  }
  if (value.length > maxLen) fail(code, `${label} 超长`);
  return value;
}

function sanitizeAttachment(ref, maxLen) {
  if (ref === null || typeof ref !== 'object') {
    fail('INVALID_ATTACHMENT', '附件引用必须是对象');
  }
  const out = { id: checkId('attachment.id', ref.id, maxLen, 'INVALID_ATTACHMENT') };
  if (ref.name !== undefined) {
    if (typeof ref.name !== 'string') fail('INVALID_ATTACHMENT', 'attachment.name 必须是字符串');
    out.name = ref.name;
  }
  if (ref.mime !== undefined) {
    if (typeof ref.mime !== 'string') fail('INVALID_ATTACHMENT', 'attachment.mime 必须是字符串');
    out.mime = ref.mime;
  }
  if (ref.size !== undefined) {
    if (!Number.isSafeInteger(ref.size) || ref.size < 0) {
      fail('INVALID_ATTACHMENT', 'attachment.size 必须是非负整数');
    }
    out.size = ref.size;
  }
  return Object.freeze(out);
}

function sameAttachments(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    for (const f of ATTACHMENT_FIELDS) {
      if (a[i][f] !== b[i][f]) return false;
    }
  }
  return true;
}

export function createDraftController(options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  // accountId -> Map(JSON.stringify([projectId, threadId]) -> entry)
  const partitions = new Map();
  // ticketId -> { kind, accountId, innerKey, gen, version?, payload? }
  const tickets = new Map();
  let genCounter = 0;
  let ticketCounter = 0;
  let active = null; // { accountId, projectId, threadId, innerKey }

  function normalizeCtx(ctx) {
    if (ctx === null || typeof ctx !== 'object') fail('INVALID_CONTEXT', '上下文必须是对象');
    const accountId = checkId('accountId', ctx.accountId, limits.maxIdLength);
    const projectId = checkId('projectId', ctx.projectId, limits.maxIdLength);
    const threadId = checkId('threadId', ctx.threadId, limits.maxIdLength);
    return { accountId, projectId, threadId, innerKey: JSON.stringify([projectId, threadId]) };
  }

  function getEntry(c) {
    return partitions.get(c.accountId)?.get(c.innerKey);
  }

  function ensureEntry(c) {
    let part = partitions.get(c.accountId);
    if (!part) {
      part = new Map();
      partitions.set(c.accountId, part);
    }
    let entry = part.get(c.innerKey);
    if (!entry) {
      genCounter += 1;
      entry = {
        projectId: c.projectId,
        threadId: c.threadId,
        gen: genCounter,
        version: 0,
        text: '',
        attachments: [],
        updatedAt: now(),
      };
      part.set(c.innerKey, entry);
    }
    return entry;
  }

  function deleteEntry(accountId, innerKey) {
    const part = partitions.get(accountId);
    if (!part) return;
    part.delete(innerKey);
    if (part.size === 0) partitions.delete(accountId);
  }

  function snapshot(c, entry) {
    return Object.freeze({
      accountId: c.accountId,
      projectId: c.projectId,
      threadId: c.threadId,
      text: entry ? entry.text : '',
      attachments: Object.freeze(entry ? [...entry.attachments] : []),
      version: entry ? entry.version : 0,
    });
  }

  function checkText(text) {
    if (typeof text !== 'string') fail('INVALID_TEXT', '草稿文本必须是字符串');
    if (text.length > limits.maxTextLength) fail('TEXT_TOO_LONG', '草稿文本超长');
    return text;
  }

  function bump(entry) {
    entry.version += 1;
    entry.updatedAt = now();
  }

  function applyText(entry, text) {
    checkText(text);
    if (entry.text === text) return false;
    entry.text = text;
    bump(entry);
    return true;
  }

  function applyAddAttachment(entry, ref) {
    const clean = sanitizeAttachment(ref, limits.maxIdLength);
    const idx = entry.attachments.findIndex((a) => a.id === clean.id);
    if (idx >= 0) {
      if (sameAttachments([entry.attachments[idx]], [clean])) return false;
      entry.attachments = entry.attachments.map((a, i) => (i === idx ? clean : a));
    } else {
      if (entry.attachments.length >= limits.maxAttachments) {
        fail('TOO_MANY_ATTACHMENTS', '附件数量超限');
      }
      entry.attachments = [...entry.attachments, clean];
    }
    bump(entry);
    return true;
  }

  function applyRemoveAttachment(entry, id) {
    const next = entry.attachments.filter((a) => a.id !== id);
    if (next.length === entry.attachments.length) return false;
    entry.attachments = next;
    bump(entry);
    return true;
  }

  function applyReplaceAttachments(entry, refs) {
    if (!Array.isArray(refs)) fail('INVALID_ATTACHMENT', '附件列表必须是数组');
    const seen = new Set();
    const clean = [];
    for (const ref of refs) {
      const a = sanitizeAttachment(ref, limits.maxIdLength);
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      clean.push(a);
    }
    if (clean.length > limits.maxAttachments) fail('TOO_MANY_ATTACHMENTS', '附件数量超限');
    if (sameAttachments(entry.attachments, clean)) return false;
    entry.attachments = clean;
    bump(entry);
    return true;
  }

  function issueTicket(record) {
    ticketCounter += 1;
    const id = `t${ticketCounter}`;
    tickets.set(id, record);
    return Object.freeze({ ticketId: id });
  }

  function takeTicket(ticket, kind) {
    const id = ticket && typeof ticket === 'object' ? ticket.ticketId : undefined;
    const record = typeof id === 'string' ? tickets.get(id) : undefined;
    if (!record || record.kind !== kind) return null;
    tickets.delete(id);
    return record;
  }

  function liveEntryFor(record) {
    const entry = partitions.get(record.accountId)?.get(record.innerKey);
    return entry && entry.gen === record.gen ? entry : null;
  }

  function ctxOfRecord(record, entry) {
    return { accountId: record.accountId, projectId: entry.projectId, threadId: entry.threadId };
  }

  return Object.freeze({
    /** 切换当前上下文；可选 outgoing 为离开前编辑器内容，会写回旧上下文。返回新上下文的草稿快照。 */
    switchTo(ctx, outgoing) {
      const next = normalizeCtx(ctx);
      if (active && outgoing !== undefined) {
        if (outgoing === null || typeof outgoing !== 'object') {
          fail('INVALID_DRAFT', 'outgoing 必须是 { text, attachments } 对象');
        }
        const entry = ensureEntry(active);
        if (outgoing.text !== undefined) applyText(entry, outgoing.text);
        if (outgoing.attachments !== undefined) applyReplaceAttachments(entry, outgoing.attachments);
      }
      active = next;
      return snapshot(next, getEntry(next));
    },

    getActive() {
      if (!active) return null;
      return snapshot(active, getEntry(active));
    },

    getDraft(ctx) {
      const c = normalizeCtx(ctx);
      return snapshot(c, getEntry(c));
    },

    setText(ctx, text) {
      const c = normalizeCtx(ctx);
      checkText(text);
      const entry = ensureEntry(c);
      applyText(entry, text);
      return snapshot(c, entry);
    },

    addAttachment(ctx, ref) {
      const c = normalizeCtx(ctx);
      const entry = ensureEntry(c);
      applyAddAttachment(entry, ref);
      return snapshot(c, entry);
    },

    removeAttachment(ctx, attachmentId) {
      const c = normalizeCtx(ctx);
      const entry = getEntry(c);
      if (entry) applyRemoveAttachment(entry, attachmentId);
      return snapshot(c, entry);
    },

    /** 主动丢弃草稿；已发出的异步/发送票据随之失效。 */
    discard(ctx) {
      const c = normalizeCtx(ctx);
      const existed = Boolean(getEntry(c));
      deleteEntry(c.accountId, c.innerKey);
      return existed;
    },

    /** 为异步操作（如附件上传）登记票据，结果只会回写到发起时的上下文。 */
    beginAsync(ctx) {
      const c = normalizeCtx(ctx);
      const entry = ensureEntry(c);
      return issueTicket({ kind: 'async', accountId: c.accountId, innerKey: c.innerKey, gen: entry.gen });
    },

    /**
     * 回写异步结果。patch: { text?, addAttachment?, removeAttachmentId? }。
     * 票据一次性；草稿已被清空/丢弃/注销时返回 { applied: false, reason: 'stale' }。
     */
    resolveAsync(ticket, patch) {
      const record = takeTicket(ticket, 'async');
      if (!record) return { applied: false, reason: 'unknown-ticket' };
      const entry = liveEntryFor(record);
      if (!entry) return { applied: false, reason: 'stale' };
      if (patch && typeof patch === 'object') {
        if (patch.text !== undefined) applyText(entry, patch.text);
        if (patch.addAttachment !== undefined) applyAddAttachment(entry, patch.addAttachment);
        if (patch.removeAttachmentId !== undefined) applyRemoveAttachment(entry, patch.removeAttachmentId);
      }
      return { applied: true, draft: snapshot(ctxOfRecord(record, entry), entry) };
    },

    /** 取消异步票据（例如请求被中止）。 */
    cancelAsync(ticket) {
      return takeTicket(ticket, 'async') !== null;
    },

    /** 冻结当前版本作为待发送内容。 */
    beginSend(ctx) {
      const c = normalizeCtx(ctx);
      const entry = getEntry(c);
      if (!entry || (entry.text.length === 0 && entry.attachments.length === 0)) {
        fail('EMPTY_DRAFT', '草稿为空，无可发送内容');
      }
      const payload = snapshot(c, entry);
      const ticket = issueTicket({
        kind: 'send',
        accountId: c.accountId,
        innerKey: c.innerKey,
        gen: entry.gen,
        version: entry.version,
        payload,
      });
      return { ticket, payload };
    },

    /**
     * 结束发送。成功：版本未变则整稿清除；版本已变则只移除已发送的部分
     * （相同文本清空、已发送附件移除），保留之后的新编辑。失败：草稿原样保留。
     */
    completeSend(ticket, result) {
      const record = takeTicket(ticket, 'send');
      if (!record) return { cleared: false, reason: 'unknown-ticket' };
      const ok = Boolean(result && result.ok);
      const entry = liveEntryFor(record);
      if (!entry) return { cleared: false, reason: 'stale' };
      if (!ok) return { cleared: false, reason: 'send-failed', payload: record.payload };
      if (entry.version === record.version) {
        deleteEntry(record.accountId, record.innerKey);
        return { cleared: true, reason: 'sent' };
      }
      const sentIds = new Set(record.payload.attachments.map((a) => a.id));
      if (entry.text === record.payload.text) applyText(entry, '');
      const remaining = entry.attachments.filter((a) => !sentIds.has(a.id));
      if (remaining.length !== entry.attachments.length) {
        entry.attachments = remaining;
        bump(entry);
      }
      if (entry.text.length === 0 && entry.attachments.length === 0) {
        deleteEntry(record.accountId, record.innerKey);
        return { cleared: true, reason: 'sent' };
      }
      return {
        cleared: false,
        reason: 'newer-edits-kept',
        draft: snapshot(ctxOfRecord(record, entry), entry),
      };
    },

    /** 注销账号：清除该账号所有草稿与未决票据，并在必要时解除当前上下文。 */
    logout(accountId) {
      checkId('accountId', accountId, limits.maxIdLength);
      const removed = partitions.get(accountId)?.size ?? 0;
      partitions.delete(accountId);
      for (const [id, record] of tickets) {
        if (record.accountId === accountId) tickets.delete(id);
      }
      if (active && active.accountId === accountId) active = null;
      return removed;
    },

    /** 仅返回计数，不含草稿内容，便于诊断。 */
    stats() {
      let drafts = 0;
      for (const part of partitions.values()) drafts += part.size;
      return Object.freeze({ accounts: partitions.size, drafts, pendingTickets: tickets.size });
    },
  });
}
