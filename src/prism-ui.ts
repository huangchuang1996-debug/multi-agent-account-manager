// 折光 PRISM 桌面横屏 UI（按用户 22 页设计稿还原，横屏三栏，不做竖屏改版）。
// 只做前端页面与导航：数据全部来自 ManagerSnapshot 真实数据，无数据处空状态，不编造业务指标。
import type { GroupChatRecord, ManagerSnapshot, WorkOrder } from "./types";
import {
  PRISM_ROLES,
  effectiveRoleMethods,
  effectiveTeamTemplates,
  prismEsc,
  renderGatewayUpstreams,
  renderMethodInjectionRow,
  renderToolRegistryTab,
} from "./prism-team";

export const PRISM_PAGE_TABS = [
  "prism-home",
  "prism-projects",
  "prism-tasks",
  "prism-calendar",
  "prism-knowledge",
  "prism-ops",
  "prism-marketing",
  "prism-creative",
  "prism-newchat",
] as const;

export function isPrismPage(tab: string): boolean {
  return (PRISM_PAGE_TABS as readonly string[]).includes(tab);
}

export interface PrismUiCtx {
  openBrain(tab: "model" | "computer" | "mcp" | "gateway" | "tools" | "workorders"): void;
  openGroup(groupId: string): void;
  openChats(): void;
  dispatchToGroup(groupId: string, content: string): Promise<boolean>;
  newChat(): void;
  search(): void;
  openAccount(): void;
  rerender(): void;
  notice(msg: string): void;
}

// 页面内子状态（子页签/选中项），纯前端
export const prismPage = {
  opsTab: "overview" as string, // overview|accounts|schedule|receipt|inbox|review|topics
  projectTab: "overview" as string, // overview|assets|tasks|versions|members
  selectedProjectId: "" as string,
  knowledgeTab: "all" as string,
  knowledgeDetailId: "" as string, // method id or note id
  creativeView: "entry" as string, // entry|video|note|share
  selectedNoteId: "" as string,
  calendarOffset: 0,
  taskView: "kanban" as string,
  taskTab: "all" as string,
  marketingTab: "plan" as string,
  homeDraft: "",
};

const esc = prismEsc;

