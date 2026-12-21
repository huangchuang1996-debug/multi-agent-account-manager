import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderCoverageReport,
  escapeHtml,
  normalizeStatus,
  classifyValue,
  flattenCoverage,
  filterRows,
  summarize,
  nextRowIndex,
  attachKeyboardNav,
  wireFilterForm,
} from './coverage-gap-report.mjs';

// 虚构样例，店铺/平台均为脱敏代号
const sample = () => [
  {
    day: '2026-12-01',
    rows: [
      { store: '示例店A', platform: '平台甲', status: 'missing', reason: '接口超时', gapSource: 'platform_api', value: 0 },
      { store: '示例店A', platform: '平台乙', status: 'ok', reason: '', gapSource: '', value: 0 },
      { store: '示例店B', platform: '平台甲', status: 'partial', reason: '仅上午数据', gapSource: 'manual_upload', value: 1234.5 },
    ],
  },
  {
    day: '2026-12-02',
    rows: [
      { store: '示例店A', platform: '平台甲', status: 'not_connected', reason: '尚未签约', gapSource: 'onboarding', value: null },
      { store: '示例店B', platform: '平台乙', status: 'no_permission', reason: '授权过期', gapSource: 'oauth', value: 88 },
      { store: '示例店B', platform: '平台甲', status: 'ok', reason: '', gapSource: '', value: 42 },
    ],
  },
];

function rowHtml(html, { day, store, platform }) {
  const re = new RegExp(`<tr[^>]*data-day="${day}" data-store="${store}" data-platform="${platform}">.*?</tr>`);
  const m = html.match(re);
  assert.ok(m, `找不到行 ${day}/${store}/${platform}`);
  return m[0];
}

function deepFreeze(o) {
  if (o && typeof o === 'object') {
    Object.values(o).forEach(deepFreeze);
    Object.freeze(o);
  }
  return o;
}

test('escapeHtml 转义全部危险字符', () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&\``), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&#96;');
  assert.equal(escapeHtml(null), '');
});

test('文本与属性中的注入内容被转义，不产生可执行标签', () => {
  const html = renderCoverageReport([
    {
      day: '2026-12-03"><img src=x onerror=1>',
      rows: [{ store: '<script>alert(1)</script>', platform: '"平台"', status: 'missing', reason: '<b>x</b>', gapSource: "a'b", value: null }],
    },
  ]);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<b>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('data-day="2026-12-03&quot;&gt;&lt;img src=x onerror=1&gt;"'));
  assert.ok(html.includes('a&#39;b'));
});

test('缺报/未接入/权限不足即使带数值也不显示为数字或 0', () => {
  const html = renderCoverageReport(sample());
  const missing = rowHtml(html, { day: '2026-12-01', store: '示例店A', platform: '平台甲' });
  assert.match(missing, /data-value-kind="missing"/);
  assert.doesNotMatch(missing, /data-value-kind="zero"/);
  const noPerm = rowHtml(html, { day: '2026-12-02', store: '示例店B', platform: '平台乙' });
  assert.match(noPerm, /data-value-kind="missing"/);
  assert.doesNotMatch(noPerm, />88</);
  const notConn = rowHtml(html, { day: '2026-12-02', store: '示例店A', platform: '平台甲' });
  assert.match(notConn, /data-value-kind="missing"/);
});

test('真实零与缺失区分显示', () => {
  const html = renderCoverageReport(sample());
  const zero = rowHtml(html, { day: '2026-12-01', store: '示例店A', platform: '平台乙' });
  assert.match(zero, /data-value-kind="zero">0<span class="cov-tag">真实零<\/span>/);
});

test('classifyValue：null/NaN/Infinity/字符串 均视为缺失，不隐式转数字', () => {
  for (const v of [null, undefined, NaN, Infinity, '0', '12', {}]) {
    assert.equal(classifyValue('ok', v).kind, 'missing', `值 ${String(v)}`);
  }
  assert.equal(classifyValue('ok', 0).kind, 'zero');
  assert.equal(classifyValue('ok', -0).kind, 'zero');
  assert.equal(classifyValue('partial', 5).kind, 'number');
  assert.equal(classifyValue('missing', 5).kind, 'missing');
  assert.equal(classifyValue('unknown', 5).kind, 'missing');
});

