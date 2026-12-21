import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { crossVerifyDailyTakeovers, DEFAULT_REQUIRED_EVIDENCE } from './dailyTakeoverCrossCheck.mjs';

// ---------- 虚构适配器（仅脱敏样例，无网络） ----------

const FAKE_SECRET = 'token=FAKE-DEMO-SECRET-000';

function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

function dropUndefined(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

// 虚构飞书多维表格：分页 { items, page_token }，记录形如 { record_id, fields }。
function createFakeFeishuAdapter(rawRows, { mode = 'ok', pageSize = 2, failOnPage } = {}) {
  const stats = { calls: 0, pages: 0, aborted: false };
  const table = deepFreeze(structuredClone(rawRows));

  async function listPage(token) {
    await tick();
    stats.pages += 1;
    if (failOnPage === stats.pages) throw new Error(`page ${stats.pages} failed ${FAKE_SECRET}`);
    const start = token ?? 0;
    const next = start + pageSize;
    return { items: table.slice(start, next), page_token: next < table.length ? next : null };
  }

  function toRecord(raw) {
    const { business_day, store_id, task_id, occurred_at, dry_run, is_mock, ...rest } = raw.fields;
    return dropUndefined({
      ...rest,
      recordId: raw.record_id,
      businessDay: business_day,
      storeId: store_id,
      taskId: task_id,
      occurredAt: occurred_at,
      dryRun: dry_run,
      isMock: is_mock,
    });
  }

  async function readAll(ctx) {
    if (mode === 'reject') throw new Error(`feishu unavailable ${FAKE_SECRET}`);
    if (mode === 'hang') {
      return new Promise(() => {
        ctx.signal.addEventListener('abort', () => { stats.aborted = true; });
      });
    }
    if (mode === 'non-array') return { items: [] };
    if (mode === 'null') return null;
    const out = [];
    let token = null;
    do {
      const page = await listPage(token);
      out.push(...page.items.map(toRecord));
      token = page.page_token;
    } while (token !== null);
    return deepFreeze(out);
  }

  function feishu(ctx) {
    stats.calls += 1;
    if (mode === 'sync-throw') throw new TypeError(`feishu sync failure ${FAKE_SECRET}`);
    return readAll(ctx);
  }

  return { feishu, stats };
}

// 虚构接管日志：扁平记录 { id, day, store, channel, task, verdict, flags, proofs, at }。
function createFakeTakeoverAdapter(rawRows, { mode = 'ok', delayMs = 0 } = {}) {
  const stats = { calls: 0, aborted: false };
  const log = deepFreeze(structuredClone(rawRows));

  function toRecord(raw) {
    const { day, store, channel, task, at, flags = {}, proofs, ...rest } = raw;
    return dropUndefined({
      ...rest,
      ...flags,
      businessDay: day,
      storeId: store,
      platform: channel,
      taskId: task,
      occurredAt: at,
      evidence: Array.isArray(proofs)
        ? proofs.map(({ type, uri, ...extra }) => dropUndefined({ ...extra, kind: type, ref: uri }))
        : proofs,
    });
  }

  async function readAll(ctx) {
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    else await tick();
    if (mode === 'reject') throw new Error(`takeover store down ${FAKE_SECRET}`);
    if (mode === 'hang') {
      return new Promise(() => {
        ctx.signal.addEventListener('abort', () => { stats.aborted = true; });
      });
    }
    if (mode === 'non-array') return 'not-a-list';
    return deepFreeze(log.map(toRecord));
  }

  function takeovers(ctx) {
    stats.calls += 1;
    if (mode === 'sync-throw') throw new Error(`takeover sync failure ${FAKE_SECRET}`);
    return readAll(ctx);
  }

  return { takeovers, stats };
}

// ---------- 虚构样例 ----------

const DAY = '2026-12-19';
const NEXT_DAY = '2026-12-20';

function fsRow(n, over = {}) {
  return {
    record_id: `rec_demo_${n}`,
    fields: {
      business_day: DAY,
      store_id: 'S-DEMO-01',
      platform: 'plat-a',
      task_id: `T-DEMO-${n}`,
      status: 'ok',
      occurred_at: `${DAY}T21:00:00+08:00`,
      evidence: [
        { kind: 'sourceRecord', ref: `fs://demo/rec_${n}` },
        { kind: 'readback', ref: `fs://demo/readback_${n}` },
      ],
      ...over,
    },
  };
}

function tkRow(n, over = {}) {
  return {
    id: `tk_demo_${n}`,
    day: DAY,
    store: 'S-DEMO-01',
    channel: 'plat-a',
    task: `T-DEMO-${n}`,
    verdict: 'pass',
    at: `${DAY}T21:05:00+08:00`,
    flags: {},
    proofs: [
      { type: 'screenshot', uri: `tk://demo/shot_${n}.png` },
      { type: 'operationLog', uri: `tk://demo/log_${n}` },
    ],
    ...over,
  };
}

function goodDataset() {
  const fs = [
    fsRow(1),
    fsRow(2, { store_id: 'S-DEMO-02' }),
    fsRow(3, { platform: 'plat-b' }),
    fsRow(4, { store_id: 'S-DEMO-02', platform: 'plat-b' }),
    fsRow(5),
  ];
  const tk = [
    tkRow(4, { store: 'S-DEMO-02', channel: 'plat-b' }),
    tkRow(1),
    tkRow(5),
    tkRow(3, { channel: 'plat-b' }),
    tkRow(2, { store: 'S-DEMO-02' }),
  ];
  return { fs, tk };
}

async function run(fs, tk, { fsOpts, tkOpts, options } = {}) {
  const fa = createFakeFeishuAdapter(fs, fsOpts);
  const ta = createFakeTakeoverAdapter(tk, tkOpts);
  const report = await crossVerifyDailyTakeovers({ feishu: fa.feishu, takeovers: ta.takeovers }, options);
  return { report, fa, ta };
}

function resultsFor(report, taskId) {
  return report.results.filter((r) => r.taskId === taskId);
}

function issuesFor(report, taskId) {
  const rs = resultsFor(report, taskId);
  assert.equal(rs.length, 1, `expected exactly one key for ${taskId}`);
  return rs[0].issues;
}

// ---------- 联测 ----------

describe('正常联验', () => {
  test('交错乱序、分页读取、全部真实齐全时通过', async () => {
    const { fs, tk } = goodDataset();
    const { report, fa, ta } = await run(fs, tk);
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.deepEqual(report.summary, { keys: 5, passed: 5, failed: 0 });
    assert.deepEqual(report.errors, []);
    assert.equal(fa.stats.calls, 1);
    assert.equal(ta.stats.calls, 1);
    assert.equal(fa.stats.pages, 3);
  });

  test('结果按键确定排序、深冻结、不回显证据引用', async () => {
    const { fs, tk } = goodDataset();
    const { report } = await run(fs, tk);
    const keys = report.results.map((r) => r.key);
    assert.deepEqual(keys, [...keys].sort());
    assert.ok(Object.isFrozen(report));
    assert.ok(Object.isFrozen(report.results[0].issues));
    const text = JSON.stringify(report);
    assert.ok(!text.includes('fs://') && !text.includes('tk://'));
  });

  test('端口记录被深冻结，联验过程不改写输入（只读）', async () => {
    const { fs, tk } = goodDataset();
    const snapshot = structuredClone({ fs, tk });
    const { report } = await run(fs, tk);
    assert.equal(report.ok, true);
    assert.deepEqual({ fs, tk }, snapshot);
  });

  test('同一输入重复联验结果一致', async () => {
    const { fs, tk } = goodDataset();
    const a = await run(fs, tk);
    const b = await run(fs, tk);
    assert.deepEqual(a.report, b.report);
  });
});

describe('跨日', () => {
  test('接管落在次日：双方各自缺失并标记 cross_day_mismatch', async () => {
    const { report } = await run([fsRow(1)], [tkRow(1, { day: NEXT_DAY, at: `${NEXT_DAY}T09:00:00+08:00` })]);
    assert.equal(report.ok, false);
    const rs = resultsFor(report, 'T-DEMO-1');
    assert.equal(rs.length, 2);
    const day1 = rs.find((r) => r.businessDay === DAY);
    const day2 = rs.find((r) => r.businessDay === NEXT_DAY);
    assert.deepEqual(day1.issues, ['cross_day_mismatch', 'missing_takeover']);
    assert.deepEqual(day2.issues, ['cross_day_mismatch', 'missing_report']);
  });

  test('发生时间越过 +08:00 零点即判跨日；23:59:59 边界内通过', async () => {
    const { report } = await run(
      [fsRow(1), fsRow(2), fsRow(3)],
      [
        tkRow(1, { at: `${NEXT_DAY}T00:10:00+08:00` }),
        tkRow(2, { at: `${DAY}T23:59:59+08:00` }),
        tkRow(3, { at: `${DAY}T16:30:00Z` }),
      ],
    );
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['takeover_cross_day']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-2'), []);
    assert.deepEqual(issuesFor(report, 'T-DEMO-3'), ['takeover_cross_day']);
  });

  test('日报发生时间早于业务日 / 时间不可解析', async () => {
    const { report } = await run(
      [fsRow(1, { occurred_at: '2026-12-18T23:00:00+08:00' }), fsRow(2, { occurred_at: 'yesterday' })],
      [tkRow(1), tkRow(2)],
    );
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['report_cross_day']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-2'), ['report_occurred_at_invalid']);
  });

  test('指定 businessDay 时，其他日的完整对也判 out_of_scope_day', async () => {
    const { report } = await run(
      [fsRow(1), fsRow(2, { business_day: NEXT_DAY, occurred_at: `${NEXT_DAY}T10:00:00+08:00` })],
      [tkRow(1), tkRow(2, { day: NEXT_DAY, at: `${NEXT_DAY}T10:05:00+08:00` })],
      { options: { businessDay: DAY } },
    );
    assert.equal(report.ok, false);
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), []);
    assert.deepEqual(issuesFor(report, 'T-DEMO-2'), ['out_of_scope_day']);
  });

  test('businessDay 参数非法即拒绝且不读端口', async () => {
    const { report, fa, ta } = await run([fsRow(1)], [tkRow(1)], { options: { businessDay: '2026-02-30' } });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((e) => e.code === 'invalid_business_day'));
    assert.equal(report.results.length, 0);
    assert.equal(fa.stats.calls, 0);
    assert.equal(ta.stats.calls, 0);
  });
});

