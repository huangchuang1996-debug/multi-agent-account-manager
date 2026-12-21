// H48-D 跨平台本地语义提供方注入层。这里不内置第二套业务库、不默认外呼、
// 不假设 Windows/macOS 已经有模型；只把已验证候选注入统一 Embedder 契约。
// Windows 侧若主线核实 Foundry Local / 其他本地 OpenAI 兼容服务，可用
// createLoopbackOpenAIEmbedder 注入；未注入或探测失败必须关键词降级。

import type {Embedder,EmbeddingProbe} from "./prism-knowledge";

declare const process:any;

export type ProbeableEmbedder=Embedder&{probe():Promise<EmbeddingProbe>};
export type EmbeddingCandidate=ProbeableEmbedder&{platforms?:readonly string[];name?:string};
export type CrossPlatformEmbedderOpts={
  platform?:string;
  candidates:EmbeddingCandidate[];
  missingReason?:string;
  probeCacheMs?:number;
  now?:()=>number;
};
type FetchReply={ok:boolean;status:number;json():Promise<unknown>;text?():Promise<string>};
type FetchLike=(url:string,init?:{method?:string;headers?:Record<string,string>;body?:string;signal?:unknown})=>Promise<FetchReply>;
export type LoopbackOpenAIEmbedderOpts={
  endpoint:string;
  model:string;
  dimensions?:number;
  version?:string;
  provider?:string;
  fetchImpl?:FetchLike;
  timeoutMs?:number;
};

function currentPlatform(){
  return typeof process==="undefined"?"unknown":String(process.platform??"unknown");
}
function candidateName(c:EmbeddingCandidate,idx:number){
  return c.name??c.provider??`candidate-${idx+1}`;
}
function probeUnavailable(reason:string){
  return /^(?:未配置|语义模型不可用)/.test(reason)?reason:`语义模型不可用：${reason}`;
}
export function createCrossPlatformEmbedder(opts:CrossPlatformEmbedderOpts):ProbeableEmbedder{
  const platform=opts.platform??currentPlatform();
  const cacheMs=opts.probeCacheMs??5000;
  const nowFn=opts.now??Date.now;
  let selected:EmbeddingCandidate|null=null;
  let cached:EmbeddingProbe|null=null;
  let cachedAt=-Infinity;
  async function select():Promise<EmbeddingProbe>{
    const details:string[]=[];
    for(let i=0;i<opts.candidates.length;i++){
      const c=opts.candidates[i];
      const name=candidateName(c,i);
      if(c.platforms?.length&&!c.platforms.includes(platform)){
        details.push(`${name}:不支持${platform}`);
        continue;
      }
      try{
        const p=await c.probe();
        if(p.available){
          selected=c;
          return {
            available:true,
            provider:p.provider??c.provider,model:p.model??c.model,
            dimensions:p.dimensions??c.dimensions,version:p.version??c.version,
          };
        }
        details.push(`${name}:${p.reason??"探测不可用"}`);
      }catch(e){
        details.push(`${name}:${String((e as Error)?.message??e)}`);
      }
    }
    selected=null;
    const base=opts.missingReason??`${platform} 未注入已验证的本地语义提供方，使用关键词降级`;
    return {available:false,reason:details.length?`${base}（${details.join("；")}）`:base};
  }
  const api:ProbeableEmbedder={
    get provider(){return selected?.provider??"cross-platform-local-unavailable";},
    get model(){return selected?.model??"unavailable";},
    get dimensions(){return selected?.dimensions??0;},
    get version(){return selected?.version??"unavailable";},
    async probe(){
      const now=nowFn();
      if(cached&&now-cachedAt<cacheMs)return cached;
      cached=await select();
      cachedAt=now;
      return cached;
    },
    async embed(texts:string[]){
      const p=await api.probe();
      if(!p.available||!selected)throw new Error(p.reason??"跨平台本地语义提供方不可用");
      try{
        return await selected.embed(texts);
      }catch(e){
        cachedAt=-Infinity;
        throw e;
      }
    },
  };
  return api;
}

function loopbackUrl(endpoint:string){
  let u:URL;
  try{u=new URL(endpoint);}catch{throw new Error("本地 embedding endpoint 不是有效 URL");}
  const host=u.hostname.replace(/^\[|\]$/g,"");
  if(!["localhost","127.0.0.1","::1"].includes(host))throw new Error("embedding endpoint 只允许 loopback 本机地址，禁止默认外呼");
  if(!["http:","https:"].includes(u.protocol))throw new Error("embedding endpoint 仅支持 http/https loopback");
  return u.toString();
}
function asVectors(raw:unknown,expected:number){
  const data=(raw as {data?:unknown})?.data;
  if(!Array.isArray(data)||data.length!==expected)throw new Error("loopback embedding 返回数量不符");
  const rows=data.map((x,i)=>{
    const row=x as {embedding?:unknown;index?:number};
    if(row.index!=null&&row.index!==i)throw new Error("loopback embedding 返回顺序不符");
    if(!Array.isArray(row.embedding)||row.embedding.some(v=>typeof v!=="number"||!Number.isFinite(v)))throw new Error("loopback embedding 返回向量非法");
    return row.embedding as number[];
  });
  const dim=rows[0]?.length??0;
  if(!dim||rows.some(r=>r.length!==dim))throw new Error("loopback embedding 返回维度不一致");
  return {vectors:rows,dimensions:dim};
}
export function createLoopbackOpenAIEmbedder(opts:LoopbackOpenAIEmbedderOpts):ProbeableEmbedder{
  const endpoint=loopbackUrl(opts.endpoint);
  const timeoutMs=opts.timeoutMs??10000;
  const api:ProbeableEmbedder={
    provider:opts.provider??"loopback-openai-compatible",
    model:opts.model,
    dimensions:opts.dimensions??0,
    version:opts.version??"loopback-unversioned",
    async probe(){
      try{
        await request(["语义探针"]);
        return {available:true,provider:api.provider,model:api.model,dimensions:api.dimensions,version:api.version};
      }catch(e){
        return {available:false,reason:probeUnavailable(String((e as Error)?.message??e))};
      }
    },
    async embed(texts:string[]){
      const r=await request(texts);
      return r.vectors;
    },
  };
  async function request(texts:string[]){
    const fetchImpl=opts.fetchImpl??(globalThis as {fetch?:FetchLike}).fetch;
    if(!fetchImpl)throw new Error("当前运行时没有 fetch，不能探测 loopback embedding");
    const AbortSignalCtor=(globalThis as {AbortSignal?:{timeout?:((ms:number)=>unknown)}}).AbortSignal;
    const signal=timeoutMs>0?AbortSignalCtor?.timeout?.(timeoutMs):undefined;
    const res=await fetchImpl(endpoint,{
      method:"POST",
      headers:{"content-type":"application/json"},
      body:JSON.stringify({model:opts.model,input:texts}),
      signal,
    });
    if(!res.ok)throw new Error(`loopback embedding HTTP ${res.status}`);
    const parsed=asVectors(await res.json(),texts.length);
    if(api.dimensions&&api.dimensions!==parsed.dimensions)throw new Error(`loopback embedding 维度 ${parsed.dimensions} 与声明 ${api.dimensions} 不符`);
    api.dimensions=parsed.dimensions;
    return parsed;
  }
  return api;
}
