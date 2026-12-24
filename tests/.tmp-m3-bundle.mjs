// src/prism-m3-business-shell.ts
var M3_COLUMNS = ["\u7ECF\u8425\u6982\u89C8", "\u6D41\u91CF\u6765\u6E90", "\u641C\u7D22\u5206\u6790", "\u5546\u54C1\u4EA4\u6613", "\u6295\u653E\u8425\u9500", "\u76F4\u64AD\u5927\u5C4F", "\u5185\u5BB9\u5206\u6790", "\u8BC4\u4EF7\u53E3\u7891", "\u987E\u5BA2\u8D44\u4EA7", "\u884C\u4E1A\u7ADE\u4E89", "\u884C\u52A8\u590D\u76D8"];
function m3Icon(name, size = 18) {
  const paths = {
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
    clock: '<circle cx="10" cy="10" r="7"/><path d="M10 5.5V10l3 2"/>'
  };
  const d = paths[name] ?? paths.spark;
  return `<svg class="m3-ic" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
}
var esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// src/prism-m3-business-render.ts
function m3Wave() {
  return `<div class="m3-liquid" aria-hidden="true"><svg viewBox="0 0 1100 300" preserveAspectRatio="none"><defs><linearGradient id="m3g1" x1=".5" y1=".5" x2=".25" y2="1"><stop stop-color="#fff" stop-opacity=".07"/><stop offset=".47" stop-color="#a7e4ff" stop-opacity=".24"/><stop offset=".72" stop-color="#60b6ff" stop-opacity=".44"/><stop offset=".86" stop-color="#3e86ff" stop-opacity=".35"/><stop offset="1" stop-color="#d4ffff" stop-opacity=".62"/></linearGradient><linearGradient id="m3g2" x1=".12" x2=".86" y2=".1"><stop stop-color="#fff" stop-opacity="0"/><stop offset=".31" stop-color="#fff"/><stop offset=".52" stop-color="#66d8ff"/><stop offset=".75" stop-color="#b89aff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><path class="m3-w1" d="M-40 190 C180 110 320 260 560 190 S940 90 1160 180 V320 H-40Z" fill="url(#m3g1)"/><path class="m3-w2" d="M-40 230 C220 150 380 290 600 220 S920 140 1160 220 V320 H-40Z" fill="url(#m3g2)" opacity=".5"/></svg></div>`;
}
function m3PlatBadge(platform) {
  const colors = {
    \u6296\u97F3: ["#1a1d2e", "#3b466e", "#8fb1ff"],
    \u5C0F\u7EA2\u4E66: ["#d42845", "#ff5c7a", "#ffd4dc"],
    \u7F8E\u56E2: ["#c78d12", "#ffc63f", "#fff3c9"],
    \u70B9\u8BC4: ["#c75b12", "#ff8f3f", "#ffe2c9"],
    \u89C6\u9891\u53F7: ["#0b7a52", "#2ebf8a", "#c9ffe9"],
    \u6296\u97F3\u6765\u5BA2: ["#1a1d2e", "#3b466e", "#8fb1ff"],
    \u7F8E\u56E2\u7ECF\u8425\u5B9D: ["#c78d12", "#ffc63f", "#fff3c9"]
  };
  const [a, b, hi] = colors[platform] ?? ["#1462ec", "#9637f1", "#dbe9ff"];
  return `<span class="m3-plat3d" style="--m3-pa:${a};--m3-pb:${b};--m3-ph:${hi}"><i>${esc(platform.slice(0, 1))}</i>${esc(platform)}</span>`;
}
function m3MetricQuad(items) {
  return `<div class="m3-quad">${items.map((it) => {
    const missing = it.value === null || it.value === void 0;
    return `<div class="m3-quad-item${missing ? " missing" : ""}"><small>${esc(it.label)}</small><b>${missing ? "\u2014" : it.value.toLocaleString("zh-CN")}${it.unit && !missing ? `<em>${esc(it.unit)}</em>` : ""}</b>${it.note ? `<small class="m3-note">${esc(it.note)}</small>` : ""}</div>`;
  }).join("")}</div>`;
}
function m3WaveHero(input) {
  return `<section class="m3-glass m3-wavehero ${input.tone ?? "aqua"}">${m3Wave()}<div class="m3-wavehero-inner"><div class="m3-hero-topline">${m3PlatBadge(input.platform)}<small class="m3-hero-period">${esc(input.period)}</small></div><h2>${esc(input.title)}</h2><small class="m3-hero-sub">${esc(input.sub)}</small>` + m3MetricQuad(input.metrics) + (input.extra ?? "") + `<small class="m3-srcnote">\u6765\u6E90 ${esc(input.source)}</small></div></section>`;
}
function m3DonutRing(parts, total, period) {
  if (total === null || parts.length < 2) {
    return `<div class="m3-ratio missing"><small>\u53CC\u5E97\u5360\u6BD4\u5F85\u8865\u9F50\u2014\u2014\u4E00\u5E97\u7F3A\u62A5\u5373\u4E0D\u51FA\u5408\u8BA1,\u907F\u514D\u8BEF\u62A5\u3002${period ? "\u6821\u671F " + esc(period) : "\u5C1A\u65E0\u540C\u5468\u671F\u6570\u636E"}</small></div>`;
  }
  const r = 54, cx = 70, cy = 70, circ = 2 * Math.PI * r;
  const [a, b] = parts;
  const aLen = a.pct / 100 * circ;
  const bLen = circ - aLen;
  const ring = `<svg class="m3-donut" viewBox="0 0 140 140" role="img" aria-label="\u53CC\u5E97\u5360\u6BD4 ${esc(a.store)} ${a.pct}% / ${esc(b.store)} ${b.pct}%"><circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1462ec14" stroke-width="17"/><circle class="m3-arc-a" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="url(#m3ra)" stroke-width="17" stroke-linecap="round" stroke-dasharray="${aLen} ${circ - aLen}" transform="rotate(-90 ${cx} ${cy})"/><circle class="m3-arc-b" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="url(#m3rb)" stroke-width="17" stroke-linecap="round" stroke-dasharray="${bLen - 2} ${circ - bLen + 2}" stroke-dashoffset="${-aLen + 1}" transform="rotate(-90 ${cx} ${cy})"/><defs><linearGradient id="m3ra"><stop stop-color="#1462ec"/><stop offset="1" stop-color="#46c8ff"/></linearGradient><linearGradient id="m3rb"><stop stop-color="#9637f1"/><stop offset="1" stop-color="#ff8ad4"/></linearGradient></defs><text x="${cx}" y="${cy - 4}" text-anchor="middle" class="m3-donut-total">\xA5${total.toLocaleString("zh-CN")}</text><text x="${cx}" y="${cy + 13}" text-anchor="middle" class="m3-donut-sub">\u540C\u5468\u671F\u5408\u8BA1</text></svg>`;
  return `<div class="m3-ringwrap">${ring}<div class="m3-ringlegend"><div><i class="m3-dot a"></i>${esc(a.store.replace("PARTYKING", ""))} <b>${a.value.toLocaleString("zh-CN")}</b> \xB7 ${a.pct}%</div><div><i class="m3-dot b"></i>${esc(b.store.replace("PARTYKING", ""))} <b>${b.value.toLocaleString("zh-CN")}</b> \xB7 ${b.pct}%</div><small class="m3-note">\u540C\u5468\u671F ${esc(period)} \u771F\u5B9E\u91CD\u7B97 \xB7 \u7F3A\u4E00\u5E97\u4E0D\u51FA\u5408\u8BA1</small></div></div>`;
}
function m3FlowLine(input) {
  const stages = [["\u66DD\u5149", input.exposure], ["\u8BBF\u95EE", input.visits], ["\u652F\u4ED8/\u4E0B\u5355", input.pays], ["\u6838\u9500", input.writeoff]];
  const max = Math.max(1, ...stages.map(([, v]) => v ?? 0));
  return `<div class="m3-flow">${stages.map(([label, v]) => {
    const pct = v === null ? 0 : Math.max(6, Math.round(v / max * 100));
    return `<div class="m3-flow-stage${v === null ? " missing" : ""}"><i style="width:${pct}%"></i><span>${esc(label)}</span><b>${v === null ? "\u2014" : v.toLocaleString("zh-CN")}</b></div>`;
  }).join('<svg class="m3-flow-arrow" width="14" height="10" viewBox="0 0 14 10"><path d="M1 5h10M8 1l4 4-4 4" stroke="currentColor" fill="none" stroke-width="1.6"/></svg>')}</div>`;
}
function m3LiveFunnel(input) {
  const rows = [
    ["\u89C2\u5BDF\u65E5\u5EA6", `${input.observedDays}/${input.totalDays}`, input.totalDays ? input.observedDays / input.totalDays * 100 : 0],
    ["\u672A\u77E5\u72B6\u6001", `${input.unknownStateDays} \u5929`, input.totalDays ? input.unknownStateDays / input.totalDays * 100 : 0],
    ["\u6307\u6807\u7F3A\u53E3", `${input.metricGapDays} \u5929`, input.totalDays ? input.metricGapDays / input.totalDays * 100 : 0]
  ];
  return `<div class="m3-funnel">${rows.map(([label, val, pct]) => `<div class="m3-funnel-row" style="--w:${Math.max(8, pct)}%"><span>${esc(label)}</span><b>${esc(val)}</b></div>`).join("")}</div>` + (input.todos.length ? `<small class="m3-warn">${esc(input.todos.join("\uFF1B"))}</small>` : `<small class="m3-note">\u9010\u573A\u4E8B\u5B9E\u4E0D\u5408\u8BA1;\u573A\u6B21\u53E3\u5F84\u4EE5\u6765\u5BA2\u76F4\u64AD\u4E13\u4E1A\u7248\u4E3A\u51C6</small>`);
}
function m3WorkRow(w) {
  return `<tr><td><b>${esc(w.topic || w.title || w.id)}</b><small class="m3-cellsub">${esc(w.title && w.topic ? w.title : "")}</small></td><td>${esc(w.published.slice(5, 10))}</td><td>${w.likes === null ? "\u2014" : w.likes.toLocaleString()}</td><td>${w.saves === null ? "\u2014" : w.saves.toLocaleString()}</td><td>${w.comments === null ? "\u2014" : w.comments.toLocaleString()}</td><td><button type="button" class="m3-mini-btn" data-m3-evidence="${esc(w.id)}" data-evid-origin="${esc(w.origin)}" data-evid-proof="${esc(w.proof)}" data-evid-topic="${esc(w.topic || w.title)}">\u6765\u6E90</button></td></tr>`;
}
function m3GlassFunnel(layers) {
  const tones = [
    ["#2383ff", "#29ceff", "#1048eb"],
    ["#494dff", "#59b6ff", "#2544f6"],
    ["#6650f3", "#9589ff", "#5526e9"],
    ["#a453ff", "#dc91ff", "#7c37e9"],
    ["#ea70e9", "#ffa3e8", "#b346d9"]
  ];
  const widths = [100, 86, 72, 58, 46];
  const bars = layers.slice(0, 5).map((layer, i) => {
    const [mid, bright, dark] = tones[i];
    const missing = layer.value === null;
    const prev = i > 0 ? layers[i - 1].value : null;
    const ratio = i === 0 ? "\u2014" : missing || prev === null || prev === 0 ? "\u2014" : (layer.value / prev * 100).toFixed(2) + "%";
    return `<div class="m3-gfbar${missing ? " missing" : ""}" style="--w:${widths[i]}%;--gm:${mid};--gb:${bright};--gd:${dark}"><span class="m3-gflabel">${esc(layer.label)}</span><b class="m3-gfval">${missing ? "\u2014" : layer.value.toLocaleString("zh-CN")}<em>${missing ? "" : "\u4EBA"}</em></b><i class="m3-gfpill">${esc(ratio)}</i></div>`;
  }).join("");
  return `<div class="m3-gfwrap" role="img" aria-label="\u76F4\u64AD\u8F6C\u5316\u4E94\u5C42\u6F0F\u6597">${bars}</div>`;
}
function m3LiveFlowCompare(input) {
  const table = `<div class="m3-flowtable"><h3>\u6D41\u91CF\u9875<small>${esc(input.tableSource)}</small></h3><table class="m3-table"><thead><tr><th>\u6307\u6807</th><th>\u672C\u573A</th><th>\u8FD1 7 \u573A\u5747\u503C</th><th>\u53D8\u5316</th></tr></thead><tbody>` + input.tableRows.map((row) => {
    const delta2 = row.current === null || row.avg === null || row.avg === 0 ? "\u2014" : ((row.current - row.avg) / row.avg * 100).toFixed(2) + "%";
    return `<tr><td>${esc(row.label)}</td><td>${row.current === null ? "\u2014" : row.current.toLocaleString("zh-CN")}</td><td>${row.avg === null ? "\u2014" : row.avg.toLocaleString("zh-CN")}</td><td>${esc(delta2)}</td></tr>`;
  }).join("") + `</tbody></table></div>`;
  const visual = `<div class="m3-flowvisual"><h3>\u672C\u573A\u6982\u89C8<small>\u8F6C\u5316\u6F0F\u6597 \xB7 ${esc(input.funnelSource)}</small></h3><div class="m3-flowsteps">${m3GlassFunnel(input.funnel)}</div></div>`;
  return `<section class="m3-glass m3-card wide m3-flowcompare"><header class="m3-card-head"><h3>\u6D41\u91CF\u5BF9\u7167</h3><small>${esc(input.period)}</small></header><div class="m3-flowpair">${table}${visual}</div></section>`;
}

// src/prism-business-social.ts
var socialHeader = "\u5E73\u53F0,\u4F5C\u54C1\u7F16\u53F7,\u7C7B\u578B,\u4E3B\u9898,\u6807\u9898,\u53D1\u5E03\u65E5\u671F,\u91C7\u96C6\u65E5\u671F,\u70B9\u8D5E,\u6536\u85CF,\u8BC4\u8BBA,\u6765\u6E90,\u51ED\u8BC1\u7F16\u53F7";
var enrichedSocialHeader = socialHeader + ",\u539F\u4F5C\u9996\u5C4F\u89C2\u5BDF,\u8BC4\u8BBA\u5206\u7C7B,\u9700\u6C42\u6458\u8981,\u8BC4\u8BBA\u51ED\u8BC1";
var day = 864e5;
var rowId = (r) => r.platform + "/" + r.id;
var snapshot = (r) => rowId(r) + "/" + r.captured;
function collapseSocial(rows) {
  const kept = /* @__PURE__ */ new Map();
  const order = [];
  for (const row of rows) {
    const key = snapshot(row);
    const old = kept.get(key);
    if (!old) {
      kept.set(key, row);
      order.push(key);
      continue;
    }
    if (old.published !== row.published || old.format !== row.format || old.topic !== row.topic)
      throw Error("\u540C\u4E00\u4F5C\u54C1\u7684\u53D1\u5E03\u65E5\u671F\u3001\u7C7B\u578B\u6216\u4E3B\u9898\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u6838\u5BF9 #" + row.id);
    kept.set(key, row);
  }
  return order.map((key) => kept.get(key));
}
function hypothesis(r) {
  const tactic = /[？?]|如何|为什么|怎么/.test(r.title) ? "\u63D0\u95EE\u5F00\u573A\uFF0C\u53EF\u6D4B\u8BD5\u7B2C\u4E00\u5C4F\u76F4\u63A5\u7ED9\u51FA\u7B54\u6848" : /\d/.test(r.title) ? "\u6570\u5B57\u5F00\u573A\u7EBF\u7D22\uFF0C\u53EF\u6D4B\u8BD5\u628A\u6570\u91CF\u4E0E\u7ED3\u679C\u4E00\u8D77\u653E\u5728\u9996\u5C4F" : /避坑|别踩|误区|后悔/.test(r.title) ? "\u98CE\u9669\u63D0\u793A\uFF0C\u53EF\u6D4B\u8BD5\u5148\u5C55\u793A\u5E38\u89C1\u9519\u8BEF\u518D\u7ED9\u89E3\u6CD5" : "\u9648\u8FF0\u5F0F\u6807\u9898\uFF0C\u53EF\u6D4B\u8BD5\u6362\u6210\u5177\u4F53\u4F7F\u7528\u573A\u666F";
  const interaction = r.saves === null || r.comments === null ? "\u8865\u9F50\u6536\u85CF\u548C\u8BC4\u8BBA\u518D\u5224\u65AD\u4E92\u52A8\u503E\u5411" : r.saves > r.comments ? "\u6536\u85CF\u591A\u4E8E\u8BC4\u8BBA\uFF0C\u53EF\u6D4B\u8BD5\u53EF\u590D\u7528\u7684\u6B65\u9AA4\u6E05\u5355" : r.comments > r.saves ? "\u8BC4\u8BBA\u591A\u4E8E\u6536\u85CF\uFF0C\u53EF\u6D4B\u8BD5\u7ED3\u5C3E\u63D0\u51FA\u5177\u4F53\u9009\u62E9\u9898" : "\u6536\u85CF\u548C\u8BC4\u8BBA\u6301\u5E73\uFF0C\u6682\u65E0\u660E\u663E\u503E\u5411";
  return tactic + "\u3002" + interaction + "\u3002";
}
var delta = (next, prev) => next === null || prev === null ? null : next - prev;
var signed = (v) => v === null ? "\u2014" : (v > 0 ? "+" : "") + v;
function socialGrowth(rows) {
  const works = /* @__PURE__ */ new Map();
  for (const row of collapseSocial(rows)) {
    const key = rowId(row);
    if (!works.has(key)) works.set(key, []);
    works.get(key).push(row);
  }
  return [...works.entries()].map(([key, list]) => {
    const days = list.slice().sort((a, b) => a.captured.localeCompare(b.captured) || a.proof.localeCompare(b.proof));
    const latest = days.at(-1);
    if (days.length < 2) {
      const text2 = "\u4F4E\u6837\u672C \xB7 \u4EC5 " + days.length + " \u4E2A\u91C7\u6837\u65E5\uFF0C\u4E0D\u8BA1\u8DE8\u65E5\u51C0\u589E\u957F";
      return {
        key,
        platform: latest.platform,
        id: latest.id,
        samples: days.length,
        from: latest.captured,
        to: latest.captured,
        likes: null,
        saves: null,
        comments: null,
        net: null,
        status: "\u4F4E\u6837\u672C",
        text: text2
      };
    }
    const prev = days.at(-2);
    const likes = delta(latest.likes, prev.likes), saves = delta(latest.saves, prev.saves), comments = delta(latest.comments, prev.comments);
    const net = likes === null || saves === null || comments === null ? null : likes + saves + comments;
    const status = net === null ? "\u6307\u6807\u7F3A\u5931" : net < 0 ? "\u8D1F\u589E\u957F" : net === 0 ? "\u6301\u5E73" : "\u51C0\u589E\u957F";
    const text = status + " \xB7 " + prev.captured + "\u2192" + latest.captured + " \xB7 \u8D5E " + signed(likes) + " / \u85CF " + signed(saves) + " / \u8BC4 " + signed(comments) + " \xB7 \u5408\u8BA1 " + signed(net) + " \xB7 \u91C7\u6837\u65E5 " + days.length + " \xB7 \u4E92\u52A8\u53D8\u5316\u4E0D\u80FD\u63A8\u65AD\u5230\u5E97\u6216\u6210\u4EA4";
    return { key, platform: latest.platform, id: latest.id, samples: days.length, from: prev.captured, to: latest.captured, likes, saves, comments, net, status, text };
  });
}
function analyzeSocial(rows) {
  const cleaned = collapseSocial(rows);
  const latest = /* @__PURE__ */ new Map();
  for (const row of cleaned) {
    const old = latest.get(rowId(row));
    if (!old || old.captured < row.captured) latest.set(rowId(row), row);
  }
  const sum = (r) => r.likes === null || r.saves === null || r.comments === null ? null : r.likes + r.saves + r.comments;
  const group = (r) => {
    const age = (Date.parse(r.captured) - Date.parse(r.published)) / day;
    const window = age <= 2 ? "0\u20132\u5929" : age <= 7 ? "3\u20137\u5929" : age <= 30 ? "8\u201330\u5929" : "31\u5929\u4EE5\u4E0A";
    return [r.platform, r.format, r.topic, window, r.captured].join(" \xB7 ");
  };
  const groups = /* @__PURE__ */ new Map();
  for (const r of latest.values()) {
    const total = sum(r);
    if (total === null) continue;
    const k = group(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(total);
  }
  for (const values of groups.values()) values.sort((a, b) => a - b);
  const growth = new Map(socialGrowth(cleaned).map((g) => [g.key, g]));
  return [...latest.values()].map((r) => {
    const total = sum(r), k = group(r), scores = groups.get(k) ?? [];
    const n = scores.length - (total === null ? 0 : 1);
    const idx = total === null ? -1 : scores.indexOf(total);
    const at = (i) => scores[idx >= 0 && i >= idx ? i + 1 : i];
    const median = n >= 3 ? (at(Math.floor((n - 1) / 2)) + at(Math.floor(n / 2))) / 2 : null;
    const ratio = total === null || !median ? null : total / median;
    const verdict = total === null ? "\u6307\u6807\u7F3A\u5931" : median === null ? "\u5BF9\u7167\u4E0D\u8DB3" : !median ? "\u57FA\u7EBF\u4E3A\u96F6" : ratio >= 2 ? "\u7206\u6B3E\u5019\u9009" : "\u5E38\u89C4\u6837\u672C";
    const g = growth.get(rowId(r));
    const detail = k + " \xB7 \u8D5E " + (r.likes ?? "\u2014") + " / \u85CF " + (r.saves ?? "\u2014") + " / \u8BC4 " + (r.comments ?? "\u2014") + " \xB7 \u4E92\u52A8\u5408\u8BA1 " + (total ?? "\u2014") + " \xB7 \u5176\u4ED6\u5B8C\u6574\u4F5C\u54C1 " + n + " \u7BC7 \xB7 \u4E2D\u4F4D\u6570 " + (median ?? "\u2014") + " \xB7 \u500D\u6570 " + (ratio === null ? "\u2014" : ratio.toFixed(2)) + " \xB7 " + (g?.text ?? "\u4F4E\u6837\u672C \xB7 \u4EC5 1 \u4E2A\u91C7\u6837\u65E5\uFF0C\u4E0D\u8BA1\u8DE8\u65E5\u51C0\u589E\u957F");
    const idea = hypothesis(r);
    const evidence = detail + "\u3002" + verdict + "\u3002" + idea + "\u6765\u6E90 " + r.origin + " " + r.proof + " \xB7 \u4F5C\u54C1 #" + r.id + " \xB7 \u53D1\u5E03 " + r.published + "\u3002\u4EC5\u4F5C\u9009\u9898\u5047\u8BBE\uFF0C\u672A\u7ECF\u5E73\u53F0\u590D\u6838\u3002\u7EDF\u8BA1\u4E0E\u6210\u4EA4\u8BC1\u636E\u5206\u5F00\uFF0C\u4E92\u52A8\u4E0D\u80FD\u63A8\u65AD\u6210\u4EA4\u3002";
    return { r, verdict, ratio, detail, idea, evidence, growth: g };
  }).sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1) || b.r.captured.localeCompare(a.r.captured));
}

