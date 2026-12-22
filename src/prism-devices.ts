import { invoke } from "@tauri-apps/api/core";
import { prismEsc as esc, prismUi, teamGate } from "./prism-team";
import type { ManagerSnapshot, McpServerConfig, ToolRegistryEntry } from "./types";
import { claimHuaweiMate50RS, isHuaweiMate50RS } from "./prism-mobile-competitor";
import { releaseMobileDevice, type DeviceLease } from "./prism-mobile-collect";
import { currentG07Observation, planG07MirrorStart } from "./prism-g07-collect-session";

type Phone = { id: string; model: string; state: "ready" | "authorize" | "offline" | "other" };
interface Status {
  platform: string;
  iphone: boolean;
  grok: boolean;
  binaries: string[];
  templatePaths: Record<string, string>;
  phones: Phone[] | null;
  notice: string;
}

const inspect = (action: string, device?: string, task?: string) =>
  invoke<Status>("prism_devices", { action, device, task });

const cliNames = new Map([
  ["dreamina-canvas", "即梦画布"], ["dreamina", "即梦"], ["libtv", "LibTV"], ["lark-cli", "飞书"],
]);
function executable(tool: ToolRegistryEntry): string {
  return tool.command.trim().split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, "");
}

// Only a configured template with an explicit input argument can be launched here.
// The old single-placeholder presets are not assumed to be video commands.
export function videoTools(tools: ToolRegistryEntry[]) {
  return tools.filter(t => t.enabled && t.kind === "cli" &&
    ["dreamina", "dreamina-canvas", "libtv"].includes(executable(t)) &&
    t.argsTemplate.length > 1 && t.argsTemplate.includes("{{input}}") &&
    t.argsTemplate.some(a => /(?:video|t2v|i2v|m2v)/i.test(a)));
}

// A registry import preview, with mandatory confirmation and a separate enable step.
export function deviceTemplates(paths: Record<string, string>, tools: ToolRegistryEntry[]) {
  const items: ToolRegistryEntry[] = [];
  function add(key: string, id: string, name: string, argsTemplate: string[], note: string) {
    if (!paths[key] || tools.some(t => t.id === id ||
      t.kind==="cli" && executable(t)===key && JSON.stringify(t.argsTemplate)===JSON.stringify(argsTemplate))) return;
    items.push({id, name, command: paths[key], kind: "cli", argsTemplate, url:"", env:{},
      workdir:null, timeoutSecs:600, enabled:false, note});
  }
  add("dreamina-canvas", "prism-canvas-t2v", "即梦画布 · 文生视频",
    ["node","create","video","--title","折光短片","--mode","t2v","--model","seedance_2.5",
      "--prompt","{{input}}","--ratio","16:9","--resolution","720p","--duration","5","--count","1","--run"],
    "官方示例参数。启用前核对账号、当前画布、版本、模型、岗位及积分。需交互确认时请回原任务核对，切勿重复提交。");
  add("lark-cli", "prism-lark-help", "飞书 · 本机命令帮助", ["--help"],
    "仅检查本机命令。业务查询需另配已授权的非财务操作和对应岗位。");
  return items;
}

// The snapshot contains switches and declared commands. It does not contain
// a per-tool authenticated session, live MCP inventory or artifact validation.
const cleanName = (name:string) => {
  const value=name.replace(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,"").trim();
  return !value || /https?:\/\/|bearer\s|token=|api[_-]?key=|sk-[\w-]{10}|[/\\]/i.test(value) ?
    "未命名工具" : value.slice(0,72);
};
type Switch = {enabled:boolean};
function switches(items:Switch[]) {
  const enabled=items.filter(t=>t.enabled).length;
  if(!items.length)return "未登记";
  if(items.length===1)return enabled?"已启用":"已停用";
  return [enabled&&"启用 "+enabled, enabled<items.length&&"停用 "+(items.length-enabled)].filter(Boolean).join(" / ");
}

