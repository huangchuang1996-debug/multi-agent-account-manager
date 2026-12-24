import { libraryState, loadLibrary } from "./prism-library";
import { workingView, portfolio, bindPortfolio, maintenance } from "./prism-portfolio";
import { calendarItems, focusBar, bindFocus, agendaGrid } from "./prism-focus";
import { businessHighlights, businessMilestones } from "./prism-business";
import { renderSeatEvidence } from "./prism-chat-seat";
import { LocalTeamRequests } from "./prism-context";
import { businessView, categories, directorAccount, recall } from "./prism-memory";
import { bindDecisions, renderDecisions, resetDecisions, openPendingDecisions, waiting } from "./prism-decisions";
import { dayIndex, weekOf, managedOrder, planFilters, planRows, readSchedule, renderPlan, statusName } from "./prism-plan";
import { autoResizeComposerTextarea } from "./composer-size";
import {
  approvalInboxItems,
  approvalInboxStatusLabel,
  approvalInboxTodoCount,
  approvalInboxTodoRows,
  visibleApprovalInboxItems,
} from "./prism-approval-inbox";
// 折光 PRISM 桌面横屏 UI（按用户 22 页设计稿还原，横屏三栏，不做竖屏改版）。
// 只做前端页面与导航：数据全部来自 ManagerSnapshot 真实数据，无数据处空状态，不编造业务指标。
import type {
  AccountKey,
  DirectUploadAttachment,
  PickedLocalAttachment,
  CalendarEvent,
  GroupChatRecord,
  HomeTodo,
  ManagerSnapshot,
  PrismMember,
  TeamAuditEntry,
  TeamRole,
  TeamSession,
  TeamUser,
  TeamUserInput,
  WorkOrder,
} from "./types";
import {
  AGENT_GROUP_LABEL,
  accountKeyId,
  accountOccupancy,
  availablePrismAccount,
  byRemainingQuota,
  prismQuota,
  directMemberRoutes,
  PRISM_ROLES,
  agentAccountTag,
  agentGroupOf,
  analyzeRequirement,
  autoTeamDoneMark,
  bindAccountsForMembers,
  createWorkOrderFor,
  effectiveActivityPrefs,
  dissolveTeam,
  effectiveHomeTodos,
  effectivePrismMembers,
  effectiveProjectCardPrefs,
  effectiveTeamPositions,
  effectiveTeamTemplates,
  groupAutoTeamPaused,
  groupForTemplate,
  hasAutoTeamDoneMark,
  hasDismissTeamMarker,
  parsePrismRoleLabel,
  stripSystemMarks,
  leadMember,
  memberForPosition,
  memberOrSynthetic,
  memberRoleId,
  memberSlot,
  parseAutoTeamMarker,
  parsePrismRoleId,
  parseRecruitMarker,
  prismEsc,
  prismRoleLabel,
  recruitIntoGroup,
  renderGatewayUpstreams,
  renderMethodInjectionRow,
  renderToolRegistryTab,
  saveComboAsTemplate,
  ScopeGuard,
  showUndoToast,
  snapshotInvoke,
  teamGate,
  teamPositionName,
  updateGroupMembers,
  withAutoTeamProtocol,
  workOrderPositionId,
  type AgentGroupId,
} from "./prism-team";

export { showUndoToast as showPrismUndoToast };

import { bindOffice, officePage, connectionsPage, acceptTopic } from "./prism-office";
import { renderTeamV2Panel, buildMissingPersonaMembers, planTeamV2Migration, validateMemberRoundtrip } from "./prism-team-v2";
import { labelHomeBusinessLines, mountM3Shell, releaseM3ShellColumnBubble } from "./prism-m3-shell";

export const PRISM_PAGE_TABS = [
  "prism-office", "prism-connect",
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
  syncOverlay(): void;
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  getState(): ManagerSnapshot | null;
  setState(s: ManagerSnapshot): void;
  openOffice?(): void;
  openOpsTeam(): void;
  openBrain(tab: "model" | "computer" | "mcp" | "gateway" | "tools" | "workorders"): void;
  openGroup(groupId: string): void;
  openChats(): void;
  openDirect(account: AccountKey, memberName: string): void;
  prepareUploads(files: PickedLocalAttachment[]): Promise<DirectUploadAttachment[]>;
  pickFiles(store: UploadStore, key: string, input: string): Promise<void>;
  appendFiles(files: File[], store: UploadStore, key: string): Promise<void>;
  dispatchToGroup(groupId: string, content: string, attachments?: DirectUploadAttachment[], options?: { skipWorkOrder?: boolean }): Promise<boolean>;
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
  labOpen: false,
  knowledgeProject: "",
  knowledgeLimit: 20,
  knowledgeTab: "all" as string,
  knowledgeDetailId: "" as string, // method id or note id
  creativeView: "entry" as string, // entry|note|share
  selectedNoteId: "" as string,
  calendarDay: 0,
  calendarOffset: 0,
  taskView: "kanban" as string,
  taskTab: "all" as string,
  plan: planFilters(),
  taskPositionFilter: "all" as string,
  marketingTab: "plan" as string,
  homeDraft: "",
  // 团队账号 UI 状态（纯前端）
  ownerMenuOpen: false,
  loginOpen: false,
  loginUsername: "",
  loginNotice: "",
  teamFormOpen: false,
  editingTeamUserId: "" as string, // 空=新增
  teamNotice: "",
  teamBusy: false,
  teamRecoverArmed: false, // R3-04 误开团队模式恢复关闭的两段确认
  confirmDeleteTeamUserId: "",
  // 可编辑实体 UI 状态
  openMenu: "" as string, // group:<id>|project:<id>|activity:<id>
  editingMemberId: "" as string, // ""=无，"new"=新增，其余=成员 id
  memberNotice: "",
  groupEditMode: "" as string, // ""|rename|members（配合 groupEditId）
  groupEditId: "",
  todoFormOpen: false,
  editingTodoId: "" as string,
  editingWorkOrderId: "" as string,
  homeAsk: "" as string, // 总监追问气泡
  homeOwnerId: "",
  homeTeamExcluded: [] as string[], // 预览条里被移除的岗位 id
  homeTeamName: "" as string,
  homeTeamNameEdited: false,
  homeBusy: false,
  lastTeam: null as null | {
    groupId: string; name: string; memberNames: string[]; unboundNames: string[];
    notes: string[]; orderTitles: string[]; summary: string;
  },
  taskRenderLimit: 50,
  returnOrderId: "" as string, // 审批退回理由输入中的工单
  agentFormOpen: false,
  agentFormPreset: "" as string, // dot|codex_cli|custom
  agentNotice: "",
  agentTestResult: "" as string,
  groupFiles: null as null | { groupId: string; files: GroupFileItem[] },
  groupFilesLoading: false,
  storageUsage: null as null | StorageUsage,
  storageLoading: false,
  systemNotice: "",
  calendarFormOpen: false,
  editingCalendarId: "" as string,
  knowledgeQuery: "" as string,
  knowledgeRole: "" as string, // 资料集按角色筛选（roleId）
  newChatQuery: "" as string,
  homeDraftOwner: "" as string, // 草稿作用域（团队用户名/single/unauth），切换即隔离
};

export interface GroupFileItem {
  msgId: string; name: string; url: string; localPath: string;
  mimeType: string; sizeBytes: number; senderName: string; createdAtMs: number;
}
export interface StorageUsage {
  totalBytes: number; storeBytes: number;
  groupBytes: Array<{ groupId: string; name: string; bytes: number }>;
}

const esc = prismEsc;

// ---------------- 团队账号权限（单人模式全开零变化；无权限只隐藏入口不拦截） ----------------
export interface TeamPerms {
  teamMode: boolean;
  session: TeamSession | null;
  role: TeamRole | null; // 单人模式为 null
  positions: string[]; // 岗位 id 列表（权限第二维）
  canAdmin: boolean; // 工具注册表编辑/网关/账号管理/团队成员管理
  canWrite: boolean; // 工单操作/新建群聊等写入口
  canApprove: boolean; // 总监/主审岗位审结入口
  canDispatch: boolean; // 岗位 canDispatch 维度的派活入口
}

function normRole(v: unknown): TeamRole {
  return v === "admin" || v === "member" ? v : "readonly";
}
function normStrList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
export function normTeamSession(state: ManagerSnapshot): TeamSession | null {
  const raw = state.teamSession as Partial<TeamSession> | null | undefined;
  if (!raw || typeof raw.username !== "string" || !raw.username.trim()) return null;
  return {
    username: raw.username,
    displayName: typeof raw.displayName === "string" && raw.displayName.trim() ? raw.displayName : raw.username,
    role: normRole(raw.role),
    projectIds: normStrList(raw.projectIds),
    positions: normStrList(raw.positions),
  };
}
export function teamPerms(state: ManagerSnapshot): TeamPerms {
  const gate = teamGate(state);
  return {
    teamMode: gate.teamMode,
    session: gate.teamMode ? normTeamSession(state) : null,
    role: gate.role,
    positions: gate.positions,
    canAdmin: gate.canAdmin,
    canWrite: gate.canWrite,
    canApprove: gate.canApprove,
    canDispatch: gate.canDispatch,
  };
}
/** 本机状态作用域：团队模式按登录用户名隔离，单人模式 single，未登录 unauth。 */
export function prismOwnerKey(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  if (!perms.teamMode) return "single";
  return perms.session ? `team:${perms.session.username}` : "team:unauth";
}
function homeDraftStorageKey(state: ManagerSnapshot): string {
  return `prism-home-draft:${prismOwnerKey(state)}`;
}
function notifySeenKey(state: ManagerSnapshot): string {
  return `prism-notify-seen:${prismOwnerKey(state)}`;
}
function notifySystemSeenKey(state: ManagerSnapshot): string {
  return `prism-notify-system-seen:${prismOwnerKey(state)}`;
}
type UploadStore = Record<string, PickedLocalAttachment[]>;
let uploads: UploadStore = {};
let shareGroup = "";
let shareText = "";
let shareBusy = false;
const activeFileSends = new Set<string>();

function uploadControls(key: string, label = "添加文件", busy = false): string {
  const files = uploads[key] ?? [];
  return `<button type="button" class="pr-btn ghost pr-file-action" data-pr-pick="${esc(key)}" title="选择本机文件，最多 6 个" ${busy ? "disabled" : ""}>${I.plus}${esc(label)}</button>
    <input hidden type="file" multiple id="pr-picker-${esc(key)}" data-pr-file-input="${esc(key)}" />
    <div class="pr-upload-tray" aria-live="polite">${files.map((f,i) =>
      `<div class="pr-upload-item"><span title="${esc(f.name)}">${esc(f.name)}</span><small>${fmtBytes(f.size)}${!f.dataBase64 && f.localPath && f.isBinary ? " · 仅路径" : ""}</small>
        <button type="button" aria-label="移除附件 ${esc(f.name)}" data-pr-remove="${esc(key)}" data-index="${i}" ${busy ? "disabled" : ""}>×</button></div>`).join("")}</div>`;
}

function bindUploadControls(ctx: PrismUiCtx): void {
  document.querySelectorAll<HTMLButtonElement>("[data-pr-pick]").forEach(btn => {
    const key = btn.dataset.prPick!;
    btn.addEventListener("click", () => {
      void ctx.pickFiles(uploads, key, "#pr-picker-" + CSS.escape(key));
    });
  });
  document.querySelectorAll<HTMLInputElement>("[data-pr-file-input]").forEach(input => {
    input.addEventListener("change", () => {
      const files = Array.from(input.files ?? []);
      input.value = "";
      if (files.length) void ctx.appendFiles(files, uploads, input.dataset.prFileInput!);
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-pr-remove]").forEach(btn => {
    btn.addEventListener("click", () => {
      uploads[btn.dataset.prRemove!]?.splice(Number(btn.dataset.index),1);
      ctx.rerender();
    });
  });
  for (const key of ["home","share"]) {
    const el=document.querySelector<HTMLTextAreaElement>("#pr-"+key+"-input");
    if (!el) continue;
    autoResizeComposerTextarea(el);
    el.addEventListener("input", () => {
      if (key === "share") shareText=el.value;
      autoResizeComposerTextarea(el);
    });
    el.addEventListener("paste", ev => {
      const files=Array.from(ev.clipboardData?.files ?? []);
      if (!files.length) return;
      ev.preventDefault();
      void ctx.appendFiles(files,uploads,key);
    });
    const zone=el.closest<HTMLElement>(".pr-composer,.pr-share-card") ?? el;
    zone.addEventListener("dragover", ev => ev.preventDefault());
    zone.addEventListener("drop", ev => {
      ev.preventDefault();
      const files=Array.from(ev.dataTransfer?.files ?? []);
      if (files.length) void ctx.appendFiles(files,uploads,key);
    });
  }
}

/** 切换成员时隔离工作台草稿：内存草稿换成新成员自己的（旧成员草稿已按其作用域落盘，不串号）。 */
function syncHomeDraftScope(state: ManagerSnapshot): void {
  const owner = prismOwnerKey(state);
  if (prismPage.homeDraftOwner === owner) return;
  prismPage.homeDraftOwner = owner;
  resetDecisions();
  prismPage.labOpen = false;
  prismPage.knowledgeQuery = prismPage.knowledgeDetailId = prismPage.knowledgeRole = prismPage.knowledgeProject = "";
  prismPage.knowledgeLimit = 20;
  prismPage.knowledgeTab = "all";
  prismPage.plan = planFilters();
  prismPage.editingTodoId = prismPage.editingWorkOrderId = "";
  prismPage.todoFormOpen = false;
  uploads = {};
  shareText = shareGroup = "";
  shareBusy = false;
  prismPage.homeAsk = "";
  prismPage.homeOwnerId = "";
  prismPage.homeTeamExcluded = [];
  prismPage.homeTeamName = "";
  prismPage.homeTeamNameEdited = false;
  prismPage.lastTeam = null;
  try {
    localStorage.removeItem("prism-home-draft"); // 旧全局草稿无法归属，直接清除不串号
    prismPage.homeDraft = localStorage.getItem(homeDraftStorageKey(state)) ?? "";
  } catch {
    prismPage.homeDraft = "";
  }
}
function saveHomeDraft(state: ManagerSnapshot | null, value: string): void {
  prismPage.homeDraft = value;
  if (!state) return;
  try { localStorage.setItem(homeDraftStorageKey(state), value); } catch { /* ignore */ }
}

/** 群文件 URL scheme 白名单：http/https/blob/data 图片，其余（javascript:/data:text/html/相对路径等）不渲染链接。 */
function safeGroupFileUrl(raw: string | null | undefined): string {
  const url = (raw ?? "").trim();
  if (!url) return "";
  if (/^https?:\/\//i.test(url) || /^blob:/i.test(url)) return url;
  if (/^data:image\/(png|jpe?g|gif|webp|bmp|avif);/i.test(url)) return url;
  return "";
}

function positionTags(state: ManagerSnapshot, ids: string[]): string {
  if (!ids.length) return `<span class="pr-position-tag muted">未绑岗位</span>`;
  return ids.map((id) => `<span class="pr-position-tag">${esc(teamPositionName(state, id))}</span>`).join(" ");
}
export function normTeamUsers(state: ManagerSnapshot): TeamUser[] {
  const list = Array.isArray(state.teamUsers) ? state.teamUsers : [];
  return list
    .filter((u) => u && typeof u.username === "string")
    .map((u) => ({
      id: typeof u.id === "string" ? u.id : "",
      username: u.username,
      displayName: typeof u.displayName === "string" && u.displayName.trim() ? u.displayName : u.username,
      role: normRole(u.role),
      disabled: u.disabled === true,
      projectIds: normStrList(u.projectIds),
      positions: normStrList(u.positions),
      createdAtMs: Number(u.createdAtMs) || 0,
      lastLoginAtMs: Number(u.lastLoginAtMs) || 0,
    }));
}
export function normTeamAudit(state: ManagerSnapshot): TeamAuditEntry[] {
  const list = Array.isArray(state.teamAudit) ? state.teamAudit : [];
  return list
    .filter((a) => a && typeof a === "object")
    .map((a) => ({
      id: typeof a.id === "string" ? a.id : "",
      tsMs: Number(a.tsMs) || 0,
      username: typeof a.username === "string" ? a.username : "",
      action: typeof a.action === "string" ? a.action : "",
      detail: typeof a.detail === "string" ? a.detail : "",
    }))
    .sort((a, b) => b.tsMs - a.tsMs);
}
export const TEAM_ROLE_LABEL: Record<TeamRole, string> = {
  admin: "管理员",
  member: "成员",
  readonly: "只读",
};
function roleBadge(role: TeamRole): string {
  return `<span class="pr-role-badge ${role}">${TEAM_ROLE_LABEL[role]}</span>`;
}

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
  people: icon('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20v-1.5c0-3 2.5-5 6.5-5s6.5 2 6.5 5V20m.5-15.5a3.5 3.5 0 0 1 0 7m2 3q3.5 1 3.5 5"/>'),
  chat: icon('<path d="M21 11a9 8.5 0 0 1-9 8.5c-1.6 0-2.5-.2-3.7-.7L3 21l1.5-5A9 8.5 0 1 1 21 11Z"/><path d="M8 10h8m-8 4h5"/>'),
  newChat: icon('<path d="M21 11a9 8.5 0 0 1-9 8.5c-1.6 0-2.5-.2-3.7-.7L3 21l1.5-5A9 8.5 0 1 1 21 11Z"/><path d="M9 11h6m-3-3v6"/>', 20),
  brain: icon('<path d="m12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6Z"/><path d="M19 2v4m-2-2h4"/>'),
  help: icon('<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 5 2.2c-1 .8-2 1-2 2.3M12 17h.01"/>'),
  shield: icon('<path d="M12 2 4 5v6q0 7 8 11 8-4 8-11V5Z"/><path d="m8.5 11.5 2.5 2.4 4.5-4.8"/>'),
  network: icon('<rect x="9" y="3" width="6" height="6" rx="1.5"/><path d="M12 9v4m-7 3v-3h14v3"/><rect x="2" y="16" width="6" height="5" rx="1.5"/><rect x="16" y="16" width="6" height="5" rx="1.5"/>'),
  chev: icon('<path d="m9 6 6 6-6 6"/>', 14),
};

// Use the template identity, not its position in search results.
const channelMarks = new Map([
  ["director-office", '<circle cx="12" cy="12" r="9"/><path d="m16.3 7.7-2.5 6.1-6.1 2.5 2.5-6.1Z" fill="currentColor" fill-opacity=".25"/><path d="M12 3v1m0 16v1M3 12h1m16 0h1"/>'],
  ["content-growth", '<path d="M3 19h18M5 19v-4m6 4v-7m6 7v-5M3 11l6-5 4 3 7-6m-5 0h5v5"/>'],
  ["film", '<path d="M3 10h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10l-.8-3.3a1.4 1.4 0 0 1 1.1-1.6L18 2.2a1.4 1.4 0 0 1 1.6 1.1l.7 3.2L3 10Zm3.4-5.4L10 8.5m2.8-5.2 3.6 3.9"/><path d="m10.5 13 3.5 2-3.5 2Z" fill="currentColor" stroke-width="1.1"/>'],
  ["product-demo", '<rect x="2.5" y="4" width="19" height="13" rx="2.5"/><path d="M12 17v4m-4 0h8"/><path d="m10 8 4.5 2.5L10 13Z" fill="currentColor" stroke-width="1.2"/>'],
]);

function channelIcon(templateId = "", large = false): string {
  const kind = templateId.replace(/^prism-(?:tpl|team)-/, "");
  const paths = channelMarks.get(kind);
  return `<span class="pr-channel-icon ${paths ? kind : "custom"}${large ? " big" : ""}" aria-hidden="true">${paths ? icon(paths, large ? 23 : 17) : I.chat}</span>`;
}

export function prismTitleIcon(tab: string): string {
  const icons: Record<string, string> = {
    "prism-office": I.people, "prism-connect": I.network, "prism-home": I.grid, "prism-projects": I.folder, "prism-tasks": I.check,
    "prism-calendar": I.cal, "prism-knowledge": I.book, "prism-ops": I.chart,
    "prism-marketing": I.mega, "prism-creative": I.pen, "prism-newchat": I.newChat,
    chats: I.chat, contacts: I.people, pools: I.network, notes: I.book,
  };
  return `<span class="pr-page-icon">${icons[tab] ?? I.grid}</span>`;
}

type ExitRow = { uuid: string; state: "unique" | "shared" | "failed" | "unknown"; group: number; count: number };
type ExitCheck = { scope: string; pending: boolean; time: number; rows: Map<string, ExitRow> };
let exitCheck: ExitCheck | undefined;

function canCheckExits(state: ManagerSnapshot) {
  return state.platform === "macos" && teamGate(state).canAdmin && state.accounts.length > 0;
}

// Only a local invalidation key. Do not retain URLs, tokens or the full snapshot.
function exitScope(state: ManagerSnapshot): string {
  const input = JSON.stringify([prismOwnerKey(state), state.accounts.map(a => [
    a.uuid, a.providerId, a.alias, a.proxyUrl, a.proxyPoolId, a.proxyPoolNodeId, a.proxyViaRelay, a.proxySessionNonce,
  ]), state.proxyPools, state.settings.relayProxy]);
  let hash = 0;
  for (let i = 0; i < input.length; i++) hash = Math.imul(hash ^ input.charCodeAt(i), 16777619);
  return prismOwnerKey(state) + "/" + hash;
}

function currentExitCheck(state: ManagerSnapshot) {
  if (exitCheck && (!canCheckExits(state) || exitCheck.scope !== exitScope(state))) exitCheck = undefined;
  return exitCheck;
}

export async function checkAccountExits(ctx: PrismUiCtx) {
  const state = ctx.getState();
  if (!state || !canCheckExits(state) || currentExitCheck(state)?.pending) return;
  const check: ExitCheck = { scope: exitScope(state), pending: true, time: 0, rows: new Map() };
  exitCheck = check;
  ctx.rerender();
  try {
    const rows = await ctx.invoke<ExitRow[]>("check_account_exits");
    const current = ctx.getState();
    if (!current || currentExitCheck(current) !== check) return;
    const byId = new Map(rows.map(row => [row.uuid, row]));
    if (byId.size !== current.accounts.length || current.accounts.some(a => !byId.has(a.uuid))) return;
    check.rows = byId;
    check.time = Date.now();
  } catch {
    // Do not surface raw transport errors or retain a previous successful scan.
  } finally {
    check.pending = false;
    if (exitCheck === check) ctx.rerender();
  }
}

export function renderExitBadge(state: ManagerSnapshot, uuid: string): string {
  if (!canCheckExits(state)) return "";
  const check = currentExitCheck(state);
  if (!check) return "";
  const row = check.rows.get(uuid);
  if (!row) return "";
  const labels = {
    unique: "独立出口", shared: `共用 #${row.group} · ${row.count} 个`,
    failed: "连接异常", unknown: "待确认",
  };
  const tips = {
    unique: "本次与其他已测账号出口不同，不代表长期固定",
    shared: `本次有 ${row.count} 个账号共用出口，第 ${row.group} 组`,
    failed: "线路未就绪或连接失败，请检查代理和网络后重测",
    unknown: "有账号未测全、使用动态线路或地址类型不同，暂无法确认独立",
  };
  return `<span class="pr-exit ${row.state}" title="${fmtTime(check.time)} · ${tips[row.state]}">${labels[row.state]}</span>`;
}

export function renderProfileSummary(state: ManagerSnapshot): string {
  const check = currentExitCheck(state);
  if (!canCheckExits(state)) return "";
  const profiles = new Set(state.accounts.map(a => a.uuid.trim().toLowerCase()));
  const conflict = profiles.has("") || profiles.size !== state.accounts.length;
  const system = state.accounts.filter(a => !a.proxyPoolId && !a.proxyUrl?.trim()).length;
  const configured = state.accounts.length - system;
  const measured = new Set(Array.from(check?.rows.values() ?? []).filter(row => row.group > 0).map(row => row.group)).size;
  const message = check?.pending ? "正在比对线路" : check?.time
    ? fmtTime(check.time) + (measured ? ` · 测得 ${measured} 个出口` : " · 暂无结果")
    : check ? "未完成，请重试" : "切换线路后请重测";
  const routes = [system && `${system} 个跟随系统网络`, configured && `${configured} 个已配代理`].filter(Boolean);
  return `<section class="pr-profile-summary${conflict ? " warn" : ""}" aria-label="账号隔离">
    ${conflict ? I.help : I.shield}<div><b>${conflict ? "网页资料标识异常" : `${profiles.size} 份独立网页资料`}</b>
    <small>${routes.join(" · ")}</small>
    <small>${conflict ? "请检查重复导入的账号" : "网页登录分开保存，公网 IP 可能相同"}</small>
    ${conflict ? "" : `<div class="pr-exit-actions">
      <button class="pr-mini" data-pr-check-exits type="button" ${check?.pending ? "disabled" : ""}
        title="通过 IPinfo 或 ipify 查询各账号线路，不发送账号资料">${check?.pending ? "检测中…" : check ? "重新检测" : "检测出口"}</button>
      <small role="status">${message}</small>
    </div>`}</div>
  </section>`;
}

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
  return (state.workOrders ?? []).filter((o) => o.status !== "done" && managedOrder(o));
}
function avatar(name: string, cls = ""): string {
  const index = PRISM_ROLES.findIndex((role) => role.name === name.trim());
  const ch = Array.from(name.trim())[0] ?? "主";
  if (index >= 0) return `<img class="pr-avatar ${cls}" alt="" draggable="false" src="/prism/portrait-${index + 1}.png" data-pr-avatar-fallback="${esc(ch)}" />`;
  return `<span class="pr-avatar ${cls}" aria-hidden="true">${esc(ch)}</span>`;
}
function memberPortrait(member: PrismMember, size: string): string {
  const custom = member.avatarChar && !member.name.startsWith(member.avatarChar);
  return avatar(custom ? member.avatarChar : member.name, size);
}

function rosterPortraits(names: string[], unit: string): string {
  const extra = names.length - 4;
  const label = names.length + " " + unit + " · " + names.join("、");
  return `<span class="pr-avatars" title="${esc(label)}" aria-label="${esc(label)}">${names.slice(0, 4).map(n => avatar(n, "sm")).join("")}${extra > 0 ? `<span class="pr-avatar sm pr-more-members">+${extra}</span>` : ""}</span>`;
}
function templatePortraits(roles: { name: string }[]): string {
  return rosterPortraits(roles.map(r => r.name), "个岗位");
}

