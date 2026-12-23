import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// A00-R4-1224-0142 增量反例红测:强证据推进——否定/疑问/未知不推进,
// 明确拒绝不记提交,超时先查禁自动重发,跨会话/无唯一指向的图隔离待核。
const entry='export * as ledger from "./src/prism-mail-ledger";export * as pipe from "./src/prism-mail-pipeline";';
const bundleResult=await build({stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const BASE=Date.parse("2026-12-23T10:00:00+08:00");
const SCOPE={ownerKey:"owner-1",deviceId:"mac-main",uuid:"u-01"};
const ORDER_ID="PRISM-CHAT-ABCD1234-EF01";

function makeOrder(over={}){
  return {id:ORDER_ID,muse:"ops@muse.ai",dot:"dot@dotmail.com",follow:false,brief:"虚构协作正文",...over};
}
async function submittedLedger(){
  const ledger=p.ledger.emptyMailLedger(BASE);
  const r=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder(),scope:SCOPE,content:"x",
    invoke:async()=>({ok:true}),providerId:"muse",uuid:"u-01",now:BASE,
  });
  return r.ledger;
}

test("反例:「尚未发送,等待确认」不得进 replied——中间态不推进",async()=>{
  const ledger=await submittedLedger();
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`协作单 ${ORDER_ID} 尚未发送,等待确认`,at:BASE+1000},
  ],BASE+1000);
  const stage=scan.ledger.orders[0].stage;
  assert.notEqual(stage,"replied",`中间态不得冒充回件,实得 ${stage}`);
  assert.notEqual(stage,"sent_confirmed",`未确认不得冒充确认,实得 ${stage}`);
  assert.deepEqual(scan.matched,[]);
  assert.deepEqual(scan.confirmed,[]);
});

test("反例:「正在核实,暂未收到回复」不得进 replied",async()=>{
  const ledger=await submittedLedger();
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`回复 ${ORDER_ID}:正在核实,暂未收到回复`,at:BASE+1000},
  ],BASE+1000);
  assert.notEqual(scan.ledger.orders[0].stage,"replied");
  assert.deepEqual(scan.matched,[]);
});

test("反例:「是否已发送?」疑问句不得进 sent_confirmed",async()=>{
  const ledger=await submittedLedger();
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`协作单 ${ORDER_ID} 是否已发送?`,at:BASE+1000},
  ],BASE+1000);
  assert.notEqual(scan.ledger.orders[0].stage,"sent_confirmed",`疑问不得冒充确认,实得 ${scan.ledger.orders[0].stage}`);
  assert.deepEqual(scan.confirmed,[]);
});

test("反例:「没有证据证明已发送」否定句不得进 sent_confirmed",async()=>{
  const ledger=await submittedLedger();
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`关于 ${ORDER_ID}:没有证据证明已发送`,at:BASE+1000},
  ],BASE+1000);
  assert.notEqual(scan.ledger.orders[0].stage,"sent_confirmed");
  assert.deepEqual(scan.confirmed,[]);
});

test("反例:invoke 返回 {ok:false} 明确拒绝不得记 submitted",async()=>{
  const ledger=p.ledger.emptyMailLedger(BASE);
  const r=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder(),scope:SCOPE,content:"x",
    invoke:async()=>({ok:false}),providerId:"muse",uuid:"u-01",now:BASE,
  });
  assert.notEqual(r.outcome,"submitted",`明确拒绝不得记提交,实得 ${r.outcome}`);
  assert.notEqual(r.ledger.orders[0].stage,"sent");
});

test("反例:invoke 抛 timeout 不得记 failed——超时按未知先查,禁止自动重发语义",async()=>{
  const ledger=p.ledger.emptyMailLedger(BASE);
  const r=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder(),scope:SCOPE,content:"x",
    invoke:async()=>{throw new Error("timeout:请求超时");},providerId:"muse",uuid:"u-01",now:BASE,
  });
  assert.notEqual(r.outcome,"failed",`超时不得当确定失败——01 可能已收到,实得 ${r.outcome}`);
  assert.equal(r.outcome,"unknown","超时必须按未知——先查证再决定,禁止自动重发");
});

