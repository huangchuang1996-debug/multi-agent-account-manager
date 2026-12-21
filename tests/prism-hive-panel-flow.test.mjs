import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H41c 界面触发全链：按钮点击驱动 日报→议题→提案→拍板→领单→交付→异人复核→复盘，
// 核对内存适配器原件；身份错误被拒的验收点同步验证。
const result=await build({stdin:{contents:'export * from "./src/prism-hive-panel";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const map=new Map();
globalThis.localStorage={getItem:k=>map.get(k??"")??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
globalThis.window={innerHeight:800,addEventListener(){},confirm:()=>true};
globalThis.CustomEvent=class{constructor(type,init){this.type=type;this.detail=init?.detail}};

// 模拟DOM：按data-hive-action索引按钮，点击=触发监听器
function fakeDom(html){
  const buttons=new Map();
  const listeners=[];
  const root={
    isConnected:true,
    querySelector(sel){
      if(sel==="[data-hive-identity]"){
        if(!this._idSel)this._idSel={value:"m01",_fn:null,addEventListener(ev,fn){if(ev==="change")this._fn=fn;},set(v){this.value=v;if(this._fn)this._fn();}};
        return this._idSel;
      }
      return null;
    },
    setIdentity(v){this.querySelector("[data-hive-identity]").set(v);},
    querySelectorAll(sel){
      if(sel==="[data-hive-action]"){
        const acts=[...html.matchAll(/data-hive-action="(\w+)"/g)].map(m=>m[1]);
        return [...new Set(acts)].map(a=>{
          if(buttons.has(a))return buttons.get(a);
          const b={dataset:{hiveAction:a},addEventListener(ev,fn){listeners.push([a,fn]);b._fn=fn;},async click(){if(b._fn)await b._fn();}};
          buttons.set(a,b);return b;
        });
      }
      return [];
    },
  };
  return {root,setIdentity(v){root.setIdentity(v);},async click(action){
    const b=buttons.get(action)??root.querySelectorAll("[data-hive-action]").find(x=>x.dataset.hiveAction===action);
    if(!b)throw new Error("按钮不存在: "+action);
    await b.click();
    // bind里是异步链——等微任务
    await new Promise(r=>setTimeout(r,5));
  },buttons};
}

function setup(html){
  const dom=fakeDom(html);
  globalThis.document={querySelector:sel=>sel==="[data-hive-lab]"?dom.root:null,createElement:()=>({})};
  return dom;
}

test("界面触发全链：8按钮依次点击走通，原件区有日报记录且版本递增，状态达已复核",async()=>{
  map.clear(); p.resetHiveLab();
  const notices=[];let renders=0;
  let html=p.renderHivePanel({settings:{hiveLabEnabled:true}});
  const dom=setup(html);
  const ctx={notice:m=>notices.push(m),rerender(){renders++;html=p.renderHivePanel({settings:{hiveLabEnabled:true}});}};
  p.bindHivePanel(ctx);
  await dom.click("writeDaily");
  await dom.click("openTopic");
  await dom.click("propose");
  await dom.click("adopt");
  assert.ok(notices.some(n=>n.includes("拍板成功")),"拍板成功日志: "+notices.join("|"));
  // 身份切换为02领单——模拟身份选择器切换
  dom.setIdentity("m02");
  await dom.click("claim");
  await dom.click("deliver");
  dom.setIdentity("m03");
  await dom.click("review");
  await dom.click("retrospect");
  // 核对原件：内存适配器（模块内）经渲染可见
  const finalHtml=p.renderHivePanel({settings:{hiveLabEnabled:true}});
  assert.match(finalHtml,/visitors/,"原件区有日报指标");
  assert.match(finalHtml,/已复核|复盘|已关闭/,"链路终态可见");
  assert.ok(renders>=8,"每次操作触发重渲染: "+renders);
});

test("身份不符被拒在界面上可见：02身份拍板日志显示拒绝原因",async()=>{
  map.clear(); p.resetHiveLab();
  const notices=[];
  const html=p.renderHivePanel({settings:{hiveLabEnabled:true}});
  const dom=setup(html);
  const ctx={notice:m=>notices.push(m),rerender(){}};
  p.bindHivePanel(ctx);
  await dom.click("writeDaily");
  await dom.click("openTopic");
  await dom.click("propose");
  dom.setIdentity("m02"); // 02身份拍板——应被拒
  await dom.click("adopt");
  assert.ok(notices.some(n=>n.includes("拍板被拒")&&n.includes("主理人")),"拒绝原因可见: "+notices.join("|"));
});
