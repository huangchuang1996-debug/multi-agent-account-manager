// B03 后台审批统一待办归约：只消费 ManagerSnapshot 中已脱敏同步的审批事实，
// 不触发审批、不读凭据、不把成员页上下文当作可见性的前提。
import type {
  ApprovalActionRecord,
  ApprovalEvent,
  ApprovalEventKind,
  ApprovalGrant,
  ManagerSnapshot,
} from "./types";

export type ApprovalInboxStatus =
  | "pending"
  | "supplement"
  | "rejected"
  | "expired"
  | "withdrawn"
  | "unknown"
  | "failed"
  | "duplicate"
  | "sent"
  | "completed";

export interface ApprovalInboxItem {
  id: string;
  dedupeKey: string;
  status: ApprovalInboxStatus;
  actionable: boolean;
  title: string;
  body: string;
  atMs: number;
  updatedAtMs: number;
  eventKind: ApprovalEventKind;
  eventIds: string[];
  occurrences: number;
  grantId: string;
  workOrderId: string;
  approvalId: string;
  actionKey: string;
  groupId: string | null;
  targetAlias: string;
  tool: string;
  action: string;
  supplementDelta: string[];
}

interface InboxOutcome {
  status: ApprovalInboxStatus;
  atMs: number;
  reason: string;
}

export const APPROVAL_INBOX_TERMINAL_VISIBLE_MS = 24 * 3600 * 1000;

const REQUEST_EVENT_KINDS = new Set<ApprovalEventKind>([
  "manual_required",
  "supplement_required",
  "scope_rejected",
  "decision_result_unknown",
  "decision_failed",
  "duplicate_held",
]);

const ACTION_LABELS: Record<string, string> = {
  read: "读取",
  internal_write: "内部制作/导出",
  external_write: "对客发送",
  publish: "发布/投放",
  identity_verify: "本人身份验证",
  system_auth: "系统授权",
};

const STATUS_LABELS: Record<ApprovalInboxStatus, string> = {
  pending: "需本人审批",
  supplement: "待补批",
  rejected: "已拒绝",
  expired: "已过期",
  withdrawn: "已撤回",
  unknown: "结果待核",
  failed: "提交失败",
  duplicate: "重复已拦截",
  sent: "许可已送出",
  completed: "授权已结束",
};

const STATUS_FALLBACK: Record<ApprovalInboxStatus, string> = {
  pending: "后台审批需要本人处理",
  supplement: "后台审批超出已批范围，需要补批",
  rejected: "后台审批已拒绝",
  expired: "授权已过期，未补批前不得继续自动审批",
  withdrawn: "授权已撤回，后续动作不得沿用原许可",
  unknown: "审批回执结果不明，需人工核查平台结果",
  failed: "审批提交失败，需核查后重试",
  duplicate: "同一审批请求重复出现，已按住不重复送出",
  sent: "单次许可已送出，平台执行结果仍以回执为准",
  completed: "授权已结束，后续动作不得沿用原许可",
};

const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";
const ms = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;

export function approvalInboxStatusLabel(status: ApprovalInboxStatus): string {
  return STATUS_LABELS[status];
}

/**
 * 一条审批请求的稳定逻辑身份。平台 `approvalId` 是最强身份，且不随
 * 工单上下文补全而变化； scoped action key 含授权 id，只能作为补充身份，
 * 否则会拒绝/补批后重建授权时把同一平台请求拆成多张卡。
 */
export function approvalInboxKey(event: Pick<ApprovalEvent, "id" | "workOrderId" | "approvalId" | "actionKey" | "tool" | "action" | "targetAlias" | "storeId">): string {
  const approvalId = clean(event.approvalId);
  if (approvalId) return JSON.stringify(["approval", approvalId]);
  const workOrderId = clean(event.workOrderId) || "no-work-order";
  const fallback = [clean(event.tool), clean(event.action), clean(event.targetAlias), clean(event.storeId)].filter(Boolean).join(":");
  const requestId = clean(event.actionKey) || clean(event.id) || fallback || "unknown-approval";
  return JSON.stringify(["request", workOrderId, requestId]);
}

