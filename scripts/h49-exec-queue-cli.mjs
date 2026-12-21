#!/usr/bin/env node
// H49-D 主线可按需短时调用的本地执行事件队列入口。
// 一次进程只执行一个命令；不常驻、不监听端口、不依赖 WebView Node。
// 密钥只从 keyFile/keyEnv 解析，不接受命令行明文；隔离条件不齐时明确 blocked。

import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";

const scriptDir=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(scriptDir,"..");
const PLACEHOLDER_KEY_RE=/placeholder|changeme|example|dummy|redacted|your[-_ ]?key/i;
let knowledgeP;

function out(obj,code=0){process.stdout.write(JSON.stringify(obj)+"\n");process.exit(code);}
function fail(reason,extra={}){out({ok:false,blocked:true,reason,...extra},2);}
function argValue(args,name){const i=args.indexOf(name);return i>=0?args[i+1]:undefined;}
function hasFlag(args,name){return args.includes(name);}
async function readJson(file){return JSON.parse(await fs.readFile(file,"utf8"));}
async function writeJson(file,value){const tmp=`${file}.tmp.${process.pid}`;await fs.writeFile(tmp,JSON.stringify(value,null,2),"utf8");await fs.rename(tmp,file);}
function isAbs(p){return typeof p==="string"&&p.trim()&&(p.trim().startsWith("/")||/^[A-Za-z]:[\\/]/.test(p.trim())||p.trim().startsWith("\\\\"));}

async function loadKnowledge(){
  if(knowledgeP)return knowledgeP;
  const result=await build({stdin:{contents:'export * from "./src/prism-knowledge"; export * from "./src/prism-knowledge-outbox"; export * from "./src/prism-knowledge-outbox-execution";',resolveDir:root},bundle:true,write:false,platform:"node",format:"esm"});
  knowledgeP=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
  return knowledgeP;
}

async function resolveKey(config){
  if(config.key!==undefined)fail("配置不得内联 key；请改用 keyFile 或 keyEnv",{field:"key"});
  let key;
  if(config.keyFile){
    if(!isAbs(config.keyFile))fail("keyFile 必须是绝对路径",{field:"keyFile"});
    key=(await fs.readFile(config.keyFile,"utf8")).trim();
  }else if(config.keyEnv){
    if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(config.keyEnv)))fail("keyEnv 必须是环境变量名",{field:"keyEnv"});
    key=String(process.env[config.keyEnv]??"").trim();
  }else fail("缺少 keyFile 或 keyEnv；密钥不走命令行",{field:"key"});
  if(!key)fail("密钥来源为空",{field:config.keyFile?"keyFile":"keyEnv"});
  if(typeof key==="string"&&PLACEHOLDER_KEY_RE.test(key))fail("密钥为占位值，拒绝用于队列",{field:config.keyFile?"keyFile":"keyEnv"});
  return key;
}

async function loadConfig(configPath){
  if(!isAbs(configPath))fail("--config 必须是绝对路径",{field:"config"});
  let config;
  try{config=await readJson(configPath);}catch(e){fail(`配置不可读: ${String(e?.message??e).slice(0,120)}`,{field:"config"});}
  if(!isObject(config))fail("配置必须是 JSON 对象",{field:"config"});
  if(!isAbs(config.pendingFile))fail("pendingFile 必须是受信本机绝对路径",{field:"pendingFile"});
  return {configPath,config};
}
function isObject(v){return typeof v==="object"&&v!==null&&!Array.isArray(v);}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function storeCorruptError(e){return Object.assign(new Error(`store_corrupt: ${String(e?.message??e).slice(0,80)}`),{code:"store_corrupt"});}
// 平台存储只区分“文件不存在=空库”与“损坏/不可读=阻断”；任何非 ENOENT 读错都不得当空库覆写。
async function readStoreRows(storeFile){
  let text;
  try{text=await fs.readFile(storeFile,"utf8");}
  catch(e){if(e?.code==="ENOENT")return [];throw e;}
  try{const rows=JSON.parse(text);if(!Array.isArray(rows))throw new Error("store_rows_not_array");return rows;}
  catch(e){throw storeCorruptError(e);}
}

