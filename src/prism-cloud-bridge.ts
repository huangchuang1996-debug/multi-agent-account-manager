/** M4-D24 云端业务投影——月库(品牌·YYYY-MM·门店运营)与 M57 专业表到经营页的内存映射。
 * 铁律:
 * - 美团+点评合计行不再加拆站值(合计行即终值,拆站行单列不重复加)
 * - PARTYKING 品牌行无明确分店禁分摊/伪分店,保留总部口径;
 *   经营趋势按门店或账号明确分 PARTYKING·工业园区星悦里/昆山钜潮荟 时映射两独立地点
 * - 表/字段按名解析,忽略未知字段;空值不补零;重复冲突按记录ID+字段变化复读,不按行数判断
 * - 来源/采集时间/状态凭据索引随行携带;内存投影不落地缓存 */

import { cloudRecordsAll, cloudSearch, cloudTables, type CloudInvoke, type CloudRecordPage } from "./prism-cloud-lark";

export type CloudFact = {
  store: string;
  platform: string;
  day: string;
  metric: string;
  value: number;
  unit: string;
  source: string;
  recordId: string;
  collectedAt: string;
  /** 明细表原字段——业务分类/对象独立保留,不并入 metric/source */
  category?: string;
  object?: string;
};

export type CloudProjection = {
  facts: CloudFact[];
  errors: string[];
  fetchedAt: string;
  bases: { brand: string; token: string; tables: string[] }[];
  /** 逐表真实分页截断——按表记录数与实读行数判定,不用总指标数猜 */
  truncatedTables: string[];
};

const BRANDS = ["苏杭汇", "江南公社", "海屿季", "芝小官", "PARTYKING"] as const;

/** PARTYKING 门店或账号→独立地点映射;品牌裸名保留总部口径不映射分店 */
export function mapPartyStore(raw: string): string {
  if (/PARTYKING.*星悦里/.test(raw)) return "PARTYKING星悦里";
  if (/PARTYKING.*钜潮荟/.test(raw)) return "PARTYKING钜潮荟";
  return raw;
}

