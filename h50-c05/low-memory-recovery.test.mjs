// 仅使用 node:test 与虚构内存端口；无网络、无真实定时器依赖（仅 setImmediate 让出事件循环）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecoverer, RecoveryError, scopeKeyOf, validateScope } from './low-memory-recovery.mjs';

const tick = () => new Promise((r) => setImmediate(r));

// ---------- 虚构端口 ----------

function makeStore() {
  const map = new Map();
  const s = {
    map,
    crashed: false,
    saves: 0,
    crashAtSave: null,
    guard() {
      if (s.crashed) throw new Error('store crashed');
    },
    async load(key) {
      s.guard();
      const v = map.get(key);
      return v ? structuredClone(v) : null;
    },
    async save(key, state, expectedRev) {
      s.guard();
      s.saves += 1;
      if (s.crashAtSave === s.saves) {
        s.crashed = true;
        throw new Error('store crashed on save');
      }
      const cur = map.get(key);
      if ((cur?.rev ?? 0) !== expectedRev) return { ok: false };
      const rev = expectedRev + 1;
      map.set(key, structuredClone({ ...state, rev }));
      return { ok: true, rev };
    },
  };
  return s;
}

function makeSink() {
  const items = new Map(); // scopeKey -> Map(id -> {value,pageKey})
  const pages = new Map(); // pageKey -> {scopeKey, ids:Set}
  const epochs = new Map();
  const s = {
    items,
    pages,
    commitCalls: 0,
    partialFailures: 0, // 接下来 N 次 commit：先写一半再抛错（非原子写者）
    failRevertScope: 0,
    reverted: [],
    fence(scopeKey, epoch) {
      const seen = epochs.get(scopeKey) ?? 0;
      if (epoch < seen) throw Object.assign(new Error('stale'), { code: 'STALE_FENCE' });
      epochs.set(scopeKey, epoch);
    },
    async commitPage({ scopeKey, pageKey, epoch, entries }) {
      s.commitCalls += 1;
      s.fence(scopeKey, epoch);
      const bucket = items.get(scopeKey) ?? new Map();
      items.set(scopeKey, bucket);
      const replay = pages.has(pageKey);
      const ledger = pages.get(pageKey) ?? { scopeKey, ids: new Set() };
      pages.set(pageKey, ledger);
      let written = 0;
      let skipped = 0;
      const failing = s.partialFailures > 0;
      const limit = failing ? Math.floor(entries.length / 2) : entries.length;
      for (let i = 0; i < limit; i += 1) {
        const e = entries[i];
        if (bucket.has(e.id)) skipped += 1;
        else {
          bucket.set(e.id, { value: e.value, pageKey });
          ledger.ids.add(e.id);
          written += 1;
        }
      }
      if (failing) {
        s.partialFailures -= 1;
        throw new Error('sink boom');
      }
      return { written, skipped, replay };
    },
    async revertPage({ scopeKey, pageKey }) {
      const ledger = pages.get(pageKey);
      const bucket = items.get(scopeKey);
      if (ledger && bucket) for (const id of ledger.ids) bucket.delete(id);
      pages.delete(pageKey);
      s.reverted.push(pageKey);
    },
    async revertScope({ scopeKey, epoch }) {
      s.fence(scopeKey, epoch);
      if (s.failRevertScope > 0) {
        s.failRevertScope -= 1;
        throw Object.assign(new Error('revert boom'), { retriable: false });
      }
      items.delete(scopeKey);
      for (const [k, v] of [...pages]) if (v.scopeKey === scopeKey) pages.delete(k);
    },
    async count({ scopeKey }) {
      return items.get(scopeKey)?.size ?? 0;
    },
    ids(scope) {
      return [...(items.get(scopeKeyOf(scope))?.keys() ?? [])];
    },
  };
  return s;
}

