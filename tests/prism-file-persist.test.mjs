import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {mkdtempSync,readFileSync,writeFileSync,appendFileSync,renameSync,existsSync,mkdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
const result=await build({stdin:{contents:'export * from "./src/prism-file-persist";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const nodeIo={
  read(f){try{return readFileSync(f,"utf8");}catch{return null;}},
  append(f,t){appendFileSync(f,t);},
  write(f,t){writeFileSync(f,t);},
  rename(a,b){renameSync(a,b);},
  exists(f){return existsSync(f);},
  mkdir(d){mkdirSync(d,{recursive:true});},
};
const makePersist=(file)=>p.createFilePersist(file,nodeIo);

test("JSONL持久层：append落盘可读回，remove重写压缩，崩溃半截行容忍",()=>{
  const dir=mkdtempSync(join(tmpdir(),"persist-"));
  const file=join(dir,"outbox.jsonl");
  const ps=makePersist(file);
  ps.append({decisionId:"D-1",kind:"decision",payload:{},at:1,idemKey:"D-1|decision|1"});
  ps.append({decisionId:"D-1",kind:"dispatch",payload:{x:1},at:2,idemKey:"D-1|dispatch|2"});
  assert.equal(ps.load().length,2,"两条可读回");
  ps.remove("D-1|decision|1");
  const left=ps.load();
  assert.equal(left.length,1,"remove后剩一条");
  assert.equal(left[0].kind,"dispatch","留存正确");
  // 新实例重开文件（进程重启）
  const ps2=makePersist(file);
  assert.equal(ps2.load().length,1,"重启后状态保留");
});

test("半截行容忍：崩溃写在半途的残行被丢弃不污染（JSON.parse失败行跳过）",()=>{
  const dir=mkdtempSync(join(tmpdir(),"persist-"));
  const file=join(dir,"outbox.jsonl");
  const ps=makePersist(file);
  ps.append({decisionId:"D-2",kind:"decision",payload:{},at:1,idemKey:"D-2|decision|1"});
  // 模拟崩溃半截行
  appendFileSync(file,'{"decisionId":"D-2","kind":"disp');
  const ps2=makePersist(file);
  const rows=ps2.load();
  assert.equal(rows.length,1,"残行丢弃仅留完整行");
  assert.equal(rows[0].kind,"decision");
});

test("remove不存在键无副作用；空文件load空数组；目录不存在自动创建",()=>{
  const dir=mkdtempSync(join(tmpdir(),"persist-"));
  const file=join(dir,"sub","outbox.jsonl");
  const ps=makePersist(file);
  assert.deepEqual(ps.load(),[],"空载空数组");
  ps.remove("nonexistent");
  ps.append({decisionId:"D-3",kind:"decision",payload:{},at:1,idemKey:"D-3|decision|1"});
  assert.ok(existsSync(file),"目录自动创建");
  assert.equal(ps.load().length,1);
});
