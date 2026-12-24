import { advisorHistory } from "./prism-business-advisor-history";
import { advisorCloudBrands, advisorCloudRouteRows, advisorCloudStateCounts, cloudDatetimeLocal, cloudEnvironmentsFromForm, compareCloudPolicyMirror } from "./prism-cloud-routes";
import { describePeople } from "./prism-business-advisor";
import { demandText, draftFromTopic, intentEvidence, intentInputs, topicForm } from "./prism-business-topic";
import { historyPanel } from "./prism-business-history";
import { assertTopicReviewClose, assertTopicPlanMatch } from "./prism-business-topic";
import { coverageHistory, coverageText, merchantPlatforms } from "./prism-business-coverage";
import { coveragePanel, recordsPanel, allowedKinds } from "./prism-business-panels";
import { bindVerifiedMoney, moneyDelta, parseLiveAdsMoney, type DiagMoney } from "./prism-live-ads-diagnosis";
import { operationsVisualModel, renderOperationsVisual, visualCollectionNote } from "./prism-business-visual";
import { M3_DEFAULT_STATE, m3BusinessShell, type M3Branch, type M3Column, type M3ShellState, type M3Space } from "./prism-m3-business-shell";
import { m3CloudFactInScope, m3CloudPanel, m3CloudPlatformHit, m3RenderColumnWithCloud, m3DigestContent, m3EvidencePop, m3FindTargets, m3PlatformPanel, m3RenderColumn, m3WriteoffDetail, m3PlatformOptions } from "./prism-m3-business-columns";
import { cloudHostState, invalidateCloudHost, refreshCloudProjection } from "./prism-cloud-host";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { businessActionRoster } from "./prism-business-roster";
import { mergeVerifiedPeople } from "./prism-cloud-ingest";
import { businessFormalLiveStatus, receiveBusinessFormalBatch, renderBusinessFormalStatus, renderFormalIntakeHistory } from "./prism-business-formal";
import { parseRecords, recordDelta, type OpsRecord } from "./prism-business-records";
import { analyzeSocial, parseSocial, socialDelta, socialHeader, enrichedSocialHeader, type Social } from "./prism-business-social";
import { applyWorkCommentPreview, collectXiaojingLedgers, commentAsset, keywordIntent, linkXiaojingTask, parseWorkComments, readWorkComments, readbackXiaojingAttachment, renderWorkOpsPanel, workCommentDelta, workCommentPreviewCount, type WorkCommentPreview, type XiaojingTask } from "./prism-c24-g03-ops";
import { renderMobileCompetitorPanel } from "./prism-competitor-panel";
import {
  admitCompetitorSamples,
  competitorTopicHandoff,
  parseCompetitorBundle,
  reviewCompetitorSamples,
  type CompetitorImport,
} from "./prism-mobile-competitor";
import { FORMAL_BATCH_REQUEST, FORMAL_BATCH_REPLY, extraStores, existingOperations, formalBatchRequestTarget, formalIntakeStatusLine, operationStatus, type FeedCache, manualSource, parseDailyReceipt, stores, storeOnly, syncOperations, syncDailyReceipts } from "./prism-business-feed";

import type { ManagerSnapshot } from "./types";
import type { PrismUiCtx } from "./prism-ui";
import { teamGate, prismEsc as esc } from "./prism-team";
import { managedOrder, statusName } from "./prism-plan";
import { shelf, workingView } from "./prism-portfolio";
import { businessView, safeExcerpt } from "./prism-memory";
import { parseRankSamples, rankDelta, type RankSample } from "./prism-business-history";
import {
  businessDay, channelKey, header, isSensitive, label, latest, ledgerKey, metricKey, newMetrics, observation,
  parseMetrics, previousDay, rate, readLedger, registerReceipt, sameChannel, saveLedger, setFormalBatchListener,
  type Campaign, type Ledger, type Metric, type Channel, type Asset,
} from "./prism-business-data";

const backupWarning="本机保存成功，副本未更新，请在连接中心核对";
let backupPending=false;
let feedStatus="";
let feedCache:FeedCache={};
const scopeName=(m:Metric)=>storeOnly(m)?"门店合计":"#"+m.post;
function visualWindowArgs(scope:{window?:string;from?:string;to?:string}){
  const mode=scope.window||"7";
  if(mode!=="custom"){
    const days=Number(mode);
    return {days:[1,7,30].includes(days)?days:7,endDay:""};
  }
  const from=scope.from||"",to=scope.to||"";
  if(!/^20\d\d-\d\d-\d\d$/.test(from)||!/^20\d\d-\d\d-\d\d$/.test(to))throw Error("请选择自定义开始和结束日期");
  if(from>to)throw Error("结束日不能早于开始日");
  const maxEnd=previousDay(businessDay(Date.now()));
  if(to>maxEnd)throw Error("结束日不能晚于最近完整业务日");
  const days=Math.floor((Date.parse(to)-Date.parse(from))/86400000)+1;
  if(days<1||days>90)throw Error("自定义区间限 1 至 90 个业务日");
  return {days,endDay:to};
}
function dailyPanel(s:ManagerSnapshot,d:Ledger) {
  if (!teamGate(s).canAdmin) return "";
  const status=operationStatus(s);
  const {gap}=status;
  const {people,priorPeople}=mergeVerifiedPeople(status.people??[],status.priorPeople??[],d.cloudVerified??[],d.cloudEnvironments??[]);
  const days=advisorHistory(people);
  const today=people.filter(r=>r.day>days[0].day);
  const previous=people.filter(r=>r.day<days[6].day);
  const feedback=[status.reason,status.advisorFrozen,status.advisorWarning||(people.length?"本机已留存 "+people.length+" 条":"暂未收到人数数据"),
    status.advisorPending?"等待人数回传 "+status.advisorPending+" 份":"",
    status.advisorRejected?"人数回执格式或同次数据冲突 "+status.advisorRejected+" 份":"",status.advisorEmpty].filter(Boolean).join(" · ");
  const cloudRows=advisorCloudRouteRows(d.cloudEnvironments??[]);
  const cloudFrozen=cloudRows.filter(r=>r.decision.status==="identity_conflict").length;
  const cloudConflict=cloudRows.filter(r=>r.kind==="duplicate-env").length;
  const cloudCounts=advisorCloudStateCounts(cloudRows);
  const cloudFields=advisorCloudBrands.map((store,i)=>{
    const env=(d.cloudEnvironments??[]).find(item=>item.brand===store);
    const input=(name:string,title:string,value:string,maxlength:number,type="text")=>
      `<label>${title}<input type="${type}"${type==="datetime-local"?' step="1"':""} name="${name}${i}" value="${esc(value)}" maxlength="${maxlength}" autocomplete="off"></label>`;
    return `<fieldset class="cloud-env"><legend>${esc(store)}</legend>
      <input type="hidden" name="brand${i}" value="${esc(store)}">
      ${input("alias","环境代号",env?.alias??"",64)}
      ${input("persistent","持久标识",env?.persistentId??"",128)}
      ${input("merchant","当前商户",env?.currentMerchant??"",120)}
      ${input("account","账号代号",env?.accountAlias??"",80)}
      ${input("verified","核验时间",env?.verifiedAt?cloudDatetimeLocal(env.verifiedAt):"",32,"datetime-local")}
      <label>抖音来客<select name="douyin${i}"><option value="">未填写</option>${[["unknown","未核验"],["authenticated","已登录并核对"],["logged_out","需重新登录"],["scan_required","官方页证实需扫码"],["permission_denied","协议/报表权限未开"]].map(([k,v])=>`<option value="${k}" ${env?.platformStates?.["抖音来客"]===k?"selected":""}>${v}</option>`).join("")}</select></label>
      ${store.startsWith("PARTYKING")?"":`<label>美团经营宝<select name="meituan${i}"><option value="">未填写</option>${[["unknown","未核验"],["authenticated","已登录并核对"],["logged_out","需重新登录"],["scan_required","官方页证实需扫码"],["permission_denied","协议/报表权限未开"]].map(([k,v])=>`<option value="${k}" ${env?.platformStates?.["美团经营宝"]===k?"selected":""}>${v}</option>`).join("")}</select></label>`}
    </fieldset>`;
  }).join("");
  const cloudPanel=`<details><summary>02 云电脑环境绑定 · 冻结 ${cloudFrozen}${cloudCounts.historyIncident?`（含历史错店待核 ${cloudCounts.historyIncident}）`:""} · 重复环境 ${cloudConflict} · 未登记 ${cloudCounts.unregistered}</summary>
    <p role="status"><b>身份已核 ${cloudCounts.ready}</b> · <b>需扫码 ${cloudCounts.scanRequired}</b> · <b>未登录 ${cloudCounts.loggedOut}</b> · <b>权限未开 ${cloudCounts.permission}</b> · <b>平台未核验 ${cloudCounts.platformUnverified}</b> · <b>商户未核 ${cloudCounts.merchantUnverified}</b> · <b>环境未核验 ${cloudCounts.envUnverified}</b> · <b>重复环境 ${cloudCounts.duplicateEnv}</b> · <b>真实错店 ${cloudCounts.wrongStore}</b> · <b>历史错店待核 ${cloudCounts.historyIncident}</b> · <b>未登记 ${cloudCounts.unregistered}</b></p>
    <p data-cloud-policy-status>后端清单核对中…</p>
    ${cloudRows.map(r=>`<p>${esc(r.store)} · ${esc(r.platform)} · ${r.label}<small> · ${esc(r.environmentAlias)} · ${esc(r.reason)} · 下一步：${esc(r.nextStep)}</small></p>`).join("")}
    ${teamGate(s).canAdmin?form("cloudEnvironments",cloudFields,"保存环境核验"):""}
    <small>只记录不可逆环境代号和核验结论，不保存账号、Cookie、手机号或凭据。未登记不等于已隔离；没有登记项的回执仍只按既有本地 02 旁聊入账，不宣称已云端隔离。</small></details>`;
  const rows=(day:typeof days[number])=>day.entries.map(e=>
    "<p><b>"+e.status+"</b> "+esc(e.row?describePeople(e.row)+" · "+(e.row.identity==="verified"?"环境复核 "+(e.row.environment??""):"未核身份"):e.store+" · "+e.platform)+(e.reason?" · "+e.reason:"")+"</p>").join("");
  const peoplePanel=teamGate(s).teamMode?"":`<h4>五店人数日报 · 抖音来客与美团经营参谋</h4>
    <div data-advisor-schedule></div>
    <div data-ops-schedule></div>
    <div data-identity-review></div>
    <p role="status">02 只读回传 · ${esc(feedback)}</p>
    ${cloudPanel}
    <b>${days[0].summary} · 应到 ${days[0].total} 渠道</b>
    ${rows(days[0])}
    <small>${days[0].total===10?"来客六家分店、经营宝四家，星悦里与钜潮荟单列":"历史口径为来客五个品牌、经营宝四家"}，按分钟取数，空值显示 —。人数、新增收藏和新增评价独立记录，不计入曝光次数、收藏率或次数日报覆盖。</small>
    ${today.length?"<details><summary>今日进行中</summary>"+today.map(r=>"<p>"+esc(describePeople(r))+"</p>").join("")+"</details>":""}
    <details><summary>人数近七日 · 完整 ${days.reduce((n,d)=>n+d.complete,0)} / ${days.reduce((n,d)=>n+d.total,0)} 渠道日</summary>
      ${days.slice(1).map(d=>"<details><summary>"+d.summary+"</summary>"+rows(d)+"</details>").join("")}
      ${previous.length?"<details><summary>更早的回执 · "+previous.length+" 条</summary><div class=biz-scroll>"+previous.map(r=>"<p>"+esc(describePeople(r))+"</p>").join("")+"</div></details>":""}
      ${priorPeople.length?"<details data-advisor-history><summary>历史取数版本 · "+priorPeople.length+" 条，不计入最新覆盖</summary><div class=biz-scroll></div></details>":""}
    </details><h4>五店次数日报</h4>`;
  const roster=stores.concat(d.extraStores??[]);
  const extras=(d.extraStores??[]).map((name,i)=>{
    const platforms=d.extraChannels?.find(c=>c.store===name)?.platforms;
    return select("platforms"+i,esc(name),[["","待配置"],["both","抖音来客与美团经营宝"],...merchantPlatforms.map(p=>[p,p])],
      platforms?.length===2?"both":platforms?.[0]);
  }).join("");
  const visualTheme=(typeof document!=="undefined"&&document.documentElement?.dataset.theme==="dark")?"dark":"light";
  const visualWindow=visualWindowArgs(visualScope);
  const visual=renderOperationsVisual(operationsVisualModel(d,people,Date.now(),visualCollectionNote(feedStatus),visualWindow.days,visualWindow.endDay),{
    ...visualScope,width:typeof window==="undefined"?1200:window.innerWidth,theme:visualTheme,roster:businessActionRoster(s),
  });
  const formal=businessFormalLiveStatus(s,{people});
  const formalPanel=renderBusinessFormalStatus(formal);
  return card(roster.length===5?"五店日报":"门店日报",`${gap?`<p role="status"><b>${esc(gap)}</b></p>`:""}${visual}${peoplePanel}${formalPanel}${renderFormalIntakeHistory(d)}${coveragePanel(d)}
    <p data-biz-feed-state>${esc(feedStatus)}</p>
    ${teamGate(s).teamMode?"":`<div class="biz-daily"><span role="status" data-daily-status>检查本机日报…</span>
      <button class="pr-btn ghost" type="button" data-daily-toggle disabled>定时取数</button></div>`}
    <details><summary>门店配置 · ${roster.length} / 30</summary>
    <p>保留 ${stores.map(esc).join("、")}。新增门店通过已有回执导入，不改变 01 原五店定时任务。移出清单保留历史数据。</p>
    ${form("stores",'<label class="biz-wide">新增门店清单，每行一家<textarea name="stores" rows="3" maxlength="1600">'+esc((d.extraStores??[]).join("\n"))+'</textarea></label>',"保存门店")}
    ${extras?form("channels",extras,"保存新增店应到渠道"):""}</details>
    <details><summary>历史回执与手工补录</summary>
    <p>本页复用 02 已有独立回执，打开页面不会触发采集。仅接受首行“02 运营接入 V1”、“02 经营巡检 第四版”、“02 参谋日报接入 V1”或“五店日报接入 V1”的指定话题。</p>
    ${teamGate(s).teamMode?"":form("reuse02","","预览 02 已有回执")}
    <p>个人模式下，自动接收 01 在折光独立日报旁聊完成的回执。定时取数须先在 01 独立旁聊完成第一轮，再启用。应用运行且网络可用时每日北京时间 09:30 查前一日，休眠后当日补查，提交状态不明不重发。门店合计与作品分开记录，缺项留空。补录时请仅粘贴脱敏后的数值回执。</p>
    <p>首行“02 运营回执 V1”或“五店日报回执 V1”，其余行按英文逗号分隔，依次为门店、平台、业务日期、取数时间、门店或作品、作品编号、有效曝光、收藏次数、评论次数。门店合计不填作品编号，时间采用北京时间。</p>
    ${form("daily",'<label class="biz-wide">回执正文<textarea name="daily" required rows="4" maxlength="64000" spellcheck="false"></textarea></label>',"预览补录")}
    <p>正式数据状态为只读视图：02十渠道经营日报、抖音专项核验窗口（10周、10单日不全）、飞书已回读与21:30专项评价由收件链路自动分列汇总，不需要粘贴 JSON。02 独立旁聊「02 正式批次接入 V1 / 02 正式批次 V1」回执与主线 receiveBusinessFormalBatch 程序化接收同走 business-formal-batch-v1 信封，按业务键幂等回放、演练与未授权来源排除；模拟、自检、台账、客户展示与未知来源不计实绩，演练不产生经营结果。</p>
    ${teamGate(s).teamMode?"":form("formalRequest","","发起正式批次请求")}
    <small>发起后打开 02 独立旁聊，请把下方请求文本粘贴发送；回执首行须为“02 正式批次 V1”。本页不代发消息。</small>
    <details><summary>正式批次请求文本</summary><pre class="biz-request-text">${esc(FORMAL_BATCH_REQUEST+"\n请按 business-formal-batch-v1 信封返回本批正式数据：回复首行固定“"+FORMAL_BATCH_REPLY+"”，其后仅一行 JSON，字段 schema/batchId/revision/day/source/authorized/records/missing；演练或未授权来源不要发送。")}</pre></details>
    ${teamGate(s).teamMode?"":form("formalFile",'<label class="biz-wide">正式批次文件（主线导出的脱敏 JSON 文件，非粘贴）<input type="file" name="formalFile" accept=".json,application/json" required></label><small>接收后按日/店/渠道/凭据核验分列，旧业务日不冒充今日。</small>',"接收正式批次")}
    </details>`);
}

