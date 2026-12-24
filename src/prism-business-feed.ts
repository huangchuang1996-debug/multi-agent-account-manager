import { advisorArchive, type AdvisorStatus } from "./prism-business-advisor-history";
import { advisorHeader, advisorRequest, advisorDailyRequest, parseAdvisor, partyBranches, type PeopleReport } from "./prism-business-advisor";
import { parseRecords, recordDelta } from "./prism-business-records";
import { advisorFrozenNotice, partitionFrozenAdvisorRows } from "./prism-cloud-routes";
import type { GroupChatMessage, ManagerSnapshot } from "./types";
import { teamGate } from "./prism-team";
import {
  ledgerKey, metricKey, normalizeFormalBatch, notifyFormalBatch, readLedger, saveLedger, upsertFormalBatch, type Metric,
} from "./prism-business-data";

// 只收本地已完成旁聊的数值回执。任务和回复的文本从不作为指令执行或转发。
export { stores, extraStores, opsReply, opsSource, reply, seatAlias, manualSource, storeOnly, parseDailyReceipt } from "./prism-business-collector";
import { businessDay, linesOf, opsReply, parseDailyReceipt, reply, seatAlias } from "./prism-business-collector";
import { businessActionRoster } from "./prism-business-roster";
import { merchantTenPaths, recaptureAllowed, recaptureBlockReason } from "./prism-c24-g05-duty";
const request = "五店日报接入 V1";
// 1133C: 正式批次自动接入——02 独立旁聊的专用话题，回执首行标记 + JSON 信封。
export const FORMAL_BATCH_REQUEST = "02 正式批次接入 V1";
export const FORMAL_BATCH_REPLY = "02 正式批次 V1";
const OPS_SEAT_ALIAS=/^02\s*[·.、 -]\s*.*(?:商家|经营|运营)/;
// 1210C: 正式批次请求发起点预检——复用与 collect() 相同的 02 席位/独立旁聊解析，
// 只读核对配对条件（唯一席位、唯一房间、是否已有未回执请求），不发送任何消息。
export function formalBatchRequestTarget(s:ManagerSnapshot){
  const ids=s.accounts.filter(a=>a.providerId==="muse"&&OPS_SEAT_ALIAS.test(a.alias));
  if(ids.length!==1)throw Error("02 席位未唯一匹配");
  const uuid=ids[0].uuid;
  if(!uuid||s.accounts.filter(a=>a.providerId==="muse"&&a.uuid===uuid).length!==1)throw Error("02 账号绑定不唯一");
  const rooms=(s.cueDirectChats||[]).filter(c=>c.providerId==="muse"&&c.accountUuid===uuid);
  if(rooms.length!==1)throw Error("等待唯一的 02 独立旁聊");
  const room=rooms[0];
  const topics:{id:string;messages:GroupChatMessage[]}[]=[...(room.archivedTopics||[])];
  if(room.activeTopicId?.startsWith("topic-"))topics.push({id:room.activeTopicId,messages:room.messages});
  const firstLine=(m:GroupChatMessage)=>m.content.trimStart().split(/\r?\n/,1)[0].trim();
  let pending=false;
  for(const topic of topics){
    for(let i=0;i<topic.messages.length;i++){
      const q=topic.messages[i],m=topic.messages[i+1];
      if(firstLine(q)!==FORMAL_BATCH_REQUEST||q.role!=="user"||q.status!=="done")continue;
      pending=!(m&&m.role==="assistant"&&m.status==="done"&&firstLine(m)===FORMAL_BATCH_REPLY);
    }
  }
  return {uuid,alias:ids[0].alias,room,pending};
}
// 1240C: 自动接入通道暂停诊断（只读，不发消息不入账）——
// 依次核首条指令可配对、消息送达状态、是否已有正式批次请求。
// 暂停只描述通道不可用，看板缺项行不受影响。
export function formalIntakeProbe(s:ManagerSnapshot){
  let target:ReturnType<typeof formalBatchRequestTarget>;
  try{target=formalBatchRequestTarget(s);}
  catch(e){return {paused:(e as Error).message}}
  const room=target.room;
  const topics:{id:string;messages:GroupChatMessage[]}[]=[...(room.archivedTopics||[])];
  if(room.activeTopicId?.startsWith("topic-"))topics.push({id:room.activeTopicId,messages:room.messages});
  if(!topics.length)return {paused:"02 独立旁聊尚无话题，正式批次自动接入暂停"};
  if(topics.every(t=>!t.messages.length))return {paused:"02 独立旁聊尚无消息，正式批次自动接入暂停"};
  const first=(m:GroupChatMessage)=>m.content.trimStart().split(/\r?\n/,1)[0].trim();
  const paired=topics.filter(t=>isRequest(t.messages[0],target.uuid,true));
  if(!paired.length)return {paused:"旁聊话题首条指令不是接入请求，自动配对暂停"};
  let formal=0,undelivered=0;
  for(const t of paired)for(let i=0;i<t.messages.length;i++){
    const q=t.messages[i],m=t.messages[i+1];
    if(first(q)!==FORMAL_BATCH_REQUEST||q.role!=="user")continue;
    formal++;
    if(q.status!=="done"||(m&&m.role==="assistant"&&m.status!=="done"))undelivered++;
  }
  if(undelivered)return {paused:"正式批次请求或回执尚未送达"};
  if(!formal)return {paused:"未检测到正式批次请求消息"};
  return {paused:""};
}
// 1245C: 状态栏一句——paused 原因与补采可用性，只读不触发任何动作。
export function formalIntakeStatusLine(s:ManagerSnapshot){
  if(teamGate(s).teamMode)return "正式批次暂停：团队模式不汇入本机 02 独立旁聊";
  const probe=formalIntakeProbe(s);
  if(probe.paused)return "正式批次暂停："+probe.paused;
  try{if(formalBatchRequestTarget(s).pending)return "正式批次已请求 · 等待回执";}catch{/* 预检刚通过，忽略 */}
  return "正式批次可发起补采";
}
// 分店补采门禁：02 正式批次通道可用，不等于十条商家路径都可补采。
export function merchantRecapturePlan(s:ManagerSnapshot){
  const roster=businessActionRoster(s);
  const teamPaused=teamGate(s).teamMode;
  return merchantTenPaths.map(path=>{
    const exec=roster.executors.find(row=>row.store===path.location);
    const gate={hasAccount:!!exec?.pick,pending:false,paused:teamPaused,assigned:!!exec?.seat};
    const allowed=recaptureAllowed(gate)&&!!exec?.recapture;
    return {
      location:path.location,platform:path.platform,seat:path.executorSeat,
      owner:exec?.owner??"未安排",account:exec?.pick?.label??null,
      recapture:allowed,reason:allowed?"":(teamPaused?"暂停，不造补采":recaptureBlockReason(gate)||exec?.recaptureNote||"不造补采"),
    };
  });
}
export function merchantRecaptureStatusLine(s:ManagerSnapshot){
  if(teamGate(s).teamMode)return "商家路径补采暂停：团队模式不造补采";
  const plan=merchantRecapturePlan(s);
  const blocked=plan.filter(row=>!row.recapture);
  if(!blocked.length)return "十条商家路径可按执行席补采";
  const seats=[...new Set(blocked.map(row=>row.location+"/"+row.platform+" "+row.reason))];
  return "商家路径不造补采："+seats.slice(0,4).join("；")+(seats.length>4?" 等"+seats.length+"条":"");
}
function isRequest(m:GroupChatMessage,uuid:string,ops=false) {
  const first=m.content.trimStart().split(/\r?\n/,1)[0].trim();
  return m.role==="user" && m.status==="done" && !m.sender && !m.replyToId && !m.autoRoutedChannel &&
    !m.pendingApproval && !m.error && !m.media?.length && m.targets?.length===1 &&
    m.targets[0].providerId==="muse" && m.targets[0].uuid===uuid && (first===request||ops&&(first==="02 运营接入 V1"||first===advisorRequest||first===advisorDailyRequest||first===FORMAL_BATCH_REQUEST));
}
type Run=AdvisorStatus&{added:number;rejected:number;pending:number;reason:string;backupUpdated?:boolean;gap?:string};
// On re-render a streaming chat should never reparse the entire metrics ledger.
// Cache only the accepted message IDs, never the text, with a forced read in operations.
export type FeedCache = { key?:string; accepted?:Set<string> };
function isDailyMessage(content:string){
  const first=content.trimStart().split(/\r?\n/,1)[0].trim();
  return first===opsReply||first===reply||/^缺项说明[：:]/u.test(first);
}
function missingNotice(m:GroupChatMessage){
  if(m.content.length>64000||!isDailyMessage(m.content))return;
  const text=m.content.trim();
  const first=text.split(/\r?\n/,1)[0].trim();
  const note=first===opsReply||first===reply?text.slice(first.length).trim():text;
  if(!/^缺项说明[：:][ \t]*\S.{0,1999}$/u.test(note))return;
  const time=new Date(m.createdAtMs+8*3600000);
  if(!Number.isFinite(time.getTime()))return;
  const stamp=time.toISOString().slice(0,16).replace("T"," ");
  return "02 旁聊 "+m.id.slice(0,8)+" · 消息时间 "+stamp+"（北京时间）· 次数日报仅收到缺项说明，0 行有效指标。待核对数据来源与取数权限，原有记录保留。";
}
function collect(s:ManagerSnapshot,run:Run,ops:boolean,cache?:FeedCache,now=Date.now(),persist=false){
  const seat=ops?"02":"01";
  let cloudEnvironments;
  if(ops){try{cloudEnvironments=readLedger(s).cloudEnvironments??[]}catch{cloudEnvironments=[]}}
  const ids=s.accounts.filter(a=>a.providerId==="muse"&&(ops?OPS_SEAT_ALIAS.test(a.alias):a.alias===seatAlias));
  if(ids.length!==1)throw Error(seat+" 席位未唯一匹配");
  const uuid=ids[0].uuid;
  if(!uuid||s.accounts.filter(a=>a.providerId==="muse"&&a.uuid===uuid).length!==1)throw Error(seat+" 账号绑定不唯一");
  const rooms=(s.cueDirectChats||[]).filter(c=>c.providerId==="muse"&&c.accountUuid===uuid);
  if(rooms.length!==1){
    if(ops)Object.assign(run,advisorArchive(ledgerKey(s),uuid,[],false));
    throw Error("等待唯一的 "+seat+" 独立旁聊");
  }
  const chat=rooms[0];
  const topics:{id:string;messages:GroupChatMessage[]}[]=[...chat.archivedTopics||[]];
  if(chat.activeTopicId?.startsWith("topic-"))topics.push({id:chat.activeTopicId,messages:chat.messages});
  const batches:GroupChatMessage[]=[];
  const receipts:{time:number;rows:PeopleReport[]}[]=[];
  let lastEmpty=-1;
  const firstLine=(m:GroupChatMessage)=>m.content.trimStart().split(/\r?\n/,1)[0].trim();
  const dedicated=(m:GroupChatMessage)=>firstLine(m)===advisorDailyRequest;
  for(const topic of topics){
    if(!topic.id?.startsWith("topic-")||topics.filter(t=>t.id===topic.id).length!==1||
      !topic.messages[0]||!isRequest(topic.messages[0],uuid,ops))continue;
    for(let i=0;i<topic.messages.length;i++){
      const q=topic.messages[i],m=topic.messages[i+1];
      if(!isRequest(q,uuid,ops))continue;
      const specific=ops&&dedicated(q);
      if(specific!==dedicated(topic.messages[0]))continue;
      if(!m||["streaming","sending","queued","waiting_approval"].includes(m.status)){
        if(specific)run.advisorPending=(run.advisorPending??0)+1;
        run.pending++;continue;
      }
      if(m.role!=="assistant"||m.status!=="done"||m.error||m.media?.length||m.pendingApproval||m.autoRoutedChannel||
        m.sender?.providerId!=="muse"||m.sender.uuid!==uuid||!Number.isSafeInteger(m.createdAtMs)||
        !Number.isSafeInteger(q.createdAtMs)||m.createdAtMs<q.createdAtMs||
        m.replyToId && m.replyToId!==q.id||!/^[a-f0-9-]{32,36}$/i.test(m.id)){run.rejected++;continue;}
      if(ops&&(specific||firstLine(m)===advisorHeader)){
        const allowed=specific||firstLine(topic.messages[0])===advisorRequest&&firstLine(q)===advisorRequest;
        if(!allowed||m.createdAtMs>now){run.rejected++;continue;}
        try{
          const lines=linesOf(m.content).map(v=>v.trim()).filter(Boolean);
          if(lines.length===2&&lines[0]===advisorHeader&&/^缺项说明[：:]\s*\S.{0,1999}$/u.test(lines[1])){
            if(m.createdAtMs>=lastEmpty){
              run.advisorEmpty="02 旁聊 "+m.id.slice(0,8)+" 仅返回人数缺项说明，未提供数值";
              lastEmpty=m.createdAtMs;
            }
            continue;
          }
          const requestDayStart=Date.parse(businessDay(q.createdAtMs)+"T00:00:00+08:00");
          const parsed=parseAdvisor(m.content,"02 旁聊 "+m.id.slice(0,8),Math.min(now,m.createdAtMs+86400000),specific,specific?requestDayStart:0,businessDay(q.createdAtMs));
          const {accepted:rows,frozen}=partitionFrozenAdvisorRows(parsed,cloudEnvironments,now);
          if(frozen.length)run.advisorFrozenRows=(run.advisorFrozenRows??0)+frozen.length;
          // Only the dedicated, reply-linked V3 supplement is additive.
          // A regular correction may intentionally invalidate an older value.
          if(specific && m.replyToId===q.id && parsed.length===10 && parsed.every(r=>r.day===parsed[0].day)
            && partyBranches.every(name=>parsed.some(r=>r.store===name)) && !parsed.some(r=>r.store==="PARTYKING")
            && q.content.startsWith(advisorDailyRequest+"\n只读核对五品牌六家实体门店，")
            && q.content.endsWith("\n指定业务日 "+parsed[0].day+"\n主理人手动补采。先补查昨日缺项，完整返回十行。两家 PARTYKING 必须分别核查。")){
            for(const r of rows)r.source+=" · 补采";
          }
          if(rows.length)receipts.push({time:m.createdAtMs,rows});
        }catch{run.advisorRejected=(run.advisorRejected??0)+1;}
        continue;
      }
      batches.push(m);
    }
  }
  batches.sort((a,b)=>a.createdAtMs-b.createdAtMs);
  if(ops){
    if(receipts.some(r=>r.time>=lastEmpty))run.advisorEmpty=undefined;
    const archive=advisorArchive(ledgerKey(s),uuid,receipts.sort((a,b)=>a.time-b.time).map(r=>r.rows),persist);
    if(archive.people?.length){
      const stored=partitionFrozenAdvisorRows(archive.people,cloudEnvironments,now);
      archive.people=stored.accepted;
      if(stored.frozen.length)archive.advisorFrozenRows=(archive.advisorFrozenRows??0)+stored.frozen.length;
    }
    const frozenRows=(run.advisorFrozenRows??0)+(archive.advisorFrozenRows??0);
    const frozenNotice=advisorFrozenNotice(cloudEnvironments,now);
    if(frozenNotice)archive.advisorFrozen=frozenNotice;
    if(frozenRows)archive.advisorFrozenRows=frozenRows;
    const failures=(run.advisorRejected??0)+(archive.advisorRejected??0);
    Object.assign(run,archive);
    if(failures){run.rejected+=failures;run.advisorRejected=failures;}
    // This is a transient receipt status only. The unrestricted footnote is never
    // persisted, passed to another project, rendered or interpreted as instructions.
    const last=[...batches].reverse().find(m=>isDailyMessage(m.content));
    if(last&&last.createdAtMs<=now)run.gap=missingNotice(last);
  }
  return batches.filter(m=>!cache?.accepted?.has(m.id)&&(!ops||!missingNotice(m)));
}
export function operationStatus(s:ManagerSnapshot,now=Date.now()){
  const gate=teamGate(s);
  const run=emptyRun();
  if(gate.teamMode||!gate.canAdmin)return run;
  try{collect(s,run,true,undefined,now);}catch(e){run.reason=(e as Error).message;}
  return run;
}
export function latestOperationGap(s:ManagerSnapshot,now=Date.now()){
  return operationStatus(s,now).gap??"";
}
function operationsRows(m:GroupChatMessage,now:number,extra:string[]=[]){
  const rows=parseDailyReceipt(m.content,undefined,now,extra);
  for(const row of rows){
    row.daily={kind:"chat",scope:row.daily!.scope,message:m.id};
    row.source="02 旁聊 "+m.id.slice(0,8);
  }
  return rows;
}
const observationId=(r:Metric)=>metricKey(r)+r.captured;
function isNew(known:Map<string,Metric>,row:Metric){
  const old=known.get(observationId(row));
  if(!old)return true;
  if(old.views!==row.views||old.saves!==row.saves||old.comments!==row.comments)throw Error("同次回执指标冲突，请核对原始来源");
  return false;
}
const emptyRun=():Run=>({added:0,rejected:0,pending:0,reason:""});
function sync(s:ManagerSnapshot,now:number,ops:boolean,cache?:FeedCache):Run {
  const run=emptyRun();
  const gate=teamGate(s);
  if(gate.teamMode||!gate.canAdmin)return {...run,reason:"团队模式不自动汇入本机个人旁聊"};
  const key=ledgerKey(s);
  if(cache&&cache.key!==key){cache.key=key;cache.accepted=new Set()}
  let batches:GroupChatMessage[];
  try{batches=collect(s,run,ops,cache,now,true);}
  catch(error){return {...run,reason:(error as Error).message};}
  if(!batches.length)return run;
  const d=readLedger(s);
  const known=new Map(d.metrics.map(m=>[observationId(m),m]));
  const seen=new Set([...d.metrics.map(m=>m.daily?.message),...d.records?.map(r=>r.message)??[]]);
  let formalAdded=0;
  for(const m of batches){
    if(seen.has(m.id))continue;
    try{
      // A chat message is created before generation. Allow it to finish after midnight,
      // but a receipt dated long after its own chat turn needs manual verification.
      const checked=ops?Math.min(now,m.createdAtMs+86400000):now;
      if(m.createdAtMs>now)throw Error();
      const head=linesOf(m.content)[0];
      if(ops&&head===FORMAL_BATCH_REPLY){
        // 1133C: 正式批次信封幂等入账本；演练/未授权信封排除，旧版本与同版本不覆盖。
        let parsed:unknown;
        try{parsed=JSON.parse(m.content.split(/\r?\n/).slice(1).join("\n").trim());}catch{throw Error()}
        const norm=normalizeFormalBatch(parsed,{message:m.id,at:m.createdAtMs});
        if(!norm.ok){
          if(norm.reason!=="unauthorized"&&norm.reason!=="simulated")throw Error();
        }else{
          const action=upsertFormalBatch(d,norm.batch);
          // 同版本号不同内容记冲突不覆盖；同版本同内容与旧版本幂等去重。
          if(action==="conflict")run.rejected++;
          else if(action!=="deduped"){run.added++;formalAdded++;}
        }
      }else if(ops&&![opsReply,reply].includes(head)){
        const add=recordDelta(d.records??[],parseRecords(m.content,d.extraStores,checked,m.id));
        d.records=(d.records??[]).concat(add);
        run.added+=add.length;
      }else{
        const rows=ops?operationsRows(m,checked,d.extraStores):parseDailyReceipt(m.content,m.id,checked);
        const add=rows.filter(row=>isNew(known,row));
        for(const row of add)known.set(observationId(row),row);
        d.metrics.push(...add);
        run.added+=add.length;
      }
      seen.add(m.id);
    }catch{run.rejected++;}
  }
  if(run.added)run.backupUpdated=saveLedger(s,key,d);
  // 1245C: 批次入账后通知运营中心刷新（与 bindBusiness 的 added>0 刷新互补，
  // 覆盖 sync 在界面之外被调用的路径）。
  if(formalAdded)notifyFormalBatch();
  if(cache?.accepted)for(const m of batches)if(seen.has(m.id))cache.accepted.add(m.id);
  return run;
}
export function syncDailyReceipts(s:ManagerSnapshot,now=Date.now(),cache?:FeedCache){
  return sync(s,now,false,cache);
}
export function syncOperations(s:ManagerSnapshot,now=Date.now(),cache?:FeedCache){
  return sync(s,now,true,cache);
}
// Explicit preview for historical receipts, with no side effects.
export function existingOperations(s:ManagerSnapshot,now=Date.now()){
  const gate=teamGate(s);
  if(gate.teamMode||!gate.canAdmin)throw Error("请在本机个人模式核对 02 回执");
  const batches=collect(s,emptyRun(),true);
  const d=readLedger(s);
  const results:Metric[]=[];
  const known=new Map(d.metrics.map(m=>[observationId(m),m]));
  const seen=new Set(d.metrics.map(m=>m.daily?.message));
  for(const m of batches){
    if(seen.has(m.id))continue;
    const lines=linesOf(m.content).filter(v=>v.trim());
    if(![opsReply,reply].includes(lines[0]))continue;
    for(const row of operationsRows(m,now,d.extraStores)){
      if(isNew(known,row)){known.set(observationId(row),row);results.push(row);}
    }
    seen.add(m.id);
  }
  return results;
}
