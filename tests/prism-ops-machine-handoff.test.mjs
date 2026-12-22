import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// PRISM1222-H02 虚构验收：原机 084 与 Lenovo 按经核切换记录分轨。
// 本文件只使用虚构机器、虚构证据编号和离线时间，不触达真实设备。
const entry='export * as handoff from "./src/prism-ops-machine-handoff";';
const buildOptions={stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"};
if(globalThis.PRISM_TEST_BUILD_OPTIONS?.plugins)buildOptions.plugins=globalThis.PRISM_TEST_BUILD_OPTIONS.plugins;
const bundleResult=await build(buildOptions);
const p=await import("data:text/javascript;base64,"+Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));
const h=p.handoff;

const SWITCH=Date.parse("2026-12-22T18:00:00+08:00");
function transition(over={}){
  return {
    schema:"ops-fivestore-machine-transition-v1",
    transitionId:"h02-handoff-test-1",
    verificationStatus:"verified",
    effectiveAtMs:SWITCH,
    verifiedAtMs:SWITCH+60_000,
    evidenceRef:"offline-lenovo-handoff-evidence#18:00",
    legacy:{machineId:"084",label:"原机084",hostDeviceIds:["084","win-084"],hostDeviceNames:["原机084"]},
    next:{machineId:"Lenovo",label:"Lenovo五店机",hostDeviceIds:["lenovo","win-lenovo"],hostDeviceNames:["Lenovo","Lenovo五店机"]},
    ...over,
  };
}

test("H02 经核切换记录必须带核验状态、生效时间、证据引用和两台相异显式机器身份",()=>{
  const normalized=h.normalizeOpsMachineTransition(transition());
  assert.equal(normalized.ok,true,normalized.reason);
  assert.equal(normalized.value.legacy.machineId,"084");
  assert.equal(normalized.value.next.machineId,"Lenovo");

  for(const [label,mutation] of [
    ["缺核验状态",{verificationStatus:""}],
    ["未核验",{verificationStatus:"unverified"}],
    ["核验早于生效",{verifiedAtMs:SWITCH-1}],
    ["缺证据",{evidenceRef:""}],
    ["同机冒充切换",{next:{machineId:"084",label:"仍写084"}}],
    ["泛称冒充原机",{legacy:{machineId:"五店机",label:"五店机"}}],
    ["windows泛称冒充新机",{next:{machineId:"windows",label:"windows"}}],
    ["共享主机凭据无法分轨",{legacy:{machineId:"084",label:"原机084",hostDeviceIds:["shared-win"]},next:{machineId:"Lenovo",label:"Lenovo五店机",hostDeviceIds:["shared-win"]}}],
    ["新机主机凭据冒用原机身份",{next:{machineId:"Lenovo",label:"Lenovo五店机",hostDeviceIds:["084"]}}],
  ]){
    const bad=h.normalizeOpsMachineTransition(transition(mutation));
    assert.equal(bad.ok,false,label);
    assert.match(bad.reason,/核验|证据|相异|泛称|显式/,`${label}:${bad.reason}`);
  }
});

test("H02 经核切换记录不得把五店机/windows 泛称登记成任一机器的匹配凭据",()=>{
  for(const mutation of [
    {legacy:{machineId:"084",label:"原机084",hostDeviceIds:["windows"],hostDeviceNames:["原机084"]}},
    {next:{machineId:"lenovo",label:"Lenovo五店机",hostDeviceIds:["lenovo"],hostDeviceNames:["五店机"]}},
  ]){
    const bad=h.normalizeOpsMachineTransition(transition(mutation));
    assert.equal(bad.ok,false);
    assert.match(bad.reason,/泛称|通配|显式/);
  }
});

test("H02 切换边界：生效前归原机，生效时刻起归 Lenovo，时间无效不得判定",()=>{
  const normalized=h.normalizeOpsMachineTransition(transition());
  assert.equal(normalized.ok,true,normalized.reason);
  const tr=normalized.value;
  assert.equal(h.opsMachineSideForTime(tr,SWITCH-1),"legacy");
  assert.equal(h.opsMachineSideForTime(tr,SWITCH),"next");
  assert.equal(h.opsMachineSideForTime(tr,SWITCH+1),"next");
  assert.equal(h.opsMachineSideForTime(tr,Number.NaN),null);
});

test("H02 机器端点只按显式身份或登记主机精确匹配，五店机/windows 泛称不得通配",()=>{
  const tr=h.normalizeOpsMachineTransition(transition()).value;
  assert.equal(h.opsMachineEndpointMatches(tr.legacy,"win-084","原机084"),true);
  assert.equal(h.opsMachineEndpointMatches(tr.next,"win-lenovo","Lenovo"),true);
  assert.equal(h.opsMachineEndpointMatches(tr.next,"win-084","原机084"),false);
  assert.equal(h.opsMachineEndpointMatches(tr.legacy,"windows","五店机"),false);
  assert.equal(h.opsMachineEndpointMatches(tr.next,"windows","五店机"),false);
  assert.equal(h.opsMachineIdIsGeneric("五店机"),true);
  assert.equal(h.opsMachineIdIsGeneric("windows"),true);
  assert.equal(h.opsMachineIdIsGeneric("Lenovo"),false);
  assert.equal(h.opsMachineSideById(tr,"lenovo"),null,"小写 lenovo 不得冒充精确 Lenovo 执行身份");
});

test("H02 原机旧轨可在切换前完成；切换后原机继续执行或旧机采集冒到切换后一律拒绝",()=>{
  const tr=h.normalizeOpsMachineTransition(transition()).value;
  const ok=h.validateOpsMachineExecutionTiming({
    transition:tr,machineId:"084",issuedAtMs:SWITCH-10_000,stageAtMs:SWITCH-5_000,artifactCapturedAtMs:SWITCH-4_000,
  });
  assert.equal(ok.ok,true,ok.reason);

  for(const [label,input] of [
    ["原机切换后领取/交付",{machineId:"084",issuedAtMs:SWITCH-10_000,stageAtMs:SWITCH+1,artifactCapturedAtMs:SWITCH-4_000}],
    ["原机切换后采集",{machineId:"084",issuedAtMs:SWITCH-10_000,stageAtMs:SWITCH-5_000,artifactCapturedAtMs:SWITCH+1}],
    ["Lenovo切换前签发",{machineId:"Lenovo",issuedAtMs:SWITCH-1,stageAtMs:SWITCH+1,artifactCapturedAtMs:SWITCH+2}],
    ["Lenovo切换前采集",{machineId:"Lenovo",issuedAtMs:SWITCH,stageAtMs:SWITCH+1,artifactCapturedAtMs:SWITCH-1}],
    ["第三台机器",{machineId:"other-machine",issuedAtMs:SWITCH+1,stageAtMs:SWITCH+2,artifactCapturedAtMs:SWITCH+3}],
  ]){
    const bad=h.validateOpsMachineExecutionTiming({transition:tr,...input});
    assert.equal(bad.ok,false,label);
    assert.match(bad.reason,/切换|机器|身份|不得/,`${label}:${bad.reason}`);
  }

  const nextOk=h.validateOpsMachineExecutionTiming({
    transition:tr,machineId:"Lenovo",issuedAtMs:SWITCH,stageAtMs:SWITCH+10_000,artifactCapturedAtMs:SWITCH+9_000,
  });
  assert.equal(nextOk.ok,true,nextOk.reason);
});
