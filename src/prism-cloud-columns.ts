/** 云端事实按 11 栏分类筛选与渲染。只读原字段，不重算拆站或合计。 */

export const CLOUD_COLUMNS = [
  "经营概览",
  "流量来源",
  "搜索分析",
  "商品交易",
  "投放营销",
  "直播大屏",
  "内容分析",
  "评价口碑",
  "顾客资产",
  "行业竞争",
  "行动复盘",
] as const;

export type CloudColumn = (typeof CLOUD_COLUMNS)[number];

export type CloudColumnFact = {
  store: string;
  platform: string;
  day: string;
  metric: string;
  value: number | null;
  unit: string;
  source: string;
  recordId: string;
  collectedAt: string;
  category?: string;
  object?: string;
  /** 原始周期——周期值不误作日值,随日并列展示 */
  period?: string;
};

export type CloudColumnFilter = {
  store?: string;
  platform?: string;
  day?: string;
  category?: string;
  object?: string;
  column?: CloudColumn;
};

export const CLOUD_OWNED_STORES = [
  "苏杭汇",
  "江南公社",
  "海屿季",
  "芝小官",
  "PARTYKING星悦里",
  "PARTYKING钜潮荟",
] as const;

const CATEGORY_COLUMN: Record<string, CloudColumn> = {
  流量与互动: "流量来源",
  门店页流量: "流量来源",
  搜索经营: "搜索分析",
  交易经营: "商品交易",
  商品经营: "商品交易",
  投放表现: "投放营销",
  顾客原周期: "顾客资产",
  人群: "顾客资产",
  经营概览: "经营概览",
  流量来源: "流量来源",
  流量: "流量来源",
  搜索分析: "搜索分析",
  搜索: "搜索分析",
  商品交易: "商品交易",
  交易: "商品交易",
  投放营销: "投放营销",
  投放: "投放营销",
  直播大屏: "直播大屏",
  直播: "直播大屏",
  内容分析: "内容分析",
  内容: "内容分析",
  评价口碑: "评价口碑",
  评价: "评价口碑",
  顾客资产: "顾客资产",
  顾客: "顾客资产",
  行业竞争: "行业竞争",
  竞品: "行业竞争",
  行动复盘: "行动复盘",
  复盘: "行动复盘",
};

const METRIC_COLUMN: Record<string, CloudColumn> = {
  成交金额: "商品交易",
  成交人数: "商品交易",
  成交订单数: "商品交易",
  核销金额: "商品交易",
  退款金额: "商品交易",
  "成交金额（元）": "商品交易",
  "核销金额（元）": "商品交易",
  "退款金额（元）": "商品交易",
  曝光: "流量来源",
  有效曝光: "流量来源",
  访问: "流量来源",
  搜索词: "搜索分析",
  联想词: "搜索分析",
  "花费（元）": "投放营销",
  "现金花费（元）": "投放营销",
  花费: "投放营销",
  现金花费: "投放营销",
  直播间曝光人数: "直播大屏",
  直播间观看人数: "直播大屏",
  商品曝光人数: "直播大屏",
  商品点击人数: "直播大屏",
  直播间成交人数: "直播大屏",
  观看: "内容分析",
  点赞: "内容分析",
  收藏: "内容分析",
  评论: "内容分析",
  星级: "评价口碑",
  评价档位: "评价口碑",
  曝光人数: "顾客资产",
  新增收藏: "顾客资产",
  新增评价: "顾客资产",
};

const esc = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export function isOwnedStore(store: string): boolean {
  return (CLOUD_OWNED_STORES as readonly string[]).includes(store.trim());
}

export function classifyCloudFact(fact: CloudColumnFact): CloudColumn | null {
  const category = (fact.category ?? "").trim();
  if (category && CATEGORY_COLUMN[category]) return CATEGORY_COLUMN[category];
  const metric = fact.metric.trim();
  if (METRIC_COLUMN[metric]) return METRIC_COLUMN[metric];
  return null;
}

export function splitOwnedFacts(facts: CloudColumnFact[]): {
  kept: CloudColumnFact[];
  rejected: CloudColumnFact[];
} {
  const kept: CloudColumnFact[] = [];
  const rejected: CloudColumnFact[] = [];
  for (const fact of facts) {
    if (isOwnedStore(fact.store)) kept.push(fact);
    else rejected.push(fact);
  }
  return { kept, rejected };
}

export function filterCloudFacts(facts: CloudColumnFact[], filter: CloudColumnFilter = {}): CloudColumnFact[] {
  return splitOwnedFacts(facts).kept.filter((fact) => {
    if (filter.store && fact.store !== filter.store) return false;
    if (filter.platform && fact.platform !== filter.platform) return false;
    if (filter.day && fact.day !== filter.day) return false;
    if (filter.object && (fact.object ?? "") !== filter.object) return false;
    if (filter.category) {
      const original = (fact.category ?? "").trim();
      const classified = classifyCloudFact(fact);
      if (original !== filter.category && classified !== filter.category) return false;
    }
    if (filter.column) {
      if (filter.column === "经营概览") return classifyCloudFact(fact) !== null;
      if (classifyCloudFact(fact) !== filter.column) return false;
    }
    return true;
  });
}

function shownValue(value: number | null): string {
  if (value === null || value === undefined) return "—";
  return String(value);
}

export function renderCloudColumn(facts: CloudColumnFact[], filter: CloudColumnFilter = {}): string {
  const rows = filterCloudFacts(facts, filter);
  const title = filter.column ?? "经营概览";
  const store = filter.store ?? "";
  if (!rows.length) {
    return `<section class="cloud-col" data-cloud-column="${esc(title)}" data-store="${esc(store)}"><h3>${esc(title)}</h3><p class="cloud-empty">本店本栏暂无已收数值</p></section>`;
  }
  const body = rows
    .map((row) => {
      const missing = row.value === null || row.value === undefined;
      return `<li class="cloud-line${missing ? " missing" : ""}" data-record="${esc(row.recordId)}">`
        + `<b>${esc(row.store)} · ${esc(row.platform)}</b>`
        + `<span>${esc(row.metric)} <strong>${esc(shownValue(row.value))}</strong>${row.unit ? ` ${esc(row.unit)}` : ""}</span>`
        + `<small>${esc(row.day)}${row.period ? ` · 周期 ${esc(row.period)}` : ""} · ${esc(row.source)}${row.object ? ` · ${esc(row.object)}` : ""}</small>`
        + `</li>`;
    })
    .join("");
  return `<section class="cloud-col" data-cloud-column="${esc(title)}" data-store="${esc(store)}"><h3>${esc(title)}</h3><ul class="cloud-lines">${body}</ul></section>`;
}
