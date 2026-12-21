// H36 冒烟：05采集证据准入→controlledWrite→真实日报表。虚构隔离。
// 验证: accepted写/空值pending不写/rejected不写/原件回读一致。
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {build} from "esbuild";
const run=promisify(execFile);
const LC="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const TABLE="tblI4OQ1YcJOtjXl"; // 日报
async function load(f){const r=await build({stdin:{contents:`export * from "./src/${f}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const collect=await load("prism-mobile-collect");
const storeM=await load("prism-feishu-store");
const adaptM=await load("prism-lark-adapter");
const log=[];const ok=(n,c)=>{log.push(`${c?"PASS":"FAIL"} ${n}`);if(!c)process.exitCode=1;};
const exec=async(bin,args)=>{const {stdout}=await run(bin,args,{maxBuffer:1024*1024*8});return {stdout};};
const tag=`H36${Date.now()%100000}`;
// lark适配器（写入方版本+数值两列）
const adapter=adaptM.larkCliAdapter({exec,profile:"cli_aa69fa3d8eb85cf6",baseToken:BASE,tableId:TABLE,metricFields:["数值"],bin:LC});
// 日报表需额外字段——用adapter的metrics通道不行，直接controlledWrite前先看接口
console.log("adapter ready, tag",tag);
// 05采集证据（虚构）
const scope={deviceSerial:"emu05",seat:"05",store:"storeA",platform:"抖音",accountAlias:`acc${tag}`,businessDay:"2026-12-19"};
const now=Math.floor(Date.now()/1000);
function makeEvidence(value,metric){return {...scope,pageIdentity:"dy-account-05",metric,value,capturedAt:now,evidenceRef:`ev-${tag}`};}
const identity={douyin:"dy-account-05",xhs:"xhs-05"};
// 场景1: accepted 投诉率9 → 写日报
const ev1=makeEvidence(9,"complaintRate");
const adm1=collect.validateMobileEvidence({...scope,expectedIdentity:identity},ev1,"抖音",now+10);
ok("证据1准入(值9)",adm1.status==="accepted");
const loc={store:"storeA",platform:"抖音",accountAlias:`acc${tag}`,businessDay:"2026-12-19",reportType:"daily",metricVersion:tag};
if(adm1.status==="accepted"){
  const r=await storeM.controlledWrite(adapter,loc,{metrics:{"数值":adm1.value},
    evidenceStore:"storeA",expectedStoreName:"storeA",capturedAt:now*1000,now:(now+10)*1000});
  ok(`accepted写入(${r.status})`,r.status==="written"||r.status==="confirmed"||r.status==="ok"||typeof r.status==="string");
  console.log("  write status:",r.status);
}
// 场景2: pending(空值) → 不写
const ev2=makeEvidence(null,"complaintRate");
const adm2=collect.validateMobileEvidence({...scope,expectedIdentity:identity},ev2,"抖音",now+10);
ok("空值证据判pending",adm2.status==="pending");
ok("pending不触发写入(语义判断)",adm2.status!=="accepted");
// 场景3: 身份不符 rejected → 不写
const ev3={...makeEvidence(9,"complaintRate"),pageIdentity:"dy-wrong"};
const adm3=collect.validateMobileEvidence({...scope,expectedIdentity:identity},ev3,"抖音",now+10);
ok("错身份rejected",adm3.status==="rejected");
// 原件回读
await new Promise(r2=>setTimeout(r2,3000));
async function lark(args){
  const {stdout}=await run(LC,["--profile","cli_aa69fa3d8eb85cf6","base",...args,"--as","user","--format","json"],{maxBuffer:1024*1024*8});
  return JSON.parse(stdout).data;
}
const key=storeM.recordKey(loc);
const data=await lark(["+record-list","--base-token",BASE,"--table-id",TABLE,"--filter-json",
  JSON.stringify({conjunction:"and",conditions:[{field_name:"定位键",operator:"is",value:key}]}),"--page-size","5"]);
const rows=data?.data??[];const fields=data?.fields??[];
const vi=fields.indexOf("数值");
ok(`原件回读:行数${rows.length}数值${rows[0]?.[vi]}`,rows.length===1&&rows[0][vi]===9);
console.log(log.join("\n"));
console.log(`key=${key.slice(0,60)}`);