describe('缺证', () => {
  test('接管缺 operationLog / 引用为空串 / proofs 非数组', async () => {
    const { report } = await run(
      [fsRow(1), fsRow(2), fsRow(3)],
      [
        tkRow(1, { proofs: [{ type: 'screenshot', uri: 'tk://demo/shot_1.png' }] }),
        tkRow(2, { proofs: [{ type: 'screenshot', uri: 'tk://demo/shot_2.png' }, { type: 'operationLog', uri: '' }] }),
        tkRow(3, { proofs: 'tk://demo/bundle_3' }),
      ],
    );
    for (const id of ['T-DEMO-1', 'T-DEMO-2', 'T-DEMO-3']) {
      assert.deepEqual(issuesFor(report, id), ['takeover_evidence_missing']);
    }
  });

  test('日报缺 readback 证据或完全无证据', async () => {
    const { report } = await run(
      [fsRow(1, { evidence: [{ kind: 'sourceRecord', ref: 'fs://demo/rec_1' }] }), fsRow(2, { evidence: undefined })],
      [tkRow(1), tkRow(2)],
    );
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['report_evidence_missing']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-2'), ['report_evidence_missing']);
  });

  test('单边缺失：只有日报或只有接管', async () => {
    const { report } = await run([fsRow(1)], [tkRow(2)]);
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['missing_takeover']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-2'), ['missing_report']);
  });

  test('可注入所需证据种类', async () => {
    const { report } = await run([fsRow(1)], [tkRow(1)], {
      options: { requiredEvidence: { takeover: ['screenshot', 'operationLog', 'operatorSign'] } },
    });
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['takeover_evidence_missing']);
  });
});

