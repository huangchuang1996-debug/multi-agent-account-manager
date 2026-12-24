// R76-1222-F07：投放/直播近四个月日度事实序列。
// 只消费本机脱敏回执台账；缺失保持空值，不填 0；不做投放建议、不自动调整、消费或发布。
// 账号口径：同一平台+账号别名是天然分母。PARTYKING 共享账号跨两店出现时只按账号合计展示，
// 不分摊、不复制到单店；同计划同日重复回执去重，不同计划同日才汇总非财务数值。

import { adWindow, adWindowState, type Ad, type AdWindowState } from "./prism-business-records";
import type { OpsRecord } from "./prism-business-records";

export const AD_METRIC_LABELS = ["曝光", "点击", "访问", "订单", "核销"] as const;
export const LIVE_METRIC_LABELS = ["预热曝光", "进房人数", "平均停留秒", "商品点击次数", "订单", "切片"] as const;

export type AdProduct = "本地推" | "推广通" | "投放产品待核";
export function adProductForPlatform(platform: string): AdProduct {
  if (platform === "抖音来客") return "本地推";
  if (platform === "美团经营宝") return "推广通";
  return "投放产品待核";
}

const dayMs = 86400000;
export function inclusiveDays(since: string, today: string): string[] {
  const start = Date.parse(since);
  const end = Date.parse(today);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return [];
  const out: string[] = [];
  for (let ms = start; ms <= end; ms += dayMs) out.push(new Date(ms).toISOString().slice(0, 10));
  return out;
}

const maxText = (values: string[]) => values.filter(Boolean).sort().at(-1) ?? "";

export type CanonicalAdRow = {
  row: Ad;
  stores: string[];
  duplicateEvidence: number;
  superseded: number;
  conflict: boolean;
};

function adPayload(row: Ad): string {
  return JSON.stringify([row.state, row.numbers, row.verified, row.lastActive]);
}

// 同账号同计划同业务日多次/多店回执归一为一份证据：同刻同内容=重复证据；同刻异内容=冲突；
// 不同刻按最新取数更正，旧值只计 superseded，不参与汇总。计划编号不是全局唯一，必须带上账号。
export function canonicalAdRows(rows: readonly Ad[]): CanonicalAdRow[] {
  const byPlanDay = new Map<string, {
    row: Ad; stores: Set<string>; duplicateEvidence: number; superseded: number; conflict: boolean;
  }>();
  for (const row of rows) {
    const key = `${row.day}|${row.account}|${row.id}`;
    const current = byPlanDay.get(key);
    if (!current) {
      byPlanDay.set(key, {row, stores: new Set([row.store]), duplicateEvidence: 0, superseded: 0, conflict: false});
      continue;
    }
    current.stores.add(row.store);
    if (row.captured === current.row.captured) {
      if (adPayload(row) === adPayload(current.row)) current.duplicateEvidence++;
      else {
        current.conflict = true;
        current.duplicateEvidence++;
      }
      continue;
    }
    if (row.captured > current.row.captured) current.row = row;
    current.superseded++;
  }
  return [...byPlanDay.values()].map((item) => ({
    row: item.row,
    stores: [...item.stores].sort((a, b) => a.localeCompare(b, "zh-Hans-CN")),
    duplicateEvidence: item.duplicateEvidence,
    superseded: item.superseded,
    conflict: item.conflict,
  }));
}

export type AdDailyPoint = {
  day: string;
  present: boolean;
  planCount: number;
  values: (number | null)[];
  state: string;
  states: string[];
  verified: boolean;
  missing: boolean;
  partial: boolean;
  missingMetricIndexes: number[];
  partialMetricIndexes: number[];
  conflict: boolean;
  duplicateEvidence: number;
  superseded: number;
  captured: string;
  lastActive: string;
  stores: string[];
};

export type AdDailySeries = {
  key: string;
  platform: string;
  product: AdProduct;
  account: string;
  stores: string[];
  storeLabel: string;
  sharedAccount: boolean;
  partyShared: boolean;
  verified: boolean;
  since: string;
  today: string;
  windowState: AdWindowState;
  latestActive: string;
  active: boolean;
  points: AdDailyPoint[];
  observedDays: number;
  noReceiptDays: number;
  unvaluedDays: number;
  partialDays: number;
  conflictDays: number;
  unknownStateDays: number;
  outsideRows: number;
  futureRows: number;
  todos: string[];
  boundaries: string[];
};

