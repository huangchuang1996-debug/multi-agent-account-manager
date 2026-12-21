import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";

// PRISM H50-W02 飞书正式日报原表离线只读审计专项测试。
// 全部为离线合成样例（虚构门店/平台/记录ID），不联网、不触达任何真实飞书表或凭据。
const CLI=path.resolve("scripts/h50-w02-offline-table-audit.mjs");
const DAY="2026-12-20";
const YDAY="2026-12-19";
const NOW="2026-12-20T16:00:00+08:00";
const EXPORTED_AT="2026-12-20T15:00:00+08:00";
const TABLE={tableId:"tblDaily",baseToken:"bascnFixture",name:"正式日报原表"};
const FIELDS=["记录ID","门店","平台","业务日期","曝光人数","新增收藏","新增评价","来源","写入方版本","采集时间","零证据"];

const row=(over={})=>({
  "记录ID":"rec-1","门店":"store-shh","平台":"douyin-laike","业务日期":DAY,
  "曝光人数":120,"新增收藏":45,"新增评价":9,"来源":"prism-controlled","写入方版本":1,
  "采集时间":"2026-12-20T14:00:00+08:00","零证据":"",
  ...over,
});
const bundle=(rows,over={})=>({
  format:"prism-feishu-table-export/v1",table:TABLE,exportedAt:EXPORTED_AT,fields:FIELDS,rows,...over,
});
const expectCfg=()=>({
  businessDay:DAY,
  table:{tableId:"tblDaily",baseToken:"bascnFixture",name:"正式日报原表"},
  stores:["store-shh","store-jn"],
  channels:[
    {store:"store-shh",platform:"douyin-laike"},
    {store:"store-jn",platform:"meituan"},
  ],
});
const validRows=()=>[
  row({"记录ID":"rec-shh","曝光人数":120,"新增收藏":45,"新增评价":0,"零证据":"新增评价"}),
  row({"记录ID":"rec-jn","门店":"store-jn","平台":"meituan","曝光人数":80,"新增收藏":30,"新增评价":2100}),
];

