import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H53-DF 宿主接线验收：reviewId 复合键关联（跨店不覆盖）、一次快照核十路、
// 缺页不通过、不重复查首页。仅虚构数据离线。
const result=await build({stdin:{contents:'export {createH49ProductionVerifyPorts,h49DailyExpectations} from "./src/prism-h49-verify-host";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const DAY="2026-12-19";

// 两店同 reviewId「rv-x」：suhanghui 有可见探针证据（visible_confirmed），
// jiangnan 无证据（应降级 status_unknown）。单键关联会让 jiangnan 错配到
// suhanghui 的通过终态，displayed 冒充通过。
function crossStoreBatch(){
  return {windowsLedger:[
    {platform:"douyin",store_id:"suhanghui",review_id:"rv-x",original_version:"v1",state:"displayed",updated_at:"2026-12-19T14:30:00Z",evidence:{path:"e.png"},sha256:"x"},
    {platform:"douyin",store_id:"jiangnan",review_id:"rv-x",original_version:"v1",state:"displayed",updated_at:"2026-12-19T14:31:00Z",evidence:{path:"e2.png"},sha256:"x2"},
  ],batchDay:DAY,
  recheckProofs:[
    {type:"visible",storeId:"suhanghui",platform:"douyin",reviewId:"rv-x",observedAtMs:Date.parse("2026-12-19T15:05:00Z"),digest:"d1"},
  ]};
}

test("H53-DF 跨店同 reviewId：无证据店不得以他店终态冒充通过",async()=>{
  const batch=crossStoreBatch();
  batch.jobId="batch-"+DAY;
  for(const row of batch.windowsLedger){
    row.job_id=batch.jobId;
    row.batch_day=DAY;
    row.submitted_at="2026-12-19T14:15:00Z";
    row.displayed_at=row.updated_at;
    row.display_digest="seen-"+row.store_id;
  }
  const ports=p.createH49ProductionVerifyPorts({loadReviewBatch:async()=>batch});
  const out=await ports.reviews();
  const su=out.reviewsFeed.entries.find(e=>e.storeId==="suhanghui"&&e.reviewId==="rv-x");
  const jn=out.reviewsFeed.entries.find(e=>e.storeId==="jiangnan"&&e.reviewId==="rv-x");
  assert.ok(su&&jn,"两店条目俱在");
  assert.notEqual(jn.stage,"displayed","jiangnan 无证据——displayed 须被降级");
  assert.equal(jn.stage,"status_unknown","jiangnan 应按自身终态降级");
  assert.equal(jn.stageLabel,"displayed_unprobed","jiangnan 终态须为自身 displayed_unprobed");
  // suhanghui 有证据——保持原样不降级（pass 终态）
  assert.equal(su.stage,"displayed","同批次且有对应平台证明的门店才能计展示");
  // missing 仍按各自键阻断
  assert.ok(out.missing.some(m=>m.reviewId==="rv-x"&&/jiangnan/.test(String(m.key??""))&&m.item==="terminal_unproven"),
    "jiangnan 未证须进 missing");
});

test("H53-DF 同店同 reviewId 多版本：关联歧义失败关闭，不冒充通过",async()=>{
  const batch={windowsLedger:[
    {platform:"douyin",store_id:"suhanghui",review_id:"rv-v",original_version:"v1",state:"displayed",updated_at:"2026-12-19T14:30:00Z",evidence:{path:"e.png"},sha256:"x"},
    {platform:"douyin",store_id:"suhanghui",review_id:"rv-v",original_version:"v2",state:"displayed",updated_at:"2026-12-19T14:35:00Z",evidence:{path:"e.png"},sha256:"x"},
  ],batchDay:DAY,
  recheckProofs:[
    {type:"visible",storeId:"suhanghui",platform:"douyin",reviewId:"rv-v",replyVersion:"v1",observedAtMs:Date.parse("2026-12-19T15:05:00Z"),digest:"d1"},
  ]};
  const ports=p.createH49ProductionVerifyPorts({loadReviewBatch:async()=>batch});
  const out=await ports.reviews();
  const v1=out.reviewsFeed.entries.filter(e=>e.reviewId==="rv-v");
  assert.equal(v1.length,2,"两版本俱在");
  // v1 有探针证据、v2 无——两版本不得共用同一终态：至少 v2 须降级
  const degraded=v1.filter(e=>e.stage==="status_unknown"||e.stage==="conflict");
  assert.ok(degraded.length>=1,"无证据版本须降级——多版本歧义不得全部放行");
});

// ── 飞书路：一次快照核十路 / 缺页不通过 / 不重复查首页 ──────────────
const FIELDS=["记录ID","门店","平台","业务日期","曝光人数","新增收藏","新增评价","来源","写入方版本","采集时间"];
function tenRows(){
  return p.h49DailyExpectations(DAY).map((e,i)=>
    ["rec"+i,e.locator.store,e.locator.platform,DAY,100+i,5,2,"prism-controlled",1,Date.parse(DAY+"T09:00:00+08:00")]);
}
function pagedBackend(rows,pageSize,calls){
  return async(cmd,args)=>{
    if(cmd!=="hive_lark_list")throw new Error("unexpected "+cmd);
    const offset=Number(args?.offset)||0;
    calls.push({offset,limit:Number(args?.limit)||0});
    const slice=rows.slice(offset,offset+pageSize);
    return {ok:true,data:{fields:FIELDS,data:slice.map(r=>[...r]),
      record_id_list:slice.map(r=>r[0]),has_more:offset+pageSize<rows.length}};
  };
}

test("H53-DF 一次快照核十路：分页 offset 严格递增，首页绝不重查",async()=>{
  const calls=[];
  const invoke=pagedBackend(tenRows(),3,calls);
  const ports=p.createH49ProductionVerifyPorts({invoke,businessDay:()=>DAY,
    dailyTable:{baseToken:"b",tableId:"t"},expected:()=>p.h49DailyExpectations(DAY)});
  const out=await ports.feishu();
  assert.equal(out.summary.ok,10);
  const offsets=calls.map(c=>c.offset);
  assert.deepEqual(offsets,[0,3,6,9],"offset 须严格递增不回头");
  assert.equal(new Set(offsets).size,offsets.length,"任何页不得重查");
  // 同轮第二渠道查询不触发新 invoke
  const n=calls.length;
  const port2=p.createH49ProductionVerifyPorts({invoke,businessDay:()=>DAY,
    dailyTable:{baseToken:"b",tableId:"t"},expected:()=>p.h49DailyExpectations(DAY)});
  await port2.feishu();
  assert.equal(calls.length,n*2,"新一轮=新快照；同轮内不重扫");
});

test("H53-DF 缺页不通过：中间页空页续页/超页上限/列序漂移均 unreadable",async()=>{
  const rows=tenRows();
  // 空页却 has_more
  const badInvoke=async(cmd,args)=>{
    const offset=Number(args?.offset)||0;
    if(offset===0)return {ok:true,data:{fields:FIELDS,data:rows.slice(0,3).map(r=>[...r]),record_id_list:rows.slice(0,3).map(r=>r[0]),has_more:true}};
    return {ok:true,data:{fields:FIELDS,data:[],record_id_list:[],has_more:true}};
  };
  const ports=p.createH49ProductionVerifyPorts({invoke:badInvoke,businessDay:()=>DAY,
    dailyTable:{baseToken:"b",tableId:"t"},expected:()=>p.h49DailyExpectations(DAY)});
  const out=await ports.feishu();
  assert.equal(out.summary.ok,0,"空页续页不得部分确认");
  assert.equal(out.summary.unreadable,10);
  // 跨页列序漂移
  const driftInvoke=async(cmd,args)=>{
    const offset=Number(args?.offset)||0;
    const f=offset===0?FIELDS:[...FIELDS].reverse();
    const slice=rows.slice(offset,offset+5);
    return {ok:true,data:{fields:f,data:slice.map(r=>[...r]),record_id_list:slice.map(r=>r[0]),has_more:offset+5<rows.length}};
  };
  const out2=await p.createH49ProductionVerifyPorts({invoke:driftInvoke,businessDay:()=>DAY,
    dailyTable:{baseToken:"b",tableId:"t"},expected:()=>p.h49DailyExpectations(DAY)}).feishu();
  assert.equal(out2.summary.ok,0,"列序漂移不得确认");
  assert.equal(out2.summary.unreadable,10);
});

test("H53-DF 重启回读依据：无持久化——新一轮重扫，确认绝不跨轮残留",async()=>{
  // 第一轮：行存在→ok；模拟重启（新宿主实例）后行消失→missing，不 resurrect
  const rows=tenRows();
  let present=true;
  const invoke=async(cmd,args)=>{
    const cur=present?rows:[];
    return {ok:true,data:{fields:FIELDS,data:cur.map(r=>[...r]),record_id_list:cur.map(r=>r[0]),has_more:false}};
  };
  const mk=()=>p.createH49ProductionVerifyPorts({invoke,businessDay:()=>DAY,
    dailyTable:{baseToken:"b",tableId:"t"},expected:()=>p.h49DailyExpectations(DAY)});
  const r1=await mk().feishu();
  assert.equal(r1.summary.ok,10,"首轮行在全 ok");
  present=false; // 行被删/重启后云端正本已无此行
  const r2=await mk().feishu();
  assert.equal(r2.summary.ok,0,"重启后重扫——旧确认不残留");
  assert.equal(r2.summary.missing,10);
});

test("H53-DF 目标唯一性：注入目标原样下达读口，空目标诚实抛错",async()=>{
  const seen=[];
  const invoke=async(cmd,args)=>{seen.push(args);return {ok:true,data:{fields:FIELDS,data:[],record_id_list:[],has_more:false}};};
  await p.createH49ProductionVerifyPorts({invoke,businessDay:()=>DAY,
    dailyTable:{baseToken:"basUNIQUE",tableId:"tblUNIQUE"},expected:()=>p.h49DailyExpectations(DAY)}).feishu();
  assert.ok(seen.length>=1);
  assert.ok(seen.every(a=>a.baseToken==="basUNIQUE"&&a.tableId==="tblUNIQUE"),
    "每次读取须同一注入目标——不替换不猜测");
  // 空目标→抛错（消费层显示未接入，绝不自动选表）
  await assert.rejects(()=>p.createH49ProductionVerifyPorts({invoke,businessDay:()=>DAY,
    dailyTable:null,expected:()=>p.h49DailyExpectations(DAY)}).feishu(),/未配置/);
});

test("H53-FG 有展示佐证但缺批次依据的旧台账只回查，不计本批",async()=>{
  const ports=p.createH49ProductionVerifyPorts({loadReviewBatch:async()=>crossStoreBatch()});
  const out=await ports.reviews();
  assert.equal(out.reviewsFeed.entries.length,2);
  assert.equal(out.counts.displayed,0);
  for(const e of out.reviewsFeed.entries){
    assert.equal(e.stage,"status_unknown");
    assert.equal(e.sendAllowed,false);
  }
  assert.ok(out.missing.some(m=>m.item==="batch_unbound"));
});

for (const manual of [true,false]) {
  test("H53-FG 已回查的"+(manual?"人工回复":"超时可见回复")+"不得重复等待或计为新批次通过",async()=>{
    const batch=crossStoreBatch();
    batch.windowsLedger=[{...batch.windowsLedger[0],state:"submission_unknown"}];
    if(manual) batch.recheckProofs=[{type:"manual_reply",storeId:"suhanghui",platform:"douyin",reviewId:"rv-x",atMs:Date.parse("2026-12-19T15:00:00Z"),batchDay:DAY,ref:"manual-1"}];
    const out=await p.createH49ProductionVerifyPorts({loadReviewBatch:async()=>batch}).reviews();
    assert.equal(out.terminal.entries[0].terminal,manual?"manual_replied":"unknown_then_visible");
    assert.equal(out.pass.counts.passed,0);
    assert.equal(out.pass.counts.skipped,1);
    assert.equal(out.reviewsFeed.entries[0].sendAllowed,false);
    assert.equal(out.reviewsFeed.entries[0].stage,"skipped");
    assert.ok(!out.missing.some(m=>m.item==="terminal_unproven"));
  });
}
