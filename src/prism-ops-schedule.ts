import type { PrismUiCtx } from "./prism-ui";
import { ledgerKey } from "./prism-business-data";
import { opsStatusSyncConfigured, recordOpsStatusProjection, syncStoredOpsStatus } from "./prism-ops-status-sync";
import { teamGate } from "./prism-team";
import { consumeOpsReportStatus } from "./prism-ops-report-d02";
import type { OpsAnomalyGrid } from "./prism-ops-anomaly-grid";
import { G07_HOSTS, retryKey, summarizeG07Retries, type G07RetryTask } from "./prism-g07-collect-session";
import {
  g07RetryStorageKey,
  installG07RetrySnapshot,
  readG07RetryStore,
  loadG07RetryStoreIntoSession,
  resolveG07ExecutorHost,
  tickPersistedG07Retries,
  upsertG07RetryObservation,
  upsertG07RetryTask,
  type StorageLike,
} from "./prism-h04-phone-integration";

type OpsStatus={
  enabled:boolean;
  splitSeats?:boolean;
  summary:string;
  activeTasks?:number;
  queuedTasks?:number;
  lateDoneTasks?:number;
  timeoutTasks?:number;
  queuedWaitSeconds?:number;
  maxDispatchDelaySeconds?:number;
  expiredTasks?:number;
  parkedTasks?:number;
  parkedBlocking?:string[];
  takeovers?:{storeId:string;platform?:string;capability:string;loginGroup?:string;executor:string;generation:number;status:string;submissionUnknown?:boolean;inFlightTask?:string;updatedAtMs?:number}[];
  eveningReport?:{generatedAt:number;revisedAt:number;revisions:number;missingStores:number;text:string;businessDay?:string;collectedAt?:string;tradeDay?:string;sourceVersion?:string};
  historicalRows?:string[];
  submittedKeys?:string[];
  actualParallelism?:number;
  coverage?:string;
  coverageRisk?:string[];
  anomalyGrid?:OpsAnomalyGrid;
};

export type OpsRoute={storeId:string;brand:string;entity:string;platform:string;sharedLogin:string|null};
export type RouteCoverageAudit={
  expected:number;
  present:number;
  missing:string[];
  unexpected:string[];
  sourceKind:"current-ten"|"legacy-nine"|"unknown";
  alarm:string|null;
};

// 六实体十路：S1–S4 各抖音来客+美团经营宝，S5/S6 仅抖音来客且共享登录串行。
export const TEN_ROUTES:OpsRoute[]=[
  {storeId:"S1",brand:"苏杭汇",entity:"昆山首创奥特莱斯店",platform:"抖音来客",sharedLogin:null},
  {storeId:"S1",brand:"苏杭汇",entity:"昆山首创奥特莱斯店",platform:"美团经营宝",sharedLogin:null},
  {storeId:"S2",brand:"江南公社",entity:"奥特莱斯店",platform:"抖音来客",sharedLogin:null},
  {storeId:"S2",brand:"江南公社",entity:"奥特莱斯店",platform:"美团经营宝",sharedLogin:null},
  {storeId:"S3",brand:"海屿季",entity:"昆山奥莱店",platform:"抖音来客",sharedLogin:null},
  {storeId:"S3",brand:"海屿季",entity:"昆山奥莱店",platform:"美团经营宝",sharedLogin:null},
  {storeId:"S4",brand:"芝小官",entity:"太仓华发广场店",platform:"抖音来客",sharedLogin:null},
  {storeId:"S4",brand:"芝小官",entity:"太仓华发广场店",platform:"美团经营宝",sharedLogin:null},
  {storeId:"S5",brand:"PARTYKING",entity:"工业园区星悦里",platform:"抖音来客",sharedLogin:"partyking"},
  {storeId:"S6",brand:"PARTYKING",entity:"昆山钜潮荟",platform:"抖音来客",sharedLogin:"partyking"},
];

