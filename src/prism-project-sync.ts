import type { ManagerSnapshot } from "./types";
import type { PrismUiCtx } from "./prism-ui";
import { teamGate } from "./prism-team";

export type Project={id:string; title:string; goal:string; groups:string[]; orders:string[]; updated:number; archived:boolean};
export type Board={projects:Project[]; dependencies:[string,string][]};
type Entry={project:Project; dependencies:[string,string][]};
type Remote={revision:number; channel:string; data:Board};
export type Shelf=Board & {maintenance:string[]; synced?:Remote & {at:number; automatic:boolean}};
const empty=():Board=>({projects:[],dependencies:[]});

// A change to dependency edges is a change to that project. Independent
// projects can merge; a conflicting edit never wins by device wall clock.
function split(board:Board) {
  const byOrder=new Map<string,string>();
  const out=new Map<string,Entry>();
  for(const p of board.projects) {
    if(out.has(p.id)) throw Error("项目编号重复，未同步");
    out.set(p.id,{project:p,dependencies:[]});
    if(!p.archived)for(const id of p.orders){
      if(byOrder.has(id))throw Error("同一工单被归入不同项目，请先核对");
      byOrder.set(id,p.id);
    }
  }
  for(const [id,parent] of board.dependencies){
    const pid=byOrder.get(id);
    if(pid&&pid===byOrder.get(parent))out.get(pid)!.dependencies.push([id,parent]);
  }
  return out;
}
function fingerprint(entry:Entry|undefined) {
  if(!entry)return "";
  const p=entry.project;
  return JSON.stringify([p.id,p.title,p.goal,p.archived,[...p.groups].sort(),[...p.orders].sort(),[...entry.dependencies].sort()]);
}
export function mergeProjects(base:Board,here:Board,there:Board):Board {
  const old=split(base), local=split(here), remote=split(there);
  const result=empty();
  for(const id of new Set([...local.keys(),...remote.keys(),...old.keys()])){
    const a=local.get(id), b=remote.get(id), before=fingerprint(old.get(id));
    const left=fingerprint(a),right=fingerprint(b);
    if(before&&(!a||!b))throw Error("历史项目缺失，请检查工作区或备份，本机未覆盖");
    if(left!==right&&left!==before&&right!==before)
      throw Error("「"+(a?.project.title??"项目")+"」两端均有修改，已保留两端版本，请核对后统一修改再同步");
    const picked=left===before?b:a;
    if(picked){result.projects.push(picked.project);result.dependencies.push(...picked.dependencies)}
  }
  split(result); // Reject incompatible moves across independent project edits.
  return result;
}
const same=(a:Board,b:Board)=>{
  const left=split(a),right=split(b);
  return left.size===right.size&&Array.from(left).every(([id,x])=>fingerprint(x)===fingerprint(right.get(id)));
};
export function syncPending(s:Shelf){
  try{return !s.synced||!same(s,s.synced.data)}catch{return true}
}

const busy=new Set<string>();
const rerun=new Map<string,()=>void>();
export async function syncProjects(ctx:PrismUiCtx,s:ManagerSnapshot,key:(s:ManagerSnapshot)=>string, read:()=>Shelf,automatic:boolean) {
  const id=key(s);
  if(busy.has(id)){
    if(automatic)rerun.set(id,()=>void syncProjects(ctx,s,key,read,automatic));
    else ctx.notice("正在同步，请稍候");
    return;
  }
  const active=()=>{
    const now=ctx.getState();
    return !!now&&teamGate(now).canAdmin&&key(now)===id;
  };
  if(!active())return;
  busy.add(id);
  try{
    const before=localStorage.getItem(id);
    const local=read();
    const guard=()=>{
      if(!active()||before!==localStorage.getItem(id))throw Error("本机项目或身份已变化，未覆盖本机，请重新同步");
    };
    const owner=s.settings?.teamModeEnabled?"team:"+s.teamSession?.username:"single";
    const fetch=()=>ctx.invoke<Remote>("sync_prism_projects",{owner,upload:null});
    let remote=await fetch();
    guard();
    const last=local.synced;
    if(last&&(last.channel!==remote.channel||remote.revision<last.revision))
      throw Error("项目同步账号已变更或云端版本回退，已停止同步");
    const data=mergeProjects(last?.data??empty(),local,remote.data);
    if(!same(data,remote.data)){
      const {revision,channel}=remote;
      const ack=await ctx.invoke<Omit<Remote,"data">>("sync_prism_projects",{owner,upload:{channel,revision,data}});
      guard();
      remote=await fetch();
      guard();
      if(ack.channel!==channel||ack.revision!==revision+1||remote.revision!==ack.revision||
         remote.channel!==channel||!same(data,remote.data))throw Error("同步后版本已变化，未覆盖本机，请重新核对");
    }
    // A single local write commits the applied data and its three-way base.
    // Keep purely local maintenance and dormant archived links off the wire.
    const linked=new Set(data.projects.filter(p=>!p.archived).flatMap(p=>p.orders));
    const dormant=local.dependencies.filter(([a,b])=>!linked.has(a)&&!linked.has(b));
    const next:Shelf={...data,dependencies:[...data.dependencies,...dormant],maintenance:local.maintenance,
      synced:{...remote,at:Date.now(),automatic}};
    localStorage.setItem(id,JSON.stringify(next));
    ctx.notice("已核对项目版本 "+remote.revision+" · "+data.projects.length+" 个项目");
    if(document.querySelector(".p2-portfolio")&&!document.querySelector(".p2-project[open]"))ctx.rerender();
  }catch(e){
    if(active())ctx.notice(e instanceof Error?e.message:typeof e==="string"?e:"同步未完成，本机已保留");
  }finally{
    busy.delete(id);
    const queued=rerun.get(id);
    rerun.delete(id);
    if(active()&&queued){
      try{if(read().synced?.automatic)queued()}catch{ctx.notice("项目存储不可用")}
    }
  }
}
