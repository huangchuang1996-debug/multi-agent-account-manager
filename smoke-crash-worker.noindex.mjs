// H41d 崩溃恢复worker：被父脚本以独立node进程spawn,三个phase之一。
// 用法: node smoke-crash-worker.noindex.mjs <write|recover|replay> <dir> <tag>
// write: 在线写1条→模拟离线→2条滞留落盘→stdout打"READY"后挂起,等待父进程SIGKILL真杀(内存清零的最强崩溃模拟)。
// recover: 全新进程读同一JSONL→hydrate+restore+flush→stdout打"RECOVERED n"。
// replay: 全新进程重放全部三事件(零新增为幂等实证)→stdout打"REPLAYED"。
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {build} from "esbuild";
import {readFileSync,writeFileSync,appendFileSync,renameSync,existsSync,mkdirSync} from "node:fs";
import {join} from "node:path";
const run=promisify(execFile);
const LC="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const TABLE="tblo9YA2MNwyqBLj";
const [phase,dir,tag]=process.argv.slice(2);
if(!phase||!dir||!tag){console.error("usage: worker <phase> <dir> <tag>");process.exit(2);}
async function load(f){const r=await build({stdin:{contents:`export * from "./src/${f}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const bridgeM=await load("prism-hive-bridge");
const fpM=await load("prism-file-persist");
async function lark(args){
  const {stdout}=await run(LC,["--profile","cli_aa69fa3d8eb85cf6","base",...args,"--as","user","--format","json"],{maxBuffer:1024*1024*8});
  const x=JSON.parse(stdout);
  if(!x.ok)throw new Error("lark: "+(x.error?.message??"unknown"));
  return x.data;
}
const nodeIo={
  read(f){try{return readFileSync(f,"utf8");}catch{return null;}},
  append(f,t){appendFileSync(f,t);},
  write(f,t){writeFileSync(f,t);},
  rename(a,b){renameSync(a,b);},
  exists(f){return existsSync(f);},
  mkdir(d){mkdirSync(d,{recursive:true});},
};
let sinkDown=false;
function realSink(){
  return {
    async write(rec){
      if(sinkDown)throw new Error("simulated outage");
      const fields={"话题编号":rec.idemKey.slice(0,90),"议题编号":rec.decisionId,"类型":`恢复-${rec.kind}`,"状态":"已同步","发起席位":"冒烟","参与席位":"","创建时间":String(rec.at)};
      await lark(["+record-upsert","--base-token",BASE,"--table-id",TABLE,"--json",JSON.stringify(fields)]);
      return {ok:true};
    },
    async listKeys(){
      const data=await lark(["+record-list","--base-token",BASE,"--table-id",TABLE,"--filter-json",
        JSON.stringify({conjunction:"and",conditions:[{field_name:"议题编号",operator:"is",value:`D-${tag}`}]}),"--page-size","100"]);
      const rows=data?.data??[];const fields=data?.fields??[];
      const ki=fields.indexOf("话题编号");
      return rows.map(row=>String(row[ki]??"")).filter(Boolean);
    },
  };
}
const persistFile=join(dir,"outbox.jsonl");
if(phase==="write"){
  const ps=fpM.createFilePersist(persistFile,nodeIo);
  const b=bridgeM.createHiveBridge({sink:realSink(),persist:ps});
  await b.emit({decisionId:`D-${tag}`,kind:"decision",payload:{},at:1});
  sinkDown=true;
  await b.emit({decisionId:`D-${tag}`,kind:"dispatch",payload:{},at:2});
  await b.emit({decisionId:`D-${tag}`,kind:"delivery",payload:{},at:3});
  if(ps.load().length!==2){console.error("FAIL滞留落盘数",ps.load().length);process.exit(1);}
  console.log("READY"); // 落盘完成——此后父进程将SIGKILL,模拟断电级崩溃
  setInterval(()=>{},1000); // 挂起等待被杀
}else if(phase==="recover"){
  const ps=fpM.createFilePersist(persistFile,nodeIo);
  const b=bridgeM.createHiveBridge({sink:realSink(),persist:ps});
  await new Promise(r=>setTimeout(r,2000)); // 飞书一致性窗口
  const h=await b.hydrate();
  if(!h.ok){console.error("FAIL hydrate");process.exit(1);}
  const rs=await b.restore();
  await b.flush();
  await new Promise(r=>setTimeout(r,1500));
  const left=ps.load().length;
  console.log(`RECOVERED restored=${rs.restored} left=${left}`);
  process.exit(rs.restored===2&&left===0?0:1);
}else if(phase==="replay"){
  const ps=fpM.createFilePersist(persistFile,nodeIo);
  const b=bridgeM.createHiveBridge({sink:realSink(),persist:ps});
  await b.hydrate();
  for(const [kind,at] of [["decision",1],["dispatch",2],["delivery",3]])
    await b.emit({decisionId:`D-${tag}`,kind,payload:{},at});
  await b.flush();
  console.log("REPLAYED");
  process.exit(0);
}
