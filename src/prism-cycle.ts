import { claimRoute, unresolved } from "./prism-claims";
import type { AccountKey, DecisionRecord, DecisionCycle, DecisionPlan, DecisionScopeBinding, ManagerSnapshot } from "./types";
import type { PrismUiCtx } from "./prism-ui";
import { prismEsc as esc, accountKeyId, availablePrismAccount, snapshotInvoke, teamGate } from "./prism-team";

const phases: Record<DecisionCycle["phase"],string> = {
  executing:"等待执行回执", observing:"观察效果", reviewing:"复盘中", needs_evidence:"待补证",
  blocked:"跟踪受阻", reviewed:"已收到复盘", stopped:"已停止跟踪",
};
const drafts = new Map<string,Record<string,string>>();
export function clearPlans(){ drafts.clear(); }
const option = (v:string,name:string,sel:string) => `<option value="${esc(v)}" ${sel===v?"selected":""}>${esc(name)}</option>`;
const time=(ms:number)=>new Date(ms).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
const scopeLive=(s:DecisionScopeBinding,now=Date.now())=>!s.revokedAtMs &&
  s.createdAtMs<=now && s.expiresAtMs>now && s.actions.length===1 && s.actions[0]==="read";
const scopeActive=(c:DecisionCycle,now=Date.now())=>!!(c.grantMs && c.decisionScope &&
  c.decisionScope.createdAtMs===c.grantMs && scopeLive(c.decisionScope,now));
const scopeDisplayLive=(c:DecisionCycle,now=Date.now())=>!!(c.decisionScope &&
  scopeLive(c.decisionScope,now) && (c.automatic || c.decisionScope.createdAtMs===c.grantMs));

function projects(state:ManagerSnapshot,r:Pick<DecisionRecord,"groupId">){
  return state.groupChats.filter(g=>(!r.groupId || r.groupId===g.id) &&
    /^\s*\[prism-auto-team-protocol v1\]\s*$/m.test(g.sharedContext||"") &&
    !/^\s*\[prism-auto-team:paused\]/m.test(g.sharedContext));
}
function candidates(state:ManagerSnapshot,r:Pick<DecisionRecord,"groupId">,id:string){
  const g=projects(state,r).find(g=>g.id===id);
  const unique=new Map((g?.members??[]).map(key=>[accountKeyId(key),key]));
  return [...unique.values()].flatMap(key=>{
    const k=accountKeyId(key);
    const acc=state.accounts.find(a=>accountKeyId(a)===k);
    if(!acc || !availablePrismAccount(state,acc)) return [];
    const role=g?.memberRoles?.find(m=>accountKeyId(m.member)===k)?.role.split("[")[0].trim();
    return [{key,k,label:role?role+" · "+acc.alias:acc.alias}];
  });
}

export function claimCandidates(s:ManagerSnapshot,groupId:string){
  if(!teamGate(s).canAdmin || !groupId)return [];
  return candidates(s,{groupId},groupId).filter(a=>!["cli","api"].includes(a.key.providerId));
}

export function claimAvailability(s:ManagerSnapshot,args:Pick<DecisionRecord,"groupId"|"brief">){
  const executor=claimRoute(s,args.brief);
  if(!executor)return "请核对认领岗位与账号绑定";
  const list=claimCandidates(s,args.groupId||"");
  if(!list.some(v=>v.k===executor))return "认领账号不在该项目或暂不可用";
  if(!list.some(v=>v.k!==executor))return "项目缺少独立复盘账号";
  return "";
}

function labRoster(state:ManagerSnapshot,r:DecisionRecord) {
  const group=state.groupChats.find(g=>g.id===r.groupId);
  const count=group?.sharedContext?.includes("[prism-parallel-lab:v1]")?3:2;
  const roster=candidates(state,r,r.groupId||"");
  return group?.members.length===count && roster.length===count ? roster : [];
}

