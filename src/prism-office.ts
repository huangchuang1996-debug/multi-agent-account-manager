import { sidePanel } from "./prism-side";
import { bindRecovery, recoveryPanel, saveWithRecovery } from "./prism-recovery-panel";
import { ledgerKey } from "./prism-business-data";
import type { ManagerSnapshot } from "./types";
import type { PrismUiCtx } from "./prism-ui";
import { prismEsc as esc, teamGate, isSnapshotLike, effectivePrismMembers, memberRoleId, accountKeyId } from "./prism-team";
import { businessView, safeExcerpt } from "./prism-memory";
import { projectStorageKey, workingView } from "./prism-portfolio";
import { discuss, duties, discussionPreview, references, startAgenda, decisionArgs, type Agenda } from "./prism-council";
import { renderDecisions, waiting } from "./prism-decisions";
import { claimBrief, claimGroups, claimRoute, isClaimTask, matchingDecision, unresolved } from "./prism-claims";
import { claimAvailability, claimCandidates } from "./prism-cycle";
import { checkClaims, claimTarget, dispatchClaims } from "./prism-claim-batch";
import { renderMuseInterconnectPanel, bindMuseInterconnectEvents } from "./prism-muse-interconnect";

type Desk = {
  key:string; items:Agenda[]; current:Agenda; mode:string; follow:string;
  pending?:symbol; saving?:boolean; error?:string; expected:number; before:number;
};
let desk:Desk|undefined;
const projects=(s:ManagerSnapshot)=>workingView(businessView(s)).groupChats.filter(g=>
  /^\s*\[prism-auto-team-protocol v1\]\s*$/m.test(g.sharedContext||"") &&
  !/^\s*\[prism-auto-team:paused\]/m.test(g.sharedContext||""));
const officeKey=(s:ManagerSnapshot,owner:string)=>"prism-office-v1:"+JSON.stringify([s.localDeviceId,owner]);
const practiceProject = "local:practice";
const practice = (a:Agenda)=>a.project===practiceProject;
const restored=(a:Agenda)=>"recovered" in a && a.recovered===true;
function open(s:ManagerSnapshot,owner:string){
  const key=officeKey(s,owner);
  if(desk?.key===key)return desk;
  let items:Agenda[]=[];
  try{
    const rows=JSON.parse(localStorage.getItem(key)||"[]");
    const allowed=new Set(projects(s).map(g=>g.id));
    if(Array.isArray(rows))items=rows.filter(a=>a && typeof a.id==="string" && typeof a.topic==="string" &&
      typeof a.evidence==="string" && typeof a.proposal==="string" && Array.isArray(a.turns) &&
      a.turns.every((t:any)=>typeof t?.speaker==="string" && typeof t.text==="string") &&
      (!a.tasks || Array.isArray(a.tasks) && a.tasks.every(isClaimTask)) &&
      (!a.project || allowed.has(a.project))).slice(0,24);
  }catch{ /* Local history is optional. */ }
  return desk={key,items,current:items[0]??startAgenda("",""),mode:"smart",follow:"",expected:0,before:0};
}
function remember(d:Desk,required=false){
  const a=d.current;
  if(restored(a)||practice(a))return;
  if(!a.topic || !safeExcerpt({title:a.topic,body:a.evidence+"\n"+a.proposal,origin:"本机"})){
    if(required)throw Error("请清理议题中的敏感信息");
    return;
  }
  d.items=[a,...d.items.filter(x=>x.id!==a.id)].slice(0,24);
  try{
    const value=JSON.stringify(d.items);
    if(!saveWithRecovery(d.key,value))d.error="议题已保存，恢复副本未更新，请在连接中心核对";
  }catch{
    if(required)throw Error("不能在本机保存派单进度，已停止后续操作");
    d.error="本机存储异常，讨论仅在当前窗口保留，请在连接中心核对副本";
  }
}
export function acceptTopic(s:ManagerSnapshot,owner:string,data:unknown){
  if(!teamGate(s).canAdmin || !data || typeof data!=="object")return false;
  const t=data as Record<string,unknown>;
  if(typeof t.topic!=="string" || typeof t.evidence!=="string")return false;
  const d=open(s,owner);
  if(d.pending||d.saving)return false;
  if(d.current.topic)remember(d);
  d.current=startAgenda(t.topic,t.evidence);
  d.follow="";d.error="";d.mode="smart";
  return true;
}
const option=(id:string,name:string,sel:string)=>`<option value="${esc(id)}" ${id===sel?"selected":""}>${esc(name)}</option>`;
const button=(action:string,name:string,disabled=false,primary=false)=>`<button type="button" class="pr-btn ${primary?"primary":"ghost"}" data-office-action="${esc(action)}" ${disabled?"disabled":""}>${esc(name)}</button>`;
function previewText(p:ReturnType<typeof discussionPreview>){
  return [p.missing.length?"待补充 · "+p.missing.join("、"):"已备齐讨论材料",p.hint,
    p.selected.length?"本轮 · "+p.rounds.map(round=>round.map(r=>r.label.split(" · ")[0]).join("、")).join(" → "):""].filter(Boolean).join("　");
}

