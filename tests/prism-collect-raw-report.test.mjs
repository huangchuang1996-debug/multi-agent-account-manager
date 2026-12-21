import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { build } from "esbuild";

const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
const bundle=await build({stdin:{contents:'export {buildBusinessFormalStatus,receiveBusinessFormalBatch,businessFormalLiveStatus} from "./src/prism-business-formal";export {readLedger} from "./src/prism-business-data";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const formal=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const snapshot=()=>({platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},providers:[],accounts:[],cueDirectChats:[],groupChats:[],workOrders:[]});

function harness(t){
  const dir=mkdtempSync(join(tmpdir(),"prism-raw-report-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const csv=(name,text)=>{const path=join(dir,name+".csv");writeFileSync(path,text);return path;};
  const run=(...args)=>spawnSync(process.execPath,["scripts/prism-collect.mjs",...args],{encoding:"utf8"});
  return {csv,run};
}
function window(){
  const capturedDayTime=new Date(Date.now()-60000+8*3600000).toISOString().slice(0,16);
  const captureDay=capturedDayTime.slice(0,10);
  const day=new Date(Date.parse(captureDay)-86400000).toISOString().slice(0,10);
  const prior=new Date(Date.parse(day)-86400000).toISOString().slice(0,10);
  return {day,prior,captured:capturedDayTime+"+08:00",now:Date.parse(capturedDayTime+"+08:00")+60000};
}
const byKey=rows=>Object.fromEntries(rows.map(row=>[row.store+"|"+row.platform,row]));
const missingReason=(batch,store,platform)=>batch.missing.find(row=>row.store===store&&row.platform===platform)?.reason;

test("原始多店报表转成正式批次：人次数列不混、PARTYKING 两分店独立，并经真实正式解析入口回读",t=>{
  const {csv,run}=harness(t);
  const {day,captured,now}=window();
  assert.equal(run("raw-template").stdout.trim(),"门店,平台,报表日期,曝光人数,新增收藏,新增评价");
  const input=csv("虚构多店",[
    "门店,平台,报表日期,曝光人数,曝光次数,新增收藏,新增评价",
    `苏杭汇(昆山首创奥特莱斯店),美团经营宝,${day},"1,234人",9999,14,6`,
    `海屿季昆山奥莱店,美团经营宝,${day},655人,3333,4,1`,
    `PARTYKING星悦里,抖音来客,${day},321,888,3,0`,
    `PARTYKING钜潮荟,抖音来客,${day},0,0,0,0`,
  ].join("\n"));
  const merchants=csv("虚构门店映射",[
    "门店,报表商户名",
    "苏杭汇,苏杭汇(昆山首创奥特莱斯店)",
    "海屿季,海屿季昆山奥莱店",
  ].join("\n"));
  const args=["--day",day,"--captured",captured,"--merchants",merchants,input];
  const check=run("raw-check",...args);
  assert.equal(check.status,0,check.stderr);
  assert.equal(JSON.parse(check.stdout).记录,4);
  const result=run("raw-formal",...args);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stderr),{业务日期:day,读取:4,记录:4,缺项:6,跨日:0,合计:0,分店未核:0});
  const batch=JSON.parse(result.stdout);
  assert.equal(batch.schema,"business-formal-batch-v1");
  assert.equal(batch.authorized,true);
  assert.equal(batch.day,day);
  assert.equal(batch.records.length,4);
  assert.equal(batch.missing.length,6);
  const rows=byKey(batch.records);
  assert.equal(rows["苏杭汇|美团经营宝"].people,1234);
  assert.equal(rows["海屿季|美团经营宝"].people,655);
  assert.equal(rows["PARTYKING星悦里|抖音来客"].people,321);
  assert.equal(rows["PARTYKING钜潮荟|抖音来客"].people,0);
  assert.ok(!batch.records.some(row=>row.people===9999||row.people===3333||row.people===888),"曝光次数不得进入人数字段");
  assert.ok(batch.records.every(row=>!row.evidenceRef.includes("虚构多店")&&!row.evidenceRef.includes("/")),"证据引用不含路径或文件名");
  for(const route of [["江南公社","抖音来客"],["江南公社","美团经营宝"],["芝小官","抖音来客"],["芝小官","美团经营宝"],["苏杭汇","抖音来客"],["海屿季","抖音来客"]])
    assert.equal(missingReason(batch,...route),"指标缺失");
  const status=formal.buildBusinessFormalStatus(batch,{now:()=>now});
  assert.equal(status.expected,10);
  assert.equal(status.summary.countedComplete,4);
  assert.equal(status.summary.countedMissing,6);
  const party=status.rows.filter(row=>row.series==="ops-daily"&&row.store.startsWith("PARTYKING"));
  assert.deepEqual(party.map(row=>[row.store,row.people]),[["PARTYKING星悦里",321],["PARTYKING钜潮荟",0]]);
  const s=snapshot();
  const received=formal.receiveBusinessFormalBatch(s,batch,now);
  assert.equal(received.action,"added");
  assert.equal(received.stored,4);
  const replay=formal.receiveBusinessFormalBatch(s,batch,now);
  assert.equal(replay.action,"deduped");
  assert.equal(replay.stored,0);
  assert.equal(formal.readLedger(s).formalBatches.length,1);
  const live=formal.businessFormalLiveStatus(s,{now,day});
  assert.equal(live.summary.countedComplete,4,"正式接收入账后 live 回读四项完整实绩");
  assert.equal(live.summary.countedMissing,6);
});

test("未映射错分店不凭品牌字归入目标店",t=>{
  const {csv,run}=harness(t);
  const {day,captured}=window();
  const input=csv("错分店",[
    "门店,平台,报表日期,曝光人数,新增收藏,新增评价",
    `苏杭汇(上海店),美团经营宝,${day},500,5,5`,
    `江南公社,美团经营宝,${day},200,2,2`,
  ].join("\n"));
  const result=run("raw-formal","--day",day,"--captured",captured,input);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stderr).分店未核,1);
  const batch=JSON.parse(result.stdout);
  assert.equal(batch.records.length,1);
  assert.equal(batch.records[0].store,"江南公社");
  assert.ok(!batch.records.some(row=>row.people===500),"错分店数值不得入账");
  assert.equal(missingReason(batch,"苏杭汇","美团经营宝"),"分店待核");
});

test("报表实际日期不符只成缺项；曝光次数不得冒充曝光人数",t=>{
  const {csv,run}=harness(t);
  const {day,prior,captured,now}=window();
  const wrongDay=csv("日期不符",[
    "门店,平台,报表日期,曝光人数,新增收藏,新增评价",
    `苏杭汇,美团经营宝,${prior},9473,14,6`,
  ].join("\n"));
  const countOnly=csv("只有次数",[
    "门店,平台,报表日期,曝光次数,新增收藏,新增评价",
    `海屿季,美团经营宝,${day},5588,8,0`,
  ].join("\n"));
  const result=run("raw-formal","--day",day,"--captured",captured,wrongDay,countOnly);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stderr).跨日,1);
  const batch=JSON.parse(result.stdout);
  assert.equal(batch.records.length,1);
  const [row]=batch.records;
  assert.equal(row.store,"海屿季");
  assert.equal(row.people,null);
  assert.equal(row.newSaves,8);
  assert.equal(row.newReviews,0);
  assert.equal(row.reason,"口径不符");
  assert.equal(missingReason(batch,"苏杭汇","美团经营宝"),"日期待核");
  const status=formal.buildBusinessFormalStatus(batch,{now:()=>now});
  const partial=status.rows.find(item=>item.series==="ops-daily"&&item.store==="海屿季"&&item.platform==="美团经营宝");
  assert.equal(partial.status,"部分");
  assert.equal(partial.people,null);
  assert.equal(partial.newSaves,8);
  assert.equal(partial.newReviews,0);
  const wrong=status.rows.find(item=>item.series==="ops-daily"&&item.store==="苏杭汇"&&item.platform==="美团经营宝");
  assert.equal(wrong.status,"缺报");
  assert.equal(wrong.people,null);
  assert.equal(wrong.reason,"日期待核");
});

