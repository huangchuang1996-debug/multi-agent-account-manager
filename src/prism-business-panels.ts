import { prismEsc as esc } from "./prism-team";
import { businessDay, stores } from "./prism-business-collector";
import type { Ledger } from "./prism-business-data";
import { adWindow, currentRecords, rankAds, recordFormats, recordHeader, reviewAction, type OpsRecord, type RecordKind } from "./prism-business-records";
import { coverageHistory, coverageText, type Coverage } from "./prism-business-coverage";
import { bindVerifiedMoney, LIVE_ADS_MONEY_FORMAT, LIVE_ADS_MONEY_HEADER, renderLiveAdsDiagnosis, type DiagMoney } from "./prism-live-ads-diagnosis";
import { buildOpsDailySeries } from "./prism-ops-daily-series";

const stamp=(s:string|null)=>s?esc(s.slice(0,16).replace("T"," ")):"暂无";
function channelTable(c:Coverage){
  const rows=[...c.rows].sort((a,b)=>Number(a.status==="完整")-Number(b.status==="完整"));
  return `<div class="biz-scroll" role="region" aria-label="${c.day}渠道缺口" tabindex="0"><table>
    <thead><tr><th>门店与渠道</th><th>状态与原因</th><th>补查人</th><th>最近完整取数</th><th>当日来源</th></tr></thead>
    <tbody>${rows.map(r=>`<tr><th scope="row">${esc(r.store)}<br>${esc(r.platform)} ${r.captured?"":"未收到"}</th>
      <td><b>${r.status}</b> ${esc(r.reason)}</td><td>${r.status==="完整"?"—":r.owner}</td><td>${stamp(r.lastSuccess)}</td>
      <td>${esc([r.source,r.gapSource].filter(Boolean).join(" · ")||"待补")}</td></tr>`).join("")}</tbody></table></div>`;
}
export function coveragePanel(d:Ledger){
  const history=coverageHistory(d);
  const c=history[0];
  const full=history.reduce((sum,r)=>sum+r.complete,0);
  const count=new Set(c.rows.filter(r=>r.status!=="缺报").map(r=>r.store)).size;
  const unconfigured=(d.extraStores??[]).filter(s=>!c.rows.some(r=>r.store===s));
  return `<b>${coverageText(c)}</b>
    <p>已收到指标 ${count} / ${stores.length+(d.extraStores?.length??0)} 店 · 昨日最近取数 ${stamp(c.latestCaptured)}（北京时间）</p>
    ${unconfigured.length?`<p>待配置渠道，暂未计入应到数 · ${unconfigured.map(esc).join("、")}</p>`:""}
    ${channelTable(c)}
    <p>按已配置的门店日汇总统计，日结后曝光、收藏、评论齐全计为完整。作品和缺项说明不抵日报，平台数据待独立核对。</p>
    <details><summary>近七日 · 完整 ${full} / ${c.total*7} 渠道日（${(full*100/(c.total*7)).toFixed(1)}%）</summary>
    <small>按当前渠道清单回看。昨日明细见上表。</small>
    ${history.slice(1).map(day=>`<details><summary>${coverageText(day)}</summary>${channelTable(day)}</details>`).join("")}</details>`;
}
function details(r:OpsRecord){
  switch(r.kind){
    case "缺口":return r.cause;
    case "评价":{
      const {warning,action}=reviewAction(r);
      return [r.stars+" 星",r.issue,r.reply,r.template,warning,action].filter(Boolean).join(" · ");
    }
    default:{
      const captions=r.kind==="投放"?"曝光 点击 访问 订单 核销":r.kind==="商品"?"曝光 访问 详情 领券 下单 核销":"预热曝光 进房人数 平均停留秒 商品点击次数 订单 切片";
      const values=captions.split(" ").map((title,i)=>title+" "+(r.numbers[i]??"—")).join(" · ");
      if(r.kind==="投放")return r.account+" · "+(r.verified?"归属已核":"归属待核")+" · 最近实投 "+(r.lastActive||"未知")+" · "+r.state+" · "+values;
      if(r.kind==="商品")return [r.state,r.expires?"有效至 "+r.expires+(r.expires<businessDay(Date.now())?"（已过期）":""):"有效期待核",
        r.checked?"限制已核":"限制待核",r.booking,r.unit,values].join(" · ");
      return r.state+" · "+values;
    }
  }
}
function recordItem(r:OpsRecord){
  return `<article><b>${esc([r.store,r.platform,r.day,r.kind,r.id].join(" · "))}</b>
    <p>${esc(details(r))}</p><small>取数 ${stamp(r.captured)} · 凭证 ${esc(r.proof)} · ${r.message?"02 旁聊 "+esc(r.message.slice(0,8)):"人工回录"}</small></article>`;
}
export function allowedKinds(tab:string):RecordKind[]{
  return tab==="reviews"?["评价"]:tab==="ads"?["投放","商品","直播"]:["缺口","商品","直播"];
}
export function recordsPanel(d:Ledger,tab:string,write:boolean,preview:OpsRecord[],store:string,moneyPreview:DiagMoney[]=[]){
  const kinds=allowedKinds(tab);
  const roster=[...stores,...d.extraStores??[]];
  const visible=currentRecords(d.records??[]).filter(r=>roster.includes(r.store)&&kinds.includes(r.kind)&&(!store||r.store===store));
  const pending=preview.filter(r=>kinds.includes(r.kind));
  const today=businessDay(Date.now());
  const ads=rankAds(visible.filter(r=>r.kind==="投放"),today);
  const reviews=visible.filter(r=>r.kind==="评价");
  const issues=reviews.filter(r=>reviewAction(r).warning);
  const section=(kind:RecordKind)=>{
    if(kind==="投放")return `<h4>近四个月实投账户 · ${adWindow(today)} 至 ${today}</h4>
      <p>按同店同平台分组，归属已核且有实际投放日期的账户优先，再按最近实投日和在投状态排序。归属待核时暂停选户。</p>
      ${ads.map(a=>`<details open><summary>${esc([a.store,a.platform,a.account].join(" · "))} · ${a.eligible?"优先核对":!a.verified?"归属待核":a.windowState==="unknown"?"实投时间未定位":"无近期实投依据"} · ${a.active?"有在投计划":"未见在投计划"}</summary>
      ${a.group.map(recordItem).join("")}</details>`).join("")||"暂无投放回执，无法判断是否投放。" }`;
    if(kind==="评价")return `<p>已记录 ${reviews.length} 条 · 待复核 ${issues.length} 条。高星评价也检查等位、服务与出品问题，关键词提示需人工复核。仅确认无模板后方可拟稿。</p>
      ${[...issues,...reviews.filter(r=>!reviewAction(r).warning)].map(recordItem).join("")||"暂无评价回执，请核对平台回复和模板状态。" }`;
    const rows=visible.filter(r=>r.kind===kind);
    return `<details ${rows.length?"open":""}><summary>${kind==="直播"?"抖音直播":kind==="商品"?"商品转化":"缺报原因"} · ${rows.length} 条</summary>
      ${rows.map(recordItem).join("")||"暂无已核回执"}</details>`;
  };
  return `<section class="pr-card"><h3>${tab==="reviews"?"顾客评价":tab==="ads"?"投放与转化":"运营记录"}</h3>
    <p>本机只读回执 · 不连接平台、不回复、不调整计划。缺数显示 —，仅按同店、同渠道与编号回看。</p>
    <form data-biz-form="recordFilter"><label>查看门店<select name="store"><option value="">所有门店</option>
    ${roster.map(s=>`<option ${store===s?"selected":""} value="${esc(s)}">${esc(s)}</option>`).join("")}</select></label>
    <button class="pr-btn ghost" type="submit">筛选记录</button></form>
    ${kinds.includes("投放")||kinds.includes("直播")?(()=>{
      const source=(d.records??[]).filter(r=>roster.includes(r.store));
      const bound=bindVerifiedMoney(source,[...(d.liveAdsMoney??[]),...moneyPreview]);
      const today=businessDay(Date.now());
      const dailySeries=buildOpsDailySeries(source,today);
      const metrics=(d.metrics??[]).filter(m=>roster.includes(m.store)).map(m=>({store:m.store,platform:m.platform,day:m.day,views:m.views,saves:m.saves,comments:m.comments,coverage:m.coverage,captured:m.captured}));
      return renderLiveAdsDiagnosis(source,store,Date.now(),bound.accepted,{metrics,dailySeries})+
        `<details ${bound.rejected.length?"open":""}><summary>金额未接入 ${bound.rejected.length} 条</summary>
        ${bound.rejected.map(x=>`<p>${esc([x.store,x.platform,x.account,x.id,x.reason,x.proof].filter(Boolean).join(" · "))}</p>`).join("")||"<p>无未接入金额。</p>"}</details>`+
        (!write?"":`<details ${moneyPreview.length?"open":""}><summary>补录已核金额 · 预览后保存</summary>
        <p>共享投放/直播回执不含金额。此处只收已核消耗、余额、成交额、核销额，缺项留空，不填 0。账号须与已核回执一致。PARTYKING 共用汇总与待核账号不接入分店诊断。不改预算。</p>
        <code>${LIVE_ADS_MONEY_HEADER}<br>${LIVE_ADS_MONEY_FORMAT}</code>
        <form data-biz-form="liveAdsMoney"><label class="biz-wide">已核金额<textarea name="money" rows="3" maxlength="64000" required></textarea></label>
          <button class="pr-btn ghost" type="submit">检查金额</button></form>
        ${moneyPreview.length?`<h4>待接入金额 ${moneyPreview.length} 条</h4>
          <form data-biz-form="confirmLiveAdsMoney"><label><input type="checkbox" name="confirmed" required>已核对账号、原件及金额口径</label>
          <button class="pr-btn ghost" type="submit">保存金额</button></form>`:""}</details>`);
    })():""}
    ${kinds.map(section).join("")}
    ${!write?"":`<details ${pending.length?"open":""}><summary>补录授权回执 · 预览后保存</summary>
      <p>首行填对应回执名。其余每行以门店,平台,业务日期,取数时间,凭证编号开头，后接以下字段。限抖音来客、美团经营宝，日期 YYYY-MM-DD，时间 YYYY-MM-DDTHH:mm:ss+08:00。仅填脱敏别名及摘要，不填原文、联系方式或财务数据。</p>
      ${kinds.map(k=>`<code>${recordHeader(k)}<br>门店,平台,业务日期,取数时间,凭证编号,${recordFormats[k]}</code>`).join("")}
      <form data-biz-form="records"><label class="biz-wide">脱敏回执<textarea name="records" rows="4" maxlength="64000" required></textarea></label>
        <button class="pr-btn ghost" type="submit">检查回执</button></form>
      ${pending.length?`<h4>待新增 ${pending.length} 条</h4><div class="biz-scroll">${pending.map(recordItem).join("")}</div>
        <form data-biz-form="confirmRecords"><label><input type="checkbox" name="confirmed" required>已核对门店、授权及脱敏</label>
        <button class="pr-btn ghost" type="submit">保存回执</button><button class="pr-btn ghost" type="button" data-record-clear>放弃预览</button></form>`:""}</details>`}
    </section>`;
}
