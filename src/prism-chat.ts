import type { GroupChatMessage, ManagerSnapshot } from "./types";
import {createChatMeter} from "./group-timing";

export function directDraftKey(state: ManagerSnapshot, provider: string, uuid: string) {
  const chat = state.cueDirectChats?.find(c => (c.providerId ?? "cue") === provider && c.accountUuid === uuid);
  return JSON.stringify([provider, uuid, chat?.activeTopicId ?? null]);
}

export function groupDraftKey(state: ManagerSnapshot, id: string) {
  const group = state.groupChats.find(g => g.id === id);
  return JSON.stringify([id, group?.createdAtMs]);
}

export function draftScope(actor: string, channel: string, topic: string) {
  return "prism:chat:" + JSON.stringify([actor, channel, topic]);
}

// Manual, local text checkpoint. No binary data, local path, recipients,
// credentials from account records, message body of a quote or send intent.
export function checkpoint(text: string, start: number, end: number, files: number, quote?: string | null) {
  return JSON.stringify({text, start, end, files, quote:quote ?? null});
}

export function readCheckpoint(value?: string | null) {
  if (!value) return null;
  try {
    const {text,start,end,files,quote} = JSON.parse(value);
    if (typeof text !== "string" || ![start,end,files].every(Number.isSafeInteger) ||
        start < 0 || end < start || end > text.length || files < 0 || files > 6 ||
        (quote !== null && typeof quote !== "string")) return null;
    return {text:text as string,start:start as number,end:end as number,files:files as number,quote:quote as string|null};
  } catch { return null; }
}

export function needsReceiptCheck(message: GroupChatMessage) {
  return Boolean(message.task?.submissionUnconfirmed || message.task?.dotReceipt ||
    (message.status === "error" && /Dot 已提交|未重发/.test(message.error ?? "")) ||
    (message.status === "error" && /超时|断开|中断|断网|未知|可能已提交|待确认|已停止|timed? ?out|disconnect|connection (?:closed|reset)|network error|aborted|thread not found|找不到原对话/i.test(message.error ?? "")));
}

// Only the active topic can own this read. A filtered conversation can
// display adjacent turns that were never adjacent in the actual transcript.
export function dotImageLookup(messages: GroupChatMessage[], index: number) {
  const m = messages[index];
  if (m?.role !== "assistant" || !["done", "error", "needs_auth"].includes(m.status) ||
      m.media?.some(item => item.kind === "image" && item.localPath)) return false;
  const prev = messages[index - 1];
  const user = prev?.role === "user" ? prev : null;
  const anchored = (id?: string | null) => !!id && /^[A-Za-z0-9_~-]{1,256}$/.test(id) && !id.startsWith("dot-room-");
  if (!anchored(m.remoteId) && !anchored(user?.remoteId)) return false;
  return m.status !== "done" || m.media?.some(item => item.kind === "image") ||
    /原图|图片|图像|出图|生图|海报|封面|照片|写实|PNG|JPEG|image|photo/i.test(m.content + " " + (user?.content ?? ""));
}


export function dotManualOriginalAccept(file: {name:string;type:string;size:number}) {
  const ext = file.name.trim().toLowerCase().split(".").pop() ?? "";
  const imageType = file.type === "image/png" && ext === "png" ||
    file.type === "image/jpeg" && ["jpg", "jpeg"].includes(ext);
  return imageType && file.size > 0 && file.size <= 10 * 1024 * 1024;
}

export function dotManualOriginalNote(provenance?: string | null) {
  return provenance === "manual-user-file" ? "手动补入 · 用户选择的本地文件，不是官方取回，未重发" : "";
}

export function canRetrySeat(message?: GroupChatMessage) {
  return message?.role === "assistant" && Boolean(message.sender) &&
    (message.status === "error" || message.status === "needs_auth") &&
    !needsReceiptCheck(message);
}

