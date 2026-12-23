// 折光团队 Top3+四项前端模块：角色/群组模板/岗位方法/工单板/工具注册表/网关上游/防串号。
// 数据来源 prism-brain feat/v04-cognition-runtime；方法 78 项由 methods-ref.tsv 生成（勿手改数组）。
// 渲染贴合 main.ts 现有 modal/skill-card/mini-btn 模式；事件在 bindPrismEvents 内统一委托绑定。
import { personaConfigFor, validatePersonaConfigInput, validatePersonaConfigReadback } from "./prism-team-v2";
import { shhTracesForWorkOrder, validShhTraceLedger, SHH_TRACE_OUTCOME_LABEL, type ShhTraceLedger } from "./prism-shh-trace-ledger";
import { prismOwnerKey } from "./prism-ui";
import type {
  AccountKey,
  AccountRecord,
  ActivityPrefs,
  GatewayUpstream,
  GroupChatRecord,
  GroupMemberRole,
  HomeTodo,
  ManagerSnapshot,
  PrismMember,
  ProjectCardPrefs,
  RoleMethod,
  RunRegistryToolResult,
  TeamPosition,
  TeamRole,
  TeamRoleSlot,
  TeamTemplate,
  ToolKind,
  ToolRegistryEntry,
  WorkOrder,
  WorkOrderStatus,
} from "./types";
import {
  approvalReceiptEventsFromRecords,
  approvalRevokeEventsFromRecords,
  hiveTaskEventDeviceId,
  hiveTaskProjectionSummary,
  lifecycleKindForWorkOrderTransition,
  queueHiveTaskEventsAndSync,
  workOrderLifecycleEventFromOrder,
} from "./prism-hive-task-events";
import { renderMuseInterconnectCompact } from "./prism-muse-interconnect";

export function prismEsc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------------- 角色 / 群组模板（契约固定命名） ----------------
export const PRISM_ROLES: TeamRoleSlot[] = [
  { roleId: "lead", name: "林岚", title: "部门总监" },
  { roleId: "audit", name: "沈砚", title: "独立主审" },
  { roleId: "copy", name: "南乔", title: "策略文案" },
  { roleId: "social", name: "陆遥", title: "研究增长" },
  { roleId: "red", name: "阿禾", title: "小红书编辑" },
  { roleId: "visual", name: "许墨", title: "视觉设计" },
  { roleId: "film", name: "江屿", title: "影视导演" },
  { roleId: "edit", name: "苏弦", title: "剪辑声音" },
  { roleId: "product", name: "程一", title: "产品体验" },
  { roleId: "motion", name: "明川", title: "动效演示" },
];

function slots(ids: string[]): TeamRoleSlot[] {
  return ids
    .map((id) => PRISM_ROLES.find((r) => r.roleId === id))
    .filter((r): r is TeamRoleSlot => Boolean(r))
    .map((r) => ({ ...r }));
}

export const PRISM_DEFAULT_TEAM_TEMPLATES: TeamTemplate[] = [
  { id: "prism-tpl-director-office", name: "总监办公室", roles: slots(["lead", "social", "copy", "visual", "product", "audit"]), workflowMode: "commander", createdAtMs: 0, updatedAtMs: 0 },
  { id: "prism-tpl-content-growth", name: "内容与增长", roles: slots(["lead", "social", "copy", "red", "visual", "audit"]), workflowMode: "commander", createdAtMs: 0, updatedAtMs: 0 },
  { id: "prism-tpl-film", name: "影像制作", roles: slots(["lead", "film", "edit", "copy", "visual", "audit"]), workflowMode: "commander", createdAtMs: 0, updatedAtMs: 0 },
  { id: "prism-tpl-product-demo", name: "产品与演示", roles: slots(["lead", "product", "motion", "visual", "copy", "audit"]), workflowMode: "commander", createdAtMs: 0, updatedAtMs: 0 },
];

export function prismRoleLabel(slot: TeamRoleSlot): string {
  const clean = (v: string) =>
    stripSystemMarks(v).replace(/[\[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 64) || "成员";
  return `${clean(slot.name)} · ${clean(slot.title)} [prism-role:${slot.roleId}]`;
}

export interface PrismRoleLabel {
  roleId: string;
  name: string;
  title: string;
  temporary: boolean;
}

/**
 * 系统角色标签精确匹配（R2-F01 防伪）：只认系统写入的完整格式
 * 「名称 · 职位 [prism-role:id]」或带「（临时）」后缀，子串/任意位置出现不算。
 * 名称/职位不得含方括号或换行（成员名保存时已剥离系统标记）。
 */
export function parsePrismRoleLabel(role: string | null | undefined): PrismRoleLabel | null {
  const m = /^([^\[\]\n·]{1,64}) · ([^\[\]\n]{1,64}) \[prism-role:([a-z0-9_-]{1,64})\](（临时）)?$/.exec(
    (role ?? "").trim()
  );
  if (!m) return null;
  return { name: m[1].trim(), title: m[2].trim(), roleId: m[3], temporary: Boolean(m[4]) };
}

/** Use the same group-scoped role labels as the dispatcher. */
export function withGroupRoles<T extends { key: AccountKey; alias: string }>(
  group: GroupChatRecord | undefined, members: T[]
): T[] {
  const out = [...members];
  for (const row of group?.memberRoles ?? []) {
    const label = parsePrismRoleLabel(row.role);
    if (!label) continue;
    const entry = members.find(m => m.key.providerId === row.member.providerId && m.key.uuid === row.member.uuid);
    if (!entry) continue;
    for (const alias of [label.name, label.title]) {
      if (alias && !out.some(m => m.alias.toLowerCase() === alias.toLowerCase())) out.push({...entry, alias});
    }
  }
  return out;
}

export function parsePrismRoleId(role: string | null | undefined): string | null {
  return parsePrismRoleLabel(role)?.roleId ?? null;
}

/** 剥离 bidi/零宽控制符（Trojan Source 式视觉重排防护，R2-F07）。 */
export function stripBidiControls(text: string): string {
  return (text ?? "").replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u00ad]/g, "");
}

/**
 * 中和系统标记（R2-F01）：AI 消息沉淀、笔记、成员名等自由文本进入
 * sharedContext / 角色标签前，把系统标记的左括号换成全角，原文可读但不生效。
 */
export function stripSystemMarks(text: string): string {
  return stripBidiControls(text ?? "")
    .replace(/\[(prism-(?:role|temp|template|auto-team(?:-protocol|-done)?)(?::[^\]]*)?)\]/g, "［$1］")
    .replace(/\[(auto-team|recruit|dismiss-team)(?::[^\]]*)?\]/g, "［$1］");
}

const SYSTEM_MARK_LINE_RE =
  /^(?:\[prism-auto-team-protocol v\d+\]|\[(?:prism-(?:temp|template|auto-team(?::paused)?|auto-team-done)(?::[^\]]*)?)\])/;

/**
 * 群知识弹窗保存 sharedContext 时的防伪（R2-F01）：原有系统标记行原样保留
 * （暂停/临时/模板/done/协议不被编辑误删），新写入的系统标记一律中和，
 * 自由文本编辑不能伪造 temp/template/paused/done。
 */
export function sanitizeSharedContextEdit(original: string, edited: string): string {
  const kept = new Map<string, number>();
  for (const line of (original ?? "").split("\n")) {
    if (SYSTEM_MARK_LINE_RE.test(line.trim())) kept.set(line, (kept.get(line) ?? 0) + 1);
  }
  return (edited ?? "")
    .split("\n")
    .map((line) => {
      // 只处理含系统标记的行；协议正文里的标记示例等普通文本原样保留
      if (!/\[prism-(?:role|temp|template|auto-team)/.test(line)) return line;
      const n = kept.get(line) ?? 0;
      if (n > 0 && SYSTEM_MARK_LINE_RE.test(line.trim())) {
        kept.set(line, n - 1);
        return line;
      }
      return stripSystemMarks(line);
    })
    .join("\n");
}

/** 角色文本编辑防伪：与原值完全一致才保留系统标签，改动后剥离 [prism-role:*]。 */
export function sanitizeRoleTextEdit(original: string, edited: string): string {
  const next = (edited ?? "").trim();
  if (next === (original ?? "").trim() && parsePrismRoleLabel(next)) return next;
  return stripSystemMarks(next).replace(/\s+/g, " ").trim();
}

export function effectiveTeamTemplates(state: ManagerSnapshot): TeamTemplate[] {
  const list = state.teamTemplates ?? [];
  const base = list.length > 0 ? list : PRISM_DEFAULT_TEAM_TEMPLATES;
  // 模板 slots 用有效成员名/岗位文案（成员改名后同步）；roleId 不变，防串号/方法注入错位。
  const members = effectivePrismMembers(state);
  return base.map((tpl) => ({
    ...tpl,
    roles: tpl.roles.map((slot) => {
      const m = members.find((x) => memberRoleId(x) === slot.roleId);
      return m ? { roleId: slot.roleId, name: m.name, title: m.title } : slot;
    }),
  }));
}

export function effectiveRoleMethods(state: ManagerSnapshot): RoleMethod[] {
  const list = state.roleMethods ?? [];
  return list.length > 0 ? list : PRISM_ROLE_METHODS;
}

// ---------------- 岗位（权限第二维：角色档位 × 岗位；后端缺失时预置兜底） ----------------
export const TEAM_POSITION_PRESETS: TeamPosition[] = [
  { id: "director", name: "部门总监", tools: [], orderTypes: [], canApprove: true, canDispatch: true },
  { id: "reviewer", name: "独立主审", tools: [], orderTypes: [], canApprove: true, canDispatch: false },
  { id: "copy", name: "策略文案", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "growth", name: "研究增长", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "xhs", name: "小红书编辑", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "visual", name: "视觉设计", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "film", name: "影视导演", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "edit", name: "剪辑与声音", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "product", name: "产品体验", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "ops-executor", name: "运营执行", tools: [], orderTypes: ["collect", "publish", "reply", "schedule"], canApprove: false, canDispatch: false },
  { id: "motion", name: "动效演示", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
];

/** 折光命名角色 roleId -> 岗位 id */
export const PRISM_ROLE_TO_POSITION: Record<string, string> = {
  lead: "director", audit: "reviewer", copy: "copy", social: "growth", red: "xhs",
  visual: "visual", film: "film", edit: "edit", product: "product", motion: "motion",
};

function normStrArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && Boolean(x)) : [];
}

export function effectiveTeamPositions(state: ManagerSnapshot): TeamPosition[] {
  const raw = Array.isArray(state.teamPositions) ? state.teamPositions : [];
  const list = raw
    .filter((x) => x && typeof x.id === "string" && x.id)
    .map((x) => {
      const preset = TEAM_POSITION_PRESETS.find((p) => p.id === x.id);
      return {
        id: x.id,
        name: typeof x.name === "string" && x.name.trim() ? x.name : preset?.name ?? x.id,
        tools: normStrArr(x.tools),
        orderTypes: normStrArr(x.orderTypes),
        canApprove: typeof x.canApprove === "boolean" ? x.canApprove : preset?.canApprove ?? false,
        canDispatch: typeof x.canDispatch === "boolean" ? x.canDispatch : preset?.canDispatch ?? true,
      };
    });
  return list.length > 0 ? list : TEAM_POSITION_PRESETS;
}

export function teamPositionName(state: ManagerSnapshot, id: string): string {
  return effectiveTeamPositions(state).find((p) => p.id === id)?.name
    ?? TEAM_POSITION_PRESETS.find((p) => p.id === id)?.name
    ?? id;
}

export interface TeamGate {
  teamMode: boolean;
  role: TeamRole | null;
  positions: string[];
  canAdmin: boolean;
  canWrite: boolean;
  canApprove: boolean; // 总监/主审岗位（或管理员/单人）显示审结入口
  canDispatch: boolean; // 岗位 canDispatch 维度
}

/** 两维权限判定（单人模式全开不变；团队未登录全关；岗位为空不额外限制派活）。 */
export function teamGate(state: ManagerSnapshot): TeamGate {
  const teamMode = state.settings?.teamModeEnabled === true;
  if (!teamMode) {
    return { teamMode: false, role: null, positions: [], canAdmin: true, canWrite: true, canApprove: true, canDispatch: true };
  }
  const raw = state.teamSession as { username?: unknown; role?: unknown; positions?: unknown } | null | undefined;
  if (!raw || typeof raw.username !== "string" || !raw.username.trim()) {
    return { teamMode: true, role: null, positions: [], canAdmin: false, canWrite: false, canApprove: false, canDispatch: false };
  }
  const role: TeamRole = raw.role === "admin" || raw.role === "member" ? raw.role : "readonly";
  const positions = normStrArr(raw.positions);
  const defs = effectiveTeamPositions(state).filter((p) => positions.includes(p.id));
  const canWrite = role !== "readonly";
  return {
    teamMode: true,
    role,
    positions,
    canAdmin: role === "admin",
    canWrite,
    canApprove: canWrite && (role === "admin" || defs.some((p) => p.canApprove)),
    canDispatch: canWrite && (role === "admin" || defs.length === 0 || defs.some((p) => p.canDispatch)),
  };
}

/** 工具可见性：allowedPositions 空=全员；管理员/单人全见；其余需岗位命中。 */
export function toolVisibleToSession(state: ManagerSnapshot, tool: ToolRegistryEntry): boolean {
  const gate = teamGate(state);
  if (gate.canAdmin) return true;
  const allowed = normStrArr(tool.allowedPositions);
  if (allowed.length === 0) return true;
  return allowed.some((id) => gate.positions.includes(id));
}

/** 工单岗位：显式 position/orderType 优先，其次按内容中的岗位名/折光角色名推断。 */
export function workOrderPositionId(state: ManagerSnapshot, order: WorkOrder): string {
  const positions = effectiveTeamPositions(state);
  const explicit = (order.position ?? "").trim();
  if (explicit) {
    const hit = positions.find((p) => p.id === explicit || p.name === explicit);
    if (hit) return hit.id;
  }
  const orderType = (order.orderType ?? "").trim();
  if (orderType) {
    const hit = positions.find((p) => p.orderTypes.includes(orderType));
    if (hit) return hit.id;
  }
  const text = `${order.title ?? ""} ${order.content ?? ""}`;
  for (const role of PRISM_ROLES) {
    if (text.includes(`@${role.name}`) || text.includes(role.title)) {
      return PRISM_ROLE_TO_POSITION[role.roleId] ?? "";
    }
  }
  const byName = positions.find((p) => text.includes(p.name));
  return byName?.id ?? "";
}


// ---------------- AI 成员库（可编辑；为空时 PRISM_ROLES 兜底） ----------------
function normAccountKey(v: unknown): AccountKey | null {
if (!v || typeof v!== "object") return null;
const o = v as Record<string, unknown>;
return typeof o.providerId === "string" && typeof o.uuid === "string" && o.uuid
? { providerId: o.providerId, uuid: o.uuid}
: null;
}

export function effectivePrismMembers(state: ManagerSnapshot): PrismMember[] {
const raw = Array.isArray(state.prismMembers)? state.prismMembers: [];
const list = raw
.filter((m) => m && typeof m.id === "string" && m.id && typeof m.name === "string" && m.name.trim())
.map((m) => ({
id: m.id,
name: m.name.trim(),
title: typeof m.title === "string" && m.title.trim()? m.title.trim(): teamPositionName(state, m.positionId?? ""),
positionId: typeof m.positionId === "string" && m.positionId? m.positionId: PRISM_ROLE_TO_POSITION[m.id]?? "",
avatarChar: typeof m.avatarChar === "string" && m.avatarChar.trim()
? Array.from(m.avatarChar.trim())[0]
: Array.from(m.name.trim())[0]?? "成",
account: normAccountKey(m.account),
methodEnabled: m.methodEnabled!== false,
createdAtMs: Number(m.createdAtMs) || 0,
updatedAtMs: Number(m.updatedAtMs) || 0,
}));
if (list.length > 0) return list;
return PRISM_ROLES.map((r) => ({
id: r.roleId,
name: r.name,
title: r.title,
positionId: PRISM_ROLE_TO_POSITION[r.roleId]?? "",
avatarChar: Array.from(r.name)[0]?? "成",
account: null,
methodEnabled: true,
createdAtMs: 0,
updatedAtMs: 0,
}));
}

/** 成员对应的折光角色 id（[prism-role:id] 标记，防串号/方法注入）：已知角色 id 优先，其次按岗位反查。 */
export function memberRoleId(member: PrismMember): string {
if (PRISM_ROLES.some((r) => r.roleId === member.id)) return member.id;
const hit = Object.entries(PRISM_ROLE_TO_POSITION).find(([, pos]) => pos === member.positionId);
return hit? hit[0]: member.id.replace(/[^a-z0-9_-]/gi, "-").toLowerCase() || "member";
}

export function memberSlot(member: PrismMember): TeamRoleSlot {
return { roleId: memberRoleId(member), name: member.name, title: member.title};
}

export function leadMember(state: ManagerSnapshot): PrismMember {
const members = effectivePrismMembers(state);
return members.find((m) => memberRoleId(m) === "lead")
?? members.find((m) => m.positionId === "director")
?? members[0];
}

export function memberForPosition(state: ManagerSnapshot, positionId: string): PrismMember | undefined {
return effectivePrismMembers(state).find((m) => m.positionId === positionId);
}

/** 岗位 -> 成员；成员库没有该岗位（如运营执行）时合成占位成员，保证开团组合完整。 */
export function memberOrSynthetic(state: ManagerSnapshot, positionId: string): PrismMember {
const hit = memberForPosition(state, positionId);
if (hit) return hit;
const posName = teamPositionName(state, positionId);
const roleId = Object.entries(PRISM_ROLE_TO_POSITION).find(([, p]) => p === positionId)?.[0]?? positionId;
return {
id: roleId,
name: posName,
title: posName,
positionId,
avatarChar: Array.from(posName)[0]?? "成",
account: null,
methodEnabled: true,
createdAtMs: 0,
updatedAtMs: 0,
};
}

