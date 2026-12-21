// H41e 界面lark适配器真实端到端冒烟：createLarkAdapter→模拟Tauri invoke(直通lark-cli)
// →真实隔离base hive话题表。验证write/read/readback/listKeys四操作真实往返+幂等。
// invoke模拟与桌面Rust命令同参数面(hive_lark_write/list),即界面实际调用形态。
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {build} from "esbuild";
const run=promisify(execFile);
const LC="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const TABLE="tblo9YA2MNwyqBLj";
async function load(f){const r=await build({stdin:{contents:`export * from "./src/${f}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const panel=await load("prism-hive-panel");
// 模拟Tauri invoke——参数面与hive_lark.rs完全一致,直通lark-cli(与Rust spawn同形态)
async function tauriInvoke(cmd,args){
  const argv=["--profile","cli_aa69fa3d8eb85cf6","base"];
  if(cmd==="hive_lark_write"){
    argv.push("+record-upsert","--base-token",args.baseToken,"--table-id",args.tableId,"--json",args.fieldsJson);
    if(args.recordId)argv.push("--record-id",args.recordId);
  }
  else if(cmd==="hive_lark_list"){
    argv.push("+record-list","--base-token",args.baseToken,"--table-id",args.tableId);
    if(args.filterJson)argv.push("--filter-json",args.filterJson);
    argv.push("--page-size","100");
  }else throw new Error("未知命令: "+cmd);
  argv.push("--as","user","--format","json");
  const {stdout}=await run(LC,argv,{maxBuffer:1024*1024*8});
  return stdout; // Rust侧返回原始stdout字符串,适配器自行parse——与桌面一致
}
const log=[];const ok=(n,c)=>{log.push(`${c?"PASS":"FAIL"} ${n}`);if(!c)process.exitCode=1;};
const tag=`UI${Date.now()%100000}`;
const key=`smoke/ui/${tag}`;
const ad=panel.createLarkAdapter(tauriInvoke,{baseToken:BASE,tableId:TABLE});

// 1) 首写:metrics带虚构标注
const w1=await ad.write(key,{metrics:{visitors:42,zeroMetric:null},source:"prism-controlled"},0);
ok(`首写ok(revision=${w1.revision})`,w1.ok===true&&w1.revision===1);
// 2) readback穿透远端
await new Promise(r=>setTimeout(r,2500));
const rb=await ad.readback(key);
ok(`readback穿透(visitors=${rb?.metrics?.visitors})`,rb?.metrics?.visitors===42);
ok("null指标远端保留为null(非零)",rb?.metrics?.zeroMetric===null);
// 3) revision冲突被拒
const wc=await ad.write(key,{metrics:{visitors:99},source:"prism-controlled"},0);
ok("过期revision冲突拒绝",wc.ok===false&&wc.reason==="revision_conflict");
// 4) 正确revision续写
const w2=await ad.write(key,{metrics:{visitors:43},source:"prism-controlled"},1);
ok(`续写ok(revision=${w2.revision})`,w2.ok===true&&w2.revision===2);
// 5) listKeys含本键
await new Promise(r=>setTimeout(r,2000));
const keys=await ad.listKeys();
ok(`listKeys含本键(${keys.filter(k=>k.includes(tag)).length}个本tag键)`,keys.includes(key));
// 6) 原件核验:直接lark读行,内容JSON逐字含visitors:43
const {stdout}=await run(LC,["--profile","cli_aa69fa3d8eb85cf6","base","+record-list","--base-token",BASE,"--table-id",TABLE,"--filter-json",JSON.stringify({conjunction:"and",conditions:[{field_name:"话题编号",operator:"is",value:key}]}),"--as","user","--format","json"],{maxBuffer:1024*1024*8});
const x=JSON.parse(stdout);
const rows=x.data?.data??[];const flds=x.data?.fields??[];
const ci=flds.indexOf("内容JSON");
const cell=String(rows[0]?.[ci]??"");
ok(`原件内容JSON逐字核验(含\\"visitors\\":43)`,cell.includes('"visitors":43')&&cell.includes('"revision":2'));
ok(`幂等实证:本key仅一行(实读${rows.length})`,rows.length===1);
console.log(log.join("\n"));
console.log(`key=${key}`);
