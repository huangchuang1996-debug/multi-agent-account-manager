import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// F01 虚构样例：九席成员关系、36 对双向消息/工单核销、01 主路由。
// 全部本地虚构账号与消息，无外发、无实机、无邀请链接。
const bundle=await build({stdin:{contents:'export * from "./src/prism-muse-interconnect";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const SEAT_ALIASES={
  "01":"01 · 视频剪辑","02":"02 · 商家经营","03":"03 · 独立主审","04":"04 · 图文封面","05":"05 · 竞品选题",
  "06":"06 · 统筹","07":"07 · 江南公社","08":"08 · 海屿季","09":"09 · 芝小官",
};
const acc=(uuid,alias,extra={})=>({providerId:"muse",uuid,alias,createdAtMs:0,autoAlias:false,proxyUrl:null,timezone:null,avatarUrl:null,quotaText:null,quotaPercent:null,quotaDetail:null,authState:"authenticated",cookieExpiresAtMs:null,cookieSessionOnly:false,...extra});
const seatAccounts=(overrides={})=>Object.entries(SEAT_ALIASES).map(([seat,alias])=>acc("u"+seat,overrides[seat]?.alias??alias,overrides[seat]?.extra??{}));
const baseState=(over={})=>({
  platform:"macos",settings:{teamModeEnabled:true},
  localDeviceId:"mac-1",localDeviceName:"本机Mac",
  accounts:[],groupChats:[],workOrders:[],cueDirectChats:[],teamSeatDirectory:[],
  ...over,
});
const nineSeatState=(over={})=>baseState({accounts:seatAccounts(),...over});
const msg=(id,senderUuid,content,over={})=>({id,role:"assistant",sender:senderUuid?{providerId:"muse",uuid:senderUuid}:null,senderName:"x",content,createdAtMs:Number(id.replace(/\D/g,""))||0,status:"done",targets:[],error:null,...over});
const group=(id,members,messages=[])=>({id,name:"群"+id,members:members.map(uuid=>({providerId:"muse",uuid})),createdAtMs:0,messages,sharedContext:"",sharedSkills:[],memberRoles:[]});
const order=(id,content,toUuid,status,over={})=>({id,dedupeKey:id,title:"t"+id,content,sourceKind:"direct",groupId:null,account:toUuid?{providerId:"muse",uuid:toUuid}:null,status,workflowMode:"muse-f01-verify",rootMsgId:null,lastError:null,createdAtMs:0,updatedAtMs:Number(id.replace(/\D/g,""))||0,...over});
const probe=(token,from,to,kind)=>`PRISM-F01 probe=${token} lane=message from=${from} to=${to} kind=${kind}`;
const woProbe=(token,from,to)=>`核销单\nPRISM-F01 probe=${token} lane=work-order from=${from} to=${to} kind=request`;
const pairOf=(model,a,b)=>model.pairs.find(x=>x.key===p.musePairKey(a,b));

test("F01 正：九席唯一在线时36对全连接，无证据即「已连但无消息」，匿名同名不误认",()=>{
  const model=p.buildMuseInterconnectModel(nineSeatState());
  assert.equal(model.pairs.length,36,"九席两两组合必须恰好36对");
  assert.equal(model.summary.seatsReady,9);
  assert.equal(model.summary.pairsConnected,36);
  assert.equal(model.summary.pairsConnectedNoMessage,36,"已连但无消息必须如实呈现");
  assert.equal(pairOf(model,"01","02").overall,"connected-no-message");
  // 匿名同名账号无编号前缀，不得被认成任何席位
  const anon=baseState({accounts:[acc("x1","图文封面"),acc("x2","图文封面")]});
  const m2=p.buildMuseInterconnectModel(anon);
  assert.equal(m2.seats["04"].status,"missing","匿名同名不得错认为04席");
});

test("F01 正：消息双向核销，请求/回执按方向分列一一对应",()=>{
  const messages=[
    msg("m100","u01",probe("T1","01","02","request")),
    msg("m101","u02",probe("T1","01","02","ack")),
    msg("m102","u02",probe("T2","02","01","request")),
    msg("m103","u01",probe("T2","02","01","ack")),
  ];
  const s=nineSeatState({groupChats:[group("g1",["u01","u02"],messages)]});
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.msgForward.state,"verified");
  assert.equal(pair.msgBackward.state,"verified");
  assert.equal(pair.msgForward.token,"T1");
  assert.equal(pair.msgBackward.token,"T2");
});

test("F01 正：工单往返分列，前向审结/反向在途互不混淆",()=>{
  const s=nineSeatState({workOrders:[
    order("o200",woProbe("W1","01","02"),"u02","done"),
    order("o201",woProbe("W2","02","01"),"u01","in_progress"),
  ]});
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.woForward.state,"verified","前向已审结");
  assert.equal(pair.woBackward.state,"pending","反向在途不得记为已核销");
  assert.equal(pair.msgForward.state,"none","工单证据不得串入消息列");
});