// ---------------- 偏好归一化（动态 / 项目卡 / 手动待办） ----------------
export function effectiveActivityPrefs(state: ManagerSnapshot): ActivityPrefs {
const p = state.activityPrefs;
return {
hiddenIds: normStrArr(p?.hiddenIds),
pinnedIds: normStrArr(p?.pinnedIds),
clearedBeforeMs: Number(p?.clearedBeforeMs) || 0,
};
}

export function effectiveProjectCardPrefs(state: ManagerSnapshot): ProjectCardPrefs {
const p = state.projectCardPrefs;
const customNames: Record<string, string> = {};
if (p?.customNames && typeof p.customNames === "object") {
for (const [k, v] of Object.entries(p.customNames)) {
if (typeof v === "string" && v.trim()) customNames[k] = v;
}
}
return { hiddenGroupIds: normStrArr(p?.hiddenGroupIds), customNames, order: normStrArr(p?.order)};
}

export function effectiveHomeTodos(state: ManagerSnapshot): HomeTodo[] {
const raw = Array.isArray(state.homeTodos)? state.homeTodos: [];
return raw
.filter((t) => t && typeof t.id === "string" && t.id && typeof t.title === "string")
.map((t, i) => ({
id: t.id,
title: t.title,
startAtMs: Number(t.startAtMs) || 0,
priority: t.priority ?? null,
dueAtMs: Number(t.dueAtMs) || 0,
positionId: typeof t.positionId === "string"? t.positionId: "",
done: t.done === true,
sortOrder: Number.isFinite(Number(t.sortOrder))? Number(t.sortOrder): i,
createdAtMs: Number(t.createdAtMs) || 0,
updatedAtMs: Number(t.updatedAtMs) || 0,
}))
.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAtMs - b.createdAtMs);
}

// ---------------- 命令调用（返回 snapshot；防御合并照 teamInvoke 模式） ----------------
export interface SnapshotCtx {
invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
getState(): ManagerSnapshot | null;
setState(s: ManagerSnapshot): void;
}

export function isSnapshotLike(v: unknown): v is ManagerSnapshot {
if (!v || typeof v!== "object") return false;
const o = v as Record<string, unknown>;
return Boolean(o.settings && typeof o.settings === "object" && Array.isArray(o.groupChats));
}

/** invoke 后 setState；后端若只回局部数据（数组/对象），按命令防御合并进当前快照，不丢状态。 */
export async function snapshotInvoke(
ctx: SnapshotCtx,
cmd: string,
args: Record<string, unknown> = {}
): Promise<unknown> {
const watchedOrderId = cmd === "update_work_order" && typeof args.id === "string" ? args.id : "";
const beforeStatus = watchedOrderId ? ctx.getState()?.workOrders?.find((item) => item.id === watchedOrderId)?.status : undefined;
const result = await ctx.invoke<unknown>(cmd, args);
if (isSnapshotLike(result)) {
ctx.setState(result);
queueApprovalTaskEventsFromSnapshot(ctx, result);
if (watchedOrderId) queueWorkOrderLifecycleEventAfterUpdate(ctx, watchedOrderId, beforeStatus);
return result;
}
const cur = ctx.getState();
if (cur && result!== undefined && result!== null) {
if (Array.isArray(result)) {
if (cmd.includes("prism_member")) ctx.setState({...cur, prismMembers: result as PrismMember[]});
else if (cmd.includes("home_todo")) ctx.setState({...cur, homeTodos: result as HomeTodo[]});
else if (cmd.includes("work_order")) ctx.setState({...cur, workOrders: result as WorkOrder[]});
else if (cmd.includes("group_chat")) ctx.setState({...cur, groupChats: result as GroupChatRecord[]});
} else if (typeof result === "object") {
if (cmd === "save_activity_prefs") ctx.setState({...cur, activityPrefs: result as ActivityPrefs});
else if (cmd === "save_project_card_prefs") ctx.setState({...cur, projectCardPrefs: result as ProjectCardPrefs});
}
}
if (watchedOrderId) queueWorkOrderLifecycleEventAfterUpdate(ctx, watchedOrderId, beforeStatus);
return result;
}

function queueApprovalTaskEventsFromSnapshot(ctx: SnapshotCtx, state: ManagerSnapshot): void {
const events = [
...approvalReceiptEventsFromRecords(state.approvalActions ?? []),
...approvalRevokeEventsFromRecords(state.approvalEvents ?? []),
];
if (events.length) queueHiveTaskEventsAndSync(ctx, events);
}

function queueWorkOrderLifecycleEventAfterUpdate(ctx: SnapshotCtx, id: string, beforeStatus: WorkOrderStatus | undefined): void {
const state = ctx.getState();
const order = state?.workOrders?.find((item) => item.id === id);
const kind = lifecycleKindForWorkOrderTransition(beforeStatus, order?.status);
if (!state || !order || !kind) return;
queueHiveTaskEventsAndSync(ctx, [workOrderLifecycleEventFromOrder(order, kind, hiveTaskEventDeviceId(state))], { force: true });
}

// ---------------- 撤销 Toast（替代确认框：删除直接执行，5 秒内可撤销） ----------------
let toastTimer: number | undefined;
export function showUndoToast(message: string, onUndo?: () => void | Promise<void>): void {
document.querySelector(".pr-undo-toast")?.remove();
if (toastTimer) window.clearTimeout(toastTimer);
const el = document.createElement("div");
el.className = "pr-undo-toast";
el.setAttribute("role", "status");
const text = document.createElement("span");
text.className = "pr-undo-toast-text";
text.textContent = message;
el.appendChild(text);
if (onUndo) {
const btn = document.createElement("button");
btn.type = "button";
btn.className = "pr-undo-toast-btn";
btn.textContent = "撤销";
btn.addEventListener("click", () => {
el.remove();
if (toastTimer) window.clearTimeout(toastTimer);
void Promise.resolve(onUndo()).catch((err) => showUndoToast(`撤销失败：${String(err)}`));
});
el.appendChild(btn);
}
const close = document.createElement("button");
close.type = "button";
close.className = "pr-undo-toast-close";
close.textContent = "×";
close.title = "关闭";
close.addEventListener("click", () => el.remove());
el.appendChild(close);
document.body.appendChild(el);
toastTimer = window.setTimeout(() => el.remove(), 5000);
}

// ---------------- 需求分析（总入口自动开团选岗，关键词规则） ----------------
export interface RequirementAnalysis {
vague: boolean;
question: string; // 模糊时总监追问一句
positionIds: string[]; // 含 director 在首、reviewer 按规模收尾
summary: string;
groupName: string;
}

const REQUIREMENT_RULES: Array<{ keywords: string[]; positions: string[]}> = [
{ keywords: ["视频", "短片", "短视频", "影片", "拍摄", "vlog", "抖音视频"], positions: ["film", "edit", "copy", "visual"]},
{ keywords: ["小红书", "笔记", "种草"], positions: ["xhs", "copy", "visual"]},
{ keywords: ["运营", "活动", "社群", "私域", "团购"], positions: ["growth", "copy", "ops-executor"]},
{ keywords: ["营销", "推广", "投流", "广告", "品牌"], positions: ["copy", "growth", "visual"]},
{ keywords: ["产品", "演示", "ui", "界面", "原型", "官网", "网站", "小程序"], positions: ["product", "motion", "visual"]},
{ keywords: ["文案", "脚本", "稿子", "口播", "标题"], positions: ["copy"]},
{ keywords: ["研究", "复盘", "数据", "调研", "分析", "对标"], positions: ["growth"]},
{ keywords: ["图片", "海报", "封面", "设计", "视觉"], positions: ["visual", "copy"]},
{ keywords: ["剪辑", "字幕", "配音"], positions: ["edit"]},
];
const VAGUE_PHRASES = ["做个东西", "帮我弄一下", "弄一下", "帮我做", "随便", "你看着办", "搞一下", "处理一下", "帮帮忙", "有个想法"];

export function analyzeRequirement(text: string, leadName = "林岚"): RequirementAnalysis {
const raw = text.trim();
const lower = raw.toLowerCase();
const hitPositions: string[] = [];
for (const rule of REQUIREMENT_RULES) {
if (rule.keywords.some((k) => lower.includes(k))) {
for (const p of rule.positions) if (!hitPositions.includes(p)) hitPositions.push(p);
}
}
const vagueOnly = VAGUE_PHRASES.some((p) => raw === p || raw === `${p}。` || raw === `${p}！`);
const vague = raw.length < 8 || (vagueOnly && hitPositions.length === 0);
const summary = raw.replace(/\s+/g, " ").slice(0, 60);
if (vague) {
return {
vague: true,
question: `${leadName}：想做成什么样？补一句目标和形式（比如「给新品做一条 30 秒短视频」），我立刻组队开工。`,
positionIds: [],
summary,
groupName: "",
};
}
const specialty = hitPositions.length? hitPositions: ["copy"];
const positionIds = ["director",...specialty];
// 总监+主审收尾按规模：专长岗 ≥2 或默认组合时加主审；单专长小活不加，减员快跑。
if (specialty.length >= 2 || hitPositions.length === 0) positionIds.push("reviewer");
const groupName = (summary.split(/[，。；：,.!！?？\n]/)[0] || "新项目").slice(0, 24) || "新项目";
return { vague: false, question: "", positionIds, summary, groupName};
}

// ---------------- 绑号（按额度排序；成员绑定账号优先；已在群账号排除） ----------------
export interface BoundSlot {
member: PrismMember;
slot: TeamRoleSlot;
account: AccountKey;
}
export interface BindResult {
bound: BoundSlot[];
unbound: PrismMember[];
notes: string[];
}

export function accountKeyId(k: AccountKey): string {
return `${k.providerId}:${k.uuid}`;
}

// The snapshot reports remaining plan capacity, while the detail fields
// report usage. A weekly/monthly cap is a limit, never a top-up.
export function prismQuota(a: AccountRecord) {
  const d = a.quotaDetail;
  const isCap = /月|周|monthly|weekly/i.test(d?.extraLabel ?? "");
  const left = (used: number) => Math.max(0, Math.min(100, 100 - used));
  const plan = /用尽|DEPLETED/i.test(d?.planValue || a.quotaText || "") ? 0
    : d?.planUsedPercent != null ? left(d.planUsedPercent) : a.quotaPercent ?? null;
  const other = /用尽|DEPLETED|剩余\s*0(\s|个|口|$)/i.test(d?.extraValue ?? "") ? 0
    : d?.extraUsedPercent != null ? left(d.extraUsedPercent) : null;
  const extra = !isCap && plan === 0 && (other != null ? other > 0 : Boolean(d?.extraValue));
  const remaining = extra ? other : isCap && other != null ? Math.min(plan ?? 100, other) : plan;
  const low = remaining != null && remaining <= 15;
  const label = remaining == null ? (extra ? "使用额外额度" : "额度未知")
    : `${extra ? "额外" : ""}剩余 ${Math.round(remaining)}%`;
  return { remaining, extra, low, label };
}

export function availablePrismAccount(state: ManagerSnapshot, a: AccountRecord): boolean {
  return a.authState === "authenticated" && prismQuota(a).remaining !== 0 &&
    (a.cookieExpiresAtMs == null || a.cookieExpiresAtMs > Date.now()) &&
    (!state.providers || state.providers.some((p) => p.id === a.providerId && p.enabled)) &&
    !state.accountErrors?.some((e) => accountKeyId(e) === accountKeyId(a) && e.message.trim());
}

export function byRemainingQuota(a: AccountRecord, b: AccountRecord): number {
  const x = prismQuota(a);
  const y = prismQuota(b);
  return Number(x.extra) - Number(y.extra) || (y.remaining ?? 50) - (x.remaining ?? 50);
}

// Direct chat opens the provider's conversation. Never implicitly run a CLI or
// charge an API, change a saved binding, or persist derived account assignments.
export function directMemberRoutes(state: ManagerSnapshot) {
  const routes = new Map<string, { account: AccountKey; shared: boolean }>();
  const gate = teamGate(state);
  if (!gate.canDispatch) return routes;
  const members = effectivePrismMembers(state);
  const pool = gate.canAdmin ? state.accounts.filter((a) =>
    (a.providerId === "dot" || a.providerId === "muse") && availablePrismAccount(state, a)
  ).sort((a, b) => Number(prismQuota(a).extra) - Number(prismQuota(b).extra)
    || Number(b.providerId === "dot") - Number(a.providerId === "dot")
    || a.createdAtMs - b.createdAtMs || a.uuid.localeCompare(b.uuid)) : [];
  const used = new Map<string, number>();
  const assign = (member: PrismMember, key: AccountKey) => {
    const id = accountKeyId(key);
    used.set(id, (used.get(id) ?? 0) + 1);
    routes.set(member.id, { account: { providerId: key.providerId, uuid: key.uuid }, shared: false });
  };
  for (const member of members) {
    if (member.account) assign(member, member.account);
  }
  for (const member of members) {
    if (member.account || !pool.length) continue;
    const count = (a: AccountRecord) => used.get(accountKeyId(a)) ?? 0;
    const next = pool.reduce((a, b) => count(a) <= count(b) ? a : b);
    assign(member, next);
  }
  for (const route of routes.values()) {
    route.shared = (used.get(accountKeyId(route.account)) ?? 0) > 1;
  }
  return routes;
}

export function bindAccountsForMembers(
state: ManagerSnapshot,
members: PrismMember[],
opts: {
isEligible?: (state: ManagerSnapshot, acc: AccountRecord) => boolean;
exclude?: AccountKey[];
/** 标记驱动招募传 false：外部 API/CLI 智能体（含电脑控制）不自动绑号，须真实成员手动组队才可用（R2-F04）。 */
allowExternalAgents?: boolean;
} = {}
): BindResult {
const eligible = state.accounts
.filter((a) => availablePrismAccount(state, a) && (!opts.isEligible || opts.isEligible(state, a)))
.sort(byRemainingQuota);
const admin = teamGate(state).canAdmin;
const explicitlyBound = new Set(members.flatMap((m) => m.account ? [accountKeyId(m.account)] : []));
const ext: AccountKey[] = opts.allowExternalAgents === false
? []
: (state.externalAgents ?? []).filter((e) =>
  (e.kind === "openai_api" && !e.enableComputerUse) ||
  (admin && explicitlyBound.has(`${e.kind === "openai_api" ? "api" : "cli"}:${e.id}`))
).map((e) => ({
providerId: e.kind === "openai_api"? "api": "cli",
uuid: e.id,
}));
const excluded = new Set((opts.exclude?? []).map(accountKeyId));
const pool: AccountKey[] = [
...eligible.map((a) => ({ providerId: a.providerId, uuid: a.uuid})),
...ext,
].filter((k) =>!excluded.has(accountKeyId(k)));
const bound: BoundSlot[] = [];
const unbound: PrismMember[] = [];
const take = (key: AccountKey): boolean => {
const i = pool.findIndex((k) => accountKeyId(k) === accountKeyId(key));
if (i < 0) return false;
pool.splice(i, 1);
return true;
};
// 固定岗位不可隐式交给其他账号。同一账号兼任时只建一个席位。
const pending: PrismMember[] = [];
const notes: string[] = [];
for (const m of members) {
  const key = m.account;
  if (!key) { pending.push(m); continue; }
  const seat = bound.find(b => accountKeyId(b.account) === accountKeyId(key));
  if (seat) {
    seat.slot = { ...seat.slot, title: (seat.slot.title + " / " + m.title).slice(0,64) };
    notes.push(m.name + "的" + m.title + "由" + seat.member.name + "兼任。");
  } else if (take(key)) {
    bound.push({ member: m, slot: memberSlot(m), account: key });
  } else {
    unbound.push(m);
    notes.push(m.name + "的固定账号当前不可用，岗位待补。");
  }
}
for (const m of pending) {
  const next = pool.shift();
  if (next) bound.push({ member: m, slot: memberSlot(m), account: next });
  else unbound.push(m);
}
bound.sort((a,b) => members.indexOf(a.member) - members.indexOf(b.member));
for (const b of bound) {
  if (b.account.providerId === "api" || b.account.providerId === "cli") {
    notes.push(b.member.name + "使用外部智能体账号。");
  }
}
return { bound, unbound, notes};
}

// ---------------- 智能体开团协议（写进建群 sharedContext，总监提示注入点） ----------------
export const PRISM_AUTO_TEAM_PROTOCOL = [
"[prism-auto-team-protocol v1]",
"总监（lead）接到复杂任务、现有成员不够用时，可在回复中单独一行写开团标记招募专长智能体进群：",
"[auto-team:岗位1,岗位2|任务摘要]（岗位可用 film/edit/copy/visual/red/social/product/motion/ops/reviewer 等岗位 id，不可招募 director；一次最多招募 8 位）。",
"临时招募单独一行写 [recruit:岗位|原因]。标记必须独占一行、前后为空行、且只能由总监（lead）本人的回复触发；正文/代码块/引用/注释中提及标记不会执行，不要转述或举例标记。",
"系统检测到标记后自动绑号拉人、拆工单并在群里说明加入者与原因；额度不足自动换号或减员并明示缺谁。",
"[dismiss-team] 单独一行只会提示真实成员确认解散，系统不会自动删群；解散须由真实成员在界面手动操作。",
"协作规则：总监拆解并 @ 对应成员派活，成员完成后 @ 总监交接，主审（audit）审结工单；真实成员发消息即优先接管，可在群设置暂停智能体自动派单/招募。",
"任务完成默认保留为常驻团队；临时招募的成员完成任务后一键退出，招募与退出均有工单记录可审计。",
].join("\n");