describe('状态与判定', () => {
  test('status 非 ok、verdict 非 pass（大小写敏感）均不通过', async () => {
    const { report } = await run(
      [fsRow(1, { status: 'pending' }), fsRow(2), fsRow(3, { status: 'OK' })],
      [tkRow(1), tkRow(2, { verdict: 'PASS' }), tkRow(3, { verdict: 'fail' })],
    );
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['report_status_not_ok']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-2'), ['takeover_verdict_not_pass']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-3'), ['report_status_not_ok', 'takeover_verdict_not_pass']);
  });
});

describe('回读异常', () => {
  test('飞书端口异步拒绝：整体失败、无结果、不泄露原始报错', async () => {
    const { fs, tk } = goodDataset();
    const { report } = await run(fs, tk, { fsOpts: { mode: 'reject' } });
    assert.equal(report.ok, false);
    assert.deepEqual(report.results, []);
    assert.deepEqual(report.errors, [{ source: 'feishu', code: 'readback_failed', errorName: 'Error' }]);
    assert.ok(!JSON.stringify(report).includes('FAKE-DEMO-SECRET'));
  });

  test('接管端口同步抛错同样被捕获', async () => {
    const { fs, tk } = goodDataset();
    const { report } = await run(fs, tk, { tkOpts: { mode: 'sync-throw' } });
    assert.equal(report.ok, false);
    assert.deepEqual(report.errors, [{ source: 'takeovers', code: 'readback_failed', errorName: 'Error' }]);
  });

  test('分页中途失败不得以部分数据判通过', async () => {
    const { fs, tk } = goodDataset();
    const { report, fa } = await run(fs, tk, { fsOpts: { failOnPage: 2 } });
    assert.equal(report.ok, false);
    assert.deepEqual(report.results, []);
    assert.equal(fa.stats.pages, 2);
    assert.equal(report.errors[0].code, 'readback_failed');
  });

  test('端口挂起超时：中止信号触发、报 readback_timeout', async () => {
    const { fs, tk } = goodDataset();
    const { report, ta } = await run(fs, tk, { tkOpts: { mode: 'hang' }, options: { timeoutMs: 30 } });
    assert.equal(report.ok, false);
    assert.deepEqual(report.errors, [{ source: 'takeovers', code: 'readback_timeout' }]);
    assert.equal(ta.stats.aborted, true);
  });

  test('慢但在时限内的端口正常通过', async () => {
    const { fs, tk } = goodDataset();
    const { report } = await run(fs, tk, { tkOpts: { delayMs: 20 }, options: { timeoutMs: 500 } });
    assert.equal(report.ok, true);
  });

  test('返回非数组 / null', async () => {
    const { fs, tk } = goodDataset();
    const a = await run(fs, tk, { fsOpts: { mode: 'null' }, tkOpts: { mode: 'non-array' } });
    assert.deepEqual(a.report.errors, [
      { source: 'feishu', code: 'readback_invalid_shape' },
      { source: 'takeovers', code: 'readback_invalid_shape' },
    ]);
    const b = await run(fs, tk, { fsOpts: { mode: 'non-array' } });
    assert.equal(b.report.ok, false);
  });

  test('畸形记录：缺键、非法日期、键含分隔符、首尾空格', async () => {
    const { report } = await run(
      [fsRow(1), fsRow(2, { store_id: undefined }), fsRow(3, { business_day: '2026-02-30' })],
      [tkRow(1), tkRow(4, { task: 'T|DEMO' }), tkRow(5, { store: ' S-DEMO-01' })],
    );
    assert.equal(report.ok, false);
    assert.deepEqual(report.errors, [
      { source: 'feishu', code: 'malformed_record', index: 1 },
      { source: 'feishu', code: 'malformed_record', index: 2 },
      { source: 'takeovers', code: 'malformed_record', index: 1 },
      { source: 'takeovers', code: 'malformed_record', index: 2 },
    ]);
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), []);
  });

  test('端口缺失或两侧均为空不得空真通过', async () => {
    const missing = await crossVerifyDailyTakeovers({ feishu: createFakeFeishuAdapter([]).feishu });
    assert.equal(missing.ok, false);
    assert.deepEqual(missing.errors, [{ source: 'takeovers', code: 'port_missing' }]);
    const empty = await run([], []);
    assert.equal(empty.report.ok, false);
    assert.deepEqual(empty.report.errors, [{ source: 'crossCheck', code: 'no_records' }]);
  });
});

