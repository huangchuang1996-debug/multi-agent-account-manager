// 飞书统一存储的受控写入流程（折光唯一正式业务存储的写入侧契约）。
// 定位六元组：实体店＋平台＋账号别名＋业务日＋报表类型＋指标口径版本。
// 纪律：先核来源与最近版本→写入→读回关键字段；迟到空值不覆盖有效数字；
// 真零须显式零证据；飞书不可用没有第二套可写库——转待核，不落本地替身。
// 适配器接口注入：测试中本地替身，正式接 lark-cli/官方 API 时同契约替换。

export type RecordLocator = {
  store:string; platform:string; accountAlias:string;
  businessDay:string; reportType:string; metricVersion:string;
};
export type Metrics = Record<string, number|null>;
export type WritePayload = {
  metrics:Metrics;
  evidenceStore:string;      // 采集证据上显示的店名（唯一匹配才可）
  expectedStoreName:string;  // 该实体登记的全名
  capturedAt:number;         // 采集时间（毫秒）
  now:number;
  zeroEvidence?:boolean;
};
// 原件读回形态：H49 起可选携带行标识/自报营业日/采集毫秒，供对账诊断；
// 未提供的适配器仍满足契约——对应诊断自动降级，不猜不编。
export type StoredRecord = {
  metrics:Metrics; revision:number; source?:string;
  recordId?:string;    // 原件行标识——重复/错位诊断可定位到行
  businessDay?:string; // 原件自报营业日——日期不符诊断依据；缺省视为与键同日
  capturedAt?:number;  // 原件采集毫秒——迟到诊断依据；缺省不判迟到
  batchId?:string;     // 原件写入批次标记——1400F 严格验收的批次关联依据
};
export interface FeishuAdapter {
  read(key:string):Promise<StoredRecord|null>;
  write(key:string,value:{metrics:Metrics;source:string},expectedRevision:number):Promise<{ok:boolean;reason?:string;revision?:number}>;
  readback(key:string):Promise<{metrics:Metrics;revision:number}|null>;
  // H49: 可选列举——对账需发现同键重复行；无此能力时降级为单条 read。
  list?(key:string):Promise<StoredRecord[]>;
}
// 对账只读口：只需 read（可选 list）。生产直接传 larkCliAdapter；
// 测试传虚构替身。任何实现对账路径都不得触到 write/readback。
export type FeishuReadPort = Pick<FeishuAdapter,"read"|"list">;

export function recordKey(l:RecordLocator){
  for(const [k,v] of Object.entries(l))if(!v||typeof v!=="string")throw new Error(`定位要素缺失: ${k}`);
  return [l.store,l.platform,l.accountAlias,l.businessDay,l.reportType,l.metricVersion].join("/");
}

const sameStore=(a:string,b:string)=>a.trim()===b.trim()&&a.trim().length>0;

export async function controlledWrite(adapter:FeishuAdapter,loc:RecordLocator,payload:WritePayload){
  if(!Number.isSafeInteger(payload.capturedAt)||payload.capturedAt<=0||payload.capturedAt>payload.now)
    return {status:"rejected" as const,reason:"采集时间非法或在未来"};
  if(!sameStore(payload.evidenceStore,payload.expectedStoreName))
    return {status:"rejected" as const,reason:"证据店名与登记不符，疑似串店"};
  const key=recordKey(loc);
  let prior:null|{metrics:Metrics;revision:number};
  try{
    prior=await adapter.read(key);
  }catch{
    return {status:"needs-check" as const,localFallback:false,reason:"读取现有版本失败，飞书不可用时不落第二套"};
  }
  // 唯一写入方纪律：发现外来写入不静默合并覆盖——标冲突待核，禁止双写。
  if(prior&&(prior as {source?:string}).source&&(prior as {source?:string}).source!=="prism-controlled")
    return {status:"conflict" as const,reason:"记录被写入方之外修改，须核对唯一正式写入方"};
  // 迟到空值不覆盖有效数字：逐字段合并
  const merged:Metrics={};
  let anyChange=false;
  const incoming=Object.entries(payload.metrics);
  for(const [field,value] of incoming){
    const cur=prior?.metrics?.[field];
    const m=mergeMetric(cur??null,value,{zeroEvidence:!!payload.zeroEvidence});
    merged[field]=m.value;
    // H16: undefined 与 null 同属"无值"，不得误判有变化写成空行（冒烟实证发现的假阳性）
    const curNorm=cur??null;
    if(m.value!==curNorm)anyChange=true;
  }
  if(!anyChange)return {status:"skipped" as const,reason:"空值或无变化不覆盖，不写成空行",revision:prior?.revision};
  try{
    const w=await adapter.write(key,{metrics:merged,source:"prism-controlled"},prior?.revision??0);
    if(!w.ok)return {status:"conflict" as const,reason:"版本冲突，不盲覆盖"};
    const rb=await adapter.readback(key);
    if(!rb)return {status:"needs-check" as const,localFallback:false,reason:"读回失败"};
    for(const [field] of incoming){
      if(rb.metrics[field]!==merged[field])
        return {status:"quarantined" as const,reason:"读回关键字段与写入不一致，进隔离待核"};
    }
    return {status:"written" as const,revision:w.revision};
  }catch{
    return {status:"needs-check" as const,localFallback:false,reason:"写入异常，飞书不可用时不落第二套"};
  }
}