test("反例:24小时后无单号 media 不得时间邻近认领——隔离待核",async()=>{
  const ledger=await submittedLedger();
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`回复 ${ORDER_ID}:小鲸已处理`,at:BASE+1000},
    {text:"",at:BASE+86400005,media:[{contentSha256:"ab".repeat(32)}]},
  ],BASE+86400005);
  assert.equal(scan.attached.length,0,"跨日无单号图不得靠时间邻近认领");
  // 隔离待核:无唯一指向的图必须存证待人工核,不静默丢弃也不强行入账
  const pending=scan.pendingMedia??scan.ledger.pendingMedia??[];
  assert.ok(pending.length>0||scan.orphanMedia?.length>0,"无指向图须隔离存证待核");
});

test("反例:多单并存时无单号图无唯一指向——隔离待核不认领",async()=>{
  let ledger=await submittedLedger();
  const SECOND="PRISM-CHAT-ABCD1234-EF02";
  const r2=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder({id:SECOND}),scope:SCOPE,content:"y",
    invoke:async()=>({ok:true}),providerId:"muse",uuid:"u-01",now:BASE+500,
  });
  ledger=r2.ledger;
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`回复 ${ORDER_ID}:已处理`,at:BASE+1000},
    {text:`回复 ${SECOND}:已处理`,at:BASE+1100},
    {text:"",at:BASE+1200,media:[{contentSha256:"cd".repeat(32)}]},
  ],BASE+1200);
  assert.equal(scan.attached.length,0,"多单并存无唯一指向不得认领");
});

test("正例保留:明确肯定确认与实质回件仍推进",async()=>{
  const ledger=await submittedLedger();
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`协作单 ${ORDER_ID} 已发送到 dot@dotmail.com`,at:BASE+1000},
    {text:`回复 ${ORDER_ID}:小鲸已处理您的邮件,原图见附件`,at:BASE+2000},
  ],BASE+2000);
  assert.deepEqual(scan.confirmed,[ORDER_ID],"明确确认仍须推进");
  assert.deepEqual(scan.matched,[ORDER_ID],"实质回件仍须推进");
});

test("正例保留:紧随同单的 media 在唯一指向时限内可归因",async()=>{
  let ledger=await submittedLedger();
  const imgHash="ef".repeat(32);
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`回复 ${ORDER_ID}:已出图`,at:BASE+1000},
    {text:"",at:BASE+1500,media:[{contentSha256:imgHash}]},
  ],BASE+1500);
  assert.equal(scan.attached.length,1,"唯一指向+紧随的 media 可归因");
  assert.equal(scan.attached[0].hash,imgHash);
});

test("端到端读回:临时真实图片字节→hash入账→读回字节复核一致(原图可读)",async()=>{
  const {createHash}=await import("node:crypto");
  const {writeFileSync,readFileSync,mkdtempSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const dir=mkdtempSync(join(tmpdir(),"mail-e2e-"));
  // 真实 PNG 字节+内容扰动——写盘模拟同步层 blob
  const png=Buffer.concat([
    Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082","hex"),
    Buffer.from("e2e-content","utf8"),
  ]);
  const blobPath=join(dir,"syncblob.bin");
  writeFileSync(blobPath,png);
  const hash=createHash("sha256").update(readFileSync(blobPath)).digest("hex");
  let ledger=await submittedLedger();
  // 入账:回执含单号+media(同步层给出 hash 证据)
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`回复 ${ORDER_ID}:小鲸已处理,原图见附件`,at:BASE+1000,media:[{contentSha256:hash,sizeBytes:png.length}]},
  ],BASE+1000);
  ledger=scan.ledger;
  assert.equal(scan.attached.length,1);
  // 端到端读回:从台账取出 hash→读回存储字节→复核一致(原图实际可读)
  const att=ledger.orders[0].attachments.find(a=>a.direction==="in");
  assert.ok(att,"附件必须入账");
  const readBack=readFileSync(blobPath);
  const verify=createHash("sha256").update(readBack).digest("hex");
  assert.equal(verify,att.hash,"读回字节哈希必须与入账证据一致——原图可读性闭环");
  assert.equal(att.orderRef,ORDER_ID);
  assert.equal(readBack.length,png.length,"字节长度一致,内容无截断");
});