function aggregateAdPoint(day: string, rows: CanonicalAdRow[]): AdDailyPoint {
  const present = rows.length > 0;
  const values = AD_METRIC_LABELS.map((_, metricIndex) => {
    const seen = rows.map(({row, conflict}) => conflict ? null : row.numbers[metricIndex]).filter((value): value is number => typeof value === "number");
    return seen.length ? seen.reduce((sum, value) => sum + value, 0) : null;
  });
  const missingMetricIndexes: number[] = [];
  const partialMetricIndexes: number[] = [];
  if (present) {
    AD_METRIC_LABELS.forEach((_, metricIndex) => {
      const missingPlans = rows.filter(({row, conflict}) => conflict || typeof row.numbers[metricIndex] !== "number").length;
      if (values[metricIndex] === null) missingMetricIndexes.push(metricIndex);
      else if (missingPlans) partialMetricIndexes.push(metricIndex);
    });
  }
  const states = [...new Set(rows.map(({row, conflict}) => conflict ? "冲突" : row.state))].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  const allEmpty = present && values.every((value) => value === null);
  return {
    day,
    present,
    planCount: new Set(rows.map(({row}) => row.id)).size,
    values,
    state: states.length === 1 ? states[0] : states.length ? "混合" : "",
    states,
    verified: present ? rows.every(({row}) => row.verified) : true,
    missing: !present || allEmpty,
    partial: present && !allEmpty && (missingMetricIndexes.length > 0 || partialMetricIndexes.length > 0),
    missingMetricIndexes,
    partialMetricIndexes,
    conflict: rows.some((row) => row.conflict),
    duplicateEvidence: rows.reduce((sum, row) => sum + row.duplicateEvidence, 0),
    superseded: rows.reduce((sum, row) => sum + row.superseded, 0),
    captured: maxText(rows.map(({row}) => row.captured)),
    lastActive: maxText(rows.map(({row}) => row.lastActive)),
    stores: [...new Set(rows.flatMap((row) => row.stores))].sort((a, b) => a.localeCompare(b, "zh-Hans-CN")),
  };
}

