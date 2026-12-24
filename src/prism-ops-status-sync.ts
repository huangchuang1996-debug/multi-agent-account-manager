import type { ManagerSnapshot } from "./types";
import type { PrismUiCtx } from "./prism-ui";
import { teamGate } from "./prism-team";

// 跨端采集状态投影(五店机↔Mac): 只同步脱敏状态事实,绝不携带登录态、
// 设备浏览器资料、顾客信息或财务字段——上传体由白名单字段构造,结构上不可泄漏。
// 语义对齐 ops_report takeover: 单元键 store|platform|capability,代次 generation
// 为排序权威;回执按 receiptId 去重,投影只读不触发任何采集/对客/飞书写入。

export type StatusFact={
  key:string;          // "store|platform|capability" 复合身份
  generation:number;   // takeover 代次——高代次恒胜,旧代次迟到不覆盖
  state:string;        // active/submitted/sealed/failed/unknown 等上报态
  at:number;           // 状态观测时间(ms)
  batch?:string;       // 可选批次标签(元数据,不参与身份)
  executor?:string;    // 席位/执行端标识
  submissionUnknown?:boolean; // 缺省保持缺省,绝不补 false
  inFlight?:string;
};
export type ReceiptFact={receiptId:string; orderId?:string; key?:string; generation?:number; at:number};
export type StatusBoard={entries:StatusFact[]; receipts:ReceiptFact[]};
export type StatusRemote={revision:number; channel:string; data:StatusBoard};
export type StatusShelf=StatusBoard & {synced?:StatusRemote & {at:number; automatic:boolean}};
const empty=():StatusBoard=>({entries:[],receipts:[]});

const text=(v:unknown):v is string=>typeof v==="string"&&!!v;
const count=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const optionalText=(v:unknown):v is string=>typeof v==="string";

// 白名单重建: 只保留契约字段,其余(含任何敏感字段)结构上到不了线上。
function fact(v:unknown):StatusFact|null {
  if(!v||typeof v!=="object"||Array.isArray(v))return null;
  const r=v as Record<string,unknown>;
  if(!text(r.key)||!count(r.generation)||!text(r.state)||typeof r.at!=="number"||!Number.isFinite(r.at)||r.at<0)return null;
  const out:StatusFact={key:r.key,generation:r.generation,state:r.state,at:r.at};
  if(optionalText(r.batch))out.batch=r.batch;
  if(optionalText(r.executor))out.executor=r.executor;
  if(typeof r.submissionUnknown==="boolean")out.submissionUnknown=r.submissionUnknown;
  if(optionalText(r.inFlight))out.inFlight=r.inFlight;
  return out;
}
function receipt(v:unknown):ReceiptFact|null {
  if(!v||typeof v!=="object"||Array.isArray(v))return null;
  const r=v as Record<string,unknown>;
  if(!text(r.receiptId)||typeof r.at!=="number"||!Number.isFinite(r.at)||r.at<0)return null;
  const out:ReceiptFact={receiptId:r.receiptId,at:r.at};
  if(optionalText(r.orderId))out.orderId=r.orderId;
  if(optionalText(r.key))out.key=r.key;
  if(r.generation!==undefined&&count(r.generation))out.generation=r.generation;
  return out;
}
const slot=(e:StatusFact)=>e.key+"|"+e.generation+"|"+e.at;
const rid=(r:ReceiptFact)=>r.receiptId;
const differs=(a:unknown,b:unknown)=>a!==undefined&&b!==undefined&&a!==b;
const factConflict=(a:StatusFact,b:StatusFact)=>a.state!==b.state||
  differs(a.batch,b.batch)||differs(a.executor,b.executor)||
  differs(a.submissionUnknown,b.submissionUnknown)||differs(a.inFlight,b.inFlight);
const receiptConflict=(a:ReceiptFact,b:ReceiptFact)=>
  differs(a.orderId,b.orderId)||differs(a.key,b.key)||differs(a.generation,b.generation);

