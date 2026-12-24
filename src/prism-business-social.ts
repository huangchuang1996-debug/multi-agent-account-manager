// Shared by the desktop view and the offline collector. No I/O or platform SDK.
export const socialHeader="平台,作品编号,类型,主题,标题,发布日期,采集日期,点赞,收藏,评论,来源,凭证编号";
export const enrichedSocialHeader=socialHeader+",原作首屏观察,评论分类,需求摘要,评论凭证";
export type Social = {
  store?:string;
  opening?:string; demand?:{category:string; summary:string; proof:string};
  platform:string; id:string; format:string; topic:string; title:string; published:string; captured:string;
  likes:number|null; saves:number|null; comments:number|null; origin:string; proof:string;
};
export type SocialGrowth = {
  key:string; platform:string; id:string; samples:number; from:string; to:string;
  likes:number|null; saves:number|null; comments:number|null; net:number|null; status:string; text:string;
};
const day=86400000;
const today=(now:number)=>new Date(now+8*3600000).toISOString().slice(0,10);
const validDate=(v:string)=>/^20\d\d-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const integer=(v:string)=>{
  if(!v)return null;
  if(!/^(0|[1-9]\d{0,11})$/.test(v))throw Error("指标用非负整数，缺失留空");
  return Number(v);
};
const safe=(v:string,max:number)=>v.length>0&&v.length<=max&&!/^[=+@-]|[\u0000-\u001f\u007f<>\u2028\u2029\u202a-\u202e\u2066-\u2069\ufffd]|@|https?:|\d{11}|密钥|密码|cookie|token|bearer|secret|api[_ -]?key|sk-[a-z0-9_-]{12}/i.test(v);
const rowId=(r:Social)=>r.platform+"/"+r.id;
const snapshot=(r:Social)=>rowId(r)+"/"+r.captured;
const fields=(r:Social)=>[r.platform,r.id,r.format,r.topic,r.title,r.published,r.captured,r.likes,r.saves,r.comments,r.origin,r.proof];
const extraFields=(r:Social)=>[r.opening??"",r.demand?.category??"",r.demand?.summary??"",r.demand?.proof??""];
const sameRow=(a:Social,b:Social)=>JSON.stringify([fields(a),extraFields(a)])===JSON.stringify([fields(b),extraFields(b)]);
export function socialCsv(rows:Social[]){
  const enriched=rows.some(r=>r.opening||r.demand);
  const cells=(r:Social)=>enriched?fields(r).concat(extraFields(r)):fields(r);
  return [enriched?enrichedSocialHeader:socialHeader,...rows.map(r=>cells(r).map(x=>String(x??"").replace(/"/g,'""')).map(x=>/[",]/.test(x)?'"'+x+'"':x).join(","))].join("\n");
}
function split(line:string){
  const parts:string[]=[];
  // Quoted UTF-8 cells and doubled quotes are allowed. Newlines in cells are not.
  const col=/(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y;
  do {
    const match=col.exec(line);
    if(!match||parts.length>=16)throw Error("核对列数和引号，单条记录请勿换行");
    parts.push((match[1]?.replace(/""/g,'"')??match[2]).trim());
    if(!match[3])break;
  } while(true);
  return parts;
}
export function parseSocial(text:string,now=Date.now()):Social[]{
  const lines=text.replace(/^\uFEFF/,"").trimEnd().split(/\r?\n/);
  const header=split(lines.shift()!).join(",");
  if(text.length>1000000||!lines.length||lines.length>1000||![socialHeader,enrichedSocialHeader].includes(header))
    throw Error("请使用指定 UTF-8 表头，每次 1 至 1000 行");
  return lines.map((line,i)=>{
    try{
      const row=split(line);
      const [platform,id,format,topic,title,published,captured,l,s,c,origin,proof,opening,category,summary,commentProof]=row;
      if(row.length!==(header===socialHeader?12:16)||!["小红书","抖音","视频号"].includes(platform)||!["视频","图文"].includes(format)||!["公开","授权"].includes(origin))
        throw Error("请核对平台（小红书、抖音或视频号）、类型、来源与列数");
      if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)||/^1[3-9]\d{9}$/.test(id)||!safe(proof,40)||!/^[\p{L}\d][\p{L}\d._-]*$/u.test(proof))
        throw Error("请使用作品编号和脱敏凭证编号");
      if(!safe(topic,32)||!safe(title,120))throw Error("主题限 32 字、标题限 120 字，请移除链接、联系方式与敏感内容");
      if(!validDate(published)||!validDate(captured)||published>captured||captured>today(now))throw Error("请核对发布和采集日期");
      const result:Social={platform,id,format,topic,title,published,captured,likes:integer(l),saves:integer(s),comments:integer(c),origin,proof};
      if(opening){
        if(!safe(opening,120))throw Error("请用 120 字内脱敏文字概括原作首屏");
        result.opening=opening;
      }
      if(category||summary||commentProof){
        if(!["提问","抱怨","求推荐","想要更多"].includes(category)||!safe(summary,100)||!safe(commentProof,40)||
          !/^[\p{L}\d][\p{L}\d._-]*$/u.test(commentProof)||result.comments===0)
          throw Error("请核对评论分类、脱敏需求、凭证与评论数，未核实请留空");
        result.demand={category,summary,proof:commentProof};
      }
      return result;
    }catch(e){throw Error("第 "+(i+2)+" 行 · "+(e as Error).message);}
  });
}
export function collapseSocial(rows:Social[]){
  const kept=new Map<string,Social>();
  const order:string[]=[];
  for(const row of rows){
    const key=snapshot(row);
    const old=kept.get(key);
    if(!old){kept.set(key,row);order.push(key);continue;}
    if(old.published!==row.published||old.format!==row.format||old.topic!==row.topic)
      throw Error("同一作品的发布日期、类型或主题不一致，请核对 #"+row.id);
    kept.set(key,row);
  }
  return order.map(key=>kept.get(key)!);
}
export function socialDelta(existing:Social[],incoming:Social[]){
  const known=new Map(collapseSocial(existing).map(r=>[snapshot(r),r]));
  const works=new Map(collapseSocial(existing).map(r=>[rowId(r),r]));
  const delta:Social[]=[];
  for(const r of incoming){
    const old=known.get(snapshot(r));
    if(old){
      if(!sameRow(old,r))
        throw Error("同平台、作品、日期有冲突，请核对 "+r.platform+" #"+r.id);
      continue;
    }
    const work=works.get(rowId(r));
    if(work&&(work.published!==r.published||work.format!==r.format||work.topic!==r.topic))
      throw Error("同一作品的发布日期、类型或主题不一致，请核对 #"+r.id);
    known.set(snapshot(r),r);works.set(rowId(r),r);delta.push(r);
  }
  if(known.size>5000)throw Error("本机竞品记录超过 5000 条，请缩小样本");
  return delta;
}
function hypothesis(r:Social){
  const tactic=/[？?]|如何|为什么|怎么/.test(r.title)?"提问开场，可测试第一屏直接给出答案":
    /\d/.test(r.title)?"数字开场线索，可测试把数量与结果一起放在首屏":
    /避坑|别踩|误区|后悔/.test(r.title)?"风险提示，可测试先展示常见错误再给解法":"陈述式标题，可测试换成具体使用场景";
  const interaction=r.saves===null||r.comments===null?"补齐收藏和评论再判断互动倾向":
    r.saves>r.comments?"收藏多于评论，可测试可复用的步骤清单":r.comments>r.saves?"评论多于收藏，可测试结尾提出具体选择题":"收藏和评论持平，暂无明显倾向";
  return tactic+"。"+interaction+"。";
}
const delta=(next:number|null,prev:number|null)=>next===null||prev===null?null:next-prev;
const signed=(v:number|null)=>v===null?"—":(v>0?"+":"")+v;
export function socialGrowth(rows:Social[]):SocialGrowth[]{
  const works=new Map<string,Social[]>();
  for(const row of collapseSocial(rows)){
    const key=rowId(row);
    if(!works.has(key))works.set(key,[]);
    works.get(key)!.push(row);
  }
  return [...works.entries()].map(([key,list])=>{
    const days=list.slice().sort((a,b)=>a.captured.localeCompare(b.captured)||a.proof.localeCompare(b.proof));
    const latest=days.at(-1)!;
    if(days.length<2){
      const text="低样本 · 仅 "+days.length+" 个采样日，不计跨日净增长";
      return {key,platform:latest.platform,id:latest.id,samples:days.length,from:latest.captured,to:latest.captured,
        likes:null,saves:null,comments:null,net:null,status:"低样本",text};
    }
    const prev=days.at(-2)!;
    const likes=delta(latest.likes,prev.likes),saves=delta(latest.saves,prev.saves),comments=delta(latest.comments,prev.comments);
    const net=likes===null||saves===null||comments===null?null:likes+saves+comments;
    const status=net===null?"指标缺失":net<0?"负增长":net===0?"持平":"净增长";
    const text=status+" · "+prev.captured+"→"+latest.captured+" · 赞 "+signed(likes)+" / 藏 "+signed(saves)+" / 评 "+signed(comments)+
      " · 合计 "+signed(net)+" · 采样日 "+days.length+" · 互动变化不能推断到店或成交";
    return {key,platform:latest.platform,id:latest.id,samples:days.length,from:prev.captured,to:latest.captured,likes,saves,comments,net,status,text};
  });
}
export function analyzeSocial(rows:Social[]){
  const cleaned=collapseSocial(rows);
  const latest=new Map<string,Social>();
  for(const row of cleaned){
    const old=latest.get(rowId(row));
    if(!old||old.captured<row.captured)latest.set(rowId(row),row);
  }
  const sum=(r:Social)=>r.likes===null||r.saves===null||r.comments===null?null:r.likes+r.saves+r.comments;
  const group=(r:Social)=>{
    const age=(Date.parse(r.captured)-Date.parse(r.published))/day;
    const window=age<=2?"0–2天":age<=7?"3–7天":age<=30?"8–30天":"31天以上";
    return [r.platform,r.format,r.topic,window,r.captured].join(" · ");
  };
  const groups=new Map<string,number[]>();
  for(const r of latest.values()){
    const total=sum(r);
    if(total===null)continue;
    const k=group(r);
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k)!.push(total);
  }
  for(const values of groups.values())values.sort((a,b)=>a-b);
  const growth=new Map(socialGrowth(cleaned).map(g=>[g.key,g]));
  return [...latest.values()].map(r=>{
    const total=sum(r),k=group(r),scores=groups.get(k)??[];
    const n=scores.length-(total===null?0:1);
    const idx=total===null?-1:scores.indexOf(total);
    const at=(i:number)=>scores[idx>=0&&i>=idx?i+1:i];
    const median=n>=3?(at(Math.floor((n-1)/2))+at(Math.floor(n/2)))/2:null;
    const ratio=total===null||!median?null:total/median;
    const verdict=total===null?"指标缺失":median===null?"对照不足":!median?"基线为零":ratio!>=2?"爆款候选":"常规样本";
    const g=growth.get(rowId(r));
    const detail=k+" · 赞 "+(r.likes??"—")+" / 藏 "+(r.saves??"—")+" / 评 "+(r.comments??"—")+" · 互动合计 "+(total??"—")+
      " · 其他完整作品 "+n+" 篇 · 中位数 "+(median??"—")+" · 倍数 "+(ratio===null?"—":ratio.toFixed(2))+
      " · "+(g?.text??"低样本 · 仅 1 个采样日，不计跨日净增长");
    const idea=hypothesis(r);
    const evidence=detail+"。"+verdict+"。"+idea+"来源 "+r.origin+" "+r.proof+" · 作品 #"+r.id+" · 发布 "+r.published+"。仅作选题假设，未经平台复核。统计与成交证据分开，互动不能推断成交。";
    return {r,verdict,ratio,detail,idea,evidence,growth:g};
  }).sort((a,b)=>(b.ratio??-1)-(a.ratio??-1)||b.r.captured.localeCompare(a.r.captured));
}
