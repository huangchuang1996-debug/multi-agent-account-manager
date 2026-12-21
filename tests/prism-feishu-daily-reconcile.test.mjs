import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H49-F 日报逐渠道原件读回对账：只读核对「同日+同门店+同平台+同指标版本」原件，
// 诊断 空sync/部分回传/重复/迟到/权限变动/日期不符；历史读回不冲抵当日，缺项不填零。
const result=await build({stdin:{contents:'export * from "./src/prism-feishu-store";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const DAY="2026-12-20";
const YDAY="2026-12-19";
const loc=(over={})=>({store:"store-shh",platform:"douyin-laike",accountAlias:"shh-dy",businessDay:DAY,reportType:"people-daily",metricVersion:"v1",...over});
const FIELDS=["visitors","orders","revenue"];

// 虚构只读适配器：rows=Map<key, StoredRecord[]>，可注入每个 key 的读取异常。
// 带 write/readback 桩只为形态对齐 FeishuAdapter；对账路径不得触碰它们。
const fakePort=(rows,{errors={}}={})=>{
  const table=new Map(rows);
  const calls={list:0,read:0,write:0,readback:0};
  const boom=key=>{const e=errors[key];if(e)throw e;};
  return {
    calls,
    async list(key){calls.list++;boom(key);return [...(table.get(key)??[])];},
    async read(key){calls.read++;boom(key);return (table.get(key)??[])[0]??null;},
    async write(){calls.write++;throw new Error("对账为只读路径，不得写入");},
    async readback(){calls.readback++;throw new Error("对账为只读路径，不得读回通道");},
  };
};
const rec=(metrics,extra={})=>({metrics,revision:1,source:"prism-controlled",...extra});
const seed=entries=>entries.map(e=>[p.recordKey(e[0]),e[1]]);

test("全渠道齐备：同日同店同平台同指标版本原件读回一致判 ok",async()=>{
  const l1=loc(),l2=loc({platform:"meituan",accountAlias:"shh-mt"});
  const port=fakePort(seed([
    [l1,[rec({visitors:120,orders:45,revenue:3600})]],
    [l2,[rec({visitors:80,orders:30,revenue:2100})]],
  ]));
  const r=await p.reconcileDailyOriginals(port,DAY,[
    {locator:l1,expectedFields:FIELDS},
    {locator:l2,expectedFields:FIELDS},
  ]);
  assert.equal(r.day,DAY);
  assert.equal(r.channels.length,2);
  for(const c of r.channels){
    assert.equal(c.status,"ok");
    assert.equal(c.late,false);
    assert.deepEqual(c.missingFields,[]);
    assert.equal(c.revision,1);
  }
  assert.equal(r.summary.ok,2);
  assert.equal(r.summary.total,2);
  assert.equal(port.calls.write,0,"对账路径不发生任何写入");
  assert.equal(port.calls.readback,0,"对账不走写后读回通道");
});

test("缺项诊断：缺失字段只列名不填零，真零回传仍算有值",async()=>{
  const l1=loc();
  // orders 回传 0（真零回传是有值，不是缺项）；revenue 未回传才是缺项
  const port=fakePort(seed([[l1,[rec({visitors:120,orders:0})]]]));
  const r=await p.reconcileDailyOriginals(port,DAY,[{locator:l1,expectedFields:FIELDS}]);
  const c=r.channels[0];
  assert.equal(c.status,"partial","部分回传判 partial");
  assert.deepEqual(c.presentFields,["visitors","orders"],"0 是已回传值");
  assert.deepEqual(c.missingFields,["revenue"],"缺项按字段名列出");
  assert.equal(c.metrics,undefined,"诊断不输出伪造指标体");
  assert.equal(r.summary.missingFieldTotal,1,"缺项计数=1");
  assert.equal(r.summary.partial,1);
});

test("空sync：原件存在但预期字段全无值，区别于无记录的 missing",async()=>{
  const l1=loc(),l2=loc({platform:"meituan",accountAlias:"shh-mt"});
  const port=fakePort(seed([
    [l1,[rec({visitors:null,orders:null,revenue:null})]],  // sync 跑了但没落地值
    // l2 完全无记录
  ]));
  const r=await p.reconcileDailyOriginals(port,DAY,[
    {locator:l1,expectedFields:FIELDS},
    {locator:l2,expectedFields:FIELDS},
  ]);
  assert.equal(r.channels[0].status,"empty-sync","有行无值=空sync");
  assert.equal(r.channels[0].revision,1,"空sync行有版本号");
  assert.equal(r.channels[1].status,"missing","无行=缺渠道");
  assert.equal(r.channels[1].revision,null);
  assert.deepEqual(r.channels[1].missingFields,FIELDS,"missing 的全部字段列为缺项");
  assert.equal(r.summary.emptySync,1);
  assert.equal(r.summary.missing,1);
});

test("历史读回不得冲抵当日：昨日键下记录与错位记录都不计当日覆盖",async()=>{
  const l1=loc();
  const yesterdayLoc=loc({businessDay:YDAY});
  // 场景A：库里只有昨日键的记录——今日键读回为空必须判 missing
  const portA=fakePort(seed([[yesterdayLoc,[rec({visitors:99,orders:9,revenue:900})]]]));
  const rA=await p.reconcileDailyOriginals(portA,DAY,[{locator:l1,expectedFields:FIELDS}]);
  assert.equal(rA.channels[0].status,"missing","昨日记录不冲抵今日");
  assert.equal(rA.summary.ok,0);
  assert.equal(rA.summary.missing,1);
  // 场景B：适配器在今日键下返回了自报昨日的错位原件——date-mismatch 而非 ok
  const portB=fakePort(seed([[l1,[rec({visitors:99,orders:9,revenue:900},{businessDay:YDAY})]]]));
  const rB=await p.reconcileDailyOriginals(portB,DAY,[{locator:l1,expectedFields:FIELDS}]);
  const cB=rB.channels[0];
  assert.equal(cB.status,"date-mismatch","错位原件不算当日覆盖");
  assert.equal(cB.recordDay,YDAY,"诊断保留原件自报营业日");
  assert.deepEqual(cB.missingFields,FIELDS,"当日字段仍全部缺项");
  assert.equal(rB.summary.ok,0);
  assert.equal(rB.summary.dateMismatch,1);
});

test("重复：同键同日多条原件判 duplicate 并给出原件行标识",async()=>{
  const l1=loc();
  const port=fakePort(seed([[l1,[
    rec({visitors:120,orders:45,revenue:3600},{recordId:"recA",revision:2}),
    rec({visitors:118,orders:44,revenue:3550},{recordId:"recB",revision:1}),
  ]]]));
  const r=await p.reconcileDailyOriginals(port,DAY,[{locator:l1,expectedFields:FIELDS}]);
  const c=r.channels[0];
  assert.equal(c.status,"duplicate");
  assert.equal(c.recordCount,2);
  assert.deepEqual(c.recordIds,["recA","recB"],"重复原件行标识可用于人工定位");
  assert.equal(r.summary.duplicate,1);
  assert.equal(r.summary.ok,0);
});

test("迟到：截后才到的齐备原件判 late；迟到且缺项仍判 partial 并带迟到标记",async()=>{
  const l1=loc(),l2=loc({platform:"meituan",accountAlias:"shh-mt"});
  const cutoff=1700;
  const port=fakePort(seed([
    [l1,[rec({visitors:120,orders:45,revenue:3600},{capturedAt:1800})]],   // 齐备但晚于截止
    [l2,[rec({visitors:80},{capturedAt:1900})]],                          // 缺项且迟到
  ]));
  const r=await p.reconcileDailyOriginals(port,DAY,[
    {locator:l1,expectedFields:FIELDS,cutoff},
    {locator:l2,expectedFields:FIELDS,cutoff},
  ]);
  assert.equal(r.channels[0].status,"late","齐备但迟到主判 late");
  assert.equal(r.channels[0].late,true);
  assert.equal(r.channels[1].status,"partial","缺项优先级高于迟到");
  assert.equal(r.channels[1].late,true,"迟到仍如实标记");
  assert.equal(r.summary.late,1);
  assert.equal(r.summary.lateFlagged,2);
});

test("权限变动与一般读取失败分判：permission vs unreadable",async()=>{
  const l1=loc(),l2=loc({platform:"meituan",accountAlias:"shh-mt"});
  const k1=p.recordKey(l1),k2=p.recordKey(l2);
  const perm=Object.assign(new Error("forbidden: permission scope revoked"),{code:403});
  const port=fakePort([],{errors:{[k1]:perm,[k2]:new Error("network down")}});
  const r=await p.reconcileDailyOriginals(port,DAY,[
    {locator:l1,expectedFields:FIELDS},
    {locator:l2,expectedFields:FIELDS},
  ]);
  assert.equal(r.channels[0].status,"permission","权限类错误单列诊断");
  assert.match(r.channels[0].detail,/permission|权限|403/i);
  assert.equal(r.channels[1].status,"unreadable","非权限读取失败不冒充权限问题");
  assert.equal(r.summary.permission,1);
  assert.equal(r.summary.unreadable,1);
});

test("同日约束严格：期望条目营业日≠对账日即拒绝，不把异日混进对账",async()=>{
  const port=fakePort([]);
  await assert.rejects(
    p.reconcileDailyOriginals(port,DAY,[{locator:loc({businessDay:YDAY}),expectedFields:FIELDS}]),
    /营业日|对账日|不符/,
  );
});

test("无 list 能力的适配器降级单条 read；当日+陈旧混合行只按当日行判定",async()=>{
  const l1=loc();
  const port=fakePort(seed([[l1,[
    rec({visitors:1,orders:1,revenue:1},{businessDay:YDAY,recordId:"recStale"}), // 陈旧行不冲抵不判重
    rec({visitors:120,orders:45,revenue:3600},{businessDay:DAY,recordId:"recNow"}),
  ]]]));
  delete port.list; // 无列举能力 → 降级 read（只见到首条，陈旧行→recordDay不符）
  const r1=await p.reconcileDailyOriginals(port,DAY,[{locator:l1,expectedFields:FIELDS}]);
  assert.equal(port.calls.read,1);
  assert.equal(r1.channels[0].status,"date-mismatch","降级读到的陈旧行不得冒充当日");
  // 恢复 list：陈旧+当日混合，按当日行判 ok，陈旧如实计数
  const port2=fakePort(seed([[l1,[
    rec({visitors:1,orders:1,revenue:1},{businessDay:YDAY,recordId:"recStale"}),
    rec({visitors:120,orders:45,revenue:3600},{businessDay:DAY,recordId:"recNow"}),
  ]]]));
  const r2=await p.reconcileDailyOriginals(port2,DAY,[{locator:l1,expectedFields:FIELDS}]);
  const c=r2.channels[0];
  assert.equal(c.status,"ok","当日行齐备判 ok");
  assert.equal(c.recordCount,2,"原件总行数如实呈现");
  assert.equal(c.staleIgnored,1,"非当日行被忽略且计数");
});

test("1341F 只读适配器：现有适配器收拢为只读口，写路径永不透传",async()=>{
  const l1=loc();
  const full=fakePort(seed([[l1,[rec({visitors:1,orders:2,revenue:3})]]]));
  const port=p.toFeishuReadPort(full);
  assert.equal(typeof port.read,"function");
  assert.equal(typeof port.list,"function","有 list 能力直通");
  assert.equal(port.write,undefined,"只读口不暴露写入");
  assert.equal(port.readback,undefined,"只读口不暴露写后读回通道");
  assert.equal((await port.list(p.recordKey(l1))).length,1);
  // 无 list 能力的适配器：list 由 read 合成，语义等价单条读
  const bare={async read(){return rec({visitors:9});},async write(){throw new Error("x");},async readback(){throw new Error("x");}};
  const port2=p.toFeishuReadPort(bare);
  const listed=await port2.list("any");
  assert.equal(listed.length,1);
  assert.equal(listed[0].metrics.visitors,9);
  const empty={async read(){return null;}};
  assert.deepEqual(await p.toFeishuReadPort(empty).list("k"),[],"read 为 null 合成空 list");
});

test("1341F 回执确认五态：当前原件/未发起/授权缺失/历史回执/同键不同日",async()=>{
  const lOk=loc({accountAlias:"a-ok"}),lNone=loc({accountAlias:"a-none"}),
        lPerm=loc({accountAlias:"a-perm"}),lHist=loc({accountAlias:"a-hist"}),
        lDiff=loc({accountAlias:"a-diff"}),lMiss=loc({accountAlias:"a-miss"}),
        lEmpty=loc({accountAlias:"a-empty"}),lPart=loc({accountAlias:"a-part"});
  const perm=Object.assign(new Error("forbidden: permission scope revoked"),{code:403});
  const port=fakePort(seed([
    [lOk,[rec({visitors:1,orders:2,revenue:3})]],
    [lDiff,[rec({visitors:1,orders:2,revenue:3},{businessDay:YDAY})]],
    [lEmpty,[rec({})]],
    [lPart,[rec({visitors:5})]],
  ]),{errors:{[p.recordKey(lPerm)]:perm}});
  const rcpt=(l,day)=>({locator:{...l,businessDay:day??l.businessDay}});
  const expected=[lOk,lNone,lPerm,lHist,lDiff,lMiss,lEmpty,lPart].map(l=>({locator:l,expectedFields:FIELDS}));
  const receipts=[rcpt(lOk),rcpt(lDiff),rcpt(lMiss),rcpt(lEmpty),rcpt(lPart),rcpt(lPerm),
    rcpt(lHist,YDAY), // lHist 仅有昨日回执；lNone 无任何回执
  ];
  const r=await p.confirmDailyOriginals(port,DAY,expected,receipts);
  const find=a=>r.channels.find(c=>c.locator.accountAlias===a);
  assert.equal(find("a-ok").confirmation,"confirmed","当日回执+当日原件=已确认");
  assert.equal(find("a-none").confirmation,"writer-not-initiated","无回执=原writer没有发起");
  assert.equal(find("a-perm").confirmation,"auth-missing","授权缺失单列");
  assert.equal(find("a-hist").confirmation,"historical-receipt","仅旧日回执=历史回执");
  assert.equal(find("a-hist").lastReceiptDay,YDAY);
  assert.equal(find("a-diff").confirmation,"same-key-diff-day","当日回执+异日原件");
  assert.equal(find("a-miss").confirmation,"unconfirmed","当日回执+缺表不得推断确认");
  assert.equal(find("a-empty").confirmation,"unconfirmed","当日回执+空sync不得推断确认");
  assert.equal(find("a-part").confirmation,"confirmed","原件当日存在且部分回传已确认");
  assert.equal(find("a-part").status,"partial","完整性缺口仍如实呈现");
  const s=r.summary;
  assert.equal(s.confirmed,2);
  assert.equal(s.writerNotInitiated,1);
  assert.equal(s.authMissing,1);
  assert.equal(s.historicalReceipt,1);
  assert.equal(s.sameKeyDiffDay,1);
  assert.equal(s.unconfirmed,2);
});

test("1341F 游离回执单列；晚于对账日的回执不冒充历史也不确认",async()=>{
  const l1=loc(),lFut=loc({accountAlias:"a-fut"});
  const orphanLoc=loc({platform:"xhs",accountAlias:"ghost"});
  const port=fakePort(seed([[l1,[rec({visitors:1,orders:2,revenue:3})]]]));
  const receipts=[
    {locator:l1},
    {locator:orphanLoc},                          // 渠道不在当日对账范围
    {locator:{...lFut,businessDay:"2026-12-21"}}, // 自报晚于对账日
  ];
  const r=await p.confirmDailyOriginals(port,DAY,[
    {locator:l1,expectedFields:FIELDS},
    {locator:lFut,expectedFields:FIELDS},
  ],receipts);
  assert.equal(r.channels.find(c=>c.locator===l1).confirmation,"confirmed");
  const fut=r.channels.find(c=>c.locator===lFut);
  assert.equal(fut.confirmation,"unconfirmed","晚于对账日的回执不算当日也不算历史");
  assert.match(fut.detail,/晚于对账日/);
  assert.equal(r.orphanReceipts.length,1);
  assert.equal(r.orphanReceipts[0].locator,orphanLoc,"游离回执原样回给调用方核对");
  assert.equal(r.summary.orphanReceipts,1);
});

test("1341F 无回执但键下有原件：writer-not-initiated 且如实提示外来写入",async()=>{
  const l1=loc();
  const port=fakePort(seed([[l1,[rec({visitors:1,orders:2,revenue:3})]]]));
  const r=await p.confirmDailyOriginals(port,DAY,[{locator:l1,expectedFields:FIELDS}],[]);
  const c=r.channels[0];
  assert.equal(c.confirmation,"writer-not-initiated");
  assert.equal(c.status,"ok","原件齐备事实仍如实呈现");
  assert.match(c.detail,/外来写入|非本写入方/,"不掩盖无回执却有原件的异常");
});

test("1400F 严格本批验收十路：七态区分与兼容口径单列",async()=>{
  const B="batch-1400";
  const mk=a=>loc({accountAlias:a});
  const lOk=mk("a-ok"),lNone=mk("a-none"),lPend=mk("a-pend"),lLink=mk("a-link"),
        lPart=mk("a-part"),lConf=mk("a-conf"),lFor=mk("a-for"),lPerm=mk("a-perm"),
        lRetr=mk("a-retr"),lDup=mk("a-dup");
  const perm=Object.assign(new Error("forbidden: permission scope revoked"),{code:403});
  const port=fakePort(seed([
    [lOk,  [rec({visitors:1,orders:2,revenue:3},{batchId:B})]],
    // a-pend 无记录：回执在而原件未落地
    [lLink,[rec({visitors:1,orders:2,revenue:3})]],                       // 无批次标记行
    [lPart,[rec({visitors:1,orders:2},{batchId:B})]],                     // 关联但缺 revenue
    [lConf,[rec({visitors:1,orders:2,revenue:9},{batchId:B})]],           // 声称3原件9冲突
    [lFor, [rec({visitors:1,orders:2,revenue:3},{batchId:"batch-old"})]], // 异批行
    [lRetr,[rec({visitors:1,orders:2,revenue:3},{batchId:B})]],
    [lDup, [rec({visitors:9,orders:9,revenue:9},{batchId:B,revision:1,recordId:"rA"}),
            rec({visitors:1,orders:2,revenue:3},{batchId:B,revision:3,recordId:"rB"})]],
  ]),{errors:{[p.recordKey(lPerm)]:perm}});
  const rc=(l,extra={})=>({locator:l,batchId:B,metrics:{visitors:1,orders:2,revenue:3},...extra});
  const expected=[lOk,lNone,lPend,lLink,lPart,lConf,lFor,lPerm,lRetr,lDup]
    .map(l=>({locator:l,expectedFields:FIELDS}));
  const receipts=[rc(lOk),rc(lPend),rc(lLink),rc(lPart),rc(lConf),rc(lFor),rc(lPerm),
    {...rc(lRetr),retransmit:true},rc(lDup)]; // a-none 无回执
  const r=await p.confirmDailyOriginals(port,DAY,expected,receipts,{batchId:B});
  const find=a=>r.channels.find(c=>c.locator.accountAlias===a);
  assert.equal(find("a-ok").batchVerdict,"batch-confirmed","同日同键+批次关联+指标匹配");
  assert.equal(find("a-ok").batchLinked,true);
  assert.equal(find("a-none").batchVerdict,"not-initiated","本批无回执=未发起");
  assert.equal(find("a-pend").batchVerdict,"exec-pending","回执在而原件未落地");
  assert.equal(find("a-link").batchVerdict,"exec-pending","行在但无批次关联不可声称本批已回传");
  assert.equal(find("a-link").confirmation,"confirmed","兼容口径按原规则单列");
  assert.equal(find("a-part").batchVerdict,"cloud-partial","云端有行但部分缺项");
  assert.equal(find("a-conf").batchVerdict,"original-wrong","声称值与原件冲突");
  assert.deepEqual(find("a-conf").mismatchFields,["revenue"]);
  assert.equal(find("a-for").batchVerdict,"original-wrong","异批行不冒充本批产物");
  assert.equal(find("a-perm").batchVerdict,"auth-missing","无权限");
  assert.equal(find("a-retr").batchVerdict,"retransmit-voided","自标重传命中本批原件→只读核销");
  assert.equal(find("a-dup").batchVerdict,"batch-confirmed","同批多行以最新版本为凭");
  assert.equal(find("a-dup").voidedRows,1,"同键同批其余重传行核销");
  const s=r.summary;
  assert.equal(s.batchConfirmed,2);
  assert.equal(s.execPending,2);
  assert.equal(s.cloudPartial,1);
  assert.equal(s.originalWrong,2);
  assert.equal(s.batchAuthMissing,1);
  assert.equal(s.batchNotInitiated,1);
  assert.equal(s.retransmitVoided,1);
  assert.equal(s.voidedRows,1);
});

test("1400F 财务字段不参与严格比对；非财务值冲突判原件错误",async()=>{
  const B="b-fin",l1=loc();
  const port=fakePort(seed([[l1,[rec({visitors:1,orders:2,settlement:99},{batchId:B})]]]));
  const r1=await p.confirmDailyOriginals(port,DAY,
    [{locator:l1,expectedFields:["visitors","orders","settlement"]}],
    [{locator:l1,batchId:B,metrics:{visitors:1,orders:2,settlement:100}}],
    {batchId:B,financialFields:["settlement"]});
  assert.equal(r1.channels[0].batchVerdict,"batch-confirmed","财务字段差异不阻断本批验收");
  const r2=await p.confirmDailyOriginals(port,DAY,
    [{locator:l1,expectedFields:["visitors"]}],
    [{locator:l1,batchId:B,metrics:{visitors:2}}],{batchId:B});
  assert.equal(r2.channels[0].batchVerdict,"original-wrong","非财务声称值冲突");
  assert.deepEqual(r2.channels[0].mismatchFields,["visitors"]);
});

test("1400F 同批同键多回执只读核销：最新为凭，其余不复计",async()=>{
  const B="b-dup",l1=loc();
  const port=fakePort(seed([[l1,[rec({visitors:1,orders:2,revenue:3},{batchId:B})]]]));
  const receipts=[
    {locator:l1,batchId:B,metrics:{visitors:1,orders:2,revenue:3},at:100},
    {locator:l1,batchId:B,metrics:{visitors:1,orders:2,revenue:3},at:200},
    {locator:l1,batchId:B,metrics:{visitors:1,orders:2,revenue:3},at:150},
  ];
  const r=await p.confirmDailyOriginals(port,DAY,[{locator:l1,expectedFields:FIELDS}],receipts,{batchId:B});
  assert.equal(r.channels[0].batchVerdict,"batch-confirmed");
  assert.equal(r.channels[0].voidedReceipts,2,"两份重传回执被核销");
  assert.equal(r.voidedReceipts.length,2);
  assert.equal(r.summary.voidedReceipts,2);
  assert.equal(r.summary.retransmitVoided,0,"核销的是回执副本，渠道本身验收为已确认");
});

test("1400F 自标重传未命中原件不得核销；未给 batchId 严格口径不评估",async()=>{
  const B="b-retr",l1=loc(),l2=loc({accountAlias:"a-2"});
  const port=fakePort(seed([[l2,[rec({visitors:1,orders:2,revenue:3})]]]));
  const r=await p.confirmDailyOriginals(port,DAY,[
    {locator:l1,expectedFields:FIELDS},
    {locator:l2,expectedFields:FIELDS},
  ],[
    {locator:l1,batchId:B,retransmit:true}, // 重传但无原件→不可核销
    {locator:l2},                            // 无批次标识回执→严格口径不认
  ],{batchId:B});
  assert.equal(r.channels[0].batchVerdict,"exec-pending","重传未命中不得核销，待核");
  assert.equal(r.channels[1].batchVerdict,"not-initiated","无批次标识回执不构成本批发起");
  assert.equal(r.channels[1].confirmation,"confirmed","兼容口径仍按有回执判定");
  // 不传 batchId：严格口径不评估，兼容口径独立可用
  const r0=await p.confirmDailyOriginals(port,DAY,[{locator:l2,expectedFields:FIELDS}],[{locator:l2}]);
  assert.equal(r0.channels[0].batchVerdict,undefined);
  assert.equal(r0.channels[0].confirmation,"confirmed");
});

// ── 1417F 正式日报仅新增入口 ─────────────────────────────────────────
// 虚构仅新增适配器：三键分页扫描 + 原子仅新增（键下已有即失败）+ 按行标识读回。
const key3Of=l=>[l.store,l.platform,l.businessDay].join("/");
const fakeInsertAdapter=(pages,{caps,insertFail,insertBomb,readbackBomb}={})=>{
  const calls={scanPages:0,insert:0,readById:0};
  const table=new Map();
  const k3=row=>[row.store,row.platform,row.businessDay].join("/");
  return {
    calls,table,
    caps:caps??{atomicInsert:true,pagedScan3:true,scope:{tableId:"tblDaily",businessDay:DAY}},
    async scan3(q,cursor){
      calls.scanPages++;
      const qk=[q.store,q.platform,q.businessDay].join("/");
      const seeded=pages.get(qk)??[];
      const landed=[...table.values()].filter(v=>k3(v)===qk);
      const all=[...seeded,...landed];
      const size=2;const i=cursor?+cursor:0;
      const rows=all.slice(i*size,(i+1)*size);
      return {rows,next:(i+1)*size<all.length?String(i+1):null};
    },
    async insert(row){
      calls.insert++;
      if(insertBomb){ // 模拟超时：先落地再抛错——下一次调用必须查得见
        const rid="rec-late";table.set(rid,{metrics:row.metrics,revision:1,source:row.source,batchId:row.batchId,businessDay:row.businessDay,key3:row.key3,recordId:rid,store:row.store,platform:row.platform});
        throw new Error("timeout");
      }
      if(insertFail)return {ok:false,reason:"conflict"};
      for(const v of table.values())if(v.key3===row.key3)return {ok:false,reason:"exists"};
      const rid="rec"+(table.size+1);
      table.set(rid,{metrics:row.metrics,revision:1,source:row.source,batchId:row.batchId,businessDay:row.businessDay,key3:row.key3,recordId:rid,store:row.store,platform:row.platform});
      return {ok:true,recordId:rid};
    },
    async readById(rid){calls.readById++;if(readbackBomb)throw new Error("down");return table.get(rid)??null;},
  };
};
const DAILY_FIELDS=["visitors","orders","revenue"];
const dloc=(over={})=>({store:"store-shh",platform:"douyin-laike",businessDay:DAY,...over});
const dpayload=(over={})=>({metrics:{visitors:120,orders:45,revenue:3600},approved:true,
  declaredStore:"store-shh",declaredDay:DAY,batchId:"batch-1417",...over});
const OPTS={requiredFields:DAILY_FIELDS,tableId:"tblDaily"};

test("1417F 空位仅新增：写后按行标识读回复核三键三值唯一性",async()=>{
  const a=fakeInsertAdapter(new Map());
  const r=await p.insertDailyRow(a,dloc(),dpayload(),OPTS);
  assert.equal(r.status,"inserted");
  assert.ok(r.recordId,"回执给出行标识");
  assert.equal(a.calls.insert,1);
  assert.equal(a.calls.readById,1,"读回按行标识而非重查键");
  const row=a.table.get(r.recordId);
  assert.equal(row.key3,key3Of(dloc()));
  assert.equal(row.batchId,"batch-1417");
});

test("1417F 已有行一律不写：含部分值/异别名/异版本只键三键判定",async()=>{
  for(const [name,row] of [
    ["部分值",rec({visitors:120},{batchId:"b1",businessDay:DAY})],
    ["异账号别名",rec({visitors:1,orders:2,revenue:3},{businessDay:DAY,accountAlias:"other"})],
    ["异指标版本",rec({visitors:1,orders:2,revenue:3},{businessDay:DAY,metricVersion:"v9"})],
  ]){
    const a=fakeInsertAdapter(new Map([[key3Of(dloc()),[row]]]));
    const r=await p.insertDailyRow(a,dloc(),dpayload(),OPTS);
    assert.equal(r.status,"exists",name+"：三键已有即不插");
    assert.equal(a.calls.insert,0,name+"：未发生插入");
  }
});

test("1417F 多行/冻结/外来在途/日期不明一律不写",async()=>{
  const cases=[
    ["ambiguous",[rec({visitors:1},{businessDay:DAY}),rec({visitors:2},{businessDay:DAY})]],
    ["frozen",[rec({visitors:1},{frozen:true,businessDay:DAY})]],
    ["in-flight",[rec({visitors:1,orders:2,revenue:3},{source:"other-writer",businessDay:DAY})]],
    ["identity-unclear",[rec({visitors:1},{businessDay:YDAY})]],
    ["identity-unclear",[rec({visitors:1},{businessDay:undefined})]],
  ];
  for(const [want,rows] of cases){
    const a=fakeInsertAdapter(new Map([[key3Of(dloc()),rows]]));
    const r=await p.insertDailyRow(a,dloc(),dpayload(),OPTS);
    assert.equal(r.status,want);
    assert.equal(a.calls.insert,0,want+"：未发生插入");
  }
});

test("1417F 受理门槛：未核准/三项不齐/零无依据/声明不符分别拒绝",async()=>{
  const a=fakeInsertAdapter(new Map());
  const r1=await p.insertDailyRow(a,dloc(),dpayload({approved:false}),OPTS);
  assert.equal(r1.status,"rejected");assert.match(r1.detail,/核准/);
  const r2=await p.insertDailyRow(a,dloc(),dpayload({metrics:{visitors:120}}),OPTS);
  assert.equal(r2.status,"rejected");assert.match(r2.detail,/三项|不齐|缺/);
  const r3=await p.insertDailyRow(a,dloc(),dpayload({metrics:{visitors:0,orders:45,revenue:3600}}),OPTS);
  assert.equal(r3.status,"rejected");assert.match(r3.detail,/零|依据/);
  const r4=await p.insertDailyRow(a,dloc(),dpayload({metrics:{visitors:0,orders:45,revenue:3600},zeroEvidence:true}),OPTS);
  assert.equal(r4.status,"inserted","有依据零值可受理");
  const r5=await p.insertDailyRow(a,dloc(),dpayload({declaredStore:"store-other"}),OPTS);
  assert.equal(r5.status,"identity-unclear","声明实体与定位不符=身份不明");
  const r6=await p.insertDailyRow(a,dloc(),dpayload({declaredDay:YDAY}),OPTS);
  assert.equal(r6.status,"identity-unclear","声明日期与定位不符=日期不明");
  assert.equal(a.calls.insert,1,"全部拒收仅一次成功插入");
});

test("1417F 授权域与能力：不支持即挂起不写",async()=>{
  const noCaps=fakeInsertAdapter(new Map(),{caps:undefined});
  delete noCaps.caps;
  const r1=await p.insertDailyRow(noCaps,dloc(),dpayload(),OPTS);
  assert.equal(r1.status,"suspended");
  const r2=await p.insertDailyRow(fakeInsertAdapter(new Map(),{caps:{atomicInsert:false,pagedScan3:true,scope:{tableId:"tblDaily",businessDay:DAY}}}),dloc(),dpayload(),OPTS);
  assert.equal(r2.status,"suspended","无原子仅新增能力→挂起");
  const r3=await p.insertDailyRow(fakeInsertAdapter(new Map(),{caps:{atomicInsert:true,pagedScan3:false,scope:{tableId:"tblDaily",businessDay:DAY}}}),dloc(),dpayload(),OPTS);
  assert.equal(r3.status,"suspended","无三键分页能力→挂起");
  const r4=await p.insertDailyRow(fakeInsertAdapter(new Map(),{caps:{atomicInsert:true,pagedScan3:true,scope:{tableId:"tblOther",businessDay:DAY}}}),dloc(),dpayload(),OPTS);
  assert.equal(r4.status,"suspended","授权表不符→挂起");
  const r5=await p.insertDailyRow(fakeInsertAdapter(new Map(),{caps:{atomicInsert:true,pagedScan3:true,scope:{tableId:"tblDaily",businessDay:YDAY}}}),dloc(),dpayload(),OPTS);
  assert.equal(r5.status,"suspended","授权日不符（须单一业务日）→挂起");
});

test("1417F 超时先查：写入未知不盲补发，重启重查见行即exists",async()=>{
  const a=fakeInsertAdapter(new Map(),{insertBomb:true});
  const r1=await p.insertDailyRow(a,dloc(),dpayload(),OPTS);
  assert.equal(r1.status,"check-first","超时结果未知——先查后判");
  // 行其实已落地；第二次调用（=重启后重入）先查即见，不再发写
  const r2=await p.insertDailyRow(a,dloc(),dpayload(),OPTS);
  assert.equal(r2.status,"exists","重查见已落地行→exists，不重发");
  assert.equal(a.calls.insert,1,"全程只有一次写尝试");
  // 冲突返回同样先查后判
  const b=fakeInsertAdapter(new Map(),{insertFail:true});
  const r3=await p.insertDailyRow(b,dloc(),dpayload(),OPTS);
  assert.equal(r3.status,"check-first");
});

test("1417F 读回复核不过进隔离；分页必须查尽",async()=>{
  // 读回值被篡改→隔离
  const evil=fakeInsertAdapter(new Map());
  const orig=evil.readById.bind(evil);
  evil.readById=async rid=>{const v=await orig(rid);return v?{...v,metrics:{visitors:1}}:null;};
  const r1=await p.insertDailyRow(evil,dloc(),dpayload(),OPTS);
  assert.equal(r1.status,"quarantined","读回值与写入不符→隔离");
  // 唯一性破坏：插入后复查出现第二行→隔离
  const dup=fakeInsertAdapter(new Map());
  const origScan=dup.scan3.bind(dup);let scanned=0;
  dup.scan3=async(q,c)=>{scanned++;
    if(scanned>1)return {rows:[rec({visitors:1},{recordId:"rx"}),rec({visitors:9},{recordId:"ry"})],next:null};
    return origScan(q,c);};
  const r2=await p.insertDailyRow(dup,dloc(),dpayload(),OPTS);
  assert.equal(r2.status,"quarantined","复查同键两行破坏唯一性→隔离");
  // 查尽分页：5行分3页→ambiguous 且必须翻完全部页
  const many=fakeInsertAdapter(new Map([[key3Of(dloc()),[1,2,3,4,5].map(i=>rec({visitors:i}))]]));
  const r3=await p.insertDailyRow(many,dloc(),dpayload(),OPTS);
  assert.equal(r3.status,"ambiguous","多行不写");
  assert.equal(many.calls.scanPages,3,"5行每页2行=3页，全部查尽才知多行");
  assert.equal(many.calls.insert,0);
});

test("1421F 只写固定三项：口径不符拒收，额外字段不透传",async()=>{
  const a=fakeInsertAdapter(new Map());
  // requiredFields 非固定三项一律拒收
  for(const rf of [[],["visitors"],["visitors","orders","revenue","extra"],["visitors","orders","visitors"]]){
    const r=await p.insertDailyRow(a,dloc(),dpayload(),{...OPTS,requiredFields:rf});
    assert.equal(r.status,"rejected",`requiredFields=${JSON.stringify(rf)} 偏离固定三项`);
  }
  assert.equal(a.calls.insert,0,"口径不符未发生插入");
  // 混入无关字段不得透传：写入行只含三项
  const r=await p.insertDailyRow(a,dloc(),dpayload({metrics:{visitors:120,orders:45,revenue:3600,extra:9,debug:1}}),OPTS);
  assert.equal(r.status,"inserted");
  const row=a.table.get(r.recordId);
  assert.deepEqual(row.metrics,{visitors:120,orders:45,revenue:3600},"行只含固定三项");
  assert.equal(row.metrics.extra,undefined);
});

test("1421F 三项须非负安全整数；零值逐项依据",async()=>{
  const a=fakeInsertAdapter(new Map());
  for(const m of [{visitors:-1,orders:45,revenue:3600},{visitors:1.5,orders:45,revenue:3600},{visitors:Number.MAX_SAFE_INTEGER+1,orders:45,revenue:3600}]){
    const r=await p.insertDailyRow(a,dloc(),dpayload({metrics:m}),OPTS);
    assert.equal(r.status,"rejected",`非安全整数拒收 ${JSON.stringify(m.visitors)}`);
  }
  // 逐项依据：只有列名的零字段才算有据
  const r1=await p.insertDailyRow(a,dloc(),dpayload({metrics:{visitors:0,orders:45,revenue:3600},zeroEvidence:["visitors"]}),OPTS);
  assert.equal(r1.status,"inserted","逐项列名的零可受理");
  const r2=await p.insertDailyRow(a,dloc(),dpayload({metrics:{visitors:0,orders:0,revenue:3600},zeroEvidence:["visitors"]}),OPTS);
  assert.equal(r2.status,"rejected","未列名的零字段不得受理");
  assert.equal(a.calls.insert,1);
});

test("1421F 空表冻结：授权域级冻结不依赖行标志",async()=>{
  const a=fakeInsertAdapter(new Map(),{caps:{atomicInsert:true,pagedScan3:true,
    scope:{tableId:"tblDaily",businessDay:DAY,frozen:true}}});
  const r=await p.insertDailyRow(a,dloc(),dpayload(),OPTS);
  assert.equal(r.status,"frozen","空表按授权域冻结判定");
  assert.equal(a.calls.insert,0);
});

test("1421F 游标重复与缺回执ID：扫描不可信/回执缺失先查后判",async()=>{
  // 游标重复：scan3 永远给同一 cursor
  const loop=fakeInsertAdapter(new Map());
  loop.scan3=async()=>({rows:[],next:"same"});
  const r1=await p.insertDailyRow(loop,dloc(),dpayload(),OPTS);
  assert.equal(r1.status,"check-first","游标重复=扫描不可信");
  assert.equal(loop.calls.insert,0);
  // 缺回执ID
  const noId=fakeInsertAdapter(new Map());
  noId.insert=async()=>({ok:true});
  const r2=await p.insertDailyRow(noId,dloc(),dpayload(),OPTS);
  assert.equal(r2.status,"check-first","缺回执行标识不能复核");
});

test("1421F 行身份缺省不得冒充读回成功",async()=>{
  // 回读行缺 key3/store/platform——不得把缺省当三键复核通过
  const bare=fakeInsertAdapter(new Map());
  bare.insert=async row=>{const rid="r-bare";
    bare.table.set(rid,{metrics:row.metrics,revision:1,source:row.source,batchId:row.batchId,businessDay:row.businessDay,recordId:rid});
    return {ok:true,recordId:rid};};
  const r=await p.insertDailyRow(bare,dloc(),dpayload(),OPTS);
  assert.equal(r.status,"quarantined","行身份字段不齐→隔离而非成功");
  // 行身份齐全但 batchId 不符→同样隔离
  const wrong=fakeInsertAdapter(new Map());
  wrong.insert=async row=>{const rid="r-w";
    wrong.table.set(rid,{metrics:row.metrics,revision:1,source:row.source,batchId:"other-batch",businessDay:row.businessDay,key3:row.key3,recordId:rid,store:row.store,platform:row.platform});
    return {ok:true,recordId:rid};};
  const r2=await p.insertDailyRow(wrong,dloc(),dpayload(),OPTS);
  assert.equal(r2.status,"quarantined","批次身份不符→隔离");
});

// ── 1454F/1506F 正式日报宿主适配入口 ─────────────────────────────────
// 虚构「已授权原 writer」：原表行=中文列名对象+recordId；宿主只允许
// 定位三列+固定三指标共六列透传，绝不调用泛化 upsert/update。
const HC=p.DAILY_REPORT_COLUMNS;
const hloc=(over={})=>({store:"store-shh",platform:"douyin-laike",businessDay:DAY,...over});
const hpayload=(over={})=>({metrics:{"曝光人数":120,"新增收藏":45,"新增评价":9},approved:true,
  declaredStore:"store-shh",declaredDay:DAY,batchId:"batch-1454",...over});
const hrow=(store,platform,day,metrics,extra={})=>({recordId:extra.recordId??("hr"+Math.random().toString(36).slice(2,8)),
  [HC.store]:store,[HC.platform]:platform,[HC.businessDay]:day,...metrics,...extra});
const fakeHostWriter=(seed=[],{pageSize=2,evidence={idempotentInsertOnly:true,fullPagination:true},
  insertBomb=false,insertFail=false,readBomb=false,scanThrow=false,inFlight=null,omit={}}={})=>{
  const table=new Map();let seq=0;
  for(const r of seed)table.set(r.recordId,r);
  const calls={scanPages:0,insertOnly:0,readById:0,inFlight:0,genericWrite:0};
  const written=[];
  const deps={};
  if(!omit.scanPage)deps.scanPage=async(q,cursor)=>{
    calls.scanPages++;
    if(scanThrow)throw new Error("credential-missing");
    const all=[...table.values()].filter(r=>r[HC.store]===q.store&&r[HC.platform]===q.platform&&r[HC.businessDay]===q.businessDay);
    const i=cursor?+cursor:0;const rows=all.slice(i*pageSize,(i+1)*pageSize);
    return {rows,next:(i+1)*pageSize<all.length?String(i+1):null};
  };
  if(!omit.insertOnly)deps.insertOnly=async fields=>{
    calls.insertOnly++;written.push({...fields});
    if(insertBomb){const rid="rec-late";table.set(rid,{recordId:rid,...fields});throw new Error("timeout");}
    if(insertFail)return {ok:false,reason:"conflict"};
    for(const r of table.values())
      if(r[HC.store]===fields[HC.store]&&r[HC.platform]===fields[HC.platform]&&r[HC.businessDay]===fields[HC.businessDay])
        return {ok:false,reason:"exists"};
    const rid="rec"+(++seq);table.set(rid,{recordId:rid,...fields});
    return {ok:true,recordId:rid};
  };
  if(!omit.readById)deps.readById=async rid=>{calls.readById++;if(readBomb)throw new Error("down");return table.get(rid)??null;};
  if(inFlight!==null)deps.inFlight=async()=>{calls.inFlight++;return inFlight;};
  deps.evidence=evidence;
  // 泛化写原语——宿主契约绝不允许触达
  deps.upsert=async()=>{calls.genericWrite++;return {ok:true};};
  deps.update=async()=>{calls.genericWrite++;return {ok:true};};
  return {deps,calls,table,written};
};
const hostOf=(w,over={})=>p.dailyReportHostAdapter(w.deps,{tableId:"tblDaily",businessDay:DAY,...over});

test("1454F 宿主接入：仅六列透传原表，泛化写原语零调用",async()=>{
  assert.deepEqual([...p.DAILY_REPORT_TRIPLE],["曝光人数","新增收藏","新增评价"],"固定非财务三指标");
  const w=fakeHostWriter();const host=hostOf(w);
  assert.deepEqual(host.missing,[]);
  const r=await p.insertDailyReportRow(host,hloc(),hpayload());
  assert.equal(r.status,"inserted");
  assert.equal(w.calls.insertOnly,1);
  const fields=w.written[0];
  assert.deepEqual(Object.keys(fields).sort(),
    [HC.store,HC.platform,HC.businessDay,"曝光人数","新增收藏","新增评价"].sort(),
    "写原表恰为定位三列+固定三指标");
  assert.equal(fields[HC.store],"store-shh");
  assert.equal(fields["曝光人数"],120);
  assert.equal(fields.batchId,undefined,"批次标识不落原表");
  assert.equal(fields.source,undefined,"来源标记不落原表");
  assert.equal(w.calls.genericWrite,0,"泛化 upsert/update 零调用");
});

test("1454F 拒绝财务/其他列与 visitors/orders/revenue 口径",async()=>{
  const w=fakeHostWriter();const host=hostOf(w);
  for(const metrics of [
    {"曝光人数":1,"新增收藏":2,"新增评价":3,"流水":99},
    {"曝光人数":1,"新增收藏":2,"新增评价":3,"结算金额":50},
    {visitors:1,orders:2,revenue:3},
    {"曝光人数":1,"新增收藏":2},
  ]){
    const r=await p.insertDailyReportRow(host,hloc(),hpayload({metrics}));
    assert.equal(r.status,"rejected",JSON.stringify(metrics));
  }
  assert.equal(w.calls.insertOnly,0,"财务/其他列一律不写");
  // 错店声明
  const r2=await p.insertDailyReportRow(host,hloc(),hpayload({declaredStore:"store-other"}));
  assert.equal(r2.status,"identity-unclear","错店=身份不明");
  // 授权日不符→挂起（声明与定位一致，越出 scope 单一业务日）
  const r3=await p.insertDailyReportRow(host,hloc({businessDay:YDAY}),hpayload({declaredDay:YDAY}));
  assert.equal(r3.status,"suspended","越出单一业务日授权域→挂起");
});

test("1454F 同键已存在部分行不得覆盖，原行不变",async()=>{
  const partial=hrow("store-shh","douyin-laike",DAY,{"曝光人数":120}); // 仅部分值
  const other=hrow("store-shh","meituan",DAY,{"曝光人数":1,"新增收藏":2,"新增评价":3},{recordId:"other-1"});
  const snapshot=JSON.stringify([partial,other]);
  const w=fakeHostWriter([partial,other],{pageSize:10});const host=hostOf(w);
  const r=await p.insertDailyReportRow(host,hloc(),hpayload());
  assert.equal(r.status,"exists","部分值行同样占位——不覆盖");
  assert.equal(w.calls.insertOnly,0);
  assert.equal(JSON.stringify([partial,other]),snapshot,"原行字节级不变");
});

test("1454F 同页与跨页重复一律挂起不写",async()=>{
  const mk=(rid,v)=>hrow("store-shh","douyin-laike",DAY,{"曝光人数":v,"新增收藏":1,"新增评价":1},{recordId:rid});
  // 同页重复（pageSize=10 一页装下）
  const w1=fakeHostWriter([mk("d1",1),mk("d2",2)],{pageSize:10});
  const r1=await p.insertDailyReportRow(hostOf(w1),hloc(),hpayload());
  assert.equal(r1.status,"ambiguous","同页重复→不写待人工");
  assert.equal(w1.calls.insertOnly,0);
  // 跨页重复（pageSize=1，三行分三页——查尽才知）
  const w2=fakeHostWriter([mk("d1",1),mk("d2",2),mk("d3",3)],{pageSize:1});
  const r2=await p.insertDailyReportRow(hostOf(w2),hloc(),hpayload());
  assert.equal(r2.status,"ambiguous","跨页重复→不写待人工");
  assert.equal(w2.calls.insertOnly,0);
  assert.ok(w2.calls.scanPages>=3,"跨页必须查尽才发现重复");
});

test("1454F 冻结与在途：域级/行级冻结、writer在途队列均不写",async()=>{
  const w1=fakeHostWriter([],{evidence:{idempotentInsertOnly:true,fullPagination:true}});
  const hostFrozen=p.dailyReportHostAdapter(w1.deps,{tableId:"tblDaily",businessDay:DAY,frozen:true});
  assert.equal((await p.insertDailyReportRow(hostFrozen,hloc(),hpayload())).status,"frozen","域级冻结→frozen");
  assert.equal(w1.calls.insertOnly,0);
  // 行级冻结标志透传
  const frozenRow=hrow("store-shh","douyin-laike",DAY,{"曝光人数":1,"新增收藏":1,"新增评价":1},{recordId:"fz",frozen:true});
  const w2=fakeHostWriter([frozenRow],{pageSize:10});
  assert.equal((await p.insertDailyReportRow(hostOf(w2),hloc(),hpayload())).status,"frozen","行级冻结→frozen");
  // writer 侧在途队列
  const w3=fakeHostWriter([],{inFlight:true});
  assert.equal((await p.insertDailyReportRow(hostOf(w3),hloc(),hpayload())).status,"in-flight","在途占用→不写");
  assert.equal(w3.calls.insertOnly,0);
  // 在途状态不可读→先查后判
  const w4deps={...fakeHostWriter([]).deps,inFlight:async()=>{throw new Error("queue-down");}};
  const host4=p.dailyReportHostAdapter(w4deps,{tableId:"tblDaily",businessDay:DAY});
  assert.equal((await p.insertDailyReportRow(host4,hloc(),hpayload())).status,"check-first","在途不可读→check-first");
});

test("1454F 写后回读超时重查：不可直接重试，重入见行即exists",async()=>{
  const w=fakeHostWriter([],{insertBomb:true});const host=hostOf(w);
  const r1=await p.insertDailyReportRow(host,hloc(),hpayload());
  assert.equal(r1.status,"check-first","写后读回超时→先查后判");
  const r2=await p.insertDailyReportRow(host,hloc(),hpayload());
  assert.equal(r2.status,"exists","重入先查见已落地行→exists");
  assert.equal(w.calls.insertOnly,1,"全程仅一次写尝试，绝不盲补发");
  // 读回复核超时同样先查后判
  const w2=fakeHostWriter([],{readBomb:true});const host2=hostOf(w2);
  assert.equal((await p.insertDailyReportRow(host2,hloc(),hpayload())).status,"check-first");
  assert.equal((await p.insertDailyReportRow(host2,hloc(),hpayload())).status,"exists");
  assert.equal(w2.calls.insertOnly,1);
});

test("1454F 凭据/能力缺失：明确缺项挂起，无据不声明原子能力",async()=>{
  // 全缺：deps 为空对象——凭据未注入
  const empty=p.dailyReportHostAdapter({}, {tableId:"tblDaily",businessDay:DAY});
  assert.ok(empty.missing.length>=4,"缺项须明列");
  assert.ok(empty.missing.some(m=>/scanPage/.test(m))&&empty.missing.some(m=>/insertOnly/.test(m))
    &&empty.missing.some(m=>/readById/.test(m))&&empty.missing.some(m=>/证据|evidence/.test(m)),
    "缺项含原语与能力证据");
  const r1=await p.insertDailyReportRow(empty,hloc(),hpayload());
  assert.equal(r1.status,"suspended","凭据缺失→挂起不写");
  assert.match(r1.detail,/缺项|scanPage/);
  // 原语齐但无证据：不得无据声明原子能力
  const noEv=fakeHostWriter([],{evidence:{}});
  const host2=p.dailyReportHostAdapter(noEv.deps,{tableId:"tblDaily",businessDay:DAY});
  assert.ok(host2.missing.length>0,"无据→仍缺项");
  assert.equal((await p.insertDailyReportRow(host2,hloc(),hpayload())).status,"suspended","无据声明→挂起");
  assert.equal(noEv.calls.insertOnly,0);
  // 只缺 readById：写后无法复核→挂起
  const noRb=fakeHostWriter([],{omit:{readById:true}});
  const host3=p.dailyReportHostAdapter(noRb.deps,{tableId:"tblDaily",businessDay:DAY});
  assert.equal((await p.insertDailyReportRow(host3,hloc(),hpayload())).status,"suspended");
  // 扫描抛凭据异常→check-first 不误判
  const w4=fakeHostWriter([],{scanThrow:true});
  assert.equal((await p.insertDailyReportRow(hostOf(w4),hloc(),hpayload())).status,"check-first","凭据失效扫描→先查后判");
});

test("混合批量汇总：各状态计数与缺项总数正确",async()=>{
  const lOk=loc(),lPart=loc({platform:"meituan",accountAlias:"shh-mt"}),
        lMiss=loc({platform:"xhs",accountAlias:"shh-xhs"}),
        lEmpty=loc({platform:"dianping",accountAlias:"shh-dp"});
  const port=fakePort(seed([
    [lOk,[rec({visitors:1,orders:2,revenue:3})]],
    [lPart,[rec({visitors:5})]],
    [lEmpty,[rec({})]],
  ]));
  const r=await p.reconcileDailyOriginals(port,DAY,[
    {locator:lOk,expectedFields:FIELDS},
    {locator:lPart,expectedFields:FIELDS},
    {locator:lMiss,expectedFields:FIELDS},
    {locator:lEmpty,expectedFields:FIELDS},
  ]);
  assert.equal(r.summary.total,4);
  assert.equal(r.summary.ok,1);
  assert.equal(r.summary.partial,1);
  assert.equal(r.summary.missing,1);
  assert.equal(r.summary.emptySync,1);
  assert.equal(r.summary.missingFieldTotal,2+3+3,"partial缺2+missing缺3+emptySync缺3");
});
