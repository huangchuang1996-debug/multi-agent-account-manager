// H49-D 飞书断连最小待回传。这里只保存恢复重放所需的最小加密信封，
// 不新建正式业务库；重放仍走 KnowledgeService，写前重新核权，
// 同一业务键去重，确认后必须读回正式存储原文。
// 并发约束：文件存储用锁文件做读改写事务；整个 flush 再由独立
// flush 锁排他（带 owner token 与心跳），崩溃后由锁陈旧回收加
// 过期 flushing 租约恢复，避免双实例覆盖未回传项或重复提交。

import type {
  BusinessFactInput,
  ExecutionEventInput,
  KnowledgeCorrectionInput,
  KnowledgeInput,
  KnowledgeService,
  KnowledgeStore,
  StoredRecord,
  WriteResult,
  AppendSeatMemoryInput,
} from "./prism-knowledge";

declare const process:any;

export type PendingOperationKind="business-fact"|"execution-event"|"knowledge"|"knowledge-correction"|"seat-memory";
export type PendingOperation=
  |{kind:"business-fact";input:BusinessFactInput}
  |{kind:"execution-event";input:ExecutionEventInput}
  |{kind:"knowledge";input:KnowledgeInput}
  |{kind:"knowledge-correction";input:KnowledgeCorrectionInput}
  |{kind:"seat-memory";input:AppendSeatMemoryInput};
export type PendingReplayStatus="pending"|"needs-check"|"rejected"|"flushing";
export interface PendingReplayEnvelope{
  id:string;keyHash:string;operationKind:string;createdAt:number;attempts:number;status:PendingReplayStatus;
  payloadCipher:string;iv:string;tag:string;lastError?:string;ownerId?:string;leaseUntil?:number;
  // 1245D: 跨进程占位声明——执行前在文件锁事务内抢占业务键；claimed 项永不进入重放，
  // 由持有者 finalizeClaim 转正或 releaseClaim 释放；持有者崩溃后按 leaseUntil 过期被接管。
  claimed?:boolean;
}
export interface PendingReplayItem{
  id:string;businessKey:string;keyHash:string;operation:PendingOperation;actorSeat:string;
  createdAt:number;attempts:number;status:PendingReplayStatus;lastError?:string;ownerId?:string;leaseUntil?:number;
}
export interface PendingReplayStore{
  load():Promise<PendingReplayEnvelope[]>;
  save(records:PendingReplayEnvelope[]):Promise<void>;
  transact?<T>(fn:(records:PendingReplayEnvelope[])=>T|Promise<T>):Promise<T>;
  withFlushLock?<T>(fn:()=>Promise<T>):Promise<T>;
}
export type ReplayAuthorizer=(item:PendingReplayItem)=>Promise<boolean|string>|boolean|string;
export type PendingFlushResult={businessKey:string;status:"confirmed"|"rejected"|"needs-check";reason?:string;revision?:number};
export type PendingFlushReport={
  status:"empty"|"ok"|"partial"|"pending";checked:number;confirmed:number;retried:number;rejected:number;
  results:PendingFlushResult[];
};
// 1245D 跨进程占位结果：claimed=本实例抢到执行权；claimed-by-other=他进程持有不得执行；
// already-pending=业务键已排队不得重复执行；rejected/conflict=终态或冲突不得执行。
export type PendingClaimResult=
  |{status:"claimed";businessKey:string;item:PendingReplayItem;stolen?:boolean}
  |{status:"claimed-by-other";businessKey:string;item:PendingReplayItem}
  |{status:"already-pending";businessKey:string;item:PendingReplayItem}
  |{status:"rejected";businessKey:string;reason?:string;item?:PendingReplayItem}
  |{status:"conflict";businessKey:string;reason?:string;item?:PendingReplayItem};
export type PendingClaimFinalizeResult=
  |{status:"finalized";businessKey:string}
  |{status:"conflict";businessKey:string;reason:string}
  |{status:"rejected";businessKey:string;reason:string};

