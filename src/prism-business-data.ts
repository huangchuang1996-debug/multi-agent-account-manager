import type { ManagerSnapshot } from "./types";
import { teamGate } from "./prism-team";

// Local records are intentionally absent from ManagerSnapshot, group context, exports and dispatch.
export interface Channel { store:string; platform:string; alias:string }
export interface Metric extends Channel {
  day:string; post:string; source:string; captured:string; definition:string;
  daily?:{kind:"chat"|"manual";scope:"门店"|"作品";message?:string};
  coverage:string; views:number|null; saves:number|null; comments:number|null;
}
export interface Asset {
  id:string; group:string; name:string; kind:string; version:number; body:string; at:number;
  file?: {name:string; bytes:number; hash:string};
}
export interface Receipt { post:string; actual:number; checked:number; evidence:string; excerpt:string }
export interface Campaign extends Channel {
  id:string; group:string; goal:string; owner:string; asset:string; order:string;
  publish:number; review:number; receipt?:Receipt;
  findings:{at:number; conclusion:string; action:string; evidence:string; next:number}[];
}
export interface Ledger { revision:number; metrics:Metric[]; assets:Asset[]; plans:Campaign[] }
export const blankLedger = ():Ledger => ({revision:0,metrics:[],assets:[],plans:[]});
export function ledgerKey(s:ManagerSnapshot) {
  const gate = teamGate(s);
  if (gate.teamMode && !gate.role) return "";
  const actor = gate.teamMode
    ? [s.teamSession!.username,gate.role,[...s.teamSession!.projectIds || []].sort(),[...gate.positions].sort()]
    : ["single"];
  return "prism:business:v1:"+JSON.stringify([s.localDeviceId || "",...actor]);
}
export function readLedger(s:ManagerSnapshot):Ledger {
  const key=ledgerKey(s);
  if (!key) return blankLedger();
  const raw=localStorage.getItem(key);
  if (raw===null) return blankLedger();
  const data:Ledger=JSON.parse(raw);
  if (!Number.isSafeInteger(data.revision) || ![data.metrics,data.assets,data.plans].every(Array.isArray)) throw Error("本机数据格式异常");
  return data;
}
export function saveLedger(s:ManagerSnapshot,key:string,data:Ledger) {
  if (!key || ledgerKey(s)!==key || !teamGate(s).canWrite) throw Error("身份或权限变化，请重新打开页面");
  if (readLedger(s).revision!==data.revision) throw Error("本机记录已更新，请刷新后重新核对");
  const raw=JSON.stringify({...data,revision:data.revision+1});
  try {
    localStorage.setItem(key,raw);
    if (localStorage.getItem(key)!==raw) throw Error();
  } catch { throw Error("本机保存或回读失败，请检查存储空间并核对最新记录"); }
}
export const header="门店,平台,账号别名,业务日期,作品编号,时区,取数时间,来源编号,口径版本,完整性,有效曝光,收藏次数,评论次数";
const dayMs=86400000;
const zone=8*3600000;
export const businessDay=(ms:number)=>new Date(ms+zone).toISOString().slice(0,10);
export const previousDay=(day:string)=>new Date(Date.parse(day)-dayMs).toISOString().slice(0,10);
export const channelKey=(m:Channel)=>JSON.stringify([m.store,m.platform,m.alias]);
export const metricKey=(m:Metric)=>JSON.stringify([channelKey(m),m.day,m.post]);
export const sameChannel=(a:Channel,b:Channel)=>channelKey(a)===channelKey(b);
export const isSensitive=(value:string)=>/https?:\/\/\S*\?|(?:密钥|密码|cookie|token|secret|api[-_ ]?key|bearer|password)\s*[:=： ]|sk-[a-z0-9_-]{12,}|(?:^|\D)1[3-9]\d{9}(?:\D|$)|[\w.+-]+@[\w.-]+\.[a-z]+/i.test(value);
export function label(value:string) {
  if (!/^[\p{L}\d][\p{L}\d._ ()（）·-]{0,59}$/u.test(value) || isSensitive(value) || /\d{11}|密钥|密码|收入|金额|消费额|手机号|cookie|token|secret/i.test(value))
    throw Error("请仅填写脱敏名称或短编号，不含账号原值、联系方式或财务数据");
  return value;
}
export function postId(value:string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value) || isSensitive(value)) throw Error("作品编号仅允许英数字、横线及下划线");
  return value;
}
function count(value:string):number|null {
  if (!value) return null;
  if (!/^(0|[1-9]\d{0,11})$/.test(value)) throw Error("指标须为非负整数，未知请留空");
  return Number(value);
}
// A deliberately narrow CSV dialect. No free-text columns or quoted line breaks.
function cells(line:string) {
  return line.split(",").map(v=>{
    v=v.trim();
    if (/^"[^"]*"$/.test(v)) return v.slice(1,-1).trim();
    if (v.includes('"')) throw Error("不支持复杂引号或跨行字段");
    return v;
  });
}
export function parseMetrics(text:string, expected:Channel, now=Date.now()):Metric[] {
  if (text.length>1000000) throw Error("文件过大，请按门店拆分到 1 MB 内");
  const lines=text.replace(/^\uFEFF/,"").trimEnd().split(/\r?\n/);
  if (cells(lines.shift() || "").join(",")!==header || !lines.length) throw Error("请使用指定的 UTF-8 表头和数据行，不可增加其他列");
  const keys=new Set<string>();
  return lines.map((line,i)=>{
    try {
      const row=cells(line);
      if (row.length!==13) throw Error("列数应为 13");
      const [store,platform,alias,day,post,tz,captured,source,definition,coverage,v,s,c]=row;
      if (!sameChannel(expected,{store:label(store),platform:label(platform),alias:label(alias)})) throw Error("与所核对的门店、平台或账号别名不一致");
      if (!/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10)!==day) throw Error("业务日期无效");
      const time=Date.parse(captured);
      if (tz!=="Asia/Shanghai" || !/^20\d\d-\d\d-\d\dT[0-2]\d:[0-5]\d:[0-5]\d\+08:00$/.test(captured) || !Number.isFinite(time) || businessDay(time)!==captured.slice(0,10) || time>now || day>businessDay(time))
        throw Error("请核对北京时间、取数时间和业务日期");
      const metric:Metric={store,platform,alias,day,post:postId(post),captured,source:label(source),definition:label(definition),coverage,views:count(v),saves:count(s),comments:count(c)};
      if (!["完整","部分","未知","不适用"].includes(coverage)) throw Error("完整性应为完整、部分、未知或不适用");
      const values=[metric.views,metric.saves,metric.comments];
      if (coverage==="完整" && (values.includes(null) || day===businessDay(time))) throw Error("完整数据需日结后取数，三项齐全");
      if (["未知","不适用"].includes(coverage) && values.some(v=>v!==null)) throw Error("未知或不适用时请将指标留空");
      const key=metricKey(metric);
      if (keys.has(key)) throw Error("同一作品在同一天出现多次");
      keys.add(key);
      return metric;
    } catch (e) { throw Error("第 "+(i+2)+" 行 · "+(e as Error).message); }
  });
}
export function latest(rows:Metric[]) {
  const index=new Map<string,Metric>();
  for (const row of rows) {
    const key=metricKey(row),prev=index.get(key);
    if (!prev || prev.captured<row.captured) index.set(key,row);
  }
  return [...index.values()].sort((a,b)=>b.day.localeCompare(a.day)||b.captured.localeCompare(a.captured));
}
export function newMetrics(current:Metric[],rows:Metric[]) {
  const index=new Map(latest(current).map(m=>[metricKey(m),m]));
  return rows.filter(m=>{
    const prev=index.get(metricKey(m));
    if (!prev) return true;
    if (JSON.stringify(prev)===JSON.stringify(m)) return false;
    if (prev.captured>=m.captured) throw Error("存在旧数据或同次取数冲突，请核对原记录");
    return true;
  });
}
export function rate(m:Metric) {
  return m.coverage==="完整" && m.views && m.saves!==null ? m.saves/m.views*100 : null;
}
export function observation(m:Metric,base:Metric|undefined,now=Date.now()) {
  if (m.coverage!=="完整") return m.coverage+" · 不作比较";
  if (rate(m)===null) return m.views===0 ? "零曝光 · 无法计算" : "指标缺失";
  if (!base || !sameChannel(m,base) || m.post!==base.post || previousDay(m.day)!==base.day) return m.daily?.scope==="门店"?"缺少同店同平台前一日基线":"缺少同作品前一日基线";
  if (base.definition!==m.definition) return "口径变化 · 暂停比较";
  const b=rate(base);
  if (b===null) return "基线不完整或零曝光";
  const diff=rate(m)!-b;
  const stale=now-Date.parse(m.captured)>3*dayMs || m.day<previousDay(previousDay(businessDay(now)));
  return (stale?"历史观察 · ":"")+(diff===0?"持平":(diff>0?"上升 ":"下降 ")+Math.abs(diff).toFixed(2)+" 个百分点");
}
export function registerReceipt(plans:Campaign[],p:Campaign,r:Receipt,now=Date.now()) {
  postId(r.post);
  if (!Number.isSafeInteger(r.actual) || r.actual<=0 || r.actual>r.checked || !Number.isSafeInteger(r.checked) || r.checked>now || !r.excerpt.trim() || !r.evidence.trim()) throw Error("请核对原帖时间、内容与凭证");
  if (p.receipt || plans.some(x=>x.platform===p.platform && x.receipt?.post===r.post)) throw Error("该计划或平台作品已登记，请勿重复");
  p.receipt=r;
}
