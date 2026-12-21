import type { DecisionPlan, DecisionRecord, ManagerSnapshot } from "./types";
import type { PrismUiCtx } from "./prism-ui";
import type { Agenda, ClaimTask } from "./prism-council";
import { claimBrief, claimGroups, claimRoute, clearSending, markSending, matchingDecision, unresolved } from "./prism-claims";
import { claimCandidates } from "./prism-cycle";
import { accountKeyId, isSnapshotLike, teamGate } from "./prism-team";
import { safeExcerpt } from "./prism-memory";

type Selection={indices:number[]; reviewer:string; metric:string; hours:number};
type Session={
  a:Agenda; initial:ManagerSnapshot; ctx:Pick<PrismUiCtx,"invoke"|"setState">;
  active:()=>boolean; persist:()=>void;
};

export function claimTarget(s:ManagerSnapshot,a:Agenda,t:ClaimTask){
  const args=claimBrief(a,{...t,decision:undefined});
  const route=claimRoute(s,args.brief);
  const executor=claimCandidates(s,a.project).find(m=>m.k===route);
  return {args,executor};
}

function authorize(session:Session,s:unknown):asserts s is ManagerSnapshot{
  const old=session.initial;
  if(!session.active() || !isSnapshotLike(s) || s.localDeviceId!==old.localDeviceId ||
    s.teamSession?.username!==old.teamSession?.username || teamGate(s).teamMode!==teamGate(old).teamMode ||
    !teamGate(s).canAdmin || !teamGate(s).canDispatch || !teamGate(s).canApprove ||
    !claimCandidates(s,session.a.project).length)
    throw Error("身份、项目或授权已变化，停止分派");
}

function prepare(session:Session,s:ManagerSnapshot,pick:Selection){
  authorize(session,s);
  const {a}=session, tasks=claimGroups(s,a);
  const reviewer=claimCandidates(s,a.project).find(x=>x.k===pick.reviewer);
  const {metric,hours}=pick;
  if(!pick.indices.length)throw Error("请勾选需要派单的交付物");
  if(!reviewer)throw Error("请指定本项目可用的独立复核人");
  if(!metric.trim() || metric.length>100 || /[\r\n]/.test(metric) ||
    !safeExcerpt({title:metric,body:"",origin:"跟踪指标"}) || !Number.isInteger(hours) || hours<1 || hours>720)
    throw Error("请填写跟踪指标及 1 至 720 小时的观察期");
  const used=new Set([reviewer.k]);
  return pick.indices.map(index=>{
    const t=tasks[index];
    if(!t || t.submitting)throw Error("子任务变化或提报结果待核对，请只读刷新");
    const {args,executor}=claimTarget(s,a,t);
    if(!executor || used.has(executor.k))throw Error("执行账号须可用、互不重复，并与独立复核人分开");
    used.add(executor.k);
    const record=matchingDecision(s,args,a.created);
    if(t.decision!==record?.id || record && (record.cycle || unresolved(s,record) || record.history.length))
      throw Error("这项已有处理记录或状态已变化，请核对后单独处理");
    const plan:DecisionPlan={groupId:a.project,executor:executor.key,reviewer:reviewer.key,
      metric:metric.trim(),baseline:"",hours,analysisOnly:true};
    return {index,args,plan,decision:t.decision,executor:executor.label,reviewer:reviewer.label};
  });
}

export async function checkClaims(session:Session){
  const {a,ctx}=session;
  const state=await ctx.invoke("get_manager_state");
  authorize(session,state);
  for(const task of a.tasks??[]){
    const {args}=claimTarget(state,a,task);
    const hit=matchingDecision(state,args,a.created);
    if(!hit || task.decision && task.decision!==hit.id)continue;
    if(task.submitting){task.decision=hit.id;delete task.submitting;}
    clearSending(state,hit);
  }
  session.persist();
  ctx.setState(state);
  return state;
}

function confirmed(record:DecisionRecord|undefined,plan:DecisionPlan){
  const p=record?.cycle?.plan;
  return !!record?.cycle?.executionId && p && p.analysisOnly && p.groupId===plan.groupId &&
    accountKeyId(p.executor)===accountKeyId(plan.executor) && accountKeyId(p.reviewer)===accountKeyId(plan.reviewer) &&
    p.metric===plan.metric && p.hours===plan.hours && p.baseline===plan.baseline;
}

export async function dispatchClaims(session:Session,pick:Selection){
  const {initial,ctx,a}=session;
  const approved=prepare(session,initial,pick);
  let state=await checkClaims(session);
  if(JSON.stringify(approved)!==JSON.stringify(prepare(session,state,pick)))
    throw Error("执行人、复核人或交付物已变化，请重新核对");
  a.tasks=claimGroups(state,a);
  session.persist();
  let count=0;
  try{
    for(const entry of approved){
      const {index,args,plan}=entry, task=a.tasks[index];
      const latest=prepare(session,state,{...pick,indices:[index]})[0];
      if(JSON.stringify(latest)!==JSON.stringify(entry))throw Error("提报前岗位已变化");
      if(!task.decision){
        task.submitting=true;
        session.persist();
        const next=await ctx.invoke("submit_prism_decision",args);
        authorize(session,next);
        const record=matchingDecision(next,args,a.created);
        if(!record || record.history.length || record.cycle)throw Error("未读回待审记录");
        task.decision=record.id;
        delete task.submitting;
        session.persist();
        state=next;
        ctx.setState(state);
      }
      const checked=prepare(session,state,{...pick,indices:[index]})[0];
      if(JSON.stringify(checked)!==JSON.stringify({...entry,decision:task.decision}))throw Error("拍板前岗位已变化");
      const record=state.decisions!.find(r=>r.id===task.decision)!;
      markSending(state,record);
      const next=await ctx.invoke("resolve_prism_decision",{id:record.id,revision:record.history.length,result:"adopt",note:"",plan});
      authorize(session,next);
      const receipt=next.decisions?.find(r=>r.id===record.id);
      if(!confirmed(receipt,plan))throw Error("未读回派单凭证");
      clearSending(next,receipt!);
      count++;
      state=next;
      ctx.setState(state);
    }
  }catch{
    try{await checkClaims(session);}catch{ /* The intent remains locked until readback. */ }
    throw Error("分派中断，已停止后续请求。请逐项核对状态，结果不明的项只可刷新回执。");
  }
  return count;
}
