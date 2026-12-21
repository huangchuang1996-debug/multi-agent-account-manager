import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  CATEGORY,
  CATEGORY_LABEL,
  PLAN_MODE,
  createLedger,
  restoreLedger,
  resume,
  assertPlanSafe,
  runReadonlyVerification,
} from './timeout-review-dedupe.mjs';

// 全部为虚构样例：门店、平台、评价号、回执号均非真实数据。
const DAY = '2026-12-19';
const NEXT_DAY = '2026-12-20';
const DIGEST_A = 'aaaaaaaa11111111';
const DIGEST_B = 'bbbbbbbb22222222';

function key(over = {}) {
  return {
    storeId: 'demo-store-01',
    platform: 'pf-alpha',
    reviewId: 'rv-0001',
    replyVersion: 1,
    batchDay: DAY,
    ...over,
  };
}

function receipt(over = {}) {
  return {
    ...key(),
    receiptId: 'rc-0001',
    decision: 'approved',
    contentDigest: DIGEST_A,
    receivedAt: `${DAY}T10:30:00+08:00`,
    ...over,
  };
}

function timeout(over = {}) {
  return {
    ...key(),
    reportId: 'to-0001',
    reportedAt: `${DAY}T10:00:00+08:00`,
    ...over,
  };
}

function itemFor(report, over = {}) {
  const k = key(over);
  return report.plan.items.find(
    (it) =>
      it.key &&
      it.key.storeId === k.storeId &&
      it.key.platform === k.platform.toLowerCase() &&
      it.key.reviewId === k.reviewId &&
      it.key.replyVersion === k.replyVersion &&
      it.key.batchDay === k.batchDay,
  );
}

function assertAllReadonly(report) {
  assert.equal(report.plan.mode, PLAN_MODE);
  assert.equal(report.plan.resendAllowed, false);
  for (const it of report.plan.items) {
    assert.equal(it.resendAllowed, false, `item ${it.keyId} must not allow resend`);
    assert.ok(['none', 'readonly-verify'].includes(it.action));
  }
  assert.ok(assertPlanSafe(report.plan));
}

function shape(report) {
  return report.plan.items.map((it) => [it.keyId, it.category, it.reason, it.receiptIds, it.timeoutReportIds]);
}

describe('迟到收件', () => {
  test('超时后同日到达的回执归入已收到，不允许重发', () => {
    const l = createLedger();
    l.ingestTimeout(timeout());
    l.ingestReceipt(receipt());
    const r = l.buildReport();
    const it = itemFor(r);
    assert.equal(it.category, CATEGORY.RECEIVED);
    assert.equal(it.label, '已收到');
    assert.equal(it.reason, 'late-receipt-after-timeout');
    assert.equal(it.lateAfterTimeout, true);
    assert.equal(it.action, 'none');
    assertAllReadonly(r);
  });

  test('先收回执后到超时报告：仍为已收到，原因标注为超时前已收', () => {
    const l = createLedger();
    l.ingestReceipt(receipt({ receivedAt: `${DAY}T09:00:00+08:00` }));
    l.ingestTimeout(timeout());
    const it = itemFor(l.buildReport());
    assert.equal(it.category, CATEGORY.RECEIVED);
    assert.equal(it.reason, 'receipt-before-timeout');
    assert.equal(it.lateAfterTimeout, false);
  });

  test('迟到跨过批次日（按 UTC+8 切日）归入跨日', () => {
    const l = createLedger();
    l.ingestTimeout(timeout());
    // 2026-12-19T16:30Z 等于北京时间 2026-12-20 00:30
    l.ingestReceipt(receipt({ receivedAt: '2026-12-19T16:30:00Z' }));
    const it = itemFor(l.buildReport());
    assert.equal(it.category, CATEGORY.CROSS_DAY);
    assert.equal(it.reason, 'received-outside-batch-day');
    assert.deepEqual(it.linkedBatchDays, [NEXT_DAY]);
    assert.equal(it.action, 'readonly-verify');
  });

  test('切日边界：北京时间 23:59:59 仍属当日', () => {
    const l = createLedger();
    l.ingestReceipt(receipt({ receivedAt: '2026-12-19T15:59:59Z' }));
    assert.equal(itemFor(l.buildReport()).category, CATEGORY.RECEIVED);
  });

  test('超时在 D 日、回执落在 D+1 批次：两侧均列跨日，互相引用对方批次日', () => {
    const l = createLedger();
    l.ingestTimeout(timeout());
    l.ingestReceipt(receipt({ batchDay: NEXT_DAY, receivedAt: `${NEXT_DAY}T08:00:00+08:00` }));
    const r = l.buildReport();
    const tItem = itemFor(r);
    const rItem = itemFor(r, { batchDay: NEXT_DAY });
    assert.equal(tItem.category, CATEGORY.CROSS_DAY);
    assert.equal(tItem.reason, 'receipt-on-other-batch-day');
    assert.deepEqual(tItem.linkedBatchDays, [NEXT_DAY]);
    assert.equal(rItem.category, CATEGORY.CROSS_DAY);
    assert.equal(rItem.reason, 'timeout-on-other-batch-day');
    assert.deepEqual(rItem.linkedBatchDays, [DAY]);
    assertAllReadonly(r);
  });

  test('不同 replyVersion 的回执不能销掉旧版本的超时', () => {
    const l = createLedger();
    l.ingestTimeout(timeout());
    l.ingestReceipt(receipt({ replyVersion: 2 }));
    const r = l.buildReport();
    assert.equal(itemFor(r).category, CATEGORY.PENDING);
    assert.equal(itemFor(r, { replyVersion: 2 }).category, CATEGORY.RECEIVED);
  });
});