// 旧调度来源：五品牌九路，PARTYKING 未拆成星悦里/钜潮荟。
export const LEGACY_NINE_ROUTES:[string,string][]=[
  ["苏杭汇","抖音来客"],["苏杭汇","美团经营宝"],
  ["江南公社","抖音来客"],["江南公社","美团经营宝"],
  ["海屿季","抖音来客"],["海屿季","美团经营宝"],
  ["芝小官","抖音来客"],["芝小官","美团经营宝"],
  ["PARTYKING","抖音来客"],
];

export const PRODUCTION_SCHEDULE_BUTTONS_ENABLED=false;

const STORE_ALIASES:Record<string,string>={
  S1:"S1",苏杭汇:"S1",昆山首创奥特莱斯店:"S1",
  S2:"S2",江南公社:"S2",奥特莱斯店:"S2",
  S3:"S3",海屿季:"S3",昆山奥莱店:"S3",
  S4:"S4",芝小官:"S4",太仓华发广场店:"S4",
  S5:"S5",PARTYKING星悦里:"S5",工业园区星悦里:"S5",
  S6:"S6",PARTYKING钜潮荟:"S6",昆山钜潮荟:"S6",
};

export function tenRouteInventoryOk(){
  const entities=new Set(TEN_ROUTES.map(route=>route.entity));
  const s5=TEN_ROUTES.find(route=>route.storeId==="S5");
  const s6=TEN_ROUTES.find(route=>route.storeId==="S6");
  return TEN_ROUTES.length===10
    && entities.size===6
    && !!s5 && !!s6
    && s5.sharedLogin==="partyking"
    && s6.sharedLogin==="partyking"
    && s5.platform==="抖音来客"
    && s6.platform==="抖音来客"
    && !TEN_ROUTES.some(route=>route.brand==="PARTYKING"&&route.platform==="美团经营宝");
}

export function s5s6MustSerialize(){
  const s5=TEN_ROUTES.find(route=>route.storeId==="S5");
  const s6=TEN_ROUTES.find(route=>route.storeId==="S6");
  return !!s5 && !!s6 && s5.sharedLogin==="partyking" && s6.sharedLogin==="partyking";
}

export function canonicalRouteKey(store:string,platform:string){
  const storeId=STORE_ALIASES[store];
  if(!storeId)return null;
  return TEN_ROUTES.some(route=>route.storeId===storeId&&route.platform===platform)?`${storeId}|${platform}`:null;
}

export function classifyScheduleSource(source:string):RouteCoverageAudit["sourceKind"]{
  const text=source.trim();
  if(!text)return "unknown";
  if(["ops-ten-route","ops_schedule","advisorRoutes","prism-ops-schedule"].includes(text))return "current-ten";
  const lower=text.toLowerCase();
  if(["legacy-nine","expectedChannels","advisor-schedule","prism-advisor-schedule","五店九路","九渠道"].includes(text)
    || lower.includes("advisor-schedule")
    || lower.includes("expectedchannels")
    || text.includes("五店九路")
    || text.includes("九渠道")
    || text.includes("PARTYKING合并"))return "legacy-nine";
  return "unknown";
}

export function auditTenRouteCoverage(observed:[string,string][],source:string):RouteCoverageAudit{
  const expectedKeys=TEN_ROUTES.map(route=>`${route.storeId}|${route.platform}`);
  const presentKeys=new Set<string>();
  const unexpected:string[]=[];
  let sawLegacyMerged=false;
  for(const [store,platform] of observed){
    if(store==="PARTYKING"){
      sawLegacyMerged=true;
      unexpected.push(`${store}|${platform}`);
      continue;
    }
    const key=canonicalRouteKey(store,platform);
    if(key)presentKeys.add(key);
    else unexpected.push(`${store}|${platform}`);
  }
  const missing=expectedKeys.filter(key=>!presentKeys.has(key));
  const sourceKind=classifyScheduleSource(source);
  const present=presentKeys.size;
  const reasons:string[]=[];
  if(!tenRouteInventoryOk()||!s5s6MustSerialize())reasons.push("现行清单不是六实体十路或 S5/S6 未串行");
  if(sourceKind==="legacy-nine"||sawLegacyMerged)reasons.push("旧调度来源仍按五店九路/PARTYKING 合并口径，不得替代现行十路");
  if(present===9&&missing.length===1)reasons.push(`十路漏一：缺 ${missing.join("、")}`);
  else if(missing.length)reasons.push(`十路缺项：${missing.join("、")}`);
  if(unexpected.length)reasons.push(`非现行十路：${unexpected.join("、")}`);
  return {
    expected:10,
    present,
    missing,
    unexpected,
    sourceKind,
    alarm:reasons.length?`十路清单报警：${reasons.join("；")}`:null,
  };
}

