import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge-lark"; export * from "./src/prism-knowledge"; export * from "./src/prism-knowledge-outbox";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

function output(data){return JSON.stringify({ok:true,identity:"user",data});}
function matrix(rows,fields,ids,extra={}){return {data:rows,fields,record_id_list:ids,has_more:false,...extra};}
function fakeLark(){
  const tables=new Map();let seq=0;const calls=[];let failAfterUpsert=false;let failBeforeUpsert=false;let seatOptions=["01","02","03","04","05","06","07","08","Grok"];
  let tamperNextUpsert=false,duplicateOverlap=false,emptyHasMore=false,hideAfterUpsertReads=0,hiddenReads=0;
  const key=(t,r)=>t+"|"+r;
  function table(t){if(!tables.has(t))tables.set(t,new Map());return tables.get(t);}
  function rowFields(t,fields){return Object.keys(fields);}
  function rowValues(t,fields){return Object.values(fields);}
  async function exec(bin,args){
    calls.push([bin,...args]);
    const cmd=args.find(a=>a.startsWith("+"));
    const get=(name)=>{const i=args.indexOf(name);return i>=0?args[i+1]:undefined;};
    const tableId=get("--table-id");
    const rows=table(tableId);
    if(cmd==="+record-list"){
      if(hiddenReads>0){hiddenReads--;return {stdout:output(matrix([],[],[]))};}
      if(emptyHasMore)return {stdout:output(matrix([],[],[],{has_more:true}))};
      const filter=JSON.parse(get("--filter-json")??"null");
      const limit=Number(get("--limit")??200),offset=Number(get("--offset")??0);
      let arr=[...rows.entries()].map(([recordId,x])=>({recordId,...x}));
      const cond=filter?.conditions?.[0];
      if(Array.isArray(cond)&&cond[1]==="==")arr=arr.filter(r=>r.fields[cond[0]]===cond[2]);
      let page=arr.slice(offset,offset+limit);
      if(duplicateOverlap&&offset===limit&&page.length&&arr[offset-1])page=[arr[offset-1],...page].slice(0,limit);
      const fields=page.length?rowFields(tableId,page[0].fields):["话题编号","创建时间","内容JSON","先交后见","议题编号","发起席位","类型","参与席位","改派次数","状态"];
      return {stdout:output(matrix(page.map(r=>rowValues(tableId,r.fields)),fields,page.map(r=>r.recordId),{has_more:offset+limit<arr.length}))};
    }
    if(cmd==="+record-upsert"){
      const fields=JSON.parse(get("--json"));
      if(failBeforeUpsert){failBeforeUpsert=false;throw new Error("fault-injected pre-write outage");}
      const rid=get("--record-id")??`rec${++seq}`;
      rows.set(rid,{fields});
      if(tamperNextUpsert){
        tamperNextUpsert=false;
        const contentField=tableId==="seat"?"内容":"内容JSON";
        const env=JSON.parse(fields[contentField]);
        env.data={...(env.data??{}),payload:{summary:"并发覆盖内容"}};
        fields[contentField]=JSON.stringify(env);
        rows.set(rid,{fields});
      }
      if(hideAfterUpsertReads){hiddenReads=hideAfterUpsertReads;hideAfterUpsertReads=0;}
      if(failAfterUpsert){failAfterUpsert=false;throw new Error("fault-injected post-write uncertainty");}
      return {stdout:output({record:{record_id_list:[rid]}})};
    }
    if(cmd==="+field-get"){
      const field=get("--field-id");
      if(tableId==="seat"&&field==="席位"){
        return {stdout:output({field:{id:"fldSeat",name:"席位",type:"select",multiple:false,options:seatOptions.map(name=>({name}))}})};
      }
      throw new Error("unexpected field "+field);
    }
    if(cmd==="+record-get"){
      const rid=get("--record-id");
      const x=rows.get(rid);
      if(!x)return {stdout:output(matrix([],[],[]))};
      const fs=rowFields(tableId,x.fields);
      return {stdout:output(matrix([rowValues(tableId,x.fields)],fs,[rid]))};
    }
    throw new Error("unexpected command "+cmd);
  }
  return {exec,calls,tables,
    set failAfterUpsert(v){failAfterUpsert=v},set failBeforeUpsert(v){failBeforeUpsert=v},set seatOptions(v){seatOptions=v},
    set tamperNextUpsert(v){tamperNextUpsert=v},set duplicateOverlap(v){duplicateOverlap=v},set emptyHasMore(v){emptyHasMore=v},
    set hideAfterUpsertReads(v){hideAfterUpsertReads=v},
  };
}

