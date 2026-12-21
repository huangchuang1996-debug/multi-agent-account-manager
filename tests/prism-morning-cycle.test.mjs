import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// P1-3 智库完整集成：提案→拍板→派发→执行→异人复盘→复盘再提案（虚构案例，参考 9 岗位贯通链路）
const result=await build({stdin:{contents:'export * from "./src/prism-council";export * from "./src/prism-cycle";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
globalThis.localStorage={getItem:()=>null,setItem:()=>{}};
const key=uuid=>({providerId:"muse",uuid});
const acc=(uuid,alias)=>({...key(uuid),alias,authState:"authenticated",quotaPercent:80,quotaDetail:null,cookieExpiresAtMs:null});
const seats=[["k05","05 · 趋势研究","趋势研究"],["k04","04 · 文案编辑","文案编辑"],["k01","01 · 视频剪辑 Kevi","视频剪辑"],["k03","03 · 独立主审","独立主审"],["k06","06 · 运营统筹","运营统筹"]];
const state=()=>({settings:{roleMethodInjectionEnabled:false},localDeviceId:"offline",decisions:[],providers:[{id:"muse",enabled:true}],
  accounts:seats.map(([u,a])=>acc(u,a)),
  groupChats:[{id:"g-test",name:"智库贯通测试群（虚构）",members:seats.map(([u])=>key(u)),memberRoles:seats.map(([u,,r])=>({member:key(u),role:r})),sharedContext:"[prism-auto-team-protocol v1]",messages:[]}],
  prismMembers:[]});
const brief={title:"蓝橙冰茶小红书笔记排期优化",area:"智库",evidence:"虚构样例：近两周同类笔记中位数收藏率 2.1%",proposal:"按 04 文案、01 制作的既定分工产出三版草稿，排期隔日 18:00，一周后按收藏率复盘",impact:"收藏率提升，三天后可见",question:""};
function proposal(s,id="r1"){
  const rec={id,submittedBy:"muse:k05",createdAtMs:Date.now(),groupId:"g-test",sourceId:"src-1",brief,history:[]};
  s.decisions.push(rec);
  return rec;
}
const selected=(html,name)=>(html.match(new RegExp('data-route="'+name+'"[^>]*>(?:(?!</select>).)*?<option value="([^"]*)" selected','s'))||[])[1];

test("P1-3 智库全链：提案拍板派发到异人复盘再提案逐环渲染与校验",()=>{
  const s=state(),rec=proposal(s);
  // 1) 提案→拍板表单：执行人按岗位取（非写死），复盘人为独立主审
  const form=p.planForm(s,rec);
  const executor=selected(form,"executor"),reviewer=selected(form,"reviewer");
  assert.ok(executor&&executor!=="muse:k06","执行人不得默认 06 统筹");
  assert.equal(reviewer,"muse:k03","复盘人应为独立主审");
  assert.notEqual(executor,reviewer);
  // 2) 拍板读取：合法计划产出；自审拒绝
  const fields={executor,reviewer:"muse:k03",metric:"收藏率",hours:"72"};
  const card={querySelector:q=>{const k=q.split('"')[1];return {value:fields[k]??"",checked:false}}};
  const plan=p.readPlan(s,rec.id,card);
  assert.equal(plan.metric,"收藏率");
  assert.equal(plan.hours,72);
  assert.equal(plan.groupId,"g-test");
  // 3) 派发后执行跟踪：逐阶段渲染同一条链
  const cyc=(phase,extra={})=>({plan,actor:"muse:k06",executorLabel:"04 · 文案编辑",reviewerLabel:"03 · 独立主审",phase,
    executionId:"exec-1",reviewId:"rev-1",receipt:"",review:"",problem:"",nextId:"",dueMs:Date.now()+72*3600000,updatedMs:Date.now(),grantMs:0,automatic:false,...extra});
  rec.cycle=cyc("executing");
  let html=p.tracking(s,[rec],true,true);
  assert.match(html,/等待执行回执/);
  assert.match(html,/04 · 文案编辑/);
  assert.match(html,/03 · 独立主审/);
  // 4) 执行回执→观察期
  rec.cycle=cyc("observing",{receipt:"三版草稿已排期（虚构回执）"});
  html=p.tracking(s,[rec],true,true);
  assert.match(html,/观察效果/);
  assert.match(html,/三版草稿已排期/);
  // 5) 异人复盘→已收到复盘，复盘文本与下一轮建议贯通
  rec.cycle=cyc("reviewed",{receipt:"三版草稿已排期（虚构回执）",review:"收藏率 2.4% 高于同类中位数 2.1%（虚构），建议下一轮加大冰茶系列",nextId:"r2"});
  const next={id:"r2",submittedBy:"muse:k05",createdAtMs:Date.now(),groupId:"g-test",sourceId:"src-1",brief:{...brief,title:"冰茶系列加量排期",proposal:"下一轮：冰茶系列每周三版"},history:[]};
  html=p.tracking(s,[rec,next],true,true);
  assert.match(html,/已收到复盘/);
  assert.match(html,/建议下一轮加大冰茶系列/);
  assert.match(html,/下一轮方案 · 冰茶系列加量排期/);
  // 6) 复盘报告导出入口仅在已复盘出现
  assert.match(html,/导出复盘报告/);
  rec.cycle=cyc("executing");
  assert.doesNotMatch(p.tracking(s,[rec],true,true),/导出复盘报告/);
});
test("P1-3 同类两次人工采纳并收到复盘后出现免审升级入口，自动单不算",()=>{
  const s=state();
  const sig=(id)=>({id,submittedBy:"muse:k05",createdAtMs:Date.now(),groupId:"g-test",sourceId:"src-"+id,brief,history:[{result:"adopt",by:"muse:k06",atMs:Date.now(),note:""}]});
  const plan={groupId:"g-test",executor:key("k04"),reviewer:key("k03"),metric:"收藏率",hours:0,baseline:"",analysisOnly:true};
  const reviewed=(id)=>({...sig(id),cycle:{plan,actor:"muse:k06",executorLabel:"04",reviewerLabel:"03",phase:"reviewed",executionId:"e",reviewId:"v",receipt:"r",review:"ok",problem:"",nextId:"",dueMs:0,updatedMs:Date.now(),grantMs:0,automatic:false}});
  const a=reviewed("ra"),b=reviewed("rb");
  // 两次同类 reviewed+adopt → 首个可出现「启用同类只读免审」
  const html=p.tracking(s,[a,b],true,true);
  assert.match(html,/启用同类只读免审/);
  // 其中一个为自动单 → 不计入
  const auto={...reviewed("rc"),cycle:{...reviewed("rc").cycle,automatic:true}};
  const html2=p.tracking(s,[a,auto],true,true);
  assert.doesNotMatch(html2,/启用同类只读免审/);
});

test("T054 点击幂等：派单标记未决时重复派单拒绝，已采纳方案二次拍板拒绝",async()=>{
  const store=new Map();
  globalThis.localStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)};
  const {markSending,unresolved}=await import("data:text/javascript;base64,"+Buffer.from((await build({stdin:{contents:'export * from "./src/prism-claims";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"})).outputFiles[0].contents).toString("base64"));
  const s=state(),rec=proposal(s,"r-dup");
  // 标记机制属只读认领通道：brief 须带哨兵问句（与 prism-claims 哨兵字面一致，哨兵变更时本测试应变红）
  rec.brief={...rec.brief,question:"是否仅将本项交付物作为只读分析或草稿分派，并由另一账号独立复盘？"};
  // 第一次标记派单成功
  markSending(s,rec);
  assert.equal(unresolved(s,rec),true);
  // 双击/重试：第二次标记必须拒绝——不重复派单
  assert.throws(()=>markSending(s,rec),/派单已发起/);
  // 已采纳（有 cycle）的记录：readPlan 二次拍板拒绝
  const cyc={plan:{groupId:"g-test",executor:key("k04"),reviewer:key("k03"),metric:"收藏率",hours:72,baseline:"",analysisOnly:false},
    actor:"muse:k06",executorLabel:"04",reviewerLabel:"03",phase:"executing",executionId:"e1",reviewId:"",receipt:"",review:"",problem:"",nextId:"",dueMs:Date.now()+7200000,updatedMs:Date.now(),grantMs:0,automatic:false};
  rec.cycle=cyc;
  const fields={executor:"muse:k04",reviewer:"muse:k03",metric:"收藏率",hours:"72"};
  const card={querySelector:q=>{const k=q.split('"')[1];return {value:fields[k]??"",checked:false}}};
  assert.throws(()=>p.readPlan(s,rec.id,card),/拍板身份和方案状态/);
  // 变异对照：去掉 cycle 守卫逻辑上不成立——此处验证守卫存在性而非重注变异
});
