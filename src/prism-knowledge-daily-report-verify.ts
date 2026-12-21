// H49-D 1523D 飞书日报原表「已受理待核」只读消费函数。
// 只接 F a3403ea 契约（DailyInsertAdapter.scan3/readById、StoredRowIdentity 结构），
// 不 import F 文件、不做飞书传输、不复制 writer 逻辑。
// 纪律：
//   - 待核只按「已有行标识 readById」或「三键 store/platform/businessDay 查全分页」查证；
//   - 缺项保持待处理，绝不发新写入（本模块连 insert 原语都不接收）；
//   - 绝不修改已有记录、绝不顺带刷新其他表或知识库——纯读路径；
//   - 回读三项（固定指标）任一不一致/多行/身份异日/在途/不可读，一律保持待处理不核销；
//   - expectedFields 必填完整唯一合法字段清单，不得由缺项自动缩小要求；
//   - 行标识命中后以三键复查的最终行为准重新核验（行号+门店/平台/业务日+三项值+冻结）。

export interface DailyReportVerifyRow{
  recordId?:string;store?:string;platform?:string;businessDay?:string;key3?:string;
  metrics?:Record<string,number|null>;frozen?:boolean;source?:string;batchId?:string;revision?:number;
}
// 与 F DailyInsertAdapter.scan3/readById 结构一致；主线可直接传 host.adapter。
export interface DailyReportVerifyReadPort{
  scan3?(q:{store:string;platform:string;businessDay:string},cursor?:string):Promise<{rows:DailyReportVerifyRow[];next?:string|null}>;
  readById?(recordId:string):Promise<DailyReportVerifyRow|null>;
  // writer 在途占用（可选）——不可读即按待处理保留，不误判已落地。
  inFlight?(q:{store:string;platform:string;businessDay:string}):Promise<boolean>;
}
export interface PendingDailyReportItem{
  // 主线给出的待核项标识（业务键/回执号），仅用于回报定位，不参与判定。
  key:string;
  // writer 回执里已拿到的行标识——优先按它查证；缺省走三键查全分页。
  recordId?:string;
  store:string;platform:string;businessDay:string;
  // 该次受理声明写入的固定指标（非财务三项）期望值；逐项比对。
  metrics:Record<string,number|null>;
  // 行三项齐全口径（必填）：必须恰为系统固定三项（曝光人数/新增收藏/新增评价）。
  // 任意一项/未知字段/缺项都不计正式完整——不得由输入清单自行降低标准。
  expectedFields:readonly string[];
}
export type DailyReportVerifyVerdict=
  |"confirmed"      // 行已落地且三键三值一致——可核销
  |"missing"        // 三键无行且无行标识可读——保持待处理，不补写
  |"mismatch"       // 行在但指标不符/身份异日——保持待处理
  |"ambiguous"      // 三键多行——保持待处理待人工
  |"in-flight"      // writer 在途占用或行级冻结——保持待处理
  |"unverifiable";  // 读原语不可用/异常/游标重复——保持待处理

export interface DailyReportVerifyResult{
  key:string;verdict:DailyReportVerifyVerdict;detail?:string;
  recordId?:string;scanned?:number;
}

const EXPECTED_STORE=(s:string)=>s.trim();