function icon(paths: string, size = 17): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}
const I = {
  grid: icon('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>'),
  folder: icon('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  check: icon('<rect x="3" y="4" width="18" height="17" rx="2"/><path d="m8 13 2.5 2.5L16 10"/>'),
  cal: icon('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/>'),
  book: icon('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>'),
  chart: icon('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  mega: icon('<path d="m3 11 14-5v12L3 13z"/><path d="M7 13v5a2 2 0 0 0 4 0v-3.5"/>'),
  pen: icon('<path d="M17 3a2.8 2.8 0 1 1 4 4L8 20l-5 1 1-5z"/>'),
  sliders: icon('<path d="M4 8h10M18 8h2M4 16h4M12 16h8"/><circle cx="16" cy="8" r="2"/><circle cx="10" cy="16" r="2"/>'),
  search: icon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 15),
  compose: icon('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>', 15),
  plus: icon('<path d="M12 5v14M5 12h14"/>', 15),
  arrowUp: icon('<path d="M12 19V5M5 12l7-7 7 7"/>', 17),
  chev: icon('<path d="m9 6 6 6-6 6"/>', 14),
};

function fmtDate(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
function fmtTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}
function relTime(ms: number): string {
  if (!ms) return "";
  const diff = Date.now() - ms;
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return fmtDate(ms);
}
function groupLastMs(g: GroupChatRecord): number {
  const last = g.messages[g.messages.length - 1];
  return last?.createdAtMs ?? g.createdAtMs;
}
function sortedGroups(state: ManagerSnapshot): GroupChatRecord[] {
  return [...state.groupChats].sort((a, b) => groupLastMs(b) - groupLastMs(a));
}
function openOrders(state: ManagerSnapshot): WorkOrder[] {
  return (state.workOrders ?? []).filter((o) => o.status !== "done");
}
function avatar(name: string, cls = ""): string {
  const ch = Array.from(name.trim())[0] ?? "主";
  return `<span class="pr-avatar ${cls}" aria-hidden="true">${esc(ch)}</span>`;
}
function memberAvatars(state: ManagerSnapshot, g: GroupChatRecord): string {
  const names = g.memberRoles.map((r) => r.role || "").filter(Boolean).slice(0, 4);
  const list = names.length ? names : g.members.slice(0, 4).map(() => "成");
  return `<span class="pr-avatars">${list.map((n) => avatar(n.replace(/\[prism-role:[^\]]+\]/g, "").split("·")[0].trim(), "sm")).join("")}</span>`;
}
function emptyBox(text: string, actionHtml = ""): string {
  return `<div class="pr-empty"><p>${esc(text)}</p>${actionHtml}</div>`;
}
function pageHead(title: string, rightHtml = "", subHtml = ""): string {
  return `<div class="pr-page-head"><div><h1>${esc(title)}</h1>${subHtml}</div><div class="pr-head-actions">${rightHtml}</div></div>`;
}
function subTabs(items: Array<[string, string]>, active: string, attr: string): string {
  return `<div class="pr-subtabs">${items
    .map(([id, label]) => `<button class="pr-subtab ${active === id ? "active" : ""}" data-${attr}="${id}" type="button">${esc(label)}</button>`)
    .join("")}</div>`;
}

// ---------------- 左导航（全页共用，照稿） ----------------
export function renderPrismSidebar(state: ManagerSnapshot, activeTab: string, unreadTotal: number): string {
  const todo = openOrders(state).length;
  const templates = effectiveTeamTemplates(state);
  const navItem = (tab: string, iconHtml: string, label: string, badge = 0) => `
    <button class="pr-nav-item ${activeTab === tab ? "active" : ""}" data-desktop-tab="${tab}" type="button">
      <span class="pr-nav-icon">${iconHtml}</span><span class="pr-nav-label">${esc(label)}</span>
      ${badge > 0 ? `<span class="pr-nav-badge">${badge > 99 ? "99+" : badge}</span>` : ""}
    </button>`;
  const channels = templates
    .map((tpl) => {
      const g = state.groupChats.find((x) => x.name === tpl.name || x.name.startsWith(`${tpl.name}（`) || x.name.startsWith(`${tpl.name} (`));
      const active = Boolean(g && activeTab === "chats" && state.activeGroupId === g.id);
      return g
        ? `<button class="pr-nav-item pr-channel ${active ? "active" : ""}" data-prism-open-group="${esc(g.id)}" type="button"><span class="pr-hash">#</span><span class="pr-nav-label">${esc(tpl.name)}</span></button>`
        : `<button class="pr-nav-item pr-channel" data-prism-tpl-create="${esc(tpl.id)}" title="一键建群：${esc(tpl.name)}" type="button"><span class="pr-hash">#</span><span class="pr-nav-label">${esc(tpl.name)}</span><span class="pr-nav-hint">建群</span></button>`;
    })
    .join("");
  const userName = state.cloudAccount?.username?.trim() || "主理人";
  return `
  <aside class="pr-sidebar wx-left-rail" data-wx-drag="1">
    <div class="pr-brand">
      <span class="pr-logo" aria-hidden="true"><svg width="26" height="26" viewBox="0 0 24 24"><defs><linearGradient id="prlg" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#3b6fe0"/><stop offset=".55" stop-color="#6a5cff"/><stop offset="1" stop-color="#a06bff"/></linearGradient></defs><path d="M12 2 22 21H15.5L12 13.5 8.5 21H2z" fill="url(#prlg)"/></svg></span>
      <span class="pr-brand-name">折光</span><span class="pr-brand-en">PRISM</span>
    </div>
    <button class="pr-search" data-prism-search="1" type="button">${I.search}<span>搜索</span><span class="pr-kbd">Ctrl K</span></button>
    <nav class="pr-nav" aria-label="折光主导航">
      ${navItem("prism-home", I.grid, "工作台")}
      ${navItem("prism-projects", I.folder, "项目空间")}
      ${navItem("prism-tasks", I.check, "任务中心", todo)}
      ${navItem("prism-calendar", I.cal, "运营日历")}
      ${navItem("prism-knowledge", I.book, "知识库")}
      <div class="pr-nav-section">独立工作区</div>
      ${navItem("prism-ops", I.chart, "运营中心")}
      ${navItem("prism-marketing", I.mega, "营销策划")}
      ${navItem("prism-creative", I.pen, "创作空间")}
      <div class="pr-nav-section pr-nav-section-row"><span>团队对话</span>
        <button class="pr-icon-btn" data-desktop-tab="prism-newchat" title="发起对话" type="button">${I.compose}</button></div>
      <button class="pr-nav-item ${activeTab === "chats" ? "active" : ""}" data-prism-open-director="1" type="button">
        ${avatar("林岚", "sm")}<span class="pr-nav-label">林岚 · 总监</span>
        ${unreadTotal > 0 ? `<span class="pr-nav-badge">${unreadTotal > 99 ? "99+" : unreadTotal}</span>` : ""}
      </button>
      ${channels}
      <div class="pr-nav-spacer"></div>
      ${navItem("contacts", I.sliders, "成员与账号")}
      <button class="pr-nav-item" id="settings-btn" type="button"><span class="pr-nav-icon">${I.sliders}</span><span class="pr-nav-label">设置</span></button>
    </nav>
    <button class="pr-owner" data-prism-open-account="1" type="button">
      ${avatar(userName)}<span class="pr-owner-meta"><b>${esc(userName)}</b><small>折光工作室</small></span>
      <span class="pr-owner-chev">⌃⌄</span>
    </button>
  </aside>`;
}

// ---------------- P1 工作台 ----------------
function renderHome(state: ManagerSnapshot): string {
  const now = new Date();
  const hour = now.getHours();
  const greet = hour < 6 ? "夜深了" : hour < 12 ? "上午好" : hour < 18 ? "下午好" : "晚上好";
  const week = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"][now.getDay()];
  const todo = openOrders(state).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const groups = sortedGroups(state);
  const recent = groups.slice(0, 3);
  const activity = groups
    .flatMap((g) => g.messages.slice(-3).map((m) => ({ g, m })))
    .sort((a, b) => b.m.createdAtMs - a.m.createdAtMs)
    .slice(0, 5);
  const chips = ["运营复盘", "营销策划", "内容创作", "原作拆解"];
  return `
  <div class="pr-page pr-home">
    <div class="pr-wave" aria-hidden="true"><svg viewBox="0 0 900 220" preserveAspectRatio="none">
      ${[0, 1, 2, 3, 4, 5].map((i) => `<path d="M0 ${150 - i * 14} C 220 ${60 + i * 16}, 420 ${210 - i * 22}, 640 ${110 - i * 8} S 840 ${40 + i * 18}, 900 ${90 + i * 10}" fill="none" stroke="url(#prwg)" stroke-width="1.4" opacity="${0.75 - i * 0.1}"/>`).join("")}
      <defs><linearGradient id="prwg" x1="0" x2="1"><stop offset="0" stop-color="#8fb7ff"/><stop offset=".55" stop-color="#6a5cff"/><stop offset="1" stop-color="#c4a6ff"/></linearGradient></defs></svg></div>
    <h1 class="pr-greet">${greet}，主理人</h1>
    <p class="pr-greet-sub">${now.getMonth() + 1} 月 ${now.getDate()} 日，${week} · 今天有 ${todo.length} 件待办</p>
    <div class="pr-composer">
      <textarea id="pr-home-input" rows="3" placeholder="想做点什么？告诉林岚，或放入文件和灵感…">${esc(prismPage.homeDraft)}</textarea>
      <div class="pr-composer-bar">
        <button class="pr-round-btn" data-desktop-tab="prism-newchat" title="发起对话" type="button">${I.plus}</button>
        <span class="pr-vdiv"></span>
        <label class="pr-select">${avatar("林岚", "sm")}
          <select id="pr-home-role">${PRISM_ROLES.map((r) => `<option value="${esc(r.name)}">${esc(r.name)} · ${esc(r.title)}</option>`).join("")}</select></label>
        <label class="pr-select">${I.folder}
          <select id="pr-home-group">
            ${groups.length ? groups.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join("") : `<option value="">选择项目（先建群）</option>`}
          </select></label>
        <span class="pr-spacer"></span>
        <button class="pr-send-btn" id="pr-home-send" title="派活" type="button" ${groups.length ? "" : "disabled"}>${I.arrowUp}</button>
      </div>
    </div>
    <div class="pr-chips">${chips.map((c) => `<button class="pr-chip" data-prism-chip="${esc(c)}" type="button">${esc(c)}</button>`).join("")}</div>

    <div class="pr-section-head"><h2>最近项目</h2>
      <button class="pr-icon-btn" data-desktop-tab="prism-newchat" title="新建项目群" type="button">${I.plus}</button>
      <span class="pr-spacer"></span>
      <button class="pr-link" data-desktop-tab="prism-projects" type="button">查看全部 ${I.chev}</button></div>
    ${recent.length ? `<div class="pr-project-grid">${recent.map((g) => `
      <button class="pr-project-card" data-prism-open-group="${esc(g.id)}" type="button">
        <span class="pr-project-cover"></span>
        <span class="pr-project-body"><b>${esc(g.name)}</b>
        <span class="pr-project-meta">${memberAvatars(state, g)}<small>${relTime(groupLastMs(g))}</small></span></span>
      </button>`).join("")}</div>`
      : emptyBox("还没有项目群。用团队模板一键建群，项目会出现在这里。", `<button class="pr-btn primary" data-desktop-tab="prism-newchat" type="button">发起对话 · 一键拉群</button>`)}

    <div class="pr-home-cols">
      <section>
        <div class="pr-section-head"><h2>我的待办</h2><span class="pr-count-badge">${todo.length}</span>
          <span class="pr-spacer"></span><button class="pr-link" data-desktop-tab="prism-tasks" type="button">查看全部 ${I.chev}</button></div>
        ${todo.length ? todo.slice(0, 5).map((o) => `
          <div class="pr-todo-row"><span class="pr-checkbox"></span>
            <span class="pr-todo-title">${esc(o.title || o.content.slice(0, 40))}</span>
            <small>${fmtDate(o.updatedAtMs)} ${fmtTime(o.updatedAtMs)}</small></div>`).join("")
          : emptyBox("暂无待办，派活后工单会自动出现。")}
      </section>
      <section>
        <div class="pr-section-head"><h2>团队动态</h2><span class="pr-spacer"></span>
          <button class="pr-link" data-prism-open-director="1" type="button">查看全部 ${I.chev}</button></div>
        ${activity.length ? activity.map(({ g, m }) => `
          <button class="pr-activity-row" data-prism-open-group="${esc(g.id)}" type="button">
            ${avatar(m.senderName || "主", "sm")}
            <span class="pr-activity-text"><b>${esc(m.senderName || "主理人")}</b> ${esc(m.content.slice(0, 42))}</span>
            <small>${relTime(m.createdAtMs)}</small></button>`).join("")
          : emptyBox("暂无团队动态。")}
      </section>
    </div>
  </div>`;
}

// ---------------- P12 任务中心（看板） ----------------
function renderTasks(state: ManagerSnapshot): string {
  const orders = [...(state.workOrders ?? [])].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const cols: Array<[string, string, WorkOrder[]]> = [
    ["pending", "待处理", orders.filter((o) => o.status === "pending" || o.status === "paused")],
    ["in_progress", "进行中", orders.filter((o) => o.status === "in_progress")],
    ["done", "已完成", orders.filter((o) => o.status === "done")],
  ];
  const failed = orders.filter((o) => o.status === "failed");
  const groupName = (o: WorkOrder) => o.groupId ? state.groupChats.find((g) => g.id === o.groupId)?.name ?? "群聊" : "单聊";
  const card = (o: WorkOrder) => `
    <div class="pr-task-card">
      <span class="pr-tag">${esc(groupName(o))}</span>
      <b>${esc(o.title || o.content.slice(0, 40))}</b>
      <p>${esc(o.content.slice(0, 80))}</p>
      <div class="pr-task-meta"><small>${fmtDate(o.updatedAtMs)} ${fmtTime(o.updatedAtMs)}${o.status === "paused" ? " · 已暂停" : ""}${o.lastError ? ` · ${esc(o.lastError)}` : ""}</small>
      <span class="pr-task-ops">
        ${o.status === "in_progress" || o.status === "pending" ? `<button class="pr-mini" data-prism-wo-status="paused" data-prism-wo-id="${esc(o.id)}" type="button">暂停</button>` : ""}
        ${o.status === "paused" || o.status === "failed" ? `<button class="pr-mini primary" data-prism-wo-status="in_progress" data-prism-wo-id="${esc(o.id)}" type="button">继续</button>` : ""}
        ${o.status !== "done" ? `<button class="pr-mini" data-prism-wo-status="done" data-prism-wo-id="${esc(o.id)}" type="button">完成</button>` : `<span class="pr-done-mark">✓</span>`}
      </span></div>
    </div>`;
  return `<div class="pr-page">
    ${pageHead("任务中心", `<button class="pr-btn primary" data-desktop-tab="prism-home" type="button">＋ 新建任务</button>`)}
    ${subTabs([["all", "全部任务"], ["todo", "我的待办"], ["mine", "我创建的"]], prismPage.taskTab, "prism-task-tab")}
    ${orders.length ? `<div class="pr-kanban">${cols.map(([id, label, list]) => `
      <section class="pr-kanban-col"><header><span class="pr-dot ${id}"></span>${label}<span class="pr-count-badge">${list.length}</span></header>
      ${list.map(card).join("") || `<div class="pr-kanban-empty">暂无</div>`}</section>`).join("")}</div>
      ${failed.length ? `<h2 class="pr-h2">失败（不自动重试）</h2><div class="pr-task-list">${failed.map(card).join("")}</div>` : ""}`
      : emptyBox("暂无工单。在工作台派活，或在群聊/单聊发消息后自动建单。", `<button class="pr-btn primary" data-desktop-tab="prism-home" type="button">去派活</button>`)}
  </div>`;
}

// ---------------- P13/P6 项目空间 ----------------
function renderProjects(state: ManagerSnapshot): string {
  const groups = sortedGroups(state);
  const selected = groups.find((g) => g.id === prismPage.selectedProjectId) ?? groups[0];
  if (!selected) {
    return `<div class="pr-page">${pageHead("项目空间")}
      ${emptyBox("还没有项目。项目即团队群聊，先用模板一键建群。", `<button class="pr-btn primary" data-desktop-tab="prism-newchat" type="button">发起对话 · 一键拉群</button>`)}</div>`;
  }
  const orders = (state.workOrders ?? []).filter((o) => o.groupId === selected.id);
  const tab = prismPage.projectTab;
  let body = "";
  if (tab === "overview") {
    const running = orders.filter((o) => o.status !== "done").slice(0, 5);
    const acts = selected.messages.slice(-5).reverse();
    body = `
      <div class="pr-project-hero"><div><small>${esc(selected.workflowMode || "commander")} · ${selected.members.length} 位成员</small>
        <h2>${esc(selected.name)}</h2><p>${esc(selected.sharedContext?.slice(0, 90) || "进入群聊继续推进这个项目。")}</p>
        <button class="pr-btn light" data-prism-open-group="${esc(selected.id)}" type="button">▶ 进入项目群聊</button></div></div>
      <div class="pr-two-cols">
        <section><div class="pr-section-head"><h2>正在进行</h2><span class="pr-spacer"></span>
          <button class="pr-link" data-prism-project-tab="tasks" type="button">全部任务 ${I.chev}</button></div>
          ${running.length ? running.map((o) => `<div class="pr-todo-row"><span class="pr-checkbox"></span><span class="pr-todo-title">${esc(o.title || o.content.slice(0, 36))}</span><small>${fmtDate(o.updatedAtMs)}</small></div>`).join("") : emptyBox("暂无进行中的工单。")}
          <h2 class="pr-h2">最近素材</h2>
          ${(state.notes ?? []).length ? (state.notes ?? []).slice(0, 3).map((n) => `<div class="pr-todo-row"><span class="pr-todo-title">${esc(n.title || "未命名笔记")}</span><small>${fmtDate(n.updatedAtMs)}</small></div>`).join("") : emptyBox("暂无素材笔记。")}
        </section>
        <section class="pr-card"><h3>项目动态</h3>
          ${acts.length ? acts.map((m) => `<div class="pr-activity-row static">${avatar(m.senderName || "主", "sm")}<span class="pr-activity-text"><b>${esc(m.senderName || "主理人")}</b> ${esc(m.content.slice(0, 48))}<br><small>${relTime(m.createdAtMs)}</small></span></div>`).join("") : emptyBox("暂无动态。")}
          <button class="pr-btn ghost full" data-prism-open-group="${esc(selected.id)}" type="button">进入项目群聊</button>
        </section>
      </div>`;
  } else if (tab === "assets") {
    const notes = state.notes ?? [];
    body = notes.length ? `<div class="pr-card-list">${notes.map((n) => `<div class="pr-card"><b>${esc(n.title || "未命名笔记")}</b><p>${esc(n.content.slice(0, 120))}</p><small>${fmtDate(n.updatedAtMs)}${n.tags?.length ? ` · ${esc(n.tags.join(" / "))}` : ""}</small></div>`).join("")}</div>`
      : emptyBox("素材库暂无笔记。", `<button class="pr-btn primary" data-desktop-tab="notes" type="button">打开笔记本</button>`);
  } else if (tab === "tasks") {
    body = orders.length ? `<div class="pr-task-list">${orders.map((o) => `<div class="pr-task-card"><span class="pr-tag">${esc(o.status)}</span><b>${esc(o.title || o.content.slice(0, 40))}</b><p>${esc(o.content.slice(0, 100))}</p><small>${fmtDate(o.updatedAtMs)} ${fmtTime(o.updatedAtMs)}</small></div>`).join("")}</div>`
      : emptyBox("该项目暂无工单。");
  } else if (tab === "versions") {
    const done = orders.filter((o) => o.status === "done");
    body = `<div class="pr-two-cols"><section>
      <h2 class="pr-h2">交付记录</h2>
      ${done.length ? done.map((o) => `<div class="pr-card"><b>${esc(o.title || o.content.slice(0, 40))}</b><p>${esc(o.content.slice(0, 100))}</p><small>完成于 ${fmtDate(o.updatedAtMs)} ${fmtTime(o.updatedAtMs)} · 仅群内分享</small>
        <div><button class="pr-mini" data-prism-open-group="${esc(selected.id)}" type="button">查看群消息</button></div></div>`).join("") : emptyBox("暂无已完成交付。工单完成后会出现在这里。")}
      </section><section class="pr-card"><h3>版本记录</h3>
      <p class="pr-muted">版本与文件交付随工单和群聊消息留痕；独立文件版本库尚未接入，不编造版本号。</p>
      <button class="pr-btn ghost full" data-prism-open-group="${esc(selected.id)}" type="button">到群聊查看原件</button></section></div>`;
  } else {
    body = `<div class="pr-member-grid">${selected.memberRoles.map((r) => {
      const acc = state.accounts.find((a) => a.providerId === r.member.providerId && a.uuid === r.member.uuid);
      return `<div class="pr-card pr-member-card">${avatar((r.role || "成").split("·")[0])}<b>${esc((r.role || "成员").replace(/\[prism-role:[^\]]+\]/g, "").trim())}</b>
        <small>${esc(acc?.alias ?? "未绑账号")}${acc?.quotaPercent != null ? ` · 额度 ${Math.round(acc.quotaPercent)}%` : ""}</small></div>`;
    }).join("") || emptyBox("暂无成员角色。")}</div>
    <button class="pr-btn ghost" data-desktop-tab="contacts" type="button">成员与账号管理</button>`;
  }
  return `<div class="pr-page">
    ${pageHead("项目空间", `<label class="pr-select">${I.folder}<select id="pr-project-select">
      ${groups.map((g) => `<option value="${esc(g.id)}" ${g.id === selected.id ? "selected" : ""}>${esc(g.name)}</option>`).join("")}</select></label>
      <button class="pr-btn ghost" data-desktop-tab="prism-newchat" type="button">邀请成员</button>`)}
    <div class="pr-project-title"><h2>${esc(selected.name)}</h2>${memberAvatars(state, selected)}</div>
    ${subTabs([["overview", "项目概览"], ["assets", "素材库"], ["tasks", "项目任务"], ["versions", "版本与交付"], ["members", "成员"]], tab, "prism-project-tab")}
    ${body}
  </div>`;
}