test("F01 正：01主路由分岗——按店/独审/图文/竞品/06旁聊，入口恒为01",()=>{
  for(const [store,seat] of [["苏杭汇","02"],["PARTYKING星悦里","02"],["PARTYKING钜潮荟","02"],["江南公社","07"],["海屿季","08"],["芝小官","09"]]){
    const d=p.planMuseRoute({kind:"store-operations",store});
    assert.equal(d.status,"routed",store);
    assert.equal(d.executorSeat,seat,store);
    assert.equal(d.entrySeat,"01");
  }
  for(const [kind,seat] of [["independent-review","03"],["visual-copy","04"],["competitor-research","05"],["main-entry","01"]]){
    assert.equal(p.planMuseRoute({kind}).executorSeat,seat,kind);
  }
  assert.equal(p.planMuseRoute({kind:"coordination",channel:"06-independent-sidechat"}).executorSeat,"06");
  assert.equal(p.planMuseRoute({kind:"store-operations",store:"苏杭汇"}).requiresStoreReverification,true,"02共享登录须下单前复核门店");
  assert.equal(p.planMuseRoute({kind:"store-operations",store:"江南公社"}).requiresStoreReverification,false);
});

test("F01 反：路由拒绝——PARTYKING歧义/未知店/06主聊/自审/错席指定，绝不猜测",()=>{
  const amb=p.planMuseRoute({kind:"store-operations",store:"PARTYKING"});
  assert.equal(amb.status,"manual-required");
  assert.match(amb.reason,/星悦里.*钜潮荟|钜潮荟.*星悦里/);
  assert.equal(p.planMuseRoute({kind:"store-operations",store:"不存在的店"}).status,"manual-required");
  assert.equal(p.planMuseRoute({kind:"store-operations"}).status,"manual-required","缺门店不得派");
  assert.equal(p.planMuseRoute({kind:"coordination",channel:"main-chat"}).status,"rejected","06主对话拒绝");
  assert.equal(p.planMuseRoute({kind:"coordination"}).status,"rejected","06缺旁聊通道拒绝");
  assert.equal(p.planMuseRoute({kind:"independent-review",reviewedSeat:"03"}).status,"rejected","03不审自己");
  const clash=p.planMuseRoute({kind:"visual-copy",targetSeat:"05"});
  assert.equal(clash.status,"rejected","指定目标与规则冲突即拒绝");
  assert.equal(clash.executorSeat,null);
});

test("F01 反：离线席位——连接降级、派单待人工，不另择席位",()=>{
  const s=nineSeatState();
  s.accounts=s.accounts.map(a=>a.uuid==="u02"?{...a,authState:"logged_out"}:a);
  const model=p.buildMuseInterconnectModel(s);
  assert.equal(model.seats["02"].status,"offline");
  assert.equal(pairOf(model,"01","02").connection,"offline");
  assert.equal(pairOf(model,"01","02").overall,"offline");
  assert.equal(pairOf(model,"03","04").connection,"connected","无关对不受影响");
  const v=p.validateMuseRoute(s,{kind:"store-operations",store:"苏杭汇"});
  assert.equal(v.status,"manual-required");
  assert.match(v.reason,/不另择席位/);
  const draft=p.buildMuseVerificationWorkOrderDraft(s,{from:"01",to:"02"});
  assert.equal(draft.ok,false);
});

