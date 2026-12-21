// H51D1 飞书日报原表导出统一解析校验（真实命令输出与文件读取同一映射）。
// 承接主线 scripts/h49-verify-feed-entry.mjs 的两处缺陷修复：
//   1) 原生命令封装 {ok:true,data:{fields,data,record_id_list}} 误判"导出结构不符"——
//      本模块统一拆封：envelope/平铺矩阵/行对象数组三种形态同一归一；
//   2) 严格校验：空日期、缺行号、负数指标、错误封装一律拒绝（逐行定位到序号）。
// 保留既有兼容：平铺矩阵与行对象数组形态不变可用；文本段数组单元格照常取值。
// 本模块纯解析不写任何远端；脚本侧严禁强制替换 ports.feishu 绕过正式宿主。

import {strictDayCell,strictRecordId} from "./prism-daily-cell-rules";

export const EXPORT_COLS={store:"门店",platform:"平台",businessDay:"业务日期"} as const;
export const EXPORT_METRICS=["曝光人数","新增收藏","新增评价"] as const;

export interface DailyExportRow{
  recordId:string;
  store:string;platform:string;businessDay:string;key3:string;
  metrics:Record<string,number|null>;
  frozen:boolean;source?:string;revision?:number;capturedAt?:number;
  raw:Record<string,unknown>;
}
export interface ParsedDailyExport{
  rows:DailyExportRow[];
  form:"array"|"matrix";
}

export class ExportParseError extends Error{}

function isObj(v:unknown):v is Record<string,unknown>{return typeof v==="object"&&v!==null&&!Array.isArray(v);}
// 飞书文本单元格常见形态：字符串/数字/文本段数组[{text:…}]。
export function cellText(v:unknown):string{
  if(v===null||v===undefined)return "";
  if(Array.isArray(v)){
    return v.map(seg=>{
      if(seg&&typeof seg==="object"&&!Array.isArray(seg)){
        const t=(seg as Record<string,unknown>).text??(seg as Record<string,unknown>).name;
        if(t!==undefined&&t!==null)return String(t);
      }
      return seg===null||seg===undefined?"":String(seg);
    }).join("").trim();
  }
  return String(v).trim();
}

interface MatrixShape{fields:unknown[];rows:unknown[];ids:unknown[]}
// 拆封：{ok:true,data:{fields,data,record_id_list}} 原生命令封装、平铺矩阵、行对象数组。
// 错误封装（ok 非 true、data 为非矩阵对象、缺 fields/data 矩阵、嵌套过深）一律拒绝。
function normalize(input:unknown):{kind:"array";rows:unknown[]}|{kind:"matrix";m:MatrixShape}{
  if(Array.isArray(input))return {kind:"array",rows:input};
  if(!isObj(input))throw new ExportParseError("错误封装：导出必须是对象或行数组");
  if("ok" in input&&input.ok!==true)throw new ExportParseError(`错误封装：ok=${String(input.ok)} 非 true`);
  let node:Record<string,unknown>=input;let depth=0;
  while(isObj(node)&&!("fields" in node)&&"data" in node){
    const d=node.data;
    if(Array.isArray(d))throw new ExportParseError("错误封装：data 直接为数组但缺 fields 矩阵");
    if(!isObj(d))throw new ExportParseError("错误封装：data 缺矩阵结构");
    if("ok" in d&&d.ok!==true)throw new ExportParseError("错误封装：内层 ok 非 true");
    node=d;depth++;
    if(depth>5)throw new ExportParseError("错误封装：嵌套过深");
  }
  if(isObj(node)&&Array.isArray(node.fields)&&Array.isArray(node.data))
    return {kind:"matrix",m:{fields:node.fields,rows:node.data,ids:Array.isArray(node.record_id_list)?node.record_id_list:[]}};
  throw new ExportParseError("错误封装：缺 fields/data 矩阵或行对象数组");
}

function metricCell(f:string,v:unknown,index:number):number|null{
  if(v===null||v===undefined)return null;
  if(typeof v==="number"){
    if(!Number.isFinite(v))throw new ExportParseError(`第${index}行指标 ${f} 非有限数值`);
    if(v<0)throw new ExportParseError(`第${index}行指标 ${f} 为负数，拒绝`);
    if(!Number.isSafeInteger(v))throw new ExportParseError(`第${index}行指标 ${f} 非整数，拒绝`);
    return v;
  }
  return null; // 文本/空单元格按缺值 null 保留（齐全性由核验层判定）
}

