import type {
  AccountKey,
  ApprovalActionStatus,
  ApprovalEventKind,
  ApprovalGrant,
  ApprovalGrantInput,
  ManagerSnapshot,
  WorkOrder,
} from "./types";
import type { PrismUiCtx } from "./prism-ui";
import { prismEsc as esc, snapshotInvoke, teamGate } from "./prism-team";
import { createH48ApprovalContract } from "./h48-approval-contract";
import {
  approvalReceiptEventsFromRecords,
  approvalRevokeEventFromGrant,
  approvalRevokeEventsFromRecords,
  hiveTaskEventDeviceId,
  hiveTaskProjectionSummary,
  queueHiveTaskEventsAndSync,
} from "./prism-hive-task-events";

const time = (ms: number) => new Date(ms).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const grantStatus: Record<string, string> = { active: "生效中", revoked: "已撤销", completed: "已结束" };
const actionStatus: Record<ApprovalActionStatus, string> = {
  reserved: "已预留，待提交",
  decision_sent: "单次许可已送出，平台执行结果未核验",
  already_processed: "平台显示已处理，未重复计入",
  failed: "提交失败",
  result_unknown: "结果不明，需人工回查",
  blocked: "已拦截",
  cancelled: "已取消",
};
const eventKind: Record<ApprovalEventKind, string> = {
  grant_created: "创建授权",
  grant_revoked: "撤销授权",
  grant_handoff: "交接授权",
  grant_completed: "结束授权",
  auto_allow_once: "自动单次放行",
  duplicate_held: "重复请求拦截",
  manual_required: "转本人处理",
  supplement_required: "需要补批",
  scope_rejected: "范围外拒绝",
  decision_result_unknown: "回执结果不明",
  decision_failed: "审批提交失败",
};
const actionName: Record<string, string> = {
  read: "读取",
  internal_write: "内部制作/导出",
  external_write: "对客发送",
  publish: "发布/投放",
};

const sameKey = (a?: AccountKey | null, b?: AccountKey | null) =>
  !!a && !!b && a.providerId === b.providerId && a.uuid.toLowerCase() === b.uuid.toLowerCase();

function accountLabel(state: ManagerSnapshot, key?: AccountKey | null, fallback = "") {
  if (!key) return fallback || "未绑定账号";
  const acc = state.accounts.find((a) => sameKey(a, key));
  return acc?.alias || fallback || key.uuid.slice(0, 8);
}

function orderSeat(state: ManagerSnapshot, order: WorkOrder) {
  if (order.position) return order.position;
  return state.prismMembers?.find((m) => sameKey(m.account, order.account))?.positionId || "";
}

function orderLabel(state: ManagerSnapshot, order: WorkOrder) {
  const decision = state.decisions?.find((d) => d.id === order.decisionId);
  const group = state.groupChats.find((g) => g.id === order.groupId);
  return `${decision?.brief.title || order.title || order.id} · ${group?.name || "单聊/跨项目"}`;
}

