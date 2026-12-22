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

test("F01 假阳性1：双端在线无证据不得标连接——默认unknown，匿名同名不误认",()=>{
  const model=p.buildMuseInterconnectModel(nineSeatState());
  assert.equal(model.pairs.length,36,"九席两两组合必须恰好36对");
  assert.equal(model.summary.seatsReady,9);
  assert.equal(model.summary.pairsNativeProven,0,"无证据时不得有任何原生实证");
  assert.equal(model.summary.pairsUnknown,36,"默认全部未知");
  const pair=pairOf(model,"01","02");
  assert.equal(pair.connection,"unknown","两个在线端点 alone 不得标 connected");
  assert.equal(pair.overall,"unknown","已连但无消息场景如实为未知，不冒充已连接");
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

test("F01 正：工单往返分列——审结+独立回执才核销，反向在途互不混淆",()=>{
  const s=nineSeatState({
    workOrders:[
      order("o200",woProbe("W1","01","02"),"u02","done",{createdAtMs:200,sourceKind:"group",groupId:"g1"}),
      order("o201",woProbe("W2","02","01"),"u01","in_progress",{createdAtMs:201,sourceKind:"group",groupId:"g1"}),
    ],
    groupChats:[group("g1",["u01","u02"],[
      msg("m210","u02",`PRISM-F01 probe=W1 lane=work-order from=01 to=02 kind=ack`,{createdAtMs:210}),
    ])],
  });
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.woForward.state,"verified","审结+目标席独立回执才核销");
  assert.equal(pair.woBackward.state,"pending","反向在途不得记为已核销");
  assert.equal(pair.msgForward.state,"none","work-order lane 证据不得串入消息列");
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
  assert.equal(pairOf(model,"03","04").connection,"unknown","无关对无证据同样默认未知");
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
  const s=nineSeatState({groupChats:[group("g1",["u01","u02"])]});
  const draft=p.buildMuseVerificationWorkOrderDraft(s,{from:"01",to:"02"});
  assert.equal(draft.ok,true);
  assert.equal(draft.args.account.uuid,"u02","工单必须定向02席账号");
  assert.equal(draft.args.position,"ops-executor");
  assert.match(draft.args.content,/lane=work-order from=01 to=02/);
  assert.equal(draft.args.sourceKind,"group","核销单必须绑定群线程");
  assert.equal(draft.args.groupId,"g1");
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
  assert.match(html,/未知·无证据/);
  assert.match(html,/连接默认未知/);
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
  const s=nineSeatState({groupChats:[group("g1",["u01","u02"])]});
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

// ---------- R76-1548 QA：假阳性逐项 + 完好往返 + 06 保护 ----------
const woAckLine=(token,from,to)=>`PRISM-F01 probe=${token} lane=work-order from=${from} to=${to} kind=ack`;

test("F01 假阳性2：在途请求+done回执不得核销",()=>{
  const s=nineSeatState({groupChats:[group("g1",["u01","u02"],[
    msg("m600","u01",probe("T60","01","02","request"),{status:"sending"}),
    msg("m601","u02",probe("T60","01","02","ack")),
  ])]});
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.msgForward.state,"pending","请求在途时回执再多也不得核销");
  assert.equal(pair.connection,"unknown");
});

test("F01 假阳性3：回执早于/同时于请求，时序不成立不得核销",()=>{
  const early=nineSeatState({groupChats:[group("g1",["u01","u02"],[
    msg("m620","u02",probe("T61","01","02","ack"),{createdAtMs:610}),
    msg("m621","u01",probe("T61","01","02","request"),{createdAtMs:620}),
  ])]});
  assert.equal(pairOf(p.buildMuseInterconnectModel(early),"01","02").msgForward.state,"unacknowledged","早于请求的ack不计");
  const sameTs=nineSeatState({groupChats:[group("g1",["u01","u02"],[
    msg("m630","u01",probe("T62","01","02","request"),{createdAtMs:630}),
    msg("m631","u02",probe("T62","01","02","ack"),{createdAtMs:630}),
  ])]});
  assert.equal(pairOf(p.buildMuseInterconnectModel(sameTs),"01","02").msgForward.state,"unacknowledged","同时刻时序无法证明，不计");
});

test("F01 假阳性4：跨线程回执不得核销",()=>{
  const s=nineSeatState({groupChats:[
    group("g1",["u01","u02"],[msg("m640","u01",probe("T63","01","02","request"),{createdAtMs:640})]),
    group("g2",["u01","u02"],[msg("m641","u02",probe("T63","01","02","ack"),{createdAtMs:641})]),
  ]});
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.msgForward.state,"unacknowledged","回执与请求不同线程不计核销");
  assert.match(pair.msgForward.detail,/同一线程/);
});

test("F01 假阳性5：审结单本身不算证据——无独立回执不得核销",()=>{
  const s=nineSeatState({workOrders:[order("o650",woProbe("W65","01","02"),"u02","done",{createdAtMs:650})]});
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.woForward.state,"unacknowledged","done order alone 不得核销");
  assert.match(pair.woForward.detail,/独立回执/);
});

