import { businessDay, label, previousDay, stores } from "./prism-business-collector";
import { currentRecords, type OpsRecord } from "./prism-business-records";
import { buildOpsDailySeries, type AdDailySeries, type LiveDailySeries } from "./prism-ops-daily-series";
import {
  adFunnelReady, adLayers, adviceFor, dailyReportNote, influencerNote, liveFunnelReady,
  liveLayers, missingLayerNames, netProfitOrNull, ratioOrNull,
  sharedAdAccountKeys, trafficKind, type LayerCell, type TrafficKind,
} from "./prism-c24-g04-layers";

// 独立只读诊断：只消费已有直播/投放回执与可选金额旁路，不改共享解析、不写预算、不连平台。
export const DIAG_LANES = ["经营宝推广通", "本地推", "直播逐场"] as const;
export type DiagLane = typeof DIAG_LANES[number];

export const DIAG_THRESHOLDS = {
  windowDays: 1,
  captureHourTolerance: 2,
  funnelDropRatio: 0.4,
  funnelMinClicks: 20,
  spendChangeRatio: 0.5,
  explain: [
    "比较窗口固定为等长 1 个业务日，且取数钟点相差不超过 2 小时，才比较漏斗或消耗。",
    "点击到核销：本期核销/点击相对上期下降达到 40%，且两期点击均不少于 20，记漏斗异常。",
    "点击不少于 20 且核销为 0，记点击到核销中断。",
    "消耗突变：两期消耗均有值且上期大于 0 时，相对变化达到 50%。",
    "缺失或分母为 0 不算转化率，也不算 ROI。订单次数不是成交额，核销次数不是核销额。",
    "同一异常键在未恢复前只保留一条；恢复后再次出现才重新报警。",
  ].join(""),
} as const;

export type DiagMoney = {
  store: string;
  platform: string;
  account?: string;
  id: string;
  day: string;
  captured: string;
  spend: number | null;
  balance: number | null;
  gmv: number | null;
  redeemAmount: number | null;
  proof: string;
  verified: boolean;
};
export const LIVE_ADS_MONEY_HEADER = "02 已核金额 V1";
export const LIVE_ADS_MONEY_FORMAT = "门店,平台,账号别名,计划或场次编号,业务日期,取数时间,凭证编号,消耗,余额,成交额,核销额,金额已核或待核";
export type MoneyBind = { accepted: DiagMoney[]; rejected: { store: string; platform: string; account: string; id: string; reason: string; proof: string }[] };

export type DiagFinding = {
  key: string;
  lane: DiagLane | "未分店";
  kind: string;
  store: string;
  platform: string;
  account: string;
  id: string;
  day: string;
  period: string;
  baselinePeriod: string;
  numerator: number | null;
  denominator: number | null;
  baselineNumerator: number | null;
  baselineDenominator: number | null;
  rate: number | null;
  baselineRate: number | null;
  spend: number | null;
  balance: number | null;
  gmv: number | null;
  redeemAmount: number | null;
  roiGmv: number | null;
  roiRedeem: number | null;
  proof: string;
  captured: string;
  baselineProof: string;
 口径: string;
  suggestion: string;
  nextCheck: string;
  evidence: string;
  possibleCause: string;
  counterexample: string;
  nextExperiment: string;
  reviewWhen: string;
  stopLoss: string;
  attributed: boolean;
  suppressed: boolean;
  recovered: boolean;
};

export type DiagDailyMetric = {
  store: string;
  platform: string;
  day: string;
  views: number | null;
  saves: number | null;
  comments: number | null;
  coverage?: string;
  captured?: string;
};

export type DiagLayerRow = {
  lane: DiagLane;
  store: string;
  platform: string;
  account: string;
  id: string;
  day: string;
  traffic: TrafficKind;
  layers: LayerCell[];
  missing: string[];
  complete: boolean;
};

export type DiagReport = {
  asOf: string;
  today: string;
  thresholds: typeof DIAG_THRESHOLDS;
  findings: DiagFinding[];
  open: DiagFinding[];
  recovered: DiagFinding[];
  excluded: { store: string; platform: string; account: string; id: string; reason: string; proof: string }[];
  roiRows: { lane: DiagLane; store: string; platform: string; account: string; id: string; day: string; spend: number | null; gmv: number | null; redeemAmount: number | null; roiGmv: number | null; roiRedeem: number | null; netProfit: number | null; proof: string }[];
  roiNotes: string[];
  layers: DiagLayerRow[];
  dailyNote: string;
  influencerNote: string;
  sharedAccounts: string[];
};

type Ad = Extract<OpsRecord, { kind: "投放" }>;
type Live = Extract<OpsRecord, { kind: "直播" }>;
type LaneRecord = Ad | Live;

const PARTY_SHARED = "PARTYKING";
const PARTY_BRANCHES = ["PARTYKING星悦里", "PARTYKING钜潮荟"];