// ---------------- P8 运营日历 ----------------
function renderCalendar(state: ManagerSnapshot): string {
  const base = new Date();
  base.setDate(1);
  base.setMonth(base.getMonth() + prismPage.calendarOffset);
  const year = base.getFullYear(), month = base.getMonth();
  const firstDow = (new Date(year, month, 1).getDay() + 6) % 7; // 周一为首
  const days = new Date(year, month + 1, 0).getDate();
  const today = new Date();
  const byDay = new Map<number, WorkOrder[]>();
  for (const o of state.workOrders ?? []) {
    const d = new Date(o.updatedAtMs);
    if (d.getFullYear() === year && d.getMonth() === month) {
      const arr = byDay.get(d.getDate()) ?? [];
      arr.push(o);
      byDay.set(d.getDate(), arr);
    }
  }
  const cells: string[] = [];
  for (let i = 0; i < firstDow; i++) cells.push(`<div class="pr-cal-cell dim"></div>`);
  for (let d = 1; d <= days; d++) {
    const list = byDay.get(d) ?? [];
    const isToday = today.getFullYear() === year && today.getMonth() === month && today.getDate() === d;
    cells.push(`<div class="pr-cal-cell ${isToday ? "today" : ""}"><span class="pr-cal-day">${d}</span>
      ${list.slice(0, 2).map((o) => `<span class="pr-cal-event">${esc((o.title || o.content).slice(0, 10))}</span>`).join("")}
      ${list.length > 2 ? `<small>+${list.length - 2} 项</small>` : ""}</div>`);
  }
  const todayOrders = (state.workOrders ?? []).filter((o) => {
    const d = new Date(o.updatedAtMs);
    return d.toDateString() === today.toDateString();
  });
  return `<div class="pr-page">
    ${pageHead("运营日历", `<button class="pr-btn ghost" data-desktop-tab="prism-projects" type="button">全部项目</button>
      <button class="pr-btn primary" data-desktop-tab="prism-home" type="button">＋ 新建日程</button>`)}
    <div class="pr-cal-layout">
      <section class="pr-card">
        <div class="pr-cal-head"><h2>${year} 年 ${month + 1} 月</h2>
          <button class="pr-icon-btn" data-prism-cal="-1" type="button">‹</button>
          <button class="pr-icon-btn" data-prism-cal="1" type="button">›</button>
          <button class="pr-mini" data-prism-cal="0" type="button">今天</button>
          <span class="pr-spacer"></span><span class="pr-seg"><b>月</b><span>周</span><span>日</span></span></div>
        <div class="pr-cal-week">${["周一", "周二", "周三", "周四", "周五", "周六", "周日"].map((w) => `<span>${w}</span>`).join("")}</div>
        <div class="pr-cal-grid">${cells.join("")}</div>
        <p class="pr-muted">日历事件来自真实工单日期；独立排期数据尚未接入。</p>
      </section>
      <aside class="pr-card pr-cal-side">
        <h3>${today.getMonth() + 1} 月 ${today.getDate()} 日 <span class="pr-tag">今天</span></h3>
        <p class="pr-muted">共 ${todayOrders.length} 项日程</p>
        ${todayOrders.length ? todayOrders.map((o) => `<div class="pr-cal-today"><small>${fmtTime(o.updatedAtMs)}</small><b>${esc(o.title || o.content.slice(0, 32))}</b><p>${esc(o.content.slice(0, 60))}</p></div>`).join("") : emptyBox("今天暂无工单日程。")}
        <button class="pr-btn ghost full" data-desktop-tab="prism-home" type="button">＋ 添加当日日程</button>
      </aside>
    </div>
  </div>`;
}

