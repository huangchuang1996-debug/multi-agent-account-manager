import type { Ledger, Metric } from "./prism-business-data";
import type { PeopleReport } from "./prism-business-advisor";
import { prismEsc as esc } from "./prism-team";
import { rosterLines, type ActionRoster } from "./prism-business-roster";
const fmtNum=(n:number)=>n.toLocaleString("zh-CN");
import { coverageHistory, coverageTenHistory, merchantPlatforms } from "./prism-business-coverage";
import { isSocialPlatform, merchantTenPaths, PARTY_BRANCHES, traceFunnelRecords } from "./prism-c24-g05-duty";
import { advisorHistory } from "./prism-business-advisor-history";
import { latest, storeOnly } from "./prism-business-collector";
import { currentRecords, reviewAction, adWindow } from "./prism-business-records";
import type { OpsRecord } from "./prism-business-records";
import { AD_METRIC_LABELS, LIVE_METRIC_LABELS, buildAdDailySeries, buildLiveDailySeries, buildOpsDailySeries } from "./prism-ops-daily-series";
import type { AdDailyPoint, AdDailySeries, LiveDailyPoint, LiveDailySeries } from "./prism-ops-daily-series";

export type VisualOptions={store?:string;platform?:string;metric?:string;width?:number;theme?:"light"|"dark";roster?:ActionRoster};
type CountKey="views"|"saves"|"comments";
type PeopleKey="people"|"newSaves"|"newReviews";
type VisualMetricKey=CountKey|PeopleKey;
type VisualMetricDef={key:VisualMetricKey;label:string;unit:"人数"|"次数";family:"counts"|"people"};
export type TrendPoint={day:string;value:number|null;missing:boolean;realZero:boolean;note:string;covered:number;expected:number;breakBefore?:boolean};
export type TrendSeries={key:string;label:string;unit:"人数"|"次数";points:TrendPoint[];lineStyle?:"solid"|"dashed"|"dotted"};
export type RankRow={store:string;value:number;ratio:number;channels:number;day:string};
export type Segment={label:string;value:number;percent:number};
type StatusAction={cause:string;action:string};
const countDefs:[CountKey,string][]=[["views","有效曝光"],["saves","收藏次数"],["comments","评论次数"]];
const peopleDefs:[PeopleKey,string][]=[["people","曝光人数"],["newSaves","新增收藏"],["newReviews","新增评价"]];
const visualMetricDefs:VisualMetricDef[]=[
  ...countDefs.map(([key,label])=>({key,label,unit:"次数" as const,family:"counts" as const})),
  ...peopleDefs.map(([key,label])=>({key,label,unit:"人数" as const,family:"people" as const})),
];
const statusActions:StatusAction[]=[
  {cause:"暂无数据",action:"确认是否真实全空"},
  {cause:"未授权",action:"补充授权材料"},
  {cause:"登录失效",action:"等待本人登录"},
  {cause:"口径待核",action:"核对口径"},
  {cause:"取数失败",action:"重新取数"},
];
const round1=(n:number)=>Math.round(n*10)/10;
export function compositionSegments(rows:{label:string;value:number}[]):Segment[]{
  const total=rows.reduce((sum,row)=>sum+Math.max(0,row.value),0);
  return rows.map(row=>({label:row.label,value:Math.max(0,row.value),percent:total?Math.round(Math.max(0,row.value)/total*100):0}));
}
function seriesPoints<T>(days:string[],rows:T[],value:(row:T)=>number|null,note:(row:T)=>string,expectedAt:(day:string)=>number=()=>0):TrendPoint[]{
  return days.map(day=>{
    const at=rows.filter(row=>(row as {day:string}).day===day);
    const values=at.map(value).filter((v):v is number=>v!==null);
    const valueSum=values.length?values.reduce((a,b)=>a+b,0):null;
    const expected=expectedAt(day);
    const coverageNote=expected&&values.length<expected?`覆盖 ${values.length}/${expected}，按已收渠道求和`:"";
    const notes=[...at.map(note).filter(Boolean),coverageNote].filter(Boolean);
    const fullyCovered=expected>0&&values.length>=expected;
    return {day,value:valueSum,missing:!values.length,realZero:valueSum===0&&fullyCovered,note:notes.join("；"),covered:values.length,expected};
  });
}
function countSeries(rows:Metric[],days:string[],expectedByDay:ReadonlyMap<string,number>=new Map()):TrendSeries[]{
  return countDefs.map(([key,label])=>({key,label,unit:"次数" as const,points:seriesPoints(days,rows,row=>row[key],row=>row.coverage==="部分"?"部分口径":"",day=>expectedByDay.get(day)??0)}));
}
type PeopleHistory=ReturnType<typeof advisorHistory>;
function peopleSeries(rows:PeopleReport[],days:string[],history:PeopleHistory):TrendSeries[]{
  return peopleDefs.map(([key,label])=>({key,label,unit:"人数" as const,points:seriesPoints(days,rows,row=>row[key],row=>{
    const bits=[];
    if((row as PeopleReport&{supplementGapAt?:string}).supplementGapAt)bits.push("补采沿用旧值，非当日新事实");
    return bits.join("；");
  },day=>history.find(item=>item.day===day)?.total??0)}));
}

function peopleMetricSeries(rows:PeopleReport[],days:string[],key:PeopleKey,label:string,history:PeopleHistory):TrendSeries[]{
  const rosterEntries=history.flatMap(day=>day.entries);
  const platforms=[...new Set([...rows.map(row=>row.platform),...rosterEntries.map(row=>row.platform)])].sort((a,b)=>a.localeCompare(b,"zh-Hans-CN"));
  return platforms.map(platform=>{
    const scoped=rows.filter(row=>row.platform===platform);
    return {key,label:label+" · "+platform,unit:"人数" as const,points:seriesPoints(days,scoped,row=>row[key],row=>{
      const bits=[];
      if((row as PeopleReport&{supplementGapAt?:string}).supplementGapAt)bits.push("补采沿用旧值，非当日新事实");
      return bits.join("；");
    },day=>{
      const roster=history.find(item=>item.day===day)?.entries.filter(row=>row.platform===platform).length??0;
      return roster||new Set(scoped.map(row=>row.store)).size;
    })};
  });
}
function rankStores(rows:Metric[],day:string,key:CountKey="views",platform=""):RankRow[]{
  const grouped=new Map<string,{value:number;channels:Set<string>}>();
  for(const row of rows){
    const value=row[key];
    if(row.day!==day||value===null||(platform&&row.platform!==platform))continue;
    const item=grouped.get(row.store)??{value:0,channels:new Set<string>()};
    item.value+=value;
    item.channels.add(row.platform+" / "+row.alias);
    grouped.set(row.store,item);
  }
  const list=[...grouped.entries()].map(([store,item])=>({store,value:item.value,ratio:0,channels:item.channels.size,day}));
  const max=Math.max(0,...list.map(row=>row.value));
  return list.map(row=>({...row,ratio:max?round1(row.value/max*100):0})).sort((a,b)=>b.value-a.value||a.store.localeCompare(b.store,"zh-Hans-CN"));
}

