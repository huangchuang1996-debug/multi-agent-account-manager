import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// 1245C 虚构样例：批次入账→运营中心刷新通知、状态栏 paused/补采可用性、
// 暂停/恢复/同键重复/切身份/已核2项保留。状态探测与直播专项不生成虚构日报。
const bundle=await build({stdin:{contents:'export * from "./src/prism-business-data";export * from "./src/prism-business-feed";export * from "./src/prism-business-formal";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
const DAY="2026-12-19",NOW=Date.parse("2026-12-20T10:00:00+08:00"),CAP="2026-12-20T09:30+08:00",AT=Date.parse(CAP);
const okRec=(store,platform)=>({series:"ops-daily",store,platform,day:DAY,captured:CAP,at:AT,sourceKind:"collection",evidenceRef:"ev-"+store,people:10,newSaves:1,newReviews:0});
const env=(over={})=>({schema:"business-formal-batch-v1",batchId:"b1",revision:1,day:DAY,source:"ops_report",authorized:true,records:[],missing:[],...over});
function fixture(){
  memory.clear();
  const seat={providerId:"muse",uuid:crypto.randomUUID()};
  const room={providerId:"muse",accountUuid:seat.uuid,activeTopicId:"topic-fb",archivedTopics:[],messages:[]};
  const s={platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},
    accounts:[{...seat,alias:"02 · 商家经营"}],cueDirectChats:[room],groupChats:[],workOrders:[]};
  const add=(text,ms=NOW)=>{
    const q={id:crypto.randomUUID(),content:p.FORMAL_BATCH_REQUEST+"\n接收正式批次",role:"user",targets:[seat],status:"done",createdAtMs:ms-1};
    const a={id:crypto.randomUUID(),content:text,sender:seat,role:"assistant",replyToId:q.id,status:"done",createdAtMs:ms};
    room.messages.push(q,a);return a;
  };
  return {s,room,add,seat};
}
const flush=()=>new Promise(r=>setTimeout(r,0));

test("1245C 批次入账触发刷新通知：deduped/conflict 不通知、合并去重",async()=>{
  const {s}=fixture();
  let calls=0;
  p.setFormalBatchListener(()=>{calls++;});
  p.receiveBusinessFormalBatch(s,env({records:[okRec("苏杭汇","抖音来客")]}),NOW);
  await flush();
  assert.equal(calls,1,"入账通知一次");
  p.receiveBusinessFormalBatch(s,env({records:[okRec("海屿季","美团经营宝")]}),NOW+100);
  p.receiveBusinessFormalBatch(s,env({batchId:"b3",records:[okRec("江南公社","抖音来客")]}),NOW+200);
  await flush();
  assert.equal(calls,2,"微任务窗口内多批次合并为一次刷新");
  p.receiveBusinessFormalBatch(s,env({records:[okRec("苏杭汇","抖音来客")]}),NOW+300);// deduped
  p.receiveBusinessFormalBatch(s,env({records:[]}),NOW+400);// conflict
  p.receiveBusinessFormalBatch(s,{bad:true},NOW+500);// rejected
  await flush();
  assert.equal(calls,2,"deduped/conflict/rejected 不通知刷新");
  p.setFormalBatchListener(undefined);
  p.receiveBusinessFormalBatch(s,env({batchId:"b4",records:[okRec("芝小官","抖音来客")]}),NOW+600);
  await flush();
  assert.equal(calls,2,"注销后不再通知");
});

test("1245C 旁聊同步入账同样通知刷新",async()=>{
  const {s,add}=fixture();
  let calls=0;
  p.setFormalBatchListener(()=>{calls++;});
  add(p.FORMAL_BATCH_REPLY+"\n"+JSON.stringify(env({batchId:"b-chat",records:[okRec("苏杭汇","抖音来客")]})));
  p.syncOperations(s,NOW);
  await flush();
  assert.equal(calls,1,"旁聊入账通知");
  add(p.FORMAL_BATCH_REPLY+"\n"+JSON.stringify(env({batchId:"b-chat"})),NOW+1000);
  p.syncOperations(s,NOW+2000);
  await flush();
  assert.equal(calls,1,"同键重复不通知");
  p.setFormalBatchListener(undefined);
});

test("1245C 状态栏传递paused原因与补采可用性",()=>{
  const {s,add,seat}=fixture();
  // 无请求 → 暂停原因 + 不可发起提示
  assert.match(p.formalIntakeStatusLine(s),/^正式批次暂停：/);
  // 已发请求未回执 → 等待回执
  const room=s.cueDirectChats[0];
  room.messages.push({id:crypto.randomUUID(),content:p.FORMAL_BATCH_REQUEST+"\n接收正式批次",role:"user",targets:[seat],status:"done",createdAtMs:NOW});
  assert.equal(p.formalIntakeStatusLine(s),"正式批次已请求 · 等待回执");
  // 回执到达 → 可发起补采
  room.messages.push({id:crypto.randomUUID(),content:p.FORMAL_BATCH_REPLY+"\n{}",sender:seat,role:"assistant",status:"done",createdAtMs:NOW+1,replyToId:room.messages[room.messages.length-1].id});
  assert.equal(p.formalIntakeStatusLine(s),"正式批次可发起补采");
  // 结构坏 → 暂停原因直通
  assert.match(p.formalIntakeStatusLine({...s,cueDirectChats:[]}),/^正式批次暂停：/);
  // 探测与直播专项不生成虚构日报
  assert.equal(p.businessFormalLiveStatus(s,{now:NOW,day:DAY}).summary.countedComplete,0,"探测不产生实绩");
});

test("1245C 暂停/恢复/同键重复/切身份/已核2项保留",async()=>{
  const {s,add}=fixture();
  p.receiveBusinessFormalBatch(s,env({records:[okRec("苏杭汇","抖音来客"),okRec("海屿季","美团经营宝")],missing:[{store:"江南公社",platform:"抖音来客",reason:"日期待核"}]}),NOW);
  let live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.summary.countedComplete,2,"已核2项保留");
  assert.ok(live.paused,"无请求时暂停");
  add(p.FORMAL_BATCH_REPLY+"\n"+JSON.stringify(env({batchId:"b-rev",records:[okRec("江南公社","抖音来客")]})));
  p.syncOperations(s,NOW);
  live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.paused,undefined,"配对回执到达后暂停解除");
  assert.equal(live.summary.countedComplete,3,"补齐后3项");
  // 同键重复回放
  p.syncOperations(s,NOW+5000);
  assert.equal(p.businessFormalLiveStatus(s,{now:NOW,day:DAY}).summary.countedComplete,3,"重放不重复入账");
  // 切身份
  const s2={...structuredClone(s),localDeviceId:crypto.randomUUID()};
  assert.equal(p.businessFormalLiveStatus(s2,{now:NOW,day:DAY}).summary.countedComplete,0,"切身份不串");
});
