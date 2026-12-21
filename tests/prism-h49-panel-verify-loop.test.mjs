import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H51C1 虚构样例：初始回读自循环修复 + 深层模拟标记。
// 复现主线 5be951a 回路：bind→consumeVerify→queueMicrotask→rerender→重绑→连读。
// 修复口径：按账号+业务日单次加载、显式刷新、失败不循环、旧页丢弃；
// 嵌套数组 simulated:true、evidence.source=mock-readback 不得污染正式。
// 全部本地虚构 DOM mock 与合成数据，无外发。
const result=await build({stdin:{contents:'export * from "./src/prism-h49-panel";export {buildH49VerifyFeedInput} from "./src/prism-verify-feed-consumer";export {guardProductionPorts} from "./src/prism-verify-feed-isolation";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=Date.parse("2026-12-22T10:00:00+08:00");
const AT=NOW-60000;
const rows=[{taskId:"T-H51",storeId:"S1",platform:"抖音来客",capability:"collection",executorSeat:"02",modelCalls:0,at:AT,lastEffectiveBusinessDay:"2026-12-21",source:"ops_report.status_json",receiptId:"r1",evidenceRef:"ev1",result:"executed",platformConfirmed:true,platformConfirmedAt:AT+1000}];
const F_OK={businessDay:"2026-12-21",channels:[{locator:{store:"S1",platform:"抖音来客"},status:"ok"}]};

const originalDoc=globalThis.document;
function mount(actions=[]){
  const handlers={};
  const btns=actions.map(a=>({dataset:{h49Action:a},addEventListener:(e,f)=>{handlers[a]=f;}}));
  const root={isConnected:true,querySelector:()=>null,querySelectorAll:q=>q==="[data-h49-action]"?btns:[]};
  globalThis.document={querySelector:s=>s==="[data-h49-team-panel]"?root:null};
  return {root,handlers};
}
function seed(){
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:rows},{now:()=>NOW});
}
const flush=async(n=6)=>{for(let i=0;i<n;i++)await new Promise(r=>setTimeout(r,0));};

test("H51C1 自循环修复：宿主重绑回路下端口只读一次",async()=>{
  seed();
  mount();
  let reads=0;let binds=0;let rerenders=0;
  const ports={feishu:()=>{reads++;return F_OK;}};
  // 宿主行为仿真：rerender 即重绑（这正是主线 5be951a 的自循环条件）
  const ctx={notice(){},rerender(){rerenders++;p.bindH49Panel(ctx);},verifyFeedPorts:ports,verifyFeedDay:()=>"2026-12-21"};
  p.bindH49Panel(ctx);binds++;
  await flush();
  // 再显式模拟多轮宿主重绘
  for(let i=0;i<4;i++){p.bindH49Panel(ctx);binds++;await flush();}
  assert.equal(reads,1,`重绑 ${binds+1} 次、重绘 ${rerenders} 次，端口仍只读一次（修复前连读5次至截断）`);
  const html=p.renderH49Panel();
  assert.match(html,/F:原件齐@2026-12-21/,"首读结果正常显示");
});

test("H51C1 显式刷新重读；失败不循环、手动可重试",async()=>{
  seed();
  const {handlers}=mount(["verifyRefresh"]);
  let reads=0;let fail=true;
  const ports={feishu:()=>{reads++;if(fail)throw Error("hive_lark_list 503");return F_OK;}};
  const ctx={notice(){},rerender(){p.bindH49Panel(ctx);},verifyFeedPorts:ports,verifyFeedDay:()=>"2026-12-21"};
  p.bindH49Panel(ctx);
  await flush();
  assert.equal(reads,1,"初始回读一次（失败）");
  assert.doesNotMatch(p.renderH49Panel(),/F:原件齐/,"失败无任何通过标注");
  // 重绑不再自动重读——失败不循环
  for(let i=0;i<3;i++){p.bindH49Panel(ctx);await flush();}
  assert.equal(reads,1,"失败后重绑不循环重读");
  // 显式刷新重试：恢复后成功
  fail=false;
  handlers.verifyRefresh();
  await flush();
  assert.equal(reads,2,"显式刷新重读一次");
  assert.match(p.renderH49Panel(),/F:原件齐@2026-12-21/,"重试成功后显示");
});

test("H51C1 空配置：无端口不读不报错不标注",async()=>{
  seed();
  mount();
  const notices=[];
  const ctx={notice(m){notices.push(m);},rerender(){}};
  p.bindH49Panel(ctx);   // 无 verifyFeedPorts
  await flush();
  const html=p.renderH49Panel();
  assert.doesNotMatch(html,/外部核验（F\/G\/H/,"无端口不渲染核验区");
  assert.equal(notices.filter(n=>/核验消费异常/.test(n)).length,0,"无异常日志");
});

test("H51C1 切账号重新加载；业务日变化重新加载",async()=>{
  seed();
  const {handlers}=mount(["switchAccount"]);
  let reads=0;
  const ports={feishu:()=>{reads++;return F_OK;}};
  let day="2026-12-21";
  const ctx={notice(){},rerender(){},verifyFeedPorts:ports,verifyFeedDay:()=>day};
  p.bindH49Panel(ctx);
  await flush();
  assert.equal(reads,1);
  // 同账号同业务日重绑：不重读
  p.bindH49Panel(ctx);await flush();
  assert.equal(reads,1,"同键不重读");
  // 业务日变化：重读
  day="2026-12-22";
  p.bindH49Panel(ctx);await flush();
  assert.equal(reads,2,"业务日变化重新加载");
  // 切账号：重读
  handlers.switchAccount();
  await flush();
  p.bindH49Panel(ctx);await flush();
  assert.equal(reads,3,"切账号后按新键重新加载");
});

test("H51C1 在途旧页丢弃：慢端口+更新刷新启动后，旧输出不写面板",async()=>{
  seed();
  const {handlers}=mount(["verifyRefresh"]);
  let reads=0;
  const slowPorts={feishu:async()=>{reads++;await new Promise(r=>setTimeout(r,30));return F_OK;}};
  const ctx={notice(){},rerender(){},verifyFeedPorts:slowPorts,verifyFeedDay:()=>"2026-12-21"};
  p.bindH49Panel(ctx);       // 初始回读启动（慢，30ms）
  await new Promise(r=>setTimeout(r,5));
  handlers.verifyRefresh();   // 显式刷新——更新的序号在途
  await new Promise(r=>setTimeout(r,80));   // 覆盖两次 30ms 慢端口回包
  await flush();
  // 两次都返回同形数据，但首次输出应被序号令牌丢弃；最终加载键归属最新一次
  assert.equal(reads,2,"两次读取发生");
  const html=p.renderH49Panel();
  assert.match(html,/F:原件齐@2026-12-21/,"最新一次结果落面板");
  assert.match(html,/已有更新的刷新在途，本次旧页输出丢弃/,"旧页丢弃有日志");
});

test("H51C1 嵌套 simulated:true 与 evidence.source=mock-readback 不得污染正式",async()=>{
  const dirty1={businessDay:"2026-12-21",channels:[{locator:{store:"S1",platform:"抖音来客"},status:"ok"}],meta:{nested:[{simulated:true}]}};
  const dirty2={businessDay:"2026-12-21",channels:[{locator:{store:"S1",platform:"抖音来客"},status:"ok"}],evidence:{source:"mock-readback"}};
  const dirty3={businessDay:"2026-12-21",channels:[{locator:{store:"S1",platform:"抖音来客"},status:"ok"}],list:[[[{sourceKind:"fixture-export"}]]]};
  for(const [name,out] of [["嵌套数组simulated",dirty1],["evidence mock-readback",dirty2],["三层数组sourceKind",dirty3]]){
    const built=await p.buildH49VerifyFeedInput({feishu:()=>out});
    assert.equal(built.report.simulated,true,`${name} → 整层模拟`);
    seed();
    p.bindH49PanelVerifyFeed(built.input);
    const html=p.renderH49Panel();
    assert.match(html,/核验来源标记为模拟，仅展示不采信/,`${name} → 不采信`);
    assert.match(html,/模拟·F:原件齐/,`${name} → 只进模拟展示位`);
  }
  // 阴性对照：生产合法 source 字段不误判
  const clean={businessDay:"2026-12-21",channels:[{locator:{store:"S1",platform:"抖音来客"},status:"ok"}],evidence:{source:"ops_report.status_json"},meta:{sourceKind:"prism_takeover_panel_feed"}};
  const built=await p.buildH49VerifyFeedInput({feishu:()=>clean});
  assert.equal(built.report.simulated,false,"生产合法 source 不误判");
  // 生产守护深层拒绝
  const guarded=p.guardProductionPorts({feishu:()=>dirty2});
  const built2=await p.buildH49VerifyFeedInput(guarded);
  assert.match(built2.report.blocked.join(" "),/宿主读取失败/,"生产守护深层拒绝 mock-readback");
  assert.equal(built2.input.feishu,undefined,"不进面板");
});

test("H51C1 深层循环引用不挂起扫描",async()=>{
  const cyclic={businessDay:"2026-12-21",channels:[{locator:{store:"S1",platform:"抖音来客"},status:"ok"}]};
  cyclic.self=cyclic;   // 循环引用
  const built=await p.buildH49VerifyFeedInput({feishu:()=>cyclic});
  assert.equal(built.report.simulated,false,"循环引用安全返回");
  assert.ok(built.input.feishu,"正常接入");
});

globalThis.document=originalDoc;