const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const sensitiveReasonRe=/(?:^|\D)1[3-9]\d{9}(?!\d)|sk-[\w-]{10,}|bearer\s+|密码|密钥|验证码|cookie|token|api[_ -]?key|PRIVATE KEY|身份证/i;
function cleanReason(reason:string|undefined,fallback="待回传需人工核对"){
  const text=String(reason??"").replace(/\s+/g," ").trim().slice(0,160);
  if(!text)return fallback;
  return sensitiveReasonRe.test(text)?"原因含敏感信息已脱敏":text;
}
function builtin(name:string):any{
  if(typeof process==="undefined"||typeof process.getBuiltinModule!=="function")throw new Error("node builtin unavailable");
  return process.getBuiltinModule(name);
}
function clone<T>(v:T):T{return v==null?v:JSON.parse(JSON.stringify(v)) as T;}
function stableStringify(value:unknown):string{
  if(Array.isArray(value))return `[${value.map(stableStringify).join(",")}]`;
  if(value&&typeof value==="object"){
    const entries=Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b));
    return `{${entries.map(([k,v])=>`${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value)??"null";
}
function locatorKey(l:BusinessFactInput["locator"]){
  return [l.store,l.platform,l.accountAlias,l.businessDay,l.reportType,l.metricVersion].join("|");
}
function operationKey(op:PendingOperation):string{
  switch(op.kind){
    case "business-fact":return `business-fact|${locatorKey(op.input.locator)}`;
    case "execution-event":{
      const id=String(op.input.eventId??"").trim();
      if(!id)throw new Error("execution-event 缺稳定 eventId，不能安全进入断连待回传");
      return `execution-event|${id}`;
    }
    case "knowledge":return `knowledge|${String(op.input.knowledgeId??"").trim()}`;
    case "knowledge-correction":return `knowledge-correction|${String(op.input.knowledgeId??"").trim()}|${String(op.input.correctionId??"").trim()}`;
    case "seat-memory":return `seat-memory|${String(op.input.memoryId??"").trim()}`;
  }
}
function actorSeatOf(op:PendingOperation){
  return String((op.input as {actor?:{seat?:string}}).actor?.seat??"");
}
function nodeBuffer():any{return builtin("node:buffer").Buffer;}
function keyBytes(key:string|Uint8Array):Uint8Array{
  const crypto=builtin("node:crypto");
  if(typeof key==="string")return crypto.createHash("sha256").update(key,"utf8").digest();
  return key.length===32?key:crypto.createHash("sha256").update(key).digest();
}
function hmacKey(master:Uint8Array,label:string){
  const crypto=builtin("node:crypto");
  return crypto.createHash("sha256").update(master).update(`|${label}`).digest();
}
function encryptPayload(master:Uint8Array,plaintext:string){
  const crypto=builtin("node:crypto");
  const B=nodeBuffer();
  const iv=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv("aes-256-gcm",master,iv);
  const enc=B.concat([cipher.update(plaintext,"utf8"),cipher.final()]);
  return {payloadCipher:enc.toString("base64"),iv:iv.toString("base64"),tag:cipher.getAuthTag().toString("base64")};
}
function decryptPayload(master:Uint8Array,env:PendingReplayEnvelope){
  const crypto=builtin("node:crypto");
  const B=nodeBuffer();
  const decipher=crypto.createDecipheriv("aes-256-gcm",master,B.from(env.iv,"base64"));
  decipher.setAuthTag(B.from(env.tag,"base64"));
  const plain=B.concat([decipher.update(B.from(env.payloadCipher,"base64")),decipher.final()]).toString("utf8");
  const parsed=JSON.parse(plain) as {operation?:PendingOperation};
  if(!parsed.operation||typeof parsed.operation!=="object")throw new Error("待回传密文结构非法");
  return parsed.operation;
}
function execEventCanon(data:any){
  return {
    eventId:data?.eventId??"",task:data?.task,kind:data?.kind,occurredAt:data?.occurredAt,actor:data?.actor,
    scope:data?.scope,payload:data?.payload,sourceRefs:data?.sourceRefs,expectedRevision:data?.expectedRevision,relations:data?.relations,
  };
}
function readTarget(op:PendingOperation):{kind:string;key:string;check?:(data:any)=>string|null}{
  switch(op.kind){
    case "business-fact":{
      const key=locatorKey(op.input.locator);
      return {kind:"business",key,check:data=>data?.locator?null:"读回缺业务定位"};
    }
    case "execution-event":{
      const eventId=String(op.input.eventId??"");
      const want=stableStringify(execEventCanon({...op.input,eventId}));
      return {kind:"event",key:eventId,check:data=>{
        if(data?.eventId!==eventId)return "读回事件号不一致";
        return stableStringify(execEventCanon(data))===want?null:"读回事件内容与待回传不一致";
      }};
    }
    case "knowledge":return {kind:"knowledge",key:op.input.knowledgeId,check:data=>data?.knowledgeId===op.input.knowledgeId?null:"读回知识编号不一致"};
    case "knowledge-correction":return {kind:"knowledge",key:op.input.knowledgeId,check:data=>Array.isArray(data?.corrections)&&data.corrections.some((c:any)=>c?.correctionId===op.input.correctionId)?null:"读回未见更正编号"};
    case "seat-memory":return {kind:"seat-memory",key:op.input.memoryId,check:data=>data?.memoryId===op.input.memoryId?null:"读回席位记忆编号不一致"};
  }
}
async function peekReadback(store:KnowledgeStore,op:PendingOperation):Promise<{state:"absent"|"present"|"error";row?:StoredRecord|null}>{
  const target=readTarget(op);
  try{
    const row=await store.readback(target.kind,target.key);
    return {state:row?"present":"absent",row};
  }catch{return {state:"error"};}
}
async function confirmReadback(store:KnowledgeStore,op:PendingOperation,expectedRevision?:number):Promise<{ok:boolean;reason?:string;record?:StoredRecord}>{
  const target=readTarget(op);
  const row=await store.readback(target.kind,target.key).catch(()=>null);
  if(!row)return {ok:false,reason:"恢复后读回为空，不能确认补传"};
  if(expectedRevision!==undefined&&row.revision!==expectedRevision)return {ok:false,reason:"读回修订与写入结果不一致，不能确认补传",record:row};
  const bad=target.check?.(row.data);
  if(bad)return {ok:false,reason:bad,record:row};
  return {ok:true,record:row};
}
async function invoke(service:KnowledgeService,op:PendingOperation):Promise<WriteResult>{
  switch(op.kind){
    case "business-fact":return service.ingestBusinessFact(op.input);
    case "execution-event":return service.ingestExecutionEvent(op.input);
    case "knowledge":return service.registerKnowledge(op.input);
    case "knowledge-correction":return service.correctKnowledge(op.input);
    case "seat-memory":return service.appendSeatMemory(op.input);
  }
}