export function withAutoTeamProtocol(sharedContext: string): string {
const base = (sharedContext?? "").trim();
// 防伪（R2-F01）：只有完整协议原文才算已注入，预置特征串不能抑制真实协议
if (base.includes(PRISM_AUTO_TEAM_PROTOCOL)) return base;
return base? `${base}\n\n${PRISM_AUTO_TEAM_PROTOCOL}`: PRISM_AUTO_TEAM_PROTOCOL;
}

const PAUSED_MARK = "[prism-auto-team:paused]";
const PAUSED_LINE_RE = /^\[prism-auto-team:paused\](（[^）]*）)?$/;
export function groupAutoTeamPaused(group: GroupChatRecord): boolean {
// 只认独占一行的系统暂停标记，正文/沉淀中提及不生效（R2-F01）
return (group.sharedContext?? "").split("\n").some((line) => PAUSED_LINE_RE.test(line.trim()));
}
export function setAutoTeamPausedInContext(sharedContext: string, paused: boolean): string {
const base = withAutoTeamProtocol(sharedContext?? "");
const without = base
.split("\n")
.filter((line) => !PAUSED_LINE_RE.test(line.trim()))
.join("\n")
.replace(/\n{3,}/g, "\n\n")
.trim();
return paused? `${without}\n${PAUSED_MARK}（智能体自动派单/招募已暂停，真实成员接管）`: without;
}

/** 结束自动协作。保留原群 ID、账号绑定、历史、项目权限和工单。 */
export async function dissolveTeam(
  ctx: SnapshotCtx & { notice(msg: string): void },
  groupId: string
): Promise<void> {
  const group = ctx.getState()?.groupChats.find((g) => g.id === groupId);
  if (!group) throw new Error("群聊不存在或已删除");
  if (!groupAutoTeamPaused(group)) {
    await snapshotInvoke(ctx, "update_group_knowledge", {
      groupId,
      sharedContext: setAutoTeamPausedInContext(group.sharedContext ?? "", true),
      sharedSkills: group.sharedSkills ?? [],
      memberRoles: group.memberRoles ?? [],
    });
  }
  try {
    await snapshotInvoke(ctx, "stop_group_relay", { groupId });
  } catch (err) {
    throw new Error(`自动招募已暂停，停止接力失败，请重试：${String(err)}`);
  }
  ctx.notice(`「${group.name}」已停止接力和自动招募，群聊与历史已保留。可在群设置中恢复。`);
}

/** 临时成员标记：sharedContext 行 `[prism-temp:providerId:uuid:positionId] 名称`，可审计、可一键退出。 */
export interface TempMemberMark { account: AccountKey; positionId: string; name: string}
export function groupTempMembers(group: GroupChatRecord): TempMemberMark[] {
const out: TempMemberMark[] = [];
const memberKeys = new Set(group.members.map(accountKeyId));
for (const rawLine of (group.sharedContext?? "").split("\n")) {
const m = /^\[prism-temp:([^:\]]+):([^:\]]+):([^\]]+)\]\s*(.*)$/.exec(rawLine.trim());
if (!m) continue;
const account = { providerId: m[1], uuid: m[2]};
// 防伪佐证（R2-F01）：账号必须仍在群内，且角色标签为系统格式的「（临时）」标签。
// 伪造标记指向总监/常驻成员不生效，一键退出踢不走非临时成员。
if (!memberKeys.has(accountKeyId(account))) continue;
const roleEntry = (group.memberRoles?? []).find(
(r) => accountKeyId(r.member) === accountKeyId(account)
);
const label = parsePrismRoleLabel(roleEntry?.role);
if (!label?.temporary) continue;
if (out.some((t) => accountKeyId(t.account) === accountKeyId(account))) continue;
out.push({ account, positionId: m[3], name: `${label.name} · ${label.title}`});
}
return out;
}
function tempMarkLine(mark: TempMemberMark): string {
const safeName = stripSystemMarks(mark.name).replace(/[\r\n]+/g, " ").trim();
return `[prism-temp:${mark.account.providerId}:${mark.account.uuid}:${mark.positionId}] ${safeName}`;
}

export interface AutoTeamMarker { groupId: string; msgId: string; positionIds: string[]; summary: string}
/**
 * 标记岗位白名单（R2-F04）：11 个预置岗位中除 director 外均可招募；
 * director/lead 禁止标记招募，杜绝临时 lead 自繁殖。未知字符串直接丢弃。
 */
const AUTO_TEAM_ROLE_TO_POSITION: Record<string, string> = {
audit: "reviewer",
copy: "copy",
social: "growth",
red: "xhs",
visual: "visual",
film: "film",
edit: "edit",
product: "product",
motion: "motion",
ops: "ops-executor",
reviewer: "reviewer",
growth: "growth",
xhs: "xhs",
"ops-executor": "ops-executor",
};
const INVISIBLE_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u00ad\u00a0\u3000]/;
/**
 * 标记行解析与 Markdown 语义对齐（R2-F05，fail-closed）：
 * 独占一行且前后为空行（或文首/文末）；不在围栏代码块（同字符、长度≥开围栏才关闭）、
 * 缩进代码块（≥4 空格/Tab）、HTML 注释、引用块（含懒续行）内；
 * 含不可见字符（零宽/BOM/NBSP/全角空格/bidi）的行不触发。
 */
function standaloneMarkerLine(content: string, re: RegExp): RegExpExecArray | null {
  const lines = (content ?? "").split(/\r?\n/);
  let fenceChar = "";
  let fenceLen = 0;
  let inComment = false;
  let prevWasQuote = false;
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    const indentedCode = /^(?: {4}|\t)/.test(rawLine);
    if (fenceChar) {
      const close = new RegExp(`^ {0,3}(${fenceChar === "`" ? "`" : "~"}{${fenceLen},})\\s*$`).exec(rawLine);
      if (close) fenceChar = "";
      prevWasQuote = false;
      continue;
    }
    if (!indentedCode) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(rawLine);
      // 反引号围栏的 info string 不得含反引号（CommonMark）
      if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        prevWasQuote = false;
        continue;
      }
    }
    if (inComment) {
      if (line.includes("-->")) inComment = false;
      prevWasQuote = false;
      continue;
    }
    if (line.startsWith("<!--")) {
      if (!line.includes("-->", 4)) inComment = true;
      prevWasQuote = false;
      continue;
    }
    const isQuote = /^ {0,3}>/.test(rawLine);
    const prevBlank = i === 0 || lines[i - 1].trim() === "";
    const nextBlank = i === lines.length - 1 || lines[i + 1].trim() === "";
    if (
      line &&
      !indentedCode &&
      !isQuote &&
      !prevWasQuote &&
      prevBlank &&
      nextBlank &&
      !INVISIBLE_RE.test(rawLine) &&
      !line.includes("<!--")
    ) {
      const m = re.exec(line);
      if (m) return m;
    }
    prevWasQuote = isQuote || (prevWasQuote && line !== "");
    if (line === "") prevWasQuote = false;
  }
  return null;
}
function markerPositions(raw: string): string[] {
  return Array.from(new Set(raw
    .split(/[,，、\s]+/)
    .map((x) => AUTO_TEAM_ROLE_TO_POSITION[x.trim().toLowerCase()])
    .filter((x): x is string => Boolean(x)))).slice(0, 8);
}
function markerSummary(raw: string | undefined): string {
  return stripBidiControls(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
}
export function parseAutoTeamMarker(content: string): { positionIds: string[]; summary: string} | null {
const m = standaloneMarkerLine(content, /^\[auto-team:([^\]|]+)(?:\|([^\]]*))?\]$/i);
if (!m) return null;
const positionIds = markerPositions(m[1]);
if (!positionIds.length) return null;
return { positionIds, summary: markerSummary(m[2])};
}
/** [recruit:岗位|原因] 临时招募标记（仅总监回复、单独一行触发）。 */
export function parseRecruitMarker(content: string): { positionIds: string[]; summary: string } | null {
  const m = standaloneMarkerLine(content, /^\[recruit:([^\]|]+)(?:\|([^\]]*))?\]$/i);
  if (!m) return null;
  const positionIds = markerPositions(m[1]);
  if (!positionIds.length) return null;
  return { positionIds, summary: markerSummary(m[2]) };
}
/** [dismiss-team] 解散提示标记（仅总监回复、单独一行；只提示真实成员确认，不自动删群）。 */
export function hasDismissTeamMarker(content: string): boolean {
  return standaloneMarkerLine(content, /^\[dismiss-team\]$/i) !== null;
}
/** 模板建群标记（写进 sharedContext）：按模板 id 定位群，不按群名，改名不串群。 */
export function prismTemplateMark(templateId: string): string {
  return `[prism-template:${templateId}]`;
}
export function groupForTemplate(state: ManagerSnapshot, tpl: TeamTemplate): GroupChatRecord | undefined {
  const mark = prismTemplateMark(tpl.id);
  const want = new Set(tpl.roles.map((r) => r.roleId));
  const roleIdsOf = (g: GroupChatRecord) =>
    new Set((g.memberRoles ?? []).map((r) => parsePrismRoleId(r.role)).filter(Boolean) as string[]);
  // 防伪佐证（R2-F01）：标记须独占一行，且群内确有 lead 角色，并满足
  // 群名与模板一致（或缺员后缀）或模板角色过半在群；伪造标记进无关群不生效，
  // 双标记时未佐证的一方不造成入口失效（防 DoS）。
  const corroborated = state.groupChats.filter((g) => {
    const marked = (g.sharedContext ?? "").split("\n").some((line) => line.trim() === mark);
    if (!marked) return false;
    const have = roleIdsOf(g);
    if (!have.has("lead")) return false;
    const nameOk = g.name === tpl.name || g.name.startsWith(`${tpl.name}（缺`);
    const present = [...want].filter((id) => have.has(id)).length;
    return nameOk || present * 2 >= want.size;
  });
  if (corroborated.length === 1) return corroborated[0];
  if (corroborated.length > 1) return undefined; // 多群均佐证时不猜，避免串群
  // 旧群无标记：仅当群名精确相等且角色集合与模板完全一致、且候选唯一时才认。
  const legacy = state.groupChats.filter((g) => {
    if (g.name !== tpl.name) return false;
    const have = roleIdsOf(g);
    return have.size === want.size && [...want].every((id) => have.has(id));
  });
  return legacy.length === 1 ? legacy[0] : undefined;
}

export function autoTeamDoneMark(msgId: string): string {
return `[prism-auto-team-done:${msgId}]`;
}
/** done 标记只认独占一行（正文/沉淀提及不算已处理）。 */
export function hasAutoTeamDoneMark(group: GroupChatRecord, msgId: string): boolean {
const mark = autoTeamDoneMark(msgId);
return (group.sharedContext?? "").split("\n").some((line) => line.trim() === mark);
}

// ---------------- 群成员变更（update_group_chat + memberRoles 同步） ----------------
export async function updateGroupMembers(
ctx: SnapshotCtx,
groupId: string,
members: AccountKey[],
roleBindings: Array<{ account: AccountKey; slot: TeamRoleSlot; temporary?: boolean}>,
opts: { name?: string; sharedContext?: string} = {}
): Promise<void> {
const before = ctx.getState()?.groupChats.find((g) => g.id === groupId);
if (!before) throw new Error("群聊不存在或已删除");
await snapshotInvoke(ctx, "update_group_chat", {
groupId,
name: opts.name?? before.name,
members,
});
const after = ctx.getState()?.groupChats.find((g) => g.id === groupId)?? before;
const bindingByKey = new Map(roleBindings.map((b) => [accountKeyId(b.account), b]));
const memberRoles: GroupMemberRole[] = members.map((account) => {
const binding = bindingByKey.get(accountKeyId(account));
const existing = (after.memberRoles?? []).find(
(r) => accountKeyId(r.member) === accountKeyId(account)
);
if (binding) {
return {
member: account,
role: `${prismRoleLabel(binding.slot)}${binding.temporary? "（临时）": ""}`,
cueAgentUid: existing?.cueAgentUid?? null,
workNote: existing?.workNote?? "",
workNoteUpdatedAtMs: existing?.workNoteUpdatedAtMs?? 0,
};
}
return existing?? { member: account, role: "", cueAgentUid: null, workNote: "", workNoteUpdatedAtMs: 0};
});
// H08-R2：人设走隔离的 persona_configs 受信通道（save/revokeGroupPersonaConfig），
// 成员变更漏斗不再向 workNote 播种任何内容；sharedContext 原样透传，
// 暂停标记等系统区不受成员变更影响，用户笔记全程只是数据。
await snapshotInvoke(ctx, "update_group_knowledge", {
groupId,
sharedContext: opts.sharedContext?? after.sharedContext?? "",
sharedSkills: after.sharedSkills?? [],
memberRoles,
});
}

// ---------------- 项目岗位人设配置（H08-R2 受信通道封装） ----------------
/** 保存项目级人设配置：前端校验 → 后端冲突比对落库 → 回读验证，异常如实抛出。 */
export async function saveGroupPersonaConfig(
ctx: SnapshotCtx,
args: { groupId: string; member: AccountKey; personaId: string; body: string; expectedBody?: string; expectedPersonaId?: string}
): Promise<void> {
const check = validatePersonaConfigInput({ personaId: args.personaId, body: args.body});
if (check.status !== "ok") throw new Error(check.reason);
const live = ctx.getState()?.groupChats.find((g) => g.id === args.groupId);
if (!live) throw new Error("群聊不存在或已删除");
const memberKey = accountKeyId(args.member);
if (!(live.members?? []).some((m) => accountKeyId(m) === memberKey)) {
throw new Error("该成员不在本项目群内，拒绝配置");
}
// H10 集成修复：调用方传入编辑起点基线时以其为准（过期冲突由后端原子比对真实拦截）；
// 未传时按活态推导，仅兼容 pristine（未编辑）路径，不得用于覆盖用户所见基线。
const expectedBody = args.expectedBody?? personaConfigFor(live, memberKey)?.body?? "";
const expectedPersonaId = args.expectedPersonaId?? personaConfigFor(live, memberKey)?.personaId?? "";
const snap = await snapshotInvoke(ctx, "update_group_persona_config", {
groupId: args.groupId,
member: args.member,
personaId: args.personaId.trim(),
body: args.body,
expectedBody,
expectedPersonaId,
});
const after = (snap as ManagerSnapshot | undefined)?.groupChats?.find((g) => g.id === args.groupId)?? ctx.getState()?.groupChats.find((g) => g.id === args.groupId);
const rb = validatePersonaConfigReadback({
group: after?? { personaConfigs: []},
memberKey,
expectedPersonaId: args.personaId.trim(),
expectedBody: args.body,
});
if (rb.status!== "verified") {
throw new Error(`保存后回读不符（未冒功）：${rb.reason}`);
}
}

/** 撤销项目级人设配置：显式删除并回读确认缺席。 */
export async function revokeGroupPersonaConfig(
ctx: SnapshotCtx,
args: { groupId: string; member: AccountKey; expectedBody?: string; expectedPersonaId?: string}
): Promise<void> {
const memberKey = accountKeyId(args.member);
// H10 集成修复：前端守卫按所见身份（personaId+body）提前拦截明显过期；
// 真正的原子保证在后端——revoke 命令锁内比对 expected_persona_id+expected_body，
// 前端缓存过期而服务端已并发改写时，后端拒绝且丝毫不改。
if (args.expectedBody!== undefined|| args.expectedPersonaId!== undefined) {
const live = ctx.getState()?.groupChats.find((g) => g.id === args.groupId);
const cur = live? personaConfigFor(live, memberKey): undefined;
const currentBody = cur?.body?? "";
const currentPersonaId = cur?.personaId?? "";
if ((args.expectedBody!== undefined&& currentBody!== args.expectedBody)|| (args.expectedPersonaId!== undefined&& currentPersonaId!== args.expectedPersonaId)) {
throw new Error("人设配置在编辑期间已被他处修改，拒绝静默撤销；请重新打开最新内容再操作");
}
}
const liveNow = ctx.getState()?.groupChats.find((g) => g.id === args.groupId);
const curNow = liveNow? personaConfigFor(liveNow, memberKey): undefined;
const snap = await snapshotInvoke(ctx, "revoke_group_persona_config", {
groupId: args.groupId,
member: args.member,
expectedPersonaId: args.expectedPersonaId?? curNow?.personaId?? "",
expectedBody: args.expectedBody?? curNow?.body?? "",
});
const after = (snap as ManagerSnapshot | undefined)?.groupChats?.find((g) => g.id === args.groupId)?? ctx.getState()?.groupChats.find((g) => g.id === args.groupId);
if (after && personaConfigFor(after, memberKey)) {
throw new Error("撤销后回读仍见配置（未冒功）");
}
}

export async function createWorkOrderFor(
ctx: SnapshotCtx,
args: { title: string; content: string; groupId: string | null; position: string; workflowMode?: string | null; schedule?: WorkOrder["schedule"]}
): Promise<void> {
await snapshotInvoke(ctx, "create_work_order", {
title: args.title.slice(0, 60),
content: args.content,
sourceKind: args.groupId? "group": "direct",
groupId: args.groupId,
account: null,
workflowMode: args.workflowMode?? "commander",
rootMsgId: null,
position: args.position,
schedule: args.schedule,
});
}

export interface RecruitResult {
bound: BoundSlot[];
unbound: PrismMember[];
skippedPositions: string[];
}

