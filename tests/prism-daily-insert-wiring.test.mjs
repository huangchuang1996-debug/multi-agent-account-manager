import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H49-F 1742F 接线就绪只读审计专项：对照 larkDailyInsertDeps 适配原表准确列类型。
// 消费 W02 导出契约（离线 JSON/矩阵），缺唯一目标或字段类型保留具体阻塞；
// ready 接线须真实贯通 larkDailyInsertDeps→insertDailyReportRow。
const result=await build({stdin:{contents:'export * as store from "./src/prism-feishu-store";export * as di from "./src/prism-lark-daily-insert";export * as wire0 from "./src/prism-daily-insert-wiring";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const {store,di,wire0}=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const DAY="2026-12-20";
const COLS=["记录ID","门店","平台","业务日期","曝光人数","新增收藏","新增评价","来源"];
const exp0=(over={})=>({format:"prism-feishu-table-export/v1",
  table:{tableId:"tblDaily",baseToken:"basX"},exportedAt:"2026-12-20T22:00:00+08:00",
  fields:COLS,
  rows:[{"记录ID":"recA","门店":"store-shh","平台":"douyin-laike","业务日期":DAY,
    "曝光人数":120,"新增收藏":45,"新增评价":9,"来源":"prism-controlled"}],
  ...over});
const expect0={table:{tableId:"tblDaily",baseToken:"basX"},businessDay:DAY};

test("ready 路径：文本三列接线贯通 larkDailyInsertDeps 端到端",async()=>{
  const v=wire0.prepareDailyInsertWiring({
    export:exp0(),expect:expect0,
    declaredTypes:{store:"text",platform:"text",businessDay:"text"}});
  assert.equal(v.verdict,"ready",JSON.stringify(v.blockers));
  assert.equal(v.wiring.baseToken,"basX");
  assert.equal(v.wiring.tableId,"tblDaily");
  assert.deepEqual(v.wiring.fieldTypes,{store:"text",platform:"text",businessDay:"text"});
  assert.ok(v.wiring.gaps.length>=3,"剩余缺口须明列（profile/cliAs/证据）");
  // 接线真实贯通：用 verdict 的 fieldTypes 构造 deps 并跑通插入
  const table=new Map();
  let seq=0;
  const exec=async(bin,args)=>{
    const cmd=args.find(a=>a.startsWith("+"));
    const flag=f=>{const i=args.indexOf(f);return i>=0?args[i+1]:undefined;};
    if(cmd==="+record-list"){
      const filter=JSON.parse(flag("--filter-json"));
      const match=[...table.entries()].filter(([,f])=>filter.conditions.every(([fd,,val])=>f[fd]===val));
      const schema=COLS;
      return {stdout:JSON.stringify({ok:true,data:{fields:schema,
        data:match.map(([,f])=>schema.map(c=>f[c])),record_id_list:match.map(([rid])=>rid),has_more:false}})};
    }
    if(cmd==="+record-batch-create"){
      const cell=JSON.parse(flag("--json")).create_records[0];
      const rid="recN"+(++seq);table.set(rid,{...cell,"记录ID":rid,"来源":"prism-controlled"});
      return {stdout:JSON.stringify({ok:true,data:{record_id_list:[rid]}})};
    }
    if(cmd==="+record-get"){
      const rid=flag("--record-id");const f=table.get(rid);
      return {stdout:JSON.stringify({ok:true,data:{fields:COLS,
        data:f?[COLS.map(c=>f[c])]:[],record_id_list:f?[rid]:[],has_more:false}})};
    }
    throw new Error("unexpected "+cmd);
  };
  const deps=di.larkDailyInsertDeps({exec,profile:"p1",cliAs:"bot",
    baseToken:v.wiring.baseToken,tableId:v.wiring.tableId,pageSize:50,
    fieldTypes:v.wiring.fieldTypes,
    transportEvidence:{idempotentInsertOnly:true,fullPagination:true}});
  const host=store.dailyReportHostAdapter(deps,{tableId:v.wiring.tableId,businessDay:DAY});
  const r=await store.insertDailyReportRow(host,
    {store:"store-mt",platform:"meituan",businessDay:DAY},
    {metrics:{"曝光人数":80,"新增收藏":30,"新增评价":6},approved:true,
     declaredStore:"store-mt",declaredDay:DAY,batchId:"batch-1742"});
  assert.equal(r.status,"inserted","wiring 接线端到端可插入");
  const cell=[...table.values()][0];
  assert.equal(cell["门店"],"store-mt");
  assert.equal(cell["曝光人数"],80);
  assert.equal(cell.batchId,undefined,"白名单不携带批次");
});

test("缺唯一目标：导出缺表身份/期望与导出不符均具体阻塞",async()=>{
  const noId=wire0.prepareDailyInsertWiring({export:exp0({table:{tableId:"",baseToken:""}}),
    declaredTypes:{store:"text",platform:"text",businessDay:"text"}});
  assert.equal(noId.verdict,"blocked");
  assert.ok(noId.blockers.some(b=>b.code==="unique-target"&&/表身份/.test(b.detail)));
  // 不得自动选表：期望表与导出表不符→阻塞而非择优
  const clash=wire0.prepareDailyInsertWiring({export:exp0(),
    expect:{table:{tableId:"tblOTHER",baseToken:"basX"},businessDay:DAY},
    declaredTypes:{store:"text",platform:"text",businessDay:"text"}});
  assert.equal(clash.verdict,"blocked");
  assert.ok(clash.blockers.some(b=>b.code==="unique-target"&&/不符|冲突/.test(b.detail)));
});

test("缺字段类型：未声明逐项保留具体阻塞",async()=>{
  const v=wire0.prepareDailyInsertWiring({export:exp0(),expect:expect0});
  assert.equal(v.verdict,"blocked");
  const codes=v.blockers.filter(b=>b.code==="field-type-undeclared");
  assert.equal(codes.length,3,"三列逐一明列");
  assert.ok(codes.some(b=>/门店/.test(b.detail))&&codes.some(b=>/业务日期/.test(b.detail)));
  assert.ok(JSON.stringify(v.blockers).includes("field-list")||JSON.stringify(v.blockers).includes("实证"),
    "阻塞须指向只读 field-list 实证路径");
});

test("形态冲突：声明类型与导出取值形状硬冲突即阻塞",async()=>{
  // 门店声明 text 但导出值为数组
  const arr=exp0();arr.rows[0]["门店"]=["store-shh"];
  const v1=wire0.prepareDailyInsertWiring({export:arr,expect:expect0,
    declaredTypes:{store:"text",platform:"text",businessDay:"text"}});
  assert.equal(v1.verdict,"blocked");
  assert.ok(v1.blockers.some(b=>b.code==="field-type-conflict"&&/门店/.test(b.detail)));
  // select 声明+数组值→一致放行
  const v2=wire0.prepareDailyInsertWiring({export:arr,expect:expect0,
    declaredTypes:{store:"select",platform:"text",businessDay:"text"}});
  assert.equal(v2.verdict,"ready");
  assert.deepEqual(v2.wiring.fieldTypes.store,"select");
  // 多选声明→明确不支持
  const v3=wire0.prepareDailyInsertWiring({export:arr,expect:expect0,
    declaredTypes:{store:"multiselect",platform:"text",businessDay:"text"}});
  assert.equal(v3.verdict,"blocked");
  assert.ok(v3.blockers.some(b=>/多选|multiselect/.test(b.detail)));
});

test("date 列接线：声明 date 放行并标明 dateCodec 缺口",async()=>{
  const v=wire0.prepareDailyInsertWiring({export:exp0(),expect:expect0,
    declaredTypes:{store:"text",platform:"text",businessDay:"date"}});
  assert.equal(v.verdict,"ready");
  assert.equal(v.wiring.fieldTypes.businessDay,"date");
  assert.ok(v.wiring.gaps.some(g=>/dateCodec|编解码/.test(g)),"dateCodec 缺口须明列");
});

test("证据形态记录：业务日期全为YYYY-MM-DD文本如实输出",async()=>{
  const v=wire0.prepareDailyInsertWiring({export:exp0(),expect:expect0,
    declaredTypes:{store:"text",platform:"text",businessDay:"text"}});
  assert.equal(v.verdict,"ready");
  assert.ok(v.evidence.some(e=>/业务日期/.test(e)&&/YYYY-MM-DD|文本/.test(e)));
});

test("导出缺列/空行/矩阵形态：缺列阻塞，矩阵可解析",async()=>{
  const miss=exp0({fields:COLS.filter(c=>c!=="新增评价")});
  const v1=wire0.prepareDailyInsertWiring({export:miss,expect:expect0,
    declaredTypes:{store:"text",platform:"text",businessDay:"text"}});
  assert.equal(v1.verdict,"blocked");
  assert.ok(v1.blockers.some(b=>b.code==="missing-column"&&/新增评价/.test(b.detail)));
  // 空行→无证据
  const empty=exp0({rows:[]});
  const v2=wire0.prepareDailyInsertWiring({export:empty,expect:expect0,
    declaredTypes:{store:"text",platform:"text",businessDay:"text"}});
  assert.equal(v2.verdict,"blocked");
  assert.ok(v2.blockers.some(b=>/无数据行|空/.test(b.detail)));
  // 矩阵形态 rows→data 矩阵
  const e=exp0();delete e.rows;
  e.data=[[ "recA","store-shh","douyin-laike",DAY,120,45,9,"prism-controlled" ]];
  e.record_id_list=["recA"];
  const v3=wire0.prepareDailyInsertWiring({export:e,expect:expect0,
    declaredTypes:{store:"text",platform:"text",businessDay:"text"}});
  assert.equal(v3.verdict,"ready","矩阵形态可解析");
});

test("指标列非数值即阻塞：接线不得信任形状不明的指标列",async()=>{
  const bad=exp0();bad.rows[0]["曝光人数"]="120";
  const v=wire0.prepareDailyInsertWiring({export:bad,expect:expect0,
    declaredTypes:{store:"text",platform:"text",businessDay:"text"}});
  assert.equal(v.verdict,"blocked");
  assert.ok(v.blockers.some(b=>/曝光人数/.test(b.detail)&&/数值/.test(b.detail)));
});