test("多日逐行原始报表只取报表实际日期等于业务日的一行",t=>{
  const {csv,run}=harness(t);
  const {day,prior,captured}=window();
  const input=csv("多日",[
    "门店,平台,报表日期,曝光人数,新增收藏,新增评价",
    `苏杭汇,美团经营宝,${prior},100,1,1`,
    `苏杭汇,美团经营宝,${day},200,2,2`,
  ].join("\n"));
  const result=run("raw-formal","--day",day,"--captured",captured,input);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stderr).跨日,1);
  const batch=JSON.parse(result.stdout);
  assert.equal(batch.records.length,1);
  assert.equal(batch.records[0].people,200);
  assert.equal(batch.records[0].newSaves,2);
  assert.ok(!batch.records.some(row=>row.people===100),"前一日数据不得入当日");
});

test("日期列在首列的原始表头仍按行级报表日期解析",t=>{
  const {csv,run}=harness(t);
  const {day,captured}=window();
  const input=csv("日期首列",[
    "日期,门店,平台,曝光人数,新增收藏,新增评价",
    `${day},苏杭汇,美团经营宝,210,3,1`,
  ].join("\n"));
  const result=run("raw-formal","--day",day,"--captured",captured,input);
  assert.equal(result.status,0,result.stderr);
  const batch=JSON.parse(result.stdout);
  assert.equal(batch.records.length,1);
  assert.equal(batch.records[0].people,210);
});

