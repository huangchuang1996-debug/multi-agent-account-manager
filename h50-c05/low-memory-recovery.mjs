// h50-c05 低内存多日恢复器（纯内存、零依赖、不联网；所有外部能力经注入端口）
//
// 端口契约（全部由调用方注入，本模块不含任何真实实现）：
//   source.fetchPage({ scope, cursor, pageSize, signal })
//       -> { items: [{id,...}], nextCursor: string|null, end?: boolean }
//       cursor === null 表示从头开始；必须尊重 signal。
//       可选 source.expectedTotal({ scope, signal }) -> number|null  （来源声明的总量，用于“真结束”核验）
//   sink.commitPage({ scope, scopeKey, pageKey, epoch, entries:[{key,id,value}] })
//       -> { written, skipped, replay? }       幂等：同 key 不重复写；同 pageKey 重放 replay=true
//       若 epoch 低于已见 epoch 须抛 { code:'STALE_FENCE' }（围栏，挡僵尸写者）
//     可选 sink.revertPage({ scopeKey, pageKey, epoch })   补偿：撤销该页首次写入的条目
//     必需 sink.revertScope({ scopeKey, epoch })           回滚整个 scope（幂等）
//     可选 sink.count({ scopeKey })                         scope 内去重条目数（与 expectedTotal 比对）
//   cursorStore.load(scopeKey) -> state|null
//   cursorStore.save(scopeKey, state, expectedRev) -> { ok:true, rev } | { ok:false }   CAS，首次 expectedRev=0
//   可选 clock() -> ms，sleep(ms, signal) -> Promise（默认空操作，不使用真实定时器）
//
// 语义约定：
//   * 隔离单位 scope = day/storeId/platform/taskId，各自独立游标、独立锁、独立回滚。
//   * 游标只在“本页幂等写入成功之后”才持久化 => 至少一次 + 幂等 = 有效恰好一次。
//   * 请求期失败/取消以结果对象返回（status: failed|cancelled|end_unverified）；
//     调用契约错误（SCOPE_BUSY / ROLLBACK_PENDING / INVALID_SCOPE 等）直接抛 RecoveryError。

const FIELD_MAX = 128;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const START = '^';

export class RecoveryError extends Error {
  constructor(code, message, { retriable = false, details, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'RecoveryError';
    this.code = code;
    this.retriable = retriable;
    this.details = details;
  }
}

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORTED' });
const isAbort = (e) => e?.name === 'AbortError' || e?.code === 'ABORTED';
const wrap = (e, code, retriable) =>
  e instanceof RecoveryError ? e : new RecoveryError(code, String(e?.message ?? e), { retriable, cause: e });

// ---------- scope ----------

export function validateScope(scope) {
  if (!scope || typeof scope !== 'object') throw new RecoveryError('INVALID_SCOPE', 'scope 必须是对象');
  const out = {};
  for (const f of ['day', 'storeId', 'platform', 'taskId']) {
    const v = scope[f];
    if (typeof v !== 'string' || v.length < 1 || v.length > FIELD_MAX || CTRL_RE.test(v)) {
      throw new RecoveryError('INVALID_SCOPE', `scope.${f} 非法`);
    }
    out[f] = v;
  }
  if (!DAY_RE.test(out.day)) throw new RecoveryError('INVALID_SCOPE', 'scope.day 须为 YYYY-MM-DD');
  const t = new Date(`${out.day}T00:00:00Z`);
  if (Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== out.day) {
    throw new RecoveryError('INVALID_SCOPE', 'scope.day 不是有效日期');
  }
  return out;
}

export function scopeKeyOf(scope) {
  const s = validateScope(scope);
  return [s.day, s.storeId, s.platform, s.taskId].map(encodeURIComponent).join('/');
}

const pageKeyOf = (scopeKey, cursor) => `${scopeKey}@${cursor ?? START}`;

// ---------- 并发原语 ----------

class Semaphore {
  constructor(n) {
    this.free = n;
    this.waiters = [];
  }
  acquire(signal) {
    if (signal?.aborted) return Promise.reject(abortError());
    if (this.free > 0) {
      this.free -= 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const w = { resolve, signal, onAbort: null };
      w.onAbort = () => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(abortError());
      };
      signal?.addEventListener('abort', w.onAbort, { once: true });
      this.waiters.push(w);
    });
  }
  release() {
    const w = this.waiters.shift();
    if (w) {
      w.signal?.removeEventListener('abort', w.onAbort);
      w.resolve();
    } else {
      this.free += 1;
    }
  }
}