test("larkKnowledgeStore 用既有 hive 话题表精确键写入、更新、读回，内容JSON完整还原",async()=>{
  const fx=fakeLark();
  const store=p.larkKnowledgeStore({exec:fx.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:1,delayMs:0}});
  const data={task:{decisionId:"D1",taskId:"T1",version:1},kind:"delivery",payload:{summary:"虚构交付"},actorSeat:"02"};
  const w=await store.write("event","E1",data,0);
  assert.equal(w.revision,1);
  const rb=await store.readback("event","E1");
  assert.deepEqual(rb.data,data);
  assert.equal(rb.revision,1);
  const data2={...data,payload:{summary:"更正后的虚构交付"}};
  await store.write("event","E1",data2,1);
  const rb2=await store.read("event","E1");
  assert.equal(rb2.data.payload.summary,"更正后的虚构交付");
  await assert.rejects(()=>store.write("event","E1",data2,1),/revision_conflict/);
  const list=await store.list("event");
  assert.equal(list.length,1);
  assert.equal(list[0].idemKey,"E1");
});

test("larkKnowledgeStore 席位记忆复用既有岗位记忆表，撤权状态映射为已废止",async()=>{
  const fx=fakeLark();
  const store=p.larkKnowledgeStore({exec:fx.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:1,delayMs:0}});
  const mem={memoryId:"M1",seat:"02",kind:"review",text:"02虚构复核记忆",at:1,decisionId:"D1",taskId:"T1",status:"active"};
  await store.write("seat-memory","M1",mem,0);
  let rb=await store.readback("seat-memory","M1");
  assert.equal(rb.data.text,"02虚构复核记忆");
  await store.write("seat-memory","M1",{...mem,status:"revoked"},1);
  rb=await store.read("seat-memory","M1");
  assert.equal(rb.data.status,"revoked");
  assert.equal((await store.list("seat-memory")).length,1);
});

test("larkKnowledgeStore 分页扫描只返回指定 kind，兼容正文信封和最终一致性重试",async()=>{
  const fx=fakeLark();
  const store=p.larkKnowledgeStore({exec:fx.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:3,delayMs:0}});
  for(let i=0;i<3;i++)await store.write("knowledge",`K${i}`,{knowledgeId:`K${i}`,title:`k${i}`,status:"active"},0);
  await store.write("event","E-other",{kind:"delivery"},0);
  const ks=await store.list("knowledge");
  assert.equal(ks.length,3);
  assert.deepEqual(ks.map(x=>x.idemKey).sort(),["K0","K1","K2"]);
});

test("larkKnowledgeStore 写后结果不确定：先按精确键补查，已落库不重复新建",async()=>{
  const fx=fakeLark();
  const store=p.larkKnowledgeStore({exec:fx.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:2,delayMs:0},uncertaintyRetry:{times:3,delayMs:0}});
  fx.failAfterUpsert=true;
  const data={kind:"delivery",payload:{summary:"不确定恢复演练"}};
  const w=await store.write("event","E-uncertain",data,0);
  assert.equal(w.revision,1);
  const again=await store.write("event","E-uncertain",data,1);
  assert.equal(again.revision,2,"补查确认后才能按现有版本继续，不得盲写");
  assert.equal((await store.list("event")).length,1);
});


