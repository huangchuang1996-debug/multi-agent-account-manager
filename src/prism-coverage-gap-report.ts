// 1742C 回收 C02 coverage-gap-report：渠道缺报来源展示转换层。
// 纯函数、无依赖、无网络；渲染结果不含 <script>，交互（筛选联动、方向键）
// 由宿主显式接线。参考主线 59941a8 去重口径：直接消费主线 coverageHistory
// 的日行（status 完整/缺报/部分、reason、gapSource），不另起覆盖判定逻辑；
// 另提供 F 对账结果（reconcileDailyOriginals 同构）单日转换。
//
// 判缺纪律：缺失绝不显示为 0——缺报/未接入/权限不足/未知状态一律无值；
// 只有有限 number 才算数值，不做字符串隐式转换；真实零值单列标注。

export interface GapStatus {
  key: string;
  label: string;
  absent: boolean;
  column?: string;
}

export const STATUS: Readonly<Record<string, GapStatus>> = Object.freeze({
  missing: Object.freeze({key: "missing", label: "缺报", absent: true}),
  partial: Object.freeze({key: "partial", label: "部分", absent: false}),
  not_connected: Object.freeze({key: "not_connected", label: "未接入", absent: true}),
  no_permission: Object.freeze({key: "no_permission", label: "权限不足", absent: true}),
  no_data: Object.freeze({key: "no_data", label: "无数据", absent: true, column: "missing"}),
  ok: Object.freeze({key: "ok", label: "完整", absent: false}),
  unknown: Object.freeze({key: "unknown", label: "未知状态", absent: true}),
});

export const GAP_COLUMNS = Object.freeze(["missing", "partial", "not_connected", "no_permission"]);

const STATUS_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  missing: "missing", absent: "missing", unreported: "missing",
  partial: "partial",
  not_connected: "not_connected", unconnected: "not_connected",
  no_permission: "no_permission", forbidden: "no_permission", permission_denied: "no_permission",
  no_data: "no_data", nodata: "no_data",
  ok: "ok", reported: "ok", complete: "ok",
  缺报: "missing", 部分: "partial", 完整: "ok",
  未接入: "not_connected", 权限不足: "no_permission", 无数据: "no_data",
});

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;",
};

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"'`]/g, (c) => HTML_ESCAPES[c]);
}

export function normalizeStatus(raw: unknown): string {
  const key = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return Object.hasOwn(STATUS_ALIASES, key) ? STATUS_ALIASES[key] : "unknown";
}

const numberFormat = new Intl.NumberFormat("zh-CN", {maximumFractionDigits: 6});

export interface ClassifiedValue { kind: "missing" | "zero" | "number"; text: string }

export function classifyValue(status: string, value: unknown): ClassifiedValue {
  if (STATUS[status]?.absent ?? true) return {kind: "missing", text: "—"};
  if (typeof value !== "number" || !Number.isFinite(value)) return {kind: "missing", text: "—"};
  if (value === 0) return {kind: "zero", text: "0"};
  return {kind: "number", text: numberFormat.format(value)};
}

function textOrEmpty(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

export interface GapRow {
  day: string;
  store: string;
  platform: string;
  status: string;
  rawStatus: string;
  reason: string;
  gapSource: string;
  owner: string;
  value: ClassifiedValue;
}

export interface CoverageInputEntry {
  day?: unknown;
  rows?: Array<Record<string, unknown>>;
}

export function flattenCoverage(coverage: CoverageInputEntry[] | null | undefined): {rows: GapRow[]; skipped: number} {
  if (coverage === null || coverage === undefined) return {rows: [], skipped: 0};
  if (!Array.isArray(coverage)) throw new TypeError("coverage 必须是数组");
  const rows: GapRow[] = [];
  let skipped = 0;
  for (const entry of coverage) {
    if (!entry || typeof entry !== "object" || !Array.isArray(entry.rows)) {
      skipped += 1;
      continue;
    }
    const day = textOrEmpty(entry.day);
    for (const r of entry.rows) {
      if (!r || typeof r !== "object") {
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
        owner: textOrEmpty(r.owner),
        value: classifyValue(status, r.value),
      });
    }
  }
  return {rows, skipped};
}

