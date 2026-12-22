import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const bundle=await build({
  stdin:{contents:'export * from "./src/prism-business-data";export * from "./src/prism-business-history";export * from "./src/prism-business";export * from "./src/prism-recovery";',resolveDir:process.cwd()},
  bundle:true,write:false,platform:"node",format:"esm",
});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
globalThis.window={innerHeight:800,addEventListener(){}};

const NOW=Date.parse("2026-12-22T12:00:00+08:00");
const header=p.rankHeader;
const row=(over={})=>{
  const r={
    city:"南京",district:"金鹰商圈",platform:"点评",category:"火锅",board:"商圈热门榜",
    nativeId:"NJ-JY-001",shop:"金鹰广场店",brand:"示例品牌",cardKind:"主卡",scene:"到店",benchKind:"同商圈",
    day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",reviewed:"已核",detail:"已核",definition:"公开榜V1",
    rank:"3",heat:"80",stars:"4.6",reviews:"120",saves:"30",checkins:"15",pkg:"双人套餐",price:"198",ad:"否",proof:"proof-jy-20",coverageProof:"",
    ...over,
  };
  return [r.city,r.district,r.platform,r.category,r.board,r.nativeId,r.shop,r.brand,r.cardKind,r.scene,r.benchKind,
    r.day,r.captured,r.reviewed,r.detail,r.definition,r.rank,r.heat,r.stars,r.reviews,r.saves,r.checkins,r.pkg,r.price,r.ad,r.proof,r.coverageProof].join(",");
};
const csv=(...rows)=>[header,...rows].join("\n");
const parse=(...rows)=>p.parseRankSamples(csv(...rows),NOW);
const state=()=>({platform:"macos",localDeviceId:"g02-device",settings:{teamModeEnabled:false},providers:[],accounts:[],accountErrors:[],notes:[],groupChats:[],workOrders:[]});

test("解析保留缺数为空，拒绝序列号、私密字段和错误表头",()=>{
  const [ok]=parse(row({heat:"",saves:"",price:""}));
  assert.equal(ok.heat,null);
  assert.equal(ok.saves,null);
  assert.equal(ok.price,null);
  assert.equal(ok.rank,3);
  assert.throws(()=>p.parseRankSamples("城市,商圈\n南京,金鹰",NOW));
  assert.throws(()=>parse(row({proof:"https://example.com/x"})));
  assert.throws(()=>parse(row({shop:"设备序列号ABC"})));
  assert.throws(()=>parse(row({nativeId:"860123456789012"})));
  assert.throws(()=>parse(row({proof:"13800138000"})));
});

test("金鹰广场主卡与奥莱折叠店不能共榜，推广位和广告不进正式排行",()=>{
  const rows=parse(
    row(),
    row({nativeId:"NJ-AL-002",shop:"奥莱店",cardKind:"折叠店",rank:"1",proof:"proof-al-20"}),
    row({nativeId:"NJ-AD-003",shop:"推广店",cardKind:"推广位",rank:"1",ad:"是",proof:"proof-ad-20"}),
    row({nativeId:"NJ-AD-004",shop:"广告主卡",cardKind:"主卡",rank:"2",ad:"是",proof:"proof-ad2-20"}),
  );
  const boards=p.officialRankBoards(rows);
  assert.equal(boards.length,2);
  const main=boards.find(b=>b.cardKind==="主卡");
  const fold=boards.find(b=>b.cardKind==="折叠店");
  assert.deepEqual(main.rows.map(r=>r.shop),["金鹰广场店"]);
  assert.deepEqual(fold.rows.map(r=>r.shop),["奥莱店"]);
  assert.equal(main.rows.some(r=>r.shop==="奥莱店"),false);
  assert.equal(fold.rows.some(r=>r.shop==="金鹰广场店"),false);
  assert.equal(boards.some(b=>b.rows.some(r=>r.cardKind==="推广位"||r.ad==="是")),false);
});

