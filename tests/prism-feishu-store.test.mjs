import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H3 飞书受控写入流程：六元组定位/修订读回/迟到空值/分区容量（适配器可注入，测试用本地替身）
const result=await build({stdin:{contents:'export * from "./src/prism-feishu-store";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const loc=(over={})=>({store:"store-shh",platform:"douyin-laike",accountAlias:"shh-dy",businessDay:"2025-01-07",reportType:"people-daily",metricVersion:"v1",...over});
const mockAdapter=()=>{
  const tables=new Map();
  return {
    tables,
    async read(key){return tables.get(key)??null;},
    async write(key,value,expectedRevision){
      const cur=tables.get(key);
      if((cur?.revision??0)!==expectedRevision)return {ok:false,reason:"revision_conflict"};
      tables.set(key,{...value,revision:(cur?.revision??0)+1});
      return {ok:true,revision:(cur?.revision??0)+1};
    },
    async readback(key){const v=tables.get(key);return v?{...v}:null;},
  };
};

test("六元组定位：任一要素不同即不同记录，串店写入被拒绝",async()=>{
  const a=mockAdapter();
  const k1=p.recordKey(loc());
  const k2=p.recordKey(loc({store:"store-jn"}));
  assert.notEqual(k1,k2);
  const k3=p.recordKey(loc({metricVersion:"v2"}));
  assert.notEqual(k1,k3,"口径版本不同不混写");
  const r=await p.controlledWrite(a,loc(),{metrics:{visitors:100},evidenceStore:"苏杭汇昆山首创奥特莱斯店",expectedStoreName:"苏杭汇昆山首创奥特莱斯店",capturedAt:1000,now:2000});
  assert.equal(r.status,"written");
  const cross=await p.controlledWrite(a,loc(),{metrics:{visitors:101},evidenceStore:"江南公社",expectedStoreName:"苏杭汇昆山首创奥特莱斯店",capturedAt:1100,now:2000});
  assert.equal(cross.status,"rejected","证据店名不符串店拒绝");
  assert.match(cross.reason,/串店|店名/);
});
test("先核版本再写入并读回：冲突不覆盖，读回不一致进隔离",async()=>{
  const a=mockAdapter();
  const payload={metrics:{visitors:100},evidenceStore:"苏杭汇",expectedStoreName:"苏杭汇",capturedAt:1000,now:2000};
  const w1=await p.controlledWrite(a,loc(),payload);
  assert.equal(w1.revision,1);
  // 模拟另一写入方抢占：直接改库
  await a.write(p.recordKey(loc()),{metrics:{visitors:999},source:"other"},1);
  const w2=await p.controlledWrite(a,loc(),payload);
  assert.equal(w2.status,"conflict","版本被抢后不盲覆盖");
  // 读回核验：写入值与读回值一致才闭环
  const rb=await a.readback(p.recordKey(loc()));
  assert.equal(rb.metrics.visitors,999,"外部值保留未被覆盖");
});
test("迟到空值不能覆盖有效数字；真零与无结果分开",async()=>{
  const a=mockAdapter();
  await p.controlledWrite(a,loc(),{metrics:{visitors:100},evidenceStore:"苏杭汇",expectedStoreName:"苏杭汇",capturedAt:1000,now:2000});
  const lateNull=await p.controlledWrite(a,loc(),{metrics:{visitors:null},evidenceStore:"苏杭汇",expectedStoreName:"苏杭汇",capturedAt:900,now:2000});
  assert.equal(lateNull.status,"skipped","空值不覆盖");
  const rb=await a.readback(p.recordKey(loc()));
  assert.equal(rb.metrics.visitors,100,"原值保留");
  // 真零：显式 zero-evidence 才写入
  const zero=p.mergeMetric(100,0,{zeroEvidence:true});
  assert.equal(zero.value,0,"有零证据的真零覆盖");
  const fakeZero=p.mergeMetric(100,0,{zeroEvidence:false});
  assert.equal(fakeZero.value,100,"无证据零不覆盖");
  const nullMerge=p.mergeMetric(100,null,{});
  assert.equal(nullMerge.value,100);
  // 新建记录：真零与无结果状态分开
  assert.equal(p.cellStatus({value:0,zeroEvidence:true}),"真零");
  assert.equal(p.cellStatus({value:null}),"无结果");
  assert.equal(p.cellStatus({value:null,reason:"not-enabled"}),"未开通");
  assert.equal(p.cellStatus({value:null,reason:"pending-login"}),"待登录");
});
test("分区容量：单平台单表超 70% 预警，85% 要求验证下一分区，满载拒绝静默写入",()=>{
  assert.equal(p.partitionCapacity(30,2,31).rowsPerPlatformMonth,930,"30 店双平台 31 天单平台 930 行");
  const status=p.partitionStatus({rows:1400,limit:2000});
  assert.equal(status.level,"warn70");
  assert.equal(p.partitionStatus({rows:1700,limit:2000}).level,"verify85");
  const full=p.partitionStatus({rows:2000,limit:2000});
  assert.equal(full.level,"full");
  assert.equal(full.writable,false,"满载不静默写入");
  assert.equal(p.partitionStatus({rows:100,limit:2000}).writable,true);
});
test("飞书不可用没有第二套可写库：写失败转待核不落本地替身",async()=>{
  const broken={
    async read(){throw new Error("network down");},
    async write(){throw new Error("network down");},
    async readback(){throw new Error("network down");},
  };
  const r=await p.controlledWrite(broken,loc(),{metrics:{visitors:100},evidenceStore:"苏杭汇",expectedStoreName:"苏杭汇",capturedAt:1000,now:2000});
  assert.equal(r.status,"needs-check");
  assert.equal(r.localFallback,false,"不产生本地替身写入");
});
test("未来采集时间拒绝，读回关键字段不一致进隔离",async()=>{
  const a=mockAdapter();
  const future=await p.controlledWrite(a,loc(),{metrics:{visitors:100},evidenceStore:"苏杭汇",expectedStoreName:"苏杭汇",capturedAt:3000,now:2000});
  assert.equal(future.status,"rejected");
  assert.match(future.reason,/采集时间/);
  // 读回不一致：替身 write 正常但 readback 被篡改
  const evil={
    store:new Map(),
    async read(){return null;},
    async write(key,value){evil.store.set(key,{...value,revision:1});return {ok:true,revision:1};},
    async readback(key){const v=evil.store.get(key);return v?{...v,metrics:{visitors:555}}:null;},
  };
  const rb=await p.controlledWrite(evil,loc(),{metrics:{visitors:100},evidenceStore:"苏杭汇",expectedStoreName:"苏杭汇",capturedAt:1000,now:2000});
  assert.equal(rb.status,"quarantined","读回与写入不一致进隔离");
});

test("H16冒烟发现：prior不存在时写入空值不得误判有变化（undefined与null同值语义）",async()=>{
  const store=new Map();
  const adapter={
    async read(){return null;},
    async write(_k,v,rev){store.set("w",{v,rev,calls:(store.get("w")?.calls??0)+1});return {ok:true,revision:rev+1};},
    async readback(){return {metrics:{},revision:1};},
  };
  const res=await p.controlledWrite(adapter,{store:"测试店A",platform:"美团",accountAlias:"主号",businessDay:"2026-12-19",reportType:"日报",metricVersion:"v1"},
    {metrics:{"数值":null},evidenceStore:"测试店A",expectedStoreName:"测试店A",capturedAt:100,now:200});
  assert.equal(res.status,"skipped","全空值写入无意义，不得写成空行");
  assert.equal(store.get("w")?.calls??0,0,"不应发生实际写入");
});