export function diagLane(r: OpsRecord): DiagLane | null {
  if (r.kind === "直播") return "直播逐场";
  if (r.kind === "投放" && r.platform === "美团经营宝") return "经营宝推广通";
  if (r.kind === "投放" && r.platform === "抖音来客") return "本地推";
  return null;
}

function hourOf(captured: string) {
  return Number(captured.slice(11, 13));
}
function samePeriod(a: string, b: string) {
  return Math.abs(hourOf(a) - hourOf(b)) <= DIAG_THRESHOLDS.captureHourTolerance;
}
function ratio(num: number | null, den: number | null) {
  return ratioOrNull(num, den);
}
function moneyRoi(amount: number | null, spend: number | null) {
  if (amount === null || spend === null || spend === 0) return null;
  return amount / spend;
}
function n(v: number | null | undefined) {
  return v === undefined ? null : v;
}
function entityKey(r: LaneRecord) {
  if (r.kind === "投放") return JSON.stringify([diagLane(r), r.store, r.platform, r.account, r.id]);
  return JSON.stringify([diagLane(r), r.store, r.platform, r.id, r.day]);
}
function moneyKey(m: DiagMoney) {
  return JSON.stringify([m.store, m.platform, m.account ?? "", m.id, m.day]);
}
function latestByDay(rows: LaneRecord[]) {
  const map = new Map<string, LaneRecord>();
  for (const row of rows) {
    const key = entityKey(row) + "|" + row.day;
    const old = map.get(key);
    if (!old || old.captured < row.captured) map.set(key, row);
  }
  return map;
}
function latestMoney(rows: DiagMoney[]) {
  const map = new Map<string, DiagMoney>();
  for (const row of rows) {
    const key = moneyKey(row);
    const old = map.get(key);
    if (!old || old.captured < row.captured) map.set(key, row);
  }
  return map;
}
function clicksOf(r: LaneRecord) {
  return r.kind === "投放" ? n(r.numbers[1]) : n(r.numbers[3]);
}
function ordersOf(r: LaneRecord) {
  return r.kind === "投放" ? n(r.numbers[3]) : n(r.numbers[4]);
}
function redeemOf(r: LaneRecord) {
  return r.kind === "投放" ? n(r.numbers[4]) : null;
}
function exposureOf(r: LaneRecord) {
  return r.kind === "投放" ? n(r.numbers[0]) : n(r.numbers[0]);
}

function exclusionReason(r: LaneRecord, shared: Set<string> = new Set()): string | null {
  if (r.store === PARTY_SHARED) return "PARTYKING 共用汇总不参与分店归因";
  if (r.kind === "投放" && !r.verified) return "账号归属待核，不参与分店归因";
  if (r.kind === "投放" && shared.has(r.platform + "|" + r.account)) return "共账号跨店，不参与分店归因";
  return null;
}

function findingBase(r: LaneRecord, money: DiagMoney | undefined, extra: Partial<DiagFinding> & Pick<DiagFinding, "key" | "kind" | "suggestion" | "nextCheck" | "口径">, shared: Set<string> = new Set()): DiagFinding {
  const spend = money ? money.spend : null;
  const balance = money ? money.balance : null;
  const gmv = money ? money.gmv : null;
  const redeemAmount = money ? money.redeemAmount : null;
  const advice = adviceFor(extra.kind, extra.evidence ?? ("原件 " + r.proof + " · 取数 " + r.captured));
  return {
    lane: diagLane(r) ?? "未分店",
    store: r.store,
    platform: r.platform,
    account: r.kind === "投放" ? r.account : "",
    id: r.id,
    day: r.day,
    period: r.day + " " + r.captured.slice(11, 16),
    baselinePeriod: "",
    numerator: null,
    denominator: null,
    baselineNumerator: null,
    baselineDenominator: null,
    rate: null,
    baselineRate: null,
    spend,
    balance,
    gmv,
    redeemAmount,
    roiGmv: moneyRoi(gmv, spend),
    roiRedeem: moneyRoi(redeemAmount, spend),
    proof: r.proof,
    captured: r.captured,
    baselineProof: "",
    attributed: exclusionReason(r, shared) === null,
    suppressed: false,
    recovered: false,
    ...advice,
    ...extra,
  };
}

function seriesConflict(r: LaneRecord, ads: AdDailySeries[], live: LiveDailySeries[]) {
  if (r.kind === "投放") {
    const series = ads.find(item => item.platform === r.platform && item.account === r.account);
    const point = series?.points.find(item => item.day === r.day);
    return Boolean(point?.conflict);
  }
  const series = live.find(item => item.store === r.store && item.platform === r.platform);
  const session = series?.points.find(item => item.day === r.day)?.sessions.find(item => item.id === r.id);
  return Boolean(session?.conflict);
}