test("F01 反：重复端点——同席多账号计重复，绝不自动挑选",()=>{
  const s=nineSeatState();
  s.accounts.push(acc("u02b","02 · 商家经营"));
  const model=p.buildMuseInterconnectModel(s);
  assert.equal(model.seats["02"].status,"duplicate");
  assert.equal(pairOf(model,"01","02").connection,"duplicate");
  const draft=p.buildMuseVerificationWorkOrderDraft(s,{from:"01",to:"02"});
  assert.equal(draft.ok,false);
  assert.match(draft.error,/重复/);
});

test("F01 反：错席证据——消息发送席与标记不符、工单目标错派，如实入表",()=>{
  const messages=[msg("m300","u03",probe("T9","01","02","ack"))];
  const s=nineSeatState({groupChats:[group("g1",["u01","u02","u03"],messages)]});
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.msgForward.state,"wrong-seat","03冒发的ack必须计错席");
  const events=p.scanMuseMessageEvidence(s);
  assert.equal(events[0].wrongSeat,true,"03发送的ack必须标错席");
  const s2=nineSeatState({workOrders:[order("o300",woProbe("W9","01","02"),"u03","done")]});
  const pair2=pairOf(p.buildMuseInterconnectModel(s2),"01","02");
  assert.equal(pair2.woForward.state,"wrong-seat","派给03的02核销单必须计错席，审结也不算数");
});

test("F01 反：重复证据——同轮重复请求/重复在途工单计重复",()=>{
  const messages=[
    msg("m400","u01",probe("TD","01","02","request")),
    msg("m401","u01",probe("TD","01","02","request")),
  ];
  const s=nineSeatState({groupChats:[group("g1",["u01","u02"],messages)]});
  assert.equal(pairOf(p.buildMuseInterconnectModel(s),"01","02").msgForward.state,"duplicate");
  const s2=nineSeatState({workOrders:[
    order("o400",woProbe("WD","01","02"),"u02","pending"),
    order("o401",woProbe("WD2","01","02"),"u02","in_progress"),
  ]});
  assert.equal(pairOf(p.buildMuseInterconnectModel(s2),"01","02").woForward.state,"duplicate","两张同方向在途单计重复");
});

