import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const sourceOverride=process.env.PRISM_PROJECT_SYNC_SOURCE_B64?Buffer.from(process.env.PRISM_PROJECT_SYNC_SOURCE_B64,"base64").toString("utf8"):null;
const plugins=sourceOverride?[{name:"c02-in-memory-project-sync",setup(api){
  api.onLoad({filter:/prism-project-sync\.ts$/},()=>({contents:sourceOverride,loader:"ts",resolveDir:process.cwd()+"/src"}));
}}]:[];
const b=await build({stdin:{contents:'export * from "./src/prism-project-sync"; export {portfolio} from "./src/prism-portfolio";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm",plugins});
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
  const resolved=p.mergeProjectsDetailed(base,here,stolen);
  const owners=resolved.board.projects.filter(x=>!x.archived&&x.orders.includes("c2")).map(x=>x.id);
  assert.deepEqual(owners,["d"],"云端已写入的一代保留，离线重复领取释放");
  assert.deepEqual(resolved.releasedClaims,[{order:"c2",project:"c",keptBy:"d"}]);
  assert.throws(()=>p.mergeProjects(base,here,board("a")),/历史项目缺失/);
});

test("撤销优先：离线并发编辑不能恢复已归档项目，方向互换结果一致",()=>{
  const base=board("a");
  const edited=clone(base);edited.projects[0].title="离线继续编辑";
  const withdrawn=clone(base);withdrawn.projects[0].archived=true;
  for(const [here,there] of [[edited,withdrawn],[withdrawn,edited]]){
    const merged=p.mergeProjectsDetailed(base,here,there);
    assert.equal(merged.board.projects[0].archived,true);
    assert.equal(merged.cancelledProjects.length,1);
    assert.equal(merged.releasedClaims.length,0);
  }
  const bothEdited=clone(edited);bothEdited.projects[0].goal="另一端也编辑";
  assert.throws(()=>p.mergeProjects(base,edited,bothEdited),/均有修改/);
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
  const sync=(custom=invoke,delay=20)=>p.syncProjects({invoke:custom,getState:()=>active,notice:t=>notices.push(t)},state,key,read,true,delay);
  return {state,run,sync,key,invoke,notices,calls,read,write,swap:()=>active={...state,localDeviceId:"other"}};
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
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test("断线自动重试：恢复后补齐同步，持久失败有上限，不越过边界",async()=>{
  // 首次取数失败后按节奏重试，网络恢复即完成完整核对。
  const t=local();
  let left=1;
  const flaky=async(...args)=>{if(left-->0){t.calls.push(["sync_prism_projects",...args]);throw Error("offline")}return t.invoke(...args)};
  await t.sync(flaky,10);
  assert.equal(t.calls.length,1);
  await sleep(100);
  assert.equal(t.calls.length,4);
  assert.equal(t.read().synced.revision,7);
  assert.equal(p.syncPending(t.read()),false);
  // 再跑一次只读不写：合并已收敛，不重复派单式写回。
  await t.run();
  assert.equal(t.calls.length,5);
  // 持续断线：初始一次加两次重试即停止，本机数据不被覆盖。
  const dead=local();
  const before=dead.read();
  await dead.sync(async(...args)=>{dead.calls.push(["sync_prism_projects",...args]);throw Error("offline")},10);
  await sleep(150);
  assert.equal(dead.calls.length,3);
  assert.deepEqual(dead.read(),before);
  // 重试期间身份已切换：不再重试、不写回。
  const moved=local();
  const still=async(...args)=>{const v=await moved.invoke(...args);moved.swap();return v};
  await moved.sync(still,10);
  await sleep(60);
  assert.equal(moved.calls.length,1);
});
test("存量重复与缺省字段先归一再比对，合并幂等且不重复携带工单",async()=>{
  // 归一：同项目重复工单/重复依赖/缺省可选字段不应再误判冲突或被服务端拒收。
  const base=board("a",[["a2","a1"]]);
  const there=clone(base);
  const here=clone(base);
  here.projects[0].orders=["a1","a1","a2"];
  here.projects[0].groups=["a","a"];
  here.dependencies=[["a2","a1"],["a2","a1"]];
  delete here.projects[0].archived;
  delete here.projects[0].updated;
  const merged=p.mergeProjects(base,here,there);
  assert.deepEqual(merged.projects[0].orders,["a1","a2"]);
  assert.deepEqual(merged.projects[0].groups,["a"]);
  assert.deepEqual(merged.dependencies,[["a2","a1"]]);
  // 存量跨项目重复领取也先收敛到唯一在用领取者，再进入三方合并。
  const legacy=board("ab");
  legacy.projects[1].orders.push("a1");
  const healed=p.mergeProjects(board(""),legacy,board(""));
  assert.deepEqual(healed.projects.filter(x=>!x.archived&&x.orders.includes("a1")).map(x=>x.id),["a"]);
  // 拍板后两端同一组工单编号：合并不重复、不再变化，下游不重复触发。
  const dispatched=board("ab");
  const again=p.mergeProjects(dispatched,clone(dispatched),clone(dispatched));
  assert.deepEqual(again,dispatched);
  for(const proj of again.projects)assert.equal(new Set(proj.orders).size,proj.orders.length);
  assert.deepEqual(p.mergeProjects(again,again,again),again);
  // 走完整同步：本机归一后与云端一致 → 只读一次，不写版本。
  const t=local();
  const raw=clone(board("b"));
  raw.projects[0].orders=["b1","b1","b2"];
  delete raw.projects[0].archived;
  t.write({...raw,maintenance:[]});
  await t.run();
  assert.equal(t.calls.length,1);
  assert.equal(t.read().synced.revision,6);
  assert.deepEqual(t.read().projects[0].orders,["b1","b2"]);
});
test("归档项目的休眠依赖仅留本机不上线，账号通道变更持续拒绝",async()=>{
  // 归档工单的依赖留在本机、不进上传体，也不能在别的设备丢失本机记录。
  const t=local();
  const data=t.read();
  data.projects.push({id:"z",title:"项目z",goal:"完成",groups:["z"],orders:["z1","z2"],updated:1,archived:true});
  data.dependencies=[["a2","a1"],["z2","z1"]];
  t.write(data);
  await t.run();
  const sent=t.calls[1][2].data;
  assert.deepEqual(sent.dependencies,[["a2","a1"]]);
  assert.equal(sent.projects.find(x=>x.id==="z").archived,true);
  assert.deepEqual(t.read().dependencies,[["a2","a1"],["z2","z1"]]);
  // 同一存储位换成另一账号的通道：每次都拒绝且不覆盖本机，而不是只拦一次。
  const keep=t.read();
  await t.run(async(...args)=>{const v=await t.invoke(...args);v.channel="another";return v});
  await t.run(async(...args)=>{const v=await t.invoke(...args);v.channel="another";return v});
  assert.deepEqual(t.read(),keep);
  assert.ok(t.notices.filter(n=>/账号已变更/.test(n)).length>=2);
});
// 对照 sync-server 的 project_sync 契约离线模拟：同一 channel、expectedRevision
// CAS、写成功 revision+1、过期写入冲突。上传体只含 Board，绝不含登录或聊天数据。
function server(initial,channel="admin",revision=0){
  let shelf={data:clone(initial),revision};
  const calls=[];
  const invoke=async(name,{owner,upload})=>{
    assert.equal(name,"sync_prism_projects");
    assert.equal(owner,"single");
    if(!upload){calls.push("get");return clone({...shelf,channel});}
    calls.push("put");
    assert.deepEqual(Object.keys(upload.data).sort(),["dependencies","projects"]);
    if(upload.channel!==channel||upload.revision!==shelf.revision)throw Error("project_conflict");
    shelf={data:clone(upload.data),revision:upload.revision+1};
    return {channel,revision:shelf.revision};
  };
  return {invoke,calls,
    get data(){return shelf.data},get revision(){return shelf.revision},
    write:data=>{shelf={data:clone(data),revision:shelf.revision+1}},
    reset:(data,rev)=>{shelf={data:clone(data),revision:rev}}};
}
test("端到端契约：回执丢失的断线重传不重复写，恢复后收敛",async()=>{
  // 服务端已应用写但 ack 未达：自动重试回读即识别同版本，不再二次 PUT。
  const srv=server(board("b"),"admin",4);
  const t=local();
  let drop=1;
  const wire=async(name,args)=>{
    if(args.upload&&drop){drop--;const r=await srv.invoke(name,args);void r;throw Error("ack lost")}
    return srv.invoke(name,args);
  };
  await t.sync(wire,10);
  await sleep(120);
  assert.deepEqual(srv.calls,["get","put","get"]);
  assert.equal(srv.revision,5);
  assert.equal(t.read().synced.revision,5);
  assert.equal(p.syncPending(t.read()),false);
  // 手动重试路径同样去重：本地有远端没有的 m → 重传写入一次，再点只回读不再写。
  const t2=local();
  t2.write({...board("am",[["a2","a1"]]),maintenance:[]});
  let drop2=1;
  const wire2=async(name,args)=>{
    if(args.upload&&drop2){drop2--;const r=await srv.invoke(name,args);void r;throw Error("ack lost")}
    return srv.invoke(name,args);
  };
  const ctx2={invoke:wire2,getState:()=>t2.state,notice:t=>t2.notices.push(t)};
  await p.syncProjects(ctx2,t2.state,t2.key,t2.read,false,10);
  await p.syncProjects(ctx2,t2.state,t2.key,t2.read,false,10);
  assert.equal(srv.calls.filter(c=>c==="put").length,2);
  assert.equal(srv.revision,6);
  assert.deepEqual(srv.data.projects.map(x=>x.id).sort(),["a","b","m"]);
  assert.equal(t2.read().synced.revision,6);
});
test("端到端契约：另一终端抢先合入时 CAS 拒绝并重试收敛，全板无重复工单",async()=>{
  // A 读后写前，B 完成自己的合入：A 的旧 expectedRevision 被拒，重试按新远端再合并。
  const srv=server(board("b"),"admin",4);
  const t=local();
  let hijack=true;
  const wire=async(name,args)=>{
    const r=await srv.invoke(name,args);
    if(!args.upload&&hijack){hijack=false;srv.write(board("bc"))}
    return r;
  };
  await t.sync(wire,10);
  await sleep(150);
  assert.deepEqual(srv.calls,["get","put","get","put","get"]);
  assert.equal(srv.revision,6);
  assert.deepEqual(srv.data.projects.map(x=>x.id).sort(),["a","b","c"]);
  const all=srv.data.projects.filter(x=>!x.archived).flatMap(x=>x.orders);
  assert.equal(new Set(all).size,all.length);
  assert.equal(t.read().synced.revision,6);
  assert.equal(t.read().projects.length,3);
  // 收敛后的同态再合并不产生新版本：拍板生成的工单编号不被重复携带。
  await t.sync(srv.invoke,10);
  assert.deepEqual(srv.calls.slice(5),["get"]);
  assert.equal(srv.revision,6);
});
test("端到端契约：同单两端离线领取时仅保留云端先写一代",async()=>{
  const srv=server(board("b"),"admin",4);
  const t=local();
  let hijack=true;
  const wire=async(name,args)=>{
    const r=await srv.invoke(name,args);
    if(!args.upload&&hijack){
      hijack=false;
      const other=board("bc");
      other.projects[1].orders.push("a1");
      srv.write(other);
    }
    return r;
  };
  await t.sync(wire,10);
  await sleep(150);
  assert.equal(srv.revision,6);
  const active=srv.data.projects.filter(x=>!x.archived);
  const all=active.flatMap(x=>x.orders);
  assert.equal(new Set(all).size,all.length,"全板同一工单只有一个在用领取者");
  assert.deepEqual(active.filter(x=>x.orders.includes("a1")).map(x=>x.id),["c"]);
  assert.deepEqual(srv.data.projects.find(x=>x.id==="a").orders,["a2"]);
  assert.equal(t.read().synced.revision,6);
  assert.equal(p.syncPending(t.read()),false);
});
test("端到端契约：云端版本回退持续拒绝，超页规模板单次全量合并不漏项",async()=>{
  const srv=server(board("b"),"admin",4);
  const t=local();
  await t.sync(srv.invoke,10);
  assert.equal(t.read().synced.revision,5);
  // 同一工作区 revision 变小（回退/串号）：每次显式调用均拒绝，不写本机、不上行；
  // 本机已与上个版本收敛 → 后台重试按 syncPending 判定无事可补而静默跳过。
  srv.reset(board("q"),2);
  const keep=t.read();
  await t.sync(srv.invoke,10);
  await t.sync(srv.invoke,10);
  await sleep(100);
  assert.deepEqual(t.read(),keep);
  assert.deepEqual(srv.calls,["get","put","get","get","get"]);
  assert.equal(t.notices.filter(n=>/版本回退/.test(n)).length,2);
  // 超出常规分页规模的全板：一次读取即返回全部，合并与回写不截断。
  const big={projects:[...Array(150)].map((_,i)=>({id:"x"+i,title:"项目x"+i,goal:"完成",groups:["x"+i],orders:["x"+i+"1"],updated:1,archived:false})),dependencies:[]};
  const srv2=server(big,"admin",9);
  const t2=local();
  await t2.sync(srv2.invoke,10);
  assert.equal(t2.read().projects.length,151);
  assert.equal(srv2.data.projects.length,151);
  assert.equal(srv2.revision,10);
  assert.deepEqual(srv2.calls,["get","put","get"]);
});
