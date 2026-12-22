import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// PRISM1222-H02 虚构验收：经营工单/回执 schema 与经核机器切换分轨绑定。
const entry='export * as ops from "./src/prism-ops-fivestore";';
const buildOptions={stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"};
if(globalThis.PRISM_TEST_BUILD_OPTIONS?.plugins)buildOptions.plugins=globalThis.PRISM_TEST_BUILD_OPTIONS.plugins;
const bundleResult=await build(buildOptions);
const p=await import("data:text/javascript;base64,"+Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));
const ops=p.ops;

const SWITCH=Date.parse("2026-12-22T18:00:00+08:00");
const DAY="2026-12-22";
function transition(over={}){
  return {
    schema:"ops-fivestore-machine-transition-v1",
    transitionId:"h02-handoff-core",
    verificationStatus:"verified",
    effectiveAtMs:SWITCH,
    verifiedAtMs:SWITCH+60_000,
    evidenceRef:"offline-lenovo-handoff-evidence#18:00",
    legacy:{machineId:"084",label:"原机084",hostDeviceIds:["084"],hostDeviceNames:["原机084"]},
    next:{machineId:"Lenovo",label:"Lenovo五店机",hostDeviceIds:["Lenovo"],hostDeviceNames:["Lenovo"]},
    ...over,
  };
}
function profile(machineId="Lenovo",over={}){
  return {
    schema:"ops-fivestore-profile-v2",
    storeId:"S1",storeName:"苏杭汇",entityName:"昆山首创奥特莱斯店",platform:"抖音来客",
    businessDay:DAY,deviceId:machineId,deviceAlias:machineId==="Lenovo"?"Lenovo五店机":"原机084",
    sourceVersion:"laike-2026-12-22-r1",machineTransition:transition(),...over,
  };
}
function issue(machineId,issuedAtMs){
  const normalized=ops.normalizeOpsFiveStoreProfile(profile(machineId));
  assert.equal(normalized.ok,true,normalized.reason);
  return ops.issueOpsFiveStoreExecutionSpec({
    profile:normalized.value,taskId:"T-H02-MACHINE",seat:"02",now:issuedAtMs,challengeId:`ch-${machineId}-${issuedAtMs}`,
    validUntilMs:issuedAtMs+600_000,readOnlyTools:["desktop_ui_tree"],ruleVersion:"1",
  });
}
function proof(spec,over={}){
  return {
    schema:"ops-fivestore-proof-v2",taskId:spec.taskId,seat:spec.seat,deviceId:spec.profile.deviceId,deviceAlias:spec.profile.deviceAlias,
    machineTransitionId:spec.profile.machineTransition.transitionId,
    storeId:spec.profile.storeId,storeName:spec.profile.storeName,entityName:spec.profile.entityName,platform:spec.profile.platform,
    businessDay:spec.profile.businessDay,challengeId:spec.challengeId,sourceVersion:spec.profile.sourceVersion,
    accessMethod:"direct-local-original",artifactKind:"local-original",artifactHash:"a".repeat(64),artifactCapturedAtMs:spec.issuedAtMs+1000,
    artifactBytes:4096,metrics:{people:1,newSaves:2,newReviews:3},...over,
  };
}

test("H02 经营工单必须携带经核切换记录与显式机器身份，泛称或缺记录不得通过",()=>{
  const good=ops.normalizeOpsFiveStoreProfile(profile("Lenovo"));
  assert.equal(good.ok,true,good.reason);
  assert.equal(good.value.deviceId,"Lenovo");
  assert.equal(good.value.machineTransition.transitionId,"h02-handoff-core");

  for(const [label,input] of [
    ["缺切换记录",{...profile("Lenovo"),machineTransition:undefined}],
    ["未核验切换",{...profile("Lenovo"),machineTransition:transition({verificationStatus:"unverified"})}],
    ["windows泛称",profile("windows")],
    ["五店机泛称",profile("五店机")],
    ["第三台机器",profile("other-machine")],
  ]){
    const bad=ops.normalizeOpsFiveStoreProfile(input);
    assert.equal(bad.ok,false,label);
    assert.match(bad.reason,/切换|机器|泛称|显式|核验/,`${label}:${bad.reason}`);
  }
});

test("H02 挑战按经核切换时间分轨签发：原机只能切前，Lenovo只能切后",()=>{
  const legacy=issue("084",SWITCH-60_000);
  assert.equal(legacy.ok,true,legacy.reason);
  assert.equal(legacy.value.profile.deviceId,"084");
  const next=issue("Lenovo",SWITCH);
  assert.equal(next.ok,true,next.reason);
  assert.equal(next.value.profile.deviceId,"Lenovo");

  for(const [label,machineId,at] of [
    ["原机切后签发","084",SWITCH],
    ["Lenovo切前签发","Lenovo",SWITCH-1],
  ]){
    const bad=issue(machineId,at);
    assert.equal(bad.ok,false,label);
    assert.match(bad.reason,/切换|签发/,`${label}:${bad.reason}`);
  }
});

test("H02 回执必须携带同一切换号；切换后原机旧证据与跨机证明不得入账",()=>{
  const legacy=issue("084",SWITCH-60_000).value;
  const legacyProof=proof(legacy,{artifactCapturedAtMs:SWITCH-10_000});
  const legacyValid=ops.validateOpsFiveStoreEventProof("deliver",legacy,legacyProof,SWITCH-5_000);
  assert.equal(legacyValid.ok,true,legacyValid.reason);

  for(const [label,op,at] of [
    ["缺切换号",{...legacyProof,machineTransitionId:""},SWITCH-5_000],
    ["错切换号",{...legacyProof,machineTransitionId:"other-transition"},SWITCH-5_000],
    ["原机切换后继续交付",legacyProof,SWITCH+1],
    ["原机切换后采集",{...legacyProof,artifactCapturedAtMs:SWITCH+1},SWITCH-5_000],
  ]){
    const bad=ops.validateOpsFiveStoreEventProof("deliver",legacy,op,at);
    assert.equal(bad.ok,false,label);
    assert.match(bad.reason,/切换|机器|不得/,`${label}:${bad.reason}`);
  }

  const next=issue("Lenovo",SWITCH).value;
  const nextValid=ops.validateOpsFiveStoreEventProof("deliver",next,proof(next),SWITCH+2_000);
  assert.equal(nextValid.ok,true,nextValid.reason);
});

test("H02 切换前合法采集交付的原件可由03在切换后复核；原机切换后不得继续领取或交付",()=>{
  const legacy=issue("084",SWITCH-60_000).value;
  const legacyProof=proof(legacy,{artifactCapturedAtMs:SWITCH-10_000});
  const reviewAfter=ops.validateOpsFiveStoreEventProof("review",legacy,{...legacyProof,independentReadback:true},SWITCH+2_000);
  assert.equal(reviewAfter.ok,true,reviewAfter.reason);
  const readbackAfter=ops.validateOpsFiveStoreEventProof("readback",legacy,legacyProof,SWITCH+2_000);
  assert.equal(readbackAfter.ok,true,readbackAfter.reason);
  for(const action of ["claim","deliver"]){
    const bad=ops.validateOpsFiveStoreEventProof(action,legacy,legacyProof,SWITCH+1);
    assert.equal(bad.ok,false,action);
    assert.match(bad.reason,/切换|原机|不得/);
  }
});
