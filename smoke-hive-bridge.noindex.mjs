// H23 冒烟：hive桥→真实飞书hive话题表（隔离测试base）。
// 验证：直写/离线滞留/恢复按序补写/幂等去重/原件回读一致。虚构数据，隔离空间。
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {build} from "esbuild";
const run=promisify(execFile);
const LC="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const TABLE="tblo9YA2MNwyqBLj"; // hive话题
const result=await build({stdin:{contents:'export * from "./src/prism-hive-bridge";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

async function lark(args){
  const {stdout}=await run(LC,["--profile","cli_aa69fa3d8eb85cf6","base",...args,"--as","user","--format","json"],{maxBuffer:1024*1024*8});
  const x=JSON.parse(stdout);
  if(!x.ok)throw new Error("lark: "+(x.error?.message??"unknown"));
  return x.data;
}
// 真实 sink：事件写 hive话题表。话题编号=幂等键（BRG-决策-类型-时刻）。
function larkSink(){
  let down=false;
  return {
    setDown(v){down=v;},
    async write(rec){
      if(down)throw new Error("simulated outage");
      const fields={
        "话题编号":rec.idemKey.slice(0,90),
        "议题编号":rec.decisionId,
        "类型":`桥接-${rec.kind}`,
        "状态":"已同步",
        "发起席位":String(rec.payload.assignee??rec.payload.seat??"主理人").slice(0,40),
        "参与席位":String(rec.payload.participants??"").slice(0,80),
        "创建时间":String(rec.at),
      };
      await lark(["+record-upsert","--base-token",BASE,"--table-id",TABLE,"--json",JSON.stringify(fields)]);
      return {ok:true};
    },
  };
}
const tag=`H23${Date.now()%100000}`;
const sink=larkSink();
const b=p.createHiveBridge({sink});
const log=[];
const ok=(name,cond)=>{log.push(`${cond?"PASS":"FAIL"} ${name}`); if(!cond)process.exitCode=1;};

// 1) 直写
await b.emit({decisionId:`D-${tag}`,kind:"decision",payload:{seat:"主理人",participants:"M02,Grok"},at:1});
ok("在线直写成功",(await b.flush()).flushed!==false&&b.outbox().length===0);
// 2) 离线滞留
sink.setDown(true);
await b.emit({decisionId:`D-${tag}`,kind:"dispatch",payload:{assignee:"M02"},at:2});
await b.emit({decisionId:`D-${tag}`,kind:"delivery",payload:{assignee:"M02"},at:3});
ok("离线滞留两条",b.outbox().length===2);
// 3) 滞留期新事件不插队（sink已恢复但未flush）
sink.setDown(false);
await b.emit({decisionId:`D-${tag}`,kind:"review",payload:{seat:"M03"},at:4});
ok("滞留期新事件排队未直写",b.outbox().length===3);
// 4) flush补写
const f=await b.flush();
ok("flush全部补写",f.flushed===true&&b.outbox().length===0);
// 5) 幂等：重复emit同事件
await b.emit({decisionId:`D-${tag}`,kind:"review",payload:{seat:"M03"},at:4});
ok("重复事件去重不再写",b.outbox().length===0);
// 6) 飞书原件回读核验
await new Promise(r=>setTimeout(r,3000));
const data=await lark(["+record-list","--base-token",BASE,"--table-id",TABLE,"--filter-json",
  JSON.stringify({conjunction:"and",conditions:[{field_name:"议题编号",operator:"is",value:`D-${tag}`}]}),"--page-size","20"]);
const rows=(data?.data??[]);
const fields=data?.fields??[];
const ti=fields.indexOf("类型");
const kinds=rows.map(r=>String(r[ti]??"")).sort();
ok("原件回读四条事件齐全",rows.length===4&&["桥接-decision","桥接-delivery","桥接-dispatch","桥接-review"].every(k=>kinds.includes(k)));
console.log(log.join("\n"));
console.log(`rows=${rows.length} tag=${tag}`);
