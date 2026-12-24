/**
 * M3-D24-R2:高保真渲染组件——波纹卡/立体徽标/占比环/转化流线/直播漏斗/弹层。
 * 数据纪律不变:全部数值来自真实接口计算,底稿样例数绝不写死;缺项明示。
 */
import { m3Esc as esc } from "./prism-m3-business-shell";

/** 彩色流动波纹——底稿 glasswave 手法:多层渐变波带漂移,非整图贴用 */
export function m3Wave(): string {
  return `<div class="m3-liquid" aria-hidden="true"><svg viewBox="0 0 1100 300" preserveAspectRatio="none"><defs>`
    + `<linearGradient id="m3g1" x1=".5" y1=".5" x2=".25" y2="1"><stop stop-color="#fff" stop-opacity=".07"/><stop offset=".47" stop-color="#a7e4ff" stop-opacity=".24"/><stop offset=".72" stop-color="#60b6ff" stop-opacity=".44"/><stop offset=".86" stop-color="#3e86ff" stop-opacity=".35"/><stop offset="1" stop-color="#d4ffff" stop-opacity=".62"/></linearGradient>`
    + `<linearGradient id="m3g2" x1=".12" x2=".86" y2=".1"><stop stop-color="#fff" stop-opacity="0"/><stop offset=".31" stop-color="#fff"/><stop offset=".52" stop-color="#66d8ff"/><stop offset=".75" stop-color="#b89aff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`
    + `</defs><path class="m3-w1" d="M-40 190 C180 110 320 260 560 190 S940 90 1160 180 V320 H-40Z" fill="url(#m3g1)"/>`
    + `<path class="m3-w2" d="M-40 230 C220 150 380 290 600 220 S920 140 1160 220 V320 H-40Z" fill="url(#m3g2)" opacity=".5"/>`
    + `</svg></div>`;
}

/** 立体平台徽标——渐变底+高光+投影,平台事实着色 */
export function m3PlatBadge(platform: string): string {
  const colors: Record<string, [string, string, string]> = {
    抖音: ["#1a1d2e", "#3b466e", "#8fb1ff"],
    小红书: ["#d42845", "#ff5c7a", "#ffd4dc"],
    美团: ["#c78d12", "#ffc63f", "#fff3c9"],
    点评: ["#c75b12", "#ff8f3f", "#ffe2c9"],
    视频号: ["#0b7a52", "#2ebf8a", "#c9ffe9"],
    抖音来客: ["#1a1d2e", "#3b466e", "#8fb1ff"],
    美团经营宝: ["#c78d12", "#ffc63f", "#fff3c9"],
  };
  const [a, b, hi] = colors[platform] ?? ["#1462ec", "#9637f1", "#dbe9ff"];
  return `<span class="m3-plat3d" style="--m3-pa:${a};--m3-pb:${b};--m3-ph:${hi}"><i>${esc(platform.slice(0, 1))}</i>${esc(platform)}</span>`;
}

/** 四指标统计条——真实计算值,缺失为 — */
export function m3MetricQuad(items: { label: string; value: number | null; unit?: string; note?: string }[]): string {
  return `<div class="m3-quad">${items.map((it) => {
    const missing = it.value === null || it.value === undefined;
    return `<div class="m3-quad-item${missing ? " missing" : ""}"><small>${esc(it.label)}</small><b>${missing ? "—" : it.value!.toLocaleString("zh-CN")}${it.unit && !missing ? `<em>${esc(it.unit)}</em>` : ""}</b>${it.note ? `<small class="m3-note">${esc(it.note)}</small>` : ""}</div>`;
  }).join("")}</div>`;
}