// 合并语义：null 永不覆盖有值；0 必须有显式零证据才覆盖有值；新值覆盖需非空。
export function mergeMetric(current:number|null|undefined,incoming:number|null,opts:{zeroEvidence:boolean}){
  if(incoming===null)return {value:current??null,applied:false};
  if(incoming===0&&current!=null&&current!==0&&!opts.zeroEvidence)return {value:current,applied:false};
  return {value:incoming,applied:true};
}

export function cellStatus(cell:{value:number|null;zeroEvidence?:boolean;reason?:string}){
  if(cell.value===0&&cell.zeroEvidence)return "真零";
  // 无证据零值不断言真零——按待核验处理（H41审计修复：0可能意味着未采到而非真无）
  if(cell.value===0)return "零待核";
  if(cell.value!==null)return "有值";
  switch(cell.reason){
    case "not-enabled":return "未开通";
    case "pending-login":return "待登录";
    case "delayed":return "延迟";
    case "error":return "错误";
    default:return "无结果";
  }
}

// 分区容量（按飞书免费档 2000 行/表保守规划）：平台×月份分表。
export function partitionCapacity(stores:number,channelsPerStore:number,days:number){
  return {rowsPerPlatformMonth:stores*days,totalRows:stores*channelsPerStore*days};
}
export function partitionStatus(p:{rows:number;limit:number}){
  const ratio=p.rows/p.limit;
  if(p.rows>=p.limit)return {level:"full" as const,writable:false,ratio};
  if(ratio>=0.85)return {level:"verify85" as const,writable:true,ratio};
  if(ratio>=0.7)return {level:"warn70" as const,writable:true,ratio};
  return {level:"normal" as const,writable:true,ratio};
}

// ── H49 日报逐渠道原件读回对账（只读）──────────────────────────────────
// 同日+同门店+同平台+同指标版本的原件读回核对，输出逐渠道诊断与汇总。
// 纪律：只读不写不补；当日键下无记录=missing，原件自报营业日不符=
// date-mismatch——历史读回永不冲抵当日；缺项按字段名列出，不填零不补写。
// 迟到以原件 capturedAt 对比调用方给的采集截止；权限类读取失败单列
// permission，其余读失败 unreadable——读不回即不知，不猜不编。
// 主线接点：生产直接传 larkCliAdapter（FeishuAdapter 兼容 FeishuReadPort）；
// list/businessDay/capturedAt 为可选能力，适配器未提供时对应诊断自动降级。

export type ReconcileExpectation = {
  locator:RecordLocator;      // businessDay 必须等于对账营业日
  expectedFields:string[];    // 该渠道当日报表应有的指标字段；空数组=只核存在
  cutoff?:number;             // 采集截止毫秒；原件 capturedAt 晚于它记迟到
};
export type ChannelStatus =
  "ok"|"late"|"partial"|"empty-sync"|"missing"
  |"duplicate"|"date-mismatch"|"permission"|"unreadable";
export type ChannelDiagnosis = {
  key:string; locator:RecordLocator; status:ChannelStatus;
  late:boolean;               // 原件 capturedAt 晚于截止（可判定时）
  revision:number|null; recordDay:string|null; capturedAt:number|null;
  recordCount:number; recordIds:string[];
  presentFields:string[];     // 当日原件已回传字段（真零回传算有值）
  missingFields:string[];     // 当日缺项字段——只列名，不填零
  extraFields:string[];       // 原件上预期外字段——口径疑异线索
  staleIgnored:number;        // 同键下非当日记录数——不冲抵当日
  dayRecords:StoredRecord[];  // 当日匹配的原件行——供批次验收与取证
  detail?:string;
};
export type ReconcileSummary = {
  total:number; ok:number; late:number; partial:number; emptySync:number;
  missing:number; duplicate:number; dateMismatch:number; permission:number;
  unreadable:number; lateFlagged:number; missingFieldTotal:number;
};

const isPermErr=(e:unknown)=>{
  const c=(e as {code?:unknown})?.code;
  const m=String((e as {message?:unknown})?.message??e??"");
  return c==="permission"||c===403||c==="403"||/permission|forbidden|403|权限/i.test(m);
};

// 1341F 只读适配器：把现有飞书适配器（含完整 FeishuAdapter）收拢为对账口——
// 只暴露 read/list，write/readback 永不透传；无 list 能力时由 read 合成，
// 与单条读语义等价。严禁默认写路径在此硬性落地。
// 出口 list 必有——下游不必再判能力降级。
export type StrictReadPort = {
  read(key:string):Promise<StoredRecord|null>;
  list(key:string):Promise<StoredRecord[]>;
};
export function toFeishuReadPort(a:FeishuReadPort):StrictReadPort{
  const list=a.list?(key:string)=>a.list!(key)
    :async(key:string)=>{const r=await a.read(key);return r?[r]:[];};
  return {read:(key:string)=>a.read(key),list};
}

