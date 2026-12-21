import { escapeHtml } from "./i18n";

export type TimingEvent = [string, string, Array<[string, number]>];

export type GroupTimingSeat = {
  message: string;
  member?: string;
  status?: string;
  evidence?: string;
  marks?: TimingEvent[2];
};

export type TimingEventMeta = {
  order?: string;
  member?: string;
  status?: string;
  evidence?: string;
  seats?: GroupTimingSeat[];
};

const stages = new Map(Object.entries({
  member: "等待同席群任务", scope: "核对群任务", context: "准备任务", attachments: "准备附件上下文",
  profile: "核对账号状态", seat: "等待账号空闲", settle: "整理回执",
  lookup: "检查预热", ready: "连接已就绪", connecting: "接续预热", cold: "新建连接",
  route: "准备云电脑", handshake: "网关握手", thread: "定位群旁聊",
  prepare: "准备消息与附件", submit: "提交消息", response: "等待首段",
  first: "接收回复", end: "结束",
}));

const seconds = (ms: number) => ms < 10 ? "<0.01 秒" : (ms / 1000).toFixed(ms < 1000 ? 2 : 1) + " 秒";

export function describeTiming(marks: TimingEvent[2]) {
  if (!Array.isArray(marks) || marks.length === 0 || marks.length > 32) return null;
  const details: string[] = [];
  let previous = 0;
  let stage = marks[0]?.[0] === "member" ? "选择执行路径" : "等待调度";
  let first: number | undefined;
  let route = "";
  for (const pair of marks) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const [name, ms] = pair;
    const label = stages.get(name);
    if (!label || !Number.isSafeInteger(ms) || ms < previous || stage === "结束") return null;
    if (ms > previous) details.push(stage + " " + seconds(ms - previous));
    if (name === "first") first = ms;
    if (name === "ready" || name === "connecting" || name === "cold") route = label;
    stage = label;
    previous = ms;
  }
  const summary = stage === "结束"
    ? (first === undefined ? "" : "首段 " + seconds(first) + " · ") + "共 " + seconds(previous)
    : stage;
  return { summary, details: [route, ...details].filter(Boolean) };
}

type TimingSeatState = "success" | "failure" | "pending";

const cleanText = (value: string | undefined) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

function timingSeatState(status: string | undefined): TimingSeatState {
  const normalized = cleanText(status).toLowerCase();
  if (normalized === "done" || normalized === "success" || normalized === "succeeded" || normalized === "ok") {
    return "success";
  }
  if (normalized === "error" || normalized === "needs_auth" || normalized === "failed" ||
      normalized === "failure" || normalized === "rejected" || normalized === "blocked") {
    return "failure";
  }
  return "pending";
}

function normalizeGroupTimingSeats(seats: GroupTimingSeat[]) {
  if (!Array.isArray(seats) || seats.length === 0 || seats.length > 64) return null;
  const byMessage = new Map<string, GroupTimingSeat>();
  for (const seat of seats) {
    if (!seat || typeof seat.message !== "string" || !seat.message.trim()) return null;
    const message = seat.message;
    const previous = byMessage.get(message);
    byMessage.set(message, {
      message,
      member: seat.member ?? previous?.member,
      status: seat.status ?? previous?.status,
      evidence: seat.evidence ?? previous?.evidence,
      marks: seat.marks ?? previous?.marks,
    });
  }
  return Array.from(byMessage.values());
}

function timingMarkMs(marks: TimingEvent[2] | undefined, name: string) {
  const pair = marks?.find(([stage]) => stage === name);
  return pair && Number.isSafeInteger(pair[1]) ? pair[1] : undefined;
}

