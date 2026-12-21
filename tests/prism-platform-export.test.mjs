import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseSocial, analyzeSocial } from "../src/prism-business-social.ts";

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),"prism-platform-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const csv=(name,body)=>{const path=join(dir,name+".csv");writeFileSync(path,body);return path;};
  const run=(name,...args)=>spawnSync(process.execPath,["scripts/prism-"+name+".mjs",...args],{encoding:"utf8"});
  return {csv,run,dir};
}
const dy="视频链接,视频标题,发布时间,点赞量,收藏量,评论数";
const dyRow='https://www.douyin.com/video/7501234567890123456,"咖啡,""特调""",2025/03/01 12:35,"1,234",--,0';
const args=["--origin","公开","--proof","档案一","--topic","咖啡","--captured","2025-03-15"];
const xhs="笔记ID,笔记类型,主题,笔记标题,发布时间,采集日期,点赞数,收藏数,评论数,来源,凭证编号";
const row="62000000000000000000000a,图文,咖啡,如何做咖啡,2025-03-01,2025-03-15,50,10,1,授权,样本一";

test("抖音公开链接保留完整作品编号，累计数区分缺项和零，按天去重并回读",t=>{
  const {run,csv}=fixture(t);
  const input=csv("抖音",["\ufeff"+dy,dyRow,dyRow].join("\r\n"));
  const result=run("douyin","convert",input,...args);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stderr),{平台:"抖音",读取:2,重复:1,新增:1,新增缺项:{点赞:0,收藏:1,评论:0}});
  const [r]=parseSocial(result.stdout);
  assert.equal(r.id,"7501234567890123456");
  assert.equal(r.title,'咖啡,"特调"');
  assert.deepEqual([r.likes,r.saves,r.comments,r.published,r.format],[1234,null,0,"2025-03-01","视频"]);
  assert.equal(analyzeSocial([r])[0].verdict,"指标缺失");
  const history=csv("历史",result.stdout);
  const again=run("douyin","convert",input,...args,"--existing",history);
  assert.equal(again.status,0);
  assert.equal(again.stdout,"");
  assert.match(again.stderr,/没有新增/);
  assert.equal(run("douyin","convert",input,...args.slice(0,-1),"2025-03-16","--existing",history).status,0);
});

test("小红书公开记录和授权导出可合并进折光，本地分析使用真实桌面判定方法",t=>{
  const {run,csv}=fixture(t);
  const samples=[row,...["b","c","d"].map(k=>row.replace("a,图文",k+",图文").replace(",50,",",10,"))];
  const input=csv("图文",[xhs,...samples].join("\n"));
  const checked=run("xhs","check",input);
  assert.equal(checked.status,0,checked.stderr);
  assert.equal(JSON.parse(checked.stdout).新增,4);
  const result=run("xhs","convert",input);
  assert.equal(result.status,0,result.stderr);
  const merged=run("collect","merge",csv("图文标准",result.stdout));
  assert.equal(merged.status,0,merged.stderr);
  assert.equal(parseSocial(merged.stdout).length,4);
  assert.equal(analyzeSocial(parseSocial(merged.stdout))[0].verdict,"爆款候选");
  const out=run("collect","analyze",csv("已合并",merged.stdout));
  assert.equal(out.status,0,out.stderr);
  assert.equal(JSON.parse(out.stdout)[0].verdict,"爆款候选");
  const link=row.replace(/^([0-9a-f]+)/,'https://www.xiaohongshu.com/discovery/item/$1');
  const linked=run("xhs","convert",csv("链接",xhs.replace("笔记ID","笔记链接")+"\n"+link));
  assert.equal(linked.status,0,linked.stderr);
  assert.equal(parseSocial(linked.stdout)[0].id,row.split(",")[0]);
});