export async function reconcileDailyOriginals(
  adapter:FeishuReadPort,businessDay:string,expected:ReconcileExpectation[],
){
  if(!businessDay||typeof businessDay!=="string")throw new Error("对账营业日缺失");
  const port=toFeishuReadPort(adapter);
  const channels:ChannelDiagnosis[]=[];
  for(const e of expected){
    if(e.locator.businessDay!==businessDay)
      throw new Error(`对账营业日不符: 对账日 ${businessDay}，定位 ${e.locator.businessDay}`);
    const key=recordKey(e.locator);
    const exp=e.expectedFields??[];
    const base={key,locator:e.locator,late:false,revision:null as number|null,
      recordDay:null as string|null,capturedAt:null as number|null,
      recordCount:0,recordIds:[] as string[],presentFields:[] as string[],
      missingFields:[...exp],extraFields:[] as string[],staleIgnored:0,
      dayRecords:[] as StoredRecord[]};
    let records:StoredRecord[];
    try{
      records=await port.list(key);
    }catch(err){
      channels.push({...base,status:isPermErr(err)?"permission":"unreadable",
        detail:String((err as {message?:unknown})?.message??err)});
      continue;
    }
    const recordIds=records.map(r=>r.recordId).filter((x):x is string=>!!x);
    if(!records.length){channels.push({...base,status:"missing"});continue;}
    // 当日判定：原件自报营业日缺省视为与键同日；自报异日一律不算当日覆盖。
    const matched=records.filter(r=>!r.businessDay||r.businessDay===businessDay);
    const stale=records.length-matched.length;
    if(!matched.length){
      channels.push({...base,status:"date-mismatch",recordCount:records.length,
        recordIds,recordDay:records[0].businessDay??null,staleIgnored:stale,
        detail:"读回原件非当日——历史记录不冲抵当日缺项"});
      continue;
    }
    const head={...base,recordCount:records.length,recordIds,staleIgnored:stale};
    if(matched.length>1){
      channels.push({...head,status:"duplicate",dayRecords:matched,
        recordDay:matched[0].businessDay??businessDay,revision:matched[0].revision,
        detail:`同键同日 ${matched.length} 条原件——须人工去重，不自动合并`});
      continue;
    }
    const r0=matched[0];
    const present=exp.filter(f=>typeof r0.metrics[f]==="number");
    const missing=exp.filter(f=>typeof r0.metrics[f]!=="number");
    const late=typeof r0.capturedAt==="number"&&typeof e.cutoff==="number"&&r0.capturedAt>e.cutoff;
    const cur={...head,revision:r0.revision,recordDay:r0.businessDay??null,
      capturedAt:typeof r0.capturedAt==="number"?r0.capturedAt:null,
      presentFields:present,missingFields:missing,late,dayRecords:[r0],
      extraFields:Object.keys(r0.metrics).filter(f=>!exp.includes(f))};
    if(!exp.length){channels.push({...cur,status:"ok"});continue;}
    if(!present.length){channels.push({...cur,status:"empty-sync"});continue;}
    if(missing.length){channels.push({...cur,status:"partial"});continue;}
    channels.push({...cur,status:late?"late":"ok"});
  }
  const summary:ReconcileSummary={total:channels.length,ok:0,late:0,partial:0,
    emptySync:0,missing:0,duplicate:0,dateMismatch:0,permission:0,unreadable:0,
    lateFlagged:0,missingFieldTotal:0};
  for(const c of channels){
    if(c.late)summary.lateFlagged++;
    summary.missingFieldTotal+=c.missingFields.length;
    if(c.status==="ok")summary.ok++;
    else if(c.status==="late")summary.late++;
    else if(c.status==="partial")summary.partial++;
    else if(c.status==="empty-sync")summary.emptySync++;
    else if(c.status==="missing")summary.missing++;
    else if(c.status==="duplicate")summary.duplicate++;
    else if(c.status==="date-mismatch")summary.dateMismatch++;
    else if(c.status==="permission")summary.permission++;
    else if(c.status==="unreadable")summary.unreadable++;
  }
  return {day:businessDay,channels,summary};
}

// ── 1341F 回执↔原件确认契约（离线可测）────────────────────────────────
// 输入：当日对账期望 + writer 侧写入回执（locator.businessDay 即回执自报业务日）。
// 输出五态＋残余 unconfirmed：
//   writer-not-initiated 该渠道无任何回执——原writer没有发起；
//   auth-missing        原件读回权限失败——飞书授权缺失（先于回执判定）；
//   historical-receipt  有回执但全部自报早于对账日——历史回执；
//   same-key-diff-day   有当日回执但原件自报异日——同键不同日；
//   confirmed           当日回执＋当日原件校验通过（ok/late/partial，
//                       完整性缺口仍由 status/missingFields 呈现）。
//   unconfirmed         其余：空sync、缺表、重复、读失败、未来回执——
//                       不可从空sync或缺表推断确认。
// 无回执但键下有原件→仍 writer-not-initiated，detail 提示外来写入；
// 渠道外回执进 orphanReceipts 原样回给调用方核对。

export type WriterReceipt = {
  locator:RecordLocator;    // 回执定位——businessDay 为回执自报业务日
  at?:number;               // 回执生成毫秒（可选，展示用）
  batchId?:string;          // 本批标识——严格验收只认与本批一致的回执
  metrics?:Metrics;         // 回执声称写入的指标——严格值比对（仅非财务字段）
  retransmit?:boolean;      // 调用方已知为重传——命中本批原件则只读核销
};
export type OriginalConfirmation =
  "confirmed"|"writer-not-initiated"|"auth-missing"|"historical-receipt"
  |"same-key-diff-day"|"unconfirmed";