// src/prism-m3-business-columns.ts
var num = (v) => v === null || v === void 0 ? "\u2014" : v.toLocaleString("zh-CN");
var m3Money = (v) => v === null || v === void 0 ? "\u2014" : "\xA5" + v.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
function m3Empty(what, why, next) {
  return `<div class="m3-empty" role="status"><i>${m3Icon("search", 20)}</i><b>${esc(what)}</b><small>${esc(why)}</small>${next ? `<small class="m3-next">${esc(next)}</small>` : ""}</div>`;
}
function m3Stat(label, value, unit = "", note = "") {
  const missing = value === null || value === void 0;
  return `<div class="m3-stat${missing ? " missing" : ""}"><small>${esc(label)}</small><b>${missing ? "\u2014" : num(value)}${unit && !missing ? `<em>${esc(unit)}</em>` : ""}</b>${note ? `<small class="m3-note">${esc(note)}</small>` : ""}</div>`;
}
function m3ScopeStores(space, branch) {
  if (space === "PARTYKING") {
    if (branch === "\u661F\u60A6\u91CC") return ["PARTYKING\u661F\u60A6\u91CC"];
    if (branch === "\u949C\u6F6E\u835F") return ["PARTYKING\u949C\u6F6E\u835F"];
    return ["PARTYKING\u661F\u60A6\u91CC", "PARTYKING\u949C\u6F6E\u835F", "PARTYKING"];
  }
  return [space];
}
function m3InScope(store, space, branch) {
  const stores = m3ScopeStores(space, branch);
  if (stores.includes(store)) return true;
  if (space === "PARTYKING" && branch === "\u53CC\u5E97\u6982\u89C8" && store.startsWith("PARTYKING")) return true;
  return false;
}
function m3DualRatio(rows) {
  const branches = ["PARTYKING\u661F\u60A6\u91CC", "PARTYKING\u949C\u6F6E\u835F"];
  const days = [...new Set(rows.map((r) => r.day))].sort();
  const period = days.length ? days[days.length - 1] : "";
  const current = period ? rows.filter((r) => r.day === period) : [];
  const parts = [];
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
  for (const p of parts) p.pct = total > 0 ? Math.round(p.value / total * 1e3) / 10 : 0;
  return { parts, total, complete: true, period };
}
function m3RatioBar(ratio) {
  if (!ratio.complete) {
    return `<div class="m3-ratio missing"><small>\u53CC\u5E97\u5360\u6BD4\u5F85\u8865\u9F50\u2014\u2014\u4E00\u5E97\u7F3A\u62A5\u5373\u4E0D\u51FA\u5408\u8BA1,\u907F\u514D\u8BEF\u62A5\u3002${ratio.period ? "\u6821\u671F " + esc(ratio.period) : "\u5C1A\u65E0\u540C\u5468\u671F\u6570\u636E"}</small></div>`;
  }
  const [a, b] = ratio.parts;
  return `<div class="m3-ratio"><div class="m3-ratio-track" role="img" aria-label="\u53CC\u5E97\u5360\u6BD4 ${esc(a.store)} ${a.pct}% / ${esc(b.store)} ${b.pct}%"><i style="width:${a.pct}%"></i><em style="width:${b.pct}%"></em></div><div class="m3-ratio-legend"><span>${esc(a.store.replace("PARTYKING", ""))} <b>${num(a.value)}</b> ${a.pct}%</span><span>${esc(b.store.replace("PARTYKING", ""))} <b>${num(b.value)}</b> ${b.pct}%</span><span class="m3-note">\u540C\u5468\u671F ${esc(ratio.period)} \u771F\u5B9E\u91CD\u7B97</span></div></div>`;
}
function m3Card(title, body, cls = "", headRight = "") {
  return `<section class="m3-glass m3-card ${cls}"><header class="m3-card-head"><h3>${esc(title)}</h3>${headRight}</header>${body}</section>`;
}
function m3PlatformHero(input) {
  const stats = input.stats.map((s) => `<div class="m3-hero-stat"><small>${esc(s.label)}</small><b>${s.value === null ? "\u2014" : num(s.value)}</b></div>`).join("");
  return `<section class="m3-glass m3-hero ${input.tone}"><header><span class="m3-plat-badge">${esc(input.platform)}</span><small>${esc(input.badge)}</small></header><h2>${esc(input.name)}</h2><small class="m3-hero-sub">${esc(input.sub)}</small><div class="m3-hero-stats">${stats}</div>${input.note ? `<small class="m3-note">${esc(input.note)}</small>` : ""}</section>`;
}
function scopeHit(store, platform, ctx) {
  if (!m3InScope(store, ctx.space, ctx.branch)) return false;
  if (ctx.scope?.store && store !== ctx.scope.store) return false;
  if (ctx.scope?.platform && platform !== ctx.scope.platform) return false;
  return true;
}
function inPeriod(day2, ctx) {
  return (!ctx.scope?.from || day2 >= ctx.scope.from) && (!ctx.scope?.to || day2 <= ctx.scope.to);
}
function scopeRecords(ctx) {
  return (ctx.ledger.records ?? []).filter((r) => scopeHit(r.store, r.platform, ctx) && inPeriod(r.day, ctx));
}
function scopeSocial(ctx) {
  return (ctx.ledger.social ?? []).filter((row) => !!row.store && m3InScope(row.store, ctx.space, ctx.branch) && (!ctx.scope?.store || row.store === ctx.scope.store) && inPeriod(row.captured.slice(0, 10), ctx));
}
function colOverview(ctx) {
  const v = ctx.visual;
  const sum = v.summary;
  const stats = `<div class="m3-grid four">` + m3Stat("\u6B21\u6570\u65E5\u62A5\u6E20\u9053", sum.total, "\u4E2A", `\u5B8C\u6574 ${sum.complete} \xB7 \u90E8\u5206 ${sum.partial} \xB7 \u7F3A\u62A5 ${sum.missing}`) + m3Stat("\u4E1A\u52A1\u65E5", null, "", "\u4EE5\u8986\u76D6\u65E5\u5386\u4E3A\u51C6") + m3Stat("\u5B8C\u6574\u7387", sum.total ? Math.round(sum.complete / sum.total * 100) : null, "%", "\u96F6\u503C\u662F\u660E\u786E\u6536\u5230\u7684 0") + m3Stat("\u5F85\u8865\u7F3A\u53E3", sum.missing + sum.partial, "\u4E2A", "\u7F3A\u53E3\u4E0D\u586B 0") + `</div>`;
  const attention = v.attention.length ? `<ul class="m3-lines">${v.attention.filter((a) => {
    const stores = m3ScopeStores(ctx.space, ctx.branch);
    const own = stores.some((st) => a.channel.includes(st)) || ctx.space === "PARTYKING" && ctx.branch === "\u53CC\u5E97\u6982\u89C8" && a.channel.includes("PARTYKING");
    if (!own) return false;
    if (ctx.scope?.store && !a.channel.includes(ctx.scope.store)) return false;
    return true;
  }).slice(0, 6).map((a) => `<li><b>${esc(a.channel)}</b><span>${esc(a.status)} \xB7 ${esc(a.reason)}</span><small>${esc(a.action)}</small></li>`).join("")}</ul>` : `<p class="m3-note">\u5F53\u524D\u65E0\u65B0\u589E\u5F85\u8865\u6E20\u9053\u3002</p>`;
  const scopedRanking = v.ranking.filter((r) => !ctx.scope?.store || r.store === ctx.scope.store);
  const rankRows = scopedRanking.slice(0, 5).map((r) => {
    const pct = v.rankingTotal > 0 ? Math.round(r.value / Math.max(1, v.ranking[0]?.value ?? 1) * 100) : 0;
    return `<div class="m3-rank-row"><span>${esc(r.store)} \xB7 ${num(r.value)}</span><i style="width:${pct}%"></i></div>`;
  }).join("");
  const rank = rankRows ? `<div class="m3-rank">${rankRows}</div>` : m3Empty("\u6682\u65E0\u5DF2\u6536\u6570\u503C", "\u8986\u76D6\u5185\u65E0\u672C\u5468\u671F\u95E8\u5E97\u65E5\u6C47\u603B", "\u56DE\u5230\u539F\u59CB\u56DE\u6267\u6838\u5BF9");
  let dualBlock = "";
  if (ctx.space === "PARTYKING" && ctx.branch === "\u53CC\u5E97\u6982\u89C8") {
    const rows = (ctx.ledger.metrics ?? []).filter((mm) => (mm.store === "PARTYKING\u661F\u60A6\u91CC" || mm.store === "PARTYKING\u949C\u6F6E\u835F") && typeof mm.views === "number").map((mm) => ({ store: mm.store, value: typeof mm.views === "number" ? mm.views : null, day: mm.day }));
    const ratio = m3DualRatio(rows);
    dualBlock = m3Card("\u53CC\u5E97\u540C\u5468\u671F\u5360\u6BD4", m3DonutRing(ratio.parts, ratio.total, ratio.period), "", `<button type="button" class="m3-mini-btn" data-m3-writeoff>\u6838\u9500\u660E\u7EC6</button>`);
  }
  return `<div class="m3-col">` + m3Card(`${sum.day} \u7ECF\u8425\u8986\u76D6`, stats + attention, "wide") + dualBlock + m3Card("\u5355\u65E5\u540C\u53E3\u5F84\u5BF9\u6BD4", rank) + `</div>`;
}
function colTrade(ctx) {
  const rows = (ctx.visual.funnelTrace ?? []).filter((r) => scopeHit(r.location, r.platform, ctx));
  if (!rows.length) return m3Empty("\u5F53\u524D\u8303\u56F4\u6CA1\u6709\u5546\u54C1\u6216\u6295\u653E\u56DE\u6267", "\u9000\u6B3E\u6279\u6B21\u672A\u63A5\u5165,\u4E0D\u586B\u96F6;\u7F3A\u8BBF\u95EE\u5206\u6BCD\u4E0D\u7B97\u652F\u4ED8\u7387", "\u56DE\u5230\u539F\u59CB\u56DE\u6267\u6838\u5BF9");
  const body = rows.map((row) => {
    const rate = row.visitPay.rate === null ? row.visitPay.reason : (row.visitPay.rate * 100).toFixed(1) + "%";
    return `<li class="m3-line m3-tradeline"><b>${esc(row.location + " / " + row.platform + " \xB7 " + row.account + " \xB7 " + row.day)}</b>` + m3FlowLine({ exposure: row.exposure, visits: row.visits, pays: row.pays, writeoff: row.writeoff }) + `<span>\u8BBF\u95EE\u652F\u4ED8 ${esc(rate)}</span><small>${esc(row.refundNote)} \xB7 \u6765\u6E90 ${esc(row.source)} <button type="button" class="m3-mini-btn" data-m3-evidence="${esc(row.location + row.day)}" data-evid-origin="${esc(row.source)}" data-evid-proof="${esc(row.day)} ${esc(row.location)}" data-evid-topic="${esc(row.platform)} ${esc(row.account)}">\u8BC1\u636E\u56DE\u770B</button></small></li>`;
  }).join("");
  const writeoffBtn = `<button type="button" class="m3-mini-btn" data-m3-writeoff>\u6838\u9500\u660E\u7EC6</button>`;
  return m3Card("\u5165\u53E3\u56FE\u66DD\u5149\u8BBF\u95EE \xB7 \u8BBF\u95EE\u652F\u4ED8\u5206\u6BCD", `<ul class="m3-lines">${body}</ul>`, "wide", writeoffBtn);
}
function colAds(ctx) {
  const ads = (ctx.visual.opsDaily?.ads ?? []).filter((a) => a.stores.some((s) => scopeHit(s, a.platform, ctx)));
  if (!ads.length) return m3Empty("\u65E0\u6295\u653E\u65E5\u5EA6\u56DE\u6267", "\u672C\u5730\u63A8/\u63A8\u5E7F\u901A\u8FD1\u56DB\u4E2A\u6708\u5206\u8D26\u53F7\u7F51\u683C\u5F85\u56DE\u6267", "\u4E0D\u505A\u6295\u653E\u5EFA\u8BAE,\u4E0D\u81EA\u52A8\u8C03\u6574\u3001\u6D88\u8D39\u6216\u53D1\u5E03");
  const rows = ads.map((g) => {
    const state = g.windowState === "future" ? "\u8D85\u51FA\u622A\u6B62\u65E5" : g.windowState === "unknown" ? "\u7A97\u53E3\u672A\u5B9A\u4F4D" : g.windowState === "inside" ? "\u7A97\u53E3\u5185" : "\u7A97\u53E3\u5916";
    const todos = g.todos.length ? `<small class="m3-warn">${esc(g.todos.join("\uFF1B"))}</small>` : "";
    return `<li class="m3-line"><b>${esc(g.storeLabel)} / ${esc(g.platform)} \xB7 ${esc(g.account)}</b><span>${esc(state)} \xB7 \u6700\u8FD1\u6D3B\u8DC3 ${esc(g.latestActive || "\u672A\u77E5")} \xB7 \u65E5\u5EA6 ${g.observedDays}/${g.points.length}</span><small>\u7F3A\u5931\u4FDD\u6301\u7A7A\u503C\u4E0D\u586B 0${g.sharedAccount ? " \xB7 \u5171\u4EAB\u8D26\u53F7\u5408\u8BA1\u4E0D\u5206\u644A" : ""}</small>${todos}</li>`;
  }).join("");
  return m3Card("\u6295\u653E\u65E5\u5EA6 \xB7 \u5206\u8D26\u53F7\u7F51\u683C", `<ul class="m3-lines">${rows}</ul>`, "wide");
}
function colLive(ctx) {
  const lives = (ctx.visual.opsDaily?.live ?? []).filter((l) => scopeHit(l.store, l.platform, ctx));
  const rows = lives.map((l) => `<li class="m3-line m3-liveline"><b>${esc(l.store)} / ${esc(l.platform)} \xB7 \u76F4\u64AD</b>` + m3LiveFunnel({ store: l.store, platform: l.platform, observedDays: l.observedDays, totalDays: l.points.length, unknownStateDays: l.unknownStateDays, metricGapDays: l.metricGapDays, todos: l.todos }) + `</li>`).join("");
  const liveRecords = scopeRecords(ctx).filter((r) => r.kind === "\u76F4\u64AD");
  const latest = [...liveRecords].sort((a, b) => b.day.localeCompare(a.day) || b.captured.localeCompare(a.captured))[0];
  const n = latest && latest.kind === "\u76F4\u64AD" ? latest.numbers : [];
  const funnelLayers = [
    { label: "\u76F4\u64AD\u66DD\u5149", value: null },
    { label: "\u8FDB\u5165\u76F4\u64AD\u95F4", value: typeof n[1] === "number" ? n[1] : null },
    { label: "\u5546\u54C1\u66DD\u5149", value: null },
    { label: "\u5546\u54C1\u70B9\u51FB", value: null },
    { label: "\u6210\u4EA4", value: null }
  ];
  const otherDims = latest && latest.kind === "\u76F4\u64AD" ? [
    ["\u9884\u70ED\u66DD\u5149", n[0], "\u6B21"],
    ["\u5E73\u5747\u505C\u7559", n[2], "\u79D2"],
    ["\u5546\u54C1\u70B9\u51FB\u6B21\u6570", n[3], "\u6B21"],
    ["\u8BA2\u5355\u6570", n[4], "\u5355"],
    ["\u5207\u7247", n[5], "\u6761"]
  ].filter(([, v]) => typeof v === "number") : [];
  const otherDimsHtml = otherDims.length ? `<div class="m3-otherdims"><small>\u540C\u573A\u5176\u4ED6\u53E3\u5F84(\u6309\u539F\u540D\u53E6\u5217,\u4E0D\u8BA1\u5165\u4EBA\u6570\u6F0F\u6597):</small>${otherDims.map(([label, v, unit]) => `<span class="m3-segitem">${esc(label)} <b>${v.toLocaleString("zh-CN")}</b> ${esc(unit)}</span>`).join("")}</div>` : "";
  const tableRows = ["\u6574\u573A\u7D2F\u8BA1\u770B\u64AD\u4EBA\u6570", "\u5C0F\u65F6\u770B\u64AD\u6B21\u6570", "\u5C0F\u65F6\u81EA\u7136\u770B\u64AD\u6B21\u6570", "\u5C0F\u65F6\u5546\u4E1A\u770B\u64AD\u6B21\u6570"].map((label) => ({ label, current: null, avg: null }));
  const compare = m3LiveFlowCompare({
    period: latest ? `${esc(latest.day)} \u573A\u6B21` : "\u6682\u65E0\u573A\u6B21\u56DE\u6267",
    tableRows,
    funnel: funnelLayers,
    tableSource: "\u6765\u6E90:\u6D41\u91CF\u9875 \xB7 \u5F85\u63A5\u5165",
    funnelSource: latest ? `\u6765\u5BA2\u76F4\u64AD\u573A\u6B21\u56DE\u6267 ${esc(latest.proof || "\u51ED\u8BC1\u5F85\u6838")}` : "\u65E0\u573A\u6B21\u56DE\u6267"
  }) + otherDimsHtml;
  if (!lives.length && !latest) return compare + m3Empty("\u76F4\u64AD\u573A\u6B21\u56DE\u6267\u5F85\u63A5\u5165", "\u6765\u6E90:\u6D41\u91CF\u9875 / \u672C\u573A\u6982\u89C8 \xB7 \u5F85\u63A5\u5165", "\u573A\u6B21\u56DE\u6267\u63A5\u5165\u540E\u81EA\u52A8\u5448\u73B0");
  return compare + (rows ? m3Card("\u76F4\u64AD\u573A\u6B21 \xB7 \u65E5\u5EA6\u4E8B\u5B9E", `<ul class="m3-lines">${rows}</ul>`, "wide") : "");
}
function colContent(ctx) {
  const social = scopeSocial(ctx);
  const net = ctx.contentNet ?? "\u53CC\u5E73\u53F0";
  const netOpts = ["\u53CC\u5E73\u53F0", "\u6296\u97F3", "\u5C0F\u7EA2\u4E66", "\u7F8E\u56E2", "\u89C6\u9891\u53F7"];
  const netSeg = `<div class="m3-scope"><div class="m3-source">${esc(ctx.space)} \xB7 \u5185\u5BB9\u5206\u6790<small>\u6837\u672C\u5206\u6BB5\u6309\u91C7\u96C6\u65E5,\u7EDF\u8BA1\u671F\u4EE5\u56DE\u6267\u4E3A\u51C6</small></div><div class="m3-seg" role="group" aria-label="\u5E73\u53F0\u5B50\u6BB5">${netOpts.map((n) => `<button type="button" class="${n === net ? "selected" : ""}" data-m3-contentnet="${esc(n)}">${esc(n)}</button>`).join("")}</div></div>`;
  if (!social.length) {
    return netSeg + m3Empty("\u65E0\u793E\u5A92\u4F5C\u54C1\u5185\u5BB9", "\u516C\u5F00\u4E3B\u9875/\u521B\u4F5C\u8005\u540E\u53F0\u4F5C\u54C1\u5F85\u91C7\u96C6\u63A5\u5165", "\u5206\u6E05\u516C\u5F00\u4E3B\u9875\u3001\u521B\u4F5C\u8005\u540E\u53F0\u3001\u6765\u5BA2\u3001\u76F4\u64AD\u4E13\u4E1A\u7248\u3001\u7F8E\u56E2\u7ECF\u8425\u5B9D\u548C\u70B9\u8BC4");
  }
  const growth = socialGrowth(social);
  const byPlatform = /* @__PURE__ */ new Map();
  for (const s of social) {
    const list = byPlatform.get(s.platform) ?? [];
    list.push(s);
    byPlatform.set(s.platform, list);
  }
  const platforms = net === "\u53CC\u5E73\u53F0" ? [...byPlatform.keys()] : byPlatform.has(net) ? [net] : [];
  if (net !== "\u53CC\u5E73\u53F0" && !platforms.length) {
    return netSeg + m3Empty(`${net} \u65E0\u672C\u5E97\u4F5C\u54C1\u6837\u672C`, "\u8BE5\u5E73\u53F0\u516C\u5F00\u4E3B\u9875/\u540E\u53F0\u4F5C\u54C1\u5F85\u91C7\u96C6", "\u5176\u4ED6\u5E73\u53F0\u6837\u672C\u5207\u56DE\u53CC\u5E73\u53F0\u67E5\u770B");
  }
  const heroCards = platforms.map((platform, i) => {
    const rows = byPlatform.get(platform) ?? [];
    const sum = (pick) => {
      const vals = rows.map(pick).filter((v) => v !== null);
      return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
    };
    const works = new Set(rows.map((r) => r.id)).size;
    const sampleDays = [...new Set(rows.map((r) => r.captured))].sort();
    const period = sampleDays.length > 1 ? `${sampleDays[0].slice(5)} \u2192 ${sampleDays[sampleDays.length - 1].slice(5)}` : sampleDays[0] ?? "\u5F85\u6838";
    return m3WaveHero({
      platform,
      title: `${ctx.space} \xB7 ${platform}`,
      sub: `\u4F5C\u54C1 ${works} \u4EF6\u6837\u672C`,
      source: rows[0]?.origin ?? "\u5F85\u6838",
      period,
      metrics: [
        { label: "\u4F5C\u54C1\u6837\u672C", value: works, unit: "\u4EF6", note: "\u6309\u4F5C\u54C1\u7F16\u53F7\u53BB\u91CD" },
        { label: "\u70B9\u8D5E\u5408\u8BA1", value: sum((r) => r.likes), note: "\u2014 \u4E3A\u9875\u9762\u672A\u663E\u793A" },
        { label: "\u6536\u85CF\u5408\u8BA1", value: sum((r) => r.saves) },
        { label: "\u8BC4\u8BBA\u5408\u8BA1", value: sum((r) => r.comments) }
      ],
      tone: i % 2 ? "berry" : "aqua"
    });
  }).join("");
  const duo = platforms.map((platform) => {
    const rows = [...byPlatform.get(platform) ?? []].sort((a, b) => b.published.localeCompare(a.published)).slice(0, 8);
    const body = `<table class="m3-table"><thead><tr><th>\u4F5C\u54C1\u4E3B\u9898</th><th>\u53D1\u5E03</th><th>\u70B9\u8D5E</th><th>\u6536\u85CF</th><th>\u8BC4\u8BBA</th><th></th></tr></thead><tbody>` + rows.map((r) => m3WorkRow(r)).join("") + `</tbody></table>`;
    return m3Card(`${platform} \xB7 \u516C\u5F00\u4F5C\u54C1`, body, "half", `<small>\u6837\u672C ${rows.length} \u6761 \xB7 ${esc(rows[0]?.origin ?? "")}</small>`);
  }).join("");
  const segs = /* @__PURE__ */ new Map();
  for (const s of social) segs.set(s.captured, (segs.get(s.captured) ?? 0) + 1);
  const segRows = [...segs.entries()].sort().map(([day2, n]) => `<span class="m3-segitem"><b>${esc(day2.slice(5))}</b> ${n} \u6761</span>`).join("");
  const segBlock = m3Card("\u6837\u672C\u5206\u6BB5", `<div class="m3-segitems">${segRows}</div><small class="m3-note">\u6309\u91C7\u96C6\u65E5\u5206\u6BB5;\u91CD\u590D\u4E0E\u540C\u65E5\u66F4\u6B63\u53EA\u8BA1\u4E00\u6B21,\u51C0\u589E\u4EE5 growth \u4E3A\u51C6</small>`);
  const growthLines = growth.slice(0, 6).map((g) => `<li class="m3-line"><b>${esc(g.platform)} \xB7 ${esc(g.id)}</b><span>${esc(g.text)}</span><small>\u6837\u672C ${g.samples} \xB7 ${esc(g.status)}</small></li>`).join("");
  const analysisCount = analyzeSocial(social).length;
  return `<div class="m3-col">${netSeg}<div class="m3-duo">${heroCards}</div><div class="m3-duo">${duo}</div>${segBlock}` + (growthLines ? m3Card("\u4F5C\u54C1\u589E\u957F\u56DE\u770B", `<ul class="m3-lines">${growthLines}</ul>`, "wide") : "") + `<small class="m3-note">\u5DF2\u5206\u6790\u4F5C\u54C1 ${analysisCount} \u6761;\u521B\u4F5C\u8D26\u53F7\u6570\u636E\u4E0D\u8BA1\u5165\u95E8\u5E97\u7ECF\u8425;\u516C\u5F00\u4E3B\u9875\u4E0E\u540E\u53F0\u53E3\u5F84\u5206\u5217\u3002\u672A\u63A5\u5B57\u6BB5:\u7C89\u4E1D\u6570\u3001\u51C0\u589E\u3001\u66DD\u5149\u3001\u4E3B\u9875\u8BBF\u95EE\u2014\u2014\u5F85\u6570\u636E\u6E90\u3002</small></div>`;
}
function colReviews(ctx) {
  const reviews = scopeRecords(ctx).filter((r) => r.kind === "\u8BC4\u4EF7");
  if (!reviews.length) return m3Empty("\u65E0\u8BC4\u4EF7\u56DE\u6267", "\u661F\u7EA7\u5206\u5E03\u4E0E\u5DEE\u8BC4\u8BC9\u6C42\u5F85\u56DE\u6267\u63A5\u5165", "\u8BC4\u4EF7\u53E3\u5F84\u4EE5\u6765\u5BA2/\u70B9\u8BC4\u539F\u59CB\u9875\u4E3A\u51C6");
  const rows = reviews.slice(0, 8).map((r) => {
    const detail = r.kind === "\u8BC4\u4EF7" ? `${r.stars} \u661F${r.issue ? " \xB7 \u8BC9\u6C42 " + r.issue : ""}` : "\u5DF2\u6536\u5F55";
    return `<li class="m3-line"><b>${esc(r.store)} / ${esc(r.platform)} \xB7 ${esc(r.day)}</b><span>${esc(detail)}</span><small>\u6765\u6E90 ${esc(r.proof || "\u672A\u6CE8\u660E")}</small></li>`;
  }).join("");
  return m3Card("\u8BC4\u4EF7\u53E3\u7891 \xB7 \u539F\u59CB\u56DE\u6267", `<ul class="m3-lines">${rows}</ul>`, "wide");
}
function colCustomers(ctx) {
  const days = ctx.visual.peopleDays ?? [];
  const rows = days.slice(0, 7).map((d) => {
    const entries = d.entries.filter((e) => m3InScope(e.store, ctx.space, ctx.branch));
    if (!entries.length) return "";
    return `<li class="m3-line"><b>${esc(d.day)}</b><span>${entries.map((e) => `${esc(e.store)}/${esc(e.platform)} ${e.status}`).join(" \xB7 ")}</span><small>\u4EBA\u6570\u4E0E\u6B21\u6570\u5206\u5217,\u4E0D\u53BB\u91CD\u4E0D\u63A8\u7B97</small></li>`;
  }).filter(Boolean).join("");
  if (!rows) return m3Empty("\u4EBA\u6570\u65E5\u62A5\u5F85\u63A5\u5165", "\u66DD\u5149\u4EBA\u6570/\u65B0\u589E\u6536\u85CF/\u65B0\u589E\u8BC4\u4EF7\u6309\u6E20\u9053\u5206\u5217", "\u6765\u6E90:\u4EBA\u6570\u65E5\u62A5 \xB7 \u5F85\u63A5\u5165");
  return m3Card("\u987E\u5BA2\u8D44\u4EA7 \xB7 \u4EBA\u6570\u65E5\u62A5", `<ul class="m3-lines">${rows}</ul>`, "wide");
}
function colCompete(ctx) {
  const samples = ctx.ledger.competitorSamples ?? [];
  if (!samples.length) return m3Empty("\u65E0\u7ADE\u54C1\u6837\u672C", "\u7ADE\u54C1\u8FFD\u8E2A\u6837\u672C\u5F85\u63A5\u5165", "\u6765\u6E90:\u7ADE\u54C1\u8FFD\u8E2A \xB7 \u5F85\u63A5\u5165");
  const rows = samples.slice(0, 6).map((s) => `<li class="m3-line"><b>${esc(s.name ?? "\u7ADE\u54C1")}</b><span>${esc(s.day ?? "")}</span><small>\u6837\u672C\u5DF2\u6536\u5F55</small></li>`).join("");
  return m3Card("\u884C\u4E1A\u7ADE\u4E89 \xB7 \u6837\u672C\u56DE\u770B", `<ul class="m3-lines">${rows}</ul>`, "wide");
}
function colTraffic(ctx) {
  const posts = ctx.visual.postPerformance?.groups ?? [];
  if (!posts.length) return m3Empty("\u6D41\u91CF\u6765\u6E90\u5F85\u63A5\u5165", "\u5165\u53E3\u5206\u5E03\u4E0E\u5E73\u53F0\u5206\u6D41\u53E3\u5F84\u5F85\u6570\u636E\u6E90", "\u6765\u6E90:\u6D41\u91CF\u6765\u6E90 \xB7 \u5F85\u63A5\u5165");
  const rows = posts.slice(0, 6).map((p) => `<li class="m3-line"><b>${esc(p.platform)}</b><span>\u66DD\u5149 ${num(p.views)}</span><small>\u6309\u5DF2\u6536\u53E3\u5F84,\u4E0D\u63A8\u7B97</small></li>`).join("");
  return m3Card("\u6D41\u91CF\u6765\u6E90 \xB7 \u5E73\u53F0\u5206\u5217", `<ul class="m3-lines">${rows}</ul>`, "wide");
}
function colSearch(ctx) {
  return m3Empty(`${ctx.space} \u641C\u7D22\u5206\u6790\u5F85\u63A5\u5165`, "\u641C\u7D22\u8BCD/\u8054\u60F3\u8BCD/\u5206\u7C7B\u70ED\u641C\u6570\u636E\u6E90\u672A\u63A5\u5165\u672C\u673A", "\u6765\u6E90:\u641C\u7D22\u8BCD/\u70ED\u641C \xB7 \u5F85\u63A5\u5165");
}
function colActionReview(ctx) {
  const v = ctx.visual;
  const todos = (v.opsDaily?.ads ?? []).flatMap((a) => a.todos).slice(0, 6);
  const attention = v.attention.slice(0, 4).map((a) => `${a.channel} \xB7 ${a.reason}`);
  const lines = [...attention, ...todos];
  if (!lines.length) return m3Empty("\u6682\u65E0\u5F85\u529E\u590D\u76D8\u9879", "\u884C\u52A8\u590D\u76D8\u4EE5\u771F\u5B9E\u5F85\u529E\u4E0E\u6388\u6743\u56DE\u8BFB\u4E3A\u51C6", "\u590D\u76D8\u4E0D\u8865\u5199\u4E0D\u865A\u6784\u52A8\u4F5C");
  return m3Card("\u884C\u52A8\u590D\u76D8 \xB7 \u5F85\u529E\u4E0E\u53E3\u5F84", `<ul class="m3-lines">${lines.map((l) => `<li class="m3-line"><span>${esc(l)}</span></li>`).join("")}</ul>`, "wide");
}
function colProSpace(ctx) {
  const tab = ctx.proTab ?? "";
  if (ctx.space === "\u793E\u5A92\u89C2\u5BDF") {
    const social = ctx.ledger.social ?? [];
    if (tab === "\u641C\u7D22\u89C2\u5BDF" || tab === "") {
      const rows = [...social].sort((a, b) => b.published.localeCompare(a.published)).slice(0, 10);
      if (!rows.length) return m3Empty("\u793E\u5A92\u89C2\u5BDF\u5F85\u63A5\u5165", "\u8DE8\u5E97\u4F5C\u54C1/\u8BC4\u8BBA\u89C2\u5BDF\u6837\u672C\u5F85\u91C7\u96C6", "\u672A\u63A5\u5B57\u6BB5:\u8BC4\u8BBA\u5206\u7C7B\u3001\u9700\u6C42\u6458\u8981\u3001\u641C\u7D22\u70ED\u8BCD");
      const body = `<table class="m3-table"><thead><tr><th>\u4F5C\u54C1\u4E3B\u9898</th><th>\u5E73\u53F0</th><th>\u53D1\u5E03</th><th>\u70B9\u8D5E</th><th></th></tr></thead><tbody>` + rows.map((r) => `<tr><td>${esc(r.topic || r.title || r.id)}</td><td>${esc(r.platform)}</td><td>${esc(r.published.slice(5, 10))}</td><td>${r.likes === null ? "\u2014" : r.likes}</td><td><button type="button" class="m3-mini-btn" data-m3-evidence="${esc(r.id)}" data-evid-origin="${esc(r.origin)}" data-evid-proof="${esc(r.proof)}" data-evid-topic="${esc(r.topic || r.title)}">\u6765\u6E90</button></td></tr>`).join("") + `</tbody></table>`;
      return m3Card("\u8DE8\u5E97\u4F5C\u54C1\u89C2\u5BDF", body, "wide", `<small>\u771F\u5B9E\u6837\u672C ${rows.length} \u6761 \xB7 \u70B9\u51FB\u6765\u6E90\u770B\u51ED\u8BC1</small>`);
    }
    if (tab === "\u7075\u611F\u6458\u5F55") {
      const demands = social.filter((s) => s.demand?.summary).slice(0, 6);
      if (!demands.length) return m3Empty("\u7075\u611F\u6458\u5F55\u5F85\u6837\u672C", "\u8BC4\u8BBA\u9700\u6C42\u6458\u5F55\u968F\u91C7\u96C6\u5165\u5E93\u540E\u5728\u6B64\u53EF\u8BFB", "\u672A\u63A5\u5B57\u6BB5:\u8BC4\u8BBA\u5206\u7C7B\u81EA\u52A8\u5F52\u7EB3");
      return m3Card("\u7075\u611F\u6458\u5F55", `<ul class="m3-lines">${demands.map((d) => `<li class="m3-line"><b>${esc(d.topic)}</b><span>${esc(d.demand?.summary ?? "")}</span><small>${esc(d.demand?.category ?? "")} \xB7 \u51ED\u8BC1 ${esc(d.demand?.proof ?? "\u5F85\u6838")}</small></li>`).join("")}</ul>`, "wide");
    }
    if (tab === "\u5386\u53F2\u56DE\u770B") {
      const days = [...new Set(social.map((s) => s.captured))].sort();
      return m3Card("\u91C7\u96C6\u5386\u53F2", `<div class="m3-segitems">${days.map((d) => `<span class="m3-segitem"><b>${esc(d.slice(5))}</b> ${social.filter((s) => s.captured === d).length} \u6761</span>`).join("") || "\u2014"}</div>`, "wide");
    }
    return m3Empty("\u95E8\u5E97\u4F5C\u54C1\u89C6\u56FE", "\u6309\u95E8\u5E97\u7A7A\u95F4\u56DE\u5207\u67E5\u770B\u5404\u5E97\u5185\u5BB9\u5206\u6790", "\u793E\u5A92\u89C2\u5BDF\u4E3A\u8DE8\u5E97\u6C47\u603B\u53E3\u5F84");
  }
  if (ctx.space === "\u7ADE\u54C1\u8FFD\u8E2A") {
    const samples = ctx.ledger.competitorSamples ?? [];
    const reviews = ctx.ledger.competitorReviews ?? [];
    if (!samples.length && !reviews.length) return m3Empty("\u7ADE\u54C1\u6837\u672C\u5F85\u63A5\u5165", "\u540C\u5E97\u8DE8\u5E73\u53F0/\u4EF7\u683C\u5E26/\u8BC4\u4EF7\u89C2\u5BDF\u6837\u672C\u5F85\u771F\u673A\u91C7\u96C6", "\u672A\u63A5\u5B57\u6BB5:\u7ADE\u54C1\u9500\u91CF\u3001\u8BC4\u5206\u5206\u5E03\u3001\u83DC\u5355\u7ED3\u6784");
    const rows = samples.slice(0, 8).map((s) => {
      const rec = s;
      return `<li class="m3-line"><b>${esc(String(rec.name ?? rec.competitor ?? "\u7ADE\u54C1\u6837\u672C"))}</b><span>${esc(String(rec.day ?? ""))}</span><small>${esc(String(rec.proof ?? rec.origin ?? "\u51ED\u8BC1\u5F85\u6838"))}</small></li>`;
    }).join("");
    return m3Card("\u7ADE\u54C1\u6837\u672C\u56DE\u770B", `<ul class="m3-lines">${rows}</ul><small class="m3-note">\u6837\u672C ${samples.length} \xB7 \u8BC4\u4EF7 ${reviews.length} \xB7 \u7ADE\u54C1\u53E3\u5F84\u4E0E\u81EA\u8425\u5206\u5217\u4E0D\u6DF7\u7B97</small>`, "wide");
  }
  if (ctx.space === "\u70ED\u70B9\u9009\u9898") {
    const analysis = analyzeSocial(ctx.ledger.social ?? []);
    const cands = analysis.filter((a) => a.idea).slice(0, 6);
    if (!cands.length) return m3Empty("\u70ED\u70B9\u9009\u9898\u5F85\u6837\u672C", "\u884C\u4E1A\u70ED\u95E8\u8BDD\u9898\u6570\u636E\u6E90\u672A\u63A5\u5165;\u672C\u5E97\u5019\u9009\u968F\u4F5C\u54C1\u9700\u6C42\u884D\u751F", "\u672A\u63A5\u5B57\u6BB5:\u884C\u4E1A\u70ED\u95E8\u8BDD\u9898\u6F5C\u529B\u503C\u3001\u64AD\u653E\u91CF\u3001\u6295\u7A3F\u6570");
    return m3Card("\u672C\u5E97\u5019\u9009\u9009\u9898", `<ul class="m3-lines">${cands.map((a2) => `<li class="m3-line"><b>${esc(a2.idea)}</b><span>${esc(a2.detail)}</span><small>\u8BC1\u636E ${esc(a2.evidence.slice(0, 60))}</small></li>`).join("")}</ul>`, "wide");
  }
  if (ctx.space === "\u7D20\u6750\u4E0E\u5B9E\u9A8C") {
    const assets = ctx.ledger.assets ?? [];
    if (!assets.length) return m3Empty("\u7D20\u6750\u5E93\u4E3A\u7A7A", "\u4EA4\u4ED8\u4EF6\u767B\u8BB0\u540E\u5728\u6B64\u6309\u6307\u7EB9\u56DE\u8BFB", "\u672A\u63A5\u5B57\u6BB5:\u5B9E\u9A8C\u5206\u7EC4\u3001\u7248\u672C\u5BF9\u6BD4\u3001\u6295\u653E\u8054\u52A8");
    return m3Card("\u7D20\u6750\u5E93", `<ul class="m3-lines">${assets.slice(0, 8).map((a) => `<li class="m3-line"><b>${esc(a.name)}</b><span>${a.file ? a.file.bytes + " \u5B57\u8282" : "\u6587\u672C\u8D44\u4EA7"}</span><small>${a.file ? "\u6307\u7EB9 " + esc(a.file.hash.slice(0, 16)) + "\u2026" : esc(a.kind) + " \xB7 v" + a.version}</small></li>`).join("")}</ul>`, "wide");
  }
  if (ctx.space === "\u884C\u4E1A\u96F7\u8FBE") {
    return m3Empty("\u884C\u4E1A\u96F7\u8FBE\u5F85\u6570\u636E\u6E90", "\u516C\u5F00\u6837\u672C/\u6D88\u8D39\u8D8B\u52BF/\u5546\u5708\u89C2\u5BDF\u9700\u5916\u90E8\u91C7\u96C6\u6E90,\u672C\u673A\u672A\u63A5\u5165", "\u672A\u63A5\u5B57\u6BB5:\u884C\u4E1A\u70ED\u95E8\u3001\u5546\u5708\u4EF7\u683C\u5E26\u3001\u6D88\u8D39\u8D8B\u52BF\u6307\u6570");
  }
  return m3Empty(String(ctx.space), "\u6570\u636E\u6E90\u5F85\u63A5\u5165", "\u5F85\u63A5\u5165");
}
function colCreative(ctx) {
  const col = ctx.creativeColumn ?? "\u521B\u4F5C\u4E3B\u9875";
  const creative = (ctx.ledger.social ?? []).filter((s) => /创作|半个同事|creator/i.test(s.origin));
  const note = `<small class="m3-note">\u521B\u4F5C\u8D26\u53F7\u6570\u636E\u5355\u5217,\u7EDD\u4E0D\u53EF\u7B97\u5230\u95E8\u5E97;\u516C\u5F00\u4E3B\u9875/\u521B\u4F5C\u8005\u540E\u53F0/\u6765\u5BA2/\u76F4\u64AD\u4E13\u4E1A\u7248/\u7F8E\u56E2\u7ECF\u8425\u5B9D/\u70B9\u8BC4\u5206\u6E05\u3002</small>`;
  if (col === "\u5168\u90E8\u4F5C\u54C1") {
    if (!creative.length) return m3Empty("\u521B\u4F5C\u8D26\u53F7\u4F5C\u54C1\u5F85\u63A5\u5165", "\u521B\u4F5C\u8D26\u53F7\u540E\u53F0/\u516C\u5F00\u4E3B\u9875\u4F5C\u54C1\u91C7\u96C6\u540E\u5728\u6B64\u5355\u5217", "\u672A\u63A5\u5B57\u6BB5:\u521B\u4F5C\u8D26\u53F7\u66DD\u5149\u3001\u64AD\u653E\u5B8C\u6210\u7387\u3001\u4E3B\u9875\u8BBF\u95EE") + note;
    return m3Card("\u521B\u4F5C\u8D26\u53F7 \xB7 \u5168\u90E8\u4F5C\u54C1", `<table class="m3-table"><thead><tr><th>\u4E3B\u9898</th><th>\u5E73\u53F0</th><th>\u53D1\u5E03</th><th>\u70B9\u8D5E</th></tr></thead><tbody>${creative.map((r) => `<tr><td>${esc(r.topic)}</td><td>${esc(r.platform)}</td><td>${esc(r.published.slice(5, 10))}</td><td>${r.likes === null ? "\u2014" : r.likes}</td></tr>`).join("")}</tbody></table>`, "wide") + note;
  }
  if (col === "\u9009\u9898\u7075\u611F") {
    const ideas = analyzeSocial(ctx.ledger.social ?? []).filter((a) => a.idea).slice(0, 5);
    if (!ideas.length) return m3Empty("\u9009\u9898\u7075\u611F\u5F85\u6837\u672C", "\u9700\u6C42\u6458\u5F55\u884D\u751F\u5019\u9009\u968F\u91C7\u96C6\u5165\u5E93\u53EF\u8BFB", "") + note;
    return m3Card("\u9009\u9898\u7075\u611F", `<ul class="m3-lines">${ideas.map((i) => `<li class="m3-line"><b>${esc(i.idea)}</b><small>${esc(i.evidence.slice(0, 50))}</small></li>`).join("")}</ul>`, "wide") + note;
  }
  const fields = {
    \u521B\u4F5C\u4E3B\u9875: ["\u521B\u4F5C\u4E3B\u9875\u6570\u636E\u5F85\u63A5\u5165", "\u7C89\u4E1D\u6570/\u83B7\u8D5E/\u51C0\u589E/\u66DD\u5149/\u4E3B\u9875\u8BBF\u95EE\u2014\u2014\u516C\u5F00\u4E3B\u9875\u4E0E\u521B\u4F5C\u8005\u540E\u53F0\u4E24\u79CD\u53E3\u5F84\u5F85\u63A5\u5165"],
    \u6296\u97F3\u4F5C\u54C1: ["\u6296\u97F3\u521B\u4F5C\u4F5C\u54C1\u5F85\u63A5\u5165", "\u64AD\u653E/\u5B8C\u64AD/\u70B9\u8D5E/\u5206\u4EAB/\u8BC4\u8BBA/\u6536\u85CF\u516D\u6307\u6807\u5F85\u521B\u4F5C\u8005\u540E\u53F0\u63A5\u5165"],
    \u5C0F\u7EA2\u4E66\u7B14\u8BB0: ["\u5C0F\u7EA2\u4E66\u7B14\u8BB0\u5F85\u63A5\u5165", "\u66DD\u5149/\u89C2\u770B/\u89C2\u770B\u66DD\u5149\u6BD4/\u4E3B\u9875\u8BBF\u5BA2\u2014\u2014\u516C\u5F00\u9875\u53E3\u5F84\u5F85\u63A5\u5165"],
    \u7C89\u4E1D\u8D44\u4EA7: ["\u7C89\u4E1D\u8D44\u4EA7\u5F85\u63A5\u5165", "\u7C89\u4E1D\u89C4\u6A21/\u51C0\u589E/\u753B\u50CF\u2014\u2014\u6765\u6E90:\u521B\u4F5C\u8005\u540E\u53F0 \xB7 \u5F85\u63A5\u5165"],
    \u76F4\u64AD\u8BB0\u5F55: ["\u521B\u4F5C\u76F4\u64AD\u8BB0\u5F55\u5F85\u63A5\u5165", "\u573A\u6B21/\u89C2\u4F17/\u4E92\u52A8\u2014\u2014\u4E0E\u95E8\u5E97\u76F4\u64AD\u53E3\u5F84\u5206\u5217"],
    \u6536\u5165\u660E\u7EC6: ["\u6536\u5165\u660E\u7EC6\u5F85\u63A5\u5165", "\u521B\u4F5C\u6536\u5165\u5C5E\u4E8E\u521B\u4F5C\u8D26\u53F7,\u7EDD\u4E0D\u5230\u95E8\u5E97\u53F0\u8D26"]
  };
  const [what, why] = fields[col] ?? ["\u680F\u76EE\u5F85\u63A5\u5165", "\u6570\u636E\u6E90\u5F85\u63A5\u5165"];
  return m3Empty(what, why, "\u4FDD\u7559\u53EF\u8BFB\u7ED3\u6784,\u63A5\u5165\u5373\u6D3B") + note;
}
function m3RenderColumn(column, ctx) {
  if (ctx.space === "\u534A\u4E2A\u540C\u4E8B") return colCreative(ctx);
  if (!["\u82CF\u676D\u6C47", "\u6C5F\u5357\u516C\u793E", "\u6D77\u5C7F\u5B63", "\u829D\u5C0F\u5B98", "PARTYKING"].includes(ctx.space)) return colProSpace(ctx);
  switch (column) {
    case "\u7ECF\u8425\u6982\u89C8":
      return colOverview(ctx);
    case "\u6D41\u91CF\u6765\u6E90":
      return colTraffic(ctx);
    case "\u641C\u7D22\u5206\u6790":
      return colSearch(ctx);
    case "\u5546\u54C1\u4EA4\u6613":
      return colTrade(ctx);
    case "\u6295\u653E\u8425\u9500":
      return colAds(ctx);
    case "\u76F4\u64AD\u5927\u5C4F":
      return colLive(ctx);
    case "\u5185\u5BB9\u5206\u6790":
      return colContent(ctx);
    case "\u8BC4\u4EF7\u53E3\u7891":
      return colReviews(ctx);
    case "\u987E\u5BA2\u8D44\u4EA7":
      return colCustomers(ctx);
    case "\u884C\u4E1A\u7ADE\u4E89":
      return colCompete(ctx);
    case "\u884C\u52A8\u590D\u76D8":
      return colActionReview(ctx);
    default:
      return m3Empty("\u680F\u76EE\u5F85\u63A5\u5165", "\u8BE5\u680F\u76EE\u6570\u636E\u6E90\u5F85\u63A5\u5165");
  }
}
function m3PlatformOptions(ctx) {
  const platforms = /* @__PURE__ */ new Set();
  for (const m of ctx.ledger.metrics ?? []) if (m3InScope(m.store, ctx.space, ctx.branch) && m.platform) platforms.add(m.platform);
  for (const r of ctx.ledger.records ?? []) if (m3InScope(r.store, ctx.space, ctx.branch) && r.platform) platforms.add(r.platform);
  const list = [...platforms].filter(Boolean);
  if (!list.length) return [];
  return list.length > 1 ? ["\u53CC\u5E73\u53F0", ...list] : list;
}
function m3FindTargets(query) {
  const q = query.trim().toLowerCase();
  const spaces = ["space"];
  void spaces;
  const out = [];
  const all = [
    ...["\u82CF\u676D\u6C47", "\u6C5F\u5357\u516C\u793E", "\u6D77\u5C7F\u5B63", "\u829D\u5C0F\u5B98", "PARTYKING", "\u793E\u5A92\u89C2\u5BDF", "\u7ADE\u54C1\u8FFD\u8E2A", "\u884C\u4E1A\u96F7\u8FBE", "\u70ED\u70B9\u9009\u9898", "\u7D20\u6750\u4E0E\u5B9E\u9A8C", "\u534A\u4E2A\u540C\u4E8B"].map((s) => ({ label: s, kind: "space", value: s })),
    ...M3_COLUMNS.map((col) => ({ label: col, kind: "column", value: col })),
    { label: "\u661F\u60A6\u91CC", kind: "branch", value: "\u661F\u60A6\u91CC" },
    { label: "\u949C\u6F6E\u835F", kind: "branch", value: "\u949C\u6F6E\u835F" }
  ];
  for (const item of all) if (!q || item.label.toLowerCase().includes(q)) out.push(item);
  return out;
}
function m3DigestContent(ctx) {
  const v = ctx.visual;
  const lines = [];
  const byStore = /* @__PURE__ */ new Map();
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
  if (!byStore.size) return `<p class="m3-note">\u5F53\u524D\u65E0\u5F85\u529E\u6458\u8981\u2014\u2014\u5404\u5E97\u56DE\u6267\u65E0\u65B0\u589E\u7F3A\u53E3\u3002\u7EDF\u8BA1\u671F\u4EE5\u5404\u56DE\u6267\u4E3A\u51C6\u3002</p>`;
  for (const [store, items] of byStore) {
    lines.push(`<li class="m3-line"><b>${esc(store)}</b><span>${esc(items.slice(0, 2).join(" \xB7 "))}</span><small>\u5F85\u529E ${items.length} \u9879 \xB7 \u4EE5\u539F\u59CB\u56DE\u6267\u4E3A\u51C6</small></li>`);
  }
  return `<small>\u7ECF\u8425\u6458\u8981 \xB7 \u6765\u6E90\u672C\u673A\u56DE\u6267\u5B9E\u65F6\u6D3E\u751F,\u975E\u5B9A\u65F6\u64AD\u62A5</small><ul class="m3-lines">${lines.join("")}</ul>`;
}
function m3PlatformPanel(ctx) {
  const structure = {
    \u6296\u97F3\u6765\u5BA2: ["\u7ECF\u8425\u6570\u636E \xB7 \u4F53\u9A8C\u6570\u636E \xB7 \u5546\u54C1\u8D27\u67B6", "\u4EA4\u6613\u4E0E\u670D\u52A1 \xB7 \u56E2\u8D2D\u5238 \xB7 \u552E\u540E \xB7 \u8BC4\u4EF7", "\u76F4\u64AD\u4E13\u4E1A\u7248 \xB7 \u672C\u5730\u63A8 \xB7 \u8425\u9500\u4E2D\u5FC3", "\u751F\u610F\u7ECF \xB7 \u6D41\u91CF \xB7 \u5546\u54C1 \xB7 \u4EBA\u7FA4 \xB7 \u884C\u4E1A\u7ADE\u4E89"],
    \u7F8E\u56E2\u7ECF\u8425\u5B9D: ["\u8BA2\u5355 \xB7 \u8BC4\u4EF7 \xB7 \u5546\u54C1 \xB7 \u95E8\u5E97 \xB7 \u8D22\u52A1", "\u7ECF\u8425\u53C2\u8C0B \xB7 \u6D41\u91CF \xB7 \u4EA4\u6613 \xB7 \u4EBA\u7FA4 \xB7 \u699C\u5355", "\u6D41\u91CF\u5206\u6790 \xB7 \u66DD\u5149\u8BBF\u95EE\u4E92\u52A8\u8D2D\u4E70\u6765\u6E90", "\u63A8\u5E7F\u901A \xB7 \u795E\u5238 \xB7 \u5185\u5BB9\u8425\u9500"],
    \u70B9\u8BC4: ["\u661F\u7EA7 \xB7 \u53E3\u5473\u73AF\u5883\u670D\u52A1 \xB7 \u8BC4\u4EF7\u8D28\u91CF", "\u56DE\u590D\u7387 \xB7 \u987E\u5BA2\u6784\u6210 \xB7 \u641C\u7D22\u504F\u597D"],
    \u76F4\u64AD\u4E13\u4E1A\u7248: ["\u76F4\u64AD\u95F4 \xB7 \u5F15\u6D41\u89C6\u9891 \xB7 \u9884\u544A\u811A\u672C", "\u5355\u573A\u5927\u5C4F \xB7 \u5546\u54C1\u6D41\u91CF\u8D8B\u52BF", "\u590D\u76D8 \xB7 \u540C\u884C\u4E2D\u4F4D \xB7 \u6D41\u91CF\u6765\u6E90"],
    \u5C0F\u7EA2\u4E66: ["\u7B14\u8BB0 \xB7 \u66DD\u5149\u89C2\u770B \xB7 \u4E3B\u9875\u8BBF\u5BA2", "\u641C\u7D22 \xB7 \u5206\u7C7B\u70ED\u8BCD"]
  };
  const covered = /* @__PURE__ */ new Map();
  for (const m of ctx.ledger.metrics ?? []) if (m3InScope(m.store, ctx.space, ctx.branch) && m.platform) covered.set(m.platform, (covered.get(m.platform) ?? 0) + 1);
  for (const r of ctx.ledger.records ?? []) if (m3InScope(r.store, ctx.space, ctx.branch) && r.platform) covered.set(r.platform, (covered.get(r.platform) ?? 0) + 1);
  const platList = Object.keys(structure);
  const body = platList.map((p) => {
    const n = covered.get(p) ?? 0;
    const state = n ? `<span class="m3-plat-count">\u672C\u673A\u56DE\u6267 ${n} \u6761</span>` : `<span class="m3-plat-count missing">\u672A\u63A5\u5165</span>`;
    const current = p === ctx.platform || ctx.platform === "\u53CC\u5E73\u53F0" && n > 0;
    return `<div class="m3-plat-row${current ? " current" : ""}"><header><b>${esc(p)}</b>${state}</header><small>${structure[p].map(esc).join("<br>")}</small></div>`;
  }).join("");
  return `<small>\u5E73\u53F0\u680F\u76EE\u968F\u5F53\u524D\u5E73\u53F0\u5B9A\u4F4D\u2014\u2014${esc(ctx.platform)};\u7ED3\u6784\u4E3A\u5E73\u53F0\u516C\u5F00\u754C\u9762\u4E8B\u5B9E\u5BFC\u822A,\u6570\u636E\u8986\u76D6\u4EE5\u672C\u673A\u56DE\u6267\u4E3A\u51C6</small><div class="m3-platlist">${body}</div>`;
}
function m3WriteoffDetail(ctx) {
  const rows = (ctx.ledger.records ?? []).filter((r) => r.kind === "\u5546\u54C1" && m3InScope(r.store, ctx.space, ctx.branch));
  if (!rows.length) return `<p class="m3-note">\u5F53\u524D\u8303\u56F4\u65E0\u6838\u9500\u56DE\u6267\u2014\u2014${esc(ctx.branch === "\u53CC\u5E97\u6982\u89C8" ? "\u53CC\u5E97\u6982\u89C8" : ctx.branch)}\u53E3\u5F84;\u7F3A\u6570\u4E0D\u586B\u96F6\u3002</p>`;
  const items = rows.slice(0, 10).map((r) => {
    const gm = r.kind === "\u5546\u54C1" ? r : null;
    return `<li class="m3-line"><b>${esc(r.store)} \xB7 ${esc(r.day)}</b><span>${esc(gm?.state ?? "")} ${gm?.expires ? "\xB7 \u6548\u671F " + esc(gm.expires) : ""}</span><small>\u51ED\u8BC1 ${esc(r.proof || "\u672A\u6CE8\u660E")}</small></li>`;
  }).join("");
  const scopeNote = ctx.branch === "\u53CC\u5E97\u6982\u89C8" ? "\u53CC\u5E97\u5206\u884C\u5217\u51FA,\u4E0D\u51FA\u5408\u8BA1" : `\u4EC5 ${ctx.branch} \u6240\u9009\u95E8\u5E97,\u4ED6\u5E97\u884C\u5DF2\u6392\u9664`;
  return `<small>${esc(scopeNote)} \xB7 \u6309\u7ECF\u8425\u5730\u70B9\u9694\u79BB,\u5171\u4EAB\u8D26\u53F7\u4E0D\u5E73\u5206</small><ul class="m3-lines">${items}</ul>`;
}
function m3EvidencePop(input) {
  return `<dl class="m3-evid"><div><dt>\u6761\u76EE</dt><dd>${esc(input.topic || "\u672A\u547D\u540D")}</dd></div><div><dt>\u6765\u6E90</dt><dd>${esc(input.origin || "\u672A\u6CE8\u660E")}</dd></div><div><dt>\u51ED\u8BC1</dt><dd>${esc(input.proof || "\u672A\u6CE8\u660E\u2014\u2014\u6309\u672A\u6838\u9A8C\u5BF9\u5F85")}</dd></div></dl><small class="m3-note">\u91C7\u96C6/\u5F52\u56E0/\u52A8\u4F5C\u5206\u5217;\u51ED\u8BC1\u7F3A\u5931\u4E0D\u56DE\u586B\u4E0D\u63A8\u65AD\u3002</small>`;
}
export {
  m3Card,
  m3DigestContent,
  m3DualRatio,
  m3Empty,
  m3EvidencePop,
  m3FindTargets,
  m3InScope,
  m3Money,
  m3PlatformHero,
  m3PlatformOptions,
  m3PlatformPanel,
  m3RatioBar,
  m3RenderColumn,
  m3ScopeStores,
  m3Stat,
  m3WriteoffDetail
};