function scopedOrders(state: ManagerSnapshot, groupId?: string) {
  return (state.workOrders ?? [])
    .filter((o) => o.decisionId && ["pending", "in_progress", "paused"].includes(o.status))
    .filter((o) => !groupId || o.groupId === groupId)
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

function handoffCandidates(state: ManagerSnapshot, grant: ApprovalGrant) {
  const group = state.groupChats.find((g) => g.id === grant.groupId);
  const keys = group?.members ?? [];
  return keys.flatMap((key) => {
    if (sameKey(key, grant.account)) return [];
    const member = state.prismMembers?.find((m) => sameKey(m.account, key));
    if (!member?.positionId) return [];
    const label = `${member.name || accountLabel(state, key)} · ${member.positionId}`;
    return [{ key, seatId: member.positionId, label }];
  });
}

function createForm(state: ManagerSnapshot, groupId?: string) {
  const orders = scopedOrders(state, groupId);
  if (!orders.length) return "";
  return `<details class="pa-create"><summary>创建工单范围授权</summary>
    <div class="pr-form-grid">
      <label class="pr-field">关联工单<select class="pr-input" data-ap-field="workOrderId">${orders.map((o) => `<option value="${esc(o.id)}">${esc(orderLabel(state, o))}</option>`).join("")}</select></label>
      <label class="pr-field">允许工具（逗号分隔，* 需主理人明确输入）<input class="pr-input" data-ap-field="tools" value="" maxlength="500" placeholder="如 web, file, export"></label>
      <label class="pr-field">允许资源/路径/连接器（逗号分隔）<input class="pr-input" data-ap-field="resources" value="" maxlength="500" placeholder="如 project:h48, store:suhanghui"></label>
      <label class="pr-field">门店编号<input class="pr-input" data-ap-field="storeId" maxlength="120" placeholder="非门店任务可留空"></label>
      <label class="pr-field">平台<input class="pr-input" data-ap-field="platform" maxlength="80" placeholder="如 douyin / xhs"></label>
      <label class="pr-field">有效小时数<input class="pr-input" type="number" min="1" max="168" data-ap-field="hours" value="2"></label>
      <label class="pr-field">动作次数上限<input class="pr-input" type="number" min="1" max="100" data-ap-field="maxActions" value="10"></label>
      <div class="pr-field"><span>业务动作</span><div class="pa-actions-checks">
        <label><input type="checkbox" data-ap-action="read" checked> 读取</label>
        <label><input type="checkbox" data-ap-action="internal_write" checked> 内部制作/导出</label>
        <label><input type="checkbox" data-ap-action="external_write"> 对客发送</label>
        <span class="pr-muted">发布/投放不纳入自动审批</span>
      </div></div>
    </div>
    <p class="pr-muted">只按此工单、执行席、账号、时间窗和次数自动单次放行；身份验证、扫码、系统授权和发布/投放始终交本人。范围外不会自动扩大，只登记待补批。</p>
    <button class="pr-btn primary" data-approval-create>创建授权</button>
  </details>`;
}

function grantCard(state: ManagerSnapshot, grant: ApprovalGrant, admin: boolean) {
  const order = state.workOrders?.find((o) => o.id === grant.workOrderId);
  const decision = state.decisions?.find((d) => d.id === grant.decisionId);
  const actions = (state.approvalActions ?? [])
    .filter((a) => a.grantId === grant.id)
    .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
    .slice(0, 6);
  const allEvents = (state.approvalEvents ?? [])
    .filter((e) => e.grantId === grant.id)
    .sort((a, b) => b.atMs - a.atMs);
  const events = allEvents.slice(0, 8);
  const supplementMissing = Array.from(new Set(
    allEvents
      .filter((e) => e.kind === "supplement_required")
      .flatMap((e) => e.supplementDelta),
  ));
  const taskEventLine = hiveTaskProjectionSummary(grant.workOrderId, "real", state);
  const remaining = Math.max(0, grant.maxActions - grant.usedActions);
  const expired = grant.expiresAtMs <= Date.now();
  const handoffs = admin && grant.status === "active" ? handoffCandidates(state, grant) : [];
  return `<article class="pd-item pa-grant" data-approval-id="${esc(grant.id)}">
    <div class="pd-info"><span class="pr-tag">${grantStatus[grant.status] || grant.status}${expired && grant.status === "active" ? " · 已过期" : ""}</span>
      ${esc(decision?.brief.title || order?.title || grant.workOrderId)} · ${esc(accountLabel(state, grant.account, grant.accountAlias))} · ${esc(grant.seatId)}</div>
    <div class="pc-path">${esc(grant.tools.join("、"))} · ${esc(grant.resources.join("、"))} <span>→</span> ${grant.actions.map((a) => esc(actionName[a] || a)).join("、")}</div>
    <p class="pr-muted">决策号 ${esc(grant.decisionId)} · 规则版本 ${esc(grant.ruleVersion)} · ${grant.storeId ? `门店 ${esc(grant.storeId)} · ` : ""}${grant.platform ? `平台 ${esc(grant.platform)} · ` : ""}${time(grant.validFromMs)} 至 ${time(grant.expiresAtMs)} · 已用 ${grant.usedActions}/${grant.maxActions}，剩余 ${remaining} 次</p>
    ${taskEventLine ? `<p class="pr-muted">${esc(taskEventLine)}</p>` : ""}
    ${supplementMissing.length ? `<p class="pc-warning">合并待补批：${esc(supplementMissing.join("、"))}。不会自动扩大范围；请按新决策号/规则版本补批。</p>` : ""}
    ${grant.publishAllowed ? '<p class="pc-warning">历史授权包含发布/投放动作，但 H48 自动审批永远不会批准发布。</p>' : ""}
    ${grant.revokeReason ? `<p class="pc-warning">撤销原因：${esc(grant.revokeReason)}</p>` : ""}
    ${actions.length ? `<details><summary>审批动作（${actions.length}）</summary>${actions.map((a) => `<p>${time(a.lastSeenMs)} · ${esc(actionStatus[a.status])} · ${esc(a.tool)} / ${esc(actionName[a.action] || a.action)}<br><span class="pr-muted">回执 ${a.protocolStatus || "未回"} · ${esc(a.resultNote || "等待平台回执")} · 动作号 ${esc(a.actionKey)} · 去重号 ${esc(a.requestDedupeId || a.approvalId)}</span></p>`).join("")}</details>` : ""}
    ${events.length ? `<details><summary>授权审计（${events.length}）</summary>${events.map((e) => `<p>${time(e.atMs)} · ${esc(eventKind[e.kind] || e.kind)} · ${esc(e.outcome || e.reason)}${e.supplementDelta.length ? `<br><span class="pc-warning">待补批：${esc(e.supplementDelta.join("、"))}</span>` : ""}</p>`).join("")}</details>` : ""}
    ${admin && grant.status === "active" ? `<div class="pd-actions">
      <button class="pr-btn ghost" data-approval-command="complete">结束授权</button>
      <button class="pr-link" data-approval-command="revoke">撤销剩余授权</button>
      ${handoffs.length ? `<select class="pr-input" data-ap-handoff>${handoffs.map((h, i) => `<option value="${i}">${esc(h.label)}</option>`).join("")}</select><button class="pr-btn ghost" data-approval-command="handoff">交接</button>` : ""}
    </div>` : ""}
  </article>`;
}

export function approvalCenter(state: ManagerSnapshot, groupId?: string) {
  const gate = teamGate(state);
  if (gate.teamMode && !state.teamSession) return "";
  const grants = (state.approvalGrants ?? [])
    .filter((g) => !groupId || g.groupId === groupId)
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const active = grants.filter((g) => g.status === "active");
  const shown = [...active, ...grants.filter((g) => g.status !== "active").slice(0, 4)];
  const form = gate.canAdmin ? createForm(state, groupId) : "";
  if (!shown.length && !form) return "";
  return `<div class="pa"><div class="pd-head pc-head"><h2>工单范围授权</h2><span class="pr-count-badge">${active.length}</span></div>
    <p class="pr-muted">自动审批只使用这里登记的拍板范围，并逐步选择单次许可；没有授权或范围不符时保留给本人/补批。</p>
    ${form}
    ${shown.map((g) => grantCard(state, g, gate.canAdmin)).join("")}</div>`;
}

function listValue(raw: string) {
  return raw.split(/[，,]/).map((v) => v.trim()).filter(Boolean);
}

function readCreateInput(state: ManagerSnapshot, root: HTMLElement): ApprovalGrantInput {
  const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel);
  const orderId = q<HTMLSelectElement>('[data-ap-field="workOrderId"]')?.value || "";
  const order = state.workOrders?.find((o) => o.id === orderId);
  if (!order) throw new Error("请选择关联工单");
  const decision = state.decisions?.find((d) => d.id === order.decisionId);
  if (!decision) throw new Error("该工单还没有可信拍板记录");
  const actions = Array.from(root.querySelectorAll<HTMLInputElement>("[data-ap-action]:checked")).map((el) => el.dataset.apAction!);
  if (!actions.length) throw new Error("请至少选择一个业务动作");
  const hours = Number(q<HTMLInputElement>('[data-ap-field="hours"]')?.value || "0");
  const maxActions = Number(q<HTMLInputElement>('[data-ap-field="maxActions"]')?.value || "0");
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new Error("有效小时数需为 1 至 168");
  if (!Number.isInteger(maxActions) || maxActions < 1 || maxActions > 10000) throw new Error("动作次数上限需为 1 至 10000");
  const now = Date.now();
  const seatId = orderSeat(state, order);
  return {
    id: `grant-${order.id}-${now}`,
    decisionId: decision.id,
    ruleVersion: order.ruleVersion || String(decision.history.length),
    workOrderId: order.id,
    subtaskId: "",
    groupId: order.groupId,
    seatId,
    account: order.account,
    accountAlias: accountLabel(state, order.account),
    storeId: q<HTMLInputElement>('[data-ap-field="storeId"]')?.value.trim() || "",
    platform: q<HTMLInputElement>('[data-ap-field="platform"]')?.value.trim() || "",
    tools: listValue(q<HTMLInputElement>('[data-ap-field="tools"]')?.value || ""),
    resources: listValue(q<HTMLInputElement>('[data-ap-field="resources"]')?.value || ""),
    actions,
    publishAllowed: actions.includes("publish"),
    externalSendAllowed: actions.includes("external_write"),
    validFromMs: now,
    expiresAtMs: now + hours * 3600000,
    maxActions,
  };
}

