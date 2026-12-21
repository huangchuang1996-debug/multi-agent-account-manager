import {build} from "esbuild";
import {test} from "node:test";
import assert from "node:assert/strict";
const bundle = await build({
  stdin: {contents: 'export * from "./src/prism-chat"; export * from "./src/group-timing"; export * from "./src/prism-chat-seat";',resolveDir:process.cwd()},
  bundle:true,write:false,platform:"node",format:"esm"
});
const records = new Map();
globalThis.localStorage = {
  getItem: key => records.get(key) ?? null,
  setItem: (key,value) => records.set(key,value),
  removeItem: key => records.delete(key)
};
globalThis.document = {documentElement:{}, querySelectorAll:() => []};
globalThis.requestAnimationFrame = callback => callback();
const chat = await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const first = {providerId:"fake",uuid:"a"};
const second = {providerId:"fake",uuid:"b"};
const state = {
  accounts:[{...first,authState:"authenticated",createdAtMs:10},second],
  warmAccounts:[first],
  groupChats:[{id:"a",createdAtMs:40,members:[first,second],messages:[]}],
  cueDirectChats:[{providerId:"fake",accountUuid:"a",activeTopicId:"alpha",messages:[]}],
};
test("草稿按操作人、群、席位、单聊话题分离",()=>{
  const key = (s=state, who="team:a", uuid="a") => chat.draftScope(who,"direct",chat.directDraftKey(s,"fake",uuid));
  const next = structuredClone(state);
  next.cueDirectChats[0].activeTopicId = "beta";
  assert.equal(new Set([key(),key(next),key(state,"team:b"),key(state,"team:a","b"),
    chat.draftScope("team:a","group",chat.groupDraftKey(state,"a"))]).size,5);
  assert.notEqual(chat.checkpointKey(key(),"p1"),chat.checkpointKey(key(),"p2"));
  assert.notEqual(chat.checkpointKey(key(),"p1"),chat.checkpointKey(key()));
  const draft = chat.checkpoint("测试",0,2,3,"msg");
  assert.deepEqual(chat.readCheckpoint(draft),{text:"测试",start:0,end:2,files:3,quote:"msg"});
  for (const bad of ["{","{}",chat.checkpoint("测试",0,4,2),chat.checkpoint("测试",0,2,7)]) {
    assert.equal(chat.readCheckpoint(bad),null);
  }
});
test("准备失败允许重新编辑，提交不明阻止重复发送，重开后仍需核对",()=>{
  records.clear();
  const scope = chat.draftScope("one","group","test");
  chat.beginChatSend(scope).finish(false,"","text");
  const send = chat.beginChatSend(scope);
  assert.equal(chat.beginChatSend(scope),null);
  send.dispatch();
  send.finish(false,"","text");
  assert.equal(chat.beginChatSend(scope),null);
  chat.resetEditors();
  assert.equal(chat.beginChatSend(scope),null);
  assert.ok(chat.beginChatSend(scope+"-other"));
  assert.deepEqual([...records.values()],["1"]);
  chat.clearChatTopic(scope);
  assert.ok(chat.beginChatSend(scope));
});
test("成功回执仅移除一致的暂存，迟到回执不覆盖已编辑内容",()=>{
  const scope = "fake3";
  records.set(scope,chat.checkpoint("new",0,0,0));
  const send = chat.beginChatSend(scope);
  send.dispatch();
  send.finish(true,"id","old");
  assert.equal(chat.readCheckpoint(records.get(scope)).text,"new");
  const another = chat.beginChatSend(scope);
  another.dispatch();
  another.finish(true,"id2","new");
  assert.equal(records.has(scope),false);
});
test("单席失败可定位，已成功、回执未知和已有凭证均禁止补发",()=>{
  const failed = {role:"assistant",sender:first,status:"error",task:{userMsgId:"x"}};
  assert.ok(chat.canRetrySeat(failed));
  for (const change of [{status:"done"},{error:"网络超时"},{status:"sending"},{sender:null},
      {task:{submissionUnconfirmed:true}},{task:{dotReceipt:{}}}]) {
    assert.ok(!chat.canRetrySeat({...failed,...change}));
  }
  const u = {role:"user",id:"x"}, v = {role:"user",id:"y"};
  assert.equal(chat.recentRoot([u],[u,v]),"y");
  assert.equal(chat.recentRoot([],[u,v]),"");
  assert.ok(chat.roundHasReplies([u,v,failed],"x"));
  assert.ok(!chat.roundHasReplies([u,v,failed],"y"));
});
test("同一时钟区分反馈、本机回执、首段、已见成员结束，少样本保留原值",()=>{
  let now = 100;
  const meter = chat.createChatMeter(()=>now);
  meter.begin();
  meter.input(15);
  meter.input(18);
  now+=8; meter.feedback();
  now+=110; meter.accept("root");
  const user = {id:"root",role:"user"};
  const reply = {role:"assistant",status:"streaming",content:"ok"};
  now+=230; meter.observe([user,reply]);
  assert.match(meter.text(),/15 \/ 18 ms.*反馈 8 ms.*本机回执 118 ms.*流式 348 ms.*结束 —/);
  now+=20; meter.observe([user,{...reply,status:"done"},{...reply,status:"error"}]);
  assert.match(meter.text(),/结束 —/);
  now+=300; meter.observe([user,{...reply,status:"done"}]);
  assert.match(meter.text(),/结束 668 ms/);
  for (let i=0;i<120;i++) meter.input(i);
  assert.match(meter.text(),/120 次.*P95 113 ms/);
});
test("席位证据不跨账号，不把预热、用户消息或普通回复当作独立验收",()=>{
  const copy = structuredClone(state);
  copy.groupChats[0].messages = [{...first,role:"assistant",sender:second,content:"答复",status:"done",createdAtMs:200},
    {role:"user",sender:first,content:"测试",status:"done",createdAtMs:300}];
  const result = chat.seatEvidence(copy,first,500);
  assert.equal(result.reply,0);
  assert.equal(result.review,0);
  assert.equal(chat.seatEvidence(copy,second,500).reply,200);
  assert.match(chat.renderSeatEvidence(copy,first),/本机页面已预热 · 交付验收未核验/);
});
test("分项登记只由管理员操作，过期标记独立，拒绝敏感内容及未来时间",()=>{
  const now = Date.now();
  const record = {pass:true,ref:"QA-72",at:now};
  assert.equal(chat.verifyStage(record,now).expired,false);
  assert.equal(chat.verifyStage(record,now+7*86400000+1).expired,true);
  for (const ref of ["sk-demo","密钥123","https://test", "123456789012"]) {
    assert.equal(chat.verifyStage({...record,ref},now),null);
  }
  assert.equal(chat.verifyStage(record,now-1),null);
  const copy = {...state,settings:{teamModeEnabled:true}};
  assert.equal(chat.renderSeatEvidence(copy,first),"");
  copy.teamSession = {role:"member",username:"test"};
  assert.doesNotMatch(chat.renderSeatEvidence(copy,first),/pr-seat-form/);
  copy.teamSession.role = "admin";
  assert.match(chat.renderSeatEvidence(copy,first),/pr-seat-form/);
});
test("自动暂存跳过常见敏感字段和本地路径",()=>{
  for (const text of ["token=mock", "口令测试", "https://example.invalid", "demo@example.invalid", "13800000000", "/Users/test"]) {
    assert.equal(chat.privateDraft(text),true);
  }
  assert.equal(chat.privateDraft("周末短视频选题建议"),false);
});