function snapshotFindings(rows: LaneRecord[], moneyRows: DiagMoney[], asOfCaptured: string, shared: Set<string>, ads: AdDailySeries[], live: LiveDailySeries[], goods: Extract<OpsRecord, { kind: "商品" }>[]): DiagFinding[] {
  const visible = rows.filter(r => r.captured <= asOfCaptured);
  const byDay = latestByDay(visible);
  const money = latestMoney(moneyRows.filter(m => m.captured <= asOfCaptured));
  const latestEntities = new Map<string, LaneRecord>();
  for (const row of byDay.values()) {
    const key = entityKey(row);
    const old = latestEntities.get(key);
    if (!old || old.day < row.day || (old.day === row.day && old.captured < row.captured)) latestEntities.set(key, row);
  }
  const out: DiagFinding[] = [];
  for (const current of latestEntities.values()) {
    const lane = diagLane(current);
    if (!lane) continue;
    const reason = exclusionReason(current, shared);
    const moneyNow = money.get(JSON.stringify([current.store, current.platform, current.kind === "投放" ? current.account : "", current.id, current.day]));
    const prevDay = previousDay(current.day);
    const baseline = byDay.get(entityKey(current) + "|" + prevDay)
      ?? (current.kind === "直播"
        ? [...byDay.values()].filter(r => r.kind === "直播" && r.store === current.store && r.platform === current.platform && r.day === prevDay)
          .sort((a, b) => b.captured.localeCompare(a.captured))[0]
        : undefined);
    const moneyPrev = baseline
      ? money.get(JSON.stringify([baseline.store, baseline.platform, baseline.kind === "投放" ? baseline.account : "", baseline.id, baseline.day]))
      : undefined;
    const koujing = lane + " · 业务日计数 · 非金额";
    const late = current.day < current.captured.slice(0, 10);

    if (reason) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["exclude", current.store, current.platform, current.kind === "投放" ? current.account : current.id, current.id, reason]),
        kind: "归因排除",
        口径: koujing,
        suggestion: reason + "。只保留原件，不把数字摊到分店。",
        nextCheck: "核对该账号或 PARTYKING 分店回执后再纳入诊断。",
        attributed: false,
      }, shared));
      continue;
    }

    if (late) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["late", lane, current.store, current.id, current.day]),
        kind: "迟到回执",
        口径: koujing,
        suggestion: "业务日早于取数日，按迟到件入账，不与当日即时取数混比。",
        nextCheck: "核对该凭证取数时间与业务日，确认是否补数。",
      }, shared));
    }

    if (current.kind === "直播" && (current.state === "未开播" || current.state === "未知")) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["live-state", current.store, current.id, current.day]),
        kind: current.state === "未知" ? "直播状态未知" : "断播或未开播",
        口径: "直播逐场 · 开播状态",
        suggestion: "本场状态为" + current.state + "，先核场次原件，不据此改投放。",
        nextCheck: "回看该场次凭证与取数时间，确认是否补开播或状态仍未知。",
      }, shared));
    }
    if (current.kind === "投放" && current.state === "未知") {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["ad-state", lane, current.store, current.account, current.id, current.day]),
        kind: "投放状态未知",
        口径: lane + " · 计划状态",
        suggestion: "计划状态未知，暂停解读消耗或漏斗，不调整预算。",
        nextCheck: "核对该计划最近实投日与在投状态原件。",
      }, shared));
    }

    const clicks = clicksOf(current);
    const orders = ordersOf(current);
    const redeem = redeemOf(current);
    const exposure = exposureOf(current);
    const missingBits: string[] = [];
    if (exposure === null) missingBits.push(current.kind === "投放" ? "曝光" : "预热曝光");
    if (clicks === null) missingBits.push(current.kind === "投放" ? "点击" : "商品点击");
    if (orders === null) missingBits.push("订单");
    if (current.kind === "投放" && redeem === null) missingBits.push("核销");
    if (current.kind === "投放" && current.numbers[2] === null) missingBits.push("访问");
    if (current.kind === "直播") {
      if (current.numbers[1] === null) missingBits.push("进房");
      if (current.numbers[2] === null) missingBits.push("停留");
    }
    if (missingBits.length) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["missing-count", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id]),
        kind: "计数缺数",
        口径: koujing,
        numerator: redeem ?? orders,
        denominator: clicks,
        suggestion: "缺 " + missingBits.join("、") + "，缺项留空，不填 0，不算转化。",
        nextCheck: "按原回执格式补齐缺列后重跑诊断。",
      }, shared));
    }

    const layers = current.kind === "投放" ? adLayers(current) : liveLayers(current, goods);
    const layerGaps = missingLayerNames(layers);
    if (layerGaps.length) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["layer-gap", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id, current.day]),
        kind: "层级缺数",
        口径: current.kind === "投放" ? lane + " · 曝光/点击/访问/订单/核销" : "直播逐场 · 时长/进房/停留/点品/支付/退款/核销",
        suggestion: "缺 " + layerGaps.join("、") + "，数据不全，不出确定漏斗或成交结论。",
        nextCheck: "按层补原件；缺分母不算比率，缺成本不报净利。",
      }, shared));
    }

    if (seriesConflict(current, ads, live)) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["series-conflict", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id, current.day]),
        kind: "回执冲突",
        口径: "日度序列同刻异值 · 不按先入队一行冒充事实",
        suggestion: "日度序列标记冲突，暂停漏斗、消耗和 ROI 结论。",
        nextCheck: "人工核对原始凭证，不自动合并。",
      }, shared));
    }

    if (!moneyNow || moneyNow.spend === null) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["missing-spend", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id]),
        kind: "消耗缺数",
        口径: lane + " · 消耗金额未接入现有回执",
        suggestion: "现有投放/直播回执不含消耗，不能判断消耗突变，也不能算 ROI。",
        nextCheck: "另核消耗原件；未核前不得把曝光或点击当作消耗。",
      }, shared));
    }
    if (!moneyNow || moneyNow.balance === null) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["missing-balance", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id]),
        kind: "余额缺数",
        口径: lane + " · 余额未接入现有回执",
        suggestion: "余额缺失，只提示缺数，不推断可投天数，不改预算。",
        nextCheck: "核对该账户余额原件与取数时间。",
      }, shared));
    }
    if (!moneyNow || moneyNow.gmv === null || moneyNow.redeemAmount === null) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["missing-amount", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id]),
        kind: "成交额或核销额缺数",
        口径: "成交额与核销额分列 · 次数不得替代金额",
        suggestion: "订单次数≠成交额，核销次数≠核销额。金额缺失时两项 ROI 都不计算。",
        nextCheck: "分别核成交额原件与核销额原件，禁止互相替代。",
      }, shared));
    } else if (!moneyNow.spend || moneyNow.spend === 0) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["roi-skip", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id, current.day]),
        kind: "ROI无法计算",
        口径: "ROI=金额/消耗 · 缺失或零分母不算",
        suggestion: "消耗缺失或为 0，成交额 ROI 与核销额 ROI 均留空。",
        nextCheck: "补消耗分母后再算，且成交额 ROI 与核销额 ROI 分开列。",
      }, shared));
    }

    const funnelReady = current.kind === "投放" ? adFunnelReady(current) : liveFunnelReady(current);
    const conflicted = seriesConflict(current, ads, live);
    if (clicks !== null && clicks >= DIAG_THRESHOLDS.funnelMinClicks && current.kind === "投放" && redeem === 0 && funnelReady && !conflicted) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["funnel-break", lane, current.store, current.account, current.id]),
        kind: "点击到核销中断",
        口径: lane + " · 核销次数/点击",
        numerator: redeem,
        denominator: clicks,
        rate: 0,
        suggestion: "点击已达门槛但核销为 0。核销次数不是核销额，不据此调预算。",
        nextCheck: "核对该计划点击与核销原件，确认是否核销回传延迟。",
      }, shared));
    }
    if (clicks === 0) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["zero-den", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id, current.day]),
        kind: "零分母",
        口径: lane + " · 点击为 0 不算转化、不算 ROI",
        numerator: redeem ?? orders,
        denominator: 0,
        suggestion: "点击为 0，转化率留空。",
        nextCheck: "确认是真实零点击还是缺数被误填 0。",
      }, shared));
    }

    const comparable = baseline && samePeriod(current.captured, baseline.captured) && current.day !== baseline.day;
    if (baseline && !samePeriod(current.captured, baseline.captured)) {
      out.push(findingBase(current, moneyNow, {
        key: JSON.stringify(["period-mismatch", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id, current.day]),
        kind: "时段不可比",
        口径: "等长 " + DIAG_THRESHOLDS.windowDays + " 日 · 取数钟点差须≤" + DIAG_THRESHOLDS.captureHourTolerance + " 小时",
        baselinePeriod: baseline.day + " " + baseline.captured.slice(11, 16),
        baselineProof: baseline.proof,
        suggestion: "两期取数钟点不同，不做漏斗或消耗升降结论。",
        nextCheck: "补同一时段回执后再比较。",
      }, shared));
    }

    if (comparable && baseline && funnelReady && !conflicted && (baseline.kind === "投放" ? adFunnelReady(baseline) : liveFunnelReady(baseline))) {
      const bClicks = clicksOf(baseline);
      const bRedeem = redeemOf(baseline);
      const bOrders = ordersOf(baseline);
      const curRate = current.kind === "投放" ? ratio(redeem, clicks) : ratio(orders, clicks);
      const baseRate = baseline.kind === "投放" ? ratio(bRedeem, bClicks) : ratio(bOrders, bClicks);
      if (curRate !== null && baseRate !== null && clicks !== null && bClicks !== null
        && clicks >= DIAG_THRESHOLDS.funnelMinClicks && bClicks >= DIAG_THRESHOLDS.funnelMinClicks
        && baseRate > 0 && (baseRate - curRate) / baseRate >= DIAG_THRESHOLDS.funnelDropRatio) {
        out.push(findingBase(current, moneyNow, {
          key: JSON.stringify(["funnel-drop", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id]),
          kind: current.kind === "投放" ? "点击到核销漏斗异常" : "点击到订单漏斗异常",
          口径: current.kind === "投放" ? lane + " · 核销次数/点击 · 等长同钟点" : "直播逐场 · 订单/商品点击 · 等长同钟点",
          period: current.day + " " + current.captured.slice(11, 16),
          baselinePeriod: baseline.day + " " + baseline.captured.slice(11, 16),
          numerator: current.kind === "投放" ? redeem : orders,
          denominator: clicks,
          baselineNumerator: baseline.kind === "投放" ? bRedeem : bOrders,
          baselineDenominator: bClicks,
          rate: curRate,
          baselineRate: baseRate,
          baselineProof: baseline.proof,
          suggestion: "相对上期等长同时段下降达到阈值。只建议复核原件，不自动调预算。",
          nextCheck: "对照两期凭证编号、点击分母与核销或订单分子。",
        }, shared));
      }
      if (moneyNow && moneyPrev && moneyNow.spend !== null && moneyPrev.spend !== null && moneyPrev.spend > 0) {
        const change = Math.abs(moneyNow.spend - moneyPrev.spend) / moneyPrev.spend;
        if (change >= DIAG_THRESHOLDS.spendChangeRatio) {
          out.push(findingBase(current, moneyNow, {
            key: JSON.stringify(["spend-change", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id]),
            kind: "消耗突变",
            口径: lane + " · 消耗金额 · 等长同钟点 · 阈值 " + DIAG_THRESHOLDS.spendChangeRatio,
            baselinePeriod: baseline.day + " " + baseline.captured.slice(11, 16),
            numerator: moneyNow.spend,
            denominator: moneyPrev.spend,
            rate: moneyNow.spend / moneyPrev.spend,
            baselineRate: 1,
            baselineProof: moneyPrev.proof,
            suggestion: "消耗相对上期变化达到 50%。只报警，不改预算、不改计划。",
            nextCheck: "核两期消耗原件与账户归属，排除补数或口径切换。",
          }, shared));
        }
      }
    } else if (comparable && baseline && moneyNow && moneyPrev && moneyNow.spend !== null && moneyPrev.spend !== null && moneyPrev.spend > 0 && !conflicted) {
      const change = Math.abs(moneyNow.spend - moneyPrev.spend) / moneyPrev.spend;
      if (change >= DIAG_THRESHOLDS.spendChangeRatio) {
        out.push(findingBase(current, moneyNow, {
          key: JSON.stringify(["spend-change", lane, current.store, current.kind === "投放" ? current.account : current.id, current.id]),
          kind: "消耗突变",
          口径: lane + " · 消耗金额 · 等长同钟点 · 阈值 " + DIAG_THRESHOLDS.spendChangeRatio,
          baselinePeriod: baseline.day + " " + baseline.captured.slice(11, 16),
          numerator: moneyNow.spend,
          denominator: moneyPrev.spend,
          rate: moneyNow.spend / moneyPrev.spend,
          baselineRate: 1,
          baselineProof: moneyPrev.proof,
          suggestion: "消耗相对上期变化达到 50%。只报警，不改预算、不改计划。",
          nextCheck: "核两期消耗原件与账户归属，排除补数或口径切换。",
        }, shared));
      }
    }
  }
  return out;
}

