import { prismEsc as esc } from "./prism-team";
import { businessDay, isSensitive, label, latest, sameChannel, storeOnly, stores } from "./prism-business-collector";
import type { Campaign, Ledger, Metric } from "./prism-business-data";
import type { analyzeSocial, Social } from "./prism-business-social";

type Candidate=ReturnType<typeof analyzeSocial>[number];
type Get=(key:string)=>string;
const targets=["询问地址","预约咨询","到店路线点击"];
const options=(values:string[])=>values.map(v=>`<option>${esc(v)}</option>`).join("");
export const reviewSeat="03";
export const visualSeat="Dot";
const creationPlatforms=["抖音","小红书","视频号"] as const;
type CreationPlatform=typeof creationPlatforms[number];
const normalizeAccount=(account:string)=>account.normalize("NFKC").replace(/[\s()（）·._-]+/g,"").toUpperCase();
const researchAccount=(account:string)=>/研究/.test(account)||/(?:^|[^\d])05(?:[^\d]|$)/.test(normalizeAccount(account));
export type SocialOwner="04"|"07"|"08"|"09";
type SocialAccountRoute={
  store:string;platform:CreationPlatform;account:string;owner:SocialOwner;status:"active"|"paused";
};
const socialAccountRoutes:readonly SocialAccountRoute[]=[
  {store:"苏杭汇",platform:"抖音",account:"苏杭汇抖音A",owner:"04",status:"active"},
  {store:"苏杭汇",platform:"抖音",account:"苏杭汇抖音B",owner:"04",status:"active"},
  {store:"苏杭汇",platform:"抖音",account:"苏杭汇抖音C",owner:"04",status:"paused"},
  {store:"苏杭汇",platform:"小红书",account:"苏杭汇小红书",owner:"04",status:"active"},
  {store:"苏杭汇",platform:"视频号",account:"苏杭汇视频号",owner:"04",status:"active"},
  {store:"江南公社",platform:"抖音",account:"江南公社抖音",owner:"07",status:"active"},
  {store:"江南公社",platform:"小红书",account:"江南公社小红书",owner:"07",status:"active"},
  {store:"江南公社",platform:"视频号",account:"江南公社视频号",owner:"07",status:"active"},
  {store:"海屿季",platform:"抖音",account:"海屿季抖音",owner:"08",status:"active"},
  {store:"芝小官",platform:"抖音",account:"芝小官抖音",owner:"09",status:"active"},
];
const sameAccount=(a:string,b:string)=>normalizeAccount(a)===normalizeAccount(b);
if(new Set(socialAccountRoutes.map(route=>normalizeAccount(route.account))).size!==socialAccountRoutes.length)
  throw Error("社媒账号路由表存在歧义别名");