describe('模拟标志', () => {
  test('日报 simulated / dry_run / is_mock / source=sandbox', async () => {
    const { report } = await run(
      [
        fsRow(1, { simulated: true }),
        fsRow(2, { dry_run: 'yes' }),
        fsRow(3, { is_mock: 1 }),
        fsRow(4, { source: 'Sandbox' }),
        fsRow(5, { simulated: false, source: 'production' }),
      ],
      [tkRow(1), tkRow(2), tkRow(3), tkRow(4), tkRow(5)],
    );
    for (const id of ['T-DEMO-1', 'T-DEMO-2', 'T-DEMO-3', 'T-DEMO-4']) {
      assert.deepEqual(issuesFor(report, id), ['report_simulated']);
    }
    assert.deepEqual(issuesFor(report, 'T-DEMO-5'), []);
  });

  test('接管 mock 标志、synthetic 标志与单条证据带模拟标记', async () => {
    const { report } = await run(
      [fsRow(1), fsRow(2), fsRow(3)],
      [
        tkRow(1, { flags: { mock: true } }),
        tkRow(2, { flags: { synthetic: true } }),
        tkRow(3, {
          proofs: [
            { type: 'screenshot', uri: 'tk://demo/shot_3.png', simulated: true },
            { type: 'operationLog', uri: 'tk://demo/log_3' },
          ],
        }),
      ],
    );
    for (const id of ['T-DEMO-1', 'T-DEMO-2', 'T-DEMO-3']) {
      assert.deepEqual(issuesFor(report, id), ['takeover_simulated']);
    }
  });
});

