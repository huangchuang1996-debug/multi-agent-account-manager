import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {readFileSync} from "node:fs";

// H48-C 桌面消费端红测：蜂巢实验室内新增 V3 H47 入口消费面板。
// 所有数据均为虚构样例；测试只验证状态展示和注入替身调用，不做真实外发。
async function load(entry){
  const result=await build({stdin:{contents:`export * from "${entry}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
  return import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
}
const panel=await load("./src/prism-h48-panel");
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
      if(sel!=="[data-h48-action]")return [];
      return [...new Set([..."ingest duplicate claim deliver readback review retrospect reproposal failover deny unclear".split(" ")])].map(a=>{
        if(!buttons.has(a))buttons.set(a,{dataset:{h48Action:a},_fn:null,addEventListener(ev,fn){if(ev==="click")this._fn=fn;},async click(){if(this._fn)await this._fn();}});
        return buttons.get(a);
      });
    },
  };
  return {root,async click(action){
    root.querySelectorAll("[data-h48-action]");
    const btn=buttons.get(action);
    if(!btn)throw new Error("按钮不存在: "+action);
    await btn.click();
    await new Promise(r=>setTimeout(r,8));
  }};
}
function setupPanel(){
  const dom=fakeDom();
  globalThis.document={querySelector:sel=>sel==="[data-h48-loop-panel]"?dom.root:null,createElement:()=>({})};
  return dom;
}
function setupHive(){
  const root={
    querySelector(){return null;},
    querySelectorAll(){return [];},
  };
  globalThis.document={querySelector:sel=>sel==="[data-hive-lab]"?root:null,createElement:()=>({})};
  return root;
}

test("H48消费面板初始如实标注虚构、H47入口、B审批适配和执行传输分界",()=>{
  map.clear(); panel.resetH48LoopPanel();
  const html=panel.renderH48LoopPanel();
  for(const label of ["H48 八席闭环消费端","H47路由信封","B审批契约适配","执行传输","虚构样例","禁止投产","未注入真实外发"])assert.match(html,new RegExp(label));
  assert.doesNotMatch(html,/真实飞书已执行|席位已领取/);
});

test("点击H47样例入口后真实调用注入传输；重复点击只去重不二次派单，全链按钮逐步更新状态",async()=>{
  map.clear(); panel.resetH48LoopPanel();
  const dom=setupPanel();
  const notices=[];let renders=0;
  panel.bindH48LoopPanel({notice:m=>notices.push(m),rerender(){renders++;}});
  await dom.click("ingest");
  assert.ok(panel.h48PanelState().transportCalls.length===1,"拍板入口必须调用注入执行传输");
  assert.ok(notices.some(n=>/accepted|已派单/.test(n)),notices.join("|"));
  await dom.click("duplicate");
  assert.equal(panel.h48PanelState().transportCalls.length,1,"重复H47入口不得二次外发");
  assert.ok(notices.some(n=>/deduped|去重/.test(n)),notices.join("|"));
  await dom.click("claim");
  await dom.click("deliver");
  await dom.click("readback");
  await dom.click("review");
  await dom.click("retrospect");
  await dom.click("reproposal");
  const html=panel.renderH48LoopPanel();
  for(const label of ["D-H48-DEMO","ST-02","已派单","已领取","原件回读","03复核","复盘","D-H48-DEMO-2"])assert.match(html,new RegExp(label),label+" 应可见");
  assert.ok(renders>=8,"每次按钮应触发重渲染");
});

test("审批替身拒绝发布时不外发，普通中文入口列待澄清，06独立接班与旧任期防护可见",async()=>{
  map.clear(); panel.resetH48LoopPanel();
  const dom=setupPanel();
  const notices=[];
  panel.bindH48LoopPanel({notice:m=>notices.push(m),rerender(){}});
  await dom.click("deny");
  assert.equal(panel.h48PanelState().transportCalls.length,0,"审批拒绝不得调用执行传输");
  assert.ok(panel.renderH48LoopPanel().includes("审批拒绝"),"拒绝状态应展示");
  await dom.click("unclear");
  assert.match(panel.renderH48LoopPanel(),/待澄清入口/);
  assert.equal(panel.h48PanelState().transportCalls.length,0,"待澄清消息不得外发");
  await dom.click("ingest");
  await dom.click("failover");
  const html=panel.renderH48LoopPanel();
  assert.match(html,/m06-independent/);
  assert.match(html,/任期 2/);
  assert.ok(notices.some(n=>/06|接班|accepted/.test(n)),notices.join("|"));
  assert.doesNotMatch(html,/主对话/,"界面不得宣称或记录触碰06主对话");
});

test("蜂巢实验室默认关闭保护内嵌入H48消费面板，但独立入口仍保持隔离",()=>{
  map.clear(); hive.resetHiveLab(); panel.resetH48LoopPanel();
  setupHive();
  const html=hive.renderHivePanel({settings:{hiveLabEnabled:true}});
  assert.match(html,/H48 八席闭环消费端/);
  assert.match(html,/隔离测试 · 虚构数据 · 不写生产/);
  assert.match(html,/H47路由信封/);
  const noBindCrash=()=>hive.bindHivePanel({rerender(){}});
  assert.doesNotThrow(noBindCrash);
});

test("H48闭环看板有隔离作用域样式：宽表可横滚、完成与待办阶段可读",()=>{
  const css=readFileSync("src/prism-ui.css","utf8");
  assert.match(css,/\.h48-loop-board/);
  assert.match(css,/\.h48-table/);
  assert.match(css,/overflow-x\s*:\s*auto/);
  assert.match(css,/\.h48-stage\.done/);
  assert.match(css,/\.h48-stage\.open/);
});

test("面板刷新后从本地快照恢复，悬挂派单转结果待核且不自动重派",async()=>{
  map.clear(); panel.resetH48LoopPanel();
  const dom=setupPanel();
  panel.bindH48LoopPanel({notice(){},rerender(){}});
  await dom.click("ingest");
  assert.equal(panel.h48PanelState().transportCalls.length,1);
  assert.ok(map.get("prism.h48LoopSnapshot"),"动作后应写入脱敏本地快照");
  panel.resetH48LoopPanel({preserveStorage:true});
  const restored=panel.h48PanelState();
  assert.equal(restored.transportCalls.length,0,"恢复只读快照，不自动重新调用传输");
  assert.equal(restored.snapshot.decisions[0].subtasks[0].status,"unknown");
  const html=panel.renderH48LoopPanel();
  assert.match(html,/结果待核/);
  assert.match(html,/不自动重派/);
});
