// 1512C 运营中心身份核验入口：只消费 d603a05 的 advisor_identity_review 契约。
// 无参调用只查询；带路由参数的发出必须 勾选路由+管理员权限+主动确认，
// 且发出前先做一次新鲜查询（状态未明先查）。严防打开页自动外发、
// 重复点击、在途重发与跨身份重放；回执只展示为核验记录，
// 不把手选、发出或文字回件当作已解冻；无兼容后端显示未升级。

import type {PrismUiCtx} from "./prism-ui";
import {ledgerKey} from "./prism-business-data";
import {teamGate} from "./prism-team";
import {advisorRoutes, cloudDatetimeLocal} from "./prism-cloud-routes";

type IdentityRow={store:string;platform:string;environment:string;merchant:string;access:string;checkedAt:string;note:string};
type IdentityReply={
  status?:string;requestedAt?:number;
  routes?:{store:string;platform:string}[];
  rows?:IdentityRow[];reason?:string;
};
type PolicyReply={status?:string;updatedAt?:number|null;frozenRoutes?:{store:string;platform:string}[]};
type ReviewReply={enabled?:boolean;summary?:string;policy?:PolicyReply;identity?:IdentityReply;identityReviewedToday?:boolean};

const routeKey=(store:string,platform:string)=>store+"/"+platform;
const ACCESS_OK="会话有效";
const POLICY_TEXT:Record<string,string>={ready:"策略已生效",missing:"策略缺失",invalid:"策略损坏"};
const IDENTITY_TEXT:Record<string,string>={none:"尚未发起",pending:"核验在途/等待回执",done:"回执已回读",invalid:"回执未通过校验",error:"回执发送失败"};