describe('重复', () => {
  test('同键日报重复、同键接管重复', async () => {
    const { report } = await run(
      [fsRow(1), fsRow(1, {}), fsRow(2)],
      [tkRow(1), tkRow(2), { ...tkRow(2), id: 'tk_demo_2b', proofs: [
        { type: 'screenshot', uri: 'tk://demo/shot_2b.png' },
        { type: 'operationLog', uri: 'tk://demo/log_2b' },
      ] }],
    );
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['duplicate_report']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-2'), ['duplicate_takeover']);
  });

  test('同一张截图被两个不同任务复用', async () => {
    const shared = { type: 'screenshot', uri: 'tk://demo/shared.png' };
    const { report } = await run(
      [fsRow(1), fsRow(2), fsRow(3)],
      [
        tkRow(1, { proofs: [shared, { type: 'operationLog', uri: 'tk://demo/log_1' }] }),
        tkRow(2, { proofs: [shared, { type: 'operationLog', uri: 'tk://demo/log_2' }] }),
        tkRow(3),
      ],
    );
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['evidence_reused']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-2'), ['evidence_reused']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-3'), []);
  });
});

describe('交错串单', () => {
  test('两单接管的门店互换：task_key_conflict 且双方缺失', async () => {
    const { report } = await run(
      [fsRow(1), fsRow(2, { store_id: 'S-DEMO-02' })],
      [tkRow(1, { store: 'S-DEMO-02' }), tkRow(2, { store: 'S-DEMO-01' })],
    );
    assert.equal(report.ok, false);
    assert.equal(report.summary.passed, 0);
    for (const r of report.results) {
      assert.ok(r.issues.includes('task_key_conflict'), r.key);
      assert.ok(r.issues.includes('missing_report') || r.issues.includes('missing_takeover'), r.key);
    }
    assert.equal(report.results.length, 4);
  });

  test('平台串单：同一 taskId 出现在不同平台', async () => {
    const { report } = await run([fsRow(1)], [tkRow(1, { channel: 'plat-b' })]);
    const rs = resultsFor(report, 'T-DEMO-1');
    assert.equal(rs.length, 2);
    assert.deepEqual(rs.find((r) => r.platform === 'plat-a').issues, ['missing_takeover', 'task_key_conflict']);
    assert.deepEqual(rs.find((r) => r.platform === 'plat-b').issues, ['missing_report', 'task_key_conflict']);
  });

  test('串单只污染涉事任务，其余交错乱序任务仍通过', async () => {
    const { fs, tk } = goodDataset();
    const { report } = await run(
      [...fs, fsRow(9)],
      [tkRow(9, { store: 'S-DEMO-02' }), ...tk],
    );
    assert.equal(report.ok, false);
    for (const n of [1, 2, 3, 4, 5]) assert.deepEqual(issuesFor(report, `T-DEMO-${n}`), []);
    assert.ok(resultsFor(report, 'T-DEMO-9').every((r) => r.issues.includes('task_key_conflict')));
  });

  test('同店同平台同任务跨日各自完整成对，不误判串单', async () => {
    const { report } = await run(
      [fsRow(1), fsRow(1, { business_day: NEXT_DAY, occurred_at: `${NEXT_DAY}T21:00:00+08:00`,
        evidence: [{ kind: 'sourceRecord', ref: 'fs://demo/rec_1_d2' }, { kind: 'readback', ref: 'fs://demo/rb_1_d2' }] })],
      [tkRow(1), tkRow(1, { day: NEXT_DAY, at: `${NEXT_DAY}T21:05:00+08:00`, proofs: [
        { type: 'screenshot', uri: 'tk://demo/shot_1_d2.png' },
        { type: 'operationLog', uri: 'tk://demo/log_1_d2' },
      ] })],
    );
    assert.equal(report.ok, true, JSON.stringify(report.results));
    assert.equal(report.summary.keys, 2);
  });
});

