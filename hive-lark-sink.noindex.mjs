// 蜂巢daemon飞书sink:键编码(长键哈希保唯一)+ndjson全量listKeys+profile参数化。
// 独立可测——execFile注入fake可覆盖大表/长键/故障场景。
// listKeys契约(2026-12-19真机实证):lark-cli record-list json模式仅首页100条且无翻页参数,
// 必须--output <file> --format ndjson——lark-cli内部自动翻页全量落盘,每行{record_id,...字段平铺}。
import {createHash} from "node:crypto";
import {execFile as realExecFile} from "node:child_process";
import {readFile,unlink} from "node:fs/promises";
import {randomBytes} from "node:crypto";

// 飞书文本字段保守宽度90。超长键哈希化:前缀可辨+12位sha256保唯一(写读同一编码故一致)。
export function encodeKey(key,width=90){
  if(key.length<=width)return key;
  const h=createHash("sha256").update(key).digest("hex").slice(0,12);
  return `${key.slice(0,width-15)}#h${h}`;
}

export function createLarkSink(opts){
  const {larkExe,baseToken,tableId,profile,execFile=realExecFile}=opts;
  if(!larkExe||!baseToken||!tableId||!profile)throw Error("lark sink参数不全(larkExe/baseToken/tableId/profile必填)");
  function run(args){
    return new Promise((res,rej)=>{
      // 超时护栏:lark-cli挂起不得永久占住daemon写路径
      // args已含--format则尊重(ndjson模式)——否则默认json
      const fmt=args.includes("--format")?[]:["--format","json"];
      const child=execFile(larkExe,["--profile",profile,...args,"--as","user",...fmt],{maxBuffer:1<<22,timeout:60000},(e,so,se)=>{
        if(e)return rej(e);
        res(so);
      });
    });
  }
  return {
    async write(rec){
      const fields={"话题编号":encodeKey(rec.idemKey),"议题编号":rec.decisionId,"类型":`后台-${rec.kind}`,"状态":"已同步","发起席位":"daemon","参与席位":"","创建时间":String(rec.at)};
      await run(["base","+record-upsert","--base-token",baseToken,"--table-id",tableId,"--json",JSON.stringify(fields)]);
      return {ok:true};
    },
    // 全量拉取:--output ndjson模式lark-cli内部自动翻页——json模式仅首页100条会漏键致重启重放双写(H44-3审计;真机实证105行只拉100)
    // 限制:lark-cli ndjson单次requested_limit 2000——超2000行大表须先归档清理(如实登记)
    async listKeys(){
      // cwd相对路径+随机名:并发安全;用后删除
      const outFile=`hivelark-keys-${process.pid}-${randomBytes(4).toString("hex")}.ndjson`;
      try{
        await run(["base","+record-list","--base-token",baseToken,"--table-id",tableId,"--output",outFile,"--format","ndjson"]);
      }catch(e){
        await unlink(outFile).catch(()=>{});
        await unlink(outFile.replace(/\.ndjson$/,".manifest.json")).catch(()=>{});
        throw e;
      }
      let text="";
      try{text=await readFile(outFile,"utf8");}catch{}
      const keys=[];
      for(const line of text.split("\n")){
        if(!line.trim())continue;
        try{
          const rec=JSON.parse(line);
          const v=rec["话题编号"];
          if(typeof v==="string"&&v)keys.push(v);
        }catch{/*坏行跳过——不得因单行崩全盘*/}
      }
      await unlink(outFile).catch(()=>{});
      await unlink(outFile.replace(/\.ndjson$/,".manifest.json")).catch(()=>{});
      return keys;
    },
  };
}
