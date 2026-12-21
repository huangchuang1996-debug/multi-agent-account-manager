// H41d 真实进程退出再启动恢复实测（审计②重写版）。
// 与H35旧版本质差异: write/recover/replay各是独立node进程(新PID,内存完全清零),
// write进程落盘后被父进程SIGKILL真杀(断电级崩溃,非graceful exit)——
// 恢复证据只可能来自JSONL落盘+远端hydrate,不可能来自任何内存残留。
// 虚构隔离,真实飞书hive话题表核验。
import {execFile,spawn} from "node:child_process";
import {promisify} from "node:util";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
const run=promisify(execFile);
const LC="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const TABLE="tblo9YA2MNwyqBLj";
async function lark(args){
  const {stdout}=await run(LC,["--profile","cli_aa69fa3d8eb85cf6","base",...args,"--as","user","--format","json"],{maxBuffer:1024*1024*8});
  const x=JSON.parse(stdout);
  if(!x.ok)throw new Error("lark: "+(x.error?.message??"unknown"));
  return x.data;
}
async function countRows(tag){
  const data=await lark(["+record-list","--base-token",BASE,"--table-id",TABLE,"--filter-json",
    JSON.stringify({conjunction:"and",conditions:[{field_name:"议题编号",operator:"is",value:`D-${tag}`}]}),"--page-size","100"]);
  return (data?.data??[]).length;
}
const log=[];const ok=(n,c)=>{log.push(`${c?"PASS":"FAIL"} ${n}`);if(!c)process.exitCode=1;};
const tag=`H41${Date.now()%100000}`;
const dir=mkdtempSync(join(tmpdir(),"h41crash-"));

// ── 阶段1: spawn write进程,等READY后SIGKILL真杀 ──
const wp=spawn("node",["smoke-crash-worker.noindex.mjs","write",dir,tag],{stdio:["ignore","pipe","pipe"]});
let wout="";wp.stdout.on("data",d=>wout+=d);
let werr="";wp.stderr.on("data",d=>werr+=d);
await new Promise((res,rej)=>{
  const to=setTimeout(()=>rej(new Error("write进程30s未READY:"+werr)),30000);
  wp.stdout.on("data",()=>{if(wout.includes("READY")){clearTimeout(to);res();}});
});
const writePid=wp.pid;
// 用外部/bin/kill -9实证真杀(不经node包装层,排除node信号传递竞态)
await run("/bin/kill",["-9",String(writePid)]);
const writeExit=await new Promise(res=>wp.on("close",(code,sig)=>res({code,sig})));
// 进程确已死亡:ps查无此PID
const psDead=await run("/bin/ps",["-p",String(writePid)]).then(()=>false,()=>true);
ok(`write进程被kill -9真杀(pid=${writePid},ps查无进程=${psDead},node报告signal=${writeExit.signal})`,psDead);

// ── 阶段2: 核验崩溃后JSONL幸存(进程死了,落盘还在) ──
const jsonl=readFileSync(join(dir,"outbox.jsonl"),"utf8").trim().split("\n").filter(Boolean);
ok(`崩溃后JSONL幸存两条滞留(实读${jsonl.length})`,jsonl.length===2);

// ── 阶段3: spawn recover进程(全新PID,内存清零) ──
await new Promise(r=>setTimeout(r,2000));
const rp=spawn("node",["smoke-crash-worker.noindex.mjs","recover",dir,tag],{stdio:["ignore","pipe","pipe"]});
let rout="";rp.stdout.on("data",d=>rout+=d);
let rerr="";rp.stderr.on("data",d=>rerr+=d);
const rc=await new Promise(res=>rp.on("close",code=>res(code)));
ok(`recover进程退出码0(${rout.trim()}${rc!==0?" stderr:"+rerr.slice(0,200):""})`,rc===0);

// ── 阶段4: 飞书行数核验(decision直写+两条恢复补写=3) ──
await new Promise(r=>setTimeout(r,3000));
const n=await countRows(tag);
ok(`飞书三行精确,实读${n}`,n===3);

// ── 阶段5: spawn replay进程重放全部三事件,零新增为幂等实证 ──
const pp=spawn("node",["smoke-crash-worker.noindex.mjs","replay",dir,tag],{stdio:["ignore","pipe","pipe"]});
const pc=await new Promise(res=>pp.on("close",code=>res(code)));
ok("replay进程退出码0",pc===0);
await new Promise(r=>setTimeout(r,3000));
const n2=await countRows(tag);
ok(`跨进程重放零双写,实读${n2}=3`,n2===3);

rmSync(dir,{recursive:true,force:true});
console.log(log.join("\n"));
console.log(`rows=${n2} tag=D-${tag} mode=real-process-SIGKILL`);
