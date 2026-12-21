// lark-cli 正式日报宿主传输适配（1523F/1530F 复核修正）：为
// dailyReportHostAdapter 注入真实原语——明确目标表、受限三键查全分页、
// 原始列精确映射、幂等只新增、按行回读。
// 契约依据（离线实证，不发任何云请求）：
//   · ~/.codex/skills/lark-base|lark-unified references + src/prism-knowledge-lark.ts
//     （H48 正式采集器实证代码）三方一致：
//     - +record-list --filter-json 用 tuple 协议 {"logic":"and","conditions":[[字段,操作符,值]]}；
//       文本全等 "=="，select "intersects"+选项名数组，日期 "==" "ExactDate(YYYY-MM-DD)"。
//       注意：对象形 {conjunction,conditions:[{field_name,...}]} 是 +data-query DSL，
//       不是 record-list 协议——1530F 复核修正点。
//     - 分页用 --limit(1..200)+--offset，has_more 在返回 data 内；无 page-token。
//     - 返回矩阵 {data:行[][],fields:列名[],record_id_list:[],has_more}（--format json）。
//     - 新增只走 +record-batch-create --json '{"create_records":[{...}]}'；
//       +record-upsert/record-batch-update 一律不得出现在只新增路径。
//     - --as 身份必须由主线显式指定（cliAs），禁止固定 user 或回落其他账号。
//   · 纪律：原子幂等只新增与查全分页能力不假定不硬编码——证据只来自主线注入
//     transportEvidence；无证据→宿主 missing 明列具体原因→suspended 交主线。
//   · 定位列字段类型必须显式声明（fieldTypes）：text/select/date 决定过滤与
//     CellValue 编码，不猜不默认；date 型列写入需主线注入 encodeDate 编码
//     实证，缺席构造即拒——明确版本不支持的场景在此拦截。
//   · 行标识为不透明字符串：缺失/与行数不齐/非字符串/回读不符即抛，不数值折叠。

import {DAILY_REPORT_COLUMNS,DAILY_REPORT_TRIPLE} from "./prism-feishu-store";
import type {DailyReportHostDeps} from "./prism-feishu-store";

export type ExecFn=(bin:string,args:string[])=>Promise<{stdout:string}>;
// text=文本全等；select=单选（多选列身份歧义，不支持）；date=日期（ExactDate 过滤）
export type LarkFieldType="text"|"select"|"date"|"multiselect";
export interface LarkDailyInsertOpts{
  exec:ExecFn;
  profile:string;                    // lark-cli 凭据档案——凭据不出 lark-cli 加密存储
  cliAs:string;                      // --as 身份——主线按现有授权显式指定，禁固定 user
  baseToken:string;                  // 明确目标底座
  tableId:string;                    // 明确目标表
  bin?:string;
  pageSize?:number;                  // record-list --limit，钳制 1..200（上限实证）
  fieldTypes:{                       // 定位三列真实字段类型——必须显式声明
    store:LarkFieldType;platform:LarkFieldType;businessDay:LarkFieldType;
  };
  // date 型定位列 CellValue 编解码——主线按真实字段格式实证注入；
  // encode 写入、decode 读回归一化，缺一即构造拒绝（双向缺一不可）
  dateCodec?:{encode:(value:string)=>unknown;decode:(cell:unknown)=>string};
  transportEvidence?:{
    idempotentInsertOnly?:boolean;   // 原子幂等只新增（唯一约束/串行化证据）
    fullPagination?:boolean;         // --limit/--offset 查全分页已验证
  };
}

const HC=DAILY_REPORT_COLUMNS;
const REQUIRED_COLUMNS=[HC.store,HC.platform,HC.businessDay,...DAILY_REPORT_TRIPLE] as const;
const MAX_PAGE=50; // 与 prism-knowledge-lark scanKind 同上限：超限即 list_incomplete