test("同店同平台同日的曝光与收藏评价可分文件补齐，证据引用保留脱敏位置",t=>{
  const {csv,run}=harness(t);
  const {day,captured,now}=window();
  const exposure=csv("曝光分表",[
    "门店,平台,报表日期,曝光人数",
    `苏杭汇,美团经营宝,${day},318`,
  ].join("\n"));
  const actions=csv("收藏评价分表",[
    "门店,平台,报表日期,新增收藏,新增评价",
    `苏杭汇,美团经营宝,${day},7,2`,
  ].join("\n"));
  const result=run("raw-formal","--day",day,"--captured",captured,exposure,actions);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stderr).记录,1);
  const batch=JSON.parse(result.stdout);
  assert.equal(batch.records.length,1);
  const [row]=batch.records;
  assert.equal(row.people,318);
  assert.equal(row.newSaves,7);
  assert.equal(row.newReviews,2);
  assert.match(row.evidenceRef,/f1l2/);
  assert.match(row.evidenceRef,/f2l2/);
  const status=formal.buildBusinessFormalStatus(batch,{now:()=>now});
  assert.equal(status.summary.countedComplete,1);
});

test("文件级报表日期与收藏评价人数表头可识别，缺项保持空值且真零保留",t=>{
  const {csv,run}=harness(t);
  const {day,captured,now}=window();
  const input=csv("人数表头",[
    `报表日期,${day}`,
    "门店,曝光人数,新增收藏人数,新增评价人数",
    "芝小官,100,,--",
    "江南公社,0,0,0",
  ].join("\n"));
  const withoutPlatform=run("raw-formal","--day",day,"--captured",captured,input);
  assert.equal(withoutPlatform.status,1);
  assert.equal(withoutPlatform.stdout,"");
  assert.match(withoutPlatform.stderr,/平台/);
  const result=run("raw-formal","--day",day,"--captured",captured,"--platform","抖音来客",input);
  assert.equal(result.status,0,result.stderr);
  const batch=JSON.parse(result.stdout);
  assert.equal(batch.records.length,2);
  const rows=byKey(batch.records);
  assert.equal(rows["芝小官|抖音来客"].newSaves,null);
  assert.equal(rows["芝小官|抖音来客"].newReviews,null);
  assert.equal(rows["江南公社|抖音来客"].people,0);
  assert.equal(rows["江南公社|抖音来客"].newSaves,0);
  assert.equal(rows["江南公社|抖音来客"].newReviews,0);
  const status=formal.buildBusinessFormalStatus(batch,{now:()=>now});
  assert.equal(status.summary.countedComplete,1);
  assert.equal(status.summary.countedPartial,1);
});