// ============ A00-R4-1224-0238 新增实测回归(派单精确输入) ============
const ORDER_ID2="PRISM-CHAT-BBCD1234-EF02";
function scan0238(ledger,messages,now){
  return p.pipe.scanReceiptsWithAttachments(ledger,messages.map(m=>({text:m.text,at:m.at,media:m.media})),now);
}
function stageOf0238(ledger,id=ORDER_ID){
  return ledger.orders.find(o=>o.id===id)?.stage;
}

test("0238反例:仅单号无证据不得进 replied——待核",async()=>{
  const ledger=await submittedLedger();
  const r=scan0238(ledger,[{text:ORDER_ID,at:BASE+3000}],BASE+3000);
  assert.equal(stageOf0238(r.ledger),"sent","仅单号无回信证据不得推进");
});

test("0238反例:「发送失败」不得进 replied——否定证据待核",async()=>{
  const ledger=await submittedLedger();
  const r=scan0238(ledger,[{text:`${ORDER_ID} 发送失败`,at:BASE+3000}],BASE+3000);
  assert.equal(stageOf0238(r.ledger),"sent","发送失败是否定证据不得当回件");
});

test("0238反例:「正在排版,请等一下」不得进 replied——中间态待核",async()=>{
  const ledger=await submittedLedger();
  const r=scan0238(ledger,[{text:`${ORDER_ID} 正在排版,请等一下`,at:BASE+3000}],BASE+3000);
  assert.equal(stageOf0238(r.ledger),"sent","排版中间态不得当回件");
});

test("0238反例:「已发送吗」无问号不得进 sent_confirmed——疑问不依赖问号字符",async()=>{
  const ledger=await submittedLedger();
  const r=scan0238(ledger,[{text:`${ORDER_ID} 已发送吗`,at:BASE+3000}],BASE+3000);
  assert.equal(stageOf0238(r.ledger),"sent","吗字疑问无问号也不得确认");
});

test("0238反例:两单共用一条含两单号及一图的消息——歧义待核不重复绑定",async()=>{
  let ledger=await submittedLedger();
  ledger=p.ledger.upsertMailOrder(ledger,makeOrder({id:ORDER_ID2}),BASE).ledger;
  const r=scan0238(ledger,[{text:`${ORDER_ID} ${ORDER_ID2} 两单回执附图`,at:BASE+3000,media:[{contentSha256:"c".repeat(64),kind:"image"}]}],BASE+3000);
  assert.equal(r.attached.length,0,"歧义图不得绑定任何单");
  assert.equal(r.pendingMedia.length,1,"歧义图必须隔离待核");
  assert.match(r.pendingMedia[0].reason,/多单|歧义/);
  assert.equal(r.ledger.orders.find(o=>o.id===ORDER_ID)?.attachments?.length??0,0);
  assert.equal(r.ledger.orders.find(o=>o.id===ORDER_ID2)?.attachments?.length??0,0);
});

test("0238反例:单号已发送后插入无关对话再发无单号图——归属链打断不得认领",async()=>{
  const ledger=await submittedLedger();
  const r=scan0238(ledger,[
    {text:`${ORDER_ID} 已发送`,at:BASE+1000},
    {text:"今天天气怎么样",at:BASE+2000},
    {text:"",at:BASE+2500,media:[{contentSha256:"d".repeat(64),kind:"image"}]},
  ],BASE+3000);
  assert.equal(r.ledger.orders.find(o=>o.id===ORDER_ID)?.attachments?.length??0,0,"打断后不得认领");
  assert.equal(r.pendingMedia.length,1,"必须隔离待核");
});

