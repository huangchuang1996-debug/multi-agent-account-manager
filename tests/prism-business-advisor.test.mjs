import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const modules=["data","feed","advisor","advisor-history",""];
const bundle=await build({stdin:{contents:modules.map(v=>'export * from "./src/prism-business'+(v?'-'+v:"")+'";').join("")+'export * from "./src/prism-cloud-routes";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
let writes=0;
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>{memory.set(k,v);writes++;}};
const now=Date.parse("2025-01-01T10:00:00+08:00");
const next=now+86400000;
const row="苏杭汇,美团经营宝,2024-12-31,2025-01-01T09:30+08:00,100,0,1";
const receipt=(...rows)=>[p.advisorHeader,...rows].join("\n");
const freezeLine=line=>line.startsWith("江南公社,")?line.split(",").map((v,i)=>i>3?"":v).join(","):line;
const frozenRows=rows=>rows.map(freezeLine);
function fixture(){
  memory.clear();writes=0;
  const seat={providerId:"muse",uuid:crypto.randomUUID()};
  const room={providerId:"muse",accountUuid:seat.uuid,activeTopicId:"topic-fresh",archivedTopics:[],messages:[]};
  const s={platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},
    accounts:[{...seat,alias:"02 · 商家经营"}],cueDirectChats:[room],groupChats:[],workOrders:[]};
  const add=(text,ms=now,first=p.advisorDailyRequest)=>{
    const q={id:crypto.randomUUID(),content:first+"\n只核对前一日经营数据",role:"user",targets:[seat],status:"done",createdAtMs:ms-1};
    const a={id:crypto.randomUUID(),content:text,sender:seat,role:"assistant",replyToId:q.id,status:"done",createdAtMs:ms};
    room.messages.push(q,a);
    return a;
  };
  return {s,room,add};
}
test("原话题与专用旁聊只收一次，按店日保留，跨年无会话仍可回看，不污染次数日结",()=>{
  const {s,room,add}=fixture();
  add(receipt(row),now,p.advisorRequest);
  room.archivedTopics.push({id:"topic-old",messages:room.messages});
  room.messages=[];
  add(receipt(row,"缺项说明：自由说明不要保留"));
  assert.equal(p.operationStatus(s,now).people.length,1);
  assert.equal(writes,0);
  const run=p.syncOperations(s,now);
  assert.equal(run.savedPeople,1);
  assert.equal(run.added,0);
  assert.equal(writes,1);
  assert.doesNotMatch([...memory.values()].join(""),/自由说明|只核对前一日/);
  assert.equal(p.syncOperations(s,now).savedPeople,undefined);
  assert.equal(writes,1);
  add(receipt(row.replace("2025-01-01T","2025-01-02T").replace("2024-12-31","2025-01-01").replace("100,0,1","200,,1")),next);
  const second=p.syncOperations(s,next);
  assert.equal(second.savedPeople,1);
  assert.equal(second.people.length,2);
  assert.equal(writes,2);
  const withoutChats={...s,cueDirectChats:[]};
  const stored=p.operationStatus(withoutChats,next);
  assert.equal(stored.people.length,2);
  assert.equal(stored.advisorWarning,undefined);
  assert.equal(p.businessCoverage(s,next).missing,9);
  assert.equal(p.readLedger(s).revision,0);
  const days=p.advisorHistory(stored.people,next);
  assert.equal(days.flatMap(h=>h.entries).length,63);
  assert.deepEqual(days.slice(0,2).map(h=>[h.day,h.complete,h.partial,h.missing]),[["2025-01-01",0,1,8],["2024-12-31",1,0,8]]);
  const orig=Date.now;
  try{
    Date.now=()=>next;
    const html=p.renderBusiness(withoutChats,"overview");
    for(const label of ["本机已留存 2 条","曝光人数 100","曝光人数 200","完整 1 / 63 渠道日","缺新增收藏"])assert.ok(html.includes(label));
  }finally{Date.now=orig;}
});
test("更正只采纳较新分钟，旧值不回退，同次冲突拒绝整批",()=>{
  const {s,room,add}=fixture();
  add(receipt(row));
  p.syncOperations(s,now);
  room.messages=[];
  const updated=row.replace("09:30","09:40").replace("100","120");
  const a=add(receipt(updated));
  const second=p.syncOperations(s,now);
  assert.equal(second.savedPeople,1);
  assert.equal(second.people[0].source,"02 旁聊 "+a.id.slice(0,8));
  room.messages=[];
  add(receipt(row));
  add(receipt(updated.replace("120","999"),updated.replace("苏杭汇","海屿季")));
  const third=p.syncOperations(s,now);
  assert.equal(third.advisorRejected,1);
  assert.equal(third.people.length,1);
  assert.equal(third.people[0].people,120);
  assert.equal(writes,2);
});
test("专用话题隔离其他协议、财务列、团队模式和不同账号",()=>{
  const {s,add,room}=fixture();
  add(receipt(row));
  add(receipt(row+",营业额"));
  add(p.opsReply+"\n苏杭汇,美团经营宝,2024-12-31,2025-01-01T09:45:00+08:00,门店,,1,0,1");
  const run=p.syncOperations(s,now);
  assert.equal(run.rejected,2);
  assert.equal(run.people.length,1);
  assert.equal(p.readLedger(s).revision,0);
  assert.doesNotMatch([...memory.values()].join(""),/营业额/);
  assert.equal(p.operationStatus({...s,accounts:[{...s.accounts[0],uuid:crypto.randomUUID()}]},now).people,undefined);
  assert.equal(p.operationStatus({...s,localDeviceId:"other",cueDirectChats:[]},now).people,undefined);
  s.settings.teamModeEnabled=true;s.teamSession={username:"管理员",role:"admin"};
  assert.equal(p.operationStatus(s,now).people,undefined);
  assert.doesNotMatch(p.renderBusiness(s,"overview"),/曝光人数 100/);
  s.settings.teamModeEnabled=false;
  room.messages=[];
  const m=add(receipt(row));
  m.status="sending";
  assert.equal(p.syncOperations(s,now).advisorPending,1);
  assert.equal(writes,1);
});
test("环境绑定清单先审持久标识，重复环境不能显示已核",()=>{
  const base={persistentId:"same-cloud",verifiedAt:now-60_000,platformStates:{"抖音来客":"authenticated"},accountAlias:"acc-redacted"};
  const rows=p.advisorCloudRouteRows([
    {...base,alias:"env-suhang",brand:"苏杭汇",currentMerchant:"苏杭汇"},
    {...base,alias:"env-haiyu",brand:"海屿季",currentMerchant:"海屿季"},
  ]);
  assert.equal(rows.find(r=>r.store==="苏杭汇"&&r.platform==="抖音来客").label,"重复环境");
  assert.equal(rows.find(r=>r.store==="海屿季"&&r.platform==="抖音来客").label,"重复环境");
  const independent=p.advisorCloudRouteRows([{...base,alias:"env-suhang",brand:"苏杭汇",currentMerchant:"苏杭汇",persistentId:"only-cloud"}]);
  assert.equal(independent.find(r=>r.store==="苏杭汇"&&r.platform==="抖音来客").label,"身份已核");
});

test("江南身份冲突只冻结本店两路，其他店人数继续入账且不写冻结行",()=>{
  const {s,add}=fixture();
  const jiangnan=row.replace("苏杭汇","江南公社").replace("美团经营宝","抖音来客");
  add(receipt(row,jiangnan));
  const run=p.syncOperations(s,now);
  assert.equal(run.people.some(r=>r.store==="苏杭汇"),true);
  assert.equal(run.people.some(r=>r.store==="江南公社"),false);
  assert.equal(run.advisorFrozenRows,1);
  assert.match(run.advisorFrozen,/江南公社/);
  assert.doesNotMatch([...memory.values()].join(""),/江南公社/);
  add(receipt(jiangnan.replace("100,0,1",",,")),now+60_000);
  const blank=p.syncOperations(s,now+60_000);
  const frozen=blank.people.find(r=>r.store==="江南公社");
  assert.equal(frozen.people,null);
  assert.equal(frozen.newSaves,null);
  assert.equal(frozen.newReviews,null);
  const html=p.renderBusiness(s,"overview");
  assert.match(html,/江南公社历史错店待核/);
  assert.match(html,/02 云电脑环境绑定/);
  assert.match(html,/苏杭汇 · 抖音来客 · 未登记/);
  assert.match(html,/江南公社 · 美团经营宝 · 历史错店待核/);
});

test("缺项与全空回执不算成功，异常存储不覆盖",()=>{
  const {s,add}=fixture();
  add(receipt("缺项说明：不能编数"));
  assert.match(p.syncOperations(s,now).advisorEmpty,/未提供数值/);
  assert.equal(writes,0);
  add(receipt(row.replace("100,0,1",",,"),row.replace("苏杭汇","海屿季").replace("09:30","09:31")));
  const result=p.syncOperations(s,now);
  const day=p.advisorHistory(result.people,now)[0];
  assert.deepEqual([day.complete,day.partial,day.missing],[1,0,8]);
  const key=[...memory.keys()][0];
  memory.set(key,"corrupt");
  assert.match(p.syncOperations(s,now).advisorWarning,/读取异常/);
  assert.equal(memory.get(key),"corrupt");
  assert.equal(writes,1);
});
test("专用日报覆盖五个来客和四个美团，同店同日分钟分平台，原四店来源仍可回看",()=>{
  const {s,room,add}=fixture();
  const mt=frozenRows(p.stores.slice(0,4).map(store=>row.replace("苏杭汇",store)));
  const dy=frozenRows(p.stores.map(store=>row.replace("苏杭汇",store).replace("美团经营宝","抖音来客").replace("100,0,1","222,0,0")));
  const source=add(receipt(...mt),now,p.advisorRequest);
  p.syncOperations(s,now);
  room.archivedTopics=[{id:"topic-old",messages:room.messages}];
  room.messages=[];
  add(receipt(...mt,...dy,"缺项说明：忽略未授权的内容"));
  const result=p.syncOperations(s,now);
  assert.equal(result.savedPeople,5);
  assert.equal(result.people.length,9);
  assert.equal(p.advisorHistory(result.people,now)[0].complete,7);
  assert.equal(result.people.filter(r=>r.platform==="美团经营宝"&&r.source.endsWith(source.id.slice(0,8))).length,4);
  assert.equal(result.people.filter(r=>r.store==="PARTYKING"&&r.people===222).length,1);
  assert.equal(p.businessCoverage(s,now).missing,9);
  room.archivedTopics=[];room.messages=[];
  add(receipt(mt[0].replace("09:30","09:50").replace("100,0,1",",,")));
  const corrected=p.syncOperations(s,now);
  assert.equal(corrected.priorPeople[0].people,100);
  assert.equal(corrected.people.length,9);
  assert.equal(p.advisorHistory(corrected.people,now)[0].missing,3);
  room.messages=[];
  assert.equal(p.operationStatus(s,now).priorPeople[0].source,corrected.priorPeople[0].source);
  assert.equal(p.readLedger(s).revision,0);
  assert.doesNotMatch([...memory.values()].join(""),/忽略未授权/);
});
test("参谋专用话题返回九渠道，空项与零分开，固定五店之外拒绝，旧话题不扩大",()=>{
  const {s,room,add}=fixture();
  const dy=row.replace("美团经营宝","抖音来客");
  add(receipt(dy),now,p.advisorRequest);
  assert.equal(p.syncOperations(s,now).rejected,1);
  room.messages=[];
  add(receipt(dy.replace("苏杭汇","其他商家")));
  assert.equal(p.syncOperations(s,now).rejected,1);
  room.messages=[];
  add(receipt("缺项说明：无数据"));
  add(receipt(dy,row.replace("100,0,1","0,,0")),now+1);
  const result=p.syncOperations(s,now+1);
  assert.equal(result.advisorEmpty,undefined);
  const day=p.advisorHistory(result.people,now)[0];
  assert.deepEqual([day.complete,day.partial,day.missing],[1,1,7]);
  assert.equal(day.entries.find(e=>e.status==="部分").row.people,0);
});
test("人数存储失败只显示回传，不把收件当成保存成功，后续重读可恢复",()=>{
  const {s,add}=fixture();
  add(receipt(row));
  const set=localStorage.setItem;
  try{
    localStorage.setItem=()=>{throw Error("存储空间不足");};
    const run=p.syncOperations(s,now);
    assert.match(run.advisorWarning,/保存或回读失败/);
    assert.equal(run.savedPeople,undefined);
    assert.equal(run.people.length,1);
    assert.equal(writes,0);
  }finally{localStorage.setItem=set;}
  assert.equal(p.syncOperations(s,now).savedPeople,1);
  assert.equal(p.syncOperations(s,now).savedPeople,undefined);
  assert.equal(writes,1);
});

test("分店回执替换同日合计展示，旧口径留档，跨日不混用，禁止经营宝分店串入",()=>{
  const {s,room,add}=fixture();
  const dy=row.replace("美团经营宝","抖音来客");
  const branch=name=>dy.replace("苏杭汇",name);
  add(receipt(branch("PARTYKING")));
  p.syncOperations(s,now);
  room.messages=[];
  add(receipt(branch("PARTYKING星悦里"),branch("PARTYKING钜潮荟").replace("100,0,1",",,")));
  const ret=p.syncOperations(s,now);
  assert.deepEqual(ret.people.map(r=>r.store).sort(),p.partyBranches.slice().sort());
  assert.deepEqual(ret.priorPeople.map(r=>r.store),["PARTYKING"]);
  room.messages=[];
  const days=p.advisorHistory(p.operationStatus(s,now).people,now);
  assert.deepEqual([days[0].total,days[0].complete,days[0].missing,days[1].total],[10,1,9,9]);
  assert.throws(()=>p.parseAdvisor(receipt(row.replace("苏杭汇","PARTYKING钜潮荟")),"",now));
  assert.throws(()=>p.parseAdvisor(receipt(branch("PARTYKING星悦里")),"",now,false));
});

function supplementFixture(){
  const {s,room,add}=fixture();
  function submit(value,when=now){
    const mt=frozenRows(p.stores.slice(0,4).map((store,i)=>i===0?value:row.replace("苏杭汇",store)));
    const dy=frozenRows([...p.stores.slice(0,4),...p.partyBranches].map(store=>row.replace("苏杭汇",store).replace("美团经营宝","抖音来客")));
    const a=add(receipt(...mt,...dy),when);
    room.messages.at(-2).content=p.advisorDailyRequest+"\n只读核对五品牌六家实体门店，核验\n指定业务日 2024-12-31\n主理人手动补采。先补查昨日缺项，完整返回十行。两家 PARTYKING 必须分别核查。";
    return a;
  }
  const first=r=>r.people.find(x=>x.store==="苏杭汇"&&x.platform==="美团经营宝");
  return {s,room,add,submit,first};
}
test("补采缺项保留前次整行和核对时间，主动清空仍生效，重读不记为本次成功",()=>{
  const {s,room,add,submit,first}=supplementFixture();
  const origin=add(receipt(row),now-30_000);
  p.syncOperations(s,now);
  submit(row.replace("09:30","09:51").replace("100,0,1",",,"));
  const ret=p.syncOperations(s,now);
  assert.equal(ret.advisorRejected,undefined);
  assert.equal(ret.priorPeople.some(r=>r.people===null&&r.captured.includes("09:51")),true);
  const old=first(ret);
  assert.equal(old.people,100);
  assert.equal(old.newSaves,0);
  assert.equal(old.source,"02 旁聊 "+origin.id.slice(0,8));
  assert.match(old.captured,/09:30/);
  assert.equal(p.syncOperations(s,now).savedPeople,undefined);
  room.messages=[];
  const day=p.advisorHistory(p.operationStatus(s,now).people,now)[0];
  assert.deepEqual([day.complete,day.partial,day.missing],[7,1,2]);
  assert.match(day.entries.find(e=>e.row?.source===old.source).reason,/09:51 补采缺项/);
  add(receipt(row.replace("09:30","09:52").replace("100,0,1",",,")));
  assert.equal(first(p.syncOperations(s,now)).people,null);
  submit(row.replace("09:30","09:55").replace("100,0,1",",,"));
  assert.equal(first(p.syncOperations(s,now)).people,null);
});
test("同分钟补采只接受严格补全，不跨版本拼接，不覆盖真零或同来源冲突",()=>{
  const {s,add,submit,first}=supplementFixture();
  add(receipt(row.replace("100,0,1","100,0,")),now-2000);
  p.syncOperations(s,now);
  submit(row.replace("100,0,1","100,1,1"),now-1500);
  submit(row.replace("100,0,1",",0,1"),now-1000);
  assert.equal(p.syncOperations(s,now).advisorRejected,2);
  assert.equal(first(p.operationStatus(s,now)).newReviews,null);
  submit(row);
  const ret=p.syncOperations(s,now);
  assert.equal(ret.people.length,10);
  assert.equal(first(ret).newReviews,1);
  assert.equal(first(ret).newSaves,0);
  assert.equal(ret.priorPeople.some(r=>r.newReviews===null),true);
  assert.equal(p.syncOperations(s,now).savedPeople,undefined);
  assert.equal(p.syncOperations(s,now).advisorRejected,2);
});

test("跨午夜迟到最终十行写回原气泡后只入账一次，仍拒绝未来与派发前核对时间",()=>{
  const {s,room,add}=fixture();
  const base=frozenRows([...p.stores.slice(0,4).map(store=>row.replace("苏杭汇",store)),
    ...[...p.stores.slice(0,4),...p.partyBranches].map(store=>row.replace("苏杭汇",store).replace("美团经营宝","抖音来客"))]);
  const lateRows=base.map(line=>line.replace("2025-01-01T09:30","2025-01-02T00:20"));
  const a=add(receipt(...lateRows),now,p.advisorDailyRequest);
  const lateNow=Date.parse("2025-01-02T00:30:00+08:00");
  const run=p.syncOperations(s,lateNow);
  assert.equal(run.savedPeople,10);
  assert.equal(run.people.length,10);
  assert.equal(p.syncOperations(s,lateNow).savedPeople,undefined);
  assert.equal(p.operationStatus(s,lateNow).people.length,10);
  assert.equal(p.readLedger(s).revision,0);
  assert.ok(run.people.every(r=>r.source==="02 旁聊 "+a.id.slice(0,8)&&r.day==="2024-12-31"));
  room.messages=[];
  const early=base.map(line=>line.replace("2025-01-01T09:30","2024-12-31T23:59"));
  add(receipt(...early),now,p.advisorDailyRequest);
  assert.ok((p.syncOperations(s,lateNow).advisorRejected??0)>=1);
  room.messages=[];
  const future=base.map(line=>line.replace("2025-01-01T09:30","2025-01-02T01:00"));
  add(receipt(...future),now,p.advisorDailyRequest);
  assert.ok((p.syncOperations(s,lateNow).advisorRejected??0)>=1);
});

test("动态环境核验：旧冲突冻结、重新核实解除、他店新冲突与单平台异常分区入账",()=>{
  const env=(store,extra={})=>({alias:"env-"+store,persistentId:"persist-"+store,brand:store,currentMerchant:store,
    verifiedAt:now-60_000,platformStates:{"抖音来客":"authenticated","美团经营宝":"authenticated"},...extra});
  const rowFor=(store,platform)=>({store,platform,people:100,newSaves:1,newReviews:0});
  const old=p.partitionFrozenAdvisorRows([rowFor("江南公社","抖音来客")],[] ,now);
  assert.equal(old.frozen.length,1);

  const released=p.partitionFrozenAdvisorRows([rowFor("江南公社","抖音来客")],[env("江南公社")],now);
  assert.equal(released.frozen.length,0);
  assert.equal(released.accepted.length,1);
  assert.equal(p.advisorCloudRouteRows([env("江南公社")],now).find(r=>r.store==="江南公社"&&r.platform==="抖音来客").label,"身份已核");

  const conflicted=p.partitionFrozenAdvisorRows([
    rowFor("江南公社","美团经营宝"),rowFor("海屿季","美团经营宝"),
  ],[env("江南公社"),env("海屿季",{currentMerchant:"苏杭汇(昆山首创奥特莱斯店)"})],now);
  assert.deepEqual(conflicted.accepted.map(r=>r.store),["江南公社"]);
  assert.deepEqual(conflicted.frozen.map(r=>r.store),["海屿季"]);

  const partial=p.partitionFrozenAdvisorRows([
    rowFor("江南公社","抖音来客"),rowFor("江南公社","美团经营宝"),
  ],[env("江南公社",{platformStates:{"抖音来客":"logged_out","美团经营宝":"authenticated"}})],now);
  assert.deepEqual(partial.frozen.map(r=>r.platform),["抖音来客"]);
  assert.deepEqual(partial.accepted.map(r=>r.platform),["美团经营宝"]);
  assert.match(p.advisorFrozenNotice([env("海屿季",{currentMerchant:"苏杭汇"})],now),/海屿季·抖音来客、海屿季·美团经营宝/);
  assert.equal(p.advisorFrozenNotice([env("江南公社")],now),"");
});

test("动态环境清单来自本机经营记录并实际影响人数入账",()=>{
  const {s,add}=fixture();
  const env={alias:"env-jiangnan-verified",persistentId:"persist-jiangnan-verified",brand:"江南公社",currentMerchant:"江南公社",
    verifiedAt:now-60_000,platformStates:{"抖音来客":"authenticated","美团经营宝":"authenticated"}};
  const data=p.readLedger(s);
  data.cloudEnvironments=[env];
  p.saveLedger(s,p.ledgerKey(s),data);
  writes=0;
  const jiangnan=row.replace("苏杭汇","江南公社");
  add(receipt(jiangnan));
  const run=p.syncOperations(s,now);
  assert.equal(run.advisorFrozenRows??0,0);
  assert.equal(run.advisorFrozen,undefined);
  assert.equal(run.people.some(r=>r.store==="江南公社"&&r.people===100),true);
  memory.clear();writes=0;
  assert.throws(()=>p.parseCloudEnvironments(JSON.stringify([{...env,accountAlias:"token=secret"}]),now),/敏感|凭据|格式/);
});


test("云电脑环境简单表单生成脱敏环境清单并标出已核、未登记、待更新",()=>{
  const values=new Map();
  const index=p.advisorCloudBrands.indexOf("江南公社");
  values.set("brand"+index,"江南公社");
  values.set("alias"+index,"env-jiangnan-form");
  values.set("persistent"+index,"persist-jiangnan-form");
  values.set("merchant"+index,"江南公社");
  values.set("account"+index,"acc-redacted-jiangnan");
  values.set("verified"+index,p.cloudDatetimeLocal(now-60_000));
  values.set("douyin"+index,"authenticated");
  values.set("meituan"+index,"logged_out");
  const environments=p.cloudEnvironmentsFromForm(values,now);
  assert.equal(environments.length,1);
  assert.equal(environments[0].brand,"江南公社");
  assert.equal(environments[0].platformStates["抖音来客"],"authenticated");
  assert.equal(environments[0].platformStates["美团经营宝"],"logged_out");
  assert.equal(environments[0].accountAlias,"acc-redacted-jiangnan");
  const rows=p.advisorCloudRouteRows(environments,now);
  assert.equal(rows.find(r=>r.store==="江南公社"&&r.platform==="抖音来客").label,"身份已核");
  assert.equal(rows.find(r=>r.store==="江南公社"&&r.platform==="美团经营宝").label,"未登录");
  assert.equal(rows.find(r=>r.store==="苏杭汇"&&r.platform==="抖音来客").label,"未登记");
  const counts=p.advisorCloudStateCounts(rows);
  assert.equal(counts.ready,1);
  assert.equal(counts.pending,1);
  assert.equal(counts.unregistered,8);
});


test("同店多个环境绑定显示环境冲突而不是未登记",()=>{
  const base={alias:"env-jiangnan-a",persistentId:"persist-jiangnan-a",brand:"江南公社",currentMerchant:"江南公社",verifiedAt:now-60_000,platformStates:{"抖音来客":"authenticated","美团经营宝":"authenticated"}};
  const rows=p.advisorCloudRouteRows([base,{...base,alias:"env-jiangnan-b",persistentId:"persist-jiangnan-b"}],now);
  const row=rows.find(r=>r.store==="江南公社"&&r.platform==="抖音来客");
  assert.equal(row.decision.status,"environment_unverified");
  assert.equal(row.decision.reason,"同店绑定的云电脑环境不唯一");
  assert.equal(row.label,"重复环境");
});

test("云电脑表单允许暂未回读当前商户并标为待更新",()=>{
  const index=p.advisorCloudBrands.indexOf("江南公社");
  const values=new Map([
    ["alias"+index,"env-jiangnan-unread"],["persistent"+index,"persist-jiangnan-unread"],
    ["verified"+index,"2025-01-01T09:30"],["douyin"+index,"authenticated"],["meituan"+index,"authenticated"],
  ]);
  const environments=p.cloudEnvironmentsFromForm(values,now);
  assert.equal(environments.length,1);
  assert.equal(environments[0].currentMerchant,undefined);
  const row=p.advisorCloudRouteRows(environments,now).find(r=>r.store==="江南公社"&&r.platform==="抖音来客");
  assert.equal(row.decision.status,"merchant_unverified");
  assert.equal(row.label,"商户未核");
});

test("云电脑核验时间固定按北京时间解析和回填，不受本机时区影响",()=>{
  const ms=Date.parse("2025-01-01T09:30:00+08:00");
  assert.equal(p.cloudDatetimeLocal(ms),"2025-01-01T09:30");
  const index=p.advisorCloudBrands.indexOf("江南公社");
  const values=new Map([
    ["alias"+index,"env-jiangnan-time"],["persistent"+index,"persist-jiangnan-time"],
    ["merchant"+index,"江南公社"],["verified"+index,"2025-01-01T09:30"],
    ["douyin"+index,"authenticated"],["meituan"+index,"authenticated"],
  ]);
  assert.equal(p.cloudEnvironmentsFromForm(values,ms+1000)[0].verifiedAt,ms);
});

test("云电脑核验时间保留秒级旧记录并原样回填",()=>{
  const ms=Date.parse("2025-01-01T09:30:45+08:00");
  assert.equal(p.cloudDatetimeLocal(ms),"2025-01-01T09:30:45");
  const index=p.advisorCloudBrands.indexOf("江南公社");
  const values=new Map([
    ["alias"+index,"env-jiangnan-seconds"],["persistent"+index,"persist-jiangnan-seconds"],
    ["verified"+index,"2025-01-01T09:30:45"],["douyin"+index,"authenticated"],["meituan"+index,"authenticated"],
  ]);
  assert.equal(p.cloudEnvironmentsFromForm(values,ms+1000)[0].verifiedAt,ms);
});

test("云电脑环境镜像一致性区分后端已受理、本机旧记录和分店重绑定",()=>{
  const oldJiangnan={alias:"env-old",persistentId:"persist-old-jiangnan",brand:"江南公社",currentMerchant:"江南公社",verifiedAt:now-120000,platformStates:{"抖音来客":"authenticated","美团经营宝":"authenticated"}};
  const rebound={...oldJiangnan,alias:"env-rebound",brand:"海屿季",currentMerchant:"海屿季",verifiedAt:now-60000};
  const backend={status:"ready",updatedAt:now-30000,environments:[rebound],frozenRoutes:["江南公社/抖音来客","江南公社/美团经营宝"]};
  const diff=p.compareCloudPolicyMirror([oldJiangnan],backend,now);
  assert.equal(diff.status,"different");
  assert.match(diff.message,/后端已受理|本机镜像|重新同步/);
  assert.deepEqual(diff.changedBrands,["海屿季","江南公社"].sort());
  const same=p.compareCloudPolicyMirror([rebound],backend,now);
  assert.equal(same.status,"in_sync");
  const localOnly=p.compareCloudPolicyMirror([oldJiangnan],{status:"missing",updatedAt:0,environments:[],frozenRoutes:[]},now);
  assert.equal(localOnly.status,"local_only");
  const invalid=p.compareCloudPolicyMirror([oldJiangnan],{status:"invalid",updatedAt:0,environments:[],frozenRoutes:["江南公社/抖音来客"]},now);
  assert.equal(invalid.status,"backend_invalid");
});
