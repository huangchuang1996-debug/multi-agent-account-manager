import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-hive";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const { hiveTask, hiveClaim, hiveWithdraw, taskDigest, taskDetail, hiveReassign, roomInbox, hiveInterrupt } = p;

function task(over={}){ return hiveTask({ id:"T1", assignee:null, reviewer:"m03", version:0, store:"A", deliverable:"拆解报告", ...over }); }

test("dsh#224 任务清单只见进度不见细节：digest 无交付细节，detail 仅执行人可见",()=>{
  const t=task(); hiveClaim(t,"m05",0);
  t.detail="竞品A团购价19.9成本结构拆解明细";
  const digest=taskDigest(t);
  assert.match(digest,/T1/); assert.match(digest,/已认领|in-progress|claimed/);
  assert.ok(!digest.includes("成本结构拆解明细"),"清单视图不得含细节");
  assert.equal(taskDetail(t,"m05"),"竞品A团购价19.9成本结构拆解明细");
  assert.equal(taskDetail(t,"m04"),null,"非执行人不得取细节");
});

test("dsh#259 人人放过的事项只改派一次：第二次无人认领后挂起等人，不循环改派",()=>{
  const t=task();
  t.assignee="m05"; hiveWithdraw(t,"m05");
  const r1=hiveReassign(t,["m02","m04","m07"]);
  assert.equal(r1.ok,true); assert.equal(t.assignee,"m02"); assert.equal(t.reassignCount,1);
  hiveWithdraw(t,"m02");
  const r2=hiveReassign(t,["m04","m07"]);
  assert.equal(r2.ok,false,"已改派过一次，不再自动循环");
  assert.match(r2.reason,/挂起|待主理人|suspended/);
  assert.equal(t.assignee,null);
  assert.equal(t.suspended,true);
});

test("dsh#205 host中断原子性：未完成的写入只损失自身，已完成步骤不回滚",()=>{
  const inbox=roomInbox();
  hiveInterrupt(inbox,{taskId:"T1",memberId:"m05",steps:[
    {name:"读数",done:true,result:"已读1286.5"},
    {name:"拆解",done:false,result:null},
  ]});
  const view=inbox.tasks.get("T1");
  assert.equal(view.steps[0].result,"已读1286.5","已完成步骤保留");
  assert.equal(view.steps[1],undefined,"中断时未完成步骤不残留半成品");
  assert.equal(view.interrupted,true);
});

test("dsh#242 等待他人时被给予替代事项：等待者收到可做的下一件事而非空转",()=>{
  const inbox=roomInbox();
  inbox.waiting={m04:{reason:"等m05交付",since:1}};
  inbox.backlog=[{id:"T9",title:"复核上周复盘",assignee:null}];
  assert.ok(typeof inbox.nextFor==="function","须提供nextFor");
  const n=inbox.nextFor("m04");
  assert.equal(n&&n.id,"T9","等待者获 backlog 第一项");
  assert.equal(inbox.backlog.length,0,"提供后即出列");
});
