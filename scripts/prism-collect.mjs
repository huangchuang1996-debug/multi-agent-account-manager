#!/usr/bin/env node
// Node 22.18+. Reads only explicitly selected local, sanitized exports.
import { readFileSync,statSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseSocial, socialDelta, socialCsv, analyzeSocial, socialHeader } from "../src/prism-business-social.ts";
import { extraStores, mergeOperations, dailyHeader } from "../src/prism-business-collector.ts";
const cli=process.argv[1].split(/[\\/]/).at(-1);
const help=`折光 · 离线采集核对（源码版 Node 22.18+，独立包 Node 18+）
node ${cli} daily-template
node ${cli} daily [--stores 新增门店.txt] 运营.csv ...
node ${cli} template
node ${cli} merge 竞品.csv ...
node ${cli} analyze 竞品.csv ...
node ${cli} raw-template
node ${cli} raw-check --day YYYY-MM-DD --captured YYYY-MM-DDTHH:mm+08:00 [--platform 抖音来客或美团经营宝] [--merchants 门店映射.csv] 原始.csv ...
node ${cli} raw-formal --day YYYY-MM-DD --captured YYYY-MM-DDTHH:mm+08:00 [--platform 抖音来客或美团经营宝] [--merchants 门店映射.csv] 原始.csv ... > 正式批次.json
每次最多 30 份 UTF-8 文件。仅处理已获准的非财务导出。
新增门店每行一家，最多 25 家。日报取数时间采用 YYYY-MM-DDTHH:mm:ss+08:00。
原始报表日期必须是报表实际日期；曝光人数不得用次数替代。门店映射每行两列：门店,报表商户名。
门店合计的作品编号留空。竞品类型填图文或视频，来源填公开或授权，日期用 YYYY-MM-DD。
输出到终端。日报可粘贴到门店经营的回执框，合并后的竞品 CSV 可导入选题与对标。`;
function local(file,suffix){
  if(!file||!file.toLowerCase().endsWith(suffix)||/^(?:\\\\|\/\/)/.test(file))throw Error("请选择本机 "+suffix+" 文件");
  const meta=statSync(file);
  if(!meta.isFile()||meta.size>1000000)throw Error("每个文件需为 1 MB 以内的 UTF-8 文本");
  return readFileSync(file,"utf8").replace(/^\uFEFF/,"");
}
const rawTemplate="门店,平台,报表日期,曝光人数,新增收藏,新增评价";
const rawPlatforms=["抖音来客","美团经营宝"];
const rawStores=["苏杭汇","江南公社","海屿季","芝小官","PARTYKING星悦里","PARTYKING钜潮荟"];
const rawRoutes=[
  ...["苏杭汇","江南公社","海屿季","芝小官"].flatMap(store=>rawPlatforms.map(platform=>({store,platform}))),
  ...["PARTYKING星悦里","PARTYKING钜潮荟"].map(store=>({store,platform:"抖音来客"})),
];
const squash=value=>String(value??"").normalize("NFKC").toUpperCase().replace(/[\s()（）\[\]【】·._-]/g,"");
function csvCells(line){
  const parts=[];
  const col=/(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y;
  do{
    const match=col.exec(line);
    if(!match||parts.length>=80)throw Error("CSV 列数或引号不符，单条记录请勿换行");
    parts.push((match[1]?.replace(/""/g,'"')??match[2]).trim());
    if(!match[3])break;
  }while(true);
  return parts;
}
function parseDay(value,label="报表日期"){
  const text=String(value??"").trim();
  const match=/^(20\d\d)[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(text);
  if(!match)throw Error(label+"需为 YYYY-MM-DD");
  const [,yy,mm,dd]=match,y=+yy,m=+mm,d=+dd;
  const date=new Date(Date.UTC(y,m-1,d));
  if(date.getUTCFullYear()!==y||date.getUTCMonth()!==m-1||date.getUTCDate()!==d)throw Error(label+"不是有效日期");
  return yy+"-"+mm.padStart(2,"0")+"-"+dd.padStart(2,"0");
}
function parseMetric(value,label){
  const text=String(value??"").trim();
  if(!text||/^(?:--|-|—|–|暂无|未知|N\/?A)$/i.test(text))return null;
  const suffix=/(人|次|条)$/.exec(text)?.[1]??"";
  if(suffix==="次")throw Error(label+"不得使用次数口径");
  const body=(suffix?text.slice(0,-1):text).replace(/\s/g,"");
  if(!/^(?:0|[1-9]\d{0,11}|[1-9]\d{0,2}(?:,\d{3}){1,4})$/.test(body))throw Error(label+"需为非负整数或缺项标记");
  return Number(body.replace(/,/g,""));
}
const forbiddenHeader=/金额|收入|营收|流水|成交|订单|核销|GMV|销售额|消费|费用|成本|退款|客单价|财务|毛利|利润|充值|结算|顾客|客户|手机号|手机|电话|会员|姓名|地址|OPENID|用户ID|用户编号/;
function columnKind(head){
  const h=squash(head);
  if(forbiddenHeader.test(h))throw Error("原始报表含财务、交易或顾客明细列，请改用脱敏非财务运营导出");
  if(["门店","门店名称","分店","商户","商户名称","店铺","店铺名称"].includes(h))return"store";
  if(["平台","平台名称","渠道"].includes(h))return"platform";
  if(["报表日期","报表实际日期","数据日期","统计日期","日期"].includes(h))return"day";
  if(/^(?:曝光人数|曝光用户人数|触达人数)(?:人)?$/.test(h))return"people";
  if(/^新增收藏(?:人数|人)?$/.test(h))return"saves";
  if(/^新增评价(?:人数|人)?$/.test(h))return"reviews";
  if(/^(?:曝光次数|曝光量|展现次数|展现量|浏览量|浏览次数|有效曝光)(?:次)?$/.test(h))return"exposureCount";
  if(/^(?:访问人数|访问次数|点击人数|点击次数|浏览人数|浏览次数|收藏人数|收藏次数|评价人数|评价次数|评论人数|评论次数|新增粉丝|粉丝人数|分享人数|分享次数|转发人数|转发次数|点赞人数|点赞次数)$/.test(h))return"ignore";
  return"";
}
function classifyColumns(headers){
  const columns={exposureCount:false};
  for(const [index,head] of headers.entries()){
    const kind=columnKind(head);
    if(!kind)throw Error("原始报表存在未核准列，请先裁剪为脱敏运营字段");
    if(kind==="ignore")continue;
    if(kind==="exposureCount"){columns.exposureCount=true;continue;}
    if(columns[kind]!=null)throw Error("原始报表存在重复语义列");
    columns[kind]=index;
  }
  if(columns.store==null)throw Error("原始报表缺少门店列");
  if(columns.people==null&&columns.saves==null&&columns.reviews==null&&!columns.exposureCount)
    throw Error("原始报表缺少曝光、收藏或评价指标列");
  return columns;
}
function matchStore(value,merchantMap=new Map()){
  const text=squash(value);
  if(!text)throw Error("原始报表存在空门店");
  const partyStores=["PARTYKING星悦里","PARTYKING钜潮荟"];
  if(/合计|总计|汇总|全部门店/.test(text))
    return{kind:"aggregate",reason:"多店待核",stores:text.includes("PARTYKING")?partyStores:[]};
  const exact=[];
  if(merchantMap.get(text))exact.push(merchantMap.get(text));
  for(const store of rawStores)if(text===squash(store))exact.push(store);
  const unique=[...new Set(exact)];
  if(unique.length===1)return{kind:"store",store:unique[0]};
  if(unique.length>1)return{kind:"ambiguous",reason:"多店待核",stores:unique};
  const influenced=rawStores.filter(store=>text.includes(squash(store)));
  if(text.includes("PARTYKING")&&!influenced.some(store=>store.startsWith("PARTYKING")))
    return{kind:"ambiguous",reason:"分店待核",stores:partyStores};
  if(influenced.length===1)return{kind:"ambiguous",reason:"分店待核",stores:influenced};
  if(influenced.length>1)return{kind:"ambiguous",reason:"多店待核",stores:influenced};
  return{kind:"unknown",stores:[]};
}
function parseMerchantMap(text){
  const lines=text.replace(/\r\n/g,"\n").replace(/\r/g,"\n").split("\n").filter(line=>line.trim());
  const map=new Map();
  for(const [index,line] of lines.entries()){
    const cells=csvCells(line);
    if(index===0&&squash(cells[0])==="门店"&&/商户|报表/.test(squash(cells[1]??"")))continue;
    if(cells.length!==2)throw Error("门店映射每行需为 门店,报表商户名 两列");
    const [store,merchant]=cells;
    if(!rawStores.includes(store))throw Error("门店映射含五品牌六店范围外门店");
    if(!merchant.trim()||merchant.length>120||/https?:\/\/|\d{11}/i.test(merchant))throw Error("门店映射商户名格式无效");
    const key=squash(merchant);
    const canonicalOwner=rawStores.find(item=>squash(item)===key);
    if(canonicalOwner&&canonicalOwner!==store)throw Error("门店映射不得占用其他目标门店名称");
    if(map.has(key)&&map.get(key)!==store)throw Error("同一报表商户名不得映射到多个门店");
    map.set(key,store);
  }
  return map;
}
const dayHeaderNames=new Set(["报表日期","报表实际日期","数据日期","统计日期","日期"].map(squash));
function metadataDay(cells){
  let key="",value="";
  if(cells.length>1){
    key=cells[0];
    if(dayHeaderNames.has(squash(key))){
      const values=cells.slice(1).filter(cell=>cell.trim());
      if(values.length!==1)throw Error("文件级报表日期需为单一日期");
      value=values[0];
    }
  }else{
    const match=/^([^:：]{2,12})[:：]\s*(\S.*)$/.exec(cells[0]??"");
    if(match){key=match[1];value=match[2];}
  }
  return dayHeaderNames.has(squash(key))&&value?parseDay(value):"";
}
function parseRawFile(text,options,fileIndex){
  const lines=text.replace(/\r\n/g,"\n").replace(/\r/g,"\n").split("\n");
  let fileDay="",headerIndex=-1,headers=[];
  for(let i=0;i<Math.min(lines.length,20);i++){
    if(!lines[i].trim())continue;
    const cells=csvCells(lines[i]);
    const kinds=cells.map(head=>{try{return columnKind(head);}catch{return"";}});
    if(kinds.includes("store")&&kinds.some(kind=>["people","saves","reviews","exposureCount"].includes(kind))){
      headerIndex=i;headers=cells;break;
    }
    const foundDay=metadataDay(cells);
    if(foundDay){
      if(fileDay&&fileDay!==foundDay)throw Error("文件级报表日期不一致");
      fileDay=foundDay;
    }
  }
  if(headerIndex<0)throw Error("未找到脱敏原始报表表头");
  const columns=classifyColumns(headers);
  if(columns.day==null&&!fileDay)throw Error("缺少报表实际日期列或文件级报表日期");
  if(columns.platform==null&&!options.platform)throw Error("缺少平台列，请用 --platform 明确抖音来客或美团经营宝");
  const rows=[],issues=[];
  for(let i=headerIndex+1;i<lines.length;i++){
    if(!lines[i].trim())continue;
    const cells=csvCells(lines[i]);
    if(cells.length!==headers.length)throw Error("第 "+(i+1)+" 行列数与表头不一致");
    const reportDay=parseDay(columns.day!=null?cells[columns.day]:fileDay);
    const filePlatform=options.platform||"";
    const cellPlatform=columns.platform!=null?cells[columns.platform].trim():"";
    if(filePlatform&&cellPlatform&&filePlatform!==cellPlatform)throw Error("平台列与 --platform 不一致");
    const platform=filePlatform||cellPlatform;
    if(!rawPlatforms.includes(platform))throw Error("平台仅可为抖音来客或美团经营宝");
    const matched=matchStore(cells[columns.store],options.merchantMap);
    if(matched.kind!=="store"){
      if(matched.kind==="unknown")throw Error("第 "+(i+1)+" 行门店不在五品牌六店范围");
      issues.push({kind:matched.kind,reason:matched.reason,platform,reportDay,stores:matched.stores??[]});
      continue;
    }
    if(matched.store.startsWith("PARTYKING")&&platform!=="抖音来客")throw Error("PARTYKING 两分店仅接入抖音来客，不得套用美团渠道");
    rows.push({
      line:i+1,
      refs:["f"+fileIndex+"l"+(i+1)],
      store:matched.store,
      platform,
      reportDay,
      people:columns.people!=null?parseMetric(cells[columns.people],"曝光人数"):null,
      saves:columns.saves!=null?parseMetric(cells[columns.saves],"新增收藏"):null,
      reviews:columns.reviews!=null?parseMetric(cells[columns.reviews],"新增评价"):null,
      hasPeopleColumn:columns.people!=null,
      countOnly:columns.exposureCount,
    });
  }
  return{rows,issues};
}
function convertRawReports(texts,options){
  const stats={业务日期:options.day,读取:0,记录:0,缺项:0,跨日:0,合计:0,分店未核:0};
  const rows=[],issues=[];
  for(const [index,text] of texts.entries()){
    const parsed=parseRawFile(text,options,index+1);
    rows.push(...parsed.rows);
    issues.push(...parsed.issues);
  }
  stats.读取=rows.length+issues.length;
  const groups=new Map();
  const mergeMetric=(oldValue,newValue)=>{
    if(oldValue==null)return newValue;
    if(newValue==null)return oldValue;
    if(oldValue!==newValue)throw Error("同店同平台同日报表数值冲突，整批未转换");
    return oldValue;
  };
  for(const row of rows){
    if(row.reportDay!==options.day)stats.跨日++;
    const key=[row.store,row.platform,row.reportDay].join("|");
    const old=groups.get(key);
    if(old){
      groups.set(key,{
        ...old,
        people:mergeMetric(old.people,row.people),
        saves:mergeMetric(old.saves,row.saves),
        reviews:mergeMetric(old.reviews,row.reviews),
        hasPeopleColumn:old.hasPeopleColumn||row.hasPeopleColumn,
        countOnly:old.countOnly||row.countOnly,
        refs:[...new Set([...old.refs,...row.refs])],
      });
      continue;
    }
    groups.set(key,row);
  }
  const byRoute=new Map();
  for(const row of groups.values()){
    const key=row.store+"|"+row.platform;
    if(!byRoute.has(key))byRoute.set(key,[]);
    byRoute.get(key).push(row);
  }
  const unclear=new Map();
  for(const issue of issues){
    if(issue.kind==="aggregate")stats.合计++;
    else stats.分店未核++;
    for(const store of issue.stores??[]){
      if(rawRoutes.some(route=>route.store===store&&route.platform===issue.platform))unclear.set(store+"|"+issue.platform,issue.reason);
    }
  }
  const at=Date.parse(options.captured);
  const records=[],missing=[];
  for(const route of rawRoutes){
    const key=route.store+"|"+route.platform;
    const list=byRoute.get(key)||[];
    const row=list.find(item=>item.reportDay===options.day);
    if(row){
      const missingMetrics=[row.people,row.saves,row.reviews].filter(value=>value==null).length;
      const reason=missingMetrics?(!row.hasPeopleColumn&&row.countOnly?"口径不符":"指标缺失"):"";
      const provenance=row.refs.join("+");
      const digest=createHash("sha256").update(JSON.stringify([route.store,route.platform,row.reportDay,row.people,row.saves,row.reviews,provenance])).digest("hex").slice(0,16);
      records.push({
        series:"ops-daily",
        store:route.store,
        platform:route.platform,
        day:options.day,
        captured:options.captured,
        at,
        sourceKind:"collection",
        source:"prism-collect raw-report",
        evidenceRef:"raw-report:"+provenance+":"+digest,
        receiptId:"raw-"+options.day+"-"+digest,
        people:row.people,
        newSaves:row.saves,
        newReviews:row.reviews,
        ...(reason?{reason}:{}),
      });
    }else{
      missing.push({store:route.store,platform:route.platform,reason:list.length?"日期待核":unclear.get(key)||"指标缺失"});
    }
  }
  stats.记录=records.length;
  stats.缺项=missing.length;
  const fingerprint=createHash("sha256").update(JSON.stringify({day:options.day,records,missing})).digest("hex").slice(0,16);
  return{stats,batch:{
    schema:"business-formal-batch-v1",
    batchId:"raw-"+options.day.replaceAll("-","")+"-"+fingerprint,
    revision:1,
    day:options.day,
    source:"prism-collect raw-report",
    authorized:true,
    records,
    missing,
  }};
}
function rawOptions(args){
  const options={files:[]};
  for(let i=0;i<args.length;i++){
    if(args[i]==="--day")options.day=args[++i];
    else if(args[i]==="--captured")options.captured=args[++i];
    else if(args[i]==="--platform")options.platform=args[++i];
    else if(args[i]==="--merchants")options.merchants=args[++i];
    else if(args[i].startsWith("--"))throw Error(help);
    else options.files.push(args[i]);
  }
  if(!options.files.length||options.files.length>30)throw Error(help);
  options.day=parseDay(options.day,"业务日期");
  if(!/^20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\+08:00$/.test(options.captured||""))
    throw Error("取数时间需为 YYYY-MM-DDTHH:mm+08:00");
  parseDay(options.captured.slice(0,10),"取数日期");
  if(Date.parse(options.captured)>Date.now())throw Error("取数时间不能晚于当前时间");
  if(options.day>options.captured.slice(0,10))throw Error("业务日期不能晚于取数日期");
  if(options.platform&&!rawPlatforms.includes(options.platform))throw Error("平台仅可为抖音来客或美团经营宝");
  return options;
}
const [mode,...files]=process.argv.slice(2);
try{
  if(mode==="--help"||!mode)console.log(help);
  else if(mode==="template")console.log(socialHeader);
  else if(mode==="daily-template")console.log(dailyHeader);
  else if(mode==="raw-template")console.log(rawTemplate);
  else if(mode==="raw-check"||mode==="raw-formal"){
    const options=rawOptions(files);
    if(options.merchants)options.merchantMap=parseMerchantMap(local(options.merchants,".csv"));
    const result=convertRawReports(options.files.map(file=>local(file,".csv")),options);
    const stats=JSON.stringify(result.stats);
    if(mode==="raw-check")console.log(stats);
    else{
      console.error(stats);
      console.log(JSON.stringify(result.batch,null,2));
    }
  }
  else{
    const roster=mode==="daily"&&files[0]==="--stores"?extraStores(local(files.splice(0,2)[1],".txt")):[];
    if(!["daily","merge","analyze"].includes(mode)||!files.length||files.length>30)
      throw Error(help);
    if(mode==="daily"){
      console.log(mergeOperations(files.map(file=>local(file,".csv")),roster));
    }else{
      const rows=[];
      for(const file of files)rows.push(...socialDelta(rows,parseSocial(local(file,".csv"))));
      if(mode==="merge"){
        const out=socialCsv(rows);
        if(rows.length>1000||Buffer.byteLength(out)>1000000)throw Error("合并结果过大，请分批合并后导入");
        console.log(out);
      }else console.log(JSON.stringify(analyzeSocial(rows),null,2));
    }
  }
}catch(e){
  console.error(e.code?"文件无法读取，请核对路径与本地权限":e.message);
  process.exitCode=1;
}
