import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H01 互联核销收紧：缺状态、跨线程、旧回执、错席旧回执、06 禁自动核销。
// 全部本地虚构账号与消息，无外发、无实机、无邀请链接。
const bundle=await build({stdin:{contents:'export * from "./src/prism-muse-interconnect";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const SEAT_ALIASES={
  "01":"01 · 视频剪辑","02":"02 · 商家经营","03":"03 · 独立主审","04":"04 · 图文封面","05":"05 · 竞品选题",
  "06":"06 · 统筹","07":"07 · 江南公社","08":"08 · 海屿季","09":"09 · 芝小官",
};
const acc=(uuid,alias,extra={})=>({providerId:"muse",uuid,alias,createdAtMs:0,autoAlias:false,proxyUrl:null,timezone:null,avatarUrl:null,quotaText:null,quotaPercent:null,quotaDetail:null,authState:"authenticated",cookieExpiresAtMs:null,cookieSessionOnly:false,...extra});
const accounts=()=>Object.entries(SEAT_ALIASES).map(([seat,alias])=>acc("u"+seat,alias));
const state=(over={})=>({platform:"macos",settings:{teamModeEnabled:true},localDeviceId:"mac-1",localDeviceName:"本机Mac",accounts:accounts(),groupChats:[],workOrders:[],cueDirectChats:[],teamSeatDirectory:[],...over});
const msg=(id,senderUuid,content,over={})=>({id,role:"assistant",sender:senderUuid?{providerId:"muse",uuid:senderUuid}:null,senderName:"x",content,createdAtMs:Number(id.replace(/\D/g,""))||0,status:"done",targets:[],error:null,...over});
const group=(id,members,messages=[])=>({id,name:"群"+id,members:members.map(uuid=>({providerId:"muse",uuid})),createdAtMs:0,messages,sharedContext:"",sharedSkills:[],memberRoles:[]});
const order=(id,content,toUuid,status,over={})=>({id,dedupeKey:id,title:"t"+id,content,sourceKind:"group",groupId:"g1",account:toUuid?{providerId:"muse",uuid:toUuid}:null,status,workflowMode:"muse-f01-verify",rootMsgId:null,lastError:null,createdAtMs:0,updatedAtMs:Number(id.replace(/\D/g,""))||0,...over});
const probe=(token,from,to,kind)=>`PRISM-F01 probe=${token} lane=message from=${from} to=${to} kind=${kind}`;
const woProbe=(token,from,to)=>`核销单\nPRISM-F01 probe=${token} lane=work-order from=${from} to=${to} kind=request`;
const woAck=(token,from,to)=>`PRISM-F01 probe=${token} lane=work-order from=${from} to=${to} kind=ack`;
const pairOf=(model,a,b)=>model.pairs.find(x=>x.key===p.musePairKey(a,b));

test("H01 反：消息请求/回执缺状态不得默认 done 或核销",()=>{
  const missingReq=state({groupChats:[group("g1",["u01","u02"],[
    msg("m800","u01",probe("T80","01","02","request"),{status:undefined}),
    msg("m801","u02",probe("T80","01","02","ack")),
  ])]});
  const pairReq=pairOf(p.buildMuseInterconnectModel(missingReq),"01","02");
  assert.notEqual(pairReq.msgForward.state,"verified","缺状态请求不得核销");
  assert.equal(pairReq.connection,"unknown","缺状态不得升级原生实证");
  assert.match(pairReq.msgForward.detail,/状态|缺失|送达/);

  const missingAck=state({groupChats:[group("g1",["u01","u02"],[
    msg("m810","u01",probe("T81","01","02","request")),
    msg("m811","u02",probe("T81","01","02","ack"),{status:undefined}),
  ])]});
  const pairAck=pairOf(p.buildMuseInterconnectModel(missingAck),"01","02");
  assert.notEqual(pairAck.msgForward.state,"verified","缺状态回执不得核销");
  assert.equal(pairAck.connection,"unknown");
  assert.match(pairAck.msgForward.detail,/状态|缺失/);
});

test("H01 反：工单独立回执缺状态不得默认 done 或核销",()=>{
  const s=state({
    workOrders:[order("o820",woProbe("W82","01","02"),"u02","done",{createdAtMs:820})],
    groupChats:[group("g1",["u01","u02"],[msg("m821","u02",woAck("W82","01","02"),{status:undefined})])],
  });
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.notEqual(pair.woForward.state,"verified");
  assert.match(pair.woForward.detail,/状态|缺失/);
});

test("H01 反：同 token 跨线程工单回执不计核销，也不污染同线程有效回执",()=>{
  const crossOnly=state({
    workOrders:[order("o830",woProbe("W83","01","02"),"u02","done",{createdAtMs:830})],
    groupChats:[
      group("g1",["u01","u02"]),
      group("g2",["u01","u02"],[msg("m831","u02",woAck("W83","01","02"))]),
    ],
  });
  const pairCross=pairOf(p.buildMuseInterconnectModel(crossOnly),"01","02");
  assert.equal(pairCross.woForward.state,"unacknowledged","跨线程回执不得核销");
  assert.match(pairCross.woForward.detail,/跨线程|同一线程|所属群/);

  const withValid=state({
    workOrders:[order("o832",woProbe("W83","01","02"),"u02","done",{createdAtMs:830})],
    groupChats:[
      group("g1",["u01","u02"],[msg("m833","u02",woAck("W83","01","02"),{createdAtMs:833})]),
      group("g2",["u01","u02"],[msg("m832","u02",woAck("W83","01","02"),{createdAtMs:832})]),
    ],
  });
  assert.equal(pairOf(p.buildMuseInterconnectModel(withValid),"01","02").woForward.state,"verified","跨线程同 token 副本不得把有效同线程回执误判为重复");
});

test("H01 反：旧回执不顶替新轮，也不与本轮有效回执误并重复",()=>{
  const oldOnly=state({
    workOrders:[
      order("o840",woProbe("W84","01","02"),"u02","done",{createdAtMs:700,updatedAtMs:710}),
      order("o841",woProbe("W84","01","02"),"u02","done",{createdAtMs:720,updatedAtMs:725}),
    ],
    groupChats:[group("g1",["u01","u02"],[msg("m710","u02",woAck("W84","01","02"))])],
  });
  const pairOld=pairOf(p.buildMuseInterconnectModel(oldOnly),"01","02");
  assert.equal(pairOld.woForward.state,"unacknowledged","旧轮回执不得核销新单");
  assert.match(pairOld.woForward.detail,/旧|时序|晚于/);

  const oldAndNew=state({
    workOrders:[
      order("o842",woProbe("W84","01","02"),"u02","done",{createdAtMs:700,updatedAtMs:710}),
      order("o843",woProbe("W84","01","02"),"u02","done",{createdAtMs:720,updatedAtMs:725}),
    ],
    groupChats:[group("g1",["u01","u02"],[
      msg("m710","u02",woAck("W84","01","02")),
      msg("m726","u02",woAck("W84","01","02"),{createdAtMs:726}),
    ])],
  });
  assert.equal(pairOf(p.buildMuseInterconnectModel(oldAndNew),"01","02").woForward.state,"verified","旧回执不得把本轮有效回执误判为重复");
});

test("H01 反：错席旧回执不误计；本轮同线程错席仍如实错席",()=>{
  const oldWrongPlusValid=state({
    workOrders:[order("o850",woProbe("W85","01","02"),"u02","done",{createdAtMs:720})],
    groupChats:[group("g1",["u01","u02","u03"],[
      msg("m710","u03",woAck("W85","01","02")),
      msg("m721","u02",woAck("W85","01","02"),{createdAtMs:721}),
    ])],
  });
  assert.equal(pairOf(p.buildMuseInterconnectModel(oldWrongPlusValid),"01","02").woForward.state,"verified","早于工单的错席旧回执不得污染本轮");

  const currentWrong=state({
    workOrders:[order("o851",woProbe("W85","01","02"),"u02","done",{createdAtMs:720})],
    groupChats:[group("g1",["u01","u02","u03"],[msg("m721","u03",woAck("W85","01","02"),{createdAtMs:721})])],
  });
  assert.equal(pairOf(p.buildMuseInterconnectModel(currentWrong),"01","02").woForward.state,"wrong-seat","本轮同线程错席回执仍须计错席");
});

test("H01 反：未绑定群线程的工单不回溯猜测线程",()=>{
  const s=state({
    workOrders:[order("o860",woProbe("W86","01","02"),"u02","done",{createdAtMs:720,sourceKind:"direct",groupId:null})],
    groupChats:[group("g1",["u01","u02"],[msg("m721","u02",woAck("W86","01","02"),{createdAtMs:721})])],
  });
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.woForward.state,"unacknowledged");
  assert.match(pair.woForward.detail,/绑定|线程|所属群/);
});

test("H01 正：核销工单草案绑定唯一共同群，缺群/多群不猜",()=>{
  const one=state({groupChats:[group("g1",["u01","u02"])]});
  const draft=p.buildMuseVerificationWorkOrderDraft(one,{from:"01",to:"02"});
  assert.equal(draft.ok,true);
  assert.equal(draft.args.sourceKind,"group");
  assert.equal(draft.args.groupId,"g1");
  assert.match(draft.args.content,/所属群|同群/);

  assert.equal(p.buildMuseVerificationWorkOrderDraft(state(),{from:"01",to:"02"}).ok,false,"无共同群不得创建可自动核销单");
  const multi=state({groupChats:[group("g1",["u01","u02"]),group("g2",["u01","u02"])]});
  const dm=p.buildMuseVerificationWorkOrderDraft(multi,{from:"01",to:"02"});
  assert.equal(dm.ok,false,"多群歧义不得猜测线程");
  assert.match(dm.error,/歧义|多群/);
});

test("H01 正：01入口双向验收状态独立可查，完好往返仍 verified",()=>{
  const s=state({
    groupChats:[group("g1",["u01","u02"],[
      msg("m900","u01",probe("T90","01","02","request"),{createdAtMs:900}),
      msg("m901","u02",probe("T90","01","02","ack"),{createdAtMs:901}),
      msg("m902","u02",probe("T91","02","01","request"),{createdAtMs:902}),
      msg("m903","u01",probe("T91","02","01","ack"),{createdAtMs:903}),
      msg("m904","u02",woAck("W90","01","02"),{createdAtMs:904}),
      msg("m905","u01",woAck("W91","02","01"),{createdAtMs:905}),
    ])],
    workOrders:[
      order("o900",woProbe("W90","01","02"),"u02","done",{createdAtMs:890}),
      order("o901",woProbe("W91","02","01"),"u01","done",{createdAtMs:891}),
    ],
  });
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.msgForward.state,"verified");
  assert.equal(pair.msgBackward.state,"verified");
  assert.equal(pair.woForward.state,"verified");
  assert.equal(pair.woBackward.state,"verified");
  assert.equal(pair.connection,"native-proven");
  assert.equal(pair.overall,"verified");
  const routed=p.buildMuseRoutedWorkOrderDraft(s,{kind:"visual-copy",title:"验收封面"});
  assert.equal(routed.ok,true);
  assert.match(routed.args.content,/entry=01/);
});