export function ownerForSocialRoute(store:string,platform:string,account:string):SocialOwner{
  const target=label(account);
  if(researchAccount(target))throw Error("05 研究号只作隔离研究，不承担创作发布");
  if(!(creationPlatforms as readonly string[]).includes(platform))throw Error("创作平台仅限抖音、小红书、视频号");
  if(store==="PARTYKING")throw Error("PARTYKING 社媒负责人未指定，禁止默认派单");
  const claimed=socialAccountRoutes.find(route=>sameAccount(route.account,target));
  if(claimed&&(claimed.store!==store||claimed.platform!==platform))
    throw Error("目标账号属于其他门店或平台，禁止串店、跨平台派单");
  const route=claimed&&claimed.store===store&&claimed.platform===platform?claimed:undefined;
  if(!route){
    if(store==="海屿季"||store==="芝小官")throw Error(store+" 仅指定抖音社媒账号，其他平台禁止默认派单");
    if(store==="苏杭汇"||store==="江南公社")throw Error("目标账号未列入该店此平台明确别名，禁止默认派单");
    throw Error("该店此平台未指定社媒负责人，禁止默认派单");
  }
  if(route.status==="paused")throw Error("苏杭汇抖音 C 暂停，不得派生创作任务");
  return route.owner;
}
export function demandText(r:Social){
  return r.demand?r.demand.category+" · "+r.demand.summary+" · 评论凭证 "+r.demand.proof:"缺少已核评论依据，需求待核";
}
export function topicForm(d:Ledger,r:Social){
  const kind=r.format==="视频"?"脚本":"图文";
  const key=[r.platform,r.id,r.captured].join("/");
  return `<details><summary>转为本机${kind}草稿</summary>
    <p>先由 03 核对原作出处和脱敏评论，再填自家门店、账号、场景、素材和对照。改编负责人按店/平台/账号校验：苏杭汇社媒归 04（抖音 A、B 独立，C 暂停）；江南公社三平台归 07；海屿季 08、芝小官 09 仅抖音；05 研究号隔离，01 不承担创作，PARTYKING 未指定社媒负责人时禁止默认。创作由品牌负责人管理；需小鲸时经 01 现有邮件单交接并回读原附件，不新增 Dot 席或登录。旧稿视觉 Dot 仍可回读。只保存到内容资产，不自动发送，发布须另走原审批。</p>
    <form data-biz-form="topic:${esc(key)}" autocomplete="off">
      <label>目标门店<select name="store" required><option value="">请选择</option>${options(stores.concat(d.extraStores??[]))}</select></label>
      <label>目标账号别名<input name="account" maxlength="60" required placeholder="脱敏账号别名"></label>
      <label>改编负责人<input name="owner" maxlength="8" required placeholder="按店/平台/账号校验"></label>
      <label>创作管理<input name="visual" maxlength="8" placeholder="品牌负责人席位，旧稿可留 Dot"></label>
      <label><input type="checkbox" name="needXiaojing">需要小鲸时仅登记 01 邮件单交接，不外发</label>
      <label>目标人群和场景<input name="audience" maxlength="80" required placeholder="例如周末带孩子聚餐的家庭"></label>
      <label>自有素材或产品凭证编号<input name="proof" maxlength="60" required></label>
      <label>到店意向指标<select name="intent">${options(targets)}</select></label>
      <label>试验版 · ${kind==="脚本"?"前三秒":"图文首屏"}<input name="trial" required maxlength="100" placeholder="准备让顾客先看到什么"></label>
      <label>对照版 · 只改首屏<input name="control" required maxlength="100" placeholder="如沿用原有门店全景"></label>
      <label>对照周期<select name="window"><option>3 天</option><option>7 天</option><option>14 天</option></select></label>
      <label><input type="checkbox" name="originChecked" required>03 已核原作出处 ${esc(r.origin)} · ${esc(r.proof)}</label>
      <label><input type="checkbox" name="commentChecked" required>03 已核脱敏评论证据或确认需求待核</label>
      <label><input type="checkbox" name="confirmed" required>已核对素材来源和使用范围</label>
      <button class="pr-btn ghost" type="submit">保存${kind}草稿</button>
    </form>
  </details>`;
}
export function draftFromTopic(d:Ledger,item:Candidate,get:Get,now=Date.now()){
  const r=item.r;
  const store=get("store"),intent=get("intent"),period=get("window");
  const inputs=[get("audience"),get("trial"),get("control")];
  if(!get("confirmed")||!get("originChecked")||!get("commentChecked")||!stores.concat(d.extraStores??[]).includes(store)||!targets.includes(intent)||
    !["3 天","7 天","14 天"].includes(period)||inputs.some(v=>!v||v.length>100||isSensitive(v)||/[<>\r\n]/.test(v)))
    throw Error("请补全门店、场景、首屏、03 出处与评论核对及来源确认");
  const account=label(get("account"));
  const owner=ownerForSocialRoute(store,r.platform,account);
  if(get("owner")!==owner)throw Error(owner==="04"?"改编负责人与店/平台/账号分工不一致；01 不承担创作":"改编负责人与店/平台/账号分工不一致");
  const visual=get("visual");
  if(visual&&visual!==visualSeat&&visual!==owner)throw Error("创作由品牌负责人管理，旧稿视觉 Dot 仅兼容回读");
  const [audience,trial,control]=inputs;
  if(trial.normalize("NFKC").trim()===control.normalize("NFKC").trim())throw Error("试验版和对照版需要不同的首屏");
  const own=label(get("proof"));
  const kind=r.format==="视频"?"脚本":"图文";
  const name=store+" · "+r.platform+" · "+r.topic+" #"+r.id;
  const previous=d.assets.filter(a=>a.name===name&&a.kind===kind&&!a.group);
  const version=Math.max(0,...previous.map(a=>a.version))+1;
  const review=r.demand?"已核脱敏评论 "+r.demand.proof:"评论依据不足，需求待核";
  const draftBody=(ver:number)=>[
    "选题草稿 · "+store+" · "+r.platform+" · "+audience,
    "来源 · "+r.origin+" · "+r.proof+" · #"+r.id+" · 采集 "+r.captured+" · 发布 "+r.published,
    "原作标题摘录 · "+r.title,"首屏观察 · "+(r.opening||"未提供"),"评论需求 · "+demandText(r),
    "选题依据 · "+item.verdict+" · "+item.detail,
    "创意假设 · "+item.idea,
    "改编任务 · 负责人 "+owner+" · "+(visual===visualSeat?"视觉 "+visualSeat+" · 旧记录兼容 · ":"")+"创作由品牌负责人 "+owner+" 管理 · "+(get("needXiaojing")?"需小鲸协作 · 经 01 现有邮件单交接 · 原附件回读 · 不新增 Dot 席或登录 · 本页不外发":"本次无需小鲸")+" · 独审 "+reviewSeat+" · 店 "+store+" · 账号 "+account+" · 观察期 "+period+" · 版本 v"+ver+" · 独审状态 已核出处与"+review,
    "跨日净增长 · "+(item.growth?.text??"低样本 · 仅 1 个采样日，不计跨日净增长"),
    kind==="脚本"?"前三秒 · "+trial:"图文首屏 · "+trial,
    (kind==="脚本"?"中段镜头":"正文配图")+" · 用自有素材 "+own+" 回答"+(r.demand?"「"+r.demand.summary+"」":"待核实的顾客问题"),
    "结尾 · 检查是否交代"+(intent==="预约咨询"?"预约方式":"地址和到店路线"),
    "对照版 · "+control+"。保留相同正文、素材、发布时间段与流量来源，只改变首屏。",
    "观察 · 两版各追踪 "+period+"，按每千次有效曝光的"+intent+"次数比较。缺少分母或原始凭证时暂缓判断。",
    "反例 · 若仅收藏上涨，意向未升，或活动、投放、人群同时变化，不能归因给首屏。意向不代表实际核销。",
    "复盘 · 只对比同口径等长窗口。未到观察窗口不得结案。",
    "边界 · 不自动发送。授权发布须另走原审批。互动不能推断到店或成交。"
  ].join("\n");
  const body=draftBody(version);
  const sameContent=(text:string)=>text.replace(/版本 v\d+/,"版本 v*")===body.replace(/版本 v\d+/,"版本 v*");
  if(previous.some(a=>sameContent(a.body)))throw Error("相同选题草稿已保存，请到内容资产查看");
  const trialLine=(kind==="脚本"?"前三秒 · ":"图文首屏 · ")+trial;
  if(previous.some(a=>a.body.includes(" · 账号 "+account+" · ")&&a.body.includes("采集 "+r.captured)&&a.body.includes("观察期 "+period)&&a.body.includes(trialLine)&&a.body.includes("对照版 · "+control+"。")))
    throw Error("同一作品、门店、账号和观察期已交接，请勿重复保存");
  return {id:crypto.randomUUID(),group:"",kind,name,version,body,at:now};
}

