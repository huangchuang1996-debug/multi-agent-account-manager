// lark-cli 真实适配器：把受控写入流程接到已授权 lark-cli 工具。
// 实证依据（H6/H7）：upsert 不带 record-id=新建；写后读回存在秒级最终
// 一致性窗口——读回必须重试，见到写入值才确认，超窗进隔离不冒充成功。
// 生产环境 exec 由 Tauri shell 注入；凭据不出 lark-cli 加密存储，本模块不经手。

import type { FeishuAdapter, Metrics } from "./prism-feishu-store";

export type ExecFn=(bin:string,args:string[])=>Promise<{stdout:string}>;
export interface LarkAdapterOpts{
  exec:ExecFn; profile:string; baseToken:string; tableId:string;
  metricFields:string[];
  readbackRetry?:{times:number;delayMs:number};
  bin?:string;
}
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));

export function larkCliAdapter(opts:LarkAdapterOpts):FeishuAdapter{
  const bin=opts.bin??"lark-cli";
  const retry=opts.readbackRetry??{times:3,delayMs:2000};
  const base=["--profile",opts.profile,"base"];
  async function call(args:string[]):Promise<unknown>{
    const out=await opts.exec(bin,[...base,...args,"--as","user","--format","json"]);
    const x=JSON.parse(out.stdout) as {ok?:boolean;error?:{message?:string}};
    if(!x.ok)throw new Error("lark-cli: "+(x.error?.message??"unknown"));
    return (x as {data?:unknown}).data;
  }
  // H15实证修正：关键词搜索不适用六元组精确匹配；record-list --filter-json
  // 才是过滤查询通道，且 condition value 必须是字符串（数组被拒，800010507）。
  function searchKey(key:string){
    return call(["+record-list","--base-token",opts.baseToken,"--table-id",opts.tableId,
      "--filter-json",JSON.stringify({conjunction:"and",conditions:[{field_name:"定位键",operator:"is",value:key}]}),
      "--format","json"]);
  }
  // H16修正：call() 已解包 x.data；list输出矩阵在 data.data、fields在 data.fields——
  // rowsOf 收到的是 x.data 本体，矩阵即 .data（此前多解一层致 read 永远 null，
  // 真实冒烟暴露：同一定位键被重复新建3行，六元组唯一性被突破）。
  function rowsOf(data:unknown):{recordId:string|null;metrics:Metrics;revision:number}{
    const d=data as {data?:unknown[][];fields?:string[];record_id_list?:string[]};
    const rows=(d?.data??[]) as unknown[][];
    const fields=(d?.fields??[]) as string[];
    if(!rows.length)return {recordId:null,metrics:{},revision:0};
    const row=rows[0] as unknown[];
    const metrics:Metrics={};
    for(const f of opts.metricFields){
      const i=fields.indexOf(f);
      if(i>=0){ const v=row[i]; metrics[f]=typeof v==="number"?v:null; }
    }
    const ri=fields.indexOf("写入方版本");
    const revision=ri>=0&&typeof row[ri]==="number"?row[ri] as number:0;
    const ids=d?.record_id_list??[];
    return {recordId:ids[0]??null,metrics,revision};
  }
  const lastRecordId=new Map<string,string>();
  const lastWrittenRev=new Map<string,number>();
  function fieldsOf(data:unknown):{metrics:Metrics;revision:number;exists:boolean}{
    const d=data as {data?:unknown[][];fields?:string[]};
    const rows=(d?.data??[]) as unknown[][];
    const fields=(d?.fields??[]) as string[];
    const row=(rows[0]??[]) as unknown[];
    const exists=rows.length>0&&row.length>0;
    const metrics:Metrics={};
    for(const f of opts.metricFields){
      const i=fields.indexOf(f);
      if(i>=0){ const v=row[i]; metrics[f]=typeof v==="number"?v:null; }
    }
    const ri=fields.indexOf("写入方版本");
    const revision=ri>=0&&typeof row[ri]==="number"?row[ri] as number:0;
    return {metrics,revision,exists};
  }
  return {
    async read(key:string){
      const data=await searchKey(key);
      const r=rowsOf(data);
      if(!r.recordId)return null;
      return {metrics:r.metrics,revision:r.revision,source:"prism-controlled"};
    },
    async write(key:string,value:{metrics:Metrics;source:string},expectedRevision:number){
      void expectedRevision;
      const data=await searchKey(key);
      const r=rowsOf(data);
      const fields:Record<string,unknown>={"定位键":key,"写入方版本":(r.revision||0)+1,...value.metrics};
      const args=["+record-upsert","--base-token",opts.baseToken,"--table-id",opts.tableId,"--json",JSON.stringify(fields)];
      if(r.recordId)args.push("--record-id",r.recordId);
      const out=await call(args) as {record?:{record_id_list?:string[]}};
      const rid=r.recordId??out?.record?.record_id_list?.[0]??null;
      if(rid)lastRecordId.set(key,rid);
      const newRev=(r.revision||0)+1;
      lastWrittenRev.set(key,newRev);
      return {ok:true,revision:newRev};
    },
    async readback(key:string){
      const rid=lastRecordId.get(key);
      if(!rid)return null;
      const want=lastWrittenRev.get(key)??1;
      let lastSeen:{metrics:Metrics;revision:number}|null=null;
      for(let i=0;i<retry.times;i++){
        const data=await call(["+record-get","--base-token",opts.baseToken,"--table-id",opts.tableId,"--record-id",rid]);
        const f=fieldsOf(data);
        if(f.exists)lastSeen=f;
        if(f.revision>=want)return f; // 见到写入版本即穿透确认
        if(i<retry.times-1)await sleep(retry.delayMs);
      }
      return lastSeen; // 超窗返回最后所见旧版本，由 controlledWrite 比对判隔离
    },
  };
}