test("H01 06：36/28/8 分母固定，涉06即使伪造齐全证据也不得自动核销",()=>{
  assert.equal(p.MUSE_PAIR_TOTAL,36);
  assert.equal(p.MUSE_AUTO_VERIFIABLE_PAIR_TOTAL,28);
  assert.equal(p.MUSE_MANUAL_ONLY_PAIR_TOTAL,8);
  const s=state({
    groupChats:[group("g1",["u01","u06"],[
      msg("m910","u01",probe("T92","01","06","request"),{createdAtMs:910}),
      msg("m911","u06",probe("T92","01","06","ack"),{createdAtMs:911}),
      msg("m912","u06",woAck("W92","01","06"),{createdAtMs:912}),
    ])],
    workOrders:[order("o910",woProbe("W92","01","06"),"u06","done",{createdAtMs:900})],
  });
  const model=p.buildMuseInterconnectModel(s);
  const pair=pairOf(model,"01","06");
  assert.equal(pair.connection,"unknown","涉06不得升级为原生实证");
  assert.notEqual(pair.msgForward.state,"verified","涉06消息不得自动核销");
  assert.notEqual(pair.woForward.state,"verified","涉06工单不得自动核销");
  assert.equal(pair.overall,"manual-required","涉06证据须人工核对而非自动成功");
  assert.equal(model.summary.pairsNativeProven,0);
  assert.equal(model.summary.pairsVerified,0);
  const html=p.renderMuseInterconnectPanel(state());
  const copyButtons=[...html.matchAll(/data-f01-copy-probe="(\d\d)\|(\d\d)"/g)].map(m=>[m[1],m[2]]);
  assert.equal(copyButtons.length,28);
  assert.ok(copyButtons.every(([a,b])=>a!=="06"&&b!=="06"));
});


