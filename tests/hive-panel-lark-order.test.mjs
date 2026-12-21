// H44-2红测:lark模式先render后bind注入——首次直开不得抛错,须诚实降级提示
import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-hive-panel";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const map=new Map();
globalThis.localStorage={getItem:k=>map.get(k??"")??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
globalThis.window={innerHeight:800,addEventListener(){},confirm:()=>true};

test("lark模式未注入invoke时render不抛——诚实降级而非崩溃",async()=>{
  map.clear(); p.resetHiveLab();
  map.set("prism.hiveStore","lark");
  let threw=null,html="";
  try{
    html=p.renderHivePanel({settings:{hiveLabEnabled:true}});
  }catch(e){threw=e;}
  assert.equal(threw,null,"render不得抛——先render后bind是合法时序(独立冷启场景)");
  assert.match(html,/未就绪|未接线|须先|通道|不可用/,"降级须诚实标注lark通道状态: "+html.slice(0,300));
});

test("bind注入invoke后lark模式恢复可用(时序修复闭环)",async()=>{
  map.clear(); p.resetHiveLab();
  map.set("prism.hiveStore","lark");
  const root={
    isConnected:true,
    querySelector(sel){return sel==="[data-hive-identity]"?{value:"m01",addEventListener(){}}:null;},
    querySelectorAll(){return [];},
  };
  globalThis.document={querySelector:sel=>sel==="[data-hive-lab]"?root:null,createElement:()=>({})};
  const fakeInvoke=(cmd)=>{
    if(cmd==="hive_lark_list")return Promise.resolve({fields:[],rows:[]});
    return Promise.resolve({record_id:"r1"});
  };
  let threw=null;
  try{p.bindHivePanel({invoke:fakeInvoke,notice(){},rerender(){}});}catch(e){threw=e;}
  assert.equal(threw,null,"bind注入不得抛");
  const html=p.renderHivePanel({settings:{hiveLabEnabled:true}});
  assert.doesNotMatch(html,/未接线|lark通道未就绪/,"注入后不应再示未就绪");
});

test("全时序:render先出pending→bind注入→须切换真实链路(变异捕获面)",async()=>{
  map.clear(); p.resetHiveLab();
  map.set("prism.hiveStore","lark");
  // ①先render——pending降级session建立
  const before=p.renderHivePanel({settings:{hiveLabEnabled:true}});
  assert.match(before,/lark通道未就绪/,"未注入前须示pending");
  // ②bind注入invoke
  const root={
    isConnected:true,
    querySelector(sel){return sel==="[data-hive-identity]"?{value:"m01",addEventListener(){}}:null;},
    querySelectorAll(){return [];},
  };
  globalThis.document={querySelector:sel=>sel==="[data-hive-lab]"?root:null,createElement:()=>({})};
  const fakeInvoke=(cmd)=>{
    if(cmd==="hive_lark_list")return Promise.resolve({fields:[],rows:[]});
    return Promise.resolve({record_id:"r1"});
  };
  p.bindHivePanel({invoke:fakeInvoke,notice(){},rerender(){}});
  // ③再render——若pending session未作废,仍示pending/内存预览(变异即此)
  const after=p.renderHivePanel({settings:{hiveLabEnabled:true}});
  assert.doesNotMatch(after,/lark通道未就绪/,"注入后pending session须作废重建——否则永远停在内存预览(假lark)");
  assert.match(after,/真实飞书·隔离测试base/,"注入后须真实链路标注");
});
