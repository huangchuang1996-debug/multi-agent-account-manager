import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const bundle=await build({
  stdin:{contents:'export * from "./src/prism-business-data";export * from "./src/prism-business-history";export * from "./src/prism-recovery";',resolveDir:process.cwd()},
  bundle:true,write:false,platform:"node",format:"esm",
});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
const NOW=Date.parse("2026-12-22T12:00:00+08:00");
const legacyHeader="城市,商圈,平台,品类,榜单,原生分店ID,分店别名,品牌别名,卡片类型,场景,对标类型,采样日期,采样时间,来源复核,详情核对,口径版本,排名,热度,星级,评价量,收藏,打卡,套餐,价格,广告,原件引用";

const sample=(over={})=>{
  const r={
    city:"南京",district:"金鹰商圈",platform:"点评",category:"火锅",board:"商圈热门榜",
    nativeId:"NJ-A-001",shop:"甲店",brand:"示例品牌",cardKind:"主卡",scene:"到店",benchKind:"同商圈",
    day:"2026-12-20",captured:"2026-12-20T10:00:00+08:00",reviewed:"已核",detail:"已核",definition:"公开榜V1",
    rank:"1",heat:"80",stars:"4.6",reviews:"120",saves:"30",checkins:"15",pkg:"双人套餐",price:"198",ad:"否",proof:"proof-a-20",coverageProof:"",
    ...over,
  };
  const base=[r.city,r.district,r.platform,r.category,r.board,r.nativeId,r.shop,r.brand,r.cardKind,r.scene,r.benchKind,
    r.day,r.captured,r.reviewed,r.detail,r.definition,r.rank,r.heat,r.stars,r.reviews,r.saves,r.checkins,r.pkg,r.price,r.ad,r.proof];
  return {legacy:base.join(","),current:base.concat(r.coverageProof).join(",")};
};
const parseCurrent=(...rows)=>p.parseRankSamples([p.rankHeader,...rows.map(r=>r.current)].join("\n"),NOW);
const parseLegacy=(...rows)=>p.parseRankSamples([legacyHeader,...rows.map(r=>r.legacy)].join("\n"),NOW);
const yesterday=(id,shop,rank,proof)=>sample({nativeId:id,shop,rank:String(rank),proof});
const today=(id,shop,rank,proof,coverageProof="")=>sample({nativeId:id,shop,rank:String(rank),proof,day:"2026-12-21",captured:"2026-12-21T10:00:00+08:00",coverageProof});

test("连续新榜首短片段没有完整范围证明时，旧店一律标未知而不是下榜",()=>{
  const rows=parseCurrent(
    yesterday("NJ-A-001","甲店",1,"proof-a-20"),
    yesterday("NJ-B-002","乙店",2,"proof-b-20"),
    today("NJ-C-003","新丙店",1,"proof-c-21"),
  );
  const changes=p.rankChanges(rows).filter(c=>c.day==="2026-12-21"&&["甲店","乙店"].includes(c.shop));
  assert.equal(changes.some(c=>c.kind==="下榜"),false);
  assert.deepEqual(new Set(changes.map(c=>c.kind+c.shop)),new Set(["未知甲店","未知乙店"]));
  assert.ok(changes.every(c=>/覆盖|完整范围|不能判定/.test(c.detail)));
});

test("完整范围证明一致且名次连续时，下榜使用覆盖证明与昨日对照原件",()=>{
  const rows=parseCurrent(
    yesterday("NJ-A-001","甲店",1,"proof-a-20"),
    yesterday("NJ-B-002","乙店",2,"proof-b-20"),
    today("NJ-C-003","新丙店",1,"proof-c-21","board-proof-21"),
    today("NJ-D-004","新丁店",2,"proof-d-21","board-proof-21"),
  );
  const dropped=p.rankChanges(rows).filter(c=>c.kind==="下榜"&&c.day==="2026-12-21");
  assert.deepEqual(dropped.map(c=>c.shop).sort(),["乙店","甲店"].sort());
  assert.ok(dropped.every(c=>c.proof==="board-proof-21"));
  assert.equal(dropped.find(c=>c.shop==="甲店")?.prevProof,"proof-a-20");
  assert.equal(dropped.find(c=>c.shop==="乙店")?.prevProof,"proof-b-20");
});

test("覆盖证明缺失、混用或名次断档都不能替代完整范围证明",()=>{
  for(const rows of [
    [
      yesterday("NJ-A-001","甲店",1,"proof-a-20"),
      yesterday("NJ-B-002","乙店",2,"proof-b-20"),
      today("NJ-C-003","新丙店",1,"proof-c-21","board-proof-21"),
      today("NJ-D-004","新丁店",2,"proof-d-21"),
    ],
    [
      yesterday("NJ-A-001","甲店",1,"proof-a-20"),
      yesterday("NJ-B-002","乙店",2,"proof-b-20"),
      today("NJ-C-003","新丙店",1,"proof-c-21","board-proof-21"),
      today("NJ-D-004","新丁店",3,"proof-d-21","board-proof-21"),
    ],
  ]){
    const parsed=parseCurrent(...rows);
    const changes=p.rankChanges(parsed).filter(c=>c.day==="2026-12-21"&&["甲店","乙店"].includes(c.shop));
    assert.equal(changes.some(c=>c.kind==="下榜"),false);
    assert.ok(changes.every(c=>c.kind==="未知"));
  }
  assert.throws(()=>parseCurrent(
    today("NJ-C-003","新丙店",1,"proof-c-21","board-proof-21"),
    today("NJ-D-004","新丁店",2,"proof-d-21","other-board-proof-21"),
  ),/覆盖证明/);
});

test("旧 26 列 CSV 与原记录仍可读取，但无覆盖证明只报未知",()=>{
  const rows=parseLegacy(
    yesterday("NJ-A-001","甲店",1,"proof-a-20"),
    yesterday("NJ-B-002","乙店",2,"proof-b-20"),
    today("NJ-C-003","新丙店",1,"proof-c-21"),
  );
  assert.equal(rows.length,3);
  assert.equal(rows.every(r=>r.coverageProof===undefined||r.coverageProof===""),true);
  const changes=p.rankChanges(rows).filter(c=>c.day==="2026-12-21"&&["甲店","乙店"].includes(c.shop));
  assert.equal(changes.some(c=>c.kind==="下榜"),false);
  assert.ok(changes.every(c=>c.kind==="未知"));
});

test("完整范围证明随本机账本保存、回读和恢复校验往返",()=>{
  memory.clear();
  const rows=parseCurrent(today("NJ-C-003","新丙店",1,"proof-c-21","board-proof-21"));
  const s={platform:"macos",localDeviceId:"h06-device",settings:{teamModeEnabled:false},providers:[],accounts:[],accountErrors:[],notes:[],groupChats:[],workOrders:[]};
  const key=p.ledgerKey(s),d=p.blankLedger();
  d.rankSamples=rows;
  p.saveLedger(s,key,d);
  const stored=p.readLedger(s);
  assert.equal(stored.rankSamples[0].coverageProof,"board-proof-21");
  assert.equal(p.validRecord(key,JSON.stringify(stored)),true);
});
