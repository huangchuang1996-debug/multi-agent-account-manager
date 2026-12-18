import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const b=await build({stdin:{contents:'export * from "./src/prism-project-sync"; export {portfolio} from "./src/prism-portfolio";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(b.outputFiles[0].contents).toString("base64"));
const board=(ids="",edges=[])=>({projects:[...ids].map(id=>({id,title:"项目"+id,goal:"完成",groups:[id],orders:[id+"1",id+"2"],updated:1,archived:false})),dependencies:edges});
const clone=structuredClone;
test("三方合并只合并独立改动，拒绝同项目分叉、跨项目抢占和缺失旧项目",()=>{
  const base=board("ab"),here=board("abc",[["a2","a1"]]),there=board("abd");
  there.projects[1].archived=true;
  const merged=p.mergeProjects(base,here,there);
  assert.equal(merged.projects.length,4);
  assert.ok(merged.projects[1].archived);
  assert.deepEqual(merged.dependencies,here.dependencies);
  const collision=clone(there);
  collision.projects[0].title="异端改名";
  assert.throws(()=>p.mergeProjects(base,here,collision),/均有修改/);
  const stolen=clone(there);stolen.projects[2].orders.push("c2");
  assert.throws(()=>p.mergeProjects(base,here,stolen),/同一工单/);
  assert.throws(()=>p.mergeProjects(base,here,board("a")),/历史项目缺失/);
});

function local(){
  const notices=[];
  const state={localDeviceId:"one",settings:{teamModeEnabled:false},groupChats:[],accounts:[],workOrders:[]};
  let active=state;
  const ls=new Map();
  globalThis.localStorage={getItem:k=>ls.get(k)??null,setItem:(k,v)=>ls.set(k,v)};
  globalThis.document={querySelector:()=>null};
  const key=s=>JSON.stringify(["prism.projects.v2",s.localDeviceId,null]);
  const read=()=>JSON.parse(ls.get(key(state)));
  const write=data=>ls.set(key(state),JSON.stringify(data));
  write({...board("a",[["a2","a1"]]),maintenance:["local"]});
  let remote={data:board("b"),revision:6,channel:"admin"};
  const calls=[];
  const invoke=async(name,{owner,upload})=>{
    calls.push([name,owner,upload]);
    if(!upload)return clone(remote);
    assert.equal(upload.revision,remote.revision);
    remote=clone({...upload,revision:upload.revision+1});
    return {channel:remote.channel,revision:remote.revision};
  };
  const run=(custom=invoke)=>p.syncProjects({invoke:custom,getState:()=>active,notice:t=>notices.push(t)},state,key,read,true);
  return {state,run,invoke,notices,calls,read,write,swap:()=>active={...state,localDeviceId:"other"}};
}
test("先读再写再核对，保留本机维护标记，缺失群和工单仅保留关联",async()=>{
  const t=local();await t.run();
  assert.equal(t.calls.length,3);
  assert.equal(t.calls[1][0],"sync_prism_projects");
  assert.equal(t.calls[1][1],"single");
  const sent=t.calls[1][2].data;
  assert.deepEqual(Object.keys(sent).sort(),["dependencies","projects"]);
  assert.deepEqual(t.read().maintenance,["local"]);
  assert.equal(t.read().synced.revision,7);
  assert.equal(p.syncPending(t.read()),false);
  assert.equal(t.read().projects.length,2);
  const html=p.portfolio(t.state,[]);
  assert.match(html,/缺少 1 个群、2 个工单/);
  assert.match(html,/type="hidden" name="orders" value="a2"/);
  await t.run();
  assert.equal(t.calls.length,4);
});
test("换人、中途本机改动、回读不一致及不同云端账号均不可覆盖",async()=>{
  for(const op of ["swap","edit","race","channel"]){
    const t=local();
    if(op==="channel")await t.run();
    const before=t.read();
    let count=0;
    await t.run(async(...args)=>{
      const v=await t.invoke(...args);
      count++;
      if(op==="channel")v.channel="another";
      if(op==="swap")t.swap();
      if(op==="edit"){before.projects[0].title="用户更正";t.write(before)}
      if(op==="race"&&count===3)v.revision++;
      return v;
    });
    assert.deepEqual(t.read(),before);
    if(op!=="race")assert.equal(count,1);
  }
});
