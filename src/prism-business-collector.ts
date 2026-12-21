// Shared offline parser. It intentionally has no application runtime or filesystem dependencies.
import type { Channel, Metric } from "./prism-business-data";
export const header="门店,平台,账号别名,业务日期,作品编号,时区,取数时间,来源编号,口径版本,完整性,有效曝光,收藏次数,评论次数";
export const dayMs=86400000;
const zone=8*3600000;
export const businessDay=(ms:number)=>new Date(ms+zone).toISOString().slice(0,10);
export const previousDay=(day:string)=>new Date(Date.parse(day)-dayMs).toISOString().slice(0,10);
export const channelKey=(m:Channel)=>JSON.stringify([m.store,m.platform,m.alias]);
export const metricKey=(m:Metric)=>JSON.stringify([channelKey(m),m.day,m.post]);
export const sameChannel=(a:Channel,b:Channel)=>channelKey(a)===channelKey(b);
export const isSensitive=(value:string)=>/https?:\/\/\S*\?|(?:密钥|密码|cookie|token|secret|api[-_ ]?key|bearer|password)\s*[:=： ]|sk-[a-z0-9_-]{12,}|(?:^|\D)1[3-9]\d{9}(?:\D|$)|[\w.+-]+@[\w.-]+\.[a-z]+/i.test(value);
export function label(value:string) {
  if (!/^[\p{L}\d][\p{L}\d._ ()（）·-]{0,59}$/u.test(value) || isSensitive(value) || /\d{11}|密钥|密码|收入|金额|消费额|手机号|财务|毛利|利润|营收|结算|流水|营业额|充值|投放费用|成本|退款额|cookie|token|secret/i.test(value))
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
    // The same observation can arrive first by 02 export, then by the existing 01 report.
    if (prev.daily && m.daily && prev.daily.scope===m.daily.scope && prev.captured===m.captured &&
        prev.definition===m.definition && prev.views===m.views && prev.saves===m.saves && prev.comments===m.comments) return false;
    if (prev.captured>=m.captured) throw Error("存在旧数据或同次取数冲突，请核对原记录");
    return true;
  });
}
export const stores = ["苏杭汇","江南公社","海屿季","芝小官","PARTYKING"];
export function extraStores(raw:string){
  const names=raw.normalize("NFKC").split(/\r?\n/).map(s=>s.trim().replace(/ +/g," ")).filter(Boolean).map(label);
  if(names.length+stores.length>30)throw Error("最多配置 30 家店，保留原五店");
  const all=stores.concat(names).map(s=>s.normalize("NFKC").toUpperCase());
  if(new Set(all).size!==all.length)throw Error("门店名称重复，请逐行填写新增门店");
  return names;
}
export const opsReply="02 运营回执 V1";
export const opsSource="02 运营回录 V1";
const platforms = ["抖音来客","美团经营宝","抖音","小红书"];
export const reply = "五店日报回执 V1";
export const seatAlias = "01 · 视频剪辑 Kevi";
export const manualSource = "人工回录 V1";
export const linesOf=(s:string)=>s.trim().split(/\r?\n/);
export const storeOnly=(m:Metric)=>m.daily?.scope==="门店";
export function parseDailyReceipt(text:string, message?:string, now=Date.now(),extra:string[]=[]) {
  if(text.length>64000) throw Error("日报过长，请拆分");
  const lines=linesOf(text);
  const ops=!message&&lines[0]===opsReply;
  const allowed=message?stores:stores.concat(extraStores(extra.join("\n")));
  const source=ops?opsSource:message?"旁聊 "+message.slice(0,8):manualSource;
  // Discard one trailing plain-text footnote only. Its contents never reach the ledger.
  const tail=lines.at(-1)?.trim()??"";
  if (/^缺项说明：[^\r\n\u2028\u2029\u0000-\u001f<>\x60]+$/u.test(tail)
    && tail.slice(5).trim() && tail.split(",").length<9) {
    lines.pop();
    while(lines.length && !lines.at(-1)!.trim()) lines.pop();
  }
  if(lines.shift()!==(ops?opsReply:reply) || !lines.length || lines.length>300) throw Error("需提供完整的日报回执，最多 300 行");
  const seen=new Set<string>();
  return lines.map((line,index)=>{
    try {
      const cells=line.split(",").map(c=>c.trim());
      const [store,platform,day,captured,scope,id,views,saves,comments]=cells;
      if(cells.length!==9 || !allowed.includes(store) || !platforms.includes(platform)) throw Error("门店、平台或列数不匹配");
      if(store==="PARTYKING" && platform==="美团经营宝") throw Error("该店未接入此平台");
      if(scope==="门店" ? id!=="" : scope!=="作品" || !/^[A-Za-z0-9_-]+$/.test(id)) throw Error("请核对统计口径和作品编号");
      const fields=[views,saves,comments];
      if(fields.some(v=>!/^(?:0|[1-9]\d{0,11})?$/.test(v))) throw Error("只接受非负整数，缺项留空");
      const coverage=!fields.some(Boolean)?"未知":fields.every(Boolean)&&day<businessDay(Date.parse(captured))?"完整":"部分";
      const alias=scope==="门店"?"门店日汇总":"作品日报";
      const definition=alias+" V1";
      const csv=[store,platform,alias,day,id||"store","Asia/Shanghai",captured,source,definition,coverage,...fields].join(",");
      const [row]=parseMetrics(header+"\n"+csv,{store,platform,alias},now);
      row.daily={kind:message?"chat":"manual",message,scope:scope==="门店"?"门店":"作品"};
      const key=metricKey(row);
      if(seen.has(key)) throw Error();
      seen.add(key);
      return row;
    } catch {throw Error("回执第 "+(index+2)+" 行包含重复项或格式、范围、日期错误，整份未接入");}
  });
}

export const dailyHeader="门店,平台,业务日期,取数时间,口径,作品编号,有效曝光,收藏次数,评论次数";
// Local 02 exports and the original five-store receipt use the same exact field allowlist.
export function mergeOperations(exports:string[],extra:string[]=[],now=Date.now()){
  const snapshots=new Map<string,Metric>();
  for(const text of exports){
    const lines=linesOf(text);
    if(lines[0]===dailyHeader)lines[0]=opsReply;
    for(const row of parseDailyReceipt(lines.join("\n"),undefined,now,extra)){
      const key=metricKey(row)+row.captured;
      const prev=snapshots.get(key);
      if(prev&&(prev.views!==row.views||prev.saves!==row.saves||prev.comments!==row.comments))
        throw Error("同日同次取数存在冲突，请先核对来源");
      snapshots.set(key,row);
    }
  }
  const selected=latest([...snapshots.values()]);
  const result=[opsReply,...selected.map(row=>[row.store,row.platform,row.day,row.captured,row.daily!.scope,
    storeOnly(row)?"":row.post,row.views,row.saves,row.comments].join(","))].join("\n");
  parseDailyReceipt(result,undefined,now,extra);
  return result;
}
