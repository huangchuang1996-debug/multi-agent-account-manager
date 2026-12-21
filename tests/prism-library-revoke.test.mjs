import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const b=await build({stdin:{contents:'export * from "./src/prism-memory"; export * from "./src/prism-library";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(b.outputFiles[0].contents).toString("base64"));
const base={accounts:[],groupChats:[],settings:{teamModeEnabled:true},workOrders:[],localDeviceId:"dev1",externalAgents:[{id:p.DESKTOP_BRAIN,kind:"openai_api",model:"fixture"}],notes:[]};
const data={offline:{schema:"zheguang-offline/v1",date:"2025-10-01",cards:[{id:"1",title:"片头设计",evidence:"片头要点"}]},codex:null};

test("撤权即时生效：管理员降为成员后知识库引用立即关闭，无需重启",async()=>{
  const asAdmin={...base,teamSession:{role:"admin",username:"demo"}};
  await p.loadLibrary(asAdmin,async()=>data,true);
  assert.ok(p.recall(asAdmin,"","offline").length>0,"撤权前管理员可见");
  const revoked={...base,teamSession:{role:"member",username:"demo"}};
  assert.equal(p.recall(revoked,"","offline").length,0,"降为成员立即不可见");
  assert.equal(p.memoryContext(revoked,"查知识库 片头"),undefined,"撤权后检索无上下文");
  assert.equal(p.libraryRows(revoked).length,0,"撤权后清单为空");
});

test("同设备换用户：前一用户已加载内容不向新用户泄漏",async()=>{
  const userA={...base,teamSession:{role:"admin",username:"alpha"}};
  await p.loadLibrary(userA,async()=>data,true);
  assert.ok(p.libraryRows(userA).length>0);
  const userB={...base,teamSession:{role:"admin",username:"beta"}};
  assert.equal(p.libraryRows(userB).length,0,"beta 不得见 alpha 已加载内容");
  assert.equal(p.recall(userB,"","offline").length,0);
});

test("登出（会话失效）后即使设备相同也不可访问",async()=>{
  const userA={...base,teamSession:{role:"admin",username:"alpha"}};
  await p.loadLibrary(userA,async()=>data,true);
  const loggedOut={...base,teamSession:null};
  assert.equal(p.libraryRows(loggedOut).length,0);
  assert.equal(p.recall(loggedOut,"","offline").length,0);
});