// totals: scopeKey -> 总条目数；默认 defaultTotal
function makeSource({ defaultTotal = 95, totals = {} } = {}) {
  const s = {
    calls: [],
    inflight: 0,
    maxInflight: 0,
    totals,
    defaultTotal,
    override: null, // (scopeKey, cursor, pageSize) -> page | undefined
    onCall: null, // (call) => void
    expectedDelta: 0,
    totalOf(scope) {
      return s.totals[scopeKeyOf(scope)] ?? s.defaultTotal;
    },
    async fetchPage({ scope, cursor, pageSize, signal }) {
      const scopeKey = scopeKeyOf(scope);
      const call = { scopeKey, cursor, pageSize };
      s.calls.push(call);
      s.inflight += 1;
      s.maxInflight = Math.max(s.maxInflight, s.inflight);
      try {
        s.onCall?.(call);
        await tick();
        if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        const o = s.override?.(scopeKey, cursor, pageSize, signal);
        if (o !== undefined) return await o;
        const total = s.totalOf(scope);
        const offset = cursor === null ? 0 : Number(cursor.slice(1));
        const n = Math.max(0, Math.min(pageSize, total - offset));
        const items = Array.from({ length: n }, (_, i) => ({ id: `${scopeKey}#${offset + i}`, n: offset + i }));
        const end = offset + pageSize >= total;
        return { items, nextCursor: end ? null : `c${offset + pageSize}`, end };
      } finally {
        s.inflight -= 1;
      }
    },
    async expectedTotal({ scope }) {
      return s.totalOf(scope) + s.expectedDelta;
    },
    callsFor(scope) {
      const k = scopeKeyOf(scope);
      return s.calls.filter((c) => c.scopeKey === k);
    },
  };
  return s;
}

const sc = (over = {}) => ({ day: '2026-12-01', storeId: 'S-001', platform: 'demo-pf', taskId: 'T-9', ...over });

function rig({ config = {}, source, sink, store, clock, sleep } = {}) {
  const ports = {
    source: source ?? makeSource(),
    sink: sink ?? makeSink(),
    cursorStore: store ?? makeStore(),
    clock: clock ?? (() => 1_000),
    sleep: sleep ?? (async () => {}),
  };
  const rec = createRecoverer(ports, { pageSize: 10, ...config });
  return { ...ports, store: ports.cursorStore, rec };
}

// ---------- 测试 ----------

test('scope：四元组隔离，编码不碰撞，非法输入被拒', () => {
  const a = scopeKeyOf(sc({ storeId: 'a/b', platform: 'p' }));
  const b = scopeKeyOf(sc({ storeId: 'a', platform: 'b/p' }));
  assert.notEqual(a, b);
  assert.throws(() => validateScope(sc({ day: '2026-02-30' })), { code: 'INVALID_SCOPE' });
  assert.throws(() => validateScope(sc({ day: '2026/12/01' })), { code: 'INVALID_SCOPE' });
  assert.throws(() => validateScope(sc({ taskId: '' })), { code: 'INVALID_SCOPE' });
  assert.throws(() => validateScope(sc({ storeId: 'x\ny' })), { code: 'INVALID_SCOPE' });
  assert.throws(() => createRecoverer({}), { code: 'INVALID_PORTS' });
  assert.throws(() => createRecoverer({ source: makeSource(), sink: makeSink(), cursorStore: makeStore() }, { pageSize: 0 }), {
    code: 'INVALID_CONFIG',
  });
});

test('基本恢复：分页写完、证明真结束、游标与幂等写入一致', async () => {
  const { rec, source, sink, store } = rig();
  const scope = sc();
  const r = await rec.recoverScope(scope);
  assert.equal(r.status, 'complete');
  assert.equal(r.complete, true);
  assert.deepEqual(r.completion.proof, ['explicit-end-flag', 'total-match']);
  assert.equal(r.totals.items, 95);
  assert.equal(r.totals.pages, 10);
  assert.equal(sink.ids(scope).length, 95);
  assert.equal(source.callsFor(scope).length, 10);
  assert.equal(source.calls[0].cursor, null);
  assert.ok(source.calls.every((c) => c.pageSize === 10));
  const st = store.map.get(scopeKeyOf(scope));
  assert.equal(st.status, 'complete');
  assert.equal(st.cursor, null);
  assert.ok(st.recentCursors.length <= 8);
  assert.equal(rec.verifyBounds().ok, true);
});