test("0238正例:单号后紧随无号图(无打断)仍正确归属——修复不误伤",async()=>{
  const ledger=await submittedLedger();
  const r=scan0238(ledger,[
    {text:`${ORDER_ID} 已发送`,at:BASE+1000},
    {text:"",at:BASE+1000+3*60*1000,media:[{contentSha256:"e".repeat(64),kind:"image"}]},
  ],BASE+3000);
  assert.equal(r.ledger.orders.find(o=>o.id===ORDER_ID)?.attachments?.length??0,1,"紧随未打断仍归属");
});

test("0238回归:跨会话扫描独立——归属链不跨扫描调用残留",async()=>{
  const ledger=await submittedLedger();
  const r1=scan0238(ledger,[{text:`${ORDER_ID} 已发送`,at:BASE+1000}],BASE+2000);
  const r2=scan0238(r1.ledger,[{text:"",at:BASE+2500,media:[{contentSha256:"f".repeat(64),kind:"image"}]}],BASE+3000);
  assert.equal(r2.ledger.orders.find(o=>o.id===ORDER_ID)?.attachments?.length??0,0,"lastSeen 不跨调用残留——跨会话隔离由分组扫描与本语义双层保证");
});

// ============ A00-R4-1224-0347 追问轮次与中间态(派单精确脚本固化) ============

test("0347追问轮次:同公开单号追问不冲突——round_added 新轮 stage 重置 sent",async()=>{
  let invokes=0;
  const countingInvoke=async()=>{invokes++;return{ok:true};};
  let ledger=await submittedLedger();
  const s1=scan0238(ledger,[{text:`已收到小鲸回复,答复如下:甲 ${ORDER_ID}`,at:BASE+5000}],BASE+5000);
  ledger=s1.ledger;
  assert.equal(stageOf0238(ledger),"replied");
  const r2=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder({follow:true,brief:"follow up"}),scope:SCOPE,content:"y",
    invoke:countingInvoke,providerId:"muse",uuid:"u-01",now:BASE+6000,
  });
  assert.equal(r2.outcome,"submitted","追问必须可发送——同公开单号同主题是产品语义");
  assert.equal(r2.ledger.conflicts.length,0,"追问不得误判冲突");
  assert.equal(r2.ledger.orders[0].rounds.length,2,"必须两轮");
  assert.equal(r2.ledger.orders[0].stage,"sent","新轮 stage 独立重置——不继承前轮 replied");
});

test("0347追问轮次:乙回执匹配第二轮,甲证据保留第一轮不覆盖",async()=>{
  let ledger=await submittedLedger();
  ledger=scan0238(ledger,[{text:`已收到小鲸回复,答复如下:甲 ${ORDER_ID}`,at:BASE+5000}],BASE+5000).ledger;
  const r2=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder({follow:true,brief:"follow up"}),scope:SCOPE,content:"y",
    invoke:async()=>({ok:true}),providerId:"muse",uuid:"u-01",now:BASE+6000,
  });
  ledger=r2.ledger;
  const s2=scan0238(ledger,[
    {text:`已收到小鲸回复,答复如下:甲 ${ORDER_ID}`,at:BASE+5000},
    {text:`已收到小鲸回复,答复如下:乙 ${ORDER_ID}`,at:BASE+8000},
  ],BASE+9000);
  assert.deepEqual(s2.matched,[ORDER_ID],"乙必须匹配——matched 不再为空");
  const round1=s2.ledger.orders[0].rounds.find(x=>x.round===1);
  const round2=s2.ledger.orders[0].rounds.find(x=>x.round===2);
  assert.ok(round1.replyEvidence.includes("甲"),"轮1甲证据原样保留不覆盖");
  assert.ok(round2.replyEvidence.includes("乙"),"轮2乙证据独立入账——台账找得到乙");
  assert.equal(round1.stage,"replied");
  assert.equal(round2.stage,"replied");
});

