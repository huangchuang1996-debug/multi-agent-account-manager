// diehao web client — read-mostly workspace viewer + decision board over sync-server.
import { decryptEventEnvelope, encryptEventEnvelope } from "./crypto.js";
import { SyncApi } from "./api.js";

const $ = (sel) => document.querySelector(sel);
const state = {
  api: null,
  passphrase: null,
  events: [],
  groups: new Map(),     // groupId -> {id,title,messages:[]}
  notes: new Map(),
  lastSeq: 0,
  seenEventIds: new Set(),
  ws: null,
  wsRetry: 0,
};

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtTime(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  return `${d.getMonth() + 1}-${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

async function applyEvent(ev) {
  // ev: {eventId, kind, entityId, ciphertext, seq} — ciphertext is encrypted SyncEventPayload JSON
  let payload;
  try {
    payload = await decryptEventEnvelope(ev.ciphertext, state.passphrase);
  } catch {
    return { skipped: true };
  }
  // rust契约:内部tag {"type":"group_message_upsert",...} snake_case变体+字段展开在顶层
  let variant, body;
  if (payload.type) {
    variant = payload.type;
    body = payload;
  } else {
    // 兼容外部tag(旧数据)
    const k = Object.keys(payload)[0];
    const camel = { GroupUpsert: "group_upsert", GroupMessageUpsert: "group_message_upsert", GroupDelete: "group_delete", NoteUpsert: "note_upsert", NoteDelete: "note_delete", DirectMessageUpsert: "direct_message_upsert" };
    variant = camel[k] || k;
    body = payload[k];
  }
  if (variant === "group_upsert" && body.group) {
    const g = state.groups.get(body.group.id) || { id: body.group.id, title: "", messages: [] };
    Object.assign(g, { title: body.group.title || body.group.name || g.title, raw: body.group });
    state.groups.set(body.group.id, g);
  } else if (variant === "group_message_upsert" && body.message) {
    const gid = body.groupId || ev.entityId;
    const g = state.groups.get(gid) || { id: gid, title: gid, messages: [] };
    if (!g.messages.some((m) => m.id === body.message.id)) {
      g.messages.push(body.message);
      g.messages.sort((a, b) => (a.createdAtMs || a.created_at_ms || 0) - (b.createdAtMs || b.created_at_ms || 0));
    }
    state.groups.set(gid, g);
  } else if (variant === "note_upsert" && body.note) {
    state.notes.set(body.note.id, body.note);
  } else if (variant === "note_delete" && body.noteId) {
    state.notes.delete(body.noteId);
  } else if (variant === "group_delete" && body.groupId) {
    state.groups.delete(body.groupId);
  }
  return { variant };
}

function render() {
  const glist = $("#groups");
  const groups = [...state.groups.values()];
  glist.innerHTML = groups.length
    ? groups.map((g) => `<div class="group" data-gid="${esc(g.id)}">
        <div class="group-title">${esc(g.title || g.id)}</div>
        <div class="group-count">${g.messages.length} 条消息</div>
      </div>`).join("")
    : '<div class="empty">暂无群会话（等待同步或口令不正确）</div>';
  glist.querySelectorAll(".group").forEach((el) => {
    el.onclick = () => showGroup(el.dataset.gid);
  });
  const nlist = $("#notes");
  const notes = [...state.notes.values()];
  nlist.innerHTML = notes.length
    ? notes.map((n) => `<div class="note"><b>${esc(n.title)}</b><div>${esc((n.content || "").slice(0, 120))}</div></div>`).join("")
    : '<div class="empty">暂无笔记</div>';
  $("#seqinfo").textContent = `seq ${state.lastSeq}`;
}

function showGroup(gid) {
  const g = state.groups.get(gid);
  if (!g) return;
  state.activeGroupId = gid;
  const panel = $("#thread");
  panel.innerHTML = `<div class="thread-title">${esc(g.title || gid)}</div>` +
    g.messages.slice(-80).map((m) => {
      const who = m.senderName || m.sender_name || m.sender || "?";
      const text = m.content || m.text || "";
      const ts = fmtTime(m.createdAtMs || m.created_at_ms);
      return `<div class="msg"><span class="msg-who">${esc(who)}</span><span class="msg-ts">${ts}</span><div class="msg-body">${esc(text)}</div></div>`;
    }).join("");
  panel.scrollTop = panel.scrollHeight;
}

async function syncEvents() {
  // 超一页不漏:hasMore循环拉全;断线去重:appliedEventIds记忆
  let guard = 0;
  for (;;) {
    const data = await state.api.getEvents(state.lastSeq, 200);
    for (const ev of data.events || []) {
      if (!state.seenEventIds.has(ev.eventId)) {
        state.seenEventIds.add(ev.eventId);
        await applyEvent(ev);
      }
      state.lastSeq = Math.max(state.lastSeq, ev.seq || 0);
    }
    if (!data.hasMore || !data.events?.length || ++guard > 50) break;
  }
  render();
}

function connectWs() {
  if (!state.api?.token) return;
  try { state.ws?.close(); } catch {}
  const ws = new WebSocket(state.api.wsUrl());
  state.ws = ws;
  ws.onopen = () => { state.wsRetry = 0; $("#wsstate").textContent = "实时已连"; };
  ws.onmessage = async () => { await syncEvents(); };
  ws.onclose = () => {
    $("#wsstate").textContent = "实时断开";
    const delay = Math.min(15000, 1000 * 2 ** state.wsRetry++);
    setTimeout(() => { if (state.api?.token) connectWs(); }, delay);
  };
  ws.onerror = () => ws.close();
}

async function doLogin(ev) {
  ev.preventDefault();
  const server = $("#server").value.trim();
  const username = $("#username").value.trim();
  const password = $("#password").value;
  const pass = $("#passphrase").value;
  const err = $("#login-error");
  err.textContent = "";
  if (pass.length < 12) { err.textContent = "同步口令至少 12 字符（与桌面端同一口令）"; return; }
  try {
    state.api = new SyncApi(server);
    await state.api.login(username, password, `web-${navigator.userAgent.includes("iPhone") ? "iphone" : "browser"}`);
    state.passphrase = pass;
    $("#login-view").hidden = true;
    $("#main-view").hidden = false;
    $("#who").textContent = `${state.api.username} · ${new URL(server).host}`;
    await syncEvents();
    connectWs();
  } catch (e) {
    err.textContent = `登录失败：${e.message}`;
  }
}

async function sendDecision(ev) {
  ev.preventDefault();
  const text = $("#decision-text").value.trim();
  if (!text || !state.api) return;
  const status = $("#decision-status");
  try {
    // 拍板业务化:operator群消息——rust事实契约(内部tag+role+status snake_case)
    // 实收/领单/交付/异人复核/复盘=席位在群内的回执消息链,本端负责发出指令并展示
    const gid = state.activeGroupId || $("#decision-group")?.value;
    if (!gid) { status.textContent = "请先在左侧选择一个群"; return; }
    const message = {
      id: `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      role: "user",
      sender: null,
      senderName: "operator-web",
      content: text,
      createdAtMs: Date.now(),
      status: "done",
    };
    const payload = { type: "group_message_upsert", groupId: gid, message };
    const ciphertext = await encryptEventEnvelope(payload, state.passphrase);
    await state.api.postEvents([{
      eventId: `ev-web-${message.id}`,
      kind: "group_message",
      entityId: gid,
      ciphertext,
    }]);
    status.textContent = "已发出到群同步流";
    $("#decision-text").value = "";
    await syncEvents();
  } catch (e) {
    status.textContent = `发出失败：${e.message}`;
  }
}