// ---------- 复核修正回归 ----------

describe('回归：simulatedOnly 标记', () => {
  test('日报、接管、单条证据带 simulatedOnly:true 均拒收', async () => {
    const { report } = await run(
      [fsRow(1, { simulatedOnly: true }), fsRow(2), fsRow(3), fsRow(4, { simulatedOnly: false })],
      [
        tkRow(1),
        tkRow(2, { flags: { simulatedOnly: true } }),
        tkRow(3, {
          proofs: [
            { type: 'screenshot', uri: 'tk://demo/shot_3.png' },
            { type: 'operationLog', uri: 'tk://demo/log_3', simulatedOnly: true },
          ],
        }),
        tkRow(4),
      ],
    );
    assert.equal(report.ok, false);
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['report_simulated']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-2'), ['takeover_simulated']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-3'), ['takeover_simulated']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-4'), []);
  });

  test('日报证据带 simulatedOnly 也拒收', async () => {
    const { report } = await run(
      [fsRow(1, { evidence: [
        { kind: 'sourceRecord', ref: 'fs://demo/rec_1', simulatedOnly: true },
        { kind: 'readback', ref: 'fs://demo/readback_1' },
      ] })],
      [tkRow(1)],
    );
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['report_simulated']);
  });
});

describe('回归：来源含 mock- / test-fixture / 模拟 / 虚构', () => {
  test('日报来源字段命中标记（含大小写与不同来源字段）', async () => {
    const { report } = await run(
      [
        fsRow(1, { source: 'mock-feishu-export' }),
        fsRow(2, { origin: 'MOCK-Bitable' }),
        fsRow(3, { sourceSystem: 'ci/test-fixture/v2' }),
        fsRow(4, { dataSource: '模拟数据' }),
        fsRow(5, { provenance: '虚构样本批次' }),
      ],
      [tkRow(1), tkRow(2), tkRow(3), tkRow(4), tkRow(5)],
    );
    for (const n of [1, 2, 3, 4, 5]) assert.deepEqual(issuesFor(report, `T-DEMO-${n}`), ['report_simulated']);
  });

  test('接管来源字段命中标记', async () => {
    const { report } = await run(
      [fsRow(1), fsRow(2), fsRow(3)],
      [
        tkRow(1, { source: 'mock-takeover' }),
        tkRow(2, { origin: 'test-fixture' }),
        tkRow(3, { flags: { dataSource: '接管模拟回放' } }),
      ],
    );
    for (const n of [1, 2, 3]) assert.deepEqual(issuesFor(report, `T-DEMO-${n}`), ['takeover_simulated']);
  });

  test('证据来源字段或证据引用命中标记', async () => {
    const { report } = await run(
      [
        fsRow(1, { evidence: [
          { kind: 'sourceRecord', ref: 'fs://demo/rec_1', source: '虚构' },
          { kind: 'readback', ref: 'fs://demo/readback_1' },
        ] }),
        fsRow(2), fsRow(3), fsRow(4),
      ],
      [
        tkRow(1),
        tkRow(2, { proofs: [
          { type: 'screenshot', uri: 'tk://demo/shot_2.png', source: 'mock-camera' },
          { type: 'operationLog', uri: 'tk://demo/log_2' },
        ] }),
        tkRow(3, { proofs: [
          { type: 'screenshot', uri: 'tk://test-fixture/shot_3.png' },
          { type: 'operationLog', uri: 'tk://demo/log_3' },
        ] }),
        tkRow(4, { proofs: [
          { type: 'screenshot', uri: 'tk://demo/shot_4.png' },
          { type: 'operationLog', uri: 'tk://demo/模拟日志_4' },
        ] }),
      ],
    );
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['report_simulated']);
    for (const n of [2, 3, 4]) assert.deepEqual(issuesFor(report, `T-DEMO-${n}`), ['takeover_simulated']);
  });

  test('相近但不含标记的来源不误杀', async () => {
    const { report } = await run(
      [fsRow(1, { source: 'mockingbird-store-feed' }), fsRow(2, { origin: 'production' })],
      [tkRow(1, { source: 'test-suite-runner-prod' }), tkRow(2, { origin: 'fixtures-free' })],
    );
    assert.equal(report.ok, true, JSON.stringify(report.results));
  });
});

