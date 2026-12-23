import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {createHash} from "node:crypto";
import {writeFileSync, readFileSync, mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

// A00-R4-1224 退修项2红测:邮件管线机械化——隔离替身从应用新单/追问入,
// 读写临时真实图片字节复核 SHA256 与单号;阶段细分(提交01/确认发送/回件/附件可读/未知);
// 失败重试保留历史;迟到错单/重复/重启/超时。
const entry='export * as ledger from "./src/prism-mail-ledger";export * as pipe from "./src/prism-mail-pipeline";';
const bundleResult=await build({stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const BASE=Date.parse("2026-12-23T10:00:00+08:00");
const SCOPE={ownerKey:"owner-1",deviceId:"mac-main",uuid:"u-01"};
const ORDER_ID="PRISM-CHAT-ABCD1234-EF01";

function sha256(buf){return createHash("sha256").update(buf).digest("hex");}
// 真实 PNG 字节(1x1 像素)+扰动——写临时文件读回复核
function realImageBytes(seed=1){
  const base=Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082","hex");
  return Buffer.concat([base,Buffer.from([seed])]);
}

function makeOrder(over={}){
  return {id:ORDER_ID,muse:"ops@muse.ai",dot:"dot@dotmail.com",follow:false,brief:"虚构协作正文",...over};
}
function successInvoke(calls){
  return async(cmd,args)=>{calls.push({cmd,args});return {ok:true};};
}

test("新单提交全链:invoke 提交→台账 upsert+sent(提交01),阶段诚实非「邮箱已发」",async()=>{
  const calls=[];
  const ledger=p.ledger.emptyMailLedger(BASE);
  const result=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder(),scope:SCOPE,content:"01 总控,邮件协作单…",
    invoke:successInvoke(calls),providerId:"muse",uuid:"u-01",now:BASE,
  });
  assert.equal(result.outcome,"submitted");
  const row=result.ledger.orders.find(r=>r.id===ORDER_ID);
  assert.equal(row.stage,"sent","sent 语义=已提交01,不得冒充邮箱确认");
  assert.equal(calls.length,1);
  assert.equal(calls[0].cmd,"send_direct_message");
});

test("阶段全序:提交01→确认发送→回件 单调前进,确认证据在案",async()=>{
  let ledger=p.ledger.emptyMailLedger(BASE);
  const calls=[];
  const submitted=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder(),scope:SCOPE,content:"x",
    invoke:successInvoke(calls),providerId:"muse",uuid:"u-01",now:BASE,
  });
  ledger=submitted.ledger;
  // 01 回执:确认邮件已发送
  const scan1=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`协作单 ${ORDER_ID} 已发送到 dot@dotmail.com`,at:BASE+1000},
  ],BASE+1000);
  ledger=scan1.ledger;
  assert.deepEqual(scan1.confirmed,[ORDER_ID]);
  assert.equal(ledger.orders[0].stage,"sent_confirmed");
  assert.ok(ledger.orders[0].sendConfirmEvidence.includes("已发送"));
  // 回件到达
  const scan2=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`回复 ${ORDER_ID}:小鲸已处理您的邮件`,at:BASE+2000},
  ],BASE+2000);
  ledger=scan2.ledger;
  assert.equal(ledger.orders[0].stage,"replied");
  assert.deepEqual(scan2.matched,[ORDER_ID]);
});

test("原图附件:临时真实图片字节 SHA256 复核——入账 hash 与文件字节哈希严格一致",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"mail-img-"));
  const imgBytes=realImageBytes(7);
  const imgPath=join(dir,"reply-image.png");
  writeFileSync(imgPath,imgBytes);
  const readBack=readFileSync(imgPath);
  const realHash=sha256(readBack);
  let ledger=p.ledger.emptyMailLedger(BASE);
  ledger=p.ledger.upsertMailOrder(ledger,{...makeOrder(),stage:"draft",createdAt:BASE,...SCOPE},BASE).ledger;
  ledger=p.ledger.markMailOrderSent(ledger,ORDER_ID,BASE).ledger;
  // 回件带媒体——hash 证据来自真实文件字节
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`回复 ${ORDER_ID}:原图见附件`,at:BASE+1500,media:[{contentSha256:realHash,sizeBytes:readBack.length}]},
  ],BASE+1500);
  ledger=scan.ledger;
  assert.equal(scan.attached.length,1);
  assert.equal(scan.attached[0].hash,realHash,"台账附件 hash 必须与真实字节 SHA256 一致");
  const att=ledger.orders[0].attachments.find(a=>a.direction==="in");
  assert.equal(att.hash,realHash);
  assert.equal(att.orderRef,ORDER_ID,"附件与订单号双绑定");
  assert.equal(att.byteSize,readBack.length);
});

