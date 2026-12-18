import type { ManagerSnapshot, WorkOrder } from "./types";
import { prismEsc as esc, teamGate } from "./prism-team";
import type { PrismUiCtx } from "./prism-ui";

type Project = { id:string; title:string; goal:string; groups:string[]; orders:string[]; updated:number; archived:boolean };
type Shelf = { projects:Project[]; maintenance:string[]; dependencies:[string,string][] };
const empty = ():Shelf=>({projects:[],maintenance:[],dependencies:[]});
function key(s:ManagerSnapshot) {
  return JSON.stringify(["prism.projects.v2",s.localDeviceId||"local",s.settings?.teamModeEnabled ? s.teamSession?.username : null]);
}
function read(s:ManagerSnapshot):Shelf {
  if (!teamGate(s).canAdmin) return empty();
  const v=JSON.parse(localStorage.getItem(key(s)) || "null") ?? empty();
  if (![v.projects,v.maintenance,v.dependencies].every(Array.isArray) ||
      v.projects.some((p:Project)=>!p || typeof p.id!=="string" || typeof p.title!=="string" || typeof p.goal!=="string" ||
        !Array.isArray(p.groups) || !Array.isArray(p.orders)) || v.dependencies.some((p:unknown)=>!Array.isArray(p))) throw Error("本机项目记录需要恢复，未覆盖原记录");
  return v;
}
export function shelf(s:ManagerSnapshot) {
  try {return read(s)} catch {return empty()}
}
// Only explicit membership affects a work order. Linking a chat never moves its history.
export function projectIndex(s:ManagerSnapshot) {
  const data=shelf(s);
  const visible=new Set(s.groupChats.map(g=>g.id));
  const byOrder=new Map<string,Project>();
  for (const project of data.projects) {
    if (!project.archived && project.groups.every(g=>visible.has(g)))
      for (const id of project.orders) byOrder.set(id,project);
  }
  return {byOrder,dependencies:new Map(data.dependencies)};
}
export function administrativeOrder(o:WorkOrder) {
  return !o.schedule && !o.position && !o.orderType && o.workflowMode!=="decision" &&
    /^(?:DOTAPP\d+\b|PRISM-(?:CHECK\b|\d{4}-(?:M\d+|Dot)\b))/i.test((o.content || o.title || "").trim());
}
export function workingView(s:ManagerSnapshot) {
  const hidden=new Set(shelf(s).maintenance);
  const orders=s.workOrders??[];
  const keep=orders.filter(o=>!hidden.has(o.id) || o.workflowMode==="decision");
  return keep.length===orders.length ? s : {...s,workOrders:keep};
}
export function dependencyValid(edges:[string,string][],id:string,parent:string) {
  const seen=new Set([id]), graph=new Map(edges);
  let next=parent;
  while(next) {
    if(seen.has(next))return false;
    seen.add(next); next=graph.get(next)??"";
  }
  return true;
}
const name=(o:WorkOrder)=>esc((o.title || o.content).slice(0,80));
export function portfolio(s:ManagerSnapshot,orders:WorkOrder[]) {
  if(!teamGate(s).canAdmin)return "";
  const data=shelf(s), {byOrder,dependencies}=projectIndex(s);
  const render=(p?:Project)=>{
    const ids=new Set(p?.orders), members=orders.filter(o=>ids.has(o.id));
    const done=members.filter(o=>o.status==="done").length;
    const enabled=orders.filter(o=>!byOrder.has(o.id)||byOrder.get(o.id)?.id===p?.id);
    return `<details class="p2-project"><summary>${p?`<span>${esc(p.title)}</span><small>${done} / ${members.length} 已完成</small>`:"＋ 新建独立项目"}</summary>
      <form data-p2-project="${esc(p?.id??"")}">
      <label>项目名称<input class="pr-input" name="title" maxlength="60" required value="${esc(p?.title??"")}"></label>
      <label>目标与验收标准<input class="pr-input" name="goal" maxlength="180" value="${esc(p?.goal??"")}" placeholder="门店、目标、观察周期"></label>
      <fieldset><legend>协作群</legend>${s.groupChats.map(g=>`<label><input type="checkbox" name="groups" value="${esc(g.id)}" ${p?.groups.includes(g.id)?"checked":""}>${esc(g.name)}</label>`).join("")||"暂无群聊"}</fieldset>
      <fieldset><legend>归入项目的工单</legend>${enabled.map(o=>`<label><input type="checkbox" name="orders" value="${esc(o.id)}" ${ids.has(o.id)?"checked":""}>${name(o)}</label>`).join("")||"暂无可归入工单"}</fieldset>
      <button class="pr-btn primary">保存项目</button>
      ${p?`<button type="button" class="pr-link" data-p2-archive="${esc(p.id)}">归档项目，保留工单</button>`:""}</form>
      ${members.length>1?`<h3>工单前置条件</h3>${members.map(o=>`<label class="p2-before">${name(o)}<select class="pr-input" data-p2-before="${esc(o.id)}"><option value="">无前置任务</option>${members.filter(m=>m.id!==o.id).map(m=>`<option value="${esc(m.id)}" ${dependencies.get(o.id)===m.id?"selected":""}>等待 · ${name(m)}</option>`).join("")}</select></label>`).join("")}<small>用于排期提示，不会自动派单。</small>`:""}
      </details>`;
  };
  return `<section class="p2-portfolio"><div class="p2-section"><h2>独立项目</h2><small>仅本机 · 保留现有群和分岗</small></div>
    ${data.projects.filter(p=>!p.archived).map(render).join("")}${render()}
    ${data.projects.filter(p=>p.archived).map(p=>`<button class="pr-link" data-p2-archive="${esc(p.id)}">恢复「${esc(p.title)}」</button>`).join("")}</section>`;
}
export function maintenance(s:ManagerSnapshot) {
  if(!teamGate(s).canAdmin)return "";
  const data=shelf(s);
  const list=(s.workOrders??[]).filter(o=>o.workflowMode!=="decision"&&(administrativeOrder(o)||data.maintenance.includes(o.id)));
  return list.length?`<details class="p2-archive"><summary>内部维护 · ${list.length}</summary><p>仅调整本机工作台显示，不中止或删除任务。</p>${list.map(o=>`<div>${name(o)} <button class="pr-link" data-p2-maintenance="${esc(o.id)}">${data.maintenance.includes(o.id)?"恢复显示":"移出工作台"}</button></div>`).join("")}</details>`:"";
}

