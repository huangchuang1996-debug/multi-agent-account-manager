import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const b=await build({stdin:{contents:["plan","memory","ui","focus","portfolio"].map(m=>'export * from "./src/prism-'+m+'";').join("\n"),resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(b.outputFiles[0].contents).toString("base64"));
const store=new Map();
globalThis.localStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
globalThis.window={innerHeight:800,addEventListener(){}};
globalThis.CSS={escape:s=>s};
const day=d=>new Date(2026,11,d,12).getTime();
function fixture(){
  store.clear();
  return {platform:"macos",settings:{teamModeEnabled:false,aiNoteAccessEnabled:true},accounts:[],providers:[],accountErrors:[],
    notes:[],homeTodos:[],calendarEvents:[],externalAgents:[{kind:"openai_api",id:p.DESKTOP_BRAIN,model:"fixture"}],
    groupChats:["A","B","C"].map(id=>({id,name:"门店"+id,members:[],messages:[],memberRoles:[],sharedSkills:[],createdAtMs:1})),
    workOrders:[{id:"a",groupId:"A",title:"交付<初稿>",content:"制作初稿",updatedAtMs:day(6),status:"in_progress",schedule:{dueAtMs:day(19),startAtMs:day(16)}},
      {id:"b",groupId:"B",title:"核对",content:"复核",updatedAtMs:day(1),status:"pending"}]};
}
test("闲聊不推成任务，有明确交付内容的限制条件保留",()=>{
  for(const t of ["这个方案为什么要重新制作？","先别发布，等我确认。","请不要派单"])assert.equal(p.chatHasAssignment(t),false);
  for(const t of ["请查一下昨天的收藏率","制作视频，不要发布"])assert.ok(p.chatHasAssignment(t));
  const probe={content:"DOTAPP18 验收",status:"done"};
  assert.ok(!p.managedOrder(probe));
  assert.ok(p.managedOrder({...probe,position:"lead"}));
});
test("交付日与发布时间排入日历，改动日不冒充排期",()=>{
  const s=fixture();
  const items=p.calendarItems(s,[{id:"v",kind:"发布",title:"图文",atMs:day(15)}]);
  assert.deepEqual(items.map(v=>v.atMs),[day(15),day(19)]);
  const grid=p.agendaGrid(items,2026,11,19,2,31);
  assert.match(grid,/交付&lt;初稿&gt;/);
  assert.match(grid,/12 月 19 日 · 1 项/);
  const html=p.focusBar(s,p.planRows(s,day(20)),1,0,[]);
  assert.match(html,/团队未完成<\/span><strong>2/);
  assert.match(html,/已逾期<\/span><strong>1/);
});
test("独立项目显式绑定、旧群不移动、账号隔离、依赖拒绝循环",()=>{
  const s=fixture();
  const project={id:"x",title:"秋季",goal:"交稿",groups:["A","B"],orders:["a","b"]};
  store.set(JSON.stringify(["prism.projects.v2","local",null]),JSON.stringify({projects:[project],dependencies:[["b","a"]],maintenance:[]}));
  const rows=p.planRows(s,day(15));
  assert.ok(rows.every(r=>r.project==="p:x"));
  assert.equal(rows.find(r=>r.id==="b").prerequisite,"交付<初稿>");
  assert.equal(s.workOrders[1].groupId,"B");
  assert.equal(p.dependencyValid([["b","a"]],"a","b"),false);
  assert.equal(p.dependencyValid([["b","a"]],"c","b"),true);
  assert.equal(p.shelf({...s,localDeviceId:"other"}).projects.length,0);
  s.settings.teamModeEnabled=true;
  for(const role of ["viewer","admin"]) {
    s.teamSession={username:"other",role};
    assert.equal(p.projectIndex(s).byOrder.size,0);
  }
});
test("项目素材不显示其他门店或未关联的笔记",()=>{
  const s=fixture();
  s.notes=["A","B",""].map(id=>({id,title:"私有素材"+(id||"个人"),tags:id?["项目:"+id]:[],content:"正文",updatedAtMs:1}));
  const html=p.renderPrismPage(s,"prism-projects");
  assert.match(html,/私有素材A/);
  assert.doesNotMatch(html,/私有素材B|私有素材个人/);
});
test("稍后提醒仅在有效期内隐藏，保留原任务",()=>{
  const s=fixture(),id=p.prismNotifications(s)[0].id;
  for(const off of [3600000,-1]){
    store.set("prism-notify-seen:single:later",JSON.stringify([[id,Date.now()+off]]));
    assert.equal(p.prismNotifications(s).some(n=>n.id===id),off<0);
  }
  assert.equal(s.workOrders.length,2);
});
test("三个门店各十个已知同义问题，前 3 命中且无跨店来源，撤权即失效",()=>{
  const s=fixture();
  const pairs=[["展现量","曝光"],["互动率","点赞评论"],["收藏率","收藏转化"],["核销","验券"],["复购","二次消费"],["差评","负面评价"],["封面","首图"],["开场钩子","前三秒"],["点击率","点进率"],["新客","拉新"]];
  s.workOrders=s.groupChats.flatMap(({id})=>pairs.map(([term],i)=>({id:id+i,groupId:id,status:"done",title:term+"记录",content:"本周"+term+"趋势分析",updatedAtMs:1})));
  let hits=0;
  for(const {id} of s.groupChats)for(const [i,[,question]] of pairs.entries()){
    const results=p.recall(s,question,"orders",id);
    assert.ok(results.every(r=>r.group===id));
    if(results.slice(0,3).some(r=>r.id==="order:"+id+i))hits++;
  }
  assert.equal(hits,30);
  s.settings.teamModeEnabled=true;
  s.teamSession={username:"member",role:"member",projectIds:["A"]};
  assert.ok(p.recall(s,"首图","orders","A").length);
  assert.equal(p.recall(s,"首图","orders","B").length,0);
  s.teamSession.projectIds=[];
  assert.equal(p.recall(s,"首图","orders","A").length,0);
});
test("过期及被替代的笔记可查，但不提供给总控",()=>{
  const s=fixture();
  s.notes=[["已替代"],["有效至：2022-01-01"],[]].map((tags,i)=>({id:String(i),title:"封面方案",content:"封面素材版本"+i,tags,updatedAtMs:1}));
  assert.equal(p.recall(s,"封面","notes").filter(r=>r.excluded).length,2);
  const text=p.memoryContext(s,"查笔记封面");
  assert.match(text,/封面素材版本2/);
  assert.doesNotMatch(text,/封面素材版本[01]/);
});
test("需我处理先看交付期限，更新标题不会把后到期的任务放到前面",()=>{
  const s=fixture();
  s.workOrders[1]={...s.workOrders[1],title:"更早交付",status:"in_progress",schedule:{dueAtMs:day(18)}};
  const inbox=p.renderPrismPage(s,"prism-home").split('id="p2-inbox"')[1].split("</section>")[0];
  assert.ok(inbox.includes("更早交付"));
  assert.ok(inbox.indexOf("交付&lt;初稿&gt;")>inbox.indexOf("更早交付"));
});
