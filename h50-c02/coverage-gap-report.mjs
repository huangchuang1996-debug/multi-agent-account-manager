// 渠道缺报来源展示：coverage[{day, rows:[{store, platform, status, reason, gapSource, value}]}] -> 可插入页面的 HTML 片段。
// 纯函数、无依赖、无网络；渲染结果不含 <script>，交互（筛选联动、方向键）由宿主显式接线。

export const STATUS = Object.freeze({
  missing: Object.freeze({ key: 'missing', label: '缺报', absent: true }),
  partial: Object.freeze({ key: 'partial', label: '部分', absent: false }),
  not_connected: Object.freeze({ key: 'not_connected', label: '未接入', absent: true }),
  no_permission: Object.freeze({ key: 'no_permission', label: '权限不足', absent: true }),
  no_data: Object.freeze({ key: 'no_data', label: '无数据', absent: true, column: 'missing' }),
  ok: Object.freeze({ key: 'ok', label: '完整', absent: false }),
  unknown: Object.freeze({ key: 'unknown', label: '未知状态', absent: true }),
});

export const GAP_COLUMNS = Object.freeze(['missing', 'partial', 'not_connected', 'no_permission']);

const STATUS_ALIASES = Object.freeze({
  missing: 'missing',
  absent: 'missing',
  unreported: 'missing',
  partial: 'partial',
  not_connected: 'not_connected',
  unconnected: 'not_connected',
  no_permission: 'no_permission',
  forbidden: 'no_permission',
  permission_denied: 'no_permission',
  no_data: 'no_data',
  nodata: 'no_data',
  ok: 'ok',
  reported: 'ok',
  complete: 'ok',
  缺报: 'missing',
  部分: 'partial',
  完整: 'ok',
  未接入: 'not_connected',
  权限不足: 'no_permission',
  无数据: 'no_data',
});

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"'`]/g, (c) => HTML_ESCAPES[c]);
}

export function normalizeStatus(raw) {
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return Object.hasOwn(STATUS_ALIASES, key) ? STATUS_ALIASES[key] : 'unknown';
}

const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });

// 缺失绝不显示为 0：缺报/未接入/权限不足/未知状态一律视为无值；只有有限的 number 才算数值，不做字符串隐式转换。
export function classifyValue(status, value) {
  if (STATUS[status]?.absent ?? true) return { kind: 'missing', text: '—' };
  if (typeof value !== 'number' || !Number.isFinite(value)) return { kind: 'missing', text: '—' };
  if (value === 0) return { kind: 'zero', text: '0' };
  return { kind: 'number', text: numberFormat.format(value) };
}

