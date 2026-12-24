// C24-G05 经营分工：汇总接收人与实际执行人分开；十条商家路径；补采门禁。
// 纯函数，无网络、无登录、不改绑。抖音社媒与抖音来客商家路径分开。

export const SUMMARY_SEAT = "02";
export const REVIEW_SEAT = "03";
export const HQ_PARTYKING = "PARTYKING";
export const PARTY_BRANCHES = ["PARTYKING星悦里", "PARTYKING钜潮荟"] as const;
export const MERCHANT_PLATFORMS = ["抖音来客", "美团经营宝"] as const;
export const SOCIAL_PLATFORMS = ["抖音", "小红书"] as const;

export type MerchantSeat = "02" | "07" | "08" | "09";
export type MerchantPath = {
  location: string;
  brand: string;
  platform: (typeof MERCHANT_PLATFORMS)[number];
  executorSeat: MerchantSeat;
  hq: false;
  social: false;
};

// 与 advisorRoutes 十条商家路径同构：来客六家实体、经营宝四家；PARTYKING 两分店单列。
export const merchantTenPaths: MerchantPath[] = [
  {location: "苏杭汇", brand: "苏杭汇", platform: "抖音来客", executorSeat: "02", hq: false, social: false},
  {location: "苏杭汇", brand: "苏杭汇", platform: "美团经营宝", executorSeat: "02", hq: false, social: false},
  {location: "江南公社", brand: "江南公社", platform: "抖音来客", executorSeat: "07", hq: false, social: false},
  {location: "江南公社", brand: "江南公社", platform: "美团经营宝", executorSeat: "07", hq: false, social: false},
  {location: "海屿季", brand: "海屿季", platform: "抖音来客", executorSeat: "08", hq: false, social: false},
  {location: "海屿季", brand: "海屿季", platform: "美团经营宝", executorSeat: "08", hq: false, social: false},
  {location: "芝小官", brand: "芝小官", platform: "抖音来客", executorSeat: "09", hq: false, social: false},
  {location: "芝小官", brand: "芝小官", platform: "美团经营宝", executorSeat: "09", hq: false, social: false},
  {location: "PARTYKING星悦里", brand: "PARTYKING", platform: "抖音来客", executorSeat: "02", hq: false, social: false},
  {location: "PARTYKING钜潮荟", brand: "PARTYKING", platform: "抖音来客", executorSeat: "02", hq: false, social: false},
];

const SEAT_TITLE: Record<MerchantSeat, string> = {
  "02": "商家经营",
  "07": "江南公社经营",
  "08": "海屿季经营",
  "09": "芝小官经营",
};

export function merchantExecutorSeat(store: string): MerchantSeat | "" {
  if (store === "江南公社") return "07";
  if (store === "海屿季") return "08";
  if (store === "芝小官") return "09";
  if (store === "苏杭汇" || store === HQ_PARTYKING || (PARTY_BRANCHES as readonly string[]).includes(store)) return "02";
  return "";
}

export function merchantOwnerLabel(store: string): string {
  const seat = merchantExecutorSeat(store);
  return seat ? seat + " " + SEAT_TITLE[seat] : "未安排";
}

export function isMerchantPlatform(platform: string): boolean {
  return (MERCHANT_PLATFORMS as readonly string[]).includes(platform);
}

export function isSocialPlatform(platform: string): boolean {
  return (SOCIAL_PLATFORMS as readonly string[]).includes(platform);
}

export function isHqMergedStore(store: string): boolean {
  return store === HQ_PARTYKING;
}

export function seatAliasPattern(seat: string): RegExp {
  if (seat === "02") return /^02\s*[·.、 -]\s*.*(?:商家|经营|运营)/;
  if (seat === "03") return /^03\s*[·.、 -]\s*.*(?:独立主审|主审)/;
  if (seat === "07") return /^07\s*[·.、 -]/;
  if (seat === "08") return /^08\s*[·.、 -]/;
  if (seat === "09") return /^09\s*[·.、 -]/;
  return /^$/;
}

export type RecaptureGate = {
  hasAccount: boolean;
  pending?: boolean;
  paused?: boolean;
  assigned?: boolean;
};

export function recaptureAllowed(gate: RecaptureGate): boolean {
  if (!gate.hasAccount) return false;
  if (gate.pending) return false;
  if (gate.paused) return false;
  if (gate.assigned === false) return false;
  return true;
}

export function recaptureBlockReason(gate: RecaptureGate): string {
  if (!gate.hasAccount) return "无账号，不造补采";
  if (gate.pending) return "待定，不造补采";
  if (gate.paused) return "暂停，不造补采";
  if (gate.assigned === false) return "未安排，不造补采";
  return "";
}

export type DutyKey = {location: string; platform: string; account: string; day: string; metric: string};

export function dutyDedupeKey(row: DutyKey): string {
  return JSON.stringify([row.location, row.platform, row.account, row.day, row.metric]);
}

export function dedupeDutyRows<T extends DutyKey & {captured?: string}>(rows: T[]): T[] {
  const seen = new Map<string, T>();
  for (const row of rows) {
    const key = dutyDedupeKey(row);
    const old = seen.get(key);
    if (!old || String(old.captured ?? "") < String(row.captured ?? "")) seen.set(key, row);
  }
  return [...seen.values()];
}

export function visitPayRate(visits: number | null, pays: number | null): {rate: number | null; reason: string} {
  if (visits === null || pays === null) return {rate: null, reason: "缺项不填零"};
  if (visits === 0) return {rate: null, reason: "访问分母为零不算率"};
  return {rate: pays / visits, reason: ""};
}

export type FunnelTrace = {
  location: string;
  platform: string;
  account: string;
  day: string;
  kind: string;
  id: string;
  exposure: number | null;
  visits: number | null;
  pays: number | null;
  writeoff: number | null;
  refund: number | null;
  source: string;
  captured: string;
  visitPay: {rate: number | null; reason: string};
  refundNote: string;
};

type RecordLike = {
  kind: string;
  store: string;
  platform: string;
  day: string;
  captured: string;
  proof: string;
  id: string;
  message?: string;
  account?: string;
  numbers?: (number | null)[];
};

export function traceFunnelRecords(records: RecordLike[]): FunnelTrace[] {
  const rows: FunnelTrace[] = [];
  for (const r of records) {
    if (r.kind !== "商品" && r.kind !== "投放") continue;
    if (!isMerchantPlatform(r.platform)) continue;
    const numbers = r.numbers ?? [];
    const exposure = numbers[0] ?? null;
    const visits = r.kind === "商品" ? (numbers[1] ?? null) : (numbers[2] ?? null);
    const pays = r.kind === "商品" ? (numbers[4] ?? null) : (numbers[3] ?? null);
    const writeoff = r.kind === "商品" ? (numbers[5] ?? null) : (numbers[4] ?? null);
    const account = r.kind === "投放" ? (r.account || "未注明账号") : "商品批次";
    const source = [r.proof, r.message, r.captured].filter(Boolean).join(" · ") || "来源未注明";
    rows.push({
      location: r.store,
      platform: r.platform,
      account,
      day: r.day,
      kind: r.kind,
      id: r.id,
      exposure,
      visits,
      pays,
      writeoff,
      refund: null,
      source,
      captured: r.captured,
      visitPay: visitPayRate(visits, pays),
      refundNote: "退款批次未接入，不填零",
    });
  }
  return dedupeDutyRows(rows.map((row) => ({...row, metric: row.kind + ":" + row.id})));
}
