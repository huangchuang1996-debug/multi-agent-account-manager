import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H49-F 1523F/1530F 真实宿主传输适配专项（契约独立于实现）：
// 虚构 lark-cli 后端按已装技能文档+prism-knowledge-lark 实证契约解析 argv——
// tuple filter、--limit/--offset+has_more、+record-batch-create、+record-get、
// --as 显式身份。全程离线，不发任何云请求。
const result=await build({stdin:{contents:'export * as store from "./src/prism-feishu-store";export * as di from "./src/prism-lark-daily-insert";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const {store,di}=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const DAY="2026-12-20";
const HC=store.DAILY_REPORT_COLUMNS;
const SCHEMA=[HC.store,HC.platform,HC.businessDay,"曝光人数","新增收藏","新增评价"];
const FT={store:"text",platform:"text",businessDay:"text"};
const hloc=(over={})=>({store:"store-shh",platform:"douyin-laike",businessDay:DAY,...over});
const hpayload=(over={})=>({metrics:{"曝光人数":120,"新增收藏":45,"新增评价":9},approved:true,
  declaredStore:"store-shh",declaredDay:DAY,batchId:"batch-1523",...over});
const seedRow=(rid,store,platform,day,metrics,extra={})=>({recordId:rid,fields:{
  [HC.store]:store,[HC.platform]:platform,[HC.businessDay]:day,...metrics,...extra}});

// 虚构 lark-cli 后端：按文档契约解析 argv；矩阵返回 {data:{data,fields,record_id_list,has_more}}。
// banned：upsert/update/delete/单数create 一律不得出现于只新增路径。
const fakeLark=({schema=SCHEMA,rows=[],bombCreate=false,numericIds=false,stuckEmpty=false,limitCap=200}={})=>{
  const table=new Map(rows.map(r=>[r.recordId,{...r.fields}]));
  let seq=0;
  const calls={list:0,create:0,get:0,banned:0};
  const history=[];
  const BANNED=new Set(["+record-upsert","+record-batch-update","+record-delete","+record-create","+record-update"]);
  const matchCond=(f,[field,op,value])=>{
    const cell=f[field];
    if(op==="=="){
      if(typeof value==="string"&&value.startsWith("ExactDate("))return cell===value.slice(10,-1);
      return cell===value;
    }
    if(op==="intersects"){
      if(Array.isArray(value))return Array.isArray(cell)?value.some(v=>cell.includes(v)):value.includes(cell);
      return String(cell??"").includes(String(value));
    }
    throw new Error("虚构后端不支持操作符 "+op);
  };
  const exec=async(bin,args)=>{
    history.push(args.join(" "));
    const cmd=args.find(a=>a.startsWith("+"));
    const flag=f=>{const i=args.indexOf(f);return i>=0?args[i+1]:undefined;};
    if(BANNED.has(cmd)){calls.banned++;throw new Error("非只新增命令不得出现："+cmd);}
    if(cmd==="+record-list"){
      calls.list++;
      const filter=JSON.parse(flag("--filter-json"));
      const limit=Math.min(+(flag("--limit")??100),limitCap);
      const offset=+(flag("--offset")??0);
      const match=[...table.entries()].filter(([,f])=>filter.conditions.every(c=>matchCond(f,c)));
      if(stuckEmpty)return {stdout:JSON.stringify({ok:true,data:{fields:schema,data:[],record_id_list:[],has_more:true}})};
      const slice=match.slice(offset,offset+limit);
      const end=offset+slice.length;
      const hasMore=end<match.length;
      const ids=slice.map(([rid])=>numericIds?Number(rid.replace(/\D/g,""))||0:rid);
      return {stdout:JSON.stringify({ok:true,data:{fields:schema,
        data:slice.map(([,f])=>schema.map(c=>f[c])),record_id_list:ids,has_more:hasMore}})};
    }
    if(cmd==="+record-batch-create"){
      calls.create++;
      const body=JSON.parse(flag("--json"));
      const cell=body.create_records[0];
      const rid="recN"+(++seq);
      table.set(rid,{...cell});
      if(bombCreate)throw new Error("network-timeout");
      return {stdout:JSON.stringify({ok:true,data:{record_id_list:[rid]}})};
    }
    if(cmd==="+record-get"){
      calls.get++;
      const rid=flag("--record-id");
      const f=table.get(rid);
      if(!f)return {stdout:JSON.stringify({ok:true,data:{fields:schema,data:[],record_id_list:[],has_more:false}})};
      return {stdout:JSON.stringify({ok:true,data:{fields:schema,data:[schema.map(c=>f[c])],record_id_list:[rid],has_more:false}})};
    }
    throw new Error("unknown cmd "+cmd);
  };
  return {exec,table,calls,history};
};
const wire=(lark,evidence={idempotentInsertOnly:true,fullPagination:true},over={})=>{
  const deps=di.larkDailyInsertDeps({exec:lark.exec,profile:"p1",cliAs:"bot-isolated",
    baseToken:"basX",tableId:"tblDaily",pageSize:2,fieldTypes:FT,
    transportEvidence:evidence,...over});
  return {deps,host:store.dailyReportHostAdapter(deps,{tableId:"tblDaily",businessDay:DAY})};
};

test("构造校验：目标表/身份/字段类型缺项即抛，date型无编码拒绝",async()=>{
  const lark=fakeLark();
  const base={exec:lark.exec,profile:"p1",cliAs:"bot",baseToken:"basX",tableId:"tblDaily",fieldTypes:FT};
  for(const [miss,want] of [
    [{profile:""},/profile/],[{cliAs:""},/cliAs/],[{cliAs:"a b"},/cliAs/],
    [{baseToken:""},/baseToken/],[{tableId:""},/tableId/],[{fieldTypes:undefined},/fieldTypes/],
    [{fieldTypes:{store:"text",platform:"text"}},/fieldTypes\.businessDay|businessDay/],
    [{fieldTypes:{...FT,businessDay:"number"}},/fieldTypes\.businessDay|businessDay/],
  ]){
    assert.throws(()=>di.larkDailyInsertDeps({...base,...miss}),want);
  }
  // 多选列身份歧义——明确不支持
  assert.throws(()=>di.larkDailyInsertDeps({...base,fieldTypes:{...FT,platform:"multiselect"}}),/多选|multiselect/);
  // date 型列无 dateCodec→构造即拒；注入编解码→通过
  assert.throws(()=>di.larkDailyInsertDeps({...base,fieldTypes:{...FT,businessDay:"date"}}),/dateCodec|未证实/);
  const ok=di.larkDailyInsertDeps({...base,fieldTypes:{...FT,businessDay:"date"},
    dateCodec:{encode:d=>"DateCell("+d+")",decode:c=>String(c).replace(/^DateCell\(/,"").replace(/\)$/,"")}});
  assert.ok(ok.scanPage,"注入编码后可构造");
});

test("过滤契约独立断言：tuple协议按字段类型生成，非对象DSL",async()=>{
  // text/select/date 混合类型——期望字面量独立给出
  const lark=fakeLark({rows:[seedRow("r1","store-shh","douyin-laike",DAY,{"曝光人数":1,"新增收藏":1,"新增评价":1})]});
  const deps=di.larkDailyInsertDeps({exec:lark.exec,profile:"p1",cliAs:"bot-isolated",
    baseToken:"basX",tableId:"tblDaily",pageSize:2,
    fieldTypes:{store:"select",platform:"text",businessDay:"date"},
    dateCodec:{encode:d=>"DateCell("+d+")",decode:c=>String(c).replace(/^DateCell\(/,"").replace(/\)$/,"")},
    transportEvidence:{idempotentInsertOnly:true,fullPagination:true}});
  const host=store.dailyReportHostAdapter(deps,{tableId:"tblDaily",businessDay:DAY});
  const r=await store.insertDailyReportRow(host,hloc(),hpayload());
  assert.equal(r.status,"exists","种子行命中→exists");
  const listCall=lark.history.find(h=>h.includes("+record-list"));
  const filterJson=listCall.match(/--filter-json (\{.*?\}) --limit/)?.[1];
  assert.deepEqual(JSON.parse(filterJson),{logic:"and",conditions:[
    [HC.store,"intersects",["store-shh"]],
    [HC.platform,"==","douyin-laike"],
    [HC.businessDay,"==","ExactDate("+DAY+")"],
  ]},"tuple过滤协议逐字节对齐文档");
  // --as 显式身份、offset/limit 分页参数在场
  assert.ok(listCall.includes("--as bot-isolated"),"--as 须显式注入身份");
  assert.ok(!listCall.includes("--as user"),"不得固定 user");
  assert.ok(listCall.includes("--offset 0")&&listCall.includes("--limit 2"));
});

test("传输无证据时明确拒绝：具体原因交主线",async()=>{
  const lark=fakeLark();
  const deps0=di.larkDailyInsertDeps({exec:lark.exec,profile:"p1",cliAs:"bot",baseToken:"basX",
    tableId:"tblDaily",fieldTypes:FT});
  const host=store.dailyReportHostAdapter(deps0,{tableId:"tblDaily",businessDay:DAY});
  assert.ok(host.missing.some(m=>/原子|idempotent/.test(m)),"缺原子证据须明列");
  assert.ok(host.missing.some(m=>/分页|fullPagination/.test(m)),"缺分页证据须明列");
  const r1=await store.insertDailyReportRow(host,hloc(),hpayload());
  assert.equal(r1.status,"suspended");
  assert.match(r1.detail,/证据/);
  assert.equal(lark.calls.create,0,"无证据零写入");
  const {host:host2}=wire(lark,{fullPagination:true});
  assert.equal((await store.insertDailyReportRow(host2,hloc(),hpayload())).status,"suspended","原子证据不足仍拒绝");
  assert.equal(lark.calls.create,0);
});

test("全流程：batch-create一次+按行回读+绝无upsert/update，写入恰六列",async()=>{
  const lark=fakeLark();
  const {host}=wire(lark);
  const r=await store.insertDailyReportRow(host,hloc(),hpayload());
  assert.equal(r.status,"inserted");
  assert.equal(lark.calls.create,1,"+record-batch-create 恰一次");
  assert.equal(lark.calls.banned,0,"upsert/update/delete/单数create 零调用");
  assert.ok(lark.calls.get>=1,"+record-get 按行回读");
  const written=[...lark.table.values()].find(f=>f[HC.store]==="store-shh"&&f[HC.businessDay]===DAY);
  assert.deepEqual(Object.keys(written).sort(),[...SCHEMA].sort(),"写入恰六列");
  assert.equal(written.batchId,undefined);assert.equal(written.source,undefined);
  // create 的 json 体是 create_records 包装
  const createCall=lark.history.find(h=>h.includes("+record-batch-create"));
  assert.ok(createCall.includes('"create_records"'),"批量创建协议包装");
});

test("select/date 列写入按 CellValue 编码，text 原样",async()=>{
  const lark=fakeLark({schema:[HC.store,HC.platform,HC.businessDay,"曝光人数","新增收藏","新增评价"]});
  // 恒等 codec+调用计数：证明编解码双向接线；真实变换由主线实证注入
  let enc=0,dec=0;
  const codec={encode:d=>{enc++;return d},decode:c=>{dec++;return String(c)}};
  const deps=di.larkDailyInsertDeps({exec:lark.exec,profile:"p1",cliAs:"bot",
    baseToken:"basX",tableId:"tblDaily",pageSize:50,
    fieldTypes:{store:"select",platform:"text",businessDay:"date"},
    dateCodec:codec,
    transportEvidence:{idempotentInsertOnly:true,fullPagination:true}});
  const host=store.dailyReportHostAdapter(deps,{tableId:"tblDaily",businessDay:DAY});
  const r=await store.insertDailyReportRow(host,hloc(),hpayload());
  assert.equal(r.status,"inserted","写后读回三键复核须经decode归一化");
  assert.ok(enc>=1,"date列写入经codec.encode");
  assert.ok(dec>=1,"date列读回经codec.decode");
  const cell=[...lark.table.values()][0];
  assert.deepEqual(cell[HC.store],["store-shh"],"select 列写数组");
  assert.equal(cell[HC.platform],"douyin-laike","text 列写原字符串");
  assert.equal(cell[HC.businessDay],DAY,"codec决定写入形态（此处恒等）");
});

test("超时重查：create落地后网络断→check-first，重入见行即exists，绝不重发",async()=>{
  const lark=fakeLark({bombCreate:true});
  const {host}=wire(lark);
  assert.equal((await store.insertDailyReportRow(host,hloc(),hpayload())).status,"check-first","写后传输超时→先查后判");
  assert.equal((await store.insertDailyReportRow(host,hloc(),hpayload())).status,"exists","重入查见已落地行");
  assert.equal(lark.calls.create,1,"全程一次 create");
});

test("同键部分已有：部分值行占位不覆盖，create零调用，原行不变",async()=>{
  const partial=seedRow("r1","store-shh","douyin-laike",DAY,{"曝光人数":120});
  const lark=fakeLark({rows:[partial]});
  const {host}=wire(lark);
  const r=await store.insertDailyReportRow(host,hloc(),hpayload());
  assert.equal(r.status,"exists");
  assert.equal(lark.calls.create,0);
  assert.deepEqual(lark.table.get("r1"),{...partial.fields},"原行不变");
});

test("跨页冲突：两行分属两页→offset查尽后判ambiguous不写",async()=>{
  const a=seedRow("r1","store-shh","douyin-laike",DAY,{"曝光人数":1,"新增收藏":1,"新增评价":1});
  const b=seedRow("r2","store-shh","douyin-laike",DAY,{"曝光人数":2,"新增收藏":2,"新增评价":2});
  const lark=fakeLark({rows:[a,b]});
  const {host}=wire(lark,{idempotentInsertOnly:true,fullPagination:true},{pageSize:1});
  const r=await store.insertDailyReportRow(host,hloc(),hpayload());
  assert.equal(r.status,"ambiguous","跨页重复→挂起不写");
  assert.equal(lark.calls.create,0);
  assert.ok(lark.calls.list>=2,"必须翻页查尽");
  assert.ok(lark.history.filter(h=>h.includes("+record-list")).some(h=>h.includes("--offset 1")),"offset 翻页实证");
});

test("多页正常扫描：三行两页全查尽后正常插入",async()=>{
  const rows=[1,2,3].map(i=>seedRow("x"+i,"store-OTHER","douyin-laike",DAY,{"曝光人数":i,"新增收藏":i,"新增评价":i}));
  const lark=fakeLark({rows}); // 均为异店行——三键过滤不命中
  const {host}=wire(lark,{idempotentInsertOnly:true,fullPagination:true},{pageSize:2});
  const r=await store.insertDailyReportRow(host,hloc(),hpayload());
  assert.equal(r.status,"inserted","异店行不干扰三键判定");
});

test("标识列类型：行标识为不透明字符串，数字型/缺失/不齐即拒绝",async()=>{
  const lark1=fakeLark({numericIds:true,rows:[seedRow("r7","store-shh","douyin-laike",DAY,{"曝光人数":1,"新增收藏":1,"新增评价":1})]});
  const {host:h1}=wire(lark1);
  assert.equal((await store.insertDailyReportRow(h1,hloc(),hpayload())).status,"check-first","数字型标识不受信任");
  assert.equal(lark1.calls.create,0);
  const lark2=fakeLark({rows:[
    seedRow("007","store-shh","douyin-laike",DAY,{"曝光人数":1,"新增收藏":1,"新增评价":1}),
    seedRow("0007","store-shh","douyin-laike",DAY,{"曝光人数":2,"新增收藏":2,"新增评价":2}),
  ]});
  const {host:h2}=wire(lark2);
  assert.equal((await store.insertDailyReportRow(h2,hloc(),hpayload())).status,"ambiguous","前导零标识不得混淆");
  const lark3=fakeLark();
  const {host:h3}=wire(lark3);
  const r=await store.insertDailyReportRow(h3,hloc(),hpayload());
  assert.equal(r.status,"inserted");
  const getCall=lark3.history.find(h=>h.includes("+record-get"));
  assert.ok(getCall.includes("--record-id "+r.recordId),"按回执原样标识回读");
});

test("原始列精确映射与分页完整性：缺列/空页has_more/超页上限即拒绝",async()=>{
  const lark1=fakeLark({schema:SCHEMA.filter(c=>c!=="新增评价")});
  const {host:h1}=wire(lark1);
  assert.equal((await store.insertDailyReportRow(h1,hloc(),hpayload())).status,"check-first","缺列不猜不补");
  assert.equal(lark1.calls.create,0);
  const lark2=fakeLark({stuckEmpty:true});
  const {host:h2}=wire(lark2);
  assert.equal((await store.insertDailyReportRow(h2,hloc(),hpayload())).status,"check-first","空页+has_more→list_incomplete");
  assert.equal(lark2.calls.create,0);
});
