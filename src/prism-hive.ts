// 蜂巢协作核心：跨设备点名、并行、互问、认领复核与断线恢复。
// 行为规格对照 dsh-Go（AGPL，零代码搬运）；点名防误触语义参照 BotArk（MIT，
// 固定提交 d45490e）rooms/model.ts，正则按中文岗位重写。业务原件在飞书，
// 本模块只管任务流转的纯逻辑，可独立测试。

export type HiveMember = {id:string; name:string; seat:string};
export type HiveMsg = {author:string; text:string; kind:"directed"|"broadcast"|"reply"; taskId?:string; id?:string; at?:number; human?:boolean};
export type HiveTaskState = "queued"|"working"|"done"|"failed"|"needs-check"|"withdrawn"|"answered";
export type HiveTask = {
  id:string; parentId?:string; assignee:string|null; reviewer:string|null;
  version:number; state:HiveTaskState; store:string; deliverable:string;
  question?:string; asker?:string; answer?:string;
  detail?:string; suspended?:boolean; reassignCount?:number; withdrawnBy?:string[]; supersededDetail?:string;
};
export type HiveRoom = {
  id:string; members:HiveMember[]; store:string; stopped:boolean;
  tasks:HiveTask[]; log:{author:string; at?:number; kind:string}[];
};
export type HiveRound = {
  id:string; memberIds:string[]; store:string; state:"open"|"closed";
  submissions:Record<string,{text:string; at:number}>;
};

// 点名解析：只认行外文本；`>` 引用行与「」引述段中的点名不生效。
function stripQuoted(text:string){
  const noQuoteLines=text.split(/\r?\n/).filter(l=>!l.trimStart().startsWith(">")).join("\n");
  return noQuoteLines.replace(/「[^」]*」/g," ");
}
export function routeMentions(text:string,members:HiveMember[]){
  const body=stripQuoted(text);
  const byLength=[...members].sort((a,b)=>b.name.length-a.name.length);
  const found:HiveMember[]=[];const seen=new Set<string>();
  const re=/@([^\s@，。,、；：:]+)/g;
  for(const m of body.matchAll(re)){
    const hit=byLength.find(mem=>m[1]===mem.name||m[1].startsWith(mem.name+" "));
    if(hit&&!seen.has(hit.id)){seen.add(hit.id);found.push(hit);}
  }
  return found;
}

export function hiveRoom(init:{id:string;members:HiveMember[];store:string}):HiveRoom{
  return {id:init.id,members:init.members,store:init.store,stopped:false,tasks:[],log:[]};
}
let seq=0;
export type HivePostResult = {
  wake:string[];
  dispatched:HiveTask[];
  continued:HiveTask[];
  superseded:HiveTask[];
};

function activeHiveTask(task:HiveTask){
  return task.state==="queued"||task.state==="working"||task.state==="needs-check";
}
function emptyHivePost():HivePostResult{
  return {wake:[],dispatched:[],continued:[],superseded:[]};
}
function mentionTokens(text:string){
  return [...stripQuoted(text).matchAll(/@([^\s@，。,、；：:]+)/g)].map(m=>m[1]);
}
function rawHasMentionMark(text:string){
  return /@([^\s@，。,、；：:]+)/.test(text);
}
function lastKnownAt(room:HiveRoom){
  const stamps=room.log.map(item=>item.at).filter((at):at is number=>typeof at==="number");
  return stamps.length?Math.max(...stamps):null;
}

