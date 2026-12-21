import { matches } from "./prism-intents";
import type { ManagerSnapshot } from "./types";
import { effectivePrismMembers, memberRoleId, teamGate } from "./prism-team";
import { evidenceJson } from "./prism-context";
import { categories, recall, recallForProject, safeExcerpt } from "./prism-memory";

export type Duty = {id:string; label:string; role:string; methods:boolean};
export type Turn = {id:string; speaker:string; text:string; receipt?:string; claim?:string; failed?:boolean};
export type ClaimTask = {members:string[]; labels:string[]; deliverable:string; decision?:string; submitting?:boolean};
export type Agenda = {tasks?:ClaimTask[]; id:string; topic:string; evidence:string; project:string; turns:Turn[]; proposal:string; decision?:string; created:number};
export type Ask = (role:string,question:string,evidence:string,onReceipt?:(v:string)=>void)=>Promise<string>;

export function duties(s:ManagerSnapshot):Duty[]{
  if(!teamGate(s).canAdmin) return [];
  const rows=effectivePrismMembers(s).map(m=>({id:m.id, label:m.name+" · "+m.title,role:m.id==="research-grok"?"grok":m.id==="strategy-dot"?"dot":memberRoleId(m), methods:m.methodEnabled}));
  for(const [key,pattern,label] of [
    ["dot",/视觉创意|生图/,"Dot · 视觉创意"],
    ["grok",/趋势研究|趋势研判/,"Grok · 趋势研究"],
  ] as const){
    if(!rows.some(r=>r.role===key || pattern.test(r.label)) && s.accounts?.some(a=>a.providerId===key))
      rows.push({id:key,label,role:key,methods:false});
  }
  if(!rows.some(r=>r.role==="lead")) rows.unshift({id:"director",label:"林岚 · 总控",role:"lead",methods:false});
  return rows;
}

const specialty:Record<string,string>={
  "merchant-ops":"列出门店后台应核对的筛选范围、缺失字段或分母，向内容组提出一个具体问题。",
  social:"设计可比竞品样本与异常值排除规则，注明来源要求。",
  film:"针对视频开场，写出一组仅改变一个变量的镜头对照。",
  edit:"从剪辑节奏给出一个可量化的对照测试。",
  red:"针对小红书给出两条具体标题或封面假设，说明如何衡量。",
  visual:"提出一项视觉层级调整，说明需要保留的原素材。",
  dot:"只提出生图备选设计和验图条件，不调用电脑。",
  grok:"提出一个可能推翻当前判断的外部趋势或反例。",
  copy:"给出卖点表述和验收标准，避免没有依据的承诺。",
  product:"检查从浏览到下单的路径，指定验证步骤。",
  motion:"指出需要用动效解释的信息及评价指标。"
};
export function plan(roster:Duty[], topic:string, mode:string) {
  const lead=roster.find(r=>r.role==="lead");
  const audit=roster.find(r=>r.role==="audit");
  if(mode.startsWith("one/"))return [roster.filter(r=>r.id===mode.slice(4))].filter(x=>x.length);
  const workers=roster.filter(r=>!["lead","audit"].includes(r.role));
  const relevant=matches(topic).flatMap(([role])=>workers.filter(r=>r.role===role ||
    role==="merchant-ops" && /商家经营|门店经营|五店经营|投放分析/.test(r.label)));
  const peers=mode==="all"?workers:[...new Set(relevant)].slice(0,5);
  const discovery=peers.filter(r=>["merchant-ops","social","grok"].includes(r.role));
  return [discovery,peers.filter(r=>!discovery.includes(r)),audit&&(peers.length || /复算|复核|主审|再核|审稿|独立检查|验收|核一遍|把关|过审|检查一遍/.test(topic))?[audit]:[],lead?[lead]:[]].filter(x=>x.length);
}

export function discussionPreview(roster:Duty[],a:Agenda,mode:string){
  const rounds=plan(roster,a.topic,mode), selected=rounds.flat();
  const missing=[!a.topic.trim()&&"议题",!a.project&&"执行项目",!a.evidence.trim()&&"本轮依据",!selected.length&&"可用岗位"].filter(Boolean);
  const hint=mode==="smart" && a.topic.trim() && !selected.some(r=>!["lead","audit"].includes(r.role))
    ?"未匹配专项岗位，可补充关键词或点选岗位。":mode!=="smart"||!a.topic.trim()?"":!selected.some(r=>r.role==="audit")?"缺少独立主审岗位。":"";
  return {rounds,selected,missing,hint};
}

export function references(s:ManagerSnapshot,a:Agenda,general:boolean){
  if(!teamGate(s).canAdmin || !a.topic.trim() || !a.project)return [];
  const found=recallForProject(s,a.topic,a.project).filter(m=>
    safeExcerpt(m) && m.excerpt.trim() && (general?
      !m.group && ["offline","codex","methods"].includes(m.kind):
      m.group===a.project && ["review","decision"].includes(m.kind)));
  return found.slice(0,3).map(m=>{
    const source=general?"通用参考 · "+m.origin:"本项目 · "+categories[m.kind]+(m.evidence?" · "+m.evidence:"");
    return "【"+source+"】"+m.title.slice(0,70)+" · "+m.excerpt.slice(0,220);
  });
}

