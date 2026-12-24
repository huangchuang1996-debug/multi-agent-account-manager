// Pure codec. The caller recomputes the current authorised storage key at
// preview AND restore, and writes only after explicit confirmation.
import { isSensitive, label } from "./prism-business-collector";
import { competitorReviewRecord, competitorSampleRecord } from "./prism-competitor-recovery";

type Check=(v:unknown)=>boolean;
const text:Check=v=>typeof v==="string";
const id=(v:unknown):v is string=>typeof v==="string" && !!v.trim();
const integer=(v:unknown):v is number=>typeof v==="number" && Number.isSafeInteger(v) && v>=0;
const flag:Check=v=>typeof v==="boolean";
const count:Check=v=>v===null || integer(v);
const one=(...values:string[]):Check=>v=>id(v)&&values.includes(v);
const optional=(test:Check):Check=>v=>v===undefined || test(v);
const list=(test:Check):Check=>v=>Array.isArray(v)&&v.every(test);
const ids=list(id);
const record=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==="object" && !Array.isArray(v);
const fields=(spec:Record<string,Check>):Check=>v=>record(v) &&
  Object.keys(v).every(k=>Object.hasOwn(spec,k)) && Object.entries(spec).every(([k,test])=>test(v[k]));
const messageId=optional(v=>id(v) && /^[\w.-]{1,128}$/.test(v));
const numbers=(n:number):Check=>v=>Array.isArray(v) && v.length===n && v.every(count);

const alias:Check=v=>{
  try{return id(v) && label(v)===v;}catch{return false;}
};
const channel={store:id,platform:id,alias};
const liveAdsMoneyRecord=fields({
  store:id,platform:one("抖音来客","美团经营宝"),account:optional(v=>v===""||alias(v)),
  id,day:id,captured:id,proof:id,
  spend:count,balance:count,gmv:count,redeemAmount:count,verified:flag,
});
const ops={store:id,platform:id,day:id,captured:id,proof:id,id,message:messageId};
const operations:Record<string,Check>={
  评价:fields({...ops,kind:text,stars:v=>integer(v)&&v>=1&&v<=5,issue:id,reply:id,template:id,templateId:text}),
  // The merchant ledger allows only a redacted business alias in this field.
  投放:fields({...ops,kind:text,account:alias,verified:flag,lastActive:text,state:id,numbers:numbers(5)}),
  商品:fields({...ops,kind:text,state:id,expires:text,checked:flag,booking:id,unit:id,numbers:numbers(6)}),
  直播:fields({...ops,kind:text,state:id,numbers:numbers(6)}),
  缺口:fields({...ops,kind:text,cause:id}),
};
const cloudEnvironment=fields({
  alias:id,persistentId:id,brand:id,verifiedAt:integer,
  accountAlias:optional(id),currentMerchant:optional(id),reviewStatus:optional(text),
  platformStates:optional(v=>record(v)&&Object.values(v).every(state=>["authenticated","logged_out","unknown","scan_required","permission_denied"].includes(String(state)))),
});
const ledger=fields({
  revision:integer,
  metrics:list(fields({...channel,day:id,post:id,source:id,captured:id,definition:id,coverage:id,
    views:count,saves:count,comments:count,
    daily:optional(fields({kind:one("chat","manual"),scope:one("门店","作品"),message:messageId}))})),
  assets:list(fields({id,group:text,name:id,kind:id,version:integer,body:text,at:integer,
    file:optional(fields({name:id,bytes:integer,hash:id}))})),
  plans:list(fields({...channel,id,group:text,goal:id,owner:id,asset:text,order:optional(text),publish:integer,review:integer,
    receipt:optional(fields({post:id,actual:integer,checked:integer,evidence:id,excerpt:id})),
    findings:list(fields({at:integer,conclusion:text,action:text,evidence:text,next:integer}))})),
  extraStores:optional(ids),
  extraChannels:optional(list(fields({store:id,platforms:ids}))),
  social:optional(list(fields({store:optional(id),platform:id,id,format:id,topic:id,title:id,published:id,captured:id,likes:count,
    saves:count,comments:count,origin:id,proof:id,opening:optional(text),
    demand:optional(fields({category:id,summary:id,proof:id}))}))),
  liveAdsMoney:optional(list(liveAdsMoneyRecord)),
  competitorSamples:optional(list(competitorSampleRecord)),
  competitorReviews:optional(list(competitorReviewRecord)),
  rankSamples:optional(list(fields({
    city:id,district:id,platform:id,category:id,board:id,nativeId:text,shop:id,brand:id,cardKind:id,scene:id,benchKind:id,
    day:id,captured:id,reviewed:flag,detailChecked:flag,definition:id,
    rank:count,heat:count,stars:v=>v===null||(typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=5),
    reviews:count,saves:count,checkins:count,packageName:text,price:count,ad:id,proof:id,coverageProof:optional(id),
  }))),
  records:optional(list(v=>record(v)&&id(v.kind)&&Object.hasOwn(operations,v.kind)&&operations[v.kind](v))),
  cloudEnvironments:optional(list(cloudEnvironment)),
  cloudVerified:optional(list(fields({store:id,platform:id,day:id,captured:id,source:id,
    people:count,newSaves:count,newReviews:count,identity:one("verified"),
    environment:id,persistentId:id,merchant:id,evidenceRef:id,requestId:id}))),
  cloudLeases:optional(list(fields({taskId:id,seat:id,environmentAlias:id,persistentId:id,targetStore:id,
    platform:id,businessDay:id,acquiredAt:integer,expiresAt:integer,active:flag,
    releaseReason:optional(text),invalidatedBy:optional(text),releasedAt:optional(integer)}))),
  formalReports:optional(list(fields({day:id,
    report:v=>record(v)&&v.schema==="business-formal-status-v1"&&id(v.day)&&integer(v.generatedAt)&&integer(v.expected)&&
      Array.isArray(v.rows)&&record(v.summary)&&Array.isArray(v.gaps)&&record(v.stats)}))),
  formalInbox:optional(list(v=>record(v))),
  formalBatches:optional(list(fields({key:id,revision:integer,at:integer,day:text,
    source:optional(text),fingerprint:optional(text),message:messageId,records:list(v=>record(v)),missing:optional(list(v=>record(v)))}))),
});
const board={
  projects:list(fields({id,title:id,goal:text,groups:ids,orders:ids,updated:optional(integer),archived:optional(flag)})),
  dependencies:list(v=>Array.isArray(v) && v.length===2 && v[0]!==v[1] && ids(v)),
};
const shelf=fields({...board,maintenance:ids,
  synced:optional(fields({channel:id,revision:integer,at:integer,automatic:flag,data:fields(board)}))});
