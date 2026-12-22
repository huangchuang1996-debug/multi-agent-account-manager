import { businessDay, isSensitive, label, stores } from "./prism-business-collector";

// Only redacted references and non-financial observations enter this device ledger.
export const recordFormats={
  评价:"评价编号,星级1至5,脱敏问题摘要,已回复或未回复或未知,有模板或无模板或读取失败或未核对,模板编号",
  投放:"计划编号,账号别名,归属已核或待核,最近实际投放日,在投或暂停或结束或未知,曝光,点击,访问,订单,核销",
  商品:"商品编号,上架或下架或未知,有效期至,限制已核或待核,可预约或不可预约或免预约或未知,人数或次数,曝光,访问,详情,领券,下单,核销",
  直播:"场次编号,预热曝光,开播或未开播或未知,进房人数,平均停留秒,商品点击次数,订单数,切片数",
  缺口:"登录失效或未授权或暂无数据或取数失败或口径待核",
};
export type RecordKind=keyof typeof recordFormats;
export const recordHeader=(kind:RecordKind)=>"02 "+kind+"回执 V1";
type Common={store:string;platform:string;day:string;captured:string;proof:string;id:string;message?:string};
export type OpsRecord=Common&(
  {kind:"评价";stars:number;issue:string;reply:string;template:string;templateId:string}|
  {kind:"投放";account:string;verified:boolean;lastActive:string;state:string;numbers:(number|null)[]}|
  {kind:"商品";state:string;expires:string;checked:boolean;booking:string;unit:string;numbers:(number|null)[]}|
  {kind:"直播";state:string;numbers:(number|null)[]}|
  {kind:"缺口";cause:string}
);
function one(value:string,options:string){
  if(!options.split("|").includes(value))throw Error("状态不在允许范围");
  return value;
}
function date(day:string,max?:string){
  if(!/^20\d\d-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||
    new Date(day).toISOString().slice(0,10)!==day||(max&&day>max))throw Error("日期无效");
  return day;
}
function numbers(fields:string[],count:number){
  if(fields.length!==count)throw Error("列数错误");
  return fields.map(n=>{
    if(!n)return null;
    if(!/^(0|[1-9]\d{0,11})$/.test(n))throw Error("仅限非负整数，缺失留空");
    return Number(n);
  });
}
export function parseRecords(text:string,extra:string[]=[],now=Date.now(),message?:string):OpsRecord[]{
  if(text.length>64000)throw Error("请拆分回执");
  const lines=text.trim().split(/\r?\n/);
  const header=lines.shift();
  const kind=(Object.keys(recordFormats) as RecordKind[]).find(k=>header===recordHeader(k));
  if(!kind||!lines.length||lines.length>300)throw Error("缺少正确的回执首行或超过 300 行");
  const rows=lines.map((line,index):OpsRecord=>{
    try{
      const [store,platform,day,captured,proof,id,...fields]=line.split(",").map(v=>v.trim());
      if(![...stores,...extra].includes(store)||!["抖音来客","美团经营宝"].includes(platform)||
        (store==="PARTYKING"&&platform==="美团经营宝")||(kind==="直播"&&platform!=="抖音来客"))throw Error("门店或平台不适用");
      if(!/^20\d\d-\d\d-\d\dT[0-2]\d:[0-5]\d:[0-5]\d\+08:00$/.test(captured)||
        !Number.isFinite(Date.parse(captured))||Date.parse(captured)>now||businessDay(Date.parse(captured))!==captured.slice(0,10))throw Error("取数时间无效");
      const common={store,platform,day:date(day,captured.slice(0,10)),captured,proof:label(proof),id:label(id),message};
      const [a,b,c,d,e]=fields;
      if(kind==="缺口"&&!fields.length)return {...common,kind,id:"store",cause:one(id,"登录失效|未授权|暂无数据|取数失败|口径待核")};
      if(kind==="评价"&&fields.length===5){
        if(!/^[1-5]$/.test(a)||!b||b.length>60||isSensitive(b)||! /^[\p{L}，。！？、 ·]+$/u.test(b)||
          /收入|金额|成本|密码|预算|消费|财务|费用|流水|充值|利润|营业额|结算|密钥|联系|元钱/.test(b))throw Error("请仅填星级和脱敏问题摘要，不含数字");
        if((d==="有模板")!==!!e)throw Error("有模板时须且仅须提供模板编号");
        return {...common,kind,stars:Number(a),issue:b,reply:one(c,"已回复|未回复|未知"),template:one(d,"有模板|无模板|读取失败|未核对"),templateId:e?label(e):""};
      }
      if(kind==="投放")return {...common,kind,account:label(a),verified:one(b,"归属已核|待核")==="归属已核",
        lastActive:c?date(c,captured.slice(0,10)):"",state:one(d,"在投|暂停|结束|未知"),numbers:numbers(fields.slice(4),5)};
      if(kind==="商品")return {...common,kind,state:one(a,"上架|下架|未知"),expires:b?date(b):"",
        checked:one(c,"限制已核|待核")==="限制已核",booking:one(d,"可预约|不可预约|免预约|未知"),unit:one(e,"人数|次数"),numbers:numbers(fields.slice(5),6)};
      if(kind==="直播")return {...common,kind,state:one(b,"开播|未开播|未知"),numbers:numbers([a,...fields.slice(2)],6)};
      throw Error("列数错误");
    }catch(e){throw Error("第 "+(index+2)+" 行 · "+(e instanceof Error?e.message:"字段无效"));}
  });
  return recordDelta([],rows);
}
const identity=(r:OpsRecord)=>JSON.stringify([r.kind,r.store,r.platform,r.kind==="投放"?r.account:null,r.id,r.kind==="评价"?null:r.day]);
export function recordDelta(existing:OpsRecord[],incoming:OpsRecord[]){
  const seen=new Map<string,string>();
  const add:OpsRecord[]=[];
  for(const row of existing.concat(incoming)){
    const key=identity(row)+row.captured;
    const value=JSON.stringify({...row,message:undefined,proof:undefined});
    if(seen.has(key)&&seen.get(key)!==value)throw Error("同次取数冲突，请核对原记录");
    seen.set(key,value);
  }
  const known=new Set(existing.map(r=>identity(r)+r.captured));
  for(const row of incoming){
    const key=identity(row)+row.captured;
    if(!known.has(key))add.push(row);
    known.add(key);
  }
  return add;
}
export function currentRecords<T extends OpsRecord>(rows:T[]):T[]{
  const byId=new Map<string,T>();
  for(const row of rows){
    const old=byId.get(identity(row));
    if(!old||old.captured<row.captured)byId.set(identity(row),row);
  }
  return [...byId.values()].sort((a,b)=>b.captured.localeCompare(a.captured));
}
export type Review=Extract<OpsRecord,{kind:"评价"}>;
export type Ad=Extract<OpsRecord,{kind:"投放"}>;
export function reviewAction(r:Review){
  const issue=r.stars<=3||/等位|排队|等了|慢|久|冷|凉|咸|淡|异物|差|投诉|不满|不好|没|太少|不鲜|不新鲜|态度|失望|糟|问题|卫生|出品|服务|油腻|难吃|难约|催|漏单|头发|生的|刺鼻|不舒服|噪音|负面|负向/.test(r.issue);
  const warning=issue?(r.stars>=4?"好评含疑似问题 · 请复核":"低分或投诉 · 请复核"):"";
  const action=r.reply==="已回复"?"平台已回复 · 勿重复":r.reply!=="未回复"?"先核对平台回复状态":
    r.template==="有模板"?"优先沿用平台原模板 "+r.templateId:r.template==="无模板"?"已确认无模板 · 可拟稿待审":"模板待核 · 暂不拟稿";
  return {warning,action};
}
export function adWindow(day:string){
  const date=new Date(day);
  const n=date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth()-4,1);
  const end=new Date(date);
  end.setUTCMonth(end.getUTCMonth()+1,0);
  date.setUTCDate(Math.min(n,end.getUTCDate()));
  return date.toISOString().slice(0,10);
}
export type AdWindowState="inside"|"outside"|"future"|"unknown";
export function adWindowState(lastActive:string,since:string,today:string):AdWindowState{
  if(!lastActive)return "unknown";
  if(lastActive>today)return "future";
  if(lastActive<since)return "outside";
  return "inside";
}
export function rankAds(rows:Ad[],today:string){
  const since=adWindow(today);
  const grouped=new Map<string,Ad[]>();
  for(const r of rows){
    const key=JSON.stringify([r.store,r.platform,r.account]);
    const list=grouped.get(key)??[];
    list.push(r);
    grouped.set(key,list);
  }
  return [...grouped.values()].map(group=>{
    const newest=group.reduce((a,b)=>a.captured>b.captured?a:b);
    const at=group.filter(r=>r.captured===newest.captured);
    const verified=at.every(r=>r.verified);
    const lastActive=at.map(r=>r.lastActive).sort().at(-1)??"";
    const active=at.some(r=>r.state==="在投");
    const windowState=adWindowState(lastActive,since,today);
    const eligible=verified&&windowState==="inside";
    return {store:newest.store,platform:newest.platform,account:newest.account,eligible,lastActive,verified,active,windowState,group};
  }).sort((a,b)=>a.store.localeCompare(b.store)||a.platform.localeCompare(b.platform)||
    Number(b.eligible)-Number(a.eligible)||b.lastActive.localeCompare(a.lastActive)||Number(b.active)-Number(a.active)||a.account.localeCompare(b.account));
}
