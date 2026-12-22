import test from "node:test";
import assert from "node:assert/strict";
import {
  REAL_LINK_PROBE_STORE_ID,
  REAL_LINK_VISIBILITY_BUDGET_MS,
  emptyRealLinkProbeBoard,
  validateRealLinkProbeBoard,
  canonicalRealLinkProbeBoard,
  applyRealLinkProbeMutation,
  collectRealLinkObservation,
  realLinkTransportFreshnessSummary,
  runRealLinkProbeRound,
} from "../src/prism-real-link-probe.ts";

const digest=(letter="a")=>letter.repeat(24);
const categories=(letter="a")=>({
  task:{count:2,newestAtMs:900,digest:digest(letter)},
  messageReceipt:{count:1,newestAtMs:880,digest:digest(letter)},
  approval:{count:3,newestAtMs:870,digest:digest(letter)},
  fileIndex:{count:1,newestAtMs:860,digest:digest(letter)},
  memberStatus:{count:2,newestAtMs:850,digest:digest(letter)},
});
const clone=value=>JSON.parse(JSON.stringify(value));
const sameBoard=(a,b)=>JSON.stringify(canonicalRealLinkProbeBoard(a))===JSON.stringify(canonicalRealLinkProbeBoard(b));

test("隔离联测代次:CAS 领取只保留单一持有人,撤销终态不可恢复",()=>{
  const begin=applyRealLinkProbeMutation(emptyRealLinkProbeBoard(0),{
    type:"begin",deviceId:"device-a",storeId:REAL_LINK_PROBE_STORE_ID,nowMs:1000,sessionId:"rl-test-0001",
  });
  assert.equal(begin.status,"started");
  assert.equal(begin.changed,true);
  assert.equal(begin.session.generation,1);
  assert.equal(begin.session.state,"open");
  const sessionId=begin.session.sessionId;

  const claimed=applyRealLinkProbeMutation(begin.board,{
    type:"claim",sessionId,deviceId:"device-b",storeId:REAL_LINK_PROBE_STORE_ID,expectedGeneration:1,nowMs:1100,
  });
  assert.equal(claimed.status,"claimed");
  assert.equal(claimed.session.generation,2);
  assert.equal(claimed.session.claim.deviceId,"device-b");
  assert.equal(claimed.session.updatedAtMs,1100);

  const before=clone(claimed.board);
  const loser=applyRealLinkProbeMutation(claimed.board,{
    type:"claim",sessionId,deviceId:"device-c",storeId:REAL_LINK_PROBE_STORE_ID,expectedGeneration:2,nowMs:1110,
  });
  assert.equal(loser.status,"held");
  assert.equal(loser.changed,false);
  assert.equal(loser.session.claim.deviceId,"device-b","并发领取不得覆盖先写持有人");
  assert.ok(sameBoard(loser.board,before));

  const stale=applyRealLinkProbeMutation(claimed.board,{
    type:"claim",sessionId,deviceId:"device-c",storeId:REAL_LINK_PROBE_STORE_ID,expectedGeneration:1,nowMs:1110,
  });
  assert.equal(stale.status,"stale-generation");
  assert.equal(stale.changed,false);
  assert.ok(sameBoard(stale.board,before),"过期代次不得写入");

  const observedAfterRevokePrep=applyRealLinkProbeMutation(claimed.board,{
    type:"observe",sessionId,deviceId:"device-c",endpoint:"macos",storeId:REAL_LINK_PROBE_STORE_ID,expectedGeneration:2,categories:categories("b"),nowMs:1150,
  });
  assert.equal(observedAfterRevokePrep.status,"observed");
  assert.equal(observedAfterRevokePrep.session.generation,2,"观测不推进业务代次");
  assert.equal(observedAfterRevokePrep.session.observations.at(-1).latencyMs,50);

  const revoked=applyRealLinkProbeMutation(claimed.board,{
    type:"revoke",sessionId,deviceId:"device-a",storeId:REAL_LINK_PROBE_STORE_ID,expectedGeneration:2,nowMs:1200,
  });
  assert.equal(revoked.status,"revoked");
  assert.equal(revoked.session.state,"revoked");
  assert.equal(revoked.session.generation,3);
  assert.equal(revoked.session.revoke.deviceId,"device-a");

  const revive=applyRealLinkProbeMutation(revoked.board,{
    type:"claim",sessionId,deviceId:"device-c",storeId:REAL_LINK_PROBE_STORE_ID,expectedGeneration:3,nowMs:1210,
  });
  assert.equal(revive.status,"revoked-terminal");
  assert.equal(revive.changed,false,"撤销终态不得被领取/恢复");

  const terminalObservation=applyRealLinkProbeMutation(revoked.board,{
    type:"observe",sessionId,deviceId:"device-c",endpoint:"macos",storeId:REAL_LINK_PROBE_STORE_ID,expectedGeneration:3,categories:categories("c"),nowMs:1230,
  });
  assert.equal(terminalObservation.status,"observed");
  assert.equal(terminalObservation.session.observations.at(-1).latencyMs,30,"撤销后观测按撤销代次计时");
  validateRealLinkProbeBoard(terminalObservation.board);
});

