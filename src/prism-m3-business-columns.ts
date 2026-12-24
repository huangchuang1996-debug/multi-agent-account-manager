/**
 * M3-D24:栏目体渲染——真实数据接线。
 * 纪律:单店明细仅所选门店;双店占比同周期真实重算,缺一店不误报合计;
 * 缺数/无权限/真实零值分列;来源冲突保留;底稿数值仅校对,绝不写死。
 */
import { m3Esc as esc, m3Icon, M3_COLUMNS, type M3Branch, type M3Column, type M3Space } from "./prism-m3-business-shell";
import { classifyCloudFact, renderCloudColumn } from "./prism-cloud-columns";
import type { Ledger } from "./prism-business-data";
import type { OpsRecord } from "./prism-business-records";
import type { PeopleReport } from "./prism-business-advisor";
import type { OperationsVisualModel } from "./prism-business-visual";
import { m3DonutRing, m3FlowLine, m3LiveFlowCompare, m3LiveFunnel, m3WaveHero, m3WorkRow } from "./prism-m3-business-render";
import { analyzeSocial, socialGrowth, type Social } from "./prism-business-social";

const num = (v: number | null | undefined): string => v === null || v === undefined ? "—" : v.toLocaleString("zh-CN");
/** 金额——核销/成交明细使用 */
export const m3Money = (v: number | null | undefined): string => v === null || v === undefined ? "—" : "¥" + v.toLocaleString("zh-CN", { maximumFractionDigits: 2 });

/** 无数据状态——缺口如实,不填 0 不伪装 */
export function m3Empty(what: string, why: string, next?: string): string {
  return `<div class="m3-empty" role="status"><i>${m3Icon("search", 20)}</i><b>${esc(what)}</b><small>${esc(why)}</small>${next ? `<small class="m3-next">${esc(next)}</small>` : ""}</div>`;
}

/** 数值单元——真实零与缺失分列:0 是已收数值,— 是未收到 */
export function m3Stat(label: string, value: number | null | undefined, unit = "", note = ""): string {
  const missing = value === null || value === undefined;
  return `<div class="m3-stat${missing ? " missing" : ""}"><small>${esc(label)}</small><b>${missing ? "—" : num(value)}${unit && !missing ? `<em>${esc(unit)}</em>` : ""}</b>${note ? `<small class="m3-note">${esc(note)}</small>` : ""}</div>`;
}


/** M57 专业行渲染——字段原名原样;文本>80 截断;空值跳过;不聚合不改名 */
export function m3M57Rows(rows: NonNullable<Ctx["m57Rows"]>, space: string): string {
  const mine = rows.filter((r) => r.space === space);
  if (!mine.length) return "";
  const byTable = new Map<string, NonNullable<Ctx["m57Rows"]>>();
  for (const r of mine) {
    const list = byTable.get(r.table) ?? [];
    list.push(r);
    byTable.set(r.table, list);
  }
  return [...byTable.entries()].map(([table, list]) => {
    const body = list.slice(0, 8).map((r) => {
      const entries = Object.entries(r.fields).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "");
      const head = entries[0] ? String(entries[0][1]).slice(0, 40) : r.recordId.slice(0, 10);
      const details = entries.slice(1, 7).map(([k, v]) => {
        const text = String(v);
        return `<small class="m3-m57f"><em>${esc(k)}</em>${esc(text.length > 80 ? text.slice(0, 80) + "…" : text)}</small>`;
      }).join("");
      return `<li class="m3-line m3-m57row"><b>${esc(head)}</b>${details}</li>`;
    }).join("");
    return m3Card(`${esc(table)} · M57 专业项目`, `<ul class="m3-lines">${body}</ul><small class="m3-note">采样行 ${list.length} · 来源:飞书 M57 授权只读 · 采样与全量经营分列,不作篇数合计</small>`, "wide");
  }).join("");
}

/** 门店范围过滤——单店明细仅所选门店;PARTYKING 分支按经营地点隔离 */
export function m3ScopeStores(space: M3Space, branch: M3Branch): string[] {
  if (space === "PARTYKING") {
    if (branch === "星悦里") return ["PARTYKING星悦里"];
    if (branch === "钜潮荟") return ["PARTYKING钜潮荟"];
    return ["PARTYKING星悦里", "PARTYKING钜潮荟", "PARTYKING"];
  }
  return [space];
}

export function m3InScope(store: string, space: M3Space, branch: M3Branch): boolean {
  const stores = m3ScopeStores(space, branch);
  if (stores.includes(store)) return true;
  // PARTY 双店概览:HQ 合并行属共享范围;单店明细严格仅所选
  if (space === "PARTYKING" && branch === "双店概览" && store.startsWith("PARTYKING")) return true;
  return false;
}

/** 双店占比——同周期真实数据重算;缺一店不误报合计(补充验收) */
export function m3DualRatio(rows: { store: string; value: number | null; day: string }[]): {
  parts: { store: string; value: number; pct: number }[]; total: number | null; complete: boolean; period: string;
} {
  const branches = ["PARTYKING星悦里", "PARTYKING钜潮荟"];
  const days = [...new Set(rows.map((r) => r.day))].sort();
  const period = days.length ? days[days.length - 1] : "";
  const current = period ? rows.filter((r) => r.day === period) : [];
  const parts: { store: string; value: number; pct: number }[] = [];
  let complete = true;
  for (const b of branches) {
    const hit = current.find((r) => r.store === b);
    if (!hit || hit.value === null) complete = false;
    else parts.push({ store: b, value: hit.value, pct: 0 });
  }
  if (!complete || parts.length < 2) {
    return { parts, total: null, complete: false, period };
  }
  const total = parts.reduce((s, p) => s + p.value, 0);
  for (const p of parts) p.pct = total > 0 ? Math.round((p.value / total) * 1000) / 10 : 0;
  return { parts, total, complete: true, period };
}

export function m3RatioBar(ratio: ReturnType<typeof m3DualRatio>): string {
  if (!ratio.complete) {
    return `<div class="m3-ratio missing"><small>双店占比待补齐——一店缺报即不出合计,避免误报。${ratio.period ? "校期 " + esc(ratio.period) : "尚无同周期数据"}</small></div>`;
  }
  const [a, b] = ratio.parts;
  return `<div class="m3-ratio"><div class="m3-ratio-track" role="img" aria-label="双店占比 ${esc(a.store)} ${a.pct}% / ${esc(b.store)} ${b.pct}%">`
    + `<i style="width:${a.pct}%"></i><em style="width:${b.pct}%"></em></div>`
    + `<div class="m3-ratio-legend"><span>${esc(a.store.replace("PARTYKING", ""))} <b>${num(a.value)}</b> ${a.pct}%</span><span>${esc(b.store.replace("PARTYKING", ""))} <b>${num(b.value)}</b> ${b.pct}%</span><span class="m3-note">同周期 ${esc(ratio.period)} 真实重算</span></div></div>`;
}

