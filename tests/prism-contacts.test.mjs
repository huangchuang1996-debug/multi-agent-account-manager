import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const js=await build({entryPoints:['src/prism-contacts.ts'],bundle:true,write:false,format:"esm"});
const {pairedContacts,nextVisible}=await import("data:text/javascript;base64,"+Buffer.from(js.outputFiles[0].contents).toString("base64"));
const providers=["muse","empty","dot","grokbot","custom-grok","off"].map(id=>({id,enabled:id!=="off"}));
const accounts=[["muse","authenticated"],["muse","unknown"],["muse","logged_out"],["dot","authenticated"],["custom-grok","authenticated"],["grokbot","authenticated",25]].map(([providerId,authState,cookieExpiresAtMs],i)=>({providerId,authState,cookieExpiresAtMs,uuid:String(i),quotaPercent:100}));
test("已配对平台只显示仍有有效账号的分组，额度耗尽保留，过期与未配对可从添加平台恢复",()=>{
  const before=structuredClone(accounts);
  const paired=pairedContacts(providers,accounts,false,25);
  assert.deepEqual(paired.available.map(p=>p.id),["muse","dot","custom-grok"]);
  assert.equal(paired.visible.length,3);
  assert.equal(paired.reconnect,3);
  const manual=pairedContacts(providers,accounts,true,25);
  assert.equal(manual.available.length,5);
  assert.deepEqual(manual.visible,before);
  assert.deepEqual(accounts,before);
  assert.equal(pairedContacts(providers,[],false).available.length,0);
});
test("重排跨过隐藏项，原平台槽位不丢失",()=>{
  const order=providers.map(p=>p.id),visible=["muse","dot","custom-grok"];
  assert.equal(nextVisible(order,"muse","down",visible),2);
  assert.equal(nextVisible(order,"dot","up",visible),0);
  assert.equal(nextVisible(order,"empty","down",visible),-1);
  assert.equal(nextVisible(order,"custom-grok","down",visible),-1);
});
