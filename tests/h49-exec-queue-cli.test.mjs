import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn,spawnSync} from "node:child_process";

const CLI=path.resolve("scripts/h49-exec-queue-cli.mjs");
const NOW=Date.now();

function run(args,env={}){
  const r=spawnSync(process.execPath,[CLI,...args],{encoding:"utf8",env:{...process.env,...env}});
  let json=null;
  try{json=JSON.parse(r.stdout.trim().split("\n").pop());}catch{}
  return {status:r.status,json,stdout:r.stdout,stderr:r.stderr};
}
async function tempDir(prefix){return fs.mkdtemp(path.join(os.tmpdir(),prefix));}
async function writeJson(file,value){await fs.writeFile(file,JSON.stringify(value,null,2),"utf8");}

const KEY="h49-cli-test-key-0123456789abcdef";
function baseConfig(dir,over={}){
  return {
    pendingFile:path.join(dir,"pending.json"),
    storeFile:path.join(dir,"platform-store.json"),
    keyFile:path.join(dir,"queue.key"),
    isolated:true,
    allowTestFixture:true,
    authorizeMode:"allow-isolated",
    ...over,
  };
}
function cliEvent(over={}){
  return {
    eventId:"E-cli-0001",
    task:{decisionId:"D-cli",taskId:"T-cli",version:1},
    kind:"result",
    occurredAt:NOW-1000,
    actor:{
      seat:"09",
      identity:{verified:true,verifier:"test-fixture",subjectId:"fixture-cli-09",verifiedAt:NOW-60_000},
      grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},
    },
    scope:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},
    payload:{summary:"虚构工单 WO-H49-CLI-001 执行结果摘要",workOrder:"WO-H49-CLI-001",fictional:true},
    sourceRefs:[{type:"ticket",id:"WO-H49-CLI-001",label:"虚构工单",version:"v1"}],
    ...over,
  };
}

test("CLI 一次一进程完成同一虚构工单：入队、去重、跨进程恢复、读回复盘引用",async()=>{
  const dir=await tempDir("h49-cli-happy-");
  const configPath=path.join(dir,"queue.config.json");
  const inputPath=path.join(dir,"event.json");
  await fs.writeFile(path.join(dir,"queue.key"),KEY,"utf8");
  await writeJson(configPath,baseConfig(dir));
  await writeJson(inputPath,cliEvent());

  const pre=run(["preflight","--config",configPath]);
  assert.equal(pre.status,0,pre.stderr);
  assert.equal(pre.json.ok,true);
  assert.equal(pre.json.checks.keyResolved,true);

  const enq=run(["enqueue","--config",configPath,"--input",inputPath]);
  assert.equal(enq.status,0,enq.stderr);
  assert.equal(enq.json.result.status,"queued");
  assert.equal(enq.json.result.businessKey,"execution-event|E-cli-0001");

  // 同一进程外重复入队：业务键幂等，不产生第二条待回传。
  const dup=run(["enqueue","--config",configPath,"--input",inputPath]);
  assert.equal(dup.json.result.status,"duplicate");

  const pending=run(["pending","--config",configPath]);
  assert.equal(pending.json.count,1);
  assert.equal(pending.json.items[0].businessKey,"execution-event|E-cli-0001");
  assert.equal(pending.json.items[0].actorSeat,"09");
  assert.ok(!("operation" in pending.json.items[0]),"pending 输出不得回带明文 operation");

  const rawPending=await fs.readFile(path.join(dir,"pending.json"),"utf8");
  for(const leak of ["E-cli-0001","WO-H49-CLI-001","虚构工单","h49-cli-test-key"]){
    assert.ok(!rawPending.includes(leak),`待回传落盘不得含明文：${leak}`);
  }

  // 模拟平台已写但读回未确认：须保留待回传且不盲确认。
  const dropConfig=baseConfig(dir,{dropEventReadbacks:2});
  await writeJson(configPath,dropConfig);
  const badFlush=run(["flush","--config",configPath]);
  assert.equal(badFlush.status,0,badFlush.stderr);
  assert.equal(badFlush.json.report.confirmed,0);
  assert.equal(badFlush.json.report.retried,1);
  let rows=JSON.parse(await fs.readFile(path.join(dir,"platform-store.json"),"utf8"));
  assert.equal(rows.filter(r=>r.kind==="event"&&r.idemKey==="E-cli-0001").length,1,"平台侧只应有一条事件");
  assert.equal((run(["pending","--config",configPath])).json.count,1,"已写未确认必须保留待回传");

  // 新进程恢复：先按业务键读回已写记录，确认修订后仅一条。
  await writeJson(configPath,baseConfig(dir));
  const goodFlush=run(["flush","--config",configPath]);
  assert.equal(goodFlush.json.report.confirmed,1);
  assert.equal(goodFlush.json.report.status,"ok");
  rows=JSON.parse(await fs.readFile(path.join(dir,"platform-store.json"),"utf8"));
  const events=rows.filter(r=>r.kind==="event"&&r.idemKey==="E-cli-0001");
  assert.equal(events.length,1);
  assert.equal(events[0].revision,1);

  // 读回结果可作为复盘引用证据：返回正式存储记录。
  const rb=run(["readback","--config",configPath,"--kind","event","--key","E-cli-0001"]);
  assert.equal(rb.json.found,true);
  assert.equal(rb.json.record.revision,1);
  assert.equal(rb.json.record.data.payload.workOrder,"WO-H49-CLI-001");
  assert.equal((run(["pending","--config",configPath])).json.count,0);
});

