#!/usr/bin/env node
// PRISM H50-W02 · 飞书正式日报原表离线导出只读审计（P0）
//
// 定位：对「离线导出的原表文件 + 期望清单 + 可选旁证元数据」做本机只读审计。
// 绝不连接飞书：不 import 任何网络/子进程模块，不调用 lark-cli，不发任何请求，不写任何文件。
//
// 契约对齐（只引用不修改 src/prism-feishu-store.ts 与既有对账实现）：
//   · DAILY_REPORT_COLUMNS = {store:"门店", platform:"平台", businessDay:"业务日期"}
//   · DAILY_REPORT_TRIPLE  = ["曝光人数","新增收藏","新增评价"]
//   · 唯一正式写入方来源   = "prism-controlled"
//   · reconcileDailyOriginals 诊断口径：
//       missing / date-mismatch / duplicate / partial / empty-sync / late / ok；
//       历史读回不冲抵当日；缺项只列字段名，不填零；迟到以 采集时间 > 截止 判定。
//   · cellStatus 零值纪律：0 须有显式零证据才算真零，否则「零待核」（本工具判 zero-unverified）。
//   · insertDailyRow 三键（门店+平台+业务日期）+ 固定三项非负安全整数 + 仅允许已知写入方。
//   · 缺证据必须不通过：表身份/导出时间/表头/来源列/记录ID 列任一缺失即 blocked（退出码 2）。
//
// 用法：
//   node scripts/h50-w02-offline-table-audit.mjs \
//     --export <本机导出.json|.csv> --expect <期望清单.json> [--meta <旁证.json>] \
//     [--now <含时区ISO时间|毫秒时间戳>]
//
// 退出码：0=pass；1=fail（审计发现问题）；2=blocked（证据/配置/输入缺失或不可读）。
// 输出：单行 JSON 到 stdout（不落盘）。详见 --help。

import {lstatSync,readFileSync,writeSync} from "node:fs";

const AUDIT_ID="H50-W02";
const MODE="offline-readonly";
const EXPORT_FORMAT="prism-feishu-table-export/v1";

// 与 src/prism-feishu-store.ts 的列名与固定三项保持一致。
const COL={
  recordId:"记录ID",store:"门店",platform:"平台",businessDay:"业务日期",
  source:"来源",revision:"写入方版本",capturedAt:"采集时间",zeroEvidence:"零证据",batch:"批次",
};
const METRICS=["曝光人数","新增收藏","新增评价"];
const REQUIRED_COLUMNS=[COL.recordId,COL.store,COL.platform,COL.businessDay,...METRICS,COL.source];
const OPTIONAL_COLUMNS=[COL.revision,COL.capturedAt,COL.zeroEvidence,COL.batch];
const ALLOWED_COLUMNS=new Set([...REQUIRED_COLUMNS,...OPTIONAL_COLUMNS]);
const DEFAULT_SOURCES=["prism-controlled"];

const MAX_FILE_BYTES=2*1024*1024;
const MAX_ROWS=5000;
const BEIJING_OFFSET_MS=8*3600000;
const DAY_RE=/^\d{4}-\d{2}-\d{2}$/;
const ISO_TS_RE=/^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const UINT_RE=/^(?:0|[1-9]\d{0,11})$/;

const USAGE=`PRISM ${AUDIT_ID} · 飞书正式日报原表离线只读审计（不联网、不写文件）

用法：
  node scripts/h50-w02-offline-table-audit.mjs --export <文件.json|.csv> --expect <期望.json>
       [--meta <旁证元数据.json>] [--now <ISO时间|毫秒>] [--help]

输入：
  --export  JSON 导出包 {format, table:{tableId,baseToken,name?}, exportedAt, fields, rows:[{列名:值}]}
            或矩阵形态 {..., fields, data:[[值]], record_id_list?:[]}
            或 UTF-8 CSV（表头+数据行；必须同时提供 --meta，否则缺表身份证据 → blocked）
  --meta    JSON 旁证 {format, table:{tableId,baseToken,name?}, exportedAt, fields?}
  --expect  JSON 期望清单：
            { businessDay:"YYYY-MM-DD",
              table:{tableId,baseToken,name?},
              stores:["门店A",...],
              channels:[{store,platform,expectedFields?:[三项子集],cutoff?:毫秒}],
              allowedSources?:["prism-controlled"], maxExportAgeMs?:毫秒 }
  --now     对账基准时间（可选，默认当前时间），用于判断导出/采集时间是否未来、导出是否过期。

必需取证列：${REQUIRED_COLUMNS.join("、")}
可选取证列：${OPTIONAL_COLUMNS.join("、")}
退出码：0=pass，1=fail，2=blocked（证据/配置缺失或不可读）。
`;

class Blocked extends Error{
  constructor(code,reason,evidence={}){super(reason);this.code=code;this.evidence=evidence;}
}
const block=(code,reason,evidence)=>{throw new Blocked(code,reason,evidence);};
const isObj=v=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const INPUT_PATHS={export:null,expect:null,meta:null};
const artifactOfLabel=label=>/期望/.test(label)?"expect":/元数据|旁证/.test(label)?"meta":/导出|CSV/.test(label)?"export":"input";
const evidenceFor=(label,extra={})=>({artifact:artifactOfLabel(label),label,...extra});
const listEvidence=list=>Array.isArray(list)?list.slice(0,120):list;
const nonEmptyStr=v=>typeof v==="string"&&v.trim().length>0;
const sameArray=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>v===b[i]);

