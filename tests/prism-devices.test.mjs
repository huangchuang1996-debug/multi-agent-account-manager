import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const bundle = await build({entryPoints:["src/prism-devices.ts"],bundle:true,write:false,platform:"node",format:"esm"});
const d = await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

test("仅找到本机命令时预览停用模板，保留已有工具",()=>{
  const paths={"dreamina-canvas":"/Applications/My Tools/dreamina-canvas", "lark-cli":"lark-cli",libtv:"libtv"};
  assert.deepEqual(d.deviceTemplates({},[]),[]);
  const two=d.deviceTemplates(paths,[]);
  assert.equal(two.length,2);
  assert.ok(two.every(t=>!t.enabled));
  assert.deepEqual(d.deviceTemplates(paths,two),[]);
  const video=two[0];
  assert.equal(video.command,paths["dreamina-canvas"]);
  assert.deepEqual(video.argsTemplate.slice(0,3),["node","create","video"]);
  assert.equal(video.argsTemplate[video.argsTemplate.indexOf("--prompt")+1],"{{input}}");
  assert.deepEqual(two[1].argsTemplate,["--help"]);
});

test("视频快捷入口只接受已启用、已配视频参数且输入独立的受支持工具",()=>{
  const [t] = d.deviceTemplates({"dreamina-canvas":"dreamina-canvas"},[]);
  const enabled = {...t,enabled:true};
  const lib = {...enabled,command:"C:\\Tools\\libtv.exe",argsTemplate:["video","{{input}}"]};
  const invalid = [t,{...enabled,command:"unrelated"},{...enabled,kind:"mcp_stdio"},
    {...enabled,argsTemplate:["{{input}}"]},{...enabled,argsTemplate:["video"]},
    {...enabled,argsTemplate:["image","{{input}}"]}];
  assert.deepEqual(d.videoTools([...invalid,lib,enabled]),[lib,enabled]);
});

test("非管理员不可扫描设备或触发外部操作",()=>{
  for(const role of ["member","readonly",null]) {
    const node={};
    d.renderDevices(node,{settings:{teamModeEnabled:true},teamSession:role?{role,username:"tester"}:null});
    assert.match(node.textContent,/管理员/);
  }
});

test("仅回显 CLI 的任务编号，隐藏令牌、用户信息和资源链接",()=>{
  const json=JSON.stringify({data:{task_id:"task-05",node:{nodeId:"abc42"},owner:"hidden",creditToken:"hidden",url:"https://example.net/"},user:{taskId:"hidden"}});
  assert.equal(d.videoReceipt(json),"任务编号 task-05\n节点编号 abc42");
  assert.equal(d.videoReceipt("non-json"),"");
});