test("F01 假阳性6：错 token / 时序不成立 / 在途回执均不得核销工单",()=>{
  const mk=(retMsg)=>nineSeatState({
    workOrders:[order("o660",woProbe("W66","01","02"),"u02","done",{createdAtMs:660,sourceKind:"group",groupId:"g1"})],
    groupChats:[group("g1",["u01","u02"],retMsg?[retMsg]:[])],
  });
  // 错 token：回执对应不上本单
  const wrongToken=mk(msg("m661","u02",woAckLine("WOTHER","01","02"),{createdAtMs:670}));
  assert.equal(pairOf(p.buildMuseInterconnectModel(wrongToken),"01","02").woForward.state,"unacknowledged");
  // 回执早于工单创建（上一轮遗留不顶用）
  const earlyRet=mk(msg("m655","u02",woAckLine("W66","01","02"),{createdAtMs:655}));
  const pairEarly=pairOf(p.buildMuseInterconnectModel(earlyRet),"01","02");
  assert.equal(pairEarly.woForward.state,"unacknowledged","回执早于工单创建不计");
  assert.match(pairEarly.woForward.detail,/时序/);
  // 回执在途
  const inflight=mk(msg("m671","u02",woAckLine("W66","01","02"),{createdAtMs:671,status:"streaming"}));
  assert.equal(pairOf(p.buildMuseInterconnectModel(inflight),"01","02").woForward.state,"pending");
});

test("F01 假阳性7：错席回执与重复回执如实入表",()=>{
  const mk=(retSender,extra=[])=>nineSeatState({
    workOrders:[order("o680",woProbe("W68","01","02"),"u02","done",{createdAtMs:680,sourceKind:"group",groupId:"g1"})],
    groupChats:[group("g1",["u01","u02","u03"],[
      msg("m681",retSender,woAckLine("W68","01","02"),{createdAtMs:681}),...extra])],
  });
  assert.equal(pairOf(p.buildMuseInterconnectModel(mk("u03")),"01","02").woForward.state,"wrong-seat","03冒发回执计错席");
  const dup=mk("u02",[msg("m682","u02",woAckLine("W68","01","02"),{createdAtMs:682})]);
  assert.equal(pairOf(p.buildMuseInterconnectModel(dup),"01","02").woForward.state,"duplicate","同token多条回执计重复");
});

test("F01 正：完好往返——同线程有序done消息对+独立回执工单，整体verified且连接native-proven",()=>{
  const s=nineSeatState({
    groupChats:[group("g1",["u01","u02"],[
      msg("m700","u01",probe("T70","01","02","request"),{createdAtMs:700}),
      msg("m701","u02",probe("T70","01","02","ack"),{createdAtMs:701}),
      msg("m702","u02",probe("T71","02","01","request"),{createdAtMs:702}),
      msg("m703","u01",probe("T71","02","01","ack"),{createdAtMs:703}),
      msg("m704","u02",woAckLine("W70","01","02"),{createdAtMs:704}),
      msg("m705","u01",woAckLine("W71","02","01"),{createdAtMs:705}),
    ])],
    workOrders:[
      order("o700",woProbe("W70","01","02"),"u02","done",{createdAtMs:690,sourceKind:"group",groupId:"g1"}),
      order("o701",woProbe("W71","02","01"),"u01","done",{createdAtMs:691,sourceKind:"group",groupId:"g1"}),
    ],
  });
  const model=p.buildMuseInterconnectModel(s);
  const pair=pairOf(model,"01","02");
  assert.equal(pair.msgForward.state,"verified");
  assert.equal(pair.msgBackward.state,"verified");
  assert.equal(pair.woForward.state,"verified");
  assert.equal(pair.woBackward.state,"verified");
  assert.equal(pair.connection,"native-proven","观测到有序双向消息后连接才可实证");
  assert.equal(pair.overall,"verified");
  assert.equal(model.summary.pairsNativeProven,1);
});

