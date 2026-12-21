import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-feishu-store";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

test("无证据零值按待核验：zeroEvidence缺失/为false时不得标真零",()=>{
  assert.equal(p.cellStatus({value:0,zeroEvidence:true}),"真零","有证据标真零");
  assert.equal(p.cellStatus({value:0,zeroEvidence:false}),"零待核","显式无证据标待核");
  assert.equal(p.cellStatus({value:0}),"零待核","证据缺失默认待核——不得断言真零");
  assert.equal(p.cellStatus({value:5}),"有值","非零不受影响");
  assert.equal(p.cellStatus({value:null}),"无结果","null不受影响");
});