function rankPeople(rows:PeopleReport[],day:string,key:PeopleKey,platform:string):RankRow[]{
  const grouped=new Map<string,{value:number;channels:Set<string>}>();
  for(const row of rows){
    const value=row[key];
    if(row.day!==day||value===null||row.platform!==platform)continue;
    const item=grouped.get(row.store)??{value:0,channels:new Set<string>()};
    item.value+=value;
    item.channels.add(row.platform);
    grouped.set(row.store,item);
  }
  const list=[...grouped.entries()].map(([store,item])=>({store,value:item.value,ratio:0,channels:item.channels.size,day}));
  const max=Math.max(0,...list.map(row=>row.value));
  return list.map(row=>({...row,ratio:max?round1(row.value/max*100):0})).sort((a,b)=>b.value-a.value||a.store.localeCompare(b.store,"zh-Hans-CN"));
}
type PlatformFacet={platform:string;rows:RankRow[]};
function peoplePlatformFacets(rows:PeopleReport[],day:string,key:PeopleKey):PlatformFacet[]{
  const platforms=[...new Set(rows.filter(row=>row.day===day&&row[key]!==null).map(row=>row.platform))].sort((a,b)=>a.localeCompare(b,"zh-Hans-CN"));
  const raw=platforms.map(platform=>{
    const grouped=new Map<string,{value:number;channels:Set<string>}>();
    for(const row of rows){
      const value=row[key];
      if(row.day!==day||value===null||row.platform!==platform)continue;
      const item=grouped.get(row.store)??{value:0,channels:new Set<string>()};
      item.value+=value;
      item.channels.add(platform);
      grouped.set(row.store,item);
    }
    return {platform,rows:[...grouped.entries()].map(([store,item])=>({store,value:item.value,ratio:0,channels:item.channels.size,day}))};
  });
  const max=Math.max(0,...raw.flatMap(facet=>facet.rows.map(row=>row.value)));
  return raw.map(facet=>({platform:facet.platform,rows:facet.rows.map(row=>({...row,ratio:max?round1(row.value/max*100):0})).sort((a,b)=>b.value-a.value||a.store.localeCompare(b.store,"zh-Hans-CN"))}));
}
function postPerformance(rows:Metric[]){
  const posts=rows.filter(row=>row.daily?.scope==="作品");
  const grouped=new Map<string,Metric[]>();
  for(const row of posts){
    const key=row.platform+" / "+row.post;
    const list=grouped.get(key)??[];
    list.push(row);
    grouped.set(key,list);
  }
  const groups=[...grouped.entries()].map(([key,list])=>{
    const [platform,post]=key.split(" / ");
    const views=list.reduce((sum,row)=>sum+(row.views??0),0);
    const saves=list.reduce((sum,row)=>sum+(row.saves??0),0);
    return {platform,post,views,saves,rate:views?round1(saves/views*100):null};
  }).sort((a,b)=>a.platform.localeCompare(b.platform,"zh-Hans-CN")||a.post.localeCompare(b.post));
  const views=groups.reduce((sum,row)=>sum+row.views,0);
  const saves=groups.reduce((sum,row)=>sum+row.saves,0);
  return {groups,views,saves,totalRate:views?round1(saves/views*100):null,excludedPeople:true};
}
export function operationsVisualModel(d:Ledger,people:PeopleReport[]=[],now=Date.now(),collectionNote="",dayCount=7,endDay=""){
  const coverage=coverageHistory(d,now,dayCount,endDay);
  const tenCoverage=coverageTenHistory(d,now,dayCount,endDay);
  const peopleHistory=advisorHistory(people,now,dayCount*2,endDay);
  const peopleDays=peopleHistory.slice(0,dayCount);
  const days=[...coverage.map(row=>row.day)].reverse();
  const today=coverage[0];
  const rows=latest(d.metrics.filter(storeOnly));
  const stores=new Set(["苏杭汇","江南公社","海屿季","芝小官","PARTYKING",...(d.extraStores??[]),
    ...people.map(row=>row.store),...peopleHistory.flatMap(day=>day.entries.map(row=>row.store))]);
  const incomplete=today.rows.filter(row=>row.status!=="完整").map(row=>({
    channel:row.store+" / "+row.platform,status:row.status,reason:row.reason,
    action:row.owner==="未安排"?"未安排，不造补采":(statusActions.find(item=>row.reason.includes(item.cause))?.action??"回到原始回执核对"),
  }));
  const segments=compositionSegments([
    {label:"完整",value:today.rows.filter(row=>row.status==="完整").length},
    {label:"部分",value:today.rows.filter(row=>row.status==="部分").length},
    {label:"缺报",value:today.rows.filter(row=>row.status==="缺报").length},
  ]);
  const channelVersions=days.map((day,index)=>{
    const countTotal=coverage.find(row=>row.day===day)?.total??0;
    const peopleTotal=peopleDays.find(row=>row.day===day)?.total??0;
    const previous=index?{count:coverage.find(row=>row.day===days[index-1])?.total??0,people:peopleDays.find(row=>row.day===days[index-1])?.total??0}:null;
    const countChanged=Boolean(previous&&previous.count!==countTotal);
    const peopleChanged=Boolean(previous&&previous.people!==peopleTotal);
    return {day,countTotal,peopleTotal,countChanged,peopleChanged,changed:countChanged||peopleChanged};
  });
  return {
    generatedAt:now,day:today.day,coverage,tenCoverage,peopleDays,peopleHistory,collectionNote,days,window:{days:dayCount,startDay:days[0]??today.day,endDay:today.day,custom:Boolean(endDay)},channelVersions,metricRows:rows,allMetricRows:latest(d.metrics),peopleRows:people,
    summary:{day:today.day,total:today.total,complete:today.complete,partial:today.partial,missing:today.missing,channels:today.rows},
    trend:{counts:countSeries(rows,days,new Map(coverage.map(row=>[row.day,row.total]))),people:peopleSeries(people,days,peopleHistory)},
    ranking:rankStores(rows,today.day),rankingTotal:rankStores(rows,today.day).reduce((sum,row)=>sum+row.value,0),
    composition:segments,postPerformance:postPerformance(latest(d.metrics)),attention:incomplete,
    filters:{stores:[...stores],platforms:["抖音来客","美团经营宝","抖音","小红书"],metrics:visualMetricDefs.map(({key,label,unit})=>({key,label:label+" · "+unit}))},
    // 1337:漏斗按所选业务日窗口含端点过滤后再构造——越窗行不得挤入有效视图;
    // 四个月投放日度网格走独立窗口语义(opsDaily),不受本过滤影响
    funnelTrace:traceFunnelRecords(currentRecords(d.records??[]).filter((row)=>row.day>=(days[0]??today.day)&&row.day<=today.day)),
    perf:{metricRows:d.metrics.length,peopleRows:people.length,stores:stores.size},opsDaily:buildOpsDailySeries(d.records??[],today.day),opsRecords:currentRecords(d.records??[]),
  };
}
export function visualCollectionNote(status:string){
  const text=status.trim();
  if(!text||/条已汇入|已保存并回读/.test(text))return "";
  return /暂无新回执|零新增|(?:^|[^\d])0\s*行/.test(text)?text:"";
}
export type OperationsVisualModel=ReturnType<typeof operationsVisualModel>;
const selected=(a:string|undefined,b:string)=>a===b?" selected":"";
function lineChart(series:TrendSeries[],title:string){
  const width=640,height=190,left=42,right=18,top=18,bottom=34;
  const colors=["var(--accent)","#8a63d2","#d97706"];
  const all=series.flatMap(item=>item.points.map(point=>point.value).filter((v):v is number=>v!==null));
  const max=Math.max(1,...all);
  const count=Math.max(1,series[0]?.points.length??1);
  const x=(i:number)=>left+(width-left-right)*(count===1?.5:i/(count-1));
  const y=(v:number)=>top+(height-top-bottom)*(1-v/max);
  const lines=series.map((item,si)=>{
    let path="",started=false;
    const dots=[];
    for(const [i,point] of item.points.entries()){
      if(point.value===null){started=false;continue;}
      if(point.breakBefore)started=false;
      const cmd=(started?"L":"M")+x(i).toFixed(1)+" "+y(point.value).toFixed(1);
      path+=(path?" ":"")+cmd;
      started=true;
      dots.push(`<circle${point.expected&&point.covered<point.expected?` class="is-partial"`:""} cx="${x(i).toFixed(1)}" cy="${y(point.value).toFixed(1)}" r="3"><title>${esc(item.label)} ${esc(point.day)}：${fmtNum(point.value)} ${item.unit}${point.realZero?" · 真实零":""}${point.note?" · "+esc(point.note):""}</title></circle>`);
    }
    const dash=item.lineStyle==="dashed"?' stroke-dasharray="5 5"':item.lineStyle==="dotted"?' stroke-dasharray="2 4"':"";
    return `<g class="visual-line visual-line-${si}" style="--line:${colors[si%colors.length]}">${path?`<path d="${path}" fill="none" stroke="${colors[si%colors.length]}" stroke-width="2.5" stroke-linecap="round"${dash}/>`:""}${dots.join("")}</g>`;
  }).join("");
  const labels=series.map((item,i)=>`<span><i style="background:${colors[i%colors.length]}"></i>${esc(item.label)} · ${item.unit}</span>`).join("");
  const points=series[0]?.points??[];
  const tickIndexes=count<=12?[...points.keys()]:[...new Set([0,Math.floor((count-1)/2),count-1])];
  const ticks=tickIndexes.map(i=>`<text x="${x(i).toFixed(1)}" y="${height-10}" text-anchor="middle" class="visual-axis-label">${esc(points[i]?.day.slice(5)??"")}</text>`).join("");
  const yTickValues=[0,max/2,max];
  const yTicks=yTickValues.map(value=>`<text x="${left-7}" y="${(y(value)+3).toFixed(1)}" text-anchor="end" class="visual-y-tick">${fmtNum(round1(value))}</text>`).join("");
  const yGrid=yTickValues.map(value=>`<line x1="${left}" x2="${width-right}" y1="${y(value).toFixed(1)}" y2="${y(value).toFixed(1)}" class="visual-y-grid"/>`).join("");
  return `<figure class="visual-chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}"><desc>实线只连接已收到且同口径的数据；空值断线，真实零落轴。纵轴标注零线、中值和最大值。</desc>${yGrid}<line x1="${left}" x2="${width-right}" y1="${height-bottom}" y2="${height-bottom}" class="visual-axis"/>${yTicks}${ticks}${lines}</svg><figcaption>${labels}<small>单位分列，人数与次数不相加；空值断线，真实零落轴；空心点表示覆盖不完整。移动平均仅使用连续有效日，缺失不插值。</small></figcaption></figure>`;
}
export function renderComposition(segments:Segment[]){
  const total=segments.reduce((sum,row)=>sum+row.value,0);
  let start=0;
  const parts=total?segments.map((row,i)=>{
    const end=start+row.value/total*100;
    const color=["var(--ok)","var(--warn)","var(--bad)"][i%3];
    const bit=`${color} ${start}% ${i===segments.length-1?100:end}%`;
    start=end;
    return bit;
  }).join(","):"var(--border) 0% 100%";
  const legend=segments.map(row=>`<button type="button" class="visual-segment" aria-label="查看${esc(row.label)}明细">${esc(row.label)} <strong>${fmtNum(row.value)}</strong><em>${row.percent}%</em></button>`).join("");
  return `<div class="visual-donut-wrap"><div class="visual-donut" style="background:conic-gradient(${parts})" role="img" aria-label="构成总计 ${total}"><span>总数 ${fmtNum(total)}</span></div><div class="visual-donut-legend">${legend}</div></div>`;
}
function renderRanking(rows:RankRow[],day:string,unit:"人数"|"次数"="次数"){
  if(!rows.length)return `<div class="visual-empty"><strong>暂无同口径排名</strong><p>未收到可比较的完整数据。先看覆盖矩阵，不用示例数据填补。</p></div>`;
  const total=rows.reduce((sum,row)=>sum+row.value,0);
  const body=rows.map(row=>`<a class="visual-rank-row" href="#visual-evidence-${encodeURIComponent(row.store)}" aria-label="钻取 ${esc(row.store)} 明细"><span>${esc(row.store)} · ${fmtNum(row.value)}</span><i style="width:${row.ratio}%"></i><em>相对首位 ${row.ratio}% · ${row.channels} 个渠道</em></a>`).join("");
  const head=unit==="次数"
    ?`合计 ${fmtNum(total)} 次 · ${esc(day)} · 平台上报次数，不去重、不推算人数`
    :`平台上报人数 · ${esc(day)} · 不跨平台相加，不代表唯一顾客`;
  return `<div class="visual-ranking" id="visual-ranking"><div class="visual-rank-total">${head}</div>${body}</div>`;
}
function renderPlatformFacets(facets:PlatformFacet[],unit:"人数"|"次数"){
  const usable=facets.filter(facet=>facet.rows.length);
  if(!usable.length)return `<div class="visual-empty"><strong>暂无平台分面</strong><p>未收到可比较的同口径数据。人数不会跨平台相加。</p></div>`;
  const body=usable.map(facet=>`<section class="visual-facet"><h5>${esc(facet.platform)}分面</h5>${facet.rows.map(row=>`<a class="visual-rank-row" href="#visual-evidence-${encodeURIComponent(row.store)}" aria-label="钻取 ${esc(row.store)} 明细"><span>${esc(row.store)} · ${fmtNum(row.value)}</span><i style="width:${row.ratio}%"></i><em>相对首位 ${row.ratio}% · 同一平台同轴</em></a>`).join("")}</section>`).join("");
  return `<div class="visual-facets" id="visual-ranking"><p class="visual-facet-note">${unit==="人数"?"人数按平台分列，不跨平台相加，也不代表唯一顾客。":"次数按平台分列，仅作同单位对照。"}</p>${body}</div>`;
}