export function hivePost(room:HiveRoom,msg:HiveMsg):HivePostResult{
  const previousAt=lastKnownAt(room);
  const expired=typeof msg.at==="number"&&previousAt!=null&&msg.at<previousAt;
  room.log.push({author:msg.author,at:msg.at,kind:msg.kind});
  if(room.stopped)return emptyHivePost();
  if(msg.kind!=="directed")return emptyHivePost();
  // 过期插话只留日志，不改任务、不派单。
  if(expired)return emptyHivePost();

  const targets=routeMentions(msg.text,room.members).filter(m=>m.id!==msg.author);
  const mentionIds=targets.map(m=>m.id);
  const tokens=mentionTokens(msg.text);
  const quotedOnly=rawHasMentionMark(msg.text)&&tokens.length===0;
  const unknownOnly=tokens.length>0&&targets.length===0;
  // 未知点名或纯引用无副作用，不得按未点名插话打断全场。
  if(quotedOnly||unknownOnly)return emptyHivePost();

  const scopedId=(msg.taskId??"").trim();
  const scoped=scopedId?room.tasks.find(task=>task.id===scopedId):undefined;
  // 未知任务号无副作用。
  if(scopedId&&!scoped)return emptyHivePost();
  if(scoped&&!activeHiveTask(scoped))return emptyHivePost();

  const superseded:HiveTask[]=[];
  const humanInterjection=msg.author==="user"||msg.human===true;
  const explicitReassign=!!(scoped&&humanInterjection&&targets.length===1&&scoped.assignee&&targets[0].id!==scoped.assignee);
  if(humanInterjection&&!explicitReassign){
    const pool=scoped?[scoped]:room.tasks;
    for(const task of pool){
      if(!activeHiveTask(task))continue;
      if(hiveSupersedeCheck(task,{author:msg.author,human:msg.human,mentions:mentionIds,at:msg.at??0,taskId:scopedId||undefined}).superseded)superseded.push(task);
    }
  }
  const dispatched:HiveTask[]=[];
  const continued:HiveTask[]=[];
  for(const t of targets){
    // 明确 taskId 只续对应工作；同一人不同任务号可并行。
    // 无 taskId 时，用户继续点名同一席位仍沿用其活动单，不重复派发。
    const existing=scoped
      ? (scoped.assignee===t.id&&activeHiveTask(scoped)?scoped:undefined)
      : humanInterjection
        ? room.tasks.find(task=>task.assignee===t.id&&activeHiveTask(task))
        : undefined;
    if(existing){
      continued.push(existing);
      continue;
    }
    // 同轮明确改派：带 taskId 且点名另一席位时，只改该任务执行人。
    if(scoped&&humanInterjection&&targets.length===1&&activeHiveTask(scoped)&&scoped.assignee&&scoped.assignee!==t.id){
      scoped.assignee=t.id;
      scoped.version++;
      continued.push(scoped);
      continue;
    }
    const task=hiveTask({id:`${room.id}-d${++seq}`,assignee:t.id,reviewer:null,version:0,store:room.store,deliverable:msg.text.slice(0,80)});
    task.state="queued";
    room.tasks.push(task);
    dispatched.push(task);
  }
  return {wake:mentionIds,dispatched,continued,superseded};
}
export function hiveStop(room:HiveRoom,_by:string){room.stopped=true;}

export function parallelRound(init:{id:string;memberIds:string[];store:string}):HiveRound{
  return {id:init.id,memberIds:[...init.memberIds],store:init.store,state:"open",submissions:{}};
}
export function roundSubmit(round:HiveRound,memberId:string,text:string,at=1){
  if(round.state!=="open"||!round.memberIds.includes(memberId)||round.submissions[memberId])return false;
  round.submissions[memberId]={text,at};
  return true;
}
// 独立判断纪律：本人未提交前看不到他人成果，杜绝锚定。
export function visibleSubmissions(round:HiveRound,memberId:string){
  if(!round.submissions[memberId])return [];
  return Object.entries(round.submissions)
    .filter(([id])=>id!==memberId)
    .map(([id,s])=>({id,text:s.text,at:s.at}));
}
export function roundTimeout(round:HiveRound,_pending?:string[]){
  const expired=round.memberIds.filter(id=>!round.submissions[id]);
  round.state="closed";
  return {expired};
}

export function hiveTask(init:{id:string;parentId?:string;assignee:string|null;reviewer:string|null;version:number;store:string;deliverable:string}):HiveTask{
  return {state:"queued",...init};
}
export function hiveClaim(task:HiveTask,memberId:string,version:number){
  if(task.state==="withdrawn")return {ok:false,reason:"任务已撤回"};
  if(version!==task.version)return {ok:false,reason:"版本过期，请刷新"};
  if(task.assignee&&task.assignee!==memberId)return {ok:false,reason:"已被认领"};
  task.assignee=memberId;
  task.state="working";
  task.version++;
  return {ok:true};
}
export function hiveAssignReviewer(task:HiveTask,memberId:string){
  if(memberId===task.assignee)return {ok:false,reason:"执行人不得自审"};
  task.reviewer=memberId;
  return {ok:true};
}
// 抢先回复只记录，不占有任何角色。
export function hiveReply(_task:HiveTask,_memberId:string,_text:string){return {ok:true};}
export function hiveDeliver(task:HiveTask,memberId:string,deliverable:string){
  if(task.state==="withdrawn")return {ok:false,reason:"任务已撤回"};
  if(task.state==="failed")return {ok:false,reason:"任务已失效（被打断/失败），不再接受交付"};
  if(memberId!==task.assignee)return {ok:false,reason:"非认领人交付"};
  if(!deliverable.trim())return {ok:false,reason:"交付物为空"};
  task.state="done";
  task.version++;
  return {ok:true};
}
export function hiveWithdraw(task:HiveTask,_by:string){
  task.state="withdrawn";
  task.version++;
}
export function hiveForward(task:HiveTask,target:{targetStore:string}){
  if(target.targetStore!==task.store)return {ok:false,reason:"跨店资料不得流转"};
  return {ok:true};
}

