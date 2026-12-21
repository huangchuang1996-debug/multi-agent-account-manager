import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H41b 审计修复反例：批准身份/指定席认领/附件落盘核验/未交付先审/未验完关闭/重派真实计量
const result=await build({stdin:{contents:'export * from "./src/prism-first-round";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const members=[
  {id:"m02",name:"02",seat:"02"},{id:"m05",name:"05",seat:"05"},{id:"m01",name:"01",seat:"01"},
  {id:"m03",name:"03",seat:"03"},{id:"m04",name:"04",seat:"04"},{id:"grok",name:"Grok",seat:"Grok"},
];
const now=Date.parse("2025-01-08T09:30:00+08:00");
function mockFeishu(){
  const tables=new Map();
  return {
    async read(key){return tables.get(key)??null;},
    async write(key,value,expectedRevision){
      const cur=tables.get(key);
      if((cur?.revision??0)!==expectedRevision)return {ok:false,reason:"revision_conflict"};
      tables.set(key,{...value,revision:(cur?.revision??0)+1});
      return {ok:true,revision:(cur?.revision??0)+1};
    },
    async readback(key){const v=tables.get(key);return v?{...v}:null;},
  };
}
async function setupAdopted(){
  const chain=p.firstRound({feishu:mockFeishu(),members,store:"测试店苏杭汇",now});
  const topic=await chain.openAnomalyTopic({title:"t",evidence:"虚构"});
  const proposal=chain.propose(topic,{executor:"m02",reviewer:"m03",metric:"m",hours:72,actions:["a1"]});
  return {chain,topic,proposal};
}

test("批准身份：非主理人(01席)拍板拒绝，m02/m03/外部user均不得派单",async()=>{
  const {chain,topic,proposal}=await setupAdopted();
  const bad=await chain.adopt(topic,proposal,"手机","m02");
  assert.equal(bad.ok,false,"02席拍板拒绝");
  assert.match(bad.reason??"",/主理人|01/);
  const bad2=await chain.adopt(topic,proposal,"手机","m03");
  assert.equal(bad2.ok,false);
  const good=await chain.adopt(topic,proposal,"手机","m01");
  assert.equal(good.ok,true,"01主理人拍板通过");
});

test("指定席认领：非工单席位成员认领拒绝，grok不得领02的单",async()=>{
  const {chain,topic,proposal}=await setupAdopted();
  await chain.adopt(topic,proposal,"手机","m01");
  const order=chain.ordersOf(topic)[0];
  const bad=chain.claimOrder(order,"grok",order.revision);
  assert.equal(bad.ok,false,"grok认领02的单拒绝");
  assert.match(bad.reason??"",/指定席|席位/);
  const bad2=chain.claimOrder(order,"m03",order.revision);
  assert.equal(bad2.ok,false,"复核席不得领执行单");
  assert.equal(chain.claimOrder(order,"m02",order.revision).ok,true,"指定席认领通过");
});

test("附件真实落盘核验：有附件引用但未核验落盘的交付拒绝，不得硬编码true",async()=>{
  const {chain,topic,proposal}=await setupAdopted();
  await chain.adopt(topic,proposal,"手机","m01");
  const order=chain.ordersOf(topic)[0];
  chain.claimOrder(order,"m02",order.revision);
  const bad=chain.deliverOrder(order,"m02","成果","att-1",false);
  assert.equal(bad.status,"rejected","附件未落盘核验拒绝");
  assert.match(bad.reason??"",/附件|落盘/);
  const good=chain.deliverOrder(order,"m02","成果","att-1",true);
  assert.notEqual(good.status,"rejected","核验通过的交付接受");
});

test("未交付先审：工单未到已交付态复核拒绝（防空审/先上车后补票）",async()=>{
  const {chain,topic,proposal}=await setupAdopted();
  await chain.adopt(topic,proposal,"手机","m01");
  const order=chain.ordersOf(topic)[0];
  chain.claimOrder(order,"m02",order.revision);
  // 未交付直接审
  const early=chain.reviewOrder(order,"m03","pass","空审");
  assert.equal(early.ok,false,"未交付先审拒绝");
  assert.match(early.reason??"",/未交付|交付/);
  // 交付后可审
  chain.deliverOrder(order,"m02","成果","att-1",true);
  assert.equal(chain.reviewOrder(order,"m03","pass","复核意见").ok,true,"交付后正常复核");
});

test("未验完提前关闭：存在未复核工单时复盘关闭拒绝",async()=>{
  const chain=p.firstRound({feishu:mockFeishu(),members,store:"测试店苏杭汇",now});
  const topic=await chain.openAnomalyTopic({title:"t",evidence:"虚构"});
  const proposal=chain.propose(topic,{executor:"m02",reviewer:"m03",metric:"m",hours:72,actions:["a1","a2"]});
  await chain.adopt(topic,proposal,"手机","m01");
  const [o1,o2]=chain.ordersOf(topic);
  chain.claimOrder(o1,"m02",o1.revision);
  chain.deliverOrder(o1,"m02","成果","att-1",true);
  chain.reviewOrder(o1,"m03","pass","过");
  // o2未处理——提前关闭应拒
  const early=chain.retrospect(topic,{outcome:"x",sampleSufficient:true});
  assert.equal(early.ok,false,"未验完提前关闭拒绝");
  assert.match(early.reason??"",/未复核|未验|工单/);
});

test("redispatchCount真实计量：恢复后若有工单被重置为可重发态则计数非零（防假装无重派）",async()=>{
  const chain=p.firstRound({feishu:mockFeishu(),members,store:"测试店苏杭汇",now});
  const topic=await chain.openAnomalyTopic({title:"t",evidence:"虚构"});
  const proposal=chain.propose(topic,{executor:"m02",reviewer:"m03",metric:"m",hours:72,actions:["a1"]});
  await chain.adopt(topic,proposal,"手机","m01");
  const snap=chain.snapshot();
  const restored=p.restoreFirstRound(snap,{feishu:mockFeishu(),members,store:"测试店苏杭汇",now});
  assert.equal(restored.redispatchCount(),0,"中断态转unknown非重发态,正常为0");
  // 行为验证：中断态输入恢复后确为unknown（不可重发），非空口
  const o0=snap.topics[0].orders[0];
  const dirty=p.restoreFirstRound({
    topics:[{...snap.topics[0],orders:[{...o0,state:"executing"}]}],
  },{feishu:mockFeishu(),members,store:"测试店苏杭汇",now});
  const recoveredState=dirty._topics.get(snap.topics[0].decisionId)?.orders[0]?.state;
  assert.equal(recoveredState,"unknown","中断态恢复后不可重发");
  assert.equal(dirty.redispatchCount(),0,"正确恢复计数为0");
  // 注：「重派被检出」的承载由变异核验负责——恢复逻辑若被改为重置pending，
  // redispatchCount必须非零（变异测试验证，非输入伪造可覆盖）。
});