function timelinePoints(records: LaneRecord[], money: DiagMoney[]) {
  const stamps = [...new Set([...records.map(r => r.captured), ...money.map(m => m.captured)])].sort();
  return stamps;
}

export function diagnoseLiveAds(records: OpsRecord[], options: { now?: number; store?: string; money?: DiagMoney[]; metrics?: DiagDailyMetric[]; dailySeries?: ReturnType<typeof buildOpsDailySeries> } = {}): DiagReport {
  const now = options.now ?? Date.now();
  const today = businessDay(now);
  const money = (options.money ?? []).filter(m => m.verified !== false);
  const shared = sharedAdAccountKeys(records);
  const series = options.dailySeries ?? buildOpsDailySeries(records, today);
  const goods = records.filter((r): r is Extract<OpsRecord, { kind: "商品" }> => r.kind === "商品");
  const laneRows = records.filter((r): r is LaneRecord => (r.kind === "投放" || r.kind === "直播") && (!options.store || r.store === options.store));
  const excluded = currentRecords(laneRows).flatMap(r => {
    const reason = exclusionReason(r, shared);
    return reason ? [{ store: r.store, platform: r.platform, account: r.kind === "投放" ? r.account : "", id: r.id, reason, proof: r.proof }] : [];
  });

  const openMap = new Map<string, DiagFinding>();
  const recovered: DiagFinding[] = [];
  const history: DiagFinding[] = [];
  for (const stamp of timelinePoints(laneRows, money)) {
    const current = snapshotFindings(laneRows, money, stamp, shared, series.ads, series.live, goods).filter(f => f.kind !== "归因排除");
    const currentKeys = new Set(current.map(f => f.key));
    for (const [key, prev] of [...openMap.entries()]) {
      if (!currentKeys.has(key)) {
        const done = { ...prev, recovered: true, suppressed: false };
        recovered.push(done);
        history.push(done);
        openMap.delete(key);
      }
    }
    for (const item of current) {
      const existing = openMap.get(item.key);
      if (existing) {
        const suppressed = { ...item, suppressed: true };
        history.push(suppressed);
        openMap.set(item.key, { ...item, suppressed: true });
      } else {
        history.push(item);
        openMap.set(item.key, item);
      }
    }
  }

  const open = [...openMap.values()].map(f => ({ ...f, suppressed: false }));
  const moneyNow = latestMoney(money);
  const roiRows = currentRecords(laneRows).flatMap(r => {
    const lane = diagLane(r);
    if (!lane || exclusionReason(r, shared)) return [];
    const m = moneyNow.get(JSON.stringify([r.store, r.platform, r.kind === "投放" ? r.account : "", r.id, r.day]));
    const spend = m ? m.spend : null;
    const gmv = m ? m.gmv : null;
    const redeemAmount = m ? m.redeemAmount : null;
    return [{ lane, store: r.store, platform: r.platform, account: r.kind === "投放" ? r.account : "", id: r.id, day: r.day, spend, gmv, redeemAmount, roiGmv: moneyRoi(gmv, spend), roiRedeem: moneyRoi(redeemAmount, spend), netProfit: netProfitOrNull(gmv, spend, null), proof: m?.proof || r.proof }];
  });
  const roiNotes = [
    "成交额 ROI = 成交额 / 消耗；核销额 ROI = 核销额 / 消耗。二者分列。",
    "订单次数、核销次数不得代入金额。",
    "消耗缺失或为 0、金额缺失时 ROI 留空。",
    "缺成本不报净利。",
    "PARTYKING 共用汇总、共账号跨店与归属待核账号不参与分店 ROI。",
    "诊断只读，不提供调预算动作。",
  ];
  const layers = currentRecords(laneRows).flatMap(r => {
    const lane = diagLane(r);
    if (!lane) return [];
    const cells = r.kind === "投放" ? adLayers(r) : liveLayers(r, goods);
    return [{
      lane, store: r.store, platform: r.platform, account: r.kind === "投放" ? r.account : "", id: r.id, day: r.day,
      traffic: trafficKind(r, records), layers: cells, missing: missingLayerNames(cells), complete: missingLayerNames(cells).length === 0,
    }];
  });
  return {
    asOf: new Date(now).toISOString(), today, thresholds: DIAG_THRESHOLDS, findings: history, open, recovered, excluded, roiRows, roiNotes,
    layers, dailyNote: dailyReportNote(options.metrics ?? []), influencerNote: influencerNote(), sharedAccounts: [...shared].sort(),
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]!));
const show = (v: number | null) => v === null ? "—" : String(v);
const showRate = (v: number | null) => v === null ? "—" : (v * 100).toFixed(1) + "%";

