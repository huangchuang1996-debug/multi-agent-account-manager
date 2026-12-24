import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const bundle=await build({stdin:{contents:'export * from "./src/prism-business-social"; export * from "./src/prism-business-topic"; export * from "./src/prism-c24-g03-ops"; export * from "./src/prism-business"; export {blankLedger,saveLedger,readLedger,ledgerKey} from "./src/prism-business-data";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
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
    const file=text=>({size:text.length,text:async()=>text});
    await submit("workComments",{},file(csv(comment("c1"),comment("c2"),comment("c3"))));
    assert.match(p.renderBusiness(s,"topics"),/待新增 3 条作品评论/);
    await submit("confirmWorkComments",{confirmed:"on"});
    assert.equal(p.readWorkComments(p.readLedger(s)).length,3);
    assert.match(p.renderBusiness(s,"topics"),/已收录 3 条作品评论/);
    await submit("workComments",{},file(csv(comment("c1"),comment("c2"),comment("c3"))));
    assert.match(notices.at(-1),/无需重复/);
    await submit("workComments",{},file(csv(comment("c1"),comment("c2"),comment("c3"),comment("c4"))));
    assert.match(p.renderBusiness(s,"topics"),/待新增 1 条作品评论/);
    await submit("confirmWorkComments",{confirmed:"on"});
    assert.equal(p.readWorkComments(p.readLedger(s)).length,4);
    await submit("keywordIntent",{keyword:"包间预约",title:"带娃聚餐怎么选",body:"先看包间"});
    assert.match(notices.at(-1),/预约意向/);
    assert.match(notices.at(-1),/不含成交推断/);
    await submit("xiaojingReadback",{orderId:"PRISM-ART-ABCDEF12-3456",sha256:"ab".repeat(32)});
    assert.match(notices.at(-1),/原附件回读/);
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