test("H01 正：建单接线携带所属群线程并回读确认",async()=>{
  const s=state({groupChats:[group("g1",["u01","u02"])]});
  const draft=p.buildMuseVerificationWorkOrderDraft(s,{from:"01",to:"02"});
  assert.equal(draft.ok,true);
  const created=order("o990",draft.args.content,"u02","pending",{title:draft.args.title,createdAtMs:990,sourceKind:draft.args.sourceKind,groupId:draft.args.groupId});
  const calls=[];
  const ctx={
    state:{...s,workOrders:[]},
    async invoke(cmd,args){calls.push([cmd,args]);return {...s,workOrders:[created]};},
    getState(){return this.state;},
    setState(next){this.state=next;},
    notice(){},rerender(){},openGroup(){},
  };
  const result=await p.createMuseF01WorkOrder(ctx,draft);
  assert.equal(result.created,true);
  assert.equal(result.orderId,"o990");
  assert.equal(calls.length,1);
  assert.equal(calls[0][0],"create_work_order");
  assert.equal(calls[0][1].sourceKind,"group","接线必须传 group sourceKind");
  assert.equal(calls[0][1].groupId,"g1","接线必须传绑定群线程");
});


test("H01-R1 反：迟来的旧轮回执不得覆盖最新有效请求",()=>{
  const s=state({groupChats:[group("g1",["u01","u02"],[
    msg("m800","u01",probe("T80","01","02","request"),{createdAtMs:800}),
    msg("m810","u01",probe("T81","01","02","request"),{createdAtMs:810}),
    msg("m820","u02",probe("T80","01","02","ack"),{createdAtMs:820}),
  ])]});
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.msgForward.token,"T81","必须锚定最新有效请求 T81");
  assert.equal(pair.msgForward.state,"unacknowledged","T81 尚无应答，旧轮 T80 回执不得顶替");
  assert.equal(pair.connection,"unknown","旧轮回执不得升级原生实证");
});