export function createMemoryPendingReplayStore():PendingReplayStore&{records:PendingReplayEnvelope[]}{
  const records:PendingReplayEnvelope[]=[];
  let chain:Promise<unknown>=Promise.resolve();
  let flushChain:Promise<unknown>=Promise.resolve();
  return {
    records,
    async load(){return clone(records);},
    async save(next){records.length=0;records.push(...clone(next));},
    async transact(fn){
      const run=chain.then(async()=>{
        const next=clone(records);
        const result=await fn(next);
        records.length=0;records.push(...clone(next));
        return result;
      });
      chain=run.then(()=>undefined,()=>undefined);
      return run;
    },
    async withFlushLock(fn){
      const run=flushChain.then(()=>fn());
      flushChain=run.then(()=>undefined,()=>undefined);
      return run;
    },
  };
}
export function createPendingReplayFileStore(filePath:string,opts:{lockTimeoutMs?:number;staleLockMs?:number;flushHeartbeat?:boolean}={}):PendingReplayStore{
  const fs=builtin("node:fs/promises");
  const path=builtin("node:path");
  const crypto=builtin("node:crypto");
  const lockTimeoutMs=opts.lockTimeoutMs??5000;
  const staleLockMs=opts.staleLockMs??30000;
  async function loadUnlocked(){
    try{return JSON.parse(await fs.readFile(filePath,"utf8")) as PendingReplayEnvelope[];}
    catch(e){
      if((e as {code?:string})?.code==="ENOENT")return [];
      throw e;
    }
  }
  async function writeRecords(records:PendingReplayEnvelope[]){
    await fs.mkdir(path.dirname(filePath),{recursive:true});
    const tmp=`${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(tmp,JSON.stringify(records),"utf8");
    await fs.rename(tmp,filePath);
  }
  async function withNamedLock<T>(lockPath:string,fn:()=>Promise<T>,heartbeat=false):Promise<T>{
    // 1242D: 全新目录下锁文件父目录可能不存在，先建目录再申请锁，首跑不得 ENOENT。
    await fs.mkdir(path.dirname(lockPath),{recursive:true});
    const deadline=Date.now()+lockTimeoutMs;
    const owner=crypto.randomUUID();
    for(;;){
      try{
        const fh=await fs.open(lockPath,"wx");
        try{await fh.writeFile(JSON.stringify({pid:process.pid,owner,at:Date.now()}),"utf8");}finally{await fh.close();}
        break;
      }catch(e){
        if((e as {code?:string})?.code!=="EEXIST")throw e;
        try{
          const st=await fs.stat(lockPath);
          if(Date.now()-st.mtimeMs>staleLockMs){await fs.rm(lockPath,{force:true});continue;}
        }catch{}
        if(Date.now()>deadline)throw new Error("待回传文件锁超时，需主线处理后再补");
        await sleep(15);
      }
    }
    let hb:ReturnType<typeof setInterval>|undefined;
    if(heartbeat){
      const every=Math.max(10,Math.floor(staleLockMs/3));
      hb=setInterval(()=>{
        void (async()=>{
          try{
            const cur=JSON.parse(await fs.readFile(lockPath,"utf8")) as {owner?:string};
            if(cur?.owner===owner)await fs.utimes(lockPath,new Date(),new Date());
          }catch{}
        })();
      },every);
    }
    try{return await fn();}finally{
      if(hb)clearInterval(hb);
      // 只释放自己持有的锁；陈旧锁被接管后，旧持有人不得误删新锁。
      try{
        const cur=JSON.parse(await fs.readFile(lockPath,"utf8")) as {owner?:string};
        if(cur?.owner===owner)await fs.rm(lockPath,{force:true});
      }catch{}
    }
  }
  const mainLock=`${filePath}.lock`;
  const flushLock=`${filePath}.flush.lock`;
  return {
    load:loadUnlocked,
    async save(records){await withNamedLock(mainLock,()=>writeRecords(records));},
    async transact(fn){
      return withNamedLock(mainLock,async()=>{
        const records=await loadUnlocked();
        const result=await fn(records);
        await writeRecords(records);
        return result;
      });
    },
    async withFlushLock(fn){return withNamedLock(flushLock,fn,opts.flushHeartbeat!==false);},
  };
}

export async function createPendingReplayBuffer(opts:{
  key:string|Uint8Array;store:PendingReplayStore;now?:()=>number;maxItems?:number;ownerId?:string;leaseMs?:number;
}){
  const crypto=builtin("node:crypto");
  const master=keyBytes(opts.key);
  const hmac=hmacKey(master,"business-key");
  const nowFn=opts.now??Date.now;
  const maxItems=opts.maxItems??200;
  const ownerId=opts.ownerId??`pending-${crypto.randomBytes(8).toString("hex")}`;
  const leaseMs=opts.leaseMs??120000;
  let fallbackRecords:PendingReplayEnvelope[]|null=null;
  let fallbackChain:Promise<unknown>=Promise.resolve();

  function hashKey(businessKey:string){return crypto.createHmac("sha256",hmac).update(businessKey,"utf8").digest("hex");}
  function itemOf(env:PendingReplayEnvelope):PendingReplayItem{
    const operation=decryptPayload(master,env);
    return {
      id:env.id,keyHash:env.keyHash,businessKey:operationKey(operation),operation,actorSeat:actorSeatOf(operation),
      createdAt:env.createdAt,attempts:env.attempts,status:env.status,lastError:env.lastError,ownerId:env.ownerId,leaseUntil:env.leaseUntil,
    };
  }
  function safeItemOf(env:PendingReplayEnvelope):PendingReplayItem|null{
    try{return itemOf(env);}catch{return null;}
  }
  function expiredLease(env:PendingReplayEnvelope){return env.status==="flushing"&&(env.leaseUntil??0)<=nowFn();}
  function replayable(env:PendingReplayEnvelope){
    if(env.claimed===true)return false; // 占位声明不是可重放载荷，转正前不得进 flush/pending
    return env.status==="pending"||env.status==="needs-check"||expiredLease(env);
  }
  function itemForReplay(env:PendingReplayEnvelope):PendingReplayItem|null{
    const item=safeItemOf(env);
    if(!item)return null;
    if(expiredLease(env))return {...item,status:"needs-check",lastError:item.lastError??"上次补传租约过期，按不确定待核"};
    return item;
  }
  async function mutate<T>(fn:(records:PendingReplayEnvelope[])=>T|Promise<T>):Promise<T>{
    if(typeof opts.store.transact==="function")return opts.store.transact(fn);
    const run=fallbackChain.then(async()=>{
      if(!fallbackRecords)fallbackRecords=clone(await opts.store.load());
      const result=await fn(fallbackRecords);
      await opts.store.save(fallbackRecords);
      return result;
    });
    fallbackChain=run.then(()=>undefined,()=>undefined);
    return run;
  }
  async function loadPairs(){
    const records=await opts.store.load();
    return records
      .map(env=>({env,item:itemForReplay(env)}))
      .filter((x):x is {env:PendingReplayEnvelope;item:PendingReplayItem}=>x.item!==null&&replayable(x.env));
  }
  async function loadAllItems(){
    const records=await opts.store.load();
    return records.map(safeItemOf).filter((x):x is PendingReplayItem=>x!==null);
  }
  // 1242D: 去重区分易变字段与真实冲突。执行事件重试的 pid/时间戳类字段每次进程运行都会变，
  // 按同一回放意图去重；payload 业务字段(订单号/代次/授权/预览结果)不同仍算真实冲突。
  // 只放宽 execution-event；business-fact 等保持严格 canonical，不把证据差异吞掉。
  const VOLATILE_DEDUPE_KEYS=new Set(["pid","occurredAt","verifiedAt","expiresAt","receivedAt","ranAt","createdAt","updatedAt","writtenAt","timestamp","waitedMs","durationMs","elapsedMs","leaseUntil","ownerId","at"]);
  function stripVolatile(value:unknown):unknown{
    if(Array.isArray(value))return value.map(stripVolatile);
    if(value&&typeof value==="object"){
      const out:Record<string,unknown>={};
      for(const [k,v] of Object.entries(value as Record<string,unknown>))if(!VOLATILE_DEDUPE_KEYS.has(k))out[k]=stripVolatile(v);
      return out;
    }
    return value;
  }
  function dedupeCanon(op:PendingOperation){return stableStringify(op.kind==="execution-event"?{...op,input:stripVolatile(op.input)}:op);}

  const api={
    async enqueue(op:PendingOperation){
      let businessKey:string;
      try{businessKey=operationKey(op);}catch(e){return {status:"rejected" as const,businessKey:"",reason:String((e as Error)?.message??e)};}
      return mutate(async records=>{
        const keyHash=hashKey(businessKey);
        const env=records.find(r=>r.keyHash===keyHash);
        if(env?.claimed===true){
          // 1245D: 本实例占位后同进程 enqueue=执行完成转正；他进程新鲜占位不得覆盖，过期占位可接管。
          const now=nowFn();
          if(env.ownerId===ownerId||(env.leaseUntil??0)<=now){
            const enc=encryptPayload(master,JSON.stringify({v:1,operation:op}));
            env.payloadCipher=enc.payloadCipher;env.iv=enc.iv;env.tag=enc.tag;env.operationKind=op.kind;
            env.claimed=false;env.status="pending";env.ownerId=undefined;env.leaseUntil=undefined;env.lastError=undefined;
            return {status:"queued" as const,businessKey,item:itemOf(env)};
          }
          return {status:"conflict" as const,businessKey,reason:"业务键已被其他进程占位执行中，不得二次执行或覆盖",item:itemOf(env)};
        }
        if(env){
          const existing=itemOf(env);
          const same=dedupeCanon(existing.operation)===dedupeCanon(op);
          return same
            ?{status:"duplicate" as const,businessKey,item:existing}
            :{status:"conflict" as const,businessKey,reason:"同一业务键已有不同待回传载荷，拒绝覆盖",item:existing};
        }
        const liveCount=records.reduce((n,r)=>n+(r.status!=="rejected"&&safeItemOf(r)?1:0),0);
        if(liveCount>=maxItems)return {status:"rejected" as const,businessKey,reason:"待回传队列已满，需主线处理后再补"};
        const fingerprint=crypto.createHash("sha256").update(`${op.kind}|${stableStringify(op)}`).digest("hex").slice(0,24);
        const fresh:PendingReplayEnvelope={
          id:`pending-${fingerprint}`,keyHash,operationKind:op.kind,createdAt:nowFn(),attempts:0,status:"pending",
          ...encryptPayload(master,JSON.stringify({v:1,operation:op})),
        };
        records.push(fresh);
        return {status:"queued" as const,businessKey,item:itemOf(fresh)};
      });
    },
    // 1245D 跨进程占位：pending()/lookup 只是无锁快照，两进程可同时读到 absent。
    // 执行前必须用 claim 在文件锁事务内抢占业务键——claimed-by-other/already-pending
    // 一律不得执行；持有者崩溃后占位按 leaseUntil 过期被接管（stolen），仍只执行一次。
    async claim(op:PendingOperation,claimOpts:{leaseMs?:number}={}):Promise<PendingClaimResult>{
      let businessKey:string;
      try{businessKey=operationKey(op);}catch(e){return {status:"rejected" as const,businessKey:"",reason:String((e as Error)?.message??e)};}
      return mutate(async records=>{
        const keyHash=hashKey(businessKey);
        const env=records.find(r=>r.keyHash===keyHash);
        const now=nowFn();const claimLease=Math.max(10,claimOpts.leaseMs??leaseMs);
        if(!env){
          const fingerprint=crypto.createHash("sha256").update(`claim|${businessKey}|${ownerId}`).digest("hex").slice(0,24);
          const fresh:PendingReplayEnvelope={
            id:`claim-${fingerprint}`,keyHash,operationKind:op.kind,createdAt:now,attempts:0,
            status:"flushing",ownerId,leaseUntil:now+claimLease,claimed:true,
            ...encryptPayload(master,JSON.stringify({v:1,operation:op})),
          };
          records.push(fresh);
          return {status:"claimed" as const,businessKey,item:itemOf(fresh)};
        }
        if(env.claimed===true){
          if(env.ownerId===ownerId){env.leaseUntil=now+claimLease;return {status:"claimed" as const,businessKey,item:itemOf(env)};}
          if((env.leaseUntil??0)<=now){
            env.ownerId=ownerId;env.leaseUntil=now+claimLease;env.lastError=undefined;
            return {status:"claimed" as const,businessKey,item:itemOf(env),stolen:true};
          }
          return {status:"claimed-by-other" as const,businessKey,item:itemOf(env)};
        }
        const item=itemOf(env);
        if(env.status==="rejected")return {status:"rejected" as const,businessKey,reason:env.lastError,item};
        if(env.status==="flushing")return {status:"conflict" as const,businessKey,reason:"已有未声明占位的 flushing 项，疑似补传进行中，待人工核对",item};
        return {status:"already-pending" as const,businessKey,item};
      });
    },
    async finalizeClaim(op:PendingOperation):Promise<PendingClaimFinalizeResult>{
      let businessKey:string;
      try{businessKey=operationKey(op);}catch(e){return {status:"rejected" as const,businessKey:"",reason:String((e as Error)?.message??e)};}
      return mutate(async records=>{
        const keyHash=hashKey(businessKey);
        const env=records.find(r=>r.keyHash===keyHash);
        if(!env||env.claimed!==true||env.ownerId!==ownerId)
          return {status:"conflict" as const,businessKey,reason:"无本实例持有的占位或已被接管，不得转正"};
        const enc=encryptPayload(master,JSON.stringify({v:1,operation:op}));
        env.payloadCipher=enc.payloadCipher;env.iv=enc.iv;env.tag=enc.tag;env.operationKind=op.kind;
        env.claimed=false;env.status="pending";env.ownerId=undefined;env.leaseUntil=undefined;env.lastError=undefined;
        return {status:"finalized" as const,businessKey};
      });
    },
    async releaseClaim(businessKey:string):Promise<{status:"released"|"not-held";businessKey:string}>{
      return mutate(async records=>{
        const idx=records.findIndex(r=>r.keyHash===hashKey(businessKey));
        if(idx<0||records[idx].claimed!==true||records[idx].ownerId!==ownerId)return {status:"not-held" as const,businessKey};
        records.splice(idx,1);
        return {status:"released" as const,businessKey};
      });
    },
    async pending(){return (await loadPairs()).map(x=>x.item).sort((a,b)=>a.createdAt-b.createdAt);},
    async list(){return (await loadAllItems()).sort((a,b)=>a.createdAt-b.createdAt);},
    async flush(service:KnowledgeService,store:KnowledgeStore,flushOpts:{authorize:ReplayAuthorizer;limit?:number;businessKey?:string}):Promise<PendingFlushReport>{
      const runFlush=async():Promise<PendingFlushReport>=>{
      const limit=flushOpts.limit??50;
      const onlyKey=flushOpts.businessKey;
      const claimed=await mutate(async records=>{
        const now=nowFn();
        const candidates=records
          .map(env=>({env,item:itemForReplay(env)}))
          .filter((x):x is {env:PendingReplayEnvelope;item:PendingReplayItem}=>x.item!==null&&replayable(x.env)&&(onlyKey===undefined||x.item.businessKey===onlyKey))
          .sort((a,b)=>a.item.createdAt-b.item.createdAt)
          .slice(0,limit);
        for(const c of candidates){
          c.env.status="flushing";c.env.ownerId=ownerId;c.env.leaseUntil=now+leaseMs;c.env.lastError=undefined;
        }
        return candidates.map(c=>c.item);
      });
      const results:PendingFlushResult[]=[];
      const settle=async(item:PendingReplayItem,next:"confirmed"|"rejected"|"needs-check",reason?:string,revision?:number)=>{
        const outcome=await mutate(records=>{
          const idx=records.findIndex(r=>r.id===item.id);
          if(idx<0)return "missing" as const;
          const env=records[idx];
          if(env.ownerId!==ownerId||env.status!=="flushing")return "lost" as const;
          if(next==="confirmed")records.splice(idx,1);
          else{
            env.status=next;env.ownerId=undefined;env.leaseUntil=undefined;env.attempts++;env.lastError=reason;
          }
          return "done" as const;
        });
        if(outcome!=="done")return {businessKey:item.businessKey,status:"needs-check" as const,reason:outcome==="lost"?"补传租约已失效，未覆盖待回传":"待回传记录已不存在，需人工核对",revision};
        return {businessKey:item.businessKey,status:next,reason,revision};
      };
      for(const item of claimed){
        let auth:boolean|string;
        try{auth=await flushOpts.authorize(item);}
        catch{
          results.push(await settle(item,"needs-check","授权复核异常，待回传保留，不写入"));
          continue;
        }
        if(auth!==true){
          results.push(await settle(item,"rejected",cleanReason(typeof auth==="string"?auth:undefined,"重放前核权未通过")));
          continue;
        }
        const pre=await peekReadback(store,item.operation);
        if(pre.state==="error"){
          results.push(await settle(item,"needs-check","补传前读回失败，未写入"));
          continue;
        }
        try{
          const wr=await invoke(service,item.operation);
          if(wr.status==="written"||wr.status==="deduped"){
            const expectedRevision="revision" in wr?wr.revision:undefined;
            const confirm=await confirmReadback(store,item.operation,expectedRevision);
            if(confirm.ok){
              results.push(await settle(item,"confirmed",undefined,expectedRevision));
              continue;
            }
            results.push(await settle(item,"needs-check",cleanReason(confirm.reason)));
            continue;
          }
          if(wr.status==="rejected"){
            results.push(await settle(item,"rejected",cleanReason(wr.reason,"写入被正式存储拒绝")));
            continue;
          }
          if(wr.status==="skipped"){
            const confirm=await confirmReadback(store,item.operation);
            if(confirm.ok){results.push(await settle(item,"confirmed",undefined,confirm.record?.revision));continue;}
            results.push(await settle(item,"needs-check",cleanReason(confirm.reason)));
            continue;
          }
          results.push(await settle(item,"needs-check",cleanReason(`${wr.status}: ${wr.reason??""}`.trim(),"补传结果需人工核对")));
        }catch{
          results.push(await settle(item,"needs-check","补传调用异常，待回传保留，不写入"));
        }
      }
      const confirmed=results.filter(r=>r.status==="confirmed").length;
      const rejected=results.filter(r=>r.status==="rejected").length;
      const retried=results.length-confirmed-rejected;
      const remaining=(await api.pending()).length;
      return {
        status:claimed.length===0?"empty":remaining===0&&rejected===0?"ok":confirmed>0||rejected>0?"partial":"pending",
        checked:claimed.length,confirmed,retried,rejected,results,
      };
      };
      if(typeof opts.store.withFlushLock==="function")return opts.store.withFlushLock(runFlush);
      return runFlush();
    },
  };
  return api;
}

export function createReplayAwareKnowledgeService(service:KnowledgeService,opts:{buffer:Awaited<ReturnType<typeof createPendingReplayBuffer>>}):KnowledgeService{
  async function afterWrite(r:WriteResult,op:PendingOperation):Promise<WriteResult>{
    if(r.status!=="needs-check")return r;
    try{
      const enq=await opts.buffer.enqueue(op);
      if(enq.status==="conflict")return {...r,reason:`${r.reason}；待回传同业务键冲突：${enq.reason}`};
      if(enq.status==="rejected")return {...r,reason:`${r.reason}；待回传暂存被拒绝：${enq.reason}`};
    }catch{
      return {...r,reason:`${r.reason}；待回传暂存失败，需人工核对`};
    }
    return r;
  }
  return {
    ...service,
    async ingestBusinessFact(input:BusinessFactInput){return afterWrite(await service.ingestBusinessFact(input),{kind:"business-fact",input});},
    async ingestExecutionEvent(input:ExecutionEventInput){return afterWrite(await service.ingestExecutionEvent(input),{kind:"execution-event",input});},
    async registerKnowledge(input:KnowledgeInput){return afterWrite(await service.registerKnowledge(input),{kind:"knowledge",input});},
    async correctKnowledge(input:KnowledgeCorrectionInput){return afterWrite(await service.correctKnowledge(input),{kind:"knowledge-correction",input});},
    async appendSeatMemory(input:AppendSeatMemoryInput){return afterWrite(await service.appendSeatMemory(input),{kind:"seat-memory",input});},
  };
}