// ── 1400F 本批业务验收（严格口径）────────────────────────────────────
// 兼容口径 confirmation 保留不变并单列；opts.batchId 给出才评估 batchVerdict。
// 只有可证明批次关联（原件 batchId 与本批一致）且全部非财务指标值与本批
// 声称一致，才判 batch-confirmed——没有可证明的批次关联不能声称本次已回传。
// 财务字段（opts.financialFields）不参与比对，结算口径另行核对。
// 同键同批多行 / 同批同键多回执 = 重传——只读核销：以最新版本/最新回执为凭，
// 其余计入 voided，不重复验收不重复计数；自标 retransmit 且原件命中本批
// →retransmit-voided，未命中不得核销。
export type BatchVerdict =
  "batch-confirmed"      // 同业务日同键且全部非财务指标与本批匹配
  |"retransmit-voided"   // 重传只读核销
  |"cloud-partial"       // 云端有行但部分缺项
  |"exec-pending"        // 执行待核：回执在而原件未落地/读失败/无批次关联
  |"original-wrong"      // 原件错误：异日旧行/异批行/多行无归属/值冲突/外来写入
  |"not-initiated"       // 未发起：本批无该渠道回执
  |"auth-missing";       // 无权限
export type ConfirmedChannel = ChannelDiagnosis & {
  confirmation:OriginalConfirmation;
  lastReceiptDay:string|null; // 该渠道最近回执自报营业日；无回执=null
  batchVerdict?:BatchVerdict; // 严格本批验收——opts.batchId 给出才评估
  batchLinked?:boolean;       // 原件批次关联已证明
  voidedReceipts?:number;     // 同批同键重传回执被只读核销数
  voidedRows?:number;         // 同键同批重传原件行被只读核销数
  mismatchFields?:string[];   // 与本批声称冲突的非财务字段
};
export type ConfirmSummary = ReconcileSummary & {
  confirmed:number; writerNotInitiated:number; authMissing:number;
  historicalReceipt:number; sameKeyDiffDay:number; unconfirmed:number;
  orphanReceipts:number;
  batchConfirmed:number; execPending:number; cloudPartial:number;
  originalWrong:number; batchAuthMissing:number; batchNotInitiated:number;
  retransmitVoided:number; voidedReceipts:number; voidedRows:number;
};

type StrictGroup={survivor:WriterReceipt;voided:WriterReceipt[]};
type StrictResult={v:BatchVerdict;linked:boolean;voidedRows:number;
  mismatchFields:string[];detail?:string};
function strictVerdict(c:ChannelDiagnosis,g:StrictGroup|undefined,batchId:string,fin:Set<string>,exp:string[]):StrictResult{
  const base={linked:false,voidedRows:0,mismatchFields:[] as string[]};
  if(c.status==="permission")return {...base,v:"auth-missing" as const};
  if(!g)return {...base,v:"not-initiated" as const};
  const r=g.survivor;
  if(c.status==="unreadable")return {...base,v:"exec-pending" as const,detail:"原件读回失败——本批执行待核"};
  const matched=c.dayRecords??[];
  if(!matched.length)return {...base,
    v:c.recordCount?"original-wrong" as const:"exec-pending" as const,
    detail:c.recordCount?"同键仅见异日旧行——历史行不冒充本批回传":"本批回执在而原件未落地——执行待核"};
  const assoc=matched.filter(m=>m.batchId===batchId);
  let row:StoredRecord;
  if(assoc.length){
    const s=[...assoc].sort((a,b)=>(b.revision??0)-(a.revision??0));
    row=s[0];base.linked=true;base.voidedRows=s.length-1; // 同键同批重传行只读核销
  }else if(matched.some(m=>m.batchId&&m.batchId!==batchId))
    return {...base,v:"original-wrong" as const,detail:"同键异批/外来标记行——非本批产物"};
  else if(matched.length!==1)
    return {...base,v:"original-wrong" as const,detail:"同键多行且无批次归属——原件错误待人工"};
  else row=matched[0];
  if(row.source&&row.source!=="prism-controlled")
    return {...base,v:"original-wrong" as const,detail:"原件为外来写入——非本写入方产物"};
  if(!base.linked)
    return {...base,v:"exec-pending" as const,detail:"原件存在但无批次关联——不能声称本批已回传"};
  const claims=Object.entries(r.metrics??{}).filter(([f])=>!fin.has(f));
  const mismatch=claims.filter(([f,v])=>typeof row.metrics[f]==="number"&&row.metrics[f]!==v).map(([f])=>f);
  if(mismatch.length)return {...base,v:"original-wrong" as const,mismatchFields:mismatch,
    detail:"本批声称指标与原件值冲突："+mismatch.join("、")};
  // 缺项以所选定行实测为准（duplicate 诊断的 missingFields 是保守全缺，不适用）。
  const miss=[...exp.filter(f=>typeof row.metrics[f]!=="number"),
    ...claims.filter(([f])=>row.metrics[f]==null).map(([f])=>f)
      .filter(f=>!exp.includes(f))];
  if(miss.length)return {...base,v:"cloud-partial" as const,detail:"云端有行但部分缺项："+miss.join("、")};
  return {...base,v:r.retransmit?"retransmit-voided" as const:"batch-confirmed" as const};
}

