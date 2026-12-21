import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-turn-context";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

function msgs(n,startAt=0){return Array.from({length:n},(_,i)=>({id:`m${startAt+i}`,author:i%2?"m02":"boss",text:`消息${startAt+i}`,human:i%2===0}));}

test("水位裁剪：席位只见水位后消息，最多回溯20条控成本",()=>{
  const room={messages:msgs(30),brief:"原始任务"};
  const c=p.buildTurnContext({room,cursor:5,memberName:"M02"});
  assert.ok(!c.includes("消息0"),"水位前老消息不入");
  assert.ok(c.includes("消息29"),"最新消息入");
  // 30条消息cursor5→窗口起点max(5,30-20)=10
  assert.ok(!c.includes("消息9\n")&&!c.endsWith("消息9"),"超20条窗口外的仍裁剪");
  assert.ok(c.includes("消息10"),"窗口起点入");
});

test("简报补漏：cursor后窗口前的人类指令必须补入（20条上限截断时不错过任务本体）",()=>{
  // 构造：索引7是唯一且最后的人类指令，其后全是bot讨论——被20条窗口截断时必须补
  const base=msgs(30).map(m=>({...m,human:false}));
  base[7]={id:"brief1",author:"boss",text:"关键指令：做团购拆解",human:true};
  const room={messages:base,brief:""};
  const c=p.buildTurnContext({room,cursor:5,memberName:"M02"});
  assert.ok(c.includes("关键指令"),"cursor后窗口前人类指令补漏");
  // 对照一：指令在cursor前(索引2)属已读不补
  const base2=msgs(30).map(m=>({...m,human:false}));
  base2[2]={id:"old",author:"boss",text:"已读旧指令",human:true};
  const c2=p.buildTurnContext({room:{messages:base2,brief:""},cursor:5,memberName:"M02"});
  assert.ok(!c2.includes("已读旧指令"),"cursor前已读指令不重复补");
  // 对照二：最后人类消息在窗口内则由recent自然包含，不靠补漏通道重复
  const base3=msgs(30).map(m=>({...m,human:false}));
  base3[25]={id:"inwin",author:"boss",text:"窗口内指令",human:true};
  const c3=p.buildTurnContext({room:{messages:base3,brief:""},cursor:5,memberName:"M02"});
  assert.equal((c3.match(/窗口内指令/g)||[]).length,1,"窗口内指令只出现一次不重复");
});

test("工具请求降噪：bot的工具调用消息不进上下文，业务对话保留",()=>{
  const room={messages:[
    {id:"a",author:"grok",text:"趋势分析结论如下",human:false},
    {id:"b",author:"grok",text:"[TOOL] search_web({query})",human:false,toolRequest:true},
    {id:"c",author:"boss",text:"继续",human:true},
  ],brief:""};
  const c=p.buildTurnContext({room,cursor:0,memberName:"M02"});
  assert.ok(c.includes("趋势分析结论"),"业务内容保留");
  assert.ok(!c.includes("TOOL"),"工具请求降噪");
  assert.ok(c.includes("继续"),"人类消息保留");
});

test("空房/零消息不crash；触发消息在窗口外时单独标注",()=>{
  const c0=p.buildTurnContext({room:{messages:[],brief:"B"},cursor:0,memberName:"M02"});
  assert.ok(typeof c0==="string","空房不crash");
  const room={messages:msgs(30),brief:""};
  const c=p.buildTurnContext({room,cursor:28,memberName:"M02",trigger:{id:"m0",author:"boss",text:"消息0",human:true}});
  assert.ok(c.includes("消息0"),"窗口外触发消息单独补入");
});
