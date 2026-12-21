import type { PrismUiCtx } from "./prism-ui";
import { ledgerKey, readLedger } from "./prism-business-data";
import { teamGate } from "./prism-team";

export interface SupplementPlanRoute { store:string; platform:string; decision:"collect"|"skip"; reason:string }
export interface SupplementLeaseLike { targetStore:string; platform:string; businessDay:string; active:boolean; expiresAt:number }

// Split the backend plan into candidate routes and routes that must be
// skipped: frozen/complete rows stay skipped, and any gap route with an
// active same-day lease held by another executor is deferred instead of
// double-collected. Lease state only covers THIS machine's ledger, so a
// route in `collect` is NOT confirmed idle — absence or expiry of a local
// lease does not prove the other seat is free. The UI must require an
// explicit per-route check before any route is sent.
export function supplementCollectRoutes(
  plan:{businessDay:string;routes:SupplementPlanRoute[]},
  leases:SupplementLeaseLike[],
  now:number,
) {
  const collect:{store:string;platform:string;reason:string}[]=[];
  const skipped:{store:string;platform:string;reason:string}[]=[];
  for(const r of plan.routes){
    if(r.decision!=="collect"){skipped.push({store:r.store,platform:r.platform,reason:r.reason});continue;}
    const busy=leases.some(l=>l.active&&l.expiresAt>now&&l.businessDay===plan.businessDay
      &&l.targetStore===r.store&&l.platform===r.platform);
    if(busy)skipped.push({store:r.store,platform:r.platform,reason:"他席在途"});
    else collect.push({store:r.store,platform:r.platform,reason:r.reason});
  }
  return {collect,skipped};
}

type PlanRow={store:string;platform:string;kind:"skip"|"confirm";reason:string;box?:HTMLInputElement};
type PlanShape={businessDay:string;routes:SupplementPlanRoute[]};