export async function confirmDailyOriginals(
  adapter:FeishuReadPort,businessDay:string,
  expected:ReconcileExpectation[],receipts:WriterReceipt[],
  opts?:{batchId?:string;financialFields?:string[]},
){
  const base=await reconcileDailyOriginals(adapter,businessDay,expected);
  const chanKey=(l:RecordLocator)=>[l.store,l.platform,l.accountAlias,l.reportType,l.metricVersion].join("/");
  const known=new Set(expected.map(e=>chanKey(e.locator)));
  const expByChan=new Map(expected.map(e=>[chanKey(e.locator),e.expectedFields??[]]));
  const byChannel=new Map<string,WriterReceipt[]>();
  const orphanReceipts:WriterReceipt[]=[];
  for(const r of receipts){
    recordKey(r.locator); // 回执定位六要素齐全——自报业务日不得缺省
    const ck=chanKey(r.locator);
    if(!known.has(ck)){orphanReceipts.push(r);continue;}
    const arr=byChannel.get(ck);if(arr)arr.push(r);else byChannel.set(ck,[r]);
  }
  // 严格口径只收本批且自报当日的回执；同批同键多回执按最新为凭，其余只读核销。
  const strict=!!opts?.batchId;
  const fin=new Set(opts?.financialFields??[]);
  const strictByChannel=new Map<string,StrictGroup>();
  const voidedReceipts:WriterReceipt[]=[];
  if(strict){
    const grp=new Map<string,WriterReceipt[]>();
    for(const r of receipts){
      if(r.batchId!==opts!.batchId||r.locator.businessDay!==businessDay)continue;
      const ck=chanKey(r.locator);
      if(!known.has(ck))continue;
      const arr=grp.get(ck);if(arr)arr.push(r);else grp.set(ck,[r]);
    }
    for(const [ck,arr] of grp){
      const s=arr.slice().sort((a,b)=>((a.retransmit?1:0)-(b.retransmit?1:0))||((b.at??0)-(a.at??0)));
      strictByChannel.set(ck,{survivor:s[0],voided:s.slice(1)});
      voidedReceipts.push(...s.slice(1));
    }
  }
  const channels:ConfirmedChannel[]=base.channels.map(c=>{
    const rs=byChannel.get(chanKey(c.locator))??[];
    const lastReceiptDay=rs.length?rs.map(r=>r.locator.businessDay).sort().at(-1)!:null;
    let confirmation:OriginalConfirmation;let detail=c.detail;
    if(c.status==="permission")confirmation="auth-missing";
    else if(!rs.length){
      confirmation="writer-not-initiated";
      if(c.recordCount>0)detail="无当日回执但键下有原件——非本写入方产物，须核对外来写入";
    }else if(!rs.some(r=>r.locator.businessDay===businessDay)){
      if(rs.some(r=>r.locator.businessDay<businessDay))confirmation="historical-receipt";
      else{confirmation="unconfirmed";detail="回执自报晚于对账日——回执口径异常";}
    }else if(c.status==="date-mismatch")confirmation="same-key-diff-day";
    else if(c.status==="ok"||c.status==="late"||c.status==="partial")confirmation="confirmed";
    else confirmation="unconfirmed";
    const out:ConfirmedChannel={...c,confirmation,lastReceiptDay,detail};
    if(strict){
      const g=strictByChannel.get(chanKey(c.locator));
      const bv=strictVerdict(c,g,opts!.batchId!,fin,
        expByChan.get(chanKey(c.locator))??[]);
      out.batchVerdict=bv.v;out.batchLinked=bv.linked;
      out.voidedReceipts=g?.voided.length??0;
      out.voidedRows=bv.voidedRows;
      if(bv.mismatchFields.length)out.mismatchFields=bv.mismatchFields;
      if(bv.detail)out.detail=out.detail?out.detail+"；"+bv.detail:bv.detail;
    }
    return out;
  });
  const summary:ConfirmSummary={...base.summary,
    confirmed:0,writerNotInitiated:0,authMissing:0,historicalReceipt:0,
    sameKeyDiffDay:0,unconfirmed:0,orphanReceipts:orphanReceipts.length,
    batchConfirmed:0,execPending:0,cloudPartial:0,originalWrong:0,
    batchAuthMissing:0,batchNotInitiated:0,retransmitVoided:0,
    voidedReceipts:voidedReceipts.length,voidedRows:0};
  for(const c of channels){
    if(c.confirmation==="confirmed")summary.confirmed++;
    else if(c.confirmation==="writer-not-initiated")summary.writerNotInitiated++;
    else if(c.confirmation==="auth-missing")summary.authMissing++;
    else if(c.confirmation==="historical-receipt")summary.historicalReceipt++;
    else if(c.confirmation==="same-key-diff-day")summary.sameKeyDiffDay++;
    else if(c.confirmation==="unconfirmed")summary.unconfirmed++;
    summary.voidedRows+=c.voidedRows??0;
    if(c.batchVerdict==="batch-confirmed")summary.batchConfirmed++;
    else if(c.batchVerdict==="exec-pending")summary.execPending++;
    else if(c.batchVerdict==="cloud-partial")summary.cloudPartial++;
    else if(c.batchVerdict==="original-wrong")summary.originalWrong++;
    else if(c.batchVerdict==="auth-missing")summary.batchAuthMissing++;
    else if(c.batchVerdict==="not-initiated")summary.batchNotInitiated++;
    else if(c.batchVerdict==="retransmit-voided")summary.retransmitVoided++;
  }
  return {day:businessDay,channels,summary,orphanReceipts,voidedReceipts};
}

