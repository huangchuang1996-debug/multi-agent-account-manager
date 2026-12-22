import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const modules=["data","social","topic",""];
const bundle=await build({stdin:{contents:modules.map(v=>'export * from "./src/prism-business'+(v?'-'+v:'')+'";').join(""),resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v)};
const basic="小红书,A1,图文,家庭聚餐,带娃聚餐怎么选,2025-04-02,2025-04-04,80,50,8,授权,凭证甲";
const extended=basic+",实景展示包间,提问,如何预约包间,评论索引乙";
const social=p.parseSocial(p.enrichedSocialHeader+"\n"+extended);
const values={store:"苏杭汇",account:"测试号",owner:"04",visual:"Dot",audience:"周末亲子",trial:"桌椅间距",control:"门店外景",proof:"实拍凭证",intent:"预约咨询",window:"7 天",originChecked:"on",commentChecked:"on",confirmed:"on"};
const get=values=>key=>values[key]??"";
test("新旧样本可合并导出，首屏与评论依据保真，无评论来源不推断需求",()=>{
  const legacy=p.parseSocial(p.socialHeader+"\n"+basic.replace("A1","A2"));
  const both=legacy.concat(social);
  assert.deepEqual(p.parseSocial(p.socialCsv(both)),both);
  assert.match(p.demandText(legacy[0]),/待核/);
  assert.match(p.demandText(social[0]),/预约包间/);
  for(const invalid of [extended.replace("评论索引乙",""),extended.replace("提问","未知"),
    extended.replace(",8,授权",",0,授权"),extended.replace("如何预约包间","13800000000")])
    assert.throws(()=>p.parseSocial(p.enrichedSocialHeader+"\n"+invalid));
  assert.throws(()=>p.socialDelta(social,[{...social[0],origin:"公开"}]));
});
test("选题草稿保存与计划锁定走本机表单，防止重复、原作更新和误发布",async()=>{
  const s={localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},accounts:[],groupChats:[],workOrders:[]};
  const d=p.blankLedger();d.social=social;
  p.saveLedger(s,p.ledgerKey(s),d);
  const originalDoc=globalThis.document,originalForm=globalThis.FormData;
  const notices=[];
  try{
    globalThis.FormData=class {constructor(el){return new Map(Object.entries(el.values));}};
    const submit=async(name,values)=>{
      const el={dataset:{bizForm:name},values,querySelector:()=>null};
      const root={isConnected:true,dataset:{bizRev:String(p.readLedger(s).revision)},
        querySelector:()=>null,querySelectorAll:q=>q==="form[data-biz-form]"?[el]:[]};
      globalThis.document={querySelector:()=>root};
      p.bindBusiness({getState:()=>s,rerender(){},notice:m=>notices.push(m),invoke(){assert.fail("禁止调用外部工具")}});
      await el.onsubmit({preventDefault(){}});
    };
    const name="topic:小红书/A1/2025-04-04";
    assert.ok(p.renderBusiness(s,"topics").includes(name));
    await submit(name,{...values,control:values.trial});
    assert.equal(p.readLedger(s).assets.length,0);
    await submit(name,values);
    const asset=p.readLedger(s).assets[0];
    assert.equal(asset.kind,"图文");
    for(const marker of ["授权","评论索引乙","周末亲子","桌椅间距","门店外景","7 天","反例","实拍凭证","负责人 04","视觉 Dot","独审 03","账号 测试号","观察期 7 天","版本 v1","不得结案","不自动发送","不能推断到店或成交"])assert.ok(asset.body.includes(marker));
    assert.match(p.renderBusiness(s,"assets"),/创意假设/);
    await submit(name,values);assert.match(notices.at(-1),/已保存/);
    await submit(name.replace("04-04","04-05"),values);assert.match(notices.at(-1),/更新/);
    assert.equal(p.readLedger(s).assets.length,1);
    assert.equal(p.readLedger(s).plans.length,0);
    await submit("plan",{store:"海屿季",platform:"小红书",alias:"测试号",goal:"预约咨询",owner:"测试员",asset:asset.id,review:"2099-04-05T12:00"});
    assert.match(notices.at(-1),/草稿不一致/);
    assert.equal(p.readLedger(s).plans.length,0);
    await submit("plan",{store:values.store,platform:"小红书",alias:"测试号",goal:"预约咨询",owner:"测试员",asset:asset.id,review:"2099-04-05T12:00"});
    const plan=p.readLedger(s).plans[0];
    assert.equal(plan.asset,asset.id);
    assert.equal(plan.receipt,undefined);
    assert.equal(plan.order,"");
  } finally {globalThis.document=originalDoc;globalThis.FormData=originalForm;}
});
test("意向回录使用同门店、同账号、同发布时间差和可比曝光，反例与零均保留",()=>{
  const channel={store:"苏杭汇",platform:"抖音",alias:"测试号"};
  const plan=(post,day)=>({...channel,receipt:{actual:Date.parse(day+"T08:30:00+08:00"),post}});
  const a=plan("a","2025-04-03"),b=plan("b","2025-04-01");
  const m={...channel,day:"2025-04-04",post:"a",coverage:"完整",views:100,definition:"日增",source:"甲",captured:"2025-04-05T08:30:00+08:00"};
  const compare={...m,day:"2025-04-02",post:"b",views:200,source:"乙"};
  const d={plans:[a,b],metrics:[m,compare]};
  const input={intent:"预约咨询",intentCount:"0",controlCount:"2",controlPost:"b",intentProof:"凭证",counter:"对照组投放"};
  const evidence=p.intentEvidence(d,a,m,get(input));
  for(const marker of ["0.00","10.00","对照组投放","无法证明","凭证"])assert.ok(evidence.includes(marker));
  for(const change of [{views:0},{alias:"其他号"},{store:"江南公社"},{definition:"累计"},{day:"2025-04-04"}])
    assert.throws(()=>p.intentEvidence({...d,metrics:[m,{...compare,...change}]},a,m,get(input)));
  assert.throws(()=>p.intentEvidence(d,a,m,get({...input,counter:""})));
  assert.throws(()=>p.intentEvidence(d,a,m,get({...input,intentCount:""})));
});
test("选题草稿绑定席位、跨店账号、重复交接、版本回退和未到窗口结案",async()=>{
  assert.equal(p.seatForPlatform("抖音"),"01");
  assert.equal(p.seatForPlatform("小红书"),"04");
  assert.throws(()=>p.seatForPlatform("点评"));
  const douyin=p.parseSocial(p.enrichedSocialHeader+"\n"+extended.replace("小红书","抖音").replace("图文","视频").replace("A1","D1"));
  const item=p.analyzeSocial(douyin)[0];
  const d=p.blankLedger(); d.social=douyin;
  const draft=p.draftFromTopic(d,item,get({...values,owner:"01",trial:"前三秒给答案"}));
  assert.match(draft.body,/负责人 01/);
  assert.match(draft.body,/视觉 Dot/);
  assert.throws(()=>p.draftFromTopic(d,item,get({...values,owner:"04"})));
  assert.throws(()=>p.draftFromTopic(d,p.analyzeSocial(social)[0],get({...values,originChecked:""})));
  assert.throws(()=>p.draftFromTopic(d,p.analyzeSocial(social)[0],get({...values,account:""})));
  d.assets.push(draft);
  assert.throws(()=>p.draftFromTopic(d,item,get({...values,owner:"01",trial:"前三秒给答案"})));
  const v2=p.draftFromTopic(d,item,get({...values,owner:"01",trial:"前三秒改场景",control:"门店外景"}));
  assert.equal(v2.version,2);
  d.assets.push(v2);
  assert.equal(d.assets.find(a=>a.version===1).body.includes("前三秒给答案"),true);
  assert.equal(d.assets.find(a=>a.version===2).body.includes("前三秒改场景"),true);
  p.assertTopicPlanMatch(draft.body,"苏杭汇","抖音","测试号");
  assert.throws(()=>p.assertTopicPlanMatch(draft.body,"海屿季","抖音","测试号"));
  assert.throws(()=>p.assertTopicPlanMatch(draft.body,"苏杭汇","抖音","其他号"));
  const plan={store:"苏杭汇",platform:"抖音",alias:"测试号",id:"p1",group:"",goal:"观察",owner:"01",asset:draft.id,order:"",publish:Date.parse("2025-04-01T08:00:00+08:00"),review:Date.parse("2025-04-10T08:00:00+08:00"),receipt:{post:"d1",actual:Date.parse("2025-04-01T08:00:00+08:00"),checked:Date.parse("2025-04-01T09:00:00+08:00"),evidence:"回读",excerpt:"原文"},findings:[]};
  assert.throws(()=>p.assertTopicReviewClose(plan,draft.body,"维持",Date.parse("2025-04-05T08:00:00+08:00")));
  p.assertTopicReviewClose(plan,draft.body,"补查",Date.parse("2025-04-05T08:00:00+08:00"));
  p.assertTopicReviewClose(plan,draft.body,"维持",Date.parse("2025-04-10T08:00:00+08:00"));
  const s={localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},accounts:[],groupChats:[],workOrders:[]};
  const ledger=p.blankLedger(); ledger.social=social; p.saveLedger(s,p.ledgerKey(s),ledger);
  assert.match(p.renderBusiness(s,"topics"),/改编 04/);
  assert.match(p.renderBusiness(s,"topics"),/03 已核原作出处/);
  const newer=extended.replace("2025-04-04","2025-04-05");
  const rolled=p.readLedger(s); rolled.social=social.concat(p.parseSocial(p.enrichedSocialHeader+"\n"+newer));
  p.saveLedger(s,p.ledgerKey(s),rolled);
  assert.equal(p.analyzeSocial(p.readLedger(s).social)[0].r.captured,"2025-04-05");
  const back=p.readLedger(s); back.social=social; p.saveLedger(s,p.ledgerKey(s),back);
  assert.equal(p.analyzeSocial(p.readLedger(s).social)[0].r.captured,"2025-04-04");
});
