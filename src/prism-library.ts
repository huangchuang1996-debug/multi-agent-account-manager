import type {ManagerSnapshot} from "./types";
import {validityOf} from "./prism-validity";
import {teamGate} from "./prism-team";

type Kind="offline"|"codex";
type Entry={id:string;kind:Kind;title:string;body:string;origin:string;at:number;evidence:string;links:string[];validUntil?:string};
type Pack={schema:string;date:string;layers?:Record<string,string>;cards:Record<string,unknown>[];relations?:{from:string;to:string;reason:string}[]};
type Inputs=Partial<Record<Kind,Pack|null>>;
const validId=(v:unknown):v is string=>typeof v==="string"&&/^[a-z0-9_-]{1,48}$/i.test(v);
const clean=(v:unknown,n=600)=>typeof v==="string"?v.replace(/[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/g,"").trim().slice(0,n):"";
const secret=/(?:sk-[\w-]{12,}|PRIVATE KEY|Bearer\s+\S+|(?:^|\D)1[3-9]\d{9}(?!\d)|(?:密钥|密码|token|cookie)\s*[:=：]\s*\S+)/i;
export function parseLibrary(input:Inputs):Entry[]{
  const result: Entry[]=[];
  const seen=new Set<string>();
  for(const kind of ["offline","codex"] as const){
    const p=input?.[kind];
    if(!p||p.schema!==(kind==="offline"?"zheguang-offline/v1":"prism-codex/v1")||!Array.isArray(p.cards)||p.cards.length>1500)continue;
    const date=Date.parse(clean(p.date,10)+"T00:00:00+08:00")||0;
    const refs=new Map<string,string[]>();
    if(Array.isArray(p.relations))for(const r of p.relations.slice(0,5000)){
      if(!validId(r?.from)||!validId(r?.to))continue;
      for(const [a,b] of [[r.from,r.to],[r.to,r.from]])refs.set(a,[...(refs.get(a)??[]).slice(0,7),kind+":"+b]);
    }
    for(const c of p.cards){
      if(!c||!validId(c.id))continue;
      // The two local packs are shared references. A project/private card
      // cannot be promoted to general knowledge by dropping its metadata.
      if(c.projectId || c.groupId || c.private || c.scope==="project" || c.scope==="private")continue;
      const id=kind+":"+c.id;
      const title=clean(c.title,140), value=clean(c.evidence,1800);
      if(!value||!title||seen.has(id)) continue;
      const link=clean(c.source,160).replace(/\/Users\/[^｜\s]+/g,"本机来源").replace(/https?:\/\/[^\s｜]+/g,"原包链接");
      const layer=kind==="offline"?clean(p.layers?.[clean(c.layer)],40):"八席工作流";
      const origin=[kind==="offline"?"折光大脑":"Codex",layer,clean(c.kind,20),c.id].filter(Boolean).join(" · ");
      const body=[value,clean(c.use) && "适用方式　"+clean(c.use),clean(c.limit)&&"适用限制　"+clean(c.limit),link&&"出处　"+link].filter(Boolean).join("\n");
      const evidence=clean(c.status,80);
      if(secret.test([title,body,origin,evidence].join("\n")))continue;
      const validUntil=c.validUntil===undefined?undefined:clean(c.validUntil,32);
      result.push({id,kind,title,body,origin,at:date,evidence,validUntil,links:refs.get(c.id)??[]});
      seen.add(id);
    }
  }
  return result;
}

let loaded:Entry[]=[];
let owner="", token=0, loading=false, error=false, nextRefresh=0;
function scope(s:ManagerSnapshot){
  return teamGate(s).canAdmin ? JSON.stringify([s.localDeviceId,s.settings?.teamModeEnabled?s.teamSession?.username:null]):"";
}
export function libraryRows(s:ManagerSnapshot){return owner&&owner===scope(s)
    ? loaded.map(row=>({...row,...validityOf([row.evidence],row.validUntil)})) : [];}
export function libraryState(s:ManagerSnapshot){
  const rows=libraryRows(s);
  const count=(k:Kind)=>rows.filter(r=>r.kind===k).length;
  return loading?"读取中…":error?"读取失败，点击重试":"折光大脑 "+(count("offline")||"未接入")+" · Codex "+(count("codex")||"未接入");
}
export async function loadLibrary(s:ManagerSnapshot,read:()=>Promise<Inputs>,refresh=false){
  const user=scope(s);
  if(owner===user && (!user || loading || (!refresh && Date.now()<nextRefresh)))return false;
  const seq=++token;
  if(owner!==user)loaded=[];
  owner=user; error=false;loading=!!user;
  if(!user)return false;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const data=await Promise.race([read(),new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(new Error("读取超时")),8000);
    })]);
    if(seq===token)loaded=parseLibrary(data);
  }catch{if(seq===token){error=true;loaded=[];}}
  finally{clearTimeout(timer);if(seq===token){loading=false;nextRefresh=Date.now()+(error?60_000:300_000);}}
  return seq===token;
}
