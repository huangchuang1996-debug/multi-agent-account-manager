import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const modules=["data","social","topic",""];
const bundle=await build({stdin:{contents:modules.map(v=>'export * from "./src/prism-business'+(v?'-'+v:'')+'";').join(""),resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};

const row=(platform,id,format="视频")=>[platform,id,format,"家庭聚餐","带娃聚餐怎么选","2025-04-02","2025-04-04","80","50","8","授权","凭证甲","实景展示包间","提问","如何预约包间","评论索引乙"].join(",");
const social=(platform,id,format="视频")=>p.parseSocial(p.enrichedSocialHeader+"\n"+row(platform,id,format));
const input=over=>({store:"苏杭汇",account:"苏杭汇抖音A",owner:"04",visual:"Dot",audience:"周末亲子",trial:"前三秒给答案",control:"门店外景",proof:"实拍凭证",intent:"预约咨询",window:"7 天",originChecked:"on",commentChecked:"on",confirmed:"on",...over});
const get=values=>key=>values[key]??"";
const draftFor=(rows,values)=>{
  const d=p.blankLedger();d.social=rows;
  return p.draftFromTopic(d,p.analyzeSocial(rows)[0],get(values));
};

test("按店平台账号路由：04/07/08/09 各归本店，05 隔离，01 不创作，PARTYKING 禁止默认",()=>{
  assert.equal(typeof p.ownerForSocialRoute,"function");
  assert.equal(p.ownerForSocialRoute("苏杭汇","抖音","苏杭汇抖音A"),"04");
  assert.equal(p.ownerForSocialRoute("苏杭汇","抖音","苏杭汇抖音B"),"04");
  assert.equal(p.ownerForSocialRoute("苏杭汇","小红书","苏杭汇小红书"),"04");
  assert.equal(p.ownerForSocialRoute("苏杭汇","视频号","苏杭汇视频号"),"04");
  assert.equal(p.ownerForSocialRoute("江南公社","抖音","江南公社抖音"),"07");
  assert.equal(p.ownerForSocialRoute("江南公社","小红书","江南公社小红书"),"07");
  assert.equal(p.ownerForSocialRoute("江南公社","视频号","江南公社视频号"),"07");
  assert.equal(p.ownerForSocialRoute("海屿季","抖音","海屿季抖音"),"08");
  assert.equal(p.ownerForSocialRoute("芝小官","抖音","芝小官抖音"),"09");
  for(const [store,platform,account,pattern] of [
    ["苏杭汇","抖音","苏杭汇抖音C",/暂停/],
    ["苏杭汇","抖音","测试号",/A\/B|账号/],
    ["海屿季","小红书","海屿季小红书",/仅抖音|未指定|禁止/],
    ["芝小官","视频号","芝小官视频号",/仅抖音|未指定|禁止/],
    ["PARTYKING","抖音","PARTYKING抖音",/未指定|禁止默认/],
    ["PARTYKING","小红书","PARTYKING小红书",/未指定|禁止默认/],
    ["苏杭汇","小红书","05研究号",/05|研究号|隔离/],
    ["江南公社","抖音","研究号05",/05|研究号|隔离/],
  ])assert.throws(()=>p.ownerForSocialRoute(store,platform,account),pattern);
  for(const [store,platform,account] of [["苏杭汇","抖音","苏杭汇抖音A"],["江南公社","视频号","江南公社视频号"],["海屿季","抖音","海屿季抖音"]])
    assert.notEqual(p.ownerForSocialRoute(store,platform,account),"01");
});

test("苏杭汇抖音 A/B 独立走 04，C 暂停，01 与研究号不得接手",()=>{
  const rows=social("抖音","D1");
  const draft=draftFor(rows,input());
  assert.match(draft.body,/负责人 04/);
  assert.match(draft.body,/账号 苏杭汇抖音A/);
  p.assertTopicPlanMatch(draft.body,"苏杭汇","抖音","苏杭汇抖音A");
  assert.throws(()=>p.assertTopicPlanMatch(draft.body,"苏杭汇","抖音","苏杭汇抖音B"),/账号/);
  for(const values of [
    input({owner:"01"}),
    input({owner:"05"}),
    input({account:"苏杭汇抖音C"}),
    input({account:"测试号"}),
    input({account:"05研究号"}),
    input({store:"PARTYKING",account:"PARTYKING抖音A"}),
  ])assert.throws(()=>draftFor(rows,values));
  const bDraft=draftFor(rows,input({account:"苏杭汇抖音B"}));
  assert.match(bDraft.body,/账号 苏杭汇抖音B/);
});

test("视频号纳入竞品样本并按店路由，江南三平台归 07，海屿季和芝小官仅抖音",()=>{
  const video=social("视频号","V1");
  const su=draftFor(video,input({platform:"视频号",account:"苏杭汇视频号",owner:"04"}));
  assert.match(su.body,/负责人 04/);
  const jn=draftFor(video,input({store:"江南公社",account:"江南公社视频号",owner:"07"}));
  assert.match(jn.body,/负责人 07/);
  const dy=social("抖音","D2");
  assert.match(draftFor(dy,input({store:"海屿季",account:"海屿季抖音",owner:"08"})).body,/负责人 08/);
  assert.match(draftFor(dy,input({store:"芝小官",account:"芝小官抖音",owner:"09"})).body,/负责人 09/);
  assert.throws(()=>draftFor(video,input({store:"海屿季",account:"海屿季视频号",owner:"08"})));
  assert.throws(()=>draftFor(social("小红书","X1","图文"),input({store:"芝小官",account:"芝小官小红书",owner:"09"})));
});

test("选题表单不再把抖音固定派给 01，文案说明按店平台账号校验",()=>{
  const rows=social("抖音","D3");
  const d=p.blankLedger();d.social=rows;
  const html=p.topicForm(d,rows[0]);
  assert.doesNotMatch(html,/抖音改编交 01|抖音交 01/);
  assert.match(html,/按店\/平台\/账号|按店平台账号/);
  assert.match(html,/PARTYKING 未指定社媒负责人时禁止默认/);
});


test("R1 独立复现：串店账号即使 owner 正确也不得生成正文",()=>{
  for(const [store,platform,account,owner] of [
    ["苏杭汇","抖音","江南公社抖音A","04"],
    ["江南公社","小红书","苏杭汇视频号","07"],
    ["海屿季","抖音","芝小官抖音","08"],
  ])assert.throws(()=>draftFor(social(platform,"test"+owner),input({store,account,owner})),/账号|归属|明确|禁止|未指定/);
});

test("R1 路由使用明确账号归属，未知、串店、跨平台和歧义别名不默认派发",()=>{
  for(const [store,platform,account,owner] of [
    ["苏杭汇","抖音","苏杭汇抖音A","04"],
    ["苏杭汇","抖音","苏杭汇抖音B","04"],
    ["苏杭汇","小红书","苏杭汇小红书","04"],
    ["苏杭汇","视频号","苏杭汇视频号","04"],
    ["江南公社","抖音","江南公社抖音","07"],
    ["江南公社","小红书","江南公社小红书","07"],
    ["江南公社","视频号","江南公社视频号","07"],
    ["海屿季","抖音","海屿季抖音","08"],
    ["芝小官","抖音","芝小官抖音","09"],
  ])assert.equal(p.ownerForSocialRoute(store,platform,account),owner);
  for(const [store,platform,account] of [
    ["苏杭汇","抖音","江南公社抖音A"],
    ["苏杭汇","抖音","江南公社抖音"],
    ["江南公社","小红书","苏杭汇视频号"],
    ["江南公社","小红书","江南公社视频号"],
    ["江南公社","视频号","江南公社小红书"],
    ["海屿季","抖音","芝小官抖音"],
    ["芝小官","抖音","海屿季抖音"],
    ["苏杭汇","小红书","测试号"],
    ["江南公社","抖音","江南公社抖音A"],
  ])assert.throws(()=>p.ownerForSocialRoute(store,platform,account),/账号|归属|明确|禁止|未指定|暂停/);
});

test("R1 同店错平台账号不得用于真实建稿",()=>{
  assert.throws(()=>draftFor(social("小红书","test07x","图文"),input({store:"江南公社",account:"江南公社视频号",owner:"07"})),/账号|归属|明确|禁止|未指定/);
});

test("R1 计划衔接入口同样拒绝串店、跨平台、暂停 C 和 05 研究号",()=>{
  const body=(store,platform,account,owner)=>[
    "选题草稿 · "+store+" · "+platform+" · 周末亲子",
    "改编任务 · 负责人 "+owner+" · 视觉 Dot · 独审 03 · 店 "+store+" · 账号 "+account+" · 观察期 7 天 · 版本 v1",
  ].join("\n");
  for(const [store,platform,account,owner] of [
    ["苏杭汇","抖音","苏杭汇抖音A","04"],
    ["江南公社","小红书","江南公社小红书","07"],
    ["海屿季","抖音","海屿季抖音","08"],
  ])p.assertTopicPlanMatch(body(store,platform,account,owner),store,platform,account);
  for(const [store,platform,account,owner] of [
    ["苏杭汇","抖音","江南公社抖音A","04"],
    ["江南公社","小红书","苏杭汇视频号","07"],
    ["海屿季","抖音","芝小官抖音","08"],
    ["江南公社","小红书","江南公社视频号","07"],
    ["苏杭汇","抖音","苏杭汇抖音C","04"],
    ["江南公社","抖音","05研究号","07"],
  ])assert.throws(()=>p.assertTopicPlanMatch(body(store,platform,account,owner),store,platform,account),/账号|归属|明确|禁止|未指定|暂停|研究号/);
});

test("真实选题表单提交苏杭汇抖音 A 才保存 04 草稿，不经过孤立 helper",async()=>{
  memory.clear();
  const rows=social("抖音","D9");
  const s={localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},accounts:[],groupChats:[],workOrders:[]};
  const d=p.blankLedger();d.social=rows;
  p.saveLedger(s,p.ledgerKey(s),d);
  const originalDoc=globalThis.document,originalForm=globalThis.FormData;
  const notices=[];
  try{
    globalThis.FormData=class{constructor(el){return new Map(Object.entries(el.values));}};
    const name="topic:抖音/D9/2025-04-04";
    assert.ok(p.renderBusiness(s,"topics").includes(name));
    const submit=async values=>{
      const el={dataset:{bizForm:name},values,querySelector:()=>null};
      const root={isConnected:true,dataset:{bizRev:String(p.readLedger(s).revision)},querySelector:()=>null,querySelectorAll:q=>q==="form[data-biz-form]"?[el]:[]};
      globalThis.document={querySelector:()=>root};
      p.bindBusiness({getState:()=>s,rerender(){},notice:m=>notices.push(m),invoke(){assert.fail("禁止调用外部工具")}});
      await el.onsubmit({preventDefault(){}});
    };
    await submit(input({owner:"01"}));
    assert.equal(p.readLedger(s).assets.length,0);
    await submit(input({account:"江南公社抖音A"}));
    assert.equal(p.readLedger(s).assets.length,0);
    await submit(input());
    const assets=p.readLedger(s).assets;
    assert.equal(assets.length,1);
    assert.match(assets[0].body,/负责人 04/);
    assert.match(assets[0].body,/账号 苏杭汇抖音A/);
  }finally{
    globalThis.document=originalDoc;globalThis.FormData=originalForm;
  }
});
