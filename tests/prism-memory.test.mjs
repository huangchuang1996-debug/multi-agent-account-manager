import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const bundle=await build({stdin:{contents:'export * from "./src/prism-memory"; export * from "./src/prism-ui";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
globalThis.window={innerHeight:800,addEventListener(){}};
globalThis.localStorage={getItem:()=>null,setItem(){},removeItem(){}};
globalThis.CSS={escape:s=>s};
function fixture(){
  const d=(id,groupId,review)=>({id,groupId,history:[{result:"adopt",atMs:3,note:"试行"}],
    brief:{title:"收藏率回顾",proposal:"封面调整",evidence:"记录"},
    cycle:{phase:"reviewed",receipt:"交付完成",review,updatedMs:4}});
  return {platform:"macos",settings:{computerUse:{localBrainAgentId:"own"}},
    externalAgents:[{id:"own",kind:"openai_api",model:"configured"}],
    accounts:[],providers:[],homeTodos:[],accountErrors:[],calendarEvents:[],
    groupChats:["甲组","乙组","调度验收 · 仅测试","独立验收 · 收藏率复盘 · f90b8a","测试营销方案"].map((name,i)=>({id:String(i),name,messages:[],members:[],memberRoles:[],sharedSkills:[]})),
    decisions:[d("a","0","甲的复盘结论"),d("b","1","乙的复盘结论"),d("c","3","虚构样本")],
    roleMethods:[{id:"r",name:"核销口径",action:"核销成本",enabled:true},{id:"off",name:"禁用",action:"隐藏",enabled:false}],
    notes:[{id:"n",title:"笔记",content:"正文".repeat(400)+"投放花费",updatedAtMs:1}],
    workOrders:[{id:"o",groupId:"2",status:"done",title:"验收工单"}]};
}
test("archive excludes only marked records and keeps the input recoverable",()=>{
  const s=fixture(), before=structuredClone(s);
  assert.deepEqual(p.businessView(s).groupChats.map(g=>g.id),["0","1","4"]);
  assert.equal(p.businessView(s,true).workOrders.length,1);
  assert.deepEqual(s,before);
  assert.equal(p.recall(s,"虚构样本").length,0);
  assert.doesNotMatch(p.renderPrismPage(s,"prism-knowledge"),/验收工单|调度验收|独立验收|虚构样本/);
});
test("ranking, overlapping passages, mutation, deletion, scope and method switch",()=>{
  const s=fixture();
  assert.equal(p.recall(s,"投放成本","notes").length,1);
  assert.match(p.recall(s,"投放成本","notes")[0].excerpt,/投放花费/);
  s.notes[0].content="选题文档";
  assert.equal(p.recall(s,"投放花费","notes").length,0);
  assert.equal(p.recall(s,"选题","notes").length,1);
  s.notes=[];
  assert.equal(p.recall(s,"选题","notes").length,0);
  assert.equal(p.recall(s,"","methods").length,1);
  s.settings.teamModeEnabled=true;
  assert.deepEqual(p.recall(s),[]);
  s.teamSession={username:"u",role:"member",positions:[],projectIds:["0"]};
  assert.deepEqual(p.recall(s,"","review").map(r=>r.group),["0"]);
  assert.equal(p.directorAccount(s),null);
});
test("director retrieval respects approval, explicit project, privacy and revoked records",()=>{
  const s=fixture();
  const ctx=p.memoryContext(s,"甲组 收藏率复盘");
  assert.match(ctx,/甲的复盘结论/);
  assert.doesNotMatch(ctx,/乙的|虚构/);
  assert.equal(p.memoryContext(s,"甲组乙组 收藏率复盘"),undefined);
  assert.equal(p.memoryContext(s,"查笔记 投放花费"),undefined);
  s.settings.aiNoteAccessEnabled=true;
  assert.match(p.memoryContext(s,"查笔记 投放花费"),/投放花费/);
  s.notes[0].content="投放花费 密钥";
  assert.equal(p.memoryContext(s,"查笔记 投放花费"),undefined);
  s.decisions[0].history.push({result:"reopen",atMs:5});
  assert.equal(p.memoryContext(s,"甲组 收藏率复盘"),undefined);
});
test("admin director follows local model only and group selection is exclusive",()=>{
  const s=fixture();
  s.activeAccount={providerId:"api",uuid:"own"};
  s.activeGroupId="0";
  assert.deepEqual(p.directorAccount(s),s.activeAccount);
  assert.match(p.renderPrismSidebar(s,"chats",0,false),/pr-nav-item active" data-prism-open-member/);
  assert.doesNotMatch(p.renderPrismSidebar(s,"chats",0,true),/pr-nav-item active" data-prism-open-member/);
  s.externalAgents[0].hostDeviceId="other";
  assert.equal(p.directorAccount(s),null);
  assert.equal(p.memoryContext(s,"甲组 收藏率复盘"),undefined);
});

test("director click opens the configured API instead of the previous operator, missing model opens settings",()=>{
  const s=fixture();
  s.prismMembers=[{id:"lead",name:"林岚",positionId:"director",account:{providerId:"muse",uuid:"06"}}];
  const calls=[];
  const el={dataset:{prismOpenMember:"lead",route:"api:own"},addEventListener(event,fn){this[event]=fn;}};
  globalThis.document={querySelectorAll:selector=>selector==="[data-prism-open-member]"?[el]:[],querySelector:()=>null,documentElement:{style:{setProperty(){}}}};
  p.renderPrismPage(s,"prism-knowledge");
  p.bindPrismUiEvents({getState:()=>s,openDirect:k=>calls.push(k),openBrain:tab=>calls.push(tab),rerender(){}});
  el.click();
  s.externalAgents=[];
  el.click();
  assert.deepEqual(calls,[{providerId:"api",uuid:"own"},"model"]);
  assert.equal(s.prismMembers[0].account.uuid,"06");
});