export function larkDailyInsertDeps(opts:LarkDailyInsertOpts):DailyReportHostDeps{
  const missingCfg:string[]=[];
  if(!opts.profile)missingCfg.push("profile");
  if(!opts.cliAs||/\s/.test(String(opts.cliAs)))missingCfg.push("cliAs（显式 --as 身份，禁固定 user）");
  if(!opts.baseToken)missingCfg.push("baseToken");
  if(!opts.tableId)missingCfg.push("tableId");
  const ft=opts.fieldTypes;
  if(!ft)missingCfg.push("fieldTypes（定位三列字段类型声明）");
  else for(const k of ["store","platform","businessDay"] as const){
    const t=ft[k];
    if(t!=="text"&&t!=="select"&&t!=="date"&&t!=="multiselect")missingCfg.push(`fieldTypes.${k}`);
  }
  if(missingCfg.length)
    throw new Error("宿主接入配置缺项："+missingCfg.join("、")+"——不猜不默认，拒绝接入");
  // 明确版本不支持的场景：多选列不能作身份定位（三键读回歧义）
  const multiCols=(Object.keys(ft) as (keyof typeof ft)[]).filter(k=>ft[k]==="multiselect");
  if(multiCols.length)
    throw new Error("定位列含多选类型（"+multiCols.join("、")+")——多选列身份歧义，本适配不支持，拒绝接入");
  // date 型定位列 CellValue 编解码未证实——构造即拒，明确交主线
  const dateCols=(Object.keys(ft) as (keyof typeof ft)[]).filter(k=>ft[k]==="date");
  if(dateCols.length&&(!opts.dateCodec||typeof opts.dateCodec.encode!=="function"||typeof opts.dateCodec.decode!=="function"))
    throw new Error("定位列含 date 型（"+dateCols.join("、")+")而未提供 dateCodec{encode,decode}——"
      +"日期 CellValue 编解码未证实，拒绝接入；请主线按真实字段类型注入");
  const bin=opts.bin??"lark-cli";
  const pageSize=Math.min(Math.max(opts.pageSize??200,1),200);
  const base=["--profile",opts.profile,"base"];
  async function call(args:string[]):Promise<unknown>{
    const out=await opts.exec(bin,[...base,...args,"--as",opts.cliAs,"--format","json"]);
    const x=JSON.parse(out.stdout) as {ok?:boolean;error?:{message?:string};data?:unknown};
    if(!x.ok)throw new Error("lark-cli: "+(x.error?.message??"unknown"));
    return x.data;
  }
  // tuple 过滤条件：按声明字段类型生成——text "==" / select "intersects"+数组 / date ExactDate
  function cond(col:string,type:LarkFieldType,value:string):unknown[]{
    if(type==="date")return [col,"==","ExactDate("+value+")"];
    if(type==="select")return [col,"intersects",[value]];
    return [col,"==",value];
  }
  // 矩阵形态：--format json 返回 {data:行[][],fields:列名[],record_id_list:[],has_more}
  type Matrix={fields:string[];rows:unknown[][];ids:string[];hasMore:boolean};
  function matrixOf(data:unknown,requireIds:boolean):Matrix{
    const d=data as {data?:unknown[][];fields?:string[];record_id_list?:unknown[];has_more?:boolean};
    const fields=(d?.fields??[]) as string[];
    // 原始列精确映射：六列必须按名在列清单——缺列即结构不符，不猜不补
    for(const c of REQUIRED_COLUMNS)
      if(!fields.includes(c))throw new Error("目标表结构不符：缺列「"+c+"」");
    const rows=(d?.data??[]) as unknown[][];
    const idsRaw=d?.record_id_list;
    const ids:string[]=[];
    if(rows.length&&Array.isArray(idsRaw)){
      for(const id of idsRaw){
        if(typeof id!=="string"||!id)
          throw new Error("行标识类型异常——须为不透明字符串，绝不按数值折叠");
        ids.push(id);
      }
      if(ids.length!==rows.length)throw new Error("行标识清单与行数不齐——不得按位置猜测");
    }
    if(requireIds&&rows.length&&!ids.length)
      throw new Error("行标识清单缺失——不得按位置猜测");
    return {fields,rows,ids,hasMore:d?.has_more===true};
  }
  // CellValue 按声明类型解码归一化：text 原样 / select 单选解首元 / date 走注入 decode
  const colType:Record<string,LarkFieldType>={
    [HC.store]:ft.store,[HC.platform]:ft.platform,[HC.businessDay]:ft.businessDay,
  };
  function decodeCell(col:string,cell:unknown):string{
    const t=colType[col]??"text";
    if(t==="date")return opts.dateCodec!.decode(cell);
    if(t==="select"){
      if(Array.isArray(cell))return cell.length?String(cell[0]):"";
      return cell==null?"":String(cell);
    }
    return cell==null?"":String(cell);
  }
  function rowOf(fields:string[],row:unknown[],recordId:string):Record<string,unknown>{
    const obj:Record<string,unknown>={recordId};
    for(const c of REQUIRED_COLUMNS){
      const raw=row[fields.indexOf(c)];
      obj[c]=colType[c]?decodeCell(c,raw):raw;
    }
    return obj;
  }
  async function scanPage(
    q:{store:string;platform:string;businessDay:string},cursor?:string,
  ):Promise<{rows:Record<string,unknown>[];next?:string|null}>{
    // cursor=offset 字符串；非法游标即拒绝
    const offset=cursor?Number(cursor):0;
    if(!Number.isInteger(offset)||offset<0)throw new Error("分页游标非法");
    const filter={logic:"and",conditions:[
      cond(HC.store,ft.store,q.store),
      cond(HC.platform,ft.platform,q.platform),
      cond(HC.businessDay,ft.businessDay,q.businessDay),
    ]};
    const args=["+record-list","--base-token",opts.baseToken,"--table-id",opts.tableId,
      "--filter-json",JSON.stringify(filter),"--limit",String(pageSize),"--offset",String(offset)];
    const m=matrixOf(await call(args),true);
    if(!m.rows.length&&m.hasMore)
      throw new Error("list_incomplete: 空页但 has_more 仍为真——不能当完整列表");
    return {rows:m.rows.map((r,i)=>rowOf(m.fields,r,m.ids[i])),
      next:m.hasMore?String(offset+m.rows.length):null};
  }
  async function scanAll(q:{store:string;platform:string;businessDay:string}){
    const rows:Record<string,unknown>[]=[];let cursor:string|undefined;
    for(let page=0;page<MAX_PAGE;page++){
      const p=await scanPage(q,cursor);
      rows.push(...p.rows);
      if(!p.next)return rows;
      if(p.next===cursor)throw new Error("分页游标重复");
      cursor=p.next;
    }
    throw new Error("list_incomplete: 分页超过 "+MAX_PAGE+" 页仍未结束——不能当完整列表");
  }
  function encodeCell(_col:string,type:LarkFieldType,value:unknown):unknown{
    if(type==="select")return [value];
    if(type==="date")return opts.dateCodec!.encode(String(value));
    return value;
  }
  function ridOf(data:unknown):string|null{
    const d=data as {record_id_list?:unknown;record?:{record_id_list?:unknown};records?:{record_id?:unknown}[]};
    const rid=(d?.record_id_list as unknown[]|undefined)?.[0]
      ??(d?.record?.record_id_list as unknown[]|undefined)?.[0]
      ??d?.records?.[0]?.record_id;
    return typeof rid==="string"&&rid?rid:null;
  }
  async function insertOnly(fields:Record<string,unknown>){
    // 幂等只新增：先按定位三键查存在——重复调用不重复建行；
    // 只走 +record-batch-create，绝不以 upsert/update 冒充。
    const q={store:String(fields[HC.store]??""),platform:String(fields[HC.platform]??""),
      businessDay:String(fields[HC.businessDay]??"")};
    const existing=await scanAll(q);
    if(existing.length)return {ok:false,reason:"exists"};
    const cell:Record<string,unknown>={
      [HC.store]:encodeCell(HC.store,ft.store,fields[HC.store]),
      [HC.platform]:encodeCell(HC.platform,ft.platform,fields[HC.platform]),
      [HC.businessDay]:encodeCell(HC.businessDay,ft.businessDay,fields[HC.businessDay]),
    };
    for(const f of DAILY_REPORT_TRIPLE)cell[f]=fields[f];
    const data=await call(["+record-batch-create","--base-token",opts.baseToken,"--table-id",opts.tableId,
      "--json",JSON.stringify({create_records:[cell]})]);
    const rid=ridOf(data);
    return rid?{ok:true,recordId:rid}:{ok:false,reason:"create未回行标识"};
  }
  async function readById(recordId:string){
    const data=await call(["+record-get","--base-token",opts.baseToken,"--table-id",opts.tableId,
      "--record-id",recordId]);
    const m=matrixOf(data,false);
    if(!m.rows.length)return null;
    // 回读行标识若在场必须与所问一致；缺席时以查询入参为凭（按行回读身份即所问）
    if(m.ids.length&&m.ids[0]!==recordId)throw new Error("回读行标识与所问不符");
    return rowOf(m.fields,m.rows[0],recordId);
  }
  return {
    scanPage,insertOnly,readById,
    evidence:{
      idempotentInsertOnly:opts.transportEvidence?.idempotentInsertOnly===true,
      fullPagination:opts.transportEvidence?.fullPagination===true,
    },
  };
}
