import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";

const sourceUrl=new URL("../src/prism-hive-task-events.ts",import.meta.url);
const mod=process.features.typescript
  ?await import(sourceUrl)
  :await (async()=>{
    const { build }=await import("esbuild");
    const bundled=await build({stdin:{contents:'export * from "./src/prism-hive-task-events";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
    return import("data:text/javascript;base64,"+Buffer.from(bundled.outputFiles[0].contents).toString("base64"));
  })();
const store=new Map();
globalThis.localStorage={
  getItem:(key)=>store.has(key)?store.get(key):null,
  setItem:(key,value)=>store.set(key,String(value)),
  removeItem:(key)=>store.delete(key),
};
const {
  approvalReceiptEventsFromRecords,
  approvalRevokeEventFromGrant,
  approvalRevokeEventsFromRecords,
  canonicalHiveTaskEventJson,
  encodeHiveTaskEventRow,
  hiveTaskEventOwnerKey,
  hiveTaskProjectionSummary,
  hiveTaskEventScopeForState,
  lifecycleKindForWorkOrderTransition,
  queueHiveTaskEvents,
  queueHiveTaskEventsAndSync,
  readHiveTaskEventLedger,
  resetHiveTaskEventSyncStateForTest,
  syncHiveTaskEvents,
  workOrderLifecycleEventFromOrder,
}=mod;

function clearShelf(){
  store.clear();
  resetHiveTaskEventSyncStateForTest();
}
function enableTarget(baseToken="baseTokenC04",tableId="tableC04"){
  store.set("prism.hiveTaskEvents.enabled","1");
  store.set("prism.hiveBaseToken",baseToken);
  store.set("prism.hiveTableId",tableId);
}
function currentScope(state=null){
  const scope=hiveTaskEventScopeForState(state);
  assert.ok(scope,"测试必须先有已启用目标才能取 scope");
  return scope;
}
async function settleAsync(times=12){
  for(let index=0;index<times;index+=1)await new Promise((resolve)=>setImmediate(resolve));
}
const order={id:"wo-c04",status:"paused",updatedAtMs:1000};
const grant={id:"grant-c04",workOrderId:"wo-c04",status:"revoked",updatedAtMs:1100,revokedAtMs:1100};
const action={
  workOrderId:"wo-c04",requestDedupeId:"dedupe-c04",actionKey:"act-c04",approvalId:"ap-c04",
  status:"decision_sent",protocolStatus:200,resultNote:"已提交",firstSeenMs:1190,lastSeenMs:1200,deviceId:"phone",
};
const pause=()=>workOrderLifecycleEventFromOrder(order,"pause","mac");
const revoke=()=>approvalRevokeEventFromGrant(grant,"mac");
const receipt=()=>approvalReceiptEventsFromRecords([action])[0];

async function sha256Hex(text){
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte)=>byte.toString(16).padStart(2,"0")).join("");
}

function fakeLark(){
  const rowsByDest=new Map();
  const writes=[];
  const writeTargets=[];
  const rowsFor=(args)=>{
    const key=`${args.baseToken}|${args.tableId}`;
    if(!rowsByDest.has(key))rowsByDest.set(key,[]);
    return rowsByDest.get(key);
  };
  const invoke=async(cmd,args)=>{
    if(cmd==="hive_lark_write"){
      const fields=JSON.parse(args.fieldsJson);
      writes.push(fields);
      writeTargets.push(`${args.baseToken}|${args.tableId}`);
      rowsFor(args).push(fields);
      return {ok:true};
    }
    if(cmd==="hive_lark_list"){
      const events=rowsFor(args).map((fields)=>JSON.parse(fields["内容JSON"]));
      const fingerprints=await Promise.all(events.map(async(event)=>sha256Hex(fieldsCanonical(event))));
      const variants=new Map();
      events.forEach((event,index)=>{
        const id=`${event.lane}|${event.eventId}`;
        if(!variants.has(id))variants.set(id,new Set());
        variants.get(id).add(fingerprints[index]);
      });
      const remoteEventKeys=[...new Set(events.map((event)=>`${event.lane}|${event.eventId}`))].sort();
      const remoteEventFingerprints=[...new Set(fingerprints)].sort();
      const conflictCount=[...variants.values()].filter((set)=>set.size>1).length;
      const projection=events.some((event)=>event.taskId==="wo-c04")?[{
        taskId:"wo-c04",lane:"real",generation:1,lifecycle:"revoked",receiptState:"receipted",
        appliedEventCount:3,staleEventCount:0,receiptCount:1,devices:["mac","phone"],ledgerFingerprint:"0123456789abcdef",
      }]:[];
      return {ok:true,data:{fields:[],data:[],record_id_list:[],skipped_lines:0,taskEvents:{
        remoteEventKeys,remoteEventFingerprints,projection,remoteEvents:remoteEventKeys.length,conflictCount,
      }}};
    }
    throw Error(`unexpected command ${cmd}`);
  };
  return {rowsByDest,writes,writeTargets,invoke};
}

function fieldsCanonical(event){
  const out={eventId:event.eventId,taskId:event.taskId,kind:event.kind,lane:event.lane,deviceId:event.deviceId,generation:event.generation,atMs:event.atMs};
  for(const key of["receiptId","outcome","evidenceRef","note"])if(event[key]!==undefined)out[key]=event[key];
  return JSON.stringify(out);
}

test("生产暂停、授权撤销与审批回执映射到同一真实任务",()=>{
  const p=pause();
  const r=revoke();
  const rc=receipt();
  assert.equal(new Set([p.taskId,r.taskId,rc.taskId]).size,1);
  assert.equal(p.kind,"pause");
  assert.equal(r.kind,"revoke");
  assert.equal(rc.kind,"receipt");
  assert.equal(rc.receiptId,"dedupe-c04");
  assert.equal(rc.deviceId,"phone","回执 deviceId 取产生审批动作的端");
  assert.equal(rc.atMs,1190,"终态回执重放刷新 lastSeenMs 时事件内容仍须稳定");
  assert.equal(approvalReceiptEventsFromRecords([{...action,status:"reserved",protocolStatus:0,resultNote:""}]).length,0,"reserved 尚未形成回执");
  assert.equal(approvalReceiptEventsFromRecords([{...action,status:"blocked",protocolStatus:0,resultNote:""}]).length,1,"blocked 等 non-reserved 终态不得因缺平台备注而丢回执事实");
  const replayed=approvalReceiptEventsFromRecords([{...action,lastSeenMs:1300}])[0];
  assert.equal(canonicalHiveTaskEventJson(replayed),canonicalHiveTaskEventJson(rc),"同一终态回执重放必须逐字节幂等");
  assert.equal(p.lane,"real");
  assert.equal(r.lane,"real");
  assert.equal(rc.lane,"real");
  const versionedOrder={...order,ruleVersion:"3"};
  const versionedGrant={...grant,ruleVersion:"3"};
  const versionedAction={...action,ruleVersion:"3"};
  assert.equal(workOrderLifecycleEventFromOrder(versionedOrder,"pause","mac").generation,3,"暂停事件须携带数字规则代次");
  assert.equal(approvalRevokeEventFromGrant(versionedGrant,"mac").generation,3,"撤销事件须携带同一数字规则代次");
  assert.equal(approvalReceiptEventsFromRecords([versionedAction])[0].generation,3,"回执事件须携带同一数字规则代次");
  assert.equal(workOrderLifecycleEventFromOrder({...order,ruleVersion:"not-numeric"},"pause","mac").generation,1,"非数字/空代次只能回退 legacy generation=1");
  const backfilled=approvalRevokeEventsFromRecords([{kind:"grant_revoked",workOrderId:"wo-c04",grantId:"grant-c04",deviceId:"mac",atMs:1100}])[0];
  assert.equal(backfilled.taskId,p.taskId);
  assert.equal(backfilled.eventId,r.eventId,"审计事件与真实撤销调用应推出同一确定撤销事实");
  assert.equal(workOrderLifecycleEventFromOrder(order,"pause","mac").eventId,p.eventId,"同一状态事实重放事件号确定");
});

test("工单状态迁移只把真实暂停与恢复映射为生命周期事件",()=>{
  assert.equal(lifecycleKindForWorkOrderTransition("in_progress","paused"),"pause");
  assert.equal(lifecycleKindForWorkOrderTransition("paused","in_progress"),"resume");
  assert.equal(lifecycleKindForWorkOrderTransition("failed","in_progress"),"resume");
  assert.equal(lifecycleKindForWorkOrderTransition("pending","in_progress"),null,"未暂停的首次开工不得伪造恢复事件");
  assert.equal(lifecycleKindForWorkOrderTransition("paused","done"),null);
  assert.equal(lifecycleKindForWorkOrderTransition("paused","paused"),null,"重复暂停状态不制造新事实");
});

test("离线队列精确重放只入一次，同号异内容不被覆盖",()=>{
  clearShelf();
  enableTarget();
  const scope=currentScope();
  const p=pause();
  assert.deepEqual(queueHiveTaskEvents([p,p],scope),{added:1,total:1});
  const conflicting={...p,deviceId:"phone"};
  assert.deepEqual(queueHiveTaskEvents([conflicting],scope),{added:1,total:2});
  const ledger=readHiveTaskEventLedger(scope);
  assert.equal(ledger.filter((event)=>event.eventId===p.eventId).length,2,"冲突变体保留给后端投影，不静默选边");
  assert.throws(()=>queueHiveTaskEvents([{...p,eventId:"bad id"}]),/不合法/);
  assert.throws(()=>queueHiveTaskEvents([{...p,unexpectedField:true}]),/不合法/,"未知字段须与 Rust deny_unknown_fields 同向拒绝");
});

test("Mac 离线后重放补缺：重复同步不双写，投影缓存到同一工单",async()=>{
  clearShelf();
  enableTarget();
  const scope=currentScope();
  const events=[pause(),revoke(),receipt()];
  queueHiveTaskEvents(events,scope);
  const lark=fakeLark();
  store.set("prism.hiveTaskEvents.enabled","0");
  const disabled=await syncHiveTaskEvents(lark.invoke);
  assert.equal(disabled.status,"disabled");
  assert.equal(lark.writes.length,0,"未显式启用时绝不写飞书");
  store.set("prism.hiveTaskEvents.enabled","1");
  const first=await syncHiveTaskEvents(lark.invoke);
  assert.equal(first.status,"synced");
  assert.equal(first.uploaded,3);
  assert.equal(lark.writes.length,3);
  const rowKeys=new Set(lark.writes.map((fields)=>fields["话题编号"]));
  assert.equal(rowKeys.size,3,"三种事件身份应有独立幂等行键");
  for(const fields of lark.writes){
    assert.equal(fields["类型"],"实验室-任务事件");
    assert.match(fields["话题编号"],/^tev1_r_[0-9a-f]{32}$/);
    const event=JSON.parse(fields["内容JSON"]);
    assert.equal(event.taskId,"wo-c04");
  }
  queueHiveTaskEvents(events,scope);
  const second=await syncHiveTaskEvents(lark.invoke);
  assert.equal(second.uploaded,0,"重连重放已由远端内容指纹去重，不产生双写");
  assert.equal(lark.writes.length,3);
  const line=hiveTaskProjectionSummary("wo-c04");
  assert.match(line,/已撤销/);
  assert.match(line,/回执 1 张/);
});

test("同号异内容冲突变体也上行：第三端可 fail-closed 而非只知一端事实",async()=>{
  clearShelf();
  enableTarget();
  const scope=currentScope();
  const first=pause();
  const second={...first,deviceId:"phone"};
  queueHiveTaskEvents([first,second],scope);
  const lark=fakeLark();
  const result=await syncHiveTaskEvents(lark.invoke);
  assert.equal(result.uploaded,2,"冲突变体不是精确重复，必须各自上行");
  assert.equal(result.status,"conflict","同号异内容上行后投影必须暴露冲突");
  const payloads=lark.writes.map((fields)=>JSON.parse(fields["内容JSON"]));
  assert.deepEqual(new Set(payloads.map((event)=>event.eventId)),new Set([first.eventId]));
  assert.deepEqual(new Set(payloads.map((event)=>event.deviceId)),new Set(["mac","phone"]));
  const again=await syncHiveTaskEvents(lark.invoke);
  assert.equal(again.uploaded,0,"远端已有两种 fingerprint 后精确重放不再补写");
  assert.equal(lark.writes.length,2);
});

test("同步途中新入队事件触发跟进轮次，不丢 Mac 离线期间事实",async()=>{
  clearShelf();
  enableTarget();
  const first=workOrderLifecycleEventFromOrder({id:"wo-c05",updatedAtMs:2000},"pause","mac");
  const second=workOrderLifecycleEventFromOrder({id:"wo-c05",updatedAtMs:2010},"resume","mac");
  const scope=currentScope();
  queueHiveTaskEvents([first],scope);
  const lark=fakeLark();
  const pending=syncHiveTaskEvents(lark.invoke);
  queueHiveTaskEvents([second],scope);
  await pending;
  assert.equal(lark.writes.length,2,"首轮同步开始后入队的事件必须由跟进轮次上行");
  assert.deepEqual(lark.writes.map((fields)=>JSON.parse(fields["内容JSON"]).kind),["pause","resume"]);
});

test("写入后回读缺事件 fail-closed：同轮不自动重发且本地队列保留",async()=>{
  clearShelf();
  enableTarget();
  const scope=currentScope();
  queueHiveTaskEvents([workOrderLifecycleEventFromOrder({id:"wo-c06",updatedAtMs:3000},"pause","mac")],scope);
  const writes=[];
  const invoke=async(cmd,args)=>{
    if(cmd==="hive_lark_write"){
      writes.push(JSON.parse(args.fieldsJson));
      return {ok:true};
    }
    if(cmd==="hive_lark_list"){
      return {ok:true,data:{fields:[],data:[],record_id_list:[],skipped_lines:0,taskEvents:{
        remoteEventKeys:[],remoteEventFingerprints:[],projection:[],remoteEvents:0,conflictCount:0,
      }}};
    }
    throw Error(`unexpected command ${cmd}`);
  };
  await assert.rejects(()=>syncHiveTaskEvents(invoke),/回读缺事件/);
  assert.equal(writes.length,1,"同一轮核验失败不得盲目重发");
  assert.equal(readHiveTaskEventLedger(scope).length,1,"本地事实必须保留待核");
});

test("QA03 A→B 离线切换：A 队列不写入 B，回到 A 后同目标重放不双写",async()=>{
  clearShelf();
  enableTarget("baseTokenA","tableA");
  const scopeA=currentScope();
  const events=[pause(),revoke(),receipt()];
  queueHiveTaskEvents(events,scopeA);
  const lark=fakeLark();
  enableTarget("baseTokenB","tableB");
  const scopeB=currentScope();
  assert.equal(readHiveTaskEventLedger(scopeA).length,3);
  assert.equal(readHiveTaskEventLedger(scopeB).length,0);
  const emptyB=await syncHiveTaskEvents(lark.invoke);
  assert.equal(emptyB.uploaded,0,"B 目标自己的空队列不得吸入 A 离线事件");
  assert.equal(lark.writes.length,0,"切换到 B 后不得补写 A 的事件");
  enableTarget("baseTokenA","tableA");
  const firstA=await syncHiveTaskEvents(lark.invoke);
  assert.equal(firstA.uploaded,3,"回到 A 后原 scope 队列仍可补齐");
  assert.equal(lark.writeTargets.filter((target)=>target==="baseTokenA|tableA").length,3);
  assert.match(hiveTaskProjectionSummary("wo-c04"),/已撤销/,"A scope 应有自己的投影缓存");
  const replayA=await syncHiveTaskEvents(lark.invoke);
  assert.equal(replayA.uploaded,0,"同目标精确重放不得双写");
  assert.equal(lark.writes.length,3);
  enableTarget("baseTokenB","tableB");
  assert.equal(hiveTaskProjectionSummary("wo-c04"),"","B scope 不得读取 A 的投影缓存");
  const replayB=await syncHiveTaskEvents(lark.invoke);
  assert.equal(replayB.uploaded,0);
  assert.equal(lark.writes.length,3,"B 重放仍不得吸入 A 事件");
});

test("QA03 mid-sync 切换 destination：逐写前复核，停止后续写入且回 A 只补缺",async()=>{
  clearShelf();
  enableTarget("baseTokenA","tableA");
  const scopeA=currentScope();
  const first=workOrderLifecycleEventFromOrder({id:"wo-mid",updatedAtMs:2000},"pause","mac");
  const second=workOrderLifecycleEventFromOrder({id:"wo-mid",updatedAtMs:2010},"resume","mac");
  queueHiveTaskEvents([first,second],scopeA);
  const lark=fakeLark();
  const switchingInvoke=async(cmd,args)=>{
    const result=await lark.invoke(cmd,args);
    if(cmd==="hive_lark_write"&&lark.writes.length===1)enableTarget("baseTokenB","tableB");
    return result;
  };
  await assert.rejects(()=>syncHiveTaskEvents(switchingInvoke),/owner\/destination已切换/);
  assert.equal(lark.writes.length,1,"目标切换后第二条不得在未复核情况下继续写");
  assert.equal(lark.writeTargets[0],"baseTokenA|tableA");
  assert.equal(readHiveTaskEventLedger(scopeA).length,2,"A scope 两条事实都必须保留");
  enableTarget("baseTokenA","tableA");
  const retry=await syncHiveTaskEvents(lark.invoke);
  assert.equal(retry.uploaded,1,"回 A 后只补缺失的第二条，不重发第一条");
  assert.equal(lark.writes.length,2);
  assert.ok(lark.writeTargets.every((target)=>target==="baseTokenA|tableA"));
  const replay=await syncHiveTaskEvents(lark.invoke);
  assert.equal(replay.uploaded,0,"同目标重放不得双写");
});

test("QA03 mid-sync 切换 team owner：同 destination 也停止，owner 恢复后只补缺",async()=>{
  clearShelf();
  enableTarget("baseTokenA","tableA");
  const alice={settings:{teamModeEnabled:true,teamServerUrl:"https://team.example"},teamSession:{username:"alice",serverTeamId:"team-a"},teamUsers:[{id:"tu-alice",username:"alice"}]};
  const bob={settings:{teamModeEnabled:true,teamServerUrl:"https://team.example"},teamSession:{username:"bob",serverTeamId:"team-b"},teamUsers:[{id:"tu-bob",username:"bob"}]};
  const aliceOtherTenant={...alice,teamSession:{username:"alice",serverTeamId:"team-b"}};
  assert.notEqual(hiveTaskEventOwnerKey(alice),hiveTaskEventOwnerKey(bob));
  assert.notEqual(hiveTaskEventOwnerKey(alice),hiveTaskEventOwnerKey(aliceOtherTenant),"同服务器同用户名但 serverTeamId 切换也必须换 owner");
  let state=alice;
  const scopeAlice=currentScope(state);
  const first=workOrderLifecycleEventFromOrder({id:"wo-owner",updatedAtMs:2100},"pause","mac");
  const second=workOrderLifecycleEventFromOrder({id:"wo-owner",updatedAtMs:2110},"resume","mac");
  queueHiveTaskEvents([first,second],scopeAlice);
  const lark=fakeLark();
  const switchingInvoke=async(cmd,args)=>{
    const result=await lark.invoke(cmd,args);
    if(cmd==="hive_lark_write"&&lark.writes.length===1)state=bob;
    return result;
  };
  await assert.rejects(
    ()=>syncHiveTaskEvents(switchingInvoke,{scope:scopeAlice,currentScope:()=>currentScope(state)}),
    /owner\/destination已切换/,
  );
  assert.equal(lark.writes.length,1,"owner 切换后第二条不得继续写");
  state=alice;
  const retry=await syncHiveTaskEvents(lark.invoke,{scope:scopeAlice,currentScope:()=>currentScope(state)});
  assert.equal(retry.uploaded,1,"owner 恢复后只补缺失第二条");
  assert.equal(lark.writes.length,2);
});

test("QA03 生产入口按当时 owner+destination 绑定：团队与表切换后事实不跨域",async()=>{
  clearShelf();
  const alice={settings:{teamModeEnabled:true,teamServerUrl:"https://team.example"},teamSession:{username:"alice"},teamUsers:[{id:"tu-alice",username:"alice"}]};
  const bob={settings:{teamModeEnabled:true,teamServerUrl:"https://team.example"},teamSession:{username:"bob"},teamUsers:[{id:"tu-bob",username:"bob"}]};
  let state=alice;
  enableTarget("baseTokenA","tableA");
  const lark=fakeLark();
  const host={invoke:lark.invoke,getState:()=>state,notice(){},rerender(){}};
  const eventA=workOrderLifecycleEventFromOrder({id:"wo-bound-a",updatedAtMs:2300},"pause","mac");
  queueHiveTaskEventsAndSync(host,[eventA],{force:true});
  await settleAsync();
  state=bob;
  enableTarget("baseTokenB","tableB");
  const eventB=workOrderLifecycleEventFromOrder({id:"wo-bound-b",updatedAtMs:2400},"pause","mac");
  queueHiveTaskEventsAndSync(host,[eventB],{force:true});
  await settleAsync();
  const rowsA=(lark.rowsByDest.get("baseTokenA|tableA")??[]).map((fields)=>JSON.parse(fields["内容JSON"]).taskId);
  const rowsB=(lark.rowsByDest.get("baseTokenB|tableB")??[]).map((fields)=>JSON.parse(fields["内容JSON"]).taskId);
  assert.deepEqual(rowsA,["wo-bound-a"],"A 目标只能收到 Alice/A scope 事实");
  assert.deepEqual(rowsB,["wo-bound-b"],"B 目标只能收到 Bob/B scope 事实，不得吸入 A 队列");
});

test("QA03 未绑定 legacy/unbound 事件永不自动上传，显式同 owner+destination 绑定才可同步",async()=>{
  clearShelf();
  enableTarget("baseTokenA","tableA");
  const scopeA=currentScope();
  const event=workOrderLifecycleEventFromOrder({id:"wo-legacy",updatedAtMs:2200},"pause","mac");
  queueHiveTaskEvents([event]);
  assert.equal(readHiveTaskEventLedger().length,1,"旧全局/未绑定队列只保留待人工核，不丢弃");
  assert.equal(readHiveTaskEventLedger(scopeA).length,0,"未绑定事件不得出现在 scoped 队列");
  const lark=fakeLark();
  const unbound=await syncHiveTaskEvents(lark.invoke);
  assert.equal(unbound.uploaded,0,"legacy/unbound 事件不得自动上传");
  assert.equal(lark.writes.length,0);
  queueHiveTaskEvents([event],scopeA);
  const bound=await syncHiveTaskEvents(lark.invoke);
  assert.equal(bound.uploaded,1,"同一事实显式绑定当前 owner+destination 后才可上传");
  assert.equal(lark.writes.length,1);
});

test("事件行编码使用与后端一致的 sha256 身份键",async()=>{
  const event=pause();
  const row=await encodeHiveTaskEventRow(event);
  assert.match(row["话题编号"],/^tev1_r_[0-9a-f]{32}$/);
  const expected=`tev1_r_${(await sha256Hex(`real|wo-c04|${event.eventId}`)).slice(0,32)}`;
  assert.equal(row["话题编号"],expected,"行键必须等于后端 sha256(lane|taskId|eventId) 前32位");
  assert.equal(row["状态"],"pause");
  assert.equal(row["创建时间"],"1000");
  const encoded=JSON.parse(row["内容JSON"]);
  assert.equal(encoded.taskId,"wo-c04");
  assert.equal(encoded.kind,"pause");
});

test("生产调用链静态契约：暂停、撤销、回执和投影均接到既有权限命令",async()=>{
  const team=await readFile(new URL("../src/prism-team.ts",import.meta.url),"utf8");
  const approval=await readFile(new URL("../src/prism-approval.ts",import.meta.url),"utf8");
  const statusIx=team.indexOf('await ctx.callCommand("set_work_order_status"');
  assert.ok(statusIx>=0,"缺真实工单状态生产调用");
  assert.ok(team.indexOf("workOrderLifecycleEventFromOrder",statusIx)>statusIx,"暂停/继续生产调用后未记录事件");
  const snapshotIx=team.indexOf("export async function snapshotInvoke");
  assert.ok(snapshotIx>=0,"缺 snapshotInvoke 统一生产命令出口");
  assert.ok(team.indexOf('cmd === "update_work_order"',snapshotIx)>snapshotIx,"统一出口未识别 update_work_order");
  assert.ok(team.indexOf("queueWorkOrderLifecycleEventAfterUpdate",snapshotIx)>snapshotIx,"统一出口未在状态合并后记录暂停/恢复事件");
  assert.ok(team.includes("function queueWorkOrderLifecycleEventAfterUpdate"),"缺工单生命周期事件统一接线函数");
  assert.ok(team.includes("function queueApprovalTaskEventsFromSnapshot"),"缺审批事件统一快照接线函数");
  assert.ok(team.indexOf("queueApprovalTaskEventsFromSnapshot(ctx, result)",snapshotIx)>snapshotIx,"统一快照出口未采集审批回执/撤销审计");
  assert.ok(team.includes("approvalReceiptEventsFromRecords"),"统一快照出口未接审批回执");
  assert.ok(team.includes("approvalRevokeEventsFromRecords"),"统一快照出口未接授权撤销审计");
  assert.ok(team.includes('hiveTaskProjectionSummary(o.id, "real", state)'),"工单板未消费同一任务投影");
  const prismUi=await readFile(new URL("../src/prism-ui.ts",import.meta.url),"utf8");
  const updateCalls=prismUi.match(/snapshotInvoke\(ctx,\s*"update_work_order"/g)??[];
  assert.ok(updateCalls.length>=4,"工作台/任务中心共用 update_work_order 生产入口须全部经过统一出口");
  assert.ok(prismUi.includes('status: "paused"'),"审批退回暂停生产入口缺失");
  const revokeIx=approval.indexOf("await approvalContract.revokeApprovalGrant");
  assert.ok(revokeIx>=0,"缺真实撤销授权生产调用");
  assert.ok(approval.indexOf("approvalRevokeEventFromGrant",revokeIx)>revokeIx,"撤销生产调用后未记录撤销事件");
  assert.ok(approval.includes('item.kind === "grant_revoked" && item.grantId === grant.id && item.atMs === grant.revokedAtMs'),"撤销事件须优先采用后端审计事实，重复点击不得伪造新撤销");
  assert.ok(approval.includes("approvalReceiptEventsFromRecords"),"审批回执未接入事件队列");
  assert.ok(approval.includes('hiveTaskProjectionSummary(grant.workOrderId, "real", state)'),"授权卡未消费同一任务回执投影");
  assert.ok(team.includes('"hive_lark_write"')===false,"工单消费方不得绕过同步器直接写");
});

test("权限面静态契约：仍只有既有 hive_lark_list/write，无新 ACL",async()=>{
  const buildRs=await readFile(new URL("../src-tauri/build.rs",import.meta.url),"utf8");
  const caps=await readFile(new URL("../src-tauri/capabilities/manager.json",import.meta.url),"utf8");
  for(const cmd of["hive_lark_task_event_apply","hive_lark_task_event_merge","hive_lark_task_event_project","hive_lark_task_event_sync"]){
    assert.equal(buildRs.includes(`"${cmd}"`),false,`${cmd} 不得新增自动权限`);
    assert.equal(caps.includes(cmd.replaceAll("_","-")),false,`${cmd} 不得进入webview ACL`);
    assert.equal(existsSync(new URL(`../src-tauri/permissions/autogenerated/${cmd}.toml`,import.meta.url)),false,`${cmd} 不得新增权限文件`);
  }
  assert.equal(buildRs.includes('"hive_lark_write"'),true);
  assert.equal(buildRs.includes('"hive_lark_list"'),true);
});
