import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// P1-4 八席证据行为测试：核验登记防伪与五观察口径（虚构数据）
const result=await build({stdin:{contents:'export * from "./src/prism-chat-seat";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const now=Date.now();

test("核验凭证拒绝敏感内容：token/密钥/长数字串/空值一律不登记",()=>{
  const base={at:now-1000,pass:true};
  assert.equal(p.verifyStage({...base,ref:"QA-072"},now)?.pass,true,"正常编号可登记");
  assert.equal(p.verifyStage({...base,ref:"sk-abcd1234"},now),null);
  assert.equal(p.verifyStage({...base,ref:"token xyz"},now),null);
  assert.equal(p.verifyStage({...base,ref:"密钥ABC"},now),null);
  assert.equal(p.verifyStage({...base,ref:"1234567890"},now),null,"10 位以上纯数字拒绝");
  assert.equal(p.verifyStage({...base,ref:""},now),null);
  assert.equal(p.verifyStage({...base,ref:"x".repeat(30)},now),null,"超 24 位拒绝");
});
test("核验时间防伪：未来时间拒绝，超 7 日标过期，非法时间不登记",()=>{
  const ref="QA-1";
  assert.equal(p.verifyStage({at:now+60000,ref,pass:true},now),null,"未来时间拒绝");
  assert.equal(p.verifyStage({at:0,ref,pass:true},now),null);
  assert.equal(p.verifyStage({at:NaN,ref,pass:true},now),null);
  const fresh=p.verifyStage({at:now-86400000,ref,pass:true},now);
  assert.equal(fresh.expired,false,"一日内不算过期");
  const old=p.verifyStage({at:now-8*86400000,ref,pass:true},now);
  assert.equal(old.expired,true,"超 7 日标过期但仍可读");
  assert.equal(p.verifyStage({at:now-1000,ref,pass:"yes"},now),null,"pass 非布尔拒绝");
});
test("复盘观察口径：仅执行人被独立复盘才计数，自审不算",()=>{
  const key={providerId:"muse",uuid:"k04"};
  const cyc=(executorUuid,reviewerUuid)=>({cycle:{phase:"reviewed",receipt:"交付物（虚构）",review:"复盘文本（虚构）",
    updatedMs:now-1000,plan:{groupId:"g",executor:{providerId:"muse",uuid:executorUuid},reviewer:{providerId:"muse",uuid:reviewerUuid}}}});
  const state=(decisions)=>({accounts:[{providerId:"muse",uuid:"k04",alias:"04",authState:"authenticated"}],
    groupChats:[{id:"g",members:[{providerId:"muse",uuid:"k04"}],messages:[],threadBindings:[],taskCards:[]}],
    decisions,cueDirectChats:[],prismMembers:[]});
  const independent=p.seatEvidence(state([cyc("k04","k03")]),key,now);
  assert.equal(independent.review,now-1000,"独立复盘计数");
  const selfReview=p.seatEvidence(state([cyc("k04","k04")]),key,now);
  assert.equal(selfReview.review,0,"自审不计入复盘证据");
  const notMine=p.seatEvidence(state([cyc("k01","k03")]),key,now);
  assert.equal(notMine.review,0,"他人被执行的复盘不计入本席位");
});
test("回复观察排除异常与未确认件",()=>{
  const key={providerId:"muse",uuid:"k04"};
  const msg=(over)=>({role:"assistant",status:"done",sender:key,content:"回复（虚构）",createdAtMs:now-1000,...over});
  const state=(messages)=>({accounts:[{providerId:"muse",uuid:"k04",alias:"04",authState:"authenticated"}],
    groupChats:[{id:"g",members:[key],messages,threadBindings:[],taskCards:[]}],decisions:[],cueDirectChats:[],prismMembers:[]});
  assert.equal(p.seatEvidence(state([msg({})]),key,now).reply,now-1000,"正常回复计数");
  assert.equal(p.seatEvidence(state([msg({error:"发送失败"})]),key,now).reply,0,"带错回复不计");
  assert.equal(p.seatEvidence(state([msg({task:{submissionUnconfirmed:true}})]),key,now).reply,0,"未确认交件不计");
  assert.equal(p.seatEvidence(state([msg({createdAtMs:now+60000})]),key,now).reply,0,"未来时间不计");
});
