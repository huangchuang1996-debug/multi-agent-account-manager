// 蜂巢实验室面板：折光界面→蜂巢/飞书存储的可回退隔离测试路径。
// 仅 hiveLabEnabled 时由 prism-ui 挂载；默认关闭，生产界面零变化。
// 内存适配器为默认隔离存储，原件区所读即所写；真实飞书（lark-cli）未在
// 界面层接入——分界如实标注，不冒充真实连接。render+bind 同 prism-business 模式。

import {firstRound} from "./prism-first-round";
import type {Topic} from "./prism-first-round";
import type {WorkOrder} from "./prism-bot-delivery";
import {renderH48LoopPanel,bindH48LoopPanel} from "./prism-h48-panel";
import {renderH49Panel,bindH49Panel} from "./prism-h49-panel";
import {createH49ProductionVerifyPorts, type H49VerifyHostDeps} from "./prism-h49-verify-host";

// ---------------- 隔离内存适配器（界面内替身，所读即所写可核对原件） ----------------
export interface MemTable{rows:Map<string,{metrics:Record<string,number|null>;revision:number;source?:string}>}
export function memFeishu(){
  const rows:MemTable["rows"]=new Map();
  return {
    rows,
    async read(key:string){return rows.get(key)??null;},
    async write(key:string,value:{metrics:Record<string,number|null>;source:string},expectedRevision:number){
      const cur=rows.get(key);
      if((cur?.revision??0)!==expectedRevision)return {ok:false as const,reason:"revision_conflict"};
      rows.set(key,{...value,revision:(cur?.revision??0)+1});
      return {ok:true as const,revision:(cur?.revision??0)+1};
    },
    async readback(key:string){const v=rows.get(key);return v?{...v}:null;},
  };
}

// ---------------- 真实飞书适配器（经Tauri invoke→lark-cli,隔离测试base） ----------------
// 与memFeishu同接口。幂等靠record-upsert(话题编号唯一键);revision乐观锁降级为
// 远端读改写语义——upsert本身幂等,冲突检测让位,如实标注差异。listKeys供bridge hydrate。
export interface LarkTarget{baseToken:string;tableId:string}
type InvokeFn=(cmd:string,args:Record<string,unknown>)=>Promise<unknown>;
export function createLarkAdapter(invoke:InvokeFn,target:LarkTarget){
  function parseRows(raw:unknown):{rows:unknown[][];fields:string[];recordIds:string[]}{
    try{
      const x=typeof raw==="string"?JSON.parse(raw):raw;
      const d=(x as {data?:{data?:unknown[][];fields?:string[];record_id_list?:string[]}})?.data;
      return {rows:(d?.data??[]) as unknown[][],fields:(d?.fields??[]) as string[],recordIds:(d?.record_id_list??[]) as string[]};
    }catch{return {rows:[],fields:[],recordIds:[]};}
  }
  async function listRecords(keyFilter?:string){
    const filter=keyFilter?{conjunction:"and",conditions:[{field_name:"话题编号",operator:"is",value:keyFilter}]}:undefined;
    const out=await invoke("hive_lark_list",{baseToken:target.baseToken,tableId:target.tableId,filterJson:filter?JSON.stringify(filter):undefined});
    return parseRows(out);
  }
  async function readWithId(key:string){
    const {rows,fields,recordIds}=await listRecords(key);
    if(rows.length===0)return null;
    const ci=fields.indexOf("内容JSON");
    try{
      return {recordId:recordIds[0]??"",value:JSON.parse(String(rows[0][ci]??"")) as {metrics:Record<string,number|null>;revision:number;source?:string}};
    }catch{return null;}
  }
  return {
    target,
    async read(key:string){
      const r=await readWithId(key);
      return r?.value??null;
    },
    async write(key:string,value:{metrics:Record<string,number|null>;source:string},expectedRevision:number){
      try{
        const curRow=await readWithId(key);
        const cur=curRow?.value??null;
        if((cur?.revision??0)!==expectedRevision)return {ok:false as const,reason:"revision_conflict"};
        const revision=(cur?.revision??0)+1;
        const fields={
          "话题编号":key.slice(0,90),
          "内容JSON":JSON.stringify({metrics:value.metrics,source:value.source,revision}),
          "类型":"实验室-日报","状态":"已同步","创建时间":String(Date.now()),
        };
        // 幂等:record-upsert不按业务键判重(lark-cli文档实证)——命中须带recordId走更新,否则每次新建行
        const out=await invoke("hive_lark_write",{baseToken:target.baseToken,tableId:target.tableId,fieldsJson:JSON.stringify(fields),recordId:curRow?.recordId||undefined});
        const x=typeof out==="string"?JSON.parse(out):out;
        if((x as {ok?:boolean})?.ok===false)return {ok:false as const,reason:"lark_error:" +JSON.stringify((x as {error?:unknown}).error??"").slice(0,120)};
        return {ok:true as const,revision};
      }catch(e){return {ok:false as const,reason:String((e as Error)?.message??e)};}
    },
    async readback(key:string){return this.read(key);},
    async listKeys(){
      const {rows,fields}=await listRecords();
      const ki=fields.indexOf("话题编号");
      return rows.map(r=>String(r[ki]??"")).filter(Boolean);
    },
  };
}

