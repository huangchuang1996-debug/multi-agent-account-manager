import { type FeedCache, manualSource, parseDailyReceipt, stores, storeOnly, syncDailyReceipts } from "./prism-business-feed";
import type { ManagerSnapshot } from "./types";
import type { PrismUiCtx } from "./prism-ui";
import { teamGate, prismEsc as esc } from "./prism-team";
import { managedOrder, statusName } from "./prism-plan";
import { shelf, workingView } from "./prism-portfolio";
import { businessView } from "./prism-memory";
import {
  businessDay, channelKey, header, isSensitive, label, latest, ledgerKey, newMetrics, observation,
  parseMetrics, previousDay, rate, readLedger, registerReceipt, sameChannel, saveLedger,
  type Campaign, type Ledger, type Metric, type Channel, type Asset,
} from "./prism-business-data";

let feedStatus="";
let feedCache:FeedCache={};
const scopeName=(m:Metric)=>storeOnly(m)?"门店合计":"#"+m.post;
function dailyPanel(s:ManagerSnapshot,d:Ledger) {
  if (!teamGate(s).canAdmin) return "";
  const source=latest(d.metrics.filter(m=>m.daily));
  const day=previousDay(businessDay(Date.now()));
  const measured=(m:Metric)=>m.views!==null||m.saves!==null||m.comments!==null;
  const count=new Set(source.filter(m=>m.day===day&&measured(m)).map(m=>m.store)).size;
  const status=stores.map(store=>{
    const rows=source.filter(m=>m.store===store && m.day<=day);
    const expected=store==="PARTYKING"?["抖音来客"]:["抖音来客","美团经营宝"];
    const columns=[...new Set([...expected,...rows.map(m=>m.platform)])].map(platform=>{
      const records=rows.filter(m=>m.platform===platform);
      const current=records.filter(m=>m.day===day);
      const last=records.find(measured);
      const status=current.some(measured)?current.every(m=>m.coverage==="完整")?"已报":"部分":
        current.length?"未提供指标":last?"最近 "+last.day+" · 待补":"未收到";
      return esc(platform)+" "+esc(status);
    });
    return `<li><b>${esc(store)}</b> · ${columns.join("　")}</li>`;
  }).join("");
  return card("五店日报",`<p>${day} · 已收到指标 ${count} / 5 店 · 仅为来源回报，未独立核对平台。</p>
    ${teamGate(s).teamMode?"":`<div class="biz-daily"><span role="status" data-daily-status>检查本机日报…</span>
      <button class="pr-btn ghost" type="button" data-daily-toggle disabled>定时取数</button></div>`}
    <details><summary>查看各店与接入方式</summary>
    <ul>${status}</ul>
    <p data-biz-feed-state>${esc(feedStatus)}</p>
    <p>个人模式下，自动接收 01 在折光独立日报旁聊完成的回执。定时取数须先在 01 独立旁聊完成第一轮，再启用。应用运行且网络可用时每日北京时间 09:30 查前一日，休眠后当日补查，提交状态不明不重发。门店合计与作品分开记录，缺项留空。补录时请仅粘贴脱敏后的数值回执。</p>
    <p>首行“五店日报回执 V1”，其余行按英文逗号分隔，依次为门店、平台、业务日期、取数时间、门店或作品、作品编号、有效曝光、收藏次数、评论次数。门店合计不填作品编号，时间采用北京时间。</p>
    ${form("daily",'<label class="biz-wide">回执正文<textarea name="daily" required rows="4" maxlength="64000" spellcheck="false"></textarea></label>',"预览补录")}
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
export function businessHighlights(state:ManagerSnapshot):string[] {
  try {
    const d=relevant(businessView(state),readLedger(state));
    const rows=latest(d.metrics);
    const now=Date.now();
    const due=d.plans.filter(p=>{const t=p.findings.at(-1)?.next??p.review; return t && t<=now;});
    const stores=new Set<string>(),lines:string[]=[];
    if (due.length) lines.push(`${due.length} 项经营复盘到期 · ${due[0].store} · ${due[0].goal}`);
    for (const m of rows) {
      if (stores.has(m.store) || stores.size>=5) continue;
      stores.add(m.store);
      lines.push(`${channelName(m)} · ${m.day} ${scopeName(m)} · 收藏率 ${pct(rate(m))} · ${observation(m,baseline(rows,m))} · 取数 ${m.captured}`);
    }
    return lines;
  } catch {return ["本机经营数据读取失败，请检查运营中心"]; }
}
function baseline(rows:Metric[],m:Metric) {
  return rows.find(x=>sameChannel(x,m)&&x.day===previousDay(m.day)&&x.post===m.post);
}
let session="";
let filter={store:"",channel:"",from:"",to:"",limit:25};
let preview:Metric[]=[];
const drafts=new Map<string,Map<string,string>>();
function resetScope(key:string) {
  if (key===session) return;
  session=key; feedStatus=""; feedCache={}; drafts.clear(); preview=[]; filter={store:"",channel:"",from:"",to:"",limit:25};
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
  const importer=write?card("导入本机日报",`<details ${preview.length||!rows.length?"open":""}><summary>选择已授权的单店、单平台 CSV</summary>
    <p>每个作品每天一行，按北京时间自然日统计增量。仅用脱敏别名和可回查的报表编号，不含财务、顾客或登录资料。复制下列表头，按 UTF-8 保存。</p>
    <code>${header}</code>
    <p>业务日期 YYYY-MM-DD，时区 Asia/Shanghai，取数时间 YYYY-MM-DDTHH:mm:ss+08:00。完整性填完整、部分、未知或不适用。缺数留空。</p>
    ${form("preview",channelFields+'<label>日报文件<input type="file" name="file" accept=".csv,text/csv" required></label>',"核对文件")}
    ${preview.length?`<h4>${preview[0].source===manualSource?"五店人工回录":esc(channelName(preview[0]))} · 待新增 ${preview.length} 行</h4>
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
      ${write?form("finding:"+p.id,select("action","下一步",["补查","维持","调整","停止"].map(x=>[x,x]))+field("conclusion","观察结论或缺口")+field("next","补查时间","datetime-local",false),"记录复盘"):""}`:""}`);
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
export function renderBusiness(s:ManagerSnapshot,tab:string) {
  const key=ledgerKey(s);
  resetScope(key);
  if (!key) return card("本机业务记录","请登录后查看。");
  try {
    const d=relevant(s,readLedger(s)),write=teamGate(s).canWrite;
    const body=tab==="assets"?assets(s,d,write):
      (tab==="overview"||tab==="review"?dailyPanel(s,d)+renderMetrics(d,write):"")+(tab!=="overview"?renderPlans(s,d,tab,write):"");
    return `<div class="pr-biz" data-biz-rev="${d.revision}"><small>仅存本机当前身份 · 不共享、不派发 · 请勿填写凭据或个人信息</small>${body}</div>`;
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
  if (active && !preview.length) {
    try {
      const run=syncDailyReceipts(active, Date.now(), root?undefined:feedCache);
      feedStatus=run.reason || [run.pending?run.pending+" 份等待回执":"",run.rejected?run.rejected+" 份未通过格式或来源核对":"",run.pending||run.rejected?"":"等待新的独立日报"].filter(Boolean).join(" · ");
      if(run.added>0 && root) {
        // Rebuild only this page. Never interrupt a conversation or re-send its input.
        queueMicrotask(()=>{if(root.isConnected && session===ledgerKey(active))ctx.rerender()});
        return;
      }
    } catch {feedStatus="自动接入失败，请核对本机存储。"}
    const note=root?.querySelector("[data-biz-feed-state]");
    if(note)note.textContent=feedStatus;
  }
  if (!root) return;
  const key=session;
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
      if(name!=="daily")drafts.set(name,inputValues(el));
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
        if (kind==="verify") {
          if (!file) throw Error("请重选文件");
          const actual=await fingerprint(file);
          current();
          ctx.notice(d.assets.find(a=>a.id===id)?.file?.hash===actual.hash?"文件与锁定版本一致":"文件与锁定版本不符");
          return;
        }
        if (!teamGate(s).canWrite) throw Error("当前身份只读");
        if (kind==="daily") {
          if(!teamGate(s).canAdmin)throw Error("仅管理员可补录日报");
          preview=newMetrics(data.metrics,parseDailyReceipt(get("daily")));
          ctx.notice(preview.length?"回执通过格式核对，请确认导入":"已全部导入，无需重复写入");
          ctx.rerender();return;
        }
        if (kind==="preview") {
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
          if (!d.assets.some(a=>a.id===asset&&a.group===group)) throw Error("项目与内容版本不一致");
          if (order&&(!allowedOrder(s,group,order)||data.plans.some(p=>p.order===order))) throw Error("请核对工单类型、项目和重复关联");
          if (!review || review<=publish) throw Error("复盘时间应晚于计划发布");
          const target=channel();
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
            if (action!=="补查" && (!m||!base||m.definition!==base.definition||rate(m)===null||rate(base)===null||m.day<previousDay(previousDay(businessDay(Date.now()))))) throw Error("缺少近期可比数据，请先记录补查");
            if ((action==="补查"||next)&&next<=Date.now()) throw Error("请设置未来的补查时间");
            const evidence=[m,base].map(x=>x?proof(x):"暂无数据").join(" / ");
            plan.findings.push({at:Date.now(),action,conclusion:required("conclusion"),next,evidence});
          } else throw Error("操作无效");
        }
        saveLedger(current(),key,data);
        if (kind==="commit") {preview=[];drafts.delete("preview"); filter={store:"",channel:"",from:"",to:"",limit:25};}
        drafts.delete(name);ctx.notice("已保存并回读本机记录");ctx.rerender();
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
  const clear=root.querySelector<HTMLButtonElement>("[data-biz-clear]");
  if (clear) clear.onclick=()=>{preview=[];drafts.delete("commit");ctx.rerender();};
  const more=root.querySelector<HTMLButtonElement>("[data-biz-more]");
  if (more) more.onclick=()=>{filter.limit+=25;ctx.rerender();};
}