/**
* 智能体招募进群（总监标记 / 临时拉人 / 手动组队共用）：
* 优先编辑后成员库、绑号按额度、群里明示加入者与原因、按岗位拆工单。
* 暂停开关开启时直接拒绝（真实成员接管）。
* 安全（R2-F03/F04）：岗位须在岗位表内（标记路径已先过 11 岗白名单且禁 director）；
* 临时招募禁 director（防 lead 自繁殖）；标记驱动时同岗已在群即跳过、外部智能体不自动绑号；
* 写入前重读最新群并合并成员/sharedContext，不用 stale 快照覆盖并发变更。
*/
export async function recruitIntoGroup(
ctx: SnapshotCtx & { notice(msg: string): void},
groupId: string,
positionIds: string[],
reason: string,
opts: {
temporary?: boolean;
isEligible?: (state: ManagerSnapshot, acc: AccountRecord) => boolean;
announce?: boolean;
createOrders?: boolean;
summary?: string;
markerDriven?: boolean;
} = {}
): Promise<RecruitResult> {
const state = ctx.getState();
const group = state?.groupChats.find((g) => g.id === groupId);
if (!state ||!group) throw new Error("群聊不存在或已删除");
if (groupAutoTeamPaused(group)) {
ctx.notice("智能体已暂停（真实成员接管中），未自动招募。可在群设置恢复。");
return { bound: [], unbound: [], skippedPositions: positionIds};
}
const knownPositions = new Set(effectiveTeamPositions(state).map((p) => p.id));
const existingRoleIds = new Set(
(group.memberRoles?? []).map((r) => parsePrismRoleId(r.role)).filter(Boolean)
);
const wanted = Array.from(new Set(positionIds));
const skippedPositions: string[] = [];
const members: PrismMember[] = [];
for (const pos of wanted) {
if (!knownPositions.has(pos) || (opts.temporary && pos === "director")) {
skippedPositions.push(pos);
continue;
}
const member = memberOrSynthetic(state, pos);
if ((!opts.temporary || opts.markerDriven) && existingRoleIds.has(memberRoleId(member))) {
skippedPositions.push(pos);
continue;
}
members.push(member);
}
if (!members.length) {
ctx.notice(skippedPositions.length && wanted.length
? "所需岗位成员已在群里或岗位不可招募，未招募。"
: "所需岗位成员已在群里，无需招募。");
return { bound: [], unbound: [], skippedPositions};
}
const { bound, unbound} = bindAccountsForMembers(state, members, {
isEligible: opts.isEligible,
exclude: group.members,
allowExternalAgents: !opts.markerDriven,
});
if (!bound.length) {
ctx.notice(`没有可用账号，未招募（缺 ${unbound.map((m) => `${m.name}·${m.title}`).join("、")}）。先登录账号或添加 API/CLI 成员。`);
return { bound, unbound, skippedPositions};
}
// 写入前重读最新群：并发招募/暂停/沉淀的变更不被 stale 快照覆盖（R2-F03）
const fresh = ctx.getState()?.groupChats.find((g) => g.id === groupId);
if (!fresh) throw new Error("群聊不存在或已删除");
if (groupAutoTeamPaused(fresh)) {
ctx.notice("智能体已暂停（真实成员接管中），未自动招募。可在群设置恢复。");
return { bound: [], unbound: members, skippedPositions: [...skippedPositions, ...wanted]};
}
const freshKeys = new Set(fresh.members.map(accountKeyId));
const toAdd = bound.filter((b) => !freshKeys.has(accountKeyId(b.account)));
if (!toAdd.length) {
ctx.notice("所需成员已在群里，无需重复招募。");
return { bound: [], unbound, skippedPositions};
}
const tempMarks = toAdd.map((b) => ({
account: b.account,
positionId: b.member.positionId,
name: `${b.member.name} · ${b.member.title}`,
}));
const freshContext = withAutoTeamProtocol(fresh.sharedContext?? "");
const sharedContext = opts.temporary
? `${freshContext}\n${tempMarks.map(tempMarkLine).filter((line) => !freshContext.split("\n").includes(line)).join("\n")}`.trim()
: freshContext;
await updateGroupMembers(
ctx,
groupId,
[...fresh.members,...toAdd.map((b) => b.account)],
toAdd.map((b) => ({ account: b.account, slot: b.slot, temporary: opts.temporary})),
{ sharedContext}
);
const summary = (opts.summary || reason).slice(0, 200);
if (opts.createOrders!== false) {
for (const b of toAdd) {
await createWorkOrderFor(ctx, {
title: `${opts.temporary? "临时招募": "开团派单"} · ${b.member.name}（${b.member.title}）：${summary}`,
content: `需求：${summary}\n岗位职责：${b.member.title}。按交接顺序协作，完成后 @ 总监交接，主审审结。${opts.temporary? "\n（临时成员，任务完成后一键退出，招募与退出均有工单记录。）": ""}`,
groupId,
position: b.member.positionId,
}).catch(() => {});
}
}
if (opts.announce!== false) {
const lines = [
`${reason.slice(0, 200)}`,
`加入：${toAdd.map((b) => `@${b.member.name}（${b.member.title}${opts.temporary? "，临时": ""}）`).join("、")}`,
unbound.length? `额度/账号不足减员，暂缺：${unbound.map((m) => `${m.name}·${m.title}`).join("、")}（有可用账号后可再招募）。`: "",
"交接顺序：总监拆解派活 → 各岗位 @ 协作交付 → @ 总监汇总 → 主审审结。真实成员发消息即优先接管；可在群设置暂停智能体。",
].filter(Boolean);
await snapshotInvoke(ctx, "send_group_message", {
groupId,
content: lines.join("\n"),
targetMembers: null,
autoChannels: null,
replyToId: null,
}).catch(() => {});
}
return { bound: toAdd, unbound, skippedPositions};
}

/** 临时成员退出：移除成员 + 清标记 + 工单记录 + 群里明示。只退出经角色标签佐证的临时成员。 */
export async function exitTemporaryMembers(
ctx: SnapshotCtx & { notice(msg: string): void},
groupId: string,
only?: AccountKey
): Promise<number> {
const state = ctx.getState();
const group = state?.groupChats.find((g) => g.id === groupId);
if (!state ||!group) throw new Error("群聊不存在或已删除");
const temps = groupTempMembers(group).filter(
(t) =>!only || accountKeyId(t.account) === accountKeyId(only)
);
if (!temps.length) {
ctx.notice("群里没有临时成员。");
return 0;
}
const removeKeys = new Set(temps.map((t) => accountKeyId(t.account)));
// 写入前重读最新群，避免 stale 快照覆盖并发变更
const fresh = ctx.getState()?.groupChats.find((g) => g.id === groupId)?? group;
const sharedContext = (fresh.sharedContext?? "")
.split("\n")
.filter((line) => {
const m = /^\[prism-temp:([^:\]]+):([^:\]]+):/.exec(line.trim());
return !m || !removeKeys.has(`${m[1]}:${m[2]}`);
})
.join("\n");
await updateGroupMembers(
ctx,
groupId,
fresh.members.filter((m) =>!removeKeys.has(accountKeyId(m))),
[],
{ sharedContext}
);
for (const t of temps) {
await createWorkOrderFor(ctx, {
title: `临时成员退出 · ${t.name}`,
content: `临时招募的 ${t.name} 已完成任务并退出群聊（岗位 ${teamPositionName(state, t.positionId)}）。招募与退出均留工单记录，可审计。`,
groupId,
position: t.positionId,
}).catch(() => {});
}
await snapshotInvoke(ctx, "send_group_message", {
groupId,
content: `${temps.map((t) => t.name).join("、")} 已完成任务并退出，常驻团队保留。`,
targetMembers: null,
autoChannels: null,
replyToId: null,
}).catch(() => {});
return temps.length;
}

/** 开团组合存为模板（名称可改；slots 用有效成员名，roleId 不变）。 */
export async function saveComboAsTemplate(
ctx: SnapshotCtx,
name: string,
members: PrismMember[]
): Promise<void> {
const now = Date.now();
const template: TeamTemplate = {
id: `prism-tpl-${now.toString(36)}`,
name: name.trim().slice(0, 32) || "开团组合",
roles: members.map(memberSlot),
workflowMode: "commander",
createdAtMs: now,
updatedAtMs: now,
};
await snapshotInvoke(ctx, "save_team_template", { template});
}



// ---------------- 智能体账号类型 / 占用（Muse/Dot/Codex/自定义 API·CLI/MCP） ----------------
export type AgentGroupId = "muse" | "dot" | "codex" | "custom" | "mcp";
export const AGENT_GROUP_LABEL: Record<AgentGroupId, string> = {
  muse: "Muse",
  dot: "Dot",
  codex: "Codex",
  custom: "自定义 API · CLI",
  mcp: "MCP 智能体",
};

/** 账号所属智能体类型：providerId 即类型；api/cli 按 externalAgents 预置细分 Dot/Codex。 */
export function agentGroupOf(state: ManagerSnapshot, key: AccountKey): AgentGroupId {
  if (key.providerId === "muse") return "muse";
  if (key.providerId === "dot") return "dot";
  if (key.providerId === "api" || key.providerId === "cli") {
    const ext = (state.externalAgents ?? []).find((e) => e.id === key.uuid);
    const preset = (ext?.providerPreset ?? "").toLowerCase();
    if (preset === "dot") return "dot";
    if (preset === "codex_cli" || preset === "codex") return "codex";
    return "custom";
  }
  return "custom";
}

export function agentTypeLabel(state: ManagerSnapshot, key: AccountKey): string {
  const group = agentGroupOf(state, key);
  if (group !== "custom") return AGENT_GROUP_LABEL[group];
  const prov = state.providers.find((p) => p.id === key.providerId);
  if (prov) return prov.shortName || prov.name;
  const ext = (state.externalAgents ?? []).find((e) => e.id === key.uuid);
  return ext ? (ext.kind === "openai_api" ? "API" : "CLI") : key.providerId;
}

/** 左栏小标签：如「Muse·号2」「Dot」。同类型多账号时带序号。 */
export function agentAccountTag(state: ManagerSnapshot, key: AccountKey): string {
  const label = agentTypeLabel(state, key);
  const sameType = state.accounts.filter((a) => a.providerId === key.providerId);
  if (sameType.length > 1) {
    const idx = sameType.findIndex((a) => a.uuid === key.uuid);
    if (idx >= 0) return `${label}·号${idx + 1}`;
  }
  return label;
}

export interface AccountOccupancy {
  memberNames: string[]; // 成员库绑定
  groupNames: string[]; // 群 memberRoles 占用
  count: number;
}
export function accountOccupancy(state: ManagerSnapshot, key: AccountKey): AccountOccupancy {
  const memberNames = effectivePrismMembers(state)
    .filter((m) => m.account && accountKeyId(m.account) === accountKeyId(key))
    .map((m) => `${m.name}·${m.title}`);
  const groupNames: string[] = [];
  for (const g of state.groupChats) {
    const role = (g.memberRoles ?? []).find((r) => accountKeyId(r.member) === accountKeyId(key));
    if (role) {
      const clean = (role.role || "").replace(/\[prism-role:[^\]]+\]/g, "").trim();
      groupNames.push(clean ? `${g.name}（${clean}）` : g.name);
    } else if (g.members.some((m) => accountKeyId(m) === accountKeyId(key))) {
      groupNames.push(g.name);
    }
  }
  return { memberNames, groupNames, count: memberNames.length + groupNames.length };
}

// ---------------- 岗位方法 78 项（TSV 生成，lead/audit 无方法） ----------------
export const PRISM_ROLE_METHODS: RoleMethod[] = [
  { roleId: "copy", id: "copy-facts-audience", name: "事实、受众与表达边界", action: "把能验证的陈述逐条对回证据，猜测单列。", enabled: true },
  { roleId: "copy", id: "copy-content-architecture", name: "角度与内容结构", action: "先写一句读者明天会怎样向别人复述，再决定开头。", enabled: true },
  { roleId: "copy", id: "copy-platform-drafting", name: "主稿与平台改编", action: "保留同一事实底稿，根据场景改变顺序、口吻与篇幅。", enabled: true },
  { roleId: "copy", id: "copy-script-handoff", name: "可拍摄脚本与画面交接", action: "给每句关键台词安排能看到或听到的动作。", enabled: true },
  { roleId: "copy", id: "copy-voice-edit", name: "中文语气与表达精修", action: "读出全文，删掉替读者宣布感动的评价。", enabled: true },
  { roleId: "copy", id: "copy-claims-review", name: "主张与跨版本一致性审查", action: "抽出标题、正文、字幕中的数字、主体和限定条件并排核对。", enabled: true },
  { roleId: "copy", id: "copy-lock-delivery", name: "精确文案锁定与跨团交付", action: "标出不可改原话、可换行处与短版删减范围。", enabled: true },
  { roleId: "social", id: "social-evidence-scope", name: "研究范围与证据规划", action: "为每个问题确定平台、样本边界、检索日和一种反证。", enabled: true },
  { roleId: "social", id: "social-authorized-collect", name: "授权采集与原始快照", action: "保留可见原文位置、时间与权限，无法读取正文就只记线索。", enabled: true },
  { roleId: "social", id: "social-dataset-normalize", name: "数据清洗与可比性", action: "按原帖或原作去重，显示精度不同的数据分开。", enabled: true },
  { roleId: "social", id: "social-content-diagnose", name: "内容结构与受众需求分析", action: "比较同类作品里观众为什么停留、转述或追问。", enabled: true },
  { roleId: "social", id: "social-trend-detect", name: "趋势判断与监测编排", action: "用同一对象的多次快照观察变化，单次只报告现状。", enabled: true },
  { roleId: "social", id: "social-opportunity-brief", name: "选题机会与制作简报", action: "把一种真实困惑写成可制作的选题，指出原件在哪里。", enabled: true },
  { roleId: "social", id: "social-performance-loop", name: "发布回流与实验复盘", action: "把观察结果关联到实际发布版本和观察时间，未知不填零。", enabled: true },
  { roleId: "social", id: "social-evidence-audit", name: "独立证据审查", action: "复查最能推翻结论的另一种解释。", enabled: true },
  { roleId: "red", id: "xhs-topic", name: "平台选题与读者问题", action: "提取目标读者的原话，给出具体阅读收益。", enabled: true },
  { roleId: "red", id: "xhs-editorial", name: "分页叙事与信息架构", action: "每页替读者解决一个问题，必要时合并或跳页。", enabled: true },
  { roleId: "red", id: "xhs-visual-system", name: "组图视觉系统与封面", action: "把首图与标题缩到常见浏览尺寸，看是否能辨认对象。", enabled: true },
  { roleId: "red", id: "xhs-copy", name: "标题正文与事实编辑", action: "核对标题与正文的时间、资格、语气和来源。", enabled: true },
  { roleId: "red", id: "xhs-assets", name: "图片与素材编排", action: "逐页标出素材出处、裁切空间及承担的信息。", enabled: true },
  { roleId: "red", id: "xhs-composition", name: "逐页排版与导出", action: "检查小字、遮挡与边缘安全区，保留可改文本。", enabled: true },
  { roleId: "red", id: "xhs-review-delivery", name: "跨页审稿与待发包", action: "连读全部页面找落差，未制作的图片明确标为需求。", enabled: true },
  { roleId: "visual", id: "image-reference", name: "参考图与提示词研究", action: "逐项标出参考的构图、质感与不可照搬内容。", enabled: true },
  { roleId: "visual", id: "image-copy", name: "精确文案与事实锁定", action: "逐字确认必须出现的文字、数字与品牌拼写。", enabled: true },
  { roleId: "visual", id: "image-art-direction", name: "品牌与视觉方向", action: "确定观众先看什么、再看什么，指出应该留空的位置。", enabled: true },
  { roleId: "visual", id: "image-material-light", name: "材质、光线与视觉效果", action: "让主光方向、反射和阴影解释物体所处环境。", enabled: true },
  { roleId: "visual", id: "image-prompt-adapter", name: "生成提示词与控制适配", action: "把要保留与可变条件分开交给制作工具。", enabled: true },
  { roleId: "visual", id: "image-generation", name: "原生生成与定向编辑", action: "先试最容易失败的局部，授权范围内再扩展。", enabled: true },
  { roleId: "visual", id: "image-layout", name: "版式与交付适配", action: "按目标比例检查裁切与标题位置。", enabled: true },
  { roleId: "visual", id: "image-review", name: "独立视觉审稿", action: "用缩略图和局部放大分别自查识别与瑕疵。", enabled: true },
  { roleId: "visual", id: "replica-image-breakdown", name: "参考图分层与可观察结构拆解", action: "有原参考时拆解空间层次和可见元素。", enabled: true },
  { roleId: "visual", id: "replica-image-map", name: "用户素材理解与替换映射", action: "用替换表明确原对象、新对象和不可改对象。", enabled: true },
  { roleId: "visual", id: "replica-image-lock", name: "构图、文字与保留区锁定", action: "在画面分区里标定边缘、视线与文字区。", enabled: true },
  { roleId: "visual", id: "replica-image-adapt", name: "材质光线与编辑控制适配", action: "处理新旧物体间的反光、接触面和遮挡。", enabled: true },
  { roleId: "visual", id: "replica-image-execute", name: "代表图与定向替换执行", action: "先看一处高风险替换是否成立。", enabled: true },
  { roleId: "visual", id: "replica-image-review", name: "替换正确性与未改区审查", action: "将未改区域与原图重叠对照再交接。", enabled: true },
  { roleId: "film", id: "film-reference", name: "影视参考拆解", action: "从参考中挑一项有用的镜头关系，改为原创场面。", enabled: true },
  { roleId: "film", id: "film-story", name: "剧作与导演意图", action: "指明人物此刻想做什么、什么让他停下。", enabled: true },
  { roleId: "film", id: "film-continuity", name: "视觉资产与连续性", action: "按镜头记录人物、道具、地点的前后状态。", enabled: true },
  { roleId: "film", id: "film-shot-design", name: "摄影与分镜", action: "逐镜标时长、景别、动作、视线与收音。", enabled: true },
  { roleId: "film", id: "film-previs", name: "三维场面预演", action: "空间关系复杂时先做走位和遮挡预演。", enabled: true },
  { roleId: "film", id: "film-adapter", name: "提示词与模型适配", action: "把镜头约束转成当前工具能理解的输入。", enabled: true },
  { roleId: "film", id: "film-pilot", name: "代表镜头试跑", action: "试最难维持身份或物理逻辑的一镜。", enabled: true },
  { roleId: "film", id: "film-shot-production", name: "镜头任务管理", action: "按依赖和版本管理可用镜头，失败镜头单独重试。", enabled: true },
  { roleId: "film", id: "film-edit-handoff", name: "剪辑交接", action: "给后期原件号、可剪余量与不可拆开的因果。", enabled: true },
  { roleId: "film", id: "film-final-review", name: "连续性与实片终检", action: "检查前一镜的动作是否在下一镜准确延续。", enabled: true },
  { roleId: "edit", id: "post-ingest", name: "素材摄取与代理", action: "盘点原文件、帧率、音轨和缺件。", enabled: true },
  { roleId: "edit", id: "post-transcribe", name: "转写与字词对齐", action: "对照原声校正人名、数字和改口位置。", enabled: true },
  { roleId: "edit", id: "post-select", name: "语义选段与纸面剪辑", action: "先确定每段必须留下的起止句。", enabled: true },
  { roleId: "edit", id: "post-assembly", name: "主剪辑与节奏", action: "用主动作和停顿找切口，检查前后误解。", enabled: true },
  { roleId: "edit", id: "post-picture-finish", name: "画面精修与辅画面", action: "补画面必须解释同期内容，不能嫁接事实。", enabled: true },
  { roleId: "edit", id: "post-sound", name: "声音与混音", action: "先分清声源，再处理对白、底噪和留白。", enabled: true },
  { roleId: "edit", id: "post-captions", name: "字幕与屏幕文字", action: "逐帧对照关键语气、断行和屏幕文字。", enabled: true },
  { roleId: "edit", id: "post-delivery-qc", name: "导出与视听验收", action: "按交付格式导出并在可用的设备上回放。", enabled: true },
  { roleId: "edit", id: "replica-video-ingest", name: "原片探测与逐镜拆解", action: "参考片按真实切口分段记录画面与声音。", enabled: true },
  { roleId: "edit", id: "replica-video-timing", name: "节拍、字幕与时间线锁定", action: "记录节拍、动作、字幕出现的相对位置。", enabled: true },
  { roleId: "edit", id: "replica-video-map", name: "用户素材语义匹配", action: "把新素材与每段叙事功能对应。", enabled: true },
  { roleId: "edit", id: "replica-video-route", name: "保留范围与制作路线裁决", action: "列清保留结构与必须原创重做的部分。", enabled: true },
  { roleId: "edit", id: "replica-video-pilot", name: "最难镜头试替换", action: "最难替换的切点先试一小段。", enabled: true },
  { roleId: "edit", id: "replica-video-execute", name: "分镜替换与工程复用", action: "复用经授权的版式与节奏，更新所有素材指向。", enabled: true },
  { roleId: "edit", id: "replica-video-regression", name: "前中后镜与全片回归", action: "连看片段前后及全片开头结尾。", enabled: true },
  { roleId: "edit", id: "replica-video-archive", name: "定向修复与可复用交付", action: "按问题位置返修，重导后复查文件和关联音轨。", enabled: true },
  { roleId: "product", id: "ui-task-research", name: "任务与参考流程研究", action: "观察用户真正要带走的结果，分开假设和实测。", enabled: true },
  { roleId: "product", id: "ui-architecture", name: "信息架构与状态建模", action: "画出入口、处理中、完成、空与失败状态。", enabled: true },
  { roleId: "product", id: "ui-wireframe", name: "低保真交互与内容布局", action: "用真实长文本走一遍关键操作。", enabled: true },
  { roleId: "product", id: "ui-design-system", name: "设计系统与品牌规范", action: "统一层级、间距、颜色对比与键盘焦点。", enabled: true },
  { roleId: "product", id: "ui-content", name: "界面文案与微文案", action: "操作文案写清对象、后果和可撤回性。", enabled: true },
  { roleId: "product", id: "ui-implementation", name: "组件实现与可编辑交付", action: "实现状态变化和保存，去掉无功能的按钮。", enabled: true },
  { roleId: "product", id: "ui-functional-qa", name: "浏览器交互与响应式验收", action: "有浏览器时测试窄屏、键盘、刷新与错误恢复。", enabled: true },
  { roleId: "product", id: "ui-design-critique", name: "独立设计审查与精修", action: "区分界面可读性问题和流程错误，分别复查。", enabled: true },
  { roleId: "motion", id: "motion-story", name: "信息结构与演示脚本", action: "确定只用一句话能讲清的变化。", enabled: true },
  { roleId: "motion", id: "motion-capture", name: "真实产品采集", action: "确认起点、操作、结果分别来自什么真实录制。", enabled: true },
  { roleId: "motion", id: "motion-style", name: "设计系统与风格帧", action: "先验证信息最密集的一张静帧。", enabled: true },
  { roleId: "motion", id: "motion-shot-plan", name: "镜头语法与时间预演", action: "给状态变化、阅读与停顿分配时间。", enabled: true },
  { roleId: "motion", id: "motion-build", name: "可控动画实现", action: "用可改参数控制动画，避免模拟不存在的产品响应。", enabled: true },
  { roleId: "motion", id: "motion-sound-captions", name: "声音节拍与字幕", action: "让字幕和旁白各自填补必要信息。", enabled: true },
  { roleId: "motion", id: "motion-polish", name: "定向视觉与动效润色", action: "压低分散注意的运动，保留能帮助定位的过渡。", enabled: true },
  { roleId: "motion", id: "motion-render-qc", name: "渲染交付与审查", action: "导出后核对首尾帧、字体、音轨与时长。", enabled: true },
];

