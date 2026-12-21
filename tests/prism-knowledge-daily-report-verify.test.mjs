import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge-daily-report-verify";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const TRIPLE=["曝光人数","新增收藏","新增评价"];
const METRICS={"曝光人数":1200,"新增收藏":35,"新增评价":8};
const item=(over={})=>({key:"k-1",store:"store-a",platform:"douyin",businessDay:"2026-12-20",metrics:{...METRICS},expectedFields:TRIPLE,...over});
// 对照 F a3403ea 返回形状（toHostRow 归一化后的 StoredRowIdentity）：
// recordId/store/platform/businessDay/key3/metrics/frozen/source/batchId/revision。
const row=(over={})=>({recordId:"rec-1",store:"store-a",platform:"douyin",businessDay:"2026-12-20",key3:"store-a/douyin/2026-12-20",metrics:{...METRICS},batchId:"b-1",revision:1,source:"prism-controlled",...over});
function port({rows=[],byId={},scanThrow=false,cursorRepeat=false,inFlight}={}){
  const calls={scan3:[],readById:[],inFlight:0,insert:0,update:0};
  let first=true;
  return {calls,
    async scan3(q,cursor){calls.scan3.push({q,cursor});if(scanThrow)throw new Error("断网");
      if(cursorRepeat)return {rows:[],next:first?"c1":cursor==="c1"?"c1":"c2"};
      first=false;return {rows:cursor?[]:rows.map(r=>({...r})),next:null};},
    async readById(id){calls.readById.push(id);if(id in byId){const v=byId[id];if(v instanceof Error)throw v;return v;}return rows.find(r=>r.recordId===id)??null;},
    ...(inFlight?{async inFlight(){calls.inFlight++;return inFlight();}}:{})};
}

test("1531D 用户反例：行号错位+缺业务日+指标仅一项不得 confirmed",async()=>{
  // 反例原样复现：待核 recordId=x、2026-12-19、metrics 仅曝光人数1；
  // readById 返回 recordId=y 且缺 businessDay、其余同门店平台仅一项。
  const it=item({key:"repro",recordId:"x",businessDay:"2026-12-19",metrics:{"曝光人数":1}});
  const wrongRow=row({recordId:"y",businessDay:undefined,key3:undefined,metrics:{"曝光人数":1}});
  const po=port({rows:[wrongRow]});
  const r=await p.verifyPendingDailyReportRow(it,po);
  assert.notEqual(r.verdict,"confirmed","行号错位+身份不齐+指标不齐不得核销");
  assert.equal(r.verdict,"mismatch");assert.match(r.detail,/行号|不符/);
  assert.equal(po.calls.insert,0);assert.equal(po.calls.update,0,"绝不写");
  // 拆因逐项独立成立：
  // 仅行号错位（其余全对）→ mismatch
  const onlyWrongId=await p.verifyPendingDailyReportRow(item({recordId:"x"}),port({rows:[row({recordId:"y"})]}));
  assert.equal(onlyWrongId.verdict,"mismatch","行号不符即拒");
  // 行号对但缺 businessDay → mismatch
  const noDay=await p.verifyPendingDailyReportRow(item({recordId:"rec-1"}),port({rows:[row({businessDay:undefined,key3:undefined})]}));
  assert.equal(noDay.verdict,"mismatch","缺业务日不得放行");
  // 指标缺失（缺新增评价键）→ mismatch；null 同样不齐
  const missingField=await p.verifyPendingDailyReportRow(item(),port({rows:[row({metrics:{"曝光人数":1200,"新增收藏":35}})]}));
  assert.equal(missingField.verdict,"mismatch","三项缺失不得通过");
  const nullField=await p.verifyPendingDailyReportRow(item(),port({rows:[row({metrics:{"曝光人数":1200,"新增收藏":35,"新增评价":null}})]}));
  assert.equal(nullField.verdict,"mismatch","null 缺失不得当零填");
});

