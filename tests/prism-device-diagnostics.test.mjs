import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const bundle=await build({entryPoints:["src/prism-devices.ts"],bundle:true,write:false,platform:"node",format:"esm",
  plugins:[{name:"offline",setup(build){
    build.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:"offline",namespace:"fake"}));
    build.onLoad({filter:/.*/,namespace:"fake"},()=>({contents:"export const invoke=(...args)=>globalThis.mockDevice(...args);"}));
  }}]});
const d=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

test("CLI 合并同名命令，不混淆路径发现、参数、开关、登录与产物",()=>{
  const [t]=d.deviceTemplates({"dreamina-canvas":"/private/path/dreamina-canvas"},[]);
  const copy={...t,id:"a",argsTemplate:["{{input}}"],enabled:true};
  const custom={...copy,name:"<新模板>",command:"/private/example",note:"sensitive",env:{TOKEN:"secret"}};
  const tools=[t,copy,custom],before=structuredClone(tools);
  const html=d.toolDiagnostics(tools,[],["dreamina-canvas"]);
  assert.equal((html.match(/<b>即梦画布<\/b>/g)||[]).length,1);
  assert.match(html,/已找到同名命令/);assert.match(html,/启用 1 \/ 停用 1/);
  assert.match(html,/缺少已启用的视频模板/);
  assert.match(html,/登录授权与产物均待核实/);
  assert.match(html,/未检查自定义路径/);
  assert.match(html,/&lt;新模板&gt;/);
  assert.doesNotMatch(html,/private|secret|sensitive|<新模板>|已登录|已生成/);
  assert.deepEqual(tools,before);
  assert.deepEqual(d.deviceTemplates({"dreamina-canvas":"dreamina-canvas"},[{...t,id:"existing"}]),[]);
  assert.match(d.toolDiagnostics([t],[],["dreamina-canvas"]),/已停用.*在注册表编辑并按需启用/);
  assert.match(d.toolDiagnostics([],[],[]),/常用路径未找到/);
  assert.match(d.toolDiagnostics([],[]),/发现状态未知/);
});

test("MCP 同目标保留两个开关，区分配置缺失和清单待查，隐藏地址和启动参数",()=>{
  const registry={kind:"mcp_http",name:"样例服务",url:"https://private.test?secret",enabled:false,argsTemplate:[]};
  const services=[{name:"同目标",transport:"http",url:registry.url,enabled:true,bearerToken:"hidden"},
    {name:"本地",transport:"stdio",command:"/secret/cmd",args:["confidential"],enabled:false}];
  const html=d.toolDiagnostics([registry,{kind:"mcp_stdio",command:"",name:"占位",enabled:false,argsTemplate:[]}],services,[]);
  assert.equal((html.match(/HTTP · 待查工具清单/g)||[]).length,1);
  assert.match(html,/注册表 已停用 · 服务 已启用/);
  assert.match(html,/缺启动命令/);assert.match(html,/在工具注册表补齐配置/);
  assert.match(html,/在顶部 MCP 核对后按需启用/);assert.match(html,/测试连接/);
  assert.doesNotMatch(html,/private|secret|hidden|confidential|已连接|运行正常/);
});

test("首次打开与刷新只调用本机状态读取，保留安卓和 iPhone 入口，失败时不把未知当缺失",async()=>{
  const calls=[],nodes=new Map(),events={};
  const container={setAttribute(){},removeAttribute(){},addEventListener:(name,fn)=>{events[name]=fn},
    querySelector:sel=>{if(!nodes.has(sel))nodes.set(sel,{});return nodes.get(sel)}};
  const root={parentElement:{querySelector:()=>({})},querySelector:()=>container};
  globalThis.mockDevice=async(cmd,args)=>{
    calls.push([cmd,args.action]);
    if(calls.length>1)throw Error("secret");
    return {platform:"macos",iphone:true,binaries:["adb","scrcpy"],grok:false,phones:null,notice:""};
  };
  const tick=()=>new Promise(done=>setImmediate(done));
  d.renderDevices(root,{settings:{mcpServers:[]},accounts:[],toolRegistry:[]},()=>assert.fail("不应打开设置"));
  await tick();
  assert.match(nodes.get("[data-phones]").innerHTML,/检测安卓手机/);
  assert.match(nodes.get("[data-phones]").innerHTML,/打开 iPhone 镜像/);
  assert.doesNotMatch(root.innerHTML,/data-tools>/);
  events.click({target:{closest:()=>({hasAttribute:key=>key==="data-check"})}});
  await tick();
  assert.deepEqual(calls,[["prism_devices","status"],["prism_devices","status"]]);
  assert.match(nodes.get("[data-platform]").textContent,/检查失败/);
  assert.match(nodes.get("[data-cli]").innerHTML,/发现状态未知/);
  assert.doesNotMatch(nodes.get("output").textContent,/secret/);
});