function claimPanel(s:ManagerSnapshot,a:Agenda){
  const tasks=claimGroups(s,a);
  if(!tasks.length)return "";
  const ids=new Set(tasks.map(t=>t.decision).filter(Boolean));
  const linked=s.decisions?.filter(r=>ids.has(r.id) && r.groupId===a.project && r.brief.area==="智库")??[];
  const candidates=claimCandidates(s,a.project);
  const audit=effectivePrismMembers(s).find(m=>memberRoleId(m)==="audit")?.account;
  const reviewer=audit?accountKeyId(audit):candidates.find(c=>/独立主审|主审/.test(c.label))?.k??"";
  let eligible=0;
  const rows=tasks.map((t,i)=>{
    const record=linked.find(r=>r.id===t.decision);
    let problem="", executor=record?.cycle?.executorLabel||"";
    const unknown=t.submitting || !!record && unresolved(s,record);
    if(!record?.cycle){
      try{
        const target=claimTarget(s,a,t);
        executor=target.executor?.label||"";
        problem=claimAvailability(s,target.args);
      }catch(e){problem=e instanceof Error?e.message:"请核对交付物";}
    }
    const selectable=!problem && !unknown && (!t.decision || !!record&&!record.history.length&&!record.cycle);
    if(selectable)eligible++;
    const status=unknown?"结果待核对 · 仅可刷新":record?.cycle?
      ({executing:"已派单 · 待回执",observing:"观察中",reviewing:"独立复盘中",reviewed:"复盘已回",blocked:"跟踪受阻",needs_evidence:"待补证",stopped:"已停止"})[record.cycle.phase]:
      record?(waiting(record)?"待拍板":"已处理"):t.decision?"未读回，请核对":"未提报";
    return `<article class="po-claim">
      <div><label>${selectable?`<input type="checkbox" data-claim-index="${i}"> `:""}<b>${esc(t.labels.join("、"))}</b></label>${t.members.length>1?" · 同账号合并":""}
        <p>${esc(t.deliverable)}</p><small>执行 · ${esc(executor||"待核对")}${record?.cycle?"　复核 · "+esc(record.cycle.reviewerLabel):""}</small>
        ${problem?`<p class="pc-warning">${esc(problem)}</p>`:""}</div>
      <span class="pr-count-badge">${status}</span>
      ${!t.decision&&!unknown?button("task/"+i,"仅提报此项",!!problem):""}
      ${record?.cycle?.review?`<p>复盘回执　${esc(record.cycle.review)}</p>`:""}
    </article>`;
  }).join("");
  const project=s.groupChats.find(g=>g.id===a.project)?.name||"";
  const metric=a.topic.match(/核销率|点击率|完播率|转化率|收藏率|订单量|成交额/)?.[0]||"";
  return `<section class="pr-card po-claims"><h2 class="pr-h2">认领子任务 · ${tasks.length} 项</h2>
    <small>仅向「${esc(project)}」项目群分派勾选的交付物。同账号合并，只读分析和草稿，不发布、不投放、不改价。会调用执行和复核账号，可能消耗额度。首项提报后锁定整案。</small>
    ${rows}
    ${eligible?`<div class="po-row po-batch">
      <label>独立复核人<select class="pr-input" data-batch="reviewer">${option("","请选择独立复核人",reviewer)}${candidates.map(c=>option(c.k,c.label,reviewer)).join("")}</select></label>
      <label>跟踪指标<input class="pr-input" data-batch="metric" value="${esc(metric)}" maxlength="100" placeholder="如 点击率"></label>
      <label>观察期（小时）<input class="pr-input" data-batch="hours" type="number" value="24" min="1" max="720"></label>
      ${button("batch","批准并派单 · 0 项",true,true)}</div>`:""}
    ${a.tasks?.length?button("check","只读刷新回执"):""}</section>${linked.length?renderDecisions({...s,decisions:linked},"prism-home"):""}`;
}