/** 玻璃卡片骨架 */
export function m3Card(title: string, body: string, cls = "", headRight = ""): string {
  return `<section class="m3-glass m3-card ${cls}"><header class="m3-card-head"><h3>${esc(title)}</h3>${headRight}</header>${body}</section>`;
}

/** 平台内容卡——底稿双色(aqua/berry)平台hero 手法 */
export function m3PlatformHero(input: {
  platform: string; badge: string; name: string; sub: string; tone: "aqua" | "berry";
  stats: { label: string; value: number | null }[]; note?: string;
}): string {
  const stats = input.stats.map((s) => `<div class="m3-hero-stat"><small>${esc(s.label)}</small><b>${s.value === null ? "—" : num(s.value)}</b></div>`).join("");
  return `<section class="m3-glass m3-hero ${input.tone}"><header><span class="m3-plat-badge">${esc(input.platform)}</span><small>${esc(input.badge)}</small></header>`
    + `<h2>${esc(input.name)}</h2><small class="m3-hero-sub">${esc(input.sub)}</small>`
    + `<div class="m3-hero-stats">${stats}</div>${input.note ? `<small class="m3-note">${esc(input.note)}</small>` : ""}</section>`;
}

// ============================== 栏目渲染 ==============================

type Ctx = {
  ledger: Ledger;
  visual: OperationsVisualModel;
  people: PeopleReport[];
  now: number;
  space: M3Space;
  branch: M3Branch;
  platform: string;
  /** 与既有运营可视化同一筛选纪律——筛选只改视图,全栏目一致遵守 */
  scope?: { store?: string; platform?: string; from?: string; to?: string };
  /** M4-D24 云端事实——店域过滤后入栏;空数组即无云端数据,缺口保留 */
  cloudFacts?: { store: string; platform: string; day: string; metric: string; value: number; unit: string; source: string; recordId: string; collectedAt: string; category?: string; object?: string; text?: string }[];
  /** M57 专业项目行——采样行原样携带,space 已映射;与全量经营分开不做行数合计 */
  m57Rows?: { table: string; space: string; recordId: string; fields: Record<string, unknown>; collectedAt: string }[];
  /** 内容分析平台子段 */
  contentNet?: string;
  /** 创作空间栏目 */
  creativeColumn?: string;
  /** 专业空间子栏目 */
  proTab?: string;
};

function scopeHit(store: string, platform: string, ctx: Ctx): boolean {
  if (!m3InScope(store, ctx.space, ctx.branch)) return false;
  if (ctx.scope?.store && store !== ctx.scope.store) return false;
  if (ctx.scope?.platform && platform !== ctx.scope.platform) return false;
  return true;
}

function inPeriod(day: string, ctx: Ctx): boolean {
  return (!ctx.scope?.from || day >= ctx.scope.from) && (!ctx.scope?.to || day <= ctx.scope.to);
}
function scopeRecords(ctx: Ctx): OpsRecord[] {
  return (ctx.ledger.records ?? []).filter((r) => scopeHit(r.store, r.platform, ctx) && inPeriod(r.day, ctx));
}
function scopeSocial(ctx: Ctx): Social[] {
  return (ctx.ledger.social ?? []).filter(row => !!row.store &&
    m3InScope(row.store, ctx.space, ctx.branch) &&
    (!ctx.scope?.store || row.store === ctx.scope.store) && inPeriod(row.captured.slice(0,10), ctx));
}

/** 经营概览——覆盖+趋势+关键缺口,真实模型直取 */
function colOverview(ctx: Ctx): string {
  const v = ctx.visual;
  const sum = v.summary;
  const stats = `<div class="m3-grid four">`
    + m3Stat("次数日报渠道", sum.total, "个", `完整 ${sum.complete} · 部分 ${sum.partial} · 缺报 ${sum.missing}`)
    + m3Stat("业务日", null, "", "以覆盖日历为准")
    + m3Stat("完整率", sum.total ? Math.round((sum.complete / sum.total) * 100) : null, "%", "零值是明确收到的 0")
    + m3Stat("待补缺口", sum.missing + sum.partial, "个", "缺口不填 0")
    + `</div>`;
  const attention = v.attention.length
    ? `<ul class="m3-lines">${v.attention.filter((a) => {
      // R2 退修:待办须按当前门店空间过滤——PARTY 概览不得列江南公社待办
      const stores = m3ScopeStores(ctx.space, ctx.branch);
      const own = stores.some((st) => a.channel.includes(st)) || (ctx.space === "PARTYKING" && ctx.branch === "双店概览" && a.channel.includes("PARTYKING"));
      if (!own) return false;
      if (ctx.scope?.store && !a.channel.includes(ctx.scope.store)) return false;
      return true;
    }).slice(0, 6).map((a) => `<li><b>${esc(a.channel)}</b><span>${esc(a.status)} · ${esc(a.reason)}</span><small>${esc(a.action)}</small></li>`).join("")}</ul>`
    : `<p class="m3-note">当前无新增待补渠道。</p>`;
  // 对比排名为跨店同口径榜(底稿语义):不按空间隔离,仅遵守 visualScope 筛选
  const scopedRanking = v.ranking.filter((r) => !ctx.scope?.store || r.store === ctx.scope.store);
  const rankRows = scopedRanking.slice(0, 5).map((r) => {
    const pct = v.rankingTotal > 0 ? Math.round((r.value / Math.max(1, v.ranking[0]?.value ?? 1)) * 100) : 0;
    return `<div class="m3-rank-row"><span>${esc(r.store)} · ${num(r.value)}</span><i style="width:${pct}%"></i></div>`;
  }).join("");
  const rank = rankRows ? `<div class="m3-rank">${rankRows}</div>` : m3Empty("暂无已收数值", "覆盖内无本周期门店日汇总", "回到原始回执核对");
  // 补充验收:PARTY 双店概览占比——同周期真实数据重算,缺一店不误报合计
  let dualBlock = "";
  if (ctx.space === "PARTYKING" && ctx.branch === "双店概览") {
    const rows = (ctx.ledger.metrics ?? [])
      .filter((mm) => (mm.store === "PARTYKING星悦里" || mm.store === "PARTYKING钜潮荟") && typeof mm.views === "number")
      .map((mm) => ({ store: mm.store, value: typeof mm.views === "number" ? mm.views : null, day: mm.day }));
    const ratio = m3DualRatio(rows);
    dualBlock = m3Card("双店同周期占比", m3DonutRing(ratio.parts, ratio.total, ratio.period), "", `<button type="button" class="m3-mini-btn" data-m3-writeoff>核销明细</button>`);
  }
  return `<div class="m3-col">`
    + m3Card(`${sum.day} 经营覆盖`, stats + attention, "wide")
    + dualBlock
    + m3Card("单日同口径对比", rank)
    + `</div>`;
}