const DAY_RE=/^20\d\d-\d\d-\d\d$/;
function validateRow(obj:Record<string,unknown>,index:number):DailyExportRow{
  // H51Z2 统一规则（与宿主读口同源）：行号严格——null/空白/首尾空格/字面 null 拒，不 trim 洗白。
  const idRaw=obj.recordId??obj["记录ID"];
  if(idRaw===undefined||idRaw===null||idRaw==="")throw new ExportParseError(`第${index}行缺行号（记录ID）`);
  const recordId=strictRecordId(idRaw);
  if(!recordId)throw new ExportParseError(`第${index}行行号非法：${JSON.stringify(idRaw).slice(0,40)}`);
  const store=cellText(obj[EXPORT_COLS.store]);
  const platform=cellText(obj[EXPORT_COLS.platform]);
  // 业务日：整串严格匹配（不 slice 截断）；飞书日期字段毫秒时间戳按北京时间归一。
  const dayCell=obj[EXPORT_COLS.businessDay];
  if(dayCell===undefined||dayCell===null||cellText(dayCell)==="")throw new ExportParseError(`第${index}行（${recordId}）空业务日期`);
  const dayRaw=strictDayCell(Array.isArray(dayCell)&&dayCell.every(x=>x&&typeof x==="object")?cellText(dayCell):dayCell);
  if(!dayRaw||!DAY_RE.test(dayRaw))throw new ExportParseError(`第${index}行（${recordId}）业务日期非法：${String(cellText(dayCell)).slice(0,32)}`);
  const metrics:Record<string,number|null>={};
  for(const f of EXPORT_METRICS)metrics[f]=metricCell(f,obj[f],index);
  const cap=obj["采集时间"];
  const capMs=typeof cap==="number"?cap:typeof cap==="string"?Date.parse(cap):NaN;
  return {
    recordId,store,platform,businessDay:dayRaw,
    key3:[store,platform,dayRaw].join("/"),
    metrics,
    frozen:obj["冻结"]===true||obj.frozen===true,
    source:cellText(obj["来源"])||undefined,
    revision:typeof obj["写入方版本"]==="number"?obj["写入方版本"]:undefined,
    capturedAt:Number.isFinite(capMs)?capMs:undefined,
    raw:obj,
  };
}

// 统一入口：三种形态同一归一；任一校验失败抛 ExportParseError（逐行序号）。
export function parseFeishuDailyExport(input:unknown):ParsedDailyExport{
  const n=normalize(input);
  if(n.kind==="array"){
    const rows=n.rows.map((r,i)=>{
      if(!isObj(r))throw new ExportParseError(`第${i+1}行不是对象行`);
      return validateRow(r,i+1);
    });
    assertUniqueIds(rows);
    return {rows,form:"array"};
  }
  const {fields,rows,ids}=n.m;
  const names=fields.map(f=>cellText(f));
  if(names.some(f=>!f))throw new ExportParseError("错误封装：fields 含空列名");
  const out=rows.map((row,i)=>{
    const obj:Record<string,unknown>={};
    if(Array.isArray(row)){
      names.forEach((f,k)=>{obj[f]=row[k];});
    }else if(isObj(row)){
      for(const f of names)obj[f]=row[f];
      // 对象行可能自带矩阵外列（记录ID/冻结/来源等），保留原始键。
      for(const [k,v] of Object.entries(row))if(!(k in obj))obj[k]=v;
    }else throw new ExportParseError(`第${i+1}行既不是数组也不是对象`);
    if(obj.recordId===undefined&&obj["记录ID"]===undefined){
      const id=ids[i];
      if(id!==undefined&&id!==null)obj.recordId=id;
    }
    return validateRow(obj,i+1);
  });
  if(ids.length&&ids.length!==rows.length)throw new ExportParseError(`record_id_list(${ids.length}) 与行数(${rows.length}) 不一一对应`);
  assertUniqueIds(out);
  return {rows:out,form:"matrix"};
}

// H51Z2：重复行号=行身份不可信，整份拒绝（逐号定位）。
function assertUniqueIds(rows:DailyExportRow[]){
  const seen=new Map<string,number>();
  rows.forEach((r,i)=>{
    const prev=seen.get(r.recordId);
    if(prev!==undefined)throw new ExportParseError(`第${i+1}行行号 ${r.recordId} 与第${prev}行重复——行身份不可信`);
    seen.set(r.recordId,i+1);
  });
}