// 同一身份在不同端可能分别带回互补的脱敏可选字段;缺省是未知,不是删除或冲突。
// 显式矛盾才拒绝。at 对回执是观测时间,重读同一 receiptId 取最新观测。
function mergeFactPair(a:StatusFact,b:StatusFact):StatusFact {
  const out:StatusFact={key:a.key,generation:a.generation,state:a.state,at:a.at};
  const batch=a.batch??b.batch,executor=a.executor??b.executor;
  const submissionUnknown=a.submissionUnknown??b.submissionUnknown,inFlight=a.inFlight??b.inFlight;
  if(batch!==undefined)out.batch=batch;
  if(executor!==undefined)out.executor=executor;
  if(submissionUnknown!==undefined)out.submissionUnknown=submissionUnknown;
  if(inFlight!==undefined)out.inFlight=inFlight;
  return out;
}
function mergeReceiptPair(a:ReceiptFact,b:ReceiptFact):ReceiptFact {
  const out:ReceiptFact={receiptId:a.receiptId,at:Math.max(a.at,b.at)};
  const orderId=a.orderId??b.orderId,key=a.key??b.key,generation=a.generation??b.generation;
  if(orderId!==undefined)out.orderId=orderId;
  if(key!==undefined)out.key=key;
  if(generation!==undefined)out.generation=generation;
  return out;
}

// 归一: 丢弃不可排序的畸形事实;完全重复只留一条,互补缺字段合并,同槽异容
// 显式拒绝,避免同一批事实换一种到达顺序就换一边胜出。输出按单元、代次和
// 观测时间 canonical 排序,断线重放与乱序回读在任何端都得到同一份脱敏线上板。
export function normalizeStatus(board:StatusBoard):StatusBoard {
  const latest=new Map<string,StatusFact>();
  for(const raw of Array.isArray(board?.entries)?board.entries:[]){
    const e=fact(raw);if(!e)continue;
    const id=slot(e),cur=latest.get(id);
    if(cur&&factConflict(cur,e))throw Error("「"+e.key+"」代"+e.generation+" 同槽状态冲突，未同步");
    latest.set(id,cur?mergeFactPair(cur,e):e);
  }
  const seen=new Map<string,ReceiptFact>();
  for(const raw of Array.isArray(board?.receipts)?board.receipts:[]){
    const r=receipt(raw);if(!r)continue;
    const cur=seen.get(r.receiptId);
    if(cur&&receiptConflict(cur,r))throw Error("回执 "+r.receiptId+" 内容冲突，未同步");
    seen.set(r.receiptId,cur?mergeReceiptPair(cur,r):r);
  }
  const order=(a:StatusFact,b:StatusFact)=>a.key<b.key?-1:a.key>b.key?1:a.generation-b.generation||a.at-b.at;
  return {entries:[...latest.values()].sort(order),receipts:[...seen.values()].sort((a,b)=>a.receiptId<b.receiptId?-1:a.receiptId>b.receiptId?1:0)};
}
const content=(e:StatusFact)=>JSON.stringify([e.key,e.generation,e.state,e.at,e.batch??null,e.executor??null,e.submissionUnknown??null,e.inFlight??null]);
const rcontent=(r:ReceiptFact)=>JSON.stringify([r.receiptId,r.orderId??null,r.key??null,r.generation??null,r.at]);
const rbody=(r:ReceiptFact)=>JSON.stringify([r.receiptId,r.orderId??null,r.key??null,r.generation??null]);