export function observedRoutesFromStatus(status:{coverage?:string;coverageRisk?:string[];takeovers?:{storeId:string;platform?:string}[]}):[string,string][]{
  const missingStores=new Set<string>();
  const coverage=status.coverage??"";
  const missed=coverage.match(/未回：([^；]*)/);
  if(missed?.[1]&&missed[1]!=="无"){
    for(const token of missed[1].split("、")){
      const storeId=STORE_ALIASES[token.trim()]??token.trim();
      if(storeId)missingStores.add(storeId);
    }
  }
  for(const store of status.coverageRisk??[]){
    missingStores.add(STORE_ALIASES[store]??store);
  }
  const observed=TEN_ROUTES
    .filter(route=>!missingStores.has(route.storeId))
    .map(route=>[route.storeId,route.platform] as [string,string]);
  const partial=coverage.match(/渠道缺项：([^；]*)/);
  if(partial?.[1]){
    for(const item of partial[1].split("、")){
      const storeId=(STORE_ALIASES[item.trim().slice(0,2)]??item.trim().slice(0,2));
      const idx=observed.findIndex(row=>row[0]===storeId);
      if(idx>=0)observed.splice(idx,1);
    }
  }
  if(!coverage && !(status.coverageRisk??[]).length){
    const fromTakeover=(status.takeovers??[])
      .filter(row=>row.platform)
      .map(row=>[row.storeId,row.platform!] as [string,string]);
    if(fromTakeover.length)return fromTakeover;
  }
  return observed;
}

export function scheduleSourceFromStatus(status:{coverage?:string;summary?:string}){
  const text=`${status.summary??""} ${status.coverage??""}`;
  if(/九渠道|五店九路|PARTYKING合并|expectedChannels|advisor-schedule/.test(text))return "legacy-nine";
  return "ops-ten-route";
}

export function productionScheduleButtonsEnabled(){
  return PRODUCTION_SCHEDULE_BUTTONS_ENABLED;
}

// G07 缺连接补采的持久宿主：台账在 localStorage 按 nextDueAt 持久化，
// 页面加载/导入之外的到期执行由本宿主驱动——离开页面仍运行（应用级单例），
// 重启后首个绑定即按持久 nextDueAt 补偿；tick 内部自带去重与 30 分钟门控。
const G07_RETRY_HOST_MS=60_000;
let g07RetryHostTimer:number|null=null;
let g07RetryHostCtx:PrismUiCtx|null=null;
let g07RetryHostTickInFlight=false;

// 重观测接缝：到期补采前宿主通过本接缝取回设备的**连接事实**。
// 观察者只回报可实证的事实（connected/locked/displayOn），授权与任务有效性
// 一律继承台账前次授权观测——接缝永远不得伪造授权证明。
// 返回 null 或抛错表示观测不可用，tick 将经新鲜度门明示阻塞。
export type G07RetryObservationFacts={connected:boolean;locked?:boolean|null;displayOn?:boolean|null;userReclaimed?:boolean};
export type G07RetryHostObserver=(task:G07RetryTask)=>Promise<G07RetryObservationFacts|null>;
let g07RetryHostObserver:G07RetryHostObserver|null=null;

// 执行器接缝（G07-R2 评审修复）：规划器给出的 run/run_retry 必须由真实执行器
// 消费一次——只写台账不执行是评审复现的第二层缺陷。执行结果必须验回执：
// 仅 {ok:true} 形状计成功并持久化 executedAt 证据；失败或畸形回执显式终结
// terminalOutcome=failed，不冒充运行、不无限重试。生产执行器经既有 mirror
// 通道启动官方黑屏投映；测试注入假执行器，不得实控设备。
export type G07RetryExecutionReceipt={ok:boolean;detail?:string};
export type G07RetryHostExecutor=(task:G07RetryTask)=>Promise<G07RetryExecutionReceipt>;
let g07RetryHostExecutor:G07RetryHostExecutor|null=null;

