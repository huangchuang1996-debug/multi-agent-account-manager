import type { AccountKey, GroupChatMessage, ManagerSnapshot } from "./types";
import { prismEsc as escapeHtml, teamGate } from "./prism-team";

// All observations come from the operator's snapshot. A warm desktop view
// says nothing about cloud hardware, target platforms, or a skill install.
export function seatEvidence(state: ManagerSnapshot, key: AccountKey, now = Date.now()) {
  const same = (a?: AccountKey | null) => a?.providerId === key.providerId && a.uuid === key.uuid;
  const valid = (ms: number) => Number.isSafeInteger(ms) && ms > 0 && ms <= now;
  const account = state.accounts.find(same);
  const warm = state.warmAccounts?.some(same);
  const connection = state.accountErrors?.some(same) ? "页面异常"
    : account?.authState === "logged_out" ? "登录已失效"
    : warm ? "本机页面已预热" : "实时连接未核验";
  let reply = 0, delivery = 0, review = 0, binding = 0;
  const observe = (m: GroupChatMessage) => {
    if (m.role === "assistant" && m.status === "done" && !m.task?.submissionUnconfirmed &&
        !m.error && valid(m.createdAtMs) && (m.content?.trim() || m.media?.length)) {
      reply = Math.max(reply, m.createdAtMs);
    }
  };
  for (const chat of state.cueDirectChats ?? []) {
    if ((chat.providerId ?? "cue") === key.providerId && chat.accountUuid === key.uuid) chat.messages.forEach(observe);
  }
  for (const group of state.groupChats) {
    if (!group.members.some(same)) continue;
    for (const m of group.messages) if (same(m.sender)) observe(m);
    for (const b of group.threadBindings ?? []) {
      if (same(b.member) && b.threadUrl && valid(b.updatedAtMs)) binding = Math.max(binding, b.updatedAtMs);
    }
    for (const card of group.taskCards ?? []) {
      for (const d of card.deliverables ?? []) {
        if (same(d.fromMember) && valid(d.createdAtMs)) delivery = Math.max(delivery, d.createdAtMs);
      }
    }
  }
  for (const {cycle} of state.decisions ?? []) {
    if (cycle?.phase !== "reviewed" || !cycle.receipt?.trim() || !cycle.review?.trim() ||
        !valid(cycle.updatedMs) || !same(cycle.plan?.executor) || same(cycle.plan?.reviewer) ||
        !cycle.plan?.reviewer?.uuid || !state.groupChats.some(g => g.id === cycle.plan.groupId && g.members.some(same))) continue;
    review = Math.max(review, cycle.updatedMs);
  }
  return {connection, reply, delivery, review, binding};
}

const stages = [
  "技能交付", "技能安装", "重载可用", "样例通过", "真实交付验收", "云电脑连接",
  "飞书进群", "飞书事件送达", "飞书表格读取", "飞书授权区写入", "安卓连接", "安卓采集",
  "目标平台登录", "目标平台读取",
] as const;
type Entry = { at: number; ref: string; pass: boolean };
const week = 7 * 86400000;

export function verifyStage(record?: Partial<Entry> | null, now = Date.now()) {
  if (!record || typeof record.ref !== "string" || !/^[\p{L}\d][\p{L}\d_-]{1,23}$/u.test(record.ref) ||
      /token|secret|password|passwd|api[_-]?key|^sk-|密钥|口令|密码|\d{10,}/i.test(record.ref) ||
      typeof record.pass !== "boolean" || typeof record.at !== "number" || !Number.isSafeInteger(record.at) ||
      record.at <= 0 || record.at > now) return null;
  return {at: record.at, ref: record.ref, pass:record.pass, expired:now-record.at > week};
}

function seatKey(state: ManagerSnapshot, key: AccountKey) {
  const same = (other?: AccountKey | null) => other?.providerId === key.providerId && other.uuid === key.uuid;
  const profile = state.accounts.find(same) ?? state.externalAgents?.find(a =>
    a.id === key.uuid && (a.kind === "openai_api" ? "api" : "cli") === key.providerId);
  if (!profile) return "";
  const roles = state.prismMembers?.filter(m => same(m.account)).map(m => [m.id,m.positionId]).sort() ?? [];
  return "prism:seat:v1:" + JSON.stringify([teamGate(state).teamMode,key.providerId,key.uuid,profile.createdAtMs,roles]);
}