function memberAvatars(state: ManagerSnapshot, g: GroupChatRecord): string {
  const names = g.members.map(m => {
    const role = g.memberRoles.find(r => accountKeyId(r.member) === accountKeyId(m))?.role;
    return role?.split("[prism-role:")[0].split("·")[0].trim()
      || state.accounts.find(a => accountKeyId(a) === accountKeyId(m))?.alias || "成员";
  });
  return rosterPortraits(names, "位成员");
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


// ---------------- 可编辑实体渲染助手（悬停 ⋯ 菜单 / 账号分组下拉） ----------------
function hoverMenu(menuKey: string, itemsHtml: string, label = "更多操作"): string {
  const open = prismPage.openMenu === menuKey;
  return `<span class="pr-menu-wrap">
    <button class="pr-hover-btn" data-pr-menu="${esc(menuKey)}" title="${esc(label)}" type="button" aria-expanded="${open}">⋯</button>
    ${open ? `<span class="pr-menu" role="menu">${itemsHtml}</span>` : ""}
  </span>`;
}
function menuItem(attr: string, value: string, label: string, danger = false): string {
  return `<button class="pr-menu-item ${danger ? "danger" : ""}" data-${attr}="${esc(value)}" type="button">${esc(label)}</button>`;
}

/** 账号下拉按智能体类型分组（Muse 号/Dot 号/Codex/自定义），显示额度与占用。 */
function accountOptionsGrouped(state: ManagerSnapshot, selected: AccountKey | null): string {
  const groups = new Map<AgentGroupId, Array<{ key: AccountKey; label: string }>>();
  const push = (key: AccountKey, label: string) => {
    const g = agentGroupOf(state, key);
    const arr = groups.get(g) ?? [];
    arr.push({ key, label });
    groups.set(g, arr);
  };
  for (const a of state.accounts) {
    const key = { providerId: a.providerId, uuid: a.uuid };
    const occ = accountOccupancy(state, key);
    const quota = a.quotaPercent != null ? ` · ${prismQuota(a).label}` : "";
    const occText = occ.count ? ` · 占用 ${occ.count}` : "";
    push(key, `${a.alias}（${agentAccountTag(state, key)}${quota}${occText}${a.authState !== "authenticated" ? " · 未登录" : ""}）`);
  }
  for (const e of state.externalAgents ?? []) {
    const key = { providerId: e.kind === "openai_api" ? "api" : "cli", uuid: e.id };
    const occ = accountOccupancy(state, key);
    push(key, `${e.name}（${agentAccountTag(state, key)}${occ.count ? ` · 占用 ${occ.count}` : ""}）`);
  }
  const order: AgentGroupId[] = ["muse", "dot", "codex", "custom"];
  return order
    .filter((g) => groups.has(g))
    .map((g) => `<optgroup label="${esc(AGENT_GROUP_LABEL[g])}">${(groups.get(g) ?? [])
      .map(({ key, label }) => `<option value="${esc(accountKeyId(key))}" ${selected && accountKeyId(selected) === accountKeyId(key) ? "selected" : ""}>${esc(label)}</option>`)
      .join("")}</optgroup>`)
    .join("");
}
function parseAccountKeyId(v: string): AccountKey | null {
  const i = v.indexOf(":");
  if (i <= 0) return null;
  return { providerId: v.slice(0, i), uuid: v.slice(i + 1) };
}

/** 群编辑面板（改名 / 增删成员+角色绑定），左栏与发起对话共用。 */
function renderGroupEditPanel(state: ManagerSnapshot, group: GroupChatRecord): string {
  if (prismPage.groupEditId !== group.id || !prismPage.groupEditMode) return "";
  if (prismPage.groupEditMode === "rename") {
    return `<div class="pr-edit-panel" data-pr-group-form="${esc(group.id)}">
      <label class="pr-field"><span>群名称</span>
        <input class="pr-input" data-group-name="1" maxlength="40" value="${esc(group.name)}" /></label>
      <div class="pr-head-actions">
        <button class="pr-btn ghost" data-pr-group-edit-cancel="1" type="button">取消</button>
        <button class="pr-btn primary" data-pr-group-rename-save="${esc(group.id)}" type="button">保存名称</button>
      </div></div>`;
  }
  const members = effectivePrismMembers(state);
  const rows: Array<{ key: AccountKey; label: string }> = [
    ...state.accounts.map((a) => ({ key: { providerId: a.providerId, uuid: a.uuid }, label: `${a.alias}（${agentAccountTag(state, { providerId: a.providerId, uuid: a.uuid })}）` })),
    ...(state.externalAgents ?? []).map((e) => ({
      key: { providerId: e.kind === "openai_api" ? "api" : "cli", uuid: e.id },
      label: `${e.name}（${agentAccountTag(state, { providerId: e.kind === "openai_api" ? "api" : "cli", uuid: e.id })}）`,
    })),
  ];
  return `<div class="pr-edit-panel" data-pr-group-form="${esc(group.id)}">
    <p class="pr-muted">勾选账号进群，并为每个账号绑定 AI 角色（memberRoles 同步写入，防串号标记不变）。</p>
    ${rows.length ? rows.map(({ key, label }) => {
      const inGroup = group.members.some((m) => accountKeyId(m) === accountKeyId(key));
      const roleId = parsePrismRoleId(group.memberRoles.find((r) => accountKeyId(r.member) === accountKeyId(key))?.role);
      return `<div class="pr-group-member-row">
        <label class="pr-check-chip"><input type="checkbox" data-group-member="${esc(accountKeyId(key))}" ${inGroup ? "checked" : ""} /><span>${esc(label)}</span></label>
        <select class="pr-input pr-inline-select" data-group-member-role="${esc(accountKeyId(key))}">
          <option value="">不绑角色</option>
          ${members.map((m) => `<option value="${esc(m.id)}" ${roleId === memberRoleId(m) ? "selected" : ""}>${esc(m.name)} · ${esc(m.title)}</option>`).join("")}
        </select></div>`;
    }).join("") : `<p class="pr-muted">暂无可用账号，先在运营中心「智能体账号」登录或添加。</p>`}
    <div class="pr-head-actions">
      <button class="pr-btn ghost" data-pr-group-edit-cancel="1" type="button">取消</button>
      <button class="pr-btn primary" data-pr-group-members-save="${esc(group.id)}" type="button">保存成员</button>
    </div></div>`;
}

function groupMenuItems(group: GroupChatRecord): string {
  return [
    menuItem("pr-group-rename", group.id, "改名"),
    menuItem("pr-group-members", group.id, "增删成员"),
    menuItem("pr-group-delete", group.id, "删除群", true),
  ].join("");
}

function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
function toLocalInputValue(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------------- 团队账号登录表单（页内完成，不弹窗拦截全屏） ----------------
function renderTeamLoginForm(state: ManagerSnapshot, compact = false): string {
  const serverUrl = (state.settings?.teamServerUrl ?? "").trim();
  const switching = Boolean(normTeamSession(state));
  return `
  <div class="pr-login-card ${compact ? "compact" : ""}" data-team-login-form="1">
    <div class="pr-login-head"><b>${switching ? "切换团队账号" : "登录团队账号"}</b>
      <button class="pr-icon-btn" data-prism-login-cancel="1" title="收起" type="button">×</button></div>
    ${serverUrl ? `<p class="pr-muted">服务器：${esc(serverUrl)}</p>` : `<p class="pr-muted">使用管理员分配的账号登录。</p>`}
    <label class="pr-field"><span>用户名</span>
      <input class="pr-input" data-team-login-username="1" type="text" autocomplete="username"
        placeholder="用户名" value="${esc(prismPage.loginUsername)}" /></label>
    <label class="pr-field"><span>密码</span>
      <input class="pr-input" data-team-login-password="1" type="password" autocomplete="current-password"
        placeholder="密码" /></label>
    ${prismPage.loginNotice ? `<p class="pr-form-notice" role="alert">${esc(prismPage.loginNotice)}</p>` : ""}
    <button class="pr-btn primary full" data-prism-login-submit="1" type="button" ${prismPage.teamBusy ? "disabled" : ""}>
      ${prismPage.teamBusy ? "登录中…" : "登录"}</button>
    ${switching ? "" : `<p class="pr-muted">误开了团队模式、服务器地址填错或连不上？
      <button class="pr-link-btn" data-prism-team-recover="1" type="button" ${prismPage.teamBusy ? "disabled" : ""}>${prismPage.teamRecoverArmed ? "确认关闭团队模式，恢复单人模式" : "关闭团队模式恢复"}</button>
      <br/>仅当本机尚无任何团队账号且未连接服务器时可恢复；已有账号时后端会拒绝，请用管理员账号登录后关闭。</p>`}
  </div>`;
}

function renderOwnerArea(state: ManagerSnapshot, activeTab: string): string {
  const perms = teamPerms(state);
  if (!perms.teamMode) {
    const userName = state.cloudAccount?.username?.trim() || "主理人";
    return `
    <button class="pr-owner" data-prism-open-account="1" type="button">
      ${avatar(userName)}<span class="pr-owner-meta"><b>${esc(userName)}</b><small>本机 · 全部管理权限</small></span>
      <span class="pr-owner-chev">⌃⌄</span>
    </button>`;
  }
  const session = perms.session;
  // 工作台顶部已有登录卡时，左栏只留入口，避免双表单
  const homeLoginCard = !session && activeTab === "prism-home";
  const loginForm = prismPage.loginOpen && !homeLoginCard ? renderTeamLoginForm(state, true) : "";
  if (!session) {
    return `${loginForm}
    <button class="pr-owner" data-prism-login-open="1" type="button">
      ${avatar("团")}<span class="pr-owner-meta"><b>登录团队账号</b><small>团队模式 · 未登录</small></span>
      <span class="pr-owner-chev">⌃⌄</span>
    </button>`;
  }
  const menu = prismPage.ownerMenuOpen && !prismPage.loginOpen ? `
    <div class="pr-owner-menu" role="menu">
      <button class="pr-owner-menu-item" data-prism-login-open="1" type="button">切换账号</button>
      ${perms.canAdmin ? `<button class="pr-owner-menu-item" data-prism-open-team="1" type="button">团队成员管理</button>` : ""}
      <button class="pr-owner-menu-item danger" data-prism-logout="1" type="button" ${prismPage.teamBusy ? "disabled" : ""}>退出登录</button>
    </div>` : "";
  return `${loginForm}${menu}
    <button class="pr-owner" data-prism-owner-menu="1" type="button" aria-expanded="${prismPage.ownerMenuOpen ? "true" : "false"}">
      ${avatar(session.displayName)}
      <span class="pr-owner-meta"><b>${esc(session.displayName)} ${roleBadge(session.role)}</b>
      <small title="${esc(session.positions.map((id) => teamPositionName(state, id)).join("、"))}">${esc(session.username)}${session.positions.length
        ? ` · ${esc(session.positions.slice(0, 2).map((id) => teamPositionName(state, id)).join("、"))}${session.positions.length > 2 ? ` 等 ${session.positions.length} 个岗位` : ""}`
        : " · 未绑岗位"}</small></span>
      <span class="pr-owner-chev">⌃⌄</span>
    </button>`;
}

// ---------------- 左导航（全页共用，照稿） ----------------
export function renderPrismSidebar(state: ManagerSnapshot, activeTab: string, unreadTotal: number, inGroup = !!state.activeGroupId): string {
  state = businessView(state);
  const perms = teamPerms(state);
  const todo = openOrders(workingView(state)).length;
  const templates = effectiveTeamTemplates(state);
  const navItem = (tab: string, iconHtml: string, label: string, badge = 0) => `
    <button class="pr-nav-item ${activeTab === tab ? "active" : ""}" data-desktop-tab="${tab}" ${tab==="prism-tasks"?'title="任务中心 · 数字为团队未完成工单"':""} ${activeTab===tab?'aria-current="page"':""} type="button">
      <span class="pr-nav-icon">${iconHtml}</span><span class="pr-nav-label">${esc(label)}</span>
      ${badge > 0 ? `<span class="pr-nav-badge">${badge > 99 ? "99+" : badge}</span>` : ""}
    </button>`;
  const lead = leadMember(state);
  const leadRoute = perms.canAdmin ? directorAccount(state) : directMemberRoutes(state).get(lead.id)?.account;
  const onDirector = activeTab === "chats" && !inGroup && leadRoute && state.activeAccount &&
    accountKeyId(state.activeAccount) === accountKeyId(leadRoute);
  const channels = templates
    .map((tpl) => {
      const g = groupForTemplate(state, tpl);
      const active = Boolean(g && inGroup && activeTab === "chats" && state.activeGroupId === g.id);
      if (g) {
        return `<div class="pr-channel-wrap">
          <button class="pr-nav-item pr-channel ${active ? "active" : ""}" data-prism-open-group="${esc(g.id)}" type="button">${channelIcon(tpl.id)}<span class="pr-nav-label">${esc(g.name)}</span></button>
          ${perms.canWrite ? hoverMenu(`group:${g.id}`, groupMenuItems(g), "群操作") : ""}
        </div>${perms.canWrite ? renderGroupEditPanel(state, g) : ""}`;
      }
      if (!perms.canWrite) return "";
      return `<button class="pr-nav-item pr-channel" data-prism-tpl-create="${esc(tpl.id)}" title="一键建群：${esc(tpl.name)}" type="button">${channelIcon(tpl.id)}<span class="pr-nav-label">${esc(tpl.name)}</span><span class="pr-nav-hint">建群</span></button>`;
    })
    .join("");
  return `
  <aside class="pr-sidebar wx-left-rail" data-wx-drag="1">
    <div class="pr-brand">
      <svg class="pr-logo" width="31" height="28" viewBox="0 0 34 30" aria-hidden="true">
        <defs><linearGradient id="prlg" x2=".8" y2="1"><stop stop-color="#a389ff"/><stop offset="1" stop-color="#354aff"/></linearGradient>
          <linearGradient id="prlm"><stop stop-color="#4164ff"/><stop offset="1" stop-color="#7bdcff"/></linearGradient></defs>
        <path fill="url(#prlg)" d="M1 28 15.5 2Q17 -1 18.5 2L23 10 12 28Z"/>
        <path fill="#664aff" d="m23 10 10 18H22l-5-9Z"/><path fill="url(#prlm)" d="m1 28 16-9 5 9Z"/>
      </svg>
      <span class="pr-brand-name">折光</span><span class="pr-brand-en">PRISM</span><span class="p2-version">4.0</span>
    </div>
    <button class="pr-search" data-prism-search="1" type="button">${I.search}<span>搜索</span><span class="pr-kbd">${state.platform === "macos" ? "⌘ K" : "Ctrl K"}</span></button>
    <nav class="pr-nav" aria-label="折光主导航">
      ${navItem("prism-home", I.grid, "工作台")}
      ${perms.canAdmin ? navItem("prism-office", I.people, "智库办公室") : ""}
      ${navItem("prism-projects", I.folder, "项目空间")}
      ${navItem("prism-tasks", I.check, "任务中心", todo)}
      ${navItem("prism-calendar", I.cal, "运营日历")}
      ${navItem("prism-knowledge", I.book, "知识库")}
      <div class="pr-nav-section">经营与创作</div>
      ${navItem("prism-ops", I.chart, "运营中心")}
      ${navItem("prism-marketing", I.mega, "营销策划")}
      ${navItem("prism-creative", I.pen, "创作空间")}
      <div class="pr-nav-section pr-nav-section-row"><button class="pr-link" data-desktop-tab="prism-newchat" type="button">团队对话</button>
        ${perms.canWrite ? `<button class="pr-icon-btn" data-desktop-tab="prism-newchat" title="发起对话" type="button">${I.compose}</button>` : ""}</div>
      <button class="pr-nav-item ${onDirector ? "active" : ""}" data-prism-open-member="${esc(lead.id)}"
        data-route="${leadRoute ? esc(accountKeyId(leadRoute)) : ""}" title="${perms.canAdmin ? "本机配置的内置大脑" : "联系总监"}" type="button">
        ${memberPortrait(lead, "sm")}<span class="pr-nav-label">${esc(lead.name)} · 总控</span>
        ${unreadTotal > 0 ? `<span class="pr-nav-badge">${unreadTotal > 99 ? "99+" : unreadTotal}</span>` : ""}
      </button>
      ${channels}
      <div class="pr-nav-spacer"></div><div class="pr-nav-section">团队与连接</div>
      ${perms.canAdmin ? navItem("prism-connect", I.network, "连接中心") : ""}
      ${perms.canAdmin ? navItem("contacts", I.people, "成员与账号") : ""}
      <button class="pr-nav-item" data-pr-shortcuts="1" type="button"><span class="pr-nav-icon">${I.help}</span><span class="pr-nav-label">快捷键帮助</span><span class="pr-kbd">?</span></button>
      <button class="pr-nav-item" id="settings-btn" type="button"><span class="pr-nav-icon">${I.sliders}</span><span class="pr-nav-label">设置</span></button>
    </nav>
    ${renderOwnerArea(state, activeTab)}
  </aside>`;
}

// ---------------- P1 工作台（总入口自动开团 + 可编辑待办/动态/项目卡） ----------------
function homeRequest(text: string): string {
  if (!uploads.home?.length) return text;
  if (!text) return "请阅读附件并整理内容、要点和待确认事项";
  return text.length < 8 ? "结合所选附件处理需求，"+text : text;
}
function homeOwner(state: ManagerSnapshot) {
  return effectivePrismMembers(state).find(m => m.id === prismPage.homeOwnerId) ?? leadMember(state);
}

// Keep the selected person even when multiple members share a job title.
function homeRoster(state: ManagerSnapshot, positions: string[]) {
  const owner = homeOwner(state);
  const assigned = owner.positionId === "director" ? owner : leadMember(state);
  const local = directorAccount(state);
  const lead = local ? { ...assigned, account: local } : assigned;
  const roles = [...new Set(["director", owner.positionId, ...positions])].map(pos => {
    const fixed = pos === "director" || pos === owner.positionId;
    const member = pos === "director" ? lead : pos === owner.positionId ? owner : memberOrSynthetic(state, pos);
    return { pos, member, fixed, excluded: !fixed && prismPage.homeTeamExcluded.includes(pos) };
  });
  const chosen = roles.filter(r => !r.excluded).map(r => r.member);
  return { roles, lead, owner, ...bindAccountsForMembers(state, chosen) };
}

function homeTeamPreviewHtml(state: ManagerSnapshot): string {
  const draft = homeRequest(prismPage.homeDraft.trim());
  if (!draft) return "";
  const lead = leadMember(state);
  const analysis = analyzeRequirement(draft, lead.name);
  if (analysis.vague) {
    return `<div class="pr-team-preview muted"><span>${esc(lead.name)} 会先追问一句，补清目标再组队。</span></div>`;
  }
  const { roles, bound, unbound } = homeRoster(state, analysis.positionIds);
  const chips = roles.map(({pos, member: m, fixed, excluded}) => {
    const label = memberPortrait(m, "sm") + esc(m.name) + " · " + esc(m.title);
    if (fixed) return `<span class="pr-member-chip" title="总监或指定负责人">${label}</span>`;
    return `<button class="pr-member-chip ${excluded ? "excluded" : ""}" data-pr-team-chip="${esc(pos)}" title="${excluded ? "点击加回" : "点击移除"}" type="button">${label}${excluded ? " ＋" : " ×"}</button>`;
  }).join("");
  const missing = unbound.length ? " · 待补 " + esc(unbound.map(m => m.name).join("、")) : "";
  const name = prismPage.homeTeamNameEdited ? prismPage.homeTeamName : analysis.groupName;
  return `<div class="pr-team-preview">
    <span class="pr-team-preview-label">将开团（${bound.length} 个账号${missing}）</span>${chips}
    <input class="pr-input pr-team-name-input" id="pr-home-team-name" maxlength="32" value="${esc(name)}" title="群名可改" />
    <span class="pr-muted">点击岗位可调整成员。</span>
  </div>`;
}

function planFields(task?: WorkOrder["schedule"] | HomeTodo) {
  return `<div class="pr-form-grid pp-fields">
    <label class="pr-field"><span>计划开始</span><input type="datetime-local" class="pr-input" data-plan-start value="${esc(toLocalInputValue(task?.startAtMs || 0))}"></label>
    <label class="pr-field"><span>计划截止</span><input type="datetime-local" class="pr-input" data-plan-due value="${esc(toLocalInputValue(task?.dueAtMs || 0))}"></label>
    <label class="pr-field"><span>优先级</span><select class="pr-input" data-plan-priority><option value="">未设置</option>
      ${["紧急","重要","一般"].map((label,i)=>`<option value="${i}" ${task?.priority===i?"selected":""}>P${i} · ${label}</option>`).join("")}
    </select></label></div>`;
}

function needsAttention(o: WorkOrder, perms: TeamPerms, now: number) {
  if (o.workflowMode === "decision" || o.status === "done") return false;
  const assigned = !!o.position && perms.positions.includes(o.position);
  return assigned || o.status === "failed" || o.status === "paused" ||
    (o.status === "in_progress" && perms.canApprove) || (!!o.schedule?.dueAtMs && o.schedule.dueAtMs < now);
}

function renderHome(state: ManagerSnapshot): string {
  syncHomeDraftScope(state);
  const perms = teamPerms(state);
  const lead = homeOwner(state);
  const now = new Date();
  const hour = now.getHours();
  const greet = hour < 6 ? "夜深了" : hour < 12 ? "上午好" : hour < 18 ? "下午好" : "晚上好";
  const week = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"][now.getDay()];
  const manualTodos = effectiveHomeTodos(state).filter((t) => !t.done);
  const rows = planRows(state, now.getTime());
  const orders = openOrders(state).filter(o=>needsAttention(o,perms,now.getTime())).sort((a,b)=>
    (a.schedule?.dueAtMs || Infinity) - (b.schedule?.dueAtMs || Infinity) || b.updatedAtMs - a.updatedAtMs);
  const editOrder = state.workOrders?.find(o => o.id === prismPage.editingWorkOrderId);
  const pendingDecisions = perms.canAdmin ? (state.decisions ?? []).filter(waiting) : [];
  const approvalTodoCount = approvalInboxTodoCount(state, now.getTime());
  const todoCount = manualTodos.length + orders.length + pendingDecisions.length + approvalTodoCount;
  const groups = sortedGroups(state);
  const cardPrefs = effectiveProjectCardPrefs(state);
  const orderedGroups = [...groups].sort((a, b) => {
    const ia = cardPrefs.order.indexOf(a.id);
    const ib = cardPrefs.order.indexOf(b.id);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    return groupLastMs(b) - groupLastMs(a);
  });
  const recent = orderedGroups.filter((g) => !cardPrefs.hiddenGroupIds.includes(g.id)).slice(0, 3);
  const starters = !groups.length && perms.canWrite ? effectiveTeamTemplates(state).slice(0, 3) : [];
  const hiddenCount = cardPrefs.hiddenGroupIds.filter((id) => groups.some((g) => g.id === id)).length;
  const actPrefs = effectiveActivityPrefs(state);
  const activityAll = rows.filter(r=>!r.manual && r.updated>actPrefs.clearedBeforeMs && !actPrefs.hiddenIds.includes("task:"+r.id))
    .map(r=>({r, id:"task:"+r.id}))
    .sort((a,b)=>Number(actPrefs.pinnedIds.includes(b.id))-Number(actPrefs.pinnedIds.includes(a.id)) || b.r.updated-a.r.updated)
    .slice(0,6);
  const chips = ["运营复盘", "营销策划", "内容创作", "原作拆解"];
  const members = effectivePrismMembers(state);
  const showOnboarding = (() => {
    try {
      return !localStorage.getItem("prism-onboarding-done")
        && state.groupChats.length === 0 && state.accounts.length === 0;
    } catch { return false; }
  })();
  const lastTeam = prismPage.lastTeam;
  const lastTeamGroup = lastTeam ? groups.find((g) => g.id === lastTeam.groupId) : undefined;

  const todoRow = (t: HomeTodo, idx: number) => `
    <div class="pr-todo-row pr-hover-row">
      <button class="pr-checkbox-btn" data-pr-todo-toggle="${esc(t.id)}" title="完成" type="button" ${perms.canWrite ? "" : "disabled"}></button>
      <span class="pr-todo-title">${esc(t.title)}</span>
      ${t.positionId ? `<span class="pr-position-tag">${esc(teamPositionName(state, t.positionId))}</span>` : ""}
      <small>${t.dueAtMs ? `${fmtDate(t.dueAtMs)} ${fmtTime(t.dueAtMs)}` : ""}</small>
      ${perms.canWrite ? `<span class="pr-row-ops">
        <button class="pr-hover-btn" data-pr-todo-move="up" data-pr-todo-id="${esc(t.id)}" title="上移" type="button" ${idx === 0 ? "disabled" : ""}>↑</button>
        <button class="pr-hover-btn" data-pr-todo-move="down" data-pr-todo-id="${esc(t.id)}" title="下移" type="button" ${idx === manualTodos.length - 1 ? "disabled" : ""}>↓</button>
        <button class="pr-hover-btn" data-pr-todo-edit="${esc(t.id)}" title="编辑" type="button">✎</button>
        <button class="pr-hover-btn danger" data-pr-todo-delete="${esc(t.id)}" title="删除" type="button">×</button>
      </span>` : ""}
    </div>`;
  const orderRow = (o: WorkOrder) => `
    <div class="pr-todo-row pr-hover-row">
      <button class="pr-checkbox-btn" data-pr-home-wo-done="${esc(o.id)}" title="完成工单" type="button" ${perms.canWrite ? "" : "disabled"}></button>
      <span class="pr-todo-title">${esc(o.title || o.content.slice(0, 40))}</span>
      <span class="pr-tag">${o.schedule?.dueAtMs && o.schedule.dueAtMs < now.getTime() ? "已逾期" : statusName[o.status]}</span>
      ${(() => { const pid = workOrderPositionId(state, o); return pid ? `<span class="pr-position-tag">${esc(teamPositionName(state, pid))}</span>` : ""; })()}
      <small>${o.schedule?.dueAtMs ? fmtDate(o.schedule.dueAtMs)+" 截止" : ""}</small>
      ${perms.canWrite ? `<span class="pr-row-ops">
        <button class="pr-hover-btn" data-pr-wo-edit="${esc(o.id)}" title="编辑工单" type="button">✎</button>
        <button class="pr-hover-btn danger" data-pr-wo-delete="${esc(o.id)}" title="删除工单" type="button">×</button>
      </span>` : ""}
    </div>`;
  const editingTodo = prismPage.editingTodoId
    ? effectiveHomeTodos(state).find((t) => t.id === prismPage.editingTodoId)
    : undefined;
  const todoForm = perms.canWrite && prismPage.todoFormOpen ? `
    <div class="pr-edit-panel" data-pr-todo-form="1">
      <label class="pr-field"><span>任务名称</span>
        <input class="pr-input" data-todo-title="1" maxlength="80" placeholder="如：确认周五活动物料" value="${esc(editingTodo?.title ?? "")}" /></label>
      <div class="pr-form-grid">
        <label class="pr-field"><span>项目归属</span>
          <select class="pr-input" data-plan-project ${editingTodo ? "disabled" : ""}><option value="">${perms.teamMode ? "工作台待办" : "个人待办"}</option>
          ${groups.map(g=>`<option value="${esc(g.id)}" ${!editingTodo && prismPage.plan.project==="g:"+g.id?"selected":""}>${esc(cardPrefs.customNames[g.id] || g.name)}</option>`).join("")}</select></label>
        <label class="pr-field"><span>岗位</span>
          <select class="pr-input" data-todo-position="1"><option value="">不指定</option>
            ${effectiveTeamPositions(state).map((pos) => `<option value="${esc(pos.id)}" ${editingTodo?.positionId === pos.id ? "selected" : ""}>${esc(pos.name)}</option>`).join("")}
          </select></label>
      </div>
      ${planFields(editingTodo)}
      <div class="pr-head-actions">
        <span class="pr-muted">${perms.teamMode ? "工作台待办按岗位共享，项目任务按项目授权可见。" : ""}仅保存任务，不发送群消息</span>
        <button class="pr-btn ghost" data-pr-todo-form-cancel="1" type="button">取消</button>
        <button class="pr-btn primary" data-pr-todo-save="1" type="button">${editingTodo ? "保存修改" : "创建任务"}</button>
      </div>
    </div>` : "";

  return `
  <div class="pr-page pr-home">
    <div class="pr-wave" aria-hidden="true"></div>
    <h1 class="pr-greet">${greet}，${esc(perms.session?.displayName || "主理人")}</h1>
    <p class="pr-greet-sub">${now.getMonth() + 1} 月 ${now.getDate()} 日，${week}</p>
    ${perms.teamMode && !perms.session ? "" : focusBar(state,rows,todoCount,pendingDecisions.length,labelHomeBusinessLines(businessHighlights(state)))}
    ${perms.teamMode && !perms.session ? `<div class="pr-login-banner">
      <div><h2>团队模式 · 请先登录</h2><p class="pr-muted">登录后按管理员分配的角色与授权项目使用工作台；未登录仅可浏览。</p></div>
      ${renderTeamLoginForm(state)}
    </div>` : ""}
    ${perms.canWrite ? `<div class="pr-composer">
      <textarea aria-label="交给总控或指定成员" id="pr-home-input" rows="1" placeholder="把任务交给${esc(lead.name)}，说说你想达成的目标…">${esc(prismPage.homeDraft)}</textarea>
      <div id="pr-home-preview">${homeTeamPreviewHtml(state)}</div>
      ${prismPage.homeAsk ? `<div class="pr-ask-bubble">${memberPortrait(lead, "sm")}<span>${esc(prismPage.homeAsk)}</span></div>` : ""}
      <div class="pr-composer-bar">
        ${uploadControls("home","添加文件",prismPage.homeBusy)}
        <button class="pr-round-btn" data-desktop-tab="prism-newchat" title="发起对话" aria-label="发起对话" type="button">${I.compose}</button>
        <span class="pr-vdiv"></span>
        <label class="pr-select">${memberPortrait(lead, "sm")}
          <select id="pr-home-role" title="负责人">${members.map((m) => `<option value="${esc(m.id)}" ${m.id === lead.id ? "selected" : ""}>${esc(m.name)} · ${esc(m.title)}</option>`).join("")}</select></label>
        <span class="pr-muted">发送后组队并拆单</span>
        <span class="pr-spacer"></span>
        <button class="pr-send-btn" id="pr-home-send" title="直接开团" aria-label="直接开团" type="button" ${prismPage.homeBusy ? "disabled" : ""}>${prismPage.homeBusy ? "…" : I.arrowUp}</button>
      </div>
    </div>
    <div class="pr-chips">${perms.canAdmin ? '<button class="pr-chip" data-desktop-tab="prism-office" type="button">进入智库先讨论</button>' : ""}${chips.map((c) => `<button class="pr-chip" data-prism-chip="${esc(c)}" type="button">${esc(c)}</button>`).join("")}</div>` : ""}
    ${todoForm}
    ${perms.canWrite && editOrder ? renderWorkOrderEditForm(state,editOrder) : ""}
    <div class="pr-home-cols" id="p2-inbox">
      <section>
        <div class="pr-section-head"><h2>需我处理</h2><span class="pr-count-badge">${todoCount}</span>
          <span class="pr-spacer"></span><button class="pr-link" data-desktop-tab="prism-tasks" type="button">任务中心 ${I.chev}</button></div>
        ${pendingDecisions.length ? `<button class="pd-remind" data-jump-decisions>${pendingDecisions.length} 项方案等你拍板 <span>查看建议 ›</span></button>` : ""}
        ${approvalInboxTodoRows(state, now.getTime())}
        ${manualTodos.map(todoRow).join("")}
        ${orders.map(orderRow).join("")}
        ${!todoCount ? emptyBox("暂无需要你处理的任务") : ""}
      </section>
      <section>
        <div class="pr-section-head"><h2>团队动态</h2><span class="pr-spacer"></span>
          ${perms.canWrite && activityAll.length ? `<button class="pr-link" data-pr-activity-clear="1" type="button">清空</button>` : ""}
          <button class="pr-link" data-desktop-tab="prism-tasks" type="button">全部任务 ${I.chev}</button></div>
        ${activityAll.length ? activityAll.map(({ r, id }) => {
          const pinned = actPrefs.pinnedIds.includes(id);
          return `<div class="pr-activity-row pr-hover-row">
            <button class="pr-activity-open" ${r.project.startsWith("g:") ? `data-prism-open-group="${esc(r.project.slice(2))}"` : 'data-desktop-tab="prism-tasks"'} type="button">
              <span class="pr-tag">${statusName[r.status]}</span>
              <span class="pr-activity-text">${pinned ? "置顶 · " : ""}<b>${esc(r.projectName)}</b> · ${esc(r.owner)} · ${esc(r.title)}</span>
              <small>${relTime(r.updated)}</small></button>
            ${perms.canWrite ? hoverMenu(`activity:${id}`, [
              menuItem("pr-activity-pin", id, pinned ? "取消置顶" : "置顶"),
              menuItem("pr-activity-hide", id, "删除此条", true),
            ].join(""), "动态操作") : ""}
          </div>`;
        }).join("")
          : emptyBox("暂无项目任务更新")}
      </section>
    </div>
    ${showOnboarding ? `<div class="pr-onboarding">
      <div><b>三步开工</b></div>
      <div class="pr-head-actions">
        <button class="pr-btn ghost" data-pr-onboarding-agents="1" type="button">去登录智能体账号</button>
        <button class="pr-btn primary" data-pr-onboarding-done="1" type="button">知道了</button>
      </div></div>` : ""}
    ${lastTeam && lastTeamGroup ? `<div class="pr-team-result">
      <div class="pr-team-result-head"><b>已开团「${esc(lastTeam.name)}」</b>
        <span class="pr-muted">${esc(lastTeam.summary)}</span><span class="pr-spacer"></span>
        <button class="pr-btn ghost" data-prism-open-group="${esc(lastTeam.groupId)}" type="button">进群</button>
        <button class="pr-btn ghost" data-pr-team-save-template="1" type="button">存为模板</button>
        <button class="pr-btn ghost" data-pr-team-dissolve="1" type="button">解散团队（保留群聊）</button>
        <button class="pr-icon-btn" data-pr-team-result-close="1" title="收起" type="button">×</button></div>
      <div class="pr-team-result-members">
        ${lastTeamGroup.memberRoles.map((r) => {
          const clean = (r.role || "").replace(/\[prism-role:[^\]]+\]/g, "").trim();
          return `<span class="pr-member-chip">${avatar(clean.split("·")[0].trim() || "成", "sm")}${esc(clean || "成员")}
            <span class="pr-agent-tag">${esc(agentAccountTag(state, r.member))}</span>
            ${perms.canWrite ? `<button class="pr-chip-x" data-pr-team-remove-member="${esc(accountKeyId(r.member))}" title="移出" type="button">×</button>` : ""}</span>`;
        }).join("")}
        ${perms.canWrite ? `<select class="pr-input pr-inline-select" id="pr-team-add-member">
          <option value="">＋ 加成员…</option>
          ${members.map((m) => `<option value="${esc(m.positionId)}">${esc(m.name)} · ${esc(m.title)}</option>`).join("")}
        </select>` : ""}
      </div>
      ${lastTeam.unboundNames.length ? `<p class="pr-muted">账号不足减员，暂缺：${esc(lastTeam.unboundNames.join("、"))}。</p>` : ""}
      ${lastTeam.notes.map((n) => `<p class="pr-muted">${esc(n)}</p>`).join("")}
      <p class="pr-muted">工单已拆 ${lastTeam.orderTitles.length} 条进任务中心：${esc(lastTeam.orderTitles.join("；"))}</p>
    </div>` : ""}

    ${renderDecisions(state,"prism-home")}
    <div class="pr-section-head"><h2>${starters.length ? "从模板开始" : "最近项目"}</h2>
      ${perms.canWrite ? `<button class="pr-icon-btn" data-desktop-tab="prism-newchat" title="新建项目群" type="button">${I.plus}</button>` : ""}
      ${hiddenCount && perms.canWrite ? `<button class="pr-link" data-pr-project-restore="1" type="button">恢复已移除项目（${hiddenCount}）</button>` : ""}
      <span class="pr-spacer"></span>
      <button class="pr-link" data-desktop-tab="${starters.length ? "prism-newchat" : "prism-projects"}" type="button">查看全部 ${I.chev}</button></div>
    ${recent.length ? `<div class="pr-project-grid">${recent.map((g) => {
      const displayName = cardPrefs.customNames[g.id] || g.name;
      const projectKind = effectiveTeamTemplates(state).find(t => groupForTemplate(state,t)?.id === g.id)?.id;
      return `<div class="pr-project-card pr-hover-row">
        <button class="pr-project-open" data-prism-open-group="${esc(g.id)}" type="button">
          <span class="pr-project-heading">${channelIcon(projectKind,true)}<b>${esc(displayName)}</b></span>
          <span class="pr-project-body">
          <span class="pr-project-meta">${memberAvatars(state, g)}<small>${relTime(groupLastMs(g))}</small></span></span>
        </button>
        ${perms.canWrite ? hoverMenu(`project:${g.id}`, [
          menuItem("pr-project-rename", g.id, "改名（仅显示）"),
          menuItem("pr-project-remove", g.id, "移除卡片（不删群）", true),
        ].join(""), "项目卡操作") : ""}
        ${prismPage.openMenu === `project-rename:${g.id}` ? `<div class="pr-edit-panel" data-pr-project-form="${esc(g.id)}">
          <input class="pr-input" data-project-name="1" maxlength="40" value="${esc(displayName)}" />
          <div class="pr-head-actions">
            <button class="pr-btn ghost" data-pr-project-rename-cancel="1" type="button">取消</button>
            <button class="pr-btn primary" data-pr-project-rename-save="${esc(g.id)}" type="button">保存显示名</button>
          </div></div>` : ""}
      </div>`;
    }).join("")}</div>`
      : starters.length ? `<div class="pr-project-grid">${starters.map((tpl, index) => `
        <button class="pr-project-card" type="button" data-prism-tpl-create="${esc(tpl.id)}" title="用「${esc(tpl.name)}」模板建群">
          <img class="pr-project-cover" src="/prism/cover-${index + 1}.jpg" alt="" />
          <span class="pr-project-body"><b>${esc(tpl.name)}</b>
            <span class="pr-project-meta">${templatePortraits(tpl.roles)}<span>一键建群 ${I.chev}</span></span>
          </span>
        </button>`).join("")}</div>`
      : emptyBox(groups.length ? "最近项目已隐藏，可从上方恢复。" : "暂无项目群。")}

    ${perms.teamMode && !perms.session ? "" : renderPlan(state, rows, prismPage.plan, now.getTime(), perms.canWrite)}
  </div>`;
}

function renderWorkOrderEditForm(state: ManagerSnapshot, o: WorkOrder): string {
  return `<div class="pr-edit-panel" data-pr-wo-form="${esc(o.id)}">
    <label class="pr-field"><span>工单标题</span>
      <input class="pr-input" data-wo-title="1" maxlength="80" value="${esc(o.title)}" /></label>
    <label class="pr-field"><span>内容</span>
      <textarea class="pr-input" data-wo-content="1" rows="3">${esc(o.content)}</textarea></label>
    <div class="pr-form-grid">
      <label class="pr-field"><span>岗位</span>
        <select class="pr-input" data-wo-position="1"><option value="">不指定</option>
          ${effectiveTeamPositions(state).map((pos) => `<option value="${esc(pos.id)}" ${o.position === pos.id ? "selected" : ""}>${esc(pos.name)}</option>`).join("")}
        </select></label>
      <label class="pr-field"><span>状态</span>
        <select class="pr-input" data-wo-status="1">
          ${([["pending", "待处理"], ["in_progress", "进行中"], ["paused", "已暂停"], ["done", "已完成"], ["failed", "失败"]] as Array<[string, string]>)
            .map(([v, label]) => `<option value="${v}" ${o.status === v ? "selected" : ""}>${label}</option>`).join("")}
        </select></label>
    </div>
    ${planFields(o.schedule)}
    <div class="pr-head-actions">
      <button class="pr-btn ghost" data-pr-wo-edit-cancel="1" type="button">取消</button>
      <button class="pr-btn primary" data-pr-wo-save="${esc(o.id)}" type="button">保存工单</button>
    </div></div>`;
}

const orderStatusLabels: Record<WorkOrder["status"], string> = {
  pending: "待处理", in_progress: "进行中", paused: "已暂停", done: "已完成", failed: "失败",
};

const auditActions = new Map(Object.entries({
  login: "登录", logout: "退出登录", login_failed: "登录失败", denied: "操作被拒绝",
  user_created: "创建成员", user_deleted: "删除成员", user_updated: "修改成员",
  user_disabled: "停用成员", user_enabled: "启用成员", password_reset: "重置密码",
  positions_changed: "调整岗位", user_sync_pending: "成员待同步", user_synced_to_server: "成员已同步",
  create_group_chat: "创建群聊", update_group_chat: "修改群聊", delete_group_chat: "删除群聊",
  send_group_message: "发送群消息", update_app_settings: "修改应用设置",
  run_registry_tool: "运行工具", update_local_gateway_config: "修改本机网关设置",
  export_full_backup: "导出完整备份", import_backup: "导入备份",
  team_mode_enabled: "开启团队模式", team_mode_disabled: "关闭团队模式",
  team_mode_recovery_disabled: "恢复时关闭团队模式", security_defaults_migration: "更新默认安全设置",
}));

// ---------------- P12 任务中心（看板） ----------------
function renderTasks(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  if (prismPage.taskTab === "history" && !state.workOrders?.some(o=>!managedOrder(o))) prismPage.taskTab = "all";
  const history = [...(workingView(state).workOrders ?? [])].sort((a,b)=>b.updatedAtMs-a.updatedAtMs);
  const allOrders = history.filter(managedOrder);
  const chatHistory = history.filter(o=>!managedOrder(o));
  const posFilter = prismPage.taskPositionFilter;
  const orders = posFilter === "all"
    ? allOrders
    : allOrders.filter((o) => workOrderPositionId(state, o) === posFilter);
  const cols: Array<[string, string, WorkOrder[]]> = [
    ["pending", "待处理", orders.filter((o) => o.status === "pending" || o.status === "paused")],
    ["in_progress", "进行中", orders.filter((o) => o.status === "in_progress")],
    ["done", "已完成", orders.filter((o) => o.status === "done")],
  ];
  const failed = orders.filter((o) => o.status === "failed");
  const groupName = (o: WorkOrder) => o.groupId ? state.groupChats.find((g) => g.id === o.groupId)?.name ?? "群聊" : "单聊";
  const card = (o: WorkOrder) => `
    <div class="pr-task-card pr-hover-row">
      <span class="pr-tag">${esc(groupName(o))}</span>${o.workflowMode==="decision"?'<span class="pr-tag">执行跟踪</span>':""}
      ${perms.canWrite && o.workflowMode !== "decision" ? `<span class="pr-row-ops pr-task-card-ops">
        <button class="pr-hover-btn" data-pr-wo-edit="${esc(o.id)}" title="编辑工单" type="button">✎</button>
        <button class="pr-hover-btn danger" data-pr-wo-delete="${esc(o.id)}" title="删除工单" type="button">×</button>
      </span>` : ""}
      ${(() => { const pid = workOrderPositionId(state, o); return pid ? `<span class="pr-position-tag">${esc(teamPositionName(state, pid))}</span>` : ""; })()}
      <b>${esc(o.title || o.content.slice(0, 40))}</b>
      <p>${esc(o.content.slice(0, 80))}</p>
      <div class="pr-task-meta"><small>${fmtDate(o.updatedAtMs)} ${fmtTime(o.updatedAtMs)}${o.status === "paused" ? " · 已暂停" : ""}${o.lastError ? ` · ${esc(o.lastError)}` : ""}</small>
      ${perms.canWrite && o.workflowMode !== "decision" ? `<span class="pr-task-ops">
        ${o.status === "in_progress" || o.status === "pending" ? `<button class="pr-mini" data-prism-wo-status="paused" data-prism-wo-id="${esc(o.id)}" type="button">暂停</button>` : ""}
        ${o.status === "paused" || o.status === "failed" ? `<button class="pr-mini primary" data-prism-wo-status="in_progress" data-prism-wo-id="${esc(o.id)}" type="button">继续</button>` : ""}
        ${o.status !== "done" && perms.canApprove ? `<button class="pr-mini primary" data-prism-wo-status="done" data-prism-wo-id="${esc(o.id)}" type="button">审结</button>` : ""}
        ${o.status === "in_progress" && perms.canApprove ? `<button class="pr-mini danger" data-pr-wo-return="${esc(o.id)}" type="button">退回</button>` : ""}
        ${o.status !== "done" ? `<button class="pr-mini" data-prism-wo-status="done" data-prism-wo-id="${esc(o.id)}" type="button">完成</button>` : `<span class="pr-done-mark">✓</span>`}
      </span>` : o.status === "done" ? `<span class="pr-done-mark">✓</span>` : ""}</div>
      ${prismPage.editingWorkOrderId === o.id ? renderWorkOrderEditForm(state, o) : ""}
      ${prismPage.returnOrderId === o.id ? `<div class="pr-edit-panel" data-pr-wo-return-form="${esc(o.id)}">
        <label class="pr-field"><span>退回理由（必填，写入工单留痕）</span>
          <textarea class="pr-input" data-wo-return-reason="1" rows="2" placeholder="如：封面文字与正文不一致，改完再交"></textarea></label>
        <div class="pr-head-actions">
          <button class="pr-btn ghost" data-pr-wo-return-cancel="1" type="button">取消</button>
          <button class="pr-btn primary" data-pr-wo-return-save="${esc(o.id)}" type="button">退回并暂停</button>
        </div></div>` : ""}
    </div>`;
  const approvalQueue = orders.filter((o) => o.workflowMode !== "decision" && o.status === "in_progress");
  const todoQueue = allOrders.filter(o=>needsAttention(o,perms,Date.now()));
  const tabs = maintenance(state) + (perms.canAdmin ? '<button class="pr-link" data-pr-lab-view>验收档案</button>' : "") + renderDecisions(state,"prism-tasks")+subTabs([["all", "全部任务"], ["approval", `待审队列（${approvalQueue.length}）`], ["todo", `待跟进工单（${todoQueue.length}）`],
    ...(chatHistory.length ? [["history",`历史对话（${chatHistory.length}）`] as [string,string]] : [])], prismPage.taskTab, "prism-task-tab");
  if (prismPage.taskTab === "history" && chatHistory.length) {
    return `<div class="pr-page">${pageHead("任务中心","")}${tabs}
      <p class="pr-muted">这些记录来自先前的聊天，未纳入项目统计。编辑并保存可转为正式任务。</p>
      <div class="pr-task-list">${chatHistory.slice(0,prismPage.taskRenderLimit).map(card).join("")}</div>
      ${chatHistory.length>prismPage.taskRenderLimit ? '<button class="pr-btn ghost" data-pr-task-more>显示更多</button>' : ""}</div>`;
  }
  if (prismPage.taskTab === "todo") {
    return `<div class="pr-page">
    ${pageHead("任务中心", perms.canWrite ? `<button class="pr-btn primary" data-desktop-tab="prism-home" data-plan-new type="button">＋ 新建任务</button>` : "")}
    ${tabs}
    <p class="pr-muted">显示本人岗位、待审、逾期和异常任务。个人待办可在工作台查看。</p>
    ${todoQueue.length ? `<div class="pr-task-list">${todoQueue.slice(0, prismPage.taskRenderLimit).map(card).join("")}</div>`
      : emptyBox("暂无我的待办工单。")}
  </div>`;
  }
  if (prismPage.taskTab === "approval") {
    return `<div class="pr-page">
    ${pageHead("任务中心", perms.canWrite ? `<button class="pr-btn primary" data-desktop-tab="prism-home" data-plan-new type="button">＋ 新建任务</button>` : "")}
    ${tabs}
    <p class="pr-muted">${perms.canApprove ? "进行中工单待总监/主审审结：通过即审结完成，退回必填理由并暂停，理由写入工单留痕。" : "进行中工单列表；审结/退回需总监或主审岗位。"}</p>
    ${approvalQueue.length ? `<div class="pr-task-list">${approvalQueue.slice(0, prismPage.taskRenderLimit).map(card).join("")}</div>
      ${approvalQueue.length > prismPage.taskRenderLimit ? `<button class="pr-btn ghost" data-pr-task-more="1" type="button">显示更多（已显示 ${prismPage.taskRenderLimit}/${approvalQueue.length}，分批渲染）</button>` : ""}`
      : emptyBox("暂无待审工单。工单进入「进行中」后会出现在这里。")}
  </div>`;
  }
  return `<div class="pr-page">
    ${pageHead("任务中心", perms.canWrite ? `<button class="pr-btn primary" data-desktop-tab="prism-home" data-plan-new type="button">＋ 新建任务</button>` : "")}
    ${tabs}
    <div class="pr-position-filter">
      <button class="pr-mini ${posFilter === "all" ? "primary" : ""}" data-prism-task-position="all" type="button">全部岗位</button>
      ${effectiveTeamPositions(state).map((pos) => `<button class="pr-mini ${posFilter === pos.id ? "primary" : ""}" data-prism-task-position="${esc(pos.id)}" type="button">${esc(pos.name)}</button>`).join("")}
      ${perms.canApprove ? `<span class="pr-tag">可审结</span>` : ""}
    </div>
    ${allOrders.length ? `<div class="pr-kanban">${cols.map(([id, label, list]) => `
      <section class="pr-kanban-col"><header><span class="pr-dot ${id}"></span>${label}<span class="pr-count-badge">${list.length}</span></header>
      ${list.slice(0, prismPage.taskRenderLimit).map(card).join("") || `<div class="pr-kanban-empty">暂无</div>`}
      ${list.length > prismPage.taskRenderLimit ? `<button class="pr-btn ghost full" data-pr-task-more="1" type="button">显示更多（${prismPage.taskRenderLimit}/${list.length}）</button>` : ""}</section>`).join("")}</div>
      ${failed.length ? `<h2 class="pr-h2">失败（不自动重试）</h2><div class="pr-task-list">${failed.map(card).join("")}</div>` : ""}`
      : emptyBox("暂无工单。可在工作台新建项目任务或开团派活。", perms.canWrite ? `<button class="pr-btn primary" data-desktop-tab="prism-home" type="button">去开团</button>` : "")}
  </div>`;
}

// ---------------- P13/P6 项目空间 ----------------
function renderProjects(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  const groups = sortedGroups(state);
  const selected = groups.find((g) => g.id === prismPage.selectedProjectId) ?? groups[0];
  if (!selected) {
    return `<div class="pr-page">${pageHead("项目空间")}${portfolio(state,[])}
      ${emptyBox("可以先建独立项目，或从团队群聊开始。", perms.canWrite ? `<button class="pr-btn primary" data-desktop-tab="prism-newchat" type="button">发起对话 · 一键拉群</button>` : "")}</div>`;
  }
  const orders = (state.workOrders ?? []).filter((o) => managedOrder(o) && o.groupId === selected.id);
  // Only explicitly linked notes belong here. Labels can collide across groups.
  const projectNotes = perms.canAdmin ? (state.notes ?? []).filter(n=>n.tags?.includes("项目:"+selected.id)) : [];
  const tab = prismPage.projectTab;
  let body = "";
  if (tab === "overview") {
    const running = orders.filter((o) => o.status !== "done").slice(0, 5);
    const acts = selected.messages.slice(-5).reverse();
    body = `
      <div class="pr-project-hero"><div><small>${({parallel:"并行协作",commander:"总控调度",review:"交叉评审",a2a_relay:"成员接力"} as Record<string,string>)[selected.workflowMode||"commander"]||"团队协作"} · ${selected.members.length} 位成员</small>
        <h2>${esc(selected.name)}</h2><p>${esc(selected.sharedContext?.slice(0, 90) || "进入群聊继续推进这个项目。")}</p>
        <button class="pr-btn light" data-prism-open-group="${esc(selected.id)}" type="button">▶ 进入项目群聊</button></div></div>
      <div class="pr-two-cols">
        <section><div class="pr-section-head"><h2>正在进行</h2><span class="pr-spacer"></span>
          <button class="pr-link" data-prism-project-tab="tasks" type="button">全部任务 ${I.chev}</button></div>
          ${running.length ? running.map((o) => `<div class="pr-todo-row"><span class="pr-checkbox"></span><span class="pr-todo-title">${esc(o.title || o.content.slice(0, 36))}</span><small>${fmtDate(o.updatedAtMs)}</small></div>`).join("") : emptyBox("暂无进行中的工单。")}
          <h2 class="pr-h2">最近素材</h2>
          ${projectNotes.length ? projectNotes.slice(0, 3).map((n) => `<div class="pr-todo-row"><span class="pr-todo-title">${esc(n.title || "未命名笔记")}</span><small>${fmtDate(n.updatedAtMs)}</small></div>`).join("") : emptyBox("暂无素材笔记。")}
        </section>
        <section class="pr-card"><h3>项目动态</h3>
          ${acts.length ? acts.map((m) => `<div class="pr-activity-row static">${avatar(m.senderName || "主", "sm")}<span class="pr-activity-text"><b>${esc(m.senderName || "主理人")}</b> ${esc(m.content.slice(0, 48))}<br><small>${relTime(m.createdAtMs)}</small></span></div>`).join("") : emptyBox("暂无动态。")}
          <button class="pr-btn ghost full" data-prism-open-group="${esc(selected.id)}" type="button">进入项目群聊</button>
        </section>
      </div>`;
  } else if (tab === "assets") {
    const notes = projectNotes;
    const files = prismPage.groupFiles?.groupId === selected.id ? prismPage.groupFiles.files : null;
    const storage = prismPage.storageUsage;
    const groupBytes = storage?.groupBytes.find((g) => g.groupId === selected.id)?.bytes;
    body = `
      <div class="pr-section-head"><h2>群文件</h2><span class="pr-count-badge">${files ? files.length : "…"}</span>
        <span class="pr-muted">${storage ? `存储总占用 ${fmtBytes(storage.totalBytes)} · 本群 ${groupBytes != null ? fmtBytes(groupBytes) : "—"}` : "存储占用加载中…"}</span>
        <span class="pr-spacer"></span>
        ${perms.canWrite ? `${uploadControls("assets-"+selected.id,"选择文件",activeFileSends.has(selected.id))}
        ${uploads["assets-"+selected.id]?.length ? `<button class="pr-btn primary" data-pr-send-files="${esc(selected.id)}" type="button" ${activeFileSends.has(selected.id) ? "disabled" : ""}>上传到群</button>` : ""}` : ""}
      </div>
      <div class="pr-drop-zone" data-pr-group-drop="${esc(selected.id)}">
        ${prismPage.groupFilesLoading && !files ? `<div class="pr-skeleton"></div><div class="pr-skeleton"></div>`
          : files && files.length ? `<div class="pr-card-list">${files.map((f) => `
            <div class="pr-card pr-hover-row">
              ${f.mimeType.startsWith("image/") && safeGroupFileUrl(f.url) ? `<img class="pr-file-thumb" src="${esc(safeGroupFileUrl(f.url))}" alt="${esc(f.name)}" />` : `<div class="pr-file-icon">${esc((f.name.split(".").pop() || "文件").slice(0, 6))}</div>`}
              <b>${esc(f.name)}</b>
              <small>${esc(f.senderName)} · ${fmtDate(f.createdAtMs)} ${fmtTime(f.createdAtMs)} · ${fmtBytes(f.sizeBytes)}</small>
              <div class="pr-head-actions">
                ${safeGroupFileUrl(f.url) ? `<a class="pr-mini" href="${esc(safeGroupFileUrl(f.url))}" target="_blank" rel="noopener noreferrer">预览/下载</a>` : f.url ? `<span class="pr-muted">链接已拦截（非 http/https/blob/data 图片）</span>` : ""}
                ${perms.canWrite ? `<button class="pr-mini danger" data-pr-group-file-delete="${esc(f.msgId)}" data-pr-group-id="${esc(selected.id)}" type="button">删除</button>` : ""}
              </div>
            </div>`).join("")}</div>`
          : emptyBox("群里暂无文件。把文件拖到这里，或点「选择文件」，核对后再上传到群。")}
      </div>
      <h2 class="pr-h2">素材笔记</h2>
      ${notes.length ? `<div class="pr-card-list">${notes.map((n) => `<div class="pr-card"><b>${esc(n.title || "未命名笔记")}</b><p>${esc(n.content.slice(0, 120))}</p><small>${fmtDate(n.updatedAtMs)}${n.tags?.length ? ` · ${esc(n.tags.join(" / "))}` : ""}</small></div>`).join("")}</div>`
        : emptyBox(perms.canAdmin ? `暂无关联笔记。给笔记添加标签「项目:${esc(selected.id)}」即可关联。` : "暂无可见素材。", `<button class="pr-btn primary" data-desktop-tab="notes" type="button">打开笔记本</button>`)}`;
  } else if (tab === "tasks") {
    body = orders.length ? `<div class="pr-task-list">${orders.map((o) => `<div class="pr-task-card"><span class="pr-tag">${esc(orderStatusLabels[o.status] ?? "状态待确认")}</span><b>${esc(o.title || o.content.slice(0, 40))}</b><p>${esc(o.content.slice(0, 100))}</p><small>${fmtDate(o.updatedAtMs)} ${fmtTime(o.updatedAtMs)}</small></div>`).join("")}</div>`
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
        <small>${esc(acc?.alias ?? "未绑账号")}${acc?.quotaPercent != null ? ` · ${prismQuota(acc).label}` : ""}</small></div>`;
    }).join("") || emptyBox("暂无成员角色。")}</div>
    ${perms.canAdmin ? `<button class="pr-btn ghost" data-desktop-tab="contacts" type="button">成员与账号管理</button>` : ""}`;
  }
  return `<div class="pr-page">
    ${pageHead("项目空间", `<label class="pr-select">${I.folder}<select id="pr-project-select">
      ${groups.map((g) => `<option value="${esc(g.id)}" ${g.id === selected.id ? "selected" : ""}>${esc(g.name)}</option>`).join("")}</select></label>
      ${perms.canWrite ? `<button class="pr-btn ghost" data-desktop-tab="prism-newchat" type="button">邀请成员</button>` : ""}`)}
    ${portfolio(workingView(state),(workingView(state).workOrders??[]).filter(managedOrder))}
    ${renderDecisions(state,"prism-projects",selected.id)}
    <div class="pr-project-title"><h2>${esc(selected.name)}</h2>${memberAvatars(state, selected)}</div>
    ${subTabs([["overview", "项目概览"], ["assets", "素材库"], ["tasks", "项目任务"], ["versions", "版本与交付"], ["members", "成员"]], tab, "prism-project-tab")}
    ${body}
  </div>`;
}

// ---------------- P8 运营日历 ----------------
function renderCalendar(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  const base = new Date();
  base.setDate(1);
  base.setMonth(base.getMonth() + prismPage.calendarOffset);
  const year = base.getFullYear(), month = base.getMonth();
  const firstDow = (new Date(year, month, 1).getDay() + 6) % 7; // 周一为首
  const days = new Date(year, month + 1, 0).getDate();
  const today = new Date();
  const calEvents: CalendarEvent[] = Array.isArray(state.calendarEvents) ? state.calendarEvents : [];
  const items=calendarItems(state,businessMilestones(state));
  const day=prismPage.calendarDay || (today.getFullYear()===year && today.getMonth()===month ? today.getDate() : 1);
  const focus=new Date(year,month,day,9);
  const picked=items.filter(v=>dayIndex(v.atMs)===dayIndex(focus.getTime()));
  const startAt=focus.toDateString()===today.toDateString()?Date.now():focus.getTime();
  const grid=agendaGrid(items,year,month,day,firstDow,days);
  return `<div class="pr-page">
    ${pageHead("运营日历", `<button class="pr-btn ghost" data-desktop-tab="prism-projects" type="button">全部项目</button>
      ${perms.canWrite ? `<button class="pr-btn primary" data-pr-cal-add="1" type="button">＋ 新建日程</button>` : ""}`)}
    ${renderDecisions(state,"prism-calendar")}
    ${perms.canWrite && prismPage.calendarFormOpen ? (() => {
      const editing = calEvents.find((e) => e.id === prismPage.editingCalendarId);
      return `<div class="pr-edit-panel" data-pr-cal-form="1">
        <label class="pr-field"><span>日程标题</span>
          <input class="pr-input" data-cal-title="1" maxlength="80" placeholder="如：新品上架 / 活动开场" value="${esc(editing?.title ?? "")}" /></label>
        <div class="pr-form-grid">
          <label class="pr-field"><span>开始</span><input class="pr-input" data-cal-start="1" type="datetime-local" value="${esc(toLocalInputValue(editing?.startAtMs ?? startAt))}" /></label>
          <label class="pr-field"><span>结束</span><input class="pr-input" data-cal-end="1" type="datetime-local" value="${esc(toLocalInputValue(editing?.endAtMs ?? startAt + 3600_000))}" /></label>
          <label class="pr-field"><span>岗位</span><select class="pr-input" data-cal-position="1"><option value="">不指定</option>
            ${effectiveTeamPositions(state).map((pos) => `<option value="${esc(pos.id)}" ${editing?.positionId === pos.id ? "selected" : ""}>${esc(pos.name)}</option>`).join("")}</select></label>
          <label class="pr-field"><span>提前提醒（分钟）</span><input class="pr-input" data-cal-remind="1" type="number" min="0" max="10080" value="${editing?.remindBeforeMins ?? 30}" /></label>
        </div>
        <label class="pr-field"><span>备注</span><input class="pr-input" data-cal-note="1" maxlength="200" value="${esc(editing?.note ?? "")}" /></label>
        <div class="pr-head-actions">
          <button class="pr-btn ghost" data-pr-cal-cancel="1" type="button">取消</button>
          <button class="pr-btn primary" data-pr-cal-save="1" type="button">${editing ? "保存日程" : "新建日程"}</button>
        </div></div>`;
    })() : ""}
    ${calEvents.length ? `<div class="pr-section-head"><h2>日程</h2><span class="pr-count-badge">${calEvents.length}</span></div>
      ${[...calEvents].sort((a, b) => a.startAtMs - b.startAtMs).slice(0, 10).map((ev) => `
        <div class="pr-todo-row pr-hover-row"><span class="pr-tag">日程</span>
          <span class="pr-todo-title">${esc(ev.title)}${ev.note ? ` · ${esc(ev.note)}` : ""}</span>
          ${ev.positionId ? `<span class="pr-position-tag">${esc(teamPositionName(state, ev.positionId))}</span>` : ""}
          <small>${fmtDate(ev.startAtMs)} ${fmtTime(ev.startAtMs)}${ev.remindBeforeMins ? ` · 提前 ${ev.remindBeforeMins} 分钟提醒` : ""}</small>
          ${perms.canWrite ? `<span class="pr-row-ops">
            <button class="pr-hover-btn" data-pr-cal-edit="${esc(ev.id)}" title="编辑" type="button">✎</button>
            <button class="pr-hover-btn danger" data-pr-cal-delete="${esc(ev.id)}" title="删除" type="button">×</button></span>` : ""}
        </div>`).join("")}` : ""}
    <div class="pr-cal-layout">
      <section class="pr-card">
        <div class="pr-cal-head"><h2>${year} 年 ${month + 1} 月</h2>
          <button class="pr-icon-btn" data-prism-cal="-1" type="button">‹</button>
          <button class="pr-icon-btn" data-prism-cal="1" type="button">›</button>
          <button class="pr-mini" data-prism-cal="0" type="button">今天</button>
          <span class="pr-spacer"></span><span class="pr-seg"><b>月</b></span></div>
        <div class="pr-cal-week">${["周一", "周二", "周三", "周四", "周五", "周六", "周日"].map((w) => `<span>${w}</span>`).join("")}</div>
        <div class="pr-cal-grid">${grid}</div>
        <p class="pr-muted">按计划日期显示。无日期的任务在工作台「待排期」。</p>
      </section>
      <aside class="pr-card pr-cal-side">
        <h3>${month+1} 月 ${day} 日 ${focus.toDateString()===today.toDateString()?'<span class="pr-tag">今天</span>':""}</h3>
        <p class="pr-muted">共 ${picked.length} 项日程</p>
        ${picked.length ? picked.map(v => `<div class="pr-cal-today"><small>${fmtTime(v.atMs)} · ${v.kind}</small><b>${esc(v.title)}</b></div>`).join("") : emptyBox("当天暂无安排")}
        ${perms.canWrite ? `<button class="pr-btn ghost full" data-pr-cal-add="1" type="button">＋ 添加当日日程</button>` : ""}
      </aside>
    </div>
  </div>`;
}

// ---------------- P15/P16 知识库 ----------------
function renderKnowledge(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  const { knowledgeQuery: query, knowledgeTab: tab, knowledgeProject: project, knowledgeLimit: limit } = prismPage;
  const roster = effectivePrismMembers(state);
  const origin = (r:ReturnType<typeof recall>[number]) => {
    const m = r.role && roster.find(x=>memberRoleId(x)===r.role);
    return m ? m.name + " · " + m.title : r.origin;
  };
  const item = recall(state, "", tab, project, prismPage.knowledgeRole).find(r=>r.id===prismPage.knowledgeDetailId);
  if (item) {
    const related = (item.links?.length ? recall(state,"",item.kind).filter(x=>item.links!.includes(x.id)) : recall(state,item.title,item.group ? "all" : item.kind,item.group,item.role)).filter(x=>x.id!==item.id && x.group===item.group && x.role===item.role).slice(0,4);
    return `<div class="pr-page">
      ${pageHead(categories[item.kind], '<button class="pr-btn ghost" data-prism-knowledge-back>返回知识库</button>')}
      <article class="pr-card pr-memory-detail">
        <h2>${esc(item.title)}</h2>
        ${item.evidence||item.validity?`<p class="pr-tag">${esc(item.evidence||item.validity||"")}${item.excluded?" · 总控不再引用":""}</p>`:""}
        <p class="pr-muted">${esc(origin(item))} ${item.at?fmtDateTime(item.at):""}
          ${item.group ? `<button class="pr-link" data-prism-open-group="${esc(item.group)}">打开来源项目</button>` : ""}</p>
        <div class="pr-body-text">${esc(item.body)}</div>
      </article>
      ${related.length ? `<h2 class="pr-h2">相关资料</h2>${related.map(r=>`<button class="pr-btn ghost" data-prism-knowledge-detail="${esc(r.id)}">${esc(r.title)}</button>`).join(" ")}` : ""}
    </div>`;
  }
  const rows = recall(state,query,tab,project,prismPage.knowledgeRole);
  return `<div class="pr-page">
    ${pageHead("知识库", perms.canAdmin ? '<button class="pr-btn primary" data-desktop-tab="notes">＋ 添加笔记</button>' : "")}
    ${perms.canAdmin?`<div class="pr-memory-summary"><span data-library-status>${esc(libraryState(state))}</span><button type="button" class="pr-link" data-library-refresh>重新读取本机知识库</button></div>`:""}
    ${perms.canAdmin?'<details class="p2-guidance"><summary>管理知识有效期</summary>笔记可加标签「有效至：2027-12-31」「已废止」「已替代」或「已停用」。过期和停用笔记保留在搜索结果中，总控不再自动引用。</details>':""}
    <div class="pr-memory-tools">
      <div class="pr-search-big">${I.search}<input id="pr-knowledge-search" type="search" placeholder="检索项目、复盘结论、笔记或方法" value="${esc(query)}" /></div>
      <select class="pr-input" data-knowledge-project aria-label="按项目检索"><option value="">全部可见资料</option>
      ${state.groupChats.map(g=>`<option value="${esc(g.id)}" ${g.id===project?"selected":""}>${esc(g.name)}</option>`).join("")}</select>
    </div>
    ${subTabs([["all","全部"], ["review","项目复盘"], ["decision","决策记忆"], ["orders","已完成工单"], ...(!project ? [["methods","岗位方法"], ...(perms.canAdmin ? [["offline","折光大脑"],["codex","Codex 方法"],["notes","学习笔记"]] : [])] as [string,string][] : [])],tab,"prism-knowledge-tab")}
    <div class="pr-memory-summary"><b>${query ? "检索结果" : "最近更新"} · ${rows.length}</b>
      <span>关键词与概念检索 · 本机更新</span></div>
    ${rows.slice(0,limit).map(r=>`<button class="pr-memory-row" data-prism-knowledge-detail="${esc(r.id)}">
      <span class="pr-agent-tag">${categories[r.kind]}</span>
      <span><b>${esc(r.title)}</b><small>${esc([r.evidence,r.validity,r.excerpt.slice(0,150)].filter(Boolean).join(" · "))}</small></span>
      <span>${esc(origin(r))}</span><small>${r.at?relTime(r.at):"内置"}</small>
    </button>`).join("") || emptyBox(query ? "没有匹配的资料，请尝试其他关键词。" : "暂无资料。")}
    ${rows.length>limit?'<button class="pr-btn ghost" data-knowledge-more>查看更多</button>':""}
    ${perms.canAdmin ? `<details class="pr-track"><summary>知识库设置</summary>${renderMethodInjectionRow(state)}</details>` : ""}
  </div>`;
}

function fmtDateTime(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function renderTeamMembers(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  const users = normTeamUsers(state);
  const audit = normTeamAudit(state);
  const serverUrl = (state.settings?.teamServerUrl ?? "").trim();
  const editing = prismPage.editingTeamUserId
    ? users.find((u) => u.id === prismPage.editingTeamUserId)
    : undefined;
  const groupName = (id: string) => state.groupChats.find((g) => g.id === id)?.name ?? id;
  const rows = users.map((u) => `
    <div class="pr-team-row ${u.disabled ? "disabled" : ""}">
      ${avatar(u.displayName, "sm")}
      <span class="pr-team-main"><b>${esc(u.displayName)}</b> ${roleBadge(u.role)} ${positionTags(state, u.positions)}
        <small>${esc(u.username)} · ${u.disabled ? "已停用" : "启用"} · 授权 ${u.projectIds.length} 个项目${u.projectIds.length ? `（${esc(u.projectIds.map(groupName).join("、"))}）` : ""}</small>
        <small>创建 ${fmtDateTime(u.createdAtMs)} · 最近登录 ${fmtDateTime(u.lastLoginAtMs)}</small></span>
      <span class="pr-task-ops">
        <button class="pr-mini" data-prism-team-edit="${esc(u.id)}" type="button">编辑</button>
        ${prismPage.confirmDeleteTeamUserId === u.id
          ? `<button class="pr-mini danger" data-prism-team-delete-confirm="${esc(u.id)}" type="button" ${prismPage.teamBusy ? "disabled" : ""}>确认删除</button>
             <button class="pr-mini" data-prism-team-delete-cancel="1" type="button">取消</button>`
          : `<button class="pr-mini danger" data-prism-team-delete="${esc(u.id)}" type="button">删除</button>`}
      </span>
    </div>`).join("");
  const form = prismPage.teamFormOpen ? `
    <section class="pr-card pr-team-form" data-team-user-form="1">
      <h3>${editing ? `编辑成员 · ${esc(editing.displayName)}` : "新增成员"}</h3>
      <div class="pr-form-grid">
        <label class="pr-field"><span>用户名（登录用）</span>
          <input class="pr-input" data-team-user-username="1" type="text" autocomplete="off"
            placeholder="如 zhangsan" value="${esc(editing?.username ?? "")}" /></label>
        <label class="pr-field"><span>显示名</span>
          <input class="pr-input" data-team-user-displayname="1" type="text" autocomplete="off"
            placeholder="如 张三" value="${esc(editing?.displayName ?? "")}" /></label>
        <label class="pr-field"><span>${editing ? "重置密码（留空不改）" : "初始密码"}</span>
          <input class="pr-input" data-team-user-password="1" type="password" autocomplete="new-password"
            placeholder="${editing ? "填新密码即重置" : "给成员的初始密码"}" /></label>
        <label class="pr-field"><span>角色档位（权限第一维）</span>
          <select class="pr-input" data-team-user-role="1">
            ${(["admin", "member", "readonly"] as TeamRole[]).map((r) =>
              `<option value="${r}" ${(editing?.role ?? "member") === r ? "selected" : ""}>${TEAM_ROLE_LABEL[r]}${r === "admin" ? "（可管成员/工具/网关/账号）" : r === "member" ? "（派活/群聊/工单）" : "（仅浏览）"}</option>`).join("")}
          </select></label>
      </div>
      <div class="pr-field"><span>岗位（权限第二维，可多选；总监/主审可审结，岗位决定可用工具与工单归属）</span>
        <div class="pr-check-chips">${effectiveTeamPositions(state).map((pos) => `
          <label class="pr-check-chip"><input type="checkbox" data-team-user-position="${esc(pos.id)}"
            ${editing?.positions.includes(pos.id) ? "checked" : ""} /><span>${esc(pos.name)}${pos.canApprove ? " · 可审结" : ""}${pos.canDispatch ? "" : " · 不可派活"}</span></label>`).join("")}</div>
      </div>
      <div class="pr-field"><span>授权项目（现有群聊，可多选）</span>
        ${state.groupChats.length ? `<div class="pr-check-chips">${state.groupChats.map((g) => `
          <label class="pr-check-chip"><input type="checkbox" data-team-user-project="${esc(g.id)}"
            ${editing?.projectIds.includes(g.id) ? "checked" : ""} /><span>${esc(g.name)}</span></label>`).join("")}</div>`
          : `<p class="pr-muted">暂无群聊项目，先建群后再授权；也可先建成员、之后编辑补授权。</p>`}
      </div>
      <label class="pr-check-row"><input type="checkbox" data-team-user-disabled="1" ${editing?.disabled ? "checked" : ""} />
        <span>停用该成员（停用后不能登录）</span></label>
      <div class="pr-head-actions">
        <button class="pr-btn ghost" data-prism-team-form-cancel="1" type="button">取消</button>
        <button class="pr-btn primary" data-prism-team-save="1" type="button" ${prismPage.teamBusy ? "disabled" : ""}>
          ${prismPage.teamBusy ? "保存中…" : editing ? "保存成员" : "新增成员"}</button>
      </div>
    </section>` : "";
  return `
  ${prismPage.teamNotice ? `<p class="pr-form-notice" role="alert">${esc(prismPage.teamNotice)}</p>` : ""}
  <div class="pr-two-cols">
    <section class="pr-card">
      <h3>团队模式</h3>
      <label class="pr-check-row"><input type="checkbox" id="pr-team-mode-enabled" ${perms.teamMode ? "checked" : ""} />
        <span>开启团队模式（开启后需登录团队账号；关闭即单人免登录，零变化）</span></label>
      <label class="pr-field"><span>团队服务器地址</span>
        <input class="pr-input" id="pr-team-server-url" type="text" autocomplete="off"
          placeholder="如 https://team.example.com 或 http://192.168.1.10:8787" value="${esc(serverUrl)}" /></label>
      <div class="pr-head-actions">
        <button class="pr-btn primary" data-prism-team-mode-save="1" type="button" ${prismPage.teamBusy ? "disabled" : ""}>
          ${prismPage.teamBusy ? "保存中…" : "保存团队设置"}</button>
      </div>
      <p class="pr-muted">当前：${perms.teamMode
        ? perms.session ? `团队模式，已登录 ${esc(perms.session.displayName)}（${TEAM_ROLE_LABEL[perms.session.role]}）` : "团队模式，未登录"
        : "单人模式（免登录）"}。开启前请先在下方建好至少一个管理员账号，并把服务器地址发给成员。</p>
    </section>
    <section class="pr-card">
      <h3>邀请成员加入</h3>
      <p class="pr-muted">1. 成员在各自电脑安装同一款折光软件；<br/>
      2. 打开软件后在设置/运营中心开启团队模式，填入同一服务器地址${serverUrl ? `（<b>${esc(serverUrl)}</b>）` : ""}；<br/>
      3. 用管理员在下方分配的用户名与初始密码登录；<br/>
      4. 登录后只能看到被授权的项目；权限=角色档位×岗位（岗位决定可用工具、工单归属与审结）。</p>
    </section>
  </div>
  <div class="pr-section-head"><h2>成员列表</h2><span class="pr-count-badge">${users.length}</span>
    <span class="pr-spacer"></span>
    <button class="pr-btn primary" data-prism-team-add="1" type="button">＋ 新增成员</button></div>
  ${form}
  ${users.length ? `<div class="pr-team-list">${rows}</div>`
    : emptyBox("暂无团队成员。先新增一个管理员账号，再开启团队模式。")}
  <div class="pr-section-head"><h2>岗位矩阵（角色档位 × 岗位）</h2></div>
  <div class="pr-table">
    <div class="pr-table-head pr-position-head"><span>岗位</span><span>绑定成员</span><span>可审结</span><span>可派活</span><span>工具 / 工单类型</span></div>
    ${effectiveTeamPositions(state).map((pos) => {
      const bound = users.filter((u) => u.positions.includes(pos.id));
      return `<div class="pr-table-row pr-position-row">
        <span><span class="pr-position-tag">${esc(pos.name)}</span></span>
        <span>${bound.length ? esc(bound.map((u) => u.displayName).join("、")) : "—"}</span>
        <span>${pos.canApprove ? "✓" : "—"}</span>
        <span>${pos.canDispatch ? "✓" : "—"}</span>
        <span>${esc([...pos.tools, ...pos.orderTypes].join("、") || "不限")}</span></div>`;
    }).join("")}
  </div>
  <p class="pr-muted">岗位定义由后端下发（缺失时用预置十岗）；成员的角色档位与岗位在上方表单一屏配置，工具的可用岗位在工具注册表条目里配置。</p>
  <div class="pr-section-head"><h2>审计日志</h2><span class="pr-count-badge">${audit.length}</span>
    <span class="pr-spacer"></span>
    <button class="pr-btn ghost" data-prism-team-audit-export="1" type="button" ${prismPage.teamBusy ? "disabled" : ""}>导出审计 JSON</button></div>
  ${audit.length ? `<div class="pr-table">
      <div class="pr-table-head pr-audit-head"><span>时间</span><span>账号</span><span>操作</span><span>详情</span></div>
      ${audit.slice(0, 50).map((a) => `<div class="pr-table-row pr-audit-row">
        <span>${fmtDateTime(a.tsMs)}</span><span>${esc(a.username || "—")}</span>
        <span>${esc(auditActions.get(a.action) ?? (a.action || "—"))}</span><span>${esc(a.detail)}</span></div>`).join("")}
    </div>${audit.length > 50 ? `<p class="pr-muted">仅显示最近 50 条，导出 JSON 含全部记录。</p>` : ""}`
    : emptyBox("暂无审计记录。登录、成员变更等操作会记录在这里。")}`;
}


// ---------------- 智能体账号注册表（Muse/Dot/Codex/自定义/MCP 多账号） ----------------
function quotaBar(quota: ReturnType<typeof prismQuota>): string {
  const { remaining, low, label } = quota;
  if (remaining == null) return `<small>${esc(label)}</small>`;
  const cls = low ? "danger" : remaining <= 35 ? "warn" : "";
  return `<span class="pr-quota-bar ${cls}"><i style="width:${remaining}%"></i></span><small>${esc(label)}</small>`;
}
function occupancyText(state: ManagerSnapshot, key: AccountKey): string {
  const occ = accountOccupancy(state, key);
  if (!occ.count) return "未占用";
  const parts = [...occ.memberNames, ...occ.groupNames];
  return `占用 ${occ.count}：${parts.slice(0, 3).join("、")}${parts.length > 3 ? "…" : ""}`;
}

function renderAgentRegistry(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  const canEdit = perms.canAdmin;
  const groupCard = (g: AgentGroupId, cardsHtml: string, addHtml: string) => `
    <div class="pr-section-head"><h2>${esc(AGENT_GROUP_LABEL[g])}</h2>${addHtml}</div>
    ${cardsHtml || emptyBox(`暂无 ${AGENT_GROUP_LABEL[g]} 账号。`)}`;
  const accountCard = (key: AccountKey, name: string, sub: string, quota: ReturnType<typeof prismQuota>, quotaText: string) => {
    const isDefault = state.activeAccount && accountKeyId(state.activeAccount) === accountKeyId(key);
    return `<div class="pr-card pr-agent-card">
      <div class="pr-agent-head"><b>${esc(name)}</b><span class="pr-agent-tag">${esc(agentAccountTag(state, key))}</span>
        ${isDefault ? `<span class="pr-tag">当前默认</span>` : ""}</div>
      <p class="pr-muted">${esc(sub)} ${renderExitBadge(state, key.uuid)}</p>
      <div class="pr-agent-quota">${quotaBar(quota)}${quotaText ? `<small>${esc(quotaText)}</small>` : ""}</div>
      <p class="pr-muted">${esc(occupancyText(state, key))}</p>
      ${renderSeatEvidence(state, key)}
      ${canEdit ? `<div class="pr-head-actions">
        ${isDefault ? "" : `<button class="pr-mini primary" data-pr-agent-switch="${esc(accountKeyId(key))}" type="button">切换默认</button>`}
        <button class="pr-mini" data-desktop-tab="contacts" type="button">改名/代理</button>
        <button class="pr-mini danger" data-pr-agent-remove="${esc(accountKeyId(key))}" type="button">退出/移除</button>
      </div>` : ""}
    </div>`;
  };
  const byGroup = (g: AgentGroupId) => state.accounts
    .filter((a) => agentGroupOf(state, { providerId: a.providerId, uuid: a.uuid }) === g)
    .map((a) => accountCard(
      { providerId: a.providerId, uuid: a.uuid },
      a.alias,
      `${a.authState === "authenticated" ? "已登录" : a.authState === "logged_out" ? "未登录" : "状态未知"} · ${a.proxyPoolId ? "代理池" : a.proxyUrl ? "已配代理" : "系统网络"}`,
      prismQuota(a),
      prismQuota(a).extra ? "" : a.quotaText ?? ""
    )).join("");
  const extCard = (e: ManagerSnapshot["externalAgents"][number]) => {
    const key = { providerId: e.kind === "openai_api" ? "api" : "cli", uuid: e.id };
    const isDefault = state.activeAccount && accountKeyId(state.activeAccount) === accountKeyId(key);
    return `<div class="pr-card pr-agent-card">
      <div class="pr-agent-head"><b>${esc(e.name)}</b><span class="pr-agent-tag">${esc(agentAccountTag(state, key))}</span>
        ${isDefault ? `<span class="pr-tag">当前默认</span>` : ""}</div>
      <p class="pr-muted">${e.kind === "openai_api" ? `API · ${esc(e.baseUrl)} · ${esc(e.model)}` : `CLI · ${esc(e.command)} ${esc(e.args.join(" "))}`}${e.providerPreset ? ` · 预置 ${esc(e.providerPreset)}` : ""}</p>
      <p class="pr-muted">${esc(occupancyText(state, key))}</p>
      ${renderSeatEvidence(state, key)}
      ${canEdit ? `<div class="pr-head-actions">
        ${isDefault ? "" : `<button class="pr-mini primary" data-pr-agent-switch="${esc(accountKeyId(key))}" type="button">切换默认</button>`}
        ${e.kind === "openai_api" ? `<button class="pr-mini" data-pr-agent-test="${esc(e.id)}" type="button">测试连接</button>` : `<span class="pr-muted">CLI 保存后在成员派活时验证</span>`}
        <button class="pr-mini danger" data-pr-ext-delete="${esc(e.id)}" type="button">删除</button>
      </div>` : ""}
    </div>`;
  };
  const extByGroup = (g: AgentGroupId) => (state.externalAgents ?? [])
    .filter((e) => agentGroupOf(state, { providerId: e.kind === "openai_api" ? "api" : "cli", uuid: e.id }) === g)
    .map(extCard).join("");
  const mcpTools = (state.toolRegistry ?? []).filter((t) => t.kind === "mcp_stdio" || t.kind === "mcp_http");
  const preset = prismPage.agentFormPreset;
  const form = canEdit && prismPage.agentFormOpen ? `
    <section class="pr-card pr-team-form" data-pr-agent-form="1">
      <h3>${preset === "dot" ? "添加 Dot 账号" : preset === "codex_cli" ? "添加 Codex 账号" : "添加接口或命令行智能体"}</h3>
      <p class="pr-muted">模板不带密钥，连接信息由你填写；凭据只存本机 externalAgents 存储。同步导出为口令加密密文（非明文），但 externalAgents 是否被打包前端不可见，以后端为准，请勿把备份口令外泄。</p>
      <div class="pr-form-grid">
        <label class="pr-field"><span>名称</span><input class="pr-input" data-agent-name="1" maxlength="40"
          value="${preset === "dot" ? "Dot" : preset === "codex_cli" ? "Codex-CLI" : ""}" placeholder="如 Dot-号1" /></label>
        <label class="pr-field"><span>类型</span><select class="pr-input" data-agent-kind="1">
          <option value="openai_api" ${preset === "codex_cli" ? "" : "selected"}>OpenAI 兼容 API</option>
          <option value="local_cli" ${preset === "codex_cli" ? "selected" : ""}>本地命令行</option></select></label>
        <label class="pr-field"><span>Base URL（API）</span><input class="pr-input" data-agent-base="1" placeholder="https://…/v1" /></label>
        <label class="pr-field"><span>API Key（API）</span><input class="pr-input" data-agent-key="1" type="password" autocomplete="off" placeholder="只存本机" /></label>
        <label class="pr-field"><span>模型（API）</span><input class="pr-input" data-agent-model="1" placeholder="模型名" /></label>
        <label class="pr-field"><span>命令行程序</span><input class="pr-input" data-agent-command="1"
          value="${preset === "codex_cli" ? "codex" : ""}" placeholder="如 codex / dot" /></label>
        <label class="pr-field"><span>命令行参数（空格分隔）</span><input class="pr-input" data-agent-args="1"
          value="${preset === "codex_cli" ? "exec {prompt}" : ""}" placeholder="exec {prompt}" /></label>
      </div>
      ${prismPage.agentTestResult ? `<p class="pr-muted">${esc(prismPage.agentTestResult)}</p>` : ""}
      <div class="pr-head-actions">
        <button class="pr-btn ghost" data-pr-agent-form-cancel="1" type="button">取消</button>
        <button class="pr-btn ghost" data-pr-agent-test-form="1" type="button">测试连接（API）</button>
        <button class="pr-btn primary" data-pr-agent-save="1" type="button">保存智能体账号</button>
      </div>
    </section>` : "";
  return `
  ${prismPage.agentNotice ? `<p class="pr-form-notice" role="alert">${esc(prismPage.agentNotice)}</p>` : ""}
  ${renderProfileSummary(state)}
  <p class="pr-muted">智能切号优先选择同类型中剩余额度最多的账号。开团优先保留可用的手动绑定。</p>
  ${canEdit ? `<div class="pr-head-actions">
    <button class="pr-btn primary" data-desktop-tab="contacts" type="button">＋ 新增 Muse / Dot 登录</button>
    <button class="pr-btn ghost" data-pr-agent-add="dot" type="button">添加 Dot 账号（模板）</button>
    <button class="pr-btn ghost" data-pr-agent-add="codex_cli" type="button">添加 Codex 账号（模板）</button>
    <button class="pr-btn ghost" data-pr-agent-add="custom" type="button">添加自定义接口或命令</button>
    ${["muse", "dot"].map((pid) => state.accounts.some((a) => a.providerId === pid)
      ? `<button class="pr-btn ghost" data-pr-agent-smart-switch="${pid}" type="button">${pid === "muse" ? "Muse" : "Dot"} 智能切号</button>` : "").join("")}
  </div>` : ""}
  ${form}
  ${groupCard("muse", `<div class="pr-project-grid">${byGroup("muse")}</div>`, "")}
  ${groupCard("dot", `<div class="pr-project-grid">${byGroup("dot")}${extByGroup("dot")}</div>`, "")}
  ${groupCard("codex", `<div class="pr-project-grid">${extByGroup("codex")}</div>`, "")}
  ${groupCard("custom", `<div class="pr-project-grid">${byGroup("custom")}${extByGroup("custom")}</div>`, "")}
  ${groupCard("mcp", mcpTools.length ? `<div class="pr-card-list">${mcpTools.map((t) => `
      <div class="pr-card"><b>${esc(t.name)}</b><span class="pr-agent-tag">${esc(t.kind === "mcp_stdio" ? "本地工具" : t.kind === "mcp_http" ? "网络工具" : "命令行工具")}</span>
      <p class="pr-muted">${esc(t.command || t.url || "未填命令/地址")}${t.enabled ? "" : " · 已停用"}</p>
      <button class="pr-mini" data-prism-brain="tools" type="button">在工具注册表管理</button></div>`).join("")}</div>` : "", "")}
  `;
}

// ---------------- 额度成本页 ----------------
function renderQuotaCost(state: ManagerSnapshot): string {
  const orders = (state.workOrders ?? []).filter(managedOrder);
  const audit = normTeamAudit(state).filter((a) => /switch|切号|账号/i.test(`${a.action} ${a.detail}`));
  const rows = state.accounts.map((a) => {
    const key = { providerId: a.providerId, uuid: a.uuid };
    const orderCount = orders.filter((o) => o.account && accountKeyId(o.account) === accountKeyId(key)).length;
    const msgCount = state.groupChats.reduce(
      (n, g) => n + g.messages.filter((m) => m.sender && accountKeyId(m.sender) === accountKeyId(key)).length, 0);
    const warn = prismQuota(a).low;
    return `<div class="pr-todo-row">
      <span class="pr-todo-title"><b>${esc(a.alias)}</b> <span class="pr-agent-tag">${esc(agentAccountTag(state, key))}</span>
        ${warn ? `<span class="pr-tag pr-tag-danger">额度预警</span>` : ""}</span>
      ${quotaBar(prismQuota(a))}
      <small>${esc(a.quotaText ?? "")} · 工单 ${orderCount} · 群消息 ${msgCount}（估算）</small>
    </div>`;
  }).join("");
  return `
    <p class="pr-muted">用量根据本机工单和群消息估算。剩余额度低于或等于 15% 时预警。</p>
    ${rows || emptyBox("暂无账号。")}
    <div class="pr-section-head"><h2>切号记录</h2><span class="pr-count-badge">${audit.length}</span></div>
    ${audit.length ? audit.slice(0, 20).map((a) => `<div class="pr-todo-row"><small>${fmtDateTime(a.tsMs)}</small><span class="pr-todo-title">${esc(auditActions.get(a.action) ?? a.action)} ${esc(a.detail)}</span><small>${esc(a.username)}</small></div>`).join("")
      : emptyBox("审计中暂无切号记录（后端未记录 switch 时此处为空，不编造）。")}`;
}

// ---------------- 系统页（备份/恢复/导出/日志/更新/存储） ----------------
function renderSystemPage(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  const storage = prismPage.storageUsage;
  return `
  ${prismPage.systemNotice ? `<p class="pr-form-notice" role="alert">${esc(prismPage.systemNotice)}</p>` : ""}
  <div class="pr-two-cols">
    <section class="pr-card"><h3>备份与恢复</h3>
      <p class="pr-muted">一键备份导出完整 JSON（含群聊/工单/成员/配置）。含密钥选项默认关；开启后文件含 API 密钥等敏感凭据，务必妥善保管、勿外发。</p>
      <label class="pr-check-row"><input type="checkbox" id="pr-backup-secrets" /><span>包含密钥（默认关，开启有风险）</span></label>
      <div class="pr-head-actions">
        <button class="pr-btn primary" data-pr-backup-export="1" type="button" ${perms.canAdmin ? "" : "disabled"}>导出完整备份</button>
        <label class="pr-btn ghost pr-upload-label">恢复备份<input type="file" accept=".json,application/json" data-pr-backup-import="1" hidden ${perms.canAdmin ? "" : "disabled"} /></label>
      </div>
      <p class="pr-muted">配置导入导出走同一备份通道：导出即配置+数据全量，恢复为合并恢复，不删本地独有数据（恢复前建议先导出当前备份）。</p>
      <h3>数据导出</h3>
      <div class="pr-head-actions">
        <button class="pr-btn ghost" data-pr-orders-export="json" type="button">工单导出 JSON</button>
        <button class="pr-btn ghost" data-pr-orders-export="csv" type="button">工单导出 CSV</button>
        <button class="pr-btn ghost" data-prism-team-audit-export="1" type="button">审计导出 JSON</button>
      </div>
    </section>
    <section class="pr-card"><h3>存储与维护</h3>
      ${storage ? `<p class="pr-muted">总占用 ${fmtBytes(storage.totalBytes)} · 数据存储 ${fmtBytes(storage.storeBytes)}</p>
        ${storage.groupBytes.slice(0, 8).map((g) => `<div class="pr-todo-row"><span class="pr-todo-title">${esc(g.name)}</span><small>${fmtBytes(g.bytes)}</small></div>`).join("")}`
        : `<div class="pr-skeleton"></div><p class="pr-muted">存储占用加载中…（后端 get_storage_usage）</p>`}
      <div class="pr-head-actions">
        <button class="pr-btn ghost" data-pr-error-log="1" type="button">导出错误日志</button>
        <button class="pr-btn ghost" data-pr-check-update="1" type="button">手动检查更新</button>
        <button class="pr-btn ghost" data-pr-shortcuts="1" type="button">快捷键帮助（?）</button>
      </div>
      <p class="pr-muted">更新检查指向你的 Fork 仓库发布；窗口大小由系统窗口管理记忆，前端仅记录侧栏宽度与缩放，Tauri 侧无窗口记忆时重启按默认尺寸。</p>
    </section>
  </div>`;
}


// ---------------- P7/P17-22 运营中心 ----------------
import { bindAdvisorSchedule } from "./prism-advisor-schedule";
import { bindOpsSchedule } from "./prism-ops-schedule";
import { bindIdentityReview } from "./prism-identity-review";
import { renderBusiness, bindBusiness } from "./prism-business";
import { renderHivePanel, bindHivePanel } from "./prism-hive-panel";
import { h49DailyReportTable, h49DailyExpectations } from "./prism-h49-verify-host";
import { renderH48LoopPanel, bindH48LoopPanel } from "./prism-h48-panel";
function hiveLabOpen(state: ManagerSnapshot): boolean {
  if (state.settings?.hiveLabEnabled === true) return true;
  try { return typeof localStorage !== "undefined" && localStorage.getItem("prism.hiveLab") === "1"; } catch { return false; }
}


function renderOps(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  if (perms.teamMode && !perms.session) return emptyBox("请先登录团队账号。");
  const adminPages=["team","quota","accounts","system","agents"];
  const tab = adminPages.includes(prismPage.opsTab) && !perms.canAdmin ? "overview" : prismPage.opsTab;
  const accounts = state.accounts;
  const connections: Array<[string,string]> = [["connections","工具"],["agents","智能体账号"],["quota","额度成本"],["accounts","账号总览"],["system","系统"]];
  if (perms.canAdmin) connections.push(["team","团队成员"]);
  else connections.splice(1);
  const isConnection=connections.some(([id])=>tab===id);
  const head = `${pageHead("运营中心", `<button class="pr-btn ghost" data-prism-ops-tab="${isConnection?"overview":"connections"}" type="button">${isConnection?"返回经营":"团队与连接"}</button>`)}
    ${isConnection?"":renderDecisions(state,"prism-ops")}
    ${subTabs(isConnection?connections:(()=>{const tabs:[string,string][]=[["overview","门店经营"],["schedule","内容排期"],["receipt","发布回执"],["review","作品复盘"],["topics","选题与对标"],["inbox","团队消息"],["reviews","顾客评价"],["ads","投放"]];if(hiveLabOpen(state))tabs.push(["hivelab","蜂巢实验室"]);return tabs;})(),tab,"prism-ops-tab")}`;
  let body = "";
  if (tab === "team") {
    body = renderTeamMembers(state);
  } else if (tab === "agents") {
    body = renderAgentRegistry(state);
  } else if (tab === "quota") {
    body = renderQuotaCost(state);
  } else if (tab === "system") {
    body = renderSystemPage(state);
  } else if (tab === "connections") {
    body = `<div class="pr-head-actions"><button class="pr-btn ghost" data-prism-brain="tools" type="button">已接入工具</button>
      ${perms.canAdmin?`<button class="pr-btn ghost" data-desktop-tab="contacts" type="button">成员与账号</button>
      <button class="pr-btn ghost" data-desktop-tab="pools" type="button">代理池</button>
      <button class="pr-btn ghost" data-prism-brain="gateway" type="button">网关与自配模型</button>`:""}</div>
      <h2 class="pr-h2">工具与网关</h2>
      <div class="pr-two-cols"><section class="pr-card"><h3>工具注册表</h3>${renderToolRegistryTab(state)}</section>
      ${perms.canAdmin ? `<section class="pr-card"><h3>网关上游（自配模型）</h3>${renderGatewayUpstreams(state)}</section>` : ""}</div>`;
  } else if (tab === "accounts") {
    body = `<h2 class="pr-h2">我的账号 <span class="pr-count-badge">${accounts.length}</span></h2>
      ${accounts.length ? `<div class="pr-project-grid">${accounts.map((a) => `
        <div class="pr-card"><b>${esc(a.alias)}</b><p class="pr-muted">${esc(agentAccountTag(state, a))} · ${a.authState === "authenticated" ? "已登录" : a.authState === "logged_out" ? "未登录" : "登录状态待确认"}</p>
        <div class="pr-stat-inline"><span>额度</span><b>${esc(prismQuota(a).label)}</b></div>
        <small>${esc(a.quotaText ?? "额度待核对")}</small>${renderSeatEvidence(state, a)}</div>`).join("")}</div>`
        : emptyBox("暂无账号。平台运营指标尚未接入，接入后按原周期展示。", perms.canAdmin ? `<button class="pr-btn primary" data-desktop-tab="contacts" type="button">管理账号</button>` : "")}
      <p class="pr-muted">小红书/抖音/视频号等平台账号数据未接入本应用，不编造粉丝与播放指标。</p>`;
  } else if (tab === "hivelab") {
    body = hiveLabOpen(state)
      ? renderHivePanel(state,"测试店苏杭汇") + renderH48LoopPanel()
      : emptyBox("蜂巢实验室未启用。属隔离测试入口，仅在显式打开 hiveLabEnabled 后可见，默认关闭不影响生产。", "");
  } else if (["overview","schedule","receipt","review","reviews","ads"].includes(tab)) {
    body=renderBusiness(state,tab);
  } else if (tab === "inbox") {
    const msgs = sortedGroups(state).filter(g=>perms.canAdmin||perms.session?.projectIds.includes(g.id)).flatMap(g=>g.messages.slice(-8).map(m=>({g,m}))).sort((a,b)=>b.m.createdAtMs-a.m.createdAtMs).slice(0,8);
    body = `<div class="pr-two-cols"><section class="pr-card"><h3>最近团队消息</h3>
      ${msgs.length ? msgs.map(({ g, m }) => `<button class="pr-activity-row" data-prism-open-group="${esc(g.id)}" type="button">${avatar(m.senderName || "主", "sm")}<span class="pr-activity-text"><b>${esc(m.senderName || "主理人")}</b> ${esc(m.content.slice(0, 40))}<br><small>${esc(g.name)} · ${relTime(m.createdAtMs)}</small></span></button>`).join("") : emptyBox("暂无消息。平台评论/私信未接入。")}
      </section><aside class="pr-card"><h3>说明</h3><p class="pr-muted">这里只列出团队群聊中的消息。</p></aside></div>`;
  } else if (tab === "topics") {
    const notes = perms.canAdmin ? state.notes ?? [] : [];
    body = renderBusiness(state,"topics") + `<h2 class="pr-h2">选题库</h2>${notes.length ? `<div class="pr-card-list">${notes.map((n) => `<div class="pr-card"><b>${esc(n.title || "未命名选题")}</b><p>${esc(n.content.slice(0, 100))}</p><details><summary>查看原笔记</summary><p class="pr-body-text">${esc(n.content)}</p></details></div>`).join("")}</div>`
      : emptyBox("选题库暂无笔记。来自原作、搜索和评论的选题先记到笔记本。", `<button class="pr-btn primary" data-desktop-tab="notes" type="button">打开笔记本</button>`)}`;
  } else {
    body = emptyBox("该运营子页不存在，已回到运营概览。", `<button class="pr-btn primary" data-prism-ops-tab="overview" type="button">运营概览</button>`);
  }
  const focused = /class="[^"]*m3-shell/.test(body);
  if (focused) {
    const opsTabs: Array<[string, string]> = [["overview","门店经营"],["schedule","内容排期"],["receipt","发布回执"],["review","作品复盘"],["topics","选题与对标"],["inbox","团队消息"],["reviews","顾客评价"],["ads","投放"]];
    if (hiveLabOpen(state)) opsTabs.push(["hivelab","蜂巢实验室"]);
    return `<div class="pr-page pr-ops-focus">
      <div class="m3-ops-bar">
        <button class="pr-btn ghost" data-desktop-tab="prism-home" data-m3-back-prism="1" type="button">回折光</button>
        <details class="m3-ops-more">
          <summary>运营入口</summary>
          ${subTabs(opsTabs, tab, "prism-ops-tab").replace("</div>", `<button class="pr-subtab ${tab === "connections" ? "active" : ""}" data-prism-ops-tab="connections" type="button">团队与连接</button></div>`)}
        </details>
      </div>
      ${body}
    </div>`;
  }
  return `<div class="pr-page">${head}${body}</div>`;
}

// ---------------- P9 营销策划 ----------------
function renderMarketing(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  if (perms.teamMode && !perms.session) return emptyBox("请先登录团队账号。");
  const tpl = effectiveTeamTemplates(state).find((t) => t.name === "内容与增长");
  const candidate = tpl ? groupForTemplate(state, tpl) : undefined;
  const g = candidate && (perms.canAdmin||perms.session?.projectIds.includes(candidate.id)) ? candidate : undefined;
  const orders = g ? (state.workOrders ?? []).filter(o=>managedOrder(o)&&o.groupId===g.id).slice(0,5) : [];
  const tab = prismPage.marketingTab;
  const channelRows = [["小红书", "图文笔记与收藏", memberForPosition(state, "xhs")?.name ?? "待分配"], ["抖音", "短视频与主页访问", memberForPosition(state, "film")?.name ?? "待分配"], ["老客社群", "试吃/活动邀约", memberForPosition(state, "growth")?.name ?? "待分配"]]
    .map(([c, d, who]) => `
          <div class="pr-todo-row"><span class="pr-tag">${esc(c)}</span><span class="pr-todo-title">${esc(d)}</span>${avatar(who, "sm")}<small>${esc(who)}</small></div>`).join("");
  const orderRows = orders.length ? orders.map((o) => `<div class="pr-todo-row"><span class="pr-tag">${esc(orderStatusLabels[o.status] ?? "状态待确认")}</span><span class="pr-todo-title">${esc(o.title || o.content.slice(0, 32))}</span><small>${relTime(o.updatedAtMs)}</small></div>`).join("") : emptyBox("暂无营销工单，去工作台派活。");
  let body = "";
  if (tab === "audience") {
    body = `<section class="pr-card"><h3>受众洞察</h3>
      <p class="pr-muted">核心人群、推广周期与门店卖点在内容与增长群聊方案中确认；平台受众数据未接入，不编造画像指标。</p>
      ${g ? `<button class="pr-btn primary" data-prism-open-group="${esc(g.id)}" type="button">进入内容与增长群确认人群</button>` : emptyBox("还没有内容与增长群，先一键建群再定人群。")}</section>`;
  } else if (tab === "channels") {
    body = `<section class="pr-card"><h3>渠道计划</h3>${channelRows}
      <p class="pr-muted">渠道指标未接入平台后台，不显示示例数据。</p></section>`;
  } else if (tab === "assets" || tab === "review") {
    body=renderBusiness(state,tab);
  } else {
    body=renderBusiness(state,"plan")+ `<div class="pr-two-cols"><section class="pr-card"><h3>渠道分工</h3>${channelRows}</section>
      <section class="pr-card"><h3>内容与增长群工单</h3>${orderRows}</section></div>`;
  }
  return `<div class="pr-page">
    ${pageHead("营销策划", `${g ? `<button class="pr-btn ghost" data-prism-open-group="${esc(g.id)}" type="button">打开内容与增长群</button>` : tpl && perms.canWrite ? `<button class="pr-btn ghost" data-prism-tpl-create="${esc(tpl.id)}" type="button">一键建内容与增长群</button>` : ""}
      ${perms.canWrite ? `<button class="pr-btn primary" data-desktop-tab="prism-creative" type="button">创作空间</button>` : ""}`)}
    ${renderDecisions(state,"prism-marketing")}
    ${subTabs([["plan", "方案概览"], ["audience", "受众洞察"], ["channels", "渠道计划"], ["assets", "内容资产"], ["review", "效果复盘"]], tab, "prism-marketing-tab")}
    ${body}
  </div>`;
}

// ---------------- P11/P10 创作空间（剪辑走 MCP/CLI，无内置剪辑页） ----------------
function renderCreative(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  if (perms.teamMode && !perms.session) return emptyBox("请先登录团队账号。");
  const view = prismPage.creativeView;
  if (view === "share") {
    if (!perms.canWrite) {
      return `<div class="pr-page">${pageHead("分享到群聊", `<button class="pr-btn ghost" data-prism-creative-view="entry" type="button">返回创作空间</button>`)}
        ${emptyBox("只读账号仅可浏览，不能分享到群聊。")}</div>`;
    }
    const groups = sortedGroups(state).filter(g=>perms.canAdmin||perms.session?.projectIds.includes(g.id));
    if (!groups.some(g => g.id === shareGroup)) {
      if (shareGroup) delete uploads.share;
      shareGroup = groups[0]?.id ?? "";
    }
    return `<div class="pr-page">${pageHead("分享到群聊", `<button class="pr-btn ghost" data-prism-creative-view="entry" type="button">取消</button>`)}
      <section class="pr-card pr-share-card"><h3>接收群聊</h3>
        <label class="pr-select full">${channelIcon()}
          <select id="pr-share-group">${groups.length ? groups.map((g) => `<option value="${esc(g.id)}" ${g.id === shareGroup ? "selected" : ""}>${esc(g.name)} · ${g.members.length} 位成员</option>`).join("") : `<option value="">暂无群聊，先一键建群</option>`}</select></label>
        <h3>分享内容</h3>
        <textarea id="pr-share-input" rows="4" placeholder="写一句分享说明，发送到所选群聊…">${esc(shareText)}</textarea>
        ${uploadControls("share","添加文件",shareBusy)}
        <p class="pr-muted">只发送这条内容；私稿和后续修改均不共享。</p>
        <div class="pr-head-actions"><button class="pr-btn ghost" data-prism-creative-view="entry" type="button">取消</button>
        <button class="pr-btn primary" id="pr-share-send" type="button" ${groups.length && !shareBusy ? "" : "disabled"}>确认分享</button></div>
      </section></div>`;
  }
  if (view === "note") {
    const notes = perms.canAdmin ? state.notes ?? [] : [];
    const note = notes.find((n) => n.id === prismPage.selectedNoteId) ?? notes[0];
    return `<div class="pr-page">
      ${pageHead("图文笔记", `<button class="pr-btn ghost" data-prism-creative-view="entry" type="button">返回创作空间</button>
        ${perms.canWrite ? `<button class="pr-btn primary" data-prism-creative-view="share" type="button">另写群聊消息</button>` : ""}`)}
      <div class="pr-two-cols pr-editor-cols">
        <section class="pr-card">
          ${note ? `<h2>${esc(note.title || "未命名笔记")}</h2><p class="pr-body-text">${esc(note.content)}</p>
            <p class="pr-muted">私稿已保存在笔记本 · ${fmtDate(note.updatedAtMs)} 更新</p>
            <button class="pr-btn ghost" data-desktop-tab="notes" type="button">在笔记本中编辑</button>`
            : emptyBox("暂无图文笔记。", perms.canWrite ? `<button class="pr-btn primary" data-desktop-tab="notes" type="button">新建笔记</button>` : "")}
        </section>
        <aside class="pr-phone-preview"><h3>手机预览</h3>
          <div class="pr-phone"><div class="pr-phone-cover"></div>
          <b>${esc(note?.title || "笔记标题")}</b><p>${esc((note?.content ?? "正文预览").slice(0, 80))}</p>
          <small>说点什么…</small></div></aside>
      </div>
    </div>`;
  }
  if (view==="versions") return `<div class="pr-page">${pageHead("内容版本",'<button class="pr-btn ghost" data-prism-creative-view="entry" type="button">返回创作空间</button>')}${renderBusiness(state,"assets")}</div>`;
  const entries: Array<[string, string, string, string]> = [
    [`data-prism-creative-view="versions"`, "脚本、分镜与素材", "保存版本、对照上版、核对文件摘要", I.folder],
    [`data-prism-creative-view="note"`, "图文笔记", "查看笔记正文与手机文字预览", I.compose],
    [`data-desktop-tab="prism-marketing" data-biz-target="plan"`, "营销策划", "在方案概览锁定版本，安排发布与复盘", I.mega],
  ];
  if (perms.canAdmin) entries.push([`data-prism-brain="tools"`, "工具设置", "核对剪辑和生图工具连接", I.sliders]);
  const notes = perms.canAdmin ? state.notes ?? [] : [];
  const shownEntries = entries; // 工具入口全员可见，条目按岗位过滤、编辑限管理员
  return `<div class="pr-page">
    ${pageHead("创作空间", `<span class="pr-muted">内容版本仅保存在本机</span>`)}
    ${renderDecisions(state,"prism-creative")}
    <div class="pr-creative-grid">${shownEntries.map(([v, t, d, symbol]) => `
      <button class="pr-creative-entry" ${v} type="button">
        <span class="pr-entry-icon" aria-hidden="true">${symbol}</span><span><b>${t}</b><small>${d}</small></span>${I.chev}</button>`).join("")}</div>
    <div class="pr-section-head"><h2>最近编辑</h2><span class="pr-spacer"></span>
      <button class="pr-link" data-desktop-tab="notes" type="button">全部笔记 ${I.chev}</button></div>
    ${notes.length ? `<div class="pr-project-grid">${notes.slice(0, 3).map((n) => `
      <button class="pr-project-card" data-prism-open-note="${esc(n.id)}" type="button">
        <span class="pr-project-cover"></span><span class="pr-project-body"><b>${esc(n.title || "未命名笔记")}</b>
        <span class="pr-project-meta"><small>图文笔记</small><small>${relTime(n.updatedAtMs)}</small></span></span></button>`).join("")}</div>`
      : emptyBox("暂无最近编辑。", perms.canWrite ? `<button class="pr-btn primary" data-desktop-tab="notes" type="button">新建笔记</button>` : "")}
  </div>`;
}

// ---------------- P14 发起对话（AI 成员自定义编辑 + 群编辑） ----------------
function renderMemberEditForm(state: ManagerSnapshot): string {
  const editingId = prismPage.editingMemberId;
  if (!editingId) return "";
  const members = effectivePrismMembers(state);
  const editing = editingId === "new" ? undefined : members.find((m) => m.id === editingId);
  return `<section class="pr-card pr-team-form" data-pr-member-form="1">
    <h3>${editing ? `编辑成员 · ${esc(editing.name)}` : "新增 AI 成员"}</h3>
    ${prismPage.memberNotice ? `<p class="pr-form-notice" role="alert">${esc(prismPage.memberNotice)}</p>` : ""}
    <div class="pr-form-grid">
      <label class="pr-field"><span>名称</span>
        <input class="pr-input" data-member-name="1" maxlength="16" placeholder="如 林岚" value="${esc(editing?.name ?? "")}" /></label>
      <label class="pr-field"><span>岗位文案（title）</span>
        <input class="pr-input" data-member-title="1" maxlength="20" placeholder="如 部门总监" value="${esc(editing?.title ?? "")}" /></label>
      <label class="pr-field"><span>岗位（权限/方法归属）</span>
        <select class="pr-input" data-member-position="1">
          ${effectiveTeamPositions(state).map((pos) => `<option value="${esc(pos.id)}" ${editing?.positionId === pos.id ? "selected" : ""}>${esc(pos.name)}</option>`).join("")}
        </select></label>
      <label class="pr-field"><span>头像字</span>
        <input class="pr-input" data-member-avatar="1" maxlength="2" placeholder="首字" value="${esc(editing?.avatarChar ?? "")}" /></label>
      <label class="pr-field"><span>绑定账号（开团优先用，额度不足自动换同类型）</span>
        <select class="pr-input" data-member-account="1">
          <option value="">自动选择（单聊按账号，开团按余量）</option>
          ${accountOptionsGrouped(state, editing?.account ?? null)}
        </select></label>
      <label class="pr-check-row"><input type="checkbox" data-member-method="1" ${editing?.methodEnabled === false ? "" : "checked"} />
        <span>岗位方法注入（发送时按岗位自动注入方法）</span></label>
    </div>
    <div class="pr-head-actions">
      ${editing ? `<button class="pr-btn ghost" data-pr-member-delete="${esc(editing.id)}" type="button">删除成员</button>` : ""}
      <span class="pr-spacer"></span>
      <button class="pr-btn ghost" data-pr-member-cancel="1" type="button">取消</button>
      <button class="pr-btn primary" data-pr-member-save="1" type="button">${editing ? "保存成员" : "新增成员"}</button>
    </div>
  </section>`;
}

const templateSummary = new Map([
  ["prism-tpl-director-office", "方向判断、独立复核与资源联动"],
  ["prism-tpl-content-growth", "选题、文案、渠道与受众反馈"],
  ["prism-tpl-film", "分镜、摄影、剪辑与声音"],
  ["prism-tpl-product-demo", "产品体验、交互与动效演示"],
]);

function renderNewChat(state: ManagerSnapshot): string {
  const perms = teamPerms(state);
  const query = prismPage.newChatQuery.trim().toLowerCase();
  const matchQ = (text: string) => !query || text.toLowerCase().includes(query);
  const routes = directMemberRoutes(state);
  const allTemplates = effectiveTeamTemplates(state);
  const templateGroups = new Map(allTemplates.map((t) => [t.id, groupForTemplate(state, t)]));
  const linked = new Set([...templateGroups.values()].map((g) => g?.id));
  const templates = allTemplates.filter((t) => perms.canWrite || templateGroups.get(t.id)).filter((t) => matchQ(`${t.name} ${templateGroups.get(t.id)?.name ?? ""} ${t.roles.map((r) => `${r.name} ${r.title}`).join(" ")}`));
  const members = effectivePrismMembers(state).filter((m) => matchQ(`${m.name} ${m.title} ${teamPositionName(state, m.positionId)}`));
  const groups = sortedGroups(state).filter((g) => !linked.has(g.id) && matchQ(g.name));
  return `<div class="pr-page pr-roster">
    ${pageHead("发起对话", `<div class="pr-search-inline">${I.search}<input id="pr-newchat-search" type="text" placeholder="搜索成员、岗位或群聊" value="${esc(prismPage.newChatQuery)}" /></div>`)}
    <div class="pr-section-head"><h2>选择成员</h2><span class="pr-count-badge">${members.length}</span>
      <span class="pr-spacer"></span>
      ${perms.canWrite ? `<button class="pr-btn ghost" data-pr-member-add="1" type="button">＋ 新增成员</button>` : ""}</div>
    ${perms.canWrite ? renderMemberEditForm(state) : ""}
    ${renderTeamV2Panel(state, effectivePrismMembers(state), perms.canWrite)}
    ${query && !members.length && !templates.length && !groups.length ? emptyBox(`没有找到与「${prismPage.newChatQuery.trim()}」相关的成员、岗位或群聊。`) : ""}
    <div class="pr-member-grid">${members.map((m) => {
      const director = perms.canAdmin && m.id === leadMember(state).id;
      const brain = directorAccount(state);
      const route = director ? (brain ? {account:brain,shared:false} : undefined) : routes.get(m.id);
      const label = director ? (brain ? "本机总控" : "配置内置大脑") : route
        ? `${route.shared ? "共用" : m.account ? "绑定" : "自动"} · ${agentAccountTag(state, route.account)}`
        : perms.canAdmin ? "选择账号" : "请联系管理员";
      const account = route && state.accounts.find((a) => accountKeyId(a) === accountKeyId(route.account));
      const extra = account && prismQuota(account).extra;
      return `
      <div class="pr-card pr-member-card pr-hover-row">
        <button class="pr-member-open" data-prism-open-member="${esc(m.id)}"
          data-route="${route ? esc(accountKeyId(route.account)) : ""}" type="button"
          title="${esc(label)}${route?.shared ? " · 打开同一账号的会话记录" : ""}" ${perms.canDispatch ? "" : "disabled"}>
          ${memberPortrait(m, "lg")}<b>${esc(m.name)}</b><small>${esc(m.title)}</small>
          <small class="pr-route">${esc(label)}${extra ? " · 额外" : ""}${m.methodEnabled ? "" : " · 方法关"}</small>
        </button>
        ${perms.canWrite ? `<span class="pr-row-ops pr-member-ops">
          <button class="pr-hover-btn" data-pr-member-edit="${esc(m.id)}" title="编辑成员" type="button">✎</button>
          <button class="pr-hover-btn danger" data-pr-member-delete="${esc(m.id)}" title="删除成员" type="button">×</button>
        </span>` : ""}
      </div>`;
    }).join("")}</div>
    ${templates.length ? `<h2 class="pr-h2">进入群聊 <span class="pr-count-badge">${templates.length}</span></h2>
    <div class="pr-two-cols">${templates.map((tpl) => {
      const g = templateGroups.get(tpl.id);
      // Rust 的默认模板用 prism-team-，旧前端使用 prism-tpl-。只兼容展示，不改群标记。
      const desc = templateSummary.get(tpl.id.replace(/^prism-team-/, "prism-tpl-"))
        ?? tpl.roles.map((r) => r.title).join("、");
      const portraits = templatePortraits(tpl.roles);
      if (g) return `<div class="pr-group-entry-wrap pr-hover-row">
          <button class="pr-group-entry" data-prism-open-group="${esc(g.id)}" type="button">${channelIcon(tpl.id, true)}
            <span><b>${esc(g.name)} · ${g.members.length} 人</b><small>${esc(desc)}</small></span>${memberAvatars(state, g)}${I.chev}</button>
          ${perms.canWrite ? hoverMenu(`group:${g.id}`, groupMenuItems(g), "群操作") : ""}
          ${perms.canWrite ? renderGroupEditPanel(state, g) : ""}
        </div>`;
      if (!perms.canWrite) return "";
      return `<button class="pr-group-entry" data-prism-tpl-create="${esc(tpl.id)}" title="一键建群 · ${esc(tpl.name)}" type="button">${channelIcon(tpl.id, true)}
            <span><b>${esc(tpl.name)} · ${tpl.roles.length} 个岗位</b><small>${esc(desc)}</small></span>${portraits}${I.chev}</button>`;
    }).join("")}</div>` : ""}
    ${groups.length ? `<h2 class="pr-h2">其他群聊 <span class="pr-count-badge">${groups.length}</span></h2>
    <div class="pr-two-cols">${groups.map((g) => `
      <div class="pr-group-entry-wrap pr-hover-row">
        <button class="pr-group-entry" data-prism-open-group="${esc(g.id)}" type="button">${channelIcon("", true)}
          <span><b>${esc(g.name)}</b><small>${g.members.length} 位成员 · ${relTime(groupLastMs(g))}${groupAutoTeamPaused(g) ? " · 智能体已暂停" : ""}</small></span>
          ${memberAvatars(state, g)}${I.chev}</button>
        ${perms.canWrite ? hoverMenu(`group:${g.id}`, groupMenuItems(g), "群操作") : ""}
        ${perms.canWrite ? renderGroupEditPanel(state, g) : ""}
      </div>`).join("")}</div>` : ""}
  </div>`;
}

export function renderPrismPage(state: ManagerSnapshot, tab: string): string {
  syncHomeDraftScope(state);
  if (tab !== "prism-tasks" && prismPage.labOpen) {
    prismPage.labOpen = false;
    resetDecisions();
  }
  if (tab === "prism-tasks" && teamPerms(state).canAdmin && prismPage.labOpen) {
    const lab = businessView(state,true);
    return `<div class="pr-page">${pageHead("验收档案", '<button class="pr-btn ghost" data-pr-lab-view>返回业务任务</button>')}
      ${lab.groupChats.map(g=>`<button class="pr-btn ghost" data-prism-open-group="${esc(g.id)}">${esc(g.name)}</button>`).join(" ")}
      ${renderDecisions(lab,"prism-home",undefined,true)}
    </div>`;
  }
  state = businessView(state);
  if (tab!=="prism-tasks") state=workingView(state);
  switch (tab) {
    case "prism-office": return teamPerms(state).canAdmin ? officePage(state,prismOwnerKey(state)) : renderHome(state);
    case "prism-connect": return teamPerms(state).canAdmin ? connectionsPage(state) : renderHome(state);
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
    "prism-office": "智库办公室", "prism-connect": "连接中心", "prism-home": "工作台", "prism-projects": "项目空间", "prism-tasks": "任务中心",
    "prism-calendar": "运营日历", "prism-knowledge": "知识库", "prism-ops": "运营中心",
    "prism-marketing": "营销策划", "prism-creative": "创作空间", "prism-newchat": "发起对话",
    chats: "团队对话", contacts: "成员与账号", pools: "代理池", notes: "笔记本",
  };
  return map[tab] ?? "折光 PRISM";
}

// ---------------- 事件 ----------------
const SIDEBAR_W_KEY = "prism-sidebar-width";

// 团队命令调用：后端契约以 snapshot 为主返回；若返回 session/列表/空，做防御合并，不崩不丢状态。
function isSnapshotLike(v: unknown): v is ManagerSnapshot {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return Boolean(o.settings && typeof o.settings === "object" && Array.isArray(o.groupChats));
}
async function teamInvoke(
  ctx: PrismUiCtx,
  cmd: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const result = await ctx.invoke<unknown>(cmd, args);
  if (isSnapshotLike(result)) {
    ctx.setState(result);
    return result;
  }
  const cur = ctx.getState();
  if (cur) {
    if (cmd === "team_login" && result && typeof result === "object" && "username" in result) {
      ctx.setState({ ...cur, teamSession: result as TeamSession });
    } else if (cmd === "team_logout") {
      ctx.setState({ ...cur, teamSession: null });
    } else if (Array.isArray(result) && (cmd === "team_save_user" || cmd === "team_delete_user")) {
      ctx.setState({ ...cur, teamUsers: result as TeamUser[] });
    } else if (cmd === "team_set_team_mode") {
      ctx.setState({
        ...cur,
        settings: {
          ...cur.settings,
          teamModeEnabled: args.enabled === true,
          teamServerUrl: typeof args.serverUrl === "string" ? args.serverUrl : cur.settings.teamServerUrl,
        },
      });
    }
  }
  return result;
}
function downloadTextFile(filename: string, text: string): void {
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}


// ---------------- 通知中心（工单完成/待审/额度不足/新消息/到期提醒） ----------------
export interface PrismNotification {
  id: string;
  kind: "decision" | "order-done" | "order-approval" | "quota" | "message" | "todo-due" | "calendar" | "approval";
  title: string;
  body: string;
  groupId?: string;
  tsMs: number;
}
function snoozed(state: ManagerSnapshot, now:number):Map<string, number> {
  try {
    const saved = JSON.parse(localStorage.getItem(notifySeenKey(state)+":later") || "[]");
    return new Map<string,number>(saved.filter(([id,until]:[string,number])=>typeof id==="string" && Number.isFinite(until) && until>now));
  } catch {return new Map()}
}
export function prismNotifications(state: ManagerSnapshot): PrismNotification[] {
  state = workingView(businessView(state));
  const out: PrismNotification[] = [];
  const now = Date.now();
  if (teamPerms(state).canAdmin) {
    for (const r of state.decisions ?? []) {
      if (r.cycle && ["needs_evidence","blocked","reviewed"].includes(r.cycle.phase)) {
        out.push({id:`cycle:${r.id}:${r.cycle.updatedMs}`,kind:"decision",title:r.cycle.phase==="reviewed"?"已收到复盘":"执行跟踪待处理",body:r.brief.title,tsMs:r.cycle.updatedMs});
      }
      if (waiting(r)) out.push({ id:`decision:${r.id}:${r.history.length}`, kind:"decision", title:"方案待拍板",
        body:r.brief.title, tsMs:r.history.at(-1)?.atMs ?? r.createdAtMs });
    }
  }
  for (const item of visibleApprovalInboxItems(approvalInboxItems(state, now), now)) {
    out.push({
      id: `approval-inbox:${item.dedupeKey}:${item.status}`,
      kind: "approval",
      title: approvalInboxStatusLabel(item.status),
      body: item.body ? `${item.title}：${item.body}` : item.title,
      groupId: item.groupId ?? undefined,
      tsMs: item.updatedAtMs,
    });
  }
  for (const o of state.workOrders ?? []) {
    if (o.workflowMode==="decision" || !managedOrder(o)) continue;
    if (o.status === "done") {
      out.push({ id: `done:${o.id}:${o.updatedAtMs}`, kind: "order-done", title: "工单完成", body: o.title || o.content.slice(0, 40), groupId: o.groupId ?? undefined, tsMs: o.updatedAtMs });
    } else if (o.status === "in_progress") {
      out.push({ id: `approval:${o.id}`, kind: "order-approval", title: "待审结", body: o.title || o.content.slice(0, 40), groupId: o.groupId ?? undefined, tsMs: o.updatedAtMs });
    }
  }
  for (const a of state.accounts) {
    if (prismQuota(a).low) {
      out.push({ id: `quota:${a.providerId}:${a.uuid}`, kind: "quota", title: "额度不足", body: `${a.alias} ${prismQuota(a).label}`, tsMs: now });
    }
  }
  for (const g of state.groupChats) {
    const last = [...g.messages].reverse().find((m) => m.role === "assistant");
    if (last) {
      out.push({ id: `msg:${g.id}:${last.id}`, kind: "message", title: `${last.senderName || "成员"} 新消息`, body: `${g.name}：${last.content.slice(0, 40)}`, groupId: g.id, tsMs: last.createdAtMs });
    }
  }
  for (const t of effectiveHomeTodos(state)) {
    if (!t.done && t.dueAtMs && t.dueAtMs <= now + 3600_000) {
      out.push({ id: `todo:${t.id}:${t.dueAtMs}`, kind: "todo-due", title: t.dueAtMs <= now ? "待办已到期" : "待办即将到期", body: t.title, tsMs: t.dueAtMs });
    }
  }
  for (const ev of state.calendarEvents ?? []) {
    const remindAt = ev.startAtMs - (ev.remindBeforeMins || 0) * 60_000;
    if (remindAt <= now && ev.startAtMs >= now - 3600_000) {
      out.push({ id: `cal:${ev.id}:${ev.startAtMs}`, kind: "calendar", title: "日程提醒", body: `${ev.title} · ${fmtTime(ev.startAtMs)}`, tsMs: ev.startAtMs });
    }
  }
  const muted = snoozed(state,now);
  return out.filter(n=>!muted.has(n.id)).sort((a,b) => Number(b.kind==="decision") - Number(a.kind==="decision") || b.tsMs-a.tsMs).slice(0,30);
}
export function prismNotificationCount(state: ManagerSnapshot): number {
  if (!notifyPrefs().inApp) return 0;
  try {
    const seen = new Set(JSON.parse(localStorage.getItem(notifySeenKey(state)) ?? "[]") as string[]);
    return prismNotifications(state).filter((n) => !seen.has(n.id)).length;
  } catch {
    return prismNotifications(state).length;
  }
}
function notifyPrefs(): { inApp: boolean; system: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem("prism-notify-prefs") ?? "{}") as Record<string, unknown>;
    return { inApp: raw.inApp !== false, system: raw.system === true };
  } catch {
    return { inApp: true, system: false };
  }
}
let systemNotifyPrimed = false;
function maybeSystemNotify(ctx: PrismUiCtx, state: ManagerSnapshot): void {
  const prefs = notifyPrefs();
  const items = prismNotifications(state);
  let seen: string[] = [];
  try { seen = JSON.parse(localStorage.getItem(notifySystemSeenKey(state)) ?? "[]") as string[]; } catch { seen = []; }
  const seenSet = new Set(seen);
  const fresh = items.filter((n) => !seenSet.has(n.id));
  // 首次运行只登记不发送，避免历史事件刷屏
  if (systemNotifyPrimed && prefs.system) {
    for (const n of fresh.slice(0, 3)) {
      void ctx.invoke("send_system_notification", { title: `折光 · ${n.title}`, body: n.kind==="decision" ? "请在工作台查看调优方案" : n.body }).catch(() => {});
    }
  }
  systemNotifyPrimed = true;
  try {
    localStorage.setItem(notifySystemSeenKey(state), JSON.stringify(items.map((n) => n.id).slice(0, 100)));
  } catch { /* ignore */ }
}

