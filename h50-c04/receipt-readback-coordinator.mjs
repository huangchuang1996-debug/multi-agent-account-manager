// 回读重启防重协调器：只读回执游标 + 复合键去重 + 注入持久化端口的崩溃恢复。
// 端口契约（均由调用方注入，本模块不做任何 IO）：
//   source.fetchPage({ businessDay, storeId, platform, taskId, cursor }) -> { items: Receipt[], nextCursor }
//   persistence.load() -> null | { version: number, data: State }
//   persistence.save({ expectedVersion, data }) -> { version: number }
//     必须原子（全有或全无）；版本不匹配时抛出 err.code === 'VERSION_CONFLICT'。

export const KEY_FIELDS = Object.freeze(['businessDay', 'storeId', 'platform', 'taskId', 'receiptId']);
export const SCOPE_FIELDS = Object.freeze(KEY_FIELDS.slice(0, 4));
export const STATE_SCHEMA = 1;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export class ReadbackError extends Error {
  constructor(code, message, { cause, details } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ReadbackError';
    this.code = code;
    this.details = details;
  }
}

function isValidDay(value) {
  const m = DAY_RE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

function readField(obj, field) {
  const value = obj?.[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ReadbackError('INVALID_KEY', `${field} 缺失或不是非空字符串`);
  }
  if (field === 'businessDay' && !isValidDay(value)) {
    throw new ReadbackError('INVALID_KEY', `businessDay 不是合法的 YYYY-MM-DD：${value}`);
  }
  return value;
}

export function scopeKeyOf(scope) {
  return JSON.stringify(SCOPE_FIELDS.map((f) => readField(scope, f)));
}

export function compositeKeyOf(receipt) {
  return JSON.stringify(KEY_FIELDS.map((f) => readField(receipt, f)));
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function fingerprintOf(receipt) {
  return stableStringify(receipt);
}

export function emptyState() {
  return { schema: STATE_SCHEMA, scopes: {}, seen: {}, conflicts: {} };
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function assertState(data) {
  const ok =
    isPlainObject(data) &&
    data.schema === STATE_SCHEMA &&
    isPlainObject(data.scopes) &&
    isPlainObject(data.seen) &&
    isPlainObject(data.conflicts) &&
    Object.values(data.scopes).every(
      (s) => isPlainObject(s) && Number.isSafeInteger(s.count) && Number.isSafeInteger(s.amountCents),
    ) &&
    Object.values(data.seen).every((fp) => typeof fp === 'string') &&
    Object.values(data.conflicts).every((list) => Array.isArray(list));
  if (!ok) throw new ReadbackError('CORRUPT_STATE', '持久化快照结构不合法，拒绝以空状态覆盖');
}

function isValidCursor(c) {
  return c === null || typeof c === 'string' || (typeof c === 'number' && Number.isFinite(c));
}

function cursorId(c) {
  return JSON.stringify(c ?? null);
}

function applyPage(state, scope, scopeKey, cursor, page) {
  const next = structuredClone(state);
  const entry = next.scopes[scopeKey] ?? (next.scopes[scopeKey] = { ...scope, cursor: null, caughtUp: false, count: 0, amountCents: 0 });
  const stats = { accepted: 0, duplicates: 0, conflicts: 0, rejected: 0, rejections: [] };

  for (const [index, item] of page.items.entries()) {
    let key;
    try {
      if (!isPlainObject(item)) throw new ReadbackError('INVALID_RECEIPT', '回执不是对象');
      key = compositeKeyOf(item);
      for (const f of SCOPE_FIELDS) {
        if (item[f] !== scope[f]) throw new ReadbackError('SCOPE_MISMATCH', `${f} 与当前回读范围不一致`);
      }
      if (!Number.isSafeInteger(item.amountCents)) throw new ReadbackError('INVALID_RECEIPT', 'amountCents 必须是安全整数');
    } catch (err) {
      stats.rejected += 1;
      stats.rejections.push({ index, code: err.code ?? 'INVALID_RECEIPT', message: err.message });
      continue;
    }

    const fp = fingerprintOf(item);
    const known = next.seen[key];
    if (known === undefined) {
      next.seen[key] = fp;
      entry.count += 1;
      entry.amountCents += item.amountCents;
      if (!Number.isSafeInteger(entry.amountCents)) throw new ReadbackError('AMOUNT_OVERFLOW', `范围 ${scopeKey} 金额溢出`);
      stats.accepted += 1;
    } else if (known === fp) {
      stats.duplicates += 1;
    } else {
      const list = next.conflicts[key] ?? (next.conflicts[key] = []);
      if (list.includes(fp)) {
        stats.duplicates += 1;
      } else {
        list.push(fp);
        list.sort();
        stats.conflicts += 1;
      }
    }
  }

  const advanced = page.nextCursor !== null && page.nextCursor !== undefined;
  entry.cursor = advanced ? page.nextCursor : cursor;
  entry.caughtUp = !advanced;
  return { next, stats, advanced };
}

export class ReadbackCoordinator {
  #persistence;
  #source;
  #maxPagesPerRun;
  #maxConflictRetries;
  #state = null;
  #version = null;
  #stale = true;
  #tail = Promise.resolve();

  constructor({ persistence, source, maxPagesPerRun = 100, maxConflictRetries = 5 } = {}) {
    if (typeof persistence?.load !== 'function' || typeof persistence?.save !== 'function') {
      throw new TypeError('persistence 端口必须提供 load() 与 save()');
    }
    if (typeof source?.fetchPage !== 'function') {
      throw new TypeError('source 端口必须提供只读 fetchPage()');
    }
    if (!Number.isSafeInteger(maxPagesPerRun) || maxPagesPerRun < 1) throw new TypeError('maxPagesPerRun 必须是正整数');
    if (!Number.isSafeInteger(maxConflictRetries) || maxConflictRetries < 0) throw new TypeError('maxConflictRetries 必须是非负整数');
    this.#persistence = persistence;
    this.#source = source;
    this.#maxPagesPerRun = maxPagesPerRun;
    this.#maxConflictRetries = maxConflictRetries;
  }

  #exclusive(fn) {
    const run = this.#tail.then(fn, fn);
    this.#tail = run.catch(() => {});
    return run;
  }

  async #reload() {
    let loaded;
    try {
      loaded = await this.#persistence.load();
    } catch (err) {
      this.#stale = true;
      throw new ReadbackError('LOAD_FAILED', '读取持久化快照失败', { cause: err });
    }
    if (loaded === null || loaded === undefined) {
      this.#state = emptyState();
      this.#version = 0;
    } else {
      if (!Number.isSafeInteger(loaded.version) || loaded.version < 0) {
        this.#stale = true;
        throw new ReadbackError('CORRUPT_STATE', '持久化版本号不合法');
      }
      try {
        assertState(loaded.data);
      } catch (err) {
        this.#stale = true;
        throw err;
      }
      this.#state = structuredClone(loaded.data);
      this.#version = loaded.version;
    }
    this.#stale = false;
  }

  recover() {
    return this.#exclusive(async () => {
      await this.#reload();
      return this.#summaryUnsafe();
    });
  }

  syncScope(scope) {
    const scopeKey = scopeKeyOf(scope);
    const normalized = Object.fromEntries(SCOPE_FIELDS.map((f) => [f, scope[f]]));
    return this.#exclusive(() => this.#runScope(normalized, scopeKey));
  }

  async #runScope(scope, scopeKey) {
    if (this.#stale) await this.#reload();
    const report = {
      scopeKey,
      pages: 0,
      accepted: 0,
      duplicates: 0,
      conflicts: 0,
      rejected: 0,
      rejections: [],
      casRetries: 0,
      caughtUp: false,
      stalled: false,
      pageLimitHit: false,
    };
    const visited = new Set();
    let conflictStreak = 0;

    while (true) {
      if (report.pages >= this.#maxPagesPerRun) {
        report.pageLimitHit = true;
        break;
      }
      const cursor = this.#state.scopes[scopeKey]?.cursor ?? null;
      visited.add(cursorId(cursor));

      let page;
      try {
        page = await this.#source.fetchPage({ ...scope, cursor });
      } catch (err) {
        throw new ReadbackError('READ_FAILED', `读取回执分页失败（cursor=${cursorId(cursor)}）`, {
          cause: err,
          details: { report },
        });
      }
      if (!isPlainObject(page) || !Array.isArray(page.items) || !(page.nextCursor === undefined || isValidCursor(page.nextCursor))) {
        throw new ReadbackError('BAD_PAGE', `回执分页结构不合法（cursor=${cursorId(cursor)}）`, { details: { report } });
      }

      const { next, stats, advanced } = applyPage(this.#state, scope, scopeKey, cursor, page);

      try {
        const result = await this.#persistence.save({ expectedVersion: this.#version, data: structuredClone(next) });
        if (!Number.isSafeInteger(result?.version) || result.version <= this.#version) {
          throw new ReadbackError('BAD_SAVE_RESULT', '持久化端口返回的版本号不合法');
        }
        this.#state = next;
        this.#version = result.version;
      } catch (err) {
        this.#stale = true;
        if (err?.code === 'VERSION_CONFLICT') {
          if (conflictStreak >= this.#maxConflictRetries) {
            throw new ReadbackError('CONFLICT_EXHAUSTED', '同一分页版本冲突重试次数耗尽', { cause: err, details: { report } });
          }
          conflictStreak += 1;
          report.casRetries += 1;
          await this.#reload();
          continue;
        }
        throw new ReadbackError('PERSIST_FAILED', `回执游标落盘失败（cursor=${cursorId(cursor)}）`, {
          cause: err,
          details: { report },
        });
      }

      conflictStreak = 0;
      report.pages += 1;
      report.accepted += stats.accepted;
      report.duplicates += stats.duplicates;
      report.conflicts += stats.conflicts;
      report.rejected += stats.rejected;
      report.rejections.push(...stats.rejections.map((r) => ({ ...r, cursor })));

      if (!advanced) {
        report.caughtUp = true;
        break;
      }
      if (visited.has(cursorId(page.nextCursor))) {
        report.stalled = true;
        break;
      }
    }

    report.totals = this.#scopeViewUnsafe(scopeKey);
    return report;
  }

  #scopeViewUnsafe(scopeKey) {
    const entry = this.#state?.scopes[scopeKey];
    return entry ? structuredClone(entry) : null;
  }

  getScope(scope) {
    const scopeKey = scopeKeyOf(scope);
    return this.#exclusive(async () => {
      if (this.#stale) await this.#reload();
      return this.#scopeViewUnsafe(scopeKey);
    });
  }

  #summaryUnsafe() {
    return {
      version: this.#version,
      scopes: Object.keys(this.#state.scopes).length,
      seen: Object.keys(this.#state.seen).length,
      conflictKeys: Object.keys(this.#state.conflicts).length,
    };
  }
}

export function createReadbackCoordinator(options) {
  return new ReadbackCoordinator(options);
}
