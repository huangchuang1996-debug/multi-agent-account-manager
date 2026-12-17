import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const bundle = await build({stdin:{contents:'export * from "./src/prism-plan"; export * from "./src/prism-ui";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p = await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
globalThis.window = {innerHeight:800,addEventListener(){}};
globalThis.localStorage = {getItem:()=>null,setItem(){},removeItem(){}};
globalThis.CSS = {escape:s=>s};
const ms = (d,h=12)=>new Date(2026,11,d,h).getTime();
const fixture = () => ({
  platform:"macos",settings:{teamModeEnabled:false},providers:[{id:"muse",enabled:true}],
  accounts:[],accountErrors:[],externalAgents:[],notes:[],calendarEvents:[],
  groupChats:[{id:"a",name:"项目甲",members:[],messages:[{id:"x",content:"回复不应出现",createdAtMs:ms(16)}],memberRoles:[],sharedSkills:[],createdAtMs:1}],
  homeTodos:[{id:"t",title:"确认成片",done:false,dueAtMs:ms(17),priority:0}],
  workOrders:[
    {id:"q",groupId:"a",rootMsgId:"x",title:"算术测速",content:"@沈砚 请只回复 29 加 38 的结果。 @陆遥 请只回复 13 乘 6 的结果。",status:"pending",updatedAtMs:ms(17)},
    {id:"w",title:"交付<素材>",content:"项目交付",groupId:"a",position:"director",status:"in_progress",updatedAtMs:ms(15),schedule:{startAtMs:ms(15),dueAtMs:ms(18),priority:1}},
    {id:"d",title:"旧稿",content:"",groupId:"a",status:"done",updatedAtMs:ms(16),schedule:{dueAtMs:ms(14),priority:2}},
  ],
});
test("workbench never promotes arithmetic checks or raw replies, keeps recoverable history",()=>{
  const s=fixture();
  const html=p.renderPrismPage(s,"prism-home");
  assert.match(html,/项目甘特图/);
  assert.match(html,/交付&lt;素材&gt;/);
  assert.equal(html.includes("算术测速") || html.includes("回复不应出现"),false);
  assert.equal(p.renderPrismPage(s,"prism-tasks").includes("算术测速"),false);
  p.prismPage.taskTab="history";
  assert.equal(p.renderPrismPage(s,"prism-tasks").includes("算术测速"),true);
  p.prismPage.taskTab="all";
  assert.equal(p.chatHasAssignment("收到，谢谢"),false);
  assert.equal(p.chatHasAssignment("@文案 请周五交付本周营销方案"),true);
  assert.equal(p.managedOrder({...s.workOrders[0],schedule:{}}),true);
});
test("local days, partial dates, clipped periods and milestones",()=>{
  const start = p.weekOf(p.dayIndex(ms(17)));
  assert.equal(start,p.dayIndex(ms(14)));
  assert.equal(p.rangeFor(0,0,start,7),null);
  assert.equal(p.rangeFor(0,ms(17),start,7).width,1);
  assert.equal(p.rangeFor(ms(11),ms(17),start,7).width,4);
  assert.equal(p.rangeFor(ms(11),ms(10+20),start,14).width,14);
  assert.equal(p.rangeFor(ms(23),ms(26),start,7).after,true);
  assert.equal(p.rangeFor(ms(10),ms(13),start,7).before,true);
  assert.equal(p.dayIndex(new Date(2026,2,9).getTime())-p.dayIndex(new Date(2026,2,8).getTime()),1);
});
test("project, priority, ownership and overdue filters respect P0 and exclude finished tasks",()=>{
  const s=fixture(),rows=p.planRows(s,ms(17,13));
  assert.equal(rows.length,3);
  assert.deepEqual(rows.filter(r=>p.metricMatch(r,"late")).map(r=>r.id),["t"]);
  assert.deepEqual(p.filterRows(rows,{...p.planFilters(),priority:"0"}).map(r=>r.id),["t"]);
  assert.deepEqual(p.filterRows(rows,{...p.planFilters(),project:"g:a",status:"done"}).map(r=>r.id),["d"]);
  const html=p.renderPlan(s,rows,{...p.planFilters(),owner:"本人"},ms(17),false);
  assert.ok(!html.includes("data-pr-todo-edit") && !html.includes("data-pr-todo-add") && !html.includes("交付&lt;素材&gt;"));
});
test("project task form writes exactly one scoped order, rejects invalid dates before any call",async()=>{
  const state=fixture(),calls=[];
  const fields={"[data-plan-project]":"a","[data-todo-title]":"完成样片","[data-plan-start]":"2026-12-17T09:00","[data-plan-due]":"2026-12-16T10:00","[data-plan-priority]":"0"};
  const form={querySelector:k=>({value:fields[k]||""})};
  const save={addEventListener(_,fn){this.click=fn}};
  globalThis.document={querySelectorAll:()=>[],querySelector:k=>k==="[data-pr-todo-form]"?form:k==="[data-pr-todo-save]"?save:null,documentElement:{style:{setProperty(){}}}};
  p.bindPrismUiEvents({getState:()=>state,setState(){},rerender(){},notice(){},async invoke(cmd,args){calls.push([cmd,args]);return state;}});
  await save.click();
  assert.equal(calls.length,0);
  fields["[data-plan-due]"]="2026-12-18T10:00";
  await save.click();
  assert.deepEqual(calls.map(c=>c[0]),["create_work_order"]);
  assert.equal(calls[0][1].groupId,"a");
  assert.deepEqual(calls[0][1].schedule,{startAtMs:ms(17,9),dueAtMs:ms(18,10),priority:0});
});

function decisionState() {
  const s=fixture();
  s.decisions=[{id:"ask",createdAtMs:ms(16),submittedBy:"策划",groupId:"a",history:[],
    brief:{area:"营销",title:"调整投放时间",evidence:"晚间互动更高",proposal:"错峰半小时",impact:"待核<预算>",question:"是否试行一天？"}}];
  return s;
}
test("decisions appear above project cards, notify only admins and never produce a Gantt task",()=>{
  const s=decisionState();
  let html=p.renderPrismPage(s,"prism-home");
  assert.ok(html.indexOf("待我拍板") < html.indexOf("最近项目"));
  assert.ok(html.includes("晚间互动更高") && html.includes("待核&lt;预算&gt;") && html.includes('data-decide="adopt"'));
  assert.equal(p.prismNotifications(s)[0].kind,"decision");
  assert.equal(p.planRows(s,ms(17)).length,3);
  s.decisions[0].history.push({result:"hold",atMs:ms(16),by:"测试",note:"等数据"});
  assert.ok(p.renderPrismPage(s,"prism-home").includes("等数据"));
  s.settings.teamModeEnabled=true;
  for (const role of ["readonly","member","admin"]) {
    s.teamSession={username:"user-"+role,role,positions:[],projectIds:["a"]};
    html=p.renderPrismPage(s,"prism-home");
    assert.equal(html.includes("data-decide="),role==="admin");
    assert.equal(html.includes('data-decision-view="new"'),role!=="readonly");
    assert.equal(p.prismNotifications(s).some(n=>n.kind==="decision"),role==="admin");
  }
  s.decisions[0].history.push({result:"adopt",atMs:ms(17),by:"测试",note:"同意"});
  assert.ok(!p.renderPrismPage(s,"prism-home").includes("调整投放时间"));
  assert.ok(!p.prismNotifications(s).some(n=>n.kind==="decision"));
});
test("adoption requires a scoped route and submits once through the decision command",async()=>{
  const s=decisionState(),calls=[];
  const key={providerId:"muse",uuid:"m1"};
  const values={executor:"muse:m1",reviewer:"muse:m1",metric:"核销率",hours:"24"};
  const card={dataset:{decisionId:"ask",revision:"0"},querySelector:q=>({value:values[q.split('"')[1]]||""})};
  const btn={dataset:{decide:"revise"},closest:()=>card};
  const root={querySelectorAll:q=>q.includes("data-decide]")?[btn]:[]};
  globalThis.document={querySelectorAll:()=>[],querySelector:q=>q===".pd"?root:null,documentElement:{style:{setProperty(){}}}};
  p.renderPrismPage(s,"prism-home");
  p.bindPrismUiEvents({getState:()=>s,setState(){},rerender(){},notice(){},async invoke(cmd,args){calls.push([cmd,args]);return s;}});
  await btn.onclick();
  assert.equal(calls.length,0);
  btn.dataset.decide="adopt";
  await btn.onclick();
  assert.equal(calls.length,0);
  s.accounts.push({...key,alias:"负责人",authState:"authenticated"});
  Object.assign(s.groupChats[0],{members:[key],sharedContext:"[prism-auto-team-protocol v1]"});
  await btn.onclick();
  assert.deepEqual(calls,[["resolve_prism_decision",{id:"ask",revision:0,result:"adopt",note:"",
    plan:{groupId:"a",executor:key,reviewer:key,metric:"核销率",hours:24,analysisOnly:false,baseline:""}}]]);
  const r=s.decisions[0];
  r.history=[{result:"adopt",atMs:ms(17),note:"",by:"主理人"}];
  r.cycle={plan:calls[0][1].plan,phase:"observing",executorLabel:"运营",reviewerLabel:"研究",receipt:"<报告>",dueMs:ms(18),updatedMs:ms(17)};
  s.workOrders.push({id:"cycle-ask",workflowMode:"decision",groupId:"a",schedule:{startAtMs:ms(17),dueAtMs:ms(18)},title:"观察",status:"in_progress",content:""});
  const html=p.renderPrismPage(s,"prism-home");
  assert.ok(html.includes("执行跟踪") && html.includes("观察效果") && html.includes("&lt;报告&gt;") && html.includes("现在复盘"));
  assert.equal(p.planRows(s,ms(17)).find(r=>r.id==="cycle-ask").owner,"运营");
  assert.ok(!p.prismNotifications(s).some(n=>n.id.includes("cycle-ask")));
  assert.ok(!html.includes('data-pr-wo-edit="cycle-ask"'));
});

test("completed attachment smoke checks stay in history while real QA assignments count",()=>{
  const s=fixture(),probe={sourceKind:"direct",title:"独立复核岗｜验证附件上传与中文回执",status:"done",id:"qa",content:"",updatedAtMs:ms(16)};
  s.workOrders=[probe];
  assert.equal(p.managedOrder(probe),false);
  assert.equal(p.planRows(s,ms(17)).some(r=>r.id==="qa"),false);
  assert.equal(p.managedOrder({...probe,title:"为项目验证附件上传和交付"}),true);
  assert.equal(p.managedOrder({...probe,schedule:{}}),true);
  assert.ok(!p.prismNotifications(s).some(r=>r.kind==="order-done"));
});

test("独立验收单独建群，只有采纳后才按岗位发出一次只读计划",async()=>{
  const s=fixture(),calls=[];
  const pair=["m05","m03"].map(uuid=>({providerId:"muse",uuid}));
  s.accounts=pair.map(key=>({...key,alias:key.uuid,authState:"authenticated"}));
  Object.assign(s.groupChats[0],{members:pair,sharedContext:"[prism-auto-team-protocol v1]\n[prism-decision-lab:v1]"});
  const card={dataset:{decisionId:"lab-a",revision:"0"},querySelector:()=>null};
  const btn={dataset:{decide:"adopt"},closest:()=>card},lab={};
  const root={querySelectorAll:q=>q==="[data-pr-lab]"?[lab]:q.includes("data-decide]")?[btn]:[]};
  globalThis.document={querySelectorAll:()=>[],querySelector:q=>q===".pd"?root:null,documentElement:{style:{setProperty(){}}}};
  assert.doesNotMatch(p.renderPrismPage(s,"prism-home"),/独立闭环测试|项目甲/);
  assert.match(p.renderPrismPage(s,"prism-tasks"),/验收档案/);
  p.prismPage.labOpen=true;
  assert.match(p.renderPrismPage(s,"prism-tasks"),/独立闭环测试/);
  p.bindPrismUiEvents({getState:()=>s,setState(){},rerender(){},notice(){},async invoke(cmd,args){calls.push([cmd,args]);return s;}});
  await lab.onclick();
  assert.deepEqual(calls,[["create_decision_lab",{}]]);
  s.decisions=[{id:"lab-a",createdAtMs:1,submittedBy:"主理人",groupId:"a",history:[],
    brief:{title:"独立验收",area:"运营测试",proposal:"计算",question:"允许吗",evidence:"虚构样本"}}];
  assert.match(p.renderPrismPage(s,"prism-tasks"),/m05 执行 → m03 独立复算/);
  await Promise.all([btn.onclick(),btn.onclick()]);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1][1].plan,{groupId:"a",executor:pair[0],reviewer:pair[1],metric:"收藏率",baseline:"2.50%",hours:0,analysisOnly:true});
});