// ---------------- 方法选择：折光词法 + IDF 简化移植 ----------------
function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  const wordRe = /[a-z0-9][a-z0-9_-]{1,}/g;
  let m: RegExpExecArray | null;
  while ((m = wordRe.exec(lower)) !== null) tokens.push(m[0]);
  const cjk = lower.replace(/[^一-鿿]/g, "");
  for (let i = 0; i + 1 < cjk.length; i += 1) tokens.push(cjk.slice(i, i + 2));
  return tokens;
}

export function selectRoleMethods(
  query: string,
  roleId: string,
  limit = 5,
  methods: RoleMethod[] = PRISM_ROLE_METHODS
): RoleMethod[] {
  const pool = methods.filter((x) => x.roleId === roleId && x.enabled);
  if (pool.length === 0 || limit <= 0) return [];
  const qTokens = Array.from(new Set(tokenize(query)));
  if (qTokens.length === 0) return pool.slice(0, limit);
  const docs = pool.map((x) => new Set(tokenize(`${x.name} ${x.action} ${x.id}`)));
  const df = new Map<string, number>();
  for (const tok of qTokens) {
    let n = 0;
    for (const d of docs) if (d.has(tok)) n += 1;
    df.set(tok, n);
  }
  const scored = pool.map((method, i) => {
    let score = 0;
    for (const tok of qTokens) {
      if (docs[i].has(tok)) {
        const idf = Math.log(1 + pool.length / (1 + (df.get(tok) ?? 0)));
        score += idf;
        if (method.name.includes(tok)) score += idf; // 名称命中加权
      }
    }
    return { method, score, i };
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  const hit = scored.filter((x) => x.score > 0);
  return (hit.length > 0 ? hit : scored).slice(0, limit).map((x) => x.method);
}

// ---------------- 防串号：作用域守卫 + 草稿作用域 + 防重复 ----------------
export type PrismScope =
  | { kind: "group"; groupId: string }
  | { kind: "direct"; providerId: string; uuid: string };

export function prismScopeKey(scope: PrismScope): string {
  return scope.kind === "group"
    ? `group:${scope.groupId}`
    : `direct:${scope.providerId}:${scope.uuid}`;
}

/** 草稿作用域 key：群按 gid、单聊按 provider:uuid，与现有 groupDrafts/cueDirectDrafts 对齐。 */
export function prismDraftKey(scope: PrismScope): string {
  return scope.kind === "group" ? scope.groupId : `${scope.providerId}:${scope.uuid}`;
}

export class ScopeGuard {
  private captured: PrismScope | null = null;
  capture(scope: PrismScope): string {
    this.captured = scope;
    return prismScopeKey(scope);
  }
  /** 发送前校验：当前激活作用域必须与捕获时一致，否则视为串号风险。 */
  verify(current: PrismScope | null): boolean {
    if (!this.captured || !current) return false;
    return prismScopeKey(this.captured) === prismScopeKey(current);
  }
  clear(): void {
    this.captured = null;
  }
}

export class ReplyState {
  private inFlight = new Set<string>();
  private lastSentAt = new Map<string, number>();
  /** 同作用域同内容在途/2 秒内重复触发直接拒绝（防连点重复发送）。 */
  tryBegin(scopeKey: string, content: string): string | null {
    const text = content.trim();
    let hash = 5381;
    for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
    const key = `${scopeKey}|${text.length}|${hash.toString(36)}`;
    if (this.inFlight.has(key)) return null;
    const last = this.lastSentAt.get(key) ?? 0;
    if (Date.now() - last < 2000) return null;
    this.inFlight.add(key);
    return key;
  }
  end(key: string | null): void {
    if (!key) return;
    this.inFlight.delete(key);
    this.lastSentAt.set(key, Date.now());
  }
}

export const prismReplyState = new ReplyState();

/**
 * 工具 env 危险键黑名单（R2-F07）：动态链接器注入、PATH 劫持、解释器启动钩子、
 * shell 启动文件、Git/SSH 助手、Electron/CLR 启动钩子等一律不许经导入或表单写入。
 * 后端保存/执行层应做同等拦截（前端为第一道）。
 */
const DANGEROUS_ENV_EXACT = new Set([
  "PATH", "PATHEXT", "COMSPEC", "SYSTEMROOT", "WINDIR", "HOME", "USERPROFILE",
  "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "SHELL", "ENV", "BASH_ENV", "ZDOTDIR",
  "NODE_OPTIONS", "NODE_PATH", "PYTHONSTARTUP", "PYTHONPATH", "PYTHONHOME",
  "RUBYOPT", "RUBYLIB", "PERL5OPT", "PERL5LIB", "PERL5DB",
  "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "CLASSPATH",
  "GIT_SSH", "GIT_SSH_COMMAND", "GIT_EXTERNAL_DIFF", "GIT_PAGER", "PAGER",
  "SUDO_ASKPASS", "SSH_ASKPASS", "OPENSSL_CONF", "OPENSSL_ENGINES",
  "ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ASAR", "DOTNET_STARTUP_HOOKS",
  "GLIBC_TUNABLES", "HOSTALIASES", "RESOLV_HOST_CONF", "IFS", "PSModulePath".toUpperCase(),
  "POWERSHELL_TELEMETRY_OPTOUT", "CHROME_FLAGS", "GNOME_DESKTOP_SESSION_ID",
]);
const DANGEROUS_ENV_PREFIX = [
  "LD_", "DYLD_", "_LD_", "CORECLR_", "ASPNETCORE_", "DOTNET_", "MALLOC_",
  "POWERSHELL_", "GIT_CONFIG", "npm_config_".toUpperCase(), "BASH_FUNC_",
];
export function dangerousToolEnvKeys(env: Record<string, string>): string[] {
  return Object.keys(env).filter((k) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) return true;
    const up = k.toUpperCase();
    return DANGEROUS_ENV_EXACT.has(up) || DANGEROUS_ENV_PREFIX.some((pre) => up.startsWith(pre));
  });
}
/** 工具字段展示净化：剥 bidi/零宽，防预览视觉重排。 */
function toolField(v: string): string {
  return stripBidiControls(v ?? "");
}

// ---------------- 工具模板常量（与后端预置对齐，前端可一键填表） ----------------
export const PRISM_TOOL_TEMPLATES: ToolRegistryEntry[] = [
  { id: "tool-dreamina", name: "即梦 CLI (dreamina)", kind: "cli", command: "dreamina", argsTemplate: ["{{input}}"], url: "", workdir: null, env: {}, timeoutSecs: 600, enabled: false, note: "默认禁用：确认已登录授权后手动启用。需登录/会员/积分，生成消耗积分" },
  { id: "tool-dreamina-canvas", name: "即梦画布 CLI (dreamina-canvas)", kind: "cli", command: "dreamina-canvas", argsTemplate: ["{{input}}"], url: "", workdir: null, env: {}, timeoutSecs: 600, enabled: false, note: "默认禁用：确认已登录授权后手动启用。需登录/会员/积分" },
  { id: "tool-libtv", name: "LibTV CLI (libtv)", kind: "cli", command: "libtv", argsTemplate: ["{{input}}"], url: "", workdir: null, env: {}, timeoutSecs: 600, enabled: false, note: "默认禁用：确认已登录授权后手动启用。需网页登录授权，生成消耗积分" },
  { id: "tool-jianying-mcp", name: "剪映 MCP（占位）", kind: "mcp_stdio", command: "", argsTemplate: [], url: "", workdir: null, env: {}, timeoutSecs: 120, enabled: false, note: "待填命令/地址；本地只有草稿技能无官方 MCP 配置" },
];

// ---------------- UI 暂存状态（编辑表单/测试结果，读 DOM 保存，不逐字 rerender） ----------------
export const prismUi = {
  templateEditorOpen: false,
  editingTemplateId: null as string | null,
  templateNotice: "",
  workOrderFilter: "all" as "all" | WorkOrderStatus,
  workOrderPositionFilter: "all" as string,
  editingToolId: null as string | null,
  toolFormOpen: false,
  toolNotice: "",
  toolTestInput: "",
  toolTestResults: {} as Record<string, RunRegistryToolResult>,
  toolTestingId: null as string | null,
  toolIoText: "",
  toolImportPreview: null as null | { entries: ToolRegistryEntry[]; renamed: string[]; skipped: string[] },
  editingUpstreamId: null as string | null,
  upstreamFormOpen: false,
  upstreamNotice: "",
  editingWorkOrderId: "" as string,
  busy: false,
};

export interface PrismCtx {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  callCommand(cmd: string, args?: Record<string, unknown>): Promise<boolean>;
  getState(): ManagerSnapshot | null;
  setState(s: ManagerSnapshot): void;
  rerender(): void;
  notice(msg: string): void;
  closeModal(): Promise<void>;
  setGroupsView(): void;
  isGroupEligible(state: ManagerSnapshot, acc: AccountRecord): boolean;
  saveMethodInjection(enabled: boolean): Promise<void>;
  openWorkOrders(): void;
  /** 0347 项4:打开苏杭汇采集面板——工单行内「采集」按钮的真实创建入口 */
  openShhCollect?(workOrderId: string): void;
}

const WORK_ORDER_STATUS_LABEL: Record<WorkOrderStatus, string> = {
  pending: "待处理",
  in_progress: "进行中",
  paused: "已暂停",
  done: "已完成",
  failed: "失败",
};

function fmtTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------------- 渲染：群聊创建弹窗模板区 ----------------
export function renderTeamTemplateSection(state: ManagerSnapshot, saving: boolean): string {
  const templates = effectiveTeamTemplates(state);
  const cards = templates
    .map((tpl) => {
      const roleText = tpl.roles.map((r) => `${r.name}·${r.title}`).join(" / ");
      return `
        <div class="skill-card">
          <div class="skill-card-head">
            <span class="skill-card-name">${prismEsc(tpl.name)}（${tpl.roles.length} 人 · ${prismEsc(tpl.workflowMode || "commander")}）</span>
            <div class="skill-card-ops">
              <button class="mini-btn primary-text" data-prism-tpl-create="${prismEsc(tpl.id)}" type="button" ${saving || prismUi.busy ? "disabled" : ""}>一键建群</button>
              <button class="mini-btn" data-prism-tpl-edit="${prismEsc(tpl.id)}" type="button" ${saving ? "disabled" : ""}>编辑</button>
              <button class="mini-btn danger-text" data-prism-tpl-delete="${prismEsc(tpl.id)}" type="button" ${saving ? "disabled" : ""}>删除</button>
            </div>
          </div>
          <div class="skill-card-desc">${prismEsc(roleText)}</div>
        </div>`;
    })
    .join("");
  const editing = prismUi.editingTemplateId
    ? templates.find((x) => x.id === prismUi.editingTemplateId)
    : undefined;
  const editor = prismUi.templateEditorOpen
    ? `
      <div class="skill-editor-box">
        <div class="skill-editor-title">${editing ? "编辑团队模板" : "新建团队模板"}</div>
        <input id="prism-tpl-name-input" class="modal-input" maxlength="32" placeholder="模板/群组名称" value="${prismEsc(editing?.name ?? "")}" />
        <select id="prism-tpl-mode-select" class="modal-input modal-select">
          ${["commander", "parallel", "review", "a2a_relay"]
            .map((m) => `<option value="${m}" ${(editing?.workflowMode ?? "commander") === m ? "selected" : ""}>${m}</option>`)
            .join("")}
        </select>
        <div class="preset-chips">
          ${effectivePrismMembers(state).map((m) => {
            const roleId = memberRoleId(m);
            const checked = editing ? editing.roles.some((x) => x.roleId === roleId) : roleId === "lead" || roleId === "audit";
            return `<label class="preset-chip" style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
              <input type="checkbox" data-prism-tpl-role="${prismEsc(roleId)}" ${checked ? "checked" : ""} />
              <span>${prismEsc(m.name)} · ${prismEsc(m.title)}</span></label>`;
          }).join("")}
        </div>
        <div class="skill-editor-actions">
          <button id="prism-tpl-cancel-btn" class="mini-btn" type="button">取消编辑</button>
          <button id="prism-tpl-save-btn" class="mini-btn primary-text" type="button">保存模板</button>
        </div>
      </div>`
    : "";
  return `
    <div class="modal-desc" style="margin-top:8px;">团队模板一键建群（按剩余额度给角色绑不同账号，绑不到的角色留空位并在群名明示，不阻断）</div>
    <div class="skills-list">${cards || `<div class="group-picker-empty">暂无团队模板</div>`}</div>
    ${prismUi.templateNotice ? `<div class="modal-hint">${prismEsc(prismUi.templateNotice)}</div>` : ""}
    <div class="skill-editor-actions">
      <button id="prism-tpl-new-btn" class="mini-btn primary-text" type="button" ${saving ? "disabled" : ""}>+ 新建模板</button>
    </div>
    ${editor}`;
}

