// H16 真实冒烟：larkCliAdapter 经真实 lark-cli 写读隔离测试表（虚构数据）
import {build} from "esbuild";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
const execFileP=promisify(execFile);
const LARK="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const result=await build({stdin:{contents:'export * from "./src/prism-lark-adapter"; export * from "./src/prism-feishu-store";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const exec=async(bin,args)=>{
  void bin;
  const {stdout}=await execFileP(LARK,args,{timeout:30000,maxBuffer:4*1024*1024});
  return {stdout};
};
const adapter=p.larkCliAdapter({
  exec, profile:"cli_aa69fa3d8eb85cf6", baseToken:"ZTJobBRt5aT7uMsjYUucQwCBnbc", tableId:"日报",
  metricFields:["数值"], readbackRetry:{times:4,delayMs:2500},
});
const loc={store:"虚构·测试单店A",platform:"美团",accountAlias:"主号",businessDay:"2026-12-19",reportType:"日报",metricVersion:"smoke1"};
const res=await p.controlledWrite(adapter,loc,{
  metrics:{"数值":43}, evidenceStore:"虚构·测试单店A", expectedStoreName:"虚构·测试单店A",
  capturedAt:Date.now()-1000, now:Date.now(),
});
console.log("冒烟写入结果:",JSON.stringify(res));
if(res.status!=="written"){ console.error("冒烟失败"); process.exit(1); }
// 再写入修订：迟到空值不覆盖+真值更新
const res2=await p.controlledWrite(adapter,loc,{
  metrics:{"数值":null}, evidenceStore:"虚构·测试单店A", expectedStoreName:"虚构·测试单店A",
  capturedAt:Date.now()-500, now:Date.now(),
});
console.log("迟到空值写入:",JSON.stringify(res2));