test("H01-R1 正：T81正确回执到达后正常核销，乱序输入同样核销",()=>{
  const events=[
    msg("m800","u01",probe("T80","01","02","request"),{createdAtMs:800}),
    msg("m810","u01",probe("T81","01","02","request"),{createdAtMs:810}),
    msg("m820","u02",probe("T80","01","02","ack"),{createdAtMs:820}),
    msg("m830","u02",probe("T81","01","02","ack"),{createdAtMs:830}),
  ];
  for(const messages of [events,[events[3],events[2],events[0],events[1]]]){
    const pair=pairOf(p.buildMuseInterconnectModel(state({groupChats:[group("g1",["u01","u02"],messages)]})),"01","02");
    assert.equal(pair.msgForward.token,"T81");
    assert.equal(pair.msgForward.state,"verified","T81 正确回执到达后必须可核销");
    assert.equal(pair.connection,"native-proven");
  }
});

test("H01-R1 反：同一时间戳多个请求轮次歧义不得核销",()=>{
  const s=state({groupChats:[group("g1",["u01","u02"],[
    msg("m840","u01",probe("T90","01","02","request"),{createdAtMs:840}),
    msg("m841","u01",probe("T91","01","02","request"),{createdAtMs:840}),
    msg("m842","u02",probe("T91","01","02","ack"),{createdAtMs:850}),
  ])]});
  const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
  assert.equal(pair.msgForward.state,"duplicate","同时间戳不能判断最新有效请求时须失败关闭");
  assert.equal(pair.connection,"unknown");
  assert.match(pair.msgForward.detail,/同时|歧义/);
});

test("H01-R1 反：孤立、跨线程、缺状态、重发、错席均不误升级",()=>{
  const scenarios=[
    ["孤立回执",state({groupChats:[group("g1",["u01","u02"],[msg("m850","u02",probe("T92","01","02","ack"),{createdAtMs:850})])]}),"error"],
    ["跨线程回执",state({groupChats:[
      group("g1",["u01","u02"],[msg("m860","u01",probe("T93","01","02","request"),{createdAtMs:860})]),
      group("g2",["u01","u02"],[msg("m861","u02",probe("T93","01","02","ack"),{createdAtMs:861})]),
    ]}),"unacknowledged"],
    ["缺状态请求",state({groupChats:[group("g1",["u01","u02"],[
      msg("m870","u01",probe("T94","01","02","request"),{createdAtMs:870,status:undefined}),
      msg("m871","u02",probe("T94","01","02","ack"),{createdAtMs:871}),
    ])]}),"pending"],
    ["同轮重发",state({groupChats:[group("g1",["u01","u02"],[
      msg("m880","u01",probe("T95","01","02","request"),{createdAtMs:880}),
      msg("m881","u01",probe("T95","01","02","request"),{createdAtMs:881}),
      msg("m882","u02",probe("T95","01","02","ack"),{createdAtMs:882}),
    ])]}),"duplicate"],
    ["本轮错席回执",state({groupChats:[group("g1",["u01","u02","u03"],[
      msg("m890","u01",probe("T96","01","02","request"),{createdAtMs:890}),
      msg("m891","u03",probe("T96","01","02","ack"),{createdAtMs:891}),
    ])]}),"wrong-seat"],
  ];
  for(const [label,s,want] of scenarios){
    const pair=pairOf(p.buildMuseInterconnectModel(s),"01","02");
    assert.equal(pair.msgForward.state,want,label);
    assert.notEqual(pair.msgForward.state,"verified",label+"不得核销");
    assert.equal(pair.connection,"unknown",label+"不得升级原生实证");
  }
});
