#!/usr/bin/env node
// H49-D 主线/Rust 侧可复用的隔离冒烟：按需短时调用 CLI，验证同一虚构工单
// 正式事件入队、业务键去重、跨进程恢复（已写未确认先查）、读回与复盘引用证据。
// 只用本地临时虚构数据；密钥写入临时 keyFile，不走命令行，不落证据明文。

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const scriptDir=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(scriptDir,"..");
const CLI=path.join(root,"scripts","h49-exec-queue-cli.mjs");
const args=process.argv.slice(2);
function argValue(name){const i=args.indexOf(name);return i>=0?args[i+1]:undefined;}
const outPath=argValue("--out");
const workDir=argValue("--workdir")??await fs.mkdtemp(path.join(os.tmpdir(),"h49-cli-smoke-"));
await fs.mkdir(workDir,{recursive:true});

const NOW=Date.now();
const KEY="h49-cli-smoke-key-"+Math.random().toString(36).slice(2)+"-"+NOW.toString(36);
const pendingFile=path.join(workDir,"pending.json");
const storeFile=path.join(workDir,"platform-store.json");
const keyFile=path.join(workDir,"queue.key");
const configPath=path.join(workDir,"queue.config.json");
const inputPath=path.join(workDir,"event.json");
const WO="WO-H49-CLI-SMOKE-001";
const EVENT_ID="E-cli-smoke-0001";

await fs.writeFile(keyFile,KEY,"utf8");
const config=over=>({
  pendingFile,storeFile,keyFile,isolated:true,allowTestFixture:true,authorizeMode:"allow-isolated",...over,
});
await fs.writeFile(configPath,JSON.stringify(config(),null,2),"utf8");
await fs.writeFile(inputPath,JSON.stringify({
  eventId:EVENT_ID,
  task:{decisionId:"D-cli-smoke",taskId:"T-cli-smoke",version:1},
  kind:"result",
  occurredAt:NOW-1000,
  actor:{seat:"09",identity:{verified:true,verifier:"test-fixture",subjectId:"fixture-cli-smoke-09",verifiedAt:NOW-60_000},grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]}},
  scope:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},
  payload:{summary:`虚构工单 ${WO} 执行结果摘要`,workOrder:WO,fictional:true},
  sourceRefs:[{type:"ticket",id:WO,label:"虚构工单",version:"v1"}],
},null,2),"utf8");

const logs=[];
function run(command,extra=[]){
  const r=spawnSync(process.execPath,[CLI,command,"--config",configPath,...extra],{encoding:"utf8"});
  let json=null;try{json=JSON.parse(r.stdout.trim().split("\n").pop());}catch{}
  logs.push({command,args:extra,status:r.status,stdout:r.stdout,stderr:r.stderr,json});
  return {status:r.status,json,stdout:r.stdout,stderr:r.stderr};
}
function assert(cond,msg){if(!cond)throw new Error(msg);}

try{
  const pre=run("preflight");assert(pre.status===0&&pre.json?.ok===true,"preflight 未通过");
  const enq=run("enqueue",["--input",inputPath]);assert(enq.json?.result?.status==="queued","首次入队未 queued");
  const dup=run("enqueue",["--input",inputPath]);assert(dup.json?.result?.status==="duplicate","同业务键未判重");
  const pending1=run("pending");assert(pending1.json?.count===1,"pending 计数异常");

  await fs.writeFile(configPath,JSON.stringify(config({dropEventReadbacks:2}),null,2),"utf8");
  const bad=run("flush");assert(bad.json?.report?.confirmed===0&&bad.json?.report?.retried===1,"已写未确认被误确认");
  const storeRows=JSON.parse(await fs.readFile(storeFile,"utf8"));
  assert(storeRows.filter(r=>r.kind==="event"&&r.idemKey===EVENT_ID).length===1,"平台侧事件数异常");
  assert((run("pending")).json?.count===1,"已写未确认未保留待回传");

  await fs.writeFile(configPath,JSON.stringify(config(),null,2),"utf8");
  const good=run("flush");assert(good.json?.report?.confirmed===1,"恢复补传未确认");
  const rb=run("readback",["--kind","event","--key",EVENT_ID]);
  assert(rb.json?.found===true&&rb.json?.record?.revision===1,"读回记录异常");
  assert((run("pending")).json?.count===0,"补传后仍有待回传");

  const rawPending=await fs.readFile(pendingFile,"utf8").catch(()=>"");
  for(const leak of [EVENT_ID,WO,"虚构工单",KEY])assert(!rawPending.includes(leak),`待回传落盘泄漏：${leak}`);

  const evidence={generatedAt:new Date().toISOString(),cli:CLI,workDir,pendingFile,storeFile,eventId:EVENT_ID,workOrder:WO,pass:true,logs};
  if(outPath){await fs.mkdir(path.dirname(outPath),{recursive:true});await fs.writeFile(outPath,JSON.stringify(evidence,null,2),"utf8");}
  process.stdout.write(JSON.stringify({ok:true,pass:true,out:outPath??null,workDir})+"\n");
}catch(e){
  const evidence={generatedAt:new Date().toISOString(),cli:CLI,workDir,pendingFile,storeFile,eventId:EVENT_ID,workOrder:WO,pass:false,error:String(e?.message??e),logs};
  if(outPath){await fs.mkdir(path.dirname(outPath),{recursive:true});await fs.writeFile(outPath,JSON.stringify(evidence,null,2),"utf8");}
  process.stdout.write(JSON.stringify({ok:false,pass:false,error:String(e?.message??e),out:outPath??null})+"\n");
  process.exit(1);
}