export function bindApprovals(root: HTMLElement, ctx: PrismUiCtx) {
  const approvalContract = createH48ApprovalContract(<T,>(cmd: string, args?: Record<string, unknown>) =>
    snapshotInvoke(ctx, cmd, args).then((result) => result as T),
  );
  const initialState = ctx.getState();
  if (initialState) {
    queueHiveTaskEventsAndSync(ctx, [
      ...approvalReceiptEventsFromRecords(initialState.approvalActions ?? []),
      ...approvalRevokeEventsFromRecords(initialState.approvalEvents ?? []),
    ]);
  }
  root.querySelectorAll<HTMLButtonElement>("[data-approval-create]").forEach((btn) => btn.onclick = async () => {
    if (btn.disabled) return;
    const state = ctx.getState();
    if (!state) return;
    btn.disabled = true;
    try {
      const input = readCreateInput(state, root);
      await approvalContract.upsertApprovalGrant({ input });
      ctx.notice("已创建工单范围授权；执行中只会逐次放行");
      ctx.rerender();
    } catch (e) {
      ctx.notice(String(e));
    } finally {
      btn.disabled = false;
    }
  });
  root.querySelectorAll<HTMLButtonElement>("[data-approval-command]").forEach((btn) => btn.onclick = async () => {
    if (btn.disabled) return;
    const card = btn.closest<HTMLElement>("[data-approval-id]");
    const grantId = card?.dataset.approvalId || "";
    const command = btn.dataset.approvalCommand || "";
    if (!grantId || !command) return;
    btn.disabled = true;
    try {
      if (command === "revoke") {
        await approvalContract.revokeApprovalGrant({ grantId, reason: "主理人在界面撤销剩余授权" });
        const state = ctx.getState();
        const grant = state?.approvalGrants?.find((item) => item.id === grantId);
        if (grant?.status === "revoked") {
          const authoritative = approvalRevokeEventsFromRecords((state?.approvalEvents ?? []).filter((item) =>
            item.kind === "grant_revoked" && item.grantId === grant.id && item.atMs === grant.revokedAtMs
          ));
          const events = authoritative.length ? authoritative : [approvalRevokeEventFromGrant(grant, hiveTaskEventDeviceId(state))];
          queueHiveTaskEventsAndSync(ctx, events, { force: true });
        }
        ctx.notice("已撤销剩余授权，后续动作转人工处理");
      } else if (command === "complete") {
        await approvalContract.completeApprovalGrant({ grantId, reason: "主理人在界面结束授权" });
        ctx.notice("已结束授权");
      } else if (command === "handoff") {
        const state = ctx.getState();
        const grant = state?.approvalGrants?.find((g) => g.id === grantId);
        const index = Number(card?.querySelector<HTMLSelectElement>("[data-ap-handoff]")?.value || "0");
        if (!state || !grant) throw new Error("授权记录已变化，请刷新后重试");
        const target = handoffCandidates(state, grant)[index];
        if (!target) throw new Error("请选择交接成员");
        await approvalContract.handoffApprovalGrant({
          grantId,
          toSeatId: target.seatId,
          toAccount: target.key,
          reason: "主理人在界面交接执行席位",
        });
        ctx.notice("已交接剩余权限，原执行者不再继承后续权限");
      }
      ctx.rerender();
    } catch (e) {
      ctx.notice(String(e));
    } finally {
      btn.disabled = false;
    }
  });
}