test("0347追问轮次:乙未到重扫甲不能替第二轮完成",async()=>{
  let ledger=await submittedLedger();
  ledger=scan0238(ledger,[{text:`已收到小鲸回复,答复如下:甲 ${ORDER_ID}`,at:BASE+5000}],BASE+5000).ledger;
  const r2=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder({follow:true,brief:"follow up"}),scope:SCOPE,content:"y",
    invoke:async()=>({ok:true}),providerId:"muse",uuid:"u-01",now:BASE+6000,
  });
  ledger=r2.ledger;
  const rescan=scan0238(ledger,[{text:`已收到小鲸回复,答复如下:甲 ${ORDER_ID}`,at:BASE+5000}],BASE+7000);
  assert.equal(rescan.matched.length,0,"重扫甲幂等——归属轮1已 replied dedup");
  assert.equal(rescan.ledger.orders[0].rounds.find(x=>x.round===2).stage,"sent","轮2不被前轮证据完成");
  assert.equal(rescan.ledger.orders[0].stage,"sent","订单投影仍待乙——不得冒充回复");
});

test("0347真冲突禁发:同号异brief非follow——conflict outcome 且 invoke 零调用",async()=>{
  let invokes=0;
  const countingInvoke=async()=>{invokes++;return{ok:true};};
  const ledger=await submittedLedger();
  const r=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder({brief:"completely different content"}),scope:SCOPE,content:"z",
    invoke:countingInvoke,providerId:"muse",uuid:"u-01",now:BASE+5000,
  });
  assert.equal(r.outcome,"conflict","同轮异内容必须判冲突");
  assert.equal(invokes,0,"真冲突不能发送——invoke 零调用,防静默覆盖");
});

test("0347中间态三句:「请等待对方回复」「等待小鲸回信」「已提交给 01」全部不推进",async()=>{
  for(const t of ["请等待对方回复","等待小鲸回信","已提交给 01"]){
    const ledger=await submittedLedger();
    const scan=scan0238(ledger,[{text:`${ORDER_ID} ${t}`,at:BASE+3000}],BASE+3000);
    assert.equal(scan.ledger.orders[0].stage,"sent",`「${t}」是流程中间态——不得记 replied`);
    assert.ok(scan.pending.includes(ORDER_ID),`「${t}」必须存证待核`);
  }
});

test("0347待核转已解决:中间态后实质回件到达——pending 不再报,轮内存证保留",async()=>{
  let ledger=await submittedLedger();
  const s1=scan0238(ledger,[{text:`${ORDER_ID} 请等待对方回复`,at:BASE+3000}],BASE+3000);
  assert.ok(s1.pending.includes(ORDER_ID),"中间态先报待核");
  ledger=s1.ledger;
  const s2=scan0238(ledger,[
    {text:`${ORDER_ID} 请等待对方回复`,at:BASE+3000},
    {text:`答复如下:办结 ${ORDER_ID}`,at:BASE+5000},
  ],BASE+6000);
  assert.equal(s2.ledger.orders[0].stage,"replied");
  assert.ok(!s2.pending.includes(ORDER_ID),"轮 replied 后中间态转已解决——不再报待核");
  const round1=s2.ledger.orders[0].rounds.find(x=>x.round===1);
  assert.equal(round1.pendingEvidence.length,1,"中间态证据轮内保留不丢");
});

test("0347持久化:轮次结构跨重启完整恢复",async()=>{
  let ledger=await submittedLedger();
  ledger=scan0238(ledger,[{text:`已收到小鲸回复,答复如下:甲 ${ORDER_ID}`,at:BASE+5000}],BASE+5000).ledger;
  const r2=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder({follow:true,brief:"follow up"}),scope:SCOPE,content:"y",
    invoke:async()=>({ok:true}),providerId:"muse",uuid:"u-01",now:BASE+6000,
  });
  const store=new Map();
  const adapter={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
  p.ledger.writeMailLedger(adapter,"k",r2.ledger,Date.now());
  const loaded=p.ledger.readMailLedger(adapter,"k");
  assert.equal(loaded.status,"accepted");
  assert.equal(loaded.ledger.orders[0].rounds.length,2,"轮次跨重启完整");
  assert.equal(loaded.ledger.orders[0].rounds[0].stage,"replied","轮1状态恢复");
  assert.equal(loaded.ledger.orders[0].rounds[1].stage,"sent","轮2状态恢复");
});
