import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const b=await build({stdin:{contents:'export * from "./src/prism-ops-status-sync";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm",external:["@tauri-apps/api/core"]});
const p=await import("data:text/javascript;base64,"+Buffer.from(b.outputFiles[0].contents).toString("base64"));
const store=new Map();
globalThis.localStorage={getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v))};
globalThis.document={querySelector:()=>null};
const {normalizeStatus,mergeOpsStatus,opsStatusPending,projectOpsStatus,opsSyncState,opsStatusView,syncOpsStatus}=p;

const KEY="st|抖音来客|collection";
const fact=(o={})=>({key:KEY,generation:1,state:"active",at:100,...o});
const receipt=(id,at=100,o={})=>({receiptId:id,orderId:"o1",at,...o});
const board=(entries=[],receipts=[])=>({entries,receipts});
const snap={settings:{teamModeEnabled:true},teamSession:{username:"u1",role:"admin"}};
const notices=[];
let invokeImpl=async()=>{throw Error("no server")};
const ctx={invoke:(cmd,args)=>invokeImpl(cmd,args),getState:()=>snap,notice:t=>notices.push(t),rerender:()=>{}};

// 模拟 sync_prism_projects 同构 CAS 服务端:{owner,upload}→{revision,channel[,data]}
function fakeServer(initial=board()){
  const calls=[];const state={channel:"team:u1",revision:0,data:initial};
  const invoke=async(cmd,{owner,upload})=>{
    calls.push(upload?"put":"get");
    assert.equal(cmd,"sync_prism_ops_status");
    if(!upload)return {revision:state.revision,channel:state.channel,data:structuredClone(state.data)};
    assert.equal(upload.channel,state.channel,"通道不匹配应被服务端拒绝");
    if(upload.revision!==state.revision)throw Error("revision conflict");
    state.data=structuredClone(upload.data);state.revision+=1;
    return {channel:state.channel,revision:state.revision};
  };
  return{state,calls,invoke};
}
const shelfKey="prism.ops-status.test";
const read=()=>{const raw=localStorage.getItem(shelfKey);return raw?JSON.parse(raw):{entries:[],receipts:[]}};
const sync=(srv,automatic=false)=>syncOpsStatus(ctx,snap,()=>shelfKey,read,automatic,"sync_prism_ops_status",10,2);

test("同一批次同店不同平台:重连后按 store|platform|capability 各自保留不串项",async()=>{
  const a=fact({key:"st|抖音来客|collection",generation:2,batch:"b1"});
  const b=fact({key:"st|美团|collection",generation:1,batch:"b1"});
  const srv=fakeServer();invokeImpl=srv.invoke;
  // 五店机先报两条,断线期间 Mac 侧已有一条美团状态
  localStorage.setItem(shelfKey,JSON.stringify({entries:[a,b],receipts:[]}));
  await sync(srv);
  const v=opsStatusView(read());
  assert.equal(v.units.length,2);
  assert.deepEqual(v.units.map(u=>u.key).sort(),["st|抖音来客|collection","st|美团|collection"]);
  // 远端视角同样两条,平台维度不塌缩
  assert.equal(srv.state.data.entries.length,2);
});

test("同品牌不同门店:键含 storeId,同品牌门店互不覆盖",async()=>{
  const e1=fact({key:"s1|抖音来客|collection",generation:3,state:"sealed",at:50});
  const e2=fact({key:"s2|抖音来客|collection",generation:1,state:"active",at:60});
  const merged=mergeOpsStatus(board(),board([e1]),board([e2]));
  assert.equal(merged.entries.length,2);
  const proj=projectOpsStatus(merged);
  assert.equal(proj.find(u=>u.key==="s1|抖音来客|collection").generation,3);
  assert.equal(proj.find(u=>u.key==="s2|抖音来客|collection").generation,1);
});

test("旧代次迟到:低 generation 迟到事实不覆盖高代次投影",async()=>{
  const newGen=fact({generation:5,state:"sealed",at:500});
  const stale=fact({generation:3,state:"active",at:900}); // 迟到但 at 更大
  const merged=mergeOpsStatus(board(),board([newGen]),board([stale]));
  assert.equal(merged.entries.length,2,"两代事实都保留");
  const proj=projectOpsStatus(merged);
  assert.equal(proj.length,1);
  assert.equal(proj[0].generation,5,"投影取最高代次而非最大 at");
  assert.equal(proj[0].state,"sealed");
});

test("空缺不填零:缺省字段合并与投影后仍缺省,视图不显示伪造值",async()=>{
  const sparse=fact({batch:undefined,executor:undefined,submissionUnknown:undefined,inFlight:undefined});
  delete sparse.batch;delete sparse.executor;delete sparse.submissionUnknown;delete sparse.inFlight;
  const merged=mergeOpsStatus(board(),board([sparse]),board([]));
  const e=merged.entries[0];
  for(const k of["batch","executor","submissionUnknown","inFlight"])assert.equal(k in e,false,k+" 不得被补默认值");
  const v=opsStatusView({entries:merged.entries,receipts:[]});
  const u=v.units[0];
  assert.equal(u.submissionUnknown,undefined,"视图缺项呈 unknown 而非 false");
  // submissionUnknown:false 是显式值,与缺省可区分
  const explicit=mergeOpsStatus(board(),board([fact({submissionUnknown:false})]),board([]));
  assert.equal(explicit.entries[0].submissionUnknown,false);
});

test("回执重复不触发第二次写入:同 receiptId 重复投递只去重,投影无触发语义",async()=>{
  const r=receipt("h49-o1",200,{key:KEY,generation:2});
  const dup=receipt("h49-o1",200,{key:KEY,generation:2});
  const merged=mergeOpsStatus(board(),board([], [r]),board([], [dup]));
  assert.equal(merged.receipts.length,1,"重复回执合并为一条");
  // 同 receiptId 内容冲突必须拒绝,不静默选边
  assert.throws(()=>mergeOpsStatus(board(),board([],[receipt("x",1,{orderId:"a"})]),board([],[receipt("x",1,{orderId:"b"})])),/不一致/);
  const v=opsStatusView({entries:[],receipts:merged.receipts});
  assert.equal(v.hasReceipt("h49-o1"),true);
  assert.equal(v.hasReceipt("h49-o2"),false);
  // 投影输出不含任何动作触发字段——消费方凭 hasReceipt 自查,模块自身不派发
  const wire=JSON.stringify(merged);
  for(const bad of["trigger","dispatch","action","collectNow","feishu","customer","login","token","cookie","browser","amount","password"])
    assert.equal(wire.includes(bad),false,"投影不得携带 "+bad);
  // 端到端:断线重连后同一回执重传,服务端回执数不增
  const srv=fakeServer();invokeImpl=srv.invoke;
  localStorage.setItem(shelfKey,JSON.stringify({entries:[],receipts:[r]}));
  await sync(srv);
  const n1=srv.state.data.receipts.length;
  // 模拟重连重传:本地再收到同一回执并再次同步
  localStorage.setItem(shelfKey,JSON.stringify({entries:[],receipts:[r,r]}));
  await sync(srv);
  assert.equal(srv.state.data.receipts.length,n1,"重复回执不产生第二条远端记录");
});

test("缺版本/未连接不能显示已同步;同步后显示版本号",async()=>{
  const bare={entries:[],receipts:[]};
  assert.equal(opsSyncState(bare).state,"unknown");
  assert.match(opsSyncState(bare).label,/未连接/);
  // synced 存在但缺 revision/channel/at → 仍 unknown
  assert.equal(opsSyncState({...bare,synced:{revision:"x",channel:"c",at:1,data:board()}}).state,"unknown");
  const srv=fakeServer();invokeImpl=srv.invoke;
  localStorage.setItem(shelfKey,JSON.stringify({entries:[fact()],receipts:[]}));
  await sync(srv);
  const st=opsSyncState(read());
  assert.equal(st.state,"synced");
  assert.match(st.label,/v1/);
});

test("断网重连同批次合并:两端各自新增不冲突事实,并集收敛且幂等",async()=>{
  const srv=fakeServer(board([fact({key:"st|抖音来客|collection",generation:1,state:"active",at:10})]));
  srv.state.revision=1;srv.state.channel="team:u1";
  invokeImpl=srv.invoke;
  const remote1=fact({key:"st|美团|collection",generation:2,state:"submitted",at:20});
  srv.state.data=board([srv.state.data.entries[0],remote1]);
  localStorage.setItem(shelfKey,JSON.stringify({entries:[fact({key:"st|饿了么|collection",generation:1,state:"active",at:15})],receipts:[]}));
  await sync(srv);
  const keys=projectOpsStatus(read()).map(u=>u.key).sort();
  assert.deepEqual(keys,["st|抖音来客|collection","st|美团|collection","st|饿了么|collection"]);
  // 收敛后再次同步只读不写
  const puts=srv.calls.filter(c=>c==="put").length;
  await sync(srv);
  assert.equal(srv.calls.filter(c=>c==="put").length,puts,"收敛后不再上传");
  // 敏感字段即使混入本地记录也到不了上传体
  const dirty={...fact(),token:"abc",cookie:"x",customerName:"张三",amount:99,loginState:"ok"};
  localStorage.setItem(shelfKey,JSON.stringify({entries:[dirty],receipts:[]}));
  await sync(srv);
  const up=srv.calls;
  assert.ok(!JSON.stringify(srv.state.data).includes("张三"),"顾客信息不得上云");
  assert.ok(!JSON.stringify(srv.state.data).includes("abc"),"令牌不得上云");
});


test("乱序到达:同一组脱敏事实在 Mac、Windows、手机端归一结果一致",()=>{
  const rows=[
    fact({key:"st|美团|collection",generation:2,state:"submitted",at:30,executor:"windows"}),
    fact({key:"st|饿了么|collection",generation:1,state:"active",at:20,executor:"mac"}),
    fact({key:"st|抖音来客|collection",generation:3,state:"sealed",at:40,executor:"mobile"}),
  ];
  const forward=normalizeStatus(board(rows));
  const reverse=normalizeStatus(board([...rows].reverse()));
  assert.deepEqual(reverse,forward,"乱序重放不得改变线上板内容或顺序");
  const ids=forward.entries.map(e=>[e.key,e.generation,e.at]);
  assert.deepEqual(ids,[
    ["st|抖音来客|collection",3,40],
    ["st|美团|collection",2,30],
    ["st|饿了么|collection",1,20],
  ],"输出按单元、代次、观测时间 canonical 排序");
});

test("重复去重但同槽异容拒绝:结果不随先到/后到换边",()=>{
  const a=fact({state:"active",at:100});
  assert.equal(normalizeStatus(board([a,{...a}])).entries.length,1,"完全重复状态只留一条");
  const b=fact({state:"sealed",at:100});
  assert.throws(()=>normalizeStatus(board([a,b])),/冲突/);
  assert.throws(()=>normalizeStatus(board([b,a])),/冲突/,"同槽冲突不得由输入顺序决定胜负");
  const r=receipt("same",100,{orderId:"o1"});
  assert.equal(normalizeStatus(board([], [r,{...r}])).receipts.length,1,"完全重复回执只留一条");
  assert.throws(()=>normalizeStatus(board([], [receipt("same",100,{orderId:"o1"}),receipt("same",100,{orderId:"o2"})])),/冲突/);
});

test("缺字段与畸形可选字段保持缺省:对象不被字符串化进上传体",()=>{
  const dirty=fact({
    batch:{secret:"batch-token"},
    executor:{toString:()=>"executor-credential"},
    inFlight:{task:"x"},
    submissionUnknown:"yes",
  });
  const clean=normalizeStatus(board([dirty])).entries[0];
  for(const k of["batch","executor","submissionUnknown","inFlight"])assert.equal(k in clean,false,k+" 不得由畸形值补出");
  const wire=JSON.stringify(clean);
  for(const bad of["batch-token","executor-credential","[object Object]"])assert.equal(wire.includes(bad),false,"不得传播 "+bad);
  const missingEntries=[
    {...fact(),key:undefined},
    {...fact(),generation:undefined},
    {...fact(),state:undefined},
    {...fact(),at:undefined},
  ];
  for(const row of missingEntries)assert.equal(normalizeStatus(board([row])).entries.length,0,"缺必填字段的状态事实必须丢弃");
  assert.equal(normalizeStatus(board([], [{at:1}])).receipts.length,0,"缺 receiptId 的回执必须丢弃");
  assert.equal(normalizeStatus(board([], [{receiptId:"r"}])).receipts.length,0,"缺观测时间的回执必须丢弃");
});

test("Mac、Windows、手机和七云脱敏回读共用同单同版代次,投影只读不触发执行",()=>{
  const executors=["mac","windows","mobile","cloud01","cloud02","cloud03","cloud04","cloud05","cloud10","cloud11"];
  const rows=executors.map((executor,i)=>fact({
    key:"st|抖音来客|collection",
    generation:4,
    state:i===executors.length-1?"sealed":"active",
    at:100+i,
    batch:"order-9",
    executor,
  }));
  const r=receipt("receipt-order-9-gen4",400,{orderId:"order-9",key:"st|抖音来客|collection",generation:4});
  const merged=mergeOpsStatus(board(),board(rows.slice(0,4),[]),board(rows.slice(4),[r]));
  assert.equal(merged.entries.length,rows.length,"各端脱敏事实按观测槽保留");
  const before=structuredClone(merged);
  const unit=projectOpsStatus(merged)[0];
  assert.deepEqual(merged,before,"投影不得改写事实板");
  assert.equal(unit.generation,4);
  assert.equal(unit.state,"sealed","同代次投影取最新观测");
  assert.equal(unit.executor,"cloud11");
  assert.deepEqual(Object.keys(unit).sort(),["at","batch","executor","generation","key","state"].sort(),"投影只含脱敏状态字段");
  const view=opsStatusView({entries:merged.entries,receipts:merged.receipts});
  assert.equal(view.hasReceipt("receipt-order-9-gen4"),true);
  const wire=JSON.stringify({unit,receipts:merged.receipts});
  for(const bad of["trigger","dispatch","action","collectNow","feishu","customer","login","token","cookie","browser","amount","password"])
    assert.equal(wire.includes(bad),false,"跨端投影不得携带 "+bad);
});


test("同单同版乱序:同代次最新观测投影胜出,低代次 replay 不覆盖",()=>{
  const older=fact({generation:4,state:"active",at:100,executor:"windows"});
  const newer=fact({generation:4,state:"sealed",at:160,executor:"windows"});
  const staleGeneration=fact({generation:2,state:"submitted",at:500,executor:"cloud02"});
  const merged=mergeOpsStatus(board(),board([newer]),board([older,staleGeneration]));
  assert.equal(merged.entries.length,3,"乱序观测与低代次 replay 作为事实保留但不胜出");
  const unit=projectOpsStatus(merged)[0];
  assert.equal(unit.generation,4,"generation 先于 at 排序");
  assert.equal(unit.state,"sealed","同代次取最新观测");
  const reverse=mergeOpsStatus(board(),board([older,staleGeneration]),board([newer]));
  assert.deepEqual(projectOpsStatus(reverse),projectOpsStatus(merged),"两端到达顺序互换后投影一致");
});

test("互补缺字段按同一身份合并,显式矛盾仍拒绝",()=>{
  const left=fact({generation:4,at:100,executor:"mac"});
  const right=fact({generation:4,at:100,batch:"order-9",submissionUnknown:false});
  const one=normalizeStatus(board([left,right])).entries;
  assert.equal(one.length,1,"同槽互补字段合成一条事实");
  assert.equal(one[0].executor,"mac");
  assert.equal(one[0].batch,"order-9");
  assert.equal(one[0].submissionUnknown,false,"显式 false 保留,缺省不补值");
  assert.throws(()=>normalizeStatus(board([left,fact({generation:4,at:100,executor:"windows"})])),/冲突/,"executor 显式矛盾不得合并");
  assert.throws(()=>normalizeStatus(board([fact({generation:4,at:100,submissionUnknown:true}),fact({generation:4,at:100,submissionUnknown:false})])),/冲突/,"submissionUnknown 显式矛盾不得合并");
});

test("同 receiptId 跨端重读按同一回执去重,缺字段可由已观测字段补齐",()=>{
  const first=receipt("same-order-gen4",100,{orderId:"order-9",key:KEY,generation:4});
  const reread=receipt("same-order-gen4",140,{orderId:"order-9",key:KEY,generation:4});
  const merged=mergeOpsStatus(board(),board([], [first]),board([], [reread]));
  assert.equal(merged.receipts.length,1,"Mac/Windows/手机重读同一 receiptId 只保留一张回执");
  assert.equal(merged.receipts[0].at,140,"重读取最新观测时间");
  const sparse=receipt("same-order-gen4",130);
  delete sparse.orderId;
  const enriched=mergeOpsStatus(board(),board([], [sparse]),board([], [reread]));
  assert.equal(enriched.receipts.length,1);
  assert.equal(enriched.receipts[0].orderId,"order-9","缺字段从已观测回执补齐,不凭空编造");
  assert.equal(enriched.receipts[0].generation,4);
  assert.throws(()=>mergeOpsStatus(board(),board([], [receipt("same-order-gen4",100,{orderId:"order-8"})]),board([], [reread])),/不一致/,"订单号显式矛盾仍拒绝");
});

test("同步接线:服务端已写但 ack 丢失,自动重试只回读不双写",async()=>{
  const srv=fakeServer();
  const real=srv.invoke;
  const row=fact({generation:6,state:"submitted",at:300});
  const r=receipt("ack-r1",310,{orderId:"order-ack",key:KEY,generation:6});
  localStorage.setItem(shelfKey,JSON.stringify({entries:[row],receipts:[r]}));
  let drop=true;
  invokeImpl=async(cmd,args)=>{
    if(args.upload&&drop){
      drop=false;
      await real(cmd,args);
      throw Error("ack lost");
    }
    return real(cmd,args);
  };
  await sync(srv,true);
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.deepEqual(srv.calls,["get","put","get"],"重试回读识别已应用版本,不重复 PUT");
  assert.equal(srv.state.revision,1);
  assert.equal(srv.state.data.entries.length,1);
  assert.equal(srv.state.data.receipts.filter(x=>x.receiptId==="ack-r1").length,1,"重放不产生第二张回执");
  assert.equal(opsStatusPending(read()),false);
  assert.match(opsSyncState(read()).label,/v1/);
});


test("同步接线:手动同步被等待期变更失效后,排队自动同步补跑不吞变更",async()=>{
  const srv=fakeServer();
  const real=srv.invoke;
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  let fetches=0;
  invokeImpl=async(cmd,args)=>{
    if(!args.upload&&++fetches===1)await gate;
    return real(cmd,args);
  };
  localStorage.removeItem?.(shelfKey);
  localStorage.setItem(shelfKey,JSON.stringify({entries:[],receipts:[]}));
  const row=fact({generation:7,state:"submitted",at:360});
  const manual=sync(srv,false);
  await Promise.resolve();
  localStorage.setItem(shelfKey,JSON.stringify({entries:[row],receipts:[]}));
  void sync(srv,true);
  release();
  await manual;
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(srv.state.revision,1,"前一轮失效不能吞掉排队自动同步");
  assert.equal(srv.state.data.entries.length,1,"等待期新增事实最终上行");
  assert.equal(srv.state.data.entries[0].generation,7);
  assert.deepEqual(srv.calls,["get","get","put","get"],"补跑重新回读后才写入,不用过期快照覆盖");
});

test("pending 判定:未同步过或与基线不一致时为真,收敛后为假",()=>{
  const b=board([fact()]);
  assert.equal(opsStatusPending({entries:b.entries,receipts:[],synced:{revision:0,channel:"c",data:b,at:1,automatic:true}}),false);
  assert.equal(opsStatusPending({entries:[fact({state:"sealed"})],receipts:[],synced:{revision:0,channel:"c",data:b,at:1,automatic:true}}),true);
  assert.equal(opsStatusPending({entries:[],receipts:[]}),true);
});