// 互问：挂在父任务链上，只有被问者可答。
export function hiveAsk(parent:HiveTask,asker:string,target:string,question:string):HiveTask{
  return {id:`${parent.id}-q${++seq}`,parentId:parent.id,assignee:target,reviewer:null,
    version:0,state:"queued",store:parent.store,deliverable:"答复",question,asker};
}
export function hiveAnswer(q:HiveTask,memberId:string,answer:string){
  if(memberId!==q.assignee)return {ok:false,reason:"非被问者不得代答"};
  if(!answer.trim())return {ok:false,reason:"答复为空"};
  q.answer=answer;
  q.state="answered";
  q.version++;
  return {ok:true};
}

// 断线恢复：未确认终态的一律转待核实，绝不自动重做——先查原执行结果。
export function restoreHive(persisted:{tasks:HiveTask[];rounds:HiveRound[]}){
  const tasks=persisted.tasks.map(t=>{
    const copy={...t};
    if(copy.state==="working"||copy.state==="queued")copy.state="needs-check";
    return copy;
  });
  return {tasks,rounds:persisted.rounds.map(r=>({...r,submissions:{...r.submissions}})),redispatch:[] as string[]};
}

// H9 dsh-Go 语义补强（对照 dsh-agent-rooms.test.mjs 行为规格，AGPL 零代码搬运，行为语义重写）
export function taskDigest(t:HiveTask):string{
  const state=t.suspended?"挂起":t.assignee?"已认领":"待认领";
  return `${t.id}「${t.deliverable}」${state}`+(t.assignee?` by ${t.assignee}`:"");
}
export function taskDetail(t:HiveTask,memberId:string):string|null{
  if(t.assignee!==memberId)return null;
  return t.detail??null;
}
export function hiveReassign(t:HiveTask,candidates:string[]):{ok:boolean;reason?:string}{
  const count=t.reassignCount??0;
  if(count>=1){ t.assignee=null; t.suspended=true; return {ok:false,reason:"已改派一次仍无人认领，挂起待主理人(suspended)，不循环改派"}; }
  const withdrawn=new Set(t.withdrawnBy??[]);
  const next=candidates.find(c=>!withdrawn.has(c)&&c!==t.assignee);
  if(!next){ t.assignee=null; t.suspended=true; return {ok:false,reason:"无可改派对象，挂起待主理人(suspended)"}; }
  t.assignee=next; t.reassignCount=count+1; t.version++;
  return {ok:true};
}
export interface InboxStep{name:string;done:boolean;result:string|null}
export interface RoomInbox{
  tasks:Map<string,{steps:InboxStep[];interrupted:boolean;memberId:string}>;
  waiting:Record<string,{reason:string;since:number}>;
  backlog:{id:string;title:string;assignee:string|null}[];
  nextFor(memberId:string):{id:string;title:string}|null;
}
export function roomInbox():RoomInbox{
  const inbox:RoomInbox={
    tasks:new Map(), waiting:{}, backlog:[],
    nextFor(memberId:string){
      if(!this.waiting[memberId])return null;
      const item=this.backlog.shift();
      return item?{id:item.id,title:item.title}:null;
    },
  };
  return inbox;
}
export function hiveInterrupt(inbox:RoomInbox,ev:{taskId:string;memberId:string;steps:InboxStep[]}){
  const kept=ev.steps.filter(s=>s.done);
  inbox.tasks.set(ev.taskId,{steps:kept,interrupted:true,memberId:ev.memberId});
}

// BotArk roomTasks supersede 语义（MIT 参照重写）：主理人插话且未点名执行人时，
// 其未完成任务标 superseded——陈旧任务不再期待交付，防止过时拆解空耗与冲突。
// 折光适配：仅人类（user/主理人）发言构成打断；席位自己发言不算。
// 审后不采用 coordinator 级联失败（违反席位独立性——登记于采用文档）。
export function hiveSupersedeCheck(task:HiveTask,msg:{author:string;human?:boolean;mentions:string[];at:number;taskId?:string}):{superseded:boolean}{
  if(task.state==="done"||task.state==="withdrawn"||task.state==="failed")return {superseded:false};
  if(msg.author!=="user"&&msg.human!==true)return {superseded:false};
  if(msg.taskId&&task.id!==msg.taskId)return {superseded:false};
  if(!task.assignee)return {superseded:false};
  if(msg.mentions.includes(task.assignee))return {superseded:false};
  task.state="failed";
  task.supersededDetail="已被新消息打断，本轮未执行(superseded)";
  task.version++;
  return {superseded:true};
}