// 三方合并: 事实按 (key|generation|at) 槽位并集;同槽异容=真冲突拒绝覆盖。
// 一侧未观测不等于删除——状态事实不产生墓碑,缺侧直接取在侧。
export function mergeOpsStatus(base:StatusBoard,here:StatusBoard,there:StatusBoard):StatusBoard {
  const norm=(b:StatusBoard)=>{const n=normalizeStatus(b);return{entries:new Map(n.entries.map(e=>[slot(e),e])),receipts:new Map(n.receipts.map(r=>[rid(r),r]))}};
  const old=norm(base),local=norm(here),remote=norm(there);
  const result=empty();
  for(const id of new Set([...local.entries.keys(),...remote.entries.keys(),...old.entries.keys()])){
    const a=local.entries.get(id),b=remote.entries.get(id),before=old.entries.get(id);
    if(a&&b){
      if(factConflict(a,b)){
        if(before&&content(a)===content(before))result.entries.push(b);
        else if(before&&content(b)===content(before))result.entries.push(a);
        else throw Error("「"+a.key+"」代"+a.generation+"两端状态不一致，已保留两端版本，请核对后再同步");
      }else result.entries.push(mergeFactPair(a,b));
    }else if(a||b)result.entries.push((a??b)!);
  }
  for(const id of new Set([...local.receipts.keys(),...remote.receipts.keys(),...old.receipts.keys()])){
    const a=local.receipts.get(id),b=remote.receipts.get(id),before=old.receipts.get(id);
    if(a&&b){
      if(receiptConflict(a,b)){
        if(before&&rbody(a)===rbody(before))result.receipts.push(b);
        else if(before&&rbody(b)===rbody(before))result.receipts.push(a);
        else throw Error("回执 "+id+" 两端内容不一致，已保留两端版本，请核对后再同步");
      }else result.receipts.push(mergeReceiptPair(a,b));
    }else if(a||b)result.receipts.push((a??b)!);
  }
  return normalizeStatus(result);
}
const same=(a:StatusBoard,b:StatusBoard)=>{
  const x=normalizeStatus(a),y=normalizeStatus(b);
  const key=(e:StatusFact)=>slot(e)+content(e),rkey=(r:ReceiptFact)=>rid(r)+rcontent(r);
  return x.entries.length===y.entries.length&&x.receipts.length===y.receipts.length&&
    x.entries.every(e=>y.entries.some(o=>key(o)===key(e)))&&
    x.receipts.every(r=>y.receipts.some(o=>rkey(o)===rkey(r)));
};
export function opsStatusPending(s:StatusShelf){
  try{return !s.synced||!same(s,s.synced.data)}catch{return true}
}


// ops_report 的 takeovers 是后端持久化执行权的只读投影。只有带 updatedAtMs
// 的行能转成事实：该时间是状态本身最近一次真实更新，不用查看时间伪造新事实。
export type OpsTakeoverProjectionRow={
  storeId:string;
  platform?:string;
  capability:string;
  executor?:string;
  generation:number;
  status:string;
  submissionUnknown?:boolean;
  inFlightTask?:string;
  updatedAtMs?:number;
};
export function opsFactsFromTakeoverProjection(rows:unknown):StatusFact[] {
  if(!Array.isArray(rows))return[];
  const out:StatusFact[]=[];
  for(const raw of rows){
    if(!raw||typeof raw!=="object"||Array.isArray(raw))continue;
    const r=raw as Record<string,unknown>;
    const at=r.updatedAtMs;
    if(!text(r.storeId)||!text(r.platform)||!text(r.capability)||!count(r.generation)||!text(r.status)||
       typeof at!=="number"||!Number.isFinite(at)||at<=0)continue;
    const e:StatusFact={key:r.storeId+"|"+r.platform+"|"+r.capability,
      generation:r.generation,state:r.status,at};
    if(optionalText(r.executor)&&r.executor.trim())e.executor=r.executor;
    if(typeof r.submissionUnknown==="boolean")e.submissionUnknown=r.submissionUnknown;
    if(optionalText(r.inFlightTask)&&r.inFlightTask.trim())e.inFlight=r.inFlightTask;
    out.push(e);
  }
  return normalizeStatus({entries:out,receipts:[]}).entries;
}

export function opsStatusStorageKey(s:ManagerSnapshot){
  const gate=teamGate(s);
  const username=s.teamSession?.username;
  const actor=gate.teamMode?(typeof username==="string"&&username.trim()?username:null):null;
  if(gate.teamMode&&!actor)return "";
  return JSON.stringify(["prism.ops-status.v1",s.localDeviceId||"local",actor]);
}
export function readOpsStatusShelf(s:ManagerSnapshot):StatusShelf {
  if(!teamGate(s).canAdmin)return {entries:[],receipts:[]};
  const id=opsStatusStorageKey(s);
  if(!id)return {entries:[],receipts:[]};
  const raw=localStorage.getItem(id);
  if(raw===null)return {entries:[],receipts:[]};
  let v:unknown;
  try{v=JSON.parse(raw)}catch{throw Error("本机采集状态记录异常，请检查存储或恢复副本")}
  if(!v||typeof v!=="object"||Array.isArray(v))throw Error("本机采集状态记录异常，请检查存储或恢复副本");
  const r=v as Record<string,unknown>;
  return {
    entries:Array.isArray(r.entries)?r.entries as StatusFact[]:[],
    receipts:Array.isArray(r.receipts)?r.receipts as ReceiptFact[]:[],
    synced:r.synced as StatusShelf["synced"],
  };
}

