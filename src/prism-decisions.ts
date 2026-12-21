import { unresolved } from "./prism-claims";
import { approvalCenter, bindApprovals } from "./prism-approval";
import { bindCycles, clearPlans, planForm, readPlan, tracking } from "./prism-cycle";
import type { DecisionRecord, DecisionResult, ManagerSnapshot } from "./types";
import type { PrismUiCtx } from "./prism-ui";
import { prismEsc as esc, snapshotInvoke, teamGate } from "./prism-team";

const labels: Record<DecisionResult,string> = {
  adopt:"已采纳", revise:"已退回补充", reject:"不采纳", hold:"暂缓", reopen:"待拍板",
};
const scopes: Record<string,string> = {
  "prism-home":"综合", "prism-ops":"运营", "prism-marketing":"营销", "prism-creative":"创作",
  "prism-projects":"项目", "prism-tasks":"任务", "prism-calendar":"排期", "prism-knowledge":"研究",
};
function session() {
  return { expanded:false, cycles:false, form:false, history:false, all:false, area:"", fields:new Map<string,string>(), notes:new Map<string,string>() };
}
let ui = session();
export function resetDecisions() { clearPlans(); ui = session(); }
export function openPendingDecisions() {
  ui.history=false;
  ui.expanded=true;
  ui.all=true;
  requestAnimationFrame(()=>document.querySelector(".pd")?.scrollIntoView({block:"start"}));
}
const last = (r: DecisionRecord) => r.history.at(-1);
export const waiting = (r: DecisionRecord) => !last(r) || ["hold","reopen"].includes(last(r)!.result);
const stamp = (t:number) => new Date(t).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
const author = (s:string) => s==="local-operator" ? "主理人" : s;