// ── 1417F 正式日报仅新增入口（补缺行，绝不合并）────────────────────────
// 与 controlledWrite 的六维键+合并语义不同：按「规范实体+平台+业务日」
// 三键查尽分页——该槽位已有任何行（含部分值、异账号别名、异指标版本）都
// 不再插入；多行/冻结/身份或日期不明/外来写入在途一律不写。
// 受理门槛：已核准、非财务必填项齐、零值须 zeroEvidence；适配器须声明
// 原子仅新增+三键分页+授权域限定原表与单一业务日，不支持即挂起。
// 写后按回执行标识 readById 复核三键三值与唯一性；写超时/冲突/读回失败
// 一律 check-first——结果未知先查后判，重启重入即见已落地行，绝不重发。

export type StoredRowIdentity = Omit<StoredRecord,"revision"> & {
  revision?:number; // 原表可能无版本列——缺省不影响三键三值判定，仅如实回显
  key3?:string; store?:string; platform?:string; frozen?:boolean;
};
export interface DailyInsertAdapter {
  // 能力声明：原子仅新增、三键分页、授权域（原表+单一业务日+域级冻结）。
  // 未声明=不支持→挂起；frozen 由授权域承载——空表不依赖行级标志。
  caps?:{atomicInsert?:boolean;pagedScan3?:boolean;
    scope?:{tableId?:string;businessDay?:string;frozen?:boolean}};
  scan3(q:{store:string;platform:string;businessDay:string},cursor?:string)
    :Promise<{rows:StoredRowIdentity[];next?:string|null}>;
  insert(row:{key3:string;store:string;platform:string;businessDay:string;
    metrics:Metrics;source:string;batchId:string})
    :Promise<{ok:boolean;recordId?:string;reason?:string}>;
  readById(recordId:string):Promise<StoredRowIdentity|null>;
}
export type InsertDecision =
  "inserted"           // 新增成功且读回复核通过
  |"exists"            // 三键已有行（含部分值/异别名/异版本）——不重复插入
  |"ambiguous"         // 三键多行——不写
  |"frozen"            // 行已冻结——不写
  |"identity-unclear"  // 身份或日期不明（负载声明不符或行自报异日/缺报）
  |"in-flight"         // 其他写入方在途/外来占用——不写
  |"rejected"          // 未核准/必填不齐/零无依据——拒收
  |"suspended"         // 原子仅新增/分页/授权域不支持——挂起
  |"quarantined"       // 写后读回复核不过——隔离待核
  |"check-first";      // 写超时/冲突/读回失败——先查后判，不重发