export function officePage(s:ManagerSnapshot,owner:string){
  if(!teamGate(s).canAdmin)return "";
  const d=open(s,owner), a=d.current, roster=duties(s), busy=!!d.pending||!!d.saving;
  const submitted=restored(a) || !!a.decision || !!a.tasks?.length;
  const frozen=busy || submitted;
  const groups=projects(s);
  if(a.project && !practice(a) && !groups.some(g=>g.id===a.project)){
    desk=undefined;
    return officePage(s,owner);
  }
  const preview=discussionPreview(roster,a,d.mode), count=preview.selected.length;
  const related=s.decisions?.find(r=>r.id===a.decision && r.groupId===a.project);
  const status=related?(waiting(related)?"待拍板":related.cycle?.review?"已收到复盘":related.cycle?"正在跟踪":"已处理"):"已提报";
  const linked=related?renderDecisions({...s,decisions:[related]},"prism-home"):"";
  return `<div class="pr-page po-page"><header class="po-row"><h1>智库办公室</h1>
    <span class="pr-count-badge">${roster.length} 岗位</span><span class="pr-spacer"></span>
    <select class="pr-input" aria-label="本机讨论记录" data-po="history" ${busy?"disabled":""}>${option("","本机讨论记录",a.id)}
      ${d.items.map(x=>option(x.id,x.topic.slice(0,30),a.id)).join("")}</select>
    ${button("example","试用虚构案例",busy||!!a.topic&&!a.turns.length||!!a.evidence&&!a.turns.length||practice(a))}
    ${button("new","＋ 新议题",busy)}</header>
    <section class="po-composer pr-card">
      ${practice(a)?"<strong>练习模式 · 使用已选模型，不派单、不保存到项目</strong>":""}
      <input class="pr-input" aria-label="讨论议题" maxlength="200" data-po="topic" placeholder="今天哪家店、哪个指标需要大家一起分析？" value="${esc(a.topic)}" ${frozen||a.turns.length?"readonly":""}>
      <textarea class="pr-input" data-po="evidence" rows="3" maxlength="3000" aria-label="本轮依据" placeholder="补充业务日期、对比口径、脱敏数据或竞品作品观察" ${frozen||a.turns.length?"readonly":""}>${esc(a.evidence)}</textarea>
      <div class="po-row">
        <select class="pr-input" aria-label="执行项目" data-po="project" ${practice(a)||frozen||a.turns.length?"disabled":""}>${option("","选择执行项目",a.project)}${practice(a)?option(practiceProject,"虚构案例",a.project):""}${groups.map(g=>option(g.id,g.name,a.project)).join("")}</select>
        ${button("recall","查找项目依据",practice(a)||frozen||!!a.turns.length||!a.project)}
        ${button("general","选用通用参考",practice(a)||frozen||!!a.turns.length||!a.project)}
        <span class="pr-spacer"></span>
        <select data-po="mode" aria-label="讨论方式" class="pr-input" ${frozen?"disabled":""}>
          ${option("smart","按需讨论",d.mode)}${option("all","全员讨论",d.mode)}
          ${roster.map(r=>option("one/"+r.id,r.label,d.mode)).join("")}</select>
      </div>
      <small>项目依据限本项目的已采纳方案与复盘。通用参考仅作方法提示，选用后可在上方删改，不代表实测结果。</small>
      ${!groups.length&&!practice(a)?'<small>没有可执行项目，请在项目页核对协作群与暂停状态。</small>':""}
      <div class="po-preview" role="status" data-po-preview>${esc(previewText(preview))}</div>
      <div class="po-row po-roster">${roster.map(r=>`<button type="button" data-po-role="${esc(r.id)}" aria-pressed="${preview.selected.includes(r)}" ${frozen?"disabled":""}>${esc(r.label)}</button>`).join("")}</div>
      ${a.turns.length&&!submitted?`<input class="pr-input" data-po="follow" aria-label="追问" ${busy?"readonly":""} maxlength="600" value="${esc(d.follow)}" placeholder="点选岗位追问，或继续讨论本议题">`:""}
      <div class="po-row"><span class="pr-muted" data-po-meter>${busy?"正在处理":"本机模型按岗位发言，共用模型。仅提交本议题、启用的方法与相关发言，可能消耗额度。"}</span>
        <span class="pr-spacer"></span>${d.pending?button("stop","停止后续请求"):submitted?"":button("run",a.turns.length?"继续讨论 · "+count:"开始讨论 · "+count,busy||!!preview.missing.length,true)}</div>
      ${d.error?`<div role="alert">${esc(d.error)}</div>`:""}
    </section>
    <section aria-live="polite" class="po-thread">
      ${a.turns.map(t=>`<article><div class="po-row"><b>${esc(t.speaker)}</b>${t.claim?"<span class='pr-count-badge'>拟认领</span>":""}
        ${t.receipt?`<small>${esc(t.receipt)}</small>`:""}</div><p>${esc(t.text)}</p></article>`).join("")}
      ${d.pending?`<p>本轮已收 ${a.turns.length-d.before} / ${d.expected} 份回应</p>`:""}
    </section>
    ${restored(a)?`<section class="pr-card"><h2 class="pr-h2">已恢复的讨论摘要 · 只读</h2>
      <p>${esc(a.proposal || "未保存方案")}</p>
      ${(a.tasks??[]).map(t=>`<p>${esc(t.labels.join("、"))} · ${esc(t.deliverable)} · ${t.decision?"已提报":t.submitting?"提报待核对":"未读回提报"}</p>`).join("")}
      <p>发言原文不在副本中。请到工作台核对提报和派单状态。</p>
      <button class="pr-link" data-desktop-tab="prism-home">打开工作台</button></section>`:
      practice(a)?(a.turns.length&&!busy?"<p>演练结束。新建议题并选择真实项目后才可提报。</p>":""):
      a.decision?`<h2 class="pr-h2">${status}</h2>${related?.cycle?.review?`<article class="pr-card"><h3>复盘回执</h3><p>${esc(related.cycle.review)}</p>${button("again","新建下一轮议题")}</article>`:""}${linked||'<button class="pr-link" data-desktop-tab="prism-home">到工作台核对记录</button>'}`:
      a.turns.length && !a.tasks?.length && !busy?`<section class="pr-card po-proposal"><h2 class="pr-h2">调优方案</h2>
        <textarea rows="5" class="pr-input" data-po="proposal" aria-label="调优方案" maxlength="1200" placeholder="整理讨论结论、责任人、期限和验收指标">${esc(a.proposal)}</textarea>
        <div class="po-row"><small>拍板后按真实账号派单，执行与复盘分别由不同账号完成。</small><span class="pr-spacer"></span>
        ${button("submit","整案提交待拍板",!a.project,true)}</div></section>`:""}
    ${!practice(a) && !restored(a) && a.turns.length && !busy && !a.decision?claimPanel(s,a):""}
    </div>`;
}

