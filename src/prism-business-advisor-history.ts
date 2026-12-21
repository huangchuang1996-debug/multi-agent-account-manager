import { partyBranches, advisorHeader, parseAdvisor, type PeopleReport } from "./prism-business-advisor";
import { businessDay, dayMs, previousDay, stores } from "./prism-business-collector";

// Separate from the exposure-count ledger and its revision. Store only the fields
// accepted by the advisor protocol, scoped to the logged-in device and seat.
type Observation=PeopleReport & {supplementGapAt?:string};
export type AdvisorStatus={
  people?:Observation[]; priorPeople?:PeopleReport[]; savedPeople?:number; advisorWarning?:string;
  advisorPending?:number; advisorRejected?:number; advisorEmpty?:string;
  advisorFrozen?:string; advisorFrozenRows?:number;
};
const keyOf=(r:PeopleReport)=>r.store+"/"+r.platform+"/"+r.day;
const isSupplement=(r:PeopleReport)=>r.source.endsWith(" · 补采");
const versionOf=(r:PeopleReport,supplement=isSupplement(r))=>keyOf(r)+"/"+r.captured+(supplement?"/supplement":"");
const metrics=(r:PeopleReport)=>[r.people,r.newSaves,r.newReviews];
const countsEqual=(a:PeopleReport,b:PeopleReport)=>metrics(a).every((v,i)=>v===metrics(b)[i]);
const blank=(r:PeopleReport)=>metrics(r).every(v=>v===null);
// No cross-source arithmetic. A same-minute supplement can supply a whole
// observation only if every already known value is unchanged (including 0).
function compatible(original:PeopleReport,extra:PeopleReport){
  if(countsEqual(original,extra))return true;
  if(extra.source===original.source+" · 补采")return false;
  return blank(extra)||metrics(original).every((v,i)=>v===null||v===metrics(extra)[i]);
}
const encode=(r:PeopleReport)=>[r.store,r.platform,r.day,r.captured,...metrics(r)].join(",");
// 存储形态在七字段回执后追加请求日（可为空）；线上协议仍是七字段，
// 旧档七字段行原样可读，新档八字段行重启回读后 requestDay 不丢。
const encodeStored=(r:PeopleReport)=>encode(r)+","+(r.requestDay??"");
const REQUEST_DAY=/^20\d\d-\d\d-\d\d$/;
function decode(raw:string|null){
  const rows=new Map<string,PeopleReport>();
  if(raw===null)return rows;
  const pairs:unknown=JSON.parse(raw);
  if(!Array.isArray(pairs))throw Error();
  for(const pair of pairs){
    if(!Array.isArray(pair)||pair.length!==2||pair.some(p=>typeof p!=="string"))throw Error();
    const [text,source]=pair;
    if(!/^02 旁聊 [a-f0-9-]{8}(?: · 补采)?$/i.test(source)||text.includes("\n"))throw Error();
    const fields=text.split(",");
    let requestDay="";
    if(fields.length>7){
      if(fields.length!==8)throw Error();
      const popped=fields.pop();
      if(popped===undefined)throw Error();
      requestDay=popped;
      if(requestDay&&!REQUEST_DAY.test(requestDay))throw Error();
    }
    const body=fields.join(",");
    const [r]=parseAdvisor(advisorHeader+"\n"+body,source,Number.MAX_SAFE_INTEGER);
    if(encode(r)!==body||rows.has(versionOf(r)))throw Error();
    if(requestDay)r.requestDay=requestDay;
    rows.set(versionOf(r),r);
  }
  return rows;
}
export function advisorArchive(scope:string,uuid:string,incoming:PeopleReport[][],persist:boolean){
  const key="prism:advisor:v1:"+JSON.stringify([scope,uuid]);
  let raw:string|null=null;
  let saved=new Map<string,PeopleReport>();
  const status:AdvisorStatus={};
  try{
    raw=localStorage.getItem(key);
    saved=decode(raw);
  }catch{
    status.advisorWarning="人数日报历史读取异常，原记录保留。仅显示当前可核对的回执。";
  }
  const rows=new Map(saved);
  let reclassified=0;
  for(const batch of incoming){
    if(batch.some(r=>{
      const old=rows.get(versionOf(r));
      if(old&&!countsEqual(old,r))return true;
      const other=rows.get(versionOf(r,!isSupplement(r)));
      return other && !(isSupplement(r)?compatible(other,r):compatible(r,other));
    })){
      status.advisorRejected=(status.advisorRejected??0)+1;
      continue;
    }
    for(const r of batch){
      // Old clients stored the same receipt without its supplement marker.
      const old=rows.get(versionOf(r,false));
      if(old && r.source===old.source+" · 补采" && countsEqual(old,r)){
        rows.delete(versionOf(r,false));
        reclassified++;
      }else if(old && isSupplement(r) && countsEqual(old,r))continue;
      if(!rows.has(versionOf(r)))rows.set(versionOf(r),r);
    }
  }
  if(!rows.size)return status;
  // Keep the original evidence when a later report corrects or omits values.
  // Never combine fields from two capture times into one observation.
  const versions=[...rows.values()].sort((a,b)=>b.day.localeCompare(a.day)||b.captured.localeCompare(a.captured)||Number(isSupplement(b))-Number(isSupplement(a)));
  const latest=new Map<string,Observation>();
  const prior:PeopleReport[]=[];
  for(const r of versions){
    const newer=latest.get(keyOf(r));
    if(!newer)latest.set(keyOf(r),r);
    else if(isSupplement(newer)&&blank(newer)&&!isSupplement(r)){
      // Stop at the preceding ordinary snapshot, including an explicit blank.
      prior.push(newer);
      latest.set(keyOf(r),blank(r)?r:{...r,supplementGapAt:newer.captured});
    }else prior.push(r);
  }
  const split=new Set([...latest.values()].filter(r=>partyBranches.includes(r.store)).map(r=>r.day));
  status.people=[...latest.values()].filter(r=>{
    if(r.store!=="PARTYKING"||!split.has(r.day))return true;
    prior.push(r);
    return false;
  });
  if(prior.length)status.priorPeople=prior;
  const changed=rows.size-saved.size+reclassified;
  if(changed&&!status.advisorWarning){
    if(!persist)status.advisorWarning="新回执待本机保存";
    else try{
      if(localStorage.getItem(key)!==raw)throw Error();
      const data=JSON.stringify(versions.map(r=>[encodeStored(r),r.source]));
      localStorage.setItem(key,data);
      if(localStorage.getItem(key)!==data)throw Error();
      status.savedPeople=changed;
    }catch{status.advisorWarning="人数回执已收到，本机保存或回读失败。请核对存储空间。";}
  }
  return status;
}

