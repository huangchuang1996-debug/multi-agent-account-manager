/**
 * M3-D24:折光内部经营空间壳——Muse 双平台底稿复刻。
 * 架构:五品牌门店空间+五专业空间+半个同事创作空间;11 栏目;PARTYKING 双店切换;
 * 平台分段/主题/暂停动效/侧栏折叠/搜索。限定业务容器内,变量 --m3-* 带底稿回退值。
 * 数据纪律:仅接既有真实接口,缺口保留无数据状态,不写死不伪装实时。
 */

export type M3Space =
  | "苏杭汇" | "江南公社" | "海屿季" | "芝小官" | "PARTYKING"
  | "社媒观察" | "竞品追踪" | "行业雷达" | "热点选题" | "素材与实验" | "半个同事";

export const M3_STORE_SPACES = ["苏杭汇", "江南公社", "海屿季", "芝小官", "PARTYKING"] as const;
export const M3_PRO_SPACES = ["社媒观察", "竞品追踪", "行业雷达", "热点选题", "素材与实验"] as const;
export const M3_COLUMNS = ["经营概览", "流量来源", "搜索分析", "商品交易", "投放营销", "直播大屏", "内容分析", "评价口碑", "顾客资产", "行业竞争", "行动复盘"] as const;
export type M3Column = typeof M3_COLUMNS[number];
export const M3_CREATIVE_COLUMNS = ["创作主页", "抖音作品", "小红书笔记", "全部作品", "粉丝资产", "直播记录", "收入明细", "选题灵感"] as const;
export type M3CreativeColumn = typeof M3_CREATIVE_COLUMNS[number];
export const M3_PRO_TABS: Record<string, readonly string[]> = {
  社媒观察: ["门店作品", "搜索观察", "灵感摘录", "历史回看"],
  竞品追踪: ["样本回看", "同店跨平台", "价格带", "评价观察"],
  行业雷达: ["公开样本", "消费趋势", "商圈观察"],
  热点选题: ["行业热门", "本店候选", "已交接"],
  素材与实验: ["素材库", "实验记录", "交付回看"],
};
export const M3_BRANCHES = ["双店概览", "星悦里", "钜潮荟"] as const;
export type M3Branch = typeof M3_BRANCHES[number];

/** PARTY 分店与经营地点绑定——明细按地点隔离,共享账号数据不可平分;地点编号以真实台账为准不写死 */
export const M3_PARTY_BRANCH_LOCATION: Record<Exclude<M3Branch, "双店概览">, { store: string; location: string }> = {
  星悦里: { store: "PARTYKING星悦里", location: "星悦里" },
  钜潮荟: { store: "PARTYKING钜潮荟", location: "钜潮荟" },
};

export type M3ShellState = {
  space: M3Space;
  column: M3Column;
  branch: M3Branch;
  platform: string;
  dark: boolean;
  paused: boolean;
  /** 内容分析平台子段(双平台/抖音/小红书/美团/视频号) */
  contentNet?: string;
  /** 创作空间栏目 */
  creativeColumn?: string;
  /** 专业空间子栏目 */
  proTab?: string;
};

export const M3_DEFAULT_STATE: M3ShellState = {
  space: "江南公社",
  column: "经营概览",
  branch: "双店概览",
  platform: "双平台",
  dark: false,
  paused: false,
  contentNet: "双平台",
  creativeColumn: "创作主页",
  proTab: "",
};

const STORE_META: Record<string, { loc: string; hue: [string, string]; icon: string }> = {
  苏杭汇: { loc: "昆山首创奥特莱斯", hue: ["#e0342f", "#ff8a5c"], icon: "shop" },
  江南公社: { loc: "奥特莱斯", hue: ["#1462ec", "#46c8ff"], icon: "leaf" },
  海屿季: { loc: "昆山奥莱", hue: ["#0b8fd6", "#4adbc8"], icon: "wave" },
  芝小官: { loc: "太仓华发广场", hue: ["#f0a020", "#ffcf5c"], icon: "crown" },
  PARTYKING: { loc: "星悦里 · 钜潮荟", hue: ["#9637f1", "#d06bff"], icon: "party" },
};

