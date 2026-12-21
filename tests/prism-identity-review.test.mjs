import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// 1512C 虚构样例：运营中心身份核验入口的宿主契约与界面操作回归。
// 契约来自 git show d603a05 的 business_report.rs/lib.rs：
//   prism_daily_report + action "advisor_identity_review"（无参只查）
//   prism_daily_report + action "advisor_identity_review:<store>/<platform>,..."（带参发出）
// 全部本地虚构 invoke，不调用真实宿主/设备/账号/网络。
const bundle=await build({stdin:{contents:'export {bindIdentityReview} from "./src/prism-identity-review";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

class El{
  constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.attributes={};this._text="";
    this.hidden=false;this.disabled=false;this.checked=false;this.value="";this.isConnected=true;}
  set textContent(v){this._text=String(v);this.children=[];}
  get textContent(){return this._text;}
  append(...kids){for(const k of kids){if(typeof k==="string"){const t=new El("#text");t._text=k;this.children.push(t);}else{k.isConnected=true;k.parentNode=this;this.children.push(k);}}}
  prepend(k){k.isConnected=true;k.parentNode=this;this.children.unshift(k);}
  replaceChildren(...kids){this.children=[];this.append(...kids);}
  setAttribute(k,v){this.attributes[k]=String(v);}
}
const textOf=(n)=>[n._text,...n.children.map(textOf)].join("");
const all=(n,out=[])=>{out.push(n);for(const c of n.children)all(c,out);return out;};
const find=(n,pred)=>all(n).find(pred);
const findAll=(n,pred)=>all(n).filter(pred);

const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};

const state=()=>({platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},providers:[],accounts:[],accountErrors:[],notes:[],cueDirectChats:[],groupChats:[],workOrders:[]});
const tick=()=>new Promise(r=>setTimeout(r,0));
const flush=async()=>{for(let i=0;i<5;i++)await tick();};

const NOW=Date.now();
const queryReply=(over={})=>({enabled:true,summary:"身份核验与云电脑策略状态已回读",
  policy:{status:"ready",updatedAt:NOW-3600000,frozenRoutes:[{store:"江南公社",platform:"抖音来客"}]},
  identity:{status:"done",requestedAt:NOW-1800000,
    routes:[{store:"苏杭汇",platform:"抖音来客"},{store:"江南公社",platform:"抖音来客"}],
    rows:[
      {store:"苏杭汇",platform:"抖音来客",environment:"env-suhui",merchant:"苏杭汇(昆山首创奥特莱斯店)",access:"会话有效",checkedAt:"2026-12-20T10:00+08:00",note:""},
      {store:"江南公社",platform:"抖音来客",environment:"",merchant:"",access:"需本人扫码",checkedAt:"2026-12-20T10:00+08:00",note:"官方页要求扫码"},
    ]},
  identityReviewedToday:true,...over});

function mount({invoke,state:s=state()}){
  const node=new El("div");
  globalThis.document={querySelector:sel=>sel==="[data-identity-review]"?node:null,createElement:t=>new El(t)};
  const calls=[],notices=[];
  const ctx={invoke:invoke??(async(cmd,args)=>{calls.push({cmd,args});return queryReply();}),getState:()=>s,notice:m=>notices.push(m)};
  p.bindIdentityReview(ctx);
  return {node,calls,notices,ctx,setState:ns=>{ctx.getState=()=>ns;}};
}

test("绑定只发无参查询；契约回读展示策略/回执/缺口且不外发",async()=>{
  const {node,calls}=mount({});
  await flush();
  assert.equal(calls.length,1);
  assert.equal(calls[0].cmd,"prism_daily_report");
  assert.deepEqual(calls[0].args,{action:"advisor_identity_review"},"打开页面只查询，绝不带参外发");
  const text=textOf(node);
  assert.match(text,/云电脑策略 策略已生效/);
  assert.match(text,/冻结路由：江南公社·抖音来客/);
  assert.match(text,/身份核验 回执已回读/);
  assert.match(text,/苏杭汇 · 抖音来客 · 会话有效/);
  assert.match(text,/江南公社 · 抖音来客 · 需本人扫码/);
  assert.match(text,/缺口（按门店·平台）/);
  assert.match(text,/江南公社 · 抖音来客 — 冻结路由（环境\/商户\/平台未通过核验）/);
  assert.match(text,/回执不等于已解冻/);
});

test("策略缺失给恢复入口；旧后端显示未升级且无发送入口",async()=>{
  const missing=mount({invoke:async(cmd,args)=>({enabled:true,summary:"x",
    policy:{status:"missing",updatedAt:null,frozenRoutes:[{store:"江南公社",platform:"抖音来客"},{store:"江南公社",platform:"美团经营宝"}]},
    identity:{status:"none",routes:[],rows:[]},identityReviewedToday:false})});
  await flush();
  assert.match(textOf(missing.node),/云电脑策略 策略缺失/);
  assert.match(textOf(missing.node),/恢复入口：在下方「02 云电脑环境绑定」/);
  assert.match(textOf(missing.node),/冻结路由：江南公社·抖音来客、江南公社·美团经营宝/);
  // 旧后端：invoke 直接拒绝 → 未升级
  const old=mount({invoke:async()=>{throw Error("仅本机时钟可以触发取数");}});
  await flush();
  assert.match(textOf(old.node),/身份核验未升级/);
  const sendBtn=find(old.node,e=>e.tagName==="BUTTON"&&e.textContent==="发起身份核验");
  assert.ok(sendBtn.hidden,"未升级隐藏发起按钮");
});