test("无原生ID或来源未复核不进正式排行，同品牌多店按原生ID分列",()=>{
  const rows=parse(
    row({nativeId:"",shop:"无名分店",proof:"proof-noid-20"}),
    row({nativeId:"NJ-JY-009",shop:"待核店",reviewed:"待核",proof:"proof-wait-20"}),
    row({nativeId:"NJ-BR-011",shop:"同品牌甲店",cardKind:"同品牌多店",rank:"4",proof:"proof-br1-20"}),
    row({nativeId:"NJ-BR-012",shop:"同品牌乙店",cardKind:"同品牌多店",rank:"5",proof:"proof-br2-20"}),
  );
  const boards=p.officialRankBoards(rows);
  assert.equal(boards.some(b=>b.rows.some(r=>!r.nativeId||r.shop==="待核店"||r.shop==="无名分店")),false);
  const multi=boards.find(b=>b.cardKind==="同品牌多店");
  assert.deepEqual(multi.rows.map(r=>r.nativeId),["NJ-BR-011","NJ-BR-012"]);
});

test("同日更正取较晚采样，重复导入不新增，同次冲突整批拒绝",()=>{
  const first=parse(row({rank:"5",captured:"2026-12-20T10:00:00+08:00",proof:"proof-jy-20a"}));
  const later=parse(row({rank:"2",captured:"2026-12-20T18:00:00+08:00",proof:"proof-jy-20b"}));
  const merged=first.concat(p.rankDelta(first,later));
  const latest=p.latestRankSamples(merged);
  assert.equal(latest.length,1);
  assert.equal(latest[0].rank,2);
  assert.equal(latest[0].proof,"proof-jy-20b");
  assert.equal(p.rankDelta(merged,later).length,0);
  assert.throws(()=>p.rankDelta(merged,parse(row({rank:"9",captured:"2026-12-20T18:00:00+08:00",proof:"proof-jy-20b"}))));
  const changes=p.rankChanges(merged);
  assert.equal(changes.some(c=>c.kind==="同日更正"&&c.proof==="proof-jy-20b"),true);
});

