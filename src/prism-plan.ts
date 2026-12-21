import { administrativeOrder, projectIndex } from "./prism-portfolio";
import type { HomeTodo, ManagerSnapshot, TaskSchedule, WorkOrder, WorkOrderStatus } from "./types";
import { effectiveHomeTodos, effectiveProjectCardPrefs, prismEsc as esc, teamPositionName } from "./prism-team";

// Explicit assignments always win. This classifier is only for incidental chat
// copies, never for a manual task, a dispatch, or a change of task status.
export function chatHasAssignment(text: string): boolean {
  const body = text.trim();
  if (!body || /^PRISM-(CHECK\b|\d{4}-(?:M\d+|Dot)\b)/i.test(body)) return false;
  const brief = body.normalize("NFKC")
    .split(/(?:^|\n)\s*(?:[>`]|~~~|\[附件:|【引用】)/,1)[0]
    .replace(/“[^”]*”|「[^」]*」|"[^"]*"|`[^`]*`/g,"")
    .replace(/@[^\s,。:]+\s*/g,"").trim();
  if (!brief || /(?:别|不要|不用|禁止|无需|不许)(?:给我|自动|再)?(?:派单|建单|创建任务|建工单|开工单)|^(?:请)?(?:只回复|只回答|直接回答)/.test(brief)) return false;
  // A restriction on one action (e.g. publishing) can coexist with a
  // positive request to draft. Preserve the full text on the resulting order.
  return brief.split(/(?<=[。;!,?\n])/).some(part => assignmentClause(part.trim()));
}

function assignmentClause(raw:string) {
  const part=raw.replace(/[。;!,?]$/,"").trim();
  if (!part || /等我确认|未经确认|没有要求|先别|不要|不用|无需|不许|禁止|暂不|暂停|暂缓|取消|停止|先不|别再|别急|^别/.test(part)) return false;
  const request = part.replace(/^(?:请(?!问)|麻烦|能不能|可不可以|能否|可以帮我|帮忙|帮我|替我|给我|你(?!的)|先|再|直接|现在|马上|尽快|顺便|另外?|也|\s)+/,"");
  const directed=request!==part;
  // An explicit investigation may contain a question as its object.
  if (/^(?:查询|查一下|核对|查看|查查|调取|拉取|查一查|看一下|查明|处理|跑一下|拆一拆|分析下|分析一下)/.test(request)) return true;
  if (/^(?:请问|想问|我想问|问下|请解释|说说|聊聊)|为什么|怎么|如何|是否|什么时候|几时|还有多久|谁来|谁在|谁负责|什么情况|到哪|了吗|了没|(?:发布|交付|完成|提交|安排)没|能发布|可以发布|能交付|可以交付/.test(part)) return false;
  if ((raw.endsWith("?") || /[吗呢]$/.test(request)) && !/帮|替我|麻烦|能不能|可不可以|能否/.test(part)) return false;
  if (/^(?:我|我们|他|她|他们)(?:刚|会|在|正在|做过|完成|负责|安排)|已经|已(?:完成|提交|交付|发布|安排)|(?:做|写|分析|剪|设计|处理|整理|改|拍|完成)得|(?:不错|挺好|很好|辛苦了|谢谢|做完了|完成了|交付了|发布了|提交了|进度|进展)$/.test(part)) return false;
  // An edit can follow the object directly, e.g. “标题里加上日期”.
  if (/替换|改成|改为|改下|重写|重剪|重做|重拍|重排|改稿|换成|换掉|换为|换下|加上|加入|补上|补充|删掉|删除|去掉|缩短|调成|调到|移到|放到|挪到|剪掉|加粗|放大|缩小|加一|换一|改一|换个|改个/.test(request)) return true;
  const action=request.replace(/^(?:(?:今|明|后)(?:天|早|晚)|本周|这周|下周|周[一二三四五六日末]|[上中下]午|[零一两二三四五六七八九十\d]+(?:点|时|日|号)|前|内|\s)+/,"");
  if (/^[做写出给拍剪加换改补删](?:[一两二三四五六七八九十\d个版套条张份段]|成|掉|上|进|到)/.test(action)) return true;
  if (directed && /^(?:[一两二三四五六七八九十\d]+[版套条张份段]|[做写拍剪出改换加补删调]).+/.test(action)) return true;
  if (/^(?:把|将).+[换改删调加补剪挪]|^[做写拍剪出](?:海报|视频|短片|脚本|封面|图文|文案|报表|方案|设计)/.test(action)) return true;
  // Treat production verbs as actions only in imperative position. Their
  // appearance in a noun phrase such as “你的数据分析” is insufficient.
  return /^(?:派活|派单|创建(?:任务|工单)|交付|负责|安排|跟进|汇总|整理|收集|采集|调研|策划|复盘|制作|剪辑|设计|撰写|生成|审核|复核|检查|修复|优化|分析|导出|排期|执行|完成|拆解|拍摄|提交|对接|发布|起草|落地|交稿|交件|输出|更新报表|统计|开发|部署)/.test(action)
    || /(?:把|将).+(?:汇总|交付|整理|导出|发布|分析|完成|制作)|(?:交付|提交|发布|制作|剪辑|分析|优化|设计|排期)(?:一下|一份|一版|下)$/.test(action);
}

export function managedOrder(o: WorkOrder) {
  if (o.schedule || o.position || o.orderType) return true;
  if (administrativeOrder(o)) return false;
  // Legacy installation and upload probes were sometimes marked complete.
  // Only the known probe envelopes are excluded, never arbitrary QA work.
  if (/^PRISM-(?:CHECK\b|\d{4}-(?:M\d+|Dot)\b)/i.test(o.content.trim()) ||
    (o.sourceKind === "direct" && /^独立复核岗[｜|]验证附件上传与中文回执[。.]?$/.test(o.title.trim()))) return false;
  if (o.status !== "pending") return true;
  if (!o.rootMsgId && !o.account && !/^PRISM-/i.test(o.content) && !/只回复|只回答/.test(o.content)) return true;
  return chatHasAssignment(o.content || o.title);
}

const DAY = 86400000;
// Calendar-day arithmetic stays aligned across local DST changes.
export function dayIndex(ms: number) {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY;
}
const date = (n: number) => new Date(n * DAY);
const short = (n: number) => `${date(n).getUTCMonth()+1}/${date(n).getUTCDate()}`;
export function weekOf(n: number) { return n - (date(n).getUTCDay()+6)%7; }

export function rangeFor(start: number, due: number, from: number, days: number) {
  if (!start && !due) return null;
  const a = dayIndex(start || due), b = dayIndex(due || start);
  const to = from + days - 1;
  return {
    left: Math.max(0, a - from), width: Math.max(0, Math.min(b,to) - Math.max(a,from) + 1),
    before: b < from, after: a > to, focus: b < from ? b : a,
    clippedLeft: a < from, clippedRight: b > to,
    label: !start ? short(b)+" 截止" : !due ? short(a)+" 开始" : a === b ? short(a) : short(a)+" – "+short(b),
  };
}

export function planFilters() {
  return { project: "", status: "", priority: "", owner: "", metric: "", offset: 0, days: 7, limit: 16 };
}
type PlanFilters = ReturnType<typeof planFilters>;
export const statusName: Record<WorkOrderStatus,string> = {
  pending: "未开始", in_progress: "进行中", paused: "已暂停", done: "已完成", failed: "失败",
};
export type PlanRow = TaskSchedule & {
  prerequisite?: string; id: string; title: string; project: string; projectName: string; owner: string;
  status: WorkOrderStatus; updated: number; manual: boolean; overdue: boolean;
};

export function planRows(state: ManagerSnapshot, now: number): PlanRow[] {
  const names = effectiveProjectCardPrefs(state).customNames;
  const groups = new Map(state.groupChats.map(g => [g.id, names[g.id] || g.name]));
  const {byOrder,dependencies}=projectIndex(state);
  const orderMap=new Map((state.workOrders??[]).map(o=>[o.id,o]));
  function row(t: WorkOrder | HomeTodo): PlanRow {
    const manual = "done" in t;
    const schedule = manual ? t : t.schedule;
    const dueAtMs = schedule?.dueAtMs || 0;
    const status = manual ? (t.done ? "done" : "pending") : t.status;
    const cycle = !manual && t.workflowMode==="decision" ? state.decisions?.find(r=>"cycle-"+r.id===t.id)?.cycle : undefined;
    const project = manual ? undefined : byOrder.get(t.id);
    const before=orderMap.get(dependencies.get(t.id)??"");
    const prerequisite=project && before && byOrder.get(before.id)?.id===project.id && before.status!=="done" ? before.title || before.content.slice(0,36) : undefined;
    const pid = manual ? t.positionId : t.position;
    return {
      id: t.id, title: t.title || (manual ? "" : t.content.slice(0,60)), manual, status,
      prerequisite, project: project ? "p:"+project.id : manual ? "personal" : t.groupId ? "g:"+t.groupId : "direct",
      projectName: project ? project.title : manual ? (state.settings.teamModeEnabled ? "工作台待办" : "个人待办") : t.groupId ? groups.get(t.groupId) || "原项目" : "单聊任务",
      owner: cycle ? (cycle.phase==="reviewing" ? cycle.reviewerLabel : cycle.executorLabel) : pid ? teamPositionName(state,pid) : manual ? (state.settings.teamModeEnabled ? "共享待办" : "本人") : "未分配",
      startAtMs: schedule?.startAtMs || 0, dueAtMs, priority: schedule?.priority ?? null,
      overdue: status !== "done" && !!dueAtMs && dueAtMs < now, updated: t.updatedAtMs,
    };
  }
  return [...effectiveHomeTodos(state).map(row), ...(state.workOrders ?? []).filter(managedOrder).map(row)];
}

export function filterRows(rows: PlanRow[], f: PlanFilters) {
  return rows.filter(r => (!f.project || f.project === r.project) && (!f.status || r.status === f.status)
    && (!f.owner || r.owner === f.owner) && (!f.priority || String(r.priority) === f.priority));
}
export function metricMatch(r: PlanRow, key: string) {
  if (key === "open") return !r.manual && r.status !== "done";
  if (key === "late") return r.overdue;
  if (key === "unscheduled") return !r.startAtMs && !r.dueAtMs && r.status !== "done";
  return !key || key === r.status;
}
export function readSchedule(get: (selector: string) => string): TaskSchedule {
  const time = (sel: string) => get(sel) ? new Date(get(sel)).getTime() : 0;
  const startAtMs = time("[data-plan-start]"), dueAtMs = time("[data-plan-due]");
  const raw = get("[data-plan-priority]");
  if (![startAtMs,dueAtMs].every(v => Number.isSafeInteger(v) && v >= 0)) throw new Error("请填写有效日期");
  if (dueAtMs && dueAtMs < startAtMs) throw new Error("截止时间不能早于开始时间");
  if (raw && !/^[012]$/.test(raw)) throw new Error("优先级无效");
  return { startAtMs, dueAtMs, priority: raw ? Number(raw) : null };
}

function choices(key: string, label: string, value: string, opts: string[][]) {
  return `<select aria-label="${label}" data-plan-filter="${key}"><option value="">${label}</option>${
    opts.map(([id,name]) => `<option value="${esc(id)}" ${id === value ? "selected" : ""}>${esc(name)}</option>`).join("")
  }</select>`;
}

export function renderPlan(state: ManagerSnapshot, rows: PlanRow[], f: PlanFilters, now: number, write: boolean) {
  const today = dayIndex(now), from = weekOf(today)+f.offset, end = from+f.days-1;
  const names = effectiveProjectCardPrefs(state).customNames;
  const projects = new Map(state.groupChats.map(g => ["g:"+g.id,names[g.id] || g.name]));
  for (const r of rows) projects.set(r.project,r.projectName);
  // Changing permissions or removing the last matching task can invalidate a filter.
  if (f.project && !projects.has(f.project)) f.project = "";
  if (f.owner && !rows.some(r=>r.owner===f.owner)) f.owner = "";
  const filtered = filterRows(rows,f);
  const list = filtered.filter(r => metricMatch(r,f.metric)).sort((a,b) =>
    a.projectName.localeCompare(b.projectName,"zh-CN") || Number(b.overdue)-Number(a.overdue)
    || (a.startAtMs || a.dueAtMs || Infinity)-(b.startAtMs || b.dueAtMs || Infinity) || b.updated-a.updated);
  const grid = Array.from({length:f.days},(_,i) => from+i);
  const dayClass = (n:number) => n===today ? "is-today" : [6,0].includes(date(n).getUTCDay()) ? "is-rest" : "";
  const controls = choices("project","全部项目",f.project,[...projects]) +
    choices("owner","全部负责人",f.owner,[...new Set(rows.map(r => r.owner))].map(o => [o,o])) +
    choices("status","全部状态",f.status,Object.entries(statusName)) +
    choices("priority","优先级",f.priority,[["0","P0 · 紧急"],["1","P1 · 重要"],["2","P2 · 一般"],["null","未设置"]]);
  const metrics = [["","全部任务"],["open","团队未完成"],["in_progress","进行中"],["done","已完成"],["unscheduled","待排期"],["late","已逾期"]];
  const bars = list.slice(0,f.limit).map((r,i) => {
    const span = rangeFor(r.startAtMs,r.dueAtMs,from,f.days);
    const edit = write && !r.id.startsWith("cycle-") ? `data-pr-${r.manual ? "todo" : "wo"}-edit="${esc(r.id)}"` : "disabled";
    const attr = `title="${esc(r.title)} · ${span?.label || (r.status==="done" ? "未设日期" : "待排期")}"${write ? ' aria-label="编辑 '+esc(r.title)+'"' : ""}`;
    const bar = !span
      ? `<button class="pp-unset" ${edit}>${r.status==="done" ? "未设日期" : write ? "＋ 设置排期" : "待排期"}</button>`
      : !span.width
        ? `<button class="pp-jump" data-plan-jump="${span.focus}">${span.before?"← ":""}${span.label}${span.after?" →":""}</button>`
        : `<button ${edit} ${attr} class="pp-bar ${!r.startAtMs || !r.dueAtMs ? "point" : ""} ${span.clippedLeft?"cut-l":""} ${span.clippedRight?"cut-r":""}" style="grid-column:${span.left+1}/span ${span.width}">${span.width >= 3 && f.days===7 ? span.label : ""}</button>`;
    return `${i===0 || list[i-1].project!==r.project ? `<div class="pp-group">${esc(r.projectName)}</div>` : ""}
      <div class="pp-line ${r.overdue?"late":r.status}">
        <button class="pp-meta" ${edit} ${attr}><b>${esc(r.title)}</b>${r.prerequisite&&r.status!=="done"?`<small class="p2-wait">等待 · ${esc(r.prerequisite)}</small>`:""}
          <small>${r.priority !== null ? `<em>P${r.priority}</em> ` : ""}${esc(r.owner)}${span?" · "+span.label:""}</small>
          <span>${r.overdue ? "已逾期" : statusName[r.status]}</span>
        </button>
        <div class="pp-track">${grid.map((n,i)=>`<i style="grid-column:${i+1}" class="${dayClass(n)}"></i>`).join("")}${bar}</div>
      </div>`;
  }).join("");
  const futureYear = date(from).getUTCFullYear() !== date(end).getUTCFullYear();
  return `<section class="pp" aria-label="项目管理">
    <div class="pp-top"><h2>项目概览</h2><div class="pp-filters">${controls}
      <button data-plan-reset title="清除筛选并回到本周">重置</button></div>
      ${write?'<button class="pr-btn primary" data-pr-todo-add="1" type="button">＋ 新建任务</button>':""}
    </div>
    <div class="pp-metrics">${metrics.map(([k,name]) => `<button class="pp-stat ${k}" data-plan-metric="${k}" aria-pressed="${f.metric===k}"><i></i>${name}<strong>${filtered.filter(r=>metricMatch(r,k)).length}</strong></button>`).join("")}</div>
    <div class="pp-head"><h3>项目甘特图</h3><span>${date(from).getUTCFullYear()} 年 · ${short(from)} — ${futureYear?date(end).getUTCFullYear()+"/":""}${short(end)}</span>
      <div class="pp-nav"><button data-plan-step="-1" aria-label="上一时段">‹</button><button data-plan-step="0">今天</button><button data-plan-step="1" aria-label="下一时段">›</button></div>
      <div class="pp-nav">${[7,14].map(n=>`<button data-plan-days="${n}" aria-pressed="${f.days===n}">${n===7?"单周":"双周"}</button>`).join("")}</div>
    </div>
    <div class="pp-board" style="--days:${f.days}">
      <div class="pp-line pp-axis"><b>任务 / 负责人</b><div class="pp-track">${grid.map(n=>`<span class="${dayClass(n)}">${"日一二三四五六"[date(n).getUTCDay()]}<b>${date(n).getUTCDate()}</b></span>`).join("")}</div></div>
      ${bars || `<div class="pp-blank">${rows.length ? '当前筛选没有任务 <button data-plan-reset>清除筛选</button>' : '暂无项目任务'+(write ? "，新建任务后可在这里安排起止日期。" : "。")}</div>`}
    </div>
    ${list.length>f.limit ? `<button class="pp-more" data-plan-more>显示更多（${f.limit} / ${list.length}）</button>` : ""}
  </section>`;
}
