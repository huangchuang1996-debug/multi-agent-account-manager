import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const CLI=fileURLToPath(new URL("../scripts/h50-w02-offline-table-audit.mjs",import.meta.url));
const DAY="2026-12-20";
const NOW="2026-12-20T16:00:00+08:00";
const EXPORTED_AT="2026-12-20T15:00:00+08:00";
const TABLE={tableId:"tblDaily",baseToken:"bascnFixture",name:"正式日报原表"};
const FIELDS=["记录ID","门店","平台","业务日期","曝光人数","新增收藏","新增评价","来源","写入方版本","采集时间","零证据"];
const row={"记录ID":"rec-1","门店":"store-shh","平台":"douyin-laike","业务日期":DAY,"曝光人数":120,"新增收藏":45,"新增评价":9,"来源":"prism-controlled","写入方版本":1,"采集时间":"2026-12-20T14:00:00+08:00","零证据":""};

async function withDir(fn){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"f07-h50-evidence-"));
  try{return await fn(dir);}finally{await fs.rm(dir,{recursive:true,force:true});}
}
const writeJson=(file,value)=>fs.writeFile(file,JSON.stringify(value,null,2),"utf8");
function run(args){
  const r=spawnSync(process.execPath,[CLI,...args],{encoding:"utf8"});
  let json=null;
  try{json=JSON.parse(r.stdout.trim());}catch{}
  return {status:r.status,json,stdout:r.stdout,stderr:r.stderr};
}
async function fixture(dir,{fields=FIELDS,rows=[row],expectOver={}}={}){
  const exportPath=path.join(dir,"export.json");
  const expectPath=path.join(dir,"expect.json");
  await writeJson(exportPath,{format:"prism-feishu-table-export/v1",table:TABLE,exportedAt:EXPORTED_AT,fields,rows});
  await writeJson(expectPath,{businessDay:DAY,table:TABLE,stores:["store-shh"],channels:[{store:"store-shh",platform:"douyin-laike"}],...expectOver});
  return {exportPath,expectPath};
}

test("F07 正例：审计问题仍是 exit 1，且逐渠道/逐行 issues 证据保留，不包装成 blocked",async()=>{
  await withDir(async dir=>{
    const {exportPath,expectPath}=await fixture(dir,{rows:[{...row,"曝光人数":null}]});
    const r=run(["--export",exportPath,"--expect",expectPath,"--now",NOW]);
    assert.equal(r.status,1,r.stdout+r.stderr);
    assert.equal(r.json.verdict,"fail");
    assert.ok(Array.isArray(r.json.issues));
    assert.ok(r.json.issues.some(issue=>issue.code==="channel-partial"));
    assert.equal(r.json.failureEvidence,undefined,"非 blocked 不伪造 blocked 证据");
  });
});

test("F07 反例：缺必需列 exit 2 保留缺失列、可用列、artifact 与输入路径证据",async()=>{
  await withDir(async dir=>{
    const fields=FIELDS.filter(field=>field!=="来源");
    const rows=[(()=>{const x={...row};delete x["来源"];return x;})()];
    const {exportPath,expectPath}=await fixture(dir,{fields,rows});
    const r=run(["--export",exportPath,"--expect",expectPath,"--now",NOW]);
    assert.equal(r.status,2,r.stdout+r.stderr);
    assert.equal(r.json.verdict,"blocked");
    assert.equal(r.json.code,"missing-column");
    const ev=r.json.failureEvidence;
    assert.ok(ev,"blocked 必须有 failureEvidence");
    assert.equal(ev.artifact,"export");
    assert.equal(ev.path,exportPath);
    assert.deepEqual(ev.missingColumns,["来源"]);
    assert.ok(ev.availableColumns.includes("门店"));
    assert.ok(!ev.availableColumns.includes("来源"));
    assert.match(ev.reason,/来源/);
  });
});

test("F07 反例：CSV 缺旁证、文件不可读、期望配置非法均保留可追责证据",async()=>{
  await withDir(async dir=>{
    const expectPath=path.join(dir,"expect.json");
    await writeJson(expectPath,{businessDay:DAY,table:TABLE,stores:["store-shh"],channels:[{store:"store-shh",platform:"douyin-laike"}]});
    const csvPath=path.join(dir,"export.csv");
    await fs.writeFile(csvPath,FIELDS.join(",")+"\n"+FIELDS.map(f=>row[f]??"").join(",")+"\n","utf8");
    const noMeta=run(["--export",csvPath,"--expect",expectPath,"--now",NOW]);
    assert.equal(noMeta.status,2);
    assert.equal(noMeta.json.code,"missing-table-identity");
    assert.equal(noMeta.json.failureEvidence.artifact,"meta");
    assert.equal(noMeta.json.failureEvidence.exportPath,csvPath);

    const unreadable=run(["--export",path.join(dir,"absent.json"),"--expect",expectPath,"--now",NOW]);
    assert.equal(unreadable.status,2);
    assert.equal(unreadable.json.code,"file-unreadable");
    assert.equal(unreadable.json.failureEvidence.artifact,"export");
    assert.equal(unreadable.json.failureEvidence.path,path.join(dir,"absent.json"));
    assert.ok(unreadable.json.failureEvidence.systemCode);

    const badExpectPath=path.join(dir,"bad-expect.json");
    await writeJson(badExpectPath,{businessDay:"2026-02-30",table:TABLE,stores:["store-shh"],channels:[{store:"store-shh",platform:"douyin-laike"}]});
    const badExpect=run(["--export",csvPath,"--expect",badExpectPath,"--now",NOW]);
    assert.equal(badExpect.status,2);
    assert.equal(badExpect.json.code,"missing-table-identity","CSV 缺旁证先于期望配置，仍保留证据");
    assert.ok(badExpect.json.failureEvidence);

    const {exportPath}=await fixture(dir);
    const configBad=run(["--export",exportPath,"--expect",badExpectPath,"--now",NOW]);
    assert.equal(configBad.status,2);
    assert.equal(configBad.json.code,"config-day");
    assert.equal(configBad.json.failureEvidence.artifact,"expect");
    assert.equal(configBad.json.failureEvidence.path,badExpectPath);
    assert.match(configBad.json.failureEvidence.reason,/businessDay/);
  });
});