type HeatCell={state:string;className:string;texture:string;reason:string};
type CoverageChannelRow=OperationsVisualModel["coverage"][number]["rows"][number];
function heatCellFor(row:CoverageChannelRow|undefined,metric:Metric|undefined,configured:boolean):HeatCell{
  if(!configured)return {state:"未接入",className:"offline",texture:"⊘",reason:"该平台未登记为当前采集渠道"};
  if(!row)return {state:"无数据",className:"empty",texture:"×",reason:"没有该日任何回执"};
  if(row.status==="完整"){
    if(metric&&[metric.views,metric.saves,metric.comments].every(value=>value===0))return {state:"零值",className:"zero",texture:"0",reason:"三项指标均为真实零"};
    return {state:"完整",className:"ok",texture:"●",reason:"门店日汇总完整"};
  }
  if(row.status==="部分")return {state:"部分",className:"partial",texture:"◐",reason:row.reason||"部分指标缺失"};
  if(/未授权/.test(row.reason))return {state:"权限不足",className:"denied",texture:"!",reason:row.reason};
  if(/暂无数据/.test(row.reason))return {state:"无数据",className:"empty",texture:"×",reason:row.reason};
  return {state:"缺报",className:"missing",texture:"—",reason:row.reason||"未收到门店日汇总"};
}
function renderCoverageHeatmap(coverage:OperationsVisualModel["coverage"],metricRows:Metric[],inScope:(row:{store:string;platform:string})=>boolean){
  const days=coverage.map(row=>row.day).reverse();
  const byKey=new Map<string,CoverageChannelRow>();
  const configured=new Set<string>();
  const storeNames=new Set<string>();
  for(const day of coverage)for(const row of day.rows){
    if(!inScope(row))continue;
    const channelKey=row.store+" / "+row.platform;
    configured.add(channelKey);
    storeNames.add(row.store);
    byKey.set(row.day+"|"+channelKey,row);
  }
  const channels=[...configured].sort((a,b)=>a.localeCompare(b,"zh-Hans-CN"));
  for(const store of storeNames)for(const platform of merchantPlatforms){
    const channelKey=store+" / "+platform;
    if(!configured.has(channelKey)&&inScope({store,platform}))channels.push(channelKey);
  }
  channels.sort((a,b)=>a.localeCompare(b,"zh-Hans-CN"));
  if(!days.length||!channels.length)return null;
  const head=days.map(day=>`<th scope="col">${esc(day.slice(5))}</th>`).join("");
  const drillItems:string[]=[];
  const metricByCell=new Map(metricRows.map(item=>[item.day+"|"+item.store+" / "+item.platform,item]));
  const body=channels.map(channel=>{
    const cells=days.map(day=>{
      const row=byKey.get(day+"|"+channel);
      const metric=metricByCell.get(day+"|"+channel);
      const cell=heatCellFor(row,metric,configured.has(channel));
      const label=channel+" "+day+" "+cell.state+"："+cell.reason;
      const abnormal=!["完整","零值"].includes(cell.state);
      if(abnormal){
        const anchor=`visual-cell-${encodeURIComponent(channel+"-"+day)}`;
        const evidence=[
          metric?`指标来源 ${metric.source} · 取数 ${metric.captured} · ${metric.definition}`:"",
          row?.source?`回执来源 ${row.source} · 取数 ${row.captured??"未记录"}`:"",
          row?.gapSource?`缺口凭证 ${row.gapSource}`:"",
          row?.lastSuccess?`最近完整取数 ${row.lastSuccess}`:"",
        ].filter(Boolean).join("；")||"暂无更细原始回执，保留当前状态与原因";
        drillItems.push(`<li id="${anchor}"><b>${esc(channel)} · ${esc(day)} · ${esc(cell.state)}</b><span>${esc(cell.reason)}</span><small>${esc(evidence)}</small><a href="#visual-heatmap">返回覆盖热力矩阵</a></li>`);
        return `<td><a href="#${anchor}" role="button" class="visual-cell is-${cell.className}" data-state="${esc(cell.state)}" aria-label="钻取 ${esc(label)}" title="${esc(label)}">${cell.texture}</a></td>`;
      }
      return `<td><button type="button" class="visual-cell is-${cell.className}" data-state="${esc(cell.state)}" aria-label="${esc(label)}" title="${esc(label)}">${cell.texture}</button></td>`;
    }).join("");
    return `<tr><th scope="row">${esc(channel)}</th>${cells}</tr>`;
  }).join("");
  const legend=["完整 ●","零值 0","部分 ◐","缺报 —","无数据 ×","未接入 ⊘","权限不足 !"].map(item=>`<li>${item}</li>`).join("");
  const drills=drillItems.length?`<details class="visual-cell-drills" open><summary>异常日期证据 ${drillItems.length} 项</summary><ul>${drillItems.join("")}</ul></details>`:"";
  return {
    section:`<section class="visual-heatmap" id="visual-heatmap"><h4>覆盖热力矩阵</h4><p>按门店、平台和日期定位缺口；符号与文字状态并用，不依赖颜色。零值是明确收到的 0，不是缺数。</p><ul class="visual-heat-legend">${legend}</ul><div class="visual-heatmap-scroll"><table><thead><tr><th scope="col">渠道</th>${head}</tr></thead><tbody>${body}</tbody></table></div></section>`,
    drills:drills?`<section class="visual-heat-evidence"><h4>热力异常证据</h4>${drills}</section>`:"",
  };
}
function renderCoverage(channels:OperationsVisualModel["summary"]["channels"]){
  const rows=channels.map(row=>`<li class="is-${row.status==="完整"?"ok":row.status==="部分"?"warn":"bad"}"><strong>${esc(row.store+" / "+row.platform)}</strong><span>${esc(row.status)}</span><small>${esc((row.owner?row.owner+" · ":"")+(row.reason||"门店日汇总已在有效时间窗内"))}</small></li>`).join("");
  return `<details class="visual-evidence" open><summary>覆盖矩阵与证据</summary><ul class="visual-coverage">${rows}</ul></details>`;
}
function renderTenMerchantPaths(model:OperationsVisualModel,inScope:(row:{store:string;platform:string})=>boolean){
  const today=model.tenCoverage?.[0];
  if(!today)return "";
  const rows=today.rows.filter(inScope).map(row=>{
    const hq=row.store==="PARTYKING"?"总部合并名":(PARTY_BRANCHES as readonly string[]).includes(row.store)?"分店":"地点";
    const social=isSocialPlatform(row.platform)?"社媒":"商家";
    return `<li class="is-${row.status==="完整"?"ok":row.status==="部分"?"warn":"bad"}"><strong>${esc(row.store+" / "+row.platform)}</strong><span>${esc(row.status)}</span><small>${esc(hq+" · "+social+" · 执行 "+(row.owner||"未安排")+" · "+(row.reason||"已收"))} · 来源 ${esc(row.source||row.gapSource||"未注明")}</small></li>`;
  }).join("");
  const expected=merchantTenPaths.length;
  return `<section class="visual-ten-paths"><h4>十条商家路径 · 分店与总部、抖音与来客分开</h4><p class="visual-note">应核 ${expected} 条商家路径；PARTYKING 总部合并不替代星悦里/钜潮荟；抖音社媒不计入来客。缺项保持缺报，不填 0。当日 ${esc(today.day)} · 完整 ${today.complete} / ${today.total}。</p><ul class="visual-coverage">${rows}</ul></section>`;
}
function shownMetric(value:number|null){return value===null?"缺失（非0）":fmtNum(value);}
function renderFunnelTrace(model:OperationsVisualModel,inScope:(row:{store:string;platform:string})=>boolean){
  const rows=(model.funnelTrace??[]).filter(row=>inScope({store:row.location,platform:row.platform}));
  if(!rows.length)return `<section class="visual-funnel-trace"><h4>入口图曝光访问 · 访问支付分母 · 退款核销批次</h4><p class="visual-note">当前筛选下没有商品或投放回执。退款批次未接入，不填零。缺访问分母不算支付率。</p></section>`;
  const body=rows.map(row=>{
    const rate=row.visitPay.rate===null?row.visitPay.reason:(row.visitPay.rate*100).toFixed(1)+"%";
    return `<li><b>${esc(row.location+" / "+row.platform+" · "+row.account+" · "+row.day)}</b><span>曝光 ${shownMetric(row.exposure)} · 访问 ${shownMetric(row.visits)} · 支付/下单 ${shownMetric(row.pays)} · 核销 ${shownMetric(row.writeoff)} · 访问支付 ${esc(rate)}</span><small>${esc(row.refundNote)} · 来源 ${esc(row.source)}</small></li>`;
  }).join("");
  return `<section class="visual-funnel-trace"><h4>入口图曝光访问 · 访问支付分母 · 退款核销批次</h4><p class="visual-note">访问为支付分母；缺项或分母为零不算率。核销按批次追溯来源；退款列未接入，不填零。</p><ul>${body}</ul></section>`;
}
function renderAttention(attention:OperationsVisualModel["attention"]){
  if(!attention.length)return `<div class="visual-attention"><strong>当前无新增待补渠道</strong><p>仍需按原回执复核口径，不自动外发。</p></div>`;
  return `<div class="visual-attention"><strong>需要注意</strong><ul>${attention.map(item=>`<li><b>${esc(item.channel)}</b><span>${esc(item.status)} · ${esc(item.reason)}</span><small>下一步：${esc(item.action)}</small></li>`).join("")}</ul></div>`;
}
function renderPostScatter(platform:string,groups:OperationsVisualModel["postPerformance"]["groups"]){
  const width=300,height=170,left=34,right=14,top=14,bottom=30;
  const maxViews=Math.max(1,...groups.map(row=>row.views));
  const maxRate=Math.max(1,...groups.map(row=>row.rate??0));
  const rates=groups.map(row=>row.rate).filter((v):v is number=>v!==null).sort((a,b)=>a-b);
  const q1=rates.length?rates[Math.floor((rates.length-1)*.25)]:0;
  const q3=rates.length?rates[Math.floor((rates.length-1)*.75)]:0;
  const upper=rates.length>=4?q3+(q3-q1)*1.5:Infinity;
  const dots=groups.map(row=>{
    const rate=row.rate??0;
    const x=left+(width-left-right)*(row.views/maxViews);
    const y=top+(height-top-bottom)*(1-rate/maxRate);
    const outlier=row.rate!==null&&row.rate>upper;
    return `<circle class="${outlier?"is-outlier":""}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4"><title>${esc(row.post)} · 曝光 ${fmtNum(row.views)} 次 · 收藏率 ${row.rate===null?"口径不足":fmtNum(row.rate)+"%"}${outlier?" · 候选异常值":""}</title></circle>`;
  }).join("");
  const outlierCount=groups.filter(row=>row.rate!==null&&row.rate>upper).length;
  const axisLabels=`<text x="${width-right}" y="${height-8}" text-anchor="end" class="visual-post-axis">曝光 ${fmtNum(maxViews)} 次上限</text><text x="${left+4}" y="10" class="visual-post-axis">收藏率 ${fmtNum(round1(maxRate))}% 上限</text>`;
  return `<figure class="visual-post-scatter"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(platform)}作品曝光收藏散点"><line x1="${left}" x2="${width-right}" y1="${height-bottom}" y2="${height-bottom}"/><line x1="${left}" x2="${left}" y1="${top}" y2="${height-bottom}"/>${dots}${axisLabels}</svg><figcaption>${esc(platform)} · 样本量 ${groups.length} · 内容类型未接入，不推断视频或图文；候选异常值 ${outlierCount} 个</figcaption></figure>`;
}
function renderPosts(post:OperationsVisualModel["postPerformance"]){
  if(!post.groups.length)return "";
  const platforms=[...new Set(post.groups.map(row=>row.platform))].sort((a,b)=>a.localeCompare(b,"zh-Hans-CN"));
  const charts=platforms.map(platform=>renderPostScatter(platform,post.groups.filter(row=>row.platform===platform))).join("");
  const rows=post.groups.map(row=>`<li><b>${esc(row.post)}</b><span>${esc(row.platform)} · 曝光 ${fmtNum(row.views)} 次 · 收藏 ${fmtNum(row.saves)} 次</span><strong>${row.rate===null?"口径不足":fmtNum(row.rate)+"%"}</strong></li>`).join("");
  return `<section class="visual-posts"><h4>作品表现与收藏率</h4><p>总收藏率 ${post.totalRate===null?"口径不足":fmtNum(post.totalRate)+"%"} · 按曝光加权；人数日报不参与该比率。散点只做分布提示，不推断因果。</p><div class="visual-post-grid">${charts}</div><ul>${rows}</ul></section>`;
}

