import { escapeHtml } from "./i18n";

export type TimingEvent = [string, string, Array<[string, number]>];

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

// This view is scoped to the current operator and lasts only for this app
// session. The backend sends complete snapshots, so missed frames are fine.
export function createTimingView() {
  const entries = new Map<string, string>();
  let owner = "";
  function key(user: string, group: string, message: string) {
    if (owner !== user) {
      entries.clear();
      owner = user;
    }
    return JSON.stringify([group, message]);
  }
  return {
    get(user: string, group: string, message: string) {
      return entries.get(key(user, group, message)) ?? "";
    },
    record(user: string, [group, message, marks]: TimingEvent) {
      const timing = describeTiming(marks);
      if (!timing || user === "team:unauth") return "";
      const id = key(user, group, message);
      const html = '<details class="turn-time"><summary>' + escapeHtml(timing.summary) +
        '</summary><div>' + timing.details.map(escapeHtml).join(" · ") + '</div></details>';
      entries.delete(id);
      entries.set(id, html);
      if (entries.size > 128) entries.delete(entries.keys().next().value!);
      return html;
    }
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
