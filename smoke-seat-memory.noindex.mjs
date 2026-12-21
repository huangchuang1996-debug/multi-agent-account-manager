// H31 冒烟：蜂巢事件流→autoFeed→席位记忆→真实飞书席位岗位记忆表。虚构隔离。
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {build} from "esbuild";
const run=promisify(execFile);
const LC="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const MEMT="tblTpjWeMp2JL6D5";
async function load(f){const r=await build({stdin:{contents:`export * from "./src/${f}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const wiredM=await load("prism-hive-wired");
const memM=await load("prism-seat-memory");
const hive=await load("prism-hive");
async function lark(args){
  const {stdout}=await run(LC,["--profile","cli_aa69fa3d8eb85cf6","base",...args,"--as","user","--format","json"],{maxBuffer:1024*1024*8});
  const x=JSON.parse(stdout);
  if(!x.ok)throw new Error("lark: "+(x.error?.message??"unknown"));
  return x.data;
}
const log=[];const ok=(n,c)=>{log.push(`${c?"PASS":"FAIL"} ${n}`);if(!c)process.exitCode=1;};
const tag=`H31${Date.now()%100000}`;
const mem=memM.createSeatMemory();
const bridge={async emit(e){memM.autoFeed(mem,e);return {ok:true};}};
const room=hive.hiveRoom({id:"sm",members:[{id:"boss",name:"主理人",seat:"01"},{id:"m02",name:"M02",seat:"运营"},{id:"grok",name:"Grok",seat:"趋势"}],store:"storeA"});
const w=wiredM.wireHive({hive,room,bridge,decisionId:`D-${tag}`});
// 跑一轮真实蜂巢流程
const r=await w.post({author:"boss",text:"@M02 拆解[虚构]",kind:"directed"});
const tid=r.dispatched[0].id;
await w.deliver(tid,"m02","拆解报告[虚构]");
const q=await w.ask(tid,"m02","grok","价格锚合规边界[虚构]");
await w.answer(q.questionId,"grok",`边界答案[虚构${tag}]`);
await w.review(tid,"m03" in room?"m03":"m02","pass","复核[虚构]"); // m03不在members则用m02——注意自审拒，改用boss侧
// 收集grok记忆并写飞书
const grokMem=mem.recall({seat:"grok"});
ok(`autoFeed收集grok记忆${grokMem.length}条`,grokMem.length>=1);
const entry=grokMem[grokMem.length-1];
const fields={
  "席位":"Grok","记忆类型":"岗位技能","内容":`[虚构冒烟] ${entry.text}`,
  "来源证据":`D-${tag}`,"写入时间":new Date().toISOString(),"有效状态":"有效","版本":1,
};
await lark(["+record-upsert","--base-token",BASE,"--table-id",MEMT,"--json",JSON.stringify(fields)]);
ok("席位记忆写入飞书",true);
// 原件回读
await new Promise(r2=>setTimeout(r2,3000));
const data=await lark(["+record-list","--base-token",BASE,"--table-id",MEMT,"--filter-json",
  JSON.stringify({conjunction:"and",conditions:[{field_name:"来源证据",operator:"is",value:`D-${tag}`}]}),"--page-size","5"]);
const rows=data?.data??[];const flds=data?.fields??[];
const ci=flds.indexOf("内容");
ok(`原件回读记忆内容一致`,rows.length===1&&String(rows[0][ci]).includes(`边界答案[虚构${tag}]`));
console.log(log.join("\n"));
console.log(`rows=${rows.length} tag=D-${tag}`);
