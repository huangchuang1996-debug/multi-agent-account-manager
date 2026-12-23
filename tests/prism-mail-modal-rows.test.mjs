import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// A00-R4-1224-0347 项1:mailModal 行过滤 UI 层实测——「不要只测 ledger」。
// 派单精确场景:隔离内存渲染传当前单 EF01 的用户派单行,随后仅 EF02 的原图消息,
// 当前单下仍渲染图(修前);同一消息提 EF01 和 EF02 也显示(修前)。
const entry='export * as pipe from "./src/prism-mail-pipeline";';
const bundleResult=await build({stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const EF01="PRISM-CHAT-ABCD1234-EF01";
const EF02="PRISM-CHAT-ABCD1234-EF02";
const HASH_EF01="aa".repeat(32);
const HASH_EF02="bb".repeat(32);
const HASH_ORPHAN="cc".repeat(32);

test("0347项1:EF02 原图消息在 EF01 当前单下不渲染——异单不展示",()=>{
  const {rows,reviewMedia}=p.pipe.filterMailModalRows([
    {content:"已收到回复,原图见附件",media:[{contentSha256:HASH_EF02}]},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,0,"EF02 的图绝不在 EF01 单内渲染");
  assert.equal(reviewMedia.length,1,"异单件逐件进待核");
});

test("0347项1:同单原图渲染且归属 hash 一致——同单可打开原图",()=>{
  const {rows}=p.pipe.filterMailModalRows([
    {content:"答复如下,原图附件",media:[{contentSha256:HASH_EF01}]},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,1,"同单归属图正常渲染");
  assert.equal(rows[0].media.length,1,"归属件进渲染子集");
});

test("0347项1:同一消息提 EF01+EF02 多单一律不渲染——歧义只在待核区",()=>{
  const {rows}=p.pipe.filterMailModalRows([
    {content:`${EF01} ${EF02} 两单回执`},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,0,"多单消息文本行也不渲染——防归属混淆");
});

test("0347项1:未归属媒体(台账无证据)不渲染——pendingMedia 只在待核区",()=>{
  const {rows,reviewMedia}=p.pipe.filterMailModalRows([
    {content:"",media:[{contentSha256:HASH_ORPHAN}]},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,0,"无归属证据的媒体不进单内列表");
  assert.equal(reviewMedia.length,1,"未归属件逐件进待核区");
});

test("0451项2:混合媒体行逐件归属——本单件渲染,异单件剔除进待核(逐件语义取代0347行级连坐)",()=>{
  const {rows,reviewMedia}=p.pipe.filterMailModalRows([
    {content:"两图齐附",media:[{contentSha256:HASH_EF01},{contentSha256:HASH_EF02}]},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,1,"行因本单件保留");
  assert.equal(rows[0].media.length,1,"仅本单归属件渲染");
  assert.equal(rows[0].media[0].contentSha256,HASH_EF01,"渲染件必须是本单件");
  assert.equal(reviewMedia.length,1,"异单件逐件进待核——绝不混入渲染");
});

test("0347项1:含当前单号文本行正常渲染——不误伤",()=>{
  const {rows}=p.pipe.filterMailModalRows([
    {content:`${EF01} 已收到小鲸回复,答复如下:材料`},
  ],EF01,new Set());
  assert.equal(rows.length,1,"单号文本行正常");
});

test("0347项1:异单文本行不渲染",()=>{
  const {rows}=p.pipe.filterMailModalRows([
    {content:`${EF02} 已收到回复`},
  ],EF01,new Set());
  assert.equal(rows.length,0,"EF02 文本行不在 EF01 单内");
});

test("0451项2:无单号纯文本行放行——迟到回信必须可见(块语境归属由调用方切分保证,取代0347误伤连坐)",()=>{
  const {rows}=p.pipe.filterMailModalRows([
    {content:"答复如下:材料已备齐,明日可自取"},
  ],EF01,new Set());
  assert.equal(rows.length,1,"迟到回信常态即无单号纯文——块内 assistant 行不得误伤");
});
test("0451项2:正文明确 EF02 而媒体 hash 属 EF01——显式异单拒绝,EF01 单内不显示该行",()=>{
  const {rows,reviewMedia}=p.pipe.filterMailModalRows([
    {content:`这是 ${EF02} 的原图`,media:[{contentSha256:HASH_EF01}]},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,0,"正文叙事属他单——整行显式拒绝,哪怕配图属本单");
  assert.equal(reviewMedia.length,1,"行内媒体逐件待核存证");
});

test("0451项2:已绑定图+无摘要图混排——只渲染已绑定件,无摘要件不放行",()=>{
  const {rows,reviewMedia}=p.pipe.filterMailModalRows([
    {content:`${EF01} 的图`,media:[{contentSha256:HASH_EF01},{cacheFile:"untracked-no-hash"}]},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,1);
  assert.equal(rows[0].media.length,1,"仅已绑定件进渲染——无摘要件剔除");
  assert.equal(rows[0].media[0].contentSha256,HASH_EF01);
  assert.ok(reviewMedia.some(r=>r.hash==="(无摘要)"),"无摘要件逐件进待核");
});

test("0451项2:只有无摘要媒体的行——媒体不放行,绝无摘要进渲染",()=>{
  const {rows,reviewMedia}=p.pipe.filterMailModalRows([
    {content:`${EF01} 回复`,media:[{cacheFile:"x-no-hash"}]},
  ],EF01,new Set());
  assert.equal(rows.length===0||rows[0].media.length===0,true,"无摘要媒体一件也不放行");
  assert.ok(reviewMedia.some(r=>r.hash==="(无摘要)"));
});
test("0451项2:过滤后媒体保留附件全字段形状——渲染层 url/kind 可用(渲染契约实测)",()=>{
  const {rows}=p.pipe.filterMailModalRows([
    {content:`${EF01} 原图`,media:[{contentSha256:HASH_EF01,kind:"image",url:"https://img.example/x.png",name:"原图.png"}]},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,1);
  const m=rows[0].media[0];
  assert.equal(m.kind,"image","渲染契约:kind 保留");
  assert.equal(m.url,"https://img.example/x.png","渲染契约:url 保留——renderMessageMediaHtml 可直接消费");
  assert.equal(m.contentSha256,HASH_EF01,"归属证据随件保留");
});

test("0451项2:端到端序列——派单脚本场景连续判定,EF01 视图零异单件零无摘要件",()=>{
  // 派单脚本序列:EF01 派单行→EF02 正文+EF01图→EF01+EF02 多单→已绑定+未核混排
  const messages=[
    {content:`${EF01} 已派单,等待回复`},
    {content:`这是 ${EF02} 的原图`,media:[{contentSha256:HASH_EF01,kind:"image",url:"u1"}]},
    {content:`${EF01} ${EF02} 两单对比`,media:[{contentSha256:HASH_EF01,kind:"image",url:"u2"}]},
    {content:`${EF01} 的补充图`,media:[{contentSha256:HASH_EF01,kind:"image",url:"u3"},{cacheFile:"no-hash"}]},
  ];
  const {rows,reviewMedia}=p.pipe.filterMailModalRows(messages,EF01,new Set([HASH_EF01]));
  const renderedUrls=rows.flatMap(r=>r.media.map(m=>m.url));
  assert.ok(!renderedUrls.includes("u1"),"异单正文行媒体绝不渲染——哪怕图属本单");
  assert.ok(!renderedUrls.includes("u2"),"多单歧义行媒体绝不渲染");
  assert.ok(renderedUrls.includes("u3"),"本单归属件正常渲染");
  assert.equal(rows.reduce((n,r)=>n+r.media.length,0),1,"全序列仅一件进渲染——逐件归属收敛");
  assert.ok(reviewMedia.some(r=>r.hash==="(无摘要)"),"无摘要件待核");
  assert.ok(reviewMedia.some(r=>r.hash===HASH_EF01),"歧义/异单行内本单件亦待核存证");
});
test("0451项2:同单追问回信链保留——追问回复(无单号)与原单回信同块可见",()=>{
  const {rows}=p.pipe.filterMailModalRows([
    {content:`${EF01} 已收到,答复如下`},
    {content:"补充:追问的材料清单如下"},  // 同单追问迟到回信——无单号
  ],EF01,new Set());
  assert.equal(rows.length,2,"同单追问回信链完整可见——0347 轮次机成果保留");
});