test("1531D 零值有效、key3逐列冲突拒绝、行ID命中仍多页查重、重复调用幂等",async()=>{
  // 零值是有效值：三项含 0 且 item 声明一致 → confirmed
  const zeroM={"曝光人数":0,"新增收藏":0,"新增评价":0};
  const rz=await p.verifyPendingDailyReportRow(item({metrics:zeroM}),port({rows:[row({metrics:zeroM})]}));
  assert.equal(rz.verdict,"confirmed","零值有效不得误判缺失");

  // key3 与逐列冲突：key3 业务日 12-19 但逐列 businessDay=12-18 → 拒绝
  const conflictRow=row({key3:"store-a/douyin/2026-12-19",businessDay:"2026-12-18"});
  const rc=await p.verifyPendingDailyReportRow(item({businessDay:"2026-12-19"}),port({rows:[conflictRow]}));
  assert.equal(rc.verdict,"mismatch");assert.match(rc.detail,/key3/);

  // 行ID命中后仍须三键多页查重：scan 出两行 → ambiguous 不得核销
  const itId=item({recordId:"rec-1"});
  const dup=port({rows:[row(),row({recordId:"rec-2"})]});
  const rd=await p.verifyPendingDailyReportRow(itId,dup);
  assert.equal(rd.verdict,"ambiguous","行ID命中不得跳过查重");
  assert.ok(dup.calls.scan3.length>=1,"confirmed 前必须三键多页复查");
  // 行ID命中但 scan 复查行号错位（表内单行非受理行）→ ambiguous
  const mis=port({rows:[row({recordId:"rec-9"})],byId:{"rec-1":row()}});
  assert.equal((await p.verifyPendingDailyReportRow(itId,mis)).verdict,"ambiguous");
  // scan 异常 → unverifiable 不核销
  const bad=port({rows:[row()]});const orig=bad.scan3;bad.scan3=async()=>{throw new Error("scan 失败");};
  assert.equal((await p.verifyPendingDailyReportRow(itId,bad)).verdict,"unverifiable");

  // 重启重复调用幂等：同一待核项连续查证结果一致，核销动作由主线按 recordId 去重
  const po=port({rows:[row()]});
  const r1=await p.verifyPendingDailyReportRow(item({recordId:"rec-1"}),po);
  const r2=await p.verifyPendingDailyReportRow(item({recordId:"rec-1"}),po);
  assert.equal(r1.verdict,"confirmed");assert.equal(r2.verdict,"confirmed","重复查证幂等一致");
  const settled=new Set();
  for(const r of [r1,r2]){if(r.verdict==="confirmed"&&!settled.has(r.recordId))settled.add(r.recordId);}
  assert.equal(settled.size,1,"同一行号核销天然幂等不重复入账");
  assert.equal(po.calls.insert,0);
});