test('驻留页上限=1：严格串行；=3：确实预取但不越界', async () => {
  const one = rig({ config: { maxResidentPages: 1, maxResidentPagesPerScope: 1 } });
  await one.rec.recoverScope(sc());
  const m1 = one.rec.metrics();
  assert.equal(m1.peakResidentPages, 1);
  assert.equal(m1.peakResidentItems, 10);
  assert.equal(one.source.maxInflight, 1);

  const three = rig({ config: { maxResidentPages: 3, maxResidentPagesPerScope: 3 } });
  for await (const ev of three.rec.iterate(sc())) {
    if (ev.type === 'page') {
      await tick();
      await tick(); // 慢消费者，让生产者把缓冲预取满
    }
  }
  const m3 = three.rec.metrics();
  assert.equal(m3.peakResidentPages, 3);
  assert.ok(m3.peakResidentItems <= 30);
  assert.equal(three.rec.verifyBounds().ok, true);
});

test('有界内存指标：4 万条数据、驻留与状态体积保持常数上界，空闲后清零', async () => {
  const source = makeSource({ defaultTotal: 40_000 });
  const { rec } = rig({ source, config: { pageSize: 100, maxResidentPages: 2, maxResidentPagesPerScope: 2 } });
  const r = await rec.recoverScope(sc());
  assert.equal(r.status, 'complete');
  assert.equal(r.totals.items, 40_000);
  const m = rec.metrics();
  assert.equal(m.pagesCommitted, 400);
  assert.ok(m.peakResidentPages <= 2);
  assert.ok(m.peakResidentItems <= 200);
  assert.ok(m.maxStateBytes <= m.bounds.stateByteBound);
  assert.ok(m.maxStateBytes < 2048, `状态体积应与数据量无关，实际 ${m.maxStateBytes}`);
  const v = rec.verifyBounds();
  assert.deepEqual(v, { ok: true, violations: [], idle: true });
  assert.equal(m.residentPages, 0);
  assert.equal(m.activeScopes, 0);
});

test('多日断点：第二天中途取消，恢复时第一天不再拉取、第二天从持久化游标续、第三天完成', async () => {
  const days = ['2026-12-03', '2026-12-01', '2026-12-02', '2026-12-01']; // 乱序+重复
  const range = { days, storeId: 'S-001', platform: 'demo-pf', taskId: 'T-9' };
  const { rec, source, sink, store } = rig({ config: { maxResidentPages: 2, maxResidentPagesPerScope: 2 } });

  const ac = new AbortController();
  let day2Pages = 0;
  let lastCursorOut = null;
  for await (const ev of rec.iterateDays(range, { signal: ac.signal })) {
    if (ev.type === 'page' && ev.day === '2026-12-02') {
      day2Pages += 1;
      lastCursorOut = ev.cursorOut;
      if (day2Pages === 2) ac.abort();
    }
    if (ev.type === 'range-done') {
      assert.equal(ev.summary.cancelledDay, '2026-12-02');
      assert.deepEqual(ev.summary.completedDays, ['2026-12-01']);
      assert.deepEqual(ev.summary.pendingDays, ['2026-12-03']);
      assert.equal(ev.summary.complete, false);
    }
  }
  const d1 = scopeKeyOf(sc({ day: '2026-12-01' }));
  const d2 = scopeKeyOf(sc({ day: '2026-12-02' }));
  const d3 = scopeKeyOf(sc({ day: '2026-12-03' }));
  assert.equal(store.map.get(d1).status, 'complete');
  assert.equal(store.map.get(d2).status, 'cancelled');
  assert.equal(store.map.get(d2).cursor, lastCursorOut);
  assert.equal(store.map.get(d2).pagesCommitted, 2);
  assert.equal(store.map.has(d3), false);

  // 恢复
  source.calls.length = 0;
  const out = await rec.recoverRange(range);
  assert.equal(out.summary.complete, true);
  assert.deepEqual(out.summary.alreadyCompleteDays, ['2026-12-01']);
  assert.deepEqual(out.summary.completedDays, ['2026-12-02', '2026-12-03']);
  assert.equal(source.calls.filter((c) => c.scopeKey === d1).length, 0, '已完成日零拉取');
  assert.equal(source.calls.find((c) => c.scopeKey === d2).cursor, lastCursorOut, '从持久化游标续');
  for (const day of ['2026-12-01', '2026-12-02', '2026-12-03']) {
    const ids = sink.ids(sc({ day }));
    assert.equal(ids.length, 95);
    assert.equal(new Set(ids).size, 95);
    assert.equal(store.map.get(scopeKeyOf(sc({ day }))).itemsSeen, 95);
  }
  assert.equal(rec.verifyBounds().ok, true);
});