// ---------------- 总监标记扫描（[auto-team:]/[recruit:]/[dismiss-team]） ----------------
// 安全约束：标记单独一行（解析器强制）；仅总监（lead）绑定账号发送的消息触发；
// 历史/导入消息不触发（首次见到群只登记水位基线，且只认本会话启动后产生的新消息）；
// dismiss 只提示真实成员确认、绝不自动删群；done 落盘失败重试 + 本地已处理集防重复招募。
const localTeamRequests = new LocalTeamRequests();

// Register only the receipt of an actual submission from this group composer.
// Imported history, workflow announcements and assistant messages never register.
function canManageTeamHere(state: ManagerSnapshot, id: string) {
  const gate = teamGate(state);
  return gate.canDispatch && (gate.canAdmin || state.teamSession?.projectIds?.includes(id));
}
export function recordLocalTeamRequest(before: ManagerSnapshot, after: ManagerSnapshot, id: string, text: string) {
  if (prismOwnerKey(before) !== prismOwnerKey(after) || !canManageTeamHere(before, id) || !canManageTeamHere(after, id)) return;
  syncMarkerOwner(after);
  const prev = before.groupChats.find(g => g.id === id);
  const next = after.groupChats.find(g => g.id === id);
  if (prev && next && !groupAutoTeamPaused(next)) localTeamRequests.remember(markerOwner, prev, next, text);
}
const markerInFlight = new Set<string>();
const markerBaseline = new Map<string, Set<string>>(); // groupId -> 已见消息 id 水位
const markerSessionStartMs = Date.now();
const markerAttempts = new Map<string, number>();
const markerPendingDone = new Map<string, { groupId: string; msgId: string }>();
// 已处理集与招募频次按团队用户隔离并落盘（R2-F03/F06）：重启不重置、换人不串号。
let markerOwner = "";
let markerProcessed = new Set<string>();
interface MarkerRateStore { global: number[]; groups: Record<string, number[]>; dismiss: Record<string, number[]> }
let markerRates: MarkerRateStore = { global: [], groups: {}, dismiss: {} };
function syncMarkerOwner(state: ManagerSnapshot): void {
  const owner = prismOwnerKey(state);
  if (markerOwner === owner) return;
  markerOwner = owner;
  markerBaseline.clear();
  markerPendingDone.clear();
  markerAttempts.clear();
  localTeamRequests.clear();
  markerProcessed = new Set();
  markerRates = { global: [], groups: {}, dismiss: {} };
  try {
    localStorage.removeItem("prism-auto-team-processed"); // 旧全局键无法归属，清除防串号
    const rawP = JSON.parse(localStorage.getItem(`prism-auto-team-processed:${owner}`) ?? "[]") as unknown;
    if (Array.isArray(rawP)) markerProcessed = new Set(rawP.filter((x): x is string => typeof x === "string"));
    const rawR = JSON.parse(localStorage.getItem(`prism-auto-team-rates:${owner}`) ?? "null") as Partial<MarkerRateStore> | null;
    if (rawR && typeof rawR === "object") {
      const nums = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : []);
      const rec = (v: unknown) => {
        const out: Record<string, number[]> = {};
        if (v && typeof v === "object") for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = nums(val);
        return out;
      };
      markerRates = { global: nums(rawR.global), groups: rec(rawR.groups), dismiss: rec(rawR.dismiss) };
    }
  } catch { /* ignore */ }
}
function persistMarkerProcessed(): void {
  try {
    localStorage.setItem(`prism-auto-team-processed:${markerOwner}`, JSON.stringify([...markerProcessed].slice(-500)));
  } catch { /* ignore */ }
}
function persistMarkerRates(): void {
  try {
    localStorage.setItem(`prism-auto-team-rates:${markerOwner}`, JSON.stringify(markerRates));
  } catch { /* ignore */ }
}
/** 频次检查并计数（落盘）：招募同群 4 次/小时 + 全局 8 次/小时；失败也计数（调用前先记）。 */
function consumeMarkerRate(kind: "recruit" | "dismiss", groupId: string): boolean {
  const now = Date.now();
  const fresh = (arr: number[]) => arr.filter((t) => now - t < 3600_000);
  markerRates.global = fresh(markerRates.global);
  markerRates.groups[groupId] = fresh(markerRates.groups[groupId] ?? []);
  markerRates.dismiss[groupId] = fresh(markerRates.dismiss[groupId] ?? []);
  if (kind === "dismiss") {
    if (markerRates.dismiss[groupId].length >= 4) { persistMarkerRates(); return false; }
    markerRates.dismiss[groupId].push(now);
  } else {
    if (markerRates.groups[groupId].length >= 4 || markerRates.global.length >= 8) {
      persistMarkerRates();
      return false;
    }
    markerRates.groups[groupId].push(now);
    markerRates.global.push(now);
  }
  persistMarkerRates();
  return true;
}
/**
 * 发送者是否为本群总监（lead）绑定账号（R2-F01/F02 fail-closed）：
 * 无 lead 绑定不触发（无成员库兜底）；lead 绑定须唯一、非临时、且账号仍在群内。
 */