test("1523D 只读消费：已受理回读断网→恢复确认、缺项不写、三项不一致待处理、其他门店隔离",async()=>{
  // 已受理但回读断网：unverifiable 保持待处理；恢复后行标识+查重双过 → confirmed
  const flaky={state:"down"};
  const po1=port({rows:[row()]});
  const origScan=po1.scan3,origRead=po1.readById;
  po1.scan3=async(...a)=>{if(flaky.state==="down")throw new Error("断网");return origScan(...a);};
  po1.readById=async(...a)=>{if(flaky.state==="down")throw new Error("断网");return origRead(...a);};
  const down=await p.verifyPendingDailyReportRow(item({recordId:"rec-1"}),po1);
  assert.equal(down.verdict,"unverifiable","回读断网保持待处理不核销");
  flaky.state="up";
  const up=await p.verifyPendingDailyReportRow(item({recordId:"rec-1"}),po1);
  assert.equal(up.verdict,"confirmed","断网恢复按行标识+查重核销");assert.equal(up.recordId,"rec-1");
  assert.ok(po1.calls.readById.length>=1);assert.ok(po1.calls.scan3.length>=1,"行标识命中后仍须三键查重");

  // 缺项：三键无行 → missing 保持待处理，绝不发新写入
  const po2=port({rows:[]});
  const miss=await p.verifyPendingDailyReportRow(item(),po2);
  assert.equal(miss.verdict,"missing");assert.equal(miss.scanned,0);
  assert.equal(po2.calls.insert,0);assert.equal(po2.calls.update,0);
  assert.deepEqual(po2.calls.scan3[0].q,{store:"store-a",platform:"douyin",businessDay:"2026-12-20"},"三键查询只限本店本平台本业务日");

  // 行标识未命中回退三键：表内行号与受理回执错位 → mismatch 不得核销；无回执行号才按内容核
  const po3=port({rows:[row({recordId:"rec-x"})]});
  const fb=await p.verifyPendingDailyReportRow(item({recordId:"rec-gone"}),po3);
  assert.equal(fb.verdict,"mismatch","受理行号与表内行错位保持待处理");
  const fb2=await p.verifyPendingDailyReportRow(item(),po3);
  assert.equal(fb2.verdict,"confirmed","无回执行号时三键唯一行内容一致可核销");

  // 回读不符/多行/冻结 → 全部保持待处理
  assert.equal((await p.verifyPendingDailyReportRow(item(),port({rows:[row({metrics:{...METRICS,"新增评价":9}})]}))).verdict,"mismatch");
  assert.equal((await p.verifyPendingDailyReportRow(item(),port({rows:[row({businessDay:"2026-12-19"})]}))).verdict,"mismatch","自报异日不符");
  assert.equal((await p.verifyPendingDailyReportRow(item(),port({rows:[row(),row({recordId:"rec-2"})]}))).verdict,"ambiguous");
  assert.equal((await p.verifyPendingDailyReportRow(item(),port({rows:[row({frozen:true})]}))).verdict,"in-flight");

  // 读原语缺失/异常/游标重复/在途 → 不误判
  assert.equal((await p.verifyPendingDailyReportRow(item(),{scan3:undefined,readById:undefined})).verdict,"unverifiable");
  assert.equal((await p.verifyPendingDailyReportRow(item(),port({scanThrow:true}))).verdict,"unverifiable");
  assert.equal((await p.verifyPendingDailyReportRow(item(),port({cursorRepeat:true}))).verdict,"unverifiable","游标重复扫描不可信");
  assert.equal((await p.verifyPendingDailyReportRow(item(),port({inFlight:async()=>true}))).verdict,"in-flight");
  assert.equal((await p.verifyPendingDailyReportRow(item(),port({inFlight:async()=>{throw new Error("perm");}}))).verdict,"unverifiable","在途不可读按待处理保留");
  const permRow=port({rows:[row()],byId:{"rec-1":new Error("权限已撤销")}});
  assert.equal((await p.verifyPendingDailyReportRow(item({recordId:"rec-1"}),permRow)).verdict,"unverifiable","权限撤销读回异常保持待处理");
  const permOk=port({rows:[row()]});
  assert.equal((await p.verifyPendingDailyReportRow(item({recordId:"rec-1"}),permOk)).verdict,"confirmed","权限恢复只读重试可核销");

  // 其他门店同日等待：两店待核各自独立查证
  const poMulti=port({rows:[]});
  poMulti.scan3=async(q,cursor)=>{poMulti.calls.scan3.push({q,cursor});
    return {rows:q.store==="store-a"&&q.platform==="douyin"&&q.businessDay==="2026-12-20"?[row()]:[],next:null};};
  const r1=await p.verifyPendingDailyReportRow(item({key:"ka",store:"store-a"}),poMulti);
  const r2=await p.verifyPendingDailyReportRow(item({key:"kb",store:"store-b"}),poMulti);
  assert.equal(r1.verdict,"confirmed");assert.equal(r2.verdict,"missing","其他门店同日行不混入本店判定");
});