export function roundHasReplies(messages: GroupChatMessage[], id: string) {
  let active = false;
  for (const m of messages) {
    if (m.role === "user") active = m.id === id;
    if (m.role === "assistant" && (m.task?.userMsgId ? m.task.userMsgId === id : active)) return true;
  }
  return false;
}

export function recentRoot(before: GroupChatMessage[], after: GroupChatMessage[]) {
  const known = new Set(before.filter(m => m.role === "user").map(m => m.id));
  const fresh = after.filter(m => m.role === "user" && !known.has(m.id));
  return fresh.length === 1 ? fresh[0].id : "";
}

type EditorState = {
  meter: ReturnType<typeof createChatMeter>;
  warning: boolean;
  status: string;
  cursor?: [number, number];
  details?: boolean;
  inFlight?: boolean;
  project?: string;
  autoKey?: string;
  saveTimer?: number;
  flush?: () => void;
};
const editors = new Map<string, EditorState>();
export function resetEditors() {
  for (const e of editors.values()) e.flush?.();
  editors.clear();
}

// Avoid persisting common credentials, contact data and local file references.
// Free text cannot be classified perfectly. Saving is always a local opt-in.
export function privateDraft(text:string) {
  return /密码|口令|验证码|密钥|身份证|手机号|银行卡|授权码|密码串|token|secret|cookie|bearer|password|passwd|api[ _-]?key|sk-[a-z0-9]|-----BEGIN |[a-z0-9_-]{32,}|\d{10,}|[\w.-]+@[\w.-]+\.[a-z]{2,}|https?:\/\/|file:\/\/|\/Users\/|[a-z]:\\/i.test(text);
}
function editor(scope: string): EditorState {
  const existing = editors.get(scope);
  if (existing) return existing;
  const info = {meter:createChatMeter(),warning:false,status:""};
  if (editors.size >= 96) {
    for (const [key,item] of editors) {
      if (!item.inFlight && !item.warning) { editors.delete(key); break; }
    }
  }
  editors.set(scope, info);
  return info;
}
function pending(scope: string) {
  try { return localStorage.getItem(scope + ":pending") === "1"; }
  catch { return false; }
}
function setPending(scope: string, on: boolean) {
  try {
    if (on) localStorage.setItem(scope + ":pending", "1");
    else localStorage.removeItem(scope + ":pending");
  } catch { /* Webviews can deny storage. The live in-memory warning remains. */ }
}
export function checkpointKey(scope:string, project?:string) {
  return project ? scope + ":project:" + JSON.stringify(project) : scope;
}

export function clearChatTopic(scope: string) {
  editors.delete(scope);
  setPending(scope, false);
  try {
    localStorage.removeItem(scope);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(scope + ":project:")) localStorage.removeItem(k);
    }
  } catch {}
}
function tools(scope: string) {
  return Array.from(document.querySelectorAll<HTMLElement>(".pr-chat-tools")).find(el => el.dataset.scope === scope);
}
function refresh(scope: string, e: EditorState) {
  const panel = tools(scope);
  if (!panel) return;
  const status = panel.querySelector<HTMLElement>("[role=status]")!;
  status.textContent = e.warning ? "提交状态未知，请先核对原消息和外部动作" : e.status;
  status.toggleAttribute("data-warn", e.warning);
  panel.querySelector<HTMLButtonElement>("[data-confirm]")!.hidden = !e.warning;
  const output = panel.querySelector("output")!;
  output.hidden = !e.details;
  if (e.details) output.textContent = e.meter.text();
}

export function observeChat(scope: string, messages: GroupChatMessage[]) {
  const e = editors.get(scope);
  if (!e) return;
  e.meter.observe(messages);
  if (e.details) refresh(scope, e);
}