describe('回归：requiredEvidence 不能被放空', () => {
  const noEvidenceReceipts = () => ({
    fs: [fsRow(1, { evidence: [] })],
    tk: [tkRow(1, { proofs: [] })],
  });

  for (const [label, requiredEvidence] of [
    ['report 传空数组', { report: [] }],
    ['takeover 传空数组', { takeover: [] }],
    ['双侧均传空数组', { report: [], takeover: [] }],
    ['传 null', null],
    ['传字符串而非数组', { report: 'readback' }],
    ['数组含空串', { takeover: [''] }],
    ['数组含首尾空格', { takeover: [' screenshot'] }],
    ['数组含非字符串', { report: [42] }],
    ['拼错侧名', { reports: ['auditTrail'] }],
    ['传数组本身', ['screenshot']],
  ]) {
    test(`${label}：配置拒绝、不读端口、无证回执不通过`, async () => {
      const { fs, tk } = noEvidenceReceipts();
      const { report, fa, ta } = await run(fs, tk, { options: { requiredEvidence } });
      assert.equal(report.ok, false);
      assert.deepEqual(report.errors, [{ source: 'options', code: 'invalid_required_evidence' }]);
      assert.deepEqual(report.results, []);
      assert.equal(fa.stats.calls, 0);
      assert.equal(ta.stats.calls, 0);
    });
  }

  test('传空对象等同默认：无证回执仍判缺证', async () => {
    const { fs, tk } = noEvidenceReceipts();
    const { report } = await run(fs, tk, { options: { requiredEvidence: {} } });
    assert.equal(report.ok, false);
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['report_evidence_missing', 'takeover_evidence_missing']);
  });

  test('默认配置下证据为空数组也判缺证', async () => {
    const { fs, tk } = noEvidenceReceipts();
    const { report } = await run(fs, tk);
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['report_evidence_missing', 'takeover_evidence_missing']);
  });

  test('注入种类只能追加、不能替换默认种类', async () => {
    const { report } = await run(
      [fsRow(1, { evidence: [{ kind: 'auditTrail', ref: 'fs://demo/audit_1' }] }), fsRow(2, { evidence: [
        { kind: 'sourceRecord', ref: 'fs://demo/rec_2' },
        { kind: 'readback', ref: 'fs://demo/readback_2' },
        { kind: 'auditTrail', ref: 'fs://demo/audit_2' },
      ] })],
      [tkRow(1), tkRow(2)],
      { options: { requiredEvidence: { report: ['auditTrail'] } } },
    );
    assert.deepEqual(issuesFor(report, 'T-DEMO-1'), ['report_evidence_missing']);
    assert.deepEqual(issuesFor(report, 'T-DEMO-2'), []);
  });

  test('默认证据清单冻结，运行期无法篡改', () => {
    assert.throws(() => { DEFAULT_REQUIRED_EVIDENCE.report.length = 0; }, TypeError);
    assert.throws(() => { DEFAULT_REQUIRED_EVIDENCE.takeover = []; }, TypeError);
    assert.deepEqual([...DEFAULT_REQUIRED_EVIDENCE.report], ['sourceRecord', 'readback']);
  });

  test('配置错误与业务日错误同时出现时一并报告', async () => {
    const { report } = await run([fsRow(1)], [tkRow(1)], {
      options: { requiredEvidence: { report: [] }, businessDay: 'bad-day' },
    });
    assert.deepEqual(report.errors, [
      { source: 'options', code: 'invalid_required_evidence' },
      { source: 'options', code: 'invalid_business_day' },
    ]);
  });
});