async function withDir(prefix,fn){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),prefix));
  try{return await fn(dir);}
  finally{await fs.rm(dir,{recursive:true,force:true});}
}
function run(exportPath,expectPath,{meta,now=NOW}={}){
  const args=[CLI];
  if(exportPath!==undefined)args.push("--export",exportPath);
  if(expectPath!==undefined)args.push("--expect",expectPath);
  if(meta)args.push("--meta",meta);
  if(now!==undefined)args.push("--now",now);
  const r=spawnSync(process.execPath,args,{encoding:"utf8"});
  let json=null;
  try{json=JSON.parse(r.stdout.trim());}catch{}
  return {status:r.status,json,stdout:r.stdout,stderr:r.stderr};
}
async function writeJson(file,value){await fs.writeFile(file,JSON.stringify(value,null,2),"utf8");}
async function auditJson(dir,rows,{bundleOver={},expectOver={},now=NOW,metaOver=null}={}){
  const exportPath=path.join(dir,"export.json");
  const expectPath=path.join(dir,"expect.json");
  await writeJson(exportPath,bundle(rows,bundleOver));
  await writeJson(expectPath,{...expectCfg(),...expectOver});
  let meta;
  if(metaOver){
    meta=path.join(dir,"meta.json");
    await writeJson(meta,metaOver);
  }
  return run(exportPath,expectPath,{meta,now});
}
const csvCell=v=>{
  const s=v===null||v===undefined?"":String(v);
  return /[",\r\n]/.test(s)?`"${s.replaceAll('"','""')}"`:s;
};
const csvOf=(rows,fields=FIELDS,{bom=false,crlf=false}={})=>{
  const lines=[fields.join(","),...rows.map(r=>fields.map(f=>csvCell(r[f])).join(","))];
  return (bom?"\uFEFF":"")+lines.join(crlf?"\r\n":"\n")+(crlf?"\r\n":"\n");
};
async function auditCsv(dir,rows,{fields=FIELDS,bom=false,crlf=false,meta={},metaFields=FIELDS,omitMeta=false,expectOver={},now=NOW}={}){
  const exportPath=path.join(dir,"export.csv");
  const expectPath=path.join(dir,"expect.json");
  await fs.writeFile(exportPath,csvOf(rows,fields,{bom,crlf}),"utf8");
  await writeJson(expectPath,{...expectCfg(),...expectOver});
  let metaPath;
  if(!omitMeta){
    metaPath=path.join(dir,"meta.json");
    await writeJson(metaPath,{
      format:"prism-feishu-table-export/v1",table:TABLE,exportedAt:EXPORTED_AT,fields:metaFields,...meta,
    });
  }
  return run(exportPath,expectPath,{meta:metaPath,now});
}
const codes=r=>(r.json?.issues??[]).map(i=>i.code);
const channelOf=(r,store,platform)=>r.json.channels.find(c=>c.store===store&&c.platform===platform);

// ── 正向：合规离线导出应通过 ─────────────────────────────────────────

test("正向 JSON 对象导出：表身份/日期/门店/来源/记录一致，零值带零证据判 pass",async()=>{
  await withDir("h50w02-ok-json-",async dir=>{
    const r=await auditJson(dir,validRows());
    assert.equal(r.status,0,r.stdout+r.stderr);
    assert.equal(r.json.ok,true);
    assert.equal(r.json.verdict,"pass");
    assert.equal(r.json.audit,"H50-W02");
    assert.equal(r.json.mode,"offline-readonly");
    assert.equal(r.json.day,DAY);
    assert.equal(r.json.table.tableId,"tblDaily");
    assert.equal(r.json.table.baseToken,"bascnFixture");
    assert.equal(r.json.table.exportKind,"json");
    assert.deepEqual(r.json.table.columns,FIELDS);
    assert.deepEqual(r.json.summary,{
      rows:2,total:2,ok:2,late:0,partial:0,emptySync:0,missing:0,duplicate:0,
      dateMismatch:0,zeroUnverified:0,lateFlagged:0,missingFieldTotal:0,staleIgnored:0,
    });
    const shh=channelOf(r,"store-shh","douyin-laike");
    assert.equal(shh.status,"ok");
    assert.equal(shh.key,"store-shh/douyin-laike/2026-12-20");
    assert.deepEqual(shh.recordIds,["rec-shh"]);
    assert.deepEqual(shh.presentFields,["曝光人数","新增收藏","新增评价"]);
    assert.deepEqual(shh.missingFields,[]);
    assert.equal(shh.revision,1);
    assert.equal(channelOf(r,"store-jn","meituan").status,"ok");
    assert.equal((r.json.issues??[]).filter(i=>i.severity==="fail").length,0);
  });
});

test("正向 CSV+旁证元数据：BOM/CRLF/引号可解析；审计全程只读不改文件不落盘",async()=>{
  await withDir("h50w02-ok-csv-",async dir=>{
    const rows=validRows();
    // 门店名含逗号时 CSV 必须加引号——验证引号单元格往返，不被错当分列
    const quotedStore="store,shh";
    rows[0]["门店"]=quotedStore;
    const r=await auditCsv(dir,rows,{
      bom:true,crlf:true,
      expectOver:{
        stores:[quotedStore,"store-jn"],
        channels:[
          {store:quotedStore,platform:"douyin-laike"},
          {store:"store-jn",platform:"meituan"},
        ],
      },
    });
    assert.equal(r.status,0,r.stdout+r.stderr);
    assert.equal(r.json.verdict,"pass");
    assert.equal(r.json.table.exportKind,"csv");
    assert.equal(r.json.table.tableId,"tblDaily");
    assert.equal(channelOf(r,quotedStore,"douyin-laike").store,quotedStore);
    assert.equal(r.json.summary.ok,2);

    // 只读验证：文件内容/mtime 不变，目录不新增文件
    const exportPath=path.join(dir,"export.csv");
    const expectPath=path.join(dir,"expect.json");
    const metaPath=path.join(dir,"meta.json");
    const before=await Promise.all([exportPath,expectPath,metaPath].map(async p=>({
      p,text:await fs.readFile(p,"utf8"),mtime:(await fs.stat(p)).mtimeMs,
    })));
    const beforeList=(await fs.readdir(dir)).sort();
    const r2=run(exportPath,expectPath,{meta:metaPath,now:NOW});
    assert.equal(r2.status,0);
    const after=await Promise.all(before.map(async b=>({
      text:await fs.readFile(b.p,"utf8"),mtime:(await fs.stat(b.p)).mtimeMs,
    })));
    for(let i=0;i<before.length;i++){
      assert.equal(after[i].text,before[i].text,"审计不得改写输入文件");
      assert.equal(after[i].mtime,before[i].mtime,"审计不得触碰输入文件");
    }
    assert.deepEqual((await fs.readdir(dir)).sort(),beforeList,"审计不得在目录落盘任何文件");
  });
});

test("正向 JSON 矩阵形态与旁证一致：data/fields/record_id_list 可审计",async()=>{
  await withDir("h50w02-ok-matrix-",async dir=>{
    const rows=validRows();
    const data=rows.map(r=>FIELDS.map(f=>r[f]));
    const r=await auditJson(dir,[],{
      bundleOver:{rows:undefined,data,record_id_list:rows.map(r=>r["记录ID"])},
      metaOver:{format:"prism-feishu-table-export/v1",table:TABLE,exportedAt:EXPORTED_AT,fields:FIELDS},
    });
    assert.equal(r.status,0,r.stdout+r.stderr);
    assert.equal(r.json.verdict,"pass");
    assert.equal(r.json.summary.ok,2);
    assert.deepEqual(channelOf(r,"store-shh","douyin-laike").recordIds,["rec-shh"]);
  });
});

test("正向 历史行不冲抵当日但可与当日行并存：staleIgnored 计数且当日齐备判 ok",async()=>{
  await withDir("h50w02-stale-",async dir=>{
    const rows=[
      row({"记录ID":"rec-old","业务日期":YDAY,"曝光人数":1,"新增收藏":1,"新增评价":1}),
      ...validRows(),
    ];
    const r=await auditJson(dir,rows);
    assert.equal(r.status,0,r.stdout+r.stderr);
    assert.equal(r.json.verdict,"pass");
    const shh=channelOf(r,"store-shh","douyin-laike");
    assert.equal(shh.status,"ok","当日行齐备不受历史行影响");
    assert.equal(shh.recordCount,2);
    assert.equal(shh.staleIgnored,1);
    assert.equal(r.json.summary.staleIgnored,1);
  });
});

test("正向 自定义允许来源与零证据「全部」：已知来源可过、其它来源仍拒",async()=>{
  await withDir("h50w02-sources-",async dir=>{
    const rows=validRows();
    rows[0]={"记录ID":"rec-shh","门店":"store-shh","平台":"douyin-laike","业务日期":DAY,
      "曝光人数":0,"新增收藏":0,"新增评价":0,"来源":"seeded-import","写入方版本":1,
      "采集时间":"2026-12-20T14:00:00+08:00","零证据":"全部"};
    const ok=await auditJson(dir,rows,{expectOver:{allowedSources:["prism-controlled","seeded-import"]}});
    assert.equal(ok.status,0,ok.stdout+ok.stderr);
    assert.equal(ok.json.verdict,"pass");
    const bad=await auditJson(dir,rows);
    assert.equal(bad.status,1);
    assert.ok(codes(bad).includes("source-mismatch"));
  });
});

// ── 负向：表身份、元数据、缺证据必须 blocked／fail ───────────────────

test("负向 表身份不符：tableId/baseToken/表名 任一不符即 fail",async()=>{
  await withDir("h50w02-identity-",async dir=>{
    const badId=await auditJson(dir,validRows(),{bundleOver:{table:{...TABLE,tableId:"tblOther"}}});
    assert.equal(badId.status,1);
    assert.equal(badId.json.verdict,"fail");
    assert.ok(codes(badId).includes("table-identity"));

    const badBase=await auditJson(dir,validRows(),{bundleOver:{table:{...TABLE,baseToken:"bascnOther"}}});
    assert.equal(badBase.status,1);
    assert.ok(codes(badBase).includes("table-identity"));

    const badName=await auditJson(dir,validRows(),{bundleOver:{table:{...TABLE,name:"别的表"}}});
    assert.equal(badName.status,1);
    assert.ok(codes(badName).includes("table-name-mismatch"));

    const noName=await auditJson(dir,validRows(),{bundleOver:{table:{tableId:"tblDaily",baseToken:"bascnFixture"}}});
    assert.equal(noName.status,1);
    assert.ok(codes(noName).includes("table-name-missing"));
  });
});

test("负向 旁证与导出不一致：meta-mismatch fail，不静默采信任一方",async()=>{
  await withDir("h50w02-meta-",async dir=>{
    const meta={format:"prism-feishu-table-export/v1",table:{...TABLE,baseToken:"bascnForged"},exportedAt:EXPORTED_AT};
    const r=await auditJson(dir,validRows(),{metaOver:meta});
    assert.equal(r.status,1);
    assert.ok(codes(r).includes("meta-mismatch"));
    assert.equal(r.json.verdict,"fail");

    const staleMeta={format:"prism-feishu-table-export/v1",table:TABLE,exportedAt:"2026-12-20T14:00:00+08:00"};
    const r2=await auditJson(dir,validRows(),{metaOver:staleMeta});
    assert.equal(r2.status,1);
    assert.ok(codes(r2).includes("meta-mismatch"));
  });
});

test("负向 缺证据必不通过：CSV 无旁证、缺导出时间/表身份/来源列/行数据均 blocked",async()=>{
  await withDir("h50w02-missing-evidence-",async dir=>{
    // CSV 无 --meta：表身份无证据
    const noMeta=await auditCsv(dir,validRows(),{omitMeta:true});
    assert.equal(noMeta.status,2);
    assert.equal(noMeta.json.verdict,"blocked");
    assert.equal(noMeta.json.code,"missing-table-identity");

    const cases=[
      ["缺 exportedAt",{bundleOver:{exportedAt:undefined}},"missing-evidence",/exportedAt/],
      ["缺 table.baseToken",{bundleOver:{table:{tableId:"tblDaily",name:"正式日报原表"}}},"missing-evidence",/baseToken/],
      ["格式标识缺失",{bundleOver:{format:undefined}},"export-format",/格式标识/],
      ["exportedAt 非法日期",{bundleOver:{exportedAt:"2026-02-30T10:00:00+08:00"}},"exported-at-invalid",/exportedAt/],
      ["缺来源列",{bundleOver:{fields:FIELDS.filter(f=>f!=="来源"),rows:validRows().map(r=>{const x={...r};delete x["来源"];return x;})}},"missing-column",/来源/],
      ["缺记录ID列",{bundleOver:{fields:FIELDS.filter(f=>f!=="记录ID"),rows:validRows().map(r=>{const x={...r};delete x["记录ID"];return x;})}},"missing-column",/记录ID/],
      ["白名单外列",{bundleOver:{fields:[...FIELDS,"流水"],rows:validRows().map(r=>({...r,"流水":1}))}},"unknown-column",/流水/],
      ["表头重复列",{bundleOver:{fields:[...FIELDS,"门店"],rows:validRows().map(r=>({...r,"门店":"store-shh"}))}},"header-duplicate",/重复/],
      ["无数据行",{bundleOver:{rows:[]}},"export-empty",/无数据行/],
      ["行缺键",{bundleOver:{rows:[(()=>{const x={...validRows()[0]};delete x["来源"];return x;})()]}},"row-shape",/不一致/],
    ];
    for(const [name,opts,code,re] of cases){
      const r=await auditJson(dir,validRows(),opts);
      assert.equal(r.status,2,`${name} 应 blocked`);
      assert.equal(r.json.ok,false,name);
      assert.equal(r.json.verdict,"blocked",name);
      assert.equal(r.json.code,code,name);
      assert.match(r.json.reason,re,name);
    }
  });
});

test("负向 期望清单缺项/自相矛盾：一律 blocked，不猜测补全",async()=>{
  await withDir("h50w02-config-",async dir=>{
    const cases=[
      ["缺营业日",{expectOver:{businessDay:undefined}},"config-day"],
      ["营业日非法",{expectOver:{businessDay:"2026-02-30"}},"config-day"],
      ["缺表身份",{expectOver:{table:{tableId:"tblDaily"}}},"config-table"],
      ["缺门店名单",{expectOver:{stores:[]}},"config-stores"],
      ["门店重复",{expectOver:{stores:["store-shh","store-shh"]}},"config-stores"],
      ["渠道门店不在名单",{expectOver:{channels:[{store:"store-ghost",platform:"douyin-laike"}]}},"config-channels"],
      ["门店无渠道覆盖",{expectOver:{stores:["store-shh","store-jn","store-xx"]}},"config-incomplete"],
      ["渠道重复",{expectOver:{channels:[{store:"store-shh",platform:"douyin-laike"},{store:"store-shh",platform:"douyin-laike"},{store:"store-jn",platform:"meituan"}]}},"config-duplicate-channel"],
      ["期望字段越界",{expectOver:{channels:[{store:"store-shh",platform:"douyin-laike",expectedFields:["流水"]},{store:"store-jn",platform:"meituan"}]}},"config-fields"],
      ["截止时间非法",{expectOver:{channels:[{store:"store-shh",platform:"douyin-laike",cutoff:-1},{store:"store-jn",platform:"meituan"}]}},"config-cutoff"],
    ];
    for(const [name,opts,code] of cases){
      const r=await auditJson(dir,validRows(),opts);
      assert.equal(r.status,2,`${name} 应 blocked`);
      assert.equal(r.json.code,code,name);
    }
  });
});

// ── 负向：日期、门店、来源、缺行、重复、一致性 ───────────────────────

test("负向 日期问题：异日原件不冲抵当日、非法/未来日期、导出过期/未来/早于营业日、采集时间异常",async()=>{
  await withDir("h50w02-dates-",async dir=>{
    // 场景A：只有昨日原件 → date-mismatch，不得冒充当日
    const staleOnly=[
      row({"记录ID":"rec-old","业务日期":YDAY,"曝光人数":1,"新增收藏":1,"新增评价":1}),
      validRows()[1],
    ];
    const a=await auditJson(dir,staleOnly);
    assert.equal(a.status,1);
    const c=channelOf(a,"store-shh","douyin-laike");
    assert.equal(c.status,"date-mismatch");
    assert.equal(c.recordDay,YDAY);
    assert.deepEqual(c.missingFields,["曝光人数","新增收藏","新增评价"]);
    assert.equal(c.staleIgnored,1);
    assert.equal(a.json.summary.dateMismatch,1);
    assert.ok(codes(a).includes("channel-date-mismatch"));

    // 场景B：非法日历日期
    const rows=validRows();
    rows[0]["业务日期"]="2026-02-30";
    const b=await auditJson(dir,rows);
    assert.equal(b.status,1);
    assert.ok(codes(b).includes("date-invalid"));

    // 场景C：行日期晚于导出行日
    const rows2=validRows();
    rows2[0]["业务日期"]="2026-12-21";
    const c2=await auditJson(dir,rows2);
    assert.equal(c2.status,1);
    assert.ok(codes(c2).includes("date-future"));

    // 场景D：导出生效时间晚于基准时间
    const d=await auditJson(dir,validRows(),{bundleOver:{exportedAt:"2026-12-20T17:00:00+08:00"}});
    assert.equal(d.status,1);
    assert.ok(codes(d).includes("export-future"));

    // 场景E：导出超过允许时效
    const e=await auditJson(dir,validRows(),{expectOver:{maxExportAgeMs:30*60*1000}});
    assert.equal(e.status,1);
    assert.ok(codes(e).includes("export-stale"));

    // 场景F：导出早于对账营业日
    const rowsF=validRows().map(r=>({...r,"业务日期":YDAY}));
    const f=await auditJson(dir,rowsF,{bundleOver:{exportedAt:"2026-12-19T23:00:00+08:00"}});
    assert.equal(f.status,1);
    assert.ok(codes(f).includes("export-before-day"));

    // 场景G：采集时间晚于导出/基准时间
    const rowsG=validRows();
    rowsG[0]["采集时间"]="2026-12-20T15:30:00+08:00";
    const g=await auditJson(dir,rowsG);
    assert.equal(g.status,1);
    assert.ok(codes(g).includes("captured-after-export"));

    // 场景H：采集时间格式非法（缺时区）
    const rowsH=validRows();
    rowsH[0]["采集时间"]="2026-12-20 14:00";
    const h=await auditJson(dir,rowsH);
    assert.equal(h.status,1);
    assert.ok(codes(h).includes("captured-invalid"));

    // 场景I：迟到——采集时间晚于渠道截止但早于导出时间
    const late=await auditJson(dir,validRows(),{
      expectOver:{
        channels:[
          {store:"store-shh",platform:"douyin-laike",cutoff:Date.parse("2026-12-20T13:00:00+08:00")},
          {store:"store-jn",platform:"meituan"},
        ],
      },
    });
    assert.equal(late.status,1);
    assert.equal(channelOf(late,"store-shh","douyin-laike").status,"late");
    assert.equal(channelOf(late,"store-shh","douyin-laike").late,true);
    assert.equal(late.json.summary.late,1);
    assert.equal(late.json.summary.lateFlagged,1);
    assert.ok(codes(late).includes("channel-late"));
  });
});

test("负向 门店与渠道：登记外门店、含空白门店、期望外渠道行均 fail",async()=>{
  await withDir("h50w02-stores-",async dir=>{
    const unknown=[...validRows(),row({"记录ID":"rec-x","门店":"store-ghost","平台":"douyin-laike"})];
    const a=await auditJson(dir,unknown);
    assert.equal(a.status,1);
    assert.ok(codes(a).includes("unknown-store"));
    assert.ok(!codes(a).includes("unexpected-channel"),"未知门店不应误报为期望外渠道");

    const spaced=validRows();
    spaced[0]["门店"]=" store-shh ";
    const b=await auditJson(dir,spaced);
    assert.equal(b.status,1);
    assert.ok(codes(b).includes("store-whitespace"));
    assert.ok(codes(b).includes("unknown-store"));

    // 已知门店但平台不在期望清单
    const extra=[...validRows(),row({"记录ID":"rec-extra","门店":"store-shh","平台":"xhs"})];
    const c=await auditJson(dir,extra);
    assert.equal(c.status,1);
    assert.ok(codes(c).includes("unexpected-channel"));
    assert.equal(c.json.summary.ok,2,"原期望渠道仍如实判定");
  });
});

test("负向 来源缺失或外来写入方：source-missing / source-mismatch fail",async()=>{
  await withDir("h50w02-source-bad-",async dir=>{
    const foreign=validRows();
    foreign[0]["来源"]="other-writer";
    const a=await auditJson(dir,foreign);
    assert.equal(a.status,1);
    assert.equal(a.json.verdict,"fail");
    assert.ok(codes(a).includes("source-mismatch"));

    const blank=validRows();
    blank[0]["来源"]="";
    const b=await auditJson(dir,blank);
    assert.equal(b.status,1);
    assert.ok(codes(b).includes("source-missing"));
  });
});

test("负向 缺行/空sync/部分回传：missing 不填零，partial 只列缺字段名，empty-sync 区别于 missing",async()=>{
  await withDir("h50w02-missing-rows-",async dir=>{
    // 缺渠道：store-jn/meituan 完全无行
    const missing=await auditJson(dir,[validRows()[0]]);
    assert.equal(missing.status,1);
    assert.equal(channelOf(missing,"store-jn","meituan").status,"missing");
    assert.deepEqual(channelOf(missing,"store-jn","meituan").missingFields,["曝光人数","新增收藏","新增评价"]);
    assert.equal(missing.json.summary.ok,1);
    assert.equal(missing.json.summary.missing,1);
    assert.ok(codes(missing).includes("channel-missing"));

    // 部分回传：缺「新增收藏」——只列名，不填零，不伪造指标体
    const partialRows=validRows();
    partialRows[0]["新增收藏"]=null;
    const partial=await auditJson(dir,partialRows);
    assert.equal(partial.status,1);
    const pw=channelOf(partial,"store-shh","douyin-laike");
    assert.equal(pw.status,"partial");
    assert.deepEqual(pw.presentFields,["曝光人数","新增评价"]);
    assert.deepEqual(pw.missingFields,["新增收藏"]);
    assert.equal(pw.metrics,undefined,"诊断不输出伪造指标体");
    assert.equal(partial.json.summary.partial,1);
    assert.equal(partial.json.summary.missingFieldTotal,1);
    assert.ok(codes(partial).includes("channel-partial"));

    // 空sync：三项皆空
    const emptyRows=validRows();
    emptyRows[0]={"记录ID":"rec-shh","门店":"store-shh","平台":"douyin-laike","业务日期":DAY,
      "曝光人数":null,"新增收藏":null,"新增评价":null,"来源":"prism-controlled","写入方版本":1,
      "采集时间":"2026-12-20T14:00:00+08:00","零证据":""};
    const empty=await auditJson(dir,emptyRows);
    assert.equal(empty.status,1);
    assert.equal(channelOf(empty,"store-shh","douyin-laike").status,"empty-sync");
    assert.equal(empty.json.summary.emptySync,1);
    assert.equal(empty.json.summary.missingFieldTotal,3);
    assert.ok(codes(empty).includes("channel-empty-sync"));
  });
});

test("负向 重复行与重复记录ID：duplicate 须人工去重，duplicate-record-id 一致性 fail",async()=>{
  await withDir("h50w02-duplicates-",async dir=>{
    const dupRow=row({"记录ID":"rec-shh-2","曝光人数":118,"新增收藏":44,"新增评价":8});
    const dup=[validRows()[0],dupRow,validRows()[1]];
    const a=await auditJson(dir,dup);
    assert.equal(a.status,1);
    const c=channelOf(a,"store-shh","douyin-laike");
    assert.equal(c.status,"duplicate");
    assert.equal(c.recordCount,2);
    assert.deepEqual(c.recordIds,["rec-shh","rec-shh-2"]);
    assert.equal(a.json.summary.duplicate,1);
    assert.equal(a.json.summary.ok,1);
    assert.ok(codes(a).includes("channel-duplicate"));

    // 跨渠道记录ID重复：即使渠道各自齐备也判 fail
    const sameId=validRows();
    sameId[1]["记录ID"]="rec-shh";
    const b=await auditJson(dir,sameId);
    assert.equal(b.status,1);
    assert.ok(codes(b).includes("duplicate-record-id"));
    assert.equal(b.json.summary.ok,2,"渠道指标齐备事实仍呈现");
  });
});

test("负向 指标与证据一致性：非整数/负数/字符串、零无证据、零证据错配、版本非法均 fail",async()=>{
  await withDir("h50w02-consistency-",async dir=>{
    // 指标非法：负数
    const negRows=validRows();
    negRows[0]["曝光人数"]=-1;
    const neg=await auditJson(dir,negRows);
    assert.equal(neg.status,1);
    assert.ok(codes(neg).includes("metric-invalid"));
    assert.equal(channelOf(neg,"store-shh","douyin-laike").status,"partial","非法值不得当作有值");

    // 指标非法：小数
    const floatRows=validRows();
    floatRows[0]["曝光人数"]=1.5;
    assert.ok(codes(await auditJson(dir,floatRows)).includes("metric-invalid"));

    // 指标非法：JSON 字符串数字也不算有效值
    const strRows=validRows();
    strRows[0]["曝光人数"]="12";
    assert.ok(codes(await auditJson(dir,strRows)).includes("metric-invalid"));

    // 零无证据 → zero-unverified
    const zeroRows=validRows();
    zeroRows[0]["新增评价"]=0;
    zeroRows[0]["零证据"]="";
    const zero=await auditJson(dir,zeroRows);
    assert.equal(zero.status,1);
    const zw=channelOf(zero,"store-shh","douyin-laike");
    assert.equal(zw.status,"zero-unverified");
    assert.deepEqual(zw.presentFields,["曝光人数","新增收藏","新增评价"],"0 仍算回传值，但标零待核");
    assert.equal(zero.json.summary.zeroUnverified,1);
    assert.ok(codes(zero).includes("zero-unverified"));
    assert.ok(codes(zero).includes("channel-zero-unverified"));

    // 零证据指向未知字段/非零字段 → zero-evidence-invalid
    const zeUnknown=validRows();
    zeUnknown[0]["零证据"]="新增评价,不存在字段";
    assert.ok(codes(await auditJson(dir,zeUnknown)).includes("zero-evidence-invalid"));
    const zeNonZero=validRows();
    zeNonZero[0]["零证据"]="曝光人数";
    assert.ok(codes(await auditJson(dir,zeNonZero)).includes("zero-evidence-invalid"));

    // 写入方版本非法
    const revRows=validRows();
    revRows[0]["写入方版本"]=-2;
    assert.ok(codes(await auditJson(dir,revRows)).includes("revision-invalid"));
  });
});

test("负向 CSV 结构异常与旁证字段不一致：blocked/fail 分明",async()=>{
  await withDir("h50w02-csv-bad-",async dir=>{
    // 列数与表头不一致
    const exportPath=path.join(dir,"bad-cols.csv");
    const expectPath=path.join(dir,"expect.json");
    await fs.writeFile(exportPath,FIELDS.join(",")+"\n"+"rec-1,store-shh\n","utf8");
    await writeJson(expectPath,expectCfg());
    const metaPath=path.join(dir,"meta.json");
    await writeJson(metaPath,{format:"prism-feishu-table-export/v1",table:TABLE,exportedAt:EXPORTED_AT});
    const a=run(exportPath,expectPath,{meta:metaPath,now:NOW});
    assert.equal(a.status,2);
    assert.equal(a.json.code,"csv-columns");

    // 引号未闭合
    const export2=path.join(dir,"unclosed.csv");
    await fs.writeFile(export2,FIELDS.join(",")+"\n"+'"rec-1,store-shh\n',"utf8");
    const b=run(export2,expectPath,{meta:metaPath,now:NOW});
    assert.equal(b.status,2);
    assert.equal(b.json.code,"csv-malformed");

    // CSV 旁证 fields 与表头不一致 → fail meta-mismatch
    const c=await auditCsv(dir,validRows(),{metaFields:FIELDS.filter(f=>f!=="零证据")});
    assert.equal(c.status,1);
    assert.ok(codes(c).includes("meta-mismatch"));

    // CSV 中小数指标 → metric-invalid
    const dRows=validRows();
    dRows[0]["曝光人数"]="1.5";
    const d=await auditCsv(dir,dRows);
    assert.equal(d.status,1);
    assert.ok(codes(d).includes("metric-invalid"));
  });
});

// ── 离线/只读边界与命令行护栏 ───────────────────────────────────────

test("离线只读护栏：脚本仅 import node:fs，无网络/子进程/写文件 API，具备可执行位",async()=>{
  const src=await fs.readFile(CLI,"utf8");
  const imports=[...src.matchAll(/from\s+["']([^"']+)["']/g)].map(m=>m[1]);
  assert.deepEqual(imports,["node:fs"],"只允许 Node 内建 fs 模块");
  assert.ok(!/\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/.test(src),"不得含网络调用");
  assert.ok(!/\b(?:http|https|net|tls|dgram|dns|child_process)["']/.test(src),"不得引用网络或子进程模块");
  assert.ok(!/\b(?:writeFile|appendFile|createWriteStream|mkdir|unlink|rename|rm|rmdir|copyFile|truncate|openSync|chmod|chown)\b/.test(src),
    "不得含文件写入/删除/改名 API");
  const st=await fs.stat(CLI);
  assert.ok((st.mode&0o111)!==0,"工具须具备可执行位");

  // URL 路径直接拒绝，绝不尝试网络读取
  await withDir("h50w02-url-",async dir=>{
    const expectPath=path.join(dir,"expect.json");
    await writeJson(expectPath,expectCfg());
    const r=run("https://example.invalid/export.json",expectPath);
    assert.equal(r.status,2);
    assert.equal(r.json.code,"path-not-local");
    const missing=run(path.join(dir,"nope.json"),expectPath);
    assert.equal(missing.status,2);
    assert.equal(missing.json.code,"file-unreadable");
    const badNow=run(path.join(dir,"nope.json"),expectPath,{now:"not-a-time"});
    assert.equal(badNow.status,2);
  });
});

test("命令行帮助：--help 输出离线只读说明，零退出",async()=>{
  const r=spawnSync(process.execPath,[CLI,"--help"],{encoding:"utf8"});
  assert.equal(r.status,0);
  assert.match(r.stdout,/H50-W02/);
  assert.match(r.stdout,/不联网/);
  assert.match(r.stdout,/blocked/);
});