export function advisorHistory(rows:Observation[],now=Date.now(),days=7,endDay=""){
  const splitDays=new Set(rows.filter(r=>partyBranches.includes(r.store)).map(r=>r.day));
  const index=new Map(rows.map(r=>[keyOf(r),r]));
  let day=endDay?new Date(Date.parse(endDay)+dayMs).toISOString().slice(0,10):businessDay(now);
  return Array.from({length:days},()=>{
    day=previousDay(day);
    const roster=splitDays.has(day)?[...stores.filter(s=>s!=="PARTYKING"),...partyBranches]:stores;
    const expected=roster.flatMap(store=>(store.startsWith("PARTYKING")?["抖音来客"]:["抖音来客","美团经营宝"]).map(platform=>({store,platform})));
    const entries=expected.map(({store,platform})=>{
      const row=index.get(store+"/"+platform+"/"+day);
      const missing=["曝光人数","新增收藏","新增评价"].filter((_,i)=>!row||metrics(row)[i]===null);
      const status=!row||missing.length===3?"缺报":row.supplementGapAt||missing.length||row.day===row.captured.slice(0,10)?"部分":"完整";
      const reason=!row?"未收到":row.supplementGapAt?row.supplementGapAt.slice(0,16).replace("T"," ")+" 补采缺项，沿用上次核对值":missing.length===3?"未提供指标":missing.length?"缺"+missing.join("、"):status==="部分"?"未日结":"";
      const captureMs=row?Date.parse(row.captured):NaN;
      return {store,platform,row,status,reason,
        requestDay:row?.requestDay??null,
        captureDay:Number.isFinite(captureMs)?businessDay(captureMs):null};
    });
    const total=(type:string)=>entries.filter(e=>e.status===type).length;
    const complete=total("完整"),partial=total("部分"),missing=total("缺报");
    return {day,entries,complete,partial,missing,total:entries.length,summary:day+" · 完整 "+complete+" · 部分 "+partial+" · 缺报 "+missing};
  });
}
