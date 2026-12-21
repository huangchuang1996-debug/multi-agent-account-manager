import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const bundle=await build({stdin:{contents:'export * from "./src/prism-mobile-collect";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const now=Date.parse("2025-01-08T10:00:00+08:00");
const DAY="2025-01-07";
const dev={deviceSerial:"PFXM6A1B2C",model:"虚拟云机A",seat:"05"};
const scope={deviceSerial:dev.deviceSerial,seat:"05",store:"苏杭汇",platform:"抖音",accountAlias:"su-hang-hui-dy",businessDay:DAY};

test("四段回执必须按序完整：启动→接入→操作→回执，缺段或乱序不产出证据",()=>{
  const boot=p.mobileCollectStage("boot",{...dev,at:now-5000});
  assert.equal(boot.status,"ok");
  const attach=p.mobileCollectStage("attach",{deviceSerial:dev.deviceSerial,at:now-4000,controlChannel:"adb-local"});
  assert.equal(attach.status,"ok");
  // 未接入就操作：拒绝
  const premature=p.mobileCollectSequence([boot],{type:"act",at:now-3000,action:"open_homepage"});
  assert.equal(premature.status,"rejected");
  assert.match(premature.reason,/接入/);
  // 完整四段
  const seq=p.mobileCollectSequence([boot,attach],
    {type:"act",at:now-3000,action:"open_homepage"},
    {type:"receipt",at:now-2000,evidenceRef:"shot-m-01"});
  assert.equal(seq.status,"ok");
  // 乱序：回执在操作前
  const outOfOrder=p.mobileCollectSequence([boot,attach],
    {type:"receipt",at:now-3000,evidenceRef:"shot-m-01"},
    {type:"act",at:now-2000,action:"open_homepage"});
  assert.equal(outOfOrder.status,"rejected");
});
test("页面身份：抖音号/小红书号唯一匹配才入账，错号、截断、相似名一律拒绝",()=>{
  const ev=(pageIdentity)=>({...scope,pageIdentity,metric:"works_likes",value:128,capturedAt:now-1000,evidenceRef:"shot-m-02"});
  const expect={douyin:"苏杭汇蓝橙",xhs:"苏杭汇门店号"};
  assert.equal(p.validateMobileEvidence({...scope,expectedIdentity:expect},ev("苏杭汇蓝橙"),"抖音",now).status,"accepted");
  assert.equal(p.validateMobileEvidence({...scope,expectedIdentity:expect},ev("苏杭汇蓝橙分店"),"抖音",now).status,"rejected");
  assert.equal(p.validateMobileEvidence({...scope,expectedIdentity:expect},ev("苏杭汇蓝"),"抖音",now).status,"rejected");
  assert.equal(p.validateMobileEvidence({...scope,expectedIdentity:expect},ev(""),"抖音",now).status,"rejected");
  // 平台错配：小红书号出现在抖音采集中
  assert.equal(p.validateMobileEvidence({...scope,expectedIdentity:expect},ev("苏杭汇门店号"),"抖音",now).status,"rejected");
});
test("作用域隔离：错店、错设备、错业务日、未来取数一律隔离不混入",()=>{
  const base={...scope,expectedIdentity:{douyin:"苏杭汇蓝橙",xhs:"苏杭汇门店号"}};
  const ev=(over={})=>({...scope,pageIdentity:"苏杭汇蓝橙",metric:"works_likes",value:128,capturedAt:now-1000,evidenceRef:"shot-m-03",...over});
  assert.equal(p.validateMobileEvidence(base,ev(),"抖音",now).status,"accepted");
  assert.equal(p.validateMobileEvidence(base,ev({store:"海屿季"}),"抖音",now).reason,"scope_mismatch");
  assert.equal(p.validateMobileEvidence(base,ev({deviceSerial:"OTHER999"}),"抖音",now).reason,"scope_mismatch");
  assert.equal(p.validateMobileEvidence(base,ev({businessDay:"2025-01-06"}),"抖音",now).reason,"business_day_mismatch");
  assert.equal(p.validateMobileEvidence(base,ev({capturedAt:now+60000}),"抖音",now).reason,"capture_time_invalid");
});
test("重放与冲突：同scope同值重放不重复计数，异值冲突隔离保留原记录",()=>{
  const rows=[];
  const ev=(value)=>({...scope,pageIdentity:"苏杭汇蓝橙",metric:"works_likes",value,capturedAt:now-1000,evidenceRef:"shot-m-04"});
  const first=p.admitMobileRows(rows,[ev(128)],scope,now);
  assert.equal(first.added.length,1);
  const replay=p.admitMobileRows(first.rows,[ev(128)],scope,now);
  assert.equal(replay.added.length,0);
  assert.equal(replay.replayed,1);
  const conflict=p.admitMobileRows(first.rows,[ev(256)],scope,now);
  assert.equal(conflict.added.length,0);
  assert.equal(conflict.quarantined.length,1);
  assert.match(conflict.quarantined[0].reason,/冲突/);
});
test("不接外部服务：适配层只接受本地替身证据引用，远程URL与读屏流拒绝",()=>{
  const base={...scope,expectedIdentity:{douyin:"苏杭汇蓝橙",xhs:"苏杭汇门店号"}};
  const remote=p.validateMobileEvidence(base,{...scope,pageIdentity:"苏杭汇蓝橙",metric:"works_likes",value:1,capturedAt:now-1000,evidenceRef:"https://example.com/x.png"},"抖音",now);
  assert.equal(remote.status,"rejected");
  assert.match(remote.reason,/证据引用/);
});

test("竞品作品键:同店同平台四条不同作品应保留四条(修同店四作品只留一条)",()=>{
  const rows=[];
  const compScope={...scope,platform:"抖音"};
  const mk=(workKey,value,ref)=>({...compScope,pageIdentity:"竞对账号A",metric:"work_likes",value,capturedAt:now-1000,evidenceRef:ref,workKey});
  // 四条不同作品——价值2/15/7/23(华为真机样本)
  const w1=mk("douyin:7711658457191318265",1,"shot-c-01");
  const w2=mk("douyin:7689133065037215734",20,"shot-c-02");
  const w3=mk("douyin:7712407576826146943",26,"shot-c-03");
  const w4=mk("xhs:note-abc-23",23,"shot-c-04");
  const r=p.admitMobileRows(rows,[w1,w2,w3,w4],compScope,now);
  assert.equal(r.added.length,4,"四条不同作品须全部保留");
  assert.equal(r.quarantined.length,0);
});

test("竞品作品键:跨设备重采同一作品不新增,不同作品相同点赞数保留多条",()=>{
  const compScope={...scope,platform:"抖音"};
  const mk=(workKey,value,dev,ref)=>({...compScope,deviceSerial:dev,pageIdentity:"竞对账号A",metric:"work_likes",value,capturedAt:now-1000,evidenceRef:ref,workKey});
  const first=p.admitMobileRows([],[mk("douyin:W1",20,"DEV-A","shot-c-10")],compScope,now);
  assert.equal(first.added.length,1);
  // 另一设备重采同一作品同值——不新增
  const dup=p.admitMobileRows(first.rows,[mk("douyin:W1",20,"DEV-B","shot-c-11")],compScope,now);
  assert.equal(dup.added.length,0,"跨设备同作品不新增");
  assert.equal(dup.replayed,1);
  // 不同作品相同点赞数——必须保留
  const same=p.admitMobileRows(first.rows,[mk("douyin:W2",20,"DEV-A","shot-c-12")],compScope,now);
  assert.equal(same.added.length,1,"不同作品同点赞数保留");
});

test("竞品作品键:晚到旧观察不覆盖新观察,晚到新观察更新指标(时序规则)",()=>{
  const compScope={...scope,platform:"抖音"};
  const mk=(workKey,value,ts,ref)=>({...compScope,pageIdentity:"竞对账号A",metric:"work_likes",value,capturedAt:ts,evidenceRef:ref,workKey});
  // 先入新观察(value=30 at now)
  const first=p.admitMobileRows([],[mk("douyin:W1",30,now,"shot-c-20")],compScope,now);
  assert.equal(first.added.length,1);
  // 晚到的旧观察(value=20 at now-3600s)——不可覆盖
  const stale=p.admitMobileRows(first.rows,[mk("douyin:W1",20,now-3600000,"shot-c-21")],compScope,now);
  assert.equal(stale.added.length,0);
  assert.equal(stale.staleDropped??stale.replayed,1,"旧观察被识别不覆盖");
  const rowsAfterStale=stale.rows.find(r=>r.workKey==="douyin:W1");
  assert.equal(rowsAfterStale.value,30,"新观察值保留不被旧覆盖");
  // 晚到的新观察(value=45 at now+1000合法内)——更新
  const newer=p.admitMobileRows(stale.rows,[mk("douyin:W1",45,now,"shot-c-22")],compScope,now);
  const afterNewer=newer.rows.find(r=>r.workKey==="douyin:W1");
  assert.equal(afterNewer.value,45,"同作品更新观察更新指标");
});

test("竞品作品键:同作者多篇保留多篇,无编号作品按候选证据区分不计正式榜",()=>{
  const compScope={...scope,platform:"小红书"};
  const mk=(workKey,value,ref)=>({...compScope,pageIdentity:"竞对账号B",metric:"work_likes",value,capturedAt:now-1000,evidenceRef:ref,workKey});
  const a1=mk("xhs:authorA-note1",15,"shot-c-30");
  const a2=mk("xhs:authorA-note2",7,"shot-c-31");
  const r=p.admitMobileRows([],[a1,a2],compScope,now);
  assert.equal(r.added.length,2,"同作者多篇保留多篇");
  // 无编号候选——evidenceRef区分但不计正式榜单
  const cand=({...compScope,pageIdentity:"竞对账号B",metric:"work_likes",value:2,capturedAt:now-1000,evidenceRef:"shot-c-32"});
  const r2=p.admitMobileRows(r.rows,[cand],compScope,now);
  assert.equal(r2.added.length,1);
  const row=r2.added[0];
  assert.equal(row.candidate===true||!row.workKey,true,"无编号作品标候选");
});