function isLeadSender(state: ManagerSnapshot, group: GroupChatRecord, sender: AccountKey | null): boolean {
  void state;
  if (!sender) return false;
  if (!group.members.some((m) => accountKeyId(m) === accountKeyId(sender))) return false;
  const leadBindings = (group.memberRoles ?? []).filter((r) => {
    const label = parsePrismRoleLabel(r.role);
    return label?.roleId === "lead" && !label.temporary;
  });
  if (leadBindings.length !== 1) return false;
  return accountKeyId(leadBindings[0].member) === accountKeyId(sender);
}
async function writeMarkerDone(ctx: PrismUiCtx, groupId: string, msgId: string): Promise<boolean> {
  const doneMark = autoTeamDoneMark(msgId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const group = ctx.getState()?.groupChats.find((g) => g.id === groupId);
    if (!group) return false;
    if (hasAutoTeamDoneMark(group, msgId)) return true;
    try {
      await snapshotInvoke(ctx, "update_group_knowledge", {
        groupId,
        sharedContext: `${withAutoTeamProtocol(group.sharedContext ?? "")}\n${doneMark}`.trim(),
        sharedSkills: group.sharedSkills ?? [],
        memberRoles: group.memberRoles ?? [],
      });
      return true;
    } catch {
      if (attempt < 2) await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    }
  }
  return false;
}
let markerScanRunning = false;
let markerScanPending = false;
/** 扫描单飞串行化（R2-F03）：渲染并发触发只排队重扫一轮，招募不并发竞态。 */
async function scanAgentMarkers(ctx: PrismUiCtx): Promise<void> {
  if (markerScanRunning) {
    markerScanPending = true;
    return;
  }
  markerScanRunning = true;
  try {
    do {
      markerScanPending = false;
      await scanAgentMarkersOnce(ctx);
    } while (markerScanPending);
  } finally {
    markerScanRunning = false;
  }
}
/** R3-02: 只有终态消息才推进水位/执行标记。流式中的 assistant 消息内容未完整，
 * 提前 settle 会把完成后补上的开团标记静默吞掉；标记在流式中途先出现也可能被
 * 后续内容改口。queued/sending/streaming/waiting_approval/needs_auth 均未终态，
 * 下一轮扫描重看同一 id。 */
