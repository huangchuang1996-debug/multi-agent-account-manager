import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// 调用者级契约：真实 bindOpsSchedule 消费 prism_ops_report 只读投影，
// 再经注册命令 sync_prism_ops_status 做 CAS 同步。fake 只在 invoke 边界，
// 不替换被测的投影摄入、去重、归并、重试或本机保存逻辑。
const realSetTimeout=globalThis.setTimeout;
globalThis.setTimeout=(cb,ms,...args)=>realSetTimeout(cb,Math.min(typeof ms==="number"?ms:0,5),...args);

class FakeEl{
  constructor(tag){
    this.tagName=tag.toUpperCase();
    this.children=[];
    this.hidden=false;
    this.disabled=false;
    this.isConnected=true;
    this.textContent="";
    this.className="";
    this.dataset={};
    this.parent=null;
  }
  set innerHTML(v){
    this.children=[];
    if(v.includes("<span"))this.appendChild(new FakeEl("span"));
    if(v.includes("<button"))this.appendChild(new FakeEl("button"));
  }
  get innerHTML(){return ""}
  appendChild(x){x.parent=this;this.children.push(x);return x}
  remove(){
    this.isConnected=false;
    if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);
  }
  querySelector(sel){
    const walk=x=>{
      for(const c of x.children){
        if(c.tagName.toLowerCase()===sel)return c;
        const hit=walk(c);
        if(hit)return hit;
      }
      return null;
    };
    return walk(this);
  }
}

const opsNode=new FakeEl("section");
globalThis.document={
  querySelector:sel=>sel==="[data-ops-schedule]"?opsNode:null,
  createElement:tag=>new FakeEl(tag),
};
const store=new Map();
globalThis.localStorage={
  getItem:k=>store.has(k)?store.get(k):null,
  setItem:(k,v)=>store.set(k,String(v)),
  removeItem:k=>store.delete(k),
};

const bundle=await build({
  stdin:{contents:'export * from "./src/prism-ops-status-sync"; export {bindOpsSchedule} from "./src/prism-ops-schedule";',resolveDir:process.cwd()},
  bundle:true,write:false,platform:"node",format:"esm",
  external:["@tauri-apps/api/core","@tauri-apps/api/*"],
});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const snap=()=>({
  localDeviceId:"mac-test",
  settings:{teamModeEnabled:false,webdav:{provider:"self_hosted",url:"https://sync.invalid",authToken:"tok",syncPassphrase:"passphrase"}},
  teamSession:null,
});
function fakeSyncServer(){
  const state={channel:"c".repeat(64),revision:0,data:{entries:[],receipts:[]},calls:[]};
  const invoke=async(cmd,{owner,upload})=>{
    state.calls.push(upload?"put":"get");
    assert.equal(cmd,p.OPS_STATUS_SYNC_COMMAND);
    assert.equal(owner,"single");
    if(!upload)return structuredClone({revision:state.revision,channel:state.channel,data:state.data});
    assert.equal(upload.channel,state.channel,"通道不匹配应被服务端拒绝");
    assert.equal(upload.revision,state.revision,"CAS expectedRevision 不匹配应被拒绝");
    state.data=structuredClone(upload.data);
    state.revision+=1;
    return {channel:state.channel,revision:state.revision};
  };
  return {state,invoke};
}
function makeCtx(state,report,server,wrapSync){
  const notices=[];
  const ctx={
    invoke:async(cmd,args)=>{
      if(cmd==="prism_ops_report")return structuredClone(typeof report==="function"?report():report);
      if(cmd===p.OPS_STATUS_SYNC_COMMAND)return wrapSync?wrapSync(cmd,args):server.invoke(cmd,args);
      throw Error("unexpected command "+cmd);
    },
    getState:()=>state,
    notice:t=>notices.push(t),
    rerender:()=>{},
  };
  return {ctx,notices};
}
async function waitFor(check,message){
  for(let i=0;i<160;i++){
    if(check())return;
    await new Promise(resolve=>setTimeout(resolve,4));
  }
  throw Error(message||"等待超时");
}
function readShelf(state){
  const raw=store.get(p.opsStatusStorageKey(state));
  return raw?JSON.parse(raw):{entries:[],receipts:[]};
}
const row=(over={})=>({
  storeId:"S1",platform:"抖音来客",capability:"collection",loginGroup:"S1",
  executor:"02",generation:3,status:"active",submissionUnknown:false,inFlightTask:"",updatedAtMs:200,...over,
});

