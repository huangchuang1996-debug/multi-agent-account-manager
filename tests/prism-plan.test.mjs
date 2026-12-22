import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const bundle = await build({stdin:{contents:'export {tracking} from "./src/prism-cycle"; export * from "./src/prism-plan"; export * from "./src/prism-ui";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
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
  r.cycle={plan:calls[0][1].plan,phase:"observing",executorLabel:"运营",reviewerLabel:"研究",receipt:"<报告>",dueMs:Date.now()+86400000,updatedMs:ms(17)};
  s.workOrders.push({id:"cycle-ask",workflowMode:"decision",groupId:"a",schedule:{startAtMs:ms(17),dueAtMs:ms(18)},title:"观察",status:"in_progress",content:""});
  const html=p.renderPrismPage(s,"prism-home");
  assert.ok(html.includes("执行跟踪") && html.includes("观察效果") && html.includes("&lt;报告&gt;") && html.includes("成员自述 · 待核实"));
  assert.doesNotMatch(html,/data-cycle-action="review"|现在复盘/);
  r.cycle.dueMs=Date.now()-60000;
  const due=p.renderPrismPage(s,"prism-home");
  assert.match(due,/data-cycle-action="review"/);
  assert.match(due,/发起到期复盘/);
  Object.assign(r.cycle,{phase:"needs_evidence",review:"来源：<报表>",events:[
    {atMs:ms(17),action:"恢复原回执，未重发",replyId:"<r>",phase:"needs_evidence",problem:""}
  ]});
  const pending=p.renderPrismPage(s,"prism-home");
  assert.match(pending,/data-cycle-action="confirm"/);
  assert.match(pending,/来源：&lt;报表&gt;/);
  assert.match(pending,/恢复原回执，未重发/);
  assert.match(pending,/回执编号 &lt;r&gt;/);
  assert.doesNotMatch(pending,/data-cycle-export|data-cycle-action="verify"/);
  Object.assign(r.cycle,{phase:"reviewed",evidence:"operator_checked"});
  const done=p.tracking(s,s.decisions,true,true);
  assert.match(done,/原拍板人已核实/);
  assert.match(done,/data-cycle-export/);
  assert.doesNotMatch(done,/data-cycle-action="confirm"/);
  Object.assign(r.cycle,{phase:"observing",review:"",evidence:"reported",dueMs:Date.now()+86400000});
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

test("read-only grants count distinct manual adoptions and keep receipt completion separate from attestation",()=>{
  const s=decisionState();
  const make=(id,automatic=false)=>({...s.decisions[0],id,sourceId:"source-"+id,
    history:[{result:"adopt",atMs:ms(16),note:"",by:"主理人"}],
    cycle:{plan:{groupId:"a",metric:"转化率",hours:24,analysisOnly:true},automatic,
      phase:"reviewed",executorLabel:"运营",reviewerLabel:"研究",receipt:"报表",review:"实测：3%",
      dueMs:ms(17),updatedMs:ms(17),grantMs:0,reviewId:"review-"+id}});
  const rows=[make("a"),make("b",true)];
  const view=()=>p.tracking(s,rows,true,true);
  assert.doesNotMatch(view(),/data-cycle-action="grant"/);
  rows[1].cycle.automatic=false;
  rows[1].sourceId=rows[0].sourceId;
  assert.doesNotMatch(view(),/data-cycle-action="grant"/);
  rows[1].sourceId="source-b";
  assert.match(view(),/data-cycle-action="grant"/);
  rows[0].cycle.grantMs=ms(17);
  rows[0].cycle.decisionScope={target:"项目甲/只读分析",actions:["read"],createdAtMs:ms(17),expiresAtMs:Date.now()+3600000,revokedAtMs:0,revokeReason:""};
  assert.match(view(),/data-cycle-action="revoke"/);
  assert.doesNotMatch(view(),/免审规则暂停|原拍板人已核实|data-cycle-action="confirm"/);
  const auto=make("c",true);
  Object.assign(auto.cycle,{evidence:"reported",events:[
    {atMs:ms(17),action:"发起复盘",replyId:"review-c",phase:"reviewing",problem:""}
  ]});
  rows.push(auto);
  const html=view();
  assert.match(html,/已收到复盘/);
  assert.match(html,/成员自述 · 待核实/);
  assert.match(html,/data-cycle-action="confirm" data-cycle-id="c"/);
  assert.doesNotMatch(html,/data-cycle-action="review"|原拍板人已核实/);
});

test("三席验收只拍板一次，第二执行人掉线不能降为两席，下一轮建议只回看",async()=>{
  const s=fixture(),calls=[],notices=[];
  const keys=["05","04","03"].map(uuid=>({providerId:"muse",uuid}));
  s.accounts=keys.map(key=>({...key,alias:key.uuid,authState:"authenticated"}));
  Object.assign(s.groupChats[0],{members:keys,sharedContext:"[prism-auto-team-protocol v1]\n[prism-decision-lab:v1]\n[prism-parallel-lab:v1]"});
  const card={dataset:{decisionId:"lab-a",revision:"0"},querySelector:()=>null};
  const btn={dataset:{decide:"adopt"},closest:()=>card};
  const root={querySelectorAll:q=>q.includes("data-decide]")?[btn]:[]};
  globalThis.document={querySelectorAll:()=>[],querySelector:q=>q===".pd"?root:null,documentElement:{style:{setProperty(){}}}};
  const record={id:"lab-a",createdAtMs:1,submittedBy:"主理人",groupId:"a",history:[],
    brief:{title:"双人派单",area:"运营测试",proposal:"核算",question:"允许吗",evidence:"虚构样本"}};
  s.decisions=[record];
  assert.doesNotMatch(p.renderPrismPage(s,"prism-home"),/双人派单/);
  p.prismPage.labOpen=true;
  const render=()=>p.renderPrismPage(s,"prism-tasks");
  assert.match(render(),/05 核算整体收藏率 ＋ 04 选出最佳图文 → 03 独立复算/);
  p.bindPrismUiEvents({getState:()=>s,setState(){},rerender(){},notice(m){notices.push(m)},async invoke(cmd,args){calls.push([cmd,args]);return s;}});
  s.accounts[1].authState="logged_out";
  await btn.onclick();
  assert.equal(calls.length,0);
  assert.match(notices.at(-1),/测试群成员/);
  s.accounts[1].authState="authenticated";
  await Promise.all([btn.onclick(),btn.onclick()]);
  assert.equal(calls.length,1);
  const plan=calls[0][1].plan;
  assert.deepEqual(plan,{groupId:"a",executor:keys[0],reviewer:keys[2],metric:"收藏率",baseline:"2.50%",hours:0,analysisOnly:true});
  record.history=[{by:"主理人",atMs:ms(12),result:"adopt",note:""}];
  record.cycle={plan,executorLabel:"05",reviewerLabel:"03",executionId:"a",labPeer:{label:"04",key:keys[1],replyId:"b"},phase:"executing",updatedMs:ms(12)};
  s.groupChats[0].messages=[{id:"b",status:"done",content:"回复"}];
  assert.match(render(),/05 ＋ 04 并行执行 · 已收 1\/2 份回执/);
  Object.assign(record.cycle,{phase:"reviewed",nextId:"follow",evidence:"sample_checked",receipt:"已核对",review:"已复算"});
  s.decisions.push({...record,id:"follow",history:[],cycle:null,brief:{...record.brief,title:"建议标题",proposal:"实验建议",impact:"风险"}});
  const html=render();
  assert.match(html,/下一轮建议 · 仅供回看/);
  assert.match(html,/实验建议/);
  assert.doesNotMatch(html,/data-decide="adopt"/);
  p.prismPage.labOpen=false;
});