function validDay(v){
  if(typeof v!=="string"||!DAY_RE.test(v))return false;
  const [y,m,d]=v.split("-").map(Number);
  const dt=new Date(Date.UTC(y,m-1,d));
  return dt.getUTCFullYear()===y&&dt.getUTCMonth()===m-1&&dt.getUTCDate()===d;
}
const beijingDay=ms=>new Date(ms+BEIJING_OFFSET_MS).toISOString().slice(0,10);
function tsMs(v){
  if(typeof v==="number")return Number.isSafeInteger(v)&&v>0?v:null;
  if(typeof v!=="string")return null;
  const m=ISO_TS_RE.exec(v);
  if(!m||!validDay(m[1]))return null;
  const t=Date.parse(v);
  return Number.isFinite(t)&&t>0?t:null;
}

function emit(report,code){
  writeSync(1,JSON.stringify(report)+"\n");
  process.exit(code);
}
function inferFailureEvidence(code,reason,evidence={}){
  const detail={...evidence,code,reason};
  if(!detail.artifact)detail.artifact=artifactOfLabel(reason);
  if(!detail.path&&INPUT_PATHS[detail.artifact])detail.path=INPUT_PATHS[detail.artifact];
  const missing=/缺必需取证列：([^（——]+)/.exec(reason);
  if(missing&&!detail.missingColumns)detail.missingColumns=missing[1].split("、").filter(Boolean);
  const unknown=/白名单外列：([^（——]+)/.exec(reason);
  if(unknown&&!detail.unknownColumns)detail.unknownColumns=unknown[1].split("、").filter(Boolean);
  const row=/第 (\d+) 行/.exec(reason);
  if(row&&detail.row===undefined)detail.row=Number(row[1]);
  return detail;
}
function blockedReport(code,reason,evidence={}){
  emit({audit:AUDIT_ID,mode:MODE,ok:false,verdict:"blocked",code,reason,failureEvidence:inferFailureEvidence(code,reason,evidence)},2);
}

function parseArgs(argv){
  const a={};
  for(let i=0;i<argv.length;i++){
    const k=argv[i];
    if(k==="--help"||k==="-h"){a.help=true;continue;}
    if(k==="--export"||k==="--expect"||k==="--meta"||k==="--now"){
      const v=argv[i+1];
      if(v===undefined||v.startsWith("--"))block("usage",`参数 ${k} 缺少取值`);
      const key=k.slice(2);
      if(a[key]!==undefined)block("usage",`参数 ${k} 重复`);
      a[key]=v;i++;
    }else block("usage",`未知参数：${k}`);
  }
  if(a.help)return a;
  if(!a.export)block("usage","缺少 --export <离线导出.json|.csv>");
  if(!a.expect)block("usage","缺少 --expect <期望清单.json>");
  return a;
}

