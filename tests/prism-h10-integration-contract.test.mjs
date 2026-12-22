import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const read=(path)=>readFileSync(new URL(`../${path}`,import.meta.url),"utf8");
const noConflict=(src,path)=>assert.doesNotMatch(src,/^(<{7}|={7}|>{7})/m,`${path} 不得保留冲突标记`);

test("H10 integration preserves combined business ledger fields and preview lifecycle",()=>{
  const data=read("src/prism-business-data.ts");
  noConflict(data,"src/prism-business-data.ts");
  for(const token of [
    'import type { CompetitorReview, CompetitorSample } from "./prism-mobile-competitor";',
    'import type { RankSample } from "./prism-business-history";',
    'import type { DiagMoney } from "./prism-live-ads-diagnosis";',
    "competitorSamples?:CompetitorSample[]",
    "competitorReviews?:CompetitorReview[]",
    "rankSamples?:RankSample[]",
    "liveAdsMoney?:DiagMoney[]",
  ]) assert.ok(data.includes(token),`business-data missing ${token}`);

  const business=read("src/prism-business.ts");
  noConflict(business,"src/prism-business.ts");
  for(const token of [
    "let mobileCompetitorPreview:CompetitorImport|null=null;",
    "let rankPreview:RankSample[]=[];",
    "let moneyPreview:DiagMoney[]=[];",
    "mobileCompetitorPreview=null",
    "rankPreview=[]",
    "moneyPreview=[]",
    "renderMobileCompetitorPanel(d,write,mobileCompetitorPreview)",
    "historyPanel(d,historyScope.store,historyScope.platform,write&&admin,rankPreview,rankBench)",
    "recordsPanel(d,tab,write,recordPreview,recordStore,moneyPreview)",
    'kind==="confirmMobileCompetitor"',
    'kind==="confirmRankSamples"',
    'kind==="liveAdsMoney"||kind==="confirmLiveAdsMoney"',
  ]) assert.ok(business.includes(token),`business missing ${token}`);
});

test("H10 integration preserves F02/F05/F06 main entry wiring",()=>{
  const main=read("src/main.ts");
  noConflict(main,"src/main.ts");
  for(const token of [
    "createOpsFiveStoreH48Host",
    "OPS_H47_ENVELOPE_MARKER",
    "queueOpsFiveStoreHostIngest(nextSnapshot)",
    "queueOpsFiveStoreHostIngest(snapshot)",
    "REAL_LINK_PROBE_COMMAND",
    "renderRealLinkProbePanel",
    "runRealLinkProbeRound",
    "bindMobileTaskBridge",
    "pollMobileTaskBridge",
    "renderMobileTaskBridgeSection",
    "submitNativeMobileApprovalDecision",
  ]) assert.ok(main.includes(token),`main missing ${token}`);
});

test("H10 integration preserves F03/F07 collector host gates and midday evidence semantics",()=>{
  const host=read("scripts/h49-collect-host.mjs");
  noConflict(host,"scripts/h49-collect-host.mjs");
  for(const token of [
    "controller_waitTimeoutMs_exceeds_300s_cap",
    "controller_maxWaitMs_exceeds_300s_cap",
    "freeDiskGib",
    "diskFreeMb",
    "midday-partial",
    "artifact_midday_partial_pending_final",
    "reprojected_held_partial_evidence_kept",
  ]) assert.ok(host.includes(token),`h49 host missing ${token}`);
});

test("H10 integration keeps exact Node 22 type dependency and no floating range",()=>{
  const pkg=JSON.parse(read("package.json"));
  assert.equal(pkg.devDependencies?.["@types/node"],"22.20.8");
  const lock=JSON.parse(read("package-lock.json"));
  assert.equal(lock.packages?.["node_modules/@types/node"]?.version,"22.20.8");
});
