import type { GroupChatMessage, ManagerSnapshot } from "./types";
import { teamGate } from "./prism-team";
import {
  businessDay, header, ledgerKey, metricKey, parseMetrics, readLedger, saveLedger, type Metric,
} from "./prism-business-data";

// 只收本地已完成旁聊的数值回执。任务和回复的文本从不作为指令执行或转发。
export const stores = ["苏杭汇","江南公社","海屿季","芝小官","PARTYKING"];
const platforms = ["抖音来客","美团经营宝","抖音","小红书"];
const request = "五店日报接入 V1";
export const reply = "五店日报回执 V1";
export const seatAlias = "01 · 视频剪辑 Kevi";
export const manualSource = "人工回录 V1";
const linesOf=(s:string)=>s.trim().split(/\r?\n/);
export const storeOnly=(m:Metric)=>m.daily?.scope==="门店";
export function parseDailyReceipt(text:string, message?:string, now=Date.now()) {
  const source=message?"旁聊 "+message.slice(0,8):manualSource;
  if(text.length>64000) throw Error("日报过长，请拆分");
  const lines=linesOf(text);
  // Discard one trailing plain-text footnote only. Its contents never reach the ledger.
  const tail=lines.at(-1)?.trim()??"";
  if (/^缺项说明：[^\r\n\u2028\u2029\u0000-\u001f<>\x60]+$/u.test(tail)
    && tail.slice(5).trim() && tail.split(",").length<9) {
    lines.pop();
    while(lines.length && !lines.at(-1)!.trim()) lines.pop();
  }
  if(lines.shift()!==reply || !lines.length || lines.length>300) throw Error("需提供完整的五店日报回执，最多 300 行");
  const seen=new Set<string>();
  return lines.map((line,index)=>{
    try {
      const cells=line.split(",").map(c=>c.trim());
      const [store,platform,day,captured,scope,id,views,saves,comments]=cells;
      if(cells.length!==9 || !stores.includes(store) || !platforms.includes(platform)) throw Error("门店、平台或列数不匹配");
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

function isRequest(m:GroupChatMessage,uuid:string) {
  return m.role==="user" && m.status==="done" && !m.sender && !m.replyToId && !m.autoRoutedChannel &&
    !m.error && !m.media?.length && m.targets?.length===1 &&
    m.targets[0].providerId==="muse" && m.targets[0].uuid===uuid && m.content.trimStart().split(/\r?\n/,1)[0].trim()===request;
}
type Run={added:number;rejected:number;pending:number;reason:string};
// On re-render a streaming chat should never reparse the entire metrics ledger.
// Cache only the accepted message IDs, never the text, with a forced read in operations.
export type FeedCache = { key?:string; accepted?:Set<string> };
export function syncDailyReceipts(s:ManagerSnapshot,now=Date.now(),cache?:FeedCache):Run {
  const run={added:0,rejected:0,pending:0,reason:""};
  const gate=teamGate(s);
  // A previously shared conversation cannot imply authorization for a new team user.
  if(gate.teamMode || !gate.canAdmin) return {...run,reason:"团队模式不自动汇入本机个人旁聊"};
  const ids=s.accounts.filter(a=>a.providerId==="muse" && a.alias===seatAlias);
  if(ids.length!==1) return {...run,reason:"01 席位未唯一匹配"};
  const uuid=ids[0].uuid;
  const key=ledgerKey(s);
  if(cache && cache.key!==key) {cache.key=key;cache.accepted=new Set()}
  const rooms=(s.cueDirectChats||[]).filter(c=>c.providerId==="muse"&&c.accountUuid===uuid);
  if(rooms.length!==1) return {...run,reason:"等待 01 独立日报旁聊"};
  const chat=rooms[0];
  const topics=[{id:chat.activeTopicId,messages:chat.messages},...chat.archivedTopics||[]];
  const batches:GroupChatMessage[]=[];
  for(const topic of topics){
    if(!topic.id?.startsWith("topic-") || !topic.messages[0] || !isRequest(topic.messages[0],uuid)) continue;
    for(let i=0;i<topic.messages.length;i++){
      const q=topic.messages[i],m=topic.messages[i+1];
      if(!isRequest(q,uuid)) continue;
      if(!m||["streaming","sending","queued","waiting_approval"].includes(m.status)){run.pending++;continue;}
      if(m.role!=="assistant"||m.status!=="done"||m.error||m.media?.length||m.pendingApproval||m.autoRoutedChannel||
        m.sender?.providerId!=="muse"||m.sender.uuid!==uuid||m.createdAtMs<q.createdAtMs||
        m.replyToId && m.replyToId!==q.id || !/^[a-f0-9-]{32,36}$/i.test(m.id)) {run.rejected++;continue;}
      if(!cache?.accepted?.has(m.id)) batches.push(m);
    }
  }
  if(!batches.length) return run;
  const d=readLedger(s);
  // Replay-safe after reopening. Never treat a corrected message with the same
  // identifier as a new measurement. Keep older revisions for evidence.
  const known=new Map(d.metrics.map(m=>[JSON.stringify([metricKey(m),m.captured]),m]));
  const seen=new Set(d.metrics.map(m=>m.daily?.message));
  for(const m of batches.sort((a,b)=>a.createdAtMs-b.createdAtMs)){
    if(seen.has(m.id)) continue;
    try {
      const rows=parseDailyReceipt(m.content,m.id,now);
      const add=rows.filter(row=>{
        const old=known.get(JSON.stringify([metricKey(row),row.captured]));
        if(!old) return true;
        if(old.views!==row.views || old.saves!==row.saves || old.comments!==row.comments) throw Error();
        return false;
      });
      for(const row of add)known.set(JSON.stringify([metricKey(row),row.captured]),row);
      run.added+=add.length;
      d.metrics.push(...add);
      seen.add(m.id);
    } catch {run.rejected++;}
  }
  if(run.added)saveLedger(s,key,d);
  if(cache?.accepted)for(const m of batches)if(seen.has(m.id))cache.accepted.add(m.id);
  return run;
}
