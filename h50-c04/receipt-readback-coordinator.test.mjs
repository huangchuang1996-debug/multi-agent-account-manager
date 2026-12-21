import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as yieldTurn } from 'node:timers/promises';

import {
  createReadbackCoordinator,
  compositeKeyOf,
  scopeKeyOf,
  fingerprintOf,
  emptyState,
  ReadbackError,
} from './receipt-readback-coordinator.mjs';

// ---------- 虚构样例与内存假端口（无任何真实写入） ----------

const SCOPE_A = Object.freeze({ businessDay: '2026-12-01', storeId: 'S-DEMO-001', platform: 'demo-pf-a', taskId: 'T-0001' });
const SCOPE_B = Object.freeze({ businessDay: '2026-12-01', storeId: 'S-DEMO-002', platform: 'demo-pf-b', taskId: 'T-0002' });

function makeReceipts(scope, count, { prefix = 'R', base = 100 } = {}) {
  return Array.from({ length: count }, (_, i) =>
    Object.freeze({ ...scope, receiptId: `${prefix}-${String(i + 1).padStart(4, '0')}`, amountCents: base + i }),
  );
}

function expectedTotals(items) {
  const unique = new Map();
  for (const it of items) if (!unique.has(compositeKeyOf(it))) unique.set(compositeKeyOf(it), it);
  let amountCents = 0;
  for (const it of unique.values()) amountCents += it.amountCents;
  return { count: unique.size, amountCents };
}

function createMemoryPersistence() {
  let version = 0;
  let blob = null;
  const stats = { loads: 0, saves: 0, commits: 0, conflicts: 0 };
  const saveFaults = new Map();
  let loadFailures = 0;
  const hooks = { beforeSave: null };
  return {
    stats,
    saveFaults,
    hooks,
    failNextLoads(n) {
      loadFailures = n;
    },
    async load() {
      stats.loads += 1;
      if (loadFailures > 0) {
        loadFailures -= 1;
        throw new Error('模拟：持久化读取失败');
      }
      return blob === null ? null : { version, data: JSON.parse(blob) };
    },
    async save({ expectedVersion, data }) {
      stats.saves += 1;
      const call = stats.saves;
      if (hooks.beforeSave) await hooks.beforeSave(call);
      const fault = saveFaults.get(call);
      if (fault === 'before') throw new Error('模拟：落盘失败（未写入）');
      if (expectedVersion !== version) {
        stats.conflicts += 1;
        const err = new Error('模拟：版本冲突');
        err.code = 'VERSION_CONFLICT';
        throw err;
      }
      blob = JSON.stringify(data);
      version += 1;
      stats.commits += 1;
      if (fault === 'after') throw new Error('模拟：已写入但回执丢失');
      return { version };
    },
    forceRaw(raw, v = 1) {
      blob = JSON.stringify(raw);
      version = v;
    },
    peek() {
      return blob === null ? null : { version, data: JSON.parse(blob) };
    },
  };
}

function createReceiptSource({ pageSize = 3, overlap = 0 } = {}) {
  const data = new Map();
  const calls = [];
  const fetchFaults = new Set();
  const stallAt = new Set();
  let fetches = 0;
  return {
    calls,
    fetchFaults,
    stallAt,
    add(items) {
      for (const it of items) {
        const key = scopeKeyOf(it);
        data.set(key, Object.freeze([...(data.get(key) ?? []), Object.freeze(it)]));
      }
    },
    dump() {
      return JSON.stringify([...data.entries()]);
    },
    async fetchPage({ businessDay, storeId, platform, taskId, cursor }) {
      fetches += 1;
      calls.push({ n: fetches, scopeKey: scopeKeyOf({ businessDay, storeId, platform, taskId }), cursor });
      await yieldTurn();
      if (fetchFaults.has(fetches)) throw new Error('模拟：回执接口读取超时');
      const list = data.get(scopeKeyOf({ businessDay, storeId, platform, taskId })) ?? [];
      const offset = cursor === null ? 0 : Number(String(cursor).slice(2));
      const end = offset + pageSize;
      const items = list.slice(offset, end);
      if (stallAt.has(fetches)) return { items, nextCursor: cursor ?? 'o:0' };
      return { items, nextCursor: end >= list.length ? null : `o:${end - overlap}` };
    },
  };
}

