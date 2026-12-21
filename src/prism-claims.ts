import type { DecisionRecord, ManagerSnapshot } from "./types";
import { type Agenda, type ClaimTask, duties, claimLine } from "./prism-council";
import { accountKeyId, effectivePrismMembers, teamGate } from "./prism-team";
import { safeExcerpt } from "./prism-memory";

const prefix="拟认领岗位 · ";
const question="是否仅将本项交付物作为只读分析或草稿分派，并由另一账号独立复盘？";

export function isClaimTask(t:unknown):t is ClaimTask {
  if(!t || typeof t!=="object")return false;
  const v=t as ClaimTask;
  return Array.isArray(v.members) && Array.isArray(v.labels) && v.members.length>0 &&
    v.members.length===v.labels.length && [...v.members,...v.labels].every(x=>typeof x==="string" && !!x) &&
    typeof v.deliverable==="string" && (!v.decision||typeof v.decision==="string");
}

// Only use saved bindings. No guessed accounts, aliases from replies or automatic seat changes.
export function claimGroups(s:ManagerSnapshot,a:Agenda){
  if(!teamGate(s).canAdmin || a.decision)return [];
  if(a.tasks?.length)return a.tasks;
  const roster=duties(s), members=effectivePrismMembers(s);
  const latest=new Map(a.turns.filter(t=>!t.failed).map(t=>[t.id,t]));
  const groups=new Map<string,ClaimTask>();
  for(const r of roster){
    const t=latest.get(r.id);
    if(!t?.claim || ["audit","lead"].includes(r.role) || t.speaker!==r.label ||
      t.claim!==claimLine(t.text) || !safeExcerpt({title:r.label,body:t.text,origin:"拟认领"}))continue;
    const key=members.find(m=>m.id===r.id)?.account;
    const id=key?accountKeyId(key):"unbound/"+r.id;
    const task:ClaimTask=groups.get(id)??{members:[],labels:[],deliverable:""};
    task.members.push(r.id);
    task.labels.push(r.label);
    task.deliverable=[...new Set([...task.deliverable.split("\n"),t.claim].filter(Boolean))].join("\n");
    groups.set(id,task);
  }
  return [...groups.values()];
}

export function claimBrief(a:Agenda,t:ClaimTask){
  if(!a.project || !a.topic.trim() || !a.evidence.trim() || !t.deliverable.trim() || t.decision || a.decision)
    throw Error("请核对项目、议题、依据和子任务提报状态");
  const brief={
    area:"智库",title:("子任务 · "+t.labels[0]+" · "+a.topic).slice(0,100).trim(),
    evidence:a.evidence.trim().slice(0,1200).trim(),proposal:t.deliverable.trim(),
    impact:t.labels.map(label=>prefix+label).join("\n"),question
  };
  if(brief.proposal.length>1200 || brief.impact.length>600)throw Error("子任务过长，请整理后提报");
  if(!safeExcerpt({title:a.topic,body:a.evidence+"\n"+brief.proposal,origin:brief.impact}))
    throw Error("请清理敏感信息与控制指令");
  return {groupId:a.project,brief};
}

// Resolve the saved names again at approval time. A renamed, missing or split binding
// requires a new review. The brief contains no provider credentials or account IDs.
export function claimRoute(s:ManagerSnapshot,b:DecisionRecord["brief"]){
  if(b.area!=="智库" || b.question!==question)return undefined;
  if(!teamGate(s).canAdmin)return "";
  const roster=duties(s), members=effectivePrismMembers(s);
  const keys=new Set<string>();
  for(const line of b.impact.split("\n")){
    const hits=roster.filter(r=>prefix+r.label===line && !["audit","lead"].includes(r.role));
    if(hits.length!==1)return "";
    const key=members.find(m=>m.id===hits[0].id)?.account;
    if(!key)return "";
    keys.add(accountKeyId(key));
  }
  return keys.size===1?[...keys][0]:"";
}

// A local intent is written before the IPC request. A lost response is never
// retried on restart, including from the stand-alone approval page.
const marker=(s:ManagerSnapshot,id:string)=>"prism-claim-inflight:"+JSON.stringify([s.localDeviceId,id]);
export function unresolved(s:ManagerSnapshot,r:DecisionRecord){
  if(r.cycle || r.brief.question!==question)return false;
  try{return !!localStorage.getItem(marker(s,r.id));}catch{return true;}
}
export function markSending(s:ManagerSnapshot,r:DecisionRecord){
  const key=marker(s,r.id);
  if(unresolved(s,r) || r.cycle)throw Error("派单已发起，请先核对回执");
  const token=crypto.randomUUID();
  localStorage.setItem(key,token);
  if(localStorage.getItem(key)!==token)throw Error("无法保存派单进度，未发起请求");
}
export function clearSending(s:ManagerSnapshot,r:DecisionRecord){
  if(r.cycle)try{localStorage.removeItem(marker(s,r.id));}catch{ /* The confirmed cycle takes precedence. */ }
}

export function matchingDecision(s:ManagerSnapshot,args:{groupId:string;brief:DecisionRecord["brief"]},since=0){
  const keys=Object.keys(args.brief) as (keyof DecisionRecord["brief"])[];
  return s.decisions?.slice().reverse().find(r=>r.groupId===args.groupId && !r.sourceId &&
    (!r.history.length || ["hold","reopen"].includes(r.history.at(-1)!.result) || r.createdAtMs>=since) &&
    keys.every(k=>r.brief[k]===args.brief[k]));
}