// ---------------- P15/P16 知识库 ----------------
function renderKnowledge(state: ManagerSnapshot): string {
  const methods = effectiveRoleMethods(state);
  const notes = state.notes ?? [];
  const detailId = prismPage.knowledgeDetailId;
  if (detailId) {
    const m = methods.find((x) => x.id === detailId);
    const n = notes.find((x) => x.id === detailId);
    const role = m ? PRISM_ROLES.find((r) => r.roleId === m.roleId) : undefined;
    return `<div class="pr-page">
      ${pageHead(m?.name ?? n?.title ?? "资料详情", `<button class="pr-btn ghost" data-prism-knowledge-back="1" type="button">返回知识库</button>
        <button class="pr-btn primary" data-desktop-tab="prism-home" type="button">用于创作</button>`)}
      <div class="pr-two-cols">
        <section class="pr-card">
          ${m ? `<p class="pr-muted">${esc(role ? `${role.name} · ${role.title}` : m.roleId)} 整理 · 岗位方法</p><p class="pr-body-text">${esc(m.action)}</p>` : ""}
          ${n ? `<p class="pr-muted">${fmtDate(n.updatedAtMs)} 更新 · 笔记</p><p class="pr-body-text">${esc(n.content)}</p>` : ""}
          ${!m && !n ? emptyBox("资料不存在或已删除。") : ""}
        </section>
        <aside class="pr-card"><h3>可复用的经验</h3>
          <p class="pr-muted">发送时按成员岗位自动注入匹配方法（默认开），无需手动复制。</p>
          ${renderMethodInjectionRow(state)}
          <h3>关联资料</h3>
          ${methods.filter((x) => x.id !== detailId).slice(0, 3).map((x) => `<button class="pr-link-row" data-prism-knowledge-detail="${esc(x.id)}" type="button">${esc(x.name)} ${I.chev}</button>`).join("")}
        </aside>
      </div>
    </div>`;
  }
  const byRole = PRISM_ROLES.map((r) => ({ role: r, list: methods.filter((m) => m.roleId === r.roleId) })).filter((x) => x.list.length);
  return `<div class="pr-page">
    ${pageHead("知识库", `<button class="pr-btn primary" data-desktop-tab="notes" type="button">＋ 添加资料</button>`)}
    <div class="pr-search-big">${I.search}<input id="pr-knowledge-search" type="text" placeholder="搜索资料、作品、方法和复盘记录" /></div>
    ${subTabs([["all", "全部"], ["methods", "运营方法"], ["notes", "学习记录"], ["skills", "技能库"]], prismPage.knowledgeTab, "prism-knowledge-tab")}
    <h2 class="pr-h2">常用资料集</h2>
    <div class="pr-project-grid">${byRole.slice(0, 3).map(({ role, list }) => `
      <button class="pr-dataset-card" data-prism-knowledge-role="${esc(role.roleId)}" type="button">
        <span class="pr-project-cover small"></span><span><b>${esc(role.name)} · ${esc(role.title)}</b><small>${list.length} 项岗位方法</small></span>${I.chev}
      </button>`).join("")}</div>
    ${renderMethodInjectionRow(state)}
    <h2 class="pr-h2">最近更新</h2>
    <div class="pr-table">
      <div class="pr-table-head"><span>资料名称</span><span>分类</span><span>整理人</span><span>更新时间</span></div>
      ${notes.slice(0, 4).map((n) => `<button class="pr-table-row" data-prism-knowledge-detail="${esc(n.id)}" type="button">
        <span>${esc(n.title || "未命名笔记")}</span><span>学习记录</span><span>主理人</span><span>${relTime(n.updatedAtMs)}</span></button>`).join("")}
      ${methods.slice(0, 8).map((m) => {
        const role = PRISM_ROLES.find((r) => r.roleId === m.roleId);
        return `<button class="pr-table-row" data-prism-knowledge-detail="${esc(m.id)}" type="button">
          <span>${esc(m.name)}</span><span>岗位方法</span><span>${esc(role?.name ?? m.roleId)}</span><span>随包</span></button>`;
      }).join("")}
    </div>
  </div>`;
}