export function renderDecisions(state: ManagerSnapshot, tab: string, groupId?: string, lab=false) {
  const gate=teamGate(state);
  if (!scopes[tab] || (gate.teamMode && !state.teamSession)) return "";
  const records=(state.decisions ?? []).filter(r=>!groupId || r.groupId===groupId);
  // A lab follow-up is evidence in tracking, never another dispatchable approval.
  const decisions=lab?records.filter(r=>r.id==="lab-"+r.groupId):records;
  const pending=decisions.filter(waiting).sort((a,b)=>Number(last(a)?.result==="hold")-Number(last(b)?.result==="hold") || b.createdAtMs-a.createdAtMs);
  const closed=decisions.filter(r=>!waiting(r)).sort((a,b)=>last(b)!.atMs-last(a)!.atMs);
  const home=tab==="prism-home";
  const selected=ui.history?closed:pending;
  const names = new Map(state.groupChats.map(g=>[g.id,g.name]));
  const field = (key:string,label:string,hint:string,limit:number) => `<label class="pr-field"><span>${label}</span><textarea rows="2" class="pr-input" data-brief="${key}" maxlength="${limit}" placeholder="${hint}">${esc(ui.fields.get(key)??"")}</textarea></label>`;
  const form = !ui.form || !gate.canWrite ? "" : `<div class="pr-edit-panel" data-decision-form>
    <div class="pr-form-grid"><label class="pr-field"><span>提报事项</span><input class="pr-input" data-brief="title" maxlength="100" value="${esc(ui.fields.get("title")??"")}" placeholder="需要主理人决定的事项"></label>
    <label class="pr-field"><span>所属项目</span><select class="pr-input" data-brief="groupId"><option value="">${gate.canAdmin?"跨项目":"请选择项目"}</option>${state.groupChats.map(g=>`<option value="${esc(g.id)}" ${(ui.fields.get("groupId")??groupId)===g.id?"selected":""}>${esc(g.name)}</option>`).join("")}</select></label>
    ${field("evidence","分析依据","观察期、数据来源、发现与缺口",1200)}
    ${field("proposal","调优建议","怎么调，备选方案是什么",1200)}
    ${field("impact","影响与风险（选填）","预计收益、成本、风险、复盘日期",600)}
    ${field("question","请主理人决定","需要选择哪个方案或确认什么范围",400)}</div>
    <div class="pr-head-actions"><button class="pr-btn ghost" data-decision-view="cancel">取消</button><button class="pr-btn primary" data-decision-submit>提交待拍板</button></div></div>`;

  const cards = !home && !ui.expanded && !ui.history ? "" : selected.slice(0,ui.all?selected.length:3).map(r=>{
    const b = r.brief, recent=last(r), open=waiting(r);
    const history = !r.history.length ? "" : `<details><summary>决策记录（${r.history.length}）</summary>${r.history.map(h=>`<p>${stamp(h.atMs)} · ${esc(author(h.by))} · ${labels[h.result]} ${esc(h.note)}</p>`).join("")}</details>`;
    return `<article class="pd-item" data-decision-id="${esc(r.id)}" data-revision="${r.history.length}">
      <div class="pd-info"><span class="pr-tag">${recent?labels[recent.result]:"待拍板"}</span>
      ${esc(b.area)} · ${esc(r.groupId ? names.get(r.groupId) || "原项目" : r.sourceId ? "单聊" : "跨项目")} · ${esc(author(r.submittedBy))} · ${stamp(r.createdAtMs)}</div>
      <h3>${esc(b.title)}</h3>
      <dl><dt>依据</dt><dd>${esc(b.evidence)}</dd><dt>建议</dt><dd>${esc(b.proposal)}</dd>
      <dt>影响</dt><dd>${esc(b.impact || "暂未提供")}</dd></dl>
      <div class="pd-question">${esc(b.question)}</div>
      ${recent?.note?`<p>处理意见 · ${esc(recent.note)}</p>`:""}${history}
      ${gate.canAdmin && open ? planForm(state,r) : ""}
      ${recent?.result==="adopt"&&!r.cycle?'<p class="pr-muted">历史决定，未自动派单。</p>':""}
      ${gate.canAdmin && !r.cycle ? `<div class="pd-actions">
        ${open?`<input class="pr-input" aria-label="处理意见" data-decision-note maxlength="500" placeholder="处理意见，退回补充时必填" value="${esc(ui.notes.get(r.id)??"")}">
        <button class="pr-btn primary" data-decide="adopt" ${unresolved(state,r)?"disabled":""}>采纳并派单</button>
        <button class="pr-btn ghost" data-decide="revise">退回补充</button>
        ${recent?.result==="hold"?"":'<button class="pr-btn ghost" data-decide="hold">暂缓</button>'}
        <button class="pr-link" data-decide="reject">不采纳</button>` : '<button class="pr-link" data-decide="reopen">重新待拍板</button>'}
      </div>`:""}
    </article>`;
  }).join("");
  const active = records.filter(r=>r.cycle && !["reviewed","stopped"].includes(r.cycle.phase));
  const track = home && !ui.history && !lab
    ? (active.length ? `<details class="pr-track"><summary>执行跟踪 · ${active.length} 项</summary>${tracking(state,active,gate.canAdmin,false)}</details>` : "")
    : (home || ui.expanded || ui.history) && records.some(r=>r.cycle) ? tracking(state,records,gate.canAdmin,ui.cycles) : "";
  return `<section class="pd" aria-label="待拍板">
    <div class="pd-head">${pending.length && !ui.history ? `<h2>${gate.canAdmin?"待我拍板":"待主理人拍板"}</h2><span class="pr-count-badge">${pending.length}</span>` : ""}
      <span class="pr-spacer"></span>
      ${lab && gate.canAdmin?`<button class="pr-link" data-pr-lab>独立闭环测试</button>`:""}
      ${!home && pending.length ? `<button class="pr-link" data-decision-view="expand">${ui.expanded?"收起":"展开方案"}</button>` : ""}
      ${!home && !pending.length && records.some(r=>r.cycle) ? `<button class="pr-link" data-decision-view="expand">${ui.expanded?"收起":"执行跟踪"}</button>` : ""}
      <button class="pr-link" data-decision-view="history">${ui.history?"返回待拍板":"决策记录（"+closed.length+"）"}</button>
      ${!lab && gate.canWrite?`<button class="pr-btn ghost" data-decision-view="new" data-area="${scopes[tab]}">＋ 提报方案</button>`:""}
    </div>
    ${lab?"":form}
    ${!home && !ui.expanded && !ui.history ? "" : cards || (ui.history ? '<p class="pr-muted">还没有已处理的方案。</p>' : "")}
    ${cards && selected.length>3 ? `<button class="pr-link" data-decision-view="more">${ui.all?"收起":"查看全部 "+selected.length+" 项"}</button>` : ""}
    ${track}
    ${approvalCenter(state,groupId)}
  </section>`;
}