function toFilterSet(v: unknown): Set<string> | null {
  if (v === null || v === undefined || v === "") return null;
  const list = (Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean);
  return list.length ? new Set(list) : null;
}

export interface GapFilters {day?: unknown; store?: unknown; platform?: unknown}

export function filterRows(rows: GapRow[], filters: GapFilters = {}): GapRow[] {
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

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortRows(rows: GapRow[]): GapRow[] {
  return [...rows].sort((a, b) => cmp(a.day, b.day) || cmp(a.store, b.store) || cmp(a.platform, b.platform));
}

export function summarize(rows: GapRow[]): Record<string, number> {
  const counts: Record<string, number> = {missing: 0, partial: 0, not_connected: 0, no_permission: 0, no_data: 0, ok: 0, unknown: 0};
  for (const r of rows) counts[r.status] += 1;
  return counts;
}

function distinct(rows: GapRow[], field: "day" | "store" | "platform"): string[] {
  return [...new Set(rows.map((r) => r[field]))].sort(cmp);
}

function filterLabel(v: unknown): string {
  const set = toFilterSet(v);
  return set ? [...set].join("、") : "全部";
}

function renderSelect(prefix: string, name: string, label: string, values: string[], current: unknown): string {
  const selected = toFilterSet(current);
  const id = `${prefix}-filter-${name}`;
  const opts = [`<option value=""${selected ? "" : " selected"}>全部</option>`]
    .concat(
      values.map((v) => {
        const isSel = selected?.has(v) ? " selected" : "";
        return `<option value="${escapeHtml(v)}"${isSel}>${escapeHtml(v || "未注明")}</option>`;
      }),
    )
    .join("");
  return `<label for="${id}">${label}</label><select id="${id}" name="${name}" data-filter="${name}">${opts}</select>`;
}

function renderValueCell(value: ClassifiedValue, status: string): string {
  if (value.kind === "missing") {
    return `<td class="cov-value" data-value-kind="missing"><span aria-hidden="true">—</span><span class="cov-tag">缺失</span></td>`;
  }
  if (value.kind === "zero") {
    return `<td class="cov-value" data-value-kind="zero">0<span class="cov-tag">真实零</span></td>`;
  }
  const partialTag = status === "partial" ? '<span class="cov-tag">部分值</span>' : "";
  return `<td class="cov-value" data-value-kind="number">${escapeHtml(value.text)}${partialTag}</td>`;
}

function renderRow(r: GapRow, index: number): string {
  const isGap = r.status !== "ok";
  const column = STATUS[r.status].column ?? r.status;
  const gapCells = GAP_COLUMNS.map((col) =>
    column === col
      ? `<td class="cov-gap" data-col="${col}">${STATUS[r.status].label}</td>`
      : `<td class="cov-gap" data-col="${col}"></td>`,
  ).join("");
  const source = isGap ? escapeHtml(r.gapSource || "未注明") : escapeHtml(r.gapSource);
  let reason = isGap ? escapeHtml(r.reason || "未注明") : escapeHtml(r.reason);
  if (r.status === "unknown") {
    reason = `<span class="cov-tag">未知状态：${escapeHtml(r.rawStatus || "空")}</span>${reason}`;
  }
  return (
    `<tr tabindex="${index === 0 ? "0" : "-1"}" data-row-index="${index}" data-status="${r.status}"` +
    ` data-day="${escapeHtml(r.day)}" data-store="${escapeHtml(r.store)}" data-platform="${escapeHtml(r.platform)}" data-owner="${escapeHtml(r.owner)}">` +
    `<th scope="row">${escapeHtml(r.day || "未注明")}</th>` +
    `<td>${escapeHtml(r.store || "未注明")}</td>` +
    `<td>${escapeHtml(r.platform || "未注明")}</td>` +
    gapCells +
    `<td class="cov-source">${source}</td>` +
    `<td class="cov-reason">${reason}</td>` +
    renderValueCell(r.value, r.status) +
    `</tr>`
  );
}

export interface CoverageReportOptions {
  filters?: GapFilters;
  idPrefix?: string;
  title?: string;
  wired?: boolean;
}

export function renderCoverageReport(coverage: CoverageInputEntry[] | null | undefined, options: CoverageReportOptions = {}): string {
  const filters = options.filters ?? {};
  const prefix = String(options.idPrefix ?? "cov").replace(/[^A-Za-z0-9_-]/g, "") || "cov";
  const title = escapeHtml(options.title ?? "渠道缺报来源");
  const {rows: all, skipped} = flattenCoverage(coverage);
  const rows = sortRows(filterRows(all, filters));
  const counts = summarize(rows);
  const titleId = `${prefix}-title`;
  const hintId = `${prefix}-kbd-hint`;

  const parts: string[] = [];
  parts.push(`<section class="cov-report" data-component="coverage-gap-report" aria-labelledby="${titleId}">`);
  parts.push(`<h2 id="${titleId}">${title}</h2>`);

  parts.push(
    `<form class="cov-filter-form" data-unwired="${options.wired ? "false" : "true"}" aria-label="筛选">` +
      renderSelect(prefix, "day", "日期", distinct(all, "day"), filters.day) +
      renderSelect(prefix, "store", "店铺", distinct(all, "store"), filters.store) +
      renderSelect(prefix, "platform", "平台", distinct(all, "platform"), filters.platform) +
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
    const summaryItems = [...GAP_COLUMNS, "no_data", "ok", "unknown"]
      .filter((k) => (k !== "unknown" && k !== "no_data") || counts[k] > 0)
      .map((k) => `<li data-status="${k}">${STATUS[k].label} <strong>${counts[k]}</strong></li>`)
      .join("");
    parts.push(`<ul class="cov-summary" aria-label="状态汇总">${summaryItems}</ul>`);
    parts.push(`<p class="cov-kbd-hint" id="${hintId}">Tab 进入表格，上下方向键逐行浏览，Home/End 跳至首尾行。</p>`);
    parts.push(
      `<div class="cov-table-wrap" role="region" aria-labelledby="${titleId}" aria-describedby="${hintId}" tabindex="0">`,
    );
    parts.push(
      `<table class="cov-table"><caption>共 ${rows.length} 条，缺失值显示为“—”，不按 0 计</caption>`,
    );
    parts.push(
      "<thead><tr>" +
        '<th scope="col">日期</th><th scope="col">店铺</th><th scope="col">平台</th>' +
        GAP_COLUMNS.map((c) => `<th scope="col">${STATUS[c].label}</th>`).join("") +
        '<th scope="col">缺报来源</th><th scope="col">原因</th><th scope="col">数值</th>' +
        "</tr></thead>",
    );
    parts.push(`<tbody>${rows.map(renderRow).join("")}</tbody></table></div>`);
  }

  if (skipped > 0) {
    parts.push(`<p class="cov-skipped" role="note">已跳过 ${skipped} 条格式无效的记录</p>`);
  }
  parts.push("</section>");
  return parts.join("");
}

export function nextRowIndex(key: string, current: number, total: number): number | null {
  if (total <= 0) return -1;
  switch (key) {
    case "ArrowDown":
      return Math.min(current + 1, total - 1);
    case "ArrowUp":
      return Math.max(current - 1, 0);
    case "Home":
      return 0;
    case "End":
      return total - 1;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// 宿主接线（鸭子类型 DOM）：键盘漫游与筛选联动——宿主插入 HTML 后显式调用。
// ---------------------------------------------------------------------------

interface DomLike {
  querySelector?: (sel: string) => DomLike | null;
  querySelectorAll?: (sel: string) => ArrayLike<DomLike>;
  addEventListener?: (type: string, fn: (ev: never) => void) => void;
  removeEventListener?: (type: string, fn: (ev: never) => void) => void;
  setAttribute?: (name: string, value: string) => void;
  getAttribute?: (name: string) => string | null;
  focus?: () => void;
  contains?: (node: unknown) => boolean;
  ownerDocument?: {activeElement?: unknown};
  innerHTML?: string;
}

interface KeyEventLike {key: string; target: unknown; preventDefault?: () => void}
interface ChangeEventLike {target: unknown; preventDefault?: () => void}

/** 表格行方向键导航（漫游 tabindex）。返回解绑函数。 */
export function attachKeyboardNav(root: DomLike): () => void {
  const wrap = root?.querySelector?.(".cov-table-wrap");
  if (!wrap || typeof wrap.addEventListener !== "function") return () => {};
  const onKeyDown = (event: KeyEventLike) => {
    const rows = Array.from(wrap.querySelectorAll?.("tbody tr") ?? []) as DomLike[];
    const current = rows.indexOf(event.target as DomLike);
    if (current === -1) return;
    const next = nextRowIndex(event.key, current, rows.length);
    if (next === null || next === -1) return;
    event.preventDefault?.();
    rows[current].setAttribute?.("tabindex", "-1");
    rows[next].setAttribute?.("tabindex", "0");
    rows[next].focus?.();
  };
  wrap.addEventListener("keydown", onKeyDown as never);
  return () => wrap.removeEventListener?.("keydown", onKeyDown as never);
}

const FILTER_KEYS = Object.freeze(["day", "store", "platform"]);

function cleanFilters(filters: GapFilters | undefined): GapFilters {
  const out: GapFilters = {};
  for (const k of FILTER_KEYS) {
    if (toFilterSet((filters as Record<string, unknown> | undefined)?.[k])) {
      (out as Record<string, unknown>)[k] = (filters as Record<string, unknown>)[k];
    }
  }
  return out;
}

export interface WireFilterOptions extends CoverageReportOptions {
  onFilterChange?: (filters: GapFilters) => void;
}

/**
 * 把报表渲染进 container 并接管筛选表单：select 变更即重渲染，焦点回到同名
 * 筛选控件；方向键导航随每次重绘重挂。innerHTML 每次重建，监听挂在 container
 * 上做事件委托。返回 update/getFilters/destroy。
 */
export function wireFilterForm(container: DomLike, coverage: CoverageInputEntry[] | null | undefined, options: WireFilterOptions = {}) {
  if (!container || typeof container.addEventListener !== "function") {
    throw new TypeError("container 必须是可监听事件的 DOM 元素");
  }
  const {onFilterChange, filters: initialFilters, ...renderOptions} = options;
  let filters = cleanFilters(initialFilters);
  let detachNav: () => void = () => {};
  let destroyed = false;

  const focusFilter = (name: string | null) => {
    const el = name && container.querySelector?.(`select[data-filter="${name}"]`);
    if (el && typeof el.focus === "function") el.focus();
  };

  const activeFilterName = (): string | null => {
    const active = container.ownerDocument?.activeElement;
    if (!active || typeof container.contains !== "function" || !container.contains(active)) return null;
    return (active as DomLike).getAttribute?.("data-filter") ?? null;
  };

  const render = (focusName: string | null) => {
    detachNav();
    container.innerHTML = renderCoverageReport(coverage, {...renderOptions, filters, wired: true});
    detachNav = attachKeyboardNav(container);
    focusFilter(focusName);
  };

  const onChange = (event: ChangeEventLike) => {
    const target = event.target as (DomLike & {value?: unknown}) | null;
    const name = target?.getAttribute?.("data-filter");
    if (!name || !(FILTER_KEYS as readonly string[]).includes(name)) return;
    filters = cleanFilters({...filters, [name]: target?.value ?? ""});
    render(name);
    onFilterChange?.({...filters});
  };

  const onSubmit = (event: ChangeEventLike) => {
    const target = event.target as (DomLike & {classList?: {contains?: (c: string) => boolean}}) | null;
    if (target?.classList?.contains?.("cov-filter-form")) event.preventDefault?.();
  };

  container.addEventListener("change", onChange as never);
  container.addEventListener("submit", onSubmit as never);
  render(null);

  return {
    update(next: GapFilters): boolean {
      if (destroyed) return false;
      const focusName = activeFilterName();
      filters = cleanFilters(next);
      render(focusName);
      return true;
    },
    getFilters: () => ({...filters}),
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      container.removeEventListener?.("change", onChange as never);
      container.removeEventListener?.("submit", onSubmit as never);
      detachNav();
      container.querySelector?.(".cov-filter-form")?.setAttribute?.("data-unwired", "true");
    },
  };
}

// ---------------------------------------------------------------------------
// 转换器：主线覆盖口径 / F 对账结果 → 报表输入（去重参考 59941a8）
// ---------------------------------------------------------------------------

/**
 * 主线 coverageHistory 日行 → 报表输入。主线行 status 为 完整/缺报/部分，
 * 与 STATUS_ALIASES 中文别名对齐；reason/gapSource 原样透传（含迟到归并与
 * 缺口记录归并结果），不重写判定逻辑。value 取曝光实数（缺报行 absent 不显示）。
 */
export function coverageInputFromHistory(
  history: Array<{day: string; rows: Array<Record<string, unknown>>}>,
): CoverageInputEntry[] {
  return history.map((d) => ({
    day: d.day,
    rows: d.rows.map((r) => ({
      store: r.store,
      platform: r.platform,
      status: r.status,
      reason: r.reason,
      gapSource: r.gapSource ?? r.source,
      owner: r.owner,
    })),
  }));
}

const RECONCILE_STATUS_MAP: Readonly<Record<string, string>> = Object.freeze({
  ok: "ok",
  late: "partial",
  partial: "partial",
  missing: "missing",
  "empty-sync": "missing",
  permission: "no_permission",
  unreadable: "missing",
  duplicate: "missing",
  "date-mismatch": "missing",
});

const RECONCILE_REASON: Readonly<Record<string, string>> = Object.freeze({
  late: "原件迟到（迟到不抵当日）",
  partial: "原件指标不全",
  missing: "当日无原件",
  "empty-sync": "同步为空",
  permission: "读取权限不足",
  unreadable: "原件不可读",
  duplicate: "重复原件未去重",
  "date-mismatch": "业务日期不符",
});

/**
 * F 对账结果（reconcileDailyOriginals 同构）→ 单日报表输入。
 * 渠道行 status/原因按映射转换，detail 与缺字段数并入 reason；全部只读透传。
 */
export function coverageInputFromReconcile(result: {
  businessDay?: unknown;
  day?: unknown;
  channels?: Array<{
    locator?: {store?: unknown; platform?: unknown};
    status?: unknown;
    detail?: unknown;
    missingFields?: unknown;
  }>;
}): CoverageInputEntry[] {
  const day = textOrEmpty(result?.businessDay ?? result?.day);
  const channels = Array.isArray(result?.channels) ? result.channels : [];
  return [{
    day,
    rows: channels.map((ch) => {
      const key = textOrEmpty(ch?.status);
      const status = RECONCILE_STATUS_MAP[key] ?? "unknown";
      const bits = [RECONCILE_REASON[key] ?? (status === "unknown" ? "" : "")];
      const missingFields = typeof ch?.missingFields === "number" && ch.missingFields > 0 ? ch.missingFields : 0;
      if (missingFields) bits.push(`缺${missingFields}字段`);
      const detail = textOrEmpty(ch?.detail);
      if (detail) bits.push(detail);
      return {
        store: textOrEmpty(ch?.locator?.store),
        platform: textOrEmpty(ch?.locator?.platform),
        status,
        reason: bits.filter(Boolean).join(" · "),
        gapSource: "F对账",
      };
    }),
  }];
}