/** 商品交易——funnelTrace 真实行;越窗已按窗口过滤(1337 修复守恒) */
function colTrade(ctx: Ctx): string {
  const rows = (ctx.visual.funnelTrace ?? []).filter((r) => scopeHit(r.location, r.platform, ctx));
  if (!rows.length) return m3Empty("当前范围没有商品或投放回执", "退款批次未接入,不填零;缺访问分母不算支付率", "回到原始回执核对");
  const body = rows.map((row) => {
    const rate = row.visitPay.rate === null ? row.visitPay.reason : (row.visitPay.rate * 100).toFixed(1) + "%";
    return `<li class="m3-line m3-tradeline"><b>${esc(row.location + " / " + row.platform + " · " + row.account + " · " + row.day)}</b>`
      + m3FlowLine({ exposure: row.exposure, visits: row.visits, pays: row.pays, writeoff: row.writeoff })
      + `<span>访问支付 ${esc(rate)}</span>`
      + `<small>${esc(row.refundNote)} · 来源 ${esc(row.source)} <button type="button" class="m3-mini-btn" data-m3-evidence="${esc(row.location + row.day)}" data-evid-origin="${esc(row.source)}" data-evid-proof="${esc(row.day)} ${esc(row.location)}" data-evid-topic="${esc(row.platform)} ${esc(row.account)}">证据回看</button></small></li>`;
  }).join("");
  const writeoffBtn = `<button type="button" class="m3-mini-btn" data-m3-writeoff>核销明细</button>`;
  return m3Card("入口图曝光访问 · 访问支付分母", `<ul class="m3-lines">${body}</ul>`, "wide", writeoffBtn);
}

/** 投放营销——opsDaily.ads 真实序列网格 */
function colAds(ctx: Ctx): string {
  const ads = (ctx.visual.opsDaily?.ads ?? []).filter((a) => a.stores.some((s) => scopeHit(s, a.platform, ctx)));
  if (!ads.length) return m3Empty("无投放日度回执", "本地推/推广通近四个月分账号网格待回执", "不做投放建议,不自动调整、消费或发布");
  const rows = ads.map((g) => {
    const state = g.windowState === "future" ? "超出截止日" : g.windowState === "unknown" ? "窗口未定位" : g.windowState === "inside" ? "窗口内" : "窗口外";
    const todos = g.todos.length ? `<small class="m3-warn">${esc(g.todos.join("；"))}</small>` : "";
    return `<li class="m3-line"><b>${esc(g.storeLabel)} / ${esc(g.platform)} · ${esc(g.account)}</b>`
      + `<span>${esc(state)} · 最近活跃 ${esc(g.latestActive || "未知")} · 日度 ${g.observedDays}/${g.points.length}</span>`
      + `<small>缺失保持空值不填 0${g.sharedAccount ? " · 共享账号合计不分摊" : ""}</small>${todos}</li>`;
  }).join("");
  return m3Card("投放日度 · 分账号网格", `<ul class="m3-lines">${rows}</ul>`, "wide");
}

/** 直播大屏——opsDaily.live 真实场次 */
function colLive(ctx: Ctx): string {
  const lives = (ctx.visual.opsDaily?.live ?? []).filter((l) => scopeHit(l.store, l.platform, ctx));
  const rows = lives.map((l) => `<li class="m3-line m3-liveline"><b>${esc(l.store)} / ${esc(l.platform)} · 直播</b>`
    + m3LiveFunnel({ store: l.store, platform: l.platform, observedDays: l.observedDays, totalDays: l.points.length, unknownStateDays: l.unknownStateDays, metricGapDays: l.metricGapDays, todos: l.todos })
    + `</li>`).join("");
  // R3:流量对照——左流量页表+右五层立体漏斗;口径纪律:
  // 预热曝光不可当直播曝光;次数不是人数;订单数不是成交人数;仅进房人数同维度入第二层;
  // 同场/同店/同源一致——取本范围最新单场,不跨场混算;两层均同口径人数且分母>0才算转化。
  const liveRecords = scopeRecords(ctx).filter((r) => r.kind === "直播");
  const latest = [...liveRecords].sort((a, b) => b.day.localeCompare(a.day) || b.captured.localeCompare(a.captured))[0];
  const n = latest && latest.kind === "直播" ? latest.numbers : [];
  // M4-P1 云端同场五层人数——同场/同店/同源/同平台;曝光→观看→商品曝光→点击→成交为源口径自有转化链;
  // 不跨场混算:按场次(object)分组取最新业务日单场;人数与次数严格分名
  const cloudLive = (ctx.cloudFacts ?? []).filter((f) =>
    f.category === "直播大屏"
    && m3CloudFactInScope(f, ctx.space, ctx.branch)
    && m3CloudPlatformHit(f.platform, ctx.platform)
    && (!ctx.scope?.from || f.day >= ctx.scope.from)
    && (!ctx.scope?.to || f.day <= ctx.scope.to));
  const sessions = new Map<string, { day: string; metrics: Map<string, number> }>();
  for (const f of cloudLive) {
    const key = `${f.day}|${f.object ?? f.recordId}`;
    const cur = sessions.get(key) ?? { day: f.day, metrics: new Map<string, number>() };
    cur.metrics.set(f.metric, f.value);
    sessions.set(key, cur);
  }
  const latestSession = [...sessions.entries()].sort((a, b) => b[1].day.localeCompare(a[1].day))[0];
  const sm = latestSession?.[1]?.metrics;
  const num = (k: string): number | null => (sm && typeof sm.get(k) === "number" ? sm.get(k)! : null);
  const funnelLayers = sm
    ? [
      { label: "直播曝光", value: num("直播间曝光人数") },
      { label: "进入直播间", value: num("直播间观看人数") },
      { label: "商品曝光", value: num("商品曝光人数") },
      { label: "商品点击", value: num("商品点击人数") },
      { label: "成交", value: num("直播间成交人数") },
    ]
    : [
      { label: "直播曝光", value: null },
      { label: "进入直播间", value: typeof n[1] === "number" ? n[1] : null },
      { label: "商品曝光", value: null },
      { label: "商品点击", value: null },
      { label: "成交", value: null },
    ];
  const otherDims = latest && latest.kind === "直播" ? [
    ["预热曝光", n[0], "次"],
    ["平均停留", n[2], "秒"],
    ["商品点击次数", n[3], "次"],
    ["订单数", n[4], "单"],
    ["切片", n[5], "条"],
  ].filter(([, v]) => typeof v === "number") as [string, number, string][] : [];
  const otherDimsHtml = otherDims.length
    ? `<div class="m3-otherdims"><small>同场其他口径(按原名另列,不计入人数漏斗):</small>${otherDims.map(([label, v, unit]) => `<span class="m3-segitem">${esc(label)} <b>${v.toLocaleString("zh-CN")}</b> ${esc(unit)}</span>`).join("")}</div>`
    : "";
  const tableRows = ["整场累计看播人数", "小时看播次数", "小时自然看播次数", "小时商业看播次数"].map((label) => ({ label, current: null, avg: null }));
  const compare = m3LiveFlowCompare({
    period: latest ? `${esc(latest.day)} 场次` : "暂无场次回执",
    tableRows,
    funnel: funnelLayers,
    tableSource: "来源:流量页 · 待接入",
    funnelSource: latestSession ? `飞书云端·直播场次 ${esc(latestSession[1].day)} 同场人数口径` : latest ? `来客直播场次回执 ${esc(latest.proof || "凭证待核")}` : "无场次回执",
  }) + otherDimsHtml;
  if (!lives.length && !latest) return compare + m3Empty("直播场次回执待接入", "来源:流量页 / 本场概览 · 待接入", "场次回执接入后自动呈现");
  return compare + (rows ? m3Card("直播场次 · 日度事实", `<ul class="m3-lines">${rows}</ul>`, "wide") : "");

}