// ---------------- P7/P17-22 运营中心 ----------------
function renderOps(state: ManagerSnapshot): string {
  const tab = prismPage.opsTab;
  const orders = state.workOrders ?? [];
  const accounts = state.accounts;
  const head = `${pageHead("运营中心", `<button class="pr-btn ghost" data-desktop-tab="contacts" type="button">成员与账号</button>
    <button class="pr-btn ghost" data-prism-brain="tools" type="button">MCP/CLI 工具</button>
    <button class="pr-btn primary" data-prism-brain="gateway" type="button">网关与自配模型</button>`)}
    ${subTabs([["overview", "运营概览"], ["accounts", "账号总览"], ["schedule", "分发排期"], ["receipt", "发布回执"], ["inbox", "互动收件箱"], ["review", "作品复盘"], ["topics", "选题与对标"]], tab, "prism-ops-tab")}`;
  let body = "";
  if (tab === "overview") {
    const done = orders.filter((o) => o.status === "done").length;
    const stats: Array<[string, string, string]> = [
      ["团队成员", String(PRISM_ROLES.length), "命名角色"],
      ["项目群聊", String(state.groupChats.length), "真实群聊"],
      ["工单总数", String(orders.length), `已完成 ${done}`],
      ["绑定账号", String(accounts.length), "多账号隔离"],
    ];
    body = `<div class="pr-stat-row">${stats.map(([l, v, s]) => `<div class="pr-stat"><small>${l}</small><b>${v}</b><span>${s}</span></div>`).join("")}</div>
      <div class="pr-two-cols">
        <section class="pr-card"><h3>账号额度</h3>
          ${accounts.length ? accounts.slice(0, 6).map((a) => `<div class="pr-todo-row"><span class="pr-todo-title">${esc(a.alias)}</span>
            ${a.quotaPercent != null ? `<span class="pr-quota-bar"><i style="width:${Math.max(0, Math.min(100, a.quotaPercent))}%"></i></span><small>${Math.round(a.quotaPercent)}%</small>` : `<small>${esc(a.quotaText ?? "额度未知")}</small>`}</div>`).join("")
            : emptyBox("暂无绑定账号。", `<button class="pr-btn primary" data-desktop-tab="contacts" type="button">去添加账号</button>`)}
          <button class="pr-btn ghost" data-desktop-tab="pools" type="button">代理池</button>
          <button class="pr-btn ghost" data-desktop-tab="contacts" type="button">智能切号与账号管理</button>
        </section>
        <section class="pr-card"><h3>待跟进</h3>
          ${openOrders(state).slice(0, 5).map((o) => `<div class="pr-todo-row"><span class="pr-tag">${esc(o.status)}</span><span class="pr-todo-title">${esc(o.title || o.content.slice(0, 32))}</span><small>${relTime(o.updatedAtMs)}</small></div>`).join("") || emptyBox("暂无待跟进工单。")}
        </section>
      </div>
      <h2 class="pr-h2">工具与网关</h2>
      <div class="pr-two-cols"><section class="pr-card"><h3>MCP/CLI 工具注册表</h3>${renderToolRegistryTab(state)}</section>
      <section class="pr-card"><h3>网关上游（自配模型）</h3>${renderGatewayUpstreams(state)}</section></div>`;
  } else if (tab === "accounts") {
    body = `<h2 class="pr-h2">我的账号 <span class="pr-count-badge">${accounts.length}</span></h2>
      ${accounts.length ? `<div class="pr-project-grid">${accounts.map((a) => `
        <div class="pr-card"><b>${esc(a.alias)}</b><p class="pr-muted">${esc(a.providerId)} · ${esc(a.authState)}</p>
        <div class="pr-stat-inline"><span>额度</span><b>${a.quotaPercent != null ? `${Math.round(a.quotaPercent)}%` : "—"}</b></div>
        <small>${esc(a.quotaText ?? "平台指标未接入，不显示示例数据")}</small></div>`).join("")}</div>`
        : emptyBox("暂无账号。平台运营指标尚未接入，接入后按原周期展示。", `<button class="pr-btn primary" data-desktop-tab="contacts" type="button">管理账号</button>`)}
      <p class="pr-muted">小红书/抖音/视频号等平台账号数据未接入本应用，不编造粉丝与播放指标。</p>`;
  } else if (tab === "schedule") {
    const upcoming = openOrders(state).sort((a, b) => a.updatedAtMs - b.updatedAtMs);
    body = `<div class="pr-two-cols"><section class="pr-card"><h3>发布顺序（工单排期）</h3>
      ${upcoming.length ? upcoming.map((o) => `<div class="pr-todo-row"><small>${fmtDate(o.updatedAtMs)} ${fmtTime(o.updatedAtMs)}</small><span class="pr-todo-title">${esc(o.title || o.content.slice(0, 32))}</span><span class="pr-tag">${esc(o.status)}</span></div>`).join("") : emptyBox("暂无排期工单。")}
      </section><aside class="pr-card"><h3>人工发布包</h3><p class="pr-muted">平台自动发布未接入：请在对应平台手动发布，再回登记原帖链接。</p>
      <button class="pr-btn ghost full" data-desktop-tab="prism-calendar" type="button">运营日历</button></aside></div>`;
  } else if (tab === "receipt") {
    const done = orders.filter((o) => o.status === "done");
    body = `<h2 class="pr-h2">核对发布记录</h2>${done.length ? `<div class="pr-card-list">${done.map((o) => `<div class="pr-card"><b>${esc(o.title || o.content.slice(0, 40))}</b><p>${esc(o.content.slice(0, 100))}</p><small>完成 ${fmtDate(o.updatedAtMs)} ${fmtTime(o.updatedAtMs)} · 原帖 ID 待人工登记</small></div>`).join("")}</div>`
      : emptyBox("暂无已完成发布记录。原帖核验需人工登记，不自动抓取平台数据。")}`;
  } else if (tab === "inbox") {
    const msgs = sortedGroups(state).flatMap((g) => g.messages.slice(-2).map((m) => ({ g, m }))).slice(0, 8);
    body = `<div class="pr-two-cols"><section class="pr-card"><h3>待处理消息</h3>
      ${msgs.length ? msgs.map(({ g, m }) => `<button class="pr-activity-row" data-prism-open-group="${esc(g.id)}" type="button">${avatar(m.senderName || "主", "sm")}<span class="pr-activity-text"><b>${esc(m.senderName || "主理人")}</b> ${esc(m.content.slice(0, 40))}<br><small>${esc(g.name)} · ${relTime(m.createdAtMs)}</small></span></button>`).join("") : emptyBox("暂无消息。平台评论/私信未接入。")}
      </section><aside class="pr-card"><h3>说明</h3><p class="pr-muted">这里汇总团队群聊最新消息；小红书/抖音评论与私信尚未接入，不显示示例评论。</p></aside></div>`;
  } else if (tab === "review") {
    body = emptyBox("作品复盘数据（浏览/收藏/评论）尚未接入平台后台，不显示示例指标。接入后按原帖导出记录展示。")
      + `<div class="pr-stat-row">${["笔记浏览", "收藏", "评论", "主页访问", "有效咨询"].map((l) => `<div class="pr-stat"><small>${l}</small><b>—</b><span>待接入</span></div>`).join("")}</div>`;
  } else {
    const notes = state.notes ?? [];
    body = `<h2 class="pr-h2">选题库</h2>${notes.length ? `<div class="pr-card-list">${notes.map((n) => `<div class="pr-card"><b>${esc(n.title || "未命名选题")}</b><p>${esc(n.content.slice(0, 100))}</p><button class="pr-mini primary" data-desktop-tab="prism-home" type="button">交团队起稿</button></div>`).join("")}</div>`
      : emptyBox("选题库暂无笔记。来自原作、搜索和评论的选题先记到笔记本。", `<button class="pr-btn primary" data-desktop-tab="notes" type="button">打开笔记本</button>`)}`;
  }
  return `<div class="pr-page">${head}${body}</div>`;
}

