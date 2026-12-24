import type { ManagerSnapshot } from "./types";
import type { PrismUiCtx } from "./prism-ui";
import { dayIndex, planRows, planFilters, metricMatch, type PlanRow } from "./prism-plan";
import { prismEsc as esc, teamGate } from "./prism-team";
import { openPendingDecisions } from "./prism-decisions";

type Milestone = {id:string;title:string;kind:string;atMs:number};
export function calendarItems(s:ManagerSnapshot, business:Milestone[]=[]) {
  const items:Milestone[] = (s.calendarEvents??[]).map(e=>({id:e.id,title:e.title,kind:"日程",atMs:e.startAtMs}));
  for (const row of planRows(s,Date.now())) {
    if(!row.startAtMs&&!row.dueAtMs)continue;
    const cycle=row.id.startsWith("cycle-") && s.decisions?.find(d=>"cycle-"+d.id===row.id)?.cycle;
    items.push({id:row.id,title:row.title,kind:cycle&&cycle.phase==="observing"?"复盘":row.dueAtMs?"交付":"开始",
      atMs:cycle&&cycle.phase==="observing"&&cycle.dueMs||row.dueAtMs||row.startAtMs});
  }
  return items.concat(business).filter(e=>e.atMs>0).sort((a,b)=>a.atMs-b.atMs);
}
export function agendaGrid(items:Milestone[],year:number,month:number,day:number,first:number,days:number) {
  const byDay=new Map<number,Milestone[]>();
  for (const v of items) {
    const n=dayIndex(v.atMs);
    if(!byDay.has(n))byDay.set(n,[]);
    byDay.get(n)!.push(v);
  }
  const start=dayIndex(new Date(year,month,1).getTime());
  const today=dayIndex(Date.now());
  return '<div class="pr-cal-cell dim"></div>'.repeat(first)+Array.from({length:days},(_,i)=>{
    const list=byDay.get(start+i)??[];
    const label=`${month+1} 月 ${i+1} 日 · ${list.length} 项`;
    return `<button class="pr-cal-cell ${today===start+i?"today":""}" aria-pressed="${day===i+1}" aria-label="${label}" data-p2-day="${i+1}">
      <span class="pr-cal-day">${i+1}</span>
      ${list.slice(0,2).map(e=>`<span class="pr-cal-event" title="${esc(e.title)}">${esc(e.kind)} · ${esc(e.title)}</span>`).join("")}
      ${list.length>2?`<small>+${list.length-2}</small>`:""}</button>`;
  }).join("");
}
export function splitFocusSignalLines(lines:string[]) {
  if(!lines.length) return {summary:[] as string[], details:[] as string[]};
  return {
    summary: lines[0].split(/\s*｜\s*/).map(v=>v.trim()).filter(Boolean),
    details: lines.slice(1),
  };
}
export function focusBar(s:ManagerSnapshot,rows:PlanRow[],attention:number,decisions:number,lines:string[]) {
  const n=(metric:string)=>rows.filter(r=>metricMatch(r,metric)).length;
  const button=(key:string,label:string,count:number,warning=false)=>`<button data-p2-focus="${key}" class="${warning&&count?"warn":""}">
    <span>${label}</span><strong>${count}</strong></button>`;
  const cycles=(s.decisions??[]).filter(d=>d.cycle&&["blocked","needs_evidence"].includes(d.cycle.phase));
  const alerts=teamGate(s).canAdmin?(s.accounts??[]).filter(a=>a.authState==="logged_out"||s.accountErrors?.some(e=>e.uuid===a.uuid&&e.providerId===a.providerId)):[];
  return `<section aria-label="今日重点" class="p2-focus">
    ${button("attention","需我处理",attention)}
    ${button("decisions","其中待拍板",decisions,true)}
    ${button("open","团队未完成",n("open"))}
    ${button("unscheduled","待排期",n("unscheduled"))}
    ${button("late","已逾期",n("late"),true)}
    </section>
    ${cycles.length?`<button class="p2-issue" data-p2-focus="decisions">${cycles.length} 项执行待核对 · ${esc(cycles[0].brief.title)}</button>`:""}
    ${alerts.length?`<button class="p2-issue" data-desktop-tab="contacts">连接待检查 · ${alerts.map(a=>esc(a.alias)).join("、")}</button>`:""}
    ${lines.length?(()=>{const split=splitFocusSignalLines(lines);return `<details class="p2-signals"><summary class="p2-signal-summary">${split.summary.map(v=>`<span class="p2-signal-row">${esc(v)}</span>`).join("")}</summary>${split.details.map(v=>`<p>${esc(v)}</p>`).join("")}<button class="pr-link" data-desktop-tab="prism-ops">查看门店数据</button></details>`;})():""}`;
}
export function bindFocus(ctx:PrismUiCtx,page:{calendarDay:number;plan:ReturnType<typeof planFilters>}) {
  document.querySelectorAll<HTMLElement>("[data-p2-day]").forEach(el=>el.onclick=()=>{
    page.calendarDay=Number(el.dataset.p2Day);
    ctx.rerender();
    document.querySelector<HTMLElement>(".pr-cal-cell[aria-pressed=true]")?.focus({preventScroll:true});
  });
  document.querySelectorAll<HTMLElement>("[data-p2-focus]").forEach(el=>el.onclick=()=>{
    const f=el.dataset.p2Focus!;
    if(f==="decisions"){openPendingDecisions();ctx.rerender();return}
    const target=f==="attention"?"#p2-inbox":".pp-board";
    if(f!=="attention"){page.plan={...planFilters(),metric:f};ctx.rerender()}
    requestAnimationFrame(()=>{
      const dest=document.querySelector<HTMLElement>(target);
      if(dest) {dest.tabIndex=-1;dest.focus({preventScroll:true});dest.scrollIntoView({block:"center"})}
    });
  });
}
