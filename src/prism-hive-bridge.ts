// 蜂巢→飞书自动化桥：蜂巢决策事件以统一决策编号写入飞书表。
// 幂等（事件键去重）、离线滞留（outbox 不丢）、恢复按序补写、
// 部分失败只重发失败项。sink 由调用方注入（生产=lark适配器，测试=fake）。

export type HiveEvent={
  decisionId:string;
  kind:"decision"|"dispatch"|"delivery"|"review"|"reproposal";
  payload:Record<string,unknown>;
  at:number;
  eventId?:string;
};
export type Sink={write(rec:HiveEvent&{idemKey:string}):Promise<{ok:boolean}>;listKeys?():Promise<string[]>};
export type Persist={
  append(rec:HiveEvent&{idemKey:string}):void;
  remove(idemKey:string):void;
  load():(HiveEvent&{idemKey:string})[];
};

export function createHiveBridge(opts:{sink:Sink;persist?:Persist}){
  const seen=new Set<string>();       // 幂等键：已接受（含滞留中）的事件不重复收
  const queue:(HiveEvent&{idemKey:string})[]=[];
  const keyOf=(e:HiveEvent)=>e.eventId??`${e.decisionId}|${e.kind}|${e.at}`;
  let hydrated=false; // 未 hydrate 确认的实例处于保守期：不直写，防恢复窗口双写
  let everHydrated=false;
  const remoteKeys=new Set<string>(); // hydrate确认的远端已同步键——flush时跳过防冗余写
  async function tryWrite(rec:HiveEvent&{idemKey:string}):Promise<boolean>{
    try{ await opts.sink.write(rec); return true; }catch{ return false; }
  }
  return {
    async emit(e:HiveEvent){
      const idemKey=keyOf(e);
      if(seen.has(idemKey))return {ok:true,deduped:true};
      seen.add(idemKey);
      const rec={...e,idemKey};
      opts.persist?.append(rec); // 先落盘后写——崩溃可恢复
      // 保守期语义：执行过hydrate的实例必须confirmed才直写；
      // 从未hydrate的单进程用法视同在线直写（无恢复语义）。
      if(queue.length===0&&(hydrated||!everHydrated)){
        const ok=await tryWrite(rec);
        if(ok){remoteKeys.add(idemKey);opts.persist?.remove(idemKey);return {ok:true};}
        queue.push(rec); // 写失败进滞留
        return {ok:false,queued:true};
      }
      queue.push(rec); // 有滞留时一律排队保序
      return {ok:false,queued:true};
    },
    async flush(){
      while(queue.length){
        // 远端已确认同步的键直接出队不重写——否则恢复场景会在飞书追加重复行
        if(remoteKeys.has(queue[0].idemKey)){ opts.persist?.remove(queue[0].idemKey); queue.shift(); continue; }
        const ok=await tryWrite(queue[0]);
        if(!ok)return {flushed:false,remaining:queue.length};
        remoteKeys.add(queue[0].idemKey);
        opts.persist?.remove(queue[0].idemKey);
        queue.shift();
      }
      return {flushed:true,remaining:0};
    },
    outbox(){ return queue.map(q=>({...q})); },
    // 崩溃恢复：从持久层重建outbox——已被hydrate确认的远端键跳过（防双写），
    // 其余按键序入队。须在hydrate之后调用（否则无从判断远端状态，全部保守入队）。
    async restore(){
      if(!opts.persist)return {restored:0,skipped:0};
      const recs=opts.persist.load();
      let restored=0,skipped=0;
      for(const rec of recs){
        if(remoteKeys.has(rec.idemKey)){ skipped++; opts.persist.remove(rec.idemKey); continue; }
        if(!queue.some(q=>q.idemKey===rec.idemKey)){ queue.push(rec); seen.add(rec.idemKey); restored++; }
      }
      queue.sort((a,b2)=>a.at-b2.at); // 崩溃乱序后按事件时刻重建顺序
      return {restored,skipped};
    },
    // 启动恢复：从sink回读已同步幂等键。失败则保持保守期（不直写）。
    async hydrate(){
      everHydrated=true;
      if(!opts.sink.listKeys){ hydrated=true; return {ok:true,keys:0,mode:"no-listKeys"}; }
      try{
        const keys=await opts.sink.listKeys();
        for(const k of keys){seen.add(k);remoteKeys.add(k);}
        hydrated=true;
        return {ok:true,keys:keys.length};
      }catch{
        hydrated=false;
        return {ok:false};
      }
    },
  };
}