// ---------------- P9 营销策划 ----------------
function renderMarketing(state: ManagerSnapshot): string {
  const tpl = effectiveTeamTemplates(state).find((t) => t.name === "内容与增长");
  const g = state.groupChats.find((x) => x.name.startsWith("内容与增长"));
  const orders = (state.workOrders ?? []).filter((o) => !g || o.groupId === g.id).slice(0, 5);
  return `<div class="pr-page">
    ${pageHead("营销策划", `${g ? `<button class="pr-btn ghost" data-prism-open-group="${esc(g.id)}" type="button">编辑方案（群聊）</button>` : tpl ? `<button class="pr-btn ghost" data-prism-tpl-create="${esc(tpl.id)}" type="button">一键建内容与增长群</button>` : ""}
      <button class="pr-btn primary" data-desktop-tab="prism-creative" type="button">创作笔记</button>`)}
    ${subTabs([["plan", "方案概览"], ["audience", "受众洞察"], ["channels", "渠道计划"], ["assets", "内容资产"], ["review", "效果复盘"]], prismPage.marketingTab, "prism-marketing-tab")}
    <div class="pr-marketing-hero"><div><small>内容与增长 · 方案概览</small>
      <h2>把方案交给团队，一起推进。</h2>
      <p>核心人群与推广周期在群聊方案中确认后，这里汇总渠道分工与内容资产。</p>
      ${g ? `<button class="pr-btn primary" data-prism-open-group="${esc(g.id)}" type="button">进入内容与增长群</button>` : ""}</div>
      <div class="pr-marketing-cover"></div></div>
    <div class="pr-two-cols">
      <section class="pr-card"><h3>渠道分工</h3>
        ${[["小红书", "图文笔记与收藏", "阿禾"], ["抖音", "短视频与主页访问", "江屿"], ["老客社群", "试吃/活动邀约", "陆遥"]].map(([c, d, who]) => `
          <div class="pr-todo-row"><span class="pr-tag">${c}</span><span class="pr-todo-title">${d}</span>${avatar(who, "sm")}<small>${who}</small></div>`).join("")}
        <p class="pr-muted">渠道指标未接入平台后台，不显示示例数据。</p></section>
      <section class="pr-card"><h3>方案工单</h3>
        ${orders.length ? orders.map((o) => `<div class="pr-todo-row"><span class="pr-tag">${esc(o.status)}</span><span class="pr-todo-title">${esc(o.title || o.content.slice(0, 32))}</span><small>${relTime(o.updatedAtMs)}</small></div>`).join("") : emptyBox("暂无营销工单，去工作台派活。")}
      </section>
    </div>
  </div>`;
}

