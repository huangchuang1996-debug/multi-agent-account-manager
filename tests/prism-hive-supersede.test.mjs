import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-hive";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

test("BotArk supersede：主理人新消息未含执行人时，其未完成任務标superseded且不再期待交付",()=>{
  const t=p.hiveTask({id:"T1",assignee:null,reviewer:"m03",version:0,store:"A",deliverable:"拆解"});
  p.hiveClaim(t,"m05",0);
  const r=p.hiveSupersedeCheck(t,{author:"user",mentions:["m03"],at:2});
  assert.equal(r.superseded,true,"主理人新话未点名m05，其任务被打断");
  assert.equal(t.state,"failed");
  assert.match(t.supersededDetail??"",/打断|superseded/);
});

test("新消息点名含执行人则不打断；执行人自己发言不打断",()=>{
  const t=p.hiveTask({id:"T2",assignee:null,reviewer:"m03",version:0,store:"A",deliverable:"拆解"});
  p.hiveClaim(t,"m05",0);
  const keep=p.hiveSupersedeCheck(t,{author:"user",mentions:["m05","m03"],at:2});
  assert.equal(keep.superseded,false,"点名含执行人，任务存续");
  assert.notEqual(t.state,"failed");
  const self=p.hiveSupersedeCheck(t,{author:"m05",mentions:[],at:3});
  assert.equal(self.superseded,false,"执行人自己发言不构成打断");
});

test("已完成/已撤回任务不受打断影响；superseded任务不得交付",()=>{
  const done=p.hiveTask({id:"T3",assignee:null,reviewer:"m03",version:0,store:"A",deliverable:"x"});
  p.hiveClaim(done,"m05",0);
  p.hiveDeliver(done,"m05","交付物");
  const r=p.hiveSupersedeCheck(done,{author:"user",mentions:["m01"],at:2});
  assert.equal(r.superseded,false,"done不受打断");
  const t=p.hiveTask({id:"T4",assignee:null,reviewer:"m03",version:0,store:"A",deliverable:"x"});
  p.hiveClaim(t,"m05",0);
  p.hiveSupersedeCheck(t,{author:"user",mentions:["m01"],at:2});
  const d=p.hiveDeliver(t,"m05","迟到的交付");
  assert.equal(d.ok,false,"superseded后交付被拒");
});
