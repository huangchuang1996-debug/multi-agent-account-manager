import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H50J P0：真实入库入口的业务日/请求日分列、迟到全空回执不覆盖有值日报、
// PARTYKING 两实体按日拆分、formal 序列 requestDay 透传。全部本地虚构，无外发。
const modules=["data","feed","advisor","advisor-history","coverage","formal",""];
const bundle=await build({stdin:{contents:modules.map(v=>'export * from "./src/prism-business'+(v?'-'+v:"")+'";').join(""),resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};

const now=Date.parse("2025-01-02T10:00:00+08:00");
const row="苏杭汇,美团经营宝,2025-01-01,2025-01-02T09:30+08:00,100,0,1";
const receipt=(...rows)=>[p.advisorHeader,...rows].join("\n");
function fixture(){
  memory.clear();
  const seat={providerId:"muse",uuid:crypto.randomUUID()};
  const room={providerId:"muse",accountUuid:seat.uuid,activeTopicId:"topic-fresh",archivedTopics:[],messages:[]};
  const s={platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},
    accounts:[{...seat,alias:"02 · 商家经营"}],cueDirectChats:[room],groupChats:[],workOrders:[]};
  const add=(text,ms=now,first=p.advisorDailyRequest)=>{
    const q={id:crypto.randomUUID(),content:first+"\n只读核对前一日经营数据",role:"user",targets:[seat],status:"done",createdAtMs:ms-1};
    const a={id:crypto.randomUUID(),content:text,sender:seat,role:"assistant",replyToId:q.id,status:"done",createdAtMs:ms};
    room.messages.push(q,a);
    return {q,a};
  };
  return {s,room,add};
}

test("入库入口把请求消息日记为 requestDay，与业务日、取数时刻分列并随档案重启保留",()=>{
  const {s,add}=fixture();
  add(receipt(row),now);
  const first=p.syncOperations(s,now);
  const r=first.people.find(x=>x.store==="苏杭汇");
  assert.equal(r.day,"2025-01-01");
  assert.equal(r.requestDay,"2025-01-02");
  const text=p.describePeople(r);
  assert.match(text,/业务日 2025-01-01/);
  assert.match(text,/请求日 2025-01-02/);
  // 模拟重启：再次同步走 archive 解码路径，requestDay 不丢。
  const again=p.syncOperations(s,now);
  assert.equal(again.people.find(x=>x.store==="苏杭汇").requestDay,"2025-01-02");
  const day=p.advisorHistory(p.operationStatus(s,now).people,now)[0];
  const entry=day.entries.find(e=>e.store==="苏杭汇"&&e.platform==="美团经营宝");
  assert.equal(entry.requestDay,"2025-01-02");
  assert.equal(entry.captureDay,"2025-01-02");
});

test("旧档七字段行无请求日仍可读，新档八字段行不丢标注",()=>{
  const {s,add}=fixture();
  add(receipt(row),now);
  p.syncOperations(s,now);
  const key=[...memory.keys()][0];
  const pairs=JSON.parse(memory.get(key));
  // 旧版客户端写入的七字段形态：去掉第八字段请求日。
  memory.set(key,JSON.stringify(pairs.map(([text,source])=>[text.split(",").slice(0,7).join(","),source])));
  const legacy=p.operationStatus(s,now).people.find(x=>x.store==="苏杭汇");
  assert.equal(legacy.requestDay,undefined);
  assert.equal(legacy.people,100);
  p.syncOperations(s,now);
  const restored=p.operationStatus(s,now).people.find(x=>x.store==="苏杭汇");
  assert.equal(restored.requestDay,undefined,"旧档不补造请求日");
});

test("parseAdvisor 非法请求日整批拒绝，合法请求日只标注不改业务日",()=>{
  assert.throws(()=>p.parseAdvisor(receipt(row),"src",now,true,0,"2025/01/02"));
  assert.throws(()=>p.parseAdvisor(receipt(row),"src",now,true,0,"2025-01-02T00:00:00+08:00"));
  const [r]=p.parseAdvisor(receipt(row),"src",now,true,0,"2025-01-03");
  assert.equal(r.day,"2025-01-01");
  assert.equal(r.requestDay,"2025-01-03");
  const [plain]=p.parseAdvisor(receipt(row),"src",now);
  assert.equal(plain.requestDay,undefined);
});

const metric=(store,platform,day,captured,views,saves,comments,coverage="完整")=>({
  store,platform,alias:"门店日汇总",day,post:"",source:"02 运营回录 V1",captured,
  definition:"门店日汇总 V1",coverage,views,saves,comments,
  daily:{kind:"chat",scope:"门店"},
});
const ledger=metrics=>({revision:0,metrics,assets:[],plans:[]});
// coverageHistory(d,now,days,endDay) 返回 endDay 向前 days 个业务日。
const history=(d,day)=>p.coverageHistory(d,0,40,day).find(h=>h.day===day);

test("迟到全空回执不覆盖有值日报，更正与零值照常生效",()=>{
  const valued=metric("苏杭汇","抖音来客","2025-01-01","2025-01-02T08:00:00+08:00",100,0,1);
  const lateBlank=metric("苏杭汇","抖音来客","2025-01-01","2025-01-04T08:00:00+08:00",null,null,null,"未知");
  const row=history(ledger([valued,lateBlank]),"2025-01-01")
    .rows.find(r=>r.store==="苏杭汇"&&r.platform==="抖音来客");
  assert.equal(row.status,"完整");
  assert.equal(row.captured,"2025-01-02T08:00:00+08:00","迟到全空不顶掉有值版本");
  assert.equal(row.captureDay,"2025-01-02");
  // 有值更正仍生效：更新的取数覆盖旧值。
  const corrected=metric("苏杭汇","抖音来客","2025-01-01","2025-01-03T08:00:00+08:00",120,2,1);
  const row2=history(ledger([valued,lateBlank,corrected]),"2025-01-01")
    .rows.find(r=>r.store==="苏杭汇"&&r.platform==="抖音来客");
  assert.equal(row2.captured,"2025-01-03T08:00:00+08:00");
  // 只有全空回执的渠道日仍如实记缺报，不冒充零。
  const row3=history(ledger([metric("海屿季","抖音来客","2025-01-01","2025-01-02T08:00:00+08:00",null,null,null,"未知")]),"2025-01-01")
    .rows.find(r=>r.store==="海屿季"&&r.platform==="抖音来客");
  assert.equal(row3.status,"缺报");
  assert.equal(row3.reason,"未提供指标");
});

test("PARTYKING 两实体按日拆分：有分店回执日十渠道，无回执日维持合并口径",()=>{
  const branch=(name,views)=>metric(name,"抖音来客","2025-01-01","2025-01-02T08:30:00+08:00",views,0,0);
  const d=ledger([branch("PARTYKING星悦里",50),branch("PARTYKING钜潮荟",70)]);
  const split=history(d,"2025-01-01");
  assert.equal(split.total,10,"分店日应到十渠道");
  assert.equal(split.rows.some(r=>r.store==="PARTYKING"),false,"合并店行让位给两实体");
  const xy=split.rows.find(r=>r.store==="PARTYKING星悦里");
  const jh=split.rows.find(r=>r.store==="PARTYKING钜潮荟");
  assert.equal(xy.status,"完整");
  assert.equal(jh.status,"完整");
  assert.equal(xy.captureDay,"2025-01-02");
  const plain=history(d,"2024-12-31");
  assert.equal(plain.total,9,"无分店回执日维持原九渠道口径");
  assert.equal(plain.rows.some(r=>r.store==="PARTYKING"),true);
});

test("formal ops-daily 行透传 requestDay，非法值只忽略不阻断",()=>{
  const DAY="2025-01-01",CAP="2025-01-02T09:30+08:00";
  const rec=(over={})=>({store:"苏杭汇",platform:"抖音来客",day:DAY,captured:CAP,at:Date.parse(CAP),
    sourceKind:"collection",evidenceRef:"ev-1",people:10,newSaves:1,newReviews:0,...over});
  const status=p.buildBusinessFormalStatus({day:DAY,records:[
    rec({requestDay:"2025-01-02"}),
    rec({store:"江南公社",requestDay:"not-a-day"}),
    rec({store:"海屿季"}),
  ]},{now:()=>Date.parse("2025-01-03T10:00:00+08:00")});
  const row=status.rows.find(r=>r.series==="ops-daily"&&r.store==="苏杭汇"&&r.platform==="抖音来客");
  assert.equal(row.requestDay,"2025-01-02");
  const jiangnan=status.rows.find(r=>r.series==="ops-daily"&&r.store==="江南公社"&&r.platform==="抖音来客");
  assert.equal(jiangnan.requestDay,undefined);
  const haiyu=status.rows.find(r=>r.series==="ops-daily"&&r.store==="海屿季"&&r.platform==="抖音来客");
  assert.equal(haiyu.requestDay,undefined);
});
