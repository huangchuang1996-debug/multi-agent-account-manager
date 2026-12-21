import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H41e 界面→真实飞书存储桥:面板存储适配器可切真实飞书(经Tauri invoke→lark-cli),
// 切换后面板标注真实分界,写入走hive_lark_write命令,原件回读走hive_lark_list。
const result=await build({stdin:{contents:'export * from "./src/prism-hive-panel";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const map=new Map();
globalThis.localStorage={getItem:k=>map.get(k??"")??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};

test("lark适配器:写入序列化为hive_lark_write调用,fields为JSON对象原样",async()=>{
  const calls=[];
  const invoke=async(cmd,args)=>{calls.push([cmd,args]);return JSON.stringify({ok:true,data:{record_id:"rec1"}});};
  const ad=p.createLarkAdapter(invoke,{baseToken:"BT1",tableId:"T1"});
  const r=await ad.write("k1",{metrics:{visitors:100},source:"prism-controlled"},0);
  assert.equal(r.ok,true);
  const wc=calls.find(c=>c[0]==="hive_lark_write");
  assert.ok(wc,"须有hive_lark_write调用(读改写语义:list先行查实修订号)");
  assert.equal(wc[1].baseToken,"BT1");
  const fields=JSON.parse(wc[1].fieldsJson);
  assert.equal(fields["话题编号"],"k1","幂等键入话题编号");
  assert.ok(fields["内容JSON"].includes("visitors"),"内容序列化入内容JSON");
  assert.equal((JSON.parse(fields["内容JSON"])).revision,1,"首写revision=1");
});

test("lark适配器:readback穿透远端——远端有记录返回其内容,无记录返回null",async()=>{
  const invoke=async(cmd)=>{
    if(cmd==="hive_lark_list")return JSON.stringify({ok:true,data:{data:[["k1",JSON.stringify({m01:{visitors:88}})]],fields:["话题编号","内容JSON"]}});
    return JSON.stringify({ok:true,data:{}});
  };
  const ad=p.createLarkAdapter(invoke,{baseToken:"B",tableId:"T"});
  const rb=await ad.readback("k1");
  assert.equal(rb.m01.visitors,88,"穿透远端内容");
  const invoke2=async()=>JSON.stringify({ok:true,data:{data:[],fields:["话题编号","内容JSON"]}});
  const ad2=p.createLarkAdapter(invoke2,{baseToken:"B",tableId:"T"});
  assert.equal(await ad2.readback("k-none"),null,"无记录null");
});

test("lark适配器:listKeys返回远端话题编号列,供hydrate幂等",async()=>{
  const invoke=async()=>JSON.stringify({ok:true,data:{data:[["k1","x"],["k2","y"]],fields:["话题编号","内容JSON"]}});
  const ad=p.createLarkAdapter(invoke,{baseToken:"B",tableId:"T"});
  const keys=await ad.listKeys();
  assert.deepEqual(keys,["k1","k2"]);
});

test("面板存储切换:localStorage[prism.hiveStore]=lark时面板标注真实飞书隔离base,默认仍内存",()=>{
  map.clear();
  const memHtml=p.renderHivePanel({settings:{hiveLabEnabled:true}});
  assert.match(memHtml,/内存模拟适配器/,"默认内存标注");
  map.set("prism.hiveStore","lark");
  p.resetHiveLab();
  p.setHiveLabInvoke(async()=>JSON.stringify({ok:true,data:{data:[],fields:[]}}));
  const larkHtml=p.renderHivePanel({settings:{hiveLabEnabled:true}});
  p.resetHiveLab();
  assert.match(larkHtml,/真实飞书.*隔离|隔离.*真实飞书/s,"切换后真实标注");
  assert.doesNotMatch(larkHtml,/内存模拟适配器/,"不再是内存标注");
  map.clear();p.resetHiveLab();
});

test("lark适配器降级:invoke报错时write返回ok:false不静默吞错",async()=>{
  const invoke=async()=>{throw new Error("spawn失败");};
  const ad=p.createLarkAdapter(invoke,{baseToken:"B",tableId:"T"});
  const r=await ad.write("k",{});
  assert.equal(r.ok,false,"失败如实");
  assert.match(String(r.reason??""),/spawn失败/,"原因透传");
});