function markerMsgSettled(status: string): boolean {
  return status === "done" || status === "error";
}
async function scanAgentMarkersOnce(ctx: PrismUiCtx): Promise<void> {
  const state = ctx.getState();
  if (!state) return;
  syncMarkerOwner(state);
  // 水位基线：首次见到群（含导入/同步新出现的群）只登记现有终态消息 id，本轮不执行
  // 任何标记；正在流式的消息不登记，完成后按新消息正常扫描（R3-02）。
  const primedNow = new Set<string>();
  for (const group of state.groupChats) {
    if (!markerBaseline.has(group.id)) {
      markerBaseline.set(group.id, new Set(group.messages.filter((m) => markerMsgSettled(m.status)).map((m) => m.id)));
      primedNow.add(group.id);
    }
  }
  if (!teamGate(state).canDispatch) {
    localTeamRequests.clear();
    // 只读/未登录期间的终态消息登记水位，恢复写权限后不回放执行；
    // 未终态不登记，避免流式完成后的标记被水位吞掉（R3-02）。
    for (const group of state.groupChats) {
      const baseline = markerBaseline.get(group.id)!;
      for (const m of group.messages) if (markerMsgSettled(m.status)) baseline.add(m.id);
    }
    return;
  }
  // done 落盘失败的重试（本地已处理集保证不重复招募）
  for (const [key, pending] of [...markerPendingDone]) {
    if (await writeMarkerDone(ctx, pending.groupId, pending.msgId)) markerPendingDone.delete(key);
  }
  for (const group of state.groupChats) {
    const baseline = markerBaseline.get(group.id)!;
    if (primedNow.has(group.id)) continue;
    if (groupAutoTeamPaused(group)) {
      localTeamRequests.clear(group.id);
      // 暂停期间完成的标记登记水位，恢复后不回放执行；仍在流式的不登记（R3-02）
      for (const m of group.messages) if (markerMsgSettled(m.status)) baseline.add(m.id);
      continue;
    }
    const fresh = group.messages.filter((m) => !baseline.has(m.id));
    for (const msg of fresh) {
      const flightKey = `${group.id}:${msg.id}`;
      const settle = () => { baseline.add(msg.id); markerAttempts.delete(flightKey); };
      // R3-02: 未终态不 settle、不解析、不执行，下一轮重扫同一 id
      if (!markerMsgSettled(msg.status)) continue;
      // 只认本会话启动后产生的新消息，导入/同步进来的历史消息不触发
      if (msg.role !== "assistant" || msg.createdAtMs < markerSessionStartMs - 60_000) { settle(); continue; }
      if (markerProcessed.has(flightKey) || hasAutoTeamDoneMark(group, msg.id)) { settle(); continue; }
      if (["决策执行","效果复盘"].includes(msg.stageLabel ?? "")) { settle(); continue; }
      const auto = parseAutoTeamMarker(msg.content);
      const recruit = auto ? null : parseRecruitMarker(msg.content);
      const dismiss = !auto && !recruit && hasDismissTeamMarker(msg.content);
      if (!auto && !recruit && !dismiss) { settle(); continue; }
      const action = auto ? "auto" : recruit ? "recruit" : "dismiss";
      if (!isLeadSender(state, group, msg.sender) ||
          !localTeamRequests.permits(prismOwnerKey(state), group, msg, action)) { settle(); continue; }
      if (markerInFlight.has(flightKey)) continue;
      markerInFlight.add(flightKey);
      try {
        // 防串号：执行前复核标记消息仍在该群、群未暂停、发送者仍为总监
        const curState = ctx.getState();
        const cur = curState?.groupChats.find((g) => g.id === group.id);
        const curMsg = cur?.messages.find((m) => m.id === msg.id);
        if (!curState || !cur || !curMsg || groupAutoTeamPaused(cur) || !isLeadSender(curState, cur, curMsg.sender)) {
          settle();
          continue;
        }
        // R3-02: 复核时消息又回到非终态（重试/续流）则不执行、不 settle，下轮重扫
        if (!markerMsgSettled(curMsg.status)) continue;
        if (!canManageTeamHere(curState, cur.id) || curMsg.content !== msg.content ||
            !localTeamRequests.permits(prismOwnerKey(curState), cur, curMsg, action)) { settle(); continue; }
        if (dismiss) {
          localTeamRequests.clear(group.id);
          // 不自动删群：只提示真实成员确认，解散须手动操作；提示限频防刷屏挤出已处理集
          markerProcessed.add(flightKey);
          persistMarkerProcessed();
          if (consumeMarkerRate("dismiss", group.id)) {
            ctx.notice(`总监建议解散团队「${cur.name}」：系统不会自动删群，请真实成员确认后在群设置中手动解散。`);
          }
          if (!(await writeMarkerDone(ctx, group.id, msg.id))) {
            markerPendingDone.set(flightKey, { groupId: group.id, msgId: msg.id });
          }
          settle();
          continue;
        }
        // 招募频次上限（落盘）：同群 4 次/小时 + 全局 8 次/小时，执行前计数、失败也计数
        if (!consumeMarkerRate("recruit", group.id)) {
          ctx.notice(`「${cur.name}」自动招募已达每小时上限，本次标记未执行，可手动加人。`);
          markerProcessed.add(flightKey);
          persistMarkerProcessed();
          settle();
          continue;
        }
        const marker = (auto ?? recruit)!;
        // Never turn a model's free-form explanation into another user's order.
        const summary = cur.messages.find(m => m.id === curMsg.task?.userMsgId)!.content.slice(0, 120);
        const result = await recruitIntoGroup(ctx, group.id, marker.positionIds,
          auto ? "按本次请求开团" : "按本次请求临时招募",
          { temporary: Boolean(recruit), summary, markerDriven: true });
        localTeamRequests.completed(group.id, curMsg.task?.userMsgId);
        // 先落本地已处理集再写 done：done 失败重试期间绝不重复招募
        markerProcessed.add(flightKey);
        persistMarkerProcessed();
        if (!(await writeMarkerDone(ctx, group.id, msg.id))) {
          markerPendingDone.set(flightKey, { groupId: group.id, msgId: msg.id });
          ctx.notice("开团已执行，但已处理标记落盘失败，系统将自动重试（不会重复招募）。");
        }
        if (result.bound.length) {
          ctx.notice(`智能体${recruit ? "临时招募" : "开团"}：${result.bound.map((b) => b.member.name).join("、")} 已进「${group.name}」`);
        }
        settle();
        ctx.rerender();
      } catch (err) {
        const attempts = (markerAttempts.get(flightKey) ?? 0) + 1;
        markerAttempts.set(flightKey, attempts);
        if (attempts >= 3) {
          settle();
          ctx.notice(`智能体开团执行失败（已重试 ${attempts} 次，不再自动重试）：${String(err)}`);
        } else {
          ctx.notice(`智能体开团执行失败，将自动重试：${String(err)}`);
        }
      } finally {
        markerInFlight.delete(flightKey);
      }
    }
    // 清理已删除消息的水位，避免基线无限增长
    if (baseline.size > group.messages.length + 200) {
      const alive = new Set(group.messages.map((m) => m.id));
      for (const id of [...baseline]) if (!alive.has(id)) baseline.delete(id);
    }
  }
}

