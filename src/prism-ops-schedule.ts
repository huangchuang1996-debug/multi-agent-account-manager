import type { PrismUiCtx } from "./prism-ui";
import { ledgerKey } from "./prism-business-data";
import { teamGate } from "./prism-team";
import { consumeOpsReportStatus } from "./prism-ops-report-d02";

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
  takeovers?:{storeId:string;platform?:string;capability:string;loginGroup?:string;executor:string;generation:number;status:string;submissionUnknown?:boolean;inFlightTask?:string}[];
  eveningReport?:{generatedAt:number;revisedAt:number;revisions:number;missingStores:number;text:string;businessDay?:string;collectedAt?:string;tradeDay?:string;sourceVersion?:string};
  historicalRows?:string[];
  submittedKeys?:string[];
  actualParallelism?:number;
  coverage?:string;
  coverageRisk?:string[];
};

export function bindOpsSchedule(ctx:PrismUiCtx) {
  const node=document.querySelector<HTMLElement>("[data-ops-schedule]");
  const state=ctx.getState();
  if (!node || !state || teamGate(state).teamMode || !teamGate(state).canAdmin) return;
  const key=ledgerKey(state);
  node.className="biz-daily";
  node.innerHTML='<span role="status">核对 02 六店巡检…</span><button type="button" class="pr-btn ghost" disabled>查看巡检状态</button><small>仅固定模板只读任务。每 10 分钟排队六店检查；当前云端串行时显式显示等待，不把已发送当已实收。21:30 评价只拟稿。</small>';
  const button=node.querySelector("button")!;
  const split=document.createElement("button");
  split.type="button";
  split.className="pr-btn ghost";
  split.textContent="启用分店巡检 · 10分钟";
  split.hidden=true;
  split.title="02 苏杭汇与 PARTYKING 两店 · 07 江南公社 · 08 海屿季 · 09 芝小官，仅使用各自已登录的环境";
  node.appendChild(split);
  const hint=node.querySelector("span")!;
  const panel:HTMLElement=node;
  const current=()=>{
    const s=ctx.getState();
    return s && node.isConnected && ledgerKey(s)===key && teamGate(s).canAdmin && !teamGate(s).teamMode;
  };
  async function change(action:"status"|"enable_split"|"enable"|"disable"){
    if(!current())return;
    button.disabled=true; split.disabled=true;
    try{
      const r=await ctx.invoke<OpsStatus>("prism_ops_report",{action});
      if(!current())return;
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
      split.hidden=!!r.enabled || !!r.splitSeats;
      split.onclick=()=>{if(window.confirm(split.title+"。将立即开始只读巡检，确认已交接旧任务？"))void change("enable_split")};
      hint.textContent=[r.splitSeats?split.title:"",r.summary,counts,clockText,histText,r.coverage,risk,parked,takeover].filter(Boolean).join(" ｜ ");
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
    }catch(error){
      if(!current())return;
      hint.textContent=typeof error==="string"?error:"未能核对 02 六店巡检状态；不会补发或臆测实收。";
      button.textContent="重新检查";
      button.onclick=()=>void change("status");
    }finally{button.disabled=false;split.disabled=false}
  }
  void change("status");
}