test("1523D 批量分段续传：cursor 中断恢复、counts 汇总、每条只读",async()=>{
  const po=port({rows:[row()]});
  const items=[
    item({key:"i1",store:"store-a",businessDay:"2026-12-20"}),
    item({key:"i2",store:"store-b",platform:"xiaohongshu",businessDay:"2026-12-20"}),
    item({key:"i3",store:"store-a",platform:"douyin",businessDay:"2026-12-19"}),
  ];
  const seg1=await p.verifyPendingDailyReportRows(items,po,{limit:2});
  assert.equal(seg1.processed,2);assert.equal(seg1.done,false);assert.ok(seg1.nextCursor);
  const seg2=await p.verifyPendingDailyReportRows(items,po,{cursor:seg1.nextCursor,limit:2});
  assert.equal(seg2.done,true);
  assert.equal(seg1.results.length+seg2.results.length,3,"三条均有明确裁决");
  assert.ok([...seg1.results,...seg2.results].every(r=>typeof r.verdict==="string"&&r.verdict.length>0));
  assert.equal(Object.values(seg1.counts).reduce((a,b)=>a+b,0)+Object.values(seg2.counts).reduce((a,b)=>a+b,0),3);
  assert.equal(po.calls.insert,0,"批量消费绝不写");
});

test("1740D 复查最终行重核：指标漂移/冻结/换店不得confirmed；字段口径与值域校验",async()=>{
  const TRIPLE_EF=["曝光人数","新增收藏","新增评价"];
  const base=row();
  // A) readById 返回正确行，但 scan 最终行新增收藏被改 → mismatch 不核销
  const drifted=row({metrics:{"曝光人数":1200,"新增收藏":99,"新增评价":8}});
  const poA=port({rows:[drifted],byId:{"rec-1":base}});
  const rA=await p.verifyPendingDailyReportRow(item({recordId:"rec-1"}),poA);
  assert.equal(rA.verdict,"mismatch","最终行指标漂移不得confirmed");
  assert.match(rA.detail,/新增收藏|不符/);

  // B) 最终行被冻结 → in-flight 保持待处理
  const frozenFinal=row({frozen:true});
  const poB=port({rows:[frozenFinal],byId:{"rec-1":base}});
  assert.equal((await p.verifyPendingDailyReportRow(item({recordId:"rec-1"}),poB)).verdict,"in-flight","复查行冻结不得confirmed");

  // C) 最终行变更为另一门店 → mismatch
  const moved=row({store:"store-z",key3:"store-z/douyin/2026-12-20"});
  const poC=port({rows:[moved],byId:{"rec-1":base}});
  assert.equal((await p.verifyPendingDailyReportRow(item({recordId:"rec-1"}),poC)).verdict,"mismatch","复查行换店不得confirmed");

  // D) expectedFields 缺失/重复/空集 → unverifiable，不得由 metrics 键自动缩小要求
  const noEf=item({recordId:"rec-1"});delete noEf.expectedFields;
  assert.equal((await p.verifyPendingDailyReportRow(noEf,port({rows:[row()],byId:{"rec-1":row()}}))).verdict,"unverifiable","缺字段口径不得猜测缩小");
  assert.equal((await p.verifyPendingDailyReportRow(item({expectedFields:[]}),port({rows:[row()]}))).verdict,"unverifiable","空集口径非法");
  assert.equal((await p.verifyPendingDailyReportRow(item({expectedFields:["曝光人数","曝光人数"]}),port({rows:[row()]}))).verdict,"unverifiable","字段重复非法");

  // E) 待核与原行都只有曝光人数（声明/行都缺两项）→ expectedFields 齐全时 mismatch；
  //    缺 expectedFields → unverifiable；两者都不 confirmed。
  const thinM={"曝光人数":1};
  const thinItem=item({metrics:thinM});
  const thinRow=row({metrics:thinM});
  assert.equal((await p.verifyPendingDailyReportRow(thinItem,port({rows:[thinRow]}))).verdict,"mismatch","声明缺字段不得confirmed");
  const thinNoEf=item({metrics:thinM});delete thinNoEf.expectedFields;
  assert.equal((await p.verifyPendingDailyReportRow(thinNoEf,port({rows:[thinRow]}))).verdict,"unverifiable");

  // F) 值域：声明负数/非整数 → unverifiable；行值负数/非整数 → mismatch；0 有效
  assert.equal((await p.verifyPendingDailyReportRow(item({metrics:{...METRICS,"新增收藏":-3}}),port({rows:[row()]}))).verdict,"unverifiable","声明负值非法");
  assert.equal((await p.verifyPendingDailyReportRow(item({metrics:{...METRICS,"新增收藏":1.5}}),port({rows:[row()]}))).verdict,"unverifiable","声明非整数非法");
  assert.equal((await p.verifyPendingDailyReportRow(item(),port({rows:[row({metrics:{"曝光人数":1200,"新增收藏":-1,"新增评价":8}})]}))).verdict,"mismatch","行负值无效");
  assert.equal((await p.verifyPendingDailyReportRow(item(),port({rows:[row({metrics:{"曝光人数":1200,"新增收藏":2.5,"新增评价":8}})]}))).verdict,"mismatch","行非整数无效");
  const zeroFull=item({metrics:{"曝光人数":0,"新增收藏":0,"新增评价":0}});
  assert.equal((await p.verifyPendingDailyReportRow(zeroFull,port({rows:[row({metrics:{"曝光人数":0,"新增收藏":0,"新增评价":0}})]}))).verdict,"confirmed","零值有效");

  // G) 正常对照：readById 正确行+scan 同ID唯一行未变 → confirmed（行号+逐列+三值+冻结全过）
  const ok=await p.verifyPendingDailyReportRow(item({recordId:"rec-1"}),port({rows:[row()],byId:{"rec-1":row()}}));
  assert.equal(ok.verdict,"confirmed","正常路径仍confirmed");assert.equal(ok.recordId,"rec-1");assert.equal(ok.scanned,1);
});

