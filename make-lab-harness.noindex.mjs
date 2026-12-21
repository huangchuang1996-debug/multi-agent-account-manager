// 蜂巢实验室 harness 生成器：vite build 后执行,产出 dist/lab.html+lab-mock.js。
// 用法: node make-lab-harness.noindex.mjs  (须先 npm run build)
// 然后: cd dist && python3 -m http.server 4477 → 浏览器开 http://localhost:4477/lab.html
// mock边界:仅window.__TAURI_INTERNALS__.invoke——蜂巢/智库逻辑全部构建产物内真实执行。
// 调用全记录于window.__PRISM_LAB_CALLS__供取证。隔离测试,无外发。
import {readFileSync,writeFileSync} from "node:fs";
const MOCK=`/* 蜂巢实验室 harness——invoke 边界 mock(隔离测试,无外发) */
(function(){
  "use strict";
  localStorage.setItem("prism.hiveLab","1");
  const calls=[];
  let cbSeq=0;
  const callbacks=new Map();
  const snap={
    platform:"macos",providers:[],accounts:[],selectedProviderId:"muse",
    activeAccount:null,switchingAccount:null,warmAccounts:[],lastCommitted:null,
    pendingCleanup:[],conflicts:[],notice:null,modalActive:false,
    settings:{teamModeEnabled:false,uiLanguage:"zh"},
    globalShortcutActive:false,globalShortcutError:null,
    groupChats:[],activeGroupId:null,externalAgents:[],cueDirectChats:[],
    teamUsers:[],teamSession:null,teamAudit:[],teamPositions:[],
    prismMembers:[],workOrders:[],decisions:[],notes:[],
    toolRegistry:[],gatewayUpstreams:[],homeTodos:[],calendarEvents:[],
    promptTemplates:[],customProviders:[]
  };
  function mockInvoke(cmd,args){
    calls.push({cmd,args,at:Date.now()});
    if(cmd==="get_manager_state")return Promise.resolve(JSON.parse(JSON.stringify(snap)));
    if(cmd==="plugin:event|listen")return Promise.resolve(1000+calls.length);
    if(cmd==="plugin:event|unlisten")return Promise.resolve(null);
    if(cmd==="set_modal_active")return Promise.resolve(JSON.parse(JSON.stringify(snap)));
    return Promise.resolve(null);
  }
  window.__PRISM_LAB_CALLS__=calls;
  window.__TAURI_INTERNALS__={
    invoke:mockInvoke,
    transformCallback(cb,once){
      const id=++cbSeq;
      callbacks.set(id,(data)=>{cb(data);if(once)callbacks.delete(id);});
      return id;
    },
    unregisterCallback(id){callbacks.delete(id);},
    convertFileSrc(p){return p;},
    plugins:{},
    metadata:{currentWindow:{label:"main"},currentWebview:{label:"main"}}
  };
})();
`;
writeFileSync("dist/lab-mock.js",MOCK);
const html=readFileSync("dist/index.html","utf8");
writeFileSync("dist/lab.html",html.replace("<head>",'<head>\n    <script src="/lab-mock.js"></script>',1));
console.log("harness生成:dist/lab.html+lab-mock.js——servce dist 后开 /lab.html");
