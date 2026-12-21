import { businessDay, stores } from "./prism-business-collector";
export const partyBranches=["PARTYKING星悦里","PARTYKING钜潮荟"];
export const advisorHeader="02 参谋回执 V1",advisorRequest="02 经营巡检 第四版";
export const advisorDailyRequest="02 参谋日报接入 V1";
function count(v:string){
  if(!v)return null;
  if(!/^(0|[1-9]\d{0,11})$/.test(v))throw Error("参谋指标只接受非负整数，缺项留空");
  return Number(v);
}
// Display only. Never convert people or new reviews into daily exposure or comment counts.
// requestDay 是发起取数请求的北京业务日，与行内 day（数据业务日）、captured（取数时刻）分列，
// 迟到归并时才能区分「昨日数据次日晨取」与「多日后补采」。
export function parseAdvisor(text:string,source:string,now:number,dualPlatform=true,notBefore=0,requestDay=""){
  const lines=text.trim().split(/\r?\n/);
  if(text.length>64000||lines.shift()!==advisorHeader)throw Error("首行或长度错误");
  if(/^缺项说明[：:][ \t]*\S.{0,1999}$/u.test(lines.at(-1)?.trim()??"")){
    lines.pop();
    while(lines.length&&!lines.at(-1)?.trim())lines.pop();
  }
  if(!lines.length||lines.length>300)throw Error("行数错误");
  const requestAt=requestDay?/^20\d\d-\d\d-\d\d$/.test(requestDay)&&businessDay(Date.parse(requestDay))===requestDay?requestDay:null:null;
  if(requestDay&&!requestAt)throw Error("请求日无效");
  const seen=new Set<string>();
  return lines.map(line=>{
    const fields=line.split(",").map(v=>v.trim());
    const [store,platform,day,captured,people,saves,reviews]=fields;
    const branch=partyBranches.includes(store);
    if(fields.length!==7||(!stores.includes(store)&&!branch)||!(platform==="美团经营宝"&&!branch&&store!=="PARTYKING"||dualPlatform&&platform==="抖音来客"))throw Error("门店或列数错误");
    const time=Date.parse(captured);
    if(!/^20\d\d-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||businessDay(Date.parse(day))!==day||
      !/^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d\+08:00$/.test(captured)||!Number.isFinite(time)||
      time>now||time<notBefore||businessDay(time)!==captured.slice(0,10)||day>businessDay(time))throw Error("时间错误");
    if(seen.has(store+platform+day))throw Error("门店日期重复");
    seen.add(store+platform+day);
    return {store,platform,day,captured,source,...(requestAt?{requestDay:requestAt}:{}),people:count(people),newSaves:count(saves),newReviews:count(reviews)};
  });
}
export type PeopleReport=ReturnType<typeof parseAdvisor>[number]&{identity?:"verified";environment?:string};
export function describePeople(r:PeopleReport){
  return [r.store,r.platform,"业务日 "+r.day,"请求日 "+(r.requestDay??"—"),"曝光人数 "+(r.people??"—"),"新增收藏 "+(r.newSaves??"—"),"新增评价 "+(r.newReviews??"—"),
    "取数 "+r.captured.slice(0,16).replace("T"," ")+" 北京时间",r.source].join(" · ");
}
