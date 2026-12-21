import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H51Z2（承 1805M）独立巡检反例固化：业务日全空/无 record_id_list/负指标三组注入
// 曾各误报 ok=10/10。修复后：valid 才 ok，缺陷组一律不得 ok。
// 另核：同表同业务日十渠道仅一次 invoke（单扫共享）；日期 epoch ms 归一。
const result=await build({stdin:{contents:'export {createH49ProductionVerifyPorts,h49DailyExpectations} from "./src/prism-h49-verify-host";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const DAY="2026-12-19";
const FIELDS=["记录ID","门店","平台","业务日期","曝光人数","新增收藏","新增评价","来源","写入方版本","采集时间"];
function larkMatrix(rows,ids){
  return JSON.stringify({ok:true,data:{fields:FIELDS,data:rows,record_id_list:ids??rows.map(r=>r[0])}});
}
// 行： [id,门店,平台,业务日期,曝光,收藏,评价,来源,版本,采集时间]
const ROUTES=[["苏杭汇","抖音来客"],["苏杭汇","美团经营宝"],["江南公社","抖音来客"],["江南公社","美团经营宝"],["海屿季","抖音来客"],["海屿季","美团经营宝"],["芝小官","抖音来客"],["芝小官","美团经营宝"],["PARTYKING星悦里","抖音来客"],["PARTYKING钜潮荟","抖音来客"]];
function mkRows(metricVal,dayVal){
  return ROUTES.map(([s,pl],i)=>[`rec${i}`,s,pl,dayVal,metricVal,metricVal,metricVal,"prism-controlled",1,Date.parse(DAY+"T09:00:00+08:00")]);
}
function portsFor(rows,ids,calls){
  const invoke=async(cmd,args)=>{calls.push(cmd);return larkMatrix(rows,ids);};
  return p.createH49ProductionVerifyPorts({
    invoke,businessDay:()=>DAY,dailyTable:{baseToken:"b",tableId:"t"},
    expected:()=>p.h49DailyExpectations(DAY),
  });
}

test("valid：十渠道三指标齐全非负整数→ok=10（对照组）",async()=>{
  const calls=[];
  const out=await portsFor(mkRows(100,DAY),undefined,calls).feishu();
  assert.equal(out.summary.ok,10,"合法输入应全 ok");
  assert.equal(calls.length,1,"十渠道同表同日仅一次完整读取——不得十连 invoke");
});

test("noDay 反例：业务日全空→不得 ok（显式匹配，不回填查询日）",async()=>{
  const calls=[];
  const out=await portsFor(mkRows(100,""),undefined,calls).feishu();
  assert.equal(out.summary.ok,0,"业务日空行不得确认为当日");
  // H51Z2 统一规则：业务日缺失=原件不可确认（unreadable 带原因），不降级为缺项
  assert.equal(out.summary.unreadable,10);
  assert.match(out.channels[0].detail??"",/业务日期缺失或非法/);
});

test("noDay 反例 2：业务日为异日→不得 ok 不得算当日",async()=>{
  const calls=[];
  const out=await portsFor(mkRows(100,"2026-12-18"),undefined,calls).feishu();
  assert.equal(out.summary.ok,0,"异日行不得冲抵当日");
});

test("noID 反例：record_id_list 缺失→全渠道 unreadable 不得 ok",async()=>{
  const calls=[];
  // ids 传空数组——与行数不对应；reconcile 逐渠道捕获为 unreadable（结构性缺陷诚实呈现）
  const out=await portsFor(mkRows(100,DAY),[],calls).feishu();
  assert.equal(out.summary.ok,0,"行身份不可核不得 ok");
  assert.equal(out.summary.unreadable,10,"结构缺陷应全渠道 unreadable");
  const ch=out.channels[0];
  assert.match(ch.detail??"",/一一对应|身份/);
});

test("noID 反例 2：ids 短于行数→全渠道 unreadable 不得 ok",async()=>{
  const calls=[];
  const out=await portsFor(mkRows(100,DAY),["rec0"],calls).feishu();
  assert.equal(out.summary.ok,0);
  assert.equal(out.summary.unreadable,10);
});

test("negative 反例：曝光人数 -3→不得 ok（非负安全整数才有效）",async()=>{
  const calls=[];
  const out=await portsFor(mkRows(-3,DAY),undefined,calls).feishu();
  assert.equal(out.summary.ok,0,"负指标不得计齐项");
});

test("fraction 反例：指标 1.5→不得 ok（非整数无效）",async()=>{
  const calls=[];
  const out=await portsFor(mkRows(1.5,DAY),undefined,calls).feishu();
  assert.equal(out.summary.ok,0,"小数指标不得计齐项");
});

test("zero 合法：三指标全 0→ok（真实零是有效值）",async()=>{
  const calls=[];
  const out=await portsFor(mkRows(0,DAY),undefined,calls).feishu();
  assert.equal(out.summary.ok,10,"0 是合法指标值");
});

test("epoch ms 业务日归一：数字日期单元格正确识别当日",async()=>{
  const calls=[];
  const epochDay=Date.parse(DAY+"T00:00:00+08:00");
  const rows=ROUTES.map(([s,pl],i)=>[`rec${i}`,s,pl,epochDay,100,5,2,"prism-controlled",1,Date.parse(DAY+"T09:00:00+08:00")]);
  const out=await portsFor(rows,undefined,calls).feishu();
  assert.equal(out.summary.ok,10,"epoch ms 日期应归一为当日");
});

test("混合：一店行缺业务日而其余齐全→仅该渠道不 ok，其余渠道不受影响",async()=>{
  const calls=[];
  const rows=mkRows(100,DAY);
  rows[0][3]=""; // 苏杭汇抖音来客 业务日空
  const out=await portsFor(rows,undefined,calls).feishu();
  assert.equal(out.summary.ok,9);
  const bad=out.channels.find(c=>c.locator.store==="苏杭汇"&&c.locator.platform==="抖音来客");
  assert.notEqual(bad.status,"ok","缺陷渠道不得 ok");
});

// ── H51Z2 独立复测补充反例：单个非法行号不得借重复判定才被拦；截断日期；来源 ──
test("H51Z2 单个 null 行号：仅该渠道不可读，绝不 String(null) 洗白",async()=>{
  const calls=[];
  const rows=mkRows(100,DAY);
  const ids=rows.map(r=>r[0]); ids[2]=null;
  const out=await portsFor(rows,ids,calls).feishu();
  assert.equal(out.summary.ok,9);
  const bad=out.channels.find(c=>c.locator.store==="江南公社"&&c.locator.platform==="抖音来客");
  assert.equal(bad.status,"unreadable");
  assert.match(bad.detail,/行号非法/);
  assert.equal(calls.length,1);
});

test("H51Z2 单个空格行号/字面 'null'：均拒",async()=>{
  for(const badId of [" "," rec2","null","undefined",""]){
    const rows=mkRows(100,DAY);
    const ids=rows.map(r=>r[0]); ids[2]=badId;
    const out=await portsFor(rows,ids,[]).feishu();
    assert.equal(out.summary.ok,9,`行号 ${JSON.stringify(badId)} 不得确认`);
  }
});

test("H51Z2 截断日期 2026-12-199 / 非真实日历日：拒，不得 slice 冒充",async()=>{
  for(const d of [DAY+"9",DAY+"x","2026-02-30","2026-13-01","20261219"]){
    const out=await portsFor(mkRows(100,d),undefined,[]).feishu();
    assert.equal(out.summary.ok,0,`日期 ${d} 不得确认`);
  }
});

test("H51Z2 带时间后缀日期合法：2026-12-19 00:00:00 / ISO 视为当日",async()=>{
  for(const d of [DAY+" 00:00:00",DAY+"T00:00:00+08:00","2026/12/19"]){
    const out=await portsFor(mkRows(100,d),undefined,[]).feishu();
    assert.equal(out.summary.ok,10,`日期 ${d} 应归一为当日`);
  }
});

test("H51Z2 来源：模拟/人工/空/多值一律不可确认",async()=>{
  for(const src of ["mock-readback","simulated","manual","",null,["prism-controlled","manual"]]){
    const rows=mkRows(100,DAY).map(r=>{r[7]=src;return r;});
    const calls=[];
    const out=await portsFor(rows,undefined,calls).feishu();
    assert.equal(out.summary.ok,0,`来源 ${JSON.stringify(src)} 不得确认`);
    assert.equal(out.summary.unreadable,10);
    assert.equal(calls.length,1);
  }
});

test("H51Z2 门店多值单元格：歧义渠道不可读，不取首值",async()=>{
  const rows=mkRows(100,DAY);
  rows[0][1]=["苏杭汇","其他店"];
  const out=await portsFor(rows,undefined,[]).feishu();
  assert.equal(out.summary.ok,9);
  const bad=out.channels.find(c=>c.locator.store==="苏杭汇"&&c.locator.platform==="抖音来客");
  assert.equal(bad.status,"unreadable");
  assert.match(bad.detail,/多值歧义/);
});

test("H51Z2 门店空行：无法归属→整读不可信，全渠道不可读、仍单次读取",async()=>{
  const rows=mkRows(100,DAY);
  rows.push(["recX","","抖音来客",DAY,1,1,1,"prism-controlled",1,0]);
  const calls=[];
  const out=await portsFor(rows,undefined,calls).feishu();
  assert.equal(out.summary.ok,0);
  assert.equal(out.summary.unreadable,10);
  assert.equal(calls.length,1);
});

test("H51Z2 上游 ok:false / 缺矩阵：全渠道不可读、单次读取",async()=>{
  for(const payload of [{ok:false,data:{fields:FIELDS,data:mkRows(100,DAY),record_id_list:mkRows(100,DAY).map(r=>r[0])}},{ok:true},{ok:true,data:{fields:FIELDS}},{fields:FIELDS,data:mkRows(100,DAY)}]){
    const calls=[];
    const ports=p.createH49ProductionVerifyPorts({invoke:async(c)=>{calls.push(c);return payload;},businessDay:()=>DAY,dailyTable:{baseToken:"b",tableId:"t"},expected:()=>p.h49DailyExpectations(DAY)});
    const out=await ports.feishu();
    assert.equal(out.summary.ok,0);
    assert.equal(out.summary.unreadable,10);
    assert.equal(calls.length,1,"失败也只读一次");
  }
});

test("H51Z2 指标数字串/对象：非法不冒充数值",async()=>{
  for(const v of ["100",{value:1},true]){
    const out=await portsFor(mkRows(v,DAY),undefined,[]).feishu();
    assert.equal(out.summary.ok,0);
  }
});

test("H51Z2 Rust 读口上报不可解析行：整读不可信，十渠道不可读",async()=>{
  const rows=mkRows(100,DAY);
  const calls=[];
  const ports=p.createH49ProductionVerifyPorts({invoke:async(c)=>{calls.push(c);return {ok:true,data:{fields:FIELDS,data:rows,record_id_list:rows.map(r=>r[0]),skipped_lines:1}};},businessDay:()=>DAY,dailyTable:{baseToken:"b",tableId:"t"},expected:()=>p.h49DailyExpectations(DAY)});
  const out=await ports.feishu();
  assert.equal(out.summary.ok,0);
  assert.equal(out.summary.unreadable,10);
  assert.match(out.channels[0].detail,/不可解析行/);
  assert.equal(calls.length,1);
});
