import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H51C2 合成样例：消费层逐条核对业务日、主体、任务代次，拒绝旧证据。
// 复现交接 readonly-receipts.cjs：12/18 的评价行与接管键在 12/19 页透传成功。
// 全部本地合成数据；G 输出按真实契约（reviewsFeed.entries 与 rows 同序对应）。
const result=await build({stdin:{contents:'export {buildH49VerifyFeedInput} from "./src/prism-verify-feed-consumer";export {renderH49Panel,ingestH49StoreMachineReport,bindH49PanelVerifyFeed,resetH49Panel} from "./src/prism-h49-panel";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const DAY="2026-12-19",OLD="2026-12-18";
const gRow=(store,platform,reviewId,batchDay,over={})=>({storeId:store,platform,reviewId,batchDay,jobIds:["batch-"+batchDay],stage:"displayed",...over});
const gOut=(rows,batchDay=DAY)=>({batchDay,rows,missing:[],skipped:[],
  reviewsFeed:{entries:rows.map(r=>({storeId:r.storeId,platform:r.platform,reviewId:r.reviewId,stage:r.stage,stageLabel:r.stage==="displayed"?"平台已展示":"状态未明",nextStep:"—",sendAllowed:false}))}});
const hKey=(store,platform,over={})=>({key:`${store}|${platform}|collect`,storeId:store,platform,capability:"collect",verdict:"pass",recoveryPath:"none",reasons:[],businessDay:DAY,...over});
const hOut=keys=>({takeovers:{verdict:"pass",keys},source:"prism_takeover_panel_feed"});

test("H51C2 交接复现：12/18 评价行与接管键在 12/19 页被拒，12/19 正常",async()=>{
  const o=await p.buildH49VerifyFeedInput({
    reviews:()=>gOut([gRow("S","P","T-old",OLD),gRow("S","P","T-new",DAY)]),
    takeovers:()=>hOut([hKey("S","P",{businessDay:OLD}),hKey("S2","P")]),
  },{businessDay:DAY});
  assert.deepEqual(o.input.reviews.entries.map(e=>[e.reviewId,e.stage,e.batchDay]),[["T-new","displayed",DAY]],"仅当日评价行保留且带自身证据日");
  assert.deepEqual(o.input.takeovers.keys.map(k=>[k.key,k.verdict]),[["S2|P|collect","pass"]],"他日接管键被拒");
  assert.equal(o.report.rejected.reviews,1);
  assert.equal(o.report.rejected.takeovers,1);
  assert.match(o.report.blocked.join(" "),/G评价：拒绝旧证据 1 条（业务日 2026-12-18≠2026-12-19×1）/);
  assert.match(o.report.blocked.join(" "),/H接管：拒绝旧证据 1 键（业务日 2026-12-18≠2026-12-19×1）/);
  assert.equal(o.input.takeovers.verdict,"unverified","有拒收时顶层不保留 pass");
});

test("H51C2 旧证据被拒时不论裁决：他日未明/驳回同样不进当日页",async()=>{
  const o=await p.buildH49VerifyFeedInput({
    reviews:()=>gOut([gRow("S","P","T1",OLD,{stage:"status_unknown"})]),
    takeovers:()=>hOut([hKey("S","P",{businessDay:OLD,verdict:"rejected"})]),
  },{businessDay:DAY});
  assert.equal(o.input.reviews.entries.length,0);
  assert.equal(o.input.takeovers.keys.length,0);
});

test("H51C2 主体：条目无对应证据行/键与字段不符/非当前主体 → 拒绝",async()=>{
  // G：feed 条目 reviewId 与 rows 均不对应（同序位置主体不符，且无检索命中）
  const g=gOut([gRow("S","P","T1",DAY)]);
  g.reviewsFeed.entries[0].reviewId="T-forged";
  let o=await p.buildH49VerifyFeedInput({reviews:()=>g},{businessDay:DAY});
  assert.equal(o.input.reviews.entries.length,0);
  assert.match(o.report.blocked.join(" "),/主体无对应证据行×1/);
  // H：key 串与字段不符
  o=await p.buildH49VerifyFeedInput({takeovers:()=>hOut([hKey("S","P",{key:"S9|P|collect"})])},{businessDay:DAY});
  assert.equal(o.input.takeovers.keys.length,0);
  assert.match(o.report.blocked.join(" "),/键与主体字段不符×1/);
  // 名册：旧门店证据被拒
  o=await p.buildH49VerifyFeedInput({
    reviews:()=>gOut([gRow("OLD","P","T1",DAY),gRow("S","P","T2",DAY)]),
    takeovers:()=>hOut([hKey("OLD","P"),hKey("S","P")]),
  },{businessDay:DAY,subjects:["S|P"]});
  assert.deepEqual(o.input.reviews.entries.map(e=>e.storeId),["S"]);
  assert.deepEqual(o.input.takeovers.keys.map(k=>k.storeId),["S"]);
  assert.match(o.report.blocked.join(" "),/非当前主体×1/);
});

test("H51C2 代次：给定上下文代次须相等；未给定时同主体只留最高代次",async()=>{
  // 上下文代次 3：代次 2 旧、代次 4 超前、缺代次的 pass 降级
  let o=await p.buildH49VerifyFeedInput({takeovers:()=>hOut([
    hKey("A","P",{generation:2}),hKey("B","P",{generation:4}),hKey("C","P",{generation:3}),hKey("D","P"),
  ])},{businessDay:DAY,generation:3});
  assert.deepEqual(o.input.takeovers.keys.map(k=>[k.storeId,k.verdict]),[["C","pass"],["D","unverified"]]);
  assert.match(o.report.blocked.join(" "),/旧代次×1；代次超前×1/);
  assert.equal(o.report.downgraded.takeovers,1);
  assert.equal(o.input.takeovers.keys[1].reasons[0].code,"missing-evidence-generation");
  // 未给上下文代次：同键 1/2 两代，只留 2
  o=await p.buildH49VerifyFeedInput({takeovers:()=>hOut([hKey("S","P",{generation:1}),hKey("S","P",{generation:2,verdict:"rejected"})])},{businessDay:DAY});
  assert.deepEqual(o.input.takeovers.keys.map(k=>[k.generation,k.verdict]),[[2,"rejected"]],"旧代次 pass 不得盖过新代次驳回");
  // G 行级代次同规
  o=await p.buildH49VerifyFeedInput({reviews:()=>gOut([gRow("S","P","T",DAY,{generation:1}),gRow("S","P","T",DAY,{generation:2,stage:"status_unknown"})])},{businessDay:DAY});
  assert.deepEqual(o.input.reviews.entries.map(e=>e.stage),["status_unknown"]);
});

test("H51C2 缺逐条证据日：通过类降级未证实，非通过照常展示",async()=>{
  const g={batchDay:DAY,missing:[],reviewsFeed:{entries:[
    {storeId:"S",platform:"P",reviewId:"T1",stage:"displayed",stageLabel:"平台已展示"},
    {storeId:"S",platform:"P",reviewId:"T2",stage:"status_unknown",stageLabel:"状态未明"},
  ]}};   // 无 rows：无逐条证据日
  const o=await p.buildH49VerifyFeedInput({reviews:()=>g,takeovers:()=>hOut([hKey("S","P",{businessDay:undefined}),hKey("S2","P",{businessDay:undefined,verdict:"rejected"})])},{businessDay:DAY});
  assert.deepEqual(o.input.reviews.entries.map(e=>[e.stage,e.stageLabel]),[["evidence_unverified","证据业务日未证"],["status_unknown","状态未明"]]);
  assert.deepEqual(o.input.takeovers.keys.map(k=>k.verdict),["unverified","rejected"]);
  assert.equal(o.input.takeovers.keys[0].reasons[0].code,"missing-evidence-business-day");
  assert.equal(o.report.downgraded.reviews,1);
  assert.equal(o.report.downgraded.takeovers,1);
});

test("H51C2 F 渠道 locator 他日拒收；面板不再显示旧证据通过",async()=>{
  const f={businessDay:DAY,channels:[
    {locator:{store:"S1",platform:"抖音来客",businessDay:DAY},status:"ok"},
    {locator:{store:"S2",platform:"抖音来客",businessDay:OLD},status:"ok"},
  ]};
  const o=await p.buildH49VerifyFeedInput({
    feishu:()=>f,
    reviews:()=>gOut([gRow("S1","抖音来客","T",OLD)]),
    takeovers:()=>hOut([hKey("S1","抖音来客",{key:"S1|抖音来客|collection",capability:"collection",businessDay:OLD})]),
  },{businessDay:DAY});
  assert.deepEqual(o.input.feishu.channels.map(c=>c.locator.store),["S1"]);
  assert.equal(o.report.rejected.feishu,1);
  const NOW=Date.parse("2026-12-20T10:00:00+08:00");
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:[{taskId:"T",storeId:"S1",platform:"抖音来客",capability:"collection",executorSeat:"02",modelCalls:0,at:NOW-60000,lastEffectiveBusinessDay:DAY,source:"ops_report.status_json",receiptId:"r",evidenceRef:"e",result:"executed",platformConfirmed:true,platformConfirmedAt:NOW-50000}]},{now:()=>NOW});
  p.bindH49PanelVerifyFeed(o.input);
  const html=p.renderH49Panel();
  assert.doesNotMatch(html,/G:平台已展示/,"旧评价不显示已展示");
  assert.doesNotMatch(html,/H:接管核验通过/,"旧接管不显示通过");
  assert.match(html,/F:原件齐@2026-12-19/,"当日 F 正常");
});

test("H53 条目不能盖过来源中的日期、批次或代次冲突", async () => {
  for (const [field, patch] of Object.entries({
    date: {batchDay: OLD}, job: {jobIds: ["other"]}, batch: {batchId:"unrelated"}, generation: {generation: 1}, valid: {},
  })) {
    const g = gOut([gRow("A","P","R",DAY,{generation: 2, ...patch})]);
    g.batchId = "batch-a";
    Object.assign(g.reviewsFeed.entries[0], {batchDay: DAY, jobId: "batch-"+DAY, generation: 2});
    const {input} = await p.buildH49VerifyFeedInput({reviews:()=>g},{businessDay:DAY,generation:2});
    assert.equal(input.reviews.entries.some(e=>e.stage==="displayed"), field==="valid", field);
  }
});