function textOrEmpty(v) {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

export function flattenCoverage(coverage) {
  if (coverage === null || coverage === undefined) return { rows: [], skipped: 0 };
  if (!Array.isArray(coverage)) throw new TypeError('coverage 必须是数组');
  const rows = [];
  let skipped = 0;
  for (const entry of coverage) {
    if (!entry || typeof entry !== 'object' || !Array.isArray(entry.rows)) {
      skipped += 1;
      continue;
    }
    const day = textOrEmpty(entry.day);
    for (const r of entry.rows) {
      if (!r || typeof r !== 'object') {
        skipped += 1;
        continue;
      }
      const status = normalizeStatus(r.status);
      rows.push({
        day,
        store: textOrEmpty(r.store),
        platform: textOrEmpty(r.platform),
        status,
        rawStatus: textOrEmpty(r.status),
        reason: textOrEmpty(r.reason),
        gapSource: textOrEmpty(r.gapSource),
        value: classifyValue(status, r.value),
      });
    }
  }
  return { rows, skipped };
}

function toFilterSet(v) {
  if (v === null || v === undefined || v === '') return null;
  const list = (Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean);
  return list.length ? new Set(list) : null;
}

export function filterRows(rows, filters = {}) {
  const day = toFilterSet(filters.day);
  const store = toFilterSet(filters.store);
  const platform = toFilterSet(filters.platform);
  return rows.filter(
    (r) =>
      (!day || day.has(r.day)) &&
      (!store || store.has(r.store)) &&
      (!platform || platform.has(r.platform)),
  );
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortRows(rows) {
  return [...rows].sort((a, b) => cmp(a.day, b.day) || cmp(a.store, b.store) || cmp(a.platform, b.platform));
}

export function summarize(rows) {
  const counts = { missing: 0, partial: 0, not_connected: 0, no_permission: 0, no_data: 0, ok: 0, unknown: 0 };
  for (const r of rows) counts[r.status] += 1;
  return counts;
}

function distinct(rows, field) {
  return [...new Set(rows.map((r) => r[field]))].sort(cmp);
}

function filterLabel(v) {
  const set = toFilterSet(v);
  return set ? [...set].join('、') : '全部';
}

function renderSelect(prefix, name, label, values, current) {
  const selected = toFilterSet(current);
  const id = `${prefix}-filter-${name}`;
  const opts = [`<option value=""${selected ? '' : ' selected'}>全部</option>`]
    .concat(
      values.map((v) => {
        const isSel = selected?.has(v) ? ' selected' : '';
        return `<option value="${escapeHtml(v)}"${isSel}>${escapeHtml(v || '未注明')}</option>`;
      }),
    )
    .join('');
  return `<label for="${id}">${label}</label><select id="${id}" name="${name}" data-filter="${name}">${opts}</select>`;
}

function renderValueCell(value, status) {
  if (value.kind === 'missing') {
    return `<td class="cov-value" data-value-kind="missing"><span aria-hidden="true">—</span><span class="cov-tag">缺失</span></td>`;
  }
  if (value.kind === 'zero') {
    return `<td class="cov-value" data-value-kind="zero">0<span class="cov-tag">真实零</span></td>`;
  }
  const partialTag = status === 'partial' ? '<span class="cov-tag">部分值</span>' : '';
  return `<td class="cov-value" data-value-kind="number">${escapeHtml(value.text)}${partialTag}</td>`;
}

function renderRow(r, index) {
  const isGap = r.status !== 'ok';
  const column = STATUS[r.status].column ?? r.status;
  const gapCells = GAP_COLUMNS.map((col) =>
    column === col
      ? `<td class="cov-gap" data-col="${col}">${STATUS[r.status].label}</td>`
      : `<td class="cov-gap" data-col="${col}"></td>`,
  ).join('');
  const source = isGap ? escapeHtml(r.gapSource || '未注明') : escapeHtml(r.gapSource);
  let reason = isGap ? escapeHtml(r.reason || '未注明') : escapeHtml(r.reason);
  if (r.status === 'unknown') {
    reason = `<span class="cov-tag">未知状态：${escapeHtml(r.rawStatus || '空')}</span>${reason}`;
  }
  return (
    `<tr tabindex="${index === 0 ? '0' : '-1'}" data-row-index="${index}" data-status="${r.status}"` +
    ` data-day="${escapeHtml(r.day)}" data-store="${escapeHtml(r.store)}" data-platform="${escapeHtml(r.platform)}">` +
    `<th scope="row">${escapeHtml(r.day || '未注明')}</th>` +
    `<td>${escapeHtml(r.store || '未注明')}</td>` +
    `<td>${escapeHtml(r.platform || '未注明')}</td>` +
    gapCells +
    `<td class="cov-source">${source}</td>` +
    `<td class="cov-reason">${reason}</td>` +
    renderValueCell(r.value, r.status) +
    `</tr>`
  );
}

/**
 * @param {Array<{day:string, rows:Array<object>}>|null|undefined} coverage
 * @param {{filters?:{day?:string|string[], store?:string|string[], platform?:string|string[]}, idPrefix?:string, title?:string}} [options]
 * @returns {string} HTML 片段
 */
export function renderCoverageReport(coverage, options = {}) {
  const filters = options.filters ?? {};
  const prefix = String(options.idPrefix ?? 'cov').replace(/[^A-Za-z0-9_-]/g, '') || 'cov';
  const title = escapeHtml(options.title ?? '渠道缺报来源');
  const { rows: all, skipped } = flattenCoverage(coverage);
  const rows = sortRows(filterRows(all, filters));
  const counts = summarize(rows);
  const titleId = `${prefix}-title`;
  const hintId = `${prefix}-kbd-hint`;

  const parts = [];
  parts.push(`<section class="cov-report" data-component="coverage-gap-report" aria-labelledby="${titleId}">`);
  parts.push(`<h2 id="${titleId}">${title}</h2>`);

  parts.push(
    `<form class="cov-filter-form" data-unwired="${options.wired ? 'false' : 'true'}" aria-label="筛选">` +
      renderSelect(prefix, 'day', '日期', distinct(all, 'day'), filters.day) +
      renderSelect(prefix, 'store', '店铺', distinct(all, 'store'), filters.store) +
      renderSelect(prefix, 'platform', '平台', distinct(all, 'platform'), filters.platform) +
      `</form>`,
  );
  parts.push(
    `<p class="cov-active-filters">当前筛选：日期 ${escapeHtml(filterLabel(filters.day))} · 店铺 ${escapeHtml(
      filterLabel(filters.store),
    )} · 平台 ${escapeHtml(filterLabel(filters.platform))}</p>`,
  );

  if (all.length === 0) {
    parts.push(`<p class="cov-empty" role="status" data-empty="no-data">暂无覆盖数据</p>`);
  } else if (rows.length === 0) {
    parts.push(`<p class="cov-empty" role="status" data-empty="no-match">所选日期/店铺/平台下没有记录</p>`);
  } else {
    const summaryItems = [...GAP_COLUMNS, 'no_data', 'ok', 'unknown']
      .filter((k) => (k !== 'unknown' && k !== 'no_data') || counts[k] > 0)
      .map((k) => `<li data-status="${k}">${STATUS[k].label} <strong>${counts[k]}</strong></li>`)
      .join('');
    parts.push(`<ul class="cov-summary" aria-label="状态汇总">${summaryItems}</ul>`);
    parts.push(`<p class="cov-kbd-hint" id="${hintId}">Tab 进入表格，上下方向键逐行浏览，Home/End 跳至首尾行。</p>`);
    parts.push(
      `<div class="cov-table-wrap" role="region" aria-labelledby="${titleId}" aria-describedby="${hintId}" tabindex="0">`,
    );
    parts.push(`<table class="cov-table"><caption>共 ${rows.length} 条，缺失值显示为“—”，不按 0 计</caption>`);
    parts.push(
      '<thead><tr>' +
        '<th scope="col">日期</th><th scope="col">店铺</th><th scope="col">平台</th>' +
        GAP_COLUMNS.map((c) => `<th scope="col">${STATUS[c].label}</th>`).join('') +
        '<th scope="col">缺报来源</th><th scope="col">原因</th><th scope="col">数值</th>' +
        '</tr></thead>',
    );
    parts.push(`<tbody>${rows.map(renderRow).join('')}</tbody></table></div>`);
  }

  if (skipped > 0) {
    parts.push(`<p class="cov-skipped" role="note">已跳过 ${skipped} 条格式无效的记录</p>`);
  }
  parts.push('</section>');
  return parts.join('');
}

export function nextRowIndex(key, current, total) {
  if (total <= 0) return -1;
  switch (key) {
    case 'ArrowDown':
      return Math.min(current + 1, total - 1);
    case 'ArrowUp':
      return Math.max(current - 1, 0);
    case 'Home':
      return 0;
    case 'End':
      return total - 1;
    default:
      return null;
  }
}

// 宿主插入 HTML 后可选调用：为表格行加漫游 tabindex 与方向键导航。返回解绑函数。
export function attachKeyboardNav(root) {
  const wrap = root?.querySelector?.('.cov-table-wrap');
  if (!wrap) return () => {};
  const onKeyDown = (event) => {
    const rows = [...wrap.querySelectorAll('tbody tr')];
    const current = rows.indexOf(event.target);
    if (current === -1) return;
    const next = nextRowIndex(event.key, current, rows.length);
    if (next === null || next === -1) return;
    event.preventDefault();
    rows[current].setAttribute('tabindex', '-1');
    rows[next].setAttribute('tabindex', '0');
    rows[next].focus();
  };
  wrap.addEventListener('keydown', onKeyDown);
  return () => wrap.removeEventListener('keydown', onKeyDown);
}

const FILTER_KEYS = Object.freeze(['day', 'store', 'platform']);

function cleanFilters(filters) {
  const out = {};
  for (const k of FILTER_KEYS) {
    if (toFilterSet(filters?.[k])) out[k] = filters[k];
  }
  return out;
}

/**
 * 把报表渲染进 container，并接管筛选表单：select 变更即重渲染，焦点回到同名筛选控件。
 * innerHTML 每次重建，所以监听挂在 container 上做事件委托。
 * @param {Element} container
 * @param {Array|null|undefined} coverage
 * @param {{filters?:object, idPrefix?:string, title?:string, onFilterChange?:(filters:object)=>void}} [options]
 * @returns {{update:(filters:object)=>boolean, getFilters:()=>object, destroy:()=>void}}
 */
export function wireFilterForm(container, coverage, options = {}) {
  if (!container || typeof container.addEventListener !== 'function') {
    throw new TypeError('container 必须是可监听事件的 DOM 元素');
  }
  const { onFilterChange, filters: initialFilters, ...renderOptions } = options;
  let filters = cleanFilters(initialFilters);
  let detachNav = () => {};
  let destroyed = false;

  const focusFilter = (name) => {
    const el = name && container.querySelector(`select[data-filter="${name}"]`);
    if (el && typeof el.focus === 'function') el.focus();
  };

  const activeFilterName = () => {
    const active = container.ownerDocument?.activeElement;
    if (!active || typeof container.contains !== 'function' || !container.contains(active)) return null;
    return active.getAttribute?.('data-filter') ?? null;
  };

  const render = (focusName) => {
    detachNav();
    container.innerHTML = renderCoverageReport(coverage, { ...renderOptions, filters, wired: true });
    detachNav = attachKeyboardNav(container);
    focusFilter(focusName);
  };

  const onChange = (event) => {
    const name = event.target?.getAttribute?.('data-filter');
    if (!FILTER_KEYS.includes(name)) return;
    filters = cleanFilters({ ...filters, [name]: event.target.value });
    render(name);
    onFilterChange?.({ ...filters });
  };

  const onSubmit = (event) => {
    if (event.target?.classList?.contains?.('cov-filter-form')) event.preventDefault();
  };

  container.addEventListener('change', onChange);
  container.addEventListener('submit', onSubmit);
  render(null);

  return {
    update(next) {
      if (destroyed) return false;
      const focusName = activeFilterName();
      filters = cleanFilters(next);
      render(focusName);
      return true;
    },
    getFilters: () => ({ ...filters }),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      container.removeEventListener('change', onChange);
      container.removeEventListener('submit', onSubmit);
      detachNav();
      container.querySelector('.cov-filter-form')?.setAttribute?.('data-unwired', 'true');
    },
  };
}