// 1531D 反例修复：行身份与内容齐全才 confirmed——
//   - 行标识必须真实匹配（readById 返回的行号与受理回执不符即拒）；
//   - 同门店/平台/业务日三者必须齐全非空且一致，行缺 businessDay 不得放行；
//   - key3 与逐列有冲突即拒（行数据自相矛盾）；
//   - 三项指标必须齐全且有效：缺失/null/非数一律不符，零值是有效值、不得把缺失当零。
function key3Conflict(row:DailyReportVerifyRow):boolean{
  if(!row.key3)return false;
  const parts=row.key3.split("/");
  if(parts.length!==3)return true;
  if(row.store!==undefined&&parts[0]!==row.store)return true;
  if(row.platform!==undefined&&parts[1]!==row.platform)return true;
  if(row.businessDay!==undefined&&parts[2]!==row.businessDay)return true;
  return false;
}
// 1740D/1747D：指标有效值 = 非负安全整数（0 有效；负数/非整数/null/缺失一律无效）。
function validMetric(v:unknown):v is number{return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;}
// 1747D 生产专用固定口径：日报正式完整 = 系统固定三项（与 F a3403ea DAILY_REPORT_TRIPLE 一致，
// 本地常量不 import F 文件）。未知字段/任意一项/缺项都不计正式完整。
export const DAILY_REPORT_FIXED_FIELDS=["曝光人数","新增收藏","新增评价"] as const;
// expectedFields 必须恰为固定三项（顺序不限）——输入清单自行降低标准一律不算数。
function declaredFields(item:PendingDailyReportItem):readonly string[]|null{
  const ef=item.expectedFields;
  if(!Array.isArray(ef)||ef.length!==DAILY_REPORT_FIXED_FIELDS.length)return null;
  const seen=new Set<string>();
  for(const f of ef){
    if(typeof f!=="string"||!(DAILY_REPORT_FIXED_FIELDS as readonly string[]).includes(f)||seen.has(f))return null;
    seen.add(f);
  }
  return DAILY_REPORT_FIXED_FIELDS;
}
function rowVerdict(row:DailyReportVerifyRow,item:PendingDailyReportItem,fields:readonly string[]):{verdict:"confirmed"|"mismatch";detail?:string}{
  if(key3Conflict(row))return {verdict:"mismatch",detail:"key3 与逐列冲突——行数据自相矛盾，保持待处理"};
  if(EXPECTED_STORE(String(row.store??""))!==EXPECTED_STORE(item.store)||row.platform!==item.platform
    ||!row.businessDay||row.businessDay!==item.businessDay)
    return {verdict:"mismatch",detail:"行身份不齐或不符（门店/平台/业务日）——保持待处理"};
  const expectKey3=[item.store,item.platform,item.businessDay].join("/");
  if(row.key3&&row.key3!==expectKey3)return {verdict:"mismatch",detail:"key3 与待核定位不符——保持待处理"};
  const m=row.metrics??{};const declared=item.metrics;
  // 齐全集 = expectedFields ∪ 受理声明键：行值必须有效且逐项相等；
  // expectedFields 有而声明缺的键天然不符（undefined≠number）——缺项不得缩小要求。
  for(const f of new Set([...fields,...Object.keys(declared)])){
    if(!validMetric(m[f]))return {verdict:"mismatch",detail:`指标不齐或无效：${f}——缺失不得填零，保持待处理`};
    if(m[f]!==declared[f])return {verdict:"mismatch",detail:`指标 ${f} 与受理声明不符——保持待处理`};
  }
  return {verdict:"confirmed"};
}

async function scanAll(port:DailyReportVerifyReadPort,q:{store:string;platform:string;businessDay:string}){
  const rows:DailyReportVerifyRow[]=[];const seen=new Set<string>();let cursor:string|undefined;
  do{
    const page=await port.scan3!(q,cursor);
    rows.push(...(page.rows??[]));
    if(page.next){if(seen.has(page.next))throw new Error("分页游标重复");seen.add(page.next);}
    cursor=page.next??undefined;
  }while(cursor);
  return rows;
}