test("跨日同口径对照排名热度星级评价收藏打卡套餐价格，口径变更与缺日不插值",()=>{
  const rows=parse(
    row({day:"2026-12-18",captured:"2026-12-18T10:00:00+08:00",rank:"5",heat:"70",stars:"4.5",reviews:"100",saves:"20",checkins:"10",price:"198",proof:"proof-jy-18"}),
    row({day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",rank:"3",heat:"80",stars:"4.6",reviews:"120",saves:"30",checkins:"15",price:"188",pkg:"三人套餐",proof:"proof-jy-20"}),
    row({nativeId:"NJ-JY-001",day:"2026-12-21",captured:"2026-12-21T10:00:00+08:00",definition:"公开榜V2",rank:"1",proof:"proof-jy-21"}),
  );
  const changes=p.rankChanges(rows);
  const gap=changes.find(c=>c.kind==="缺日"&&c.day==="2026-12-20");
  const same=changes.find(c=>c.kind==="跨缺日对照"&&c.day==="2026-12-20");
  const def=changes.find(c=>c.kind==="口径变更"&&c.day==="2026-12-21");
  assert.ok(gap);
  assert.match(gap.detail,/缺 1 日/);
  assert.ok(same);
  assert.match(same.detail,/排名 上升 2 名/);
  assert.match(same.detail,/热度 上升 10/);
  assert.match(same.detail,/星级 上升 0.1/);
  assert.match(same.detail,/评价量 上升 20/);
  assert.match(same.detail,/收藏 上升 10/);
  assert.match(same.detail,/打卡 上升 5/);
  assert.match(same.detail,/套餐 双人套餐 → 三人套餐/);
  assert.match(same.detail,/价格 下降 10/);
  assert.equal(same.proof,"proof-jy-20");
  assert.equal(same.prevProof,"proof-jy-18");
  assert.ok(def);
  assert.match(def.detail,/不做跨口径升降/);
  assert.equal(changes.some(c=>c.day==="2026-12-21"&&c.kind==="同口径对照"),false);
});

test("下榜仅在本日该榜已采样时成立，对标类型可分开看",()=>{
  const rows=parse(
    row({day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",proof:"proof-jy-20"}),
    row({nativeId:"NJ-AL-002",shop:"奥莱店",cardKind:"折叠店",rank:"1",day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",proof:"proof-al-20"}),
    row({nativeId:"NJ-SC-021",shop:"场景店",benchKind:"同场景",scene:"外卖",rank:"2",day:"2026-12-21",captured:"2026-12-21T10:00:00+08:00",proof:"proof-sc-21"}),
    row({nativeId:"NJ-JY-088",shop:"另一主卡",rank:"6",day:"2026-12-21",captured:"2026-12-21T10:00:00+08:00",proof:"proof-jy-88"}),
  );
  const changes=p.rankChanges(rows);
  assert.equal(changes.some(c=>c.kind==="下榜"&&c.shop==="金鹰广场店"&&c.day==="2026-12-21"),false);
  assert.equal(changes.some(c=>c.kind==="未知"&&c.shop==="金鹰广场店"&&c.day==="2026-12-21"),true);
  const scene=p.officialRankBoards(rows,"同场景");
  assert.equal(scene.every(b=>b.rows.every(r=>r.benchKind==="同场景")),true);
  assert.equal(p.officialRankBoards(rows,"内容标杆").length,0);
});

test("部分名单、缺日与未核记录不能判定下榜，完整可比榜才用当日原件",()=>{
  const partial=parse(
    row({nativeId:"NJ-JY-001",shop:"金鹰广场店",rank:"2",day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",proof:"proof-jy-20"}),
    row({nativeId:"NJ-JY-088",shop:"另一主卡",rank:"1",day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",proof:"proof-88-20"}),
    row({nativeId:"NJ-JY-088",shop:"另一主卡",rank:"1",day:"2026-12-21",captured:"2026-12-21T10:00:00+08:00",proof:"proof-88-21"}),
  );
  const partialChanges=p.rankChanges(partial);
  const partialUnknown=partialChanges.find(c=>c.shop==="金鹰广场店"&&c.day==="2026-12-21");
  assert.equal(partialChanges.some(c=>c.kind==="下榜"&&c.shop==="金鹰广场店"),false);
  assert.equal(partialUnknown?.kind,"未知");
  assert.equal(partialUnknown?.proof,"proof-88-21");
  assert.notEqual(partialUnknown?.proof,"proof-jy-20");

  const unreviewed=parse(
    row({day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",proof:"proof-jy-20"}),
    row({day:"2026-12-21",captured:"2026-12-21T10:00:00+08:00",reviewed:"待核",detail:"待核",proof:"proof-jy-21"}),
  );
  const unreviewedChanges=p.rankChanges(unreviewed);
  assert.equal(unreviewedChanges.some(c=>c.kind==="下榜"&&c.shop==="金鹰广场店"),false);
  assert.equal(unreviewedChanges.some(c=>c.kind==="未知"&&c.proof==="proof-jy-21"&&c.day==="2026-12-21"),true);

  const gap=parse(
    row({nativeId:"NJ-JY-001",shop:"金鹰广场店",rank:"2",day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",proof:"proof-jy-20"}),
    row({nativeId:"NJ-JY-088",shop:"另一主卡",rank:"1",day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",proof:"proof-88-20"}),
    row({nativeId:"NJ-JY-088",shop:"另一主卡",rank:"1",day:"2026-12-22",captured:"2026-12-22T10:00:00+08:00",proof:"proof-88-22"}),
    row({nativeId:"NJ-NEW-077",shop:"新上榜店",rank:"2",day:"2026-12-22",captured:"2026-12-22T10:00:00+08:00",proof:"proof-77-22"}),
  );
  const gapChanges=p.rankChanges(gap);
  assert.equal(gapChanges.some(c=>c.kind==="下榜"&&c.shop==="金鹰广场店"&&c.day==="2026-12-22"),false);
  assert.equal(gapChanges.some(c=>c.kind==="未知"&&c.shop==="金鹰广场店"&&c.day==="2026-12-22"),true);

  const complete=parse(
    row({nativeId:"NJ-JY-001",shop:"金鹰广场店",rank:"2",day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",proof:"proof-jy-20"}),
    row({nativeId:"NJ-JY-088",shop:"另一主卡",rank:"1",day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",proof:"proof-88-20"}),
    row({nativeId:"NJ-JY-088",shop:"另一主卡",rank:"1",day:"2026-12-21",captured:"2026-12-21T10:00:00+08:00",proof:"proof-88-21",coverageProof:"board-proof-21"}),
    row({nativeId:"NJ-NEW-077",shop:"新上榜店",rank:"2",day:"2026-12-21",captured:"2026-12-21T10:00:00+08:00",proof:"proof-77-21",coverageProof:"board-proof-21"}),
  );
  const completeChanges=p.rankChanges(complete);
  const dropped=completeChanges.find(c=>c.kind==="下榜"&&c.shop==="金鹰广场店"&&c.day==="2026-12-21");
  assert.ok(dropped);
  assert.equal(dropped.proof,"board-proof-21");
  assert.equal(dropped.prevProof,"proof-jy-20");
  assert.notEqual(dropped.proof,dropped.prevProof);
});

test("旧账本无榜单字段仍可回读，写入后恢复校验通过且原门店记忆保留",()=>{
  memory.clear();
  const s=state(),key=p.ledgerKey(s),d=p.blankLedger();
  p.saveLedger(s,key,d);
  assert.equal(p.readLedger(s).rankSamples,undefined);
  const html=p.historyPanel(p.readLedger(s),"","",true);
  assert.match(html,/门店运营记忆/);
  assert.match(html,/竞品分店榜单与跨日异动/);
  const next=p.readLedger(s);
  next.rankSamples=parse(row(),row({nativeId:"NJ-AL-002",shop:"奥莱店",cardKind:"折叠店",rank:"1",proof:"proof-al-20"}));
  p.saveLedger(s,key,next);
  const stored=p.readLedger(s);
  assert.equal(stored.rankSamples.length,2);
  assert.equal(p.validRecord(key,JSON.stringify(stored)),true);
  const panel=p.historyPanel(stored,"苏杭汇","",true);
  assert.match(panel,/苏杭汇/);
  assert.match(panel,/金鹰广场店/);
  assert.match(panel,/奥莱店/);
  assert.match(panel,/03原件 proof-jy-20/);
  assert.doesNotMatch(panel,/折叠店 · 金鹰广场店|主卡 · 奥莱店/);
});

test("经营首屏可导入预览确认，重复导入提示且不改原记录",async()=>{
  memory.clear();
  const s=state();
  const notices=[];
  const originalDoc=globalThis.document,originalForm=globalThis.FormData;
  try{
    globalThis.FormData=class{constructor(el){return new Map(Object.entries(el.values||{}));}};
    const mount=()=>{
      const html=p.renderBusiness(s,"overview");
      assert.match(html,/data-biz-form="rankSamples"/);
      assert.match(html,/导入四平台公开竞品榜单样本/);
      return html;
    };
    mount();
    const file={size:csv(row(),row({nativeId:"NJ-AL-002",shop:"奥莱店",cardKind:"折叠店",rank:"1",proof:"proof-al-20"})).length,
      text:async()=>csv(row(),row({nativeId:"NJ-AL-002",shop:"奥莱店",cardKind:"折叠店",rank:"1",proof:"proof-al-20"}))};
    const submit=async(name,values,withFile)=>{
      const el={dataset:{bizForm:name},values,querySelector:q=>withFile&&String(q).includes("file")?{files:[file]}:null};
      const root={isConnected:true,dataset:{bizRev:String(p.readLedger(s).revision),bizTab:"overview"},
        querySelector:()=>null,querySelectorAll:q=>q==="form[data-biz-form]"?[el]:[]};
      globalThis.document={querySelector:()=>root};
      p.bindBusiness({getState:()=>s,rerender(){},notice:m=>notices.push(m),invoke(){assert.fail("不应请求平台");}});
      await el.onsubmit({preventDefault(){}});
    };
    await submit("rankSamples",{},true);
    assert.equal(p.readLedger(s).revision,0);
    assert.match(notices.at(-1),/待新增/);
    await submit("confirmRankSamples",{confirmed:"on"});
    assert.equal(p.readLedger(s).rankSamples.length,2);
    const html=p.renderBusiness(s,"overview");
    assert.match(html,/金鹰广场店/);
    assert.match(html,/奥莱店/);
    assert.match(html,/主卡/);
    assert.match(html,/折叠店/);
    await submit("rankSamples",{},true);
    assert.match(notices.at(-1),/无需重复写入/);
    assert.equal(p.readLedger(s).rankSamples.length,2);
    s.settings.teamModeEnabled=true;
    s.teamSession={username:"只读",role:"readonly"};
    assert.doesNotMatch(p.renderBusiness(s,"overview"),/导入四平台公开竞品榜单样本|金鹰广场店/);
  }finally{
    globalThis.document=originalDoc;globalThis.FormData=originalForm;
  }
});
