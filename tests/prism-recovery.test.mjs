import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const bundle=await build({stdin:{contents:`
  export * from "./src/prism-recovery";
  export * from "./src/prism-recovery-panel";
  export {connectionsPage,bindOffice,officePage} from "./src/prism-office";
  export {blankLedger,ledgerKey,readLedger,saveLedger} from "./src/prism-business-data";
  export {startAgenda} from "./src/prism-council";
`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const state={localDeviceId:"sim",settings:{teamModeEnabled:true},
  teamSession:{username:"demo",role:"admin",projectIds:["a"],positions:["director"]}};
const key=p.ledgerKey(state);
const office="prism-office-v1:"+JSON.stringify(["sim","team:demo"]);
const shelf=JSON.stringify(["prism.projects.v2","sim","demo"]);
const backup=(key,v)=>p.checkpoint(key,JSON.stringify(v));
const read=(key,v)=>JSON.parse(p.recover(key,backup(key,v)));

test("账本保留缺项、零值、脱敏回执与版本，备份不能换人、换设备或换项目范围恢复",()=>{
  const channel={store:"示例一店",platform:"本机",alias:"模拟渠道"};
  const metric={...channel,day:"2025-01-01",post:"xyz",source:"报表",captured:"2025-01-01T12:00:00+08:00",
    definition:"口径一",coverage:"未知",views:0,comments:null,saves:null,daily:{kind:"chat",message:"ref-01",scope:"作品"}};
  const d={...p.blankLedger(),revision:3,metrics:[metric],records:[{store:channel.store,platform:"本机",day:metric.day,
    captured:metric.captured,id:"q",proof:"留档一",kind:"评价",issue:"出餐较慢",reply:"未知",stars:3,template:"无模板",templateId:""}],
    extraChannels:[{store:"示例一店",platforms:["本机"]}],extraStores:["示例一店"]};
  assert.deepEqual(read(key,d),d);
  const b=backup(key,d);
  assert.doesNotMatch(b,/demo|director/);
  for(const delta of [{username:"other"},{positions:["other"]},{projectIds:["b"]},{role:"member"}]){
    const other=p.ledgerKey({...state,teamSession:{...state.teamSession,...delta}});
    assert.notEqual(p.recoveryKey(key),p.recoveryKey(other));
    assert.equal(p.recover(other,b),null);
  }
  for(const other of [p.ledgerKey({...state,localDeviceId:"sim2"}),p.ledgerKey({...state,settings:{}}),office,shelf])
    assert.equal(p.recover(other,b),null);
});
test("只保存合法版本，损坏、未知字段或敏感数据不会覆盖上一个可用版本",()=>{
  const d=p.blankLedger(), b=backup(key,d);
  const store=new Map([[p.recoveryKey(key),b]]);
  for(const bad of [null,{},[],{...d,revision:-1},{...d,metrics:[{}]},{...d,plans:[{receipt:{}}]},
    {...d,accounts:[{}]},{...d,groupChats:[]},{...d,extraStores:["密码：不可存"]}]){
    assert.throws(()=>store.set(p.recoveryKey(key),backup(key,bad)));
    assert.equal(store.get(p.recoveryKey(key)),b);
  }
  for(const raw of [null,"","{",b.slice(1),b.replace('"revision":0','"revision":1'),b.replace('"version":1','"version":2')])
    assert.equal(p.recover(key,raw),null);
  for(const unknown of ["","accounts","prism-office-v1:[null,\"team:unauth\"]","prism:business:v1:[]","[]"]){
    assert.equal(p.validRecord(unknown,JSON.stringify(d)),false);
    assert.throws(()=>p.checkpoint(unknown,"{}"));
    assert.equal(p.recover(unknown,b),null);
  }
});
test("恢复独立项目保留本机依赖和同步基线，关闭自动同步",()=>{
  const board={projects:[{id:"a",title:"示例",goal:"交样",groups:["z"],orders:["q","w"],updated:2,archived:false}],
    dependencies:[["q","w"]]};
  const d={...board,maintenance:["r"],synced:{channel:"example",revision:3,data:board,at:5,automatic:true}};
  const result=read(shelf,d);
  assert.deepEqual(result,{...d,synced:{...d.synced,automatic:false}});
  assert.equal(p.recover(shelf.replace("demo","other"),backup(shelf,d)),null);
  assert.throws(()=>backup(shelf,{...d,dependencies:[["q","q"]]}));
  assert.throws(()=>backup(shelf,{...d,projects:[{...board.projects[0],messages:["x"]}]}));
});
test("智库恢复保留提报防重标记，不保留逐条发言和账号信息",()=>{
  const agenda=p.startAgenda("示例选题","公开样本","q");
  agenda.proposal="先出一版";
  agenda.tasks=[{members:["copy"],labels:["文案"],deliverable:"草稿",submitting:true}];
  agenda.turns=[{id:"copy",speaker:"文案",text:"模拟聊天原文",receipt:"模拟对话回执"}];
  const b=backup(office,[agenda]);
  assert.doesNotMatch(b,/模拟聊天原文|模拟对话回执|team:demo/);
  assert.deepEqual(JSON.parse(p.recover(office,b)),[{...agenda,turns:[],recovered:true}]);
  assert.equal(p.recover(office.replace("demo","other"),b),null);
  assert.throws(()=>backup(office,[{...agenda,account:{}}]));
  assert.throws(()=>backup(office,[{...agenda,tasks:[{...agenda.tasks[0],account:{}}]}]));
  assert.throws(()=>backup(office,[{...agenda,evidence:"密钥：勿保存"}]));
});
function harness(){
  const store=new Map(), elements=new Map(), calls=[];
  globalThis.localStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)};
  const panel={isConnected:true,querySelector:selector=>{
    if(!elements.has(selector))elements.set(selector,{});
    return elements.get(selector);
  }};
  globalThis.document={querySelectorAll:()=>[],querySelector:q=>q==="[data-pr-recovery]"?panel:null};
  const initial={...structuredClone(state),groupChats:[{id:"a",name:"示例甲",sharedContext:"[prism-auto-team-protocol v1]"}],
    accounts:[],workOrders:[],decisions:[]};
  let current=initial;
  const ctx={getState:()=>current,notice:msg=>calls.push(msg),invoke(){assert.fail("不得调用任何远程操作");}};
  const bind=()=>p.bindOffice(ctx,s=>"team:"+s.teamSession.username);
  const button=(i,kind="action")=>panel.querySelector(`[data-recovery-${kind}="${i}"]`);
  return {initial,store,calls,button,bind,swap:next=>current=next};
}
test("连接中心只在确认后恢复，重算身份并拒绝并发覆盖，支持附带需求摘要的竞品记录",()=>{
  const {initial,store,calls,button,bind,swap}=harness();
  assert.match(p.connectionsPage(),/本机备份与恢复/);
  const d=p.blankLedger();
  d.social=[{id:"sample",platform:"本机",format:"图文",topic:"样本",title:"标题",published:"2025-01-01",
    captured:"2025-01-02",likes:1,saves:null,comments:0,origin:"公开",proof:"留档",
    opening:"首屏观察",demand:{category:"问地址",summary:"询问路线",proof:"留档二"}}];
  assert.ok(p.saveLedger(initial,key,d));
  const good=store.get(key);
  store.set(key,"{");
  bind();
  assert.equal(button(0).textContent,"恢复副本");
  button(0).onclick();
  assert.equal(store.get(key),"{");
  button(0,"cancel").onclick();
  assert.equal(store.get(key),"{");
  button(0).onclick();
  swap({...initial,teamSession:{...initial.teamSession,username:"second"}});
  button(0).onclick();
  assert.equal(store.get(key),"{");
  swap(initial);
  bind();button(0).onclick();
  store.set(key,"{new");
  button(0).onclick();
  assert.equal(store.get(key),"{new");
  bind();button(0).onclick();button(0).onclick();
  assert.equal(store.get(key),good);
  assert.deepEqual(p.readLedger(initial).social,d.social);
  assert.match(calls.at(-1),/已恢复并回读/);
  assert.ok(button(0).hidden);
});
test("连接中心恢复后智库只读，已提报或待回读的记录都不重新派单",()=>{
  const {initial,store,button,bind}=harness();
  const a={...p.startAgenda("示例只读","公开样例","a"),proposal:"只读方案",
    turns:[{id:"copy",speaker:"文案",text:"不保留聊天原文"}],
    tasks:[{members:["copy"],labels:["文案"],deliverable:"样稿",decision:"registered"},
      {members:["edit"],labels:["剪辑"],deliverable:"样片",submitting:true}]};
  assert.ok(p.saveWithRecovery(office,JSON.stringify([a])));
  store.delete(office);
  assert.throws(()=>p.saveWithRecovery(office,"[]"));
  bind();
  button(2).onclick();button(2).onclick();
  const html=p.officePage(initial,"team:demo");
  assert.match(html,/已恢复的讨论摘要/);
  assert.match(html,/提报待核对/);
  assert.match(html,/已提报/);
  assert.doesNotMatch(html,/不保留聊天原文|data-office-action="(?:submit|task\/|batch|run)/);
});
test("备份空间不足时保留原副本，主记录不会被重复写入",()=>{
  const {store}=harness();
  const raw=JSON.stringify(p.blankLedger());
  assert.ok(p.saveWithRecovery(key,raw));
  const target=p.recoveryKey(key), old=store.get(target);
  let writes=0;
  globalThis.localStorage.setItem=(k,v)=>{
    if(k===target)throw Error("quota");
    writes++;store.set(k,v);
  };
  const next=JSON.stringify({...p.blankLedger(),revision:2});
  assert.equal(p.saveWithRecovery(key,next),false);
  assert.equal(writes,1);
  assert.equal(store.get(key),next);
  assert.equal(store.get(target),old);
});