/** 波纹 hero 卡——底稿 hero+liquid 手法,真实指标注入 */
export function m3WaveHero(input: {
  platform: string; title: string; sub: string; source: string; period: string;
  metrics: { label: string; value: number | null; unit?: string; note?: string }[];
  tone?: "aqua" | "berry";
  extra?: string;
}): string {
  return `<section class="m3-glass m3-wavehero ${input.tone ?? "aqua"}">${m3Wave()}`
    + `<div class="m3-wavehero-inner"><div class="m3-hero-topline">${m3PlatBadge(input.platform)}<small class="m3-hero-period">${esc(input.period)}</small></div>`
    + `<h2>${esc(input.title)}</h2><small class="m3-hero-sub">${esc(input.sub)}</small>`
    + m3MetricQuad(input.metrics)
    + (input.extra ?? "")
    + `<small class="m3-srcnote">来源 ${esc(input.source)}</small></div></section>`;
}

/** 双店动态占比环——SVG donut 真实计算,缺一店诚实态 */
export function m3DonutRing(parts: { store: string; value: number; pct: number }[], total: number | null, period: string): string {
  if (total === null || parts.length < 2) {
    return `<div class="m3-ratio missing"><small>双店占比待补齐——一店缺报即不出合计,避免误报。${period ? "校期 " + esc(period) : "尚无同周期数据"}</small></div>`;
  }
  const r = 54, cx = 70, cy = 70, circ = 2 * Math.PI * r;
  const [a, b] = parts;
  const aLen = (a.pct / 100) * circ;
  const bLen = circ - aLen;
  const ring = `<svg class="m3-donut" viewBox="0 0 140 140" role="img" aria-label="双店占比 ${esc(a.store)} ${a.pct}% / ${esc(b.store)} ${b.pct}%">`
    + `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1462ec14" stroke-width="17"/>`
    + `<circle class="m3-arc-a" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="url(#m3ra)" stroke-width="17" stroke-linecap="round" stroke-dasharray="${aLen} ${circ - aLen}" transform="rotate(-90 ${cx} ${cy})"/>`
    + `<circle class="m3-arc-b" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="url(#m3rb)" stroke-width="17" stroke-linecap="round" stroke-dasharray="${bLen - 2} ${circ - bLen + 2}" stroke-dashoffset="${-aLen + 1}" transform="rotate(-90 ${cx} ${cy})"/>`
    + `<defs><linearGradient id="m3ra"><stop stop-color="#1462ec"/><stop offset="1" stop-color="#46c8ff"/></linearGradient><linearGradient id="m3rb"><stop stop-color="#9637f1"/><stop offset="1" stop-color="#ff8ad4"/></linearGradient></defs>`
    + `<text x="${cx}" y="${cy - 4}" text-anchor="middle" class="m3-donut-total">¥${total.toLocaleString("zh-CN")}</text>`
    + `<text x="${cx}" y="${cy + 13}" text-anchor="middle" class="m3-donut-sub">同周期合计</text></svg>`;
  return `<div class="m3-ringwrap">${ring}`
    + `<div class="m3-ringlegend"><div><i class="m3-dot a"></i>${esc(a.store.replace("PARTYKING", ""))} <b>${a.value.toLocaleString("zh-CN")}</b> · ${a.pct}%</div>`
    + `<div><i class="m3-dot b"></i>${esc(b.store.replace("PARTYKING", ""))} <b>${b.value.toLocaleString("zh-CN")}</b> · ${b.pct}%</div>`
    + `<small class="m3-note">同周期 ${esc(period)} 真实重算 · 缺一店不出合计</small></div></div>`;
}

