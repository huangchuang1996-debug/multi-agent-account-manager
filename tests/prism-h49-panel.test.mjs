import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H49-C 桌面可见状态红测：蜂巢实验室内嵌十一席调度虚构面板。
async function load(entry){
  const result=await build({stdin:{contents:`export * from "${entry}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
  return import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
}
const panel=await load("./src/prism-h49-panel");
const hive=await load("./src/prism-hive-panel");
const map=new Map();
globalThis.localStorage={getItem:k=>map.get(k??"")??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
globalThis.window={innerHeight:800,addEventListener(){},confirm:()=>true};

function fakeDom(){
  const buttons=new Map();
  const root={
    isConnected:true,
    querySelector(){return null;},
    querySelectorAll(sel){
      if(sel!=="[data-h49-action]")return [];
      return [..."bindSeats routeOld routeNew quotaCritical failoverM06 failoverRules resume".split(" ")].map(a=>{
        if(!buttons.has(a))buttons.set(a,{dataset:{h49Action:a},_fn:null,addEventListener(ev,fn){if(ev==="click")this._fn=fn;},async click(){if(this._fn)await this._fn();}});
        return buttons.get(a);
      });
    },
  };
  return {root,async click(action){
    root.querySelectorAll("[data-h49-action]");
    const btn=buttons.get(action);
    if(!btn)throw new Error("按钮不存在: "+action);
    await btn.click();
    await new Promise(r=>setTimeout(r,8));
  }};
}
function setupPanel(){
  const dom=fakeDom();
  globalThis.document={querySelector:sel=>sel==="[data-h49-team-panel]"?dom.root:null,createElement:()=>({})};
  return dom;
}
function setupHive(){
  const root={querySelector(){return null;},querySelectorAll(){return [];}};
  globalThis.document={querySelector:sel=>sel==="[data-hive-lab]"?root:null,createElement:()=>({})};
  return root;
}

test("H49面板初始如实标注十一席、待绑定、额度分类、规则兜底与禁止投产",()=>{
  panel.resetH49Panel();
  const html=panel.renderH49Panel();
  for(const label of ["H49 十一席调度","待绑定","虚构样例","禁止投产","401","403","429","超时","规则兜底","仅为规划","模型次数无实测为未知"]){
    assert.match(html,new RegExp(label),label);
  }
  assert.equal(panel.h49PanelState().snapshot.seats.length,11);
});

test("面板先显示07未绑定不产能，绑定虚构身份后07派单且只用自己的授权",async()=>{
  panel.resetH49Panel();
  const dom=setupPanel();
  const notices=[];
  panel.bindH49Panel({notice:m=>notices.push(m),rerender(){}});
  await dom.click("routeNew");
  let snap=panel.h49PanelState().snapshot;
  assert.equal(snap.tasks.length,0,"未绑定时不得留下已派任务");
  await dom.click("bindSeats");
  snap=panel.h49PanelState().snapshot;
  assert.equal(snap.seats.filter(s=>s.status==="active"&&["07","08","09"].includes(s.seat)).length,3);
  await dom.click("routeNew");
  snap=panel.h49PanelState().snapshot;
  const task=snap.tasks.find(t=>t.taskId==="T-H49-PANEL-NEW");
  assert.equal(task.status,"routed");
  assert.equal(task.seat,"07");
  assert.equal(task.authorizationId,"auth-07-fiction");
  assert.ok(notices.some(n=>/07样例: routed→07/.test(n)),notices.join("|"));
});

test("面板可记录临界额度、切06旁聊、双路失效转零模型规则并从检查点续接",async()=>{
  panel.resetH49Panel();
  const dom=setupPanel();
  panel.bindH49Panel({notice(){},rerender(){}});
  await dom.click("bindSeats");
  await dom.click("routeOld");
  await dom.click("routeNew");
  await dom.click("quotaCritical");
  await dom.click("failoverM06");
  let state=panel.h49PanelState();
  assert.equal(state.snapshot.commander.commander,"m06");
  await dom.click("failoverRules");
  state=panel.h49PanelState();
  assert.equal(state.snapshot.commander.commander,"rules");
  assert.equal(state.snapshot.commander.mode,"rule");
  assert.equal(state.rulePlan.plannedModelCalls,0);
  assert.equal(state.rulePlan.modelCalls,"unknown");
  assert.equal(state.rulePlan.executionEvidence.takenOver,false);
  await dom.click("resume");
  state=panel.h49PanelState();
  assert.ok(state.snapshot.tasks.some(t=>t.progress?.some(p=>p.stage==="resumed")),"应记录检查点续接");
  const html=panel.renderH49Panel();
  assert.match(html,/rules\/rule/);
  assert.match(html,/modelCalls=unknown/);
  assert.match(html,/未实测/);
});

test("0936C 面板接入主线脱敏实测记录：逐渠道状态/回切证据/堵点可见，失联不显示健康",()=>{
  panel.resetH49Panel();
  const empty=panel.renderH49Panel();
  assert.match(empty,/五店机逐渠道状态/);
  assert.match(empty,/未接入主线脱敏实测记录/);
  assert.match(empty,/不显示健康/);

  const now=Date.now();
  const ingested=panel.ingestH49StoreMachineReport({schema:"h49-store-machine-v1",generatedAt:now,records:[
    {taskId:"T-PANEL-S1-DY",storeId:"S1",platform:"抖音来客",capability:"collection",executorSeat:"02",result:"readback",modelCalls:0,evidenceRef:"ev-panel-s1",receiptId:"r-panel-s1",at:now-1000,lastEffectiveBusinessDay:"2026-12-19",platformConfirmed:true,nextCycleTaskId:"T-PANEL-NEXT",nextCycleUniqueExecution:true},
    {taskId:"T-PANEL-S1-MT",storeId:"S1",platform:"美团经营宝",capability:"collection",executorSeat:"windows",result:"executed",modelCalls:0,evidenceRef:"ev-panel-s1-mt",receiptId:"r-panel-s1-mt",at:now-2000,lastEffectiveBusinessDay:"2026-12-18",platformConfirmed:false,handoverStage:"handover",handoverDirection:"to-primary"},
    {taskId:"T-PANEL-S5-DY",storeId:"S5",platform:"抖音来客",capability:"collection",executorSeat:"02",result:"readback",modelCalls:0,evidenceRef:"ev-panel-s5",receiptId:"r-panel-s5",at:now-7200000,lastEffectiveBusinessDay:"2026-12-17",platformConfirmed:true},
    {taskId:"T-PANEL-S6-DY",storeId:"S6",platform:"抖音来客",capability:"evaluation",draftOnly:true,result:"accepted",evidenceRef:"ev-panel-s6",receiptId:"r-panel-s6",at:now-3000,lastEffectiveBusinessDay:"2026-12-19",platformConfirmed:false},
  ]});
  assert.equal(ingested.status,"accepted");
  const state=panel.h49PanelState();
  assert.equal(state.storeMachine.rows.length,4);
  const html=panel.renderH49Panel();
  for(const label of ["02主端","备用端","等待交接","待查","仅拟稿","最后有效业务日","平台确认","下一周期","失联/陈旧","唯一执行","堵点"]){
    assert.match(html,new RegExp(label),label);
  }
  assert.match(html,/S1/);
  assert.match(html,/抖音来客/);
  assert.match(html,/2026-12-19/);
  assert.match(html,/2026-12-17/);
  assert.match(html,/平台未确认|未确认/);
  assert.match(html,/证据陈旧|失联/);
});

test("蜂巢实验室嵌入H49面板且保持默认关闭隔离边界",()=>{
  panel.resetH49Panel(); hive.resetHiveLab();
  setupHive();
  const html=hive.renderHivePanel({settings:{hiveLabEnabled:true}});
  assert.match(html,/H49 十一席调度/);
  assert.match(html,/隔离测试 · 虚构数据 · 不写生产/);
  assert.match(html,/未接真实身份\/额度\/外发/);
  assert.doesNotThrow(()=>hive.bindHivePanel({rerender(){}}));
});