export function planForm(state:ManagerSnapshot,r:DecisionRecord){
  const d=drafts.get(r.id)??{};
  const gid=r.groupId||d.groupId||"";
  if (r.id==="lab-"+gid) {
    const list=labRoster(state,r);
    if(list.length===3) return `<div class="pc-path">${esc(list[0].label)} 核算整体收藏率 ＋ ${esc(list[1].label)} 选出最佳图文 → ${esc(list[2].label)} 独立复算 · 仅本次</div>`;
    return list.length===2?`<div class="pc-path">${esc(list[0].label)} 执行 → ${esc(list[1].label)} 独立复算 · 立即复盘 · 仅本次</div>`:"<p>请检查验收群成员的绑定与登录状态</p>";
  }
  const list=candidates(state,r,gid);
  const text=r.brief.title+" "+r.brief.proposal;
  // Reuse assignments from completed work, never historic measurements.
  const previous=state.decisions?.filter(o=>o.cycle?.phase==="reviewed" && o.cycle.plan.groupId===gid &&
    o.brief.title===r.brief.title && o.brief.area===r.brief.area && o.brief.proposal===r.brief.proposal)
    .sort((a,b)=>b.cycle!.updatedMs-a.cycle!.updatedMs)[0]?.cycle?.plan;
  const metric=previous?.metric || text.match(/有效咨询量?|到店转化率|核销率|转化率|点击率|完播率|互动率|获客成本|订单量|曝光量|成交额|咨询量/)?.[0] || "";
  const days=r.brief.impact.match(/(?:^|[^0-9])([1-9]|一|两|二|三|七)天后/);
  const hours=previous?.hours??(days?24*(Number(days[1])||({一:1,两:2,二:2,三:3,七:7} as Record<string,number>)[days[1]]):24);
  const role=/发布时间|排期/.test(text)?/运营|编辑/ : /视频|剪辑|成片/.test(text)?/导演|剪辑|影像/ : /笔记|小红书/.test(text)?/小红书|编辑/ :
    /视觉|海报|封面/.test(text)?/视觉|设计/ : /投放|门店|运营|预算/.test(text)?/运营|投放/ :
    /研究|竞品|分析/.test(text)?/研究|分析|增长/ : /策略|文案|总监/;
  const claim=claimRoute(state,r.brief);
  // Store operations belong to the 02 merchant seat; coordinators (06) are not default executors.
  const merchant=/门店|经营|投放|运营|预算/.test(text)?list.find(a=>/商家经营|门店经营|五店经营/.test(a.label))?.k:undefined;
  const executor=claim??d.executor??(previous?accountKeyId(previous.executor):merchant || list.find(a=>role.test(a.label))?.k || list.find(a=>/总监|统筹/.test(a.label))?.k || list.find(a=>r.sourceMember && a.k===accountKeyId(r.sourceMember))?.k || (list.length===1?list[0].k:""));
  const independent=list.find(a=>a.k!==executor && /独立主审|主审/.test(a.label))?.k;
  const reviewer=d.reviewer??(r.brief.area==="智库"?independent||"":previous?accountKeyId(previous.reviewer):list.find(a=>a.k!==executor && /主审|复盘|分析|研究/.test(a.label))?.k || executor);
  const restricted=claim!==undefined;
  const problem=unresolved(state,r)?"派单结果待核实，请只读刷新，勿重复派单":restricted?claimAvailability(state,r):"";
  const select=(name:string,title:string,key:string)=>`<label class="pr-field">${title}<select class="pr-input" data-route="${name}" ${restricted&&name==="executor"?"disabled":""}>${option("","请选择成员",key)}${list.filter(a=>!restricted || (name==="executor"?a.k===executor:a.k!==executor)).map(a=>option(a.k,a.label,key)).join("")}</select></label>`;
  return `<div class="pc-plan">
    ${!r.groupId?`<label class="pr-field">派往项目群<select class="pr-input" data-route="groupId"><option value="">请选择项目</option>${projects(state,r).map(g=>option(g.id,g.name,gid)).join("")}</select></label>`:""}
    ${select("executor","执行人",executor)}${select("reviewer","复盘人",reviewer)}
    <label class="pr-field">跟踪指标<input class="pr-input" data-route="metric" value="${esc(d.metric??metric)}" maxlength="100" placeholder="如 核销率（%）"></label>
    <label class="pr-field">执行前基线<input class="pr-input" data-route="baseline" value="${esc(d.baseline??"")}" maxlength="200" placeholder="留空由执行人先核实"></label>
    <label class="pr-field">观察时长（小时）<input class="pr-input" type="number" min="1" max="720" data-route="hours" value="${esc(d.hours??String(hours))}"></label>
    <label class="pc-limit"><input type="checkbox" data-route="analysisOnly" ${restricted?"checked disabled":(d.analysisOnly??(previous?.analysisOnly?"1":"0"))==="1"?"checked":""}> 仅做只读分析和草稿</label>
    ${problem?'<span class="pc-warning">'+esc(problem)+'</span>':gid&&!list.length?'<span class="pc-warning">项目已暂停或没有可用成员，请核对岗位和登录状态。</span>':r.brief.area==="智库"&&!independent?'<span class="pc-warning">项目内缺少可用的独立主审，请先在项目中加入独立主审席位；不由执行人自审，本页不改绑。</span>':""}
  </div>`;
}