test("无 hash 证据的媒体不入账——不伪造附件事实",async()=>{
  let ledger=p.ledger.emptyMailLedger(BASE);
  ledger=p.ledger.upsertMailOrder(ledger,{...makeOrder(),stage:"draft",createdAt:BASE,...SCOPE},BASE).ledger;
  ledger=p.ledger.markMailOrderSent(ledger,ORDER_ID,BASE).ledger;
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`回复 ${ORDER_ID}:原图见附件`,at:BASE+1500,media:[{sizeBytes:1024}]},
  ],BASE+1500);
  assert.equal(scan.attached.length,0);
  assert.equal((scan.ledger.orders[0].attachments??[]).length,0,"无 hash 证据不得伪造附件");
});

test("超时先查证纪律:异常按未知入册,扫描查证未送达后人工决定重发,事实保留",async()=>{
  const calls=[];
  let ledger=p.ledger.emptyMailLedger(BASE);
  const failInvoke=async()=>{throw new Error("网络超时");};
  const timedOut=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder(),scope:SCOPE,content:"x",
    invoke:failInvoke,providerId:"muse",uuid:"u-01",now:BASE,
  });
  // A00-R4-1224-0142:超时=未知非确定失败——01 可能已收到,禁止自动重发
  assert.equal(timedOut.outcome,"unknown");
  assert.equal(timedOut.ledger.orders[0].sendFailures.length,1);
  assert.match(timedOut.ledger.orders[0].sendFailures[0].reason,/先查证禁止自动重发/);
  assert.notEqual(timedOut.ledger.orders[0].stage,"sent","未知不得冒充已提交");
  // 先查证:扫描 01 会话无该单任何回执——得证未送达,方可人工决定重发
  const probe=p.pipe.scanReceiptsWithAttachments(timedOut.ledger,[
    {text:"01 在线,有什么可以帮你?",at:BASE+2000},
  ],BASE+2000);
  assert.deepEqual(probe.matched,[],"查证:无该单回执证据");
  // 人工决定重发成功——超时事实保留不抹
  const retried=await p.pipe.submitMailOrderTo01({
    ledger:probe.ledger,order:makeOrder(),scope:SCOPE,content:"x",
    invoke:successInvoke(calls),providerId:"muse",uuid:"u-01",now:BASE+5000,
  });
  assert.equal(retried.outcome,"submitted");
  assert.equal(retried.ledger.orders[0].stage,"sent");
  assert.equal(retried.ledger.orders[0].sendFailures.length,1,"超时事实保留不抹");
});

test("异常形状返回按未知入账,不冒充已提交",async()=>{
  let ledger=p.ledger.emptyMailLedger(BASE);
  const badInvoke=async()=>null;
  const result=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder(),scope:SCOPE,content:"x",
    invoke:badInvoke,providerId:"muse",uuid:"u-01",now:BASE,
  });
  assert.equal(result.outcome,"unknown");
  assert.notEqual(result.ledger.orders[0].stage,"sent");
});

test("迟到错单:未知编号回执孤儿存证,不错配",async()=>{
  let ledger=p.ledger.emptyMailLedger(BASE);
  ledger=p.ledger.upsertMailOrder(ledger,{...makeOrder(),stage:"draft",createdAt:BASE,...SCOPE},BASE).ledger;
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:"回复 PRISM-CHAT-99999999-FFFF:迟到的错单",at:BASE+1500},
  ],BASE+1500);
  assert.equal(scan.ledger.orphans.length,1);
  assert.equal(scan.ledger.orphans[0].orderId,"PRISM-CHAT-99999999-FFFF");
  assert.equal(scan.matched.length,0);
});

test("重复扫描幂等:同一回执二次扫描不重复入账不膨胀",async()=>{
  let ledger=p.ledger.emptyMailLedger(BASE);
  ledger=p.ledger.upsertMailOrder(ledger,{...makeOrder(),stage:"draft",createdAt:BASE,...SCOPE},BASE).ledger;
  ledger=p.ledger.markMailOrderSent(ledger,ORDER_ID,BASE).ledger;
  const msgs=[{text:`回复 ${ORDER_ID}:小鲸已处理`,at:BASE+1500,media:[{contentSha256:"ab".repeat(32),sizeBytes:10}]}];
  const scan1=p.pipe.scanReceiptsWithAttachments(ledger,msgs,BASE+1500);
  const scan2=p.pipe.scanReceiptsWithAttachments(scan1.ledger,msgs,BASE+1600);
  assert.equal(scan2.matched.length,0);
  assert.equal(scan2.attached.length,0);
  assert.equal((scan2.ledger.orders[0].attachments??[]).length,1);
});