export function renderLiveAdsDiagnosis(records: OpsRecord[], store = "", now = Date.now(), money: DiagMoney[] = [], extras: { metrics?: DiagDailyMetric[]; dailySeries?: ReturnType<typeof buildOpsDailySeries> } = {}) {
  const report = diagnoseLiveAds(records, { now, store, money, metrics: extras.metrics, dailySeries: extras.dailySeries });
  const lanes = DIAG_LANES.map(lane => {
    const rows = report.open.filter(f => f.lane === lane);
    return `<details ${rows.length ? "open" : ""}><summary>${esc(lane)} · 未恢复 ${rows.length} 条</summary>
      ${rows.map(f => `<article>
        <b>${esc([f.kind, f.store, f.platform, f.account, f.id].filter(Boolean).join(" · "))}</b>
        <p>期间 ${esc(f.period)}${f.baselinePeriod ? " 对照 " + esc(f.baselinePeriod) : ""} · 口径 ${esc(f.口径)}</p>
        <p>分子 ${show(f.numerator)} / 分母 ${show(f.denominator)} · 比率 ${showRate(f.rate)} · 上期分子 ${show(f.baselineNumerator)} / 分母 ${show(f.baselineDenominator)} · 上期比率 ${showRate(f.baselineRate)}</p>
        <p>消耗 ${show(f.spend)} · 余额 ${show(f.balance)} · 成交额 ${show(f.gmv)} · 核销额 ${show(f.redeemAmount)} · 成交额ROI ${showRate(f.roiGmv)} · 核销额ROI ${showRate(f.roiRedeem)} · 净利 —</p>
        <p>${esc(f.suggestion)}</p>
        <p>证据 ${esc(f.evidence)} · 可能原因 ${esc(f.possibleCause)}</p>
        <p>反例 ${esc(f.counterexample)} · 下一步试验 ${esc(f.nextExperiment)}</p>
        <small>原件 ${esc(f.proof)} · 取数 ${esc(f.captured)}${f.baselineProof ? " · 对照原件 " + esc(f.baselineProof) : ""} · 下一步 ${esc(f.nextCheck)} · 复看 ${esc(f.reviewWhen)} · 止损 ${esc(f.stopLoss)}</small>
      </article>`).join("") || "<p>本通道暂无未恢复异常。</p>"}
    </details>`;
  }).join("");
  const series = extras.dailySeries ?? buildOpsDailySeries(records, report.today);
  return `<section class="pr-card" data-g04-diagnosis="readonly">
    <h3>直播与投放异常诊断</h3>
    <p>只读复核 · 分列经营宝推广通、本地推、直播逐场 · 等长同一时段比较 · 不连接平台、不调整预算。</p>
    <p>${esc(report.thresholds.explain)}</p>
    <p>${esc(report.dailyNote)}</p>
    <p>${esc(report.influencerNote)}</p>
    <p>日度序列已接入 · 投放账号 ${series.ads.length} · 直播店渠 ${series.live.length} · 共账号 ${report.sharedAccounts.length ? esc(report.sharedAccounts.join("、")) : "无"}。共账号只按账号合计，不分摊到分店。</p>
    <details><summary>逐层事实 ${report.layers.length} 条</summary>
      ${report.layers.map(row => `<p>${esc([row.lane, row.store, row.account, row.id, row.day, row.traffic].filter(Boolean).join(" · "))} · ${row.layers.map(cell => esc(cell.name) + " " + show(cell.value)).join(" · ")}${row.missing.length ? " · 缺 " + esc(row.missing.join("、")) : ""}</p>`).join("") || "<p>暂无层级行。</p>"}
    </details>
    ${lanes}
    <details><summary>归因排除 ${report.excluded.length} 条</summary>
      ${report.excluded.map(x => `<p>${esc([x.store, x.platform, x.account, x.id, x.reason, x.proof].filter(Boolean).join(" · "))}</p>`).join("") || "<p>无排除项。</p>"}
    </details>
    <details><summary>已恢复 ${report.recovered.length} 条 · 恢复后再出现才重新报警</summary>
      ${report.recovered.map(f => `<p>${esc([f.kind, f.store, f.id, f.period].join(" · "))}</p>`).join("") || "<p>尚无恢复记录。</p>"}
    </details>
    <details open><summary>ROI 与金额口径</summary>
      ${report.roiNotes.map(n => `<p>${esc(n)}</p>`).join("")}
      ${report.roiRows.map(r => `<p>${esc([r.lane, r.store, r.account, r.id, r.day].filter(Boolean).join(" · "))} · 消耗 ${show(r.spend)} · 成交额 ${show(r.gmv)} · 核销额 ${show(r.redeemAmount)} · 成交额ROI ${showRate(r.roiGmv)} · 核销额ROI ${showRate(r.roiRedeem)} · 净利 — · 原件 ${esc(r.proof)}</p>`).join("") || "<p>暂无已核分店 ROI 行。</p>"}
    </details>
  </section>`;
}

