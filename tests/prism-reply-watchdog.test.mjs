import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-reply-watchdog";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

test("双阈值：idle无任何事件3分钟判停；busy平台报告执行中宽限15分钟",()=>{
  const w=p.createReplyWatchdog(()=>0); // 固定时钟手工推进
  let now=1000;
  const wd=p.createReplyWatchdog(()=>now);
  wd.touch("grok");
  now=1000+3*60_000-1;
  assert.deepEqual(wd.stalled(["grok"],()=>false),[],"idle差1秒不停");
  now=1000+3*60_000;
  assert.deepEqual(wd.stalled(["grok"],()=>false),["grok"],"idle满3分钟停");
  // busy重置场景
  now=2000; wd.touch("bot2");
  now=2000+3*60_000+1;
  assert.deepEqual(wd.stalled(["bot2"],()=>true),[],"busy状态3分钟不停");
  now=2000+15*60_000;
  assert.deepEqual(wd.stalled(["bot2"],()=>true),["bot2"],"busy满15分钟停");
});

test("首次见typing起钟不立即判停；停止typing的bot清钟不累积",()=>{
  let now=5000;
  const wd=p.createReplyWatchdog(()=>now);
  assert.deepEqual(wd.stalled(["newbot"],()=>false),[],"首次起钟不判停");
  now=5000+3*60_000+1;
  assert.deepEqual(wd.stalled(["newbot"],()=>false),["newbot"],"起钟后超时被停");
  // 移除typing后回来重新起钟
  wd.stalled([],()=>false); // 清空
  assert.deepEqual(wd.stalled(["newbot"],()=>false),[],"重现时重新起钟不误判");
});

test("abort主动cancel：信号中止时发cancelRequest通知远端释放资源，非仅本地放弃",async()=>{
  const calls=[];
  const bridge={async rpc(req){calls.push(req); if(req.op==="cancelRequest")return {ok:true}; return new Promise(()=>{}); /*永不resolve模拟长请求*/}};
  const ac=new AbortController();
  const pending=p.grokRpcWithCancel(bridge,{accountId:"a1",op:"sendMessage",requestId:"r1"},ac.signal);
  ac.abort(new Error("用户取消"));
  await assert.rejects(pending,/用户取消/,"abort传播");
  await new Promise(r=>setTimeout(r,10));
  assert.ok(calls.some(c=>c.op==="cancelRequest"&&c.requestId==="r1"),"远端收到取消");
});

test("无requestId不构造取消通道（响应式请求无需远端取消）",async()=>{
  const calls=[];
  const bridge={async rpc(req){calls.push(req);return {ok:true,data:1};}};
  const ac=new AbortController();
  const r=await p.grokRpcWithCancel(bridge,{accountId:"a1",op:"getStatus"},ac.signal);
  assert.equal(r.ok,true);
  assert.equal(calls.filter(c=>c.op==="cancelRequest").length,0,"无requestId零取消调用");
});
