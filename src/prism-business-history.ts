import type { Ledger } from "./prism-business-data";
import { latest, storeOnly, businessDay, previousDay, stores, isSensitive, label } from "./prism-business-collector";
import { currentRecords, reviewAction } from "./prism-business-records";
import { prismEsc as esc } from "./prism-team";
import {
  competitorGuardChanges,
  competitorSamplesToRankRows,
  mergeCompetitorRankRows,
  renderCompetitorBridge,
} from "./prism-c24-g02-bridge";

interface StoreEvent {
  store:string;platform:string;day:string;at:number;kind:string;source:string;
  summary:string;action:string;owner:string;next?:number;
}
// Derive this local timeline from the authorized ledger. No second copy of
// evidence, no chat context and no implicit export to shared project memory.
export function storeEvents(d:Ledger,store:string,platform="",now=Date.now()){
  if(![...stores,...d.extraStores??[]].includes(store))return [];
  const matches=(r:{store:string;platform:string})=>r.store===store&&(!platform||r.platform===platform);
  const events:StoreEvent[]=[];
  for(const m of latest(d.metrics.filter(m=>matches(m)&&storeOnly(m)))){
    events.push({store,platform:m.platform,day:m.day,at:Date.parse(m.captured),kind:"门店日报",owner:"02 商家经营",
      source:m.source,summary: m.coverage+" · 曝光 "+(m.views??"—")+" · 收藏 "+(m.saves??"—")+" · 评论 "+(m.comments??"—"),
      action:m.coverage==="完整"?"按同口径对照":"补查缺项"});
  }
  for(const r of currentRecords((d.records??[]).filter(matches))){
    let summary:string,action:string;
    switch(r.kind){
      case "缺口":{
        const done=events.some(e=>e.kind==="门店日报"&&e.platform===r.platform&&e.day===r.day&&e.summary.startsWith("完整"));
        summary=r.cause;
        action=done?"指标已补齐，原缺口留档":"核对原始报表";
        break;
      }
      case "评价":{
        const result=reviewAction(r);
        summary=[r.id,r.stars+" 星",r.reply,result.warning].filter(Boolean).join(" · ");
        action=result.action;break;
      }
      case "商品":
        summary=[r.id,r.state,r.booking].join(" · ");action="核对有效期与使用限制";break;
      case "直播":
        summary=r.id+" · "+r.state;action="核对进房与商品点击";break;
      case "投放":
        summary=[r.account,r.id,r.state].join(" · ");action=r.verified?"核对同店实投日期":"先确认账号归属";break;
    }
    events.push({store,platform:r.platform,day:r.day,at:Date.parse(r.captured),kind:r.kind,
      owner:"02 商家经营",source:r.proof,summary,action});
  }
  for(const plan of d.plans.filter(matches)){
    for(const f of plan.findings)events.push({store,platform:plan.platform,day:businessDay(f.at),at:f.at,kind:"作品复盘",
      source:f.evidence,summary:plan.goal+" · "+f.conclusion,action:f.action,owner:plan.owner,next:f.next});
  }
  const yesterday=previousDay(businessDay(now));
  return events.sort((a,b)=>b.day.localeCompare(a.day)||b.at-a.at)
    .map(e=>({...e,historical:e.day<yesterday,due:!!e.next&&e.next<=now}));
}