// ---------------- P11/P4/P5/P10 创作空间 ----------------
function renderCreative(state: ManagerSnapshot): string {
  const view = prismPage.creativeView;
  if (view === "video") {
    const tools = state.toolRegistry ?? [];
    return `<div class="pr-page">
      ${pageHead("剪辑与声音", `<button class="pr-btn ghost" data-prism-creative-view="entry" type="button">返回创作空间</button>
        <button class="pr-btn primary" data-prism-creative-view="share" type="button">分享到群聊</button>`)}
      <div class="pr-two-cols pr-editor-cols">
        <section class="pr-card pr-video-stage"><div class="pr-video-placeholder"><span class="pr-play">▶</span><small>素材预览区 · 导入素材后显示</small></div>
          <div class="pr-timeline"><div class="pr-track"><span>画面</span><i></i></div>
          <div class="pr-track"><span>环境声</span><i class="wave"></i></div>
          <div class="pr-track"><span>配音</span><i class="wave alt"></i></div></div>
          <p class="pr-muted">内置剪辑引擎尚未接入；当前通过工具注册表调用剪映 MCP / 即梦 / LibTV 完成生成与剪辑。</p>
        </section>
        <aside class="pr-card"><h3>声音调整</h3>
          <p class="pr-muted">选中片段、起始时间与对比试听在剪辑工具中完成。</p>
          <h3>可用工具</h3>
          ${tools.length ? tools.map((t) => `<div class="pr-todo-row"><span class="pr-tag">${esc(t.kind)}</span><span class="pr-todo-title">${esc(t.name)}</span><small>${t.enabled ? "已启用" : "未启用"}</small></div>`).join("") : emptyBox("暂无工具模板。")}
          <button class="pr-btn primary full" data-prism-brain="tools" type="button">打开工具注册表</button>
        </aside>
      </div>
    </div>`;
  }
  if (view === "share") {
    const groups = sortedGroups(state);
    return `<div class="pr-page">${pageHead("分享到群聊", `<button class="pr-btn ghost" data-prism-creative-view="entry" type="button">取消</button>`)}
      <section class="pr-card pr-share-card"><h3>接收群聊</h3>
        <label class="pr-select full"><span class="pr-hash">#</span>
          <select id="pr-share-group">${groups.length ? groups.map((g) => `<option value="${esc(g.id)}">${esc(g.name)} · ${g.members.length} 位成员</option>`).join("") : `<option value="">暂无群聊，先一键建群</option>`}</select></label>
        <h3>分享内容</h3>
        <textarea id="pr-share-input" rows="4" placeholder="写一句分享说明，发送到所选群聊…"></textarea>
        <p class="pr-muted">只发送这条内容；私稿和后续修改均不共享。</p>
        <div class="pr-head-actions"><button class="pr-btn ghost" data-prism-creative-view="entry" type="button">取消</button>
        <button class="pr-btn primary" id="pr-share-send" type="button" ${groups.length ? "" : "disabled"}>确认分享</button></div>
      </section></div>`;
  }
  if (view === "note") {
    const notes = state.notes ?? [];
    const note = notes.find((n) => n.id === prismPage.selectedNoteId) ?? notes[0];
    return `<div class="pr-page">
      ${pageHead("图文笔记", `<button class="pr-btn ghost" data-prism-creative-view="entry" type="button">返回创作空间</button>
        <button class="pr-btn primary" data-prism-creative-view="share" type="button">分享私稿</button>`)}
      <div class="pr-two-cols pr-editor-cols">
        <section class="pr-card">
          ${note ? `<h2>${esc(note.title || "未命名笔记")}</h2><p class="pr-body-text">${esc(note.content)}</p>
            <p class="pr-muted">私稿已保存在笔记本 · ${fmtDate(note.updatedAtMs)} 更新</p>
            <button class="pr-btn ghost" data-desktop-tab="notes" type="button">在笔记本中编辑</button>`
            : emptyBox("暂无图文笔记。", `<button class="pr-btn primary" data-desktop-tab="notes" type="button">新建笔记</button>`)}
        </section>
        <aside class="pr-phone-preview"><h3>手机预览</h3>
          <div class="pr-phone"><div class="pr-phone-cover"></div>
          <b>${esc(note?.title || "笔记标题")}</b><p>${esc((note?.content ?? "正文预览").slice(0, 80))}</p>
          <small>说点什么…</small></div></aside>
      </div>
    </div>`;
  }
  const entries: Array<[string, string, string]> = [
    ["note", "图文笔记", "编排图片和正文，预览手机效果"],
    ["video", "脚本与分镜", "安排镜头、动作与台词"],
    ["video", "剪辑与声音", "剪切片段、对齐节奏、对比原声"],
    ["note", "视觉设计", "制作海报、首图与系列视觉"],
    ["video", "动效演示", "设计转场、关键帧和演示片段"],
    ["note", "自由写作", "记下灵感，独立起草一篇作品"],
  ];
  const notes = state.notes ?? [];
  return `<div class="pr-page">
    ${pageHead("创作空间", `<span class="pr-muted">新建内容默认仅自己可见</span>`)}
    <div class="pr-creative-grid">${entries.map(([v, t, d]) => `
      <button class="pr-creative-entry" data-prism-creative-view="${v}" type="button">
        <span class="pr-entry-icon">${I.pen}</span><span><b>${t}</b><small>${d}</small></span>${I.chev}</button>`).join("")}</div>
    <div class="pr-section-head"><h2>最近编辑</h2><span class="pr-spacer"></span>
      <button class="pr-link" data-desktop-tab="notes" type="button">全部笔记 ${I.chev}</button></div>
    ${notes.length ? `<div class="pr-project-grid">${notes.slice(0, 3).map((n) => `
      <button class="pr-project-card" data-prism-open-note="${esc(n.id)}" type="button">
        <span class="pr-project-cover"></span><span class="pr-project-body"><b>${esc(n.title || "未命名笔记")}</b>
        <span class="pr-project-meta"><small>图文笔记</small><small>${relTime(n.updatedAtMs)}</small></span></span></button>`).join("")}</div>`
      : emptyBox("暂无最近编辑。", `<button class="pr-btn primary" data-desktop-tab="notes" type="button">新建笔记</button>`)}
  </div>`;
}

// ---------------- P14 发起对话 ----------------
function renderNewChat(state: ManagerSnapshot): string {
  const templates = effectiveTeamTemplates(state);
  return `<div class="pr-page">
    ${pageHead("发起对话", `<div class="pr-search-inline">${I.search}<input id="pr-newchat-search" type="text" placeholder="搜索成员、岗位或群聊" /></div>`)}
    <h2 class="pr-h2">选择成员 <span class="pr-count-badge">${PRISM_ROLES.length}</span></h2>
    <div class="pr-member-grid">${PRISM_ROLES.map((r) => `
      <button class="pr-card pr-member-card" data-prism-open-director="1" type="button">
        ${avatar(r.name, "lg")}<b>${esc(r.name)}</b><small>${esc(r.title)}</small></button>`).join("")}</div>
    <h2 class="pr-h2">进入群聊 <span class="pr-count-badge">${templates.length}</span></h2>
    <div class="pr-two-cols">${templates.map((tpl) => {
      const g = state.groupChats.find((x) => x.name === tpl.name || x.name.startsWith(`${tpl.name}（`));
      const desc = tpl.roles.map((r) => r.title).join("、");
      return g
        ? `<button class="pr-group-entry" data-prism-open-group="${esc(g.id)}" type="button"><span class="pr-hash big">#</span>
            <span><b>${esc(tpl.name)}</b><small>${esc(desc)}</small></span>${memberAvatars(state, g)}${I.chev}</button>`
        : `<button class="pr-group-entry" data-prism-tpl-create="${esc(tpl.id)}" type="button"><span class="pr-hash big">#</span>
            <span><b>${esc(tpl.name)}</b><small>${esc(desc)} · 一键建群</small></span>${I.chev}</button>`;
    }).join("")}</div>
  </div>`;
}

