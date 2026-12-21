// 定向唤醒上下文构造（BotArk turnPrompt MIT 语义参照重写，适配折光蜂巢）。
// 水位裁剪+最近20条窗口控成本；水位外人类指令补漏不错过任务本体；
// bot工具请求降噪；窗口外触发消息单独补入。
// HANDOFF/FINAL协调机制不采用（与蜂巢显式派单双轨冲突，登记）。

export type CtxMessage={id:string;author:string;text:string;human?:boolean;toolRequest?:boolean};
export type CtxRoom={messages:CtxMessage[];brief:string};
const WINDOW=20;

export function buildTurnContext(opts:{
  room:CtxRoom; cursor:number; memberName:string; trigger?:CtxMessage;
}):string{
  const {room,cursor}=opts;
  const msgs=room.messages;
  const start=Math.max(cursor,msgs.length-WINDOW,0);
  // 简报补漏（BotArk原语义）：最后一条人类消息落在[cursor,start)才补——
  // 在窗口内则已含入recent；在cursor前则属已读。
  let briefText=room.brief;
  let lastHumanIdx=-1;
  for(let i=msgs.length-1;i>=0;i--)if(msgs[i].human){lastHumanIdx=i;break;}
  if(lastHumanIdx>=cursor&&lastHumanIdx<start&&lastHumanIdx>=0){
    const m=msgs[lastHumanIdx];
    briefText=`[${m.author}] ${m.text}`;
  }
  const recent=msgs.slice(start).filter(m=>!m.toolRequest);
  const lines=recent.map(m=>`[${m.author}] ${m.text}`);
  const parts:string[]=[];
  if(briefText)parts.push(`任务简报: ${briefText}`);
  // 窗口外触发消息单独补入
  if(opts.trigger&&!recent.some(m=>m.id===opts.trigger!.id))
    parts.push(`指派消息: [${opts.trigger.author}] ${opts.trigger.text}`);
  if(lines.length)parts.push(`近期讨论:\n${lines.join("\n")}`);
  return parts.join("\n\n");
}
