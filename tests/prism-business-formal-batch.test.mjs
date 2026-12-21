import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// 1133C 虚构样例：正式批次经 02 独立旁聊「02 正式批次接入 V1 / 02 正式批次 V1」
// 自动接入账本 formalBatches，只读看板联通；演练/未授权排除，旧版本不覆盖，
// 断线重连同业务键幂等回放。全部本地虚构，无外发。
const bundle=await build({stdin:{contents:'export * from "./src/prism-business-data";export * from "./src/prism-business-feed";export * from "./src/prism-business-formal";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};

const DAY="2026-12-19";
const NOW=Date.parse("2026-12-20T10:00:00+08:00");
const CAP="2026-12-20T09:30+08:00";
const winRec=(id,kind,over={})=>({series:"douyin-windows",windowId:id,windowKind:kind,day:DAY,captured:CAP,at:Date.parse(CAP),sourceKind:"collection",verifyState:"verified",evidenceRef:"ev-"+id,...over});
const fsRec=(store,platform,over={})=>({series:"feishu-readback",store,platform,day:DAY,captured:CAP,at:Date.parse(CAP),sourceKind:"feishu-original",verifyState:"verified",evidenceRef:"ev-fs-"+store+platform,...over});
const batchRecords=()=>[winRec("weekly-01","weekly"),winRec("single-01","single-day"),fsRec("苏杭汇","美团经营宝")];
const envelope=(over={})=>JSON.stringify({schema:"business-formal-batch-v1",batchId:"batch-1",revision:1,day:DAY,source:"ops_report",authorized:true,records:batchRecords(),...over});

function fixture(){
  memory.clear();
  const seat={providerId:"muse",uuid:crypto.randomUUID()};
  const room={providerId:"muse",accountUuid:seat.uuid,activeTopicId:"topic-fb",archivedTopics:[],messages:[]};
  const s={platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},
    accounts:[{...seat,alias:"02 · 商家经营"}],cueDirectChats:[room],groupChats:[],workOrders:[]};
  const add=(text,ms=NOW,first=p.FORMAL_BATCH_REQUEST)=>{
    const q={id:crypto.randomUUID(),content:first+"\n接收正式批次",role:"user",targets:[seat],status:"done",createdAtMs:ms-1};
    const a={id:crypto.randomUUID(),content:text,sender:seat,role:"assistant",replyToId:q.id,status:"done",createdAtMs:ms};
    room.messages.push(q,a);
    return a;
  };
  return {s,room,add};
}

test("1133C 02旁聊正式批次自动接入：信封入账formalBatches，live看板联通四序列",()=>{
  const {s,add}=fixture();
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope());
  const run=p.syncOperations(s,NOW);
  assert.equal(run.added,1,"正式批次计入同步新增");
  const d=p.readLedger(s);
  assert.equal(d.formalBatches.length,1);
  assert.equal(d.formalBatches[0].key,"batch-1");
  assert.equal(d.formalBatches[0].revision,1);
  const live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.series["douyin-windows"].verified,2,"周+单日窗口已核实回读");
  assert.equal(live.series["feishu-readback"].verified,1);
  assert.equal(live.summary.countedComplete,0,"窗口/飞书序列不产生02日报实绩");
});

test("1133C 断线重连同业务键幂等回放：重同步不重复入账、不旧版本覆盖",()=>{
  const {s,room,add}=fixture();
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope());
  p.syncOperations(s,NOW);
  const rev1=p.readLedger(s).revision;
  // 模拟重连后同一批次再次回放（新消息id、同batchId+revision）
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope(),NOW+1000);
  const run2=p.syncOperations(s,NOW+2000);
  assert.equal(run2.added,0,"同业务键同版本幂等去重");
  assert.equal(p.readLedger(s).formalBatches.length,1,"不产生重复批次");
  assert.equal(p.readLedger(s).revision,rev1,"幂等回放不写账本");
  // 旧版本不覆盖：revision 1 信封晚到不得覆盖 revision 2
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope({revision:2,records:[winRec("weekly-02","weekly")]}),NOW+3000);
  p.syncOperations(s,NOW+4000);
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope({revision:1,records:[winRec("weekly-09","weekly")]}),NOW+5000);
  p.syncOperations(s,NOW+6000);
  const batches=p.readLedger(s).formalBatches;
  assert.equal(batches.length,1);
  assert.equal(batches[0].revision,2,"旧版本不得覆盖新版本");
  assert.deepEqual(batches[0].records.map(r=>r.windowId),["weekly-02"]);
  // revision 3 替换
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope({revision:3,records:[winRec("weekly-03","weekly")]}),NOW+7000);
  p.syncOperations(s,NOW+8000);
  assert.equal(p.readLedger(s).formalBatches[0].revision,3,"新版本正常替换");
  room.messages=[];
});