test('多日：失败日 stop/continue 策略；失败日不污染其他日', async () => {
  const range = { days: ['2026-12-01', '2026-12-02', '2026-12-03'], storeId: 'S-001', platform: 'demo-pf', taskId: 'T-9' };
  const bad = scopeKeyOf(sc({ day: '2026-12-02' }));
  const mk = () => {
    const source = makeSource();
    source.override = (k, cursor) => {
      if (k === bad && cursor === 'c20') throw Object.assign(new Error('fictional 5xx'), { permanent: true });
    };
    return rig({ source });
  };
  const a = mk();
  const ra = await a.rec.recoverRange(range);
  assert.deepEqual(ra.summary.failedDays, [{ day: '2026-12-02', code: 'SOURCE_FAILED' }]);
  assert.deepEqual(ra.summary.pendingDays, ['2026-12-03']);
  assert.equal(ra.summary.complete, false);

  const b = mk();
  const rb = await b.rec.recoverRange(range, { onDayFailure: 'continue' });
  assert.deepEqual(rb.summary.completedDays, ['2026-12-01', '2026-12-03']);
  assert.equal(rb.summary.failedDays.length, 1);
  assert.equal(b.store.map.get(bad).status, 'failed');
  assert.equal(b.store.map.get(bad).cursor, 'c20', '失败日游标停在最后成功提交页之后');
  assert.equal(b.sink.ids(sc({ day: '2026-12-03' })).length, 95);
});

test('重复页：整页重放被识别为 duplicate 且不重复写；连续重放超限判 DUPLICATE_LOOP', async () => {
  // 来源在 c30 处返回与 c20 完全相同的条目（但给出新游标）
  const mk = (replays) => {
    const source = makeSource();
    let n = 0;
    source.override = (k, cursor) => {
      if (cursor && Number(cursor.slice(1)) >= 30 && Number(cursor.slice(1)) < 30 + replays * 10 && n < replays) {
        n += 1;
        const off = 20;
        return {
          items: Array.from({ length: 10 }, (_, i) => ({ id: `${k}#${off + i}` })),
          nextCursor: `c${Number(cursor.slice(1)) + 10}`,
          end: false,
        };
      }
      return undefined;
    };
    return rig({ source });
  };
  const ok = mk(1);
  const r = await ok.rec.recoverScope(sc());
  // c30 页被重放内容替换 => 缺 c30 的 10 条，但流程不能把重复页当成新数据
  assert.equal(r.run.duplicatePages, 1);
  assert.equal(ok.rec.metrics().pagesDuplicate, 1);
  assert.equal(r.status, 'end_unverified', '少了真实数据，总量核验必须挡住“假完成”');
  assert.equal(r.error.code, 'END_MISMATCH');
  assert.equal(r.error.details.expected - r.error.details.actual, 10);

  const loop = mk(5);
  const rl = await loop.rec.recoverScope(sc());
  assert.equal(rl.status, 'failed');
  assert.equal(rl.error.code, 'DUPLICATE_LOOP');
  assert.equal(rl.complete, false);
});

test('重复页：页内重复 id 去重；游标回环立即判 CURSOR_LOOP 且不提交该页', async () => {
  const s1 = makeSource();
  s1.override = (k, cursor) =>
    cursor === null
      ? { items: [{ id: 'a' }, { id: 'a' }, { id: 'b' }], nextCursor: 'c10', end: false }
      : cursor === 'c10'
        ? { items: [{ id: 'c' }], nextCursor: null, end: true }
        : undefined;
  const t1 = rig({ source: s1 });
  t1.source.expectedTotal = undefined;
  const r1 = await t1.rec.recoverScope(sc());
  assert.equal(r1.status, 'complete');
  assert.equal(r1.run.inPageDuplicates, 1);
  assert.equal(t1.sink.ids(sc()).length, 3);
  assert.deepEqual(r1.completion.proof, ['explicit-end-flag']);

  const s2 = makeSource();
  s2.override = (k, cursor) => (cursor === 'c10' ? { items: [{ id: 'x' }], nextCursor: 'c10', end: false } : undefined);
  const t2 = rig({ source: s2 });
  const r2 = await t2.rec.recoverScope(sc());
  assert.equal(r2.status, 'failed');
  assert.equal(r2.error.code, 'CURSOR_LOOP');
  assert.equal(t2.sink.ids(sc()).includes('x'), false, '回环页不提交');
  assert.equal(t2.store.map.get(scopeKeyOf(sc())).cursor, 'c10');
});

