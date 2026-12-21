// 发送在途去重+超时占槽+迟到修正（BotArk delivery.ts MIT 语义参照重写）。
// 防双发核心：同消息发送中拒绝并发；UI超时后原发送仍占槽直至传输落定；
// 迟到结果经回调修正已展示状态，而非盲目重发。

export function createInFlightSet(){
  const ids=new Set<string>();
  return {
    enter(id:string){ if(ids.has(id))return false; ids.add(id); return true; },
    leave(id:string){ ids.delete(id); },
  };
}

// 槽位token化：finish只清自己的槽——超时重试交错时旧token不得误清新槽。
export function createDeliveryAttempts(){
  const attempts=new Map<string,symbol>();
  return {
    begin(key:string){
      if(attempts.has(key))return undefined;
      const id=Symbol();
      attempts.set(key,id);
      return id;
    },
    isCurrent(key:string,id:symbol){ return attempts.get(key)===id; },
    finish(key:string,id:symbol){
      if(attempts.get(key)===id)attempts.delete(key);
    },
  };
}

export class SendTimeoutError extends Error{
  constructor(){ super("发送超时，可能已经送达；重试前先确认对方是否收到"); this.name="SendTimeoutError"; }
}

// 竞速超时：超即reject，但迟到结果仍回调onLate——调用方据以修正状态而非重发。
export function withTimeout<T>(
  promise:Promise<T>,ms:number,
  onLate?:(outcome:{ok:true;value:T}|{ok:false;error:unknown})=>void,
):Promise<T>{
  return new Promise<T>((resolve,reject)=>{
    let timedOut=false;
    const timer=setTimeout(()=>{
      timedOut=true;
      reject(new SendTimeoutError());
    },ms);
    promise.then(
      value=>{
        clearTimeout(timer);
        if(timedOut)onLate?.({ok:true,value});
        else resolve(value);
      },
      error=>{
        clearTimeout(timer);
        if(timedOut)onLate?.({ok:false,error});
        else reject(error);
      },
    );
  });
}
