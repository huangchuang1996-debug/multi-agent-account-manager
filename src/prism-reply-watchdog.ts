// 回复看门狗+主动取消（BotArk replyWatchdog/grokRequests MIT 语义参照重写）。
// 双阈值：idle（无任何事件）3分钟判停，busy（平台报告执行中）宽限15分钟。
// 首次见typing起钟不即判；停止typing清钟。abort时主动cancelRequest通知远端释放资源。

export const REPLY_IDLE_LIMIT_MS=3*60_000;
export const REPLY_BUSY_LIMIT_MS=15*60_000;

export function createReplyWatchdog(now:()=>number){
  const lastEvent=new Map<string,number>();
  return {
    touch(botId:string){ lastEvent.set(botId,now()); },
    forget(botId:string){ lastEvent.delete(botId); },
    stalled(typingBotIds:readonly string[],isBusy:(id:string)=>boolean):string[]{
      const typing=new Set(typingBotIds);
      for(const id of [...lastEvent.keys()])if(!typing.has(id))lastEvent.delete(id);
      const out:string[]=[];
      for(const id of typing){
        const last=lastEvent.get(id);
        if(last===undefined){ lastEvent.set(id,now()); continue; } // 首次起钟
        const limit=isBusy(id)?REPLY_BUSY_LIMIT_MS:REPLY_IDLE_LIMIT_MS;
        if(now()-last>=limit)out.push(id);
      }
      return out;
    },
  };
}

interface RpcBridge{rpc(req:Record<string,unknown>):Promise<Record<string,unknown>>}
// abort 时主动通知远端取消——长请求不占远端资源；无 requestId 不构造取消通道。
export async function grokRpcWithCancel(
  bridge:RpcBridge,request:Record<string,unknown>&{requestId?:string},signal?:AbortSignal,
):Promise<Record<string,unknown>>{
  signal?.throwIfAborted();
  const pending=bridge.rpc(request);
  if(!signal||!request.requestId)return pending;
  let onAbort:()=>void;
  const cancelled=new Promise<never>((_,reject)=>{
    onAbort=()=>{
      void bridge.rpc({accountId:request.accountId,op:"cancelRequest",requestId:request.requestId}).catch(()=>undefined);
      reject(signal.reason);
    };
    if(signal.aborted)onAbort();
    else signal.addEventListener("abort",onAbort,{once:true});
  });
  try{
    return await Promise.race([pending,cancelled]);
  }finally{
    signal.removeEventListener("abort",onAbort!);
  }
}
