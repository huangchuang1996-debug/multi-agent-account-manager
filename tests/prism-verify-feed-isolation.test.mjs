import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// 1742C 虚构样例：C01 回收的生产/虚构隔离转换层。
// 核心不变式：无端口/虚构端口入生产/生产源带模拟标记——绝不显示通过；
// 预览输出强制模拟位；切模式后在途回包丢弃。全部本地虚构数据，无外发。
const result=await build({stdin:{contents:'export * from "./src/prism-verify-feed-isolation";export {buildH49VerifyFeedInput} from "./src/prism-verify-feed-consumer";export {renderH49Panel,ingestH49StoreMachineReport,bindH49PanelVerifyFeed,resetH49Panel} from "./src/prism-h49-panel";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=Date.parse("2026-12-22T10:00:00+08:00");
const AT=NOW-60000;
const rows=[{taskId:"T-1742-A",storeId:"S1",platform:"抖音来客",capability:"collection",executorSeat:"02",modelCalls:0,at:AT,lastEffectiveBusinessDay:"2026-12-21",source:"ops_report.status_json",receiptId:"r1",evidenceRef:"ev1",result:"executed",platformConfirmed:true,platformConfirmedAt:AT+1000}];
const F_OK={businessDay:"2026-12-21",channels:[{locator:{store:"S1",platform:"抖音来客"},status:"ok"}]};
const H_OK={takeovers:{verdict:"pass",keys:[{key:"S1|抖音来客|collection",verdict:"pass",recoveryPath:"none",reasons:[],businessDay:"2026-12-21"}]},source:"prism_takeover_panel_feed"};
const G_OK={batchDay:"2026-12-21",reviewsFeed:{entries:[{storeId:"S1",platform:"抖音来客",stage:"displayed",stageLabel:"平台已展示"}]},missing:[],skipped:[],rows:[{storeId:"S1",platform:"抖音来客",reviewId:"",batchDay:"2026-12-21"}]};

function seedPanel(){
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:rows},{now:()=>NOW});
}

test("1742C 生产守护：干净输出透传；消费进面板正常显示",async()=>{
  const ports=p.guardProductionPorts({feishu:()=>F_OK,reviews:()=>G_OK,takeovers:()=>H_OK});
  const built=await p.buildH49VerifyFeedInput(ports);
  assert.equal(built.report.blocked.length,0,"三路干净无阻塞");
  assert.ok(built.input.feishu);
  seedPanel();
  p.bindH49PanelVerifyFeed(built.input);
  const html=p.renderH49Panel();
  assert.match(html,/F:原件齐@2026-12-21/,"生产干净输出正常显示");
});

test("1742C 虚构端口进生产链路：构造即拒 port-kind-mismatch",()=>{
  const fictional=p.createFictionalPort(()=>F_OK);
  assert.ok(p.isFictionalPort(fictional));
  assert.throws(
    ()=>p.guardProductionPorts({feishu:fictional}),
    /port-kind-mismatch/,
    "虚构端口不得进入生产链路",
  );
});

test("1742C 生产源携带模拟标记：读取失败，绝不显示通过",async()=>{
  const cases=[
    {name:"simulated 标志",out:{...F_OK,simulated:true}},
    {name:"simulatedOnly 标志",out:{...F_OK,simulatedOnly:1}},
    {name:"source 含 mock-server",out:{...F_OK,source:"mock-server-export"}},
    {name:"source 中文模拟",out:{...F_OK,source:"模拟导出"}},
    {name:"source fixtures",out:{...F_OK,source:"fixtures/daily"}},
  ];
  for(const c of cases){
    const ports=p.guardProductionPorts({feishu:()=>c.out,reviews:()=>G_OK,takeovers:()=>H_OK});
    const built=await p.buildH49VerifyFeedInput(ports);
    assert.match(built.report.blocked.join(" "),/宿主读取失败/,`${c.name} → 读取失败`);
    assert.equal(built.input.feishu,undefined,`${c.name} → 不进面板`);
    seedPanel();
    p.bindH49PanelVerifyFeed(built.input);
    const html=p.renderH49Panel();
    assert.doesNotMatch(html,/F:原件齐/,`${c.name} → 绝不显示通过`);
  }
  // 阴性对照：mockingbird 不算模拟词（单词边界）
  const clean=p.guardProductionPorts({feishu:()=>({...F_OK,source:"mockingbird-daily"})});
  const built=await p.buildH49VerifyFeedInput(clean);
  assert.ok(built.input.feishu,"mockingbird 单词不误伤");
});

test("1742C 预览守护：非虚构端口构造即拒；输出强制模拟位",async()=>{
  assert.throws(()=>p.guardPreviewPorts({feishu:()=>F_OK}),/port-kind-mismatch/,"真实函数不得进预览链路");
  const ports=p.guardPreviewPorts({feishu:p.createFictionalPort(()=>F_OK)});
  const built=await p.buildH49VerifyFeedInput(ports);
  assert.equal(built.report.simulated,true,"预览输出强制 simulated");
  seedPanel();
  p.bindH49PanelVerifyFeed(built.input);
  const html=p.renderH49Panel();
  assert.match(html,/核验来源标记为模拟，仅展示不采信/,"预览数据只进模拟展示位");
  assert.match(html,/模拟·F:原件齐/);
});

test("1742C 无端口：hasProductionPorts=false，消费层未接入绝不标通过",async()=>{
  const guard=p.createVerifyFeedGuard({});
  assert.equal(guard.getState().hasProductionPorts,false);
  assert.equal(guard.ports(),undefined);
  const built=await p.buildH49VerifyFeedInput({});
  assert.equal(built.report.fed,false);
  assert.equal(built.input.feishu,undefined,"无端口无任何通过标注");
});

test("1742C 模式开关：epoch/isCurrent 在途丢弃；预览进出隔离",async()=>{
  const prod={feishu:()=>F_OK};
  const prev={feishu:p.createFictionalPort(()=>F_OK)};
  const guard=p.createVerifyFeedGuard({productionPorts:prod,previewPorts:prev,allowPreview:true});
  assert.equal(guard.getState().mode,"production");
  assert.equal(guard.getState().canEnterPreview,true);
  const t0=guard.token();
  assert.ok(guard.isCurrent(t0),"同 epoch 在途有效");
  // 进预览：epoch 递增，旧令牌失效
  assert.equal(guard.enterPreview(),true);
  assert.equal(guard.isCurrent(t0),false,"切模式后旧在途回包须丢弃");
  assert.ok(guard.ports(),"预览端口可用");
  const built=await p.buildH49VerifyFeedInput(guard.ports());
  assert.equal(built.report.simulated,true,"预览消费强制模拟");
  // 未授权预览不得进入
  const strict=p.createVerifyFeedGuard({productionPorts:prod,previewPorts:prev,allowPreview:false});
  assert.equal(strict.enterPreview(),false);
  assert.equal(strict.getState().mode,"production");
  // 退出预览回到生产
  guard.exitPreview();
  assert.equal(guard.getState().mode,"production");
  const built2=await p.buildH49VerifyFeedInput(guard.ports());
  assert.equal(built2.report.simulated,false,"回生产后消费不带模拟");
});

test("1742C 在途切模式回包丢弃（端到端时序）",async()=>{
  let release;const gate=new Promise(r=>release=r);
  const guard=p.createVerifyFeedGuard({
    productionPorts:{feishu:async()=>{await gate;return F_OK;}},
    previewPorts:{feishu:p.createFictionalPort(()=>F_OK)},
    allowPreview:true,
  });
  const t=guard.token();
  const pending=p.buildH49VerifyFeedInput(guard.ports());
  guard.enterPreview();          // 消费在途期间切预览
  release();
  const built=await pending;
  assert.equal(guard.isCurrent(t),false,"回包到达时令牌已失效——调用方须丢弃");
});
