// H28 真实冒烟：bridge重启恢复——hydrate从hive话题表回读,重放不双写。
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {build} from "esbuild";
const run=promisify(execFile);
const LC="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const TABLE="tblo9YA2MNwyqBLj";
const r=await build({stdin:{contents:'export * from "./src/prism-hive-bridge";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));
async function lark(args){
  const {stdout}=await run(LC,["--profile","cli_aa69fa3d8eb85cf6","base",...args,"--as","user","--format","json"],{maxBuffer:1024*1024*8});
  const x=JSON.parse(stdout);
  if(!x.ok)throw new Error("lark: "+(x.error?.message??"unknown"));
  return x.data;
}
const tag=`H28${Date.now()%100000}`;
function realSink(){
  return {
    async write(rec){
      const fields={"话题编号":rec.idemKey.slice(0,90),"议题编号":rec.decisionId,"类型":`重启-${rec.kind}`,"状态":"已同步","发起席位":"冒烟","参与席位":"","创建时间":String(rec.at)};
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
async function countRows(){
  const data=await lark(["+record-list","--base-token",BASE,"--table-id",TABLE,"--filter-json",
    JSON.stringify({conjunction:"and",conditions:[{field_name:"议题编号",operator:"is",value:`D-${tag}`}]}),"--page-size","100"]);
  return (data?.data??[]).length;
}
const log=[];const ok=(n,c)=>{log.push(`${c?"PASS":"FAIL"} ${n}`);if(!c)process.exitCode=1;};
// 第一轮：bridge1 写两条
const b1=p.createHiveBridge({sink:realSink()});
await b1.emit({decisionId:`D-${tag}`,kind:"decision",payload:{},at:1});
await b1.emit({decisionId:`D-${tag}`,kind:"dispatch",payload:{},at:2});
await new Promise(r2=>setTimeout(r2,3000)); // 飞书一致性窗口
const n1=await countRows();
ok(`首轮写入两条(实读${n1})`,n1===2);
// 模拟重启：全新bridge，hydrate回读后重放
const b2=p.createHiveBridge({sink:realSink()});
const h=await b2.hydrate();
ok(`hydrate回读成功(keys=${h.keys})`,h.ok===true&&h.keys>=2);
await b2.emit({decisionId:`D-${tag}`,kind:"decision",payload:{},at:1}); // 重放
await b2.emit({decisionId:`D-${tag}`,kind:"dispatch",payload:{},at:2}); // 重放
await b2.emit({decisionId:`D-${tag}`,kind:"delivery",payload:{},at:3}); // 新事件
await b2.flush();
await new Promise(r2=>setTimeout(r2,3000));
const n2=await countRows();
ok(`重放不双写+新事件落行(实读${n2}=3)`,n2===3);
console.log(log.join("\n"));
console.log(`rows: ${n1} -> ${n2}, tag=D-${tag}`);