// 摄入只读投影是事实追加，不把“本次没查到”解释成删除。重复查看凭同槽事实去重；
// loginGroup、租约、探测 streak、资源持有等后端控制字段不入脱敏事实板。
export function recordOpsStatusProjection(s:ManagerSnapshot,rows:unknown){
  const facts=opsFactsFromTakeoverProjection(rows);
  if(!facts.length)return {facts:0,changed:false};
  const id=opsStatusStorageKey(s);
  if(!id||!teamGate(s).canAdmin)return {facts:facts.length,changed:false};
  const before=localStorage.getItem(id);
  const stored=readOpsStatusShelf(s);
  const local:StatusBoard={entries:stored.entries??[],receipts:stored.receipts??[]};
  const merged=mergeOpsStatus(empty(),local,{entries:facts,receipts:[]});
  if(same(local,merged))return {facts:facts.length,changed:false};
  const next:StatusShelf={...stored,entries:merged.entries,receipts:merged.receipts};
  const raw=JSON.stringify(next);
  if(localStorage.getItem(id)!==before)throw Error("本机采集状态已变化，请重新核对后再同步");
  localStorage.setItem(id,raw);
  if(localStorage.getItem(id)!==raw)throw Error("本机采集状态保存回读不一致，未覆盖");
  return {facts:facts.length,changed:true};
}

export function opsStatusSyncConfigured(s:ManagerSnapshot){
  const w=s.settings?.webdav;
  return !!w&&w.provider==="self_hosted"&&!!w.url?.trim()&&!!w.authToken?.trim()&&!!w.syncPassphrase?.trim();
}
export function syncStoredOpsStatus(ctx:PrismUiCtx,s:ManagerSnapshot,automatic:boolean,
  retryDelayMs=4000,retriesLeft=2){
  return syncOpsStatus(ctx,s,opsStatusStorageKey,()=>readOpsStatusShelf(s),automatic,
    OPS_STATUS_SYNC_COMMAND,retryDelayMs,retriesLeft);
}

// 投影: 每单元取最高代次、同代次取最新观测;缺版本/缺字段如实呈现,不补零。
export function projectOpsStatus(board:StatusBoard){
  const latest=new Map<string,StatusFact>();
  for(const e of normalizeStatus(board).entries){
    const cur=latest.get(e.key);
    if(!cur||e.generation>cur.generation||(e.generation===cur.generation&&e.at>cur.at))latest.set(e.key,e);
  }
  return [...latest.values()].sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:a.generation-b.generation||a.at-b.at);
}
export function opsSyncState(s:StatusShelf){
  const v=s.synced;
  if(!v||!Number.isSafeInteger(v.revision)||v.revision<0||!text(v.channel)||typeof v.at!=="number")
    return {state:"unknown" as const,label:"未连接，状态未知"};
  return {state:"synced" as const,label:"已同步 v"+v.revision+(s.synced?.automatic?"":" · 手动核对")};
}
export function opsStatusView(s:StatusShelf){
  const board=normalizeStatus(s);
  const receipts=new Set(board.receipts.map(r=>r.receiptId));
  return {sync:opsSyncState(s),units:projectOpsStatus(board),receipts:board.receipts.length,
    hasReceipt:(id:string)=>receipts.has(id)};
}

