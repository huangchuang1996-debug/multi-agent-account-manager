import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const bundle=await build({stdin:{contents:'export * from "./src/prism-business-social"; export * from "./src/prism-business-topic"; export * from "./src/prism-c24-g03-ops"; export * from "./src/prism-business"; export {blankLedger,saveLedger,readLedger,ledgerKey} from "./src/prism-business-data"; export {emptyMailLedger,upsertMailOrder,markMailOrderSent,matchMailReceipt,attachMailOrderImage,writeMailLedger} from "./src/prism-mail-ledger";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};

const comment=(id,over={})=>["苏杭汇","抖音","苏杭汇抖音A","D1",id,over.category||"提问",over.summary||"怎么预约",over.status||"待回",over.proof||("评"+id)].join(",");
const csv=(...rows)=>[p.workCommentHeader,...rows].join("\n");
const socialRow="抖音,D1,视频,家庭聚餐,带娃聚餐怎么选,2025-04-02,2025-04-04,80,50,8,授权,凭证甲,实景展示包间,提问,如何预约包间,评论索引乙";
const topicValues={store:"苏杭汇",account:"苏杭汇抖音A",owner:"04",visual:"",audience:"周末亲子",trial:"前三秒给答案",control:"门店外景",proof:"实拍凭证",intent:"预约咨询",window:"7 天",originChecked:"on",commentChecked:"on",confirmed:"on"};

test("复现并纠正表单强制视觉交 Dot，旧稿 Dot 仍兼容",()=>{
  const rows=p.parseSocial(p.enrichedSocialHeader+"\n"+socialRow);
  const html=p.topicForm(p.blankLedger(),rows[0]);
  assert.doesNotMatch(html,/value="Dot" readonly|视觉原件交 Dot/);
  assert.match(html,/创作由品牌负责人管理/);
  assert.match(html,/01 现有邮件单/);
  const d=p.blankLedger(); d.social=rows;
  const fresh=p.draftFromTopic(d,p.analyzeSocial(rows)[0],k=>topicValues[k]??"");
  assert.match(fresh.body,/创作由品牌负责人 04 管理/);
  assert.doesNotMatch(fresh.body,/视觉 Dot/);
  const legacy=p.draftFromTopic(d,p.analyzeSocial(rows)[0],k=>({...topicValues,visual:"Dot"}[k]??""));
  assert.match(legacy.body,/视觉 Dot/);
  assert.match(legacy.body,/旧记录兼容/);
  const mail=p.draftFromTopic(d,p.analyzeSocial(rows)[0],k=>({...topicValues,needXiaojing:"on"}[k]??""));
  assert.match(mail.body,/经 01 现有邮件单交接/);
  assert.match(mail.body,/不外发/);
  assert.throws(()=>p.draftFromTopic(d,p.analyzeSocial(rows)[0],k=>({...topicValues,visual:"DotX"}[k]??"")));
});

test("作品评论按店账号单作品归类，少于3条不回，约20%择优去重且已回复计入",()=>{
  assert.throws(()=>p.parseWorkComments(csv(comment("c1").replace("苏杭汇抖音A","05研究号"))),/研究号|隔离/);
  assert.throws(()=>p.parseWorkComments(csv(comment("c1").replace("抖音","大众点评"))),/商家评价|平台/);
  assert.throws(()=>p.parseWorkComments(csv(comment("c1").replace("苏杭汇,抖音,苏杭汇抖音A","苏杭汇,商家评价,苏杭汇抖音A"))),/商家评价/);
  assert.throws(()=>p.ownerForSocialRoute("海屿季","小红书","海屿季小红书"));
  assert.throws(()=>p.ownerForSocialRoute("芝小官","视频号","芝小官视频号"));
  const two=p.parseWorkComments(csv(comment("c1"),comment("c2")));
  assert.equal(p.planWorkReplies(two)[0].status,"少于3条不回");
  const five=p.parseWorkComments(csv(comment("c1"),comment("c2",{category:"求推荐"}),comment("c3",{category:"抱怨"}),comment("c4"),comment("c4"),comment("c5",{status:"已回复"})));
  const plan=p.planWorkReplies(five)[0];
  assert.equal(plan.total,5);
  assert.equal(plan.replied,1);
  assert.equal(plan.quota,1);
  assert.equal(plan.picked.length,0);
  const ten=p.parseWorkComments(csv(...Array.from({length:10},(_,i)=>comment("n"+i,{category:i%2?"抱怨":"提问"}))));
  const pick=p.planWorkReplies(ten)[0];
  assert.equal(pick.quota,2);
  assert.equal(pick.picked.length,2);
  assert.equal(new Set(pick.picked.map(r=>r.id)).size,2);
  const other=p.parseWorkComments(csv(comment("c1"),comment("z1").replace(",D1,",",D2,"),comment("z2").replace(",D1,",",D2,")));
  assert.equal(p.planWorkReplies(other).length,2);
});

test("同一评论待回改已回复可追溯更新，禁止旧状态反转和重复拟答",()=>{
  const pending=p.parseWorkComments(csv(comment("c1"),comment("c2"),comment("c3")));
  const first=p.planWorkReplies(pending)[0];
  assert.equal(first.picked.length,1);
  const picked=first.picked[0].id;
  const replied=p.parseWorkComments(csv(comment(picked,{status:"已回复",proof:"回执"+picked})));
  const delta=p.workCommentDelta(pending,replied);
  assert.equal(delta.added.length,0);
  assert.equal(delta.updated.length,1);
  const merged=p.applyWorkCommentPreview(pending,delta);
  const after=p.planWorkReplies(merged)[0];
  assert.equal(after.replied,1);
  assert.equal(after.picked.some(r=>r.id===picked),false);
  assert.throws(()=>p.workCommentDelta(merged,p.parseWorkComments(csv(comment(picked,{status:"待回",proof:"回执"+picked})))),/旧状态反转/);
  assert.throws(()=>p.workCommentDelta(pending,p.parseWorkComments(csv(comment("c1",{status:"已回复",proof:"评c1"})))),/冲突/);
});

test("检索意图、标题正文、自然回复、统计和成交证据分开",()=>{
  const note=p.keywordIntent("包间预约","带娃聚餐怎么选","先看包间再决定");
  assert.equal(note.intent,"预约意向");
  assert.match(note.titleHint,/包间预约/);
  assert.match(note.replyHint,/不把点赞收藏说成到店或成交/);
  assert.match(note.stats,/统计口径/);
  assert.match(note.deal,/不含成交推断/);
  assert.doesNotMatch(note.stats,/成交额|核销/);
  assert.throws(()=>p.keywordIntent("包间预约","带娃聚餐怎么选","电话13800138000"));
});

test("作品页可导入评论、刷新增量、回读原附件，评论稿不得当发布计划",async()=>{
  memory.clear();
  const s={localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},accounts:[],groupChats:[],workOrders:[]};
  const d=p.blankLedger();
  d.social=p.parseSocial(p.enrichedSocialHeader+"\n"+socialRow);
  p.saveLedger(s,p.ledgerKey(s),d);
  const html=p.renderBusiness(s,"topics");
  assert.match(html,/作品评论归类与拟答/);
  assert.match(html,/data-biz-form="workComments"/);
  assert.match(html,/创作由品牌负责人管理/);
  const originalDoc=globalThis.document,originalForm=globalThis.FormData;
  const notices=[];
  try{
    globalThis.FormData=class{constructor(el){return new Map(Object.entries(el.values));}};
    const submit=async(name,values={},file=null)=>{
      const el={dataset:{bizForm:name},values,querySelector:()=>file?{files:[file]}:null};
      const root={isConnected:true,dataset:{bizRev:String(p.readLedger(s).revision)},querySelector:()=>null,querySelectorAll:q=>q==="form[data-biz-form]"?[el]:[]};
      globalThis.document={querySelector:()=>root};
      p.bindBusiness({getState:()=>s,rerender(){},notice:m=>notices.push(m),invoke(){assert.fail("禁止调用外部工具")}});
      await el.onsubmit({preventDefault(){}});
    };
    const file=text=>({size:text.length,text:async()=>text,arrayBuffer:async()=>new TextEncoder().encode(text).buffer});
    await submit("workComments",{},file(csv(comment("c1"),comment("c2"),comment("c3"))));
    assert.match(p.renderBusiness(s,"topics"),/待新增 3 条/);
    await submit("confirmWorkComments",{confirmed:"on"});
    assert.equal(p.readWorkComments(p.readLedger(s)).length,3);
    assert.match(p.renderBusiness(s,"topics"),/已收录 3 条作品评论/);
    await submit("workComments",{},file(csv(comment("c1"),comment("c2"),comment("c3"))));
    assert.match(notices.at(-1),/无需重复/);
    await submit("workComments",{},file(csv(comment("c1"),comment("c2"),comment("c3"),comment("c4"))));
    assert.match(p.renderBusiness(s,"topics"),/待新增 1 条/);
    await submit("confirmWorkComments",{confirmed:"on"});
    assert.equal(p.readWorkComments(p.readLedger(s)).length,4);
    await submit("workComments",{},file(csv(comment("c1",{status:"已回复",proof:"回执c1"}))));
    assert.match(p.renderBusiness(s,"topics"),/待更新 1 条/);
    await submit("confirmWorkComments",{confirmed:"on"});
    assert.equal(p.readWorkComments(p.readLedger(s)).find(r=>r.id==="c1").status,"已回复");
    assert.match(p.readLedger(s).assets.filter(a=>a.kind==="评论归类").at(-1).body,/更新 · c1 · 待回→已回复/);
    await submit("keywordIntent",{keyword:"包间预约",title:"带娃聚餐怎么选",body:"先看包间"});
    assert.match(notices.at(-1),/预约意向/);
    assert.match(notices.at(-1),/不含成交推断/);
    await submit("xiaojingReadback",{orderId:"PRISM-ART-00000000-0000",sha256:"0".repeat(64)});
    assert.match(notices.at(-1),/无可读原件|不存在|不得声称/);
    assert.doesNotMatch(notices.at(-1)||"",/^原附件回读/);
    await submit("xiaojingReadback",{orderId:"bad",sha256:"ab".repeat(32)});
    assert.match(notices.at(-1),/邮件单编号/);
    const asset=p.readLedger(s).assets.find(a=>a.kind==="评论归类");
    await submit("plan",{store:"苏杭汇",platform:"抖音",alias:"苏杭汇抖音A",goal:"预约咨询",owner:"04",asset:asset.id,review:"2099-04-12T12:00"});
    assert.match(notices.at(-1),/授权发布须另走原审批/);
    assert.equal(p.readLedger(s).plans.length,0);
  }finally{
    globalThis.document=originalDoc;globalThis.FormData=originalForm;
  }
});

async function sha256Hex(bytes){
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  return [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,"0")).join("");
}

function seedMail(s,orderId,bytes,over={}){
  const uuid=over.uuid||"muse-01";
  const ownerKey=over.ownerKey||"single";
  const deviceId=over.deviceId||String(s.localDeviceId);
  const hash=over.hash;
  let ledger=p.emptyMailLedger(1000);
  ledger=p.upsertMailOrder(ledger,{id:orderId,muse:"ops@muse.ai",dot:"whale@dotmail.com",follow:false,brief:"出原图",stage:"draft",createdAt:1000,ownerKey,deviceId,uuid},1000).ledger;
  ledger=p.markMailOrderSent(ledger,orderId,1100).ledger;
  if(over.reply!==false)ledger=p.matchMailReceipt(ledger,orderId,"回件 "+orderId,over.repliedAt||1200).ledger;
  if(over.attach!==false)ledger=p.attachMailOrderImage(ledger,orderId,{direction:"in",hash,byteSize:over.byteSize??bytes.length},over.attachedAt||1200).ledger;
  if(over.followBrief){
    ledger=p.upsertMailOrder(ledger,{id:orderId,muse:"ops@muse.ai",dot:"whale@dotmail.com",follow:true,brief:over.followBrief,stage:"draft",createdAt:over.followAt||2000,ownerKey,deviceId,uuid},over.followAt||2000).ledger;
  }
  p.writeMailLedger(localStorage,p.mailLedgerStorageKey(ownerKey,deviceId,uuid),ledger,3000);
  s.cueDirectChats=[{providerId:"muse",accountUuid:uuid,messages:[]}];
  s.workOrders=over.task===false?[]:over.tasks||[{id:"task-"+orderId,dedupeKey:orderId,title:"小鲸协作",content:p.mailDispatchPrefix(orderId)+"仅用自己的 Muse 邮箱",status:"done"}];
  return hash;
}

test("正式回读复用 01 邮件账、任务和原件字节，缺证不得声称回读",async()=>{
  memory.clear();
  const s={localDeviceId:"dev-c24",settings:{teamModeEnabled:false},accounts:[],groupChats:[],workOrders:[],cueDirectChats:[]};
  const d=p.blankLedger();
  d.social=p.parseSocial(p.enrichedSocialHeader+"\n"+socialRow);
  p.saveLedger(s,p.ledgerKey(s),d);
  const originalDoc=globalThis.document,originalForm=globalThis.FormData;
  const notices=[];
  try{
    globalThis.FormData=class{constructor(el){return new Map(Object.entries(el.values));}};
    const submit=async(name,values={},file=null)=>{
      const el={dataset:{bizForm:name},values,querySelector:()=>file?{files:[file]}:null};
      const root={isConnected:true,dataset:{bizRev:String(p.readLedger(s).revision)},querySelector:()=>null,querySelectorAll:q=>q==="form[data-biz-form]"?[el]:[]};
      globalThis.document={querySelector:()=>root};
      p.bindBusiness({getState:()=>s,rerender(){},notice:m=>notices.push(m),invoke(){assert.fail("禁止调用外部工具")}});
      await el.onsubmit({preventDefault(){}});
    };
    const bytes=new TextEncoder().encode("xiaojing-original-bytes");
    const hash=await sha256Hex(bytes);
    const file={size:bytes.length,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),text:async()=>""};
    const orderId="PRISM-ART-ABCDEF12-3456";
    await assert.rejects(()=>p.readbackXiaojingAttachment({orderId:"PRISM-ART-00000000-0000",sha256:"0".repeat(64),ownerKey:"single",deviceId:s.localDeviceId,ledgers:[],tasks:[],bytes:null}),/无可读原件|不存在/);
    await submit("xiaojingReadback",{orderId,sha256:hash},file);
    assert.match(notices.at(-1),/不存在|不得声称/);
    seedMail(s,orderId,bytes,{hash,task:false});
    await submit("xiaojingReadback",{orderId,sha256:hash},file);
    assert.match(notices.at(-1),/待关联/);
    seedMail(s,orderId,bytes,{hash});
    await submit("xiaojingReadback",{orderId,sha256:"ab".repeat(32)},file);
    assert.match(notices.at(-1),/伪摘要/);
    const other=new TextEncoder().encode("other-bytes");
    await submit("xiaojingReadback",{orderId,sha256:hash},{size:other.length,arrayBuffer:async()=>other.buffer.slice(other.byteOffset,other.byteOffset+other.byteLength),text:async()=>""});
    assert.match(notices.at(-1),/伪摘要/);
    localStorage.removeItem(p.mailLedgerStorageKey("single",s.localDeviceId,"muse-01"));
    seedMail(s,orderId,bytes,{hash,ownerKey:"team:other"});
    s.cueDirectChats=[{providerId:"muse",accountUuid:"muse-01",messages:[]}];
    await submit("xiaojingReadback",{orderId,sha256:hash},file);
    assert.match(notices.at(-1),/不存在|归属/);
    seedMail(s,orderId,bytes,{hash,followBrief:"再出一版",followAt:2000,attachedAt:1200,repliedAt:1200});
    await submit("xiaojingReadback",{orderId,sha256:hash},file);
    assert.match(notices.at(-1),/迟到旧版|尚未回件/);
    seedMail(s,orderId,bytes,{hash});
    await submit("xiaojingReadback",{orderId,sha256:hash},file);
    assert.match(notices.at(-1),/原附件回读/);
    assert.match(notices.at(-1),/批准版本 第1轮/);
    assert.match(notices.at(-1),/字节 /);
    assert.match(p.renderBusiness(s,"topics"),/原附件原件/);
    const padded=new Uint8Array(bytes.length+5);
    padded.set(bytes,3);
    const view=padded.subarray(3,3+bytes.length);
    assert.equal(view.byteOffset,3);
    seedMail(s,orderId,bytes,{hash});
    await submit("xiaojingReadback",{orderId,sha256:hash},{size:view.byteLength,arrayBuffer:async()=>view.buffer.slice(view.byteOffset,view.byteOffset+view.byteLength),text:async()=>""});
    assert.match(notices.at(-1),/原附件回读/);
  }finally{
    globalThis.document=originalDoc;globalThis.FormData=originalForm;
  }
});