const channelName=(m:Channel)=>[m.store,m.platform,m.alias].join(" · ");
const time=(ms:number)=>ms?new Date(ms).toLocaleString("zh-CN",{hour12:false}):"待排期";
const field=(name:string,title:string,type="text",required=true,value="")=>
  `<label>${title}<input type="${type}" name="${name}" value="${esc(value)}" maxlength="80" ${required?"required":""}></label>`;
const channelFields=field("store","门店全名")+field("platform","平台")+field("alias","账号别名");
const select=(name:string,title:string,items:string[][],value="",required=false)=>
  `<label>${title}<select name="${name}" ${required?"required":""}>${items.map(([k,v])=>`<option value="${esc(k)}" ${value===k?"selected":""}>${esc(v)}</option>`).join("")}</select></label>`;
const submit=(title:string)=>`<button type="submit" class="pr-btn ghost">${title}</button>`;
const form=(name:string,body:string,action:string)=>`<form data-biz-form="${esc(name)}" autocomplete="off">${body}${submit(action)}</form>`;
const card=(title:string,body:string)=>`<section class="pr-card"><h3>${title}</h3>${body}</section>`;
const pct=(n:number|null)=>n===null?"—":n.toFixed(2)+"%";
const display=(m:Metric)=>`曝光 ${m.views??"—"} · 收藏 ${m.saves??"—"} · 评论 ${m.comments??"—"} · 收藏率 ${pct(rate(m))}`;
const proof=(m:Metric)=>`${m.day} · ${scopeName(m)} · ${m.coverage} · ${display(m)} · 口径 ${m.definition} · 来源 ${m.source} · 取数 ${m.captured}`;
function allGroups(s:ManagerSnapshot) {
  const gate=teamGate(s);
  const groups=s.groupChats.filter(g=>gate.canAdmin||s.teamSession?.projectIds?.includes(g.id));
  const active=shelf(s).projects.filter(p=>!p.archived&&p.groups.every(id=>groups.some(g=>g.id===id)));
  return [...active.map(p=>({id:"portfolio:"+p.id,name:"项目 · "+p.title})),...groups];
}
function allowedOrder(s:ManagerSnapshot,group:string,id:string) {
  const order=orders(s).find(o=>o.id===id&&o.orderType==="publish");
  if (!order) return false;
  return group.startsWith("portfolio:") ? shelf(s).projects.some(p=>"portfolio:"+p.id===group&&!p.archived&&p.orders.includes(id)) : group===(order.groupId||"");
}
function orders(s:ManagerSnapshot) {
  const ids=new Set(allGroups(s).map(g=>g.id));
  return (s.workOrders||[]).filter(o=>managedOrder(o) && (o.groupId?ids.has(o.groupId):teamGate(s).canAdmin));
}
function relevant(s:ManagerSnapshot,d:Ledger) {
  const ids=new Set(allGroups(s).map(g=>g.id));
  return {...d,assets:d.assets.filter(a=>!a.group||ids.has(a.group)),plans:d.plans.filter(p=>!p.group||ids.has(p.group))};
}
export function businessMilestones(state:ManagerSnapshot):{id:string;title:string;kind:"发布"|"复盘";atMs:number}[] {
  try {
    return relevant(businessView(state),readLedger(state)).plans.flatMap(p=>{
      const title=p.store+" · "+p.goal;
      const review=p.findings.at(-1)?.next??p.review;
      return [
        {id:"pub-"+p.id,title,kind:"发布" as const,atMs:p.publish},
        {id:"review-"+p.id,title,kind:"复盘" as const,atMs:review}
      ].filter(e=>e.atMs>0);
    }).sort((a,b)=>a.atMs-b.atMs);
  } catch { return []; }
}
export function businessCoverage(state:ManagerSnapshot,now=Date.now()){
  if(!teamGate(state).canAdmin)return null;
  try{return coverageHistory(readLedger(state),now,1)[0];}catch{return null;}
}
export function businessHighlights(state:ManagerSnapshot):string[] {
  try {
    const d=relevant(businessView(state),readLedger(state));
    const rows=latest(d.metrics);
    const now=Date.now();
    const due=d.plans.filter(p=>{const t=p.findings.at(-1)?.next??p.review; return t && t<=now;});
    const stores=new Set<string>(),lines:string[]=[];
    if (due.length) lines.push(`${due.length} 项经营复盘到期 · ${due[0].store} · ${due[0].goal}`);
    for (const m of rows) {
      if (stores.has(m.store) || stores.size>=30) continue;
      stores.add(m.store);
      lines.push(`${channelName(m)} · ${m.day} ${scopeName(m)} · 收藏率 ${pct(rate(m))} · ${observation(m,baseline(rows,m))} · 取数 ${m.captured}`);
    }
    if(teamGate(state).canAdmin){
      const c=coverageHistory(d,now,1)[0];
      const gap=c.rows.find(r=>r.status!=="完整");
      const headline=coverageText(c)+(gap?" · "+gap.store+" "+gap.platform+" "+gap.reason:"");
      const {gap:notice,people=[],priorPeople=[]}=operationStatus(state,now);
      const reports=people.filter(r=>r.day>=c.day);
      const peopleDay=advisorHistory(people,now)[0];
      const display=teamGate(state).teamMode?"":"人数单列 · "+peopleDay.complete+" 渠道完整 · "+peopleDay.partial+" 部分 · "+peopleDay.missing+" 缺报";
      const {people:formalPeople}=mergeVerifiedPeople(people,priorPeople,d.cloudVerified??[],d.cloudEnvironments??[]);
      const formal=businessFormalLiveStatus(state,{people:formalPeople});
      const formalText=`正式回执实绩 ${formal.summary.countedComplete} 完整 / ${formal.summary.countedPartial} 部分 / ${formal.summary.countedMissing} 未计实绩 · 应到 ${formal.summary.expected} 渠道`;
      lines[0]=[headline,notice,display,formalText,lines[0]].filter(Boolean).join(" ｜ ");
      lines.push(...reports.map(r=>(r.platform==="美团经营宝"?"美团经营参谋":"抖音来客人数日报")+" · "+describePeople(r)));
    }
    return lines;
  } catch {return ["本机经营数据读取失败，请检查运营中心"]; }
}
function baseline(rows:Metric[],m:Metric) {
  return rows.find(x=>sameChannel(x,m)&&x.day===previousDay(m.day)&&x.post===m.post);
}
let opsCache:FeedCache={};
let recordPreview:OpsRecord[]=[];
let moneyPreview:DiagMoney[]=[];
let recordStore="";
let historyScope={store:"",platform:""};
let rankPreview:RankSample[]=[];
let rankBench="";
let session="";
/** M3-D24:壳状态按 session 隔离记忆——切页/切店/深浅/暂停不丢筛选 */
let m3State:M3ShellState={...M3_DEFAULT_STATE};
let m3StateSession="";
let filter={store:"",channel:"",from:"",to:"",limit:25};
let preview:Metric[]=[];
let socialPreview:Social[]=[];
let workCommentPreview:WorkCommentPreview={added:[],updated:[]};
let mobileCompetitorPreview:CompetitorImport|null=null;
let socialLimit=12;
let socialFilter="";
let visualScope={store:"",platform:"",metric:"views",window:"7",from:"",to:""};

