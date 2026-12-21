// 五店机蜂巢后台入口(node运行时):IO适配node:fs,lark sink走lark-cli.exe。
// 用法: node hive-daemon.js <dir> [--lark-exe PATH --base-token X --table-id Y --lark-profile P]
// 无lark参数时sink为本地文件(outbox.ndjson追加)——未授权期的如实降级,不冒充飞书。
// 冷启动加固:单实例锁(双开拒绝)+lark hydrate网络重试(网络晚于程序就绪时撑住)。
const fs=require("node:fs");
const path=require("node:path");
const dir=process.argv[2]||"D:\\prism-lab\\runtime";
function argOf(name){const i=process.argv.indexOf(name);return i>0?process.argv[i+1]:null;}
const LARK_EXE=argOf("--lark-exe"),BASE=argOf("--base-token"),TABLE=argOf("--table-id");
const PROFILE=argOf("--lark-profile");
const io={
  read(f){try{return fs.readFileSync(f,"utf8");}catch{return null;}},
  append(f,t){fs.appendFileSync(f,t);},
  write(f,t){fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,t);},
  rename(a,b){fs.renameSync(a,b);},
  exists(f){return fs.existsSync(f);},
  mkdir(d){fs.mkdirSync(d,{recursive:true});},
  readdir(d){try{return fs.readdirSync(d);}catch{return [];}},
  unlink(f){try{fs.unlinkSync(f);}catch{}},
  now(){return Date.now();},
  log(m){const line=`${new Date().toISOString()} ${m}\n`;fs.mkdirSync(path.join(dir,"logs"),{recursive:true});fs.appendFileSync(path.join(dir,"logs","daemon.log"),line);process.stdout.write(line);},
};
// 单实例锁:lock文件含pid,启动时核验——pid活则拒开第二实例(Boot触发+手动可能并发)
function acquireLock(){
  const lockPath=path.join(dir,"daemon.lock");
  try{
    if(fs.existsSync(lockPath)){
      const old=parseInt(fs.readFileSync(lockPath,"utf8"),10);
      if(old){
        try{process.kill(old,0);return {ok:false,oldPid:old};}catch{/*pid已死,锁失效*/}
      }
    }
  }catch{/*锁读失败按无锁继续——不得因锁文件损坏拒启动*/}
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(lockPath,String(process.pid));
  return {ok:true,lockPath};
}
import {daemonStart} from "./src/prism-hive-daemon";
import {createLarkSink} from "./hive-lark-sink.noindex.mjs";
export async function main(){
  const lock=acquireLock();
  if(!lock.ok){io.log(`单实例锁拒绝:pid=${lock.oldPid}仍在运行,本实例退出`);process.exit(2);}
  io.log(`单实例锁获取:pid=${process.pid}`);
  let sink;
  if(LARK_EXE&&BASE&&TABLE){
    if(!PROFILE){io.log("fatal:--lark-profile缺省(不再默认硬编码)");process.exit(1);}
    sink=createLarkSink({larkExe:LARK_EXE,baseToken:BASE,tableId:TABLE,profile:PROFILE});
    io.log("sink=真实飞书(lark-cli)");
  }else{
    fs.mkdirSync(path.join(dir,"outbox"),{recursive:true});
    const sinkPath=path.join(dir,"outbox","sink.ndjson");
    sink={
      async write(rec){fs.appendFileSync(sinkPath,JSON.stringify(rec)+"\n");return {ok:true};},
      // listKeys必填——否则hydrate拿不到已写键,重启后重放同键双写(五店机实测暴露)
      async listKeys(){
        let txt="";try{txt=fs.readFileSync(sinkPath,"utf8");}catch{return [];}
        return txt.split("\n").filter(Boolean).map(l=>{try{return JSON.parse(l).idemKey;}catch{return null;}}).filter(Boolean);
      },
    };
    io.log("sink=本地文件(outbox/sink.ndjson)——lark未授权期降级,不冒充飞书");
  }
  // 网络晚就绪重试:hydrate失败(网络未起/lark未授权)不致命——daemon仍驻留,事件滞留outbox待flush
  // tick循环(15s)内含bridge.flush——网络晚就绪/临时故障时滞留事件自动重试补写,无需额外观测。
  const h=await daemonStart({sink,io,dir,heartbeatMs:15000});
  io.log(`daemon启动:hydrated=${h.hydrated} restored=${h.restored}`);
  process.on("SIGTERM",()=>{h.stop();process.exit(0);});
}
main().catch(e=>{io.log("fatal:"+e.message);process.exit(1);});
