// src/prism-m3-business-shell.ts
var M3_STORE_SPACES = ["\u82CF\u676D\u6C47", "\u6C5F\u5357\u516C\u793E", "\u6D77\u5C7F\u5B63", "\u829D\u5C0F\u5B98", "PARTYKING"];
var M3_PRO_SPACES = ["\u793E\u5A92\u89C2\u5BDF", "\u7ADE\u54C1\u8FFD\u8E2A", "\u884C\u4E1A\u96F7\u8FBE", "\u70ED\u70B9\u9009\u9898", "\u7D20\u6750\u4E0E\u5B9E\u9A8C"];
var M3_COLUMNS = ["\u7ECF\u8425\u6982\u89C8", "\u6D41\u91CF\u6765\u6E90", "\u641C\u7D22\u5206\u6790", "\u5546\u54C1\u4EA4\u6613", "\u6295\u653E\u8425\u9500", "\u76F4\u64AD\u5927\u5C4F", "\u5185\u5BB9\u5206\u6790", "\u8BC4\u4EF7\u53E3\u7891", "\u987E\u5BA2\u8D44\u4EA7", "\u884C\u4E1A\u7ADE\u4E89", "\u884C\u52A8\u590D\u76D8"];
var M3_CREATIVE_COLUMNS = ["\u521B\u4F5C\u4E3B\u9875", "\u6296\u97F3\u4F5C\u54C1", "\u5C0F\u7EA2\u4E66\u7B14\u8BB0", "\u5168\u90E8\u4F5C\u54C1", "\u7C89\u4E1D\u8D44\u4EA7", "\u76F4\u64AD\u8BB0\u5F55", "\u6536\u5165\u660E\u7EC6", "\u9009\u9898\u7075\u611F"];
var M3_PRO_TABS = {
  \u793E\u5A92\u89C2\u5BDF: ["\u95E8\u5E97\u4F5C\u54C1", "\u641C\u7D22\u89C2\u5BDF", "\u7075\u611F\u6458\u5F55", "\u5386\u53F2\u56DE\u770B"],
  \u7ADE\u54C1\u8FFD\u8E2A: ["\u6837\u672C\u56DE\u770B", "\u540C\u5E97\u8DE8\u5E73\u53F0", "\u4EF7\u683C\u5E26", "\u8BC4\u4EF7\u89C2\u5BDF"],
  \u884C\u4E1A\u96F7\u8FBE: ["\u516C\u5F00\u6837\u672C", "\u6D88\u8D39\u8D8B\u52BF", "\u5546\u5708\u89C2\u5BDF"],
  \u70ED\u70B9\u9009\u9898: ["\u884C\u4E1A\u70ED\u95E8", "\u672C\u5E97\u5019\u9009", "\u5DF2\u4EA4\u63A5"],
  \u7D20\u6750\u4E0E\u5B9E\u9A8C: ["\u7D20\u6750\u5E93", "\u5B9E\u9A8C\u8BB0\u5F55", "\u4EA4\u4ED8\u56DE\u770B"]
};
var M3_BRANCHES = ["\u53CC\u5E97\u6982\u89C8", "\u661F\u60A6\u91CC", "\u949C\u6F6E\u835F"];
var M3_PARTY_BRANCH_LOCATION = {
  \u661F\u60A6\u91CC: { store: "PARTYKING\u661F\u60A6\u91CC", location: "\u661F\u60A6\u91CC" },
  \u949C\u6F6E\u835F: { store: "PARTYKING\u949C\u6F6E\u835F", location: "\u949C\u6F6E\u835F" }
};
var M3_DEFAULT_STATE = {
  space: "\u6C5F\u5357\u516C\u793E",
  column: "\u7ECF\u8425\u6982\u89C8",
  branch: "\u53CC\u5E97\u6982\u89C8",
  platform: "\u53CC\u5E73\u53F0",
  dark: false,
  paused: false,
  contentNet: "\u53CC\u5E73\u53F0",
  creativeColumn: "\u521B\u4F5C\u4E3B\u9875",
  proTab: ""
};
var STORE_META = {
  \u82CF\u676D\u6C47: { loc: "\u6606\u5C71\u9996\u521B\u5965\u7279\u83B1\u65AF", hue: ["#e0342f", "#ff8a5c"], icon: "shop" },
  \u6C5F\u5357\u516C\u793E: { loc: "\u5965\u7279\u83B1\u65AF", hue: ["#1462ec", "#46c8ff"], icon: "leaf" },
  \u6D77\u5C7F\u5B63: { loc: "\u6606\u5C71\u5965\u83B1", hue: ["#0b8fd6", "#4adbc8"], icon: "wave" },
  \u829D\u5C0F\u5B98: { loc: "\u592A\u4ED3\u534E\u53D1\u5E7F\u573A", hue: ["#f0a020", "#ffcf5c"], icon: "crown" },
  PARTYKING: { loc: "\u661F\u60A6\u91CC \xB7 \u949C\u6F6E\u835F", hue: ["#9637f1", "#d06bff"], icon: "party" }
};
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
function m3SpaceMeta(space) {
  if (STORE_META[space]) return STORE_META[space];
  const pro = {
    \u793E\u5A92\u89C2\u5BDF: { loc: "\u4E13\u4E1A", hue: ["#1462ec", "#46c8ff"], icon: "globe" },
    \u7ADE\u54C1\u8FFD\u8E2A: { loc: "\u4E13\u4E1A", hue: ["#cf4259", "#ff8a5c"], icon: "target" },
    \u884C\u4E1A\u96F7\u8FBE: { loc: "\u4E13\u4E1A", hue: ["#00876e", "#4adbc8"], icon: "radar" },
    \u70ED\u70B9\u9009\u9898: { loc: "\u4E13\u4E1A", hue: ["#f0a020", "#ff8a5c"], icon: "flame" },
    \u7D20\u6750\u4E0E\u5B9E\u9A8C: { loc: "\u4E13\u4E1A", hue: ["#9637f1", "#46c8ff"], icon: "beaker" },
    \u534A\u4E2A\u540C\u4E8B: { loc: "\u521B\u4F5C\u8D26\u53F7", hue: ["#1462ec", "#9637f1"], icon: "spark" }
  };
  return pro[space] ?? { loc: "", hue: ["#1462ec", "#46c8ff"], icon: "spark" };
}
var esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function m3BusinessShell(input) {
  const { state } = input;
  const meta = m3SpaceMeta(state.space);
  const isStore = M3_STORE_SPACES.includes(state.space);
  const isParty = state.space === "PARTYKING";
  const sideGroup = (label) => `<div class="m3-side-group">${esc(label)}</div>`;
  const sideBtn = (space) => {
    const m = m3SpaceMeta(space);
    const on = space === state.space ? " on" : "";
    return `<button type="button" class="m3-sidebtn${on}" data-m3-space="${esc(space)}" title="${esc(space)}"><i class="m3-mark" style="--m3-a:${m.hue[0]};--m3-b:${m.hue[1]}">${m3Icon(m.icon, 15)}</i><span class="m3-cat">${esc(space)}</span></button>`;
  };
  const sidebar = `<div class="m3-brand"><span class="m3-brand-logo">${m3Icon("spark", 20)}</span><span class="m3-brand-name">\u6298\u5149</span><button type="button" class="m3-brand-fold" data-m3-menu aria-label="\u6536\u8D77\u4FA7\u680F">${m3Icon("side", 15)}</button></div>` + sideGroup("\u95E8\u5E97\u7A7A\u95F4") + M3_STORE_SPACES.map(sideBtn).join("") + sideGroup("\u4E13\u4E1A\u7A7A\u95F4") + M3_PRO_SPACES.map(sideBtn).join("") + sideGroup("\u521B\u4F5C\u8D26\u53F7") + sideBtn("\u534A\u4E2A\u540C\u4E8B") + `<div class="m3-side-foot"><button type="button" class="m3-sidebtn m3-digest" data-m3-digest><i class="m3-mark" style="--m3-a:#1462ec;--m3-b:#46c8ff">01</i><span class="m3-cat">\u7FA4\u804A\u6458\u8981</span></button></div>`;
  const isCreative = state.space === "\u534A\u4E2A\u540C\u4E8B";
  const proTabs = M3_PRO_TABS[state.space];
  const tabs = isStore ? `<nav class="m3-tabs" aria-label="\u7ECF\u8425\u680F\u76EE">${M3_COLUMNS.map((c) => `<button type="button" class="m3-tab${c === state.column ? " on" : ""}" data-m3-column="${esc(c)}">${esc(c)}</button>`).join("")}</nav>` : isCreative ? `<nav class="m3-tabs" aria-label="\u521B\u4F5C\u680F\u76EE">${M3_CREATIVE_COLUMNS.map((c) => `<button type="button" class="m3-tab${c === (state.creativeColumn ?? "\u521B\u4F5C\u4E3B\u9875") ? " on" : ""}" data-m3-creative="${esc(c)}">${esc(c)}</button>`).join("")}</nav>` : proTabs ? `<nav class="m3-tabs" aria-label="\u4E13\u4E1A\u5B50\u680F">${proTabs.map((c) => `<button type="button" class="m3-tab${c === (state.proTab || proTabs[0]) ? " on" : ""}" data-m3-protab="${esc(c)}">${esc(c)}</button>`).join("")}</nav>` : "";
  const partySeg = isParty ? `<div class="m3-seg" role="group" aria-label="\u5206\u5E97\u5207\u6362">${M3_BRANCHES.map((b) => `<button type="button" class="${b === state.branch ? "selected" : ""}" data-m3-branch="${esc(b)}">${esc(b)}</button>`).join("")}</div>` : "";
  const platformSeg = (input.platformOptions ?? []).length ? `<div class="m3-seg m3-plat" role="group" aria-label="\u5E73\u53F0\u5206\u6BB5">${(input.platformOptions ?? []).map((p) => `<button type="button" class="${p === state.platform ? "selected" : ""}" data-m3-platform="${esc(p)}">${esc(p)}</button>`).join("")}</div>` : "";
  const tools = `<div class="m3-tools"><button type="button" class="m3-tool" data-m3-columns-panel title="\u5E73\u53F0\u680F\u76EE" aria-label="\u5E73\u53F0\u680F\u76EE">${m3Icon("side", 14)}<span>\u5E73\u53F0\u680F\u76EE</span></button><button type="button" class="m3-tool round" data-m3-search title="\u67E5\u627E\u7A7A\u95F4\u548C\u680F\u76EE" aria-label="\u67E5\u627E">${m3Icon("search", 15)}</button><button type="button" class="m3-tool round" data-m3-pause title="${state.paused ? "\u64AD\u653E\u52A8\u6548" : "\u6682\u505C\u52A8\u6548"}" aria-label="${state.paused ? "\u64AD\u653E\u52A8\u6548" : "\u6682\u505C\u52A8\u6548"}" aria-pressed="${state.paused}">${m3Icon(state.paused ? "play" : "pause", 15)}</button><button type="button" class="m3-tool round" data-m3-theme title="${state.dark ? "\u6D45\u8272\u6A21\u5F0F" : "\u6DF1\u8272\u6A21\u5F0F"}" aria-label="${state.dark ? "\u6D45\u8272\u6A21\u5F0F" : "\u6DF1\u8272\u6A21\u5F0F"}" aria-pressed="${state.dark}">${m3Icon(state.dark ? "sun" : "moon", 15)}</button></div>`;
  const header = `<header class="m3-head"><div class="m3-top"><button type="button" class="m3-tool round m3-mobile-only" data-m3-menu aria-label="\u6253\u5F00\u4FA7\u680F">${m3Icon("side", 15)}</button><h1 class="m3-title">${esc(state.space)}</h1>` + (isParty ? partySeg : isStore ? `<small class="m3-loc">${esc(meta.loc)}</small>` : `<small class="m3-loc">${esc(meta.loc)}</small>`) + tools + `</div>${input.summaryLine ? `<div class="m3-summaryline">${esc(input.summaryLine)}</div>` : ""}${platformSeg}</header>`;
  const searchPanel = `<div class="m3-searchpop" role="dialog" aria-label="\u67E5\u627E\u7A7A\u95F4\u548C\u680F\u76EE" hidden><input type="search" class="m3-searchbox" data-m3-searchbox placeholder="\u5E97\u540D\u3001\u7A7A\u95F4\u6216\u680F\u76EE" aria-label="\u641C\u7D22"/><div class="m3-search-results" data-m3-search-results></div></div>`;
  return `<div class="m3-shell${state.dark ? " m3-night" : ""}${state.paused ? " m3-still" : ""}" data-m3-space="${esc(state.space)}" data-m3-column="${esc(state.column)}"><div class="m3-wallpaper" aria-hidden="true"><div class="m3-aurora"></div><svg viewBox="0 0 1500 1000" preserveAspectRatio="none"><defs><linearGradient id="m3ocean" x1="1" y1="0" x2=".6" y2=".94"><stop stop-color="#c0f6ff" stop-opacity="0"/><stop offset=".46" stop-color="#9be7ff" stop-opacity=".1"/><stop offset=".77" stop-color="#629eff" stop-opacity=".74"/><stop offset=".9" stop-color="#7ccfff" stop-opacity=".54"/><stop offset="1" stop-color="#ffffff" stop-opacity=".35"/></linearGradient><linearGradient id="m3bloom" x1="1" y1=".1" x2=".7" y2=".7"><stop stop-color="#ffb6e3"/><stop offset=".37" stop-color="#c394ff" stop-opacity=".7"/><stop offset=".65" stop-color="#b9adff" stop-opacity=".33"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><path d="M-100 -100H1550V280C850 -170 730 990 -100 835Z" fill="url(#m3ocean)" stroke="#ffffff70" stroke-width="3"/><path d="M-100 995 C540 660 1230 875 1580 170V1150H-100Z" fill="url(#m3bloom)" stroke="#fffe" stroke-width="2"/><path d="M580 1250 C670 455 1420 810 1570 230V1180Z" fill="url(#m3ocean)" stroke="#fffa" stroke-width="2"/></svg><div class="m3-wash"></div></div><div class="m3-frame"><aside class="m3-glass m3-aside">${sidebar}</aside><main class="m3-main">${header}${tabs}<article class="m3-body">${input.bodyHtml}</article>${searchPanel}</main><div class="m3-pop" data-m3-pop hidden role="dialog" aria-modal="true"><div class="m3-pop-inner m3-glass"><header class="m3-pop-head"><h3 data-m3-pop-title></h3><button type="button" class="m3-tool round" data-m3-pop-close aria-label="\u5173\u95ED">${m3Icon("side", 13)}</button></header><div class="m3-pop-body" data-m3-pop-body></div></div></div></div></div>`;
}
export {
  M3_BRANCHES,
  M3_COLUMNS,
  M3_CREATIVE_COLUMNS,
  M3_DEFAULT_STATE,
  M3_PARTY_BRANCH_LOCATION,
  M3_PRO_SPACES,
  M3_PRO_TABS,
  M3_STORE_SPACES,
  m3BusinessShell,
  esc as m3Esc,
  m3Icon,
  m3SpaceMeta
};