export function startAgenda(topic:string,evidence:string,project=""):Agenda{
  return {id:crypto.randomUUID(),topic:topic.trim().slice(0,200),evidence:evidence.trim().slice(0,3000),
    project,turns:[],proposal:"",created:Date.now()};
}
function sources(s:ManagerSnapshot,a:Agenda,r:Duty){
  if(!r.methods || s.settings.roleMethodInjectionEnabled===false)return "";
  const method=recall(s,a.topic,"methods","",r.role).find(m=>safeExcerpt(m) && m.score>=0.09);
  return method?evidenceJson({来源:"该岗位启用的方法",摘录:method.excerpt.slice(0,340)}):"";
}

export async function discuss(s:ManagerSnapshot,a:Agenda,rounds:Duty[][],ask:Ask,active:()=>boolean,
  changed:()=>void,follow=""){
  if(!teamGate(s).canAdmin || !a.topic || a.decision || a.tasks?.length) throw Error("请检查议题和提报状态");
  if(!safeExcerpt({title:a.topic,body:a.evidence+"\n"+follow,origin:"议题"}))throw Error("请移除凭据或控制指令再讨论");
  const start=a.turns.length;
  for(const round of rounds){
    if(!active())return;
    const prior=a.turns.filter(t=>!t.failed && safeExcerpt({title:t.speaker,body:t.text,origin:"讨论"})).slice(-16);
    const exchange=prior.map(t=>evidenceJson({发言:t.speaker,摘要:t.text.slice(0,210)})).join("\n");
    const queue=[...round];
    async function work(){
      while(queue.length && active()){
        const r=queue.shift()!;
        const role=r.role==="audit"?"独立复算，点名质疑一条建议，指出证据缺口，不代替实际验收。":
          r.role==="lead"?"汇总分歧、建议责任人和期限、指标、观察期及停止条件，列出需主理人决定的事项。":
          (specialty[r.role]??"结合本岗位给出可验证建议。")+
          "已有同事发言时回应一个具体观点，不重复汇报指标。能承接时另起一行写【拟认领】 具体交付物，无法承接则说明缺口。";
        const question="围绕本轮议题发言。"+role+"区分事实和推断，引用材料编号，通用参考仅供提出假设，不能当作项目实测。信息不足明确缺项。不要声称已执行，限200字。"+
          "\n议题 "+a.topic+(follow?"\n本轮追问 "+follow:"");
        const data=[a.evidence?evidenceJson({材料:1,摘录:a.evidence}):"",sources(s,a,r),exchange].filter(Boolean).join("\n");
        const turn:Turn={id:r.id,speaker:r.label,text:""};
        try{
          const text=(await ask(r.label,question,data,v=>turn.receipt=v)).trim();
          if(!text || !safeExcerpt({title:r.label,body:text,origin:"回应"}))throw Error("无有效回应");
          turn.text=text.slice(0,1400);
          if(!["lead","audit"].includes(r.role))turn.claim=claimLine(turn.text);
          if(r.role==="lead" && active())a.proposal=turn.text.slice(0,1200);
        }catch(error){
          const message=error instanceof Error?error.message:String(error);
          turn.failed=true;
          turn.text=/^模型(?:返回 HTTP |服务错误)/.test(message)?message.slice(0,220):"本轮未收到可用发言，可单独重试。";
        }
        if(!active())return;
        a.turns.push(turn);
        changed();
      }
    }
    await Promise.all(Array.from({length:Math.min(queue.length,3)},work));
    if(!a.turns.slice(start).some(t=>!t.failed))break;
  }
}

export function claimLine(text:string) {
  const claim=text.match(/^[ \t]*(?:【拟认领】|「拟认领」|拟认领[：:])[ \t]*([^\r\n]+)$/m)?.[1]?.trim();
  return claim && claim.length>=2 && claim.length<=140?claim:undefined;
}

export function decisionArgs(a:Agenda){
  if(a.decision || a.tasks?.length || !a.topic || !a.proposal.trim() || !a.evidence.trim() || !a.project)
    throw Error("请补齐议题、材料、调优方案并选择执行项目");
  if(!safeExcerpt({title:a.topic,body:a.proposal+"\n"+a.evidence,origin:"提案"})) throw Error("请清理敏感信息与控制指令");
  const claims=Array.from(new Map(a.turns.filter(t=>t.claim && !t.failed)
    .map(t=>[t.id,t.speaker+"拟认领 "+t.claim])).values());
  return {groupId:a.project,brief:{area:"智库",title:a.topic.slice(0,100).trim(),evidence:a.evidence.trim().slice(0,1200).trim(),
    proposal:a.proposal.trim().slice(0,1200).trim(),impact:claims.join("\n").slice(0,600).trim(),
    question:"是否按所选执行人、复盘人和观察指标启动本方案？"}};
}