const floatingPanelSelector = ".pr-notify-panel, .pr-shortcuts-panel";

export function hasPrismFloatingPanel(): boolean {
  return document.querySelector(floatingPanelSelector) !== null;
}

function closeFloatingPanel(ctx: PrismUiCtx): void {
  const panel = document.querySelector(floatingPanelSelector);
  if (!panel) return;
  panel.remove();
  ctx.syncOverlay();
}

let globalListenersBound = false;
function bindGlobalPrismListeners(ctx: PrismUiCtx): void {
  if (globalListenersBound) return;
  globalListenersBound = true;
  window.addEventListener("pointerdown", (ev) => {
    if (ev.target instanceof Element && !ev.target.closest(
      floatingPanelSelector + ", #pr-notify-btn, [data-pr-shortcuts]"
    )) closeFloatingPanel(ctx);
  }, true);
  window.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || !hasPrismFloatingPanel()) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    closeFloatingPanel(ctx);
  }, true);
  window.addEventListener("offline", () => showUndoToast("网络已断开：本地操作保留，恢复后同步状态以顶栏同步指示为准。"));
  window.addEventListener("online", () => showUndoToast("网络已恢复。"));
  window.addEventListener("keydown", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    if (ev.key === "?" && !ev.metaKey && !ev.ctrlKey) {
      ev.preventDefault();
      showShortcutsPanel(ctx);
    }
  });
  // 窗口尺寸记录（Tauri 侧无窗口记忆时的前端记录，仅作参考不强制恢复）
  window.addEventListener("resize", () => {
    try {
      localStorage.setItem("prism-window-size", JSON.stringify({ w: window.innerWidth, h: window.innerHeight }));
    } catch { /* ignore */ }
  });
  void ctx;
}

function showShortcutsPanel(ctx: PrismUiCtx): void {
  document.querySelector(floatingPanelSelector)?.remove();
  const el = document.createElement("div");
  el.className = "pr-shortcuts-panel";
  el.setAttribute("role", "dialog");
  el.innerHTML = `
    <div class="pr-shortcuts-head"><b>快捷键帮助</b>
      <button class="pr-icon-btn" data-pr-shortcuts-close="1" type="button">×</button></div>
    ${[
      ["Ctrl/⌘ + K", "命令面板：搜成员/群聊/工单/项目/方法/工具，一搜直达"],
      ["Ctrl/⌘ + + / − / 0", "界面缩放放大 / 缩小 / 复位"],
      ["Ctrl/⌘ + 1–9", "切换当前类型第 N 个账号"],
      ["Ctrl/⌘ + ↑ / ↓ 或 [ ]", "上/下切换账号"],
      ["Enter", "群聊/单聊发送（输入框内）"],
      ["Esc", "关闭弹窗/面板"],
      ["?", "打开本帮助"],
    ].map(([k, d]) => `<div class="pr-shortcut-row"><kbd>${esc(k)}</kbd><span>${esc(d)}</span></div>`).join("")}
    <p class="pr-muted">仅列真实已实现快捷键；派活/开团在工作台大输入框，发送即开团。</p>`;
  document.body.appendChild(el);
  ctx.syncOverlay();
  el.querySelector("[data-pr-shortcuts-close]")?.addEventListener("click", () => closeFloatingPanel(ctx));
}

function showNotificationPanel(ctx: PrismUiCtx): void {
  if (document.querySelector(".pr-notify-panel")) return closeFloatingPanel(ctx);
  const state = ctx.getState();
  if (!state) return;
  document.querySelector(floatingPanelSelector)?.remove();
  const prefs = notifyPrefs();
  const items = prismNotifications(state);
  const el = document.createElement("div");
  el.className = "pr-notify-panel";
  el.setAttribute("role", "dialog");
  el.innerHTML = `
    <div class="pr-shortcuts-head"><b>通知中心</b>
      <button class="pr-icon-btn" data-pr-notify-close="1" type="button">×</button></div>
    <label class="pr-check-row"><input type="checkbox" data-pr-notify-inapp="1" ${prefs.inApp ? "checked" : ""} /><span>应用内通知（角标）</span></label>
    <label class="pr-check-row"><input type="checkbox" data-pr-notify-system="1" ${prefs.system ? "checked" : ""} /><span>系统通知（新事件推送，去重）</span></label>
    ${items.length ? items.map((n) => `
      <div class="p2-reminder"><button class="pr-notify-item" data-pr-notify-go="${esc(n.groupId ?? "")}" data-pr-notify-kind="${esc(n.kind)}" type="button">
        <span class="pr-tag">${esc(n.title)}</span><span class="pr-notify-body">${esc(n.body)}</span>
        <small>${relTime(n.tsMs)}</small></button>
      <button type="button" class="pr-link" data-p2-later="${esc(n.id)}">一小时后提醒</button></div>`).join("")
      : `<p class="pr-muted">暂无通知。</p>`}`;
  document.body.appendChild(el);
  ctx.syncOverlay();
  try {
    localStorage.setItem(notifySeenKey(state), JSON.stringify(items.map((n) => n.id)));
  } catch { /* ignore */ }
  el.querySelectorAll<HTMLButtonElement>("[data-p2-later]").forEach(b=>b.onclick=()=>{
    const active=ctx.getState();
    if(!active || prismOwnerKey(active)!==prismOwnerKey(state))return closeFloatingPanel(ctx);
    const id=b.dataset.p2Later!, now=Date.now(), muted=snoozed(state,now);
    muted.set(id,now+3600000);
    try {
      localStorage.setItem(notifySeenKey(state),JSON.stringify(items.map(n=>n.id).filter(i=>!muted.has(i))));
      localStorage.setItem(notifySeenKey(state)+":later",JSON.stringify([...muted]));
    } catch { b.textContent="暂存失败"; return }
    b.closest(".p2-reminder")?.remove();
    if(!el.querySelector(".p2-reminder"))closeFloatingPanel(ctx);
  });
  el.querySelector("[data-pr-notify-close]")?.addEventListener("click", () => closeFloatingPanel(ctx));
  const savePrefs = () => {
    const next = {
      inApp: el.querySelector<HTMLInputElement>("[data-pr-notify-inapp]")?.checked ?? true,
      system: el.querySelector<HTMLInputElement>("[data-pr-notify-system]")?.checked ?? false,
    };
    try { localStorage.setItem("prism-notify-prefs", JSON.stringify(next)); } catch { /* ignore */ }
    ctx.rerender();
  };
  el.querySelector("[data-pr-notify-inapp]")?.addEventListener("change", savePrefs);
  el.querySelector("[data-pr-notify-system]")?.addEventListener("change", savePrefs);
  el.querySelectorAll<HTMLElement>("[data-pr-notify-go]").forEach((btn) => {
    btn.addEventListener("click", () => {
      closeFloatingPanel(ctx);
      const gid = btn.dataset.prNotifyGo;
      const kind = btn.dataset.prNotifyKind;
      if (kind === "decision") {
        openPendingDecisions();
        ctx.openOpsTeam();
      } else if (kind === "approval") {
        document.querySelector<HTMLElement>('[data-desktop-tab="prism-home"]')?.click();
      } else if (gid) ctx.openGroup(gid);
      else if (kind === "quota") { prismPage.opsTab = "quota"; ctx.openOpsTeam(); }
      else if (kind === "order-approval" || kind === "order-done") ctx.openBrain("workorders");
      else ctx.rerender();
    });
  });
}