/** 内联动态图标——底稿 SVG 手法:描边圆角+玻璃高光,非整图贴用 */
export function m3Icon(name: string, size = 18): string {
  const paths: Record<string, string> = {
    shop: '<path d="M3 7l1.5-4h11L17 7M3 7h14v9a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 16Z"/><path d="M7.5 10v4M12.5 10v4"/>',
    leaf: '<path d="M4 16C4 8 9 4 16 4c0 7-4 12-12 12Z"/><path d="M4 16c3-4 6-7 9-9"/>',
    wave: '<path d="M3 8c2-2 4-2 6 0s4 2 6 0M3 13c2-2 4-2 6 0s4 2 6 0"/>',
    crown: '<path d="M4 14 3 6l4 3 3-5 3 5 4-3-1 8Z"/><path d="M5 17h10"/>',
    party: '<path d="M6 3h8l-1 6a3 3 0 0 1-6 0Z"/><path d="M10 12v5M7 19h6"/><path d="M5 5c2 .5 4 .5 6 0"/>',
    globe: '<circle cx="10" cy="10" r="7"/><path d="M3 10h14M10 3c-4.5 4.5-4.5 9.5 0 14M10 3c4.5 4.5 4.5 9.5 0 14"/>',
    radar: '<circle cx="10" cy="10" r="7"/><circle cx="10" cy="10" r="3.5"/><path d="M10 10l5-5"/><circle cx="10" cy="10" r="1" fill="currentColor"/>',
    target: '<circle cx="10" cy="10" r="7"/><circle cx="10" cy="10" r="3.5"/><circle cx="10" cy="10" r="1" fill="currentColor"/>',
    flame: '<path d="M10 3c1 3-3 4.5-3 8a5 5 0 0 0 10 0c0-2-1-3.5-2-4.5-.5 1.5-1.5 2-2.5 2 1-2 .5-4-2.5-5.5Z"/>',
    beaker: '<path d="M8 3h4M9 3v5l-4.5 8a1.8 1.8 0 0 0 1.6 2.7h7.8a1.8 1.8 0 0 0 1.6-2.7L11 8V3"/><path d="M6.5 13h7"/>',
    spark: '<path d="M10 2l1.8 5.2L17 9l-5.2 1.8L10 16l-1.8-5.2L3 9l5.2-1.8Z"/><path d="M16.5 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8Z"/>',
    side: '<path d="M3 4h14v12H3Z"/><path d="M7 4v12"/>',
    search: '<circle cx="9" cy="9" r="5.5"/><path d="M13.5 13.5 18 18"/>',
    pause: '<path d="M7 4v12M13 4v12"/>',
    play: '<path d="M7 4l10 6-10 6Z"/>',
    moon: '<path d="M16 12A6.5 6.5 0 1 1 8 4a5.2 5.2 0 0 0 8 8Z"/>',
    sun: '<circle cx="10" cy="10" r="4"/><path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.3 4.3l1.4 1.4M14.3 14.3l1.4 1.4M4.3 15.7l1.4-1.4M14.3 5.7l1.4-1.4"/>',
    clock: '<circle cx="10" cy="10" r="7"/><path d="M10 5.5V10l3 2"/>',
  };
  const d = paths[name] ?? paths.spark;
  return `<svg class="m3-ic" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
}

export function m3SpaceMeta(space: M3Space): { loc: string; hue: [string, string]; icon: string } {
  if (STORE_META[space]) return STORE_META[space];
  const pro: Record<string, { loc: string; hue: [string, string]; icon: string }> = {
    社媒观察: { loc: "专业", hue: ["#1462ec", "#46c8ff"], icon: "globe" },
    竞品追踪: { loc: "专业", hue: ["#cf4259", "#ff8a5c"], icon: "target" },
    行业雷达: { loc: "专业", hue: ["#00876e", "#4adbc8"], icon: "radar" },
    热点选题: { loc: "专业", hue: ["#f0a020", "#ff8a5c"], icon: "flame" },
    素材与实验: { loc: "专业", hue: ["#9637f1", "#46c8ff"], icon: "beaker" },
    半个同事: { loc: "创作账号", hue: ["#1462ec", "#9637f1"], icon: "spark" },
  };
  return pro[space] ?? { loc: "", hue: ["#1462ec", "#46c8ff"], icon: "spark" };
}

const esc = (v: unknown): string => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export { esc as m3Esc };

/**
 * 壳渲染——侧栏/头部/栏目/分段控件骨架;栏目体由调用方注入。
 * 返回完整 html(壁纸+框+侧栏+main),限定 .pr-biz 业务容器内使用。
 */
export function m3BusinessShell(input: {
  state: M3ShellState;
  bodyHtml: string;
  platformOptions?: string[];
  summaryLine?: string;
}): string {
  const { state } = input;
  const meta = m3SpaceMeta(state.space);
  const isStore = (M3_STORE_SPACES as readonly string[]).includes(state.space);
  const isParty = state.space === "PARTYKING";
  const sideGroup = (label: string) => `<div class="m3-side-group">${esc(label)}</div>`;
  const sideBtn = (space: M3Space) => {
    const m = m3SpaceMeta(space);
    const on = space === state.space ? " on" : "";
    return `<button type="button" class="m3-sidebtn${on}" data-m3-space="${esc(space)}" title="${esc(space)}">`
      + `<i class="m3-mark" style="--m3-a:${m.hue[0]};--m3-b:${m.hue[1]}">${m3Icon(m.icon, 15)}</i>`
      + `<span class="m3-cat">${esc(space)}</span></button>`;
  };
  const sidebar = `<div class="m3-brand"><span class="m3-brand-logo">${m3Icon("spark", 20)}</span><span class="m3-brand-name">折光</span>`
    + `<button type="button" class="m3-brand-fold" data-m3-menu aria-label="收起侧栏">${m3Icon("side", 15)}</button></div>`
    + sideGroup("门店空间") + M3_STORE_SPACES.map(sideBtn).join("")
    + sideGroup("专业空间") + M3_PRO_SPACES.map(sideBtn).join("")
    + sideGroup("创作账号") + sideBtn("半个同事")
    + `<div class="m3-side-foot"><button type="button" class="m3-sidebtn m3-digest" data-m3-digest><i class="m3-mark" style="--m3-a:#1462ec;--m3-b:#46c8ff">01</i><span class="m3-cat">群聊摘要</span></button></div>`;
  const isCreative = state.space === "半个同事";
  const proTabs = M3_PRO_TABS[state.space];
  const tabs = isStore
    ? `<nav class="m3-tabs" aria-label="经营栏目">${M3_COLUMNS.map((c) => `<button type="button" class="m3-tab${c === state.column ? " on" : ""}" data-m3-column="${esc(c)}">${esc(c)}</button>`).join("")}</nav>`
    : isCreative
      ? `<nav class="m3-tabs" aria-label="创作栏目">${M3_CREATIVE_COLUMNS.map((c) => `<button type="button" class="m3-tab${c === (state.creativeColumn ?? "创作主页") ? " on" : ""}" data-m3-creative="${esc(c)}">${esc(c)}</button>`).join("")}</nav>`
      : proTabs
        ? `<nav class="m3-tabs" aria-label="专业子栏">${proTabs.map((c) => `<button type="button" class="m3-tab${c === (state.proTab || proTabs[0]) ? " on" : ""}" data-m3-protab="${esc(c)}">${esc(c)}</button>`).join("")}</nav>`
        : "";
  const partySeg = isParty
    ? `<div class="m3-seg" role="group" aria-label="分店切换">${M3_BRANCHES.map((b) => `<button type="button" class="${b === state.branch ? "selected" : ""}" data-m3-branch="${esc(b)}">${esc(b)}</button>`).join("")}</div>`
    : "";
  const platformSeg = (input.platformOptions ?? []).length
    ? `<div class="m3-seg m3-plat" role="group" aria-label="平台分段">${(input.platformOptions ?? []).map((p) => `<button type="button" class="${p === state.platform ? "selected" : ""}" data-m3-platform="${esc(p)}">${esc(p)}</button>`).join("")}</div>`
    : "";
  const tools = `<div class="m3-tools">`
    + `<button type="button" class="m3-tool" data-m3-columns-panel title="平台栏目" aria-label="平台栏目">${m3Icon("side", 14)}<span>平台栏目</span></button>`
    + `<button type="button" class="m3-tool round" data-m3-search title="查找空间和栏目" aria-label="查找">${m3Icon("search", 15)}</button>`
    + `<button type="button" class="m3-tool round" data-m3-pause title="${state.paused ? "播放动效" : "暂停动效"}" aria-label="${state.paused ? "播放动效" : "暂停动效"}" aria-pressed="${state.paused}">${m3Icon(state.paused ? "play" : "pause", 15)}</button>`
    + `<button type="button" class="m3-tool round" data-m3-theme title="${state.dark ? "浅色模式" : "深色模式"}" aria-label="${state.dark ? "浅色模式" : "深色模式"}" aria-pressed="${state.dark}">${m3Icon(state.dark ? "sun" : "moon", 15)}</button>`
    + `</div>`;
  const header = `<header class="m3-head"><div class="m3-top">`
    + `<button type="button" class="m3-tool round m3-mobile-only" data-m3-menu aria-label="打开侧栏">${m3Icon("side", 15)}</button>`
    + `<h1 class="m3-title">${esc(state.space)}</h1>`
    + (isParty ? partySeg : isStore ? `<small class="m3-loc">${esc(meta.loc)}</small>` : `<small class="m3-loc">${esc(meta.loc)}</small>`)
    + tools
    + `</div>${input.summaryLine ? `<div class="m3-summaryline">${esc(input.summaryLine)}</div>` : ""}${platformSeg}</header>`;
  const searchPanel = `<div class="m3-searchpop" role="dialog" aria-label="查找空间和栏目" hidden>`
    + `<input type="search" class="m3-searchbox" data-m3-searchbox placeholder="店名、空间或栏目" aria-label="搜索"/>`
    + `<div class="m3-search-results" data-m3-search-results></div></div>`;
  return `<div class="m3-shell${state.dark ? " m3-night" : ""}${state.paused ? " m3-still" : ""}" data-m3-space="${esc(state.space)}" data-m3-column="${esc(state.column)}">`
    + `<div class="m3-wallpaper" aria-hidden="true"><div class="m3-aurora"></div>`
    + `<svg viewBox="0 0 1500 1000" preserveAspectRatio="none"><defs>`
    + `<linearGradient id="m3ocean" x1="1" y1="0" x2=".6" y2=".94"><stop stop-color="#c0f6ff" stop-opacity="0"/><stop offset=".46" stop-color="#9be7ff" stop-opacity=".1"/><stop offset=".77" stop-color="#629eff" stop-opacity=".74"/><stop offset=".9" stop-color="#7ccfff" stop-opacity=".54"/><stop offset="1" stop-color="#ffffff" stop-opacity=".35"/></linearGradient>`
    + `<linearGradient id="m3bloom" x1="1" y1=".1" x2=".7" y2=".7"><stop stop-color="#ffb6e3"/><stop offset=".37" stop-color="#c394ff" stop-opacity=".7"/><stop offset=".65" stop-color="#b9adff" stop-opacity=".33"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`
    + `</defs><path d="M-100 -100H1550V280C850 -170 730 990 -100 835Z" fill="url(#m3ocean)" stroke="#ffffff70" stroke-width="3"/>`
    + `<path d="M-100 995 C540 660 1230 875 1580 170V1150H-100Z" fill="url(#m3bloom)" stroke="#fffe" stroke-width="2"/>`
    + `<path d="M580 1250 C670 455 1420 810 1570 230V1180Z" fill="url(#m3ocean)" stroke="#fffa" stroke-width="2"/></svg>`
    + `<div class="m3-wash"></div></div>`
    + `<div class="m3-frame"><aside class="m3-glass m3-aside">${sidebar}</aside>`
    + `<main class="m3-main">${header}${tabs}<article class="m3-body">${input.bodyHtml}</article>${searchPanel}</main>`
    + `<div class="m3-pop" data-m3-pop hidden role="dialog" aria-modal="true"><div class="m3-pop-inner m3-glass"><header class="m3-pop-head"><h3 data-m3-pop-title></h3><button type="button" class="m3-tool round" data-m3-pop-close aria-label="关闭">${m3Icon("side", 13)}</button></header><div class="m3-pop-body" data-m3-pop-body></div></div></div>`
    + `</div></div>`;
}
