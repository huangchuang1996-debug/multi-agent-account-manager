import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const bundle=await build({stdin:{contents:'export * from "./src/prism-business-data"; export * from "./src/prism-business-feed";export * from "./src/prism-business";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const map=new Map();
globalThis.localStorage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
const id=n=>n.toString(16).padStart(8,"0")+"-5815-44cd-b0db-91d665733d74";
const key={providerId:"muse",uuid:id(1)};
const now=Date.parse("2025-04-16T11:13:00+08:00");
const row="苏杭汇,抖音来客,2025-04-15,2025-04-16T08:13:00+08:00,门店,,115,3,0";
const body=p.reply+"\n"+row;
function pair(text=body,n=3){
  return [
    {id:id(n-1),role:"user",content:"五店日报接入 V1\n仅核对非财务指标",targets:[key],sender:null,status:"done",createdAtMs:now-10},
    {id:id(n),role:"assistant",content:text,sender:key,targets:[],status:"done",createdAtMs:now-9}
  ];
}
function fixture(){
  map.clear();
  return {platform:"macos",settings:{teamModeEnabled:false},accounts:[{...key,alias:p.seatAlias}],groupChats:[],workOrders:[],
    cueDirectChats:[{providerId:"muse",accountUuid:key.uuid,activeTopicId:"topic-01",messages:pair()}]};
}
const channel=s=>s.cueDirectChats[0];
test("五店逐店逐平台接收，门店统计与作品隔离，缺失保留为空",()=>{
  const s=fixture();
  const report=[p.reply,...p.stores.flatMap(v=>(v==="PARTYKING"?["抖音来客"]:["抖音来客","美团经营宝"]).map(platform=>
    row.replace("苏杭汇",v).replace("抖音来客",platform))),row.replace("门店,,115,3,0","作品,abc01,100,,0")].join("\n");
  channel(s).messages=pair(report);
  assert.equal(p.syncDailyReceipts(s,now).added,10);
  const d=p.readLedger(s);
  assert.equal(new Set(d.metrics.map(m=>m.store)).size,5);
  assert.equal(d.metrics.filter(p.storeOnly).length,9);
  assert.equal(d.metrics.at(-1).comments,0);
  assert.equal(d.metrics.at(-1).saves,null);
  assert.equal(d.metrics.at(-1).coverage,"部分");
  assert.match(p.renderBusiness(s,"overview"),/已导入 5 家店/);
  assert.match(p.renderBusiness(s,"overview"),/门店合计/);
});
test("不使用主聊、转述、跨席、跨话题、授权不明或未完成回执",()=>{
  for (const change of [
    (s,c)=>c.activeTopicId=null,(s,c)=>c.messages.unshift({...c.messages[0],content:"旧话题"}),
    (s,c)=>c.messages[1].sender={...key,uuid:id(9)},(s,c)=>c.messages[1].content="引用：\n"+body,
    (s,c)=>c.messages[1].status="sending",(s,c)=>c.messages[0].targets=[],
    (s,c)=>c.messages[1].replyToId=id(9),(s,c)=>c.messages[0].autoRoutedChannel="hook",
    (s,c)=>c.accountUuid=id(8),(s,c)=>c.archivedTopics=[{id:"topic-split",messages:[c.messages.pop()]}],
    s=>s.accounts.push({...key,alias:p.seatAlias,uuid:id(9)}),s=>s.settings.teamModeEnabled=true
  ]){
    const s=fixture();
    change(s,channel(s));
    assert.equal(p.syncDailyReceipts(s,now).added,0);
    assert.equal(map.size,0);
  }
});
test("只核对 01 的已完成独立旁聊，重开去重，保留更正和原始版本",()=>{
  const s=fixture(), c=channel(s);
  s.cueDirectChats.push({providerId:"muse",accountUuid:id(6),get messages(){throw Error("禁止读取非目标会话")}});
  assert.equal(p.syncDailyReceipts(s,now).added,1);
  c.archivedTopics=[{id:c.activeTopicId,messages:c.messages}];
  c.activeTopicId="topic-another";
  c.messages=pair(body.replace("115","120").replace("08:13","08:14"),5);
  assert.equal(p.syncDailyReceipts(s,now).added,1);
  assert.equal(p.syncDailyReceipts(s,now).added,0);
  assert.equal(p.readLedger(s).revision,2);
  assert.equal(p.readLedger(s).metrics.length,2);
  assert.equal(p.latest(p.readLedger(s).metrics)[0].views,120);
  c.messages=pair(body.replace("115","120"),7);
  assert.equal(p.syncDailyReceipts(s,now).rejected,1);
  assert.equal(p.readLedger(s).revision,2);
});
test("异常字段、额外列、误门店、时钟、重复及指令混入整批拒绝，保留人工回录来源",()=>{
  for(const text of [body+"\n"+row,body+",金额",body+"\n发布内容",body.replace("来客","来客未确认"),body.replace("苏杭汇","X"),
    body.replace("T08","T22"),body.replace("115","-1"),body.replace("门店,,","门店,wrong,"),body.replace("门店,,","作品,,"),
    body.replace("苏杭汇,抖音来客","PARTYKING,美团经营宝")]){
    assert.throws(()=>p.parseDailyReceipt(text,undefined,now));
  }
  assert.equal(p.parseDailyReceipt(body,undefined,now)[0].source,p.manualSource);
});
test("工作台刷新和流式更新不重复加载台账，经营页可强制回读",()=>{
  const s=fixture(), cache={};
  assert.equal(p.syncDailyReceipts(s,now,cache).added,1);
  const get=localStorage.getItem;
  try {
    localStorage.getItem=()=>{throw Error("无新增回执时不应读台账")};
    assert.equal(p.syncDailyReceipts(s,now,cache).added,0);
  } finally {localStorage.getItem=get;}
  assert.equal(p.syncDailyReceipts(s,now).added,0);
  const html=p.renderBusiness(s,"overview");
  assert.match(html,/美团经营宝 未收到/);
  assert.match(html,/门店合计/);
});
test("自动接入在界面绑定时生效，重载不发消息，不调用外部接口",()=>{
  const s=fixture();
  const oldDoc=globalThis.document;
  try {
    globalThis.document={querySelector:()=>null};
    const ctx={getState:()=>s};
    p.bindBusiness(ctx);
    p.bindBusiness(ctx);
    assert.equal(p.readLedger(s).revision,1);
    assert.equal(p.readLedger(s).metrics[0].daily.kind,"chat");
  } finally {globalThis.document=oldDoc;}
});
test("只忽略末尾单行缺项说明及其前后的空行，不写入台账或解释为动作",()=>{
  const s=fixture();
  const note="缺项说明：昨日部分渠道无收藏数据，保持空值。";
  const input=body+"\r\n\r\n   \r\n"+note+"\r\n\r\n";
  assert.deepEqual(p.parseDailyReceipt(input,undefined,now),p.parseDailyReceipt(body,undefined,now));
  channel(s).messages=pair(input);
  assert.equal(p.syncDailyReceipts(s,now).added,1);
  assert.doesNotMatch(JSON.stringify(p.readLedger(s)),/缺项说明|保持空值/);
  for(const invalid of [
    p.reply+"\n"+note,body+"\n"+note+"\n"+note,body+"\n"+note+"\n另发消息",
    body+"\n缺项说明：",body+"\n缺项说明："+row,body+"\n缺项说明：<script>",
    p.reply+"\n\n"+row+"\n"+note,body+",多余列\n"+note,body.replace("苏杭汇","未授权店")+"\n"+note
  ]) assert.throws(()=>p.parseDailyReceipt(invalid,undefined,now));
});
