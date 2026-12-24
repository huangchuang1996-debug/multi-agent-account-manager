import { businessDay, dayMs, metricKey, previousDay, storeOnly, stores } from "./prism-business-collector";
import type { Ledger, Metric } from "./prism-business-data";
import { currentRecords } from "./prism-business-records";
import { partyBranches } from "./prism-business-advisor";
import { merchantOwnerLabel, merchantTenPaths } from "./prism-c24-g05-duty";

export const merchantPlatforms=["抖音来客","美团经营宝"];
export function expectedChannels(d:Ledger){
  return [...stores,...d.extraStores??[]].flatMap(store=>{
    const platforms=stores.includes(store)
      ? store==="PARTYKING"?merchantPlatforms.slice(0,1):merchantPlatforms
      : d.extraChannels?.find(c=>c.store===store)?.platforms??[];
    return platforms.map(platform=>({store,platform}));
  });
}
// 十条商家路径：分店与总部、来客与经营宝分开。历史次数日报仍走 expectedChannels 九渠道口径。
export function expectedTenChannels(d:Ledger){
  const extras=[...d.extraStores??[]].flatMap(store=>{
    const platforms=d.extraChannels?.find(c=>c.store===store)?.platforms??[];
    return platforms.map(platform=>({store,platform}));
  });
  return [...merchantTenPaths.map(p=>({store:p.location,platform:p.platform})),...extras];
}
const hasMetricValue=(m:Metric)=>m.views!==null||m.saves!==null||m.comments!==null;
// 迟到归并：同一渠道日多份取数按取数时间取最新有值版本；
// 三项指标全空的回执（未知/不适用）不覆盖已有实数，缺报不顶掉完整日报。
// 有值版本之间仍按最新取数为准，更正与零值照常生效。
function representative(rows:Metric[]){
  const valued=rows.filter(hasMetricValue);
  const pool=valued.length?valued:rows;
  return pool.reduce((a,b)=>a.captured<b.captured?b:a);
}
function latestStoreMetrics(rows:Metric[]){
  const groups=new Map<string,Metric[]>();
  for(const m of rows){
    const key=metricKey(m);
    const group=groups.get(key);
    if(group)group.push(m);else groups.set(key,[m]);
  }
  return [...groups.values()].map(representative)
    .sort((a,b)=>b.day.localeCompare(a.day)||b.captured.localeCompare(a.captured));
}
export function coverageHistory(d:Ledger,now=Date.now(),days=7,endDay=""){
  const base=expectedChannels(d);
  const metrics=latestStoreMetrics(d.metrics.filter(storeOnly));
  const gaps=new Map(currentRecords(d.records??[]).filter(r=>r.kind==="缺口")
    .map(r=>[JSON.stringify([r.store,r.platform,r.day]),r]));
  let cursor=endDay?new Date(Date.parse(endDay)+dayMs).toISOString().slice(0,10):businessDay(now);
  return Array.from({length:days},()=>{
    const day=cursor=previousDay(cursor);
    // PARTYKING 两实体分开：当日出现分店回执时，应到渠道按十渠道口径
    // 以星悦里/钜潮荟单列替换合并店行；未拆分的历史日仍按合并口径。
    const split=metrics.some(r=>r.day===day&&partyBranches.includes(r.store));
    const roster=[...new Map((split
      ? [...base.filter(c=>c.store!=="PARTYKING"),...partyBranches.map(store=>({store,platform:"抖音来客"}))]
      : base).map(c=>[c.store+"|"+c.platform,c])).values()];
    const channels=roster.map(channel=>({...channel,history:metrics.filter(r=>r.store===channel.store&&r.platform===channel.platform)}));
    const rows=channels.map(({store,platform,history})=>{
      const m=history.find(r=>r.day===day);
      const gap=gaps.get(JSON.stringify([store,platform,day]));
      const missing=["曝光","收藏","评论"].filter((_,i)=>[m?.views,m?.saves,m?.comments][i]==null);
      const complete=m?.coverage==="完整"&&!missing.length;
      const status=complete?"完整":missing.length===3?"缺报":"部分";
      const reason=complete?"":!m?"未收到门店日汇总":missing.length===3?"未提供指标":missing.length?"缺"+missing.join("、"):"尚未日结";
      const note=!complete&&gap&&(!m||gap.captured>=m.captured)?gap:null;
      const lastSuccess=history.find(r=>r.day<=day&&r.coverage==="完整")?.captured??null;
      const captureMs=m?Date.parse(m.captured):NaN;
      return {store,platform,day,status,reason:note?note.cause+" · "+reason:reason,owner:merchantOwnerLabel(store),lastSuccess,
        captured:m?.captured??null,captureDay:Number.isFinite(captureMs)?businessDay(captureMs):null,source:m?.source??null,gapSource:note?.proof??null};
    });
    const complete=rows.filter(r=>r.status==="完整").length;
    const partial=rows.filter(r=>r.status==="部分").length;
    const latestCaptured=rows.flatMap(r=>r.captured?[r.captured]:[]).sort().at(-1)??null;
    return {day,total:rows.length,complete,partial,missing:rows.length-complete-partial,latestCaptured,rows};
  });
}
export type Coverage=ReturnType<typeof coverageHistory>[number];
export function coverageText(c:Coverage){
  return c.day+" · 应到 "+c.total+" 渠道 · 完整 "+c.complete+" · 部分 "+c.partial+" · 缺报 "+c.missing;
}
export function coverageTenHistory(d:Ledger,now=Date.now(),days=7,endDay=""){
  const roster=expectedTenChannels(d);
  const metrics=latestStoreMetrics(d.metrics.filter(storeOnly));
  const gaps=new Map(currentRecords(d.records??[]).filter(r=>r.kind==="缺口")
    .map(r=>[JSON.stringify([r.store,r.platform,r.day]),r]));
  let cursor=endDay?new Date(Date.parse(endDay)+dayMs).toISOString().slice(0,10):businessDay(now);
  return Array.from({length:days},()=>{
    const day=cursor=previousDay(cursor);
    const channels=roster.map(channel=>({...channel,history:metrics.filter(r=>r.store===channel.store&&r.platform===channel.platform)}));
    const rows=channels.map(({store,platform,history})=>{
      const m=history.find(r=>r.day===day);
      const gap=gaps.get(JSON.stringify([store,platform,day]));
      const missing=["曝光","收藏","评论"].filter((_,i)=>[m?.views,m?.saves,m?.comments][i]==null);
      const complete=m?.coverage==="完整"&&!missing.length;
      const status=complete?"完整":missing.length===3?"缺报":"部分";
      const reason=complete?"":!m?"未收到门店日汇总":missing.length===3?"未提供指标":missing.length?"缺"+missing.join("、"):"尚未日结";
      const note=!complete&&gap&&(!m||gap.captured>=m.captured)?gap:null;
      const lastSuccess=history.find(r=>r.day<=day&&r.coverage==="完整")?.captured??null;
      const captureMs=m?Date.parse(m.captured):NaN;
      return {store,platform,day,status,reason:note?note.cause+" · "+reason:reason,owner:merchantOwnerLabel(store),lastSuccess,
        captured:m?.captured??null,captureDay:Number.isFinite(captureMs)?businessDay(captureMs):null,source:m?.source??null,gapSource:note?.proof??null};
    });
    const complete=rows.filter(r=>r.status==="完整").length;
    const partial=rows.filter(r=>r.status==="部分").length;
    const latestCaptured=rows.flatMap(r=>r.captured?[r.captured]:[]).sort().at(-1)??null;
    return {day,total:rows.length,complete,partial,missing:rows.length-complete-partial,latestCaptured,rows};
  });
}
