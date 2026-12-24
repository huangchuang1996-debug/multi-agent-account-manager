import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({
  stdin:{contents:'export * from "./src/prism-business-roster";export * from "./src/prism-business-feed";export * from "./src/prism-business-coverage";export * from "./src/prism-coverage-gap-report";export {blankLedger} from "./src/prism-business-data";',resolveDir:process.cwd()},
  bundle:true,write:false,platform:"node",format:"esm",
});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
globalThis.localStorage={getItem:()=>null,setItem:()=>{}};

const key=uuid=>({providerId:"muse",uuid});
const acc=(uuid,alias)=>({...key(uuid),alias,authState:"authenticated",quotaPercent:80,quotaDetail:null,cookieExpiresAtMs:null});
const member=(id,name,title,uuid)=>({id,name,title,positionId:"",account:uuid?key(uuid):null});
const seats=[
  ["k02","02 · 商家经营"],["k03","03 · 独立主审"],
  ["k07","07 · 江南公社经营"],["k08","08 · 海屿季经营"],["k09","09 · 芝小官经营"],
];
function state(extra=[]){
  const all=[...seats,...extra];
  return {
    settings:{roleMethodInjectionEnabled:false,teamModeEnabled:false},
    localDeviceId:"offline",
    providers:[{id:"muse",enabled:true}],
    accounts:all.map(([u,a])=>acc(u,a)),
    groupChats:[],
    prismMembers:[
      member("ops","周衡","商家经营","k02"),
      member("audit","沈砚","独立主审","k03"),
      member("jn","江南席","江南公社经营","k07"),
      member("hy","海屿席","海屿季经营","k08"),
      member("zx","芝席","芝小官经营","k09"),
    ],
    cueDirectChats:[],
  };
}

test("名册区分汇总接收人 02 与分店实际执行人 07/08/09，03 独审",()=>{
  const r=p.businessActionRoster(state());
  assert.equal(r.summary.key,"muse:k02");
  assert.equal(r.executor.key,"muse:k02");
  assert.equal(r.reviewer.key,"muse:k03");
  const byStore=Object.fromEntries(r.executors.map(row=>[row.store,row]));
  assert.equal(byStore["苏杭汇"].seat,"02");
  assert.equal(byStore["江南公社"].seat,"07");
  assert.equal(byStore["江南公社"].pick.key,"muse:k07");
  assert.equal(byStore["海屿季"].pick.key,"muse:k08");
  assert.equal(byStore["芝小官"].pick.key,"muse:k09");
  assert.equal(byStore["PARTYKING星悦里"].seat,"02");
  assert.equal(byStore["PARTYKING钜潮荟"].seat,"02");
  const lines=p.rosterLines(r);
  assert.match(lines.summary,/汇总接收人：02/);
  assert.match(lines.executors,/江南公社 执行 07/);
  assert.match(lines.reviewer,/独立复核人候选/);
});

test("缺 07 账号时江南公社不造补采，02 正式批次句保持原口径",()=>{
  const s=state();
  s.accounts=s.accounts.filter(a=>a.uuid!=="k07");
  s.prismMembers=s.prismMembers.filter(m=>m.id!=="jn");
  const r=p.businessActionRoster(s);
  const jn=r.executors.find(row=>row.store==="江南公社");
  assert.equal(jn.pick,null);
  assert.equal(jn.recapture,false);
  assert.match(jn.recaptureNote,/无账号/);
  const plan=p.merchantRecapturePlan(s);
  assert.equal(plan.filter(row=>row.location==="江南公社").every(row=>row.recapture===false),true);
  assert.equal(plan.filter(row=>row.location==="苏杭汇").every(row=>row.recapture===true),true);
  assert.match(p.merchantRecaptureStatusLine(s),/不造补采/);
});

test("十条商家路径覆盖：总部合并不替代分店，缺报不填零，责任人按店",()=>{
  const d=p.blankLedger();
  assert.equal(p.expectedChannels(d).length,9);
  assert.equal(p.expectedTenChannels(d).length,10);
  const now=Date.parse("2026-12-21T12:00:00+08:00");
  const ten=p.coverageTenHistory(d,now,1)[0];
  assert.equal(ten.total,10);
  assert.equal(ten.missing,10);
  assert.equal(ten.rows.some(r=>r.store==="PARTYKING"),false);
  assert.equal(ten.rows.find(r=>r.store==="江南公社"&&r.platform==="抖音来客").owner,"07 江南公社经营");
  assert.equal(ten.rows.find(r=>r.store==="海屿季").owner,"08 海屿季经营");
  assert.equal(ten.rows.find(r=>r.store==="芝小官").owner,"09 芝小官经营");
  assert.equal(ten.rows.find(r=>r.store==="PARTYKING星悦里").owner,"02 商家经营");
  assert.equal(ten.rows.every(r=>r.status==="缺报"),true);
  const hist=p.coverageHistory(d,now,1)[0];
  assert.equal(hist.rows.find(r=>r.store==="江南公社").owner,"07 江南公社经营");
  assert.notEqual(hist.rows.find(r=>r.store==="江南公社").owner,"02 商家经营");
});

test("缺报报表透传责任人，缺失仍不显示为 0",()=>{
  const html=p.renderCoverageReport(p.coverageInputFromHistory([{
    day:"2026-12-20",
    rows:[{store:"江南公社",platform:"抖音来客",status:"缺报",reason:"未收到门店日汇总",gapSource:"巡检",owner:"07 江南公社经营",value:0}],
  }]));
  assert.match(html,/data-owner="07 江南公社经营"/);
  assert.match(html,/data-value-kind="missing"/);
  assert.doesNotMatch(html,/data-value-kind="zero"/);
});