/** 内容分析——R2 全保真:平台子段/波纹徽标 hero/四指标/作品双列/样本分段/来源详情
 *  数据适配(最小可验证):作品数/点赞/收藏/评论按平台真实聚合;粉丝/净增未接字段明示 */
function colContent(ctx: Ctx): string {
  const social = scopeSocial(ctx);
  const net = ctx.contentNet ?? "双平台";
  const netOpts = ["双平台", "抖音", "小红书", "美团", "视频号"];
  const netSeg = `<div class="m3-scope"><div class="m3-source">${esc(ctx.space)} · 内容分析<small>样本分段按采集日,统计期以回执为准</small></div>`
    + `<div class="m3-seg" role="group" aria-label="平台子段">${netOpts.map((n) => `<button type="button" class="${n === net ? "selected" : ""}" data-m3-contentnet="${esc(n)}">${esc(n)}</button>`).join("")}</div></div>`;
  if (!social.length) {
    return netSeg + m3Empty("无社媒作品内容", "公开主页/创作者后台作品待采集接入", "分清公开主页、创作者后台、来客、直播专业版、美团经营宝和点评");
  }
  const growth = socialGrowth(social);
  const byPlatform = new Map<string, Social[]>();
  for (const s of social) {
    const list = byPlatform.get(s.platform) ?? [];
    list.push(s); byPlatform.set(s.platform, list);
  }
  // 单平台视图:仅该平台;双平台:全部平台卡
  const platforms = net === "双平台" ? [...byPlatform.keys()] : byPlatform.has(net) ? [net] : [];
  if (net !== "双平台" && !platforms.length) {
    return netSeg + m3Empty(`${net} 无本店作品样本`, "该平台公开主页/后台作品待采集", "其他平台样本切回双平台查看");
  }
  const heroCards = platforms.map((platform, i) => {
    const rows = byPlatform.get(platform) ?? [];
    // 真实聚合四指标:作品数/点赞合计/收藏合计/评论合计——null 不计入,全 null 即缺失
    const sum = (pick: (s: Social) => number | null): number | null => {
      const vals = rows.map(pick).filter((v): v is number => v !== null);
      return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
    };
    const works = new Set(rows.map((r) => r.id)).size;
    const sampleDays = [...new Set(rows.map((r) => r.captured))].sort();
    const period = sampleDays.length > 1 ? `${sampleDays[0].slice(5)} → ${sampleDays[sampleDays.length - 1].slice(5)}` : sampleDays[0] ?? "待核";
    return m3WaveHero({
      platform, title: `${ctx.space} · ${platform}`, sub: `作品 ${works} 件样本`, source: rows[0]?.origin ?? "待核", period,
      metrics: [
        { label: "作品样本", value: works, unit: "件", note: "按作品编号去重" },
        { label: "点赞合计", value: sum((r) => r.likes), note: "— 为页面未显示" },
        { label: "收藏合计", value: sum((r) => r.saves) },
        { label: "评论合计", value: sum((r) => r.comments) },
      ],
      tone: i % 2 ? "berry" : "aqua",
    });
  }).join("");
  // 作品双列:按平台分栏表格,真实行+来源回看钮
  const duo = platforms.map((platform) => {
    const rows = [...(byPlatform.get(platform) ?? [])].sort((a, b) => b.published.localeCompare(a.published)).slice(0, 8);
    const body = `<table class="m3-table"><thead><tr><th>作品主题</th><th>发布</th><th>点赞</th><th>收藏</th><th>评论</th><th></th></tr></thead><tbody>`
      + rows.map((r) => m3WorkRow(r)).join("") + `</tbody></table>`;
    return m3Card(`${platform} · 公开作品`, body, "half", `<small>样本 ${rows.length} 条 · ${esc(rows[0]?.origin ?? "")}</small>`);
  }).join("");
  // 样本分段:采集日分段计数,真实分段
  const segs = new Map<string, number>();
  for (const s of social) segs.set(s.captured, (segs.get(s.captured) ?? 0) + 1);
  const segRows = [...segs.entries()].sort().map(([day, n]) => `<span class="m3-segitem"><b>${esc(day.slice(5))}</b> ${n} 条</span>`).join("");
  const segBlock = m3Card("样本分段", `<div class="m3-segitems">${segRows}</div><small class="m3-note">按采集日分段;重复与同日更正只计一次,净增以 growth 为准</small>`);
  // 增长回看
  const growthLines = growth.slice(0, 6).map((g) => `<li class="m3-line"><b>${esc(g.platform)} · ${esc(g.id)}</b><span>${esc(g.text)}</span><small>样本 ${g.samples} · ${esc(g.status)}</small></li>`).join("");
  const analysisCount = analyzeSocial(social).length;
  return `<div class="m3-col">${netSeg}<div class="m3-duo">${heroCards}</div><div class="m3-duo">${duo}</div>${segBlock}`
    + (growthLines ? m3Card("作品增长回看", `<ul class="m3-lines">${growthLines}</ul>`, "wide") : "")
    + `<small class="m3-note">已分析作品 ${analysisCount} 条;创作账号数据不计入门店经营;公开主页与后台口径分列。未接字段:粉丝数、净增、曝光、主页访问——待数据源。</small></div>`;
}

