import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({stdin:{contents:["council","office","claims","claim-batch","cycle","library"]
  .map(k=>'export * from "./src/prism-'+k+'";').join(""),resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
globalThis.localStorage={getItem:()=>null,setItem:()=>{}};
const key=uuid=>({providerId:"sample",uuid});
const state=()=>({
  settings:{roleMethodInjectionEnabled:false},localDeviceId:"offline",decisions:[],
  accounts:["one","two","three"].map(uuid=>({...key(uuid),alias:uuid,authState:"authenticated"})),
  groupChats:["x","y"].map(id=>({id,name:id,members:["one","two","three"].map(key),
    memberRoles:[{member:key("three"),role:"独立主审"}],sharedContext:"[prism-auto-team-protocol v1]"})),
  prismMembers:["lead","merchant-ops","social","red","film","edit","visual","product","copy","audit"].map(id=>({
    id,name:id,title:id,positionId:id,account:key(id==="audit"?"three":id==="visual"?"two":"one")})),
});
function agenda(){
  const a=p.startAgenda("小红书封面点击率下滑","样本期一周","x");
  a.proposal="分析点击率";
  for(const [id,claim] of [["red","旧稿"],["social","样本对照"],["red","标题两版"],["visual","封面两版"],["audit","不能代领"]]){
    a.turns.push({id,speaker:id+" · "+id,text:"【拟认领】"+claim,claim});
  }
  return a;
}

test("16 句口语及变体按任务意图分岗，不把来客经营误选为视频制作",()=>{
  const s=state(),roster=p.duties(s);
  const samples={
    "merchant-ops":["美团有一条五星好评说等菜太久，怎么回","五家店昨天的差评和评价回复","本地推和推广通哪个计划该调","昨天的核销率下降了，查一下","周末直播间没人进，查一下","抖音来客商品套餐卖不动","验券后退款怎么查"],
    edit:["三秒就划走了，怎么留住人","前３秒流失严重","怎么提高完播率"],
    visual:["帮我换个首图","做两套海报对比","小红书封面点击率下滑","头图重排版"],
    social:["同行最近哪篇火了，拆一拆","竞品爆款选题怎么做"],
    red:["小红书笔记收藏多，没人问地址"],
    film:["给我做抖音视频脚本","这周做三条短片，每条给个开头"],
    product:["产品体验动线不好，谁来处理"]
  };
  for(const [role,topics] of Object.entries(samples))for(const topic of topics){
    const plan=p.plan(roster,topic,"smart").flat().map(r=>r.role);
    assert.ok(plan.includes(role),topic);
    assert.deepEqual(plan.slice(-2),["audit","lead"]);
  }
  assert.deepEqual(p.plan(roster,"抖音来客商品套餐卖不动","smart").flat().map(r=>r.role),["merchant-ops","audit","lead"]);
  assert.deepEqual(p.plan(roster,"今天怎么办","smart").flat().map(r=>r.role),["lead"]);
  assert.ok(p.acceptTopic(s,"preview",{topic:"帮我换个首图",evidence:""}));
  const html=p.officePage(s,"preview");
  assert.match(html,/待补充 · 执行项目、本轮依据/);
  assert.match(html,/data-po-role="visual" aria-pressed="true"/);
  assert.match(html,/data-office-action="run" disabled/);
});

test("显式通用参考可注明出处，排除其他项目及笔记，权限失效时无结果",async()=>{
  const s=state(),a=agenda();
  await p.loadLibrary(s,async()=>({offline:{schema:"zheguang-offline/v1",date:"2026-01-01",
    cards:[{id:"cover",title:"小红书封面点击率下滑",evidence:"对比首图层级"}]}}),true);
  s.decisions=[{id:"other",groupId:"y",history:[{result:"adopt",atMs:1}],brief:{title:a.topic,proposal:"其他项目私有",evidence:a.topic}}];
  s.notes=[{id:"n",title:a.topic,content:"私人",tags:[]}];
  assert.deepEqual(p.references(s,a,false),[]);
  const sources=p.references(s,a,true).join("");
  assert.match(sources,/通用参考 · 折光大脑/);
  assert.doesNotMatch(sources,/其他项目私有|私人/);
  assert.equal(a.evidence,"样本期一周");
  s.settings.teamModeEnabled=true;
  assert.deepEqual(p.references(s,a,true),[]);
});

test("同账号合并最新认领，绑定、独立复盘、只读与幂等回读均需核对",()=>{
  const s=state(),a=agenda();
  assert.equal(p.claimLine("【拟认领】\n下一段"),undefined);
  assert.equal(p.claimLine("【拟认领】"+"长".repeat(141)),undefined);
  const tasks=p.claimGroups(s,a);
  assert.equal(tasks.length,2);
  assert.equal(tasks[0].deliverable,"样本对照\n标题两版");
  const args=p.claimBrief(a,tasks[0]);
  assert.doesNotMatch(JSON.stringify(args),/旧稿|不能代领|封面两版|uuid/);
  assert.equal(p.claimAvailability(s,args),"");
  const rec={id:"r",...args,history:[]};
  s.decisions=[rec];
  assert.equal(p.matchingDecision(s,args),rec);
  assert.equal(p.matchingDecision(s,{...args,groupId:"y"}),undefined);
  assert.equal(p.matchingDecision(s,{...args,brief:{...args.brief,impact:"不同岗位"}}),undefined);
  const form=p.planForm(s,rec);
  assert.match(form,/data-route="executor" disabled/);
  assert.match(form,/data-route="analysisOnly" checked disabled/);
  const fields={executor:"sample:one",reviewer:"sample:three",metric:"点击率",hours:"24",analysisOnly:true};
  const card={querySelector:q=>{const k=q.split('"')[1];return {value:fields[k]??"",checked:fields[k]===true}}};
  assert.equal(p.readPlan(s,"r",card).analysisOnly,true);
  fields.reviewer="sample:one";assert.throws(()=>p.readPlan(s,"r",card),/独立/);
  fields.reviewer="sample:three";fields.analysisOnly=false;assert.throws(()=>p.readPlan(s,"r",card),/只读/);
  fields.analysisOnly=true;fields.executor="sample:two";assert.throws(()=>p.readPlan(s,"r",card),/认领/);
  s.groupChats[0].members=[key("one"),key("one")];assert.match(p.claimAvailability(s,args),/独立/);
  s.accounts[0].authState="expired";assert.match(p.claimAvailability(s,args),/不可用/);
  s.settings.teamModeEnabled=true;assert.throws(()=>p.readPlan(s,"r",card),/拍板/);
});

test("真实办公室按钮逐项提报，防连点，回读后不再整案派单，不触发执行",async()=>{
  const s=state(),a=agenda(),owner="claim-form";
  const rows=new Map([["prism-office-v1:"+JSON.stringify([s.localDeviceId,owner]),JSON.stringify([a])]]);
  globalThis.localStorage={getItem:k=>rows.get(k),setItem:(k,v)=>rows.set(k,v)};
  const buttons=["task/0","task/1","submit"].map(officeAction=>({dataset:{officeAction},disabled:false}));
  const page={querySelectorAll:q=>q==="[data-office-action]"?buttons:[]};
  globalThis.document={querySelectorAll:()=>[],querySelector:q=>q===".po-composer"?{parentElement:page}:null};
  const calls=[];
  let current=s;
  const ctx={getState:()=>current,setState:s=>current=s,rerender:()=>{},invoke:async(cmd,args)=>{
    calls.push(cmd);
    return {...current,decisions:[...current.decisions,{id:"rec-"+calls.length,...args,history:[],createdAtMs:1,submittedBy:"admin"}]};
  }};
  assert.match(p.officePage(current,owner),/同账号合并/);
  p.bindOffice(ctx,()=>owner);
  await Promise.all([buttons[0].onclick(),buttons[0].onclick()]);
  assert.equal(calls.length,1);
  assert.doesNotMatch(p.officePage(current,owner),/整案提交待拍板/);
  await buttons[2].onclick();
  assert.equal(calls.length,1);
  await buttons[1].onclick();
  assert.deepEqual(calls,["submit_prism_decision","submit_prism_decision"]);
  assert.equal(current.decisions.length,2);
  const pageAfter=p.officePage(current,owner);
  assert.match(pageAfter,/data-decision-id="rec-1"/);
  assert.match(pageAfter,/data-decision-id="rec-2"/);
  assert.doesNotMatch(pageAfter,/仅提报此项/);
});

test("模型失败仅保留后端分类错误，不回显其他原始错误",async()=>{
  const s=state(),a=agenda(),rounds=p.plan(p.duties(s),a.topic,"one/red");
  for(const message of ["模型返回 HTTP 429，请稍后再试","模型服务错误，请核对连接","原始错误含私有数据"]){
    await p.discuss(s,a,rounds,async()=>{throw Error(message)},()=>true,()=>{});
    const t=a.turns.at(-1);
    assert.ok(t.failed);
    assert.equal(t.text===message,message.startsWith("模型"));
  }
});

function sampleDispatch(mode=""){
  const storage=new Map();
  globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const initial=state(),a=agenda(),calls=[];
  let backend=structuredClone(initial),current=initial,staged=0;
  const ctx={getState:()=>current,setState:next=>current=next,rerender:()=>{},notice:()=>{},invoke:async(cmd,args)=>{
    calls.push(cmd);
    if(cmd==="get_manager_state")return structuredClone(backend);
    if(cmd==="submit_prism_decision"){
      staged++;
      if(mode==="submit-failure")throw Error("unknown");
      backend.decisions.push({...args,id:"r"+staged,submittedBy:"admin",createdAtMs:Date.now(),history:[]});
      if(mode==="lost-submit")throw Error("unknown");
    }else if(cmd==="resolve_prism_decision"){
      assert.equal(args.result,"adopt");assert.equal(args.plan.analysisOnly,true);
      assert.equal(args.revision,0);
      const record=backend.decisions.find(r=>r.id===args.id);
      assert.ok(!record.cycle);
      if(mode==="lost" && staged===2)throw Error("unknown");
      record.cycle={plan:args.plan,executionId:"queue-"+record.id,phase:"executing",executorLabel:args.plan.executor.uuid,
        reviewerLabel:args.plan.reviewer.uuid,updatedMs:Date.now(),dueMs:0,grantMs:0,events:[],receipt:"",review:""};
      record.history.push({result:"adopt",by:"admin",atMs:Date.now(),note:""});
      if(mode==="lost-receipt")throw Error("unknown");
      if(mode==="revoke")backend.settings.teamModeEnabled=true;
    }else throw Error("unexpected command");
    return structuredClone(backend);
  }};
  const pick={indices:[0,1],reviewer:"sample:three",metric:"点击率",hours:24};
  const session={a,initial,ctx,active:()=>true,persist:()=>storage.set("restart",JSON.stringify(a))};
  return {session,pick,calls,storage,backend};
}

test("勾选两项一次批准，执行人分开、共用独立复核，派单凭证回读后禁止重复",async()=>{
  const {session,pick,calls,storage,backend}=sampleDispatch();
  const owner="batch-ui",{ctx,a,initial}=session;
  const k="prism-office-v1:"+JSON.stringify([initial.localDeviceId,owner]);
  storage.set(k,JSON.stringify([a]));
  const html=p.officePage(initial,owner);
  assert.equal((html.match(/data-claim-index=/g)||[]).length,2);
  assert.match(html,/仅向「x」项目群/);assert.match(html,/执行 · one/);assert.match(html,/独立复核人/);
  assert.match(html,/data-office-action="batch" disabled/);
  const btn={dataset:{officeAction:"batch"},disabled:true};
  const boxes=pick.indices.map(i=>({dataset:{claimIndex:String(i)}}));
  const page={querySelectorAll:q=>q==="[data-office-action]"?[btn]:q.startsWith("[data-claim-index]")?boxes:[],
    querySelector:q=>q.includes("office-action")?btn:{value:String(pick[q.split('"')[1]])}};
  globalThis.document={querySelectorAll:()=>[],querySelector:q=>q===".po-composer"?{parentElement:page}:null};
  p.bindOffice(ctx,()=>owner);
  boxes[0].onchange();assert.equal(btn.disabled,false);
  await Promise.all([btn.onclick(),btn.onclick()]);
  assert.deepEqual(calls,["get_manager_state","submit_prism_decision","resolve_prism_decision","submit_prism_decision","resolve_prism_decision"]);
  assert.deepEqual(backend.decisions.map(d=>d.cycle.plan.executor.uuid),["one","two"]);
  assert.ok(backend.decisions.every(d=>d.cycle.plan.reviewer.uuid==="three"));
  const after=p.officePage(ctx.getState(),owner);
  assert.doesNotMatch(after,/data-claim-index=/);
  assert.equal((after.match(/已派单 · 待回执/g)||[]).length,2);
  const saved=JSON.parse(storage.get(k))[0];
  await assert.rejects(p.dispatchClaims({...session,initial:ctx.getState(),a:saved},pick));
  assert.equal(calls.length,5);
});

test("中断后只查询，重启不会重发已派单或结果未知的项，阻止绕过到手动拍板",async()=>{
  for(const mode of ["lost","lost-receipt","submit-failure","lost-submit"]){
    const {session,pick,calls,storage,backend}=sampleDispatch(mode);
    await assert.rejects(p.dispatchClaims(session,pick));
    const a=JSON.parse(storage.get("restart"));
    const recovered={...session,initial:session.ctx.getState(),a};
    const start=calls.length;
    await p.checkClaims(recovered);
    assert.deepEqual(calls.slice(start),["get_manager_state"]);
    if(mode==="lost"){
      assert.ok(backend.decisions[0].cycle);
      assert.equal(p.unresolved(backend,backend.decisions[1]),true);
      await assert.rejects(p.dispatchClaims(recovered,{...pick,indices:[1]}));
      assert.throws(()=>p.readPlan(backend,"r2",{}),/待核实/);
    }else if(mode==="lost-receipt"){
      assert.equal(backend.decisions.length,1);
      assert.ok(backend.decisions[0].cycle);
      await assert.rejects(p.dispatchClaims(recovered,{...pick,indices:[0]}));
    }else if(mode==="submit-failure"){
      assert.ok(a.tasks[0].submitting);
      await assert.rejects(p.dispatchClaims(recovered,{...pick,indices:[0]}));
    }else{
      assert.equal(a.tasks[0].decision,"r1");
      assert.equal(backend.decisions[0].cycle,undefined);
    }
    assert.equal(calls.length,start+1);
  }
});

test("批量预检拒绝重复账号、同人复核、项目暂停、重绑、越权、无进度存储和已变更记录",async()=>{
  for(const kind of ["duplicate","self","paused","rebind","revoke","persist","existing"]){
    const {session,pick,backend,calls}=sampleDispatch();
    if(kind==="duplicate")pick.indices=[0,0];
    if(kind==="self")pick.reviewer="sample:two";
    if(kind==="paused")backend.groupChats[0].sharedContext+="\n[prism-auto-team:paused]";
    if(kind==="rebind")backend.prismMembers.find(m=>m.id==="visual").account=key("one");
    if(kind==="revoke")backend.settings.teamModeEnabled=true;
    if(kind==="persist")session.persist=()=>{throw Error("no storage")};
    if(kind==="existing")backend.decisions.push({...p.claimBrief(session.a,p.claimGroups(backend,session.a)[0]),id:"prior",history:[]});
    await assert.rejects(p.dispatchClaims(session,pick));
    assert.ok(calls.every(c=>c==="get_manager_state"),kind);
  }
});

test("智库练习不用业务项目，切换或提报都不会留下工单",async()=>{
  const s=state(),owner="practice-test",writes=[],calls=[];
  globalThis.localStorage={getItem:()=>null,setItem:(...args)=>writes.push(args)};
  const buttons=["example","submit","batch","new"].map(officeAction=>({dataset:{officeAction},disabled:false}));
  const page={querySelectorAll:q=>q==="[data-office-action]"?buttons:[]};
  globalThis.document={querySelectorAll:()=>[],querySelector:q=>q===".po-composer"?{parentElement:page}:null};
  const ctx={getState:()=>s,rerender:()=>{},invoke:async(cmd)=>calls.push(cmd)};
  p.officePage(s,owner);
  p.bindOffice(ctx,()=>owner);
  await buttons[0].onclick();
  const html=p.officePage(s,owner);
  assert.match(html,/练习模式/);
  assert.doesNotMatch(html,/整案提交待拍板|批准并派单/);
  p.bindOffice(ctx,()=>owner);
  for(const b of buttons.slice(1))await b.onclick();
  assert.doesNotMatch(p.officePage(s,owner),/练习模式/);
  assert.deepEqual(calls,[]);
  assert.deepEqual(writes,[]);
});