test("提及单号、编号后多一位和两工单冲突不得误认任务，作品页可确认唯一关联",async()=>{
  memory.clear();
  const s={localDeviceId:"dev-c24-r2",settings:{teamModeEnabled:false},accounts:[],groupChats:[],workOrders:[],cueDirectChats:[]};
  const d=p.blankLedger();
  d.social=p.parseSocial(p.enrichedSocialHeader+"\n"+socialRow);
  p.saveLedger(s,p.ledgerKey(s),d);
  const originalDoc=globalThis.document,originalForm=globalThis.FormData;
  const notices=[];
  try{
    globalThis.FormData=class{constructor(el){return new Map(Object.entries(el.values));}};
    const submit=async(name,values={},file=null)=>{
      const el={dataset:{bizForm:name},values,querySelector:()=>file?{files:[file]}:null};
      const root={isConnected:true,dataset:{bizRev:String(p.readLedger(s).revision)},querySelector:()=>null,querySelectorAll:q=>q==="form[data-biz-form]"?[el]:[]};
      globalThis.document={querySelector:()=>root};
      p.bindBusiness({getState:()=>s,rerender(){},notice:m=>notices.push(m),invoke(){assert.fail("禁止调用外部工具")}});
      await el.onsubmit({preventDefault(){}});
    };
    const bytes=new TextEncoder().encode("xiaojing-original-bytes");
    const hash=await sha256Hex(bytes);
    const file={size:bytes.length,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),text:async()=>""};
    const orderId="PRISM-ART-ABCDEF12-3456";
    seedMail(s,orderId,bytes,{hash,tasks:[{id:"t-mention",title:"备注里提到 "+orderId,content:"无关说明",status:"done"}]});
    assert.match(p.renderBusiness(s,"topics"),/待关联/);
    await submit("xiaojingReadback",{orderId,sha256:hash},file);
    assert.match(notices.at(-1),/待关联|提及单号不算关联/);
    seedMail(s,orderId,bytes,{hash,tasks:[{id:"t-extra",title:"协作",content:"单号 "+orderId+"7 不是本单",status:"done"}]});
    await submit("xiaojingReadback",{orderId,sha256:hash},file);
    assert.match(notices.at(-1),/待关联|提及单号不算关联/);
    seedMail(s,orderId,bytes,{hash,tasks:[
      {id:"t-a",dedupeKey:orderId,title:"正式甲",content:p.mailDispatchPrefix(orderId)+"甲",status:"done"},
      {id:"t-b",dedupeKey:orderId,title:"正式乙",content:p.mailDispatchPrefix(orderId)+"乙",status:"done"},
    ]});
    await submit("xiaojingReadback",{orderId,sha256:hash},file);
    assert.match(notices.at(-1),/两工单冲突/);
    seedMail(s,orderId,bytes,{hash,task:false});
    s.workOrders=[{id:"task-link",title:"待确认工单",content:"人工核对后关联",status:"pending"}];
    await submit("xiaojingLink",{orderId,taskId:"task-link",confirmed:"on"});
    assert.match(p.renderBusiness(s,"topics"),/已关联 · PRISM-ART-ABCDEF12-3456 · 工单 task-link · 01账本 muse-01/);
    await submit("xiaojingReadback",{orderId,sha256:hash},file);
    assert.match(notices.at(-1),/原附件回读/);
    assert.match(notices.at(-1),/任务 task-link/);
    assert.match(notices.at(-1),/01账本 muse-01/);
  }finally{
    globalThis.document=originalDoc;globalThis.FormData=originalForm;
  }
});