export function connectionsPage(state?:ManagerSnapshot){
  return `<div class="pr-page po-page"><header class="po-row"><h1>连接中心</h1><span class="pr-spacer"></span>
    <button class="pr-btn ghost" data-prism-brain="mcp">MCP</button>
    <button class="pr-btn ghost" data-prism-brain="gateway">网关</button>
    <button class="pr-btn ghost" data-prism-brain="tools">工具注册表</button></header>
    <div id="po-model"></div>${state?renderMuseInterconnectPanel(state):""}${sidePanel(state)}<div id="po-devices"></div>${recoveryPanel()}</div>`;
}

export function bindOffice(ctx:PrismUiCtx,owner:(s:ManagerSnapshot)=>string){
  const s=ctx.getState();
  if(!s||!teamGate(s).canAdmin){desk=undefined;return;}
  if(desk && desk.key!==officeKey(s,owner(s)))desk=undefined;
  bindRecovery(ctx,st=>[ledgerKey(st),projectStorageKey(st),officeKey(st,owner(st))],
    ()=>!!desk?.pending||!!desk?.saving,()=>{desk=undefined;});
  const center=document.querySelector<HTMLElement>("#po-model"), devices=document.querySelector<HTMLElement>("#po-devices");
  if(center)void import("./prism-model-center").then(m=>{if(center.isConnected)m.renderModelCenter(center);});
  if(devices)void import("./prism-devices").then(m=>{if(devices.isConnected)m.renderDevices(devices,s,()=>ctx.openBrain("tools"));});
  bindMuseInterconnectEvents(ctx);
  const page=document.querySelector<HTMLElement>(".po-composer")?.parentElement;
  if(!page)return;
  const d=open(s,owner(s)), a=d.current;
  const shown=claimGroups(s,a);
  const active=()=>{
    const st=ctx.getState();
    return d===desk && d.current===a && !!st && teamGate(st).canAdmin && owner(st)===owner(s)
      && st.localDeviceId===s.localDeviceId && (!a.project || practice(a) || projects(st).some(g=>g.id===a.project));
  };
  const refresh=()=>{if(document.querySelector(".po-composer"))ctx.rerender();};
  page.querySelectorAll<HTMLInputElement>("[data-po]").forEach(el=>{
    const key=el.dataset.po!;
    if(key==="history" || key==="mode" || key==="project"){
      el.onchange=()=>{
        if(!active()||d.pending||d.saving)return;
        if(restored(a) && key!=="history")return;
        if(key==="history"){
          const next=d.items.find(t=>t.id===el.value);
          if(next){d.current=next;d.follow="";d.mode="smart";d.error="";}
        }else if(key==="mode")d.mode=el.value;
        else if(!a.turns.length&&!practice(a)){
          if(a.project && a.project!==el.value && a.evidence.trim()){
            d.error="请先移除原项目依据，或新建议题后切换项目";
          }else{a.project=el.value;d.error="";}
        }
        refresh();
      };
    }else el.oninput=()=>{
      if(!active()||d.pending||d.saving||restored(a)||a.decision||a.tasks?.length)return;
      if(key==="follow")d.follow=el.value;
      if(key==="proposal"||key==="topic"||key==="evidence")a[key]=el.value;
      if(key==="proposal" && a.turns.length)remember(d);
      if(key==="topic"||key==="evidence"){
        const p=discussionPreview(duties(s),a,d.mode);
        page.querySelector<HTMLElement>("[data-po-preview]")!.textContent=previewText(p);
        page.querySelectorAll<HTMLButtonElement>("[data-po-role]").forEach(btn=>
          btn.setAttribute("aria-pressed",String(p.selected.some(r=>r.id===btn.dataset.poRole))));
        const b=page.querySelector<HTMLButtonElement>('[data-office-action="run"]');
        if(b){b.textContent="开始讨论 · "+p.selected.length;b.disabled=!!p.missing.length;}
      }
    };
  });
  page.querySelectorAll<HTMLButtonElement>("[data-po-role]").forEach(btn=>btn.onclick=()=>{
    if(active()&&!btn.disabled&&!d.pending&&!d.saving){d.mode="one/"+btn.dataset.poRole;refresh();}
  });
  const selectedClaims=()=>Array.from(page.querySelectorAll<HTMLInputElement>("[data-claim-index]:checked"),el=>Number(el.dataset.claimIndex));
  page.querySelectorAll<HTMLInputElement>("[data-claim-index]").forEach(el=>el.onchange=()=>{
    const b=page.querySelector<HTMLButtonElement>('[data-office-action="batch"]');
    if(!b)return;
    const n=selectedClaims().length;
    b.disabled=!n||!!d.saving;
    b.textContent="批准并派单 · "+n+" 项";
  });
  page.querySelectorAll<HTMLButtonElement>("[data-office-action]").forEach(btn=>btn.onclick=async()=>{
    if(btn.disabled || !active())return;
    const op=btn.dataset.officeAction;
    if(restored(a) && op!=="new")return;
    if(op==="stop"){d.pending=undefined;refresh();return;}
    if(d.pending||d.saving)return;
    d.error="";
    if(practice(a) && !["run","new"].includes(op??""))return;
    if(op==="example"){
      if(!a.turns.length && (a.topic || a.evidence))return;
      d.current=startAgenda("短视频完播率下降，怎么调整开头和剪辑？",
        "虚构样例。甲片播放1000次、完整播放300次，乙片播放800次、完整播放200次。时长一致，发布时间不同。请先复算，再提出一项可对照的改动。",practiceProject);
      d.follow="";d.mode="smart";d.error="";refresh();return;
    }
    if(op==="again"){
      const review=s.decisions?.find(r=>r.id===a.decision && r.groupId===a.project)?.cycle?.review;
      if(review && active()){
        d.current=startAgenda("复盘 · "+a.topic,review,a.project);d.mode="smart";d.follow="";refresh();
      }
      return;
    }
    if(op==="new"){
      if(a.topic)remember(d);
      d.current=startAgenda("","");d.follow="";d.mode="smart";refresh();return;
    }
    try{
      if(op==="recall" || op==="general"){
        if(!a.topic.trim())throw Error("请先写下议题");
        if(!a.project || a.turns.length)throw Error("请选择有效项目并在讨论前查找材料");
        const general=op==="general";
        const lines=references(ctx.getState()!,a,general);
        if(!lines.length)throw Error(general?"暂无匹配的通用参考，请手动补充脱敏材料":"项目资料不足，可选用通用参考，或补充脱敏材料");
        for(const line of lines){
          if(a.evidence.includes(line))continue;
          const updated=(a.evidence+"\n"+line).trim();
          if(updated.length>3000)throw Error("材料超出上限，请精简后再添加");
          a.evidence=updated;
        }
      }
      if(op==="run"){
        if(!a.topic.trim())throw Error("请先填写议题");
        if(!a.project)throw Error("先选择执行项目，确保讨论和交付归属一致");
        if(!a.evidence.trim())throw Error("请添加本轮依据或从项目查找材料");
        if(d.follow.trim() && !safeExcerpt({title:a.topic,origin:"追问",body:d.follow}))throw Error("请清理追问中的凭据或控制指令");
        const run=Symbol();
        const {rounds,selected}=discussionPreview(duties(s),a,d.mode);
        if(!selected.length || a.turns.length+selected.length>60)throw Error("请核对本轮岗位，单个议题最多 60 份发言");
        d.pending=run; d.before=a.turns.length;d.expected=rounds.flat().length;
        const live=()=>d.pending===run && active();
        refresh();
        try{
          const {askRole}=await import("./prism-model-center");
          await discuss(s,a,rounds,askRole,live,()=>{remember(d);refresh();},d.follow);
          if(live()){
            const arrived=a.turns.slice(d.before).filter(t=>!t.failed).length;
            if(arrived!==d.expected)d.error="本轮收到 "+arrived+" / "+d.expected+" 份有效回应，请核对模型状态。";
            d.follow="";
          }
        }finally{if(d.pending===run)d.pending=undefined;}
      }
      if(op==="batch" || op==="check"){
        const value=(field:string)=>page.querySelector<HTMLInputElement>(`[data-batch="${field}"]`)?.value.trim()||"";
        const session={a,initial:s,ctx,active,persist:()=>remember(d,true)};
        d.saving=true;btn.disabled=true;
        if(op==="check")await checkClaims(session);
        else{
          const result=await dispatchClaims(session,{indices:selectedClaims(),reviewer:value("reviewer"),metric:value("metric"),hours:Number(value("hours"))});
          if(active())ctx.notice("已读回 "+result+" 项派单记录，等待执行回执");
        }
      }
      if(op==="submit" || op?.startsWith("task/")){
        const current=ctx.getState()!;
        const tasks=claimGroups(current,a);
        const task=op==="submit"?undefined:tasks[Number(op.slice(5))];
        if(op!=="submit" && !task)throw Error("请重新核对认领岗位");
        const args=task?claimBrief(a,task):decisionArgs(a);
        if(task){
          if(task.submitting)throw Error("正在核对提报结果，请勿重复派单");
          const previous=shown[Number(op!.slice(5))];
          if(!previous || previous.deliverable!==task.deliverable || previous.labels.join("\n")!==task.labels.join("\n") ||
            claimRoute(s,args.brief)!==claimRoute(current,args.brief))throw Error("认领或绑定已变化，请重新核对");
          const problem=claimAvailability(current,args);
          if(problem)throw Error(problem);
        }
        d.saving=true;btn.disabled=true;
        // Reconnect after a lost submit response. Only explicit approval dispatches.
        const existing=matchingDecision(current,args,a.created);
        const next=existing?current:await ctx.invoke("submit_prism_decision",args);
        if(!active())return;
        if(!isSnapshotLike(next) || !teamGate(next).canAdmin || owner(next)!==owner(s) ||
          next.localDeviceId!==s.localDeviceId || !projects(next).some(g=>g.id===a.project))
          throw Error("请在工作台核对提报结果");
        const record=matchingDecision(next,args,a.created);
        if(!record)throw Error("未读回新方案，请在工作台核对");
        if(task){task.decision=record.id;a.tasks=tasks;}else a.decision=record.id;
        if(existing)d.error="已关联相同的提报记录，未重复提交";
        remember(d);ctx.setState(next);
      }
    }catch(err){if(active())d.error=err instanceof Error?err.message:String(err);}
    finally{d.saving=false;if(active())refresh();}
  });
}
