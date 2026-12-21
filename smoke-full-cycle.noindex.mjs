// H25 完整循环冒烟：wired hive→bridge→真实飞书。
// 派单→交付→复核→复盘再提案 全链事件真实落 hive话题表+原件回读核验。虚构隔离。
// ──模拟/真实分界（H41 审计纠偏，勿再误称"真实席位"）──
// 真实段：hive 事件经 bridge 写入飞书 hive话题表（真实远端存储+真实原件回读+幂等键）。
// 模拟段：hiveRoom 的 members 是内存虚构对象，"m02/m03"只是字符串 id 的内存席位，
//   领单/交付/复核动作由本脚本直接调用 API 代替，没有任何真实模型/真人/飞书身份参与。
//   真实席位领单闭环须 xAI 凭据+07 bot 实收后另行验收，本脚本不构成该证据。
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {build} from "esbuild";
const run=promisify(execFile);
const LC="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const TABLE="tblo9YA2MNwyqBLj";
async function load(f){const r=await build({stdin:{contents:`export * from "./src/${f}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const bridgeM=await load("prism-hive-bridge");
const wiredM=await load("prism-hive-wired");
const hive=await load("prism-hive");

async function lark(args){
  const {stdout}=await run(LC,["--profile","cli_aa69fa3d8eb85cf6","base",...args,"--as","user","--format","json"],{maxBuffer:1024*1024*8});
  const x=JSON.parse(stdout);
  if(!x.ok)throw new Error("lark: "+(x.error?.message??"unknown"));
  return x.data;
}
const tag=`H25B${Date.now()%100000}`;
function larkSink(){
  return {async write(rec){
    const fields={
      "话题编号":rec.idemKey.slice(0,90),"议题编号":rec.decisionId,
      "类型":`循环-${rec.kind}`,"状态":"已同步",
      "发起席位":String(rec.payload.assignee??rec.payload.reviewer??rec.payload.proposer??rec.payload.by??"?").slice(0,40),
      "参与席位":String(rec.payload.taskId??rec.payload.originTaskId??"").slice(0,80),
      "创建时间":String(rec.at),
    };
    await lark(["+record-upsert","--base-token",BASE,"--table-id",TABLE,"--json",JSON.stringify(fields)]);
    return {ok:true};
  }};
}
const bridge=bridgeM.createHiveBridge({sink:larkSink()});
const room=hive.hiveRoom({id:"cyc",members:[
  {id:"boss",name:"主理人",seat:"01"},{id:"m02",name:"M02",seat:"运营"},{id:"m03",name:"M03",seat:"复核"}],store:"storeA"});
const w=wiredM.wireHive({hive,room,bridge,decisionId:`D-${tag}`});
const log=[];
const ok=(n,c)=>{log.push(`${c?"PASS":"FAIL"} ${n}`);if(!c)process.exitCode=1;};

// 完整循环
const r=await w.post({author:"boss",text:"@M02 周五团购拆解[虚构]",kind:"directed"});
ok("派单事件链",r.dispatched.length===1);
const tid=r.dispatched[0].id;
const claim=hive.hiveClaim(room.tasks.find(t=>t.id===tid),"m02",0);
ok("内存席位按id认领(模拟,非真实席位)",claim.ok===true);
const d=await w.deliver(tid,"m02","拆解报告[虚构]");
ok("交付事件",d.ok===true);
const rv=await w.review(tid,"m03","fail","口径不符[虚构]");
ok("03复核(不通过)",rv.ok===true);
const rp=await w.repropose(tid,"m03","改用同批可比口径重做[虚构]");
ok("复盘再提案",rp.ok===true);
// 全部落盘后回读
await new Promise(r2=>setTimeout(r2,3000));
const data=await lark(["+record-list","--base-token",BASE,"--table-id",TABLE,"--filter-json",
  JSON.stringify({conjunction:"and",conditions:[{field_name:"议题编号",operator:"is",value:`D-${tag}`}]}),"--page-size","20"]);
const rows=data?.data??[];const fields=data?.fields??[];
const ti=fields.indexOf("类型");const ci=fields.indexOf("创建时间");
const seqs=rows.map(r2=>({t:String(r2[ti]),at:Number(r2[ci])})).sort((a,b2)=>a.at-b2.at).map(x=>x.t);
const expect=["循环-dispatch","循环-delivery","循环-review","循环-reproposal"];
ok(`原件回读全链事件齐全且顺序可重建(${seqs.join(">")})`,
  expect.every(e=>seqs.includes(e))&&seqs.indexOf("循环-dispatch")<seqs.indexOf("循环-reproposal"));
console.log(log.join("\n"));
console.log(`rows=${rows.length} tag=D-${tag}`);
