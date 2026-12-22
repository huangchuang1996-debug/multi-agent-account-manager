#!/usr/bin/env node
// H49-D 主线只读回读验证命令：核飞书原件/待回传/正式记录，绝不写入、绝不 flush、绝不入队。
// 用法：node scripts/h49-knowledge-host-verify.mjs --config <abs.json> [--locator <json|@file>] [--readback <kind>:<idemKey>] [--expect <json>] [--citations <json|@file>]
// config 字段：profile/cliAs/baseToken/hiveTableId/seatMemoryTableId/bin?/identityVerifier?/pendingFile?/keyFile?|keyEnv?
// citations 字段：seat/grant/grants?/accountAlias?/scope/refs[{knowledgeId,version,sourceUrl?,sourceVersion?}]；grant 只接受主线授权服务输出。
// 密钥只从 keyFile/keyEnv 解析，不接受命令行明文；本命令不产生任何 +record-upsert/+field-* 写调用。

import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {build} from "esbuild";

const execFileAsync=promisify(execFile);
const scriptDir=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(scriptDir,"..");
const PLACEHOLDER_KEY_RE=/placeholder|changeme|example|dummy|redacted|your[-_ ]?key/i;

function out(obj,code=0){process.stdout.write(JSON.stringify(obj,null,2)+"\n");process.exit(code);}
function fail(reason,extra={}){out({ok:false,blocked:true,reason,...extra},2);}
function argValue(args,name){const i=args.indexOf(name);return i>=0?args[i+1]:undefined;}
function isAbs(p){return typeof p==="string"&&p.trim()&&(p.trim().startsWith("/")||/^[A-Za-z]:[\\/]/.test(p.trim())||p.trim().startsWith("\\\\"));}
async function readJsonFile(file){return JSON.parse(await fs.readFile(file,"utf8"));}

async function loadHost(){
  const result=await build({stdin:{contents:'export * from "./src/prism-knowledge-host"; export * from "./src/prism-knowledge-lark";',resolveDir:root},bundle:true,write:false,platform:"node",format:"esm"});
  return import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
}
async function resolveKey(config){
  if(config.key!==undefined)fail("配置不得内联 key；请改用 keyFile 或 keyEnv",{field:"key"});
  let key;
  if(config.keyFile){
    if(!isAbs(config.keyFile))fail("keyFile 必须是绝对路径",{field:"keyFile"});
    key=(await fs.readFile(config.keyFile,"utf8")).trim();
  }else if(config.keyEnv){
    if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(config.keyEnv)))fail("keyEnv 必须是环境变量名",{field:"keyEnv"});
    key=String(process.env[config.keyEnv]??"").trim();
  }else fail("缺少 keyFile 或 keyEnv；密钥不走命令行",{field:"key"});
  if(!key)fail("密钥来源为空",{field:config.keyFile?"keyFile":"keyEnv"});
  if(PLACEHOLDER_KEY_RE.test(key))fail("密钥为占位值，拒绝用于回读",{field:config.keyFile?"keyFile":"keyEnv"});
  return key;
}

const args=process.argv.slice(2);
const configPath=argValue(args,"--config");
if(!configPath||!isAbs(configPath))fail("--config 必须是绝对路径",{field:"config"});
let config;
try{config=await readJsonFile(configPath);}catch(e){fail(`配置不可读: ${String(e?.message??e).slice(0,120)}`,{field:"config"});}
for(const k of ["profile","cliAs","baseToken","hiveTableId","seatMemoryTableId"])
  if(!String(config[k]??"").trim())fail(`配置缺 ${k}`,{field:k});
const pendingFile=config.pendingFile??path.join(root,".h49-verify","pending.json");
if(!isAbs(pendingFile))fail("pendingFile 必须是绝对路径",{field:"pendingFile"});
const key=await resolveKey(config);

const locatorRaw=argValue(args,"--locator");
let locator=null;
if(locatorRaw){
  try{locator=locatorRaw.startsWith("@")?await readJsonFile(locatorRaw.slice(1)):JSON.parse(locatorRaw);}catch(e){fail(`--locator 不是合法 JSON: ${String(e?.message??e).slice(0,120)}`,{field:"locator"});}
  for(const k of ["store","platform","accountAlias","businessDay","reportType","metricVersion"])
    if(!String(locator?.[k]??"").trim())fail(`locator 缺 ${k}`,{field:"locator"});
}
const expectRaw=argValue(args,"--expect");
let expect=null;
if(expectRaw){try{expect=expectRaw.startsWith("@")?await readJsonFile(expectRaw.slice(1)):JSON.parse(expectRaw);}catch{fail("--expect 不是合法 JSON",{field:"expect"});}}
const readbackArg=argValue(args,"--readback");
let readback=null;
if(readbackArg){const i=readbackArg.indexOf(":");if(i<=0)fail("--readback 格式必须是 kind:idemKey",{field:"readback"});readback={kind:readbackArg.slice(0,i),key:readbackArg.slice(i+1)};}
const citationsRaw=argValue(args,"--citations");
let citations=null;
if(citationsRaw){
  try{citations=citationsRaw.startsWith("@")?await readJsonFile(citationsRaw.slice(1)):JSON.parse(citationsRaw);}catch{fail("--citations 不是合法 JSON",{field:"citations"});}
  if(!String(citations?.seat??"").trim())fail("citations 缺 seat",{field:"citations.seat"});
  if(!citations?.grant||typeof citations.grant!=="object")fail("citations 缺主线授权 grant",{field:"citations.grant"});
  if(!Array.isArray(citations?.refs)||!citations.refs.length)fail("citations 缺 refs",{field:"citations.refs"});
  if(!citations?.scope||typeof citations.scope!=="object")fail("citations 缺 scope",{field:"citations.scope"});
}

const bin=String(config.bin??"lark-cli");
const exec=async(bin,args)=>{
  const {stdout}=await execFileAsync(bin,args,{maxBuffer:8*1024*1024});
  return {stdout:String(stdout)};
};
const p=await loadHost();
const host=await p.createTrustedKnowledgeHost({
  key,filePath:pendingFile,exec,
  store:{
    profile:String(config.profile),cliAs:String(config.cliAs),baseToken:String(config.baseToken),
    hiveTableId:String(config.hiveTableId),seatMemoryTableId:String(config.seatMemoryTableId),
    ...(config.identityVerifier?{identityVerifier:String(config.identityVerifier)}:{}),
    ...(Array.isArray(config.seatMemorySeats)?{seatMemorySeats:config.seatMemorySeats}:{}),
    ...(config.bin?{bin:String(config.bin)}:{}),
  },
});

const checks={};
try{checks.pending=(await host.pending()).length;checks.list=(await host.list()).length;}
catch(e){checks.pendingError=String(e?.message??e).slice(0,160);}
if(locator){
  checks.verify=await host.verifyBusinessFactOriginal(locator,expect??undefined);
  checks.original=await host.readBusinessFactOriginal(locator);
}
if(readback){
  try{checks.readbackRecord=await host.store().read(readback.kind,readback.key);}
  catch(e){checks.readbackError=String(e?.message??e).slice(0,160);}
}
if(citations){
  try{checks.knowledgeCitations=await host.verifyAuthorizedKnowledgeCitations(citations);}
  catch(e){checks.knowledgeCitationsError=String(e?.message??e).slice(0,160);}
}
checks.note="只读验证：未调用 flush/ingest/enqueue，无 +record-upsert 或其他写命令";
out({ok:true,...checks});
