// 蜂巢常驻后台（H42 五店机部署层）：窗口关闭后后台继续。
// 对齐规划§02:启动时先从飞书找未完成事项(hydrate+restore),再进常驻循环;
// 心跳含最后成功时间——不承诺持续在线,如实报告最后成功。
// 事件源:指令文件(outbox目录的*.cmd.json)——飞书listen须授权后另接,分界如实。
import {createHiveBridge,type Persist} from "./prism-hive-bridge";
import {createFilePersist} from "./prism-file-persist";

export interface DaemonIO{
  read(f:string):string|null;
  append(f:string,t:string):void;
  write(f:string,t:string):void;
  rename(a:string,b:string):void;
  exists(f:string):boolean;
  mkdir(d:string):void;
  readdir(d:string):string[];
  unlink(f:string):void;
  now():number;
  log(msg:string):void;
}

export interface DaemonDeps{
  sink:{write(rec:unknown):Promise<{ok:boolean}>;listKeys?():Promise<string[]>};
  io:DaemonIO;
  dir:string;
  heartbeatMs?:number;
}

// 单轮:扫指令文件→逐个emit→成功则删除指令文件(指令幂等:同一文件内容重放结果相同,删失败重放无害)
export async function daemonTick(deps:DaemonDeps,bridge:ReturnType<typeof createHiveBridge>):Promise<{processed:number;failed:number}>{
  const cmdDir=deps.dir+"/commands";
  deps.io.mkdir(cmdDir);
  let processed=0,failed=0;
  for(const f of deps.io.readdir(cmdDir).filter(x=>x.endsWith(".cmd.json")).sort()){
    const path=cmdDir+"/"+f;
    try{
      const raw=deps.io.read(path);
      if(!raw){deps.io.unlink(path);continue;}
      const cmd=JSON.parse(raw.replace(/^\uFEFF/,"")) as {decisionId?:string;kind?:string;payload?:Record<string,unknown>;at?:number}; // Windows生态BOM容错(实测暴露:PowerShell Set-Content UTF8带BOM)
      if(!cmd.decisionId||!cmd.kind)throw new Error("指令缺decisionId/kind");
      if(!["decision","dispatch","delivery","review","reproposal"].includes(cmd.kind))throw new Error("未知kind: "+cmd.kind);
      await bridge.emit({decisionId:cmd.decisionId,kind:cmd.kind as "decision"|"dispatch"|"delivery"|"review"|"reproposal",payload:cmd.payload??{},at:cmd.at??deps.io.now()});
      deps.io.unlink(path);
      processed++;
    }catch(e){
      failed++;
      deps.io.log(`指令${f}失败:${String((e as Error)?.message??e).slice(0,120)}`);
    }
  }
  await bridge.flush().catch(()=>{});
  return {processed,failed};
}

export async function daemonStart(deps:DaemonDeps):Promise<{stop():void;restored:number;hydrated:boolean}>{
  const persist=createFilePersist(deps.dir+"/outbox/outbox.jsonl",{
    read:deps.io.read,append:deps.io.append,write:deps.io.write,rename:deps.io.rename,exists:deps.io.exists,mkdir:deps.io.mkdir,
  });
  const bridge=createHiveBridge({sink:deps.sink,persist:persist as unknown as Persist});
  // 启动恢复序列:hydrate(远端键防双写)→restore(落盘滞留重建)→flush(补写)
  let hydrated=false,restored=0;
  try{
    const h=await bridge.hydrate();
    hydrated=h.ok;
    const r=await bridge.restore();
    restored=r.restored;
    await bridge.flush();
  }catch(e){deps.io.log(`恢复序列异常:${String((e as Error)?.message??e).slice(0,120)}`);}
  const hbMs=deps.heartbeatMs??30000;
  let stopped=false;
  let lastSuccess=0;
  const loop=async()=>{
    while(!stopped){
      try{
        const t=await daemonTick(deps,bridge);
        if(t.failed===0)lastSuccess=deps.io.now();
        // 心跳如实:最后成功时间独立字段,即便当前故障也保留
        deps.io.write(deps.dir+"/logs/heartbeat.json",JSON.stringify({
          at:deps.io.now(),lastSuccessAt:lastSuccess||null,hydrated,restored,
          note:"at为心跳时间;lastSuccessAt为最后成功处理时间,长时间无新成功请以lastSuccessAt判断调度健康",
        }));
      }catch(e){deps.io.log(`tick异常:${String((e as Error)?.message??e).slice(0,120)}`);}
      await new Promise(r=>setTimeout(r,hbMs));
    }
  };
  void loop();
  return {stop(){stopped=true;},restored,hydrated};
}