test('崩溃于“已写入、未存游标”之间：租约内拒绝并行，过期后接管并幂等重放，不丢不重', async () => {
  const store = makeStore();
  const sink = makeSink();
  const source = makeSource();
  let now = 1_000;
  const clock = () => now;
  store.crashAtSave = 4; // 1=认领 2,3=第1,2页 4=第3页（sink 已写入，游标保存时崩溃）
  const a = rig({ store, sink, source, clock });
  const ra = await a.rec.recoverScope(sc());
  assert.equal(ra.status, 'failed');
  assert.equal(ra.persisted, false);
  assert.equal(sink.ids(sc()).length, 30, '第3页已落库');
  assert.equal(store.map.get(scopeKeyOf(sc())).pagesCommitted, 2, '游标仍停在第2页后');
  assert.equal(store.map.get(scopeKeyOf(sc())).status, 'running');

  store.crashed = false;
  store.crashAtSave = null;
  const b = rig({ store, sink, source, clock });
  await assert.rejects(() => b.rec.recoverScope(sc()), { code: 'SCOPE_BUSY' });

  now += 31_000;
  source.calls.length = 0;
  const rb = await b.rec.recoverScope(sc());
  assert.equal(rb.status, 'complete');
  assert.equal(rb.run.replayedPages, 1);
  assert.equal(source.calls[0].cursor, 'c20');
  assert.equal(sink.ids(sc()).length, 95);
  assert.equal(new Set(sink.ids(sc())).size, 95);
  assert.equal(rb.totals.items, 95);
  assert.equal(rb.epoch, 2, '每次成功认领 epoch 递增（被拒的认领不递增）');
});

test('僵尸写者：被接管后继续写入会被围栏拒绝，且不覆盖新持有者的状态', async () => {
  const store = makeStore();
  const sink = makeSink();
  const source = makeSource();
  let now = 1_000;
  const clock = () => now;
  const a = rig({ store, sink, source, clock, config: { maxResidentPages: 1, maxResidentPagesPerScope: 1 } });
  const it = a.rec.iterate(sc());
  const first = await it.next();
  assert.equal(first.value.type, 'page');

  now += 31_000;
  const b = rig({ store, sink, source, clock });
  // A 处于暂停，租约已过期；B 接管并完成
  const rb = await b.rec.recoverScope(sc());
  assert.equal(rb.status, 'complete');
  const snapshot = structuredClone(store.map.get(scopeKeyOf(sc())));

  let doneA = null;
  for await (const ev of { [Symbol.asyncIterator]: () => it }) if (ev.type === 'done') doneA = ev.result;
  assert.equal(doneA.status, 'failed');
  assert.equal(doneA.error.code, 'SCOPE_CONFLICT');
  assert.equal(doneA.persisted, false);
  assert.deepEqual(store.map.get(scopeKeyOf(sc())), snapshot, '僵尸不得改写状态');
  assert.equal(sink.ids(sc()).length, 95);
});

test('取消再恢复：取消发生在拉取中，游标不动、无半页数据，恢复后完成', async () => {
  const source = makeSource();
  const ac = new AbortController();
  source.onCall = (call) => {
    if (call.cursor === 'c30') ac.abort();
  };
  const { rec, sink, store } = rig({ source });
  const r = await rec.recoverScope(sc(), { signal: ac.signal });
  assert.equal(r.status, 'cancelled');
  assert.equal(r.complete, false);
  const st = store.map.get(scopeKeyOf(sc()));
  assert.equal(st.status, 'cancelled');
  assert.ok(st.pagesCommitted <= 3);
  assert.equal(sink.ids(sc()).length, st.itemsSeen, '落库条数 == 已持久化游标覆盖条数');
  assert.equal(rec.verifyBounds().ok, true);

  source.onCall = null;
  source.calls.length = 0;
  const r2 = await rec.recoverScope(sc());
  assert.equal(r2.status, 'complete');
  assert.equal(source.calls[0].cursor, st.cursor);
  assert.equal(sink.ids(sc()).length, 95);

  // 开始前已取消：不认领、不拉取
  const pre = new AbortController();
  pre.abort();
  const x = rig();
  const rx = await x.rec.recoverScope(sc(), { signal: pre.signal });
  assert.equal(rx.status, 'cancelled');
  assert.equal(x.source.calls.length, 0);
  assert.equal(x.store.map.size, 0);
});