describe('重复收件', () => {
  test('同一回执投递三次只记一条，重复计数为 2', () => {
    const l = createLedger();
    const res = [l.ingestReceipt(receipt()), l.ingestReceipt(receipt()), l.ingestReceipt(receipt())];
    assert.deepEqual(res.map((x) => x.status), ['accepted', 'duplicate', 'duplicate']);
    const r = l.buildReport();
    assert.equal(r.plan.items.length, 1);
    assert.deepEqual(itemFor(r).receiptIds, ['rc-0001']);
    assert.equal(r.stats.duplicates.receipts, 2);
    assert.equal(itemFor(r).category, CATEGORY.RECEIVED);
  });

  test('重复投递取最早到达时间，与到达顺序无关', () => {
    const a = createLedger();
    a.ingestTimeout(timeout());
    a.ingestReceipt(receipt({ receivedAt: `${DAY}T09:00:00+08:00` }));
    a.ingestReceipt(receipt({ receivedAt: `${DAY}T11:00:00+08:00` }));
    const b = createLedger();
    b.ingestTimeout(timeout());
    b.ingestReceipt(receipt({ receivedAt: `${DAY}T11:00:00+08:00` }));
    b.ingestReceipt(receipt({ receivedAt: `${DAY}T09:00:00+08:00` }));
    assert.deepEqual(shape(a.buildReport()), shape(b.buildReport()));
    assert.equal(itemFor(b.buildReport()).reason, 'receipt-before-timeout');
  });

  test('同回执号内容不同（审核结论变化）归入冲突', () => {
    const l = createLedger();
    l.ingestReceipt(receipt());
    assert.equal(l.ingestReceipt(receipt({ decision: 'rejected' })).status, 'variant');
    const it = itemFor(l.buildReport());
    assert.equal(it.category, CATEGORY.CONFLICT);
    assert.equal(it.label, '冲突');
    assert.equal(it.reason, 'divergent-receipts');
    assert.equal(it.action, 'readonly-verify');
    assert.equal(it.resendAllowed, false);
  });

  test('不同回执号但内容摘要不同也归入冲突', () => {
    const l = createLedger();
    l.ingestReceipt(receipt());
    l.ingestReceipt(receipt({ receiptId: 'rc-0002', contentDigest: DIGEST_B }));
    const it = itemFor(l.buildReport());
    assert.equal(it.category, CATEGORY.CONFLICT);
    assert.deepEqual(it.receiptIds, ['rc-0001', 'rc-0002']);
  });

  test('不同回执号且内容一致：视为平台重投，仍为已收到', () => {
    const l = createLedger();
    l.ingestReceipt(receipt());
    l.ingestReceipt(receipt({ receiptId: 'rc-0002' }));
    const it = itemFor(l.buildReport());
    assert.equal(it.category, CATEGORY.RECEIVED);
    assert.deepEqual(it.receiptIds, ['rc-0001', 'rc-0002']);
  });

  test('重复的超时报告只记一次', () => {
    const l = createLedger();
    l.ingestTimeout(timeout());
    assert.equal(l.ingestTimeout(timeout()).status, 'duplicate');
    const r = l.buildReport();
    assert.deepEqual(itemFor(r).timeoutReportIds, ['to-0001']);
    assert.equal(r.stats.duplicates.timeouts, 1);
  });
});

