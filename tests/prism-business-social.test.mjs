import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
const bundle=await build({stdin:{contents:['data','feed','social',''].map(v=>'export * from "./src/prism-business'+(v?'-'+v:'')+'";').join("")+'export {acceptTopic,officePage} from "./src/prism-office";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const map=new Map();
globalThis.localStorage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
const day=Date.parse("2025-03-17T11:00:00+08:00");
const state=()=>({settings:{teamModeEnabled:false},platform:"macos",groupChats:[],accounts:[],workOrders:[],cueDirectChats:[],localDeviceId:crypto.randomUUID()});
const raw="测试分店,抖音,2025-03-14,2025-03-15T08:00:00+08:00,门店,,10,0,";
const csv=(...rows)=>[p.socialHeader,...rows].join("\r\n");
const note=(n,count)=>'小红书,x'+n+',图文,踏青,"去哪儿,怎么挑？",2025-03-12,2025-03-15,'+count+',1,0,公开,样本一';
const rows=[note(1,9),note(2,19),note(3,29),note(4,99)];
test("允许新增至30店，保留01五店固定范围，删除配置保留历史，拒绝重复及越权",()=>{
  const names=Array.from({length:25},(_,i)=>"门店"+i);
  assert.equal(p.extraStores(names.join("\n")).length,25);
  assert.throws(()=>p.extraStores([...names,"多余"].join("\n")));
  for(const names of ["partYking","一店\n一店","手机号","店铺,1","A\nＡ"])assert.throws(()=>p.extraStores(names));
  const text=p.opsReply+"\n"+raw;
  assert.throws(()=>p.parseDailyReceipt(text,undefined,day));
  assert.throws(()=>p.parseDailyReceipt(text,"abc",day,["测试分店"]));
  assert.throws(()=>p.parseDailyReceipt(p.reply+"\n"+raw,"abc",day,["测试分店"]));
  const s=state(),ledger=p.blankLedger();
  ledger.extraStores=["测试分店"];
  ledger.metrics=p.parseDailyReceipt(text,undefined,day,ledger.extraStores);
  p.saveLedger(s,p.ledgerKey(s),ledger);
  assert.match(p.renderBusiness(s,"overview"),/0 \/ 6 店/);
  const d=p.readLedger(s); d.extraStores=[];
  p.saveLedger(s,p.ledgerKey(s),d);
  assert.equal(p.readLedger(s).metrics[0].source,p.opsSource);
});
test("02 仅预览唯一匹配的已完成独立回执，跨来源去重，主聊与旧任务不变",()=>{
  const s=state(),key={providerId:"muse",uuid:crypto.randomUUID()};
  s.accounts=[{...key,alias:"02 · 商家经营"}];
  const q={id:crypto.randomUUID(),role:"user",status:"done",content:"02 运营接入 V1",targets:[key],createdAtMs:100};
  const body=raw.replace("测试分店",p.stores[0]);
  const a={id:crypto.randomUUID(),role:"assistant",status:"done",sender:key,content:p.opsReply+"\n"+body,replyToId:q.id,createdAtMs:101};
  const room={providerId:"muse",accountUuid:key.uuid,activeTopicId:null,messages:[q,a]};
  s.cueDirectChats=[room,{providerId:"muse",accountUuid:crypto.randomUUID(),get messages(){throw Error("不得读取其他会话")}}];
  assert.equal(p.existingOperations(s,day).length,0);
  room.activeTopicId="topic-demo";
  assert.equal(p.syncDailyReceipts(s,day).added,0);
  a.content=p.opsReply+"\n缺项说明：没有可靠日指标。";
  assert.deepEqual(p.existingOperations(s,day),[]);
  a.content=p.opsReply+"\n"+body;
  const result=p.existingOperations(s,day);
  assert.equal(result.length,1);
  assert.equal(result[0].comments,null);
  assert.deepEqual(p.newMetrics(result,p.parseDailyReceipt(p.reply+"\n"+body,undefined,day)),[]);
  assert.equal(p.readLedger(s).revision,0);
  a.status="sending";assert.equal(p.existingOperations(s,day).length,0);
  a.status="done";s.accounts.push({...key,alias:"同一账号重复绑定"});
  assert.throws(()=>p.existingOperations(s,day));
});
test("社媒采集去重、缺项、跨平台隔离及同日冲突",()=>{
  const data=p.parseSocial(csv(...rows,note(1,9),note(5,""),note(4,4).replace("小红书","抖音")),day);
  assert.equal(p.socialDelta([],data).length,6);
  assert.equal(p.socialDelta(data,data).length,0);
  assert.throws(()=>p.socialDelta(data,p.parseSocial(csv(note(4,100)),day)));
  const analyzed=p.analyzeSocial(data);
  assert.equal(analyzed[0].ratio,5);
  assert.match(analyzed[0].detail,/中位数 20/);
  assert.equal(analyzed[0].verdict,"爆款候选");
  assert.equal(analyzed.find(x=>x.r.platform==="抖音").verdict,"对照不足");
  assert.equal(analyzed.find(x=>x.r.id==="x5").verdict,"指标缺失");
  assert.deepEqual(p.parseSocial(p.socialCsv(data),day),data);
  const newer=note(4,300).replace("03-15","03-16");
  assert.equal(p.analyzeSocial([...data,...p.parseSocial(csv(newer),day)]).filter(x=>x.verdict==="爆款候选").length,0);
});
test("拒绝未知来源、复杂跨行、未来日期、敏感信息；零基线不判爆款",()=>{
  for(const bad of ["额外列","<script>","https://example.com?a=1","13800138000","=cmd","\n拆行"])assert.throws(()=>p.parseSocial(csv(rows[0].replace("踏青",bad==="额外列"?"新增,列":bad)),day));
  for(const bad of ["03-20","02-30"])assert.throws(()=>p.parseSocial(csv(rows[0].replace("03-15",bad)),day));
  assert.throws(()=>p.parseSocial(csv(rows[0].replace("公开","待核")),day));
  const data=p.parseSocial(csv(...[1,2,3].map(n=>note(n,0).replace(",0,1,0,",",0,0,0,")),rows[3]),day);
  assert.equal(p.analyzeSocial(data).find(x=>x.r.id==="x4").verdict,"基线为零");
});
test("选题页本机回读、显式转交智库，未点击不触发",()=>{
  const s=state(),d=p.blankLedger();
  d.social=p.parseSocial(csv(...rows),day);p.saveLedger(s,p.ledgerKey(s),d);
  const html=p.renderBusiness(s,"topics");
  assert.match(html,/爆款候选 1 篇/);
  const events=[],button={dataset:{socialThink:"0"}};
  const root={dataset:{bizRev:"1"},isConnected:true,querySelector:()=>null,querySelectorAll:q=>q==="[data-social-think]"?[button]:[]};
  globalThis.document={querySelector:()=>root};
  globalThis.window={dispatchEvent:e=>events.push(e)};
  p.bindBusiness({getState:()=>s,notice:msg=>assert.fail(msg)});
  assert.equal(events.length,0);button.onclick();
  assert.equal(events[0].type,"prism:think");
  assert.match(events[0].detail.topic,/踏青/);assert.match(events[0].detail.evidence,/样本一/);
  assert.equal(p.acceptTopic(s,"local",events[0].detail),true);
  assert.match(p.officePage(s,"local"),/样本一/);
});
test("同一作品跨日净增长按采样日排序，重复和同日更正只计一次，负增长与低样本分开",()=>{
  const first=note(4,99);
  const later=note(4,80).replace("2025-03-15","2025-03-16");
  const mid=note(4,90).replace("2025-03-15","2025-03-15");
  const shuffled=p.parseSocial(csv(later,first,later,mid),day);
  const collapsed=p.collapseSocial(shuffled);
  assert.equal(collapsed.length,2);
  assert.equal(collapsed.find(r=>r.captured==="2025-03-15").likes,90);
  const growth=p.socialGrowth(shuffled).find(g=>g.id==="x4");
  assert.equal(growth.samples,2);
  assert.equal(growth.from,"2025-03-15");
  assert.equal(growth.to,"2025-03-16");
  assert.equal(growth.likes,-10);
  assert.equal(growth.net,-10);
  assert.equal(growth.status,"负增长");
  assert.match(growth.text,/不能推断到店或成交/);
  const low=p.socialGrowth(p.parseSocial(csv(first),day))[0];
  assert.equal(low.status,"低样本");
  assert.equal(low.net,null);
  const analyzed=p.analyzeSocial(shuffled);
  assert.match(analyzed.find(x=>x.r.id==="x4").detail,/中位数|对照不足|净增长|负增长/);
  assert.equal(p.analyzeSocial(p.parseSocial(csv(...rows),day))[0].ratio,5);
  assert.throws(()=>p.socialDelta(p.parseSocial(csv(first),day),p.parseSocial(csv(note(4,70)),day)));
});
test("本机离线 CLI 合并去重、分析、导入往返",{skip:Number(process.versions.node.split(".")[0])<22},()=>{
  const dir=mkdtempSync(join(tmpdir(),"prism-data-"));
  try{
    const path=join(dir,"虚构.csv");
    writeFileSync(path,csv(...rows));
    const run=mode=>execFileSync(process.execPath,["scripts/prism-collect.mjs",mode,path,path],{encoding:"utf8"});
    assert.equal(p.parseSocial(run("merge"),day).length,4);
    assert.equal(JSON.parse(run("analyze"))[0].ratio,5);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
const fixtureStores=Array.from({length:25},(_,i)=>"虚构分店"+(i+1));
const dailyRows=[...p.stores,...fixtureStores].map(store=>raw.replace("测试分店",store));
test("30 店 CLI 合并、原五店回读、财务列和不在名单的店一律拒绝",{skip:Number(process.versions.node.split(".")[0])<22},()=>{
  const dir=mkdtempSync(join(tmpdir(),"prism-30-"));
  try{
    const run=(...args)=>execFileSync(process.execPath,["scripts/prism-collect.mjs",...args],{encoding:"utf8",stdio:"pipe"});
    const file=join(dir,"日报.csv"),cfg=join(dir,"门店.txt"),other=join(dir,"其他.csv");
    const header=run("daily-template").trim();
    writeFileSync(file,[header,...dailyRows.slice(0,5)].join("\r\n"));
    assert.equal(p.parseDailyReceipt(run("daily",file),undefined,day).length,5);
    writeFileSync(file,[header,...dailyRows].join("\n"));
    writeFileSync(other,[header,dailyRows[0]].join("\n"));
    writeFileSync(cfg,fixtureStores.join("\n"));
    assert.throws(()=>run("daily",file));
    const result=run("daily","--stores",cfg,file,other);
    assert.equal(p.parseDailyReceipt(result,undefined,day,fixtureStores).length,30);
    assert.match(result,/^02 运营回执 V1/);
    writeFileSync(other,[header,dailyRows[0].replace("10,0,","11,0,")].join("\n"));
    assert.throws(()=>run("daily","--stores",cfg,file,other));
    writeFileSync(other,[header.replace("收藏次数","营收"),dailyRows[0]].join("\n"));
    assert.throws(()=>run("daily","--stores",cfg,other));
    writeFileSync(cfg,[...fixtureStores,"越界门店"].join("\n"));
    assert.throws(()=>run("daily","--stores",cfg,file));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test("经营页真实表单处理器配置、预览、保存与回读30店，旧会话无法确认",async()=>{
  const original=globalThis.FormData,doc=globalThis.document;
  const s=state(),notice=[];
  let active=s;
  try{
    globalThis.FormData=class {constructor(form){return new Map(Object.entries(form.values));}};
    function bind(name,values){
      const el={dataset:{bizForm:name},values,querySelector:()=>null};
      const html=p.renderBusiness(active,"overview");
      const root={dataset:{bizRev:String(p.readLedger(active).revision)},isConnected:true,querySelector:()=>null,
        querySelectorAll:q=>q==="form[data-biz-form]"?[el]:[]};
      assert.ok(html.includes('data-biz-form="'+name+'"'));
      globalThis.document={querySelector:()=>root};
      p.bindBusiness({getState:()=>active,rerender(){},notice:text=>notice.push(text)});
      return ()=>el.onsubmit({preventDefault(){}});
    }
    await bind("stores",{stores:fixtureStores.join("\n")})();
    assert.equal(p.readLedger(s).extraStores.length,25);
    assert.match(p.renderBusiness(s,"overview"),/30 \/ 30/);
    await bind("stores",{stores:fixtureStores.concat("超额").join("\n")})();
    assert.match(notice.at(-1),/最多配置 30/);
    assert.equal(p.readLedger(s).revision,1);
    const daily=[p.opsReply,...dailyRows].join("\n");
    await bind("daily",{daily})();
    assert.equal(p.readLedger(s).metrics.length,0);
    assert.match(p.renderBusiness(s,"overview"),/待新增 30 行/);
    const commit=bind("commit",{confirmed:"on"});
    active=state();
    await commit();assert.match(notice.at(-1),/会话已变化/);
    assert.equal(p.readLedger(active).revision,0);
    active=s;
    await bind("commit",{confirmed:"on"})();
    assert.equal(p.readLedger(s).metrics.length,30);
    assert.match(p.renderBusiness(s,"overview"),/已导入 30 家店/);
    assert.equal(p.businessHighlights(s).length,30);
    await bind("daily",{daily})();
    assert.match(notice.at(-1),/无需重复/);
    assert.equal(p.readLedger(s).revision,2);
    for(const change of [daily+",营收",daily.replace("虚构分店1,","未知店,"),daily.replace("10,0,","财务,0,")]){
      await bind("daily",{daily:change})();
      assert.match(notice.at(-1),/整份未接入/);
      assert.equal(p.readLedger(s).revision,2);
    }
  }finally{globalThis.FormData=original;globalThis.document=doc;}
});
test("02 旁聊与 01 的同次回执仅入账一次，竞品预览需单独确认",async()=>{
  const original=globalThis.FormData,doc=globalThis.document;
  const s=state(),messages=[];
  const addSeat=(alias,first,answer)=>{
    const key={providerId:"muse",uuid:crypto.randomUUID()};
    s.accounts.push({...key,alias});
    const q={id:crypto.randomUUID(),role:"user",status:"done",content:first,targets:[key],createdAtMs:100};
    s.cueDirectChats.push({providerId:"muse",accountUuid:key.uuid,activeTopicId:"topic-demo",messages:[q,
      {id:crypto.randomUUID(),role:"assistant",status:"done",sender:key,content:answer,replyToId:q.id,createdAtMs:101}]});
  };
  addSeat("02 · 商家经营","02 运营接入 V1",p.opsReply+"\n"+dailyRows[0]);
  const submit=async(name,values={},file=null)=>{
    const el={dataset:{bizForm:name},values,querySelector:()=>file?{files:[file]}:null};
    const html=p.renderBusiness(s,"overview");
    assert.ok(html.includes('data-biz-form="'+name+'"'));
    const root={dataset:{bizRev:String(p.readLedger(s).revision)},isConnected:true,querySelector:()=>null,querySelectorAll:q=>q==="form[data-biz-form]"?[el]:[]};
    globalThis.document={querySelector:()=>root};
    p.bindBusiness({getState:()=>s,rerender(){},notice:text=>messages.push(text),invoke(){throw Error("禁止远程调用")}});
    await el.onsubmit({preventDefault(){}});
  };
  try{
    globalThis.FormData=class {constructor(form){return new Map(Object.entries(form.values));}};
    await submit("reuse02");
    assert.equal(p.readLedger(s).revision,0);
    await submit("commit",{confirmed:"on"});
    assert.equal(p.readLedger(s).metrics.length,1);
    addSeat(p.seatAlias,"五店日报接入 V1",p.reply+"\n"+dailyRows[0]);
    assert.equal(p.syncDailyReceipts(s,day).added,0);
    assert.equal(p.readLedger(s).metrics.length,1);
    const source={size:500,text:async()=>csv(...rows)};
    await submit("social",{},source);
    assert.equal(p.readLedger(s).social,undefined);
    await submit("confirmSocial");
    assert.equal(p.readLedger(s).social,undefined);
    await submit("confirmSocial",{confirmed:"on"});
    assert.equal(p.readLedger(s).social.length,4);
    await submit("social",{},source);
    assert.match(messages.at(-1),/无需重复/);
    assert.equal(p.readLedger(s).revision,2);
  }finally{globalThis.FormData=original;globalThis.document=doc;}
});