// 单条只读查证：永不写。recordId 优先 readById；缺失/不可读回退三键查证；两者皆无=missing。
export async function verifyPendingDailyReportRow(item:PendingDailyReportItem,port:DailyReportVerifyReadPort):Promise<DailyReportVerifyResult>{
  const base={key:item.key};
  const q={store:item.store,platform:item.platform,businessDay:item.businessDay};
  if(!item.store||!item.platform||!item.businessDay||!item.metrics||Object.keys(item.metrics).length===0)
    return {...base,verdict:"unverifiable",detail:"待核项定位或指标缺失，无法查证"};
  const fields=declaredFields(item);
  if(!fields)return {...base,verdict:"unverifiable",detail:"指标字段口径必须恰为系统固定三项（曝光人数/新增收藏/新增评价）——输入清单不得自行降低标准"};
  for(const [k,v] of Object.entries(item.metrics)){
    if(!(DAILY_REPORT_FIXED_FIELDS as readonly string[]).includes(k))
      return {...base,verdict:"unverifiable",detail:`受理声明含未知字段：${k}——不计正式完整`};
    if(!validMetric(v))return {...base,verdict:"unverifiable",detail:`受理声明指标非法：${k}——须非负安全整数，保持待处理`};
  }
  // writer 在途：优先尊重在途声明，避免把未决批次误判为已落地/未落地。
  if(port.inFlight){
    let busy:boolean;
    try{busy=await port.inFlight(q);}catch{return {...base,verdict:"unverifiable",detail:"在途状态不可读——保持待处理"};}
    if(busy)return {...base,verdict:"in-flight",detail:"写入方在途占用——保持待处理"};
  }
  // 三键查全分页（多页查重）；无 scan3 时行标识路径也无法复核唯一性。
  const scanChecked=async()=>{
    if(typeof port.scan3!=="function")return {rows:null as DailyReportVerifyRow[]|null,detail:"缺 scan3 只读原语——无法查重"};
    try{return {rows:await scanAll(port,q)};}catch{return {rows:null as DailyReportVerifyRow[]|null,detail:"三键查询失败或游标重复——保持待处理"};}
  };
  // 路径一：已有行标识 readById——真实行号必须匹配；通过后仍须三键多页查重，不得因行ID跳过。
  if(item.recordId&&typeof port.readById==="function"){
    let row:DailyReportVerifyRow|null;
    try{row=await port.readById(item.recordId);}
    catch{return {...base,verdict:"unverifiable",recordId:item.recordId,detail:"按行标识读回异常——保持待处理"};}
    if(row){
      if(row.frozen)return {...base,verdict:"in-flight",recordId:item.recordId,detail:"行已冻结——保持待处理"};
      if(row.recordId!==item.recordId)
        return {...base,verdict:"mismatch",recordId:item.recordId,detail:`读回行号 ${row.recordId??"(缺)"} 与受理回执不符——保持待处理`};
      const v=rowVerdict(row,item,fields);
      if(v.verdict!=="confirmed")return {...base,verdict:v.verdict,recordId:item.recordId,detail:v.detail};
      // 唯一性复查：三键查全分页，必须恰一行且行号一致——不得因行ID跳过查重多页。
      const s=await scanChecked();
      if(!s.rows)return {...base,verdict:"unverifiable",recordId:item.recordId,detail:s.detail};
      if(s.rows.length!==1||s.rows[0].recordId!==item.recordId)
        return {...base,verdict:"ambiguous",recordId:item.recordId,scanned:s.rows.length,detail:"三键复查非唯一行或行号错位——保持待处理"};
      // 1740D：以 scan 复查到的最终行为准重新核验——readById 快照可能已漂移
      // （新增收藏被改、行被冻结、门店/平台/业务日变更），全部逐列重核，不得沿用先读结果。
      const final=s.rows[0];
      if(final.frozen)return {...base,verdict:"in-flight",recordId:item.recordId,scanned:1,detail:"复查行已冻结——保持待处理"};
      const fv=rowVerdict(final,item,fields);
      if(fv.verdict!=="confirmed")return {...base,verdict:fv.verdict,recordId:item.recordId,scanned:1,detail:fv.detail};
      return {...base,verdict:"confirmed",recordId:item.recordId,scanned:1};
    }
    // readById 空：行标识未命中，回退三键查证（仍只读）。
  }
  // 路径二：三键查全分页。
  const s=await scanChecked();
  if(!s.rows)return {...base,verdict:"unverifiable",recordId:item.recordId,detail:s.detail};
  if(s.rows.length===0)return {...base,verdict:"missing",recordId:item.recordId,scanned:0,detail:"三键无行——保持待处理，不发新写入"};
  if(s.rows.length>1)return {...base,verdict:"ambiguous",recordId:item.recordId,scanned:s.rows.length,detail:"三键多行——保持待处理待人工"};
  const r0=s.rows[0];
  if(r0.frozen)return {...base,verdict:"in-flight",recordId:r0.recordId??item.recordId,scanned:1,detail:"行已冻结——保持待处理"};
  // 受理回执带行号时，表内行必须同号——错位/缺号说明受理行与表内行对不上，不得核销。
  if(item.recordId&&r0.recordId!==item.recordId)
    return {...base,verdict:"mismatch",recordId:item.recordId,scanned:1,detail:`表内行号 ${r0.recordId??"(缺)"} 与受理回执不符——保持待处理`};
  const v=rowVerdict(r0,item,fields);
  return {...base,verdict:v.verdict,recordId:r0.recordId??item.recordId,scanned:1,...(v.detail?{detail:v.detail}:{})};
}

// 批量消费：按 store|platform|businessDay|key 排序分段，主线持久化 cursor 即可中断续传。
// 每条仍走 verifyPendingDailyReportRow；缺项逐条保留待处理。
export async function verifyPendingDailyReportRows(
  items:PendingDailyReportItem[],port:DailyReportVerifyReadPort,opts:{cursor?:string;limit?:number}={},
):Promise<{results:DailyReportVerifyResult[];processed:number;nextCursor:string;done:boolean;counts:Record<string,number>}>{
  const limit=Math.max(1,Math.min(opts?.limit??50,200));
  const decorated=(items??[]).map((it,i)=>({it,key:[it.store,it.platform,it.businessDay,it.key].join("|"),i}))
    .sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:a.i-b.i);
  const start=opts?.cursor?decorated.findIndex(x=>x.key>opts.cursor!):0;
  const from=start<0?decorated.length:start;
  const slice=decorated.slice(from,from+limit);
  const results:DailyReportVerifyResult[]=[];const counts:Record<string,number>={};
  for(const d of slice){const r=await verifyPendingDailyReportRow(d.it,port);results.push(r);counts[r.verdict]=(counts[r.verdict]??0)+1;}
  return {results,processed:slice.length,nextCursor:slice.at(-1)?.key??opts?.cursor??"",done:from+slice.length>=decorated.length,counts};
}
