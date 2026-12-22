import test from "node:test";
import assert from "node:assert/strict";
import {
  REAL_LINK_PROBE_STORE_ID,
  REAL_LINK_VISIBILITY_BUDGET_MS,
  emptyRealLinkProbeBoard,
  validateRealLinkProbeBoard,
  applyRealLinkProbeMutation,
  realLinkTransportFreshnessSummary,
  realLinkEventVisibilitySummary,
  runRealLinkProbeRound,
} from "../src/prism-real-link-probe.ts";

const digest=(letter="a")=>letter.repeat(24);
const categories=(letter="a")=>({
  task:{count:1,newestAtMs:900,digest:digest(letter)},
  messageReceipt:{count:1,newestAtMs:880,digest:digest(letter)},
  approval:{count:1,newestAtMs:870,digest:digest(letter)},
  fileIndex:{count:1,newestAtMs:860,digest:digest(letter)},
  memberStatus:{count:1,newestAtMs:850,digest:digest(letter)},
});

function startedBoard(){
  const begin=applyRealLinkProbeMutation(emptyRealLinkProbeBoard(0),{
    type:"begin",deviceId:"mac-device",storeId:REAL_LINK_PROBE_STORE_ID,nowMs:1000,sessionId:"rl-h05-0001",
  });
  const claimed=applyRealLinkProbeMutation(begin.board,{
    type:"claim",sessionId:"rl-h05-0001",deviceId:"win-device",storeId:REAL_LINK_PROBE_STORE_ID,expectedGeneration:1,nowMs:1100,
  });
  return {board:claimed.board,sessionId:"rl-h05-0001",generation:2};
}

function observe(board,sessionId,deviceId,endpoint,nowMs,categoryLetter="a"){
  return applyRealLinkProbeMutation(board,{
    type:"observe",sessionId,deviceId,endpoint,storeId:REAL_LINK_PROBE_STORE_ID,expectedGeneration:2,categories:categories(categoryLetter),nowMs,
  });
}

test("H05：三端落地必须按同一事件/代次取证，最近同步时间不能替代同单可见",()=>{
  const {board:claimed,sessionId,generation}=startedBoard();
  let board=claimed;
  for(const [device,endpoint,at,letter] of[
    ["mac-device","macos",1120,"a"],
    ["win-device","windows",1130,"b"],
    ["ios-device","iosNative",1140,"c"],
  ]){
    const result=observe(board,sessionId,device,endpoint,at,letter);
    assert.equal(result.status,"observed");
    assert.equal(result.session.observations.at(-1).endpoint,endpoint);
    board=result.board;
  }
  validateRealLinkProbeBoard(board);
  const visibility=realLinkEventVisibilitySummary(board,sessionId,generation);
  assert.equal(visibility.eventKey,`${sessionId}/${generation}`);
  assert.equal(visibility.allRequiredLanded,true);
  assert.equal(visibility.withinBudget,true);
  assert.deepEqual(visibility.missingEndpoints,[]);
  assert.equal(visibility.endpoints.macos.observed,true);
  assert.equal(visibility.endpoints.windows.observed,true);
  assert.equal(visibility.endpoints.iosNative.observed,true);
  assert.ok(visibility.maxLatencyMs<=REAL_LINK_VISIBILITY_BUDGET_MS);

  const transportOnly=realLinkTransportFreshnessSummary({
    settings:{webdav:{lastSyncAtMs:9900,syncRealtimeEnabled:true}},
    selfHostedSyncStatus:{connected:true,connecting:false,latestSeq:9,lastError:null},
  },10000);
  assert.equal(transportOnly.transportWithinBudget,true,"对照：通道新鲜度本身仍可为真");
  const noIos=structuredClone(board);
  noIos.sessions[0].observations=noIos.sessions[0].observations.filter((item)=>item.endpoint!=="iosNative");
  const missing=realLinkEventVisibilitySummary(noIos,sessionId,generation);
  assert.equal(missing.allRequiredLanded,false);
  assert.equal(missing.withinBudget,false);
  assert.deepEqual(missing.missingEndpoints,["iosNative"],"仅有新鲜同步时间或桌面两端不得冒充 iOS 落地");
});