/** 平台口径归一:美团+点评合计行保留原名(消费不改名核销);单站行独立 */
function platformOf(raw: unknown): string {
  return String(raw ?? "").trim();
}

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function dayOf(v: unknown): string {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  if (typeof v === "number" && v > 40_000 && v < 60_000) {
    // 飞书日期序号(1899-12-30 起)
    const ms = (v - 25569) * 86400000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  return "";
}

function rowsAsObjects(page: CloudRecordPage): Record<string, unknown>[] {
  return page.rows.map((row) => {
    const obj: Record<string, unknown> = {};
    page.fields.forEach((f, i) => {
      obj[f] = row[i];
    });
    return obj;
  });
}

/** 严格匹配品牌月库:品牌·YYYY-MM·门店运营;动态月份,不硬编索引 */
export async function discoverMonthlyBases(invoke: CloudInvoke | undefined, yyyyMm: string): Promise<{ brand: string; token: string }[]> {
  const hits = await cloudSearch(invoke, `${yyyyMm}·门店运营`);
  const out: { brand: string; token: string }[] = [];
  for (const brand of BRANDS) {
    const want = `${brand}·${yyyyMm}·门店运营`;
    const hit = hits.find((h) => h.docType === "BITABLE" && h.title === want);
    if (hit) out.push({ brand, token: hit.token });
  }
  return out;
}

/** 经营趋势投影——成交金额/成交人数/成交订单数/核销金额/退款金额,逐行带 provenance */
export function projectTrendFacts(page: CloudRecordPage, brand: string, tableName: string, collectedAt: string): CloudFact[] {
  const facts: CloudFact[] = [];
  const metricCols: [string, string][] = [
    ["成交金额（元）", "成交金额"],
    ["成交人数", "成交人数"],
    ["成交订单数", "成交订单数"],
    ["核销金额（元）", "核销金额"],
    ["退款金额（元）", "退款金额"],
  ];
  const rows = rowsAsObjects(page);
  rows.forEach((row, i) => {
    const storeRaw = String(row["门店或账号"] ?? "").trim();
    const platform = platformOf(row["平台"]);
    const day = dayOf(row["日期"]);
    if (!storeRaw || !platform || !day) return; // 缺主键行不入投影,不猜测
    const store = brand === "PARTYKING" ? mapPartyStore(storeRaw) : storeRaw;
    for (const [col, metric] of metricCols) {
      const value = num(row[col]);
      if (value === null) continue; // 空值不补零
      facts.push({
        store,
        platform,
        day,
        metric,
        value,
        unit: metric.includes("金额") ? "元" : metric.includes("人数") ? "人" : "单",
        source: `飞书云端·${brand}月库·${tableName}`,
        recordId: page.recordIds[i] ?? "",
        collectedAt,
      });
    }
  });
  return facts;
}

/** 经营指标明细投影——对象+指标+数值自由形,业务分类/细分随行 */
export function projectMetricFacts(page: CloudRecordPage, brand: string, tableName: string, collectedAt: string): CloudFact[] {
  const facts: CloudFact[] = [];
  const rows = rowsAsObjects(page);
  rows.forEach((row, i) => {
    const storeRaw = String(row["门店或账号"] ?? "").trim();
    const platform = platformOf(row["平台"]);
    const metric = String(row["指标"] ?? "").trim();
    const day = dayOf(row["结束日期"]) || dayOf(row["观测日期"]) || dayOf(row["开始日期"]);
    const value = num(row["数值"]);
    if (!storeRaw || !platform || !metric || !day || value === null) return;
    const store = brand === "PARTYKING" ? mapPartyStore(storeRaw) : storeRaw;
    const unit = String(row["单位"] ?? "").trim();
    const seg = String(row["细分"] ?? "").trim();
    const obj = String(row["对象"] ?? "").trim();
    const cat = String(row["业务分类"] ?? "").trim();
    facts.push({
      store,
      platform,
      day,
      metric: seg ? `${metric}·${seg}` : metric,
      value,
      unit: unit || "—",
      source: `飞书云端·${brand}月库·${tableName}`,
      recordId: page.recordIds[i] ?? "",
      collectedAt,
      ...(cat ? { category: cat } : {}),
      ...(obj ? { object: obj } : {}),
    });
  });
  return facts;
}

/** 云端全量投影——五品牌月库;失败逐品牌如实收集不中断 */
export async function fetchCloudProjection(invoke: CloudInvoke | undefined, yyyyMm: string): Promise<CloudProjection> {
  const collectedAt = new Date().toISOString();
  const facts: CloudFact[] = [];
  const errors: string[] = [];
  const bases: CloudProjection["bases"] = [];
  const truncatedTables: string[] = [];
  let found: { brand: string; token: string }[] = [];
  try {
    found = await discoverMonthlyBases(invoke, yyyyMm);
  } catch (e) {
    errors.push(`月库搜索失败:${e instanceof Error ? e.message : String(e)}`);
    return { facts, errors, fetchedAt: collectedAt, bases, truncatedTables };
  }
  for (const { brand, token } of found) {
    try {
      const tables = await cloudTables(invoke, token);
      bases.push({ brand, token, tables: tables.map((t) => t.name) });
      const trend = tables.find((t) => t.name === "经营趋势");
      if (trend && trend.recordsCount > 0) {
        const page = await cloudRecordsAll(invoke, token, trend.id, [
          "门店或账号", "平台", "日期", "成交金额（元）", "成交人数", "成交订单数", "核销金额（元）", "退款金额（元）", "整理状态",
        ]);
        if (page.rows.length < trend.recordsCount) truncatedTables.push(`${brand}·经营趋势(实读${page.rows.length}/共${trend.recordsCount}行)`);
        facts.push(...projectTrendFacts(page, brand, "经营趋势", collectedAt));
      }
      const detail = tables.find((t) => t.name === "经营指标明细");
      if (detail && detail.recordsCount > 0) {
        const page = await cloudRecordsAll(invoke, token, detail.id, [
          "门店或账号", "单位", "平台", "业务分类", "对象", "结束日期", "观测日期", "开始日期", "细分", "指标", "数值",
        ]);
        if (page.rows.length < detail.recordsCount) truncatedTables.push(`${brand}·经营指标明细(实读${page.rows.length}/共${detail.recordsCount}行)`);
        facts.push(...projectMetricFacts(page, brand, "经营指标明细", collectedAt));
      }
    } catch (e) {
      errors.push(`${brand}:${e instanceof Error ? e.message : String(e)}`);
    }
  }
  for (const brand of BRANDS) {
    if (!found.some((f) => f.brand === brand)) errors.push(`${brand}:月库 ${brand}·${yyyyMm}·门店运营 未搜到`);
  }
  return { facts, errors, fetchedAt: collectedAt, bases, truncatedTables };
}

/** 去重与失效:同 recordId+metric 按采集先后取新;重复冲突保留新行并标注 */
export function dedupeFacts(facts: CloudFact[]): CloudFact[] {
  const byKey = new Map<string, CloudFact>();
  for (const f of facts) {
    const key = `${f.recordId}|${f.metric}|${f.day}`;
    const prev = byKey.get(key);
    if (!prev || prev.collectedAt <= f.collectedAt) byKey.set(key, f);
  }
  return [...byKey.values()];
}
