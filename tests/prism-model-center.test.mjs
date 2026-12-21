import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const built = await build({
  entryPoints:["src/prism-model-center.ts"], bundle:true, write:false, platform:"node", format:"esm",
  plugins:[{name:"stub-ipc", setup(ctx) {
    ctx.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:"mock",namespace:"mock"}));
    ctx.onLoad({filter:/.*/,namespace:"mock"},()=>({contents:"export function invoke(...args){return globalThis.mockInvoke(...args)}"}));
  }}],
});
const {askRole,renderModelCenter} = await import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].contents).toString("base64"));
const status = { models:[{ selection:null }, {selection:"allowed"}, {selection:"another"}] };
test("智库只发明确选定的一次文字请求，回执与交接正文隔离",async () => {
  const calls = [];
  globalThis.mockInvoke = async (command,args) => {
    calls.push([command,args]);
    return command === "model_center_status" ? status : {
      text:"样本判断", model:"demo", elapsedMs:73, inputTokens:13, outputTokens:0, totalTokens:null, billed:null,
    };
  };
  let receipt;
  const answer = await askRole("主审","复核","一份样本", s => {receipt=s});
  assert.equal(answer,"样本判断");
  assert.match(receipt,/demo.*73 ms.*输入 13.*输出 0.*合计 —.*账单 —/);
  assert.deepEqual(calls,[
    ["model_center_status",undefined],
    ["model_center_ask",{target:"allowed",role:"主审",question:"复核",evidence:"一份样本"}],
  ]);
});
test("模型失败不换号、不重试、不伪造费用", async () => {
  const calls = [];
  globalThis.mockInvoke = async command => {
    calls.push(command);
    if (command==="model_center_status") return status;
    throw Error("模拟中断");
  };
  await assert.rejects(askRole("策划","问题",""),/模拟中断/);
  assert.deepEqual(calls,["model_center_status","model_center_ask"]);
  globalThis.mockInvoke = async command => {calls.push(command);return {models:[{selection:"another"}]}};
  await assert.rejects(askRole("策划","问题",""),/重新选择/);
  assert.equal(calls.length,3);
});
test("无可用内置 API 或输入为空时不提交", async () => {
  const calls = [];
  globalThis.mockInvoke = async command => {calls.push(command);return {models:[{selection:null}]}};
  await assert.rejects(askRole("策划"," ",""),/填写问题/);
  await assert.rejects(askRole("策划","问题",""),/内置大脑|重新选择/);
  assert.deepEqual(calls,["model_center_status"]);
});
test("渲染仅读配置，试问必须单独同意，完成后清空同意项", async () => {
  const fields = new Map();
  const get = key => {
    if (!fields.has(key)) fields.set(key, {value:"",append(){},add(o){this.value ||= o.value}});
    return fields.get(key);
  };
  const panel = {querySelector:get};
  const root = {querySelector:()=>panel,contains:p=>p===panel};
  const before = [globalThis.document,globalThis.Option];
  globalThis.document = {createElement:()=>({append(){}})};
  globalThis.Option = class { constructor(label,value){this.label=label;this.value=value} };
  const calls = [];
  globalThis.mockInvoke = async (cmd,args) => {
    calls.push(cmd);
    if(cmd==="model_center_status")return {...status,models:[{model:"demo",selection:"allowed"}]};
    assert.equal(args.target,"allowed");
    assert.equal(args.evidence,"");
    return {text:"42",model:"demo",elapsedMs:75,billed:"0.00 CNY"};
  };
  try {
    renderModelCenter(root);
    await Promise.resolve();
    const probe=get("[data-probe]"),consent=get("[data-consent]");
    await probe.onclick();
    assert.deepEqual(calls,["model_center_status"]);
    consent.checked=true;
    consent.onchange();
    await Promise.all([probe.onclick(),probe.onclick()]);
    assert.deepEqual(calls,["model_center_status","model_center_ask"]);
    assert.equal(consent.checked,false);
    assert.equal(probe.disabled,true);
    assert.match(get("output").textContent,/通过/);
    assert.match(get("[data-recent]").textContent,/0.00 CNY/);
    renderModelCenter(root);
    await Promise.resolve();
    assert.match(get("[data-recent]").textContent,/文字试问通过/);
    assert.equal(calls.filter(c=>c==="model_center_ask").length,1);
  } finally {
    [globalThis.document,globalThis.Option] = before;
  }
});