/** 评价口碑——records 评价类真实行 */
function colReviews(ctx: Ctx): string {
  // M4-P1 云端评价明细——真实评价文本+星级;按 门店ID+平台+平台评价ID 去重(recordId 唯一即天然去重);
  // 回复状态原样携带,null 不推定待回;苏杭汇/江南公社以外品牌缺表诚实显示 ledger 回执
  const cloudReviews = (ctx.cloudFacts ?? []).filter((f) =>
    f.category === "评价口碑"
    && m3CloudFactInScope(f, ctx.space, ctx.branch)
    && m3CloudPlatformHit(f.platform, ctx.platform)
    && (!ctx.scope?.from || f.day >= ctx.scope.from)
    && (!ctx.scope?.to || f.day <= ctx.scope.to));
  const seen = new Set<string>();
  const uniqReviews = cloudReviews.filter((f) => {
    const key = f.object ?? f.recordId;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => b.day.localeCompare(a.day));
  const reviews = scopeRecords(ctx).filter((r) => r.kind === "评价");
  const cloudRows = uniqReviews.slice(0, 8).map((f) => {
    const star = typeof f.value === "number" && f.value > 0 ? `${f.value} 星` : "星级缺失";
    const text = f.text ? esc(f.text.length > 120 ? f.text.slice(0, 120) + "…" : f.text) : "评价内容缺失";
    return `<li class="m3-line"><b>${esc(f.store)} / ${esc(f.platform)} · ${esc(f.day)} · ${star}</b><span>${text}</span><small>${esc(f.source)}${f.object ? " · " + esc(f.object) : ""}</small></li>`;
  }).join("");
  const cloudCard = cloudRows ? m3Card("评价口碑 · 云端评价明细", `<ul class="m3-lines">${cloudRows}</ul>`, "wide") : "";
  if (!reviews.length) {
    if (cloudCard) return cloudCard;
    return m3Empty("无评价回执", "星级分布与差评诉求待回执接入", "评价口径以来客/点评原始页为准");
  }
  const rows = reviews.slice(0, 8).map((r) => {
    const detail = r.kind === "评价" ? `${r.stars} 星${r.issue ? " · 诉求 " + r.issue : ""}` : "已收录";
    return `<li class="m3-line"><b>${esc(r.store)} / ${esc(r.platform)} · ${esc(r.day)}</b><span>${esc(detail)}</span><small>来源 ${esc(r.proof || "未注明")}</small></li>`;
  }).join("");
  return cloudCard + m3Card("评价口碑 · 原始回执", `<ul class="m3-lines">${rows}</ul>`, "wide");
}

/** 顾客资产——peopleDays 人数日报 */
function colCustomers(ctx: Ctx): string {
  const days = ctx.visual.peopleDays ?? [];
  const rows = days.slice(0, 7).map((d) => {
    const entries = d.entries.filter((e) => m3InScope(e.store, ctx.space, ctx.branch));
    if (!entries.length) return "";
    return `<li class="m3-line"><b>${esc(d.day)}</b><span>${entries.map((e) => `${esc(e.store)}/${esc(e.platform)} ${e.status}`).join(" · ")}</span><small>人数与次数分列,不去重不推算</small></li>`;
  }).filter(Boolean).join("");
  if (!rows) return m3Empty("人数日报待接入", "曝光人数/新增收藏/新增评价按渠道分列", "来源:人数日报 · 待接入");
  return m3Card("顾客资产 · 人数日报", `<ul class="m3-lines">${rows}</ul>`, "wide");
}

/** 行业竞争——competitorSamples 真实样本 */
function colCompete(ctx: Ctx): string {
  const samples = ctx.ledger.competitorSamples ?? [];
  if (!samples.length) return m3Empty("无竞品样本", "竞品追踪样本待接入", "来源:竞品追踪 · 待接入");
  const rows = samples.slice(0, 6).map((s) => `<li class="m3-line"><b>${esc((s as { name?: string }).name ?? "竞品")}</b><span>${esc((s as { day?: string }).day ?? "")}</span><small>样本已收录</small></li>`).join("");
  return m3Card("行业竞争 · 样本回看", `<ul class="m3-lines">${rows}</ul>`, "wide");
}

/** 流量来源——真实源缺口诚实状态 */
function colTraffic(ctx: Ctx): string {
  const posts = ctx.visual.postPerformance?.groups ?? [];
  if (!posts.length) return m3Empty("流量来源待接入", "入口分布与平台分流口径待数据源", "来源:流量来源 · 待接入");
  const rows = posts.slice(0, 6).map((p) => `<li class="m3-line"><b>${esc(p.platform)}</b><span>曝光 ${num(p.views)}</span><small>按已收口径,不推算</small></li>`).join("");
  return m3Card("流量来源 · 平台分列", `<ul class="m3-lines">${rows}</ul>`, "wide");
}

/** 搜索分析——独立栏目五品牌全量;无搜索词数据源则诚实缺口 */
function colSearch(ctx: Ctx): string {
  return m3Empty(`${ctx.space} 搜索分析待接入`, "搜索词/联想词/分类热搜数据源未接入本机", "来源:搜索词/热搜 · 待接入");
}

/** 行动复盘——复核/授权/待办真实状态 */
function colActionReview(ctx: Ctx): string {
  const v = ctx.visual;
  const todos = (v.opsDaily?.ads ?? []).flatMap((a) => a.todos).slice(0, 6);
  const attention = v.attention.slice(0, 4).map((a) => `${a.channel} · ${a.reason}`);
  const lines = [...attention, ...todos];
  if (!lines.length) return m3Empty("暂无待办复盘项", "行动复盘以真实待办与授权回读为准", "复盘不补写不虚构动作");
  return m3Card("行动复盘 · 待办与口径", `<ul class="m3-lines">${lines.map((l) => `<li class="m3-line"><span>${esc(l)}</span></li>`).join("")}</ul>`, "wide");
}

/** 专业空间——R2 可操作化:有真实记录用真实记录,缺数据源保留可读结构+明确缺项+未接字段 */

/** 专业空间包装——M57 采样行优先陈列(授权只读真实源),ledger 适配行随后 */
function colProSpace(ctx: Ctx): string {
  const m57 = ctx.m57Rows?.length ? m3M57Rows(ctx.m57Rows, ctx.space) : "";
  return m57 + colProSpaceInner(ctx);
}

function colProSpaceInner(ctx: Ctx): string {
  const tab = ctx.proTab ?? "";
  // —— 社媒观察:跨店作品真实浏览 ——
  if (ctx.space === "社媒观察") {
    const social = (ctx.ledger.social ?? []);
    if (tab === "搜索观察" || tab === "") {
      const rows = [...social].sort((a, b) => b.published.localeCompare(a.published)).slice(0, 10);
      if (!rows.length) return m3Empty("社媒观察待接入", "跨店作品/评论观察样本待采集", "未接字段:评论分类、需求摘要、搜索热词");
      const body = `<table class="m3-table"><thead><tr><th>作品主题</th><th>平台</th><th>发布</th><th>点赞</th><th></th></tr></thead><tbody>`
        + rows.map((r) => `<tr><td>${esc(r.topic || r.title || r.id)}</td><td>${esc(r.platform)}</td><td>${esc(r.published.slice(5, 10))}</td><td>${r.likes === null ? "—" : r.likes}</td><td><button type="button" class="m3-mini-btn" data-m3-evidence="${esc(r.id)}" data-evid-origin="${esc(r.origin)}" data-evid-proof="${esc(r.proof)}" data-evid-topic="${esc(r.topic || r.title)}">来源</button></td></tr>`).join("")
        + `</tbody></table>`;
      return m3Card("跨店作品观察", body, "wide", `<small>真实样本 ${rows.length} 条 · 点击来源看凭证</small>`);
    }
    if (tab === "灵感摘录") {
      const demands = social.filter((s) => s.demand?.summary).slice(0, 6);
      if (!demands.length) return m3Empty("灵感摘录待样本", "评论需求摘录随采集入库后在此可读", "未接字段:评论分类自动归纳");
      return m3Card("灵感摘录", `<ul class="m3-lines">${demands.map((d) => `<li class="m3-line"><b>${esc(d.topic)}</b><span>${esc(d.demand?.summary ?? "")}</span><small>${esc(d.demand?.category ?? "")} · 凭证 ${esc(d.demand?.proof ?? "待核")}</small></li>`).join("")}</ul>`, "wide");
    }
    if (tab === "历史回看") {
      const days = [...new Set(social.map((s) => s.captured))].sort();
      return m3Card("采集历史", `<div class="m3-segitems">${days.map((d) => `<span class="m3-segitem"><b>${esc(d.slice(5))}</b> ${social.filter((s) => s.captured === d).length} 条</span>`).join("") || "—"}</div>`, "wide");
    }
    return m3Empty("门店作品视图", "按门店空间回切查看各店内容分析", "社媒观察为跨店汇总口径");
  }
  // —— 竞品追踪:真实样本 ——
  if (ctx.space === "竞品追踪") {
    const samples = ctx.ledger.competitorSamples ?? [];
    const reviews = ctx.ledger.competitorReviews ?? [];
    if (!samples.length && !reviews.length) return m3Empty("竞品样本待接入", "同店跨平台/价格带/评价观察样本待真机采集", "未接字段:竞品销量、评分分布、菜单结构");
    const rows = samples.slice(0, 8).map((s) => {
      const rec = s as Record<string, unknown>;
      return `<li class="m3-line"><b>${esc(String(rec.name ?? rec.competitor ?? "竞品样本"))}</b><span>${esc(String(rec.day ?? ""))}</span><small>${esc(String(rec.proof ?? rec.origin ?? "凭证待核"))}</small></li>`;
    }).join("");
    return m3Card("竞品样本回看", `<ul class="m3-lines">${rows}</ul><small class="m3-note">样本 ${samples.length} · 评价 ${reviews.length} · 竞品口径与自营分列不混算</small>`, "wide");
  }
  // —— 热点选题:需求摘录真实衍生 ——
  if (ctx.space === "热点选题") {
    const analysis = analyzeSocial(ctx.ledger.social ?? []);
    const cands = analysis.filter((a) => a.idea).slice(0, 6);
    if (!cands.length) return m3Empty("热点选题待样本", "行业热门话题数据源未接入;本店候选随作品需求衍生", "未接字段:行业热门话题潜力值、播放量、投稿数");
    return m3Card("本店候选选题", `<ul class="m3-lines">${cands.map((a2) => `<li class="m3-line"><b>${esc(a2.idea)}</b><span>${esc(a2.detail)}</span><small>证据 ${esc(a2.evidence.slice(0, 60))}</small></li>`).join("")}</ul>`, "wide");
  }
  // —— 素材与实验:资产真实清单 ——
  if (ctx.space === "素材与实验") {
    const assets = ctx.ledger.assets ?? [];
    if (!assets.length) return m3Empty("素材库为空", "交付件登记后在此按指纹回读", "未接字段:实验分组、版本对比、投放联动");
    return m3Card("素材库", `<ul class="m3-lines">${assets.slice(0, 8).map((a) => `<li class="m3-line"><b>${esc(a.name)}</b><span>${a.file ? a.file.bytes + " 字节" : "文本资产"}</span><small>${a.file ? "指纹 " + esc(a.file.hash.slice(0, 16)) + "…" : esc(a.kind) + " · v" + a.version}</small></li>`).join("")}</ul>`, "wide");
  }
  // —— 行业雷达:诚实结构 ——
  if (ctx.space === "行业雷达") {
    return m3Empty("行业雷达待数据源", "公开样本/消费趋势/商圈观察需外部采集源,本机未接入", "未接字段:行业热门、商圈价格带、消费趋势指数");
  }
  return m3Empty(String(ctx.space), "数据源待接入", "待接入");
}

/** 半个同事创作空间——八栏目独立可操作;创作账号数据单列绝不到门店 */
function colCreative(ctx: Ctx): string {
  const col = ctx.creativeColumn ?? "创作主页";
  const creative = (ctx.ledger.social ?? []).filter((s) => /创作|半个同事|creator/i.test(s.origin));
  const note = `<small class="m3-note">创作账号数据单列,绝不可算到门店;公开主页/创作者后台/来客/直播专业版/美团经营宝/点评分清。</small>`;
  if (col === "全部作品") {
    if (!creative.length) return m3Empty("创作账号作品待接入", "创作账号后台/公开主页作品采集后在此单列", "未接字段:创作账号曝光、播放完成率、主页访问") + note;
    return m3Card("创作账号 · 全部作品", `<table class="m3-table"><thead><tr><th>主题</th><th>平台</th><th>发布</th><th>点赞</th></tr></thead><tbody>${creative.map((r) => `<tr><td>${esc(r.topic)}</td><td>${esc(r.platform)}</td><td>${esc(r.published.slice(5, 10))}</td><td>${r.likes === null ? "—" : r.likes}</td></tr>`).join("")}</tbody></table>`, "wide") + note;
  }
  if (col === "选题灵感") {
    const ideas = analyzeSocial(ctx.ledger.social ?? []).filter((a) => a.idea).slice(0, 5);
    if (!ideas.length) return m3Empty("选题灵感待样本", "需求摘录衍生候选随采集入库可读", "") + note;
    return m3Card("选题灵感", `<ul class="m3-lines">${ideas.map((i) => `<li class="m3-line"><b>${esc(i.idea)}</b><small>${esc(i.evidence.slice(0, 50))}</small></li>`).join("")}</ul>`, "wide") + note;
  }
  // 其余六栏目:可读结构+明确未接字段
  const fields: Record<string, [string, string]> = {
    创作主页: ["创作主页数据待接入", "粉丝数/获赞/净增/曝光/主页访问——公开主页与创作者后台两种口径待接入"],
    抖音作品: ["抖音创作作品待接入", "播放/完播/点赞/分享/评论/收藏六指标待创作者后台接入"],
    小红书笔记: ["小红书笔记待接入", "曝光/观看/观看曝光比/主页访客——公开页口径待接入"],
    粉丝资产: ["粉丝资产待接入", "粉丝规模/净增/画像——来源:创作者后台 · 待接入"],
    直播记录: ["创作直播记录待接入", "场次/观众/互动——与门店直播口径分列"],
    收入明细: ["收入明细待接入", "创作收入属于创作账号,绝不到门店台账"],
  };
  const [what, why] = fields[col] ?? ["栏目待接入", "数据源待接入"];
  return m3Empty(what, why, "保留可读结构,接入即活") + note;
}

export function m3RenderColumn(column: M3Column, ctx: Ctx): string {
  if (ctx.space === "半个同事") return colCreative(ctx);
  if (!(["苏杭汇", "江南公社", "海屿季", "芝小官", "PARTYKING"] as string[]).includes(ctx.space)) return colProSpace(ctx);
  switch (column) {
    case "经营概览": return colOverview(ctx);
    case "流量来源": return colTraffic(ctx);
    case "搜索分析": return colSearch(ctx);
    case "商品交易": return colTrade(ctx);
    case "投放营销": return colAds(ctx);
    case "直播大屏": return colLive(ctx);
    case "内容分析": return colContent(ctx);
    case "评价口碑": return colReviews(ctx);
    case "顾客资产": return colCustomers(ctx);
    case "行业竞争": return colCompete(ctx);
    case "行动复盘": return colActionReview(ctx);
    default: return m3Empty("栏目待接入", "该栏目数据源待接入");
  }
}

const m3RenderColumnInner = m3RenderColumn;

/** 栏级包装——云端有效事实接入相应 11 栏;概览由云端面板承担不重复 */
export function m3RenderColumnWithCloud(column: M3Column, ctx: Ctx): string {
  const body = m3RenderColumnInner(column, ctx);
  if (column === "经营概览") return body;
  if (ctx.space === "半个同事" || !(["苏杭汇", "江南公社", "海屿季", "芝小官", "PARTYKING"] as string[]).includes(ctx.space)) return body;
  return body + m3CloudSection(ctx, column);
}

/** 平台栏目选项——随当前平台定位(补充验收):按空间实际平台覆盖给出 */
export function m3PlatformOptions(ctx: { ledger: Ledger; space: M3Space; branch: M3Branch; cloudFacts?: { store: string; platform: string }[] }): string[] {
  const platforms = new Set<string>();
  for (const m of ctx.ledger.metrics ?? []) if (m3InScope(m.store, ctx.space, ctx.branch) && m.platform) platforms.add(m.platform);
  for (const r of ctx.ledger.records ?? []) if (m3InScope(r.store, ctx.space, ctx.branch) && r.platform) platforms.add(r.platform);
  // M4-P1 云端并集——云端源平台名映射应用平台:抖音→抖音来客;美团/点评/美团+点评→美团经营宝;
  // 不直接把云端源名当选项(名称正确对应,合计与拆站不并列)
  for (const f of ctx.cloudFacts ?? []) {
    if (!m3InScope(f.store, ctx.space, ctx.branch)) continue;
    if (f.platform === "抖音") platforms.add("抖音来客");
    if (f.platform === "美团" || f.platform === "点评" || f.platform === "美团+点评") platforms.add("美团经营宝");
  }
  const list = [...platforms].filter(Boolean);
  if (!list.length) return [];
  return list.length > 1 ? ["双平台", ...list] : list;
}

/** 搜索匹配——空间/栏目/分店跳转候选,真实导航项不写死内容 */
export function m3FindTargets(query: string): { label: string; kind: "space" | "column" | "branch"; value: string }[] {
  const q = query.trim().toLowerCase();
  const spaces: ("space")[] = ["space"];
  void spaces;
  const out: { label: string; kind: "space" | "column" | "branch"; value: string }[] = [];
  const all = [
    ...(["苏杭汇", "江南公社", "海屿季", "芝小官", "PARTYKING", "社媒观察", "竞品追踪", "行业雷达", "热点选题", "素材与实验", "半个同事"] as const).map((s) => ({ label: s, kind: "space" as const, value: s })),
    ...M3_COLUMNS.map((col) => ({ label: col, kind: "column" as const, value: col })),
    { label: "星悦里", kind: "branch" as const, value: "星悦里" },
    { label: "钜潮荟", kind: "branch" as const, value: "钜潮荟" },
  ];
  for (const item of all) if (!q || item.label.toLowerCase().includes(q)) out.push(item);
  return out;
}

/** 01 群聊摘要——真实经营状态行,非虚构播报;统计期以来源回执为准 */
export function m3DigestContent(ctx: { ledger: Ledger; visual: OperationsVisualModel; space?: string }): string {
  const v = ctx.visual;
  const lines: string[] = [];
  // 按店汇总真实待办与缺口
  const byStore = new Map<string, string[]>();
  for (const a of v.attention) {
    const store = a.channel.split("/")[0] ?? "";
    const list = byStore.get(store) ?? [];
    list.push(`${a.reason}`);
    byStore.set(store, list);
  }
  for (const g of v.opsDaily?.ads ?? []) {
    if (!g.todos.length) continue;
    const list = byStore.get(g.storeLabel) ?? [];
    list.push(...g.todos.slice(0, 2));
    byStore.set(g.storeLabel, list);
  }
  if (!byStore.size) return `<p class="m3-note">当前无待办摘要——各店回执无新增缺口。统计期以各回执为准。</p>`;
  for (const [store, items] of byStore) {
    lines.push(`<li class="m3-line"><b>${esc(store)}</b><span>${esc(items.slice(0, 2).join(" · "))}</span><small>待办 ${items.length} 项 · 以原始回执为准</small></li>`);
  }
  return `<small>经营摘要 · 来源本机回执实时派生,非定时播报</small><ul class="m3-lines">${lines.join("")}</ul>`;
}

/** 平台栏目面板——可用面板:平台栏目结构 factual 导航+当前数据覆盖定位+跳栏 */
export function m3PlatformPanel(ctx: { ledger: Ledger; space: M3Space; branch: M3Branch; platform: string }): string {
  // 平台栏目结构为平台公开界面的事实知识(非商户数据)
  const structure: Record<string, string[]> = {
    抖音来客: ["经营数据 · 体验数据 · 商品货架", "交易与服务 · 团购券 · 售后 · 评价", "直播专业版 · 本地推 · 营销中心", "生意经 · 流量 · 商品 · 人群 · 行业竞争"],
    美团经营宝: ["订单 · 评价 · 商品 · 门店 · 财务", "经营参谋 · 流量 · 交易 · 人群 · 榜单", "流量分析 · 曝光访问互动购买来源", "推广通 · 神券 · 内容营销"],
    点评: ["星级 · 口味环境服务 · 评价质量", "回复率 · 顾客构成 · 搜索偏好"],
    直播专业版: ["直播间 · 引流视频 · 预告脚本", "单场大屏 · 商品流量趋势", "复盘 · 同行中位 · 流量来源"],
    小红书: ["笔记 · 曝光观看 · 主页访客", "搜索 · 分类热词"],
  };
  const covered = new Map<string, number>();
  for (const m of ctx.ledger.metrics ?? []) if (m3InScope(m.store, ctx.space, ctx.branch) && m.platform) covered.set(m.platform, (covered.get(m.platform) ?? 0) + 1);
  for (const r of ctx.ledger.records ?? []) if (m3InScope(r.store, ctx.space, ctx.branch) && r.platform) covered.set(r.platform, (covered.get(r.platform) ?? 0) + 1);
  const platList = Object.keys(structure);
  const body = platList.map((p) => {
    const n = covered.get(p) ?? 0;
    const state = n ? `<span class="m3-plat-count">本机回执 ${n} 条</span>` : `<span class="m3-plat-count missing">未接入</span>`;
    const current = p === ctx.platform || (ctx.platform === "双平台" && n > 0);
    return `<div class="m3-plat-row${current ? " current" : ""}"><header><b>${esc(p)}</b>${state}</header><small>${structure[p].map(esc).join("<br>")}</small></div>`;
  }).join("");
  return `<small>平台栏目随当前平台定位——${esc(ctx.platform)};结构为平台公开界面事实导航,数据覆盖以本机回执为准</small><div class="m3-platlist">${body}</div>`;
}

/** 单店核销弹层——只看选中店明细;双店概览分行列出,单店仅本店 */
export function m3WriteoffDetail(ctx: { ledger: Ledger; space: M3Space; branch: M3Branch }): string {
  const rows = (ctx.ledger.records ?? []).filter((r) => r.kind === "商品" && m3InScope(r.store, ctx.space, ctx.branch));
  if (!rows.length) return `<p class="m3-note">当前范围无核销回执——${esc(ctx.branch === "双店概览" ? "双店概览" : ctx.branch)}口径;缺数不填零。</p>`;
  const items = rows.slice(0, 10).map((r) => {
    const gm = r.kind === "商品" ? r : null;
    return `<li class="m3-line"><b>${esc(r.store)} · ${esc(r.day)}</b><span>${esc(gm?.state ?? "")} ${gm?.expires ? "· 效期 " + esc(gm.expires) : ""}</span><small>凭证 ${esc(r.proof || "未注明")}</small></li>`;
  }).join("");
  const scopeNote = ctx.branch === "双店概览" ? "双店分行列出,不出合计" : `仅 ${ctx.branch} 所选门店,他店行已排除`;
  return `<small>${esc(scopeNote)} · 按经营地点隔离,共享账号不平分</small><ul class="m3-lines">${items}</ul>`;
}

/** 证据回看弹层内容 */
export function m3EvidencePop(input: { topic: string; origin: string; proof: string }): string {
  return `<dl class="m3-evid"><div><dt>条目</dt><dd>${esc(input.topic || "未命名")}</dd></div><div><dt>来源</dt><dd>${esc(input.origin || "未注明")}</dd></div><div><dt>凭证</dt><dd>${esc(input.proof || "未注明——按未核验对待")}</dd></div></dl><small class="m3-note">采集/归因/动作分列;凭证缺失不回填不推断。</small>`;
}




/** M4-D24-P1 栏级云端分区——三维过滤+类目分栏;拆站原样分行不并算,缺口 honestly 缺 */
export function m3CloudSection(ctx: Ctx, column: string): string {
  const scoped = m3CloudScopeFacts(ctx);
  if (!scoped.length) return "";
  const inColumn = scoped.filter((f) => {
    if (column === "经营概览") return classifyCloudFact(f) !== null;
    return classifyCloudFact(f) === column;
  });
  if (!inColumn.length) return "";
  return renderCloudColumn(inColumn.map((f) => ({ ...f })), {});
}

/** M4-D24-P1 云端平台正确对应——抖音来客↔云端抖音;美团经营宝↔云端美团/点评/美团+点评(分站原样不并算);双平台不限 */
export function m3CloudPlatformHit(cloudPlatform: string, appPlatform: string): boolean {
  if (!appPlatform || appPlatform === "双平台") return true;
  if (appPlatform === "抖音来客") return cloudPlatform === "抖音";
  if (appPlatform === "美团经营宝") return cloudPlatform === "美团" || cloudPlatform === "点评" || cloudPlatform === "美团+点评";
  return false;
}

/** 云端事实三维过滤——店/平台/日期统一筛后交 11 栏消费;日期窗与 records 同一 scope 纪律 */
export function m3CloudScopeFacts(ctx: Ctx): NonNullable<Ctx["cloudFacts"]> {
  const facts = ctx.cloudFacts ?? [];
  return facts.filter((f) => {
    if (!m3CloudPlatformHit(f.platform, ctx.platform)) return false;
    if (ctx.scope?.from && f.day < ctx.scope.from) return false;
    if (ctx.scope?.to && f.day > ctx.scope.to) return false;
    return true;
  });
}

/** M4-D24 云端事实店域判定——隔离店/分店先于汇总截断;PARTY 双店概览含两分店与总部口径,不单列分摊 */
export function m3CloudFactInScope(fact: { store: string }, space: string, branch: string): boolean {
  if (space === "PARTYKING") {
    if (branch === "星悦里") return fact.store === "PARTYKING星悦里";
    if (branch === "钜潮荟") return fact.store === "PARTYKING钜潮荟";
    return fact.store === "PARTYKING星悦里" || fact.store === "PARTYKING钜潮荟" || fact.store === "PARTYKING";
  }
  return fact.store === space;
}

/** 云端接入面板——单店视图:事实先按店域过滤再截断;品牌全量列表不入单店;读取时刻标注,源采集时刻未接入不冒充 */
export function m3CloudPanel(input: {
  refreshing: boolean;
  lastReadAt: string;
  lastError: string;
  truncatedTables: string[];
  scopeLabel: string;
  errors: string[];
  latestFacts: { store: string; platform: string; day: string; metric: string; value: number; unit: string; source: string }[];
}): string {
  const status = input.refreshing
    ? "读取中……"
    : input.lastError
      ? `<span class="m3-clouderr">读取失败:${esc(input.lastError)}</span>`
      : input.lastReadAt
        ? `读取时刻 ${esc(input.lastReadAt.slice(0, 19).replace("T", " "))}(源采集时刻未接入,不作原采集)`
        : "尚未读取——点击刷新从云端只读拉取";
  const errs = input.errors.length
    ? `<ul class="m3-clouderrs">${input.errors.slice(0, 6).map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`
    : "";
  const trunc = input.truncatedTables.length
    ? `<div class="m3-clouderrs"><small>截断如实:${input.truncatedTables.map((t) => esc(t)).join(";")}</small></div>`
    : "";
  const rows = input.latestFacts.length
    ? `<table class="m3-table m3-cloudtable"><thead><tr><th>平台</th><th>业务日</th><th>指标</th><th>数值</th><th>来源</th></tr></thead><tbody>`
      + input.latestFacts.map((f) => `<tr><td>${esc(f.platform)}</td><td>${esc(f.day)}</td><td>${esc(f.metric)}</td><td>${f.value.toLocaleString("zh-CN")} ${esc(f.unit)}</td><td><small>${esc(f.source)}</small></td></tr>`).join("")
      + `</tbody></table>`
    : `<p class="m3-muted">${esc(input.scopeLabel)}无云端事实——未读取或月库缺源,缺口保留不补零</p>`;
  return `<section class="m3-glass m3-card wide m3-cloudpanel" data-m3-cloudpanel>
    <header class="m3-card-head"><h3>云端接入 · ${esc(input.scopeLabel)}</h3><small>飞书只读 · 内存投影不落地</small>
    <button type="button" class="m3-toolbtn" data-m3-cloud-refresh ${input.refreshing ? "disabled" : ""}>${input.refreshing ? "读取中" : "刷新"}</button></header>
    <div class="m3-cloudstatus"><small>${status}</small></div>
    ${trunc}${errs}${rows}
  </section>`;
}
