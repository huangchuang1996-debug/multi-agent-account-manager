import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const code=(await build({entryPoints:["src/prism-side.ts"],platform:"node",format:"esm",bundle:true,write:false})).outputFiles[0].contents;
const {sideState,sidePanel}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
const account={uuid:"a",providerId:"muse",alias:"<demo>",authState:"authenticated",lightweightChat:true};
const chat={providerId:"muse",accountUuid:"a",messages:[]};
const base={accounts:[account],cueDirectChats:[chat]};
test("独立旁聊只面向有权限且已连接的席位",()=>{
  assert.equal(sidePanel({...base,settings:{teamModeEnabled:true}}),"");
  assert.equal(sidePanel({...base,accounts:[{...account,authState:"logged_out"}]}),"");
  assert.match(sidePanel(base),/&lt;demo&gt;/);
});
test("历史网页、旧消息、待授权或发送中均不视为空白旁聊",()=>{
  assert.equal(sideState(base,"a"),"空白旁聊");
  for(const row of [{threadUrl:"https://example.org"},{messages:[{status:"done"}]}])
    assert.equal(sideState({...base,cueDirectChats:[{...chat,...row}]},"a"),"另开旁聊");
  for(const status of ["waiting_approval","streaming","sending","queued"])
    assert.equal(sideState({...base,cueDirectChats:[{...chat,messages:[{status}]}]},"a"),"处理中");
});