test('消费者提前 break：资源全部释放、状态落 cancelled、可立即再次恢复', async () => {
  const { rec, sink, store, source } = rig({ config: { maxResidentPages: 3, maxResidentPagesPerScope: 3 } });
  for await (const ev of rec.iterate(sc())) {
    if (ev.type === 'page') {
      await tick();
      break;
    }
  }
  const m = rec.metrics();
  assert.equal(m.residentPages, 0);
  assert.equal(m.residentItems, 0);
  assert.equal(m.activeScopes, 0);
  assert.equal(store.map.get(scopeKeyOf(sc())).status, 'cancelled');
  assert.equal(store.map.get(scopeKeyOf(sc())).lastError.code, 'CONSUMER_STOPPED');
  const r = await rec.recoverScope(sc());
  assert.equal(r.status, 'complete');
  assert.equal(sink.ids(sc()).length, 95);
  assert.ok(source.calls.length >= 10);
});

test('回滚：只回收目标 scope，其他日不动；回滚后可从头再恢复且结果一致', async () => {
  const { rec, sink, store } = rig();
  const d1 = sc({ day: '2026-12-01' });
  const d2 = sc({ day: '2026-12-02' });
  await rec.recoverScope(d1);
  const ac = new AbortController();
  let n = 0;
  for await (const ev of rec.iterate(d2, { signal: ac.signal })) {
    if (ev.type === 'page' && ++n === 4) ac.abort();
  }
  assert.equal(sink.ids(d2).length, 40);

  const rb = await rec.rollback(d2);
  assert.equal(rb.rolledBack, true);
  assert.equal(sink.ids(d2).length, 0);
  assert.equal(sink.ids(d1).length, 95, '其他日不受影响');
  const st = store.map.get(scopeKeyOf(d2));
  assert.equal(st.status, 'rolled_back');
  assert.equal(st.cursor, null);
  assert.equal(st.pagesCommitted, 0);
  assert.equal(store.map.get(scopeKeyOf(d1)).status, 'complete');

  const r = await rec.recoverScope(d2);
  assert.equal(r.status, 'complete');
  assert.equal(sink.ids(d2).length, 95);

  // 对已完成 scope 回滚后也能重做；对不存在 scope 无操作
  assert.equal((await rec.rollback(d1)).rolledBack, true);
  assert.equal(sink.ids(d1).length, 0);
  assert.equal((await rec.rollback(sc({ day: '2026-12-09' }))).rolledBack, false);
  assert.equal(rec.metrics().rollbacks, 2);
});

test('回滚中途失败：状态停在 rolling_back，禁止继续恢复，重试回滚后恢复正常', async () => {
  const { rec, sink, store } = rig();
  const d = sc();
  await rec.recoverScope(d);
  sink.failRevertScope = 1;
  await assert.rejects(() => rec.rollback(d), { code: 'ROLLBACK_FAILED' });
  assert.equal(store.map.get(scopeKeyOf(d)).status, 'rolling_back');
  await assert.rejects(() => rec.recoverScope(d), { code: 'ROLLBACK_PENDING' });
  const again = await rec.rollback(d);
  assert.equal(again.rolledBack, true);
  assert.equal(sink.ids(d).length, 0);
  const r = await rec.recoverScope(d);
  assert.equal(r.status, 'complete');
  assert.equal(sink.ids(d).length, 95);
});

test('单页写入中途失败：补偿撤销半页，游标不前进，恢复后无残留无重复', async () => {
  const { rec, sink, store } = rig();
  const d = sc();
  sink.partialFailures = 2; // 两次尝试都写一半再失败（默认 retryAttempts=2）
  const r = await rec.recoverScope(d);
  assert.equal(r.status, 'failed');
  assert.equal(r.error.code, 'SINK_FAILED');
  assert.equal(rec.metrics().compensations, 1);
  assert.equal(sink.ids(d).length, 0, '半页被补偿撤销');
  const st = store.map.get(scopeKeyOf(d));
  assert.equal(st.status, 'failed');
  assert.equal(st.pagesCommitted, 0);
  assert.equal(st.cursor, null);

  const r2 = await rec.recoverScope(d);
  assert.equal(r2.status, 'complete');
  assert.equal(sink.ids(d).length, 95);
  assert.equal(r2.run.skipped, 0);
});

