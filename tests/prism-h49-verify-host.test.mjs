import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// 1734M 生产宿主端口：verifyFeedPorts 三路接真实只读宿主函数。
// 虚构 invoke/装载器替身——核：缺配置诚实抛错不虚构通过；F 走真实
// reconcileDailyOriginals；G 走真实 verifyReviewBatch；H 走真实
// makeTakeoverPanelFeedHost；端口产出与消费层契约一致。
const result=await build({stdin:{contents:'export {createH49ProductionVerifyPorts,h49DailyReportTable,h49DailyExpectations} from "./src/prism-h49-verify-host";export {buildH49VerifyFeedInput} from "./src/prism-verify-feed-consumer";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const DAY="2026-12-19";
const LOC=(store,platform)=>({store,platform,accountAlias:"main",businessDay:DAY,reportType:"日报",metricVersion:"v1"});

// hive_lark_list 虚构响应：矩阵形态 {ok,data:{fields,data,record_id_list}}
function larkMatrix(rows){
  const fields=["记录ID","门店","平台","业务日期","曝光人数","新增收藏","新增评价","来源","写入方版本","采集时间"];
  return JSON.stringify({ok:true,data:{fields,data:rows.map(r=>[r[0],r[1],r[2],r[3],r[4],r[5],r[6],r[7],r[8],r[9]]),record_id_list:rows.map(r=>r[0])}});
}

test("缺 invoke/表目标/期望/装载器——三路端口诚实抛错，消费层显示未接入不产通过",async()=>{
  const ports=p.createH49ProductionVerifyPorts({businessDay:()=>DAY});
  for(const name of ["feishu","reviews","takeovers"]){
    await assert.rejects(()=>ports[name](),/未|无|缺/);
  }
  const {input,report}=await p.buildH49VerifyFeedInput(ports,{businessDay:DAY});
  assert.equal(report.fed,false);
  assert.ok(report.blocked.length>=3);
  assert.equal(input.feishu,undefined);
  assert.equal(input.reviews,undefined);
  assert.equal(input.takeovers,undefined);
});

test("F 端口：hive_lark_list 真实读口→reconcileDailyOriginals→消费层 channels",async()=>{
  const calls=[];
  const invoke=async(cmd,args)=>{
    calls.push({cmd,args});
    // 只对业务日过滤返回：苏杭汇/抖音来客 有完整行；其余渠道空
    return larkMatrix([
      ["recA","苏杭汇","抖音来客",DAY,100,5,2,"prism-controlled",1,Date.parse(DAY+"T09:00:00+08:00")],
    ]);
  };
  const expected=[LOC("苏杭汇","抖音来客"),LOC("苏杭汇","美团经营宝")].map(l=>({locator:l,expectedFields:["曝光人数","新增收藏","新增评价"]}));
  const ports=p.createH49ProductionVerifyPorts({
    invoke,businessDay:()=>DAY,dailyTable:{baseToken:"b",tableId:"t"},expected:()=>expected,
  });
  const out=await ports.feishu();
  assert.equal(out.businessDay,DAY);
  assert.equal(out.channels.length,2);
  const okCh=out.channels.find(c=>c.locator.store==="苏杭汇"&&c.locator.platform==="抖音来客");
  const missCh=out.channels.find(c=>c.locator.platform==="美团经营宝");
  assert.equal(okCh.status,"ok");
  assert.equal(missCh.status,"missing");
  assert.ok(calls.every(c=>c.cmd==="hive_lark_list")); // 只读命令，无写路径
  // 端到端进消费层
  const {input,report}=await p.buildH49VerifyFeedInput({feishu:ports.feishu},{businessDay:DAY});
  assert.equal(report.fed,true);
  assert.equal(input.feishu.channels.length,2);
});

test("G 端口：注入真实批次输入→verifyReviewBatch→消费层 reviewsFeed",async()=>{
  const batch={
    batchDay:DAY,generatedAtMs:Date.parse("2026-12-20T10:00:00+08:00"),
    replies:{replies:{r1:{store_id:"S1",platform:"抖音来客",review_id:"rv1",state:"displayed",displayed_at:"2026-12-19T21:40:00+08:00"}}},
    readback:[],now:Date.parse("2026-12-20T10:00:00+08:00"),
  };
  const ports=p.createH49ProductionVerifyPorts({
    businessDay:()=>DAY,loadReviewBatch:async()=>batch,
  });
  const out=await ports.reviews();
  assert.equal(out.batchDay,DAY);
  assert.ok(Array.isArray(out.reviewsFeed.entries));
  const {input,report}=await p.buildH49VerifyFeedInput({reviews:ports.reviews},{businessDay:DAY});
  assert.equal(report.fed,true);
  assert.equal(input.reviews.entries.length,out.reviewsFeed.entries.length);
});

test("H 端口：注入快照→makeTakeoverPanelFeedHost→feed 结构符消费层",async()=>{
  const snap={sessions:[],events:[],at:Date.parse("2026-12-20T10:00:00+08:00"),source:"ops_report.status_json"};
  const ports=p.createH49ProductionVerifyPorts({
    businessDay:()=>DAY,loadTakeoverSnapshots:async()=>[snap],takeoverSource:"test-host",
  });
  const out=await ports.takeovers();
  assert.ok(out.takeovers&&Array.isArray(out.takeovers.keys));
  assert.equal(typeof out.simulated,"boolean");
  const {input,report}=await p.buildH49VerifyFeedInput({takeovers:ports.takeovers},{businessDay:DAY});
  assert.equal(report.fed,true);
  assert.ok(input.takeovers);
});

test("h49DailyExpectations：advisorRoutes 十渠道×当日，expectedFields 固定三项",()=>{
  const ex=p.h49DailyExpectations(DAY);
  assert.equal(ex.length,10);
  assert.ok(ex.every(e=>e.locator.businessDay===DAY&&e.expectedFields.length===3));
  assert.ok(ex.some(e=>e.locator.store==="PARTYKING钜潮荟"&&e.locator.platform==="抖音来客"));
});

// ── H51F1 十路定向：误报复现与修复验收 ─────────────────────────────
// 逐路注入十渠道虚构行，核：缺日期/无record_id_list/负值绝不误报；
// 每轮一次完整分页建索引（十渠道≠十次读表）；零值保留；复验绝不确认。
const CAP=Date.parse(DAY+"T09:00:00+08:00");
function rows10(mut=(r)=>r){
  return p.h49DailyExpectations(DAY).map((e,i)=>mut(
    ["rec"+i,e.locator.store,e.locator.platform,DAY,100+i,5,2,"prism-controlled",1,CAP],i));
}
function backend(rows,{paginate=false,noIds=false}={}){
  const calls=[];
  return {calls,invoke:async(cmd,args)=>{
    calls.push({cmd,args});
    const fields=["记录ID","门店","平台","业务日期","曝光人数","新增收藏","新增评价","来源","写入方版本","采集时间"];
    if(noIds)return JSON.stringify({ok:true,data:{fields,data:rows.map(r=>[...r])}});
    if(!paginate)return JSON.stringify({ok:true,data:{fields,data:rows.map(r=>[...r]),record_id_list:rows.map(r=>r[0]),has_more:false}});
    // 分页仿真：limit/offset+has_more
    const limit=3,offset=Number(args?.offset)||0; // 服务端页尺寸独立于请求 limit
    const slice=rows.slice(offset,offset+limit);
    return JSON.stringify({ok:true,data:{fields,data:slice.map(r=>[...r]),
      record_id_list:slice.map(r=>r[0]),has_more:offset+limit<rows.length}});
  }};
}
function ports10(invoke){
  return p.createH49ProductionVerifyPorts({
    invoke,businessDay:()=>DAY,dailyTable:{baseToken:"b",tableId:"t"},
    expected:()=>p.h49DailyExpectations(DAY)});
}

test("H51F1 误报复现·缺日期：十路行业务日期为空——绝无一渠道 ok",async()=>{
  const {invoke}=backend(rows10(r=>(r[3]="",r)));
  const out=await ports10(invoke).feishu();
  assert.equal(out.channels.length,10);
  assert.equal(out.summary.ok,0,"缺日期行不得确认");
  assert.ok(out.channels.every(c=>c.status!=="ok"&&c.status!=="late"));
});

test("H51F1 误报复现·无record_id_list：无原件行号绝不确认",async()=>{
  const {invoke}=backend(rows10(),{noIds:true});
  const out=await ports10(invoke).feishu();
  assert.equal(out.summary.ok,0,"无行号行不得确认");
  assert.ok(out.channels.every(c=>c.status!=="ok"&&c.status!=="late"));
});

test("H51F1 误报复现·曝光为-3：负值不确认为有效指标",async()=>{
  const {invoke}=backend(rows10(r=>(r[4]=-3,r)));
  const out=await ports10(invoke).feishu();
  assert.equal(out.summary.ok,0,"负值渠道不得 ok");
  assert.ok(out.channels.every(c=>c.missingFields.includes("曝光人数")),
    "负值按缺项列名");
});

test("H51F1 一表读十次：十渠道每轮一次完整分页建索引",async()=>{
  const {invoke,calls}=backend(rows10());
  const out=await ports10(invoke).feishu();
  assert.equal(out.summary.ok,10,"十路完整行全 ok");
  const listCalls=calls.filter(c=>c.cmd==="hive_lark_list");
  assert.ok(listCalls.length<=2,`一表十读禁止：实际 ${listCalls.length} 次`);
});

test("H51F1 完整分页：跨页行入索引，十渠道两轮页只扫一轮",async()=>{
  const {invoke,calls}=backend(rows10(),{paginate:true});
  const out=await ports10(invoke).feishu();
  assert.equal(out.summary.ok,10,"分页后十路全 ok");
  const listCalls=calls.filter(c=>c.cmd==="hive_lark_list");
  assert.ok(listCalls.length>=2,"分页须翻页");
  assert.ok(listCalls.length<=Math.ceil(10/3)+1,"每轮分页次数有界");
  // 跨页行（第 9/10 渠道）确实入索引
  const last=out.channels.find(c=>c.locator.platform==="抖音来客"&&c.locator.store==="PARTYKING钜潮荟");
  assert.equal(last.status,"ok");
});

test("H51F1 拒重复：同键两行→duplicate 不确认",async()=>{
  const rows=rows10();
  rows.push(["recX","苏杭汇","抖音来客",DAY,100,5,2,"prism-controlled",1,CAP]);
  const {invoke}=backend(rows);
  const out=await ports10(invoke).feishu();
  const dup=out.channels.find(c=>c.locator.store==="苏杭汇"&&c.locator.platform==="抖音来客");
  assert.equal(dup.status,"duplicate");
  assert.equal(out.summary.ok,9);
});

test("H51F1 拒错日：原件自报异日不冲抵当日",async()=>{
  const {invoke}=backend(rows10(r=>(r[3]="2026-12-18",r)));
  const out=await ports10(invoke).feishu();
  assert.equal(out.summary.ok,0);
  assert.ok(out.channels.every(c=>c.status!=="ok"));
});

test("H51F1 非负安全整数：浮点/NaN/非有限均无效，零保留",async()=>{
  // 零值全零行→ok（零保留）
  const zero=await ports10(backend(rows10(r=>(r[4]=0,r[5]=0,r[6]=0,r))).invoke).feishu();
  assert.equal(zero.summary.ok,10,"零为有效值");
  // 浮点→缺项
  const fl=await ports10(backend(rows10(r=>(r[4]=3.5,r))).invoke).feishu();
  assert.equal(fl.summary.ok,0,"浮点非安全整数");
  assert.ok(fl.channels.every(c=>c.missingFields.includes("曝光人数")));
  // NaN→缺项
  const nan=await ports10(backend(rows10(r=>(r[4]=NaN,r))).invoke).feishu();
  assert.equal(nan.summary.ok,0,"NaN 不得算有值");
});

test("H51F1 复验错误输入绝不确认：端到端进消费层无通过标注",async()=>{
  const bad=backend(rows10(r=>(r[3]="",r[4]=-3,r)));
  const ports=ports10(bad.invoke);
  const {input,report}=await p.buildH49VerifyFeedInput({feishu:ports.feishu},{businessDay:DAY});
  assert.equal(report.fed,true,"对账可喂数——但以阻塞口径");
  const chans=input.feishu.channels;
  assert.equal(chans.length,10);
  assert.ok(chans.every(c=>c.status!=="ok"),"消费层无 ok");
  assert.ok(chans.every(c=>c.blockReason&&c.blockReason.length>0),"逐渠道带阻塞原因");
});

test("H51F1 分页不可信：翻页重复行号即 unreadable 不截断臆断",async()=>{
  // 虚构端口不支持分页：每页都返回同样首三行
  const rows=rows10();
  const fields=["记录ID","门店","平台","业务日期","曝光人数","新增收藏","新增评价","来源","写入方版本","采集时间"];
  const invoke=async()=>JSON.stringify({ok:true,data:{fields,
    data:rows.slice(0,3).map(r=>[...r]),record_id_list:rows.slice(0,3).map(r=>r[0]),has_more:true}});
  const out=await ports10(invoke).feishu();
  assert.equal(out.summary.ok,0,"分页不可信绝不部分确认");
  assert.ok(out.channels.every(c=>c.status==="unreadable"||c.status==="missing"));
});
