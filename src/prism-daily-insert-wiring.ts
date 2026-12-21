// 正式日报原表接线就绪只读审计（1742F）：对照 larkDailyInsertDeps 适配
// 原表准确列类型。输入为 W02 导出契约证据（离线 JSON/矩阵形态）＋期望清单
// ＋主线声明的字段类型；输出 ready 接线或具体阻塞——缺唯一目标或字段类型
// 证据不足/冲突即 blocked，逐项明列。
// 纪律：只读查证、绝不自动选表、绝不写入；离线导出无法正向证明 lark 字段
// 类型——准确类型只能来自主线按 +field-list 实证后的显式声明，本审计做
// 一致性核对（声明与导出取值形状硬冲突即拒）；type 证据缺口恒如实交主线。

import {DAILY_REPORT_COLUMNS,DAILY_REPORT_TRIPLE} from "./prism-feishu-store";
import type {LarkFieldType} from "./prism-lark-daily-insert";

const HC=DAILY_REPORT_COLUMNS;
const LOCATOR=[HC.store,HC.platform,HC.businessDay] as const;
const DAY_RE=/^\d{4}-\d{2}-\d{2}$/;
const ISO_LIKE_RE=/^\d{4}-\d{2}-\d{2}T/;

export interface WiringBlocker{code:string;detail:string}
export interface WiringVerdict{
  verdict:"ready"|"blocked";
  wiring?:{
    baseToken:string;tableId:string;
    fieldTypes:{store:LarkFieldType;platform:LarkFieldType;businessDay:LarkFieldType};
    columns:{locator:readonly string[];triple:readonly string[]};
    gaps:string[];   // 仍需主线实证补齐的缺口（不构成阻塞但不完备）
  };
  blockers:WiringBlocker[];
  evidence:string[]; // 形态查证记录（供主线复核，不作类型断言）
}

type Shape="array"|"number"|"dayString"|"isoString"|"otherString"|"boolean"|"nullish";
function shapeOf(v:unknown):Shape{
  if(v===null||v===undefined)return "nullish";
  if(Array.isArray(v))return "array";
  if(typeof v==="number")return "number";
  if(typeof v==="boolean")return "boolean";
  if(typeof v==="string"){
    if(DAY_RE.test(v))return "dayString";
    if(ISO_LIKE_RE.test(v))return "isoString";
    return "otherString";
  }
  return "otherString";
}

