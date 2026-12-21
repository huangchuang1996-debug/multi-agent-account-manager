// 消息流 watermark 续传（BotArk grokWatchManager MIT 语义参照重写）。
// 回执恢复核心：重启后从持久水位续传——重放丢弃、跳号标缺口补拉、
// 缺口期水位不提前。序号为字符串但按数值语义比较（maxSeqStr 教训：字典序 9>10 误判）。

function seqNum(s:string):bigint{
  if(!/^\d{1,30}$/.test(s))throw new Error("序号须为十进制数字串: "+s.slice(0,40));
  return BigInt(s);
}
export interface WatermarkTracker{
  watermark():string;
  ingest(frame:{seq:string}):{action:"accept"|"duplicate"|"gap";missing?:string[]};
}
export function createWatermarkTracker(init:{agent:string;session:string;persisted?:string}):WatermarkTracker{
  void init.agent; void init.session; // 每 (agent,session) 一实例，由调用方分键管理
  let wm=init.persisted&&/^\d+$/.test(init.persisted)?init.persisted:"0";
  const pending=new Map<string,undefined>(); // 缺口期先到的未来帧登记，补拉后可重投
  return {
    watermark(){ return wm; },
    ingest(frame:{seq:string}){
      const cur=seqNum(wm), inc=seqNum(frame.seq);
      if(inc<=cur)return {action:"duplicate"};
      if(inc===cur+1n){
        wm=frame.seq;
        pending.delete(frame.seq);
        return {action:"accept"};
      }
      // 跳号：标缺口，登记未来帧，水位不提前
      pending.set(frame.seq,undefined);
      const missing:string[]=[];
      for(let s=cur+1n;s<inc;s++)missing.push(s.toString());
      return {action:"gap",missing};
    },
  };
}
