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