function approvalInboxIdentityKeys(event: ApprovalEvent): string[] {
  const keys: string[] = [];
  const approvalId = clean(event.approvalId);
  const actionKey = clean(event.actionKey);
  const eventId = clean(event.id);
  if (approvalId) keys.push(`approval:${approvalId}`);
  if (actionKey) keys.push(`action:${actionKey}`);
  if (eventId) keys.push(`event:${eventId}`);
  if (!keys.length) {
    const fallback = [clean(event.workOrderId), clean(event.tool), clean(event.action), clean(event.targetAlias), clean(event.storeId)].filter(Boolean).join(":");
    keys.push(`fallback:${fallback || "unknown-approval"}`);
  }
  return keys;
}

function unionApprovalInboxEvents(events: ApprovalEvent[]): ApprovalEvent[][] {
  const parent = events.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root] as number;
    while (parent[index] !== index) {
      const next = parent[index] as number;
      parent[index] = root;
      index = next;
    }
    return root;
  };
  const union = (left: number, right: number) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent[b] = a;
  };
  const seen = new Map<string, number>();
  events.forEach((event, index) => {
    for (const key of approvalInboxIdentityKeys(event)) {
      const previous = seen.get(key);
      if (previous === undefined) seen.set(key, index);
      else union(index, previous);
    }
  });
  const grouped = new Map<number, ApprovalEvent[]>();
  events.forEach((event, index) => {
    const root = find(index);
    const group = grouped.get(root) ?? [];
    group.push(event);
    grouped.set(root, group);
  });
  return [...grouped.values()];
}

function statusFromEvent(kind: ApprovalEventKind): ApprovalInboxStatus {
  switch (kind) {
    case "manual_required": return "pending";
    case "supplement_required": return "supplement";
    case "scope_rejected": return "rejected";
    case "decision_result_unknown": return "unknown";
    case "decision_failed": return "failed";
    case "duplicate_held": return "duplicate";
    default: return "pending";
  }
}

function isOpenStatus(status: ApprovalInboxStatus): boolean {
  return status === "pending" || status === "supplement" || status === "duplicate";
}

function isActionableStatus(status: ApprovalInboxStatus): boolean {
  return status === "pending" || status === "supplement" || status === "unknown" || status === "failed";
}

function outcomeForAction(action: ApprovalActionRecord): InboxOutcome | null {
  const atMs = ms(action.lastSeenMs) || ms(action.firstSeenMs);
  const note = clean(action.resultNote);
  switch (action.status) {
    case "decision_sent":
    case "already_processed":
      return { status: "sent", atMs, reason: note || STATUS_FALLBACK.sent };
    case "result_unknown":
      return { status: "unknown", atMs, reason: note || STATUS_FALLBACK.unknown };
    case "failed":
      return { status: "failed", atMs, reason: note || STATUS_FALLBACK.failed };
    case "blocked":
      return { status: "rejected", atMs, reason: note || STATUS_FALLBACK.rejected };
    case "cancelled":
      return { status: "withdrawn", atMs, reason: note || STATUS_FALLBACK.withdrawn };
    case "reserved":
    default:
      return null;
  }
}

function matchingApprovalAction(actions: ApprovalActionRecord[], events: ApprovalEvent[]): ApprovalActionRecord | undefined {
  const actionKeys = new Set(events.map((event) => clean(event.actionKey)).filter(Boolean));
  const approvalIds = new Set(events.map((event) => clean(event.approvalId)).filter(Boolean));
  return actions
    .filter((action) => {
      const key = clean(action.actionKey);
      if (key && actionKeys.has(key)) return true;
      const approvalId = clean(action.approvalId);
      return !!approvalId && approvalIds.has(approvalId);
    })
    .sort((a, b) => ms(b.lastSeenMs) - ms(a.lastSeenMs))[0];
}

function latestLifecycleEvents(events: ApprovalEvent[]): Map<string, ApprovalEvent> {
  const out = new Map<string, ApprovalEvent>();
  for (const event of events) {
    if (event.kind !== "grant_revoked" && event.kind !== "grant_completed") continue;
    const grantId = clean(event.grantId);
    if (!grantId) continue;
    const previous = out.get(grantId);
    if (!previous || ms(event.atMs) >= ms(previous.atMs)) out.set(grantId, event);
  }
  return out;
}