const NOW=1_797_684_000_000;
const actor=seat=>({seat,identity:{verified:true,verifier:"test-fixture",verifiedAt:NOW-1000},grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]}});
const eventFixture=(eventId,summary)=>({
  eventId,
  task:{decisionId:"D-fault",taskId:"T-fault",version:1},
  kind:"observation",
  occurredAt:NOW-100,
  actor:actor("04"),
  scope:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},
  payload:{summary,fictional:true},
  sourceRefs:[{type:"test",id:"fault-fixture",version:"v1"}],
});

test("pre/post 写故障使用不同事件编号：pre 恢复后入账，post 已落库重放不重复",async()=>{
  const fx=fakeLark();
  const store=p.larkKnowledgeStore({exec:fx.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:2,delayMs:0},uncertaintyRetry:{times:3,delayMs:0}});
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const pre=eventFixture("E-fault-pre-observation","pre-write outage 虚构演练");
  const post=eventFixture("E-fault-post-observation","post-write uncertainty 虚构演练");
  assert.notEqual(pre.eventId,post.eventId,"修正后 pre/post 演练不得复用同一事件号");

  fx.failBeforeUpsert=true;
  const preFirst=await svc.ingestExecutionEvent(pre);
  assert.equal(preFirst.status,"needs-check");
  assert.equal(preFirst.localFallback,false);
  assert.equal((await store.list("event")).length,0,"pre-write 未确认前不得本地或飞书落库");
  const preRetry=await svc.ingestExecutionEvent(pre);
  assert.equal(preRetry.status,"written");
  assert.equal((await store.list("event")).filter(r=>r.idemKey===pre.eventId).length,1);

  fx.failAfterUpsert=true;
  const postFirst=await svc.ingestExecutionEvent(post);
  assert.equal(postFirst.status,"written","post-write 已落库时适配器应按精确键补查确认");
  const postReplay=await svc.ingestExecutionEvent(post);
  assert.equal(postReplay.status,"deduped");
  assert.equal((await store.list("event")).filter(r=>r.idemKey===post.eventId).length,1,"同一稳定事件号重放不得生成第二行");
});

test("09/Dot 未在岗位记忆表席位选项映射时显式拒绝，不借其他席位；补映射后才可写",async()=>{
  const fx=fakeLark();
  const store=p.larkKnowledgeStore({exec:fx.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:1,delayMs:0}});
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const input=(seat,memoryId)=>({memoryId,seat,kind:"lesson",text:`${seat} 虚构席位记忆`,at:NOW-100,decisionId:"D-seat",taskId:"T-seat",actor:actor(seat)});
  for(const seat of ["09","Dot"]){
    const missing=await svc.appendSeatMemory(input(seat,`M-${seat}-missing`));
    assert.equal(missing.status,"rejected");
    assert.match(missing.reason,new RegExp(`${seat}|未.*映射|不得借用`));
  }
  assert.equal((await store.list("seat-memory")).length,0,"09/Dot 未映射不得写入，也不得改借 01–08/Grok");

  const own=await svc.appendSeatMemory(input("02","M-02-valid"));
  assert.equal(own.status,"written");
  const row=[...fx.tables.get("seat").values()][0];
  assert.deepEqual(row.fields["席位"],["02"],"已映射席位必须按本席写入，不得借位");

  const fx2=fakeLark();
  fx2.seatOptions=["01","02","03","04","05","06","07","08","Grok","Dot"];
  const store2=p.larkKnowledgeStore({exec:fx2.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:1,delayMs:0}});
  const svc2=p.createKnowledgeService({store:store2,now:()=>NOW});
  const nine=await svc2.appendSeatMemory(input("09","M-09-still-missing"));
  assert.equal(nine.status,"rejected","只补 Dot 不得连带放行 09");
  const dotAfter=await svc2.appendSeatMemory(input("Dot","M-dot-mapped"));
  assert.equal(dotAfter.status,"written","只有表结构真实补出 Dot 选项后才允许写 Dot");
  const dotRow=[...fx2.tables.get("seat").values()][0];
  assert.deepEqual(dotRow.fields["席位"],["Dot"]);
});

