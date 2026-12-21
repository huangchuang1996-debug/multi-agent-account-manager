import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-hive-daemon";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

function memIO(){
  const files=new Map();
  const logs=[];
  return {
    files,logs,
    read:f=>files.get(f)??null,
    append(f,t){files.set(f,(files.get(f)??"")+t);},
    write(f,t){files.set(f,t);},
    rename(a,b){if(files.has(a)){files.set(b,files.get(a));files.delete(a);}},
    exists:f=>files.has(f)||[...files.keys()].some(k=>k.startsWith(f.replace(/\/$/,"")+"/")),
    mkdir(){},
    readdir(d){const prefix=d.replace(/\/$/,"")+"/";return [...files.keys()].filter(k=>k.startsWith(prefix)).map(k=>k.slice(prefix.length)).filter(k=>!k.includes("/"));},
    unlink(f){files.delete(f);},
    _now:1000,
    now(){return this._now;},
    log(m){logs.push(m);},
  };
}
function memSink(){const written=[];return {written,async write(rec){written.push(rec);return {ok:true};},async listKeys(){return written.map(w=>w.idemKey);}};}

test("启动恢复:hydrate+restore后滞留指令补写,心跳含最后成功时间",async()=>{
  const io=memIO();const sink=memSink();
  // 预置:崩溃残留一条滞留(直接写outbox文件)
  io.mkdir("d/outbox");
  io.write("d/outbox/outbox.jsonl",JSON.stringify({idemKey:"D-t|decision|1",decisionId:"D-t",kind:"decision",payload:{},at:1})+"\n");
  const handle=await p.daemonStart({sink,io,dir:"d",heartbeatMs:50});
  await new Promise(r=>setTimeout(r,80));
  handle.stop();
  assert.equal(handle.restored,1,"restore重建1条");
  assert.equal(handle.hydrated,true);
  assert.ok(sink.written.some(w=>w.idemKey==="D-t|decision|1"),"滞留补写到sink");
  const hb=JSON.parse(io.files.get("d/logs/heartbeat.json"));
  assert.ok("lastSuccessAt" in hb,"心跳含最后成功时间字段");
});

test("指令文件处理:合法指令emit后删除,坏指令留存记日志不阻塞后续",async()=>{
  const io=memIO();const sink=memSink();
  io.mkdir("d/commands");
  io.write("d/commands/a.cmd.json",JSON.stringify({decisionId:"D-x",kind:"dispatch",payload:{assignee:"m02"},at:5}));
  io.write("d/commands/b.cmd.json","{坏json");
  io.write("d/commands/c.cmd.json",JSON.stringify({decisionId:"D-x",kind:"delivery",payload:{},at:6}));
  const handle=await p.daemonStart({sink,io,dir:"d",heartbeatMs:40});
  await new Promise(r=>setTimeout(r,60));
  handle.stop();
  assert.ok(sink.written.some(w=>w.kind==="dispatch"),"a指令已emit");
  assert.ok(sink.written.some(w=>w.kind==="delivery"),"c指令已emit(坏指令不阻塞)");
  assert.equal(io.files.has("d/commands/a.cmd.json"),false,"成功指令已删");
  assert.equal(io.files.has("d/commands/b.cmd.json"),true,"坏指令留存待人工");
  assert.ok(io.logs.some(l=>l.includes("b.cmd.json")),"失败记日志");
});

test("幂等重放:同一指令文件内容两次投递,事件键相同sink只记一次(bridge去重)",async()=>{
  const io=memIO();const sink=memSink();
  io.mkdir("d/commands");
  const cmd=JSON.stringify({decisionId:"D-dup",kind:"decision",payload:{},at:7});
  io.write("d/commands/dup.cmd.json",cmd);
  const h1=await p.daemonStart({sink,io,dir:"d",heartbeatMs:30});
  await new Promise(r=>setTimeout(r,50));
  h1.stop();
  const n1=sink.written.length;
  // 第二实例重放同一指令(模拟恢复期间指令重投)
  io.write("d/commands/dup2.cmd.json",cmd);
  const h2=await p.daemonStart({sink,io,dir:"d",heartbeatMs:30});
  await new Promise(r=>setTimeout(r,50));
  h2.stop();
  assert.equal(sink.written.length,n1,"重放零新增——同decisionId+kind+at幂等键去重");
});

test("BOM容错:带\\uFEFF前缀的指令文件正常解析(Windows实测暴露)",async()=>{
  const io=memIO();const sink=memSink();
  io.mkdir("d/commands");
  io.write("d/commands/bom.cmd.json","﻿"+JSON.stringify({decisionId:"D-bom",kind:"decision",payload:{},at:9}));
  const h=await p.daemonStart({sink,io,dir:"d",heartbeatMs:30});
  await new Promise(r=>setTimeout(r,50));
  h.stop();
  assert.ok(sink.written.some(w=>w.decisionId==="D-bom"),"BOM指令已处理");
  assert.equal(io.files.has("d/commands/bom.cmd.json"),false,"已删");
});