function grantBackfill(grant: ApprovalGrant | undefined, lifecycle: ApprovalEvent | undefined, nowMs: number): InboxOutcome | null {
  const revoked = grant?.status === "revoked" || lifecycle?.kind === "grant_revoked";
  if (revoked) {
    return {
      status: "withdrawn",
      atMs: Math.max(ms(grant?.revokedAtMs), ms(grant?.updatedAtMs), ms(lifecycle?.atMs)),
      reason: clean(grant?.revokeReason) || clean(lifecycle?.reason) || STATUS_FALLBACK.withdrawn,
    };
  }
  const completed = grant?.status === "completed" || lifecycle?.kind === "grant_completed";
  if (completed) {
    return {
      status: "completed",
      atMs: Math.max(ms(grant?.updatedAtMs), ms(lifecycle?.atMs)),
      reason: clean(lifecycle?.reason) || STATUS_FALLBACK.completed,
    };
  }
  if (grant && ms(grant.expiresAtMs) > 0 && ms(grant.expiresAtMs) <= nowMs) {
    return {
      status: "expired",
      atMs: ms(grant.expiresAtMs),
      reason: STATUS_FALLBACK.expired,
    };
  }
  return null;
}

function selectGrant(grants: ApprovalGrant[], events: ApprovalEvent[], action: ApprovalActionRecord | undefined): ApprovalGrant | undefined {
  const ids: string[] = [];
  const push = (value: unknown) => {
    const id = clean(value);
    if (id && !ids.includes(id)) ids.push(id);
  };
  for (const event of [...events].reverse()) push(event.grantId);
  push(action?.grantId);
  for (const id of ids) {
    const grant = grants.find((item) => clean(item.id) === id);
    if (grant) return grant;
  }
  return undefined;
}

function lastNonEmpty(events: ApprovalEvent[], pick: (event: ApprovalEvent) => string): string {
  for (const event of [...events].reverse()) {
    const value = clean(pick(event));
    if (value) return value;
  }
  return "";
}

function buildItem(state: ManagerSnapshot, dedupeKey: string, groupedEvents: ApprovalEvent[], nowMs: number, lifecycleEvents: Map<string, ApprovalEvent>): ApprovalInboxItem {
  const events = [...groupedEvents].sort((a, b) => ms(a.atMs) - ms(b.atMs));
  const substantive = events.filter((event) => event.kind !== "duplicate_held");
  const latest = (substantive.at(-1) ?? events.at(-1)) as ApprovalEvent;
  let current: InboxOutcome = {
    status: statusFromEvent(latest.kind),
    atMs: ms(latest.atMs),
    reason: clean(latest.reason),
  };

  const action = matchingApprovalAction(state.approvalActions ?? [], events);
  const actionOutcome = action ? outcomeForAction(action) : null;
  if (actionOutcome && (current.status === "duplicate" || actionOutcome.atMs >= current.atMs)) {
    current = actionOutcome;
  }

  const grant = selectGrant(state.approvalGrants ?? [], events, action);
  const lifecycle = grant ? lifecycleEvents.get(clean(grant.id)) : undefined;
  const backfill = grantBackfill(grant, lifecycle, nowMs);
  if (backfill && current.status !== "sent" && current.status !== "completed"
    && (isOpenStatus(current.status) || backfill.atMs >= current.atMs)) {
    current = backfill;
  }

  const first = events[0] as ApprovalEvent;
  const order = (state.workOrders ?? []).find((item) => clean(item.id) === clean(latest.workOrderId));
  const actionName = lastNonEmpty(events, (event) => event.action);
  const tool = lastNonEmpty(events, (event) => event.tool);
  const target = lastNonEmpty(events, (event) => event.targetAlias)
    || lastNonEmpty(events, (event) => event.storeId)
    || clean(order?.title)
    || lastNonEmpty(events, (event) => event.approvalId)
    || "后台审批";
  const actionLabel = ACTION_LABELS[actionName] ?? (actionName || "后台审批");
  const titleBase = clean(order?.title) || target;
  const supplementDelta: string[] = [];
  for (const event of events) {
    if (!Array.isArray(event.supplementDelta)) continue;
    for (const raw of event.supplementDelta) {
      const value = clean(raw);
      if (value && !supplementDelta.includes(value)) supplementDelta.push(value);
    }
  }
  const reason = clean(current.reason) || STATUS_FALLBACK[current.status];
  const body = [reason, supplementDelta.length ? `待补批：${supplementDelta.join("、")}` : ""]
    .filter(Boolean)
    .join("；");
  const eventIds = [...new Set(events.map((event) => clean(event.id)).filter(Boolean))];
  const updatedAtMs = Math.max(
    ...events.map((event) => ms(event.atMs)),
    current.atMs,
    ms(action?.lastSeenMs),
    ms(grant?.updatedAtMs),
  );
  const grantId = lastNonEmpty(events, (event) => event.grantId) || clean(action?.grantId);
  return {
    id: `approval-inbox:${dedupeKey}`,
    dedupeKey,
    status: current.status,
    actionable: isActionableStatus(current.status),
    title: `${titleBase} · ${actionLabel}`,
    body,
    atMs: ms(first.atMs),
    updatedAtMs,
    eventKind: latest.kind,
    eventIds,
    occurrences: events.length,
    grantId,
    workOrderId: lastNonEmpty(events, (event) => event.workOrderId),
    approvalId: lastNonEmpty(events, (event) => event.approvalId),
    actionKey: lastNonEmpty(events, (event) => event.actionKey) || clean(action?.actionKey),
    groupId: grant?.groupId ?? null,
    targetAlias: target,
    tool,
    action: actionName,
    supplementDelta,
  };
}