test("larkKnowledgeStore 写后立即见同版本不同内容必须冲突，不把覆盖当成功",async()=>{
  const fx=fakeLark();
  const store=p.larkKnowledgeStore({exec:fx.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:1,delayMs:0}});
  fx.tamperNextUpsert=true;
  const data={kind:"delivery",payload:{summary:"原始虚构内容"}};
  await assert.rejects(()=>store.write("event","E-tamper",data,0),/revision_conflict|different content/);
  const seen=await store.read("event","E-tamper");
  assert.equal(seen.data.payload.summary,"并发覆盖内容","覆盖已落表但不得被本次写入确认为成功");
});

test("larkKnowledgeStore list 分页去重，空页 has_more 判不完整",async()=>{
  const fx=fakeLark();fx.duplicateOverlap=true;
  const store=p.larkKnowledgeStore({exec:fx.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",listPageLimit:2,readbackRetry:{times:1,delayMs:0}});
  for(let i=0;i<3;i++)await store.write("knowledge",`K${i}`,{knowledgeId:`K${i}`,title:`k${i}`,status:"active"},0);
  const ks=await store.list("knowledge");
  assert.equal(ks.length,3,"分页重复行不得重复计数");
  assert.deepEqual(ks.map(x=>x.idemKey).sort(),["K0","K1","K2"]);

  const fx2=fakeLark();fx2.emptyHasMore=true;
  const store2=p.larkKnowledgeStore({exec:fx2.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",listPageLimit:2,readbackRetry:{times:1,delayMs:0}});
  await assert.rejects(()=>store2.list("knowledge"),/list_incomplete|has_more|分页/);
});

test("larkKnowledgeStore 写后读回达不到目标修订返回空，不误认成功",async()=>{
  const fx=fakeLark();fx.hideAfterUpsertReads=4; // 写后补查1次 + readback 3次全部不可见
  const store=p.larkKnowledgeStore({exec:fx.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:3,delayMs:0}});
  const w=await store.write("event","E-hidden",{kind:"delivery",payload:{summary:"读回不可见"}},0);
  assert.equal(w.revision,1);
  assert.equal(await store.readback("event","E-hidden"),null,"目标修订未读回时不得返回旧记录冒充成功");
  const seen=await store.read("event","E-hidden");
  assert.equal(seen.data.payload.summary,"读回不可见");
});

test("执行事件待回传队列经正式 larkKnowledgeStore 补传并读回确认",async()=>{
  const fx=fakeLark();
  const store=p.larkKnowledgeStore({exec:fx.exec,profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:2,delayMs:0},uncertaintyRetry:{times:2,delayMs:0}});
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const pending=p.createMemoryPendingReplayStore();
  const queue=await p.createPendingReplayBuffer({key:"h49-lark-fixture-key-0123456789abcdef",store:pending,now:()=>NOW,ownerId:"lark-drill",leaseMs:1000});
  const input=eventFixture("E-lark-replay","断连补传虚构事件");
  const enq=await queue.enqueue({kind:"execution-event",input});
  assert.equal(enq.status,"queued");
  const report=await queue.flush(svc,store,{authorize:()=>true});
  assert.equal(report.confirmed,1);
  assert.equal(report.rejected,0);
  const rb=await store.readback("event","E-lark-replay");
  assert.equal(rb.data.payload.summary,"断连补传虚构事件");
  assert.equal(rb.data.eventId,"E-lark-replay");
  const replay=await svc.ingestExecutionEvent(input);
  assert.equal(replay.status,"deduped","正式存储读回后同事件重放不得重复入账");
});
