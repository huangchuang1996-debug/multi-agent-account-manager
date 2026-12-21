// D02: 业务日、采集时间、交易日、来源版本必须分开保存。
// 缺报保持空值，禁止填零。已交样本按提交键去重，不重复回传。

export type MetricValue = number | null;

export type OpsReportStamp = {
  businessDay: string;
  collectedAt: string;
  tradeDay: string;
  sourceVersion: string;
};

export type OpsReportRow = OpsReportStamp & {
  store: string;
  platform: string;
  exposure: MetricValue;
  favorites: MetricValue;
  reviews: MetricValue;
  missing: boolean;
};

export type SubmitDecision =
  | { action: "hold"; reason: string; row: OpsReportRow }
  | { action: "skip_duplicate"; reason: string; key: string; row: OpsReportRow }
  | { action: "ready"; key: string; row: OpsReportRow };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const COLLECTED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?\+08:00$/;

export function parseMetric(raw: string | null | undefined): MetricValue {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const digits = text.endsWith("人") ? text.slice(0, -1) : text;
  if (!/^\d+$/.test(digits)) return null;
  return Number(digits);
}

export function stampFieldsDistinct(stamp: OpsReportStamp): boolean {
  return Boolean(
    stamp.businessDay &&
      stamp.collectedAt &&
      stamp.tradeDay &&
      stamp.sourceVersion &&
      stamp.businessDay !== stamp.collectedAt &&
      stamp.tradeDay !== stamp.collectedAt,
  );
}

export function parseHistoricalReportRow(line: string): OpsReportRow | { error: string } {
  const cols = line.split(",").map((part) => part.trim());
  if (cols.length !== 9) return { error: "历史报表列数不符" };
  const [store, platform, businessDay, collectedAt, tradeDay, sourceVersion, exposureRaw, favoritesRaw, reviewsRaw] = cols;
  if (!store || !platform) return { error: "门店或平台缺失" };
  if (!DAY.test(businessDay)) return { error: "业务日格式不符" };
  if (!COLLECTED.test(collectedAt)) return { error: "采集时间格式不符" };
  if (!DAY.test(tradeDay)) return { error: "交易日格式不符" };
  if (!sourceVersion) return { error: "来源版本缺失" };
  if (businessDay === collectedAt || tradeDay === collectedAt) {
    return { error: "业务日、采集时间、交易日不得混用同一字段" };
  }
  const exposure = parseMetric(exposureRaw);
  const favorites = parseMetric(favoritesRaw);
  const reviews = parseMetric(reviewsRaw);
  const missing = exposure === null || favorites === null || reviews === null;
  return {
    store,
    platform,
    businessDay,
    collectedAt,
    tradeDay,
    sourceVersion,
    exposure,
    favorites,
    reviews,
    missing,
  };
}

export function identifyThreeMetrics(row: OpsReportRow): {
  identified: boolean;
  items: Array<"exposure" | "favorites" | "reviews">;
} {
  const items: Array<"exposure" | "favorites" | "reviews"> = [];
  if (row.exposure !== null) items.push("exposure");
  if (row.favorites !== null) items.push("favorites");
  if (row.reviews !== null) items.push("reviews");
  return { identified: items.length === 3, items };
}

export function submitKey(row: OpsReportRow): string {
  return [row.store, row.platform, row.businessDay, row.sourceVersion].join("|");
}

export function decideRetransmit(row: OpsReportRow, submitted: ReadonlySet<string>): SubmitDecision {
  if (row.missing) {
    return { action: "hold", reason: "缺报不填零，三项未齐不得回传", row };
  }
  const key = submitKey(row);
  if (submitted.has(key)) {
    return { action: "skip_duplicate", reason: "已交样本不重复回传", key, row };
  }
  return { action: "ready", key, row };
}

export type OpsReportStatusView = {
  eveningReport?: {
    generatedAt?: number;
    businessDay?: string;
    collectedAt?: string;
    tradeDay?: string;
    sourceVersion?: string;
    missingStores?: number;
    text?: string;
  };
  historicalRows?: string[];
  submittedKeys?: string[];
};

export function consumeOpsReportStatus(status: OpsReportStatusView): {
  clocks: OpsReportStamp | null;
  missingFilledZero: boolean;
  historical: Array<ReturnType<typeof decideRetransmit> | { action: "reject"; reason: string }>;
} {
  const evening = status.eveningReport;
  const clocks = evening?.businessDay && evening.collectedAt && evening.tradeDay && evening.sourceVersion
    ? {
        businessDay: evening.businessDay,
        collectedAt: evening.collectedAt,
        tradeDay: evening.tradeDay,
        sourceVersion: evening.sourceVersion,
      }
    : null;
  const submitted = new Set(status.submittedKeys ?? []);
  const historical = (status.historicalRows ?? []).map((line) => {
    const row = parseHistoricalReportRow(line);
    if ("error" in row) return { action: "reject" as const, reason: row.error };
    return decideRetransmit(row, submitted);
  });
  return {
    clocks,
    missingFilledZero: false,
    historical,
  };
}

export const HISTORICAL_710_SAMPLE =
  "苏杭汇,抖音来客,2026-07-10,2026-07-11T09:15:00+08:00,2026-07-10,hist-r76-v4,128人,6,3";

export const HISTORICAL_710_MISSING_SAMPLE =
  "苏杭汇,抖音来客,2026-07-10,2026-07-11T09:15:00+08:00,2026-07-10,hist-r76-v4,,,";