const drafts=new Map<string,Map<string,string>>();
function resetScope(key:string) {
  if (key===session) return;
  session=key; backupPending=false; historyScope={store:"",platform:""}; rankPreview=[]; rankBench=""; opsCache={}; recordPreview=[]; moneyPreview=[]; recordStore=""; feedStatus=""; feedCache={}; drafts.clear(); preview=[]; socialPreview=[]; workCommentPreview={added:[],updated:[]}; mobileCompetitorPreview=null; socialLimit=12; socialFilter=""; filter={store:"",channel:"",from:"",to:"",limit:25}; visualScope={store:"",platform:"",metric:"views",window:"7",from:"",to:""};
}
// The matrix uses the last selected business day, never a running total across platforms.
// A missing row is unknown even if that same account reported on an earlier day.
export function coverageMatrix(rows:Metric[],day:string,store="",channel="") {
  const known=rows.filter(m=>(!store||m.store===store)&&(!channel||channelKey(m)===channel));
  if (!known.length || !day) return "";
  const stores=[...new Set(known.map(m=>m.store))];
  const platforms=[...new Set(known.map(m=>m.platform))];
  function cell(shop:string,platform:string) {
    const history=known.filter(m=>m.store===shop&&m.platform===platform);
    const aliases=[...new Set(history.map(m=>m.alias))];
    if (!aliases.length) return "<td>未核验</td>";
    return "<td>"+aliases.map(alias=>{
      const data=history.filter(m=>m.alias===alias&&m.day===day);
      if (!data.length) return `<div>${esc(alias)} · 未核验</div>`;
      const valid=data.filter(m=>m.coverage==="完整").length;
      const status=data.every(m=>m.coverage==="不适用")?"不适用":
        data.every(m=>m.coverage==="未知")?"未核验":valid===data.length?"有实数":"缺项";
      return `<details><summary>${esc(alias)} · ${status}</summary>
        ${data.map(m=>`<p>${esc(proof(m))}</p>`).join("")}</details>`;
    }).join("")+"</td>";
  }
  return `<div class="biz-scroll" role="region" aria-label="门店渠道覆盖" tabindex="0"><table>
    <caption>渠道覆盖 · ${esc(day)} · 北京时间</caption>
    <thead><tr><th scope="col">门店</th>${platforms.map(v=>`<th scope="col">${esc(v)}</th>`).join("")}</tr></thead>
    <tbody>${stores.map(shop=>`<tr><th scope="row">${esc(shop)}</th>${platforms.map(v=>cell(shop,v)).join("")}</tr>`).join("")}</tbody>
    </table></div><small>按筛选止日或最新业务日查看，展开可查原始来源。仅统计已导入日报，未知渠道未核验。</small>`;
}
function renderMetrics(d:Ledger,write:boolean) {
  const rows=latest(d.metrics);
  const stores=[...new Set(rows.map(m=>m.store))];
  const channels=[...new Map(rows.map(m=>[channelKey(m),channelName(m)]))];
  const visible=rows.filter(m=>(!filter.store||m.store===filter.store) && (!filter.channel||channelKey(m)===filter.channel)
    && (!filter.from||m.day>=filter.from)&&(!filter.to||m.day<=filter.to));
  const importer=write?card("导入本机日报",`<details ${preview.length?"open":""}><summary>选择已授权的单店、单平台 CSV</summary>
    <p>每个作品每天一行，按北京时间自然日统计增量。仅用脱敏别名和可回查的报表编号，不含财务、顾客或登录资料。复制下列表头，按 UTF-8 保存。</p>
    <code>${header}</code>
    <p>业务日期 YYYY-MM-DD，时区 Asia/Shanghai，取数时间 YYYY-MM-DDTHH:mm:ss+08:00。完整性填完整、部分、未知或不适用。缺数留空。</p>
    ${form("preview",channelFields+'<label>日报文件<input type="file" name="file" accept=".csv,text/csv" required></label>',"核对文件")}
    ${preview.length?`<h4>${preview[0].source===manualSource?"门店人工回录":esc(channelName(preview[0]))} · 待新增 ${preview.length} 行</h4>
      <div class="biz-scroll">${preview.map(m=>`<p>${esc(channelName(m))} · ${esc(proof(m))}</p>`).join("")}</div>
      ${form("commit",'<label><input type="checkbox" required name="confirmed">门店、账号、来源及授权已确认</label>',"确认导入")}
      <button type="button" class="pr-btn ghost" data-biz-clear>放弃预览</button>`:""}</details>`):"";
  const choose=form("filter",select("store","门店",[["","全部门店"],...stores.map(v=>[v,v])],filter.store)
    +field("from","业务起日","date",false,filter.from)+field("to","业务止日","date",false,filter.to)
    +select("channel","渠道",[["","全部渠道"],...channels],filter.channel),"筛选");
  const list=visible.slice(0,filter.limit).map(m=>{
    const base=baseline(rows,m);
    return `<article><b>${esc(channelName(m))} · ${esc(m.day)} · ${esc(scopeName(m))}</b>
      <p>${esc(display(m))} · ${esc(observation(m,base))}</p>
      <small>${esc(m.coverage)} · 来源 ${esc(m.source)} · 口径 ${esc(m.definition)} · 取数 ${esc(m.captured)}</small>
      <details><summary>前日基线与取数历史</summary><p>${base?esc(proof(base)):"缺少前日数据"}</p>
      ${d.metrics.filter(x=>sameChannel(x,m)&&x.post===m.post&&x.day===m.day).map(x=>`<p>${esc(proof(x))}</p>`).join("")}</details></article>`;
  }).join("");
  return card("门店经营",`<p>已导入 ${stores.length} 家店 · ${channels.length} 个渠道。未导入的渠道状态未知。收藏率按收藏次数 ÷ 有效曝光计算，只比较同对象、同渠道、同口径相邻日。仅供观察，不推断因果。</p>
    ${rows.length?choose:""}${coverageMatrix(rows,filter.to||visible[0]?.day||filter.from,filter.store,filter.channel)}
    ${list||"<p>当前范围暂无数据。请导入日报或调整筛选。</p>"}
    ${visible.length>filter.limit?'<button type="button" class="pr-btn ghost" data-biz-more>显示更多</button>':""}`)+importer;
}
const assetTitle=(a:Asset)=>`${a.kind} · ${a.name} v${a.version}`;
function assets(s:ManagerSnapshot,d:Ledger,write:boolean) {
  const groups=allGroups(s);
  const picker=select("group","关联项目",[["","本机独立"],...groups.map(g=>[g.id,g.name])]);
  const kinds=["图文","脚本","分镜","封面","视频","素材"];
  const editor=write?card("保存内容版本",form("asset",picker+select("kind","类型",kinds.map(k=>[k,k]))+field("name","作品名称")+
    '<label class="biz-wide">正文、分镜或素材授权说明<textarea name="body" rows="4" maxlength="12000" required></textarea></label>'+
    '<label>关联本地文件（可选）<input type="file" name="file"></label><small>同项目、同类型、同名自动递增版本。文件仅保留名称、大小与 SHA-256 摘要，请保存好原件。刷新后需重选文件。</small>',"保存新版本")):"";
  return editor+card("版本记录",d.assets.slice().reverse().map(a=>{
    const prev=d.assets.find(b=>b.name===a.name&&b.group===a.group&&b.kind===a.kind&&b.version===a.version-1);
    return `<details><summary>${esc(assetTitle(a))} · ${esc(groups.find(g=>g.id===a.group)?.name||"本机独立")} · ${time(a.at)}</summary>
      <div class="biz-compare"><div><b>当前 v${a.version}</b><pre>${esc(a.body)}</pre></div>${prev?`<div><b>上版 v${prev.version}</b><pre>${esc(prev.body)}</pre></div>`:""}</div>
      ${a.file?`<p>${esc(a.file.name)} · ${a.file.bytes} 字节 · SHA-256 ${esc(a.file.hash)}</p>
      ${form("verify:"+a.id,'<label>重新选择原件<input type="file" name="file" required></label>',"核对文件")}`:""}
      ${write?`<button type="button" class="pr-btn ghost" data-biz-copy="${esc(a.id)}">载入编辑区</button>`:""}</details>`;
  }).join("")||"<p>尚未保存内容版本。</p>");
}
function campaignForm(s:ManagerSnapshot,d:Ledger) {
  const groups=allGroups(s);
  const scope=(id:string)=>groups.find(g=>g.id===id)?.name||"本机独立";
  const publish=orders(s).filter(o=>o.orderType==="publish"&&!d.plans.some(p=>p.order===o.id));
  return form("plan",field("goal","活动目标")+channelFields+field("owner","负责人别名")+
    select("group","项目",[["","本机独立"],...groups.map(g=>[g.id,g.name])])+
    select("order","明确发布工单",[["","不关联"],...publish.map(o=>[o.id,scope(o.groupId||"")+" · "+o.title])])+
    select("asset","锁定内容版本",[["","请选择"],...d.assets.map(a=>[a.id,scope(a.group)+" · "+assetTitle(a)])],"",true)+
    field("publish","计划发布（可留空）","datetime-local",false)+field("review","复盘时间","datetime-local"),"保存本机计划");
}
function campaign(s:ManagerSnapshot,d:Ledger,p:Campaign,tab:string,write:boolean) {
  const asset=d.assets.find(a=>a.id===p.asset);
  const r=p.receipt;
  const group=allGroups(s).find(g=>g.id===p.group);
  const rows=matching(d,p);
  const m=rows[0];
  const base=m&&baseline(rows,m);
  const next=p.findings.at(-1)?.next??p.review;
  return card(esc(p.goal),`<p>${esc(channelName(p))} · ${esc(group?.name||"本机独立")} · 负责人 ${esc(p.owner)}</p>
    <p>计划发布 ${time(p.publish)} · ${next?(next<=Date.now()?"复盘已到期 ":"复盘 ")+time(next):"已记录复盘"}</p>
    ${asset?`<details><summary>${esc(assetTitle(asset))} · 查看锁定内容</summary><pre>${esc(asset.body)}</pre></details>`:"版本缺失"}
    ${r?`<p>人工回读已登记 · ${m?"日报编号匹配":"待核验 · 暂无匹配日报"} · #${esc(r.post)}</p><small>实际发布 ${time(r.actual)} · 登记 ${time(r.checked)} · 凭证 ${esc(r.evidence)} · 原帖摘录 ${esc(r.excerpt)}</small>`:
      `<p>待核验 · 无平台回读</p>${write && tab==="receipt"?form("receipt:"+p.id,field("post","原帖编号")+field("actual","实际发布时间","datetime-local")+field("evidence","回读凭证编号")+field("excerpt","原帖内容摘录")+'<label><input type="checkbox" name="confirmed" required>已核对原帖、账号和版本</label>',"登记人工回读"):""}
      ${write && tab==="schedule"?form("schedule:"+p.id,field("publish","计划发布时间","datetime-local"),"调整排期"):""}`}
    ${tab==="plan"?'<button type="button" class="pr-btn ghost" data-desktop-tab="prism-ops" data-biz-target="receipt">核对发布回执</button>':""}
    ${tab==="review"?`<p>${m?esc(proof(m))+" · "+esc(observation(m,base)):"缺少匹配的原帖日报，暂不能判断效果"}</p>
      <small>前日基线 · ${base?esc(proof(base)):"缺失"}</small>
      ${p.findings.map(f=>`<details><summary>${time(f.at)} · ${esc(f.action)} · ${esc(f.conclusion)}</summary>${esc(f.evidence)} · ${f.next?"补查 "+time(f.next):"无补查日期"}</details>`).join("")}
      ${write?form("finding:"+p.id,select("action","下一步",["补查","维持","调整","停止"].map(x=>[x,x]))+field("conclusion","观察结论或缺口")+field("next","补查时间","datetime-local",false)+intentInputs,"记录复盘"):""}`:""}`);
}
function matching(d:Ledger,p:Campaign) {
  const r=p.receipt;
  return r?latest(d.metrics.filter(m=>!storeOnly(m)&&sameChannel(p,m)&&m.post===r.post&&m.day>=businessDay(r.actual)&&Date.parse(m.captured)>=r.actual)):[];
}
function renderPlans(s:ManagerSnapshot,d:Ledger,tab:string,write:boolean) {
  const queue=orders(s).filter(o=>o.orderType==="publish"&&!d.plans.some(p=>p.order===o.id));
  const due=(p:Campaign)=>tab==="review"?(p.findings.at(-1)?.next??p.review)||Infinity:p.publish||Infinity;
  const plans=d.plans.slice().sort((a,b)=>due(a)-due(b));
  const delivery=orders(s).filter(o=>o.status!=="done"&&o.orderType!=="publish")
    .sort((a,b)=>(a.schedule?.dueAtMs||Infinity)-(b.schedule?.dueAtMs||Infinity));
  return (tab==="plan"&&write?card("新建营销计划",d.assets.length?campaignForm(s,d):"请先在内容资产保存图文、脚本或成片的具体版本。<button class=pr-btn type=button data-prism-marketing-tab=assets>前往内容资产</button>"):"")
    + (tab==="schedule"||tab==="receipt"?card("发布核对","<p>仅显示发布类型工单和手动登记的计划。未接入平台，不自动发布。计划与回读时间按本机时区显示。</p>"+
      queue.map(o=>`<p>${esc(o.title)} · 待排期 · 待核验</p>`).join("")+'<button data-desktop-tab="prism-marketing" data-biz-target="plan" type="button" class="pr-btn ghost">前往营销策划</button>'):"")
    + plans.map(p=>campaign(s,d,p,tab,write)).join("")
    + (!plans.length && tab!=="plan"?card("营销计划","尚未登记计划。"):"")
    + (tab==="schedule"?card("交付工单 · 按截止时间",delivery.map(o=>`<p>${time(o.schedule?.dueAtMs||0)} · ${esc(o.title)} · ${esc(statusName[o.status])}</p>`).join("")||"暂无待交付工单"):"");
}
function socialPanel(d:Ledger,write:boolean,admin:boolean,tasks:XiaojingTask[]=[]) {
  const rows=analyzeSocial(d.social??[]);
  const visible=rows.map((entry,index)=>({entry,index})).filter(({entry})=>!socialFilter||entry.r.platform===socialFilter);
  const count=visible.filter(({entry})=>entry.verdict==="爆款候选").length;
  const importer=write?`<details ${socialPreview.length?"open":""}><summary>导入公开或授权的竞品数据</summary>
    <p>优先复用 05 已采集的作品。按下列表头保存 UTF-8 CSV，类型填图文或视频，来源填公开或授权。使用北京时间 YYYY-MM-DD 和同日累计互动量。缺失留空，凭证填脱敏索引。</p>
    <code>${socialHeader}</code>
    <details><summary>附带首屏和评论依据的扩展表头</summary>
      <p>分类选提问、抱怨、求推荐、想要更多。需求用脱敏概括，凭证填对应评论样本索引。没有依据时后三列一起留空。</p>
      <code>${enrichedSocialHeader}</code></details>
    ${form("social",'<label>本地 CSV<input name="file" type="file" accept=".csv,text/csv" required></label>',"去重并预览")}
    ${socialPreview.length?`<h4>待新增 ${socialPreview.length} 条采集记录</h4>
      <div class="biz-scroll">${socialPreview.map(r=>`<p>${esc([r.platform,r.id,r.format,r.topic,r.title,r.published,r.captured,r.likes??"—",r.saves??"—",r.comments??"—",r.origin,r.proof,r.opening||"原作首屏未核",demandText(r)].join(" · "))}</p>`).join("")}</div>
      ${form("confirmSocial",'<label><input name="confirmed" type="checkbox" required>已确认范围、授权和脱敏</label>',"确认导入")}
      <button type="button" class="pr-btn ghost" data-social-clear>放弃预览</button>`:""}</details>`:"";
  return card("小红书与抖音 · 竞品拆解",`<p>已收录 ${rows.length} 篇作品 · 当前范围 ${visible.length} 篇 · 爆款候选 ${count} 篇</p>
    ${importer}
    ${renderMobileCompetitorPanel(d,write,mobileCompetitorPreview)}
    ${renderWorkOpsPanel(d,write,workCommentPreview,tasks)}
    ${d.assets.some(a=>a.body.startsWith("选题草稿 · "))?`<details open><summary>最近保存的选题草稿</summary>${d.assets.filter(a=>a.body.startsWith("选题草稿 · ")).slice(-3).reverse().map(a=>`<details><summary>${esc(assetTitle(a))}</summary><pre>${esc(a.body)}</pre></details>`).join("")}
      <button type="button" class="pr-btn ghost" data-desktop-tab="prism-marketing" data-biz-target="plan">前往营销策划，锁定草稿版本</button></details>`:""}
    <details><summary>判断依据</summary><p>同平台、类型、主题、采集日及发布时长分组。每篇只取最新一次，点赞、收藏、评论之和与至少三篇其他完整样本的中位数比较，达到两倍列为候选。同一作品按不同采样日计算净增长，重复记录和同日更正只计一次。缺数、基线为零、对照不足或仅一个采样日不把增长当结论。未校正粉丝体量和投放，标题与互动拆解仅供试验。互动不能推断到店或成交。</p></details>
    ${rows.length?form("socialFilter",select("platform","平台",[["","全部平台"],["小红书","小红书"],["抖音","抖音"],["视频号","视频号"]],socialFilter),"查看"):""}
    ${visible.slice(0,socialLimit).map(({entry,index})=>{
      const {r,verdict,detail,idea}=entry;
      return `<article><b>${esc(verdict)} · ${esc(r.title)}</b><p>${esc(detail)}</p>
        <p>跨日净增长 · ${esc(entry.growth?.text||"低样本 · 仅 1 个采样日，不计跨日净增长")}</p>
        <p>原作首屏 · ${esc(r.opening||"未核对画面")}<br>评论需求 · ${esc(demandText(r))}</p>
        <p>创意假设 · ${esc(idea)}</p>
        <small>${esc(r.origin)} · ${esc(r.proof)} · #${esc(r.id)} · 发布 ${esc(r.published)} · 改编按店/平台/账号校验 · 创作由品牌负责人管理 · 独审 03</small>
        ${write&&admin?`<button type="button" class="pr-btn ghost" data-social-think="${index}">带证据进入智库</button>${topicForm(d,r)}`:""}</article>`;
    }).join("")}
    ${visible.length>socialLimit?'<button type="button" class="pr-btn ghost" data-social-more>查看更多作品</button>':""}`);
}
export function renderBusiness(s:ManagerSnapshot,tab:string) {
  const key=ledgerKey(s);
  if(key!==session)invalidateCloudHost();
  resetScope(key);
  if (!key) return card("本机业务记录","请登录后查看。");
  try {
    const d=relevant(s,readLedger(s)),write=teamGate(s).canWrite;
    const admin=teamGate(s).canAdmin;
    const operational=()=>admin?recordsPanel(d,tab,write,recordPreview,recordStore,moneyPreview):card("运营记录","请由当前身份的管理员核对脱敏回执。");
    const mailTasks=(s.workOrders??[]).map(order=>({id:order.id,dedupeKey:order.dedupeKey,title:order.title,content:order.content}));
    const body=tab==="reviews"||tab==="ads"?operational():tab==="topics"?socialPanel(d,write,teamGate(s).canAdmin,mailTasks):tab==="assets"?assets(s,d,write):
      (tab==="overview"||tab==="review"?dailyPanel(s,d)+(tab==="overview"&&admin?historyPanel(d,historyScope.store,historyScope.platform,write&&admin,rankPreview,rankBench):"")+renderMetrics(d,write)+(tab==="overview"&&admin?operational():"")+socialPanel(d,write,admin,mailTasks):"")+(tab!=="overview"?renderPlans(s,d,tab,write):"");
    const m3=(tab==="overview"||tab==="review")&&admin?(()=>{
      // M3-D24:经营页升级 Muse 双平台壳——概览内嵌既有面板守恒,其余栏目真实接线
      if(m3StateSession!==key){m3State={...M3_DEFAULT_STATE};m3StateSession=key;}
      const status=operationStatus(s);
      const {people}=mergeVerifiedPeople(status.people??[],status.priorPeople??[],d.cloudVerified??[],d.cloudEnvironments??[]);
      const m3Window=visualWindowArgs(visualScope);
      const visual=operationsVisualModel(d,people,Date.now(),visualCollectionNote(feedStatus),m3Window.days,m3Window.endDay);
      const platforms=m3PlatformOptions({ledger:d,space:m3State.space,branch:m3State.branch,cloudFacts:cloudHostState().projection?.facts??[]});
      if(!platforms.includes(m3State.platform))m3State.platform=platforms[0]??"双平台";
      const to=m3Window.endDay||previousDay(businessDay(Date.now()));
      const from=new Date(Date.parse(to)-(m3Window.days-1)*86400000).toISOString().slice(0,10);
      const cloudFacts=(cloudHostState().projection?.facts??[]).filter(f=>m3CloudFactInScope(f,m3State.space,m3State.branch));
      const colCtx={ledger:d,visual,people,now:Date.now(),space:m3State.space,branch:m3State.branch,platform:m3State.platform,scope:{store:visualScope.store,platform:m3State.platform==="双平台"?"":m3State.platform,from,to},contentNet:m3State.contentNet,creativeColumn:m3State.creativeColumn,proTab:m3State.proTab,cloudFacts,m57Rows:cloudHostState().m57?.rows??[]};
      const colBody=m3State.column==="经营概览"
        ?`<div class="m3-col">${m3RenderColumn("经营概览",colCtx)}${(()=>{
          const cs=cloudHostState();
          const scoped=(cs.projection?.facts??[]).filter(f=>{
            if(!m3CloudFactInScope(f,m3State.space,m3State.branch))return false;
            if(!m3CloudPlatformHit(f.platform,m3State.platform))return false;
            if(to&&f.day>to)return false;
            if(from&&f.day<from)return false;
            return true;
          });
          const scopeLabel=m3State.space==="PARTYKING"?(m3State.branch==="双店概览"?"PARTYKING 双店":"PARTYKING"+m3State.branch):m3State.space;
          const latestFacts=[...scoped].sort((p,q)=>q.day.localeCompare(p.day)).slice(0,8);
          return m3CloudPanel({refreshing:cs.refreshing,lastReadAt:cs.lastReadAt,lastError:cs.lastError,truncatedTables:cs.truncatedTables,scopeLabel,errors:cs.projection?.errors??[],latestFacts});
        })()}<details class="m3-legacy"><summary>本机经营明细与录入</summary>${body}</details></div>`
        :m3RenderColumnWithCloud(m3State.column,colCtx);
      return `<div class="pr-biz" data-biz-rev="${d.revision}" data-biz-tab="${esc(tab)}">`+m3BusinessShell({
        state:m3State,
        bodyHtml:colBody,
        platformOptions:platforms,
        summaryLine:"仅存本机当前身份 · 不共享、不派发 · 请勿填写凭据或个人信息",
      })+`</div>`;
    })():null;
    if(m3)return m3;
    return `<div class="pr-biz" data-biz-rev="${d.revision}" data-biz-tab="${esc(tab)}"><small>仅存本机当前身份 · 不共享、不派发 · 请勿填写凭据或个人信息</small>${body}</div>`;
  } catch {return card("无法读取本机经营记录","原数据保留，请检查本机存储。");}
}

async function fingerprint(file:File) {
  if (file.size>128*1024*1024) throw Error("文件超过 128 MB，请关联较小的交付件或仅保存文字说明");
  if (isSensitive(file.name)) throw Error("请先脱敏文件名");
  const hash=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
  return {name:file.name,bytes:file.size,hash:[...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,"0")).join("")};
}
const inputValues=(el:HTMLFormElement)=>new Map([...new FormData(el)].filter((e):e is [string,string]=>typeof e[1]==="string"));
function restore(el:HTMLFormElement,values:Map<string,string>) {
  for (const [k,v] of values) {
    const control=el.elements.namedItem(k);
    if ((control instanceof HTMLInputElement && !["file","checkbox"].includes(control.type)) || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement) control.value=v;
  }
  const details=el.closest("details");
  if (details) details.open=true;
}
export function bindBusiness(ctx:PrismUiCtx) {
  const active=ctx.getState();
  resetScope(active?ledgerKey(active):"");
  const root=document.querySelector<HTMLElement>("[data-biz-rev]");
  // 1245C: 注册批次入账刷新——旁聊同步与程序化入口共用一个微任务合并通知。
  setFormalBatchListener(root&&active?()=>{if(root.isConnected&&session===ledgerKey(active))ctx.rerender();}:undefined);
  if (active && !preview.length && !recordPreview.length && !moneyPreview.length) {
    try {
      const now=Date.now();
      const ops=syncOperations(active,now,root?undefined:opsCache);
      const run=syncDailyReceipts(active,now,root?undefined:feedCache);
      const updated=run.backupUpdated??ops.backupUpdated;
      if(updated!==undefined)backupPending=!updated;
      if(updated===false)ctx.notice?.(backupWarning);
      const summary=(seat:string,r:typeof run)=>r.reason||seat+" "+[
        r.gap?"次数日报仅有缺项说明 · 待核":"",
        r.advisorWarning|| (r.savedPeople?"参谋已保存并回读 "+r.savedPeople+" 条":r.people?.length?"参谋人数按业务日单列":""),
        r.added?r.added+" 条已汇入":"",r.pending?r.pending+" 份等待回执":"",
        r.rejected?r.rejected+" 份缺数据或未通过来源、格式、时间核对":""
      ].filter(Boolean).join(" · ");
      feedStatus=teamGate(active).teamMode?run.reason:[summary("02",ops),summary("01",run)]
        .map(v=>v.endsWith(" ")?v+"暂无新回执":v).join(" ｜ ");
      // 1245C: 状态栏传递正式接入 paused 原因与补采可用性（只读，不触发动作）。
      try{feedStatus+=" ｜ "+formalIntakeStatusLine(active);}catch{/* 状态栏补充失败不影响主状态 */}
      if(backupPending)feedStatus+=" ｜ "+backupWarning;
      if((run.added+ops.added+(ops.savedPeople??0))>0 && (root||document.querySelector(".p2-signals"))) {
        // Rebuild only this page. Never interrupt a conversation or re-send its input.
        queueMicrotask(()=>{if((!root||root.isConnected) && session===ledgerKey(active))ctx.rerender()});
        return;
      }
    } catch {feedStatus="自动接入失败，请核对本机存储。"}
    const note=root?.querySelector("[data-biz-feed-state]");
    if(note)note.textContent=feedStatus;
  }
  if (!root) return;
  const key=session;
  const policyNote=root.querySelector<HTMLElement>("[data-cloud-policy-status]");
  if(policyNote&&active&&typeof ctx.invoke==="function"){
    void (async()=>{
      try{
        const state=ctx.getState();
        if(!state||!root.isConnected||ledgerKey(state)!==key)return;
        const backend=await ctx.invoke<Parameters<typeof compareCloudPolicyMirror>[1]>("prism_advisor_cloud_policy_status");
        if(!root.isConnected||session!==key)return;
        const mirror=compareCloudPolicyMirror(readLedger(state).cloudEnvironments??[],backend);
        policyNote.textContent=mirror.message;
      }catch{
        if(root.isConnected&&session===key)policyNote.textContent="无法回读后端云电脑环境清单；按保守冻结处理，不自动覆盖本机镜像";
      }
    })();
  }
  const history=root.querySelector<HTMLDetailsElement>("[data-advisor-history]");
  if(history)history.ontoggle=()=>{
    const area=history.querySelector("div");
    if(!area)return;
    area.replaceChildren();
    const state=ctx.getState();
    if(!history.open||!state||!root.isConnected||ledgerKey(state)!==key)return;
    for(const row of operationStatus(state).priorPeople??[]){
      const line=document.createElement("p");
      line.textContent=describePeople(row);
      area.append(line);
    }
  };
  const toggle=root.querySelector<HTMLButtonElement>("[data-daily-toggle]");
  const info=root.querySelector<HTMLElement>("[data-daily-status]");
  if(toggle&&info&&active&&!teamGate(active).teamMode){
    const refresh=async (action:"status"|"enable"|"disable")=>{
      toggle.disabled=true;
      try{
        const s=ctx.getState();
        if(!s||!root.isConnected||ledgerKey(s)!==key||teamGate(s).teamMode)return;
        const result=await ctx.invoke<{enabled:boolean;summary:string}>("prism_daily_report",{action});
        if(!root.isConnected||session!==key)return;
        info.textContent=result.summary;
        toggle.textContent=result.enabled?"关闭定时取数":"启用 01 日报 · 09:30";
        toggle.onclick=()=>void refresh(result.enabled?"disable":"enable");
      }catch{
        info.textContent="无法核对定时状态，请检查本机桌面版";
        toggle.textContent="重新检查";
        toggle.onclick=()=>void refresh("status");
      }finally{toggle.disabled=false}
    };
    void refresh("status");
  }
  function current() {
    const state=ctx.getState();
    if (!state || !root?.isConnected || !key || ledgerKey(state)!==key) throw Error("会话已变化，请重新核对");
    return workingView(businessView(state));
  }
  const error=(e:unknown)=>ctx.notice(e instanceof Error?e.message:"操作未完成，请重试");
  root.querySelectorAll<HTMLFormElement>("form[data-biz-form]").forEach(el=>{
    const name=el.dataset.bizForm!;
    const draft=drafts.get(name);
    if (draft) restore(el,draft);
    el.oninput=()=>{
      if (session!==key||!root.isConnected) return;
      if(name!=="daily"&&name!=="social"&&name!=="records")drafts.set(name,inputValues(el));
      if(name==="records"&&recordPreview.length){
        recordPreview=[];
        root.querySelector<HTMLFormElement>('form[data-biz-form="confirmRecords"]')?.remove();
      }
      if(name==="liveAdsMoney"&&moneyPreview.length){
        moneyPreview=[];
        root.querySelector<HTMLFormElement>('form[data-biz-form="confirmLiveAdsMoney"]')?.remove();
      }
      if(name==="social"&&socialPreview.length){
        socialPreview=[];
        root.querySelector<HTMLFormElement>('form[data-biz-form="confirmSocial"]')?.remove();
      }
      if(name==="workComments"&&workCommentPreviewCount(workCommentPreview)){
        workCommentPreview={added:[],updated:[]};
        root.querySelector<HTMLFormElement>('form[data-biz-form="confirmWorkComments"]')?.remove();
      }
      if(name==="mobileCompetitor"&&mobileCompetitorPreview){
        mobileCompetitorPreview=null;
        root.querySelector<HTMLFormElement>('form[data-biz-form="confirmMobileCompetitor"]')?.remove();
      }
      if(name==="rankSamples"&&rankPreview.length){
        rankPreview=[];
        root.querySelector<HTMLFormElement>('form[data-biz-form="confirmRankSamples"]')?.remove();
      }
      if ((name==="preview" || name==="daily") && preview.length) {
        preview=[];
        root.querySelector<HTMLFormElement>('form[data-biz-form="commit"]')?.remove();
        ctx.notice("文件或核对信息已变化，请重新核对");
      }
    };
    el.onsubmit=async ev=>{
      ev.preventDefault();
      if (el.dataset.busy) return;
      el.dataset.busy="1";
      try {
        const s=current();
        const values=inputValues(el);
        const get=(n:string)=>values.get(n)?.trim()||"";
        const required=(n:string)=>{
          const value=get(n);
          if (!value || isSensitive(value)) throw Error("请填写完整并移除凭据、手机号或邮箱");
          return value;
        };
        const date=(n:string)=>{
          if (!get(n)) return 0;
          const ms=Date.parse(get(n));
          if (!Number.isFinite(ms)||ms<=0) throw Error("日期无效");
          return ms;
        };
        const group=get("group");
        if (group&&!allGroups(s).some(g=>g.id===group)) throw Error("关联项目已不可用");
        const channel=()=>({store:label(get("store")),platform:label(get("platform")),alias:label(get("alias"))});
        const [kind,id]=name.split(":");
        const data=readLedger(s);
        const d=relevant(s,data);
        if (d.revision!==Number(root.dataset.bizRev)) throw Error("记录已更新，请刷新后核对");
        const file=el.querySelector<HTMLInputElement>('input[type="file"]')?.files?.[0];
        if (kind==="filter") {
          if (get("from")&&get("to")&&get("from")>get("to")) throw Error("结束日不能早于开始日");
          filter={store:get("store"),channel:get("channel"),from:get("from"),to:get("to"),limit:25};
          drafts.delete(name);ctx.rerender();return;
        }
        if (kind==="visualFilter") {
          const nextScope={store:get("store"),platform:get("platform"),metric:get("metric")||"views",window:get("window")||"7",from:get("from"),to:get("to")};
          visualWindowArgs(nextScope);
          visualScope=nextScope;
          drafts.delete(name);ctx.rerender();return;
        }
        if (kind==="verify") {
          if (!file) throw Error("请重选文件");
          const actual=await fingerprint(file);
          current();
          ctx.notice(d.assets.find(a=>a.id===id)?.file?.hash===actual.hash?"文件与锁定版本一致":"文件与锁定版本不符");
          return;
        }
        if (!teamGate(s).canWrite) throw Error("当前身份只读");
        if(kind==="socialFilter"){
          socialFilter=get("platform");socialLimit=12;drafts.delete(name);ctx.rerender();return;
        }
        if(kind==="history"){
          const store=get("store");
          if(!teamGate(s).canAdmin||!stores.concat(data.extraStores??[]).includes(store))throw Error("请核对门店");
          historyScope={store,platform:get("platform")};drafts.delete(name);ctx.rerender();return;
        }
        if(kind==="rankBench"){
          if(!teamGate(s).canAdmin)throw Error("请核对对标范围");
          const next=get("bench");
          if(next&&!["同商圈","同场景","内容标杆"].includes(next))throw Error("对标类型仅限同商圈、同场景、内容标杆");
          rankBench=next;drafts.delete(name);ctx.rerender();return;
        }
        if(kind==="recordFilter"){
          recordStore=get("store");drafts.delete(name);ctx.rerender();return;
        }
        if(kind==="records"||kind==="confirmRecords"){
          if(!teamGate(s).canAdmin)throw Error("仅管理员可补录运营回执");
          const incoming=kind==="records"?parseRecords(get("records"),data.extraStores):recordPreview;
          if(!incoming.length||incoming.some(r=>!allowedKinds(root.dataset.bizTab||"").includes(r.kind)||
            !stores.concat(data.extraStores??[]).includes(r.store)))throw Error("请在对应门店和页面核对回执类型");
          const add=recordDelta(data.records??[],incoming);
          if(kind==="records"){
            recordPreview=add;
            ctx.notice(add.length?"请核对回执及授权":"记录已存在，无需重复导入");
            ctx.rerender();return;
          }
          if(!get("confirmed")||!add.length)throw Error("请先核对记录与授权");
          data.records=(data.records??[]).concat(add);
        }else if(kind==="liveAdsMoney"||kind==="confirmLiveAdsMoney"){
          if(!teamGate(s).canAdmin)throw Error("仅管理员可补录已核金额");
          const incoming=kind==="liveAdsMoney"?parseLiveAdsMoney(get("money"),data.extraStores):moneyPreview;
          if(!incoming.length)throw Error("请提供已核金额");
          const bound=bindVerifiedMoney(data.records??[],incoming);
          if(kind==="liveAdsMoney"){
            moneyPreview=moneyDelta(data.liveAdsMoney??[],incoming);
            ctx.notice(bound.rejected.length?"部分金额未接入："+bound.rejected.map(x=>x.reason).join("；"):moneyPreview.length?"请核对金额、账号及原件":"金额已存在，无需重复导入");
            ctx.rerender();return;
          }
          if(!get("confirmed")||!moneyPreview.length)throw Error("请先核对金额与授权");
          data.liveAdsMoney=(data.liveAdsMoney??[]).concat(moneyDelta(data.liveAdsMoney??[],moneyPreview));
        }else if(kind==="channels"){
          if(!teamGate(s).canAdmin)throw Error("仅管理员可配置门店");
          data.extraChannels=(data.extraStores??[]).map((store,i)=>{
            const option=get("platforms"+i);
            const platforms=option==="both"?merchantPlatforms:merchantPlatforms.filter(p=>p===option);
            return {store,platforms};
          });
        }else if(kind==="stores"){
          if(!teamGate(s).canAdmin)throw Error("仅管理员可配置门店");
          data.extraStores=extraStores(get("stores"));
          data.extraChannels=data.extraChannels?.filter(c=>data.extraStores?.includes(c.store));
          recordStore=""; recordPreview=[]; historyScope={store:"",platform:""}; visualScope={store:"",platform:"",metric:"views",window:"7",from:"",to:""}; drafts.delete("history");drafts.delete("channels");
          preview=[];drafts.delete("commit");
        }else if(kind==="cloudEnvironments"){
          if(!teamGate(s).canAdmin)throw Error("仅管理员可保存环境核验");
          const environments=cloudEnvironmentsFromForm(values);
          await ctx.invoke("prism_advisor_cloud_policy",{environments});
          let backend:Parameters<typeof compareCloudPolicyMirror>[1];
          try{
            backend=await ctx.invoke<Parameters<typeof compareCloudPolicyMirror>[1]>("prism_advisor_cloud_policy_status");
          }catch{
            throw Error("后端已受理但无法回读云电脑环境清单；未写入本机镜像，请重新打开页面核对，不自动覆盖");
          }
          const mirror=compareCloudPolicyMirror(environments,backend);
          if(mirror.status!=="in_sync")throw Error("后端已受理但回读与本机待保存镜像不一致；未写入本机镜像，请人工复核后重试");
          data.cloudEnvironments=environments;
        }else if(kind==="formalRequest"){
          // 1210C: 正式批次请求发起点——只做配对预检并打开 02 旁聊供用户手动发送，
          // 不代发消息、不新增定时任务；回执由 syncOperations 按请求/回执配对自动入账。
          if(teamGate(s).teamMode)throw Error("请在本机个人模式发起正式批次请求");
          const target=formalBatchRequestTarget(s);
          const text=FORMAL_BATCH_REQUEST+"\n请按 business-formal-batch-v1 信封返回本批正式数据：回复首行固定“"+FORMAL_BATCH_REPLY+"”，其后仅一行 JSON，字段 schema/batchId/revision/day/source/authorized/records/missing；演练或未授权来源不要发送。";
          try{if(typeof navigator!=="undefined"&&navigator.clipboard)void navigator.clipboard.writeText(text).catch(()=>{});}catch{/* 剪贴板不可用时仅展示文本 */}
          ctx.openDirect({providerId:"muse",uuid:target.uuid},target.alias);
          ctx.notice((target.pending?"已有未回执的正式批次请求，请勿重复发送；":"")+(target.pending?"":"请求文本已复制并打开 02 独立旁聊，请核对后手动发送；")+"回执首行「"+FORMAL_BATCH_REPLY+"」将自动配对入账。");
          drafts.delete(name);return;
        }else if(kind==="reuse02"){
          const candidates=existingOperations(s);
          const known=new Map(latest(data.metrics).map(r=>[metricKey(r),r]));
          preview=latest(candidates).filter(r=>{
            const old=known.get(metricKey(r));
            return !old||r.captured>old.captured;
          });
          ctx.notice(preview.length?"请在日报预览中核对 02 的新增记录":"02 暂无可用的新数据，未发起重复采集");
          ctx.rerender();return;
        }else if(kind==="topic"){
          if(!teamGate(s).canAdmin)throw Error("请管理员核对来源和使用范围");
          const item=analyzeSocial(d.social??[]).find(({r})=>[r.platform,r.id,r.captured].join("/")===id);
          if(!item)throw Error("选题依据已更新，请重新核对原作");
          data.assets.push(draftFromTopic(d,item,get));
        }else if(kind==="social"){
          if(!file||file.size>1000000)throw Error("请选择 1 MB 以内的 UTF-8 CSV");
          const rows=parseSocial(await file.text());
          if(file!==el.querySelector<HTMLInputElement>('input[type="file"]')?.files?.[0])throw Error("文件已变化，请重新核对");
          current();
          socialPreview=socialDelta(data.social??[],rows);
          ctx.notice(socialPreview.length?"请核对待新增的采集记录":"已全部导入，无需重复写入");
          ctx.rerender();return;
        }else if(kind==="confirmSocial"){
          if(!socialPreview.length||!get("confirmed"))throw Error("请重新核对授权和预览");
          const records=data.social??[];
          data.social=records.concat(socialDelta(records,socialPreview));
        }else if(kind==="workComments"){
          if(!teamGate(s).canAdmin)throw Error("仅管理员可导入作品评论");
          if(!file||file.size>500000)throw Error("请选择 500 KB 以内的作品评论 CSV");
          const rows=parseWorkComments(await file.text());
          if(file!==el.querySelector<HTMLInputElement>('input[type="file"]')?.files?.[0])throw Error("文件已变化，请重新核对");
          current();
          workCommentPreview=workCommentDelta(readWorkComments(data),rows);
          ctx.notice(workCommentPreviewCount(workCommentPreview)?"请核对待新增或待更新的作品评论":"已全部导入，无需重复写入");
          ctx.rerender();return;
        }else if(kind==="confirmWorkComments"){
          if(!workCommentPreviewCount(workCommentPreview)||!get("confirmed"))throw Error("请重新核对授权和预览");
          const merged=applyWorkCommentPreview(readWorkComments(data),workCommentPreview);
          data.assets.push(commentAsset(data,merged,Date.now(),workCommentPreview.updated));
        }else if(kind==="keywordIntent"){
          const note=keywordIntent(get("keyword"),get("title"),get("body"));
          ctx.notice(note.intent+" · "+note.titleHint+" · "+note.replyHint+" · "+note.stats+" · "+note.deal);
          drafts.delete(name);return;
        }else if(kind==="xiaojingLink"){
          if(!get("confirmed"))throw Error("请确认工单与 01 邮件账来源");
          const ownerKey=teamGate(s).teamMode?(s.teamSession?.username?`team:${s.teamSession.username}`:"team:unauth"):"single";
          const ledgers=collectXiaojingLedgers(localStorage,ownerKey,String(s.localDeviceId??""),s.cueDirectChats??[]);
          const hit=ledgers.find(row=>row.ledger.orders.some(order=>order.id===get("orderId")));
          if(!hit)throw Error("邮件单不存在，不能关联");
          data.assets.push(linkXiaojingTask(data,{
            orderId:get("orderId"),taskId:get("taskId"),uuid:hit.uuid,
            tasks:(s.workOrders??[]).map(order=>({id:order.id,dedupeKey:order.dedupeKey,title:order.title,content:order.content})),
            ledgers,
          }));
        }else if(kind==="xiaojingReadback"){
          if(!/^PRISM-(CHAT|ART)-[A-F0-9]{8}-[A-F0-9]{4}$/.test(get("orderId")))throw Error("请使用 01 现有邮件单编号回读原附件");
          if(!file||file.size>8*1024*1024)throw Error("无可读原件，不得声称原附件回读");
          const bytes=new Uint8Array(await file.arrayBuffer());
          if(file!==el.querySelector<HTMLInputElement>('input[type="file"]')?.files?.[0])throw Error("文件已变化，请重新核对");
          current();
          const ownerKey=teamGate(s).teamMode?(s.teamSession?.username?`team:${s.teamSession.username}`:"team:unauth"):"single";
          const note=await readbackXiaojingAttachment({
            orderId:get("orderId"),sha256:get("sha256"),ownerKey,deviceId:String(s.localDeviceId??""),
            ledgers:collectXiaojingLedgers(localStorage,ownerKey,String(s.localDeviceId??""),s.cueDirectChats??[]),
            tasks:(s.workOrders??[]).map(order=>({id:order.id,dedupeKey:order.dedupeKey,title:order.title,content:order.content})),
            assets:data.assets,
            bytes,
          });
          ctx.notice(note);
          drafts.delete(name);return;
        }else if(kind==="mobileCompetitor"){
          if(!teamGate(s).canAdmin)throw Error("仅管理员可接收 05 真机竞品样本");
          if(!file||file.size>500000)throw Error("请选择 500 KB 以内的 05 样本包 JSON");
          const parsed=parseCompetitorBundle(await file.text(),Date.now());
          if(parsed.status!=="accepted")throw Error(parsed.reason);
          if(file!==el.querySelector<HTMLInputElement>('input[type="file"]')?.files?.[0])throw Error("文件已变化，请重新核对");
          current();
          mobileCompetitorPreview=parsed.import;
          ctx.notice("样本包通过设备链、公开页、帧版本和同店范围校验，请逐条核对预览");
          ctx.rerender();return;
        }else if(kind==="confirmMobileCompetitor"){
          if(!teamGate(s).canAdmin)throw Error("仅管理员可导入 05 真机竞品样本");
          if(!mobileCompetitorPreview||!get("confirmed"))throw Error("请重新核对样本包和预览");
          const admitted=admitCompetitorSamples(data.competitorSamples??[],mobileCompetitorPreview.samples);
          if(admitted.quarantined.length)throw Error(admitted.quarantined[0].reason);
          data.competitorSamples=admitted.rows;
        }else if(kind==="reviewCompetitor"){
          if(!teamGate(s).canAdmin)throw Error("仅管理员可收储 03 同店复核");
          let rawReview:unknown;
          try{rawReview=JSON.parse(get("review"));}catch{throw Error("03 复核不是有效 JSON");}
          const outcome=reviewCompetitorSamples(data.competitorSamples??[],rawReview,Date.now());
          if(outcome.status==="rejected")throw Error(outcome.reason);
          if((data.competitorReviews??[]).some(r=>r.id===outcome.review.id))throw Error("复核编号已存在，请核对原回执，不重复覆盖");
          data.competitorReviews=(data.competitorReviews??[]).concat(outcome.review);
        }else if(kind==="rankSamples"){
          if(!teamGate(s).canAdmin)throw Error("仅管理员可导入竞品榜单");
          if(!file||file.size>1000000)throw Error("请选择 1 MB 以内的 UTF-8 CSV");
          const rows=parseRankSamples(await file.text());
          if(file!==el.querySelector<HTMLInputElement>('input[type="file"]')?.files?.[0])throw Error("文件已变化，请重新核对");
          current();
          rankPreview=rankDelta(data.rankSamples??[],rows);
          ctx.notice(rankPreview.length?"请核对待新增的榜单样本":"已全部导入，无需重复写入");
          ctx.rerender();return;
        }else if(kind==="confirmRankSamples"){
          if(!teamGate(s).canAdmin)throw Error("仅管理员可导入竞品榜单");
          if(!rankPreview.length||!get("confirmed"))throw Error("请重新核对授权和预览");
          const records=data.rankSamples??[];
          data.rankSamples=records.concat(rankDelta(records,rankPreview));
        }else if (kind==="daily") {
          if(!teamGate(s).canAdmin)throw Error("仅管理员可补录日报");
          preview=newMetrics(data.metrics,parseDailyReceipt(get("daily"),undefined,Date.now(),data.extraStores));
          ctx.notice(preview.length?"回执通过格式核对，请确认导入":"已全部导入，无需重复写入");
          ctx.rerender();return;
        } else if (kind==="formalFile") {
          // 1123C: 正式批次经文件导入接收入账本（非粘贴），receiveBusinessFormalBatch 自读自写。
          if(teamGate(s).teamMode)throw Error("请在本机个人模式接收正式数据");
          if(!file)throw Error("请选择主线导出的正式批次 JSON 文件");
          if(file.size>200000)throw Error("正式批次文件超过 200 KB");
          let parsed:unknown;
          try{parsed=JSON.parse(await file.text());}catch{throw Error("正式批次文件不是有效 JSON");}
          const {status,stored,action}=receiveBusinessFormalBatch(s,parsed,Date.now());
          const w=status.series["douyin-windows"],f=status.series["feishu-readback"],e=status.series["eval-2130"];
          const actionNote=action==="conflict"?"同业务键同版本内容冲突，已保留原批次未覆盖":action==="deduped"?"同业务键同版本已入账，幂等跳过":action==="rejected"?"信封未通过规范化，未入账":"";
          ctx.notice(`正式批次${actionNote?actionNote+"；":""}已接收 ${stored} 条：02日报实绩 ${status.summary.countedComplete} 完整 · 抖音窗口已核实 ${w.verified}/${w.expected}（周 ${w.weekly?.verified??0}、单日 ${w.singleDay?.verified??0}）· 飞书回读已核实 ${f.verified} · 21:30评价已核实 ${e.verified}${status.gaps.length?` · ${status.gaps.length} 项转换缺口`:""}`);
          drafts.delete(name);ctx.rerender();return;
        } else if (kind==="preview") {
          if (!file || file.size>1000000) throw Error("请选择 1 MB 内的 UTF-8 CSV 文件");
          const rows=parseMetrics(await file.text(),channel());
          if(rows.some(r=>r.alias==="门店日汇总"||r.alias==="作品日报"))throw Error("该别名由五店日报保留，请使用平台脱敏别名");
          if (file!==el.querySelector<HTMLInputElement>('input[type="file"]')?.files?.[0]) throw Error("文件已变化，请重新核对");
          current();
          preview=newMetrics(data.metrics,rows);
          ctx.notice(preview.length?"核对通过，请检查预览后确认":"已全部导入，无需重复写入");
          ctx.rerender();return;
        } else if (kind==="commit") {
          if (!preview.length || !get("confirmed")) throw Error("请重新核对预览");
          data.metrics.push(...newMetrics(data.metrics,preview));
        } else if (kind==="asset") {
          const title=required("name"),type=required("kind");
          const previous=d.assets.filter(a=>a.name===title&&a.kind===type&&a.group===group);
          const body=required("body");
          const ref=file?await fingerprint(file):undefined;
          if (previous.some(a=>a.body===body&&a.file?.hash===ref?.hash)) throw Error("已存在相同的内容版本");
          data.assets.push({id:crypto.randomUUID(),group,kind:type,name:title,version:previous.length+1,body,at:Date.now(),file:ref});
        } else if (kind==="plan") {
          const asset=required("asset"),order=get("order"),publish=date("publish"),review=date("review");
          const locked=d.assets.find(a=>a.id===asset&&a.group===group);
          if (!locked) throw Error("项目与内容版本不一致");
          if (locked.kind==="评论归类"||locked.body.startsWith("评论归类 · ")) throw Error("评论拟答不是发布稿，授权发布须另走原审批");
          if (order&&(!allowedOrder(s,group,order)||data.plans.some(p=>p.order===order))) throw Error("请核对工单类型、项目和重复关联");
          if (!review || review<=publish) throw Error("复盘时间应晚于计划发布");
          const target=channel();
          assertTopicPlanMatch(locked.body,target.store,target.platform,target.alias);
          if (d.plans.some(p=>p.asset===asset&&sameChannel(p,target)&&p.publish===publish)) throw Error("该渠道已有相同版本和排期");
          data.plans.push({...target,id:crypto.randomUUID(),group,asset,order,goal:required("goal"),owner:label(get("owner")),publish,review,findings:[]});
        } else {
          const plan=d.plans.find(p=>p.id===id);
          if (!plan) throw Error("计划已不可用");
          if (kind==="schedule" && !plan.receipt) {
            const ms=date("publish");
            if (!ms || ms>=plan.review) throw Error("发布应早于复盘");
            plan.publish=ms;
          } else if (kind==="receipt"&&get("confirmed")) {
            registerReceipt(data.plans,plan,{post:required("post"),evidence:label(get("evidence")),excerpt:required("excerpt"),actual:date("actual"),checked:Date.now()});
          } else if (kind==="finding") {
            const rows=matching(d,plan),m=rows[0],base=m&&baseline(rows,m);
            const action=required("action"),next=date("next");
            assertTopicReviewClose(plan,d.assets.find(a=>a.id===plan.asset)?.body,action);
            if (action!=="补查" && (!m||!base||m.definition!==base.definition||rate(m)===null||rate(base)===null||m.day<previousDay(previousDay(businessDay(Date.now()))))) throw Error("缺少近期可比数据，请先记录补查");
            if ((action==="补查"||next)&&next<=Date.now()) throw Error("请设置未来的补查时间");
            const comparison=intentEvidence(d,plan,m,get);
            const evidence=[m,base].map(x=>x?proof(x):"暂无数据").concat(comparison||"到店意向未核实，互动变化不能归因为实际到店").join(" / ");
            plan.findings.push({at:Date.now(),action,conclusion:required("conclusion"),next,evidence});
          } else throw Error("操作无效");
        }
        try {
          backupPending=!saveLedger(current(),key,data);
        } catch(saveError) {
          if(kind==="cloudEnvironments")throw Error("后端已受理但本机环境镜像保存失败；请重新打开页面核对后端清单，不自动覆盖");
          throw saveError;
        }
        if(kind==="confirmRecords"){recordPreview=[];recordStore="";}
        if(kind==="confirmLiveAdsMoney"){moneyPreview=[];}
        if(kind==="confirmSocial"){socialPreview=[];socialLimit=12;socialFilter="";}
        if(kind==="confirmWorkComments"){workCommentPreview={added:[],updated:[]};}
        if(kind==="confirmMobileCompetitor"){mobileCompetitorPreview=null;}
        if(kind==="confirmRankSamples"){rankPreview=[];}
        if (kind==="commit") {preview=[];drafts.delete("preview"); filter={store:"",channel:"",from:"",to:"",limit:25}; visualScope={store:"",platform:"",metric:"views",window:"7",from:"",to:""};}
        drafts.delete(name);ctx.notice(backupPending?backupWarning:kind==="topic"?"草稿已保存到内容资产，可在营销策划选择该版本":"已保存并回读本机记录");ctx.rerender();
      } catch(e) {error(e);}
      finally { delete el.dataset.busy; }
    };
  });
  root.querySelectorAll<HTMLButtonElement>("[data-biz-copy]").forEach(button=>button.onclick=()=>{
    try {
      const s=current();
      const a=relevant(s,readLedger(s)).assets.find(a=>a.id===button.dataset.bizCopy);
      const target=root.querySelector<HTMLFormElement>('form[data-biz-form="asset"]');
      if (!a||!target) return;
      if (target.querySelector<HTMLTextAreaElement>("textarea")?.value && !window.confirm("替换编辑区的未保存内容？")) return;
      target.reset();
      const values=new Map([["name",a.name],["kind",a.kind],["group",a.group],["body",a.body]]);
      drafts.set("asset",values);restore(target,values);target.querySelector("textarea")?.focus();
    } catch(e) {error(e);}
  });
  root.querySelectorAll<HTMLButtonElement>("[data-visual-think]").forEach(btn=>btn.onclick=()=>{
    try{
      const s=current(),d=readLedger(s);
      if(!teamGate(s).canAdmin||!teamGate(s).canWrite||d.revision!==Number(root.dataset.bizRev))throw Error("请刷新后核对经营视图");
      const topic=btn.dataset.topic||"经营覆盖与增长动作复核";
      const evidence=btn.dataset.evidence||"";
      if(!evidence||!safeExcerpt({title:topic,body:evidence,origin:"运营可视化"}))throw Error("请先核对证据中的敏感内容或操作指令");
      window.dispatchEvent(new CustomEvent("prism:think",{detail:{topic,evidence}}));
    }catch(e){error(e);}
  });
  root.querySelectorAll<HTMLButtonElement>("[data-competitor-think]").forEach(btn=>btn.onclick=()=>{
    try{
      const s=current(),d=readLedger(s);
      if(!teamGate(s).canAdmin||!teamGate(s).canWrite||d.revision!==Number(root.dataset.bizRev))throw Error("请刷新后核对竞品样本");
      const row=competitorTopicHandoff(d.competitorSamples??[],d.competitorReviews??[]).rows
        .find(item=>item.sampleIndex===Number(btn.dataset.competitorThink));
      if(!row)throw Error("样本尚未通过 03 同店复核，不能交 01/04 选题");
      if(!safeExcerpt({title:row.title,body:row.evidence,origin:"05真机竞品"}))throw Error("请先核对摘录中的敏感内容或操作指令");
      window.dispatchEvent(new CustomEvent("prism:think",{detail:{topic:row.title,evidence:row.evidence+" ｜ 交接对象：01/04"}}));
    }catch(e){error(e);}
  });
  root.querySelectorAll<HTMLButtonElement>("[data-social-think]").forEach(btn=>btn.onclick=()=>{
    try{
      const s=current(),d=readLedger(s);
      if(!teamGate(s).canAdmin||!teamGate(s).canWrite||d.revision!==Number(root.dataset.bizRev))throw Error("请刷新后核对作品");
      const item=analyzeSocial(d.social??[])[Number(btn.dataset.socialThink)];
      if(!item)throw Error("作品已变更");
      const topic=item.r.platform+"选题 · "+item.r.topic;
      const evidence=item.evidence+" 公开或授权标题摘录 "+JSON.stringify(item.r.title);
      if(!safeExcerpt({title:topic,body:evidence,origin:"竞品观察"}))throw Error("请先核对摘录中的敏感内容或操作指令");
      window.dispatchEvent(new CustomEvent("prism:think",{detail:{topic,evidence}}));
    }catch(e){error(e);}
  });
  const discard=root.querySelector<HTMLButtonElement>("[data-record-clear]");
  if(discard)discard.onclick=()=>{recordPreview=[];drafts.delete("confirmRecords");ctx.rerender();};
  const cancel=root.querySelector<HTMLButtonElement>("[data-social-clear]");
  if(cancel)cancel.onclick=()=>{socialPreview=[];drafts.delete("confirmSocial");ctx.rerender();};
  const rankCancel=root.querySelector<HTMLButtonElement>("[data-rank-clear]");
  if(rankCancel)rankCancel.onclick=()=>{rankPreview=[];drafts.delete("confirmRankSamples");ctx.rerender();};
  const show=root.querySelector<HTMLButtonElement>("[data-social-more]");
  if(show)show.onclick=()=>{socialLimit+=12;ctx.rerender();};
  const clear=root.querySelector<HTMLButtonElement>("[data-biz-clear]");
  if (clear) clear.onclick=()=>{preview=[];drafts.delete("commit");ctx.rerender();};
  // M3-D24:壳交互事件——空间/栏目/分店/平台/主题/动效/侧栏,切换后 rerender 且状态守恒
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-space]").forEach(btn=>btn.onclick=()=>{
    m3State.space=btn.dataset.m3Space as M3Space;
    if(m3State.space!=="PARTYKING")m3State.branch="双店概览";
    // R2:切换品牌先规范化平台再渲染——按新空间真实覆盖重置,不沿用旧平台
    try{
      const s=current(),d=readLedger(s);
      const opts=m3PlatformOptions({ledger:d,space:m3State.space,branch:m3State.branch,cloudFacts:cloudHostState().projection?.facts??[]});
      m3State.platform=opts.includes("双平台")?"双平台":opts[0]??"";
    }catch{/* 规范化失败保留默认,渲染层空态兜底 */}
    ctx.rerender();
  });
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-column]").forEach(btn=>btn.onclick=()=>{
    m3State.column=btn.dataset.m3Column as M3Column;
    ctx.rerender();
  });
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-branch]").forEach(btn=>btn.onclick=()=>{
    m3State.branch=btn.dataset.m3Branch as M3Branch;
    ctx.rerender();
  });
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-platform]").forEach(btn=>btn.onclick=()=>{
    m3State.platform=btn.dataset.m3Platform??m3State.platform;
    ctx.rerender();
  });
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-theme]").forEach(btn=>btn.onclick=()=>{
    m3State.dark=!m3State.dark;
    ctx.rerender();
  });
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-pause]").forEach(btn=>btn.onclick=()=>{
    m3State.paused=!m3State.paused;
    ctx.rerender();
  });
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-menu]").forEach(btn=>btn.onclick=()=>{
    root.querySelector(".m3-shell")?.classList.toggle("m3-open");
  });
  // M4-D24 云端刷新——真实只读外呼,防重入,完成后重渲染;invoke 缺失诚实回显
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-cloud-refresh]").forEach(btn=>btn.onclick=()=>{
    if(btn.disabled)return;
    btn.disabled=true;
    void refreshCloudProjection(typeof tauriInvoke==="function"?(tauriInvoke as (cmd:string,args?:Record<string,unknown>)=>Promise<unknown>):undefined)
      .finally(()=>ctx.rerender());
  });

  // R3:窄屏横滚选中项可达——当前选中栏目滚入视野
  try{
    root.querySelector<HTMLElement>(".m3-tab.on")?.scrollIntoView?.({block:"nearest",inline:"nearest"});
  }catch{/* 旧浏览器无平滑滚动配置不影响功能 */}

  // 搜索弹层:输入即过滤,点击跳转空间/栏目/分店
  const searchPop=root.querySelector<HTMLElement>(".m3-searchpop");
  const searchBox=root.querySelector<HTMLInputElement>("[data-m3-searchbox]");
  const searchResults=root.querySelector<HTMLElement>("[data-m3-search-results]");
  const paintSearch=()=>{
    if(!searchResults)return;
    const hits=m3FindTargets(searchBox?.value??"");
    searchResults.innerHTML=hits.length?hits.map(h=>`<button type="button" data-m3-jump-kind="${h.kind}" data-m3-jump="${h.value}"><span>${h.label}</span><small>${h.kind==="space"?"空间":h.kind==="column"?"栏目":"分店"}</small></button>`).join(""):"<small>未找到匹配项</small>";
    searchResults.querySelectorAll<HTMLButtonElement>("button[data-m3-jump]").forEach(hit=>hit.onclick=()=>{
      const kind=hit.dataset.m3JumpKind,val=hit.dataset.m3Jump??"";
      if(kind==="space"){m3State.space=val as M3Space;if(val!=="PARTYKING")m3State.branch="双店概览";}
      else if(kind==="column")m3State.column=val as M3Column;
      else if(kind==="branch"){m3State.space="PARTYKING";m3State.branch=val as M3Branch;}
      if(searchPop)searchPop.hidden=true;
      ctx.rerender();
    });
  };
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-search]").forEach(btn=>btn.onclick=()=>{
    if(!searchPop)return;
    searchPop.hidden=!searchPop.hidden;
    if(!searchPop.hidden){paintSearch();searchBox?.focus();}
  });
  if(searchBox)searchBox.oninput=()=>paintSearch();
  // R2 弹层基建
  const pop=root.querySelector<HTMLElement>("[data-m3-pop]");
  const popTitle=root.querySelector<HTMLElement>("[data-m3-pop-title]");
  const popBody=root.querySelector<HTMLElement>("[data-m3-pop-body]");
  const openPop=(title:string,html:string)=>{
    if(!pop||!popTitle||!popBody)return;
    popTitle.textContent=title;popBody.innerHTML=html;pop.hidden=false;
  };
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-pop-close]").forEach(btn=>btn.onclick=()=>{if(pop)pop.hidden=true;});
  if(pop)pop.addEventListener("click",(ev)=>{if(ev.target===pop)pop.hidden=true;});
  // 内容分析平台子段
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-contentnet]").forEach(btn=>btn.onclick=()=>{
    m3State.contentNet=btn.dataset.m3Contentnet??"双平台";ctx.rerender();
  });
  // 创作空间栏目
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-creative]").forEach(btn=>btn.onclick=()=>{
    m3State.creativeColumn=btn.dataset.m3Creative;ctx.rerender();
  });
  // 专业空间子栏目
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-protab]").forEach(btn=>btn.onclick=()=>{
    m3State.proTab=btn.dataset.m3Protab;ctx.rerender();
  });
  // 证据回看弹层
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-evidence]").forEach(btn=>btn.onclick=()=>{
    openPop("证据回看",m3EvidencePop({topic:btn.dataset.evidTopic??"",origin:btn.dataset.evidOrigin??"",proof:btn.dataset.evidProof??""}));
  });
  // 01 群聊摘要
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-digest]").forEach(btn=>btn.onclick=()=>{
    try{
      const s=current(),d=readLedger(s);
      const status=operationStatus(s);
      const {people}=mergeVerifiedPeople(status.people??[],status.priorPeople??[],d.cloudVerified??[],d.cloudEnvironments??[]);
      const win=visualWindowArgs(visualScope);
      const visual=operationsVisualModel(d,people,Date.now(),visualCollectionNote(feedStatus),win.days,win.endDay);
      openPop("01 · 群聊摘要",m3DigestContent({ledger:d,visual}));
    }catch{openPop("01 · 群聊摘要","<p class=\"m3-note\">摘要派生失败——回读原始回执。</p>");}
  });
  // 平台栏目:R2 可用面板——结构+覆盖定位,不再仅显隐筛选器
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-columns-panel]").forEach(btn=>btn.onclick=()=>{
    try{
      const s=current(),d=readLedger(s);
      openPop("平台栏目",m3PlatformPanel({ledger:d,space:m3State.space,branch:m3State.branch,platform:m3State.platform}));
    }catch{openPop("平台栏目","<p class=\"m3-note\">面板派生失败。</p>");}
  });
  // 核销明细弹层——只看选中店
  root.querySelectorAll<HTMLButtonElement>("button[data-m3-writeoff]").forEach(btn=>btn.onclick=()=>{
    try{
      const s=current(),d=readLedger(s);
      openPop(m3State.branch==="双店概览"?"核销明细 · 双店":"核销明细 · "+m3State.branch,m3WriteoffDetail({ledger:d,space:m3State.space,branch:m3State.branch}));
    }catch{openPop("核销明细","<p class=\"m3-note\">明细派生失败。</p>");}
  });
  // (旧显隐逻辑由 R2 面板取代——见上)
  const more=root.querySelector<HTMLButtonElement>("[data-biz-more]");
  if (more) more.onclick=()=>{filter.limit+=25;ctx.rerender();};
}