export function readPlan(state:ManagerSnapshot,id:string,card:HTMLElement):DecisionPlan{
  const r=state.decisions?.find(v=>v.id===id);
  if(!r || r.cycle || !teamGate(state).canAdmin) throw new Error("请核对拍板身份和方案状态");
  if(unresolved(state,r))throw Error("派单结果待核实，请只读刷新，勿重复派单");
  if (r.groupId && id==="lab-"+r.groupId) {
    const pair=labRoster(state,r);
    if(!pair.length) throw new Error("请先确认测试群成员和登录状态");
    return {groupId:r.groupId,executor:pair[0].key,reviewer:pair[pair.length-1].key,metric:"收藏率",baseline:"2.50%",hours:0,analysisOnly:true};
  }
  const input=(name:string)=>card.querySelector<HTMLInputElement>(`[data-route="${name}"]`);
  const value=(name:string)=>input(name)?.value.trim()||"";
  const groupId=r.groupId||value("groupId");
  const list=candidates(state,r,groupId);
  const key=(name:string):AccountKey=>{
    const k=list.find(a=>a.k===value(name))?.key;
    if(!k) throw new Error("请选择项目群及可用的执行人和复盘人");
    return {providerId:k.providerId,uuid:k.uuid};
  };
  const executor=key("executor"), reviewer=key("reviewer");
  if(r.brief.area==="智库" && accountKeyId(executor)===accountKeyId(reviewer)) throw Error("智库方案请另选独立的复盘账号");
  const claim=claimRoute(state,r.brief);
  if(claim!==undefined && (claim!==accountKeyId(executor) || !r.groupId || !input("analysisOnly")?.checked))
    throw Error("请核对认领账号，子任务仅允许只读分析和草稿");
  const metric=value("metric"), hours=Number(value("hours"));
  if(!metric || !Number.isInteger(hours)||hours<1||hours>720) throw new Error("请填写跟踪指标及 1 至 720 小时的观察时长");
  return {groupId,executor,reviewer,metric,hours,baseline:value("baseline"),analysisOnly:!!input("analysisOnly")?.checked};
}

function repeats(records:DecisionRecord[],r:DecisionRecord){
  const c=r.cycle!;
  const signature=(a:DecisionRecord)=>JSON.stringify([a.groupId,a.sourceMember,a.submittedBy,a.brief.area,a.brief.title,a.brief.proposal,
    a.brief.impact,a.brief.question,a.cycle?.plan,a.cycle?.actor,a.cycle?.executorLabel,a.cycle?.reviewerLabel]);
  if(!r.groupId || !r.sourceId || !c.plan.analysisOnly || c.automatic || r.history.at(-1)?.note)return false;
  const match=records.filter(a=>a.cycle?.phase==="reviewed" && a.history.at(-1)?.result==="adopt" && a.sourceId && !a.cycle.automatic && !a.history.at(-1)?.note && signature(a)===signature(r));
  const now=Date.now();
  const locked=match.some(a=>scopeActive(a.cycle!,now) || !!a.cycle!.decisionScope?.revokedAtMs);
  return new Set(match.map(a=>a.sourceId)).size>=2 && !locked && match[0].id===r.id;
}