let officeListeners=false;
export function bindPrismUiEvents(ctx: PrismUiCtx): void {
  mountM3Shell();
  bindGlobalPrismListeners(ctx);
  if (!officeListeners) {
    officeListeners=true;
    window.addEventListener("prism:think", e=>{
      const s=ctx.getState();
      if(s && teamPerms(s).canAdmin && acceptTopic(s,prismOwnerKey(s),(e as CustomEvent).detail)) ctx.openOffice?.();
    });
    window.addEventListener("prism-open-model-settings",()=>{
      const s=ctx.getState();
      if(s && teamPerms(s).canAdmin) ctx.openBrain("model");
    });
  }
  const stateAtBind = ctx.getState();
  if (stateAtBind) {
    const refreshLibrary=async (refresh=false)=>{
      const changed=await loadLibrary(stateAtBind,()=>ctx.invoke("prism_read_libraries"),refresh);
      const current=ctx.getState();
      if(changed&&current&&prismOwnerKey(current)===prismOwnerKey(stateAtBind)&&document.querySelector("[data-library-status]"))ctx.rerender();
    };
    document.querySelector("[data-library-refresh]")?.addEventListener("click",()=>void refreshLibrary(true));
    bindOffice(ctx,prismOwnerKey);
    bindPortfolio(ctx,businessView(stateAtBind));
    bindFocus(ctx,prismPage);
    currentExitCheck(stateAtBind);
    document.querySelectorAll<HTMLButtonElement>("[data-pr-check-exits]").forEach(button => {
      button.onclick = () => { void checkAccountExits(ctx); };
    });
    maybeSystemNotify(ctx, stateAtBind);
    void scanAgentMarkers(ctx);
    // 群文件/存储占用懒加载（素材库/系统页出现时）
    const filesEl = document.querySelector<HTMLElement>("[data-pr-group-drop]");
    const filesGroupId = filesEl?.dataset.prGroupDrop;
    if (filesGroupId && prismPage.groupFiles?.groupId !== filesGroupId && !prismPage.groupFilesLoading) {
      prismPage.groupFilesLoading = true;
      void ctx.invoke<GroupFileItem[]>("list_group_files", { groupId: filesGroupId })
        .then((files) => { prismPage.groupFiles = { groupId: filesGroupId, files: Array.isArray(files) ? files : [] }; })
        .catch(() => { prismPage.groupFiles = { groupId: filesGroupId, files: [] }; })
        .finally(() => { prismPage.groupFilesLoading = false; ctx.rerender(); });
    }
    if ((document.querySelector("[data-pr-backup-export]") || filesEl) && !prismPage.storageUsage && !prismPage.storageLoading) {
      prismPage.storageLoading = true;
      void ctx.invoke<StorageUsage>("get_storage_usage", {})
        .then((u) => { prismPage.storageUsage = u; })
        .catch(() => {})
        .finally(() => { prismPage.storageLoading = false; ctx.rerender(); });
    }
  }
  // 崩溃恢复草稿：按成员作用域隔离，切换成员不串号
  if (stateAtBind) syncHomeDraftScope(stateAtBind);
  bindDecisions(ctx);
  document.querySelectorAll<HTMLButtonElement>("[data-pr-lab-view]").forEach(el=>el.onclick=()=>{
    resetDecisions();
    prismPage.labOpen = !prismPage.labOpen;
    ctx.rerender();
  });
  document.querySelector("[data-jump-decisions]")?.addEventListener("click",()=>{
    openPendingDecisions();
    ctx.rerender();
  });
  bindUploadControls(ctx);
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
        saveHomeDraft(ctx.getState(), input.value);
        input.dispatchEvent(new Event("input"));
        input.focus();
      }
    });
  });
  const homeInput = document.querySelector<HTMLTextAreaElement>("#pr-home-input");
  const refreshHomePreview = () => {
    const st = ctx.getState();
    const box = document.querySelector<HTMLElement>("#pr-home-preview");
    if (st && box) {
      box.innerHTML = homeTeamPreviewHtml(st);
      bindHomePreviewChips();
    }
  };
  const bindHomePreviewChips = () => {
    document.querySelectorAll<HTMLButtonElement>("[data-pr-team-chip]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pos = btn.dataset.prTeamChip ?? "";
        prismPage.homeTeamExcluded = prismPage.homeTeamExcluded.includes(pos)
          ? prismPage.homeTeamExcluded.filter((x) => x !== pos)
          : [...prismPage.homeTeamExcluded, pos];
        refreshHomePreview();
      });
    });
    document.querySelector<HTMLInputElement>("#pr-home-team-name")?.addEventListener("input", (ev) => {
      prismPage.homeTeamName = (ev.target as HTMLInputElement).value;
      prismPage.homeTeamNameEdited = true;
    });
  };
  bindHomePreviewChips();
  document.querySelector<HTMLSelectElement>("#pr-home-role")?.addEventListener("change", ev => {
    prismPage.homeOwnerId = (ev.target as HTMLSelectElement).value;
    ctx.rerender();
  });
  if (homeInput && !homeInput.value && prismPage.homeDraft) {
    homeInput.value = prismPage.homeDraft;
    refreshHomePreview();
  }
  homeInput?.addEventListener("input", () => {
    saveHomeDraft(ctx.getState(), homeInput.value);
    prismPage.homeAsk = "";
    refreshHomePreview();
  });

  // 总入口自动开团：发送直接开，不阻断；模糊需求总监追问保留草稿
  const sendHomeTeam = async () => {
    const state = ctx.getState();
    if (!state || prismPage.homeBusy) return;
    if (!teamPerms(state).canWrite) { ctx.notice("只读账号不能开团"); return; }
    const store = uploads;
    const files = store.home ?? [];
    const content = homeRequest(homeInput?.value.trim() ?? prismPage.homeDraft.trim());
    if (!content) { ctx.notice("先写一句想做什么"); homeInput?.focus(); return; }
    const analysis = analyzeRequirement(content, homeOwner(state).name);
    if (analysis.vague) {
      prismPage.homeAsk = analysis.question;
      ctx.rerender();
      document.querySelector<HTMLTextAreaElement>("#pr-home-input")?.focus();
      return;
    }
    const { lead, owner, bound, unbound, notes } = homeRoster(state, analysis.positionIds);
    if (unbound.some(m => m.id === owner.id || m.id === lead.id)) {
      ctx.notice("总监或负责人暂不可用，请检查绑定账号或更换负责人。草稿已保留。");
      return;
    }
    if (!bound.length) {
      ctx.notice("没有可用账号，未开空团。先在运营中心「智能体账号」登录 Muse/Dot 或添加 API/CLI 智能体。");
      return;
    }
    prismPage.homeBusy = true;
    prismPage.homeAsk = "";
    ctx.rerender();
    let createdGroupId = "";
    try {
      const attachments = files.length ? await ctx.prepareUploads(files) : undefined;
      const current = ctx.getState();
      if (store !== uploads || !current || prismOwnerKey(current) !== prismOwnerKey(state) || !teamPerms(current).canWrite) throw new Error("操作人已变更，已取消开团");
      const nameInput = document.querySelector<HTMLInputElement>("#pr-home-team-name")?.value.trim();
      const groupName = (prismPage.homeTeamNameEdited && prismPage.homeTeamName.trim()
        ? prismPage.homeTeamName.trim()
        : nameInput || analysis.groupName).slice(0, 32);
      const beforeIds = new Set(state.groupChats.map((g) => g.id));
      await snapshotInvoke(ctx, "create_group_chat", {
        name: groupName,
        members: bound.map((b) => b.account),
      });
      // 防串号（R2-F09）：新 id + 群名 + 成员集一致且候选唯一才认领，
      // 并发同步/导入新增的他群不覆盖其 sharedContext/memberRoles。
      const wantMembers = new Set(bound.map((b) => accountKeyId(b.account)));
      const candidates = (ctx.getState()?.groupChats ?? []).filter((g) =>
        !beforeIds.has(g.id) &&
        g.name === groupName &&
        g.members.length === wantMembers.size &&
        g.members.every((m) => wantMembers.has(accountKeyId(m)))
      );
      const group = candidates.length === 1 ? candidates[0] : undefined;
      if (!group) throw new Error("群已创建但未定位到新群 id，请到「发起对话·全部群聊」确认，不要重复发送以免建重复群");
      createdGroupId = group.id;
      await snapshotInvoke(ctx, "update_group_knowledge", {
        groupId: group.id,
        sharedContext: withAutoTeamProtocol(group.sharedContext ?? ""),
        sharedSkills: group.sharedSkills ?? [],
        memberRoles: bound.map((b) => ({
          member: b.account,
          role: prismRoleLabel(b.slot),
          cueAgentUid: null,
          workNote: "",
          workNoteUpdatedAtMs: 0,
        })),
      });
      const commander = bound.find((b) => memberRoleId(b.member) === "lead")?.account ?? bound[0].account;
      await snapshotInvoke(ctx, "update_group_workflow", {
        groupId: group.id,
        workflowMode: "commander",
        maxRelayHops: 2,
        commander,
      });
      const orderTitles: string[] = [];
      const failures: string[] = [];
      const announce = [
        `【开团】${content}`,
        `成员：${bound.map((b) => `${b.member.name}（${b.slot.title}）`).join("、")}`,
        unbound.length ? `账号不足减员，暂缺：${unbound.map((m) => `${m.name}·${m.title}`).join("、")}。` : "",
        ...notes,
        `交接顺序：${lead.name} 拆解派活 → 各岗位 @ 协作交付 → @ ${lead.name} 汇总 → 主审审结。真实成员发消息即优先接管，可在群设置暂停智能体。`,
      ].filter(Boolean).join("\n");
      // 防串号：ScopeGuard 捕获新群 id，发送前复核目标群仍存在且 id 一致
      const announceGuard = new ScopeGuard();
      announceGuard.capture({ kind: "group", groupId: group.id });
      const curGroup = ctx.getState()?.groupChats.find((g) => g.id === group.id);
      if (
        store === uploads && curGroup && curGroup.members.length === wantMembers.size &&
        announceGuard.verify({ kind: "group", groupId: curGroup.id }) &&
        bound.every((b) => curGroup.members.some((m) => accountKeyId(m) === accountKeyId(b.account)))
      ) {
        await snapshotInvoke(ctx, "send_group_message", {
          groupId: group.id,
          content: announce,
          attachments,
          targetMembers: null,
          autoChannels: null,
          replyToId: null,
        }).catch(() => failures.push("开团消息未发送，请进原群确认后补发。"));
      } else {
        failures.push("群成员已变更，开团消息未发送，请进原群核对。");
      }
      if (store !== uploads) return;
      // Queue the actual conversation first. Work-order snapshots are
      // serialized afterwards, without delaying the first member's turn.
      for (const b of bound) {
        const latest = ctx.getState();
        const currentGroup = latest?.groupChats.find((g) => g.id === group.id);
        if (store !== uploads || !latest || prismOwnerKey(latest) !== prismOwnerKey(state) ||
            !teamPerms(latest).canWrite || !currentGroup || currentGroup.members.length !== wantMembers.size ||
            !currentGroup.members.every((m) => wantMembers.has(accountKeyId(m)))) {
          failures.push("操作人或群成员已变更，已停止补建工单。");
          break;
        }
        const title = `${b.member.name}（${b.slot.title}）：${analysis.summary}`;
        await createWorkOrderFor(ctx, {
          title,
          content: `需求：${content}\n岗位职责：${b.slot.title}。按交接顺序协作，完成后 @ ${lead.name} 交接，主审审结。`,
          groupId: group.id,
          position: b.member.positionId,
        }).then(() => orderTitles.push(title), () => failures.push(`${b.member.name} 的工单未创建，请到任务中心补建。`));
      }
      if (store !== uploads) return;
      const keepDraft = !!files.length && failures.some(msg => msg.includes("开团消息未发送") || msg.includes("群成员已变更"));
      if (!keepDraft) delete store.home;
      prismPage.lastTeam = {
        groupId: group.id,
        name: groupName,
        memberNames: bound.map((b) => b.member.name),
        unboundNames: unbound.map((m) => `${m.name}·${m.title}`),
        notes: [...notes, ...failures],
        orderTitles,
        summary: analysis.summary,
      };
      if (keepDraft) {
        ctx.notice("群已建立，附件发送未确认。已保留草稿，请先进入原群核对，不要重复开团。");
        return;
      }
      prismPage.homeDraft = "";
      prismPage.homeOwnerId = "";
      prismPage.homeTeamExcluded = [];
      prismPage.homeTeamName = "";
      prismPage.homeTeamNameEdited = false;
      try { localStorage.removeItem(homeDraftStorageKey(state)); } catch { /* ignore */ }
      ctx.notice(failures.length
        ? `「${groupName}」已建群，${failures.join(" ")}`
        : `已开团「${groupName}」，${bound.length} 位成员已绑号并拆工单`);
    } catch (err) {
      ctx.notice(createdGroupId
        ? `开团未完成：群已创建（id ${createdGroupId}），后续配置失败：${String(err)}。请进该群补配置，不要重复发送以免建重复群。`
        : `开团失败：${String(err)}`);
    } finally {
      prismPage.homeBusy = false;
      ctx.rerender();
    }
  };
  document.querySelector("#pr-home-send")?.addEventListener("click", () => void sendHomeTeam());
  const shareTarget=document.querySelector<HTMLSelectElement>("#pr-share-group");
  shareTarget?.addEventListener("change", () => {
    shareGroup = shareTarget.value;
    if (uploads.share?.length) ctx.notice("已更换群聊，请重新选择要分享的附件");
    delete uploads.share;
    ctx.rerender();
  });
  document.querySelector("#pr-share-send")?.addEventListener("click", async () => {
    if (shareBusy) return;
    const groupId = shareTarget?.value ?? "";
    const store = uploads;
    const files = store.share ?? [];
    const content = document.querySelector<HTMLTextAreaElement>("#pr-share-input")?.value.trim() || files.map(f=>f.name).join("、");
    if (!groupId || !content) { ctx.notice("请选择群聊并添加内容或文件"); return; }
    shareBusy = true;
    try {
      const attachments = files.length ? await ctx.prepareUploads(files) : undefined;
      if (store !== uploads || shareGroup !== groupId || document.querySelector<HTMLSelectElement>("#pr-share-group")?.value !== groupId) return;
      const ok = await ctx.dispatchToGroup(groupId, content, attachments);
      if (ok && store === uploads) {
        delete store.share;
        shareText = "";
        prismPage.creativeView = "entry";
      }
    } catch(err) { fail("分享文件",err); }
    finally { shareBusy = false; ctx.rerender(); }
  });
  const subtab = (attr: string, apply: (v: string) => void) => {
    document.querySelectorAll<HTMLButtonElement>(`[data-${attr}]`).forEach((el) => {
      el.addEventListener("click", () => {
        const v = el.dataset[attr.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())];
        if (v) { apply(v); ctx.rerender(); }
      });
    });
  };
  bindBusiness(ctx);
  releaseM3ShellColumnBubble();
  // H51Z2 接管只读源：prism_ops_takeover_view 为纯读命令（读持久快照、不 tick 不保存）——
  // 注意 prism_ops_report status 会扫描并改写状态，不得作为面板被动数据源。
  // 缺登记/读取失败直通面板「未接入/读取失败」诚实阻断；返回的 takeovers 帧按序喂快照通道。
  // 持久快照中的 takeovers 记录=当前接管实况直供证据（非逐帧 status_json 快照），
  // 走完整实证端口 {takeovers: rows} 输入；无登记即缺源报错、面板诚实显示未接入。
  const h49CollectTakeoverEvidence = async () => {
    const view = await ctx.invoke<{
      readOnly?: boolean; takeovers?: unknown[];
    }>("prism_ops_takeover_view", {});
    if (!view || typeof view !== "object") throw new Error("接管只读视图返回结构不符");
    if (!Array.isArray(view.takeovers)) throw new Error("接管只读视图缺 takeovers 数组");
    return {takeovers: view.takeovers};
  };
  bindHivePanel({...ctx,h49Verify:{
    dailyTable:h49DailyReportTable,expected:h49DailyExpectations,
    collectTakeoverEvidence:h49CollectTakeoverEvidence,
  }},"测试店苏杭汇");
  bindH48LoopPanel(ctx);
  bindAdvisorSchedule(ctx);
  bindOpsSchedule(ctx);
  bindIdentityReview(ctx);
  document.querySelectorAll<HTMLButtonElement>("[data-biz-target]").forEach(el=>el.addEventListener("click",()=>{
    if (el.dataset.bizTarget==="plan") prismPage.marketingTab="plan";
    if (el.dataset.bizTarget==="receipt") prismPage.opsTab="receipt";
  },true));
  document.querySelectorAll<HTMLElement>(".pr-subtab.active:is([data-prism-ops-tab],[data-prism-marketing-tab])")
    .forEach(el=>el.setAttribute("aria-current","page"));
  subtab("prism-ops-tab", (v) => { prismPage.opsTab = v; });
  subtab("prism-project-tab", (v) => { prismPage.projectTab = v; });
  subtab("prism-knowledge-tab", (v) => { prismPage.knowledgeTab = v; prismPage.knowledgeDetailId = ""; if (v !== "methods" && v !== "all") prismPage.knowledgeRole = ""; });
  subtab("prism-creative-view", (v) => { prismPage.creativeView = v; });
  subtab("prism-task-tab", (v) => { prismPage.taskTab = v; });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-task-position]").forEach((el) => {
    el.addEventListener("click", () => {
      prismPage.taskPositionFilter = el.dataset.prismTaskPosition ?? "all";
      ctx.rerender();
    });
  });
  subtab("prism-marketing-tab", (v) => { prismPage.marketingTab = v; });
  const bindSearchInput = (id: string, apply: (v: string) => void) => {
    const input = document.querySelector<HTMLInputElement>(id);
    input?.addEventListener("input", () => {
      apply(input.value);
      const caret = input.selectionStart;
      ctx.rerender();
      const next = document.querySelector<HTMLInputElement>(id);
      if (next) {
        next.focus();
        try { next.setSelectionRange(caret, caret); } catch { /* ignore */ }
      }
    });
  };
  document.querySelectorAll<HTMLSelectElement>("[data-knowledge-project]").forEach(el=>el.onchange=()=>{
    prismPage.knowledgeProject=el.value; prismPage.knowledgeLimit=20; prismPage.knowledgeRole=""; prismPage.knowledgeTab="all"; ctx.rerender();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-knowledge-more]").forEach(el=>el.onclick=()=>{
    prismPage.knowledgeLimit+=20;ctx.rerender();
  });
  bindSearchInput("#pr-knowledge-search", (v) => { prismPage.knowledgeQuery = v; prismPage.knowledgeLimit = 20; });
  bindSearchInput("#pr-newchat-search", (v) => { prismPage.newChatQuery = v; });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-knowledge-role]").forEach((el) => {
    el.addEventListener("click", () => {
      const roleId = el.dataset.prismKnowledgeRole ?? "";
      prismPage.knowledgeRole = prismPage.knowledgeRole === roleId ? "" : roleId;
      if (prismPage.knowledgeRole) prismPage.knowledgeTab = "methods";
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-open-member]").forEach((el) => {
    el.addEventListener("click", () => {
      const state = ctx.getState();
      const member = state ? effectivePrismMembers(state).find((m) => m.id === el.dataset.prismOpenMember) : undefined;
      if (!state || !member || !teamPerms(state).canDispatch) return;
      if (teamPerms(state).canAdmin && member.id === leadMember(state).id) {
        const brain = directorAccount(state);
        if (!brain) return ctx.openBrain("model");
        if (accountKeyId(brain) !== el.dataset.route) return ctx.rerender();
        return ctx.openDirect(brain, member.name);
      }
      const route = directMemberRoutes(state).get(member.id);
      if (!route) {
        if (!teamPerms(state).canAdmin) return ctx.notice("请联系管理员为成员指定账号。");
        prismPage.editingMemberId = member.id;
        prismPage.memberNotice = "请选择已登录账号，或到「成员与账号」登录 Dot / Muse。";
        ctx.newChat();
        document.querySelector("[data-pr-member-form]")?.scrollIntoView({ block: "nearest" });
        return;
      }
      if (accountKeyId(route.account) !== el.dataset.route) {
        ctx.rerender();
        ctx.notice("可用账号已变化，请核对成员卡后重新打开。");
        return;
      }
      ctx.openDirect(route.account, member.name);
    });
  });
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
      prismPage.calendarDay = 0;
      prismPage.calendarOffset = v === 0 ? 0 : prismPage.calendarOffset + v;
      ctx.rerender();
    });
  });
  document.querySelector<HTMLSelectElement>("#pr-project-select")?.addEventListener("change", (ev) => {
    prismPage.selectedProjectId = (ev.target as HTMLSelectElement).value;
    ctx.rerender();
  });

  // ---- 团队账号：左栏菜单 / 登录 / 退出 / 切换 ----
  document.querySelectorAll<HTMLElement>("[data-prism-owner-menu]").forEach((el) => {
    el.addEventListener("click", () => {
      prismPage.ownerMenuOpen = !prismPage.ownerMenuOpen;
      prismPage.loginOpen = false;
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-prism-login-open]").forEach((el) => {
    el.addEventListener("click", () => {
      prismPage.loginOpen = true;
      prismPage.ownerMenuOpen = false;
      prismPage.loginNotice = "";
      ctx.rerender();
      document.querySelector<HTMLInputElement>("[data-team-login-username]")?.focus();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-prism-login-cancel]").forEach((el) => {
    el.addEventListener("click", () => {
      prismPage.loginOpen = false;
      prismPage.loginNotice = "";
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-prism-open-team]").forEach((el) => {
    el.addEventListener("click", () => {
      prismPage.ownerMenuOpen = false;
      prismPage.opsTab = "team";
      ctx.openOpsTeam();
    });
  });
  const submitLogin = async (form: HTMLElement) => {
    if (prismPage.teamBusy) return;
    const username = form.querySelector<HTMLInputElement>("[data-team-login-username]")?.value.trim() ?? "";
    const password = form.querySelector<HTMLInputElement>("[data-team-login-password]")?.value ?? "";
    prismPage.loginUsername = username;
    if (!username || !password) {
      prismPage.loginNotice = "请填用户名和密码。";
      ctx.rerender();
      return;
    }
    prismPage.teamBusy = true;
    prismPage.loginNotice = "";
    ctx.rerender();
    try {
      await teamInvoke(ctx, "team_login", { username, password });
      prismPage.loginOpen = false;
      prismPage.ownerMenuOpen = false;
      prismPage.loginUsername = "";
      prismPage.homeDraft = "";
      prismPage.homeDraftOwner = "";
      const st = ctx.getState();
      const session = st ? normTeamSession(st) : null;
      ctx.notice(session ? `已登录团队账号 ${session.displayName}（${TEAM_ROLE_LABEL[session.role]}）` : "已登录团队账号");
    } catch (err) {
      prismPage.loginOpen = true;
      prismPage.loginNotice = `登录失败：${String(err)}`;
    } finally {
      prismPage.teamBusy = false;
      ctx.rerender();
    }
  };
  document.querySelectorAll<HTMLElement>("[data-team-login-form]").forEach((form) => {
    form.querySelector("[data-prism-login-submit]")?.addEventListener("click", () => void submitLogin(form));
    form.querySelectorAll("input").forEach((input) => {
      input.addEventListener("keydown", (ev) => {
        if ((ev as KeyboardEvent).key === "Enter") void submitLogin(form);
      });
      if (input.dataset.teamLoginUsername) {
        input.addEventListener("input", () => { prismPage.loginUsername = input.value; });
      }
    });
  });
  // R3-04: 误开团队模式恢复关闭（两段确认；后端只在零用户+无服务器会话时放行）
  document.querySelectorAll<HTMLElement>("[data-prism-team-recover]").forEach((el) => {
    el.addEventListener("click", async () => {
      if (prismPage.teamBusy) return;
      if (!prismPage.teamRecoverArmed) {
        prismPage.teamRecoverArmed = true;
        prismPage.loginNotice = "再次点击确认：关闭团队模式并恢复单人免登录。已有团队账号时后端会拒绝。";
        ctx.rerender();
        return;
      }
      prismPage.teamBusy = true;
      ctx.rerender();
      try {
        await teamInvoke(ctx, "team_set_team_mode", { enabled: false, serverUrl: "" });
        prismPage.teamRecoverArmed = false;
        prismPage.loginOpen = false;
        prismPage.loginNotice = "";
        ctx.notice("已关闭团队模式，恢复单人免登录。");
      } catch (err) {
        prismPage.teamRecoverArmed = false;
        prismPage.loginNotice = `恢复失败：${String(err)}`;
      } finally {
        prismPage.teamBusy = false;
        ctx.rerender();
      }
    });
  });
  document.querySelectorAll<HTMLElement>("[data-prism-logout]").forEach((el) => {
    el.addEventListener("click", async () => {
      if (prismPage.teamBusy) return;
      prismPage.teamBusy = true;
      ctx.rerender();
      try {
        await teamInvoke(ctx, "team_logout", {});
        prismPage.homeDraft = "";
        prismPage.homeDraftOwner = "";
        prismPage.homeAsk = "";
        prismPage.lastTeam = null;
        prismPage.ownerMenuOpen = false;
        prismPage.loginOpen = false;
        ctx.notice("已退出团队账号");
      } catch (err) {
        ctx.notice(`退出失败：${String(err)}`);
      } finally {
        prismPage.teamBusy = false;
        ctx.rerender();
      }
    });
  });

  // ---- 团队成员管理 ----
  document.querySelector("[data-prism-team-mode-save]")?.addEventListener("click", async () => {
    if (prismPage.teamBusy) return;
    const enabled = document.querySelector<HTMLInputElement>("#pr-team-mode-enabled")?.checked ?? false;
    const serverUrl = document.querySelector<HTMLInputElement>("#pr-team-server-url")?.value.trim() ?? "";
    prismPage.teamBusy = true;
    prismPage.teamNotice = "";
    ctx.rerender();
    try {
      await teamInvoke(ctx, "team_set_team_mode", { enabled, serverUrl });
      prismPage.teamNotice = enabled
        ? "团队模式已开启。成员在各自电脑填同一服务器地址、用分配账号登录；本机左下角可切换/退出账号。"
        : "团队模式已关闭，恢复单人免登录。";
      ctx.notice(prismPage.teamNotice);
    } catch (err) {
      prismPage.teamNotice = `保存团队设置失败：${String(err)}`;
    } finally {
      prismPage.teamBusy = false;
      ctx.rerender();
    }
  });
  document.querySelector("[data-prism-team-add]")?.addEventListener("click", () => {
    prismPage.editingTeamUserId = "";
    prismPage.teamFormOpen = true;
    prismPage.teamNotice = "";
    ctx.rerender();
  });
  document.querySelectorAll<HTMLElement>("[data-prism-team-edit]").forEach((el) => {
    el.addEventListener("click", () => {
      prismPage.editingTeamUserId = el.dataset.prismTeamEdit ?? "";
      prismPage.teamFormOpen = true;
      prismPage.teamNotice = "";
      ctx.rerender();
    });
  });
  document.querySelector("[data-prism-team-form-cancel]")?.addEventListener("click", () => {
    prismPage.teamFormOpen = false;
    prismPage.editingTeamUserId = "";
    ctx.rerender();
  });
  document.querySelector("[data-prism-team-save]")?.addEventListener("click", async () => {
    if (prismPage.teamBusy) return;
    const form = document.querySelector<HTMLElement>("[data-team-user-form]");
    if (!form) return;
    const val = (sel: string) => form.querySelector<HTMLInputElement | HTMLSelectElement>(sel)?.value ?? "";
    const username = val("[data-team-user-username]").trim();
    const displayName = val("[data-team-user-displayname]").trim() || username;
    const password = val("[data-team-user-password]");
    const role = normRole(val("[data-team-user-role]"));
    const disabled = form.querySelector<HTMLInputElement>("[data-team-user-disabled]")?.checked ?? false;
    const projectIds = Array.from(
      form.querySelectorAll<HTMLInputElement>("[data-team-user-project]:checked")
    ).map((x) => x.dataset.teamUserProject ?? "").filter(Boolean);
    const positions = Array.from(
      form.querySelectorAll<HTMLInputElement>("[data-team-user-position]:checked")
    ).map((x) => x.dataset.teamUserPosition ?? "").filter(Boolean);
    const editingId = prismPage.editingTeamUserId;
    if (!username) { prismPage.teamNotice = "请填用户名。"; ctx.rerender(); return; }
    if (!editingId && !password) { prismPage.teamNotice = "新增成员请填初始密码。"; ctx.rerender(); return; }
    const user: TeamUserInput = { id: editingId, username, displayName, role, password, disabled, projectIds, positions };
    prismPage.teamBusy = true;
    prismPage.teamNotice = "";
    ctx.rerender();
    try {
      await teamInvoke(ctx, "team_save_user", { user });
      prismPage.teamFormOpen = false;
      prismPage.editingTeamUserId = "";
      prismPage.teamNotice = editingId
        ? `成员「${displayName}」已保存${password ? "，密码已重置" : ""}。`
        : `成员「${displayName}」已新增，把用户名、初始密码与服务器地址发给对方即可登录。`;
      ctx.notice(prismPage.teamNotice);
    } catch (err) {
      prismPage.teamNotice = `保存成员失败：${String(err)}`;
    } finally {
      prismPage.teamBusy = false;
      ctx.rerender();
    }
  });
  document.querySelectorAll<HTMLElement>("[data-prism-team-delete]").forEach((el) => {
    el.addEventListener("click", () => {
      prismPage.confirmDeleteTeamUserId = el.dataset.prismTeamDelete ?? "";
      ctx.rerender();
    });
  });
  document.querySelector("[data-prism-team-delete-cancel]")?.addEventListener("click", () => {
    prismPage.confirmDeleteTeamUserId = "";
    ctx.rerender();
  });
  document.querySelectorAll<HTMLElement>("[data-prism-team-delete-confirm]").forEach((el) => {
    el.addEventListener("click", async () => {
      const id = el.dataset.prismTeamDeleteConfirm;
      if (!id || prismPage.teamBusy) return;
      prismPage.teamBusy = true;
      ctx.rerender();
      try {
        await teamInvoke(ctx, "team_delete_user", { id });
        prismPage.confirmDeleteTeamUserId = "";
        if (prismPage.editingTeamUserId === id) {
          prismPage.editingTeamUserId = "";
          prismPage.teamFormOpen = false;
        }
        prismPage.teamNotice = "成员已删除。";
        ctx.notice(prismPage.teamNotice);
      } catch (err) {
        prismPage.teamNotice = `删除成员失败：${String(err)}`;
      } finally {
        prismPage.teamBusy = false;
        ctx.rerender();
      }
    });
  });

// ---- 通用：悬停菜单 / 快捷键 / 通知 / 引导 ----
document.querySelectorAll<HTMLElement>("[data-pr-menu]").forEach((el) => {
el.addEventListener("click", (ev) => {
ev.stopPropagation();
const key = el.dataset.prMenu?? "";
prismPage.openMenu = prismPage.openMenu === key? "": key;
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-shortcuts]").forEach((el) => {
el.addEventListener("click", () => showShortcutsPanel(ctx));
});
document.querySelector("#pr-notify-btn")?.addEventListener("click", () => showNotificationPanel(ctx));
document.querySelector("[data-pr-onboarding-agents]")?.addEventListener("click", () => {
prismPage.opsTab = "agents";
ctx.openOpsTeam();
});
document.querySelector("[data-pr-onboarding-done]")?.addEventListener("click", () => {
try { localStorage.setItem("prism-onboarding-done", "1");} catch { /* ignore */}
ctx.rerender();
});
document.querySelector("[data-pr-task-more]")?.addEventListener("click", () => {
prismPage.taskRenderLimit += 50;
ctx.rerender();
});

const fail = (what: string, err: unknown) => ctx.notice(`${what}失败：${String(err)}`);
const closeMenu = () => { prismPage.openMenu = "";};

// ---- AI 成员编辑 ----
document.querySelector("[data-pr-member-add]")?.addEventListener("click", () => {
prismPage.editingMemberId = "new";
prismPage.memberNotice = "";
ctx.rerender();
});
document.querySelectorAll<HTMLElement>("[data-pr-member-edit]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.editingMemberId = el.dataset.prMemberEdit?? "";
prismPage.memberNotice = "";
ctx.rerender();
});
});
document.querySelector("[data-pr-member-cancel]")?.addEventListener("click", () => {
prismPage.editingMemberId = "";
ctx.rerender();
});
document.querySelector("[data-pr-member-save]")?.addEventListener("click", async () => {
const state = ctx.getState();
const form = document.querySelector<HTMLElement>("[data-pr-member-form]");
if (!state ||!form) return;
const get = (sel: string) =>
form.querySelector<HTMLInputElement | HTMLSelectElement>(sel)?.value?? "";
const name = stripSystemMarks(get("[data-member-name]")).replace(/[\[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 64);
if (!name) { prismPage.memberNotice = "请填成员名称。"; ctx.rerender(); return;}
const editing = prismPage.editingMemberId!== "new"
? effectivePrismMembers(state).find((m) => m.id === prismPage.editingMemberId)
: undefined;
const now = Date.now();
const member: PrismMember = {
id: editing?.id?? `member-${now.toString(36)}`,
name,
title: stripSystemMarks(get("[data-member-title]")).replace(/[\[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 64) || teamPositionName(state, get("[data-member-position]")),
positionId: get("[data-member-position]"),
avatarChar: Array.from(get("[data-member-avatar]").trim() || name)[0]?? "成",
account: parseAccountKeyId(get("[data-member-account]")),
methodEnabled: form.querySelector<HTMLInputElement>("[data-member-method]")?.checked?? true,
createdAtMs: editing?.createdAtMs || now,
updatedAtMs: now,
};
try {
// 首次编辑兜底成员时，先把其余兜底成员一并落库，避免成员库只剩一人
if (!state.prismMembers?.length && editing) {
for (const m of effectivePrismMembers(state)) {
if (m.id!== member.id) {
await snapshotInvoke(ctx, "save_prism_member", { member: {...m, createdAtMs: now, updatedAtMs: now}});
}
}
}
await snapshotInvoke(ctx, "save_prism_member", { member});
prismPage.editingMemberId = "";
ctx.notice(`成员「${name}」已保存`);
} catch (err) {
prismPage.memberNotice = `保存失败：${String(err)}`;
}
ctx.rerender();
});
document.querySelectorAll<HTMLElement>("[data-pr-member-delete]").forEach((el) => {
el.addEventListener("click", async () => {
const state = ctx.getState();
const id = el.dataset.prMemberDelete;
const member = state? effectivePrismMembers(state).find((m) => m.id === id): undefined;
if (!state ||!id ||!member) return;
try {
if (!state.prismMembers?.length) {
const now = Date.now();
for (const m of effectivePrismMembers(state)) {
if (m.id!== id) await snapshotInvoke(ctx, "save_prism_member", { member: {...m, createdAtMs: now, updatedAtMs: now}});
}
}
await snapshotInvoke(ctx, "delete_prism_member", { id});
prismPage.editingMemberId = "";
showUndoToast(`已删除成员「${member.name}」`, async () => {
await snapshotInvoke(ctx, "save_prism_member", { member});
ctx.rerender();
});
} catch (err) {
fail("删除成员", err);
}
ctx.rerender();
});
});

// ---- 团队 V2：补齐缺失人设成员 / 修复岗位与旧头衔（显式人工动作，逐个落库并回读验证） ----
document.querySelector("[data-pr-teamv2-seed]")?.addEventListener("click", async () => {
const state = ctx.getState();
if (!state) return;
const now = Date.now();
const pending = buildMissingPersonaMembers(effectivePrismMembers(state), now);
if (!pending.length) { ctx.notice("没有缺失的人设成员"); return;}
// 与成员编辑器同一纪律：成员库仍在兜底态时先把现有兜底成员全部落库，
// 否则只写新席会让十个默认角色从成员库消失。
const seedIds = new Set(pending.map((m) => m.id));
if (!state.prismMembers?.length) {
for (const m of effectivePrismMembers(state)) {
if (!seedIds.has(m.id)) {
await snapshotInvoke(ctx, "save_prism_member", { member: {...m, createdAtMs: m.createdAtMs || now, updatedAtMs: now}});
}
}
}
let saved = 0, verified = 0;
const problems: string[] = [];
for (const m of pending) {
const roundtrip = validateMemberRoundtrip(m);
if (!roundtrip.ok) { problems.push(`${m.id} 字段不完整（${roundtrip.lost.join("/")}），未保存`); continue;}
try {
await snapshotInvoke(ctx, "save_prism_member", { member: m});
saved += 1;
const back = ctx.getState()?.prismMembers?.find((x) => x.id === m.id);
if (back && back.positionId === m.positionId && back.title === m.title) verified += 1;
} catch (err) {
problems.push(`${m.id} 保存失败：${String(err)}`);
}
}
ctx.notice(`人设成员补齐：保存 ${saved}/${pending.length}，回读一致 ${verified}${problems.length ? `；${problems.join("；")}` : ""}`);
ctx.rerender();
});
document.querySelector("[data-pr-teamv2-repair]")?.addEventListener("click", async () => {
const state = ctx.getState();
if (!state) return;
const now = Date.now();
const plan = planTeamV2Migration(effectivePrismMembers(state), now);
if (!plan.updates.length) { ctx.notice("没有可自动修复的岗位或旧头衔；待决项须人工确认"); return;}
// 兜底态保护同上：先把未涉及的兜底成员落库，再写修复项。
const updateIds = new Set(plan.updates.map((m) => m.id));
if (!state.prismMembers?.length) {
for (const m of effectivePrismMembers(state)) {
if (!updateIds.has(m.id)) {
await snapshotInvoke(ctx, "save_prism_member", { member: {...m, createdAtMs: m.createdAtMs || now, updatedAtMs: now}});
}
}
}
let saved = 0, verified = 0;
const problems: string[] = [];
for (const m of plan.updates) {
const roundtrip = validateMemberRoundtrip(m);
if (!roundtrip.ok) { problems.push(`${m.id} 字段不完整，未保存`); continue;}
try {
await snapshotInvoke(ctx, "save_prism_member", { member: m});
saved += 1;
const back = ctx.getState()?.prismMembers?.find((x) => x.id === m.id);
if (back && back.positionId === m.positionId && back.title === m.title) verified += 1;
} catch (err) {
problems.push(`${m.id} 保存失败：${String(err)}`);
}
}
const held = plan.actions.filter((a) => a.kind === "needs-decision").length;
ctx.notice(`岗位修复：保存 ${saved}/${plan.updates.length}，回读一致 ${verified}；自定义名称未动${held ? `；${held} 项旧头衔待人工确认` : ""}${problems.length ? `；${problems.join("；")}` : ""}`);
ctx.rerender();
});

// ---- 群编辑（改名/成员/删除） ----
document.querySelectorAll<HTMLElement>("[data-pr-group-rename]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.groupEditId = el.dataset.prGroupRename?? "";
prismPage.groupEditMode = "rename";
closeMenu();
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-group-members]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.groupEditId = el.dataset.prGroupMembers?? "";
prismPage.groupEditMode = "members";
closeMenu();
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-group-edit-cancel]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.groupEditId = "";
prismPage.groupEditMode = "";
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-group-rename-save]").forEach((el) => {
el.addEventListener("click", async () => {
const groupId = el.dataset.prGroupRenameSave;
const form = el.closest<HTMLElement>("[data-pr-group-form]");
const name = stripSystemMarks(form?.querySelector<HTMLInputElement>("[data-group-name]")?.value?? "").replace(/[\r\n]+/g, " ").trim();
const group = ctx.getState()?.groupChats.find((g) => g.id === groupId);
if (!groupId ||!group ||!name) { ctx.notice("群名不能为空"); return;}
try {
await snapshotInvoke(ctx, "update_group_chat", { groupId, name, members: group.members});
prismPage.groupEditId = "";
prismPage.groupEditMode = "";
ctx.notice(`群已改名为「${name}」`);
} catch (err) { fail("改名", err);}
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-group-members-save]").forEach((el) => {
el.addEventListener("click", async () => {
const state = ctx.getState();
const groupId = el.dataset.prGroupMembersSave;
const form = el.closest<HTMLElement>("[data-pr-group-form]");
if (!state ||!groupId ||!form) return;
const checked = Array.from(form.querySelectorAll<HTMLInputElement>("[data-group-member]:checked"))
.map((x) => parseAccountKeyId(x.dataset.groupMember?? ""))
.filter((x): x is AccountKey => Boolean(x));
if (!checked.length) { ctx.notice("至少保留一位成员"); return;}
const bindings = checked.flatMap((account) => {
const memberId = form.querySelector<HTMLSelectElement>(
`[data-group-member-role="${CSS.escape(accountKeyId(account))}"]`)?.value?? "";
const member = effectivePrismMembers(state).find((m) => m.id === memberId);
return member? [{ account, slot: memberSlot(member)}]: [];
});
try {
await updateGroupMembers(ctx, groupId, checked, bindings);
prismPage.groupEditId = "";
prismPage.groupEditMode = "";
ctx.notice("群成员与角色绑定已保存");
} catch (err) { fail("保存成员", err);}
ctx.rerender();
});
});
const deleteGroupWithUndo = async (groupId: string) => {
const group = ctx.getState()?.groupChats.find((g) => g.id === groupId);
if (!group) return;
const snapshotGroup = {...group};
try {
await snapshotInvoke(ctx, "delete_group_chat", { groupId});
closeMenu();
showUndoToast(`已删除群「${snapshotGroup.name}」（撤销重建空群，历史消息不恢复）`, async () => {
const beforeIds = new Set((ctx.getState()?.groupChats?? []).map((g) => g.id));
await snapshotInvoke(ctx, "create_group_chat", { name: snapshotGroup.name, members: snapshotGroup.members});
const created = ctx.getState()?.groupChats.find((g) =>!beforeIds.has(g.id));
if (created) {
await snapshotInvoke(ctx, "update_group_knowledge", {
groupId: created.id,
sharedContext: snapshotGroup.sharedContext?? "",
sharedSkills: snapshotGroup.sharedSkills?? [],
memberRoles: snapshotGroup.memberRoles?? [],
}).catch(() => {});
}
ctx.rerender();
});
} catch (err) { fail("删除群", err);}
ctx.rerender();
};
document.querySelectorAll<HTMLElement>("[data-pr-group-delete]").forEach((el) => {
el.addEventListener("click", () => void deleteGroupWithUndo(el.dataset.prGroupDelete?? ""));
});

// ---- 开团结果卡调整 ----
document.querySelector("[data-pr-team-result-close]")?.addEventListener("click", () => {
prismPage.lastTeam = null;
ctx.rerender();
});
document.querySelectorAll<HTMLElement>("[data-pr-team-remove-member]").forEach((el) => {
el.addEventListener("click", async () => {
const state = ctx.getState();
const group = state?.groupChats.find((g) => g.id === prismPage.lastTeam?.groupId);
const key = parseAccountKeyId(el.dataset.prTeamRemoveMember?? "");
if (!group ||!key) return;
try {
await updateGroupMembers(ctx, group.id,
group.members.filter((m) => accountKeyId(m)!== accountKeyId(key)), []);
ctx.notice("成员已移出");
} catch (err) { fail("移出成员", err);}
ctx.rerender();
});
});
document.querySelector<HTMLSelectElement>("#pr-team-add-member")?.addEventListener("change", async (ev) => {
const positionId = (ev.target as HTMLSelectElement).value;
const groupId = prismPage.lastTeam?.groupId;
if (!positionId ||!groupId) return;
try {
const result = await recruitIntoGroup(ctx, groupId, [positionId], "开团结果卡手动加人",
{ summary: prismPage.lastTeam?.summary?? ""});
if (result.bound.length) ctx.notice(`${result.bound.map((b) => b.member.name).join("、")} 已加入`);
} catch (err) { fail("加成员", err);}
ctx.rerender();
});
document.querySelector("[data-pr-team-save-template]")?.addEventListener("click", async () => {
const state = ctx.getState();
const group = state?.groupChats.find((g) => g.id === prismPage.lastTeam?.groupId);
if (!state ||!group) return;
const members = (group.memberRoles?? [])
.map((r) => parsePrismRoleId(r.role))
.filter((x): x is string => Boolean(x))
.map((roleId) => effectivePrismMembers(state).find((m) => memberRoleId(m) === roleId))
.filter((m): m is PrismMember => Boolean(m));
try {
await saveComboAsTemplate(ctx, `${group.name}组合`, members);
ctx.notice(`组合已存为模板「${group.name}组合」`);
} catch (err) { fail("保存模板", err);}
ctx.rerender();
});
document.querySelector("[data-pr-team-dissolve]")?.addEventListener("click", async () => {
  const groupId = prismPage.lastTeam?.groupId;
  if (!groupId) return;
  try {
    await dissolveTeam(ctx, groupId);
    if (prismPage.lastTeam?.groupId === groupId) prismPage.lastTeam = null;
  } catch (err) {
    ctx.notice(`解散失败：${String(err)}`);
  }
  ctx.rerender();
});

document.querySelector("[data-plan-new]")?.addEventListener("click",()=>{
  prismPage.editingWorkOrderId = prismPage.editingTodoId = "";
  prismPage.todoFormOpen = true;
  requestAnimationFrame(()=>document.querySelector("[data-pr-todo-form]")?.scrollIntoView({block:"nearest"}));
},true);
const plan = prismPage.plan;
const refreshPlan = () => { plan.limit = 16; ctx.rerender(); };
document.querySelectorAll<HTMLSelectElement>("[data-plan-filter]").forEach(el=>el.onchange = () => {
  const key = el.dataset.planFilter;
  if (key==="owner" || key==="priority" || key==="status" || key==="project") plan[key] = el.value;
  plan.metric = "";
  refreshPlan();
});
document.querySelectorAll<HTMLButtonElement>(".pp button").forEach(el=>{
  const d = el.dataset;
  el.addEventListener("click",()=>{
    if (d.planReset !== undefined) prismPage.plan = planFilters();
    else if (d.planMetric !== undefined) plan.metric = plan.metric===d.planMetric ? "" : d.planMetric;
    else if (d.planStep !== undefined) plan.offset = Number(d.planStep) ? plan.offset+Number(d.planStep)*plan.days : 0;
    else if (d.planDays) plan.days = Number(d.planDays);
    else if (d.planJump) plan.offset = weekOf(Number(d.planJump))-weekOf(dayIndex(Date.now()));
    else if (d.planMore !== undefined) { plan.limit+=16; ctx.rerender(); return; }
    else return;
    refreshPlan();
  });
});
const showEditor = () => requestAnimationFrame(()=>{
  document.querySelector<HTMLElement>(".pr-home [data-pr-todo-form],.pr-home [data-pr-wo-form]")?.scrollIntoView({block:"nearest"});
});
// ---- 待办编辑 ----
document.querySelector("[data-pr-todo-add]")?.addEventListener("click", () => {
prismPage.todoFormOpen = true;
prismPage.editingWorkOrderId = "";
showEditor();
prismPage.editingTodoId = "";
ctx.rerender();
});
document.querySelectorAll<HTMLElement>("[data-pr-todo-edit]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.editingTodoId = el.dataset.prTodoEdit?? "";
prismPage.todoFormOpen = true;
prismPage.editingWorkOrderId = "";
showEditor();
ctx.rerender();
});
});
document.querySelector("[data-pr-todo-form-cancel]")?.addEventListener("click", () => {
prismPage.todoFormOpen = false;
prismPage.editingTodoId = "";
ctx.rerender();
});
document.querySelector("[data-pr-todo-save]")?.addEventListener("click", async () => {
const state = ctx.getState();
const form = document.querySelector<HTMLElement>("[data-pr-todo-form]");
if (!state ||!form) return;
const get = (sel: string) =>
form.querySelector<HTMLInputElement | HTMLSelectElement>(sel)?.value?? "";
const title = get("[data-todo-title]").trim();
if (!title) { ctx.notice("请填待办标题"); return;}
const editing = effectiveHomeTodos(state).find((t) => t.id === prismPage.editingTodoId);
const now = Date.now();
let plan;
try { plan = readSchedule(get); } catch (err) { fail("设置排期",err); return; }
const groupId = get("[data-plan-project]");
const todo: HomeTodo = {
id: editing?.id?? `todo-${now.toString(36)}`,
title,
...plan,
positionId: get("[data-todo-position]"),
done: editing?.done?? false,
sortOrder: editing?.sortOrder?? effectiveHomeTodos(state).length,
createdAtMs: editing?.createdAtMs || now,
updatedAtMs: now,
};
try {
if (groupId && !editing) {
  if (!state.groupChats.some(g=>g.id===groupId)) throw new Error("请重新选择有权访问的项目");
  await createWorkOrderFor(ctx,{title,content:title,groupId,position:todo.positionId,schedule:plan});
} else {
  await snapshotInvoke(ctx, "save_home_todo", { todo});
}
prismPage.plan = planFilters();
if (plan.startAtMs || plan.dueAtMs) prismPage.plan.offset = weekOf(dayIndex(plan.startAtMs || plan.dueAtMs))-weekOf(dayIndex(Date.now()));
prismPage.todoFormOpen = false;
prismPage.editingTodoId = "";
ctx.notice("任务已保存");
} catch (err) { fail("保存任务", err); return; }
ctx.rerender();
});
document.querySelectorAll<HTMLElement>("[data-pr-todo-toggle]").forEach((el) => {
el.addEventListener("click", async () => {
const state = ctx.getState();
const todo = state? effectiveHomeTodos(state).find((t) => t.id === el.dataset.prTodoToggle): undefined;
if (!todo) return;
try {
await snapshotInvoke(ctx, "save_home_todo", { todo: {...todo, done: true, updatedAtMs: Date.now()}});
showUndoToast(`待办「${todo.title}」已完成`, async () => {
await snapshotInvoke(ctx, "save_home_todo", { todo: {...todo, done: false, updatedAtMs: Date.now()}});
ctx.rerender();
});
} catch (err) { fail("完成待办", err);}
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-todo-delete]").forEach((el) => {
el.addEventListener("click", async () => {
const state = ctx.getState();
const todo = state? effectiveHomeTodos(state).find((t) => t.id === el.dataset.prTodoDelete): undefined;
if (!todo) return;
try {
await snapshotInvoke(ctx, "delete_home_todo", { id: todo.id});
showUndoToast(`已删除待办「${todo.title}」`, async () => {
await snapshotInvoke(ctx, "save_home_todo", { todo});
ctx.rerender();
});
} catch (err) { fail("删除待办", err);}
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-todo-move]").forEach((el) => {
el.addEventListener("click", async () => {
const state = ctx.getState();
if (!state) return;
const list = effectiveHomeTodos(state).filter((t) =>!t.done);
const idx = list.findIndex((t) => t.id === el.dataset.prTodoId);
const swap = el.dataset.prTodoMove === "up"? idx - 1: idx + 1;
if (idx < 0 || swap < 0 || swap >= list.length) return;
const ids = list.map((t) => t.id);
[ids[idx], ids[swap]] = [ids[swap], ids[idx]];
try {
await snapshotInvoke(ctx, "reorder_home_todos", { ids});
} catch (err) { fail("排序", err);}
ctx.rerender();
});
});

// ---- 工单编辑/删除/审批退回（工作台+任务中心共用） ----
document.querySelectorAll<HTMLElement>("[data-pr-wo-edit]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.editingWorkOrderId = el.dataset.prWoEdit?? "";
prismPage.todoFormOpen = false;
showEditor();
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-wo-edit-cancel]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.editingWorkOrderId = "";
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-wo-save]").forEach((el) => {
el.addEventListener("click", async () => {
const id = el.dataset.prWoSave;
const form = el.closest<HTMLElement>("[data-pr-wo-form]");
if (!id ||!form) return;
const get = (sel: string) =>
form.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(sel)?.value?? "";
try {
await snapshotInvoke(ctx, "update_work_order", {
id,
title: get("[data-wo-title]").trim() || null,
content: get("[data-wo-content]"),
position: (ctx.getState()?.workOrders?.find(o=>o.id===id)?.position || "") === get("[data-wo-position]") ? null : get("[data-wo-position]"),
status: (ctx.getState()?.workOrders?.find(o=>o.id===id)?.status === get("[data-wo-status]")) ? null : get("[data-wo-status]") || null,
schedule: readSchedule(get),
});
prismPage.editingWorkOrderId = "";
ctx.notice("工单已保存");
} catch (err) { fail("保存工单", err); return; }
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-wo-delete]").forEach((el) => {
el.addEventListener("click", async () => {
const id = el.dataset.prWoDelete;
const order = ctx.getState()?.workOrders?.find((o) => o.id === id);
if (!id ||!order) return;
try {
await snapshotInvoke(ctx, "delete_work_order", { id});
showUndoToast(`已删除工单「${order.title || order.content.slice(0, 24)}」（撤销将重建，新 id）`, async () => {
await createWorkOrderFor(ctx, {
title: order.title || order.content.slice(0, 40),
content: order.content,
groupId: order.groupId,
position: order.position?? "",
workflowMode: order.workflowMode,
schedule: order.schedule,
});
ctx.rerender();
});
} catch (err) { fail("删除工单", err);}
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-home-wo-done]").forEach((el) => {
el.addEventListener("click", async () => {
const id = el.dataset.prHomeWoDone;
if (!id) return;
try {
await snapshotInvoke(ctx, "update_work_order", { id, title: null, content: null, position: null, status: "done"});
showUndoToast("工单已完成", async () => {
await snapshotInvoke(ctx, "update_work_order", { id, title: null, content: null, position: null, status: "in_progress"});
ctx.rerender();
});
} catch (err) { fail("完成工单", err);}
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-wo-return]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.returnOrderId = el.dataset.prWoReturn?? "";
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-wo-return-cancel]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.returnOrderId = "";
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-wo-return-save]").forEach((el) => {
el.addEventListener("click", async () => {
const id = el.dataset.prWoReturnSave;
const form = el.closest<HTMLElement>("[data-pr-wo-return-form]");
const reason = form?.querySelector<HTMLTextAreaElement>("[data-wo-return-reason]")?.value.trim()?? "";
const order = ctx.getState()?.workOrders?.find((o) => o.id === id);
if (!id ||!order) return;
if (!reason) { ctx.notice("退回必须填写理由"); return;}
try {
await snapshotInvoke(ctx, "update_work_order", {
id,
title: null,
content: `${order.content}\n\n${reason}`,
position: null,
status: "paused",
});
prismPage.returnOrderId = "";
if (order.groupId) {
await snapshotInvoke(ctx, "send_group_message", {
groupId: order.groupId,
content: `「${order.title || order.content.slice(0, 30)}」已退回并暂停。理由：${reason}`,
targetMembers: null, autoChannels: null, replyToId: null,
}).catch(() => {});
}
ctx.notice("工单已退回，理由已写入工单并同步群里");
} catch (err) { fail("退回工单", err);}
ctx.rerender();
});
});