test("未拆分 PARTYKING 不复制、不分摊、不合计到任一分店",t=>{
  const {csv,run}=harness(t);
  const {day,captured,now}=window();
  const input=csv("分店",[
    "门店,平台,报表日期,曝光人数,新增收藏,新增评价",
    `PARTYKING,抖音来客,${day},100,1,1`,
    `PARTYKING星悦里,抖音来客,${day},200,2,2`,
  ].join("\n"));
  const result=run("raw-formal","--day",day,"--captured",captured,input);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stderr).分店未核,1);
  const batch=JSON.parse(result.stdout);
  assert.equal(batch.records.length,1);
  assert.equal(batch.records[0].store,"PARTYKING星悦里");
  assert.equal(batch.records[0].people,200);
  assert.ok(!batch.records.some(row=>row.people===100),"未拆分品牌行不得进入任一分店");
  assert.equal(missingReason(batch,"PARTYKING钜潮荟","抖音来客"),"分店待核");
  const status=formal.buildBusinessFormalStatus(batch,{now:()=>now});
  const ju=status.rows.find(row=>itemIs(row,"PARTYKING钜潮荟","抖音来客"));
  assert.equal(ju.people,null);
  assert.equal(ju.reason,"分店待核");
});
function itemIs(row,store,platform){return row.series==="ops-daily"&&row.store===store&&row.platform===platform;}

test("同值重复去重，异值冲突、财务列和无平台口径均整批拒绝且不吐部分结果",t=>{
  const {csv,run}=harness(t);
  const {day,captured}=window();
  const head="门店,平台,报表日期,曝光人数,新增收藏,新增评价";
  const row=`苏杭汇,美团经营宝,${day},100,1,1`;
  const duplicate=csv("同值",[head,row,row].join("\n"));
  const ok=run("raw-formal","--day",day,"--captured",captured,duplicate);
  assert.equal(ok.status,0,ok.stderr);
  assert.equal(JSON.parse(ok.stdout).records.length,1);
  const conflict=csv("冲突",[head,row,row.replace(",100,",",101,")].join("\n"));
  const bad=run("raw-formal","--day",day,"--captured",captured,conflict);
  assert.equal(bad.status,1);
  assert.equal(bad.stdout,"");
  assert.match(bad.stderr,/冲突|不一致/);
  const finance=csv("财务",[head+",成交金额",row+",999999"].join("\n"));
  const money=run("raw-formal","--day",day,"--captured",captured,finance);
  assert.equal(money.status,1);
  assert.equal(money.stdout,"");
  assert.doesNotMatch(money.stderr,/999999/);
  assert.match(money.stderr,/财务|金额/);
  const claimedDay=csv("业务日期",[head.replace("报表日期","业务日期"),row].join("\n"));
  const claimed=run("raw-formal","--day",day,"--captured",captured,claimedDay);
  assert.equal(claimed.status,1);
  assert.equal(claimed.stdout,"");
  assert.match(claimed.stderr,/报表实际日期|未核准列/);
  const countUnit=csv("次数单位",[head,row.replace(",100,",",100次,")].join("\n"));
  const unit=run("raw-formal","--day",day,"--captured",captured,countUnit);
  assert.equal(unit.status,1);
  assert.equal(unit.stdout,"");
  assert.match(unit.stderr,/次数/);
  const multiDate=csv("文件级日期不唯一",[
    `报表日期,${day},${day}`,
    "门店,平台,曝光人数,新增收藏,新增评价",
    row.split(",").filter((_,i)=>i!==2).join(","),
  ].join("\n"));
  const multi=run("raw-formal","--day",day,"--captured",captured,multiDate);
  assert.equal(multi.status,1);
  assert.equal(multi.stdout,"");
  assert.match(multi.stderr,/单一|日期/);
});