/** Reduce all background approval request events to one card per logical request. */
export function approvalInboxItems(state: ManagerSnapshot, nowMs = Date.now()): ApprovalInboxItem[] {
  const requestEvents = (state.approvalEvents ?? []).filter((event) => REQUEST_EVENT_KINDS.has(event.kind));
  const groups = unionApprovalInboxEvents(requestEvents);
  const lifecycleEvents = latestLifecycleEvents(state.approvalEvents ?? []);
  return groups
    .map((events) => buildItem(state, approvalInboxKey(events[0] as ApprovalEvent), events, nowMs, lifecycleEvents))
    .sort((a, b) => Number(b.actionable) - Number(a.actionable) || b.updatedAtMs - a.updatedAtMs);
}

/** Terminal outcomes stay visible briefly as backfill evidence; actionable items never age out. */
export function visibleApprovalInboxItems(items: ApprovalInboxItem[], nowMs = Date.now()): ApprovalInboxItem[] {
  return items.filter((item) => item.actionable || nowMs - item.updatedAtMs <= APPROVAL_INBOX_TERMINAL_VISIBLE_MS);
}

export function approvalInboxTodoCount(state: ManagerSnapshot, nowMs = Date.now()): number {
  return visibleApprovalInboxItems(approvalInboxItems(state, nowMs), nowMs).length;
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function relTime(atMs: number, nowMs: number): string {
  if (!atMs) return "";
  const diff = nowMs - atMs;
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`;
  if (diff < 24 * 3600_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return new Date(atMs).toLocaleString("zh-CN", { month: "numeric", day: "numeric" });
}

export function renderApprovalInboxRow(item: ApprovalInboxItem, nowMs = Date.now()): string {
  const terminal = item.actionable ? "" : " is-terminal";
  const marker = item.actionable ? "!" : "✓";
  return `<div class="pr-todo-row pr-hover-row pr-approval-inbox-row${terminal}" data-approval-inbox="${esc(item.dedupeKey)}">
    <span class="pr-approval-inbox-dot" aria-hidden="true">${marker}</span>
    <span class="pr-todo-title" title="${esc(item.body)}">${esc(item.title)}</span>
    <span class="pr-tag">${esc(approvalInboxStatusLabel(item.status))}</span>
    <small>${esc(relTime(item.updatedAtMs, nowMs))}</small>
    <span class="pr-row-ops"><button class="pr-hover-btn" data-desktop-tab="prism-tasks" title="打开任务中心核对审批" type="button">›</button></span>
  </div>`;
}

/** Exact row HTML used by the home unified todo; default shows every visible deduped card so rows and count agree. */
export function approvalInboxTodoRows(state: ManagerSnapshot, nowMs = Date.now(), limit = Number.POSITIVE_INFINITY): string {
  return visibleApprovalInboxItems(approvalInboxItems(state, nowMs), nowMs)
    .slice(0, limit)
    .map((item) => renderApprovalInboxRow(item, nowMs))
    .join("");
}