test("勾选路由→新鲜查询→确认→带参发出；无勾选/已核验/在途均不外发",async()=>{
  const calls=[];
  let queryCount=0;
  const invoke=async(cmd,args)=>{
    calls.push(args.action);
    if(args.action==="advisor_identity_review"){
      queryCount++;
      return queryCount===1
        ?{enabled:true,summary:"待核对",policy:{status:"ready",updatedAt:NOW,frozenRoutes:[]},identity:{status:"none",routes:[],rows:[]},identityReviewedToday:false}
        :queryReply({identityReviewedToday:false,identity:{status:"pending",requestedAt:NOW,routes:[{store:"苏杭汇",platform:"抖音来客"}],rows:[]}});
    }
    return {enabled:true,summary:"身份核验请求已发出，等待 02 回执"};
  };
  const {node,notices}=mount({invoke});
  await flush();
  assert.deepEqual(calls,["advisor_identity_review"]);
  // 未勾选直接发起 → 只提示，不发查询不外发
  const sendBtn=()=>find(node,e=>e.tagName==="BUTTON"&&e.textContent==="发起身份核验");
  sendBtn().onclick();await flush();
  assert.match(notices.at(-1),/请先勾选/);
  assert.equal(calls.length,1,"未勾选不触发任何后端调用");
  // 勾选两路 → 发起 → 新鲜查询显示在途？此处第二次查询返回 pending → 拦截
  for(const box of findAll(node,e=>e.tagName==="INPUT"&&e.type==="checkbox")){
    if(box.value==="苏杭汇/抖音来客"||box.value==="海屿季/美团经营宝"){box.checked=true;box.onchange();}
  }
  sendBtn().onclick();await flush();
  assert.match(notices.at(-1),/在途/);
  assert.ok(!calls.some(a=>a.includes(":")),"在途状态绝不带参外发");
});

test("确认后带参发出且格式精确；发出后自动重查",async()=>{
  const calls=[];
  let queryCount=0;
  const invoke=async(cmd,args)=>{
    calls.push(args.action);
    if(args.action==="advisor_identity_review"){
      queryCount++;
      if(queryCount===1)return{enabled:true,summary:"待核对",policy:{status:"ready",updatedAt:NOW,frozenRoutes:[{store:"江南公社",platform:"抖音来客"}]},identity:{status:"none",routes:[],rows:[]},identityReviewedToday:false};
      if(queryCount===2)return queryReply({identityReviewedToday:false,identity:{status:"none",routes:[],rows:[]}});
      return queryReply({identityReviewedToday:true,identity:{status:"pending",requestedAt:NOW,routes:[{store:"苏杭汇",platform:"抖音来客"}],rows:[]}});
    }
    return {enabled:true,summary:"身份核验请求已发出，等待 02 回执；回执不等于已解冻"};
  };
  const {node,notices}=mount({invoke});
  await flush();
  const sendBtn=()=>find(node,e=>e.tagName==="BUTTON"&&e.textContent==="发起身份核验");
  for(const box of findAll(node,e=>e.tagName==="INPUT"&&e.type==="checkbox")){
    if(box.value==="苏杭汇/抖音来客")box.checked=true,box.onchange();
  }
  sendBtn().onclick();await flush();
  // 确认面板出现，列出所选路由
  const confirmText=textOf(node);
  assert.match(confirmText,/确认发出身份核验/);
  assert.match(confirmText,/苏杭汇 · 抖音来客/);
  const accept=find(node,e=>e.tagName==="BUTTON"&&e.textContent==="确认发出");
  assert.ok(accept);
  accept.onclick();await flush();
  const sendCall=calls.find(a=>a.startsWith("advisor_identity_review:"));
  assert.equal(sendCall,"advisor_identity_review:苏杭汇/抖音来客","带参格式精确匹配后端契约");
  assert.match(notices.at(-1),/等待 02 回执/);
  // 发出后自动重查 → pending + 今日已核验
  assert.equal(calls.filter(a=>a==="advisor_identity_review").length,3,"发出后刷新查询");
  assert.match(textOf(node),/核验在途\/等待回执/);
  assert.match(textOf(node),/苏杭汇\/抖音来客 — 核验在途\/待回执|核验在途\/待回执/);
});

test("在途发送防重与跨身份重放丢弃",async()=>{
  const calls=[];
  let release;const gate=new Promise(r=>release=r);
  const invoke=async(cmd,args)=>{
    calls.push(args.action);
    if(args.action.startsWith("advisor_identity_review:"))await gate;
    return queryReply({identityReviewedToday:false,identity:{status:"none",routes:[],rows:[]}});
  };
  const s=state();
  const {node,notices,setState}=mount({invoke,state:s});
  await flush();
  const box=find(node,e=>e.tagName==="INPUT"&&e.value==="苏杭汇/抖音来客");
  box.checked=true;box.onchange();
  const sendBtn=()=>find(node,e=>e.tagName==="BUTTON"&&e.textContent==="发起身份核验");
  sendBtn().onclick();await flush();
  const accept=find(node,e=>e.tagName==="BUTTON"&&e.textContent==="确认发出");
  accept.onclick();accept.onclick();await tick(); // 双击确认
  assert.equal(calls.filter(a=>a.startsWith("advisor_identity_review:")).length,1,"在途只发一次");
  // 跨身份：发送在途时切换身份 → 返回后结果丢弃，不通知不重查
  const before=calls.length;
  setState({...s,localDeviceId:crypto.randomUUID()});
  release();await flush();
  assert.equal(calls.length,before,"跨身份后不再发起新调用");
  assert.equal(notices.length,0,"跨身份结果不通知");
});