export function bindPortfolio(ctx:PrismUiCtx,s:ManagerSnapshot) {
  if(!teamGate(s).canAdmin)return;
  function save(change:(data:Shelf)=>void,refresh=true) {
    const now=ctx.getState();
    if(!now||!teamGate(now).canAdmin||key(now)!==key(s))return false;
    try {
      const data=read(s);
      change(data);
      localStorage.setItem(key(s),JSON.stringify(data));
    } catch(e){ctx.notice(e instanceof Error?e.message:"本机存储不可用");return false}
    if(refresh)ctx.rerender();
    return true;
  }
  document.querySelectorAll<HTMLFormElement>("[data-p2-project]").forEach(form=>form.onsubmit=e=>{
    e.preventDefault();
    const fields=new FormData(form);
    save(data=>{
      const id=form.dataset.p2Project||crypto.randomUUID();
      const title=String(fields.get("title")||"").trim();
      if(!title)throw Error("请填写项目名称");
      const groups=fields.getAll("groups").map(String), orders=fields.getAll("orders").map(String);
      for(const o of s.workOrders??[])if(orders.includes(o.id)&&o.groupId&&!groups.includes(o.groupId))throw Error("请同时勾选工单所属协作群");
      const rest=data.projects.filter(p=>p.id!==id);
      if(rest.some(p=>!p.archived&&p.orders.some(i=>orders.includes(i))))throw Error("工单已归入其他项目，请先移出");
      const old=data.projects.find(p=>p.id===id)?.orders??[];
      data.dependencies=data.dependencies.filter(([a,b])=>![a,b].some(i=>old.includes(i)&&!orders.includes(i)));
      data.projects=[{id,title,goal:String(fields.get("goal")||"").trim(),groups,orders,updated:Date.now(),archived:false},...rest];
    });
  });
  document.querySelectorAll<HTMLElement>("[data-p2-archive]").forEach(b=>b.onclick=()=>save(d=>{
    const p=d.projects.find(p=>p.id===b.dataset.p2Archive);
    if(!p)return;
    if(p.archived&&d.projects.some(x=>!x.archived&&x.orders.some(i=>p.orders.includes(i))))throw Error("原工单已归入其他项目，请先移出");
    p.archived=!p.archived;
  }));
  document.querySelectorAll<HTMLElement>("[data-p2-maintenance]").forEach(b=>b.onclick=()=>save(d=>{
    const id=b.dataset.p2Maintenance!;
    d.maintenance=d.maintenance.includes(id)?d.maintenance.filter(i=>i!==id):[...d.maintenance,id];
  }));
  document.querySelectorAll<HTMLSelectElement>("[data-p2-before]").forEach(input=>input.onchange=()=>{
    const id=input.dataset.p2Before!;
    if(!save(d=>{
      if(!dependencyValid(d.dependencies,id,input.value))throw Error("不能形成循环依赖");
      d.dependencies=d.dependencies.filter(([i])=>i!==id);
      if(input.value)d.dependencies.push([id,input.value]);
    },false))input.value=projectIndex(s).dependencies.get(id)??"";
    else ctx.notice("排期依赖已保存");
  });
}
