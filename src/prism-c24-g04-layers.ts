// C24-G04 层级与口径：只消费已有回执字段，缺层留空，缺分母不算比率，缺成本不报净利。
import type { OpsRecord } from "./prism-business-records";

export const AD_LAYER_LABELS = ["曝光", "点击", "访问", "订单", "核销"] as const;
export const LIVE_LAYER_LABELS = ["场次时长", "进房", "停留", "点品", "支付", "退款", "核销"] as const;

export type LayerCell = { name: string; value: number | null; missing: boolean; source: string };
export type TrafficKind = "付费" | "自然待核" | "自然/付费未拆" | "待核";
export type AdvicePack = {
  evidence: string;
  possibleCause: string;
  counterexample: string;
  nextExperiment: string;
  reviewWhen: string;
  stopLoss: string;
};

type Ad = Extract<OpsRecord, { kind: "投放" }>;
type Live = Extract<OpsRecord, { kind: "直播" }>;
type Goods = Extract<OpsRecord, { kind: "商品" }>;

export function ratioOrNull(num: number | null, den: number | null) {
  if (num === null || den === null || den === 0) return null;
  return num / den;
}

export function netProfitOrNull(_income: number | null, _spend: number | null, cost: number | null) {
  if (cost === null) return null;
  return null;
}

export function adLayers(row: Ad): LayerCell[] {
  return AD_LAYER_LABELS.map((name, index) => {
    const value = typeof row.numbers[index] === "number" ? row.numbers[index] : null;
    return { name, value, missing: value === null, source: "投放回执" };
  });
}

export function liveLayers(row: Live, goods: Goods[] = []): LayerCell[] {
  const enter = typeof row.numbers[1] === "number" ? row.numbers[1] : null;
  const stay = typeof row.numbers[2] === "number" ? row.numbers[2] : null;
  const click = typeof row.numbers[3] === "number" ? row.numbers[3] : null;
  const sameDayGoods = goods.filter(item => item.store === row.store && item.platform === row.platform && item.day === row.day);
  const redeemSeen = sameDayGoods.map(item => item.numbers[5]).filter((value): value is number => typeof value === "number");
  const redeem = redeemSeen.length === 1 ? redeemSeen[0] : redeemSeen.length > 1 ? null : null;
  return [
    { name: "场次时长", value: null, missing: true, source: "直播回执无时长列" },
    { name: "进房", value: enter, missing: enter === null, source: "直播回执" },
    { name: "停留", value: stay, missing: stay === null, source: "直播回执" },
    { name: "点品", value: click, missing: click === null, source: "直播回执" },
    { name: "支付", value: null, missing: true, source: "现有回执无支付列" },
    { name: "退款", value: null, missing: true, source: "现有回执无退款列" },
    { name: "核销", value: redeem, missing: redeem === null, source: redeem === null ? "直播回执无核销列，商品核销未唯一对齐" : "同店同日唯一商品核销" },
  ];
}

export function missingLayerNames(cells: LayerCell[]) {
  return cells.filter(cell => cell.missing).map(cell => cell.name);
}

export function adFunnelReady(row: Ad) {
  return [1, 2, 3, 4].every(index => typeof row.numbers[index] === "number");
}

export function liveFunnelReady(_row: Live) {
  // 场次时长、支付、退款、核销在现有直播回执中固定缺失，不得据此给出确定漏斗结论。
  return false;
}

export function liveObservedLayersReady(row: Live) {
  return [1, 2, 3, 4].every(index => typeof row.numbers[index] === "number");
}

export function sharedAdAccountKeys(records: readonly OpsRecord[]) {
  const storesByAccount = new Map<string, Set<string>>();
  for (const row of records) {
    if (row.kind !== "投放") continue;
    const key = row.platform + "|" + row.account;
    const stores = storesByAccount.get(key) ?? new Set<string>();
    stores.add(row.store);
    storesByAccount.set(key, stores);
  }
  return new Set([...storesByAccount.entries()].filter(([, stores]) => stores.size > 1).map(([key]) => key));
}

