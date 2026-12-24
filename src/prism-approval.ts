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
import { prismOwnerKey } from "./prism-ui";
import { prismEsc as esc, snapshotInvoke, teamGate } from "./prism-team";
import {
  approveShhCollectRequest,
  readOpsMachineTransitionRegistry,
  readShhCollectRequests,
  writeShhCollectRequests,
  rejectShhCollectRequest,
  reopenShhCollectRequest,
  type ShhCollectRequest,
  opsExecutorSeatForStore,
  readOpsMachineTransitionAudit,
  registerOpsMachineTransition,
} from "./prism-shh-collect-request";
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

const collectReqStatus: Record<string, string> = { pending: "待审批", approved: "已批准", rejected: "已拒绝" };

function collectRequestCard(req: ShhCollectRequest, admin: boolean) {
  const dim = req.coverageDimension ? ` · 维度 ${esc(req.coverageDimension)}` : "";
  // 0850 项1b:审批页显示实际目标席(岗位台账路由)与执行设备(部署注册表新机)——批准前可核对归属
  const routedSeat = opsExecutorSeatForStore(req.storeName);
  const registry = readOpsMachineTransitionRegistry(typeof localStorage !== "undefined" ? localStorage : { getItem: () => null, setItem: () => {} });
  const deviceLine = registry.ok ? `${esc(registry.value.next.label)}(${esc(registry.value.next.machineId)})` : "部署未登记——批准将阻塞";
  const seatLine = routedSeat ? `${routedSeat} 席` : "台账无路由——批准将阻塞";
  const processingLine = req.processing
    ? `<p class="pc-warning">处理中:${esc(req.processing.step)}(${time(req.processing.atMs)})${req.processing.step === "send-result-unknown" ? "——发送结果未知,重试将先核对原群回读,未确认不重发" : ""}</p>`
    : "";
  const facts = `${esc(req.entrypoint)}${dim} · ${esc(req.storeName)} ${esc(req.entityName)} · ${esc(req.platform)} · 业务日 ${esc(req.businessDay)} · 目标席 ${seatLine} · 执行设备 ${deviceLine}`;
  const trace = req.status === "approved"
    ? `<p class="pr-muted">批准事实:信封 ${esc(req.approveMessageId ?? "-")} · 执行工单 ${esc(req.execWorkOrderId ?? "-")} · 授权 ${esc(req.grantId ?? "-")}——宿主消费链只派一次,回执核验见工单行内轨迹</p>`
    : req.status === "rejected"
      ? `<p class="pc-warning">拒绝原因:${esc(req.rejectReason ?? "-")}</p>`
      : `<p class="pr-muted">未批不执行——无信封无挑战无指令;批准后经正式链只派一次</p>`;
  const ops = admin && req.status === "pending"
    ? `<div class="pd-actions"><button class="pr-btn primary" data-collect-req-approve="${esc(req.id)}">批准并派单</button><button class="pr-link" data-collect-req-reject="${esc(req.id)}">拒绝</button></div>`
    : admin && req.status === "rejected"
      ? `<div class="pd-actions"><button class="pr-btn ghost" data-collect-req-reopen="${esc(req.id)}">重开待审批</button></div>`
      : "";
  const hist = req.history.length
    ? `<details><summary>流转留痕(${req.history.length})</summary>${req.history.map((h) => `<p class="pr-muted">${time(h.atMs)} · ${esc(h.action)}${h.note ? ` · ${esc(h.note)}` : ""}</p>`).join("")}</details>`
    : "";
  return `<article class="pd-item pa-grant" data-collect-req-id="${esc(req.id)}">
    <div class="pd-info"><span class="pr-tag">${collectReqStatus[req.status] ?? req.status}</span>采集请求 ${esc(req.id)} · 工单 ${esc(req.workOrderId)}</div>
    <div class="pc-path">${facts}</div>
    ${processingLine}${trace}${hist}${ops}
  </article>`;
}

/** 0850 项1a:部署登记区——H02 经核机器切换的查看/核对/受控登记路径。
 *  诚实语义:本界面登记「线下已完成核验」的机器切换事实,须实名+证据引用;
 *  系统核验形状/时序/双机相异/泛称,不冒充核验物理切换本身。 */
