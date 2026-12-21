import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-hive-bridge";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

function durableSink(){
  const rows=[]; let down=false;
  return {
    rows,setDown(v){down=v;},
    async write(rec){ if(down)throw new Error("down"); rows.push(rec); return {ok:true}; },
    async listKeys(){ if(down)throw new Error("down"); return rows.map(r=>r.idemKey); },
  };
}
// 内存版持久层（生产为JSONL文件；接口同步可测）
function memStore(){ const data=[]; return {data,append(rec){data.push({...rec});},remove(k){const i=data.findIndex(r=>r.idemKey===k);if(i>=0)data.splice(i,1);},load(){return data.map(r=>({...r}));},clear(){data.length=0;}}; }

test("滞留持久化：崩溃前outbox已落盘，重启恢复后flush补齐，无丢失无双写",async()=>{
  const sink=durableSink(); const store=memStore();
  const b1=p.createHiveBridge({sink,persist:store});
  await b1.emit({decisionId:"D-600",kind:"decision",payload:{},at:1});
  sink.setDown(true);
  await b1.emit({decisionId:"D-600",kind:"dispatch",payload:{},at:2});
  await b1.emit({decisionId:"D-600",kind:"delivery",payload:{},at:3});
  assert.equal(store.load().length,2,"只有未确认滞留两条落盘(decision直写成功即清除)");
  // 进程崩溃模拟：新实例+同一store
  sink.setDown(false);
  const b2=p.createHiveBridge({sink,persist:store});
  await b2.hydrate(); // 回读远端键
  const restored=await b2.restore(); // 从持久层重建outbox
  assert.equal(restored.restored,2,"滞留两条恢复(decision已写不入队)");
  await b2.flush();
  assert.equal(sink.rows.length,3,"三条全补齐");
  const kinds=sink.rows.map(r=>r.kind);
  assert.deepEqual(kinds,["decision","dispatch","delivery"],"顺序与完整");
});

test("恢复时不重复入队已同步事件：hydrate键过滤，崩溃时刚写成功未清盘的事件不重写",async()=>{
  const sink=durableSink(); const store=memStore();
  const b1=p.createHiveBridge({sink,persist:store});
  // 场景：decision写成功但进程在清理持久层前崩溃——store仍含该键
  sink.setDown(true);
  await b1.emit({decisionId:"D-601",kind:"decision",payload:{},at:1});
  sink.setDown(false);
  // 手工模拟：flush成功但崩溃发生在清盘前
  const b2=p.createHiveBridge({sink,persist:store});
  await b2.hydrate();
  // 先把事件真正写入sink（模拟崩溃前已写成功）
  await sink.write({decisionId:"D-601",kind:"decision",payload:{},at:1,idemKey:"D-601|decision|1"});
  const b3=p.createHiveBridge({sink,persist:store});
  await b3.hydrate();
  const r=await b3.restore();
  await b3.flush();
  assert.equal(sink.rows.length,1,"已同步事件不重写");
  assert.equal(r.skipped,1,"已同步键被跳过有交代");
});

test("flush成功后持久层清理：已 confirmed 的键从store移除不膨胀",async()=>{
  const sink=durableSink(); const store=memStore();
  const b=p.createHiveBridge({sink,persist:store});
  sink.setDown(true);
  await b.emit({decisionId:"D-602",kind:"decision",payload:{},at:1});
  assert.equal(store.load().length,1);
  sink.setDown(false);
  await b.flush();
  assert.equal(store.load().length,0,"confirmed后清理");
});

test("崩溃乱序恢复：持久层记录乱序时restore按事件时刻重建顺序（防乱序补写）",async()=>{
  const sink=durableSink(); const store=memStore();
  // 手工构造乱序持久层（崩溃时落盘顺序被打散的场景）
  store.append({decisionId:"D-603",kind:"delivery",payload:{},at:3,idemKey:"D-603|delivery|3"});
  store.append({decisionId:"D-603",kind:"decision",payload:{},at:1,idemKey:"D-603|decision|1"});
  store.append({decisionId:"D-603",kind:"dispatch",payload:{},at:2,idemKey:"D-603|dispatch|2"});
  const b=p.createHiveBridge({sink,persist:store});
  await b.hydrate();
  await b.restore();
  await b.flush();
  assert.deepEqual(sink.rows.map(r=>r.kind),["decision","dispatch","delivery"],"按at重建顺序非落盘序");
});