export async function insertDailyRow(
  adapter:DailyInsertAdapter,
  loc:{store:string;platform:string;businessDay:string},
  payload:{metrics:Metrics;approved:boolean;declaredStore:string;declaredDay:string;
    batchId:string;zeroEvidence?:boolean|string[];at?:number},
  opts:{requiredFields:string[];tableId:string;verifyBatchId?:boolean},
):Promise<{status:InsertDecision;recordId?:string;revision?:number;scanned:number;detail?:string}>{
  const fail=(status:InsertDecision,scanned:number,detail:string)=>({status,scanned,detail});
  // 受理门槛：真实来源明确核准、单店单平台单业务日、声明一致、本批标识
  if(payload.approved!==true)return fail("rejected",0,"未经核准不写入");
  if(!loc.store||!loc.platform||!loc.businessDay)
    return fail("rejected",0,"定位须为单店单平台单业务日");
  if(!payload.batchId)return fail("rejected",0,"缺本批标识不写");
  if(!payload.declaredStore||payload.declaredStore!==loc.store||!payload.declaredDay||payload.declaredDay!==loc.businessDay)
    return fail("identity-unclear",0,"负载声明实体/业务日与定位不符——身份或日期不明不写");
  // 1421F 收口：必填口径必须恰为固定三项——为空或混入无关字段不得受理
  const rf=opts.requiredFields;
  if(!Array.isArray(rf)||rf.length!==3||new Set(rf).size!==3||rf.some(f=>typeof f!=="string"||!f))
    return fail("rejected",0,"必填口径须为固定三项——不得为空或混入无关字段");
  // 只构造三项，不透传其他字段；逐项零值依据（布尔=兼容全项声明）
  const ze=payload.zeroEvidence;const zeList=Array.isArray(ze)?ze:null;
  const out:Metrics={};
  for(const f of rf){
    const v=payload.metrics[f];
    if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0)
      return fail("rejected",0,`固定三项须为非负安全整数：${f}`);
    if(v===0&&ze!==true&&!(zeList&&zeList.includes(f)))
      return fail("rejected",0,`零值缺逐项依据：${f}`);
    out[f]=v;
  }
  // 能力与授权域：原子仅新增+三键分页+授权域限定原表与单一业务日，不支持即挂起
  const caps=adapter.caps;
  if(!caps||caps.atomicInsert!==true||caps.pagedScan3!==true)
    return fail("suspended",0,"适配器未声明原子仅新增与三键分页能力——挂起不写");
  if(caps.scope?.tableId!==opts.tableId||caps.scope?.businessDay!==loc.businessDay)
    return fail("suspended",0,"授权域未限定原表与单一业务日——挂起不写");
  if(caps.scope.frozen===true)return fail("frozen",0,"授权域声明该表该业务日已冻结——不写");
  // 三键查尽分页；游标重复=扫描不可信
  const key3=[loc.store,loc.platform,loc.businessDay].join("/");
  const scanAll=async()=>{
    const rows:StoredRowIdentity[]=[];const seen=new Set<string>();let cursor:string|undefined;
    do{
      const page=await adapter.scan3({store:loc.store,platform:loc.platform,businessDay:loc.businessDay},cursor);
      rows.push(...(page.rows??[]));
      if(page.next){if(seen.has(page.next))throw new Error("分页游标重复");seen.add(page.next);}
      cursor=page.next??undefined;
    }while(cursor);
    return rows;
  };
  let rows:StoredRowIdentity[];
  try{rows=await scanAll();}catch{
    return fail("check-first",0,"三键查询失败或游标重复——先查后判不写");
  }
  if(rows.length>1)return fail("ambiguous",rows.length,"三键多行——不写待人工");
  if(rows.length===1){
    const r0=rows[0];
    if(r0.frozen)return fail("frozen",1,"行已冻结——不写");
    if(r0.businessDay!==loc.businessDay)
      return fail("identity-unclear",1,"行自报营业日缺省或异日——日期不明不写");
    if(r0.source&&r0.source!=="prism-controlled")
      return fail("in-flight",1,"外来写入方占用/在途——不写");
    return fail("exists",1,"三键已有行（含部分值/异别名/异版本）——不重复插入");
  }
  // 原子仅新增：只写固定三项
  let ins:{ok:boolean;recordId?:string;reason?:string};
  try{
    ins=await adapter.insert({key3,store:loc.store,platform:loc.platform,
      businessDay:loc.businessDay,metrics:out,
      source:"prism-controlled",batchId:payload.batchId});
  }catch{
    return fail("check-first",0,"写入结果未知（疑似超时）——重查后再判，禁止盲补发");
  }
  if(!ins.ok)return fail("check-first",0,"原子仅新增冲突——疑似并发/已落地，重查后再判");
  if(!ins.recordId)return fail("check-first",0,"缺回执行标识——无法复核不算成功");
  // 按回执行标识读回：行身份必须齐全且实值相等——可选字段缺省不算成功
  let rb:StoredRowIdentity|null;
  try{rb=await adapter.readById(ins.recordId);}catch{
    return fail("check-first",0,"回执不可读——重查后再判");
  }
  if(!rb)return fail("check-first",0,"读回为空——结果未知先查后判");
  const keysOk=rb.businessDay===loc.businessDay&&rb.key3===key3&&rb.store===loc.store
    &&rb.platform===loc.platform&&rb.recordId===ins.recordId
    &&(opts.verifyBatchId===false||rb.batchId===payload.batchId);
  if(!keysOk)return fail("quarantined",0,"读回行身份不齐或不符——隔离待核");
  if(!rf.every(f=>rb.metrics[f]===out[f]))
    return fail("quarantined",0,"读回三值与写入不符——隔离待核");
  let rows2:StoredRowIdentity[];
  try{rows2=await scanAll();}catch{
    return fail("check-first",0,"唯一性复查失败——重查后再判");
  }
  if(rows2.length!==1||rows2[0].recordId!==ins.recordId)
    return fail("quarantined",rows2.length,"复查唯一性破坏——隔离待核");
  return {status:"inserted",recordId:ins.recordId,revision:rb.revision,scanned:0};
}

// ── 1454F/1506F 正式日报宿主适配入口 ─────────────────────────────────
// 把 insertDailyRow 接到「正式日报原表」：固定非财务三指标
// （曝光人数/新增收藏/新增评价），写原表仅允许定位三列+这三列共六列；
// 主线注入已授权原 writer 的精确原表原语（查全分页/幂等只新增/按行读回/
// 在途队列）与能力证据。缺原语或无据声明原子能力→missing 明列、caps 不虚标、
// 调用即 suspended；绝不触达泛化更新路径。
// 批次关联不落原表（六列白名单）——verifyBatchId 关闭，批次验收仍由
// confirmDailyOriginals 严格口径凭 writer 回执完成。

export const DAILY_REPORT_TRIPLE=["曝光人数","新增收藏","新增评价"] as const;
export const DAILY_REPORT_COLUMNS={store:"门店",platform:"平台",businessDay:"业务日期"} as const;