describe('无绑定超时', () => {
  test('有完整隔离键但无回执：待核，只读核验', () => {
    const l = createLedger();
    l.ingestTimeout(timeout());
    const it = itemFor(l.buildReport());
    assert.equal(it.category, CATEGORY.PENDING);
    assert.equal(it.label, '待核');
    assert.equal(it.reason, 'timeout-without-receipt');
    assert.equal(it.action, 'readonly-verify');
    assert.equal(it.resendAllowed, false);
  });

  test('缺 reviewId 的超时不绑定到任何回执，单列待核', () => {
    const l = createLedger();
    l.ingestReceipt(receipt());
    const { reviewId, ...noReview } = timeout({ reportId: 'to-unbound-1' });
    assert.equal(l.ingestTimeout(noReview).status, 'unbound');
    const r = l.buildReport();
    assert.equal(itemFor(r).category, CATEGORY.RECEIVED);
    const u = r.columns.pending.find((it) => it.key === null);
    assert.equal(u.reason, 'unbound-timeout');
    assert.deepEqual(u.invalid, ['reviewId']);
    assert.equal(u.ref, 'to-unbound-1');
    assert.equal(r.stats.unbound, 1);
  });

  test('非法批次日、缺报告号、时间无时区：都算无绑定', () => {
    const l = createLedger();
    l.ingestTimeout(timeout({ reportId: 'to-bad-day', batchDay: '2026-02-30' }));
    l.ingestTimeout(timeout({ reportId: undefined }));
    l.ingestTimeout(timeout({ reportId: 'to-bad-ts', reportedAt: '2026-12-19 10:00:00' }));
    const r = l.buildReport();
    const reasons = r.columns.pending.map((it) => [it.ref, it.invalid]);
    assert.deepEqual(
      reasons.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        ['to-bad-day', ['batchDay']],
        ['to-bad-ts', ['reportedAt']],
        [null, ['reportId']],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    assert.equal(r.columns.received.length + r.columns.crossDay.length + r.columns.conflict.length, 0);
    assertAllReadonly(r);
  });

  test('重复的无绑定超时只记一次', () => {
    const l = createLedger();
    const { storeId, ...noStore } = timeout();
    l.ingestTimeout(noStore);
    assert.equal(l.ingestTimeout(noStore).status, 'duplicate');
    const r = l.buildReport();
    assert.equal(r.stats.unbound, 1);
    assert.equal(r.stats.duplicates.unbound, 1);
  });
});

describe('跨店同号', () => {
  test('两店同平台同评价号：回执只销本店超时', () => {
    const l = createLedger();
    l.ingestTimeout(timeout());
    l.ingestTimeout(timeout({ storeId: 'demo-store-02' }));
    l.ingestReceipt(receipt());
    const r = l.buildReport();
    assert.equal(itemFor(r).category, CATEGORY.RECEIVED);
    assert.equal(itemFor(r, { storeId: 'demo-store-02' }).category, CATEGORY.PENDING);
  });

  test('同号不同平台互相隔离；平台名大小写归一', () => {
    const l = createLedger();
    l.ingestTimeout(timeout({ platform: 'PF-Alpha' }));
    l.ingestTimeout(timeout({ platform: 'pf-beta' }));
    l.ingestReceipt(receipt({ platform: 'pf-alpha' }));
    const r = l.buildReport();
    assert.equal(itemFor(r, { platform: 'pf-alpha' }).category, CATEGORY.RECEIVED);
    assert.equal(itemFor(r, { platform: 'pf-beta' }).category, CATEGORY.PENDING);
    assert.equal(r.plan.items.length, 2);
  });

  test('含分隔符的 ID 不会拼接碰撞', () => {
    const l = createLedger();
    l.ingestTimeout(timeout({ storeId: 'store|1', reviewId: 'r' }));
    l.ingestReceipt(receipt({ storeId: 'store', reviewId: '1|r' }));
    const r = l.buildReport();
    assert.equal(r.plan.items.length, 2);
    assert.equal(itemFor(r, { storeId: 'store|1', reviewId: 'r' }).category, CATEGORY.PENDING);
  });

  test('跨店同号冲突不外溢：A 店冲突不影响 B 店', () => {
    const l = createLedger();
    l.ingestReceipt(receipt());
    l.ingestReceipt(receipt({ decision: 'rejected' }));
    l.ingestReceipt(receipt({ storeId: 'demo-store-02' }));
    const r = l.buildReport();
    assert.equal(itemFor(r).category, CATEGORY.CONFLICT);
    assert.equal(itemFor(r, { storeId: 'demo-store-02' }).category, CATEGORY.RECEIVED);
  });
});

describe('重启', () => {
  const firstHalf = {
    timeouts: [timeout(), timeout({ storeId: 'demo-store-02' }), timeout({ reviewId: 'rv-0002' })],
    receipts: [receipt()],
  };
  const secondHalf = {
    timeouts: [{ ...timeout({ reportId: 'to-x' }), reviewId: undefined }],
    receipts: [
      receipt({ reviewId: 'rv-0002', receivedAt: '2026-12-19T16:30:00Z' }),
      receipt({ storeId: 'demo-store-03', decision: 'rejected' }),
      receipt({ storeId: 'demo-store-03', receiptId: 'rc-0009', decision: 'approved' }),
    ],
  };

  test('快照经 JSON 往返后续跑，结果与一次性处理一致', () => {
    const once = createLedger();
    once.ingestBatch(firstHalf);
    once.ingestBatch(secondHalf);

    const before = createLedger();
    before.ingestBatch(firstHalf);
    const snap = JSON.parse(JSON.stringify(before.snapshot()));

    const after = restoreLedger(snap);
    after.ingestBatch(secondHalf);
    assert.deepEqual(shape(after.buildReport()), shape(once.buildReport()));
  });

  test('重启后重放已处理输入：分列不变，只增重复计数', () => {
    const l = createLedger();
    l.ingestBatch(firstHalf);
    l.ingestBatch(secondHalf);
    const baseline = l.buildReport();

    const restarted = restoreLedger(JSON.parse(JSON.stringify(l.snapshot())));
    restarted.ingestBatch(firstHalf);
    restarted.ingestBatch(secondHalf);
    const replayed = restarted.buildReport();

    assert.deepEqual(shape(replayed), shape(baseline));
    assert.equal(replayed.stats.duplicates.receipts, baseline.stats.duplicates.receipts + 4);
    assert.equal(replayed.stats.duplicates.timeouts, baseline.stats.duplicates.timeouts + 3);
    assert.equal(replayed.stats.duplicates.unbound, baseline.stats.duplicates.unbound + 1);
  });

  test('resume 返回的计划只读且四列齐全', () => {
    const l = createLedger();
    l.ingestBatch(firstHalf);
    l.ingestBatch(secondHalf);
    const { report } = resume(JSON.parse(JSON.stringify(l.snapshot())));
    assertAllReadonly(report);
    assert.deepEqual(
      { received: report.stats.received, pending: report.stats.pending, crossDay: report.stats.crossDay, conflict: report.stats.conflict },
      { received: 1, pending: 2, crossDay: 1, conflict: 1 },
    );
  });

  test('快照版本不符或结构缺失时拒绝恢复', () => {
    assert.throws(() => restoreLedger({ version: 99, receipts: [], timeouts: [], unbound: [] }), /version/);
    assert.throws(() => restoreLedger({ version: 1, tzOffsetMinutes: 480, receipts: [] }), /timeouts/);
    assert.throws(() => restoreLedger(null), /version/);
  });

  test('恢复后的账本不暴露内部装载入口', () => {
    const r = restoreLedger(createLedger().snapshot());
    assert.equal('_loadSnapshot' in r, false);
  });
});

describe('续跑只读核验', () => {
  function mixedLedger() {
    const l = createLedger();
    l.ingestTimeout(timeout());
    l.ingestReceipt(receipt());
    l.ingestTimeout(timeout({ storeId: 'demo-store-02' }));
    l.ingestReceipt(receipt({ storeId: 'demo-store-03' }));
    l.ingestReceipt(receipt({ storeId: 'demo-store-03', decision: 'rejected' }));
    const { reviewId, ...noReview } = timeout({ reportId: 'to-u' });
    l.ingestTimeout(noReview);
    return l;
  }

  test('只调用 readReceiptStatus；重发、写入类方法一次都不碰', async () => {
    const calls = { read: [], resend: 0, send: 0, write: 0 };
    const reader = {
      async readReceiptStatus(k) {
        calls.read.push(k);
        assert.ok(Object.isFrozen(k));
        assert.throws(() => { k.storeId = 'tampered'; });
        return { found: k.storeId === 'demo-store-03', decision: 'approved', reviewerPhone: '13800000000' };
      },
      resend() { calls.resend += 1; },
      send() { calls.send += 1; },
      write() { calls.write += 1; },
    };
    const report = mixedLedger().buildReport();
    const results = await runReadonlyVerification(report.plan, reader);

    assert.deepEqual([calls.resend, calls.send, calls.write], [0, 0, 0]);
    assert.deepEqual(calls.read.map((k) => k.storeId).sort(), ['demo-store-02', 'demo-store-03']);
    assert.equal(results.length, 3);
    for (const res of results) assert.equal(res.resendAllowed, false);
    const manual = results.find((x) => x.outcome === 'manual-review-required');
    assert.ok(manual.keyId.startsWith('unbound:timeout:'));
    const observed = results.find((x) => x.outcome === 'observed' && x.observed.found);
    assert.deepEqual(Object.keys(observed.observed).sort(), ['decision', 'found']);
  });

  test('读端异常被记录为 error，不中断其余核验', async () => {
    const reader = {
      async readReceiptStatus(k) {
        if (k.storeId === 'demo-store-02') throw new Error('demo read timeout');
        return { found: false };
      },
    };
    const results = await runReadonlyVerification(mixedLedger().buildReport().plan, reader);
    assert.equal(results.find((x) => x.outcome === 'error').error, 'demo read timeout');
    assert.equal(results.filter((x) => x.outcome === 'observed').length, 1);
  });

  test('被篡改为可重发的计划在调用读端之前被拦下', async () => {
    const report = mixedLedger().buildReport();
    let readCount = 0;
    const reader = { async readReceiptStatus() { readCount += 1; return { found: false }; } };
    const tampered = {
      ...report.plan,
      items: report.plan.items.map((it, i) => (i === 0 ? { ...it, resendAllowed: true } : it)),
    };
    await assert.rejects(runReadonlyVerification(tampered, reader), { code: 'UNSAFE_PLAN' });
    const badAction = { ...report.plan, items: [{ ...report.plan.items[0], action: 'resend' }] };
    await assert.rejects(runReadonlyVerification(badAction, reader), { code: 'UNSAFE_PLAN' });
    const badMode = { ...report.plan, mode: 'resend' };
    await assert.rejects(runReadonlyVerification(badMode, reader), { code: 'UNSAFE_PLAN' });
    assert.equal(readCount, 0);
  });

  test('报告对象深度冻结，无法在外部改成可重发', () => {
    const report = mixedLedger().buildReport();
    assert.ok(Object.isFrozen(report.plan.items[0]));
    assert.throws(() => { report.plan.items[0].resendAllowed = true; });
    assert.throws(() => { report.plan.resendAllowed = true; });
  });

  test('缺少读端接口时报错', async () => {
    await assert.rejects(runReadonlyVerification(mixedLedger().buildReport().plan, {}), TypeError);
  });
});

describe('脱敏与分列', () => {
  test('白名单外字段被丢弃，不进入快照', () => {
    const l = createLedger();
    l.ingestReceipt({ ...receipt(), reviewerName: '虚构用户', reviewerPhone: '13800000000', replyText: '感谢光临' });
    l.ingestTimeout({ ...timeout(), operatorEmail: 'demo@example.invalid' });
    const json = JSON.stringify(l.snapshot());
    for (const s of ['虚构用户', '13800000000', '感谢光临', 'example.invalid']) assert.equal(json.includes(s), false);
    assert.equal(l.buildReport().stats.droppedFieldCount, 4);
  });

  test('contentDigest 若混入原文则整条回执降为无绑定，原文不落盘', () => {
    const l = createLedger();
    assert.equal(l.ingestReceipt(receipt({ contentDigest: '这是一条回复原文' })).status, 'unbound');
    const r = l.buildReport();
    assert.deepEqual(r.columns.pending[0].invalid, ['contentDigest']);
    assert.equal(JSON.stringify(l.snapshot()).includes('回复原文'), false);
  });

  test('四列标签固定为 已收到/待核/跨日/冲突', () => {
    assert.deepEqual(Object.values(CATEGORY_LABEL), ['已收到', '待核', '跨日', '冲突']);
    const r = createLedger().buildReport();
    assert.deepEqual(Object.keys(r.columns), ['received', 'pending', 'crossDay', 'conflict']);
  });

  test('非法时区偏移被拒绝', () => {
    assert.throws(() => createLedger({ tzOffsetMinutes: 1000 }), RangeError);
    assert.throws(() => createLedger({ tzOffsetMinutes: 1.5 }), RangeError);
  });
});