/** 转化流线——曝光→访问→支付→核销,宽度按真实值比例 */
export function m3FlowLine(input: { exposure: number | null; visits: number | null; pays: number | null; writeoff: number | null }): string {
  const stages: [string, number | null][] = [["曝光", input.exposure], ["访问", input.visits], ["支付/下单", input.pays], ["核销", input.writeoff]];
  const max = Math.max(1, ...stages.map(([, v]) => v ?? 0));
  return `<div class="m3-flow">${stages.map(([label, v]) => {
    const pct = v === null ? 0 : Math.max(6, Math.round((v / max) * 100));
    return `<div class="m3-flow-stage${v === null ? " missing" : ""}"><i style="width:${pct}%"></i><span>${esc(label)}</span><b>${v === null ? "—" : v.toLocaleString("zh-CN")}</b></div>`;
  }).join('<svg class="m3-flow-arrow" width="14" height="10" viewBox="0 0 14 10"><path d="M1 5h10M8 1l4 4-4 4" stroke="currentColor" fill="none" stroke-width="1.6"/></svg>')}</div>`;
}

/** 直播漏斗——场次事实分层+分源;未知与缺口明示 */
export function m3LiveFunnel(input: { store: string; platform: string; observedDays: number; totalDays: number; unknownStateDays: number; metricGapDays: number; todos: string[] }): string {
  const rows: [string, string, number][] = [
    ["观察日度", `${input.observedDays}/${input.totalDays}`, input.totalDays ? (input.observedDays / input.totalDays) * 100 : 0],
    ["未知状态", `${input.unknownStateDays} 天`, input.totalDays ? (input.unknownStateDays / input.totalDays) * 100 : 0],
    ["指标缺口", `${input.metricGapDays} 天`, input.totalDays ? (input.metricGapDays / input.totalDays) * 100 : 0],
  ];
  return `<div class="m3-funnel">${rows.map(([label, val, pct]) => `<div class="m3-funnel-row" style="--w:${Math.max(8, pct)}%"><span>${esc(label)}</span><b>${esc(val)}</b></div>`).join("")}</div>`
    + (input.todos.length ? `<small class="m3-warn">${esc(input.todos.join("；"))}</small>` : `<small class="m3-note">逐场事实不合计;场次口径以来客直播专业版为准</small>`);
}

/** 证据回看条目——数据行的来源/凭证/统计期 */
export function m3EvidenceRows(rows: { label: string; value: string }[]): string {
  return `<dl class="m3-evid">${rows.map((r) => `<div><dt>${esc(r.label)}</dt><dd>${esc(r.value)}</dd></div>`).join("")}</dl>`;
}

/** 作品行——内容分析双列用,真实字段;— 表页面未显示 */
export function m3WorkRow(w: { topic: string; title: string; published: string; likes: number | null; saves: number | null; comments: number | null; origin: string; proof: string; id: string }): string {
  return `<tr><td><b>${esc(w.topic || w.title || w.id)}</b><small class="m3-cellsub">${esc(w.title && w.topic ? w.title : "")}</small></td>`
    + `<td>${esc(w.published.slice(5, 10))}</td><td>${w.likes === null ? "—" : w.likes.toLocaleString()}</td><td>${w.saves === null ? "—" : w.saves.toLocaleString()}</td><td>${w.comments === null ? "—" : w.comments.toLocaleString()}</td>`
    + `<td><button type="button" class="m3-mini-btn" data-m3-evidence="${esc(w.id)}" data-evid-origin="${esc(w.origin)}" data-evid-proof="${esc(w.proof)}" data-evid-topic="${esc(w.topic || w.title)}">来源</button></td></tr>`;
}

/** R3:五层立体玻璃漏斗——正式实拍手法:圆角玻璃条按层递减+层名/人数/上一步转化 pill;
 * 纪律:仅同场同维度人数入层,缺失层灰化虚线;底稿样例数仅校对参照,绝不写死 */