test("1133C 排除演练、未授权与坏信封；missing按批次业务日生效",()=>{
  const {s,add}=fixture();
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope({authorized:false}));
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope({batchId:"b-sim",simulated:true}));
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope({batchId:"b-drill",drill:true}));
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope({batchId:"b-day",day:"2026-12-18",missing:[{store:"海屿季",platform:"美团经营宝",reason:"报表不可达"}]}));
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope({batchId:"b-today",missing:[{store:"江南公社",platform:"抖音来客",reason:"需要授权"}]}));
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope({batchId:"",records:[winRec("weekly-05","weekly")]}));
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope({batchId:"b-bad",records:[1,2]}));
  add(p.FORMAL_BATCH_REPLY+"\n{bad json");
  const run=p.syncOperations(s,NOW);
  const d=p.readLedger(s);
  const keys=d.formalBatches.map(b=>b.key);
  assert.ok(!keys.includes("batch-1"),"未授权信封不得入账");
  assert.ok(!keys.includes("b-sim")&&!keys.includes("b-drill"),"演练信封不得入账");
  assert.ok(keys.includes("b-day")&&keys.includes("b-today")&&keys.includes("b-bad"),"合法信封按batchId入账");
  assert.equal(keys.filter(k=>k.startsWith("hash:")).length,1,"无batchId信封按内容哈希幂等");
  assert.ok(run.rejected>=1,"坏JSON计入拒绝不入账");
  const live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  const jn=live.rows.find(r=>r.series==="ops-daily"&&r.store==="江南公社"&&r.platform==="抖音来客");
  assert.equal(jn.reason,"需要授权","当日批次missing生效");
  const hy=live.rows.find(r=>r.series==="ops-daily"&&r.store==="海屿季"&&r.platform==="美团经营宝");
  assert.notEqual(hy.reason,"报表不可达","前一日批次missing不串当日");
});

test("1133C receiveBusinessFormalBatch 与旁聊通道同信封幂等，互不重复",()=>{
  const {s,add}=fixture();
  const env=JSON.parse(envelope());
  const r1=p.receiveBusinessFormalBatch(s,env,NOW);
  assert.equal(r1.stored,3);
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope(),NOW+100);
  p.syncOperations(s,NOW+200);
  const d=p.readLedger(s);
  assert.equal(d.formalBatches.length,1,"同业务键跨通道幂等，不重复入账");
  const live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.series["douyin-windows"].verified,2,"看板只回读一次");
});

test("1210C 发起点预检：唯一02席位/旁聊解析与未回执请求检测",()=>{
  const {s,room,add}=fixture();
  const t1=p.formalBatchRequestTarget(s);
  assert.equal(t1.uuid,s.accounts[0].uuid);
  assert.equal(t1.room,room);
  assert.equal(t1.pending,false,"无请求时无待回执");
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope());
  assert.equal(p.formalBatchRequestTarget(s).pending,false,"请求已配对回执");
  // 追加一个只有请求没有回执的用户消息
  room.messages.push({id:crypto.randomUUID(),content:p.FORMAL_BATCH_REQUEST+"\n再来一批",role:"user",targets:[s.accounts[0]],status:"done",createdAtMs:NOW+5000});
  assert.equal(p.formalBatchRequestTarget(s).pending,true,"未回执请求置pending");
  // 席位不唯一
  const s2=structuredClone(s);s2.accounts.push({...s2.accounts[0],uuid:crypto.randomUUID()});
  assert.throws(()=>p.formalBatchRequestTarget(s2),/02 席位未唯一匹配/);
  // 无独立旁聊
  const s3=structuredClone(s);s3.cueDirectChats=[];
  assert.throws(()=>p.formalBatchRequestTarget(s3),/等待唯一的 02 独立旁聊/);
});

test("1210C 同业务键同版本不同内容记冲突不覆盖；缺业务日不计实绩",()=>{
  const {s,add}=fixture();
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope());
  p.syncOperations(s,NOW);
  const before=p.readLedger(s).formalBatches[0];
  // 同 batchId 同 revision 不同 records → 冲突，不覆盖
  add(p.FORMAL_BATCH_REPLY+"\n"+envelope({records:[winRec("weekly-07","weekly")]}),NOW+1000);
  const run=p.syncOperations(s,NOW+2000);
  assert.ok(run.rejected>=1,"同版本冲突计入拒绝");
  const after=p.readLedger(s).formalBatches[0];
  assert.deepEqual(after.records.map(r=>r.windowId),before.records.map(r=>r.windowId),"冲突不覆盖已入账批次");
  // 程序化通道同样报 conflict
  const r=p.receiveBusinessFormalBatch(s,JSON.parse(envelope({records:[winRec("weekly-08","weekly")]})),NOW+3000);
  assert.equal(r.action,"conflict");
  assert.equal(r.stored,0);
  // 缺业务日的记录不产生实绩：进 invalid-day 缺口
  const nodate=JSON.parse(envelope({batchId:"b-nodate",records:[{series:"ops-daily",store:"苏杭汇",platform:"美团经营宝",captured:CAP,at:Date.parse(CAP),sourceKind:"collection",evidenceRef:"ev-nodate",people:10,newSaves:1,newReviews:0}]}));
  const rr=p.receiveBusinessFormalBatch(s,nodate,NOW+4000);
  assert.ok(rr.status.gaps.some(g=>g.code==="invalid-day"),"缺业务日进缺口");
  assert.equal(rr.status.summary.countedComplete,0,"缺业务日不计实绩");
});