export function tracking(state:ManagerSnapshot,items:DecisionRecord[],admin:boolean,expanded:boolean){
  const all=items.filter(r=>r.cycle).sort((a,b)=>b.cycle!.updatedMs-a.cycle!.updatedMs);
  if(!all.length)return `<div class="pd-head pc-head"><h2>执行跟踪</h2><span class="pr-count-badge">0</span></div>
    <p class="pr-muted">采纳派单 → 核对交付 → 观察效果 → 复盘建议。两次同类只读任务经人工采纳、复盘并由拍板人核证目标后，可开启免申请。</p>`;
  const active=all.filter(r=>!["reviewed","stopped"].includes(r.cycle!.phase));
  const rest=all.filter(r=>!active.includes(r));
  const rows=(expanded?[...active,...rest]:[...active,...rest.filter(r=>r.cycle!.grantMs || r.cycle!.decisionScope || repeats(all,r)),...rest.slice(0,2)]);
  return `<div class="pd-head pc-head"><h2>执行跟踪</h2><span class="pr-count-badge">${active.length}</span><span class="pr-spacer"></span>
    <button class="pr-link" data-decision-view="cycles">${expanded?"收起历史":"全部记录（"+all.length+"）"}</button></div>
    ${[...new Set(rows)].map(r=>{
      const c=r.cycle!,p=c.plan;
      const action=(a:string,label:string)=>`<button class="pr-btn ghost" data-cycle-action="${a}" data-cycle-id="${esc(r.id)}" data-stamp="${c.updatedMs}">${label}</button>`;
      const stalled=c.phase==="blocked"||c.phase==="needs_evidence";
      const next=items.find(n=>n.id===c.nextId);
      const needsConfirmation=c.phase==="needs_evidence" && !!c.review && p.hours>0;
      const events=c.events??[];
      const mayConfirm=needsConfirmation || (c.phase==="reviewed" && p.analysisOnly && p.hours>0 &&
        c.evidence==="reported" && !!c.review && events.some(e=>e.replyId===c.reviewId && e.phase==="reviewing"));
      const evidence=c.evidence==="sample_checked"?"虚构样例已复算":
        c.evidence==="operator_checked"?"原拍板人已核实":c.receipt?"成员自述 · 待核实":"";
      const due=c.dueMs>0 && Date.now()>=c.dueMs;
      const observation=p.hours&&c.dueMs?` · ${time(c.dueMs-p.hours*3600000)} 至 ${time(c.dueMs)}${due&&c.phase==="observing"?" · 已到期，等待调度":""}`:"";
      const status=needsConfirmation?"待核实原始凭证":phases[c.phase];
      const review=(c.review||"").replace(/^窗口[：:]\s*(\d{13})\s*\/\s*(\d{13})$/m,(_line,start:string,end:string)=>"统计窗口："+time(Number(start))+" 至 "+time(Number(end))).replace(/^取数时间[：:]\s*(\d{13})$/m,(_line,value:string)=>"取数时间："+new Date(Number(value)).toLocaleString("zh-CN"));
      const group=state.groupChats.find(g=>g.id===p.groupId);
      const received=c.labPeer && c.phase==="executing"
        ? [c.executionId,c.labPeer.replyId].filter(id=>group?.messages?.some(m=>m.id===id && m.status==="done" && !m.error && !m.pendingApproval)).length
        : undefined;
      const route=c.labPeer
        ? `${esc(c.executorLabel)} ＋ ${esc(c.labPeer.label)} 并行执行${received===undefined?"":` · 已收 ${received}/2 份回执`} <span>→</span> ${esc(c.reviewerLabel)} 独立复算`
        : `${esc(c.executorLabel)} 执行 <span>→</span> ${esc(p.metric)} · ${p.hours?"观察 "+p.hours+" 小时":"即时复盘"} <span>→</span> ${esc(c.reviewerLabel)} 复盘 ${observation}`;
      const scope=c.decisionScope;
      const scopeState=scope?scope.revokedAtMs
        ?`已撤销 ${time(scope.revokedAtMs)}${scope.revokeReason?" · "+scope.revokeReason:""}`
        :scope.expiresAtMs<=Date.now()?"已过期":scopeDisplayLive(c)?"生效中":"未生效":"";
      const scopeLine=scope?`<p class="pr-muted">拍板范围：${esc(scope.target)} · 动作：只读 · ${time(scope.createdAtMs)} 至 ${time(scope.expiresAtMs)} · ${esc(scopeState)}</p>`:
        c.grantMs?`<p class="pc-warning">旧版免审缺少目标、动作、到期和撤销绑定，已按无权限处理；如仍符合条件请重新启用。</p>`:"";
      return `<article class="pd-item pc-entry"><div class="pd-info"><span class="pr-tag">${status}</span>
        ${esc(group?.name||"原项目")} · ${c.automatic?"按规则派单":"人工拍板"} · ${time(c.updatedMs)}${p.analysisOnly?" · 只读分析":""}</div>
        <h3>${esc(r.brief.title)}</h3>
        <div class="pc-path">${route}</div>
        ${scopeLine}
        ${c.problem?`<p class="pc-warning">${esc(c.problem)}</p>`:""}
        <details><summary>方案与交付凭证</summary><p>${esc(r.brief.proposal)}</p><p style="white-space:pre-line">${esc(c.receipt||"等待成员提交凭证")}</p></details>
        ${evidence?`<p class="pr-muted">${evidence}</p>`:""}
        ${review?`<p class="pc-review" style="white-space:pre-line">${esc(review)}</p>`:""}
        ${events.length?`<details><summary>调度记录（${events.length}）</summary>${events.map(e=>
          `<p style="overflow-wrap:anywhere">${time(e.atMs)} · ${esc(e.action)} · ${esc(phases[e.phase])}${e.problem?" · "+esc(e.problem):""}<br>回执编号 ${esc(e.replyId)}</p>`).join("")}</details>`:""}
        ${next && p.hours===0?`<details open><summary>下一轮建议 · 仅供回看</summary><p>${esc(next.brief.title)}</p><p>${esc(next.brief.proposal)}</p><p>${esc(next.brief.impact)}</p></details>`:next?`<p>下一轮方案 · ${esc(next.brief.title)} · ${!next.history.length?"待拍板":"已记录"}</p>`:""}
        ${admin?`<div class="pd-actions">
          ${c.phase==="reviewed"?`<button class="pr-link" data-cycle-export="${esc(r.id)}">导出复盘报告</button>`:""}
          ${stalled&&p.hours>0?action(c.receipt?"review":"verify",c.receipt?"只读补查复盘":"只读核对凭证"):""}
          ${mayConfirm?action("confirm","我已核实原始凭证和实测"):""}
          ${c.phase==="observing"&&due?action("review","发起到期复盘"):""}
          ${c.phase==="observing"&&!due?"<small>观察期结束后由运行中的桌面端发起复盘，需保持原拍板身份登录。</small>":""}
          ${active.includes(r)?action("stop","停止后续调度"):""}
          ${scopeActive(c)?action("revoke","撤销只读免审"):repeats(all,r)?action("grant","启用同类只读免审"):""}
          ${c.grantMs||c.decisionScope||repeats(all,r)?'<small>限同项目、提报人、方案、岗位、指标和已核目标；只授权只读，页面显示到期时间，撤销立即生效。仅匹配一小时内新提报，自动复盘后间隔 24 小时。改店、上传、发布、费用或身份验证必须停下。</small>':""}
        </div>`:""}</article>`;
    }).join("")}`;
}