export function bindIdentityReview(ctx:PrismUiCtx){
  const node=document.querySelector<HTMLElement>("[data-identity-review]");
  const state=ctx.getState();
  if(!node||!state||teamGate(state).teamMode||!teamGate(state).canAdmin||typeof ctx.invoke!=="function")return;
  const key=ledgerKey(state);
  const h=<T extends HTMLElement=HTMLElement>(tag:string,text="")=>{const e=document.createElement(tag) as T;e.textContent=text;return e;};
  const current=()=>{
    const s=ctx.getState();
    return !!s&&node.isConnected&&ledgerKey(s)===key&&!teamGate(s).teamMode&&teamGate(s).canAdmin;
  };

  const statusLine=h("span");statusLine.setAttribute("role","status");
  const policyLine=h("p");policyLine.hidden=true;
  const identityLine=h("p");identityLine.hidden=true;
  const rowsBox=h("div");rowsBox.hidden=true;
  const gapsBox=h("div");gapsBox.hidden=true;
  const selectBox=h("div");
  const confirmBox=h("div");confirmBox.hidden=true;
  const queryBtn=h<HTMLButtonElement>("button","重新核对");queryBtn.type="button";queryBtn.className="pr-btn ghost";
  const sendBtn=h<HTMLButtonElement>("button","发起身份核验");sendBtn.type="button";sendBtn.className="pr-btn";
  const note=h("small","须先勾选路由并确认；发出仅是请求，回执不等于已解冻。今日已核验或在途时不重复发出。");
  node.replaceChildren(statusLine,policyLine,identityLine,rowsBox,gapsBox,selectBox,confirmBox,queryBtn,sendBtn,note);

  let last:ReviewReply|null=null;
  let unsupported=false;
  let querying=false,sending=false,confirming=false;
  let pendingRoutes:{store:string;platform:string}[]=[];
  const selected=new Set<string>();
  const routeBoxes=new Map<string,HTMLInputElement>();
  for(const [store,platform] of advisorRoutes){
    const k=routeKey(store,platform);
    const label=h("label",`${store} · ${platform}`);label.className="ir-route";
    const box=document.createElement("input");box.type="checkbox";box.value=k;
    box.onchange=()=>{if(box.checked)selected.add(k);else selected.delete(k);};
    routeBoxes.set(k,box);
    label.prepend(box);
    selectBox.append(label);
  }

  const render=()=>{
    if(!node.isConnected)return;
    statusLine.textContent=querying?"正在核对身份核验状态…":sending?"正在处理身份核验请求…":last?.summary?String(last.summary):last?"身份核验状态已回读":"身份核验尚未查询";
    if(unsupported){
      policyLine.hidden=identityLine.hidden=rowsBox.hidden=gapsBox.hidden=selectBox.hidden=true;
      confirmBox.hidden=true;sendBtn.hidden=true;queryBtn.hidden=false;
      statusLine.textContent="身份核验未升级";
      note.textContent="当前桌面后端不支持 advisor_identity_review 只读查询；冻结口径仍以本机环境镜像与保守冻结为准。";
      queryBtn.disabled=false;
      return;
    }
    note.textContent="须先勾选路由并确认；发出仅是请求，回执不等于已解冻。今日已核验或在途时不重复发出。";
    sendBtn.hidden=false;selectBox.hidden=false;
    const reply=last,policy=reply?.policy;
    if(policy){
      policyLine.hidden=false;
      const status=POLICY_TEXT[String(policy.status)]??String(policy.status??"未知");
      const at=typeof policy.updatedAt==="number"&&policy.updatedAt>0?` · 核对于 ${cloudDatetimeLocal(policy.updatedAt)}`:"";
      const frozen=(policy.frozenRoutes??[]).map(r=>`${r.store}·${r.platform}`).join("、")||"无";
      const recovery=policy.status==="ready"?"":" · 恢复入口：在下方「02 云电脑环境绑定」核对并保存环境核验后重新查询";
      policyLine.textContent=`云电脑策略 ${status}${at} · 冻结路由：${frozen}${recovery}`;
    }else policyLine.hidden=true;
    const identity=reply?.identity;
    if(identity){
      identityLine.hidden=false;
      const status=String(identity.status??"unknown");
      const at=typeof identity.requestedAt==="number"&&identity.requestedAt>0?` · 发起于 ${cloudDatetimeLocal(identity.requestedAt)}`:"";
      identityLine.textContent=`身份核验 ${IDENTITY_TEXT[status]??status}${at}${identity.reason?` · ${identity.reason}`:""}`;
    }else identityLine.hidden=true;
    rowsBox.replaceChildren();
    if(identity?.status==="done"&&(identity.rows??[]).length){
      rowsBox.hidden=false;
      for(const r of identity.rows??[]){
        const line=h("p",`${r.store} · ${r.platform} · ${r.access}${r.merchant?` · 商户 ${r.merchant}`:""}${r.environment?` · 环境 ${r.environment}`:""} · 核对 ${r.checkedAt}${r.note?` · ${r.note}`:""}`);
        if(r.access!==ACCESS_OK)line.dataset.irGap="1";
        rowsBox.append(line);
      }
      rowsBox.append(h("small","回执仅为身份核验记录；环境绑定与冻结仍以云电脑策略为准，文字回件不直接解除冻结。"));
    }else rowsBox.hidden=true;
    const seen=new Set<string>(),gaps:string[]=[];
    const push=(store:string,platform:string,why:string)=>{
      const k=routeKey(store,platform);
      if(seen.has(k))return;seen.add(k);gaps.push(`${store} · ${platform} — ${why}`);
    };
    for(const r of policy?.frozenRoutes??[])push(r.store,r.platform,"冻结路由（环境/商户/平台未通过核验）");
    if(identity?.status==="done"){
      for(const r of identity.rows??[])if(r.access!==ACCESS_OK)push(r.store,r.platform,`${r.access}${r.note?`（${r.note}）`:""}`);
    }else if(identity?.status==="pending"){
      for(const r of identity.routes??[])push(r.store,r.platform,"核验在途/待回执");
    }else if(identity?.status==="invalid"){
      gaps.push("上次身份回执未通过后端校验，不采信");
    }else if(identity?.status==="error"){
      gaps.push(`上次身份回执发送失败${identity.reason?`：${identity.reason}`:""}`);
    }
    gapsBox.replaceChildren();
    if(gaps.length){
      gapsBox.hidden=false;
      gapsBox.append(h("b","缺口（按门店·平台）"));
      for(const g of gaps)gapsBox.append(h("p",g));
    }else gapsBox.hidden=true;
    confirmBox.replaceChildren();confirmBox.hidden=!confirming;
    if(confirming){
      confirmBox.append(h("p","确认发出身份核验（仅核对环境别名、当前商户、访问分类与核对时间，不读业务数据、不切账号、不传码不截图）："));
      confirmBox.append(h("p",pendingRoutes.map(r=>`${r.store} · ${r.platform}`).join("、")));
      const accept=h<HTMLButtonElement>("button","确认发出");accept.type="button";accept.className="pr-btn";accept.disabled=sending;
      accept.onclick=()=>void confirmSend();
      const cancel=h<HTMLButtonElement>("button","取消");cancel.type="button";cancel.className="pr-btn ghost";
      cancel.onclick=()=>{confirming=false;pendingRoutes=[];render();};
      confirmBox.append(accept," ",cancel);
    }
    queryBtn.disabled=querying||sending;
    sendBtn.disabled=querying||sending||!hasContract(reply)||reply!.enabled===false;
    for(const box of routeBoxes.values())box.disabled=sending;
  };

  // 契约判定：policy+identity 同时存在才是 d603a05 完整应答；
  // {enabled:false|true,summary} 是暂停/未启用路径，只展示不允许带参发出。
  const hasContract=(r:ReviewReply|null|undefined)=>!!r&&(r.policy!==undefined&&r.identity!==undefined);
  async function doQuery():Promise<ReviewReply|null>{
    const r=await ctx.invoke<ReviewReply>("prism_daily_report",{action:"advisor_identity_review"});
    return r&&typeof r==="object"?r:null;
  }
  async function refresh(){
    if(querying||sending||!current())return;
    querying=true;render();
    try{
      const r=await doQuery();
      if(!current())return;
      if(r===null){unsupported=true;last=null;}
      else{unsupported=false;last=r;confirming=false;pendingRoutes=[];}
    }catch{
      if(!current())return;
      if(!last)unsupported=true;
      ctx.notice("身份核验状态查询失败，请稍后重新核对");
    }finally{querying=false;if(current())render();}
  }
  async function requestSend(){
    if(querying||sending||confirming||!current()||!last)return;
    const routes=[...selected].map(k=>{
      const [store,platform]=k.split("/");
      return {store,platform};
    }).filter(r=>advisorRoutes.some(([s,p])=>s===r.store&&p===r.platform));
    if(!routes.length){ctx.notice("请先勾选要核验的门店·平台路由");return;}
    // 状态未明先查：发出前先做一次新鲜只读查询，确认今日额度与在途状态。
    querying=true;render();
    let fresh:ReviewReply|null=null;
    try{fresh=await doQuery();}catch{fresh=null;}
    querying=false;
    if(!current())return;
    if(fresh===null){ctx.notice("身份核验状态未明，无法确认是否可发出；请先「重新核对」");render();return;}
    last=fresh;unsupported=false;
    if(!hasContract(fresh)){ctx.notice(String(fresh.summary??"后端未返回身份核验契约，无法发出"));render();return;}
    if(fresh.enabled===false){ctx.notice(String(fresh.summary??"日报未启用，无法发出身份核验"));render();return;}
    if(fresh.identityReviewedToday===true){ctx.notice("今日已完成身份核验，未重复发出");render();return;}
    if(fresh.identity?.status==="pending"){ctx.notice("已有身份核验在途，等待 02 回执后再核对");render();return;}
    pendingRoutes=routes;confirming=true;render();
  }
  async function confirmSend(){
    if(querying||sending||!confirming||!pendingRoutes.length||!current())return;
    sending=true;render();
    try{
      const action="advisor_identity_review:"+pendingRoutes.map(r=>routeKey(r.store,r.platform)).join(",");
      const r=await ctx.invoke<ReviewReply>("prism_daily_report",{action});
      if(!current())return;
      confirming=false;pendingRoutes=[];selected.clear();
      for(const box of routeBoxes.values())box.checked=false;
      ctx.notice(typeof r?.summary==="string"?r.summary:"身份核验请求已发出，等待 02 回执；回执不等于已解冻");
      sending=false;
      await refresh();
    }catch(e){
      if(current())ctx.notice(e instanceof Error?e.message:"身份核验发出失败，请重新核对后再试");
    }finally{sending=false;if(current())render();}
  }
  queryBtn.onclick=()=>void refresh();
  sendBtn.onclick=()=>void requestSend();
  void refresh();
}
