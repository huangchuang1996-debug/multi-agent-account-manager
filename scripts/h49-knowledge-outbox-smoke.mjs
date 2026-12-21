// H49-D 授权隔离区最小断连补传冒烟：只写 1 条虚构 clue 事件。
// 先注入一次 record-upsert 前断连，待回传队列保存加密信封；恢复后核权补写并读回。
// 不改表结构、不外发、不碰生产/06主聊/财务/投放；席位均为 test-fixture。
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {build} from "esbuild";

const execFileAsync=promisify(execFile);
const ROOT=process.cwd();
const OUTDIR="/Users/huangchuang/Documents/Codex/2026-12-17/codex-2026-12-17-mac-multi/outputs/折光4.0-联测/复测43/Devin通宵验收/h49-knowledge";
const LARK="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const PROFILE="cli_aa69fa3d8eb85cf6";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const HIVE="tblo9YA2MNwyqBLj";
const SEAT_TABLE="tblTpjWeMp2JL6D5";
const startedAt=new Date();
const runId=`${startedAt.toISOString().replace(/[-:T.Z]/g,"").slice(0,14)}-${Math.random().toString(36).slice(2,6)}`;
const evidence={
  meta:{runId,startedAt:startedAt.toISOString(),baseToken:BASE,hiveTable:HIVE,seatMemoryTable:SEAT_TABLE,worktree:ROOT,branch:"devin/h48-knowledge",node:process.version,platform:process.platform,
    boundary:"仅授权隔离 base；1 条虚构 clue；test-fixture 身份，不计真实十一席验收"},
  real:{},simulated:{},blocked:[],failures:[],counts:{},
};
function assertWrite(r,label){
  if(!["written","deduped"].includes(r.status))throw new Error(`${label}: unexpected ${r.status} ${r.reason??""}`);
  return r;
}
let pendingFile="";
try{
  await fs.mkdir(OUTDIR,{recursive:true});
  pendingFile=path.join(OUTDIR,`pending-${runId}.json`);
  const bundled=await build({stdin:{contents:`
    export {createKnowledgeService} from "./src/prism-knowledge";
    export {larkKnowledgeStore} from "./src/prism-knowledge-lark";
    export {createPendingReplayBuffer,createPendingReplayFileStore,createReplayAwareKnowledgeService} from "./src/prism-knowledge-outbox";
  `,resolveDir:ROOT},bundle:true,write:false,platform:"node",format:"esm"});
  const prism=await import("data:text/javascript;base64,"+Buffer.from(bundled.outputFiles[0].contents).toString("base64"));

  let injectPreWriteOutage=false;
  const exec=async(bin,args)=>{
    if(injectPreWriteOutage&&args.includes("+record-upsert")){
      injectPreWriteOutage=false;
      evidence.simulated.preWriteOutage="fault-injected before lark-cli record-upsert";
      throw new Error("fault-injected pre-write lark outage");
    }
    const {stdout,stderr}=await execFileAsync(bin,args,{maxBuffer:12*1024*1024});
    if(stderr&&!stdout)throw new Error(stderr);
    return {stdout};
  };
  const store=prism.larkKnowledgeStore({exec,profile:PROFILE,cliAs:"user",baseToken:BASE,hiveTableId:HIVE,seatMemoryTableId:SEAT_TABLE,bin:LARK,
    readbackRetry:{times:5,delayMs:1000},uncertaintyRetry:{times:5,delayMs:900},listPageLimit:200});
  const service=prism.createKnowledgeService({store});
  const buffer=await prism.createPendingReplayBuffer({key:crypto.randomBytes(32),store:prism.createPendingReplayFileStore(pendingFile)});
  const guarded=prism.createReplayAwareKnowledgeService(service,{buffer});

  const actor={seat:"02",identity:{verified:true,verifier:"test-fixture",verifiedAt:Date.now(),expiresAt:Date.now()+3600000},grants:{projectIds:["h48"],storeIds:["store-h48-a"],channels:["douyin"]}};
  const input={
    eventId:`E-H49-${runId}-outbox-clue`,
    task:{decisionId:`D-H49-${runId}`,taskId:`T-H49-${runId}-01`,version:1,operationId:"outbox-minimal"},
    kind:"clue",occurredAt:Date.now(),actor,
    scope:{projectIds:["h48"],storeIds:["store-h48-a"],channels:["douyin"]},
    payload:{summary:"H49断连补传虚构线索：仅验证最小待回传与读回",fictional:true},
    sourceRefs:[{type:"feishu-base-record",id:`${BASE}/${HIVE}`,url:`https://mcnkvyib9q4g.feishu.cn/base/${BASE}`,version:"record-revision-in-readback",label:"H49-D隔离断连补传",businessTime:Date.now()}],
  };

  injectPreWriteOutage=true;
  const first=await guarded.ingestExecutionEvent(input);
  assert.equal(first.status,"needs-check");
  assert.equal(first.localFallback,false);
  const pending=await buffer.pending();
  if(pending.length!==1)throw new Error(`pending count ${pending.length}`);
  const raw=await fs.readFile(pendingFile,"utf8");
  evidence.real.pendingEnvelope={count:pending.length,operation:pending[0].operation.kind,businessKeyHash:pending[0].keyHash,
    noPlaintextSummary:!raw.includes("H49断连补传虚构线索"),noPlaintextEventId:!raw.includes(input.eventId),hasCipher:raw.includes("payloadCipher")};
  if(!evidence.real.pendingEnvelope.noPlaintextSummary||!evidence.real.pendingEnvelope.noPlaintextEventId||!evidence.real.pendingEnvelope.hasCipher)throw new Error("待回传信封未满足最小加密要求");

  const authCalls=[];
  const flush=await buffer.flush(service,store,{authorize:async item=>{
    authCalls.push({businessKey:item.businessKey,actorSeat:item.actorSeat});
    return item.actorSeat==="02"&&item.operation.kind==="execution-event"?true:"重放前核权未通过";
  }});
  evidence.real.flush={status:flush.status,checked:flush.checked,confirmed:flush.confirmed,rejected:flush.rejected,retried:flush.retried,results:flush.results};
  if(flush.confirmed!==1)throw new Error(`flush confirmed ${flush.confirmed}`);
  const readback=await store.readback("event",input.eventId);
  if(!readback)throw new Error("恢复后读回为空");
  evidence.real.readback={kind:readback.kind,idemKey:readback.idemKey,revision:readback.revision,recordId:readback.feishuRecordId,table:readback.feishuTableId,eventKind:(readback.data)?.kind,summary:(readback.data)?.payload?.summary};
  const replay=await service.ingestExecutionEvent(input);
  evidence.real.idempotentReplay={status:replay.status,revision:replay.revision};
  if(replay.status!=="deduped")throw new Error(`idempotent replay ${replay.status}`);
  evidence.counts={pendingEnvelopes:1,confirmedWrites:1,idempotentReplays:1,authorizeCalls:authCalls.length};
  evidence.pass=true;
}catch(e){
  evidence.pass=false;
  evidence.failures.push(String((e)?.stack??e));
}finally{
  evidence.finishedAt=new Date().toISOString();
  await fs.writeFile(path.join(OUTDIR,`h49-knowledge-outbox-${runId}.json`),JSON.stringify(evidence,null,2),"utf8");
  await fs.rm(pendingFile,{force:true}).catch(()=>{});
}
if(!evidence.pass)process.exitCode=1;
console.log(JSON.stringify({pass:evidence.pass,runId,evidenceFile:path.join(OUTDIR,`h49-knowledge-outbox-${runId}.json`)},null,2));