export function prepareDailyInsertWiring(input:{
  export:{
    table?:{tableId?:string;baseToken?:string;name?:string|null};
    fields?:unknown;rows?:unknown;data?:unknown;record_id_list?:unknown;
  };
  expect?:{table?:{tableId?:string;baseToken?:string};businessDay?:string};
  declaredTypes?:{store?:LarkFieldType;platform?:LarkFieldType;businessDay?:LarkFieldType};
}):WiringVerdict{
  const blockers:WiringBlocker[]=[];
  const evidence:string[]=[];
  const exp=input.export;
  // ── 1. 唯一目标：表身份只能来自证据，绝不自动选表 ─────────────────────
  const et=exp?.table;
  const tableId=typeof et?.tableId==="string"&&et.tableId.trim()?et.tableId:null;
  const baseToken=typeof et?.baseToken==="string"&&et.baseToken.trim()?et.baseToken:null;
  if(!tableId||!baseToken)
    blockers.push({code:"unique-target",
      detail:"导出缺表身份证据（tableId/baseToken）——无法证明唯一目标表，绝不自动选表"});
  const xt=input.expect?.table;
  if(xt&&(xt.tableId||xt.baseToken)&&(xt.tableId!==tableId||xt.baseToken!==baseToken))
    blockers.push({code:"unique-target",
      detail:`期望表 ${xt.tableId}/${xt.baseToken} 与导出表 ${tableId}/${baseToken} 身份不符——目标冲突，拒绝择优`});
  // ── 2. 六列在场与行解析（rows 对象形 / data 矩阵形）─────────────────
  const fields=Array.isArray(exp?.fields)?(exp.fields as unknown[]).filter(f=>typeof f==="string") as string[]:[];
  if(!fields.length){
    blockers.push({code:"missing-column",detail:"导出缺 fields 表头证据"});
  }else{
    const missing=[...LOCATOR,...DAILY_REPORT_TRIPLE].filter(c=>!fields.includes(c));
    if(missing.length)blockers.push({code:"missing-column",detail:`导出缺接线必需列：${missing.join("、")}`});
  }
  const rows:Record<string,unknown>[]=[];
  if(Array.isArray(exp?.rows)){
    for(const r of exp.rows)
      if(r&&typeof r==="object"&&!Array.isArray(r))rows.push(r as Record<string,unknown>);
  }else if(Array.isArray(exp?.data)&&fields.length){
    for(const r of exp.data)
      if(Array.isArray(r)&&r.length===fields.length){
        const obj:Record<string,unknown>={};
        fields.forEach((f,j)=>{obj[f]=r[j];});
        rows.push(obj);
      }
  }
  if(!rows.length)
    blockers.push({code:"export-empty",detail:"导出无数据行——只读查证无证据，不接线上线"});
  // ── 3. 定位列形态收集 ──────────────────────────────────────────────
  const shapes:Record<string,Set<Shape>>={[HC.store]:new Set(),[HC.platform]:new Set(),[HC.businessDay]:new Set()};
  const metricBad:string[]=[];
  for(const r of rows){
    for(const c of LOCATOR)shapes[c].add(shapeOf(r[c]));
    for(const m of DAILY_REPORT_TRIPLE){
      const v=r[m];
      if(v!==null&&v!==undefined&&typeof v!=="number")
        metricBad.push(`${m}:第${rows.indexOf(r)+1}行`);
    }
  }
  const metricBadCols=[...new Set(metricBad.map(x=>x.split(":")[0]))];
  if(metricBadCols.length)
    blockers.push({code:"metric-shape",
      detail:`指标列含非数值取值：${metricBadCols.join("、")}——接线不得信任形状不明的指标列（${metricBad[0]}）`});
  // ── 4. 形态证据记录（如实描述，不作类型断言）────────────────────────
  for(const c of LOCATOR){
    const s=[...shapes[c]].filter(x=>x!=="nullish");
    if(s.includes("dayString")&&!s.some(x=>x!=="dayString"))
      evidence.push(`${c}取值全部为 YYYY-MM-DD 文本形态`);
    else if(s.length)
      evidence.push(`${c}取值形态：${s.join("/")||"（全空）"}`);
  }
  // ── 5. 字段类型：声明为唯一准确来源，形状硬冲突即拒 ──────────────────
  const dt=input.declaredTypes;
  const fieldTypes:Record<"store"|"platform"|"businessDay",LarkFieldType|undefined>={
    store:dt?.store,platform:dt?.platform,businessDay:dt?.businessDay,
  };
  const keyByCol:Record<string,"store"|"platform"|"businessDay">={
    [HC.store]:"store",[HC.platform]:"platform",[HC.businessDay]:"businessDay",
  };
  for(const c of LOCATOR){
    const k=keyByCol[c];const declared=fieldTypes[k];
    const s=new Set([...shapes[c]].filter(x=>x!=="nullish"));
    if(!declared){
      blockers.push({code:"field-type-undeclared",
        detail:`定位列「${c}」字段类型未声明——离线导出不能正向证明类型；`
          +"须主线以 +field-list 只读实证后显式声明（text/select/date）"});
      continue;
    }
    if(declared==="multiselect"){
      blockers.push({code:"field-type-unsupported",
        detail:`定位列「${c}」声明为 multiselect——多选列身份歧义，larkDailyInsertDeps 明确不支持`});
      continue;
    }
    // 硬冲突矩阵：text 不容数组/数字；select 不容数字；date 不容数组/非日期形字符串
    let conflict:string|null=null;
    if(declared==="text"&&(s.has("array")||s.has("number")||s.has("boolean")))
      conflict="text 列不容数组/数字/布尔取值";
    if(declared==="select"&&(s.has("number")||s.has("boolean")))
      conflict="select 列不容数字/布尔取值";
    if(declared==="date"&&(s.has("array")||s.has("otherString")))
      conflict="date 列不容数组或非日期形字符串取值";
    if(conflict)
      blockers.push({code:"field-type-conflict",
        detail:`定位列「${c}」声明 ${declared} 与导出取值形状（${[...s].join("/")}）硬冲突：${conflict}——以 +field-list 复核`});
  }
  if(blockers.length)return {verdict:"blocked",blockers,evidence};
  // ── 6. ready：接线壳+主线剩余缺口 ─────────────────────────────────
  const gaps=[
    "profile（lark-cli 凭据档案）",
    "cliAs（--as 显式身份，按现有授权指定）",
    "transportEvidence（原子幂等只新增/查全分页实证）",
  ];
  if(fieldTypes.store==="date"||fieldTypes.platform==="date"||fieldTypes.businessDay==="date")
    gaps.push("dateCodec{encode,decode}（date 型列 CellValue 编解码实证）");
  return {
    verdict:"ready",
    wiring:{
      baseToken:baseToken!,tableId:tableId!,
      fieldTypes:{store:fieldTypes.store!,platform:fieldTypes.platform!,businessDay:fieldTypes.businessDay!},
      columns:{locator:LOCATOR,triple:DAILY_REPORT_TRIPLE},
      gaps,
    },
    blockers,evidence,
  };
}