export function toolDiagnostics(tools:ToolRegistryEntry[],servers:McpServerConfig[],binaries?:string[]){
  const row=(label:string,seen:string,config:string,next:string)=>
    `<li><b>${esc(label)}</b><span>${esc(seen)}</span><span>${esc(config)}</span><small>${esc(next)}</small></li>`;
  const cli=new Map<string,ToolRegistryEntry[]>();
  for(const key of cliNames.keys())cli.set(key,[]);
  for(const t of tools.filter(t=>t.kind==="cli")){
    const name=executable(t);
    const key=cliNames.has(name)?name:"custom:"+(t.command.trim()||"empty:"+t.id);
    if(!cli.has(key))cli.set(key,[]);
    cli.get(key)!.push(t);
  }
  const rows=[...cli].map(([key,entries])=>{
    const name=cliNames.get(key)??cleanName(entries[0].name);
    const found=binaries?.includes(key);
    const missing=entries.some(t=>!t.command.trim());
    const standard=cliNames.has(key);
    const seen=missing?"缺启动命令":!standard?"未检查自定义路径":!binaries?"发现状态未知":
      found?"已找到同名命令":"常用路径未找到";
    const helpOnly=entries.filter(t=>t.enabled).every(t=>t.argsTemplate.length===1 && t.argsTemplate[0]==="--help");
    const next=missing?"在注册表补命令":standard && !binaries?"刷新本机状态":
      standard && !found?"核对安装位置及命令路径":
      !entries.length?["lark-cli","dreamina-canvas"].includes(key)?"可预览默认停用的模板":"在注册表登记命令和参数":
      !entries.some(t=>t.enabled)?"在注册表编辑并按需启用":
      helpOnly?"仅能查看本机帮助":
      videoTools(entries).length?"已配视频参数，先核对登录与积分":
      ["dreamina","dreamina-canvas","libtv"].includes(key)?"视频快捷入口缺少已启用的视频模板":"核对参数、授权及可用岗位";
    return row(name,seen,switches(entries),next);
  });

  // Group identical launch targets without displaying endpoints, arguments or environment.
  // Service settings and registry permissions stay separate even for one target.
  type Target={name:string;transport:string;missing:boolean;registry:Switch[];services:Switch[]};
  const targets=new Map<string,Target>();
  function add(t:{name:string;enabled:boolean;command:string;url:string},http:boolean,args:string[],source:"registry"|"services"){
    const endpoint=(http?t.url:t.command)?.trim()||"";
    const transport=http?"HTTP":"本机进程";
    const name=cleanName(t.name);
    const id=JSON.stringify([transport,endpoint||null,!endpoint?name:http?null:args]);
    const target=targets.get(id)??{name,transport,missing:!endpoint,registry:[],services:[]};
    target[source].push(t);
    targets.set(id,target);
  }
  for(const t of tools)if(t.kind!=="cli")add(t,t.kind==="mcp_http",t.argsTemplate,"registry");
  for(const t of servers)add(t,t.transport==="http",t.args,"services");
  const mcp=[...targets.values()].map(t=>{
    const config=[t.registry.length&&"注册表 "+switches(t.registry),t.services.length&&"服务 "+switches(t.services)].filter(Boolean).join(" · ");
    const seen=t.missing?(t.transport==="HTTP"?"缺服务地址":"缺启动命令"):t.transport+" · 待查工具清单";
    const where=t.services.length?"顶部 MCP ":"工具注册表";
    const next=t.missing?"在"+where+"补齐配置":
      ![...t.services,...t.registry].some(t=>t.enabled)?"在"+where+"核对后按需启用":
      t.services.some(v=>v.enabled)?"在顶部 MCP 选择「测试连接」":"注册表测试输入留空可列工具";
    return row(t.name,seen,config,next);
  });
  const section=(label:string,items:string[],empty:string)=>
    `<section class="pr-device-diagnostics"><h3>${label}</h3>${items.length?
      `<ul>${items.slice(0,4).join("")}</ul>${items.length>4?`<details><summary>查看其余 ${items.length-4} 项</summary><ul>${items.slice(4).join("")}</ul></details>`:""}`:
      `<p>${empty}</p>`}</section>`;
  return `<p>刷新只查本机常用路径和已保存配置。启用表示开关已打开，登录授权与产物均待核实。</p>
    ${section("CLI · 本机命令",rows,"")}
    ${section("MCP · 外部工具",mcp,"暂无外部工具配置。可在顶部 MCP 添加服务，或到工具注册表登记。")}
    <details class="pr-device-guide"><summary>从停用到验证产物</summary>
      <ol><li>在工具注册表点「编辑」，核对命令、参数、可用岗位和费用，按需勾选「启用」再保存。MCP 服务开关单独管理。</li>
      <li>需要账号时在对应平台确认登录、权限和额度。MCP 测试连接会启动进程或访问服务，获取清单仅证明发现工具。</li>
      <li>工具注册表的「测试运行」会真实执行，可能计费。仅在获准后用样例验证，按任务编号查回结果并打开文件核对。</li></ol>
    </details>`;
}