// 存储分界判断:localStorage显式标记,默认内存。目标base/table同通道可配,
// 缺省指向隔离测试base hive话题表(冒烟实证表,非生产)。
export function hiveStoreMode():"memory"|"lark"{
  try{return typeof localStorage!=="undefined"&&localStorage.getItem("prism.hiveStore")==="lark"?"lark":"memory";}catch{return "memory";}
}
export function hiveLarkTarget():LarkTarget{
  try{
    const b=typeof localStorage!=="undefined"?localStorage.getItem("prism.hiveBaseToken"):null;
    const t=typeof localStorage!=="undefined"?localStorage.getItem("prism.hiveTableId"):null;
    if(b&&t)return {baseToken:b,tableId:t};
  }catch{/*降级默认*/}
  return {baseToken:"ZTJobBRt5aT7uMsjYUucQwCBnbc",tableId:"tblo9YA2MNwyqBLj"};
}

const SEATS=[
  {id:"m01",name:"01",seat:"01"},{id:"m02",name:"02",seat:"02"},{id:"m03",name:"03",seat:"03"},
  {id:"m05",name:"05",seat:"05"},{id:"grok",name:"Grok",seat:"Grok"},
];

// ---------------- 会话状态（模块级，参考 prism-business ledger 模式） ----------------
interface LabSession{
  feishu:ReturnType<typeof memFeishu>;
  chain:ReturnType<typeof firstRound>;
  topic:Topic|null;
  identity:string;
  log:string[];
  storeKey:string;
  mode:"memory"|"lark";
  larkPending?:boolean; // lark模式但invoke未注入的降级态——界面诚实标注,不入库语义
}
let lab:LabSession|null=null;
let labInvoke:InvokeFn|null=null; // bind时由ctx.invoke注入,lark模式必需
export function setHiveLabInvoke(invoke:InvokeFn){
  labInvoke=invoke;
  // pending降级session无需手动清理:storeKey含"|pending"后缀,invoke注入后key自然不匹配,
  // session()重建真lark链路(H44-2时序;key机制保证,变异核验实证手动清理属冗余)
}
function session(storeKey:string):LabSession{
  const mode=hiveStoreMode();
  // lark模式但invoke未注入(先render后bind的合法时序):降级内存镜像+诚实标注,不抛错崩溃
  const pending=mode==="lark"&&!labInvoke;
  const key=storeKey+"|"+mode+(pending?"|pending":"");
  if(lab&&lab.storeKey===key)return lab;
  let feishu:ReturnType<typeof memFeishu>;
  if(mode==="lark"&&!pending){
    feishu=createLarkAdapter(labInvoke as InvokeFn,hiveLarkTarget()) as unknown as ReturnType<typeof memFeishu>;
  }else{
    feishu=memFeishu();
  }
  lab={
    feishu,mode,
    larkPending:pending||undefined,
    chain:firstRound({feishu,members:SEATS,store:"测试店苏杭汇",now:Date.now()}),
    topic:null,identity:"m01",log:[],storeKey:key,
  };
  return lab;
}
export function resetHiveLab(){lab=null;labInvoke=null;} // 测试与回退用(连invoke一并复位,保证时序测试隔离)