function fileKnowledgeStore(storeFile,opts={}){
  let rows=null;const dropEventReadbacks=opts.dropEventReadbacks??0;let eventReadbacks=0;
  const lockTimeoutMs=opts.lockTimeoutMs??5000,staleLockMs=opts.staleLockMs??10000;
  async function load(){if(rows===null)rows=await readStoreRows(storeFile);return rows;}
  async function withStoreLock(fn){
    const lockPath=`${storeFile}.lock`;const deadline=Date.now()+lockTimeoutMs;
    for(;;){
      try{await fs.writeFile(lockPath,JSON.stringify({pid:process.pid,at:Date.now()}),{flag:"wx"});break;}
      catch(e){
        if(e?.code!=="EEXIST")throw e;
        let st=null;try{st=await fs.stat(lockPath);}catch{continue;}
        if(Date.now()-st.mtimeMs>staleLockMs){await fs.rm(lockPath,{force:true}).catch(()=>{});continue;}
        if(Date.now()>deadline)throw Object.assign(new Error("store_lock_timeout"),{code:"store_lock_timeout"});
        await sleep(20);
      }
    }
    try{return await fn();}
    finally{
      try{const cur=JSON.parse(await fs.readFile(lockPath,"utf8"));if(cur?.pid===process.pid)await fs.rm(lockPath,{force:true});}catch{}
    }
  }
  return {
    async read(kind,id){const rs=await load();return rs.find(r=>r.kind===kind&&r.idemKey===id)??null;},
    async write(kind,id,data,expectedRevision=0){
      return withStoreLock(async()=>{
        const rs=await readStoreRows(storeFile);const cur=rs.find(r=>r.kind===kind&&r.idemKey===id);
        if((cur?.revision??0)!==expectedRevision)throw Object.assign(new Error("revision_conflict"),{code:"revision_conflict"});
        const rec={kind,idemKey:id,revision:(cur?.revision??0)+1,data:JSON.parse(JSON.stringify(data)),updatedAt:Date.now()};
        const idx=rs.findIndex(r=>r.kind===kind&&r.idemKey===id);
        if(idx>=0)rs[idx]=rec;else rs.push(rec);
        await writeJson(storeFile,rs);rows=rs;return {revision:rec.revision};
      });
    },
    async readback(kind,id){
      if(kind==="event"&&eventReadbacks<dropEventReadbacks){eventReadbacks++;return null;}
      const rs=await load();return rs.find(r=>r.kind===kind&&r.idemKey===id)??null;
    },
    async list(kind){const rs=await load();return rs.filter(r=>r.kind===kind).map(r=>JSON.parse(JSON.stringify(r)));},
  };
}

function safePendingItem(item){
  return {id:item.id,businessKey:item.businessKey,actorSeat:item.actorSeat,createdAt:item.createdAt,attempts:item.attempts,status:item.status,lastError:item.lastError,ownerId:item.ownerId,leaseUntil:item.leaseUntil};
}

async function makeQueue(p,config,key){
  return p.createTrustedExecutionEventQueue({
    key,filePath:config.pendingFile,allowTestFixture:config.allowTestFixture===true,
    ...(config.maxItems!==undefined?{maxItems:config.maxItems}:{}),
    ...(config.ownerId!==undefined?{ownerId:config.ownerId}:{}),
    ...(config.leaseMs!==undefined?{leaseMs:config.leaseMs}:{}),
  });
}

async function cmdPreflight(args){
  const configPath=argValue(args,"--config");if(!configPath)fail("缺少 --config");
  const {config}=await loadConfig(configPath);
  const key=await resolveKey(config);
  const checks={config:isAbs(configPath),pendingFile:isAbs(config.pendingFile),keyResolved:true,keyLength:key.length,pendingFileWritableDir:path.dirname(config.pendingFile)};
  out({ok:true,blocked:false,command:"preflight",checks});
}