// F04 负责原始采样。这里只接收脱敏后的四平台公开榜单样本，做跨日对照。
export const legacyRankHeader="城市,商圈,平台,品类,榜单,原生分店ID,分店别名,品牌别名,卡片类型,场景,对标类型,采样日期,采样时间,来源复核,详情核对,口径版本,排名,热度,星级,评价量,收藏,打卡,套餐,价格,广告,原件引用";
export const rankHeader=legacyRankHeader+",完整范围证明";
export const rankPlatforms=["点评","美团","抖音","小红书"] as const;
export const rankCardKinds=["主卡","折叠店","同品牌多店","推广位"] as const;
export const rankBenchKinds=["同商圈","同场景","内容标杆"] as const;
export type RankSample={
  city:string;district:string;platform:string;category:string;board:string;
  nativeId:string;shop:string;brand:string;cardKind:string;scene:string;benchKind:string;
  day:string;captured:string;reviewed:boolean;detailChecked:boolean;definition:string;
  rank:number|null;heat:number|null;stars:number|null;reviews:number|null;saves:number|null;checkins:number|null;
  packageName:string;price:number|null;ad:string;proof:string;coverageProof?:string;
};
export type RankChange={
  city:string;district:string;platform:string;category:string;board:string;cardKind:string;
  nativeId:string;shop:string;benchKind:string;kind:string;day:string;detail:string;proof:string;prevProof:string;
};

const today=(now:number)=>new Date(now+8*3600000).toISOString().slice(0,10);
const validDate=(v:string)=>/^20\d\d-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const serialLike=(v:string)=>/\d{14,}|序列号|设备号|\b(?:imei|serial|udid|android[_-]?id|device[_-]?id)\b/i.test(v);
const safeText=(v:string,max:number)=>v.length>0&&v.length<=max&&!isSensitive(v)&&!serialLike(v)&&
  !/^[=+@-]|[\u0000-\u001f\u007f<>]|https?:|密钥|密码|cookie|token|bearer|secret/i.test(v);
