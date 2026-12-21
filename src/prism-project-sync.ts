import { saveWithRecovery } from "./prism-recovery-panel";
import type { ManagerSnapshot } from "./types";
import type { PrismUiCtx } from "./prism-ui";
import { teamGate } from "./prism-team";

export type Project={id:string; title:string; goal:string; groups:string[]; orders:string[]; updated:number; archived:boolean};
export type Board={projects:Project[]; dependencies:[string,string][]};
type Entry={project:Project; dependencies:[string,string][]};
type Remote={revision:number; channel:string; data:Board};
export type Shelf=Board & {maintenance:string[]; synced?:Remote & {at:number; automatic:boolean}};
const empty=():Board=>({projects:[],dependencies:[]});

// Older or partially migrated shelves can carry duplicate memberships, repeated
// edges and absent optional fields. The storage schema tolerates them, but the
// server contract rejects them — normalize first so a stuck record heals
// instead of failing every sync with a misleading conflict.
function normalize(board:Board):Board {
  const ids=(v:unknown)=>Array.isArray(v)?[...new Set(v.filter((x):x is string=>typeof x==="string"&&!!x))]:[];
  const projects=(Array.isArray(board?.projects)?board.projects:[])
    .filter((p):p is Project=>!!p&&typeof p.id==="string"&&!!p.id)
    .map(p=>({id:p.id,title:String(p.title??""),goal:String(p.goal??""),
      groups:ids(p.groups),orders:ids(p.orders),
      updated:typeof p.updated==="number"?p.updated:0,archived:p.archived===true}));
  const seen=new Set<string>(), dependencies:[string,string][]=[];
  for(const d of Array.isArray(board?.dependencies)?board.dependencies:[]){
    if(!Array.isArray(d)||d.length!==2||typeof d[0]!=="string"||typeof d[1]!=="string"||d[0]===d[1])continue;
    if(seen.has(d[0]+"\n"+d[1]))continue;
    seen.add(d[0]+"\n"+d[1]);
    dependencies.push([d[0],d[1]]);
  }
  return {projects,dependencies};
}

// A change to dependency edges is a change to that project. Independent
// projects can merge; a conflicting edit never wins by device wall clock.
function split(board:Board) {
  board=normalize(board);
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
export async function syncProjects(ctx:PrismUiCtx,s:ManagerSnapshot,key:(s:ManagerSnapshot)=>string, read:()=>Shelf,automatic:boolean,retryDelayMs=4000,retriesLeft=2) {
  const id=key(s);
  if(busy.has(id)){
    if(automatic)rerun.set(id,()=>void syncProjects(ctx,s,key,read,automatic,retryDelayMs,retriesLeft));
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
    const stored=read();
    const local:Shelf={...stored,...normalize(stored)};
    const guard=()=>{
      if(!active()||before!==localStorage.getItem(id))throw Error("本机项目或身份已变化，未覆盖本机，请重新同步");
    };
    const owner=s.settings?.teamModeEnabled?"team:"+s.teamSession?.username:"single";
    const fetch=async()=>{
      const r=await ctx.invoke<Remote>("sync_prism_projects",{owner,upload:null});
      return {...r,data:normalize(r.data)};
    };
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
    const copied=saveWithRecovery(id,JSON.stringify(next));
    ctx.notice("已核对项目版本 "+remote.revision+" · "+data.projects.length+" 个项目"+(copied?"":" · 恢复副本未更新，请在连接中心核对"));
    if(document.querySelector(".p2-portfolio")&&!document.querySelector(".p2-project[open]"))ctx.rerender();
  }catch(e){
    if(active()){
      ctx.notice(e instanceof Error?e.message:typeof e==="string"?e:"同步未完成，本机已保留");
      // A dropped connection retries in the background instead of waiting for
      // the next edit. The budget travels with each call chain, so a persistent
      // conflict still needs a person while a fresh trigger gets its own retry;
      // the retry skips quietly once the shelf is already back in sync.
      if(automatic&&retriesLeft>0){
        const timer=setTimeout(()=>{
          if(!active()||busy.has(id))return;
          try{if(!syncPending(read()))return}catch{return}
          void syncProjects(ctx,s,key,read,automatic,retryDelayMs,retriesLeft-1);
        },retryDelayMs*(3-retriesLeft));
        (timer as unknown as {unref?:()=>void}).unref?.();
      }
    }
  }finally{
    busy.delete(id);
    const queued=rerun.get(id);
    rerun.delete(id);
    if(active()&&queued){
      try{if(read().synced?.automatic)queued()}catch{ctx.notice("项目存储不可用")}
    }
  }
}