test('四种缺口状态分列展示，来源与原因各占一列', () => {
  const html = renderCoverageReport(sample());
  const thead = html.match(/<thead>.*?<\/thead>/)[0];
  const headers = [...thead.matchAll(/<th scope="col">(.*?)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(headers, ['日期', '店铺', '平台', '缺报', '部分', '未接入', '权限不足', '缺报来源', '原因', '数值']);

  const partial = rowHtml(html, { day: '2026-12-01', store: '示例店B', platform: '平台甲' });
  assert.match(partial, /<td class="cov-gap" data-col="partial">部分<\/td>/);
  assert.match(partial, /<td class="cov-gap" data-col="missing"><\/td>/);
  assert.match(partial, /<td class="cov-source">manual_upload<\/td>/);
  assert.match(partial, /<td class="cov-reason">仅上午数据<\/td>/);
  assert.match(partial, /1,234\.5<span class="cov-tag">部分值<\/span>/);

  const missing = rowHtml(html, { day: '2026-12-01', store: '示例店A', platform: '平台甲' });
  assert.match(missing, /data-col="missing">缺报</);
  const notConn = rowHtml(html, { day: '2026-12-02', store: '示例店A', platform: '平台甲' });
  assert.match(notConn, /data-col="not_connected">未接入</);
  const noPerm = rowHtml(html, { day: '2026-12-02', store: '示例店B', platform: '平台乙' });
  assert.match(noPerm, /data-col="no_permission">权限不足</);
});

test('缺口行来源/原因为空时显示“未注明”', () => {
  const html = renderCoverageReport([{ day: 'd1', rows: [{ store: 's', platform: 'p', status: 'missing' }] }]);
  assert.match(html, /<td class="cov-source">未注明<\/td><td class="cov-reason">未注明<\/td>/);
});

test('未知状态单独标注且数值按缺失处理', () => {
  const html = renderCoverageReport([{ day: 'd1', rows: [{ store: 's', platform: 'p', status: 'weird', value: 3 }] }]);
  assert.match(html, /data-status="unknown"/);
  assert.match(html, /未知状态：weird/);
  assert.match(html, /data-value-kind="missing"/);
  assert.match(html, /<li data-status="unknown">未知状态 <strong>1<\/strong><\/li>/);
});

test('normalizeStatus 支持别名与大小写', () => {
  assert.equal(normalizeStatus(' Missing '), 'missing');
  assert.equal(normalizeStatus('forbidden'), 'no_permission');
  assert.equal(normalizeStatus('unconnected'), 'not_connected');
  assert.equal(normalizeStatus('reported'), 'ok');
  assert.equal(normalizeStatus(undefined), 'unknown');
  assert.equal(normalizeStatus('toString'), 'unknown');
});

test('按日期筛选', () => {
  const html = renderCoverageReport(sample(), { filters: { day: '2026-12-02' } });
  assert.equal((html.match(/<tr tabindex/g) || []).length, 3);
  assert.ok(!html.includes('data-day="2026-12-01"'));
  assert.match(html, /当前筛选：日期 2026-12-02 · 店铺 全部 · 平台 全部/);
  assert.match(html, /<option value="2026-12-02" selected>/);
});

test('按店铺与平台组合筛选，支持数组多选', () => {
  const { rows } = flattenCoverage(sample());
  assert.equal(filterRows(rows, { store: '示例店B', platform: '平台甲' }).length, 2);
  assert.equal(filterRows(rows, { platform: ['平台乙'] }).length, 2);
  assert.equal(filterRows(rows, { store: ['示例店A', '示例店B'], day: '2026-12-01' }).length, 3);
  assert.equal(filterRows(rows, { store: '', platform: [] }).length, 6);
});

test('行按日期/店铺/平台排序', () => {
  const html = renderCoverageReport(sample());
  const order = [...html.matchAll(/data-day="([^"]*)" data-store="([^"]*)" data-platform="([^"]*)"/g)].map((m) => m.slice(1).join('|'));
  assert.deepEqual(order, [...order].sort());
});

test('汇总计数基于筛选后结果', () => {
  const { rows } = flattenCoverage(sample());
  assert.deepEqual(summarize(rows), { missing: 1, partial: 1, not_connected: 1, no_permission: 1, no_data: 0, ok: 2, unknown: 0 });
  const html = renderCoverageReport(sample(), { filters: { store: '示例店A' } });
  assert.match(html, /<li data-status="missing">缺报 <strong>1<\/strong><\/li>/);
  assert.match(html, /<li data-status="partial">部分 <strong>0<\/strong><\/li>/);
  assert.ok(!html.includes('<li data-status="unknown">'));
  assert.ok(!html.includes('<li data-status="no_data">'));
});

test('中文 status 映射：缺报/部分/完整/未接入/权限不足/无数据，英文映射保留', () => {
  const pairs = [
    ['缺报', 'missing'],
    ['部分', 'partial'],
    ['完整', 'ok'],
    ['未接入', 'not_connected'],
    ['权限不足', 'no_permission'],
    ['无数据', 'no_data'],
    ['\u3000无数据 ', 'no_data'],
    ['no_data', 'no_data'],
    ['missing', 'missing'],
    ['partial', 'partial'],
    ['ok', 'ok'],
    ['not_connected', 'not_connected'],
    ['no_permission', 'no_permission'],
    ['缺', 'unknown'],
  ];
  for (const [raw, expected] of pairs) assert.equal(normalizeStatus(raw), expected, raw);
});

test('中文 status 渲染：分列正确，缺失不填零，完整的 0 为真实零', () => {
  const html = renderCoverageReport([
    {
      day: '2026-12-05',
      rows: [
        { store: '店1', platform: '平台甲', status: '缺报', value: 0 },
        { store: '店2', platform: '平台甲', status: '部分', value: 7 },
        { store: '店3', platform: '平台甲', status: '完整', value: 0 },
        { store: '店4', platform: '平台甲', status: '未接入', value: 0 },
        { store: '店5', platform: '平台甲', status: '权限不足', value: 9 },
        { store: '店6', platform: '平台甲', status: '无数据', value: 0, gapSource: 'pos_export' },
      ],
    },
  ]);
  const row = (store) => rowHtml(html, { day: '2026-12-05', store, platform: '平台甲' });
  assert.match(row('店1'), /data-col="missing">缺报<.*data-value-kind="missing"/);
  assert.match(row('店2'), /data-col="partial">部分<.*data-value-kind="number">7<span class="cov-tag">部分值/);
  assert.match(row('店3'), /data-status="ok"/);
  assert.match(row('店3'), /data-value-kind="zero"/);
  assert.match(row('店4'), /data-col="not_connected">未接入<.*data-value-kind="missing"/);
  assert.match(row('店5'), /data-col="no_permission">权限不足<.*data-value-kind="missing"/);
  assert.match(row('店6'), /data-status="no_data"/);
  assert.match(row('店6'), /data-col="missing">无数据</);
  assert.match(row('店6'), /<td class="cov-source">pos_export<\/td><td class="cov-reason">未注明<\/td>/);
  assert.match(row('店6'), /data-value-kind="missing"/);
  for (const s of ['店1', '店4', '店5', '店6']) assert.doesNotMatch(row(s), /data-value-kind="zero"/);
  assert.match(html, /<li data-status="missing">缺报 <strong>1<\/strong><\/li>/);
  assert.match(html, /<li data-status="no_data">无数据 <strong>1<\/strong><\/li>/);
  assert.match(html, /<li data-status="ok">完整 <strong>1<\/strong><\/li>/);
});

test('空态：无数据与筛选无结果区分', () => {
  for (const input of [[], null, undefined, [{ day: 'd', rows: [] }]]) {
    const html = renderCoverageReport(input);
    assert.match(html, /data-empty="no-data"/);
    assert.match(html, /role="status"/);
    assert.ok(!html.includes('<table'));
  }
  const html = renderCoverageReport(sample(), { filters: { store: '不存在的店' } });
  assert.match(html, /data-empty="no-match"/);
  assert.ok(!html.includes('<table'));
});

test('非法输入：非数组抛 TypeError，坏记录跳过并提示', () => {
  assert.throws(() => renderCoverageReport('oops'), TypeError);
  assert.throws(() => renderCoverageReport({ day: 'x' }), TypeError);
  const html = renderCoverageReport([null, { day: 'd' }, { day: 'd1', rows: [null, { store: 's', platform: 'p', status: 'ok', value: 1 }] }]);
  assert.match(html, /已跳过 3 条格式无效的记录/);
  assert.equal((html.match(/<tr tabindex/g) || []).length, 1);
});

test('不修改输入数据', () => {
  const input = deepFreeze(sample());
  const before = JSON.stringify(input);
  renderCoverageReport(input, { filters: { day: ['2026-12-01'] } });
  assert.equal(JSON.stringify(input), before);
});

test('键盘可达：表格区可聚焦、漫游 tabindex、表头语义', () => {
  const html = renderCoverageReport(sample(), { idPrefix: 'rep1' });
  assert.match(html, /<div class="cov-table-wrap" role="region" aria-labelledby="rep1-title" aria-describedby="rep1-kbd-hint" tabindex="0">/);
  const tabindexes = [...html.matchAll(/<tr tabindex="(-?\d)"/g)].map((m) => m[1]);
  assert.deepEqual(tabindexes, ['0', '-1', '-1', '-1', '-1', '-1']);
  assert.match(html, /<th scope="row">2026-12-01<\/th>/);
  assert.match(html, /<label for="rep1-filter-day">日期<\/label><select id="rep1-filter-day"/);
  assert.ok(!/<script/i.test(html));
});

test('idPrefix 非法字符被清除', () => {
  const html = renderCoverageReport([], { idPrefix: '"><x' });
  assert.match(html, /id="x-title"/);
});

test('nextRowIndex 方向键/Home/End 边界', () => {
  assert.equal(nextRowIndex('ArrowDown', 0, 3), 1);
  assert.equal(nextRowIndex('ArrowDown', 2, 3), 2);
  assert.equal(nextRowIndex('ArrowUp', 0, 3), 0);
  assert.equal(nextRowIndex('Home', 2, 3), 0);
  assert.equal(nextRowIndex('End', 0, 3), 2);
  assert.equal(nextRowIndex('a', 0, 3), null);
  assert.equal(nextRowIndex('ArrowDown', 0, 0), -1);
});

test('attachKeyboardNav 在最小假 DOM 上移动焦点并可解绑', () => {
  const makeRow = (i) => ({
    attrs: { tabindex: i === 0 ? '0' : '-1' },
    focused: false,
    setAttribute(k, v) { this.attrs[k] = v; },
    focus() { this.focused = true; },
  });
  const rows = [makeRow(0), makeRow(1), makeRow(2)];
  let handler = null;
  const wrap = {
    querySelectorAll: () => rows,
    addEventListener: (type, fn) => { if (type === 'keydown') handler = fn; },
    removeEventListener: (type, fn) => { if (handler === fn) handler = null; },
  };
  const root = { querySelector: (sel) => (sel === '.cov-table-wrap' ? wrap : null) };

  const detach = attachKeyboardNav(root);
  let prevented = false;
  handler({ key: 'ArrowDown', target: rows[0], preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
  assert.equal(rows[0].attrs.tabindex, '-1');
  assert.equal(rows[1].attrs.tabindex, '0');
  assert.ok(rows[1].focused);

  handler({ key: 'End', target: rows[1], preventDefault() {} });
  assert.equal(rows[2].attrs.tabindex, '0');

  prevented = false;
  handler({ key: 'x', target: rows[2], preventDefault: () => { prevented = true; } });
  assert.ok(!prevented);

  detach();
  assert.equal(handler, null);
  assert.equal(typeof attachKeyboardNav(null), 'function');
});

// 最小假 DOM：innerHTML 重写后旧元素失效、焦点掉回 body（与浏览器一致），元素按 HTML 内容按需生成。
function makeFakeContainer() {
  const doc = { activeElement: null };
  const listeners = new Map();
  const cache = new Map();
  let html = '';
  let generation = 0;
  const writes = [];

  const makeEl = (sel) => {
    const gen = generation;
    const elListeners = new Map();
    const filterName = sel.match(/data-filter="([^"]+)"/)?.[1] ?? null;
    const el = {
      sel,
      gen,
      owner: container,
      attrs: {},
      listeners: elListeners,
      getAttribute: (k) => (k === 'data-filter' ? filterName : el.attrs[k] ?? null),
      setAttribute: (k, v) => { el.attrs[k] = v; },
      focus: () => { doc.activeElement = el; },
      querySelectorAll: () => [],
      addEventListener: (t, fn) => { if (!elListeners.has(t)) elListeners.set(t, new Set()); elListeners.get(t).add(fn); },
      removeEventListener: (t, fn) => { elListeners.get(t)?.delete(fn); },
      classList: { contains: (c) => sel === `.${c}` },
    };
    return el;
  };

  const exists = (sel) => {
    const m = sel.match(/^select\[data-filter="([^"]+)"\]$/);
    if (m) return html.includes(`data-filter="${m[1]}">`);
    if (sel === '.cov-table-wrap') return html.includes('class="cov-table-wrap"');
    if (sel === '.cov-filter-form') return html.includes('class="cov-filter-form"');
    return false;
  };

  const container = {
    ownerDocument: doc,
    writes,
    get innerHTML() { return html; },
    set innerHTML(v) {
      html = v;
      writes.push(v);
      generation += 1;
      cache.clear();
      if (doc.activeElement?.owner === container) doc.activeElement = null;
    },
    querySelector(sel) {
      if (!exists(sel)) return null;
      if (!cache.has(sel)) cache.set(sel, makeEl(sel));
      return cache.get(sel);
    },
    contains: (el) => el?.owner === container && el.gen === generation,
    addEventListener: (t, fn) => { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
    removeEventListener: (t, fn) => { listeners.get(t)?.delete(fn); },
    listenerCount: (t) => listeners.get(t)?.size ?? 0,
    dispatch(t, event) { for (const fn of [...(listeners.get(t) ?? [])]) fn(event); },
    changeFilter(name, value) {
      const target = container.querySelector(`select[data-filter="${name}"]`);
      target.value = value;
      target.focus();
      container.dispatch('change', { target });
      return target;
    },
  };
  return { container, doc };
}

const countRows = (html) => (html.match(/<tr tabindex/g) || []).length;

test('wireFilterForm：首次渲染并标记已接线', () => {
  const { container } = makeFakeContainer();
  const ctl = wireFilterForm(container, sample(), { idPrefix: 'w1' });
  assert.match(container.innerHTML, /data-unwired="false"/);
  assert.equal(countRows(container.innerHTML), 6);
  assert.equal(container.listenerCount('change'), 1);
  assert.equal(container.listenerCount('submit'), 1);
  assert.deepEqual(ctl.getFilters(), {});
  ctl.destroy();
});

test('wireFilterForm：更换筛选即重渲染，焦点回到新生成的同名 select', () => {
  const { container, doc } = makeFakeContainer();
  const changes = [];
  const ctl = wireFilterForm(container, sample(), { onFilterChange: (f) => changes.push(f) });

  const oldSelect = container.changeFilter('day', '2026-12-02');
  assert.equal(countRows(container.innerHTML), 3);
  assert.match(container.innerHTML, /<option value="2026-12-02" selected>/);
  assert.match(container.innerHTML, /当前筛选：日期 2026-12-02/);
  assert.notEqual(doc.activeElement, oldSelect);
  assert.equal(doc.activeElement.getAttribute('data-filter'), 'day');
  assert.ok(container.contains(doc.activeElement), '焦点在当前 DOM 中的元素上');
  assert.deepEqual(changes.at(-1), { day: '2026-12-02' });

  container.changeFilter('store', '示例店B');
  assert.equal(countRows(container.innerHTML), 2);
  assert.equal(doc.activeElement.getAttribute('data-filter'), 'store');
  assert.deepEqual(ctl.getFilters(), { day: '2026-12-02', store: '示例店B' });

  container.changeFilter('day', '');
  assert.equal(countRows(container.innerHTML), 3);
  assert.match(container.innerHTML, /当前筛选：日期 全部 · 店铺 示例店B/);
  assert.deepEqual(changes.at(-1), { store: '示例店B' });
  ctl.destroy();
});

test('wireFilterForm：组合无结果时显示空态且筛选控件仍可聚焦', () => {
  const { container, doc } = makeFakeContainer();
  const ctl = wireFilterForm(container, sample(), { filters: { day: '2026-12-02', store: '示例店A' } });
  container.changeFilter('platform', '平台乙');
  assert.match(container.innerHTML, /data-empty="no-match"/);
  assert.equal(doc.activeElement.getAttribute('data-filter'), 'platform');
  container.changeFilter('platform', '');
  assert.equal(countRows(container.innerHTML), 1);
  assert.equal(doc.activeElement.getAttribute('data-filter'), 'platform');
  ctl.destroy();
});

test('wireFilterForm：每次重渲染都换绑键盘导航，不残留旧监听', () => {
  const { container } = makeFakeContainer();
  const ctl = wireFilterForm(container, sample());
  const wrap1 = container.querySelector('.cov-table-wrap');
  assert.equal(wrap1.listeners.get('keydown').size, 1);
  container.changeFilter('store', '示例店A');
  const wrap2 = container.querySelector('.cov-table-wrap');
  assert.notEqual(wrap1, wrap2);
  assert.equal(wrap1.listeners.get('keydown').size, 0);
  assert.equal(wrap2.listeners.get('keydown').size, 1);
  ctl.destroy();
  assert.equal(wrap2.listeners.get('keydown').size, 0);
});

test('wireFilterForm：update 保持筛选控件焦点，焦点不在内部时不抢焦点', () => {
  const { container, doc } = makeFakeContainer();
  const ctl = wireFilterForm(container, sample());
  container.querySelector('select[data-filter="platform"]').focus();
  assert.equal(ctl.update({ platform: '平台甲' }), true);
  assert.equal(countRows(container.innerHTML), 4);
  assert.equal(doc.activeElement.getAttribute('data-filter'), 'platform');
  assert.ok(container.contains(doc.activeElement));

  const outside = { owner: null };
  doc.activeElement = outside;
  ctl.update({ day: '2026-12-01' });
  assert.equal(doc.activeElement, outside);
  assert.deepEqual(ctl.getFilters(), { day: '2026-12-01' });
  ctl.destroy();
});

test('wireFilterForm：忽略非筛选控件的 change，阻止表单提交', () => {
  const { container } = makeFakeContainer();
  const ctl = wireFilterForm(container, sample());
  const before = container.writes.length;
  container.dispatch('change', { target: { getAttribute: () => null, value: 'x' } });
  container.dispatch('change', { target: { getAttribute: () => 'evil', value: 'x' } });
  container.dispatch('change', { target: null });
  assert.equal(container.writes.length, before);

  let prevented = false;
  const form = container.querySelector('.cov-filter-form');
  container.dispatch('submit', { target: form, preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
  ctl.destroy();
});

test('wireFilterForm：筛选值经转义输出', () => {
  const { container } = makeFakeContainer();
  const ctl = wireFilterForm(container, sample());
  container.changeFilter('store', '<img src=x onerror=1>');
  assert.ok(!container.innerHTML.includes('<img'));
  assert.match(container.innerHTML, /店铺 &lt;img src=x onerror=1&gt;/);
  assert.match(container.innerHTML, /data-empty="no-match"/);
  ctl.destroy();
});

test('wireFilterForm：destroy 卸载全部监听，之后不再响应且可重复调用', () => {
  const { container } = makeFakeContainer();
  const ctl = wireFilterForm(container, sample());
  ctl.destroy();
  assert.equal(container.listenerCount('change'), 0);
  assert.equal(container.listenerCount('submit'), 0);
  assert.equal(container.querySelector('.cov-filter-form').attrs['data-unwired'], 'true');
  const before = container.writes.length;
  container.dispatch('change', { target: { getAttribute: () => 'day', value: '2026-12-01' } });
  assert.equal(ctl.update({ day: '2026-12-01' }), false);
  assert.equal(container.writes.length, before);
  ctl.destroy();
});

test('wireFilterForm：非法容器抛 TypeError；空数据也能接线', () => {
  assert.throws(() => wireFilterForm(null, []), TypeError);
  assert.throws(() => wireFilterForm({}, []), TypeError);
  const { container } = makeFakeContainer();
  const ctl = wireFilterForm(container, []);
  assert.match(container.innerHTML, /data-empty="no-data"/);
  ctl.destroy();
});