export function describeGroupTiming(seats: GroupTimingSeat[]) {
  const normalized = normalizeGroupTimingSeats(seats);
  if (!normalized) return null;
  const rows = normalized.map((seat) => {
    const state = timingSeatState(seat.status);
    const timing = seat.marks ? describeTiming(seat.marks) : null;
    const evidence = cleanText(seat.evidence).slice(0, 160) ||
      (state === "pending" ? "尚无回执" : state === "failure" ? "未附失败原因" : "未附回复摘要");
    return {
      message: seat.message,
      member: cleanText(seat.member).slice(0, 80) || seat.message,
      status: seat.status,
      state,
      evidence,
      marks: seat.marks,
      timing,
    };
  });
  let success = 0, failure = 0, pending = 0;
  let maxFirst: number | undefined;
  let maxEnd: number | undefined;
  for (const row of rows) {
    if (row.state === "success") success++;
    else if (row.state === "failure") failure++;
    else pending++;
    if (!row.timing) continue;
    const first = timingMarkMs(row.marks, "first");
    const end = timingMarkMs(row.marks, "end");
    if (first !== undefined) maxFirst = Math.max(maxFirst ?? first, first);
    if (end !== undefined) maxEnd = Math.max(maxEnd ?? end, end);
  }
  const total = rows.length;
  const summaryParts = [
    `同单 ${total} 席`, `成功 ${success}`, `失败 ${failure}`, `未回 ${pending}`,
  ];
  if (maxFirst !== undefined) summaryParts.push("首段最晚 " + seconds(maxFirst));
  if (maxEnd !== undefined) summaryParts.push("最晚 " + seconds(maxEnd));
  const summary = summaryParts.join(" · ");
  const stateLabel = {success: "成功", failure: "失败", pending: "未回"} as const;
  const seatHtml = rows.map((row) => {
    const segmentText = row.timing ? row.timing.details.map(escapeHtml).join(" · ") : "";
    return '<div class="turn-time-seat" data-seat-message="' + escapeHtml(row.message) + '">' +
      '<strong>' + escapeHtml(row.member) + '</strong>' +
      '<span class="turn-time-state ' + row.state + '">' + stateLabel[row.state] + '</span>' +
      '<span>' + escapeHtml(row.timing?.summary ?? "尚无分段计时") + '</span>' +
      '<small>证据：' + escapeHtml(row.evidence) + '</small>' +
      (row.timing ? '<small>' + segmentText + '</small>' : '') +
      '</div>';
  }).join("");
  const html = '<details class="turn-time turn-time-order"><summary>' + escapeHtml(summary) +
    '</summary><div>' + seatHtml + '</div></details>';
  return {summary, total, success, failure, pending, seats: rows, html};
}

type OrderTimingRecord = {
  canonical: string;
  roster: string[];
  seats: Map<string, GroupTimingSeat>;
};

function mergeTimingSeat(base: GroupTimingSeat, patch: GroupTimingSeat): GroupTimingSeat {
  return {
    message: base.message,
    member: patch.member !== undefined ? cleanText(patch.member).slice(0, 80) : base.member,
    status: patch.status !== undefined ? patch.status : base.status,
    evidence: patch.evidence !== undefined ? cleanText(patch.evidence).slice(0, 160) : base.evidence,
    marks: patch.marks ?? base.marks,
  };
}

function usableTimingSeats(seats: GroupTimingSeat[] | undefined) {
  if (!Array.isArray(seats) || seats.length === 0 || seats.length > 64) return [];
  const out: GroupTimingSeat[] = [];
  const seen = new Set<string>();
  for (const seat of seats) {
    if (!seat || typeof seat.message !== "string" || !seat.message) return [];
    if (seen.has(seat.message)) continue;
    seen.add(seat.message);
    out.push({
      message: seat.message,
      member: seat.member,
      status: seat.status,
      evidence: seat.evidence,
      marks: seat.marks,
    });
  }
  return out;
}