function readStages(id: string): Record<string, Entry> {
  if (id && typeof localStorage !== "undefined") {
    const parsed = JSON.parse(localStorage.getItem(id) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  }
  return {};
}

function isoLocal(now: number) {
  return new Date(now - new Date(now).getTimezoneOffset()*60000).toISOString().slice(0,16);
}

export function renderSeatEvidence(state: ManagerSnapshot, key: AccountKey) {
  const gate = teamGate(state);
  if (gate.teamMode && !gate.role) return "";
  const e = seatEvidence(state,key);
  const id = seatKey(state,key);
  const now = Date.now();
  const when = (ms: number) => ms ? escapeHtml(new Date(ms).toLocaleString("zh-CN", {hour12:false})) : "未核验";
  let entries: Record<string,Entry> = {};
  let error = "";
  try { entries = readStages(id); } catch { error = "本机记录读取失败，暂不可登记"; }
  const rows = stages.map(label => ({label, record:verifyStage(entries[label],now)}));
  const summarize = (record:ReturnType<typeof verifyStage>) =>
    record ? (record.pass ? "通过" : "未通过") + (record.expired ? " · 已过期，待复核" : " · 近 7 日") : "未核验";
  const delivery = rows.find(row => row.label === "真实交付验收")!.record;
  const latest = Math.max(...rows.map(row => row.record?.at ?? 0));
  return `<details class="pr-seat-evidence" data-seat-id="${escapeHtml(id)}">
    <summary>${e.connection} · 交付验收${summarize(delivery)}${latest ? "<br>最近登记的核验时间 " + when(latest) : ""}</summary>
    <dl><dt>最近回复记录</dt><dd>${when(e.reply)}</dd>
    <dt>群旁聊绑定更新</dt><dd>${when(e.binding)}</dd>
    <dt>交付登记</dt><dd>${when(e.delivery)}</dd>
    <dt>独立复盘回执</dt><dd>${when(e.review)}</dd></dl>
    <strong>本机人工核验 · 各项独立</strong>
    <dl>${rows.map(({label,record}) => `<dt>${label}</dt><dd>${summarize(record)}${record ?
      `<br>${when(record.at)}${gate.canAdmin ? " · " + escapeHtml(record.ref) : ""}` : ""}</dd>`).join("")}</dl>
    ${error}
    ${gate.canAdmin && id && !error ? `<form class="pr-seat-form" autocomplete="off">
      <label>核验项目<select name="stage">${stages.map(s => `<option>${s}</option>`).join("")}</select></label>
      <label>结果<select name="result" required><option value="">请选择</option><option value="pass">通过</option><option value="fail">未通过</option></select></label>
      <label>核验时间（本地）<input type="datetime-local" name="when" value="${isoLocal(now)}" required></label>
      <label>凭证编号<input name="proof" maxlength="24" required placeholder="如 QA-072"></label>
      <span>只填非敏感编号，勿填链接、账号或密钥。仅保留本机每项最新记录。</span>
      <button type="submit" class="pr-mini">登记核验</button><span role="status"></span>
    </form>` : ""}
  </details>`;
}

export function bindSeatEvidence(current: () => ManagerSnapshot | null) {
  const initial = current();
  if (!initial || !teamGate(initial).canAdmin) return;
  for (const form of document.querySelectorAll<HTMLFormElement>(".pr-seat-form")) {
    form.onsubmit = event => {
      event.preventDefault();
      const status = form.querySelector<HTMLElement>("[role=status]")!;
      const box = form.closest<HTMLElement>(".pr-seat-evidence")!;
      const id = box.dataset.seatId;
      const state = current();
      if (!state || !id || !form.isConnected || !teamGate(state).canAdmin ||
          initial.teamSession?.username !== state.teamSession?.username) return;
      const key = [...state.accounts, ...state.externalAgents.map(a => ({
        providerId:a.kind === "openai_api" ? "api":"cli", uuid:a.id
      }))].find(k => seatKey(state,k) === id);
      if (!key) { status.textContent = "席位已变动，请重新核对"; return; }
      const fields = new FormData(form);
      const label = stages.find(s => s === fields.get("stage"));
      const outcome = fields.get("result");
      const at = new Date(String(fields.get("when"))).getTime();
      const ref = String(fields.get("proof") ?? "").trim();
      const pass = outcome === "pass";
      if (!label || (!pass && outcome !== "fail") || !verifyStage({at,ref,pass})) {
        status.textContent = "请检查时间和结果，凭证仅限 2–24 位非敏感编号"; return;
      }
      try {
        const entries = readStages(id);
        const previous = verifyStage(entries[label]);
        if (previous && previous.at > at) { status.textContent = "已有更新核验，未覆盖"; return; }
        entries[label] = {at,ref,pass};
        localStorage.setItem(id, JSON.stringify(entries));
        if (readStages(id)[label]?.ref !== ref) throw new Error();
      } catch { status.textContent = "本机登记失败，请检查存储"; return; }
      const template = document.createElement("template");
      template.innerHTML = renderSeatEvidence(state,key);
      const fresh = template.content.querySelector("details")!;
      fresh.open = true;
      fresh.querySelector("[role=status]")!.textContent = label + "已在本机登记";
      box.replaceWith(fresh);
      bindSeatEvidence(current);
    };
  }
}
