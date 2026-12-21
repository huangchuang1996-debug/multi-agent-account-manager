import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// 重启后重放去重(五店机实测暴露):file sink须实现listKeys,否则hydrate空、重放双写
const result=await build({stdin:{contents:'export * from "./src/prism-hive-daemon";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

function memIO(){
  const files=new Map();const logs=[];
  return {files,logs,
    read:f=>files.get(f)??null,
    append(f,t){files.set(f,(files.get(f)??"")+t);},
    write(f,t){files.set(f,t);},
    rename(a,b){if(files.has(a)){files.set(b,files.get(a));files.delete(a);}},
    exists:f=>files.has(f),
    mkdir(){},
    readdir(d){const prefix=d.replace(/\/$/,"")+"/";return [...files.keys()].filter(k=>k.startsWith(prefix)).map(k=>k.slice(prefix.length)).filter(k=>!k.includes("/"));},
    unlink(f){files.delete(f);},
    _now:1000,now(){return this._now;},
    log(m){logs.push(m);},
  };
}
// file sink仿真:append ndjson + listKeys从文件解析(修复后entry的形态)
function fileSinkSim(io,path){
  return {
    async write(rec){io.append(path,JSON.stringify(rec)+"\n");return {ok:true};},
    async listKeys(){
      const txt=io.read(path)??"";
      return txt.split("\n").filter(Boolean).map(l=>{try{return JSON.parse(l).idemKey;}catch{return null;}}).filter(Boolean);
    },
  };
}

test("重启后重放同键指令不双写(file sink+listKeys)",async()=>{
  const io=memIO();
  const sinkPath="d/outbox/sink.ndjson";
  // 第一轮:daemon处理D-dup
  io.mkdir("d/commands");
  io.write("d/commands/first.cmd.json",JSON.stringify({decisionId:"D-dup",kind:"dispatch",payload:{},at:42}));
  const sink1=fileSinkSim(io,sinkPath);
  const h1=await p.daemonStart({sink:sink1,io,dir:"d",heartbeatMs:30});
  await new Promise(r=>setTimeout(r,50));
  h1.stop();
  const lines1=(io.read(sinkPath)??"").split("\n").filter(Boolean);
  assert.equal(lines1.filter(l=>l.includes("D-dup")).length,1,"第一轮写入1条");
  // 模拟崩溃重启:全新bridge(内存清零),重投同键指令
  io.write("d/commands/replay.cmd.json",JSON.stringify({decisionId:"D-dup",kind:"dispatch",payload:{},at:42}));
  const sink2=fileSinkSim(io,sinkPath);
  const h2=await p.daemonStart({sink:sink2,io,dir:"d",heartbeatMs:30});
  await new Promise(r=>setTimeout(r,60));
  h2.stop();
  const lines2=(io.read(sinkPath)??"").split("\n").filter(Boolean);
  assert.equal(lines2.filter(l=>l.includes("D-dup")).length,1,"重启后重放不得双写——hydrate经listKeys防重");
});