// This view is scoped to the current operator and lasts only for this app
// session. The backend sends complete snapshots, so missed frames are fine.
export function createTimingView() {
  const entries = new Map<string, string>();
  const orders = new Map<string, OrderTimingRecord>();
  let owner = "";
  function key(user: string, group: string, message: string) {
    if (owner !== user) {
      entries.clear();
      orders.clear();
      owner = user;
    }
    return JSON.stringify([group, message]);
  }
  function trimEntries() {
    while (entries.size > 128) entries.delete(entries.keys().next().value!);
  }
  function ensureOrder(user: string, group: string, order: string) {
    const id = key(user, group, "order:" + order);
    let record = orders.get(id);
    if (!record) {
      record = {canonical: "", roster: [], seats: new Map()};
      orders.set(id, record);
      while (orders.size > 128) orders.delete(orders.keys().next().value!);
    }
    return record;
  }
  function applyRoster(record: OrderTimingRecord, seats: GroupTimingSeat[]) {
    for (const seat of seats) {
      if (!record.roster.includes(seat.message)) record.roster.push(seat.message);
      const base = record.seats.get(seat.message) ?? {message: seat.message};
      record.seats.set(seat.message, mergeTimingSeat(base, seat));
    }
    record.canonical = record.roster[0] ?? record.canonical;
  }
  function materialize(record: OrderTimingRecord, group: string): Array<[string, string]> {
    if (!record.roster.length) record.roster = Array.from(record.seats.keys());
    if (!record.roster.includes(record.canonical)) record.canonical = record.roster[0] ?? "";
    const rows = record.roster.map((message) => record.seats.get(message) ?? {message});
    const aggregate = describeGroupTiming(rows);
    if (!aggregate || !record.canonical) return [];
    const updates: Array<[string, string]> = [];
    for (const message of record.roster) {
      const entryId = JSON.stringify([group, message]);
      if (message === record.canonical) {
        entries.delete(entryId);
        entries.set(entryId, aggregate.html);
        updates.push([message, aggregate.html]);
      } else {
        entries.delete(entryId);
        updates.push([message, ""]);
      }
    }
    trimEntries();
    return updates;
  }
  function recordUpdate(user: string, [group, message, marks]: TimingEvent, meta: TimingEventMeta = {}) {
    const timing = describeTiming(marks);
    if (!timing || user === "team:unauth") return [] as Array<[string, string]>;
    const order = cleanText(meta.order);
    if (!order) {
      const id = key(user, group, message);
      const html = '<details class="turn-time"><summary>' + escapeHtml(timing.summary) +
        '</summary><div>' + timing.details.map(escapeHtml).join(" · ") + '</div></details>';
      entries.delete(id);
      entries.set(id, html);
      trimEntries();
      return [[message, html]] as Array<[string, string]>;
    }
    const record = ensureOrder(user, group, order);
    const roster = usableTimingSeats(meta.seats);
    if (roster.length) applyRoster(record, roster);
    if (!record.roster.includes(message)) record.roster.push(message);
    const base = record.seats.get(message) ?? {message};
    record.seats.set(message, mergeTimingSeat(base, {
      message,
      member: meta.member,
      status: meta.status,
      evidence: meta.evidence,
      marks,
    }));
    record.canonical = record.roster[0] ?? message;
    return materialize(record, group);
  }
  function syncOrder(user: string, group: string, order: string, seats: GroupTimingSeat[]) {
    if (user === "team:unauth") return [] as Array<[string, string]>;
    const cleanOrder = cleanText(order);
    const usable = usableTimingSeats(seats);
    if (!cleanOrder || !usable.length) return [] as Array<[string, string]>;
    const record = ensureOrder(user, group, cleanOrder);
    applyRoster(record, usable);
    return materialize(record, group);
  }
  function record(user: string, event: TimingEvent, meta: TimingEventMeta = {}) {
    const message = event[1];
    return recordUpdate(user, event, meta).find(([id]) => id === message)?.[1] ?? "";
  }
  return {
    get(user: string, group: string, message: string) {
      return entries.get(key(user, group, message)) ?? "";
    },
    record,
    recordUpdate,
    syncOrder,
  };
}

// Same monotonic clock and milestones for both editors. The command reply
// acknowledges a local snapshot only. Never infer upstream submit/accept time.
type ObservedMessage = {
  role: string; id: string; status: string; content: string;
  task?: {userMsgId: string};
};

export function createChatMeter(clock = () => performance.now()) {
  const frames: number[] = [];
  let start = 0;
  let rootId = "";
  let accepted: number | undefined;
  let first: number | undefined;
  let end: number | undefined;
  let feedback: number | undefined;
  const elapsed = () => Math.max(0, Math.round(clock() - start));
  const display = (n?: number) => n == null ? "—" : n + " ms";
  return {
    input(ms: number) {
      if (!Number.isFinite(ms) || ms < 0) return;
      frames.push(Math.round(ms));
      if (frames.length > 120) frames.shift();
    },
    begin() {
      start = clock();
      rootId = "";
      accepted = first = end = feedback = undefined;
    },
    feedback() { feedback ??= elapsed(); },
    accept(id: string) { rootId ||= id; accepted ??= elapsed(); },
    observe(messages: ObservedMessage[]) {
      if (!rootId || end !== undefined) return;
      const root = messages.findIndex(m => m.id === rootId && m.role === "user");
      if (root < 0) return;
      let next = false, replies = 0, done = 0;
      for (let i = root + 1; i < messages.length; i++) {
        const m = messages[i];
        if (m.role === "user") next = true;
        if (m.role !== "assistant" || (m.task?.userMsgId ? m.task.userMsgId !== rootId : next)) continue;
        replies++;
        if (m.status === "streaming" && m.content.trim()) first ??= elapsed();
        if (m.status === "done") done++;
      }
      if (replies && replies === done) end = elapsed();
    },
    text() {
      const sorted = frames.slice().sort((a,b) => a-b);
      const input = sorted.length < 20
        ? frames.map(n => String(n)).join(" / ") + " ms"
        : "P95 " + display(sorted[Math.ceil(.95 * sorted.length) - 1]);
      return "输入至下一帧（" + frames.length + " 次）" + (frames.length ? input : "—") +
        " · 发送反馈 " + display(feedback) + " · 本机回执 " + display(accepted) +
        " · 首段流式 " + display(first) + " · 已见回复全部结束 " + display(end);
    },
  };
}