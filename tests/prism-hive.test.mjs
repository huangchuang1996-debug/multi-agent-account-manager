import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H1 蜂巢协作核心：对照 dsh-Go 行为规格的折光独立实现（零 AGPL 代码）
const result=await build({stdin:{contents:'export * from "./src/prism-hive";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const members=[
  {id:"m05",name:"05",seat:"05"},{id:"m01",name:"01",seat:"01"},{id:"m03",name:"03",seat:"03"},
  {id:"m04",name:"04",seat:"04"},{id:"grok",name:"Grok",seat:"Grok"},{id:"m02",name:"02",seat:"02"},
];

test("点名直达：只唤醒被点名者，普通讨论不唤醒全员",()=>{
  const w=p.routeMentions("@05 查一下本周竞品反例",members);
  assert.deepEqual(w.map(m=>m.id),["m05"]);
  assert.equal(p.routeMentions("大家怎么看这个方案",members).length,0,"无点名不唤醒任何人");
  const two=p.routeMentions("@05 和 @Grok 分别给出处",members);
  assert.deepEqual(two.map(m=>m.id).sort(),["grok","m05"].sort(),"多点名并行");
});
test("引用文本中的点名不得自动派单",()=>{
  const text="> @05 昨天的原话\n我的意思是请 @01 剪一版";
  const w=p.routeMentions(text,members);
  assert.deepEqual(w.map(m=>m.id),["m01"],"引用行内 @05 不生效");
  const plain=p.routeMentions("「@03 复核过」这段是复述，不用动",members);
  assert.equal(plain.length,0,"引号复述不派单");
});
test("全员广播不引发循环：广播消息只登记不派单，停止后迟到消息不派单",()=>{
  const room=p.hiveRoom({id:"r1",members,store:"测试店"});
  const b=p.hivePost(room,{author:"user",text:"大家随便看看，不用回复",kind:"broadcast"});
  assert.equal(b.wake.length,0);
  assert.equal(b.dispatched.length,0);
  // 停止后迟到消息
  p.hivePost(room,{author:"user",text:"@05 查反例",kind:"directed"});
  p.hiveStop(room,"user");
  const late=p.hivePost(room,{author:"m05",text:"我来了，现在开始",kind:"reply"});
  assert.equal(late.dispatched.length,0,"停止后迟到不派单");
  assert.equal(room.stopped,true);
});
test("并行独立判断：先各自提交再相互可见，提前看不成立",()=>{
  const round=p.parallelRound({id:"pr1",memberIds:["m05","grok"],store:"测试店"});
  assert.equal(p.visibleSubmissions(round,"m05").length,0,"m05 未交前看不到 grok 的");
  p.roundSubmit(round,"grok","公开反例三条（虚构）");
  assert.equal(p.visibleSubmissions(round,"m05").length,0,"m05 自己未交仍不可见");
  p.roundSubmit(round,"m05","本地对照（虚构）");
  assert.equal(p.visibleSubmissions(round,"m05").length,1,"交出后可互看");
  assert.equal(p.visibleSubmissions(round,"grok").length,1);
});
test("认领并发只接受一份有效变更；执行人不得自审；抢先回复者不自动成主审",()=>{
  const task=p.hiveTask({id:"t1",assignee:null,reviewer:"m03",version:0,store:"测试店",deliverable:"反例清单"});
  const first=p.hiveClaim(task,"m05",0);
  assert.equal(first.ok,true);
  const second=p.hiveClaim(task,"grok",0);
  assert.equal(second.ok,false,"版本过期认领拒绝");
  assert.equal(task.assignee,"m05");
  // 锐利反例：管理性回收后 assignee 为空，「已被认领」不再兜底——此时只有版本检查能挡住过期认领
  task.assignee=null; task.version++;
  const stale=p.hiveClaim(task,"grok",0);
  assert.equal(stale.ok,false,"回收后过期版本认领必须拒绝（版本检查独立承载）");
  const fresh=p.hiveClaim(task,"grok",task.version);
  assert.equal(fresh.ok,true,"按当前版本认领成功");
  // 自审拒绝
  const t2=p.hiveTask({id:"t2",assignee:"m05",reviewer:null,version:0,store:"测试店",deliverable:"x"});
  assert.equal(p.hiveAssignReviewer(t2,"m05").ok,false,"执行人不得自审");
  // 抢先回复不自动成主审
  const t3=p.hiveTask({id:"t3",assignee:"m05",reviewer:null,version:0,store:"测试店",deliverable:"x"});
  p.hiveReply(t3,"grok","我先说一句");
  assert.equal(t3.reviewer,null,"抢先回复不占有主审位");
});
test("超时只影响未交人，已交者成果保留",()=>{
  const round=p.parallelRound({id:"pr2",memberIds:["m05","grok","m01"],store:"测试店"});
  p.roundSubmit(round,"m05","已交（虚构）");
  const r=p.roundTimeout(round,["m05","grok","m01"].filter(id=>id!=="m05"));
  assert.equal(r.expired.sort().join(),["grok","m01"].sort().join());
  assert.equal(round.submissions["m05"].text,"已交（虚构）");
  assert.equal(round.state,"closed");
});
test("跨店资料、未授权上下文、已撤回任务不能继续流转",()=>{
  const task=p.hiveTask({id:"t4",assignee:"m05",reviewer:"m03",version:1,store:"测试店A",deliverable:"x"});
  assert.equal(p.hiveForward(task,{targetStore:"测试店B"}).ok,false,"跨店流转拒绝");
  p.hiveWithdraw(task,"user");
  const room2=p.hiveRoom({id:"r2",members,store:"测试店A"});
  room2.tasks.push(task);
  assert.equal(p.hivePost(room2,{author:"m05",text:"继续 t4",kind:"reply",taskId:"t4"}).dispatched.length,0);
  assert.equal(p.hiveDeliver(task,"m05","成果").ok,false,"撤回后交付拒绝");
});
test("断线恢复：重启后 working 任务标待核实不重复执行，已 done 不重复派单",()=>{
  const persisted={tasks:[
    {id:"t5",assignee:"m05",reviewer:"m03",version:2,state:"working",store:"测试店",deliverable:"x"},
    {id:"t6",assignee:"m01",reviewer:"m03",version:1,state:"done",store:"测试店",deliverable:"y"},
  ],rounds:[]};
  const restored=p.restoreHive(persisted);
  const t5=restored.tasks.find(t=>t.id==="t5");
  assert.equal(t5.state,"needs-check","中断任务转待核实而非重跑");
  const t6=restored.tasks.find(t=>t.id==="t6");
  assert.equal(t6.state,"done");
  assert.equal(restored.redispatch.length,0,"恢复不产生任何重复派单");
});
test("互问挂父任务：05 问 Grok 追出处，回应挂到父任务链",()=>{
  const parent=p.hiveTask({id:"t7",assignee:"m05",reviewer:"m03",version:1,store:"测试店",deliverable:"选题"});
  const q=p.hiveAsk(parent,"m05","grok","这条趋势的原始出处？");
  assert.equal(q.parentId,"t7");
  assert.equal(q.state,"queued");
  const ans=p.hiveAnswer(q,"grok","出处 example.com（虚构）");
  assert.equal(ans.ok,true);
  assert.equal(q.state,"answered");
  // 非被问者不能代答
  const q2=p.hiveAsk(parent,"m05","grok","第二问");
  assert.equal(p.hiveAnswer(q2,"m01","抢答").ok,false,"非被问者代答拒绝");
});