test("F01 正：探针标记不含邀请链接，URL/invite永不成合法标记",()=>{
  const built=p.buildMuseMessageProbe({from:"01",to:"02",token:"F01MSG-0102-12345"});
  assert.doesNotMatch(built.request,/https?:\/\//);
  assert.doesNotMatch(built.request,/invite/i);
  const parsed=p.parseMuseProbeMarker(built.request);
  assert.equal(parsed.kind,"request","含ack指引的请求消息按首标记计request");
  assert.equal(p.parseMuseProbeMarker(built.ack).kind,"ack");
  assert.equal(p.parseMuseProbeMarker("PRISM-F01 probe=http-evil-com-x lane=message from=01 to=02 kind=request"),null,"http标记拒绝");
  assert.equal(p.parseMuseProbeMarker("PRISM-F01 probe=F01invite22 lane=message from=01 to=02 kind=request"),null,"invite标记拒绝");
  assert.equal(p.parseMuseProbeMarker("PRISM-F01 probe=SELF1 lane=message from=02 to=02 kind=request"),null,"自对自标记拒绝");
  assert.equal(p.MUSE_OFFICIAL_CAPABILITY.inviteLinksStored,false);
  assert.equal(p.MUSE_OFFICIAL_CAPABILITY.automatedPairing,false,"无官方配对API须如实声明");
  assert.equal(p.MUSE_OFFICIAL_CAPABILITY.pairingManualRequired,true);
});

test("F01 正：远端心跳席位计入，本机回显去重不双算，远端离线如实降级",()=>{
  const remote={account:{providerId:"muse",uuid:"ru07"},alias:"07 · 江南公社",available:true,positions:[],memberNames:[],hostDeviceId:"win-2",hostDeviceName:"五店机",updatedAtMs:1,hostOnline:true,lastSeenAgoMs:60000};
  const s=nineSeatState();
  s.accounts=s.accounts.filter(a=>a.uuid!=="u07");
  s.teamSeatDirectory=[remote];
  let model=p.buildMuseInterconnectModel(s);
  assert.equal(model.seats["07"].status,"ready","远端在线心跳计就绪");
  assert.equal(model.seats["07"].endpoint.source,"remote");
  // 本机回显（同 hostDeviceId）不重复计数
  const echo={...remote,account:{providerId:"muse",uuid:"u01"},alias:"01 · 视频剪辑",hostDeviceId:"mac-1"};
  const s2=nineSeatState({teamSeatDirectory:[echo]});
  model=p.buildMuseInterconnectModel(s2);
  assert.equal(model.seats["01"].endpoints.length,1,"本机回显不得双算");
  // 远端离线
  const s3=nineSeatState();
  s3.accounts=s3.accounts.filter(a=>a.uuid!=="u07");
  s3.teamSeatDirectory=[{...remote,hostOnline:false}];
  model=p.buildMuseInterconnectModel(s3);
  assert.equal(model.seats["07"].status,"offline","执行端离线如实降级");
});

test("F01 正：核销工单草案定向唯一端点；路由工单草案走01入口规则",()=>{
  const s=nineSeatState();
  const draft=p.buildMuseVerificationWorkOrderDraft(s,{from:"01",to:"02"});
  assert.equal(draft.ok,true);
  assert.equal(draft.args.account.uuid,"u02","工单必须定向02席账号");
  assert.equal(draft.args.position,"ops-executor");
  assert.match(draft.args.content,/lane=work-order from=01 to=02/);
  assert.doesNotMatch(draft.args.content,/https?:\/\//);
  const routed=p.buildMuseRoutedWorkOrderDraft(s,{kind:"visual-copy",title:"做封面"});
  assert.equal(routed.ok,true);
  assert.equal(routed.args.account.uuid,"u04");
  assert.equal(routed.args.position,"xhs");
  assert.match(routed.args.content,/PRISM-F01-ROUTE kind=visual-copy entry=01 executor=04/);
  const rejected=p.buildMuseRoutedWorkOrderDraft(s,{kind:"coordination",title:"统筹",channel:"main-chat"});
  assert.equal(rejected.ok,false,"06主聊拒绝出单");
  const noTitle=p.buildMuseRoutedWorkOrderDraft(s,{kind:"visual-copy",title:"  "});
  assert.equal(noTitle.ok,false);
});

test("F01 正：渲染面板含36对分列、官方边界与待人工说明；紧凑摘要入工单板",()=>{
  const html=p.renderMuseInterconnectPanel(nineSeatState());
  assert.equal((html.match(/data-f01-verify-wo=/g)||[]).length,72,"36对×双向工单按钮");
  assert.match(html,/官方能力边界/);
  assert.match(html,/待人工/);
  assert.match(html,/不生成、不保存邀请链接/);
  assert.match(html,/已连但无消息/);
  assert.match(html,/data-muse-side="u01"/,"本机就绪席位接既有独立旁聊入口");
  assert.match(html,/data-f01-official/,"官方入口按钮");
  assert.doesNotMatch(html,/https?:\/\/[^\s"<>]*invite/i);
  const compact=p.renderMuseInterconnectCompact(nineSeatState());
  assert.match(compact,/36 对/);
  assert.match(compact,/data-desktop-tab="prism-connect"/);
});

test("F01 正：同群查找恰好一个才可用，零/多不猜；断线重试取最新轮次",()=>{
  const s=nineSeatState({groupChats:[group("g1",["u01","u02"])]});
  assert.equal(p.findMusePairGroup(s,"01","02").group.id,"g1");
  const none=p.findMusePairGroup(nineSeatState(),"01","02");
  assert.equal(none.group,null);
  const multi=nineSeatState({groupChats:[group("g1",["u01","u02"]),group("g2",["u01","u02"])]});
  assert.equal(p.findMusePairGroup(multi,"01","02").ambiguous,true,"多群歧义不猜");
  // 重试：第一轮无回执，第二轮完整，取最新轮计已核销
  const retry=nineSeatState({groupChats:[group("g1",["u01","u02"],[
    msg("m500","u01",probe("TA","01","02","request")),
    msg("m510","u01",probe("TB","01","02","request")),
    msg("m511","u02",probe("TB","01","02","ack")),
  ])]});
  const pair=pairOf(p.buildMuseInterconnectModel(retry),"01","02");
  assert.equal(pair.msgForward.state,"verified");
  assert.equal(pair.msgForward.token,"TB","断线重试后按最新轮核销，不算重复");
});

test("F01 正：建单回读——新单计创建、同内容在途计去重、读不到即抛错不假装成功",async()=>{
  const s=nineSeatState();
  const draft=p.buildMuseVerificationWorkOrderDraft(s,{from:"01",to:"02"});
  assert.equal(draft.ok,true);
  // invoke 前的 before 与 invoke 返回的 after 分开模拟，贴近真实后端行为
  const mkCtx=(before,after)=>({
    state:{...s,settings:{},groupChats:[],workOrders:before},
    async invoke(){return {...s,settings:{},groupChats:[],workOrders:after};},
    getState(){return this.state;},
    setState(next){this.state=next;},
    notice(){},rerender(){},openGroup(){},
  });
  const newOrder=order("o900",draft.args.content,"u02","pending",{title:draft.args.title});
  // 首次创建：调用前无单，返回快照含新单 → created
  const ctx1=mkCtx([],[newOrder]);
  const r1=await p.createMuseF01WorkOrder(ctx1,draft);
  assert.equal(r1.created,true);
  assert.equal(r1.orderId,"o900");
  // 去重：调用前同内容在途单已存在，后端去重后仍是同一张 → 不得计为新创建
  const ctx2=mkCtx([newOrder],[newOrder]);
  const r2=await p.createMuseF01WorkOrder(ctx2,draft);
  assert.equal(r2.created,false,"同内容在途单不得重复计数");
  // 回读缺失：抛错
  const ctx3=mkCtx([],[]);
  await assert.rejects(()=>p.createMuseF01WorkOrder(ctx3,draft),/未读回/);
});

test("F01 正：接线出口齐备——面板渲染/紧凑摘要/事件绑定/官方能力声明均可解析",()=>{
  for(const name of ["renderMuseInterconnectPanel","renderMuseInterconnectCompact","bindMuseInterconnectEvents","createMuseF01WorkOrder","buildMuseVerificationWorkOrderDraft","buildMuseRoutedWorkOrderDraft","validateMuseRoute","planMuseRoute","buildMuseInterconnectModel","scanMuseMessageEvidence","scanMuseWorkOrderEvidence","findMusePairGroup","parseMuseProbeMarker","buildMuseMessageProbe","analyzeMuseSeats","collectMuseSeatEndpoints","listMusePairs","parseMuseSeatAlias"]){
    assert.equal(typeof p[name],"function",name+" 必须导出");
  }
  assert.equal(p.MUSE_SEATS.length,9);
  assert.equal(p.listMusePairs().length,36);
  assert.ok(Array.isArray(p.MUSE_OFFICIAL_CAPABILITY.unavailable));
});

test("F01 正：在途单优先于历史终态；请求在途计在途而非已发未回",()=>{
  // 旧轮已审结 + 新轮在途 → 方向计在途，不误报已核销
  const s=nineSeatState({workOrders:[
    order("o700",woProbe("W7a","01","02"),"u02","done",{updatedAtMs:700}),
    order("o701",woProbe("W7b","01","02"),"u02","pending",{updatedAtMs:600}),
  ]});
  assert.equal(pairOf(p.buildMuseInterconnectModel(s),"01","02").woForward.state,"pending");
  // 请求消息在途（sending）→ pending；送达无回执 → unacknowledged
  const inflight=nineSeatState({groupChats:[group("g1",["u01","u02"],[
    msg("m700","u01",probe("T7","01","02","request"),{status:"sending"}),
  ])]});
  assert.equal(pairOf(p.buildMuseInterconnectModel(inflight),"01","02").msgForward.state,"pending");
  const sent=nineSeatState({groupChats:[group("g1",["u01","u02"],[
    msg("m710","u01",probe("T8","01","02","request")),
  ])]});
  assert.equal(pairOf(p.buildMuseInterconnectModel(sent),"01","02").msgForward.state,"unacknowledged");
});