export function bindDecisions(ctx: PrismUiCtx) {
  const root = document.querySelector<HTMLElement>(".pd");
  if (!root) return;
  bindCycles(root,ctx);
  bindApprovals(root,ctx);
  const scope=ui;
  const refresh = () => { ctx.rerender(); };
  root.querySelectorAll<HTMLButtonElement>("[data-pr-lab]").forEach(btn=>btn.onclick=async()=>{
    if(scope!==ui || btn.disabled) return;
    btn.disabled=true;
    try {
      await snapshotInvoke(ctx,"create_decision_lab");
      ui.history=false;ui.all=true;ui.form=false;refresh();
    }catch(e){ctx.notice(String(e));}
    finally{btn.disabled=false;}
  });
  root.querySelectorAll<HTMLInputElement>("[data-brief]").forEach(el=>el.oninput=()=>scope.fields.set(el.dataset.brief!,el.value));
  root.querySelectorAll<HTMLInputElement>("[data-decision-note]").forEach(el=>{
    el.oninput=()=>scope.notes.set(el.closest<HTMLElement>("[data-decision-id]")!.dataset.decisionId!,el.value);
  });
  root.querySelectorAll<HTMLButtonElement>("[data-decision-view]").forEach(el=>el.onclick=()=>{
    if (scope!==ui) return;
    switch(el.dataset.decisionView){
      case "expand": ui.expanded=!ui.expanded; ui.history=false; break;
      case "history": ui.history=!ui.history; ui.all=false; break;
      case "cycles": ui.cycles=!ui.cycles; break;
      case "more": ui.all=!ui.all; break;
      case "new": ui.form=true; ui.area=el.dataset.area!; ui.history=false; break;
      case "cancel": ui.fields.clear(); ui.form=false; break;
    }
    refresh();
  });
  root.querySelectorAll<HTMLButtonElement>("[data-decide],[data-decision-submit]").forEach(btn=>btn.onclick=async()=>{
    if (scope!==ui || btn.disabled) return;
    const state=ctx.getState();
    if (!state || !teamGate(state).canWrite) return;
    btn.disabled=true;
    try {
      if (btn.dataset.decide) {
        if (!teamGate(state).canAdmin) return;
        const card=btn.closest<HTMLElement>("[data-decision-id]")!;
        const id=card.dataset.decisionId!;
        const note=card.querySelector<HTMLInputElement>("[data-decision-note]")?.value.trim()||"";
        if (btn.dataset.decide==="revise" && !note) {ctx.notice("请写明需要补充什么");return;}
        const plan=btn.dataset.decide==="adopt"?readPlan(state,id,card):null;
        await snapshotInvoke(ctx,"resolve_prism_decision",{id,revision:Number(card.dataset.revision),result:btn.dataset.decide,note,plan});
        if (scope!==ui) return;
        ui.notes.delete(id);
        ui.history=false; ui.cycles=false; ui.all=false;
        ctx.notice(plan?.hours===0?"已派单，收齐并核对凭证后自动复算":plan?"已建立跟踪工单，等待执行回执":"已记录决定，未派单");
      } else {
        const values = new Map(ui.fields);
        root.querySelectorAll<HTMLInputElement>("[data-brief]").forEach(el=>values.set(el.dataset.brief!,el.value));
        const {groupId,...fields}=Object.fromEntries(values);
        await snapshotInvoke(ctx,"submit_prism_decision",{groupId:groupId||null,brief:{...fields,area:ui.area}});
        if (scope!==ui) return;
        ui.fields.clear(); ui.form=false; ui.history=false; ui.expanded=true;
        ctx.notice("已提交待拍板");
      }
      refresh();
    } catch(e) { if (scope===ui) ctx.notice(String(e)); }
    finally { btn.disabled=false; }
  });
}