test("F01 06保护：涉06对子不提供群探针，违规证据照实扫描但系统不诱导",()=>{
  assert.equal(p.musePairGroupProbeAllowed("01","06"),false);
  assert.equal(p.musePairGroupProbeAllowed("06","02"),false);
  assert.equal(p.musePairGroupProbeAllowed("01","02"),true);
  const html=p.renderMuseInterconnectPanel(nineSeatState());
  // 06 相关 8 对（01-06…05-06,06-07…06-09）不得出现复制探针按钮
  const copyButtons=[...html.matchAll(/data-f01-copy-probe="(\d\d)\|(\d\d)"/g)].map(m=>[m[1],m[2]]);
  assert.equal(copyButtons.length,28,"36对减06涉8对=28个可复制探针对");
  assert.ok(copyButtons.every(([a,b])=>a!=="06"&&b!=="06"),"06对子一律不给复制探针");
  assert.match(html,/06 仅专用旁聊/);
  // 协调类路由仍仅限专用旁聊
  assert.equal(p.planMuseRoute({kind:"coordination",channel:"06-independent-sidechat"}).executorSeat,"06");
  assert.equal(p.planMuseRoute({kind:"coordination",channel:"group"}).status,"rejected");
  // 涉06核销单草案被拒，不诱导入群回执
  const s=nineSeatState({groupChats:[group("g1",["u01","u02"])]});
  const d=p.buildMuseVerificationWorkOrderDraft(s,{from:"01",to:"06"});
  assert.equal(d.ok,false);
  assert.match(d.error,/06 仅专用旁聊/);
  assert.equal(p.buildMuseVerificationWorkOrderDraft(s,{from:"06",to:"02"}).ok,false);
  assert.equal(p.buildMuseVerificationWorkOrderDraft(s,{from:"01",to:"02"}).ok,true,"非06对子不受影响");
});

test("F01 反：核销重开新一轮时旧回执不顶用",()=>{
  // 第一轮工单完成并回执；第二轮同 token 新单创建后，旧回执早于新单创建，不得核销新轮
  const s=nineSeatState({
    workOrders:[
      order("o710",woProbe("W72","01","02"),"u02","done",{createdAtMs:700,updatedAtMs:710,sourceKind:"group",groupId:"g1"}),
      order("o711",woProbe("W72","01","02"),"u02","done",{createdAtMs:720,updatedAtMs:725,sourceKind:"group",groupId:"g1"}),
    ],
    groupChats:[group("g1",["u01","u02"],[
      msg("m711","u02",woAckLine("W72","01","02"),{createdAtMs:711}),
    ])],
  });
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.woForward.state,"unacknowledged","旧轮回执不得替新轮核销");
  assert.match(pair.woForward.detail,/时序/);
  // 在途新单优先于历史终态
  const act=nineSeatState({
    workOrders:[
      order("o712",woProbe("W73","01","02"),"u02","done",{createdAtMs:700,updatedAtMs:710,sourceKind:"group",groupId:"g1"}),
      order("o713",woProbe("W73","01","02"),"u02","pending",{createdAtMs:720,updatedAtMs:720,sourceKind:"group",groupId:"g1"}),
    ],
    groupChats:[group("g1",["u01","u02"],[
      msg("m713","u02",woAckLine("W73","01","02"),{createdAtMs:711}),
    ])],
  });
  assert.equal(pairOf(p.buildMuseInterconnectModel(act),"01","02").woForward.state,"pending","新一轮在途优先");
});
