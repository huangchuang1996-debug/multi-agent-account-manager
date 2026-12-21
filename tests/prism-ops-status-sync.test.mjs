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

test("pending 判定:未同步过或与基线不一致时为真,收敛后为假",()=>{
  const b=board([fact()]);
  assert.equal(opsStatusPending({entries:b.entries,receipts:[],synced:{revision:0,channel:"c",data:b,at:1,automatic:true}}),false);
  assert.equal(opsStatusPending({entries:[fact({state:"sealed"})],receipts:[],synced:{revision:0,channel:"c",data:b,at:1,automatic:true}}),true);
  assert.equal(opsStatusPending({entries:[],receipts:[]}),true);
});
