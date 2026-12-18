import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
const bundled = await build({stdin:{contents:'export * from "./src/prism-ui"; export * from "./src/prism-team"; export * from "./src/composer-size";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundled.outputFiles[0].contents).toString("base64"));
const state = () => ({
  platform:"macos",settings:{teamModeEnabled:false},providers:[{id:"muse",enabled:true}],
  accounts:[0,1,2,3,4,5].map(i=>({uuid:String(i),alias:"Test "+i,providerId:"muse",authState:"authenticated",quotaPercent:70})),
  groupChats:[],workOrders:[],accountErrors:[],externalAgents:[],notes:[],homeTodos:[],calendarEvents:[],
});
globalThis.window={innerHeight:800,addEventListener(){}};
globalThis.CSS={escape:s=>s};
globalThis.localStorage={getItem:()=>null,setItem(){},removeItem(){}};
function element(value="",dataset={}) {
  return {value,dataset,style:{},offsetHeight:36,scrollHeight:36,clientHeight:36,closest(){return this},
    addEventListener(k,fn){this[k]=fn}};
}
function harness(which="home",reject=false) {
  const s=state(),calls=[],notices=[];
  const group={id:"demo",name:"Sample",members:[],messages:[],memberRoles:[],sharedSkills:[],createdAtMs:1};
  if (which!=="home") s.groupChats=[group];
  const key=which==="assets"?"assets-demo":which;
  const send=element("",{prSendFiles:"demo"}),pick=element("",{prPick:key});
  const byId={["#pr-"+which+"-send"]:send,["#pr-"+which+"-input"]:element(), "#pr-share-group":element("demo")};
  const buttons={"[data-pr-pick]":[pick],"[data-pr-send-files]":which==="assets"?[send]:[]};
  const ctx={
    getState:()=>s,setState(st){Object.assign(s,st)},rerender(){},notice:m=>notices.push(m),
    pickFiles(store,k){store[k]=[{name:"sample<1>.zip",size:1,dataBase64:"YQ==",mimeType:"application/zip",isBinary:true}]},
    prepareUploads:async f=>f,
    async dispatchToGroup(id,content,attachments){calls.push(["dispatch",{id,content,attachments}]);return true},
    async invoke(cmd,args){
      calls.push([cmd,args]);
      if(cmd==="create_group_chat") s.groupChats.push({...group,...args});
      if(cmd==="send_group_message"&&reject) throw Error("offline");
      return s;
    }
  };
  globalThis.document={querySelectorAll:q=>buttons[q]??[],querySelector:q=>byId[q]??null,documentElement:{style:{setProperty(){}}}};
  p.prismPage.homeDraftOwner="";
  p.prismPage.creativeView="share";
  p.bindPrismUiEvents(ctx);
  if(which==="assets")byId["[data-pr-group-drop]"]=element("",{prGroupDrop:"demo"});
  return {s,calls,notices,send,pick,ctx,byId};
}
test("a file alone opens one group, reaches only its announcement, then clears",async()=>{
  const {s,pick,send,calls}=harness();
  const html=p.renderPrismPage(s,"prism-home");
  assert.match(html,/data-pr-pick="home"/);
  pick.click();
  assert.match(p.renderPrismPage(s,"prism-home"),/sample&lt;1&gt;\.zip/);
  send.click(); send.click();await new Promise(r=>setImmediate(r));
  assert.equal(calls.filter(([c])=>c==="create_group_chat").length,1);
  const sent=calls.filter(([c])=>c==="send_group_message");
  assert.equal(sent.length,1);
  assert.ok(calls.findIndex(([c])=>c==="create_work_order") > calls.indexOf(sent[0]));
  assert.equal(sent[0][1].attachments[0].dataBase64,"YQ==");
  assert.ok(!calls.filter(([c])=>c==="create_work_order").some(([,a])=>JSON.stringify(a).includes("YQ==")));
  assert.doesNotMatch(p.renderPrismPage(s,"prism-home"),/sample&lt;/);
});
test("failure keeps attachment for review and user switch clears draft",async()=>{
  const {s,pick,send,notices}=harness("home",true);
  pick.click();send.click();await new Promise(r=>setImmediate(r));
  assert.match(notices.join(" "),/保留草稿/);
  assert.match(p.renderPrismPage(s,"prism-home"),/sample&lt;/);
  s.settings.teamModeEnabled=true;s.teamSession={username:"other",role:"admin"};
  assert.doesNotMatch(p.renderPrismPage(s,"prism-home"),/sample&lt;/);
  s.teamSession.role="readonly";
  assert.doesNotMatch(p.renderPrismPage(s,"prism-home"),/data-pr-pick/);
});
test("creative share keeps group scope and supports just an attachment", async()=>{
  const {s,pick,send,calls}=harness("share");
  const html=p.renderPrismPage(s,"prism-creative");
  assert.match(html,/data-pr-pick="share"/);
  pick.click();await send.click();
  assert.equal(calls.at(-1)[1].attachments[0].dataBase64,"YQ==");
});
test("group files wait for explicit send and cancel on navigation",async()=>{
  for(const move of [false,true]) {
    const {pick,send,calls,byId}=harness("assets");
    pick.click();assert.equal(calls.length,0);
    const pending=send.click();
    if(move) delete byId["[data-pr-group-drop]"];
    await pending;
    assert.equal(calls.filter(([c])=>c==="send_group_message").length,move?0:1);
  }
});
test("one account with two roles does not recruit another login",()=>{
  const s=state(),m=p.effectivePrismMembers(s).slice(0,2);
  for(const slot of m) slot.account={providerId:"muse",uuid:"0"};
  const result=p.bindAccountsForMembers(s,m);
  assert.equal(result.bound.length,1);assert.match(result.bound[0].slot.title,/独立主审/);
  s.accounts[0].authState="logged_out";
  assert.equal(p.bindAccountsForMembers(s,m).bound.length,0);
});
test("long draft grows, caps, then shrinks without counting attachment tray",()=>{
  const el=element();
  for(const [height,want] of [[38,38],[215,215],[580,288],[36,36]]) {
    el.scrollHeight=height;p.autoResizeComposerTextarea(el);
    assert.equal(el.style.height,want+"px");
    assert.equal(el.style.overflowY,height>288?"auto":"hidden");
  }
  assert.match(readFileSync("src/prism-ui.css","utf8"),/\.composer-input-box \.group-chat-input,[^{}]+\{\s*flex: 0 0 auto/);
});
test("preview counts distinct logins and preserves a chosen director after picking a file", async()=>{
  const {s,ctx,pick,send,calls}=harness();
  s.prismMembers=p.effectivePrismMembers(s);
  const director=s.prismMembers.find(m=>m.positionId==="director");
  const copy=s.prismMembers.find(m=>m.positionId==="copy");
  director.account=copy.account={providerId:"muse",uuid:"0"};
  s.prismMembers.push({...director,id:"other",name:"另一位",account:{providerId:"muse",uuid:"5"}});
  p.renderPrismPage(s,"prism-home");
  pick.click();
  assert.match(p.renderPrismPage(s,"prism-home"),/将开团（2 个账号）/);
  p.prismPage.homeOwnerId="other";
  assert.match(p.renderPrismPage(s,"prism-home"),/将开团（3 个账号）/);
  send.click();await new Promise(r=>setImmediate(r));
  const group=calls.find(([cmd])=>cmd==="create_group_chat")[1];
  assert.equal(group.members.length,3);
  assert.equal(calls.find(([cmd])=>cmd==="update_group_workflow")[1].commander.uuid,"5");
});
test("operations and marketing show Simplified Chinese account and task states",()=>{
  const {s}=harness();
  s.workOrders=[{id:"draft",status:"in_progress",title:"核对资料",content:"准备材料",updatedAtMs:1}];
  p.prismPage.opsTab="schedule";
  const schedule=p.renderPrismPage(s,"prism-ops");
  assert.match(schedule,/进行中/);
  assert.doesNotMatch(schedule,/>in_progress</);
  p.prismPage.opsTab="accounts";
  const accounts=p.renderPrismPage(s,"prism-ops");
  assert.match(accounts,/已登录/);
  assert.doesNotMatch(accounts,/>[^<]*authenticated</);
  p.prismPage.opsTab="overview";
});

test("only an explicitly expanded chat editor takes the larger writing area",()=>{
  const el=element("草稿");
  el.id="group-chat-input";
  el.scrollHeight=83;
  const classes=new Set(["is-expanded"]);
  el.closest=selector=>selector===".pr-write-row"?{classList:{contains:x=>classes.has(x)}}:null;
  p.autoResizeComposerTextarea(el);
  assert.equal(el.style.height,"384px");
  classes.clear();
  p.autoResizeComposerTextarea(el);
  assert.equal(el.style.height,"83px");
  assert.equal(el.value,"草稿");
});