test("拒绝财务、身份和重复列，同日冲突、错误时间、指标缩写、公式及跨平台来源不吐出部分结果",t=>{
  const {run,csv}=fixture(t);
  for(const data of [
    xhs+",结算金额\n"+row+",800",
    xhs+",作者手机号\n"+row+",999",
    xhs+",点赞\n"+row+",50",
    xhs+"\n"+row+"\n"+row.replace(",50,",",51,"),
    xhs+"\n"+row.replace("2025-03-01",""),
    xhs+"\n"+row.replace("2025-03-15","2099-03-15"),
    xhs+"\n"+row.replace(",50,",",1.3万,"),
    xhs+"\n"+row.replace("如何做咖啡","=测试"),
    xhs+"\n"+row.replace("授权","待核"),
    xhs+"\n"+row.replace("62000000000000000000000a","6.20E+23"),
    xhs+",平台\n"+row+",抖音",
    xhs.replace("笔记ID","笔记链接")+"\n"+row.replace(/^[0-9a-f]+/,'https://www.xiaohongshu.com/explore/$&?test=private-marker'),
  ]){
    const result=run("xhs","convert",csv("合规",xhs+"\n"+row),csv("异常",data));
    assert.equal(result.status,1,data);
    assert.equal(result.stdout,"");
    assert.doesNotMatch(result.stderr,/private-marker|999|800/);
  }
});

test("本机读取拒绝非本地文件和链接，CSV 编码错误不更改输入",t=>{
  const {run,csv,dir}=fixture(t);
  const target=csv("本机",xhs+"\n"+row);
  const link=join(dir,"链接.csv");
  if(process.platform!=="win32")symlinkSync(target,link);
  for(const path of [link,"https://example.com/export.csv","//example.com/public.csv",csv("错误编码",Buffer.from([255,254]))]){
    const result=run("xhs","convert",path);
    assert.equal(result.status,1);
    assert.equal(result.stdout,"");
  }
});

test("两条命令的输出经过桌面表单预览、人工确认、回读和重导去重，仅用内存夹具",async t=>{
  const {build}=await import("esbuild");
  const bundle=await build({stdin:{contents:'export * from "./src/prism-business";export * from "./src/prism-business-data";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
  const ui=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
  const state={settings:{teamModeEnabled:false},platform:"macos",groupChats:[],accounts:[],workOrders:[],cueDirectChats:[],localDeviceId:crypto.randomUUID()};
  const original=Object.fromEntries(["document","FormData","localStorage"].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  t.after(()=>{for(const [k,d] of Object.entries(original))if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];});
  const cache=new Map();
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:k=>cache.get(k)??null,setItem:(k,v)=>cache.set(k,v)}});
  globalThis.FormData=class{constructor(el){return new Map(Object.entries(el.values));}};
  const notices=[];
  async function submit(name,values={},source){
    const file=source?{size:Buffer.byteLength(source),text:async()=>source}:null;
    const form={dataset:{bizForm:name},values,querySelector:()=>file?{files:[file]}:null};
    assert.ok(ui.renderBusiness(state,"topics").includes('data-biz-form="'+name+'"'),notices.at(-1));
    const root={dataset:{bizRev:String(ui.readLedger(state).revision)},isConnected:true,querySelector:()=>null,
      querySelectorAll:q=>q==="form[data-biz-form]"?[form]:[]};
    globalThis.document={querySelector:()=>root};
    ui.bindBusiness({getState:()=>state,rerender(){},notice:text=>notices.push(text),invoke(){throw Error("禁止远程调用")}});
    await form.onsubmit({preventDefault(){}});
  }
  const {run,csv}=fixture(t);
  const d=run("douyin","convert",csv("抖音",dy+"\n"+dyRow),...args);
  const x=run("xhs","convert",csv("小红书",xhs+"\n"+row));
  const merged=run("collect","merge",csv("抖音输出",d.stdout),csv("小红书输出",x.stdout));
  assert.equal(merged.status,0,merged.stderr);
  await submit("social",{},merged.stdout);
  assert.equal(ui.readLedger(state).social,undefined);
  await submit("confirmSocial",{confirmed:"on"});
  const records=ui.readLedger(state).social;
  assert.equal(records.length,2);
  assert.deepEqual(records.find(r=>r.platform==="抖音"),parseSocial(d.stdout)[0]);
  assert.deepEqual(records.find(r=>r.platform==="小红书"),parseSocial(x.stdout)[0]);
  await submit("social",{},merged.stdout);
  assert.match(notices.at(-1),/无需重复/);
  assert.equal(ui.readLedger(state).revision,1);
});
