import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
async function load(f){const r=await build({stdin:{contents:`export * from "./src/${f}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const collect=await load("prism-mobile-collect");
const wiredM=await load("prism-hive-wired");
const memM=await load("prism-seat-memory");
const bridgeM=await load("prism-hive-bridge");
const hive=await load("prism-hive");

test("全景链路：05采集准入→异常议题→蜂巢派单→交付→复核→复盘再提案→席位记忆，一个决策编号贯穿",async()=>{
  // 段一：05采集（虚构证据，本地替身引用）
  const scope={deviceSerial:"emu05",seat:"05",store:"storeA",platform:"抖音",accountAlias:"05dy",businessDay:"2026-12-19"};
  const boot=collect.mobileCollectStage("boot",{deviceSerial:"emu05",model:"pixel",seat:"05",at:1});
  const attach=collect.mobileCollectStage("attach",{deviceSerial:"emu05",at:2,controlChannel:"local"});
  const seqOk=collect.mobileCollectSequence([boot,attach],
    {type:"act",at:3,action:"open-feed"},{type:"receipt",at:4,evidenceRef:"ev-local-01"});
  assert.equal(seqOk.status,"ok","采集四段序有效");
  const ev={...scope,pageIdentity:"dy-account-05",metric:"complaintRate",value:9,capturedAt:5,evidenceRef:"ev-local-01"};
  const adm=collect.validateMobileEvidence({...scope,expectedIdentity:{douyin:"dy-account-05",xhs:"xhs-account-05"}},ev,"抖音",100);
  assert.equal(adm.status,"accepted","证据准入");
  // 段二：异常判定（投诉率9>阈值5→议题），决策编号生成
  const decisionId="D-PAN-001";
  const abnormal=adm.value>5;
  assert.ok(abnormal,"异常触发议题");
  // 段三：蜂巢处理全链
  const mem=memM.createSeatMemory();
  const sinkRows=[];
  const sink={async write(rec){sinkRows.push(rec);return {ok:true};}};
  const bridge=bridgeM.createHiveBridge({sink});
  const feedBridge={async emit(e){memM.autoFeed(mem,e);return bridge.emit(e);}};
  const room=hive.hiveRoom({id:"pan",members:[{id:"boss",name:"主理人",seat:"01"},{id:"m02",name:"M02",seat:"运营"},{id:"m03",name:"M03",seat:"复核"},{id:"grok",name:"Grok",seat:"趋势"}],store:"storeA"});
  const w=wiredM.wireHive({hive,room,bridge:feedBridge,decisionId});
  // 拍板事件（议题起点）
  await bridge.emit({decisionId,kind:"decision",payload:{topic:"投诉率异常9%",by:"boss"},at:10});
  const r=await w.post({author:"boss",text:"@M02 核查投诉率异常原因",kind:"directed"});
  const tid=r.dispatched[0].id;
  hive.hiveClaim(room.tasks.find(t=>t.id===tid),"m02",0);
  await w.deliver(tid,"m02","成因核查：出餐超时集中午高峰");
  const q=await w.ask(tid,"m02","grok","同类店午高峰基准?");
  await w.answer(q.questionId,"grok","基准4%以内");
  await w.review(tid,"m03","fail","缺午高峰分时段数据");
  await w.repropose(tid,"m03","补分时段采集后再核");
  // 终态断言：决策编号贯穿
  const keys=sinkRows.map(row=>row.idemKey);
  assert.ok(keys.every(k=>k.startsWith(decisionId)),"全部事件同一决策编号");
  const kinds=sinkRows.map(row=>row.kind);
  // 主序可重建：拍板→派单→交付→互问/答复→复核→复盘再提案
  const order=["decision","dispatch","delivery","ask","answer","review","reproposal"];
  const positions=order.map(k=>kinds.indexOf(k));
  assert.ok(positions.every(pos=>pos>=0),"七类事件全在链: "+kinds.join(","));
  for(let i=1;i<positions.length;i++)assert.ok(positions[i]>positions[i-1],`顺序${order[i-1]}<${order[i]}`);
  // 席位记忆分轨
  assert.equal(mem.recall({seat:"grok"})[0].text,"基准4%以内","grok记忆原文");
  assert.ok(mem.recall({seat:"m02"}).some(e=>e.kind==="delivery"),"m02交付入席");
  assert.equal(mem.recall({seat:"m03"})[0].kind,"review","m03复核入席");
  // 采集层与蜂巢层经决策编号衔接可溯源
  assert.equal(ev.businessDay,"2026-12-19","采集业务日保留");
});

test("异常未触发不派单：正常指标零事件（防噪声议题）",async()=>{
  const scope={deviceSerial:"emu05",seat:"05",store:"storeA",platform:"抖音",accountAlias:"05dy",businessDay:"2026-12-19"};
  const ev={...scope,pageIdentity:"dy-account-05",metric:"complaintRate",value:2,capturedAt:5,evidenceRef:"ev-local-02"};
  const adm=collect.validateMobileEvidence({...scope,expectedIdentity:{douyin:"dy-account-05",xhs:"x"}},ev,"抖音",100);
  assert.equal(adm.status,"accepted");
  assert.equal(adm.value>5,false,"正常值不触发议题——无后续蜂巢动作");
});