test("隔离联测 schema:跨店、未知字段、非法代次和自由文本敏感内容 fail-closed",()=>{
  assert.throws(()=>applyRealLinkProbeMutation(emptyRealLinkProbeBoard(0),{
    type:"begin",deviceId:"device-a",storeId:"real-business-store",nowMs:1000,
  }),/隔离|跨店/,"非隔离 storeId 不得进入联测通道");

  const valid=applyRealLinkProbeMutation(emptyRealLinkProbeBoard(0),{
    type:"begin",deviceId:"device-a",storeId:REAL_LINK_PROBE_STORE_ID,nowMs:1000,sessionId:"rl-test-schema",
  }).board;
  const cross=structuredClone(valid);
  cross.sessions[0].storeId="real-business-store";
  assert.throws(()=>validateRealLinkProbeBoard(cross),/隔离|跨店/);

  const badGeneration=structuredClone(valid);
  badGeneration.sessions[0].generation=0;
  assert.throws(()=>validateRealLinkProbeBoard(badGeneration),/代次|generation|无效/);

  const unknown=structuredClone(valid);
  unknown.sessions[0].observations.push({
    deviceId:"device-a",endpoint:"macos",generation:1,firstSeenAtMs:1001,latencyMs:1,categories:categories(),
    note:"customer cookie token free text",
  });
  assert.throws(()=>validateRealLinkProbeBoard(unknown),/未知字段|schema|无效/,"自由文本/未知字段不得进入上行板");

  const badDigest=structuredClone(valid);
  badDigest.sessions[0].observations.push({
    deviceId:"device-a",endpoint:"macos",generation:1,firstSeenAtMs:1001,latencyMs:1,
    categories:{...categories(),task:{count:1,newestAtMs:1000,digest:"not-hex-digest"}},
  });
  assert.throws(()=>validateRealLinkProbeBoard(badDigest),/digest|摘要|无效/);
});

test("五类观测只上传计数/时间/不可逆摘要,并给出 10 秒可见性预算",()=>{
  const secret="customer-cookie-token-secret";
  const state={
    settings:{webdav:{lastSyncAtMs:9900,lastRemoteExportedAtMs:9800,syncEventsCursor:7,syncRealtimeEnabled:true}},
    selfHostedSyncStatus:{connected:true,connecting:false,latestSeq:9,lastError:null},
    workOrders:[{id:"wo-secret",status:"paused",storeId:"store-secret",platform:"xhs",updatedAtMs:8000,title:secret,content:secret}],
    groupChats:[{id:"g1",messages:[
      {id:"m1",status:"done",createdAtMs:8200,content:secret,task:{userMsgId:"u1",kind:"reply"},media:[{kind:"image",sizeBytes:10,syncBlobSha256:"a".repeat(64)}]},
      {id:"m2",status:"done",createdAtMs:8100,content:"ordinary"},
    ]}],
    approvalGrants:[{id:"g-secret",status:"revoked",updatedAtMs:8300,storeId:"store-secret",revokeReason:secret}],
    approvalActions:[{actionKey:"a-secret",status:"cancelled",lastSeenMs:8310,resultNote:secret}],
    approvalEvents:[{id:"e-secret",kind:"grant_revoked",atMs:8320,reason:secret}],
    teamSeatDirectory:[{account:"acc-secret",hostDeviceId:"device-a",hostOnline:true,updatedAtMs:8400,lastSeenAgoMs:20}],
  };
  const observed=collectRealLinkObservation(state,10000);
  assert.equal(observed.task.count,1);
  assert.equal(observed.task.newestAtMs,8000);
  assert.equal(observed.messageReceipt.count,1,"只把任务/回执消息计入回执观测");
  assert.equal(observed.approval.count,3,"授权/动作/事件合并为审批链观测");
  assert.equal(observed.fileIndex.count,1);
  assert.equal(observed.memberStatus.count,1);
  for(const item of Object.values(observed))assert.match(item.digest,/^[0-9a-f]{16,64}$/);
  const wire=JSON.stringify(observed);
  for(const leaked of[secret,"store-secret","wo-secret","g-secret","a-secret","acc-secret"]){
    assert.equal(wire.includes(leaked),false,"观测不得泄露业务原文或原始标识: "+leaked);
  }

  const visibility=realLinkTransportFreshnessSummary(state,10000);
  assert.equal(visibility.budgetMs,REAL_LINK_VISIBILITY_BUDGET_MS);
  assert.equal(visibility.lastSyncAgeMs,100);
  assert.equal(visibility.transportWithinBudget,true);
  assert.equal(visibility.connected,true);
  assert.equal(visibility.latestSeq,9);

  const stale=realLinkTransportFreshnessSummary({settings:{webdav:{lastSyncAtMs:1}},selfHostedSyncStatus:{connected:false,connecting:false,latestSeq:0,lastError:null}},30000);
  assert.equal(stale.transportWithinBudget,false);
  assert.ok(stale.lastSyncAgeMs>REAL_LINK_VISIBILITY_BUDGET_MS);
});

