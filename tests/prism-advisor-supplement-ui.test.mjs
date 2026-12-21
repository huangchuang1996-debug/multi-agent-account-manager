import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// 1423A：真实按钮路径回归——逐路确认默认不勾、冻结/已核不可选、点击前重核、
// 双击与失败禁发、旧业务日串号拦截。DOM 为最小虚构实现，仅为测试补采链路。
const result=await build({stdin:{contents:'export {bindAdvisorSchedule,supplementCollectRoutes} from "./src/prism-advisor-schedule";export {ledgerKey} from "./src/prism-business-data";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

class El{
  constructor(tag){this.tagName=tag;this.children=[];this.isConnected=true;this._text="";this.disabled=false;this.hidden=false;this.checked=false;}
  appendChild(c){c.isConnected=this.isConnected;this.children.push(c);return c;}
  set textContent(v){this.children=[];this._text=String(v);}
  get textContent(){
    let t=this._text??"";
    for(const c of this.children)t+=c.textContent;
    return t;
  }
  setAttribute(n,v){this["attr_"+n]=v;}
  click(){if(!this.disabled)this.onclick?.();}
  check(v){this.checked=!!v;this.onchange?.();}
  walk(q,acc=[]){
    const match=q==="input[type=checkbox]"
      ? this.tagName==="input"&&this.type==="checkbox"
      : q.startsWith(".") ? this.className===q.slice(1) : this.tagName===q;
    if(match)acc.push(this);
    for(const c of this.children)c.walk(q,acc);
    return acc;
  }
  querySelector(q){return this.walk(q)[0]??null;}
  querySelectorAll(q){return this.walk(q);}
}
const root=new El("div");
let DOC_NODE=root;
globalThis.document={
  querySelector:q=>q==="[data-advisor-schedule]"?DOC_NODE:null,
  createElement:t=>new El(t),
};
const map=new Map();
globalThis.localStorage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};

const DAY="2026-12-19";
const NOW=Date.parse("2026-12-20T10:00:00+08:00");
const route=(store,platform,decision,reason)=>({store,platform,decision,reason});
const planRoutes=[
  route("苏杭汇","抖音来客","collect","日期待核"),
  route("苏杭汇","美团经营宝","skip","已核完整"),
  route("江南公社","抖音来客","skip","身份冻结"),
  route("江南公社","美团经营宝","skip","身份冻结"),
  route("海屿季","抖音来客","collect","日期待核"),
  route("芝小官","抖音来客","collect","报表不可达"),
];
const plan=()=>({businessDay:DAY,routes:planRoutes});
const state=()=>({platform:"macos",localDeviceId:"dev-A",settings:{teamModeEnabled:false},providers:[],accounts:[],accountErrors:[],notes:[],groupChats:[],workOrders:[]});
const lease=(store,platform,over={})=>({taskId:"t1",seat:"02",environmentAlias:"env1",persistentId:"p1",targetStore:store,platform,businessDay:DAY,acquiredAt:Date.now()-60000,expiresAt:Date.now()+600000,active:true,...over});

function seedLeases(state,leases){
  map.set(p.ledgerKey(state),JSON.stringify({revision:0,metrics:[],assets:[],plans:[],cloudLeases:leases}));
}
function makeCtx(s,calls,handlers){
  return {
    getState:()=>s,
    invoke:async(_cmd,{action})=>{
      calls.push(action);
      const h=handlers[action]??handlers["*"];
      if(!h)throw Error("未配置动作 "+action);
      return h();
    },
  };
}
const baseHandlers={
  advisor_status:()=>({enabled:true,summary:"09:30 已取回执",canSupplement:true}),
  advisor_supplement_plan:()=>({enabled:true,canSupplement:true,plan:plan()}),
  "*":()=>({enabled:true,summary:"已下发补采"}),
};
const tick=()=>new Promise(r=>setTimeout(r,0));
async function settle(n=6){for(let i=0;i<n;i++)await tick();}

function newPanel(s,calls,handlers){
  const node=new El("div");DOC_NODE=node;
  const ctx=makeCtx(s,calls,handlers);
  p.bindAdvisorSchedule(ctx);
  const ui={
    node,ctx,calls,
    hint:node.children[0],button:node.children[1],
    supplement:node.children[3],planBox:node.children[4],
    boxes:()=>node.walk("input[type=checkbox]"),
    labels:()=>node.walk("label"),
  };
  return ui;
}

test("1423A 计划渲染：冻结与已核完整不可选，待确认路由默认不勾、按钮禁发",async()=>{
  map.clear();const s=state();const calls=[];
  const ui=newPanel(s,calls,{...baseHandlers});
  await settle();
  assert.equal(ui.supplement.hidden,false);
  assert.equal(ui.planBox.hidden,false);
  const labels=ui.labels().map(l=>l.textContent);
  assert.ok(labels.some(t=>t.includes("江南公社·抖音来客 跳过（身份冻结）")));
  assert.ok(labels.some(t=>t.includes("苏杭汇·美团经营宝 跳过（已核完整）")));
  const boxes=ui.boxes();
  assert.equal(boxes.length,3,"仅 collect 路由出现勾选框，冻结/已核无框");
  assert.ok(boxes.every(b=>b.checked===false),"默认不勾");
  assert.equal(ui.supplement.disabled,true,"未勾选不得可发");
  // 勾选两路后可发
  boxes[0].check(true);boxes[2].check(true);
  assert.equal(ui.supplement.disabled,false);
  calls.length=0;
  ui.supplement.click();
  await settle();
  const sent=calls.find(a=>a.startsWith("advisor_supplement:"));
  assert.ok(sent,"应发出补采动作");
  const list=sent.split(":")[1].split(",").sort();
  assert.deepEqual(list,["苏杭汇/抖音来客","芝小官/抖音来客"].sort(),"只发已勾选路由");
  assert.ok(calls.includes("advisor_supplement_plan"),"点击前重新核计划");
  assert.ok(calls.includes("advisor_status"),"发出后回读状态");
});

test("1423A 未勾选点击：仅提示不发任何补采动作",async()=>{
  map.clear();const s=state();const calls=[];
  const ui=newPanel(s,calls,{...baseHandlers});
  await settle();
  calls.length=0;
  ui.supplement.disabled=false; // 模拟旧状态残留，handler 内部仍须拦截
  ui.supplement.click();
  await settle();
  assert.equal(calls.filter(a=>a.startsWith("advisor_supplement")).length,0);
  assert.match(ui.hint.textContent,/先勾选/);
});

test("1423A 刷新失败：清空旧计划并禁发，不保留可点击旧状态",async()=>{
  map.clear();const s=state();const calls=[];
  let first=true;
  const ui=newPanel(s,calls,{
    ...baseHandlers,
    advisor_disable:()=>({enabled:true,summary:"关闭未生效仍启用",canSupplement:true}),
    advisor_supplement_plan:()=>{if(first){first=false;return{enabled:true,canSupplement:true,plan:plan()};}throw Error("网络异常");},
  });
  await settle();
  assert.equal(ui.planBox.hidden,false);
  calls.length=0;
  // 二次刷新失败：再次触发入口动作（仍 enabled）→ refreshPlan 拉取计划抛错
  await ui.node.querySelector("button").onclick?.(); // 触发 change→refreshPlan
  await settle();
  assert.equal(ui.planBox.hidden,true);
  assert.equal(ui.supplement.disabled,true,"失败必须禁发");
  assert.match(ui.hint.textContent,/补采计划核对失败|未能核对/);
  ui.supplement.disabled=false;
  calls.length=0;
  ui.supplement.click();
  await settle();
  assert.equal(calls.filter(a=>a.startsWith("advisor_supplement:")).length,0,"旧计划不得被发出");
});

test("1423A 点击前重核：租约新增→该路让路零发；业务日串号→整次作废",async()=>{
  map.clear();const s=state();const calls=[];
  let reChecked=false;
  const ui=newPanel(s,calls,{
    ...baseHandlers,
    advisor_supplement_plan:()=>{
      if(reChecked)return{enabled:true,canSupplement:true,plan:{...plan(),businessDay:"2026-12-20"}};
      return{enabled:true,canSupplement:true,plan:plan()};
    },
  });
  await settle();
  const boxes=ui.boxes();
  boxes[0].check(true);boxes[1].check(true);boxes[2].check(true);
  calls.length=0;
  reChecked=true;
  ui.supplement.click();
  await settle();
  assert.equal(calls.filter(a=>a.startsWith("advisor_supplement:")).length,0,"业务日变化整次作废");
  assert.match(ui.hint.textContent,/计划已变化|重新勾选/);
});

test("1423A 双击拦截：首次发送在途时第二次点击零调用",async()=>{
  map.clear();const s=state();const calls=[];
  let releaseSend;
  const sendGate=new Promise(r=>{releaseSend=r;});
  const ui=newPanel(s,calls,{
    ...baseHandlers,
    "advisor_supplement:苏杭汇/抖音来客,海屿季/抖音来客,芝小官/抖音来客":()=>sendGate.then(()=>({enabled:true,summary:"已下发"})),
  });
  await settle();
  for(const b of ui.boxes())b.check(true);
  calls.length=0;
  ui.supplement.click();
  ui.supplement.click(); // 双击：sending 已置位且 disabled，应被拦截
  await settle();
  releaseSend();
  await settle();
  const sends=calls.filter(a=>a.startsWith("advisor_supplement:"));
  assert.equal(sends.length,1,"双击不得产生第二次补采");
  assert.deepEqual(sends[0].split(":")[1].split(","),["苏杭汇/抖音来客","海屿季/抖音来客","芝小官/抖音来客"]);
});

test("1423A 重核时他席在途新增：被占用路由剔除，剩余已勾正常发出",async()=>{
  map.clear();const s=state();const calls=[];
  let recheck=false;
  const ui=newPanel(s,calls,{
    ...baseHandlers,
    advisor_supplement_plan:()=>{recheck=true;return{enabled:true,canSupplement:true,plan:plan()};},
  });
  await settle();
  const boxes=ui.boxes();
  for(const b of boxes)b.check(true);
  calls.length=0;
  // 点击后重读租约：本机 ledger 新增同业务日同路由活跃租约 → 让路
  seedLeases(s,[lease("海屿季","抖音来客"),lease("芝小官","抖音来客")]);
  ui.supplement.click();
  await settle();
  const sent=calls.find(a=>a.startsWith("advisor_supplement:"));
  assert.ok(sent);
  assert.equal(sent,"advisor_supplement:苏杭汇/抖音来客","在途路由剔除，仅发仍空闲的勾选路由");
  assert.match(ui.hint.textContent,/让路/);
  recheck;
});