async function assertExact(persistence, scope, items) {
  const snap = persistence.peek();
  const entry = snap.data.scopes[scopeKeyOf(scope)];
  assert.deepEqual({ count: entry.count, amountCents: entry.amountCents }, expectedTotals(items));
  const seenForScope = Object.keys(snap.data.seen).filter((k) => JSON.stringify(JSON.parse(k).slice(0, 4)) === scopeKeyOf(scope));
  assert.equal(seenForScope.length, expectedTotals(items).count);
}

// ---------- 复合键 ----------

describe('复合键 businessDay+storeId+platform+taskId+receiptId', () => {
  test('分隔符不会造成键碰撞', () => {
    const a = { businessDay: '2026-12-01', storeId: 'S|1', platform: 'p', taskId: 't', receiptId: 'r' };
    const b = { businessDay: '2026-12-01', storeId: 'S', platform: '1|p', taskId: 't', receiptId: 'r' };
    assert.notEqual(compositeKeyOf(a), compositeKeyOf(b));
  });

  test('任一字段不同即为不同键', () => {
    const base = { businessDay: '2026-12-01', storeId: 's', platform: 'p', taskId: 't', receiptId: 'r' };
    const keys = new Set([compositeKeyOf(base)]);
    for (const [f, v] of Object.entries({ businessDay: '2026-12-02', storeId: 's2', platform: 'p2', taskId: 't2', receiptId: 'r2' })) {
      keys.add(compositeKeyOf({ ...base, [f]: v }));
    }
    assert.equal(keys.size, 6);
  });

  test('缺字段与非法营业日被拒绝', () => {
    const base = { businessDay: '2026-12-01', storeId: 's', platform: 'p', taskId: 't', receiptId: 'r' };
    assert.throws(() => compositeKeyOf({ ...base, receiptId: '' }), { code: 'INVALID_KEY' });
    assert.throws(() => compositeKeyOf({ ...base, taskId: 7 }), { code: 'INVALID_KEY' });
    assert.throws(() => compositeKeyOf({ ...base, businessDay: '2026-02-30' }), { code: 'INVALID_KEY' });
    assert.throws(() => compositeKeyOf({ ...base, businessDay: '20261201' }), { code: 'INVALID_KEY' });
  });

  test('指纹与字段顺序无关', () => {
    assert.equal(fingerprintOf({ a: 1, b: { c: 2, d: 3 } }), fingerprintOf({ b: { d: 3, c: 2 }, a: 1 }));
  });
});

// ---------- 基本回读 ----------