function machineRegistrySection(admin: boolean) {
  // 存储缺防——非浏览器上下文(隔离渲染测试)localStorage 可能不存在,诚实按未登记渲染不得抛错
  const store = typeof localStorage !== "undefined" ? localStorage : { getItem: () => null, setItem: () => {} };
  const registry = readOpsMachineTransitionRegistry(store);
  const audit = readOpsMachineTransitionAudit(store);
  const view = registry.ok
    ? `<div class="pc-path">现行登记:${esc(registry.value.transitionId)} · 证据 ${esc(registry.value.evidenceRef)}<br>
       原机 ${esc(registry.value.legacy.label)}(${esc(registry.value.legacy.machineId)}) → 新机 ${esc(registry.value.next.label)}(${esc(registry.value.next.machineId)})<br>
       生效 ${time(registry.value.effectiveAtMs)} · 核验 ${time(registry.value.verifiedAtMs)}</div>`
    : `<p class="pc-warning">${esc(registry.reason)}</p>`;
  const auditLines = audit.length
    ? `<details><summary>登记留痕(${audit.length})</summary>${audit.map((a) => `<p class="pr-muted">${time(a.atMs)} · ${esc(a.action)} · ${esc(a.transitionId)} · 证据 ${esc(a.evidenceRef)} · 操作 ${esc(a.attestedBy)}</p>`).join("")}</details>`
    : "";
  const form = admin ? `<details ${registry.ok ? "" : "open"}><summary>受控登记${registry.ok ? "(替换须显式确认)" : ""}</summary>
    <div style="display:grid;gap:6px;margin-top:6px">
      <input class="pr-input" data-mach-reg="transitionId" placeholder="切换号(如 h02-handoff-20261223)">
      <input class="pr-input" data-mach-reg="evidenceRef" placeholder="证据引用(线下核验证据编号/链接,必填)">
      <label class="pr-muted">生效时间 <input type="datetime-local" data-mach-reg="effectiveAt"></label>
      <label class="pr-muted">核验时间 <input type="datetime-local" data-mach-reg="verifiedAt"></label>
      <input class="pr-input" data-mach-reg="legacyId" placeholder="原机显式身份(不得泛称)">
      <input class="pr-input" data-mach-reg="legacyLabel" placeholder="原机显示名">
      <input class="pr-input" data-mach-reg="nextId" placeholder="新机显式身份(不得泛称)">
      <input class="pr-input" data-mach-reg="nextLabel" placeholder="新机显示名">
      <input class="pr-input" data-mach-reg="nextHostIds" placeholder="新机主机匹配凭据(逗号分隔,如 lenovo,win-dev-5)">
      <input class="pr-input" data-mach-reg="nextHostNames" placeholder="新机主机显示名(逗号分隔)">
      <input class="pr-input" data-mach-reg="attestedBy" placeholder="操作人实名(必填)">
      ${registry.ok ? `<label class="pr-muted"><input type="checkbox" data-mach-reg="confirmReplace"> 显式确认替换现行登记 ${esc(registry.value.transitionId)}</label>` : ""}
      <div><button class="pr-btn ghost" data-mach-reg-submit type="button">登记</button></div>
      <p class="pr-muted" style="font-size:11px">登记即实名 attest 线下核验已完成;空白/泛称/无证据/时序倒置/同机 一律拒绝入库。</p>
    </div></details>` : "";
  return `<div class="pa" style="margin-top:12px"><div class="pd-head pc-head"><h2>部署 · 机器切换登记</h2></div>
    ${view}${auditLines}${form}</div>`;
}

