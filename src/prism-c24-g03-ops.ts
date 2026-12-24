import { isSensitive, label } from "./prism-business-collector";
import { ownerForSocialRoute } from "./prism-business-topic";
import type { Asset, Ledger } from "./prism-business-data";
import { activeRoundOf, readMailLedger, roundsOfOrder, type MailLedger, type StorageLike } from "./prism-mail-ledger";

export const workCommentHeader="门店,平台,账号,作品编号,评论编号,分类,摘要,状态,凭证";
export const workCommentKind="评论归类";
const platforms=["抖音","小红书","视频号"];
const categories=["提问","求推荐","想要更多","抱怨"];
const states=["待回","已回复"];
const merchant=/商家评价|大众点评|美团|点评/;
export type WorkComment={
  store:string; platform:string; account:string; work:string; id:string;
  category:string; summary:string; status:string; proof:string;
};
const keyOf=(r:WorkComment)=>[r.store,r.platform,r.account,r.work,r.id].join("/");
const workKey=(r:WorkComment)=>[r.store,r.platform,r.account,r.work].join("/");
const safe=(v:string,max:number)=>v.length>0&&v.length<=max&&!isSensitive(v)&&!/[<>\r\n]/.test(v);
function split(line:string){
  return line.split(",").map(v=>v.trim());
}
export function parseWorkComments(text:string):WorkComment[]{
  const lines=text.replace(/^\uFEFF/,"").trimEnd().split(/\r?\n/);
  if(split(lines.shift()||"").join(",")!==workCommentHeader||!lines.length||lines.length>1000||text.length>500000)
    throw Error("请使用作品评论指定表头，每次 1 至 1000 行");
  return lines.map((line,i)=>{
    try{
      const row=split(line);
      if(row.length!==9)throw Error("请核对列数");
      const [store,platform,account,work,id,category,summary,status,proof]=row;
      if(merchant.test(store+platform+account+summary))throw Error("作品评论规则不套用到商家评价");
      if(!platforms.includes(platform))throw Error("评论平台仅限抖音、小红书、视频号");
      ownerForSocialRoute(store,platform,account);
      if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(work)||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id))
        throw Error("请使用作品编号和评论编号");
      if(!categories.includes(category)||!states.includes(status)||!safe(summary,80)||!safe(proof,40))
        throw Error("请核对评论分类、脱敏摘要、状态与凭证");
      return {store,platform,account:label(account),work,id,category,summary,status,proof:label(proof)};
    }catch(e){throw Error("第 "+(i+2)+" 行 · "+(e as Error).message);}
  });
}
export function readWorkComments(d:Ledger):WorkComment[]{
  const latest=(d.assets??[]).filter(a=>a.kind===workCommentKind||a.body.startsWith("评论归类 · ")).at(-1);
  if(!latest)return [];
  try{return parseWorkComments(workCommentHeader+"\n"+latest.body.split("\n").filter(l=>l.includes(",")).join("\n"));}
  catch{return [];}
}
export type WorkCommentPreview={added:WorkComment[];updated:WorkComment[]};
export const emptyWorkCommentPreview=():WorkCommentPreview=>({added:[],updated:[]});
export const workCommentPreviewCount=(preview:WorkCommentPreview)=>preview.added.length+preview.updated.length;
const sameComment=(a:WorkComment,b:WorkComment)=>a.store===b.store&&a.platform===b.platform&&a.account===b.account&&a.work===b.work&&a.id===b.id&&a.category===b.category&&a.summary===b.summary;
export function workCommentDelta(existing:WorkComment[],incoming:WorkComment[]):WorkCommentPreview{
  const known=new Map(existing.map(r=>[keyOf(r),r]));
  const added:WorkComment[]=[];
  const updated:WorkComment[]=[];
  for(const row of incoming){
    const old=known.get(keyOf(row));
    if(!old){known.set(keyOf(row),row);added.push(row);continue;}
    if(JSON.stringify(old)===JSON.stringify(row))continue;
    if(old.status==="已回复"&&row.status==="待回")throw Error("评论 "+row.id+" 已回复，禁止旧状态反转");
    if(old.status==="待回"&&row.status==="已回复"&&sameComment(old,row)&&row.proof&&row.proof!==old.proof){
      known.set(keyOf(row),row);updated.push(row);continue;
    }
    throw Error("同店同账号同作品评论有冲突，请核对 "+row.id);
  }
  return {added,updated};
}
export function applyWorkCommentPreview(existing:WorkComment[],preview:WorkCommentPreview){
  const checked=workCommentDelta(existing,[...preview.added,...preview.updated]);
  if(checked.added.length!==preview.added.length||checked.updated.length!==preview.updated.length)
    throw Error("评论预览已过期，请重新核对");
  const known=new Map(existing.map(r=>[keyOf(r),r]));
  for(const row of preview.updated)known.set(keyOf(row),row);
  for(const row of preview.added)known.set(keyOf(row),row);
  return [...known.values()];
}
const rank=(category:string)=>categories.indexOf(category);
export function planWorkReplies(rows:WorkComment[]){
  const groups=new Map<string,WorkComment[]>();
  for(const row of rows){
    const key=workKey(row);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key)!.push(row);
  }
  return [...groups.entries()].map(([key,list])=>{
    const unique=[...new Map(list.map(r=>[r.id,r])).values()];
    const replied=unique.filter(r=>r.status==="已回复");
    const pending=unique.filter(r=>r.status!=="已回复").sort((a,b)=>rank(a.category)-rank(b.category)||a.id.localeCompare(b.id));
    if(unique.length<3)return {key,total:unique.length,quota:0,replied:replied.length,picked:[] as WorkComment[],status:"少于3条不回",text:key+" · 有效评论 "+unique.length+" 条，少于 3 条不回"};
    const quota=Math.max(1,Math.round(unique.length*0.2));
    const need=Math.max(0,quota-replied.length);
    const picked=pending.slice(0,need);
    const text=key+" · 有效评论 "+unique.length+" 条 · 已回复 "+replied.length+" · 约20%择优 "+quota+" · 本次拟答 "+picked.length+" · 去重后不重复回复";
    return {key,total:unique.length,quota,replied:replied.length,picked,status:need?"拟答":"已回复已满额",text};
  });
}
export function commentAsset(d:Ledger,rows:WorkComment[],now=Date.now(),updates:WorkComment[]=[]):Asset{
  const body=["评论归类 · 作品评论，不套用商家评价",...rows.map(r=>[r.store,r.platform,r.account,r.work,r.id,r.category,r.summary,r.status,r.proof].join(",")),
    ...updates.map(r=>"更新 · "+r.id+" · 待回→已回复 · 凭证 "+r.proof),
    ...planWorkReplies(rows).map(g=>g.text),
    "边界 · 拟答仅本机草稿，不自动回复，授权发布须另走原审批。统计与成交证据分开，评论互动不能推断成交。"].join("\n");
  const previous=(d.assets??[]).filter(a=>a.kind===workCommentKind&&a.name==="作品评论归类");
  if(previous.some(a=>a.body===body))throw Error("相同评论归类已保存，请勿重复写入");
  return {id:crypto.randomUUID(),group:"",kind:workCommentKind,name:"作品评论归类",version:previous.length+1,body,at:now};
}
export function keywordIntent(keyword:string,title:string,body:string){
  if(!safe(keyword,32)||!safe(title,120)||!safe(body,200))throw Error("请填写脱敏关键词、标题和正文");
  const intent=/预约|订座|包间/.test(keyword+title)?"预约意向":/地址|路线|怎么去|在哪/.test(keyword+title)?"到店路线":/怎么选|哪家|比较/.test(keyword+title)?"比较选择":/避坑|别踩|误区/.test(keyword+title)?"避坑提醒":"了解主题";
  return {
    intent,
    titleHint:"标题可保留「"+keyword+"」，首屏直接回答检索问题，不写成交承诺。",
    bodyHint:"正文围绕「"+intent+"」补充可核对事实，统计只报已采集互动。",
    replyHint:"自然回复先确认问题，再给可公开信息；不把点赞收藏说成到店或成交。",
    stats:"统计口径仅限已导入互动，缺数留空。",
    deal:"成交证据须另附核销或到店凭证，本条检索建议不含成交推断。",
  };
}
export function xiaojingHandoffNote(need:boolean,owner:string){
  if(!need)return "创作由品牌负责人 "+owner+" 管理，本次无需小鲸";
  return "需小鲸协作 · 经 01 现有邮件单交接 · 原附件回读 · 不新增 Dot 席或登录 · 本页不外发";
}
const ORDER_ID=/^PRISM-(CHAT|ART)-[A-F0-9]{8}-[A-F0-9]{4}$/;
const SHA256=/^[a-f0-9]{64}$/;
export type XiaojingChat={providerId?:string|null;accountUuid:string};
export type XiaojingTask={id:string;dedupeKey?:string;title:string;content:string};
export type XiaojingLedgerHit={uuid:string;ledger:MailLedger};
export const xiaojingLinkKind="邮件工单关联";
export function mailDispatchPrefix(orderId:string){
  return "01 总控，邮件协作单 "+orderId+"。";
}
function formalMailTasks(orderId:string,tasks:XiaojingTask[]){
  const prefix=mailDispatchPrefix(orderId);
  return tasks.filter(task=>task.dedupeKey===orderId||(task.content||"").startsWith(prefix));
}
function parseXiaojingLink(body:string){
  const matched=body.match(/^邮件工单关联 · 单号 (PRISM-(?:CHAT|ART)-[A-F0-9]{8}-[A-F0-9]{4}) · 工单 ([^\s]+) · 01账本 ([^\s]+)$/);
  return matched?{orderId:matched[1],taskId:matched[2],uuid:matched[3]}:null;
}
export function readXiaojingLinks(d:{assets?:Asset[]}){
  return (d.assets??[]).filter(asset=>asset.kind===xiaojingLinkKind).map(asset=>parseXiaojingLink(asset.body)).filter((row):row is {orderId:string;taskId:string;uuid:string}=>!!row);
}
export function resolveXiaojingTask(orderId:string,tasks:XiaojingTask[],assets:Asset[],ledgerUuid:string){
  const formal=formalMailTasks(orderId,tasks);
  if(formal.length>1)throw Error("两工单冲突，不得把提及当关联");
  const links=readXiaojingLinks({assets}).filter(row=>row.orderId===orderId);
  if(links.length>1)throw Error("两工单冲突，同一邮件单存在多条关联");
  if(links.length===1){
    if(links[0].uuid!==ledgerUuid)throw Error("01 账本来源不符，不得声称原附件回读");
    const linked=tasks.find(task=>task.id===links[0].taskId);
    if(!linked)throw Error("对应任务不存在，不得声称原附件回读");
    if(formal.length===1&&formal[0].id!==linked.id)throw Error("两工单冲突，正式关联与页面关联不一致");
    return linked;
  }
  if(formal.length===1)return formal[0];
  throw Error("待关联：正式工单与 01 邮件单没有唯一明确关联，提及单号不算关联");
}
export function linkXiaojingTask(d:Ledger,input:{orderId:string;taskId:string;uuid:string;tasks:XiaojingTask[];ledgers:XiaojingLedgerHit[]},now=Date.now()):Asset{
  if(!ORDER_ID.test(input.orderId))throw Error("请使用 01 现有邮件单编号回读原附件");
  const found=input.ledgers.flatMap(hit=>hit.ledger.orders.filter(order=>order.id===input.orderId).map(order=>({hit,order})));
  if(found.length!==1)throw Error(found.length?"错单：同一编号出现在多份邮件账":"邮件单不存在，不能关联");
  if(found[0].hit.uuid!==input.uuid||found[0].order.uuid!==input.uuid)throw Error("01 账本来源不符，不能关联");
  const task=input.tasks.find(row=>row.id===input.taskId);
  if(!task)throw Error("对应任务不存在，不能关联");
  const existing=readXiaojingLinks(d).filter(row=>row.orderId===input.orderId);
  if(existing.some(row=>row.taskId===input.taskId&&row.uuid===input.uuid))throw Error("相同邮件工单关联已保存，请勿重复写入");
  if(existing.length)throw Error("两工单冲突，同一邮件单已关联其他工单");
  const formal=formalMailTasks(input.orderId,input.tasks);
  if(formal.length>1)throw Error("两工单冲突，不得把提及当关联");
  if(formal.length===1&&formal[0].id!==input.taskId)throw Error("两工单冲突，正式关联与页面关联不一致");
  return {id:crypto.randomUUID(),group:"",kind:xiaojingLinkKind,name:input.orderId,version:1,at:now,
    body:"邮件工单关联 · 单号 "+input.orderId+" · 工单 "+input.taskId+" · 01账本 "+input.uuid};
}
export function mailLedgerStorageKey(ownerKey:string,deviceId:string,uuid:string){
  return "prism:mail:1:"+JSON.stringify([ownerKey,deviceId,uuid])+":ledger";
}
export function collectXiaojingLedgers(storage:StorageLike,ownerKey:string,deviceId:string,chats:XiaojingChat[]):XiaojingLedgerHit[]{
  const hits:XiaojingLedgerHit[]=[];
  for(const chat of chats){
    if(chat.providerId&&chat.providerId!=="muse")continue;
    if(!chat.accountUuid)continue;
    const loaded=readMailLedger(storage,mailLedgerStorageKey(ownerKey,deviceId,chat.accountUuid));
    if(loaded.status==="accepted")hits.push({uuid:chat.accountUuid,ledger:loaded.ledger});
  }
  return hits;
}
async function sha256Hex(bytes:Uint8Array){
  const exact=new Uint8Array(bytes.byteLength);
  exact.set(bytes.subarray(0,bytes.byteLength));
  const digest=await crypto.subtle.digest("SHA-256",exact);
  return [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,"0")).join("");
}
export async function readbackXiaojingAttachment(input:{
  orderId:string;sha256:string;ownerKey:string;deviceId:string;
  ledgers:XiaojingLedgerHit[];tasks:XiaojingTask[];bytes:Uint8Array|null;assets?:Asset[];
}){
  const {orderId,sha256,ownerKey,deviceId,ledgers,tasks,bytes}=input;
  const assets=input.assets??[];
  if(!ORDER_ID.test(orderId))throw Error("请使用 01 现有邮件单编号回读原附件");
  if(!SHA256.test(sha256))throw Error("原附件回读须提供 SHA256，不得改图或外发");
  if(!bytes||!bytes.length)throw Error("无可读原件，不得声称原附件回读");
  const actual=await sha256Hex(bytes);
  if(actual!==sha256)throw Error("伪摘要与原件字节不符，不得声称原附件回读");
  const found=ledgers.flatMap(hit=>hit.ledger.orders.filter(order=>order.id===orderId).map(order=>({hit,order})));
  if(!found.length)throw Error("邮件单不存在，不得声称原附件回读");
  if(found.length>1)throw Error("错单：同一编号出现在多份邮件账，不得声称原附件回读");
  const {hit,order}=found[0];
  if(hit.ledger.conflicts.some(row=>row.orderId===orderId))throw Error("错单：邮件账已记录冲突，不得声称原附件回读");
  if(order.ownerKey!==ownerKey||order.deviceId!==deviceId||order.uuid!==hit.uuid)
    throw Error("回件归属不符，不得声称原附件回读");
  const task=resolveXiaojingTask(orderId,tasks,assets,hit.uuid);
  const rounds=roundsOfOrder(order);
  const active=activeRoundOf(order);
  if(active.stage!=="replied"){
    if(rounds.some(row=>row.round<active.round&&row.stage==="replied"))
      throw Error("迟到旧版回件不能替代当前批准版本");
    throw Error("当前批准版本尚未回件，不得声称原附件回读");
  }
  const inbound=(order.attachments??[]).filter(row=>row.direction==="in"&&row.orderRef===orderId);
  const attachment=inbound.find(row=>row.hash===sha256);
  if(!attachment){
    const foreign=ledgers.some(row=>row.ledger.orders.some(other=>other.id!==orderId&&(other.attachments??[]).some(item=>item.hash===sha256)));
    throw Error(foreign?"错单：附件不属于该邮件单":"该邮件单没有匹配的回件附件");
  }
  if(rounds.length>1&&attachment.addedAt<active.createdAt)throw Error("迟到旧版附件不能替代当前批准版本");
  if(attachment.byteSize!=null&&attachment.byteSize!==bytes.length)throw Error("原件字节数与台账不符，不得声称原附件回读");
  return "原附件回读 · "+orderId+" · 任务 "+task.id+" · 01账本 "+hit.uuid+" · 批准版本 第"+active.round+"轮 · SHA256 "+sha256+" · 字节 "+bytes.length+" · 未外发";
}
export function renderWorkOpsPanel(d:Ledger,write:boolean,preview:WorkCommentPreview,tasks:XiaojingTask[]=[]){
  const saved=readWorkComments(d);
  const plans=planWorkReplies(saved);
  const pending=workCommentPreviewCount(preview);
  const importer=write?`<details ${pending?"open":""}><summary>导入作品评论并归类</summary>
    <p>按店、账号、单作品导入抖音、小红书、视频号评论。少于 3 条不回，达到 3 条约 20% 择优且去重，已回复计入。待回改已回复须带新凭证，禁止旧状态反转。不套用到商家评价，不自动回复。</p>
    <code>${workCommentHeader}</code>
    <form data-biz-form="workComments" autocomplete="off"><label>本地 CSV<input name="file" type="file" accept=".csv,text/csv" required></label><button class="pr-btn ghost" type="submit">去重并预览</button></form>
    ${pending?`<h4>待新增 ${preview.added.length} 条 · 待更新 ${preview.updated.length} 条作品评论</h4>${preview.added.map(r=>`<p>${[r.store,r.platform,r.account,r.work,r.id,r.category,r.summary,r.status].join(" · ")}</p>`).join("")}${preview.updated.map(r=>`<p>更新 · ${r.id} · 待回→已回复 · ${r.proof}</p>`).join("")}
      <form data-biz-form="confirmWorkComments" autocomplete="off"><label><input name="confirmed" type="checkbox" required>已确认范围、授权和脱敏</label><button class="pr-btn ghost" type="submit">确认导入评论</button></form>`:""}</details>`:"";
  return `<details ${saved.length||pending?"open":""}><summary>作品评论归类与拟答</summary>
    ${importer}
    <p>已收录 ${saved.length} 条作品评论 · 分组 ${plans.length}</p>
    ${plans.map(g=>`<p>${g.text}</p>${g.picked.map(r=>`<p>拟答 · ${r.category} · ${r.summary} · ${r.proof}</p>`).join("")}`).join("")||"<p>尚未导入作品评论。</p>"}
    ${write?`<form data-biz-form="keywordIntent" autocomplete="off">
      <label>检索关键词<input name="keyword" maxlength="32" required></label>
      <label>作品标题<input name="title" maxlength="120" required></label>
      <label>正文摘要<input name="body" maxlength="200" required></label>
      <button class="pr-btn ghost" type="submit">分开给出检索意图与回复建议</button>
    </form>
    <p>正式工单须以 dedupeKey 或「01 总控，邮件协作单 编号。」派单正文唯一关联；标题或正文提及单号不算关联。没有可核关联时显示待关联。</p>
    ${readXiaojingLinks(d).map(row=>`<p>已关联 · ${row.orderId} · 工单 ${row.taskId} · 01账本 ${row.uuid}</p>`).join("")||"<p>待关联 · 尚无作品页确认的邮件工单关联</p>"}
    <form data-biz-form="xiaojingLink" autocomplete="off">
      <label>01 邮件单编号<input name="orderId" maxlength="32" required placeholder="PRISM-ART-XXXXXXXX-XXXX"></label>
      <label>正式工单<select name="taskId" required><option value="">请选择</option>${tasks.map(task=>`<option value="${task.id}">${task.id}</option>`).join("")}</select></label>
      <label><input name="confirmed" type="checkbox" required>已核对该工单与 01 邮件账来源，提及单号不算关联</label>
      <button class="pr-btn ghost" type="submit">确认邮件工单关联</button>
    </form>
    <form data-biz-form="xiaojingReadback" autocomplete="off">
      <label>01 邮件单编号<input name="orderId" maxlength="32" required placeholder="PRISM-ART-XXXXXXXX-XXXX"></label>
      <label>原附件 SHA256<input name="sha256" maxlength="64" required></label>
      <label>原附件原件<input name="file" type="file" required></label>
      <button class="pr-btn ghost" type="submit">按邮件账回读原附件</button>
    </form>`:"<p>只读身份可查看评论归类，回读原附件需写入权限。</p>"}
  </details>`;
}