const esc=(v:string)=>v.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const ORDER_STATE_LABEL:Record<string,string>={
  pending:"待派发",submitted:"已提交",accepted:"已受理","seat-confirmed":"席位确认",
  executing:"执行中",delivered:"已交付",readback:"已回读",reviewed:"已复核",
  returned:"已退回",unknown:"结果未知",revoked:"已撤销",
};

// ---------------- render ----------------
export function renderHivePanel(s:{settings?:{hiveLabEnabled?:boolean};platform?:string},storeKey="默认店"){
  void s;
  const l=session(storeKey);
  const t=l.topic;
  const orders=t?t.orders:[];
  const stage=(cond:boolean)=>cond?"":"disabled";
  const hasTopic=!!t;
  const adopted=!!t?.adoptedBy;
  const reviewedAll=orders.length>0&&orders.every(o=>o.state==="reviewed");
  // 多工单逐张流转：按钮启停按「是否存在可处理的工单」而非「任一已发生」——
  // 否则第一单完成后其余工单死区(真实浏览器实测暴露的缺陷)。
  const anyUnclaimed=orders.some(o=>!(o as WorkOrder&{claimant?:string}).claimant);
  const anyToDeliver=orders.some(o=>(o as WorkOrder&{claimant?:string}).claimant&&!["delivered","readback","reviewed"].includes(o.state));
  const anyToReview=orders.some(o=>["delivered","readback"].includes(o.state));
  const memRows=(l.feishu as {rows?:Map<string,{metrics:Record<string,number|null>;revision:number}>}).rows;
  const rowsHtml=memRows?[...memRows.entries()].map(([k,v])=>
    `<tr><td class="hv-key">${esc(k)}</td><td>${esc(JSON.stringify(v.metrics))}</td><td>v${v.revision}</td></tr>`).join(""):null;
  const ordersHtml=orders.length?orders.map(o=>{
    const c=(o as WorkOrder&{claimant?:string}).claimant;
    return `<tr><td>${esc(o.id.slice(-8))}</td><td>${esc(o.seat)}</td><td>${esc(o.scope)}</td>
      <td>${esc(ORDER_STATE_LABEL[o.state]??o.state)}</td><td>${esc(c??"—")}</td></tr>`;
  }).join(""):`<tr><td colspan="5" class="hv-muted">尚无工单</td></tr>`;
  return `<section class="pr-card hive-lab" data-hive-lab>
    <div class="hive-banner">⚠ 隔离测试 · 虚构数据 · 不写生产 · 不写真实飞书</div>
    <p class="pr-muted">${l.larkPending
      ?"存储：<b>lark通道未就绪</b>——已配置真实飞书隔离base模式,但invoke尚未注入(界面初始化时序),当前为内存预览,<b>不写飞书、不入库</b>。面板动作绑定后自动切换真实链路。"
      :l.mode==="lark"
      ?`存储：<b>真实飞书·隔离测试base</b>（${esc(hiveLarkTarget().tableId)}）——经Tauri invoke→lark-cli真实写入,原件回读即远端所见；非生产表,分界如此。`
      :"存储：<b>内存模拟适配器</b>（所读即所写，原件区可逐字核对）｜真实飞书未在本界面接入，分界如此，不冒充。如需真实隔离base:localStorage[prism.hiveStore]=lark"}</p>
    <div class="hive-identity-row">
      <label>当前操作身份
        <select data-hive-identity>
          ${SEATS.map(m=>`<option value="${m.id}"${l.identity===m.id?" selected":""}>${esc(m.name)}（${esc(m.seat)}席）</option>`).join("")}
        </select>
      </label>
      <span class="hv-muted">拍板须01主理人身份；领单须02；复核须03——身份不符将被流程拒绝（这正是验收点）。</span>
    </div>
    <div class="hive-actions">
      <button class="pr-btn" data-hive-action="writeDaily" type="button">① 写虚构日报</button>
      <button class="pr-btn" data-hive-action="openTopic" type="button" ${stage(true)}>② 开异常议题</button>
      <button class="pr-btn" data-hive-action="propose" type="button" ${stage(hasTopic&&!adopted)}>③ 提案(执行02/复核03)</button>
      <button class="pr-btn primary" data-hive-action="adopt" type="button" ${stage(hasTopic&&!adopted)}>④ 拍板派单</button>
      <button class="pr-btn" data-hive-action="claim" type="button" ${stage(adopted&&anyUnclaimed)}>⑤ 领单</button>
      <button class="pr-btn" data-hive-action="deliver" type="button" ${stage(anyToDeliver)}>⑥ 交付(附核验)</button>
      <button class="pr-btn" data-hive-action="review" type="button" ${stage(anyToReview)}>⑦ 异人复核</button>
      <button class="pr-btn" data-hive-action="retrospect" type="button" ${stage(reviewedAll)}>⑧ 复盘再提案</button>
    </div>
    <div class="hive-state">
      <h3>链路状态</h3>
      <p>${t?`议题 <b>${esc(t.decisionId)}</b> · ${t.state==="open"?"进行中":"已关闭"} · 拍板:${t.adoptedBy?esc(t.adoptedBy):"未"} · 复盘:${t.retro?esc(t.retro):"未"}`:"尚无议题——尚未开始。"}</p>
      <table class="hv-table"><thead><tr><th>工单</th><th>席位</th><th>动作</th><th>状态</th><th>认领人</th></tr></thead><tbody>${ordersHtml}</tbody></table>
    </div>
    <div class="hive-ledger" data-hive-ledger>
      <h3>飞书原件区${l.mode==="lark"?"（真实飞书·远端为准）":"（内存适配器逐字）"}</h3>
      ${l.mode==="lark"
        ?`<p class="hv-muted">lark模式不在界面缓存副本——原件以隔离base表内行为准（话题编号=幂等键,内容JSON=数值与修订号）。界面日志区逐笔记录写入回执,可对照飞书表逐字核验。</p>`
        :(rowsHtml?`<table class="hv-table"><thead><tr><th>定位键</th><th>数值</th><th>版本</th></tr></thead><tbody>${rowsHtml}</tbody></table>`:`<p class="hv-muted">尚无写入记录</p>`)}
    </div>
    ${renderH48LoopPanel()}
    ${renderH49Panel()}
    <details class="hive-log"><summary>操作日志（${l.log.length}）</summary>
      ${l.log.slice(-20).map(x=>`<div class="hv-logline">${esc(x)}</div>`).join("")}
    </details>
  </section>`;
}