const busy=new Set<string>();
const rerun=new Map<string,()=>void>();
export const OPS_STATUS_SYNC_COMMAND="sync_prism_ops_status";
// 传输契约与 sync_prism_projects 同构:{owner,upload}→{revision,channel[,data]}。
// 该命令由 src-tauri 注册；服务端只保存脱敏事实板的加密 CAS 文档。
export async function syncOpsStatus(ctx:PrismUiCtx,s:ManagerSnapshot,key:(s:ManagerSnapshot)=>string,
  read:()=>StatusShelf,automatic:boolean,invokeCmd=OPS_STATUS_SYNC_COMMAND,
  retryDelayMs=4000,retriesLeft=2,persist?:(key:string,raw:string)=>boolean) {
  const id=key(s);
  if(busy.has(id)){
    if(automatic)rerun.set(id,()=>void syncOpsStatus(ctx,s,key,read,automatic,invokeCmd,retryDelayMs,retriesLeft,persist));
    else ctx.notice("正在同步，请稍候");
    return;
  }
  const active=()=>{
    const now=ctx.getState();
    return !!now&&teamGate(now).canAdmin&&key(now)===id;
  };
  if(!active())return;
  busy.add(id);
  const save=persist??((k:string,raw:string)=>{
    localStorage.setItem(k,raw);
    return localStorage.getItem(k)===raw;
  });
  try{
    const before=localStorage.getItem(id);
    const stored=read();
    const local:StatusShelf={entries:stored.entries??[],receipts:stored.receipts??[],synced:stored.synced};
    const guard=()=>{
      if(!active()||before!==localStorage.getItem(id))throw Error("本机状态或身份已变化，未覆盖本机，请重新同步");
    };
    const owner=s.settings?.teamModeEnabled?"team:"+s.teamSession?.username:"single";
    const fetch=async()=>{
      const r=await ctx.invoke<StatusRemote>(invokeCmd,{owner,upload:null});
      return {...r,data:normalizeStatus(r.data)};
    };
    let remote=await fetch();
    guard();
    const last=local.synced;
    if(last&&(last.channel!==remote.channel||remote.revision<last.revision))
      throw Error("状态同步账号已变更或云端版本回退，已停止同步");
    const data=mergeOpsStatus(last?.data??empty(),local,remote.data);
    if(!same(data,remote.data)){
      const {revision,channel}=remote;
      const ack=await ctx.invoke<Omit<StatusRemote,"data">>(invokeCmd,{owner,upload:{channel,revision,data}});
      guard();
      remote=await fetch();
      guard();
      if(ack.channel!==channel||ack.revision!==revision+1||remote.revision!==ack.revision||
         remote.channel!==channel||!same(data,remote.data))throw Error("同步后版本已变化，未覆盖本机，请重新核对");
    }
    // 单次写入同时提交应用数据与三方基线;回执只作状态引用,不携带任何触发语义;
    // 其余本机字段(如维护标记)原样保留,不上行。
    const next:StatusShelf={...stored,entries:data.entries,receipts:data.receipts,
      synced:{...remote,at:Date.now(),automatic}};
    const raw=JSON.stringify(next);
    guard();
    const copied=save(id,raw);
    if(!copied)throw Error("本机状态保存回读不一致，未覆盖");
    ctx.notice("已核对采集状态 v"+remote.revision+" · "+data.entries.length+" 项状态"+(data.receipts.length?" · "+data.receipts.length+" 张回执":""));
    if(document.querySelector(".p2-portfolio")&&!document.querySelector(".p2-project[open]"))ctx.rerender();
  }catch(e){
    if(active()){
      ctx.notice(e instanceof Error?e.message:typeof e==="string"?e:"同步未完成，本机已保留");
      if(automatic&&retriesLeft>0){
        const timer=setTimeout(()=>{
          if(!active()||busy.has(id))return;
          try{if(!opsStatusPending(read()))return}catch{return}
          void syncOpsStatus(ctx,s,key,read,automatic,invokeCmd,retryDelayMs,retriesLeft-1,persist);
        },retryDelayMs*(3-retriesLeft));
        (timer as unknown as {unref?:()=>void}).unref?.();
      }
    }
  }finally{
    busy.delete(id);
    const queued=rerun.get(id);
    rerun.delete(id);
    if(active()&&queued){
      // 等待期间产生的本地变更不能因为前一轮手动/自动结果而丢失；补跑会重新读取最新输入。
      try{queued()}catch{ctx.notice("状态存储不可用")}
    }
  }
}