class Gate {
  constructor() {
    this.resolve = null;
  }
  wait() {
    return new Promise((r) => {
      this.resolve = r;
    });
  }
  notify() {
    const r = this.resolve;
    this.resolve = null;
    if (r) r();
  }
}

// ---------- 配置 ----------

function posInt(name, v, def, min = 1) {
  const x = v === undefined ? def : v;
  if (!Number.isInteger(x) || x < min) throw new RecoveryError('INVALID_CONFIG', `${name} 须为 >=${min} 的整数`);
  return x;
}

function normalizeConfig(c = {}) {
  const cfg = {
    pageSize: posInt('pageSize', c.pageSize, 100),
    maxResidentPages: posInt('maxResidentPages', c.maxResidentPages, 4),
    maxResidentPagesPerScope: posInt('maxResidentPagesPerScope', c.maxResidentPagesPerScope, 2),
    dedupeWindow: posInt('dedupeWindow', c.dedupeWindow, 8),
    maxCursorLength: posInt('maxCursorLength', c.maxCursorLength, 512),
    maxConsecutiveEmptyPages: posInt('maxConsecutiveEmptyPages', c.maxConsecutiveEmptyPages, 3, 0),
    maxConsecutiveDuplicatePages: posInt('maxConsecutiveDuplicatePages', c.maxConsecutiveDuplicatePages, 3, 0),
    leaseMs: posInt('leaseMs', c.leaseMs, 30000),
    maxDays: posInt('maxDays', c.maxDays, 366),
    retryAttempts: posInt('retryAttempts', c.retryAttempts, 2),
    retryBackoffMs: posInt('retryBackoffMs', c.retryBackoffMs, 50, 0),
  };
  cfg.maxPageItems = cfg.pageSize;
  cfg.perScopeCap = Math.min(cfg.maxResidentPagesPerScope, cfg.maxResidentPages);
  cfg.maxResidentItems = cfg.maxResidentPages * cfg.maxPageItems;
  // 持久化状态上界：窗口内游标 * 每字符最多 6 字节(JSON 转义) + scope 字段 + 固定开销
  cfg.stateByteBound = 2048 + (cfg.dedupeWindow + 2) * (6 * cfg.maxCursorLength + 8) + 4 * FIELD_MAX * 6;
  return cfg;
}

function validatePorts(p) {
  if (!p || typeof p !== 'object') throw new RecoveryError('INVALID_PORTS', '缺少端口');
  const need = [
    ['source', 'fetchPage'],
    ['sink', 'commitPage'],
    ['sink', 'revertScope'],
    ['cursorStore', 'load'],
    ['cursorStore', 'save'],
  ];
  for (const [o, f] of need) {
    if (typeof p[o]?.[f] !== 'function') throw new RecoveryError('INVALID_PORTS', `端口 ${o}.${f} 缺失`);
  }
  return p;
}

const byteLen = (s) => new TextEncoder().encode(s).length;
const trimWindow = (arr, n) => (arr.length > n ? arr.slice(arr.length - n) : arr);

function freshState(scope, scopeKey) {
  return {
    v: 1,
    scopeKey,
    scope: { ...scope },
    rev: 0,
    epoch: 0,
    status: 'idle',
    cursor: null,
    pagesCommitted: 0,
    itemsSeen: 0,
    recentCursors: [],
    leaseUntil: 0,
    lastError: null,
    completion: null,
    updatedAt: 0,
  };
}

