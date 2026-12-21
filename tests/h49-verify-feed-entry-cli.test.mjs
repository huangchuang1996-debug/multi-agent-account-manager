import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const SCRIPT=path.resolve("scripts/h49-verify-feed-entry.mjs");
const DAY="2026-12-20";
function tmp(files){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"h49-vfe-"));
  const out={};
  for(const [name,data] of Object.entries(files)){
    const p=path.join(dir,name);fs.writeFileSync(p,JSON.stringify(data));out[name.replace(/\.json$/,"")]=p;
  }
  return out;
}
function run(args){
  const r=spawnSync(process.execPath,[SCRIPT,...args],{encoding:"utf8",timeout:60_000});
  return {code:r.status,stdout:r.stdout,stderr:r.stderr,json:()=>JSON.parse(r.stdout)};
}
const FIELDS=["门店","平台","业务日期","曝光人数","新增收藏","新增评价"];
const ROW_A=["store-a","douyin","2026-12-20",1200,35,8];
const matrix=(rows=[[...ROW_A]],ids=["rec-1"])=>({fields:FIELDS,data:rows,record_id_list:ids});
const envelope=(inner)=> ({ok:true,data:inner});

test("H51D1 CLI：envelope/平铺/数组统一映射、封装拒绝、逐行校验",()=>{
  // 原生命令封装 {ok:true,data:{fields,data,record_id_list}} → 可用（主线反例修复）
  const f1=tmp({"env.json":envelope(matrix())});
  const r1=run(["--day",DAY,"--feishu",f1.env]);
  assert.equal(r1.code,0,r1.stderr);
  const j1=r1.json();
  assert.equal(j1.feedRows.length,1);
  assert.equal(j1.feedRows[0].recordId,"rec-1");
  assert.equal(j1.feedRows[0].store,"store-a");
  assert.deepEqual(j1.feedRows[0].metrics,{"曝光人数":1200,"新增收藏":35,"新增评价":8});
  assert.equal(j1.feedRows[0].key3,"store-a/douyin/2026-12-20");

  // 平铺矩阵兼容不变
  const f2=tmp({"flat.json":matrix()});
  const r2=run(["--day",DAY,"--feishu",f2.flat]);
  assert.equal(r2.code,0,r2.stderr);assert.equal(r2.json().feedForm,"matrix");

  // 行对象数组兼容不变（含文本段单元格）
  const f3=tmp({"arr.json":[{"记录ID":"rec-9","门店":[{text:"store-b"}],"平台":"xiaohongshu","业务日期":"2026-12-20","曝光人数":50,"新增收藏":null,"新增评价":0}]});
  const r3=run(["--day",DAY,"--feishu",f3.arr]);
  assert.equal(r3.code,0,r3.stderr);
  const j3=r3.json();
  assert.equal(j3.feedRows[0].recordId,"rec-9");assert.equal(j3.feedRows[0].store,"store-b","文本段单元格取值");
  assert.equal(j3.feedRows[0].metrics["新增收藏"],null,"缺值保留 null");assert.equal(j3.feedRows[0].metrics["新增评价"],0,"零值有效");

  // 双层封装（真实命令偶发）统一拆开
  const f4=tmp({"deep.json":{data:{data:matrix()}}});
  assert.equal(run(["--day",DAY,"--feishu",f4.deep]).code,0,"双层封装统一归一");

  // 错误封装拒绝
  for(const [name,payload,want] of [
    ["badok.json",{ok:false,data:matrix()},/ok/],
    ["badshape.json",{data:"x"},/封装/],
    ["badmatrix.json",{ok:true,data:{fields:FIELDS}},/封装/],
  ]){
    const f=tmp({[name]:payload});
    const rr=run(["--day",DAY,"--feishu",f[name.replace(/\.json$/,"")]]);
    assert.equal(rr.code,2,`${name} 应拒绝`);assert.match(rr.stderr,want);
  }

  // 逐行校验：缺行号/空日期/负数
  const f5=tmp({"noid.json":{fields:FIELDS,data:[[...ROW_A]]}});
  const r5=run(["--day",DAY,"--feishu",f5.noid]);
  assert.equal(r5.code,2);assert.match(r5.stderr,/缺行号/);
  const f6=tmp({"emptyday.json":envelope(matrix([["store-a","douyin","",1200,35,8]]))});
  const r6=run(["--day",DAY,"--feishu",f6.emptyday]);
  assert.equal(r6.code,2);assert.match(r6.stderr,/空业务日期/);
  const f7=tmp({"neg.json":envelope(matrix([["store-a","douyin","2026-12-20",1200,-3,8]]))});
  const r7=run(["--day",DAY,"--feishu",f7.neg]);
  assert.equal(r7.code,2);assert.match(r7.stderr,/负数/);
});

test("H51D1 CLI：pending 端到端只读核验、缺配拒绝、无写副作用",()=>{
  const TRIPLE=["曝光人数","新增收藏","新增评价"];
  const items=[
    {key:"i1",recordId:"rec-1",store:"store-a",platform:"douyin",businessDay:"2026-12-20",metrics:{"曝光人数":1200,"新增收藏":35,"新增评价":8},expectedFields:TRIPLE},
    {key:"i2",store:"store-b",platform:"douyin",businessDay:"2026-12-20",metrics:{"曝光人数":10,"新增收藏":1,"新增评价":0},expectedFields:TRIPLE},
  ];
  const f=tmp({"exp.json":envelope(matrix()),"items.json":items});
  const r=run(["--day",DAY,"--pending",f.items,"--pending-export",f.exp]);
  assert.equal(r.code,0,r.stderr);
  const pend=r.json().pending;
  assert.equal(pend.counts.confirmed,1,"rec-1 行号+三键+三值一致核销");
  assert.equal(pend.counts.missing,1,"store-b 无行保持待处理不发新写入");

  // --pending 缺 --pending-export → 拒绝
  const r2=run(["--day",DAY,"--pending",f.items]);
  assert.equal(r2.code,2);

  // 透传输入不改写、不落盘副作用
  const f3=tmp({"rev.json":{batchDay:DAY,replies:[]},"snap.json":[{sessionId:"s-1"}]});
  const r3=run(["--day",DAY,"--reviews",f3.rev,"--takeovers",f3.snap]);
  assert.equal(r3.code,0,r3.stderr);
  const j3=r3.json();
  assert.deepEqual(j3.reviews,{batchDay:DAY,replies:[]});
  assert.deepEqual(j3.takeovers,[{sessionId:"s-1"}]);

  // --day 非法拒绝
  assert.equal(run(["--day","12-20"]).code,2);
});