function renderDataBoundaries(records:OpsRecord[]=[]){
  const kinds=new Set(records.map(r=>r.kind));
  const items=[];
  if(!kinds.has("商品"))items.push("<li><b>漏斗节点未接入</b><span>商品、直播或转化节点没有同批可比回执，不推断用户流失或跨店转化。</span></li>");
  if(!kinds.has("评价"))items.push("<li><b>评价明细未接入</b><span>只有新增评价人数时，星级分布和问题主题不可判；不把数量当情感结论。</span></li>");
  if(!kinds.has("投放"))items.push("<li><b>投放账号归属未接入</b><span>缺少账号归属和计划回执，不展示财务字段，也不隐式改计划。</span></li>");
  if(!items.length)return "";
  return `<details class="visual-boundaries"><summary>未接入数据边界</summary><ul>${items.join("")}</ul></details>`;
}
type ProductRec=Extract<OpsRecord,{kind:"商品"}>;
const funnelNodes=["曝光","访问","详情","领券","下单","核销"];
type OpsWindow={startDay:string;endDay:string};
const inWindow=(r:{day:string},window?:OpsWindow)=>!window||(r.day>=window.startDay&&r.day<=window.endDay);
const windowNote=(excluded:number)=>excluded?`窗口外历史 ${excluded} 条未计入。`:"";
export function renderProductFunnels(records:OpsRecord[],inScope:(row:{store:string;platform:string})=>boolean,window?:OpsWindow){
  const scoped=records.filter((r):r is ProductRec=>r.kind==="商品"&&inScope(r));
  const products=scoped.filter(r=>inWindow(r,window));
  const excluded=scoped.length-products.length;
  if(!products.length&&!excluded)return "";
  const blocks=products.map(r=>{
    const cells=r.numbers.map((value,i)=>{
      const shown=value===null?`<i>—</i>`:`<b>${fmtNum(value)}</b>`;
      const rate=i?(()=>{
        const prev=r.numbers[i-1];
        if(prev===null||value===null)return `<em>跳级留空</em>`;
        if(prev===0)return `<em>分母为零不算率</em>`;
        return `<em>${(value/prev*100).toFixed(1)}%</em>`;
      })():"";
      return `<span class="visual-funnel-node"><small>${funnelNodes[i]}</small>${shown}${rate}</span>`;
    }).join("");
    return `<div class="visual-funnel-row"><h6>${esc(r.store)} / ${esc(r.platform)} · ${esc(r.id)} <small>${esc(r.unit)}口径 · ${esc(r.day)} · 同批节点，不推断流失</small></h6><div class="visual-funnel">${cells}</div></div>`;
  }).join("");
  return `<section class="visual-ops-panel"><h4>商品漏斗 · 同批可比节点</h4><p class="visual-note">仅相邻且同批有值的节点计算转化率；跳级留空，分母为零不算率；不同平台与不同门店不串成同一漏斗。${window?`只计 ${esc(window.startDay)} 至 ${esc(window.endDay)} 所选窗口内批次；`:""}${windowNote(excluded)}</p>${blocks}</section>`;
}
const themeRules:[string,RegExp][]=[
  ["等位排队",/等位|排队|等了|难约|催/],
  ["服务响应",/服务|态度|慢|漏单/],
  ["口味出品",/咸|淡|难吃|油腻|出品|不鲜|味道/],
  ["温度口感",/冷|凉|生的/],
  ["环境卫生",/卫生|异物|头发|刺鼻|噪音/],
];
export function renderReviewPanel(records:OpsRecord[],inScope:(row:{store:string;platform:string})=>boolean,window?:OpsWindow){
  const scoped=records.filter((r):r is Extract<OpsRecord,{kind:"评价"}>=>r.kind==="评价"&&inScope(r));
  const reviews=scoped.filter(r=>inWindow(r,window));
  const excluded=scoped.length-reviews.length;
  if(!reviews.length&&!excluded)return "";
  const dist=[5,4,3,2,1].map(star=>({star,count:reviews.filter(r=>r.stars===star).length}));
  const max=Math.max(1,...dist.map(row=>row.count));
  const negativeFive=reviews.filter(r=>r.stars===5&&reviewAction(r).warning).length;
  const themes=themeRules.map(([theme,re])=>({theme,count:reviews.filter(r=>re.test(r.issue)).length})).filter(row=>row.count);
  const bars=dist.map(row=>`<div class="visual-star-row"><span>${row.star} 星</span><i style="width:${Math.round(row.count/max*100)}%${row.count?"":";min-width:0"}"></i><b>${row.count}</b></div>`).join("");
  const themeBits=themes.length?themes.map(row=>`<span class="visual-theme">${esc(row.theme)} <b>${row.count}</b></span>`).join(""):"<span class=visual-theme>无命中既定主题词的评价</span>";
  return `<section class="visual-ops-panel"><h4>评价看板 · 星级分布与问题主题</h4><p class="visual-note">星级分布与主题计数分开；一评可含多个主题，多标签不互斥，主题合计不等于评价总数；数量不代表情感结论。${negativeFive?`五星含负面 ${negativeFive} 条单列。`:""}${window?`只计 ${esc(window.startDay)} 至 ${esc(window.endDay)} 所选窗口内评价；`:""}${windowNote(excluded)}</p><div class="visual-stars">${bars}</div><div class="visual-themes">${themeBits}</div></section>`;
}
const metricValueText=(value:number|null)=>value===null?"缺失（非0）":fmtNum(value);
function adPointTitle(point:AdDailyPoint){
  if(!point.present)return `${point.day}｜无投放回执；空缺不是 0`;
  const metrics=AD_METRIC_LABELS.map((label,index)=>`${label} ${metricValueText(point.values[index])}${point.partialMetricIndexes.includes(index)?"·部分下界":""}`).join("，");
  const conflict=point.conflict?"；同刻回执冲突，需人工核对":"";
  return `${point.day}｜${point.state||"状态未知"}｜计划 ${point.planCount} 个｜${metrics}${conflict}`;
}
function renderAdDailyCells(series:AdDailySeries){
  const bits=[];let month="";
  for(const point of series.points){
    const next=point.day.slice(0,7);
    if(next!==month){month=next;bits.push(`<em class="visual-ad-month">${esc(month)}</em>`);}
    const mark=!point.present?"·":point.states.includes("未知")?"?":point.states.includes("在投")?"●":point.states.includes("暂停")?"◐":"○";
    bits.push(`<span class="visual-ad-day${point.missing?" visual-ad-missing":""}${point.partial?" visual-ad-partial":""}" title="${esc(adPointTitle(point))}">${mark}</span>`);
  }
  return bits.join("");
}
export function renderAdActivity(records:OpsRecord[],inScope:(row:{store:string;platform:string})=>boolean,today:string,dailySeries?:AdDailySeries[]){
  const all=dailySeries??buildAdDailySeries(records,today);
  const grouped=all.filter(series=>series.stores.some(store=>inScope({store,platform:series.platform})));
  if(!grouped.length)return "";
  const since=grouped[0]?.since??adWindow(today);
  const span=Math.max(1,Date.parse(today)-Date.parse(since));
  const states=new Map<string,number>();
  const rows=grouped.map(g=>{
    const latest=[...g.points].reverse().find(point=>point.present);
    const state=latest?.state||"无日度回执";
    states.set(state,(states.get(state)??0)+1);
    const windowState=g.windowState;
    const pos=windowState==="inside"?Math.min(100,Math.round((Date.parse(g.latestActive)-Date.parse(since))/span*100)):0;
    const band=windowState==="inside"?`<i style="left:${pos}%"></i>`:windowState==="future"?`<em class="visual-ad-out">超出截止日</em>`:windowState==="unknown"?`<em class="visual-ad-out">窗口未定位</em>`:`<em class="visual-ad-out">窗口外</em>`;
    const perf=latest?`曝光 ${metricValueText(latest.values[0])} · 点击 ${metricValueText(latest.values[1])}`:"无近四月日度回执";
    const outside=g.outsideRows||g.futureRows?` · 窗口外 ${g.outsideRows} / 未来 ${g.futureRows} 条单列`:"";
    const todos=g.todos.length?`<ul class="visual-ad-todos" role="list" aria-label="异常待办">${g.todos.map(item=>`<li>${esc(item)}</li>`).join("")}</ul>`:"";
    const boundaries=g.boundaries.length?`<p class="visual-note">${esc(g.boundaries.join("；"))}</p>`:"";
    return `<div class="visual-ad-row"><span class="visual-ad-label">${esc(g.storeLabel)} / ${esc(g.platform)} · ${esc(g.account)} <em>${esc(g.product)}</em>${g.verified?"":' <em class="visual-ad-unverified">归属待核</em>'}</span><span class="visual-ad-track">${band}</span><small>${esc(state)} · 最近活跃 ${esc(g.latestActive||"未知")} · ${perf} · 日度 ${g.observedDays}/${g.points.length}${outside}</small><details class="visual-ad-daily"><summary>近四月日度网格 · 缺失保持空值不填 0 · 异常待办 ${g.todos.length}</summary><div class="visual-ad-grid">${renderAdDailyCells(g)}</div>${todos}${boundaries}</details></div>`;
  }).join("");
  const dist=[...states.entries()].map(([state,count])=>`${esc(state)} ${count}`).join(" · ");
  return `<section class="visual-ops-panel"><h4>投放日度 · 本地推/推广通近四个月分账号网格</h4><p class="visual-note">窗口 ${esc(since)} 至 ${esc(today)} 含上下界。同一平台同一账号为一行；PARTYKING 共享账号只按账号合计展示，不分摊、不复制到单店；同计划同日重复证据去重，不同计划同日才汇总。日度缺失保持空值，不填 0；归属待核、状态未知、回执冲突形成待办；不显示财务字段；只列日度事实，不替代运营记录异常诊断；不做投放建议，不自动调整、消费或发布。状态分布：${dist}</p>${rows}</section>`;
}
function livePointTitle(point:LiveDailyPoint){
  if(!point.present)return `${point.day}｜无直播回执；空缺不是 0`;
  return `${point.day}｜`+point.sessions.map(session=>{
    const metrics=LIVE_METRIC_LABELS.map((label,index)=>`${label} ${metricValueText(session.numbers[index])}`).join("，");
    return `${session.id}｜${session.state}｜${metrics}${session.conflict?"｜同刻回执冲突":""}`;
  }).join("；");
}
function renderLiveDailyCells(series:LiveDailySeries){
  const bits=[];let month="";
  for(const point of series.points){
    const next=point.day.slice(0,7);
    if(next!==month){month=next;bits.push(`<em class="visual-ad-month">${esc(month)}</em>`);}
    const mark=!point.present?"·":point.sessions.some(session=>session.state==="开播")?"●":point.sessions.some(session=>session.state==="未知")?"?":"○";
    bits.push(`<span class="visual-ad-day${point.missing?" visual-ad-missing":""}" title="${esc(livePointTitle(point))}">${mark}</span>`);
  }
  return bits.join("");
}
export function renderLiveDaily(records:OpsRecord[],inScope:(row:{store:string;platform:string})=>boolean,today:string,dailySeries?:LiveDailySeries[]){
  const all=dailySeries??buildLiveDailySeries(records,today);
  const grouped=all.filter(series=>inScope({store:series.store,platform:series.platform}));
  if(!grouped.length)return "";
  const since=grouped[0]?.since??adWindow(today);
  const rows=grouped.map(series=>{
    const todos=series.todos.length?`<ul class="visual-ad-todos" role="list" aria-label="直播异常待办">${series.todos.map(item=>`<li>${esc(item)}</li>`).join("")}</ul>`:"";
    const outside=series.outsideRows||series.futureRows?` · 窗口外 ${series.outsideRows} / 未来 ${series.futureRows} 条单列`:"";
    return `<div class="visual-ad-row"><span class="visual-ad-label">${esc(series.store)} / ${esc(series.platform)} · 直播场次</span><small>日度 ${series.observedDays}/${series.points.length} · 未知状态 ${series.unknownStateDays} 天 · 指标缺口 ${series.metricGapDays} 天${outside}</small><details class="visual-ad-daily"><summary>近四月直播日度网格 · 逐场事实不合计 · 异常待办 ${series.todos.length}</summary><div class="visual-ad-grid">${renderLiveDailyCells(series)}</div>${todos}</details></div>`;
  }).join("");
  return `<section class="visual-ops-panel"><h4>直播日度 · 近四个月逐场事实网格</h4><p class="visual-note">窗口 ${esc(since)} 至 ${esc(today)}。直播按门店/平台/场次逐日列原始事实，不合计平均停留，不把无回执日当未开播；缺失保持空值，不填 0；未知或冲突形成待办；不自动消费或发布。</p>${rows}</section>`;
}
export function latestValues(series:TrendSeries[]){
  return series.map(item=>{
    const valued=item.points.filter(p=>p.value!==null);
    const point=valued.at(-1);
    const prior=point?valued.at(-2):undefined;
    const bits=[esc(item.label),point&&point.value!==null?fmtNum(point.value)+" "+item.unit+" · "+esc(point.day):"暂无"];
    const idxLast=point?item.points.indexOf(point):-1;
    const idxPrior=prior?item.points.indexOf(prior):-1;
    const breakBetween=idxLast>=0&&idxPrior>=0&&item.points.slice(idxPrior+1,idxLast+1).some(p=>p.breakBefore);
    if(point?.breakBefore||breakBetween)bits.push("渠道断点，暂停环比");
    else if(point&&prior&&point.value!==null&&prior.value!==null){
      const diff=point.value-prior.value;
      bits.push("较前一可比日 "+(diff>0?"+":diff<0?"-":"±")+fmtNum(Math.abs(diff))+" "+item.unit);
    }
    if(point?.realZero)bits.push("真实零");
    if(point?.note)bits.push(esc(point.note));
    return `<li>${bits.join(" · ")}</li>`;
  }).join("");
}

