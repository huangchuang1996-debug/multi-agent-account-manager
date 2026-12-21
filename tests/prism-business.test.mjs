import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const bundle=await build({stdin:{contents:'export * from "./src/prism-business-data";export * from "./src/prism-business";export * from "./src/prism-ui";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const map=new Map();
globalThis.localStorage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
globalThis.window={innerHeight:800,addEventListener(){}};
const state=()=>({platform:"macos",settings:{teamModeEnabled:false},providers:[],accounts:[],accountErrors:[],notes:[],groupChats:[],workOrders:[]});
const c={store:"测试一店",platform:"测试平台",alias:"甲"};
const csv=(day=11,counts="200,4,1",coverage="完整",version="甲版")=>
  [c.store,c.platform,c.alias,"2024-05-"+day,"post01","Asia/Shanghai","2024-05-13T12:00:00+08:00","报表一",version,coverage,counts].join(",");
const parse=(...rows)=>p.parseMetrics([p.header,...rows].join("\r\n"),c);
test("single-store allowlist rejects mixed store, wrong alias, extra columns, sensitive labels, future, duplicates",()=>{
  assert.equal(parse(csv()).length,1);
  for (const row of [csv().replace("一店","二店"),csv().replace("甲,","乙,"),csv()+",1",csv().replace("报表一","13800000000"),csv().replaceAll("2024","2099"),csv().replace("05-11","02-31"),csv(11,"-2,4,1"),csv(11,",,")]) assert.throws(()=>parse(row));
  assert.throws(()=>parse(csv(),csv()));
  assert.throws(()=>p.parseMetrics(p.header+",营收\n"+csv()+",999",c));
});
test("preserves missing vs zero, versions, previous-day denominator, replay and correction history",()=>{
  const [a,b]=parse(csv(),csv(12,"300,9,0"));
  assert.match(p.observation(b,a),/上升 1.00 个百分点/);
  assert.match(p.observation({...b,alias:"乙"},a),/缺少/);
  assert.match(p.observation({...b,definition:"乙版"},a),/口径变化/);
  assert.equal(parse(csv(11,",,","未知"))[0].saves,null);
  assert.equal(p.rate(parse(csv(11,"0,0,0"))[0]),null);
  assert.equal(p.rate(parse(csv(11,"200,0,0"))[0]),0);
  assert.deepEqual(p.newMetrics([a,b],[a]),[]);
  assert.throws(()=>p.newMetrics([a],[{...a,saves:3}]));
  const correction={...a,saves:3,captured:a.captured.replace("12:00","13:00")};
  assert.deepEqual(p.latest([a,...p.newMetrics([a],[correction])]),[correction]);
});
test("ledger isolation, stale writer, role change, readback, and duplicate receipts",()=>{
  map.clear();
  const s=state(),key=p.ledgerKey(s),d=p.blankLedger();
  d.metrics=parse(csv());
  p.saveLedger(s,key,d);
  assert.throws(()=>p.saveLedger(s,key,d));
  assert.deepEqual(p.readLedger(s).metrics,d.metrics);
  s.settings.teamModeEnabled=true;
  s.teamSession={username:"member",role:"member",projectIds:["a"]};
  assert.equal(p.readLedger(s).metrics.length,0);
  const scope=p.ledgerKey(s);
  s.teamSession.projectIds=["b"];
  assert.throws(()=>p.saveLedger(s,scope,d));
  s.teamSession.role="readonly";
  assert.throws(()=>p.saveLedger(s,p.ledgerKey(s),d));
  assert.doesNotMatch(p.renderBusiness(s,"overview"),/type="file"/);
  const a={...c},b={...c};
  const receipt={post:"p",actual:1,checked:2,evidence:"证据",excerpt:"原文"};
  p.registerReceipt([a,b],a,receipt);
  assert.throws(()=>p.registerReceipt([a,b],b,receipt));
});
test("business pages exclude chat and ordinary tasks from receipts, preserve deadline order",()=>{
  map.clear();
  const s=state();
  const task=(title,due,updatedAtMs,status="pending",orderType=null)=>({id:title,title,content:title,updatedAtMs,status,orderType,schedule:{dueAtMs:due}});
  s.workOrders=[task("修复字幕错别字",0,1,"done"),task("普通晚",19,1),task("普通早",18,2),task("明确发布",19,3,"done","publish")];
  p.prismPage.opsTab="receipt";
  const html=p.renderPrismPage(s,"prism-ops");
  assert.match(html,/明确发布 · 待排期 · 待核验/);
  assert.doesNotMatch(html,/修复字幕|普通早|互动收件箱/);
  p.prismPage.opsTab="schedule";
  const schedule=p.renderPrismPage(s,"prism-ops");
  assert.ok(schedule.includes("普通早")&&schedule.indexOf("普通早")<schedule.indexOf("普通晚"));
  p.prismPage.opsTab="inbox";
  assert.match(p.renderPrismPage(s,"prism-ops"),/最近团队消息/);
});
test("five-store replay, frozen version, verified post match and review on reopen",()=>{
  map.clear();
  const s=state(),d=p.blankLedger();
  for (let i=1;i<=5;i++) d.metrics.push(...parse(csv(),csv(12,"300,9,0")).map(m=>({...m,store:i===1?c.store:"虚构"+i})));
  d.assets.push({id:"v1",name:"内容",kind:"脚本",group:"",body:"<script>草稿</script>",at:5,version:1});
  const plan={...c,id:"a",group:"",asset:"v1",goal:"测试活动",owner:"甲",review:Date.now()+86400000,publish:1,findings:[]};
  d.plans.push(plan);
  p.registerReceipt(d.plans,plan,{post:"post01",actual:1,checked:2,evidence:"凭证一",excerpt:"原文"});
  p.saveLedger(s,p.ledgerKey(s),d);
  assert.equal(p.businessHighlights(s).length,5);
  assert.deepEqual(p.businessMilestones(s).map(m=>m.kind),["发布","复盘"]);
  const html=p.renderBusiness(s,"review");
  assert.match(html,/已导入 5 家店/);
  assert.match(html,/日报编号匹配/);
  assert.match(html,/上升 1.00 个百分点/);
  assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(html,/<script>/);
  const updated=p.readLedger(s);
  updated.plans[0].alias="乙";
  p.saveLedger(s,p.ledgerKey(s),updated);
  assert.doesNotMatch(p.renderBusiness(s,"review"),/日报编号匹配/);
});
test("offline forms save a version and plan, stage before commit, register evidence and defer stale review",async()=>{
  map.clear();
  const s=state(),notices=[];
  const ctx={getState:()=>s,notice:m=>notices.push(m),rerender(){}};
  const original=globalThis.FormData;
  const originalDoc=globalThis.document;
  globalThis.FormData=class extends Map{constructor(form){super(Object.entries(form.fields))}};
  async function submit(name,fields,file) {
    const el={fields,dataset:{bizForm:name},querySelector:()=>file?{files:[file]}:null};
    const root={dataset:{bizRev:String(p.readLedger(s).revision)},isConnected:true,
      querySelectorAll:q=>q==="form[data-biz-form]"?[el]:[],querySelector:()=>null};
    globalThis.document={querySelector:()=>root};
    p.bindBusiness(ctx);
    await el.onsubmit({preventDefault(){}});
  }
  try {
    await submit("asset",{name:"短视频",kind:"脚本",body:"分镜一"},new File(["clip"],"clip.mp4"));
    const asset=p.readLedger(s).assets[0];
    assert.equal(asset.file.hash.length,64);
    await submit("verify:"+asset.id,{},new File(["other"],"clip.mp4"));
    assert.match(notices.at(-1),/不符/);
    await submit("plan",{...c,asset:asset.id,owner:"甲",goal:"核对收藏",review:"2024-05-14T00:00"});
    const plan=p.readLedger(s).plans[0];
    assert.equal(plan.asset,asset.id);
    await submit("receipt:"+plan.id,{post:"post01",evidence:"报表一",excerpt:"分镜一",confirmed:"on",actual:"2024-05-09T00:00"});
    assert.equal(p.readLedger(s).plans[0].receipt.post,"post01");
    await submit("preview",c,new File([[p.header,csv(),csv(12)].join("\n")],"daily.csv"));
    assert.equal(p.readLedger(s).metrics.length,0);
    await submit("commit",{confirmed:"on"});
    assert.equal(p.readLedger(s).metrics.length,2);
    await submit("finding:"+plan.id,{action:"维持",conclusion:"测试"});
    assert.match(notices.at(-1),/缺少近期可比数据/);
    await submit("finding:"+plan.id,{action:"补查",conclusion:"补取近期数据",next:"2099-02-06T10:00"});
    const finding=p.readLedger(s).plans[0].findings[0];
    assert.match(finding.evidence,/报表一/);
    assert.match(p.renderBusiness(s,"review"),/补取近期数据/);
    assert.equal(p.businessMilestones(s).at(-1).atMs,finding.next);
    s.settings.teamModeEnabled=true;
    s.teamSession={username:"reader",role:"readonly"};
    assert.doesNotMatch(p.renderBusiness(s,"review"),/补取近期数据/);
  } finally {
    globalThis.FormData=original;globalThis.document=originalDoc;
  }
});
test("coverage distinguishes zero, partial, unknown, inapplicable and missing channels by date and source",()=>{
  const [m]=parse(csv(11,"0,0,0"));
  const rows=[m,{...m,store:"二店",platform:"乙平台",coverage:"部分",saves:null},
    {...m,store:"三店",coverage:"未知",views:null,saves:null,comments:null},
    {...m,store:"四店",coverage:"不适用",views:null,saves:null,comments:null},
    {...m,store:"五店",day:"2024-05-10"}];
  const html=p.coverageMatrix(rows,m.day);
  for(const text of ["乙平台","有实数","缺项","未核验","不适用","报表一","曝光 0","五店"])assert.ok(html.includes(text));
  assert.doesNotMatch(p.coverageMatrix(rows,m.day,"五店"),/有实数|报表一/);
  assert.equal(p.coverageMatrix([],m.day),"");
});