export const intentInputs=`<small class="biz-wide">收藏与评论不能证明到店或成交。可选填同店、同账号、同口径的对照作品，按发布后相同天数比较当日意向。不同活动、时段或投放会影响结果。未到观察窗口不得结案。</small>
  <label>意向口径<select name="intent"><option value="">暂无意向依据</option>${options(targets)}</select></label>
  <label>当前作品当日意向次数<input name="intentCount" type="number" min="0" step="1"></label>
  <label>对照作品编号<input name="controlPost" maxlength="64"></label>
  <label>对照作品对应日意向次数<input name="controlCount" type="number" min="0" step="1"></label>
  <label>两版意向报表凭证编号<input name="intentProof" maxlength="60"></label>
  <label>反例或干扰因素<input name="counter" maxlength="100" placeholder="如对照组有投放，或收藏升但询问少"></label>`;

export function intentEvidence(d:Ledger,p:Campaign,m:Metric|undefined,get:Get){
  const intent=get("intent"),post=get("controlPost"),counter=get("counter");
  const counts=[get("intentCount"),get("controlCount")];
  if(!intent&&!post&&!counts.some(Boolean)&&!get("intentProof")&&!counter)return "";
  if(!m||!p.receipt||!targets.includes(intent)||!post||post===p.receipt.post||
      !counts.every(v=>/^(0|[1-9]\d{0,11})$/.test(v))||!counter||isSensitive(counter)||counter.length>100)
    throw Error("比较意向需原帖日报、不同的对照作品、两组实数、凭证和反例。缺少依据请留空");
  const proof=label(get("intentProof"));
  const control=d.plans.find(c=>sameChannel(c,p)&&c.receipt?.post===post);
  if(!control?.receipt)throw Error("缺少同店、同平台、同账号对照作品的发布回读");
  const elapsed=Date.parse(m.day)-Date.parse(businessDay(p.receipt.actual));
  const day=new Date(Date.parse(businessDay(control.receipt.actual))+elapsed).toISOString().slice(0,10);
  const compare=latest(d.metrics.filter(r=>!storeOnly(r)&&sameChannel(r,p)&&r.post===post&&r.day===day))[0];
  if(!compare||compare.definition!==m.definition||m.coverage!=="完整"||compare.coverage!=="完整"||
     !m.views||!compare.views||Date.parse(compare.captured)<control.receipt.actual)
    throw Error("缺少同口径、发布后相同天数的完整日报或有效曝光为零");
  const rate=(v:string,n:number)=>(1000*Number(v)/n).toFixed(2);
  return ["意向人工回录 · "+proof+" · 每千次曝光的"+intent+"次数",
    "#"+m.post+" "+m.day+" "+counts[0]+"/"+m.views+" = "+rate(counts[0],m.views),
    "对照 #"+post+" "+day+" "+counts[1]+"/"+compare.views+" = "+rate(counts[1],compare.views)+" · "+compare.source,
    "反例或干扰 · "+counter+"。仅供观察，无法证明首屏带来实际到店或成交。"].join(" ｜ ");
}

