import { escapeHtml } from "./i18n";

export type TimingEvent = [string, string, Array<[string, number]>];

const stages = new Map(Object.entries({
  context: "准备任务", profile: "核对账号状态", seat: "等待账号空闲",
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
  let stage = "等待调度";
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