export function m3GlassFunnel(layers: { label: string; value: number | null }[]): string {
  const tones = [
    ["#2383ff", "#29ceff", "#1048eb"],
    ["#494dff", "#59b6ff", "#2544f6"],
    ["#6650f3", "#9589ff", "#5526e9"],
    ["#a453ff", "#dc91ff", "#7c37e9"],
    ["#ea70e9", "#ffa3e8", "#b346d9"],
  ];
  const widths = [100, 86, 72, 58, 46];
  const bars = layers.slice(0, 5).map((layer, i) => {
    const [mid, bright, dark] = tones[i];
    const missing = layer.value === null;
    const prev = i > 0 ? layers[i - 1].value : null;
    // R3 纪律:两层均同口径人数且分母>0才算转化——本组件只收人数维度,调用方担保
    const ratio = i === 0 ? "—"
      : missing || prev === null || prev === 0 ? "—"
      : ((layer.value! / prev) * 100).toFixed(2) + "%";
    return `<div class="m3-gfbar${missing ? " missing" : ""}" style="--w:${widths[i]}%;--gm:${mid};--gb:${bright};--gd:${dark}">`
      + `<span class="m3-gflabel">${esc(layer.label)}</span>`
      + `<b class="m3-gfval">${missing ? "—" : layer.value!.toLocaleString("zh-CN")}<em>${missing ? "" : "人"}</em></b>`
      + `<i class="m3-gfpill">${esc(ratio)}</i></div>`;
  }).join("");
  return `<div class="m3-gfwrap" role="img" aria-label="直播转化五层漏斗">${bars}</div>`;
}

/** R3:分层人数+上一步转化——真实计算;首层 —,缺值层转化缺失 */
export function m3FunnelSteps(layers: { label: string; value: number | null }[]): string {
  const dots = ["#159fff", "#315cff", "#6652ec", "#ac53fc", "#e255c4"];
  const rows = layers.map((layer, i) => {
    const prev = i > 0 ? layers[i - 1].value : null;
    const ratio = i === 0 ? "—"
      : layer.value === null || prev === null || prev === 0 ? "—"
      : ((layer.value / prev) * 100).toFixed(2) + "%";
    return `<div class="m3-stage"><span><i class="m3-sdot" style="background:${dots[i % 5]}"></i>${esc(layer.label)}</span><b>${layer.value === null ? "—" : layer.value.toLocaleString("zh-CN")}</b><strong>${esc(ratio)}</strong></div>`;
  }).join("");
  return `<div class="m3-stages"><div class="m3-stage caption"><span>本场转化</span><b>人数</b><strong>上一步转化</strong></div>${rows}</div>`;
}

/** R3:流量对照——左流量页表+右漏斗概览;两源分列不混;缺数保留结构 */
export function m3LiveFlowCompare(input: {
  period: string;
  tableRows: { label: string; current: number | null; avg: number | null }[];
  funnel: { label: string; value: number | null }[];
  tableSource: string;
  funnelSource: string;
}): string {
  const table = `<div class="m3-flowtable"><h3>流量页<small>${esc(input.tableSource)}</small></h3>`
    + `<table class="m3-table"><thead><tr><th>指标</th><th>本场</th><th>近 7 场均值</th><th>变化</th></tr></thead><tbody>`
    + input.tableRows.map((row) => {
      const delta = row.current === null || row.avg === null || row.avg === 0 ? "—" : (((row.current - row.avg) / row.avg) * 100).toFixed(2) + "%";
      return `<tr><td>${esc(row.label)}</td><td>${row.current === null ? "—" : row.current.toLocaleString("zh-CN")}</td><td>${row.avg === null ? "—" : row.avg.toLocaleString("zh-CN")}</td><td>${esc(delta)}</td></tr>`;
    }).join("")
    + `</tbody></table></div>`;
  const visual = `<div class="m3-flowvisual"><h3>本场概览<small>转化漏斗 · ${esc(input.funnelSource)}</small></h3>`
    + `<div class="m3-flowsteps">${m3GlassFunnel(input.funnel)}</div></div>`;
  return `<section class="m3-glass m3-card wide m3-flowcompare"><header class="m3-card-head"><h3>流量对照</h3><small>${esc(input.period)}</small></header><div class="m3-flowpair">${table}${visual}</div></section>`;
}