test("1747D 固定三项强制：输入清单不得降标、未知字段/缺项不计正式完整",async()=>{
  const TRIPLE_EF=["曝光人数","新增收藏","新增评价"];
  // 用户反例：显式 expectedFields 仅[曝光人数]且双方只含曝光人数12 → 不得 confirmed
  const thinBoth={metrics:{"曝光人数":12}};
  const reproItem=item({metrics:{...thinBoth},expectedFields:["曝光人数"]});
  const reproRow=row({metrics:{...thinBoth}});
  const rRepro=await p.verifyPendingDailyReportRow(reproItem,port({rows:[reproRow]}));
  assert.notEqual(rRepro.verdict,"confirmed","输入清单自行降标不得核销");
  assert.equal(rRepro.verdict,"unverifiable");assert.match(rRepro.detail,/固定三项/);

  // 未知字段/任意缺项/超集口径 → unverifiable
  assert.equal((await p.verifyPendingDailyReportRow(item({expectedFields:["曝光人数","新增收藏"]}),port({rows:[row()]}))).verdict,"unverifiable","缺一项不计正式完整");
  assert.equal((await p.verifyPendingDailyReportRow(item({expectedFields:["曝光人数","新增收藏","访客数"]}),port({rows:[row()]}))).verdict,"unverifiable","未知字段不计正式完整");
  assert.equal((await p.verifyPendingDailyReportRow(item({expectedFields:[...TRIPLE_EF,"额外列"]}),port({rows:[row()]}))).verdict,"unverifiable","超集混入未知列不计正式完整");

  // 声明含未知字段 → unverifiable
  assert.equal((await p.verifyPendingDailyReportRow(item({metrics:{...METRICS,"访客数":5}}),port({rows:[row()]}))).verdict,"unverifiable","声明未知字段拒绝");

  // 声明缺固定三项之一（口径正确但声明不齐）→ mismatch 保持待处理
  const missingOne=item({metrics:{"曝光人数":1200,"新增收藏":35}});
  assert.equal((await p.verifyPendingDailyReportRow(missingOne,port({rows:[row()]}))).verdict,"mismatch","声明缺项不符");

  // 顺序无关：exact 三项乱序仍 confirmed；行含三项外未知列不纳入核对（行形状如实读取）
  const shuffled=item({expectedFields:["新增评价","曝光人数","新增收藏"]});
  const withExtra=row({metrics:{...METRICS}});
  assert.equal((await p.verifyPendingDailyReportRow(shuffled,port({rows:[withExtra]}))).verdict,"confirmed","固定三项乱序正常核销");
});
