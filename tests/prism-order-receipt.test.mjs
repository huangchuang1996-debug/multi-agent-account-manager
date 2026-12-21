import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {build} from "esbuild";

// Exercise the actual receipt handler with an in-memory invoke and no desktop startup.
const main=readFileSync("src/main.ts","utf8");
const receipt=main.slice(main.indexOf("async function prismCreateWorkOrder("),main.indexOf("function currentProvider("));
const group=main.slice(main.indexOf("dispatchToGroup: async ("),main.indexOf("newChat: () => { changeDesktopTab"));
const bundle=await build({stdin:{contents:`
  import {teamPerms,prismOwnerKey} from "./src/prism-ui";
  export {managedOrder} from "./src/prism-plan";
  export {maintenance} from "./src/prism-portfolio";
  export {recentRoot} from "./src/prism-chat";
  const t=(msg,arg)=>msg.replace("{0}",arg);
  const sameAccountKey=(a,b)=>a.providerId===b.providerId&&a.uuid===b.uuid;
  export function setup(initial,invoke){
    let snapshot=initial;
    const notices=[];
    const showInlineNotice=msg=>notices.push(msg);
    ${receipt}
    return {run:prismCreateWorkOrder,notices,swap:s=>snapshot=s,read:()=>snapshot};
  }
`,loader:"ts",resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
globalThis.document={documentElement:{},querySelectorAll:()=>[]};
globalThis.localStorage={getItem:()=>null};
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const state=()=>({localDeviceId:"sim",groupChats:[],settings:{teamModeEnabled:true},
  teamSession:{username:"demo",role:"admin",positions:[],projectIds:["g"]},workOrders:[]});
const direct={title:"脚本",content:"写一版脚本",sourceKind:"direct",rootMsgId:"u",groupId:null,account:{providerId:"muse",uuid:"sample"}};
const args={...direct,groupId:"g",sourceKind:"group",account:null,schedule:{}};
const order=(source=args)=>({...source,id:"order",status:"pending"});

test("仅唯一新增用户消息可以关联工单，三个发送入口均用本轮原消息编号",async()=>{
  const user=id=>({role:"user",id});
  assert.equal(p.recentRoot([user("old")],[user("old"),user("new")]),"new");
  assert.equal(p.recentRoot([],[user("one"),user("two")]),"");
  assert.equal((main.match(/rootMsgId: rootId,/g)??[]).length,3);
  assert.match(group,/rootId=recentRoot\(prior,result.groupChats/);
  assert.doesNotMatch(group,/已派活，工单已生成|reverse\(\)/);
  let calls=0;
  const x=p.setup(state(),()=>{calls++;});
  await x.run({...direct,rootMsgId:""});
  assert.equal(calls,0);
  assert.match(x.notices[0],/未确认原消息编号/);
});
test("后端回执必须匹配当前用户、范围、正文和根消息，成功前不宣称已生成",async()=>{
  const s=state();
  let done;
  const x=p.setup(s,(cmd,data)=>{
    assert.equal(cmd,"create_work_order");
    assert.equal(data.rootMsgId,"u");
    return new Promise(resolve=>{done=resolve;});
  });
  const pending=x.run(args);
  assert.equal(x.notices.length,0);
  done({...s,workOrders:[order()]});
  await pending;
  assert.match(x.notices[0],/工单已生成并回读/);
  assert.deepEqual(x.read().workOrders,[order()]);
  for(const other of [{rootMsgId:null},{groupId:"other"},{status:"done"},{content:"另一条"}]){
    const bad=p.setup(s,async()=>({...s,workOrders:[{...order(),...other}]}));
    await bad.run(args);
    assert.match(bad.notices[0],/未读回/);
    assert.deepEqual(bad.read().workOrders,[]);
  }
  const other=p.setup(s,async()=>({...s,workOrders:[order({...direct,account:{...direct.account,uuid:"other"}})]}));
  await other.run(direct);
  assert.match(other.notices[0],/未读回/);
});
test("单聊重用已有工单不误报新建，失败仅提示核对，不触发消息重发",async()=>{
  const prior=order({...direct,rootMsgId:"old"});
  const s={...state(),workOrders:[prior]};
  const reused=p.setup(s,async()=>s);
  await reused.run(direct);
  assert.match(reused.notices[0],/未重复建单/);
  const calls=[];
  const failed=p.setup(s,async cmd=>{calls.push(cmd);throw Error("模拟权限拒绝，内部标签");});
  await failed.run(direct);
  assert.deepEqual(calls,["create_work_order"]);
  assert.match(failed.notices[0],/消息已发送.*工单创建失败.*勿重复发送/);
  assert.doesNotMatch(failed.notices[0],/内部标签/);
});
test("切换身份后丢弃旧回执，保留新窗口的草稿和工作单",async()=>{
  const s=state(),other={...state(),teamSession:{...s.teamSession,username:"other"}};
  let done;
  const x=p.setup(s,()=>new Promise(resolve=>{done=resolve;}));
  const pending=x.run(args);
  x.swap(other);
  done({...s,workOrders:[order()]});
  await pending;
  assert.equal(x.read(),other);
  assert.deepEqual(x.notices,[]);
});
test("四代维护会话保留在历史，排除营业统计，明确排期的交付单仍保留",()=>{
  const s=state();
  s.workOrders=["折光四代 · 资料核验","02 经营巡检 第四版\n汇总已有报表"].map((content,i)=>({
    id:"m"+i,title:content.split("\n")[0],content,status:"done",sourceKind:"direct"
  }));
  assert.ok(s.workOrders.every(o=>!p.managedOrder(o)));
  assert.match(p.maintenance(s),/资料核验/);
  assert.match(p.maintenance(s),/02 经营巡检 第四版/);
  for(const row of s.workOrders){
    assert.ok(p.managedOrder({...row,schedule:{}}));
    assert.ok(p.managedOrder({...row,title:"活动",content:"请参考"+row.content}));
  }
});
