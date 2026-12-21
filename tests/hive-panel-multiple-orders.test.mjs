import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// 多工单按钮死区(真实浏览器实测暴露):第一单完成后,第二单领/交/复核按钮disabled死区,复盘永不可达。
// 本测试fakeDom建模disabled(与真实浏览器一致:disabled按钮click不触发)。
const result=await build({stdin:{contents:'export * from "./src/prism-hive-panel";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const map=new Map();
globalThis.localStorage={getItem:k=>map.get(k??"")??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
globalThis.window={innerHeight:800,addEventListener(){},confirm:()=>true};

function fakeDom(html){
  const buttons=new Map();
  const listeners=[];
  // 按html正则建模disabled:disabled按钮click不触发(真实浏览器行为)
  const disabledSet=new Set();
  for(const m of html.matchAll(/<button[^>]*data-hive-action="(\w+)"[^>]*>/g)){
    if(m[0].includes("disabled"))disabledSet.add(m[1]);
  }
  const root={
    isConnected:true,
    querySelector(sel){
      if(sel==="[data-hive-identity]"){
        if(!this._idSel)this._idSel={value:"m01",_fn:null,addEventListener(ev,fn){if(ev==="change")this._fn=fn;},set(v){this.value=v;if(this._fn)this._fn();}};
        return this._idSel;
      }
      return null;
    },
    querySelectorAll(sel){
      if(sel==="[data-hive-action]"){
        const acts=[...html.matchAll(/data-hive-action="(\w+)"/g)].map(m=>m[1]);
        return [...new Set(acts)].map(a=>{
          if(buttons.has(a))return buttons.get(a);
          const b={dataset:{hiveAction:a},addEventListener(ev,fn){listeners.push([a,fn]);b._fn=fn;},
            async click(){if(disabledSet.has(a))return "blocked-by-disabled";if(b._fn)await b._fn();return "ok";}};
          buttons.set(a,b);return b;
        });
      }
      return [];
    },
  };
  return {root,
    setIdentity(v){root.querySelector("[data-hive-identity]").set(v);},
    async click(action){
      const b=buttons.get(action);
      if(!b)throw new Error("按钮未绑定listener: "+action);
      const r=await b.click();
      await new Promise(rr=>setTimeout(rr,8));
      return r;
    },
    refreshDisabled(newHtml){
      disabledSet.clear();
      for(const m of newHtml.matchAll(/<button[^>]*data-hive-action="(\w+)"[^>]*>/g)){
        if(m[0].includes("disabled"))disabledSet.add(m[1]);
      }
    },
    isDisabled:a=>disabledSet.has(a),
  };
}

test("多工单全链:拍板2单后两单均可完成交付复核,复盘可达",async()=>{
  map.clear(); p.resetHiveLab();
  let html=p.renderHivePanel({settings:{hiveLabEnabled:true}});
  const dom=fakeDom(html);
  globalThis.document={querySelector:sel=>sel==="[data-hive-lab]"?dom.root:null,createElement:()=>({})};
  const ctx={notice(){},rerender(){html=p.renderHivePanel({settings:{hiveLabEnabled:true}});dom.refreshDisabled(html);}};
  p.bindHivePanel(ctx);
  // ①②③④
  await dom.click("writeDaily");
  await dom.click("openTopic");
  await dom.click("propose");
  await dom.click("adopt");
  // 第一单全链(身份:02领/交→03复核)
  dom.setIdentity("m02");
  assert.equal(await dom.click("claim"),"ok","第一单领单应可用");
  assert.equal(await dom.click("deliver"),"ok","第一单交付应可用");
  dom.setIdentity("m03");
  assert.equal(await dom.click("review"),"ok","第一单复核应可用");
  // 第二单:领单按钮不得死区
  dom.setIdentity("m02");
  const r=await dom.click("claim");
  assert.equal(r,"ok","第二单领单不得被disabled阻断(死区)");
  assert.equal(await dom.click("deliver"),"ok","第二单交付应可用");
  dom.setIdentity("m03");
  assert.equal(await dom.click("review"),"ok","第二单复核应可用");
  // 复盘:全单验完后可达
  dom.setIdentity("m01");
  const rr=await dom.click("retrospect");
  assert.equal(rr,"ok","全单验完后复盘不得被disabled阻断");
});

test("未验完时复盘按钮阻断(守卫界面侧)",async()=>{
  map.clear(); p.resetHiveLab();
  let html=p.renderHivePanel({settings:{hiveLabEnabled:true}});
  const dom=fakeDom(html);
  globalThis.document={querySelector:sel=>sel==="[data-hive-lab]"?dom.root:null,createElement:()=>({})};
  const ctx={notice(){},rerender(){html=p.renderHivePanel({settings:{hiveLabEnabled:true}});dom.refreshDisabled(html);}};
  p.bindHivePanel(ctx);
  await dom.click("writeDaily");
  await dom.click("openTopic");
  await dom.click("propose");
  await dom.click("adopt");
  // 仅第一单走完,第二单未动
  dom.setIdentity("m02");
  await dom.click("claim");
  await dom.click("deliver");
  dom.setIdentity("m03");
  await dom.click("review");
  dom.setIdentity("m01");
  const r=await dom.click("retrospect");
  assert.equal(r,"blocked-by-disabled","尚有工单未验完时复盘须disabled阻断");
});