export function beginChatSend(scope: string) {
  const e = editor(scope);
  if (e.inFlight) return null;
  if (e.warning || pending(scope)) {
    e.warning = true;
    refresh(scope,e);
    return null;
  }
  e.flush?.();
  e.inFlight = true;
  e.status = "本机已接收，准备发送…";
  e.meter.begin();
  refresh(scope, e);
  requestAnimationFrame(() => {
    if (editors.get(scope) !== e) return;
    e.meter.feedback();
    refresh(scope, e);
  });
  const savedKey = checkpointKey(scope,e.project);
  let dispatched = false;
  return {
    dispatch() {
      dispatched = true;
      e.warning = false;
      e.status = "已请求提交，等待本机回执…";
      setPending(scope, true);
      refresh(scope,e);
    },
    acknowledged(root: string) {
      if (editors.get(scope) === e) e.meter.accept(root);
    },
    finish(ok: boolean, root: string, draft: string) {
      if (ok) {
        e.flush?.();
        setPending(scope, false);
        try {
          if (readCheckpoint(localStorage.getItem(savedKey))?.text === draft) localStorage.removeItem(savedKey);
        } catch {}
      }
      if (editors.get(scope) !== e) return;
      e.inFlight = false;
      e.warning = dispatched && !ok;
      e.status = ok ? "本机已受理 · 送达以成员回复为准" : "未提交，请检查草稿与附件";
      if (ok) e.meter.accept(root);
      refresh(scope, e);
    },
  };
}