// 在飞消费登记（P0）：执行器 await 期间键在册——重叠 tick 的 verify_running
// 不得二次进入执行器；进程重启后登记归零，验核路径按持久态恢复。
const g07RetryConsumptionInFlight=new Set<string>();

async function consumeG07RetryDispatches(storage:StorageLike,storeKey:string,result:{receipts?:{key:string;action:string}[];skipped?:boolean}){
  if(result.skipped||!Array.isArray(result.receipts))return;
  const dispatches=result.receipts.filter(row=>row.action==="run"||row.action==="run_retry"||row.action==="verify_running");
  if(!dispatches.length)return;
  if(!g07RetryHostExecutor)return;
  for(const receipt of dispatches){
    const loaded=readG07RetryStore(storage,storeKey);
    if(loaded.status!=="accepted")return;
    const task=loaded.tasks.find(row=>retryKey(row)===receipt.key);
    // 仅消费本轮新领取/新验核的派发；已终结/被另一执行端领取的任务绝不重复执行。
    // executedAt 持久证据在册即已确认执行——任何路径不得重复调用执行器（P0）。
    if(!task||task.status!=="running"||task.executedAt)continue;
    if(g07RetryConsumptionInFlight.has(receipt.key))continue;
    // 人工收回优先（P0）：消费前同步重核——收回证据在册则放弃消费，
    // 状态交由下一轮 tick 的规划器撤销，绝不逆向执行。
    const obsNow=loaded.observations?.[receipt.key];
    if(obsNow?.userReclaimed)continue;
    let outcome:G07RetryExecutionReceipt|null=null;
    let errorDetail:string|null=null;
    g07RetryConsumptionInFlight.add(receipt.key);
    try{
      outcome=await g07RetryHostExecutor(task);
    }catch(error){
      errorDetail=error instanceof Error?error.message:String(error);
    }finally{
      g07RetryConsumptionInFlight.delete(receipt.key);
    }
    const at=Date.now();
    if(outcome&&typeof outcome==="object"&&outcome.ok===true){
      upsertG07RetryTask(storage,storeKey,{...task,executedAt:at,executionNote:outcome.detail??"执行器已确认启动"},at);
    }else{
      const detail=errorDetail
        ?`执行器调用失败：${errorDetail}`
        :"执行回执无法验证（非 {ok:true} 形状），按失败处理不冒充成功";
      // 失败恢复：显式终结，不留在假 running、不无限重试——仅补这一次已消耗，
      // 失败事实并入报告交由人工处置。
      upsertG07RetryTask(storage,storeKey,{...task,status:"completed",terminalOutcome:"failed",executionNote:detail},at);
    }
  }
}

