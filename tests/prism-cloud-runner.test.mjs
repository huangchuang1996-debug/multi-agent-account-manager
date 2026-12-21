import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// P0-2：02 云电脑守卫接入执行路径。隔离假页面驱动器，不连接任何真实云电脑或账号。
const result=await build({stdin:{contents:'export * from "./src/prism-cloud-runner";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const DAY="2025-01-07";
const TARGET="苏杭汇（昆山首创奥特莱斯店）";
const envA={alias:"env-suhang-a",persistentId:"persist-suhang-0001",brand:"苏杭汇",reviewStatus:"verified",verifiedAt:1,platformStates:{"抖音来客":"authenticated"},currentMerchant:"苏杭汇(昆山首创奥特莱斯店)"};
const task={id:"t-suhang-douyin",requestId:"req-0107",seat:"02",organization:"org-fake",project:"prj-fake",store:"苏杭汇",merchant:TARGET,platform:"抖音来客",businessDay:DAY,accountAlias:"acc-fake-a",authorityStoreId:"store-fiction-a",executor:"cloud-03",generation:3,loginGroup:"lg-fiction-a",capability:"collection"};
const authorityDeps={authority:{executorIdentity:"03",checkAuthority:async()=>({granted:true})}};
// 假页面：状态机按动作推进。所有数值均为虚构。
let t=1_000_000;
function fakePage(opts={}){
  const s={
    windows:opts.windows??[{order:1,environmentAlias:"env-other",persistentId:"persist-other-0002",visibleMerchant:"江南公社"},{order:2,environmentAlias:envA.alias,persistentId:envA.persistentId}],
    dialogs:opts.dialogs??[],
    picker:opts.picker??{candidates:[{text:"苏杭汇(昆山首创奥特莱斯店)"},{text:"苏杭汇(上海店)"},{text:"8812001",idOnly:true}],landingOverride:undefined},
    selected:undefined,scrollTop:0,report:opts.report,userActiveAt:opts.userActiveAt,acted:[],steps:0,
  };
  const confirm={top:980,bottom:1016};
  const page={
    state:s,
    clock:()=>(t+=500),
    observe(){
      s.steps++;
      const obs={at:t,windows:s.windows,focusedAlias:envA.alias};
      if(s.userActiveAt!==undefined&&s.acted.length>=s.userActiveAt)obs.userActive=true;
      const d=s.dialogs[0];
      if(d){const {cancelClicked,spacePressed,stubborn,sticky,...visible}=d;obs.systemDialog=visible;return obs;}
      if(s.report){obs.report={...s.report};obs.navigated=true;return obs;}
      obs.picker={listVisible:true,candidates:s.picker.candidates,selectedIndex:s.selected,hoverOnly:s.picker.hoverOnly,
        container:{scrollTop:s.scrollTop,clientHeight:600,scrollHeight:1200},confirm:{...confirm,inSameCard:s.picker.confirmInSameCard!==false,visible:true}};
      return obs;
    },
    act(a){
      s.acted.push(a.type+":"+(a.target??"")+(a.index!==undefined?":"+a.index:"")+(a.delta!==undefined?":"+Math.round(a.delta):""));
      const d=s.dialogs[0];
      if(d){
        if(a.type==="click"&&a.target==="cancel"){d.cancelClicked=true;if(!d.stubborn)s.dialogs.shift();}
        else if(a.type==="key"&&a.target==="cancel"){d.spacePressed=true;if(!d.sticky)s.dialogs.shift();}
        else if(a.type==="click"&&a.target==="free_experience"){s.dialogs.shift();s.dialogs.unshift({kind:"free-intro",layer:2,skipVisible:true});}
        else if(a.type==="click"&&a.target==="skip_free_intro")s.dialogs.shift();
        return;
      }
      if(a.type==="click"&&a.target==="merchant")s.selected=a.index;
      if(a.type==="scroll")s.scrollTop=Math.max(0,Math.min(600,s.scrollTop+a.delta));
      if(a.type==="click"&&a.target==="confirm"){
        const landing=s.picker.landingOverride??s.picker.candidates[s.selected].text;
        s.report={merchant:landing,rangeStart:DAY,rangeEnd:DAY,metrics:{people:812,newSaves:9,newReviews:3},evidenceRef:"shot-fake-01"};
      }
    },
  };
  return page;
}
const run=(page,extra={})=>p.runCloudRoute(page,{task,environment:envA,leases:[],clock:page.clock,...authorityDeps,...extra});
test("P0-2 守卫编排走通：乱序窗口按环境定位、原生弹窗取消后一次空格、免费引导两层、唯一全名选中、滚动到同卡确定、落地复核后才产出已核行",async()=>{
  const page=fakePage({dialogs:[{kind:"xdg-open",cancel:{visible:true,focused:true,keyboardTarget:"dialog"},stubborn:true},{kind:"free-intro",layer:1,freeActionVisible:true}]});
  const r=await run(page);
  assert.equal(r.status,"verified",r.reason);
  assert.deepEqual(page.state.acted.slice(0,4),["click:cancel","key:cancel","click:free_experience","click:skip_free_intro"]);
  assert.equal(page.state.acted.filter(a=>a.startsWith("key:")).length,1,"空格最多一次");
  assert.ok(page.state.acted.includes("click:merchant:0"));
  const scrollAt=page.state.acted.findIndex(a=>a.startsWith("scroll:")),confirmAt=page.state.acted.indexOf("click:confirm");
  assert.ok(scrollAt>0&&confirmAt>scrollAt,"确定按钮须先滚入视口再点");
  assert.equal(r.rows.length,1);
  const row=r.rows[0];
  assert.equal(row.store,"苏杭汇");assert.equal(row.platform,"抖音来客");assert.equal(row.day,DAY);
  assert.equal(row.environment,envA.alias);assert.equal(row.persistentId,envA.persistentId);
  assert.equal(row.people,812);assert.equal(row.identity,"verified");
  assert.equal(r.lease.active,false);assert.equal(r.lease.releaseReason,"completed");
  assert.ok(r.trace.length>=8);
  assert.ok(r.trace.every(step=>step.decision),"每步记录守卫判定");
});
test("P0-2 错店：确认后落地商户不符即拒收，不产出任何行并标分店待核",async()=>{
  const page=fakePage({picker:{candidates:[{text:"苏杭汇(昆山首创奥特莱斯店)"}],landingOverride:"江南公社(昆山店)"}});
  const r=await run(page);
  assert.equal(r.status,"rejected");
  assert.equal(r.gap,"分店待核");
  assert.match(r.reason,/落地商户/);
  assert.equal(r.rows.length,0);
});
test("P0-2 同名商户不唯一、只有编号或截断时不点选、不点确定",async()=>{
  for(const candidates of [[{text:"苏杭汇(昆山首创奥特莱斯店)"},{text:"苏杭汇（昆山首创奥特莱斯店）"}],[{text:"8812001",idOnly:true}],[{text:"苏杭汇(昆山首创奥…",truncated:true}]]){
    const page=fakePage({picker:{candidates}});
    const r=await run(page);
    assert.equal(r.status,"stopped");assert.equal(r.gap,"分店待核");
    assert.ok(!page.state.acted.some(a=>a.startsWith("click:merchant")||a==="click:confirm"),JSON.stringify(page.state.acted));
  }
});
test("P0-2 用户接管即挂起并撤销租约；交还后重新定位与复核，页面已换店则冻结不入账",async()=>{
  const page=fakePage({dialogs:[{kind:"free-intro",layer:1,freeActionVisible:true}],userActiveAt:2});
  const r=await run(page);
  assert.equal(r.status,"suspended");
  assert.equal(r.lease.active,false);assert.equal(r.lease.invalidatedBy,"user_takeover");
  const acted=page.state.acted.length;
  assert.equal(acted,2,"接管后不再动作");
  // 交还控制：用户期间切到了别店报表
  page.state.userActiveAt=undefined;
  page.state.windows=[{order:1,environmentAlias:envA.alias,persistentId:envA.persistentId,visibleMerchant:"江南公社(昆山店)"}];
  const again=await run(page,{leases:[r.lease]});
  assert.equal(again.status,"stopped");
  assert.equal(again.gap,"身份冻结");
  assert.equal(page.state.acted.length,acted,"身份冲突时不再点击");
  // 交还后回到选店页：新租约、完整复核后才入账
  const fresh=fakePage({userActiveAt:undefined});
  const ok=await run(fresh,{leases:[r.lease]});
  assert.equal(ok.status,"verified");
  assert.notEqual(ok.lease.acquiredAt,r.lease.acquiredAt);
});
test("P0-2 新实例持久标识变化、付费弹窗、取消键不可见时停止且不按键",async()=>{
  const fresh=fakePage({windows:[{order:1,environmentAlias:envA.alias,persistentId:"persist-new-instance-9"}]});
  const a=await run(fresh);
  assert.equal(a.status,"stopped");assert.match(a.reason,/未找到|新实例|持久/);assert.equal(fresh.state.acted.length,0);
  const pay=fakePage({dialogs:[{kind:"payment"}]});
  const b=await run(pay);
  assert.equal(b.gap,"费用提示");assert.equal(pay.state.acted.length,0);
  const hidden=fakePage({dialogs:[{kind:"xdg-open",cancel:{visible:false}}]});
  const c=await run(hidden);
  assert.equal(c.gap,"原生弹窗");assert.equal(hidden.state.acted.length,0);
  const unfocused=fakePage({dialogs:[{kind:"xdg-open",cancel:{visible:true,focused:false},stubborn:true}]});
  const d=await run(unfocused);
  assert.equal(d.gap,"原生弹窗");assert.deepEqual(unfocused.state.acted,["click:cancel"],"焦点未核时不按空格");
});
test("P0-2 环境未核验或同一持久环境已被占用时不开始操作",async()=>{
  const page=fakePage();
  const r=await p.runCloudRoute(page,{task,environment:{...envA,reviewStatus:"unverified"},leases:[],clock:page.clock,...authorityDeps});
  assert.equal(r.status,"rejected");assert.equal(page.state.acted.length,0);
  const busy={taskId:"other",seat:"02",environmentAlias:envA.alias,persistentId:envA.persistentId,targetStore:"苏杭汇",platform:"美团经营宝",businessDay:DAY,acquiredAt:0,expiresAt:Number.MAX_SAFE_INTEGER,active:true};
  const page2=fakePage();
  const r2=await run(page2,{leases:[busy]});
  assert.equal(r2.status,"stopped");assert.match(r2.reason,/占用|未完成/);assert.equal(page2.state.acted.length,0);
});
test("P0-2 原生弹窗点取消与一次空格后仍在：不再按第二次，停在原生弹窗并保留其余入口",async()=>{
  const page=fakePage({dialogs:[{kind:"xdg-open",cancel:{visible:true,focused:true,keyboardTarget:"dialog"},stubborn:true,sticky:true}]});
  const r=await run(page);
  assert.equal(r.status,"stopped");assert.equal(r.gap,"原生弹窗");
  assert.deepEqual(page.state.acted,["click:cancel","key:cancel"],"取消一次、空格一次后停止");
  assert.equal(r.lease.active,false);
});
test("P0-2 确定按钮属于其他对话框（不在同一商户卡片）时不点，记分店待核",async()=>{
  const page=fakePage({picker:{candidates:[{text:"苏杭汇(昆山首创奥特莱斯店)"}],confirmInSameCard:false}});
  const r=await run(page);
  assert.equal(r.status,"stopped");assert.equal(r.gap,"分店待核");
  assert.ok(!page.state.acted.includes("click:confirm"),JSON.stringify(page.state.acted));
  assert.equal(r.rows.length,0);
});
test("1354A 报表实际日期口径：前一日/跨日报表一律拒收记日期待核，同日报表才产出已核行",async()=>{
  // as_of 比业务日多一天：报表实际显示 2025-01-06，任务业务日 2025-01-07。
  // 结构化证据协议与 V4 文本回执同一不变量：报表实际日期必须等于业务日。
  const prior={merchant:TARGET,rangeStart:"2025-01-06",rangeEnd:"2025-01-06",metrics:{people:999,newSaves:9,newReviews:3},evidenceRef:"shot-prior-day"};
  const r1=await run(fakePage({report:prior}));
  assert.equal(r1.status,"rejected");assert.equal(r1.gap,"日期待核");assert.equal(r1.rows.length,0);
  // 起止日期不一致（跨日区间）同样拒绝：day 为空串，不等于业务日。
  const span={merchant:TARGET,rangeStart:"2025-01-06",rangeEnd:DAY,metrics:{people:999,newSaves:9,newReviews:3},evidenceRef:"shot-span"};
  const r2=await run(fakePage({report:span}));
  assert.equal(r2.status,"rejected");assert.equal(r2.gap,"日期待核");assert.equal(r2.rows.length,0);
  // 同日报表：rangeStart=rangeEnd=业务日，才允许进入证据校验并产出已核行。
  const same={merchant:TARGET,rangeStart:DAY,rangeEnd:DAY,metrics:{people:640,newSaves:4,newReviews:1},evidenceRef:"shot-same-day"};
  const r3=await run(fakePage({report:same}));
  assert.equal(r3.status,"verified",r3.reason);
  assert.equal(r3.rows.length,1);assert.equal(r3.rows[0].day,DAY);assert.equal(r3.rows[0].people,640);
});

test("C03 执行端核权: 核权器未接入、端点身份不符或声明不完整时，不观察不动作",async()=>{
  const page=fakePage();
  const missing=await p.runCloudRoute(page,{task,environment:envA,leases:[],clock:page.clock});
  assert.equal(missing.status,"rejected");
  assert.match(missing.reason,/核权器未接入/);
  assert.equal(page.state.steps,0,"开始前 fail-closed，连页面观察也不做");

  const wrong=fakePage();
  const wrongResult=await run(wrong,{authority:{executorIdentity:"cloud-04",checkAuthority:async()=>({granted:true})}});
  assert.equal(wrongResult.status,"rejected");
  assert.match(wrongResult.reason,/执行端身份不符/);
  assert.equal(wrong.state.steps,0);

  const incomplete=fakePage();
  const badTask={...task,generation:0};
  const incompleteResult=await run(incomplete,{task:badTask});
  assert.equal(incompleteResult.status,"rejected");
  assert.match(incompleteResult.reason,/合法代次|执行权声明/);
  assert.equal(incomplete.state.steps,0);
});

test("C03 执行端核权: 旧端复活、旧代次、过期租约和核权不可达均在动作前拒绝",async()=>{
  for(const [reason,raw] of [
    ["executor_mismatch",{granted:false,reason:"executor_mismatch"}],
    ["generation_stale",{granted:false,reason:"generation_stale"}],
    ["lease_expired",{granted:false,reason:"lease_expired"}],
    ["authority_unconfirmed",false],
  ]){
    const page=fakePage();
    const r=await run(page,{authority:{executorIdentity:"03",checkAuthority:async()=>raw}});
    assert.equal(r.status,"rejected",reason);
    assert.equal(r.gap,"身份冻结");
    assert.match(r.reason,new RegExp(reason));
    assert.equal(page.state.steps,0,reason+" 不应观察页面");
    assert.equal(page.state.acted.length,0,reason+" 不应动作");
  }
  const throwing=fakePage();
  const r=await run(throwing,{authority:{executorIdentity:"03",checkAuthority:async()=>{throw Error("offline")}}});
  assert.equal(r.status,"rejected");
  assert.match(r.reason,/authority_query_unavailable/);
  assert.equal(throwing.state.acted.length,0);
});

test("C03 执行端核权:  failover 中途失权后下一动作停止，不继续写页面",async()=>{
  const page=fakePage();
  const claims=[];
  const r=await run(page,{authority:{executorIdentity:"03",checkAuthority:async(claim)=>{
    claims.push(claim);
    return page.state.acted.length===0?{granted:true}:{granted:false,reason:"generation_stale"};
  }}});
  assert.equal(r.status,"rejected");
  assert.match(r.reason,/generation_stale/);
  assert.equal(page.state.acted.length,1,"只允许失权前已经发出的那一笔；下一动作必须停止");
  assert.equal(r.rows.length,0);
  assert.equal(r.lease.active,false,"失败退出仍释放本 runner 自己的环境租约");
  assert.ok(claims.some(c=>c.boundary==="action"&&c.executor==="03"&&c.generation===3));
});

test("C03 执行端核权: verified_output 边界失权时不产出可入账已核行",async()=>{
  const page=fakePage();
  const r=await run(page,{authority:{executorIdentity:"03",checkAuthority:async(claim)=>claim.boundary==="verified_output"?{granted:false,reason:"lease_expired"}:{granted:true}}});
  assert.equal(r.status,"rejected");
  assert.match(r.reason,/lease_expired/);
  assert.ok(page.state.acted.includes("click:confirm"),"业务动作已经发生后才失权");
  assert.equal(r.rows.length,0,"失权后不得把结果作为已核行输出");
});

test("C03 执行端核权: 云05回切后新持有者按最新代次放行且声明精确绑定键",async()=>{
  const page=fakePage();
  const claims=[];
  const handedBackTask={...task,executor:"cloud-05",generation:4,authorityStoreId:"store-fiction-b",loginGroup:"lg-fiction-b"};
  const r=await run(page,{task:handedBackTask,authority:{executorIdentity:"05",checkAuthority:async(claim)=>{claims.push(claim);return {granted:true};}}});
  assert.equal(r.status,"verified",r.reason);
  assert.ok(claims.length>=4,"start/lease/action/output 多边界重复核权");
  assert.deepEqual({...claims[0],atMs:undefined,boundary:undefined},{
    storeId:"store-fiction-b",platform:"抖音来客",capability:"collection",loginGroup:"lg-fiction-b",executor:"05",generation:4,atMs:undefined,boundary:undefined,
  });
  assert.ok(claims.every(c=>c.executor==="05"&&c.generation===4&&c.loginGroup==="lg-fiction-b"));
});