const nativeId=(v:string)=>{
  if(!v)return "";
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(v)||isSensitive(v)||serialLike(v)||/^1[3-9]\d{9}$/.test(v))
    throw Error("原生分店ID仅允许脱敏短编号");
  return v;
};
const count=(v:string)=>{
  if(!v)return null;
  if(!/^(0|[1-9]\d{0,11})$/.test(v))throw Error("指标用非负整数，缺失留空");
  return Number(v);
};
const stars=(v:string)=>{
  if(!v)return null;
  if(!/^(?:[0-4](?:\.\d)?|5(?:\.0)?)$/.test(v))throw Error("星级用 0 至 5 且最多一位小数，缺失留空");
  return Number(v);
};
function split(line:string){
  const parts:string[]=[];
  const col=/(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y;
  do{
    const match=col.exec(line);
    if(!match||parts.length>=27)throw Error("核对列数和引号，单条记录请勿换行");
    parts.push((match[1]?.replace(/""/g,'"')??match[2]).trim());
    if(!match[3])break;
  }while(true);
  return parts;
}
const shopKey=(r:RankSample)=>[r.city,r.district,r.platform,r.category,r.board,r.nativeId||("cand:"+r.proof),r.cardKind].join("/");
const boardKey=(r:Pick<RankSample,"city"|"district"|"platform"|"category"|"board"|"cardKind">)=>
  [r.city,r.district,r.platform,r.category,r.board,r.cardKind].join("/");
const snapKey=(r:RankSample)=>shopKey(r)+"/"+r.day+"/"+r.captured;
const payload=(r:RankSample)=>JSON.stringify([r.city,r.district,r.platform,r.category,r.board,r.nativeId,r.shop,r.brand,
  r.cardKind,r.scene,r.benchKind,r.day,r.captured,r.reviewed,r.detailChecked,r.definition,r.rank,r.heat,r.stars,
  r.reviews,r.saves,r.checkins,r.packageName,r.price,r.ad,r.proof,r.coverageProof??""]);
const officialReady=(r:RankSample)=>!!r.nativeId&&r.reviewed&&r.detailChecked&&r.cardKind!=="推广位"&&r.ad!=="是";
const show=(n:number|null)=>n===null?"—":String(n);

export function parseRankSamples(text:string,now=Date.now()):RankSample[]{
  if(text.length>1000000)throw Error("请选择 1 MB 以内的 UTF-8 CSV");
  const lines=text.replace(/^\uFEFF/,"").trimEnd().split(/\r?\n/);
  const header=split(lines.shift()||"").join(",");
  const legacy=header===legacyRankHeader;
  if(![rankHeader,legacyRankHeader].includes(header)||!lines.length||lines.length>1000)throw Error("请使用指定 UTF-8 表头，每次 1 至 1000 行");
  const seen=new Set<string>();
  const rows=lines.map((line,i)=>{
    try{
      const row=split(line);
      const expected=legacy?26:27;
      if(row.length!==expected)throw Error("列数应为 "+expected);
      const [city,district,platform,category,board,id,shop,brand,cardKind,scene,benchKind,day,captured,
        reviewed,detail,definition,rank,heat,star,reviews,saves,checkins,pkg,price,ad,proof,coverage]=row;
      if(!(rankPlatforms as readonly string[]).includes(platform))throw Error("平台仅限点评、美团、抖音、小红书");
      if(!(rankCardKinds as readonly string[]).includes(cardKind))throw Error("卡片类型仅限主卡、折叠店、同品牌多店、推广位");
      if(!(rankBenchKinds as readonly string[]).includes(benchKind))throw Error("对标类型仅限同商圈、同场景、内容标杆");
      if(!["已核","待核"].includes(reviewed)||!["已核","待核"].includes(detail))throw Error("来源复核与详情核对只填已核或待核");
      if(!["是","否","未知"].includes(ad))throw Error("广告标记只填是、否或未知");
      for(const [name,value,max] of [["城市",city,16],["商圈",district,24],["品类",category,16],["榜单",board,32],
        ["分店别名",shop,32],["品牌别名",brand,32],["场景",scene,24],["口径版本",definition,24],["原件引用",proof,40]] as const){
        if(!safeText(value,max))throw Error(name+"须为脱敏短文本，不含链接、序列号或私密字段");
        try{label(value);}catch{throw Error(name+"须为脱敏短文本，不含链接、序列号或私密字段");}
      }
      if(pkg&&!safeText(pkg,40))throw Error("套餐须为脱敏摘要，缺失留空");
      if(!/^[\p{L}\d][\p{L}\d._-]*$/u.test(proof))throw Error("原件引用须为可回查的脱敏编号");
      if(coverage&&(!safeText(coverage,40)||!/^[\p{L}\d][\p{L}\d._-]*$/u.test(coverage)))throw Error("完整范围证明须为可回查的脱敏编号，缺失留空");
      if(!validDate(day)||!/^20\d\d-\d\d-\d\dT[0-2]\d:[0-5]\d:[0-5]\d\+08:00$/.test(captured)||
        !Number.isFinite(Date.parse(captured))||Date.parse(captured)>now||businessDay(Date.parse(captured))!==captured.slice(0,10)||
        day!==captured.slice(0,10)||day>today(now))
        throw Error("请核对北京时间采样日期与采样时间");
      const sample:RankSample={
        city,district,platform,category,board,nativeId:nativeId(id),shop,brand,cardKind,scene,benchKind,day,captured,
        reviewed:reviewed==="已核",detailChecked:detail==="已核",definition,
        rank:count(rank),heat:count(heat),stars:stars(star),reviews:count(reviews),saves:count(saves),checkins:count(checkins),
        packageName:pkg,price:count(price),ad,proof,coverageProof:coverage||undefined,
      };
      if(sample.rank!==null&&sample.rank<1)throw Error("排名从 1 起，缺失留空");
      const key=snapKey(sample);
      if(seen.has(key))throw Error("同一分店同一采样时点出现多次");
      seen.add(key);
      return sample;
    }catch(e){throw Error("第 "+(i+2)+" 行 · "+(e as Error).message);}
  });
  const coverageByCapture=new Map<string,string>();
  for(const row of rows){
    const key=[boardKey(row),row.day,row.captured].join("/");
    const proof=row.coverageProof??"";
    const old=coverageByCapture.get(key);
    if(old&&proof&&old!==proof)throw Error("同一榜单同一采样时点的覆盖证明不一致");
    coverageByCapture.set(key,old||proof);
  }
  return rows;
}

export function rankDelta(existing:RankSample[],incoming:RankSample[]){
  const known=new Map(existing.map(r=>[snapKey(r),r]));
  const delta:RankSample[]=[];
  for(const r of incoming){
    const old=known.get(snapKey(r));
    if(old){
      if(payload(old)!==payload(r))throw Error("同次采样冲突，请核对 "+(r.nativeId||r.proof));
      continue;
    }
    known.set(snapKey(r),r);delta.push(r);
  }
  if(known.size>5000)throw Error("本机竞品榜单记录超过 5000 条，请缩小样本");
  return delta;
}

export function latestRankSamples(rows:RankSample[]){
  const index=new Map<string,RankSample>();
  for(const row of rows){
    const key=shopKey(row)+"/"+row.day,prev=index.get(key);
    if(!prev||prev.captured<row.captured)index.set(key,row);
  }
  return [...index.values()].sort((a,b)=>b.day.localeCompare(a.day)||(a.rank??9999)-(b.rank??9999)||a.shop.localeCompare(b.shop));
}

export function officialRankBoards(rows:RankSample[],bench=""){
  const latestRows=latestRankSamples(rows).filter(r=>officialReady(r)&&(!bench||r.benchKind===bench));
  const days=[...new Set(latestRows.map(r=>r.day))].sort().reverse();
  const day=days[0]||"";
  const groups=new Map<string,RankSample[]>();
  for(const row of latestRows.filter(r=>r.day===day)){
    const key=boardKey(row);
    const list=groups.get(key)??[];
    list.push(row);groups.set(key,list);
  }
  return [...groups.entries()].map(([key,list])=>({
    key,day,cardKind:list[0].cardKind,city:list[0].city,district:list[0].district,platform:list[0].platform,
    category:list[0].category,board:list[0].board,
    rows:list.slice().sort((a,b)=>(a.rank??9999)-(b.rank??9999)||a.shop.localeCompare(b.shop)),
  }));
}

function boardCoverageComplete(todayRows:RankSample[]){
  if(!todayRows.length||todayRows.some(r=>!r.reviewed||!r.detailChecked))return {complete:false,proof:""};
  const official=todayRows.filter(officialReady);
  if(!official.length||official.some(r=>r.rank===null))return {complete:false,proof:""};
  const ranks=official.flatMap(r=>r.rank===null?[]:[r.rank]).sort((a,b)=>a-b);
  if(ranks[0]!==1||ranks.some((n,i)=>n!==i+1))return {complete:false,proof:""};
  const proof=todayRows[0].coverageProof??"";
  if(!proof||todayRows.some(r=>(r.coverageProof??"")!==proof))return {complete:false,proof:""};
  return {complete:true,proof};
}

function metricDelta(label:string,prev:number|null,next:number|null,invert=false){
  if(prev===null||next===null)return label+" 缺数留空";
  if(prev===next)return label+" 持平 "+next;
  const up=invert?next<prev:next>prev;
  const delta=Math.abs(next-prev);
  const shown=Number.isInteger(delta)?String(delta):delta.toFixed(1);
  return label+(up?" 上升 ":" 下降 ")+shown+(invert?" 名":"");
}

export function rankChanges(rows:RankSample[],bench=""):RankChange[]{
  const latestRows=latestRankSamples(rows).filter(r=>!bench||r.benchKind===bench);
  const byShop=new Map<string,RankSample[]>();
  for(const row of latestRows){
    const key=shopKey(row);
    const list=byShop.get(key)??[];
    list.push(row);byShop.set(key,list);
  }
  const boardDays=new Map<string,Set<string>>();
  for(const row of latestRows){
    const key=boardKey(row),set=boardDays.get(key)??new Set<string>();
    set.add(row.day);boardDays.set(key,set);
  }
  const changes:RankChange[]=[];
  const push=(r:RankSample,kind:string,detail:string,prevProof="")=>changes.push({
    city:r.city,district:r.district,platform:r.platform,category:r.category,board:r.board,cardKind:r.cardKind,
    nativeId:r.nativeId,shop:r.shop,benchKind:r.benchKind,kind,day:r.day,detail,proof:r.proof,prevProof,
  });
  for(const list of byShop.values()){
    const days=list.slice().sort((a,b)=>a.day.localeCompare(b.day));
    for(let i=0;i<days.length;i++){
      const cur=days[i],prev=days[i-1];
      const sameDay=rows.filter(r=>shopKey(r)===shopKey(cur)&&r.day===cur.day).sort((a,b)=>a.captured.localeCompare(b.captured));
      if(sameDay.length>1)push(cur,"同日更正","以 "+cur.captured+" 覆盖同日较早采样，保留原件 "+sameDay.map(r=>r.proof).join(" / "),sameDay[0].proof);
      if(!prev){
        if(officialReady(cur))push(cur,"上榜","首次进入正式观察，排名 "+show(cur.rank));
        else push(cur,cur.cardKind==="推广位"||cur.ad==="是"?"推广位":"待核","无原生ID或来源未复核不进正式排行");
        continue;
      }
      const gap=Math.round((Date.parse(cur.day)-Date.parse(prev.day))/86400000);
      if(gap>1)push(cur,"缺日","距上次采样缺 "+(gap-1)+" 日，不做插值");
      if(prev.definition!==cur.definition){
        push(cur,"口径变更","口径 "+prev.definition+" → "+cur.definition+"，指标不做跨口径升降",prev.proof);
        continue;
      }
      if(officialReady(prev)&&!officialReady(cur))push(cur,"未知","当日来源未复核或不可比，不能判定下榜",prev.proof);
      else if(!officialReady(prev)&&officialReady(cur))push(cur,"上榜","进入正式排行，排名 "+show(cur.rank),prev.proof);
      if(officialReady(prev)&&officialReady(cur)){
        const bits=[
          metricDelta("排名",prev.rank,cur.rank,true),
          metricDelta("热度",prev.heat,cur.heat),
          metricDelta("星级",prev.stars,cur.stars),
          metricDelta("评价量",prev.reviews,cur.reviews),
          metricDelta("收藏",prev.saves,cur.saves),
          metricDelta("打卡",prev.checkins,cur.checkins),
          prev.packageName===cur.packageName?"套餐 持平 "+(cur.packageName||"—"):"套餐 "+(prev.packageName||"—")+" → "+(cur.packageName||"—"),
          metricDelta("价格",prev.price,cur.price),
        ];
        push(cur,gap>1?"跨缺日对照":"同口径对照",bits.join(" · "),prev.proof);
      }
    }
  }
  for(const [key,days] of boardDays){
    const ordered=[...days].sort();
    for(let i=1;i<ordered.length;i++){
      const prevDay=ordered[i-1],day=ordered[i];
      const prevShops=latestRows.filter(r=>officialReady(r)&&boardKey(r)===key&&r.day===prevDay);
      const todayRows=latestRows.filter(r=>boardKey(r)===key&&r.day===day);
      const todayOfficial=todayRows.filter(officialReady);
      const todayIds=new Set(todayOfficial.map(r=>r.nativeId));
      const firstToday=todayRows[0];
      if(!firstToday)continue;
      const consecutive=previousDay(day)===prevDay;
      const coverage=boardCoverageComplete(todayRows);
      for(const gone of prevShops){
        if(todayIds.has(gone.nativeId))continue;
        const seenToday=todayRows.find(r=>r.nativeId===gone.nativeId);
        if(seenToday)continue;
        if(consecutive&&coverage.complete){
          changes.push({city:gone.city,district:gone.district,platform:gone.platform,category:gone.category,board:gone.board,
            cardKind:gone.cardKind,nativeId:gone.nativeId,shop:gone.shop,benchKind:gone.benchKind,kind:"下榜",
            day,detail:"本日完整范围证明覆盖的正式榜未见此原生分店",proof:coverage.proof,prevProof:gone.proof});
        }else{
          changes.push({city:gone.city,district:gone.district,platform:gone.platform,category:gone.category,board:gone.board,
            cardKind:gone.cardKind,nativeId:gone.nativeId,shop:gone.shop,benchKind:gone.benchKind,kind:"未知",
            day,detail:consecutive?"本日缺少一致完整范围证明、覆盖不完整或来源未复核，不能判定下榜":"跨缺日且无连续完整覆盖，不能判定下榜",
            proof:firstToday.proof,prevProof:gone.proof});
        }
      }
    }
  }
  return changes.sort((a,b)=>b.day.localeCompare(a.day)||a.kind.localeCompare(b.kind)||a.shop.localeCompare(b.shop));
}

function rankImportBlock(write:boolean,preview:RankSample[]){
  if(!write)return "<small>竞品榜单导入仅管理员可操作。只存脱敏摘要，不含设备序列号。</small>";
  return `<details ${preview.length?"open":""}><summary>导入四平台公开竞品榜单样本</summary>
    <p>F04 采样之后在此导入。按城市、商圈、平台、品类、榜单、原生分店ID和采样时点区分主卡、折叠店、同品牌多店与推广位。缺数留空。无原生ID或来源未复核不进正式排行；只有同一采样时点一致填写完整范围证明，且名次连续、来源与详情均已核，才可能判定下榜。</p>
    <code>${rankHeader}</code>
    <form data-biz-form="rankSamples" autocomplete="off">
      <label>榜单 CSV<input type="file" name="file" accept=".csv,text/csv" required></label>
      <button class="pr-btn ghost" type="submit">去重并预览</button>
    </form>
    ${preview.length?`<h4>待新增 ${preview.length} 条榜单样本</h4>
      <div class="biz-scroll">${preview.map(r=>`<p>${esc([r.day,r.platform,r.district,r.board,r.cardKind,r.shop,r.nativeId||"无原生ID",r.reviewed&&r.detailChecked?"已核":"待核",r.proof].join(" · "))}</p>`).join("")}</div>
      <form data-biz-form="confirmRankSamples" autocomplete="off">
        <label><input type="checkbox" required name="confirmed">来源、脱敏与授权已确认</label>
        <button class="pr-btn ghost" type="submit">确认导入榜单</button>
      </form>
      <button type="button" class="pr-btn ghost" data-rank-clear>放弃榜单预览</button>`:""}
  </details>`;
}

function rankBoardHtml(d:Ledger,bench:string){
  const derived=competitorSamplesToRankRows(d.competitorSamples??[],d.competitorReviews??[]);
  const rows=mergeCompetitorRankRows(d.rankSamples??[],derived);
  const guards=competitorGuardChanges(d.competitorSamples??[],d.competitorReviews??[]);
  if(!rows.length){
    if((d.competitorSamples??[]).length)return `${renderCompetitorBridge(d)}<small>05 样本尚未形成可对照分店榜。缺城市、缺原件或无榜名的记录只保留待核。</small>`;
    return "<small>尚无竞品榜单样本。导入并经 03 复核后，可按同商圈、同场景和内容标杆回看跨日异动。</small>";
  }
  const boards=officialRankBoards(rows,bench);
  const pending=latestRankSamples(rows).filter(r=>!officialReady(r)&&(!bench||r.benchKind===bench));
  const changes=[...rankChanges(rows,bench),...guards];
  const benches=["","同商圈","同场景","内容标杆"];
  return `<form data-biz-form="rankBench">
      <label>对标<select name="bench"><option value="">全部对标</option>${benches.filter(Boolean).map(item=>
        `<option value="${esc(item)}" ${item===bench?"selected":""}>${esc(item)}</option>`).join("")}</select></label>
      <button class="pr-btn ghost" type="submit">查看同口径对照</button>
    </form>
    <p>正式排行 ${boards.reduce((n,b)=>n+b.rows.length,0)} 条 · 待核或广告 ${pending.length} 条 · 异动 ${changes.length} 条。主卡与折叠店分榜，推广位不入正式排行。</p>
    ${boards.map(b=>`<details open><summary>${esc([b.day,b.city,b.district,b.platform,b.category,b.board,b.cardKind].join(" · "))}</summary>
      <div class="biz-scroll">${b.rows.map(r=>`<p>${esc([
        "第"+show(r.rank)+"名",r.shop,r.nativeId,r.brand,r.benchKind,r.scene,
        "热度 "+show(r.heat),"星级 "+show(r.stars),"评价 "+show(r.reviews),"收藏 "+show(r.saves),"打卡 "+show(r.checkins),
        "套餐 "+(r.packageName||"—"),"价格 "+show(r.price),"口径 "+r.definition,"03原件 "+r.proof,
      ].join(" · "))}</p>`).join("")}</div></details>`).join("")||"<small>当前没有可进入正式排行的已核样本。</small>"}
    ${pending.length?`<details><summary>未入正式排行 ${pending.length} 条</summary>
      <div class="biz-scroll">${pending.map(r=>`<p>${esc([r.day,r.cardKind,r.shop,r.nativeId||"无原生ID",r.ad==="是"||r.cardKind==="推广位"?"广告/推广":"待核",r.proof].join(" · "))}</p>`).join("")}</div></details>`:""}
    ${changes.length?`<details open><summary>跨日异动</summary>
      <div class="biz-scroll">${changes.slice(0,40).map(c=>`<details>
        <summary>${esc([c.day,c.kind,c.cardKind,c.shop,c.detail].join(" · "))}</summary>
        <small>03原件 ${esc(c.proof)}${c.prevProof?" · 对照 "+esc(c.prevProof):""} · ${esc([c.city,c.district,c.platform,c.board,c.benchKind].join(" · "))}</small>
      </details>`).join("")}</div></details>`:""}
    ${renderCompetitorBridge(d)}`;
}

export function historyPanel(d:Ledger,store:string,platform:string,write=false,preview:RankSample[]=[],bench=""){
  const names=[...stores,...d.extraStores??[]];
  const channels=new Set([...d.metrics,...d.plans,...d.records??[]].map(r=>r.platform));
  const options=(items:string[],chosen:string)=>items.map(item=>
    `<option value="${esc(item)}" ${item===chosen?"selected":""}>${esc(item)}</option>`).join("");
  const events=storeEvents(d,store,platform);
  return `<section class="pr-card"><h3>门店运营记忆</h3>
    <form data-biz-form="history">
      <label>门店<select name="store" required><option value="">选择一家门店</option>${options(names,store)}</select></label>
      <label>平台<select name="platform"><option value="">所有平台</option>${options([...channels],platform)}</select></label>
      <button class="pr-btn ghost" type="submit">回看历史与复盘</button>
    </form>
    ${store?`<p>${esc(store)} · ${esc(platform||"所有平台")} · ${events.length} 条。按业务日期记录，旧观察仅供回看。</p>
      <div class="biz-scroll">${events.map(e=>`<details>
        <summary>${esc([e.day,e.platform,e.kind,e.summary].join(" · "))}${e.due?" · 补查到期":""}</summary>
        <p>${esc(e.owner)} · ${esc(e.action)}${e.next?" · 补查 "+businessDay(e.next):""}</p>
        <small>${e.historical?"历史观察 · ":""}来源 ${esc(e.source)}</small></details>`).join("")}</div>`:
        "<small>按门店回看日报、评价、投放、商品、直播和复盘依据。仅本机可见。</small>"}
    </section>
    <section class="pr-card"><h3>竞品分店榜单与跨日异动</h3>
    ${rankImportBlock(write,preview)}
    ${rankBoardHtml(d,bench)}
    </section>`;
}
