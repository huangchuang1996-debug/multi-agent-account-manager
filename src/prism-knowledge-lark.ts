// H48-D 飞书多维表格适配器：复用隔离区既有 hive话题 与 席位岗位记忆 两张表，
// 不新增第二套持久业务库。内容JSON 是唯一机器读数信封；表格字段只做检索、
// 人工识别与状态提示。写后读回有秒级最终一致性窗口，超窗交由上层判隔离。

import type {KnowledgeStore,StoredRecord} from "./prism-knowledge";

export type ExecFn=(bin:string,args:string[])=>Promise<{stdout:string}>;
export interface LarkKnowledgeStoreOpts{
  exec:ExecFn;profile:string;baseToken:string;hiveTableId:string;seatMemoryTableId:string;
  // lark-cli --as 身份必须由主线按现有授权显式指定（如 user/bot）；缺省不再固定 user。
  cliAs:string;
  bin?:string;readbackRetry?:{times:number;delayMs:number};uncertaintyRetry?:{times:number;delayMs:number};listPageLimit?:number;
  // 已核实的“席位”单选选项可由主线注入；缺省时写入前只读 field-get 核实，缺 Dot 不借位。
  // schema 仅做毫秒级短缓存，避免同一次写入链路重复读表结构；表结构变化很快会被重新核实。
  seatMemorySeats?:readonly string[];seatMemorySchemaCacheMs?:number;
}
type Matrix={rows:unknown[][];fields:string[];recordIds:string[];hasMore:boolean};
type ExactHit={record:StoredRecord;recordId:string};
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const H48_PREFIX="H48";
const memorySelectType=(kind:string)=>{
  if(/failure|error|lesson|correction/.test(kind))return "错误教训";
  if(/rule|constraint|handoff/.test(kind))return "交接约束";
  if(/preference|decision/.test(kind))return "决策偏好";
  return "岗位技能";
};
const hiveType=(kind:string,data:any)=>{
  if(kind==="business")return "实验室-日报";
  if(kind==="knowledge")return "复盘";
  if(kind==="event"){
    const eventKind=String(data?.kind??"");
    if(["delivery","result","failure","observation","next-action"].includes(eventKind))return "桥接-delivery";
    if(["review","retrospective"].includes(eventKind))return "桥接-review";
    if(["dispatch","claim"].includes(eventKind))return "桥接-dispatch";
    return "桥接-decision";
  }
  return "后台-decision";
};
const hiveStatus=(data:any)=>{
  if(data?.status&&data.status!=="active")return "已关闭";
  if(data?.review?.state==="pending")return "进行中";
  return "已同步";
};
const seatOf=(data:any)=>String(data?.actorSeat??data?.actor?.seat??data?.seat??data?.permission?.ownerSeat??"H48");
const decisionOf=(data:any)=>String(data?.task?.decisionId??data?.decisionId??"");
const participantsOf=(data:any)=>{
  const seats=data?.permission?.seats;
  if(Array.isArray(seats)&&seats.length)return seats.join(",");
  return data?.seat?String(data.seat):"";
};
function matrixOf(data:unknown):Matrix{
  const d=data as {data?:unknown[][];fields?:string[];record_id_list?:string[];has_more?:boolean};
  return {rows:(d?.data??[]) as unknown[][],fields:d?.fields??[],recordIds:d?.record_id_list??[],hasMore:!!d?.has_more};
}
function canon(v:any):string{
  if(Array.isArray(v))return `[${v.map(canon).join(",")}]`;
  if(v&&typeof v==="object"){
    const entries=Object.entries(v as Record<string,unknown>).filter(([,x])=>x!==undefined).sort(([a],[b])=>a.localeCompare(b));
    return `{${entries.map(([k,x])=>`${JSON.stringify(k)}:${canon(x)}`).join(",")}}`;
  }
  return JSON.stringify(v??null)??"null";
}
function rowObject(m:Matrix,row:unknown[]){
  const o:Record<string,unknown>={};
  m.fields.forEach((f,i)=>{o[f]=row[i];});
  return o;
}
function parseEnvelope(text:unknown){
  if(typeof text!=="string"||!text.trim())return null;
  try{
    const x=JSON.parse(text) as {schema?:string;kind?:string;idemKey?:string;revision?:number;data?:unknown;writtenAt?:string};
    if(x.schema!=="h48-knowledge-v1"||!x.kind||!x.idemKey||typeof x.revision!=="number")return null;
    return x;
  }catch{return null;}
}
export function larkKnowledgeStore(opts:LarkKnowledgeStoreOpts):KnowledgeStore{
  const cliAs=String(opts.cliAs??"").trim();
  if(!cliAs||/\s/.test(cliAs))throw new Error("larkKnowledgeStore 需要显式 cliAs（lark-cli --as 身份），禁止固定 user 或回落其他账号");
  const bin=opts.bin??"lark-cli";
  const retry=opts.readbackRetry??{times:4,delayMs:1200};
  const uncertaintyRetry=opts.uncertaintyRetry??{times:4,delayMs:1000};
  const pageLimit=Math.min(opts.listPageLimit??200,200);
  const base=["--profile",opts.profile,"base"];
  const lastWritten=new Map<string,number>();
  async function call(args:string[]):Promise<unknown>{
    const out=await opts.exec(bin,[...base,...args,"--as",cliAs,"--format","json"]);
    const x=JSON.parse(out.stdout) as {ok?:boolean;error?:{message?:string};data?:unknown};
    if(!x.ok)throw new Error("lark-cli: "+(x.error?.message??"unknown"));
    return x.data;
  }
  const tableFor=(kind:string)=>kind==="seat-memory"?opts.seatMemoryTableId:opts.hiveTableId;
  const keyField=(kind:string)=>kind==="seat-memory"?"来源证据":"话题编号";
  const keyValue=(kind:string,idemKey:string)=>`${H48_PREFIX}|${kind}|${idemKey}`;
  async function listRows(tableId:string,offset=0,filter?:string):Promise<Matrix>{
    const args=["+record-list","--base-token",opts.baseToken,"--table-id",tableId,"--limit",String(pageLimit),"--offset",String(offset)];
    if(filter)args.push("--filter-json",filter);
    return matrixOf(await call(args));
  }
  function storedFromRow(kind:string,m:Matrix,idx:number):ExactHit|null{
    const row=m.rows[idx];
    if(!row)return null;
    const obj=rowObject(m,row);
    const envelope=parseEnvelope(kind==="seat-memory"?obj["内容"]:obj["内容JSON"]);
    if(!envelope||envelope.kind!==kind)return null;
    return {
      recordId:m.recordIds[idx]??"",
      record:{kind,idemKey:envelope.idemKey!,revision:envelope.revision!,data:envelope.data,updatedAt:Date.parse(envelope.writtenAt??"")||0,feishuTableId:tableFor(kind),feishuRecordId:m.recordIds[idx]??""},
    };
  }
  async function findExact(kind:string,idemKey:string):Promise<ExactHit|null>{
    const filter=JSON.stringify({logic:"and",conditions:[[keyField(kind),"==",keyValue(kind,idemKey)]]});
    const m=await listRows(tableFor(kind),0,filter);
    for(let i=0;i<m.rows.length;i++){
      const hit=storedFromRow(kind,m,i);
      if(hit&&hit.record.idemKey===idemKey)return hit;
    }
    return null;
  }
  function envelope(kind:string,idemKey:string,data:unknown,revision:number){
    return {schema:"h48-knowledge-v1",kind,idemKey,revision,data,writtenAt:new Date().toISOString()};
  }
  let seatSchemaCache:{at:number;options:string[]}|null=null;
  async function seatMemoryOptions():Promise<string[]>{
    if(opts.seatMemorySeats?.length)return [...new Set(opts.seatMemorySeats.map(x=>String(x)))];
    const cacheMs=opts.seatMemorySchemaCacheMs??1000;
    if(seatSchemaCache&&Date.now()-seatSchemaCache.at<cacheMs)return seatSchemaCache.options;
    const data=await call(["+field-get","--base-token",opts.baseToken,"--table-id",opts.seatMemoryTableId,"--field-id","席位"]) as {field?:{options?:{name?:unknown}[]}};
    const names=(data.field?.options??[]).map(x=>String(x?.name??"").trim()).filter(Boolean);
    if(!names.length)throw new Error("席位岗位记忆表“席位”选项为空或字段不可读");
    const options=[...new Set(names)];
    seatSchemaCache={at:Date.now(),options};
    return options;
  }
  async function validateSeatMemory(data:unknown):Promise<string|null>{
    const seat=String((data as {seat?:unknown})?.seat??"").trim();
    if(!seat)return "席位记忆缺席位，拒绝写入";
    let options:string[];
    try{options=await seatMemoryOptions();}
    catch(e){return `无法核实席位岗位记忆表“席位”选项，拒绝写入：${String((e as Error)?.message??e).slice(0,120)}`;}
    if(!options.includes(seat))return `席位 ${seat} 未在席位岗位记忆表“席位”选项中映射；不得借用其他席位，需主线核实表结构后显式授权`;
    return null;
  }
  function fieldsFor(kind:string,idemKey:string,data:any,revision:number){
    const env=envelope(kind,idemKey,data,revision);
    if(kind==="seat-memory"){
      return {
        "有效状态":[data?.status==="revoked"?"已废止":"有效"],
        "席位":[String(data?.seat??"")],
        "记忆类型":[memorySelectType(String(data?.kind??""))],
        "内容":JSON.stringify(env),
        "来源证据":keyValue(kind,idemKey),
        "版本":revision,
        "写入时间":env.writtenAt,
      };
    }
    return {
      "话题编号":keyValue(kind,idemKey),
      "创建时间":env.writtenAt,
      "内容JSON":JSON.stringify(env),
      "先交后见":false,
      "议题编号":decisionOf(data),
      "发起席位":seatOf(data),
      "类型":[hiveType(kind,data)],
      "参与席位":participantsOf(data),
      "改派次数":revision,
      "状态":[hiveStatus(data)],
    };
  }
  async function scanKind(kind:string):Promise<StoredRecord[]>{
    const out:StoredRecord[]=[];const seen=new Set<string>();
    let offset=0,hasMore=false;
    for(let page=0;page<50;page++){
      const m=await listRows(tableFor(kind),offset);
      hasMore=m.hasMore;
      if(!m.rows.length){
        if(hasMore)throw new Error("list_incomplete: 分页返回空页但 has_more 仍为真，不能当完整列表");
        break;
      }
      for(let i=0;i<m.rows.length;i++){
        const hit=storedFromRow(kind,m,i);
        if(!hit)continue;
        const rid=hit.record.feishuRecordId||`${hit.record.kind}|${hit.record.idemKey}|${hit.record.revision}`;
        if(seen.has(rid))continue;
        seen.add(rid);out.push(hit.record);
      }
      if(!hasMore)break;
      offset+=m.rows.length;
    }
    if(hasMore)throw new Error("list_incomplete: 分页超过 50 页仍未结束，不能当完整列表");
    return out;
  }
  return {
    async validate(kind,data){
      return kind==="seat-memory"?validateSeatMemory(data):null;
    },
    async read(kind,idemKey){
      const hit=await findExact(kind,idemKey);
      return hit?.record??null;
    },
    async write(kind,idemKey,data,expectedRevision){
      if(kind==="seat-memory"){
        const invalid=await validateSeatMemory(data);
        if(invalid)throw new Error(`validation_rejected: ${invalid}`);
      }
      const prior=await findExact(kind,idemKey);
      if(prior){
        if(prior.record.revision!==expectedRevision)throw new Error(`revision_conflict: expected ${expectedRevision}, saw ${prior.record.revision}`);
      }else if(expectedRevision!==0)throw new Error("revision_conflict: create expects revision 0");
      const revision=expectedRevision+1;
      const args=["+record-upsert","--base-token",opts.baseToken,"--table-id",tableFor(kind),"--json",JSON.stringify(fieldsFor(kind,idemKey,data,revision))];
      if(prior?.recordId)args.push("--record-id",prior.recordId);
      try{
        await call(args);
      }catch(e){
        // H7/H16教训延伸：upsert 后超时/网络断开不代表未写入。先按业务精确键轮询补查；
        // 只有见到同内容同版本才确认，见到不同内容报冲突，未见才把原错误交上层置 needs-check。
        let confirmed=false;
        for(let i=0;i<uncertaintyRetry.times&&!confirmed;i++){
          if(i)await sleep(uncertaintyRetry.delayMs);
          const seen=await findExact(kind,idemKey).catch(()=>null);
          if(seen&&seen.record.revision>=revision){
            if(canon(seen.record.data)===canon(data))confirmed=true;
            else throw new Error("revision_conflict: post-write uncertainty found different content");
          }
        }
        if(!confirmed)throw e;
      }
      // upsert 返回成功不等于内容未被并发覆盖；立即补查一次，见到同版本不同内容必须报冲突，
      // 仍交给 service.readback 做最终一致性确认，避免把被覆盖写当成功。
      const seen=await findExact(kind,idemKey).catch(()=>null);
      if(seen&&seen.record.revision>=revision&&canon(seen.record.data)!==canon(data))
        throw new Error("revision_conflict: post-write readback found different content");
      lastWritten.set(`${kind}|${idemKey}`,revision);
      return {revision};
    },
    async readback(kind,idemKey){
      const want=lastWritten.get(`${kind}|${idemKey}`)??0;
      let last:StoredRecord|null=null;
      for(let i=0;i<retry.times;i++){
        try{
          const hit=await findExact(kind,idemKey);
          if(hit){
            last=hit.record;
            if(!want||last.revision>=want)return last;
          }
        }catch{}
        if(i<retry.times-1)await sleep(retry.delayMs);
      }
      // 本实例刚写过但始终读不到目标修订时，返回旧版本会被误当成功；宁缺毋滥。
      return want?null:last;
    },
    list:scanKind,
  };
}