async function tickG07RetryHost(){
  const ctx=g07RetryHostCtx;
  if(!ctx)return;
  try{
    const state=ctx.getState();
    if(!state)return;
    if(teamGate(state).teamMode||!teamGate(state).canAdmin)return;
    const storage=typeof localStorage==="undefined"?null:localStorage;
    if(!storage)return;
    const key=ledgerKey(state);
    const storeKey=g07RetryStorageKey(key);
    const executorId=resolveG07ExecutorHost(state);
    const now=Date.now();
    // 重观测纪律：仅 084 控制端、仅已到期等待任务、每任务每轮一次；
    // Lenovo 只看永不探测，未到期不提前探测。
    if(executorId===G07_HOSTS.controller&&g07RetryHostObserver){
      const loaded=readG07RetryStore(storage,storeKey);
      if(loaded.status==="accepted"){
        for(const task of loaded.tasks){
          // 重观测对象：到期等待任务 + 未知执行态（running 无 executedAt，P0 重启先核）
          const dueWaiting=task.status==="waiting_retry"&&!!task.nextDueAt&&now>=task.nextDueAt;
          const unverifiedRunning=task.status==="running"&&!task.executedAt;
          if(!dueWaiting&&!unverifiedRunning)continue;
          const taskKey=retryKey(task);
          const previous=loaded.observations[taskKey];
          if(!previous)continue;
          try{
            const facts=await g07RetryHostObserver(task);
            if(facts&&typeof facts.connected==="boolean"){
              upsertG07RetryObservation(storage,storeKey,taskKey,{
                now,
                connected:facts.connected,
                locked:facts.locked??null,
                displayOn:facts.displayOn??null,
                authorized:previous.authorized,
                taskValid:previous.taskValid,
                executorId:previous.executorId,
                // 收回证据双通道：实时观测上报或前次证据继承——一旦收回保持终态（P0）
                ...(facts.userReclaimed===true||previous.userReclaimed===true?{userReclaimed:true}:{}),
              },now);
            }
          }catch{
            // 观测通道失败：不写任何证据，新鲜度门将在 tick 内明示阻塞
          }
        }
      }
    }
    const result=tickPersistedG07Retries(storage,storeKey,executorId,now);
    // 执行器消费（G07-R2）：仅 084 控制端、仅本轮新领取的派发、每派发一次。
    // 先由规划器原子落 running 再执行——崩溃宁可滞留可见的 running，
    // 绝不颠倒顺序造成重启后重复执行（at-most-once，重启去重由领取态保证）。
    if(executorId===G07_HOSTS.controller&&g07RetryHostExecutor&&result&&!result.skipped){
      await consumeG07RetryDispatches(storage,storeKey,result);
    }
    return result;
  }catch{
    // host 不得因单轮异常崩溃应用；持久台账未损，下一轮继续
    return undefined;
  }
}

function tickG07RetryHostGuarded(){
  if(g07RetryHostTickInFlight)return undefined;
  g07RetryHostTickInFlight=true;
  return tickG07RetryHost().finally(()=>{ g07RetryHostTickInFlight=false; });
}

export function startG07RetryHost(ctx:PrismUiCtx,opts?:{observe?:G07RetryHostObserver;execute?:G07RetryHostExecutor}){
  g07RetryHostCtx=ctx;
  if(opts?.observe)g07RetryHostObserver=opts.observe;
  if(opts?.execute)g07RetryHostExecutor=opts.execute;
  if(g07RetryHostTimer!==null)return;
  if(typeof window==="undefined"||typeof window.setInterval!=="function")return;
  g07RetryHostTimer=window.setInterval(tickG07RetryHostGuarded,G07_RETRY_HOST_MS);
}

// 生产观察者（G07-R2 升级）：scan 实证连接在场后，经既有 g07-observe 只读深观测
// 取回真实锁屏/物理屏幕证据——生产 scan 只给 locked:null，把未知锁态当可派发
// 是评审复现的缺陷根因。scan 失败=观测不可用（返回 null）；设备缺席=诚实的不连接；
// 仅 ready 计为可采集连接；g07-observe 失败时保留 scan 已实证的连接事实、
// 锁屏/屏幕保持显式未知——由规划器的未知门禁明示阻塞，绝不冒充。
export function createG07RetryDeviceObserver(invoke:<T>(cmd:string,args?:Record<string,unknown>)=>Promise<T>):G07RetryHostObserver{
  return async(task)=>{
    let status:{phones?:{id:string;state:string}[]}|null=null;
    try{
      status=await invoke<{phones?:{id:string;state:string}[]}>("prism_devices",{action:"scan"});
    }catch{
      return null;
    }
    const phones=Array.isArray(status?.phones)?status!.phones!:[];
    const phone=phones.find(row=>row.id===task.deviceId);
    if(!phone)return {connected:false,locked:null,displayOn:null};
    if(phone.state!=="ready")return {connected:false,locked:null,displayOn:null};
    let deep:{phoneObservation?:{connected?:boolean;locked?:boolean|null;displayOn?:boolean|null}}|null=null;
    try{
      deep=await invoke<{phoneObservation?:{connected?:boolean;locked?:boolean|null;displayOn?:boolean|null}}>("prism_devices",{action:"g07-observe",id:task.deviceId});
    }catch{
      // 深观测失败：scan 已实证连接，锁屏/屏幕保持未知，由门禁明示阻塞
      return {connected:true,locked:null,displayOn:null};
    }
    const obs=deep?.phoneObservation;
    if(!obs)return {connected:true,locked:null,displayOn:null};
    return {
      connected:typeof obs.connected==="boolean"?obs.connected:true,
      locked:typeof obs.locked==="boolean"?obs.locked:null,
      displayOn:typeof obs.displayOn==="boolean"?obs.displayOn:null,
    };
  };
}