export interface DailyReportHostDeps {
  // 已授权原 writer 注入的精确原表原语（全部可选——缺则记入 missing）：
  scanPage?(q:{store:string;platform:string;businessDay:string},cursor?:string)
    :Promise<{rows:Record<string,unknown>[];next?:string|null}>;
  insertOnly?(fields:Record<string,unknown>)
    :Promise<{ok:boolean;recordId?:string;reason?:string}>;
  readById?(recordId:string):Promise<Record<string,unknown>|null>;
  // writer 侧在途占用（发送队列/未决批次）——可选；缺省仅凭行级标志判在途
  inFlight?(q:{store:string;platform:string;businessDay:string}):Promise<boolean>;
  // 能力证据：主线按真实 writer 已验证行为如实声明——无据不得声明
  evidence?:{idempotentInsertOnly?:boolean;fullPagination?:boolean};
}
export interface DailyReportHost {
  adapter:DailyInsertAdapter;
  tableId:string;
  missing:string[];                 // 明确缺项清单——非空即不得调用写入
  inFlight?:(q:{store:string;platform:string;businessDay:string})=>Promise<boolean>;
}

const HC=DAILY_REPORT_COLUMNS;
const toHostRow=(raw:Record<string,unknown>):StoredRowIdentity=>{
  const store=raw[HC.store] as string|undefined;
  const platform=raw[HC.platform] as string|undefined;
  const businessDay=raw[HC.businessDay] as string|undefined;
  const metrics:Metrics={};
  for(const f of DAILY_REPORT_TRIPLE)metrics[f]=raw[f] as number|null;
  return {
    recordId:raw.recordId as string|undefined,
    store,platform,businessDay,
    key3:store&&platform&&businessDay?[store,platform,businessDay].join("/"):undefined,
    metrics,
    frozen:raw.frozen===true?true:undefined,
    source:raw.source as string|undefined,
    batchId:raw.batchId as string|undefined,
    revision:typeof raw.revision==="number"?raw.revision:undefined,
  };
};

export function dailyReportHostAdapter(
  deps:DailyReportHostDeps,
  scope:{tableId:string;businessDay:string;frozen?:boolean},
):DailyReportHost{
  const missing:string[]=[];
  if(typeof deps.scanPage!=="function")missing.push("scanPage原语（原表三键查全分页）");
  if(typeof deps.insertOnly!=="function")missing.push("insertOnly原语（幂等只新增）");
  if(typeof deps.readById!=="function")missing.push("readById原语（按行读回）");
  if(deps.evidence?.idempotentInsertOnly!==true)missing.push("原子仅新增能力证据（evidence.idempotentInsertOnly）");
  if(deps.evidence?.fullPagination!==true)missing.push("查全分页能力证据（evidence.fullPagination）");
  const adapter:DailyInsertAdapter={
    caps:{
      atomicInsert:typeof deps.insertOnly==="function"&&deps.evidence?.idempotentInsertOnly===true,
      pagedScan3:typeof deps.scanPage==="function"&&deps.evidence?.fullPagination===true,
      scope:{tableId:scope.tableId,businessDay:scope.businessDay,frozen:scope.frozen===true},
    },
    async scan3(q,cursor){
      if(!deps.scanPage)throw new Error("缺scanPage原语");
      const page=await deps.scanPage(q,cursor);
      return {rows:(page.rows??[]).map(toHostRow),next:page.next??null};
    },
    async insert(row){
      if(!deps.insertOnly)return {ok:false,reason:"缺insertOnly原语"};
      // 六列白名单：定位三列+固定三指标，其余一律不透传
      const fields:Record<string,unknown>={
        [HC.store]:row.store,[HC.platform]:row.platform,[HC.businessDay]:row.businessDay,
      };
      for(const f of DAILY_REPORT_TRIPLE)fields[f]=row.metrics[f];
      return deps.insertOnly(fields);
    },
    async readById(recordId){
      if(!deps.readById)return null;
      const raw=await deps.readById(recordId);
      return raw?toHostRow(raw):null;
    },
  };
  return {adapter,tableId:scope.tableId,missing,
    inFlight:deps.inFlight?(q)=>deps.inFlight!(q):undefined};
}

export async function insertDailyReportRow(
  host:DailyReportHost,
  loc:{store:string;platform:string;businessDay:string},
  payload:{metrics:Metrics;approved:boolean;declaredStore:string;declaredDay:string;
    batchId:string;zeroEvidence?:boolean|string[];at?:number},
):Promise<{status:InsertDecision;recordId?:string;revision?:number;scanned:number;detail?:string}>{
  const fail=(status:InsertDecision,detail:string)=>({status,scanned:0,detail});
  // 凭据/能力缺失：明列缺项挂起，绝不无据声明原子能力
  if(host.missing.length)return fail("suspended","宿主缺项："+host.missing.join("、"));
  // 固定三指标：拒绝财务/其他列与 visitors/orders/revenue 口径
  const extra=Object.keys(payload.metrics).filter(k=>!(DAILY_REPORT_TRIPLE as readonly string[]).includes(k));
  if(extra.length)return fail("rejected","拒绝财务/其他列："+extra.join("、"));
  // writer 侧在途占用：不可读即先查后判
  if(host.inFlight){
    let busy:boolean;
    try{busy=await host.inFlight({store:loc.store,platform:loc.platform,businessDay:loc.businessDay});}
    catch{return fail("check-first","在途状态不可读——先查后判不写");}
    if(busy)return fail("in-flight","写入方在途占用——不写");
  }
  return insertDailyRow(host.adapter,loc,payload,
    {requiredFields:[...DAILY_REPORT_TRIPLE],tableId:host.tableId,verifyBatchId:false});
}
