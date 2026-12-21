import type { Ledger } from "./prism-business-data";
import { latest, storeOnly, businessDay, previousDay, stores } from "./prism-business-collector";
import { currentRecords, reviewAction } from "./prism-business-records";
import { prismEsc as esc } from "./prism-team";

interface StoreEvent {
  store:string;platform:string;day:string;at:number;kind:string;source:string;
  summary:string;action:string;owner:string;next?:number;
}
// Derive this local timeline from the authorized ledger. No second copy of
// evidence, no chat context and no implicit export to shared project memory.
export function storeEvents(d:Ledger,store:string,platform="",now=Date.now()){
  if(![...stores,...d.extraStores??[]].includes(store))return [];
  const matches=(r:{store:string;platform:string})=>r.store===store&&(!platform||r.platform===platform);
  const events:StoreEvent[]=[];
  for(const m of latest(d.metrics.filter(m=>matches(m)&&storeOnly(m)))){
    events.push({store,platform:m.platform,day:m.day,at:Date.parse(m.captured),kind:"门店日报",owner:"02 商家经营",
      source:m.source,summary: m.coverage+" · 曝光 "+(m.views??"—")+" · 收藏 "+(m.saves??"—")+" · 评论 "+(m.comments??"—"),
      action:m.coverage==="完整"?"按同口径对照":"补查缺项"});
  }
  for(const r of currentRecords((d.records??[]).filter(matches))){
    let summary:string,action:string;
    switch(r.kind){
      case "缺口":{
        const done=events.some(e=>e.kind==="门店日报"&&e.platform===r.platform&&e.day===r.day&&e.summary.startsWith("完整"));
        summary=r.cause;
        action=done?"指标已补齐，原缺口留档":"核对原始报表";
        break;
      }
      case "评价":{
        const result=reviewAction(r);
        summary=[r.id,r.stars+" 星",r.reply,result.warning].filter(Boolean).join(" · ");
        action=result.action;break;
      }
      case "商品":
        summary=[r.id,r.state,r.booking].join(" · ");action="核对有效期与使用限制";break;
      case "直播":
        summary=r.id+" · "+r.state;action="核对进房与商品点击";break;
      case "投放":
        summary=[r.account,r.id,r.state].join(" · ");action=r.verified?"核对同店实投日期":"先确认账号归属";break;
    }
    events.push({store,platform:r.platform,day:r.day,at:Date.parse(r.captured),kind:r.kind,
      owner:"02 商家经营",source:r.proof,summary,action});
  }
  for(const plan of d.plans.filter(matches)){
    for(const f of plan.findings)events.push({store,platform:plan.platform,day:businessDay(f.at),at:f.at,kind:"作品复盘",
      source:f.evidence,summary:plan.goal+" · "+f.conclusion,action:f.action,owner:plan.owner,next:f.next});
  }
  const yesterday=previousDay(businessDay(now));
  return events.sort((a,b)=>b.day.localeCompare(a.day)||b.at-a.at)
    .map(e=>({...e,historical:e.day<yesterday,due:!!e.next&&e.next<=now}));
}

export function historyPanel(d:Ledger,store:string,platform:string){
  const names=[...stores,...d.extraStores??[]];
  const channels=new Set([...d.metrics,...d.plans,...d.records??[]].map(r=>r.platform));
  const options=(items:string[],chosen:string)=>items.map(item=>
    `<option value="${esc(item)}" ${item===chosen?"selected":""}>${esc(item)}</option>`).join("");
  const events=storeEvents(d,store,platform);
  return `<section class="pr-card"><h3>门店运营记忆</h3>
    <form data-biz-form="history">
      <label>门店<select name="store" required><option value="">选择一家门店</option>${options(names,store)}</select></label>
      <label>平台<select name="platform"><option value="">所有平台</option>${options([...channels],platform)}</select></label>
      <button class="pr-btn ghost" type="submit">回看历史与复盘</button>
    </form>
    ${store?`<p>${esc(store)} · ${esc(platform||"所有平台")} · ${events.length} 条。按业务日期记录，旧观察仅供回看。</p>
      <div class="biz-scroll">${events.map(e=>`<details>
        <summary>${esc([e.day,e.platform,e.kind,e.summary].join(" · "))}${e.due?" · 补查到期":""}</summary>
        <p>${esc(e.owner)} · ${esc(e.action)}${e.next?" · 补查 "+businessDay(e.next):""}</p>
        <small>${e.historical?"历史观察 · ":""}来源 ${esc(e.source)}</small></details>`).join("")}</div>`:
        "<small>按门店回看日报、评价、投放、商品、直播和复盘依据。仅本机可见。</small>"}
    </section>`;
}