// ---------- 恢复器 ----------

export function createRecoverer(ports, config = {}) {
  const { source, sink, cursorStore } = validatePorts(ports);
  const cfg = normalizeConfig(config);
  const clock = ports.clock ?? Date.now;
  const sleep = ports.sleep ?? (async () => {});
  const budget = new Semaphore(cfg.maxResidentPages);
  const active = new Set();

  const m = {
    pagesFetched: 0,
    pagesCommitted: 0,
    pagesReplayed: 0,
    pagesDuplicate: 0,
    pagesEmpty: 0,
    itemsProcessed: 0,
    itemsWritten: 0,
    itemsSkipped: 0,
    itemsInPageDuplicates: 0,
    fetchAttempts: 0,
    fetchRetries: 0,
    commitAttempts: 0,
    commitRetries: 0,
    compensations: 0,
    compensationFailures: 0,
    scopesStarted: 0,
    scopesCompleted: 0,
    scopesCancelled: 0,
    scopesFailed: 0,
    rollbacks: 0,
    residentPages: 0,
    peakResidentPages: 0,
    peakScopeResidentPages: 0,
    residentItems: 0,
    peakResidentItems: 0,
    peakActiveScopes: 0,
    maxStateBytes: 0,
  };

  const bumpResident = (scopeCtx, items) => {
    m.residentPages += 1;
    scopeCtx.resident += 1;
    m.peakResidentPages = Math.max(m.peakResidentPages, m.residentPages);
    m.peakScopeResidentPages = Math.max(m.peakScopeResidentPages, scopeCtx.resident);
    if (items) bumpItems(items);
  };
  const bumpItems = (n) => {
    m.residentItems += n;
    m.peakResidentItems = Math.max(m.peakResidentItems, m.residentItems);
  };

  const retrying = async (fn, { signal, counterRetry, isFatal }) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await fn(attempt);
      } catch (e) {
        if (signal?.aborted || isAbort(e)) throw abortError();
        const fatal = isFatal?.(e) || e?.retriable === false || e?.permanent === true;
        if (fatal || attempt >= cfg.retryAttempts) throw e;
        m[counterRetry] += 1;
        await sleep(cfg.retryBackoffMs * 2 ** (attempt - 1), signal);
      }
    }
  };

  function validatePage(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) {
      throw new RecoveryError('INVALID_PAGE', '页结构非法：缺少 items 数组');
    }
    if (raw.items.length > cfg.maxPageItems) {
      throw new RecoveryError('PAGE_TOO_LARGE', `页条目 ${raw.items.length} 超过上限 ${cfg.maxPageItems}`);
    }
    const end = raw.end === true;
    const next = raw.nextCursor ?? null;
    if (next !== null && (typeof next !== 'string' || next.length < 1 || next.length > cfg.maxCursorLength)) {
      throw new RecoveryError('INVALID_PAGE', 'nextCursor 非法');
    }
    if (end && next !== null) {
      throw new RecoveryError('END_CONTRADICTION', '声明 end=true 却仍给出 nextCursor');
    }
    if (!end && next === null) {
      throw new RecoveryError('END_AMBIGUOUS', '无 nextCursor 且无 end=true：不能视为结束', { retriable: true });
    }
    return { items: raw.items, nextCursor: next, end };
  }

  function toEntries(scopeKey, items) {
    const seen = new Set();
    const entries = [];
    let dup = 0;
    for (const item of items) {
      const id = item?.id;
      if ((typeof id !== 'string' && typeof id !== 'number') || String(id) === '') {
        throw new RecoveryError('INVALID_ITEM', '条目缺少合法 id');
      }
      const sid = String(id);
      if (seen.has(sid)) {
        dup += 1;
        continue;
      }
      seen.add(sid);
      entries.push({ key: `${scopeKey}|${sid}`, id: sid, value: item });
    }
    return { entries, dup };
  }

  const persistState = async (scopeKey, current, patch) => {
    const next = { ...current, ...patch, updatedAt: clock() };
    if (patch.leaseUntil === undefined) next.leaseUntil = clock() + cfg.leaseMs;
    delete next.rev;
    let res;
    try {
      res = await cursorStore.save(scopeKey, { ...next, rev: current.rev }, current.rev);
    } catch (e) {
      throw wrap(e, 'STORE_FAILED', true);
    }
    if (!res?.ok) throw new RecoveryError('SCOPE_CONFLICT', '游标 CAS 冲突：scope 已被他人接管');
    const saved = { ...next, rev: res.rev };
    m.maxStateBytes = Math.max(m.maxStateBytes, byteLen(JSON.stringify(saved)));
    return saved;
  };

  const loadState = async (scopeKey) => {
    try {
      return await cursorStore.load(scopeKey);
    } catch (e) {
      throw wrap(e, 'STORE_FAILED', true);
    }
  };

  // ---------- 单 scope 异步分页迭代 ----------
  async function* iterate(scopeInput, opts = {}) {
    const scope = validateScope(scopeInput);
    const scopeKey = scopeKeyOf(scope);
    const userSignal = opts.signal;
    const run = { pages: 0, written: 0, skipped: 0, duplicatePages: 0, replayedPages: 0, emptyPages: 0, inPageDuplicates: 0 };

    let state = null;
    let finalized = false;
    const ac = new AbortController();
    const gate = new Gate();
    const buffer = [];
    const scopeCtx = { resident: 0 };
    const localSem = new Semaphore(cfg.perScopeCap);
    let producerPromise = Promise.resolve();
    let persisted = true;

    const onUserAbort = () => {
      ac.abort();
      gate.notify();
    };

    function baseResult(status, reason, extra = {}) {
      return {
        scopeKey,
        scope,
        status,
        complete: status === 'complete',
        reason: reason ?? null,
        error: null,
        alreadyComplete: false,
        persisted,
        cursor: state?.cursor ?? null,
        epoch: state?.epoch ?? 0,
        totals: { pages: state?.pagesCommitted ?? 0, items: state?.itemsSeen ?? 0 },
        run: { ...run },
        completion: state?.completion ?? null,
        ...extra,
      };
    }

    const releaseEntry = (entry) => {
      if (!entry.slotHeld) return;
      entry.slotHeld = false;
      m.residentPages -= 1;
      scopeCtx.resident -= 1;
      m.residentItems -= entry.n;
      entry.page = null;
      localSem.release();
      budget.release();
    };

    if (userSignal?.aborted) {
      yield { type: 'done', result: baseResult('cancelled', 'cancelled_before_start') };
      return;
    }
    if (active.has(scopeKey)) throw new RecoveryError('SCOPE_BUSY', `scope 正在本进程运行：${scopeKey}`);
    active.add(scopeKey);
    m.peakActiveScopes = Math.max(m.peakActiveScopes, active.size);

    try {
      // ---- 认领 ----
      const loaded = await loadState(scopeKey);
      const now = clock();
      if (loaded) {
        if (loaded.status === 'complete') {
          state = loaded;
          yield { type: 'done', result: baseResult('complete', 'already_complete', { alreadyComplete: true }) };
          finalized = true;
          return;
        }
        if (loaded.status === 'rolling_back') {
          throw new RecoveryError('ROLLBACK_PENDING', `回滚未完成，须先重试 rollback：${scopeKey}`);
        }
        if (loaded.status === 'running' && loaded.leaseUntil > now) {
          throw new RecoveryError('SCOPE_BUSY', `租约未过期，疑有他进程在跑：${scopeKey}`);
        }
      }
      const base = loaded ?? freshState(scope, scopeKey);
      state = await persistState(scopeKey, base, {
        status: 'running',
        epoch: base.epoch + 1,
        lastError: null,
      });
      m.scopesStarted += 1;
      if (userSignal) userSignal.addEventListener('abort', onUserAbort, { once: true });

      // ---- 生产者：按游标顺序预取，受“驻留页”信号量约束 ----
      const produce = async () => {
        let cursor = state.cursor;
        let seen = [...state.recentCursors];
        let emptyRun = 0;
        const pushError = (e) => {
          buffer.push({ error: wrap(e, 'SOURCE_FAILED', true), slotHeld: false, n: 0 });
          gate.notify();
        };
        try {
          while (!ac.signal.aborted) {
            await localSem.acquire(ac.signal);
            try {
              await budget.acquire(ac.signal);
            } catch (e) {
              localSem.release();
              throw e;
            }
            const entry = { cursorIn: cursor, pageKey: pageKeyOf(scopeKey, cursor), page: null, n: 0, slotHeld: true };
            bumpResident(scopeCtx, 0);
            let page;
            try {
              page = await retrying(
                async () => {
                  m.fetchAttempts += 1;
                  const raw = await source.fetchPage({ scope: { ...scope }, cursor, pageSize: cfg.pageSize, signal: ac.signal });
                  return validatePage(raw);
                },
                { signal: ac.signal, counterRetry: 'fetchRetries', isFatal: (e) => e instanceof RecoveryError && !e.retriable },
              );
            } catch (e) {
              releaseEntry(entry);
              throw e;
            }
            m.pagesFetched += 1;
            entry.page = page;
            entry.n = page.items.length;
            bumpItems(entry.n);
            seen = trimWindow([...seen, cursor ?? START], cfg.dedupeWindow);
            let bad = null;
            if (!page.end && seen.includes(page.nextCursor)) {
              bad = new RecoveryError('CURSOR_LOOP', `nextCursor 回到已见游标：${page.nextCursor}`);
            } else if (!page.end && page.items.length === 0) {
              emptyRun += 1;
              if (emptyRun > cfg.maxConsecutiveEmptyPages) {
                bad = new RecoveryError('EMPTY_PAGE_STALL', `连续空页超过 ${cfg.maxConsecutiveEmptyPages}，不能当作结束也不能无限翻页`);
              }
            } else {
              emptyRun = 0;
            }
            if (bad) {
              releaseEntry(entry);
              pushError(bad);
              return;
            }
            buffer.push(entry);
            gate.notify();
            if (page.end) return;
            cursor = page.nextCursor;
          }
        } catch (e) {
          if (ac.signal.aborted || isAbort(e)) return;
          pushError(e);
        }
      };
      producerPromise = produce();

      // ---- 消费者：逐页幂等提交 -> 持久化游标 -> 产出报告 ----
      let outcome = null;
      let consecutiveDup = 0;
      while (!outcome) {
        while (buffer.length === 0 && !userSignal?.aborted) await gate.wait();
        if (userSignal?.aborted) {
          outcome = { status: 'cancelled', reason: 'cancelled' };
          break;
        }
        const entry = buffer.shift();
        if (entry.error) {
          outcome = { status: 'failed', error: entry.error };
          break;
        }
        let report;
        try {
          const { page } = entry;
          const { entries, dup } = toEntries(scopeKey, page.items);
          let written = 0;
          let skipped = 0;
          let replay = false;
          if (entries.length > 0) {
            const args = { scope: { ...scope }, scopeKey, pageKey: entry.pageKey, epoch: state.epoch, entries };
            let res;
            try {
              res = await retrying(
                async () => {
                  m.commitAttempts += 1;
                  const r = await sink.commitPage(args);
                  if (!r || !Number.isInteger(r.written) || !Number.isInteger(r.skipped)) {
                    throw new RecoveryError('INVALID_SINK_RESULT', 'sink.commitPage 返回值非法');
                  }
                  return r;
                },
                {
                  counterRetry: 'commitRetries',
                  isFatal: (e) => e?.code === 'STALE_FENCE' || (e instanceof RecoveryError && !e.retriable),
                },
              );
            } catch (e) {
              if (e?.code === 'STALE_FENCE') throw new RecoveryError('SCOPE_CONFLICT', '写入被围栏拒绝：已有更新的持有者', { cause: e });
              if (typeof sink.revertPage === 'function') {
                try {
                  await sink.revertPage({ scopeKey, pageKey: entry.pageKey, epoch: state.epoch });
                  m.compensations += 1;
                } catch {
                  m.compensationFailures += 1;
                }
              }
              throw wrap(e, 'SINK_FAILED', true);
            }
            written = res.written;
            skipped = res.skipped;
            replay = res.replay === true;
          }
          const empty = entries.length === 0;
          const duplicate = !replay && !empty && written === 0;
          consecutiveDup = duplicate ? consecutiveDup + 1 : 0;
          if (consecutiveDup > cfg.maxConsecutiveDuplicatePages) {
            throw new RecoveryError('DUPLICATE_LOOP', `连续 ${consecutiveDup} 个整页重复：来源疑似卡死重放`);
          }
          m.pagesCommitted += 1;
          m.itemsProcessed += entries.length;
          m.itemsWritten += written;
          m.itemsSkipped += skipped;
          m.itemsInPageDuplicates += dup;
          if (replay) m.pagesReplayed += 1;
          if (duplicate) m.pagesDuplicate += 1;
          if (empty) m.pagesEmpty += 1;
          run.pages += 1;
          run.written += written;
          run.skipped += skipped;
          run.inPageDuplicates += dup;
          if (replay) run.replayedPages += 1;
          if (duplicate) run.duplicatePages += 1;
          if (empty) run.emptyPages += 1;

          const advance = {
            pagesCommitted: state.pagesCommitted + 1,
            itemsSeen: state.itemsSeen + entries.length,
            recentCursors: trimWindow([...state.recentCursors, entry.cursorIn ?? START], cfg.dedupeWindow),
          };
          if (!page.end) {
            state = await persistState(scopeKey, state, { ...advance, cursor: page.nextCursor });
          } else {
            const proof = ['explicit-end-flag'];
            let mismatch = null;
            if (typeof source.expectedTotal === 'function' && typeof sink.count === 'function') {
              const expected = await source.expectedTotal({ scope: { ...scope }, signal: ac.signal });
              if (expected !== null && expected !== undefined) {
                const actual = await sink.count({ scopeKey, scope: { ...scope } });
                if (actual === expected) proof.push('total-match');
                else mismatch = { expected, actual };
              }
            }
            if (mismatch) {
              // 游标停在最后一页：恢复时会幂等重放该页并重新核验
              outcome = {
                status: 'end_unverified',
                error: new RecoveryError('END_MISMATCH', `声明结束但总量不符 expected=${mismatch.expected} actual=${mismatch.actual}`, { details: mismatch }),
              };
            } else {
              state = await persistState(scopeKey, state, {
                ...advance,
                cursor: null,
                status: 'complete',
                leaseUntil: 0,
                lastError: null,
                completion: { proof, pages: advance.pagesCommitted, items: advance.itemsSeen, finalPageKey: entry.pageKey },
              });
              outcome = { status: 'complete', reason: 'end_proven' };
            }
          }
          report = {
            type: 'page',
            scopeKey,
            pageKey: entry.pageKey,
            cursorIn: entry.cursorIn,
            cursorOut: page.nextCursor,
            items: entries.length,
            written,
            skipped,
            replay,
            duplicate,
            empty,
            end: page.end,
          };
        } catch (e) {
          releaseEntry(entry);
          outcome = { status: 'failed', error: wrap(e, 'RECOVERY_FAILED', true) };
          break;
        }
        releaseEntry(entry);
        yield report;
      }

      // ---- 收尾 ----
      ac.abort();
      await producerPromise;
      for (const e of buffer.splice(0)) releaseEntry(e);
      userSignal?.removeEventListener('abort', onUserAbort);

      const err = outcome.error ?? null;
      if (outcome.status !== 'complete') {
        if (err?.code === 'SCOPE_CONFLICT') {
          persisted = false; // 已失去所有权，不覆盖他人状态
        } else {
          try {
            state = await persistState(scopeKey, state, {
              status: outcome.status,
              leaseUntil: 0,
              lastError: err ? { code: err.code, message: String(err.message).slice(0, 200) } : null,
            });
          } catch {
            persisted = false; // 视同崩溃：状态保持 running，待租约过期后接管
          }
        }
        if (outcome.status === 'cancelled') m.scopesCancelled += 1;
        else m.scopesFailed += 1;
      } else {
        m.scopesCompleted += 1;
      }
      finalized = true;
      yield {
        type: 'done',
        result: baseResult(outcome.status, outcome.reason ?? err?.code ?? null, {
          error: err ? { code: err.code, message: String(err.message), retriable: err.retriable, details: err.details ?? null } : null,
        }),
      };
    } finally {
      if (!finalized && state) {
        // 消费者提前 break/return 或意外异常：释放资源并把状态落为 cancelled
        ac.abort();
        try {
          await producerPromise;
        } catch {
          /* 忽略 */
        }
        for (const e of buffer.splice(0)) releaseEntry(e);
        userSignal?.removeEventListener('abort', onUserAbort);
        try {
          await persistState(scopeKey, state, { status: 'cancelled', leaseUntil: 0, lastError: { code: 'CONSUMER_STOPPED', message: 'consumer stopped' } });
          m.scopesCancelled += 1;
        } catch {
          /* 保持原状态，租约到期后可接管 */
        }
      }
      active.delete(scopeKey);
    }
  }

  async function drain(gen) {
    let result = null;
    const pages = [];
    for await (const ev of gen) {
      if (ev.type === 'done') result = ev.result;
      else if (ev.type === 'page') pages.push(ev);
    }
    return { result, pages };
  }

  const recoverScope = async (scope, opts) => (await drain(iterate(scope, opts))).result;

  // ---------- 多日 ----------
  async function* iterateDays(range, opts = {}) {
    if (!range || !Array.isArray(range.days) || range.days.length === 0) {
      throw new RecoveryError('INVALID_RANGE', 'days 必须为非空数组');
    }
    if (range.days.length > cfg.maxDays) throw new RecoveryError('INVALID_RANGE', `天数超过上限 ${cfg.maxDays}`);
    const days = [...new Set(range.days)].sort();
    const scopes = days.map((day) => validateScope({ day, storeId: range.storeId, platform: range.platform, taskId: range.taskId }));
    const onFailure = opts.onDayFailure === 'continue' ? 'continue' : 'stop';
    const summary = { completedDays: [], alreadyCompleteDays: [], failedDays: [], cancelledDay: null, pendingDays: [], endUnverifiedDays: [] };
    let stopped = false;
    for (const scope of scopes) {
      if (stopped) {
        summary.pendingDays.push(scope.day);
        continue;
      }
      for await (const ev of iterate(scope, opts)) {
        yield { ...ev, day: scope.day };
        if (ev.type !== 'done') continue;
        const r = ev.result;
        if (r.status === 'complete') (r.alreadyComplete ? summary.alreadyCompleteDays : summary.completedDays).push(scope.day);
        else if (r.status === 'cancelled') {
          summary.cancelledDay = scope.day;
          stopped = true;
        } else {
          (r.status === 'end_unverified' ? summary.endUnverifiedDays : summary.failedDays).push({ day: scope.day, code: r.error?.code ?? r.status });
          if (onFailure === 'stop') stopped = true;
        }
      }
    }
    summary.complete =
      summary.failedDays.length === 0 &&
      summary.endUnverifiedDays.length === 0 &&
      summary.cancelledDay === null &&
      summary.pendingDays.length === 0;
    yield { type: 'range-done', summary };
  }

  async function recoverRange(range, opts) {
    let summary = null;
    const days = {};
    for await (const ev of iterateDays(range, opts)) {
      if (ev.type === 'done') days[ev.day] = ev.result;
      if (ev.type === 'range-done') summary = ev.summary;
    }
    return { summary, days };
  }

  // ---------- 回滚（两阶段，可重入） ----------
  async function rollback(scopeInput) {
    const scope = validateScope(scopeInput);
    const scopeKey = scopeKeyOf(scope);
    if (active.has(scopeKey)) throw new RecoveryError('SCOPE_BUSY', `scope 正在本进程运行：${scopeKey}`);
    active.add(scopeKey);
    try {
      const loaded = await loadState(scopeKey);
      if (!loaded) return { scopeKey, rolledBack: false, reason: 'nothing_to_roll_back' };
      if (loaded.status === 'running' && loaded.leaseUntil > clock()) {
        throw new RecoveryError('SCOPE_BUSY', `租约未过期，不能回滚：${scopeKey}`);
      }
      let state = loaded;
      if (state.status !== 'rolling_back') {
        state = await persistState(scopeKey, state, { status: 'rolling_back', epoch: state.epoch + 1, leaseUntil: clock() + cfg.leaseMs });
      }
      try {
        await retrying(() => sink.revertScope({ scopeKey, epoch: state.epoch }), {
          counterRetry: 'commitRetries',
          isFatal: (e) => e?.code === 'STALE_FENCE',
        });
      } catch (e) {
        await persistState(scopeKey, state, { leaseUntil: 0, lastError: { code: 'ROLLBACK_FAILED', message: String(e?.message).slice(0, 200) } }).catch(() => {});
        throw wrap(e, 'ROLLBACK_FAILED', true);
      }
      await persistState(scopeKey, state, {
        status: 'rolled_back',
        cursor: null,
        pagesCommitted: 0,
        itemsSeen: 0,
        recentCursors: [],
        completion: null,
        lastError: null,
        leaseUntil: 0,
      });
      m.rollbacks += 1;
      return { scopeKey, rolledBack: true, epoch: state.epoch };
    } finally {
      active.delete(scopeKey);
    }
  }

  async function status(scopeInput) {
    const scopeKey = scopeKeyOf(scopeInput);
    return loadState(scopeKey);
  }

  // ---------- 有界内存可验证指标 ----------
  const bounds = () => ({
    maxResidentPages: cfg.maxResidentPages,
    maxResidentPagesPerScope: cfg.perScopeCap,
    maxPageItems: cfg.maxPageItems,
    maxResidentItems: cfg.maxResidentItems,
    stateByteBound: cfg.stateByteBound,
    dedupeWindow: cfg.dedupeWindow,
  });

  const metrics = () => ({ ...m, activeScopes: active.size, bounds: bounds() });

  function verifyBounds() {
    const violations = [];
    const b = bounds();
    if (m.peakResidentPages > b.maxResidentPages) violations.push(`peakResidentPages ${m.peakResidentPages} > ${b.maxResidentPages}`);
    if (m.peakScopeResidentPages > b.maxResidentPagesPerScope) violations.push(`peakScopeResidentPages ${m.peakScopeResidentPages} > ${b.maxResidentPagesPerScope}`);
    if (m.peakResidentItems > b.maxResidentItems) violations.push(`peakResidentItems ${m.peakResidentItems} > ${b.maxResidentItems}`);
    if (m.maxStateBytes > b.stateByteBound) violations.push(`maxStateBytes ${m.maxStateBytes} > ${b.stateByteBound}`);
    const idle = active.size === 0;
    if (idle && (m.residentPages !== 0 || m.residentItems !== 0)) {
      violations.push(`空闲时仍有驻留：pages=${m.residentPages} items=${m.residentItems}`);
    }
    return { ok: violations.length === 0, violations, idle };
  }

  return { iterate, recoverScope, iterateDays, recoverRange, rollback, status, metrics, verifyBounds, config: Object.freeze({ ...cfg }) };
}