$("#login-form").addEventListener("submit", doLogin);
$("#decision-form").addEventListener("submit", sendDecision);
$("#refresh").addEventListener("click", () => syncEvents());

// --- 采集导入:mobile-collect 契约对齐的人工导入路径 ---
// 与自动采集的差异:人工导入须注明来源,evidenceRef 为本地生成标识(契约要求非远程)
function localEvidenceRef() {
  return `webimp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

$("#import-form")?.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const status = $("#import-status");
  if (!state.api || !state.passphrase) { status.textContent = "请先登录"; return; }
  const platform = $("#imp-platform").value;
  const store = $("#imp-store").value.trim();
  const accountAlias = $("#imp-account").value.trim();
  const pageIdentity = $("#imp-identity").value.trim();
  const metric = $("#imp-metric").value.trim();
  const value = parseInt($("#imp-value").value, 10);
  const day = $("#imp-day").value;
  const note = $("#imp-note").value.trim();
  if (!store || !accountAlias || !metric || !Number.isSafeInteger(value) || value < 0 || !day) {
    status.textContent = "字段不完整或数值无效";
    return;
  }
  // mobile-collect 契约:身份精确匹配要求(抖音/小红书必填身份;美团/点评用账号别名)
  if ((platform === "抖音" || platform === "小红书") && !pageIdentity) {
    status.textContent = `${platform} 导入须填精确平台身份(账号主页唯一标识)`;
    return;
  }
  const evidence = {
    deviceSerial: `web-${state.api.deviceId?.slice(0, 12) || "unknown"}`,
    seat: "web-import",
    store, platform, accountAlias,
    businessDay: day,
    pageIdentity: pageIdentity || accountAlias,
    metric, value,
    capturedAt: Date.now(),
    evidenceRef: localEvidenceRef(),
    importKind: "manual_share",
    sourceNote: note || null,
  };
  try {
    const payload = { type: "mobile_evidence_import", evidence };
    const ciphertext = await encryptEventEnvelope(payload, state.passphrase);
    await state.api.postEvents([{
      eventId: `ev-imp-${Date.now()}`,
      kind: "mobile_evidence",
      entityId: `${store}/${platform}/${metric}/${day}`,
      ciphertext,
    }]);
    status.textContent = `已导入:${store} ${platform} ${metric}=${value} (${day})`;
    $("#import-form").reset();
  } catch (e) {
    status.textContent = `导入失败:${e.message}`;
  }
});