test("跨重启恢复:台账持久化 roundtrip 后阶段与附件齐备",async()=>{
  let ledger=p.ledger.emptyMailLedger(BASE);
  ledger=p.ledger.upsertMailOrder(ledger,{...makeOrder(),stage:"draft",createdAt:BASE,...SCOPE},BASE).ledger;
  ledger=p.ledger.markMailOrderSent(ledger,ORDER_ID,BASE).ledger;
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`协作单 ${ORDER_ID} 已发送`,at:BASE+1000},
    {text:`回复 ${ORDER_ID}:小鲸已处理`,at:BASE+2000,media:[{contentSha256:"cd".repeat(32)}]},
  ],BASE+2000);
  // 序列化→反序列化(模拟重启)
  const restored=JSON.parse(JSON.stringify(scan.ledger));
  const validRows=restored.orders.map(p.ledger.validMailOrderRecord);
  assert.equal(validRows.every(Boolean),true,"持久化行必须全部通过严格校验");
  assert.equal(validRows[0].stage,"replied");
  assert.equal(validRows[0].sentConfirmedAt>0,true);
  assert.equal(validRows[0].attachments.length,1);
});

test("追问路径:follow 单经同一管线提交,编号独立台账分列不串",async()=>{
  const calls=[];
  let ledger=p.ledger.emptyMailLedger(BASE);
  // 新单
  const first=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder(),scope:SCOPE,content:"01 总控,新单…",
    invoke:successInvoke(calls),providerId:"muse",uuid:"u-01",now:BASE,
  });
  ledger=first.ledger;
  // 追问单——独立编号 follow:true
  const FOLLOW_ID="PRISM-CHAT-ABCD1234-EF02";
  const follow=await p.pipe.submitMailOrderTo01({
    ledger,order:makeOrder({id:FOLLOW_ID,follow:true,brief:"追问:补充原图尺寸要求"}),scope:SCOPE,content:"01 总控,追问…",
    invoke:successInvoke(calls),providerId:"muse",uuid:"u-01",now:BASE+1000,
  });
  ledger=follow.ledger;
  assert.equal(follow.outcome,"submitted");
  assert.equal(ledger.orders.length,2,"新单与追问必须分列两单");
  const followRow=ledger.orders.find(r=>r.id===FOLLOW_ID);
  assert.equal(followRow.follow,true);
  assert.equal(followRow.stage,"sent");
  // 追问回执独立匹配,不串新单
  const scan=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`回复 ${FOLLOW_ID}:追问已处理`,at:BASE+2000},
  ],BASE+2000);
  assert.deepEqual(scan.matched,[FOLLOW_ID]);
  assert.equal(scan.ledger.orders.find(r=>r.id===ORDER_ID).stage,"sent","新单不得被追问回执污染");
  assert.equal(scan.ledger.orders.find(r=>r.id===FOLLOW_ID).stage,"replied");
});

test("media-only 回执:原图独立消息归属最近 preceding 单号,无前置单号则孤儿存证不捏造",async()=>{
  let ledger=p.ledger.emptyMailLedger(BASE);
  ledger=p.ledger.upsertMailOrder(ledger,{...makeOrder(),stage:"draft",createdAt:BASE,...SCOPE},BASE).ledger;
  ledger=p.ledger.markMailOrderSent(ledger,ORDER_ID,BASE).ledger;
  const imgHash="ef".repeat(32);
  // 场景A:先含单号文本,随后 media-only 消息(图随文分离)——归属前单
  const scanA=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:`回复 ${ORDER_ID}:小鲸已出图`,at:BASE+1000},
    {text:"",at:BASE+1100,media:[{contentSha256:imgHash,sizeBytes:2048}]},
  ],BASE+1100);
  assert.equal(scanA.attached.length,1,"media-only 须归属 preceding 单号");
  assert.equal(scanA.attached[0].orderId,ORDER_ID);
  assert.equal(scanA.attached[0].hash,imgHash);
  // 场景B:media-only 但无任何 preceding 单号——孤儿存证,不错配
  const scanB=p.pipe.scanReceiptsWithAttachments(ledger,[
    {text:"",at:BASE+500,media:[{contentSha256:"aa".repeat(32)}]},
  ],BASE+500);
  assert.equal(scanB.attached.length,0,"无前置单号不得凭空归属");
});