test("找不到远端话题时先核对原件，不重复执行",()=>{
  const msg={status:"error",error:"Some entity was not found: thread not found",role:"assistant",sender:{providerId:"dot",uuid:"demo"}};
  assert.equal(chat.needsReceiptCheck(msg),true);
  assert.equal(chat.canRetrySeat(msg),false);
});

test("Dot 只读原图定位不跨轮，成功缓存后不再显示", () => {
  const user = {role:"user", remoteId:"current-turn", content:"重做一张写实照片"};
  const reply = {role:"assistant", content:"已完成", status:"done"};
  assert.equal(chat.dotImageLookup([user,reply],1),true);
  assert.equal(chat.dotImageLookup([user,{role:"user",content:"新问题"},reply],2),false);
  assert.equal(chat.dotImageLookup([user,reply],0),false);
  assert.equal(chat.dotImageLookup([user,{...reply,status:"streaming"}],1),false);
  assert.equal(chat.dotImageLookup([user,{...reply,media:[{kind:"image",localPath:"a.png"}]}],1),false);
  assert.equal(chat.dotImageLookup([{...reply, remoteId:"id",content:"图片已附"}],0),true);
  assert.equal(chat.dotImageLookup([{...reply, remoteId:"id",content:"四"}],0),false);
  assert.equal(chat.dotImageLookup([{...reply, remoteId:"id",media:[{kind:"image"}]}],0),true);
});
test("Dot 旧版缺定位的超时消息不重发", () => {
  const m = {role:"assistant",status:"error",error:"Dot 已提交，暂未收到回件，请核对原话题，未重发"};
  assert.equal(chat.needsReceiptCheck(m),true);
  assert.equal(chat.dotImageLookup([m],0),false);
  assert.equal(chat.dotImageLookup([{...m,remoteId:"a"}],0),true);
  assert.equal(chat.dotImageLookup([{role:"user",remoteId:"turn~v2_ab-c"},m],1),true);
  assert.equal(chat.dotImageLookup([{...m,remoteId:"a&limit=10"}],0),false);
  assert.equal(chat.dotImageLookup([{...m,remoteId:"dot-room-1"}],0),false);
  assert.equal(chat.dotImageLookup([{...m,remoteId:" / "}],0),false);
});

test("T047 Dot 手动补入只接受用户选择的 PNG/JPEG，并保留手动来源说明",()=>{
  assert.equal(chat.dotManualOriginalAccept({name:"虚拟原图.png",type:"image/png",size:1024}),true);
  assert.equal(chat.dotManualOriginalAccept({name:"虚拟原图.jpg",type:"image/jpeg",size:1024}),true);
  assert.equal(chat.dotManualOriginalAccept({name:"虚拟原图.jpeg",type:"image/jpeg",size:1024}),true);
  assert.equal(chat.dotManualOriginalAccept({name:"说明.txt",type:"text/plain",size:1024}),false);
  assert.equal(chat.dotManualOriginalAccept({name:"伪装.png",type:"text/html",size:1024}),false);
  assert.equal(chat.dotManualOriginalAccept({name:"过大.png",type:"image/png",size:10*1024*1024+1}),false);
  assert.match(chat.dotManualOriginalNote("manual-user-file"),/手动补入/);
  assert.match(chat.dotManualOriginalNote("manual-user-file"),/未重发|不是官方取回/);
  assert.equal(chat.dotManualOriginalNote(""),"");
});
