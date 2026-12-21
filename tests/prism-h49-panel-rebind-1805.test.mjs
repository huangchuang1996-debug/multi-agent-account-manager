import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// 1805M 面板重绘反例固化：模拟重新绑定时 unconfigured/failed/empty 三组
// 均 5 次重绘触顶、5 次重复读取。修复后：同一身份+业务日自动加载仅一次，
// 重复 bind（重绘）不再读；切换身份允许新一次；读失败同样单次。
const result=await build({stdin:{contents:'export {bindH49Panel,resetH49Panel} from "./src/prism-h49-panel";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const originalDoc=globalThis.document;
function mount(){
  const root={isConnected:true,querySelector:()=>null,querySelectorAll:()=>[]};
  globalThis.document={querySelector:s=>s==="[data-h49-team-panel]"?root:null};
  return root;
}
function restore(){globalThis.document=originalDoc;}
const flush=async()=>{for(let i=0;i<20;i++)await new Promise(r=>setTimeout(r,0));};

function countingPorts(impl){
  const counts={feishu:0,reviews:0,takeovers:0};
  return {counts,ports:{
    async feishu(){counts.feishu++;if(impl==="failed")throw new Error("读失败");if(impl==="empty")return{businessDay:"2026-12-19",channels:[],summary:{}};return{businessDay:"2026-12-19",channels:[],summary:{}};},
    async reviews(){counts.reviews++;if(impl==="failed")throw new Error("读失败");return{batchDay:"2026-12-19",reviewsFeed:{entries:[]}};},
    async takeovers(){counts.takeovers++;if(impl==="failed")throw new Error("读失败");return{takeovers:{keys:[]},simulated:false};},
  }};
}
const baseCtx=(ports,rerender)=>({
  notice(){},rerender:rerender??(()=>{}),
  verifyFeedPorts:ports,verifyFeedDay:()=>"2026-12-19",
});

for(const impl of ["empty","failed"]){
  test(`1805M ${impl}：同身份同业务日重复 bind 5 次仅 1 次读取（修复前 5 次）`,async()=>{
    p.resetH49Panel();
    const root=mount();
    const {counts,ports}=countingPorts(impl);
    const ctx=baseCtx(ports);
    for(let i=0;i<5;i++)p.bindH49Panel(ctx); // 模拟五次重绘重绑
    await flush();
    assert.equal(counts.feishu,1,`${impl} 五次重绑仅一次 feishu 读`);
    assert.equal(counts.reviews,1);
    assert.equal(counts.takeovers,1);
    restore();
  });
}

test("1805M 未配置端口：bind 不产生任何读取也不重绘循环",async()=>{
  p.resetH49Panel();
  mount();
  let renders=0;
  const ctx={notice(){},rerender(){renders++;}}; // 无 verifyFeedPorts
  for(let i=0;i<5;i++)p.bindH49Panel(ctx);
  await flush();
  assert.equal(renders,0,"无端口不触发重绘");
  restore();
});

test("1805M 成功后重绑不重读：写回 verifyFeed 引发的重绘不再消费",async()=>{
  p.resetH49Panel();
  mount();
  const {counts,ports}=countingPorts("empty");
  let renders=0;
  const ctx=baseCtx(ports,()=>{renders++;});
  p.bindH49Panel(ctx);
  await flush(); // 首次自动加载完成+可能一次重绘
  const readsAfterFirst=counts.feishu;
  // 重绘导致的重绑不再读
  for(let i=0;i<4;i++)p.bindH49Panel(ctx);
  await flush();
  assert.equal(readsAfterFirst,1,"首次单次加载");
  assert.equal(counts.feishu,1,"重绘重绑不再读");
  assert.ok(renders<=2,"重绘受控不循环");
  restore();
});