export function bindAdvisorSchedule(ctx:PrismUiCtx) {
  const node=document.querySelector<HTMLElement>("[data-advisor-schedule]");
  const state=ctx.getState();
  if (!node || !state || teamGate(state).teamMode || !teamGate(state).canAdmin) return;
  const key=ledgerKey(state);
  node.className="biz-daily";
  node.textContent="";
  const hint=document.createElement("span");
  hint.setAttribute("role","status");
  hint.textContent="核对 02 定时任务…";
  const button=document.createElement("button");
  button.type="button";
  button.className="pr-btn ghost";
  button.disabled=true;
  button.textContent="查看定时状态";
  const info=document.createElement("small");
  info.textContent="首次启用即发起一次。折光运行时每天 09:30 取昨日数据，休眠后当日补查。不操作投放，不读财务。";
  const supplement=document.createElement("button");
  supplement.type="button";
  supplement.className="pr-btn";
  supplement.textContent="补采已勾选缺项";
  supplement.hidden=true;
  const planBox=document.createElement("div");
  planBox.className="advisor-plan";
  planBox.hidden=true;
  node.appendChild(hint);
  node.appendChild(button);
  node.appendChild(info);
  node.appendChild(supplement);
  node.appendChild(planBox);
  const current=()=>{
    const s=ctx.getState();
    return s && node.isConnected && ledgerKey(s)===key && teamGate(s).canAdmin && !teamGate(s).teamMode;
  };
  let planDay:string|null=null;
  let planRows:PlanRow[]=[];
  let planReady=false;
  let sending=false;
  const selected=()=>planRows.filter(r=>r.kind==="confirm"&&r.box?.checked===true);
  const updateSupplement=()=>{supplement.disabled=sending||!planReady||selected().length===0;};
  const clearPlan=()=>{
    planDay=null;planRows=[];planReady=false;
    planBox.textContent="";
    planBox.hidden=true;
  };
  const renderPlan=(plan:PlanShape)=>{
    const head=document.createElement("small");
    head.textContent=`业务日 ${plan.businessDay}：仅补采已勾选路由。已核完整、身份冻结、他席在途不可选；本机无五店机空闲证据，勾选前请逐路确认。`;
    planBox.appendChild(head);
    for(const row of planRows){
      const line=document.createElement("label");
      if(row.kind==="skip"){
        line.textContent=`${row.store}·${row.platform} 跳过（${row.reason}）`;
      }else{
        const box=document.createElement("input");
        box.type="checkbox";
        box.checked=false;
        box.onchange=()=>updateSupplement();
        row.box=box;
        line.appendChild(box);
        const text=document.createElement("span");
        text.textContent=`${row.store}·${row.platform} 待确认可补（${row.reason}）`;
        line.appendChild(text);
      }
      planBox.appendChild(line);
    }
  };
  async function fetchPlan(){
    const r=await ctx.invoke<{enabled:boolean;canSupplement?:boolean;plan?:PlanShape|null}>(
      "prism_daily_report",{action:"advisor_supplement_plan"});
    return r;
  }
  async function refreshPlan(){
    clearPlan();
    if(!current()){updateSupplement();return;}
    try{
      const r=await fetchPlan();
      if(!current()){clearPlan();return;}
      if(r.enabled!==true||r.canSupplement!==true||!r.plan){updateSupplement();return;}
      const s=ctx.getState();
      const ledger=s?readLedger(s):null;
      const {collect,skipped}=supplementCollectRoutes(r.plan,ledger?.cloudLeases??[],Date.now());
      planDay=r.plan.businessDay;
      planRows=[
        ...skipped.map(x=>({store:x.store,platform:x.platform,kind:"skip" as const,reason:x.reason})),
        ...collect.map(x=>({store:x.store,platform:x.platform,kind:"confirm" as const,reason:x.reason})),
      ];
      renderPlan(r.plan);
      planReady=true;
      planBox.hidden=false;
      supplement.hidden=false;
    }catch{
      clearPlan();
      if(current())hint.textContent="补采计划核对失败，已禁发，请重新查看定时状态。";
    }
    updateSupplement();
  }
  supplement.onclick=async()=>{
    if(sending||!current()||!planReady)return;
    const picked=selected();
    if(picked.length===0){hint.textContent="请先勾选经逐路确认空闲的路由。";return;}
    sending=true;
    updateSupplement();
    try{
      // Re-verify right before sending: the plan and this machine's lease
      // view may have changed since the checkboxes were ticked.
      const fresh=await fetchPlan();
      if(!current())return;
      if(fresh.enabled!==true||fresh.canSupplement!==true||!fresh.plan||fresh.plan.businessDay!==planDay){
        hint.textContent="补采计划已变化，未发出，请重新勾选。";
        await refreshPlan();
        return;
      }
      const s=ctx.getState();
      const ledger=s?readLedger(s):null;
      const {collect}=supplementCollectRoutes(fresh.plan,ledger?.cloudLeases??[],Date.now());
      const still=new Set(collect.map(c=>c.store+"/"+c.platform));
      const send=picked.filter(r=>still.has(r.store+"/"+r.platform));
      if(send.length===0){
        hint.textContent="所选路由已在他席在途或状态变化，未发出。";
        await refreshPlan();
        return;
      }
      const routes=send.map(r=>`${r.store}/${r.platform}`).join(",");
      const r=await ctx.invoke<{enabled:boolean;summary:string}>("prism_daily_report",{action:"advisor_supplement:"+routes});
      if(!current())return;
      const note=send.length<picked.length?"（部分路由已让路于他席在途）":"";
      hint.textContent=r.summary+note;
      await change("status");
      if(current()&&note)hint.textContent+=note;
    }catch{
      if(current())hint.textContent="补采未发出，请重新核对状态。";
      await refreshPlan();
    }finally{
      sending=false;
      updateSupplement();
    }
  };
  async function change(action:"status"|"enable"|"disable"){
    if(!current())return;
    button.disabled=true;
    try{
      const r=await ctx.invoke<{enabled:boolean;summary:string;canSupplement?:boolean}>("prism_daily_report",{action:"advisor_"+action});
      if(!current())return;
      hint.textContent=r.summary;
      const show=r.enabled&&r.canSupplement===true;
      supplement.hidden=!show;
      if(show)await refreshPlan();else clearPlan();
      if(!current())return;
      updateSupplement();
      button.textContent=r.enabled?"关闭 02 定时采集":"启用 02 只读采集 · 09:30";
      button.onclick=()=>void change(r.enabled?"disable":"enable");
    }catch{
      if(!current())return;
      supplement.hidden=true;clearPlan();updateSupplement();
      hint.textContent="未能核对 02 的定时状态，请重新检查。";
      button.textContent="重新检查";
      button.onclick=()=>void change("status");
    }finally{button.disabled=false;}
  }
  void change("status");
}
