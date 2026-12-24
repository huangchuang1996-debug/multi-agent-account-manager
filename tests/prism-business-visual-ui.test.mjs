import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const bundle=await build({stdin:{contents:'export * from "./src/prism-business-data";export * from "./src/prism-business";export * from "./src/prism-cloud-routes";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const map=new Map();
globalThis.localStorage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
globalThis.window={innerHeight:800,addEventListener(){},events:[],dispatchEvent(ev){this.events.push(ev)},confirm:()=>true};
globalThis.CustomEvent=class{constructor(type,init){this.type=type;this.detail=init?.detail}};
const state=()=>({platform:"macos",settings:{teamModeEnabled:false},providers:[],accounts:[],accountErrors:[],notes:[],groupChats:[],workOrders:[]});
const day=p.previousDay(p.businessDay(Date.now()));
const captured=p.businessDay(Date.now())+"T09:30:00+08:00";
const metric=(store,views)=>({store,platform:"抖音来客",alias:"门店日汇总",day,post:"store",source:"合成来源",captured,definition:"门店日汇总 V1",coverage:"完整",views,saves:2,comments:1,daily:{kind:"manual",scope:"门店"}});
const seed=(s,rows)=>{
  const d=p.blankLedger();d.metrics=rows;p.saveLedger(s,p.ledgerKey(s),d);return d;
};
test("经营首屏嵌入运营可视化，不把采集零新增写成零业绩",()=>{
  map.clear();
  const s=state();
  seed(s,[metric("苏杭汇",800),metric("江南公社",600)]);
  const html=p.renderBusiness(s,"overview");
  assert.match(html,/class="biz-visual"/);
  assert.match(html,/次数日报 2 \/ 9 个渠道完整/);
  assert.match(html,/data-biz-form="visualFilter"/);
  assert.match(html,/data-visual-think/);
  assert.match(html,/苏杭汇 · 800/);
  assert.match(html,/江南公社 · 600/);
  assert.doesNotMatch(html,/零业绩|独立顾客/);
});
test("筛选只重渲染视图不改经营数据，智库草稿走既有 prism:think 且不自动派发",async()=>{
  map.clear();
  const s=state();
  seed(s,[metric("苏杭汇",800),metric("江南公社",600)]);
  const before=p.readLedger(s);
  const notices=[];let renders=0;
  const ctx={getState:()=>s,notice:m=>notices.push(m),rerender(){renders++}};
  const original=globalThis.FormData,originalDoc=globalThis.document;
  globalThis.FormData=class extends Map{constructor(form){super(Object.entries(form.fields))}};
  const form={fields:{store:"江南公社",platform:"",metric:"views"},dataset:{bizForm:"visualFilter"},querySelector:()=>null};
  const think={dataset:{visualThink:"1",topic:"经营覆盖与增长动作复核",evidence:"合成证据"}};
  const root={dataset:{bizRev:String(before.revision),bizTab:"overview"},isConnected:true,
    querySelectorAll(q){
      if(q==="form[data-biz-form]")return [form];
      if(q==="[data-visual-think]")return [think];
      return [];
    },
    querySelector:()=>null,
  };
  globalThis.document={querySelector:q=>q==="[data-biz-rev]"?root:null,createElement:()=>({})};
  try{
    p.bindBusiness(ctx);
    await form.onsubmit({preventDefault(){}});
    assert.equal(renders,1);
    assert.equal(p.readLedger(s).metrics.length,before.metrics.length);
    assert.equal(p.readLedger(s).revision,before.revision);
    const filtered=p.renderBusiness(s,"overview");
    assert.match(filtered,/江南公社 · 600/);
    assert.doesNotMatch(filtered,/苏杭汇 · 800/);
    assert.equal(typeof think.onclick,"function");
    think.onclick();
    assert.equal(window.events.length,1);
    assert.equal(window.events[0].type,"prism:think");
    assert.equal(window.events[0].detail.topic,"经营覆盖与增长动作复核");
    assert.match(window.events[0].detail.evidence,/合成证据/);
    assert.equal(s.workOrders.length,0);
    assert.deepEqual(notices,[]);
  }finally{
    globalThis.FormData=original;globalThis.document=originalDoc;
  }
});

test("可视化时间筛选只改视图窗口，支持近三十日和自定义区间",async()=>{
  map.clear();
  const s=state();
  seed(s,[metric("苏杭汇",800)]);
  const notices=[];let renders=0;
  const ctx={getState:()=>s,notice:m=>notices.push(m),rerender(){renders++}};
  const original=globalThis.FormData,originalDoc=globalThis.document;
  globalThis.FormData=class extends Map{constructor(form){super(Object.entries(form.fields))}};
  const form={fields:{store:"",platform:"",metric:"views",window:"30",from:"",to:""},dataset:{bizForm:"visualFilter"},querySelector:()=>null};
  const root={dataset:{bizRev:"1",bizTab:"overview"},isConnected:true,querySelectorAll:(q)=>(q==="form[data-biz-form]"?[form]:[]),querySelector:()=>null};
  globalThis.document={querySelector:q=>q==="[data-biz-rev]"?root:null,createElement:()=>({})};
  try{
    p.bindBusiness(ctx);
    await form.onsubmit({preventDefault(){}});
    assert.equal(renders,1);
    assert.match(p.renderBusiness(s,"overview"),/实际覆盖 30 个业务日/);
    const start=new Date(Date.parse(day)-4*86400000).toISOString().slice(0,10);
    form.fields={store:"",platform:"",metric:"views",window:"custom",from:start,to:day};
    await form.onsubmit({preventDefault(){}});
    const html=p.renderBusiness(s,"overview");
    assert.match(html,/实际覆盖 5 个业务日/);
    assert.match(html,new RegExp(start+" 至 "+day.replace(/-/g,"-")));
    assert.equal(notices.length,0);
  }finally{
    globalThis.FormData=original;globalThis.document=originalDoc;
  }
});


test("云电脑环境绑定使用简单表单并显示身份已核、未登记状态",()=>{
  map.clear();
  const s=state();
  seed(s,[metric("苏杭汇",800)]);
  const html=p.renderBusiness(s,"overview");
  assert.match(html,/02 云电脑环境绑定/);
  assert.match(html,/身份已核 0/);
  assert.match(html,/平台未核验 0/);
  assert.match(html,/未登记 8/);
  assert.match(html,/data-biz-form="cloudEnvironments"/);
  assert.match(html,/name="alias0"/);
  assert.match(html,/name="persistent1"/);
  assert.match(html,/name="account1"/);
  assert.match(html,/name="douyin4"/);
  assert.match(html,/type="datetime-local" step="1" name="verified0"/);
  assert.doesNotMatch(html,/脱敏环境清单 JSON/);
  assert.match(html,/后端清单核对中/);
});


function cloudFormFields(index,overrides={}) {
  return {
    ["brand"+index]:"江南公社",
    ["alias"+index]:"env-jiangnan-form",
    ["persistent"+index]:"persist-jiangnan-form",
    ["merchant"+index]:"江南公社",
    ["account"+index]:"acc-redacted-jiangnan",
    ["verified"+index]:"2025-01-01T09:30",
    ["douyin"+index]:"authenticated",
    ["meituan"+index]:"authenticated",
    ...overrides,
  };
}
function cloudHarness(seedRows) {
  map.clear();
  const s=state();
  seed(s,seedRows);
  const notices=[];let renders=0;let backend={status:"missing",updatedAt:0,environments:[],frozenRoutes:[]};
  const ctx={getState:()=>s,notice:m=>notices.push(m),rerender(){renders++},
    async invoke(cmd,args){
      if(cmd==="prism_advisor_cloud_policy"){
        backend={status:"ready",updatedAt:Date.now(),environments:args.environments,frozenRoutes:[]};
        return {summary:"saved",frozenRoutes:[]};
      }
      if(cmd==="prism_advisor_cloud_policy_status")return backend;
      throw Error("unexpected command "+cmd);
    }};
  return {s,notices,backend:()=>backend,setBackend:v=>{backend=v},ctx,renders:()=>renders};
}
function bindCloudForm(h,fields) {
  const original=globalThis.FormData,originalDoc=globalThis.document;
  globalThis.FormData=class extends Map{constructor(form){super(Object.entries(form.fields))}};
  const form={fields,dataset:{bizForm:"cloudEnvironments"},querySelector:()=>null};
  const root={dataset:{bizRev:String(p.readLedger(h.s).revision),bizTab:"overview"},isConnected:true,
    querySelectorAll(q){
      if(q==="form[data-biz-form]")return [form];
      return [];
    },
    querySelector:()=>null,
  };
  globalThis.document={querySelector:q=>q==="[data-biz-rev]"?root:null,createElement:()=>({})};
  p.bindBusiness(h.ctx);
  return {form,root,cleanup(){globalThis.FormData=original;globalThis.document=originalDoc}};
}

test("云电脑环境表单保存成功后回读一致，本机镜像才写入",async()=>{
  const h=cloudHarness([metric("苏杭汇",800)]);
  const index=p.advisorCloudBrands.indexOf("江南公社");
  const {form,cleanup}=bindCloudForm(h,cloudFormFields(index));
  try{
    await form.onsubmit({preventDefault(){}});
    assert.equal(h.backend().environments.length,1);
    assert.equal(h.backend().environments[0].brand,"江南公社");
    assert.equal(p.readLedger(h.s).cloudEnvironments.length,1);
    assert.equal(p.readLedger(h.s).cloudEnvironments[0].persistentId,"persist-jiangnan-form");
    assert.equal(p.readLedger(h.s).cloudEnvironments[0].accountAlias,"acc-redacted-jiangnan");
    assert.deepEqual(h.notices,["已保存并回读本机记录"]);
    assert.equal(h.renders(),1);
  }finally{cleanup()}
});

test("后端已受理但本机保存失败时不写本机镜像并明确报警",async()=>{
  const h=cloudHarness([metric("苏杭汇",800)]);
  const index=p.advisorCloudBrands.indexOf("江南公社");
  const {form,cleanup}=bindCloudForm(h,cloudFormFields(index));
  const originalInvoke=h.ctx.invoke;
  h.ctx.invoke=async(cmd,args)=>{
    const result=await originalInvoke(cmd,args);
    if(cmd==="prism_advisor_cloud_policy_status"){
      const concurrent=p.readLedger(h.s);
      concurrent.extraStores=[...(concurrent.extraStores??[]),"并发核对门店"];
      p.saveLedger(h.s,p.ledgerKey(h.s),concurrent);
    }
    return result;
  };
  try{
    await form.onsubmit({preventDefault(){}});
    assert.equal(h.backend().environments.length,1);
    assert.equal(p.readLedger(h.s).cloudEnvironments,undefined);
    assert.equal(h.notices.length,1);
    assert.match(h.notices[0],/后端已受理但本机环境镜像保存失败/);
    assert.equal(h.renders(),0);
    const mirror=p.compareCloudPolicyMirror([],h.backend());
    assert.equal(mirror.status,"backend_only");
  }finally{cleanup()}
});


test("后端写入后无法回读时不写本机镜像并明确报警",async()=>{
  const h=cloudHarness([metric("苏杭汇",800)]);
  const index=p.advisorCloudBrands.indexOf("江南公社");
  const {form,cleanup}=bindCloudForm(h,cloudFormFields(index));
  const originalInvoke=h.ctx.invoke;
  h.ctx.invoke=async(cmd,args)=>{
    if(cmd==="prism_advisor_cloud_policy_status")throw Error("readback failed");
    return originalInvoke(cmd,args);
  };
  try{
    await form.onsubmit({preventDefault(){}});
    assert.equal(h.backend().environments.length,1);
    assert.equal(p.readLedger(h.s).cloudEnvironments,undefined);
    assert.equal(h.notices.length,1);
    assert.match(h.notices[0],/后端已受理但无法回读/);
    assert.equal(h.renders(),0);
  }finally{cleanup()}
});

test("页面加载后回读后端云电脑环境并显示镜像一致性",async()=>{
  const h=cloudHarness([metric("苏杭汇",800)]);
  const env={alias:"env-jiangnan-form",persistentId:"persist-jiangnan-form",brand:"江南公社",accountAlias:"acc-redacted-jiangnan",currentMerchant:"江南公社",verifiedAt:Date.parse("2025-01-01T09:30:00+08:00"),platformStates:{"抖音来客":"authenticated","美团经营宝":"authenticated"}};
  const ledger=p.readLedger(h.s);ledger.cloudEnvironments=[env];p.saveLedger(h.s,p.ledgerKey(h.s),ledger);
  h.setBackend({status:"ready",updatedAt:Date.now(),environments:[env],frozenRoutes:[]});
  const original=globalThis.FormData,originalDoc=globalThis.document;
  globalThis.FormData=class extends Map{constructor(form){super(Object.entries(form.fields))}};
  const form={fields:{},dataset:{bizForm:"cloudEnvironments"},querySelector:()=>null};
  const policyNote={textContent:"后端清单核对中…"};
  const root={dataset:{bizRev:String(p.readLedger(h.s).revision),bizTab:"overview"},isConnected:true,
    querySelectorAll(q){if(q==="form[data-biz-form]")return [form];return []},
    querySelector(q){return q==="[data-cloud-policy-status]"?policyNote:null},
  };
  globalThis.document={querySelector:q=>q==="[data-biz-rev]"?root:null,createElement:()=>({})};
  try{
    p.bindBusiness(h.ctx);
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(policyNote.textContent,"后端已受理清单与本机镜像一致");
    h.setBackend({status:"missing",updatedAt:0,environments:[],frozenRoutes:["江南公社/抖音来客"]});
    p.bindBusiness(h.ctx);
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.match(policyNote.textContent,/本机有环境镜像，但后端未受理/);
  }finally{globalThis.FormData=original;globalThis.document=originalDoc}
});
test("T131 重开十次性能记录与重复绑定不累积：一次提交只触发一次处理",async()=>{
  map.clear();
  const s=state();
  seed(s,[metric("苏杭汇",800),metric("江南公社",600)]);
  // 重开十次：完整 renderBusiness 计时记录，不允许线性劣化
  const timings=[];
  for(let i=0;i<10;i++){
    const t0=performance.now();
    const html=p.renderBusiness(s,"overview");
    timings.push(performance.now()-t0);
    assert.match(html,/class="biz-visual"/);
  }
  const first=timings[0],last=timings.at(-1);
  console.log("T131 reopen timings(ms):",timings.map(t=>t.toFixed(2)).join(","));
  assert.ok(last<first*3+5,"第十次重开不得显著劣化（实测首末 "+first.toFixed(2)+"/"+last.toFixed(2)+"ms）");
  // 重复绑定十次后一次提交：onsubmit 为属性赋值，处理只触发一次
  const before=p.readLedger(s);
  let renders=0;
  const ctx={getState:()=>s,notice(){},rerender(){renders++}};
  const originalFD=globalThis.FormData;
  globalThis.FormData=class extends Map{constructor(form){super(Object.entries(form.fields))}};
  const form={fields:{store:"江南公社",platform:"",metric:"views",window:"7",from:"",to:""},dataset:{bizForm:"visualFilter"},querySelector:()=>null};
  const root={dataset:{bizRev:String(before.revision),bizTab:"overview"},isConnected:true,
    querySelectorAll:q=>q==="form[data-biz-form]"?[form]:[],
    querySelector:()=>null,
  };
  const originalDoc=globalThis.document;
  globalThis.document={querySelector:q=>q==="[data-biz-rev]"?root:null,createElement:()=>({})};
  try{
    for(let i=0;i<10;i++)p.bindBusiness(ctx);
    renders=0;
    await form.onsubmit({preventDefault(){}});
    assert.equal(renders,1,"绑定十次后一次提交应只触发一次重渲染，实测 "+renders);
  }finally{
    globalThis.FormData=originalFD;
    globalThis.document=originalDoc;
  }
});

const seatAccount=(uuid,alias,extra={})=>({providerId:"muse",uuid,alias,createdAtMs:0,autoAlias:false,proxyUrl:null,timezone:null,avatarUrl:null,quotaText:null,quotaPercent:80,quotaDetail:null,authState:"authenticated",cookieExpiresAtMs:null,cookieSessionOnly:false,...extra});
const seatMember=(id,name,title,uuid)=>({id,name,title,positionId:"",avatarChar:name[0],account:uuid?{providerId:"muse",uuid}:null,methodEnabled:true,createdAtMs:0,updatedAtMs:0});
const seatState=(members,accounts)=>({...state(),providers:[{id:"muse",enabled:true}],accounts,prismMembers:members});
const actionLine=(html,label)=>(html.match(new RegExp('<span[^>]*>'+label+'[^<]*</span>'))||[""])[0];
const evidenceOf=html=>(html.match(/data-visual-think[^>]*data-evidence="([^"]*)"/)||["",""])[1];
const fourSeats=()=>[seatAccount("k01","01 · 视频剪辑 Kevi"),seatAccount("k02","02 · 商家经营"),seatAccount("k03","03 · 独立主审"),seatAccount("k06","06 · 运营统筹")];
test("P0-1 行动草稿从现有绑定取执行人和独立主审，不写死 01 总控，渲染不改绑",()=>{
  map.clear();
  const s=seatState([seatMember("lead","林岚","部门总监","k06"),seatMember("audit","沈砚","独立主审","k03"),seatMember("film","江屿","影视导演","k01")],fourSeats());
  seed(s,[metric("苏杭汇",800),metric("江南公社",600)]);
  const before=JSON.stringify({members:s.prismMembers,accounts:s.accounts});
  const html=p.renderBusiness(s,"overview");
  // C24 整合精确化:原全域扫射被 G03 邮件协作单说明文案(「01 总控,邮件协作单 编号。」
  // 派单关联规则)误伤——该文案与角色绑定无关。原意守恒:角色行不写死 01 总控。
  // 1337 复验补强:actionLine 匹配不到返回空串会假性通过——必须先核非空再核内容;
  // 分店执行行以店名开头(无统一标签前缀),按店名提取并核实际席位绑定
  for(const label of ["执行人候选","独立复核人候选","汇总接收人"]){
    const line=actionLine(html,label);
    assert.ok(line.length>0,label+" 行必须渲染存在——空行视同缺失不得假过");
    assert.doesNotMatch(line,/01 总控/,label+" 不得写死 01 总控");
  }
  // 分店执行多店联排共用一个 span——提取联排行再断店级片段
  const execRow=(html.match(/<span[^>]*>[^<]*江南公社 执行[^<]*<\/span>/)||[""])[0];
  assert.ok(execRow.length>0,"分店执行联排行必须渲染存在——空行视同缺失不得假过");
  const jnSeg=(execRow.split("；").find(seg=>seg.includes("江南公社 执行")))??"";
  assert.ok(jnSeg.length>0,"江南公社店级执行段必须在联排行内");
  assert.match(jnSeg,/07 江南公社经营/,"江南公社执行必须实名绑定 07 席位");
  assert.doesNotMatch(execRow,/01 总控/,"分店执行不得写死 01 总控");
  assert.match(actionLine(html,"执行人候选"),/02 · 商家经营/);
  const reviewer=actionLine(html,"独立复核人候选");
  assert.match(reviewer,/沈砚 · 独立主审/);
  assert.match(reviewer,/03 · 独立主审/);
  assert.doesNotMatch(reviewer,/林岚|Kevi|02 · 商家经营/);
  const evidence=evidenceOf(html);
  assert.match(evidence,/执行人候选：02 · 商家经营/);
  assert.match(evidence,/独立复核人候选：沈砚 · 独立主审（03 · 独立主审）/);
  assert.doesNotMatch(evidence,/01 总控/);
  assert.equal(JSON.stringify({members:s.prismMembers,accounts:s.accounts}),before,"渲染行动草稿不得改动成员或账号绑定");
});
test("P0-1 独立主审与执行人绑定同一账号时明示不能自审，不回退总控或影像席",()=>{
  map.clear();
  const s=seatState([seatMember("lead","林岚","部门总监","k06"),seatMember("audit","沈砚","独立主审","k02"),seatMember("film","江屿","影视导演","k01")],fourSeats());
  seed(s,[metric("苏杭汇",800)]);
  const html=p.renderBusiness(s,"overview");
  const reviewer=actionLine(html,"独立复核人候选");
  assert.match(reviewer,/不能自审/);
  assert.doesNotMatch(reviewer,/林岚|江屿|Kevi|03 · 独立主审/);
  assert.match(evidenceOf(html),/独立复核人候选：缺少可用独立主审/);
});
test("P0-1 独立主审未绑定或账号不可用时明示缺人，不臆造复核人",()=>{
  map.clear();
  const accounts=[seatAccount("k02","02 · 商家经营"),seatAccount("k03","03 · 独立主审",{authState:"expired"}),seatAccount("k06","06 · 运营统筹")];
  const s=seatState([seatMember("lead","林岚","部门总监","k06"),seatMember("audit","沈砚","独立主审","k03")],accounts);
  seed(s,[metric("苏杭汇",800)]);
  const html=p.renderBusiness(s,"overview");
  const reviewer=actionLine(html,"独立复核人候选");
  assert.match(reviewer,/缺少可用独立主审/);
  assert.match(reviewer,/暂不可用/);
  assert.doesNotMatch(reviewer,/林岚|06 · 运营统筹/);
  map.clear();
  const unbound=seatState([seatMember("lead","林岚","部门总监","k06"),seatMember("audit","沈砚","独立主审",null)],[seatAccount("k02","02 · 商家经营"),seatAccount("k06","06 · 运营统筹")]);
  seed(unbound,[metric("苏杭汇",800)]);
  assert.match(actionLine(p.renderBusiness(unbound,"overview"),"独立复核人候选"),/缺少可用独立主审/);
});
test("P0-1 找不到可用 02 执行账号时明示待核对，不把其他席位当执行人",()=>{
  map.clear();
  const s=seatState([seatMember("lead","林岚","部门总监","k06"),seatMember("audit","沈砚","独立主审","k03")],[seatAccount("k01","01 · 视频剪辑 Kevi"),seatAccount("k03","03 · 独立主审"),seatAccount("k06","06 · 运营统筹")]);
  seed(s,[metric("苏杭汇",800)]);
  const html=p.renderBusiness(s,"overview");
  const executor=actionLine(html,"执行人候选");
  assert.match(executor,/未找到可用的 02 商家经营/);
  assert.doesNotMatch(executor,/Kevi|林岚|沈砚/);
});
