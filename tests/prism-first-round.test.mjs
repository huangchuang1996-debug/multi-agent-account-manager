import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H4 第一轮最小实演集成：虚构单店日报→讨论→一次拍板→席位领单→交付回读→03复核→复盘再提案
// 全链一个决策编号贯穿；手机/Mac 离线恢复不重复。
const result=await build({stdin:{contents:'export * from "./src/prism-hive";export * from "./src/prism-bot-delivery";export * from "./src/prism-feishu-store";export * from "./src/prism-first-round";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const members=[
  {id:"m02",name:"02",seat:"02"},{id:"m05",name:"05",seat:"05"},{id:"m01",name:"01",seat:"01"},
  {id:"m03",name:"03",seat:"03"},{id:"m04",name:"04",seat:"04"},{id:"grok",name:"Grok",seat:"Grok"},
  {id:"m06",name:"06",seat:"06"},
];
const now=Date.parse("2025-01-08T09:30:00+08:00");

function mockFeishu(){
  const tables=new Map();
  return {
    tables,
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

test("第一轮全链：一个决策编号贯穿发现到复盘再提案",async()=>{
  const feishu=mockFeishu();
  const chain=p.firstRound({feishu,members,store:"测试店苏杭汇",now});
  // 1) 02 写入虚构日报（受控流程，六元组）
  const write=await chain.writeDailyRow({platform:"douyin-laike",accountAlias:"shh-dy",businessDay:"2025-01-07",
    metrics:{visitors:230,exposure:3100},evidenceStore:"测试店苏杭汇"});
  assert.equal(write.status,"written");
  assert.equal(write.decisionScope,null,"写日报不产生决策");
  // 2) 异常卡→讨论：点名 05 与 Grok 并行独立提案
  const topic=await chain.openAnomalyTopic({title:"商品访问下降且五星评价反复出现排队久",evidence:"虚构样例"});
  assert.ok(topic.decisionId,"决策编号在议题创建时分配");
  const wake=chain.postToTopic(topic,"@05 对照本地市场，@Grok 找公开反例","user");
  assert.deepEqual(wake.sort(),["grok","m05"].sort());
  // 并行独立：未交前互不可见
  assert.equal(chain.topicVisibility(topic,"m05").length,0);
  chain.submitToTopic(topic,"grok","公开反例：同城三家同类店均因排队流失（虚构出处 ex-1）");
  assert.equal(chain.topicVisibility(topic,"m05").length,0,"05 未交仍不可见");
  chain.submitToTopic(topic,"m05","本地对照：本店午高峰等位超 25 分钟（虚构）");
  assert.equal(chain.topicVisibility(topic,"m05").length,1);
  // 3) 一次拍板：手机端点采纳，跨端重放与双击只生成一组工单
  const proposal=chain.propose(topic,{executor:"m02",reviewer:"m03",metric:"排队相关差评占比",hours:72,actions:["到店提示优化","等位告知"]});
  assert.equal(proposal.reviewer,"m03");
  const adopt1=await chain.adopt(topic,proposal,"手机-主理人","m01");
  assert.equal(adopt1.ok,true);
  assert.equal(adopt1.workOrders.length,2,"两个动作各一张工单");
  const adopt2=await chain.adopt(topic,proposal,"Mac-主理人","m01");
  assert.equal(adopt2.ok,false,"跨端重放拒绝");
  const adopt3=await chain.adopt(topic,proposal,"手机-主理人","m01");
  assert.equal(adopt3.ok,false,"双击重放拒绝");
  assert.equal(chain.countOrders(topic),2,"仍只有一组工单");
  // 4) 席位领单→交付回读（唯一标记）
  const order=chain.ordersOf(topic)[0];
  assert.equal(chain.claimOrder(order,"m02",order.revision).ok,true);
  const receipt=chain.deliverOrder(order,"m02","到店提示已上线（虚构链接 feishu-test://doc-1）","att-1",true);
  assert.equal(receipt.status,"accepted");
  // 5) 03 独立复核：执行人自审拒绝
  assert.equal(chain.reviewOrder(order,"m02","pass","x").ok,false,"执行人不得自审");
  const rv=chain.reviewOrder(order,"m03","pass"," evidence 虚构复核通过");
  assert.equal(rv.ok,true);
  // 6) 复盘→下一轮建议
  // 第二张工单也需验完方可复盘（H41b 未验完提前关闭拒绝）
  const order2=chain.ordersOf(topic)[1];
  chain.claimOrder(order2,"m02",order2.revision);
  chain.deliverOrder(order2,"m02","等位告知已上线（虚构）","att-2",true);
  chain.reviewOrder(order2,"m03","pass","复核通过");
  const retro=chain.retrospect(topic,{outcome:"排队差评占比 12%→7%（虚构观察）",sampleSufficient:true});
  assert.equal(retro.ok,true,"验完后复盘放行");
  assert.equal(retro.nextProposal.independentId,true,"新建议独立编号不反复出现");
  assert.notEqual(retro.nextProposal.id,topic.decisionId);
  assert.equal(chain.topicState(topic),"closed","原任务退出待办");
});

test("离线恢复：手机离线+Mac 关闭+调度重启后无重复派单无重复工单",async()=>{
  const feishu=mockFeishu();
  const chain=p.firstRound({feishu,members,store:"测试店苏杭汇",now});
  await chain.writeDailyRow({platform:"douyin-laike",accountAlias:"shh-dy",businessDay:"2025-01-07",
    metrics:{visitors:230},evidenceStore:"测试店苏杭汇"});
  const topic=await chain.openAnomalyTopic({title:"x",evidence:"虚构"});
  chain.postToTopic(topic,"@05 对照","user");
  chain.submitToTopic(topic,"m05","对照（虚构）");
  chain.submitToTopic(topic,"grok","反例（虚构）");
  const proposal=chain.propose(topic,{executor:"m02",reviewer:"m03",metric:"x",hours:72,actions:["a1","a2"]});
  await chain.adopt(topic,proposal,"手机","m01");
  // 快照→模拟重启恢复（手机离线、Mac 合盖不影响）
  const snap=chain.snapshot();
  const restored=p.restoreFirstRound(snap,{feishu,members,store:"测试店苏杭汇"});
  assert.equal(restored.countOrders(topic),2,"恢复后工单数不变");
  assert.equal(restored.redispatchCount(),0,"无自动重派");
  const again=await restored.adopt(topic,proposal,"Mac","m01");
  assert.equal(again.ok,false,"恢复后重放仍拒绝");
  // 中断工单转待核不重复执行
  const states=restored.ordersOf(topic).map(o=>o.state);
  assert.ok(states.every(s=>s!=="submitted"),"无悬挂提交态");
});

test("05/Grok 互问挂父任务，03 不可用时待复核不自动判成功",async()=>{
  const feishu=mockFeishu();
  const chain=p.firstRound({feishu,members,store:"测试店苏杭汇",now});
  await chain.writeDailyRow({platform:"douyin-laike",accountAlias:"shh-dy",businessDay:"2025-01-07",metrics:{visitors:1},evidenceStore:"测试店苏杭汇"});
  const topic=await chain.openAnomalyTopic({title:"x",evidence:"虚构"});
  chain.postToTopic(topic,"@05 对照","user");
  chain.submitToTopic(topic,"m05","对照（虚构）");
  const q=chain.askInTopic(topic,"m05","grok","出处原始链接？");
  assert.equal(q.parentId!==undefined,true);
  const ans=chain.answerInTopic(q,"grok","ex-1（虚构）");
  assert.equal(ans.ok,true);
  // 03 不可用：复核缺席时工单停待验收
  chain.postToTopic(topic,"@05 再补一条","user");
  chain.submitToTopic(topic,"grok","补（虚构）");
  const prop2=chain.propose(topic,{executor:"m02",reviewer:null,metric:"x",hours:72,actions:["a1"]});
  const ad=await chain.adopt(topic,prop2,"手机","m01");
  assert.equal(ad.ok,false,"缺独立主审不得拍板派单");
  assert.match(ad.reason,/独立主审|复核/);
});