test("H05：旧代次与飞书入口都不能计入原生 iOS 三端落地",()=>{
  const {board:claimed,sessionId,generation}=startedBoard();
  let board=claimed;
  for(const [device,endpoint,at] of[["mac-device","macos",1120],["win-device","windows",1130]]){
    board=observe(board,sessionId,device,endpoint,at).board;
  }
  const staleIos=structuredClone(board);
  staleIos.sessions[0].observations.push({
    deviceId:"ios-device",endpoint:"iosNative",generation:1,firstSeenAtMs:1110,latencyMs:10,categories:categories("d"),
  });
  validateRealLinkProbeBoard(staleIos);
  const stale=realLinkEventVisibilitySummary(staleIos,sessionId,generation);
  assert.equal(stale.allRequiredLanded,false);
  assert.deepEqual(stale.missingEndpoints,["iosNative"],"旧代次观测不得补当前代次");

  const feishuOnly=structuredClone(board);
  feishuOnly.sessions[0].observations.push({
    deviceId:"feishu-device",endpoint:"feishu",generation,firstSeenAtMs:1135,latencyMs:35,categories:categories("e"),
  });
  validateRealLinkProbeBoard(feishuOnly);
  const feishu=realLinkEventVisibilitySummary(feishuOnly,sessionId,generation);
  assert.equal(feishu.feishuObserved,true);
  assert.equal(feishu.allRequiredLanded,false);
  assert.deepEqual(feishu.missingEndpoints,["iosNative"],"飞书入口单列，不得替代原生 iOS");
});

test("H05：schema 缺端点或未知端点 fail-closed",()=>{
  const {board,sessionId}=startedBoard();
  const observed=observe(board,sessionId,"mac-device","macos",1120);
  assert.equal(observed.status,"observed");
  const missingEndpoint=structuredClone(observed.board);
  delete missingEndpoint.sessions[0].observations[0].endpoint;
  assert.throws(()=>validateRealLinkProbeBoard(missingEndpoint),/端点|endpoint|无效/);
  const badEndpoint=structuredClone(observed.board);
  badEndpoint.sessions[0].observations[0].endpoint="web-or-unknown";
  assert.throws(()=>validateRealLinkProbeBoard(badEndpoint),/端点|endpoint|无效/);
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

test("H05：联测轮次结果只有同代次三端齐落地才给 10 秒通过",async()=>{
  const cas=memoryCas();
  const start=await runRealLinkProbeRound(cas.transport,{
    intent:"sync",deviceId:"mac-device",endpoint:"macos",storeId:REAL_LINK_PROBE_STORE_ID,categories:categories("a"),nowMs:1000,sessionId:"rl-h05-round",
  });
  assert.equal(start.status,"started");
  assert.equal(start.eventVisibility.allRequiredLanded,false);
  assert.equal(start.withinBudget,false);

  const claim=await runRealLinkProbeRound(cas.transport,{
    intent:"sync",deviceId:"win-device",endpoint:"windows",storeId:REAL_LINK_PROBE_STORE_ID,categories:categories("b"),nowMs:1050,
  });
  assert.equal(claim.status,"claimed");
  assert.equal(claim.eventVisibility.endpoints.windows.observed,true);
  assert.equal(claim.eventVisibility.endpoints.macos.observed,false,"Mac 尚未回读 claim 代次，不能用创建代次冒充");
  assert.equal(claim.withinBudget,false);

  const ios=await runRealLinkProbeRound(cas.transport,{
    intent:"sync",deviceId:"ios-device",endpoint:"iosNative",storeId:REAL_LINK_PROBE_STORE_ID,categories:categories("c"),nowMs:1080,
  });
  assert.equal(ios.eventVisibility.endpoints.iosNative.observed,true);
  assert.equal(ios.eventVisibility.endpoints.macos.observed,false);
  assert.equal(ios.withinBudget,false);

  const mac=await runRealLinkProbeRound(cas.transport,{
    intent:"sync",deviceId:"mac-device",endpoint:"macos",storeId:REAL_LINK_PROBE_STORE_ID,categories:categories("a"),nowMs:1100,
  });
  assert.equal(mac.eventVisibility.allRequiredLanded,true);
  assert.equal(mac.eventVisibility.withinBudget,true);
  assert.equal(mac.withinBudget,true);
  assert.equal(mac.localLatencyMs,50);
  assert.equal(mac.localWithinBudget,true);
});
