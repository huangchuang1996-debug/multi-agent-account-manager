// JSONL 文件持久层（bridge outbox 生产实现）：append 追加、remove 重写压缩、
// 崩溃半截行容忍（parse 失败行跳过）。IO 全部注入——node runtime 用 fs 适配，
// Tauri 侧用 fs plugin 适配（与 lark 适配器注入 exec 同一哲学）。
// 压缩用 写临时+rename 原子替换，不留半截。

export interface PersistIO{
  read(file:string):string|null;      // 不存在返回null
  append(file:string,text:string):void;
  write(file:string,text:string):void;
  rename(from:string,to:string):void;
  exists(file:string):boolean;
  mkdir(dir:string):void;
}
interface Rec{idemKey:string;[k:string]:unknown}
const dirnameOf=(f:string)=>f.replace(/[^/\\]+$/,"").replace(/[/\\]$/,"");

export function createFilePersist(file:string,io:PersistIO){
  const ensureDir=()=>{const d=dirnameOf(file);if(d&&!io.exists(d))io.mkdir(d);};
  function load():Rec[]{
    const raw=io.read(file);
    if(raw===null)return [];
    const out:Rec[]=[];
    for(const line of raw.split("\n")){
      const t=line.trim();
      if(!t)continue;
      try{ out.push(JSON.parse(t) as Rec); }catch{ /* 崩溃半截行丢弃 */ }
    }
    return out;
  }
  function rewrite(rows:Rec[]){
    ensureDir();
    const tmp=file+".tmp";
    io.write(tmp,rows.map(r=>JSON.stringify(r)).join("\n")+(rows.length?"\n":""));
    io.rename(tmp,file); // 原子替换
  }
  return {
    append(rec:Rec){
      ensureDir();
      io.append(file,JSON.stringify(rec)+"\n");
    },
    remove(idemKey:string){
      rewrite(load().filter(r=>r.idemKey!==idemKey));
    },
    load,
  };
}