// ---------------- bind ----------------
export interface HiveUiCtx{
  invoke?:(cmd:string,args?:Record<string,unknown>)=>Promise<unknown>;
  notice?(msg:string):void;
  rerender():void;
  // 1734M：H49 三路核验生产宿主依赖（正式日报表目标/批次与快照装载器）。
  // 缺配置时端口诚实抛错，消费层显示未接入——不虚构通过。
  h49Verify?:H49VerifyHostDeps;
}
export function bindHivePanel(ctx:HiveUiCtx,storeKey="默认店"){
  const root=document.querySelector<HTMLElement>("[data-hive-lab]");
  if(!root)return;
  if(typeof ctx.invoke==="function")setHiveLabInvoke(ctx.invoke as InvokeFn);
  const l=session(storeKey);
  const say=(m:string)=>{l.log.push(`${new Date().toISOString().slice(11,19)} ${m}`);ctx.notice?.(m);};
  const idSel=root.querySelector<HTMLSelectElement>("[data-hive-identity]");
  idSel?.addEventListener("change",()=>{if(idSel.value)l.identity=idSel.value;});
  root.querySelectorAll<HTMLButtonElement>("[data-hive-action]").forEach(btn=>{
    btn.addEventListener("click",()=>void (async()=>{
      const act=btn.dataset.hiveAction??"";
      const who=l.identity;
      try{
        if(act==="writeDaily"){
          const r=await l.chain.writeDailyRow({platform:"douyin-laike",accountAlias:"shh-dy",
            businessDay:new Date(Date.now()-86400000).toISOString().slice(0,10),
            metrics:{visitors:230,exposure:3100},evidenceStore:"测试店苏杭汇"});
          say(`写日报: ${r.status}`);
        }else if(act==="openTopic"){
          l.topic=await l.chain.openAnomalyTopic({title:"商品访问下降且五星评价反复出现排队久",evidence:"虚构样例"});
          say(`开议题 ${l.topic.decisionId}`);
        }else if(act==="propose"){
          if(!l.topic)return say("先开议题");
          l.chain.propose(l.topic,{executor:"m02",reviewer:"m03",metric:"排队相关差评占比",hours:72,actions:["到店提示优化","等位告知"]});
          say("提案已登记: 执行02/复核03/两动作");
        }else if(act==="adopt"){
          if(!l.topic?.proposal)return say("先提案");
          const r=await l.chain.adopt(l.topic,l.topic.proposal,"桌面-蜂巢实验室",who);
          say(r.ok?`拍板成功派单${r.workOrders.length}张`:`拍板被拒: ${r.reason}`);
        }else if(act==="claim"){
          const o=l.topic?.orders.find(x=>!(x as WorkOrder&{claimant?:string}).claimant);
          if(!o)return say("无待领工单");
          const r=l.chain.claimOrder(o,who,o.revision);
          say(r.ok?"领单成功":`领单被拒: ${r.reason}`);
        }else if(act==="deliver"){
          const o=l.topic?.orders.find(x=>(x as WorkOrder&{claimant?:string}).claimant&&!["delivered","readback","reviewed"].includes(x.state));
          if(!o)return say("无待交付工单");
          const r=l.chain.deliverOrder(o,who,"到店提示已上线（隔离虚构交付）","att-lab-1",true);
          say(r.status==="rejected"?`交付被拒: ${r.reason}`:`交付受理 state=${o.state}`);
        }else if(act==="review"){
          const o=l.topic?.orders.find(x=>["delivered","readback"].includes(x.state));
          if(!o)return say("无待复核工单");
          const r=l.chain.reviewOrder(o,who,"pass","隔离复核：证据与标记一致");
          say(r.ok?"复核通过":`复核被拒: ${r.reason}`);
        }else if(act==="retrospect"){
          if(!l.topic)return say("先开议题");
          const r=l.chain.retrospect(l.topic,{outcome:"排队差评占比下降（隔离虚构观察）",sampleSufficient:true});
          say(r.ok?`复盘关闭，再提案 ${r.nextProposal?.id??""}`:`复盘被拒: ${"reason" in r?r.reason:"未知"}`);
        }
      }catch(e){say(`异常: ${e instanceof Error?e.message:String(e)}`);}
      ctx.rerender();
    })());
  });
  bindH48LoopPanel(ctx);
  // 1734M：verifyFeedPorts 接生产宿主——F/G/H 真实只读函数经注入依赖取数；
  // h49Verify 未配置时端口缺省，面板保持「核验端口未注入」诚实态。
  bindH49Panel(ctx.h49Verify&&typeof ctx.invoke==="function"?{
    ...ctx,
    verifyFeedPorts:createH49ProductionVerifyPorts({...ctx.h49Verify,invoke:ctx.invoke}),
    verifyFeedDay:ctx.h49Verify.businessDay,
  }:ctx);
}