async function cmdEnqueue(args){
  const configPath=argValue(args,"--config");const inputPath=argValue(args,"--input");
  if(!configPath||!inputPath)fail("enqueue 需要 --config 与 --input");
  const {config}=await loadConfig(configPath);
  if(!isAbs(inputPath))fail("--input 必须是绝对路径",{field:"input"});
  const input=await readJson(inputPath).catch(e=>fail(`输入不可读: ${String(e?.message??e).slice(0,120)}`,{field:"input"}));
  const key=await resolveKey(config);
  const p=await loadKnowledge();
  const q=await makeQueue(p,config,key);
  const result=await q.enqueueExecutionEvent(input);
  out({ok:true,command:"enqueue",result:{status:result.status,businessKey:result.businessKey,reason:result.reason,item:result.item?safePendingItem(result.item):undefined}});
}

async function cmdPending(args){
  const configPath=argValue(args,"--config");if(!configPath)fail("缺少 --config");
  const {config}=await loadConfig(configPath);
  const key=await resolveKey(config);
  const p=await loadKnowledge();
  const q=await makeQueue(p,config,key);
  const items=(await q.pending()).map(safePendingItem).sort((a,b)=>a.createdAt-b.createdAt);
  out({ok:true,command:"pending",count:items.length,items});
}

async function cmdFlush(args){
  const configPath=argValue(args,"--config");if(!configPath)fail("缺少 --config");
  const {config}=await loadConfig(configPath);
  if(config.isolated!==true||config.allowTestFixture!==true)fail("flush 需要 isolated:true 且 allowTestFixture:true 的受信隔离配置；无真实授权/存储宿主时阻断",{field:"isolated"});
  if(config.authorizeMode!=="allow-isolated")fail("flush 需要 authorizeMode=allow-isolated；真实授权源未接入时阻断",{field:"authorizeMode"});
  if(!isAbs(config.storeFile))fail("storeFile 必须是受信本机绝对路径",{field:"storeFile"});
  const key=await resolveKey(config);
  try{await readStoreRows(config.storeFile);}
  catch(e){fail(`平台存储不可读或已损坏: ${String(e?.message??e).slice(0,120)}`,{field:"storeFile"});}
  const p=await loadKnowledge();
  const q=await makeQueue(p,config,key);
  const store=fileKnowledgeStore(config.storeFile,{dropEventReadbacks:config.dropEventReadbacks??0,lockTimeoutMs:config.storeLockTimeoutMs,staleLockMs:config.storeStaleLockMs});
  const svc=p.createKnowledgeService({store,now:Date.now});
  const report=await q.flush(svc,store,{authorize:()=>true,limit:config.flushLimit});
  out({ok:true,command:"flush",report});
}

async function cmdReadback(args){
  const configPath=argValue(args,"--config");const kind=argValue(args,"--kind");const idemKey=argValue(args,"--key");
  if(!configPath||!kind||!idemKey)fail("readback 需要 --config --kind --key");
  const {config}=await loadConfig(configPath);
  if(config.isolated!==true)fail("readback 需要 isolated:true 的受信隔离配置",{field:"isolated"});
  if(!isAbs(config.storeFile))fail("storeFile 必须是受信本机绝对路径",{field:"storeFile"});
  await resolveKey(config);
  let rows;
  try{rows=await readStoreRows(config.storeFile);}
  catch(e){fail(`平台存储不可读或已损坏: ${String(e?.message??e).slice(0,120)}`,{field:"storeFile"});}
  const row=rows.find(r=>r.kind===kind&&r.idemKey===idemKey)??null;
  out({ok:true,command:"readback",found:row!==null,record:row});
}

const [command,...args]=process.argv.slice(2);
try{
  if(command==="preflight")await cmdPreflight(args);
  else if(command==="enqueue")await cmdEnqueue(args);
  else if(command==="pending")await cmdPending(args);
  else if(command==="flush")await cmdFlush(args);
  else if(command==="readback")await cmdReadback(args);
  else fail("未知命令；支持 preflight|enqueue|pending|flush|readback",{command});
}catch(e){
  fail(`执行异常: ${String(e?.message??e).slice(0,160)}`,{command});
}
