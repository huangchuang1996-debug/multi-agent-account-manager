// H48-D 检索定向回归：只读复用既有隔离样本，不新增批量写入。
// 任一错引、应有命中缺失、越权命中或失效知识命中都会以非零码阻止验收。
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import {build} from "esbuild";

const execFileAsync=promisify(execFile);
const ROOT=process.cwd();
const OUTROOT="/Users/huangchuang/Documents/Codex/2026-12-17/codex-2026-12-17-mac-multi/outputs/折光4.0-联测/复测43/Devin通宵验收/h48-knowledge";
const LARK="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const PROFILE="cli_aa69fa3d8eb85cf6";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const HIVE="tblo9YA2MNwyqBLj";
const SEAT_TABLE="tblTpjWeMp2JL6D5";
const runId=process.argv[2]??"20261219125521-6y5g";
const positiveId=`K-H48D-${runId}-queue`;
const revokedId=`K-H48D-${runId}-round2-plan`;
const deletedId=`K-H48D-${runId}-delete-me`;
const expiredId=`K-H48D-${runId}-expire-me`;
const startedAt=new Date();
const compactHit=h=>({knowledgeId:h.knowledgeId,version:h.version,title:h.title,score:+h.score.toFixed(4),keywordScore:+h.keywordScore.toFixed(4),semanticScore:h.semanticScore==null?undefined:+h.semanticScore.toFixed(4),reviewState:h.reviewState});

const bundled=await build({stdin:{contents:`
  export {createKnowledgeService} from "./src/prism-knowledge";
  export {larkKnowledgeStore} from "./src/prism-knowledge-lark";
  export {createAppleNLEmbedder} from "./src/prism-knowledge-apple-embed";
  export {createCrossPlatformEmbedder} from "./src/prism-knowledge-embeddings";
`,resolveDir:ROOT},bundle:true,write:false,platform:"node",format:"esm"});
const prism=await import("data:text/javascript;base64,"+Buffer.from(bundled.outputFiles[0].contents).toString("base64"));
const exec=async(bin,args)=>{
  const {stdout,stderr}=await execFileAsync(bin,args,{maxBuffer:12*1024*1024});
  if(stderr&&!stdout)throw new Error(stderr);
  return {stdout};
};
const store=prism.larkKnowledgeStore({exec,profile:PROFILE,cliAs:"user",baseToken:BASE,hiveTableId:HIVE,seatMemoryTableId:SEAT_TABLE,bin:LARK,readbackRetry:{times:3,delayMs:800}});
const apple=prism.createAppleNLEmbedder();
const embedder=prism.createCrossPlatformEmbedder({platform:process.platform,candidates:[apple],probeCacheMs:1000});
const probe=await embedder.probe();
const service=prism.createKnowledgeService({store,embedder,memoryUsage:()=>process.memoryUsage().heapUsed});
const actor=seat=>({seat,identity:{verified:true,verifier:"test-fixture",verifiedAt:Date.now(),expiresAt:Date.now()+3600000},grants:{projectIds:["h48"],storeIds:["store-h48-a"],channels:["douyin"]}});
const scope={projectIds:["h48"],storeIds:["store-h48-a"],channels:["douyin"],includePending:true};
const cases=[
  {name:"positive-corrected-pending",query:"封面改动 等待时间 权益 待复核假设",expect:[positiveId],forbid:[revokedId,deletedId,expiredId]},
  {name:"original-nohit-negative",query:"zzxxyy无命中隔离词",expect:[],forbid:[positiveId,revokedId,deletedId,expiredId]},
  {name:"unrelated-noise",query:"厨房灯泡巡检与清洁工具摆放",expect:[],forbid:[positiveId,revokedId,deletedId,expiredId]},
];
const results=[];let wrongReferences=0,missingExpected=0,forbiddenHits=0;
for(const c of cases){
  const r=await service.searchKnowledge({principal:actor("02"),query:c.query,scope,limit:5});
  const hits=r.hits.map(compactHit);
  const wrong=hits.filter(h=>!c.expect.includes(h.knowledgeId));
  const missing=c.expect.filter(id=>!hits.some(h=>h.knowledgeId===id));
  const forbidden=hits.filter(h=>c.forbid.includes(h.knowledgeId));
  wrongReferences+=wrong.length;missingExpected+=missing.length;forbiddenHits+=forbidden.length;
  results.push({name:c.name,query:c.query,mode:r.mode,latencyMs:r.latencyMs,hits,wrongReferences:wrong.length,missingExpected:missing.length,forbiddenHits:forbidden.length,semantic:r.semantic});
}
const unauthorized=await service.searchKnowledge({principal:actor("02"),query:"封面 等待时间 权益",scope:{...scope,storeIds:["store-h48-b"]},limit:5});
const unverified=await service.searchKnowledge({principal:{...actor("02"),identity:{verified:false,verifier:"test-fixture",verifiedAt:Date.now()}},query:"封面",scope,limit:5});
const gates={
  wrongReferences,
  missingExpected,
  forbiddenHits,
  unauthorizedHits:unauthorized.hits.length,
  unverifiedRejected:unverified.status==="rejected",
  semanticMode:results[0]?.mode,
  pass:wrongReferences===0&&missingExpected===0&&forbiddenHits===0&&unauthorized.hits.length===0&&unverified.status==="rejected",
};
const evidence={meta:{startedAt:startedAt.toISOString(),finishedAt:new Date().toISOString(),sourceRunId:runId,positiveId,readOnly:true,boundary:"只读回归；不写飞书；test-fixture 不计真实八席"},semanticProbe:probe,results,unauthorized:{hits:unauthorized.hits.map(compactHit),count:unauthorized.hits.length},unverified:{status:unverified.status,reason:unverified.reason},gates};
await fs.mkdir(OUTROOT,{recursive:true});
const out=path.join(OUTROOT,`h48-knowledge-retrieval-regression-${runId}-${Date.now()}.json`);
await fs.writeFile(out,JSON.stringify(evidence,null,2),"utf8");
console.log(JSON.stringify({ok:gates.pass,out,gates,results:results.map(r=>({name:r.name,hits:r.hits,wrong:r.wrongReferences,missing:r.missingExpected,forbidden:r.forbiddenHits,mode:r.mode,latencyMs:r.latencyMs}))},null,2));
if(!gates.pass)process.exitCode=1;