// ---- 动态编辑 ----
const saveActivityPrefs = async (next: ReturnType<typeof effectiveActivityPrefs>, toast: string) => {
const state = ctx.getState();
if (!state) return;
const prev = effectiveActivityPrefs(state);
try {
await snapshotInvoke(ctx, "save_activity_prefs", { prefs: next});
closeMenu();
showUndoToast(toast, async () => {
await snapshotInvoke(ctx, "save_activity_prefs", { prefs: prev});
ctx.rerender();
});
} catch (err) { fail("动态操作", err);}
ctx.rerender();
};
document.querySelectorAll<HTMLElement>("[data-pr-activity-hide]").forEach((el) => {
el.addEventListener("click", () => {
const state = ctx.getState();
const id = el.dataset.prActivityHide;
if (!state ||!id) return;
const prefs = effectiveActivityPrefs(state);
void saveActivityPrefs(
{...prefs, hiddenIds: [...prefs.hiddenIds, id], pinnedIds: prefs.pinnedIds.filter((x) => x!== id)},
"已删除这条动态");
});
});
document.querySelectorAll<HTMLElement>("[data-pr-activity-pin]").forEach((el) => {
el.addEventListener("click", () => {
const state = ctx.getState();
const id = el.dataset.prActivityPin;
if (!state ||!id) return;
const prefs = effectiveActivityPrefs(state);
const pinned = prefs.pinnedIds.includes(id);
void saveActivityPrefs(
{...prefs, pinnedIds: pinned? prefs.pinnedIds.filter((x) => x!== id): [id,...prefs.pinnedIds]},
pinned? "已取消置顶": "动态已置顶");
});
});
document.querySelector("[data-pr-activity-clear]")?.addEventListener("click", () => {
const state = ctx.getState();
if (!state) return;
const prefs = effectiveActivityPrefs(state);
void saveActivityPrefs({...prefs, clearedBeforeMs: Date.now(), pinnedIds: []}, "团队动态已清空");
});

// ---- 最近项目卡 ----
const saveCardPrefs = async (next: ReturnType<typeof effectiveProjectCardPrefs>, toast: string) => {
const state = ctx.getState();
if (!state) return;
const prev = effectiveProjectCardPrefs(state);
try {
await snapshotInvoke(ctx, "save_project_card_prefs", { prefs: next});
closeMenu();
showUndoToast(toast, async () => {
await snapshotInvoke(ctx, "save_project_card_prefs", { prefs: prev});
ctx.rerender();
});
} catch (err) { fail("项目卡操作", err);}
ctx.rerender();
};
document.querySelectorAll<HTMLElement>("[data-pr-project-remove]").forEach((el) => {
el.addEventListener("click", () => {
const state = ctx.getState();
const id = el.dataset.prProjectRemove;
if (!state ||!id) return;
const prefs = effectiveProjectCardPrefs(state);
void saveCardPrefs({...prefs, hiddenGroupIds: [...prefs.hiddenGroupIds, id]},
"项目卡已移除（群数据保留，可恢复）");
});
});
document.querySelectorAll<HTMLElement>("[data-pr-project-rename]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.openMenu = `project-rename:${el.dataset.prProjectRename?? ""}`;
ctx.rerender();
});
});
document.querySelector("[data-pr-project-rename-cancel]")?.addEventListener("click", () => {
closeMenu();
ctx.rerender();
});
document.querySelectorAll<HTMLElement>("[data-pr-project-rename-save]").forEach((el) => {
el.addEventListener("click", () => {
const state = ctx.getState();
const id = el.dataset.prProjectRenameSave;
const form = el.closest<HTMLElement>("[data-pr-project-form]");
const name = form?.querySelector<HTMLInputElement>("[data-project-name]")?.value.trim()?? "";
if (!state ||!id ||!name) { ctx.notice("显示名不能为空"); return;}
const prefs = effectiveProjectCardPrefs(state);
void saveCardPrefs({...prefs, customNames: {...prefs.customNames, [id]: name}},
`项目卡已改名为「${name}」（仅显示，不改群名）`);
});
});
document.querySelector("[data-pr-project-restore]")?.addEventListener("click", () => {
const state = ctx.getState();
if (!state) return;
const prefs = effectiveProjectCardPrefs(state);
void saveCardPrefs({...prefs, hiddenGroupIds: []}, "已恢复全部移除的项目卡");
});

// ---- 智能体账号注册表 ----
document.querySelectorAll<HTMLElement>("[data-pr-agent-add]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.agentFormOpen = true;
prismPage.agentFormPreset = el.dataset.prAgentAdd?? "custom";
prismPage.agentTestResult = "";
prismPage.agentNotice = "";
ctx.rerender();
});
});
document.querySelector("[data-pr-agent-form-cancel]")?.addEventListener("click", () => {
prismPage.agentFormOpen = false;
ctx.rerender();
});
const readAgentForm = () => {
const form = document.querySelector<HTMLElement>("[data-pr-agent-form]");
const get = (sel: string) =>
form?.querySelector<HTMLInputElement | HTMLSelectElement>(sel)?.value.trim()?? "";
return {
name: get("[data-agent-name]"),
kind: get("[data-agent-kind]") || "openai_api",
baseUrl: get("[data-agent-base]"),
apiKey: get("[data-agent-key]"),
model: get("[data-agent-model]"),
command: get("[data-agent-command]"),
args: get("[data-agent-args]")? get("[data-agent-args]").split(/\s+/): [],
};
};
document.querySelector("[data-pr-agent-test-form]")?.addEventListener("click", async () => {
const f = readAgentForm();
if (f.kind!== "openai_api") {
prismPage.agentTestResult = "命令行工具无法在此测试，保存后在成员派活时验证。";
ctx.rerender();
return;
}
if (!f.baseUrl) { prismPage.agentTestResult = "先填 Base URL 再测试。"; ctx.rerender(); return;}
prismPage.agentTestResult = "测试中…";
ctx.rerender();
try {
const models = await ctx.invoke<string[]>("fetch_openai_models", { baseUrl: f.baseUrl, apiKey: f.apiKey});
prismPage.agentTestResult = `连接成功，可用模型 ${models.length} 个${models.length? `：${models.slice(0, 5).join("、")}`: ""}`;
} catch (err) {
prismPage.agentTestResult = `连接失败：${String(err)}`;
}
ctx.rerender();
});
document.querySelector("[data-pr-agent-save]")?.addEventListener("click", async () => {
const f = readAgentForm();
if (!f.name) { prismPage.agentNotice = "请填名称。"; ctx.rerender(); return;}
if (f.kind === "openai_api" && (!f.baseUrl ||!f.model)) {
prismPage.agentNotice = "API 类请填 Base URL 与模型（可先测试连接拉模型列表）。";
ctx.rerender();
return;
}
if (f.kind === "local_cli" &&!f.command) {
prismPage.agentNotice = "请填写要执行的命令。";
ctx.rerender();
return;
}
try {
await snapshotInvoke(ctx, "upsert_external_agent", {
id: null,
kind: f.kind,
name: f.name,
baseUrl: f.baseUrl,
apiKey: f.apiKey,
model: f.model,
command: f.command,
args: f.args,
workdir: null,
providerPreset: prismPage.agentFormPreset === "custom"? null: prismPage.agentFormPreset,
supportsVision: false,
enableComputerUse: false,
});
prismPage.agentFormOpen = false;
prismPage.agentNotice = `智能体账号「${f.name}」已保存，可在成员编辑里绑定。`;
ctx.notice(prismPage.agentNotice);
} catch (err) {
prismPage.agentNotice = `保存失败：${String(err)}`;
}
ctx.rerender();
});
document.querySelectorAll<HTMLElement>("[data-pr-agent-test]").forEach((el) => {
el.addEventListener("click", async () => {
const ext = ctx.getState()?.externalAgents.find((e) => e.id === el.dataset.prAgentTest);
if (!ext) return;
try {
const models = await ctx.invoke<string[]>("fetch_openai_models", { baseUrl: ext.baseUrl, apiKey: ext.apiKey});
ctx.notice(`「${ext.name}」连接成功，可用模型 ${models.length} 个`);
} catch (err) {
ctx.notice(`「${ext.name}」连接失败：${String(err)}`);
}
});
});
document.querySelectorAll<HTMLElement>("[data-pr-agent-switch]").forEach((el) => {
el.addEventListener("click", async () => {
const key = parseAccountKeyId(el.dataset.prAgentSwitch?? "");
if (!key) return;
try {
await snapshotInvoke(ctx, "switch_account", { providerId: key.providerId, uuid: key.uuid});
ctx.notice("已切换默认账号");
} catch (err) { fail("切换账号", err);}
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-agent-smart-switch]").forEach((el) => {
el.addEventListener("click", async () => {
const state = ctx.getState();
const pid = el.dataset.prAgentSmartSwitch;
if (!state ||!pid) return;
const best = state.accounts
.filter((a) => a.providerId === pid && availablePrismAccount(state, a))
.sort(byRemainingQuota)[0];
if (!best) { ctx.notice("该类型暂无可用账号"); return;}
try {
await snapshotInvoke(ctx, "switch_account", { providerId: best.providerId, uuid: best.uuid});
ctx.notice(`已智能切到余量最多的「${best.alias}」`);
} catch (err) { fail("智能切号", err);}
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-agent-remove]").forEach((el) => {
el.addEventListener("click", async () => {
const key = parseAccountKeyId(el.dataset.prAgentRemove?? "");
const acc = ctx.getState()?.accounts.find((a) => key && a.providerId === key.providerId && a.uuid === key.uuid);
if (!key ||!acc) return;
try {
await snapshotInvoke(ctx, "remove_account", { providerId: key.providerId, uuid: key.uuid});
showUndoToast(`已移除账号「${acc.alias}」（隔离登录数据已清除，撤销需重新登录）`);
} catch (err) { fail("移除账号", err);}
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-ext-delete]").forEach((el) => {
el.addEventListener("click", async () => {
const id = el.dataset.prExtDelete;
const ext = ctx.getState()?.externalAgents.find((e) => e.id === id);
if (!id ||!ext) return;
try {
await snapshotInvoke(ctx, "delete_external_agent", { id});
showUndoToast(`已删除智能体「${ext.name}」`, async () => {
await snapshotInvoke(ctx, "upsert_external_agent", {
id: ext.id, kind: ext.kind, name: ext.name, baseUrl: ext.baseUrl,
apiKey: ext.apiKey, model: ext.model, command: ext.command, args: ext.args,
workdir: ext.workdir, providerPreset: ext.providerPreset?? null,
supportsVision: ext.supportsVision?? false,
enableComputerUse: ext.enableComputerUse?? false,
});
ctx.rerender();
});
} catch (err) { fail("删除智能体", err);}
ctx.rerender();
});
});

// ---- 系统页：备份/恢复/导出/日志/更新 ----
document.querySelector("[data-pr-backup-export]")?.addEventListener("click", async () => {
const includeSecrets = document.querySelector<HTMLInputElement>("#pr-backup-secrets")?.checked?? false;
try {
const json = await ctx.invoke<string>("export_full_backup", { includeSecrets});
downloadTextFile(`prism-backup-${new Date().toISOString().slice(0, 10)}.json`, json);
prismPage.systemNotice = includeSecrets
? "备份已导出（含密钥，请妥善保管、勿外发）。"
: "备份已导出（不含密钥）。";
} catch (err) {
prismPage.systemNotice = `导出备份失败：${String(err)}`;
}
ctx.rerender();
});
document.querySelector<HTMLInputElement>("[data-pr-backup-import]")?.addEventListener("change", async (ev) => {
const file = (ev.target as HTMLInputElement).files?.[0];
if (!file) return;
if (file.size > 50 * 1024 * 1024) {
prismPage.systemNotice = `备份文件 ${fmtBytes(file.size)} 超过 50MB 上限，未读入。`;
ctx.rerender();
return;
}
try {
const json = await file.text();
await snapshotInvoke(ctx, "import_backup", { json});
prismPage.systemNotice = "备份已恢复（合并恢复，本地独有数据保留）。";
ctx.notice(prismPage.systemNotice);
} catch (err) {
prismPage.systemNotice = `恢复失败：${String(err)}`;
}
ctx.rerender();
});
document.querySelectorAll<HTMLElement>("[data-pr-orders-export]").forEach((el) => {
el.addEventListener("click", () => {
const orders = ctx.getState()?.workOrders?? [];
const stamp = new Date().toISOString().slice(0, 10);
if (el.dataset.prOrdersExport === "csv") {
const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
const csv = [
"id,title,status,position,groupId,createdAt,updatedAt,content",
...orders.map((o) => [o.id, o.title, o.status, o.position?? "", o.groupId?? "",
new Date(o.createdAtMs).toISOString(), new Date(o.updatedAtMs).toISOString(), o.content]
.map((v) => cell(String(v))).join(",")),
].join("\n");
downloadTextFile(`work-orders-${stamp}.csv`, csv);
} else {
downloadTextFile(`work-orders-${stamp}.json`, JSON.stringify(orders, null, 2));
}
ctx.notice(`工单已导出（${orders.length} 条）`);
});
});
document.querySelector("[data-pr-error-log]")?.addEventListener("click", async () => {
try {
const log = await ctx.invoke<string>("export_error_log", {});
downloadTextFile(`prism-error-log-${new Date().toISOString().slice(0, 10)}.txt`, log);
prismPage.systemNotice = "错误日志已导出。";
} catch (err) {
prismPage.systemNotice = `导出错误日志失败：${String(err)}`;
}
ctx.rerender();
});
document.querySelector("[data-pr-check-update]")?.addEventListener("click", async () => {
try {
const r = await ctx.invoke<{ hasUpdate?: boolean; latestVersion?: string; currentVersion?: string}>(
"check_for_updates", {});
prismPage.systemNotice = r?.hasUpdate
? `发现新版本 ${r.latestVersion?? ""}（当前 ${r.currentVersion?? ""}），请到你的 Fork 仓库发布页下载更新。`
: `已是最新版本（当前 ${r?.currentVersion?? ""}，更新源为你的 Fork）。`;
} catch (err) {
prismPage.systemNotice = `检查更新失败：${String(err)}（更新源指向你的 Fork，网络/发布未就绪时会出现此提示）`;
}
ctx.rerender();
});

// ---- 日历日程 ----
document.querySelectorAll<HTMLElement>("[data-pr-cal-add]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.calendarFormOpen = true;
prismPage.editingCalendarId = "";
ctx.rerender();
});
});
document.querySelectorAll<HTMLElement>("[data-pr-cal-edit]").forEach((el) => {
el.addEventListener("click", () => {
prismPage.editingCalendarId = el.dataset.prCalEdit?? "";
prismPage.calendarFormOpen = true;
ctx.rerender();
});
});
document.querySelector("[data-pr-cal-cancel]")?.addEventListener("click", () => {
prismPage.calendarFormOpen = false;
prismPage.editingCalendarId = "";
ctx.rerender();
});
document.querySelector("[data-pr-cal-save]")?.addEventListener("click", async () => {
const form = document.querySelector<HTMLElement>("[data-pr-cal-form]");
if (!form) return;
const get = (sel: string) =>
form.querySelector<HTMLInputElement | HTMLSelectElement>(sel)?.value?? "";
const title = get("[data-cal-title]").trim();
if (!title) { ctx.notice("请填日程标题"); return;}
const startAtMs = new Date(get("[data-cal-start]")).getTime() || Date.now();
const event: CalendarEvent = {
id: prismPage.editingCalendarId || `cal-${Date.now().toString(36)}`,
title,
startAtMs,
endAtMs: new Date(get("[data-cal-end]")).getTime() || startAtMs + 3600_000,
note: get("[data-cal-note]").trim(),
positionId: get("[data-cal-position]"),
remindBeforeMins: Math.max(0, Number(get("[data-cal-remind]")) || 0),
};
try {
await snapshotInvoke(ctx, "save_calendar_event", { event});
prismPage.calendarFormOpen = false;
prismPage.editingCalendarId = "";
ctx.notice("日程已保存，到期进通知中心提醒");
} catch (err) { fail("保存日程", err);}
ctx.rerender();
});
document.querySelectorAll<HTMLElement>("[data-pr-cal-delete]").forEach((el) => {
el.addEventListener("click", async () => {
const id = el.dataset.prCalDelete;
const event = ctx.getState()?.calendarEvents?.find((e) => e.id === id);
if (!id ||!event) return;
try {
await snapshotInvoke(ctx, "delete_calendar_event", { id});
showUndoToast(`已删除日程「${event.title}」`, async () => {
await snapshotInvoke(ctx, "save_calendar_event", { event});
ctx.rerender();
});
} catch (err) { fail("删除日程", err);}
ctx.rerender();
});
});

// ---- 群文件上传/删除 ----
document.querySelectorAll<HTMLElement>("[data-pr-group-drop]").forEach(zone => {
  zone.addEventListener("dragover", ev=>ev.preventDefault());
  zone.addEventListener("drop", ev=>{
    ev.preventDefault();
    const state=ctx.getState(), group=zone.dataset.prGroupDrop;
    if (!group || !state || !teamPerms(state).canWrite || activeFileSends.has(group)) return;
    void ctx.appendFiles(Array.from(ev.dataTransfer?.files ?? []), uploads, "assets-"+group);
  });
});
document.querySelectorAll<HTMLButtonElement>("[data-pr-send-files]").forEach(button => {
  button.addEventListener("click", async () => {
    const groupId=button.dataset.prSendFiles!;
    const store=uploads, key="assets-"+groupId;
    const files=store[key] ?? [];
    if (!files.length || activeFileSends.has(groupId)) return;
    activeFileSends.add(groupId);
    button.disabled=true;
    try {
      const attachments=await ctx.prepareUploads(files);
      const state=ctx.getState();
      if (store!==uploads || !state || !teamPerms(state).canWrite ||
        !state.groupChats.some(g=>g.id===groupId) ||
        document.querySelector<HTMLElement>("[data-pr-group-drop]")?.dataset.prGroupDrop!==groupId) {
        ctx.notice("群聊或操作人已变更，取消上传"); return;
      }
      await snapshotInvoke(ctx,"send_group_message",{
        groupId,content:files.map(f=>f.name).join("、"),attachments,
        targetMembers:null,autoChannels:null,replyToId:null,
      });
      delete store[key];
      prismPage.groupFiles=null;
      ctx.notice("已提交群文件，请在原群查看发送状态");
    } catch(err) { fail("上传文件",err); }
    finally { activeFileSends.delete(groupId);ctx.rerender(); }
  });
});
document.querySelectorAll<HTMLElement>("[data-pr-group-file-delete]").forEach((el) => {
el.addEventListener("click", async () => {
const groupId = el.dataset.prGroupId;
const msgId = el.dataset.prGroupFileDelete;
if (!groupId ||!msgId) return;
try {
await snapshotInvoke(ctx, "delete_group_file", { groupId, msgId});
prismPage.groupFiles = null;
showUndoToast("群文件已删除（后端删除不可撤销，如需保留请重新上传）");
} catch (err) { fail("删除群文件", err);}
ctx.rerender();
});
});

  document.querySelector("[data-prism-team-audit-export]")?.addEventListener("click", async () => {
    if (prismPage.teamBusy) return;
    prismPage.teamBusy = true;
    ctx.rerender();
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    try {
      const result = await ctx.invoke<unknown>("team_export_audit", {});
      const text = typeof result === "string" && result.trim()
        ? result
        : JSON.stringify(result ?? [], null, 2);
      downloadTextFile(`team-audit-${stamp}.json`, text);
      prismPage.teamNotice = "审计日志已导出为 JSON 文件。";
    } catch (err) {
      const st = ctx.getState();
      const local = st ? normTeamAudit(st) : [];
      if (local.length) {
        downloadTextFile(`team-audit-${stamp}.json`, JSON.stringify(local, null, 2));
        prismPage.teamNotice = `后端导出不可用（${String(err)}），已导出本机快照中的 ${local.length} 条审计记录。`;
      } else {
        prismPage.teamNotice = `导出审计失败：${String(err)}`;
      }
    } finally {
      prismPage.teamBusy = false;
      ctx.rerender();
    }
  });
}