test('重试：来源瞬时错误与“缺结束证明”可重试；永久错误不重试', async () => {
  const source = makeSource();
  let k = 0;
  source.override = (key, cursor) => {
    if (cursor === 'c10' && k++ === 0) throw new Error('transient');
    return undefined;
  };
  const sleeps = [];
  const a = rig({ source, sleep: async (ms) => sleeps.push(ms), config: { retryAttempts: 3, retryBackoffMs: 5 } });
  const ra = await a.rec.recoverScope(sc());
  assert.equal(ra.status, 'complete');
  assert.equal(a.rec.metrics().fetchRetries, 1);
  assert.deepEqual(sleeps, [5]);

  const s2 = makeSource();
  let calls = 0;
  s2.override = (key, cursor) => {
    if (cursor === 'c20') {
      calls += 1;
      throw Object.assign(new Error('perm'), { permanent: true });
    }
  };
  const b = rig({ source: s2, config: { retryAttempts: 5 } });
  const rb = await b.rec.recoverScope(sc());
  assert.equal(rb.status, 'failed');
  assert.equal(calls, 1);
});

test('真结束判定：空页≠结束；缺 end 证明≠结束；end 与 nextCursor 矛盾被拒', async () => {
  // 1) 中间空页但 nextCursor 存在 -> 继续翻页并最终完成
  const s1 = makeSource({ defaultTotal: 30 });
  s1.override = (k, cursor) => (cursor === 'c10' ? { items: [], nextCursor: 'c20', end: false } : undefined);
  const a = rig({ source: s1 });
  s1.expectedTotal = async () => 20; // 空页期间被“吞”的 10 条不会补回，总量按 20 自洽
  const ra = await a.rec.recoverScope(sc());
  assert.equal(ra.status, 'complete');
  assert.equal(ra.run.emptyPages, 1);

  // 2) 连续空页超限 -> EMPTY_PAGE_STALL，不算完成
  const s2 = makeSource();
  let i = 0;
  s2.override = (k, cursor) => (cursor !== null ? { items: [], nextCursor: `c${100 + ++i}`, end: false } : undefined);
  const b = rig({ source: s2, config: { maxConsecutiveEmptyPages: 2 } });
  const rb = await b.rec.recoverScope(sc());
  assert.equal(rb.status, 'failed');
  assert.equal(rb.error.code, 'EMPTY_PAGE_STALL');

  // 3) nextCursor 缺失但无 end=true（疑似截断）-> 重试后仍失败，不完成；修复后可恢复
  const s3 = makeSource();
  let broken = true;
  s3.override = (k, cursor) => (broken && cursor === 'c50' ? { items: [{ id: 'z' }], nextCursor: null } : undefined);
  const c = rig({ source: s3 });
  const rc = await c.rec.recoverScope(sc());
  assert.equal(rc.status, 'failed');
  assert.equal(rc.error.code, 'END_AMBIGUOUS');
  assert.equal(rc.complete, false);
  assert.equal(c.store.map.get(scopeKeyOf(sc())).status, 'failed');
  assert.equal(c.store.map.get(scopeKeyOf(sc())).completion, null);
  broken = false;
  const rc2 = await c.rec.recoverScope(sc());
  assert.equal(rc2.status, 'complete');

  // 4) end=true 却带 nextCursor -> 矛盾
  const s4 = makeSource();
  s4.override = (k, cursor) => (cursor === 'c10' ? { items: [{ id: 'q' }], nextCursor: 'c20', end: true } : undefined);
  const d = rig({ source: s4 });
  const rd = await d.rec.recoverScope(sc());
  assert.equal(rd.error.code, 'END_CONTRADICTION');
  assert.equal(rd.complete, false);

  // 5) 空数据的合法结束：首页空 + end=true
  const s5 = makeSource({ defaultTotal: 0 });
  const e = rig({ source: s5 });
  const re = await e.rec.recoverScope(sc());
  assert.equal(re.status, 'complete');
  assert.equal(re.totals.items, 0);
});

