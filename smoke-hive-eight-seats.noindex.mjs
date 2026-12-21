// H43 冒烟:八席虚构案例「差评激增处置演练」全链。
// 真实侧:飞书hive话题表写入+原件回读;Grok/Dot双bot验收群真实发声+回读核实sender。
// 模拟侧:蜂巢席位(m01/m02/m03/m05等)内存编排——分列标注,不冒充真实席位。
// 虚构数据,隔离测试base+独立验收群,不写生产、不对客。
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {build} from "esbuild";
const run=promisify(execFile);
const LC="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const TABLE="tblo9YA2MNwyqBLj";
const CHAT="oc_24f1737349d6d95f79a4e9484a677225"; // 独立验收群
const result=await build({stdin:{contents:'export * from "./src/prism-first-round";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

async function larkUser(args){
  const {stdout}=await run(LC,["--profile","cli_aa69fa3d8eb85cf6",...args,"--as","user","--format","json"],{maxBuffer:1<<23});
  const x=JSON.parse(stdout);if(!x.ok)throw new Error("lark user: "+(x.error?.message??"?"));
  return x.data;
}
async function larkBot(profile,args){
  const {stdout,stderr}=await run(LC,["--profile",profile,...args,"--as","bot","--format","json"],{maxBuffer:1<<23});
  const raw=stdout||stderr;
  const x=JSON.parse(raw.slice(raw.indexOf("{")));
  if(!x.ok)throw new Error(`lark bot ${profile}: `+(x.error?.message??x.error?.code??"?"));
  return x.data;
}
const results=[];
const check=(name,ok,detail)=>{results.push({name,ok,detail});console.log(`${ok?"PASS":"FAIL"} ${name}${detail?" —— "+detail:""}`);};

const tag=`E43${Date.now().toString(36).slice(-6)}`;
const store="测试店苏杭汇";
// ---- 蜂巢编排(内存席位,模拟侧) ----
const memRows=new Map();
const memFeishu={
  rows:memRows,
  async read(key){return memRows.get(key)??null;},
  async write(key,value,expectedRevision){
    const cur=memRows.get(key);
    if((cur?.revision??0)!==expectedRevision)return{ok:false,reason:"revision_conflict"};
    memRows.set(key,{...value,revision:(cur?.revision??0)+1});
    return{ok:true,revision:(cur?.revision??0)+1};
  },
  async readback(key){const v=memRows.get(key);return v?{...v}:null;},
};
const SEATS=[
  {id:"m01",seat:"01",name:"主理人"},{id:"m02",seat:"02",name:"运营"},
  {id:"m03",seat:"03",name:"品控复核"},{id:"m05",seat:"05",name:"采集"},
  {id:"grok",seat:"Grok",name:"趋势研究"},{id:"dot",seat:"Dot",name:"视觉"},
];
const chain=p.firstRound({store,now:Date.now(),feishu:memFeishu,members:SEATS});

// 1. 05采集席写虚构日报(差评激增证据)
const daily=await chain.writeDailyRow({platform:"douyin-laike",accountAlias:"shh-dy",businessDay:"2026-12-19",metrics:{visitors:310,exposure:4200,badReviews:17},evidenceStore:"测试店苏杭汇"});
check("05采集席虚构日报(模拟席,内存)",daily.status==="written",`rev=${daily.revision} status=${daily.status}`);

// 2. 开议题+群内多席位讨论(平行round,模拟)
const topic=await chain.openAnomalyTopic({title:`[${tag}]虚构差评激增处置演练`,evidence:"17条虚构差评集中排队体验"});
chain.postToTopic(topic,"@m02 @m03 @grok @dot 差评激增,请运营/复核/趋势/视觉各席就位","m01");
chain.propose(topic,{executor:"m02",reviewer:"m03",metric:"差评率",hours:48,actions:["排队告知话术上线","等位体验补偿方案"]});

// 3. 拍板派单(m01主理人)——核验拍板守卫
const adoptR=await chain.adopt(topic,topic.proposal,`smoke-${tag}`,"m01");
check("拍板派单(m01主理人,模拟席)",adoptR.ok===true&&adoptR.workOrders.length===2,`派单${adoptR.workOrders.length}张`);
// 负例:m02拍板应拒
const topic2=await chain.openAnomalyTopic({title:`[${tag}]负例议题`,evidence:"负例"});
chain.propose(topic2,{executor:"m02",reviewer:"m03",metric:"x",hours:1,actions:["a"]});
const badAdopt=await chain.adopt(topic2,topic2.proposal,`smoke-${tag}`,"m02");
check("拍板守卫负例:m02拍板被拒(模拟席)",badAdopt.ok===false,badAdopt.reason??"");

// 4. 领单→交付→异人复核(核验身份守卫)
const[o1,o2]=topic.orders;
const claimBad=chain.claimOrder(o1,"m03",o1.revision);
check("领单守卫负例:03领02席单被拒",claimBad.ok===false,claimBad.reason??"");
const claim1=chain.claimOrder(o1,"m02",o1.revision);
check("02领单(模拟席)",claim1.ok===true);
const d1=chain.deliverOrder(o1,"m02","排队告知话术已上线(虚构交付)","att-e43-1",true);
check("02交付附核验(模拟席)",d1.status!=="rejected",`state=${o1.state}`);
const revBad=chain.reviewOrder(o1,"m02","pass","自审");
check("复核守卫负例:执行人自审被拒",revBad.ok===false,revBad.reason??"");
const rev1=chain.reviewOrder(o1,"m03","pass","证据与交付一致(虚构复核)");
check("03异人复核通过(模拟席)",rev1.ok===true);
// 第二单
chain.claimOrder(o2,"m02",o2.revision);
chain.deliverOrder(o2,"m02","补偿方案已配置(虚构交付)","att-e43-2",true);
chain.reviewOrder(o2,"m03","pass","方案要素齐(虚构复核)");

// 5. 复盘再提案
const retro=chain.retrospect(topic,{outcome:"差评率回落(虚构观察)",sampleSufficient:true});
check("复盘关闭+再提案生成(模拟席)",retro.ok===true&&!!retro.nextProposal,`next=${retro.nextProposal?.id??""}`);

// ---- 飞书话题表真实写入(真实侧) ----
const fields={
  "话题编号":`${tag}-retro`,
  "议题编号":topic.decisionId,
  "类型":"八席演练-复盘",
  "状态":"已关闭",
  "发起席位":"m01(模拟)",
  "参与席位":"m02/m03执行复核(模拟)+Grok/Dot(真实bot发声)",
  "创建时间":String(Date.now()),
  "内容JSON":JSON.stringify({tag,store,fictional:true,orders:topic.orders.map(o=>({id:o.id.slice(-8),state:o.state}))}),
};
const upsertR=await larkUser(["base","+record-upsert","--base-token",BASE,"--table-id",TABLE,"--json",JSON.stringify(fields)]);
// 原件回读:upsert返回record_id→record-get按id直读(表已超100行,list翻页不可靠)
const recId=upsertR?.record?.record_id??upsertR?.record?.record_id_list?.[0]??upsertR?.record_id??upsertR?.data?.record_id;
let readbackOk=false,rbDetail="";
if(recId){
  const got=await larkUser(["base","+record-get","--base-token",BASE,"--table-id",TABLE,"--record-id",recId]);
  const txt=JSON.stringify(got);
  readbackOk=txt.includes(`${tag}-retro`)&&txt.includes(topic.decisionId);
  rbDetail=`record=${recId.slice(-8)} 含tag=${txt.includes(tag)}`;
}else{rbDetail="upsert未返record_id:"+JSON.stringify(upsertR).slice(0,120);}
check("复盘事件真实写入hive话题表+原件回读",readbackOk,rbDetail);

// ---- Grok/Dot双bot验收群真实发声(真实侧) ----
const grokText=`[${tag}] Grok·趋势研究席实收演练产出(虚构案例):差评激增处置中,排队体验类客诉在同类餐饮近7天虚构趋势样本占比上升——建议话术前置+等位补偿,本消息为隔离验收演练,非真实经营建议。`;
const dotText=`[${tag}] Dot·视觉席实收演练产出(虚构案例):等位告知卡视觉建议——排队时长可视化+补偿权益明示,本消息为隔离验收演练,非真实交付物。`;
const gm=await larkBot("prism-grok",["im","+messages-send","--chat-id",CHAT,"--text",grokText,"--idempotency-key",`${tag}-grok`]);
const dm=await larkBot("prism-dot",["im","+messages-send","--chat-id",CHAT,"--text",dotText,"--idempotency-key",`${tag}-dot`]);
check("Grok bot验收群真实发声",!!(gm?.message_id??gm?.data?.message_id),`mid=${(gm?.message_id??gm?.data?.message_id??"").slice(-8)}`);
check("Dot bot验收群真实发声",!!(dm?.message_id??dm?.data?.message_id),`mid=${(dm?.message_id??dm?.data?.message_id??"").slice(-8)}`);
// 原件回读核实sender与正文
const gmid=gm?.message_id??gm?.data?.message_id;
if(gmid){
  const detail=await larkUser(["im","+messages-mget","--message-ids",gmid]);
  const items=detail?.messages??detail?.items??detail?.data?.items??[];
  const msg=items[0]??detail;
  const body=msg?.body?.content??msg?.content??"";
  const senderType=msg?.sender?.sender_type??msg?.sender_type??msg?.senderType;
  const match=body.includes(tag)&&body.includes("Grok·趋势研究席");
  check("Grok发声原件回读逐字+sender核实",match===true&&senderType==="app",`sender=${senderType} 正文含tag=${body.includes(tag)}`);
}
// 幂等重放:同键重发应返回同message_id不重复
const gm2=await larkBot("prism-grok",["im","+messages-send","--chat-id",CHAT,"--text",grokText,"--idempotency-key",`${tag}-grok`]);
const gmid2=gm2?.message_id??gm2?.data?.message_id;
check("幂等键重放不重复发信",gmid2===gmid,`重放mid一致=${gmid2===gmid}`);

// ---- 汇总 ----
const passed=results.filter(r=>r.ok).length;
console.log(`\n== H43 八席虚构案例冒烟 ${passed}/${results.length} PASS ==`);
console.log("真实侧:飞书话题表写入回读、Grok/Dot双bot群发声(实证sender=app)、幂等重放");
console.log("模拟侧:蜂巢席位编排(拍板/领单/交付/复核/复盘)——明示内存模拟,不冒充真实席位");
process.exit(results.every(r=>r.ok)?0:1);
