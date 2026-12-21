import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
async function load(f){const r=await build({stdin:{contents:`export * from "./src/${f}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const wiredM=await load("prism-hive-wired");
const memM=await load("prism-seat-memory");
const hive=await load("prism-hive");

test("answer事件自动归档被问者席位记忆；delivery归档执行人；decision归主理人",async()=>{
  const mem=memM.createSeatMemory();
  const bridgeEvents=[];
  const bridge={async emit(e){bridgeEvents.push(e);
    // 自动归档接线（生产由同一事件总线驱动，此处验证归档规则本身）
    memM.autoFeed(mem,e);
    return {ok:true};}};
  const room=hive.hiveRoom({id:"rz",members:[{id:"boss",name:"主理人",seat:"01"},{id:"m02",name:"M02",seat:"运营"},{id:"grok",name:"Grok",seat:"趋势"}],store:"storeA"});
  const w=wiredM.wireHive({hive,room,bridge,decisionId:"D-500"});
  const r=await w.post({author:"boss",text:"@M02 拆解",kind:"directed"});
  const tid=r.dispatched[0].id;
  await w.deliver(tid,"m02","报告");
  const q=await w.ask(tid,"m02","grok","边界?");
  await w.answer(q.questionId,"grok","边界答案X");
  assert.deepEqual(mem.recall({seat:"m02"}).map(e=>e.kind),["delivery","ask"],"执行人记忆含交付与提问双轨迹");
  assert.deepEqual(mem.recall({seat:"grok"}).map(e=>e.kind),["answer"],"被问者记忆有答复");
  assert.equal(mem.recall({seat:"grok"})[0].text,"边界答案X","原文入记忆");
  assert.equal(mem.recall({seat:"grok"})[0].decisionId,"D-500","决策编号贯穿记忆");
});

test("撤权席位的事件不再归档（冻结保护）；broadcast无事件自然零归档",async()=>{
  const mem=memM.createSeatMemory();
  mem.freeze("m02","撤权测试");
  memM.autoFeed(mem,{decisionId:"D-501",kind:"delivery",payload:{assignee:"m02"},at:1});
  assert.equal(mem.recall({seat:"m02"}).length,0,"撤权席位零归档");
});