export function renderPrismPage(state: ManagerSnapshot, tab: string): string {
  switch (tab) {
    case "prism-projects": return renderProjects(state);
    case "prism-tasks": return renderTasks(state);
    case "prism-calendar": return renderCalendar(state);
    case "prism-knowledge": return renderKnowledge(state);
    case "prism-ops": return renderOps(state);
    case "prism-marketing": return renderMarketing(state);
    case "prism-creative": return renderCreative(state);
    case "prism-newchat": return renderNewChat(state);
    default: return renderHome(state);
  }
}

export function prismPageTitle(tab: string): string {
  const map: Record<string, string> = {
    "prism-home": "工作台", "prism-projects": "项目空间", "prism-tasks": "任务中心",
    "prism-calendar": "运营日历", "prism-knowledge": "知识库", "prism-ops": "运营中心",
    "prism-marketing": "营销策划", "prism-creative": "创作空间", "prism-newchat": "发起对话",
    chats: "团队对话", contacts: "成员与账号", pools: "代理池", notes: "笔记本",
  };
  return map[tab] ?? "折光 PRISM";
}

// ---------------- 事件 ----------------
const SIDEBAR_W_KEY = "prism-sidebar-width";
export function bindPrismUiEvents(ctx: PrismUiCtx): void {
  // 侧栏宽度记忆 + 拖拽调宽（横屏内流式，不折叠成竖排）
  try {
    const saved = Number(localStorage.getItem(SIDEBAR_W_KEY));
    if (Number.isFinite(saved) && saved >= 196 && saved <= 340) {
      document.documentElement.style.setProperty("--pr-sidebar-w", `${saved}px`);
    }
  } catch { /* ignore */ }
  const resizer = document.querySelector<HTMLElement>("#pr-sidebar-resizer");
  resizer?.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    const startX = ev.clientX;
    const startW = document.querySelector<HTMLElement>(".pr-sidebar")?.getBoundingClientRect().width ?? 232;
    const move = (e: PointerEvent) => {
      const w = Math.max(196, Math.min(340, Math.round(startW + e.clientX - startX)));
      document.documentElement.style.setProperty("--pr-sidebar-w", `${w}px`);
      try { localStorage.setItem(SIDEBAR_W_KEY, String(w)); } catch { /* ignore */ }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
  // 数字滚动计数（数据更新时，减动效时直接显示）
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  document.querySelectorAll<HTMLElement>(".pr-stat b").forEach((el) => {
    const target = Number(el.textContent?.replace(/[^\d.]/g, ""));
    if (!Number.isFinite(target) || target <= 0 || reduce) return;
    const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / 650);
      el.textContent = String(Math.round(target * (1 - Math.pow(1 - k, 3))));
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  document.querySelectorAll<HTMLElement>("[data-prism-open-group]").forEach((el) => {
    el.addEventListener("click", () => {
      const id = el.dataset.prismOpenGroup;
      if (id) ctx.openGroup(id);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-prism-open-director]").forEach((el) => {
    el.addEventListener("click", () => ctx.openChats());
  });
  document.querySelectorAll<HTMLElement>("[data-prism-search]").forEach((el) => {
    el.addEventListener("click", () => ctx.search());
  });
  document.querySelectorAll<HTMLElement>("[data-prism-open-account]").forEach((el) => {
    el.addEventListener("click", () => ctx.openAccount());
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-brain]").forEach((el) => {
    el.addEventListener("click", () => ctx.openBrain(el.dataset.prismBrain as never));
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-chip]").forEach((el) => {
    el.addEventListener("click", () => {
      const input = document.querySelector<HTMLTextAreaElement>("#pr-home-input");
      if (input) {
        input.value = input.value ? `${input.value}\n${el.dataset.prismChip}：` : `${el.dataset.prismChip}：`;
        prismPage.homeDraft = input.value;
        input.focus();
      }
    });
  });
  const homeInput = document.querySelector<HTMLTextAreaElement>("#pr-home-input");
  homeInput?.addEventListener("input", () => { prismPage.homeDraft = homeInput.value; });
  document.querySelector("#pr-home-send")?.addEventListener("click", async () => {
    const groupId = document.querySelector<HTMLSelectElement>("#pr-home-group")?.value ?? "";
    const role = document.querySelector<HTMLSelectElement>("#pr-home-role")?.value ?? "林岚";
    const content = homeInput?.value.trim() ?? "";
    if (!groupId) { ctx.notice("先一键建群，再派活"); return; }
    if (!content) { ctx.notice("先写一句想做什么"); homeInput?.focus(); return; }
    const ok = await ctx.dispatchToGroup(groupId, `@${role} ${content}`);
    if (ok) prismPage.homeDraft = "";
  });
  document.querySelector("#pr-share-send")?.addEventListener("click", async () => {
    const groupId = document.querySelector<HTMLSelectElement>("#pr-share-group")?.value ?? "";
    const content = document.querySelector<HTMLTextAreaElement>("#pr-share-input")?.value.trim() ?? "";
    if (!groupId || !content) { ctx.notice("选群聊并写一句分享说明"); return; }
    const ok = await ctx.dispatchToGroup(groupId, content);
    if (ok) prismPage.creativeView = "entry";
  });
  const subtab = (attr: string, apply: (v: string) => void) => {
    document.querySelectorAll<HTMLButtonElement>(`[data-${attr}]`).forEach((el) => {
      el.addEventListener("click", () => {
        const v = el.dataset[attr.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())];
        if (v) { apply(v); ctx.rerender(); }
      });
    });
  };
  subtab("prism-ops-tab", (v) => { prismPage.opsTab = v; });
  subtab("prism-project-tab", (v) => { prismPage.projectTab = v; });
  subtab("prism-knowledge-tab", (v) => { prismPage.knowledgeTab = v; prismPage.knowledgeDetailId = ""; });
  subtab("prism-creative-view", (v) => { prismPage.creativeView = v; });
  subtab("prism-task-tab", (v) => { prismPage.taskTab = v; });
  subtab("prism-marketing-tab", (v) => { prismPage.marketingTab = v; });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-knowledge-detail]").forEach((el) => {
    el.addEventListener("click", () => { prismPage.knowledgeDetailId = el.dataset.prismKnowledgeDetail ?? ""; ctx.rerender(); });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-knowledge-back]").forEach((el) => {
    el.addEventListener("click", () => { prismPage.knowledgeDetailId = ""; ctx.rerender(); });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-open-note]").forEach((el) => {
    el.addEventListener("click", () => {
      prismPage.selectedNoteId = el.dataset.prismOpenNote ?? "";
      prismPage.creativeView = "note";
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-cal]").forEach((el) => {
    el.addEventListener("click", () => {
      const v = Number(el.dataset.prismCal ?? "0");
      prismPage.calendarOffset = v === 0 ? 0 : prismPage.calendarOffset + v;
      ctx.rerender();
    });
  });
  document.querySelector<HTMLSelectElement>("#pr-project-select")?.addEventListener("change", (ev) => {
    prismPage.selectedProjectId = (ev.target as HTMLSelectElement).value;
    ctx.rerender();
  });
}