// 生产执行器：经既有 mirror 通道启动官方黑屏采集投映（05 持有语义）。
// 验回执：后端启动后已回读物理面板灭、未确认即自行撤画面——但本层仍核验
// 响应必须携带投映运行证据，空泛成功或缺证据一律按失败回报，不冒充。
export function createG07RetryDeviceExecutor(invoke:<T>(cmd:string,args?:Record<string,unknown>)=>Promise<T>):G07RetryHostExecutor{
  return async(task)=>{
    let status:{notice?:string;g07Projection?:{controlRunning?:boolean;running?:boolean}}|null=null;
    try{
      status=await invoke<{notice?:string;g07Projection?:{controlRunning?:boolean;running?:boolean}}>("prism_devices",{action:"mirror",id:task.deviceId,holder:"05"});
    }catch(error){
      return {ok:false,detail:`执行器拒绝或调用失败：${error instanceof Error?error.message:String(error)}`};
    }
    const projection=status?.g07Projection;
    if(!projection||projection.controlRunning!==true){
      return {ok:false,detail:"执行回执缺少本任务投映运行证据，按失败处理不冒充成功"};
    }
    return {ok:true,detail:status?.notice??"投映已启动并经后端回读面板灭"};
  };
}

export function bindOpsSchedule(ctx:PrismUiCtx) {
  const node=document.querySelector<HTMLElement>("[data-ops-schedule]");
  const state=ctx.getState();
  if (!node || !state || teamGate(state).teamMode || !teamGate(state).canAdmin) return;
  const key=ledgerKey(state);
  node.className="biz-daily";
  node.innerHTML='<span role="status">核对 02 六店巡检…</span><button type="button" class="pr-btn ghost" disabled>查看巡检状态</button><small>仅固定模板只读任务。每 10 分钟排队六店检查；当前云端串行时显式显示等待，不把已发送当已实收。21:30 评价只拟稿。生产启用按钮本阶段保持关闭。</small><small data-g07-retry></small><details class="pr-g07-retry"><summary>G07 手机缺连接补采台账</summary><p>只纳入 prism-h04-phone-retry-ledger-v1。仅缺连接补一次；Lenovo 只看，未知主机不执行。</p><textarea data-g07-ledger rows="4" maxlength="30000" placeholder="粘贴获准调度系统生成的补采任务与观测 JSON"></textarea><button type="button" class="pr-btn ghost" data-g07-import>校验并纳入补采台账</button><small data-g07-import-status></small></details>';
  const g07Retry=node.querySelector<HTMLElement>("[data-g07-retry]");
  const retryKey=g07RetryStorageKey(key);
  const executorId=resolveG07ExecutorHost(state);
  const storage=typeof localStorage==="undefined"?null:localStorage;
  // P0 单一领取消费路径：面板不再裸 tick——凡 tick 必走宿主同一消费管线
  // （重观测→tick→执行器消费一次）。面板只做触发与只读回显，杜绝先领取
  // running 却无消费、任务假死的竞态（评审复现缺陷）。
  const renderG07Retry=()=>{
    if(!storage)return;
    loadG07RetryStoreIntoSession(storage,retryKey);
    const executorNote=executorId==="unknown"?"；本机执行身份未知，只显示不执行":executorId==="Lenovo"?"；Lenovo 只看，不执行补采":"";
    if(g07Retry)g07Retry.textContent=summarizeG07Retries()+executorNote;
  };
  const refreshG07Retry=()=>{
    if(!storage){
      if(g07Retry)g07Retry.textContent="G07 补采台账不可用：本机存储不可读";
      return null;
    }
    const pending=tickG07RetryHostGuarded();
    renderG07Retry();
    if(pending&&typeof pending.then==="function"){
      return pending.then((result)=>{
        // 会话缓存已被宿主 tick 更新——重新回显最新持久态
        loadG07RetryStoreIntoSession(storage,retryKey);
        renderG07Retry();
        return result;
      });
    }
    return null;
  };
  startG07RetryHost(ctx);
  refreshG07Retry();
  const importButton=node.querySelector<HTMLButtonElement>("[data-g07-import]");
  const importStatus=node.querySelector<HTMLElement>("[data-g07-import-status]");
  if(importButton)importButton.onclick=()=>{
    if(!storage){
      if(importStatus)importStatus.textContent="本机存储不可读，未纳入。";
      return;
    }
    const input=node.querySelector<HTMLTextAreaElement>("[data-g07-ledger]");
    const rawText=input?.value.trim()??"";
    if(!rawText){
      if(importStatus)importStatus.textContent="请粘贴获准补采台账 JSON。";
      return;
    }
    try{
      const installed=installG07RetrySnapshot(storage,retryKey,JSON.parse(rawText),Date.now());
      if(installed.status==="rejected")throw Error(installed.reason);
      if(importStatus)importStatus.textContent=`已纳入 ${installed.tasks.length} 项补采任务；正按宿主单一路径核验…`;
      Promise.resolve(refreshG07Retry()).then((ticked)=>{
        const actions=(ticked?.receipts??[]).map(row=>`${row.action}${row.nextDueAt?`@${row.nextDueAt}`:""}`).join("、")||"无到期动作";
        if(importStatus)importStatus.textContent=`已纳入 ${installed.tasks.length} 项补采任务；本轮 ${actions}`;
      });
    }catch(error){
      if(importStatus)importStatus.textContent=`补采台账拒绝：${error instanceof Error?error.message:String(error)}`;
    }
  };
  const button=node.querySelector("button")!;
  const split=document.createElement("button");
  split.type="button";
  split.className="pr-btn ghost";
  split.textContent="启用分店巡检 · 10分钟";
  split.hidden=true;
  split.disabled=true;
  split.title="02 苏杭汇与 PARTYKING 两店 · 07 江南公社 · 08 海屿季 · 09 芝小官，仅使用各自已登录的环境";
  node.appendChild(split);
  const hint=node.querySelector("span")!;
  const panel:HTMLElement=node;
  const current=()=>{
    const s=ctx.getState();
    return s && node.isConnected && ledgerKey(s)===key && teamGate(s).canAdmin && !teamGate(s).teamMode;
  };
  const lockProductionButtons=()=>{
    split.disabled=true;
    split.onclick=null;
    if(!productionScheduleButtonsEnabled()){
      button.disabled=true;
    }
  };
  async function change(action:"status"|"enable_split"|"enable"|"disable"){
    if(!current())return;
    if(action!=="status" && !productionScheduleButtonsEnabled()){
      hint.textContent="生产巡检按钮保持关闭，本阶段只核状态与十路清单。";
      lockProductionButtons();
      return;
    }
    button.disabled=true; split.disabled=true;
    try{
      const r=await ctx.invoke<OpsStatus>("prism_ops_report",{action});
      if(!current())return;
      const live=ctx.getState();
      if(!live)return;
      if(action==="status"){
        try{
          recordOpsStatusProjection(live,r.takeovers??[]);
          if(opsStatusSyncConfigured(live))void syncStoredOpsStatus(ctx,live,true);
        }catch(error){
          ctx.notice(error instanceof Error?error.message:typeof error==="string"?error:"采集状态本机记录未更新");
        }
      }
      const consumed=consumeOpsReportStatus(r);
      const clockText=consumed.clocks?`业务日 ${consumed.clocks.businessDay} · 采集 ${consumed.clocks.collectedAt} · 交易日 ${consumed.clocks.tradeDay} · 来源 ${consumed.clocks.sourceVersion}`:"";
      const histText=consumed.historical.map(item=>item.action==="ready"?"历史样本可回传":item.action==="skip_duplicate"?"已交不重复回传":item.action==="hold"?"缺报不填零":"历史样本拒收").join(" · ");
      const counts=[
        typeof r.activeTasks==="number"?`在途 ${r.activeTasks}`:"",
        typeof r.queuedTasks==="number"?`排队 ${r.queuedTasks}`:"",
        typeof r.lateDoneTasks==="number"&&r.lateDoneTasks?`迟到修订 ${r.lateDoneTasks}`:"",
        typeof r.timeoutTasks==="number"&&r.timeoutTasks?`超时 ${r.timeoutTasks}`:"",
        typeof r.queuedWaitSeconds==="number"&&r.queuedWaitSeconds>=30?`当前排队最久 ${r.queuedWaitSeconds} 秒`:"",
        typeof r.maxDispatchDelaySeconds==="number"&&r.maxDispatchDelaySeconds>=30?`近24小时派发最大延误 ${r.maxDispatchDelaySeconds} 秒`:"",
        typeof r.expiredTasks==="number"&&r.expiredTasks?`过期缺口 ${r.expiredTasks}`:"",
        typeof r.parkedTasks==="number"&&r.parkedTasks?`审批挂起 ${r.parkedTasks}（不代批）`:"",
        r.eveningReport?`晚报已按时生成${r.eveningReport.revisions?`·迟到修订 ${r.eveningReport.revisions} 次`:""}${r.eveningReport.missingStores?`·${r.eveningReport.missingStores} 店缺项`:""}`:"",
      ].filter(Boolean).join(" · ");
      const risk=r.coverageRisk?.length?`两轮覆盖风险 ${r.coverageRisk.join("、")}`:"";
      const parked=r.parkedBlocking?.length?r.parkedBlocking.join("；"):"";
      const standby=(r.takeovers??[]).filter(t=>t.executor!=="02"||t.status!=="active"||t.submissionUnknown);
      const takeover=standby.length?`接管状态 ${standby.map(t=>`${t.storeId}/${t.platform??""}/${t.capability}:${t.executor=== "02"?"主端":"备用"}·代${t.generation}·${t.status}${t.submissionUnknown?"·提交未知":""}`).join("；")}`:"";
      const gridSummary=r.anomalyGrid?.summary;
      const grid=gridSummary?`${gridSummary.cells}格异常记录：开播 ${gridSummary.liveAnomalies} · 投放 ${gridSummary.adsAnomalies} · 评价 ${gridSummary.reviewAnomalies} · 未决 ${gridSummary.unresolved} · 缺口 ${gridSummary.gaps} · 未录 ${gridSummary.missing}`:"";
      const inventory=tenRouteInventoryOk()&&s5s6MustSerialize()?"六实体十路，S5/S6 串行":"十路清单异常";
      const audit=auditTenRouteCoverage(observedRoutesFromStatus(r),scheduleSourceFromStatus(r));
      const roster=`十路 ${audit.present}/${audit.expected}`;
      split.hidden=!!r.enabled || !!r.splitSeats;
      hint.textContent=[r.splitSeats?split.title:"",r.summary,counts,clockText,histText,r.coverage,risk,parked,takeover,grid,inventory,roster,audit.alarm??""].filter(Boolean).join(" ｜ ");
      let detail=panel.querySelector<HTMLDetailsElement>("details");
      if(r.eveningReport?.text){
        if(!detail){
          detail=document.createElement("details");
          const summary=document.createElement("summary");
          summary.textContent="本地按时晚报原文（迟到只修订）";
          detail.appendChild(summary);
          const pre=document.createElement("pre");
          detail.appendChild(pre);
          panel.appendChild(detail);
        }
        detail.querySelector("pre")!.textContent=r.eveningReport.text;
      }else detail?.remove();
      button.textContent=r.splitSeats?(r.enabled?"关闭分店巡检":"恢复分店巡检"):r.enabled?"关闭 02 六店巡检":"启用 02 六店巡检 · 10分钟";
      button.onclick=()=>void change(r.enabled?"disable":"enable");
      button.title="生产巡检按钮本阶段保持关闭";
    }catch(error){
      if(!current())return;
      hint.textContent=typeof error==="string"?error:"未能核对 02 六店巡检状态；不会补发或臆测实收。";
      button.textContent="重新检查";
      button.onclick=()=>void change("status");
    }finally{
      split.disabled=true;
      split.onclick=null;
      if(button.textContent==="重新检查")button.disabled=false;
      else lockProductionButtons();
    }
  }
  void change("status");
}
