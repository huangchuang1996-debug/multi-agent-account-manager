import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// P0-1 下游：运营可视化草稿 → 智库议题 → 拍板表单，在独立测试群（虚构账号）中核对执行人与独立主审。
const result=await build({stdin:{contents:'export * from "./src/prism-council";export * from "./src/prism-cycle";export * from "./src/prism-business-roster";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
globalThis.localStorage={getItem:()=>null,setItem:()=>{}};
const key=uuid=>({providerId:"muse",uuid});
const acc=(uuid,alias,extra={})=>({...key(uuid),alias,authState:"authenticated",quotaPercent:80,quotaDetail:null,cookieExpiresAtMs:null,...extra});
const member=(id,name,title,uuid)=>({id,name,title,positionId:"",account:uuid?key(uuid):null});
const seats=[["k01","01 · 视频剪辑 Kevi","视频剪辑"],["k06","06 · 运营统筹","运营统筹"],["k02","02 · 商家经营","商家经营"],["k03","03 · 独立主审","独立主审"]];
const state=(roles=seats)=>({settings:{roleMethodInjectionEnabled:false},localDeviceId:"offline",decisions:[],providers:[{id:"muse",enabled:true}],
  accounts:seats.map(([u,a])=>acc(u,a)),
  groupChats:[{id:"g-test",name:"独立测试群（虚构）",members:roles.map(([u])=>key(u)),memberRoles:roles.map(([u,,r])=>({member:key(u),role:r})),sharedContext:"[prism-auto-team-protocol v1]",messages:[]}],
  prismMembers:[member("lead","林岚","部门总监","k06"),member("audit","沈砚","独立主审","k03"),member("film","江屿","影视导演","k01")]});
const selected=(html,name)=>(html.match(new RegExp('data-route="'+name+'"[^>]*>(?:(?!</select>).)*?<option value="([^"]*)" selected','s'))||[])[1];
function draftDecision(s){
  const r=p.businessActionRoster(s);
  const evidence=["门店范围：苏杭汇","指标口径：有效曝光（次数）",p.rosterLines(r).executor,p.rosterLines(r).reviewer,"证据：苏杭汇 / 美团经营宝：缺报"].join("\n");
  const a=p.startAgenda("经营覆盖与增长动作复核",evidence,"g-test");
  a.proposal="先补齐门店缺报渠道，再按同口径复核曝光变化";
  const rec={id:"r1",...p.decisionArgs(a),history:[]};
  s.decisions=[rec];
  return rec;
}
test("P0-1 经营草稿进入智库后默认执行人为 02 商家经营，不误派 06 统筹或 01 影像",()=>{
  const s=state(),rec=draftDecision(s);
  const before=JSON.stringify({m:s.prismMembers,a:s.accounts,g:s.groupChats});
  const form=p.planForm(s,rec);
  assert.equal(selected(form,"executor"),"muse:k02","经营议题默认执行人应为 02 商家经营");
  assert.equal(selected(form,"reviewer"),"muse:k03","智库复盘人应为独立主审");
  assert.equal(JSON.stringify({m:s.prismMembers,a:s.accounts,g:s.groupChats}),before,"表单渲染不得改绑");
});
test("P0-1 拍板读取拒绝执行人自审，独立主审缺席时不默认任何复盘人",()=>{
  const s=state(),rec=draftDecision(s);
  const fields={executor:"muse:k02",reviewer:"muse:k02",metric:"有效曝光",hours:"24"};
  const card={querySelector:q=>{const k=q.split('"')[1];return {value:fields[k]??"",checked:false}}};
  assert.throws(()=>p.readPlan(s,"r1",card),/独立/);
  fields.reviewer="muse:k03";
  const plan=p.readPlan(s,"r1",card);
  assert.equal(plan.executor.uuid,"k02");assert.equal(plan.reviewer.uuid,"k03");
  const noAudit=state(seats.filter(([u])=>u!=="k03")),rec2=draftDecision(noAudit);
  const form=p.planForm(noAudit,rec2);
  assert.equal(selected(form,"reviewer"),"","缺独立主审时复盘人保持未选，不回退统筹或执行人");
  assert.match(form,/项目内缺少可用的独立主审/);
  assert.doesNotMatch(p.planForm(s,rec),/项目内缺少可用的独立主审/);
});