export function bindChatTools(options: {
  input: HTMLTextAreaElement | null;
  scope: string;
  messages: GroupChatMessage[];
  files: () => number;
  quote?: () => string | null;
  restore: (text:string,quote:string|null) => void;
  notice: (text:string) => void;
  enabled: boolean;
  projects?: Array<{id:string;title:string}>;
}) {
  const {input,scope,messages,notice} = options;
  const row = input?.closest(".group-input-row");
  if (!input || !row || !options.enabled) return;
  const e = editor(scope);
  input.dataset.draftScope = scope;
  if (pending(scope) && !e.inFlight) e.warning = true;
  const panel = document.createElement("div");
  panel.className = "pr-chat-tools";
  panel.dataset.scope = scope;
  panel.innerHTML = `<span role="status"></span><button type="button" data-confirm hidden>已核对原消息</button>
    <details class="pr-draft-menu"><summary>草稿</summary><div>
      <label><input type="checkbox" data-auto>本次会话自动暂存文字</label>
      <span>本机明文保存，敏感内容请勿开启。附件及收件人不保存。</span>
      <button type="button" data-save>暂存文字</button>
      <button type="button" data-recover hidden>恢复文字</button><button type="button" data-remove hidden>删除暂存</button>
      <button type="button" data-times>本机计时</button>
    </div></details><output hidden></output>`;
  row.before(panel);
  const button = (key:string) => panel.querySelector<HTMLButtonElement>("[data-" + key + "]")!;
  if (!options.projects?.some(project => project.id === e.project)) e.project = undefined;
  const storageKey = () => checkpointKey(scope,e.project);
  const saved = () => {
    try {return readCheckpoint(localStorage.getItem(storageKey()));} catch {return null;}
  };
  const menu = panel.querySelector("details")!;
  const auto = panel.querySelector<HTMLInputElement>("[data-auto]")!;
  menu.onkeydown = event => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    menu.open = false;
    input.focus();
  };
  menu.addEventListener("focusout", () => window.setTimeout(() => {
    if (!menu.contains(document.activeElement)) menu.open = false;
  },0));
  const update = () => {
    const has = !!saved();
    auto.checked = e.autoKey === storageKey();
    auto.disabled = Boolean(e.inFlight);
    menu.querySelector("summary")!.textContent = auto.checked ? "草稿 · 自动" : has ? "草稿 · 已存" : "草稿";
    button("recover").hidden = button("remove").hidden = !has;
    button("save").hidden = has;
    button("times").setAttribute("aria-expanded",String(Boolean(e.details)));
    refresh(scope,e);
  };
  if (options.projects?.length) {
    const select = document.createElement("select");
    select.setAttribute("aria-label","草稿归属，仅影响本机暂存和恢复");
    select.title = "仅选择草稿位置，不更改收件人";
    select.add(new Option("草稿 · 当前群",""));
    for (const project of options.projects) select.add(new Option("草稿 · " + project.title,project.id));
    select.value = e.project ?? "";
    select.disabled = !!e.inFlight;
    select.onchange = () => { e.flush?.(); e.project = select.value; e.autoKey = undefined; update(); };
    button("save").before(select);
  }
  const schedule = () => {
    const key = storageKey();
    if (e.autoKey !== key || !input.isConnected) return;
    window.clearTimeout(e.saveTimer);
    const text = input.value;
    const snapshot = checkpoint(text,input.selectionStart,input.selectionEnd,options.files(),options.quote?.());
    e.flush = () => {
      window.clearTimeout(e.saveTimer);
      e.flush = undefined;
      if (editors.get(scope) !== e || e.autoKey !== key) return;
      try {
        if (!text.trim() || privateDraft(text)) {
          localStorage.removeItem(key);
          if (text.trim()) {
            e.autoKey = undefined;
            e.status = "可能含敏感内容，已停用自动暂存";
          }
        } else localStorage.setItem(key,snapshot);
      } catch {
        e.autoKey = undefined;
        e.status = "本机存储不可用，自动暂存已关闭";
      }
      if (panel.isConnected) update();
    };
    e.saveTimer = window.setTimeout(e.flush,300);
  };
  auto.onchange = () => {
    if (!auto.checked) { e.autoKey = undefined; update(); return; }
    const prior = saved();
    if (prior && prior.text !== input.value) {
      auto.checked = false;
      notice("请先恢复或删除已有暂存，避免覆盖");
      return;
    }
    e.autoKey = storageKey();
    schedule();
    update();
  };
  input.addEventListener("input", event => {
    if (!(event as InputEvent).isComposing) schedule();
  });
  input.addEventListener("compositionend",schedule);
  input.addEventListener("blur",() => e.flush?.());
  button("confirm").onclick = () => {
    if (e.inFlight) return;
    setPending(scope,false);
    e.warning = false;
    e.status = "已人工核对 · 未自动重发";
    update();
  };
  button("times").onclick = () => { e.details = !e.details; menu.open = false; update(); };
  button("save").onclick = () => {
    if (!input.value.trim()) return notice("请输入要暂存的文字");
    if (privateDraft(input.value)) return notice("可能含敏感内容，未在本机暂存");
    try {
      localStorage.setItem(storageKey(), checkpoint(input.value,input.selectionStart,input.selectionEnd,options.files(),options.quote?.()));
      update();
      notice("文字已在本机明文暂存，附件和收件人不会保存");
    } catch { notice("本机存储不可用，文字暂存失败"); }
  };
  button("remove").onclick = () => {
    e.autoKey = undefined;
    try { localStorage.removeItem(storageKey()); update(); } catch { notice("本机存储不可用，删除失败"); }
  };
  button("recover").onclick = () => {
    const d = saved();
    if (!d) return notice("暂存已不可用");
    if (input.value || options.files() || options.quote?.()) return notice("请先处理当前内容，恢复不会覆盖草稿");
    const quote = messages.some(m => m.id === d.quote) ? d.quote : null;
    e.cursor = [d.start,d.end];
    e.status = [d.files ? "请重选 " + d.files + " 个附件" : "", d.quote && !quote ? "原引用已不可用" : "", "请核对收件人"].filter(Boolean).join(" · ");
    options.restore(d.text,quote);
  };
  if (e.cursor && input.value) input.setSelectionRange(...e.cursor);
  const remember = () => { if (input.isConnected && input.dataset.draftScope === scope) e.cursor = [input.selectionStart,input.selectionEnd]; };
  for (const event of ["select","blur","keyup","pointerup","input"]) input.addEventListener(event,remember);
  input.addEventListener("input", () => {
    const start = performance.now();
    if (document.hidden) return;
    requestAnimationFrame(() => {
      if (document.hidden || editors.get(scope) !== e) return;
      e.meter.input(performance.now() - start);
      if (e.details) refresh(scope,e);
    });
  }, {capture:true});
  e.meter.observe(messages);
  update();
}