describe('只读回读与去重', () => {
  test('多页回读计数与金额精确，回执源不被修改', async () => {
    const items = makeReceipts(SCOPE_A, 10);
    const source = createReceiptSource({ pageSize: 3 });
    source.add(items);
    const before = source.dump();
    const persistence = createMemoryPersistence();
    const c = createReadbackCoordinator({ persistence, source });

    const report = await c.syncScope(SCOPE_A);
    assert.equal(report.accepted, 10);
    assert.equal(report.duplicates, 0);
    assert.equal(report.caughtUp, true);
    assert.equal(report.pages, 4);
    await assertExact(persistence, SCOPE_A, items);
    assert.equal(source.dump(), before);
  });

  test('只访问回执源的 fetchPage，不调用任何其他方法', async () => {
    const inner = createReceiptSource({ pageSize: 4 });
    inner.add(makeReceipts(SCOPE_A, 5));
    const touched = new Set();
    const source = new Proxy(inner, {
      get(target, prop, recv) {
        touched.add(String(prop));
        return Reflect.get(target, prop, recv);
      },
      set() {
        throw new Error('禁止写入回执源');
      },
    });
    const c = createReadbackCoordinator({ persistence: createMemoryPersistence(), source });
    await c.syncScope(SCOPE_A);
    assert.deepEqual([...touched], ['fetchPage']);
  });

  test('模块本身不引入任何 IO 能力', async () => {
    const src = await readFile(new URL('./receipt-readback-coordinator.mjs', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /^\s*import\s/m);
    assert.doesNotMatch(src, /\b(require|fetch|process|XMLHttpRequest|WebSocket)\s*[.(]/);
  });

  test('重叠分页与页内重复不双计', async () => {
    const items = makeReceipts(SCOPE_A, 11);
    const withDupes = [...items.slice(0, 5), items[2], items[4], ...items.slice(5), items[10]];
    const source = createReceiptSource({ pageSize: 4, overlap: 2 });
    source.add(withDupes);
    const persistence = createMemoryPersistence();
    const c = createReadbackCoordinator({ persistence, source });

    const report = await c.syncScope(SCOPE_A);
    assert.equal(report.accepted, 11);
    assert.ok(report.duplicates >= 3);
    await assertExact(persistence, SCOPE_A, items);
  });

  test('重复执行回读是幂等的', async () => {
    const items = makeReceipts(SCOPE_A, 7);
    const source = createReceiptSource({ pageSize: 3 });
    source.add(items);
    const persistence = createMemoryPersistence();
    const c = createReadbackCoordinator({ persistence, source });
    await c.syncScope(SCOPE_A);
    for (let i = 0; i < 3; i += 1) {
      const again = await c.syncScope(SCOPE_A);
      assert.equal(again.accepted, 0);
      assert.equal(again.pages, 1);
    }
    await assertExact(persistence, SCOPE_A, items);
  });

  test('同 receiptId 在不同范围内分别计数，越界回执被拒收', async () => {
    const a = makeReceipts(SCOPE_A, 3);
    const b = makeReceipts(SCOPE_B, 3);
    const source = createReceiptSource({ pageSize: 10 });
    source.add([...a, ...b]);
    const foreign = Object.freeze({ ...SCOPE_B, receiptId: 'R-9999', amountCents: 1 });
    const origFetch = source.fetchPage.bind(source);
    source.fetchPage = async (args) => {
      const page = await origFetch(args);
      return args.storeId === SCOPE_A.storeId ? { ...page, items: [...page.items, foreign, { ...SCOPE_A, receiptId: 'R-BAD', amountCents: 1.5 }, null] } : page;
    };
    const persistence = createMemoryPersistence();
    const c = createReadbackCoordinator({ persistence, source });

    const ra = await c.syncScope(SCOPE_A);
    const rb = await c.syncScope(SCOPE_B);
    assert.equal(ra.accepted, 3);
    assert.equal(ra.rejected, 3);
    assert.deepEqual(ra.rejections.map((r) => r.code), ['SCOPE_MISMATCH', 'INVALID_RECEIPT', 'INVALID_RECEIPT']);
    assert.equal(rb.accepted, 3);
    await assertExact(persistence, SCOPE_A, a);
    await assertExact(persistence, SCOPE_B, b);
  });

  test('同键不同内容记为冲突，保留首个版本且重读不重复记冲突', async () => {
    const items = makeReceipts(SCOPE_A, 3);
    const altered = Object.freeze({ ...items[1], amountCents: 99999 });
    const source = createReceiptSource({ pageSize: 10 });
    source.add([...items, altered]);
    const persistence = createMemoryPersistence();
    const c = createReadbackCoordinator({ persistence, source });

    const first = await c.syncScope(SCOPE_A);
    assert.equal(first.accepted, 3);
    assert.equal(first.conflicts, 1);
    const second = await c.syncScope(SCOPE_A);
    assert.equal(second.conflicts, 0);
    await assertExact(persistence, SCOPE_A, items);
    assert.equal(Object.keys(persistence.peek().data.conflicts).length, 1);
  });

  test('追平后新增回执只计增量', async () => {
    const items = makeReceipts(SCOPE_A, 8);
    const source = createReceiptSource({ pageSize: 3 });
    source.add(items);
    const persistence = createMemoryPersistence();
    const c = createReadbackCoordinator({ persistence, source });
    await c.syncScope(SCOPE_A);

    const extra = makeReceipts(SCOPE_A, 12).slice(8);
    source.add(extra);
    const report = await c.syncScope(SCOPE_A);
    assert.equal(report.accepted, 4);
    assert.equal(report.duplicates, 2);
    await assertExact(persistence, SCOPE_A, [...items, ...extra]);
  });
});

// ---------- 失败与恢复 ----------

describe('读取失败、落盘失败与崩溃重建', () => {
  test('读取失败不推进游标，重试后从断点续读', async () => {
    const items = makeReceipts(SCOPE_A, 10);
    const source = createReceiptSource({ pageSize: 3 });
    source.add(items);
    source.fetchFaults.add(3);
    const persistence = createMemoryPersistence();
    const c = createReadbackCoordinator({ persistence, source });

    const err = await c.syncScope(SCOPE_A).catch((e) => e);
    assert.ok(err instanceof ReadbackError);
    assert.equal(err.code, 'READ_FAILED');
    assert.equal(err.details.report.pages, 2);
    assert.equal(persistence.peek().data.scopes[scopeKeyOf(SCOPE_A)].cursor, 'o:6');

    const report = await c.syncScope(SCOPE_A);
    assert.equal(source.calls.at(-report.pages).cursor, 'o:6');
    assert.equal(report.accepted, 4);
    await assertExact(persistence, SCOPE_A, items);
  });

  test('落盘失败（未写入）后同一实例重试不丢不双计', async () => {
    const items = makeReceipts(SCOPE_A, 10);
    const source = createReceiptSource({ pageSize: 3 });
    source.add(items);
    const persistence = createMemoryPersistence();
    persistence.saveFaults.set(2, 'before');
    const c = createReadbackCoordinator({ persistence, source });

    await assert.rejects(c.syncScope(SCOPE_A), { code: 'PERSIST_FAILED' });
    const report = await c.syncScope(SCOPE_A);
    assert.equal(report.accepted, 7);
    await assertExact(persistence, SCOPE_A, items);
  });

  test('落盘已写入但回执丢失时，重试依靠去重不双计', async () => {
    const items = makeReceipts(SCOPE_A, 10);
    const source = createReceiptSource({ pageSize: 3 });
    source.add(items);
    const persistence = createMemoryPersistence();
    persistence.saveFaults.set(2, 'after');
    const c = createReadbackCoordinator({ persistence, source });

    await assert.rejects(c.syncScope(SCOPE_A), { code: 'PERSIST_FAILED' });
    const report = await c.syncScope(SCOPE_A);
    assert.equal(report.accepted, 4);
    assert.equal(persistence.stats.conflicts, 0);
    await assertExact(persistence, SCOPE_A, items);
  });

  test('任意崩溃点 × 任意失败模式：重建实例后都不丢不双计', async () => {
    const items = makeReceipts(SCOPE_A, 10);
    const cases = [];
    for (let n = 1; n <= 5; n += 1) {
      cases.push({ kind: 'save', mode: 'before', n });
      cases.push({ kind: 'save', mode: 'after', n });
      cases.push({ kind: 'fetch', n });
    }
    for (const cs of cases) {
      const source = createReceiptSource({ pageSize: 3, overlap: 1 });
      source.add(items);
      const persistence = createMemoryPersistence();
      if (cs.kind === 'save') persistence.saveFaults.set(cs.n, cs.mode);
      else source.fetchFaults.add(cs.n);

      const crashed = createReadbackCoordinator({ persistence, source });
      const err = await crashed.syncScope(SCOPE_A).catch((e) => e);
      assert.ok(err instanceof ReadbackError, `用例 ${JSON.stringify(cs)} 应失败`);

      const rebuilt = createReadbackCoordinator({ persistence, source });
      const summary = await rebuilt.recover();
      assert.ok(summary.seen <= items.length);
      const report = await rebuilt.syncScope(SCOPE_A);
      assert.equal(report.caughtUp, true, JSON.stringify(cs));
      assert.equal(report.accepted, items.length - summary.seen, JSON.stringify(cs));
      await assertExact(persistence, SCOPE_A, items);

      const third = createReadbackCoordinator({ persistence, source });
      assert.equal((await third.syncScope(SCOPE_A)).accepted, 0);
      await assertExact(persistence, SCOPE_A, items);
    }
  });

  test('持久化读取失败时报错，恢复后正常续读', async () => {
    const items = makeReceipts(SCOPE_A, 5);
    const source = createReceiptSource({ pageSize: 2 });
    source.add(items);
    const persistence = createMemoryPersistence();
    const c1 = createReadbackCoordinator({ persistence, source });
    persistence.saveFaults.set(2, 'before');
    await assert.rejects(c1.syncScope(SCOPE_A), { code: 'PERSIST_FAILED' });

    const c2 = createReadbackCoordinator({ persistence, source });
    persistence.failNextLoads(1);
    await assert.rejects(c2.syncScope(SCOPE_A), { code: 'LOAD_FAILED' });
    const report = await c2.syncScope(SCOPE_A);
    assert.equal(report.accepted, 3);
    await assertExact(persistence, SCOPE_A, items);
  });

  test('损坏快照拒绝启动，不以空状态覆盖', async () => {
    const persistence = createMemoryPersistence();
    persistence.forceRaw({ schema: 1, scopes: {}, seen: 'oops', conflicts: {} }, 3);
    const source = createReceiptSource();
    source.add(makeReceipts(SCOPE_A, 2));
    const c = createReadbackCoordinator({ persistence, source });
    await assert.rejects(c.syncScope(SCOPE_A), { code: 'CORRUPT_STATE' });
    assert.equal(persistence.stats.saves, 0);
    assert.equal(persistence.peek().version, 3);
  });

  test('分页结构不合法视为读取失败，状态不变', async () => {
    const persistence = createMemoryPersistence();
    const c = createReadbackCoordinator({ persistence, source: { fetchPage: async () => ({ items: 'x' }) } });
    await assert.rejects(c.syncScope(SCOPE_A), { code: 'BAD_PAGE' });
    assert.equal(persistence.stats.saves, 0);
  });
});

// ---------- 并发与分页异常 ----------

describe('并发与重复分页', () => {
  test('同一实例并发调用串行化，不双计', async () => {
    const a = makeReceipts(SCOPE_A, 9);
    const b = makeReceipts(SCOPE_B, 6);
    const source = createReceiptSource({ pageSize: 2, overlap: 1 });
    source.add([...a, ...b]);
    const persistence = createMemoryPersistence();
    const c = createReadbackCoordinator({ persistence, source });

    const reports = await Promise.all([
      c.syncScope(SCOPE_A),
      c.syncScope(SCOPE_B),
      c.syncScope(SCOPE_A),
      c.syncScope(SCOPE_A),
      c.syncScope(SCOPE_B),
    ]);
    assert.equal(reports.filter((r) => r.scopeKey === scopeKeyOf(SCOPE_A)).reduce((s, r) => s + r.accepted, 0), 9);
    assert.equal(reports.filter((r) => r.scopeKey === scopeKeyOf(SCOPE_B)).reduce((s, r) => s + r.accepted, 0), 6);
    assert.equal(persistence.stats.conflicts, 0);
    await assertExact(persistence, SCOPE_A, a);
    await assertExact(persistence, SCOPE_B, b);
  });

  test('多实例共享持久化并发回读：版本冲突重试后不丢不双计', async () => {
    const a = makeReceipts(SCOPE_A, 12);
    const b = makeReceipts(SCOPE_B, 7);
    const source = createReceiptSource({ pageSize: 3, overlap: 1 });
    source.add([...a, ...b]);
    const persistence = createMemoryPersistence();
    persistence.hooks.beforeSave = async (call) => {
      for (let i = 0; i < (call * 7) % 4; i += 1) await yieldTurn();
    };
    const instances = Array.from({ length: 3 }, () => createReadbackCoordinator({ persistence, source, maxConflictRetries: 20 }));

    const reports = await Promise.all([
      instances[0].syncScope(SCOPE_A),
      instances[1].syncScope(SCOPE_A),
      instances[2].syncScope(SCOPE_B),
      instances[1].syncScope(SCOPE_B),
      instances[2].syncScope(SCOPE_A),
    ]);
    assert.ok(persistence.stats.conflicts > 0, '应当发生过版本冲突');
    assert.equal(reports.filter((r) => r.scopeKey === scopeKeyOf(SCOPE_A)).reduce((s, r) => s + r.accepted, 0), 12);
    assert.equal(reports.filter((r) => r.scopeKey === scopeKeyOf(SCOPE_B)).reduce((s, r) => s + r.accepted, 0), 7);
    await assertExact(persistence, SCOPE_A, a);
    await assertExact(persistence, SCOPE_B, b);
  });

  test('并发叠加崩溃：一个实例中途落盘失败，其余实例与重建实例补齐', async () => {
    const items = makeReceipts(SCOPE_A, 15);
    const source = createReceiptSource({ pageSize: 4, overlap: 2 });
    source.add(items);
    const persistence = createMemoryPersistence();
    persistence.saveFaults.set(3, 'after');
    persistence.saveFaults.set(5, 'before');
    persistence.hooks.beforeSave = async () => yieldTurn();
    const x = createReadbackCoordinator({ persistence, source, maxConflictRetries: 20 });
    const y = createReadbackCoordinator({ persistence, source, maxConflictRetries: 20 });

    const settled = await Promise.allSettled([x.syncScope(SCOPE_A), y.syncScope(SCOPE_A)]);
    assert.ok(settled.some((s) => s.status === 'rejected'));
    const rebuilt = createReadbackCoordinator({ persistence, source });
    const report = await rebuilt.syncScope(SCOPE_A);
    assert.equal(report.caughtUp, true);
    await assertExact(persistence, SCOPE_A, items);
  });

  test('游标原地打转时停止，不死循环也不双计', async () => {
    const items = makeReceipts(SCOPE_A, 9);
    const source = createReceiptSource({ pageSize: 3 });
    source.add(items);
    source.stallAt.add(2);
    const persistence = createMemoryPersistence();
    const c = createReadbackCoordinator({ persistence, source });

    const stalled = await c.syncScope(SCOPE_A);
    assert.equal(stalled.stalled, true);
    assert.equal(stalled.accepted, 6);
    const resumed = await c.syncScope(SCOPE_A);
    assert.equal(resumed.caughtUp, true);
    assert.equal(resumed.accepted, 3);
    await assertExact(persistence, SCOPE_A, items);
  });

  test('单次运行页数上限生效，后续运行接续', async () => {
    const items = makeReceipts(SCOPE_A, 10);
    const source = createReceiptSource({ pageSize: 2 });
    source.add(items);
    const persistence = createMemoryPersistence();
    const c = createReadbackCoordinator({ persistence, source, maxPagesPerRun: 2 });
    const r1 = await c.syncScope(SCOPE_A);
    assert.equal(r1.pageLimitHit, true);
    assert.equal(r1.accepted, 4);
    let total = r1.accepted;
    for (let i = 0; i < 5 && !(await c.getScope(SCOPE_A)).caughtUp; i += 1) total += (await c.syncScope(SCOPE_A)).accepted;
    assert.equal(total, 10);
    await assertExact(persistence, SCOPE_A, items);
  });

  test('持续版本冲突时有界失败', async () => {
    const persistence = createMemoryPersistence();
    persistence.save = async () => {
      const err = new Error('永远冲突');
      err.code = 'VERSION_CONFLICT';
      throw err;
    };
    const source = createReceiptSource();
    source.add(makeReceipts(SCOPE_A, 2));
    const c = createReadbackCoordinator({ persistence, source, maxConflictRetries: 3 });
    const err = await c.syncScope(SCOPE_A).catch((e) => e);
    assert.equal(err.code, 'CONFLICT_EXHAUSTED');
    assert.equal(err.details.report.casRetries, 3);
  });
});

describe('端口校验', () => {
  test('缺失端口方法时构造失败', () => {
    assert.throws(() => createReadbackCoordinator({ source: { fetchPage() {} } }), TypeError);
    assert.throws(() => createReadbackCoordinator({ persistence: { load() {}, save() {} }, source: {} }), TypeError);
  });

  test('空持久化从空状态开始', async () => {
    const c = createReadbackCoordinator({ persistence: createMemoryPersistence(), source: createReceiptSource() });
    assert.deepEqual(await c.recover(), { version: 0, scopes: 0, seen: 0, conflictKeys: 0 });
    assert.deepEqual(emptyState(), { schema: 1, scopes: {}, seen: {}, conflicts: {} });
  });
});
