import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H41c 蜂巢实验室面板：界面→蜂巢/飞书隔离路径。render+bind 模式同 prism-business。
const result=await build({stdin:{contents:'export * from "./src/prism-hive-panel";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const map=new Map();
globalThis.localStorage={getItem:k=>map.get(k??"")??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
globalThis.window={innerHeight:800,addEventListener(){},confirm:()=>true};
globalThis.CustomEvent=class{constructor(type,init){this.type=type;this.detail=init?.detail}};
const state=()=>({platform:"macos",settings:{teamModeEnabled:false,hiveLabEnabled:true},providers:[],accounts:[],accountErrors:[],notes:[],groupChats:[],workOrders:[]});

test("面板渲染：隔离横幅醒目+模拟/真实分界标注+全链按钮区+状态区",()=>{
  map.clear();
  const html=p.renderHivePanel(state());
  assert.match(html,/隔离测试/,"隔离标识");
  assert.match(html,/虚构数据/,);
  assert.match(html,/不写生产|不写真实/,);
  assert.match(html,/模拟适配器|内存适配器/,"适配器分界标注");
  assert.match(html,/data-hive-action="writeDaily"/,"写日报按钮");
  assert.match(html,/data-hive-action="openTopic"/);
  assert.match(html,/data-hive-action="adopt"/);
  assert.match(html,/data-hive-action="claim"/);
  assert.match(html,/data-hive-action="deliver"/);
  assert.match(html,/data-hive-action="review"/);
  assert.match(html,/data-hive-action="retrospect"/);
  assert.match(html,/data-hive-identity/,"身份选择器");
  assert.match(html,/data-hive-ledger/,"飞书原件区");
});

test("初始状态：无议题时领单/交付/复核按钮禁用，状态区空态诚实",()=>{
  map.clear();
  const html=p.renderHivePanel(state());
  const claimBtn=html.match(/data-hive-action="claim"[^>]*disabled/)||html.match(/disabled[^>]*data-hive-action="claim"/);
  assert.ok(claimBtn,"无工单领单禁用");
  assert.match(html,/尚无议题|尚未开始/,"空态");
});

test("adapter分界可切：面板标注当前为内存模拟，不冒充真实飞书",()=>{
  map.clear();
  const html=p.renderHivePanel(state());
  assert.doesNotMatch(html,/已连接真实飞书/,"不得冒充真实连接");
  assert.match(html,/真实飞书未在本界面接入/, "真实分界明示（同行语义，避免跨行正则假阴性）");
});
