// macOS Apple NaturalLanguage 本地词向量适配器。仅使用系统已安装模型资产，
// 不联网下载、不调用外部服务、不产生新增费用。输出真实模型维数与 revision；
// 资产不可用时由调用方明确降级为关键词检索。

import type {Embedder,EmbeddingProbe} from "./prism-knowledge";

declare const process:any;

const SWIFT_SOURCE=String.raw`import NaturalLanguage
import Foundation

let inputData = FileHandle.standardInput.readDataToEndOfFile()
var texts: [String] = []
if inputData.count > 0,
   let obj = try? JSONSerialization.jsonObject(with: inputData) as? [String: Any],
   let arr = obj["texts"] as? [String] {
  texts = arr
}
func emit(_ obj: [String: Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: obj),
     let text = String(data: data, encoding: .utf8) {
    print(text)
  }
}
guard let embedding = NLEmbedding.wordEmbedding(for: .simplifiedChinese) else {
  emit(["ok": false, "error": "NLEmbedding simplifiedChinese unavailable"])
  exit(2)
}
func sentenceVector(_ text: String) -> [Double] {
  var sum = Array(repeating: 0.0, count: embedding.dimension)
  var count = 0.0
  func add(_ vector: [Double], weight: Double) {
    count += weight
    for i in 0..<min(embedding.dimension, vector.count) { sum[i] += vector[i] * weight }
  }
  let tokenizer = NLTokenizer(unit: .word)
  tokenizer.string = text
  tokenizer.setLanguage(.simplifiedChinese)
  tokenizer.enumerateTokens(in: text.startIndex..<text.endIndex) { range, _ in
    let token = String(text[range]).trimmingCharacters(in: .whitespacesAndNewlines)
    if token.isEmpty { return true }
    if let vector = embedding.vector(for: token) {
      add(vector, weight: 1.0)
    } else if token.count > 1 {
      var hit = 0
      for ch in token {
        if let vector = embedding.vector(for: String(ch)) { add(vector, weight: 0.35); hit += 1 }
      }
      if hit == 0, let vector = embedding.vector(for: token.lowercased()) { add(vector, weight: 0.5) }
    }
    return true
  }
  guard count > 0 else { return sum }
  return sum.map { $0 / count }
}
let vectors = texts.map { sentenceVector($0) }
emit([
  "ok": true,
  "provider": "apple-natural-language",
  "model": "NLEmbedding.wordEmbedding.zh-Hans.mean-pooled",
  "dimension": embedding.dimension,
  "revision": embedding.revision,
  "vectors": vectors
])
`;

type SwiftReply={ok?:boolean;error?:string;dimension?:number;revision?:number;vectors?:number[][]};
function builtin(name:string):any{
  if(typeof process==="undefined"||typeof process.getBuiltinModule!=="function")throw new Error("node builtin unavailable");
  return process.getBuiltinModule(name);
}
async function runSwift(texts:string[],swiftBin:string):Promise<SwiftReply>{
  const fs=builtin("node:fs");
  const os=builtin("node:os");
  const path=builtin("node:path");
  const cp=builtin("node:child_process");
  const script=path.join(os.tmpdir(),"h48-nl-embed.swift");
  fs.writeFileSync(script,SWIFT_SOURCE,"utf8");
  return await new Promise((resolve,reject)=>{
    const child=cp.spawn(swiftBin,[script],{stdio:["pipe","pipe","pipe"]});
    let stdout="",stderr="";
    child.stdout.on("data",(x:any)=>stdout+=x.toString());
    child.stderr.on("data",(x:any)=>stderr+=x.toString());
    child.on("error",reject);
    child.on("close",(code:number)=>{
      if(code!==0)return reject(new Error(stderr.trim()||`swift exited ${code}`));
      try{resolve(JSON.parse(stdout.trim().split(/\r?\n/).at(-1)??"{}") as SwiftReply);}
      catch(e){reject(new Error("swift output parse failed: "+String(e)));}
    });
    child.stdin.end(JSON.stringify({texts}),"utf8");
  });
}
export function createAppleNLEmbedder(opts:{swiftBin?:string;cacheLimit?:number}={}):Embedder&{probe():Promise<EmbeddingProbe&{dimension?:number;revision?:number}>}{
  const swiftBin=opts.swiftBin??"swift";
  const cacheLimit=opts.cacheLimit??2000;
  const cache=new Map<string,number[]>();
  const api:Embedder&{probe():Promise<EmbeddingProbe&{dimension?:number;revision?:number}>}={
    provider:"apple-natural-language",
    model:"NLEmbedding.wordEmbedding.zh-Hans.mean-pooled",
    dimensions:300,
    version:"unknown",
    async probe(){
      try{
        const r=await runSwift([],swiftBin);
        if(!r.ok)return {available:false,reason:r.error??"unknown"};
        api.dimensions=r.dimension??300;
        api.version=String(r.revision??"unknown");
        return {available:true,provider:api.provider,model:api.model,dimensions:api.dimensions,version:api.version,dimension:api.dimensions,revision:r.revision};
      }catch(e){return {available:false,reason:String((e as Error)?.message??e)};}
    },
    async embed(texts:string[]){
      const missing=[...new Set(texts.filter(t=>!cache.has(t)))];
      if(missing.length){
        const r=await runSwift(missing,swiftBin);
        if(!r.ok||!Array.isArray(r.vectors)||r.vectors.length!==missing.length)throw new Error(r.error??"Apple NaturalLanguage 向量输出不完整");
        missing.forEach((t,i)=>{
          const v=r.vectors![i];
          if(!Array.isArray(v)||v.length!==(r.dimension??api.dimensions))throw new Error("Apple NaturalLanguage 向量维度不符");
          cache.set(t,v);
        });
        while(cache.size>cacheLimit)cache.delete(cache.keys().next().value as string);
      }
      return texts.map(t=>{
        const v=cache.get(t);
        if(!v)throw new Error("Apple NaturalLanguage 向量缓存缺失");
        return v;
      });
    },
  };
  return api;
}
