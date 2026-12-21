import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-lark-adapter"; export * from "./src/prism-feishu-store";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

function fixtureExec(handlers){
  const calls=[];
  return { calls, exec:async(bin,args)=>{
    calls.push(args.join(" "));
    for(const h of handlers){
      if(h.exhausted)continue;
      if(h.match(args)){
        if(h.throw)throw new Error(h.throw);
        if(h.then)h.then();
        if(h.times){ h.times--; if(h.times<=0)h.exhausted=true; }
        return h.out;
      }
    }
    throw new Error("fixture未覆盖: "+args.slice(0,4).join(" "));
  }};
}
const loc={store:"测试店A",platform:"美团",accountAlias:"主号",businessDay:"2026-12-18",reportType:"日报",metricVersion:"v1"};
const key=[loc.store,loc.platform,loc.accountAlias,loc.businessDay,loc.reportType,loc.metricVersion].join("/");

test("lark适配器写入：upsert带record-id修订，读回重试窗口内见到新值才确认",async()=>{
  let writes=0;
  const fx=fixtureExec([
    { match:a=>a.includes("+record-list"), out:{stdout:JSON.stringify({ok:true,data:{data:[],fields:[],record_id_list:[]}})} },
    { match:a=>a.includes("+record-upsert"), out:{stdout:JSON.stringify({ok:true,data:{record:{record_id_list:["rec1"]}}})}, then:()=>writes++ },
    // 前两次读回旧值（一致性窗口），第三次见新值
    { match:a=>a.includes("+record-get")&&writes===1, out:{stdout:JSON.stringify({ok:true,data:{data:[["k",null,0]],fields:["定位键","有效曝光","写入方版本"]}})}, times:2 },
    { match:a=>a.includes("+record-get"), out:{stdout:JSON.stringify({ok:true,data:{data:[["k",1286.5,2]],fields:["定位键","有效曝光","写入方版本"]}})} },
  ]);
  const adapter=p.larkCliAdapter({exec:fx.exec,profile:"cli_test",baseToken:"bt",tableId:"日报",readbackRetry:{times:3,delayMs:1},metricFields:["有效曝光"]});
  const res=await p.controlledWrite(adapter,loc,{metrics:{"有效曝光":1286.5},evidenceStore:"测试店A",expectedStoreName:"测试店A",capturedAt:100,now:200});
  assert.equal(res.status,"written","读回重试窗口内确认");
});

test("读回始终见不到新值→隔离，不冒充写入成功",async()=>{
  const fx=fixtureExec([
    { match:a=>a.includes("+record-list"), out:{stdout:JSON.stringify({ok:true,data:{data:[],fields:[],record_id_list:[]}})} },
    { match:a=>a.includes("+record-upsert"), out:{stdout:JSON.stringify({ok:true,data:{record:{record_id_list:["rec1"]}}})} },
    { match:a=>a.includes("+record-get"), out:{stdout:JSON.stringify({ok:true,data:{data:[["k",null,0]],fields:["定位键","有效曝光","写入方版本"]}})} },
  ]);
  const adapter=p.larkCliAdapter({exec:fx.exec,profile:"p",baseToken:"bt",tableId:"日报",readbackRetry:{times:2,delayMs:1},metricFields:["有效曝光"]});
  const res=await p.controlledWrite(adapter,loc,{metrics:{"有效曝光":1286.5},evidenceStore:"测试店A",expectedStoreName:"测试店A",capturedAt:100,now:200});
  assert.equal(res.status,"quarantined","读回不一致进隔离");
});

test("lark-cli不可用（进程异常/scope拒绝）→待核，不落本地替身，不吞错",async()=>{
  const fx=fixtureExec([
    { match:()=>true, throw:"spawn lark-cli ENOENT" },
  ]);
  const adapter=p.larkCliAdapter({exec:fx.exec,profile:"p",baseToken:"bt",tableId:"日报",metricFields:["有效曝光"]});
  const res=await p.controlledWrite(adapter,loc,{metrics:{"有效曝光":1},evidenceStore:"测试店A",expectedStoreName:"测试店A",capturedAt:100,now:200});
  assert.equal(res.status,"needs-check");
  assert.equal(res.localFallback,false,"无第二套可写库");
});

test("定位键六元组原样入检索条件，串店证据在适配器之前被拒、零次exec调用",async()=>{
  const fx=fixtureExec([]);
  const adapter=p.larkCliAdapter({exec:fx.exec,profile:"p",baseToken:"bt",tableId:"日报",metricFields:[]});
  const res=await p.controlledWrite(adapter,loc,{metrics:{},evidenceStore:"别的店",expectedStoreName:"测试店A",capturedAt:100,now:200});
  assert.equal(res.status,"rejected");
  assert.equal(fx.calls.length,0,"拒绝发生在任何飞书调用之前");
});