function moneyAmount(value: string) {
  if (!value) return null;
  if (!/^(0|[1-9]\d{0,11})$/.test(value)) throw Error("金额仅限非负整数，缺失留空");
  return Number(value);
}
function moneyDate(day: string, max?: string) {
  if (!/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day || (max && day > max)) throw Error("日期无效");
  return day;
}
export function parseLiveAdsMoney(text: string, extra: string[] = [], now = Date.now()): DiagMoney[] {
  if (text.length > 64000) throw Error("请拆分金额回执");
  const lines = text.trim().split(/\r?\n/);
  if (lines.shift() !== LIVE_ADS_MONEY_HEADER || !lines.length || lines.length > 300) throw Error("缺少正确的已核金额首行或超过 300 行");
  const allowed = [...stores, ...extra];
  return lines.map((line, index) => {
    try {
      const cells = line.split(",").map(v => v.trim());
      if (cells.length !== 12) throw Error("列数错误");
      const [store, platform, account, id, day, captured, proof, spend, balance, gmv, redeemAmount, verified] = cells;
      if (!allowed.includes(store) || !["抖音来客", "美团经营宝"].includes(platform) || (store === "PARTYKING" && platform === "美团经营宝")) throw Error("门店或平台不适用");
      if (!/^20\d\d-\d\d-\d\dT[0-2]\d:[0-5]\d:[0-5]\d\+08:00$/.test(captured) || !Number.isFinite(Date.parse(captured)) || Date.parse(captured) > now || businessDay(Date.parse(captured)) !== captured.slice(0, 10)) throw Error("取数时间无效");
      if (verified !== "金额已核" && verified !== "待核") throw Error("核验状态不在允许范围");
      return {
        store, platform, account: account ? label(account) : "", id: label(id), day: moneyDate(day, captured.slice(0, 10)), captured,
        proof: label(proof), spend: moneyAmount(spend), balance: moneyAmount(balance), gmv: moneyAmount(gmv), redeemAmount: moneyAmount(redeemAmount),
        verified: verified === "金额已核",
      };
    } catch (e) {
      throw Error("第 " + (index + 2) + " 行 · " + (e instanceof Error ? e.message : "字段无效"));
    }
  });
}
export function moneyIdentity(m: DiagMoney) {
  return JSON.stringify([m.store, m.platform, m.account ?? "", m.id, m.day, m.captured]);
}
function moneyComparable(m: DiagMoney, includeVerified: boolean) {
  // 固定字段顺序：同一份手工构造对象即使键顺序不同，也不得被误判成冲突。
  // proof 不参与数值冲突比较（与原 G04 口径一致），但原始行仍全部留账。
  const base = [m.store, m.platform, m.account ?? "", m.id, m.day, m.captured, m.spend ?? null, m.balance ?? null, m.gmv ?? null, m.redeemAmount ?? null];
  return JSON.stringify(includeVerified ? [...base, m.verified] : base);
}
function latestMoneyByEntity(rows: DiagMoney[]) {
  const map = new Map<string, { row: DiagMoney; index: number }>();
  rows.forEach((row, index) => {
    const key = moneyKey(row);
    const old = map.get(key);
    if (!old || old.row.captured < row.captured || (old.row.captured === row.captured && old.index < index)) map.set(key, { row, index });
  });
  return [...map.values()].sort((a, b) => a.index - b.index).map(item => item.row);
}
export function moneyDelta(existing: DiagMoney[], incoming: DiagMoney[]) {
  const seen = new Map<string, { core: string; upgradeCore: string; verified: boolean }>();
  const scan = (row: DiagMoney): "new" | "duplicate" | "upgrade" => {
    const key = moneyIdentity(row);
    const current = { core: moneyComparable(row, true), upgradeCore: moneyComparable(row, false), verified: row.verified };
    const prior = seen.get(key);
    if (!prior) {
      seen.set(key, current);
      return "new";
    }
    if (prior.core === current.core) return "duplicate";
    // 核验状态只能随同一笔金额事实前进：待核 → 已核。
    // 金额、账号、日期或取数时间变化仍是冲突；已核不得回退。
    if (prior.upgradeCore === current.upgradeCore && prior.verified === false && current.verified === true) {
      seen.set(key, current);
      return "upgrade";
    }
    throw Error("同次金额取数冲突，请核对原记录");
  };
  for (const row of existing) scan(row);
  const emitted = new Map<string, number>();
  const out: DiagMoney[] = [];
  for (const row of incoming) {
    const outcome = scan(row);
    const key = moneyIdentity(row);
    if (outcome === "new" && !emitted.has(key)) {
      emitted.set(key, out.length);
      out.push(row);
    } else if (outcome === "upgrade") {
      const prior = emitted.get(key);
      if (prior === undefined) {
        emitted.set(key, out.length);
        out.push(row);
      } else {
        // 同批先粘到待核、后粘到已核更正时，预览必须代表最终事实。
        out[prior] = row;
      }
    }
  }
  return out;
}
export function bindVerifiedMoney(records: OpsRecord[], money: DiagMoney[]): MoneyBind {
  const latest = currentRecords(records.filter(r => r.kind === "投放" || r.kind === "直播"));
  const shared = sharedAdAccountKeys(records);
  const accepted: DiagMoney[] = [];
  const rejected: MoneyBind["rejected"] = [];
  // 先按业务实体折叠金额历史：待核一旦被同事实已核更正取代，旧待核行不再永久误报；
  // 同刻后入账的核验更正优先，金额冲突仍由 moneyDelta 在入账前 fail-closed。
  for (const row of latestMoneyByEntity(money)) {
    const account = row.account ?? "";
    const reject = (reason: string) => rejected.push({ store: row.store, platform: row.platform, account, id: row.id, reason, proof: row.proof });
    if (!row.verified) { reject("金额待核，不参与消耗、余额或 ROI"); continue; }
    if (row.store === PARTY_SHARED) { reject("PARTYKING 共用汇总金额不参与分店归因"); continue; }
    if (account && shared.has(row.platform + "|" + account)) { reject("共账号跨店，金额不参与分店归因，避免重复计费"); continue; }
    const candidates = latest.filter(r => r.store === row.store && r.platform === row.platform && r.id === row.id && r.day === row.day);
    // 投放编号不是全局唯一：同编号异账号必须先按账号匹配，不能只取第一条再误报账号不符。
    const match = candidates.find(r => r.kind === "投放"
      ? r.account === account
      : (!account || account === r.id));
    if (!match) {
      if (!candidates.length) reject("无对应已核直播或投放回执");
      else reject("账号不符");
      continue;
    }
    if (match.kind === "投放" && !match.verified) { reject("账号归属待核，金额不参与分店归因"); continue; }
    accepted.push({ ...row, account: match.kind === "投放" ? match.account : account });
  }
  return { accepted, rejected };
}

export function partySharedStore() {
  return PARTY_SHARED;
}
export function partyBranchStores() {
  return [...PARTY_BRANCHES];
}