test("生产调用者:只读投影乱序重复归一,经注册命令 CAS 同步且不传控制/敏感字段",async()=>{
  store.clear();
  const server=fakeSyncServer();
  const state=snap();
  const a=row();
  const b=row({platform:"美团经营宝",executor:"windows",generation:2,status:"handover",submissionUnknown:true,inFlightTask:"OPS-X",updatedAtMs:100});
  const report={enabled:true,summary:"ok",takeovers:[b,a,{...a}]};
  const {ctx}=makeCtx(state,report,server);
  p.bindOpsSchedule(ctx);
  await waitFor(()=>readShelf(state).synced?.revision===1,"首轮同步未完成");
  assert.equal(server.state.data.entries.length,2,"完全重复投影只保留一条");
  assert.equal(server.state.calls.filter(x=>x==="put").length,1);
  assert.equal(server.state.data.entries.filter(e=>e.key==="S1|抖音来客|collection").length,1);
  assert.deepEqual(server.state.data.entries.map(e=>e.key).sort(),["S1|抖音来客|collection","S1|美团经营宝|collection"].sort());
  assert.equal(server.state.data.entries.find(e=>e.key==="S1|美团经营宝|collection").submissionUnknown,true);
  const wire=JSON.stringify(server.state.data);
  for(const bad of["loginGroup","leaseUntilMs","healthProbeStreak","token","cookie","customer","trigger","dispatch","collectNow"])
    assert.equal(wire.includes(bad),false,"同步事实不得携带 "+bad);
  assert.equal(wire.includes("OPS-X"),true,"在途任务号属于脱敏执行状态");
  assert.equal(p.opsStatusPending(readShelf(state)),false);
  assert.equal(readShelf(state).entries.length,2);
});

test("生产调用者:断线重放和 ack 丢失均不双写,重读结果按 generation/at 投影",async()=>{
  store.clear();
  const server=fakeSyncServer();
  const state=snap();
  const first=row();
  let current={enabled:true,summary:"ok",takeovers:[first]};
  let offlineFirstGet=true;
  let dropNextAck=false;
  const attempts=[];
  const wrapped=async(cmd,args)=>{
    attempts.push(args.upload?"put":"get");
    if(!args.upload&&offlineFirstGet){
      offlineFirstGet=false;
      throw Error("network disconnected before write");
    }
    if(args.upload&&dropNextAck){
      dropNextAck=false;
      await server.invoke(cmd,args);
      throw Error("network ack lost after write");
    }
    return server.invoke(cmd,args);
  };
  const {ctx}=makeCtx(state,()=>current,server,wrapped);
  p.bindOpsSchedule(ctx);
  await waitFor(()=>readShelf(state).synced?.revision===1,"断线重试未完成");
  assert.equal(server.state.calls.filter(x=>x==="put").length,1,"写入前断线重试只能补写一次");
  assert.deepEqual(attempts,["get","get","put","get"],"首次 GET 断开后自动重读再 CAS 写入");

  current={enabled:true,summary:"ok",takeovers:[{...first,status:"submitted",inFlightTask:"OPS-2",updatedAtMs:300}]};
  dropNextAck=true;
  p.bindOpsSchedule(ctx);
  await waitFor(()=>readShelf(state).synced?.revision===2,"ack 丢失后的重读收敛未完成");
  assert.equal(server.state.revision,2,"ack 丢失重放不得产生第三个版本");
  assert.equal(server.state.calls.filter(x=>x==="put").length,2,"两个不同版本各只写入一次");
  assert.deepEqual(attempts,["get","get","put","get","get","put","get"],"ack 丢失后重读识别已应用版本,不再 PUT");
  assert.equal(server.state.data.entries.length,2,"同 key 同代次两个真实观测槽保留");
  const unit=p.projectOpsStatus(server.state.data)[0];
  assert.equal(unit.state,"submitted");
  assert.equal(unit.at,300);
  assert.equal(unit.inFlight,"OPS-2");
  assert.equal(p.opsStatusPending(readShelf(state)),false);
});

test("生产调用者:缺平台或缺真实观测时间的投影行不伪造事实,空板也不上传",async()=>{
  store.clear();
  const server=fakeSyncServer();
  const state=snap();
  const missingAt=row();
  delete missingAt.updatedAtMs;
  const missingPlatform=row({updatedAtMs:300});
  delete missingPlatform.platform;
  const report={enabled:true,summary:"ok",takeovers:[missingAt,missingPlatform]};
  const {ctx}=makeCtx(state,report,server);
  p.bindOpsSchedule(ctx);
  await waitFor(()=>readShelf(state).synced?.revision===0,"空板首轮回读未完成");
  assert.equal(readShelf(state).entries.length,0,"缺必填投影字段不得补时间或补平台");
  assert.equal(server.state.calls.filter(x=>x==="put").length,0,"空板与远端相同不得写入");
  assert.deepEqual(server.state.calls,["get"]);
  assert.equal(p.opsStatusView(readShelf(state)).units.length,0);
});