function assertLocalPath(p,label){
  if(!nonEmptyStr(p))block("usage",`${label} 路径缺失`,evidenceFor(label,{path:typeof p==="string"?p:null}));
  if(/^[a-z][a-z0-9+.-]*:\/\//i.test(p)||p.startsWith("\\\\")||p.startsWith("//"))
    block("path-not-local",`${label} 仅接受本机文件路径，不接受 URL 或网络共享路径`,evidenceFor(label,{path:p}));
}

function readLocalText(file,label){
  let st;
  try{st=lstatSync(file);}catch(e){block("file-unreadable",`${label} 不可读：${file}（${e?.code??e?.message??"error"}）`,evidenceFor(label,{path:file,systemCode:e?.code??null}));}
  if(!st.isFile())block("file-unreadable",`${label} 必须是普通本机文件（不接受目录或符号链接）`,evidenceFor(label,{path:file,fileType:"not-regular"}));
  if(st.size>MAX_FILE_BYTES)block("file-too-large",`${label} 超过 ${MAX_FILE_BYTES} 字节上限`,evidenceFor(label,{path:file,sizeBytes:st.size,maxBytes:MAX_FILE_BYTES}));
  let buf;
  try{buf=readFileSync(file);}catch(e){block("file-unreadable",`${label} 读取失败（${e?.code??e?.message??"error"}）`,evidenceFor(label,{path:file,systemCode:e?.code??null}));}
  try{return new TextDecoder("utf-8",{fatal:true}).decode(buf);}
  catch{block("file-encoding",`${label} 不是合法 UTF-8 文本`,evidenceFor(label,{path:file,encoding:"utf-8"}));}
}

function readJsonFile(file,label){
  const text=readLocalText(file,label);
  try{return JSON.parse(text);}
  catch(e){block("json-invalid",`${label} 不是合法 JSON：${String(e?.message??e).slice(0,80)}`,evidenceFor(label,{path:file,parseError:String(e?.message??e).slice(0,160)}));}
}

function normalizeIdentity(src,label){
  if(!isObj(src))block("missing-evidence",`${label} 缺少导出元数据对象`);
  if(src.format!==EXPORT_FORMAT)
    block("export-format",`${label} 格式标识缺失或不符（须为 ${EXPORT_FORMAT}）`,evidenceFor(label,{actualFormat:src.format??null,requiredFormat:EXPORT_FORMAT,availableKeys:Object.keys(src)}));
  const t=src.table;
  if(!isObj(t))block("missing-evidence",`${label} 缺 table 对象——无法证明表身份`,evidenceFor(label,{missing:["table"],availableKeys:Object.keys(src)}));
  for(const k of ["tableId","baseToken"])
    if(!nonEmptyStr(t[k]))block("missing-evidence",`${label} 缺 table.${k}——表身份证据不全`,evidenceFor(label,{missing:[`table.${k}`],tableKeys:Object.keys(t)}));
  if(t.name!==undefined&&!nonEmptyStr(t.name))
    block("missing-evidence",`${label} table.name 须为非空字符串`);
  if(src.exportedAt===undefined||src.exportedAt===null||src.exportedAt==="")
    block("missing-evidence",`${label} 缺 exportedAt——无法核对导出生效时间`);
  const exportedAtMs=tsMs(src.exportedAt);
  if(exportedAtMs===null)
    block("exported-at-invalid",`${label} exportedAt 非法（须为含时区的 ISO 时间）`);
  return {
    format:EXPORT_FORMAT,
    table:{tableId:t.tableId,baseToken:t.baseToken,name:t.name??null},
    exportedAt:src.exportedAt,exportedAtMs,
  };
}

function validateFields(fields,label){
  if(!Array.isArray(fields)||!fields.length)
    block("missing-evidence",`${label} 缺 fields 表头证据`);
  const seen=new Set();
  for(const f of fields){
    if(typeof f!=="string"||!f)block("header-invalid",`${label} 表头含非法列名`);
    if(seen.has(f))block("header-duplicate",`${label} 表头列名重复：${f}`);
    seen.add(f);
  }
  const missing=REQUIRED_COLUMNS.filter(c=>!seen.has(c));
  if(missing.length)block("missing-column",`${label} 缺必需取证列：${missing.join("、")}`,evidenceFor(label,{missingColumns:missing,availableColumns:listEvidence(fields)}));
  const unknown=fields.filter(f=>!ALLOWED_COLUMNS.has(f));
  if(unknown.length)block("unknown-column",`${label} 存在白名单外列：${unknown.join("、")}`,evidenceFor(label,{unknownColumns:unknown,availableColumns:listEvidence(fields)}));
  return [...fields];
}

function parseCsvLine(line,lineNo){
  const cells=[];
  let cur="",quoted=false,inQ=false,closed=false;
  for(let i=0;i<line.length;i++){
    const c=line[i];
    if(inQ){
      if(c==='"'){
        if(line[i+1]==='"'){cur+='"';i++;}
        else{inQ=false;closed=true;}
      }else cur+=c;
    }else if(c==='"'){
      if(closed||cur.trim()!=="")block("csv-malformed",`第 ${lineNo} 行引号位置异常`);
      inQ=true;quoted=true;cur="";
    }else if(c===","){
      cells.push(quoted?cur:cur.trim());cur="";quoted=false;closed=false;
    }else{
      if(closed)block("csv-malformed",`第 ${lineNo} 行引号闭合后存在多余字符`);
      cur+=c;
    }
  }
  if(inQ)block("csv-malformed",`第 ${lineNo} 行存在未闭合引号`);
  cells.push(quoted?cur:cur.trim());
  return cells;
}

function parseCsvText(text){
  const clean=text.replace(/^\uFEFF/,"");
  const lines=clean.split(/\r\n|\n|\r/);
  while(lines.length&&lines[lines.length-1]==="")lines.pop();
  if(!lines.length)block("export-empty","CSV 导出为空，缺表头证据");
  const header=parseCsvLine(lines[0],1);
  validateFields(header,"CSV");
  if(lines.length-1>MAX_ROWS)block("export-too-large",`CSV 数据行超过 ${MAX_ROWS} 上限`);
  const rows=[];
  for(let i=1;i<lines.length;i++){
    if(lines[i]==="")block("csv-malformed",`第 ${i+1} 行为空行`);
    const cells=parseCsvLine(lines[i],i+1);
    if(cells.length!==header.length)
      block("csv-columns",`第 ${i+1} 行列数 ${cells.length} 与表头 ${header.length} 不一致`);
    const obj={};
    for(let j=0;j<header.length;j++)obj[header[j]]=cells[j];
    rows.push(obj);
  }
  if(!rows.length)block("export-empty","CSV 无数据行");
  return {fields:header,rows,rowKind:"csv"};
}

function parseJsonExport(bundle){
  if(!isObj(bundle))block("export-shape","JSON 导出必须是对象");
  const identity=normalizeIdentity(bundle,"导出");
  const fields=validateFields(bundle.fields,"导出");
  const hasRows=Array.isArray(bundle.rows);
  const hasData=Array.isArray(bundle.data);
  if(hasRows&&hasData)block("export-shape","导出同时给出 rows 与 data 矩阵，须二选一");
  if(!hasRows&&!hasData)block("export-shape","导出缺 rows 或 data 行数据");
  const objects=[];
  if(hasRows){
    if(bundle.rows.length>MAX_ROWS)block("export-too-large",`导出行数超过 ${MAX_ROWS} 上限`);
    const fieldSet=new Set(fields);
    bundle.rows.forEach((r,idx)=>{
      if(!isObj(r))block("export-shape",`第 ${idx+1} 行不是对象`);
      const keys=Object.keys(r);
      const extra=keys.filter(k=>!fieldSet.has(k));
      const missing=fields.filter(f=>!(f in r));
      if(extra.length||missing.length)
        block("row-shape",`第 ${idx+1} 行键与表头不一致`+
          (missing.length?`，缺列：${missing.join("、")}`:"")+
          (extra.length?`，多余列：${extra.join("、")}`:""));
      objects.push(r);
    });
  }else{
    if(bundle.data.length>MAX_ROWS)block("export-too-large",`导出行数超过 ${MAX_ROWS} 上限`);
    bundle.data.forEach((r,idx)=>{
      if(!Array.isArray(r)||r.length!==fields.length)
        block("export-shape",`第 ${idx+1} 行不是与表头等长的数组`);
      const obj={};
      fields.forEach((f,j)=>{obj[f]=r[j];});
      objects.push(obj);
    });
  }
  if(!objects.length)block("export-empty","导出无数据行");
  const recordIdList=hasData&&bundle.record_id_list!==undefined?bundle.record_id_list:null;
  return {identity,fields,rows:objects,rowKind:"json",recordIdList};
}

function readMeta(metaPath){
  assertLocalPath(metaPath,"--meta");
  const raw=readJsonFile(metaPath,"元数据");
  const identity=normalizeIdentity(raw,"元数据");
  let fields=null;
  if(raw.fields!==undefined)fields=validateFields(raw.fields,"元数据");
  return {identity,fields};
}

function parseExpect(file){
  assertLocalPath(file,"--expect");
  const raw=readJsonFile(file,"期望清单");
  if(!isObj(raw))block("config-invalid","期望清单必须是 JSON 对象");
  if(!validDay(raw.businessDay))
    block("config-day","期望清单 businessDay 缺失或非法（须为 YYYY-MM-DD 真实日期）");

  const t=raw.table;
  if(!isObj(t)||!nonEmptyStr(t.tableId)||!nonEmptyStr(t.baseToken))
    block("config-table","期望清单 table.tableId 与 table.baseToken 必填");
  if(t.tableId!==t.tableId.trim()||t.baseToken!==t.baseToken.trim())
    block("config-table","期望清单表身份含首尾空白");
  if(t.name!==undefined&&(!nonEmptyStr(t.name)||t.name!==t.name.trim()))
    block("config-table","期望清单 table.name 非法");
  if(!Array.isArray(raw.stores)||!raw.stores.length)
    block("config-stores","期望清单 stores 必须为非空数组");
  const stores=[];
  for(const s of raw.stores){
    if(!nonEmptyStr(s)||s!==s.trim())
      block("config-stores",`期望清单门店名非法：${JSON.stringify(s)}`);
    if(stores.includes(s))block("config-stores",`期望清单门店重复：${s}`);
    stores.push(s);
  }

  if(!Array.isArray(raw.channels)||!raw.channels.length)
    block("config-channels","期望清单 channels 必须为非空数组");
  const channels=[];
  const seen=new Set();
  for(const c of raw.channels){
    if(!isObj(c)||!nonEmptyStr(c.store)||!nonEmptyStr(c.platform))
      block("config-channels","期望渠道缺 store 或 platform");
    if(c.store!==c.store.trim()||c.platform!==c.platform.trim())
      block("config-channels","期望渠道 store/platform 含首尾空白");
    if(!stores.includes(c.store))
      block("config-channels",`期望渠道门店不在 stores 名单：${c.store}`);
    let expectedFields=METRICS.slice();
    if(c.expectedFields!==undefined){
      if(!Array.isArray(c.expectedFields)||!c.expectedFields.length)
        block("config-fields",`渠道 ${c.store}/${c.platform} expectedFields 须为非空数组`);
      const fs=new Set();
      for(const f of c.expectedFields){
        if(!METRICS.includes(f))
          block("config-fields",`渠道 ${c.store}/${c.platform} 期望字段不在固定三项内：${JSON.stringify(f)}`);
        if(fs.has(f))
          block("config-fields",`渠道 ${c.store}/${c.platform} 期望字段重复：${f}`);
        fs.add(f);
      }
      expectedFields=[...c.expectedFields];
    }
    let cutoff=null;
    if(c.cutoff!==undefined&&c.cutoff!==null){
      if(!Number.isSafeInteger(c.cutoff)||c.cutoff<=0)
        block("config-cutoff",`渠道 ${c.store}/${c.platform} cutoff 须为正安全整数毫秒`);
      cutoff=c.cutoff;
    }
    const key=`${c.store}/${c.platform}`;
    if(seen.has(key))block("config-duplicate-channel",`期望渠道重复：${key}`);
    seen.add(key);
    channels.push({store:c.store,platform:c.platform,expectedFields,cutoff,key});
  }
  for(const s of stores)
    if(!channels.some(c=>c.store===s))
      block("config-incomplete",`期望清单缺门店渠道覆盖：${s}`);

  let allowedSources=DEFAULT_SOURCES.slice();
  if(raw.allowedSources!==undefined){
    if(!Array.isArray(raw.allowedSources)||!raw.allowedSources.length)
      block("config-sources","allowedSources 须为非空数组");
    allowedSources=[];
    for(const s of raw.allowedSources){
      if(!nonEmptyStr(s)||s!==s.trim())
        block("config-sources",`allowedSources 含非法来源：${JSON.stringify(s)}`);
      if(!allowedSources.includes(s))allowedSources.push(s);
    }
  }
  let maxExportAgeMs=null;
  if(raw.maxExportAgeMs!==undefined&&raw.maxExportAgeMs!==null){
    if(!Number.isSafeInteger(raw.maxExportAgeMs)||raw.maxExportAgeMs<=0)
      block("config-age","maxExportAgeMs 须为正安全整数毫秒");
    maxExportAgeMs=raw.maxExportAgeMs;
  }
  return {
    businessDay:raw.businessDay,
    table:{tableId:t.tableId,baseToken:t.baseToken,name:t.name??null},
    stores,channels,allowedSources,maxExportAgeMs,
  };
}

function auditExport(exp,expect,nowMs){
  const issues=[];
  const add=(code,detail,extra={})=>issues.push({code,severity:"fail",detail,...extra});
  const warn=(code,detail,extra={})=>issues.push({code,severity:"warn",detail,...extra});
  const {identity,fields,rows,rowKind,meta,recordIdList}=exp;

  // ── 1. 表身份与元数据一致性 ─────────────────────────────────────────
  if(meta){
    const diffs=[];
    if(meta.identity.table.tableId!==identity.table.tableId)diffs.push("tableId");
    if(meta.identity.table.baseToken!==identity.table.baseToken)diffs.push("baseToken");
    if(meta.identity.table.name!==null&&identity.table.name!==null&&meta.identity.table.name!==identity.table.name)diffs.push("name");
    if(meta.identity.exportedAtMs!==identity.exportedAtMs)diffs.push("exportedAt");
    if(meta.fields&&!sameArray(meta.fields,fields))diffs.push("fields");
    if(diffs.length)add("meta-mismatch",`元数据旁证与导出不一致：${diffs.join("、")}`,{fields:diffs});
  }
  if(identity.table.tableId!==expect.table.tableId||identity.table.baseToken!==expect.table.baseToken)
    add("table-identity",
      `导出表身份与期望不符：导出 ${identity.table.tableId}/${identity.table.baseToken}，期望 ${expect.table.tableId}/${expect.table.baseToken}`);
  if(expect.table.name!==null){
    if(identity.table.name===null)
      add("table-name-missing",`期望表名「${expect.table.name}」，但导出未提供 table.name`);
    else if(identity.table.name!==expect.table.name)
      add("table-name-mismatch",`导出表名「${identity.table.name}」与期望「${expect.table.name}」不符`);
  }

  // ── 2. 导出时间 ────────────────────────────────────────────────────
  const exportDay=beijingDay(identity.exportedAtMs);
  if(identity.exportedAtMs>nowMs)
    add("export-future",`导出生效时间 ${identity.exportedAt} 晚于基准时间 ${new Date(nowMs).toISOString()}`);
  if(expect.maxExportAgeMs!==null&&nowMs-identity.exportedAtMs>expect.maxExportAgeMs)
    add("export-stale",`导出已过期：距基准 ${nowMs-identity.exportedAtMs}ms，超过上限 ${expect.maxExportAgeMs}ms`);
  if(exportDay<expect.businessDay)
    add("export-before-day",`导出行日 ${exportDay} 早于对账营业日 ${expect.businessDay}`);

  if(recordIdList!==null){
    if(!Array.isArray(recordIdList)||recordIdList.length!==rows.length||recordIdList.some(x=>typeof x!=="string"||!x))
      add("record-id-list-invalid","record_id_list 须为与行数等长的非空字符串数组");
    else{
      const bad=rows.filter((r,i)=>typeof r[COL.recordId]==="string"&&r[COL.recordId]&&r[COL.recordId]!==recordIdList[i]);
      if(bad.length)add("record-id-list-mismatch",`record_id_list 与「${COL.recordId}」列有 ${bad.length} 行不一致`);
    }
  }

  // ── 3. 逐行规范与一致性 ────────────────────────────────────────────
  const recordSeen=new Map();
  const channelMap=new Map();
  const expectKeys=new Set(expect.channels.map(c=>c.key));

  rows.forEach((raw,idx)=>{
    const ord=idx+1;
    const cite={row:ord,recordId:typeof raw[COL.recordId]==="string"?raw[COL.recordId]:undefined};

    // 记录ID
    const recordId=typeof raw[COL.recordId]==="string"?raw[COL.recordId]:"";
    if(!recordId||!recordId.trim())add("record-id-missing",`第 ${ord} 行缺${COL.recordId}（行证据不全）`,cite);
    else if(recordId!==recordId.trim())add("record-id-whitespace",`第 ${ord} 行${COL.recordId}含首尾空白`,cite);

    // 门店 / 平台
    const store=typeof raw[COL.store]==="string"?raw[COL.store]:"";
    const platform=typeof raw[COL.platform]==="string"?raw[COL.platform]:"";
    if(!store||!store.trim())add("store-missing",`第 ${ord} 行缺门店`,cite);
    else{
      if(store!==store.trim())
        add("store-whitespace",`第 ${ord} 行门店名含首尾空白：${JSON.stringify(store)}`,{...cite,store});
      if(!expect.stores.includes(store))
        add("unknown-store",`第 ${ord} 行门店不在登记名单：${JSON.stringify(store)}`,{...cite,store});
    }
    if(!platform||!platform.trim())add("platform-missing",`第 ${ord} 行缺平台`,cite);
    else if(platform!==platform.trim())
      add("platform-whitespace",`第 ${ord} 行平台名含首尾空白：${JSON.stringify(platform)}`,{...cite,platform});

    // 业务日期
    const dayRaw=typeof raw[COL.businessDay]==="string"?raw[COL.businessDay]:"";
    const day=validDay(dayRaw)?dayRaw:null;
    if(day===null)
      add("date-invalid",`第 ${ord} 行业务日期缺失或非法：${JSON.stringify(dayRaw)}`,cite);
    else if(day>exportDay)
      add("date-future",`第 ${ord} 行业务日期 ${day} 晚于导出行日 ${exportDay}`,{...cite,day});

    // 来源
    const source=typeof raw[COL.source]==="string"?raw[COL.source]:"";
    if(!source||!source.trim())
      add("source-missing",`第 ${ord} 行缺${COL.source}`,cite);
    else if(!expect.allowedSources.includes(source))
      add("source-mismatch",
        `第 ${ord} 行来源 ${JSON.stringify(source)} 不在允许写入方 [${expect.allowedSources.join("、")}]`,
        {...cite,store,platform,source});

    // 非期望渠道行
    if(store&&expect.stores.includes(store)&&platform&&platform.trim()&&platform===platform.trim()
      &&!expectKeys.has(`${store}/${platform}`))
      add("unexpected-channel",`第 ${ord} 行渠道 ${store}/${platform} 不在期望渠道清单内`,{...cite,store,platform});

    // 写入方版本（可选）
    let revision=null;
    const revRaw=raw[COL.revision];
    if(rowKind==="csv"){
      const s=typeof revRaw==="string"?revRaw:"";
      if(s!==""){
        if(UINT_RE.test(s)&&Number.isSafeInteger(Number(s)))revision=Number(s);
        else add("revision-invalid",`第 ${ord} 行${COL.revision}非法：${JSON.stringify(revRaw)}`,cite);
      }
    }else if(revRaw!==undefined&&revRaw!==null){
      if(typeof revRaw==="number"&&Number.isSafeInteger(revRaw)&&revRaw>=0)revision=revRaw;
      else add("revision-invalid",`第 ${ord} 行${COL.revision}非法：${JSON.stringify(revRaw)}`,cite);
    }

    // 采集时间（可选）
    let capturedAt=null;
    const capRaw=raw[COL.capturedAt];
    if(rowKind==="csv"){
      const s=typeof capRaw==="string"?capRaw:"";
      if(s!==""){
        const t=tsMs(s);
        if(t===null)add("captured-invalid",`第 ${ord} 行${COL.capturedAt}非法：${JSON.stringify(capRaw)}`,cite);
        else capturedAt=t;
      }
    }else if(capRaw!==undefined&&capRaw!==null){
      const t=tsMs(capRaw);
      if(t===null)add("captured-invalid",`第 ${ord} 行${COL.capturedAt}非法：${JSON.stringify(capRaw)}`,cite);
      else capturedAt=t;
    }
    if(capturedAt!==null){
      if(capturedAt>nowMs)add("captured-future",`第 ${ord} 行${COL.capturedAt}晚于基准时间`,cite);
      if(capturedAt>identity.exportedAtMs)add("captured-after-export",`第 ${ord} 行${COL.capturedAt}晚于导出生效时间`,cite);
    }

    // 固定三项指标：非负安全整数或空值
    const metrics={};
    for(const f of METRICS){
      let v=raw[f];
      if(rowKind==="csv"){
        if(v===undefined||v===null||v==="")v=null;
        else if(typeof v==="string"&&UINT_RE.test(v)&&Number.isSafeInteger(Number(v)))v=Number(v);
      }else if(v===undefined){
        v=null;
      }
      if(v===null){metrics[f]=null;continue;}
      if(typeof v==="number"&&Number.isSafeInteger(v)&&v>=0){metrics[f]=v;}
      else{
        add("metric-invalid",`第 ${ord} 行指标「${f}」须为非负安全整数，实际：${JSON.stringify(v)}`,{...cite,field:f});
        metrics[f]=null;
      }
    }

    // 零证据（可选列）：0 须显式零证据才算真零，否则零待核
    const zeRaw=raw[COL.zeroEvidence];
    let zeAll=false;
    const zeSet=new Set();
    const addZeInvalid=(detail,extra={})=>add("zero-evidence-invalid",`第 ${ord} 行${detail}`,{...cite,...extra});
    const splitZe=s=>{
      if(/^(?:全部|是|true|all|\*)$/i.test(s)){zeAll=true;return;}
      for(const tok of s.split(/[,，、;；|\s]+/).filter(Boolean)){
        if(METRICS.includes(tok))zeSet.add(tok);
        else addZeInvalid(`零证据含未知字段：${JSON.stringify(tok)}`,{field:tok});
      }
    };
    if(rowKind==="csv"){
      const s=typeof zeRaw==="string"?zeRaw.trim():"";
      if(s!=="")splitZe(s);
    }else if(zeRaw!==undefined&&zeRaw!==null){
      if(zeRaw===true)zeAll=true;
      else if(zeRaw===false||zeRaw===""){/* 无零证据 */}
      else if(typeof zeRaw==="string"){const s=zeRaw.trim();if(s!=="")splitZe(s);}
      else if(Array.isArray(zeRaw)){
        for(const item of zeRaw){
          if(typeof item==="string"&&METRICS.includes(item))zeSet.add(item);
          else addZeInvalid(`零证据含非法项：${JSON.stringify(item)}`,{field:typeof item==="string"?item:undefined});
        }
      }else addZeInvalid("零证据类型非法");
    }
    for(const f of zeSet)
      if(metrics[f]!==0)addZeInvalid(`零证据指向非零或无值字段「${f}」`,{field:f});
    const zeroUnverifiedFields=METRICS.filter(f=>metrics[f]===0&&!zeAll&&!zeSet.has(f));
    for(const f of zeroUnverifiedFields)
      add("zero-unverified",`第 ${ord} 行「${f}」为 0 但无显式零证据——按零待核处理`,{...cite,field:f});

    if(recordId&&recordId.trim()){
      const arr=recordSeen.get(recordId);
      if(arr)arr.push(ord);else recordSeen.set(recordId,[ord]);
    }
    const placed={ord,recordId:recordId||null,store,platform,day,source,revision,capturedAt,metrics,zeroUnverifiedFields};
    if(store&&platform&&day&&store.trim()&&platform.trim()){
      const ck=`${store}/${platform}`;
      const arr=channelMap.get(ck);
      if(arr)arr.push(placed);else channelMap.set(ck,[placed]);
    }
  });

  for(const [rid,ords] of recordSeen)
    if(ords.length>1)
      add("duplicate-record-id",`${COL.recordId} 重复：${rid} 出现 ${ords.length} 次（第 ${ords.join("、")} 行）`,{recordId:rid,rows:ords});

  // ── 4. 逐渠道对账（对齐 reconcileDailyOriginals 口径）────────────────
  const summary={
    rows:rows.length,total:expect.channels.length,ok:0,late:0,partial:0,emptySync:0,
    missing:0,duplicate:0,dateMismatch:0,zeroUnverified:0,lateFlagged:0,
    missingFieldTotal:0,staleIgnored:0,
  };
  const channels=[];
  for(const ec of expect.channels){
    const all=channelMap.get(ec.key)??[];
    const key=`${ec.key}/${expect.businessDay}`;
    const base={
      key,store:ec.store,platform:ec.platform,late:false,revision:null,recordDay:null,capturedAt:null,
      recordCount:0,recordIds:[],presentFields:[],missingFields:[...ec.expectedFields],extraFields:[],
      staleIgnored:0,
    };
    let diag;
    if(all.length===0){
      diag={...base,status:"missing"};
    }else{
      const dayRows=all.filter(r=>r.day===expect.businessDay);
      const stale=all.filter(r=>r.day!==expect.businessDay);
      const head={
        ...base,recordCount:all.length,recordIds:all.map(r=>r.recordId).filter(Boolean),staleIgnored:stale.length,
      };
      if(dayRows.length===0){
        diag={...head,status:"date-mismatch",recordDay:stale[0]?.day??null,
          detail:"读回原件非当日——历史记录不冲抵当日缺项"};
      }else if(dayRows.length>1){
        diag={...head,status:"duplicate",recordDay:expect.businessDay,revision:dayRows[0].revision,
          detail:`同键同日 ${dayRows.length} 条原件——须人工去重，不自动合并`};
      }else{
        const r=dayRows[0];
        const present=ec.expectedFields.filter(f=>typeof r.metrics[f]==="number");
        const missing=ec.expectedFields.filter(f=>typeof r.metrics[f]!=="number");
        const extraFields=METRICS.filter(f=>!ec.expectedFields.includes(f)&&typeof r.metrics[f]==="number");
        const late=r.capturedAt!==null&&ec.cutoff!==null&&r.capturedAt>ec.cutoff;
        const cur={
          ...head,revision:r.revision,recordDay:r.day,capturedAt:r.capturedAt,late,
          presentFields:present,missingFields:missing,extraFields,
        };
        if(present.length===0)diag={...cur,status:"empty-sync"};
        else if(missing.length>0)diag={...cur,status:"partial"};
        else if(r.zeroUnverifiedFields.length>0)diag={...cur,status:"zero-unverified"};
        else if(late)diag={...cur,status:"late"};
        else diag={...cur,status:"ok"};
        if(extraFields.length)
          warn("extra-metric",`渠道 ${ec.key} 含期望外指标字段：${extraFields.join("、")}`,{channel:key,fields:extraFields});
      }
    }
    channels.push(diag);
  }

  for(const c of channels){
    if(c.late)summary.lateFlagged++;
    summary.missingFieldTotal+=c.missingFields.length;
    summary.staleIgnored+=c.staleIgnored;
    switch(c.status){
      case "ok":summary.ok++;break;
      case "late":summary.late++;add("channel-late",`渠道 ${c.key} 齐备但迟到（原件采集时间晚于截止）`,{channel:c.key});break;
      case "partial":summary.partial++;add("channel-partial",`渠道 ${c.key} 部分缺项：${c.missingFields.join("、")}`,{channel:c.key,fields:c.missingFields});break;
      case "empty-sync":summary.emptySync++;add("channel-empty-sync",`渠道 ${c.key} 有行无值（空sync）`,{channel:c.key,fields:c.missingFields});break;
      case "missing":summary.missing++;add("channel-missing",`渠道 ${c.key} 无任何原件行`,{channel:c.key});break;
      case "duplicate":summary.duplicate++;add("channel-duplicate",`渠道 ${c.key} 同日 ${c.recordCount} 条原件`,{channel:c.key,recordIds:c.recordIds});break;
      case "date-mismatch":summary.dateMismatch++;add("channel-date-mismatch",`渠道 ${c.key} 仅有非当日原件（自报 ${c.recordDay??"未知"}）`,{channel:c.key,recordDay:c.recordDay});break;
      case "zero-unverified":summary.zeroUnverified++;add("channel-zero-unverified",`渠道 ${c.key} 存在无零证据的 0 值`,{channel:c.key});break;
      default:break;
    }
  }

  const failIssues=issues.filter(i=>i.severity==="fail").length;
  const nonOk=channels.filter(c=>c.status!=="ok").length;
  const ok=failIssues===0&&nonOk===0;
  const report={
    audit:AUDIT_ID,mode:MODE,ok,verdict:ok?"pass":"fail",
    day:expect.businessDay,
    table:{
      ...identity.table,
      exportedAt:identity.exportedAt,exportedAtMs:identity.exportedAtMs,
      format:identity.format,columns:fields,exportKind:rowKind,
    },
    summary,channels,issues,
  };
  if(!ok)report.reason=`${failIssues} 项审计问题，${nonOk} 个渠道未通过`;
  return report;
}

function main(){
  const args=parseArgs(process.argv.slice(2));
  INPUT_PATHS.export=args.export??null;
  INPUT_PATHS.expect=args.expect??null;
  INPUT_PATHS.meta=args.meta??null;
  if(args.help){
    writeSync(1,USAGE);
    process.exit(0);
  }
  assertLocalPath(args.export,"--export");

  // 解析离线导出（JSON 自证元数据 / CSV 必须旁证元数据）
  let exp,meta=null;
  if(args.meta){
    assertLocalPath(args.meta,"--meta");
    meta=readMeta(args.meta);
  }
  if(/\.json$/i.test(args.export)){
    const bundle=readJsonFile(args.export,"离线导出");
    exp=parseJsonExport(bundle);
    exp.meta=meta;
  }else if(/\.csv$/i.test(args.export)){
    if(!meta)
      block("missing-table-identity","CSV 导出缺表身份元数据（须同时提供 --meta 旁证文件）——缺证据不通过",{artifact:"meta",label:"元数据",exportPath:args.export,requiredInput:"--meta"});
    const text=readLocalText(args.export,"离线导出");
    const csv=parseCsvText(text);
    exp={identity:meta.identity,fields:csv.fields,rows:csv.rows,rowKind:"csv",meta,recordIdList:null};
  }else{
    block("export-type","仅支持本机 .json 或 .csv 离线导出文件");
  }

  const expect=parseExpect(args.expect);

  let nowMs=Date.now();
  if(args.now!==undefined){
    let n=tsMs(args.now);
    if(n===null&&/^\d{10,16}$/.test(args.now))n=Number(args.now);
    if(n===null||!Number.isSafeInteger(n)||n<=0)
      block("usage","--now 须为含时区 ISO 时间或毫秒时间戳");
    nowMs=n;
  }

  const report=auditExport(exp,expect,nowMs);
  emit(report,report.ok?0:1);
}

try{
  main();
}catch(err){
  if(err instanceof Blocked)blockedReport(err.code,err.message,err.evidence??{});
  blockedReport("internal-error",`审计异常：${String(err?.message??err).slice(0,160)}`,{artifact:"internal",errorType:err?.constructor?.name??typeof err});
}