export function buildAdDailySeries(records: readonly OpsRecord[], today: string): AdDailySeries[] {
  const since = adWindow(today);
  const days = inclusiveDays(since, today);
  const groups = new Map<string, {platform: string; account: string; rows: Ad[]}>();
  for (const row of records) {
    if (row.kind !== "投放") continue;
    const key = `${row.platform}|${row.account}`;
    const group = groups.get(key) ?? {platform: row.platform, account: row.account, rows: []};
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.entries()].map(([key, group]) => {
    const canonical = canonicalAdRows(group.rows);
    const inside = canonical.filter(({row}) => row.day >= since && row.day <= today);
    const outsideRows = canonical.filter(({row}) => row.day < since).length;
    const futureRows = canonical.filter(({row}) => row.day > today).length;
    const byDay = new Map<string, CanonicalAdRow[]>();
    for (const row of inside) {
      const list = byDay.get(row.row.day) ?? [];
      list.push(row);
      byDay.set(row.row.day, list);
    }
    const points = days.map((day) => aggregateAdPoint(day, byDay.get(day) ?? []));
    const stores = [...new Set(group.rows.map((row) => row.store))].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
    const partyShared = stores.length > 1 && stores.every((store) => store.startsWith("PARTYKING"));
    const sharedAccount = stores.length > 1;
    const storeLabel = sharedAccount
      ? partyShared ? "PARTYKING账号合计（不分摊）" : "多门店账号合计（不分摊）"
      : stores[0] ?? "";
    const verified = canonical.every(({row}) => row.verified);
    // 窗口定位沿用最新一次回执口径：未来业务日不参与日度序列；只要存在未来业务日，
    // 即便 lastActive 缺失，窗口定位也必须按“超出截止日”而不是“窗口未定位”处理。
    const newestCaptured = maxText(canonical.map(({row}) => row.captured));
    const latestActive = maxText(canonical.filter(({row}) => row.captured === newestCaptured).map(({row}) => row.lastActive));
    const windowState = futureRows ? "future" : adWindowState(latestActive, since, today);
    const observedDays = points.filter((point) => point.present).length;
    const noReceiptDays = points.length - observedDays;
    const unvaluedDays = points.filter((point) => point.present && point.missing).length;
    const partialDays = points.filter((point) => point.partial).length;
    const conflictDays = points.filter((point) => point.conflict).length;
    const unknownStateDays = points.filter((point) => point.states.includes("未知")).length;
    const todos: string[] = [];
    if (!verified) todos.push("账号归属待核：暂停任何投放建议，先核对归属");
    if (conflictDays) todos.push("同计划同日回执冲突：人工核对原始凭证，不自动合并");
    if (unknownStateDays) todos.push("投放状态未知：只读回查，不自动调整");
    if (unvaluedDays) todos.push("有回执但五项投放数值全空：按缺失待核，不填 0");
    if (partialDays) todos.push("部分计划指标缺失：账号日度值仅为已回传下界，不补 0");
    if (windowState === "unknown") todos.push("最近实投日缺失：近四月窗口未定位");
    if (windowState === "future") todos.push("最近实投日晚于截止日：不计入窗口");
    if (futureRows) todos.push("存在未来业务日回执：单列待核，不计入日度序列");
    const boundaries: string[] = [];
    if (partyShared) boundaries.push("同一账号跨 PARTYKING 两店出现：只按账号合计展示，不分摊、不复制到单店");
    else if (sharedAccount) boundaries.push("同一账号跨门店出现：只按账号合计展示，不分摊、不复制到单店");
    if (canonical.some((row) => row.duplicateEvidence)) boundaries.push("同计划同日同刻重复回执已按同一证据去重");
    boundaries.push("账号日度值只在不同计划之间求和；单计划缺失保持空值，不按 0 补齐");
    return {
      key,
      platform: group.platform,
      product: adProductForPlatform(group.platform),
      account: group.account,
      stores,
      storeLabel,
      sharedAccount,
      partyShared,
      verified,
      since,
      today,
      windowState,
      latestActive,
      active: inside.some(({row}) => row.state === "在投"),
      points,
      observedDays,
      noReceiptDays,
      unvaluedDays,
      partialDays,
      conflictDays,
      unknownStateDays,
      outsideRows,
      futureRows,
      todos,
      boundaries,
    };
  }).sort((a, b) => a.platform.localeCompare(b.platform, "zh-Hans-CN") || a.account.localeCompare(b.account, "zh-Hans-CN"));
}

export type LiveSessionFact = {
  id: string;
  state: string;
  numbers: (number | null)[];
  captured: string;
  missingMetricIndexes: number[];
  conflict: boolean;
  duplicateEvidence: number;
  superseded: number;
};

export type LiveDailyPoint = {
  day: string;
  present: boolean;
  missing: boolean;
  state: string;
  sessions: LiveSessionFact[];
};

export type LiveDailySeries = {
  key: string;
  store: string;
  platform: string;
  since: string;
  today: string;
  points: LiveDailyPoint[];
  observedDays: number;
  noReceiptDays: number;
  unknownStateDays: number;
  conflictDays: number;
  metricGapDays: number;
  outsideRows: number;
  futureRows: number;
  todos: string[];
};

type LiveRecord = Extract<OpsRecord, {kind: "直播"}>;
type CanonicalLiveRow = {
  row: LiveRecord;
  conflict: boolean;
  duplicateEvidence: number;
  superseded: number;
};

function livePayload(row: LiveRecord): string {
  return JSON.stringify([row.state, row.numbers]);
}