function memoryCas(){
  const channel="c".repeat(64);
  const cas={revision:0,channel,data:emptyRealLinkProbeBoard(0)};
  cas.transport={
    read:async()=>({revision:cas.revision,channel:cas.channel,data:structuredClone(cas.data)}),
    write:async(view,next)=>{
      if(view.revision!==cas.revision||view.channel!==cas.channel){
        throw Object.assign(new Error("另一台设备已更新"),{status:409});
      }
      cas.revision+=1;
      cas.data=structuredClone(next);
      return {revision:cas.revision,channel:cas.channel};
    },
  };
  return cas;
}

test("联测 CAS 往返:跨端领取/观测/撤销写后回读,冲突只重读不覆盖",async()=>{
  const cas=memoryCas();
  const started=await runRealLinkProbeRound(cas.transport,{
    intent:"sync",deviceId:"device-a",endpoint:"macos",storeId:REAL_LINK_PROBE_STORE_ID,categories:categories("a"),nowMs:1000,sessionId:"rl-cas-0001",
  });
  assert.equal(started.status,"started");
  assert.equal(started.revision,1);
  assert.equal(started.state,"open");
  assert.equal(started.generation,1);

  const claimed=await runRealLinkProbeRound(cas.transport,{
    intent:"sync",deviceId:"device-b",endpoint:"windows",storeId:REAL_LINK_PROBE_STORE_ID,categories:categories("b"),nowMs:1050,
  });
  assert.equal(claimed.status,"claimed");
  assert.equal(claimed.revision,2);
  assert.equal(claimed.holderDeviceId,"device-b");
  assert.equal(claimed.generation,2);

  const observed=await runRealLinkProbeRound(cas.transport,{
    intent:"sync",deviceId:"device-a",endpoint:"macos",storeId:REAL_LINK_PROBE_STORE_ID,categories:categories("a"),nowMs:1080,
  });
  assert.equal(observed.status,"observed");
  assert.equal(observed.revision,3,"观测本身也是一次 CAS 代写并回读");
  assert.equal(observed.generation,2,"观测不得推进领取/撤销代次");
  assert.equal(observed.latencyMs,30);
  assert.equal(observed.localWithinBudget,true);
  assert.equal(observed.withinBudget,false,"只有桌面两端回读时不得宣称同事件三端 10 秒可见");

  const revoked=await runRealLinkProbeRound(cas.transport,{
    intent:"revoke",deviceId:"device-a",endpoint:"macos",storeId:REAL_LINK_PROBE_STORE_ID,categories:categories("a"),nowMs:1200,
  });
  assert.equal(revoked.status,"revoked");
  assert.equal(revoked.state,"revoked");
  assert.equal(revoked.generation,3);
  assert.equal(revoked.latencyMs,0);
  assert.ok(cas.data.sessions[0].revoke,"回读板必须包含撤销事实");

  await assert.rejects(()=>cas.transport.write({revision:1,channel:cas.channel},cas.data),/另一台设备/,"底层 CAS 必须拒绝旧 revision");

  const race=memoryCas();
  await runRealLinkProbeRound(race.transport,{
    intent:"sync",deviceId:"device-a",endpoint:"macos",storeId:REAL_LINK_PROBE_STORE_ID,categories:categories("a"),nowMs:2000,sessionId:"rl-race-0001",
  });
  const originalWrite=race.transport.write;
  let interfered=false;
  race.transport.write=async(view,next)=>{
    if(!interfered){
      interfered=true;
      const other=applyRealLinkProbeMutation(race.data,{
        type:"claim",sessionId:"rl-race-0001",deviceId:"device-c",storeId:REAL_LINK_PROBE_STORE_ID,expectedGeneration:1,nowMs:2010,
      });
      assert.equal(other.status,"claimed");
      race.revision+=1;
      race.data=other.board;
    }
    return originalWrite(view,next);
  };
  const recovered=await runRealLinkProbeRound(race.transport,{
    intent:"sync",deviceId:"device-b",endpoint:"windows",storeId:REAL_LINK_PROBE_STORE_ID,categories:categories("b"),nowMs:2020,
  });
  assert.equal(recovered.conflictRecovered,true);
  assert.equal(recovered.holderDeviceId,"device-c","冲突恢复只能重读对方先写结果");
  assert.notEqual(recovered.holderDeviceId,"device-b");
  assert.equal(race.data.sessions[0].claim.deviceId,"device-c");
});