test('真结束判定：声明结束但总量不符 -> end_unverified（游标停在末页，核实后重放通过）；取消永不等于完成', async () => {
  const { rec, source, store, sink } = rig();
  source.expectedDelta = 1;
  const r = await rec.recoverScope(sc());
  assert.equal(r.status, 'end_unverified');
  assert.equal(r.complete, false);
  assert.equal(r.error.code, 'END_MISMATCH');
  assert.deepEqual([r.error.details.expected, r.error.details.actual], [96, 95]);
  const st = store.map.get(scopeKeyOf(sc()));
  assert.equal(st.status, 'end_unverified');
  assert.equal(st.cursor, 'c90');
  assert.equal(st.completion, null);

  source.expectedDelta = 0;
  const r2 = await rec.recoverScope(sc());
  assert.equal(r2.status, 'complete');
  assert.equal(r2.run.replayedPages, 1, '末页幂等重放');
  assert.equal(sink.ids(sc()).length, 95);
  assert.equal(r2.totals.pages, 10);

  // 已完成再运行：零拉取
  source.calls.length = 0;
  const r3 = await rec.recoverScope(sc());
  assert.equal(r3.alreadyComplete, true);
  assert.equal(source.calls.length, 0);
});

test('并发多 scope：全局驻留预算生效，游标/数据互不串扰', async () => {
  const scopes = [
    sc({ storeId: 'S-001', platform: 'p1' }),
    sc({ storeId: 'S-001', platform: 'p2' }),
    sc({ storeId: 'S-002', platform: 'p1' }),
    sc({ storeId: 'S-002', platform: 'p1', taskId: 'T-10' }),
    sc({ day: '2026-12-02', storeId: 'S-003', platform: 'p3' }),
  ];
  const totals = Object.fromEntries(scopes.map((s, i) => [scopeKeyOf(s), 40 + i * 13]));
  const source = makeSource({ totals });
  const { rec, sink, store } = rig({ source, config: { maxResidentPages: 2, maxResidentPagesPerScope: 2 } });
  const results = await Promise.all(scopes.map((s) => rec.recoverScope(s)));
  assert.ok(results.every((r) => r.status === 'complete'));
  scopes.forEach((s, i) => {
    const ids = sink.ids(s);
    assert.equal(ids.length, 40 + i * 13);
    assert.ok(ids.every((id) => id.startsWith(`${scopeKeyOf(s)}#`)), '只含本 scope 数据');
    assert.equal(store.map.get(scopeKeyOf(s)).itemsSeen, 40 + i * 13);
  });
  const m = rec.metrics();
  assert.ok(m.peakResidentPages <= 2, `全局驻留页峰值 ${m.peakResidentPages}`);
  assert.ok(m.peakActiveScopes >= 2);
  assert.equal(rec.verifyBounds().ok, true);

  // 同 scope 并发：第二个被拒
  const dup = rig();
  const p1 = dup.rec.recoverScope(sc());
  await assert.rejects(() => dup.rec.recoverScope(sc()), (e) => e instanceof RecoveryError && e.code === 'SCOPE_BUSY');
  assert.equal((await p1).status, 'complete');
});

test('校验：非法页（过大页/缺 id）被拒，且不提交', async () => {
  const s1 = makeSource();
  s1.override = (k, cursor) => (cursor === 'c10' ? { items: Array.from({ length: 11 }, (_, i) => ({ id: i })), nextCursor: 'c20', end: false } : undefined);
  const a = rig({ source: s1 });
  const ra = await a.rec.recoverScope(sc());
  assert.equal(ra.error.code, 'PAGE_TOO_LARGE');
  assert.equal(a.sink.ids(sc()).length, 10);

  const s2 = makeSource();
  s2.override = (k, cursor) => (cursor === null ? { items: [{ id: 'ok' }, { nope: 1 }], nextCursor: 'c10', end: false } : undefined);
  const b = rig({ source: s2 });
  const rb = await b.rec.recoverScope(sc());
  assert.equal(rb.error.code, 'INVALID_ITEM');
  assert.equal(b.sink.ids(sc()).length, 0);
});
