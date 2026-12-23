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
  const rows=p.pipe.filterMailModalRows([
    {content:"已收到回复,原图见附件",media:[{contentSha256:HASH_EF02}]},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,0,"EF02 的图绝不在 EF01 单内渲染");
});

test("0347项1:同单原图渲染且归属 hash 一致——同单可打开原图",()=>{
  const rows=p.pipe.filterMailModalRows([
    {content:"答复如下,原图附件",media:[{contentSha256:HASH_EF01}]},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,1,"同单归属图正常渲染");
});

test("0347项1:同一消息提 EF01+EF02 多单一律不渲染——歧义只在待核区",()=>{
  const rows=p.pipe.filterMailModalRows([
    {content:`${EF01} ${EF02} 两单回执`},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,0,"多单消息文本行也不渲染——防归属混淆");
});

test("0347项1:未归属媒体(台账无证据)不渲染——pendingMedia 只在待核区",()=>{
  const rows=p.pipe.filterMailModalRows([
    {content:"",media:[{contentSha256:HASH_ORPHAN}]},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,0,"无归属证据的媒体不进单内列表");
});

test("0347项1:混合媒体行部分异单——整行不渲染(不得半归属展示)",()=>{
  const rows=p.pipe.filterMailModalRows([
    {content:"两图齐附",media:[{contentSha256:HASH_EF01},{contentSha256:HASH_EF02}]},
  ],EF01,new Set([HASH_EF01]));
  assert.equal(rows.length,0,"一行内任一媒体异单即整行拒渲染");
});

test("0347项1:含当前单号文本行正常渲染——不误伤",()=>{
  const rows=p.pipe.filterMailModalRows([
    {content:`${EF01} 已收到小鲸回复,答复如下:材料`},
  ],EF01,new Set());
  assert.equal(rows.length,1,"单号文本行正常");
});

test("0347项1:异单文本行不渲染",()=>{
  const rows=p.pipe.filterMailModalRows([
    {content:`${EF02} 已收到回复`},
  ],EF01,new Set());
  assert.equal(rows.length,0,"EF02 文本行不在 EF01 单内");
});

test("0347项1:无单号无媒体闲聊不渲染——单内列表只留本单证据",()=>{
  const rows=p.pipe.filterMailModalRows([
    {content:"今天天气不错"},
  ],EF01,new Set());
  assert.equal(rows.length,0);
});