const shiftDay=(day:string,offset:number)=>new Date(Date.parse(day)+offset*86400000).toISOString().slice(0,10);
function markChannelBreaks(series:TrendSeries[],versions:OperationsVisualModel["channelVersions"],family:"counts"|"people"):TrendSeries[]{
  const changed=new Set(versions.filter(row=>family==="people"?row.peopleChanged:row.countChanged).map(row=>row.day));
  if(!changed.size)return series;
  return series.map(item=>({...item,points:item.points.map(point=>{
    if(!changed.has(point.day))return point;
    const note=[point.note,"渠道口径变化，不与前一交易日直接相连"].filter(Boolean).join("；");
    return {...point,breakBefore:true,note};
  })}));
}
function movingAverageSeries(item:TrendSeries,window=3):TrendSeries{
  return {...item,key:item.key+"-ma3",label:"3日移动平均 · "+item.label,lineStyle:"dotted",points:item.points.map((point,i)=>{
    const slice=item.points.slice(Math.max(0,i-window+1),i+1);
    const usable=slice.length===window&&slice.every(p=>p.value!==null)&&!slice.some(p=>p.breakBefore);
    if(!usable)return {...point,value:null,missing:true,realZero:false,note:"移动平均窗口不足或含缺失",covered:0,expected:0};
    const value=round1(slice.reduce((sum,p)=>sum+(p.value??0),0)/window);
    return {...point,value,missing:false,realZero:value===0,note:"3日移动平均，使用"+slice[0].day+"至"+point.day+"连续有效值",covered:0,expected:0};
  })};
}
function addTrendComparisons(active:TrendSeries[],days:string[],buildPrevious:(previousDays:string[])=>TrendSeries[]):TrendSeries[]{
  if(!active.length||!days.length)return active;
  const previousDays=days.map(day=>shiftDay(day,-days.length));
  const previous=buildPrevious(previousDays);
  return active.flatMap(item=>{
    const match=previous.find(series=>series.label===item.label);
    const prior:TrendSeries={...item,key:item.key+"-previous",label:"上期同口径 · "+item.label,lineStyle:"dashed",points:item.points.map((point,i)=>{
      const value=match?.points[i]?.value??null;
      return {...point,value,missing:value===null,realZero:value===0,note:"对应上期 "+(previousDays[i]??""),covered:0,expected:0};
    })};
    return [item,prior,movingAverageSeries(item)];
  });
}
const rawTrendSeries=(series:TrendSeries[])=>series.filter(item=>!item.key.endsWith("-previous")&&!item.key.endsWith("-ma3"));
function observedDays(series:TrendSeries[]){
  const days=new Set<string>();
  for(const item of series)for(const point of item.points)if(point.value!==null)days.add(point.day);
  return days;
}
function trendFamily(series:TrendSeries[],title:string,family:string){
  const raw=rawTrendSeries(series);
  const observed=observedDays(raw).size;
  if(observed>=2)return `${lineChart(series,title)}<ul class="visual-latest">${latestValues(raw)}</ul>`;
  const state=observed===1?`${family}仅 1 个可比业务日`:`${family}口径暂无有效数值`;
  const action=observed===1?"不用单点冒充趋势；先列当日已收值并继续补覆盖。":"空值不当零，也不用示例数据填补。";
  return `<div class="visual-family-empty"><p><strong>${esc(state)}</strong>${esc(action)}</p></div><ul class="visual-latest">${latestValues(raw)}</ul>`;
}
export function renderOperationsVisual(model:OperationsVisualModel,options:VisualOptions={}){
  const store=options.store??"",platform=options.platform??"",requestedMetric=options.metric??"views";
  const metricDef=visualMetricDefs.find(item=>item.key===requestedMetric)??visualMetricDefs[0];
  const metricKey=metricDef.key;
  const metricLabel=metricDef.label;
  const narrow=(options.width??1200)<560;
  const theme=options.theme??"light";
  const inScope=(row:{store:string;platform:string})=>(!store||row.store===store)&&(!platform||row.platform===platform);
  const channels=model.summary.channels.filter(inScope);
  const complete=channels.filter(row=>row.status==="完整").length;
  const partial=channels.filter(row=>row.status==="部分").length;
  const missing=channels.filter(row=>row.status==="缺报").length;
  const scopedSegments=compositionSegments([
    {label:"完整",value:complete},{label:"部分",value:partial},{label:"缺报",value:missing},
  ]);
  const metricRows=model.metricRows.filter(inScope);
  const peopleRows=model.peopleRows.filter(inScope);
  const scopedPeopleHistory=model.peopleHistory.map(day=>({...day,entries:day.entries.filter(inScope)}));
  const peopleEntries=scopedPeopleHistory[0]?.entries??[];
  const expectedByDay=new Map(model.coverage.map(day=>[day.day,day.rows.filter(inScope).length]));
  const countTrend=countSeries(metricRows,model.days,expectedByDay);
  const ranking=metricDef.family==="counts"
    ?rankStores(metricRows,model.day,metricKey as CountKey)
    :platform?rankPeople(peopleRows,model.day,metricKey as PeopleKey,platform):[];
  const platformFacets=metricDef.family==="people"?peoplePlatformFacets(peopleRows,model.day,metricKey as PeopleKey):[];
  const scopedAttention=model.attention.filter(item=>{
    const [itemStore,itemPlatform]=item.channel.split(" / ");
    return (!store||itemStore===store)&&(!platform||itemPlatform===platform);
  });
  const scopedPosts=postPerformance(model.allMetricRows.filter(inScope));
  const collection=model.collectionNote?`<p class="visual-collection">采集层零新增：${esc(model.collectionNote)}。零新增只说明本轮没有新增有效回传，不代表实际经营结果为零。</p>`:"";
  const breakIndex=model.channelVersions.findIndex(row=>row.changed);
  const versionNotice=breakIndex>0?(()=>{
    const before=model.channelVersions[breakIndex-1],after=model.channelVersions[breakIndex];
    return `<p class="visual-version-break"><strong>渠道口径断点：</strong>${esc(before.day)}：人数 ${before.peopleTotal} 渠道、次数 ${before.countTotal} 渠道 → ${esc(after.day)}：人数 ${after.peopleTotal} 渠道、次数 ${after.countTotal} 渠道。断点两侧不做直接环比；上期虚线仅作同口径线索，仍需按当日分母复核。</p>`;
  })():"";
  const cutoff=new Date(model.generatedAt+8*3600000).toISOString().slice(0,16).replace("T"," ")+" 北京时间";
  const nextStep=scopedAttention[0]?.action??"复核原始回执后再看经营变化";
  const allPeopleTotal=model.peopleDays[0]?.total??0;
  const peopleComplete=peopleEntries.filter(row=>row.status==="完整").length;
  const peopleTotal=peopleEntries.length;
  const peopleIncomplete=peopleTotal-peopleComplete;
  const countIncomplete=channels.length-complete;
  const mode=`全量分母：次数日报 ${model.summary.total} 渠道 · 人数日报 ${allPeopleTotal} 渠道`;
  const storeOptions=model.filters.stores.map(name=>`<option value="${esc(name)}"${selected(store,name)}>${esc(name)}</option>`).join("");
  const platformOptions=model.filters.platforms.map(name=>`<option value="${esc(name)}"${selected(platform,name)}>${esc(name)}</option>`).join("");
  const metricOptions=model.filters.metrics.map(item=>`<option value="${esc(item.key)}"${selected(metricKey,item.key)}>${esc(item.label)}</option>`).join("");
  const windowMode=model.window.custom?"custom":String(model.window.days);
  const windowOptions=[["1","昨天"],["7","近七日"],["30","近三十日"],["custom","自定义区间"]].map(([value,label])=>`<option value="${value}"${selected(windowMode,value)}>${label}</option>`).join("");
  const identityOf=(row?:PeopleReport)=>row?row.identity==="verified"?"环境复核":"未核身份":"";
  const peopleStrip=peopleEntries.map(entry=>`<li class="is-${entry.status==="完整"?"ok":entry.status==="部分"?"warn":"bad"}"><b>${esc(entry.store)}</b><span>${esc(entry.platform)}</span><em>${esc(entry.status)}</em>${entry.row?`<small class="visual-identity-${entry.row.identity==="verified"?"ok":"unverified"}">${identityOf(entry.row)}</small>`:""}</li>`).join("");
  const identityCounts={verified:peopleEntries.filter(e=>e.row?.identity==="verified").length,unverified:peopleEntries.filter(e=>e.row&&e.row.identity!=="verified").length};
  const identityLine=identityCounts.verified+identityCounts.unverified?`<p class="visual-identity" role="status">人数日报数据身份：环境复核 ${identityCounts.verified} 个渠道 · 未核身份 ${identityCounts.unverified} 个渠道（旧旁聊回执无环境归属，不计入已核）</p>`:"";
  const activeEvidenceRows=metricDef.family==="counts"
    ?metricRows.filter(item=>item.day===model.day&&item[metricKey as CountKey]!==null)
    :peopleRows.filter(item=>item.day===model.day&&item[metricKey as PeopleKey]!==null);
  const drillStores=[...new Set(activeEvidenceRows.map(row=>row.store))].sort((a,b)=>a.localeCompare(b,"zh-Hans-CN"));
  const evidence=drillStores.map(storeName=>{
    if(metricDef.family==="counts"){
      const detailRows=metricRows.filter(item=>item.day===model.day&&item.store===storeName);
      const detail=detailRows.map(item=>{
        const value=item[metricKey as CountKey];
        return `<li><b>${esc(item.store+" / "+item.platform)}</b><span>${esc(metricLabel)} ${value===null?"缺失":fmtNum(value)+" 次"} · ${esc(item.coverage)} · ${esc(item.definition)} · 来源 ${esc(item.source)} · 取数 ${esc(item.captured)}</span></li>`;
      }).join("");
      const total=detailRows.reduce((sum,item)=>sum+(item[metricKey as CountKey]??0),0);
      return `<div class="visual-drill" id="visual-evidence-${encodeURIComponent(storeName)}"><h5>${esc(storeName)}明细</h5><a href="#visual-ranking" class="visual-return">返回门店比较</a><p>${esc(model.day)} · ${detailRows.length} 个渠道 · ${esc(metricLabel)}合计 ${fmtNum(total)} 次。该合计是平台上报次数相加，不去重、不推算人数。</p><ul>${detail}</ul></div>`;
    }
    const detailRows=peopleRows.filter(item=>item.day===model.day&&item.store===storeName);
    const detail=detailRows.map(item=>{
      const value=item[metricKey as PeopleKey];
      return `<li><b>${esc(item.store+" / "+item.platform)}</b><span>${esc(metricLabel)} ${value===null?"缺失":fmtNum(value)+" 人"} · 来源 ${esc(item.source)} · 取数 ${esc(item.captured)}</span></li>`;
    }).join("");
    return `<div class="visual-drill" id="visual-evidence-${encodeURIComponent(storeName)}"><h5>${esc(storeName)}明细</h5><a href="#visual-ranking" class="visual-return">返回门店比较</a><p>${esc(model.day)} · ${detailRows.length} 个平台分面 · 人数只按平台回读，不跨平台相加。</p><ul>${detail}</ul></div>`;
  }).join("");
  const evidenceLines=scopedAttention.slice(0,3).map(item=>item.channel+"："+item.status+"，"+item.reason+"；下一步 "+item.action).join("\n")||"当前覆盖完整，仍需人工复核原始回执。";
  const roles=rosterLines(options.roster);
  const actionEvidence=[
    "门店范围："+(store||"全部门店"),
    "平台范围："+(platform||(metricDef.family==="people"?"全部平台，人数仅分面":"全部平台")),
    "指标口径："+metricLabel+"（"+metricDef.unit+"）",
    "观察期："+model.window.startDay+" 至 "+model.window.endDay+"，下一业务日复核",
    roles.executor,
    roles.summary??"",
    roles.executors??"",
    roles.reviewer,
    "证据："+evidenceLines,
  ].join("\n");
  const windowLabel=model.days.length===1?"单日":model.days.length===7?"七日":model.days.length+"日";
  const rawActiveTrend=markChannelBreaks(metricDef.family==="people"
    ?peopleMetricSeries(peopleRows,model.days,metricKey as PeopleKey,metricLabel,scopedPeopleHistory)
    :countTrend.filter(item=>item.key===metricKey),model.channelVersions,metricDef.family);
  const sampleCount=observedDays(rawActiveTrend).size;
  const activeTrend=addTrendComparisons(rawActiveTrend,model.days,previousDays=>metricDef.family==="people"
    ?peopleMetricSeries(peopleRows,previousDays,metricKey as PeopleKey,metricLabel,scopedPeopleHistory)
    :countSeries(metricRows,previousDays).filter(item=>item.key===metricKey));
  const trendBlock=`<h4>${windowLabel}趋势 · ${metricDef.unit}口径</h4>${trendFamily(activeTrend,windowLabel+metricDef.unit+"趋势",metricDef.unit)}<p class="visual-note">当前主图只画所选指标；人数与次数是两个单位，不跨口径相加。补采沿用会标注原因，不能当作当日新事实。</p>`;
  const comparisonBlock=metricDef.family==="people"&&!platform
    ?renderPlatformFacets(platformFacets,metricDef.unit)
    :renderRanking(ranking,model.day,metricDef.unit);
  const comparableRows=metricDef.family==="people"
    ?peopleRows.filter(row=>row.day===model.day&&row[metricKey as PeopleKey]!==null&&(!platform||row.platform===platform)).length
    :ranking.length;
  const singleState=sampleCount===1?`<p class="visual-single-state"><strong>${metricDef.unit}仅 1 个可比业务日</strong>；只列当前值，不连线伪装趋势。</p>`:"";
  const singleBlock=`<h4>单日同口径对比 · ${esc(metricLabel)}</h4>${comparisonBlock}<div class="visual-single-values"><h5>当日已收数值</h5><ul class="visual-latest">${latestValues(rawActiveTrend)}</ul>${singleState}</div><p class="visual-note">只有一个可比业务日，不用单点冒充趋势；人数与次数仍分列。</p>`;
  const emptyBlock=`<div class="visual-primary-empty"><h4>样本不足，先看覆盖矩阵</h4><p>当前筛选下没有可比较的有效数值。空状态保留缺口和原因，不画假曲线，也不用示例数据填补。</p></div>`;
  const primaryBlock=sampleCount>=2?trendBlock:comparableRows?singleBlock:emptyBlock;
  const sideRanking=sampleCount>=2?`<h4>门店对比 · ${esc(metricLabel)}</h4>${comparisonBlock}`:"";
  const coverageHeatmap=renderCoverageHeatmap(model.coverage,metricRows,inScope);
  return `<section class="biz-visual" data-visual-width="${narrow?"narrow":"wide"}" data-theme="${theme}" data-perf-rows="${model.perf.metricRows}">
    <header class="visual-head"><div><small>${esc(model.day)} · ${esc(mode)} · 数据截至 ${esc(cutoff)}</small><h3>次数日报 ${complete} / ${channels.length} 个渠道完整（${countIncomplete} 个待补）；人数日报 ${peopleComplete} / ${peopleTotal} 个渠道完整（${peopleIncomplete} 个待补）</h3><p>先看覆盖，再看经营。缺口、部分口径和零新增不会被改成业绩。</p><p class="visual-next"><strong>下一步：</strong>${esc(nextStep)}</p></div>${renderComposition(scopedSegments)}</header>
    ${collection}
    ${versionNotice}
    <form data-biz-form="visualFilter" class="visual-filter"><label>门店<select name="store"><option value="">全部门店</option>${storeOptions}</select></label><label>平台<select name="platform"><option value="">全部平台</option>${platformOptions}</select></label><label>指标<select name="metric">${metricOptions}</select></label><label>时间<select name="window">${windowOptions}</select></label><label>开始<input type="date" name="from" value="${esc(model.window.startDay)}"></label><label>结束<input type="date" name="to" value="${esc(model.window.endDay)}"></label><button>应用筛选</button><small>实际覆盖 ${model.days.length} 个业务日 · ${esc(model.window.startDay)} 至 ${esc(model.window.endDay)}。只改当前视图，不重新采集。</small></form>
    <p class="visual-people-caption">人数日报渠道状态（不是次数覆盖）</p>${identityLine}<ul class="visual-people-roster" aria-label="人数渠道分列">${peopleStrip}</ul>
    <div class="visual-main"><div class="visual-trends">${primaryBlock}</div>
    <aside class="visual-side">${renderAttention(scopedAttention)}${sideRanking}</aside></div>
    ${coverageHeatmap?.section??""}
    ${renderPosts(scopedPosts)}
    ${renderTenMerchantPaths(model,inScope)}
    ${renderFunnelTrace(model,inScope)}
    ${renderProductFunnels(model.opsRecords,inScope,{startDay:model.window.startDay,endDay:model.window.endDay})}${renderReviewPanel(model.opsRecords,inScope,{startDay:model.window.startDay,endDay:model.window.endDay})}${renderAdActivity(model.opsRecords,inScope,model.day,model.opsDaily.ads)}${renderLiveDaily(model.opsRecords,inScope,model.day,model.opsDaily.live)}
    ${renderDataBoundaries(model.opsRecords.filter(inScope))}
    <div class="visual-actions"><button type="button" data-visual-think data-topic="经营覆盖与增长动作复核" data-evidence="${esc(actionEvidence)}">生成智库草稿</button><div class="visual-action-brief"><span>门店范围：${esc(store||"全部门店")}</span><span>指标口径：${esc(metricLabel)}（${metricDef.unit}）</span><span${roles.executorMissing?' class="visual-action-missing" role="status"':""}>${esc(roles.executor)}</span><span>${esc(roles.summary??"")}</span><span>${esc(roles.executors??"")}</span><span${roles.reviewerMissing?' class="visual-action-missing" role="status"':""}>${esc(roles.reviewer)}</span><span>观察期：${esc(model.window.startDay)} 至 ${esc(model.window.endDay)}</span></div><p>只进入已有智库与待拍板流程；点击图表不会自动派单、改派或外发。</p></div>
    ${coverageHeatmap?.drills??""}
    ${renderCoverage(channels)}
    <section class="visual-drills"><h4>钻取明细</h4>${evidence||"<p>当前筛选下没有明细。切回全部门店或先补齐缺口。</p>"}</section>
  </section>`;
}
