// 飞书sink红测:长键哈希唯一性/ndjson全量拉取(真机实证契约)/profile参数化/超时护栏
// 契约依据2026-12-19真机实证:lark-cli record-list json模式仅首页100条且无翻页参数;
// --output <file> --format ndjson模式下lark-cli内部自动翻页全量,每行{record_id,...字段平铺}
import {test} from "node:test";
import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import {encodeKey,createLarkSink} from "../hive-lark-sink.noindex.mjs";

test("encodeKey:短键原样,长键哈希化且确定性唯一",()=>{
  assert.equal(encodeKey("D-1|decision|123"),"D-1|decision|123");
  const long=`D-${"x".repeat(120)}|decision|999`;
  const e1=encodeKey(long),e2=encodeKey(long);
  assert.equal(e1,e2,"同键编码须确定一致");
  assert.ok(e1.length<=90,"编码后须在宽度内");
  assert.match(e1,/#h[0-9a-f]{12}$/,"须带哈希尾");
  const other=`D-${"y".repeat(120)}|decision|999`;
  assert.notEqual(encodeKey(other),e1,"不同长键不得碰撞");
  const base="D-"+"z".repeat(80);
  const k1=`${base}|decision|1111111111111`,k2=`${base}|decision|2222222222222`;
  assert.ok(k1.length>90&&k2.length>90);
  assert.notEqual(encodeKey(k1),encodeKey(k2),"尾差长键不得碰撞");
});

// 真机契约fake:--output模式写ndjson全量;json模式只给首页100条(仿lark-cli真实行为)
function fakeLarkCli({rows,jsonFirstPageOnly=true}){
  const recorded=[];
  const fn=(exe,args,opts,cb)=>{
    recorded.push({exe,args,opts});
    const oi=args.indexOf("--output");
    if(oi>=0&&args.includes("ndjson")){
      // ndjson模式:lark-cli自动翻页全量落盘
      const file=args[oi+1];
      const text=rows.map((r,i)=>JSON.stringify({record_id:`rec${i}`,话题编号:r})).join("\n")+"\n";
      try{writeFileSync(file,text);cb(null,JSON.stringify({ok:true,data:{records_count:rows.length}}),"");}
      catch(e){cb(e);}
      return;
    }
    // json模式:仅首页100条(真实lark-cli无翻页参数)
    const page=jsonFirstPageOnly?rows.slice(0,100):rows;
    const payload={data:{fields:["话题编号"],data:page.map(r=>[r]),has_more:rows.length>page.length}};
    cb(null,JSON.stringify(payload),"");
  };
  return {fn,recorded};
}

test("listKeys:ndjson模式全量拉取——argv含--output且解析行平铺契约",async()=>{
  const rows=["k1","k2","k3"];
  const {fn,recorded}=fakeLarkCli({rows});
  const sink=createLarkSink({larkExe:"/x/lark",baseToken:"b",tableId:"t",profile:"p1",execFile:fn});
  const keys=await sink.listKeys();
  assert.deepEqual(keys.sort(),["k1","k2","k3"]);
  assert.equal(recorded.length,1,"ndjson模式一次调用全量(lark-cli内部翻页)");
  const a=recorded[0].args;
  assert.ok(a.includes("--output"),"须用--output ndjson模式(实证json模式仅首页)");
  assert.ok(a.includes("ndjson"),"须指定ndjson格式");
  assert.ok(a.includes("--profile")&&a.includes("p1"),"profile须为参数");
  assert.ok(!a.includes("cli_aa69fa3d8eb85cf6"),"不得硬编码profile");
});

test("listKeys:250行大表全量——变异防御:回退json首页模式则漏150条",async()=>{
  const rows=Array.from({length:250},(_,i)=>`k${i}`);
  const {fn,recorded}=fakeLarkCli({rows});
  const sink=createLarkSink({larkExe:"/x",baseToken:"b",tableId:"t",profile:"p",execFile:fn});
  const keys=await sink.listKeys();
  assert.equal(keys.length,250,"250条须全拉——若只拉首页100则此测红");
  assert.ok(keys.includes("k249"));
  assert.equal(new Set(keys).size,250,"不得有重复");
});

test("listKeys:空表返空数组不崩",async()=>{
  const {fn}=fakeLarkCli({rows:[]});
  const sink=createLarkSink({larkExe:"/x",baseToken:"b",tableId:"t",profile:"p",execFile:fn});
  const keys=await sink.listKeys();
  assert.deepEqual(keys,[]);
});

test("listKeys:长键(200字符)无截断原样返回",async()=>{
  const longKey=`D-${"x".repeat(150)}|decision|9999999999999`;
  assert.ok(longKey.length>90);
  const {fn}=fakeLarkCli({rows:[longKey]});
  const sink=createLarkSink({larkExe:"/x",baseToken:"b",tableId:"t",profile:"p",execFile:fn});
  const keys=await sink.listKeys();
  assert.deepEqual(keys,[longKey],"长键须原样完整——截断即丢去重能力");
});

test("append:upsert幂等键用encodeKey编码",async()=>{
  const rows=[];
  const recorded=[];
  const fn=(exe,args,opts,cb)=>{
    recorded.push(args);
    cb(null,JSON.stringify({ok:true,data:{record_id_list:["rec1"]}}),"");
  };
  const sink=createLarkSink({larkExe:"/x",baseToken:"b",tableId:"t",profile:"p",execFile:fn});
  if(sink.append){
    const long=`D-${"y".repeat(120)}|decision|1`;
    await sink.append({key:long,text:"x"});
    const j=recorded.flat().find((a,i,arr)=>arr[i-1]==="--json"||typeof a==="string"&&a.includes("话题编号"));
    const all=recorded.flat().join(" ");
    assert.ok(all.includes("#h"),"长键写入须经哈希编码");
  }
});