test("CLI 受信条件不齐明确阻断；测试身份与无证据输入拒绝",async()=>{
  const dir=await tempDir("h49-cli-block-");
  const configPath=path.join(dir,"queue.config.json");
  const inputPath=path.join(dir,"event.json");
  await fs.writeFile(path.join(dir,"queue.key"),KEY,"utf8");
  await writeJson(inputPath,cliEvent({eventId:"E-cli-block"}));

  // 缺 keyFile/keyEnv：阻断，不从命令行传密钥。
  await writeJson(configPath,baseConfig(dir,{keyFile:undefined,keyEnv:undefined}));
  const noKey=run(["enqueue","--config",configPath,"--input",inputPath]);
  assert.equal(noKey.status,2);
  assert.equal(noKey.json.blocked,true);
  assert.match(noKey.json.reason,/keyFile 或 keyEnv/);

  // 内联 key：阻断。
  await writeJson(configPath,{...baseConfig(dir),key:KEY});
  const inline=run(["preflight","--config",configPath]);
  assert.equal(inline.status,2);
  assert.match(inline.json.reason,/不得内联 key/);

  // 非隔离 flush：阻断，不伪造授权/存储。
  await writeJson(configPath,baseConfig(dir,{isolated:false,authorizeMode:"real-missing"}));
  const flushBlocked=run(["flush","--config",configPath]);
  assert.equal(flushBlocked.status,2);
  assert.match(flushBlocked.json.reason,/受信隔离配置|授权源/);

  // allowTestFixture 关闭时测试身份不得冒充真实业务身份。
  await writeJson(configPath,baseConfig(dir,{allowTestFixture:false}));
  const fixture=run(["enqueue","--config",configPath,"--input",inputPath]);
  assert.equal(fixture.status,0);
  assert.equal(fixture.json.result.status,"rejected");
  assert.match(fixture.json.result.reason,/测试身份/);

  // 空 sourceRefs：无证据假成功必拒。
  await writeJson(inputPath,cliEvent({eventId:"E-cli-noevidence",sourceRefs:[]}));
  await writeJson(configPath,baseConfig(dir));
  const noEvidence=run(["enqueue","--config",configPath,"--input",inputPath]);
  assert.equal(noEvidence.json.result.status,"rejected");
  assert.match(noEvidence.json.result.reason,/证据/);
});