function collectRequestSection(state: ManagerSnapshot, admin: boolean) {
  const ledger = readShhCollectRequests(localStorage, prismOwnerKey(state));
  if (!ledger.requests.length) return "";
  const pending = ledger.requests.filter((r) => r.status === "pending");
  const rest = ledger.requests.filter((r) => r.status !== "pending").sort((a, b) => b.updatedAtMs - a.updatedAtMs).slice(0, 4);
  const shown = [...pending.sort((a, b) => b.updatedAtMs - a.updatedAtMs), ...rest];
  return `<div class="pa" style="margin-top:12px"><div class="pd-head pc-head"><h2>采集请求审批</h2><span class="pr-count-badge">${pending.length}</span></div>
    <p class="pr-muted">首次建单的采集请求在此审批:批准即真实创建执行工单/范围授权并发出拍板,宿主消费链只派一次;未批不执行,拒绝留痕可重开。</p>
    ${shown.map((r) => collectRequestCard(r, admin)).join("")}</div>`;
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
  const collectSection = collectRequestSection(state, gate.canAdmin);
  const machineSection = machineRegistrySection(gate.canAdmin); // 恒渲染——部署登记入口不得因他区空而消失
  if (!shown.length && !form && !collectSection && !machineSection) return "";
  return `<div class="pa"><div class="pd-head pc-head"><h2>工单范围授权</h2><span class="pr-count-badge">${active.length}</span></div>
    <p class="pr-muted">自动审批只使用这里登记的拍板范围，并逐步选择单次许可；没有授权或范围不符时保留给本人/补批。</p>
    ${form}
    ${shown.map((g) => grantCard(state, g, gate.canAdmin)).join("")}</div>${machineSection}${collectSection}`;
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
  // 0754 项二:采集请求审批绑定——批准驱动真实编排链(执行工单+授权+拍板信封),
  // 核心逻辑在 prism-shh-collect-request,与测试同一模块不得分叉
  root.querySelectorAll<HTMLButtonElement>("[data-collect-req-approve]").forEach((btn) => btn.onclick = async () => {
    if (btn.disabled) return;
    const state = ctx.getState();
    const reqId = btn.dataset.collectReqApprove ?? "";
    if (!state || !reqId) return;
    btn.disabled = true;
    try {
      const ownerKey = prismOwnerKey(state);
      const ledger = readShhCollectRequests(localStorage, ownerKey);
      const req = ledger.requests.find((r) => r.id === reqId);
      if (!req) throw new Error("采集请求已变化,请刷新后重试");
      const transition = readOpsMachineTransitionRegistry(localStorage);
      if (!transition.ok) throw new Error(transition.reason);
      const approved = await approveShhCollectRequest({
        request: req,
        ledger,
        snapshot: state,
        persist: (next) => writeShhCollectRequests(localStorage, ownerKey, next),
        invoke: <T,>(cmd: string, args?: Record<string, unknown>) => snapshotInvoke(ctx, cmd, args).then((r) => r as T),
        sendOwnerMessage: async ({ groupId, content }) => {
          const before = (ctx.getState()?.groupChats.find((g) => g.id === groupId)?.messages ?? []).length;
          // 0850 项2:skipWorkOrder——拍板信封是机器审批载体不是人工派活,
          // 不得触发 dispatchToGroup 的通用派活工单自动追加(执行工单已由编排显式创建)
          const ok = await ctx.dispatchToGroup(groupId, content, undefined, { skipWorkOrder: true });
          if (!ok) return { ok: false, error: "群发送未确认" };
          const msgs = (ctx.getState()?.groupChats.find((g) => g.id === groupId)?.messages ?? [])
            .filter((m) => m.role === "user" && !m.sender && typeof m.content === "string" && m.content === content);
          const last = msgs[msgs.length - 1];
          if (!last) return { ok: false, error: `发送后未读回(发前 ${before} 条)` };
          return { ok: true, messageId: last.id };
        },
        machineTransition: transition.value,
        now: Date.now(),
      });
      if (!approved.ok) throw new Error(approved.reason);
      writeShhCollectRequests(localStorage, ownerKey, approved.ledger);
      ctx.notice("已批准并发出拍板——宿主消费链将只派一次,回执核验见工单行内轨迹");
      ctx.rerender();
    } catch (e) {
      ctx.notice(String(e instanceof Error ? e.message : e));
      ctx.rerender();
    } finally {
      btn.disabled = false;
    }
  });
  // 0850 项1a:部署登记提交绑定——受控登记正式入口,校验失败如实提示不得入库
  root.querySelectorAll<HTMLButtonElement>("[data-mach-reg-submit]").forEach((btn) => btn.onclick = async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel);
      const val = (name: string) => (q<HTMLInputElement>(`[data-mach-reg="${name}"]`)?.value ?? "").trim();
      const list = (name: string) => val(name).split(/[，,]/).map((v) => v.trim()).filter(Boolean);
      const ms = (name: string) => {
        const raw = val(name);
        const t = raw ? new Date(raw).getTime() : 0;
        return Number.isFinite(t) ? t : 0;
      };
      const input = {
        schema: "ops-fivestore-machine-transition-v1",
        transitionId: val("transitionId"),
        verificationStatus: "verified",
        effectiveAtMs: ms("effectiveAt"),
        verifiedAtMs: ms("verifiedAt"),
        evidenceRef: val("evidenceRef"),
        legacy: { machineId: val("legacyId"), label: val("legacyLabel"), hostDeviceIds: list("legacyHostIds"), hostDeviceNames: list("legacyHostNames") },
        next: { machineId: val("nextId"), label: val("nextLabel"), hostDeviceIds: list("nextHostIds"), hostDeviceNames: list("nextHostNames") },
      };
      const registered = registerOpsMachineTransition(localStorage, input, {
        now: Date.now(),
        attestedBy: val("attestedBy"),
        confirmReplace: q<HTMLInputElement>('[data-mach-reg="confirmReplace"]')?.checked === true,
      });
      if (!registered.ok) throw new Error(registered.reason);
      ctx.notice(`已登记经核切换 ${registered.value.transitionId}——采集批准链可读`);
      ctx.rerender();
    } catch (e) {
      ctx.notice(String(e instanceof Error ? e.message : e));
    } finally {
      btn.disabled = false;
    }
  });
  root.querySelectorAll<HTMLButtonElement>("[data-collect-req-reject]").forEach((btn) => btn.onclick = async () => {
    if (btn.disabled) return;
    const state = ctx.getState();
    const reqId = btn.dataset.collectReqReject ?? "";
    if (!state || !reqId) return;
    const reason = window.prompt("拒绝原因(必填,留痕)");
    if (!reason?.trim()) return;
    btn.disabled = true;
    try {
      const ownerKey = prismOwnerKey(state);
      const ledger = readShhCollectRequests(localStorage, ownerKey);
      const req = ledger.requests.find((r) => r.id === reqId);
      if (!req) throw new Error("采集请求已变化,请刷新后重试");
      // 0850 项2:临时授权收束——批准编排可能已建范围授权(结果未知/明确失败中断),
      // 拒绝必须撤销该请求的临时授权,不得留活口;撤销经审批契约正式命令,可审计
      const tempGrant = (state.approvalGrants ?? []).find((g) => g.id === `grant-${req.id}` && g.status === "active");
      if (tempGrant) {
        await approvalContract.revokeApprovalGrant({ grantId: tempGrant.id, reason: `采集请求已拒绝:${reason.trim()}`.slice(0, 160) });
      }
      const rejected = rejectShhCollectRequest({ request: req, ledger, reason: reason.trim(), now: Date.now() });
      if (!rejected.ok) throw new Error(rejected.reason);
      writeShhCollectRequests(localStorage, ownerKey, rejected.ledger);
      ctx.notice(tempGrant ? "已拒绝并撤销临时授权——不会派发,留痕可重开" : "已拒绝——不会派发,留痕可重开");
      ctx.rerender();
    } catch (e) {
      ctx.notice(String(e instanceof Error ? e.message : e));
    } finally {
      btn.disabled = false;
    }
  });
  root.querySelectorAll<HTMLButtonElement>("[data-collect-req-reopen]").forEach((btn) => btn.onclick = async () => {
    if (btn.disabled) return;
    const state = ctx.getState();
    const reqId = btn.dataset.collectReqReopen ?? "";
    if (!state || !reqId) return;
    btn.disabled = true;
    try {
      const ownerKey = prismOwnerKey(state);
      const ledger = readShhCollectRequests(localStorage, ownerKey);
      const req = ledger.requests.find((r) => r.id === reqId);
      if (!req) throw new Error("采集请求已变化,请刷新后重试");
      const reopened = reopenShhCollectRequest({ request: req, ledger, now: Date.now() });
      if (!reopened.ok) throw new Error(reopened.reason);
      writeShhCollectRequests(localStorage, ownerKey, reopened.ledger);
      ctx.notice("已重开待审批");
      ctx.rerender();
    } catch (e) {
      ctx.notice(String(e instanceof Error ? e.message : e));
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