function canonicalLiveRows(rows: readonly LiveRecord[]): CanonicalLiveRow[] {
  const bySessionDay = new Map<string, {row: LiveRecord; conflict: boolean; duplicateEvidence: number; superseded: number}>();
  for (const row of rows) {
    const key = `${row.day}|${row.id}`;
    const current = bySessionDay.get(key);
    if (!current) {
      bySessionDay.set(key, {row, conflict: false, duplicateEvidence: 0, superseded: 0});
      continue;
    }
    if (row.captured === current.row.captured) {
      if (livePayload(row) === livePayload(current.row)) current.duplicateEvidence++;
      else {
        current.conflict = true;
        current.duplicateEvidence++;
      }
      continue;
    }
    if (row.captured > current.row.captured) current.row = row;
    current.superseded++;
  }
  return [...bySessionDay.values()];
}

function livePoint(day: string, rows: CanonicalLiveRow[]): LiveDailyPoint {
  const sessions = rows.map(({row, conflict, duplicateEvidence, superseded}) => {
    // 同场次同刻异值是不可靠证据：不得按先入队一行冒充事实，数值全部保持缺失并进入冲突待办。
    const numbers = conflict ? LIVE_METRIC_LABELS.map(() => null) : [...row.numbers];
    return {
      id: row.id,
      state: conflict ? "冲突" : row.state,
      numbers,
      captured: row.captured,
      missingMetricIndexes: LIVE_METRIC_LABELS.map((_, index) => index).filter((index) => typeof numbers[index] !== "number"),
      conflict,
      duplicateEvidence,
      superseded,
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
  const states = new Set(sessions.map((session) => session.state));
  const state = sessions.some((session) => session.state === "开播") ? "开播"
    : states.has("未知") ? "未知"
    : sessions.length ? "未开播" : "";
  return {day, present: sessions.length > 0, missing: sessions.length === 0, state, sessions};
}

export function buildLiveDailySeries(records: readonly OpsRecord[], today: string): LiveDailySeries[] {
  const since = adWindow(today);
  const days = inclusiveDays(since, today);
  const groups = new Map<string, {store: string; platform: string; rows: LiveRecord[]}>();
  for (const row of records) {
    if (row.kind !== "直播") continue;
    const key = `${row.store}|${row.platform}`;
    const group = groups.get(key) ?? {store: row.store, platform: row.platform, rows: []};
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.entries()].map(([key, group]) => {
    const allCanonical = canonicalLiveRows(group.rows);
    const outsideRows = allCanonical.filter(({row}) => row.day < since).length;
    const futureRows = allCanonical.filter(({row}) => row.day > today).length;
    const canonical = allCanonical.filter(({row}) => row.day >= since && row.day <= today);
    const byDay = new Map<string, CanonicalLiveRow[]>();
    for (const row of canonical) {
      const list = byDay.get(row.row.day) ?? [];
      list.push(row);
      byDay.set(row.row.day, list);
    }
    const points = days.map((day) => livePoint(day, byDay.get(day) ?? []));
    const observedDays = points.filter((point) => point.present).length;
    const unknownStateDays = points.filter((point) => point.sessions.some((session) => session.state === "未知")).length;
    const conflictDays = points.filter((point) => point.sessions.some((session) => session.conflict)).length;
    const metricGapDays = points.filter((point) => point.sessions.some((session) => session.missingMetricIndexes.length)).length;
    const todos: string[] = [];
    if (conflictDays) todos.push("直播同场次同日回执冲突：人工核对原始凭证");
    if (unknownStateDays) todos.push("直播状态未知：只读回查，不把未知当未开播");
    if (metricGapDays) todos.push("直播指标缺失：保持空值，不填 0，不推算平均停留");
    if (futureRows) todos.push("存在未来业务日直播回执：单列待核，不计入日度序列");
    return {
      key,
      store: group.store,
      platform: group.platform,
      since,
      today,
      points,
      observedDays,
      noReceiptDays: points.length - observedDays,
      unknownStateDays,
      conflictDays,
      metricGapDays,
      outsideRows,
      futureRows,
      todos,
    };
  }).sort((a, b) => a.store.localeCompare(b.store, "zh-Hans-CN") || a.platform.localeCompare(b.platform, "zh-Hans-CN"));
}

export function buildOpsDailySeries(records: readonly OpsRecord[], today: string) {
  const since = adWindow(today);
  return {
    since,
    today,
    days: inclusiveDays(since, today),
    ads: buildAdDailySeries(records, today),
    live: buildLiveDailySeries(records, today),
  };
}