export function trafficKind(row: OpsRecord, records: readonly OpsRecord[]): TrafficKind {
  if (row.kind === "投放") return "付费";
  if (row.kind !== "直播") return "待核";
  const paidSameDay = records.some(item => item.kind === "投放" && item.store === row.store && item.day === row.day && item.verified);
  return paidSameDay ? "自然/付费未拆" : "自然待核";
}

export function influencerNote() {
  return "达人证据缺失：现有投放/直播/日报回执无达人编号或达人场次，不归因到达人，不算达人比率。";
}

export function adviceFor(kind: string, evidence: string): AdvicePack {
  const stopLoss = "证据冲突、层级缺数或分母缺失时停止解读；不开启投放，不改预算。";
  if (kind === "共账号跨店" || kind === "归因排除") {
    return {
      evidence,
      possibleCause: "同一平台账号出现在多家门店，或 PARTYKING 共用汇总/归属待核。",
      counterexample: "若后续回执证明该账号只属于一家已核门店，才可恢复分店归因。",
      nextExperiment: "按账号合计回看原件，禁止把同一消耗或同一计划复制到分店。",
      reviewWhen: "账号归属与门店清单更新后复看。",
      stopLoss,
    };
  }
  if (kind === "层级缺数" || kind === "计数缺数" || kind === "回执冲突") {
    return {
      evidence,
      possibleCause: "回执缺列、同刻异值或日度序列冲突，中间层无法对齐。",
      counterexample: "缺层补齐且冲突解除后，若漏斗仍稳定，则本条缺数结论撤销。",
      nextExperiment: "只补同一业务日、同一时段原件，不改投放计划。",
      reviewWhen: "补件入账后的下一次只读诊断。",
      stopLoss,
    };
  }
  if (kind.includes("漏斗") || kind.includes("中断")) {
    return {
      evidence,
      possibleCause: "点击后访问、下单或核销回传变慢，或素材与承接页不一致。",
      counterexample: "若两期取数钟点差超过 2 小时，或任一层缺失，则下降结论不成立。",
      nextExperiment: "对照两期凭证的点击分母与核销/订单分子，保持计划与预算不动。",
      reviewWhen: "下一等长同时段回执到达后复看。",
      stopLoss,
    };
  }
  if (kind === "消耗突变") {
    return {
      evidence,
      possibleCause: "补数、口径切换或真实消耗变化，三者尚未分开。",
      counterexample: "若消耗原件未核或上期消耗为 0，则突变结论不成立。",
      nextExperiment: "核两期已核消耗原件与账号归属，不改预算。",
      reviewWhen: "消耗原件复核完成后复看。",
      stopLoss,
    };
  }
  return {
    evidence,
    possibleCause: "现有回执只能证明缺数、状态或口径缺口，不能证明投放效果。",
    counterexample: "若把次数当成金额、把空值当成 0，或把共账号摊到分店，则结论不成立。",
    nextExperiment: "按原件补齐缺项后再跑只读诊断。",
    reviewWhen: "缺项或待核状态更新后复看。",
    stopLoss,
  };
}

export function dailyReportNote(metrics: { store: string; platform: string; day: string; views: number | null; saves: number | null; comments: number | null; coverage?: string }[]) {
  if (!metrics.length) return "实收日报缺数：诊断面板未收到门店日曝光/收藏/评论，不把日报空值当 0，也不拿日报替代投放或直播漏斗。";
  const incomplete = metrics.filter(row => row.coverage && row.coverage !== "完整").length;
  const missingViews = metrics.filter(row => row.views === null).length;
  return `实收日报 ${metrics.length} 行 · 不完整 ${incomplete} · 曝光缺数 ${missingViews}。日报只作到数旁证，不替代场次层级，缺分母不算收藏率。`;
}