// ---------------- 渲染：全局工单进度板 ----------------
// A00-R4-1224-0142:苏杭汇派发轨迹行——trace 消费展示。
// 台账在 localStorage(宿主 ingest 消费入账);读取全防御:无浏览器存储/畸形/跨 scope 一律空,
// 展示缺失不影响工单看板本体——宁缺毋假。
function shhTraceLedgerForRender(state: ManagerSnapshot): ShhTraceLedger | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(`prism:shh-traces:${prismOwnerKey(state)}`);
    return raw ? validShhTraceLedger(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function renderShhTraceLine(ledger: ShhTraceLedger | null, workOrderId: string): string {
  const rows = shhTracesForWorkOrder(ledger, workOrderId);
  if (!rows.length) return "";
  const items = rows.slice(-3).map((row) => {
    const label = SHH_TRACE_OUTCOME_LABEL[row.outcome] ?? row.outcome;
    const reason = row.reason ? ` — ${row.reason.slice(0, 80)}` : "";
    return `<div class="skill-card-desc shh-trace-row" data-shh-trace="${prismEsc(row.key)}">苏杭汇 · ${prismEsc(row.entrypoint)} · ${prismEsc(label)}${prismEsc(reason)}</div>`;
  });
  const more = rows.length > 3 ? `<div class="skill-card-desc">…共 ${rows.length} 条派发轨迹在册</div>` : "";
  return items.join("") + more;
}

export function renderWorkOrderBoard(state: ManagerSnapshot): string {
  const gate = teamGate(state);
  const orders = [...(state.workOrders ?? [])].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const counts = (s: WorkOrderStatus) => orders.filter((o) => o.status === s).length;
  const filter = prismUi.workOrderFilter;
  const posFilter = prismUi.workOrderPositionFilter;
  const shown = orders.filter(
    (o) =>
      (filter === "all" || o.status === filter) &&
      (posFilter === "all" || workOrderPositionId(state, o) === posFilter)
  );
  const posChips = [
    `<button class="mini-btn ${posFilter === "all" ? "primary-text" : ""}" data-prism-wo-position="all" type="button">全部岗位</button>`,
    ...effectiveTeamPositions(state).map(
      (pos) =>
        `<button class="mini-btn ${posFilter === pos.id ? "primary-text" : ""}" data-prism-wo-position="${prismEsc(pos.id)}" type="button">${prismEsc(pos.name)}</button>`
    ),
  ].join("");
  const groupName = (o: WorkOrder) =>
    o.sourceKind === "group"
      ? state.groupChats.find((g) => g.id === o.groupId)?.name ?? "群聊"
      : o.account
        ? state.accounts.find((a) => a.providerId === o.account!.providerId && a.uuid === o.account!.uuid)?.alias ?? "单聊"
        : "单聊";
  const chips = (["all", "pending", "in_progress", "paused", "done", "failed"] as const)
    .map((f) => {
      const label = f === "all" ? `全部 ${orders.length}` : `${WORK_ORDER_STATUS_LABEL[f]} ${counts(f)}`;
      return `<button class="mini-btn ${filter === f ? "primary-text" : ""}" data-prism-wo-filter="${f}" type="button">${label}</button>`;
    })
    .join("");
  const rows = shown
    .map((o) => {
      const taskEventLine = hiveTaskProjectionSummary(o.id, "real", state);
      const shhTraceLine = renderShhTraceLine(shhTraceLedgerForRender(state), o.id);
      const ops: string[] = [];
      if (gate.canWrite) {
        ops.push(`<button class="mini-btn" data-prism-wo-edit="${prismEsc(o.id)}" type="button">编辑</button>`);
        ops.push(`<button class="mini-btn danger-text" data-prism-wo-delete="${prismEsc(o.id)}" type="button">删除</button>`);
      }
      // A00-R4-1224-0347 项4:苏杭汇采集真实创建入口——经营工单(门店+平台绑定、原群、在途)
      // 行内发起;点击打开采集面板,经创建模块构造意图走宿主真实审批/执行/回读/复盘链
      if (gate.canWrite && o.sourceKind === "group" && o.storeId && o.platform && ["pending", "in_progress", "paused"].includes(o.status)) {
        ops.push(`<button class="mini-btn primary-text" data-shh-collect="${prismEsc(o.id)}" type="button">采集</button>`);
      }
      if (gate.canWrite && (o.status === "in_progress" || o.status === "pending"))
        ops.push(`<button class="mini-btn" data-prism-wo-status="paused" data-prism-wo-id="${prismEsc(o.id)}" type="button">暂停</button>`);
      if (gate.canWrite && (o.status === "paused" || o.status === "failed"))
        ops.push(`<button class="mini-btn primary-text" data-prism-wo-status="in_progress" data-prism-wo-id="${prismEsc(o.id)}" type="button">继续</button>`);
      if (gate.canWrite && o.status !== "done" && gate.canApprove)
        ops.push(`<button class="mini-btn primary-text" data-prism-wo-status="done" data-prism-wo-id="${prismEsc(o.id)}" type="button">审结</button>`);
      else if (gate.canWrite && o.status !== "done")
        ops.push(`<button class="mini-btn" data-prism-wo-status="done" data-prism-wo-id="${prismEsc(o.id)}" type="button">完成</button>`);
      const editForm = gate.canWrite && prismUi.editingWorkOrderId === o.id ? `
          <div class="skill-editor-box" data-prism-wo-form="${prismEsc(o.id)}">
            <input class="modal-input" data-wo-title="1" maxlength="80" placeholder="工单标题" value="${prismEsc(o.title)}" />
            <textarea class="modal-textarea" data-wo-content="1" rows="3" placeholder="工单内容">${prismEsc(o.content)}</textarea>
            <select class="modal-input modal-select" data-wo-position="1">
              <option value="">不指定岗位</option>
              ${effectiveTeamPositions(state).map((pos) => `<option value="${prismEsc(pos.id)}" ${workOrderPositionId(state, o) === pos.id ? "selected" : ""}>${prismEsc(pos.name)}</option>`).join("")}
            </select>
            <select class="modal-input modal-select" data-wo-status="1">
              ${(["pending", "in_progress", "paused", "done", "failed"] as WorkOrderStatus[]).map((st) => `<option value="${st}" ${o.status === st ? "selected" : ""}>${WORK_ORDER_STATUS_LABEL[st]}</option>`).join("")}
            </select>
            <div class="skill-editor-actions">
              <button class="mini-btn" data-prism-wo-edit-cancel="1" type="button">取消</button>
              <button class="mini-btn primary-text" data-prism-wo-save="${prismEsc(o.id)}" type="button">保存工单</button>
            </div>
          </div>` : "";
      return `
        <div class="skill-card">
          <div class="skill-card-head">
            <span class="skill-card-name">${prismEsc(o.title || o.content.slice(0, 40))}</span>
            <div class="skill-card-ops">${ops.join("")}</div>
          </div>
          <div class="skill-card-desc">${WORK_ORDER_STATUS_LABEL[o.status]} · ${o.sourceKind === "group" ? "群发" : "单发"} · ${prismEsc(groupName(o))}${(() => { const pid = workOrderPositionId(state, o); return pid ? ` · <span class="pr-position-tag">${prismEsc(teamPositionName(state, pid))}</span>` : ""; })()}${o.workflowMode ? ` · ${prismEsc(o.workflowMode)}` : ""} · ${fmtTime(o.updatedAtMs)}${o.lastError ? ` · ${prismEsc(o.lastError)}` : ""}</div>
          ${taskEventLine ? `<div class="skill-card-desc">${prismEsc(taskEventLine)}</div>` : ""}
          ${shhTraceLine}
          <div class="skill-card-desc">${prismEsc(o.content.slice(0, 160))}</div>
          ${editForm}
        </div>`;
    })
    .join("");
  return `
    <div class="mcp-section-box">
      <div class="mcp-section-title">全局工单进度（群发/单发自动建单，同内容在途自动去重）</div>
      <div class="wx-task-filter-row">${chips}</div>
      <div class="wx-task-filter-row">${posChips}</div>
      ${renderMuseInterconnectCompact(state)}
      <div class="skills-list">${rows || `<div class="group-picker-empty">暂无工单，发一条群消息或单聊消息后自动出现</div>`}</div>
    </div>`;
}

// ---------------- 渲染：方法注入开关 + 群抽屉可见 ----------------
export function renderMethodInjectionRow(state: ManagerSnapshot): string {
  const enabled = state.settings.roleMethodInjectionEnabled !== false;
  const methods = effectiveRoleMethods(state);
  return `
    <div class="mcp-section-box">
      <div class="mcp-section-title">岗位方法注入（折光 ${methods.length} 项）</div>
      <label class="modal-check-row">
        <input type="checkbox" class="setting-checkbox" data-prism-method-toggle="1" ${enabled ? "checked" : ""} />
        <span>发送时按成员 [prism-role:x] 自动注入匹配的岗位方法（默认开）</span>
      </label>
    </div>`;
}

export function renderPrismDrawerInfo(state: ManagerSnapshot, group: GroupChatRecord): string {
  const methods = effectiveRoleMethods(state);
  const enabled = state.settings.roleMethodInjectionEnabled !== false;
  const gate = teamGate(state);
  const rows = group.members
    .map((m) => {
      const role = group.memberRoles.find(
        (r) => r.member.providerId === m.providerId && r.member.uuid === m.uuid
      )?.role;
      const roleId = parsePrismRoleId(role);
      if (!roleId) return "";
      const n = methods.filter((x) => x.roleId === roleId && x.enabled).length;
      return `<div class="wx-drawer-kv"><span>${prismEsc(role ?? roleId)} <span class="pr-agent-tag">${prismEsc(agentAccountTag(state, m))}</span></span><strong>${n} 项方法</strong></div>`;
    })
    .filter(Boolean)
    .join("");
  const paused = groupAutoTeamPaused(group);
  const temps = groupTempMembers(group);
  const agentControls = gate.canWrite ? `
    <div class="wx-drawer-section-title">智能体开团</div>
    <div class="wx-drawer-card" data-prism-agent-controls="${prismEsc(group.id)}">
      <label class="modal-check-row">
        <input type="checkbox" class="setting-checkbox" data-prism-auto-team-pause="${prismEsc(group.id)}" ${paused ? "checked" : ""} />
        <span>暂停智能体（暂停后不再自动派单/招募，真实成员接管；发消息即优先）</span>
      </label>
      ${paused ? `<div class="modal-hint">智能体已暂停：总监开团标记与自动招募不会执行。</div>` : ""}
      <div class="modal-desc">让总监组队：输入任务，按需求分析自动招募专长智能体进群并拆工单（不弹窗确认，群里明示）。</div>
      <input class="modal-input" data-prism-director-team-input="1" maxlength="200" placeholder="如：给新品做一条 30 秒短视频并配小红书笔记" />
      <button class="wx-drawer-btn" data-prism-director-team="${prismEsc(group.id)}" type="button">让总监组队</button>
      <div class="modal-desc">临时拉专长智能体：选岗位临时进群，任务完成后一键退出（工单记录可审计）。</div>
      <select class="modal-input modal-select" data-prism-temp-position="1">
        ${effectiveTeamPositions(state).filter((pos) => pos.id !== "director").map((pos) => `<option value="${prismEsc(pos.id)}">${prismEsc(pos.name)}</option>`).join("")}
      </select>
      <button class="wx-drawer-btn" data-prism-temp-recruit="${prismEsc(group.id)}" type="button">临时拉专长智能体</button>
      ${temps.length ? `<div class="modal-desc">临时成员：${temps.map((t) => prismEsc(t.name)).join("、")}</div>
      <button class="wx-drawer-btn" data-prism-temp-exit="${prismEsc(group.id)}" type="button">临时成员一键退出</button>` : ""}
      <button class="wx-drawer-btn" data-prism-save-combo="${prismEsc(group.id)}" type="button">当前组合存为模板</button>
      <button class="wx-drawer-btn" data-prism-dissolve-group="${prismEsc(group.id)}" type="button">解散团队（保留群聊和历史）</button>
    </div>` : "";
  if (!rows && !agentControls) return "";
  return `
    ${rows ? `<div class="wx-drawer-section-title">岗位方法注入</div>
    <div class="wx-drawer-card">
      ${rows}
      <label class="modal-check-row">
        <input type="checkbox" class="setting-checkbox" data-prism-method-toggle="1" ${enabled ? "checked" : ""} />
        <span>注入开关（${enabled ? "开" : "关"}）</span>
      </label>
      <button class="wx-drawer-btn" data-prism-open-workorders="1" type="button">全局工单进度</button>
    </div>` : ""}
    ${agentControls}`;
}

// ---------------- 渲染：工具注册表 ----------------
export function renderToolRegistryTab(state: ManagerSnapshot): string {
  const gate = teamGate(state);
  const canEdit = gate.canAdmin;
  const allTools = state.toolRegistry ?? [];
  const tools = allTools.filter((tool) => toolVisibleToSession(state, tool));
  const editing = canEdit && prismUi.editingToolId ? allTools.find((x) => x.id === prismUi.editingToolId) : undefined;
  const rows = tools
    .map((tool) => {
      const res = prismUi.toolTestResults[tool.id];
      const resHtml = res
        ? res.ok
          ? `<div class="mcp-test-ok">${prismEsc((res.output || "OK").slice(0, 600))}</div>`
          : `<div class="mcp-test-err">${prismEsc(res.error || "测试失败")}</div>`
        : "";
      return `
        <div class="skill-card ${tool.enabled ? "" : "disabled"}">
          <div class="skill-card-head">
            <span class="skill-card-name">${prismEsc(tool.name)} <span class="ext-cap-badge">${prismEsc(tool.kind)}</span>${tool.enabled ? "" : "（停用）"}</span>
            <div class="skill-card-ops">
              ${gate.canWrite ? `<button class="mini-btn" data-prism-tool-test="${prismEsc(tool.id)}" type="button" ${prismUi.toolTestingId === tool.id ? "disabled" : ""}>${prismUi.toolTestingId === tool.id ? "运行中..." : "测试运行"}</button>` : ""}
              ${canEdit ? `<button class="mini-btn" data-prism-tool-edit="${prismEsc(tool.id)}" type="button">编辑</button>
              <button class="mini-btn danger-text" data-prism-tool-delete="${prismEsc(tool.id)}" type="button">删除</button>` : ""}
            </div>
          </div>
          <div class="skill-card-desc">${tool.command ? `命令：${prismEsc(toolField(tool.command))}` : ""}${tool.command && tool.url ? " · " : ""}${tool.url ? `URL：${prismEsc(toolField(tool.url))}` : ""}${!tool.command && !tool.url ? "（未填命令/地址）" : ""}${tool.argsTemplate.length ? ` ${prismEsc(toolField(tool.argsTemplate.join(" ")))}` : ""}${tool.note ? ` · ${prismEsc(toolField(tool.note))}` : ""}</div>
          <div class="skill-card-desc">可用岗位：${(tool.allowedPositions ?? []).length
            ? (tool.allowedPositions ?? []).map((id) => `<span class="pr-position-tag">${prismEsc(teamPositionName(state, id))}</span>`).join(" ")
            : `<span class="pr-position-tag">全员</span>`}</div>
          ${resHtml}
        </div>`;
    })
    .join("");
  const form = canEdit && prismUi.toolFormOpen
    ? `
      <div class="skill-editor-box">
        <div class="skill-editor-title">${editing ? "编辑工具" : "新增工具"}</div>
        <input id="prism-tool-name" class="modal-input" maxlength="60" placeholder="名称" value="${prismEsc(editing?.name ?? "")}" />
        <select id="prism-tool-kind" class="modal-input modal-select">
          ${(["cli", "mcp_stdio", "mcp_http"] as ToolKind[])
            .map((k) => `<option value="${k}" ${(editing?.kind ?? "cli") === k ? "selected" : ""}>${k}</option>`)
            .join("")}
        </select>
        <input id="prism-tool-command" class="modal-input" placeholder="命令（cli / mcp_stdio，如 dreamina）" value="${prismEsc(editing?.command ?? "")}" />
        <input id="prism-tool-args" class="modal-input" placeholder="参数模板，逗号分隔，{{input}} 为输入占位" value="${prismEsc((editing?.argsTemplate ?? ["{{input}}"]).join(","))}" />
        <input id="prism-tool-url" class="modal-input" placeholder="URL（mcp_http）" value="${prismEsc(editing?.url ?? "")}" />
        <input id="prism-tool-workdir" class="modal-input" placeholder="工作目录（可选）" value="${prismEsc(editing?.workdir ?? "")}" />
        <textarea id="prism-tool-env" class="modal-textarea code" rows="2" placeholder='环境变量 JSON，如 {"KEY":"value"}'>${prismEsc(editing && Object.keys(editing.env).length ? JSON.stringify(editing.env) : "")}</textarea>
        <input id="prism-tool-timeout" class="modal-input" type="number" min="1" max="3600" value="${editing?.timeoutSecs ?? 120}" />
        <input id="prism-tool-note" class="modal-input" maxlength="200" placeholder="备注（登录/会员/积分等）" value="${prismEsc(editing?.note ?? "")}" />
        <div class="modal-desc">可用岗位（不勾=全员可用；勾选后仅这些岗位成员可见）</div>
        <div class="preset-chips">
          ${effectiveTeamPositions(state).map((pos) => `<label class="preset-chip" style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
            <input type="checkbox" data-prism-tool-position="${prismEsc(pos.id)}" ${(editing?.allowedPositions ?? []).includes(pos.id) ? "checked" : ""} />
            <span>${prismEsc(pos.name)}</span></label>`).join("")}
        </div>
        <label class="modal-check-row"><input id="prism-tool-enabled" type="checkbox" class="setting-checkbox" ${editing?.enabled === false ? "" : "checked"} /><span>启用</span></label>
        <div class="skill-editor-actions">
          <button id="prism-tool-cancel-btn" class="mini-btn" type="button">取消</button>
          <button id="prism-tool-save-btn" class="mini-btn primary-text" type="button">保存工具</button>
        </div>
      </div>`
    : "";
  return `
    ${canEdit ? renderMethodInjectionRow(state) : ""}
    <div class="mcp-section-box">
      <div class="mcp-section-title">工具注册表（CLI / MCP，测试运行走后端 run_registry_tool）${canEdit ? "" : " · 按你的岗位显示可用工具"}</div>
      ${canEdit ? `<div class="mcp-btn-row">
        <button id="prism-tool-new-btn" class="mini-btn primary" type="button">+ 新增工具</button>
        ${PRISM_TOOL_TEMPLATES.map((x) => `<button class="mini-btn" data-prism-tool-template="${prismEsc(x.id)}" type="button">模板：${prismEsc(x.name)}</button>`).join("")}
      </div>` : ""}
      ${gate.canWrite ? `<label class="modal-desc">测试输入（替换参数模板 {{input}}）</label>
      <input id="prism-tool-test-input" class="modal-input" placeholder="如 --help 或一段提示词" value="${prismEsc(prismUi.toolTestInput)}" />` : ""}
      <div class="skills-list">${rows || `<div class="group-picker-empty">${canEdit ? "暂无工具，可用上方模板一键添加（dreamina / dreamina-canvas / libtv / 剪映 MCP 占位）" : "暂无你的岗位可用的工具"}</div>`}</div>
      ${form}
      ${prismUi.toolNotice ? `<div class="modal-hint">${prismEsc(prismUi.toolNotice)}</div>` : ""}
      ${canEdit ? `<div class="skill-editor-box">
        <div class="skill-editor-title">导入 / 导出 JSON</div>
        <textarea id="prism-tool-io" class="modal-textarea code" rows="4" placeholder="导出结果或待导入的工具 JSON 数组">${prismEsc(prismUi.toolIoText)}</textarea>
        <div class="skill-editor-actions">
          <button id="prism-tool-export-btn" class="mini-btn" type="button">导出到文本框</button>
          <button id="prism-tool-import-btn" class="mini-btn primary-text" type="button">预览导入</button>
        </div>
        ${prismUi.toolImportPreview ? `<div class="skill-editor-box">
          <div class="skill-editor-title">导入预览（确认后才写入；导入工具默认停用，需手动启用）</div>
          ${prismUi.toolImportPreview.entries.length ? prismUi.toolImportPreview.entries.map((e) => `<div class="skill-card-desc"><b>${prismEsc(toolField(e.name))}</b> · ${prismEsc(e.kind)}${e.command ? ` · 命令：${prismEsc(toolField(e.command))}` : ""}${e.url ? ` · URL：${prismEsc(toolField(e.url))}` : ""}${!e.command && !e.url ? " · 命令/地址：（空）" : ""}${e.argsTemplate.length ? ` ${prismEsc(toolField(e.argsTemplate.join(" ")))}` : ""}${e.workdir ? ` · 工作目录：${prismEsc(toolField(e.workdir))}` : ""}${Object.keys(e.env).length ? ` · 环境变量：${prismEsc(Object.entries(e.env).map(([k, v]) => `${toolField(k)}=${toolField(v).slice(0, 80)}`).join(", "))}` : ""}${e.note ? ` · 备注：${prismEsc(toolField(e.note))}` : ""} · 可用岗位：${(e.allowedPositions ?? []).length ? prismEsc((e.allowedPositions ?? []).map((id) => teamPositionName(state, id)).join("、")) : "全员"} · 停用</div>`).join("") : `<div class="skill-card-desc">没有可导入的工具。</div>`}
          ${prismUi.toolImportPreview.renamed.length ? `<div class="modal-hint">id 与现有/内置工具冲突，已改名不覆盖：${prismEsc(prismUi.toolImportPreview.renamed.join("；"))}</div>` : ""}
          ${prismUi.toolImportPreview.skipped.length ? `<div class="modal-hint">已跳过：${prismEsc(prismUi.toolImportPreview.skipped.join("；"))}</div>` : ""}
          <div class="skill-editor-actions">
            <button id="prism-tool-import-cancel-btn" class="mini-btn" type="button">取消导入</button>
            <button id="prism-tool-import-confirm-btn" class="mini-btn primary-text" type="button" ${prismUi.toolImportPreview.entries.length ? "" : "disabled"}>确认导入 ${prismUi.toolImportPreview.entries.length} 项（默认停用）</button>
          </div>
        </div>` : ""}
      </div>` : ""}
    </div>`;
}

// ---------------- 渲染：网关上游 ----------------
export function renderGatewayUpstreams(state: ManagerSnapshot): string {
  const ups = state.gatewayUpstreams ?? [];
  const editing = prismUi.editingUpstreamId ? ups.find((x) => x.id === prismUi.editingUpstreamId) : undefined;
  const rows = ups
    .map(
      (u) => `
        <div class="skill-card ${u.enabled ? "" : "disabled"}">
          <div class="skill-card-head">
            <span class="skill-card-name">${prismEsc(u.name)}${u.enabled ? "" : "（停用）"}</span>
            <div class="skill-card-ops">
              <button class="mini-btn" data-prism-up-edit="${prismEsc(u.id)}" type="button">编辑</button>
              <button class="mini-btn danger-text" data-prism-up-delete="${prismEsc(u.id)}" type="button">删除</button>
            </div>
          </div>
          <div class="skill-card-desc">${prismEsc(u.baseUrl)} · 模型映射 ${Object.keys(u.modelMap).length} 项${Object.keys(u.modelMap).length ? `（${prismEsc(Object.entries(u.modelMap).map(([k, v]) => `${k}→${v}`).join("，"))}）` : ""}</div>
        </div>`
    )
    .join("");
  const form = prismUi.upstreamFormOpen
    ? `
      <div class="skill-editor-box">
        <div class="skill-editor-title">${editing ? "编辑上游" : "新增上游"}</div>
        <input id="prism-up-name" class="modal-input" maxlength="60" placeholder="名称" value="${prismEsc(editing?.name ?? "")}" />
        <input id="prism-up-base" class="modal-input" placeholder="Base URL，如 https://api.example.com/v1" value="${prismEsc(editing?.baseUrl ?? "")}" />
        <input id="prism-up-key" class="modal-input" type="password" placeholder="API Key" value="${prismEsc(editing?.apiKey ?? "")}" />
        <textarea id="prism-up-modelmap" class="modal-textarea code" rows="3" placeholder='模型映射 JSON，如 {"muse-pool":"gpt-4o"}'>${prismEsc(editing && Object.keys(editing.modelMap).length ? JSON.stringify(editing.modelMap, null, 2) : "")}</textarea>
        <label class="modal-check-row"><input id="prism-up-enabled" type="checkbox" class="setting-checkbox" ${editing?.enabled === false ? "" : "checked"} /><span>启用</span></label>
        <div class="skill-editor-actions">
          <button id="prism-up-cancel-btn" class="mini-btn" type="button">取消</button>
          <button id="prism-up-save-btn" class="mini-btn primary-text" type="button">保存上游</button>
        </div>
      </div>`
    : "";
  return `
    <div class="mcp-section-box">
      <div class="mcp-section-title">网关上游（OpenAI 兼容转发，/v1/models 列模型映射，chat 按映射转发到启用上游）</div>
      <div class="mcp-btn-row"><button id="prism-up-new-btn" class="mini-btn primary" type="button">+ 新增上游</button></div>
      <div class="skills-list">${rows || `<div class="group-picker-empty">暂无上游，添加后网关可按模型映射转发</div>`}</div>
      ${form}
      ${prismUi.upstreamNotice ? `<div class="modal-hint">${prismEsc(prismUi.upstreamNotice)}</div>` : ""}
    </div>`;
}

// ---------------- 一键建群 ----------------
async function createGroupFromTemplate(ctx: PrismCtx, tpl: TeamTemplate): Promise<void> {
  const state = ctx.getState();
  if (!state || prismUi.busy || !teamGate(state).canWrite) return;
  prismUi.busy = true;
  prismUi.templateNotice = "";
  ctx.rerender();
  try {
    // 绑号公共逻辑：优先成员库绑定账号，额度不足换同类型，其余按剩余额度排序
    const members = tpl.roles.map((slot) => {
      const pos = PRISM_ROLE_TO_POSITION[slot.roleId] ?? "";
      const hit = effectivePrismMembers(state).find((m) => memberRoleId(m) === slot.roleId);
      return hit ?? memberOrSynthetic(state, pos);
    });
    const bindResult = bindAccountsForMembers(state, members, {
      isEligible: (st, acc) => ctx.isGroupEligible(st, acc),
    });
    const bound = bindResult.bound.map((b) => ({ slot: b.slot, member: b.account }));
    const unbound = bindResult.unbound.map((m) => memberSlot(m));
    if (bound.length === 0) {
      prismUi.templateNotice = "没有可用账号（需已登录且可入群），未建群。先登录账号或添加 API/CLI 成员。";
      return;
    }
    const suffix = unbound.length ? `（缺${unbound.map((r) => r.name).join("、")}）` : "";
    const name = `${tpl.name}${suffix}`.slice(0, 32);
    const beforeIds = new Set(state.groupChats.map((g) => g.id));
    const ok = await ctx.callCommand("create_group_chat", {
      name,
      members: bound.map((b) => b.member),
    });
    if (!ok) {
      prismUi.templateNotice = "建群失败，见弹窗错误提示。";
      return;
    }
    const after = ctx.getState();
    // 防串号（R2-F09）：新建群须同时满足新 id + 群名 + 成员集一致且候选唯一，
    // 并发同步/导入新增的他群不认领、不覆盖其 sharedContext/memberRoles。
    const wantMembers = new Set(bound.map((b) => accountKeyId(b.member)));
    const candidates = (after?.groupChats ?? []).filter((g) =>
      !beforeIds.has(g.id) &&
      g.name === name &&
      g.members.length === wantMembers.size &&
      g.members.every((m) => wantMembers.has(accountKeyId(m)))
    );
    const group = candidates.length === 1 ? candidates[0] : undefined;
    if (!group) {
      prismUi.templateNotice = "群已创建但未定位到新群，角色绑定未写入，请在群设置里手动配置。";
      await ctx.closeModal();
      return;
    }
    ctx.setGroupsView();
    const rolesSaved = await ctx.callCommand("update_group_knowledge", {
      groupId: group.id,
      sharedContext: `${withAutoTeamProtocol(group.sharedContext ?? "")}\n${prismTemplateMark(tpl.id)}`,
      sharedSkills: group.sharedSkills ?? [],
      memberRoles: bound.map((b) => ({
        member: b.member,
        role: prismRoleLabel(b.slot),
        cueAgentUid: null,
        workNote: "",
        workNoteUpdatedAtMs: 0,
      })),
    });
    if (!rolesSaved) {
      prismUi.templateNotice = "群已创建，成员岗位保存失败。请在群设置里补全岗位。";
      return;
    }
    const commander = bound.find((b) => b.slot.roleId === "lead") ?? bound[0];
    const workflowSaved = await ctx.callCommand("update_group_workflow", {
      groupId: group.id,
      workflowMode: tpl.workflowMode || "commander",
      maxRelayHops: 2,
      commander: commander.member,
    });
    if (!workflowSaved) {
      prismUi.templateNotice = "群和岗位已保存，指挥官设置失败。请在群设置里确认。";
      return;
    }
    await ctx.closeModal();
    ctx.notice(
      unbound.length
        ? `已建群「${name}」，${unbound.map((r) => `${r.name}·${r.title}`).join("、")} 暂无账号绑定（留空位）`
        : `已建群「${name}」，${bound.length} 个角色已绑账号，指挥官为${commander.slot.name}${bindResult.notes.length ? `。${bindResult.notes.join("")}` : ""}`
    );
  } finally {
    prismUi.busy = false;
    ctx.rerender();
    if (prismUi.templateNotice) ctx.notice(prismUi.templateNotice);
  }
}

// ---------------- 事件绑定（main.ts bindEvents 内调用一次） ----------------
function val(id: string): string {
  return document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id)?.value ?? "";
}
function checked(id: string): boolean {
  return document.querySelector<HTMLInputElement>(id)?.checked ?? false;
}
function parseJsonRecord(text: string): Record<string, string> | null {
  const t = text.trim();
  if (!t) return {};
  try {
    const parsed = JSON.parse(t) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) out[k] = String(v);
    return out;
  } catch {
    return null;
  }
}