const task=fields({members:ids,labels:ids,deliverable:id,decision:optional(id),submitting:optional(flag)});
const agenda=list(fields({recovered:optional(v=>v===true),id,topic:id,evidence:text,proposal:text,project:text,created:integer,decision:optional(id),
  turns:list(fields({id,speaker:id,text,receipt:optional(text),claim:optional(text),failed:optional(flag)})),
  tasks:optional(list(v=>task(v)&&record(v)&&Array.isArray(v.members)&&v.members.length>0&&
    Array.isArray(v.labels)&&v.members.length===v.labels.length))}));

const business="prism:business:v1:", office="prism-office-v1:";
function schema(key:string) {
  if(key.startsWith(business)){
    const k=JSON.parse(key.slice(business.length));
    if(Array.isArray(k) && text(k[0]) && (k.length===2 && k[1]==="single" ||
      k.length===5 && id(k[1]) && one("admin","member","readonly")(k[2]) && ids(k[3]) && ids(k[4])))return ledger;
  }else if(key.startsWith(office)){
    const k=JSON.parse(key.slice(office.length));
    if(Array.isArray(k)&&k.length===2&&(k[0]===null||text(k[0]))&&id(k[1])&&k[1]!=="team:unauth"&&k[1]!=="team:")return agenda;
  }else if(key.startsWith("[")){
    const k=JSON.parse(key);
    if(Array.isArray(k)&&k.length===3&&k[0]==="prism.projects.v2"&&id(k[1])&&(id(k[2])||k[2]===null))return shelf;
  }
  throw Error("本机记录范围无效");
}

// Detect accidental corruption or a backup copied between scopes. This is
// not authentication. The existing access checks remain mandatory.
function checksum(s:string) {
  let hash=2166136261;
  for(let i=0;i<s.length;i++)hash=Math.imul(hash^s.charCodeAt(i),16777619);
  return (hash>>>0).toString(16).padStart(8,"0");
}
export function recoveryKey(key:string):string {
  schema(key);
  return "prism:recovery:v1:"+key;
}
export function validRecord(key:string,raw:string):boolean {
  try{return schema(key)(JSON.parse(raw));}catch{return false;}
}
export function checkpoint(key:string,raw:string):string {
  const test=schema(key), data=JSON.parse(raw);
  if(!test(data))throw Error("本机记录格式不符，未替换恢复副本");
  // Keep in-flight claim markers. Dropping them could allow a duplicate
  // submission before the existing approval has been reconciled.
  if(test===agenda)for(const item of data){item.turns=[];item.recovered=true;}
  if(test===shelf && data.synced)data.synced.automatic=false;
  const payload=JSON.stringify(data,(_field,v)=>{
    if(typeof v==="string" && isSensitive(v))throw Error("记录含敏感内容，未替换恢复副本");
    return v;
  });
  return JSON.stringify({version:1,checksum:checksum(key+"\n"+payload),data});
}
export function recover(key:string,backup:string|null):string|null {
  if(!backup)return null;
  try {
    const envelope=JSON.parse(backup);
    if(envelope?.version!==1 || !id(envelope.checksum))return null;
    const raw=JSON.stringify(envelope.data);
    // Rebuild to enforce the same allowlist and projection on recovery.
    return checkpoint(key,raw)===backup?raw:null;
  }catch{return null;}
}