test("CLI 平台存储区分不存在/损坏，待回传不丢，恢复去重，并发补传不丢事件",async()=>{
  const dir=await tempDir("h49-cli-store-");
  const configPath=path.join(dir,"queue.config.json");
  const inputPath=path.join(dir,"event.json");
  const storeFile=path.join(dir,"platform-store.json");
  await fs.writeFile(path.join(dir,"queue.key"),KEY,"utf8");
  await writeJson(configPath,baseConfig(dir));

  const enqueueId=async(eventId)=>{
    await writeJson(inputPath,cliEvent({eventId,payload:{summary:`虚构事件 ${eventId}`,workOrder:`WO-${eventId}`,fictional:true}}));
    const r=run(["enqueue","--config",configPath,"--input",inputPath]);
    assert.equal(r.status,0,r.stderr);
    assert.equal(r.json.result.status,"queued",JSON.stringify(r.json));
  };
  const flush=()=>{
    const r=run(["flush","--config",configPath]);
    assert.equal(r.status,0,r.stderr);
    return r.json.report;
  };
  const pendingCount=()=>{
    const r=run(["pending","--config",configPath]);
    assert.equal(r.status,0,r.stderr);
    return r.json.count;
  };
  const readRows=async()=>JSON.parse(await fs.readFile(storeFile,"utf8"));
  const runAsync=(args)=>new Promise(resolve=>{
    const c=spawn(process.execPath,[CLI,...args],{env:process.env});
    let stdout="",stderr="";
    c.stdout.on("data",d=>stdout+=d);c.stderr.on("data",d=>stderr+=d);
    c.on("close",status=>resolve({status,stdout,stderr}));
  });

  // 1) storeFile 不存在=空库：两条不同事件可补传，不把 ENOENT 当损坏。
  await enqueueId("E-store-miss-1");
  await enqueueId("E-store-miss-2");
  let report=flush();
  assert.equal(report.confirmed,2);
  assert.equal(pendingCount(),0);
  let rows=await readRows();
  assert.equal(rows.filter(r=>r.kind==="event").length,2);

  // 2) 损坏文件不得被当空库覆写：flush 阻断/保留，readback 明确报错，待回传不丢。
  await enqueueId("E-store-corrupt-1");
  await enqueueId("E-store-corrupt-2");
  const validRows=await fs.readFile(storeFile,"utf8");
  await fs.writeFile(storeFile,"{not-json","utf8");
  const badFlush=run(["flush","--config",configPath]);
  assert.equal(badFlush.status,2);
  assert.equal(badFlush.json.blocked,true);
  assert.match(badFlush.json.reason,/不可读|损坏/);
  assert.equal(await fs.readFile(storeFile,"utf8"),"{not-json","损坏文件不得被覆写");
  assert.equal(pendingCount(),2,"损坏期间待回传必须保留");
  const rb=run(["readback","--config",configPath,"--kind","event","--key","E-store-corrupt-1"]);
  assert.equal(rb.status,2);
  assert.equal(rb.json.blocked,true);
  assert.match(rb.json.reason,/不可读|损坏/);

  // 3) 恢复有效存储后补传：新事件写入且旧事件仍在，随后同键重放只去重不重复写。
  await fs.writeFile(storeFile,validRows,"utf8");
  report=flush();
  assert.equal(report.confirmed,2);
  assert.equal(pendingCount(),0);
  rows=await readRows();
  assert.equal(rows.filter(r=>r.kind==="event").length,4,"恢复后不得丢失旧事件或新事件");
  // 待回传确认后移除，同事件再次入队会形成新待回传；平台按业务键读回/写入去重，仍只落一条。
  const dupInput=path.join(dir,"event-dup.json");
  await writeJson(dupInput,cliEvent({eventId:"E-store-corrupt-1",payload:{summary:"虚构事件 E-store-corrupt-1",workOrder:"WO-E-store-corrupt-1",fictional:true}}));
  const dup=run(["enqueue","--config",configPath,"--input",dupInput]);
  assert.equal(dup.json.result.status,"queued");
  report=flush();
  assert.equal(report.confirmed,1);
  rows=await readRows();
  const corruptRows=rows.filter(r=>r.idemKey==="E-store-corrupt-1");
  assert.equal(corruptRows.length,1,"恢复后同业务键仍唯一");
  assert.equal(corruptRows[0].revision,1,"恢复后重放不得产生第二修订");

  // 4) 两个独立进程并发 flush 两条不同事件：flush.lock 串行，平台行不丢不重。
  await enqueueId("E-store-conc-1");
  await enqueueId("E-store-conc-2");
  const [f1,f2]=await Promise.all([
    runAsync(["flush","--config",configPath]),
    runAsync(["flush","--config",configPath]),
  ]);
  assert.equal(f1.status,0,f1.stderr);assert.equal(f2.status,0,f2.stderr);
  rows=await readRows();
  const concRows=rows.filter(r=>r.kind==="event"&&["E-store-conc-1","E-store-conc-2"].includes(r.idemKey));
  assert.equal(concRows.length,2,"并发补传不得丢事件");
  assert.ok(concRows.every(r=>r.revision===1),"并发补传不得产生重复修订");
  assert.equal(pendingCount(),0);
});