export function bindPrismEvents(ctx: PrismCtx): void {
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tpl-create]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const state = ctx.getState();
      const tpl = state ? effectiveTeamTemplates(state).find((x) => x.id === btn.dataset.prismTplCreate) : undefined;
      if (tpl) void createGroupFromTemplate(ctx, tpl);
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tpl-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prismUi.editingTemplateId = btn.dataset.prismTplEdit ?? null;
      prismUi.templateEditorOpen = true;
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tpl-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismTplDelete;
      if (!id) return;
      await ctx.callCommand("delete_team_template", { id });
      prismUi.templateNotice = "模板已删除（若为内置默认且后端未落库，刷新后可能恢复默认四组）。";
      ctx.rerender();
    });
  });
  document.querySelector("#prism-tpl-new-btn")?.addEventListener("click", () => {
    prismUi.editingTemplateId = null;
    prismUi.templateEditorOpen = true;
    ctx.rerender();
  });
  document.querySelector("#prism-tpl-cancel-btn")?.addEventListener("click", () => {
    prismUi.templateEditorOpen = false;
    prismUi.editingTemplateId = null;
    ctx.rerender();
  });
  document.querySelector("#prism-tpl-save-btn")?.addEventListener("click", async () => {
    const name = val("#prism-tpl-name-input").trim();
    const roleIds = Array.from(
      document.querySelectorAll<HTMLInputElement>("[data-prism-tpl-role]:checked")
    ).map((x) => x.dataset.prismTplRole ?? "");
    if (!name || roleIds.length === 0) {
      prismUi.templateNotice = "请填模板名称并至少勾选一个角色。";
      ctx.rerender();
      return;
    }
    const now = Date.now();
    const state = ctx.getState();
    const existing = state
      ? effectiveTeamTemplates(state).find((x) => x.id === prismUi.editingTemplateId)
      : undefined;
    const template: TeamTemplate = {
      id: existing?.id ?? `prism-tpl-${now.toString(36)}`,
      name,
      roles: roleIds.map((roleId) => {
        const m = state ? effectivePrismMembers(state).find((x) => memberRoleId(x) === roleId) : undefined;
        return m ? memberSlot(m) : slots([roleId])[0] ?? { roleId, name: roleId, title: "" };
      }),
      workflowMode: val("#prism-tpl-mode-select") || "commander",
      createdAtMs: existing?.createdAtMs || now,
      updatedAtMs: now,
    };
    const ok = await ctx.callCommand("save_team_template", { template });
    prismUi.templateNotice = ok ? `模板「${name}」已保存。` : "模板保存失败，见提示。";
    if (ok) {
      prismUi.templateEditorOpen = false;
      prismUi.editingTemplateId = null;
    }
    ctx.rerender();
  });

  // 工单板
  document.querySelectorAll<HTMLButtonElement>("[data-prism-wo-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prismUi.workOrderFilter = (btn.dataset.prismWoFilter as typeof prismUi.workOrderFilter) ?? "all";
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-wo-position]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prismUi.workOrderPositionFilter = btn.dataset.prismWoPosition ?? "all";
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-wo-status]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismWoId;
      const status = btn.dataset.prismWoStatus as WorkOrderStatus | undefined;
      if (!id || !status) return;
      const beforeOrder = ctx.getState()?.workOrders?.find((item) => item.id === id);
      const ok = await ctx.callCommand("set_work_order_status", { id, status });
      if (ok) {
        const state = ctx.getState();
        const order = state?.workOrders?.find((item) => item.id === id);
        const kind = lifecycleKindForWorkOrderTransition(beforeOrder?.status, order?.status);
        if (order && kind) {
          queueHiveTaskEventsAndSync(ctx, [workOrderLifecycleEventFromOrder(
            order,
            kind,
            hiveTaskEventDeviceId(state),
          )], { force: true });
        }
      }
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-prism-open-workorders]").forEach((btn) => {
    btn.addEventListener("click", () => ctx.openWorkOrders());
  });
  document.querySelector("#prism-open-workorders-btn")?.addEventListener("click", () => ctx.openWorkOrders());

  // 工单板编辑/删除（删除不弹确认，撤销=重建工单，新 id）
  document.querySelectorAll<HTMLButtonElement>("[data-shh-collect]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.shhCollect ?? "";
      if (id && ctx.openShhCollect) ctx.openShhCollect(id);
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-wo-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prismUi.editingWorkOrderId = btn.dataset.prismWoEdit ?? "";
      ctx.rerender();
    });
  });
  document.querySelector("[data-prism-wo-edit-cancel]")?.addEventListener("click", () => {
    prismUi.editingWorkOrderId = "";
    ctx.rerender();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-wo-save]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismWoSave;
      const form = btn.closest<HTMLElement>("[data-prism-wo-form]");
      if (!id || !form) return;
      const get = (sel: string) =>
        form.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(sel)?.value ?? "";
      try {
        await snapshotInvoke(ctx, "update_work_order", {
          id,
          title: get("[data-wo-title]").trim() || null,
          content: get("[data-wo-content]"),
          position: get("[data-wo-position]"),
          status: get("[data-wo-status]") || null,
        });
        prismUi.editingWorkOrderId = "";
        ctx.notice("工单已保存");
      } catch (err) {
        ctx.notice(`保存工单失败：${String(err)}`);
      }
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-wo-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismWoDelete;
      const order = ctx.getState()?.workOrders?.find((o) => o.id === id);
      if (!id || !order) return;
      try {
        await snapshotInvoke(ctx, "delete_work_order", { id });
        showUndoToast(`已删除工单「${order.title || order.content.slice(0, 24)}」（撤销将重建，新 id）`, async () => {
          await createWorkOrderFor(ctx, {
            title: order.title || order.content.slice(0, 40),
            content: order.content,
            groupId: order.groupId,
            position: order.position ?? "",
            workflowMode: order.workflowMode,
          });
          ctx.rerender();
        });
      } catch (err) {
        ctx.notice(`删除工单失败：${String(err)}`);
      }
      ctx.rerender();
    });
  });

  // 群抽屉智能体开团控制（暂停/组队/临时招募退出/存模板/解散）
  document.querySelectorAll<HTMLInputElement>("[data-prism-auto-team-pause]").forEach((cb) => {
    cb.addEventListener("change", async () => {
      const groupId = cb.dataset.prismAutoTeamPause;
      const group = ctx.getState()?.groupChats.find((g) => g.id === groupId);
      if (!groupId || !group) return;
      try {
        await snapshotInvoke(ctx, "update_group_knowledge", {
          groupId,
          sharedContext: setAutoTeamPausedInContext(group.sharedContext ?? "", cb.checked),
          sharedSkills: group.sharedSkills ?? [],
          memberRoles: group.memberRoles ?? [],
        });
        ctx.notice(cb.checked ? "智能体已暂停，真实成员接管" : "智能体已恢复，可自动派单/招募");
        await snapshotInvoke(ctx, "send_group_message", {
          groupId,
          content: cb.checked
            ? "【智能体暂停】真实成员已接管，自动派单/招募暂停；真实成员发消息优先。"
            : "【智能体恢复】自动派单/招募已恢复，总监可按需开团。",
          targetMembers: null, autoChannels: null, replyToId: null,
        }).catch(() => {});
      } catch (err) {
        ctx.notice(`切换暂停失败：${String(err)}`);
      }
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-director-team]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const groupId = btn.dataset.prismDirectorTeam;
      const box = btn.closest<HTMLElement>("[data-prism-agent-controls]");
      const input = box?.querySelector<HTMLInputElement>("[data-prism-director-team-input]");
      const text = input?.value.trim() ?? "";
      const state = ctx.getState();
      if (!groupId || !state) return;
      if (!text) { ctx.notice("先写一句任务，再让总监组队"); input?.focus(); return; }
      const analysis = analyzeRequirement(text, leadMember(state).name);
      if (analysis.vague) { ctx.notice(analysis.question); input?.focus(); return; }
      try {
        const result = await recruitIntoGroup(ctx, groupId, analysis.positionIds,
          `总监按任务组队：${analysis.summary}`,
          { isEligible: (st, acc) => ctx.isGroupEligible(st, acc), summary: analysis.summary });
        if (result.bound.length) ctx.notice(`已招募 ${result.bound.map((b) => b.member.name).join("、")} 进群并拆工单`);
      } catch (err) {
        ctx.notice(`组队失败：${String(err)}`);
      }
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-temp-recruit]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const groupId = btn.dataset.prismTempRecruit;
      const box = btn.closest<HTMLElement>("[data-prism-agent-controls]");
      const positionId = box?.querySelector<HTMLSelectElement>("[data-prism-temp-position]")?.value ?? "";
      const state = ctx.getState();
      if (!groupId || !positionId || !state) return;
      try {
        const result = await recruitIntoGroup(ctx, groupId, [positionId],
          `临时需要${teamPositionName(state, positionId)}专长支援`,
          { temporary: true, isEligible: (st, acc) => ctx.isGroupEligible(st, acc), summary: `${teamPositionName(state, positionId)}临时支援` });
        if (result.bound.length) ctx.notice(`临时成员 ${result.bound.map((b) => b.member.name).join("、")} 已进群`);
      } catch (err) {
        ctx.notice(`临时招募失败：${String(err)}`);
      }
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-temp-exit]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const groupId = btn.dataset.prismTempExit;
      if (!groupId) return;
      try {
        const n = await exitTemporaryMembers(ctx, groupId);
        if (n) ctx.notice(`${n} 位临时成员已退出`);
      } catch (err) {
        ctx.notice(`退出失败：${String(err)}`);
      }
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-save-combo]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const groupId = btn.dataset.prismSaveCombo;
      const state = ctx.getState();
      const group = state?.groupChats.find((g) => g.id === groupId);
      if (!group || !state) return;
      const members = (group.memberRoles ?? [])
        .map((r) => parsePrismRoleId(r.role))
        .filter((x): x is string => Boolean(x))
        .map((roleId) => effectivePrismMembers(state).find((m) => memberRoleId(m) === roleId))
        .filter((m): m is PrismMember => Boolean(m));
      if (!members.length) { ctx.notice("当前群没有可保存的角色组合"); return; }
      try {
        await saveComboAsTemplate(ctx, `${group.name}组合`, members);
        ctx.notice(`组合已存为模板「${group.name}组合」，可在发起对话一键建群`);
      } catch (err) {
        ctx.notice(`保存模板失败：${String(err)}`);
      }
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-dissolve-group]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const groupId = btn.dataset.prismDissolveGroup;
      const group = ctx.getState()?.groupChats.find((g) => g.id === groupId);
      if (!groupId || !group) return;
      try {
        await dissolveTeam(ctx, groupId);
      } catch (err) {
        ctx.notice(`解散失败：${String(err)}`);
      }
      ctx.rerender();
    });
  });

  // 方法注入开关（抽屉 + 工具页共用）
  document.querySelectorAll<HTMLInputElement>("[data-prism-method-toggle]").forEach((cb) => {
    cb.addEventListener("change", () => {
      void ctx.saveMethodInjection(cb.checked);
    });
  });

  // 工具注册表
  document.querySelector("#prism-tool-new-btn")?.addEventListener("click", () => {
    prismUi.editingToolId = null;
    prismUi.toolFormOpen = true;
    ctx.rerender();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tool-template]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tpl = PRISM_TOOL_TEMPLATES.find((x) => x.id === btn.dataset.prismToolTemplate);
      if (!tpl) return;
      const ok = await ctx.callCommand("save_tool_registry_entry", { entry: { ...tpl } });
      prismUi.toolNotice = ok ? `已添加模板工具「${tpl.name}」${tpl.note ? `（${tpl.note}）` : ""}` : "添加失败，见提示。";
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tool-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prismUi.editingToolId = btn.dataset.prismToolEdit ?? null;
      prismUi.toolFormOpen = true;
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tool-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismToolDelete;
      if (!id) return;
      await ctx.callCommand("delete_tool_registry_entry", { id });
      if (prismUi.editingToolId === id) {
        prismUi.editingToolId = null;
        prismUi.toolFormOpen = false;
      }
      ctx.rerender();
    });
  });
  document.querySelector("#prism-tool-cancel-btn")?.addEventListener("click", () => {
    prismUi.toolFormOpen = false;
    prismUi.editingToolId = null;
    ctx.rerender();
  });
  document.querySelector("#prism-tool-save-btn")?.addEventListener("click", async () => {
    const name = val("#prism-tool-name").trim();
    if (!name) {
      prismUi.toolNotice = "请填工具名称。";
      ctx.rerender();
      return;
    }
    const env = parseJsonRecord(val("#prism-tool-env"));
    if (env === null) {
      prismUi.toolNotice = "环境变量 JSON 格式不对，未保存。";
      ctx.rerender();
      return;
    }
    const badEnvKeys = dangerousToolEnvKeys(env);
    if (badEnvKeys.length) {
      prismUi.toolNotice = `环境变量含危险键（${badEnvKeys.join(", ")}），已拒绝保存：这类键可劫持命令执行。`;
      ctx.rerender();
      return;
    }
    const entry: ToolRegistryEntry = {
      id: prismUi.editingToolId ?? `tool-${Date.now().toString(36)}`,
      name,
      kind: (val("#prism-tool-kind") as ToolKind) || "cli",
      command: val("#prism-tool-command").trim(),
      argsTemplate: val("#prism-tool-args").split(",").map((x) => x.trim()).filter(Boolean),
      url: val("#prism-tool-url").trim(),
      workdir: val("#prism-tool-workdir").trim() || null,
      env,
      timeoutSecs: Math.max(1, Math.min(3600, Number(val("#prism-tool-timeout")) || 120)),
      enabled: checked("#prism-tool-enabled"),
      note: val("#prism-tool-note").trim(),
      allowedPositions: Array.from(
        document.querySelectorAll<HTMLInputElement>("[data-prism-tool-position]:checked")
      ).map((x) => x.dataset.prismToolPosition ?? "").filter(Boolean),
    };
    const ok = await ctx.callCommand("save_tool_registry_entry", { entry });
    prismUi.toolNotice = ok ? `工具「${name}」已保存。` : "工具保存失败，见提示。";
    if (ok) {
      prismUi.toolFormOpen = false;
      prismUi.editingToolId = null;
    }
    ctx.rerender();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tool-test]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismToolTest;
      if (!id || prismUi.toolTestingId) return;
      prismUi.toolTestInput = val("#prism-tool-test-input");
      prismUi.toolTestingId = id;
      ctx.rerender();
      try {
        prismUi.toolTestResults[id] = await ctx.invoke<RunRegistryToolResult>("run_registry_tool", {
          id,
          input: prismUi.toolTestInput,
        });
      } catch (err) {
        prismUi.toolTestResults[id] = { ok: false, output: "", error: String(err) };
      } finally {
        prismUi.toolTestingId = null;
        ctx.rerender();
      }
    });
  });
  document.querySelector("#prism-tool-export-btn")?.addEventListener("click", () => {
    const state = ctx.getState();
    prismUi.toolIoText = JSON.stringify(state?.toolRegistry ?? [], null, 2);
    prismUi.toolNotice = "已导出到文本框，可复制保存。";
    ctx.rerender();
  });
  document.querySelector("#prism-tool-import-btn")?.addEventListener("click", () => {
    prismUi.toolIoText = val("#prism-tool-io");
    prismUi.toolImportPreview = null;
    if (prismUi.toolIoText.length > 1024 * 1024) {
      prismUi.toolNotice = "导入文本超过 1MB，未导入。";
      ctx.rerender();
      return;
    }
    let list: unknown[] = [];
    try {
      const parsed = JSON.parse(prismUi.toolIoText) as unknown;
      if (!Array.isArray(parsed)) throw new Error("not array");
      list = parsed;
    } catch {
      prismUi.toolNotice = "导入 JSON 不是工具数组，未导入。";
      ctx.rerender();
      return;
    }
    if (list.length > 100) {
      prismUi.toolNotice = `导入条数 ${list.length} 超过上限 100，未导入。`;
      ctx.rerender();
      return;
    }
    const state = ctx.getState();
    const takenIds = new Set<string>([
      ...(state?.toolRegistry ?? []).map((x) => x.id),
      ...PRISM_TOOL_TEMPLATES.map((x) => x.id),
    ]);
    const entries: ToolRegistryEntry[] = [];
    const renamed: string[] = [];
    const skipped: string[] = [];
    const validKinds: ToolKind[] = ["cli", "mcp_stdio", "mcp_http"];
    list.forEach((raw, idx) => {
      const entry = (raw && typeof raw === "object" ? raw : {}) as Partial<ToolRegistryEntry>;
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      if (!name) { skipped.push(`第 ${idx + 1} 项无名称`); return; }
      let id = typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : `tool-${Date.now().toString(36)}-${idx}`;
      if (takenIds.has(id)) {
        const next = `${id}-imported-${Date.now().toString(36)}-${idx}`;
        renamed.push(`${name}：${id} → ${next}`);
        id = next;
      }
      takenIds.add(id);
      const env: Record<string, string> = {};
      if (entry.env && typeof entry.env === "object" && !Array.isArray(entry.env)) {
        for (const [k, v] of Object.entries(entry.env)) {
          if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
          env[stripBidiControls(k)] = stripBidiControls(String(v));
        }
      }
      const badKeys = dangerousToolEnvKeys(env);
      for (const k of badKeys) delete env[k];
      if (badKeys.length) skipped.push(`${name}：危险环境变量已剔除（${badKeys.join(", ")}）`);
      entries.push({
        id,
        name: stripBidiControls(name).slice(0, 60),
        kind: validKinds.includes(entry.kind as ToolKind) ? (entry.kind as ToolKind) : "cli",
        command: typeof entry.command === "string" ? stripBidiControls(entry.command) : "",
        argsTemplate: Array.isArray(entry.argsTemplate) ? entry.argsTemplate.filter((x): x is string => typeof x === "string").map(stripBidiControls) : [],
        url: typeof entry.url === "string" ? stripBidiControls(entry.url) : "",
        workdir: typeof entry.workdir === "string" && entry.workdir ? stripBidiControls(entry.workdir) : null,
        env,
        timeoutSecs: Math.max(1, Math.min(3600, Number(entry.timeoutSecs) || 120)),
        enabled: false, // 导入默认停用，确认命令无误后手动启用
        note: typeof entry.note === "string" ? stripBidiControls(entry.note).slice(0, 200) : "",
        allowedPositions: Array.isArray(entry.allowedPositions)
          ? entry.allowedPositions.filter((x): x is string => typeof x === "string" && Boolean(x))
          : [],
      });
    });
    prismUi.toolImportPreview = { entries, renamed, skipped };
    prismUi.toolNotice = `已生成导入预览：${entries.length} 项可导入（默认停用），请核对命令后确认。`;
    ctx.rerender();
  });
  document.querySelector("#prism-tool-import-cancel-btn")?.addEventListener("click", () => {
    prismUi.toolImportPreview = null;
    prismUi.toolNotice = "已取消导入，未写入任何工具。";
    ctx.rerender();
  });
  document.querySelector("#prism-tool-import-confirm-btn")?.addEventListener("click", async () => {
    const preview = prismUi.toolImportPreview;
    if (!preview) return;
    // 确认时再查 id 冲突（预览期间可能新增同 id 工具），冲突则停下重新预览，不覆盖
    const state = ctx.getState();
    const existing = new Set((state?.toolRegistry ?? []).map((x) => x.id));
    const conflict = preview.entries.find((e) => existing.has(e.id));
    if (conflict) {
      prismUi.toolImportPreview = null;
      prismUi.toolNotice = `工具 id「${conflict.id}」已存在，为避免覆盖已取消导入，请重新预览。`;
      ctx.rerender();
      return;
    }
    let okCount = 0;
    for (const entry of preview.entries) {
      if (await ctx.callCommand("save_tool_registry_entry", { entry })) okCount += 1;
    }
    prismUi.toolImportPreview = null;
    prismUi.toolNotice = `导入完成：${okCount}/${preview.entries.length} 项已保存（默认停用，核对命令后手动启用）。`;
    ctx.rerender();
  });

  // 网关上游
  document.querySelector("#prism-up-new-btn")?.addEventListener("click", () => {
    prismUi.editingUpstreamId = null;
    prismUi.upstreamFormOpen = true;
    ctx.rerender();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-up-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prismUi.editingUpstreamId = btn.dataset.prismUpEdit ?? null;
      prismUi.upstreamFormOpen = true;
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-up-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismUpDelete;
      if (!id) return;
      await ctx.callCommand("delete_gateway_upstream", { id });
      if (prismUi.editingUpstreamId === id) {
        prismUi.editingUpstreamId = null;
        prismUi.upstreamFormOpen = false;
      }
      ctx.rerender();
    });
  });
  document.querySelector("#prism-up-cancel-btn")?.addEventListener("click", () => {
    prismUi.upstreamFormOpen = false;
    prismUi.editingUpstreamId = null;
    ctx.rerender();
  });
  document.querySelector("#prism-up-save-btn")?.addEventListener("click", async () => {
    const name = val("#prism-up-name").trim();
    const baseUrl = val("#prism-up-base").trim();
    if (!name || !baseUrl) {
      prismUi.upstreamNotice = "请填上游名称与 Base URL。";
      ctx.rerender();
      return;
    }
    const modelMap = parseJsonRecord(val("#prism-up-modelmap"));
    if (modelMap === null) {
      prismUi.upstreamNotice = "模型映射 JSON 格式不对，未保存。";
      ctx.rerender();
      return;
    }
    const upstream: GatewayUpstream = {
      id: prismUi.editingUpstreamId ?? `upstream-${Date.now().toString(36)}`,
      name,
      baseUrl,
      apiKey: val("#prism-up-key").trim(),
      modelMap,
      enabled: checked("#prism-up-enabled"),
    };
    const ok = await ctx.callCommand("save_gateway_upstream", { upstream });
    prismUi.upstreamNotice = ok ? `上游「${name}」已保存。` : "上游保存失败，见提示。";
    if (ok) {
      prismUi.upstreamFormOpen = false;
      prismUi.editingUpstreamId = null;
    }
    ctx.rerender();
  });
}