export function bindCycles(root:HTMLElement,ctx:PrismUiCtx){
  root.querySelectorAll<HTMLInputElement>("[data-route]").forEach(el=>el.oninput=()=>{
    const id=el.closest<HTMLElement>("[data-decision-id]")!.dataset.decisionId!;
    const d=drafts.get(id)??{},name=el.dataset.route!;
    d[name]=el.type==="checkbox"?(el.checked?"1":"0"):el.value;
    drafts.set(id,d);
    if(name==="groupId"){delete d.executor;delete d.reviewer;ctx.rerender();}
  });
  root.querySelectorAll<HTMLButtonElement>("[data-cycle-export]").forEach(el=>el.onclick=async()=>{
    if(el.disabled)return;
    el.disabled=true;
    try{ctx.notice(await ctx.invoke<string>("export_decision_report",{id:el.dataset.cycleExport}));}
    catch(e){ctx.notice(String(e));}
    finally{el.disabled=false;}
  });
  root.querySelectorAll<HTMLButtonElement>("[data-cycle-action]").forEach(el=>el.onclick=async()=>{
    if(el.disabled)return;
    el.disabled=true;
    try {
      await snapshotInvoke(ctx,"manage_decision_cycle",{id:el.dataset.cycleId,action:el.dataset.cycleAction,updatedMs:Number(el.dataset.stamp)});
      ctx.rerender();
    } catch(e){ctx.notice(String(e));}
    finally{el.disabled=false;}
  });
}