export function assertTopicReviewClose(plan:Campaign,assetBody:string|undefined,action:string,now=Date.now()){
  if(!assetBody?.startsWith("选题草稿 · "))return;
  if(action==="补查")return;
  const actual=plan.receipt?.actual;
  if(!Number.isFinite(actual)||!actual||actual<=0)throw Error("缺少实际发布时间，不得结案");
  const period=/观察期 (\d+) 天/.exec(assetBody)?.[1];
  if(!period)throw Error("观察期缺失或与复盘窗口不一致，须按同口径等长窗口比较");
  const need=Number(period)*86400000;
  if(!plan.review||plan.review-actual!==need)throw Error("观察期与复盘窗口不一致，须按同口径等长窗口比较");
  if(now-actual<need||now<plan.review)throw Error("未到观察窗口，不得结案");
}

export function assertTopicPlanMatch(body:string,store:string,platform:string,account:string){
  if(!body.startsWith("选题草稿 · "))return;
  ownerForSocialRoute(store,platform,account);
  if(!body.startsWith("选题草稿 · "+store+" · "+platform+" · "))
    throw Error("计划门店或平台与选题草稿不一致，请核对目标和素材使用范围");
  if(account&&!body.includes(" · 账号 "+account+" · "))
    throw Error("计划账号与选题草稿不一致，请勿跨店或跨账号交接");
}
