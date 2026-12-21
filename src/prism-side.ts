import type { ManagerSnapshot } from "./types";
import { prismEsc, teamGate } from "./prism-team";

export function sideState(state: ManagerSnapshot, uuid: string) {
  const account = state.accounts.find(a => a.providerId === "muse" && a.uuid === uuid);
  if (!account || !teamGate(state).canAdmin || account.authState !== "authenticated") return "未连接";
  const chat = state.cueDirectChats?.find(c => c.providerId === "muse" && c.accountUuid === uuid);
  if (chat?.messages.some(m => ["sending","streaming","queued","waiting_approval"].includes(m.status))) return "处理中";
  if (!account.lightweightChat || chat?.threadUrl || chat?.messages.length) return "另开旁聊";
  return "空白旁聊";
}

export function sidePanel(state?: ManagerSnapshot) {
  if (!state || !teamGate(state).canAdmin) return "";
  const seats = state.accounts.filter(a => a.providerId === "muse" && a.authState === "authenticated");
  if (!seats.length) return "";
  return `<section class="pr-card"><strong>Muse 独立旁聊</strong>
    <small>点选席位后开启空白对话，原旁聊收进历史话题。不会向网页主对话发消息。</small>
    <div class="po-row">${seats.map(a => {
      const busy = sideState(state,a.uuid) === "处理中";
      return `<button type="button" class="pr-btn ghost" data-muse-side="${prismEsc(a.uuid)}" ${busy?"disabled":""}>${prismEsc(a.alias)}${busy?" · 处理中":""}</button>`;
    }).join("")}</div></section>`;
}