// CLI JSON may contain temporary asset URLs or quote tokens. Keep only job references.
export function videoReceipt(raw: string) {
  const rows = new Set<string>();
  const keys = new Map([["taskid","任务"],["jobid","任务"],["submitid","提交"],["nodeid","节点"],["requestid","请求"]]);
  function walk(value: unknown, depth: number) {
    if (!value || typeof value !== "object" || depth > 5 || rows.size >= 8) return;
    for (const [name,v] of Object.entries(value)) {
      const label = keys.get(name.toLowerCase().replaceAll("_",""));
      if (label && (typeof v === "string" || typeof v === "number") && /^[a-zA-Z0-9_.-]{1,96}$/.test(String(v))) {
        rows.add(label + "编号 " + v);
      } else if (["data","result","output","task","job","node","jobs","nodes"].includes(name) || Array.isArray(value)) {
        walk(v,depth+1);
      }
      if (rows.size >= 8) break;
    }
  }
  try { walk(JSON.parse(raw),0); } catch { return ""; }
  return [...rows].join("\n");
}
const consent = '<label class="pr-device-confirm"><input type="checkbox">已核对任务、权限及可能消耗的额度，允许提交一次</label>';
const pending = new Set<string>();
export function renderDevices(root: HTMLElement, state?: ManagerSnapshot, openTools?: () => void) {
  if (state && !teamGate(state).canAdmin) {
    root.textContent = "仅管理员可以管理设备。";
    return;
  }
  const tools = state?.toolRegistry ?? [];
  const videos = videoTools(tools);
  const muse = state?.accounts.filter(a => a.providerId === "muse") ?? [];
  root.innerHTML = `<section class="pr-devices">
    <header><strong>本机与手机</strong><span data-platform>正在检查本机</span>
      <button type="button" data-check>刷新</button></header>
    <div data-phones></div>
    <div class="pr-device-cloud"><strong>执行环境</strong>
      <p>Muse · ${muse.length} 个本地账号，${muse.filter(a => a.authState === "authenticated").length} 个记录为已登录。云电脑运行状态需另行核对。</p>
      <p data-bot></p>
      <details><summary>配置 Grok Bot 例程</summary>
        <p>在本机进程环境配置官方例程地址 PRISM_GROK_BOT_WEBHOOK_URL 和密钥 PRISM_GROK_BOT_WEBHOOK_KEY，重开折光后生效。例程从 task 读取任务，用 requestId 核对记录。同账号的多个 Bot 共享浏览器登录。</p>
      </details>
      <div data-trigger hidden>
        <textarea aria-label="Grok Bot 任务" maxlength="2000" placeholder="仅发送这里填写的任务，请勿附上账号、凭据或客户资料"></textarea>
        ${consent}<button type="button" data-action="grok">发送到 Grok Bot</button>
      </div>
    </div>
    <header><strong>工具诊断</strong>
      ${openTools && !root.parentElement?.querySelector('[data-prism-brain="tools"]') ? '<button type="button" data-tools>工具注册表</button>' : ""}
    </header>
    <div data-cli>${toolDiagnostics(tools,state?.settings?.mcpServers??[])}</div>
    ${openTools ? '<button type="button" data-template disabled>预览新增模板</button>' : ""}
    ${videos.length ? `<details><summary>用已启用的 CLI 制作视频</summary>
      <select aria-label="视频工具">${videos.map((t,i) => `<option value="${i}">${esc(t.name)}</option>`).join("")}</select>
      <textarea aria-label="视频描述" placeholder="输入视频描述" maxlength="4000"></textarea>
      ${consent}<button type="button" data-action="video">提交视频任务</button></details>` : ""}
    <output aria-live="polite"></output>
    <details data-result hidden><summary>本次工具回执</summary><pre></pre></details>
  </section>`;
  const container = root.querySelector<HTMLElement>(".pr-devices")!;
  const get = <T extends HTMLElement = HTMLElement>(sel: string) => container.querySelector<T>(sel)!;
  const output = get("output");
  let scannedPhones: Phone[] = [];
  let lease05: DeviceLease | null = null;
  const show = (s: Status) => {
    if (s.phones) scannedPhones = s.phones;
    const visiblePhones = s.phones ?? scannedPhones;
    const present = (bin: string) => s.binaries.includes(bin);
    get("[data-platform]").textContent = s.platform === "macos" ? "Mac" : s.platform === "windows" ? "Windows" : s.platform;
    const missing = ["adb","scrcpy"].filter(b => !present(b));
    const labels = {ready:"已授权", authorize:"请在手机确认", offline:"已离线", other:"暂不可用"};
    const hasMate50 = visiblePhones.some(p => isHuaweiMate50RS(p.model));
    const phones = visiblePhones.map(p => {
      const mate50 = isHuaweiMate50RS(p.model);
      const f04 = mate50 ? `<button type="button" data-claim05="${esc(p.id)}" ${p.state === "ready" ? "" : "disabled"}>05领取</button>
        <button type="button" data-release05="${esc(p.id)}">05收回</button>` : "";
      return `<div class="pr-device-row"><span>${esc(p.model)} · ${esc(p.id.slice(0,5))} · ${labels[p.state]}${mate50 ? " · 05竞品真机" : ""}</span>
      <button type="button" data-device="${esc(p.id)}" ${p.state === "ready" && !missing.length ? "" : "disabled"}>打开镜像</button>${f04}</div>`;
    }).join("");
    get("[data-phones]").innerHTML = `<div class="pr-device-row"><span>安卓 · ${missing.length ? "未找到 "+missing.join("、") : "已找到平台工具与镜像程序"}</span>
      <button type="button" data-scan ${present("adb") ? "" : "disabled"}>检测安卓手机</button></div>
      ${phones || (s.phones ? "<p>未检测到设备，请检查连接及 USB 调试授权。</p>" : "")}
      ${hasMate50 ? '<label class="pr-device-confirm"><input type="checkbox" data-direct05>本次领取为 05 本人在本机 USB 直连操作；USB relay 或他人操作不得冒充自主</label>' : ""}
      ${s.platform === "macos" ? `<div class="pr-device-row"><span>iPhone · ${s.iphone ? "系统镜像" : "未找到系统镜像"}</span>
        <button type="button" data-iphone ${s.iphone ? "" : "disabled"}>打开 iPhone 镜像</button></div>` : ""}`;
    get("[data-bot]").textContent = s.grok ? "Grok Bot · 已配置地址，尚需核对例程回执" : "Grok Bot · 未配置有效的官方例程";
    get("[data-trigger]").hidden = !s.grok;
    get("[data-cli]").innerHTML = toolDiagnostics(tools,state?.settings?.mcpServers??[],s.binaries);
    if (openTools) get<HTMLButtonElement>("[data-template]").disabled =
      !deviceTemplates(Object.fromEntries(s.binaries.map(n => [n,n])),tools).length;
    if(openTools)get("[data-template]").hidden=get<HTMLButtonElement>("[data-template]").disabled;
    output.textContent = s.notice;
  };
  let busy = false;
  async function run(action: string, id?: string) {
    if (busy) return;
    busy = true;
    container.setAttribute("aria-busy","true");
    get("[data-result]").hidden = true;
    get("pre").textContent = "";
    output.textContent = "正在处理…";
    try {
      if (action === "templates" && openTools) {
        const entries = deviceTemplates((await inspect(action)).templatePaths, tools);
        if (!container.isConnected) return;
        if (!entries.length) { output.textContent = "没有可新增的模板。"; return; }
        prismUi.toolImportPreview = { entries, renamed:[], skipped:[] };
        output.textContent = "";
        openTools();
      } else if (action === "video" || action === "grok") {
        const button = get(`[data-action="${action}"]`);
        const input = button.parentElement!.querySelector("textarea")!;
        const task = input.value.trim();
        if (!task) { output.textContent = "请填写任务内容。"; input.focus(); return; }
        const video = action === "video" ? videos[Number(get<HTMLSelectElement>("select").value)] : undefined;
        if (action === "video" && !video) return;
        const key = video?.id ?? "grok";
        if (pending.has(key)) { output.textContent = "上次提交仍在处理，请稍候。"; return; }
        const approved = button.parentElement!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
        if (!approved.checked) {
          output.textContent = "请确认本次提交。";
          approved.focus();
          return;
        }
        approved.checked = false;
        pending.add(key);
        try {
          if (video) {
            const reply = await invoke<{ ok:boolean; output:string }>("run_registry_tool", { id:video.id, input:task });
            output.textContent = reply.ok ? "命令已返回，请核对生成状态和产物。" : "未确认成功，请先在平台核对原任务，避免重复提交。";
            const receipt = videoReceipt(reply.output);
            if (receipt) {
              get("pre").textContent = receipt;
              get("[data-result]").hidden = false;
            }
            if (reply.ok && task === input.value.trim()) input.value = "";
          } else {
            output.textContent = (await inspect("grok", undefined, task)).notice;
            if (task === input.value.trim()) input.value = "";
          }
        } finally { pending.delete(key); }
      } else {
        if (action === "claim05" || action === "release05") {
          const phone = scannedPhones.find(p => p.id === id);
          if (!phone) throw Error("请重新检测安卓手机后再核对 05 设备");
          if (action === "claim05") {
            const autonomous05 = container.querySelector<HTMLInputElement>("[data-direct05]")?.checked === true;
            const verdict = claimHuaweiMate50RS(lease05, {
              deviceId: phone.id,
              serial: phone.id,
              model: phone.model,
              seat: "05",
              holder: "05",
              operatorSeat: autonomous05 ? "05" : "unknown",
              accessPath: autonomous05 ? "direct-usb" : "usb-relay",
              now: Date.now(),
              ttlMs: 30_000,
              connected: phone.state === "ready",
              locked: false,
            });
            if (verdict.status !== "granted") throw verdict.reason;
            const status = await inspect("claim", id, "05");
            lease05 = verdict.lease;
            show(status);
            return;
          }
          const status = await inspect("release", id, "05");
          lease05 = releaseMobileDevice(lease05, "05");
          show(status);
          return;
        }
        if ((action === "scan" || action === "mirror") && id) {
          await inspect("claim", id, "local-operator");
        }
        if (action === "mirror" && id) {
          const phone = scannedPhones.find(p => p.id === id);
          const gate = planG07MirrorStart(phone?.model ?? "", currentG07Observation());
          if (gate.gated && !gate.allow) throw gate.reason;
        }
        show(await inspect(action,id));
      }
    } catch (e) {
      if(action==="status"){
        get("[data-platform]").textContent="本机检查失败";
        get("[data-cli]").innerHTML=toolDiagnostics(tools,state?.settings?.mcpServers??[]);
        get("[data-phones]").innerHTML='<div class="pr-device-row"><span>手机连接状态未知，请刷新重试</span><button type="button" data-scan disabled>检测安卓手机</button><button type="button" data-iphone disabled>打开 iPhone 镜像</button></div>';
        get("[data-trigger]").hidden=true;
        get("[data-bot]").textContent="Grok Bot · 配置待核对";
        if(openTools)get("[data-template]").hidden=true;
        output.textContent="未读到本机状态，当前仅显示已保存配置。请刷新重试。";
        return;
      }
      output.textContent = action === "video" ? "命令状态未知，请先核对平台记录。" :
        typeof e === "string" ? e : "无法连接本机服务。";
    } finally {
      busy = false;
      container.removeAttribute("aria-busy");
    }
  }
  container.addEventListener("input", event => {
    const target = event.target as HTMLElement;
    if (target.matches("textarea,select")) {
      const approval = target.parentElement?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (approval) approval.checked = false;
    }
  });
  container.addEventListener("click", event => {
    const b = (event.target as HTMLElement).closest("button");
    if (!b || b.disabled || busy) return;
    if (b.hasAttribute("data-tools")) openTools?.();
    else if (b.hasAttribute("data-template")) void run("templates");
    else if (b.hasAttribute("data-check")) void run("status");
    else if (b.hasAttribute("data-scan")) void run("scan");
    else if (b.hasAttribute("data-iphone")) void run("iphone");
    else if (b.dataset.device) void run("mirror", b.dataset.device);
    else if (b.dataset.claim05) void run("claim05", b.dataset.claim05);
    else if (b.dataset.release05) void run("release05", b.dataset.release05);
    else if (b.dataset.action) void run(b.dataset.action);
  });
  void run("status");
}
